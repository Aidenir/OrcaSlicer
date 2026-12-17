"""Integration test for the Release image on an isolated Docker network.

Run only inside a disposable container. The mock listens on its own private
address because printer registration rejects loopback addresses.
"""

import tempfile
from pathlib import Path
from urllib.error import HTTPError
import json
import threading
import socket
import subprocess
import time
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
from test_lan_monitor import packet, publish
from test_sliced_archive import SlicedArchive, ROOT

ip = socket.gethostbyname(socket.gethostname())

files = {}
starts = []
controls = []
calls = []
color = ["#008870"]
swap = threading.Event()


class Mock(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{"error_code":0,"system_info":{"sn":"CC2TESTXYZ"}}')

    def do_GET(self):
        assert self.path == "/system/info?X-Token=test99"
        self.reply()

    def do_PUT(self):
        assert self.headers["X-Token"] == "test99"
        if swap.is_set():
            color[0] = "#FFFFFF"
        name = self.headers["X-File-Name"]
        data = files.setdefault(name, bytearray())
        assert self.headers["Content-Range"].startswith("bytes " + str(len(data)) + "-")
        data.extend(self.rfile.read(int(self.headers["Content-Length"])))
        if len(data) == int(self.headers["Content-Range"].split("/")[-1]):
            assert hashlib.md5(data).hexdigest() == self.headers["X-File-MD5"]
        self.reply()


def broker():
    sock = socket.create_server((ip, 1883))
    while True:
        c, _ = sock.accept()
        with c:
            f = c.makefile("rb")
            assert b"elegoo" in packet(f)[1]
            c.sendall(bytes.fromhex("20020000"))
            pid = packet(f)[1][:2]
            c.sendall(b"\x90\x04" + pid + b"\x00\x00")
            while True:
                try:
                    h, data = packet(f)
                except IndexError:
                    break
                if h == b"\xc0":
                    c.sendall(b"\xd0\x00")
                    continue
                n = int.from_bytes(data[:2], "big")
                topic = data[2 : 2 + n]
                b = json.loads(data[2 + n :])
                if topic.endswith(b"api_register"):
                    publish(
                        c,
                        b"elegoo/CC2TESTXYZ/" + b["request_id"].encode() + b"/register_response",
                        dict(error="ok"),
                    )
                elif "method" in b:
                    calls.append((b["method"], b["params"]))
                    if b["method"] == 1020:
                        name = b["params"]["filename"]
                        assert name in files and b["params"]["storage_media"] == "local"
                        starts.append(b["params"])
                    elif b["method"] == 1030:
                        controls.append(b["params"])
                    publish(
                        c,
                        topic.replace(b"api_request", b"api_response"),
                        dict(
                            id=b["id"],
                            result=dict(
                                error_code=0,
                                machine_status=dict(status=1),
                                file_list=[dict(filename="bench.gcode", size=43)],
                                history_task_list=[dict(task_name="history", task_status=1)],
                                fans=dict(fan=dict(speed=0.5)),
                                canvas_info=dict(
                                    auto_refill=True,
                                    canvas_list=[
                                        dict(
                                            connected=1,
                                            canvas_id=0,
                                            tray_list=[
                                                dict(
                                                    status=2,
                                                    tray_id=1,
                                                    filament_type="PLA",
                                                    filament_color=color[0],
                                                )
                                            ],
                                        )
                                    ],
                                ),
                                extruder=dict(temperature=22, target=0),
                            ),
                        ),
                    )


def run(tmp):
    (Path(tmp) / "web-password").write_text("disabled\n")
    proc = subprocess.Popen(
        [
            "/opt/orca/bin/orca-server",
            "--listen",
            "127.0.0.1:8123",
            "--bambu-controls",
            "--datadir",
            tmp,
            "--resources",
            "/opt/orca/resources",
        ],
        stdout=subprocess.DEVNULL,
    )
    try:
        a = SlicedArchive()
        a.base = "http://127.0.0.1:8123/api/v1/"
        for _ in range(45):
            try:
                a.api("health")
                break
            except OSError:
                if proc.poll() is not None:
                    raise RuntimeError("Server exited during startup")
                time.sleep(0.4)
        d = a.api(
            "bambu/printers",
            dict(name="CC2", transport="centauri", ip=ip, serial="", model_id="", access_code="test99"),
        )
        time.sleep(1)
        dev = a.api("bambu/devices")[0]
        assert dev["state"]["nozzle_temper"] == 22 and "test99" not in str(dev)
        a.api(
            "bambu/printers/" + d["id"] + "/command", dict(revision=dev["revision"], action="part", value=100)
        )

        a.api("printers/catalog/Elegoo/Elegoo%20Centauri%20Carbon%202", dict(installed=["0.4"]), "PUT")
        project = "projects/" + a.api("projects", {})["id"]
        a.api(project + "/import?filename=cube.obj", (ROOT / "tests/data/20mm_cube.obj").read_bytes())
        a.run_job(project + "/plates/1/slice")
        plan = a.api(project + "/print-plan", dict(plate=0))
        assert dev["state"]["canvas"][0]["loaded"] and dev["state"]["part_fan"] == 50
        assert controls == [{"fan": 255}]
        assert plan["items"][0]["materials"][0]["type"] == "PLA"
        lib = "centauri/printers/" + d["id"] + "/library"
        for action in ("list", "history", "delete"):
            time.sleep(0.5)
            rows = a.api(lib, dict(action=action, medium="local", name="bench.gcode"))
            assert (
                rows
                == {
                    "list": [dict(name="bench.gcode", size=43)],
                    "history": [dict(name="history", task_status=1)],
                    "delete": [],
                }[action]
            )
        canvas = {
            "mapping": [dict(unit=0, tray=1, tool=0, color="#008870")],
            "bed": "A",
            "external": False,
            "leveling": True,
            "timelapse": True,
        }
        for bad in (
            dict(canvas, mapping=[]),
            dict(canvas, external=True, mapping=[]),
            dict(canvas, mapping=[dict(unit=0, tray=1, tool=0, color="#FFFFFF")]),
        ):
            try:
                a.api(project + "/centauri/send", dict(plan=plan, device=d["id"], start=True, canvas=bad))
            except HTTPError as error:
                assert error.code == 409
            else:
                raise AssertionError("bad mapping accepted")
        assert not files
        for action, value, method, params in [
            ("part", 50, 1030, {"fan": 128}),
            ("aux", 0, 1030, {"aux_fan": 0}),
            ("home", 0, 1026, {"homed_axes": "xyz"}),
            ("X", -1, 1027, {"axes": "x", "distance": -1}),
            ("load", 1, 2001, {"canvas_id": 0, "tray_id": 1}),
            ("unload", 1, 2002, {"canvas_id": 0, "tray_id": 1}),
            ("level", 0, 1032, {}),
            ("vibration", 0, 1033, {}),
        ]:
            time.sleep(0.5)
            a.api(
                "bambu/printers/" + d["id"] + "/command",
                dict(revision=a.api("bambu/devices")[0]["revision"], action=action, value=value),
            )
            assert (method, params) in calls
        time.sleep(0.6)
        swap.set()
        job = a.api(project + "/centauri/send", dict(plan=plan, device=d["id"], start=True, canvas=canvas))[
            "job"
        ]
        for _ in range(120):
            state = a.api("jobs/" + job)
            if state["state"] != "running":
                break
            time.sleep(0.1)
        assert state["state"] == "failed" and not starts and len(files) == 1
        assert a.api("bambu/devices")[0]["state"]["canvas"][0]["color"] == "#FFFFFF"
        swap.clear()
        canvas["mapping"][0]["color"] = "#FFFFFF"
        time.sleep(0.6)
        for start in (False, True):
            a.run_job(project + "/centauri/send", dict(plan=plan, device=d["id"], start=start, canvas=canvas))
            assert len(starts) == int(start)
        assert starts[0]["config"] == dict(
            printer_check=True,
            delay_video=True,
            print_layout="A",
            bedlevel_force=False,
            slot_map=[dict(t=0, canvas_id=0, tray_id=1)],
        )
        assert len(files) == 3
        print("CC2 PASSED")
    finally:
        proc.terminate()
        proc.wait(timeout=12)


if __name__ == "__main__":
    threading.Thread(target=HTTPServer((ip, 80), Mock).serve_forever, daemon=True).start()
    threading.Thread(target=broker, daemon=True).start()
    with tempfile.TemporaryDirectory(dir="/data") as tmp:
        run(tmp)
