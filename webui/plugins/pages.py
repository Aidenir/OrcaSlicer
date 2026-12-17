"""Private, operator-managed worker for trusted, self-contained Orca Pages plugins."""

import argparse
from http.server import BaseHTTPRequestHandler
import json
import os
from pathlib import Path
import runpy
import socketserver
import sys
import tomllib
import types


class Page:
    def post_message(self, data):
        self._messages.append(data)


class Package:
    pass


def load(paths):
    pages = {}
    packages = []
    orca = types.ModuleType("orca")
    orca.base = Package
    orca.pages = types.SimpleNamespace(PagesPluginCapabilityBase=Page)
    sys.modules["orca"] = orca

    def plugin(cls):
        if not issubclass(cls, Package):
            raise TypeError("Expected orca.base")
        packages.append(cls())
        return cls

    def register(cls):
        if not issubclass(cls, Page):
            raise TypeError("Only Pages capabilities are supported")
        page = cls()
        name = page.get_name()
        if not isinstance(name, str) or not name.strip() or ";" in name or name in pages:
            raise ValueError("Choose a unique page name")
        pages[name] = page

    orca.plugin = plugin
    orca.register_capability = register
    for path in paths:
        header = path.read_text(encoding="utf-8").split("# /// script\n", 1)[1].split("\n# ///", 1)[0]
        manifest = tomllib.loads("\n".join(line.removeprefix("# ") if line != "#" else "" for line in header.splitlines()))
        if manifest.get("dependencies") or not manifest["tool"]["orcaslicer"]["plugin"]["name"]:
            raise ValueError("Expected a self-contained plugin with a name")
        count = len(packages)
        runpy.run_path(str(path))
        if len(packages) != count + 1:
            raise ValueError("Expected one plugin package per file")
        packages[-1].register_capabilities()
    return pages, packages


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.respond(lambda: [{"name": name, "html": page.get_ui()} for name, page in self.server.pages.items()])

    def do_POST(self):
        def dispatch():
            length = int(self.headers["Content-Length"])
            if not 0 < length <= 65536:
                raise ValueError("Invalid message size")
            body = json.loads(self.rfile.read(length))
            page = self.server.pages[body["name"]]
            page._messages = []
            page.on_message(body["data"])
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
    parser.add_argument("plugins", type=Path, nargs="+")
    args = parser.parse_args()
    os.umask(0o077)
    pages, packages = load(args.plugins)
    with socketserver.UnixStreamServer(str(args.socket), Handler) as server:
        server.pages = pages
        try:
            server.serve_forever()
        finally:
            args.socket.unlink(missing_ok=True)
