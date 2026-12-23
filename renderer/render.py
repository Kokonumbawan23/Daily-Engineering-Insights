#!/usr/bin/env python3
"""Daily insight video renderer.

content.json -> 1080x1920 30fps MP4, drawn frame by frame with Pillow and
encoded with ffmpeg. No browser and no network needed.

Usage:
  python3 render.py content.json out.mp4            # full render
  python3 render.py content.json out.mp4 --stills 3,10.5,40   # PNGs only
  python3 render.py content.json checkdir --check  # overlap report + contact sheet
"""
import json
import math
import os
import subprocess
import sys
import time
from functools import lru_cache
from multiprocessing import Pool

from PIL import Image, ImageDraw, ImageFilter, ImageFont

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from timing import warp_time  # noqa: E402

W, H, FPS = 1080, 1920, 30
SS = 2  # supersampling for anti-aliased shapes and text
X0, CW = 80, 920  # content left edge and width

C = {
    "paper": (246, 243, 236), "ink": (22, 24, 29), "muted": (85, 90, 100),
    "accent": (15, 110, 92), "soft": (220, 239, 233), "red": (179, 38, 30),
    "redsoft": (249, 226, 223), "amber": (178, 106, 0), "ambersoft": (251, 237, 213),
    "white": (255, 255, 255), "code": (27, 30, 36), "line": (222, 217, 206),
    "grey": (196, 192, 184), "greysoft": (233, 229, 221), "inksoft": (60, 64, 72), "blue": (50, 108, 229),
}
FONT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fonts")  # bundled copies
FONTS = {k: os.path.join(FONT_DIR, v) for k, v in {
    "disp": "InterDisplay-ExtraBold.otf", "dispb": "InterDisplay-Bold.otf",
    "bold": "Inter-Bold.otf", "semi": "Inter-SemiBold.otf",
    "med": "Inter-Medium.otf", "reg": "Inter-Regular.otf",
    "mono": "DejaVuSansMono.ttf", "monob": "DejaVuSansMono-Bold.ttf",
}.items()}


def col(c, a=None):
    rgb = C[c] if isinstance(c, str) else tuple(c)
    return rgb if a is None else (*rgb[:3], int(a))


def mix(c1, c2, k):
    return tuple(int(round(a + (b - a) * k)) for a, b in zip(col(c1), col(c2)))


@lru_cache(None)
def F(name, size):
    return ImageFont.truetype(FONTS[name], int(size))


def clamp(x, a=0.0, b=1.0):
    return a if x < a else b if x > b else x


def ease(x):
    x = clamp(x)
    return 1 - (1 - x) ** 3


def ramp(t, at, d=0.45):
    return ease((t - at) / d) if d > 0 else (1.0 if t >= at else 0.0)


def tw(s, font, size):
    return F(font, size).getlength(s)


def wrap(text, font, size, maxw):
    lines = []
    for para in str(text).split("\n"):
        cur = ""
        for w in para.split(" "):
            test = (cur + " " + w).strip()
            if not cur or tw(test, font, size) <= maxw:
                cur = test
            else:
                lines.append(cur)
                cur = w
        lines.append(cur)
    return lines


# ---------------------------------------------------------------- canvas
class Cv:
    """Supersampled RGBA drawing surface in 1x coordinates."""

    def __init__(self, w, h, ox=0, oy=0, m=0):
        self.w, self.h, self.ox, self.oy, self.m = w, h, ox, oy, m
        size = (int((w + 2 * m) * SS), int((h + 2 * m) * SS))
        self.img = Image.new("RGBA", size, (0, 0, 0, 0))
        self.d = ImageDraw.Draw(self.img)
        self.sh = None

    def P(self, x, y):
        return ((x - self.ox + self.m) * SS, (y - self.oy + self.m) * SS)

    def rrect(self, x, y, w, h, r, fill=None, outline=None, width=0):
        if w < 1 or h < 1:
            return
        r = min(r, w / 2, h / 2)
        x0, y0 = self.P(x, y)
        x1, y1 = self.P(x + w, y + h)
        self.d.rounded_rectangle([x0, y0, x1 - 1, y1 - 1], radius=r * SS, fill=fill,
                                 outline=outline, width=int(width * SS))

    def shadow(self, x, y, w, h, r, alpha=34, blur=16, dy=8):
        if self.sh is None:
            self.sh = Image.new("RGBA", self.img.size, (0, 0, 0, 0))
        d = ImageDraw.Draw(self.sh)
        x0, y0 = self.P(x, y + dy)
        x1, y1 = self.P(x + w, y + h + dy)
        d.rounded_rectangle([x0, y0, x1, y1], radius=r * SS, fill=(30, 28, 20, alpha))
        self._blur = blur

    def text(self, x, y, s, font, size, fill, anchor="la"):
        self.d.text(self.P(x, y), s, font=F(font, size * SS), fill=fill, anchor=anchor)

    def line(self, pts, fill, width):
        self.d.line([self.P(x, y) for x, y in pts], fill=fill, width=int(width * SS), joint="curve")

    def poly(self, pts, fill):
        self.d.polygon([self.P(x, y) for x, y in pts], fill=fill)

    def circle(self, cx, cy, r, fill=None, outline=None, width=0):
        x0, y0 = self.P(cx - r, cy - r)
        x1, y1 = self.P(cx + r, cy + r)
        self.d.ellipse([x0, y0, x1, y1], fill=fill, outline=outline, width=int(width * SS))

    def check(self, cx, cy, s, fill, width, k=1.0):
        pts = [(cx - s * 0.45, cy + s * 0.02), (cx - s * 0.12, cy + s * 0.33), (cx + s * 0.48, cy - s * 0.35)]
        if k >= 1:
            self.line(pts, fill, width)
            return
        # partial stroke for draw-on animation
        l1 = math.dist(pts[0], pts[1])
        l2 = math.dist(pts[1], pts[2])
        L = (l1 + l2) * k
        if L <= l1:
            f = L / l1
            self.line([pts[0], (pts[0][0] + (pts[1][0] - pts[0][0]) * f, pts[0][1] + (pts[1][1] - pts[0][1]) * f)], fill, width)
        else:
            f = (L - l1) / l2
            self.line([pts[0], pts[1], (pts[1][0] + (pts[2][0] - pts[1][0]) * f, pts[1][1] + (pts[2][1] - pts[1][1]) * f)], fill, width)

    def cross(self, cx, cy, s, fill, width):
        h = s * 0.38
        self.line([(cx - h, cy - h), (cx + h, cy + h)], fill, width)
        self.line([(cx - h, cy + h), (cx + h, cy - h)], fill, width)

    def para(self, x, y, text, font, size, fill, maxw, lh=None, align="left"):
        lh = lh or int(size * 1.3)
        lines = wrap(text, font, size, maxw)
        for i, ln in enumerate(lines):
            if align == "center":
                self.text(x + maxw / 2, y + i * lh, ln, font, size, fill, anchor="ma")
            else:
                self.text(x, y + i * lh, ln, font, size, fill)
        return len(lines) * lh

    def finish(self):
        img = self.img
        if self.sh is not None:
            sh = self.sh.filter(ImageFilter.GaussianBlur(self._blur * SS / 2))
            img = Image.alpha_composite(sh, img)
        out = img.convert("RGBa").resize((int(self.w + 2 * self.m), int(self.h + 2 * self.m)),
                                         Image.LANCZOS).convert("RGBA")
        return (out, self.m)


TRACK = None  # list while checking layout: (tag, box) of every visible sprite
TAG = ""


def place(base, spr, x, y, op=1.0):
    if op <= 0.004:
        return
    img, m = spr
    if TRACK is not None and op > 0.5 and not TAG.endswith(":fx"):
        bb = img.getchannel("A").point(lambda v: 255 if v > 90 else 0).getbbox()
        if bb:
            ox, oy = int(round(x - m)), int(round(y - m))
            TRACK.append((TAG, (bb[0] + ox, bb[1] + oy, bb[2] + ox, bb[3] + oy)))
    a = img.getchannel("A")
    if op < 0.996:
        a = a.point(lambda v, o=op: int(v * o))
    base.paste(img, (int(round(x - m)), int(round(y - m))), a)


def aa(base, x, y, w, h, fn, op=1.0):
    """Draw something dynamic (arrows, highlights) anti-aliased in a bbox."""
    x, y, w, h = int(x) - 4, int(y) - 4, int(w) + 8, int(h) + 8
    cv = Cv(w, h, ox=x, oy=y)
    fn(cv)
    place(base, cv.finish(), x, y, op)


CACHE = {}


def cached(key, fn):
    if key not in CACHE:
        CACHE[key] = fn()
    return CACHE[key]


# ---------------------------------------------------------------- sprites
STYLES = {
    "plain": dict(fill="white", border="line", title="ink", sub="muted"),
    "accent": dict(fill="soft", border="accent", title="accent", sub="inksoft"),
    "dark": dict(fill="ink", border="ink", title="white", sub=(200, 204, 210)),
    "bad": dict(fill="redsoft", border="red", title="red", sub="inksoft"),
    "warn": dict(fill="ambersoft", border="amber", title="amber", sub="inksoft"),
    "ok": dict(fill="soft", border="accent", title="accent", sub="inksoft"),
    "ghost": dict(fill="greysoft", border="grey", title="muted", sub="muted"),
}
DARK_FILLS = {"accent", "red", "ink", "amber", "inksoft", "muted"}


def node_sprite(n, style):
    st = STYLES[style]
    w, h = n["w"], n["h"]
    cv = Cv(w, h, m=28)
    cv.shadow(0, 0, w, h, 22)
    cv.rrect(0, 0, w, h, 22, fill=col(st["fill"]), outline=col(st["border"]), width=3)
    ts = n.get("size", 36)
    lines = wrap(n["title"], "bold", ts, w - 40)
    subl = wrap(n.get("sub", ""), "med", 27, w - 40) if n.get("sub") else []
    total = len(lines) * ts * 1.2 + (len(subl) * 34 + 8 if subl else 0)
    y = (h - total) / 2
    for ln in lines:
        cv.text(w / 2, y, ln, "bold", ts, col(st["title"]), anchor="ma")
        y += ts * 1.2
    y += 8
    for ln in subl:
        cv.text(w / 2, y, ln, "med", 27, col(st["sub"]), anchor="ma")
        y += 34
    return cv.finish()


def pill_sprite(text, fill, fg="white", size=26, font="bold", icon=None, pad=22):
    w = tw(text, font, size) + pad * 2 + (size + 10 if icon else 0)
    h = size * 1.75
    cv = Cv(w, h, m=4)
    cv.rrect(0, 0, w, h, h / 2, fill=col(fill))
    x = pad
    if icon:
        c = (x + size / 2, h / 2)
        if icon == "x":
            cv.cross(*c, size * 0.95, col(fg), 4)
        elif icon == "check":
            cv.check(*c, size * 0.95, col(fg), 4)
        elif icon == "warn":
            cv.text(c[0], c[1], "!", "disp", size, col(fg), anchor="mm")
        x += size + 10
    cv.text(x, h / 2, text, font, size, col(fg), anchor="lm")
    return cv.finish()


def chip_sprite(p):
    """A callout card with icon and wrapped text."""
    w = p.get("w", CW)
    tone = p.get("tone", "bad")
    fill = {"bad": "redsoft", "warn": "ambersoft", "ok": "soft", "plain": "white"}[tone]
    fg = {"bad": "red", "warn": "amber", "ok": "accent", "plain": "ink"}[tone]
    size = p.get("size", 32)
    lines = wrap(p["text"], "semi", size, w - 130)
    h = max(96, len(lines) * size * 1.3 + 44)
    cv = Cv(w, h, m=24)
    cv.shadow(0, 0, w, h, 20, alpha=26)
    cv.rrect(0, 0, w, h, 20, fill=col(fill), outline=col(fg), width=3)
    cv.circle(56, h / 2, 26, fill=col(fg))
    icon = p.get("icon", {"bad": "x", "warn": "warn", "ok": "check", "plain": "check"}[tone])
    if icon == "x":
        cv.cross(56, h / 2, 30, col("white"), 5)
    elif icon == "check":
        cv.check(56, h / 2, 30, col("white"), 5)
    else:
        cv.text(56, h / 2, "!", "disp", 34, col("white"), anchor="mm")
    y = (h - len(lines) * size * 1.3) / 2
    for ln in lines:
        cv.text(104, y, ln, "semi", size, col(fg if tone != "plain" else "ink"))
        y += size * 1.3
    return cv.finish()


# ---------------------------------------------------------------- parts
def edge_points(a, b):
    ax, ay, aw, ah = a["x"], a["y"], a["w"], a["h"]
    bx, by, bw, bh = b["x"], b["y"], b["w"], b["h"]
    if by >= ay + ah - 4:  # b below a
        sx = ax + aw / 2
        ex = bx + bw / 2
        if abs(sx - ex) < aw / 2 and abs(sx - ex) < bw / 2:  # overlapping columns: straight down
            sx = ex = (max(ax, bx) + min(ax + aw, bx + bw)) / 2
        return (sx, ay + ah + 6), (ex, by - 8)
    if bx >= ax + aw - 4:
        return (ax + aw + 6, ay + ah / 2), (bx - 8, by + bh / 2)
    if bx + bw <= ax + 4:
        return (ax - 6, ay + ah / 2), (bx + bw + 8, by + bh / 2)
    return (ax + aw / 2, ay - 6), (bx + bw / 2, by + bh + 8)


def draw_arrow(base, s, e, k, color, width=6, dashed=False, head=True):
    if k <= 0.01:
        return
    ex, ey = s[0] + (e[0] - s[0]) * k, s[1] + (e[1] - s[1]) * k
    L = math.dist(s, (ex, ey))
    if L < 2:
        return
    ux, uy = (ex - s[0]) / L, (ey - s[1]) / L
    hl = 22

    def fn(cv):
        tip = (ex, ey)
        endl = (ex - ux * hl * 0.7, ey - uy * hl * 0.7) if head else tip
        if dashed:
            seg, gap, pos = 18, 12, 0.0
            Lb = math.dist(s, endl)
            while pos < Lb:
                p1 = (s[0] + ux * pos, s[1] + uy * pos)
                q = min(pos + seg, Lb)
                p2 = (s[0] + ux * q, s[1] + uy * q)
                cv.line([p1, p2], color, width)
                pos += seg + gap
        else:
            cv.line([s, endl], color, width)
        if head:
            px, py = -uy, ux
            cv.poly([tip, (ex - ux * hl + px * hl * 0.55, ey - uy * hl + py * hl * 0.55),
                     (ex - ux * hl - px * hl * 0.55, ey - uy * hl - py * hl * 0.55)], color)

    x0, y0 = min(s[0], ex) - 30, min(s[1], ey) - 30
    aa(base, x0, y0, abs(ex - s[0]) + 60, abs(ey - s[1]) + 60, fn)


def state_at(items, t, default):
    cur = default
    prev, since = default, -99
    for st in items:
        if t >= st["at"]:
            prev, cur, since = cur, st, st["at"]
    return prev, cur, since


def part_diagram(base, p, t, key):
    nodes = {n["id"]: n for n in p["nodes"]}
    # edges first (under nodes)
    for i, e in enumerate(p.get("edges", [])):
        a, b = nodes[e["from"]], nodes[e["to"]]
        s, en = edge_points(a, b)
        k = ramp(t, e["at"], e.get("dur", 0.6))
        color = col(e.get("color", "accent"))
        for st in e.get("states", []):
            if t >= st["at"]:
                color = mix(color, st["color"], ramp(t, st["at"], 0.35))
        draw_arrow(base, s, en, k, color, dashed=e.get("dashed", False))
        if e.get("packets") and k >= 1:
            stop = e.get("packets_until", 1e9)
            if t < stop:
                for j in range(3):
                    ph = ((t - e["at"]) * 0.7 + j / 3) % 1
                    cx, cy = s[0] + (en[0] - s[0]) * ph, s[1] + (en[1] - s[1]) * ph
                    aa(base, cx - 12, cy - 12, 24, 24,
                       lambda cv, cx=cx, cy=cy, c=color: cv.circle(cx, cy, 9, fill=c))
        if e.get("label") and k >= 1:
            spr = cached(key + f"el{i}", lambda e=e: pill_sprite(e["label"], e.get("label_fill", "white"),
                                                                  e.get("label_fg", "ink"), 22, "semi"))
            mx, my = (s[0] + en[0]) / 2, (s[1] + en[1]) / 2
            sw, sh = spr[0].size[0] - 2 * spr[1], spr[0].size[1] - 2 * spr[1]
            place(base, spr, mx - sw / 2 + e.get("label_dx", 0), my - sh / 2, ramp(t, e["at"] + e.get("dur", 0.6), 0.3))
    for n in p["nodes"]:
        k = ramp(t, n["at"], 0.45)
        if k <= 0:
            continue
        dy = 26 * (1 - k)
        prev, cur, since = state_at(n.get("states", []), t, {"style": n.get("style", "plain")})
        sp_cur = cached(key + n["id"] + cur["style"], lambda s=cur["style"], n=n: node_sprite(n, s))
        if since > -99 and t < since + 0.35:
            sp_prev = cached(key + n["id"] + prev["style"], lambda s=prev["style"], n=n: node_sprite(n, s))
            f = ramp(t, since, 0.35)
            place(base, sp_prev, n["x"], n["y"] + dy, k * (1 - f))
            place(base, sp_cur, n["x"], n["y"] + dy, k * f)
        else:
            place(base, sp_cur, n["x"], n["y"] + dy, k)
        if since > -99 and cur.get("pulse") and since <= t < since + 1.2:
            f = (t - since) / 1.2
            grow = 30 * f
            c = col(STYLES[cur["style"]]["border"])
            aa(base, n["x"] - grow, n["y"] - grow, n["w"] + 2 * grow, n["h"] + 2 * grow,
               lambda cv, g=grow, c=c, f=f: cv.rrect(n["x"] - g, n["y"] - g, n["w"] + 2 * g, n["h"] + 2 * g,
                                                     22 + g, outline=(*c, int(255 * (1 - f))), width=5))
        if cur.get("badge"):
            spr = cached(key + n["id"] + "b" + cur["badge"], lambda b=cur["badge"], st=cur: pill_sprite(
                b, STYLES[st["style"]]["border"], "white", 24, "bold", icon=st.get("icon")))
            bw = spr[0].size[0] - 2 * spr[1]
            place(base, spr, n["x"] + n["w"] - bw + 10, n["y"] - 24 + dy, ramp(t, since + 0.15, 0.3))
    for i, st in enumerate(p.get("stamps", [])):
        if t < st["at"]:
            continue
        k = ramp(t, st["at"], 0.3)
        spr = cached(key + f"st{i}", lambda st=st: stamp_sprite(st))
        img, m = spr
        sc = 1.35 - 0.35 * k
        if sc > 1.001:
            img = img.resize((int(img.size[0] * sc), int(img.size[1] * sc)), Image.BILINEAR)
        place(base, (img, 0), st["x"] - img.size[0] / 2, st["y"] - img.size[1] / 2, k)


def stamp_sprite(st):
    tone = st.get("tone", "red")
    size = st.get("size", 30)
    w = tw(st["text"], "disp", size) + 46 + 40
    h = size * 1.9
    cv = Cv(w, h, m=6)
    cv.rrect(0, 0, w, h, 14, fill=col("white"), outline=col(tone), width=4)
    cv.cross(30, h / 2, size, col(tone), 5) if st.get("icon", "x") == "x" else cv.check(30, h / 2, size, col(tone), 5)
    cv.text(56, h / 2, st["text"], "disp", size, col(tone), anchor="lm")
    img, m = cv.finish()
    img = img.rotate(st.get("rot", -6), resample=Image.BICUBIC, expand=True)
    return (img, 0)


def part_chips(base, p, t, key):
    for i, c in enumerate(p["items"]):
        k = ramp(t, c["at"], 0.45)
        if k <= 0:
            continue
        spr = cached(key + f"c{i}", lambda c=c: chip_sprite(c))
        place(base, spr, c.get("x", X0), c["y"] + 24 * (1 - k), k)


def part_text(base, p, t, key):
    k = ramp(t, p["at"], 0.45)
    if k <= 0:
        return

    def build():
        w = p.get("w", CW)
        lines = wrap(p["text"], p.get("font", "med"), p.get("size", 34), w)
        lh = p.get("size", 34) * 1.32
        cv = Cv(w, len(lines) * lh + 10, m=2)
        cv.para(0, 0, p["text"], p.get("font", "med"), p.get("size", 34), col(p.get("color", "ink")), w, lh,
                p.get("align", "left"))
        return cv.finish()

    place(base, cached(key, build), p.get("x", X0), p["y"] + 18 * (1 - k), k)


def seg_sprite(text, w, h, fill):
    cv = Cv(w, h, m=2)
    cv.rrect(0, 0, w, h, 14, fill=col(fill))
    fg = "white" if fill in DARK_FILLS else "ink"
    size = 26
    while size > 18 and tw(text, "semi", size) > w - 24:
        size -= 1
    if tw(text, "semi", size) <= w - 16:
        cv.text(w / 2, h / 2, text, "semi", size, col(fg), anchor="mm")
    return cv.finish()


def part_timeline(base, p, t, key):
    x0, w = p.get("x", X0), p.get("w", CW)
    y = p["y"]
    t0, t1 = p["t0"], p["t1"]
    bh, gap = p.get("bar_h", 66), p.get("track_gap", 150)

    def X(v):
        return x0 + (v - t0) / (t1 - t0) * w

    tracks = p["tracks"]
    first_at = min(tr["at"] for tr in tracks)
    for ti, tr in enumerate(tracks):
        ty = y + ti * gap
        k = ramp(t, tr["at"], 0.45)
        if k <= 0:
            continue
        lab = cached(key + f"tl{ti}", lambda tr=tr: text_sprite(tr["label"], "semi", 28, col("muted")))
        place(base, lab, x0, ty, k)
        bar = cached(key + f"tb{ti}", lambda: seg_sprite("", w, bh, "greysoft"))
        place(base, bar, x0, ty + 44, k)
        for si, sg in enumerate(tr["segs"]):
            kk = ramp(t, sg["at"], sg.get("dur", 0.7))
            if kk <= 0:
                continue
            sx, ex = X(sg["a"]), X(sg["b"])
            full = cached(key + f"s{ti}_{si}", lambda sg=sg, sx=sx, ex=ex: seg_sprite(sg.get("text", ""), ex - sx, bh, sg["color"]))
            if kk < 1:
                img, m = full
                cw = max(1, int((ex - sx) * kk) + m)
                place(base, (img.crop((0, 0, cw, img.size[1])), m), sx, ty + 44, 1)
            else:
                place(base, full, sx, ty + 44, 1)
    # axis
    ka = ramp(t, first_at, 0.45)
    ay = y + len(tracks) * gap - 30
    if ka > 0:
        def axis(cv):
            cv.line([(x0, ay), (x0 + w, ay)], col("grey"), 3)
            v = t0
            while v <= t1 + 1e-6:
                cv.line([(X(v), ay - 8), (X(v), ay + 8)], col("grey"), 3)
                v += p["step"]
        aa(base, x0 - 10, ay - 12, w + 20, 24, axis, ka)
        ticks = cached(key + "ticks", lambda: ticks_sprite(p, X))
        place(base, ticks, 0, ay + 14, ka)
    # gap band
    g = p.get("gap")
    if g and t >= g["at"]:
        kg = ramp(t, g["at"], 0.4)
        pulse = 0.55 + 0.25 * math.sin((t - g["at"]) * 5)
        gx, gw = X(g["a"]), X(g["b"]) - X(g["a"])
        for ti in range(len(tracks)):
            top = y + ti * gap + 44 - 8
            aa(base, gx, top, gw, bh + 16,
               lambda cv, top=top: cv.rrect(gx, top, gw, bh + 16, 12, fill=(*col("red"), 70), outline=col("red"), width=4),
               kg * pulse + 0.2 * kg)
        lab = cached(key + "gaplab", lambda: pill_sprite(g["label"], "red", "white", 26, "bold", icon="x"))
        lw = lab[0].size[0] - 2 * lab[1]
        place(base, lab, clamp(gx + gw / 2 - lw / 2, x0, x0 + w - lw), g.get("label_y", y - 34), kg)
    for mi, mk in enumerate(p.get("markers", [])):
        km = ramp(t, mk["at"], 0.4)
        if km <= 0:
            continue
        mx = X(mk["t"])
        top, bot = y + 30, y + (len(tracks) - 1) * gap + 44 + bh + 16
        c = col(mk.get("color", "ink"))
        aa(base, mx - 6, top, 12, (bot - top) * km,
           lambda cv, mx=mx, c=c, top=top, bot=bot, km=km: cv.line([(mx, top), (mx, top + (bot - top) * km)], c, 4))
        lab = cached(key + f"mk{mi}", lambda mk=mk: pill_sprite(mk["label"], mk.get("color", "ink"), "white", 24, "bold"))
        lw = lab[0].size[0] - 2 * lab[1]
        place(base, lab, clamp(mx - lw / 2, x0 - 10, x0 + w - lw + 10), y - 32 + mk.get("dy", 0), km)


def text_sprite(s, font, size, fill):
    w = tw(s, font, size) + 4
    cv = Cv(w, size * 1.3, m=2)
    cv.text(0, 0, s, font, size, fill)
    return cv.finish()


def ticks_sprite(p, X):
    cv = Cv(W, 40, m=0)
    v = p["t0"]
    while v <= p["t1"] + 1e-6:
        lab = f"{v:g}s"
        cv.text(X(v), 4, lab, "med", 24, col("muted"), anchor="ma")
        v += p["step"]
    if p.get("axis_label"):
        cv.text(X0 + CW, 4, "", "med", 24, col("muted"))
    return cv.finish()


def mapping_card(it, w, active=False):
    left_lines = wrap(it["left"], "bold", 38, w - 150)
    right_lines = wrap("→ " + it["right"], "semi", 31, w - 150)
    h = 44 + len(left_lines) * 48 + 12 + len(right_lines) * 41 + 36
    cv = Cv(w, h, m=28)
    cv.shadow(0, 0, w, h, 22, alpha=26)
    cv.rrect(0, 0, w, h, 22, fill=col("white"), outline=col("line"), width=2)
    cv.circle(64, 44 + 26, 30, fill=col("accent"))
    cv.text(64, 44 + 26, str(it["n"]), "disp", 32, col("white"), anchor="mm")
    y = 40
    for ln in left_lines:
        cv.text(120, y, ln, "bold", 38, col("ink"))
        y += 48
    y += 12
    for ln in right_lines:
        cv.text(120, y, ln, "semi", 31, col("accent"))
        y += 41
    return cv.finish(), h


def mapping_row(it, w):
    h = 84
    cv = Cv(w, h, m=24)
    cv.shadow(0, 0, w, h, 18, alpha=22)
    cv.rrect(0, 0, w, h, 18, fill=col("white"), outline=col("line"), width=2)
    cv.circle(46, h / 2, 24, fill=col("accent"))
    cv.text(46, h / 2, str(it["n"]), "disp", 28, col("white"), anchor="mm")
    cv.text(88, h / 2, it["left"], "bold", 30, col("ink"), anchor="lm")
    cv.text(w - 26, h / 2, "→ " + it["right"], "semi", 28, col("accent"), anchor="rm")
    return cv.finish(), h


def part_mapping(base, p, t, key):
    y = p["y"]
    items = p["items"]
    for i, it in enumerate(items):
        spr, h = cached(key + f"m{i}", lambda it=it: mapping_row(it, CW) if p.get("compact") else mapping_card(it, CW))
        k = ramp(t, it["at"], 0.5)
        if k > 0:
            place(base, spr, X0 + 40 * (1 - k), y, k)
            nxt = items[i + 1]["at"] if i + 1 < len(items) else 1e9
            act = ramp(t, it["at"] + 0.2, 0.3) * (1 - ramp(t, nxt, 0.3))
            if act > 0.01:
                aa(base, X0 - 4, y - 4, CW + 8, h + 8,
                   lambda cv, yy=y, hh=h: cv.rrect(X0 - 2, yy - 2, CW + 4, hh + 4, 24, outline=col("accent"), width=4),
                   act)
        y += h + p.get("gap", 24)


def code_layers(pn):
    w = pn.get("w", CW)
    lh, fs = pn.get("lh", 38), pn.get("fs", 25)
    n = len(pn["lines"])
    h = 72 + 22 + n * lh + 20
    bad = pn["kind"] == "bad"
    hc = col("red") if bad else (88, 200, 160)
    bg = Cv(w, h, m=28)
    bg.shadow(0, 0, w, h, 20, alpha=40)
    bg.rrect(0, 0, w, h, 20, fill=col("code"))
    bg.rrect(0, 0, w, 72, 20, fill=(36, 40, 48))
    bg.rrect(0, 50, w, 22, 0, fill=(36, 40, 48))
    bg.circle(42, 36, 17, fill=hc)
    if bad:
        bg.cross(42, 36, 20, col("white"), 4)
    else:
        bg.check(42, 36, 20, col("white"), 4)
    bg.text(74, 36, pn["title"], "bold", 29, hc, anchor="lm")
    if pn.get("file"):
        bg.text(w - 28, 36, pn["file"], "mono", 22, (139, 146, 158), anchor="rm")
    txt = Cv(w, h, m=0)
    for i, ln in enumerate(pn["lines"]):
        yy = 72 + 22 + i * lh + lh / 2
        draw_code_line(txt, 34, yy, ln, fs)
    return bg.finish(), txt.finish(), h


def draw_code_line(cv, x, ym, ln, fs):
    cw = F("mono", fs).getlength("M")
    COMMENT, KEY, VAL, TXT = (139, 146, 158), (126, 214, 192), (242, 200, 121), (230, 232, 236)
    code, comment = ln, ""
    idx = ln.find("#")
    if idx >= 0:
        code, comment = ln[:idx], ln[idx:]
    pos = 0

    def put(s, c, font="mono"):
        nonlocal pos
        if s:
            cv.text(x + pos * cw, ym, s, font, fs, c, anchor="lm")
            pos += len(s)

    if ":" in code:
        ci = code.index(":")
        k = code[:ci + 1]
        lead = len(k) - len(k.lstrip(" -"))
        put(k[:lead], (139, 146, 158))
        put(k[lead:], KEY, "monob")
        put(code[ci + 1:], VAL)
    else:
        put(code, TXT)
    put(comment, COMMENT)


def part_code(base, p, t, key):
    for pi, pn in enumerate(p["panels"]):
        k = ramp(t, pn["at"], 0.5)
        if k <= 0:
            continue
        bg, txt, h = cached(key + f"p{pi}", lambda pn=pn: code_layers(pn))
        op = k
        if pn.get("dim_at") is not None and t >= pn["dim_at"]:
            op *= 1 - (1 - pn.get("dim_to", 0.4)) * ramp(t, pn["dim_at"], 0.5)
        x, y = pn.get("x", X0), pn["y"] + 30 * (1 - k)
        w = pn.get("w", CW)
        lh = pn.get("lh", 38)
        place(base, bg, x, y, op)
        hc = col("red") if pn["kind"] == "bad" else col("accent")
        hl_fill = (*((179, 38, 30) if pn["kind"] == "bad" else (40, 170, 130)), 70)
        for hl in pn.get("highlights", []):
            kh = ramp(t, hl["at"], 0.4)
            if kh <= 0 or (hl.get("until") and t > hl["until"] + 0.3):
                continue
            if hl.get("until"):
                kh *= 1 - ramp(t, hl["until"], 0.3)
            a, b = hl["lines"][0], hl["lines"][-1]
            hy = y + 72 + 22 + a * lh
            hh = (b - a + 1) * lh
            ww = (w - 24) * kh
            aa(base, x + 12, hy, w - 24, hh,
               lambda cv, hy=hy, hh=hh, ww=ww: (cv.rrect(x + 12, hy, ww, hh, 8, fill=hl_fill),
                                                cv.rrect(x + 12, hy, 7, hh, 3, fill=hc)), op)
        place(base, txt, x, y, op)


def part_checklist(base, p, t, key):
    y = p["y"]
    k0 = ramp(t, p["at"], 0.45)
    if k0 > 0 and p.get("title"):
        place(base, cached(key + "t", lambda: text_sprite(p["title"], "disp", 40, col("ink"))), X0, y, k0)
    y += 76
    for i, it in enumerate(p["items"]):
        k = ramp(t, it["at"], 0.4)
        if k <= 0:
            y += 92
            continue
        spr = cached(key + f"i{i}", lambda it=it: checklist_row(it["text"]))
        place(base, spr, X0 + 30 * (1 - k), y, k)
        kc = ramp(t, it["at"] + 0.35, 0.4)
        if kc > 0:
            aa(base, X0, y, 60, 60, lambda cv, yy=y, kc=kc: (cv.rrect(X0, yy, 60, 60, 14, fill=col("accent")),
                                                            cv.check(X0 + 30, yy + 31, 34, col("white"), 6, kc)))
        y += 92


def checklist_row(text):
    cv = Cv(CW, 64, m=2)
    cv.rrect(0, 0, 60, 60, 14, fill=col("white"), outline=col("grey"), width=3)
    cv.text(84, 30, text, "semi", 34, col("ink"), anchor="lm")
    return cv.finish()


def part_flowchips(base, p, t, key):
    items = p["items"]
    sprs = [cached(key + f"f{i}", lambda it=it: pill_sprite(it["text"], it.get("fill", "accent"), "white", 46, "disp", pad=36))
            for i, it in enumerate(items)]
    widths = [s[0].size[0] - 2 * s[1] for s in sprs]
    gap = 74
    total = sum(widths) + gap * (len(items) - 1)
    x = X0 + (CW - total) / 2
    y = p["y"]
    hh = sprs[0][0].size[1] - 2 * sprs[0][1]
    for i, (s, w) in enumerate(zip(sprs, widths)):
        k = ramp(t, items[i]["at"], 0.4)
        if i > 0:
            ka = ramp(t, items[i]["at"] - 0.35, 0.35)
            draw_arrow(base, (x - gap + 10, y + hh / 2), (x - 10, y + hh / 2), ka, col("muted"), 5)
        place(base, s, x, y + 20 * (1 - k), k)
        x += w + gap


def steps_card(p):
    w = CW
    rows = []
    for i, s in enumerate(p["steps"]):
        lines = wrap(s, "med", 33, w - 150)
        rows.append(lines)
    h = 100 + sum(len(r) * 44 + 34 for r in rows) + 20
    cv = Cv(w, h, m=28)
    cv.shadow(0, 0, w, h, 24, alpha=30)
    cv.rrect(0, 0, w, h, 24, fill=col("white"), outline=col("line"), width=2)
    cv.rrect(0, 0, 12, h, 6, fill=col("accent"))
    cv.text(48, 34, p.get("title", ""), "disp", 40, col("accent"))
    y = 110
    tops = []
    for i, r in enumerate(rows):
        tops.append(y)
        cv.circle(76, y + 22, 24, fill=col("soft"), outline=col("accent"), width=2)
        cv.text(76, y + 22, str(i + 1), "bold", 26, col("accent"), anchor="mm")
        for ln in r:
            cv.text(122, y + 2, ln, "med", 33, col("ink"))
            y += 44
        y += 34
    return cv.finish(), h


def part_steps(base, p, t, key):
    spr, h = cached(key, lambda: steps_card(p))
    k = ramp(t, p["at"], 0.5)
    place(base, spr, X0, p["y"] + 30 * (1 - k), k)


def part_equation(base, p, t, key):
    k = ramp(t, p["at"], 0.5)
    if k <= 0:
        return

    def build():
        w = CW
        h = p.get("h", 190)
        cv = Cv(w, h, m=28)
        cv.shadow(0, 0, w, h, 22, alpha=28)
        cv.rrect(0, 0, w, h, 22, fill=col("soft"), outline=col("accent"), width=3)
        x = 40
        y = h / 2 + 10
        cv.text(40, 28, p.get("label", ""), "semi", 26, col("muted"))
        for tok in p["tokens"]:
            f = "disp" if tok.get("big") else "semi"
            size = tok.get("size", 40)
            cv.text(x, y, tok["t"], f, size, col(tok.get("c", "ink")), anchor="lm")
            x += tw(tok["t"], f, size) + 14
        return cv.finish()

    place(base, cached(key, build), X0, p["y"] + 26 * (1 - k), k)


def part_title(base, p, t, key):
    y = p["y"]
    k = ramp(t, p["at"], 0.5)
    eb = cached(key + "eb", lambda: pill_sprite(p["eyebrow"], "accent", "white", 28, "bold"))
    place(base, eb, X0, y + 20 * (1 - k), k)
    y += 110
    size, lh = p.get("size", 124), p.get("size", 124) * 1.04
    for i, (ln, acc) in enumerate(p["lines"]):
        kl = ramp(t, p["at"] + 0.35 + i * 0.25, 0.55)
        if kl <= 0:
            y += lh
            continue
        if acc:
            km = ramp(t, p["at"] + 1.2 + i * 0.2, 0.6)
            lw = tw(ln, "disp", size)
            aa(base, X0 - 12, y + size * 0.48, (lw + 24) * km, size * 0.5,
               lambda cv, yy=y, w=(lw + 24) * km: cv.rrect(X0 - 12, yy + size * 0.5, w, size * 0.46, 8, fill=col("soft")))
        spr = cached(key + f"l{i}", lambda ln=ln, acc=acc: text_sprite(ln, "disp", size, col("accent" if acc else "ink")))
        place(base, spr, X0, y + 30 * (1 - kl), kl)
        y += lh
    y += 40
    ks = ramp(t, p["at"] + 1.4, 0.5)
    sub = cached(key + "sub", lambda: para_sprite(p["sub"], "med", 42, col("muted"), CW))
    place(base, sub, X0, y + 20 * (1 - ks), ks)
    y += sub[0].size[1] - 2 * sub[1] + 50
    x = X0
    for i, c in enumerate(p.get("chips", [])):
        kc = ramp(t, p["at"] + 1.9 + i * 0.2, 0.4)
        spr = cached(key + f"c{i}", lambda c=c: pill_sprite(c, "white", "ink", 28, "semi"))
        place(base, spr, x, y + 16 * (1 - kc), kc)
        x += spr[0].size[0] - 2 * spr[1] + 16


def para_sprite(text, font, size, fill, w, lh=None):
    lines = wrap(text, font, size, w)
    lh = lh or size * 1.3
    cv = Cv(w, len(lines) * lh + 8, m=2)
    cv.para(0, 0, text, font, size, fill, w, lh)
    return cv.finish()


# ---------------------------------------------------------------- stage (2.5D objects)
import random as _random
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import iso  # noqa: E402

TONES = {"accent": "accent", "red": "red", "amber": "amber", "ink": "ink", "muted": "muted", "blue": (50, 108, 229)}


def tone(c):
    return col(TONES.get(c, c)) if isinstance(c, str) else tuple(c)


def obj_sprite(o, state):
    def mk():
        args = dict(o.get("args", {}))
        if "scale" in o:
            args["scale"] = o["scale"]
        ob = iso.build(o["kind"], **args)
        img = iso.variant(ob.img, "faded" if state == "gone" else state)
        return ob, img
    ob, img = cached(f"obj_{json.dumps(o.get('args', {}), sort_keys=True)}_{o['kind']}_{o.get('scale', 1)}_{state}", mk)
    return ob, img


def obj_state(o, t):
    st, since, prev = "normal", -99, "normal"
    for s in o.get("states", []):
        if t >= s["at"]:
            prev, st, since = st, s["state"], s["at"]
    return prev, st, since


def obj_hub(o, ob, port="mid"):
    if port == "top":
        return (o["x"], o["y"] - ob.top)
    px, py = ob.ports.get(port, (0, -ob.top * 0.5))
    return (o["x"] + px, o["y"] + py)


def label_sprite(text, sub, color="ink"):
    w = max(tw(text, "bold", 28), tw(sub or "", "med", 24)) + 8
    h = 36 + (30 if sub else 0)
    cv = Cv(w, h, m=8)
    cv.rrect(-8, -4, w + 16, h + 2, 12, fill=col("paper") + (225,))
    cv.text(w / 2, 0, text, "bold", 28, tone(color), anchor="ma")
    if sub:
        cv.text(w / 2, 36, sub, "med", 24, col("muted"), anchor="ma")
    return cv.finish(), w


BADGE = {"dead": ("red", "x"), "wait": ("amber", "icons/hourglass"), "ok": ("accent", "check"),
         "drain": ("amber", "icons/hourglass")}


def icon_disc(icon, fill, r=30):
    def mk():
        cv = Cv(2 * r, 2 * r, m=8)
        cv.shadow(0, 0, 2 * r, 2 * r, r, alpha=40, blur=10, dy=4)
        cv.circle(r, r, r, fill=tone(fill), outline=col("white"), width=4)
        if icon == "x":
            cv.cross(r, r, r * 1.0, col("white"), 6)
        elif icon == "check":
            cv.check(r, r, r * 1.0, col("white"), 6)
        img, m = cv.finish()
        if icon not in ("x", "check"):
            ic = iso.raster(icon, (255, 255, 255), int(r * 1.15), 2.2)
            img.alpha_composite(ic, (int(m + r - ic.size[0] / 2), int(m + r - ic.size[1] / 2)))
        return img, m
    return cached(f"disc_{icon}_{fill}_{r}", mk)


def draw_dot(base, x, y, r, color, op=1.0, ring=True):
    def fn(cv):
        if ring:
            cv.circle(x, y, r + 4, fill=col("white"))
        cv.circle(x, y, r, fill=color)
    aa(base, x - r - 6, y - r - 6, 2 * r + 12, 2 * r + 12, fn, op)


def lerp(a, b, k):
    return (a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k)


def along(path, k):
    segs = [math.dist(path[i], path[i + 1]) for i in range(len(path) - 1)]
    L = sum(segs) or 1
    d = clamp(k) * L
    for i, s in enumerate(segs):
        if d <= s or i == len(segs) - 1:
            return lerp(path[i], path[i + 1], d / s if s else 0)
        d -= s
    return path[-1]


def part_stage(base, p, t, key):
    t0 = p.get("at", 0)
    if t < t0:
        return
    objs = {o["id"]: o for o in p["objects"]}
    built = {}
    for o in p["objects"]:
        built[o["id"]] = obj_sprite(o, "normal")[0]

    def hub(ref, port="mid"):
        if isinstance(ref, (list, tuple)):
            return tuple(ref)
        if ":" in ref:
            ref, port = ref.split(":")
        o = objs[ref]
        return obj_hub(o, built[ref], port)

    def visible(o):
        return ramp(t, o.get("at", 0), 0.5)

    global TAG
    ptag = TAG
    TAG = ptag + ":fx"
    # ground links (under everything)
    for ln in p.get("links", []):
        k = ramp(t, ln.get("at", 0), 0.6)
        if k <= 0 or t >= ln.get("until", 1e9):
            continue
        a, b = hub(ln["a"], ln.get("pa", "mid")), hub(ln["b"], ln.get("pb", "mid"))
        c = tone(ln.get("color", "grey"))
        draw_arrow(base, a, b, k, c, width=ln.get("width", 5), dashed=ln.get("dashed", True), head=False)
    TAG = ptag + ":obj"
    # objects, back to front
    labels = []
    for o in sorted(p["objects"], key=lambda o: o["y"]):
        TAG = ptag + ":obj:" + o["id"]
        k = visible(o)
        if k <= 0:
            continue
        prev, st, since = obj_state(o, t)
        ob, img = obj_sprite(o, st)
        dx = 0
        if st == "dead" and t - since < 0.5:
            dx = math.sin((t - since) * 60) * 9 * (1 - (t - since) / 0.5)
        op = k
        if st == "gone":
            op *= 1 - ramp(t, since, 0.6)
        xf = ramp(t, since, 0.3)
        x, y = o["x"] - ob.ax + dx, o["y"] - ob.ay + 24 * (1 - k)
        if xf < 1 and prev != st and st != "gone":
            _, pimg = obj_sprite(o, prev)
            place(base, (pimg, 0), x, y, op * (1 - xf))
            place(base, (img, 0), x, y, op * xf)
        else:
            place(base, (img, 0), x, y, op)
        labels.append((o, ob, op))
        TAG = ptag + ":text"
        if st in BADGE and op > 0 and not o.get("nobadge"):
            bt = BADGE[st]
            spr = icon_disc(bt[1], bt[0], 28)
            bk = ramp(t, since, 0.3)
            hx, hy = o["x"] + o.get("badge_dx", 0), o["y"] - ob.top - 14
            place(base, spr, hx - 28, hy - 28 - 10 * (1 - bk), op * bk)
    TAG = ptag + ":label"
    for o, ob, op in labels:
        TAG = ptag + ":label:" + o["id"]
        if o.get("label"):
            spr, w = cached(key + "lab" + o["id"], lambda o=o: label_sprite(o["label"], o.get("sub"), o.get("label_color", "ink")))
            ly = o["y"] + o.get("label_dy", (ob.img.size[1] - ob.ay) * 0.55)
            place(base, spr, o["x"] - w / 2 + o.get("label_dx", 0), ly, op)
    TAG = ptag + ":fx"
    # packet flows
    for fi, f in enumerate(p.get("flows", [])):
        start, stop = f.get("start", 0), f.get("stop", 1e9)
        every, travel = f.get("every", 0.6), f.get("travel", 1.2)
        a, b = hub(f["a"]), hub(f["b"])
        path = [a] + [tuple(v) for v in f.get("via", [])] + [b]
        cut = f.get("cut_at")
        rf, rt = f.get("refuse_from", 1e9), f.get("refuse_to", 1e9)
        n0 = max(0, int((t - start - travel - 1.5) / every))
        n = n0
        while True:
            s = start + n * every + f.get("offset", 0)
            n += 1
            if s > t or s >= stop:
                break
            age = t - s
            c = tone(f.get("color", "accent"))
            if cut is not None and s < cut < s + travel:
                kc = (cut - s) / travel
                if t < cut:
                    pos = along(path, age / travel)
                    draw_dot(base, *pos, 13, c)
                else:
                    fall = t - cut
                    if fall > 0.9:
                        continue
                    pos = along(path, kc)
                    draw_dot(base, pos[0], pos[1] + 260 * fall * fall, 13, col("red"), 1 - fall / 0.9)
                continue
            if cut is not None and s >= cut:
                continue
            refused = rf <= s + travel < rt
            if age <= travel:
                kk = age / travel
                cc = mix(c, col("red"), clamp((kk - 0.6) / 0.4)) if refused else c
                pos = along(path, kk)
                draw_dot(base, *pos, 13, cc)
            elif refused and age < travel + 0.6:
                e = (age - travel) / 0.6
                spr = icon_disc("x", "red", 22)
                place(base, spr, b[0] - 22 + f.get("x_dx", 0), b[1] - 22 - 30 * e, 1 - e * e)
    TAG = ptag + ":text"
    # tokens: icon discs that travel and then sit as badges
    for tk in p.get("tokens", []):
        at, travel = tk["at"], tk.get("travel", 0.9)
        until = tk.get("until", 1e9)
        if t < at or t >= until:
            continue
        a, b = hub(tk["from"]), hub(tk["to"])
        b = (b[0] + tk.get("dx", 0), b[1] + tk.get("dy", 0))
        k = ease(clamp((t - at) / travel))
        pos = lerp(a, b, k)
        pos = (pos[0], pos[1] - math.sin(k * math.pi) * tk.get("arc", 60))
        op = ramp(t, at, 0.2) * (1 - ramp(t, until - 0.3, 0.3))
        spr = icon_disc(tk["icon"], tk.get("color", "ink"), tk.get("r", 30))
        r = tk.get("r", 30)
        place(base, spr, pos[0] - r, pos[1] - r, op)
        if tk.get("label"):
            ls = cached(key + "tkl" + tk["label"], lambda tk=tk: pill_sprite(tk["label"], tk.get("color", "ink"), size=24, pad=16))
            lw = ls[0].size[0] - 2 * ls[1]
            side = tk.get("label_side", "right")
            lx = pos[0] + r + 8 if side == "right" else pos[0] - r - 8 - lw
            place(base, ls, lx, pos[1] - 21, op * ramp(t, at + travel * 0.6, 0.3))
    TAG = ptag + ":obj"
    # walkers
    for wi, wk in enumerate(p.get("walkers", [])):
        st, dur = wk["start"], wk["dur"]
        if t < st or t > st + dur + wk.get("hold", 0):
            continue
        k = clamp((t - st) / dur)
        path = [hub(q) if isinstance(q, str) else tuple(q) for q in wk["path"]]
        pos = along(path, k)
        ob = cached(f"person_{wk.get('color', 'accent')}", lambda wk=wk: iso.build("person", color=tone(wk.get("color", "accent"))))
        bob = abs(math.sin((t - st) * 10)) * 4 if k < 1 else 0
        op = ramp(t, st, 0.3) * (1 - ramp(t, st + dur + wk.get("hold", 0) - 0.3, 0.3)) if wk.get("fade", True) else 1
        place(base, (ob.img, 0), pos[0] - ob.ax, pos[1] - ob.ay - bob, op)
        if wk.get("badge"):
            spr = icon_disc(wk["badge"], wk.get("badge_color", "accent"), 18)
            place(base, spr, pos[0] - 18, pos[1] - 140 - bob, op)
        if wk.get("refused_at") is not None and t >= st + wk["refused_at"]:
            e = clamp((t - st - wk["refused_at"]) / 0.8)
            spr = icon_disc("x", "red", 18)
            place(base, spr, pos[0] - 18, pos[1] - 140 - 10 * e, 1 - e * e if e > 0.6 else 1)
    TAG = ptag + ":text"
    # callouts: pills attached to objects
    for ci, c in enumerate(p.get("callouts", [])):
        if not (c["at"] <= t < c.get("until", 1e9)):
            continue
        k = ramp(t, c["at"], 0.3) * (1 - ramp(t, c.get("until", 1e9) - 0.3, 0.3))
        ref = hub(c["obj"], c.get("port", "mid")) if "obj" in c else tuple(c["xy"])
        spr = cached(key + f"co{ci}", lambda c=c: pill_sprite(c["text"], c.get("color", "ink"), size=c.get("size", 26),
                                                              icon=c.get("icon"), pad=18))
        w = spr[0].size[0] - 2 * spr[1]
        place(base, spr, ref[0] - w / 2 + c.get("dx", 0), ref[1] + c.get("dy", -60) + 12 * (1 - k), k)
    TAG = ptag + ":card"
    # list card (e.g. Service endpoints)
    if p.get("card"):
        cd = p["card"]
        k = ramp(t, cd.get("at", 0), 0.4)
        if k > 0:
            def mk():
                w, rows = cd["w"], cd["rows"]
                h = 64 + len(rows) * 52 + 14
                cv = Cv(w, h, m=24)
                cv.shadow(0, 0, w, h, 18, alpha=26)
                cv.rrect(0, 0, w, h, 18, fill=col("white"), outline=col("line"), width=3)
                cv.text(22, 20, cd["title"], "bold", 26, col("muted"))
                return cv.finish(), h
            spr, h = cached(key + "card", mk)
            place(base, spr, cd["x"], cd["y"] + 16 * (1 - k), k)
            for ri, r in enumerate(cd["rows"]):
                ry = cd["y"] + 64 + ri * 52
                sa = r.get("strike_at", 1e9)
                gone = ramp(t, sa, 0.4)
                ts = cached(key + f"cr{ri}", lambda r=r: text_sprite(r["text"], "mono", 26, col("ink")))
                tsg = cached(key + f"crg{ri}", lambda r=r: text_sprite(r["text"], "mono", 26, col("grey")))
                draw_dot(base, cd["x"] + 34, ry + 20, 8, mix(col(r.get("color", "accent")), col("grey"), gone), k, ring=False)
                place(base, ts, cd["x"] + 56, ry + 4, k * (1 - gone))
                place(base, tsg, cd["x"] + 56, ry + 4, k * gone)
                if gone > 0:
                    lw = (ts[0].size[0] - 2 * ts[1]) * gone
                    aa(base, cd["x"] + 52, ry + 18, lw + 8, 6,
                       lambda cv, x=cd["x"] + 52, y=ry + 21, lw=lw: cv.line([(x, y), (x + lw, y)], col("red"), 4), k)



def part_stage_tagged(base, p, t, key):
    global TAG
    saved = TAG
    try:
        part_stage(base, p, t, key)
    finally:
        TAG = saved


PARTS = {"diagram": part_diagram, "chips": part_chips, "text": part_text, "timeline": part_timeline,
         "mapping": part_mapping, "code": part_code, "checklist": part_checklist, "flowchips": part_flowchips,
         "steps": part_steps, "equation": part_equation, "title": part_title,
         "stage": part_stage_tagged}


# ---------------------------------------------------------------- chrome
def caption_sprite(text):
    maxw = CW - 60
    size = 40
    lines = wrap(text, "semi", size, maxw)
    lh = 54
    w = min(CW, max(tw(ln, "semi", size) for ln in lines) + 64)
    h = len(lines) * lh + 44
    cv = Cv(w, h, m=24)
    cv.shadow(0, 0, w, h, 26, alpha=50, blur=20)
    cv.rrect(0, 0, w, h, 26, fill=(22, 24, 29, 238))
    y = 22
    for ln in lines:
        cv.text(w / 2, y + lh / 2, ln, "semi", size, col("white"), anchor="mm")
        y += lh
    return cv.finish(), w, h


def draw_chrome(base, gt, sc_idx, scenes, total, content):
    d = ImageDraw.Draw(base)
    eb = cached("chrome_eb", lambda: text_sprite(content["eyebrow"].upper(), "bold", 26, col("accent")))
    place(base, eb, X0, 64)
    ch = scenes[sc_idx]
    lab = f"{sc_idx + 1}/{len(scenes)}  ·  {ch['chapter']}"
    cl = cached("chrome_ch" + lab, lambda: text_sprite(lab, "semi", 26, col("muted")))
    place(base, cl, X0 + CW - (cl[0].size[0] - 2 * cl[1]), 64)
    # segmented progress bar, one segment per scene
    gapw = 8
    segw = (CW - gapw * (len(scenes) - 1)) / len(scenes)
    for i, s in enumerate(scenes):
        sx = X0 + i * (segw + gapw)
        d.rounded_rectangle([sx, 112, sx + segw, 120], radius=4, fill=col("greysoft"))
        f = clamp((gt - s["start"]) / s["dur"])
        if f > 0:
            d.rounded_rectangle([sx, 112, sx + max(8, segw * f), 120], radius=4, fill=col("accent"))


def draw_heading(base, sc, t, key):
    if not sc.get("heading"):
        return
    k = ramp(t, 0.1, 0.5)
    h = cached(key + "h", lambda: text_sprite(sc["heading"], "disp", 70, col("ink")))
    place(base, h, X0, 168 + 20 * (1 - k), k)
    if sc.get("kicker"):
        kk = ramp(t, 0.35, 0.5)
        ks = cached(key + "k", lambda: para_sprite(sc["kicker"], "med", 34, col("muted"), CW))
        place(base, ks, X0, 262 + 16 * (1 - kk), kk)


def draw_caption(base, sc, t, key):
    for i, c in enumerate(sc.get("captions", [])):
        a, b = c["a"], c["b"]
        if a - 0.01 <= t < b:
            k = ramp(t, a, 0.25) * (1 - ramp(t, b - 0.22, 0.22))
            spr, w, h = cached(key + f"cap{i}", lambda c=c: caption_sprite(c["text"]))
            place(base, spr, X0 + (CW - w) / 2, 1690 - h / 2 + 10 * (1 - k), k)


def layout(content):
    t = 0.0
    for sc in content["scenes"]:
        sc["start"] = t
        t += sc["dur"]
    return t


def render_frame(content, gt):
    scenes = content["scenes"]
    idx = 0
    for i, s in enumerate(scenes):
        if s["start"] <= gt:
            idx = i
    sc = scenes[idx]
    t = gt - sc["start"]
    # voice-first scripts (timing.py): captions carry the new times, parts the planned ones
    tp = warp_time(sc, t)
    base = Image.new("RGB", (W, H), col("paper"))
    key = f"s{idx}_"
    global TAG
    TAG = "heading"
    draw_heading(base, sc, t, key)
    for pi, p in enumerate(sc.get("parts", [])):
        TAG = f"part{pi}"
        PARTS[p["type"]](base, p, tp, key + f"p{pi}_")
    # scene fade-out (content only; chrome and captions stay steady)
    fo = sc.get("fade_out", 0.35)
    if idx < len(scenes) - 1 and t > sc["dur"] - fo:
        k = (t - (sc["dur"] - fo)) / fo
        base = Image.blend(base, Image.new("RGB", (W, H), col("paper")), clamp(k))
    TAG = "chrome"
    draw_chrome(base, gt, idx, scenes, scenes[-1]["start"] + scenes[-1]["dur"], content)
    TAG = "caption"
    draw_caption(base, sc, t, key)
    return base


def _work(args):
    path, out, f0, f1, crf = args
    content = json.load(open(path))
    layout(content)
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}",
           "-r", str(FPS), "-i", "-", "-c:v", "libx264", "-preset", "medium", "-crf", str(crf),
           "-pix_fmt", "yuv420p", "-g", "60", "-tune", "animation", out]
    pr = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    for f in range(f0, f1):
        pr.stdin.write(render_frame(content, f / FPS).tobytes())
    pr.stdin.close()
    pr.wait()
    return pr.returncode


def overlap(a, b):
    w = min(a[2], b[2]) - max(a[0], b[0])
    h = min(a[3], b[3]) - max(a[1], b[1])
    return w * h if w > 0 and h > 0 else 0


def conflicts(track):
    out = []
    for tag, b in track:
        if b[0] < 16 or b[2] > W - 16 or b[1] < 0 or b[3] > H - 16:
            out.append(f"{tag} goes off screen at {b}")
    for i in range(len(track)):
        ta, a = track[i]
        for j in range(i + 1, len(track)):
            tb, b = track[j]
            if ta == "chrome" or tb == "chrome":
                continue
            fa, fb = (ta.split(":") + ["", ""])[:3], (tb.split(":") + ["", ""])[:3]
            if fa[0] == fb[0]:
                # same part: text against text, or a label against another object
                kinds = {fa[1], fb[1]}
                if kinds <= {"text", "label"}:
                    if fa[1] == fb[1] == "label" and fa[2] == fb[2]:
                        continue
                elif kinds == {"label", "obj"}:
                    if fa[2] == fb[2]:
                        continue
                else:
                    continue
            elif fa[1] == "obj" and fb[1] == "obj":
                continue
            if overlap(a, b) > 600:
                out.append(f"{ta} overlaps {tb} at {a} / {b}")
    return out


def check_layout(content, outdir):
    """Render sample frames, list overlapping sprites, and save a contact sheet."""
    global TRACK
    os.makedirs(outdir, exist_ok=True)
    times = []
    for sc in content["scenes"]:
        d = sc["dur"]
        pts = {0.45 * d, 0.75 * d, d - 0.5}
        for c in sc.get("captions", []):
            pts.add((c["a"] + c["b"]) / 2)
        times += sorted(sc["start"] + x for x in pts)
    problems, thumbs = [], []
    for gt in times:
        TRACK = []
        img = render_frame(content, gt)
        for c in sorted(set(conflicts(TRACK))):
            problems.append(f"t={gt:6.2f}s  {c}")
        thumbs.append(img.resize((270, 480)))
    TRACK = None
    cols = 8
    rows = math.ceil(len(thumbs) / cols)
    sheet = Image.new("RGB", (cols * 270, rows * 480), "white")
    for i, im in enumerate(thumbs):
        sheet.paste(im, ((i % cols) * 270, (i // cols) * 480))
    sheet.save(os.path.join(outdir, "contact-sheet.png"))
    with open(os.path.join(outdir, "layout-report.txt"), "w") as fh:
        fh.write("\n".join(problems) or "no overlaps found")
    print("\n".join(problems) if problems else "layout check: no overlaps found")
    print(f"checked {len(times)} frames; sheet: {os.path.join(outdir, 'contact-sheet.png')}")
    return 1 if problems else 0


def main():
    path, out = sys.argv[1], sys.argv[2]
    content = json.load(open(path))
    total = layout(content)
    if "--check" in sys.argv:
        sys.exit(check_layout(content, out))
    if "--stills" in sys.argv:
        ts = [float(x) for x in sys.argv[sys.argv.index("--stills") + 1].split(",")]
        os.makedirs(out, exist_ok=True)
        for t in ts:
            render_frame(content, t).save(os.path.join(out, f"still_{t:06.2f}.png"))
        return
    nf = int(round(total * FPS))
    nproc = int(os.environ.get("NPROC", os.cpu_count() or 2))
    tmp = out + ".parts"
    os.makedirs(tmp, exist_ok=True)
    bounds = [round(nf * i / nproc) for i in range(nproc + 1)]
    jobs = [(path, os.path.join(tmp, f"part{i:02d}.mp4"), bounds[i], bounds[i + 1], content.get("crf", 20))
            for i in range(nproc)]
    t0 = time.time()
    with Pool(nproc) as pool:
        rcs = pool.map(_work, jobs)
    if any(rcs):
        sys.exit(f"encoder failed: {rcs}")
    lst = os.path.join(tmp, "list.txt")
    with open(lst, "w") as fh:
        for j in jobs:
            fh.write(f"file '{os.path.abspath(j[1])}'\n")
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", lst,
                    "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-shortest",
                    "-c:v", "copy", "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", out], check=True)
    for j in jobs:
        os.remove(j[1])
    os.remove(lst)
    os.rmdir(tmp)
    print(f"rendered {nf} frames ({total:.1f}s) with {nproc} workers in {time.time() - t0:.1f}s -> {out}")


if __name__ == "__main__":
    main()
