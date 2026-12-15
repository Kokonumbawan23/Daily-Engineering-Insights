"""Exercise runner: compiles a reader's edits into an exercise's starter project and runs its tests.

POST /run   Authorization: Bearer <RUNNER_TOKEN>
            {"bundle": {...exercise.json...}, "files": {"src/main/java/.../TopUpService.java": "..."}}
         -> {"phase": "test"|"compile"|"check"|"error", "tests": [...], "passed": n, "failed": n, ...}
GET  /healthz

Only the site calls this, over Railway's private network, with a shared token. Readers never
reach it directly. Each run:
  1. accepts only the files the exercise lets readers edit (bundle["edit"]), size-limited;
  2. compiles with javac (annotation processing off) as an unprivileged user;
  3. checks the compiled classes against the exercise's own trusted code (bytecheck.py);
  4. runs the tests with JUnit as an unprivileged user, without network where the host allows it,
     with a clean environment, a memory cap and a time limit; then deletes everything.
One run at a time. Dependencies are resolved once per pom.xml, from the trusted bundle only.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import resource
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import bytecheck

HERE = Path(__file__).resolve().parent
CACHE = Path(os.environ.get("RUNNER_CACHE", "/var/cache/insight-runner"))
TOKEN = os.environ.get("RUNNER_TOKEN", "")
PORT = int(os.environ.get("PORT", "8080"))
RUN_SECONDS = int(os.environ.get("RUN_SECONDS", "40"))
COMPILE_SECONDS = int(os.environ.get("COMPILE_SECONDS", "40"))
HEAP = os.environ.get("RUN_HEAP", "384m")
MAX_FILE = 60_000
WORK = Path(os.environ.get("RUNNER_WORK", "/srv/insight-runs"))  # not under /tmp: /tmp is swept after each run
SANDBOX_UID = int(os.environ.get("SANDBOX_UID", "65534"))
PATH_RE = re.compile(r"^(?!/)(?!.*\.\.)[A-Za-z0-9._@+-]+(/[A-Za-z0-9._@+-]+)*$")

run_lock = threading.Lock()
prep_lock = threading.Lock()


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# ---- Sandbox ----

def _probe(cmd: list[str]) -> bool:
    try:
        return subprocess.run(cmd, capture_output=True, timeout=10).returncode == 0
    except Exception:
        return False


IS_ROOT = os.geteuid() == 0
DROP = [shutil.which("setpriv") or "setpriv", f"--reuid={SANDBOX_UID}", f"--regid={SANDBOX_UID}", "--clear-groups", "--inh-caps=-all"] if IS_ROOT else []
# A fresh network namespace has only a loopback device that is down: no way out.
UNSHARE = shutil.which("unshare") or "unshare"
NO_NET = [UNSHARE, "--user", "--map-root-user", "--net"] if _probe(DROP + [UNSHARE, "--user", "--map-root-user", "--net", "true"]) else []
log("sandbox", {"drop_user": bool(DROP), "no_network": bool(NO_NET)})


def _limits():
    os.setsid()
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (32 << 20, 32 << 20))
    resource.setrlimit(resource.RLIMIT_NOFILE, (512, 512))
    resource.setrlimit(resource.RLIMIT_CPU, (120, 120))
    if IS_ROOT:  # per-user limit: only meaningful for the sandbox user
        resource.setrlimit(resource.RLIMIT_NPROC, (400, 400))


JAVA = os.path.realpath(shutil.which("java") or "/usr/bin/java")
JAVAC = os.path.realpath(shutil.which("javac") or "/usr/bin/javac")
# The test JVM gets no Java compiler (H2 can compile Java source given in SQL) and no javac on PATH.
TEST_MODULES = "java.se,jdk.unsupported,jdk.attach,jdk.crypto.ec,jdk.localedata,jdk.charsets,jdk.zipfs,jdk.management"


def sandboxed(cmd: list[str], cwd: Path, seconds: int) -> tuple[int, str, bool]:
    """Runs cmd as the sandbox user with a clean environment. Returns (code, output, timed_out)."""
    env = {"PATH": "/nonexistent", "HOME": str(cwd), "LANG": "C.UTF-8", "TMPDIR": str(cwd / "tmp")}
    if os.environ.get("JAVA_HOME"):
        env["JAVA_HOME"] = os.environ["JAVA_HOME"]
    p = subprocess.Popen(DROP + NO_NET + cmd, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                         stdin=subprocess.DEVNULL, preexec_fn=_limits)
    out = bytearray()
    timed_out = False

    def reader():
        while True:
            chunk = p.stdout.read(65536)
            if not chunk:
                break
            if len(out) < 2_000_000:
                out.extend(chunk)

    t = threading.Thread(target=reader, daemon=True)
    t.start()
    try:
        p.wait(timeout=seconds)
    except subprocess.TimeoutExpired:
        timed_out = True
    finally:
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        p.wait()
        t.join(timeout=5)
    if IS_ROOT:  # anything the sandbox user left running (it can't outlive the run)
        subprocess.run(["pkill", "-KILL", "-u", str(SANDBOX_UID)], capture_output=True)
        # and anything it wrote outside the run's folder
        subprocess.run(["find", "/tmp", "/var/tmp", "/dev/shm", "-xdev", "-user", str(SANDBOX_UID), "-delete"], capture_output=True)
    return p.returncode, out.decode("utf-8", "replace"), timed_out


# ---- Preparing an exercise (trusted input only) ----

HARNESS = sorted((HERE / "harness").rglob("*")) if (HERE / "harness").exists() else []
HARNESS_HASH = hashlib.sha256(b"".join(p.read_bytes() for p in HARNESS if p.is_file())).hexdigest()


def build_key(bundle: dict) -> str:
    return hashlib.sha256((bundle["files"].get("pom.xml", "") + HARNESS_HASH).encode()).hexdigest()[:20]


def write_tree(root: Path, files: dict[str, str]):
    for rel, text in files.items():
        f = root / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(text, encoding="utf-8")


def prepare(bundle: dict) -> Path:
    """Resolves the project's test classpath (with network, from the trusted pom.xml) and compiles
    the test harness against it. Cached per pom.xml."""
    key = build_key(bundle)
    d = CACHE / "deps" / key
    if (d / "ready").exists():
        return d
    with prep_lock:
        if (d / "ready").exists():
            return d
        if d.exists():
            shutil.rmtree(d)
        d.mkdir(parents=True)
        work = Path(tempfile.mkdtemp(prefix="prep-"))
        try:
            (work / "pom.xml").write_text(bundle["files"]["pom.xml"], encoding="utf-8")
            mvn = ["mvn", "-q", "-B", "-Dmaven.repo.local=" + str(CACHE / "m2")]
            r = subprocess.run(mvn + ["dependency:build-classpath", f"-Dmdep.outputFile={d / 'cp.txt'}", "-Dmdep.includeScope=test"],
                               cwd=work, capture_output=True, text=True, timeout=600)
            if r.returncode != 0:
                raise RuntimeError("couldn't resolve the project's dependencies:\n" + r.stdout[-3000:] + r.stderr[-2000:])
            cp = (d / "cp.txt").read_text().strip().split(os.pathsep)
            # JUnit's launcher, at the same version as the project's JUnit Platform.
            eng = next((Path(p).name for p in cp if re.match(r"junit-platform-engine-[\d.]+(-[\w.]+)?\.jar$", Path(p).name)), None)
            if not eng:
                raise RuntimeError("the project has no JUnit Platform on its test classpath")
            ver = eng[len("junit-platform-engine-"):-len(".jar")]
            r = subprocess.run(mvn + ["dependency:copy", f"-Dartifact=org.junit.platform:junit-platform-launcher:{ver}",
                                      f"-DoutputDirectory={d}"], cwd=work, capture_output=True, text=True, timeout=300)
            if r.returncode != 0:
                raise RuntimeError("couldn't fetch the JUnit launcher:\n" + r.stdout[-3000:])
            cp.append(str(d / f"junit-platform-launcher-{ver}.jar"))
            (d / "cp.txt").write_text(os.pathsep.join(cp))
            (d / "harness").mkdir()
            # The SQL guard plugs into Spring Boot; a plain Java exercise gets only the test launcher.
            # (H2's own allowedClasses limit and the sandbox still apply to both.)
            spring = any(re.match(r"spring-boot-autoconfigure-[\d.]+.*\.jar$", Path(p).name) for p in cp)
            srcs = [p for p in (HERE / "harness").glob("*.java") if spring or p.name != "RunnerSqlGuard.java"]
            r = subprocess.run(["javac", "-proc:none", "-d", str(d / "harness"), "-cp", os.pathsep.join(cp)]
                               + [str(p) for p in srcs], capture_output=True, text=True, timeout=120)
            if r.returncode != 0:
                raise RuntimeError("harness didn't compile:\n" + r.stdout + r.stderr)
            if spring:
                shutil.copytree(HERE / "harness" / "META-INF", d / "harness" / "META-INF")
            log("prepared", key[:12], {"spring": spring, "jars": len(cp)})
            # Everything here must be readable by the sandbox user.
            for p in [d, CACHE / "m2"]:
                subprocess.run(["chmod", "-R", "a+rX", str(p)], check=False)
            (d / "ready").write_text("ok")
            return d
        finally:
            shutil.rmtree(work, ignore_errors=True)


def sources(root: Path, sub: str) -> list[str]:
    base = root / sub
    return sorted(str(p.relative_to(root)) for p in base.rglob("*.java")) if base.exists() else []


def compile_tree(root: Path, cp: str, test: bool) -> tuple[bool, str]:
    (root / "tmp").mkdir(exist_ok=True)
    main = sources(root, "src/main/java")
    cmd = [JAVAC, "-J-Djava.io.tmpdir=tmp", "-proc:none", "-parameters", "-encoding", "UTF-8", "-Xmaxerrs", "30", "-d", "out/main", "-cp", cp] + main
    code, out, to = sandboxed(cmd, root, COMPILE_SECONDS)
    if code != 0 or to:
        return False, out if not to else "The compiler took too long."
    if test:
        tests = sources(root, "src/test/java")
        cmd = [JAVAC, "-J-Djava.io.tmpdir=tmp", "-proc:none", "-parameters", "-encoding", "UTF-8", "-Xmaxerrs", "30", "-d", "out/test",
               "-cp", "out/main" + os.pathsep + cp] + tests
        code, out, to = sandboxed(cmd, root, COMPILE_SECONDS)
        if code != 0 or to:
            return False, out if not to else "The compiler took too long."
    return True, ""


def policy_for(bundle: dict, cp: str) -> bytecheck.Policy:
    """What the exercise's own code uses: the starter and the solution, compiled."""
    key = hashlib.sha256(json.dumps([bundle["files"], bundle["solution"]], sort_keys=True).encode()).hexdigest()[:20]
    f = CACHE / "policy" / f"{key}.json"
    if f.exists():
        j = json.loads(f.read_text())
        return bytecheck.Policy(set(j["packages"]), {tuple(m) for m in j["members"]})
    class_files: list[Path] = []
    work = Path(tempfile.mkdtemp(prefix="base-", dir=WORK))
    os.chmod(work, 0o777)
    try:
        for name, files in (("starter", bundle["files"]), ("solution", {**bundle["files"], **bundle["solution"]})):
            root = work / name
            write_tree(root, files)
            subprocess.run(["chmod", "-R", "a+rwX", str(root)], check=False)
            ok, out = compile_tree(root, cp, test=False)
            if not ok:
                raise RuntimeError(f"the exercise's {name} doesn't compile:\n{out[-2000:]}")
            class_files += list((root / "out/main").rglob("*.class"))
        pol = bytecheck.baseline(class_files)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(json.dumps({"packages": sorted(pol.packages), "members": sorted(pol.members)}))
    return pol


# ---- One run ----

def clean_compiler_output(out: str) -> str:
    out = re.sub(r"(?m)^Picked up JAVA_TOOL_OPTIONS.*\n?", "", out)
    return out.strip()[-6000:]


def test_package(root: Path) -> str:
    pkgs = []
    for f in (root / "src/test/java").rglob("*.java"):
        m = re.search(r"(?m)^\s*package\s+([\w.]+)\s*;", f.read_text(encoding="utf-8", errors="replace"))
        pkgs.append(m.group(1) if m else "")
    if not pkgs:
        return ""
    common = os.path.commonprefix([p.split(".") for p in pkgs])
    return ".".join(common)


def run(bundle: dict, edits: dict[str, str]) -> dict:
    started = time.monotonic()
    WORK.mkdir(parents=True, exist_ok=True)
    os.chmod(WORK, 0o711)
    cache = prepare(bundle)
    cp = (cache / "cp.txt").read_text()
    pol = policy_for(bundle, cp)

    root = Path(tempfile.mkdtemp(prefix="run-", dir=WORK))
    os.chmod(root, 0o777)
    try:
        write_tree(root, {**bundle["files"], **edits})
        subprocess.run(["chmod", "-R", "a+rwX", str(root)], check=False)
        ok, out = compile_tree(root, cp, test=True)
        if not ok:
            return {"phase": "compile", "errors": clean_compiler_output(out), "ms": int((time.monotonic() - started) * 1000)}

        # Check every class the reader's files produced (and the rest of main, which must match the starter).
        edited_tests = any(e.startswith("src/test/") for e in edits)
        found: list[str] = []
        for d in ["out/main"] + (["out/test"] if edited_tests else []):
            for cf in sorted((root / d).rglob("*.class")):
                info = bytecheck.parse_class(cf.read_bytes())
                for p in bytecheck.problems(info, pol):
                    found.append(f"{info.name.rsplit('/', 1)[-1].replace('$', '.')} {p}")
        if found:
            return {"phase": "check", "errors": "\n".join(dict.fromkeys(found)),
                    "ms": int((time.monotonic() - started) * 1000)}

        res = root / "src/main/resources"
        tres = root / "src/test/resources"
        classpath = os.pathsep.join(
            [str(root / "out/test")] + ([str(tres)] if tres.exists() else []) + [str(root / "out/main")]
            + ([str(res)] if res.exists() else []) + [cp, str(cache / "harness")])
        nonce = secrets.token_hex(12)
        cmd = [JAVA, "--limit-modules", TEST_MODULES, "-Djava.io.tmpdir=tmp", f"-Xmx{HEAP}", "-Xss1m", "-XX:+UseSerialGC", "-XX:TieredStopAtLevel=1", "-XX:-UsePerfData",
               "-Djava.awt.headless=true",
               # A dead SOCKS proxy: Java sockets go nowhere even where the host can't take network away.
               "-DsocksProxyHost=127.0.0.1", "-DsocksProxyPort=9",
               # H2 may only load classes from the exercise itself (CREATE ALIAS, triggers, Java objects).
               "-Dh2.allowedClasses=" + test_package(root) + ".*",
               "-Dspring.main.banner-mode=off", "-Dlogging.level.root=WARN",
               "-cp", classpath, "RunTests", nonce, test_package(root)]
        code, out, timed_out = sandboxed(cmd, root, RUN_SECONDS)
        tests, log_lines, done = [], [], False
        for line in out.splitlines():
            if line.startswith(f"@@RESULT-{nonce} "):
                try:
                    tests.append(json.loads(line.split(" ", 1)[1]))
                except ValueError:
                    pass
            elif line == f"@@DONE-{nonce}":
                done = True
            elif not line.startswith("Picked up JAVA_TOOL_OPTIONS"):
                log_lines.append(line)
        def order(t):  # "1. ...", "2. ..." in number order, the rest by name
            m = re.match(r"\s*(\d+)", t["name"])
            return (int(m.group(1)) if m else 10**6, t["name"])
        leaf = sorted((t for t in tests if not t.get("container")), key=order)
        broken = [t for t in tests if t.get("container")]  # a class that couldn't start (e.g. Spring context failed)
        result = {
            "phase": "test",
            "tests": [{"name": t["name"], "status": t["status"], "message": t.get("message", "")} for t in leaf],
            "broken": [{"name": t["name"], "message": t.get("message", "")} for t in broken],
            "passed": sum(t["status"] == "passed" for t in leaf),
            "failed": sum(t["status"] != "passed" for t in leaf) + len(broken),
            "finished": done and not timed_out,
            "log": "\n".join(log_lines[-80:])[-8000:],
            "ms": int((time.monotonic() - started) * 1000),
        }
        if timed_out:
            result["error"] = f"The tests were stopped after {RUN_SECONDS} seconds. Look for a loop or a wait that never ends."
        elif not done:
            result["error"] = "The test run stopped before it finished (it may have run out of memory)."
        return result
    finally:
        shutil.rmtree(root, ignore_errors=True)


def validate(body: dict) -> tuple[dict, dict]:
    b = body.get("bundle")
    edits = body.get("files")
    if not isinstance(b, dict) or not isinstance(b.get("files"), dict) or not isinstance(b.get("solution"), dict):
        raise ValueError("bad bundle")
    if "pom.xml" not in b["files"]:
        raise ValueError("only Maven exercises can run here")
    for k in ("files", "solution"):
        for p, t in b[k].items():
            if not PATH_RE.match(p) or not isinstance(t, str):
                raise ValueError("bad path in bundle")
    allowed = set(b.get("edit") or [])
    if not isinstance(edits, dict) or not edits:
        raise ValueError("no files to run")
    for p, t in edits.items():
        if p not in allowed:
            raise ValueError(f"{p} can't be changed in this exercise")
        if not isinstance(t, str) or len(t) > MAX_FILE:
            raise ValueError(f"{p} is too long")
    return b, edits


class Handler(BaseHTTPRequestHandler):
    server_version = "insight-runner"

    def log_message(self, fmt, *args):
        log("%s %s" % (self.address_string(), fmt % args))

    def send(self, code: int, obj: dict):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/healthz":
            return self.send(200, {"ok": True, "no_network": bool(NO_NET), "drop_user": bool(DROP)})
        self.send(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/run":
            return self.send(404, {"error": "not found"})
        auth = self.headers.get("authorization", "")
        if len(TOKEN) < 24 or not secrets.compare_digest(auth, f"Bearer {TOKEN}"):
            return self.send(401, {"error": "unauthorized"})
        n = int(self.headers.get("content-length") or 0)
        if n <= 0 or n > 1_000_000:
            return self.send(413, {"error": "too large"})
        try:
            b, edits = validate(json.loads(self.rfile.read(n)))
        except (ValueError, json.JSONDecodeError) as e:
            return self.send(400, {"error": str(e)})
        if not run_lock.acquire(timeout=25):
            return self.send(429, {"error": "busy"})
        try:
            return self.send(200, run(b, edits))
        except Exception as e:  # noqa: BLE001
            log("run failed", repr(e))
            return self.send(500, {"phase": "error", "error": "The runner couldn't run this exercise."})
        finally:
            run_lock.release()


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "once":
        # Local use: python3 runner.py once exercise.json [edited-file ...] (edited files replace the starter's)
        bundle = json.loads(Path(sys.argv[2]).read_text())
        edits = {}
        for spec in sys.argv[3:]:
            rel, path = spec.split("=", 1)
            edits[rel] = Path(path).read_text()
        print(json.dumps(run(bundle, edits or {e: bundle["files"][e] for e in bundle["edit"]}), indent=1))
        sys.exit(0)
    CACHE.mkdir(parents=True, exist_ok=True)
    import socket

    class Server(ThreadingHTTPServer):
        # Railway's private network is IPv6, so listen on "::" (dual stack) where the host has IPv6.
        address_family = socket.AF_INET6 if socket.has_ipv6 else socket.AF_INET

    try:
        server = Server(("::" if Server.address_family == socket.AF_INET6 else "0.0.0.0", PORT), Handler)
    except OSError:
        Server.address_family = socket.AF_INET
        server = Server(("0.0.0.0", PORT), Handler)
    log("runner listening", PORT)
    server.serve_forever()
