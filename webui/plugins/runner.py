"""One capability invocation. Run only inside the disposable extension container."""
import base64
import contextlib
import io
import json
from pathlib import Path
import sys
import types
import zipfile

sys.path.insert(0, "/runner")
import pages


class Pipeline(pages.Capability):
    pass


class Texture(pages.Capability):
    pass


class PrinterAsset(pages.Capability):
    pass


def extend(orca, register):
    orca.slicing = types.SimpleNamespace(SlicingPipelineCapabilityBase=Pipeline,
                                        Step=types.SimpleNamespace(posSlice="posSlice"))
    orca.resource_texture = types.SimpleNamespace(ResourceTexturePluginCapabilityBase=Texture)
    orca.resource_printer_asset = types.SimpleNamespace(ResourcePrinterAssetPluginCapabilityBase=PrinterAsset)

    def permissions(**values):
        # Private storage needs no grants. External access is never available.
        if any(values.values()):
            raise PermissionError()
        return True

    orca.request_permissions = permissions


def invoke(job):
    root = Path("/tmp/package")
    root.mkdir()
    raw = base64.b64decode(job["payload"], validate=True)
    data = Path("/tmp/data")
    if job["module"]:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            archive.extractall(root)
        sys.path.insert(0, str(root))
        paths, modules = [], [job["module"]]
    else:
        script = root / "plugin.py"
        script.write_bytes(raw)
        paths, modules = [script], []
    for name, value in job["storage"].items():
        target = data / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(base64.b64decode(value))
    items, _, errors = pages.load(paths, data, modules, extend, (Pipeline, Texture, PrinterAsset))
    if errors or not items:
        raise ValueError()
    result = {"capabilities": []}
    for name, cap in items.items():
        kind = next(k for k in (pages.Script, pages.Page, Pipeline, Texture, PrinterAsset) if isinstance(cap, k))
        record = {"name": name, "kind": kind.__name__, "assets": []}
        if name in job["config"]:
            cap.save_config(json.dumps(job["config"][name]))
        if kind in (Texture, PrinterAsset):
            folder = Path(cap.call("get_texture_dir" if kind is Texture else "get_asset_dir")).resolve()
            if not folder.is_relative_to(root):
                raise ValueError()
            extensions = (".png", ".jpg", ".jpeg", ".webp") if kind is Texture else (".png", ".stl", ".svg")
            for file in folder.iterdir():
                if file.is_file() and file.resolve().is_relative_to(root) and file.suffix.lower() in extensions:
                    record["assets"].append(file.name)
                    if job["action"] == "asset" and job["name"] == name and job["file"] == file.name:
                        result["content"] = base64.b64encode(file.read_bytes()).decode()
        if job["name"] == name:
            if kind is pages.Page and job["action"] == "run":
                if "data" in job:
                    cap._messages = []
                    cap.call("on_message", job["data"])
                    result["messages"] = cap._messages
                else:
                    result["html"] = cap.call("get_ui")
            if kind is pages.Script and job["action"] == "run":
                reply = cap.call("execute")
                result.update(message=reply.message, status=reply.status.name, data=reply.data)
            if kind is Pipeline and job["action"] == "hook":
                result["messages"] = []
                for item in job["objects"]:
                    obj = types.SimpleNamespace(id=item["id"], layers=lambda: range(item["layers"]))
                    ctx = types.SimpleNamespace(step="posSlice", object=obj, cancelled=lambda: False)
                    reply = cap.call("execute", ctx)
                    if reply.status == pages.PluginResult.FatalError:
                        raise ValueError()
                    if reply.message:
                        result["messages"].append(reply.message)
        record["config"] = json.loads(cap.get_config())
        result["capabilities"].append(record)
    result["storage"] = {}
    total = 0
    for file in data.rglob("*"):
        if file.is_file() and file.resolve().is_relative_to(data):
            total += file.stat().st_size
            if total > 1024 * 1024:
                raise ValueError()
            result["storage"][str(file.relative_to(data))] = base64.b64encode(file.read_bytes()).decode()
    return result


if __name__ == "__main__":
    with contextlib.redirect_stdout(io.StringIO()):
        output = invoke(json.load(sys.stdin))
    print(json.dumps(output, allow_nan=False))
