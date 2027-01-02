//! The helper process: it answers the engine's control messages on stdin, and while a stream runs it captures, encodes, paces
//! against the viewer's acknowledgements and writes video on stdout. Every op and event is the core crate's; nothing is added.
//! One thread runs it all (a second only reads stdin), so the capture's waits are short and the control messages are taken in
//! between.

use crate::awake::Awake;
use crate::capture::{Capture, Step};
use crate::clipboard::Clipboard;
use crate::convert::bgra_to_nv12;
use crate::cursor::CursorImage;
use crate::display::{self, Layout, Monitor};
use crate::encoder::{self, EncodedFrame, H264Encoder, OpenError};
use crate::injector::WinInput;
use moss_screen_core::clip;
use moss_screen_core::control::{parse_op, Op, StartOp};
use moss_screen_core::events::*;
use moss_screen_core::input::Injector;
use moss_screen_core::pacer::{Pacer, PacerAction, StreamCounters};
use moss_screen_core::pictures::{self, Image, PixelFormat};
use moss_screen_core::refiner::Refiner;
use moss_screen_core::scaling;
use moss_screen_core::stills::{StillsPlan, DEFAULT_MAX_FPS, TICK_MS};
use moss_screen_core::wire::{self, EndReason, StreamCodec, StreamFrame, WireReader, TYPE_CONTROL};
use std::io::{Read, Write};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender, TryRecvError};
use std::time::{Duration, Instant};

/// Said when Windows shows its secure desktop (the lock screen, a UAC prompt) or changes the display mode.
pub const LOCKED_LINE: &str = "this environment is locked or showing a Windows security prompt; the view comes back when it closes";
/// Said when the screen can be read again: `LOCKED_LINE` is over.
pub const BACK_LINE: &str = "the view is back";
/// Said when a stream begun again has video: the lines that it goes as still pictures are over.
pub const VIDEO_LINE: &str = "it sends video again";
/// Said when there is no H.264 encoder and the screen goes as still pictures.
pub const NO_H264_LINE: &str = "this Windows has no H.264 video encoder (an N edition without the Media Feature Pack); install the Media Feature Pack for smooth video";
/// Said when an encoder exists but would not start.
pub const ENCODER_FAILED_LINE: &str = "the H.264 video encoder could not start, so the screen is sent as still pictures";
/// Said when a display change leaves the encoder unable to follow.
pub const RESIZE_FAILED_LINE: &str = "the display changed size and the video encoder could not follow it, so the screen is sent as still pictures";

/// Every sentence the helper sends as a notice or as the ready's video note. All are the helper's own fixed text, none longer
/// than the engine accepts (200 characters).
pub const FIXED_SENTENCES: [&str; 7] = [LOCKED_LINE, BACK_LINE, VIDEO_LINE, NO_H264_LINE, ENCODER_FAILED_LINE, RESIZE_FAILED_LINE, crate::injector::REFUSED];

/// What the engine never passes: switches for the CI harness.
#[derive(Debug, Clone, Copy, Default)]
pub struct Options {
    /// Read the screen with GDI even where DXGI works.
    pub force_gdi: bool,
    /// Behave as if this Windows had no H.264 encoder.
    pub no_h264: bool,
}

enum Msg {
    Op(Op),
    Bad(String),
    Eof,
}

struct Out {
    stdout: std::io::Stdout,
    broken: bool,
    /// The lines said that still hold, over a stream that is begun again too.
    stands: Vec<&'static str>,
}

impl Out {
    fn bytes(&mut self, b: &[u8]) {
        if self.broken {
            return;
        }
        let mut lock = self.stdout.lock();
        if lock.write_all(b).and_then(|()| lock.flush()).is_err() {
            self.broken = true;
        }
    }

    fn event(&mut self, ev: &Event) {
        if let Some(b) = ev.to_wire() {
            self.bytes(&b);
        }
    }

    /// A line for the person (the `notice` event) and the same line in the log (an `error` event).
    fn notice(&mut self, text: &'static str) {
        if !self.stands.contains(&text) {
            self.stands.push(text);
        }
        self.event(&Notice::event(text));
        self.event(&ErrorMessage::event(text));
    }

    /// One that is shown for a moment; what stands is said again after it.
    fn brief_notice(&mut self, text: &str) {
        self.event(&Notice::brief(text));
        self.event(&ErrorMessage::event(text));
    }

    /// `what` stands no longer; `text` says so for a moment. Nothing when it wasn't said.
    fn notice_over(&mut self, what: &str, text: &str) {
        let Some(at) = self.stands.iter().position(|s| *s == what) else { return };
        self.stands.remove(at);
        self.event(&Notice::over(what, text));
        self.event(&ErrorMessage::event(text));
    }

    fn error(&mut self, message: &str) {
        self.event(&ErrorMessage::event(message));
    }

    fn video(&mut self, stream_frame: &[u8]) {
        if let Some(b) = wire::video(stream_frame) {
            self.bytes(&b);
        }
    }
}

enum Mode {
    Video(Box<H264Encoder>),
    Stills { plan: StillsPlan, quality: f64 },
}

struct Stream {
    _awake: Awake,
    cap: Capture,
    mode: Mode,
    pacer: Pacer,
    refiner: Refiner,
    counters: StreamCounters,
    started: Instant,
    scale: Option<f64>,
    max_width: Option<u32>,
    out_size: (u32, u32),
    fps: u32,
    config_sent: bool,
    first: bool,
    want_key: bool,
    dirty: bool,
    next_encode_ms: f64,
    next_tick_ms: f64,
    last_stats: Instant,
    nv12: Vec<u8>,
    scratch: Vec<u8>,
    pointer_px: Option<(i32, i32)>,
    shape_id: String,
    last_cursor: Option<(i64, i64, String)>,
    kbps_limit: u32,
    /// For the fall back to stills when the encoder cannot follow a display change.
    stills_fps: f64,
    quality: f64,
    /// The encoder's input count right after the last picture the screen gave it (not a repeat of one).
    real_inputs: u64,
    /// Repeats of the last picture given since then.
    repeats: u32,
    /// Repeat feeds since the stream began (the CI diagnostics).
    repeat_feeds: u64,
    /// CI diagnostics on stderr (the harness sets `MOSS_SCREEN_DIAG`; the engine never does).
    diag: bool,
    first_output_logged: bool,
    first_config_logged: bool,
    first_key_logged: bool,
}

struct Helper {
    clock: Instant,
    opts: Options,
    out: Out,
    injector: Injector<WinInput>,
    stream: Option<Stream>,
    /// When a refused input was last said.
    refused_at: Option<Instant>,
    clipboard: Clipboard,
    clipboard_looked: Instant,
}

impl Helper {
    fn now_ms(&self) -> f64 {
        self.clock.elapsed().as_secs_f64() * 1000.0
    }

    /// One control message. False when the helper is to exit.
    fn handle(&mut self, op: Op) -> bool {
        match op {
            Op::Displays => {
                let layout = display::monitors();
                self.out.event(&Event::Displays(DisplayList { displays: layout.infos() }));
            }
            Op::Encoders => {
                let list = if self.opts.no_h264 { Vec::new() } else { encoder::list() };
                self.out.event(&Event::Encoders(EncoderList::new(list)));
            }
            Op::Start(start) => {
                // What is there from now on is not a change.
                self.clipboard.changed();
                self.start(&start)
            }
            Op::Stop => {
                self.stop(StopReason::Requested);
                self.release_inputs();
            }
            Op::Keyframe => {
                if let Some(s) = &mut self.stream {
                    match &mut s.mode {
                        Mode::Video(_) => s.want_key = true,
                        Mode::Stills { plan, .. } => plan.force_next(),
                    }
                }
            }
            Op::Bitrate { kbps } => {
                if let Some(s) = &mut self.stream {
                    let a = s.pacer.set_max(kbps);
                    s.kbps_limit = kbps;
                    s.apply(a);
                }
            }
            Op::Ack { timestamp_us, need_keyframe } => {
                let now = self.now_ms();
                if let Some(s) = &mut self.stream {
                    let a = s.pacer.on_ack(timestamp_us, need_keyframe, now);
                    s.apply(a);
                }
            }
            Op::Input(input) => {
                if let Err(why) = self.injector.handle(&input) {
                    // The same refusal over and over is said once every few seconds.
                    let quiet = self.refused_at.is_some_and(|t| t.elapsed() < Duration::from_secs(5));
                    if why == crate::injector::REFUSED && !quiet {
                        // For a moment: it is about that window, and the next one may take his presses.
                        self.out.brief_notice(&why);
                        self.refused_at = Some(Instant::now());
                    } else if !(quiet && why == crate::injector::REFUSED) {
                        self.out.error(&why);
                        self.refused_at = Some(Instant::now());
                    }
                }
            }
            Op::Clipboard(clip) => {
                if !self.clipboard.write(clip) {
                    self.out.error("the clipboard couldn't be written");
                }
            }
            Op::ClipboardRead => self.clipboard.read(),
            // Windows has no grants to ask for.
            Op::Permissions | Op::Ask => self.out.event(&Permissions::event(true, true)),
            Op::Stats => {
                if let Some(s) = &mut self.stream {
                    s.send_stats(&mut self.out);
                }
            }
            Op::Shutdown => return false,
        }
        true
    }

    /// What was asked of the clipboard and is there now; and, twice a second while a stream runs, whether someone changed it.
    fn look_at_clipboard(&mut self) {
        if let Some(read) = self.clipboard.take() {
            self.out.event(&clip::event(read));
        }
        if self.stream.is_some() && self.clipboard_looked.elapsed() >= Duration::from_millis(500) {
            self.clipboard_looked = Instant::now();
            if self.clipboard.changed() {
                self.out.event(&Event::ClipboardChanged);
            }
        }
    }

    fn release_inputs(&mut self) {
        for why in self.injector.release_all() {
            self.out.error(&why);
        }
    }

    fn pick_display(layout: &Layout, op: &StartOp) -> Result<Monitor, String> {
        match op.display {
            Some(id) => layout.by_id(id).cloned().ok_or_else(|| format!("no display {id}")),
            None => layout.main().cloned().ok_or_else(|| "there is no display".to_string()),
        }
    }

    fn start(&mut self, op: &StartOp) {
        self.stop(StopReason::Restarted);
        let layout = display::monitors();
        let monitor = match Self::pick_display(&layout, op) {
            Ok(m) => m,
            Err(why) => {
                self.out.error(&why);
                return;
            }
        };
        let want_video = op.codec == StreamCodec::H264;
        let fps = if want_video { op.video_fps() } else { 30 };
        let awake = Awake::hold();
        let mut cap = Capture::open(&monitor, fps, self.opts.force_gdi);
        let (src_w, src_h) = cap.size();
        let out_size = scaling::fit(src_w, src_h, op.scale, op.max_width);
        let mut video_mode: Option<Mode> = None;
        let mut encoder_id = "jpeg".to_string();
        let mut hardware = false;
        if want_video {
            if self.opts.no_h264 {
                self.out.notice(NO_H264_LINE);
            } else {
                match H264Encoder::open(out_size.0, out_size.1, fps, op.max_kbps, op.encoder_id.as_deref(), true) {
                    Ok(e) => {
                        encoder_id = e.info().id.clone();
                        hardware = e.info().hardware;
                        video_mode = Some(Mode::Video(Box::new(e)));
                    }
                    Err(OpenError::NoH264) => self.out.notice(NO_H264_LINE),
                    Err(OpenError::Failed(why)) => {
                        self.out.error(&why);
                        self.out.notice(ENCODER_FAILED_LINE);
                    }
                }
            }
        }
        let now = self.now_ms();
        let video = video_mode.is_some();
        let stills_fps = op.stills_fps(DEFAULT_MAX_FPS);
        let mode = video_mode.unwrap_or_else(|| Mode::Stills { plan: StillsPlan::new(Some(stills_fps), now), quality: op.quality });
        // The pointer is read from the first frame on, so nothing of it is stale.
        let _ = cap.take_pointer();
        let diag = std::env::var_os("MOSS_SCREEN_DIAG").is_some();
        let stream = Stream {
            _awake: awake,
            cap,
            mode,
            pacer: Pacer::new(i64::from(op.window), op.max_kbps, now),
            refiner: Refiner::new(out_size.0, out_size.1),
            counters: StreamCounters::default(),
            started: Instant::now(),
            scale: op.scale,
            max_width: op.max_width,
            out_size,
            fps,
            config_sent: false,
            first: true,
            want_key: false,
            dirty: false,
            next_encode_ms: 0.0,
            next_tick_ms: 0.0,
            last_stats: Instant::now(),
            nv12: Vec::new(),
            scratch: Vec::new(),
            pointer_px: None,
            shape_id: String::new(),
            last_cursor: None,
            kbps_limit: op.max_kbps,
            stills_fps,
            quality: op.quality,
            real_inputs: 0,
            repeats: 0,
            repeat_feeds: 0,
            diag,
            first_output_logged: false,
            first_config_logged: false,
            first_key_logged: false,
        };
        if diag {
            if let Mode::Video(e) = &stream.mode {
                eprintln!("diag settings {}", e.settings.join(" "));
            }
        }
        let codec = if video { StreamCodec::H264 } else { StreamCodec::Jpeg };
        self.out.event(&Event::Started(Started {
            display: monitor.id,
            width: out_size.0,
            height: out_size.1,
            scale: monitor.scale,
            output_scale: f64::from(out_size.0) / f64::from(monitor.width_px.max(1)),
            fps: if video { f64::from(fps) } else { stills_fps },
            max_kbps: op.max_kbps,
            window: op.window,
            codec,
            encoder: encoder_id,
            hardware,
        }));
        if video {
            for line in [NO_H264_LINE, ENCODER_FAILED_LINE, RESIZE_FAILED_LINE] {
                self.out.notice_over(line, VIDEO_LINE);
            }
        }
        self.stream = Some(stream);
    }

    /// Ends the running stream, if any. A stream replaced by a new `start` or stopped for want of permission sends no `ended`
    /// frame; every other stop does.
    fn stop(&mut self, reason: StopReason) {
        let Some(s) = self.stream.take() else { return };
        drop(s);
        if reason.sends_ended() {
            self.out.video(&StreamFrame::ended(reason.end_reason(), None));
        }
        self.out.event(&Event::Stopped(Stopped { reason }));
    }

    /// One turn of the stream: wait a moment for the screen, then encode what is due.
    fn pump(&mut self) {
        let Some(mut s) = self.stream.take() else { return };
        let result = s.turn(&mut self.out, self.clock);
        match result {
            Ok(()) => self.stream = Some(s),
            Err(why) => {
                self.out.error(&why);
                drop(s);
                self.out.video(&StreamFrame::ended(EndReason::Failed, None));
                self.out.event(&Event::Stopped(Stopped { reason: StopReason::Failed }));
            }
        }
    }
}

impl Stream {
    fn ts_us(&self) -> i64 {
        self.started.elapsed().as_micros() as i64
    }

    fn apply(&mut self, a: PacerAction) {
        if let Some(k) = a.new_kbps {
            if let Mode::Video(e) = &mut self.mode {
                e.set_bitrate(k);
            }
        }
        if a.request_keyframe {
            match &mut self.mode {
                Mode::Video(_) => self.want_key = true,
                Mode::Stills { plan, .. } => plan.force_next(),
            }
        }
    }

    fn send_stats(&mut self, out: &mut Out) {
        self.counters.captured = self.cap.captured;
        self.counters.skipped_empty = self.cap.skipped_empty;
        out.event(&Event::Stats(self.pacer.stats(&self.counters)));
    }

    fn turn(&mut self, out: &mut Out, clock: Instant) -> Result<(), String> {
        let now_ms = clock.elapsed().as_secs_f64() * 1000.0;
        let due_soon = self.dirty || self.want_key || self.owes_output();
        let wait = if due_soon { (self.next_encode_ms - now_ms).clamp(0.0, 8.0) as u32 } else { 8 };
        match self.cap.step(wait) {
            Step::Changed => {
                // A stream begun again while it was locked has no "restored" of its own: its first picture says it.
                out.notice_over(LOCKED_LINE, BACK_LINE);
                self.dirty = true;
                if let Mode::Stills { plan, .. } = &mut self.mode {
                    plan.mark_changed();
                }
                self.follow_size(out, clock);
            }
            Step::Idle => {}
            Step::Restored => out.notice_over(LOCKED_LINE, BACK_LINE),
            Step::Lost => out.notice(LOCKED_LINE),
            Step::Failed(why) => return Err(why),
        }
        self.pointer(out);
        let now = clock.elapsed().as_secs_f64() * 1000.0;
        let video = matches!(self.mode, Mode::Video(_));
        if video {
            self.encode_if_due(out, now)?;
        } else {
            self.stills_tick(out, now);
        }
        if self.last_stats.elapsed() >= Duration::from_secs(1) {
            self.last_stats = Instant::now();
            self.send_stats(out);
            if self.diag {
                if let Mode::Video(e) = &self.mode {
                    eprintln!("diag counts inputs={} outputs={} sent={} keyframes={} repeats={}", e.inputs, e.outputs, self.counters.sent, self.counters.keyframes, self.repeat_feeds);
                }
            }
        }
        Ok(())
    }

    /// The display's size changed (a mode change): the pictures follow it, with a new config.
    fn follow_size(&mut self, out: &mut Out, clock: Instant) {
        let (w, h) = self.cap.size();
        if w == 0 || h == 0 {
            return;
        }
        let want = scaling::fit(w, h, self.scale, self.max_width);
        if want == self.out_size {
            return;
        }
        self.out_size = want;
        self.refiner = Refiner::new(self.out_size.0, self.out_size.1);
        self.config_sent = false;
        self.first = true;
        let mut fall_back = false;
        if let Mode::Video(e) = &mut self.mode {
            let id = e.info().id.clone();
            match H264Encoder::open(want.0, want.1, self.fps, self.kbps_limit, Some(&id), true) {
                Ok(n) => **e = n,
                Err(_) => fall_back = true,
            }
        }
        if fall_back {
            // The notice says the screen goes as still pictures, at the new size: it does, with a new config for them.
            out.notice(RESIZE_FAILED_LINE);
            let now = clock.elapsed().as_secs_f64() * 1000.0;
            self.mode = Mode::Stills { plan: StillsPlan::new(Some(self.stills_fps), now), quality: self.quality };
            self.dirty = false;
        }
    }

    fn pointer(&mut self, out: &mut Out) {
        let up = self.cap.take_pointer();
        if let (true, Some(note)) = (self.diag, &up.image_note) {
            eprintln!("diag cursor_image {note}");
        }
        if let Some(shape) = up.shape {
            let id = format!("s{}", self.cap.shape_serial());
            if let Some(ev) = shape_event(&id, &shape, self.cap.monitor().scale) {
                out.event(&Event::CursorShape(ev));
                self.shape_id = id;
            }
        }
        if let Some(p) = up.pos {
            self.pointer_px = Some(p);
        }
        if let (Some((px, py)), false) = (self.pointer_px, self.shape_id.is_empty()) {
            let m = self.cap.monitor();
            let (x, y) = m.pixel_to_point(m.left + px, m.top + py);
            let key = ((x * 4.0).round() as i64, (y * 4.0).round() as i64, self.shape_id.clone());
            if self.last_cursor.as_ref() != Some(&key) {
                out.event(&Event::Cursor(Cursor { x, y, shape_id: self.shape_id.clone() }));
                self.last_cursor = Some(key);
            }
        }
    }

    /// The encoder has not yet given back the last picture the screen gave it (some encoders hold a picture until the next one
    /// arrives). Only a few repeats are made for one picture, in case an encoder never gives back as many as it takes.
    fn owes_output(&self) -> bool {
        match &self.mode {
            Mode::Video(e) => self.cap.has_picture() && !self.first && e.outputs < self.real_inputs && self.repeats < 4,
            Mode::Stills { .. } => false,
        }
    }

    fn encode_if_due(&mut self, out: &mut Out, now_ms: f64) -> Result<(), String> {
        let real = self.dirty || self.want_key || self.first;
        if now_ms < self.next_encode_ms || !self.cap.has_picture() {
            return Ok(());
        }
        if !real && !self.owes_output() {
            // The screen stands still: its last picture is made sharper.
            let (again, bitrate) = self.refiner.tick(self.pacer.outstanding() == 0, self.pacer.kbps(), now_ms);
            self.encoder_bitrate(bitrate);
            if !again {
                return Ok(());
            }
        }
        // With as many pictures out as the link takes, this one is not encoded yet: the newest is, once an ack made room.
        if real && !self.first && !self.want_key {
            let a = self.pacer.gate(0, now_ms);
            self.apply(a);
            if !a.send {
                return Ok(());
            }
        }
        let force = self.first || self.want_key;
        let (w, h) = self.out_size;
        let ts = self.ts_us();
        self.next_encode_ms = now_ms + 1000.0 / f64::from(self.fps.max(1));
        if real {
            let (nv12, scratch) = (&mut self.nv12, &mut self.scratch);
            let ok = self.cap.with_picture(|pic| bgra_to_nv12(&pic, w, h, scratch, nv12)).unwrap_or(false);
            self.dirty = false;
            if !ok {
                self.counters.busy += 1;
                return Ok(());
            }
            if self.refiner.on_picture(now_ms) {
                self.encoder_bitrate(Some(self.pacer.kbps()));
            }
        } else if self.nv12.is_empty() {
            return Ok(());
        }
        let Mode::Video(enc) = &mut self.mode else { return Ok(()) };
        let frames = enc.encode(&self.nv12, ts, force)?;
        if real {
            self.real_inputs = enc.inputs;
            self.repeats = 0;
        } else {
            self.repeats += 1;
            self.repeat_feeds += 1;
        }
        if self.diag && !frames.is_empty() && !self.first_output_logged {
            self.first_output_logged = true;
            eprintln!("diag first_output inputs={} ms={}", enc.inputs, self.started.elapsed().as_millis());
        }
        if force {
            self.first = false;
            self.want_key = false;
        }
        for f in frames {
            self.emit(out, f, now_ms);
        }
        Ok(())
    }

    fn emit(&mut self, out: &mut Out, f: EncodedFrame, now_ms: f64) {
        self.pacer.on_bytes(f.data.len(), now_ms);
        let a = self.pacer.on_frame(f.ts_us, f.key, now_ms);
        self.apply(a);
        if !a.send {
            return;
        }
        if !self.config_sent {
            if !f.key {
                return;
            }
            let Mode::Video(enc) = &self.mode else { return };
            let Some(cs) = enc.codec_string() else { return };
            out.video(&StreamFrame::h264_config(self.out_size.0, self.out_size.1, &cs));
            self.config_sent = true;
            if self.diag && !self.first_config_logged {
                self.first_config_logged = true;
                eprintln!("diag first_config ms={}", self.started.elapsed().as_millis());
            }
        }
        if self.diag && f.key && !self.first_key_logged {
            self.first_key_logged = true;
            eprintln!("diag first_keyframe ms={}", self.started.elapsed().as_millis());
        }
        if let Some(frame) = StreamFrame::frame(f.ts_us, f.key, &f.data) {
            out.video(&frame);
            self.counters.record_sent(f.data.len(), f.key);
            self.refiner.on_sent(f.data.len(), self.pacer.kbps(), now_ms);
        }
    }

    fn encoder_bitrate(&mut self, kbps: Option<u32>) {
        self.apply(PacerAction { new_kbps: kbps, ..Default::default() });
    }

    fn stills_tick(&mut self, out: &mut Out, now_ms: f64) {
        if now_ms < self.next_tick_ms {
            return;
        }
        self.next_tick_ms = now_ms + TICK_MS as f64;
        let have = self.cap.has_picture();
        let Mode::Stills { plan, quality } = &mut self.mode else { return };
        if !plan.tick(now_ms, have, &self.pacer) {
            return;
        }
        let (w, h) = self.out_size;
        let q = *quality;
        let jpeg = self.cap.with_picture(|pic| {
            let img = Image { width: pic.width, height: pic.height, stride: pic.stride, format: PixelFormat::Bgra, data: pic.data };
            pictures::jpeg_encode(&img, q, Some((w.min(pic.width), h.min(pic.height))))
        });
        let Some(Ok(jpeg)) = jpeg else {
            plan.picture_failed();
            self.counters.busy += 1;
            return;
        };
        let ts = self.started.elapsed().as_micros() as i64;
        let a = plan.picture_ready(&mut self.pacer, ts, now_ms);
        if !a.send {
            return;
        }
        if !self.config_sent {
            out.video(&StreamFrame::jpeg_config(w, h));
            self.config_sent = true;
        }
        if let Some(frame) = StreamFrame::frame(ts, true, &jpeg) {
            out.video(&frame);
            self.counters.record_sent(jpeg.len(), true);
        }
    }
}

/// Windows gives the pointer in pixels, already as large as the display's scale and the person's own setting make it.
fn shape_event(id: &str, shape: &CursorImage, scale: f64) -> Option<CursorShape> {
    let img = Image::tight(shape.width, shape.height, PixelFormat::Bgra, &shape.bgra);
    pictures::cursor_shape(id, &img, f64::from(shape.hot_x), f64::from(shape.hot_y), scale).ok()
}

fn spawn_reader(tx: Sender<Msg>) {
    std::thread::spawn(move || {
        let mut stdin = std::io::stdin().lock();
        let mut reader = WireReader::new();
        let mut buf = vec![0u8; 65536];
        loop {
            let n = match stdin.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => n,
            };
            for m in reader.feed(&buf[..n]) {
                if m.kind != TYPE_CONTROL {
                    continue;
                }
                let msg = match parse_op(&m.payload) {
                    Ok(op) => Msg::Op(op),
                    Err(why) => Msg::Bad(why),
                };
                if tx.send(msg).is_err() {
                    return;
                }
            }
            if reader.failed() {
                let _ = tx.send(Msg::Bad("the control wire is broken".to_string()));
                break;
            }
        }
        let _ = tx.send(Msg::Eof);
    });
}

/// Runs the helper until the engine says `shutdown` or closes stdin. Returns the exit code.
pub fn run(opts: Options) -> i32 {
    display::make_dpi_aware();
    encoder::init_thread();
    let (tx, rx): (Sender<Msg>, Receiver<Msg>) = channel();
    spawn_reader(tx);
    let mut h = Helper {
        clock: Instant::now(),
        opts,
        out: Out { stdout: std::io::stdout(), broken: false, stands: Vec::new() },
        injector: Injector::new(WinInput::new()),
        stream: None,
        refused_at: None,
        clipboard: Clipboard::default(),
        clipboard_looked: Instant::now(),
    };
    // No `responsible`: Windows has no grants, and the engine reads a `ready` without it as "nothing to ask for".
    let video = if opts.no_h264 || !encoder::available() || encoder::list().is_empty() {
        ReadyVideo { encoder: "stills".into(), vaapi_h264: false, note: Some(NO_H264_LINE.into()) }
    } else {
        ReadyVideo { encoder: "h264-mf".into(), vaapi_h264: false, note: None }
    };
    h.out.event(&Event::Ready(Ready { version: moss_screen_core::PROTOCOL_VERSION, pid: std::process::id(), responsible: None, video: Some(video), clipboard: true }));
    'run: loop {
        let first = if h.stream.is_some() {
            match rx.try_recv() {
                Ok(m) => Some(m),
                Err(TryRecvError::Empty) => None,
                Err(TryRecvError::Disconnected) => break,
            }
        } else {
            match rx.recv_timeout(Duration::from_millis(500)) {
                Ok(m) => Some(m),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => break,
            }
        };
        let mut next = first;
        while let Some(m) = next.take() {
            match m {
                Msg::Op(op) => {
                    if !h.handle(op) {
                        break 'run;
                    }
                }
                Msg::Bad(why) => h.out.error(&why),
                Msg::Eof => break 'run,
            }
            next = rx.try_recv().ok();
        }
        if h.out.broken {
            break;
        }
        h.look_at_clipboard();
        if h.stream.is_some() {
            h.pump();
        }
    }
    // The engine is gone or going: what it held down for a viewer is let go first, then the stream ends.
    h.release_inputs();
    h.stop(StopReason::Shutdown);
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_notice_sentence_is_fixed_and_short() {
        for s in FIXED_SENTENCES {
            assert!(!s.is_empty() && s.encode_utf16().count() <= 200, "{s}");
            // Nothing that looks like a path, a window or a user.
            assert!(!s.contains('\\') && !s.contains(":/") && !s.contains('"'), "{s}");
        }
    }

    #[test]
    fn a_line_stands_until_it_is_over_and_is_taken_back_once() {
        // (Nothing is written: its stdout counts as gone.)
        let mut out = Out { stdout: std::io::stdout(), broken: true, stands: Vec::new() };
        out.notice(ENCODER_FAILED_LINE);
        out.notice(LOCKED_LINE);
        out.notice(LOCKED_LINE);
        out.brief_notice(crate::injector::REFUSED);
        assert_eq!(out.stands, [ENCODER_FAILED_LINE, LOCKED_LINE]);
        out.notice_over(LOCKED_LINE, BACK_LINE);
        out.notice_over(RESIZE_FAILED_LINE, VIDEO_LINE);
        assert_eq!(out.stands, [ENCODER_FAILED_LINE]);
        out.notice_over(ENCODER_FAILED_LINE, VIDEO_LINE);
        assert!(out.stands.is_empty());
    }

    #[test]
    fn a_notice_goes_out_as_a_notice_event() {
        let e = Notice::event(LOCKED_LINE);
        let j = serde_json::to_value(&e).unwrap();
        assert_eq!(j["ev"], "notice");
        assert_eq!(j["text"], LOCKED_LINE);
        assert!(j.get("brief").is_none(), "it stays until it is over");
        assert_eq!(serde_json::to_value(Notice::over(LOCKED_LINE, BACK_LINE)).unwrap(), serde_json::json!({"ev": "notice", "text": BACK_LINE, "brief": true, "over": LOCKED_LINE}));
    }
}
