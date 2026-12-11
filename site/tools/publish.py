#!/usr/bin/env python3
"""Publish one insight post to the site.

Usage:
  SITE_URL=https://<site-domain> [PUBLISH_TOKEN=...] \
  python3 publish.py posts/<slug>.json media/<slug>.mp4 media/<slug>.jpg

PUBLISH_TOKEN is optional: when the cloud environment adds the
"Authorization: Bearer ..." header for the site itself (a network secret),
leave it unset so the key never appears in the run.

Uploads the video, the poster and the post JSON, then reads the live
posts/index.json from the site, puts the post at the top (replacing an older
entry with the same slug) and uploads the index again.
Needs only the Python standard library.
"""
import json
import os
import sys
import urllib.request

SITE = os.environ["SITE_URL"].rstrip("/")
TOKEN = os.environ.get("PUBLISH_TOKEN", "")
HEADERS = {"Authorization": f"Bearer {TOKEN}"} if TOKEN else {}


def put(key, data):
    req = urllib.request.Request(f"{SITE}/admin/upload/{key}", data=data, method="PUT", headers=HEADERS)
    with urllib.request.urlopen(req, timeout=120) as r:
        print(key, r.status, r.read().decode())


def live_index():
    req = urllib.request.Request(f"{SITE}/admin/upload/posts/index.json", headers=HEADERS)
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode())


def main(post_path, video_path, poster_path):
    post = json.load(open(post_path))
    slug = post["slug"]
    for field in ("slug", "date", "weekday", "theme", "title", "lede", "sections"):
        if field not in post:
            sys.exit(f"post is missing {field}")
    put(f"media/{slug}.mp4", open(video_path, "rb").read())
    put(f"media/{slug}.jpg", open(poster_path, "rb").read())
    post["video"], post["poster"] = f"media/{slug}.mp4", f"media/{slug}.jpg"
    put(f"posts/{slug}.json", json.dumps(post, ensure_ascii=False).encode())

    index = live_index()
    entry = {k: post[k] for k in ("slug", "date", "weekday", "theme", "title", "lede")}
    index = [entry] + [e for e in index if e["slug"] != slug]
    index.sort(key=lambda e: e["date"], reverse=True)
    put("posts/index.json", json.dumps(index, ensure_ascii=False).encode())


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:])
