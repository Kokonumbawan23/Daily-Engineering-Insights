# Hands-on exercise format

A post's "Try it today" can come with a **starter project**: a small project whose tests fail
until the reader applies the post's fix. The site shows it under the exercise steps with a
**Download the starter (.zip)** button, a file browser, and a **Show the solution** panel.

## The bundle

One JSON object:

```json
{
  "format": 1,
  "date": "2026-12-14",
  "title": "Free the connection while the partner is slow",
  "minutes": 25,
  "stack": "Java 21 · Spring Boot 4.1 · JUnit 5 · H2",
  "run": "mvn test",
  "expect": "3 of 6 tests fail until you fix TopUpService",
  "edit": ["src/main/java/dev/insight/topup/TopUpService.java"],
  "files":    { "pom.xml": "...", "README.md": "...", "src/test/java/...Test.java": "...", "...": "..." },
  "solution": { "src/main/java/dev/insight/topup/TopUpService.java": "..." }
}
```

- `files` is the starter project, path to text. It must hold at least one test, and some of the
  tests must fail.
- `solution` holds only the files the fix changes. Copied over the starter, every test passes.
- `edit` names the files the reader is meant to change (shown on the page).
- Limits: 60 files, about 300 KB of text, plain relative paths.

## Where a bundle can live

1. **In the post**, as `exercise.project` in `posts/<slug>.json`. Nothing else to upload.
2. **In this repository**, as `exercises/<date>-<topic>/` with `starter/`, `solution/` and
   `exercise.meta.json`. `python3 site/tools/exercise.py pack exercises/<folder>` writes
   `exercise.json` and refreshes `exercises/index.json`. The site finds it by the post's date.

## Checking one

```bash
python3 site/tools/exercise.py check exercises/<folder>   # or a bundle .json, or a post .json
```

It runs `run` on the starter (must fail) and on starter + solution (must pass).
Exit 0 = fine, 1 = broken, 2 = couldn't run here (for example no Maven). The
"Check exercises" GitHub Action runs it for every folder in `exercises/`.

## From the daily routine

The routine writes the project into a folder (`exercise.meta.json`, `starter/`, `solution/`),
then runs:

```bash
python3 ./insight-kit/exercise.py attach ./exercise post.json
```

`attach` checks it the same way and, only when the starter fails and the solution passes,
adds it to `post.json` as `exercise.project`. Exit 1 means the exercise is broken (fix it and
try again); exit 2 means it couldn't be run there (no Java or Maven, or no network for the
build). In both cases `post.json` is left as it was, so the post still publishes with its plain
"Try it today" steps.

## Writing a good one

- One idea, the post's fix. 15 to 30 minutes.
- Tests that fail for the reason the post explains, with a message that says so in plain words.
  Prefer deterministic tests (latches, fakes, small pools and short timeouts) over timing.
- Include one or two guard tests that pass before and after, so a careless fix (deleting the
  annotation, swallowing the error) still fails.
- Fast: no Docker, no network beyond the build tool's own downloads, in-memory database.
- Keep it public-safe: generic names (payment-service, wallet, partner bank), no employer names.
