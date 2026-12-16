# Daily Engineering Insights

One engineering lesson a day, as a short vertical explainer video plus a written post.
Each weekday has a theme (Java & Spring, system design, frontend, databases, cloud & DevOps,
security, engineering craft), and each post covers why it matters, how it works, an everyday
analogy, a mistake vs. better code example, a mid-level checklist, an interview question and a
small exercise.

The project has four parts:

| Folder | What it is |
|---|---|
| `renderer/` | Python renderer that turns one JSON script into a 1080x1920 MP4 with animated isometric objects, product logos, captions and a poster PNG. No browser, GPU or network needed. |
| `site/` | A small website (one Bun file) that lists the posts and plays the videos. Runs as a Railway Function with a Railway bucket for content. |
| `exercises/` | A starter project per post whose tests fail until you apply the post's fix, with the solution kept apart. The site offers it as a zip under "Try it today". See `site/posts/EXERCISE.md`. |
| `docs/` | The prompt and setup for the daily routine that writes, renders and publishes a post every morning. |

## Render a video

Needs Python 3.10+, Pillow and ffmpeg with libx264. Fonts and icon masks are bundled.

```bash
python3 -m pip install pillow          # if missing
cd renderer
python3 make_video.py examples/2026-12-11-graceful-shutdown.json out
```

`make_video.py` first renders about 45 sample frames and checks for overlapping text
(`out/check/layout-report.txt`, `out/check/contact-sheet.png`). If the check passes it renders
`out/insight-<date>.mp4` and `out/insight-<date>-poster.png`. Use `--check-only` to stop after
the check, `--force` to render anyway, and `NPROC` to set the number of workers.

**Voice-over (optional, free):** add `"voice": "af_bella"` to the script. The captions are
read aloud by [Kokoro](https://github.com/thewh1teagle/kokoro-onnx), an open neural voice that
runs on the CPU, lined up with their timing, and become the video's soundtrack. No voice service
or API key is needed: the first run installs `kokoro-onnx` from PyPI and downloads the model
(about 120 MB, from GitHub) into `~/.cache/insight-kit/kokoro`.
**ElevenLabs voice (optional):** add `"voice_engine": "elevenlabs"` and run with `SITE_URL` set.
The renderer sends each caption to the site's `/admin/tts` (with the publish token), and the site
calls ElevenLabs with `ELEVENLABS_API_KEY` from its Railway variables, so the key never leaves
Railway. If it fails, the run falls back to Kokoro.
Details: "Narration" in `renderer/SCRIPT-FORMAT.md`.
A 2-minute video takes about a minute on 4 CPUs, plus about 2 minutes for the voice-over.

The script format (scenes, stage objects, flows, tokens, captions, code panels) is in
`renderer/SCRIPT-FORMAT.md`; `renderer/README.md` has more detail.

## Deploy the site to Railway

1. Create a Railway project with a **Function** service (Bun) and a **Bucket**.
2. Paste `site/function/index.tsx` as the function's code.
3. Set the variables listed in `site/.env.example` on the function. Point the `BUCKET_*`
   variables at the bucket with Railway variable references, choose a `SITE_USER` /
   `SITE_PASSWORD`, and generate a random `PUBLISH_TOKEN` of 24+ characters.
   For the ElevenLabs voice-over also set `ELEVENLABS_API_KEY` and `ELEVENLABS_VOICE_ID`
   (check with `GET /admin/tts` and the publish token: `{"ok": true, ...}`; the key is never shown).
4. Add a domain. The site stays private (basic auth and `noindex`) until `SITE_PUBLIC=true`.

Health check: `/healthz`. Local preview without a bucket:

```bash
CONTENT_DIR=/path/to/content SITE_USER=me SITE_PASSWORD=pw bun run site/function/index.tsx
```

where the content folder holds `posts/index.json`, `posts/<slug>.json` and `media/<slug>.mp4|jpg`.

### Adding posts

- **By hand:** open `/upload`, pick the post `.json`, the `.mp4` and optionally a `.jpg`/`.png`
  poster together, and upload. The post goes to the top of the list.
- **By script:**
  ```bash
  SITE_URL=https://<your-domain> PUBLISH_TOKEN=... \
    python3 site/tools/publish.py post.json video.mp4 poster.jpg
  ```
  It uploads the three files and updates the live index without dropping older posts.

The post format is in `site/posts/SCHEMA.md`, with a full example post next to it.

## Daily routine

A scheduled Claude Code task writes the day's insight, renders the video with this renderer,
publishes it to the site and sends the video and a short summary to chat. It downloads the
renderer as a kit from this repository, `dist/insight-kit.zip`. A GitHub Action
(`.github/workflows/build-kit.yml`) rebuilds and commits that zip whenever `renderer/` or the
other kit files change on `main`; `site/tools/build_kit.sh` does the same by hand.
See `docs/routine-setup.md` and the prompt in `docs/routine-prompt.md`.

## Secrets

No passwords, tokens or keys are stored in this repository. The site reads them from environment
variables (`site/.env.example` lists the names), and `publish.py` reads `PUBLISH_TOKEN` from the
environment. Keep `.env` files out of git.

## Licences of bundled assets

- Icons: [Tabler Icons](https://tabler.io/icons), MIT.
- Logos: [Simple Icons](https://simpleicons.org), CC0 as a package, but each logo is a trademark of
  its owner. Use them only to identify the product being discussed, never to suggest endorsement.
  Per-brand notes and guideline links are in `renderer/assets/LICENSES.md` and
  `renderer/assets/logos/brands.json`.
- Fonts: Inter and Inter Display (SIL Open Font License 1.1) and DejaVu Sans Mono (free licence);
  licence texts are in `renderer/fonts/`.

The project's own code has no licence file yet, so by default all rights are reserved.
