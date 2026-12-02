#!/usr/bin/env python3
# macOS runner only: one small record (under 64 bytes) whose inner length field announces gigabytes, as any local
# user could send to the helper's port. Prints whether the helper closed the connection.
#   hostile.py <port> cred|mountpath|handle|name
import os
import socket
import struct
import sys

port, kind = int(sys.argv[1]), sys.argv[2]
HUGE = 0xF0000000


def call_head(prog, vers, proc, cred_len=0):
    # xid, CALL, rpcvers 2, prog, vers, proc, cred (AUTH_NONE flavor, length), verifier AUTH_NONE (0, 0)
    return struct.pack(">IIIIII", 7, 0, 2, prog, vers, proc) + struct.pack(">II", 0, cred_len)


if kind == "cred":
    body = call_head(100003, 3, 1, cred_len=HUGE) + b"\0" * 16
elif kind == "mountpath":
    body = call_head(100005, 3, 1) + struct.pack(">II", 0, 0) + struct.pack(">I", HUGE) + b"\0" * 8
elif kind == "handle":
    body = call_head(100003, 3, 1) + struct.pack(">II", 0, 0) + struct.pack(">I", HUGE) + b"\0" * 8
elif kind == "name":
    # LOOKUP: a 16-byte (made-up) handle, then a name announcing gigabytes.
    body = call_head(100003, 3, 3) + struct.pack(">II", 0, 0) + struct.pack(">I", 16) + os.urandom(16) + struct.pack(">I", HUGE)
else:
    sys.exit("kind: cred|mountpath|handle|name")
s = socket.create_connection(("127.0.0.1", port), timeout=10)
s.sendall(struct.pack(">I", 0x80000000 | len(body)) + body)
s.settimeout(5)
try:
    data = s.recv(4096)
    print("%s: recordBytes=%d closed=%s replyBytes=%d" % (kind, len(body), data == b"", len(data)))
except socket.timeout:
    print("%s: recordBytes=%d closed=False (no answer in 5 s)" % (kind, len(body)))
except OSError as e:
    print("%s: recordBytes=%d closed=True (%s)" % (kind, len(body), e))
