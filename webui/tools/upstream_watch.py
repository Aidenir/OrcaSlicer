#!/usr/bin/env python3
"""Check that the web UI's ports of upstream code still match the upstream files they were taken from.

Logic that upstream keeps in wxWidgets code is copied into webui/server/ported/ (bucket B in
ROADMAP.md §3). webui/upstream-watch.json lists, for each port, the upstream files it was ported
from and a hash of each as it was when the port was last brought in line. `check` fails when an
upstream file no longer has its recorded hash, so an upstream change to ported logic is noticed and
the port re-synced instead of silently drifting.

`check` also fails when
- a port is missing, or its header does not name each of its upstream files (`Ported from <path>`);
- a file in webui/server/ported/ is not listed;
- an upstream file is not among the paths that start the Web UI workflow, which would let an
  upstream change to it pass without the check running.

Hashes are SHA-256 of the file with CRLF line ends read as LF, so a Windows checkout hashes alike.
A port of a few parts of a large file can watch just those: a source's "regions", a list of
{"from", "to"}, are each taken from the first line containing `from` through the first line after it
that is exactly `to` (trailing white space ignored), and hashed together, so the rest of the file can
change freely. Each source also
records the commit it was hashed at, so `git diff <commit> -- <path>` shows what upstream changed
since.

Usage:
  upstream_watch.py check [--json]
  upstream_watch.py record PORT [SOURCE ...] [--region SOURCE FROM TO ...]
                                               re-hash PORT's sources after re-syncing it; with
                                               SOURCEs, register PORT with exactly those sources
  upstream_watch.py forget PORT                drop a port that was removed
"""

import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]

WATCH_FILE = "webui/upstream-watch.json"
WORKFLOW = ".github/workflows/webui.yml"
PORTED_DIR = "webui/server/ported"
FORMAT = 1
# Files in the ported folder that are not ports.
NOT_PORTS = {"README.md", "CMakeLists.txt"}


class WatchError(Exception):
    pass


def source_hash(path, regions=None):
    """The hash of a source, or of its regions; None when a region is not in the file."""
    data = path.read_bytes().replace(b"\r\n", b"\n")
    if regions:
        lines = data.decode("utf-8", errors="replace").split("\n")
        parts = []
        for region in regions:
            start = next((i for i, line in enumerate(lines) if region["from"] in line), None)
            if start is None:
                return None
            end = next((i for i in range(start + 1, len(lines)) if lines[i].rstrip() == region["to"]), None)
            if end is None:
                return None
            parts.append("\n".join(lines[start:end + 1]))
        data = "\n".join(parts).encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def describe(source, regions):
    if not regions:
        return source
    return source + " (" + ", ".join(f"from \"{r['from']}\" to \"{r['to']}\"" for r in regions) + ")"


def load(root):
    path = root / WATCH_FILE
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise WatchError(f"{WATCH_FILE} is missing")
    except json.JSONDecodeError as e:
        raise WatchError(f"{WATCH_FILE}: {e}")
    if data.get("format") != FORMAT or not isinstance(data.get("ports"), dict):
        raise WatchError(f"{WATCH_FILE}: expected format {FORMAT} with a \"ports\" object")
    for port, entry in data["ports"].items():
        sources = entry.get("sources") if isinstance(entry, dict) else None
        if not isinstance(sources, dict) or not sources:
            raise WatchError(f"{WATCH_FILE}: {port} lists no sources")
        for source, rec in sources.items():
            if not isinstance(rec, dict) or not re.fullmatch(r"[0-9a-f]{64}", str(rec.get("sha256", ""))):
                raise WatchError(f"{WATCH_FILE}: {port}: {source} has no valid sha256")
            regions = rec.get("regions")
            if regions is not None and not (isinstance(regions, list) and regions and all(
                    isinstance(r, dict) and isinstance(r.get("from"), str) and r["from"] and isinstance(r.get("to"), str)
                    for r in regions)):
                raise WatchError(f"{WATCH_FILE}: {port}: {source} has regions that are not a list of \"from\" and \"to\"")
    return data


def save(root, data):
    data["ports"] = dict(sorted(data["ports"].items()))
    for entry in data["ports"].values():
        entry["sources"] = dict(sorted(entry["sources"].items()))
    (root / WATCH_FILE).write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def head_commit(root):
    try:
        out = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True)
    except OSError:
        return None
    return out.stdout.strip() if out.returncode == 0 else None


def glob_regex(pattern):
    """The regex for a GitHub Actions path filter: `**` crosses folders, `*` and `?` do not."""
    out, i = "", 0
    while i < len(pattern):
        if pattern.startswith("**", i):
            out += ".*"
            i += 2
        elif pattern[i] == "*":
            out += "[^/]*"
            i += 1
        elif pattern[i] == "?":
            out += "[^/]"
            i += 1
        else:
            out += re.escape(pattern[i])
            i += 1
    return re.compile(out)


def workflow_push_paths(text):
    """The `paths` of the workflow's `push` trigger. Reads the simple block layout webui.yml uses."""
    lines = text.splitlines()
    try:
        start = lines.index("  push:")
    except ValueError:
        raise WatchError(f"{WORKFLOW}: no push trigger")
    paths = []
    in_paths = False
    for line in lines[start + 1:]:
        if line.strip() == "paths:":
            in_paths = True
            continue
        if not line.startswith("    ") and line.strip():
            break
        m = re.match(r"\s+-\s+'([^']+)'\s*$", line) or re.match(r'\s+-\s+"([^"]+)"\s*$', line)
        if in_paths and m:
            paths.append(m.group(1))
    if not paths:
        raise WatchError(f"{WORKFLOW}: the push trigger lists no paths")
    return paths


def check(root):
    """Returns a list of problems, each {"kind", "port", "source", "message"}."""
    data = load(root)
    problems = []

    def problem(kind, port, source, message):
        problems.append({"kind": kind, "port": port, "source": source, "message": message})

    covered = [glob_regex(p) for p in workflow_push_paths((root / WORKFLOW).read_text(encoding="utf-8"))]
    for port, entry in data["ports"].items():
        port_path = root / "webui" / port
        header = None
        if not port_path.is_file():
            problem("port-missing", port, None, f"webui/{port} is listed but does not exist")
        else:
            # The header: the leading comment lines, whatever the comment syntax.
            header = port_path.read_text(encoding="utf-8", errors="replace").split("\n", 40)[:40]
            header = "\n".join(header)
        for source, rec in entry["sources"].items():
            if header is not None and f"Ported from {source}" not in header:
                problem("header", port, source, f"webui/{port} does not say \"Ported from {source}\" in its header")
            if not any(r.fullmatch(source) for r in covered):
                problem("not-watched", port, source,
                        f"{source} is not among the push paths of {WORKFLOW}, so a change to it would not run this check")
            src = root / source
            if not src.is_file():
                problem("source-missing", port, source, f"{source} no longer exists upstream; re-port webui/{port}")
                continue
            digest = source_hash(src, rec.get("regions"))
            if digest is None:
                problem("region-missing", port, source,
                        f"a region of {describe(source, rec['regions'])} is no longer in the file; re-port webui/{port}")
            elif digest != rec["sha256"]:
                since = f" (git diff {rec['commit']} -- {source})" if rec.get("commit") else ""
                problem("changed", port, source, f"{describe(source, rec.get('regions'))} changed{since}; "
                        f"bring webui/{port} in line, then run upstream_watch.py record {port}")

    ported = root / PORTED_DIR
    if ported.is_dir():
        listed = set(data["ports"])
        for f in sorted(ported.rglob("*")):
            rel = f.relative_to(root / "webui").as_posix()
            if f.is_file() and f.name not in NOT_PORTS and rel not in listed:
                problem("unlisted", rel, None, f"webui/{rel} is not listed in {WATCH_FILE}")
    return problems


def record(root, port, sources, regions=()):
    """regions: (source, from, to) for sources to hash in part, in order; naming a source replaces its
    recorded regions, and a re-hash keeps them."""
    data = load(root)
    if sources:
        entry = data["ports"].setdefault(port, {})
        entry["sources"] = {s: {} for s in sources}
    elif port not in data["ports"]:
        raise WatchError(f"{port} is not listed; name its sources to add it")
    recs = data["ports"][port]["sources"]
    named = set()
    for source, start, end in regions:
        if source not in recs:
            raise WatchError(f"--region names {source}, which is not a source of {port}")
        if source not in named:
            recs[source]["regions"] = []
            named.add(source)
        recs[source]["regions"].append({"from": start, "to": end})
    commit = head_commit(root)
    for source, rec in recs.items():
        src = root / source
        if not src.is_file():
            raise WatchError(f"{source} does not exist")
        regions = rec.get("regions")
        digest = source_hash(src, regions)
        if digest is None:
            raise WatchError(f"a region of {describe(source, regions)} is not in the file")
        rec.clear()
        rec["sha256"] = digest
        if regions:
            rec["regions"] = regions
        if commit:
            rec["commit"] = commit
    save(root, data)


def forget(root, port):
    data = load(root)
    if data["ports"].pop(port, None) is None:
        raise WatchError(f"{port} is not listed")
    save(root, data)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--root", type=Path, default=REPO, help="root of the OrcaSlicer source tree")
    sub = parser.add_subparsers(dest="command", required=True)
    p_check = sub.add_parser("check", help="fail when a ported upstream file changed")
    p_check.add_argument("--json", action="store_true", help="print the problems as JSON")
    p_record = sub.add_parser("record", help="re-hash a port's sources, or register a port")
    p_record.add_argument("port", help="the port's path under webui/, e.g. server/ported/ConfigToggles.cpp")
    p_record.add_argument("sources", nargs="*", help="its upstream files, relative to the source root")
    p_record.add_argument("--region", nargs=3, action="append", default=[], metavar=("SOURCE", "FROM", "TO"),
                          help="hash SOURCE only from the line containing FROM through the next line that is TO; repeat for more regions")
    p_forget = sub.add_parser("forget", help="drop a port")
    p_forget.add_argument("port")
    args = parser.parse_args(argv)
    root = args.root.resolve()
    try:
        if args.command == "record":
            record(root, args.port, args.sources, args.region)
            return 0
        if args.command == "forget":
            forget(root, args.port)
            return 0
        problems = check(root)
    except (WatchError, OSError) as e:
        print(f"upstream_watch: {e}", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps(problems, indent=2))
    else:
        for p in problems:
            print(f"upstream_watch: {p['message']}", file=sys.stderr)
        if not problems:
            print(f"upstream_watch: {len(load(root)['ports'])} port(s) match upstream")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
