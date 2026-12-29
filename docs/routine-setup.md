# Daily routine setup

The routine is a scheduled Claude Code task that runs every morning (08:45 Asia/Jakarta). Each run:

1. Picks the day's theme by weekday and a topic it hasn't covered in the last 14 posts
   (it reads `GET $SITE_URL/admin/upload/posts/index.json`).
2. Writes the 8-part insight, then a video script in the format of `renderer/SCRIPT-FORMAT.md`.
3. Downloads the renderer kit from this repository (`dist/insight-kit.zip` on `main`),
   runs `make_video.py` (layout check, voice-over, then render), and checks the contact sheet and poster.
4. Publishes the post, a web copy of the video and a poster JPG with `publish.py`.
5. Sends the MP4, the poster and a short summary to chat. If the renderer is missing or the
   video fails three times, it falls back to a single HTML/PNG/PDF poster.

The full prompt is `docs/routine-prompt.md`.

## One-time setup

In the routine's cloud environment:

- Allow the site's host, `raw.githubusercontent.com` (for the kit), `api.elevenlabs.io` (the
  voice-over) and package managers (so it can install Pillow, ffmpeg and kokoro-onnx).
- Set `ELEVENLABS_API_KEY` as an environment variable for the voice-over in the owner's voice
  ("Rizki English", eleven_v4, one take per video, about 1,060 credits for 2 minutes). Without
  it, or if ElevenLabs fails, the video is voiced offline with Kokoro (its model is downloaded
  from a GitHub release). Either way the voice is made first and the video is timed to it.
- Set `SITE_URL` and `PUBLISH_TOKEN` as environment variables, or add a network secret for the
  site host with header `Authorization: Bearer <token>` and leave `PUBLISH_TOKEN` unset.
  The token never goes in the prompt.

In this repository:

- The kit lives at `dist/insight-kit.zip`. The `Build renderer kit` GitHub Action rebuilds and
  commits it whenever `renderer/`, `site/tools/publish.py` or the post schema changes on `main`
  (it also runs a layout check from the built kit). You can run it by hand from the Actions tab,
  or run `site/tools/build_kit.sh` locally and commit the zip.
- The old way still works: upload the zip on the site's `/upload` page and point the prompt's
  download at `$SITE_URL/admin/upload/kit/insight-kit.zip` (with the publish token).

## Getting the renderer straight from GitHub instead

Because this repository is public, a run can skip the kit download and fetch the renderer from
GitHub (the environment must allow `codeload.github.com`):

```bash
curl -fsSL https://codeload.github.com/Kokonumbawan23/Daily-Engineering-Insights/tar.gz/main | tar xz
# renderer: ./Daily-Engineering-Insights-main/renderer
```

Pinning a tag or commit instead of `main` keeps a bad push from breaking the next morning's run.
