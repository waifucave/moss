# Temporary: drives the fake apps in the emulator and pictures the plus's menu with the real keyboard up.
import subprocess, re, sys, time, os
import xml.etree.ElementTree as ET
out = sys.argv[1]; os.makedirs(out, exist_ok=True)
def sh(*a, binary=False):
    r = subprocess.run(["adb", *a], capture_output=True, timeout=120); return r.stdout if binary else r.stdout.decode(errors="replace")
def tree():
    for _ in range(6):
        sh("shell", "uiautomator", "dump", "/sdcard/u.xml"); x = sh("shell", "cat", "/sdcard/u.xml")
        try: return ET.fromstring(x[x.index("<?xml"):])
        except Exception: time.sleep(1)
def find(f):
    for _ in range(12):
        t = tree()
        if t is not None:
            for n in t.iter("node"):
                if f(n):
                    a = list(map(int, re.findall(r"\d+", n.get("bounds")))); return n, ((a[0]+a[2])//2, (a[1]+a[3])//2)
        time.sleep(1)
    return None, None
edit = lambda n: n.get("class") == "android.widget.EditText"
plus = lambda n: n.get("content-desc") == "Add to message"
def tap(x, y): sh("shell", "input", "tap", str(int(x)), str(int(y))); time.sleep(1.5)
def shot(n): open(f"{out}/{n}.png", "wb").write(sh("exec-out", "screencap", "-p", binary=True))
def ime():
    w = sh("shell", "dumpsys", "window", "windows"); d = sh("shell", "dumpsys", "input_method")
    s = sh("shell", "dumpsys", "window")
    m = re.search(r"type=ime[^\n]*?frame=\[(\d+),(\d+)\]\[(\d+),(\d+)\][^\n]*visible=true", s)
    order = [l.strip() for l in w.splitlines() if re.search(r"Window #\d+", l)]
    return "mInputShown=true" in d, (int(m[2]) if m else None), [re.sub(r".*Window\{\w+ u0 ", "", l).rstrip("}:") for l in order[:14]]
size = list(map(int, re.findall(r"(\d+)x(\d+)", sh("shell", "wm", "size"))[-1])); dp = int(re.findall(r"\d+", sh("shell", "wm", "density"))[-1]) / 160
print("AN screen", size, "density", dp, "api", sh("shell", "getprop", "ro.build.version.sdk").strip())
sh("shell", "settings", "put", "secure", "show_ime_with_hard_keyboard", "1")
def run(name, pkg, args, dark, film=False):
    sh("shell", "cmd", "uimode", "night", "yes" if dark else "no"); sh("shell", "am", "force-stop", pkg)
    sh("shell", "am", "start", "-W", "-n", f"{pkg}/{pkg}.MainActivity", *args); time.sleep(6)
    n, at = find(edit); print("AN", name, "field", at); tap(*at); time.sleep(2)
    sh("shell", "input", "text", "Draft"); time.sleep(1)
    up, top, _ = ime(); n, p = find(plus); print("AN", name, "keyboard", up, top, "plus", p)
    rec = subprocess.Popen(["adb", "shell", "screenrecord", "--time-limit", "14", f"/sdcard/{name}.mp4"]) if film else None
    if rec: time.sleep(2)
    tap(*p); shot(name + "-open"); up2, top2, order = ime(); print("AN", name, "open: keyboard", up2, top2, "windows top first", order)
    if name.startswith("before"): return
    tap(size[0] - 24*dp, top + 70*dp); shot(name + "-beside"); n, _ = find(edit); print("AN", name, "after a tap beside over the keys: text", repr(n.get("text")), "keyboard", ime()[0])
    sh("shell", "input", "text", "X"); time.sleep(1); n, _ = find(edit); print("AN", name, "typed on:", repr(n.get("text")))
    n, p = find(plus); tap(*p); tap(120*dp, top + 40*dp); shot(name + "-row"); print("AN", name, "after the row over the keys: windows", ime()[2][:5], "keyboard", ime()[0])
    if rec: rec.wait(); sh("pull", f"/sdcard/{name}.mp4", f"{out}/{name}.mp4")
M, C = "com.waifucave.moss.android", "com.waifucave.moss.code.android"
ma = ["--es", "screen", "conversation", "--es", "scenario", "quiet"]; ca = ["--es", "screen", "session", "--es", "open", "c2", "--es", "scenario", "composerControls"]
if sys.argv[2] == "before": run("before-code", C, ca, False); run("before-moss", M, ma, False)
else:
    for d in (False, True):
        s = "dark" if d else "light"
        for a, k, x in (("moss", M, ma), ("code", C, ca)):
            try: run(f"android-{a}-{s}", k, x, d, film=not d)
            except Exception as e: print("AN FAILED", a, s, repr(e)); shot(f"android-{a}-{s}-failed")
