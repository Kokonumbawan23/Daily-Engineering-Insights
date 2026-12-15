# Post format

posts/index.json: array, newest first, of {slug, date (YYYY-MM-DD), weekday, theme, title, lede}.

posts/<slug>.json:
- slug, date, weekday, theme, title, highlight (part of title to colour), lede, minutes
- video: media/<slug>.mp4, poster: media/<slug>.jpg
- sections: list, each with "kind":
  - text: heading, paragraphs[], optional flow[{label, tone: ink|amber|red}], optional equation[] (operators as their own items)
    and optional diagram (see "Diagrams" below). When a section has a diagram, the site draws it in place of the flow chips.
  - analogy: heading, story, mapping[[everyday, technical]]
  - uses: heading, items[], optional skip
  - code: heading, mistake{title, lines[]}, better{title, lines[]}, optional note
  - checklist: heading, items[]
  - interview: heading, question, answer
- exercise: {title, minutes, steps[], project?}. project is optional: a starter project whose tests fail until the reader applies the fix (format in EXERCISE.md). Add it with exercise.py attach, which only adds it when its check passes; the site then shows a download, the files and the solution under "Try it today".
- tags: optional list of topic names, e.g. ["Idempotency", "Kafka"]. The site lists them first, then adds topics it finds in the post's own words. Leave it out and nothing changes.

The site groups posts by weekday theme, builds topic pages (/tags, /tag/<topic>), an archive (/archive) and search (/search?q=) from these files, so publishing needs nothing extra.

Keep posts general: no employer or client system names.
Publish: SITE_URL=... PUBLISH_TOKEN=... python3 tools/publish.py posts/<slug>.json media/<slug>.mp4 media/<slug>.jpg

## Diagrams

A text section can carry `diagram`: the things in a flow, drawn as the videos' isometric objects
with an icon or product logo, and the numbered steps between them. The site draws it as a row on
wide screens and a column on phones, and writes the steps out underneath. Keep `flow` as well, so
an older copy of the site still shows something.

```json
"diagram": {
  "nodes": [
    {"id": "app", "label": "Payment service", "logo": "springboot"},
    {"id": "db", "label": "Database", "kind": "db", "logo": "postgresql", "items": ["payment", "wallet", "outbox"]},
    {"id": "relay", "label": "Outbox relay", "icon": "refresh", "tone": "amber"},
    {"id": "broker", "label": "Message broker", "kind": "queue", "logo": "apachekafka"},
    {"id": "consumer", "label": "Consumer", "icon": "server", "tone": "accent", "items": ["seen event ids"]}
  ],
  "steps": [
    {"from": "app", "to": "db", "text": "BEGIN: save payment, debit wallet, insert outbox row"},
    {"from": "db", "text": "COMMIT: all three rows land, or none do"},
    {"from": "db", "to": "relay", "text": "Relay picks up pending outbox rows", "tone": "amber"},
    {"from": "relay", "to": "broker", "text": "Publish each event and wait for the ack", "tone": "amber"},
    {"from": "relay", "to": "db", "text": "Mark the row published", "tone": "amber", "dashed": true},
    {"from": "broker", "to": "consumer", "text": "Deliver at least once, so a repeat can happen", "tone": "accent"},
    {"from": "consumer", "text": "Skip event ids it has already handled", "tone": "accent"}
  ],
  "groups": [{"label": "one transaction", "nodes": ["app", "db"]}]
}
```

- `nodes`: 2 to 6, in the order the flow passes them (left to right, top to bottom on phones).
  - `label`: 1 to 3 words. `items`: up to 3 short chips under the label (tables, queues, caches).
  - `icon`: a Tabler icon name from renderer/SCRIPT-FORMAT.md, or `logo`: a product logo
    (spring, springboot, postgresql, redis, apachekafka, kubernetes, docker, keycloak, googlecloud,
    githubactions, angular). Use a logo only when the post is about that product.
  - `kind`: `box` (default, a block like the videos' servers), `db` (a cylinder), `queue` (a slab with
    messages lined up; a logo shows as a small badge) or `phone`.
  - `tone`: `ink` (default), `accent`, `amber`, `red` or `white`; a node with only a logo takes the brand colour.
- `steps`: up to 9, numbered in order. `from` and `to` are node ids; leave out `to` for something that
  happens inside one node (a COMMIT, a dedupe check). `text` is the full sentence shown in the list,
  under 60 characters. `tone` colours the arrow and number (ink, amber, red, accent); `dashed: true`
  for something that happens later or in the background. Steps between neighbours are straight
  arrows; a step that skips a node arcs over the row.
- `groups`: optional dashed frames around neighbouring nodes, with a short label ("one transaction").
- `caption`: optional line under the picture.

Icons and logos come from site/static/diagram-icons.json (built by site/tools/build_diagram_icons.py
from renderer/assets); the site fetches it once from the repo, or reads DIAGRAM_ICONS_URL.
