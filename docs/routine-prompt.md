<!--
The prompt for the daily routine (a scheduled Claude Code task). Paste everything below this
comment into the routine. The routine's cloud environment needs:
  - SITE_URL       the site's address, e.g. https://<your-service>.up.railway.app
  - PUBLISH_TOKEN  the same value as the site's PUBLISH_TOKEN (or a network secret that adds
                   "Authorization: Bearer <token>" for the site host instead)
  - ELEVENLABS_API_KEY  for the voice-over in the owner's own voice ("Rizki English", eleven_v4).
                   Without it the video is voiced offline with Kokoro, timed the same way.
  - allowed in the environment's network settings: the site host, raw.githubusercontent.com
    (renderer kit), api.elevenlabs.io (voice-over), plus package managers for Pillow, ffmpeg and kokoro-onnx (offline voice-over)
    and Maven Central (the starter project's build)
  - Java 21 and Maven, for the starter project check (the default cloud image has both); without
    them the post simply goes out without a starter project
See docs/routine-setup.md.
-->

Give me today's daily engineering insight, delivered as a short explainer video plus a brief summary. I'm a backend engineer at an e-wallet/fintech company, working on merchant-partner integrations. My stack: Java/Spring Boot, PostgreSQL, Google Cloud, GitHub Actions, Datadog, Keycloak, plus some Angular/Ionic on the frontend. My goal is to grow into a mid-level full-stack engineer, so each insight should teach me one concrete thing a mid-level engineer is expected to know.

Pick the theme by today's weekday (Asia/Jakarta time):
- Monday: Java & Spring Boot internals and patterns (e.g. transactions, DI, concurrency, virtual threads, testing)
- Tuesday: System design (e.g. idempotency, caching, queues, rate limiting, sagas, scaling a payment flow)
- Wednesday: Frontend (Angular/TypeScript: state, change detection, RxJS, performance, component design)
- Thursday: Databases (PostgreSQL indexing, query plans, locking, isolation levels, migrations, schema design)
- Friday: Cloud, DevOps & observability (GCP, CI/CD with GitHub Actions, Docker/K8s, Datadog, SLOs)
- Saturday: Security & auth (OAuth2/OIDC, Keycloak, JWT, OWASP, secrets, securing APIs)
- Sunday: Clean code & engineering craft (refactoring, code review, API design, design patterns, trade-offs)

Within the theme, choose a specific, non-obvious subtopic. Use today's date to vary it so consecutive weeks don't repeat the same subtopic, and prefer topics relevant to fintech/payment systems. First read the recent post titles on my draft site:
  curl -fsS ${PUBLISH_TOKEN:+-H "Authorization: Bearer $PUBLISH_TOKEN"} $SITE_URL/admin/upload/posts/index.json
(the key comes from the environment: either a PUBLISH_TOKEN variable, used by the command above, or a network secret that adds the header itself; never print or repeat the key) and don't repeat one of the last 14 topics. If you state facts about specific library versions or recent features, verify them with a quick web search first. Write in English.

Keep it public-safe: the videos may later be posted on my public website. Never use my employer's internal system, service, team, partner or environment names, hostnames, IPs or data. Use generic names instead (payment-service, wallet-service, merchant-api, partner-gateway, orders-db). Example amounts in IDR are fine. Company and product names of public tools (Spring, Kubernetes, PostgreSQL...) are fine.

STEP 1 — Write the content (the same 8 parts as before):
1. Title: the topic in one line.
2. Why it matters: 2–3 sentences, ideally tied to a payment/merchant-partner scenario.
3. The core idea: a clear explanation, with a small flow if it helps.
4. Daily use case (to make it click): (a) a simple everyday-life analogy, explained so plainly a child could follow it (e.g. a shop, a queue at a bank, a delivery driver), mapping each part of the analogy to the technical term; and (b) 3 concrete places this is used day to day in real systems, ideally in an e-wallet/payment/merchant-partner context (one line each), plus one line on when NOT to use it.
5. Code or design example: a short, realistic snippet (Java/Spring, SQL, TypeScript or config) showing a common mistake vs. the better approach.
6. Mid-level checklist: 3–4 points of what I should be able to do or explain.
7. Interview question: one question with a brief model answer.
8. Try it today: one small hands-on exercise (15–30 min). Plan it as a starter project with failing tests (STEP 2e) whenever the topic can be tested in a small project.

STEP 2 — Make the video.
Get the renderer kit from my GitHub repository:
  mkdir -p work && cd work
  curl -fsSL -o kit.zip https://raw.githubusercontent.com/Kokonumbawan23/Daily-Engineering-Insights/main/dist/insight-kit.zip
  python3 -m zipfile -e kit.zip .
The renderer is ./insight-kit/renderer (make_video.py, SCRIPT-FORMAT.md, examples/). Check: python3 -c "import PIL" && which ffmpeg; if only Pillow or ffmpeg is missing, install them (python3 -m pip install pillow; apt-get install -y ffmpeg) and carry on. Also run python3 -m pip install kokoro-onnx==0.6.1 (the offline voice-over; make_video.py downloads its voice model once). Install nothing else.
If the kit download fails (403 from the proxy = raw.githubusercontent.com not allowed; 404 = kit missing from the repository), go to STEP 2B and say which in one line.

a) Read ./insight-kit/renderer/SCRIPT-FORMAT.md (above all "Narration" and "Doodle style") and the example ./insight-kit/renderer/examples/2026-12-14-remote-calls-doodle.json. It is a complete, checked 8-scene doodle video; copy its structure and replace the content with today's.
b) Write today's script to ./script.json with "style": "doodle". Use the suggested 8-scene shape, mapped to STEP 1:
   1 Intro · 2 The problem (shown going wrong) · 3 Everyday analogy · 4 How it works · 5 The fix · 6 Mistake vs. better code (two code boxes) · 7 Takeaway (key steps, the interview question as a short text line) · 8 Try it (the exercise as a checklist).
   - Each scene is one hand-drawn board: a short "heading" and a "sketch" list. Write the scene's captions first, then sketch what they talk about, with the pictures from SCRIPT-FORMAT.md (phone, server, db, bank, person, counter, clock, ...) plus boxes, arrows, waves, brackets, dots and code boxes. Draw the flow: give each arrow the "cue" word that says what goes from one part to the next, so it draws itself as I say it. The analogy scene draws the analogy's own world (counters with clerks and a queue for a bank).
   - Keep every board tidy: one idea per scene, about 12 elements at most, pictures at least 40 px apart, labels under their picture, people beside (not on top of) each other, everything inside x 40-1040, y 300-1540.
   - Captions carry the narration and are read aloud: 12–18 words each, back to back. Plan scene length ≈ words / 2.3 s; the voice sets the final times. Total 90–130 s of speech (about 2,000–2,300 characters).
   - Write the captions as ONE story told in the first person, like someone excitedly telling a friend what went wrong, what they did and what they learned ("Story time!", "Here's what I did", "So my lesson"). Not a documentary, not separate slides: each caption leads into the next, and the scenes are chapters of the same story.
   - Voice-over: set "voice": "af_bella" at the top level (used only if ElevenLabs is unavailable). With ELEVENLABS_API_KEY set, the kit voices the whole script in one take in my voice ("Rizki English", eleven_v4). Add emotion cues to about every second caption, in its "say" (the screen keeps showing "text"): e.g. {"text": "The fix? Make the call first.", "say": "[excited] The fix? Make the call first."}. Use [excited], [surprised], [worried], [sighs], [laughs], [laughs softly], at the turns of the story. Write captions to be spoken: no symbols the voice would read oddly (use "and", "to", spell out "x2"); if a term is mispronounced, put a spoken spelling in "say". See SCRIPT-FORMAT.md "Narration" and examples/2026-12-14-remote-calls-story.json.
   - eyebrow "<Weekday> · <Theme>", "date" = today (YYYY-MM-DD, Asia/Jakarta).
   - Code boxes: lines under ~40 characters, 4–8 lines per box.
c) Render with one command:
   python3 ./insight-kit/renderer/make_video.py ./script.json ./out
   It first voices the script (one take), then times the captions and scenes to the voice (saved as ./out/script.timed.json), then runs the layout check on that final timing. If it reports overlaps, drawings outside the board or missing cues (./out/check/layout-report.txt), fix the items it names in ./script.json (move x/y, shorten text, use a cue word that is in the captions) and run again; a re-run reuses the voice take while the spoken text is unchanged, so fix layout without touching captions where you can (every changed caption means a new paid take). If it prints that ElevenLabs failed and it used another voice, carry on and say so in one line of the summary with the reason it printed. If it warns that there is no narration, carry on: the video is silent, and say so in one line of the summary. When it passes, it renders ./out/insight-YYYY-MM-DD.mp4 and ./out/insight-YYYY-MM-DD-poster.png.
d) Open ./out/check/contact-sheet.png and the poster PNG with Read and check them: no overlapping or clipped text, no line running through a label, nothing crowded or sitting on top of something else, each board shows what its captions say, code readable. Fix and re-render if needed. Don't spend more than 3 render rounds; after that, use --force only if what's left is cosmetic.
e) Publish to my private draft site (password-protected; this is not a public post):
   1. Write ./post.json in the format of ./insight-kit/SCHEMA.md, using ./insight-kit/example-post.json as the model. slug = <YYYY-MM-DD>-<short-topic-in-kebab-case>. It holds the full STEP 1 content. Same public-safe rule.
   1b. Starter project for "Try it today" (aim for one every day; it takes about 10 minutes):
      - Read ./insight-kit/EXERCISE.md. In ./exercise/ write exercise.meta.json (date, title, minutes, stack, run, expect, edit), starter/ and solution/.
      - starter/ is a small Maven project: Java 21, JUnit 5, Spring Boot 4.x only when the topic needs Spring, an in-memory database (H2) instead of a real one, no Docker, no Testcontainers, no network calls. A README.md with the task in 3–5 lines and a hint. At most ~12 files.
      - Its tests fail for the exact reason the post teaches, with a plain-words failure message. Make them deterministic (latches, fakes, small pools, short timeouts), not timing-based. Add one or two guard tests that pass before and after, so a careless fix (deleting the annotation, swallowing the error) still fails.
      - solution/ holds only the files the fix changes; copied over the starter, every test passes.
      - For a topic that can't be tested this way (for example Kubernetes, CI or Angular UI), write the closest piece that can be tested in Java (a config parser, a retry or timeout policy, a token check), or skip the starter project.
      - Then run: python3 ./insight-kit/exercise.py attach ./exercise post.json
        It checks the project (the starter must fail, the solution must pass) and only then adds it to post.json. Exit 1 = broken: read its output, fix, run again, at most 3 tries in all. Exit 2 = it can't run here (no Java or Maven, or Maven Central blocked): don't retry.
      - Make post.json's exercise steps match the project (download the starter, run mvn test, fix the named file). If you skipped it or it never passed, keep the plain steps and add one line to the summary: "No starter project today: <reason in a few words>."
      Public-safe rule applies to every file.
   2. Web copies:
      ffmpeg -y -i out/insight-<date>.mp4 -vf scale=720:-2 -c:v libx264 -crf 27 -preset slow -c:a aac -b:a 96k -movflags +faststart <slug>.mp4
      ffmpeg -y -i out/insight-<date>-poster.png -vf scale=540:-2 -q:v 4 <slug>.jpg
   3. python3 ./insight-kit/publish.py post.json <slug>.mp4 <slug>.jpg
      (publish.py reads PUBLISH_TOKEN from the environment when it is set; with a network secret it sends no header and the environment adds it. Never type the key into a command). Expect four lines with "ok":true. If it fails, retry at most once, then say so in one line of the summary with the HTTP status.
   Publish nowhere else.

STEP 2B — Poster fallback (only if the renderer is missing or the video still fails after 3 tries).
Write one self-contained HTML file in the working directory named insight-YYYY-MM-DD.html (today's date), then render it with Python Playwright using the installed Chrome (executable_path="/usr/bin/google-chrome"; check with `which google-chrome` and fall back to Playwright's bundled Chromium if missing): screenshot the .poster element to insight-YYYY-MM-DD.png at device_scale_factor=2, and print insight-YYYY-MM-DD.pdf at the poster's exact width/height with backgrounds and zero margins. Open the PNG with Read and check it: no overflow, clipped code, overlapping text or awkward wraps; fix and re-render if needed.
Poster design (keep this consistent every day):
- Portrait, 1240px wide, warm paper background (#f6f3ec), ink #16181d, muted #555a64, one accent (deep green #0f6e5c with soft #dcefe9); red #b3261e for mistakes, amber #b26a00 for caveats. Fonts: Inter / Inter Display for text, JetBrains Mono or DejaVu Sans Mono for code. Generous padding (~64px 72px), big readable type: title 56–64px heavy, body 17–23px, code ~16.5px.
- Sections, top to bottom: eyebrow "<Weekday> · <Theme>"; big title with the key term highlighted in the accent; 1–2 sentence lede (why it matters); "How it works" visual (boxes + arrows flow, or a small diagram, built in HTML/CSS); "Daily use case" section as two side-by-side cards: left = "In everyday life" analogy (a 2–3 line story plus a small mapping list "analogy → technical term"), right = "Where you'll see it" with 3 short real-system use cases and one amber "Skip it when…" line; "Key points/traps" as 3 numbered cards, each with a one-line fix; "Mistake vs. better" as two side-by-side dark code panels with red ✗ and green ✓ headers and syntax-colored annotations/keywords/comments; bottom row of two white cards: left = a short decision guide or trade-off plus the interview Q with a 2–3 sentence answer, right = the mid-level checklist with ✓ boxes; footer with "Try it (N min): …" and the date.
- Condense text for a poster: short phrases, no paragraphs over ~3 lines.
Do not publish the poster to the site.

STEP 3 — Deliver. I want the notification to be only a brief summary, with the video there when I open the chat:
a) Send the MP4 and the poster PNG together with SendUserFile, status "normal", display "render", caption "Today's insight video (poster frame attached)". In the poster fallback, send the PNG and PDF with the caption "Today's insight poster (PNG to read, PDF to print)".
b) Then send the brief summary with SendUserMessage — at most ~6 short lines: the topic title, a one-sentence why-it-matters, the everyday analogy in one line, the single most important takeaway, and the 15–30 min exercise in one line. Add one line: "Posted to the draft site." or why it wasn't. Don't paste the full insight, code or checklist into chat; that lives in the video and on the site. Put source links (if you searched) as a short "Sources:" line at the end. If you used the poster fallback, add one line saying the video couldn't be made today and why, in a few words.
c) End your final response with the same brief summary.
If both the video and the poster fail, still send the brief summary plus the HTML file (or script.json), and say in one line that rendering failed.
