# Insight video renderer

Turns one JSON script into a 1080x1920 MP4 (about 2 minutes) with animated isometric objects,
real product logos, captions and a progress bar, plus a poster PNG. No browser, no GPU, no
network needed at render time. With `"style": "doodle"` it draws hand-drawn sketches on a white
board instead (`doodle.py`, see SCRIPT-FORMAT.md "Doodle style").

## One command

```bash
python3 make_video.py path/to/script.json OUTDIR
```

It does three things:

1. Checks the setup (Pillow, ffmpeg, bundled fonts, icon masks) and the script's top-level keys.
2. Layout check: renders about 45 sample frames, writes `OUTDIR/check/layout-report.txt` and
   `OUTDIR/check/contact-sheet.png`, then the visual fit check (a picture that the scene's
   captions never talk about, like a shop front for a bank analogy, goes in the same report).
   If anything overlaps or doesn't fit, it stops with exit code 1
   (pass `--force` to render anyway, `--check-only` to stop after the check).
3. Narration, only if the script has `"voice"` (or you pass `--voice`): reads each caption aloud
   with an offline neural voice (Kokoro), checks the speech fits the caption timing
   (`OUTDIR/narration-report.txt`) and stops if it doesn't (unless `--force`). If no voice can
   be made, it warns and the video stays silent. `--silent` skips it.
4. Renders `OUTDIR/insight-<date>.mp4` (with the narration as its soundtrack) and
   `OUTDIR/insight-<date>-poster.png`, and copies the script to `OUTDIR/script.json`.

Time on 4 CPUs: about 5 s for the check, about 2 minutes for the voice-over (voiced clips are
cached in `OUTDIR/narration.cache`, so a re-run only voices changed captions) and about
1 minute for a 2-minute video.
Set `NPROC` to change the number of worker processes.

Example (today's checked script):

```bash
python3 make_video.py examples/2026-12-11-graceful-shutdown.json /tmp/out
```

The script format is in `SCRIPT-FORMAT.md`.

## What it needs

| Needed | Status in the Claude cloud image | If missing |
|---|---|---|
| Python 3.10+ | 3.13 installed | |
| Pillow | 13.0 installed | `python3 -m pip install pillow` |
| ffmpeg (with libx264) | 6.1 installed | `apt-get install -y ffmpeg` |
| Fonts | bundled in `fonts/` (Inter, DejaVu Sans Mono) | nothing to install |
| Icons and logos | pre-rendered masks bundled in `assets/png/` | nothing to install |
| kokoro-onnx (only for narration) | not installed | installed automatically on first use (`pip install kokoro-onnx==0.6.1`); the model files (about 120 MB) are downloaded once from the kokoro-onnx GitHub release and checked by SHA-256 |
| edge-tts (optional online voice) | not installed | `python3 -m pip install edge-tts`; needs `speech.platform.bing.com`, which often drops connections from cloud machines |
| espeak-ng (optional robotic voice) | not installed | `apt-get install -y espeak-ng` |

`cairosvg` is only needed to add new SVG icons or logos (`tools/make_masks.py`), not to render.

Tested from a fresh copy of this folder with cairosvg made unavailable on purpose: check plus
render finished in about 61 s and produced the MP4, poster and script copy.

## Files

- `make_video.py`: the one command above.
- `render.py`: scenes, parts, captions, encoding (`render.py script.json out.mp4`,
  `--stills 3,10.5` for single frames, `--check` for the layout check alone).
- `narrate.py`: voice-over from the captions (`narrate.py script.json OUTDIR` to try a voice;
  see "Narration" in `SCRIPT-FORMAT.md`).
- `iso.py`: isometric object builders (pod, server, load balancer, database, pool, queue,
  counter with clerk, browser, document, cloud, icon block, phone, building, Kubernetes tile,
  shop, person).
- `fitcheck.py`: the visual fit check (does each stage show what its scene says?), run by
  `make_video.py` after the layout check.
- `assets/`: about 190 Tabler icons and 11 Simple Icons logos (SVG), their masks in `assets/png/`, and
  `LICENSES.md`.
- `fonts/`: bundled fonts and their licences.
- `tools/make_masks.py`: rebuilds `assets/png/` from the SVGs.
- `examples/`: checked example scripts (Kubernetes graceful shutdown; remote calls inside
  `@Transactional` with a bank-counter analogy).
