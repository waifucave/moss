//! One watch: the capture loop, the encoder ladder (or stills), the pacer against the viewer's acks, the cursor and the
//! stats. The loop runs on its own thread with its own X connection; the control thread talks to it through `Shared`.

use crate::convert::bgra_to_i420;
use crate::encoder::{self, H264Encoder};
use crate::out;
use crate::x11::{self, Capturer, Monitor};
use moss_screen_core::control::StartOp;
use moss_screen_core::events::{Cursor, ErrorMessage, Event, StopReason, Started, Stopped};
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
use x11rb::connection::Connection;
use x11rb::protocol::{damage, xfixes, Event as XEvent};
use x11rb::rust_connection::RustConnection;

/// The most pictures a second a stills stream sends: it is what this helper sends on a direct link; the engine asks for less
/// on a relayed one.
pub const STILLS_MAX_FPS: f64 = 10.0;
const CURSOR_POLL: Duration = Duration::from_millis(33);
const TICK: Duration = Duration::from_millis(4);
/// How long after a picture that did not go out the same screen is offered again.
const RETRY_AFTER: Duration = Duration::from_millis(200);

/// What the control thread and the capture thread share.
pub struct Shared {
    stop: AtomicBool,
    want_key: AtomicBool,
    new_kbps: AtomicU32,
    claimed: AtomicBool,
    done: AtomicBool,
    pacer: Mutex<Pacer>,
    counters: Mutex<StreamCounters>,
}

impl Shared {
    /// Whoever ends the stream first says so (the `ended` frame and `stopped`); the other stays quiet.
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

pub struct StreamHandle {
    shared: Arc<Shared>,
    thread: Option<JoinHandle<()>>,
}

impl StreamHandle {
    /// The stream ended by itself (the screen could not be read any more).
    pub fn finished(&self) -> bool {
        self.shared.done.load(Ordering::SeqCst)
    }

    pub fn ack(&self, timestamp_us: i64, need_keyframe: bool) {
        let a = self.shared.pacer.lock().unwrap_or_else(|e| e.into_inner()).on_ack(timestamp_us, need_keyframe, crate::now_ms());
        self.shared.apply(a);
    }

    pub fn set_max(&self, kbps: u32) {
        let a = self.shared.pacer.lock().unwrap_or_else(|e| e.into_inner()).set_max(kbps);
        self.shared.apply(a);
    }

    /// The next frame is a keyframe; on a still screen the last picture is made again.
    pub fn request_key(&self) {
        self.shared.want_key.store(true, Ordering::SeqCst);
    }

    pub fn stats_event(&self) -> Event {
        let p = self.shared.pacer.lock().unwrap_or_else(|e| e.into_inner());
        let c = self.shared.counters.lock().unwrap_or_else(|e| e.into_inner());
        Event::Stats(p.stats(&c))
    }

    /// Ends the watch: the thread is joined, then the `ended` frame (when the reason has one) and `stopped` go out.
    pub fn stop(mut self, reason: StopReason) {
        self.shared.stop.store(true, Ordering::SeqCst);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
        if self.shared.claim() {
            if reason.sends_ended() {
                out::video(&StreamFrame::ended(reason.end_reason(), None));
            }
            out::event(&Event::Stopped(Stopped { reason }));
        }
    }
}

enum Mode {
    Video(Box<dyn H264Encoder>),
    Stills { plan: StillsPlan, quality: f64 },
}

struct Worker {
    conn: RustConnection,
    cap: Capturer,
    mon: Monitor,
    mode: Mode,
    out_w: u32,
    out_h: u32,
    fps: u32,
    shared: Arc<Shared>,
    damage: u32,
    i420: Vec<u8>,
    have_last: bool,
    refiner: Refiner,
    config_sent: bool,
    first: bool,
    seen_shapes: HashSet<String>,
    last_cursor: Option<(i16, i16, String)>,
}

/// The display is turned on, and the X server's own screen saver and power saving wait while this connection (the watch's) is open. A server
/// without the extensions goes on as it is, and a desktop that keeps its own idle clock may still lock.
fn keep_awake(conn: &RustConnection) {
    use x11rb::protocol::{dpms, screensaver};
    use x11rb::protocol::xproto::{ConnectionExt as _, ScreenSaver};
    let _ = conn.force_screen_saver(ScreenSaver::RESET).map(|c| c.ignore_error());
    if matches!(dpms::info(conn).map(|c| c.reply()), Ok(Ok(i)) if i.state) {
        let _ = dpms::force_level(conn, dpms::DPMSMode::ON).map(|c| c.ignore_error());
    }
    if let Ok(Ok(_)) = screensaver::query_version(conn, 1, 1).map(|c| c.reply()) {
        let _ = screensaver::suspend(conn, 1).map(|c| c.ignore_error());
    }
}

/// Starts a watch of `op`: the encoder is chosen, `started` is sent, and the capture thread runs. The error is the reason it
/// could not start.
pub fn start(op: &StartOp) -> Result<StreamHandle, String> {
    let (conn, num) = x11::connect()?;
    let mons = x11::monitors(&conn, num);
    let mon = match op.display {
        Some(id) => *mons.iter().find(|m| m.id == id).ok_or_else(|| format!("no display {id}"))?,
        None => *mons.iter().find(|m| m.primary).unwrap_or(&mons[0]),
    };
    let video = op.codec == StreamCodec::H264;
    let fps = if video { op.video_fps() } else { 0 };
    let (w, h) = scaling::fit(mon.width, mon.height, op.scale, op.max_width);
    let mut note: Option<String> = None;
    let (mode, out_w, out_h, started_codec, started_fps) = match video.then(|| encoder::open_h264(w, h, op.max_kbps, fps)) {
        Some(Ok(enc)) => (Mode::Video(enc), w, h, StreamCodec::H264, f64::from(fps)),
        other => {
            // Stills: asked for, or the ladder has no H.264 encoder. Then the picture is at half size (or less, if the
            // engine asked for less) and the viewer is told why.
            let half = if video { Some(op.scale.map_or(0.5, |s| s.min(0.5))) } else { op.scale };
            if matches!(other, Some(Err(_))) {
                let os = std::fs::read_to_string("/etc/os-release").unwrap_or_default();
                note = Some(encoder::stills_line(&os, encoder::vaapi::offers_h264_encode().is_ok()));
            }
            let (sw, sh) = scaling::fit(mon.width, mon.height, half, op.max_width);
            let sfps = op.stills_fps(STILLS_MAX_FPS);
            let plan = StillsPlan::with_ceiling(Some(sfps), STILLS_MAX_FPS, crate::now_ms());
            (Mode::Stills { plan, quality: op.quality }, sw, sh, StreamCodec::Jpeg, sfps)
        }
    };
    let (encoder_id, hardware) = match &mode {
        Mode::Video(e) => (e.id().to_string(), e.hardware()),
        Mode::Stills { .. } => ("jpeg".to_string(), false),
    };
    keep_awake(&conn);
    let cap = Capturer::new(&conn, num, &mon)?;
    // Damage drives the frames: a screen that does not change costs nothing.
    damage::query_version(&conn, 1, 1)
        .map_err(|e| e.to_string())?
        .reply()
        .map_err(|_| "this X server has no DAMAGE extension".to_string())?;
    let damage_id = conn.generate_id().map_err(|e| e.to_string())?;
    let root = conn.setup().roots[num].root;
    damage::create(&conn, damage_id, root, damage::ReportLevel::NON_EMPTY)
        .map_err(|e| e.to_string())?
        .check()
        .map_err(|_| "this X server would not report damage".to_string())?;
    // XFixes tells the cursor's position and picture.
    let _ = xfixes::query_version(&conn, 5, 0).map(|c| c.reply());

    let shared = Arc::new(Shared {
        stop: AtomicBool::new(false),
        want_key: AtomicBool::new(false),
        new_kbps: AtomicU32::new(0),
        claimed: AtomicBool::new(false),
        done: AtomicBool::new(false),
        pacer: Mutex::new(Pacer::new(i64::from(op.window), op.max_kbps, crate::now_ms())),
        counters: Mutex::new(StreamCounters::default()),
    });
    out::event(&Event::Started(Started {
        display: mon.id,
        width: out_w,
        height: out_h,
        scale: 1.0,
        output_scale: f64::from(out_w) / f64::from(mon.width.max(1)),
        fps: started_fps,
        max_kbps: op.max_kbps,
        window: op.window,
        codec: started_codec,
        encoder: encoder_id,
        hardware,
    }));
    if let Some(line) = note {
        out::event(&ErrorMessage::event(line));
    }
    let worker = Worker {
        conn,
        cap,
        mon,
        mode,
        out_w,
        out_h,
        fps,
        shared: shared.clone(),
        damage: damage_id,
        i420: Vec::new(),
        have_last: false,
        refiner: Refiner::new(out_w, out_h),
        config_sent: false,
        first: true,
        seen_shapes: HashSet::new(),
        last_cursor: None,
    };
    let thread = std::thread::Builder::new().name("moss-screen-stream".into()).spawn(move || run(worker)).map_err(|e| e.to_string())?;
    Ok(StreamHandle { shared, thread: Some(thread) })
}

fn run(mut w: Worker) {
    let result = w.run();
    w.cap.release(&w.conn);
    let _ = damage::destroy(&w.conn, w.damage);
    let _ = w.conn.flush();
    if let Err(why) = result {
        if w.shared.claim() {
            out::event(&ErrorMessage::event(why));
            out::video(&StreamFrame::ended(EndReason::Failed, None));
            out::event(&Event::Stopped(Stopped { reason: StopReason::Failed }));
        }
    }
    w.shared.done.store(true, Ordering::SeqCst);
}

impl Worker {
    fn run(&mut self) -> Result<(), String> {
        let t0 = Instant::now();
        let mut changed = true;
        let mut last_capture: Option<Instant> = None;
        let mut next_cursor = Instant::now();
        let mut next_stats = Instant::now() + Duration::from_secs(1);
        let is_stills = matches!(self.mode, Mode::Stills { .. });
        loop {
            if self.shared.stop.load(Ordering::SeqCst) {
                return Ok(());
            }
            while let Some(ev) = self.conn.poll_for_event().map_err(|e| format!("the connection to the desktop was lost: {e}"))? {
                if let XEvent::DamageNotify(_) = ev {
                    let _ = damage::subtract(&self.conn, self.damage, 0u32, 0u32);
                    changed = true;
                }
            }
            let _ = self.conn.flush();
            let now = Instant::now();
            let k = self.shared.new_kbps.swap(0, Ordering::SeqCst);
            if k > 0 {
                if let Mode::Video(e) = &mut self.mode {
                    e.set_bitrate(k);
                }
            }
            if now >= next_cursor {
                next_cursor = now + CURSOR_POLL;
                self.poll_cursor();
            }
            if now >= next_stats {
                next_stats = now + Duration::from_secs(1);
                let p = self.shared.pacer.lock().unwrap_or_else(|e| e.into_inner());
                let c = self.shared.counters.lock().unwrap_or_else(|e| e.into_inner());
                out::event(&Event::Stats(p.stats(&c)));
            }
            if is_stills {
                self.stills_tick(t0, &mut changed)?;
            } else {
                self.video_tick(t0, now, &mut changed, &mut last_capture)?;
            }
            std::thread::sleep(TICK);
        }
    }

    fn capture_to_i420(&mut self) -> Result<(), String> {
        let (mw, mh) = (self.mon.width as usize, self.mon.height as usize);
        let px = self.cap.capture(&self.conn, &self.mon)?;
        bgra_to_i420(px, mw, mh, mw * 4, self.out_w as usize, self.out_h as usize, &mut self.i420);
        self.shared.counters.lock().unwrap_or_else(|e| e.into_inner()).captured += 1;
        Ok(())
    }

    fn video_tick(&mut self, t0: Instant, now: Instant, changed: &mut bool, last_capture: &mut Option<Instant>) -> Result<(), String> {
        let key_req = self.shared.want_key.swap(false, Ordering::SeqCst);
        let interval = Duration::from_micros(1_000_000 / u64::from(self.fps.max(1)));
        let due = self.first || (*changed && last_capture.is_none_or(|t| now.duration_since(t) >= interval));
        let mut again = false;
        if !due && !key_req && self.have_last {
            // The screen stands still: its last picture is made sharper.
            let (idle, kbps) = {
                let p = self.shared.pacer.lock().unwrap_or_else(|e| e.into_inner());
                (p.outstanding() == 0, p.kbps())
            };
            let (go, bitrate) = self.refiner.tick(idle, kbps, crate::now_ms());
            if let (Some(k), Mode::Video(e)) = (bitrate, &mut self.mode) {
                e.set_bitrate(k);
            }
            again = go;
        }
        if !due && !again && !(key_req && self.have_last) {
            if key_req {
                // Nothing to encode yet: ask again next tick.
                self.shared.want_key.store(true, Ordering::SeqCst);
            }
            return Ok(());
        }
        // With as many pictures out as the link takes, this one is not taken yet: the newest is, once an ack made room.
        if !self.first && !key_req {
            let act = self.shared.pacer.lock().unwrap_or_else(|e| e.into_inner()).gate(0, crate::now_ms());
            self.shared.apply(act);
            if !act.send {
                return Ok(());
            }
        }
        if due {
            *changed = false;
            *last_capture = Some(now);
            self.capture_to_i420()?;
            self.have_last = true;
            if self.refiner.on_picture(crate::now_ms()) {
                let own = self.shared.pacer.lock().unwrap_or_else(|e| e.into_inner()).kbps();
                if let Mode::Video(e) = &mut self.mode {
                    e.set_bitrate(own);
                }
            }
        }
        let force = self.first || key_req;
        let ts_us = t0.elapsed().as_micros() as i64;
        let Mode::Video(enc) = &mut self.mode else { return Ok(()) };
        let frame = match enc.encode(&self.i420, force, ts_us / 1000) {
            Ok(Some(f)) => f,
            Ok(None) => {
                if again {
                    return Ok(());
                }
                self.shared.counters.lock().unwrap_or_else(|e| e.into_inner()).busy += 1;
                if force {
                    self.shared.want_key.store(true, Ordering::SeqCst);
                }
                // The encoder skipped this picture (its rate control is paying off a large frame): it is offered again soon, so a screen
                // that does not change after this does not stay on the older picture.
                Self::offer_again(changed, last_capture, now);
                return Ok(());
            }
            Err(e) => return Err(format!("the encoder failed: {e}")),
        };
        if frame.key {
            self.first = false;
        }
        let act = {
            let mut p = self.shared.pacer.lock().unwrap_or_else(|e| e.into_inner());
            p.on_bytes(frame.annexb.len(), crate::now_ms());
            p.on_frame(ts_us, frame.key, crate::now_ms())
        };
        self.shared.apply(act);
        // A delta before the first keyframe has nothing to decode against.
        if !act.send || (!self.config_sent && !frame.key) {
            if !self.config_sent {
                self.shared.want_key.store(true, Ordering::SeqCst);
            }
            Self::offer_again(changed, last_capture, now);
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
        self.shared.counters.lock().unwrap_or_else(|e| e.into_inner()).record_sent(frame.annexb.len(), frame.key);
        let kbps = self.shared.pacer.lock().unwrap_or_else(|e| e.into_inner()).kbps();
        self.refiner.on_sent(frame.annexb.len(), kbps, crate::now_ms());
        Ok(())
    }

    /// Keeps the screen marked as changed after a picture that did not go out, and holds the next capture back by `RETRY_AFTER`
    /// so a stream that cannot send (a viewer that has stopped acknowledging, an encoder paying off a debt) does not capture at the full rate.
    fn offer_again(changed: &mut bool, last_capture: &mut Option<Instant>, now: Instant) {
        *changed = true;
        *last_capture = Some(now + RETRY_AFTER);
    }

    fn stills_tick(&mut self, t0: Instant, changed: &mut bool) -> Result<(), String> {
        let key_req = self.shared.want_key.swap(false, Ordering::SeqCst);
        let now_ms = crate::now_ms();
        let Mode::Stills { plan, quality } = &mut self.mode else { return Ok(()) };
        if *changed {
            *changed = false;
            plan.mark_changed();
        }
        if key_req {
            plan.force_next();
        }
        let go = {
            let p = self.shared.pacer.lock().unwrap_or_else(|e| e.into_inner());
            plan.tick(now_ms, true, &p)
        };
        if !go {
            return Ok(());
        }
        let quality = *quality;
        let (mw, mh) = (self.mon.width, self.mon.height);
        let px = self.cap.capture(&self.conn, &self.mon)?;
        self.shared.counters.lock().unwrap_or_else(|e| e.into_inner()).captured += 1;
        let img = Image { width: mw, height: mh, stride: mw as usize * 4, format: PixelFormat::Bgra, data: px };
        let jpeg = pictures::jpeg_encode(&img, quality, Some((self.out_w, self.out_h)));
        let Mode::Stills { plan, .. } = &mut self.mode else { return Ok(()) };
        let jpeg = match jpeg {
            Ok(j) => j,
            Err(_) => {
                plan.picture_failed();
                self.shared.counters.lock().unwrap_or_else(|e| e.into_inner()).busy += 1;
                return Ok(());
            }
        };
        let ts_us = t0.elapsed().as_micros() as i64;
        let act = {
            let mut p = self.shared.pacer.lock().unwrap_or_else(|e| e.into_inner());
            plan.picture_ready(&mut p, ts_us, crate::now_ms())
        };
        if !act.send {
            return Ok(());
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
        self.shared.counters.lock().unwrap_or_else(|e| e.into_inner()).record_sent(jpeg.len(), true);
        Ok(())
    }

    /// The cursor's shape (once each) and position go out as events; it is never drawn into the picture.
    fn poll_cursor(&mut self) {
        let Some(c) = xfixes::get_cursor_image(&self.conn).ok().and_then(|c| c.reply().ok()) else { return };
        let id = format!("c{}", c.cursor_serial);
        if self.seen_shapes.insert(id.clone()) {
            let (w, h) = (u32::from(c.width), u32::from(c.height));
            if w > 0 && h > 0 && c.cursor_image.len() >= (w * h) as usize {
                let mut rgba = Vec::with_capacity((w * h * 4) as usize);
                for p in c.cursor_image.iter().take((w * h) as usize) {
                    let a = (p >> 24) & 0xff;
                    let un = |v: u32| -> u8 { ((v * 255 + a / 2).checked_div(a).unwrap_or(0)).min(255) as u8 };
                    rgba.extend_from_slice(&[un((p >> 16) & 0xff), un((p >> 8) & 0xff), un(p & 0xff), a as u8]);
                }
                let img = Image::tight(w, h, PixelFormat::Rgba, &rgba);
                if let Ok(shape) = pictures::cursor_shape(&id, &img, f64::from(c.xhot), f64::from(c.yhot), 1.0) {
                    out::event(&Event::CursorShape(shape));
                }
            }
        }
        let here = (c.x, c.y, id.clone());
        if self.last_cursor.as_ref() != Some(&here) {
            out::event(&Event::Cursor(Cursor { x: f64::from(c.x), y: f64::from(c.y), shape_id: id }));
            self.last_cursor = Some(here);
        }
    }
}
