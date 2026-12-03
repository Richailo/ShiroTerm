import os
import pty
import select
import subprocess
import sys


def readable(fd):
    if not select.select([fd], [], [], 5)[0]:
        raise AssertionError("Serial test timed out waiting for data")


def line(process):
    readable(process.stdout.fileno())
    return process.stdout.readline()


def start(device):
    return subprocess.Popen(
        [sys.argv[1], "open", device, "9600", "8", "1", "none", "none", "off", "off"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0,
    )


master, slave = pty.openpty()
device = os.ttyname(slave)
os.close(slave)
process = start(device)
try:
    assert line(process) == b"R\n"
    payload = "Próba transmisji 🚆".encode()
    process.stdin.write(b"W" + payload.hex().encode() + b"\n")
    assert line(process) == b"A\n"
    received = b""
    while len(received) < len(payload):
        readable(master)
        received += os.read(master, 4096)
    assert received == payload
    os.write(master, payload)
    received = b""
    while len(received) < len(payload):
        reply = line(process)
        assert reply.startswith(b"D"), reply
        received += bytes.fromhex(reply[1:].decode().strip())
    assert received == payload
    process.stdin.write(b"B\n")
    assert line(process) == b"A\n"
    process.stdin.write(b"Q\n")
    assert process.wait(timeout=5) == 0
    process = start(device)
    assert line(process) == b"R\n"
    os.close(master)
    master = None
    assert line(process) == b"E disconnected\n"
    assert process.wait(timeout=5) == 2
finally:
    if master is not None:
        os.close(master)
    if process.poll() is None:
        process.kill()
    process.wait()
