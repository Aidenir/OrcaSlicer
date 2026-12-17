"""Offline checks for the P2S camera's per-printer issuer cache."""
import asyncio
import importlib.util
from pathlib import Path
import ssl
import subprocess
import tempfile
import unittest
from unittest.mock import AsyncMock, Mock, patch

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location("camera", ROOT / "webui/server/bambu/camera.py")
camera = importlib.util.module_from_spec(spec)
spec.loader.exec_module(camera)


class CameraCache(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "camera-issuer.pem"
        self.config = dict(model_id="N7", serial="test", ip="127.0.0.1",
                           ca_file=str(ROOT / "resources/cert/printer.cer"))

    def test_bad_cache_is_a_miss(self):
        for data in (b"bad", b"-----BEGIN CERTIFICATE-----\nbad\n-----END CERTIFICATE-----", b"x" * 17000):
            camera.save_issuer(self.path, data)
            self.assertIsNone(camera.cached_issuer(self.path, self.config["ca_file"]))

    def test_hit_skips_mqtt_and_checks_serial(self):
        with patch.object(camera, "cached_issuer", return_value="verified"), \
             patch.object(camera, "tls", return_value=Mock(verify_flags=0)) as tls, \
             patch.object(subprocess, "run") as run, \
             patch.object(asyncio, "open_connection", new_callable=AsyncMock) as connect:
            asyncio.run(camera.camera_connection(self.config, self.path))
            run.assert_not_called()
            tls.return_value.load_verify_locations.assert_called_once_with(cadata="verified")
            self.assertEqual(connect.call_args.kwargs["server_hostname"], self.config["serial"])

    def test_rotation_fetches_new_intermediate_only_after_verified_connection(self):
        issuer = b"-----BEGIN CERTIFICATE-----\nissuer\n-----END CERTIFICATE-----"
        chain = issuer.replace(b"issuer", b"leaf") + b"\n" + issuer
        with patch.object(camera, "cached_issuer", return_value="old"), \
             patch.object(camera, "tls", side_effect=lambda _: Mock(verify_flags=0)), \
             patch.object(subprocess, "run", return_value=Mock(stdout=chain)), \
             patch.object(asyncio, "open_connection", new_callable=AsyncMock) as connect:
            connect.side_effect = [ssl.SSLCertVerificationError(), ssl.SSLCertVerificationError()]
            with self.assertRaises(ssl.SSLCertVerificationError):
                asyncio.run(camera.camera_connection(self.config, self.path))
            self.assertFalse(self.path.exists())
            connect.side_effect = [ssl.SSLCertVerificationError(), "connected"]
            self.assertEqual(asyncio.run(camera.camera_connection(self.config, self.path)), "connected")
            self.assertEqual(self.path.read_bytes(), issuer)
