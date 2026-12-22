//! A stand-in xdg-desktop-portal for CI only: `org.freedesktop.portal.ScreenCast` and `RemoteDesktop` (and, when asked, the host
//! Registry) on a PRIVATE session bus (dbus-run-session), with answers scripted by `STANDIN_SCRIPT`. It exists to test the helper's own
//! portal client: the call sequence, what it asks for and the restore token it passes back. It answers nothing on a real desktop, shows
//! no dialog, and writes no permission store. Every row that uses it says "against a stand-in portal".
//!
//! Environment: `STANDIN_SCRIPT` (comma separated: `decline`, `fail`, `slow`, `close`, `nord`, `registry`, `notoken`, `embedded`),
//! `STANDIN_LOG` (a file each call is appended to), `STANDIN_NODE` (the PipeWire node id handed over), `STANDIN_PW_SOCKET` (the private
//! PipeWire socket OpenPipeWireRemote connects to).

use std::collections::HashMap;
use std::io::Write;
use std::os::fd::OwnedFd;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use zbus::interface;
use zvariant::{OwnedObjectPath, OwnedValue, SerializeDict, Type, Value};

const DEST: &str = "org.freedesktop.portal.Desktop";
const PATH: &str = "/org/freedesktop/portal/desktop";

#[derive(SerializeDict, Type, Default)]
#[zvariant(signature = "dict")]
struct CreateOut {
    session_handle: Option<String>,
}

#[derive(SerializeDict, Type, Default, Clone)]
#[zvariant(signature = "dict")]
struct StreamOut {
    position: Option<(i32, i32)>,
    size: Option<(i32, i32)>,
    source_type: Option<u32>,
}

#[derive(SerializeDict, Type, Default)]
#[zvariant(signature = "dict")]
struct StartOut {
    streams: Option<Vec<(u32, StreamOut)>>,
    devices: Option<u32>,
    restore_token: Option<String>,
}

struct State {
    script: Vec<String>,
    log: Mutex<Option<std::fs::File>>,
    conn: OnceLock<zbus::blocking::Connection>,
    tokens: AtomicU32,
    node: u32,
    pw_socket: String,
}

impl State {
    fn has(&self, flag: &str) -> bool {
        self.script.iter().any(|s| s == flag)
    }

    fn log(&self, line: String) {
        if let Some(f) = self.log.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            let _ = writeln!(f, "{line}");
            let _ = f.flush();
        }
        println!("standin: {line}");
    }

    /// Answers a request on its path after `delay` (the reply with the handle goes first).
    fn respond<B: serde::Serialize + zvariant::Type + Send + 'static>(self: &Arc<Self>, path: String, delay: Duration, code: u32, body: B) {
        let me = self.clone();
        std::thread::spawn(move || {
            std::thread::sleep(delay);
            if let Some(c) = me.conn.get() {
                let _ = c.emit_signal(None::<&str>, path.as_str(), "org.freedesktop.portal.Request", "Response", &(code, body));
            }
        });
    }

    fn closed_later(self: &Arc<Self>, session: String) {
        let me = self.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(3));
            me.log(format!("signal Session.Closed {}", short(&session)));
            if let Some(c) = me.conn.get() {
                let empty: HashMap<String, OwnedValue> = HashMap::new();
                let _ = c.emit_signal(None::<&str>, session.as_str(), "org.freedesktop.portal.Session", "Closed", &(empty,));
            }
        });
    }
}

fn s_of(o: &HashMap<String, OwnedValue>, k: &str) -> Option<String> {
    match o.get(k).map(|v| &**v) {
        Some(Value::Str(s)) => Some(s.to_string()),
        _ => None,
    }
}

fn u_of(o: &HashMap<String, OwnedValue>, k: &str) -> Option<u32> {
    match o.get(k).map(|v| &**v) {
        Some(Value::U32(n)) => Some(*n),
        _ => None,
    }
}

fn b_of(o: &HashMap<String, OwnedValue>, k: &str) -> Option<bool> {
    match o.get(k).map(|v| &**v) {
        Some(Value::Bool(b)) => Some(*b),
        _ => None,
    }
}

fn show<T: std::fmt::Display>(v: Option<T>) -> String {
    v.map_or_else(|| "-".to_string(), |x| x.to_string())
}

fn short(path: &str) -> String {
    path.rsplit('/').next().unwrap_or("").to_string()
}

fn sender_part(hdr: &zbus::message::Header<'_>) -> String {
    hdr.sender().map(|s| s.to_string()).unwrap_or_default().trim_start_matches(':').replace('.', "_")
}

fn request_path(hdr: &zbus::message::Header<'_>, o: &HashMap<String, OwnedValue>) -> String {
    format!("{PATH}/request/{}/{}", sender_part(hdr), s_of(o, "handle_token").unwrap_or_else(|| "none".into()))
}

fn handle(path: &str) -> OwnedObjectPath {
    OwnedObjectPath::try_from(path.to_string()).unwrap_or_else(|_| OwnedObjectPath::try_from("/x").expect("a path"))
}

/// The portal Session object at a session's path (Close).
struct SessionObj(Arc<State>);

#[interface(name = "org.freedesktop.portal.Session")]
impl SessionObj {
    fn close(&self) {
        self.0.log("call Session.Close".to_string());
    }
}

fn create(st: &Arc<State>, iface: &str, options: HashMap<String, OwnedValue>, hdr: &zbus::message::Header<'_>) -> OwnedObjectPath {
    let req = request_path(hdr, &options);
    let session = format!("{PATH}/session/{}/{}", sender_part(hdr), s_of(&options, "session_handle_token").unwrap_or_else(|| "none".into()));
    st.log(format!("call {iface}.CreateSession session_handle_token={}", show(s_of(&options, "session_handle_token"))));
    // The Session object is added from a thread of its own, after this call's reply.
    let (me, at) = (st.clone(), session.clone());
    std::thread::spawn(move || {
        if let Some(c) = me.conn.get() {
            let _ = c.object_server().at(at.as_str(), SessionObj(me.clone()));
        }
    });
    st.respond(req.clone(), Duration::from_millis(50), 0, CreateOut { session_handle: Some(session) });
    handle(&req)
}

fn start(st: &Arc<State>, iface: &str, session: &OwnedObjectPath, options: HashMap<String, OwnedValue>, hdr: &zbus::message::Header<'_>, remote: bool) -> OwnedObjectPath {
    let req = request_path(hdr, &options);
    st.log(format!("call {iface}.Start session={}", short(session.as_str())));
    let delay = if st.has("slow") { Duration::from_secs(3) } else { Duration::from_millis(50) };
    if st.has("decline") {
        st.respond(req.clone(), delay, 1, StartOut::default());
    } else if st.has("fail") {
        st.respond(req.clone(), delay, 2, StartOut::default());
    } else {
        let n = st.tokens.fetch_add(1, Ordering::SeqCst) + 1;
        let out = StartOut {
            streams: Some(vec![(st.node, StreamOut { position: Some((0, 0)), size: Some((320, 240)), source_type: Some(1) })]),
            devices: remote.then_some(3),
            restore_token: (!st.has("notoken")).then(|| format!("standin-token-{n}")),
        };
        st.respond(req.clone(), delay, 0, out);
        if st.has("close") {
            st.closed_later(session.as_str().to_string());
        }
    }
    handle(&req)
}

fn remote_fd(st: &State) -> zbus::fdo::Result<zvariant::OwnedFd> {
    let fd: OwnedFd = match std::os::unix::net::UnixStream::connect(&st.pw_socket) {
        Ok(s) => OwnedFd::from(s),
        Err(_) => OwnedFd::from(std::fs::File::open("/dev/null").map_err(|e| zbus::fdo::Error::Failed(e.to_string()))?),
    };
    Ok(zvariant::OwnedFd::from(fd))
}

struct Cast(Arc<State>);

#[interface(name = "org.freedesktop.portal.ScreenCast")]
impl Cast {
    fn create_session(&self, options: HashMap<String, OwnedValue>, #[zbus(header)] hdr: zbus::message::Header<'_>) -> OwnedObjectPath {
        create(&self.0, "ScreenCast", options, &hdr)
    }

    fn select_sources(&self, session: OwnedObjectPath, options: HashMap<String, OwnedValue>, #[zbus(header)] hdr: zbus::message::Header<'_>) -> OwnedObjectPath {
        let req = request_path(&hdr, &options);
        self.0.log(format!(
            "call ScreenCast.SelectSources session={} types={} multiple={} cursor_mode={} persist_mode={} restore_token={}",
            short(session.as_str()),
            show(u_of(&options, "types")),
            show(b_of(&options, "multiple")),
            show(u_of(&options, "cursor_mode")),
            show(u_of(&options, "persist_mode")),
            show(s_of(&options, "restore_token"))
        ));
        self.0.respond(req.clone(), Duration::from_millis(50), 0, HashMap::<String, OwnedValue>::new());
        handle(&req)
    }

    fn start(&self, session: OwnedObjectPath, _parent_window: String, options: HashMap<String, OwnedValue>, #[zbus(header)] hdr: zbus::message::Header<'_>) -> OwnedObjectPath {
        start(&self.0, "ScreenCast", &session, options, &hdr, false)
    }

    fn open_pipe_wire_remote(&self, session: OwnedObjectPath, _options: HashMap<String, OwnedValue>) -> zbus::fdo::Result<zvariant::OwnedFd> {
        self.0.log(format!("call ScreenCast.OpenPipeWireRemote session={} node={}", short(session.as_str()), self.0.node));
        remote_fd(&self.0)
    }

    #[zbus(property, name = "version")]
    fn version(&self) -> u32 {
        5
    }

    #[zbus(property)]
    fn available_source_types(&self) -> u32 {
        1
    }

    #[zbus(property)]
    fn available_cursor_modes(&self) -> u32 {
        if self.0.has("embedded") {
            3
        } else {
            7
        }
    }
}

struct Remote(Arc<State>);

#[interface(name = "org.freedesktop.portal.RemoteDesktop")]
impl Remote {
    fn create_session(&self, options: HashMap<String, OwnedValue>, #[zbus(header)] hdr: zbus::message::Header<'_>) -> OwnedObjectPath {
        create(&self.0, "RemoteDesktop", options, &hdr)
    }

    fn select_devices(&self, session: OwnedObjectPath, options: HashMap<String, OwnedValue>, #[zbus(header)] hdr: zbus::message::Header<'_>) -> OwnedObjectPath {
        let req = request_path(&hdr, &options);
        self.0.log(format!(
            "call RemoteDesktop.SelectDevices session={} types={} persist_mode={} restore_token={}",
            short(session.as_str()),
            show(u_of(&options, "types")),
            show(u_of(&options, "persist_mode")),
            show(s_of(&options, "restore_token"))
        ));
        self.0.respond(req.clone(), Duration::from_millis(50), 0, HashMap::<String, OwnedValue>::new());
        handle(&req)
    }

    fn start(&self, session: OwnedObjectPath, _parent_window: String, options: HashMap<String, OwnedValue>, #[zbus(header)] hdr: zbus::message::Header<'_>) -> OwnedObjectPath {
        start(&self.0, "RemoteDesktop", &session, options, &hdr, true)
    }

    fn notify_pointer_motion_absolute(&self, _session: OwnedObjectPath, _options: HashMap<String, OwnedValue>, stream: u32, x: f64, y: f64) {
        self.0.log(format!("notify motion stream={stream} x={x} y={y}"));
    }

    fn notify_pointer_motion(&self, _session: OwnedObjectPath, _options: HashMap<String, OwnedValue>, dx: f64, dy: f64) {
        self.0.log(format!("notify relative_motion dx={dx} dy={dy}"));
    }

    fn notify_pointer_button(&self, _session: OwnedObjectPath, _options: HashMap<String, OwnedValue>, button: i32, state: u32) {
        self.0.log(format!("notify button code={button} state={state}"));
    }

    fn notify_pointer_axis(&self, _session: OwnedObjectPath, _options: HashMap<String, OwnedValue>, dx: f64, dy: f64) {
        self.0.log(format!("notify axis dx={dx} dy={dy}"));
    }

    fn notify_pointer_axis_discrete(&self, _session: OwnedObjectPath, _options: HashMap<String, OwnedValue>, axis: u32, steps: i32) {
        self.0.log(format!("notify axis_discrete axis={axis} steps={steps}"));
    }

    fn notify_keyboard_keycode(&self, _session: OwnedObjectPath, _options: HashMap<String, OwnedValue>, keycode: i32, state: u32) {
        self.0.log(format!("notify keycode code={keycode} state={state}"));
    }

    fn notify_keyboard_keysym(&self, _session: OwnedObjectPath, _options: HashMap<String, OwnedValue>, keysym: i32, state: u32) {
        self.0.log(format!("notify keysym sym={keysym} state={state}"));
    }

    #[zbus(property, name = "version")]
    fn version(&self) -> u32 {
        2
    }

    #[zbus(property)]
    fn available_device_types(&self) -> u32 {
        3
    }
}

struct Registry(Arc<State>);

#[interface(name = "org.freedesktop.host.portal.Registry")]
impl Registry {
    fn register(&self, app_id: String, _options: HashMap<String, OwnedValue>) {
        self.0.log(format!("call Registry.Register app_id={app_id}"));
    }

    #[zbus(property, name = "version")]
    fn version(&self) -> u32 {
        1
    }
}

fn main() {
    if std::env::var("GITHUB_ACTIONS").as_deref() != Ok("true") {
        eprintln!("refusing: the stand-in portal runs only on a CI runner");
        std::process::exit(2);
    }
    let script: Vec<String> = std::env::var("STANDIN_SCRIPT").unwrap_or_default().split(',').filter(|s| !s.is_empty()).map(str::to_string).collect();
    let log = std::env::var("STANDIN_LOG").ok().and_then(|p| std::fs::OpenOptions::new().create(true).append(true).open(p).ok());
    let st = Arc::new(State {
        script,
        log: Mutex::new(log),
        conn: OnceLock::new(),
        tokens: AtomicU32::new(0),
        node: std::env::var("STANDIN_NODE").ok().and_then(|n| n.parse().ok()).unwrap_or(0),
        pw_socket: std::env::var("STANDIN_PW_SOCKET").unwrap_or_default(),
    });
    let build = || -> zbus::Result<zbus::blocking::Connection> {
        let mut b = zbus::blocking::connection::Builder::session()?.name(DEST)?.serve_at(PATH, Cast(st.clone()))?;
        if !st.has("nord") {
            b = b.serve_at(PATH, Remote(st.clone()))?;
        }
        if st.has("registry") {
            b = b.serve_at(PATH, Registry(st.clone()))?;
        }
        b.build()
    };
    let conn = match build() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("standin: the session bus refused: {e}");
            std::process::exit(1);
        }
    };
    let _ = st.conn.set(conn);
    println!("standin: ready script={}", st.script.join(","));
    loop {
        std::thread::sleep(Duration::from_secs(3600));
    }
}
