"""Pre-render every SVG in assets/ to a 512px white mask PNG (needs cairosvg once).

Run after adding a logo or icon:  python3 tools/make_masks.py
"""
import io, os, re, sys
import cairosvg
from PIL import Image
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
A = os.path.join(HERE, "assets")
STROKES = [1.5, 1.6, 1.8, 2.0, 2.2]
for kind in ("logos", "icons"):
    os.makedirs(os.path.join(A, "png", kind), exist_ok=True)
    for f in sorted(os.listdir(os.path.join(A, kind))):
        if not f.endswith(".svg"):
            continue
        nm = f[:-4]
        src = open(os.path.join(A, kind, f)).read()
        for st in ([None] if kind == "logos" else STROKES):
            if kind == "logos":
                svg = src.replace("<svg ", '<svg fill="#ffffff" ', 1)
                out = os.path.join(A, "png", kind, nm + ".png")
            else:
                svg = re.sub(r'stroke-width="[0-9.]+"', f'stroke-width="{st}"', src.replace("currentColor", "#ffffff"), count=1)
                out = os.path.join(A, "png", kind, f"{nm}@{st:g}.png")
            png = cairosvg.svg2png(bytestring=svg.encode(), output_width=512, output_height=512)
            Image.open(io.BytesIO(png)).convert("RGBA").save(out, optimize=True)
print("masks written")
