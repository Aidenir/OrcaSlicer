"""Loopback-only Bambu storage upload and directory listings with TLS on both channels."""

from pathlib import Path
import socket
import ssl
import subprocess
import threading


def make_tls_context(directory):
    root = Path(directory)
    cert, key = root / "test.pem", root / "key.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                    "-subj", "/CN=093TESTP2S", "-addext", "subjectAltName=DNS:093TESTP2S",
                    "-days", "1", "-out", cert, "-keyout", key],
                   check=True, stderr=subprocess.PIPE)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(cert, key)
    return tls, cert.name


class FakeStorage:
    def __init__(self, directory, connections=3):
        self.connections = connections
        self.deleted = []
        self.tls, ca = make_tls_context(directory)
        self.listener = socket.create_server(("127.0.0.1", 0))
        self.listener.settimeout(45)
        self.config = dict(ip="127.0.0.1", port=self.listener.getsockname()[1],
                           serial="093TESTP2S", name="Test storage", model_id="N7",
                           ca_file=ca, access_code="testonly")
        self.data = bytearray()
        self.filename = None
        self.error = None
        self.thread = threading.Thread(target=self.run, daemon=True)
        self.thread.start()

    def run(self):
        try:
            with self.listener:
                for _ in range(self.connections):
                    sock, _ = self.listener.accept()
                    sock.settimeout(10)
                    with self.tls.wrap_socket(sock, server_side=True) as control, control.makefile("rb") as stream:
                        self.serve(control, stream)
        except Exception as error:
            self.error = error

    def serve(self, control, stream):
        def reply(line):
            control.sendall((line + "\r\n").encode())

        replies = {"USER bblp": "331 Password", "PASS testonly": "230 OK",
                   "PBSZ 0": "200 OK", "PROT P": "200 OK", "PWD": '257 "/"',
                   "TYPE A": "200 OK", "CWD timelapse": "250 OK",
                   "TYPE I": "200 OK", "QUIT": "221 Bye"}
        reply("220 Test storage")
        private = authenticated = timelapse = False
        temp = None
        with socket.create_server(("127.0.0.1", 0)) as data:
            data.settimeout(10)
            while line := stream.readline(2048):
                cmd = line.decode().strip()
                if cmd in replies:
                    timelapse |= cmd == "CWD timelapse"
                    authenticated |= cmd == "PASS testonly"
                    private |= cmd == "PROT P"
                    reply(replies[cmd])
                elif cmd == "EPSV":
                    reply(f"229 Passive (|||{data.getsockname()[1]}|)")
                elif cmd == "NLST" and authenticated and private:
                    reply("150 Listing")
                    sock, _ = data.accept()
                    sock.settimeout(10)
                    names = (["clip.MP4", "test.avi", "omit.gcode"] if timelapse else
                             [self.filename or "test.3mf", "demo.gcode", "test.part", "other.mp4",
                              ".hidden.3mf", "demo.gcode", "folder/nested.gcode", "notes.txt"])
                    with self.tls.wrap_socket(sock, server_side=True) as channel:
                        channel.sendall(("\r\n".join(names) + "\r\n").encode())
                        channel.unwrap().close()
                    reply("226 Complete")
                elif self.filename and cmd == "SIZE " + self.filename and authenticated:
                    reply("213 " + str(len(self.data)))
                elif cmd == "SIZE demo.gcode" and authenticated:
                    reply("213 4")
                elif cmd in ("RETR demo.gcode", "RETR " + (self.filename or "")) and authenticated and private:
                    reply("150 Transfer")
                    sock, _ = data.accept()
                    with self.tls.wrap_socket(sock, server_side=True) as channel:
                        channel.sendall(b"G28\n" if cmd.endswith("demo.gcode") else self.data)
                        channel.unwrap().close()
                    reply("226 Complete")
                elif cmd == "DELE demo.gcode" and authenticated and private:
                    self.deleted.append(cmd[5:])
                    reply("250 Deleted")
                elif cmd.startswith("STOR ") and authenticated and private and cmd.endswith(".part"):
                    temp = cmd[5:]
                    reply("150 Transfer")
                    sock, _ = data.accept()
                    sock.settimeout(10)
                    with self.tls.wrap_socket(sock, server_side=True) as channel:
                        while chunk := channel.recv(8192):
                            self.data.extend(chunk)
                        channel.unwrap().close()
                    reply("226 Complete")
                elif temp and cmd == "RNFR " + temp:
                    reply("350 Ready")
                elif temp and cmd == "RNTO " + temp[:-5] + ".gcode.3mf":
                    self.filename = cmd[5:]
                    reply("250 Saved")
                else:
                    raise ValueError("Unexpected FTPS command " + cmd.split()[0])
