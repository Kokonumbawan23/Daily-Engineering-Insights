// Engineering insight site: one Railway Function (Bun).
// Content lives in a Railway bucket:
//   posts/index.json          [{slug,date,weekday,theme,title,lede}] newest first
//   posts/<slug>.json         one post (see SCHEMA.md)
//   media/<slug>.mp4|.jpg     video and poster, served by short-lived presigned URLs
// A new post needs no redeploy: upload its three files and update posts/index.json.
// Pages: / (theme filter ?theme=), /archive, /tags, /tag/<topic>, /search?q=, /p/<slug>, /upload.
// Local preview: CONTENT_DIR=/path/to/insight-site bun run index.tsx

import { S3Client } from "bun";
import { createHash, timingSafeEqual } from "node:crypto";

const env = Bun.env;
const CONTENT_DIR = env.CONTENT_DIR;
const SITE_USER = env.SITE_USER ?? "";
const SITE_PASSWORD = env.SITE_PASSWORD ?? "";
const PUBLIC = env.SITE_PUBLIC === "true"; // draft by default: basic auth + noindex
const SITE_NAME = env.SITE_NAME ?? "Daily Engineering Insight";

// Railway buckets use virtual-hosted URLs. Bun's client does not add the bucket to the
// host by itself, so put it in the endpoint: https://<bucket>.t3.storageapi.dev
function bucketEndpoint(base = "", bucket = ""): string {
  try {
    const u = new URL(base);
    if (bucket && !u.hostname.startsWith(bucket + ".")) u.hostname = `${bucket}.${u.hostname}`;
    return u.origin;
  } catch {
    return base;
  }
}
const s3 = CONTENT_DIR
  ? null
  : new S3Client({
      accessKeyId: env.BUCKET_ACCESS_KEY_ID,
      secretAccessKey: env.BUCKET_SECRET_ACCESS_KEY,
      bucket: env.BUCKET_NAME,
      endpoint: bucketEndpoint(env.BUCKET_ENDPOINT, env.BUCKET_NAME),
      region: env.BUCKET_REGION ?? "auto",
      virtualHostedStyle: true,
    });


// Seed content: shown until the bucket has its own posts/index.json (first post's text).
const SEED_JSON: Record<string, any> = {"posts/index.json":[{"slug":"2026-12-11-graceful-shutdown-kubernetes","date":"2026-12-11","weekday":"Friday","theme":"Cloud, DevOps & observability","title":"Graceful shutdown on Kubernetes: deploys that don't drop payments","lede":"Every rolling deploy kills old pods. If a pod dies while a payment request is halfway through, the wallet may already be debited while the downstream call never finishes, and the client's retry can turn that into a stuck or double charge."}],"posts/2026-12-11-graceful-shutdown-kubernetes.json":{"slug":"2026-12-11-graceful-shutdown-kubernetes","date":"2026-12-11","weekday":"Friday","theme":"Cloud, DevOps & observability","title":"Graceful shutdown on Kubernetes: deploys that don't drop payments","highlight":"Graceful shutdown","lede":"Every rolling deploy kills old pods. If a pod dies while a payment request is halfway through, the wallet may already be debited while the downstream call never finishes, and the client's retry can turn that into a stuck or double charge.","video":"media/2026-12-11-graceful-shutdown-kubernetes.mp4","poster":"media/2026-12-11-graceful-shutdown-kubernetes.jpg","minutes":5,"sections":[{"kind":"text","heading":"How it works","paragraphs":["When Kubernetes deletes a pod, two things start at the same moment and nothing makes them wait for each other.","On one path, the pod is removed from the Service's endpoints, and kube-proxy, ingress controllers and cloud load balancers learn about it a few seconds later. On the other path, the kubelet sends SIGTERM to the container right away.","If the app stops at once on SIGTERM, requests that load balancers still route to the pod during those few seconds hit a closed door, and requests already in flight are cut halfway. That window is the gap."],"flow":[{"label":"Pod deleted","tone":"ink"},{"label":"Endpoints removed, load balancers catch up seconds later","tone":"amber"},{"label":"SIGTERM sent right away","tone":"red"}]},{"kind":"text","heading":"The fix: wait, drain, exit","paragraphs":["A preStop hook runs before SIGTERM is sent. A short sleep there (about 10 seconds) holds SIGTERM back until traffic has moved away from the pod.","Then the app shuts down gracefully: Spring Boot stops accepting new requests and lets in-flight ones finish, up to spring.lifecycle.timeout-per-shutdown-phase.","All of it has to fit inside terminationGracePeriodSeconds, which is counted from the delete and includes the preStop time. When it runs out, Kubernetes sends SIGKILL. So pick numbers that add up: preStop + drain + spare ≤ grace period."],"equation":["preStop 10s","+","drain 20s","+","spare","≤","grace 45s"]},{"kind":"analogy","heading":"In everyday life","story":"A shop closing for the night. First you flip the sign to CLOSED so nobody new walks in, but people already crossing the street still arrive, so you wait a moment. Then you serve everyone at the counter. At closing time the door gets locked, ready or not.","mapping":[["Flip the sign to CLOSED","Pod removed from the Service's endpoints"],["Wait for people crossing the street","preStop sleep while load balancers catch up"],["Serve everyone at the counter","Graceful drain of in-flight requests"],["Lock the door at closing time","Grace period ends, then SIGKILL"]]},{"kind":"uses","heading":"Where you'll see it","items":["Rolling deploys of a payment or top-up API, where a cut request can leave a debit without its matching credit.","Node drains during cluster upgrades or autoscaler scale-down, which evict pods exactly like a deploy does.","Preemptible or spot nodes being reclaimed, where the shutdown budget is short and fixed."],"skip":"A queue consumer that gets no Service traffic doesn't need the preStop sleep. It needs to stop pulling new messages and finish or release the ones it holds."},{"kind":"code","heading":"Mistake vs. better","mistake":{"title":"Mistake","lines":["# deployment.yaml (pod template)","spec:                      # grace: default 30s","  containers:","    - name: payments-api","      # no preStop hook","# application.yml (Boot 2.x)","server:","  shutdown: immediate       # Boot < 3.4"]},"better":{"title":"Better","lines":["# deployment.yaml (pod template)","spec:","  terminationGracePeriodSeconds: 45","  containers:","    - name: payments-api","      lifecycle:","        preStop:","          sleep: {seconds: 10}   # K8s 1.30+","# application.yml","server:","  shutdown: graceful        # default in Boot 3.4+","spring:","  lifecycle:","    timeout-per-shutdown-phase: 20s"]},"note":"On older clusters, use an exec preStop hook that runs sleep 10 (the image needs a shell). Graceful shutdown narrows the window but doesn't replace idempotency keys: retries still need to be safe."},{"kind":"checklist","heading":"Mid-level check","items":["Explain why SIGTERM races endpoint removal","Size the preStop sleep, drain timeout and grace period so they add up","Know your Spring Boot version's shutdown default","Prove it with a load test during a rollout"]},{"kind":"interview","heading":"Interview question","question":"Why can a pod still receive requests after it gets SIGTERM, and how do you make rollouts lossless?","answer":"Endpoint removal and SIGTERM happen in parallel, and load balancers update their routing a few seconds after the pod is marked for deletion. I add a short preStop sleep so traffic moves away first, enable graceful shutdown so in-flight requests finish, and set terminationGracePeriodSeconds above preStop plus drain time. I verify it by load-testing during a rollout, and I keep idempotency keys on payment endpoints so retries stay safe."}],"exercise":{"title":"Count the errors, then fix them","minutes":20,"steps":["Run a small Spring Boot app with a 3-second endpoint, 2 replicas, on a local kind cluster.","Load it from a pod inside the cluster with hey or k6. Port-forward skips the Service, so it hides the problem.","Run kubectl rollout restart and count the non-2xx responses.","Add the preStop sleep and graceful shutdown, then repeat. Aim for zero."]}}};
const SECTION_KINDS = new Set(["text", "analogy", "uses", "code", "checklist", "interview"]);
const SEED_MEDIA: Record<string, string> = {}; // small base64 JPEGs keyed by media path, optional

// Inter and Inter Display (SIL Open Font License 1.1), the faces the videos use, as Latin WOFF2
// files in site/fonts/ of the repository, pinned to a commit. Fetched once, then served from memory.
const FONT_BASE = env.FONT_BASE ?? "https://raw.githubusercontent.com/kokonumbawan23/daily-engineering-insights/634fa084ac574051537a1ff07199d6fa85704397/site/fonts/";
const FONT_FILES: Record<string, string> = { "inter-400": "Inter-Regular.woff2", "inter-600": "Inter-SemiBold.woff2", "display-800": "InterDisplay-ExtraBold.woff2" };
const fontCache = new Map<string, Promise<ArrayBuffer | null>>();
function font(key: string): Promise<ArrayBuffer | null> {
  if (!fontCache.has(key)) {
    const p = fetch(FONT_BASE + FONT_FILES[key], { signal: AbortSignal.timeout(8000) })
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .catch(() => null)
      .then((b) => {
        if (!b) fontCache.delete(key); // try again on a later request; the page falls back to system fonts
        return b;
      });
    fontCache.set(key, p);
  }
  return fontCache.get(key)!;
}

type Entry = { slug: string; date: string; weekday: string; theme: string; title: string; lede: string };

const cache = new Map<string, { at: number; value: any }>();
async function readJson(key: string): Promise<any | null> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  let value: any = null;
  try {
    const file = CONTENT_DIR ? Bun.file(`${CONTENT_DIR}/${key}`) : s3!.file(key);
    if (await file.exists()) value = await file.json();
  } catch (e) {
    console.error("read failed", key, String(e));
  }
  if (value === null && key in SEED_JSON && !(key !== "posts/index.json" && (await bucketHasIndex()))) value = SEED_JSON[key];
  cache.set(key, { at: Date.now(), value });
  return value;
}

async function bucketHasIndex(): Promise<boolean> {
  try {
    return CONTENT_DIR ? await Bun.file(`${CONTENT_DIR}/posts/index.json`).exists() : await s3!.file("posts/index.json").exists();
  } catch {
    return false;
  }
}

function mediaUrl(key: string): string {
  if (CONTENT_DIR) return `/local/${key}`;
  return s3!.presign(key, { expiresIn: 3600, method: "GET" });
}

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function fmtDate(d: string) {
  const t = new Date(d + "T00:00:00Z");
  return t.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

// The page styles live in site/static/site.css, because a Railway Function takes at most 96 KB
// of code. Fetched once at start from the repository, pinned to a commit like the fonts, and put
// inline in every page. Local previews read the file from the repository folder.
const CSS_URL = env.CSS_URL ?? "https://raw.githubusercontent.com/kokonumbawan23/daily-engineering-insights/71803152ae23cd897b12c7d918ab3fc106f23496/site/static/site.css";
const CSS_FALLBACK = "body{margin:0;background:#f6f3ec;color:#16181d;font:17px/1.6 system-ui,sans-serif}.wrap{max-width:1080px;margin:0 auto;padding:22px 20px 64px}a{color:#0f6e5c}.sr,.skiplink{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}";
let CSS = CSS_FALLBACK;
async function loadCss(): Promise<boolean> {
  try {
    const local = Bun.file(new URL("../static/site.css", import.meta.url).pathname);
    if (await local.exists()) return !!(CSS = await local.text());
  } catch {}
  try {
    const r = await fetch(CSS_URL, { signal: AbortSignal.timeout(8000) });
    if (r.ok) return !!(CSS = await r.text());
    console.error("site css", r.status);
  } catch (e) {
    console.error("site css unavailable", String(e));
  }
  return false;
}
const cssReady = loadCss().then((ok) => {
  if (!ok) {
    const retry = setInterval(() => loadCss().then((done) => done && clearInterval(retry)), 60_000);
  }
});

const CUBE = `<svg class="cube" viewBox="0 0 26 26" aria-hidden="true"><path d="M13 2 24 8 13 14 2 8Z" fill="#3fa58c"/><path d="M2 8 13 14V25L2 19Z" fill="#0f6e5c"/><path d="M24 8 13 14V25L24 19Z" fill="#0a4f42"/></svg>`;
const NAV: [string, string][] = [["/", "Posts"], ["/archive", "Archive"], ["/tags", "Topics"], ["/search", "Search"]];

function page(title: string, body: string, here = "", script = "") {
  const nav = NAV.map(([href, label]) => `<a href="${href}"${href === here ? ' aria-current="page"' : ""}>${label}</a>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${PUBLIC ? "" : '<meta name="robots" content="noindex,nofollow">'}<title>${esc(title)}</title>
<link rel="preload" href="/fonts/display-800.woff2" as="font" type="font/woff2" crossorigin><style>${CSS}</style></head>
<body><a class="skiplink" href="#main">Skip to content</a><div class="wrap"><header class="top"><div class="brandrow"><a class="brand" href="/">${CUBE}${esc(SITE_NAME)}</a>${PUBLIC ? "" : '<span class="draft">Draft</span>'}</div><nav class="site" aria-label="Site">${nav}</nav></header>
<main id="main" tabindex="-1">${body}</main><footer><span>One engineering idea a day, with a short video and a hands-on exercise.</span>${PUBLIC ? "" : '<a href="/upload">Upload a post</a>'}</footer></div>${script ? `<script>${script}</script>` : ""}</body></html>`;
}

function codeLines(lines: string[]) {
  return lines
    .map((l) => {
      const i = l.indexOf("#");
      const [code, comment] = i >= 0 ? [l.slice(0, i), l.slice(i)] : [l, ""];
      const kc = esc(code).replace(/^(\s*-?\s*)([\w.-]+):/, '$1<span class="k">$2</span>:');
      return kc + (comment ? `<span class="c">${esc(comment)}</span>` : "");
    })
    .join("\n");
}

// ---------------------------------------------------------------------------------------------
// Picture diagrams. A text section may carry "diagram": the things in the flow (nodes, drawn as
// the videos' isometric objects with an icon or product logo) and the numbered steps between
// them. The site draws it as inline SVG in two layouts, a row for wide screens and a column for
// phones, with the steps written out underneath. Format: "diagram" in site/posts/SCHEMA.md.
// Icons and logos come from site/static/diagram-icons.json (built from the renderer's assets),
// fetched once like the fonts; without it the objects are drawn plain.
const DIAGRAM_ICONS_URL =
  env.DIAGRAM_ICONS_URL ?? "https://raw.githubusercontent.com/kokonumbawan23/daily-engineering-insights/main/site/static/diagram-icons.json";
type DgGlyphs = { icons: Record<string, string>; logos: Record<string, { d: string; hex: string; title: string }> };
let dgGlyphs: Promise<DgGlyphs> | null = null;
let dgGlyphsAt = 0;
function diagramGlyphs(): Promise<DgGlyphs> {
  const empty: DgGlyphs = { icons: {}, logos: {} };
  if (!dgGlyphs || (Date.now() - dgGlyphsAt > 600_000 && dgGlyphs)) {
    dgGlyphsAt = Date.now();
    const local = CONTENT_DIR ? Bun.file(`${CONTENT_DIR}/diagram-icons.json`) : null;
    dgGlyphs = (async () => {
      try {
        if (local && (await local.exists())) return await local.json();
        const r = await fetch(DIAGRAM_ICONS_URL, { signal: AbortSignal.timeout(5000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return (await r.json()) as DgGlyphs;
      } catch (e) {
        console.error("diagram icons unavailable", String(e));
        dgGlyphsAt = Date.now() - 540_000; // try again in about a minute
        return empty;
      }
    })();
  }
  return dgGlyphs;
}

type DgNode = { id: string; label: string; icon?: string; logo?: string; kind?: string; tone?: string; items?: string[] };
type DgStep = { from: string; to?: string; text: string; tone?: string; dashed?: boolean };
type DgGroup = { label: string; nodes: string[] };
type Pt = [number, number];

const DG_TONE: Record<string, { top: string; glyph: string }> = {
  ink: { top: "#2b2f37", glyph: "#ffffff" },
  accent: { top: "#3e9f83", glyph: "#ffffff" },
  green: { top: "#3e9f83", glyph: "#ffffff" },
  amber: { top: "#e3a13f", glyph: "#ffffff" },
  red: { top: "#d4554b", glyph: "#ffffff" },
  white: { top: "#ffffff", glyph: "#16181d" },
};
const DG_STEP: Record<string, string> = { ink: "#16181d", accent: "#0f6e5c", green: "#0f6e5c", amber: "#a86400", red: "#b3261e" };

function dgShade(hex: string, k: number): string {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v * k));
  return "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
}
const dgF = (n: number) => Math.round(n * 10) / 10;
const dgPts = (ps: Pt[]) => ps.map((p) => `${dgF(p[0])},${dgF(p[1])}`).join(" ");

// Rough text width for Inter at a weight of 600, enough to wrap short labels.
const dgWidth = (t: string, size: number) => [...t].reduce((w, ch) => w + (/[il.,:;'|!]/.test(ch) ? 0.3 : /[mwMW@]/.test(ch) ? 0.85 : /[A-Z0-9]/.test(ch) ? 0.66 : ch === " " ? 0.28 : 0.56), 0) * size;
function dgWrap(t: string, max: number, size: number, lines = 2): string[] {
  const out: string[] = [];
  let cur = "";
  for (const w of String(t).split(/\s+/)) {
    const next = cur ? cur + " " + w : w;
    if (dgWidth(next, size) <= max || !cur) cur = next;
    else {
      out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  if (out.length > lines) {
    const kept = out.slice(0, lines);
    kept[lines - 1] = kept[lines - 1].replace(/\s*\S*$/, "") + "…";
    return kept;
  }
  return out;
}

// One isometric object. (cx, cy) is the centre of its top face; s is the footprint width.
function dgObject(n: DgNode, cx: number, cy: number, s: number, g: DgGlyphs): string {
  const logo = n.logo ? g.logos[n.logo] : undefined;
  const icon = n.icon ? g.icons[n.icon] : undefined;
  const tone = n.tone ?? (logo && !icon ? "brand" : n.kind === "db" ? "white" : "ink");
  const top = tone === "brand" ? logo?.hex ?? "#2b2f37" : (DG_TONE[tone] ?? DG_TONE.ink).top;
  const glyphColor = tone === "brand" ? "#ffffff" : tone === "white" ? logo?.hex ?? "#16181d" : (DG_TONE[tone] ?? DG_TONE.ink).glyph;
  const w = s, h = s / 2;
  const kind = n.kind ?? "box";
  const glyph = (gx: number, gy: number, gw: number, scale = 0.74) => {
    // Maps a 24x24 icon square onto an isometric face centred at (gx, gy).
    const a = gw / 2 / 24, b = gw / 4 / 24;
    const m = `matrix(${dgF(a * 1000) / 1000} ${-dgF(b * 1000) / 1000} ${dgF(a * 1000) / 1000} ${dgF(b * 1000) / 1000} ${dgF(gx - gw / 2)} ${dgF(gy)})`;
    const inner = `translate(12 12) scale(${scale}) translate(-12 -12)`;
    if (icon) return `<g transform="${m}"><g transform="${inner}" fill="none" stroke="${glyphColor}" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">${icon}</g></g>`;
    if (logo) return `<g transform="${m}"><g transform="${inner}"><path d="${logo.d}" fill="${glyphColor}"/></g></g>`;
    return "";
  };
  const shadow = (dy: number, rx = w * 0.56) => `<ellipse cx="${dgF(cx)}" cy="${dgF(cy + dy)}" rx="${dgF(rx)}" ry="${dgF(rx / 2.2)}" fill="#16181d" opacity=".07"/>`;
  const box = (x: number, y: number, bw: number, d: number, color: string) => {
    const bh = bw / 2;
    return `<polygon points="${dgPts([[x - bw / 2, y], [x, y + bh / 2], [x, y + bh / 2 + d], [x - bw / 2, y + d]])}" fill="${dgShade(color === "#ffffff" ? "#eceae4" : color, 0.84)}"/>` +
      `<polygon points="${dgPts([[x, y + bh / 2], [x + bw / 2, y], [x + bw / 2, y + d], [x, y + bh / 2 + d]])}" fill="${dgShade(color === "#ffffff" ? "#eceae4" : color, 0.7)}"/>` +
      `<polygon points="${dgPts([[x, y - bh / 2], [x + bw / 2, y], [x, y + bh / 2], [x - bw / 2, y]])}" fill="${color}" stroke="${color === "#ffffff" ? "#d9d4c8" : "none"}" stroke-width="1"/>`;
  };
  if (kind === "db") {
    const rx = w * 0.42, ry = rx / 2, d = s * 0.5;
    const side = dgShade(top === "#ffffff" ? "#eceae4" : top, 0.78);
    const band = (y: number) => `<path d="M${dgF(cx - rx)} ${dgF(y)} A${dgF(rx)} ${dgF(ry)} 0 0 0 ${dgF(cx + rx)} ${dgF(y)}" fill="none" stroke="${top === "#ffffff" ? "#c9c3b6" : dgShade(top, 0.6)}" stroke-width="1.4"/>`;
    return `${shadow(d + ry * 0.4, rx * 1.05)}<path d="M${dgF(cx - rx)} ${dgF(cy)} V${dgF(cy + d)} A${dgF(rx)} ${dgF(ry)} 0 0 0 ${dgF(cx + rx)} ${dgF(cy + d)} V${dgF(cy)} Z" fill="${side}"/>${band(cy + d / 3)}${band(cy + (2 * d) / 3)}` +
      `<ellipse cx="${dgF(cx)}" cy="${dgF(cy)}" rx="${dgF(rx)}" ry="${dgF(ry)}" fill="${top}" stroke="${top === "#ffffff" ? "#d9d4c8" : "none"}"/>${glyph(cx, cy, rx * 2, 0.7)}`;
  }
  if (kind === "queue") {
    // A low slab with messages lined up on it, newest in the accent colour.
    const d = s * 0.16, slab = box(cx, cy + s * 0.18, w * 1.05, d, top);
    const step = w * 0.17, cube = w * 0.24;
    let msgs = "";
    for (let i = 0; i < 3; i++) {
      const mx = cx - step * (1 - i) * 1.0 + 0, my = cy + s * 0.18 - (1 - i) * step * 0.5 - cube * 0.18;
      msgs += box(mx, my - cube * 0.2, cube, cube * 0.42, i === 2 ? "#3e9f83" : "#ffffff");
    }
    const badge = logo
      ? `<circle cx="${dgF(cx - w * 0.44)}" cy="${dgF(cy - s * 0.12)}" r="${dgF(s * 0.17)}" fill="#ffffff" stroke="#d9d4c8"/><g transform="translate(${dgF(cx - w * 0.44 - s * 0.11)} ${dgF(cy - s * 0.12 - s * 0.11)}) scale(${dgF((s * 0.22) / 24 * 100) / 100})"><path d="${logo.d}" fill="${logo.hex}"/></g>`
      : "";
    return `${shadow(s * 0.42, w * 0.66)}${slab}${msgs}${badge}`;
  }
  if (kind === "phone") {
    const pw = w * 0.7, d = s * 0.1;
    return `${shadow(s * 0.32, w * 0.5)}${box(cx, cy + s * 0.12, pw, d, top)}${glyph(cx, cy + s * 0.12, pw, 0.5)}`;
  }
  // box: a block with the icon or logo on its top face, like the videos' servers and pods
  const d = s * 0.38;
  return `${shadow(d + h * 0.12)}${box(cx, cy, w, d, top)}${glyph(cx, cy, w)}`;
}

// An arrowhead whose tip is at "tip", pointing away from "from".
function dgHead(tip: Pt, from: Pt, color: string): string {
  const dx = tip[0] - from[0], dy = tip[1] - from[1], len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len, L = 10, W2 = 5.5;
  const bx = tip[0] - ux * L, by = tip[1] - uy * L;
  return `<polygon points="${dgPts([tip, [bx - uy * W2, by + ux * W2], [bx + uy * W2, by - ux * W2]])}" fill="${color}"/>`;
}

function dgBadge(x: number, y: number, n: number, color: string, extra = ""): string {
  return `<g class="dg-badge"${extra}><circle cx="${dgF(x)}" cy="${dgF(y)}" r="11" fill="${color}" stroke="#f6f3ec" stroke-width="2.5"/><text x="${dgF(x)}" y="${dgF(y + 4.3)}" text-anchor="middle" font-size="12.5" font-weight="700" fill="#fff">${n}</text></g>`;
}

// Moving dots, one per step in turn, so the order reads at a glance. Hidden with reduced motion.
function dgMotion(pathD: string, k: number, total: number, color: string): string {
  const slot = 1.4, T = total * slot + 1.2;
  const a = (k * slot) / T, b = (k * slot + slot * 0.85) / T;
  const kt = `0;${dgF(a * 1000) / 1000};${dgF(b * 1000) / 1000};1`;
  return `<circle class="dg-dot" r="5" fill="${color}" opacity="0"><animateMotion dur="${dgF(T)}s" repeatCount="indefinite" path="${pathD}" keyPoints="0;0;1;1" keyTimes="${kt}" calcMode="linear"/><animate attributeName="opacity" dur="${dgF(T)}s" repeatCount="indefinite" values="0;0;1;1;0;0" keyTimes="0;${dgF(a * 1000) / 1000};${dgF(Math.min(a + 0.01, b) * 1000) / 1000};${dgF(Math.max(b - 0.01, a) * 1000) / 1000};${dgF(b * 1000) / 1000};1"/></circle>`;
}

function dgLayout(d: { nodes: DgNode[]; steps: DgStep[]; groups?: DgGroup[] }, g: DgGlyphs, wide: boolean): string {
  const nodes = d.nodes, steps = d.steps, n = nodes.length;
  const idx = new Map(nodes.map((x, i) => [x.id, i]));
  const S = wide ? 62 : 58; // object footprint
  const W = wide ? Math.max(540, Math.min(760, n * 140)) : 340;
  const pos: Pt[] = [];
  const parts: string[] = [];
  const labels: string[] = [];
  const rows: { top: number; bottom: number }[] = [];
  let H = 0;
  const arcTop = steps.some((s) => s.to && Math.abs((idx.get(s.to) ?? 0) - (idx.get(s.from) ?? 0)) > 1);
  if (wide) {
    const cw = (W - 24) / n;
    const oy = 50 + (arcTop ? 30 : 0) + ((d.groups ?? []).length ? 14 : 0);
    let maxBottom = 0;
    nodes.forEach((nd, i) => {
      const cx = 12 + cw * (i + 0.5);
      pos.push([cx, oy]);
      let y = oy + S * 0.62 + 22;
      for (const line of dgWrap(nd.label, cw - 8, 15.5)) {
        labels.push(`<text x="${dgF(cx)}" y="${dgF(y)}" text-anchor="middle" font-size="15.5" font-weight="700" fill="#16181d">${esc(line)}</text>`);
        y += 19;
      }
      for (const it of nd.items ?? []) {
        const tw = Math.min(cw - 14, dgWidth(it, 12.5) + 22);
        labels.push(`<rect x="${dgF(cx - tw / 2)}" y="${dgF(y - 8)}" width="${dgF(tw)}" height="21" rx="6" fill="#ffffff" stroke="#ded9ce"/><text x="${dgF(cx)}" y="${dgF(y + 6.5)}" text-anchor="middle" font-size="12.5" font-weight="600" fill="#555a64">${esc(dgWrap(it, tw - 12, 12.5, 1)[0])}</text>`);
        y += 25;
      }
      rows.push({ top: oy - S * 0.5, bottom: y - 6 });
      maxBottom = Math.max(maxBottom, y);
    });
    H = maxBottom + 10;
  } else {
    const ox = 74;
    let y = (d.groups ?? []).some((gr) => gr.nodes.includes(nodes[0]?.id)) ? 34 : 22;
    nodes.forEach((nd, i) => {
      const lines = dgWrap(nd.label, W - 152, 15);
      const items = nd.items ?? [];
      const textH = lines.length * 19 + items.length * 25;
      const objH = S * 0.95;
      const rowH = Math.max(objH, textH + 4);
      const cy = y + S * 0.32 + Math.max(0, (rowH - objH) / 2) * 0.4;
      pos.push([ox, cy]);
      let ty = y + Math.max(0, (rowH - textH) / 2) + 14;
      for (const line of lines) {
        labels.push(`<text x="140" y="${dgF(ty)}" font-size="15" font-weight="700" fill="#16181d">${esc(line)}</text>`);
        ty += 19;
      }
      ty += 2;
      for (const it of items) {
        const tw = Math.min(W - 152, dgWidth(it, 12) + 22);
        labels.push(`<rect x="140" y="${dgF(ty - 13)}" width="${dgF(tw)}" height="21" rx="6" fill="#ffffff" stroke="#ded9ce"/><text x="151" y="${dgF(ty + 1.5)}" font-size="12" font-weight="600" fill="#555a64">${esc(dgWrap(it, tw - 12, 12, 1)[0])}</text>`);
        ty += 25;
      }
      rows.push({ top: y - 6, bottom: y + rowH + 4 });
      y += rowH + 56;
    });
    H = y - 40;
  }

  // Groups: a dashed frame behind the nodes they name, e.g. "one database transaction".
  for (const gr of d.groups ?? []) {
    const ids = gr.nodes.map((id) => idx.get(id)).filter((v): v is number => v !== undefined).sort((a, b) => a - b);
    if (!ids.length) continue;
    const lo = ids[0], hi = ids[ids.length - 1];
    let x0: number, x1: number, y0: number, y1: number;
    if (wide) {
      const cw = (W - 24) / n;
      x0 = 12 + cw * lo + 4; x1 = 12 + cw * (hi + 1) - 4;
      y0 = Math.min(...ids.map((i) => rows[i].top)) - 18; y1 = Math.max(...ids.map((i) => rows[i].bottom)) + 8;
    } else {
      x0 = 6; x1 = W - 6;
      y0 = rows[lo].top - 10; y1 = rows[hi].bottom + 2;
    }
    const lw = dgWidth(gr.label, 11.5) + 18;
    parts.push(`<rect x="${dgF(x0)}" y="${dgF(y0)}" width="${dgF(x1 - x0)}" height="${dgF(y1 - y0)}" rx="14" fill="#0f6e5c" fill-opacity=".05" stroke="#0f6e5c" stroke-opacity=".55" stroke-dasharray="5 5" stroke-width="1.5"/>` +
      `<rect x="${dgF(x0 + 12)}" y="${dgF(y0 - 10)}" width="${dgF(lw)}" height="20" rx="10" fill="#dcefe9"/><text x="${dgF(x0 + 12 + lw / 2)}" y="${dgF(y0 + 4)}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#0f6e5c">${esc(gr.label)}</text>`);
  }

  // Steps. Steps between the same two neighbours sit side by side; longer hops arc around.
  const pairCount = new Map<string, number>(), pairSeen = new Map<string, number>();
  const keyOf = (s: DgStep) => {
    const a = idx.get(s.from), b = s.to ? idx.get(s.to) : undefined;
    return b === undefined || a === undefined ? "" : `${Math.min(a, b)}-${Math.max(a, b)}`;
  };
  for (const s of steps) {
    const k = keyOf(s);
    if (k) pairCount.set(k, (pairCount.get(k) ?? 0) + 1);
  }
  const selfSeen = new Map<number, number>();
  const edges: string[] = [], badges: string[] = [], dots: string[] = [];
  const half = S / 2;
  steps.forEach((s, k) => {
    const color = DG_STEP[s.tone ?? "ink"] ?? DG_STEP.ink;
    const a = idx.get(s.from);
    if (a === undefined) return;
    const b = s.to ? idx.get(s.to) : undefined;
    if (b === undefined || b === a) {
      // happens inside one node: a badge on its shoulder
      const seen = selfSeen.get(a) ?? 0;
      selfSeen.set(a, seen + 1);
      const [x, y] = pos[a];
      const bx = wide ? x + half + 4 : x + half + 16, by = wide ? y - S * 0.42 + seen * 25 : y + S * 0.12 + seen * 25;
      badges.push(dgBadge(bx, by, k + 1, color, ` style="--d:${k}"`));
      const pulse = `M${dgF(bx)} ${dgF(by)} l0.01 0`;
      dots.push(dgMotion(pulse, k, steps.length, color).replace('r="5"', 'r="15"').replace("<circle ", '<circle fill-opacity=".25" '));
      return;
    }
    const key = keyOf(s), cnt = pairCount.get(key) ?? 1, seen = pairSeen.get(key) ?? 0;
    pairSeen.set(key, seen + 1);
    const off = (seen - (cnt - 1) / 2) * (wide ? 24 : 22);
    const [ax, ay] = pos[a], [bx2, by2] = pos[b];
    let dPath: string, mid: Pt, tip: Pt, from: Pt;
    if (Math.abs(b - a) === 1) {
      if (wide) {
        const dir = Math.sign(bx2 - ax), y = ay + S * 0.14 + off;
        const x0 = ax + dir * (half + 8), x1 = bx2 - dir * (half + 10);
        dPath = `M${dgF(x0)} ${dgF(y)} L${dgF(x1 - dir * 8)} ${dgF(y)}`;
        mid = [(x0 + x1) / 2, y];
        tip = [x1, y];
        from = [x0, y];
      } else {
        const dir = Math.sign(by2 - ay), x = ax + off;
        const y0 = ay + dir * (dir > 0 ? S * 0.74 : S * 0.32), y1 = by2 - dir * (dir > 0 ? S * 0.4 : S * 0.84);
        dPath = `M${dgF(x)} ${dgF(y0)} L${dgF(x)} ${dgF(y1 - dir * 8)}`;
        mid = [x, (y0 + y1) / 2];
        tip = [x, y1];
        from = [x, y0];
      }
    } else if (wide) {
      const lift = 30 + 6 * Math.abs(b - a) + seen * 12;
      const y0 = ay - S * 0.36, y1 = by2 - S * 0.36, top = Math.min(y0, y1) - lift;
      dPath = `M${dgF(ax)} ${dgF(y0)} C${dgF(ax)} ${dgF(top)} ${dgF(bx2)} ${dgF(top)} ${dgF(bx2)} ${dgF(y1 - 14)}`;
      mid = [(ax + bx2) / 2, top + lift * 0.25];
      tip = [bx2, y1 - 6];
      from = [bx2, y1 - 20];
    } else {
      const side = 22 - seen * 8;
      const x0 = ax - half - 2, x1 = bx2 - half - 2;
      dPath = `M${dgF(x0)} ${dgF(ay)} C${dgF(side)} ${dgF(ay)} ${dgF(side)} ${dgF(by2)} ${dgF(x1 - 14)} ${dgF(by2)}`;
      mid = [side + 9, (ay + by2) / 2];
      tip = [x1 - 4, by2];
      from = [x1 - 20, by2];
    }
    edges.push(`<path d="${dPath}" fill="none" stroke="${color}" stroke-width="2.2"${s.dashed ? ' stroke-dasharray="6 5"' : ""} />${dgHead(tip, from, color)}`);
    badges.push(dgBadge(mid[0], mid[1], k + 1, color));
    dots.push(dgMotion(dPath, k, steps.length, color));
  });

  const objects = nodes.map((nd, i) => dgObject(nd, pos[i][0], pos[i][1], S, g)).join("");
  return `<svg class="dg-svg ${wide ? "dg-wide" : "dg-tall"}" viewBox="0 0 ${W} ${dgF(H)}" role="img" aria-hidden="true" focusable="false" font-family="Inter,system-ui,sans-serif">${parts.join("")}${edges.join("")}${objects}${labels.join("")}${dots.join("")}${badges.join("")}</svg>`;
}

// The whole figure: both layouts (CSS shows one) and the steps as a numbered list.
function diagramHtml(d: any, g: DgGlyphs): string {
  if (!d || !Array.isArray(d.nodes) || !Array.isArray(d.steps) || !d.nodes.length) return "";
  const nodes: DgNode[] = d.nodes.slice(0, 6).filter((x: any) => x && x.id && x.label);
  const ids = new Set(nodes.map((x) => x.id));
  const steps: DgStep[] = d.steps.filter((s: any) => s && s.text && ids.has(s.from) && (!s.to || ids.has(s.to))).slice(0, 9);
  const dd = { nodes, steps, groups: (d.groups ?? []).filter((x: any) => x && x.label && Array.isArray(x.nodes)) };
  const name = (id?: string) => nodes.find((x) => x.id === id)?.label ?? "";
  const summary = `Diagram: ${nodes.map((x) => x.label).join(", ")}.`;
  const list = steps
    .map((s, i) => {
      const tone = DG_STEP[s.tone ?? "ink"] ? s.tone ?? "ink" : "ink";
      const who = s.to && s.to !== s.from ? `${esc(name(s.from))} → ${esc(name(s.to))}` : esc(name(s.from));
      return `<li><span class="n t-${esc(tone)}" aria-hidden="true">${i + 1}</span><span><b>${esc(s.text)}</b><small>${who}</small></span></li>`;
    })
    .join("");
  return `<figure class="dg"><div class="dg-pic" role="img" aria-label="${esc(summary)}">${dgLayout(dd, g, true)}${dgLayout(dd, g, false)}</div>${
    d.caption ? `<figcaption>${esc(d.caption)}</figcaption>` : ""
  }<ol class="dg-steps" style="--rows:${Math.ceil(steps.length / 2)}">${list}</ol></figure>`;
}
// ---------------------------------------------------------------------------------------------

// Each section is one step of the post, like a slide of the video: "2/8" over its heading.
function section(s: any, i: number, total: number, slug: string, glyphs?: DgGlyphs): string {
  const head = (h: string) => `<span class="step">${i + 1}/${total}</span><h2>${esc(h)}</h2>`;
  const open = `<section class="sec" id="s${i + 1}" data-title="${esc(s.heading)}">`;
  switch (s.kind) {
    case "text":
      return `${open}${head(s.heading)}${(s.paragraphs ?? []).map((p: string) => `<p>${esc(p)}</p>`).join("")}
${s.diagram && glyphs ? diagramHtml(s.diagram, glyphs) : s.flow ? `<div class="flow">${s.flow.map((f: any) => `<span class="t-${esc(f.tone)}">${esc(f.label)}</span>`).join('<i aria-hidden="true">→</i>')}</div>` : ""}
${s.equation ? `<div class="eq">${s.equation.map((t: string) => `<span class="${/^[+≤=<>-]$/.test(t) ? "op" : ""}">${esc(t)}</span>`).join("")}</div>` : ""}</section>`;
    case "analogy":
      return `${open}${head(s.heading)}<p>${esc(s.story)}</p><table class="map"><tbody>${(s.mapping ?? [])
        .map((m: string[]) => `<tr><td>${esc(m[0])}</td><td aria-hidden="true">→</td><td>${esc(m[1])}</td></tr>`)
        .join("")}</tbody></table></section>`;
    case "uses":
      return `${open}${head(s.heading)}<ul class="uses">${(s.items ?? []).map((i: string) => `<li>${esc(i)}</li>`).join("")}</ul>${
        s.skip ? `<div class="callout warn"><div><b>Skip it when:</b> ${esc(s.skip)}</div></div>` : ""
      }</section>`;
    case "code":
      return `${open}${head(s.heading)}<div class="code">
<div class="panel bad"><div class="h">✗ ${esc(s.mistake?.title)}</div><pre tabindex="0">${codeLines(s.mistake?.lines ?? [])}</pre></div>
<div class="panel good"><div class="h">✓ ${esc(s.better?.title)}</div><pre tabindex="0">${codeLines(s.better?.lines ?? [])}</pre></div></div>
${s.note ? `<p class="note">${esc(s.note)}</p>` : ""}</section>`;
    case "checklist": {
      const items = s.items ?? [];
      return `${open}${head(s.heading)}<ul class="check" data-key="${esc(slug)}:${i}">${items
        .map((t: string, j: number) => `<li><label><input type="checkbox" data-i="${j}"><span>${esc(t)}</span></label></li>`)
        .join("")}</ul><p class="checkcount" aria-live="polite">Tick what you can already do. Your ticks stay in this browser.</p></section>`;
    }
    case "interview":
      return `${open}${head(s.heading)}<div class="q">${esc(s.question)}</div><details><summary>Show a model answer</summary><p>${esc(s.answer)}</p></details></section>`;
    default:
      return "";
  }
}

// Post page script: section progress in the rail, and checklist ticks kept in localStorage.
const POST_JS = `(()=>{const secs=[...document.querySelectorAll('.sec')],segs=[...document.querySelectorAll('.segs a')],now=document.querySelector('.rail .now'),rail=document.querySelector('.rail');
if(secs.length&&segs.length){const upd=()=>{let k=0;const y=(rail?rail.offsetHeight:0)+40;secs.forEach((s,i)=>{if(s.getBoundingClientRect().top<=y)k=i});segs.forEach((a,i)=>{a.classList.toggle('done',i<k);a.classList.toggle('now',i===k)});if(now)now.textContent=(k+1)+'/'+secs.length+' · '+(secs[k].dataset.title||'');if(rail)rail.classList.toggle('stuck',rail.getBoundingClientRect().top<=0&&scrollY>10)};addEventListener('scroll',upd,{passive:true});addEventListener('resize',upd);upd()}
document.querySelectorAll('ul.check').forEach(ul=>{const key='ck:'+ul.dataset.key,box=[...ul.querySelectorAll('input')],out=ul.nextElementSibling;let v=[];try{v=JSON.parse(localStorage.getItem(key)||'[]')}catch(e){}
const show=()=>{const n=box.filter(b=>b.checked).length;if(out)out.textContent=n?(n===box.length?'All '+n+' done. Nice.':n+' of '+box.length+' done.'):'Tick what you can already do. Your ticks stay in this browser.'};
box.forEach((b,i)=>{b.checked=v.includes(i);b.addEventListener('change',()=>{const s=box.map((x,j)=>x.checked?j:-1).filter(j=>j>=0);try{localStorage.setItem(key,JSON.stringify(s))}catch(e){}show()})});show()})})();`;

function titleHtml(title: string, hl?: string) {
  const t = esc(title);
  if (!hl) return t;
  const h = esc(hl);
  const i = t.indexOf(h);
  return i < 0 ? t : t.slice(0, i) + `<em>${h}</em>` + t.slice(i + h.length);
}

async function postPage(slug: string) {
  if (!/^[a-z0-9-]{3,120}$/.test(slug)) return null;
  const p = await readJson(`posts/${slug}.json`);
  if (!p) return null;
  const videoKey = p.video ?? `media/${slug}.mp4`;
  const posterKey = p.poster ?? `media/${slug}.jpg`;
  const hasVideo = CONTENT_DIR ? await Bun.file(`${CONTENT_DIR}/${videoKey}`).exists() : await s3!.file(videoKey).exists().catch(() => false);
  const video = hasVideo
    ? `<video controls playsinline preload="metadata" poster="${esc(mediaUrl(posterKey))}" src="${esc(mediaUrl(videoKey))}" aria-label="Video: ${esc(p.title)}"></video><p class="cap">The short video version of this post.</p>`
    : posterKey in SEED_MEDIA
      ? `<img class="vposter" alt="" src="/seed/${esc(posterKey)}"><p class="cap">The video for this post isn't uploaded yet.</p>`
      : `<div class="novideo">The video for this post isn't uploaded yet.</div>`;
  const proj = await exerciseFor(p);
  const glyphs = (p.sections ?? []).some((x: any) => x?.diagram) ? await diagramGlyphs() : undefined;
  const ex = p.exercise ?? (proj ? { title: proj.b.title, minutes: proj.b.minutes, steps: [] } : null);
  const { me, related, prev, next } = await relatedTo(slug);
  const ti = me?.themeInfo ?? themeOf(p);
  const sections = (p.sections ?? []).filter((x: any) => x && SECTION_KINDS.has(x.kind));
  const total = sections.length + (ex ? 1 : 0);
  const titles = sections.map((x: any) => String(x.heading ?? "")).concat(ex ? ["Try it today"] : []);
  const rail = total
    ? `<div class="rail ${ti.tone}"><div class="top"><span>${esc(p.weekday)} · ${esc(ti.label)}</span><span class="now" aria-hidden="true">1/${total} · ${esc(titles[0])}</span></div>
<nav class="segs" aria-label="Sections of this post">${titles.map((t: string, i: number) => `<a href="#s${i + 1}" aria-label="${i + 1}. ${esc(t)}" title="${esc(t)}"${i === 0 ? ' class="now"' : ""}></a>`).join("")}</nav></div>`
    : "";
  const chips = `<div class="chips post">${themeChip(ti)}${(me?.tags ?? []).map((t) => tagChip(t)).join("")}</div>`;
  const more = related.length || prev || next
    ? `<section class="more-posts"><div class="toolbar"><h2>Keep reading</h2></div>${related.length ? `<div class="list">${related.map((r) => postItem(r, "", 3)).join("")}</div>` : ""}
<nav class="pn" aria-label="Older and newer posts">${prev ? `<a href="/p/${esc(prev.slug)}"><span>← Older</span>${esc(prev.title)}</a>` : "<span></span>"}${next ? `<a class="r" href="/p/${esc(next.slug)}"><span>Newer →</span>${esc(next.title)}</a>` : ""}</nav></section>`
    : "";
  const body = `${rail}<p class="kicker ${ti.tone}"><span class="dot"></span>${esc(fmtDate(p.date))}${p.minutes ? ` · ${esc(p.minutes)} min read` : ""}</p>
<h1>${titleHtml(p.title, p.highlight)}</h1><p class="lede">${esc(p.lede)}</p>${chips}
<div class="grid"><aside class="side" aria-label="Video">${video}</aside><div class="body">${sections.map((x: any, i: number) => section(x, i, total, slug, glyphs)).join("\n")}
${ex ? `<section class="sec" id="s${total}" data-title="Try it today"><div class="try"><span class="step">${total}/${total}</span><h2>Try it today</h2><p class="min">${esc(ex.title)} · about ${esc(ex.minutes)} minutes</p>${(ex.steps ?? []).length ? `<ol>${ex.steps.map((s: string) => `<li>${esc(s)}</li>`).join("")}</ol>` : ""}${proj ? projectHtml(slug, proj) : ""}</div></section>` : ""}
</div></div>${more}`;
  return page(p.title, body, "", POST_JS);
}

// ---- Hands-on exercises ----
// A post's "Try it today" can come with a starter project: a small project whose tests fail until
// the reader applies the post's fix. The project (a "bundle", see posts/EXERCISE.md) is either in
// the post itself as exercise.project, or in the GitHub repo as exercises/<folder>/exercise.json,
// found by the post's date through exercises/index.json. The site serves it as a zip download.
const EXERCISE_REPO = env.EXERCISE_REPO ?? "kokonumbawan23/daily-engineering-insights";
const EXERCISE_BASE = (env.EXERCISE_BASE ?? `https://raw.githubusercontent.com/${EXERCISE_REPO}/main/exercises`).replace(/\/$/, "");
const EXERCISE_DIR = env.EXERCISE_DIR; // local folder instead of GitHub, for previews
const EX_PATH = /^(?!\/)(?!.*\.\.)[A-Za-z0-9._@+-]+(\/[A-Za-z0-9._@+-]+)*$/;
type Bundle = { title: string; minutes?: number; stack?: string; run: string; expect?: string; edit?: string[]; files: Record<string, string>; solution: Record<string, string> };
type Exercise = { b: Bundle; name: string; folder?: string };

function validBundle(b: any): b is Bundle {
  if (!b || typeof b !== "object" || typeof b.title !== "string" || typeof b.run !== "string") return false;
  for (const k of ["files", "solution"]) {
    const f = b[k];
    if (!f || typeof f !== "object" || Array.isArray(f)) return false;
    for (const [path, text] of Object.entries(f)) if (!EX_PATH.test(path) || typeof text !== "string") return false;
  }
  const all = { ...b.files, ...b.solution };
  return Object.keys(all).length > 0 && Object.keys(all).length <= 60 && JSON.stringify(all).length <= 400_000;
}

const exCache = new Map<string, { at: number; value: any }>();
async function exerciseJson(rel: string): Promise<any | null> {
  const hit = exCache.get(rel);
  if (hit && Date.now() - hit.at < (hit.value === null ? 120_000 : 600_000)) return hit.value;
  let value: any = null;
  try {
    if (EXERCISE_DIR) {
      const f = Bun.file(`${EXERCISE_DIR}/${rel}`);
      if (await f.exists()) value = await f.json();
    } else {
      const r = await fetch(`${EXERCISE_BASE}/${rel}`, { signal: AbortSignal.timeout(5000) });
      if (r.ok) value = await r.json();
      else if (r.status !== 404) console.error("exercise fetch", rel, r.status);
    }
  } catch (e) {
    console.error("exercise fetch failed", rel, String(e));
  }
  exCache.set(rel, { at: Date.now(), value });
  return value;
}

async function exerciseFor(p: any): Promise<Exercise | null> {
  const inline = p?.exercise?.project;
  if (inline) return validBundle(inline) ? { b: inline, name: `${p.slug}-exercise` } : null;
  const index = await exerciseJson("index.json");
  if (!Array.isArray(index)) return null;
  const e = index.find((x: any) => x && x.date === p.date && typeof x.folder === "string" && /^[a-z0-9-]{3,120}$/.test(x.folder));
  if (!e) return null;
  const b = await exerciseJson(`${e.folder}/exercise.json`);
  return validBundle(b) ? { b, name: e.folder, folder: e.folder } : null;
}

// Files in reading order: README, main code, tests, then the rest.
function fileOrder(paths: string[]): string[] {
  const rank = (f: string) => (/^readme/i.test(f) ? 0 : f.includes("/main/") ? 1 : f.includes("/test/") ? 2 : 3);
  return [...paths].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

// A plain zip (stored, not compressed): small text projects don't need more.
function makeZip(entries: [string, string][]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const DOS_TIME = 0, DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const [name, text] of entries) {
    const n = enc.encode(name), d = enc.encode(text), crc = Bun.hash.crc32(d) >>> 0;
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, DOS_TIME, true); h.setUint16(12, DOS_DATE, true); h.setUint32(14, crc, true);
    h.setUint32(18, d.length, true); h.setUint32(22, d.length, true); h.setUint16(26, n.length, true); h.setUint16(28, 0, true);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 0x031e, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true); c.setUint16(12, DOS_TIME, true); c.setUint16(14, DOS_DATE, true); c.setUint32(16, crc, true);
    c.setUint32(20, d.length, true); c.setUint32(24, d.length, true); c.setUint16(28, n.length, true);
    c.setUint32(38, ((/(^|\/)(mvnw|gradlew)$|\.sh$/.test(name) ? 0o755 : 0o644) << 16) >>> 0, true); c.setUint32(42, offset, true);
    parts.push(new Uint8Array(h.buffer), n, d);
    central.push(new Uint8Array(c.buffer), n);
    offset += 30 + n.length + d.length;
  }
  const size = central.reduce((a, x) => a + x.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((a, x) => a + x.length, 0));
  let at = 0;
  for (const x of all) { out.set(x, at); at += x.length; }
  return out;
}

async function exerciseZip(slug: string, kind: string): Promise<Response | null> {
  if (!/^[a-z0-9-]{3,120}$/.test(slug)) return null;
  const p = await readJson(`posts/${slug}.json`);
  const ex = p && (await exerciseFor(p));
  if (!ex) return null;
  const files = kind === "solved" ? { ...ex.b.files, ...ex.b.solution } : ex.b.files;
  const root = kind === "solved" ? `${ex.name}-solved` : ex.name;
  const body = makeZip(fileOrder(Object.keys(files)).map((f) => [`${root}/${f}`, files[f]]));
  return new Response(body, {
    headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${root}.zip"`, "cache-control": "private, max-age=300" },
  });
}

function filesHtml(files: Record<string, string>, open = false): string {
  return fileOrder(Object.keys(files))
    .map((f) => `<details class="f"${open ? " open" : ""}><summary>${esc(f)}</summary><pre tabindex="0">${esc(files[f])}</pre></details>`)
    .join("");
}

function projectHtml(slug: string, ex: Exercise): string {
  const b = ex.b;
  const edit = (b.edit ?? []).map((f) => `<code>${esc(f.split("/").pop())}</code>`).join(", ");
  const meta = [b.minutes ? `about ${esc(b.minutes)} minutes` : "", b.stack ? esc(b.stack) : ""].filter(Boolean).join(" · ");
  const gh = ex.folder ? ` <a href="https://github.com/${esc(EXERCISE_REPO)}/tree/main/exercises/${esc(ex.folder)}/starter">View it on GitHub</a>` : "";
  const nFiles = Object.keys(b.files).length;
  return `<div class="proj"><h3>Starter project: ${esc(b.title)}</h3>${meta ? `<p class="pmeta">${meta}</p>` : ""}
<p>Download it, run the tests, and make them pass.${b.expect ? ` <b>${esc(b.expect)}.</b>` : ""}${edit ? ` Change ${edit}, and leave the tests as they are.` : ""}</p>
<div class="run"><span>Run</span><code>${esc(b.run)}</code></div>
<div class="pbtns"><a class="btn" href="/x/${esc(slug)}/starter.zip" download>Download the starter (.zip)</a>${gh}</div>
<details><summary>Browse the ${nFiles} files</summary>${filesHtml(b.files)}</details>
<details class="sol"><summary>Show the solution</summary><p>Give it a real try first: the failing tests are the lesson. The solution changes ${Object.keys(b.solution).length === 1 ? "one file" : `${Object.keys(b.solution).length} files`}. <a href="/x/${esc(slug)}/solved.zip" download>Download the solved project</a></p>${filesHtml(b.solution, true)}</details></div>`;
}

// ---- Library: themes, tags, search, archive ----
// Everything here is derived from the post files the publisher already uploads, so the
// daily routine and publish.py need no change. A post may also carry an optional
// "tags": ["..."] list, which comes first.

type ThemeInfo = { key: string; label: string; tone: string };
// The routine picks the theme by weekday, so the weekday is the steady key even when the
// theme's wording changes from week to week.
const THEMES: Record<string, ThemeInfo> = {
  Monday: { key: "java-spring", label: "Java & Spring Boot", tone: "th1" },
  Tuesday: { key: "system-design", label: "System design", tone: "th2" },
  Wednesday: { key: "frontend", label: "Frontend", tone: "th3" },
  Thursday: { key: "databases", label: "Databases", tone: "th4" },
  Friday: { key: "cloud-devops", label: "Cloud, DevOps & observability", tone: "th5" },
  Saturday: { key: "security", label: "Security & auth", tone: "th6" },
  Sunday: { key: "craft", label: "Clean code & craft", tone: "th7" },
};
const THEME_ORDER = Object.values(THEMES).map((t) => t.key);

const slugify = (s: string) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

function themeOf(e: { weekday?: string; theme?: string }): ThemeInfo {
  const t = THEMES[String(e.weekday ?? "")];
  if (t) return t;
  const label = String(e.theme ?? "Other") || "Other";
  return { key: slugify(label) || "other", label, tone: "th0" };
}

// Topic tags found in a post's own words. A tag needs a score of 2 or more (a title or lede
// mention counts 3), so a word that appears once in passing doesn't tag the post.
const VOCAB: [string, RegExp][] = [
  ["Spring Boot", /\bspring( boot| framework)?\b|@transactional|@service\b|@restcontroller/g],
  ["Java", /\bjava\b|\bjvm\b|virtual threads?/g],
  ["Transactions", /\btransactions?\b|\btransactional\b|\brollbacks?\b|\bcommit(s|ted)?\b/g],
  ["Idempotency", /idempoten\w*/g],
  ["Retries", /\bretr(y|ies|ied|ying)\b/g],
  ["Timeouts", /\btimeouts?\b/g],
  ["Resilience", /circuit breakers?|\bbulkheads?\b|\bfallbacks?\b|\bbackoff\b/g],
  ["Webhooks", /\bwebhooks?\b|\bcallbacks?\b/g],
  ["HMAC & signatures", /\bhmac\b|\bsignatures?\b|\bsigned\b|\bsigning\b/g],
  ["State machines", /state machines?|state transitions?|\bstatuses\b/g],
  ["Messaging", /\bqueues?\b|message brokers?|\brabbitmq\b|pub\/sub|\boutbox\b|\bconsumers?\b/g],
  ["Kafka", /\bkafka\b/g],
  ["Sagas", /\bsagas?\b/g],
  ["Rate limiting", /rate.limit\w*|\bthrottl\w*/g],
  ["Caching", /\bcach(e|es|ed|ing)\b/g],
  ["Redis", /\bredis\b/g],
  ["Concurrency", /concurren\w*|race conditions?|thread pools?|\bdeadlocks?\b/g],
  ["Locking", /\block(s|ing)?\b|select .{0,20}for update|optimistic|pessimistic/g],
  ["PostgreSQL", /\bpostgres(ql)?\b/g],
  ["SQL & indexes", /\bsql\b|\bindex(es)?\b|query plans?|explain analyze|b-tree/g],
  ["Kubernetes", /\bkubernetes\b|\bk8s\b|\bkubectl\b|\bpods?\b|\bkubelet\b/g],
  ["Deployments", /rolling deploy\w*|\brollouts?\b|\bdeploy(s|ed|ing|ment|ments)?\b/g],
  ["Docker", /\bdocker\w*|container images?/g],
  ["GitHub Actions", /github actions?/g],
  ["CI/CD", /\bci\/cd\b|\bpipelines?\b|\bworkflows?\b/g],
  ["Google Cloud", /google cloud|\bgcp\b|\bgke\b|cloud run|workload identity/g],
  ["Secrets & keys", /\bsecrets?\b|service account keys?|\bkeyless\b|\bcredentials?\b|key rotation/g],
  ["Observability", /observab\w*|\bdatadog\b|\bmetrics?\b|\btracing\b|\bdashboards?\b/g],
  ["SLOs & alerting", /\bslos?\b|error budgets?|burn rates?|\balert(s|ing)?\b/g],
  ["Graceful shutdown", /graceful shutdown|\bsigterm\b|prestop/g],
  ["OAuth2 & OIDC", /\boauth\s?2?\b|openid|\boidc\b/g],
  ["JWT", /\bjwts?\b|json web tokens?/g],
  ["Keycloak", /\bkeycloak\b/g],
  ["API security", /\bowasp\b|\bcsrf\b|\bxss\b|injection|replay attacks?|\breplays?\b/g],
  ["Angular", /\bangular\b/g],
  ["RxJS", /\brxjs\b|\bobservables?\b/g],
  ["TypeScript", /\btypescript\b/g],
  ["Testing", /\btests?\b|\btesting\b|\bjunit\b|testcontainers|\bmockito\b/g],
  ["API design", /api design|rest apis?|\bendpoints?\b|http status/g],
  ["Refactoring", /refactor\w*/g],
  ["Code review", /code reviews?/g],
  ["Design patterns", /design patterns?|strategy pattern|\bstate pattern\b|builder pattern/g],
];

type Post = Entry & {
  themeInfo: ThemeInfo;
  tags: string[];
  minutes?: number;
  poster?: string;
  hay: { title: string; tags: string; theme: string; lede: string; body: string };
  bodyText: string;
  pieces: string[];
};

const SKIP_KEYS = new Set(["slug", "date", "weekday", "video", "poster", "kind", "tone", "minutes", "highlight", "tags", "project"]);
function strings(v: any, out: string[] = [], key = ""): string[] {
  if (SKIP_KEYS.has(key)) return out;
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) strings(x, out, k);
  return out;
}

const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");

function topicTags(post: any, head: string, body: string): string[] {
  const own: string[] = Array.isArray(post?.tags) ? post.tags.map((t: any) => String(t).trim()).filter(Boolean) : [];
  const scored: [string, number][] = [];
  for (const [label, re] of VOCAB) {
    const h = (head.match(re) ?? []).length;
    const b = (body.match(re) ?? []).length;
    const score = h * 3 + b;
    if (score >= 2) scored.push([label, score]);
  }
  scored.sort((a, b) => b[1] - a[1]);
  const seen = new Set(own.map(slugify));
  const out = [...own];
  for (const [label] of scored) {
    if (out.length >= 6) break;
    if (!seen.has(slugify(label))) {
      seen.add(slugify(label));
      out.push(label);
    }
  }
  return out;
}

let libCache: { at: number; value: Post[] } | null = null;
async function library(): Promise<Post[]> {
  if (libCache && Date.now() - libCache.at < 60_000) return libCache.value;
  const index: Entry[] = ((await readJson("posts/index.json")) ?? []).filter((e: any) => e && typeof e.slug === "string");
  const full = await Promise.all(index.map((e) => (/^[a-z0-9-]{3,120}$/.test(e.slug) ? readJson(`posts/${e.slug}.json`) : null)));
  const posts = index.map((e, i) => {
    const p = full[i] ?? {};
    const pieces = strings(p.sections ?? []).concat(strings(p.exercise ?? {}));
    const bodyText = pieces.join(" \n ");
    const head = fold(`${e.title ?? ""} ${e.lede ?? ""}`);
    const tags = topicTags(p, head, fold(bodyText));
    const themeInfo = themeOf(e);
    return {
      ...e,
      themeInfo,
      tags,
      minutes: typeof p.minutes === "number" ? p.minutes : undefined,
      poster: typeof p.poster === "string" && /^media\/[a-z0-9-]+\.(jpe?g|png)$/.test(p.poster) ? p.poster : undefined,
      bodyText,
      pieces,
      hay: {
        title: fold(String(e.title ?? "")),
        tags: fold(tags.join(" ")),
        theme: fold(`${themeInfo.label} ${e.theme ?? ""} ${e.weekday ?? ""}`),
        lede: fold(String(e.lede ?? "")),
        body: fold(bodyText),
      },
    } as Post;
  });
  posts.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  libCache = { at: Date.now(), value: posts };
  return posts;
}

// Accepts the short key (cloud-devops) and, for old links, the full theme text.
function resolveTheme(posts: Post[], q: string | null): ThemeInfo | null {
  if (!q) return null;
  const s = slugify(q);
  const hit = posts.find((p) => p.themeInfo.key === s || p.theme === q || slugify(p.theme) === s);
  if (hit) return hit.themeInfo;
  return Object.values(THEMES).find((t) => t.key === s) ?? null;
}

function themeCounts(posts: Post[]) {
  const m = new Map<string, { info: ThemeInfo; n: number }>();
  for (const p of posts) {
    const k = p.themeInfo.key;
    m.set(k, { info: p.themeInfo, n: (m.get(k)?.n ?? 0) + 1 });
  }
  const rank = (k: string) => (THEME_ORDER.indexOf(k) < 0 ? 99 : THEME_ORDER.indexOf(k));
  return [...m.values()].sort((a, b) => rank(a.info.key) - rank(b.info.key) || a.info.label.localeCompare(b.info.label));
}

function tagCounts(posts: Post[]) {
  const m = new Map<string, { label: string; n: number }>();
  for (const p of posts)
    for (const t of p.tags) {
      const k = slugify(t);
      if (!k) continue;
      m.set(k, { label: m.get(k)?.label ?? t, n: (m.get(k)?.n ?? 0) + 1 });
    }
  return [...m.entries()].map(([key, v]) => ({ key, ...v })).sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
}

const themeChip = (t: ThemeInfo, n?: number, on = false) =>
  `<a class="chip ${t.tone}${on ? " on" : ""}" href="/?theme=${esc(t.key)}">${esc(t.label)}${n !== undefined ? ` <span class="n">${n}</span>` : ""}</a>`;
const tagChip = (label: string, n?: number, on = false) =>
  `<a class="tag${on ? " on" : ""}" href="/tag/${esc(slugify(label))}">#${esc(label)}${n !== undefined ? ` <span class="n">${n}</span>` : ""}</a>`;

function thumb(p: Post, label = "") {
  const img = p.poster ? `<img src="${esc(mediaUrl(p.poster))}" alt="" loading="lazy" onerror="this.remove()">` : "";
  return `<a class="thumb ${p.themeInfo.tone}" href="/p/${esc(p.slug)}" tabindex="-1" aria-hidden="true">${CUBE}${img}${label ? `<span class="play">${label}</span>` : ""}</a>`;
}

function postItem(p: Post, extra = "", level = 2, titleHtml = "") {
  return `<article class="item">${thumb(p)}<div><div class="meta">${esc(fmtDate(p.date))}${p.minutes ? ` · ${esc(p.minutes)} min read` : ""}</div>
<h${level} class="t"><a href="/p/${esc(p.slug)}">${titleHtml || esc(p.title)}</a></h${level}>${extra || `<p>${esc(p.lede)}</p>`}
<div class="chips">${themeChip(p.themeInfo)}${p.tags.slice(0, 3).map((t) => tagChip(t)).join("")}</div></div></article>`;
}

function searchBox(q = "", big = false) {
  return `<form class="search${big ? " big" : ""}" method="get" action="/search" role="search"><label class="sr" for="q${big ? "b" : ""}">Search posts</label><input id="q${big ? "b" : ""}" type="search" name="q" value="${esc(q)}" placeholder="Search, e.g. idempotency, retry, JWT"${big ? " autofocus" : ""}><button type="submit">Search</button></form>`;
}

async function homePage(themeQ: string | null) {
  const all = await library();
  const theme = resolveTheme(all, themeQ);
  const list = theme ? all.filter((p) => p.themeInfo.key === theme.key) : all;
  const themes = themeCounts(all);
  const filters = `<nav class="filters" aria-label="Themes"><a href="/" class="chip${theme ? "" : " on"}"${theme ? "" : ' aria-current="page"'}>All <span class="n">${all.length}</span></a>${themes
    .map((t) => themeChip(t.info, t.n, t.info.key === theme?.key))
    .join("")}<a class="more" href="/tags">All topics</a></nav>`;
  if (theme) {
    const items = list.length ? list.map((p) => postItem(p)).join("") : `<p>No posts in this theme yet. <a href="/">Show every post</a></p>`;
    return page(`${theme.label} · ${SITE_NAME}`, `<p class="kicker ${theme.tone}"><span class="dot"></span>Theme</p><h1>${esc(theme.label)}</h1>
<p class="lede">${list.length} ${list.length === 1 ? "post" : "posts"}. <a href="/">Show every post</a></p>
<div class="toolbar">${searchBox()}</div>${filters}<div class="list">${items}</div>`, "/");
  }
  if (!all.length)
    return page(SITE_NAME, `<h1>${esc(SITE_NAME)}</h1><p class="lede">No posts yet. The first one shows up here as soon as it's uploaded.</p>`, "/");
  const [first, ...rest] = all;
  const feature = `<section class="feature ${first.themeInfo.tone}" aria-labelledby="latest">${thumb(first, "▶ Watch")}<div class="fhead">
<p class="kicker"><span class="dot"></span>Latest · ${esc(fmtDate(first.date))}</p>
<h2 id="latest"><a href="/p/${esc(first.slug)}">${esc(first.title)}</a></h2></div><p class="lede">${esc(first.lede)}</p>
<p class="go"><a class="btn" href="/p/${esc(first.slug)}">Watch and read</a></p></section>`;
  return page(SITE_NAME, `<h1 class="sr">${esc(SITE_NAME)}</h1><p class="intro">One engineering idea a day: a short video, the explanation, and an exercise to try.</p>
${feature}${rest.length ? `<div class="toolbar"><h2>Earlier posts</h2>${searchBox()}</div>${filters}<div class="list">${rest.map((p) => postItem(p, "", 3)).join("")}</div>` : ""}`, "/");
}

async function tagPage(key: string) {
  const all = await library();
  const list = all.filter((p) => p.tags.some((t) => slugify(t) === key));
  const label = list[0]?.tags.find((t) => slugify(t) === key);
  if (!label) return null;
  const related = tagCounts(list)
    .filter((t) => t.key !== key)
    .slice(0, 8);
  return page(`#${label} · ${SITE_NAME}`, `<p class="kicker">Topic</p><h1>#${esc(label)}</h1>
<p class="lede">${list.length} ${list.length === 1 ? "post" : "posts"}. <a href="/tags">All topics</a></p>
${related.length ? `<div class="tagrow"><span class="lbl">Often with</span>${related.map((t) => tagChip(t.label, t.n)).join("")}</div>` : ""}
<div class="list">${list.map((p) => postItem(p)).join("")}</div>`, "/tags");
}

async function tagsPage() {
  const all = await library();
  const themes = themeCounts(all);
  const tags = tagCounts(all);
  return page(`Themes and topics · ${SITE_NAME}`, `<h1>Themes and topics</h1>
<p class="lede">Each weekday has a theme. Topics are picked from what each post covers.</p>
<section class="panelbox"><h2>Themes</h2><div class="chips big">${themes.map((t) => themeChip(t.info, t.n)).join("") || "<p>No posts yet.</p>"}</div></section>
<section class="panelbox"><h2>Topics</h2><div class="chips big">${tags.map((t) => tagChip(t.label, t.n)).join("") || "<p>No topics yet.</p>"}</div></section>`, "/tags");
}

async function archivePage() {
  const all = await library();
  const months = new Map<string, Post[]>();
  for (const p of all) {
    const k = String(p.date).slice(0, 7);
    months.set(k, [...(months.get(k) ?? []), p]);
  }
  const monthName = (k: string) => {
    const d = new Date(`${k}-01T00:00:00Z`);
    return isNaN(d.getTime()) ? k : d.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  };
  const day = (d: string) => {
    const t = new Date(d + "T00:00:00Z");
    return isNaN(t.getTime()) ? esc(d) : esc(t.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }));
  };
  const body = [...months.entries()]
    .map(
      ([k, ps]) => `<section class="month"><h2>${esc(monthName(k))} <span class="n">${ps.length}</span></h2><ol class="arch">${ps
        .map(
          (p) =>
            `<li><span class="d">${day(p.date)}</span><span class="dot ${p.themeInfo.tone}" aria-hidden="true"></span><a href="/p/${esc(p.slug)}">${esc(p.title)}</a><span class="th">${esc(p.themeInfo.label)}</span></li>`,
        )
        .join("")}</ol></section>`,
    )
    .join("");
  const themes = themeCounts(all);
  return page(`Archive · ${SITE_NAME}`, `<h1>Every post</h1>
<p class="lede">${all.length} ${all.length === 1 ? "post" : "posts"}${all.length ? `, from ${esc(fmtDate(all[all.length - 1].date))} to ${esc(fmtDate(all[0].date))}` : ""}.</p>
<nav class="filters" aria-label="Themes">${themes.map((t) => themeChip(t.info, t.n)).join("")}</nav>${body || "<p>No posts yet.</p>"}`, "/archive");
}

const MAX_Q = 120;
function terms(q: string): string[] {
  return [...new Set(fold(q.slice(0, MAX_Q)).split(/[^a-z0-9#+./@-]+/).map((t) => stem(t.replace(/^[./-]+|[./-]+$/g, ""))).filter((t) => t.length >= 2))].slice(0, 8);
}
// A search word matches at the start of a word: "row" finds "rows", not "throw".
const wordAt = (f: string, t: string, from = 0): number => {
  let i = f.indexOf(t, from);
  while (i > 0 && /[a-z0-9]/.test(f[i - 1])) i = f.indexOf(t, i + 1);
  return i;
};
const hasWord = (f: string, t: string) => wordAt(f, t) >= 0;
// Light stemming so "retry" finds "retries" and "locks" finds "locking".
function stem(t: string): string {
  const s = t.replace(/(ies|ied|ing|es|ed|s|y)$/, "");
  return s.length >= 3 && s !== t ? s : t;
}

// The sentence-sized piece of the post that holds the most search words, cut around the first hit.
function snippet(pieces: string[], ts: string[]): string {
  let best = "", bestScore = 0;
  for (const raw of pieces) {
    const f = fold(raw);
    const score = ts.filter((t) => hasWord(f, t)).length * 100 + Math.min(raw.length, 99);
    if (ts.some((t) => hasWord(f, t)) && score > bestScore) [best, bestScore] = [raw, score];
  }
  if (!best) return "";
  const flat = best.replace(/\s+/g, " ").trim();
  const f = fold(flat);
  const at = Math.min(...ts.map((t) => wordAt(f, t)).filter((i) => i >= 0));
  let start = Math.max(0, at - 80);
  if (start > 0) start = flat.indexOf(" ", start) + 1 || start;
  let end = Math.min(flat.length, start + 220);
  if (end < flat.length) end = flat.lastIndexOf(" ", end) > at ? flat.lastIndexOf(" ", end) : end;
  return (start > 0 ? "…" : "") + highlight(flat.slice(start, end), ts) + (end < flat.length ? "…" : "");
}

function highlight(raw: string, ts: string[]): string {
  if (!ts.length) return esc(raw);
  const f = fold(raw);
  // fold keeps length for plain text; if it doesn't (rare characters), skip highlighting
  if (f.length !== raw.length) return esc(raw);
  const marks: [number, number][] = [];
  for (const t of ts) {
    let i = wordAt(f, t);
    while (i >= 0) {
      let e = i + t.length;
      while (e < f.length && /[a-z0-9]/.test(f[e])) e++; // mark the whole word
      marks.push([i, e]);
      i = wordAt(f, t, e);
    }
  }
  marks.sort((a, b) => a[0] - b[0]);
  let out = "";
  let pos = 0;
  for (const [a, b] of marks) {
    if (a < pos) continue;
    out += esc(raw.slice(pos, a)) + "<mark>" + esc(raw.slice(a, b)) + "</mark>";
    pos = b;
  }
  return out + esc(raw.slice(pos));
}

async function searchPage(q: string) {
  const all = await library();
  const ts = terms(q);
  if (!ts.length) {
    const tags = tagCounts(all).slice(0, 16);
    return page(`Search · ${SITE_NAME}`, `<h1>Search the posts</h1>${searchBox(q, true)}
${tags.length ? `<div class="tagrow"><span class="lbl">Or pick a topic</span>${tags.map((t) => tagChip(t.label, t.n)).join("")}</div>` : ""}`, "/search");
  }
  const W = { title: 6, tags: 5, theme: 3, lede: 2, body: 1 } as const;
  const hits = all
    .map((p) => {
      let score = 0;
      for (const t of ts) {
        let s = 0;
        for (const [k, w] of Object.entries(W)) if (hasWord(p.hay[k as keyof typeof W], t)) s += w;
        if (s === 0) return null; // every word has to match somewhere
        score += s;
      }
      return { p, score };
    })
    .filter((x): x is { p: Post; score: number } => !!x)
    .sort((a, b) => b.score - a.score || (a.p.date < b.p.date ? 1 : -1));
  const items = hits
    .map(({ p }) => {
      const inLede = ts.some((t) => hasWord(p.hay.lede, t));
      const extra = inLede || !ts.some((t) => hasWord(p.hay.body, t)) ? `<p>${highlight(p.lede, ts)}</p>` : `<p>${snippet(p.pieces, ts)}</p>`;
      return postItem(p, extra, 2, highlight(p.title, ts));
    })
    .join("");
  const n = hits.length;
  const none = `<p>Nothing matches every word. Try fewer words, or pick a topic.</p><div class="chips">${tagCounts(all)
    .slice(0, 12)
    .map((t) => tagChip(t.label, t.n))
    .join("")}</div>`;
  return page(`${q} · Search · ${SITE_NAME}`, `<h1>${n} ${n === 1 ? "post matches" : "posts match"} “${esc(q.slice(0, MAX_Q))}”</h1>
${searchBox(q, true)}<div class="list">${n ? items : none}</div>`, "/search");
}

// Same theme first, then shared topics; newest first among equals.
async function relatedTo(slug: string): Promise<{ prev?: Post; next?: Post; related: Post[]; me?: Post }> {
  const all = await library();
  const i = all.findIndex((p) => p.slug === slug);
  if (i < 0) return { related: [] };
  const me = all[i];
  const mine = new Set(me.tags.map(slugify));
  const related = all
    .filter((p) => p.slug !== slug)
    .map((p) => ({ p, s: (p.themeInfo.key === me.themeInfo.key ? 2 : 0) + p.tags.filter((t) => mine.has(slugify(t))).length }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || (a.p.date < b.p.date ? 1 : -1))
    .slice(0, 3)
    .map((x) => x.p);
  return { me, related, next: all[i - 1], prev: all[i + 1] };
}

function sha(s: string) {
  return createHash("sha256").update(s).digest();
}
function authorized(req: Request): boolean {
  if (PUBLIC) return true;
  if (!SITE_USER || !SITE_PASSWORD) return false; // fail closed
  const h = req.headers.get("authorization") ?? "";
  if (!h.startsWith("Basic ")) return false;
  let decoded = "";
  try {
    decoded = atob(h.slice(6));
  } catch {
    return false;
  }
  return timingSafeEqual(sha(decoded), sha(`${SITE_USER}:${SITE_PASSWORD}`));
}

const PUBLISH_TOKEN = env.PUBLISH_TOKEN ?? "";
const TYPES: Record<string, string> = { json: "application/json", mp4: "video/mp4", jpg: "image/jpeg" };
async function upload(req: Request, key: string): Promise<Response> {
  if (req.method !== "PUT" && req.method !== "GET") return new Response("Method not allowed", { status: 405 });
  const h = req.headers.get("authorization") ?? "";
  if (PUBLISH_TOKEN.length < 24 || !h.startsWith("Bearer ") || !timingSafeEqual(sha(h.slice(7)), sha(PUBLISH_TOKEN)))
    return new Response("Unauthorized", { status: 401 });
  if (req.method === "GET") {
    if (key === "kit/insight-kit.zip") {
      const f = CONTENT_DIR ? Bun.file(`${CONTENT_DIR}/${key}`) : s3!.file(key);
      try {
        if (!(await f.exists())) return new Response("No kit uploaded yet", { status: 404 });
        const bytes = await f.arrayBuffer();
        return new Response(bytes, { headers: { "content-type": "application/zip" } });
      } catch (e) {
        console.error("kit read failed", e);
        return new Response("Storage error", { status: 502 });
      }
    }
    // Publishers read the live index so they never drop older posts.
    if (key !== "posts/index.json") return new Response("Not found", { status: 404 });
    cache.delete(key);
    return Response.json((await readJson(key)) ?? []);
  }
  const m = key.match(/^(posts\/[a-z0-9-]{3,120}\.(json)|media\/[a-z0-9-]{3,120}\.(mp4|jpg))$/);
  if (!m) return new Response("Bad key", { status: 400 });
  const ext = (m[2] ?? m[3])!;
  const body = await req.arrayBuffer();
  if (body.byteLength === 0 || body.byteLength > 60 * 1024 * 1024) return new Response("Bad size", { status: 413 });
  if (ext === "json") {
    try {
      JSON.parse(new TextDecoder().decode(body));
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }
  }
  if (CONTENT_DIR) await Bun.write(`${CONTENT_DIR}/${key}`, body);
  else await s3!.write(key, body, { type: TYPES[ext] });
  cache.delete(key);
  libCache = null;
  return Response.json({ ok: true, key, bytes: body.byteLength });
}

// Upload page: a signed-in visitor (basic auth) posts the day's post JSON, video and poster.
async function store(key: string, body: ArrayBuffer | Uint8Array | string, type: string) {
  if (CONTENT_DIR) await Bun.write(`${CONTENT_DIR}/${key}`, body);
  else await s3!.write(key, body, { type });
  cache.delete(key);
  libCache = null;
}

function uploadForm(msg = "") {
  return page(
    "Upload a post",
    `<h1>Upload a post</h1>
<p class="lede">Pick the day's files together: the post (.json), the video (.mp4) and, if there is one, the poster (.jpg or .png). One upload makes the whole post and puts it at the top of the list. To replace the video kit the daily routine downloads, pick its .zip on its own.</p>
${msg}
<form class="card" method="post" action="/upload" enctype="multipart/form-data">
<p><label><b>The day's files</b><br><input type="file" name="files" accept=".json,application/json,video/mp4,.mp4,image/jpeg,.jpg,.jpeg,image/png,.png,.zip,application/zip" multiple required></label></p>
<p><button type="submit" style="font:inherit;font-weight:700;background:var(--accent);color:#fff;border:0;border-radius:10px;padding:10px 18px;cursor:pointer">Upload</button></p>
</form>`,
  );
}

async function handleUploadForm(req: Request, url: URL): Promise<Response> {
  if (req.method === "GET") return html(uploadForm());
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const origin = req.headers.get("origin") ?? req.headers.get("referer") ?? "";
  try {
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? url.host;
    if (new URL(origin).host !== host) return new Response("Bad origin", { status: 403 });
  } catch {
    return new Response("Bad origin", { status: 403 });
  }
  const fail = (m: string) => html(uploadForm(`<div class="skip">${esc(m)}</div>`), 400);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fail("The upload didn't arrive whole. Try again.");
  }
  const files = form.getAll("files").filter((f): f is File => f instanceof Blob && f.size > 0) as File[];
  const pick = (re: RegExp, type: string) => files.find((f) => re.test((f as any).name ?? "") || f.type === type);
  const kitFile = pick(/\.zip$/i, "application/zip");
  if (kitFile && files.length === 1) {
    if (kitFile.size > 60 * 1024 * 1024) return fail("The kit is over 60 MB.");
    await store("kit/insight-kit.zip", await kitFile.arrayBuffer(), "application/zip");
    return html(page("Uploaded", `<h1>Kit uploaded</h1><p class="lede">The daily routine will use this kit from its next run.</p><p><a href="/">All posts</a></p>`));
  }
  const postFile = pick(/\.json$/i, "application/json"), videoFile = pick(/\.mp4$/i, "video/mp4");
  const posterFile = pick(/\.jpe?g$/i, "image/jpeg") ?? pick(/\.png$/i, "image/png");
  if (!(postFile instanceof Blob) || !(videoFile instanceof Blob) || videoFile.size === 0) return fail("Pick at least the post (.json) and the video (.mp4).");
  if (videoFile.size > 60 * 1024 * 1024) return fail("The video is over 60 MB.");
  let post: any;
  try {
    post = JSON.parse(await postFile.text());
  } catch {
    return fail("The post file isn't valid JSON.");
  }
  for (const f of ["slug", "date", "weekday", "theme", "title", "lede", "sections"]) if (!(f in post)) return fail(`The post file is missing "${f}".`);
  const slug = String(post.slug);
  if (!/^[a-z0-9-]{3,120}$/.test(slug)) return fail("The post's slug can only use a-z, 0-9 and dashes.");
  await store(`media/${slug}.mp4`, await videoFile.arrayBuffer(), "video/mp4");
  post.video = `media/${slug}.mp4`;
  if (posterFile instanceof Blob && posterFile.size > 0 && posterFile.size < 8 * 1024 * 1024) {
    const png = /\.png$/i.test((posterFile as any).name ?? "") || posterFile.type === "image/png";
    await store(`media/${slug}.${png ? "png" : "jpg"}`, await posterFile.arrayBuffer(), png ? "image/png" : "image/jpeg");
    post.poster = `media/${slug}.${png ? "png" : "jpg"}`;
  } else delete post.poster;
  await store(`posts/${slug}.json`, JSON.stringify(post), "application/json");
  cache.delete("posts/index.json");
  const index: Entry[] = (await readJson("posts/index.json")) ?? [];
  const entry: Entry = { slug, date: post.date, weekday: post.weekday, theme: post.theme, title: post.title, lede: post.lede };
  const next = [entry, ...index.filter((e) => e.slug !== slug)].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  await store("posts/index.json", JSON.stringify(next), "application/json");
  return html(page("Uploaded", `<h1>Uploaded</h1><p class="lede">${esc(post.title)} is now on the site.</p><p><a href="/p/${esc(slug)}">Open the post</a> · <a href="/upload">Upload another</a></p>`));
}

const html = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "private, no-store",
      ...(PUBLIC ? {} : { "x-robots-tag": "noindex, nofollow" }),
    },
  });

Bun.serve({
  port: Number(env.PORT ?? 3000),
  async fetch(req) {
    await cssReady;
    const url = new URL(req.url);
    if (url.pathname === "/healthz") return new Response("ok");
    const fm = url.pathname.match(/^\/fonts\/([a-z0-9-]+)\.woff2$/);
    if (fm && FONT_FILES[fm[1]]) {
      const b = await font(fm[1]);
      return b ? new Response(b, { headers: { "content-type": "font/woff2", "cache-control": "public, max-age=604800" } }) : new Response("Not found", { status: 404 });
    }
    if (url.pathname === "/robots.txt") return new Response(PUBLIC ? "User-agent: *\nAllow: /\n" : "User-agent: *\nDisallow: /\n");
    // Publishing: PUT /admin/upload/<key> with "Authorization: Bearer <PUBLISH_TOKEN>".
    // Only posts/*.json and media/*.mp4|jpg keys are accepted.
    if (url.pathname.startsWith("/admin/upload/")) return upload(req, url.pathname.slice("/admin/upload/".length));
    if (!authorized(req))
      return new Response("Private draft", { status: 401, headers: { "www-authenticate": 'Basic realm="insight-draft", charset="UTF-8"' } });
    if (url.pathname === "/upload") return handleUploadForm(req, url);
    if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    if (CONTENT_DIR && url.pathname.startsWith("/local/media/")) {
      const name = url.pathname.slice("/local/media/".length);
      if (!/^[a-z0-9-]+\.(mp4|jpe?g|png)$/.test(name)) return new Response("Not found", { status: 404 });
      const f = Bun.file(`${CONTENT_DIR}/media/${name}`);
      return (await f.exists()) ? new Response(f) : new Response("Not found", { status: 404 });
    }
    if (url.pathname.startsWith("/seed/")) {
      const b = SEED_MEDIA[url.pathname.slice(6)];
      return b ? new Response(Buffer.from(b, "base64"), { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=3600" } }) : new Response("Not found", { status: 404 });
    }
    if (url.pathname === "/") return html(await homePage(url.searchParams.get("theme")));
    if (url.pathname === "/archive" || url.pathname === "/archive/") return html(await archivePage());
    if (url.pathname === "/tags" || url.pathname === "/tags/") return html(await tagsPage());
    if (url.pathname === "/search") return html(await searchPage(url.searchParams.get("q") ?? ""));
    const tm = url.pathname.match(/^\/tag\/([a-z0-9-]{1,60})\/?$/);
    if (tm) {
      const out = await tagPage(tm[1]);
      if (out) return html(out);
    }
    const xm = url.pathname.match(/^\/x\/([^/]+)\/(starter|solved)\.zip$/);
    if (xm) return (await exerciseZip(xm[1], xm[2])) ?? new Response("Not found", { status: 404 });
    const m = url.pathname.match(/^\/p\/([^/]+)\/?$/);
    if (m) {
      const out = await postPage(m[1]);
      if (out) return html(out);
    }
    return html(page("Not found", "<h1>Not found</h1><p class='lede'>That page isn't here. It may have been renamed.</p><p><a href='/'>Go to all posts</a> or <a href='/search'>search</a>.</p>"), 404);
  },
});
console.log("insight site listening", { local: !!CONTENT_DIR, public: PUBLIC });
// Bucket probe at boot, so the logs show whether storage works.
if (s3) s3.file("posts/index.json").exists().then((ok) => console.log("bucket ok", { index: ok }), (e) => console.error("bucket probe failed", String(e)));
