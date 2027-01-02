//! Runs only on a CI runner. Starts `moss-screen` as a child with pipes, the way the engine does, on an Xvfb the job started,
//! and prints `[screen] <runner> <row>=<value>` rows. Modes:
//!   screen-harness <moss-screen> h264     the helper's wire, capture, damage, keyframes, bitrate, input and stop (libopenh264 present)
//!   screen-harness <moss-screen> stills   the same start with no H.264 encoder on the system: stills at half size, with the line
//!   screen-harness <moss-screen> session  the no-desktop refusal (no X display needed; Wayland has its own harness)
//!   screen-harness card                   no helper: a window that never stands still and prints what comes to it (`came=…`), for a viewer in
//!                                         another program (.github/workflows/android-engine.yml); it ends with its stdin

#![allow(unused_must_use)]

use moss_screen_core::wire::{self, StreamFrame, WireReader, KIND_CONFIG, KIND_ENDED, KIND_FRAME, TYPE_CONTROL, TYPE_VIDEO};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};
use x11rb::connection::Connection;
use x11rb::protocol::xproto::*;
use x11rb::protocol::Event;
use x11rb::rust_connection::RustConnection;

// The long run (`long` mode, the screen-long workflow): its numbers and its stream are in native/screen/long.
#[path = "../../../long/stats.rs"]
mod long_stats;
#[path = "../../../long/linux.rs"]
mod long_run;

enum Msg {
    Ev(Value),
    Video(wire::ParsedFrame),
    Closed,
}

struct Rows {
    runner: String,
    failed: u32,
}

impl Rows {
    fn row(&self, name: &str, value: impl std::fmt::Display) {
        println!("[screen] {} {}={}", self.runner, name, value);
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

struct Helper {
    child: Child,
    stdin: ChildStdin,
    rx: Receiver<Msg>,
    frames: Vec<wire::ParsedFrame>,
    events: Vec<Value>,
    ack: bool,
}

impl Helper {
    fn spawn(path: &str, env: &[(&str, &str)]) -> Helper {
        let mut cmd = Command::new(path);
        cmd.env_clear().stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit());
        for (k, v) in env {
            cmd.env(k, v);
        }
        let mut child = cmd.spawn().expect("moss-screen starts");
        let stdin = child.stdin.take().expect("stdin");
        let mut stdout = child.stdout.take().expect("stdout");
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
        Helper { child, stdin, rx, frames: Vec::new(), events: Vec::new(), ack: true }
    }

    fn send(&mut self, v: Value) {
        if let Some(b) = wire::control(&v) {
            let _ = self.stdin.write_all(&b);
            let _ = self.stdin.flush();
        }
    }

    /// Reads for `d`, keeping every message; frames are acknowledged as they come (unless `ack` is off).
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
                    if f.kind == KIND_FRAME && self.ack {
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

    fn frame_count(&self) -> usize {
        self.frames.iter().filter(|f| f.kind == KIND_FRAME).count()
    }

    fn frame_bytes(&self) -> usize {
        self.frames.iter().filter(|f| f.kind == KIND_FRAME).map(|f| f.payload.len()).sum()
    }

    fn config(&self) -> Option<Value> {
        self.frames.iter().find(|f| f.kind == KIND_CONFIG).and_then(|f| serde_json::from_slice(&f.payload).ok())
    }
}

fn nal_types(annexb: &[u8]) -> Vec<u8> {
    moss_screen_core::annexb::split(annexb).iter().map(|n| moss_screen_core::annexb::nal_type(n)).collect()
}

/// A tiny xorshift for noise.
struct Rng(u64);
impl Rng {
    fn next_u64(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
}

struct Screen {
    conn: RustConnection,
    root: u32,
    gc: u32,
    rng: Rng,
    noise: Vec<u8>,
}

impl Screen {
    fn open() -> Screen {
        let (conn, num) = x11rb::connect(None).expect("the Xvfb answers");
        let root = conn.setup().roots[num].root;
        let gc = conn.generate_id().unwrap();
        conn.create_gc(gc, root, &CreateGCAux::new()).unwrap();
        conn.change_window_attributes(root, &ChangeWindowAttributesAux::new().background_pixel(0x336699)).unwrap();
        conn.clear_area(false, root, 0, 0, 0, 0).unwrap();
        conn.flush().unwrap();
        Screen { conn, root, gc, rng: Rng(0x9e37_79b9_7f4a_7c15), noise: vec![0u8; 128 * 128 * 4] }
    }

    /// Redraws a few patches of noise: the screen changes and the picture is hard to compress.
    fn churn_once(&mut self, patches: usize) {
        for _ in 0..patches {
            for chunk in self.noise.chunks_mut(8) {
                let r = self.rng.next_u64().to_le_bytes();
                let n = chunk.len();
                chunk.copy_from_slice(&r[..n]);
            }
            let x = (self.rng.next_u64() % 1700) as i16;
            let y = (self.rng.next_u64() % 900) as i16;
            self.conn.put_image(ImageFormat::Z_PIXMAP, self.root, self.gc, 128, 128, x, y, 0, 24, &self.noise).unwrap();
        }
        self.conn.flush().unwrap();
    }

    /// Changes the screen the way a desktop does: a large block of solid colour with a smaller one of another colour inside it,
    /// both taking the next colour of a short palette.
    fn repaint(&mut self, step: usize) {
        const PALETTE: [u32; 6] = [0x2d6a4f, 0xf4a261, 0x264653, 0xe9c46a, 0xe76f51, 0x8ecae6];
        for (i, (x, y, w, hh)) in [(160i16, 120i16, 960u16, 540u16), (400, 260, 480, 260)].into_iter().enumerate() {
            let colour = PALETTE[(step + i * 3) % PALETTE.len()];
            self.conn.change_gc(self.gc, &ChangeGCAux::new().foreground(colour)).unwrap();
            self.conn.poly_fill_rectangle(self.root, self.gc, &[Rectangle { x, y, width: w, height: hh }]).unwrap();
        }
        self.conn.flush().unwrap();
    }

    fn churn(&mut self, h: &mut Helper, d: Duration, patches: usize) {
        let end = Instant::now() + d;
        while Instant::now() < end {
            self.churn_once(patches);
            h.pump(Duration::from_millis(30));
        }
    }
}

fn ffmpeg_decode(rows: &mut Rows, first_key: &[u8], want_w: u32, want_h: u32) {
    let dir = std::env::temp_dir().join(format!("moss-screen-harness-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let file = dir.join("first.h264");
    let raw = dir.join("first.gray");
    std::fs::write(&file, first_key).unwrap();
    let probe = Command::new("ffprobe")
        .args(["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0"])
        .arg(&file)
        .output();
    let size = probe.ok().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
    rows.row("decode_size", &size);
    rows.check("decode_size_right", size == format!("{want_w},{want_h}"), format!("{size} is not {want_w},{want_h}"));
    let dec = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "h264", "-i"])
        .arg(&file)
        .args(["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray"])
        .arg(&raw)
        .status();
    let ok = dec.map(|s| s.success()).unwrap_or(false);
    let gray = std::fs::read(&raw).unwrap_or_default();
    rows.check("decode_ok", ok && gray.len() == (want_w * want_h) as usize, format!("ffmpeg ok={ok} bytes={}", gray.len()));
    let mean = if gray.is_empty() { 0.0 } else { gray.iter().map(|&b| u64::from(b)).sum::<u64>() as f64 / gray.len() as f64 };
    rows.row("decode_mean_luma", format!("{mean:.1}"));
    rows.check("decode_not_black", mean > 40.0, format!("mean luma {mean:.1}"));
    let _ = std::fs::remove_dir_all(&dir);
}

fn main() {
    if std::env::var("RUNNER_ENVIRONMENT").ok().as_deref() != Some("github-hosted") {
        eprintln!("refusing: this harness runs only on a github-hosted runner");
        std::process::exit(2);
    }
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("card") {
        return card();
    }
    if args.len() < 3 {
        eprintln!("usage: screen-harness <moss-screen> h264|stills|session");
        std::process::exit(2);
    }
    let mut rows = Rows { runner: std::env::var("SCREEN_RUNNER").unwrap_or_else(|_| "linux".into()), failed: 0 };
    match args[2].as_str() {
        "h264" => h264(&mut rows, &args[1]),
        "stills" => stills(&mut rows, &args[1]),
        "session" => session(&mut rows, &args[1]),
        "long" => long_run::run(&mut rows, &args[1]),
        other => {
            eprintln!("unknown mode {other}");
            std::process::exit(2);
        }
    }
    if rows.failed > 0 {
        println!("[screen] {} rows_failed={}", rows.runner, rows.failed);
        std::process::exit(1);
    }
}

/// 800 by 160 at the screen's top left, as the Mac's card.
fn card() {
    let (conn, num) = x11rb::connect(None).expect("the Xvfb answers");
    let root = conn.setup().roots[num].root;
    let (first, last) = (conn.setup().min_keycode, conn.setup().max_keycode);
    let (win, gc) = (conn.generate_id().unwrap(), conn.generate_id().unwrap());
    let mask = EventMask::KEY_PRESS | EventMask::BUTTON_PRESS | EventMask::BUTTON_RELEASE | EventMask::BUTTON_MOTION;
    conn.create_window(0, win, root, 0, 0, 800, 160, 0, WindowClass::INPUT_OUTPUT, 0, &CreateWindowAux::new().background_pixel(0x282828).override_redirect(1).event_mask(mask)).unwrap();
    conn.create_gc(gc, win, &CreateGCAux::new()).unwrap();
    conn.map_window(win).unwrap();
    conn.get_input_focus().unwrap().reply().unwrap();
    conn.set_input_focus(InputFocus::NONE, win, 0u32).unwrap();
    conn.flush().unwrap();
    std::thread::spawn(|| {
        let mut rest = Vec::new();
        let _ = std::io::stdin().read_to_end(&mut rest);
        std::process::exit(0);
    });
    println!("[screen] linux card_screen={}x{}", conn.setup().roots[num].width_in_pixels, conn.setup().roots[num].height_in_pixels);
    println!("[screen] linux card_up=true");
    let button = |d: u8| match d {
        1 => "left",
        2 => "middle",
        _ => "right",
    };
    let mut at = (-1, -1);
    for step in (0..=u32::MAX).cycle() {
        while let Ok(Some(event)) = conn.poll_for_event() {
            match event {
                Event::ButtonPress(e) if e.detail == 4 || e.detail == 5 => println!("[screen] linux came=wheel {}", if e.detail == 4 { "up" } else { "down" }),
                Event::ButtonPress(e) if e.detail < 4 => {
                    at = (e.event_x, e.event_y);
                    println!("[screen] linux came=down {} {},{}", button(e.detail), e.event_x, e.event_y);
                }
                Event::ButtonRelease(e) if e.detail < 4 => println!("[screen] linux came=up {} {},{}", button(e.detail), e.event_x, e.event_y),
                // (The server says so also when the pointer is put where it is already.)
                Event::MotionNotify(e) if at != (e.event_x, e.event_y) => {
                    at = (e.event_x, e.event_y);
                    println!("[screen] linux came=drag left {},{}", e.event_x, e.event_y);
                }
                Event::KeyPress(e) => {
                    // Read at each press: the helper may lend a key to a character the keyboard has none for.
                    let map = conn.get_keyboard_mapping(first, last - first + 1).unwrap().reply().unwrap();
                    let sym = map.keysyms[usize::from(e.detail - first) * usize::from(map.keysyms_per_keycode)];
                    let name = match sym {
                        0xff1b => "escape".to_string(),
                        0x20..=0x7e => char::from(sym as u8).to_string(),
                        other => format!("{other:#x}"),
                    };
                    println!("[screen] linux came=key {name}");
                }
                _ => {}
            }
        }
        // Forty bars, as the Mac's code: which are lit changes at every step.
        for i in 0..40u32 {
            conn.change_gc(gc, &ChangeGCAux::new().foreground(if (step.wrapping_mul(2_654_435_761) >> (i % 32)) & 1 == 1 { 0xffffff } else { 0 })).unwrap();
            conn.poly_fill_rectangle(win, gc, &[Rectangle { x: (i * 20) as i16, y: 0, width: 20, height: 40 }]).unwrap();
        }
        conn.flush().unwrap();
        std::thread::sleep(Duration::from_millis(33));
    }
}

const NO_DESKTOP_LINE: &str = "no one is signed in to a desktop on this computer";

fn first_error(h: &Helper) -> String {
    h.events.iter().find(|e| e["ev"] == "error").and_then(|e| e["message"].as_str()).unwrap_or("").to_string()
}

#[allow(clippy::single_element_loop)]
fn session(rows: &mut Rows, bin: &str) {
    for (name, env, want) in [
        ("no_desktop_refusal", vec![], NO_DESKTOP_LINE),
    ] {
        let mut h = Helper::spawn(bin, &env);
        h.wait_for(Duration::from_secs(5), |h| h.event("ready").is_some());
        rows.check(&format!("{name}_ready"), h.event("ready").is_some(), "no ready");
        h.send(json!({"op": "displays"}));
        h.wait_for(Duration::from_secs(3), |h| h.event("displays").is_some());
        let listed = h.event("displays").map(|d| d["displays"].as_array().map_or(0, Vec::len)).unwrap_or(99);
        rows.check(&format!("{name}_displays_empty"), listed == 0, format!("{listed} displays"));
        h.events.clear();
        h.send(json!({"op": "start", "display": 0, "maxKbps": 2000, "fps": 30, "window": 2}));
        h.wait_for(Duration::from_secs(3), |h| h.event("error").is_some());
        let line = first_error(&h);
        rows.row(&format!("{name}_line"), &line);
        rows.check(name, line == want, format!("got {line:?}"));
        rows.check(&format!("{name}_no_stream"), h.event("started").is_none() && h.frames.is_empty(), "a stream started");
        h.send(json!({"op": "shutdown"}));
        let exited = wait_exit(&mut h, Duration::from_secs(4));
        rows.check(&format!("{name}_exit"), exited, "the helper did not exit");
    }
}

fn wait_exit(h: &mut Helper, d: Duration) -> bool {
    let end = Instant::now() + d;
    while Instant::now() < end {
        if let Ok(Some(_)) = h.child.try_wait() {
            return true;
        }
        h.pump(Duration::from_millis(25));
    }
    false
}

fn x11_env() -> Vec<(&'static str, &'static str)> {
    vec![("DISPLAY", ":99"), ("XDG_SESSION_TYPE", "x11")]
}

/// Starts the helper on the Xvfb and reads its first answers; the shared opening of the h264 and stills runs.
fn open_helper(rows: &mut Rows, bin: &str, encoder: &str) -> (Helper, Value) {
    let mut h = Helper::spawn(bin, &x11_env());
    h.wait_for(Duration::from_secs(5), |h| h.event("ready").is_some());
    let ready = h.event("ready").cloned().unwrap_or(Value::Null);
    rows.check("ready", ready["version"] == 1 && ready["pid"].as_u64().unwrap_or(0) > 0, format!("{ready}"));
    rows.row("ready_video", &ready["video"]);
    rows.check("ready_video_encoder", ready["video"]["encoder"] == encoder && ready["video"]["vaapiH264"].is_boolean(), format!("{}", ready["video"]));
    let note = ready["video"]["note"].as_str().unwrap_or("");
    if encoder == "stills" {
        rows.check("ready_video_note", note == "install libopenh264-7 for smooth video", format!("{note:?}"));
    } else {
        rows.check("ready_video_no_note", ready["video"].get("note").is_none(), format!("{}", ready["video"]));
    }
    rows.check("ready_says_the_clipboard", ready["clipboard"] == true, format!("{ready}"));
    rows.check("ready_has_no_responsible", ready.get("responsible").is_none(), format!("{ready}"));
    h.send(json!({"op": "displays"}));
    h.wait_for(Duration::from_secs(5), |h| h.event("displays").is_some());
    let d = h.event("displays").cloned().unwrap_or(Value::Null);
    let first = d["displays"][0].clone();
    rows.row("displays", format!("{}x{}", first["pixelWidth"], first["pixelHeight"]));
    rows.check("displays_1920x1080", first["pixelWidth"] == 1920 && first["pixelHeight"] == 1080 && first["main"] == true, format!("{first}"));
    rows.row("display_count", d["displays"].as_array().map_or(0, Vec::len));
    h.send(json!({"op": "permissions"}));
    h.wait_for(Duration::from_secs(3), |h| h.event("permissions").is_some());
    let p = h.event("permissions").cloned().unwrap_or(Value::Null);
    rows.check("permissions_true_true", p["screenRecording"] == true && p["accessibility"] == true, format!("{p}"));
    h.events.retain(|e| e["ev"] != "permissions");
    h.send(json!({"op": "ask"}));
    h.wait_for(Duration::from_secs(3), |h| h.event("permissions").is_some());
    let p = h.event("permissions").cloned().unwrap_or(Value::Null);
    rows.check("ask_true_true", p["screenRecording"] == true && p["accessibility"] == true, format!("{p}"));
    h.send(json!({"op": "encoders"}));
    h.wait_for(Duration::from_secs(3), |h| h.event("encoders").is_some());
    let ids: Vec<String> = h.event("encoders").map(|e| e["encoders"].as_array().cloned().unwrap_or_default().iter().filter_map(|x| x["id"].as_str().map(str::to_string)).collect()).unwrap_or_default();
    rows.row("encoders", ids.join(","));
    (h, first)
}

fn h264(rows: &mut Rows, bin: &str) {
    let mut screen = Screen::open();
    let (mut h, _display) = open_helper(rows, bin, "openh264");
    rows.check("encoders_has_openh264", h.event("encoders").is_some_and(|e| e["encoders"].to_string().contains("openh264")), "openh264 is not listed");

    // A window of our own for the input rows, at 100,100.
    let win = screen.conn.generate_id().unwrap();
    screen
        .conn
        .create_window(
            0,
            win,
            screen.root,
            100,
            100,
            400,
            300,
            0,
            WindowClass::INPUT_OUTPUT,
            0,
            &CreateWindowAux::new().background_pixel(0xffffff).event_mask(EventMask::KEY_PRESS | EventMask::KEY_RELEASE | EventMask::BUTTON_PRESS | EventMask::BUTTON_RELEASE),
        )
        .unwrap();
    screen.conn.map_window(win).unwrap();
    screen.conn.flush().unwrap();
    screen.conn.get_input_focus().unwrap().reply().unwrap();
    screen.conn.set_input_focus(InputFocus::NONE, win, 0u32).unwrap();
    screen.conn.get_input_focus().unwrap().reply().unwrap();

    // Input is refused while nothing is watched.
    h.send(json!({"op": "input", "kind": "move", "x": 10, "y": 10}));
    h.wait_for(Duration::from_secs(2), |h| h.event("error").is_some());
    rows.check("input_refused_without_a_watch", first_error(&h).contains("only while a screen is being watched"), format!("{:?}", first_error(&h)));
    h.events.clear();

    h.send(json!({"op": "start", "display": 0, "maxKbps": 4000, "fps": 30, "window": 4, "maxWidth": 1280}));
    h.wait_for(Duration::from_secs(10), |h| h.event("started").is_some() && h.config().is_some() && h.frame_count() >= 1);
    let started = h.event("started").cloned().unwrap_or(Value::Null);
    rows.row("started", format!("{}x{} codec={} encoder={} hardware={}", started["width"], started["height"], started["codec"], started["encoder"], started["hardware"]));
    rows.check("started_h264_openh264_1280x720", started["codec"] == "h264" && started["encoder"] == "openh264" && started["width"] == 1280 && started["height"] == 720, format!("{started}"));
    let cfg = h.config().unwrap_or(Value::Null);
    rows.row("config", &cfg);
    let cs = cfg["codecString"].as_str().unwrap_or("").to_string();
    rows.check("config_codec_string", cs.starts_with("avc1.") && cs.len() == 11, &cs);
    let first_frame = h.frames.iter().find(|f| f.kind == KIND_FRAME).cloned();
    rows.check("config_comes_before_the_first_frame", h.frames.first().is_some_and(|f| f.kind == KIND_CONFIG), "the first frame is not the config");
    if let Some(f) = &first_frame {
        let types = nal_types(&f.payload);
        rows.row("first_frame_nals", format!("{types:?}"));
        rows.check("first_frame_keyframe_with_sps_pps", f.key && types.starts_with(&[7, 8]) && types.contains(&5), format!("key={} nals={types:?}", f.key));
        ffmpeg_decode(rows, &f.payload, 1280, 720);
    } else {
        rows.check("first_frame_keyframe_with_sps_pps", false, "no frame came");
    }

    // Damage drives frames.
    let before = h.frame_count();
    screen.churn(&mut h, Duration::from_secs(2), 6);
    let got = h.frame_count() - before;
    rows.row("damage_frames_in_2s", got);
    rows.check("damage_drives_frames", got >= 10, format!("{got} frames"));

    // A still screen costs nothing.
    h.pump(Duration::from_millis(1200));
    let before = h.frame_count();
    h.pump(Duration::from_millis(2500));
    let still = h.frame_count() - before;
    rows.row("still_screen_frames_in_2.5s", still);
    rows.check("still_screen_costs_nothing", still == 0, format!("{still} frames"));
    let cursor_seen = h.event("cursor").is_some() && h.event("cursorShape").is_some();
    rows.check("cursor_events_seen", cursor_seen, "no cursor or cursorShape event");
    if let Some(c) = h.event("cursorShape") {
        rows.row("cursor_shape", format!("hotspot={} png_bytes={}", c["hotspot"], c["png"].as_str().map_or(0, str::len)));
    }

    // need_key gives an IDR (on a still screen: the last picture is made again as a keyframe).
    let last_ts = h.frames.iter().rev().find(|f| f.kind == KIND_FRAME).map_or(0, |f| f.timestamp_us);
    let n = h.frames.len();
    h.send(json!({"op": "ack", "timestamp": last_ts, "needKeyframe": true}));
    h.wait_for(Duration::from_secs(3), |h| h.frames[n..].iter().any(|f| f.kind == KIND_FRAME));
    let idr = h.frames[n..].iter().find(|f| f.kind == KIND_FRAME).cloned();
    let types = idr.as_ref().map(|f| nal_types(&f.payload)).unwrap_or_default();
    rows.check("need_key_gives_an_idr", idr.as_ref().is_some_and(|f| f.key) && types.contains(&5) && types.starts_with(&[7, 8]), format!("nals={types:?}"));
    let n = h.frames.len();
    h.send(json!({"op": "keyframe"}));
    h.wait_for(Duration::from_secs(3), |h| h.frames[n..].iter().any(|f| f.kind == KIND_FRAME));
    let idr = h.frames[n..].iter().find(|f| f.kind == KIND_FRAME).cloned();
    rows.check("keyframe_op_gives_an_idr", idr.as_ref().is_some_and(|f| f.key && nal_types(&f.payload).contains(&5)), "no keyframe");

    // set_max lowers the bytes.
    screen.churn(&mut h, Duration::from_millis(1500), 6);
    let (b0, f0) = (h.frame_bytes(), h.frame_count());
    screen.churn(&mut h, Duration::from_secs(2), 6);
    let high = h.frame_bytes() - b0;
    rows.row("bytes_at_4000kbps_in_2s", high);
    rows.row("frames_at_4000kbps_in_2s", h.frame_count() - f0);
    // The churn is incompressible noise: at 400 kbps libopenh264's rate control skips frames (its Ok(None), counted as `busy`) until
    // its budget recovers, so the low rate is measured over 6 s and must still send frames (a stalled stream fails), and the two are
    // compared as rates (bytes per second).
    let high_frames = h.frame_count() - f0;
    h.send(json!({"op": "bitrate", "kbps": 400}));
    screen.churn(&mut h, Duration::from_secs(3), 6);
    let (b1, f1) = (h.frame_bytes(), h.frame_count());
    screen.churn(&mut h, Duration::from_secs(6), 6);
    let low = h.frame_bytes() - b1;
    let low_frames = h.frame_count() - f1;
    rows.row("bytes_at_400kbps_in_6s", low);
    rows.row("frames_at_400kbps_in_6s", low_frames);
    let (high_rate, low_rate) = (high / 2, low / 6);
    rows.check(
        "set_max_lowers_the_bytes",
        high > 0 && high_frames > 0 && low > 0 && low_frames > 0 && low_rate * 10 < high_rate * 6,
        format!("{low_rate} bytes/s ({low_frames} frames) at 400 against {high_rate} bytes/s ({high_frames} frames) at 4000"),
    );
    h.send(json!({"op": "stats"}));
    h.pump(Duration::from_millis(300));
    let stats = h.events.iter().rev().find(|e| e["ev"] == "stats").cloned().unwrap_or(Value::Null);
    rows.row("stats", &stats);
    rows.check("stats_max_kbps_400", stats["maxKbps"] == 400 && stats["sent"].as_u64().unwrap_or(0) > 0, format!("{stats}"));

    low_rate_ordinary_content(rows, &mut screen, &mut h);

    input_rows(rows, &screen, &mut h);
    clipboard_rows(rows, &mut h);

    // Held at the stop, let go by it.
    h.send(json!({"op": "input", "kind": "keyDown", "code": 0, "flags": []}));
    h.send(json!({"op": "input", "kind": "move", "x": 200, "y": 150}));
    h.send(json!({"op": "input", "kind": "down", "button": "left", "x": 200, "y": 150, "clicks": 1}));
    h.pump(Duration::from_millis(400));
    let held = held_state(&screen);
    rows.check("held_before_stop", held == (true, true), format!("key38={} button1={}", held.0, held.1));
    h.send(json!({"op": "stop"}));
    h.wait_for(Duration::from_secs(5), |h| h.event("stopped").is_some());
    h.pump(Duration::from_millis(200));
    let stopped = h.events.iter().rev().find(|e| e["ev"] == "stopped").cloned().unwrap_or(Value::Null);
    rows.check("stopped_requested", stopped["reason"] == "requested", format!("{stopped}"));
    let ended = h.frames.iter().rev().find(|f| f.kind == KIND_ENDED).and_then(|f| serde_json::from_slice::<Value>(&f.payload).ok());
    rows.check("ended_frame_reason_stopped", ended.as_ref().is_some_and(|e| e["reason"] == "stopped"), format!("{ended:?}"));
    let held = held_state(&screen);
    rows.check("nothing_held_after_stop", held == (false, false), format!("key38={} button1={}", held.0, held.1));
    h.events.clear();
    h.send(json!({"op": "input", "kind": "move", "x": 5, "y": 5}));
    h.wait_for(Duration::from_secs(2), |h| h.event("error").is_some());
    rows.check("input_refused_after_stop", first_error(&h).contains("only while a screen is being watched"), format!("{:?}", first_error(&h)));
    h.send(json!({"op": "shutdown"}));
    let exited = wait_exit(&mut h, Duration::from_secs(4));
    rows.check("exit_on_shutdown", exited, "the helper did not exit");
    rows.check("clipboard_a_paste_stays_when_the_helper_ends", xclip_out("UTF8_STRING") == PASTED.as_bytes(), "it is gone");

    held_across_shutdown(rows, bin, &screen);
    low_rate_fresh(rows, bin, &mut screen);
    stale_picture(rows, bin, &mut screen);
}

const PASTED: &str = "pasted from there, žlutý 🐎";

/// What another program (xclip) gets from the clipboard as `target`.
fn xclip_out(target: &str) -> Vec<u8> {
    Command::new("timeout").args(["5", "xclip", "-o", "-selection", "clipboard", "-t", target]).output().map(|o| o.stdout).unwrap_or_default()
}

/// Another program copies something: xclip leaves a process of its own that gives it.
fn xclip_in(target: &str, bytes: &[u8]) {
    use std::io::Write;
    let mut p = Command::new("xclip").args(["-i", "-selection", "clipboard", "-t", target]).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().expect("xclip starts");
    p.stdin.take().unwrap().write_all(bytes).unwrap();
    let _ = p.wait();
}

/// The clipboard both ways while a stream runs, with another program at the other end.
fn clipboard_rows(rows: &mut Rows, h: &mut Helper) {
    use moss_screen_core::clip::base64_decode;
    use moss_screen_core::pictures::{base64_encode, png_encode, Image, PixelFormat};
    let copied = |rows: &mut Rows, h: &mut Helper, name: &str, target: &str, bytes: &[u8], kind: &str| {
        h.events.clear();
        xclip_in(target, bytes);
        h.wait_for(Duration::from_secs(3), |h| h.event("clipboardChanged").is_some());
        let changed = h.event("clipboardChanged").is_some();
        h.send(json!({"op": "clipboardRead"}));
        h.wait_for(Duration::from_secs(5), |h| h.event("clipboard").is_some());
        let c = h.event("clipboard").cloned().unwrap_or(Value::Null);
        let same = c["type"] == kind && c["data"].as_str().and_then(base64_decode).is_some_and(|d| d == bytes);
        rows.check(name, changed && same, format!("changed={changed} type={} none={}", c["type"], c["none"]));
    };
    let pasted = |rows: &mut Rows, h: &mut Helper, name: &str, target: &str, bytes: &[u8], kind: &str| {
        h.events.clear();
        h.send(json!({"op": "clipboard", "type": kind, "data": base64_encode(bytes)}));
        h.pump(Duration::from_millis(1500));
        let there = xclip_out(target);
        rows.check(name, there == bytes, format!("{} bytes of {}, error {:?}", there.len(), bytes.len(), first_error(h)));
        rows.check(&format!("{name}_and_is_no_change"), h.event("clipboardChanged").is_none(), "its own paste was said to be a change");
    };
    let large: String = (0..150_000).map(|i| format!("{i} ")).collect();
    let noise: Vec<u8> = { let mut r = Rng(7); (0..200 * 150 * 4 / 8).flat_map(|_| r.next_u64().to_le_bytes()).collect() };
    let png = png_encode(&Image::tight(200, 150, PixelFormat::Rgba, &noise)).unwrap();
    copied(rows, h, "clipboard_a_copied_text_is_read", "UTF8_STRING", "copied here, žluť".as_bytes(), "text");
    copied(rows, h, "clipboard_a_large_copied_text_is_read", "UTF8_STRING", large.as_bytes(), "text");
    copied(rows, h, "clipboard_a_copied_picture_is_read", "image/png", &png, "png");
    h.events.clear();
    xclip_in("text/uri-list", b"file:///tmp/a\r\n");
    h.send(json!({"op": "clipboardRead"}));
    h.wait_for(Duration::from_secs(5), |h| h.event("clipboard").is_some());
    rows.check("clipboard_files_are_not_read", h.event("clipboard").is_some_and(|c| c["none"] == "files" && c.get("data").is_none()), format!("{:?}", h.event("clipboard")));
    pasted(rows, h, "clipboard_a_large_pasted_text_is_there", "UTF8_STRING", large.as_bytes(), "text");
    pasted(rows, h, "clipboard_a_pasted_picture_is_there", "image/png", &png, "png");
    pasted(rows, h, "clipboard_a_pasted_text_is_there", "UTF8_STRING", PASTED.as_bytes(), "text");
    h.events.clear();
}

/// Repaints the screen with solid colour blocks 5 times a second while the helper's messages are read (what a desktop's windows,
/// menus and text changing do).
struct Painter {
    step: usize,
    next: Instant,
}

impl Painter {
    fn new() -> Painter {
        Painter { step: 0, next: Instant::now() }
    }

    fn run(&mut self, h: &mut Helper, screen: &mut Screen, d: Duration) {
        let end = Instant::now() + d;
        while Instant::now() < end {
            if Instant::now() >= self.next {
                screen.repaint(self.step);
                self.step += 1;
                self.next += Duration::from_millis(200);
            }
            h.pump(Duration::from_millis(10));
        }
    }
}

/// Ordinary content at the low rate, 400 kbps, acknowledged as a viewer does. A strict budget makes a large frame cost silence (a 228 KB
/// frame is 4.5 s of 400 kbps), so the stream is judged from the helper's own frame timestamps in two parts:
///   1. no dry spell is longer than the debt: from the last frame before the content phase to the end, the silence after every frame is
///      at most the time that frame's bytes need at the budget plus 1 s. The first one (the wait for the first picture of the new content)
///      and the longest one are printed with their frame's size;
///   2. once the first frame's own debt is paid, 8 one-second slots each carry at least 3 frames: with 5 changes a second, more than half
///      of them, so a frame lost to the pacer or to timing at a slot's edge is allowed and a trickle is not.
fn ordinary_steady(rows: &mut Rows, h: &mut Helper, screen: &mut Screen, prefix: &str, check: &str, kbps: u64) {
    const SLOTS: usize = 8;
    const MIN_FRAMES_PER_SLOT: usize = 3;
    let debt_s = |bytes: usize| bytes as f64 * 8.0 / (kbps as f64 * 1000.0);
    let n0 = h.frames.len();
    let mut painter = Painter::new();
    let give_up = Instant::now() + Duration::from_secs(30);
    while Instant::now() < give_up && !h.frames[n0..].iter().any(|f| f.kind == KIND_FRAME) {
        painter.run(h, screen, Duration::from_millis(100));
    }
    let Some(first_idx) = h.frames[n0..].iter().position(|f| f.kind == KIND_FRAME).map(|i| n0 + i) else {
        rows.row(&format!("{prefix}_dry_after_frame_s"), "never (no frame in 30 s)");
        rows.check(check, false, "no frame came in 30 s of changing content");
        return;
    };
    let first_bytes = h.frames[first_idx].payload.len();
    // The first frame's debt, then the 8 slots, then a little for the last frame to arrive.
    painter.run(h, screen, Duration::from_secs_f64(debt_s(first_bytes) + SLOTS as f64 + 0.5));
    let all: Vec<(i64, usize)> = {
        let before = h.frames[..first_idx].iter().rev().find(|f| f.kind == KIND_FRAME);
        before.into_iter().chain(h.frames[first_idx..].iter().filter(|f| f.kind == KIND_FRAME)).map(|f| (f.timestamp_us, f.payload.len())).collect()
    };
    let has_before = first_idx > 0 && h.frames[..first_idx].iter().any(|f| f.kind == KIND_FRAME);
    // (silence after the frame in seconds, the frame's bytes, what the budget allows)
    let gaps: Vec<(f64, usize, f64)> = all.windows(2).map(|w| ((w[1].0 - w[0].0) as f64 / 1e6, w[0].1, debt_s(w[0].1) + 1.0)).collect();
    if has_before {
        let (g, n, allowed) = gaps[0];
        rows.row(&format!("{prefix}_dry_after_frame_s"), format!("{g:.2}"));
        rows.row(&format!("{prefix}_dry_after_frame_bytes"), n);
        rows.row(&format!("{prefix}_dry_allowed_s"), format!("{allowed:.2}"));
    }
    let longest = gaps.iter().copied().fold((0.0, 0usize, 0.0), |m, g| if g.0 > m.0 { g } else { m });
    rows.row(&format!("{prefix}_longest_dry_s"), format!("{:.2} after a {} byte frame (the budget allows {:.2} s)", longest.0, longest.1, longest.2));
    let over: Vec<String> = gaps.iter().filter(|g| g.0 > g.2).map(|g| format!("{:.2} s after {} bytes (allows {:.2} s)", g.0, g.1, g.2)).collect();
    rows.check(&format!("{prefix}_dry_spells_within_the_debt"), over.is_empty(), format!("{over:?}"));
    let start = h.frames[first_idx].timestamp_us + (debt_s(first_bytes) * 1e6) as i64;
    let mut per_slot = [(0usize, 0usize); SLOTS];
    for f in h.frames[first_idx..].iter().filter(|f| f.kind == KIND_FRAME) {
        let at = f.timestamp_us - start;
        if at >= 0 && ((at / 1_000_000) as usize) < SLOTS {
            let slot = (at / 1_000_000) as usize;
            per_slot[slot].0 += 1;
            per_slot[slot].1 += f.payload.len();
        }
    }
    let frames: Vec<usize> = per_slot.iter().map(|s| s.0).collect();
    rows.row(&format!("{prefix}_frames_per_second_at_{kbps}kbps"), format!("{frames:?}"));
    rows.row(&format!("{prefix}_bytes_per_second_at_{kbps}kbps"), format!("{:?}", per_slot.iter().map(|s| s.1).collect::<Vec<_>>()));
    let min = frames.iter().copied().min().unwrap_or(0);
    rows.check(check, min >= MIN_FRAMES_PER_SLOT, format!("frames in each second after the first frame's debt {frames:?}; every second needs at least {MIN_FRAMES_PER_SLOT} with 5 changes a second"));
}

/// The phase right after the noise above, on the same helper.
fn low_rate_ordinary_content(rows: &mut Rows, screen: &mut Screen, h: &mut Helper) {
    ordinary_steady(rows, h, screen, "ordinary", "low_rate_ordinary_content_is_steady", 400);
}

/// A key held when `shutdown` arrives (not `stop`) is let go of before the helper exits: a second helper is started, watches,
/// holds key 38, is told to shut down, and the X server is asked what is down.
fn held_across_shutdown(rows: &mut Rows, bin: &str, screen: &Screen) {
    let mut h = Helper::spawn(bin, &x11_env());
    h.wait_for(Duration::from_secs(5), |h| h.event("ready").is_some());
    rows.check("shutdown_run_ready", h.event("ready").is_some(), "no ready");
    h.send(json!({"op": "start", "display": 0, "maxKbps": 2000, "fps": 30, "window": 4, "maxWidth": 1280}));
    h.wait_for(Duration::from_secs(10), |h| h.event("started").is_some());
    rows.check("shutdown_run_started", h.event("started").is_some(), "no started");
    h.send(json!({"op": "input", "kind": "keyDown", "code": 0, "flags": []}));
    h.send(json!({"op": "input", "kind": "move", "x": 300, "y": 200}));
    h.send(json!({"op": "input", "kind": "down", "button": "left", "x": 300, "y": 200, "clicks": 1}));
    h.pump(Duration::from_millis(400));
    let held = held_state(screen);
    rows.check("held_before_shutdown", held == (true, true), format!("key38={} button1={}", held.0, held.1));
    h.send(json!({"op": "shutdown"}));
    let exited = wait_exit(&mut h, Duration::from_secs(4));
    rows.check("shutdown_run_exit", exited, "the helper did not exit");
    let held = held_state(screen);
    rows.check("nothing_held_after_shutdown", held == (false, false), format!("key38={} button1={}", held.0, held.1));
}

/// (key 38 down, button 1 down), as the X server sees them.
fn held_state(screen: &Screen) -> (bool, bool) {
    let keys = screen.conn.query_keymap().unwrap().reply().unwrap().keys;
    let k = keys[38 / 8] & (1 << (38 % 8)) != 0;
    let p = screen.conn.query_pointer(screen.root).unwrap().reply().unwrap();
    (k, u16::from(p.mask) & 0x100 != 0)
}

fn drain_x(screen: &Screen) -> Vec<Event> {
    let mut v = Vec::new();
    while let Ok(Some(e)) = screen.conn.poll_for_event() {
        v.push(e);
    }
    v
}

fn keysym_of(screen: &Screen, keycode: u8, state: u16) -> u32 {
    let r = screen.conn.get_keyboard_mapping(keycode, 1).unwrap().reply().unwrap();
    let per = usize::from(r.keysyms_per_keycode);
    let col0 = r.keysyms.first().copied().unwrap_or(0);
    let col1 = if per > 1 { r.keysyms[1] } else { 0 };
    if state & 1 != 0 && col1 != 0 {
        col1
    } else {
        col0
    }
}

fn input_rows(rows: &mut Rows, screen: &Screen, h: &mut Helper) {
    let _ = drain_x(screen);
    // A click inside the window at global 200,150: the window is at 100,100, so it reads back at 100,50.
    h.send(json!({"op": "input", "kind": "move", "x": 200, "y": 150}));
    h.send(json!({"op": "input", "kind": "down", "button": "left", "x": 200, "y": 150, "clicks": 1}));
    h.send(json!({"op": "input", "kind": "up", "button": "left", "x": 200, "y": 150, "clicks": 1}));
    h.pump(Duration::from_millis(500));
    let ev = drain_x(screen);
    let press = ev.iter().find_map(|e| if let Event::ButtonPress(b) = e { Some((b.event_x, b.event_y, b.detail)) } else { None });
    let release = ev.iter().any(|e| matches!(e, Event::ButtonRelease(_)));
    rows.row("xtest_click_position", press.map_or("none".to_string(), |p| format!("{},{}", p.0, p.1)));
    rows.check("xtest_click_received", press.is_some_and(|p| p.0 == 100 && p.1 == 50 && p.2 == 1) && release, format!("{press:?} release={release}"));
    let pos = screen.conn.query_pointer(screen.root).unwrap().reply().unwrap();
    rows.check("xtest_pointer_at_200_150", (pos.root_x, pos.root_y) == (200, 150), format!("{},{}", pos.root_x, pos.root_y));

    // A key: kVK_ANSI_A (0) is evdev KEY_A (30), X keycode 38.
    h.send(json!({"op": "input", "kind": "keyDown", "code": 0, "flags": []}));
    h.send(json!({"op": "input", "kind": "keyUp", "code": 0, "flags": []}));
    h.pump(Duration::from_millis(400));
    let ev = drain_x(screen);
    let down = ev.iter().any(|e| matches!(e, Event::KeyPress(k) if k.detail == 38));
    let up = ev.iter().any(|e| matches!(e, Event::KeyRelease(k) if k.detail == 38));
    rows.check("xtest_key_a", down && up, format!("down={down} up={up}"));

    // Command is Super (evdev 125, X 133); Control with a key.
    h.send(json!({"op": "input", "kind": "keyDown", "code": 8, "flags": ["control", "command"]}));
    h.send(json!({"op": "input", "kind": "keyUp", "code": 8, "flags": ["control", "command"]}));
    h.pump(Duration::from_millis(400));
    let ev = drain_x(screen);
    let c_state = ev.iter().find_map(|e| if let Event::KeyPress(k) = e { (k.detail == 54).then(|| u16::from(k.state)) } else { None });
    let super_down = ev.iter().any(|e| matches!(e, Event::KeyPress(k) if k.detail == 133));
    let ctrl_down = ev.iter().any(|e| matches!(e, Event::KeyPress(k) if k.detail == 37));
    rows.check("xtest_control_flag", ctrl_down && c_state.is_some_and(|s| s & 4 != 0), format!("ctrl={ctrl_down} state={c_state:?}"));
    rows.check("command_is_super", super_down && c_state.is_some_and(|s| s & 0x40 != 0), format!("super={super_down} state={c_state:?}"));
    let keys = screen.conn.query_keymap().unwrap().reply().unwrap().keys;
    rows.check("flag_keys_released_with_the_key", keys[37 / 8] & (1 << (37 % 8)) == 0 && keys[133 / 8] & (1 << (133 % 8)) == 0, "a modifier is still down");

    // Text, with a character the keyboard has no key for.
    h.send(json!({"op": "input", "kind": "text", "text": "Hi!é"}));
    let end = Instant::now() + Duration::from_millis(1200);
    let mut typed = String::new();
    while Instant::now() < end {
        h.pump(Duration::from_millis(30));
        for e in drain_x(screen) {
            if let Event::KeyPress(k) = e {
                let ks = keysym_of(screen, k.detail, u16::from(k.state));
                if ks == 0xffe1 || ks == 0 {
                    continue;
                }
                if let Some(c) = char::from_u32(if ks >= 0x0100_0000 { ks - 0x0100_0000 } else { ks }) {
                    typed.push(c);
                }
            }
        }
    }
    rows.row("xtest_text", &typed);
    rows.check("xtest_text_typed", typed == "Hi!é", format!("{typed:?}"));
    // The spare key goes back.
    std::thread::sleep(Duration::from_millis(500));
    let all = screen.conn.get_keyboard_mapping(screen.conn.setup().min_keycode, screen.conn.setup().max_keycode - screen.conn.setup().min_keycode + 1).unwrap().reply().unwrap();
    rows.check("text_remap_put_back", !all.keysyms.contains(&0xe9), "the borrowed keycode still holds é");
}

fn jpeg_size(b: &[u8]) -> Option<(u32, u32)> {
    if b.len() < 4 || b[0] != 0xff || b[1] != 0xd8 {
        return None;
    }
    let mut i = 2;
    while i + 9 < b.len() {
        if b[i] != 0xff {
            i += 1;
            continue;
        }
        let m = b[i + 1];
        if m == 0xc0 || m == 0xc2 {
            let h = (u32::from(b[i + 5]) << 8) | u32::from(b[i + 6]);
            let w = (u32::from(b[i + 7]) << 8) | u32::from(b[i + 8]);
            return Some((w, h));
        }
        if m == 0xd8 || m == 0x01 || (0xd0..=0xd7).contains(&m) || m == 0xff {
            i += if m == 0xff { 1 } else { 2 };
            continue;
        }
        let len = (usize::from(b[i + 2]) << 8) | usize::from(b[i + 3]);
        i += 2 + len;
    }
    None
}

fn stills(rows: &mut Rows, bin: &str) {
    let mut screen = Screen::open();
    let (mut h, _display) = open_helper(rows, bin, "stills");
    rows.check("encoders_empty_without_openh264", h.event("encoders").is_some_and(|e| e["encoders"].as_array().is_some_and(Vec::is_empty)), "an encoder is still listed");
    h.events.clear();
    h.send(json!({"op": "start", "display": 0, "maxKbps": 4000, "fps": 60, "window": 4}));
    h.wait_for(Duration::from_secs(10), |h| h.event("started").is_some() && h.config().is_some() && h.frame_count() >= 1);
    let started = h.event("started").cloned().unwrap_or(Value::Null);
    rows.row("stills_started", format!("{}x{} codec={} encoder={}", started["width"], started["height"], started["codec"], started["encoder"]));
    rows.check("stills_at_half_size", started["codec"] == "jpeg" && started["width"] == 960 && started["height"] == 540, format!("{started}"));
    h.wait_for(Duration::from_secs(2), |h| h.event("error").is_some());
    let line = first_error(&h);
    rows.row("stills_line", &line);
    rows.check("stills_line_says_why", line.contains("no H.264 encoder") && line.contains("still pictures"), format!("{line:?}"));
    rows.check("stills_line_names_the_package", line.contains("install libopenh264-7 for smooth video"), format!("{line:?}"));
    let cfg = h.config().unwrap_or(Value::Null);
    rows.check("stills_config_jpeg", cfg["codec"] == "jpeg" && cfg["width"] == 960 && cfg["height"] == 540 && cfg["codecString"] == "jpeg", format!("{cfg}"));
    let first = h.frames.iter().find(|f| f.kind == KIND_FRAME).cloned();
    let size = first.as_ref().and_then(|f| jpeg_size(&f.payload));
    rows.row("stills_first_picture", size.map_or("none".to_string(), |s| format!("{}x{} {} bytes", s.0, s.1, first.as_ref().map_or(0, |f| f.payload.len()))));
    rows.check("stills_picture_is_a_960x540_jpeg_keyframe", size == Some((960, 540)) && first.as_ref().is_some_and(|f| f.key), format!("{size:?}"));
    let before = h.frame_count();
    screen.churn(&mut h, Duration::from_secs(3), 2);
    let n = h.frame_count() - before;
    rows.row("stills_pictures_in_3s", n);
    rows.check("stills_rate_up_to_10_a_second", (3..=33).contains(&n), format!("{n} pictures"));
    h.send(json!({"op": "stop"}));
    h.wait_for(Duration::from_secs(5), |h| h.event("stopped").is_some());
    h.pump(Duration::from_millis(200));
    let ended = h.frames.iter().rev().find(|f| f.kind == KIND_ENDED).and_then(|f| serde_json::from_slice::<Value>(&f.payload).ok());
    rows.check("stills_ended_frame_reason_stopped", ended.as_ref().is_some_and(|e| e["reason"] == "stopped"), format!("{ended:?}"));
    h.send(json!({"op": "shutdown"}));
    let exited = wait_exit(&mut h, Duration::from_secs(4));
    rows.check("stills_exit_on_shutdown", exited, "the helper did not exit");
}

/// The same judgement on a helper that starts at 400 kbps with no noise before it.
fn low_rate_fresh(rows: &mut Rows, bin: &str, screen: &mut Screen) {
    let mut h = Helper::spawn(bin, &x11_env());
    h.wait_for(Duration::from_secs(5), |h| h.event("ready").is_some());
    h.send(json!({"op": "start", "display": 0, "maxKbps": 400, "fps": 30, "window": 4, "maxWidth": 1280}));
    h.wait_for(Duration::from_secs(10), |h| h.event("started").is_some() && h.config().is_some() && h.frame_count() >= 1);
    rows.check("fresh_run_started", h.event("started").is_some() && h.frame_count() >= 1, "no started or no first picture");
    ordinary_steady(rows, &mut h, screen, "ordinary_fresh", "low_rate_ordinary_content_fresh_is_steady", 400);
    h.send(json!({"op": "shutdown"}));
    wait_exit(&mut h, Duration::from_secs(4));
}

/// The last decoded picture of a stream, as luma (ffmpeg decodes every frame; the last one is kept).
fn decode_last_luma(frames: &[Vec<u8>], w: usize, h: usize) -> Option<Vec<u8>> {
    let dir = std::env::temp_dir().join(format!("moss-screen-harness-stale-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let (file, raw) = (dir.join("all.h264"), dir.join("all.gray"));
    std::fs::write(&file, frames.concat()).ok()?;
    let ok = Command::new("ffmpeg").args(["-v", "error", "-y", "-f", "h264", "-i"]).arg(&file).args(["-f", "rawvideo", "-pix_fmt", "gray"]).arg(&raw).status().map(|s| s.success()).unwrap_or(false);
    let gray = std::fs::read(&raw).unwrap_or_default();
    let _ = std::fs::remove_dir_all(&dir);
    (ok && gray.len() >= w * h && gray.len().is_multiple_of(w * h)).then(|| gray[gray.len() - w * h..].to_vec())
}

/// One change and then nothing: the viewer's last picture must be the last screen within 2 s after the debt of the frame before it is
/// paid, also when that change met an encoder that was still paying it off (and skipped it). The screen is black, a helper starts at 400 kbps, a little noise is drawn and, as soon as
/// its frame has gone out, the whole screen is filled white and left alone. The decoded last picture must be white (uniform and bright),
/// not the dark one before it. The encoder's skip count (`busy` in the stats) is printed: the row means most when it is above 0.
fn stale_picture(rows: &mut Rows, bin: &str, screen: &mut Screen) {
    let busy = |h: &mut Helper| -> u64 {
        h.events.retain(|e| e["ev"] != "stats");
        h.send(json!({"op": "stats"}));
        h.wait_for(Duration::from_secs(2), |h| h.events.iter().any(|e| e["ev"] == "stats"));
        h.events.iter().rev().find(|e| e["ev"] == "stats").and_then(|e| e["busy"].as_u64()).unwrap_or(0)
    };
    screen.conn.change_window_attributes(screen.root, &ChangeWindowAttributesAux::new().background_pixel(0)).unwrap();
    screen.conn.clear_area(false, screen.root, 0, 0, 0, 0).unwrap();
    screen.conn.flush().unwrap();
    let mut h = Helper::spawn(bin, &x11_env());
    h.wait_for(Duration::from_secs(5), |h| h.event("ready").is_some());
    h.send(json!({"op": "start", "display": 0, "maxKbps": 400, "fps": 30, "window": 4, "maxWidth": 1280}));
    h.wait_for(Duration::from_secs(10), |h| h.event("started").is_some() && h.config().is_some() && h.frame_count() >= 1);
    h.pump(Duration::from_millis(1500));
    let busy_before = busy(&mut h);
    // Noise over about half the screen, until a frame of at least 200 KB has gone out (as in the noise phase): its debt is what the white
    // change meets.
    let mut noise_bytes = 0;
    for _ in 0..4 {
        let n = h.frame_count();
        screen.churn_once(60);
        h.wait_for(Duration::from_secs(4), |h| h.frame_count() > n);
        noise_bytes = h.frames.iter().rev().find(|f| f.kind == KIND_FRAME).map_or(0, |f| f.payload.len());
        if noise_bytes >= 200_000 {
            break;
        }
    }
    // The change under test: the whole screen white, then nothing.
    screen.conn.change_gc(screen.gc, &ChangeGCAux::new().foreground(0xffffff)).unwrap();
    screen.conn.poly_fill_rectangle(screen.root, screen.gc, &[Rectangle { x: 0, y: 0, width: 1920, height: 1080 }]).unwrap();
    screen.conn.flush().unwrap();
    // 2 s after the noise frame's own debt (at the budget) is paid.
    h.pump(Duration::from_secs_f64(noise_bytes as f64 * 8.0 / 400_000.0 + 2.0));
    rows.row("stale_picture_noise_frame_bytes", noise_bytes);
    let busy_after = busy(&mut h);
    let skips = busy_after.saturating_sub(busy_before);
    rows.row("stale_picture_encoder_skips", skips);
    let payloads: Vec<Vec<u8>> = h.frames.iter().filter(|f| f.kind == KIND_FRAME).map(|f| f.payload.clone()).collect();
    let last = decode_last_luma(&payloads, 1280, 720);
    let (mean, spread) = last.as_ref().map_or((0.0, 255), |g| {
        let mean = g.iter().map(|&b| u64::from(b)).sum::<u64>() as f64 / g.len() as f64;
        (mean, g.iter().copied().max().unwrap_or(0) - g.iter().copied().min().unwrap_or(0))
    });
    rows.row("stale_picture_last_decoded_luma", format!("mean={mean:.1} spread={spread}"));
    rows.check(
        "stale_picture_last_decoded_is_the_last_screen",
        skips >= 1 && last.is_some() && mean > 200.0 && spread < 24,
        format!("encoder skips {skips} (the change must have been skipped at least once), mean luma {mean:.1}, spread {spread}"),
    );
    h.send(json!({"op": "shutdown"}));
    wait_exit(&mut h, Duration::from_secs(4));
}
