#!/usr/bin/env python3
"""Reports launch arguments a Release binary carries as a WHOLE string.

Usage: python3 -I release_doors.py <binary>... -- <arg>...

An argument counts only where it occurs as a whole string: the byte after it is 0x00 and the byte before it is not a
printable ASCII character (0x20 to 0x7E). Anything else is a piece of a longer string. This matters on x86_64, where a
Swift string literal of 15 bytes or fewer is stored inline as two 64-bit immediates and the last byte holds a marker
(0xE0 | count): a 15-byte literal ending in "-screen" puts "-screen" followed by 0xEF in the code, which `strings`
prints as the whole line "-screen".

What this cannot see: on arm64 a Swift literal of 15 bytes or fewer is spread across instructions in pieces too short
to find, and on x86_64 only arguments of up to 8 bytes show up as whole immediates. So most of these arguments (for
example -scenario, -newBotTry, -confirmUnpair) are not covered by this binary scan.

Each finding prints "release build of <App> reads launch argument <A>", <App> being the first binary's file name.
Exit 1 if any is found, 0 if none, 2 on a usage error.
"""
import os
import sys


def printable(b):
    return 0x20 <= b <= 0x7E


def is_whole(data, arg):
    """True if arg (bytes) occurs in data as a whole string."""
    n = len(arg)
    i = data.find(arg)
    while i != -1:
        before_ok = i == 0 or not printable(data[i - 1])
        after_ok = i + n < len(data) and data[i + n] == 0
        if before_ok and after_ok:
            return True
        i = data.find(arg, i + 1)
    return False


def scan(paths, args):
    """Returns the arguments found, in order, over all the files that exist."""
    found = []
    blobs = []
    for p in paths:
        if os.path.isfile(p):
            with open(p, "rb") as f:
                blobs.append(f.read())
    for a in args:
        if any(is_whole(d, a.encode()) for d in blobs):
            found.append(a)
    return found


def main(argv):
    if "--" not in argv:
        print("usage: release_doors.py <binary>... -- <arg>...", file=sys.stderr)
        return 2
    cut = argv.index("--")
    paths, args = argv[:cut], argv[cut + 1:]
    if not paths or not args:
        print("usage: release_doors.py <binary>... -- <arg>...", file=sys.stderr)
        return 2
    app = os.path.basename(paths[0])
    found = scan(paths, args)
    for a in found:
        print(f"release build of {app} reads launch argument {a}")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
