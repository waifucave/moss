"""A single look at the counter after a failed click. Never press or change anything."""
import subprocess
import sys
import time
import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi

pid = int(sys.argv[1])
found = subprocess.run(["xdotool", "search", "--onlyvisible", "--pid", str(pid)],
                       capture_output=True, text=True, timeout=2)
ids = [int(x) for x in found.stdout.split() if x.isdecimal()]
print(time.time_ns() // 1_000_000, "pid", pid, "visible X11 ids", ids[:8],
      "search status", found.returncode, flush=True)

desktop = Atspi.get_desktop(0)
for i in range(desktop.get_child_count()):
    app = desktop.get_child_at_index(i)
    if not app or app.get_process_id() != pid:
        continue
    print("AT-SPI frames", app.get_child_count(), flush=True)
    for j in range(min(8, app.get_child_count())):
        frame = app.get_child_at_index(j)
        if not frame:
            print("missing frame", j, flush=True)
            continue
        states = frame.get_state_set()
        rect = frame.get_extents(Atspi.CoordType.SCREEN)
        print("frame", getattr(frame, "path", None), "size", rect.width, rect.height,
              "title matches", frame.get_name() == "Click counter",
              "showing", states.contains(Atspi.StateType.SHOWING),
              "active", states.contains(Atspi.StateType.ACTIVE),
              "iconified", states.contains(Atspi.StateType.ICONIFIED), flush=True)
    break
else:
    print("counter absent from AT-SPI")
