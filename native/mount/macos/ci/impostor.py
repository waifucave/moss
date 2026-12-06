#!/usr/bin/env python3
# macOS runner only: a stand-in server bound to a freed port at once (SO_REUSEADDR, as most listeners set it): every
# connection gets a few bytes of garbage and is held open. Stands for any local process that takes the port after the
# helper died. Prints "bound" once listening, or "refused: <reason>".
import socket
import sys
import threading

port = int(sys.argv[1])
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
try:
    s.bind(("127.0.0.1", port))
    s.listen(8)
except OSError as e:
    print("refused: %s" % e, flush=True)
    sys.exit(0)
print("bound", flush=True)


def serve(c):
    try:
        c.recv(4096)
        c.sendall(b"\x80\x00\x00\x08garbage!")
        c.recv(4096)
    except OSError:
        pass


while True:
    c, _ = s.accept()
    threading.Thread(target=serve, args=(c,), daemon=True).start()
