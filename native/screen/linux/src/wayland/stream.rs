//! One watch of a Wayland desktop: the portal session (the desktop's own dialog unless it kept the choice), the PipeWire stream, then the
//! same encoder ladder (or stills), pacer and stats as the X11 watch. The thread starts at once: `start` answers with `waiting` while the
//! dialog is up and `started` once the first picture came, or with the plain reason it could not start.

use super::input::{Link, Remote};
use super::lines;
use super::pipewire::{self, CursorState, PW_STREAM_STATE_ERROR};
use super::portal::{Fail, Portal};
use crate::convert::bgra_to_i420;
use crate::encoder::{self, H264Encoder};
use crate::out;
use moss_screen_core::control::StartOp;
use moss_screen_core::events::{Cursor, ErrorMessage, Event, Notice, RestoreToken, StopReason, Started, Stopped, Waiting};
use moss_screen_core::pacer::{Pacer, PacerAction, StreamCounters};
use moss_screen_core::pictures::{self, Image, PixelFormat};
use moss_screen_core::refiner::Refiner;
use moss_screen_core::scaling;
use moss_screen_core::stills::StillsPlan;
use moss_screen_core::wire::{EndReason, StreamCodec, StreamFrame};
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

pub const STILLS_MAX_FPS: f64 = 10.0;
const TICK: Duration = Duration::from_millis(4);
/// How long after a picture that did not go out the same screen is offered again (as the X11 watch does).
const RETRY_AFTER: Duration = Duration::from_millis(200);
/// How long the first picture may take once the session started.
const FIRST_PICTURE: Duration = Duration::from_secs(10);

/// What the control thread and the stream thread share.
pub struct Ctl {
    pub stop: AtomicBool,
    want_key: AtomicBool,
    new_kbps: AtomicU32,
    claimed: AtomicBool,
    pub done: AtomicBool,
    pacer: Mutex<Pacer>,
    counters: Mutex<StreamCounters>,
}

impl Ctl {
    fn claim(&self) -> bool {
        !self.claimed.swap(true, Ordering::SeqCst)
    }

    fn apply(&self, a: PacerAction) {
        if let Some(k) = a.new_kbps {
            self.new_kbps.store(k, Ordering::SeqCst);
        }
        if a.request_keyframe {
            self.want_key.store(true, Ordering::SeqCst);
        }
    }
}

/// Facts about a watch the CI harness reads from the helper's stderr only when `MOSS_SCREEN_DIAG=1` (the engine never sets it).
pub fn diag(line: &str) {
    if std::env::var_os("MOSS_SCREEN_DIAG").is_some() {
        eprintln!("moss-screen diag: {line}");
    }
}

pub struct WlHandle {
    ctl: Arc<Ctl>,
    thread: Option<JoinHandle<()>>,
    pub link: Arc<Mutex<Link>>,
}

impl WlHandle {
    pub fn finished(&self) -> bool {
        self.ctl.done.load(Ordering::SeqCst)
    }

    pub fn ack(&self, timestamp_us: i64, need_keyframe: bool) {
        let a = self.ctl.pacer.lock().unwrap_or_else(|e| e.into_inner()).on_ack(timestamp_us, need_keyframe, crate::now_ms());
        self.ctl.apply(a);
    }

    pub fn set_max(&self, kbps: u32) {
        let a = self.ctl.pacer.lock().unwrap_or_else(|e| e.into_inner()).set_max(kbps);
        self.ctl.apply(a);
    }

    pub fn request_key(&self) {
        self.ctl.want_key.store(true, Ordering::SeqCst);
    }

    pub fn stats_event(&self) -> Event {
        let p = self.ctl.pacer.lock().unwrap_or_else(|e| e.into_inner());
        let c = self.ctl.counters.lock().unwrap_or_else(|e| e.into_inner());
        Event::Stats(p.stats(&c))
    }

    /// Ends the watch (the dialog too, if it is still up): the thread is joined, then `ended` and `stopped` go out unless the thread
    /// already said how it ended.
    pub fn stop(mut self, reason: StopReason) {
        self.ctl.stop.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
        if self.ctl.claim() {
            if reason.sends_ended() {
                out::video(&StreamFrame::ended(reason.end_reason(), None));
            }
            out::event(&Event::Stopped(Stopped { reason }));
        }
    }
}

/// Starts a watch. `announced` is the display size the helper listed (input and the cursor are scaled between it and the stream's
/// size); `last_size` is set to the stream's size once it is known, for the next `displays`.
pub fn start(op: &StartOp, token: Option<String>, announced: (u32, u32), last_size: Arc<Mutex<Option<(u32, u32)>>>) -> WlHandle {
    let ctl = Arc::new(Ctl {
        stop: AtomicBool::new(false),
        want_key: AtomicBool::new(false),
        new_kbps: AtomicU32::new(0),
        claimed: AtomicBool::new(false),
        done: AtomicBool::new(false),
        pacer: Mutex::new(Pacer::new(i64::from(op.window), op.max_kbps, crate::now_ms())),
        counters: Mutex::new(StreamCounters::default()),
    });
    let link = Arc::new(Mutex::new(Link::default()));
    let (c2, l2, op2) = (ctl.clone(), link.clone(), op.clone());
    let thread = std::thread::Builder::new()
        .name("moss-screen-wayland".into())
        .spawn(move || {
            let r = run(&op2, token, announced, &c2, &l2, &last_size);
            if let Err((why, end)) = r {
                if c2.claim() {
                    out::event(&ErrorMessage::event(why.clone()));
                    if end {
                        out::video(&StreamFrame::ended(EndReason::Failed, Some(why.as_str())));
                    }
                    out::event(&Event::Stopped(Stopped { reason: StopReason::Failed }));
                }
            }
            l2.lock().unwrap_or_else(|e| e.into_inner()).remote = None;
            c2.done.store(true, Ordering::SeqCst);
        })
        .ok();
    WlHandle { ctl, thread, link }
}

enum Mode {
    Video(Box<dyn H264Encoder>),
    Stills { plan: StillsPlan, quality: f64 },
}

/// The error is the reason and whether the stream had started (so an `ended` frame goes too).
fn run(op: &StartOp, token: Option<String>, announced: (u32, u32), ctl: &Arc<Ctl>, link: &Arc<Mutex<Link>>, last_size: &Arc<Mutex<Option<(u32, u32)>>>) -> Result<(), (String, bool)> {
    pipewire::lib().map_err(|e| (e, false))?;
    let mut portal = Portal::connect().map_err(|e| (e, false))?;
    let mut said_waiting = false;
    let mut waiting = || {
        if !said_waiting {
            said_waiting = true;
            out::event(&Waiting::event(lines::WAITING));
        }
    };
    let opened = match portal.open(token.as_deref(), &ctl.stop, &mut waiting) {
        Ok(o) => o,
        Err(Fail::Cancelled) => return Ok(()),
        Err(f) => return Err((f.line(), false)),
    };
    diag(&format!("app_id_route={} remote={} devices={} cursor_metadata={} restore_token_new={}", opened.route.name(), opened.remote, opened.devices, opened.cursor_metadata, opened.restore_token.is_some()));
    if let Some(t) = &opened.restore_token {
        out::event(&RestoreToken::event(t.clone()));
    }
    let session = opened.session.clone();
    let result = watch(op, opened, &mut portal, announced, ctl, link, last_size);
    link.lock().unwrap_or_else(|e| e.into_inner()).remote = None;
    portal.close(&session);
    result
}

#[allow(clippy::too_many_arguments)]
fn watch(op: &StartOp, opened: super::portal::Opened, portal: &mut Portal, announced: (u32, u32), ctl: &Arc<Ctl>, link: &Arc<Mutex<Link>>, last_size: &Arc<Mutex<Option<(u32, u32)>>>) -> Result<(), (String, bool)> {
    let session = opened.session.clone();
    let pw = pipewire::Stream::connect(opened.fd, opened.node_id).map_err(|e| (e, false))?;
    let shared = pw.shared().clone();
    // The first picture says the size.
    let t0 = Instant::now();
    let (pw_w, pw_h) = loop {
        if ctl.stop.load(Ordering::SeqCst) {
            return Ok(());
        }
        if shared.bad_format.load(Ordering::SeqCst) {
            return Err((lines::BAD_FORMAT.to_string(), false));
        }
        if let Some(p) = shared.picture.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            break (p.width, p.height);
        }
        if shared.state.load(Ordering::SeqCst) == PW_STREAM_STATE_ERROR || portal.session_closed(&session) {
            return Err((lines::STREAM_LOST.to_string(), false));
        }
        if t0.elapsed() > FIRST_PICTURE {
            return Err((lines::NO_PICTURE.to_string(), false));
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    let size = opened.size.unwrap_or((pw_w, pw_h));
    *last_size.lock().unwrap_or_else(|e| e.into_inner()) = Some(size);
    if opened.remote && opened.devices != 0 {
        if let Ok(session_path) = zvariant::OwnedObjectPath::try_from(session.clone()) {
            let mut g = link.lock().unwrap_or_else(|e| e.into_inner());
            g.remote = Some(Remote { conn: portal.connection().clone(), session: session_path, node: opened.node_id, devices: opened.devices });
            g.size = size;
        }
    } else {
        link.lock().unwrap_or_else(|e| e.into_inner()).size = size;
    }
    link.lock().unwrap_or_else(|e| e.into_inner()).started = true;

    let video = op.codec == StreamCodec::H264;
    let fps = if video { op.video_fps() } else { 0 };
    let (w, h) = scaling::fit(pw_w, pw_h, op.scale, op.max_width);
    let mut note: Option<String> = None;
    let (mut mode, out_w, out_h, codec, started_fps) = match video.then(|| encoder::open_h264(w, h, op.max_kbps, fps)) {
        Some(Ok(enc)) => (Mode::Video(enc), w, h, StreamCodec::H264, f64::from(fps)),
        other => {
            let half = if video { Some(op.scale.map_or(0.5, |s| s.min(0.5))) } else { op.scale };
            if matches!(other, Some(Err(_))) {
                let os = std::fs::read_to_string("/etc/os-release").unwrap_or_default();
                note = Some(encoder::stills_line(&os, encoder::vaapi::offers_h264_encode().is_ok()));
            }
            let (sw, sh) = scaling::fit(pw_w, pw_h, half, op.max_width);
            let sfps = op.stills_fps(STILLS_MAX_FPS);
            (Mode::Stills { plan: StillsPlan::with_ceiling(Some(sfps), STILLS_MAX_FPS, crate::now_ms()), quality: op.quality }, sw, sh, StreamCodec::Jpeg, sfps)
        }
    };
    let (encoder_id, hardware) = match &mode {
        Mode::Video(e) => (e.id().to_string(), e.hardware()),
        Mode::Stills { .. } => ("jpeg".to_string(), false),
    };
    out::event(&Event::Started(Started {
        display: 0,
        width: out_w,
        height: out_h,
        scale: 1.0,
        output_scale: f64::from(out_w) / f64::from(pw_w.max(1)),
        fps: started_fps,
        max_kbps: op.max_kbps,
        window: op.window,
        codec,
        encoder: encoder_id,
        hardware,
    }));
    if let Some(line) = note {
        out::event(&ErrorMessage::event(line));
    }
    if link.lock().unwrap_or_else(|e| e.into_inner()).remote.is_none() {
        out::event(&Notice::event(lines::NO_CONTROL));
    }
    if !opened.cursor_metadata {
        out::event(&ErrorMessage::event(lines::CURSOR_EMBEDDED));
    }
    // Cursor positions go out on the display the helper listed.
    let to_listed = (f64::from(announced.0.max(1)) / f64::from(size.0.max(1)), f64::from(announced.1.max(1)) / f64::from(size.1.max(1)));
    let start = Instant::now();
    let mut s = Sender { ctl: ctl.clone(), out_w, out_h, config_sent: false, first: true, have_last: false, refiner: Refiner::new(out_w, out_h), pending: false, i420: Vec::new(), bgra: Vec::new(), pic_w: pw_w, pic_h: pw_h };
    let mut last_capture: Option<Instant> = None;
    let mut next_stats = Instant::now() + Duration::from_secs(1);
    let mut seen_shapes: HashSet<String> = HashSet::new();
    let mut shape_id = String::from("w0");
    loop {
        if ctl.stop.load(Ordering::SeqCst) {
            return Ok(());
        }
        if portal.session_closed(&session) {
            return Err((lines::CLOSED.to_string(), true));
        }
        if shared.state.load(Ordering::SeqCst) == PW_STREAM_STATE_ERROR {
            return Err((lines::STREAM_LOST.to_string(), true));
        }
        let now = Instant::now();
        let k = ctl.new_kbps.swap(0, Ordering::SeqCst);
        if k > 0 {
            if let Mode::Video(e) = &mut mode {
                e.set_bitrate(k);
            }
        }
        if shared.cursor_changed.swap(false, Ordering::SeqCst) {
            let c: Option<CursorState> = shared.cursor.lock().unwrap_or_else(|e| e.into_inner()).take();
            if let Some(c) = c {
                if let Some((rgba, cw, ch)) = &c.shape {
                    let id = format!("w{:016x}", fnv(rgba));
                    if seen_shapes.insert(id.clone()) {
                        let img = Image::tight(*cw, *ch, PixelFormat::Rgba, rgba);
                        if let Ok(shape) = pictures::cursor_shape(&id, &img, f64::from(c.hot_x), f64::from(c.hot_y), 1.0 / to_listed.0) {
                            out::event(&Event::CursorShape(shape));
                        }
                    }
                    shape_id = id;
                }
                if c.visible {
                    out::event(&Event::Cursor(Cursor { x: f64::from(c.x) * to_listed.0, y: f64::from(c.y) * to_listed.1, shape_id: shape_id.clone() }));
                }
                // The slot keeps the last state without its picture, so a later move is compared with it.
                *shared.cursor.lock().unwrap_or_else(|e| e.into_inner()) = Some(CursorState { shape: None, ..c });
            }
        }
        if now >= next_stats {
            next_stats = now + Duration::from_secs(1);
            let p = ctl.pacer.lock().unwrap_or_else(|e| e.into_inner());
            let c = ctl.counters.lock().unwrap_or_else(|e| e.into_inner());
            out::event(&Event::Stats(p.stats(&c)));
            diag(&format!(
                "pw_frames={} damaged={} undamaged={} damage_meta={} cursor_meta={} sent={}",
                shared.frames.load(Ordering::SeqCst),
                shared.damaged_frames.load(Ordering::SeqCst),
                shared.undamaged_frames.load(Ordering::SeqCst),
                shared.damage_meta_seen.load(Ordering::SeqCst),
                shared.cursor_meta_seen.load(Ordering::SeqCst),
                c.sent
            ));
        }
        let changed = shared.changed.swap(false, Ordering::SeqCst);
        if changed {
            if let Some(p) = shared.picture.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
                s.bgra.clear();
                s.bgra.extend_from_slice(&p.bgra);
                s.pic_w = p.width;
                s.pic_h = p.height;
            }
        }
        match &mut mode {
            Mode::Video(enc) => s.video_tick(enc.as_mut(), start, now, changed, &mut last_capture, fps).map_err(|e| (e, true))?,
            Mode::Stills { plan, quality } => s.stills_tick(plan, *quality, start, changed),
        }
        std::thread::sleep(TICK);
    }
}

fn fnv(b: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for x in b {
        h ^= u64::from(*x);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

struct Sender {
    ctl: Arc<Ctl>,
    out_w: u32,
    out_h: u32,
    config_sent: bool,
    first: bool,
    have_last: bool,
    refiner: Refiner,
    /// A changed picture not yet captured: a change inside the frame interval, or a picture that did not go out (the encoder skipped it,
    /// or the pacer held it, offered again after `RETRY_AFTER`). Kept until a capture is made, so the last change of a burst is never lost
    /// on a screen that then goes still (PipeWire sends nothing more).
    pending: bool,
    i420: Vec<u8>,
    bgra: Vec<u8>,
    pic_w: u32,
    pic_h: u32,
}

impl Sender {
    fn video_tick(&mut self, enc: &mut dyn H264Encoder, t0: Instant, now: Instant, changed: bool, last_capture: &mut Option<Instant>, fps: u32) -> Result<(), String> {
        let key_req = self.ctl.want_key.swap(false, Ordering::SeqCst);
        let interval = Duration::from_micros(1_000_000 / u64::from(fps.max(1)));
        self.pending |= changed;
        let due = self.first || (self.pending && last_capture.is_none_or(|t| now.saturating_duration_since(t) >= interval));
        let mut again = false;
        if !due && !key_req && self.have_last {
            // The screen stands still: its last picture is made sharper.
            let (idle, kbps) = {
                let p = self.ctl.pacer.lock().unwrap_or_else(|e| e.into_inner());
                (p.outstanding() == 0, p.kbps())
            };
            let (go, bitrate) = self.refiner.tick(idle, kbps, crate::now_ms());
            if let Some(k) = bitrate {
                enc.set_bitrate(k);
            }
            again = go;
        }
        if !due && !again && !(key_req && self.have_last) {
            if key_req {
                self.ctl.want_key.store(true, Ordering::SeqCst);
            }
            return Ok(());
        }
        // With as many pictures out as the link takes, this one is not encoded yet: the newest is, once an ack made room.
        if !self.first && !key_req {
            let act = self.ctl.pacer.lock().unwrap_or_else(|e| e.into_inner()).gate(0, crate::now_ms());
            self.ctl.apply(act);
            if !act.send {
                return Ok(());
            }
        }
        if due {
            self.pending = false;
            *last_capture = Some(now);
            let (w, h) = (self.pic_w as usize, self.pic_h as usize);
            bgra_to_i420(&self.bgra, w, h, w * 4, self.out_w as usize, self.out_h as usize, &mut self.i420);
            self.ctl.counters.lock().unwrap_or_else(|e| e.into_inner()).captured += 1;
            self.have_last = true;
            if self.refiner.on_picture(crate::now_ms()) {
                enc.set_bitrate(self.ctl.pacer.lock().unwrap_or_else(|e| e.into_inner()).kbps());
            }
        }
        let force = self.first || key_req;
        let ts_us = t0.elapsed().as_micros() as i64;
        let frame = match enc.encode(&self.i420, force, ts_us / 1000) {
            Ok(Some(f)) => f,
            Ok(None) => {
                if again {
                    return Ok(());
                }
                self.ctl.counters.lock().unwrap_or_else(|e| e.into_inner()).busy += 1;
                if force {
                    self.ctl.want_key.store(true, Ordering::SeqCst);
                }
                self.offer_again(last_capture, now);
                return Ok(());
            }
            Err(e) => return Err(lines::encoder_failed(&e.to_string())),
        };
        if frame.key {
            self.first = false;
        }
        let act = {
            let mut p = self.ctl.pacer.lock().unwrap_or_else(|e| e.into_inner());
            p.on_bytes(frame.annexb.len(), crate::now_ms());
            p.on_frame(ts_us, frame.key, crate::now_ms())
        };
        self.ctl.apply(act);
        if !act.send || (!self.config_sent && !frame.key) {
            if !self.config_sent {
                self.ctl.want_key.store(true, Ordering::SeqCst);
            }
            self.offer_again(last_capture, now);
            return Ok(());
        }
        let mut frames = Vec::new();
        if !self.config_sent {
            let cs = frame.codec_string.clone().unwrap_or_else(|| "avc1.42c01f".to_string());
            frames.push(StreamFrame::h264_config(self.out_w, self.out_h, &cs));
            self.config_sent = true;
        }
        if let Some(f) = StreamFrame::frame(ts_us, frame.key, &frame.annexb) {
            frames.push(f);
        }
        out::videos(&frames);
        self.ctl.counters.lock().unwrap_or_else(|e| e.into_inner()).record_sent(frame.annexb.len(), frame.key);
        let kbps = self.ctl.pacer.lock().unwrap_or_else(|e| e.into_inner()).kbps();
        self.refiner.on_sent(frame.annexb.len(), kbps, crate::now_ms());
        Ok(())
    }

    /// Keeps the picture as changed after it did not go out, and holds the next capture back by `RETRY_AFTER`.
    fn offer_again(&mut self, last_capture: &mut Option<Instant>, now: Instant) {
        self.pending = true;
        *last_capture = Some(now + RETRY_AFTER);
    }

    fn stills_tick(&mut self, plan: &mut StillsPlan, quality: f64, t0: Instant, changed: bool) {
        let key_req = self.ctl.want_key.swap(false, Ordering::SeqCst);
        if changed || self.first {
            self.first = false;
            plan.mark_changed();
        }
        if key_req {
            plan.force_next();
        }
        let go = {
            let p = self.ctl.pacer.lock().unwrap_or_else(|e| e.into_inner());
            plan.tick(crate::now_ms(), true, &p)
        };
        if !go {
            return;
        }
        self.ctl.counters.lock().unwrap_or_else(|e| e.into_inner()).captured += 1;
        let img = Image { width: self.pic_w, height: self.pic_h, stride: self.pic_w as usize * 4, format: PixelFormat::Bgra, data: &self.bgra };
        let jpeg = match pictures::jpeg_encode(&img, quality, Some((self.out_w, self.out_h))) {
            Ok(j) => j,
            Err(_) => {
                plan.picture_failed();
                self.ctl.counters.lock().unwrap_or_else(|e| e.into_inner()).busy += 1;
                return;
            }
        };
        let ts_us = t0.elapsed().as_micros() as i64;
        let act = {
            let mut p = self.ctl.pacer.lock().unwrap_or_else(|e| e.into_inner());
            plan.picture_ready(&mut p, ts_us, crate::now_ms())
        };
        if !act.send {
            return;
        }
        let mut frames = Vec::new();
        if !self.config_sent {
            frames.push(StreamFrame::jpeg_config(self.out_w, self.out_h));
            self.config_sent = true;
        }
        if let Some(f) = StreamFrame::frame(ts_us, true, &jpeg) {
            frames.push(f);
        }
        out::videos(&frames);
        self.ctl.counters.lock().unwrap_or_else(|e| e.into_inner()).record_sent(jpeg.len(), true);
    }
}
