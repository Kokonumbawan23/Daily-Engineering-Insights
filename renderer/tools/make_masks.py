"""Pre-render SVGs in assets/ to white mask PNGs (needs cairosvg once), so rendering needs no
SVG library.

Run after adding a logo or icon:  python3 tools/make_masks.py        (only missing masks)
                                   python3 tools/make_masks.py --all  (rebuild every mask)

Logos get one 512px mask. The original core icons keep masks at five stroke widths; every other
icon gets one 384px mask at stroke 2 (the renderer uses the nearest stroke it finds), which keeps
the kit small.
"""
import io, os, re, sys
import cairosvg
from PIL import Image
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
A = os.path.join(HERE, "assets")
CORE = {"bolt", "box", "building-bank", "building-store", "clock", "cloud", "credit-card", "cube", "database",
        "device-mobile", "door", "hourglass", "key", "load-balancer", "lock", "receipt", "server", "shield-lock",
        "user", "users", "wallet"}
ALL = "--all" in sys.argv
n = 0
for kind in ("logos", "icons"):
    os.makedirs(os.path.join(A, "png", kind), exist_ok=True)
    for f in sorted(os.listdir(os.path.join(A, kind))):
        if not f.endswith(".svg"):
            continue
        nm = f[:-4]
        src = open(os.path.join(A, kind, f)).read()
        if kind == "logos":
            jobs = [(None, os.path.join(A, "png", kind, nm + ".png"), 512)]
        else:
            strokes = [1.5, 1.6, 1.8, 2.0, 2.2] if nm in CORE else [2.0]
            jobs = [(st, os.path.join(A, "png", kind, f"{nm}@{st:g}.png"), 512 if nm in CORE else 384) for st in strokes]
        for st, out, px in jobs:
            if os.path.exists(out) and not ALL:
                continue
            if kind == "logos":
                svg = src.replace("<svg ", '<svg fill="#ffffff" ', 1)
            else:
                svg = re.sub(r'stroke-width="[0-9.]+"', f'stroke-width="{st}"', src.replace("currentColor", "#ffffff"), count=1)
            png = cairosvg.svg2png(bytestring=svg.encode(), output_width=px, output_height=px)
            Image.open(io.BytesIO(png)).convert("RGBA").save(out, optimize=True)
            n += 1
print(f"{n} masks written")
