"""Run inside a disposable, offline Release container with Matrix mapped to loopback.

Use --tmpfs /etc/ssl/certs --network none --add-host matrix.elegoo.com:127.0.0.1. The test creates a
temporary TLS certificate and changes only the container's test trust store.
"""
import base64
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import socket
import ssl
import subprocess
import tempfile
import threading
import time
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit

from test_sliced_archive import ROOT, SERVER, SlicedArchive


class Matrix(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        assert self.headers["Authorization"] == "Bearer mock-token"
        parts = urlsplit(self.path)
        printers = [{"serialNo": "CC2", "deviceName": "Test"}]
        if parts.path.endswith("/device/list"):
            data = printers
        elif parts.path.endswith("/agora-token"):
            assert parse_qs(parts.query)["source"] == ["slicer"]
            data = dict(devices=printers, agoraToken=dict(userId=1, rtmToken="mock-rtm", rtmUserId="client"))
        else:
            assert parts.path.endswith("/oss/biz-entrypoint")
            query = parse_qs(parts.query)
            self.server.digest = query["fileMd5"][0]
            assert query["filename"][0].endswith(".gcode")
            data = dict(entrypoint="https://matrix.elegoo.com/put", accessUrl="https://matrix.elegoo.com/get?mock-url")
        self.send_response(200)
        payload = json.dumps(dict(code=0, data=data)).encode()
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_PUT(self):
        assert self.path == "/put" and not self.headers.get("Authorization")
        data = self.rfile.read(int(self.headers["Content-Length"]))
        assert b"G1 " in data
        digest = hashlib.md5(data)
        assert base64.b64encode(digest.digest()).decode() == self.server.digest == self.headers["Content-MD5"]
        self.server.checksum = digest.hexdigest()
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()


def exercise(api, server):
    account = "elegoo/cloud"
    live = "elegoo/live"
    keys = dict(owner="a" * 32, serial="CC2")
    login = api.run_job(account, dict(action="login", accessToken="mock-token"))
    assert login.get("live"), login
    assert api.run_job(account, dict(action="connect", **keys))["ready"]
    assert api.api(live, dict(action="credentials", **keys))["token"] == "mock-rtm"
    api.api("printers/catalog/Elegoo/Elegoo%20Centauri%20Carbon%202", dict(installed=["0.4"]), "PUT")
    pid = api.api("projects", {})["id"]
    project = "projects/" + pid
    api.api(project + "/import?filename=cube.obj", (ROOT / "tests/data/20mm_cube.obj").read_bytes())
    api.run_job(project + "/plates/1/slice")
    plan = api.api(project + "/print-plan", dict(plate=0))
    request = dict(project=pid, action="upload", plan=plan, **keys)
    for invalid in [dict(request, approved=False), dict(request, approved=True, plan=dict(plan, revision=-1))]:
        try:
            api.api(live, invalid)
            raise AssertionError("Unapproved or stale upload")
        except HTTPError as error:
            assert error.code == 409
    name = api.run_job(live, dict(request, approved=True))["name"]
    download = api.api(live, dict(action="download", name=name, **keys))
    assert download["md5"] == server.checksum
    assert "mock-url" in download["url"]
    assert "mock-" not in json.dumps(api.api("jobs"))
    spool = dict(unit=0, tray=1, type="PLA", color="#00ABCD")
    state = dict(connection="online", gcode_state="IDLE", canvas=[spool])
    canvas = dict(mapping=[dict(unit=0, tray=1, tool=0, color=spool["color"])],
                  bed="A", external=False, leveling=True, timelapse=True)
    ready = dict(request, action="prepare", state=state, name=name, canvas=canvas)
    start = api.api(live, ready)
    assert start["method"] == 1020 and start["params"]["config"]["slot_map"][0]["tray_id"] == 1
    spool["type"] = "PETG"
    try:
        api.api(live, ready)
        raise AssertionError("Stale Canvas assignment")
    except HTTPError as error:
        assert error.code == 409
    for action, value, method in [("lamp", 1, 1029), ("bed", 50, 1028), ("part", 25, 1030),
                                  ("home", 0, 1026), ("load", 1, 2001), ("X", 1, 1027)]:
        control = dict(action=action, revision=1, value=value)
        assert api.api(live, dict(ready, control=control))["method"] == method
    assert api.api(live, dict(action="release", **keys))
    print("Cloud slice, signature, checksum, controls, Canvas and start validation passed.")


if __name__ == "__main__":
    assert socket.gethostbyname("matrix.elegoo.com") == "127.0.0.1"
    assert Path("/sys/class/net/lo").exists() and len(list(Path("/sys/class/net").iterdir())) == 1
    with tempfile.TemporaryDirectory() as tmp:
        cert, key = tmp + "/test.crt", tmp + "/key.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                        "-subj", "/CN=matrix.elegoo.com", "-addext", "subjectAltName=DNS:matrix.elegoo.com",
                        "-out", cert, "-keyout", key], stderr=subprocess.PIPE, check=True)
        if not any(row.split()[1:3] == ["/etc/ssl/certs", "tmpfs"] for row in Path("/proc/mounts").read_text().splitlines()):
            raise RuntimeError("Run with an isolated tmpfs certificate directory")
        with open("/etc/ssl/certs/ca-certificates.crt", "xb") as bundle:
            bundle.write(Path(cert).read_bytes())
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert, key)
        server = HTTPServer(("127.0.0.1", 443), Matrix)
        server.socket = context.wrap_socket(server.socket, server_side=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        api = SlicedArchive()
        (Path(tmp) / "web-password").write_text("disabled\n")
        api.base = "http://127.0.0.1:8123/api/v1/"
        proc = subprocess.Popen([SERVER, "--listen", "127.0.0.1:8123", "--datadir", tmp, "--bambu-controls",
                                 "--resources", ROOT / "resources"], stdout=subprocess.DEVNULL)
        try:
            for _ in range(120):
                try:
                    api.api("health")
                    break
                except OSError:
                    time.sleep(.25)
            exercise(api, server)
        finally:
            proc.terminate()
            proc.wait(timeout=10)
