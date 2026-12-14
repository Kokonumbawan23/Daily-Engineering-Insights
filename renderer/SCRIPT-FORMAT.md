# Script format (script.json)

One JSON file describes one video. `examples/2026-12-11-graceful-shutdown.json` is a complete,
checked example (8 scenes, 116 s): copy its structure and change the content. Every part type
and most stage features are used there.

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
  "voice": "en-US-AndrewNeural",         // optional: read the captions aloud (see Narration)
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

With a top-level `"voice"`, `make_video.py` reads every caption aloud with a free AI voice and
uses that as the video's soundtrack. Without it the video is silent, as before.

```json
"voice": "am_michael",           // Kokoro voice: am_michael, am_adam (m), af_heart, af_bella (f), bm_george (UK m)
"voice_rate": "+0%",             // optional base speed, e.g. "+5%"
"voice_engine": "kokoro",        // optional: "kokoro" (default, offline neural), "edge" (online) or "espeak" (robotic)
"voice_fallback": "none"         // optional: engine to use if the first one fails
```

An English edge-tts name such as `"en-US-AndrewNeural"` still works: it is read with the default
Kokoro voice. Other edge names (Indonesian `"id-ID-ArdiNeural"`, `"id-ID-GadisNeural"`) use
edge-tts, which needs `speech.platform.bing.com`, and fall back to Kokoro (English) if it fails.

Per caption, `"say"` replaces what is spoken while the screen still shows `"text"`, for words
the voice gets wrong: `{"a": 0, "b": 4, "text": "SIGTERM arrives", "say": "sig term arrives"}`.

Timing: each caption's speech starts at its `a`. Speech that runs past the next caption is sped
up (at most 1.3x); after that it may trail its caption by up to 0.8 s and catch up at the next
pause, but never runs into the next scene. If it still doesn't fit, `make_video.py` stops before
rendering and `narration-report.txt` names the caption and how many seconds are missing.
With a voice, plan about **2.3 words per second** of caption time (a bit slower than silent
captions), and leave a short pause at the end of each scene.

The default engine is Kokoro-82M (Apache-2.0) through `kokoro-onnx`: a natural neural voice that
runs on the CPU, so no voice service has to be reachable while rendering. The first run installs
`kokoro-onnx` and downloads the model (about 120 MB) from GitHub; it voices about 2 minutes of
captions in about 2 minutes on 4 CPUs, and keeps the clips in `OUTDIR/narration.cache`, so a
re-run after a fix only voices the captions that changed. If no voice can be made, the video
renders silent with a warning. `--silent` skips narration; `--voice`/`--engine` override the script.
Try a voice on its own: `python3 narrate.py script.json OUTDIR` (writes `narration.wav`).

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
| `pod` | green container box with a logo | `logo` ("logos/spring", "logos/redis", ...) |
| `lb` | dark load balancer | |
| `db` | database cylinder with a logo | `logo` ("logos/postgresql", ...) |
| `phone` | phone showing an amount | `amount` ("Rp 100.000") |
| `building` | building with an icon on the roof | `icon` ("icons/building-bank"), `roof` [r,g,b] |
| `k8s` | blue control-plane tile with the Kubernetes logo | |
| `shop` | small shop front (for analogies) | |
| `person` | small person figure | `color` [r,g,b] |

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

## Icons and logos

Logos (`logos/<name>`): angular, apachekafka, docker, githubactions, googlecloud, keycloak,
kubernetes, postgresql, redis, spring, springboot.

Icons (`icons/<name>`): bolt, box, building-bank, building-store, clock, cloud, credit-card, cube,
database, device-mobile, door, hourglass, key, load-balancer, lock, receipt, server, shield-lock,
user, users, wallet.

To add one: put the SVG in `assets/logos/` (Simple Icons) or `assets/icons/` (Tabler, outline),
then run `python3 tools/make_masks.py` (needs `pip install cairosvg`). Add a line to
`assets/LICENSES.md`. Logos are trademarks: use them only to name the product being discussed.

## Checking the layout

`make_video.py` renders about 45 sample frames first and writes `check/layout-report.txt` and
`check/contact-sheet.png`. It flags text or objects that overlap each other, the heading or the
caption, or leave the screen. Fix the reported item (move `y`, `label_dx`/`label_dy`, `dy`,
shorten text), then run again. Look at the contact sheet too: the check can't judge whether an
arrow runs through a label or the picture makes sense.

## Suggested 8-scene shape (matches the daily insight)

1. Intro, 6 s: `title` + a small `stage` of the main objects.
2. The problem, 12 to 14 s: `stage` showing it go wrong + one `chips` line with the cost.
3. Everyday analogy, 14 to 16 s: a `stage` (shop, people) + compact `mapping` to the real thing.
4. How it really works, 16 to 20 s: `stage` + `timeline` or `card`.
5. The fix, 16 to 18 s: same `stage` layout, now working + `equation` or `timeline`.
6. Mistake vs. better code, 20 to 22 s: `code` with two panels.
7. Takeaway, 10 s: `flowchips` + `text` + `checklist` (mid-level checklist, interview question).
8. Try it, 10 s: `steps` + a footer `text` with the date.
