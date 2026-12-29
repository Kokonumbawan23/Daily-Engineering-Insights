#!/usr/bin/env python3
"""Doodle style: hand-drawn sketches that draw themselves on a white board as the voice talks.

  python3 doodle.py script.timed.json OUT.mp4            render the video (no audio)
  python3 doodle.py script.timed.json CHECKDIR --check    layout check + contact sheet

make_video.py calls this instead of render.py when the script has "style": "doodle".
Each scene is one board: its "heading" is written at the top, its "sketch" elements draw
themselves when their cue word is spoken, and the board is wiped clean at the next scene.
See SCRIPT-FORMAT.md, "Doodle style", for the element types.
"""
import json
import math
import os
import random
import re
import subprocess
import sys
from multiprocessing import Pool

from PIL import Image, ImageChops, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))

W, H, FPS = 1080, 1920, 30
SAFE = (40, 200, 1040, 1540)          # sketches stay inside this box; subtitles live below it
SUB_Y = 1580
PAPER = (251, 249, 243)
COLORS = {"ink": (28, 30, 36), "accent": (242, 120, 34), "red": (226, 60, 52), "green": (40, 150, 90),
          "blue": (47, 107, 255), "grey": (150, 150, 150)}
INK, ACC, GREY = COLORS["ink"], COLORS["accent"], (170, 170, 170)
FONTS = {"hand": os.path.join(HERE, "fonts", "PatrickHand-Regular.ttf"),
         "mono": os.path.join(HERE, "fonts", "DejaVuSansMono.ttf")}
_fc = {}


def font(size, mono=False):
    k = (int(size), mono)
    if k not in _fc:
        _fc[k] = ImageFont.truetype(FONTS["mono" if mono else "hand"], int(size))
    return _fc[k]


def col(name, default=INK):
    if isinstance(name, (list, tuple)):
        return tuple(name)
    return COLORS.get(name or "", default)


# ---------- hand-drawn geometry: every shape is a list of strokes (lists of points) ----------
class Pen:
    def __init__(self, seed):
        self.r = random.Random(seed)

    def j(self, p, a=1.2):
        return (p[0] + self.r.uniform(-a, a), p[1] + self.r.uniform(-a, a))

    def line(self, a, b):
        L = math.dist(a, b) or 1
        n = max(2, int(L / 40))
        nx, ny = (b[1] - a[1]) / L, -(b[0] - a[0]) / L
        bow = self.r.uniform(-2.2, 2.2)
        return [(a[0] + (b[0] - a[0]) * i / n + nx * bow * math.sin(math.pi * i / n) + self.r.uniform(-.5, .5),
                 a[1] + (b[1] - a[1]) * i / n + ny * bow * math.sin(math.pi * i / n) + self.r.uniform(-.5, .5))
                for i in range(n + 1)]

    def rect(self, x0, y0, x1, y1):
        pts = []
        for a, b in [((x0, y0), (x1, y0)), ((x1, y0), (x1, y1)), ((x1, y1), (x0, y1)), ((x0, y1), (x0, y0 - 5))]:
            pts += self.line(self.j(a), self.j(b))
        return [pts]

    def ell(self, cx, cy, rx, ry, turns=1.03):
        s = self.r.uniform(0, 6.28)
        n = max(24, int((rx + ry) / 3))
        return [[(cx + rx * (1 + self.r.uniform(-.01, .01)) * math.cos(s + turns * 6.283 * i / n),
                  cy + ry * (1 + self.r.uniform(-.01, .01)) * math.sin(s + turns * 6.283 * i / n)) for i in range(n + 1)]]

    def arrow(self, a, b):
        ang = math.atan2(b[1] - a[1], b[0] - a[0])
        h = 26
        return [self.line(a, b), self.line((b[0] - h * math.cos(ang - .5), b[1] - h * math.sin(ang - .5)), b),
                self.line(b, (b[0] - h * math.cos(ang + .5), b[1] - h * math.sin(ang + .5)))]

    def wave(self, a, b, amp=24, waves=None):
        L = math.dist(a, b) or 1
        waves = waves or max(2, int(L / 90))
        ux, uy = (b[0] - a[0]) / L, (b[1] - a[1]) / L
        n = waves * 12
        return [[(a[0] + ux * L * i / n - uy * amp * math.sin(i / n * waves * 6.283),
                  a[1] + uy * L * i / n + ux * amp * math.sin(i / n * waves * 6.283)) for i in range(n + 1)]]

    def scribble(self, cx, cy, r):
        pts = []
        for i in range(9):
            yy = cy - r * .7 + i * r * 1.4 / 8
            dx = math.sqrt(max(0, r * r - (yy - cy) ** 2)) * .85
            pts += [(cx - dx, yy), (cx + dx, yy + r * .08)] if i % 2 == 0 else [(cx + dx, yy), (cx - dx, yy + r * .08)]
        return [pts]

    def check(self, x, y, s=1.0):
        return [self.line((x, y), (x + 22 * s, y + 26 * s)) + self.line((x + 22 * s, y + 26 * s), (x + 64 * s, y - 34 * s))]

    def cross(self, x, y, s=1.0):
        return [self.line((x - 40 * s, y - 40 * s), (x + 40 * s, y + 40 * s)), self.line((x + 40 * s, y - 40 * s), (x - 40 * s, y + 40 * s))]


def shape(pen, kind, x, y, s):
    """Pictures with a fixed look. (x, y) is the top-left corner; s scales them. Returns strokes, (w, h)."""
    if kind == "phone":
        w, h = 150 * s, 260 * s
        return pen.rect(x, y, x + w, y + h) + pen.rect(x + 22 * s, y + 40 * s, x + w - 22 * s, y + h - 60 * s) + \
            pen.ell(x + w / 2, y + h - 30 * s, 10 * s, 10 * s), (w, h)
    if kind == "server":
        w, h = 200 * s, 230 * s
        out = pen.rect(x, y, x + w, y + h)
        for k in (1, 2):
            out += [pen.line((x + 10 * s, y + k * h / 3), (x + w - 10 * s, y + k * h / 3))]
        for k in range(3):
            out += pen.ell(x + w - 34 * s, y + k * h / 3 + h / 6, 9 * s, 9 * s)
        return out, (w, h)
    if kind == "db":
        w, h = 180 * s, 200 * s
        top, body = y + 26 * s, h - 52 * s
        return pen.ell(x + w / 2, top, w / 2, 26 * s) + [pen.line((x, top), (x, top + body))] + \
            [pen.line((x + w, top), (x + w, top + body))] + \
            [[(x + w / 2 + w / 2 * math.cos(math.pi * i / 30), top + body + 26 * s * math.sin(math.pi * i / 30)) for i in range(31)]], (w, h)
    if kind == "bank":
        w, h = 210 * s, 240 * s
        out = [pen.line((x, y + 70 * s), (x + w / 2, y)), pen.line((x + w / 2, y), (x + w, y + 70 * s)), pen.line((x, y + 70 * s), (x + w, y + 70 * s))]
        for k in range(4):
            xx = x + 20 * s + k * (w - 40 * s) / 3
            out.append(pen.line((xx, y + 90 * s), (xx, y + 220 * s)))
        return out + [pen.line((x - 8 * s, y + 235 * s), (x + w + 8 * s, y + 235 * s))], (w, h)
    if kind in ("person", "clerk"):
        w, h = 70 * s, (100 if kind == "clerk" else 170) * s
        cx = x + w / 2
        out = pen.ell(cx, y + 22 * s, 22 * s, 22 * s) + [pen.line((cx, y + 44 * s), (cx, y + 115 * s if kind == "person" else y + 95 * s)),
                                                         pen.line((cx - 32 * s, y + 72 * s), (cx + 32 * s, y + 72 * s))]
        if kind == "person":
            out += [pen.line((cx, y + 115 * s), (cx - 26 * s, y + 168 * s)), pen.line((cx, y + 115 * s), (cx + 26 * s, y + 168 * s))]
        return out, (w, h)
    if kind == "counter":   # a clerk behind a desk
        w, h = 120 * s, 150 * s
        c, _ = shape(pen, "clerk", x + 25 * s, y, s * .75)
        return c + pen.rect(x, y + 80 * s, x + w, y + 145 * s), (w, h)
    if kind == "hourglass":
        w, h = 110 * s, 160 * s
        return [pen.line((x, y), (x + w, y)), pen.line((x, y + h), (x + w, y + h)),
                pen.line((x + 10 * s, y), (x + w - 10 * s, y + h)), pen.line((x + w - 10 * s, y), (x + 10 * s, y + h))], (w, h)
    if kind == "clock":
        r = 60 * s
        cx, cy = x + r, y + r
        return pen.ell(cx, cy, r, r) + [pen.line((cx, cy), (cx, cy - r * .65)), pen.line((cx, cy), (cx + r * .5, cy + r * .1))], (2 * r, 2 * r)
    if kind == "bulb":
        cx, cy = x + 120 * s, y + 120 * s
        out = pen.ell(cx, cy, 60 * s, 64 * s) + pen.rect(cx - 28 * s, cy + 66 * s, cx + 28 * s, cy + 110 * s)
        for a in (-2.6, -2.0, -1.57, -1.1, -.5):
            out.append(pen.line((cx + 90 * s * math.cos(a), cy + 90 * s * math.sin(a)), (cx + 118 * s * math.cos(a), cy + 118 * s * math.sin(a))))
        return out, (240 * s, 240 * s)
    if kind == "cloud":
        w, h = 240 * s, 140 * s
        out = []
        for cx, cy, r in ((x + 70 * s, y + 80 * s, 55 * s), (x + 130 * s, y + 55 * s, 60 * s), (x + 185 * s, y + 85 * s, 50 * s)):
            out += pen.ell(cx, cy, r, r * .9, turns=.8)
        return out + [pen.line((x + 20 * s, y + 130 * s), (x + 230 * s, y + 130 * s))], (w, h)
    if kind == "check":
        return pen.check(x, y + 40 * s, s), (70 * s, 70 * s)
    if kind == "cross":
        return pen.cross(x + 40 * s, y + 40 * s, s), (80 * s, 80 * s)
    raise ValueError(f"unknown picture '{kind}'")


PICTURES = ("phone", "server", "db", "bank", "person", "clerk", "counter", "hourglass", "clock", "bulb", "cloud", "check", "cross")


# ---------- timing: when is each word spoken? ----------
WORD = re.compile(r"\S+")


def word_times(cap):
    """Absolute time of each word of the caption's on-screen text."""
    words = cap["text"].split()
    a, b = float(cap["a"]), float(cap["b"])
    w = cap.get("words")
    if w and len(w) == len(words):
        return [a + float(x) for x in w]
    span = max(.3, (b - a) * .88)
    lens = [len(x) + 1 for x in words]
    tot, acc, out = sum(lens), 0, []
    for L in lens:
        out.append(a + span * acc / tot)
        acc += L
    return out


def norm(s):
    return re.sub(r"[^a-z0-9%]+", "", s.lower())


def cue_time(sc, el, problems, where):
    """Scene time at which an element starts: its cue word (or phrase), else "at" (planned seconds)."""
    caps = sorted(sc.get("captions", []), key=lambda c: c["a"])
    cue = el.get("cue")
    if cue:
        target = [norm(x) for x in str(cue).split()]
        first = int(el.get("caption", 0))
        for ci in range(first, len(caps)):
            ws = [norm(x) for x in caps[ci]["text"].split()]
            for i in range(len(ws) - len(target) + 1):
                if ws[i:i + len(target)] == target:
                    return word_times(caps[ci])[i] + float(el.get("delay", 0))
        problems.append(f"{where}: cue {cue!r} is not in this scene's captions" + (f" from caption {first}" if first else ""))
    if "at" in el:
        w = sc.get("warp")
        if w:  # planned -> new time: invert the warp
            for (n0, o0), (n1, o1) in zip(w, w[1:]):
                if o0 <= float(el["at"]) <= o1:
                    return n0 + (float(el["at"]) - o0) * (n1 - n0) / ((o1 - o0) or 1)
        return float(el["at"])
    return 0.3


# ---------- build each scene's drawing list ----------
def text_dur(t):
    return max(.5, min(2.2, .045 * len(t)))


def build(content):
    """Returns per scene: [(t0, dur, kind, payload, colour, width, overlap_ok, label)], plus problems."""
    scenes, problems = [], []
    for si, sc in enumerate(content["scenes"]):
        items = []
        pen = Pen(1000 + si)
        hd = sc.get("heading")
        if hd:
            items.append((.05, text_dur(hd), "t", ((70, 230), hd, sc.get("heading_size", 84), "la", False), ACC, 0, False, "heading"))
        for ei, el in enumerate(sc.get("sketch", [])):
            where = f"scene {si + 1} sketch #{ei + 1} ({el.get('type')})"
            try:
                t0 = cue_time(sc, el, problems, where)
                add = lambda dur, kind, pay, c, w=6, ok=False: items.append((t0, dur, kind, pay, c, w, ok or bool(el.get("overlap_ok")), where))
                c = col(el.get("color"))
                typ = el["type"]
                lab = el.get("label")
                if typ == "text":
                    al = {"left": "la", "center": "ma", "right": "ra"}[el.get("align", "left")]
                    add(el.get("dur", text_dur(el["text"])), "t", ((el["x"], el["y"]), el["text"], el.get("size", 56), al, bool(el.get("mono"))), c)
                elif typ == "box":
                    x, y, w, h = el["x"], el["y"], el["w"], el["h"]
                    add(el.get("dur", .7), "s", pen.rect(x, y, x + w, y + h), c)
                    if lab:
                        sz = el.get("label_size", 44)
                        items.append((t0 + .3, text_dur(lab), "t", ((x + w / 2, y + h / 2 - sz * .62), lab, sz, "ma", False), c, 0, False, where + " label"))
                elif typ == "circle":
                    add(el.get("dur", .6), "s", pen.ell(el["x"], el["y"], el["r"], el["r"]), c)
                    if lab:
                        sz = el.get("label_size", 48)
                        items.append((t0 + .25, text_dur(lab), "t", ((el["x"], el["y"] - sz * .62), lab, sz, "ma", False), c, 0, False, where + " label"))
                elif typ in ("arrow", "line", "wave", "bracket", "underline"):
                    a, b = tuple(el["from"]), tuple(el["to"])
                    if typ == "arrow":
                        strokes = pen.arrow(a, b)
                    elif typ == "wave":
                        strokes = pen.wave(a, b, el.get("amp", 24))
                    elif typ == "bracket":
                        ang = math.atan2(b[1] - a[1], b[0] - a[0]) + math.pi / 2
                        dx, dy = 26 * math.cos(ang), 26 * math.sin(ang)
                        strokes = [pen.line(a, b), pen.line((a[0] - dx, a[1] - dy), (a[0] + dx, a[1] + dy)), pen.line((b[0] - dx, b[1] - dy), (b[0] + dx, b[1] + dy))]
                    else:
                        strokes = [pen.line(a, b)]
                    wdt = el.get("width", 12 if typ == "bracket" else 6)
                    add(el.get("dur", max(.4, math.dist(a, b) / 900)), "s", strokes, c, wdt, typ == "underline")
                    if lab:
                        sz = el.get("label_size", 44)
                        mx, my = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
                        ly = my + 24 if typ == "bracket" else my - sz * 1.4 - (el.get("amp", 24) + 12 if typ == "wave" else 0)
                        items.append((t0 + .3, text_dur(lab), "t", ((mx, ly), lab, sz, "ma", False), c, 0, False, where + " label"))
                elif typ == "ring":
                    x, y, w, h = el["x"], el["y"], el["w"], el["h"]
                    add(el.get("dur", .6), "s", pen.ell(x + w / 2, y + h / 2, w / 2 + 14, h / 2 + 10), col(el.get("color"), COLORS["red"]), 5, True)
                elif typ == "dots":
                    n, r, gap = int(el.get("n", 10)), el.get("r", 32), el.get("gap", 88)
                    for i in range(n):
                        items.append((t0 + i * .05, .4, "s", pen.ell(el["x"] + r + i * gap, el["y"] + r, r, r), c, 5, False, where))
                    done = 0
                    for f in el.get("fill", []):
                        ft = cue_time(sc, f, problems, where + " fill")
                        cnt = int(f["count"])
                        dur = float(f.get("dur", .4 * max(1, cnt - done)))
                        fc = col(f.get("color"), COLORS["red"])
                        for i in range(done, min(n, cnt)):
                            items.append((ft + (i - done) * dur / max(1, cnt - done), .3, "s",
                                          pen.scribble(el["x"] + r + i * gap, el["y"] + r, r - 3), fc, 6, True, where))
                        done = max(done, cnt)
                elif typ == "code":
                    x, y, w = el["x"], el["y"], el["w"]
                    lines, sz = el["lines"], el.get("size", 40)
                    h = el.get("h", 90 + len(lines) * sz * 1.4)
                    add(.7, "s", pen.rect(x, y, x + w, y + h), c)
                    if el.get("title"):
                        items.append((t0 + .2, .5, "t", ((x + 26, y + 10), el["title"], 46, "la", False), col(el.get("title_color"), c), 0, False, where))
                    for k, ln in enumerate(lines):
                        items.append((t0 + .5 + k * el.get("line_dur", .5), el.get("line_dur", .5), "t",
                                      ((x + 36, y + 76 + k * sz * 1.4), ln, sz, "la", True), INK, 0, False, where))
                    for hl in el.get("highlight", []):
                        ht = cue_time(sc, hl, problems, where + " highlight")
                        k = int(hl["line"])
                        tw = font(sz, True).getlength(lines[k])
                        cy = y + 76 + k * sz * 1.4 + sz * .62
                        items.append((ht, .6, "s", pen.ell(x + 36 + tw / 2, cy, tw / 2 + 30, sz * .72), col(hl.get("color"), COLORS["red"]), 5, True, where))
                elif typ == "checklist":
                    x, y, sz, step = el["x"], el["y"], el.get("size", 56), el.get("step", 140)
                    for k, it in enumerate(el["items"]):
                        it_t = cue_time(sc, it, problems, where + f" item {k + 1}") if it.get("cue") or "at" in it else t0 + k * 1.2
                        yy = y + k * step
                        items.append((it_t, .4, "s", pen.rect(x, yy, x + 70, yy + 70), INK, 6, False, where))
                        items.append((it_t + .2, text_dur(it["text"]), "t", ((x + 110, yy), it["text"], sz, "la", False), INK, 0, False, where))
                        items.append((it_t + .9, .3, "s", pen.check(x + 10, yy + 32, .9), COLORS["green"], 8, True, where))
                elif typ in PICTURES:
                    s = el.get("scale", 1.0)
                    strokes, (w, h) = shape(pen, typ, el["x"], el["y"], s)
                    add(el.get("dur", .9), "s", strokes, c, el.get("width", 6), typ in ("check", "cross"))
                    if lab:
                        sz = el.get("label_size", 44)
                        items.append((t0 + .4, text_dur(lab), "t", ((el["x"] + w / 2, el["y"] + h + 14), lab, sz, "ma", False), c, 0, False, where + " label"))
                else:
                    problems.append(f"{where}: unknown type {typ!r}")
            except KeyError as e:
                problems.append(f"{where}: missing {e}")
        scenes.append(items)
    return scenes, problems


# ---------- drawing ----------
def plen(pts):
    return sum(math.dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1))


def draw_strokes(d, strokes, c, w, frac):
    budget = sum(plen(s) for s in strokes) * frac
    r = w / 2
    for s in strokes:
        for i in range(len(s) - 1):
            seg = math.dist(s[i], s[i + 1])
            if budget <= 0:
                return
            e = s[i + 1]
            if seg > budget:
                f = budget / seg
                e = (s[i][0] + (s[i + 1][0] - s[i][0]) * f, s[i][1] + (s[i + 1][1] - s[i][1]) * f)
            d.line([s[i], e], fill=c, width=w)
            d.ellipse((e[0] - r, e[1] - r, e[0] + r, e[1] + r), fill=c)
            budget -= seg


def draw_text(im, pay, c, frac):
    (xy, text, size, anchor, mono) = pay
    f = font(size, mono)
    d = ImageDraw.Draw(im)
    if frac >= 1:
        d.text(xy, text, font=f, fill=c, anchor=anchor)
        return
    l, _, r, _ = d.textbbox(xy, text, font=f, anchor=anchor)
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(layer).text(xy, text, font=f, fill=c + (255,), anchor=anchor)
    mask = Image.new("L", (W, H), 0)
    ImageDraw.Draw(mask).rectangle((0, 0, l + (r - l) * frac, H), fill=255)
    layer.putalpha(ImageChops.multiply(layer.getchannel("A"), mask))
    im.alpha_composite(layer)


def board(items, t, full=False):
    im = Image.new("RGBA", (W, H), PAPER + (255,))
    d = ImageDraw.Draw(im)
    for t0, dur, kind, pay, c, w, ok, _ in items:
        if not full and t < t0:
            continue
        frac = 1.0 if full or not dur else min(1.0, (t - t0) / dur)
        if kind == "s":
            draw_strokes(d, pay, c, w, frac)
        else:
            draw_text(im, pay, c, frac)
            d = ImageDraw.Draw(im)
    return im


def subtitles(im, sc, t):
    caps = sorted(sc.get("captions", []), key=lambda c: c["a"])
    cur = [c for c in caps if c["a"] - .1 <= t]
    if not cur:
        return
    cap = cur[-1]
    ws, st = cap["text"].split(), word_times(cap)
    wi = max([i for i, s in enumerate(st) if s <= t] or [-1])
    d = ImageDraw.Draw(im)
    f = font(58)
    lines, line = [], []
    for i, w in enumerate(ws):
        if line and d.textlength(" ".join([ws[j] for j in line] + [w]), font=f) > 940:
            lines.append(line)
            line = []
        line.append(i)
    lines.append(line)
    pages = [lines[i:i + 2] for i in range(0, len(lines), 2)]
    pg = next((p for p in pages if max(wi, 0) in [j for l in p for j in l]), pages[0])
    d.line([(70, SUB_Y - 20), (W - 70, SUB_Y - 20)], fill=(220, 216, 205), width=3)
    for li, line in enumerate(pg):
        txt = " ".join(ws[j] for j in line)
        x, y = W / 2 - d.textlength(txt, font=f) / 2, SUB_Y + 20 + li * 80
        for j in line:
            w = ws[j]
            ww = d.textlength(w, font=f)
            d.text((x, y), w, font=f, fill=ACC if j == wi else (INK if j < wi else GREY))
            if j == wi:
                d.line([(x, y + 68), (x + ww, y + 68)], fill=ACC, width=5)
            x += ww + d.textlength(" ", font=f)


_STATE = {}


def setup(path):
    content = json.load(open(path))
    scenes, problems = build(content)
    starts, t = [], 0.0
    for sc in content["scenes"]:
        starts.append(t)
        t += float(sc["dur"])
    _STATE.update(content=content, scenes=scenes, starts=starts, total=t, problems=problems)


def frame(T):
    c, scenes, starts = _STATE["content"], _STATE["scenes"], _STATE["starts"]
    si = max(i for i, s in enumerate(starts) if s <= T + 1e-9)
    sc, t = c["scenes"][si], T - starts[si]
    im = board(scenes[si], t)
    if si > 0 and t < .35:  # wipe the previous board away
        e = t / .35
        prev = board(scenes[si - 1], 0, full=True)
        im.alpha_composite(prev.crop((int(W * e), 0, W, H)), (int(W * e), 0))
    subtitles(im, sc, t)
    d = ImageDraw.Draw(im)
    d.text((W - 60, 90), c.get("brand", "Daily Engineering Insight"), font=font(40), fill=GREY, anchor="ra")
    if c.get("eyebrow"):
        d.text((60, 90), c["eyebrow"], font=font(40), fill=GREY, anchor="la")
    # chapter progress: one short line per scene
    n = len(starts)
    for i in range(n):
        x0 = 60 + i * (960 / n)
        d.line([(x0, 160), (x0 + 960 / n - 14, 160)], fill=ACC if i <= si else (225, 222, 212), width=6)
    return im.convert("RGB")


def _seg(args):
    path, a, b, out = args
    setup(path)
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS),
                          "-i", "-", "-c:v", "libx264", "-preset", "veryfast", "-crf", str(_STATE["content"].get("crf", 20)),
                          "-pix_fmt", "yuv420p", out], stdin=subprocess.PIPE)
    for k in range(a, b):
        p.stdin.write(frame(k / FPS).tobytes())
    p.stdin.close()
    p.wait()
    return out


def render(path, out_mp4, workers=None):
    setup(path)
    N = int(round(_STATE["total"] * FPS))
    k = workers or min(4, os.cpu_count() or 1)
    step = math.ceil(N / k)
    tmp = out_mp4 + ".parts"
    os.makedirs(tmp, exist_ok=True)
    jobs = [(path, i * step, min(N, (i + 1) * step), os.path.join(tmp, f"part{i}.mp4")) for i in range(k) if i * step < N]
    with Pool(len(jobs)) as pool:
        files = pool.map(_seg, jobs)
    lst = os.path.join(tmp, "list.txt")
    with open(lst, "w") as fh:
        fh.write("".join(f"file '{os.path.abspath(f)}'\n" for f in files))
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy",
                    "-movflags", "+faststart", out_mp4], check=True)
    for f in files + [lst]:
        os.remove(f)
    os.rmdir(tmp)
    print(f"rendered {N} frames ({_STATE['total']:.1f}s) -> {out_mp4}")


# ---------- layout check ----------
def check(path, outdir):
    """Text touching other text or drawings, anything outside the safe area, and cues that are
    not in the captions. Elements that are meant to overlap (rings, underlines, scribbles, ticks,
    or "overlap_ok": true) are skipped. Writes layout-report.txt and contact-sheet.png."""
    setup(path)
    os.makedirs(outdir, exist_ok=True)
    d = ImageDraw.Draw(Image.new("RGB", (10, 10)))
    probs = list(_STATE["problems"])
    for si, items in enumerate(_STATE["scenes"]):
        boxes = []
        for t0, dur, kind, pay, c, w, ok, where in items:
            if kind == "t":
                (xy, text, size, anchor, mono) = pay
                b = d.textbbox(xy, text, font=font(size, mono), anchor=anchor)
                boxes.append(("t", b, text, where, ok, None))
            else:
                pts = [p for s in pay for p in s]
                b = (min(p[0] for p in pts) - w / 2, min(p[1] for p in pts) - w / 2, max(p[0] for p in pts) + w / 2, max(p[1] for p in pts) + w / 2)
                boxes.append(("s", b, None, where, ok, pts))
        for kind, b, text, where, ok, pts in boxes:
            what = f"text {text!r}" if kind == "t" else where
            if where == "heading" and kind == "t":
                if b[2] > SAFE[2]:
                    probs.append(f"scene {si + 1}: heading {text!r} runs past the right edge; shorten it or set heading_size")
                continue
            if b[0] < SAFE[0] or b[2] > SAFE[2] or b[3] > SAFE[3] or b[1] < 300:
                probs.append(f"scene {si + 1}: {what} ({where}) is outside the drawing area x 40-1040, y 300-1540: "
                             f"{tuple(int(v) for v in b)}")
        texts = [x for x in boxes if x[0] == "t"]
        for i, (_, b, text, where, ok, _) in enumerate(texts):
            for (_, b2, text2, where2, ok2, _) in texts[i + 1:]:
                if not (b[2] + 4 <= b2[0] or b2[2] + 4 <= b[0] or b[3] + 4 <= b2[1] or b2[3] + 4 <= b[1]):
                    probs.append(f"scene {si + 1}: text {text!r} overlaps text {text2!r}")
            if ok:
                continue
            for kind, b2, _, where2, ok2, pts in boxes:
                if kind != "s" or ok2:
                    continue
                inside = sum(1 for p in pts if b[0] - 4 <= p[0] <= b[2] + 4 and b[1] - 4 <= p[1] <= b[3] + 4)
                if inside > 2:
                    probs.append(f"scene {si + 1}: text {text!r} is crossed by {where2}")
    # contact sheet: each scene at its end
    sheet = Image.new("RGB", (6 * 300, math.ceil(len(_STATE["scenes"]) / 6) * 534), "white")
    for si, items in enumerate(_STATE["scenes"]):
        im = board(items, 0, full=True).convert("RGB").resize((300, 534))
        sheet.paste(im, ((si % 6) * 300, (si // 6) * 534))
    sheet.save(os.path.join(outdir, "contact-sheet.png"))
    with open(os.path.join(outdir, "layout-report.txt"), "w") as fh:
        fh.write("Doodle layout check\n" + ("\n".join(probs) if probs else "no overlaps found") + "\n")
    print("layout check: " + (f"{len(probs)} problem(s), see layout-report.txt" if probs else "no overlaps found"))
    for p in probs:
        print("  " + p)
    print(f"sheet: {os.path.join(outdir, 'contact-sheet.png')}")
    return 1 if probs else 0


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    if "--check" in sys.argv:
        sys.exit(check(sys.argv[1], sys.argv[2]))
    render(sys.argv[1], sys.argv[2])
