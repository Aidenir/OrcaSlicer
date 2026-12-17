"""One private socket per active camera. No credentials in process arguments or files."""
import asyncio
import hashlib
import io
import json
import os
import re
import socket
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import quote


def centauri_frames(config):
    from http.client import HTTPConnection
    from PIL import Image

    connection = HTTPConnection(config["ip"], 8080, timeout=8)
    try:
        connection.request("GET", "/video")
        with connection.getresponse() as response:
            buffer = bytearray()
            while response.status == 200 and len(buffer) < 4 * 1024 * 1024:
                chunk = response.read1(65536)
                if not chunk:
                    break
                buffer.extend(chunk)
                while (start := buffer.find(b"\xff\xd8")) >= 0:
                    end = buffer.find(b"\xff\xd9", start + 2)
                    if end < 0:
                        break
                    with Image.open(io.BytesIO(buffer[start:end + 2]), formats=["JPEG"]) as image:
                        if image.width * image.height <= 4096 * 2160:
                            yield image
                    del buffer[:end + 2]
    finally:
        connection.close()


def tls(config):
    return ssl.create_default_context(cafile=config["ca_file"])


def jpeg_frames(config):
    from PIL import Image

    def read(stream, size):
        data = stream.read(size)
        if len(data) != size:
            raise EOFError
        return data

    with socket.create_connection((config["ip"], 6000), timeout=6) as raw:
        with tls(config).wrap_socket(raw, server_hostname=config["serial"]) as camera:
            camera.sendall(struct.pack("<4I32s32s", 64, 0x3000, 0, 0, b"bblp", config["access_code"].encode()))
            with camera.makefile("rb") as stream:
                while True:
                    size, = struct.unpack_from("<I", read(stream, 16))
                    if not 0 < size <= 4 * 1024 * 1024:
                        raise ValueError
                    image = Image.open(io.BytesIO(read(stream, size)), formats=["JPEG"])
                    if image.width > 4096 or image.height > 2160:
                        raise ValueError
                    yield image


def cached_issuer(path, ca_file):
    # A writable cache must never introduce a new trust root. Verify the exact
    # certificate we will load, using only the printer CA bundle.
    try:
        with path.open("rb") as file:
            pem = file.read(16385)
        if len(pem) > 16384 or pem.count(b"-----BEGIN") != 1:
            return None
        subprocess.run(["/usr/bin/openssl", "verify", "-CAfile", ca_file,
                        "-no-CApath", "-no-CAstore"], input=pem,
                       capture_output=True, timeout=3, check=True)
        return pem.decode("ascii")
    except (OSError, UnicodeError, subprocess.SubprocessError):
        return None


def save_issuer(path, pem):
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
            try:
                file.write(pem)
                file.flush()
                os.replace(file.name, path)
            finally:
                Path(file.name).unlink(missing_ok=True)
    except OSError:
        pass  # A read-only printer directory still supports streaming.


async def camera_connection(config, cache):
    def new_context():
        context = tls(config)
        # Require a full chain to a bundled root even on Python 3.13+.
        context.verify_flags &= ~getattr(ssl, "VERIFY_X509_PARTIAL_CHAIN", 0)
        return context

    context = new_context()

    async def connect():
        return await asyncio.wait_for(asyncio.open_connection(
            config["ip"], 322, ssl=context, server_hostname=config["serial"]), 12)

    # The P2S omits its intermediate CA. On a hit, skip the second LAN handshake.
    issuer = cached_issuer(cache, config["ca_file"]) if config["model_id"] == "N7" else None
    if issuer or config["model_id"] != "N7":
        try:
            if issuer:
                context.load_verify_locations(cadata=issuer)
            return await connect()
        except ssl.SSLCertVerificationError as error:
            if not issuer and error.verify_code != 20:  # Missing issuer
                raise
            # The printer may have rotated its certificate since the last view.
            context = new_context()

    certificates = []
    try:
        chain = await asyncio.to_thread(subprocess.run, [
            "/usr/bin/openssl", "s_client", "-connect", config["ip"] + ":8883",
            "-verify_return_error", "-verify_hostname", config["serial"],
            "-CAfile", config["ca_file"], "-showcerts",
        ], input=b"", capture_output=True, timeout=12, check=True)
        certificates = re.findall(rb"-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----",
                                  chain.stdout, re.S)
        if len(certificates) > 1:
            context.load_verify_locations(cadata=b"\n".join(certificates[1:]).decode("ascii"))
    except (OSError, subprocess.SubprocessError):
        # Firmware that supplies a complete chain can still connect directly.
        pass
    stream = await connect()
    if config["model_id"] == "N7" and len(certificates) > 1:
        save_issuer(cache, certificates[1])
    return stream


def camera_request(request, config):
    # The P2S redirects plain RTSP URLs. Digest authentication covers the exact
    # request URI, so updating the scheme and authority also changes the response.
    origin = b"rtsps://" + config["ip"].encode() + b":322"
    request = re.sub(rb"rtsp://127[.]0[.]0[.]1:[0-9]+", origin, request)
    if b"Authorization: Digest" not in request:
        return request

    def digest(*fields):
        return hashlib.md5(b":".join(fields), usedforsecurity=False).hexdigest().encode()

    auth = dict(re.findall(rb'([a-z]+)="([^"]*)"', request))
    method, uri = request.split(b" ", 2)[:2]
    identity = digest(b"bblp", auth[b"realm"], config["access_code"].encode())
    response = digest(identity, auth[b"nonce"], digest(method, uri))
    return request.replace(auth[b'response'], response, 1)


async def rtsp(config, publish, cache):
    import av
    remote, upstream = await camera_connection(config, cache)

    async def requests(reader):
        try:
            while True:
                # RTCP packets share the TCP connection with RTSP headers.
                first = await reader.readexactly(1)
                if first == b"$":
                    header = await reader.readexactly(3)
                    packet = await reader.readexactly(int.from_bytes(header[1:], "big"))
                    upstream.write(first + header + packet)
                else:
                    request = first + await reader.readuntil(b"\r\n\r\n")
                    if config["model_id"] == "N7":
                        request = camera_request(request, config)
                    upstream.write(request)
                await upstream.drain()
        except asyncio.IncompleteReadError:
            pass
        finally:
            upstream.close()

    async def pump(reader, writer):
        try:
            while data := await reader.read(65536):
                writer.write(data)
                await writer.drain()
        finally:
            writer.close()

    async def relay(reader, writer):
        server.close()
        await asyncio.gather(requests(reader), pump(remote, writer))

    def decode(port):
        password = quote(config["access_code"], safe="")
        url = f"rtsp://bblp:{password}@127.0.0.1:{port}/streaming/live/1"
        options = {"rtsp_transport": "tcp"}
        if config["model_id"] == "N7":
            # Limit probing on the live stream. We sample frames by wall time.
            options.update(analyzeduration="600000", probesize="262144")
        with av.open(url, options=options, timeout=12) as container:
            last = 0
            for frame in container.decode(video=0):
                if time.monotonic() - last >= .25:
                    publish(frame.to_image())
                    last = time.monotonic()

    async with await asyncio.start_server(relay, "127.0.0.1", 0) as server:
        await asyncio.to_thread(decode, server.sockets[0].getsockname()[1])


def main():
    with open(sys.argv[1], encoding="utf-8") as file:
        config = json.load(file)
    latest = None

    def publish(image):
        nonlocal latest
        image.thumbnail((854, 480))
        output = io.BytesIO()
        image.convert("RGB").save(output, "JPEG", quality=78)
        latest = (time.monotonic(), output.getvalue())

    def stream():
        if config.get("transport") == "centauri":
            for image in centauri_frames(config):
                publish(image)
        elif config["model_id"] in {"C11", "C12", "N1", "N2S"}:
            for image in jpeg_frames(config):
                publish(image)
        else:
            asyncio.run(rtsp(config, publish, Path(sys.argv[1]).with_name("camera-issuer.pem")))

    worker = threading.Thread(target=stream, daemon=True)
    worker.start()
    with socket.socket(fileno=0) as client:
        client.settimeout(60 if config.get("model_id") == "N7" else 8)
        while client.recv(1):
            frame = latest
            if not worker.is_alive() or (frame and time.monotonic() - frame[0] > 10):
                return
            client.send(frame[1] if frame else b"W")


if __name__ == "__main__":
    # This process owns one stream. asyncio's executor would otherwise join
    # the still-decoding PyAV thread indefinitely after the client disconnects.
    try:
        main()
    except (TimeoutError, ConnectionError):
        pass
    except Exception:
        os._exit(1)
    os._exit(0)
