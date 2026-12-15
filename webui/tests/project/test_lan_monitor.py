"""Loopback MQTT 3.1.1 over TLS, with the real orca-server and synthetic P2S reports."""

import json
import os
from pathlib import Path
import re
import socket
import ssl
import subprocess
import tempfile
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from fake_ftps import make_tls_context

ROOT = Path(__file__).resolve().parents[3]
SERVER = os.environ.get("ORCA_SERVER_BIN", ROOT / "build-webui/webui/server/orca-server")
TOPIC = b"device/093TESTP2S/report"


def packet(stream):
    header = stream.read(1)
    length = 0
    for shift in range(0, 28, 7):
        byte = stream.read(1)[0]
        length |= (byte & 127) << shift
        if byte < 128:
            return header, stream.read(length)
    raise ValueError("Malformed MQTT length")


def publish(sock, topic, report):
    data = len(topic).to_bytes(2, "big") + topic + json.dumps(report).encode()
    length = len(data)
    header = bytearray([0x30])
    while length >= 128:
        header.append(128 | (length & 127))
        length >>= 7
    header.append(length)
    sock.sendall(header + data)


class LanMonitor(unittest.TestCase):
    def start(self, serial="093TESTP2S"):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tls, ca = make_tls_context(tmp.name)
        self.listener = socket.create_server(("127.0.0.1", 0))
        self.addCleanup(self.listener.close)
        self.listener.settimeout(12)
        cfg = Path(tmp.name) / "monitor.json"
        cfg.touch(mode=0o600)
        cfg.write_text(json.dumps(dict(ip="127.0.0.1", mqtt_port=self.listener.getsockname()[1],
                                       serial=serial, name="Studio P2S", model_id="N7",
                                       access_code="testonly", ca_file=ca)))
        log = Path(tmp.name) / "monitor.log"
        with log.open("wb") as stream:
            proc = subprocess.Popen([SERVER, "--resources", ROOT / "resources", "--listen",
                                     "127.0.0.1:0", "--datadir", tmp.name, "--bambu-monitor", cfg],
                                    stdout=stream, stderr=subprocess.STDOUT)
        self.addCleanup(proc.wait, timeout=5)
        self.addCleanup(proc.terminate)
        for _ in range(120):
            text = log.read_text(errors="replace")
            match = re.search(r"listening on (http://127\.0\.0\.1:\d+)", text)
            if match:
                self.base = match[1] + "/api/v1/bambu/"
                return
            if proc.poll() is not None:
                break
            time.sleep(.1)
        self.fail(text)

    def connect(self, reject=False, reject_login=False):
        sock, _ = self.listener.accept()
        sock.settimeout(5)
        control = self.tls.wrap_socket(sock, server_side=True)
        self.addCleanup(control.close)
        stream = control.makefile("rb")
        self.addCleanup(stream.close)
        header, data = packet(stream)
        self.assertEqual(header, b"\x10")
        self.assertTrue(data.startswith(b"\x00\x04MQTT\x04"))
        self.assertTrue(data.endswith(b"\x00\x04bblp\x00\x08testonly"))
        if reject_login:
            control.sendall(b"\x20\x02\x00\x05")
            return control
        control.sendall(b"\x20\x02\x00\x00")
        header, data = packet(stream)
        self.assertEqual(header, b"\x82")
        self.assertEqual(data[2:], len(TOPIC).to_bytes(2, "big") + TOPIC + b"\x00")
        control.sendall(b"\x90\x03" + data[:2] + (b"\x80" if reject else b"\x00"))
        return control

    def wait_for(self, connection, percent=None, **fields):
        for _ in range(100):
            with urlopen(self.base + "devices", timeout=3) as response:
                device, = json.load(response)
            self.assertFalse(device["simulated"])
            self.assertNotIn("093TESTP2S", json.dumps(device))
            self.assertNotIn("testonly", json.dumps(device))
            state = device["state"]
            if (state["connection"] == connection and state.get("percent") == percent
                    and fields.items() <= state.items()):
                return device
            time.sleep(.1)
        self.fail(str(device))

    def test_receives_reports_and_reconnects(self):
        self.start()
        control = self.connect()
        reports = json.loads((ROOT / "webui/tests/server/fixtures/bambu/p2s.json").read_text())["reports"]
        for report in reports[:3]:
            publish(control, TOPIC, report)
        device = self.wait_for("online", 20)
        self.assertEqual(device["state"]["slots"][0]["remaining"], 73)
        publish(control, b"device/OTHER/report", reports[-1])
        publish(control, TOPIC, {"info": {"command": "get_version", "module": [
            {"name": "ota", "sw_ver": "01.02.03.04", "sn": "093TESTP2S"}]}})
        publish(control, TOPIC, {"print": {"command": "push_status", "bed_temper": 50,
                                          "hms": [{"attr": 83886859, "code": 65540}]}})
        changed = self.wait_for("online", 20, bed_temper=50)
        self.assertEqual(changed["state"]["firmware"], "01.02.03.04")
        self.assertIn("Filament Buffer", changed["state"]["hms"][0]["message"])
        request = Request(self.base + "replay", data=json.dumps(
            dict(action="stop", revision=changed["revision"])).encode(),
            headers={"Content-Type": "application/json"})
        with self.assertRaises(HTTPError) as error:
            urlopen(request)
        self.assertEqual(error.exception.code, 409)
        control.shutdown(socket.SHUT_RDWR)
        self.assertEqual(self.wait_for("offline")["state"], {"connection": "offline"})
        control = self.connect()
        publish(control, TOPIC, reports[-1])
        self.assertNotIn("slots", self.wait_for("online", 100)["state"])

    def test_login_refused(self):
        self.start()
        self.connect(reject_login=True)
        self.wait_for("refused")

    def test_subscription_refused(self):
        self.start()
        self.connect(reject=True)
        self.wait_for("refused")

    def test_wrong_certificate_name(self):
        self.start("OTHER")
        with self.assertRaises(ssl.SSLError):
            self.connect()
        self.wait_for("offline")


if __name__ == "__main__":
    unittest.main()
