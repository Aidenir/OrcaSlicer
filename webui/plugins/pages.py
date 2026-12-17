"""Private, operator-managed worker for trusted Orca Pages and Script plugins."""

import argparse
import asyncio
from contextvars import ContextVar
from dataclasses import dataclass
from enum import Enum
import hashlib
import importlib
import inspect
import signal
import tempfile
from http.server import BaseHTTPRequestHandler
import json
import os
from pathlib import Path
import runpy
import socketserver
import sys
import tomllib
import types


_storage = ContextVar("storage")


class PluginResult(Enum):
    Success = 0
    Skipped = 1
    RecoverableError = 2
    FatalError = 3


@dataclass
class ExecutionResult:
    status: PluginResult
    message: str
    data: str = ""

    @staticmethod
    def success(message="", data=""):
        return ExecutionResult(PluginResult.Success, message, data)

    @staticmethod
    def skipped(message=""):
        return ExecutionResult(PluginResult.Skipped, message)

    @staticmethod
    def failure(status, message, data=""):
        return ExecutionResult(status, message, data)


class Capability:
    def get_default_config(self):
        return {}

    def get_config(self):
        return json.dumps(self._record.get("config", self.get_default_config()))

    def get_config_version(self):
        return self._record.get("version", "")

    def save_config(self, value):
        config = json.loads(value)
        if not isinstance(config, dict):
            raise ValueError("Expected a JSON object")
        record = {"config": config, "version": self._version}
        with tempfile.NamedTemporaryFile("w", dir=self._file.parent, delete=False) as out:
            try:
                json.dump(record, out, allow_nan=False)
                out.close()
                os.replace(out.name, self._file)
            finally:
                Path(out.name).unlink(missing_ok=True)
        self._record = record
        return True

    def call(self, method, *args):
        token = _storage.set(str(self._directory))
        try:
            result = getattr(self, method)(*args)
            if inspect.isawaitable(result):
                return asyncio.run(asyncio.wait_for(result, 4))
            return result
        finally:
            _storage.reset(token)

    def on_load(self):
        pass

    def on_unload(self):
        pass


class Script(Capability):
    pass


class Page(Capability):
    def post_message(self, data):
        self._messages.append(data)


class Package:
    pass


def load(paths, data, modules=(), extend=None, extra=()):
    pages = {}
    packages = []
    orca = types.ModuleType("orca")
    orca.base = Package
    orca.ExecutionResult = ExecutionResult
    orca.PluginResult = PluginResult
    orca.script = types.SimpleNamespace(ScriptPluginCapabilityBase=Script)
    orca.host = types.ModuleType("orca.host")
    orca.host.plugin = types.SimpleNamespace(storage=_storage.get)
    sys.modules["orca.host"] = orca.host
    orca.pages = types.SimpleNamespace(PagesPluginCapabilityBase=Page)
    sys.modules["orca"] = orca

    def plugin(cls):
        if not issubclass(cls, Package):
            raise TypeError("Expected orca.base")
        packages.append(cls())
        return cls

    def register(cls):
        if not issubclass(cls, (Page, Script, *extra)):
            raise TypeError("Only Pages and Script capabilities are supported")
        page = cls()
        name = page.get_name()
        if not isinstance(name, str) or not name.strip() or ";" in name or name in pages:
            raise ValueError("Choose a unique page name")
        page._directory = data / hashlib.sha256(identity.encode()).hexdigest()
        page._directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        page._source = source
        page._package = identity
        page._version = str(version)[:64]
        page._file = page._directory / (hashlib.sha256(name.encode()).hexdigest() + ".json")
        page._record = json.loads(page._file.read_text()) if page._file.exists() else {}
        page.call("on_load")
        pages[name] = page

    orca.plugin = plugin
    orca.register_capability = register
    if extend:
        extend(orca, register)
    errors = []
    for path in [*paths, *modules]:
        count = len(packages)
        loaded = set(pages)
        source = path.name if isinstance(path, Path) else path
        try:
            if isinstance(path, Path):
                header = path.read_text(encoding="utf-8").split("# /// script\n", 1)[1].split("\n# ///", 1)[0]
                manifest = tomllib.loads("\n".join(line.removeprefix("# ") if line != "#" else "" for line in header.splitlines()))
                info = manifest["tool"]["orcaslicer"]["plugin"]
                identity, version = info["name"], info.get("version", "")
                if not identity:
                    raise ValueError("Expected a plugin name")
                # Dependencies must already be installed in the operator's virtual environment.
                runpy.run_path(str(path))
            else:
                module = importlib.import_module(path)
                identity, version = path, getattr(module, "__version__", "")
            if len(packages) != count + 1:
                raise ValueError("Expected one plugin package per file")
            packages[-1].register_capabilities()
            if len(pages) == len(loaded):
                raise ValueError("No supported capabilities")
        except (Exception, SystemExit):
            # Registration can fail after adding some of the package's capabilities.
            for name in reversed(list(pages)):
                if name not in loaded:
                    try:
                        pages.pop(name).call("on_unload")
                    except (Exception, SystemExit):
                        pass
            del packages[count:]
            # Exception messages may contain paths, environment values or credentials.
            errors.append(dict(name=source, source=source, html="", failed=True))
    return pages, packages, errors


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        def inventory():
            rows = []
            size = 0
            for name, page in self.server.pages.items():
                item = dict(name=name, source=page._source, package=page._package,
                            version=page._version, html="", script=isinstance(page, Script))
                try:
                    if isinstance(page, Page):
                        html = page.call("get_ui")
                        if not isinstance(html, str):
                            raise ValueError("Invalid page")
                        length = len(json.dumps(html))
                        if size + length > 1800000:
                            raise ValueError("Page too large")
                        size += length
                        item["html"] = html
                except (Exception, SystemExit):
                    item["failed"] = True
                rows.append(item)
            return rows + self.server.errors

        self.respond(inventory)

    def do_POST(self):
        def dispatch():
            length = int(self.headers["Content-Length"])
            if not 0 < length <= 65536:
                raise ValueError("Invalid message size")
            body = json.loads(self.rfile.read(length))
            page = self.server.pages[body["name"]]
            if isinstance(page, Script):
                if body["data"] != {"action": "execute"}:
                    raise ValueError("Explicit invocation required")
                result = page.call("execute")
                if not isinstance(result, ExecutionResult):
                    raise TypeError("Expected an ExecutionResult")
                return [{"status": result.status.name, "message": result.message, "data": result.data}]
            page._messages = []
            page.call("on_message", body["data"])
            return page._messages
        self.respond(dispatch)

    def respond(self, operation):
        try:
            payload = json.dumps(operation(), allow_nan=False).encode()
            if len(payload) > 2 * 1024 * 1024:
                raise ValueError("Page response too large")
        except Exception:
            self.send_error(400)
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def address_string(self):
        return "local"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("socket", type=Path)
    parser.add_argument("plugins", type=Path, nargs="*")
    parser.add_argument("--module", action="append", default=[], help="Installed plugin import name")
    parser.add_argument("--data", type=Path, help="Private plugin storage directory")
    args = parser.parse_args()
    os.umask(0o077)
    if not args.plugins and not args.module:
        parser.error("Provide at least one plugin file or installed module")
    pages, packages, errors = load(args.plugins, args.data or args.socket.parent / "plugin_data", args.module)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    with socketserver.UnixStreamServer(str(args.socket), Handler) as server:
        server.pages = pages
        server.errors = errors
        try:
            server.serve_forever()
        finally:
            args.socket.unlink(missing_ok=True)
            for capability in reversed(list(pages.values())):
                capability.call("on_unload")
