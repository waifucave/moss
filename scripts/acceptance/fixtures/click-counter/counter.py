"""A made-up window for stop-click-step.ts: a button that counts its clicks. The count is written to argv[1] at each change."""
import json
import os
import sys
import time
import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, Gtk

try:
    gi.require_version("GdkX11", "3.0")
    from gi.repository import GdkX11
except (ImportError, ValueError):
    GdkX11 = None

clicks = 0
window = Gtk.Window(title="Click counter")
window.set_default_size(360, 160)
button = Gtk.Button(label="Count me")


def write():
    with open(sys.argv[1], "w") as out:
        out.write(json.dumps({"clicks": clicks}))


def clicked(_):
    global clicks
    clicks += 1
    write()


def note_window(widget, event, signal):
    # Separate from the click count: a window event must never interrupt a read of that file.
    surface = widget.get_window()
    if not surface:
        return
    with open(sys.argv[1] + ".window", "a") as out:
        print(time.time_ns() // 1_000_000, signal, "pid", os.getpid(),
              "xid", surface.get_xid() if GdkX11 and isinstance(surface, GdkX11.X11Window) else None,
              "size", *widget.get_size(), "mapped", widget.get_mapped(),
              "iconified", bool(surface.get_state() & Gdk.WindowState.ICONIFIED),
              "title matches", widget.get_title() == "Click counter", "clicks", clicks, file=out)


for signal in ("map-event", "unmap-event", "configure-event", "window-state-event", "notify::title"):
    window.connect(signal, note_window, signal)
button.connect("clicked", clicked)
window.add(button)
window.connect("destroy", Gtk.main_quit)
write()
window.show_all()
Gtk.main()
