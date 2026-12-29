# Script format (script.json)

One JSON file describes one video. `examples/` holds complete, checked scripts: `2026-12-11-graceful-shutdown.json` (Kubernetes,
8 scenes, 116 s, every part type) and `2026-12-14-remote-calls-transactional.json` (a bank-counter
analogy with `counter`, `queue` and `pool`), and `2026-12-14-remote-calls-story.json`, the same video told
as one first-person story with emotion cues for the ElevenLabs voice (see "Narration"), and
`2026-12-14-remote-calls-doodle.json`, that story in the hand-drawn doodle style (see "Doodle style"). Copy their structure and timing and change the
content; pick the objects from your own captions (see "Pick visuals from the script").

Canvas: 1080 x 1920 (portrait), 30 fps. Coordinates are pixels from the top-left.

## Top level

```json
{
  "date": "2026-12-11",                 // used in the output file names
  "eyebrow": "Friday · Cloud & DevOps",  // small green label, top-left of every scene
  "topic": "Graceful shutdown on Kubernetes",
  "crf": 20,                             // optional, x264 quality (lower = bigger file)
  "poster_at": 5.75,                     // optional, seconds into the video for the poster PNG
                                         // (default: end of scene 1, i.e. the title card)
  "voice": "af_bella",                   // optional: read the captions aloud (see Narration)
  "scenes": [ ... ]
}
```

## Scene

```json
{
  "chapter": "How it works",   // shown top-right with the progress bar ("4/8 · How it works")
  "dur": 20,                    // seconds
  "heading": "What really happens",   // optional big heading (y 168 to 310)
  "kicker": "Two things start at the same moment",  // optional grey line under the heading
  "parts": [ ... ],             // drawn in order; times in parts are seconds from scene start
  "captions": [ {"a": 0, "b": 6, "text": "..."} ],  // subtitle pill at the bottom, one at a time
  "fade_out": 0.35              // optional
}
```

Layout zones (keep to these or the frame check will complain):

| Zone | y range | Notes |
|---|---|---|
| Header (eyebrow, progress) | 0 to 80 | drawn for you |
| Heading + kicker | 168 to 310 | only if the scene has a heading |
| Content | 340 to about 1560 | x from 80 to 1000 (`X0` = 80, width 920) |
| Caption | centred at 1690 | at most about 2 lines (about 90 characters) |

Captions carry the narration. Aim for 12 to 18 words each, 4 to 6 seconds on screen, no gaps.
Plan a scene's length from its captions: about 2.5 words per second.

## Narration (optional voice-over)

With a top-level `"voice"` (or an ElevenLabs key in the environment), `make_video.py` reads the
captions aloud and uses that as the video's soundtrack. Without either, the video is silent.

### Voice first, then timing

The voice is made **before** the video. `make_video.py` voices every caption, then sets each
caption's `a`/`b` and each scene's `dur` from how long the voice actually takes, then renders.
So the `a`, `b` and `dur` you write are a plan: they fix the order of captions and when parts
appear relative to each other, and the voice stretches or shrinks them. Parts keep their place
in the scene (a part at the middle of the planned scene stays at the middle). The final times
are saved in `OUTDIR/script.timed.json`. `"timing": "fixed"` (or `--fixed-timing`) keeps the
old way, where the voice is squeezed into the planned times.

### ElevenLabs (used when `ELEVENLABS_API_KEY` is set in the environment)

```json
"voice_engine": "elevenlabs",          // optional: the default whenever ELEVENLABS_API_KEY is set
"elevenlabs_voice_id": "6dz4miRjHLQTNTpXooYm",  // optional: default "Rizki English"
"elevenlabs_model": "eleven_v4",       // optional: default eleven_v4 (expressive, reads [cues])
"voice_mode": "narration",             // optional: "narration" (default) or "captions"
"voice_fallback": "kokoro"             // optional: voice for the whole video if ElevenLabs fails
```

`"narration"` voices the whole script in one take, so it sounds like one person telling a story,
and cuts it per caption where each caption's first word is spoken. Write the captions as one
continuous story in the first person ("Here's what I did", "So my lesson"), not as separate
slides. Never put the key in a script or command.

Emotion cues: eleven_v4 and eleven_v3 follow short cues in square brackets. Put them in the
caption's `"say"`, so the screen still shows `"text"` without them:

```json
{"a": 0, "b": 5, "text": "The fix? Make the call first.", "say": "[excited] The fix? Make the call first."}
```

Good cues: `[excited]`, `[surprised]`, `[worried]`, `[sighs]`, `[laughs]`, `[laughs softly]`.
Use one every caption or two, at the turns of the story, not on every line. Other voices
(Kokoro, flash models) drop the cues instead of reading them. If eleven_v4's request is refused,
the take is made once more with eleven_flash_v2_5 (same voice, no cues); if ElevenLabs fails
altogether (no key, blocked host, no credits), the whole video uses `voice_fallback`.

About 0.5 credit per character: a 2-minute video (about 2,100 characters) is about 1,060
credits. Re-runs reuse the take from `OUTDIR/voice.cache` while the spoken text is unchanged.

### Kokoro (default without an ElevenLabs key)

```json
"voice": "af_bella",             // Kokoro voice: af_bella (default), af_heart (f), bf_emma (UK f), am_michael, am_adam (m)
"voice_rate": "+0%",             // optional base speed, e.g. "+5%"
"voice_engine": "kokoro",        // optional: "kokoro" (offline neural), "edge" (online) or "espeak" (robotic)
"voice_fallback": "none"         // optional: engine to use if the first one fails
```

An English edge-tts name such as `"en-US-AndrewNeural"` still works: it is read with the default
Kokoro voice. Other edge names (Indonesian `"id-ID-ArdiNeural"`, `"id-ID-GadisNeural"`) use
edge-tts, which needs `speech.platform.bing.com`, and fall back to Kokoro (English) if it fails.

Per caption, `"say"` replaces what is spoken while the screen still shows `"text"`, for words
the voice gets wrong: `{"a": 0, "b": 4, "text": "SIGTERM arrives", "say": "sig term arrives"}`.

Plan about **2.3 words per second** of caption time so the planned scenes are close to the
final ones, and keep captions 12-18 words. The default Kokoro engine (Kokoro-82M, Apache-2.0,
through `kokoro-onnx`) runs on the CPU, so no voice service has to be reachable while
rendering. The first run installs `kokoro-onnx` and downloads the model (about 120 MB) from
GitHub; clips are kept in `OUTDIR/narration.cache`. If no voice can be made, the video renders
silent with a warning and keeps the planned times. `--silent` skips narration;
`--voice`/`--engine` override the script.

## Doodle style (`"style": "doodle"`)

A white board where hand-drawn sketches draw themselves as the voice talks, one marker colour
plus an accent, and the board wiped clean at each scene. Copy
`examples/2026-12-14-remote-calls-doodle.json`. A doodle scene has `chapter`, `heading`
(written at the top in orange), `dur`, `captions` (as usual) and `sketch`, a list of elements.
It has no `parts`; the visual fit check is skipped.

When an element appears: `"cue"` is a word or short phrase from the scene's captions (case and
punctuation don't matter); the element starts drawing the moment that word is spoken. With the
ElevenLabs one-take voice the kit knows when every word is spoken; with Kokoro it estimates.
`"caption": 2` searches from the scene's third caption (for a word that comes up twice),
`"delay": 0.3` waits a little longer, `"at"` (planned scene seconds) is the fallback.
Draw the flow as the story tells it: the arrow from A to B appears when you say what goes
from A to B.

Canvas 1080 x 1920. Draw inside x 40-1040, y 300-1540 (the heading sits above, the subtitles
below). Colours: `ink` (default), `accent` (orange), `red`, `green`, `blue`, `grey`.

| type | keys (all positions in px) |
|---|---|
| `text` | `x`, `y` (top), `text`, `size` (56), `align` left/center/right, `mono`, `color` |
| `box` | `x`, `y`, `w`, `h`, `label`, `label_size` |
| `circle` | `x`, `y` (centre), `r`, `label` |
| `arrow`, `line`, `wave`, `bracket`, `underline` | `from` [x, y], `to` [x, y], `label`, `width`, `amp` (wave) |
| `ring` | `x`, `y`, `w`, `h`: a loop drawn around something to point at it |
| `dots` | `x`, `y`, `n` (10), `r`, `gap`, `fill`: [{`cue`, `count`, `dur`, `color`}]: a pool that fills up |
| `code` | `x`, `y`, `w`, `lines`, `size` (40), `title`, `title_color`, `line_dur`, `highlight`: [{`line`, `cue`}] |
| `checklist` | `x`, `y`, `items`: [{`text`, `cue`}], `size`, `step` |
| `phone`, `server`, `db`, `bank`, `person`, `clerk`, `counter`, `hourglass`, `clock`, `bulb`, `cloud`, `check`, `cross` | `x`, `y` (top-left), `scale`, `label`, `color` |

Sizes at scale 1: phone 150x260, server 200x230, db 180x200, bank 210x240, person 70x170,
counter 120x150 (a clerk behind a desk), hourglass 110x160, clock 120x120, bulb 240x240,
cloud 240x140. A `label` is written under the picture.

Keep it tidy: one idea per scene, at most about 12 elements, at least 40 px between pictures,
labels under their picture, and people beside (not on top of) each other. The layout check
(`OUTDIR/check/layout-report.txt`, `contact-sheet.png`) reports text that touches other text
or a drawing, anything outside the drawing area, and cues that are not in the captions; fix
them before rendering. Elements meant to overlap (`ring`, `underline`, a pool's fill, ticks)
are not reported; mark others with `"overlap_ok": true`.

## Parts

Every part has `"type"` and usually `"y"` (top edge) and `"at"` (when it fades in).

| type | Use | Main keys |
|---|---|---|
| `title` | intro card | `y`, `at`, `eyebrow`, `lines: [["text", highlight?], ...]`, `sub`, `size` (124) |
| `stage` | animated isometric objects | see below |
| `text` | a paragraph | `y`, `at`, `text`, `size` (34), `font` (med/semi/bold/disp), `color`, `align` (left/center), `w`, `x` |
| `chips` | warning / ok pills | `items: [{at, y, text, tone: bad/warn/ok/plain, x, w, size}]` |
| `mapping` | analogy → real thing | `y`, `gap`, `compact: true` (one-line rows), `items: [{n, at, left, right}]` |
| `timeline` | bars over time | `y`, `t0`, `t1`, `step`, `tracks: [{label, at, segs: [{a, b, text, color, at, dur}]}]`, `gap: {a, b, at, label, label_y}`, `markers: [{t, label, color, at, dy}]` |
| `equation` | a sum / budget | `y`, `at`, `label`, `h`, `tokens: [{t, c, size, big}]` |
| `code` | mistake vs. better | `panels: [{kind: bad/good, title, y, at, lines: [...], highlights: [{lines: [n], at, until}], dim_at, dim_to, w, lh}]` (line numbers start at 0) |
| `flowchips` | 2 to 4 big step pills in a row | `y`, `items: [{text, fill, at}]` |
| `checklist` | ticked list | `y`, `at`, `title`, `items: [{text, at}]` |
| `steps` | numbered exercise | `y`, `at`, `title`, `steps: ["...", ...]` |
| `diagram` | flat boxes and arrows (older style; prefer `stage`) | `nodes`, `edges` |

Colours (`color`, `fill`, `c`, `tone` for stage items): `ink`, `muted`, `accent` (green),
`red`, `amber`, `blue`, `grey`, `greysoft`, `soft`, `redsoft`, `ambersoft`, `white`.

Code panels: keep lines under about 44 characters (they are not wrapped). 8 to 14 lines per panel.

## Stage (the animated objects)

```json
{"type": "stage",
 "objects":  [{"id": "lb", "kind": "lb", "x": 540, "y": 820, "scale": 0.72, "at": 0.2,
               "label": "Load balancer", "sub": "optional second line"}],
 "links":    [{"a": "lb", "b": "v1", "at": 0.5, "until": 8.4, "dashed": true, "color": "grey"}],
 "flows":    [{"a": "lb", "b": "v1", "start": 0.6, "every": 0.7, "travel": 0.8, "stop": 7.6,
               "refuse_from": 2.9, "refuse_to": 7.6}],
 "tokens":   [{"at": 1.8, "from": "k8s", "to": "v1:top", "icon": "icons/bolt", "color": "red",
               "label": "SIGTERM", "dy": -34, "until": 8.4}],
 "walkers":  [{"path": ["shop:door", [400, 880], [1000, 1010]], "start": 2, "dur": 3}],
 "callouts": [{"obj": "v1:top", "text": "draining in-flight requests", "at": 6.7, "until": 8.5, "dy": 170}],
 "card":     {"x": 470, "y": 370, "w": 530, "at": 0.3, "title": "Service endpoints",
              "rows": [{"text": "10.4.1.7  v1", "strike_at": 2.5}]}}
```

**objects.** `x`, `y` is the point where the object touches the ground; objects lower on screen
are drawn in front. Each object fades in at `at`.

| kind | Looks like | `args` |
|---|---|---|
| `pod` | green Kubernetes container (K8s wheel on its side) with a logo | `logo` ("logos/spring", "logos/redis", ...) |
| `server` | server tower: a backend service when the topic isn't Kubernetes | `logo` (optional), `color` |
| `lb` | dark load balancer | |
| `db` | database cylinder with a logo | `logo` ("logos/postgresql", ...) |
| `pool` | a tray of slots, the first `busy` in use: connection pool, thread pool, worker slots, rate-limit permits | `n` (1 to 12), `busy`, `busy_color`, `icon`, `free_icon` |
| `queue` | people waiting in a line (head at x, y; the line goes back up-right) | `n` (1 to 9), `colors` |
| `counter` | service counter with a clerk behind it: bank teller, cashier, ticket desk | `sign` ("1", "Teller"), `clerk`, `clerk_color`, `wood` |
| `browser` | a browser window (frontend topics) | `logo` (optional, e.g. "logos/angular") |
| `paper` | a standing document: receipt, invoice, config, token, log, contract | `icon` ("icons/receipt-2", "icons/key", ...), `color`, `lines` |
| `cloud` | a cloud: a third-party API, the internet, a cloud provider | `icon` or `logo` |
| `block` | a coloured block with any icon on it: anything no other kind draws (cache, message queue, thread, job, API) | `icon` or `logo`, `color`, `height` (0.5 to 1.5) |
| `phone` | phone showing an amount | `amount` ("Rp 100.000") |
| `building` | building with an icon on the roof (a bank, a partner company, a merchant) | `icon` ("icons/building-bank"), `roof` [r,g,b] |
| `k8s` | blue control-plane tile with the Kubernetes logo | |
| `shop` | small shop front with a striped awning (a shop or market analogy only) | |
| `person` | small person figure | `color` |

`color` takes a name (`accent`, `red`, `amber`, `blue`, `purple`, `teal`, `ink`, `grey`, `wood`, `white`)
or [r,g,b]. Extra ports: `counter` has `front` (where a customer stands) and `clerk`; `queue` has
`head` and `tail`.

Scale 0.6 to 0.8 fits three objects across the width.

Object keys: `label`, `sub`, `label_color`, `label_dx`, `label_dy` (move the label if a line or
packet runs through it), `states: [{at, state}]` with state `normal`, `dead` (red, X badge),
`wait` (amber, hourglass badge), `ok` (tick badge), `drain`, `faded`, `gone` (fades out),
`nobadge: true`, `badge_dx`.

**Points.** Anywhere a point is needed you can give `[x, y]` or `"id:port"`. Ports on every
object: `mid`, `top`. The shop also has `door` and `sign`.

**links:** dashed lines between objects (`a`, `b`, `pa`, `pb` ports, `at`, `until`, `color`,
`dashed`, `width`).
**flows:** a stream of dots from `a` to `b` (optional `via` points) every `every` s, each taking
`travel` s, from `start` to `stop`. `refuse_from`/`refuse_to` turn arriving dots into a red X
(a refused request). `cut_at` stops dots mid-way.
**tokens:** one icon disc that travels `from` → `to` at `at` (a signal, a message, a key).
`icon` is "x", "check" or "icons/<name>"; `label` adds a pill beside it (`label_side` left/right);
`arc` lifts the path; `r` is the radius.
**walkers:** a person walking along `path` (for analogies); `refused_at`, `badge`, `hold`.
**callouts:** a pill next to a point, shown from `at` to `until`.
**card:** a white list card; `strike_at` crosses a row out.

## Pick visuals from the script

Write a scene's captions first, then draw the things those captions name. Every object on a
stage should be something the scene says out loud: the viewer hears "a bank with ten counters"
and should see counters with clerks and a queue, not a shop front. In particular:

- **Analogy scenes** draw the analogy's own world: a bank or ticket office is `counter` objects
  with clerks, `person` customers and a `queue`; a restaurant is `counter` (the pass) plus
  `paper` (order tickets) and `person`; a post office or delivery is `building`, `block` with
  `icons/truck-delivery` or `icons/package`, `paper` with `icons/mail`. Use `shop` only when the
  analogy is a shop.
- **Technical scenes** draw the real parts: a connection pool is a `pool` (show it filling by
  stacking two pools with `states` gone / `at`), a message queue is a `block` with
  `icons/stack-push`, a cache is `db` with the Redis logo or a `block` with `icons/bolt`, an
  external API is a `cloud` or the partner's `building`, a JWT or config is a `paper`, a
  frontend is a `browser`. Use `pod` and `k8s` only when Kubernetes is part of the story;
  otherwise a service is a `server`.
- Don't copy the example's objects; copy its structure and timing. Each day's stages come from
  that day's captions.
- Signals and moments (a lock taken, a timeout, a retry, an event) are `tokens` with a fitting
  icon from the list below.

`make_video.py` checks this: a stage where most objects are never mentioned in the scene's
heading, kicker or captions (by their kind, icon or logo name, or label) stops the run, and the
item is listed in `check/layout-report.txt` like an overlap. One stray object among matching
ones is only a note.

## Icons and logos

Logos (`logos/<name>`): angular, apachekafka, docker, githubactions, googlecloud, keycloak,
kubernetes, postgresql, redis, spring, springboot. Logos are trademarks: use them only to name
the product being discussed.

Icons (`icons/<name>`, Tabler outline; use them on `block`, `paper`, `cloud`, `building`,
`server` and in tokens):
activity, adjustments, alarm, alert-circle, alert-triangle, api, api-app, arrows-exchange, arrows-join, arrows-shuffle, arrows-split, ban, basket, bell, bell-ringing, binary-tree, bolt, book, box, box-multiple, browser, bug, building, building-bank, building-store, building-warehouse, bulb, calendar, car, cards, cash, cash-register, certificate, chart-bar, chart-line, chart-pie, checklist, chef-hat, circle-check, circle-x, click, clipboard-check, clipboard-list, clock, clock-pause, cloud, cloud-computing, cloud-download, cloud-lock, cloud-upload, code, coffee, coin, coins, container, copy, cpu, credit-card, cube, database, database-export, database-import, device-mobile, devices, door, door-enter, door-exit, eye, eye-off, file, file-code, file-text, files, filter, fingerprint, flag, flame, folder, forms, gauge, git-branch, git-commit, git-merge, git-pull-request, hand-stop, heartbeat, hierarchy, history, home, hourglass, hourglass-high, id, id-badge-2, inbox, key, key-off, layout-dashboard, lifebuoy, link, link-off, list, list-check, list-numbers, load-balancer, lock, lock-access, lock-open, mail, mail-forward, mailbox, map-pin, mask, message, message-2, messages, network, notebook, package, package-export, package-import, parking, password, phone, phone-call, player-pause, player-play, plug, plug-connected, plug-connected-x, puzzle, queue-pop-in, queue-pop-out, receipt, receipt-2, recycle, refresh, repeat, report-money, rocket, router, scale, school, search, send, server, server-2, server-bolt, settings, shield, shield-check, shield-lock, shield-x, shopping-cart, signature, sitemap, snowflake, spy, stack-2, stack-3, stack-pop, stack-push, stairs-up, stopwatch, switch-horizontal, table, target, temperature, terminal-2, thumb-up, ticket, tools, tools-kitchen-2, topology-star-3, traffic-lights, transfer, trash, trending-down, trending-up, truck, truck-delivery, user, user-check, user-shield, user-x, users, users-group, versions, virus, wallet, world, world-www, writing.

To add one: put the SVG in `assets/logos/` (Simple Icons) or `assets/icons/` (Tabler, outline),
then run `python3 tools/make_masks.py` (needs `pip install cairosvg`; only missing masks are
made). Add a line to `assets/LICENSES.md`.

## Checking the layout

`make_video.py` renders about 45 sample frames first and writes `check/layout-report.txt` and
`check/contact-sheet.png`. It flags text or objects that overlap each other, the heading or the
caption, or leave the screen. Fix the reported item (move `y`, `label_dx`/`label_dy`, `dy`,
shorten text), then run again. Look at the contact sheet too: the check can't judge whether an
arrow runs through a label or the picture makes sense.

## Suggested 8-scene shape (matches the daily insight)

1. Intro, 6 s: `title` + a small `stage` of the main objects of today's topic.
2. The problem, 12 to 14 s: `stage` showing it go wrong + one `chips` line with the cost.
3. Everyday analogy, 14 to 16 s: a `stage` drawing the analogy itself (counters, queue, people...) + compact `mapping` to the real thing.
4. How it really works, 16 to 20 s: `stage` + `timeline` or `card`.
5. The fix, 16 to 18 s: same `stage` layout, now working + `equation` or `timeline`.
6. Mistake vs. better code, 20 to 22 s: `code` with two panels.
7. Takeaway, 10 s: `flowchips` + `text` + `checklist` (mid-level checklist, interview question).
8. Try it, 10 s: `steps` + a footer `text` with the date.
