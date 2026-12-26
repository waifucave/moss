"""A made-up window for stop-click-step.ts: a button that counts its clicks and a text field. Both are written to argv[1] at each change."""
import json
import sys
import gi

gi.require_version("Gtk", "3.0")
from gi.repository import Gtk

clicks = 0
window = Gtk.Window(title="Click counter")
window.set_default_size(360, 160)
field = Gtk.Entry()
button = Gtk.Button(label="Count me")


def write(*_):
    with open(sys.argv[1], "w") as out:
        out.write(json.dumps({"clicks": clicks, "field": len(field.get_text())}))


def clicked(_):
    global clicks
    clicks += 1
    write()


button.connect("clicked", clicked)
field.connect("changed", write)
box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
box.pack_start(button, True, True, 0)
box.pack_start(field, False, False, 0)
window.add(box)
window.connect("destroy", Gtk.main_quit)
write()
window.show_all()
Gtk.main()
