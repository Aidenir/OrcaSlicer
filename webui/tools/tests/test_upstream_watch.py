import io
import hashlib
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import upstream_watch as uw  # noqa: E402

WORKFLOW = """name: Web UI
on:
  push:
    paths:
      - 'webui/**'
      # comment
      - 'src/slic3r/GUI/ConfigManipulation.cpp'
      - 'src/slic3r/Utils/*.cpp'
  pull_request:
    paths:
      - 'src/other/**'
"""

PORT = "server/ported/ConfigToggles.cpp"
SOURCE = "src/slic3r/GUI/ConfigManipulation.cpp"


class UpstreamWatchTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.write(".github/workflows/webui.yml", WORKFLOW)
        self.write("webui/upstream-watch.json", json.dumps({"format": 1, "ports": {}}))
        self.write(SOURCE, "void toggle() {\n    enable(\"a\");\n}\n")
        self.write("webui/" + PORT, f"// Ported from {SOURCE}\nvoid toggle() {{}}\n")
        self.write("webui/server/ported/README.md", "not a port\n")

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, rel, text, newline="\n"):
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text.replace("\n", newline).encode())

    def run_main(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            rc = uw.main(["--root", str(self.root), *args])
        return rc, out.getvalue(), err.getvalue()

    def kinds(self):
        return sorted(p["kind"] for p in uw.check(self.root))

    def test_recorded_port_matches(self):
        self.assertEqual(self.run_main("record", PORT, SOURCE)[0], 0)
        rc, out, _ = self.run_main("check")
        self.assertEqual(rc, 0)
        self.assertIn("1 port(s) match upstream", out)
        entry = json.loads((self.root / "webui/upstream-watch.json").read_text())["ports"][PORT]
        self.assertRegex(entry["sources"][SOURCE]["sha256"], "^[0-9a-f]{64}$")

    def test_upstream_change_fails_until_recorded(self):
        uw.record(self.root, PORT, [SOURCE])
        self.write(SOURCE, "void toggle() {\n    enable(\"b\");\n}\n")
        rc, _, err = self.run_main("check")
        self.assertEqual(rc, 1)
        self.assertIn(f"{SOURCE} changed", err)
        self.assertIn(f"record {PORT}", err)
        self.assertEqual(self.run_main("record", PORT)[0], 0)
        self.assertEqual(self.kinds(), [])

    def test_line_ends_do_not_count_as_a_change(self):
        uw.record(self.root, PORT, [SOURCE])
        self.write(SOURCE, "void toggle() {\n    enable(\"a\");\n}\n", newline="\r\n")
        self.assertEqual(self.kinds(), [])

    def test_removed_upstream_file(self):
        uw.record(self.root, PORT, [SOURCE])
        (self.root / SOURCE).unlink()
        self.assertEqual(self.kinds(), ["source-missing"])

    def test_port_must_name_its_sources(self):
        other = "src/slic3r/Utils/OctoPrint.cpp"
        self.write(other, "upload\n")
        uw.record(self.root, PORT, [SOURCE, other])
        self.assertEqual(self.kinds(), ["header"])

    def test_missing_port(self):
        uw.record(self.root, PORT, [SOURCE])
        (self.root / "webui" / PORT).unlink()
        self.assertEqual(self.kinds(), ["port-missing"])

    def test_unlisted_port(self):
        self.assertEqual([(p["kind"], p["port"]) for p in uw.check(self.root)], [("unlisted", PORT)])

    def test_source_outside_the_workflow_paths(self):
        other = "src/slic3r/GUI/Plater.cpp"
        self.write(other, "plater\n")
        self.write("webui/" + PORT, f"// Ported from {SOURCE}\n// Ported from {other}\n")
        uw.record(self.root, PORT, [SOURCE, other])
        problems = uw.check(self.root)
        self.assertEqual([(p["kind"], p["source"]) for p in problems], [("not-watched", other)])

    def test_single_star_does_not_cross_folders(self):
        nested = "src/slic3r/Utils/sub/Moonraker.cpp"
        self.write(nested, "x\n")
        self.write("webui/" + PORT, f"// Ported from {nested}\n")
        uw.record(self.root, PORT, [nested])
        self.assertEqual(self.kinds(), ["not-watched"])

    def test_region_ignores_the_rest_of_the_file(self):
        self.write(SOURCE, "head\nfloat limit = 0.2f;\nvoid toggle()\n{\n    enable();\n}\ntail\n")
        rc, _, _ = self.run_main("record", PORT, SOURCE, "--region", SOURCE, "float limit", "}")
        self.assertEqual(rc, 0)
        self.write(SOURCE, "new head\nfloat limit = 0.2f;\nvoid toggle()\n{\n    enable();\n}\nnew tail\n")
        self.assertEqual(self.kinds(), [])
        self.write(SOURCE, "head\nfloat limit = 0.3f;\nvoid toggle()\n{\n    enable();\n}\ntail\n")
        problems = uw.check(self.root)
        self.assertEqual([p["kind"] for p in problems], ["changed"])
        self.assertIn('from "float limit" to "}"', problems[0]["message"])
        # a re-hash keeps the region
        uw.record(self.root, PORT, [])
        self.assertEqual(self.kinds(), [])
        rec = json.loads((self.root / "webui/upstream-watch.json").read_text())["ports"][PORT]["sources"][SOURCE]
        self.assertEqual(rec["regions"], [{"from": "float limit", "to": "}"}])

    def test_regions_watch_each_part_and_nothing_between(self):
        text = "void a()\n{\n    one();\n}\nvoid between() {}\nvoid b()\n{\n    two();\n}\n"
        self.write(SOURCE, text)
        rc, _, _ = self.run_main("record", PORT, SOURCE, "--region", SOURCE, "void a()", "}",
                                 "--region", SOURCE, "void b()", "}")
        self.assertEqual(rc, 0)
        self.write(SOURCE, text.replace("between() {}", "between() { changed(); }"))
        self.assertEqual(self.kinds(), [])
        self.write(SOURCE, text.replace("two();", "three();"))
        problems = uw.check(self.root)
        self.assertEqual([p["kind"] for p in problems], ["changed"])
        self.assertIn('from "void a()" to "}", from "void b()" to "}"', problems[0]["message"])

    def test_one_region_hashes_as_before(self):
        # A single region hashes as its lines alone, so recorded hashes stay valid.
        self.write(SOURCE, "head\nfloat limit = 0.2f;\n}\ntail\n")
        uw.record(self.root, PORT, [SOURCE], [(SOURCE, "float limit", "}")])
        rec = json.loads((self.root / "webui/upstream-watch.json").read_text())["ports"][PORT]["sources"][SOURCE]
        self.assertEqual(rec["sha256"], hashlib.sha256(b"float limit = 0.2f;\n}").hexdigest())

    def test_region_that_is_gone(self):
        self.write(SOURCE, "float limit = 0.2f;\n}\n")
        uw.record(self.root, PORT, [SOURCE], [(SOURCE, "float limit", "}")])
        self.write(SOURCE, "double limit = 0.2;\n}\n")
        self.assertEqual(self.kinds(), ["region-missing"])

    def test_region_must_be_found_to_record(self):
        rc, _, err = self.run_main("record", PORT, SOURCE, "--region", SOURCE, "nowhere", "}")
        self.assertEqual(rc, 1)
        self.assertIn("is not in the file", err)

    def test_forget(self):
        uw.record(self.root, PORT, [SOURCE])
        (self.root / "webui" / PORT).unlink()
        self.assertEqual(self.run_main("forget", PORT)[0], 0)
        self.assertEqual(self.kinds(), [])

    def test_json_output(self):
        rc, out, _ = self.run_main("check", "--json")
        self.assertEqual(rc, 1)
        self.assertEqual(json.loads(out)[0]["kind"], "unlisted")

    def test_bad_watch_file(self):
        self.write("webui/upstream-watch.json", json.dumps({"format": 1, "ports": {PORT: {"sources": {}}}}))
        rc, _, err = self.run_main("check")
        self.assertEqual(rc, 1)
        self.assertIn("lists no sources", err)

    def test_record_unknown_port_needs_sources(self):
        rc, _, err = self.run_main("record", PORT)
        self.assertEqual(rc, 1)
        self.assertIn("not listed", err)


class RealTreeTest(unittest.TestCase):
    def test_the_tree_passes(self):
        self.assertEqual(uw.check(uw.REPO), [])

    def test_reads_the_real_workflow(self):
        paths = uw.workflow_push_paths((uw.REPO / uw.WORKFLOW).read_text(encoding="utf-8"))
        self.assertIn("webui/**", paths)


if __name__ == "__main__":
    unittest.main()
