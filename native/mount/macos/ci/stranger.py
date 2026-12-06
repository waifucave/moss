#!/usr/bin/env python3
# macOS runner only: another program connecting to the helper's port after the mount. It sends NFSv3 GETATTR with a
# made-up 16-byte handle and a MOUNT of an export path it guesses, and prints the status each gets.
#   stranger.py <port>     prints "connect=… getattr=<nfsstat3> mount=<mountstat3>"
import os
import socket
import struct
import sys

port = int(sys.argv[1])


def call(sock, xid, prog, vers, proc, args):
    body = struct.pack(">IIIIII", xid, 0, 2, prog, vers, proc)
    body += struct.pack(">IIII", 0, 0, 0, 0)  # AUTH_NONE credential and verifier
    body += args
    sock.sendall(struct.pack(">I", 0x80000000 | len(body)) + body)
    head = b""
    while len(head) < 4:
        chunk = sock.recv(4 - len(head))
        if not chunk:
            return "closed"
        head += chunk
    n = struct.unpack(">I", head)[0] & 0x7FFFFFFF
    data = b""
    while len(data) < n:
        chunk = sock.recv(n - len(data))
        if not chunk:
            return "closed"
        data += chunk
    _, mtype, rstat = struct.unpack_from(">III", data, 0)
    if rstat != 0:
        return "denied"
    vlen = struct.unpack_from(">I", data, 16)[0]
    off = 20 + ((vlen + 3) & ~3)
    astat = struct.unpack_from(">I", data, off)[0]
    if astat != 0:
        return "accept_stat=%d" % astat
    return str(struct.unpack_from(">I", data, off + 4)[0])


def opaque(b):
    return struct.pack(">I", len(b)) + b + b"\0" * ((4 - len(b) % 4) % 4)


try:
    s = socket.create_connection(("127.0.0.1", port), timeout=10)
except OSError as e:
    print("connect=refused (%s)" % e)
    sys.exit(0)
try:
    g = call(s, 1, 100003, 3, 1, opaque(os.urandom(16)))  # NFSPROC3_GETATTR; 70 is NFS3ERR_STALE
    m = call(s, 2, 100005, 3, 1, opaque(b"/moss-guess"))  # MOUNTPROC3_MNT
    print("connect=ok getattr=%s mount=%s" % (g, m))
except OSError as e:
    print("connect=ok then %s" % e)
