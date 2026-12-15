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

const CSS = `
@font-face{font-family:Inter;font-weight:400;font-style:normal;font-display:swap;src:url(/fonts/inter-400.woff2) format("woff2")}
@font-face{font-family:Inter;font-weight:600 700;font-style:normal;font-display:swap;src:url(/fonts/inter-600.woff2) format("woff2")}
@font-face{font-family:"Inter Display";font-weight:800;font-style:normal;font-display:swap;src:url(/fonts/display-800.woff2) format("woff2")}
:root{--paper:#f6f3ec;--ink:#16181d;--muted:#555a64;--accent:#0f6e5c;--soft:#dcefe9;--red:#b3261e;--redsoft:#f9e2df;--amber:#7a4a00;--ambersoft:#fbedd5;--line:#ded9ce;--rest:#e4ded2;--field:#8a8478;--code:#1b1e24;--card:#fff;--tc:#8a8f98;--display:"Inter Display",Inter,system-ui,sans-serif}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%;scroll-padding-top:84px}
body{margin:0;background:var(--paper);color:var(--ink);font:17px/1.6 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-feature-settings:"calt","kern"}
a{color:var(--accent)}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px;border-radius:4px}
.skiplink{position:absolute;left:12px;top:-60px;background:var(--ink);color:#fff;padding:8px 14px;border-radius:8px;z-index:20;text-decoration:none;font-weight:600}
.skiplink:focus{top:12px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.wrap{max-width:1080px;margin:0 auto;padding:22px 20px 64px}
header.top{display:flex;justify-content:space-between;align-items:center;gap:10px 20px;flex-wrap:wrap;margin-bottom:34px}
.brandrow{display:flex;align-items:center;gap:10px}
a.brand{white-space:nowrap;display:inline-flex;align-items:center;gap:10px;font:800 19px/1.2 var(--display);letter-spacing:-.01em;color:var(--ink);text-decoration:none;padding:6px 0}
.cube{width:26px;height:26px;flex:none}
.draft{font-size:12px;font-weight:600;color:var(--amber);background:var(--ambersoft);border-radius:99px;padding:2px 10px}
nav.site{display:flex;gap:4px}
nav.site a{color:var(--ink);text-decoration:none;font-size:15px;font-weight:600;padding:8px 10px;border-radius:8px;min-height:40px;display:inline-flex;align-items:center}
nav.site a:hover{background:var(--rest)}
nav.site a[aria-current=page]{box-shadow:inset 0 -3px 0 var(--accent);border-radius:0}
h1,h2,h3{font-family:var(--display);font-weight:800;letter-spacing:-.02em}
h1{font-size:clamp(32px,5.2vw,52px);line-height:1.06;margin:6px 0 14px}
h1 em{font-style:normal;color:var(--accent)}
h2{font-size:24px;line-height:1.2;margin:0 0 12px}
.kicker{font-size:15px;font-weight:600;color:var(--muted);margin:0}
.kicker a{color:inherit}
.kicker .dot,.meta .dot{display:inline-block;width:9px;height:9px;border-radius:99px;background:var(--tc);margin-right:7px;vertical-align:1px}
.lede{font-size:19px;color:var(--muted);margin:0 0 22px;max-width:62ch}
.intro{font:600 clamp(19px,2.4vw,23px)/1.4 Inter,system-ui,sans-serif;letter-spacing:-.01em;color:var(--muted);max-width:40ch;margin:0 0 30px}
/* the post page: a storyboard of the video's slides */
.rail{position:sticky;top:0;z-index:5;background:var(--paper);margin:0 -20px 26px;padding:10px 20px 6px;border-bottom:1px solid transparent}
.rail.stuck{border-bottom-color:var(--line)}
.rail .top{display:flex;justify-content:space-between;gap:12px;font-size:13px;font-weight:600;color:var(--muted);white-space:nowrap}
.rail .top span{overflow:hidden;text-overflow:ellipsis}.rail .top .now{flex:none;max-width:60%;color:var(--ink)}
.rail .top b{color:var(--ink);font-weight:600}
.segs{display:flex;gap:5px}
.segs a{flex:1;height:22px;display:flex;align-items:center}
.segs a:before{content:"";display:block;width:100%;height:5px;border-radius:3px;background:var(--rest);transition:background .25s}
.segs a.done:before,.segs a.now:before{background:var(--tc)}
.segs a.now:before{height:7px}
.segs a:hover:before{background:var(--field)}
.grid{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:44px;align-items:start}
.side{grid-column:2;grid-row:1;position:sticky;top:76px}
.body{grid-column:1;grid-row:1;min-width:0}
video,.vposter{width:100%;aspect-ratio:9/16;border-radius:18px;background:#000;display:block;object-fit:cover}
.novideo{aspect-ratio:9/16;border-radius:18px;border:2px dashed var(--field);display:grid;place-items:center;color:var(--muted);text-align:center;padding:20px}
.side .cap{font-size:14px;color:var(--muted);margin:10px 2px 0}
.sec{padding:30px 0 32px;border-top:1px solid var(--line)}
.sec:first-child{border-top:0;padding-top:0}
.sec p{margin:0 0 12px;max-width:68ch}.sec p:last-child{margin-bottom:0}
.step{display:block;font-size:13px;font-weight:600;color:var(--muted);margin-bottom:2px;font-variant-numeric:tabular-nums}
.flow{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:14px}
.flow span{border-radius:10px;padding:6px 12px;font-size:14px;font-weight:600}
.flow i{font-style:normal;color:var(--muted)}
.t-ink{background:var(--ink);color:#fff}.t-amber{background:var(--ambersoft);color:var(--amber)}.t-red{background:var(--redsoft);color:var(--red)}.t-accent,.t-green{background:var(--soft);color:var(--accent)}
.eq{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:14px;font-weight:600}
.eq span{background:var(--soft);color:var(--accent);border-radius:8px;padding:4px 10px}.eq span.op{background:none;color:var(--muted)}
table.map{width:100%;border-collapse:collapse;margin-top:12px;font-size:15px}
table.map td{padding:9px 6px;border-top:1px solid var(--line);vertical-align:top}
table.map td:first-child{color:var(--muted);width:45%}table.map td:nth-child(2){color:var(--muted);width:24px}
ul.uses{margin:0;padding-left:20px}ul.uses li{margin:5px 0}
.callout{display:flex;gap:12px;margin-top:16px;border-radius:12px;padding:12px 16px;font-size:15px;border:2px solid}
.callout:before{flex:none;width:22px;height:22px;border-radius:99px;display:grid;place-items:center;font-weight:700;font-size:13px;color:#fff;margin-top:1px}
.callout.warn{background:var(--ambersoft);border-color:#e7c27f;color:#4d3000}.callout.warn:before{content:"!";background:var(--amber)}
.callout.ok{background:var(--soft);border-color:#9fd0c1;color:#0b4a3e}.callout.ok:before{content:"✓";background:var(--accent)}
.code{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-top:4px}
.panel{background:var(--code);border-radius:14px;overflow:hidden;min-width:0}
.panel .h{padding:8px 14px;font-weight:600;font-size:14px}
.panel.bad .h{color:#ff8a80;background:#2a1d1f}.panel.good .h{color:#7fd8b8;background:#16282a}
.panel pre{margin:0;padding:12px 14px;overflow-x:auto;font:13.5px/1.55 "JetBrains Mono","DejaVu Sans Mono",ui-monospace,monospace;color:#e6e6e6}
.panel .c{color:#8b93a1}.panel .k{color:#7fd8b8}
.panel pre:focus-visible{outline-offset:-3px}
ul.check{list-style:none;margin:0;padding:0}
ul.check li{margin:2px 0}
ul.check label{display:flex;gap:12px;align-items:flex-start;padding:7px 0;cursor:pointer}
ul.check input{width:22px;height:22px;margin:2px 0 0;accent-color:var(--accent);flex:none;cursor:pointer}
ul.check input:checked+span{color:var(--muted);text-decoration:line-through;text-decoration-color:var(--field)}
.checkcount{font-size:14px;color:var(--muted);margin-top:8px}
.q{font-weight:600;margin-bottom:10px}
details summary{cursor:pointer;color:var(--accent);font-weight:600;padding:6px 0}
details p{margin-top:8px}
.try{background:var(--ink);color:#fff;border-radius:18px;padding:24px 26px;margin-top:8px}
.try h2{color:#fff}.try .step{color:#b8bcc4}.try ol{margin:0;padding-left:22px}.try li{margin:7px 0}
.try .min{color:#7fd8b8;font-weight:600;font-size:15px;margin:-4px 0 12px}
.proj{margin-top:24px;padding-top:22px;border-top:1px solid #343944}
.proj h3{color:#fff;font:800 20px/1.2 var(--display);margin:0 0 6px}
.proj p{color:#d6d9de;margin:6px 0}.proj p b{color:#fff}
.proj .pmeta{color:#7fd8b8;font-size:15px;font-weight:600}
.proj code,.proj pre{font-family:"JetBrains Mono","DejaVu Sans Mono",ui-monospace,monospace}
.proj p code{background:#2a2e37;border-radius:6px;padding:1px 6px;font-size:14px;color:#fff}
.proj .run{display:flex;gap:12px;align-items:center;background:#0d0f13;border-radius:10px;padding:10px 14px;margin:14px 0}
.proj .run span{color:#7fd8b8;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.08em}.proj .run code{color:#fff;font-size:15px}
.proj .pbtns{display:flex;flex-wrap:wrap;gap:10px 18px;align-items:center;margin:16px 0 8px}
.proj a{color:#7fd8b8}.proj a.btn{background:#7fd8b8;color:#0d0f13;text-decoration:none;font-weight:700;border-radius:10px;padding:10px 16px;min-height:44px;display:inline-flex;align-items:center}
.proj a.btn:hover{background:#a5e6cf}
.proj details{margin-top:6px}.proj details summary{color:#7fd8b8}
.proj details.f{margin:2px 0 2px 14px}.proj details.f summary{font:400 14px/1.5 "JetBrains Mono","DejaVu Sans Mono",ui-monospace,monospace;color:#d6d9de;padding:4px 0}
.proj pre{background:#0d0f13;color:#e6e6e6;padding:12px 14px;border-radius:10px;overflow:auto;font-size:13px;line-height:1.5;max-height:460px;margin:6px 0 10px}
.proj .sol>p{font-size:15px}
.proj .alt{font-size:15px;color:#b8bcc4}
.ide{margin:14px 0 18px}
.ide-tabs{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:-1px}
.ide-tabs button{font:600 14px/1.2 "JetBrains Mono","DejaVu Sans Mono",ui-monospace,monospace;color:#b8bcc4;background:#1b1e24;border:1px solid #2c313b;border-bottom:0;border-radius:10px 10px 0 0;padding:9px 12px;min-height:40px;cursor:pointer;display:inline-flex;gap:8px;align-items:center}
.ide-tabs button[aria-selected=true]{color:#fff;background:#0d0f13;border-color:#3a404c}
.ide-tabs .tag{font:700 10px/1 Inter,system-ui,sans-serif;text-transform:uppercase;letter-spacing:.08em;color:#0d0f13;background:#7fd8b8;border-radius:99px;padding:3px 6px}
.ide-tabs .tag.ro{background:#3a404c;color:#d6d9de}
.ide-file{border:1px solid #3a404c;border-radius:0 10px 10px 10px;overflow:hidden;background:#0d0f13}
.ide-file textarea{display:block;width:100%;height:420px;resize:vertical;background:#0d0f13;color:#e6e6e6;border:0;padding:12px 14px;font:13.5px/1.55 "JetBrains Mono","DejaVu Sans Mono",ui-monospace,monospace;tab-size:4;white-space:pre}
.ide-file textarea[hidden]{display:none}
.ide-file .cm .cm-editor{height:420px;border-radius:0}
.ide-actions{display:flex;flex-wrap:wrap;gap:10px 14px;align-items:center;margin:14px 0 4px}
.ide-actions .btn{font:700 16px/1 Inter,system-ui,sans-serif;background:#7fd8b8;color:#0d0f13;border:0;border-radius:10px;padding:12px 18px;min-height:44px;cursor:pointer}
.ide-actions .btn:hover{background:#a5e6cf}.ide-actions .btn:disabled{opacity:.6;cursor:progress}
.ide-reset{font:600 15px/1 Inter,system-ui,sans-serif;background:none;border:1px solid #4a505c;color:#d6d9de;border-radius:10px;padding:11px 14px;min-height:44px;cursor:pointer}
.ide-status{color:#b8bcc4;font-size:15px}
.ide-out{margin-top:8px}
.ide-sum{font-size:17px;color:#fff;margin:10px 0 8px}.ide-sum span{color:#b8bcc4}.ide-sum.win b{color:#7fd8b8}.ide-sum.bad{color:#ffb4a9;font-weight:700}
.ide-bar{height:8px;border-radius:99px;background:#3a2a2a;overflow:hidden;margin-bottom:12px}.ide-bar i{display:block;height:100%;background:#7fd8b8}
.ide-tests{list-style:none;margin:0;padding:0}
.ide-tests li{border-top:1px solid #2c313b;padding:8px 0;color:#e6e6e6;font-size:15px}
.ide-tests li>span:not(.mk),.ide-tests summary span:not(.mk){vertical-align:middle}
.ide-tests .mk{display:inline-flex;width:22px;height:22px;border-radius:99px;align-items:center;justify-content:center;font-weight:800;font-size:13px;margin-right:10px;vertical-align:middle}
.ide-tests .ok .mk{background:#7fd8b8;color:#0d0f13}.ide-tests .bad .mk{background:#ffb4a9;color:#3a0b06}
.proj .ide-tests summary{color:#fff;font-weight:400;padding:0}
.ide-tests pre,.ide-pre,.ide-log pre{white-space:pre-wrap;word-break:break-word;background:#0d0f13;color:#f1d2cd;border-radius:10px;padding:10px 12px;font-size:13px;margin:8px 0 2px}
.ide-log pre{color:#b8bcc4;max-height:260px}
.ide-err{color:#ffd59a}
@media(max-width:600px){.ide-file textarea,.ide-file .cm .cm-editor{height:320px}.ide-tabs button{padding:8px 10px}}
/* lists */
.feature{display:grid;grid-template-columns:220px minmax(0,1fr);grid-template-rows:auto auto 1fr;column-gap:34px;margin:0 0 44px}
.feature .thumb{grid-row:1/span 3}.feature .fhead{align-self:end;padding-top:40px}.feature .lede,.feature .go{grid-column:2}.feature .go{margin:0}
.feature h2{font-size:clamp(28px,3.6vw,40px);line-height:1.08;margin:6px 0 12px}
.feature h2 a{color:var(--ink);text-decoration:none}.feature h2 a:hover{color:var(--accent)}
.feature .lede{font-size:18px;margin-bottom:18px}
.thumb{position:relative;display:block;aspect-ratio:9/16;border-radius:16px;overflow:hidden;background:var(--tc)}
.thumb:after{content:"";position:absolute;inset:0;background:linear-gradient(160deg,rgba(255,255,255,.18),rgba(0,0,0,.18))}
.thumb svg{position:absolute;width:42%;left:29%;top:38%;opacity:.55}
.thumb img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.thumb .play{position:absolute;left:12px;bottom:12px;z-index:1;background:rgba(22,24,29,.82);color:#fff;font-size:13px;font-weight:600;border-radius:99px;padding:4px 12px 4px 10px}
.btn{display:inline-flex;align-items:center;min-height:44px;background:var(--ink);color:#fff;text-decoration:none;font-weight:600;border-radius:12px;padding:0 20px}
.btn:hover{background:var(--accent)}
.toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:12px 20px;border-top:2px solid var(--ink);padding-top:18px;margin-bottom:6px}
.toolbar h2{margin:0;font-size:22px}
.filters{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:14px 0 8px}
.filters .more{font-size:14px;font-weight:600;padding:6px 4px}
.list{display:grid}
.item{position:relative;display:grid;grid-template-columns:62px minmax(0,1fr);gap:18px;padding:18px 0;border-bottom:1px solid var(--line)}
.item .thumb{border-radius:10px}.item .thumb svg{opacity:.5}
.item .meta{font-size:14px;color:var(--muted);font-weight:600}
.item .t{margin:2px 0 6px;font:800 21px/1.25 var(--display);letter-spacing:-.015em}
.item .t a{color:var(--ink);text-decoration:none}.item .t a:hover{color:var(--accent)}
.item .t a:after{content:"";position:absolute;inset:0}
.item p{margin:0;color:var(--muted);font-size:15px;max-width:72ch}
.item .chips{position:relative;z-index:1}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}.chips.big{gap:8px;margin:0}.chips.post{margin:-8px 0 26px}
.chip,.tag{white-space:nowrap;display:inline-flex;align-items:center;gap:6px;border-radius:99px;padding:4px 12px;min-height:30px;font-size:13px;font-weight:600;text-decoration:none;line-height:1.4;border:1px solid transparent}
.chip{background:var(--card);border-color:var(--line);color:var(--ink)}
.chip.on{background:var(--ink);border-color:var(--ink);color:#fff}
.tag{background:transparent;border-color:var(--line);color:var(--muted)}.tag:hover,.chip:hover{border-color:var(--accent)}
.tag.on{background:var(--soft);color:var(--accent)}
.n{font-size:12px;font-weight:600;color:var(--muted)}.chip.on .n{color:#c9ccd3}[class*=" th"]>.n{color:inherit}
.th0{--tc:#8a8f98}
.th1{--tc:#c0392b}.chip.th1,.tag.th1{background:#fbe3e1;color:#8c1d18;border-color:#f2c5c1}
.th2{--tc:#2f6fd6}.chip.th2{background:#e3ecfb;color:#1f4b99;border-color:#c6d6f3}
.th3{--tc:#8e44c0}.chip.th3{background:#f1e4fa;color:#6b2d91;border-color:#e0c8f0}
.th4{--tc:#a86f00}.chip.th4{background:#fbedd5;color:#7a4a00;border-color:#f1d6a6}
.th5{--tc:#0f6e5c}.chip.th5{background:var(--soft);color:var(--accent);border-color:#b9ddd2}
.th6{--tc:#2b3038}.chip.th6{background:#e6e8eb;color:#2b3038;border-color:#cdd1d7}
.th7{--tc:#4c9a2a}.chip.th7{background:#e5f3e0;color:#2f6b1f;border-color:#c6e3bb}
.chip.on[class*=" th"]{background:var(--ink);color:#fff;border-color:var(--ink)}
.tagrow{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:-6px 0 22px}
.tagrow .lbl{font-size:14px;font-weight:600;color:var(--muted);margin-right:4px}
.search{display:flex;gap:8px;margin:0;flex:1;min-width:240px;max-width:460px}
.search input{flex:1;min-width:0;font:inherit;font-size:16px;min-height:44px;padding:8px 14px;border:1px solid var(--field);border-radius:12px;background:var(--card);color:var(--ink)}
.search input::placeholder{color:#6b6f78}
.search input:focus-visible{outline:3px solid var(--accent);outline-offset:1px;border-color:var(--accent)}
.search button{font:inherit;font-weight:600;font-size:15px;min-height:44px;background:var(--ink);color:#fff;border:0;border-radius:12px;padding:0 18px;cursor:pointer}
.search button:hover{background:var(--accent)}
.search.big{max-width:none;margin-bottom:24px}
mark{background:#ffe9a8;color:inherit;border-radius:3px;padding:0 2px}
.panelbox{border-top:2px solid var(--ink);padding-top:16px;margin:0 0 30px}
.month{margin:0 0 30px}.month h2{font-size:20px;border-bottom:2px solid var(--ink);padding-bottom:8px}
ol.arch{list-style:none;margin:0;padding:0}
ol.arch li{display:grid;grid-template-columns:118px 14px minmax(0,1fr) auto;gap:10px;align-items:baseline;padding:9px 0;border-bottom:1px solid var(--line)}
ol.arch .d{font-size:14px;color:var(--muted);font-variant-numeric:tabular-nums}
ol.arch .dot{width:10px;height:10px;border-radius:99px;background:var(--tc);align-self:center}
ol.arch a{color:var(--ink);text-decoration:none;font-weight:600}ol.arch a:hover{color:var(--accent)}
ol.arch .th{font-size:13px;color:var(--muted)}
.more-posts{margin-top:44px}
.pn{display:flex;justify-content:space-between;gap:14px;margin-top:22px}
.pn a{flex:1;max-width:48%;text-decoration:none;color:var(--ink);font-weight:600;font-size:15px;padding:6px 0}
.pn a span{display:block;font-size:13px;color:var(--muted);font-weight:600}
.pn a.r{text-align:right;margin-left:auto}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:22px 24px;margin:0 0 20px}
.note{font-size:15px;color:var(--muted);margin-top:12px}
.skip{margin-top:12px;background:var(--ambersoft);color:#4d3000;border-radius:10px;padding:10px 14px;font-size:15px}
footer{margin-top:56px;padding-top:18px;border-top:1px solid var(--line);font-size:14px;color:var(--muted);display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px}
@media (prefers-reduced-motion:reduce){*{transition:none!important;scroll-behavior:auto!important}}
@media (max-width:860px){.grid{grid-template-columns:1fr;gap:28px}.side,.body{grid-column:1;grid-row:auto}.side{position:static}.side video,.side .vposter,.side .novideo{max-height:68vh;width:auto;max-width:100%;margin:0 auto}.code{grid-template-columns:1fr}}
@media (max-width:620px){
header.top{margin-bottom:22px}nav.site{width:100%;justify-content:space-between;margin:0 -10px}
.feature{grid-template-columns:120px minmax(0,1fr);grid-template-rows:auto;column-gap:16px;margin-bottom:36px}.feature h2{font-size:23px;margin:4px 0 0}
.feature .thumb{grid-row:auto}.feature .fhead{align-self:center;padding-top:0}.feature .lede{font-size:16px;margin:16px 0}.feature .lede,.feature .go{grid-column:1/-1}
.item{grid-template-columns:48px minmax(0,1fr);gap:14px}.item .t{font-size:19px}
ol.arch li{grid-template-columns:14px minmax(0,1fr)}ol.arch .d{grid-column:1/-1}ol.arch .th{grid-column:2}
.rail{margin:0 -20px 20px}.pn{flex-direction:column}.pn a{max-width:none}.pn a.r{text-align:left;margin-left:0}
}
`;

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

// Each section is one step of the post, like a slide of the video: "2/8" over its heading.
function section(s: any, i: number, total: number, slug: string): string {
  const head = (h: string) => `<span class="step">${i + 1}/${total}</span><h2>${esc(h)}</h2>`;
  const open = `<section class="sec" id="s${i + 1}" data-title="${esc(s.heading)}">`;
  switch (s.kind) {
    case "text":
      return `${open}${head(s.heading)}${(s.paragraphs ?? []).map((p: string) => `<p>${esc(p)}</p>`).join("")}
${s.flow ? `<div class="flow">${s.flow.map((f: any) => `<span class="t-${esc(f.tone)}">${esc(f.label)}</span>`).join('<i aria-hidden="true">→</i>')}</div>` : ""}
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
<div class="grid"><aside class="side" aria-label="Video">${video}</aside><div class="body">${sections.map((x: any, i: number) => section(x, i, total, slug)).join("\n")}
${ex ? `<section class="sec" id="s${total}" data-title="Try it today"><div class="try"><span class="step">${total}/${total}</span><h2>Try it today</h2><p class="min">${esc(ex.title)} · about ${esc(ex.minutes)} minutes</p>${(ex.steps ?? []).length ? `<ol>${ex.steps.map((s: string) => `<li>${esc(s)}</li>`).join("")}</ol>` : ""}${proj ? projectHtml(slug, proj) : ""}</div></section>` : ""}
</div></div>${more}`;
  return page(p.title, body, "", POST_JS + (proj && runnable(proj.b) ? IDE_JS : ""));
}

// ---- Hands-on exercises ----
// A post's "Try it today" can come with a starter project: a small project whose tests fail until
// the reader applies the post's fix. The project (a "bundle", see posts/EXERCISE.md) is either in
// the post itself as exercise.project, or in the GitHub repo as exercises/<folder>/exercise.json,
// found by the post's date through exercises/index.json. The site serves it as a zip download.
const EXERCISE_REPO = env.EXERCISE_REPO ?? "kokonumbawan23/daily-engineering-insights";
const EXERCISE_BASE = (env.EXERCISE_BASE ?? `https://raw.githubusercontent.com/${EXERCISE_REPO}/main/exercises`).replace(/\/$/, "");
const EXERCISE_DIR = env.EXERCISE_DIR; // local folder instead of GitHub, for previews
// Online runner (optional): when RUNNER_URL and RUNNER_TOKEN are set, Maven exercises get a code
// editor and a "Run the tests" button. The site passes the reader's edits, with the trusted bundle,
// to the runner service over Railway's private network (see runner/README.md). Unset: no editor.
const RUNNER_URL = (env.RUNNER_URL ?? "").replace(/\/$/, "");
const RUNNER_TOKEN = env.RUNNER_TOKEN ?? "";
// The editor script (CodeMirror, built from site/editor into site/static/editor.js), fetched once
// from the repository like the fonts, or read from STATIC_DIR for local previews.
const STATIC_BASE = env.STATIC_BASE ?? `https://raw.githubusercontent.com/${env.EXERCISE_REPO ?? "kokonumbawan23/daily-engineering-insights"}/main/site/static/`;
const STATIC_DIR = env.STATIC_DIR;
const STATIC_FILES: Record<string, string> = { "editor.js": "text/javascript; charset=utf-8" };
const staticCache = new Map<string, Promise<{ raw: Uint8Array; gz: Uint8Array } | null>>();
function staticAsset(name: string) {
  if (!staticCache.has(name)) {
    const load = STATIC_DIR
      ? Bun.file(`${STATIC_DIR}/${name}`).arrayBuffer()
      : fetch(STATIC_BASE + name, { signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.arrayBuffer() : null));
    const p = load
      .then((b) => (b ? { raw: new Uint8Array(b), gz: Bun.gzipSync(new Uint8Array(b)) } : null))
      .catch(() => null)
      .then((x) => {
        if (!x) staticCache.delete(name);
        return x;
      });
    staticCache.set(name, p);
  }
  return staticCache.get(name)!;
}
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

function runnable(b: Bundle): boolean {
  const edit = b.edit ?? [];
  return !!RUNNER_URL && RUNNER_TOKEN.length >= 24 && "pom.xml" in b.files && edit.length > 0 && edit.every((f) => f in b.files);
}

function sameOrigin(req: Request, url: URL): boolean {
  const origin = req.headers.get("origin") ?? req.headers.get("referer") ?? "";
  try {
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? url.host;
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

// Each reader may run the tests 10 times in 5 minutes; the whole site 40 times a minute.
const runHits = new Map<string, number[]>();
function allowRun(ip: string): boolean {
  const now = Date.now();
  const recent = (k: string, ms: number) => (runHits.get(k) ?? []).filter((t) => now - t < ms);
  const mine = recent(ip, 300_000), all = recent("*", 60_000);
  if (mine.length >= 10 || all.length >= 40) return false;
  runHits.set(ip, [...mine, now]);
  runHits.set("*", [...all, now]);
  if (runHits.size > 5000) for (const [k, v] of runHits) if (!v.some((t) => now - t < 300_000)) runHits.delete(k);
  return true;
}

async function runExercise(req: Request, url: URL, slug: string): Promise<Response> {
  const fail = (status: number, error: string) => Response.json({ phase: "error", error }, { status, headers: { "cache-control": "no-store" } });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!sameOrigin(req, url)) return fail(403, "Bad origin");
  if (!/^[a-z0-9-]{3,120}$/.test(slug)) return fail(404, "Not found");
  const p = await readJson(`posts/${slug}.json`);
  const ex = p && (await exerciseFor(p));
  if (!ex || !runnable(ex.b)) return fail(404, "This exercise can't run online.");
  if (Number(req.headers.get("content-length") ?? 0) > 200_000) return fail(413, "Your code is too long to run here.");
  let files: Record<string, string>;
  try {
    files = (await req.json())?.files;
  } catch {
    return fail(400, "The request didn't arrive whole. Try again.");
  }
  const edit = new Set(ex.b.edit ?? []);
  if (!files || typeof files !== "object" || !Object.keys(files).length) return fail(400, "Nothing to run.");
  for (const [f, t] of Object.entries(files)) {
    if (!edit.has(f) || typeof t !== "string" || t.length > 60_000) return fail(400, `${f} can't be changed in this exercise.`);
  }
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("x-real-ip") || "local";
  if (!allowRun(ip)) return fail(429, "You've run the tests a lot in the last few minutes. Wait a minute, then try again.");
  try {
    const r = await fetch(`${RUNNER_URL}/run`, {
      method: "POST",
      headers: { authorization: `Bearer ${RUNNER_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ bundle: ex.b, files }),
      signal: AbortSignal.timeout(120_000),
    });
    if (r.status === 429) return fail(503, "The runner is busy with someone else's tests. Try again in a few seconds.");
    if (!r.ok && r.status !== 500) {
      console.error("runner", r.status, (await r.text()).slice(0, 300));
      return fail(502, "The runner couldn't take this run. Try again in a moment.");
    }
    return Response.json(await r.json(), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    console.error("runner unreachable", String(e));
    return fail(502, "The runner isn't available right now. You can still download the starter and run it on your machine.");
  }
}

function filesHtml(files: Record<string, string>, open = false): string {
  return fileOrder(Object.keys(files))
    .map((f) => `<details class="f"${open ? " open" : ""}><summary>${esc(f)}</summary><pre tabindex="0">${esc(files[f])}</pre></details>`)
    .join("");
}

// The in-page editor: the files the reader may change, then the tests (read-only), as tabs.
// Plain text areas first; site/static/editor.js upgrades them to CodeMirror when it loads.
function ideHtml(slug: string, b: Bundle): string {
  const edit = b.edit ?? [];
  const tests = fileOrder(Object.keys(b.files)).filter((f) => f.startsWith("src/test/") && f.endsWith(".java") && !edit.includes(f));
  const list = [...edit.map((f) => [f, true] as const), ...tests.map((f) => [f, false] as const)];
  const tabs = list
    .map(([f, ed], i) => `<button type="button" role="tab" id="ide-t${i}" aria-controls="ide-f${i}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${esc(f.split("/").pop())}<span class="tag${ed ? "" : " ro"}">${ed ? "edit" : "read-only"}</span></button>`)
    .join("");
  const panes = list
    .map(([f, ed], i) => `<div class="ide-file" id="ide-f${i}" role="tabpanel" aria-labelledby="ide-t${i}" data-path="${esc(f)}" data-edit="${ed ? 1 : 0}"${i ? " hidden" : ""}><textarea spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off" aria-label="${esc(f.split("/").pop())}${ed ? "" : " (read-only)"}"${ed ? "" : " readonly"}>${esc(b.files[f])}</textarea></div>`)
    .join("");
  return `<div class="ide" data-slug="${esc(slug)}"><div class="ide-tabs" role="tablist" aria-label="Files">${tabs}</div>${panes}
<div class="ide-actions"><button type="button" class="btn ide-run">Run the tests</button><button type="button" class="ide-reset">Reset my changes</button><span class="ide-status" role="status"></span></div>
<div class="ide-out"></div></div>`;
}

function projectHtml(slug: string, ex: Exercise): string {
  const b = ex.b;
  if (runnable(b)) return projectRunHtml(slug, ex);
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

function projectRunHtml(slug: string, ex: Exercise): string {
  const b = ex.b;
  const edit = (b.edit ?? []).map((f) => `<code>${esc(f.split("/").pop())}</code>`).join(", ");
  const meta = [b.minutes ? `about ${esc(b.minutes)} minutes` : "", b.stack ? esc(b.stack) : ""].filter(Boolean).join(" · ");
  const gh = ex.folder ? ` <a href="https://github.com/${esc(EXERCISE_REPO)}/tree/main/exercises/${esc(ex.folder)}/starter">View it on GitHub</a>` : "";
  const nFiles = Object.keys(b.files).length;
  return `<div class="proj"><h3>${esc(b.title)}</h3>${meta ? `<p class="pmeta">${meta}</p>` : ""}
<p>Change ${edit} below and run the tests right here, nothing to install.${b.expect ? ` <b>${esc(b.expect)}.</b>` : ""} The tests are read-only.</p>
${ideHtml(slug, b)}
<p class="alt">Prefer your own IDE? <a href="/x/${esc(slug)}/starter.zip" download>Download the starter (.zip)</a> and run <code>${esc(b.run)}</code>.${gh}</p>
<details><summary>Browse all ${nFiles} files</summary>${filesHtml(b.files)}</details>
<details class="sol"><summary>Show the solution</summary><p>Give it a real try first: the failing tests are the lesson. The solution changes ${Object.keys(b.solution).length === 1 ? "one file" : `${Object.keys(b.solution).length} files`}. <a href="/x/${esc(slug)}/solved.zip" download>Download the solved project</a></p>${filesHtml(b.solution, true)}</details></div>`;
}

const IDE_JS = `(()=>{const ide=document.querySelector('.ide');if(!ide)return;
const slug=ide.dataset.slug,panes=[...ide.querySelectorAll('.ide-file')],tabs=[...ide.querySelectorAll('[role=tab]')];
const runBtn=ide.querySelector('.ide-run'),resetBtn=ide.querySelector('.ide-reset'),status=ide.querySelector('.ide-status'),out=ide.querySelector('.ide-out');
const key=p=>'insight-ex:'+slug+':'+p,h={};
const store=(p,v)=>{try{localStorage.setItem(key(p),v)}catch(e){}};
panes.forEach(f=>{const ta=f.querySelector('textarea'),p=f.dataset.path,ed=f.dataset.edit==='1';
 let saved=null;try{saved=ed?localStorage.getItem(key(p)):null}catch(e){}
 if(saved!=null)ta.value=saved;
 h[p]={ed,orig:ta.defaultValue,get:()=>ta.value,set:v=>{ta.value=v}};
 if(ed){ta.addEventListener('input',()=>store(p,ta.value));
  ta.addEventListener('keydown',e=>{if(e.key==='Tab'&&!e.shiftKey){e.preventDefault();ta.setRangeText('    ',ta.selectionStart,ta.selectionEnd,'end');store(p,ta.value)}})}});
function pick(t,focus){tabs.forEach(x=>{const on=x===t;x.setAttribute('aria-selected',on);x.tabIndex=on?0:-1;document.getElementById(x.getAttribute('aria-controls')).hidden=!on});if(focus)t.focus()}
tabs.forEach((t,i)=>{t.addEventListener('click',()=>pick(t));t.addEventListener('keydown',e=>{const d=e.key==='ArrowRight'?1:e.key==='ArrowLeft'?-1:0;if(d){e.preventDefault();pick(tabs[(i+d+tabs.length)%tabs.length],true)}})});
function upgrade(){const E=window.InsightEditor;if(!E)return;panes.forEach(f=>{const ta=f.querySelector('textarea'),p=f.dataset.path,ed=h[p].ed;
 const box=document.createElement('div');box.className='cm';f.insertBefore(box,ta);ta.hidden=true;
 const x=E.create(box,{doc:ta.value,readOnly:!ed,label:p.split('/').pop()+(ed?'':' (read-only)'),onChange:v=>{ta.value=v;if(ed)store(p,v)}});
 h[p].get=x.get;h[p].set=v=>{x.set(v);ta.value=v}});ide.classList.add('rich')}
if(window.InsightEditor)upgrade();else{addEventListener('insight-editor-ready',upgrade,{once:true});const s=document.createElement('script');s.src='/static/editor.js';s.async=true;document.head.appendChild(s)}
const el=(t,c,txt)=>{const e=document.createElement(t);if(c)e.className=c;if(txt!=null)e.textContent=txt;return e};
resetBtn.addEventListener('click',()=>{if(!confirm('Put the starter code back? Your changes will be lost.'))return;Object.entries(h).forEach(([p,x])=>{if(x.ed){x.set(x.orig);try{localStorage.removeItem(key(p))}catch(e){}}});out.replaceChildren();status.textContent='Back to the starter code.'});
function show(j,code){out.replaceChildren();
 if(j.phase==='test'){const n=j.tests.length,ok=j.passed,all=n>0&&ok===n&&!j.failed;
  const head=el('div','ide-sum'+(all?' win':''));head.append(el('b',null,all?'All '+n+' tests pass.':ok+' of '+n+' tests pass.'),el('span',null,all?' Nice work. Compare with the solution below.':' Open a failing test to see why.'));
  const bar=el('div','ide-bar');const fill=el('i');fill.style.width=(n?Math.round(100*ok/n):0)+'%';bar.append(fill);out.append(head,bar);
  if(j.error)out.append(el('p','ide-err',j.error));
  const ul=el('ul','ide-tests');j.tests.forEach(t=>{const li=el('li',t.status==='passed'?'ok':'bad');const mark=el('span','mk',t.status==='passed'?'✓':'✗');mark.setAttribute('aria-label',t.status);
   if(t.status==='passed'||!t.message){li.append(mark,el('span',null,t.name))}else{const d=el('details');const s=el('summary');s.append(mark,el('span',null,t.name));d.append(s,el('pre',null,t.message));li.append(d)}ul.append(li)});out.append(ul);
  (j.broken||[]).forEach(b=>out.append(el('pre','ide-pre',b.name+': '+b.message)));
  if(j.log){const d=el('details','ide-log');d.append(el('summary',null,'Output'),el('pre',null,j.log));out.append(d)}
  status.textContent=all?'All tests pass':ok+' of '+n+' pass';}
 else if(j.phase==='compile'){out.append(el('div','ide-sum bad',"It doesn't compile yet."),el('pre','ide-pre',j.errors||''));status.textContent='Compile error'}
 else if(j.phase==='check'){out.append(el('div','ide-sum bad',"The online runner can't run this code."),el('p',null,'It only allows what the exercise needs: no files, network, processes or reflection. This is about the online runner, not your solution. The same code may run fine on your machine.'),el('pre','ide-pre',j.errors||''));status.textContent='Not allowed here'}
 else{out.append(el('p','ide-err',j.error||'Something went wrong. Try again.'));status.textContent=''}}
runBtn.addEventListener('click',async()=>{const files={};Object.entries(h).forEach(([p,x])=>{if(x.ed)files[p]=x.get()});
 runBtn.disabled=true;const t0=Date.now();status.textContent='Compiling and running the tests…';const tick=setInterval(()=>{status.textContent='Compiling and running the tests… '+Math.round((Date.now()-t0)/1000)+'s'},1000);
 try{const r=await fetch('/x/'+encodeURIComponent(slug)+'/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({files})});
  let j;try{j=await r.json()}catch(e){j={phase:'error',error:'The runner sent back something unexpected. Try again.'}}show(j,r.status)}
 catch(e){show({phase:'error',error:"Couldn't reach the site. Check your connection and try again."})}
 finally{clearInterval(tick);runBtn.disabled=false}});
})();`;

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
  if (!sameOrigin(req, url)) return new Response("Bad origin", { status: 403 });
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
    const rm = url.pathname.match(/^\/x\/([^/]+)\/run$/);
    if (rm) return runExercise(req, url, rm[1]);
    if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    if (CONTENT_DIR && url.pathname.startsWith("/local/media/")) {
      const name = url.pathname.slice("/local/media/".length);
      if (!/^[a-z0-9-]+\.(mp4|jpe?g|png)$/.test(name)) return new Response("Not found", { status: 404 });
      const f = Bun.file(`${CONTENT_DIR}/media/${name}`);
      return (await f.exists()) ? new Response(f) : new Response("Not found", { status: 404 });
    }
    const sm = url.pathname.match(/^\/static\/([a-z0-9.-]+)$/);
    if (sm && STATIC_FILES[sm[1]]) {
      const a = await staticAsset(sm[1]);
      if (!a) return new Response("Not found", { status: 404 });
      const gz = (req.headers.get("accept-encoding") ?? "").includes("gzip");
      return new Response(gz ? a.gz : a.raw, {
        headers: { "content-type": STATIC_FILES[sm[1]], "cache-control": "private, max-age=86400", vary: "accept-encoding", ...(gz ? { "content-encoding": "gzip" } : {}) },
      });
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
