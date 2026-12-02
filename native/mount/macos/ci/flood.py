#!/usr/bin/env python3
# macOS runner only: a stranger trying to exhaust the helper after the mount.
#   flood.py big <port>      announce a 2 GiB record and send a little: prints whether the helper closed it
#   flood.py many <port> N   open N connections and hold them: prints how many the helper kept open after 2 s
#   flood.py frag <port>     send non-final fragments for ever: prints after how many bytes the helper closed it
import socket
import struct
import sys
import time

mode, port = sys.argv[1], int(sys.argv[2])


def closed(s, wait=3.0):
    s.settimeout(wait)
    try:
        return s.recv(1) == b""
    except socket.timeout:
        return False
    except OSError:
        return True


if mode == "big":
    s = socket.create_connection(("127.0.0.1", port), timeout=10)
    s.sendall(struct.pack(">I", 0x80000000 | (2**31 - 1)) + b"\0" * 4096)
    print("bigRecordClosed=%s" % closed(s))
elif mode == "many":
    n = int(sys.argv[3])
    socks = []
    for _ in range(n):
        try:
            socks.append(socket.create_connection(("127.0.0.1", port), timeout=5))
        except OSError:
            break
    time.sleep(2)
    alive = sum(1 for s in socks if not closed(s, 0.05))
    print("opened=%d keptOpen=%d" % (len(socks), alive), flush=True)
    time.sleep(float(sys.argv[4]) if len(sys.argv) > 4 else 0)
elif mode == "frag":
    s = socket.create_connection(("127.0.0.1", port), timeout=10)
    sent = 0
    try:
        for _ in range(4096):
            s.sendall(struct.pack(">I", 65536) + b"\0" * 65536)  # a non-final fragment, 64 KiB
            sent += 65540
    except OSError:
        pass
    print("fragmentsClosedAfterBytes=%d closed=%s" % (sent, closed(s)))
