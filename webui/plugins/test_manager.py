"""Run after building orca-extension-runner:local. No cloud account is used."""
import base64
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from manager import Manager, isolated


SAMPLE = Path(__file__).with_name("filament_length.py").read_bytes()
HOOK = b"""# /// script
# [tool.orcaslicer.plugin]
# name = "Layer Counter"
# version = "1.0"
# ///
import orca
class Counter(orca.slicing.SlicingPipelineCapabilityBase):
    def get_name(self):
        return "Layers"
    def execute(self, ctx):
        if ctx.step == orca.slicing.Step.posSlice:
            return orca.ExecutionResult.success(str(len(ctx.object.layers())))
@orca.plugin
class Package(orca.base):
    def register_capabilities(self):
        orca.register_capability(Counter)
"""


class Extensions(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.manager = Manager(Path(tmp.name), "orca-extension-runner:local")

    def call(self, action, **kwargs):
        return self.manager.handle(dict(action=action, **kwargs))

    def preview(self, raw):
        return self.call("preview", payload=base64.b64encode(raw).decode())

    def install(self, raw):
        reply = self.preview(raw)
        self.call("install", ticket=reply["ticket"], approve=reply["review"]["digest"])
        return reply["review"]["id"]

    def test_isolation(self):
        for code in (b"open('/data/web-password')", b"open('/etc/example','w')",
                     b"import socket; socket.create_connection(('127.0.0.1', 8080))"):
            with self.assertRaises(ValueError):
                self.install(HOOK + b"\n" + code)
        with self.assertRaises(TimeoutError):
            isolated(self.manager.image, dict(payload=base64.b64encode(HOOK + b"\nwhile True: pass").decode(),
                                              storage={}, module=""), timeout=3)
        self.assertEqual(self.call("list")["plugins"], [])

    def test_lifecycle(self):
        key = self.install(SAMPLE)
        args = dict(name="Filament length", data=[1000, 1.24, 1.75], id=key)
        with self.assertRaises(ValueError):
            self.call("run", **args)
        self.call("enable", id=key)
        self.assertEqual(self.call("run", **args)["messages"], ["335.28 m"])
        self.call("configure", id=key, config={"Filament length": {"metric": True}})
        updated = SAMPLE.replace(b"1.0.0", b"2.0.0")
        self.assertTrue(self.preview(updated.replace(b"# [tool", b'# dependencies = ["numpy"]\n# [tool'))["review"]["blocked"])
        self.assertTrue(self.preview(updated + b'\norca.request_permissions(network=["https://example.com"])')["review"]["blocked"])
        with self.assertRaises(ValueError):
            self.install(updated + b"\nraise RuntimeError()")
        self.assertEqual(self.call("list")["plugins"][0]["version"], "1.0.0")
        self.install(updated)
        self.assertTrue(self.preview(SAMPLE)["review"]["blocked"])
        self.call("disable", id=key)
        self.call("uninstall", id=key, keep=True)
        self.manager = Manager(self.manager.directory, self.manager.image)
        self.install(updated)
        self.assertTrue(self.call("list")["plugins"][0]["capabilities"][0]["config"]["metric"])
        self.call("uninstall", id=key)
        self.assertEqual(list(self.manager.records()), [])

    def test_hook(self):
        key = self.install(HOOK)
        self.call("enable", id=key)
        args = dict(names=["Layers"], objects=[dict(id=12, layers=40)])
        self.assertEqual(self.call("hook", **args)["messages"], ["40"])
        self.call("disable", id=key)
        self.assertEqual(self.call("hook", **args)["messages"], [])

    def test_wheel(self):
        out = io.BytesIO()
        with zipfile.ZipFile(out, "w") as archive:
            archive.writestr("pack-1.0.dist-info/METADATA", "Name: pack\nVersion: 1.0\n")
            archive.writestr("pack/__init__.py", """import orca, os
class Beds(orca.resource_printer_asset.ResourcePrinterAssetPluginCapabilityBase):
    def get_name(self): return 'Beds'
    def get_asset_dir(self): return os.path.dirname(__file__)
@orca.plugin
class Pack(orca.base):
    def register_capabilities(self): orca.register_capability(Beds)
""")
            archive.writestr("pack/test.png", b"fixture")
        key = self.install(out.getvalue())
        self.call("enable", id=key)
        result = self.call("asset", id=key, name="Beds", file="test.png")
        self.assertEqual(base64.b64decode(result["content"]), b"fixture")

    @patch("manager.cloud")
    def test_cloud(self, fetch):
        fetch.return_value = {"data": [dict(uuid="abc", name="Layers", version="1")]}
        session = self.call("connect", token="test")["session"]
        self.assertEqual(self.call("subscriptions", session=session)["subscriptions"][0]["id"], "abc")
        self.assertEqual(self.call("list")["plugins"], [])
        self.call("unsubscribe", session=session, source="abc")
        self.assertEqual(fetch.call_args.kwargs["method"], "DELETE")
        fetch.return_value = {"upserts": [{"content": {"name": "PLA"}}]}
        self.assertEqual(self.call("pull", session=session)["profiles"], [{"name": "PLA"}])
        self.call("disconnect", session=session)
        self.assertEqual(self.call("pull", session=session)["error"], "expired")

    @patch("manager.cloud")
    def test_subscribed_package_review_and_interrupted_pull(self, fetch):
        row = dict(uuid="sub", name="Layer Counter", version="1.0")
        fetch.side_effect = [
            {"data": [row]}, {"data": [row]},
            {"data": [dict(plugin_id="sub", download_link="https://files.orcaslicer.com/layers")]},
            HOOK, TimeoutError(),
        ]
        session = self.call("connect", token="example")["session"]
        preview = self.call("download", session=session, source="sub")
        self.assertEqual(preview["review"]["source"], "sub")
        self.assertEqual(self.call("list")["plugins"], [])
        self.call("install", ticket=preview["ticket"], approve=preview["review"]["digest"])
        self.assertFalse(self.call("list")["plugins"][0]["enabled"])
        with self.assertRaises(TimeoutError):
            self.call("pull", session=session)
        self.call("disconnect", session=session)
        self.assertEqual(self.call("list")["plugins"][0]["version"], "1.0")
