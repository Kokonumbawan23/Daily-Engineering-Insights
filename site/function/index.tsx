// Engineering insight site: one Railway Function (Bun).
// Content lives in a Railway bucket:
//   posts/index.json          [{slug,date,weekday,theme,title,lede}] newest first
//   posts/<slug>.json         one post (see SCHEMA.md)
//   media/<slug>.mp4|.jpg     video and poster, served by short-lived presigned URLs
// A new post needs no redeploy: upload its three files and update posts/index.json.
// Local preview: CONTENT_DIR=/path/to/insight-site bun run index.tsx

import { S3Client } from "bun";
import { createHash, timingSafeEqual } from "node:crypto";

const env = Bun.env;
const CONTENT_DIR = env.CONTENT_DIR;
const SITE_USER = env.SITE_USER ?? "";
const SITE_PASSWORD = env.SITE_PASSWORD ?? "";
const PUBLIC = env.SITE_PUBLIC === "true"; // draft by default: basic auth + noindex
const SITE_NAME = env.SITE_NAME ?? "Daily Engineering Insight";

const s3 = CONTENT_DIR
  ? null
  : new S3Client({
      accessKeyId: env.BUCKET_ACCESS_KEY_ID,
      secretAccessKey: env.BUCKET_SECRET_ACCESS_KEY,
      bucket: env.BUCKET_NAME,
      endpoint: env.BUCKET_ENDPOINT,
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
.filters a{border:1px solid var(--line);background:var(--card);border-radius:99px;padding:5px 12px;font-size:14px;text-decoration:none;color:var(--ink)}
.filters a.on{background:var(--ink);color:#fff;border-color:var(--ink)}
.list{display:grid;gap:14px}
.item{display:block;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:18px 22px;text-decoration:none;color:var(--ink)}
.item:hover{border-color:var(--accent)}
.item .meta{font-size:13px;color:var(--muted);font-weight:600}
.item h3{margin:4px 0 6px;font-size:21px;letter-spacing:-.01em}
.item p{margin:0;color:var(--muted);font-size:15px}
footer{margin-top:40px;font-size:13px;color:var(--muted)}
@media (max-width:860px){.grid{grid-template-columns:1fr}.side{position:static;max-width:380px;margin:0 auto}.code{grid-template-columns:1fr}}
`;

function page(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${PUBLIC ? "" : '<meta name="robots" content="noindex,nofollow">'}<title>${esc(title)}</title><style>${CSS}</style></head>
<body><div class="wrap"><header class="top"><a class="brand" href="/">${esc(SITE_NAME)}</a><span>${PUBLIC ? "" : '<span class="draft">Private draft</span>'} <a href="/upload" style="font-size:13px;margin-left:8px">Upload</a></span></header>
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
  const body = `<div class="eyebrow">${esc(p.weekday)} · ${esc(p.theme)} · ${esc(fmtDate(p.date))}</div>
<h1>${titleHtml(p.title, p.highlight)}</h1><p class="lede">${esc(p.lede)}</p>
<div class="grid"><main>${(p.sections ?? []).map(section).join("\n")}
${ex ? `<section class="try"><h2>Try it today</h2><div class="min">${esc(ex.title)} · about ${esc(ex.minutes)} minutes</div><ol>${(ex.steps ?? []).map((s: string) => `<li>${esc(s)}</li>`).join("")}</ol></section>` : ""}
</main><aside class="side">${video}</aside></div>`;
  return page(p.title, body);
}

async function indexPage(theme: string | null) {
  const all: Entry[] = (await readJson("posts/index.json")) ?? [];
  const themes = [...new Set(all.map((e) => e.theme))];
  const list = theme ? all.filter((e) => e.theme === theme) : all;
  const filters = `<nav class="filters"><a href="/" class="${theme ? "" : "on"}">All</a>${themes
    .map((t) => `<a href="/?theme=${encodeURIComponent(t)}" class="${t === theme ? "on" : ""}">${esc(t)}</a>`)
    .join("")}</nav>`;
  const items = list.length
    ? list
        .map(
          (e) => `<a class="item" href="/p/${esc(e.slug)}"><div class="meta">${esc(fmtDate(e.date))} · ${esc(e.theme)}</div><h3>${esc(e.title)}</h3><p>${esc(e.lede)}</p></a>`,
        )
        .join("")
    : `<p>No posts yet.</p>`;
  return page(SITE_NAME, `<div class="eyebrow">Daily · Java, systems, frontend, data, cloud, security, craft</div><h1>${esc(SITE_NAME)}</h1>
<p class="lede">One concrete idea a mid-level engineer should know, every day: a short video, the explanation, and an exercise to try.</p>${filters}<div class="list">${items}</div>`);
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
      if (!(await f.exists())) return new Response("No kit uploaded yet", { status: 404 });
      return new Response(f.stream(), { headers: { "content-type": "application/zip" } });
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
  return Response.json({ ok: true, key, bytes: body.byteLength });
}

// Upload page: a signed-in visitor (basic auth) posts the day's post JSON, video and poster.
async function store(key: string, body: ArrayBuffer | Uint8Array | string, type: string) {
  if (CONTENT_DIR) await Bun.write(`${CONTENT_DIR}/${key}`, body);
  else await s3!.write(key, body, { type });
  cache.delete(key);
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
    if (url.pathname === "/") return html(await indexPage(url.searchParams.get("theme")));
    const m = url.pathname.match(/^\/p\/([^/]+)\/?$/);
    if (m) {
      const out = await postPage(m[1]);
      if (out) return html(out);
    }
    return html(page("Not found", "<h1>Not found</h1><p><a href='/'>All posts</a></p>"), 404);
  },
});
console.log("insight site listening", { local: !!CONTENT_DIR, public: PUBLIC });
