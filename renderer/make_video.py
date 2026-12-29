#!/usr/bin/env python3
"""One command for the daily insight video. The script comes first, then the voice, then the video.

  python3 make_video.py script.json OUTDIR [--force] [--check-only] [--voice NAME]
                        [--engine elevenlabs|kokoro|edge|espeak] [--silent] [--fixed-timing]

1. checks the setup (Pillow, ffmpeg, bundled fonts and icon masks) and the visual fit check
   (fitcheck.py): a stage whose objects the scene's heading and captions never talk about is
   reported in OUTDIR/check/layout-report.txt; stops here unless --force. This needs no voice,
   so nothing is spent on a script that has to change anyway.
2. voice-over (when the script has "voice", or ELEVENLABS_API_KEY is set, or you pass --voice):
   every caption is voiced on its own, with ElevenLabs when ELEVENLABS_API_KEY is set and the
   offline Kokoro voice otherwise (and as the fallback, for the whole video). See narrate.py.
3. timing from the voice (timing.py): each caption lasts as long as its speech plus a short
   pause, scenes grow or shrink to fit, and their animations are mapped onto the new times.
   The retimed script is saved as OUTDIR/script.timed.json.
4. layout check on the retimed script: renders ~45 sample frames, reports overlapping
   text/objects (OUTDIR/check/layout-report.txt), saves OUTDIR/check/contact-sheet.png; stops
   here if it finds overlaps, unless --force. Re-runs reuse the voiced clips that didn't change.
5. renders OUTDIR/insight-<date>.mp4 with the narration laid at each caption's start (normal
   speed, no squeezing) and OUTDIR/insight-<date>-poster.png, and copies the script to
   OUTDIR/script.json.

With no voice at all (--silent, or no engine works) the planned times are kept and the video is
silent. --fixed-timing (or "timing": "fixed" in the script) uses the older flow: planned times
first, voice sped up to fit them.
"""
import json
import os
import shutil
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)


def setup_ok():
    bad = []
    try:
        import PIL  # noqa: F401
    except ImportError:
        bad.append("Pillow missing: pip install pillow")
    if not shutil.which("ffmpeg"):
        bad.append("ffmpeg missing: apt-get install -y ffmpeg (or pip install imageio-ffmpeg and put its binary on PATH)")
    for f in ("Inter-Bold.otf", "DejaVuSansMono.ttf"):
        if not os.path.exists(os.path.join(HERE, "fonts", f)):
            bad.append(f"font missing: fonts/{f}")
    if not os.path.isdir(os.path.join(HERE, "assets", "png")):
        bad.append("icon masks missing: assets/png (run tools/make_masks.py with cairosvg)")
    return bad


def _arg(flag):
    return sys.argv[sys.argv.index(flag) + 1] if flag in sys.argv else None


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    script, out = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
    bad = setup_ok()
    if bad:
        sys.exit("setup problem:\n  " + "\n  ".join(bad))
    content = json.load(open(script))
    for k in ("date", "eyebrow", "topic", "scenes"):
        if k not in content:
            sys.exit(f"script is missing '{k}'")
    if "--fixed-timing" in sys.argv or content.get("timing") == "fixed":
        return main_fixed(script, out, content)
    os.makedirs(os.path.join(out, "check"), exist_ok=True)
    force = "--force" in sys.argv
    t0 = time.time()

    doodle = content.get("style") == "doodle"
    # 1. does each picture show what its scene says? (no voice spent yet)
    import fitcheck
    fit, notes = ([], ["visual fit check: not used for the doodle style"]) if doodle else fitcheck.check(content)
    rep = os.path.join(out, "check", "layout-report.txt")
    open(rep, "w").close()
    if fit or notes:
        with open(rep, "a") as fh:
            fh.write("Visual fit (does each picture show what its scene says?):\n" + "\n".join(fit + notes) + "\n\n")
        print("\n".join(fit + notes))
    else:
        print("visual fit check: every object matches its scene")
    if fit and not force:
        sys.exit("visual fit check found pictures that don't match their scene (see check/layout-report.txt); "
                 "fix the script and run again, or pass --force")

    # 2. voice every caption, 3. let the voice set the timing
    clips, timed = None, content
    voice, engine = _arg("--voice"), _arg("--engine")
    wants_voice = voice or engine or content.get("voice") or content.get("voice_engine") \
        or os.environ.get("ELEVENLABS_API_KEY")
    if wants_voice and "--silent" not in sys.argv:
        import narrate
        import timing
        try:
            eng, used, clips = narrate.synthesize(content, out, voice=voice, engine=engine)
            print(f"voice-over: {eng}, {used}, {len(clips)} captions, {sum(d for _, d in clips):.1f}s of speech")
            continuous = eng == "elevenlabs" and content.get("voice_mode", "narration") == "narration"
            timed, notes = timing.retime(content, [d for _, d in clips], gap=0.0 if continuous else timing.GAP)
            print("timing from the voice: " + "; ".join(notes))
            wpath = os.path.join(out, "voice", "words.json")
            if os.path.exists(wpath):  # when each word is spoken, from the one-take narration
                ws = json.load(open(wpath))
                caps = [c for sc in timed["scenes"] for c in sorted(sc.get("captions", []), key=lambda c: c["a"])]
                for c, w in zip(caps, ws):
                    if len(w) == len(c["text"].split()):
                        c["words"] = w
        except narrate.Unavailable as e:
            print(f"WARNING: no narration, the video will be silent and keep the planned times: {e}")
    timed_path = os.path.join(out, "script.timed.json")
    with open(timed_path, "w") as fh:
        json.dump(timed, fh, ensure_ascii=False, indent=1)

    # 4. layout check on the final timing
    render = [sys.executable, os.path.join(HERE, "doodle.py" if doodle else "render.py"), timed_path]
    rc = subprocess.run(render + [os.path.join(out, "check"), "--check"]).returncode
    if fit or notes:  # render.py rewrote the report; put the fit notes back on top
        body = open(rep).read()
        with open(rep, "w") as fh:
            fh.write("Visual fit (does each picture show what its scene says?):\n" + "\n".join(fit + notes)
                     + "\n\n" + body)
    if rc and not force:
        sys.exit("layout check found overlaps (see check/layout-report.txt); fix the script and run again "
                 "(voiced captions that didn't change are reused), or pass --force")
    if "--check-only" in sys.argv:
        return

    # 5. render, then lay each clip at its caption's start
    mp4 = os.path.join(out, f"insight-{content['date']}.mp4")
    subprocess.run(render + [mp4], check=True)
    if clips:
        wav = narrate.place(timed, clips, out)
        narrate.mux(mp4, wav)
    poster_t = timed.get("poster_at", timed["scenes"][0]["dur"] - 0.25)
    poster = os.path.join(out, f"insight-{content['date']}-poster.png")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(poster_t), "-i", mp4, "-frames:v", "1", poster], check=True)
    if os.path.abspath(script) != os.path.join(out, "script.json"):
        shutil.copy(script, os.path.join(out, "script.json"))
    total = sum(s["dur"] for s in timed["scenes"])
    print(f"done in {time.time() - t0:.0f}s ({total:.1f}s video):\n  {mp4}\n  {poster}")


def main_fixed(script, out, content):
    """The older flow: planned times first, then the voice sped up to fit them."""
    os.makedirs(out, exist_ok=True)
    render = [sys.executable, os.path.join(HERE, "render.py"), script]
    t0 = time.time()
    rc = subprocess.run(render + [os.path.join(out, "check"), "--check"]).returncode
    print(f"layout check took {time.time() - t0:.0f}s")
    import fitcheck
    fit, notes = fitcheck.check(content)
    rep = os.path.join(out, "check", "layout-report.txt")
    if fit or notes:
        with open(rep, "a") as fh:
            fh.write("\n\nVisual fit (does each picture show what its scene says?):\n" + "\n".join(fit + notes) + "\n")
        print("\n".join(fit + notes))
    else:
        print("visual fit check: every object matches its scene")
    if (rc or fit) and "--force" not in sys.argv:
        sys.exit("layout check found " + " and ".join(x for x, bad in (("overlaps", rc), ("pictures that don't match "
                 "their scene", fit)) if bad) + " (see check/layout-report.txt); fix the script and run again, "
                 "or pass --force")
    if "--check-only" in sys.argv:
        return
    wav = None
    voice, engine = _arg("--voice"), _arg("--engine")
    if (voice or content.get("voice")) and "--silent" not in sys.argv:
        import narrate
        try:
            wav, problems = narrate.make(content, out, voice=voice, engine=engine, force="--force" in sys.argv)
            print("\n".join(problems) if problems else "narration: every caption fits")
            if wav is None:
                sys.exit("narration doesn't fit the captions (see narration-report.txt); shorten those captions "
                         "or lengthen their scenes and run again, or pass --force")
        except narrate.Unavailable as e:
            print(f"WARNING: no narration, the video will be silent: {e}")
    mp4 = os.path.join(out, f"insight-{content['date']}.mp4")
    subprocess.run(render + [mp4], check=True)
    if wav:
        narrate.mux(mp4, wav)
    poster_t = content.get("poster_at", content["scenes"][0]["dur"] - 0.25)
    poster = os.path.join(out, f"insight-{content['date']}-poster.png")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(poster_t), "-i", mp4, "-frames:v", "1", poster], check=True)
    if os.path.abspath(script) != os.path.join(out, "script.json"):
        shutil.copy(script, os.path.join(out, "script.json"))
    print(f"done in {time.time() - t0:.0f}s:\n  {mp4}\n  {poster}")


if __name__ == "__main__":
    main()
