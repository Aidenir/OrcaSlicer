"""Integration checks for the operator-managed plugin worker (Python 3.12)."""

from http.client import HTTPConnection
import json
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import unittest


SCRIPT = """# /// script
# requires-python = ">=3.12"
# [tool.orcaslicer.plugin]
# name = "Worker test"
# version = "1.2"
# ///
import orca
import json
from pathlib import Path

class Counter(orca.script.ScriptPluginCapabilityBase):
    def get_name(self):
        return "Counter"

    def get_default_config(self):
        return {"runs": 0}

    def on_load(self):
        self.home = Path(orca.host.plugin.storage())

    async def execute(self):
        count = json.loads(self.get_config())["runs"] + 1
        self.save_config(json.dumps({"runs": count}))
        return orca.ExecutionResult.success(str(count), self.get_config_version())

    def on_unload(self):
        (self.home / "closed").touch()

@orca.plugin
class TestPlugin(orca.base):
    def register_capabilities(self):
        orca.register_capability(Counter)
"""


class PagesTest(unittest.TestCase):
    def test_worker(self):
        folder = Path(__file__).parent
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            script = root / "script.py"
            script.write_text(SCRIPT)
            broken = root / "broken.py"
            broken.write_text(SCRIPT.split("import orca")[0] + 'raise RuntimeError("private-secret")')
            address = str(root / "test.sock")

            def request(body=None, status=200):
                conn = HTTPConnection("localhost")
                with socket.socket(socket.AF_UNIX) as sock:
                    sock.settimeout(4)
                    sock.connect(address)
                    conn.sock = sock
                    conn.request("GET" if body is None else "POST", "/pages", json.dumps(body))
                    response = conn.getresponse()
                    self.assertEqual(response.status, status)
                    if status == 200:
                        return json.load(response)
                    response.read()

            for count in (1, 2):
                with subprocess.Popen([sys.executable, "-I", folder / "pages.py", address,
                                       broken, folder / "filament_length.py", script]) as worker:
                    try:
                        for _ in range(100):
                            if Path(address).exists() or worker.poll() is not None:
                                break
                            time.sleep(.05)
                        page, action, error = request()
                        self.assertEqual(error, dict(name="broken.py", source="broken.py", html="", failed=True))
                        self.assertEqual(page["version"], "1.0.0")
                        self.assertEqual(page["source"], "filament_length.py")
                        self.assertNotIn(tmp, json.dumps(request()))
                        self.assertIn("Calculate", page["html"])
                        self.assertTrue(action["script"])
                        self.assertEqual(request(dict(name=page["name"], data=[1000, 1.24, 1.75])), ["335.28 m"])
                        request(dict(name="Counter", data={}), 400)
                        request(dict(name="../unknown", data={}), 400)
                        result, = request(dict(name="Counter", data={"action": "execute"}))
                        self.assertEqual(result, dict(status="Success", message=str(count), data="1.2"))
                    finally:
                        worker.terminate()
                self.assertFalse(Path(address).exists())
                self.assertTrue(list(root.rglob("closed")))


if __name__ == "__main__":
    unittest.main()
