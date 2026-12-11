#!/usr/bin/env bash
# Build dist/insight-kit.zip: the renderer plus what the daily routine needs to publish.
# The routine downloads it from this repository, so rebuild and commit it whenever renderer/,
# publish.py or the post schema changes. (Uploading it on the site's /upload page still works too.)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${1:-$ROOT/dist/insight-kit.zip}"
mkdir -p "$(dirname "$OUT")"
TMP="$(mktemp -d)"
trap 'rm -rf -- "$TMP"' EXIT
mkdir -p "$TMP/insight-kit"
cp -r "$ROOT/renderer" "$TMP/insight-kit/renderer"
find "$TMP/insight-kit" -name '__pycache__' -type d -prune -exec rm -rf {} +
cp "$ROOT/site/tools/publish.py" "$TMP/insight-kit/publish.py"
cp "$ROOT/site/posts/SCHEMA.md" "$TMP/insight-kit/SCHEMA.md"
cp "$ROOT/site/posts/2026-12-11-graceful-shutdown-kubernetes.json" "$TMP/insight-kit/example-post.json"
rm -f "$OUT"
(cd "$TMP" && python3 -m zipfile -c "$OUT" insight-kit)
echo "wrote $OUT ($(du -h "$OUT" | cut -f1))"
