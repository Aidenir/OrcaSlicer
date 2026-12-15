"""Offline P2S archive contract test against the built orca-server."""

from fake_ftps import FakeStorage

import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parents[3]
SERVER = os.environ.get("ORCA_SERVER_BIN", ROOT / "build-webui/webui/server/orca-server")


class SlicedArchive(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.storage = FakeStorage(tmp.name)
        self.addCleanup(self.storage.listener.close)
        config = Path(tmp.name) / "storage.json"
        config.touch(mode=0o600)
        config.write_text(json.dumps(self.storage.config))
        log = Path(tmp.name) / "server.log"
        with log.open("wb") as stream:
            proc = subprocess.Popen(
                [SERVER, "--resources", ROOT / "resources", "--listen", "127.0.0.1:0",
                 "--bambu-replay", ROOT / "webui/tests/server/fixtures/bambu/p2s.json",
                 "--bambu-storage", config, "--datadir", tmp.name, "--loglevel", "1"],
                stdout=stream, stderr=subprocess.STDOUT,
            )
        self.addCleanup(proc.wait, timeout=15)
        self.addCleanup(proc.terminate)
        for _ in range(300):
            text = log.read_text(errors="replace")
            match = re.search(r"listening on (http://127\.0\.0\.1:\d+)", text)
            if match:
                self.base = match[1] + "/api/v1/"
                return
            if proc.poll() is not None:
                break
            time.sleep(0.1)
        self.fail(text)

    def api(self, path, body=None, method=None):
        raw = isinstance(body, bytes)
        data = body if raw or body is None else json.dumps(body).encode()
        mime = "application/octet-stream" if raw else "application/json"
        request = Request(self.base + path, data=data, method=method, headers={"Content-Type": mime})
        with urlopen(request, timeout=60) as response:
            if response.headers.get_content_type() == "application/json":
                return json.load(response)
            return response.read()

    def run_job(self, path, body=None):
        job = self.api(path, body or {})["job"]
        for _ in range(600):
            state = self.api("jobs/" + job)
            if state["state"] != "running":
                self.assertEqual(state["state"], "done", state.get("error"))
                return state["result"]
            time.sleep(0.1)
        self.fail("Job timed out " + job)

    def test_uploaded_thumbnail_in_gcode(self):
        self.api("presets/printer/config", {"changes": [
            {"key": "thumbnails", "value": "48x48/PNG, 96x96/PNG"}]}, "PATCH")
        project = "projects/" + self.api("projects", {})["id"]
        cube = (ROOT / "tests/data/20mm_cube.obj").read_bytes()
        scene = self.api(project + "/import?filename=cube.obj", cube)
        plate = project + "/plates/1"
        pixels = bytes([255, 0, 0, 255]) * (512 * 512)
        self.api(plate + "/thumbnail/" + str(scene["revision"]), pixels, "PUT")
        self.run_job(plate + "/slice")
        gcode = self.api(plate + "/gcode")
        for size in (48, 96):
            self.assertTrue(f"thumbnail begin {size}x{size} ".encode() in gcode)

    def test_editable_project(self):
        project = "projects/" + self.api("projects", {"name": "Layout"})["id"]
        cube = (ROOT / "tests/data/20mm_cube.obj").read_bytes()
        for name in ("left", "right"):
            self.api(f"{project}/import?filename={name}.obj", cube)
        self.api(project + "/ops", {"op": "object.move_to_plate", "objects": [1], "to": 1})
        self.api(project + "/ops", {"op": "plate.rename", "plate": 1, "name": "Spare"})
        self.api(project + "/plates/2/custom_gcodes", {"mode": "SingleExtruder", "gcodes": [
            {"print_z": 4.0, "type": "PausePrint", "extruder": 1}]}, "PUT")
        before = self.api(project + "/ops", {"op": "plate.lock", "plate": 0, "locked": True})
        revision = before["revision"]
        pixels = bytes([255, 0, 0, 255]) * (512 * 512)
        with self.assertRaises(HTTPError) as stale:
            self.api(f"{project}/plates/1/thumbnail/{revision - 1}", pixels, "PUT")
        self.assertEqual(stale.exception.code, 409)
        for plate in (1, 2):
            self.api(f"{project}/plates/{plate}/thumbnail/{revision}", pixels, "PUT")
        data = self.api(project + "/project.3mf")
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            self.assertIsNone(archive.testzip())
            self.assertIn("3D/3dmodel.model", archive.namelist())
            self.assertIn("Metadata/plate_2.png", archive.namelist())
            self.assertFalse(any(name.endswith(".gcode") for name in archive.namelist()))
        # Optional integration with a separately installed desktop OrcaSlicer binary.
        desktop = os.environ.get("ORCA_DESKTOP_BIN")
        if desktop:
            with tempfile.TemporaryDirectory() as work:
                source = Path(work) / "Layout.3mf"
                source.write_bytes(data)
                result = subprocess.run(
                    [desktop, "--allow-newer-file", "--inspect-mesh", str(source)],
                    cwd=work, stdout=subprocess.PIPE, timeout=60, check=True,
                )
                objects = json.loads(result.stdout)["objects"]
                self.assertEqual(len(objects), len(before["objects"]))
                for loaded, original in zip(objects, before["objects"]):
                    self.assertEqual(loaded["name"], original["name"])
                    self.assertEqual(loaded["instance_count"], len(original["instances"]))
                    for bound in ("min", "max"):
                        for a, b in zip(loaded["bbox_world"][bound], original["instances"][0]["bbox"][bound]):
                            self.assertAlmostEqual(a, b, places=4)
                desktop_file = Path(work) / "Desktop.3mf"
                subprocess.run(
                    [desktop, "--allow-newer-file", "--export-3mf", str(desktop_file), str(source)],
                    cwd=work, timeout=60, check=True,
                )
                back = "projects/" + self.api("projects", {})["id"]
                restored = self.api(back + "/import?filename=Desktop.3mf", desktop_file.read_bytes())
                self.assertEqual(len(restored["plates"]), len(before["plates"]))
                self.assertEqual(len(restored["objects"]), len(before["objects"]))
                for obj, original in zip(restored["objects"], before["objects"]):
                    self.assertEqual(obj["name"], original["name"])
                    self.assertEqual(obj["instances"][0]["plate"], original["instances"][0]["plate"])
                    for a, b in zip(obj["instances"][0]["transform"], original["instances"][0]["transform"]):
                        self.assertAlmostEqual(a, b, places=4)
        other = "projects/" + self.api("projects", {})["id"]
        after = self.api(other + "/import?filename=Layout.3mf", data)
        self.assertEqual(after["plates"], before["plates"])
        self.assertEqual(len(after["objects"]), 2)
        for obj, original in zip(after["objects"], before["objects"]):
            self.assertEqual(obj["name"], original["name"])
            self.assertEqual(obj["instances"][0]["plate"], original["instances"][0]["plate"])
            for a, b in zip(obj["instances"][0]["transform"], original["instances"][0]["transform"]):
                self.assertAlmostEqual(a, b, places=4)
        self.api(other + "/ops", {"op": "plate.rename", "plate": 1, "name": "Edited"})

    def test_p2s(self):
        self.api("printers/catalog/BBL/Bambu%20Lab%20P2S", {"installed": ["0.4"]}, "PUT")
        project = "projects/" + self.api("projects", {"name": "Offline"})["id"]
        cube = (ROOT / "tests/data/20mm_cube.obj").read_bytes()
        for name in ("first", "second"):
            self.api(f"{project}/import?filename={name}.obj", cube)
        self.api(project + "/ops", {"op": "object.move_to_plate", "objects": [1], "to": 1})
        for index in (1, 2):
            plate = f"{project}/plates/{index}"
            result = self.run_job(plate + "/slice")
            url = plate + "/sliced/" + result["slice_id"]
            preview = self.api(url + "/thumbnail")
            self.assertTrue(preview.startswith(b"\x89PNG\r\n\x1a\n"))
            self.assertEqual(int.from_bytes(preview[16:20], "big"), 144)
            with self.assertRaises(HTTPError) as wrong:
                self.api(plate + "/sliced/unknown/thumbnail")
            self.assertEqual(wrong.exception.code, 409)
            self.assertEqual(self.run_job(url)["name"], result["gcode_name"] + ".3mf")
            data = self.api(url)
            self.assertEqual(self.api(url), data)
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                self.assertIsNone(archive.testzip())
                prefix = f"Metadata/plate_{index}"
                self.assertEqual([p for p in archive.namelist() if p.endswith(".gcode")], [prefix + ".gcode"])
                gcode = self.api(plate + "/gcode")
                self.assertEqual(archive.read(prefix + ".gcode"), gcode)
                checksum = hashlib.md5(gcode, usedforsecurity=False).hexdigest()
                self.assertEqual(archive.read(prefix + ".gcode.md5").decode().lower(), checksum)
                for suffix in (".png", "_small.png"):
                    self.assertTrue(archive.read(prefix + suffix).startswith(b"\x89PNG\r\n\x1a\n"))
                bounds = json.loads(archive.read(prefix + ".json"))
                self.assertEqual(len(bounds["bbox_objects"]), 1)
                self.assertEqual(bounds["filament_ids"], [0])
                xml = ET.fromstring(archive.read("Metadata/slice_info.config"))
                meta = {e.get("key"): e.get("value") for e in xml.findall("plate/metadata")}
                self.assertEqual(meta["index"], str(index))
                self.assertEqual(meta["printer_model_id"], "N7")
                self.assertEqual(meta["prediction"], str(int(result["print_time"])))
                self.assertAlmostEqual(float(meta["weight"]), result["filament_weight_g"], delta=0.01)
                filament = xml.find("plate/filament")
                self.assertEqual(filament.get("type"), "PLA")
                self.assertTrue(filament.get("tray_info_idx").startswith("G"))
                self.assertEqual(bounds["filament_colors"], [filament.get("color")])
        plan = self.api(project + "/print-plan", {"plate": None})
        for item in plan["items"]:
            self.assertTrue(item["has_thumbnail"])
            self.assertGreater(item["weight_g"], 0)
            self.assertEqual(item["nozzle_diameters"], [0.4])
        self.assertNotIn("storage", plan)
        upload = project + "/bambu/upload"
        single = self.api(project + "/print-plan", {"plate": 1})
        self.assertEqual(single["storage"], "Test storage")
        self.assertNotIn("testonly", json.dumps(single))
        for bad in (plan, dict(single, storage="different"), dict(single, revision=-1)):
            with self.assertRaises(HTTPError) as refused:
                self.api(upload, bad)
            self.assertEqual(refused.exception.code, 409)
        try:
            sent = self.run_job(upload, single)
        finally:
            if self.storage.error:
                raise self.storage.error
        self.assertEqual(sent["name"], self.storage.filename)
        self.assertRegex(sent["name"], r"^Orca_plate_2_[a-f0-9]+\.gcode\.3mf$")
        self.assertEqual(self.storage.data, data)
        self.assertEqual(self.api("bambu/storage"), {"name": "Test storage", "model_id": "N7"})
        with self.assertRaises(HTTPError) as unknown:
            self.api("bambu/storage/other", {})
        self.assertEqual(unknown.exception.code, 404)
        try:
            prints = self.run_job("bambu/storage/prints")
            self.assertEqual(prints["files"], [sent["name"], "demo.gcode"])
            videos = self.run_job("bambu/storage/timelapse")
            self.assertEqual(videos["files"], ["clip.MP4", "test.avi"])
        finally:
            if self.storage.error:
                raise self.storage.error
        self.assertEqual(plan["model_id"], "N7")
        self.assertEqual(plan["items"][0]["materials"][0]["type"], "PLA")
        device = self.api("bambu/devices")[0]
        request = {"device": device["id"], "slots": device["state"]["slots"],
                   "plan": plan, "mapping": {"0": 0}}
        check = project + "/bambu/check"
        self.assertEqual(device["print_options"]["bed_leveling"], ["off", "on", "auto"])
        request["options"] = {"bed_leveling": "auto", "flow_calibration": "on", "timelapse": True}
        result = self.api(check, request)
        self.assertTrue(result["simulated"])
        self.assertEqual(result["plates"], [
            {"plate": i, "plate_index": i + 1, "ams_mapping": [0], "task_use_ams": True,
             "task_bed_leveling": False, "auto_bed_leveling": 2, "task_flow_cali": True,
             "auto_flow_cali": 1, "task_record_timelapse": True} for i in range(2)])
        with self.assertRaises(HTTPError) as invalid:
            self.api(check, dict(request, options={"timelapse": "false"}))
        self.assertEqual(invalid.exception.code, 400)
        with self.assertRaises(HTTPError) as incompatible:
            self.api(check, dict(request, mapping={"0": 2}))
        self.assertEqual(incompatible.exception.code, 409)
        self.api(project + "/ops", {"op": "plate.add"})
        with self.assertRaises(HTTPError) as failed:
            self.api(url)
        self.assertEqual(failed.exception.code, 409)
        with self.assertRaises(HTTPError) as old_image:
            self.api(url + "/thumbnail")
        self.assertEqual(old_image.exception.code, 409)
        with self.assertRaises(HTTPError) as stale:
            self.api(check, request)
        self.assertEqual(stale.exception.code, 409)


if __name__ == "__main__":
    unittest.main()
