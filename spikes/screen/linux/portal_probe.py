#!/usr/bin/env python3
"""ScreenCast through the session's xdg-desktop-portal: CreateSession, SelectSources, Start,
OpenPipeWireRemote, then 30 frames from the node with gst-launch. Prints rows. With the wlr
portal's chooser_type=none nothing is shown or asked; the probe answers nothing."""
import os, glob, re, subprocess, sys, time
import gi
gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib

runner = os.environ.get('SCREEN_RUNNER', 'linux')
def row(name, value):
    if isinstance(value, bool):
        value = str(value).lower()
    print(f'[screen] {runner} {name}={value}', flush=True)
def fail(name, why): row(name, f"false (can't run: {why})")

if os.environ.get('RUNNER_ENVIRONMENT') != 'github-hosted':
    print('refusing: runs only on a github-hosted runner', file=sys.stderr)
    sys.exit(2)

DEST = 'org.freedesktop.portal.Desktop'
PATH = '/org/freedesktop/portal/desktop'
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)

def wait_name():
    for _ in range(300):
        try:
            r = bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameHasOwner',
                              GLib.Variant('(s)', (DEST,)), GLib.VariantType('(b)'), Gio.DBusCallFlags.NONE, 2000, None)
            if r.unpack()[0]:
                return True
        except GLib.Error:
            pass
        time.sleep(0.1)
    return False

def get_prop(iface, name):
    r = bus.call_sync(DEST, PATH, 'org.freedesktop.DBus.Properties', 'Get', GLib.Variant('(ss)', (iface, name)),
                      GLib.VariantType('(v)'), Gio.DBusCallFlags.NONE, 5000, None)
    return r.unpack()[0]

if not wait_name():
    fail('portal_screencast', 'portal frontend did not appear on the session bus')
    sys.exit(0)

try:
    version = get_prop('org.freedesktop.portal.ScreenCast', 'version')
    row('portal_version', version)
except GLib.Error as e:
    fail('portal_screencast', f'no ScreenCast interface: {e.message[:80]}')
    sys.exit(0)
cursor_modes = 0
try:
    cursor_modes = get_prop('org.freedesktop.portal.ScreenCast', 'AvailableCursorModes')
    row('portal_cursor_modes', cursor_modes)
    row('portal_source_types', get_prop('org.freedesktop.portal.ScreenCast', 'AvailableSourceTypes'))
except GLib.Error:
    pass
try:
    get_prop('org.freedesktop.portal.RemoteDesktop', 'version')
    row('remote_desktop_portal_present', True)
except GLib.Error:
    row('remote_desktop_portal_present', False)

counter = [0]
sender = bus.get_unique_name()[1:].replace('.', '_')

def request(iface, method, build, timeout=30):
    """Call a portal method that answers through a Request object; return (code, results)."""
    counter[0] += 1
    token = f'probe{counter[0]}'
    path = f'/org/freedesktop/portal/desktop/request/{sender}/{token}'
    loop = GLib.MainLoop()
    got = {}
    def on_resp(_c, _s, _p, _i, _sig, params, _d):
        got['v'] = params.unpack()
        loop.quit()
    sid = bus.signal_subscribe(DEST, 'org.freedesktop.portal.Request', 'Response', path, None,
                               Gio.DBusSignalFlags.NONE, on_resp, None)
    params = build(token)
    bus.call_sync(DEST, PATH, iface, method, params, None, Gio.DBusCallFlags.NONE, 10000, None)
    if 'v' not in got:
        GLib.timeout_add_seconds(timeout, lambda: (loop.quit(), False)[1])
        loop.run()
    bus.signal_unsubscribe(sid)
    return got.get('v', (None, {}))

SC = 'org.freedesktop.portal.ScreenCast'
metadata = bool(cursor_modes & 4)

def open_cast(n):
    """One CreateSession / SelectSources / Start. Returns (node, session, sprops) or a reason string."""
    code, res = request(SC, 'CreateSession', lambda t: GLib.Variant('(a{sv})', ({
        'handle_token': GLib.Variant('s', t), 'session_handle_token': GLib.Variant('s', f'probesession{n}')},)))
    if code != 0:
        return f'CreateSession response {code}'
    session = res['session_handle']
    def select(t):
        opts = {'handle_token': GLib.Variant('s', t), 'types': GLib.Variant('u', 1)}
        if metadata:
            opts['cursor_mode'] = GLib.Variant('u', 4)
        return GLib.Variant('(oa{sv})', (session, opts))
    code, res = request(SC, 'SelectSources', select)
    if code != 0:
        return f'SelectSources response {code}'
    code, res = request(SC, 'Start', lambda t: GLib.Variant('(osa{sv})', (session, '', {'handle_token': GLib.Variant('s', t)})))
    if code != 0:
        return f'Start response {code} (0 ok, 1 declined, 2 ended)'
    streams = res.get('streams', [])
    if not streams:
        return 'Start gave no streams'
    return (streams[0][0], session, streams[0][1])

result = None
try:
    for n in range(1, 5):
        result = open_cast(n)
        row('portal_attempt_%d' % n, 'ok' if isinstance(result, tuple) else 'failed')
        if isinstance(result, tuple):
            break
        time.sleep(2)
    if not isinstance(result, tuple):
        fail('portal_screencast', result)
        sys.exit(0)
    node, session, sprops = result
    row('portal_node', node)
    if 'size' in sprops:
        row('portal_stream_size', 'x'.join(str(n) for n in sprops['size']))
    row('portal_screencast', True)
    row('portal_cursor_metadata_offered', metadata)
    r, fdl = bus.call_with_unix_fd_list_sync(DEST, PATH, SC, 'OpenPipeWireRemote',
                                             GLib.Variant('(oa{sv})', (session, {})), GLib.VariantType('(h)'),
                                             Gio.DBusCallFlags.NONE, 10000, None, None)
    fd = fdl.get(r.unpack()[0])
except GLib.Error as e:
    fail('portal_screencast', f'portal call failed: {e.message[:100]}')
    sys.exit(0)

frames_dir = os.path.join(os.environ['SCREEN_BASE'], 'frames')
for f in glob.glob(frames_dir + '/*'):
    os.remove(f)
cmd = ['gst-launch-1.0', '-v', 'pipewiresrc', f'fd={fd}', f'path={node}', 'num-buffers=30', 'do-timestamp=true',
       '!', 'videoconvert', '!', 'video/x-raw,format=BGRx', '!', 'multifilesink', f'location={frames_dir}/f%03d.raw']
p = subprocess.Popen(cmd, pass_fds=[fd], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
try:
    out, _ = p.communicate(timeout=45)
except subprocess.TimeoutExpired:
    p.kill()
    out, _ = p.communicate()
n = len(glob.glob(frames_dir + '/f*.raw'))
row('pipewire_frames', n)
sizes = re.findall(r'width=\(int\)(\d+), height=\(int\)(\d+)', out or '')
if sizes:
    row('pipewire_frame_size', f'{sizes[-1][0]}x{sizes[-1][1]}')
else:
    row('pipewire_frame_size', "false (can't run: no caps seen)")
if n == 0:
    for line in (out or '').splitlines()[-6:]:
        print('gst: ' + line[:160])
