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
const SEED_MEDIA: Record<string, string> = {}; // small base64 JPEGs keyed by media path, optional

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

const CSS = `
:root{--paper:#f6f3ec;--ink:#16181d;--muted:#555a64;--accent:#0f6e5c;--soft:#dcefe9;--red:#b3261e;--redsoft:#f9e2df;--amber:#b26a00;--ambersoft:#fbedd5;--line:#ded9ce;--code:#1b1e24;--card:#fff}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:17px/1.6 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
a{color:var(--accent)}
.wrap{max-width:1080px;margin:0 auto;padding:28px 20px 64px}
header.top{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:28px}
header.top a.brand{font-weight:800;color:var(--ink);text-decoration:none;letter-spacing:-.01em}
.draft{font-size:12px;font-weight:700;color:var(--amber);background:var(--ambersoft);border-radius:99px;padding:3px 10px}
.eyebrow{font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--accent)}
h1{font-size:clamp(30px,5vw,48px);line-height:1.1;letter-spacing:-.02em;margin:8px 0 14px;font-weight:850}
h1 em{font-style:normal;color:var(--accent)}
h2{font-size:22px;margin:0 0 10px;letter-spacing:-.01em}
.lede{font-size:19px;color:var(--muted);margin:0 0 24px;max-width:62ch}
.grid{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:32px;align-items:start}
.side{position:sticky;top:20px}
video{width:100%;aspect-ratio:9/16;border-radius:16px;background:#000;display:block;box-shadow:0 8px 30px rgba(0,0,0,.12)}
.seedposter{width:100%;aspect-ratio:9/16;border-radius:16px;display:block;object-fit:cover}
.novideo{aspect-ratio:9/16;border-radius:16px;border:2px dashed var(--line);display:grid;place-items:center;color:var(--muted);text-align:center;padding:20px}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:22px 24px;margin:0 0 20px}
.card p{margin:0 0 10px}.card p:last-child{margin-bottom:0}
.flow{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.flow span{border-radius:10px;padding:6px 12px;font-size:14px;font-weight:600}
.t-ink{background:var(--ink);color:#fff}.t-amber{background:var(--ambersoft);color:var(--amber)}.t-red{background:var(--redsoft);color:var(--red)}
.eq{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:12px;font-weight:700}
.eq span{background:var(--soft);color:var(--accent);border-radius:8px;padding:4px 10px}.eq span.op{background:none;color:var(--muted)}
table.map{width:100%;border-collapse:collapse;margin-top:10px;font-size:15px}
table.map td{padding:8px 6px;border-top:1px solid var(--line);vertical-align:top}
table.map td:first-child{color:var(--muted);width:45%}table.map td:nth-child(2){color:var(--muted);width:24px}
ul.uses{margin:0;padding-left:20px}ul.uses li{margin:4px 0}
.skip{margin-top:12px;background:var(--ambersoft);color:#5a3a00;border-radius:10px;padding:10px 14px;font-size:15px}
.code{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.panel{background:var(--code);border-radius:12px;overflow:hidden}
.panel .h{padding:8px 14px;font-weight:700;font-size:14px}
.panel.bad .h{color:#ff8a80;background:#2a1d1f}.panel.good .h{color:#7fd8b8;background:#16282a}
.panel pre{margin:0;padding:12px 14px;overflow-x:auto;font:13.5px/1.55 "JetBrains Mono","DejaVu Sans Mono",ui-monospace,monospace;color:#e6e6e6}
.panel .c{color:#8b93a1}.panel .k{color:#7fd8b8}
.note{font-size:15px;color:var(--muted);margin-top:12px}
ul.check{list-style:none;margin:0;padding:0}ul.check li{padding:6px 0 6px 32px;position:relative}
ul.check li:before{content:"";position:absolute;left:0;top:9px;width:18px;height:18px;border:2px solid var(--accent);border-radius:5px}
.q{font-weight:700;margin-bottom:8px}
details summary{cursor:pointer;color:var(--accent);font-weight:600}
.try{background:var(--ink);color:#fff;border-radius:16px;padding:22px 24px}
.try h2{color:#fff}.try ol{margin:0;padding-left:22px}.try li{margin:6px 0}
.try .min{color:#7fd8b8;font-weight:700;font-size:14px}
.filters{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 20px}
.list{display:grid;gap:14px}
.item{display:block;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:18px 22px;text-decoration:none;color:var(--ink)}
.item:hover{border-color:var(--accent)}
.item .meta{font-size:13px;color:var(--muted);font-weight:600}
.item h3{margin:4px 0 6px;font-size:21px;letter-spacing:-.01em}
.item p{margin:0;color:var(--muted);font-size:15px}
footer{margin-top:40px;font-size:13px;color:var(--muted)}
.nav{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;font-size:14px;font-weight:600}
.nav a{color:var(--ink);text-decoration:none}.nav a:hover{color:var(--accent)}.nav a.up{font-size:13px;font-weight:500;color:var(--muted)}
.eyebrow a{color:inherit;text-decoration:none}.eyebrow a:hover{text-decoration:underline}
.search{display:flex;gap:8px;margin:0 0 18px;max-width:560px}
.search input{flex:1;min-width:0;font:inherit;font-size:16px;padding:10px 14px;border:1px solid var(--line);border-radius:12px;background:var(--card);color:var(--ink)}
.search input:focus{outline:2px solid var(--accent);outline-offset:1px;border-color:var(--accent)}
.search button{font:inherit;font-weight:700;font-size:15px;background:var(--ink);color:#fff;border:0;border-radius:12px;padding:0 18px;cursor:pointer}
.search.big{max-width:none;margin-bottom:24px}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}.chips.big{gap:8px;margin:0}.chips.post{margin:-10px 0 24px}
.chip,.tag{white-space:nowrap;display:inline-flex;align-items:center;gap:6px;border-radius:99px;padding:3px 11px;font-size:13px;font-weight:600;text-decoration:none;line-height:1.6;border:1px solid transparent}
.chip{background:var(--card);border-color:var(--line);color:var(--ink)}
.chip.on{background:var(--ink);border-color:var(--ink);color:#fff}
.tag{background:transparent;border-color:var(--line);color:var(--muted)}.tag:hover,.chip:hover{border-color:var(--accent)}
.tag.on{background:var(--soft);color:var(--accent)}
.chip .n,.tag .n,h2 .n{font-size:12px;font-weight:700;opacity:.6}
.th0{}.th1{background:#fbe3e1;color:#8c1d18;border-color:#f2c5c1}.th2{background:#e3ecfb;color:#1f4b99;border-color:#c6d6f3}
.th3{background:#f1e4fa;color:#6b2d91;border-color:#e0c8f0}.th4{background:#fbedd5;color:#7a4a00;border-color:#f1d6a6}
.th5{background:var(--soft);color:var(--accent);border-color:#b9ddd2}.th6{background:#e6e8eb;color:#2b3038;border-color:#cdd1d7}
.th7{background:#e5f3e0;color:#2f6b1f;border-color:#c6e3bb}
.chip.on.th1,.chip.on.th2,.chip.on.th3,.chip.on.th4,.chip.on.th5,.chip.on.th6,.chip.on.th7{background:var(--ink);color:#fff;border-color:var(--ink)}
.filters .chip{font-size:14px;padding:5px 12px}
.tagrow{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:-6px 0 22px}
.tagrow .lbl{font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin-right:4px}
.tagrow .more{font-size:13px;margin-left:4px}
.item h3 a{color:var(--ink);text-decoration:none}.item h3 a:hover{color:var(--accent)}
.item h3 a:after{content:"";position:absolute;inset:0}.item{position:relative}.item .chips{position:relative;z-index:1}
mark{background:#ffe9a8;color:inherit;border-radius:3px;padding:0 2px}
.month{margin:0 0 26px}.month h2{font-size:19px;border-bottom:1px solid var(--line);padding-bottom:8px}
ol.arch{list-style:none;margin:0;padding:0}
ol.arch li{display:grid;grid-template-columns:118px 14px minmax(0,1fr) auto;gap:10px;align-items:baseline;padding:8px 0;border-bottom:1px dashed var(--line)}
ol.arch .d{font-size:14px;color:var(--muted);font-variant-numeric:tabular-nums}
ol.arch .dot{width:10px;height:10px;border-radius:99px;border:1px solid var(--line);align-self:center}
ol.arch .dot{background:#8a8f98;border:0}ol.arch .dot.th1{background:#c0392b}ol.arch .dot.th2{background:#2f6fd6}ol.arch .dot.th3{background:#8e44c0}ol.arch .dot.th4{background:#d08a00}ol.arch .dot.th5{background:var(--accent)}ol.arch .dot.th6{background:#2b3038}ol.arch .dot.th7{background:#4c9a2a}
ol.arch a{color:var(--ink);text-decoration:none;font-weight:600}ol.arch a:hover{color:var(--accent)}
ol.arch .th{font-size:13px;color:var(--muted)}
.more-posts{margin-top:40px;border-top:1px solid var(--line);padding-top:24px}
.pn{display:flex;justify-content:space-between;gap:14px;margin-top:18px}
.pn a{flex:1;max-width:48%;text-decoration:none;color:var(--ink);font-weight:600;font-size:15px}
.pn a span{display:block;font-size:12px;color:var(--muted);font-weight:700;text-transform:uppercase;letter-spacing:.05em}
.pn a.r{text-align:right;margin-left:auto}
@media (max-width:620px){ol.arch li{grid-template-columns:14px minmax(0,1fr)}ol.arch .d{grid-column:1/-1}ol.arch .th{grid-column:2}header.top{flex-direction:column;align-items:flex-start}}
@media (max-width:860px){.grid{grid-template-columns:1fr}.side{position:static;max-width:380px;margin:0 auto}.code{grid-template-columns:1fr}}
`;

function page(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${PUBLIC ? "" : '<meta name="robots" content="noindex,nofollow">'}<title>${esc(title)}</title><style>${CSS}</style></head>
<body><div class="wrap"><header class="top"><a class="brand" href="/">${esc(SITE_NAME)}</a><nav class="nav"><a href="/">Posts</a><a href="/archive">Archive</a><a href="/tags">Topics</a><a href="/search" class="sicon" aria-label="Search">Search</a>${PUBLIC ? "" : '<span class="draft">Private draft</span>'}<a href="/upload" class="up">Upload</a></nav></header>
${body}<footer>One engineering idea a day, with a short video and a hands-on exercise.</footer></div></body></html>`;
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

function section(s: any): string {
  switch (s.kind) {
    case "text":
      return `<section class="card"><h2>${esc(s.heading)}</h2>${(s.paragraphs ?? []).map((p: string) => `<p>${esc(p)}</p>`).join("")}
${s.flow ? `<div class="flow">${s.flow.map((f: any) => `<span class="t-${esc(f.tone)}">${esc(f.label)}</span>`).join("")}</div>` : ""}
${s.equation ? `<div class="eq">${s.equation.map((t: string) => `<span class="${/^[+≤=<>-]$/.test(t) ? "op" : ""}">${esc(t)}</span>`).join("")}</div>` : ""}</section>`;
    case "analogy":
      return `<section class="card"><h2>${esc(s.heading)}</h2><p>${esc(s.story)}</p><table class="map">${(s.mapping ?? [])
        .map((m: string[]) => `<tr><td>${esc(m[0])}</td><td>→</td><td>${esc(m[1])}</td></tr>`)
        .join("")}</table></section>`;
    case "uses":
      return `<section class="card"><h2>${esc(s.heading)}</h2><ul class="uses">${(s.items ?? []).map((i: string) => `<li>${esc(i)}</li>`).join("")}</ul>${
        s.skip ? `<div class="skip"><b>Skip it when:</b> ${esc(s.skip)}</div>` : ""
      }</section>`;
    case "code":
      return `<section class="card"><h2>${esc(s.heading)}</h2><div class="code">
<div class="panel bad"><div class="h">✗ ${esc(s.mistake.title)}</div><pre>${codeLines(s.mistake.lines)}</pre></div>
<div class="panel good"><div class="h">✓ ${esc(s.better.title)}</div><pre>${codeLines(s.better.lines)}</pre></div></div>
${s.note ? `<p class="note">${esc(s.note)}</p>` : ""}</section>`;
    case "checklist":
      return `<section class="card"><h2>${esc(s.heading)}</h2><ul class="check">${(s.items ?? []).map((i: string) => `<li>${esc(i)}</li>`).join("")}</ul></section>`;
    case "interview":
      return `<section class="card"><h2>${esc(s.heading)}</h2><div class="q">${esc(s.question)}</div><details><summary>Show a model answer</summary><p>${esc(s.answer)}</p></details></section>`;
    default:
      return "";
  }
}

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
    ? `<video controls playsinline preload="metadata" poster="${esc(mediaUrl(posterKey))}" src="${esc(mediaUrl(videoKey))}"></video>`
    : posterKey in SEED_MEDIA
      ? `<img class="seedposter" alt="" src="/seed/${esc(posterKey)}"><p class="note">The video for this post isn't uploaded yet.</p>`
      : `<div class="novideo">The video for this post isn't uploaded yet.</div>`;
  const ex = p.exercise;
  const { me, related, prev, next } = await relatedTo(slug);
  const ti = me?.themeInfo ?? themeOf(p);
  const chips = `<div class="chips post">${themeChip(ti)}${(me?.tags ?? []).map((t) => tagChip(t)).join("")}</div>`;
  const more = related.length || prev || next
    ? `<section class="more-posts"><h2>Keep reading</h2>${related.length ? `<div class="list">${related.map((r) => postItem(r)).join("")}</div>` : ""}
<nav class="pn">${prev ? `<a href="/p/${esc(prev.slug)}"><span>← Older</span>${esc(prev.title)}</a>` : "<span></span>"}${next ? `<a class="r" href="/p/${esc(next.slug)}"><span>Newer →</span>${esc(next.title)}</a>` : ""}</nav></section>`
    : "";
  const body = `<div class="eyebrow">${esc(p.weekday)} · <a href="/?theme=${esc(ti.key)}">${esc(p.theme)}</a> · ${esc(fmtDate(p.date))}</div>
<h1>${titleHtml(p.title, p.highlight)}</h1><p class="lede">${esc(p.lede)}</p>${chips}
<div class="grid"><main>${(p.sections ?? []).map(section).join("\n")}
${ex ? `<section class="try"><h2>Try it today</h2><div class="min">${esc(ex.title)} · about ${esc(ex.minutes)} minutes</div><ol>${(ex.steps ?? []).map((s: string) => `<li>${esc(s)}</li>`).join("")}</ol></section>` : ""}
</main><aside class="side">${video}</aside></div>${more}`;
  return page(p.title, body);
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
  hay: { title: string; tags: string; theme: string; lede: string; body: string };
  bodyText: string;
  pieces: string[];
};

const SKIP_KEYS = new Set(["slug", "date", "weekday", "video", "poster", "kind", "tone", "minutes", "highlight", "tags"]);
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

function postItem(p: Post, extra = "") {
  return `<article class="item"><div class="meta">${esc(fmtDate(p.date))}${p.minutes ? ` · ${esc(p.minutes)} min read` : ""}</div>
<h3><a href="/p/${esc(p.slug)}">${esc(p.title)}</a></h3>${extra || `<p>${esc(p.lede)}</p>`}
<div class="chips">${themeChip(p.themeInfo)}${p.tags.slice(0, 4).map((t) => tagChip(t)).join("")}</div></article>`;
}

function searchBox(q = "", big = false) {
  return `<form class="search${big ? " big" : ""}" method="get" action="/search" role="search"><input type="search" name="q" value="${esc(q)}" placeholder="Search posts, e.g. idempotency, retry, JWT" aria-label="Search posts"${big ? " autofocus" : ""}><button type="submit">Search</button></form>`;
}

async function homePage(themeQ: string | null) {
  const all = await library();
  const theme = resolveTheme(all, themeQ);
  const list = theme ? all.filter((p) => p.themeInfo.key === theme.key) : all;
  const themes = themeCounts(all);
  const filters = `<nav class="filters" aria-label="Themes"><a href="/" class="chip${theme ? "" : " on"}">All <span class="n">${all.length}</span></a>${themes
    .map((t) => themeChip(t.info, t.n, t.info.key === theme?.key))
    .join("")}</nav>`;
  const top = tagCounts(list).slice(0, 12);
  const items = list.length ? list.map((p) => postItem(p)).join("") : `<p>${themeQ ? "No posts in this theme yet." : "No posts yet."}</p>`;
  const intro = theme
    ? `<div class="eyebrow">Theme</div><h1>${esc(theme.label)}</h1><p class="lede">${list.length} ${list.length === 1 ? "post" : "posts"}. <a href="/">Show all themes</a></p>`
    : `<div class="eyebrow">Daily · Java, systems, frontend, data, cloud, security, craft</div><h1>${esc(SITE_NAME)}</h1>
<p class="lede">One concrete idea a mid-level engineer should know, every day: a short video, the explanation, and an exercise to try.</p>`;
  return page(theme ? `${theme.label} · ${SITE_NAME}` : SITE_NAME, `${intro}${searchBox()}${filters}
${top.length ? `<div class="tagrow"><span class="lbl">Topics</span>${top.map((t) => tagChip(t.label, t.n)).join("")} <a class="more" href="/tags">All topics</a></div>` : ""}
<div class="list">${items}</div>`);
}

async function tagPage(key: string) {
  const all = await library();
  const list = all.filter((p) => p.tags.some((t) => slugify(t) === key));
  const label = list[0]?.tags.find((t) => slugify(t) === key);
  if (!label) return null;
  const related = tagCounts(list)
    .filter((t) => t.key !== key)
    .slice(0, 8);
  return page(`#${label} · ${SITE_NAME}`, `<div class="eyebrow">Topic</div><h1>#${esc(label)}</h1>
<p class="lede">${list.length} ${list.length === 1 ? "post" : "posts"}. <a href="/tags">All topics</a></p>
${related.length ? `<div class="tagrow"><span class="lbl">Often with</span>${related.map((t) => tagChip(t.label, t.n)).join("")}</div>` : ""}
<div class="list">${list.map((p) => postItem(p)).join("")}</div>`);
}

async function tagsPage() {
  const all = await library();
  const themes = themeCounts(all);
  const tags = tagCounts(all);
  return page(`Themes and topics · ${SITE_NAME}`, `<div class="eyebrow">Browse</div><h1>Themes and topics</h1>
<p class="lede">Each weekday has a theme. Topics are picked from what each post covers.</p>
<section class="card"><h2>Themes</h2><div class="chips big">${themes.map((t) => themeChip(t.info, t.n)).join("") || "<p>No posts yet.</p>"}</div></section>
<section class="card"><h2>Topics</h2><div class="chips big">${tags.map((t) => tagChip(t.label, t.n)).join("") || "<p>No topics yet.</p>"}</div></section>`);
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
            `<li><span class="d">${day(p.date)}</span><span class="dot ${p.themeInfo.tone}" title="${esc(p.themeInfo.label)}"></span><a href="/p/${esc(p.slug)}">${esc(p.title)}</a><span class="th">${esc(p.themeInfo.label)}</span></li>`,
        )
        .join("")}</ol></section>`,
    )
    .join("");
  const themes = themeCounts(all);
  return page(`Archive · ${SITE_NAME}`, `<div class="eyebrow">Archive</div><h1>Every post</h1>
<p class="lede">${all.length} ${all.length === 1 ? "post" : "posts"}${all.length ? `, from ${esc(fmtDate(all[all.length - 1].date))} to ${esc(fmtDate(all[0].date))}` : ""}.</p>
<nav class="filters">${themes.map((t) => themeChip(t.info, t.n)).join("")}</nav>${body || "<p>No posts yet.</p>"}`);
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
    return page(`Search · ${SITE_NAME}`, `<div class="eyebrow">Search</div><h1>Search the posts</h1>${searchBox(q, true)}
${tags.length ? `<div class="tagrow"><span class="lbl">Or pick a topic</span>${tags.map((t) => tagChip(t.label, t.n)).join("")}</div>` : ""}`);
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
      return postItem({ ...p, title: p.title }, extra).replace(`<h3><a href="/p/${esc(p.slug)}">${esc(p.title)}</a></h3>`, `<h3><a href="/p/${esc(p.slug)}">${highlight(p.title, ts)}</a></h3>`);
    })
    .join("");
  const n = hits.length;
  const none = `<p>Nothing matches every word. Try fewer words, or pick a topic:</p><div class="chips">${tagCounts(all)
    .slice(0, 12)
    .map((t) => tagChip(t.label, t.n))
    .join("")}</div>`;
  return page(`${q} · Search · ${SITE_NAME}`, `<div class="eyebrow">Search</div><h1>${n} ${n === 1 ? "post matches" : "posts match"} “${esc(q.slice(0, MAX_Q))}”</h1>
${searchBox(q, true)}<div class="list">${n ? items : none}</div>`);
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
    `<div class="eyebrow">Publish</div><h1>Upload a post</h1>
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
    const url = new URL(req.url);
    if (url.pathname === "/healthz") return new Response("ok");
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
      if (!/^[a-z0-9-]+\.(mp4|jpg)$/.test(name)) return new Response("Not found", { status: 404 });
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
    const m = url.pathname.match(/^\/p\/([^/]+)\/?$/);
    if (m) {
      const out = await postPage(m[1]);
      if (out) return html(out);
    }
    return html(page("Not found", "<h1>Not found</h1><p><a href='/'>All posts</a></p>"), 404);
  },
});
console.log("insight site listening", { local: !!CONTENT_DIR, public: PUBLIC });
// Bucket probe at boot, so the logs show whether storage works.
if (s3) s3.file("posts/index.json").exists().then((ok) => console.log("bucket ok", { index: ok }), (e) => console.error("bucket probe failed", String(e)));
