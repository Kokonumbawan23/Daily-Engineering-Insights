#!/usr/bin/env python3
"""Voice-over for an insight video: reads each caption aloud and lines it up with the video.

  python3 narrate.py script.json OUTDIR [--voice NAME] [--engine elevenlabs|kokoro|edge|espeak] [--force]

Writes OUTDIR/narration.wav (the whole soundtrack, same length as the video) and
OUTDIR/narration-report.txt. make_video.py calls this for you when the script has a
"voice" (or you pass --voice); you only need it on its own to try a voice.

How it fits the audio to the captions
  Every caption {a, b, text} gets one clip that starts at scene start + a. A clip longer
  than the time before the next caption is sped up, at most MAX_SPEEDUP; if it still runs
  over, the next clip starts just after it, trailing its caption by up to MAX_LAG seconds
  and catching up at the next pause. Speech never crosses into the next scene. Captions
  that still don't fit are reported and the exit code is 1 (unless --force), so the
  script can be fixed: shorten the text or make the scene longer. Clips are never cut.

Engines
  elevenlabs  ElevenLabs voices through the site's /admin/tts endpoint: the ElevenLabs key lives
          in the site's variables (ELEVENLABS_API_KEY, ELEVENLABS_VOICE_ID on Railway), so the
          render machine needs only the site's host and the publish token, never the key.
          Needs SITE_URL (or INSIGHT_TTS_URL = the full endpoint URL); sends
          "Authorization: Bearer $PUBLISH_TOKEN" when PUBLISH_TOKEN is set (with a network
          secret leave it unset). With ELEVENLABS_API_KEY in the render machine's own
          environment it calls api.elevenlabs.io directly instead. "voice" is an ElevenLabs
          voice ID; a Kokoro name such as af_bella means "the site's default voice".
          Falls back to kokoro when it fails (no key, out of credits, host blocked).
  kokoro  (default) Kokoro-82M, an open neural voice (Apache-2.0) that runs on the CPU, so it
          needs no voice service at render time. Natural English voices. Needs the
          kokoro-onnx package (installed automatically if missing) and two model files
          (about 120 MB, downloaded once from the kokoro-onnx GitHub release into
          ~/.cache/insight-kit/kokoro, or $INSIGHT_VOICE_DIR). About 1x real time on 4 CPUs.
  edge    Microsoft Edge's online neural voices through the free `edge-tts` package
          (pip install edge-tts). Needs speech.platform.bing.com and is an unofficial use of
          that service; it often drops connections from cloud machines, so it is not the default.
          Used automatically for non-English edge voice names (e.g. id-ID-ArdiNeural).
  espeak  espeak-ng, fully offline, robotic. Useful for testing timing.

Script keys (all optional, top level)
  "voice": "af_bella"               kokoro voice (af_bella, af_heart, bf_emma, am_michael, ...).
                                    An English edge name such as "en-US-AndrewNeural" is mapped to
                                    the default kokoro voice; other edge names use edge.
  "voice_rate": "+5%"               base speaking rate
  "voice_engine": "kokoro"          or "elevenlabs", "edge", "espeak"
  "voice_model": "eleven_multilingual_v2"   elevenlabs model (default: the site's)
  "voice_fallback": "kokoro"        engine to use when the first one fails ("none" = silent);
                                    the default is kokoro for edge and elevenlabs, none otherwise
Per caption: "say": "..." replaces the text that is spoken (pronunciation fixes,
  e.g. "SIGTERM" -> "sig term"); the caption on screen still shows "text".
"""
import asyncio
import hashlib
import json
import os
import re
import shutil
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
import subprocess
import sys
import wave

MAX_SPEEDUP = 1.3      # faster than this sounds rushed
TAIL = 0.15            # seconds of silence kept between two clips
MAX_LAG = 0.8          # how far speech may trail its caption before it counts as out of sync
SR = 48000
DEFAULT_VOICE = {"kokoro": "af_bella", "edge": "en-US-AndrewNeural", "espeak": "en-us",
                 "elevenlabs": "site-default"}
ELEVEN_VOICE = re.compile(r"^[A-Za-z0-9]{8,40}$")

KOKORO_PKG = "kokoro-onnx==0.6.1"
KOKORO_FILES = {  # file name -> (download URL, sha256)
    "kokoro-v1.0.int8.onnx": (
        "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.int8.onnx",
        "6e742170d309016e5891a994e1ce1559c702a2ccd0075e67ef7157974f6406cb"),
    "voices-v1.0.bin": (
        "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin",
        "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d"),
}
KOKORO_VOICE = re.compile(r"^[a-z]{2}_[a-z]+$")


class Unavailable(RuntimeError):
    """The voice engine could not be used (package missing, network blocked, ...)."""


def duration(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
                         capture_output=True, text=True, check=True).stdout
    return float(out.strip())


def spoken(text):
    """Make caption text easier to read aloud."""
    t = text.replace("→", " to ").replace("->", " to ").replace("·", ",").replace("&", " and ")
    return re.sub(r"\s+", " ", t).strip()


def synth_edge(items, voice, rate):
    import edge_tts  # noqa: imported here so espeak works without the package

    proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")

    async def one(text, path):
        await edge_tts.Communicate(text, voice, rate=rate, proxy=proxy).save(path)
        if os.path.getsize(path) == 0:
            raise RuntimeError("edge-tts returned no audio")

    async def run():
        sem = asyncio.Semaphore(4)

        async def guarded(text, path):
            async with sem:
                await one(text, path)
        await asyncio.gather(*(guarded(t, p) for t, p in items))

    asyncio.run(run())


def synth_elevenlabs(items, voice, model, cache_dir=None):
    """Write one MP3 per (text, path) with an ElevenLabs voice, through the site's /admin/tts
    (or straight to api.elevenlabs.io when ELEVENLABS_API_KEY is set here). Cached like kokoro."""
    voice = voice if voice and ELEVEN_VOICE.match(voice) else ""
    direct_key = os.environ.get("ELEVENLABS_API_KEY", "")
    if direct_key:
        if not voice:
            voice = os.environ.get("ELEVENLABS_VOICE_ID", "")
        if not voice:
            raise RuntimeError("no ElevenLabs voice: set \"voice\" to a voice ID or ELEVENLABS_VOICE_ID")
        url = (f"https://api.elevenlabs.io/v1/text-to-speech/{voice}?output_format=mp3_44100_128")
        headers = {"xi-api-key": direct_key, "Content-Type": "application/json", "Accept": "audio/mpeg"}
    else:
        url = os.environ.get("INSIGHT_TTS_URL") or (
            os.environ["SITE_URL"].rstrip("/") + "/admin/tts" if os.environ.get("SITE_URL") else "")
        if not url:
            raise RuntimeError("set SITE_URL (the site serves /admin/tts) or INSIGHT_TTS_URL")
        headers = {"Content-Type": "application/json", "Accept": "audio/mpeg"}
        token = os.environ.get("PUBLISH_TOKEN", "")
        if token:
            headers["Authorization"] = f"Bearer {token}"

    def key(text):
        return hashlib.sha256(f"eleven|{voice}|{model}|{text}".encode()).hexdigest()[:20]

    def one(text, path):
        hit = cache_dir and os.path.join(cache_dir, key(text) + ".mp3")
        if hit and os.path.exists(hit):
            shutil.copy(hit, path)
            return
        body = {"text": text}
        if model:
            body["model_id"] = model
        if voice and not direct_key:
            body["voice_id"] = voice
        req = urllib.request.Request(url, data=json.dumps(body).encode(), headers=headers, method="POST")
        for attempt in range(3):
            try:
                with urllib.request.urlopen(req, timeout=90) as r:
                    audio = r.read()
                break
            except urllib.error.HTTPError as e:
                detail = e.read()[:300].decode(errors="replace")
                if e.code in (429, 500, 502, 503) and attempt < 2 and "not set" not in detail:
                    continue
                raise RuntimeError(f"HTTP {e.code} from the voice endpoint: {detail}") from None
            except (urllib.error.URLError, TimeoutError) as e:
                if attempt < 2:
                    continue
                raise RuntimeError(f"voice endpoint unreachable: {e}") from None
        if len(audio) < 200:
            raise RuntimeError("ElevenLabs returned no audio")
        with open(path, "wb") as fh:
            fh.write(audio)
        if cache_dir:
            os.makedirs(cache_dir, exist_ok=True)
            shutil.copy(path, os.path.join(cache_dir, key(text) + ".mp3"))

    with ThreadPoolExecutor(max_workers=3) as pool:
        for f in [pool.submit(one, t, p) for t, p in items]:
            f.result()


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def kokoro_files():
    """Return the paths of the Kokoro model files, downloading and checking them once."""
    d = os.environ.get("INSIGHT_VOICE_DIR") or os.path.join(os.path.expanduser("~"), ".cache", "insight-kit", "kokoro")
    os.makedirs(d, exist_ok=True)
    paths = []
    for name, (url, sha) in KOKORO_FILES.items():
        path = os.path.join(d, name)
        if not (os.path.exists(path) and _sha256(path) == sha):
            print(f"downloading voice model {name} (once)...", flush=True)
            tmp = path + ".part"
            subprocess.run(["curl", "-fsSL", "--retry", "3", "-o", tmp, url], check=True, timeout=600)
            got = _sha256(tmp)
            if got != sha:
                os.remove(tmp)
                raise RuntimeError(f"{name} download doesn't match its checksum")
            os.replace(tmp, path)
        paths.append(path)
    return paths


def synth_kokoro(items, voice, rate, cache_dir=None):
    """Write one WAV per (text, path). Clips are kept in cache_dir, so a re-run after a
    script fix only voices the captions that changed."""
    def key(text):
        return hashlib.sha256(f"{voice}|{rate}|{text}".encode()).hexdigest()[:20]
    todo = []
    for text, path in items:
        hit = cache_dir and os.path.join(cache_dir, key(text) + ".wav")
        if hit and os.path.exists(hit):
            shutil.copy(hit, path)
        else:
            todo.append((text, path))
    if not todo:
        return
    try:
        import kokoro_onnx  # noqa: F401
    except ImportError:
        print(f"installing {KOKORO_PKG} for the voice-over...", flush=True)
        subprocess.run([sys.executable, "-m", "pip", "install", "-q", KOKORO_PKG], check=True,
                       stdout=subprocess.DEVNULL, timeout=600)
    import numpy as np
    from kokoro_onnx import Kokoro
    model, voices = kokoro_files()
    tts = Kokoro(model, voices)
    if voice not in tts.get_voices():
        raise RuntimeError(f"unknown kokoro voice {voice!r}")
    m = re.fullmatch(r"\s*([+-]?\d+(?:\.\d+)?)\s*%\s*", rate or "+0%")
    speed = max(0.5, min(2.0, 1 + float(m.group(1)) / 100)) if m else 1.0
    lang = "en-gb" if voice[0] == "b" else "en-us"
    for text, path in todo:
        samples, sr = tts.create(text, voice=voice, speed=speed, lang=lang)
        pcm = (np.clip(samples, -1.0, 1.0) * 32767).astype("<i2")
        if pcm.size == 0:
            raise RuntimeError("kokoro returned no audio")
        with wave.open(path, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(sr)
            w.writeframes(pcm.tobytes())
        if cache_dir:
            os.makedirs(cache_dir, exist_ok=True)
            shutil.copy(path, os.path.join(cache_dir, key(text) + ".wav"))


def pick_engine(content, voice, engine):
    """Choose the engine and voice from the script and the command line."""
    voice = voice or content.get("voice")
    engine = engine or content.get("voice_engine")
    if not engine:
        # English edge names ("en-US-AndrewNeural") get the offline voice; other edge names need edge
        engine = "edge" if voice and not KOKORO_VOICE.match(voice) and not voice.lower().startswith("en-") else "kokoro"
    if engine == "kokoro" and (not voice or not KOKORO_VOICE.match(voice)):
        voice = DEFAULT_VOICE["kokoro"]
    if engine == "elevenlabs" and (not voice or not ELEVEN_VOICE.match(voice)):
        voice = DEFAULT_VOICE["elevenlabs"]
    return engine, voice or DEFAULT_VOICE[engine]


def synth_espeak(items, voice):
    exe = shutil.which("espeak-ng") or shutil.which("espeak")
    if not exe:
        raise RuntimeError("espeak-ng is not installed (apt-get install -y espeak-ng)")
    for text, path in items:
        subprocess.run([exe, "-v", voice, "-s", "165", "-w", path, text], check=True, capture_output=True)


def plan(content):
    """List every caption with its absolute start, the next caption's start and the scene end."""
    clips, t = [], 0.0
    for si, sc in enumerate(content["scenes"]):
        caps = sorted(sc.get("captions", []), key=lambda c: c["a"])
        for ci, c in enumerate(caps):
            nxt = caps[ci + 1]["a"] if ci + 1 < len(caps) else sc["dur"]
            clips.append({"scene": si + 1, "start": t + c["a"], "next": t + max(nxt, c["b"]),
                          "scene_end": t + sc["dur"], "text": spoken(c.get("say") or c["text"]),
                          "shown": c["text"]})
        t += sc["dur"]
    return clips, t


def make(content, out, voice=None, engine=None, force=False):
    """Build OUTDIR/narration.wav.

    Returns (path, problems); path is None when captions don't fit and force is off.
    Raises Unavailable when the engine can't be used at all."""
    engine, voice = pick_engine(content, voice, engine)
    clips, total = plan(content)
    work = os.path.join(out, "narration.parts")
    os.makedirs(work, exist_ok=True)
    report = [f"engine={engine} voice={voice} clips={len(clips)} video={total:.1f}s"]

    ext = "mp3" if engine in ("edge", "elevenlabs") else "wav"
    items = [(c["text"], os.path.join(work, f"raw{i:03d}.{ext}")) for i, c in enumerate(clips)]
    try:
        if engine == "edge":
            synth_edge(items, voice, content.get("voice_rate", "+0%"))
        elif engine == "elevenlabs":
            synth_elevenlabs(items, voice, content.get("voice_model", ""), os.path.join(out, "narration.cache"))
        elif engine == "kokoro":
            synth_kokoro(items, voice, content.get("voice_rate", "+0%"), os.path.join(out, "narration.cache"))
        else:
            synth_espeak(items, voice)
    except Exception as e:  # network blocked, package missing, ...
        fb = content.get("voice_fallback", "kokoro" if engine in ("edge", "elevenlabs") else "none")
        msg = f"{engine} failed: {type(e).__name__}: {str(e)[:160]}"
        if fb in DEFAULT_VOICE and fb != engine:
            print(msg + f" -> falling back to {fb}")
            shutil.rmtree(work, ignore_errors=True)
            fb_voice = content.get("voice") if fb == "kokoro" and KOKORO_VOICE.match(content.get("voice") or "") else DEFAULT_VOICE[fb]
            return make({**content, "voice_fallback": "none", "voice_engine": fb}, out, voice=fb_voice, engine=fb, force=force)
        report.append(msg)
        _write_report(out, report)
        shutil.rmtree(work, ignore_errors=True)
        raise Unavailable(msg) from e

    problems, inputs, filters = [], [], []
    prev_end, prev_scene = 0.0, 0
    for i, (c, (_, raw)) in enumerate(zip(clips, items)):
        d = duration(raw)
        # start on the caption, or just after the previous clip if that one ran a little long
        start = c["start"] if c["scene"] != prev_scene else max(c["start"], prev_end + TAIL)
        room = c["next"] - TAIL - start
        speed = min(MAX_SPEEDUP, max(1.0, d / room)) if room > 0 else MAX_SPEEDUP
        end = start + d / speed
        lag = start - c["start"]
        if lag > MAX_LAG or end > c["scene_end"] - 0.1:
            short = max(end - (c["scene_end"] - 0.1), lag - MAX_LAG)
            problems.append(f"scene {c['scene']} caption at {c['start']:.1f}s: {d:.1f}s of speech does not fit "
                            f"(about {short:.1f}s short even at x{MAX_SPEEDUP}); shorten this or nearby captions, "
                            f"or make the scene longer: \"{c['shown']}\"")
        report.append(f"{c['start']:7.2f}s  speech {d:5.2f}s  x{speed:.2f}  lag {lag:4.2f}s  {c['shown']}")
        prev_end, prev_scene = end, c["scene"]
        inputs += ["-i", raw]
        filters.append(f"[{i}:a]aresample={SR},aformat=channel_layouts=mono,atempo={speed:.4f},"
                       f"adelay={int(round(start * 1000))}:all=1[c{i}]")
    report += problems
    _write_report(out, report)
    if problems and not force:
        shutil.rmtree(work, ignore_errors=True)
        return None, problems

    wav = os.path.join(out, "narration.wav")
    # a silent bed of the video's length goes first, so the mix starts at 0 and ends with the video
    inputs = ["-f", "lavfi", "-t", f"{total:.3f}", "-i", f"anullsrc=r={SR}:cl=mono"] + inputs
    filters = [f.replace(f"[{i}:a]", f"[{i + 1}:a]", 1) for i, f in enumerate(filters)]
    mix = "[0:a]" + "".join(f"[c{i}]" for i in range(len(clips)))
    fc = ";".join(filters) + f";{mix}amix=inputs={len(clips) + 1}:duration=first:normalize=0:" \
                             f"dropout_transition=0,loudnorm=I=-16:TP=-1.5:LRA=11,aresample={SR}[out]"
    subprocess.run(["ffmpeg", "-y", "-v", "error", *inputs, "-filter_complex", fc, "-map", "[out]",
                    "-ac", "2", "-ar", str(SR), wav], check=True)
    shutil.rmtree(work, ignore_errors=True)
    return wav, problems


def _write_report(out, lines):
    with open(os.path.join(out, "narration-report.txt"), "w") as fh:
        fh.write("\n".join(lines) + "\n")


def mux(mp4, wav):
    """Replace the video's silent track with the narration, in place."""
    tmp = mp4 + ".voiced.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", mp4, "-i", wav, "-map", "0:v", "-map", "1:a",
                    "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-shortest", "-movflags", "+faststart", tmp],
                   check=True)
    os.replace(tmp, mp4)


def _arg(flag):
    return sys.argv[sys.argv.index(flag) + 1] if flag in sys.argv else None


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    content = json.load(open(sys.argv[1]))
    out = sys.argv[2]
    os.makedirs(out, exist_ok=True)
    try:
        wav, problems = make(content, out, voice=_arg("--voice"), engine=_arg("--engine"),
                             force="--force" in sys.argv)
    except Unavailable as e:
        sys.exit(f"no narration: {e}")
    print("\n".join(problems) if problems else "narration: every caption fits")
    if wav:
        print(f"wrote {wav} ({duration(wav):.1f}s); details in {os.path.join(out, 'narration-report.txt')}")
    sys.exit(1 if not wav else 0)


if __name__ == "__main__":
    main()
