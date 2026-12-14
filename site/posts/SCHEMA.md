# Post format

posts/index.json: array, newest first, of {slug, date (YYYY-MM-DD), weekday, theme, title, lede}.

posts/<slug>.json:
- slug, date, weekday, theme, title, highlight (part of title to colour), lede, minutes
- video: media/<slug>.mp4, poster: media/<slug>.jpg
- sections: list, each with "kind":
  - text: heading, paragraphs[], optional flow[{label, tone: ink|amber|red}], optional equation[] (operators as their own items)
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
