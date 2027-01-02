//! Watching a tab (`browser.watchable`, `browser.stream`): the computer streams a tab it drives to this phone as video on a
//! link stream of its own, and the phone shows it. The format is the engine's (`packages/core/src/browser/stream.ts`):
//! the computer opens a stream labelled `browser.stream` whose header's meta names the stream id `browser.stream`
//! answered; every write on it is one link frame holding one stream frame (16 bytes: version, kind, flags, reserved,
//! timestamp, payload length; then the payload); the phone answers each frame it decoded, or dropped, with an ack frame
//! on the same stream, in order.
//!
//! * A phone serves no streams, except these: a stream is taken only when its label is `browser.stream` and its id is
//!   one this phone asked for (a `watch_tab` call is waiting for it, or has registered the id the answer named). Every
//!   other stream is reset as before. The computer opens the stream before its answer reaches the phone, so a
//!   `browser.stream` stream that arrives while a `watch_tab` call is in flight waits for that answer (a few seconds, a
//!   few streams at most); with no call in flight it is reset at once.
//! * What the computer sends is bounded and never trusted: a link frame is at most a stream frame's header and `MAX_PAYLOAD`, a stream frame's
//!   own length is checked against it and against `MAX_PAYLOAD`, a config and an end are at most `SMALL_PAYLOAD`, and
//!   what is read but not yet taken by the app is at most `QUEUE_FRAMES` frames and `QUEUE_BYTES` bytes (the reader
//!   stops reading, and the stream's own flow control stops the computer). A frame that isn't one ends that watch and
//!   resets its stream; it never ends the link.
//! * The app takes frames with `next_frame` (video never goes through `next_event`: its queue drops its oldest) and
//!   acknowledges each, decoded or dropped, with `ack(timestamp)`. The core writes the acks in the order the frames
//!   were handed out; one ack covers every frame handed out before it too (those were dropped).

use std::{
    collections::{HashMap, VecDeque},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex as StdMutex, PoisonError,
    },
    time::Duration,
};

use iroh::endpoint::{RecvStream, SendStream, VarInt};
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, watch, Notify, OwnedSemaphorePermit, Semaphore};

use super::{tab_input, Inner, Session, DIAL_TIMEOUT, HELLO_TIMEOUT};
use super::tab_input::{parse_replies, InputQueue, TabInput, LINE_MAX};
use crate::{
    cbor::Cbor,
    engine::{watchable, whose},
    error::CoreError,
    names::computers_words,
    net::{self, RESET_NOT_FOUND},
    visible::unshown,
};

/// The link stream's label (`STREAM_LINK_LABEL`).
pub const STREAM_LABEL: &str = "browser.stream";
const FRAME_VERSION: u8 = 1;
const HEADER: usize = 16;
/// The most a stream frame's payload may be (`STREAM_MAX_PAYLOAD`: 16 MiB).
pub const MAX_PAYLOAD: usize = 16 * 1024 * 1024;
/// The most one link frame holding a stream frame may be: its header and the largest payload.
const FRAME_MAX: usize = HEADER + MAX_PAYLOAD;
/// A config's or an ended frame's JSON is small; anything longer than this is not one.
const SMALL_PAYLOAD: usize = 64 * 1024;
/// A picture's sides and area (`MAX_VIEWPORT_PIXELS`, 7680x4320), as the engine holds them.
const SIDE_MAX: u64 = 16_384;
const AREA_MAX: u64 = 7680 * 4320;
const CODEC_STRING_MAX: usize = 64;
const RESET_ABORTED: u32 = 1;
/// The frames in flight the phone asks the computer to allow before it waits for an ack (`browser.stream`'s `window`).
const WATCH_WINDOW: u32 = 4;
/// Frames read and not yet taken by the app, and their bytes (in KiB permits).
const QUEUE_FRAMES: usize = 8;
const QUEUE_BYTES: usize = 24 * 1024 * 1024;
/// Frames handed out and not yet acknowledged that the core remembers (the window is at most 8).
const OUTSTANDING_MAX: usize = 256;
/// How long a stream that arrived early waits for its answer, how many wait at once, and how long `watch_tab` waits for
/// the computer to open the stream after it answered.
const PARK_MAX: Duration = Duration::from_secs(15);
const PARKED_MAX: usize = 4;
const ARRIVE_MAX: Duration = Duration::from_secs(15);
const STOP_CALL: Duration = Duration::from_secs(5);
pub(super) const TAKE_CALL: Duration = Duration::from_secs(30);

// ---------------------------------------------------------------------------------------------------------------
// What the app sees
// ---------------------------------------------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum TabCodec {
    /// H.264 in Annex B, the SPS and PPS in band before each keyframe.
    H264,
    /// HEVC in Annex B, the VPS, SPS and PPS in band before each keyframe: a watched screen's, and only for a phone that named it.
    Hevc,
    /// VP8: iPhones have no decoder for it.
    Vp8,
    /// Every frame is a whole JPEG picture.
    Jpeg,
}

/// Why a watch ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum TabEnd {
    /// The computer stopped the stream (this phone asked, or the person did on the computer).
    Stopped,
    /// The tab was closed.
    Closed,
    /// The computer couldn't go on streaming (`computers_message` says what it said).
    Failed,
    /// The link dropped or the computer ended the stream without a word.
    LinkLost,
    /// The computer sent something that isn't the stream's format; the watch was ended and the link kept.
    Broken,
}

/// What a watch brings, in order: a config, then frames (a keyframe first, and after each new config), then the end.
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum TabFrame {
    /// The encoder's settings. For `Jpeg` the width and height are the tab's viewport; the picture's own size is the one to draw at.
    Config { codec: TabCodec, width: u32, height: u32, codec_string: String },
    /// The computer says the page isn't taking the person's input right now (a line it wrote back on the input stream, once
    /// for a run of failures): show its sentence. The tab stays taken; the person can try again or give it back.
    InputFailed { computers_message: String, code: String },
    /// One encoded frame; acknowledge it with `ack(timestamp_us)` once it is decoded or dropped.
    Frame { key: bool, timestamp_us: i64, data: Vec<u8> },
    /// The last thing a watch brings; `next_frame` returns None after it.
    Ended { reason: TabEnd, computers_message: Option<String> },
}

// ---------------------------------------------------------------------------------------------------------------
// The format
// ---------------------------------------------------------------------------------------------------------------

/// One link frame as a stream frame. `Ok(None)` is a frame of a kind this doesn't read (skipped by its own length, as
/// the engine's readers do); an error is a frame that isn't one, in the core's own words.
pub fn parse_frame(f: &[u8], have_config: bool) -> Result<Option<TabFrame>, &'static str> {
    if f.len() < HEADER {
        return Err("a stream frame is shorter than its header");
    }
    if f[0] != FRAME_VERSION {
        return Err("a stream frame of a version this phone doesn't read");
    }
    let len = u32::from_be_bytes([f[12], f[13], f[14], f[15]]) as usize;
    if len > MAX_PAYLOAD {
        return Err("a stream frame's payload is longer than the format allows");
    }
    if f.len() != HEADER + len {
        return Err("a stream frame's length doesn't match its bytes");
    }
    let payload = &f[HEADER..];
    match f[1] {
        1 => {
            if len > SMALL_PAYLOAD {
                return Err("a stream config that is far too long");
            }
            let v: Value = serde_json::from_slice(payload).map_err(|_| "a stream config that isn't JSON")?;
            let codec = match v.get("codec").and_then(Value::as_str) {
                Some("h264") => TabCodec::H264,
                Some("hevc") => TabCodec::Hevc,
                Some("vp8") => TabCodec::Vp8,
                Some("jpeg") => TabCodec::Jpeg,
                _ => return Err("a stream config with a codec this phone doesn't know"),
            };
            let side = |k: &str| v.get(k).and_then(Value::as_u64).filter(|n| (1..=SIDE_MAX).contains(n));
            let (Some(w), Some(h)) = (side("width"), side("height")) else { return Err("a stream config with a size that isn't one") };
            if w * h > AREA_MAX {
                return Err("a stream config larger than the format allows");
            }
            let cs = v.get("codecString").and_then(Value::as_str).filter(|s| s.chars().count() <= CODEC_STRING_MAX && !s.chars().any(unshown));
            let Some(cs) = cs else { return Err("a stream config with a codec string that isn't one") };
            Ok(Some(TabFrame::Config { codec, width: w as u32, height: h as u32, codec_string: cs.to_string() }))
        }
        2 => {
            if !have_config {
                return Err("a stream frame before the stream's config");
            }
            let ts = i64::from_be_bytes([f[4], f[5], f[6], f[7], f[8], f[9], f[10], f[11]]);
            Ok(Some(TabFrame::Frame { key: f[2] & 1 == 1, timestamp_us: ts, data: payload.to_vec() }))
        }
        3 => {
            if len > SMALL_PAYLOAD {
                return Err("a stream end that is far too long");
            }
            let v: Value = serde_json::from_slice(payload).map_err(|_| "a stream end that isn't JSON")?;
            if !v.is_object() {
                return Err("a stream end that isn't an object");
            }
            let reason = match v.get("reason").and_then(Value::as_str) {
                Some("stopped") => TabEnd::Stopped,
                Some("closed") => TabEnd::Closed,
                _ => TabEnd::Failed,
            };
            let message = v.get("message").and_then(Value::as_str).map(|m| computers_words(m, 300));
            Ok(Some(TabFrame::Ended { reason, computers_message: message }))
        }
        _ => Ok(None),
    }
}

/// The receiver's ack for the frame stamped `timestamp_us`: the header with kind 4 and no payload.
pub fn ack_frame(timestamp_us: i64) -> Vec<u8> {
    ack_with(timestamp_us, false)
}

/// An ack, with bit 0 of its flags set when the receiver asks for a keyframe (`STREAM_ACK_NEED_KEYFRAME`): it couldn't
/// decode a frame. The timestamp names the newest frame seen (0 before any).
pub fn ack_with(timestamp_us: i64, need_keyframe: bool) -> Vec<u8> {
    let mut out = vec![0u8; HEADER];
    out[0] = FRAME_VERSION;
    out[1] = 4;
    out[2] = u8::from(need_keyframe);
    out[4..12].copy_from_slice(&timestamp_us.to_be_bytes());
    out
}

/// A link stream's first frame (`["S", label, priority, meta]`): the stream id and tab, when it is a `browser.stream`
/// stream of the format's version with a well-formed meta; None for every other stream.
pub fn stream_header(head: &Cbor) -> Option<(String, String)> {
    let a = head.as_array()?;
    if a.first()?.as_str()? != "S" || a.get(1)?.as_str()? != STREAM_LABEL {
        return None;
    }
    let meta = a.get(3)?;
    if meta.get("v")?.as_f64()? != 1.0 {
        return None;
    }
    let clean = |k: &str| meta.get(k).and_then(Cbor::as_str).filter(|s| !s.is_empty() && s.encode_utf16().count() <= 128 && !s.chars().any(unshown)).map(str::to_string);
    Some((clean("stream")?, clean("tab")?))
}

/// What the computer says about the path it sends over, in the answer to `browser.stream` or the link stream's meta (both
/// optional: a computer that says neither reads as not relayed, no mode): `relayed` (the link goes through a slow relay, so
/// the computer sends no video) and `mode` (`"stills"`: a picture about once a second).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PathNote {
    pub relayed: bool,
    pub mode: Option<String>,
}

impl PathNote {
    /// From an answer's or a meta's fields, however they came as JSON; anything that isn't a bool or a short clean word is ignored.
    pub fn from_json(v: &Value) -> PathNote {
        PathNote {
            relayed: v.get("relayed").and_then(Value::as_bool).unwrap_or(false),
            mode: v.get("mode").and_then(Value::as_str).filter(|m| !m.is_empty() && m.chars().count() <= 32 && !m.chars().any(unshown)).map(str::to_string),
        }
    }
    fn from_meta(head: &Cbor) -> PathNote {
        let meta = head.as_array().and_then(|a| a.get(3));
        PathNote {
            relayed: meta.and_then(|m| m.get("relayed")).and_then(Cbor::as_bool).unwrap_or(false),
            mode: meta.and_then(|m| m.get("mode")).and_then(Cbor::as_str).filter(|m| !m.is_empty() && m.chars().count() <= 32 && !m.chars().any(unshown)).map(str::to_string),
        }
    }
    fn merge(&mut self, other: PathNote) {
        self.relayed |= other.relayed;
        if self.mode.is_none() {
            self.mode = other.mode;
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The book of watches a session keeps
// ---------------------------------------------------------------------------------------------------------------

/// What the reader hands the app: a frame, holding its room in the queue's byte budget until the app has it.
struct Item {
    frame: TabFrame,
    _room: OwnedSemaphorePermit,
}

/// One watch's state, shared by the app's `TabWatch`, the reader of its stream and the writer of its acks.
pub(super) struct WatchShared {
    stream: String,
    tab: String,
    /// The environment the tab is on; None: the one this phone is linked to.
    on: Option<String>,
    /// The computer's stream for this watch was taken (once).
    taken: AtomicBool,
    /// The app stopped, or the watch ended: readers and the app's waits stop.
    stop_tx: watch::Sender<bool>,
    stop_rx: watch::Receiver<bool>,
    /// The watch ended by itself (the end was read, the stream broke or the link dropped): no `on: false` is needed.
    over: AtomicBool,
    room: Arc<Semaphore>,
    tx: StdMutex<Option<mpsc::Sender<Item>>>,
    rx: tokio::sync::Mutex<mpsc::Receiver<Item>>,
    /// Timestamps handed out and not yet acknowledged, oldest first, and the writer's queue: both under one lock so
    /// acks enter the queue in the order the frames were handed out.
    acks: StdMutex<AckState>,
    arrived: StdMutex<Option<oneshot::Sender<()>>>,
    /// What the answer and the stream's meta said about the path (a relay, stills).
    path: StdMutex<PathNote>,
    /// The person holds the tab (`take`), and the stream of their input to it (`tab_input.rs`).
    held: AtomicBool,
    input: StdMutex<Option<Arc<InputQueue>>>,
}

struct AckState {
    outstanding: VecDeque<i64>,
    /// The timestamp of the frame handed out last (0 before any).
    newest: i64,
    out: Option<tokio::sync::mpsc::UnboundedSender<Vec<u8>>>,
    out_rx: Option<tokio::sync::mpsc::UnboundedReceiver<Vec<u8>>>,
}

impl WatchShared {
    fn new(stream: String, tab: String, on: Option<String>) -> (Arc<Self>, oneshot::Receiver<()>) {
        let (tx, rx) = mpsc::channel(QUEUE_FRAMES);
        let (stop_tx, stop_rx) = watch::channel(false);
        let (out, out_rx) = tokio::sync::mpsc::unbounded_channel();
        let (arrived, arrived_rx) = oneshot::channel();
        let w = Arc::new(WatchShared {
            stream,
            tab,
            on,
            taken: AtomicBool::new(false),
            stop_tx,
            stop_rx,
            over: AtomicBool::new(false),
            room: Arc::new(Semaphore::new(QUEUE_BYTES / 1024)),
            tx: StdMutex::new(Some(tx)),
            rx: tokio::sync::Mutex::new(rx),
            acks: StdMutex::new(AckState { outstanding: VecDeque::new(), newest: 0, out: Some(out), out_rx: Some(out_rx) }),
            arrived: StdMutex::new(Some(arrived)),
            path: StdMutex::new(PathNote::default()),
            held: AtomicBool::new(false),
            input: StdMutex::new(None),
        });
        (w, arrived_rx)
    }

    fn stopped(&self) -> bool {
        *self.stop_rx.borrow()
    }

    /// The person's input stream ends (what was queued is still written) and the tab is no longer held from here.
    fn drop_input(&self) {
        self.held.store(false, Ordering::Release);
        if let Some(q) = self.input.lock().unwrap_or_else(PoisonError::into_inner).take() {
            q.close();
        }
    }

    /// Stops the watch for the app and every task of it, and closes its ack queue.
    fn stop(&self) {
        self.drop_input();
        let _ = self.stop_tx.send(true);
        self.acks.lock().unwrap_or_else(PoisonError::into_inner).out = None;
    }

    /// The frame stamped `timestamp_us` was decoded or dropped: its ack, and the acks of the frames handed out before it
    /// (dropped), enter the writer's queue in the order the frames were handed out. A timestamp not waiting is ignored.
    fn ack(&self, timestamp_us: i64) {
        let mut a = self.acks.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(at) = a.outstanding.iter().position(|t| *t == timestamp_us) else { return };
        let due: Vec<i64> = a.outstanding.drain(..=at).collect();
        if let Some(out) = a.out.as_ref() {
            for t in due {
                let _ = out.send(ack_frame(t));
            }
        }
    }

    /// Asks the computer for a keyframe: an ack with the need-keyframe bit, naming the newest frame handed out.
    fn request_keyframe(&self) {
        let a = self.acks.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(out) = a.out.as_ref() {
            let _ = out.send(ack_with(a.newest, true));
        }
    }

    /// Hands a frame to the app's queue, waiting for room (which stops the reader reading). False once stopped.
    async fn deliver(&self, frame: TabFrame) -> bool {
        let Some(tx) = self.tx.lock().unwrap_or_else(PoisonError::into_inner).clone() else { return false };
        let kib = match &frame {
            TabFrame::Frame { data, .. } => data.len().div_ceil(1024).max(1),
            _ => 1,
        };
        let mut stop = self.stop_rx.clone();
        if *stop.borrow() {
            return false;
        }
        let room = tokio::select! {
            r = self.room.clone().acquire_many_owned(kib as u32) => match r { Ok(p) => p, Err(_) => return false },
            _ = stop.changed() => return false,
        };
        let sent = tokio::select! {
            r = tx.send(Item { frame, _room: room }) => r.is_ok(),
            _ = stop.changed() => false,
        };
        sent
    }
}

#[derive(Default)]
struct BookState {
    /// `watch_tab` calls waiting for the computer's answer.
    calls: usize,
    parked: usize,
    by_stream: HashMap<String, Arc<WatchShared>>,
}

/// The watches of one session (one connection's link): the streams this phone asked for. Streams of an earlier
/// connection are never matched here: a new session starts with an empty book.
#[derive(Default)]
pub(super) struct WatchBook {
    state: StdMutex<BookState>,
    changed: Notify,
}

impl WatchBook {
    fn state(&self) -> std::sync::MutexGuard<'_, BookState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn register(&self, w: &Arc<WatchShared>) -> Result<(), CoreError> {
        let mut g = self.state();
        if g.by_stream.values().any(|x| x.tab == w.tab) || g.by_stream.contains_key(&w.stream) {
            return Err(CoreError::refused("this tab is already being watched"));
        }
        g.by_stream.insert(w.stream.clone(), w.clone());
        drop(g);
        self.changed.notify_waiters();
        Ok(())
    }

    fn remove(&self, stream: &str) {
        self.state().by_stream.remove(stream);
    }

    /// The watch that asked for this stream, once. A stream that arrives before its answer waits for it while a call is
    /// in flight; with none in flight, or when the wait is over, or when too many wait, it is nobody's.
    async fn claim(&self, stream: &str, tab: &str) -> Option<Arc<WatchShared>> {
        let deadline = tokio::time::Instant::now() + PARK_MAX;
        let mut parked = false;
        let found = loop {
            let notified = self.changed.notified();
            {
                let mut g = self.state();
                if let Some(w) = g.by_stream.get(stream).cloned() {
                    break (w.tab == tab && !w.taken.swap(true, Ordering::AcqRel)).then_some(w);
                }
                if g.calls == 0 {
                    break None;
                }
                if !parked {
                    if g.parked >= PARKED_MAX {
                        break None;
                    }
                    g.parked += 1;
                    parked = true;
                }
            }
            if tokio::time::timeout_at(deadline, notified).await.is_err() {
                break None;
            }
        };
        if parked {
            self.state().parked -= 1;
        }
        found
    }
}

/// A `watch_tab` call in flight: streams that arrive meanwhile wait for its answer.
struct CallGuard(Arc<Session>);

impl CallGuard {
    fn new(s: &Arc<Session>) -> Self {
        s.watches.state().calls += 1;
        CallGuard(s.clone())
    }
}

impl Drop for CallGuard {
    fn drop(&mut self) {
        self.0.watches.state().calls -= 1;
        self.0.watches.changed.notify_waiters();
    }
}

/// Tells the computer to stop a stream this phone started but never came to hold (a `watch_tab` cancelled or failed
/// after its answer), unless disarmed.
struct StopOnDrop {
    s: Arc<Session>,
    shared: Arc<WatchShared>,
    armed: bool,
}

impl Drop for StopOnDrop {
    fn drop(&mut self) {
        if self.armed {
            // The watch never came to be held: its entry goes too, so the tab can be watched again and a late stream
            // finds nobody to claim it.
            release_watch(&self.s.watches, &self.shared);
            stop_call(self.s.clone(), &self.shared);
        }
    }
}

/// A watch that is given up before the app holds it: unregistered, and every task of it told to stop.
fn release_watch(book: &WatchBook, shared: &WatchShared) {
    book.remove(&shared.stream);
    shared.stop();
}

/// `browser.stream` with `on: false`, best effort, on the core's runtime.
fn stop_call(s: Arc<Session>, w: &WatchShared) {
    let params = whose(json!({ "id": w.tab, "on": false }), w.on.as_deref());
    crate::runtime::handle().spawn(async move {
        let _ = s.request("browser.stream", params, Some(STOP_CALL)).await;
    });
}

// ---------------------------------------------------------------------------------------------------------------
// The session's side: taking the computer's stream, reading it, writing its acks
// ---------------------------------------------------------------------------------------------------------------

impl Inner {
    /// Starts watching a tab (`browser.stream`, H.264 or JPEG, never VP8) and waits for the computer's stream.
    /// `stills`: whole pictures only, for a phone that can't decode the video.
    pub(super) async fn watch_tab(self: &Arc<Self>, tab: &str, max_kbps: Option<u32>, stills: bool, on: Option<String>) -> Result<Arc<TabWatch>, CoreError> {
        if tab.is_empty() || tab.encode_utf16().count() > 128 || tab.chars().any(unshown) {
            return Err(CoreError::invalid("not a tab's id"));
        }
        // An older MOSS would show a page of its own: whose they are is asked first.
        if on.is_some() {
            watchable(&**self, on.as_deref()).await?;
        }
        let s = self.session(DIAL_TIMEOUT + HELLO_TIMEOUT).await?;
        let call = CallGuard::new(&s);
        let mut params = json!({ "id": tab, "on": true, "codecs": if stills { json!(["jpeg"]) } else { json!(["h264", "jpeg"]) }, "window": WATCH_WINDOW });
        if let Some(k) = max_kbps {
            params["maxKbps"] = json!(k.clamp(50, 50_000));
        }
        let params = whose(params, on.as_deref());
        let t = self.options.call_timeout_ms;
        let answer = s.request("browser.stream", params, (t > 0).then(|| Duration::from_millis(t))).await?;
        let stream = answer.get("stream").and_then(Value::as_str).filter(|x| !x.is_empty() && x.encode_utf16().count() <= 128 && !x.chars().any(unshown)).ok_or_else(|| CoreError::protocol("browser.stream answered no stream"))?.to_string();
        let (shared, arrived) = WatchShared::new(stream.clone(), tab.to_string(), on);
        shared.path.lock().unwrap_or_else(PoisonError::into_inner).merge(PathNote::from_json(&answer));
        // A second watch of a tab already held here is refused without stopping the first (the computer answers a
        // second call for the same tab and device with the same stream).
        s.watches.register(&shared)?;
        drop(call);
        let mut guard = StopOnDrop { s: s.clone(), shared: shared.clone(), armed: true };
        let arrived = tokio::time::timeout(ARRIVE_MAX, arrived).await;
        if !matches!(arrived, Ok(Ok(()))) {
            // The guard, dropped here, unregisters it and tells the computer to stop.
            return Err(CoreError::offline("the computer didn't open the stream"));
        }
        guard.armed = false;
        Ok(Arc::new(TabWatch { shared, session: s }))
    }

    /// A stream the computer opened with the label `browser.stream`: taken when it is one this phone asked for, else
    /// reset. Runs to the end of the watch.
    pub(super) async fn take_watch_stream(self: Arc<Self>, s: Arc<Session>, head: &Cbor, mut send: SendStream, mut recv: RecvStream) {
        let claimed = match stream_header(head) {
            Some((stream, tab)) => s.watches.claim(&stream, &tab).await,
            None => None,
        };
        if let Some(w) = &claimed {
            w.path.lock().unwrap_or_else(PoisonError::into_inner).merge(PathNote::from_meta(head));
        }
        let Some(w) = claimed else {
            let _ = send.reset(VarInt::from_u32(RESET_NOT_FOUND));
            let _ = recv.stop(VarInt::from_u32(RESET_NOT_FOUND));
            return;
        };
        // The ack writer: one task, frames in order, each written whole once begun.
        let out_rx = w.acks.lock().unwrap_or_else(PoisonError::into_inner).out_rx.take();
        if let Some(rx) = out_rx {
            tokio::spawn(ack_writer(send, rx));
        }
        if let Some(a) = w.arrived.lock().unwrap_or_else(PoisonError::into_inner).take() {
            let _ = a.send(());
        }
        let (end, broken) = pump(&s, &w, &mut recv).await;
        // Its entry goes, and what is queued is the last the app hears: the end.
        w.over.store(true, Ordering::Release);
        s.watches.remove(&w.stream);
        if let Some(e) = end {
            let _ = w.deliver(e).await;
        }
        if broken {
            let _ = recv.stop(VarInt::from_u32(RESET_ABORTED));
            stop_call(s.clone(), &w);
        }
        // The watch is over: the computer gives the tab back by itself, and the input stream ends.
        w.drop_input();
        // Closing the sender ends the receiver after the frames queued; the app's `ack` writes nothing after this.
        w.tx.lock().unwrap_or_else(PoisonError::into_inner).take();
        w.acks.lock().unwrap_or_else(PoisonError::into_inner).out = None;
    }
}

/// Reads the stream's frames into the app's queue until it ends. Returns the last frame to hand the app (None when
/// the end frame was already delivered, or the app stopped) and whether the stream was broken by the computer.
async fn pump(s: &Session, w: &WatchShared, recv: &mut RecvStream) -> (Option<TabFrame>, bool) {
    let mut stop = w.stop_rx.clone();
    let mut have_config = false;
    loop {
        if *stop.borrow() {
            return (None, false);
        }
        let read = tokio::select! {
            r = net::read_frame(recv, FRAME_MAX) => r,
            _ = stop.changed() => return (None, false),
        };
        let f = match read {
            Ok(Some(f)) => f,
            Ok(None) => return (Some(TabFrame::Ended { reason: TabEnd::LinkLost, computers_message: None }), false),
            Err(CoreError::Protocol { .. }) => return broken(),
            Err(_) => return (Some(TabFrame::Ended { reason: TabEnd::LinkLost, computers_message: None }), false),
        };
        s.heard();
        match parse_frame(&f, have_config) {
            Ok(Some(frame)) => {
                let ended = matches!(frame, TabFrame::Ended { .. });
                have_config |= matches!(frame, TabFrame::Config { .. });
                if !w.deliver(frame).await {
                    return (None, false);
                }
                if ended {
                    return (None, false);
                }
            }
            Ok(None) => {}
            Err(_) => return broken(),
        }
    }
}

/// Reads what the computer writes back on the input stream until it ends or the watch stops: one link frame of at most
/// `LINE_MAX` bytes at a time, each reply handed to the app. A frame longer than that is refused, and nothing more is read
/// from this stream (the input itself goes on being written).
async fn input_replies(w: Arc<WatchShared>, mut recv: RecvStream) {
    let mut stop = w.stop_rx.clone();
    loop {
        let read = tokio::select! {
            r = net::read_frame(&mut recv, LINE_MAX) => r,
            _ = stop.changed() => return,
        };
        match read {
            Ok(Some(f)) => {
                let Some(replies) = parse_replies(&f) else { break };
                for r in replies {
                    if !w.deliver(TabFrame::InputFailed { computers_message: r.computers_message, code: r.code }).await {
                        return;
                    }
                }
            }
            Ok(None) | Err(CoreError::Offline { .. }) => return,
            Err(_) => break,
        }
    }
    let _ = recv.stop(VarInt::from_u32(RESET_ABORTED));
}

/// What a stream the computer broke ends with.
fn broken() -> (Option<TabFrame>, bool) {
    (Some(TabFrame::Ended { reason: TabEnd::Broken, computers_message: None }), true)
}

async fn ack_writer(mut send: SendStream, mut rx: tokio::sync::mpsc::UnboundedReceiver<Vec<u8>>) {
    while let Some(f) = rx.recv().await {
        if net::write_frame(&mut send, &f).await.is_err() {
            break;
        }
    }
    let _ = send.reset(VarInt::from_u32(RESET_ABORTED));
}

// ---------------------------------------------------------------------------------------------------------------
// What the app holds
// ---------------------------------------------------------------------------------------------------------------

/// A tab being watched: take its frames with `next_frame`, acknowledge each, `stop` when done (dropping it stops it).
#[derive(uniffi::Object)]
pub struct TabWatch {
    shared: Arc<WatchShared>,
    session: Arc<Session>,
}

impl std::fmt::Debug for TabWatch {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "TabWatch({})", self.shared.tab)
    }
}

#[uniffi::export]
impl TabWatch {
    /// The tab being watched.
    pub fn tab(&self) -> String {
        self.shared.tab.clone()
    }

    /// The id of this watch's stream, as a call about the watch names it (`browser.device`).
    pub fn stream(&self) -> String {
        self.shared.stream.clone()
    }

    /// The link to the computer goes through a slow relay: the computer sends no video, only pictures at a low rate. False
    /// from a computer that doesn't say.
    pub fn relayed(&self) -> bool {
        self.shared.path.lock().unwrap_or_else(PoisonError::into_inner).relayed
    }

    /// The computer's name for how it sends (`"stills"`), when it says.
    pub fn mode(&self) -> Option<String> {
        self.shared.path.lock().unwrap_or_else(PoisonError::into_inner).mode.clone()
    }

    /// The next thing the watch brings, waiting for it; None once it has ended (after `Ended`) or was stopped. Safe to
    /// abandon: a frame leaves the queue only in the step that returns it.
    pub async fn next_frame(&self) -> Option<TabFrame> {
        let w = &self.shared;
        let mut stop = w.stop_rx.clone();
        if *stop.borrow() {
            return None;
        }
        let item = {
            let mut rx = w.rx.lock().await;
            let got = tokio::select! {
                i = rx.recv() => i,
                _ = stop.changed() => None,
            };
            got
        }?;
        if let TabFrame::Frame { timestamp_us, .. } = &item.frame {
            let mut a = w.acks.lock().unwrap_or_else(PoisonError::into_inner);
            a.outstanding.push_back(*timestamp_us);
            a.newest = *timestamp_us;
            while a.outstanding.len() > OUTSTANDING_MAX {
                a.outstanding.pop_front();
            }
        }
        Some(item.frame)
    }

    /// The frame stamped `timestamp_us` was decoded, or dropped: tell the computer. The acks go out in the order the
    /// frames were handed out; frames handed out before this one are acknowledged first (they were dropped). A
    /// timestamp not waiting for an ack is ignored.
    pub fn ack(&self, timestamp_us: i64) -> Result<(), CoreError> {
        self.shared.ack(timestamp_us);
        Ok(())
    }

    /// A frame couldn't be decoded: ask the computer for a keyframe (it drops deltas until one, and answers at most one
    /// request in half a second). Acknowledge that frame with `ack` as usual.
    pub fn request_keyframe(&self) {
        self.shared.request_keyframe();
    }

    // Taking over the tab (tab_input.rs): a "tab watch" section of its own.

    /// Whether the tab is held from here (`take` worked and it wasn't given back or the watch ended).
    pub fn is_held(&self) -> bool {
        self.shared.held.load(Ordering::Acquire)
    }

    /// Takes the tab over (`browser.take`): the bot pauses, and `send_input` reaches the tab. Opens the input stream. The
    /// watch must be running. Taking a tab already held from here is a no-op.
    pub async fn take(&self) -> Result<(), CoreError> {
        let (shared, session) = (self.shared.clone(), self.session.clone());
        crate::runtime::spawn(async move {
            if shared.stopped() || shared.over.load(Ordering::Acquire) {
                return Err(CoreError::Closed { reason: "the watch has ended".into() });
            }
            if shared.held.swap(true, Ordering::AcqRel) {
                return Ok(());
            }
            let r = session.request("browser.take", whose(json!({ "id": shared.tab, "stream": shared.stream }), shared.on.as_deref()), Some(TAKE_CALL)).await;
            let taken = match r {
                Ok(v) if v.is_object() && v.get("ok").and_then(Value::as_bool) != Some(false) => Ok(()),
                Ok(_) => Err(CoreError::refused("the computer didn't let this phone take the tab")),
                Err(e) => Err(e),
            };
            if let Err(e) = taken {
                shared.held.store(false, Ordering::Release);
                return Err(e);
            }
            match tab_input::open(&session, &shared.stream).await {
                Ok((q, recv)) => {
                    tokio::spawn(input_replies(shared.clone(), recv));
                    *shared.input.lock().unwrap_or_else(PoisonError::into_inner) = Some(q);
                    // Given back, or the watch ended, while the stream opened.
                    if !shared.held.load(Ordering::Acquire) || shared.stopped() {
                        shared.drop_input();
                    }
                    Ok(())
                }
                Err(e) => {
                    shared.held.store(false, Ordering::Release);
                    let _ = session.request("browser.giveBack", whose(json!({ "id": shared.tab }), shared.on.as_deref()), Some(TAKE_CALL)).await;
                    Err(e)
                }
            }
        })
        .await
    }

    /// Gives the tab back (`browser.giveBack`): what was queued is written first, then the bot goes on. A tab not held
    /// from here is a no-op. The computer also gives it back by itself when the watch ends.
    pub async fn give_back(&self) -> Result<(), CoreError> {
        let (shared, session) = (self.shared.clone(), self.session.clone());
        crate::runtime::spawn(async move {
            if !shared.held.swap(false, Ordering::AcqRel) {
                return Ok(());
            }
            let q = shared.input.lock().unwrap_or_else(PoisonError::into_inner).take();
            if let Some(q) = q {
                q.finish().await;
            }
            session.request("browser.giveBack", whose(json!({ "id": shared.tab }), shared.on.as_deref()), Some(TAKE_CALL)).await.map(|_| ())
        })
        .await
    }

    /// The person's input to the tab, in the tab's own coordinates (the stream config's width and height). Refused while
    /// the tab isn't held from here. Moves and wheel steps may be dropped when the link is slow; clicks and keys never are.
    pub fn send_input(&self, event: TabInput) -> Result<(), CoreError> {
        let q = self.shared.input.lock().unwrap_or_else(PoisonError::into_inner).clone();
        match q {
            Some(q) if self.shared.held.load(Ordering::Acquire) => q.push(&event),
            _ => Err(CoreError::refused("the tab isn't taken over from this phone")),
        }
    }

    /// Stops watching: the computer is told (unless the watch ended by itself), the stream is reset, and `next_frame`
    /// returns None. Safe to call again.
    pub fn stop(&self) {
        if self.shared.stopped() {
            return;
        }
        // Read before the stop reaches the reader: it marks the watch over once it has stopped.
        let over = self.shared.over.load(Ordering::Acquire);
        self.shared.stop();
        self.session.watches.remove(&self.shared.stream);
        if !over {
            stop_call(self.session.clone(), &self.shared);
        }
    }
}

impl Drop for TabWatch {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(kind: u8, flags: u8, ts: i64, payload: &[u8]) -> Vec<u8> {
        let mut f = vec![FRAME_VERSION, kind, flags, 0];
        f.extend_from_slice(&ts.to_be_bytes());
        f.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        f.extend_from_slice(payload);
        f
    }

    fn config(codec: &str) -> Vec<u8> {
        frame(1, 0, 0, format!(r#"{{"codec":"{codec}","width":1280,"height":800,"codecString":"avc1.42E028"}}"#).as_bytes())
    }

    #[test]
    fn a_config_a_frame_and_an_end_parse() {
        assert_eq!(parse_frame(&config("h264"), false), Ok(Some(TabFrame::Config { codec: TabCodec::H264, width: 1280, height: 800, codec_string: "avc1.42E028".into() })));
        assert_eq!(parse_frame(&config("jpeg"), false).unwrap().unwrap(), TabFrame::Config { codec: TabCodec::Jpeg, width: 1280, height: 800, codec_string: "avc1.42E028".into() });
        let key = frame(2, 1, 1_000_000, &[0, 0, 0, 1, 0x65]);
        assert_eq!(parse_frame(&key, true), Ok(Some(TabFrame::Frame { key: true, timestamp_us: 1_000_000, data: vec![0, 0, 0, 1, 0x65] })));
        let delta = frame(2, 0, -5, &[1, 2]);
        assert_eq!(parse_frame(&delta, true), Ok(Some(TabFrame::Frame { key: false, timestamp_us: -5, data: vec![1, 2] })));
        let end = frame(3, 0, 0, br#"{"reason":"closed","message":"the tab closed"}"#);
        assert_eq!(parse_frame(&end, true), Ok(Some(TabFrame::Ended { reason: TabEnd::Closed, computers_message: Some("the tab closed".into()) })));
        let odd = frame(3, 0, 0, br#"{"reason":"something new"}"#);
        assert_eq!(parse_frame(&odd, true), Ok(Some(TabFrame::Ended { reason: TabEnd::Failed, computers_message: None })));
    }

    #[test]
    fn the_largest_legal_frame_parses_and_the_read_cap_holds_it() {
        let biggest = frame(2, 1, 9, &vec![7u8; MAX_PAYLOAD]);
        assert!(biggest.len() <= FRAME_MAX, "the cap on a link frame leaves room for the header");
        assert_eq!(FRAME_MAX, MAX_PAYLOAD + 16);
        assert!(matches!(parse_frame(&biggest, true), Ok(Some(TabFrame::Frame { key: true, timestamp_us: 9, .. }))));
    }

    #[test]
    fn what_is_not_a_frame_is_refused_and_an_unknown_kind_skipped() {
        assert!(parse_frame(&[1, 2, 3], false).is_err());
        let mut bad_version = frame(2, 1, 1, &[1]);
        bad_version[0] = 2;
        assert!(parse_frame(&bad_version, true).is_err());
        // The declared length must be the bytes there are.
        let mut long = frame(2, 1, 1, &[1, 2, 3]);
        long.pop();
        assert!(parse_frame(&long, true).is_err());
        // A frame longer than the format allows is refused before anything of it is read.
        let mut huge = frame(2, 1, 1, &[]);
        huge[12..16].copy_from_slice(&((MAX_PAYLOAD as u32) + 1).to_be_bytes());
        assert!(parse_frame(&huge, true).is_err());
        // A frame before the config is not one.
        assert!(parse_frame(&frame(2, 1, 1, &[1]), false).is_err());
        assert!(parse_frame(&frame(1, 0, 0, b"not json"), false).is_err());
        assert_eq!(
            parse_frame(&frame(1, 0, 0, br#"{"codec":"hevc","width":3024,"height":1964,"codecString":"hev1.1.6.L153.B0"}"#), false),
            Ok(Some(TabFrame::Config { codec: TabCodec::Hevc, width: 3024, height: 1964, codec_string: "hev1.1.6.L153.B0".into() }))
        );
        assert!(parse_frame(&frame(1, 0, 0, br#"{"codec":"av1","width":10,"height":10,"codecString":"x"}"#), false).is_err());
        assert!(parse_frame(&frame(1, 0, 0, br#"{"codec":"h264","width":0,"height":10,"codecString":"x"}"#), false).is_err());
        assert!(parse_frame(&frame(1, 0, 0, br#"{"codec":"h264","width":16384,"height":16384,"codecString":"x"}"#), false).is_err());
        assert!(parse_frame(&frame(1, 0, 0, br#"{"codec":"h264","width":10,"height":10,"codecString":"a\u200db"}"#), false).is_err());
        assert!(parse_frame(&frame(3, 0, 0, b"[]"), true).is_err());
        // Kinds this doesn't read (an ack, a newer one) are skipped by their own length.
        assert_eq!(parse_frame(&frame(4, 0, 7, &[]), true), Ok(None));
        assert_eq!(parse_frame(&frame(9, 0, 0, &[1, 2, 3]), true), Ok(None));
    }

    #[test]
    fn an_ack_is_the_header_with_kind_four() {
        let a = ack_frame(0x0102_0304_0506_0708);
        assert_eq!(a, vec![1, 4, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 0, 0, 0, 0]);
        assert_eq!(ack_frame(-1)[4..12], [0xff; 8]);
    }

    fn head(label: &str, meta: Cbor) -> Cbor {
        Cbor::Array(vec![Cbor::text("S"), Cbor::text(label), Cbor::text("screenshots"), meta])
    }

    fn meta(v: u64, stream: &str, tab: &str) -> Cbor {
        Cbor::map(vec![("v", Cbor::Uint(v)), ("stream", Cbor::text(stream)), ("tab", Cbor::text(tab)), ("computer", Cbor::text("Studio")), ("acks", Cbor::Bool(true))])
    }

    #[test]
    fn a_keyframe_request_is_an_ack_with_the_first_flag_bit() {
        assert_eq!(ack_with(7, true), vec![1, 4, 1, 0, 0, 0, 0, 0, 0, 0, 0, 7, 0, 0, 0, 0]);
        assert_eq!(ack_with(7, false), ack_frame(7));
        let (w, _book, mut out) = watch_for_test();
        w.request_keyframe();
        w.acks.lock().unwrap().outstanding.push_back(55);
        w.acks.lock().unwrap().newest = 55;
        w.request_keyframe();
        w.ack(55);
        let got: Vec<Vec<u8>> = std::iter::from_fn(|| out.try_recv().ok()).collect();
        // Before any frame it names 0; after one, the newest; and it never takes the place of the frame's own ack.
        assert_eq!(got, vec![ack_with(0, true), ack_with(55, true), ack_frame(55)]);
    }

    #[test]
    fn the_path_note_reads_the_answer_and_the_meta_and_an_older_computer_reads_as_not_relayed() {
        let answered = PathNote::from_json(&json!({ "stream": "bs_1", "relayed": true, "mode": "stills" }));
        assert_eq!(answered, PathNote { relayed: true, mode: Some("stills".into()) });
        assert_eq!(PathNote::from_json(&json!({ "stream": "bs_1", "window": 4 })), PathNote::default());
        // Not a bool, not a clean word: ignored.
        assert_eq!(PathNote::from_json(&json!({ "relayed": "yes", "mode": "a\u{200b}b" })), PathNote::default());
        let relayed_meta = Cbor::map(vec![("v", Cbor::Uint(1)), ("stream", Cbor::text("bs_1")), ("tab", Cbor::text("t")), ("relayed", Cbor::Bool(true)), ("mode", Cbor::text("stills"))]);
        assert_eq!(PathNote::from_meta(&head("browser.stream", relayed_meta)), PathNote { relayed: true, mode: Some("stills".into()) });
        assert_eq!(PathNote::from_meta(&head("browser.stream", meta(1, "bs_1", "t"))), PathNote::default());
        // The two merge: either one saying it is enough.
        let mut p = PathNote::default();
        p.merge(PathNote { relayed: true, mode: None });
        p.merge(PathNote { relayed: false, mode: Some("stills".into()) });
        assert_eq!(p, PathNote { relayed: true, mode: Some("stills".into()) });
    }

    #[test]
    fn only_a_browser_stream_with_a_good_meta_is_a_watch() {
        assert_eq!(stream_header(&head("browser.stream", meta(1, "bs_abc", "tab1"))), Some(("bs_abc".into(), "tab1".into())));
        assert_eq!(stream_header(&head("tree.transfer", meta(1, "bs_abc", "tab1"))), None);
        assert_eq!(stream_header(&head("browser.stream", meta(2, "bs_abc", "tab1"))), None);
        assert_eq!(stream_header(&head("browser.stream", meta(1, "", "tab1"))), None);
        assert_eq!(stream_header(&head("browser.stream", Cbor::Null)), None);
        assert_eq!(stream_header(&Cbor::Array(vec![Cbor::text("L")])), None);
    }

    // The book and the app's side, without a link: a watch registered, claimed once, frames handed out, acks in order.
    fn watch_for_test() -> (Arc<WatchShared>, WatchBook, tokio::sync::mpsc::UnboundedReceiver<Vec<u8>>) {
        let (w, _arrived) = WatchShared::new("bs_1".into(), "tab1".into(), None);
        let book = WatchBook::default();
        book.register(&w).unwrap();
        let out = w.acks.lock().unwrap().out_rx.take().unwrap();
        (w, book, out)
    }

    #[tokio::test]
    async fn a_stream_nobody_asked_for_is_nobodys_and_a_matching_one_is_taken_once() {
        let (w, book, _out) = watch_for_test();
        // No call in flight and no such id: nobody's, at once.
        assert!(book.claim("bs_other", "tab1").await.is_none());
        // The right id for another tab is nobody's, and does not use up the watch's stream.
        assert!(book.claim("bs_1", "tab2").await.is_none());
        assert!(book.claim("bs_1", "tab1").await.is_some());
        // The same stream a second time is refused.
        assert!(book.claim("bs_1", "tab1").await.is_none());
        // A second watch of the same tab is refused.
        let (w2, _a) = WatchShared::new("bs_2".into(), "tab1".into(), None);
        assert!(book.register(&w2).is_err());
        drop(w);
    }

    #[tokio::test]
    async fn a_watch_given_up_before_it_is_held_is_unregistered_and_its_stream_goes_unclaimed() {
        let (w, book, _out) = watch_for_test();
        release_watch(&book, &w);
        assert!(w.stopped());
        // Nobody claims its stream any more, and the tab can be watched again.
        assert!(book.claim("bs_1", "tab1").await.is_none());
        let (w2, _a) = WatchShared::new("bs_2".into(), "tab1".into(), None);
        assert!(book.register(&w2).is_ok());
    }

    #[tokio::test]
    async fn a_stream_that_comes_before_its_answer_waits_for_it() {
        let book = Arc::new(WatchBook::default());
        book.state().calls = 1;
        let b = book.clone();
        let early = tokio::spawn(async move { b.claim("bs_9", "tab9").await.is_some() });
        tokio::time::sleep(Duration::from_millis(50)).await;
        let (w, _a) = WatchShared::new("bs_9".into(), "tab9".into(), None);
        book.register(&w).unwrap();
        assert!(early.await.unwrap());
        // With the call over, an unknown stream is nobody's at once.
        book.state().calls = 0;
        assert!(book.claim("bs_x", "tab9").await.is_none());
    }

    #[tokio::test]
    async fn acks_go_out_in_the_order_the_frames_were_handed_out() {
        let (w, _book, mut out) = watch_for_test();
        w.acks.lock().unwrap().outstanding.extend([10, 20, 30]);
        // Acking the second acknowledges the first before it, then the second; the third is still waiting.
        w.ack(20);
        w.ack(99);
        w.ack(30);
        let got: Vec<Vec<u8>> = std::iter::from_fn(|| out.try_recv().ok()).collect();
        assert_eq!(got, vec![ack_frame(10), ack_frame(20), ack_frame(30)]);
    }
}
