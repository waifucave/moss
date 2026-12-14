//! Runs only on a CI runner. Starts `moss-screen` as a child with pipes, the way the engine does, on an Xvfb the job started,
//! and prints `[screen] <runner> <row>=<value>` rows. Modes:
//!   screen-harness <moss-screen> h264     the helper's wire, capture, damage, keyframes, bitrate, input and stop (libopenh264 present)
//!   screen-harness <moss-screen> stills   the same start with no H.264 encoder on the system: stills at half size, with the line
//!   screen-harness <moss-screen> session  the Wayland and no-desktop refusals (no X display needed)
//!   screen-harness <moss-screen> rc-probe measures libopenh264's rate control through the crate's own wrapper (no X server, no helper)

#![allow(unused_must_use)]

use moss_screen::encoder::openh264::{open_with, ExtLayout, RC_BITRATE_MODE};
use moss_screen::encoder::H264Encoder;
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
    if args.len() < 3 {
        eprintln!("usage: screen-harness <moss-screen> h264|stills|session");
        std::process::exit(2);
    }
    let mut rows = Rows { runner: std::env::var("SCREEN_RUNNER").unwrap_or_else(|_| "linux".into()), failed: 0 };
    match args[2].as_str() {
        "h264" => h264(&mut rows, &args[1]),
        "stills" => stills(&mut rows, &args[1]),
        "session" => session(&mut rows, &args[1]),
        "rc-probe" => rc_probe(&rows),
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

const WAYLAND_LINE: &str = "watching a Wayland desktop isn't in this version yet";
const NO_DESKTOP_LINE: &str = "no one is signed in to a desktop on this computer";

fn first_error(h: &Helper) -> String {
    h.events.iter().find(|e| e["ev"] == "error").and_then(|e| e["message"].as_str()).unwrap_or("").to_string()
}

fn session(rows: &mut Rows, bin: &str) {
    for (name, env, want) in [
        ("wayland_refusal", vec![("XDG_SESSION_TYPE", "wayland")], WAYLAND_LINE),
        ("wayland_display_refusal", vec![("WAYLAND_DISPLAY", "wayland-0")], WAYLAND_LINE),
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

    held_across_shutdown(rows, bin, &screen);
    low_rate_fresh(rows, bin, &mut screen);
}

/// Ordinary content at the low rate: the screen is repainted 5 times a second with solid blocks of colour (what a desktop's
/// windows, menus and text changing do), at 400 kbps, acknowledged as a viewer does. After 3 s to settle from the noise above, the
/// stream is read for 8 one-second slots and every slot must carry at least 3 frames: with 5 changes a second, 3 is more than half
/// of them, so the stream can lose one to the pacer or to timing at a slot's edge and still be steady, while a stream that only
/// trickles (one frame a second, or none) fails. The frames and bytes of every slot are printed.
fn low_rate_ordinary_content(rows: &mut Rows, screen: &mut Screen, h: &mut Helper) {
    const CHANGES_PER_SECOND: u32 = 5;
    const SLOTS: usize = 8;
    const MIN_FRAMES_PER_SLOT: usize = 3;
    let mut step = 0usize;
    let mut run = |h: &mut Helper, screen: &mut Screen, d: Duration| {
        let end = Instant::now() + d;
        let mut next = Instant::now();
        while Instant::now() < end {
            if Instant::now() >= next {
                screen.repaint(step);
                step += 1;
                next += Duration::from_millis(1000 / u64::from(CHANGES_PER_SECOND));
            }
            h.pump(Duration::from_millis(10));
        }
    };
    run(h, screen, Duration::from_secs(3));
    let mut per_slot: Vec<(usize, usize)> = Vec::new();
    for _ in 0..SLOTS {
        let (f0, b0) = (h.frame_count(), h.frame_bytes());
        run(h, screen, Duration::from_secs(1));
        per_slot.push((h.frame_count() - f0, h.frame_bytes() - b0));
    }
    let frames: Vec<usize> = per_slot.iter().map(|s| s.0).collect();
    let total_frames: usize = frames.iter().sum();
    let total_bytes: usize = per_slot.iter().map(|s| s.1).sum();
    rows.row("ordinary_frames_per_second_at_400kbps", format!("{frames:?}"));
    rows.row("ordinary_bytes_per_second_at_400kbps", format!("{:?}", per_slot.iter().map(|s| s.1).collect::<Vec<_>>()));
    rows.row("ordinary_frames_in_8s_at_400kbps", total_frames);
    rows.row("ordinary_kbps_at_400kbps", total_bytes * 8 / 1000 / SLOTS);
    let min = frames.iter().copied().min().unwrap_or(0);
    rows.check(
        "low_rate_ordinary_content_is_steady",
        frames.len() == SLOTS && min >= MIN_FRAMES_PER_SLOT,
        format!("frames in each second {frames:?}; every second needs at least {MIN_FRAMES_PER_SLOT} with {CHANGES_PER_SECOND} changes a second"),
    );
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

/// The same ordinary content as `low_rate_ordinary_content_is_steady` (solid colour blocks, 5 changes a second, one-second slots),
/// on a helper that starts at 400 kbps with no noise before it: the question the row after the noise phase cannot answer. The
/// threshold is the same, at least 3 frames in each of 8 slots; 2 s are given first for the start-up keyframe.
fn low_rate_fresh(rows: &mut Rows, bin: &str, screen: &mut Screen) {
    const SLOTS: usize = 8;
    let mut h = Helper::spawn(bin, &x11_env());
    h.wait_for(Duration::from_secs(5), |h| h.event("ready").is_some());
    h.send(json!({"op": "start", "display": 0, "maxKbps": 400, "fps": 30, "window": 4, "maxWidth": 1280}));
    h.wait_for(Duration::from_secs(10), |h| h.event("started").is_some() && h.config().is_some());
    rows.check("fresh_run_started", h.event("started").is_some(), "no started");
    let mut step = 0usize;
    let mut run = |h: &mut Helper, screen: &mut Screen, d: Duration| {
        let end = Instant::now() + d;
        let mut next = Instant::now();
        while Instant::now() < end {
            if Instant::now() >= next {
                screen.repaint(step);
                step += 1;
                next += Duration::from_millis(200);
            }
            h.pump(Duration::from_millis(10));
        }
    };
    run(&mut h, screen, Duration::from_secs(2));
    let mut per_slot: Vec<(usize, usize)> = Vec::new();
    for _ in 0..SLOTS {
        let (f0, b0) = (h.frame_count(), h.frame_bytes());
        run(&mut h, screen, Duration::from_secs(1));
        per_slot.push((h.frame_count() - f0, h.frame_bytes() - b0));
    }
    let frames: Vec<usize> = per_slot.iter().map(|s| s.0).collect();
    rows.row("ordinary_fresh_frames_per_second_at_400kbps", format!("{frames:?}"));
    rows.row("ordinary_fresh_bytes_per_second_at_400kbps", format!("{:?}", per_slot.iter().map(|s| s.1).collect::<Vec<_>>()));
    let min = frames.iter().copied().min().unwrap_or(0);
    rows.check("low_rate_ordinary_content_fresh_is_steady", frames.len() == SLOTS && min >= 3, format!("frames in each second {frames:?}; every second needs at least 3 with 5 changes a second"));
    h.send(json!({"op": "shutdown"}));
    wait_exit(&mut h, Duration::from_secs(4));
}

// ---- rc-probe: libopenh264's rate control, measured through the crate's own wrapper, with synthetic pictures and a simulated clock ----

const PW: usize = 1280;
const PH: usize = 720;

/// A 1280x720 I420 picture the probe changes in place: noise patches (what the harness's churn does) or solid colour blocks.
struct Synth {
    buf: Vec<u8>,
    rng: Rng,
}

impl Synth {
    fn new() -> Synth {
        Synth { buf: vec![128u8; PW * PH * 3 / 2], rng: Rng(0x9e37_79b9_7f4a_7c15) }
    }

    fn noise(&mut self, patches: usize) {
        let ysz = PW * PH;
        for _ in 0..patches {
            let x = (self.rng.next_u64() % 1100) as usize & !1;
            let y = (self.rng.next_u64() % 560) as usize & !1;
            for row in 0..128 {
                let at = (y + row) * PW + x;
                for chunk in self.buf[at..at + 128].chunks_mut(8) {
                    let r = self.rng.next_u64().to_le_bytes();
                    let n = chunk.len();
                    chunk.copy_from_slice(&r[..n]);
                }
            }
            for row in 0..64 {
                let at = (y / 2 + row) * (PW / 2) + x / 2;
                for plane in [ysz, ysz + ysz / 4] {
                    for chunk in self.buf[plane + at..plane + at + 64].chunks_mut(8) {
                        let r = self.rng.next_u64().to_le_bytes();
                        let n = chunk.len();
                        chunk.copy_from_slice(&r[..n]);
                    }
                }
            }
        }
    }

    fn fill(&mut self, x: usize, y: usize, w: usize, h: usize, yuv: (u8, u8, u8)) {
        let ysz = PW * PH;
        for row in y..y + h {
            self.buf[row * PW + x..row * PW + x + w].fill(yuv.0);
        }
        for row in y / 2..(y + h) / 2 {
            let at = row * (PW / 2) + x / 2;
            self.buf[ysz + at..ysz + at + w / 2].fill(yuv.1);
            self.buf[ysz + ysz / 4 + at..ysz + ysz / 4 + at + w / 2].fill(yuv.2);
        }
    }

    /// The same two nested blocks the helper rows repaint, taking the next colours of a palette.
    fn repaint(&mut self, step: usize) {
        const PALETTE: [(u8, u8, u8); 6] = [(100, 90, 150), (200, 60, 170), (60, 130, 110), (190, 40, 140), (120, 160, 90), (210, 110, 100)];
        self.fill(160, 120, 960, 540, PALETTE[step % 6]);
        self.fill(400, 260, 480, 260, PALETTE[(step + 3) % 6]);
    }
}

#[derive(Default)]
struct Count {
    skips: usize,
    errors: usize,
}

fn encode_once(enc: &mut Box<dyn H264Encoder>, picture: &[u8], ts_ms: i64, c: &mut Count) -> Option<usize> {
    match enc.encode(picture, false, ts_ms) {
        Ok(Some(f)) => Some(f.annexb.len()),
        Ok(None) => {
            c.skips += 1;
            None
        }
        Err(_) => {
            c.errors += 1;
            None
        }
    }
}

struct Probe {
    name: &'static str,
    rc_mode: Option<i64>,
    ext: bool,
    feed_last: bool,
}

fn rc_constants() -> std::collections::HashMap<String, i64> {
    let mut m = std::collections::HashMap::new();
    if let Ok(path) = std::env::var("RC_PROBE_CONSTS") {
        if let Ok(text) = std::fs::read_to_string(path) {
            for line in text.lines() {
                if let Some((k, v)) = line.split_once('=') {
                    if let Ok(n) = v.trim().parse::<i64>() {
                        m.insert(k.trim().to_string(), n);
                    }
                }
            }
        }
    }
    m
}

fn ext_layout(m: &std::collections::HashMap<String, i64>) -> Option<ExtLayout> {
    let g = |k: &str| m.get(k).and_then(|&v| usize::try_from(v).ok());
    Some(ExtLayout {
        size: g("EXT_SIZE")?,
        usage: g("OFF_USAGE")?,
        pic_width: g("OFF_PIC_WIDTH")?,
        pic_height: g("OFF_PIC_HEIGHT")?,
        target_bitrate: g("OFF_TARGET_BITRATE")?,
        rc_mode: g("OFF_RC_MODE")?,
        max_frame_rate: g("OFF_MAX_FRAME_RATE")?,
        enable_frame_skip: g("OFF_ENABLE_FRAME_SKIP")?,
        spatial_layer_num: g("OFF_SPATIAL_LAYER_NUM")?,
        layer0_width: g("OFF_L0_WIDTH")?,
        layer0_height: g("OFF_L0_HEIGHT")?,
        layer0_frame_rate: g("OFF_L0_FRAME_RATE")?,
        layer0_bitrate: g("OFF_L0_BITRATE")?,
    })
}

/// One scenario for every configuration, on a simulated clock (the timestamps are the clock; nothing sleeps, because libopenh264's
/// rate control is driven by the calls and the timestamps it is given, never by the wall clock):
///   A  2 s of noise at 30 calls a second at 4000 kbps
///   B  the bitrate set to 400 kbps, 6 s of noise at 30 calls a second
///   C  12 s of ordinary content (solid colour blocks changing) at 5 calls a second, timestamps 200 ms apart
/// A configuration with `feed_last` makes 30 calls a second in C, 5 of them with a new picture and the others with the last one again.
fn rc_probe(rows: &Rows) {
    let m = rc_constants();
    for k in ["EXT_SIZE", "RC_QUALITY", "RC_BITRATE", "RC_BUFFERBASED", "RC_TIMESTAMP", "RC_POST_SKIP"] {
        rows.row(&format!("rc_probe_header_{k}"), m.get(k).map_or("missing".to_string(), |v| v.to_string()));
    }
    let ext = ext_layout(&m);
    rows.row("rc_probe_header_ext_layout", if ext.is_some() { "read" } else { "missing" });
    let bitrate = i64::from(RC_BITRATE_MODE);
    let probes = [
        Probe { name: "today", rc_mode: Some(bitrate), ext: false, feed_last: false },
        Probe { name: "frame_skip_off", rc_mode: Some(bitrate), ext: true, feed_last: false },
        Probe { name: "timestamp_mode", rc_mode: m.get("RC_TIMESTAMP").copied(), ext: false, feed_last: false },
        Probe { name: "today_feed_last", rc_mode: Some(bitrate), ext: false, feed_last: true },
        Probe { name: "bufferbased_mode", rc_mode: m.get("RC_BUFFERBASED").copied(), ext: false, feed_last: false },
        Probe { name: "quality_mode", rc_mode: m.get("RC_QUALITY").copied(), ext: false, feed_last: false },
        Probe { name: "bitrate_post_skip_mode", rc_mode: m.get("RC_POST_SKIP").copied(), ext: false, feed_last: false },
    ];
    for p in &probes {
        probe_one(rows, p, ext.as_ref());
    }
}

fn probe_one(rows: &Rows, p: &Probe, ext: Option<&ExtLayout>) {
    let key = |k: &str| format!("rc_probe_{}_{}", p.name, k);
    let Some(mode) = p.rc_mode else {
        rows.row(&key("unavailable"), "the header has no such mode");
        return;
    };
    if p.ext && ext.is_none() {
        rows.row(&key("unavailable"), "the SEncParamExt layout was not read");
        return;
    }
    let mut enc = match open_with(PW as u32, PH as u32, 4000, 30, mode as i32, if p.ext { ext } else { None }) {
        Ok(e) => e,
        Err(why) => {
            rows.row(&key("unavailable"), why);
            return;
        }
    };
    let mut synth = Synth::new();
    let mut count = Count::default();
    let (mut a_frames, mut b_frames, mut b_bytes) = (0usize, 0usize, 0usize);
    for i in 0..60i64 {
        synth.noise(6);
        if encode_once(&mut enc, &synth.buf, i * 1000 / 30, &mut count).is_some() {
            a_frames += 1;
        }
    }
    enc.set_bitrate(400);
    for i in 0..180i64 {
        synth.noise(6);
        if let Some(n) = encode_once(&mut enc, &synth.buf, 2000 + i * 1000 / 30, &mut count) {
            b_frames += 1;
            b_bytes += n;
        }
    }
    let mut per_frames = [0usize; 12];
    let mut per_bytes = [0usize; 12];
    let mut max_frame = 0usize;
    let mut first_ms: Option<i64> = None;
    let calls: i64 = if p.feed_last { 360 } else { 60 };
    for i in 0..calls {
        let rel_ms = if p.feed_last { i * 1000 / 30 } else { i * 200 };
        if !p.feed_last || i % 6 == 0 {
            synth.repaint(if p.feed_last { (i / 6) as usize } else { i as usize });
        }
        if let Some(n) = encode_once(&mut enc, &synth.buf, 8000 + rel_ms, &mut count) {
            let slot = ((rel_ms / 1000) as usize).min(11);
            per_frames[slot] += 1;
            per_bytes[slot] += n;
            max_frame = max_frame.max(n);
            first_ms.get_or_insert(rel_ms);
        }
    }
    rows.row(&key("A_frames"), a_frames);
    rows.row(&key("B_frames"), b_frames);
    rows.row(&key("B_bytes"), b_bytes);
    rows.row(&key("B_kbps"), b_bytes * 8 / 6 / 1000);
    rows.row(&key("C_frames_per_second"), format!("{per_frames:?}"));
    rows.row(&key("C_bytes_per_second"), format!("{per_bytes:?}"));
    rows.row(&key("C_max_frame_bytes"), max_frame);
    rows.row(&key("skips_total"), count.skips);
    rows.row(&key("errors_total"), count.errors);
    rows.row(&key("seconds_until_first_frame_in_C"), first_ms.map_or("never".to_string(), |ms| format!("{:.2}", ms as f64 / 1000.0)));
}
