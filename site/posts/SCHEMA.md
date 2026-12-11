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
- exercise: {title, minutes, steps[]}

Keep posts general: no employer or client system names.
Publish: SITE_URL=... PUBLISH_TOKEN=... python3 tools/publish.py posts/<slug>.json media/<slug>.mp4 media/<slug>.jpg
