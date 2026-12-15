#!/usr/bin/env python3
"""Build site/static/diagram-icons.json from the renderer's icon and logo set.

The site draws post diagrams as inline SVG and fetches this file once (like the
fonts), so the function's own code stays small. Icons are Tabler (MIT), logos
are Simple Icons (CC0), the same files the videos use; see
renderer/assets/LICENSES.md.

Usage: python3 site/tools/build_diagram_icons.py
"""
import glob
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
ASSETS = os.path.join(ROOT, "renderer", "assets")
OUT = os.path.join(ROOT, "site", "static", "diagram-icons.json")


def body(path):
    s = open(path, encoding="utf-8").read()
    s = re.sub(r"<metadata>.*?</metadata>", "", s, flags=re.S)
    s = re.sub(r"<title>.*?</title>", "", s, flags=re.S)
    return re.search(r"<svg[^>]*>(.*)</svg>", s, re.S).group(1)


icons = {}
for f in sorted(glob.glob(os.path.join(ASSETS, "icons", "*.svg"))):
    inner = re.sub(r'<path stroke="none" d="M0 0h24v24H0z" fill="none"\s*/>', "", body(f))
    inner = re.sub(r"\s+", " ", inner).replace(" />", "/>").replace("> <", "><").strip()
    icons[os.path.basename(f)[:-4]] = inner

brands = json.load(open(os.path.join(ASSETS, "logos", "brands.json")))
logos = {}
for f in sorted(glob.glob(os.path.join(ASSETS, "logos", "*.svg"))):
    name = os.path.basename(f)[:-4]
    ds = re.findall(r'\sd="([^"]+)"', body(f))
    logos[name] = {"d": " ".join(ds), "hex": "#" + brands.get(name, {}).get("hex", "16181D"), "title": brands.get(name, {}).get("title", name)}

json.dump({"icons": icons, "logos": logos}, open(OUT, "w"), separators=(",", ":"))
print(f"{OUT}: {len(icons)} icons, {len(logos)} logos, {os.path.getsize(OUT)} bytes")
