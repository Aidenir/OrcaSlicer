"""Private, opt-in extension broker. Only the operator selects the runner image."""
import argparse
import ast
import base64
import email
import hashlib
from http.server import BaseHTTPRequestHandler
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import secrets
import selectors
import socketserver
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import platform
import urllib.request
import zipfile

from packaging.specifiers import SpecifierSet
from packaging.version import Version
try:
    import tomllib
except ImportError:
    import tomli as tomllib


MIB = 1024 * 1024


def require(condition):
    if not condition:
        raise ValueError()


def decode(payload):
    data = base64.b64decode(payload, validate=True)
    require(0 < len(data) <= 8 * MIB)
    return data


def relative(name):
    return name and not name.startswith("/") and ".." not in PurePosixPath(name).parts and "\\" not in name


def inspect_package(raw, source=""):
    module = ""
    if raw.startswith(b"PK"):
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            names = archive.namelist()
            require(len(set(names)) == len(names) <= 1024 and all(relative(n) for n in names))
            require(sum(f.file_size for f in archive.infolist()) <= 24 * MIB)
            metadata, = [n for n in names if n.endswith(".dist-info/METADATA")]
            meta = email.message_from_bytes(archive.read(metadata))
            name, version = meta["Name"], meta["Version"]
            module = name.replace("-", "_")
            require(module.isidentifier() and (module + "/__init__.py" in names or module + ".py" in names))
            requires = meta.get("Requires-Python", "")
            deps = meta.get_all("Requires-Dist", [])
            files = [archive.read(n) for n in names if n.endswith(".py")]
            native = any(n.endswith((".so", ".dll", ".pyd")) for n in names)
    else:
        text = raw.decode("utf-8-sig").replace("\r\n", "\n")
        header = text.split("# /// script\n", 1)[1].split("\n# ///", 1)[0]
        manifest = tomllib.loads("\n".join(line.removeprefix("# ") if line != "#" else "" for line in header.splitlines()))
        info = manifest["tool"]["orcaslicer"]["plugin"]
        name, version = info["name"], info["version"]
        requires = manifest.get("requires-python", "")
        deps = manifest.get("dependencies", [])
        files, native = [raw], False
    require(isinstance(name, str) and 0 < len(name) <= 128 and isinstance(version, str))
    Version(version)
    kinds, permissions = set(), []
    require(sum(map(len, files)) <= 2 * MIB)
    for code in files:
        for node in ast.walk(ast.parse(code)):
            if isinstance(node, ast.ClassDef):
                for base in node.bases:
                    label = ast.unparse(base).split(".")[-1]
                    if label.endswith("CapabilityBase"):
                        kinds.add(label.removesuffix("CapabilityBase").removesuffix("Plugin"))
            if isinstance(node, ast.Call) and ast.unparse(node.func).split(".")[-1] == "request_permissions":
                permissions.append(ast.unparse(node)[:512])
    blocked = []
    if deps:
        blocked.append("Dependencies")
    if native or not SpecifierSet(requires).contains("3.12.0"):
        blocked.append("Python 3.12")
    if permissions:
        blocked.append("Permissions")
    blocked.extend(sorted(kinds - {"Pages", "Script", "SlicingPipeline", "ResourceTexture", "ResourcePrinterAsset"}))
    digest = hashlib.sha256(raw).hexdigest()
    identity = "cloud:" + source if source else "local:" + name.casefold()
    return dict(id=hashlib.sha256(identity.encode()).hexdigest(), name=name, version=version, module=module,
                source=source, dependencies=deps, permissions=permissions, kinds=sorted(kinds),
                blocked=blocked, digest=digest)


def isolated(image, job, timeout=12):
    # No host paths, inherited descriptors, devices, Docker API or network in the child.
    name = "orca-run-" + secrets.token_hex(16)
    command = ["docker", "run", "--rm", "-i", "--name", name, "--pull=never", "--network=none",
               "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--user=65534:65534",
               "--pids-limit=24", "--cpus=1", "--memory=192m", "--memory-swap=192m", "--log-driver=none",
               "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=48m,mode=1777", image]
    with tempfile.TemporaryFile() as inp, selectors.DefaultSelector() as selector:
        inp.write(json.dumps(job, allow_nan=False).encode())
        inp.seek(0)
        end = time.monotonic() + timeout
        with subprocess.Popen(command, stdin=inp, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
            try:
                selector.register(proc.stdout, selectors.EVENT_READ)
                output = bytearray()
                while selector.select(max(0, end - time.monotonic())):
                    block = os.read(proc.stdout.fileno(), 65536)
                    if not block:
                        require(proc.wait(timeout=max(0, end - time.monotonic())) == 0)
                        return json.loads(output)
                    output.extend(block)
                    require(len(output) <= 16 * MIB)
                raise TimeoutError()
            finally:
                if proc.poll() is None:
                    proc.kill()
                    subprocess.run(["docker", "rm", "-f", name], timeout=10, capture_output=True)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def cloud(path, token="", body=None, method="GET"):
    url = "https://api.orcaslicer.com/api/v1/" + path if token else path
    if not token:
        parts = urllib.parse.urlsplit(url)
        require(parts.scheme == "https" and parts.hostname.endswith((".orcaslicer.com", ".amazonaws.com",
                                                                    ".r2.cloudflarestorage.com", ".supabase.co"))
                and parts.port in (None, 443) and not parts.username)
    headers = {"Authorization": "Bearer " + token, "Content-Type": "application/json"} if token else {}
    request = urllib.request.Request(url, json.dumps(body).encode() if body else None, headers, method=method)
    with urllib.request.build_opener(NoRedirect).open(request, timeout=12) as response:
        data = response.read(8 * MIB + 1)
        require(len(data) <= 8 * MIB)
        return (json.loads(data) if data else {}) if token else data


class Manager:
    def __init__(self, directory, image):
        self.directory, self.image = directory, image
        self.sessions, self.pending = {}, {}

    def records(self):
        for path in self.directory.glob("*.json"):
            yield json.loads(path.read_bytes())

    def commit(self, record):
        path = self.directory / (record["id"] + ".json")
        with tempfile.NamedTemporaryFile(dir=self.directory, delete=False) as out:
            try:
                out.write(json.dumps(record, allow_nan=False).encode())
                out.close()
                os.replace(out.name, path)
            finally:
                Path(out.name).unlink(missing_ok=True)

    def invoke(self, record, req):
        job = {key: record[key] for key in ("payload", "module", "storage")}
        job.update(action=req["action"], name=req.get("name", ""), config=req.get("config", {}))
        for key in ("objects", "data", "file"):
            if key in req:
                job[key] = req[key]
        reply = isolated(self.image, job)
        storage = reply.pop("storage")
        require(all(relative(n) for n in storage) and len(json.dumps(storage)) < 2 * MIB)
        capabilities = reply.pop("capabilities")
        require(0 < len(capabilities) <= 64 and len(json.dumps(capabilities)) < 256 * 1024)
        for cap in capabilities:
            require(isinstance(cap["name"], str) and isinstance(cap["config"], dict))
            require(cap["kind"] in ("Script", "Page", "Pipeline", "Texture", "PrinterAsset"))
            require(all(isinstance(n, str) and "/" not in n for n in cap["assets"]))
        record.update(storage=storage, capabilities=capabilities)
        self.commit(record)
        return reply

    def handle(self, req):
        action = req["action"]
        now = time.monotonic()
        for store in (self.sessions, self.pending):
            for key, value in list(store.items()):
                if value[0] <= now:
                    del store[key]
        if action == "connect":
            token = req["token"]
            require(len(self.sessions) < 64 and re.fullmatch(r"[!-~]{1,16384}", token))
            result = cloud("plugins/subscriptions", token)
            require(isinstance(result.get("data"), list))
            session = secrets.token_urlsafe(32)
            self.sessions[session] = now + 43200, token
            return dict(session=session)
        if action == "disconnect":
            self.sessions.pop(req["session"], None)
            return {}
        source = ""
        if action in ("subscriptions", "unsubscribe", "pull", "download"):
            session = req.get("session")
            if session not in self.sessions:
                return {"error": "expired"}
            token = self.sessions[session][1]
            if action == "pull":
                entries = cloud("sync/pull", token)["upserts"]
                return {"profiles": [row["content"] for row in entries if isinstance(row.get("content"), dict)
                                     and isinstance(row["content"].get("name"), str)]}
            source = req.get("source", "")
            if action == "unsubscribe":
                require(re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", source))
                cloud("plugins/subscriptions?ids=" + source, token, method="DELETE")
                return {}
            rows = cloud("plugins/subscriptions?include=changelog", token)["data"]
            subscriptions = [dict(id=row.get("uuid") or row["id"], name=row["name"], version=row["version"]) for row in rows]
            if action == "subscriptions":
                return dict(subscriptions=subscriptions)
            selected = next(row for row in subscriptions if row["id"] == source)
            body = {"data": [{"plugin_id": source, "version": selected["version"]}]}
            arch = urllib.parse.quote(platform.machine(), safe="")
            files = cloud("plugins/download?os=linux&arch=" + arch, token, body, "POST")["data"]
            raw = cloud(next(f["download_link"] for f in files if f["plugin_id"] == source))
        if action == "list":
            return {"plugins": [{k: v for k, v in r.items() if k not in ("payload", "storage")}
                                for r in self.records() if "payload" in r]}
        if action == "hook":
            messages = []
            for record in self.records():
                if record.get("enabled"):
                    for cap in record["capabilities"]:
                        if cap["kind"] == "Pipeline" and cap["name"] in req["names"]:
                            messages.extend(self.invoke(record, dict(req, name=cap["name"]))["messages"])
            return dict(messages=messages)
        if action in ("preview", "download"):
            if action == "preview":
                raw = decode(req["payload"])
            info = inspect_package(raw, source)
            if source:
                require(Version(info["version"]) == Version(selected["version"]))
            old = next((r for r in self.records() if r["id"] == info["id"]), {})
            if "payload" in old and Version(info["version"]) < Version(old["version"]):
                info["blocked"].append("Downgrade")
            ticket = secrets.token_urlsafe(32)
            if not info["blocked"]:
                require(len(self.pending) < 8)
                self.pending[ticket] = now + 300, info, raw, old.get("digest")
            return dict(review=info, ticket=ticket)
        if action == "install":
            _, info, raw, previous = self.pending.pop(req["ticket"])
            require(req["approve"] == info["digest"])
            old = next((r for r in self.records() if r["id"] == info["id"]), {})
            require(previous == old.get("digest"))
            record = dict(info, enabled=False, storage=old.get("storage", {}),
                          payload=base64.b64encode(raw).decode())
            # Register inside isolation before replacing a working version.
            return self.invoke(record, {"action": "install"})
        record = next(r for r in self.records() if r["id"] == req["id"] and "payload" in r)
        if action == "uninstall":
            if req.get("keep"):
                self.commit(dict(id=record["id"], storage=record["storage"]))
            else:
                (self.directory / (record["id"] + ".json")).unlink()
        elif action in ("enable", "disable"):
            record["enabled"] = action == "enable"
            self.commit(record)
        else:
            require(record["enabled"] and action in ("configure", "asset", "run"))
            return self.invoke(record, req)
        return {}


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            size = int(self.headers["Content-Length"])
            require(self.path == "/extensions" and 0 < size <= 12 * MIB)
            result = self.server.manager.handle(json.loads(self.rfile.read(size)))
            data = json.dumps(result, allow_nan=False).encode()
        except urllib.error.HTTPError as error:
            data = b'{"error":"expired"}' if error.code == 401 else b'{"error":"provider"}'
        except Exception:
            data = b'{"error":"failed"}'
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("socket", type=Path)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--image", default="orca-extension-runner:local")
    args = parser.parse_args()
    require(not args.image.startswith("-"))
    os.umask(0o077)
    args.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if args.socket.is_socket():
        args.socket.unlink()
    with socketserver.UnixStreamServer(str(args.socket), Handler) as server:
        server.manager = Manager(args.directory, args.image)
        server.serve_forever()
