"""Loopback MQTT 3.1.1 over TLS, with the real orca-server and synthetic P2S reports."""

from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import re
import socket
import ssl
import subprocess
import tempfile
import threading
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from fake_ftps import FakeStorage, make_tls_context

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
    def start(self, serial="093TESTP2S", managed=False, storage=False, moon_port=None, model="N7"):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        if storage:
            self.storage = FakeStorage(tmp.name, connections=6)
            self.addCleanup(self.storage.listener.close)
            self.tls, ca = self.storage.tls, self.storage.config["ca_file"]
        else:
            self.tls, ca = make_tls_context(tmp.name)
        self.listener = socket.create_server(("127.0.0.1", 0))
        self.addCleanup(self.listener.close)
        self.listener.settimeout(12)
        cfg = Path(tmp.name) / "monitor.json"
        cfg.touch(mode=0o600)
        cfg.write_text(json.dumps(dict(ip="127.0.0.1", mqtt_port=self.listener.getsockname()[1],
                                       port=self.storage.config["port"] if storage else 990,
                                       serial=serial, name="Studio fixture", model_id=model,
                                       access_code="testonly", ca_file=ca)))
        flags = ["--bambu-monitor", cfg]
        if managed:
            # Provision a loopback-only fixture exactly as the registry restores it.
            folder = Path(tmp.name) / "lan-printers" / "printer-fixture"
            folder.mkdir(parents=True)
            record = folder / "printer.json"
            record.touch(mode=0o600)
            settings = dict(json.loads(cfg.read_text()), transport="direct", ca_file=str(Path(tmp.name) / ca))
            if moon_port:
                settings.update(model_id="moonraker", transport="moonraker", port=moon_port)
            record.write_text(json.dumps(settings))
            flags = ["--bambu-controls"]
        self.launch(tmp, flags)

    def launch(self, tmp, flags):
        self.home = tmp
        (Path(tmp.name) / "web-password").write_text("disabled\n")
        log = Path(tmp.name) / "monitor.log"
        with log.open("wb") as stream:
            proc = subprocess.Popen([SERVER, "--resources", ROOT / "resources", "--listen",
                                     "127.0.0.1:0", "--datadir", tmp.name, *flags],
                                    stdout=stream, stderr=subprocess.STDOUT)
        self.proc = proc
        self.addCleanup(proc.wait, timeout=5)
        self.addCleanup(proc.terminate)
        for _ in range(600):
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

    def test_family_reports_over_tls(self):
        # The test certificate fixes the serial and MQTT topic. The profile
        # and push frames come from the same fixtures as --bambu-replay.
        for filename, percent, fields in [
            ("a1mini", 15, dict(speed_mode=1, bed_temper=55, gcode_state="PAUSE")),
            ("x1c", 100, dict(lamp=True, chamber_temper=37, gcode_state="FINISH")),
            ("h2c", 2, dict(active_extruder=1, extruder_count=2, gcode_state="RUNNING")),
            ("p1p", 32, dict(nozzle_diameter=.6, gcode_state="FAILED")),
        ]:
            with self.subTest(filename=filename):
                fixture = json.loads((ROOT / "webui/tests/server/fixtures/bambu" / (filename + ".json")).read_text())
                self.start(model=fixture["model_id"])
                control = self.connect()
                for report in fixture["reports"]:
                    publish(control, TOPIC, report)
                device = self.wait_for("online", percent, **fields)
                self.assertEqual(device["model_id"], fixture["model_id"])
                # A repeated patch must not consume a revision. The next
                # change also acts as a barrier for the duplicate packet.
                publish(control, TOPIC, fixture["reports"][-1])
                publish(control, TOPIC, {"print": {"command": "push_status", "bed_temper": 39}})
                fresh = self.wait_for("online", percent, bed_temper=39)
                self.assertEqual(fresh["revision"], device["revision"] + 1)
                self.doCleanups()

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
        publish(control, TOPIC, {"print": {"command": "push_status", "bed_temper": 50, "wifi_signal": "-64dBm", "spd_mag": 124, "stg_cur": 3,
                                          "hms": [{"attr": 83886859, "code": 65540}]}})
        changed = self.wait_for("online", 20, bed_temper=50, wifi_dbm=-64, speed_percent=124, stage=3)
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

    def test_managed_commands_are_bounded_and_revision_checked(self):
        self.start(managed=True)
        control = self.connect()
        publish(control, TOPIC, {"print": {"command": "push_status", "gcode_state": "IDLE",
                                          "bed_temper": 21, "nozzle_diameter": "0.4"}})
        device = self.wait_for("online")
        self.assertEqual(device["controls"]["bed"], 110)
        self.assertNotIn("testonly", json.dumps(device))

        def command(action, value, revision=device["revision"]):
            body = json.dumps(dict(action=action, value=value, revision=revision)).encode()
            request = Request(self.base + "printers/printer-fixture/command", data=body,
                              headers={"Content-Type": "application/json"})
            with urlopen(request, timeout=6) as result:
                return json.load(result)

        for action, value in [("bed", 111), ("nozzle", 301), ("X", 0), ("Y", 11), ("resume", 0),
                              ("part", -1), ("extrude", 0), ("speed", 2), ("gcode_line", "G28")]:
            with self.assertRaises(HTTPError) as error:
                command(action, value)
            self.assertEqual(error.exception.code, 409, action)
        with self.assertRaises(HTTPError) as missing_inventory:
            command("load", 1)
        self.assertEqual(missing_inventory.exception.code, 400)
        with self.assertRaises(HTTPError):
            command("lamp", 1, revision=0)
        self.assertTrue(command("lamp", 1))
        header, data = packet(control.makefile("rb"))
        self.assertEqual(header, b"\x30")
        length = int.from_bytes(data[:2], "big")
        self.assertEqual(data[2:2 + length], b"device/093TESTP2S/request")
        self.assertEqual(json.loads(data[2 + length:])["system"]["led_mode"], "on")

    def test_ams_and_inspection_commands_use_reported_settings(self):
        self.start(managed=True)
        control = self.connect()
        publish(control, TOPIC, {"print": {
            "command": "push_status", "gcode_state": "IDLE", "nozzle_diameter": "0.4",
            "device": {"extruder": {"state": 18, "info": [{"id": 1, "temp": 210, "snow": 0}]}},
            "home_flag": 1024, "xcam": {"cfg": 384, "first_layer_inspector": True},
            "ams": {"insert_flag": True, "power_on_flag": False, "calibrate_remain_flag": False,
                    "ams": [{"id": "0", "tray": [{"id": "0", "tray_type": "PLA", "remain": 0}]}]}}})
        device = self.wait_for("online", active_tray=0, active_extruder=1)
        stream = control.makefile("rb")
        self.addCleanup(stream.close)

        def command(action, value=1, **options):
            body = json.dumps(dict(action=action, value=value, revision=device["revision"], **options)).encode()
            request = Request(self.base + "printers/printer-fixture/command", data=body,
                              headers={"Content-Type": "application/json"})
            with urlopen(request, timeout=6) as result:
                self.assertTrue(json.load(result))
            header, data = packet(stream)
            self.assertEqual(header, b"\x30")
            time.sleep(.45)
            return json.loads(data[2 + int.from_bytes(data[:2], "big"):])

        for module in ["first_layer_inspector", "unknown"]:
            with self.assertRaises(HTTPError) as error:
                command("inspection", module=module)
            self.assertEqual(error.exception.code, 409)
        settings = command("power_on_flag")["print"]
        self.assertTrue(settings["startup_read_option"])
        self.assertTrue(settings["tray_read_option"])
        self.assertFalse(settings["calibrate_remain_flag"])
        self.assertFalse(command("refill", 0)["print"]["auto_switch_filament"])
        self.assertEqual(command("rfid", 0)["print"]["slot_id"], 0)
        camera = command("inspection", module="spaghetti_detector", sensitivity="high")["xcam"]
        self.assertEqual(camera["halt_print_sensitivity"], "high")
        self.assertEqual(camera["module_name"], "spaghetti_detector")
        self.assertEqual(command("history")["print"]["nozzle_diameter"], "0.4")
        self.assertEqual(command("firmware")["info"]["command"], "get_version")
        self.assertEqual(command("extrude")["print"]["extruder_index"], 1)
        self.assertEqual(command("nozzle", 210)["print"]["extruder_index"], 1)

    def test_desktop_moonraker_preset(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        folder = Path(tmp.name) / "physical_printer"
        folder.mkdir()
        (folder / "machine.pem").write_text("test-only")
        preset = dict(host_type="moonraker", print_host="https://192.168.3.8:7126/",
                      printhost_apikey="privatekey", printhost_cafile="machine.pem")
        (folder / "Bench.json").write_text(json.dumps(preset))
        (folder / "Public.json").write_text(json.dumps(dict(preset, print_host="https://203.0.113.8/")))
        self.launch(tmp, ["--bambu-printers"])
        with urlopen(self.base.removesuffix("bambu/") + "printers/physical") as response:
            self.assertEqual(json.load(response), [dict(name="Bench", ip="192.168.3.8", port=7126, https=True)])
        for body in [dict(physical="Bench", ip="192.168.3.50"), dict(physical="Public"), dict(physical="../other")]:
            request = Request(self.base + "printers", data=json.dumps(body).encode(),
                              headers={"Content-Type": "application/json"})
            with self.assertRaises(HTTPError) as error:
                urlopen(request)
            self.assertEqual(error.exception.code, 400)

    def test_moonraker_status_and_controls(self):
        requests = []

        class Klipper(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, result):
                requests.append((self.path, self.headers.get("X-Api-Key")))
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps({"result": result}).encode())

            def do_GET(self):
                self.reply({"status": {"webhooks": {"state": "ready"}, "extruder": {"temperature": 42, "target": 0},
                                       "print_stats": {"state": "printing"}, "display_status": {"progress": .25}}})

            def do_POST(self):
                self.reply("ok")

        host = HTTPServer(("127.0.0.1", 0), Klipper)
        self.addCleanup(host.server_close)
        threading.Thread(target=host.serve_forever, daemon=True).start()
        self.addCleanup(host.shutdown)
        self.start(managed=True, moon_port=host.server_port)
        device = self.wait_for("online", 25, nozzle_temper=42, gcode_state="RUNNING")
        self.assertFalse(device["controls"]["camera"])
        for action in ["lamp", "home", "pause"]:
            data = json.dumps(dict(action=action, revision=device["revision"], value=1)).encode()
            request = Request(self.base + "printers/printer-fixture/command", data=data,
                              headers={"Content-Type": "application/json"})
            if action != "pause":
                with self.assertRaises(HTTPError):
                    urlopen(request, timeout=6)
            else:
                with urlopen(request, timeout=6) as result:
                    self.assertTrue(json.load(result))
        self.assertEqual([path for path, key in requests if "query" not in path], ["/printer/print/pause"])
        self.assertTrue(all(key == "testonly" for path, key in requests))

    def test_start_after_failed_job(self):
        from test_sliced_archive import SlicedArchive

        self.start(managed=True, storage=True)
        control = self.connect()
        api = SlicedArchive()
        api.base = self.base.removesuffix("bambu/")
        api.api("printers/catalog/BBL/Bambu%20Lab%20P2S", {"installed": ["0.4"]}, "PUT")
        project = "projects/" + api.api("projects", {})["id"]
        api.api(project + "/ops", dict(op="plate.edit", action="primitive", shape="Cube",
                size=[12, 12, 4], plate=0, revision=api.api(project)["revision"]))
        api.api(project + "/ops", dict(op="plate.edit", action="primitive", shape="Cube",
                size=[15, 15, 4], plate=0, revision=api.api(project)["revision"]))
        api.api(project + "/ops", dict(op="plate.arrange", plate=0))
        api.run_job(project + "/plates/1/slice")
        plan = api.api(project + "/print-plan", dict(plate=0))
        body = dict(device="printer-fixture", plan=plan, external=True, mapping={})
        start = project + "/bambu/start"

        def report(status, **fields):
            publish(control, TOPIC, {"print": dict(command="push_status", gcode_state=status,
                                                   nozzle_diameter="0.4", **fields)})
            self.wait_for("online", gcode_state=status, nozzle_diameter=0.4, **fields)

        for status, fields in [("FAILED", {}), ("FAILED", {"print_error": 42}),
                               ("RUNNING", {"print_error": 0}), ("PAUSE", {"print_error": 0})]:
            report(status, **fields)
            with self.assertRaises(HTTPError) as refused:
                api.api(start, body)
            self.assertEqual(refused.exception.code, 409)
        report("FAILED", print_error=0)
        api.run_job(start, body)
        header, data = packet(control.makefile("rb"))
        self.assertEqual(header, b"\x30")
        length = int.from_bytes(data[:2], "big")
        self.assertEqual(json.loads(data[2 + length:])["print"]["command"], "project_file")

        path = "bambu/printers/printer-fixture/library"
        row, = api.api(path)
        self.assertEqual(row["status"], "requested")
        selected, other = map(int, row["objects"])
        self.assertTrue(api.api(path + "/" + row["id"] + "/pick").startswith(b"\x89PNG"))
        skip = dict(action="skip", key=row["id"], ids=[selected])
        with self.assertRaises(HTTPError):
            api.api(path, skip)
        publish(control, TOPIC, {"print": dict(command="push_status", gcode_state="RUNNING",
                                                subtask_name=self.storage.filename)})
        self.wait_for("online", uploaded_name=self.storage.filename, gcode_state="RUNNING")
        for bad in ([selected, other], [999999], [], [selected, selected]):
            with self.assertRaises(HTTPError):
                api.api(path, dict(skip, ids=bad))
        time.sleep(.5)
        api.api(path, skip)
        header, data = packet(control.makefile("rb"))
        payload = json.loads(data[2 + int.from_bytes(data[:2], "big"):])["print"]
        self.assertEqual(payload["command"], "skip_objects")
        self.assertEqual(payload["obj_list"], [selected])
        publish(control, TOPIC, {"print": dict(command="push_status", s_obj=[selected])})
        self.wait_for("online", skipped_objects=[selected])
        with self.assertRaises(HTTPError):
            api.api(path, dict(skip, ids=[other]))
        report("FINISH", print_error=0)
        self.assertEqual(api.api(path)[0]["status"], "finished")
        api.run_job(path, dict(action="queue", project=project.split("/")[-1], plan=plan))
        imported = api.run_job(path, dict(action="import", name=self.storage.filename))
        _, queued, saved = api.api(path)
        self.assertEqual(imported["key"], saved["id"])
        self.assertEqual(saved["plan"]["model_id"], plan["model_id"])
        self.assertTrue(api.api(path, dict(body, action="check", key=saved["id"], plan=saved["plan"])))
        api.api(path, dict(action="move", key=saved["id"], before=queued["id"]))
        self.assertEqual(api.api(path)[1], saved)
        api.api(path, dict(action="remove", key=queued["id"]))
        previous = api.api(path)
        self.assertEqual(len(previous), 2)
        self.proc.terminate()
        self.proc.wait(timeout=10)
        self.launch(self.home, ["--bambu-controls"])
        control = self.connect()
        api.base = self.base.removesuffix("bambu/")
        self.assertEqual(api.api(path), previous)
        report("IDLE", print_error=0)
        api.run_job(path, dict(body, action="start", key=saved["id"], plan=saved["plan"]))
        header, data = packet(control.makefile("rb"))
        payload = json.loads(data[2 + int.from_bytes(data[:2], "big"):])["print"]
        self.assertEqual(payload["command"], "project_file")
        self.assertEqual(payload["url"], "ftp:///" + self.storage.filename)
        self.assertTrue(payload["subtask_name"].startswith("Orca_reprint_"))
        publish(control, TOPIC, {"print": dict(command="push_status", gcode_state="RUNNING",
                                                subtask_name=payload["subtask_name"])})
        self.wait_for("online", gcode_state="RUNNING")
        report("FAILED", print_error=42)
        self.assertEqual([r["status"] for r in api.api(path)], ["finished", "failed"])

    def test_managed_storage(self):
        self.start(managed=True, storage=True)
        control = self.connect()
        publish(control, TOPIC, {"print": {"command": "push_status", "gcode_state": "IDLE"}})
        self.wait_for("online")

        def files(action, name="demo.gcode"):
            body = json.dumps(dict(action=action, timelapse=False, name=name)).encode()
            request = Request(self.base + "printers/printer-fixture/files", data=body,
                              headers={"Content-Type": "application/json"})
            with urlopen(request, timeout=8) as response:
                return response.read() if action == "download" else json.load(response)

        self.assertIn("demo.gcode", files("list"))
        with self.assertRaises(HTTPError):
            files("delete", "../demo.gcode")
        self.assertEqual(files("download"), b"G28\n")
        self.assertTrue(files("delete"))
        self.assertEqual(self.storage.deleted, ["demo.gcode"])
        self.assertIsNone(self.storage.error)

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
