"""Offline P2S archive contract test against the built orca-server."""

from fake_ftps import FakeStorage

import hashlib
import io
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import tempfile
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import xml.etree.ElementTree as ET
import zipfile
import zlib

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
        self.directory = Path(tmp.name)
        (self.directory / "web-password").write_text("disabled\n")
        self.start_server()

    def start_server(self):
        config = self.directory / "storage.json"
        log = self.directory / "server.log"
        with log.open("wb") as stream:
            proc = subprocess.Popen(
                [SERVER, "--resources", ROOT / "resources", "--listen", "127.0.0.1:0",
                 "--bambu-replay", ROOT / "webui/tests/server/fixtures/bambu/p2s.json",
                 "--bambu-storage", config, "--datadir", self.directory, "--loglevel", "1"],
                stdout=stream, stderr=subprocess.STDOUT,
            )
        self.proc = proc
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

    def api(self, path, body=None, method=None, project=None):
        raw = isinstance(body, bytes)
        data = body if raw or body is None else json.dumps(body).encode()
        mime = "application/octet-stream" if raw else "application/json"
        request = Request(self.base + path, data=data, method=method, headers={"Content-Type": mime})
        if project:
            request.add_header("X-Orca-Project", project)
        with urlopen(request, timeout=60) as response:
            if response.headers.get_content_type() == "application/json":
                return json.load(response)
            return response.read()

    def run_job(self, path, body=None, *, expected_error=None):
        job = self.api(path, body or {})["job"]
        for _ in range(600):
            state = self.api("jobs/" + job)
            if state["state"] != "running":
                if expected_error is not None:
                    self.assertEqual(state["state"], "failed")
                    self.assertIn(expected_error, state["error"])
                    return
                self.assertEqual(state["state"], "done", state.get("error"))
                return state["result"]
            time.sleep(0.1)
        self.fail("Job timed out " + job)

    def test_migrate_filaments(self):
        self.api("printers/catalog/BBL/Bambu%20Lab%20P2S", {"installed": ["0.4"]}, "PUT")
        path = "presets/migrate-filaments"
        parent = "Bambu PA6-CF @BBL P2S"
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as archive:
            archive.writestr("filament/Legacy.json", json.dumps({
                "name": "Legacy", "filament_settings_id": ["Legacy"], "inherits": parent,
                "from": "User", "version": "2.4.0.0", "is_custom_defined": "0",
                "filament_cost": ["25"]}))
        self.assertEqual(self.api("presets/bundle", data.getvalue())["imported"], 1)
        preview = self.api(path, {})["profiles"]
        self.assertEqual(len(preview), 1)
        self.assertEqual(preview[0]["preset"], "Legacy")
        self.assertIn("Bambu Lab P2S 0.6 nozzle", preview[0]["printers"])
        with self.assertRaises(HTTPError) as error:
            self.api(path, {"confirm": []})
        self.assertEqual(error.exception.code, 409)
        result = self.api(path, {"confirm": preview})
        self.assertEqual(result["failed"], [])
        with zipfile.ZipFile(self.directory / result["backup"]) as backup:
            original, = [n for n in backup.namelist() if n.endswith("/Legacy.json")]
            self.assertNotIn("compatible_printers", json.loads(backup.read(original)))
        self.assertEqual(self.api(path, {"confirm": preview})["profiles"], [])
        self.assertEqual(len(list(self.directory.glob("filament_preset_migration_*.zip"))), 1)

    def test_inspect_gcode(self):
        self.api("printers/catalog/BBL/Bambu%20Lab%20P2S", {"installed": ["0.4"]}, "PUT")
        root = "projects/" + self.api("projects", {})["id"]
        self.api(root + "/import?filename=test.obj", (ROOT / "tests/data/20mm_cube.obj").read_bytes())
        plate = root + "/plates/1"
        self.run_job(plate + "/slice")
        before = self.api(root)
        code = self.api(plate + "/gcode")
        before_time = self.api(plate + "/slice")["print_time"]
        request = Request(self.base + "inspect-gcode", data=code, headers={"Content-Type": "application/octet-stream"})
        with urlopen(request, timeout=60) as response:
            stream = response.read()
            seconds = float(response.headers["X-Orca-Print-Time"])
        self.assertEqual(stream[:4], b"OVGC")
        count = struct.unpack_from("<I", stream, 12)[0]
        self.assertGreater(count, 1000)
        vertices = list(struct.iter_unpack("<16fII4B", stream[-76 * count:]))
        self.assertEqual(len({v[17] for v in vertices}), 100)
        self.assertAlmostEqual(seconds, before_time, delta=2)
        self.assertGreater(seconds, sum(v[10] for v in vertices))
        for bad in [b"broken", b"\x00", b"G1 X4 Y2\n"]:
            with self.assertRaises(HTTPError) as error:
                self.api("inspect-gcode", bad)
            self.assertIn(error.exception.code, (400, 422))
        self.assertEqual(before, self.api(root))
        self.assertEqual(code, self.api(plate + "/gcode"))

    def test_model_preview(self):
        before = self.api("projects")
        cube = (ROOT / "tests/data/20mm_cube.obj").read_bytes()
        mesh = self.api("model-preview/obj", cube)
        magic, version, vertices, faces = struct.unpack_from("<4sIII", mesh)
        self.assertEqual((magic, version, faces), (b"OMSH", 1, 12))
        self.assertEqual(len(mesh), 16 + 12 * (vertices + faces))
        for fmt, code in [("txt", 400), ("stl", 422)]:
            with self.assertRaises(HTTPError) as error:
                self.api("model-preview/" + fmt, b"invalid")
            self.assertEqual(error.exception.code, code)
        self.assertEqual(before, self.api("projects"))

    def test_mesh_export(self):
        self.api("printers/catalog/BBL/Bambu%20Lab%20P2S", {"installed": ["0.4"]}, "PUT")
        root = "projects/" + self.api("projects", {})["id"]
        cube = (ROOT / "tests/data/20mm_cube.obj").read_bytes()
        for i in range(2):
            self.api(f"{root}/import?filename=part{i}.obj", cube)
            scene = self.api(root + "/ops", dict(op="instance.transform", object=i, instance=0,
                                                  position=[100 + i * 50, 100, 10]))
        for fmt, index, count, width in [("stl", None, 1, 70), ("drc", None, 1, 70),
                                          ("3mf", None, 2, 70), ("stl", 1, 1, 20), ("drc", 0, 1, 20)]:
            with self.subTest(format=fmt, index=index):
                request = dict(format=fmt, revision=scene["revision"])
                if index is not None:
                    request["object"] = index
                data = self.api(root + "/mesh-export", request)
                other = "projects/" + self.api("projects", {})["id"]
                loaded = self.api(other + "/import?filename=model." + fmt, data)
                self.assertEqual(len(loaded["objects"]), count)
                boxes = [o["instances"][0]["bbox"] for o in loaded["objects"]]
                self.assertAlmostEqual(max(b["max"][0] for b in boxes) - min(b["min"][0] for b in boxes),
                                       width, places=2)
                if fmt == "3mf":
                    self.assertAlmostEqual(boxes[0]["min"][0], 90, places=2)
        with self.assertRaises(HTTPError) as error:
            self.api(root + "/mesh-export", dict(format="stl", revision=scene["revision"]-1))
        self.assertEqual(error.exception.code, 409)

    def test_editable_curves_and_compatibility(self):
        pid = self.api("projects", {})["id"]
        root = "projects/" + pid

        def values(kind):
            return self.api("presets/" + kind + "/config", project=pid)["values"]

        def edit(kind, **changes):
            self.api("presets/" + kind + "/config", {
                "changes": [dict(key=k, value=v) for k, v in changes.items()]}, "PATCH", pid)

        original = values("filament")
        original_name = self.api("presets", project=pid)["filament"]["selected"][0]
        ramming = '"130 105 6.6 6.8| 0.125 6.6 0.375 6.8"'
        edit("filament", filament_ramming_parameters=ramming)
        self.api("presets/filament/discard", {}, project=pid)
        self.assertEqual(values("filament"), original)
        edit("filament", filament_ramming_parameters=ramming)
        self.api("presets/filament/save", {"name": "Custom ramming"}, project=pid)
        self.assertEqual(values("filament")["filament_ramming_parameters"], ramming)
        printers = '"MyKlipper 0.4 nozzle";"Unavailable printer"'
        edit("print", compatible_printers=printers)
        self.api("presets/print/save", {"name": "Filtered process"}, project=pid)
        edit("print", compatible_printers="")
        self.api("presets/print/discard", {}, project=pid)
        self.assertEqual(values("print")["compatible_printers"], printers)
        edit("print", small_area_infill_flow_compensation="1", small_area_infill_flow_compensation_model="0,0;1,1")
        before = values("print")
        with self.assertRaises(HTTPError) as error:
            edit("print", spiral_mode="1")
        self.assertEqual(json.load(error.exception)["id"], "spiral_mode")
        self.assertEqual(values("print"), before)
        self.api(root + "/import?filename=cube.obj", (ROOT / "tests/data/20mm_cube.obj").read_bytes())
        self.run_job(root + "/plates/1/slice")
        code = self.api(root + "/plates/1/gcode")
        self.assertIn(b"; small_area_infill_flow_compensation_model = 0,0;1,1", code)
        self.assertIn(b"; filament_ramming_parameters = " + ramming.encode(), code)
        self.api("presets/print/discard", {}, project=pid)
        state = self.api("presets/select", {"type": "printer", "name": "MyKlipper 0.2 nozzle"}, project=pid)
        self.assertNotIn("Filtered process", [row["name"] for row in state["print"]["presets"]])
        self.api("presets/select", {"type": "filament", "name": original_name}, project=pid)
        self.assertEqual(values("filament")["filament_ramming_parameters"], original["filament_ramming_parameters"])

    def test_motion_towers(self):
        pid = self.api("projects", {})["id"]
        root = "projects/" + pid
        before = self.api("presets/print/config", project=pid)["values"]
        self.assertEqual(self.api("presets/printer/config", project=pid)["values"]["gcode_flavor"], "klipper")
        for plate, (kind, start, end, command) in enumerate([
            ("cornering", 1, 15, b"SQUARE_CORNER_VELOCITY="),
            ("frequency", 15, 110, b"SHAPER_FREQ_X="),
            ("damping", 0, 0.4, b"DAMPING_RATIO_X="),
        ], 2):
            op = dict(op="plate.calibrate", kind=kind, start=start, end=end, step=1)
            with self.assertRaises(HTTPError):
                self.api(root + "/ops", dict(op, start=end))
            self.api(root + "/ops", op)
            target = f"{root}/plates/{plate}"
            self.run_job(target + "/slice")
            code = self.api(target + "/gcode")
            values = [float(v) for v in re.findall(command + rb"([0-9.]+)", code)]
            # Same ranges and models as desktop calibration_generate_test on MyKlipper 0.4.
            expected = {"frequency": (301, 299), "damping": (301, 298), "cornering": (501, 499)}
            self.assertEqual((self.api(target + "/slice")["layers"], len(set(values))), expected[kind])
            self.assertAlmostEqual(max(values), end, delta=max(0.01, end * 0.02))
        self.assertEqual(before, self.api("presets/print/config", project=pid)["values"])

    def test_speed_towers(self):
        self.api("printers/catalog/BBL/Bambu%20Lab%20P2S", {"installed": ["0.4"]}, "PUT")
        pid = self.api("projects", {})["id"]
        root = "projects/" + pid
        before = self.api("presets/print/config", project=pid)["values"]
        with self.assertRaises(HTTPError):
            self.api(root + "/ops", dict(op="plate.calibrate", kind="frequency", start=15, end=110, step=1))
        for plate, kind, start, end, step in [(2, "volumetric", 5, 8, 0.5), (3, "vfa", 40, 60, 10)]:
            op = dict(op="plate.calibrate", kind=kind, start=start, end=end, step=step)
            with self.assertRaises(HTTPError):
                self.api(root + "/ops", dict(op, step=0))
            scene = self.api(root + "/ops", op)
            self.assertEqual(len(scene["plates"]), plate)
            target = f"{root}/plates/{plate}"
            self.run_job(target + "/slice")
            code = self.api(target + "/gcode")
            feeds = set(re.findall(rb"^G1 .*?F([0-9.]+)", code, re.M))
            self.assertGreater(len(feeds), 2)
            if kind == "vfa":
                for speed in [2400, 3000, 3600]:
                    self.assertIn(str(speed).encode(), feeds)
        self.assertEqual(before, self.api("presets/print/config", project=pid)["values"])

    def test_prime_tower_placement(self):
        self.api("printers/catalog/BBL/Bambu%20Lab%20P2S", {"installed": ["0.4"]}, "PUT")
        pid = self.api("projects", {})["id"]
        root = "projects/" + pid
        self.api(root + "/import?filename=cube.obj", (ROOT / "tests/data/20mm_cube.obj").read_bytes())
        self.api("presets/filaments", {"count": 2}, "PUT", pid)
        self.api(root + "/ops", dict(op="object.edit", object=0, volume=0, action="paint",
                                     channel="material", faces=[[4, 2], [5, 2]]))
        settings = "Metadata/project_settings.config"
        data = self.api(root + "/project.3mf")

        def with_tower(x, y):
            out = io.BytesIO()
            with zipfile.ZipFile(io.BytesIO(data)) as src, zipfile.ZipFile(out, "w") as dst:
                for name in src.namelist():
                    blob = src.read(name)
                    if name == settings:
                        config = dict(json.loads(blob), enable_prime_tower="1", wipe_tower_x=[str(x)], wipe_tower_y=[str(y)])
                        blob = json.dumps(config).encode()
                    dst.writestr(name, blob)
            target = "projects/" + self.api("projects", {})["id"]
            self.api(target + "/import?filename=cube.3mf&settings=project", out.getvalue())
            return target

        for x, y in [(15, 255), (120, 120), (50, 50)]:
            with self.subTest(x=x, y=y):
                target = with_tower(x, y)
                self.run_job(target + "/plates/1/slice")
                code = self.api(target + "/plates/1/gcode")
                self.assertIn(b"WIPE_TOWER_START", code)
                position = tuple(float(re.search(rb"; wipe_tower_" + axis + rb" = ([0-9.]+)", code)[1])
                                 for axis in (b"x", b"y"))
                self.assertEqual(position == (x, y), (x, y) == (50, 50))
                with zipfile.ZipFile(io.BytesIO(self.api(target + "/project.3mf"))) as archive:
                    saved = json.loads(archive.read(settings))
                    self.assertEqual((saved["wipe_tower_x"], saved["wipe_tower_y"]), ([str(x)], [str(y)]))

        target = with_tower(120, 120)
        self.api(target + "/ops", dict(op="instance.transform", object=0, scale=[11, 11, 1]))
        self.run_job(target + "/plates/1/slice", expected_error="No clear space for the prime tower")

    def test_project_filament_palette(self):
        source = self.api("projects", {})["id"]
        target = self.api("projects", {}, project=source)["id"]
        initial = self.api("presets", project=source)["filament"]
        colors = ["#FFFFFF", "#FFFFFF", "#2850E0", "#AF7933", "#00AE42"]
        slots = [dict(name=initial["selected"][0], color=color) for color in colors]
        self.api("presets/filaments/assign", dict(selected=initial["selected"], colors=initial["colors"],
                                                slots=slots), "PUT", source)
        root = "projects/" + source
        cube = (ROOT / "tests/data/20mm_cube.obj").read_bytes()
        self.api(root + "/import?filename=cube.obj", cube)
        self.api(root + "/ops", dict(op="object.set_filament", objects=[0], filament=5))
        archive = self.api(root + "/project.3mf")
        path = "projects/" + target + "/import?filename=palette.3mf"
        self.assertEqual(self.api(path, archive)["objects"][0]["filament"], 5)
        imported = self.api("presets", project=target)["filament"]
        self.assertEqual(imported["colors"], colors)
        self.assertEqual(imported["selected"], [slot["name"] for slot in slots])
        self.assertEqual(self.api("presets/flush", project=target)["slots"], list(range(5)))
        # Adding more geometry must leave the edited project palette intact.
        self.api("presets/filaments", {"count": 6, "colour": "#234567"}, "PUT", target)
        self.api(path, archive)
        self.assertEqual(self.api("presets", project=target)["filament"]["colors"], colors + ["#234567"])
        self.assertEqual(self.api("presets", project=source)["filament"]["colors"], colors)

    def test_remove_last_filament(self):
        pid = self.api("projects", {})["id"]
        root = "projects/" + pid
        self.api(root + "/import?filename=cube.obj", (ROOT / "tests/data/20mm_cube.obj").read_bytes())
        palette = self.api("presets/filaments", {"count": 3}, "PUT", pid)["filament"]
        self.api(root + "/ops", dict(op="object.set_filament", objects=[0], filament=3))
        self.api(root + "/ops", dict(op="volume.set_filament", object=0, volumes=[0], filament=1))
        scene = self.api(root + "/ops", dict(op="object.edit", object=0, volume=0, action="paint",
                                              channel="material", faces=[[0, 3], [1, 1]]))
        remove = dict(slot=3, replacement=2, revision=scene["revision"])
        for invalid in [dict(remove, replacement=3), dict(remove, slot=4), dict(remove, revision=0)]:
            with self.assertRaises(HTTPError):
                self.api(root + "/remove-filament", invalid)
        self.assertEqual(self.api(root)["revision"], scene["revision"])
        updated = self.api(root + "/remove-filament", remove)["filament"]
        self.assertEqual(updated["colors"], palette["colors"][:2])

        def check(project, slot):
            obj = project["objects"][0]
            self.assertEqual(obj["filament"], slot)
            self.assertEqual(obj["volumes"][0]["filament"], 1)
            self.assertEqual(obj["volumes"][0]["painting"]["material"], [[0, slot], [1, 1]])
            self.assertEqual(len(self.api("presets", project=pid)["filament"]["selected"]), slot)

        check(self.api(root), 2)
        check(self.api(root + "/undo", {}), 3)
        check(self.api(root + "/redo", {}), 2)

    def test_project_surface(self):
        self.api("printers/catalog/BBL/Bambu%20Lab%20P2S", {"installed": ["0.4"]}, "PUT")
        pid = self.api("projects", {})["id"]
        root = "projects/" + pid
        printer = self.api("presets", project=pid)["printer"]["selected"]
        def choose(surface):
            return self.api("presets/bed", dict(printer=printer, surface=surface), "PUT", pid)["bed"]["selected"]

        with self.assertRaises(HTTPError) as error:
            choose("not a surface")
        self.assertEqual(error.exception.code, 422)
        self.assertEqual(choose("Textured PEI Plate"), "Textured PEI Plate")
        other = self.api("projects", {}, project=pid)["id"]
        cube = (ROOT / "tests/data/20mm_cube.obj").read_bytes()
        for name in ("first", "second"):
            self.api(f"{root}/import?filename={name}.obj", cube)
        scene = self.api(root + "/ops", {"op": "object.move_to_plate", "objects": [1], "to": 1})
        edit = dict(plate=1, key="curr_bed_type")
        self.api(root + "/settings", dict(edit, revision=scene["revision"], value="Textured PEI Plate"))
        self.run_job(root + "/plates/1/slice")
        review = self.api(root + "/print-plan", {"plate": 0})
        self.assertEqual(review["items"][0]["bed_type"], "textured_plate")
        gcode = self.api(root + "/plates/1/gcode")
        self.assertIn(b"; curr_bed_type = Textured PEI Plate", gcode)
        self.assertIn(b"M190 S55", gcode)
        self.assertIn(b"; textured_plate_temp_initial_layer = 55", gcode)
        self.assertEqual(choose("High Temp Plate"), "High Temp Plate")
        self.assertTrue(self.api(root + "/plates/1/slice")["stale"])
        self.assertEqual(self.api("presets", project=other)["bed"]["selected"], "Textured PEI Plate")
        scene = self.api(root)
        self.assertEqual([p["bed_type"] for p in scene["plates"]], ["hot_plate", "textured_plate"])
        archive = self.api(root + "/project.3mf")
        self.api(root + "/settings", dict(edit, revision=scene["revision"]))
        self.assertEqual(self.api(root)["plates"][1]["bed_type"], "hot_plate")
        choose("Textured PEI Plate")
        imported = self.api("projects", {}, project=pid)["id"]
        reopened = self.api("projects/" + imported + "/import?filename=test.3mf", archive)
        self.assertEqual([p["bed_type"] for p in reopened["plates"]], ["hot_plate", "textured_plate"])
        fresh = self.api("projects", {}, project=imported)["id"]
        self.assertEqual(self.api("presets", project=fresh)["bed"]["selected"], "Textured PEI Plate")

    def test_surface_per_printer(self):
        p2s, cc2 = "Bambu Lab P2S 0.4 nozzle", "Elegoo Centauri Carbon 2 0.4 nozzle"
        self.api("printers/catalog/BBL/Bambu%20Lab%20P2S", {"installed": ["0.4"]}, "PUT")
        self.api("printers/catalog/Elegoo/Elegoo%20Centauri%20Carbon%202", {"installed": ["0.4"]}, "PUT")
        pid = self.api("projects", {})["id"]

        def use(printer):
            self.api("presets/select", {"type": "printer", "name": printer}, project=pid)
            return self.api("presets", project=pid)["bed"]

        def choose(printer, other):
            bed = use(printer)
            self.assertTrue(bed["types_selectable"], printer)
            surface = next((t for t in bed["types"] if t != bed["selected"] and t != other), None)
            self.assertIsNotNone(surface, printer + " offers no other plate type")
            self.api("presets/bed", dict(printer=printer, surface=surface), "PUT", pid)
            return surface

        default = use(cc2)["selected"]
        self.assertEqual(default, "Textured PEI Plate")
        first = choose(p2s, None)
        second = choose(cc2, first)
        self.assertNotEqual(second, default)
        self.assertEqual(use(p2s)["selected"], first)
        self.assertEqual(use(cc2)["selected"], second)

        # The choice outlives the server.
        self.proc.terminate()
        self.proc.wait(timeout=15)
        self.start_server()
        pid = self.api("projects", {})["id"]
        self.assertEqual(self.api("presets", project=pid)["bed"]["selected"], second)
        self.assertEqual(use(p2s)["selected"], first)

    def test_native_presets(self):
        # Saved in a fresh 2.6.0-dev desktop workspace through MCP preset_save.
        folder = Path(__file__).parent / "fixtures" / "desktop"
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as archive:
            for kind in ("printer", "process", "filament"):
                file = folder / ("Desktop " + kind + ".json")
                archive.write(file, kind + "/" + file.name)
        self.assertEqual(self.api("presets/bundle", data.getvalue())["imported"], 3)
        self.assertEqual(self.api("presets/bundle", data.getvalue())["skipped"], 3)
        with zipfile.ZipFile(io.BytesIO(self.api("presets/bundle"))) as exported:
            self.assertEqual(len(exported.namelist()), 3)
            for path in exported.namelist():
                saved = json.loads(exported.read(path))
                original = json.loads((folder / (saved["name"] + ".json")).read_text())
                self.assertEqual(saved["inherits"], original["inherits"])

    def test_desktop_profiles(self):
        for kind, name in [("printer", "Workshop"), ("filament", "Blue PLA")]:
            self.api(f"presets/{kind}/save", {"name": name})
        archive = self.api("presets/bundle")
        with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
            profiles = [json.loads(bundle.read(path)) for path in bundle.namelist()]
        self.assertEqual({p["name"] for p in profiles}, {"Workshop", "Blue PLA"})
        for preset in profiles:
            self.assertNotIn("printhost_apikey", preset)
            key = "printer_settings_id" if "printer_settings_id" in preset else "filament_settings_id"
            preset["name"] += " Imported"
            preset[key] = [preset["name"]] if isinstance(preset[key], list) else preset["name"]
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as bundle:
            bundle.writestr("bundle_structure.json", json.dumps({"bundle_type": "printer config bundle"}))
            for p in profiles:
                folder = "printer" if "printer_settings_id" in p else "filament"
                bundle.writestr(folder + "/" + p["name"] + ".json", json.dumps(p))
        self.assertEqual(self.api("presets/bundle", data.getvalue())["imported"], 2)
        self.assertEqual(self.api("presets/bundle", data.getvalue())["skipped"], 2)
        with zipfile.ZipFile(io.BytesIO(self.api("presets/bundle"))) as exported:
            self.assertEqual(len(exported.namelist()), 4)

    def test_bed_assets(self):
        image = b'<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><circle r="5"/></svg>'
        model = bytes(80) + struct.pack("<I12fH", 1, 0, 0, 1, 0, 0, 0, 10, 0, 0, 0, 10, 0, 0)
        prefix = "presets/bed-assets/"
        with self.assertRaises(HTTPError):
            self.api(prefix + "png", b"bad")
        texture = self.api(prefix + "svg", image)["name"]
        self.assertEqual(self.api(prefix + texture), image)
        self.api("presets/printer/config", {"changes": [{"key":"bed_custom_texture", "value":texture}]}, "PATCH")
        self.assertEqual(self.api("presets")["bed"]["custom_texture"], texture)
        self.api("presets/printer/save", {"name":"My bed"})
        with zipfile.ZipFile(io.BytesIO(self.api("presets/bundle"))) as z:
            manifest = json.loads(z.read("bundle_structure.json"))
            name = next(iter(manifest["printer_asset"]))
            self.assertEqual(z.read(manifest["printer_asset"][name]["bed_custom_texture"]), image)
            preset = json.loads(z.read(name))
            preset["name"] = preset["printer_settings_id"] = "Desktop bed"
        def package(path):
            data = io.BytesIO()
            with zipfile.ZipFile(data, "w") as archive:
                entry = "printer/Desktop bed.json"
                assets = {entry: {"bed_custom_model":path, "bed_custom_texture":"bed/0/texture.svg"}}
                archive.writestr("bundle_structure.json",json.dumps({"printer_asset":assets, "printer_config":[entry]}))
                archive.writestr(entry,json.dumps(preset))
                archive.writestr("bed/0/model.stl",model)
                archive.writestr("bed/0/texture.svg",image)
            return data.getvalue()
        with self.assertRaises(HTTPError):
            self.api("presets/bundle", package("bed/../model.stl"))
        self.assertEqual(self.api("presets/bundle",package("bed/0/model.stl"))["imported"],1)
        with zipfile.ZipFile(io.BytesIO(self.api("presets/bundle"))) as z:
            assets = json.loads(z.read("bundle_structure.json"))["printer_asset"]
            fields = next(v for k, v in assets.items() if "Desktop bed" in k)
            self.assertEqual(z.read(fields["bed_custom_model"]),model)
            self.assertEqual(z.read(fields["bed_custom_texture"]),image)

    def contact(self, scene, volume, direction):
        obj = scene["objects"][0]
        part = obj["volumes"][volume]
        data = self.api("blobs/" + part["mesh"])
        vertices, faces = struct.unpack_from("<II", data, 8)
        def world(i):
            point = struct.unpack_from("<fff", data, 16 + 12*i)
            for matrix in [part["transform"], obj["instances"][0]["transform"]]:
                point = [sum(matrix[4*j+k]*v for j, v in enumerate([*point, 1])) for k in range(3)]
            return point
        def center(face):
            indices = struct.unpack_from("<III", data, 16 + 12*(vertices + face))
            return [sum(coords)/3 for coords in zip(*(world(i) for i in indices))]
        return max(((i, center(i)) for i in range(faces)), key=lambda row: row[1][2]*direction)

    def test_angled_cut_and_surface(self):
        project = "projects/" + self.api("projects", {})["id"]
        ops = project + "/ops"
        cube = (ROOT / "tests/data/20mm_cube.obj").read_bytes()
        self.api(project + "/import?filename=cube.obj", cube)
        op = dict(op="object.edit", object=0, volume=0)
        plane = dict(op, action="cut", pins=[], height=14, tilt=32, azimuth=20)
        with self.assertRaises(HTTPError):
            self.api(ops, dict(plane, tilt=91))
        split = self.api(ops, plane)
        self.assertEqual(len(split["objects"]), 2)
        self.run_job(project + "/plates/1/slice")
        project = "projects/" + self.api("projects", {})["id"]
        scene = self.api(project + "/ops", dict(op="plate.edit", action="primitive", plate=0,
                         shape="Sphere", size=[32], revision=self.api(project)["revision"]))
        face, point = self.contact(scene, 0, 1)
        text = dict(op, action="text", face=face, point=point, size=6, depth=1,
                    surface=True, content="AB", engrave=False)
        curved = self.api(project + "/ops", text)
        self.assertEqual(len(curved["objects"][0]["volumes"]), 2)
        self.run_job(project + "/plates/1/slice")
        self.api(project + "/undo", {})
        flat = self.api(project + "/ops", dict(text, surface=False))
        self.assertNotEqual(flat["objects"][0]["volumes"][1]["mesh"], curved["objects"][0]["volumes"][1]["mesh"])

    def test_flush_volumes(self):
        project = self.api("projects", {})["id"]
        self.api("presets/filaments", {"count": 2}, "PUT", project)
        path = "presets/flush"
        initial = self.api(path, project=project)
        self.assertEqual(initial["slots"], [0, 1])
        self.assertEqual(len(initial["calculated"]), len(initial["matrix"]))
        update = dict(initial, matrix=[0, 240, 355, 0], multipliers=[.65])
        for bad in [dict(update, multipliers=[4]), dict(update, matrix=[0]), dict(update, project="other")]:
            with self.assertRaises(HTTPError):
                self.api(path, bad, "PUT", project)
        self.api(path, update, "PUT", project)
        with self.assertRaises(HTTPError) as error:
            self.api(path, initial, "PUT", project)
        self.assertEqual(error.exception.code, 409)
        saved = self.api(path, project=project)
        self.assertEqual(saved["matrix"], update["matrix"])
        self.assertEqual(saved["multipliers"], update["multipliers"])

    def test_assembly_and_displacement(self):
        project = "projects/" + self.api("projects", {})["id"]
        cube = (ROOT / "tests/data/20mm_cube.obj").read_bytes()
        scene = self.api(project + "/import?filename=cube.obj", cube)
        self.assertIn("bed_type", scene["plates"][0])
        op = dict(op="object.edit", object=0, volume=0)
        texture = dict(op, action="displace", width=4, height=4, pixels=[0, 255, 0, 255] * 4,
                       depth=.3, size=6, rotation=0, resolution=1)
        with self.assertRaises(HTTPError):
            self.api(project + "/ops", dict(texture, width=600))
        preview = self.api(project + "/texture-preview", dict(texture, revision=scene["revision"]))
        self.assertEqual(self.api(project)["revision"], scene["revision"])
        stack = dict(op, action="displace", resolution=1, textures=[texture, dict(texture, rotation=90, depth=.1)])
        for invalid in [[], [texture] * 9, [texture, dict(texture, pixels=[])]]:
            with self.assertRaises(HTTPError):
                self.api(project + "/ops", dict(stack, textures=invalid))
        layered = self.api(project + "/texture-preview", dict(stack, revision=scene["revision"]))
        self.assertNotEqual(layered, preview)
        self.assertNotEqual(layered, self.api(project + "/texture-preview",
                            dict(stack, textures=stack["textures"][1:], revision=scene["revision"])))
        preview = layered
        baked = self.api(project + "/ops", stack)
        self.assertEqual(preview, self.api("blobs/" + baked["objects"][0]["volumes"][0]["mesh"]))
        with self.assertRaises(HTTPError):
            self.api(project + "/texture-preview", dict(texture, revision=scene["revision"]))
        self.assertNotEqual(baked["objects"][0]["volumes"][0]["mesh"], scene["objects"][0]["volumes"][0]["mesh"])
        self.run_job(project + "/plates/1/slice")
        self.api(project + "/undo", {})
        self.api(project + "/import?filename=part.obj&object=0&type=part", cube)
        parts = self.api(project)
        face, point = self.contact(parts, 0, 1)
        fixed, target = self.contact(parts, 1, 1)
        aligned = self.api(project + "/ops", dict(op, action="assemble", other=1, face=face, point=point,
                                                   fixed_face=fixed, fixed_point=target, gap=1))
        bounds = aligned["objects"][0]["instances"][0]["bbox"]
        self.assertAlmostEqual(bounds["max"][2]-bounds["min"][2], 41, places=2)
        self.api(project + "/undo", {})
        joined = self.api(project + "/ops", dict(op, action="assemble", other=1, axis=0, side=1, gap=2))
        box = joined["objects"][0]["instances"][0]["bbox"]
        self.assertAlmostEqual(box["max"][0] - box["min"][0], 42, places=2)
        self.run_job(project + "/plates/1/slice")

    def test_advanced_editing(self):
        project = "projects/" + self.api("projects", {})["id"]
        cube = (ROOT / "tests/data/20mm_cube.obj").read_bytes()
        scene = self.api(project + "/import?filename=cube.obj", cube)
        base = dict(op="object.edit", object=0, volume=0)
        x, y = scene["objects"][0]["instances"][0]["offset"][:2]
        for options, count in [
            (dict(groove=dict(width=8, depth=2, angle=60)), 2),
            (dict(square=True, clearance=0.25, recess=0.3, pins=[[x, y, 1, 2, True]]), 3),
            (dict(keep="upper", pins=[], orientation="face", axis=0), 1),
        ]:
            result = self.api(project + "/ops", dict(base, action="cut", height=10, **options))
            self.assertEqual(len(result["objects"]), count)
            self.run_job(project + "/plates/1/slice")
            self.api(project + "/undo", {})
        face, point = self.contact(scene, 0, 1)
        self.api(project + "/ops", dict(base, action="text", face=face, point=point, size=4, depth=1,
                 font="Nanum Gothic Bold", content="AB", rotation=30, engrave=False))
        self.run_job(project + "/plates/1/slice")
        text_project = "projects/" + self.api("projects", {})["id"]
        reopened = self.api(text_project + "/import?filename=text.3mf", self.api(project + "/project.3mf"))
        label = reopened["objects"][0]["volumes"][1]["lettering"]
        self.assertEqual(label["content"], "AB")
        self.assertEqual(label["font"], "Nanum Gothic Bold")
        updated = self.api(text_project + "/ops", dict(base, action="text", replace=1, size=5, depth=1,
                           content="CD", font=label["font"], engrave=False))
        self.assertEqual(len(updated["objects"][0]["volumes"]), 2)
        self.run_job(text_project + "/plates/1/slice")
        self.api(project + "/undo", {})
        if "DejaVuSans" in self.api("fonts"):
            embossed = self.api(project + "/ops", dict(base, action="text", face=face, point=point,
                                size=4, depth=1, font="DejaVuSans", content="AB", engrave=False))
            self.assertEqual(embossed["objects"][0]["volumes"][1]["lettering"]["font"], "DejaVuSans")
            self.run_job(project + "/plates/1/slice")
            self.api(project + "/undo", {})
        adaptive = self.api(project + "/ops", dict(base, action="adaptive", quality=0.7))
        smooth = self.api(project + "/ops", dict(base, action="smooth", radius=3, keep_min=True))
        profile = smooth["objects"][0]["profile"]
        self.assertGreater(len(profile), 4)
        self.assertEqual(adaptive["objects"][0]["profile"][::2], profile[::2])
        data = self.api(project + "/project.3mf")
        target = "projects/" + self.api("projects", {})["id"]
        restored = self.api(target + "/import?filename=cube.3mf", data)
        self.assertEqual(len(restored["objects"][0]["profile"]), len(profile))
        self.run_job(target + "/plates/1/slice")

        sphere = "projects/" + self.api("projects", {})["id"]
        self.api(sphere + "/ops", dict(op="plate.edit", action="primitive", plate=0, shape="Sphere",
                                       size=[32], revision=self.api(sphere)["revision"]))
        curved = self.api(sphere + "/ops", dict(base, action="adaptive", quality=0.7))
        self.assertGreater(len(set(curved["objects"][0]["profile"][5::2])), 1)
        self.run_job(sphere + "/plates/1/slice")
        self.api(project + "/import?filename=part.obj&object=0&type=part", cube)
        self.api(project + "/ops", dict(base, action="assemble", other=1, axis=0, side=1, gap=2))
        halves = self.api(project + "/ops", dict(base, action="cut", height=10, pins=[]))
        self.assertEqual([len(o["volumes"]) for o in halves["objects"]], [2, 2])
        again = self.api(project + "/ops", dict(base, action="cut", height=5, pins=[], keep="lower"))
        self.assertEqual(len(again["objects"]), 2)
        self.run_job(project + "/plates/1/slice")

    def test_part_clipboard(self):
        source = "projects/" + self.api("projects", {})["id"]
        target = "projects/" + self.api("projects", {})["id"]
        cube = (ROOT / "tests/data/20mm_cube.obj").read_bytes()
        self.api(source + "/import?filename=cube.obj", cube)
        original = self.api(source + "/import?filename=part.obj&object=0&type=negative_volume", cube)
        clip = dict(key="a" * 32, revision=original["revision"], objects=[0], action="copy", volume=1)
        self.api(source + "/clipboard", clip)
        dst = self.api(target + "/import?filename=cube.obj", cube)
        paste = dict(key=clip["key"], revision=dst["revision"], plate=0, action="paste", target=0)
        with self.assertRaises(HTTPError):
            self.api(target + "/clipboard", dict(paste, target=1))
        result = self.api(target + "/clipboard", paste)
        self.assertEqual(len(result["objects"]), 1)
        parts = result["objects"][0]["volumes"]
        self.assertEqual(parts[1]["type"], "negative_volume")
        self.assertNotEqual(parts[1]["id"], original["objects"][0]["volumes"][1]["id"])
        self.assertEqual(len(self.api(target + "/undo", {})["objects"][0]["volumes"]), 1)

    def test_object_clipboard(self):
        source = "projects/" + self.api("projects", {})["id"]
        target = "projects/" + self.api("projects", {})["id"]
        cube = (ROOT / "tests/data/20mm_cube.obj").read_bytes()
        original = self.api(source + "/import?filename=cube.obj", cube)
        clip = {"key": "a" * 32, "revision": original["revision"], "objects": [0]}
        copied = self.api(source + "/clipboard", dict(clip, action="copy"))
        self.assertEqual(original["revision"], copied["revision"])
        cut = self.api(source + "/clipboard", dict(clip, action="cut"))
        self.assertFalse(cut["objects"])
        with self.assertRaises(HTTPError) as stale:
            self.api(source + "/clipboard", dict(clip, action="cut"))
        self.assertEqual(stale.exception.code, 409)
        self.assertEqual(len(self.api(source + "/undo", {})["objects"]), 1)
        added = self.api(target + "/ops", {"op": "plate.add"})
        paste = dict(clip, action="paste", revision=added["revision"], plate=1)
        with self.assertRaises(HTTPError):
            self.api(target + "/clipboard", dict(paste, key="b" * 32))
        result = self.api(target + "/clipboard", paste)
        self.assertEqual(result["objects"][0]["instances"][0]["plate"], 1)
        self.assertNotEqual(result["objects"][0]["id"], original["objects"][0]["id"])
        self.assertFalse(self.api(target + "/undo", {})["objects"])
        self.api(target + "/redo", {})
        self.run_job(target + "/plates/2/slice")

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

    def test_unavailable_project_profile(self):
        src = "projects/" + self.api("projects", {})["id"]
        self.api(src + "/import?filename=cube.obj", (ROOT / "tests/data/20mm_cube.obj").read_bytes())
        out = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(self.api(src + "/project.3mf"))) as original, zipfile.ZipFile(out, "w") as edited:
            for name in original.namelist():
                blob = original.read(name)
                if name == "Metadata/project_settings.config":
                    settings = json.loads(blob)
                    settings["printer_settings_id"] = "Uninstalled desktop machine"
                    settings["wall_loops"] = "12"
                    blob = json.dumps(settings).encode()
                edited.writestr(name, blob)
        pid = self.api("projects", {})["id"]
        root = "projects/" + pid
        initial = self.api("presets/print/config", project=pid)["values"]
        path = root + "/import?filename=missing.3mf&settings="
        with self.assertRaises(HTTPError) as missing:
            self.api(path + "project", out.getvalue())
        self.assertEqual(missing.exception.code, 422)
        self.assertEqual(self.api(root)["objects"], [])
        self.assertEqual(len(self.api(path + "current", out.getvalue())["objects"]), 1)
        self.assertEqual(self.api("presets/print/config", project=pid)["values"], initial)

    def test_import_material_settings(self):
        pid = self.api("projects", {})["id"]
        root = "projects/" + pid
        self.api(root + "/import?filename=cube.obj", (ROOT / "tests/data/20mm_cube.obj").read_bytes())
        self.api("presets/filaments", {"count": 2}, "PUT", pid)
        matrix = dict(self.api("presets/flush", project=pid), matrix=[0, 311, 422, 0], multipliers=[.75])
        self.api("presets/flush", matrix, "PUT", pid)
        data = self.api(root + "/project.3mf")
        out = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(data)) as original, zipfile.ZipFile(out, "w") as edited:
            for name in original.namelist():
                blob = original.read(name)
                if name == "Metadata/project_settings.config":
                    settings = json.loads(blob)
                    settings["nozzle_temperature"][:2] = ["208", "218"]
                    settings["wipe_tower_x"] = ["77"]
                    blob = json.dumps(settings).encode()
                edited.writestr(name, blob)
        target = self.api("projects", {})["id"]
        dest = "projects/" + target
        self.api(dest + "/import?filename=plate.3mf&settings=project", out.getvalue())
        result = self.api("presets/flush", project=target)
        self.assertEqual(result["matrix"], matrix["matrix"])
        self.assertEqual(result["multipliers"], matrix["multipliers"])
        with zipfile.ZipFile(io.BytesIO(self.api(dest + "/project.3mf"))) as archive:
            saved = json.loads(archive.read("Metadata/project_settings.config"))
            self.assertEqual(saved["nozzle_temperature"][:2], ["208", "218"])
            self.assertEqual(saved["wipe_tower_x"], ["77"])
        name = self.api("presets", project=target)["filament"]["selected"][1]
        self.api("presets/select", dict(type="filament", name=name, slot=1), project=target)
        self.api("presets/filament/config", {"changes": [{"key": "nozzle_temperature", "value": "223"}]}, "PATCH", target)
        with zipfile.ZipFile(io.BytesIO(self.api(dest + "/project.3mf"))) as archive:
            saved = json.loads(archive.read("Metadata/project_settings.config"))
            self.assertEqual(saved["nozzle_temperature"][:2], ["208", "223"])

    def test_multipart_joints(self):
        project = "projects/" + self.api("projects", {})["id"]
        cube = (ROOT / "tests/data/20mm_cube.obj").read_bytes()
        scene = self.api(project + "/import?filename=cube.obj", cube)
        self.api(project + "/import?filename=part.obj&object=0&type=part", cube)
        base = dict(op="object.edit", object=0, volume=0)
        scene = self.api(project + "/ops", dict(base, action="assemble", other=1, axis=1, side=1, gap=1))
        # Desktop combines solids with identical slicing settings. Distinct parts must survive.
        obj = scene["objects"][0]
        self.api(project + "/settings", dict(revision=scene["revision"], object=obj["id"],
                                            part=obj["volumes"][1]["id"], key="wall_loops", value="5"))
        x, y = scene["objects"][0]["instances"][0]["offset"][:2]
        for joint in [dict(pins=[[x, y + 21, 1, 2, True]]), dict(groove=dict(width=8, depth=2, angle=60))]:
            result = self.api(project + "/ops", dict(base, action="cut", height=10, **joint))
            self.assertGreaterEqual(len(result["objects"]), 2)
            for piece in result["objects"][:2]:
                self.assertGreaterEqual(len(piece["volumes"]), 2)
            self.run_job(project + "/plates/1/slice")
            self.api(project + "/undo", {})

    def test_display_mesh(self):
        root = "projects/" + self.api("projects", {})["id"]
        n = 300
        rows = [f"v {x / 2} {y / 2} {int((x + y) % 11 == 0) / 10}" for x in range(n) for y in range(n)]
        for x in range(n - 1):
            for y in range(n - 1):
                i = x * n + y + 1
                rows.extend([f"f {i} {i+n} {i+1}", f"f {i+1} {i+n} {i+n+1}"])
        scene = self.api(root + "/import?filename=grid.obj", "\n".join(rows).encode())
        volume = scene["objects"][0]["volumes"][0]
        sizes = [len(self.api("blobs/" + volume[k])) for k in ("draft_mesh","display_mesh","mesh")]
        self.assertLess(sizes[0], sizes[1])
        self.assertLess(sizes[1], sizes[2])

    def test_web_push(self):
        endpoint = "https://fcm.googleapis.com/fcm/send/test-only"
        path = "notifications"
        request = dict(device="test", endpoint=endpoint, action="subscribe")
        key = self.api(path, dict(action="key"))["key"]
        self.assertEqual(len(key), 87)
        with self.assertRaises(HTTPError):
            self.api(path, dict(request, endpoint="https://invalid.example/test"))
        self.assertTrue(self.api(path, request)["enabled"])
        self.proc.kill()
        self.proc.wait(timeout=15)
        self.start_server()
        self.assertEqual(self.api(path, dict(action="key"))["key"], key)
        self.assertTrue(self.api(path, dict(request, action="status"))["enabled"])
        self.assertFalse(self.api(path, dict(request, action="unsubscribe"))["enabled"])

    def test_project_settings_roundtrip(self):
        pid = self.api("projects", {})["id"]
        root = "projects/" + pid
        scene = self.api(root + "/import?filename=cube.obj", (ROOT / "tests/data/20mm_cube.obj").read_bytes())
        options = dict(layer_height="0.12", wall_loops="5", sparse_infill_density="37%")
        self.api("presets/print/config", {"changes": [{"key": k, "value": v} for k, v in options.items()]}, "PATCH", pid)
        self.assertGreater(self.api(root)["revision"], scene["revision"])
        self.api(root + "/undo", {})
        self.assertNotEqual(self.api("presets/print/config", project=pid)["values"]["wall_loops"], "5")
        self.api(root + "/redo", {})
        data = self.api(root + "/project.3mf")
        def moves(project):
            return [line for line in self.api(project + "/plates/1/gcode").splitlines() if line.startswith(b"G1 ")]
        original = self.run_job(root + "/plates/1/slice")
        expected = moves(root)
        self.assertTrue(expected)
        self.api("presets/print/config", {"changes": [{"key": "wall_loops", "value": "3"}]}, "PATCH", pid)
        with self.assertRaises(HTTPError) as conflict:
            self.api(root + "/plates/1/gcode")
        self.assertEqual(conflict.exception.code, 409)
        dest = self.api("projects", {}, project=pid)["id"]
        new = "projects/" + dest
        self.api(new + "/import?filename=saved.3mf&settings=project", data)
        values = self.api("presets/print/config", project=dest)["values"]
        self.assertEqual({k: values[k] for k in options}, options)
        self.assertEqual(self.run_job(new + "/plates/1/slice")["layers"], original["layers"])
        self.assertEqual(moves(new), expected)
        self.assertEqual(self.api("presets/print/config", project=pid)["values"]["wall_loops"], "3")

    def test_calibration_roundtrip(self):
        for kind, start, end, step, command in [("temperature", 225, 205, 5, b"M104 "),
                                               ("pressure", 0, 0.02, 0.002, b"SET_PRESSURE_ADVANCE")]:
            root = "projects/" + self.api("projects", {})["id"]
            self.api(root + "/ops", dict(op="plate.calibrate", kind=kind, start=start, end=end, step=step))
            data = self.api(root + "/project.3mf")
            other = "projects/" + self.api("projects", {})["id"]
            self.api(other + "/import?filename=tower.3mf&settings=project", data)
            def ramp(project):
                self.run_job(project + "/plates/2/slice")
                return [line for line in self.api(project + "/plates/2/gcode").splitlines() if line.startswith(command)]
            expected = ramp(root)
            self.assertGreater(len(expected), 2)
            self.assertEqual(ramp(other), expected)

    def test_preview_pages(self):
        pid = self.api("projects", {})["id"]
        root = "projects/" + pid
        plate = root + "/plates/1"
        self.api(root + "/ops", dict(op="plate.edit", action="primitive",
                 shape="Cube", size=[60, 60, 40], plate=0, revision=self.api(root)["revision"]))
        info = self.run_job(plate + "/slice")
        pages = info["preview_pages"]
        self.assertGreater(len(pages), 1)
        path = plate + "/preview/" + info["slice_id"] + "/"
        overview = zlib.decompress(self.api(path + "overview?deflate=1"))
        self.assertEqual(len(overview), info["preview_overview_size"])
        self.assertLess(len(overview), 3 << 20)
        self.assertEqual(overview[:4], b"OVGC")
        full = self.api(plate + "/toolpaths")
        header = info["preview_header_size"]
        offset = header
        for index, page in enumerate(pages):
            data = zlib.decompress(self.api(path + str(index) + "?deflate=1"))
            self.assertEqual(len(data), page["size"])
            self.assertLess(len(data), 6 << 20)
            self.assertEqual(struct.unpack_from("<I", data, 12)[0] * 76 + header, len(data))
            start = header + (76 if index else 0)
            self.assertEqual(offset, header + 76 * page["begin"] + start - header)
            expected = bytearray(full[offset:offset + len(data) - start])
            for i in range(68, len(expected), 76):
                layer = struct.unpack_from("<I", expected, i)[0]
                struct.pack_into("<I", expected, i, layer - page["first"])
            self.assertEqual(data[start:], expected)
            offset += len(expected)
        self.assertEqual(offset, len(full))
        for url, status in [(path + "99999", 404), (plate + "/preview/old/0", 409)]:
            with self.assertRaises(HTTPError) as error:
                self.api(url)
            self.assertEqual(error.exception.code, status)

    def test_preview_restart(self):
        pid = self.api("projects", {})["id"]
        root = "projects/" + pid
        plate = root + "/plates/1"
        self.api(root + "/import?filename=cube.obj", (ROOT / "tests/data/20mm_cube.obj").read_bytes())
        self.run_job(plate + "/slice")
        info = self.api(plate + "/slice")
        token = info["slice_id"]
        paths = ["/gcode", "/gcode/lines?from=2&count=7", "/toolpaths/" + token + "/0"]
        expected = [self.api(plate + path) for path in paths]

        def restart():
            self.proc.kill()
            self.proc.wait(timeout=15)
            self.start_server()

        restart()
        self.assertEqual(self.api(plate + "/slice"), info)
        self.assertEqual([self.api(plate + path) for path in paths], expected)
        self.run_job(plate + "/sliced/" + token)
        with zipfile.ZipFile(io.BytesIO(self.api(plate + "/sliced/" + token))) as archive:
            self.assertEqual(archive.read("Metadata/plate_1.gcode"), expected[0])
        self.api("presets/print/config", {"changes": [{"key": "wall_loops", "value": "5"}]}, "PATCH", pid)
        self.api(root, {}, "PUT")
        restart()
        self.assertEqual(self.api(plate + "/slice")["state"], "none")
        self.run_job(plate + "/slice")
        cached = next((self.directory / "projects" / "slices").rglob("plate.gcode"))
        with cached.open("r+b") as f:
            f.write(b"BAD")
        restart()
        self.assertEqual(self.api(plate + "/slice")["state"], "none")

    def test_project_restart(self):
        self.api("printers/catalog/BBL/Bambu%20Lab%20P2S", {"installed": ["0.4"]}, "PUT")
        ids = []
        for side, pattern in [(12, "gyroid"), (24, "grid")]:
            p = self.api("projects", {}, project=ids[0] if ids else None)
            pid = p["id"]
            ids.append(pid)
            self.api("projects/" + pid + "/ops", dict(op="plate.edit", action="primitive",
                     shape="Cube", size=[side, 12, 12], plate=0, revision=p["revision"]))
            self.api("presets/print/config", {"changes": [
                {"key": "sparse_infill_pattern", "value": pattern}]}, "PATCH", pid)
            self.api("projects/" + pid, {"name": pattern}, "PUT")

        # Wait for the periodic save after a further edit, then simulate a crash.
        self.api("projects/" + ids[0] + "/ops", {"op": "plate.rename", "plate": 0, "name": "First"})
        for _ in range(100):
            if all(p["saved"] for p in self.api("projects")["projects"]):
                break
            time.sleep(.1)
        else:
            self.fail("Server autosave did not complete")
        self.proc.kill()
        self.proc.wait(timeout=15)
        self.start_server()
        for pid, side, pattern in zip(ids, [12, 24], ["gyroid", "grid"]):
            project = self.api("projects/" + pid)
            self.assertEqual(project["name"], pattern)
            self.assertAlmostEqual(project["objects"][0]["size"][0], side)
            values = self.api("presets/print/config", project=pid)["values"]
            self.assertEqual(values["sparse_infill_pattern"], pattern)
            self.run_job("projects/" + pid + "/plates/1/slice")
        self.assertEqual(self.api("projects/" + ids[0])["plates"][0]["name"], "First")
        self.api("presets/print/config", {"changes": [
            {"key": "sparse_infill_pattern", "value": "gyroid"}]}, "PATCH", ids[1])
        self.assertFalse(self.api("projects/" + ids[0] + "/plates/1/slice")["stale"])
        self.assertTrue(self.api("projects/" + ids[1] + "/plates/1/slice")["stale"])

    def test_plate_menu(self):
        project = "projects/" + self.api("projects", {})["id"]
        scene = self.api(project + "/ops", {"op": "plate.add"})

        def edit(action, **params):
            nonlocal scene
            scene = self.api(project + "/ops", dict(op="plate.edit", action=action,
                                                     plate=1, revision=scene["revision"], **params))

        edit("primitive", shape="Sphere", size=[15])
        self.assertEqual(scene["objects"][0]["instances"][0]["plate"], 1)
        self.run_job(project + "/plates/2/slice")
        edit("primitive", shape="Cube", size=[20, 20, 20])
        self.assertTrue(self.api(project + "/plates/2/slice")["stale"])
        edit("order", key="Name")
        self.assertEqual(scene["objects"][0]["name"], "Cube")
        edit("repair")
        part = scene["objects"][0]["volumes"][0]["id"]
        cube = (ROOT / "tests/data/20mm_cube.obj").read_bytes()
        scene = self.api(f"{project}/import?filename=new.obj&object=0&type=part&replace={part}", cube)
        self.assertEqual(scene["objects"][0]["name"], "new.obj")
        edit("clear")
        self.assertEqual(scene["objects"], [])
        self.assertEqual(len(self.api(project + "/undo", {})["objects"]), 2)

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

    def test_filament_catalog(self):
        printer = "printers/catalog/BBL/Bambu%20Lab%20P2S"
        self.api(printer, {"installed": ["0.4"]}, "PUT")
        path = "presets/filaments/catalog"
        catalog = self.api(path)
        old = self.api("presets")["filament"]["selected"]
        petg = "Generic PETG @BBL P2S"
        self.assertIn(petg, [p["name"] for p in catalog["presets"] if not p["enabled"]])

        def update(generation, changes):
            return self.api(path, dict(generation=generation, changes=changes), "PUT")["filament"]

        state = update(catalog["generation"], {petg: True})
        self.assertEqual(state["selected"], old)
        self.assertIn(petg, [p["name"] for p in state["presets"]])
        with self.assertRaises(HTTPError) as stale:
            update(catalog["generation"], {petg: False})
        self.assertEqual(stale.exception.code, 409)
        self.api(printer, {"installed": ["0.4"]}, "PUT")
        self.api("presets/select", {"type": "filament", "name": petg})
        with self.assertRaises(HTTPError) as used:
            update(self.api(path)["generation"], {petg: False})
        self.assertEqual(used.exception.code, 409)
        self.api("presets/select", {"type": "filament", "name": old[0]})
        state = update(self.api(path)["generation"], {petg: False})
        self.assertNotIn(petg, [p["name"] for p in state["presets"]])

    def test_p2s_skip_objects(self):
        from PIL import Image

        self.api("printers/catalog/BBL/Bambu%20Lab%20P2S", {"installed": ["0.4"]}, "PUT")
        project = "projects/" + self.api("projects", {})["id"]
        for width in (12, 16):
            self.api(project + "/ops", dict(op="plate.edit", action="primitive", shape="Cube",
                     size=[width, 12, 4], plate=0, revision=self.api(project)["revision"]))
        self.api(project + "/ops", dict(op="plate.arrange", plate=0))
        plate = project + "/plates/1"
        result = self.run_job(plate + "/slice")
        url = plate + "/sliced/" + result["slice_id"]
        self.run_job(url)
        with zipfile.ZipFile(io.BytesIO(self.api(url))) as archive:
            gcode = archive.read("Metadata/plate_1.gcode")
            labels = re.search(rb"(?m)^; model label id: ([0-9,]+)", gcode)
            self.assertIsNotNone(labels)
            ids = {int(i) for i in labels[1].split(b",")}
            self.assertEqual(len(ids), 2)
            self.assertIn(b"\nM624 ", gcode)
            self.assertIn(b"\nM625", gcode)
            xml = ET.fromstring(archive.read("Metadata/slice_info.config"))
            self.assertEqual({int(obj.get("identify_id")) for obj in xml.findall("plate/object")}, ids)
            model = ET.fromstring(archive.read("Metadata/model_settings.config"))
            paths = {m.get("key"): m.get("value") for m in model.findall("plate/metadata")}
            self.assertEqual(paths["top_file"], "Metadata/top_1.png")
            self.assertEqual(paths["pick_file"], "Metadata/pick_1.png")
            top = Image.open(io.BytesIO(archive.read(paths["top_file"])))
            pick = Image.open(io.BytesIO(archive.read(paths["pick_file"])))
            self.assertEqual(top.size, (512, 512))
            self.assertEqual(pick.size, top.size)
            self.assertEqual(pick.getchannel("A").tobytes(), top.getchannel("A").tobytes())
            self.assertEqual(pick.getpixel((0, 0)), (0, 0, 0, 0))
            # The P2S bed covers 256 mm. PNG rows start at the back of the plate.
            selected = set()
            for item in json.loads(archive.read("Metadata/plate_1.json"))["bbox_objects"]:
                x0, y0, x1, y1 = item["bbox"]
                r, g, b, a = pick.getpixel((int(x0 + x1), 511 - int(y0 + y1)))
                self.assertEqual(a, 255)
                selected.add(r | g << 8 | b << 16)
            self.assertEqual(selected, ids)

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
                for kind in ("top", "pick"):
                    self.assertIn(f"Metadata/{kind}_{index}.png", archive.namelist())
                    self.assertNotIn(f"Metadata/{kind}_{3 - index}.png", archive.namelist())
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
        external = self.api(check, dict(request, external=True, slots=[], mapping={}, options={"vibration": True}))
        for item in external["plates"]:
            self.assertFalse(item["task_use_ams"])
            self.assertEqual(item["ams_mapping"], [])
            self.assertTrue(item["task_vibration_cali"])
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
