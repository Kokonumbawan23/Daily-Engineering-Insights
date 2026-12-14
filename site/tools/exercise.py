#!/usr/bin/env python3
"""Hands-on exercises for insight posts: pack them for the site, and check that they work.

An exercise is a small project whose tests fail until the reader applies the post's fix.
It is stored as one JSON "bundle" (format in site/posts/EXERCISE.md):

  {"format": 1, "title", "minutes", "stack", "run", "expect", "edit": [...],
   "files":    {"<path>": "<text>", ...},   # the starter project, tests failing
   "solution": {"<path>": "<text>", ...}}   # files that replace starter files to make them pass

A bundle can live in two places, and the site looks in both:
  - inside the post, as post["exercise"]["project"]
  - in this repository, as exercises/<date>-<topic>/exercise.json, listed in exercises/index.json

Usage:
  python3 exercise.py pack  exercises/<folder>        # starter/ + solution/ + exercise.meta.json
                                                      # -> exercise.json, and refresh index.json
  python3 exercise.py check exercises/<folder>        # or a bundle .json, or a post .json
  python3 exercise.py check-all exercises             # every folder listed in index.json
  python3 exercise.py attach <folder> post.json       # check a folder, then put it in the post
                                                      # as exercise.project (the daily routine)

"check" copies the starter to a temporary folder and runs the bundle's "run" command twice:
it must FAIL on the starter and PASS once the solution files are copied over it.
Exit codes: 0 checked and fine, 1 the exercise is broken, 2 it could not be run here
(for example Maven or Java is missing, or the build couldn't download dependencies).
Needs only the Python standard library, plus whatever the "run" command needs.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

MAX_FILES = 60
MAX_BYTES = 300_000
PATH_RE = re.compile(r"^(?!/)(?!.*\.\.)[A-Za-z0-9._@+-]+(/[A-Za-z0-9._@+-]+)*$")
META_KEYS = ("title", "minutes", "stack", "run", "expect", "edit", "date")
SKIP_DIRS = {"target", "build", ".gradle", ".idea", "node_modules", ".mvn-cache", "out"}
# Output that means the build tool could not get going, rather than tests failing.
CANT_RUN = re.compile(
    r"Could not (resolve|transfer) (dependencies|artifact)|Non-resolvable parent POM|"
    r"Unknown host|Network is unreachable|UnknownHostException|invalid target release|"
    r"release version \d+ not supported|Unsupported class file major version",
    re.I,
)


def problems(bundle):
    """Return a list of reasons the bundle is malformed (empty when it is fine)."""
    out = []
    if not isinstance(bundle, dict):
        return ["bundle is not an object"]
    for key in ("title", "run", "files", "solution"):
        if not bundle.get(key):
            out.append(f"missing {key}")
    files, solution = bundle.get("files") or {}, bundle.get("solution") or {}
    if not isinstance(files, dict) or not isinstance(solution, dict):
        return out + ["files and solution must be objects of path -> text"]
    paths = list(files) + list(solution)
    if len(paths) > MAX_FILES:
        out.append(f"too many files ({len(paths)} > {MAX_FILES})")
    size = sum(len(str(v).encode()) for v in list(files.values()) + list(solution.values()))
    if size > MAX_BYTES:
        out.append(f"too big ({size} bytes > {MAX_BYTES})")
    for p in paths:
        if not PATH_RE.match(p):
            out.append(f"bad path {p!r}")
    for p, v in list(files.items()) + list(solution.items()):
        if not isinstance(v, str):
            out.append(f"{p} is not text")
    if not any(re.search(r"(^|/)(src/test/|test_|tests?/)|Test\.java$|\.test\.ts$|_test\.go$", p) for p in files):
        out.append("starter has no test file")
    for p in bundle.get("edit") or []:
        if p not in files:
            out.append(f"edit names {p}, which isn't in the starter")
    return out


def read_tree(root):
    files = {}
    for d, dirs, names in os.walk(root):
        dirs[:] = sorted(x for x in dirs if x not in SKIP_DIRS and not x.startswith("."))
        for n in sorted(names):
            full = os.path.join(d, n)
            rel = os.path.relpath(full, root).replace(os.sep, "/")
            with open(full, encoding="utf-8") as fh:
                files[rel] = fh.read()
    return files


def pack(folder):
    folder = folder.rstrip("/")
    meta = json.load(open(os.path.join(folder, "exercise.meta.json"), encoding="utf-8"))
    bundle = {"format": 1, **{k: meta[k] for k in META_KEYS if k in meta}}
    bundle["files"] = read_tree(os.path.join(folder, "starter"))
    bundle["solution"] = read_tree(os.path.join(folder, "solution"))
    bad = problems(bundle)
    if bad:
        sys.exit("cannot pack: " + "; ".join(bad))
    out = os.path.join(folder, "exercise.json")
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(bundle, fh, ensure_ascii=False, indent=1)
        fh.write("\n")
    print(f"wrote {out} ({len(bundle['files'])} starter files, {len(bundle['solution'])} solution files)")
    write_index(os.path.dirname(os.path.abspath(folder)))


def write_index(root):
    """exercises/index.json: newest first, {date, folder, title, minutes, stack}."""
    entries = []
    for name in sorted(os.listdir(root)):
        path = os.path.join(root, name, "exercise.json")
        if os.path.isfile(path):
            b = json.load(open(path, encoding="utf-8"))
            date = b.get("date") or name[:10]
            entries.append({"date": date, "folder": name, "title": b["title"],
                            "minutes": b.get("minutes"), "stack": b.get("stack")})
    entries.sort(key=lambda e: (e["date"], e["folder"]), reverse=True)
    out = os.path.join(root, "index.json")
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(entries, fh, ensure_ascii=False, indent=1)
        fh.write("\n")
    print(f"wrote {out} ({len(entries)} exercises)")


def load_bundle(target):
    if os.path.isdir(target):
        if os.path.isfile(os.path.join(target, "exercise.meta.json")):
            meta = json.load(open(os.path.join(target, "exercise.meta.json"), encoding="utf-8"))
            return {"format": 1, **{k: meta[k] for k in META_KEYS if k in meta},
                    "files": read_tree(os.path.join(target, "starter")),
                    "solution": read_tree(os.path.join(target, "solution"))}
        return json.load(open(os.path.join(target, "exercise.json"), encoding="utf-8"))
    data = json.load(open(target, encoding="utf-8"))
    if isinstance(data, dict) and "sections" in data:  # a post
        return (data.get("exercise") or {}).get("project")
    return data


def write_files(root, files):
    for rel, text in files.items():
        path = os.path.join(root, *rel.split("/"))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)
        if rel.endswith((".sh", "mvnw", "gradlew")):
            os.chmod(path, 0o755)


def run(cmd, cwd, timeout):
    try:
        p = subprocess.run(cmd, cwd=cwd, shell=True, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return None, "timed out"
    return p.returncode, (p.stdout or "") + (p.stderr or "")


def tail(text, n=15):
    lines = [l for l in text.splitlines() if l.strip()]
    keep = [l for l in lines if re.search(r"^\[ERROR\]   \S|^\[ERROR\] Tests run:|BUILD (SUCCESS|FAILURE)|"
                                         r"COMPILATION ERROR|\.java:\[\d+|error:|FAILED|AssertionError", l)]
    return "\n".join((keep or lines)[-n:])


def check(target, timeout=900):
    """Return (exit_code, message)."""
    bundle = load_bundle(target)
    if not bundle:
        return 1, "no exercise found"
    bad = problems(bundle)
    if bad:
        return 1, "malformed: " + "; ".join(bad)
    tool = bundle["run"].split()[0]
    if tool not in ("./mvnw", "./gradlew") and not shutil.which(tool):
        return 2, f"can't check here: {tool} is not installed"
    with tempfile.TemporaryDirectory(prefix="exercise-") as tmp:
        proj = os.path.join(tmp, "project")
        write_files(proj, bundle["files"])
        code, out = run(bundle["run"], proj, timeout)
        if code is None:
            return 1, "starter build timed out"
        if CANT_RUN.search(out):
            return 2, "can't check here: the build couldn't start\n" + tail(out)
        if code == 0:
            return 1, "broken: the starter's tests already pass, so there is nothing to fix"
        if re.search(r"COMPILATION ERROR|cannot find symbol|error: ", out) and "Tests run" not in out:
            return 1, "broken: the starter doesn't compile\n" + tail(out)
        starter_fail = tail(out, 8)
        write_files(proj, bundle["solution"])
        code, out = run(bundle["run"], proj, timeout)
        if code is None:
            return 1, "solution build timed out"
        if code != 0:
            return 1, "broken: the solution doesn't pass the tests\n" + tail(out)
    return 0, "ok: the starter fails and the solution passes\n" + starter_fail


def attach(folder, post_path):
    """Check the exercise in folder; if it works, store it in the post as exercise.project.

    The post is only changed when the check passes, so a broken or uncheckable exercise never
    reaches the site: the post keeps its plain "Try it today" steps. Returns (exit_code, message).
    """
    if not os.path.isfile(os.path.join(folder, "exercise.meta.json")):
        return 1, f"no exercise.meta.json in {folder}"
    bundle = load_bundle(folder)
    code, msg = check(folder)
    if code != 0:
        return code, msg + "\npost.json not changed: it keeps its plain exercise steps"
    post = json.load(open(post_path, encoding="utf-8"))
    ex = post.get("exercise") if isinstance(post.get("exercise"), dict) else {}
    ex.setdefault("title", bundle["title"])
    if bundle.get("minutes"):
        ex.setdefault("minutes", bundle["minutes"])
    ex.setdefault("steps", [])
    bundle.setdefault("date", post.get("date"))
    ex["project"] = bundle
    post["exercise"] = ex
    with open(post_path, "w", encoding="utf-8") as fh:
        json.dump(post, fh, ensure_ascii=False, indent=1)
        fh.write("\n")
    return 0, msg + f"\nadded to {post_path} as exercise.project ({len(bundle['files'])} starter files)"


def main(argv):
    if len(argv) < 2 or argv[0] not in ("pack", "check", "check-all", "attach"):
        sys.exit(__doc__)
    cmd, target = argv[0], argv[1]
    if cmd == "attach":
        if len(argv) != 3:
            sys.exit(__doc__)
        code, msg = attach(target, argv[2])
        print(msg)
        return code
    if cmd == "pack":
        pack(target)
        return 0
    if cmd == "check":
        code, msg = check(target)
        print(msg)
        return code
    worst = 0
    index = json.load(open(os.path.join(target, "index.json"), encoding="utf-8"))
    for e in index:
        code, msg = check(os.path.join(target, e["folder"]))
        print(f"== {e['folder']}: {msg}")
        worst = max(worst, code)
        packed = os.path.join(target, e["folder"], "exercise.json")
        if json.load(open(packed, encoding="utf-8")) != load_bundle(os.path.join(target, e["folder"])):
            print(f"== {e['folder']}: exercise.json is out of date; run: exercise.py pack {target}/{e['folder']}")
            worst = max(worst, 1)
    return worst


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
