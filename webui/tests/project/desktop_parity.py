"""Generate identical desktop inputs and Web slices, then compare desktop CLI output.

python3 webui/tests/project/desktop_parity.py --work /tmp/parity --desktop /path/to/orca-slicer
Set ORCA_SERVER_BIN to a Release server. Use --generate-only and --compare-only
with the same work directory when the binaries are in separate containers.
"""
import argparse
import hashlib
import json
from itertools import zip_longest
from pathlib import Path
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile

CASES = {
    "cube": (1, {}),
    "pair": (2, {}),
    "four": (4, {}),
    "fine": (1, {"layer_height": "0.12"}),
    "coarse": (1, {"layer_height": "0.24"}),
    "walls": (2, {"wall_loops": "4"}),
    "gyroid": (1, {"sparse_infill_pattern": "gyroid"}),
    "hollow": (1, {"sparse_infill_density": "0%"}),
    "dense": (1, {"sparse_infill_density": "45%"}),
    "slow": (2, {"outer_wall_speed": "45"}),
}


def generate(work):
    from test_sliced_archive import SlicedArchive
    api = SlicedArchive()
    try:
        api.setUp()
        api.api("printers/catalog/BBL/Bambu%20Lab%20P2S", {"installed": ["0.4"]}, "PUT")
        for name, (count, changes) in CASES.items():
            folder = work / name
            folder.mkdir(parents=True, exist_ok=True)
            pid = api.api("projects", {})["id"]
            project = "projects/" + pid
            for index in range(count):
                api.api(project + "/ops", dict(op="plate.edit", action="primitive", plate=0,
                        shape="Cube", size=[12 + index, 12, 6], revision=api.api(project)["revision"]))
            api.api(project + "/ops", dict(op="plate.arrange", plate=0))
            if changes:
                api.api("presets/print/config", {"changes": [
                    {"key": k, "value": v} for k, v in changes.items()]}, "PATCH", pid)
            (folder / "input.3mf").write_bytes(api.api(project + "/project.3mf", project=pid))
            plate = project + "/plates/1"
            job = api.run_job(plate + "/slice")
            url = plate + "/sliced/" + job["slice_id"]
            api.run_job(url)
            (folder / "web.3mf").write_bytes(api.api(url))
            print("Generated", name, flush=True)
    finally:
        api.doCleanups()


def inspect(path):
    with zipfile.ZipFile(path) as z:
        if z.testzip():
            raise ValueError("Invalid archive checksum")
        files = set(z.namelist())
        xml = ET.fromstring(z.read("Metadata/slice_info.config"))
        plate = xml.find("plate")
        versions = {i.get("key"): i.get("value") for i in xml.findall("header/header_item")}
        meta = {i.get("key"): i.get("value") for i in plate.findall("metadata")}
        gcode = z.read("Metadata/plate_1.gcode")
        commands = [line.partition(b";")[0].strip() for line in gcode.splitlines()]
        commands = [line for line in commands if line]
        header = re.search(rb"(?m)^; model label id: ([0-9,]+)", gcode)
        ids = sorted(i.get("identify_id") for i in plate.findall("object"))
        checks = {}
        if "Metadata/plate_1.gcode.md5" in files:
            checks["checksum"] = z.read("Metadata/plate_1.gcode.md5").strip().lower() == hashlib.md5(
                gcode, usedforsecurity=False).hexdigest().encode()
        if header:
            checks["labels"] = sorted(header[1].decode().split(",")) == ids
        for kind in ("top", "pick", "plate"):
            name = "Metadata/" + kind + "_1.png"
            if name in files:
                image = z.read(name)
                checks[kind] = image.startswith(bytes.fromhex("89504e470d0a1a0a")) and len(image) > 24
        if path.name == "web.3mf":
            # The CLI can omit images on headless builds. Require the browser contract independently.
            model = ET.fromstring(z.read("Metadata/model_settings.config"))
            paths = {i.get("key"): i.get("value") for i in model.findall("plate/metadata")}
            for kind in ("top", "pick"):
                checks[kind + "_path"] = paths.get(kind + "_file") == "Metadata/" + kind + "_1.png"
            for field in ("checksum", "plate", "top", "pick", "labels"):
                checks.setdefault(field, False)
            checks["model"] = meta.get("printer_model_id") == "N7"
            checks["objects"] = len(ids) == len(set(ids)) and len(ids) > 0
        settings = json.loads(z.read("Metadata/project_settings.config"))
        return dict(files=files, commands=commands, ids=ids, checks=checks, settings=settings,
                    version=versions.get("OrcaSlicer-Version", "unknown"),
                    time=float(meta["prediction"]), grams=float(meta["weight"]),
                    header={k: meta.get(k) for k in ("printer_model_id", "nozzle_diameters", "label_object_enabled")},
                    materials=sorted((f.get("id"), f.get("type"), f.get("color"), f.get("used_g"))
                                     for f in plate.findall("filament")))


def compare(web, desktop):
    diff = {}
    if web["version"] != desktop["version"]:
        diff["version"] = [web["version"], desktop["version"]]
    for key in ("time", "grams", "materials", "header"):
        if web[key] != desktop[key]:
            diff[key] = [web[key], desktop[key]]
    if len(web["ids"]) != len(desktop["ids"]):
        diff["object_counts"] = [len(web["ids"]), len(desktop["ids"])]
    for label, data in (("web", web), ("desktop", desktop)):
        failed = [k for k, v in data["checks"].items() if not v]
        if failed:
            diff[label + "_invalid"] = failed
    if web["commands"] != desktop["commands"]:
        left, right = web["commands"], desktop["commands"]
        def mismatch(a, b):
            for index, pair in enumerate(zip_longest(a, b), 1):
                if pair[0] != pair[1]:
                    return dict(command=index, values=[
                        line[:160].decode("utf-8", "replace") if line is not None else None for line in pair])
            return None

        motion = ([c for c in lines if not c.startswith(b"M73 ")] for lines in (left, right))
        diff["gcode"] = dict(first_difference=mismatch(left, right), counts=[len(left), len(right)],
                             first_non_progress_difference=mismatch(*motion))
    for name in ("missing", "extra"):
        a, b = (desktop, web) if name == "missing" else (web, desktop)
        files = sorted(f for f in a["files"] - b["files"] if not f.endswith("/"))
        if files:
            diff[name] = files
    a, b = web["settings"], desktop["settings"]
    settings = {
        "missing": sorted(b.keys() - a.keys()),
        "extra": sorted(a.keys() - b.keys()),
        "changed": sorted(k for k in a.keys() & b.keys() if a[k] != b[k]),
    }
    if any(settings.values()):
        if "outer_wall_speed" in settings["changed"]:
            values = a["outer_wall_speed"]
            if isinstance(values, list) and len(values) == 1 and b["outer_wall_speed"] == values * 3:
                settings["repeated_wall_speed"] = True
        diff["settings"] = settings
    return diff


def printer_package_differences(diff):
    """Allow only the observed editable CLI versus print package differences."""
    failures = dict(diff)
    files = {
        "missing": r"3D/(Objects/Cube_[1-4]\.model|_rels/3dmodel\.model\.rels)",
        "extra": r"Metadata/((plate_1(_small)?|pick_1|top_1)\.png|plate_1\.statistics\.json)",
    }
    for key, pattern in files.items():
        if all(re.fullmatch(pattern, name) for name in diff.get(key, [])):
            failures.pop(key, None)
    if "header" in diff:
        web, cli = diff["header"]
        if web["printer_model_id"] == "N7" and not cli["printer_model_id"] and web == dict(cli, printer_model_id="N7"):
            failures.pop("header")
    if "settings" in diff:
        settings = diff["settings"]
        known = {"allow_overhang_speedup", "compatible_machine_expression_group", "compatible_process_expression_group",
                 "different_settings_to_system", "inherits_group", "overhang_0_4_speed"}
        allowed = {"thumbnails"}
        if settings.get("repeated_wall_speed"):
            allowed.add("outer_wall_speed")
        if not settings["extra"] and set(settings["missing"]) <= known and set(settings["changed"]) <= allowed:
            failures.pop("settings")
    return failures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--desktop", type=Path)
    checks = parser.add_mutually_exclusive_group()
    checks.add_argument("--printer-package", action="store_true",
                        help="Check print output and reject unexpected packaging differences")
    checks.add_argument("--slice-only", action="store_true",
                        help="Require equal versions, commands, estimates and material, but report packaging differences separately")
    parser.add_argument("--reuse-desktop", action="store_true", help="Compare existing archive pairs without launching the CLI")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--generate-only", action="store_true")
    modes.add_argument("--compare-only", action="store_true")
    args = parser.parse_args()
    if args.reuse_desktop and not args.compare_only:
        parser.error("--reuse-desktop requires --compare-only")
    if not args.generate_only and not args.desktop and not args.reuse_desktop:
        parser.error("--desktop is required for comparison")
    if not args.compare_only:
        generate(args.work)
    if args.generate_only:
        return 0
    results = {}
    for name in CASES:
        folder = args.work / name
        try:
            target = folder / "desktop.3mf"
            if not args.reuse_desktop:
                target.unlink(missing_ok=True)
                with (folder / "cli.log").open("wb") as log:
                    subprocess.run([args.desktop.resolve(), "--allow-newer-file", "--slice", "1",
                                    "--export-3mf", "desktop.3mf", "input.3mf"], cwd=folder,
                                   stdout=log, stderr=subprocess.STDOUT, timeout=180, check=True)
            results[name] = compare(inspect(folder / "web.3mf"), inspect(target))
        except Exception as exc:
            results[name] = {"error": str(exc)}
        print(name, ", ".join(results[name]) or "match", flush=True)
    (args.work / "report.json").write_text(json.dumps(results, indent=2))
    if args.printer_package:
        failed = {name: printer_package_differences(diff) for name, diff in results.items()}
        for name, errors in failed.items():
            if errors:
                print(name, "unexpected differences", ", ".join(errors))
        return int(any(failed.values()))
    if args.slice_only:
        # Keep the full diagnostics. The CLI includes editable model files and can omit
        # print thumbnails, while the printer package intentionally skips source models.
        checks = {"error", "version", "gcode", "time", "grams", "materials", "object_counts",
                  "web_invalid", "desktop_invalid"}
        failed = [name for name, result in results.items() if checks.intersection(result)]
        print(f"Matching slice output: {len(results) - len(failed)}/{len(results)}")
        return int(bool(failed))
    return int(any(results.values()))


if __name__ == "__main__":
    sys.exit(main())
