#!/usr/bin/env python3
"""Helpers for run.sh: bounded command runs, stream frame counting, accessibility-tree lookup, PNG size."""
import json, os, re, select, signal, struct, subprocess, sys, time


def cmd_run(secs, argv):
    p = subprocess.Popen(argv, stdin=subprocess.DEVNULL, start_new_session=True)
    try:
        return p.wait(timeout=secs)
    except subprocess.TimeoutExpired:
        os.killpg(p.pid, signal.SIGKILL)
        p.wait()
        print("timeout after %ss: %s" % (secs, argv[0]), file=sys.stderr)
        return 124


def jpeg_size(b, i):
    # b[i:] starts at an SOI; walk segments to the first SOFn
    j = i + 2
    while j + 9 < len(b):
        if b[j] != 0xFF:
            return None
        m = b[j + 1]
        if m in (0xC0, 0xC1, 0xC2):
            h, w = struct.unpack(">HH", b[j + 5:j + 9])
            return w, h
        if m == 0xD8 or 0xD0 <= m <= 0xD7 or m == 0x01:
            j += 2
            continue
        j += 2 + struct.unpack(">H", b[j + 2:j + 4])[0]
    return None


def cmd_stream(fmt, secs, errlog, argv):
    """fmt: mjpeg | h264 (Annex B) | avcc (baguette chunks). Prints one key=value line."""
    t0 = time.monotonic()
    with open(errlog, "wb") as ef:
        p = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=ef, start_new_session=True)
    fd = p.stdout.fileno()
    buf = b""
    total = 0
    frames = 0
    first = None
    size = None
    pos = 0      # avcc: parse position
    deadline = t0 + secs
    # the clock for the window starts at the command start, as first_frame_ms does
    while True:
        left = deadline - time.monotonic()
        if left <= 0:
            break
        r, _, _ = select.select([fd], [], [], min(left, 0.25))
        if not r:
            if p.poll() is not None:
                break
            continue
        chunk = os.read(fd, 1 << 20)
        if not chunk:
            break
        total += len(chunk)
        buf += chunk
        if fmt == "mjpeg":
            scanned = 0
            while True:
                i = buf.find(b"\xff\xd8\xff", scanned)
                if i < 0:
                    break
                frames += 1
                if first is None:
                    first = time.monotonic() - t0
                if size is None:
                    size = jpeg_size(buf, i)
                scanned = i + 3
            if size is not None or len(buf) > (8 << 20):
                buf = buf[-2:]
        elif fmt == "h264":
            for m in re.finditer(rb"\x00\x00\x01([\x00-\xff])", buf):
                if m.group(1)[0] & 0x1F in (1, 5):
                    frames += 1
                    if first is None:
                        first = time.monotonic() - t0
            buf = buf[-3:]
        elif fmt == "avcc":
            while len(buf) - pos >= 5:
                n = struct.unpack(">I", buf[pos:pos + 4])[0]
                if len(buf) - pos - 4 < n:
                    break
                tag = buf[pos + 4]
                if tag in (2, 3):
                    frames += 1
                    if first is None:
                        first = time.monotonic() - t0
                elif tag == 4 and size is None:
                    size = jpeg_size(buf, pos + 5)
                pos += 4 + n
            buf = buf[pos:]; pos = 0
    try:
        os.killpg(p.pid, signal.SIGINT)
        p.wait(timeout=4)
    except Exception:
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except Exception:
            pass
    elapsed = time.monotonic() - t0
    print("frames_10s=%d avg_fps=%.1f first_frame_ms=%s frame_wxh=%s bytes_10s=%d exit=%s" % (
        frames, frames / max(elapsed, 0.001), "none" if first is None else int(first * 1000),
        "%dx%d" % size if size else "n/a", total, p.returncode))
    return 0


def frame_of(d):
    f = d.get("frame")
    if f is None:
        f = d.get("rect") or d.get("bounds")
    if isinstance(f, dict):
        try:
            x = f.get("x", f.get("X")); y = f.get("y", f.get("Y"))
            w = f.get("width", f.get("w", f.get("Width"))); h = f.get("height", f.get("h", f.get("Height")))
            return float(x), float(y), float(w), float(h)
        except (TypeError, ValueError):
            return None
    if isinstance(f, list) and len(f) == 4:
        return tuple(float(v) for v in f)
    if isinstance(f, str):
        nums = re.findall(r"-?\d+(?:\.\d+)?", f)
        if len(nums) == 4:
            return tuple(float(v) for v in nums)
    return None


def cmd_find(path, label):
    data = json.load(open(path))
    want = label.lower()
    best = None
    def walk(o):
        nonlocal best
        if isinstance(o, dict):
            fr = frame_of(o)
            if fr and fr[2] > 0 and fr[3] > 0:
                for k in ("AXLabel", "label", "title", "name", "AXIdentifier", "identifier", "AXValue", "value", "text"):
                    v = o.get(k)
                    if isinstance(v, str):
                        s = v.strip().lower()
                        score = 2 if s == want else (1 if want in s else 0)
                        if score and (best is None or score > best[0]):
                            best = (score, fr)
            for v in o.values():
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)
    walk(data)
    if not best:
        return 1
    x, y, w, h = best[1]
    print("%.1f %.1f" % (x + w / 2, y + h / 2))
    return 0


def cmd_pngsize(path):
    b = open(path, "rb").read(32)
    w, h = struct.unpack(">II", b[16:24])
    print(w, h)
    return 0


if __name__ == "__main__":
    a = sys.argv[1:]
    c = a[0]
    if c == "run":
        sys.exit(cmd_run(float(a[1]), a[2:]))
    if c == "stream":
        sys.exit(cmd_stream(a[1], float(a[2]), a[3], a[4:]))
    if c == "find":
        sys.exit(cmd_find(a[1], a[2]))
    if c == "pngsize":
        sys.exit(cmd_pngsize(a[1]))
    sys.exit(2)
