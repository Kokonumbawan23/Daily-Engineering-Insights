#!/usr/bin/env python3
"""Voice-over for an insight video: reads each caption aloud and lines it up with the video.

  python3 narrate.py script.json OUTDIR [--voice NAME] [--engine edge|espeak] [--force]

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
  edge    Microsoft Edge's online neural voices through the free `edge-tts` package
          (pip install edge-tts). Natural, no API key, but needs network access to
          speech.platform.bing.com, and it is an unofficial use of that service.
  espeak  espeak-ng, fully offline, robotic. Useful for testing timing, or as a fallback.

Script keys (all optional, top level)
  "voice": "en-US-AndrewNeural"     edge voice name (Indonesian: id-ID-ArdiNeural, id-ID-GadisNeural)
  "voice_rate": "+5%"               base speaking rate for edge
  "voice_engine": "edge"            or "espeak"
  "voice_fallback": "none"          "espeak" to use espeak when edge fails; "none" keeps the video silent
Per caption: "say": "..." replaces the text that is spoken (pronunciation fixes,
  e.g. "SIGTERM" -> "sig term"); the caption on screen still shows "text".
"""
import asyncio
import json
import os
import re
import shutil
import subprocess
import sys

MAX_SPEEDUP = 1.3      # faster than this sounds rushed
TAIL = 0.15            # seconds of silence kept between two clips
MAX_LAG = 0.8          # how far speech may trail its caption before it counts as out of sync
SR = 48000
DEFAULT_VOICE = {"edge": "en-US-AndrewNeural", "espeak": "en-us"}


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
    engine = engine or content.get("voice_engine", "edge")
    voice = voice or content.get("voice") or DEFAULT_VOICE[engine]
    clips, total = plan(content)
    work = os.path.join(out, "narration.parts")
    os.makedirs(work, exist_ok=True)
    report = [f"engine={engine} voice={voice} clips={len(clips)} video={total:.1f}s"]

    ext = "mp3" if engine == "edge" else "wav"
    items = [(c["text"], os.path.join(work, f"raw{i:03d}.{ext}")) for i, c in enumerate(clips)]
    try:
        if engine == "edge":
            synth_edge(items, voice, content.get("voice_rate", "+0%"))
        else:
            synth_espeak(items, voice)
    except Exception as e:  # network blocked, package missing, ...
        fb = content.get("voice_fallback", "none")
        msg = f"{engine} failed: {type(e).__name__}: {str(e)[:160]}"
        if engine == "edge" and fb == "espeak":
            print(msg + " -> falling back to espeak")
            path, probs = make({**content, "voice": None}, out, voice=DEFAULT_VOICE["espeak"], engine="espeak",
                               force=force)
            return path, probs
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
