//! Runs only on a CI runner. Drives `moss-screen` as a child, the way the engine does, on a Wayland session whose portal is the
//! stand-in (`standin-portal`, on the job's private session bus, scripted per row) and whose PipeWire is the job's private daemon with
//! the test producer (`ci/pw-producer.c`). Prints `[screen] <runner> <row>=<value> (against a stand-in portal)` rows. Modes:
//!   wayland-harness <moss-screen> <standin-portal> <pw-producer> portal    the call sequence, the token, the answers, input
//!   wayland-harness <moss-screen> <standin-portal> <pw-producer> pipewire  frames, formats, damage-driven stills, cursor, H.264
//! No real desktop's portal is ever asked: the stand-in is the only one on the bus, and it shows no dialog.

#![allow(unused_must_use)]

use moss_screen::wayland::lines;
use moss_screen_core::wire::{self, StreamFrame, WireReader, KIND_CONFIG, KIND_ENDED, KIND_FRAME, TYPE_CONTROL, TYPE_VIDEO};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const STANDIN: &str = "(against a stand-in portal)";
const WLR: &str = "(portal-wlr on a headless Sway: printed, never counted)";

enum Msg {
    Ev(Value),
    Video(wire::ParsedFrame),
    Closed,
}

struct Rows {
    runner: String,
    failed: u32,
    /// Said after every row: which portal answered.
    suffix: &'static str,
}

impl Rows {
    fn row(&self, name: &str, value: impl std::fmt::Display) {
        println!("[screen] {} {}={} {}", self.runner, name, value, self.suffix);
    }
    fn check(&mut self, name: &str, ok: bool, detail: impl std::fmt::Display) {
        if ok {
            self.row(name, true);
        } else {
            self.failed += 1;
            self.row(name, format!("false ({detail})"));
        }
    }
}

/// The job's private session: what the helper is given, as the engine gives a desktop session's variables.
fn session_env() -> Vec<(String, String)> {
    let display = std::env::var("WAYLAND_DISPLAY").unwrap_or_else(|_| "wayland-moss-ci".to_string());
    let mut v = vec![("XDG_SESSION_TYPE".to_string(), "wayland".to_string()), ("WAYLAND_DISPLAY".to_string(), display), ("MOSS_SCREEN_DIAG".to_string(), "1".to_string())];
    for k in ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "XDG_CURRENT_DESKTOP"] {
        if let Ok(val) = std::env::var(k) {
            v.push((k.to_string(), val));
        }
    }
    v
}

struct Helper {
    child: Child,
    stdin: ChildStdin,
    rx: Receiver<Msg>,
    frames: Vec<wire::ParsedFrame>,
    events: Vec<Value>,
    diag: Arc<Mutex<Vec<String>>>,
}

impl Helper {
    fn spawn(path: &str) -> Helper {
        let mut cmd = Command::new(path);
        cmd.env_clear().stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        for (k, v) in session_env() {
            cmd.env(k, v);
        }
        let mut child = cmd.spawn().expect("moss-screen starts");
        let stdin = child.stdin.take().expect("stdin");
        let mut stdout = child.stdout.take().expect("stdout");
        let stderr = child.stderr.take().expect("stderr");
        let diag = Arc::new(Mutex::new(Vec::new()));
        let d2 = diag.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                eprintln!("{line}");
                if let Some(rest) = line.strip_prefix("moss-screen diag: ") {
                    d2.lock().unwrap().push(rest.to_string());
                }
            }
        });
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut reader = WireReader::new();
            let mut buf = vec![0u8; 65536];
            loop {
                let n = match stdout.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                };
                for m in reader.feed(&buf[..n]) {
                    let msg = if m.kind == TYPE_CONTROL {
                        match serde_json::from_slice::<Value>(&m.payload) {
                            Ok(v) => Msg::Ev(v),
                            Err(_) => continue,
                        }
                    } else if m.kind == TYPE_VIDEO {
                        match StreamFrame::parse(&m.payload) {
                            Some(f) => Msg::Video(f),
                            None => continue,
                        }
                    } else {
                        continue;
                    };
                    if tx.send(msg).is_err() {
                        return;
                    }
                }
            }
            let _ = tx.send(Msg::Closed);
        });
        Helper { child, stdin, rx, frames: Vec::new(), events: Vec::new(), diag }
    }

    fn send(&mut self, v: Value) {
        if let Some(b) = wire::control(&v) {
            let _ = self.stdin.write_all(&b);
            let _ = self.stdin.flush();
        }
    }

    fn pump(&mut self, d: Duration) {
        let end = Instant::now() + d;
        loop {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            match self.rx.recv_timeout(left.min(Duration::from_millis(20))) {
                Ok(Msg::Ev(v)) => self.events.push(v),
                Ok(Msg::Video(f)) => {
                    if f.kind == KIND_FRAME {
                        let ts = f.timestamp_us;
                        self.send(json!({"op": "ack", "timestamp": ts, "needKeyframe": false}));
                    }
                    self.frames.push(f);
                }
                Ok(Msg::Closed) => break,
                Err(_) => {}
            }
        }
    }

    fn wait_for(&mut self, timeout: Duration, mut done: impl FnMut(&Helper) -> bool) -> bool {
        let end = Instant::now() + timeout;
        while Instant::now() < end {
            if done(self) {
                return true;
            }
            self.pump(Duration::from_millis(25));
        }
        done(self)
    }

    fn event(&self, name: &str) -> Option<&Value> {
        self.events.iter().find(|e| e["ev"] == name)
    }

    fn events_named(&self, name: &str) -> Vec<&Value> {
        self.events.iter().filter(|e| e["ev"] == name).collect()
    }

    fn errors(&self) -> Vec<String> {
        self.events_named("error").iter().filter_map(|e| e["message"].as_str().map(str::to_string)).collect()
    }

    fn frame_count(&self) -> usize {
        self.frames.iter().filter(|f| f.kind == KIND_FRAME).count()
    }

    fn config(&self) -> Option<Value> {
        self.frames.iter().find(|f| f.kind == KIND_CONFIG).and_then(|f| serde_json::from_slice(&f.payload).ok())
    }

    /// The last diag line holding `key=`, read as its value.
    fn diag_value(&self, key: &str) -> Option<String> {
        let want = format!("{key}=");
        let d = self.diag.lock().unwrap();
        d.iter().rev().find_map(|l| l.split_whitespace().find_map(|w| w.strip_prefix(want.as_str()).map(str::to_string)))
    }

    fn ready(&mut self, rows: &mut Rows, tag: &str) {
        self.wait_for(Duration::from_secs(5), |h| h.event("ready").is_some());
        rows.check(&format!("{tag}_ready"), self.event("ready").is_some(), "no ready");
    }

    fn start(&mut self, extra: Value) {
        let mut op = json!({"op": "start", "display": 0, "maxKbps": 2000, "fps": 30, "window": 4});
        if let (Some(o), Some(e)) = (op.as_object_mut(), extra.as_object()) {
            for (k, v) in e {
                o.insert(k.clone(), v.clone());
            }
        }
        self.send(op);
    }

    fn shutdown(&mut self) -> bool {
        self.send(json!({"op": "shutdown"}));
        let end = Instant::now() + Duration::from_secs(5);
        while Instant::now() < end {
            if let Ok(Some(_)) = self.child.try_wait() {
                return true;
            }
            self.pump(Duration::from_millis(25));
        }
        let _ = self.child.kill();
        false
    }
}

/// The stand-in portal, started for one row with its script; its call log is read after.
struct Standin {
    child: Child,
    log: std::path::PathBuf,
}

impl Standin {
    fn start(bin: &str, script: &str, node: u32, dir: &std::path::Path) -> Standin {
        let log = dir.join(format!("standin-{}.log", script.replace(',', "-")));
        let _ = std::fs::remove_file(&log);
        let pw = format!("{}/pipewire-0", std::env::var("XDG_RUNTIME_DIR").unwrap_or_default());
        let mut child = Command::new(bin)
            .env("STANDIN_SCRIPT", script)
            .env("STANDIN_LOG", &log)
            .env("STANDIN_NODE", node.to_string())
            .env("STANDIN_PW_SOCKET", pw)
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("the stand-in portal starts");
        let out = child.stdout.take().expect("stdout");
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                println!("{line}");
                if line.starts_with("standin: ready") {
                    let _ = tx.send(());
                }
            }
        });
        let _ = rx.recv_timeout(Duration::from_secs(10));
        Standin { child, log }
    }

    fn lines(&self) -> Vec<String> {
        std::fs::read_to_string(&self.log).unwrap_or_default().lines().map(str::to_string).collect()
    }

    fn calls(&self) -> Vec<String> {
        self.lines().into_iter().filter_map(|l| l.strip_prefix("call ").map(str::to_string)).collect()
    }

    fn notifies(&self) -> Vec<String> {
        self.lines().into_iter().filter_map(|l| l.strip_prefix("notify ").map(str::to_string)).collect()
    }

    /// The method names called, in order (`Session.Close` and the Registry included).
    fn sequence(&self) -> Vec<String> {
        self.calls().iter().map(|c| c.split_whitespace().next().unwrap_or("").to_string()).collect()
    }

    fn end(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// The test producer on the private PipeWire, offering `format`; its node id is read from the file it writes.
struct Producer {
    child: Child,
    node: u32,
}

impl Producer {
    fn start(bin: &str, format: &str, dir: &std::path::Path) -> Option<Producer> {
        Producer::start_with(bin, format, dir, &[])
    }

    fn start_with(bin: &str, format: &str, dir: &std::path::Path, extra: &[&str]) -> Option<Producer> {
        let file = dir.join(format!("node-{format}{}", extra.join("-")));
        let _ = std::fs::remove_file(&file);
        let child = Command::new(bin).arg(format).arg(&file).args(extra).stdout(Stdio::inherit()).stderr(Stdio::inherit()).spawn().ok()?;
        let end = Instant::now() + Duration::from_secs(10);
        while Instant::now() < end {
            if let Some(n) = std::fs::read_to_string(&file).ok().and_then(|s| s.trim().parse().ok()) {
                return Some(Producer { child, node: n });
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let mut c = child;
        let _ = c.kill();
        None
    }

    fn end(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn main() {
    if std::env::var("RUNNER_ENVIRONMENT").ok().as_deref() != Some("github-hosted") {
        eprintln!("refusing: this harness runs only on a github-hosted runner");
        std::process::exit(2);
    }
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 5 {
        eprintln!("usage: wayland-harness <moss-screen> <standin-portal> <pw-producer> portal|pipewire|wlr");
        std::process::exit(2);
    }
    let dir = std::env::temp_dir().join(format!("moss-wayland-harness-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let wlr = args[4] == "wlr";
    let mut rows = Rows { runner: std::env::var("SCREEN_RUNNER").unwrap_or_else(|_| "linux".into()), failed: 0, suffix: if wlr { WLR } else { STANDIN } };
    let t = Tools { helper: args[1].clone(), standin: args[2].clone(), producer: args[3].clone(), dir: dir.clone() };
    match args[4].as_str() {
        "portal" => portal_rows(&mut rows, &t),
        "pipewire" => pipewire_rows(&mut rows, &t),
        "wlr" => wlr_rows(&mut rows, &t),
        other => {
            eprintln!("unknown mode {other}");
            std::process::exit(2);
        }
    }
    let _ = std::fs::remove_dir_all(&dir);
    if rows.failed > 0 && !wlr {
        println!("[screen] {} wayland_rows_failed={} {}", rows.runner, rows.failed, STANDIN);
        std::process::exit(1);
    }
}

struct Tools {
    helper: String,
    standin: String,
    producer: String,
    dir: std::path::PathBuf,
}

fn permissions(h: &mut Helper, extra: Value) -> (bool, bool) {
    h.events.retain(|e| e["ev"] != "permissions");
    let mut op = json!({"op": "permissions"});
    if let (Some(o), Some(e)) = (op.as_object_mut(), extra.as_object()) {
        for (k, v) in e {
            o.insert(k.clone(), v.clone());
        }
    }
    h.send(op);
    h.wait_for(Duration::from_secs(5), |h| h.event("permissions").is_some());
    let p = h.event("permissions").cloned().unwrap_or(Value::Null);
    (p["screenRecording"] == true, p["accessibility"] == true)
}

/// The stand-in rows: the calls, persist_mode, the token both ways, response 1 and 2, the waiting line, a closed session, watch only,
/// the cursor fallback, ask, and input as Notify* calls.
fn portal_rows(rows: &mut Rows, t: &Tools) {
    let Some(prod) = Producer::start(&t.producer, "BGRx", &t.dir) else {
        rows.check("wl_producer_started", false, "the test producer gave no node id");
        return;
    };
    rows.row("wl_producer_node", prod.node);

    // A desktop with both portals, the person allowing at once.
    {
        let sp = Standin::start(&t.standin, "grant", prod.node, &t.dir);
        let mut h = Helper::spawn(&t.helper);
        h.ready(rows, "wl_grant");
        h.send(json!({"op": "displays"}));
        h.wait_for(Duration::from_secs(5), |h| h.event("displays").is_some());
        let d = h.event("displays").cloned().unwrap_or(Value::Null);
        rows.check("wl_one_display_listed", d["displays"].as_array().map_or(0, Vec::len) == 1 && d["displays"][0]["id"] == 0, format!("{d}"));
        let none = permissions(&mut h, json!({}));
        rows.check("wl_permissions_without_a_kept_token_are_off", none == (false, false), format!("{none:?}"));
        let held = permissions(&mut h, json!({"restoreToken": "held-token"}));
        rows.check("wl_permissions_with_a_kept_token_are_on", held == (true, true), format!("{held:?}"));
        let before = threads_and_sockets(&h);
        for _ in 0..10 {
            permissions(&mut h, json!({"restoreToken": "held-token"}));
        }
        h.pump(Duration::from_secs(2));
        let after = threads_and_sockets(&h);
        rows.row("wl_threads_and_bus_sockets_before_and_after_10_reads", format!("{before:?} {after:?}"));
        rows.check("wl_permissions_reads_leave_no_thread_or_connection", after.0 <= before.0 && after.1 <= before.1, format!("{before:?} -> {after:?}"));
        rows.check("wl_permissions_raise_no_dialog", !sp.sequence().iter().any(|c| c.ends_with(".Start") || c.ends_with("CreateSession")), format!("{:?}", sp.sequence()));

        h.start(json!({}));
        let started = h.wait_for(Duration::from_secs(25), |h| h.event("started").is_some());
        rows.check("wl_started", started, format!("errors {:?}", h.errors()));
        let token = h.event("restoreToken").and_then(|e| e["token"].as_str()).unwrap_or("").to_string();
        rows.check("wl_restore_token_event_after_start", token == "standin-token-1", format!("{token:?}"));
        let seq = sp.sequence();
        rows.row("wl_call_sequence", seq.join(","));
        let want = ["RemoteDesktop.CreateSession", "RemoteDesktop.SelectDevices", "ScreenCast.SelectSources", "RemoteDesktop.Start", "ScreenCast.OpenPipeWireRemote"];
        let tail: Vec<&str> = seq.iter().map(String::as_str).filter(|c| !c.starts_with("Registry")).collect();
        rows.check("wl_call_sequence_is_the_portal_s", tail.len() >= want.len() && tail[..want.len()] == want, format!("{tail:?}"));
        let calls = sp.calls();
        let devices = calls.iter().find(|c| c.starts_with("RemoteDesktop.SelectDevices")).cloned().unwrap_or_default();
        rows.check("wl_select_devices_keyboard_and_pointer_persist_mode_2", devices.contains("types=3") && devices.contains("persist_mode=2") && devices.contains("restore_token=-"), &devices);
        let sources = calls.iter().find(|c| c.starts_with("ScreenCast.SelectSources")).cloned().unwrap_or_default();
        rows.check("wl_select_sources_monitor_cursor_metadata", sources.contains("types=1") && sources.contains("cursor_mode=4"), &sources);
        let route = h.diag_value("app_id_route").unwrap_or_default();
        rows.row("wl_app_id_route", &route);
        rows.check("wl_app_id_route_said", ["registry", "scope", "none"].contains(&route.as_str()), &route);

        // Input: the listed display is 1920x1080 and the stream 320x240, so a point is scaled by 1/6.
        h.events.clear();
        h.send(json!({"op": "input", "kind": "move", "x": 960, "y": 540}));
        h.send(json!({"op": "input", "kind": "down", "button": "left", "x": 960, "y": 540, "clicks": 1}));
        h.send(json!({"op": "input", "kind": "up", "button": "left", "x": 960, "y": 540, "clicks": 1}));
        h.send(json!({"op": "input", "kind": "down", "button": "right", "x": 60, "y": 45, "clicks": 1}));
        h.send(json!({"op": "input", "kind": "up", "button": "right", "x": 60, "y": 45, "clicks": 1}));
        h.send(json!({"op": "input", "kind": "wheel", "dx": 0, "dy": 120}));
        h.send(json!({"op": "input", "kind": "keyDown", "code": 0, "flags": ["shift"]}));
        h.send(json!({"op": "input", "kind": "keyUp", "code": 0, "flags": ["shift"]}));
        h.send(json!({"op": "input", "kind": "text", "text": "hi"}));
        h.pump(Duration::from_millis(1500));
        let n = prod.node;
        let want_notify = vec![
            format!("motion stream={n} x=160 y=120"),
            format!("motion stream={n} x=160 y=120"),
            "button code=272 state=1".to_string(),
            format!("motion stream={n} x=160 y=120"),
            "button code=272 state=0".to_string(),
            format!("motion stream={n} x=10 y=10"),
            "button code=273 state=1".to_string(),
            format!("motion stream={n} x=10 y=10"),
            "button code=273 state=0".to_string(),
            "axis_discrete axis=0 steps=-3".to_string(),
            "keycode code=42 state=1".to_string(),
            "keycode code=30 state=1".to_string(),
            "keycode code=30 state=0".to_string(),
            "keycode code=42 state=0".to_string(),
            "keysym sym=104 state=1".to_string(),
            "keysym sym=104 state=0".to_string(),
            "keysym sym=105 state=1".to_string(),
            "keysym sym=105 state=0".to_string(),
        ];
        let got = sp.notifies();
        for l in &got {
            rows.row("wl_notify", l);
        }
        rows.check("wl_input_is_notify_calls_with_evdev_codes_and_absolute_positions", got == want_notify, format!("{} calls, errors {:?}", got.len(), h.errors()));

        h.events.clear();
        h.send(json!({"op": "stop"}));
        h.wait_for(Duration::from_secs(5), |h| h.event("stopped").is_some());
        h.pump(Duration::from_millis(300));
        rows.check("wl_stop_closes_the_session", sp.sequence().iter().any(|c| c == "Session.Close") && h.event("stopped").is_some_and(|e| e["reason"] == "requested"), format!("{:?}", sp.sequence()));

        // The next watch carries the token the engine kept.
        h.events.clear();
        h.start(json!({"restoreToken": token}));
        h.wait_for(Duration::from_secs(25), |h| h.event("started").is_some());
        let devices2 = sp.calls().iter().filter(|c| c.starts_with("RemoteDesktop.SelectDevices")).nth(1).cloned().unwrap_or_default();
        rows.check("wl_the_kept_token_is_passed_back_on_the_next_watch", devices2.contains("restore_token=standin-token-1") && devices2.contains("persist_mode=2"), &devices2);
        rows.check("wl_a_new_token_after_the_next_start", h.event("restoreToken").and_then(|e| e["token"].as_str()) == Some("standin-token-2"), format!("{:?}", h.event("restoreToken")));
        rows.check("wl_grant_exit", h.shutdown(), "the helper did not exit");
        sp.end();
    }

    // Response 1: the person declined at the computer.
    {
        let sp = Standin::start(&t.standin, "decline", prod.node, &t.dir);
        let mut h = Helper::spawn(&t.helper);
        h.ready(rows, "wl_decline");
        h.start(json!({}));
        h.wait_for(Duration::from_secs(15), |h| h.event("stopped").is_some());
        let errs = h.errors();
        rows.row("wl_decline_line", errs.first().cloned().unwrap_or_default());
        rows.check("wl_response_1_is_declined_at_the_computer", errs.first().map(String::as_str) == Some(lines::DECLINED) && h.event("started").is_none(), format!("{errs:?}"));
        rows.check("wl_decline_ends_with_stopped_failed", h.event("stopped").is_some_and(|e| e["reason"] == "failed"), format!("{:?}", h.event("stopped")));
        rows.check("wl_decline_no_token", h.event("restoreToken").is_none(), "a token came");
        h.shutdown();
        sp.end();
    }

    // Response 2: the portal ended the request; the session ends with a plain reason.
    {
        let sp = Standin::start(&t.standin, "fail", prod.node, &t.dir);
        let mut h = Helper::spawn(&t.helper);
        h.ready(rows, "wl_fail");
        h.start(json!({}));
        h.wait_for(Duration::from_secs(15), |h| h.event("stopped").is_some());
        let errs = h.errors();
        rows.row("wl_fail_line", errs.first().cloned().unwrap_or_default());
        rows.check("wl_response_2_ends_the_session", errs.first().map(String::as_str) == Some(lines::FAILED_TO_START) && h.event("stopped").is_some() && h.event("started").is_none(), format!("{errs:?}"));
        rows.check("wl_fail_session_closed", sp.sequence().iter().any(|c| c == "Session.Close"), format!("{:?}", sp.sequence()));
        h.shutdown();
        sp.end();
    }

    // Start held 3 s (a dialog up): the waiting line goes out before `started`.
    {
        let sp = Standin::start(&t.standin, "slow", prod.node, &t.dir);
        let mut h = Helper::spawn(&t.helper);
        h.ready(rows, "wl_slow");
        h.start(json!({}));
        h.wait_for(Duration::from_secs(25), |h| h.event("started").is_some());
        let order: Vec<String> = h.events.iter().filter_map(|e| e["ev"].as_str().map(str::to_string)).filter(|e| e == "waiting" || e == "started").collect();
        let text = h.event("waiting").and_then(|e| e["text"].as_str()).unwrap_or("").to_string();
        rows.row("wl_waiting_line", &text);
        rows.check("wl_waiting_line_while_start_is_held", text == lines::WAITING && order == ["waiting", "started"], format!("{order:?}"));
        h.shutdown();
        sp.end();
    }

    // The desktop closes the session while it is watched.
    {
        let sp = Standin::start(&t.standin, "close", prod.node, &t.dir);
        let mut h = Helper::spawn(&t.helper);
        h.ready(rows, "wl_close");
        h.start(json!({}));
        h.wait_for(Duration::from_secs(25), |h| h.event("stopped").is_some());
        let errs = h.errors();
        let ended = h.frames.iter().find(|f| f.kind == KIND_ENDED).map(|f| String::from_utf8_lossy(&f.payload).to_string()).unwrap_or_default();
        rows.row("wl_closed_line", errs.last().cloned().unwrap_or_default());
        rows.check("wl_a_closed_session_ends_the_watch", h.event("started").is_some() && errs.iter().any(|e| e == lines::CLOSED) && h.event("stopped").is_some_and(|e| e["reason"] == "failed"), format!("{errs:?}"));
        rows.check("wl_a_closed_session_sends_ended", ended.contains(lines::CLOSED), &ended);
        h.shutdown();
        sp.end();
    }

    // No RemoteDesktop portal (wlroots): watching only, said once at the first input; no Notify* call.
    {
        let sp = Standin::start(&t.standin, "nord", prod.node, &t.dir);
        let mut h = Helper::spawn(&t.helper);
        h.ready(rows, "wl_nord");
        let held = permissions(&mut h, json!({"restoreToken": "held-token"}));
        rows.check("wl_nord_permissions_watch_only", held == (true, false), format!("{held:?}"));
        h.start(json!({"restoreToken": "held-token"}));
        let started = h.wait_for(Duration::from_secs(25), |h| h.event("started").is_some());
        rows.check("wl_nord_watch_starts", started, format!("{:?}", h.errors()));
        let seq = sp.sequence();
        rows.row("wl_nord_call_sequence", seq.join(","));
        let sources = sp.calls().iter().find(|c| c.starts_with("ScreenCast.SelectSources")).cloned().unwrap_or_default();
        rows.check("wl_nord_screencast_only_persist_on_select_sources", !seq.iter().any(|c| c.starts_with("RemoteDesktop")) && sources.contains("persist_mode=2") && sources.contains("restore_token=held-token"), &sources);
        h.events.clear();
        h.send(json!({"op": "input", "kind": "move", "x": 10, "y": 10}));
        h.send(json!({"op": "input", "kind": "move", "x": 20, "y": 20}));
        h.pump(Duration::from_millis(800));
        let notices: Vec<String> = h.events_named("notice").iter().filter_map(|e| e["text"].as_str().map(str::to_string)).collect();
        rows.row("wl_nord_notice", notices.first().cloned().unwrap_or_default());
        rows.check("wl_no_remote_desktop_is_watch_only_with_the_notice_once", notices == [lines::NO_CONTROL] && sp.notifies().is_empty(), format!("{notices:?}"));
        h.shutdown();
        sp.end();
    }

    // No cursor as metadata: embedded, said plainly.
    {
        let sp = Standin::start(&t.standin, "embedded", prod.node, &t.dir);
        let mut h = Helper::spawn(&t.helper);
        h.ready(rows, "wl_embedded");
        h.start(json!({}));
        h.wait_for(Duration::from_secs(25), |h| h.event("started").is_some());
        h.pump(Duration::from_millis(300));
        let sources = sp.calls().iter().find(|c| c.starts_with("ScreenCast.SelectSources")).cloned().unwrap_or_default();
        rows.check("wl_cursor_embedded_when_metadata_is_not_offered", sources.contains("cursor_mode=2") && h.errors().iter().any(|e| e == lines::CURSOR_EMBEDDED), format!("{sources} {:?}", h.errors()));
        h.shutdown();
        sp.end();
    }

    // `ask` (a person's press of Allow… in Settings): the dialog, the new token, the session closed, then the answer; the Registry route.
    {
        let sp = Standin::start(&t.standin, "registry", prod.node, &t.dir);
        let mut h = Helper::spawn(&t.helper);
        h.ready(rows, "wl_ask");
        h.send(json!({"op": "ask"}));
        h.wait_for(Duration::from_secs(25), |h| h.event("permissions").is_some());
        let p = h.event("permissions").cloned().unwrap_or(Value::Null);
        let order: Vec<String> = h.events.iter().filter_map(|e| e["ev"].as_str().map(str::to_string)).filter(|e| e == "restoreToken" || e == "permissions").collect();
        rows.check("wl_ask_sends_the_token_then_the_answer", order == ["restoreToken", "permissions"] && p["screenRecording"] == true && p["accessibility"] == true, format!("{order:?} {p}"));
        let seq = sp.sequence();
        rows.row("wl_ask_call_sequence", seq.join(","));
        rows.check("wl_ask_closes_its_session", seq.iter().any(|c| c == "RemoteDesktop.Start") && seq.last().map(String::as_str) == Some("Session.Close"), format!("{seq:?}"));
        let registered = sp.calls().iter().any(|c| c == "Registry.Register app_id=com.waifucave.moss.screen");
        rows.check("wl_registry_names_the_app_id_before_the_session", registered && seq.first().map(String::as_str) == Some("Registry.Register"), format!("{:?}", sp.calls()));
        h.shutdown();
        sp.end();
    }
    prod.end();
}

/// The real-PipeWire rows: frames, sizes and the four formats converted, damage-driven stills, the cursor metadata, and H.264.
fn pipewire_rows(rows: &mut Rows, t: &Tools) {
    for format in ["BGRx", "RGBx", "RGBA"] {
        let Some(prod) = Producer::start(&t.producer, format, &t.dir) else {
            rows.check(&format!("wl_pw_{format}_producer"), false, "no node id");
            continue;
        };
        let sp = Standin::start(&t.standin, "grant", prod.node, &t.dir);
        let mut h = Helper::spawn(&t.helper);
        h.ready(rows, &format!("wl_pw_{format}"));
        h.start(json!({"codec": "jpeg", "quality": 0.9}));
        let started = h.wait_for(Duration::from_secs(25), |h| h.event("started").is_some());
        let s = h.event("started").cloned().unwrap_or(Value::Null);
        rows.check(&format!("wl_pw_{format}_started_at_the_stream_size"), started && s["width"] == 320 && s["height"] == 240, format!("{s} {:?}", h.errors()));
        h.pump(Duration::from_secs(4));
        rows.row(&format!("wl_pw_{format}_pictures_in_4s"), h.frame_count());
        let jpeg = h.frames.iter().rev().find(|f| f.kind == KIND_FRAME).map(|f| f.payload.clone()).unwrap_or_default();
        let rgb = ffmpeg_rgb(&jpeg, &t.dir, "jpeg", 320, 240);
        let px = |x: usize, y: usize| -> (u8, u8, u8) {
            let i = (y * 320 + x) * 3;
            if rgb.len() >= i + 3 {
                (rgb[i], rgb[i + 1], rgb[i + 2])
            } else {
                (0, 0, 0)
            }
        };
        let (l, r) = (px(40, 120), px(280, 120));
        rows.row(&format!("wl_pw_{format}_left_rgb"), format!("{l:?}"));
        rows.row(&format!("wl_pw_{format}_right_rgb"), format!("{r:?}"));
        let near = |a: u8, b: u8| (i32::from(a) - i32::from(b)).abs() <= 16;
        rows.check(&format!("wl_pw_{format}_converted_right"), near(l.0, 200) && near(l.2, 40) && near(r.0, 200) && near(r.2, 160), format!("left {l:?} right {r:?}"));
        if format == "BGRx" {
            // Damage: three frames in four carry a region, the fourth an empty list; stills follow the damaged ones only.
            let damaged: u64 = h.diag_value("damaged").and_then(|v| v.parse().ok()).unwrap_or(0);
            let undamaged: u64 = h.diag_value("undamaged").and_then(|v| v.parse().ok()).unwrap_or(0);
            let pw_frames: u64 = h.diag_value("pw_frames").and_then(|v| v.parse().ok()).unwrap_or(0);
            let sent: u64 = h.diag_value("sent").and_then(|v| v.parse().ok()).unwrap_or(0);
            let meta = h.diag_value("damage_meta").unwrap_or_default();
            rows.row("wl_pw_damage", format!("pw_frames={pw_frames} damaged={damaged} undamaged={undamaged} sent={sent} damage_meta={meta}"));
            rows.check("wl_pw_damage_meta_read", meta == "true" && undamaged > 0 && damaged > 0, format!("damaged={damaged} undamaged={undamaged}"));
            rows.check("wl_pw_stills_follow_damage", sent > 0 && sent <= damaged + 2, format!("sent={sent} damaged={damaged}"));
            // The cursor: position every frame and a 16x16 picture on the first ones, as metadata, scaled to the listed 1920x1080.
            let cursors = h.events_named("cursor");
            let shapes = h.events_named("cursorShape");
            let y = cursors.last().and_then(|c| c["y"].as_f64()).unwrap_or(-1.0);
            rows.row("wl_pw_cursor_events", format!("{} positions, {} shapes, last y {y}", cursors.len(), shapes.len()));
            rows.check("wl_pw_cursor_from_metadata", h.diag_value("cursor_meta").as_deref() == Some("true") && !cursors.is_empty() && shapes.len() == 1 && (y - 90.0).abs() < 0.01, format!("{} {}", cursors.len(), shapes.len()));
            rows.check("wl_pw_cursor_not_embedded", !h.errors().iter().any(|e| e == lines::CURSOR_EMBEDDED), format!("{:?}", h.errors()));
        }
        h.shutdown();
        sp.end();
        prod.end();
    }

    // A burst of damage 4 ms apart, the last one inside the frame interval, then a still screen: that last picture is the one shown.
    if let Some(prod) = Producer::start_with(&t.producer, "BGRx", &t.dir, &["burst"]) {
        let sp = Standin::start(&t.standin, "grant", prod.node, &t.dir);
        let mut h = Helper::spawn(&t.helper);
        h.ready(rows, "wl_pw_burst");
        h.start(json!({}));
        h.wait_for(Duration::from_secs(25), |h| h.event("started").is_some());
        h.pump(Duration::from_secs(2));
        let mut annexb = Vec::new();
        let mut from_key = false;
        for f in h.frames.iter().filter(|f| f.kind == KIND_FRAME) {
            from_key |= f.key;
            if from_key {
                annexb.extend_from_slice(&f.payload);
            }
        }
        let all = ffmpeg_all_rgb(&annexb, &t.dir);
        let last = if all.len() >= 320 * 240 * 3 { all[all.len() - 320 * 240 * 3..].to_vec() } else { Vec::new() };
        let g = last.get((120 * 320 + 40) * 3 + 1).copied().unwrap_or(0);
        rows.row("wl_pw_burst_frames_sent", h.frame_count());
        rows.row("wl_pw_burst_last_picture_green", g);
        rows.check("wl_pw_burst_last_change_is_the_picture_shown_on_a_still_screen", (i32::from(g) - 250).abs() <= 20, format!("green {g}, want 250"));
        h.shutdown();
        sp.end();
        prod.end();
    } else {
        rows.check("wl_pw_burst_producer", false, "no node id");
    }

    // H.264 through libopenh264 from the PipeWire picture: it decodes to a picture that is not black.
    let Some(prod) = Producer::start(&t.producer, "BGRx", &t.dir) else {
        rows.check("wl_pw_h264_producer", false, "no node id");
        return;
    };
    let sp = Standin::start(&t.standin, "grant", prod.node, &t.dir);
    let mut h = Helper::spawn(&t.helper);
    h.ready(rows, "wl_pw_h264");
    h.start(json!({}));
    h.wait_for(Duration::from_secs(25), |h| h.event("started").is_some());
    let s = h.event("started").cloned().unwrap_or(Value::Null);
    rows.check("wl_pw_h264_started", s["codec"] == "h264" && s["encoder"] != "jpeg", format!("{s} {:?}", h.errors()));
    h.wait_for(Duration::from_secs(10), |h| h.frames.iter().any(|f| f.kind == KIND_FRAME && f.key));
    let cfg = h.config().unwrap_or(Value::Null);
    rows.row("wl_pw_h264_config", &cfg);
    let mut annexb = Vec::new();
    if let Some(k) = h.frames.iter().find(|f| f.kind == KIND_FRAME && f.key) {
        annexb.extend_from_slice(&k.payload);
    }
    let gray = ffmpeg_gray(&annexb, &t.dir, 320, 240);
    let mean = if gray.is_empty() { 0.0 } else { gray.iter().map(|&b| u64::from(b)).sum::<u64>() as f64 / gray.len() as f64 };
    rows.row("wl_pw_h264_mean_luma", format!("{mean:.1}"));
    rows.check("wl_pw_h264_decodes_to_a_picture_not_black", gray.len() == 320 * 240 && mean > 40.0, format!("bytes {} mean {mean:.1}", gray.len()));
    h.shutdown();
    sp.end();
    prod.end();
}

/// The optional leg: the real xdg-desktop-portal with portal-wlr (no chooser, by its own configuration) on a headless Sway the job
/// started. Watching only (wlroots has no RemoteDesktop). Its rows are printed and never fail the job.
fn wlr_rows(rows: &mut Rows, t: &Tools) {
    let mut h = Helper::spawn(&t.helper);
    h.ready(rows, "wlr");
    h.start(json!({"codec": "jpeg"}));
    let started = h.wait_for(Duration::from_secs(40), |h| h.event("started").is_some() || h.event("stopped").is_some());
    rows.check("wlr_started", started && h.event("started").is_some(), format!("{:?}", h.errors()));
    rows.row("wlr_started_event", h.event("started").cloned().unwrap_or(Value::Null));
    h.pump(Duration::from_secs(5));
    rows.row("wlr_pictures_in_5s", h.frame_count());
    rows.row("wlr_config", h.config().unwrap_or(Value::Null));
    rows.row("wlr_restore_token_event", h.event("restoreToken").is_some());
    h.send(json!({"op": "input", "kind": "move", "x": 10, "y": 10}));
    h.pump(Duration::from_millis(500));
    let notices: Vec<String> = h.events_named("notice").iter().filter_map(|e| e["text"].as_str().map(str::to_string)).collect();
    rows.row("wlr_notice", notices.first().cloned().unwrap_or_default());
    rows.row("wlr_errors", format!("{:?}", h.errors()));
    rows.row("wlr_diag", h.diag.lock().unwrap().join(" | "));
    h.shutdown();
}

fn ffmpeg_rgb(data: &[u8], dir: &std::path::Path, kind: &str, w: usize, h: usize) -> Vec<u8> {
    let input = dir.join(format!("pic.{kind}"));
    let out = dir.join("pic.rgb");
    let _ = std::fs::write(&input, data);
    let _ = std::fs::remove_file(&out);
    let ok = Command::new("ffmpeg").args(["-v", "error", "-y", "-i"]).arg(&input).args(["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24"]).arg(&out).status().map(|s| s.success()).unwrap_or(false);
    let v = if ok { std::fs::read(&out).unwrap_or_default() } else { Vec::new() };
    if v.len() == w * h * 3 {
        v
    } else {
        Vec::new()
    }
}

/// Every frame of an Annex B stream, decoded to RGB one after another.
fn ffmpeg_all_rgb(annexb: &[u8], dir: &std::path::Path) -> Vec<u8> {
    let input = dir.join("all.h264");
    let out = dir.join("all.rgb");
    let _ = std::fs::write(&input, annexb);
    let _ = std::fs::remove_file(&out);
    let ok = Command::new("ffmpeg").args(["-v", "error", "-y", "-f", "h264", "-i"]).arg(&input).args(["-f", "rawvideo", "-pix_fmt", "rgb24"]).arg(&out).status().map(|s| s.success()).unwrap_or(false);
    if ok {
        std::fs::read(&out).unwrap_or_default()
    } else {
        Vec::new()
    }
}

/// The helper's threads, and its open sockets (its bus connections among them), from /proc.
fn threads_and_sockets(h: &Helper) -> (usize, usize) {
    let pid = h.child.id();
    let threads = std::fs::read_dir(format!("/proc/{pid}/task")).map(|d| d.count()).unwrap_or(0);
    let sockets = std::fs::read_dir(format!("/proc/{pid}/fd"))
        .map(|d| d.filter_map(Result::ok).filter(|e| std::fs::read_link(e.path()).is_ok_and(|l| l.to_string_lossy().starts_with("socket:"))).count())
        .unwrap_or(0);
    (threads, sockets)
}

fn ffmpeg_gray(annexb: &[u8], dir: &std::path::Path, w: usize, h: usize) -> Vec<u8> {
    let input = dir.join("first.h264");
    let out = dir.join("first.gray");
    let _ = std::fs::write(&input, annexb);
    let _ = std::fs::remove_file(&out);
    let ok = Command::new("ffmpeg").args(["-v", "error", "-y", "-f", "h264", "-i"]).arg(&input).args(["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray"]).arg(&out).status().map(|s| s.success()).unwrap_or(false);
    let v = if ok { std::fs::read(&out).unwrap_or_default() } else { Vec::new() };
    if v.len() == w * h {
        v
    } else {
        Vec::new()
    }
}
