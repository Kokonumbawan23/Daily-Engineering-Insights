#!/usr/bin/env python3
"""One command for the daily insight video.

  python3 make_video.py script.json OUTDIR [--force] [--check-only] [--voice NAME] [--engine kokoro|edge|espeak] [--silent]

1. checks the setup (Pillow, ffmpeg, bundled fonts and icon masks)
2. layout check: renders ~45 sample frames, reports overlapping text/objects
   (OUTDIR/check/layout-report.txt) and saves OUTDIR/check/contact-sheet.png
   to look at; then the visual fit check (fitcheck.py): a stage whose objects the scene's
   heading and captions never talk about (a shop drawn for a bank analogy) is reported in the
   same file; stops here if it finds either, unless --force
3. narration (only when the script has "voice" or you pass --voice): reads every
   caption aloud (Kokoro offline, or ElevenLabs through the site; see narrate.py) and checks that
   the speech fits the captions' timing (OUTDIR/narration-report.txt); stops if it
   doesn't, unless --force. If no voice can be made, it warns and the video stays
   silent. --silent skips it.
4. renders OUTDIR/insight-<date>.mp4 (with the narration as its soundtrack) and
   OUTDIR/insight-<date>-poster.png, and copies the script to OUTDIR/script.json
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
