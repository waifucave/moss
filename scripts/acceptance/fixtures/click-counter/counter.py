"""A made-up window for stop-click-step.ts: a button that counts its clicks. The count is written to argv[1] at each change."""
import json
import sys
import gi

gi.require_version("Gtk", "3.0")
from gi.repository import Gtk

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


button.connect("clicked", clicked)
window.add(button)
window.connect("destroy", Gtk.main_quit)
write()
window.show_all()
Gtk.main()
