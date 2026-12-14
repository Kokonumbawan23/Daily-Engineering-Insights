#!/usr/bin/env bash
# Build dist/insight-kit.zip: the renderer plus what the daily routine needs to publish.
# The routine downloads it from this repository. The "Build renderer kit" GitHub Action runs this
# and commits the zip on every relevant push to main. (Uploading it on /upload still works too.)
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
cp "$ROOT/site/tools/exercise.py" "$TMP/insight-kit/exercise.py"
cp "$ROOT/site/posts/EXERCISE.md" "$TMP/insight-kit/EXERCISE.md"
cp "$ROOT/site/posts/SCHEMA.md" "$TMP/insight-kit/SCHEMA.md"
cp "$ROOT/site/posts/2026-12-11-graceful-shutdown-kubernetes.json" "$TMP/insight-kit/example-post.json"
rm -f "$OUT"
# deterministic zip (fixed timestamps, sorted entries) so an unchanged kit gives an identical file
(cd "$TMP" && python3 - "$OUT" <<'PY'
import os, sys, zipfile
out = sys.argv[1]
paths = sorted(os.path.join(d, f) for d, _, fs in os.walk("insight-kit") for f in fs)
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for p in paths:
        info = zipfile.ZipInfo(p, date_time=(2026, 1, 1, 0, 0, 0))
        info.external_attr = (0o755 if os.access(p, os.X_OK) else 0o644) << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        with open(p, "rb") as fh:
            z.writestr(info, fh.read(), compresslevel=9)
PY
)
echo "wrote $OUT ($(du -h "$OUT" | cut -f1))"
