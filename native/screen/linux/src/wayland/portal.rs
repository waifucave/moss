//! The xdg-desktop-portal client: one RemoteDesktop session with ScreenCast sources where the desktop has the RemoteDesktop portal
//! (GNOME, KDE), a ScreenCast-only session where it has not (wlroots desktops: watching only). D-Bus is spoken by zbus (pure Rust).
//!
//! The dialog the portal shows is the person's own, at that computer: this client never answers it, never fills it in and never writes
//! the permission store. It asks for a choice the desktop may keep (`persist_mode` 2) and passes back the restore token the engine kept,
//! so where the desktop keeps the choice the person clicks once, not at every watch.

use super::lines;
use std::collections::{HashMap, HashSet};
use std::os::fd::OwnedFd;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};
use zbus::blocking::Connection;
use zvariant::{ObjectPath, OwnedObjectPath, OwnedValue, Value};

pub const DEST: &str = "org.freedesktop.portal.Desktop";
pub const PATH: &str = "/org/freedesktop/portal/desktop";
pub const SCREENCAST: &str = "org.freedesktop.portal.ScreenCast";
pub const REMOTE: &str = "org.freedesktop.portal.RemoteDesktop";
pub const REQUEST: &str = "org.freedesktop.portal.Request";
pub const SESSION: &str = "org.freedesktop.portal.Session";
pub const REGISTRY: &str = "org.freedesktop.host.portal.Registry";
/// The app id the dialog names: the desktop entry `com.waifucave.moss.screen.desktop` says "MOSS Screen".
pub const APP_ID: &str = "com.waifucave.moss.screen";

/// ScreenCast source types and cursor modes, RemoteDesktop device types (the portal's documented bit values).
pub const SOURCE_MONITOR: u32 = 1;
pub const CURSOR_HIDDEN: u32 = 1;
pub const CURSOR_EMBEDDED: u32 = 2;
pub const CURSOR_METADATA: u32 = 4;
pub const DEVICE_KEYBOARD: u32 = 1;
pub const DEVICE_POINTER: u32 = 2;
/// Persist the choice until it is revoked (the desktop decides whether it keeps it).
pub const PERSIST_UNTIL_REVOKED: u32 = 2;

/// How long a request may wait for someone at the computer before the helper gives up.
pub const DIALOG_WAIT: Duration = Duration::from_secs(170);
/// A request answered within this long (a kept choice) never says it is waiting.
pub const QUIET_WAIT: Duration = Duration::from_millis(500);

/// A request's path as the portal makes it: the sender's unique name without its ':' and with '.' as '_', then the token.
pub fn request_path(unique_name: &str, token: &str) -> String {
    format!("{PATH}/request/{}/{token}", sender_part(unique_name))
}

/// A session's path, likewise.
pub fn session_path(unique_name: &str, token: &str) -> String {
    format!("{PATH}/session/{}/{token}", sender_part(unique_name))
}

fn sender_part(unique_name: &str) -> String {
    unique_name.trim_start_matches(':').replace('.', "_")
}

/// The cursor mode to ask for: metadata (the pointer stays out of the picture, as on the Mac) when offered, else embedded (with a plain
/// note), else none at all (hidden is never asked for: the person would see no pointer).
pub fn cursor_mode(available: u32) -> Option<u32> {
    if available & CURSOR_METADATA != 0 {
        Some(CURSOR_METADATA)
    } else if available & CURSOR_EMBEDDED != 0 {
        Some(CURSOR_EMBEDDED)
    } else {
        None
    }
}

/// Which portal call carries `persist_mode` and `restore_token`: SelectDevices in a RemoteDesktop session (the portal refuses them on
/// that session's SelectSources), SelectSources in a ScreenCast-only one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PersistOn {
    SelectDevices,
    SelectSources,
}

pub fn persist_on(remote: bool) -> PersistOn {
    if remote {
        PersistOn::SelectDevices
    } else {
        PersistOn::SelectSources
    }
}

/// How the dialog came to name this program: the portal's Registry call, a transient systemd scope named for the app id, or neither.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppIdRoute {
    Registry,
    Scope,
    None,
}

impl AppIdRoute {
    pub fn name(self) -> &'static str {
        match self {
            AppIdRoute::Registry => "registry",
            AppIdRoute::Scope => "scope",
            AppIdRoute::None => "none",
        }
    }
}

/// Why a portal session did not start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Fail {
    /// Response 1.
    Declined,
    /// Response 2, or any other failure: the plain reason.
    Failed(String),
    /// The engine stopped the watch while the dialog was up.
    Cancelled,
}

impl Fail {
    pub fn line(&self) -> String {
        match self {
            Fail::Declined => lines::DECLINED.to_string(),
            Fail::Failed(s) => s.clone(),
            Fail::Cancelled => "stopped".to_string(),
        }
    }
}

/// The portal's answer to a Start: its streams, the devices granted and the new restore token.
#[derive(Debug, Default, zvariant::DeserializeDict, zvariant::Type)]
#[zvariant(signature = "dict")]
pub struct StartResults {
    pub streams: Option<Vec<(u32, StreamProps)>>,
    pub devices: Option<u32>,
    pub restore_token: Option<String>,
}

#[derive(Debug, Default, Clone, zvariant::DeserializeDict, zvariant::Type)]
#[zvariant(signature = "dict")]
pub struct StreamProps {
    pub position: Option<(i32, i32)>,
    pub size: Option<(i32, i32)>,
    pub source_type: Option<u32>,
}

enum Signal {
    Response { path: String, msg: zbus::Message },
    Closed { path: String },
}

/// One connection to the session bus and what the portal says on it.
pub struct Portal {
    conn: Connection,
    unique: String,
    rx: Receiver<Signal>,
    closed: HashSet<String>,
    next: AtomicU32,
    /// Set when the portal is dropped: the two listener threads end at the next signal (the drop sends one of each).
    stop: Arc<AtomicBool>,
}

/// Where the drop's wake-up signals go: a path no portal request uses.
const WAKE_PATH: &str = "/org/freedesktop/portal/desktop/request/moss_screen/stopping";

impl Drop for Portal {
    /// Ends the listener threads (each drops its match rule and its hold on the connection), so the connection closes with the last
    /// clone: a permissions read leaves no thread or bus connection behind.
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let none: HashMap<String, OwnedValue> = HashMap::new();
        let _ = self.conn.emit_signal(None::<&str>, WAKE_PATH, REQUEST, "Response", &(2u32, &none));
        let _ = self.conn.emit_signal(None::<&str>, WAKE_PATH, SESSION, "Closed", &(&none,));
    }
}

/// What a started session gives the stream.
pub struct Opened {
    pub session: String,
    pub remote: bool,
    /// The devices the person allowed (keyboard 1, pointer 2), 0 for a ScreenCast-only session.
    pub devices: u32,
    pub node_id: u32,
    /// The stream's logical size, when the portal said it.
    pub size: Option<(u32, u32)>,
    pub restore_token: Option<String>,
    pub cursor_metadata: bool,
    pub fd: OwnedFd,
    pub route: AppIdRoute,
}

fn listen(conn: &Connection, rule: zbus::MatchRule<'static>, tx: mpsc::Sender<Signal>, closed: bool, stop: Arc<AtomicBool>) -> Result<(), String> {
    let it = zbus::blocking::MessageIterator::for_match_rule(rule, conn, Some(64)).map_err(|_| lines::BUS_REFUSED_MATCH.to_string())?;
    std::thread::Builder::new()
        .name("moss-screen-portal".into())
        .spawn(move || {
            for msg in it.flatten() {
                if stop.load(Ordering::SeqCst) {
                    return;
                }
                let path = msg.header().path().map(|p| p.to_string()).unwrap_or_default();
                let sig = if closed { Signal::Closed { path } } else { Signal::Response { path, msg } };
                if tx.send(sig).is_err() {
                    return;
                }
            }
        })
        .map_err(|_| lines::BUS_REFUSED_MATCH.to_string())?;
    Ok(())
}

type Options<'a> = HashMap<&'a str, Value<'a>>;

impl Portal {
    /// Connects to the session bus named by the desktop session's variables (`DBUS_SESSION_BUS_ADDRESS`).
    pub fn connect() -> Result<Portal, String> {
        let conn = Connection::session().map_err(|_| lines::NO_BUS.to_string())?;
        let unique = conn.unique_name().map(|n| n.to_string()).ok_or_else(|| lines::NO_BUS.to_string())?;
        let (tx, rx) = mpsc::channel();
        let stop = Arc::new(AtomicBool::new(false));
        let resp = zbus::MatchRule::builder()
            .msg_type(zbus::message::Type::Signal)
            .interface(REQUEST)
            .map_err(|_| lines::BUS_REFUSED_MATCH.to_string())?
            .member("Response")
            .map_err(|_| lines::BUS_REFUSED_MATCH.to_string())?
            .build();
        listen(&conn, resp, tx.clone(), false, stop.clone())?;
        let closed = zbus::MatchRule::builder()
            .msg_type(zbus::message::Type::Signal)
            .interface(SESSION)
            .map_err(|_| lines::BUS_REFUSED_MATCH.to_string())?
            .member("Closed")
            .map_err(|_| lines::BUS_REFUSED_MATCH.to_string())?
            .build();
        if let Err(e) = listen(&conn, closed, tx, true, stop.clone()) {
            // The first listener is woken and ends with the portal this would have been.
            drop(Portal { conn, unique, rx, closed: HashSet::new(), next: AtomicU32::new(1), stop });
            return Err(e);
        }
        Ok(Portal { conn, unique, rx, closed: HashSet::new(), next: AtomicU32::new(1), stop })
    }

    pub fn connection(&self) -> &Connection {
        &self.conn
    }

    fn token(&self) -> String {
        format!("moss{}_{}", std::process::id(), self.next.fetch_add(1, Ordering::SeqCst))
    }

    /// The `version` property of a portal interface; None when the desktop has no such portal.
    pub fn version(&self, iface: &str) -> Option<u32> {
        self.property(iface, "version")
    }

    pub fn property(&self, iface: &str, name: &str) -> Option<u32> {
        let reply = self.conn.call_method(Some(DEST), PATH, Some("org.freedesktop.DBus.Properties"), "Get", &(iface, name)).ok()?;
        let v: OwnedValue = reply.body().deserialize().ok()?;
        u32::try_from(v).ok()
    }

    /// Names this program to the portal before any other call on the connection: the Registry where the portal has it (a portal
    /// without one refuses the call), else a transient systemd scope `app-com.waifucave.moss.screen-<pid>.scope` this process moves
    /// itself into (the portal reads a host program's app id from it).
    pub fn identify(&self) -> AppIdRoute {
        let opts: Options = HashMap::new();
        if self.conn.call_method(Some(DEST), PATH, Some(REGISTRY), "Register", &(APP_ID, opts)).is_ok() {
            return AppIdRoute::Registry;
        }
        if in_app_scope(&std::fs::read_to_string("/proc/self/cgroup").unwrap_or_default()) {
            return AppIdRoute::Scope;
        }
        let unit = format!("app-{APP_ID}-{}.scope", std::process::id());
        let props: Vec<(&str, Value)> = vec![("PIDs", Value::from(vec![std::process::id()]))];
        let aux: Vec<(&str, Vec<(&str, Value)>)> = Vec::new();
        let asked = self.conn.call_method(
            Some("org.freedesktop.systemd1"),
            "/org/freedesktop/systemd1",
            Some("org.freedesktop.systemd1.Manager"),
            "StartTransientUnit",
            &(unit.as_str(), "fail", props, aux),
        );
        if asked.is_err() {
            return AppIdRoute::None;
        }
        let until = Instant::now() + Duration::from_secs(1);
        while Instant::now() < until {
            if in_app_scope(&std::fs::read_to_string("/proc/self/cgroup").unwrap_or_default()) {
                return AppIdRoute::Scope;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        AppIdRoute::None
    }

    /// Calls `method` on `iface` with a fresh `handle_token` in `opts` (the options are the body's last member, built by `body`) and
    /// waits for the request's Response. `waiting` is called once if the answer takes longer than `QUIET_WAIT`.
    fn request<B>(&mut self, iface: &str, method: &str, body: B, cancel: &AtomicBool, waiting: &mut dyn FnMut()) -> Result<zbus::Message, Fail>
    where
        B: FnOnce(Options<'static>) -> Box<dyn RequestBody>,
    {
        let token = self.token();
        let path = request_path(&self.unique, &token);
        let mut opts: Options<'static> = HashMap::new();
        opts.insert("handle_token", Value::from(token));
        let b = body(opts);
        b.call(&self.conn, iface, method).map_err(|e| Fail::Failed(lines::portal_refused(method, &e.to_string())))?;
        self.wait(&path, cancel, waiting)
    }

    fn wait(&mut self, path: &str, cancel: &AtomicBool, waiting: &mut dyn FnMut()) -> Result<zbus::Message, Fail> {
        let start = Instant::now();
        let mut said = false;
        loop {
            if cancel.load(Ordering::SeqCst) {
                return Err(Fail::Cancelled);
            }
            let waited = start.elapsed();
            if !said && waited >= QUIET_WAIT {
                said = true;
                waiting();
            }
            if waited >= DIALOG_WAIT {
                return Err(Fail::Failed(lines::TIMED_OUT.to_string()));
            }
            match self.rx.recv_timeout(Duration::from_millis(100)) {
                Ok(Signal::Response { path: p, msg }) if p == path => {
                    let code: u32 = msg.body().deserialize::<(u32, HashMap<String, OwnedValue>)>().map(|(c, _)| c).unwrap_or(2);
                    return match code {
                        0 => Ok(msg),
                        1 => Err(Fail::Declined),
                        _ => Err(Fail::Failed(lines::FAILED_TO_START.to_string())),
                    };
                }
                Ok(Signal::Response { .. }) => {}
                Ok(Signal::Closed { path: p }) => {
                    self.closed.insert(p);
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return Err(Fail::Failed(lines::NO_BUS.to_string())),
            }
        }
    }

    /// Whether the portal closed `session` (drains what has arrived).
    pub fn session_closed(&mut self, session: &str) -> bool {
        while let Ok(sig) = self.rx.try_recv() {
            if let Signal::Closed { path } = sig {
                self.closed.insert(path);
            }
        }
        self.closed.contains(session)
    }

    /// Opens a session and starts it (the desktop's dialog, unless it kept the choice), then hands over the PipeWire remote. `want_control`
    /// false (an `ask` for watching only is never made; kept for a ScreenCast-only desktop) skips RemoteDesktop.
    pub fn open(&mut self, restore_token: Option<&str>, cancel: &AtomicBool, waiting: &mut dyn FnMut()) -> Result<Opened, Fail> {
        // The app id first: the portal takes Register only as a connection's first call to it.
        let route = self.identify();
        if self.version(SCREENCAST).is_none() {
            return Err(Fail::Failed(lines::NO_PORTAL.to_string()));
        }
        let remote = self.version(REMOTE).is_some();
        let sc_cursor = cursor_mode(self.property(SCREENCAST, "AvailableCursorModes").unwrap_or(0));
        let st = self.token();
        let session = session_path(&self.unique, &st);
        let create_iface = if remote { REMOTE } else { SCREENCAST };
        let mut quiet = || {};
        self.request(create_iface, "CreateSession", move |mut o| {
            o.insert("session_handle_token", Value::from(st));
            Box::new(OptsOnly(o))
        }, cancel, &mut quiet)?;
        let token = restore_token.map(str::to_string);
        let run = (|| -> Result<Opened, Fail> {
            let sp = OwnedObjectPath::try_from(session.clone()).map_err(|_| Fail::Failed(lines::FAILED_TO_START.to_string()))?;
            if remote {
                let t = token.clone();
                let s2 = sp.clone();
                self.request(REMOTE, "SelectDevices", move |mut o| {
                    o.insert("types", Value::from(DEVICE_KEYBOARD | DEVICE_POINTER));
                    o.insert("persist_mode", Value::from(PERSIST_UNTIL_REVOKED));
                    if let Some(t) = t {
                        o.insert("restore_token", Value::from(t));
                    }
                    Box::new(SessionOpts(s2, o))
                }, cancel, &mut quiet)?;
            }
            let t = token.clone();
            let s2 = sp.clone();
            self.request(SCREENCAST, "SelectSources", move |mut o| {
                o.insert("types", Value::from(SOURCE_MONITOR));
                o.insert("multiple", Value::from(false));
                if let Some(m) = sc_cursor {
                    o.insert("cursor_mode", Value::from(m));
                }
                if persist_on(remote) == PersistOn::SelectSources {
                    o.insert("persist_mode", Value::from(PERSIST_UNTIL_REVOKED));
                    if let Some(t) = t {
                        o.insert("restore_token", Value::from(t));
                    }
                }
                Box::new(SessionOpts(s2, o))
            }, cancel, &mut quiet)?;
            let s2 = sp.clone();
            let start_iface = if remote { REMOTE } else { SCREENCAST };
            let msg = self.request(start_iface, "Start", move |o| Box::new(StartBody(s2, o)), cancel, waiting)?;
            let (_, results): (u32, StartResults) = msg.body().deserialize().map_err(|_| Fail::Failed(lines::NO_STREAM.to_string()))?;
            let (node_id, props) = results.streams.as_ref().and_then(|v| v.first().cloned()).ok_or_else(|| Fail::Failed(lines::NO_STREAM.to_string()))?;
            let size = props.size.and_then(|(w, h)| (w > 0 && h > 0).then_some((w as u32, h as u32)));
            let empty: Options = HashMap::new();
            let reply = self
                .conn
                .call_method(Some(DEST), PATH, Some(SCREENCAST), "OpenPipeWireRemote", &(&sp, empty))
                .map_err(|e| Fail::Failed(lines::portal_refused("OpenPipeWireRemote", &e.to_string())))?;
            let fd: zvariant::OwnedFd = reply.body().deserialize().map_err(|_| Fail::Failed(lines::NO_STREAM.to_string()))?;
            Ok(Opened {
                session: session.clone(),
                remote,
                devices: if remote { results.devices.unwrap_or(0) } else { 0 },
                node_id,
                size,
                restore_token: results.restore_token,
                cursor_metadata: sc_cursor == Some(CURSOR_METADATA),
                fd: fd.into(),
                route,
            })
        })();
        if run.is_err() {
            self.close(&session);
        }
        run
    }

    /// Ends a session (its dialog too, if it is still up). Never fails.
    pub fn close(&self, session: &str) {
        if let Ok(p) = ObjectPath::try_from(session) {
            let _ = self.conn.call_method(Some(DEST), p, Some(SESSION), "Close", &());
        }
    }
}

/// Whether `/proc/self/cgroup` puts this process in a scope named for the app id.
pub fn in_app_scope(cgroup: &str) -> bool {
    cgroup.lines().any(|l| l.contains(&format!("/app-{APP_ID}-")) && l.trim_end().ends_with(".scope"))
}

/// The body of one request, whatever its shape: zbus serialises each shape on its own.
trait RequestBody {
    fn call(&self, conn: &Connection, iface: &str, method: &str) -> zbus::Result<()>;
}

struct OptsOnly(Options<'static>);
struct SessionOpts(OwnedObjectPath, Options<'static>);
struct StartBody(OwnedObjectPath, Options<'static>);

impl RequestBody for OptsOnly {
    fn call(&self, conn: &Connection, iface: &str, method: &str) -> zbus::Result<()> {
        conn.call_method(Some(DEST), PATH, Some(iface), method, &(&self.0,)).map(|_| ())
    }
}

impl RequestBody for SessionOpts {
    fn call(&self, conn: &Connection, iface: &str, method: &str) -> zbus::Result<()> {
        conn.call_method(Some(DEST), PATH, Some(iface), method, &(&self.0, &self.1)).map(|_| ())
    }
}

impl RequestBody for StartBody {
    fn call(&self, conn: &Connection, iface: &str, method: &str) -> zbus::Result<()> {
        conn.call_method(Some(DEST), PATH, Some(iface), method, &(&self.0, "", &self.1)).map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_and_session_paths_are_the_portal_s() {
        assert_eq!(request_path(":1.42", "moss7_1"), "/org/freedesktop/portal/desktop/request/1_42/moss7_1");
        assert_eq!(session_path(":1.42", "moss7_2"), "/org/freedesktop/portal/desktop/session/1_42/moss7_2");
    }

    #[test]
    fn the_cursor_is_metadata_when_offered_else_embedded_never_hidden() {
        assert_eq!(cursor_mode(CURSOR_HIDDEN | CURSOR_EMBEDDED | CURSOR_METADATA), Some(CURSOR_METADATA));
        assert_eq!(cursor_mode(CURSOR_HIDDEN | CURSOR_EMBEDDED), Some(CURSOR_EMBEDDED));
        assert_eq!(cursor_mode(CURSOR_HIDDEN), None);
        assert_eq!(cursor_mode(0), None);
    }

    #[test]
    fn persist_goes_on_select_devices_with_remote_desktop_and_on_select_sources_without() {
        assert_eq!(persist_on(true), PersistOn::SelectDevices);
        assert_eq!(persist_on(false), PersistOn::SelectSources);
        assert_eq!(PERSIST_UNTIL_REVOKED, 2);
    }

    #[test]
    fn the_app_scope_is_read_from_the_cgroup_file() {
        assert!(in_app_scope("0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-com.waifucave.moss.screen-4242.scope\n"));
        assert!(!in_app_scope("0::/user.slice/user-1000.slice/user@1000.service/app.slice/moss-core.service\n"));
        assert!(!in_app_scope(""));
    }

    #[test]
    fn the_fail_lines() {
        assert_eq!(Fail::Declined.line(), "declined at the computer");
        assert_eq!(Fail::Failed("x".into()).line(), "x");
    }
}
