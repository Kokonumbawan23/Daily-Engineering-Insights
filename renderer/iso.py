"""2.5D isometric objects for the insight videos.

Each builder returns an Obj: an RGBA sprite plus its ground anchor, its
height above the anchor, and named ports (points relative to the anchor).
Logos come from assets/logos (Simple Icons) and generic objects from
assets/icons (Tabler Icons). See assets/LICENSES.md.
"""
import io
import json
import os
import re
from functools import lru_cache

try:
    import cairosvg  # optional: only needed for SVGs without a pre-rendered mask
except ImportError:
    cairosvg = None
from PIL import Image, ImageDraw, ImageEnhance

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS = os.path.join(HERE, "assets")
BRANDS = json.load(open(os.path.join(ASSETS, "logos", "brands.json")))
SS = 2
COS, SIN = 0.866, 0.5


def hexc(rgb):
    return "#%02x%02x%02x" % tuple(rgb[:3])


def brand_rgb(slug):
    h = BRANDS[slug]["hex"]
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def mask_path(kind, nm, stroke):
    tag = "" if kind == "logos" else f"@{stroke:g}"
    return os.path.join(ASSETS, "png", kind, f"{nm}{tag}.png")


@lru_cache(None)
def raster(name, color, px, stroke=2.0):
    """A logo (logos/<slug>) or icon (icons/<name>) in one colour, px square.

    Uses the pre-rendered white mask in assets/png when it exists, so a run
    needs no SVG library. Falls back to cairosvg for new SVGs."""
    kind, nm = name.split("/")
    mp = mask_path(kind, nm, stroke)
    if os.path.exists(mp):
        m = Image.open(mp).convert("RGBA").getchannel("A")
        out = Image.new("RGBA", m.size, (*color[:3], 255))
        out.putalpha(m)
        return out.resize((px, px), Image.LANCZOS)
    if cairosvg is None:
        raise RuntimeError(f"no mask for {name} at stroke {stroke}; run tools/make_masks.py or pip install cairosvg")
    svg = open(os.path.join(ASSETS, kind, nm + ".svg")).read()
    c = hexc(color)
    if kind == "logos":
        svg = svg.replace("<svg ", f'<svg fill="{c}" ', 1)
    else:
        svg = svg.replace("currentColor", c)
        svg = re.sub(r'stroke-width="[0-9.]+"', f'stroke-width="{stroke}"', svg, count=1)
    png = cairosvg.svg2png(bytestring=svg.encode(), output_width=px, output_height=px)
    return Image.open(io.BytesIO(png)).convert("RGBA")


class Obj:
    def __init__(self, img, ax, ay, top, ports=None):
        self.img, self.ax, self.ay, self.top = img, ax, ay, top
        self.ports = ports or {}


class IsoCanvas:
    """Supersampled canvas; local coords with the ground anchor at (ax, ay)."""

    def __init__(self, w, h, ax, ay):
        self.w, self.h, self.ax, self.ay = w, h, ax, ay
        self.img = Image.new("RGBA", (w * SS, h * SS), (0, 0, 0, 0))
        self.d = ImageDraw.Draw(self.img)

    def ip(self, x, y, z):
        return (self.ax + (x - y) * COS, self.ay + (x + y) * SIN - z)

    def S(self, p):
        return (p[0] * SS, p[1] * SS)

    def poly(self, pts, fill, outline=None, width=2):
        self.d.polygon([self.S(p) for p in pts], fill=fill)
        if outline:
            self.d.line([self.S(p) for p in pts + [pts[0]]], fill=outline, width=width * SS, joint="curve")

    def line(self, pts, fill, width=2):
        self.d.line([self.S(p) for p in pts], fill=fill, width=int(width * SS), joint="curve")

    def ellipse(self, cx, cy, rx, ry, fill=None, outline=None, width=0):
        self.d.ellipse([(cx - rx) * SS, (cy - ry) * SS, (cx + rx) * SS, (cy + ry) * SS], fill=fill,
                       outline=outline, width=int(width * SS))

    def box(self, a, b, c, z0, top, left, right, edge=None, x0=0.0, y0=0.0):
        A, B, C, D = (x0 - a / 2, y0 - b / 2), (x0 + a / 2, y0 - b / 2), (x0 + a / 2, y0 + b / 2), (x0 - a / 2, y0 + b / 2)
        zt = z0 + c
        ip = self.ip
        lf = [ip(*D, z0), ip(*C, z0), ip(*C, zt), ip(*D, zt)]
        rf = [ip(*C, z0), ip(*B, z0), ip(*B, zt), ip(*C, zt)]
        tf = [ip(*A, zt), ip(*B, zt), ip(*C, zt), ip(*D, zt)]
        self.poly(lf, left)
        self.poly(rf, right)
        self.poly(tf, top)
        if edge:
            self.line([ip(*D, zt), ip(*C, zt), ip(*B, zt)], edge, 2)
            self.line([ip(*C, zt), ip(*C, z0)], edge, 2)
        faces = {
            "left": (ip(*D, zt), sub(ip(*C, zt), ip(*D, zt)), (0, c)),
            "right": (ip(*C, zt), sub(ip(*B, zt), ip(*C, zt)), (0, c)),
            "top": (ip(*A, zt), sub(ip(*B, zt), ip(*A, zt)), sub(ip(*D, zt), ip(*A, zt))),
        }
        return faces

    def map(self, src, face, s0=0.0, t0=0.0, s1=1.0, t1=1.0):
        """Affine-map an image onto part of a face (O, U, V)."""
        O, U, V = face
        O = (O[0] + U[0] * s0 + V[0] * t0, O[1] + U[1] * s0 + V[1] * t0)
        U = (U[0] * (s1 - s0), U[1] * (s1 - s0))
        V = (V[0] * (t1 - t0), V[1] * (t1 - t0))
        O, U, V = self.S(O), self.S(U), self.S(V)
        det = U[0] * V[1] - V[0] * U[1]
        if abs(det) < 1e-6:
            return
        N, M = src.size
        a = N * V[1] / det
        b = -N * V[0] / det
        d = -M * U[1] / det
        e = M * U[0] / det
        c = -(a * O[0] + b * O[1])
        f = -(d * O[0] + e * O[1])
        warped = src.transform(self.img.size, Image.AFFINE, (a, b, c, d, e, f), resample=Image.BICUBIC)
        self.img = Image.alpha_composite(self.img, warped)
        self.d = ImageDraw.Draw(self.img)

    def done(self, top=None, ports=None):
        img = self.img.convert("RGBa").resize((self.w, self.h), Image.LANCZOS).convert("RGBA")
        bb = img.getchannel("A").getbbox() or (0, 0, 1, 1)
        return Obj(img, self.ax, self.ay, self.ay - bb[1], ports)


def sub(p, q):
    return (p[0] - q[0], p[1] - q[1])


def shade(rgb, k):
    return tuple(max(0, min(255, int(v * k))) for v in rgb[:3])


def tile_img(px, logo, logo_color, bg=(255, 255, 255), radius=0.22, pad=0.2):
    im = Image.new("RGBA", (px, px), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, px - 1, px - 1], radius=int(px * radius), fill=(*bg, 255))
    if logo:
        ip = int(px * (1 - 2 * pad))
        im.alpha_composite(raster(logo, logo_color, ip), (int(px * pad), int(px * pad)))
    return im


def shadow(cv, rx, ry, alpha=40):
    cv.ellipse(cv.ax, cv.ay + 4, rx, ry, fill=(40, 34, 20, alpha))


# ------------------------------------------------------------------ objects
def pod(logo="logos/spring", scale=1.0):
    s = scale
    w, h = int(400 * s), int(320 * s)
    cv = IsoCanvas(w, h, w / 2, h - 90 * s)
    shadow(cv, 150 * s, 62 * s, 30)
    cv.box(250 * s, 190 * s, 16 * s, 0, (214, 234, 227), (176, 208, 197), (160, 194, 182), edge=(255, 255, 255, 140))
    top, left, right = (82, 178, 150), (15, 110, 92), (10, 82, 68)
    f = cv.box(190 * s, 120 * s, 100 * s, 16 * s, top, left, right, edge=(150, 220, 200, 200), y0=-6 * s)
    # corrugation ribs on the long face
    for i in range(1, 12):
        fr = i / 12
        if 0.3 < fr < 0.72:
            continue
        x = -95 * s + 190 * s * fr
        cv.line([cv.ip(x, 54 * s, 26 * s), cv.ip(x, 54 * s, 106 * s)], (9, 86, 70), 2.2 * s)
    cv.map(tile_img(240, logo, brand_rgb(logo.split("/")[1])), f["left"], 0.33, 0.14, 0.69, 0.86)
    cv.map(raster("logos/kubernetes", (255, 255, 255), 200), f["right"], 0.22, 0.2, 0.78, 0.8)
    return cv.done(h - (h - 70 * s - 125 * s), {"mid": (0, -70 * s)})


def loadbalancer(scale=1.0):
    s = scale
    w, h = int(300 * s), int(250 * s)
    cv = IsoCanvas(w, h, w / 2, h - 90 * s)
    shadow(cv, 110 * s, 48 * s)
    f = cv.box(160 * s, 160 * s, 58 * s, 0, (70, 79, 94), (46, 52, 64), (34, 39, 48), edge=(120, 130, 146))
    cv.map(raster("icons/load-balancer", (255, 255, 255), 220, 1.6), f["top"], 0.12, 0.12, 0.88, 0.88)
    for i in range(5):
        fr = 0.18 + i * 0.13
        p = cv.ip(-80 * s + 160 * s * fr, 80 * s, 22 * s)
        cv.ellipse(p[0], p[1], 5 * s, 5 * s, fill=(88, 214, 170) if i < 3 else (255, 196, 92))
    return cv.done(60 * s + 58 * s + 80 * s, {"mid": (0, -50 * s)})


def database(logo="logos/postgresql", scale=1.0):
    s = scale
    w, h = int(220 * s), int(260 * s)
    cv = IsoCanvas(w, h, w / 2, h - 46 * s)
    shadow(cv, 100 * s, 40 * s)
    col = brand_rgb(logo.split("/")[1])
    rx, ry, hh = 88 * s, 36 * s, 150 * s
    cx, by = cv.ax, cv.ay
    body = shade(col, 0.85)
    sil = Image.new("L", cv.img.size, 0)
    sd = ImageDraw.Draw(sil)
    sd.ellipse([(cx - rx) * SS, (by - ry) * SS, (cx + rx) * SS, (by + ry) * SS], fill=255)
    sd.rectangle([(cx - rx) * SS, (by - hh) * SS, (cx + rx) * SS, by * SS], fill=255)
    cv.img.paste(Image.new("RGBA", cv.img.size, (*body, 255)), (0, 0), sil)
    rmask = Image.new("L", cv.img.size, 0)
    ImageDraw.Draw(rmask).rectangle([(cx + rx * 0.38) * SS, 0, cv.img.size[0], cv.img.size[1]], fill=255)
    from PIL import ImageChops
    cv.img.paste(Image.new("RGBA", cv.img.size, (*shade(col, 0.7), 255)), (0, 0), ImageChops.multiply(sil, rmask))
    cv.d = ImageDraw.Draw(cv.img)
    for k in (0.36, 0.68):
        yy = by - hh * k
        cv.d.arc([(cx - rx) * SS, (yy - ry) * SS, (cx + rx) * SS, (yy + ry) * SS], 0, 180, fill=shade(col, 0.55), width=int(3 * s * SS))
    cv.ellipse(cx, by - hh, rx, ry, fill=shade(col, 1.15) if max(col) < 200 else shade(col, 1.0))
    cv.ellipse(cx, by - hh, rx * 0.8, ry * 0.8, fill=None, outline=(255, 255, 255, 90), width=2)
    lg = raster(logo, (255, 255, 255), int(78 * s * SS))
    cv.img.alpha_composite(lg, (int((cx - 39 * s) * SS), int((by - hh * 0.62 - 39 * s) * SS)))
    return cv.done(46 * s + hh + ry + 10, {"mid": (0, -hh * 0.5)})


def phone(scale=1.0, amount="Rp 100.000"):
    s = scale
    w, h = int(200 * s), int(300 * s)
    cv = IsoCanvas(w, h, w / 2 + 10 * s, h - 50 * s)
    shadow(cv, 70 * s, 30 * s)
    f = cv.box(16 * s, 118 * s, 210 * s, 0, (60, 64, 72), (30, 33, 39), (22, 24, 29), x0=0)
    scr = Image.new("RGBA", (300, 520), (0, 0, 0, 0))
    d = ImageDraw.Draw(scr)
    d.rounded_rectangle([0, 0, 299, 519], radius=34, fill=(246, 243, 236, 255))
    d.rounded_rectangle([110, 16, 190, 30], radius=7, fill=(22, 24, 29, 255))
    d.rounded_rectangle([30, 70, 270, 250], radius=24, fill=(15, 110, 92, 255))
    scr.alpha_composite(raster("icons/wallet", (255, 255, 255), 110, 1.8), (95, 100))
    d.rounded_rectangle([30, 290, 270, 330], radius=12, fill=(220, 239, 233, 255))
    d.rounded_rectangle([30, 350, 200, 380], radius=12, fill=(222, 217, 206, 255))
    d.rounded_rectangle([30, 420, 270, 480], radius=30, fill=(15, 110, 92, 255))
    cv.map(scr, f["right"], 0.06, 0.04, 0.94, 0.96)
    return cv.done(50 * s + 210 * s + 70 * s, {"mid": (8 * s, -105 * s)})


def building(icon="icons/building-bank", scale=1.0, roof=(22, 24, 29)):
    s = scale
    w, h = int(340 * s), int(310 * s)
    cv = IsoCanvas(w, h, w / 2, h - 80 * s)
    shadow(cv, 130 * s, 55 * s)
    f = cv.box(180 * s, 150 * s, 118 * s, 0, (250, 247, 240), (236, 230, 218), (214, 207, 194), edge=(200, 192, 178))
    cv.box(196 * s, 166 * s, 14 * s, 118 * s, shade(roof, 1.6) if max(roof) < 80 else roof, shade(roof, 0.9), shade(roof, 0.7))
    cv.map(raster(icon, (22, 24, 29), 240, 1.5), f["left"], 0.28, 0.12, 0.72, 0.88)
    for i in range(3):
        for j in range(2):
            fs = 0.15 + i * 0.27
            ft = 0.2 + j * 0.38
            cv.map(Image.new("RGBA", (10, 10), (150, 190, 200, 255)), f["right"], fs, ft, fs + 0.16, ft + 0.24)
    return cv.done(70 * s + 132 * s + 90 * s, {"mid": (0, -70 * s)})


def k8s_plane(scale=1.0):
    s = scale
    w, h = int(300 * s), int(240 * s)
    cv = IsoCanvas(w, h, w / 2, h - 90 * s)
    shadow(cv, 110 * s, 48 * s)
    blue = brand_rgb("kubernetes")
    f = cv.box(160 * s, 160 * s, 46 * s, 0, shade(blue, 1.15), shade(blue, 0.8), shade(blue, 0.62), edge=(170, 195, 245))
    cv.map(raster("logos/kubernetes", (255, 255, 255), 220), f["top"], 0.16, 0.16, 0.84, 0.84)
    return cv.done(60 * s + 46 * s + 80 * s, {"mid": (0, -40 * s)})


def shop(scale=1.0):
    s = scale
    a, b, c = 270 * s, 200 * s, 150 * s
    w, h = int(470 * s), int(440 * s)
    cv = IsoCanvas(w, h, w / 2, h - 125 * s)
    shadow(cv, 190 * s, 80 * s)
    f = cv.box(a, b, c, 0, (250, 247, 240), (244, 238, 226), (222, 215, 201), edge=(205, 197, 183))
    cv.box(a + 18 * s, b + 18 * s, 16 * s, c, (60, 160, 135), (15, 110, 92), (10, 82, 68))
    stripes = Image.new("RGBA", (400, 60), (0, 0, 0, 0))
    sd = ImageDraw.Draw(stripes)
    for i in range(10):
        sd.rectangle([i * 40, 0, i * 40 + 20, 59], fill=(15, 110, 92, 255))
        sd.rectangle([i * 40 + 20, 0, i * 40 + 39, 59], fill=(255, 255, 255, 255))
    cv.map(stripes, f["left"], 0.0, 0.0, 1.0, 0.16)
    door = Image.new("RGBA", (100, 200), (0, 0, 0, 0))
    ImageDraw.Draw(door).rounded_rectangle([0, 0, 99, 199], radius=10, fill=(52, 58, 70, 255))
    ImageDraw.Draw(door).ellipse([72, 96, 84, 108], fill=(242, 200, 121, 255))
    cv.map(door, f["left"], 0.42, 0.38, 0.62, 1.0)
    win = Image.new("RGBA", (10, 10), (190, 222, 228, 255))
    cv.map(win, f["left"], 0.08, 0.36, 0.34, 0.72)
    cv.map(win, f["left"], 0.7, 0.36, 0.94, 0.72)
    cv.map(raster("icons/building-store", (22, 24, 29), 200, 1.6), f["right"], 0.25, 0.25, 0.75, 0.85)
    door_ground = cv.ip(-a / 2 + a * 0.52, b / 2, 0)
    sign = cv.ip(-a / 2 + a * 0.52, b / 2, c * 0.84)
    ports = {"door": (door_ground[0] - cv.ax, door_ground[1] - cv.ay + 6 * s),
             "sign": (sign[0] - cv.ax, sign[1] - cv.ay), "mid": (0, -c * 0.5)}
    return cv.done(110 * s + c + 16 * s + 150 * s, ports)


def person(color=(15, 110, 92), scale=1.0):
    s = scale
    w, h = int(60 * s), int(110 * s)
    cv = IsoCanvas(w, h, w / 2, h - 10 * s)
    cv.ellipse(cv.ax, cv.ay, 20 * s, 8 * s, fill=(40, 34, 20, 45))
    cv.d.rounded_rectangle([(cv.ax - 16 * s) * SS, (cv.ay - 62 * s) * SS, (cv.ax + 16 * s) * SS, cv.ay * SS],
                           radius=int(14 * s * SS), fill=color)
    cv.ellipse(cv.ax, cv.ay - 78 * s, 15 * s, 15 * s, fill=(232, 190, 160))
    cv.d.chord([(cv.ax - 15 * s) * SS, (cv.ay - 93 * s) * SS, (cv.ax + 15 * s) * SS, (cv.ay - 63 * s) * SS], 180, 360,
               fill=(40, 34, 30))
    return cv.done(100 * s, {"mid": (0, -50 * s)})


BUILDERS = {"pod": pod, "lb": loadbalancer, "db": database, "phone": phone, "building": building,
            "k8s": k8s_plane, "shop": shop, "person": person}


def build(kind, **kw):
    return BUILDERS[kind](**kw)


def variant(img, state):
    """Recolour an object sprite for a state."""
    if state in (None, "normal"):
        return img
    a = img.getchannel("A")
    rgb = img.convert("RGB")
    if state == "faded":
        out = Image.blend(rgb, Image.new("RGB", rgb.size, (246, 243, 236)), 0.35)
        out.putalpha(a.point(lambda v: int(v * 0.55)))
        return out
    if state == "dead":
        g = ImageEnhance.Color(rgb).enhance(0.15)
        out = Image.blend(g, Image.new("RGB", rgb.size, (179, 38, 30)), 0.32)
        out.putalpha(a)
        return out
    if state == "wait":
        out = Image.blend(rgb, Image.new("RGB", rgb.size, (178, 106, 0)), 0.22)
        out.putalpha(a)
        return out
    return img
