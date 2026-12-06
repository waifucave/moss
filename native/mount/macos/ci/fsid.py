#!/usr/bin/env python3
# macOS runner only: the fsid of the file system a path is on, as the engine records it (statfs f_fsid, two signed
# 32-bit words, "val0:val1"). struct statfs (64-bit inodes): f_bsize u32, f_iosize i32, then five u64, then f_fsid.
import ctypes
import ctypes.util
import struct
import sys

libc = ctypes.CDLL(ctypes.util.find_library("c"), use_errno=True)
buf = ctypes.create_string_buffer(4096)
if libc.statfs(sys.argv[1].encode(), buf) != 0:
    sys.exit("statfs: errno %d" % ctypes.get_errno())
a, b = struct.unpack_from("<ii", buf.raw, 48)
print("%d:%d" % (a, b))
