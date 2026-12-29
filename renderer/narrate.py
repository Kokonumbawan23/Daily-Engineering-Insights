#!/usr/bin/env python3
"""Voice-over for an insight video: reads each caption aloud and lines it up with the video.

  python3 narrate.py script.json OUTDIR [--voice NAME] [--engine kokoro|edge|espeak] [--force]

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

Voice-first flow (make_video.py, the default)
  synthesize() voices every caption first and returns each clip's length; timing.py then sets
  the caption and scene times from those lengths, and place() lays each clip at its caption's
  new start, at normal speed. make() below is the older "fit the voice into fixed times" flow,
  kept for scripts with "timing": "fixed".

Engines
  elevenlabs  ElevenLabs text to speech (api.elevenlabs.io). Used when ELEVENLABS_API_KEY is set
          in the environment (never put the key in a script or command). Voice from the script's
          "elevenlabs_voice_id" or $ELEVENLABS_VOICE_ID, model from "elevenlabs_model" or
          $ELEVENLABS_MODEL (default eleven_v4; if that model's request is refused, the take is
          made once more with eleven_flash_v2_5). If the voice still fails (no key, blocked
          host, out of credits), the whole video is voiced with the fallback instead
          ("voice_fallback", default kokoro), so one video never mixes two voices.
  kokoro  (default without an ElevenLabs key) Kokoro-82M, an open neural voice (Apache-2.0) that runs on the CPU, so it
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
  "voice_engine": "kokoro"          or "elevenlabs", "edge", "espeak" (default: elevenlabs when
                                    ELEVENLABS_API_KEY is set, else kokoro)
  "elevenlabs_voice_id": "..."      ElevenLabs voice (default $ELEVENLABS_VOICE_ID, else "Rizki English")
  "elevenlabs_model": "..."         default $ELEVENLABS_MODEL, else eleven_v4
  "voice_mode": "narration"         ElevenLabs only. "narration" (default): the whole script is voiced in one
                                    take, so it flows, and cut per caption at ElevenLabs' word timings.
                                    "captions": one request per caption (the older way).
  "voice_language": "id"            language of the captions (ISO 639-1), sent to ElevenLabs so it reads
                                    them with that language's accent. Kokoro only speaks English (and a few
                                    others, not Indonesian), so for an Indonesian script set
                                    "voice_fallback": "none" (silent) or "edge" with an id-ID voice.
  "voice_fallback": "kokoro"        engine to use when the first one fails ("none" = silent);
                                    the default is kokoro for edge, none otherwise
Per caption: "say": "..." replaces the text that is spoken (pronunciation fixes,
  e.g. "SIGTERM" -> "sig term", or emotion cues for eleven_v3/v4 such as "[excited] The fix?");
  the caption on screen still shows "text".
"""
import asyncio
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import wave

MAX_SPEEDUP = 1.3      # faster than this sounds rushed
TAIL = 0.15            # seconds of silence kept between two clips
MAX_LAG = 0.8          # how far speech may trail its caption before it counts as out of sync
SR = 48000
DEFAULT_VOICE = {"kokoro": "af_bella", "edge": "en-US-AndrewNeural", "espeak": "en-us"}

ELEVEN_URL = "https://api.elevenlabs.io/v1/text-to-speech/{voice}?output_format=mp3_44100_128"
ELEVEN_VOICE = "6dz4miRjHLQTNTpXooYm"      # "Rizki English", the owner's cloned voice (Bella: hpp4J3VqNfWAUOO0d1Us)
ELEVEN_MODEL = "eleven_v4"                 # expressive, follows [excited]-style cues; about 0.5 credit per character
ELEVEN_SAFE_MODEL = "eleven_flash_v2_5"    # used once if the chosen model's one-take request is refused
# models that take a language_code; the expressive v3/v4 models read the language from the text
LANG_CODE_MODELS = {"eleven_flash_v2_5", "eleven_turbo_v2_5"}
# Expressive models (eleven_v3, eleven_v4) follow emotion cues in square brackets, e.g.
# {"text": "The fix? Make the call first.", "say": "[excited] The fix? Make the call first."}:
# the screen shows "text", the voice reads "say", and the cue itself is not spoken.
ELEVEN_SETTINGS = {"stability": 0.5, "similarity_boost": 0.75, "style": 0.0, "use_speaker_boost": True}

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


CUE_MODELS = ("eleven_v3", "eleven_v4")    # model ids starting with these read [cues] as directions
CUE = re.compile(r"\[[^\]\n]{1,40}\]\s*")


def strip_cues(text):
    """Drop [excited]-style cues for voices that would read them out loud."""
    return re.sub(r"\s+", " ", CUE.sub("", text)).strip()


def reads_cues(engine, model=None):
    return engine == "elevenlabs" and bool(model) and model.startswith(CUE_MODELS)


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


def eleven_key(text, voice, model, lang=None):
    """Cache name of one ElevenLabs clip (the same text, voice, model and language give the same clip)."""
    return "el-" + hashlib.sha256(f"elevenlabs|{voice}|{model}|{lang or ''}|{text}".encode()).hexdigest()[:20]


def synth_elevenlabs(items, voice, model, cache_dir=None, lang=None):
    """Write one MP3 per (text, path) with ElevenLabs. Cached by text, so a re-run after a
    script fix only pays for the captions that changed. Raises on the first failure."""
    import urllib.error
    import urllib.request
    if not reads_cues("elevenlabs", model):
        items = [(strip_cues(t), p) for t, p in items]
    todo = []
    for text, path in items:
        hit = cache_dir and os.path.join(cache_dir, eleven_key(text, voice, model, lang) + ".mp3")
        if hit and os.path.exists(hit) and os.path.getsize(hit) > 0:
            shutil.copy(hit, path)
        else:
            todo.append((text, path))
    if not todo:
        return 0
    key = os.environ.get("ELEVENLABS_API_KEY", "").strip()
    if not key:
        raise RuntimeError("ELEVENLABS_API_KEY is not set")
    chars = 0
    for text, path in todo:
        req_body = {"text": text, "model_id": model, "voice_settings": ELEVEN_SETTINGS}
        if lang and model in LANG_CODE_MODELS:  # ISO 639-1, e.g. "id": read the text in that language
            req_body["language_code"] = lang
        body = json.dumps(req_body).encode()
        req = urllib.request.Request(ELEVEN_URL.format(voice=voice), data=body, method="POST",
                                     headers={"xi-api-key": key, "Content-Type": "application/json",
                                              "Accept": "audio/mpeg"})
        try:
            with urllib.request.urlopen(req, timeout=90) as r:
                audio = r.read()
        except urllib.error.HTTPError as e:
            detail = e.read()[:300].decode("utf-8", "replace")
            raise RuntimeError(f"HTTP {e.code}: {detail}") from None
        if not audio:
            raise RuntimeError("ElevenLabs returned no audio")
        with open(path, "wb") as fh:
            fh.write(audio)
        chars += len(text)
        if cache_dir:
            os.makedirs(cache_dir, exist_ok=True)
            shutil.copy(path, os.path.join(cache_dir, eleven_key(text, voice, model, lang) + ".mp3"))
    return chars


ELEVEN_TS_URL = "https://api.elevenlabs.io/v1/text-to-speech/{voice}/with-timestamps?output_format=mp3_44100_128"


def narration_text(texts, scenes):
    """Join the captions into one script: a space between captions, a blank line between scenes.
    Returns the text and the character offset where each caption starts."""
    parts, starts, pos, prev = [], [], 0, None
    for t, sc in zip(texts, scenes):
        sep = "" if prev is None else ("\n\n" if sc != prev else " ")
        parts.append(sep)
        pos += len(sep)
        starts.append(pos)
        parts.append(t)
        pos += len(t)
        prev = sc
    return "".join(parts), starts


def caption_starts_from_alignment(alignment, offsets):
    """Seconds at which each caption's first character is spoken, from ElevenLabs' character alignment."""
    st = alignment["character_start_times_seconds"]
    return [0.0] + [float(st[min(o, len(st) - 1)]) for o in offsets[1:]]


def word_starts_from_alignment(alignment, texts, offsets, caption_starts):
    """For each caption, when each spoken word starts, in seconds from the caption's start.
    Cues in [brackets] are not words."""
    st = alignment["character_start_times_seconds"]
    out = []
    for t, o, c0 in zip(texts, offsets, caption_starts):
        cues = [m.span() for m in CUE.finditer(t)]
        ws = [m.start() for m in WORD_RE.finditer(t) if not any(a <= m.start() < b for a, b in cues)]
        out.append([round(max(0.0, float(st[min(o + p, len(st) - 1)]) - c0), 3) for p in ws])
    return out


WORD_RE = re.compile(r"\S+")


def synth_elevenlabs_narration(texts, scenes, paths, voice, model, lang=None, cache_dir=None):
    """Voice the whole script in ONE ElevenLabs request, so it flows like one person talking,
    then cut it into one clip per caption at the moment that caption's first word is spoken
    (ElevenLabs returns a timestamp for every character). Each clip keeps the natural pause
    after its caption. Returns the number of characters paid for (0 on a cache hit)."""
    import base64
    import urllib.error
    import urllib.request
    if not reads_cues("elevenlabs", model):
        texts = [strip_cues(t) for t in texts]
    full, offsets = narration_text(texts, scenes)
    key = "nar-" + hashlib.sha256(f"narration|{voice}|{model}|{lang or ''}|{full}".encode()).hexdigest()[:20]
    mp3 = cache_dir and os.path.join(cache_dir, key + ".mp3")
    meta = cache_dir and os.path.join(cache_dir, key + ".json")
    paid = 0
    if not (mp3 and os.path.exists(mp3) and os.path.exists(meta)):
        api_key = os.environ.get("ELEVENLABS_API_KEY", "").strip()
        if not api_key:
            raise RuntimeError("ELEVENLABS_API_KEY is not set")
        body = {"text": full, "model_id": model, "voice_settings": ELEVEN_SETTINGS}
        if lang and model in LANG_CODE_MODELS:
            body["language_code"] = lang
        req = urllib.request.Request(ELEVEN_TS_URL.format(voice=voice), data=json.dumps(body).encode(), method="POST",
                                     headers={"xi-api-key": api_key, "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                res = json.loads(r.read())
        except urllib.error.HTTPError as e:
            raise RuntimeError(f"HTTP {e.code}: {e.read()[:300].decode('utf-8', 'replace')}") from None
        audio = base64.b64decode(res.get("audio_base64") or "")
        if not audio or not res.get("alignment"):
            raise RuntimeError("ElevenLabs returned no audio or no timestamps")
        os.makedirs(cache_dir or ".", exist_ok=True)
        mp3 = mp3 or os.path.join(os.path.dirname(paths[0]), "narration-full.mp3")
        meta = meta or mp3[:-4] + ".json"
        with open(mp3, "wb") as fh:
            fh.write(audio)
        starts0 = caption_starts_from_alignment(res["alignment"], offsets)
        with open(meta, "w") as fh:
            json.dump({"caption_starts": starts0,
                       "word_starts": word_starts_from_alignment(res["alignment"], texts, offsets, starts0)}, fh)
        paid = len(full)
    info = json.load(open(meta))
    starts = info["caption_starts"]
    if info.get("word_starts"):  # for renderers that follow the voice word by word (doodle style)
        with open(os.path.join(os.path.dirname(paths[0]), "words.json"), "w") as fh:
            json.dump(info["word_starts"], fh)
    if len(starts) != len(texts):
        raise RuntimeError(f"narration has {len(starts)} cut points for {len(texts)} captions")
    total = duration(mp3)
    for i, path in enumerate(paths):
        a, b = starts[i], (starts[i + 1] if i + 1 < len(starts) else total)
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-ss", f"{a:.3f}", "-to", f"{b:.3f}", "-i", mp3,
                        "-ac", "1", "-ar", str(SR), path], check=True)
    return paid


def captions_in_order(content):
    """Every caption, scene by scene, sorted by its planned start (the order timing.py uses)."""
    for si, sc in enumerate(content["scenes"]):
        for c in sorted(sc.get("captions", []), key=lambda c: c["a"]):
            yield si + 1, c


def synthesize(content, out, voice=None, engine=None):
    """Voice every caption on its own, before any timing is decided.

    Returns (engine, voice, clips) with clips = [(path, seconds), ...] in script order.
    Falls back to the next engine for the whole video if any caption fails.
    Raises Unavailable when no engine works."""
    texts = [spoken(c.get("say") or c["text"]) for _, c in captions_in_order(content)]
    want = engine or content.get("voice_engine") or ("elevenlabs" if os.environ.get("ELEVENLABS_API_KEY") else None)
    if want == "elevenlabs":
        chain = ["elevenlabs"]
        fb = content.get("voice_fallback", "kokoro")
        if fb in DEFAULT_VOICE:
            chain.append(fb)
    else:
        eng, _ = pick_engine(content, voice, want)
        chain = [eng]
        fb = content.get("voice_fallback", "kokoro" if eng == "edge" else "none")
        if fb in DEFAULT_VOICE and fb != eng:
            chain.append(fb)
    work = os.path.join(out, "voice")
    report, last = [], None
    for eng in chain:
        shutil.rmtree(work, ignore_errors=True)
        os.makedirs(work, exist_ok=True)
        ext = "wav" if eng in ("kokoro", "espeak") else "mp3"
        items = [(t if eng == "elevenlabs" else strip_cues(t), os.path.join(work, f"clip{i:03d}.{ext}"))
                 for i, t in enumerate(texts)]
        try:
            if eng == "elevenlabs":
                v = os.environ.get("ELEVENLABS_VOICE_ID") or content.get("elevenlabs_voice_id") or ELEVEN_VOICE
                m = os.environ.get("ELEVENLABS_MODEL") or content.get("elevenlabs_model") or ELEVEN_MODEL
                lang = content.get("voice_language")
                if content.get("voice_mode", "narration") == "narration":
                    scenes = [si for si, _ in captions_in_order(content)]
                    items = [(t, p[:-4] + ".wav") for t, p in items]
                    args = ([t for t, _ in items], scenes, [p for _, p in items], v)
                    cache = os.path.join(out, "voice.cache")
                    try:
                        paid = synth_elevenlabs_narration(*args, m, lang, cache)
                    except RuntimeError as e:
                        # keep the owner's voice if only the model was refused (e.g. a model without
                        # timestamps); a bad key or no credits fails again, so go straight to the fallback
                        msg = str(e)
                        if m == ELEVEN_SAFE_MODEL or not ("HTTP 400" in msg or "HTTP 422" in msg
                                                          or "no timestamps" in msg):
                            raise
                        print(f"elevenlabs {m} failed ({msg[:160]}) -> one take with {ELEVEN_SAFE_MODEL}", flush=True)
                        report.append(f"elevenlabs {m} failed: {msg[:200]}")
                        m = ELEVEN_SAFE_MODEL
                        paid = synth_elevenlabs_narration(*args, m, lang, cache)
                    v = f"{v} ({m}, one continuous take; {paid} new characters voiced)"
                else:
                    paid = synth_elevenlabs(items, v, m, os.path.join(out, "voice.cache"), lang)
                    v = f"{v} ({m}, one take per caption; {paid} new characters voiced)"
            elif eng == "kokoro":
                v = voice if (voice and KOKORO_VOICE.match(voice)) else (content.get("voice") if KOKORO_VOICE.match(
                    str(content.get("voice", ""))) else DEFAULT_VOICE["kokoro"])
                synth_kokoro(items, v, content.get("voice_rate", "+0%"), os.path.join(out, "narration.cache"))
            elif eng == "edge":
                v = voice or content.get("voice") or DEFAULT_VOICE["edge"]
                synth_edge(items, v, content.get("voice_rate", "+0%"))
            else:
                v = DEFAULT_VOICE["espeak"]
                synth_espeak(items, v)
        except Exception as e:  # network blocked, no key, out of credits, package missing, ...
            last = f"{eng} failed: {type(e).__name__}: {str(e)[:200]}"
            report.append(last)
            print(last + (" -> trying the next voice" if eng != chain[-1] else ""), flush=True)
            continue
        clips = [(p, duration(p)) for _, p in items]
        report.append(f"engine={eng} voice={v} clips={len(clips)} speech={sum(d for _, d in clips):.1f}s")
        _write_report(out, report)
        return eng, v, clips
    _write_report(out, report)
    raise Unavailable(last or "no voice engine")


def place(content, clips, out):
    """Mix the clips into OUTDIR/narration.wav, each starting at its caption's (retimed) start,
    at normal speed. content must be the retimed script."""
    starts, total = [], 0.0
    for sc in content["scenes"]:
        for c in sorted(sc.get("captions", []), key=lambda c: c["a"]):
            starts.append(total + c["a"])
        total += sc["dur"]
    if len(starts) != len(clips):
        raise ValueError(f"{len(clips)} clips for {len(starts)} captions")
    inputs = ["-f", "lavfi", "-t", f"{total:.3f}", "-i", f"anullsrc=r={SR}:cl=mono"]
    filters = []
    for i, ((path, _), st) in enumerate(zip(clips, starts)):
        inputs += ["-i", path]
        filters.append(f"[{i + 1}:a]aresample={SR},aformat=channel_layouts=mono,"
                       f"adelay={int(round(st * 1000))}:all=1[c{i}]")
    mix = "[0:a]" + "".join(f"[c{i}]" for i in range(len(clips)))
    fc = ";".join(filters) + f";{mix}amix=inputs={len(clips) + 1}:duration=first:normalize=0:" \
                             f"dropout_transition=0,loudnorm=I=-16:TP=-1.5:LRA=11,aresample={SR}[out]"
    wav = os.path.join(out, "narration.wav")
    subprocess.run(["ffmpeg", "-y", "-v", "error", *inputs, "-filter_complex", fc, "-map", "[out]",
                    "-ac", "2", "-ar", str(SR), wav], check=True)
    lines = [f"{st:7.2f}s  speech {d:5.2f}s  x1.00" for (_, d), st in zip(clips, starts)]
    with open(os.path.join(out, "narration-report.txt"), "a") as fh:
        fh.write("\n".join(lines) + "\n")
    return wav


def pick_engine(content, voice, engine):
    """Choose the engine and voice from the script and the command line."""
    voice = voice or content.get("voice")
    engine = engine or content.get("voice_engine")
    if not engine:
        # English edge names ("en-US-AndrewNeural") get the offline voice; other edge names need edge
        engine = "edge" if voice and not KOKORO_VOICE.match(voice) and not voice.lower().startswith("en-") else "kokoro"
    if engine == "kokoro" and (not voice or not KOKORO_VOICE.match(voice)):
        voice = DEFAULT_VOICE["kokoro"]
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

    ext = "mp3" if engine == "edge" else "wav"
    items = [(c["text"], os.path.join(work, f"raw{i:03d}.{ext}")) for i, c in enumerate(clips)]
    try:
        if engine == "edge":
            synth_edge(items, voice, content.get("voice_rate", "+0%"))
        elif engine == "kokoro":
            synth_kokoro(items, voice, content.get("voice_rate", "+0%"), os.path.join(out, "narration.cache"))
        else:
            synth_espeak(items, voice)
    except Exception as e:  # network blocked, package missing, ...
        fb = content.get("voice_fallback", "kokoro" if engine == "edge" else "none")
        msg = f"{engine} failed: {type(e).__name__}: {str(e)[:160]}"
        if fb in DEFAULT_VOICE and fb != engine:
            print(msg + f" -> falling back to {fb}")
            shutil.rmtree(work, ignore_errors=True)
            return make({**content, "voice_fallback": "none"}, out, voice=DEFAULT_VOICE[fb], engine=fb, force=force)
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
