#!/usr/bin/env python3
"""Unix stream socket helper for the spike (dummy data only).

  sock.py serve PATH            bind PATH, listen, echo what each client sends until killed; prints READY
  sock.py ping PATH             connect, send a few KB, expect it echoed back; prints OK or FAIL <why>; exit 0 only on OK
  sock.py roundtrip PATH        bind, listen, connect from this same process's child, a few KB through; prints OK or FAIL <why>
"""
import os
import socket
import sys
import threading

PAYLOAD = (b"moss-socket-volume-spike-" * 200)[:4096]


def serve(path, ready=True):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.bind(path)
    s.listen(8)
    if ready:
        print("READY", flush=True)
    while True:
        c, _ = s.accept()
        try:
            buf = c.recv(65536)
            c.sendall(buf)
        finally:
            c.close()


def ping(path):
    c = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    c.settimeout(5)
    try:
        c.connect(path)
        c.sendall(PAYLOAD)
        got = b""
        while len(got) < len(PAYLOAD):
            part = c.recv(65536)
            if not part:
                break
            got += part
        print("OK" if got == PAYLOAD else "FAIL short-echo %d" % len(got))
        return 0 if got == PAYLOAD else 1
    except Exception as e:  # the reason is the fact
        print("FAIL %s: %s" % (type(e).__name__, e))
        return 1
    finally:
        c.close()


if __name__ == "__main__":
    mode, path = sys.argv[1], sys.argv[2]
    if mode == "serve":
        serve(path)
    elif mode == "ping":
        sys.exit(ping(path))
    elif mode == "roundtrip":
        t = threading.Thread(target=serve, args=(path, False), daemon=True)
        t.start()
        for _ in range(50):
            if os.path.exists(path):
                break
            threading.Event().wait(0.05)
        sys.exit(ping(path))
