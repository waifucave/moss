//! Watching and driving a display of the person's computer (`screen.displays`, `screen.watch`, `screen.stop`; protocol
//! `packages/protocol/src/screen.ts`). The phone asks with `screen.watch {display}`; the computer answers the session's
//! stream id and then OPENS a link stream labelled `screen.stream` to this phone, whose meta names that id and the display
//! (`{v: 1, stream, display, acks, window}`, and `relayed`, `mode: "stills"` on a relayed link). Its frames are the browser
//! stream's (`tab_watch.rs`: a 16-byte header, a config, H.264 Annex B frames or whole JPEG pictures, an ended), and the
//! phone acknowledges each frame it decoded or dropped on the same stream (kind 4, flags bit 0 = "I need a keyframe").
//!
//! * The phone takes a `screen.stream` stream only as it takes a tab's: on its own link session, when the stream id is the
//!   one its own `screen.watch` answered and the display is the one it asked for, once. Every other stream is reset. A
//!   stream that arrives while a `watch_screen` call is in flight waits for that answer (a few seconds, a few streams at
//!   most); with no call in flight it is reset at once.
//! * After the stream arrived the phone opens `screen.control` to the computer (`{stream}`): UTF-8 JSON lines both ways,
//!   each at most `CONTROL_LINE_MAX` bytes with its newline. Phone to computer: `ScreenInput` (`send_input`, one link frame
//!   a line; moves and wheel steps may be dropped when it backs up, clicks, keys and text never are). Computer to phone:
//!   `cursor` and `cursorShape` (`next_control_event`: every shape, in order, and only the newest cursor position).
//! * What the computer sends is bounded and never trusted, as on a tab's stream; a frame that isn't one ends that watch
//!   and resets its stream, never the link.
//! * A watch ends with exactly one `Ended`: the stream's own ended frame, the computer's `screen_ended` event for it, the
//!   stream's end, or the link's loss. `stop` ends the control stream (what was queued is written first) and then tells
//!   the computer (`screen.stop`).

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

use super::tab_watch::{ack_frame, ack_with, parse_frame, PathNote, TabEnd, TabFrame, MAX_PAYLOAD};
use super::{Inner, Session, DIAL_TIMEOUT, HELLO_TIMEOUT};
use crate::{
    bytes::from_b64,
    cbor::{encode, Cbor},
    engine::{screen_displays, whose},
    error::CoreError,
    names::computers_words,
    net::{self, RESET_NOT_FOUND},
    visible::unshown,
};

/// The video stream's label (`SCREEN_STREAM_LABEL`).
pub const SCREEN_STREAM_LABEL: &str = "screen.stream";
/// The input and cursor stream's label (`SCREEN_CONTROL_LABEL`).
pub const SCREEN_CONTROL_LABEL: &str = "screen.control";
/// A line on the control stream, its newline included (`SCREEN_CONTROL_LINE_MAX`).
pub const CONTROL_LINE_MAX: usize = 64 * 1024;
/// The most text one `text` input carries, in UTF-16 units (`SCREEN_TEXT_MAX`).
pub const TEXT_MAX: usize = 1024;
const HEADER: usize = 16;
/// The most one link frame holding a stream frame may be: its header and the largest payload.
const FRAME_MAX: usize = HEADER + MAX_PAYLOAD;
const RESET_ABORTED: u32 = 1;
/// Frames read and not yet taken by the app, and their bytes (in KiB permits).
const QUEUE_FRAMES: usize = 8;
const QUEUE_BYTES: usize = 24 * 1024 * 1024;
/// Frames handed out and not yet acknowledged that the core remembers (the window is at most 8).
const OUTSTANDING_MAX: usize = 256;
/// How long a stream that arrived early waits for its answer, how many wait at once, and how long `watch_screen` waits
/// for the computer to open the stream after it answered.
const PARK_MAX: Duration = Duration::from_secs(15);
const PARKED_MAX: usize = 4;
const ARRIVE_MAX: Duration = Duration::from_secs(15);
const STOP_CALL: Duration = Duration::from_secs(5);
/// Queued input lines past which moves and wheel steps are dropped, and past which even clicks and keys are refused.
const INPUT_SOFT_MAX: usize = 128;
const INPUT_HARD_MAX: usize = 1024;
/// How long `stop` waits for the queued input to be written before it tells the computer.
const FLUSH_WAIT: Duration = Duration::from_secs(2);
/// Cursor pictures waiting for the app: how many, and their bytes. The computer sends each shape once; past these the
/// oldest waiting one goes.
const SHAPES_MAX: usize = 64;
const SHAPE_BYTES_MAX: usize = 8 * 1024 * 1024;
/// A cursor shape's id, in UTF-16 units.
const SHAPE_ID_MAX: usize = 128;
/// The most a `notice` line's text may be, in UTF-16 units (`SCREEN_NOTICE_MAX`); a longer one is cut here.
const NOTICE_UNITS: usize = 256;
/// A point's magnitude in display points, as the protocol allows (`Point`), and a wheel step's.
const POINT_MAX: f64 = 1_000_000.0;
const WHEEL_MAX: f64 = 100_000.0;

// ---------------------------------------------------------------------------------------------------------------
// What the app sees
// ---------------------------------------------------------------------------------------------------------------

/// One thing the computer says on the control stream (`ScreenControlEvent`).
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum ScreenControlEvent {
    /// Where the pointer is, in the watched display's points from its top-left corner (it may lie outside the display when
    /// the pointer is on another one), and its shape's id.
    Cursor { x: f64, y: f64, shape_id: String },
    /// A shape's picture (PNG, its pixels the display's points), sent once before the first `Cursor` that names it, and its
    /// hotspot in the same units.
    CursorShape { shape_id: String, png: Vec<u8>, hotspot_x: f64, hotspot_y: f64 },
    /// One plain sentence from the computer about the watch (input it can't carry out, for one): the computer's words, cut
    /// to `NOTICE_UNITS` UTF-16 units and cleaned. A newer notice replaces an older one.
    Notice { text: String },
}

// ---------------------------------------------------------------------------------------------------------------
// The format
// ---------------------------------------------------------------------------------------------------------------

/// A link stream's first frame (`["S", label, priority, meta]`): the stream id and the display, when it is a
/// `screen.stream` stream of the format's version with a well-formed meta; None for every other stream.
pub fn screen_stream_header(head: &Cbor) -> Option<(String, u32)> {
    let a = head.as_array()?;
    if a.first()?.as_str()? != "S" || a.get(1)?.as_str()? != SCREEN_STREAM_LABEL {
        return None;
    }
    let meta = a.get(3)?;
    if meta.get("v")?.as_f64()? != 1.0 {
        return None;
    }
    let stream = meta.get("stream").and_then(Cbor::as_str).filter(|s| clean_id(s))?.to_string();
    let display = meta.get("display").and_then(Cbor::as_f64).and_then(display_id)?;
    Some((stream, display))
}

/// A display id as the protocol has it: a whole number from 0 to 2^32 - 1.
fn display_id(n: f64) -> Option<u32> {
    (n.is_finite() && n.fract() == 0.0 && (0.0..=u32::MAX as f64).contains(&n)).then_some(n as u32)
}

/// A session's stream id the phone hands back: 1 to 128 UTF-16 units, nothing hidden.
fn clean_id(s: &str) -> bool {
    !s.is_empty() && s.encode_utf16().count() <= 128 && !s.chars().any(unshown)
}

/// What the stream's meta says about the path (a relay, stills).
fn path_of_meta(head: &Cbor) -> PathNote {
    let meta = head.as_array().and_then(|a| a.get(3));
    PathNote {
        relayed: meta.and_then(|m| m.get("relayed")).and_then(Cbor::as_bool).unwrap_or(false),
        mode: meta.and_then(|m| m.get("mode")).and_then(Cbor::as_str).filter(|m| !m.is_empty() && m.chars().count() <= 32 && !m.chars().any(unshown)).map(str::to_string),
    }
}

/// Either one saying it is enough: a relay stays a relay, and a mode said first stays.
fn merge_path(into: &mut PathNote, other: PathNote) {
    into.relayed |= other.relayed;
    if into.mode.is_none() {
        into.mode = other.mode;
    }
}

fn finite_within(v: Option<&Value>, max: f64) -> Option<f64> {
    v.and_then(Value::as_f64).filter(|n| n.is_finite() && n.abs() <= max)
}

/// The app's `ScreenInput` (a JSON object) as the line the control stream carries, checked against the protocol's schema
/// and its line cap, and whether it may be dropped when the stream backs up (a move, a wheel step). What the computer would
/// ignore is refused here in plain words.
pub fn input_line(json: &str) -> Result<(Vec<u8>, bool), CoreError> {
    if json.len() >= CONTROL_LINE_MAX {
        return Err(CoreError::refused("that input is longer than one line of the control stream (64 KiB)"));
    }
    let v: Value = serde_json::from_str(json).map_err(|_| CoreError::invalid("a screen input isn't JSON"))?;
    let Some(o) = v.as_object() else { return Err(CoreError::invalid("a screen input is a JSON object")) };
    let point = |k: &str| finite_within(o.get(k), POINT_MAX).ok_or_else(|| CoreError::invalid("a screen input's point isn't a place on the display"));
    let mut out = serde_json::Map::new();
    let kind = o.get("kind").and_then(Value::as_str).unwrap_or("");
    out.insert("kind".into(), json!(kind));
    let droppable = match kind {
        "move" => {
            out.insert("x".into(), json!(point("x")?));
            out.insert("y".into(), json!(point("y")?));
            true
        }
        "down" | "up" => {
            let button = match o.get("button") {
                None | Some(Value::Null) => "left",
                Some(b) => match b.as_str() {
                    Some(s @ ("left" | "right" | "middle")) => s,
                    _ => return Err(CoreError::invalid("a button is left, right or middle")),
                },
            };
            let clicks = match o.get("clicks") {
                None | Some(Value::Null) => 1,
                Some(c) => c.as_u64().filter(|n| (1..=3).contains(n)).ok_or_else(|| CoreError::invalid("clicks are 1 to 3"))?,
            };
            out.insert("button".into(), json!(button));
            out.insert("x".into(), json!(point("x")?));
            out.insert("y".into(), json!(point("y")?));
            out.insert("clicks".into(), json!(clicks));
            false
        }
        "wheel" => {
            let step = |k: &str| finite_within(o.get(k), WHEEL_MAX).ok_or_else(|| CoreError::invalid("a wheel step is a number of pixels"));
            out.insert("dx".into(), json!(step("dx")?));
            out.insert("dy".into(), json!(step("dy")?));
            true
        }
        "keyDown" | "keyUp" => {
            let code = o.get("code").and_then(Value::as_u64).filter(|c| *c <= 0xffff).ok_or_else(|| CoreError::invalid("a key is a virtual key code from 0 to 65535"))?;
            out.insert("code".into(), json!(code));
            match o.get("flags") {
                None | Some(Value::Null) => {}
                Some(f) => {
                    let flags = f.as_array().ok_or_else(|| CoreError::invalid("a key's flags are a list"))?;
                    if flags.len() > 4 || !flags.iter().all(|x| matches!(x.as_str(), Some("shift" | "control" | "option" | "command"))) {
                        return Err(CoreError::invalid("a key's flags are at most shift, control, option and command"));
                    }
                    if !flags.is_empty() {
                        out.insert("flags".into(), Value::Array(flags.clone()));
                    }
                }
            }
            false
        }
        "text" => {
            let t = o.get("text").and_then(Value::as_str).unwrap_or("");
            let n = t.encode_utf16().count();
            if n == 0 || n > TEXT_MAX {
                return Err(CoreError::invalid("typed text is 1 to 1024 characters at a time"));
            }
            out.insert("text".into(), json!(t));
            false
        }
        _ => return Err(CoreError::invalid("a screen input is a move, down, up, wheel, keyDown, keyUp or text")),
    };
    let mut line = serde_json::to_vec(&Value::Object(out)).expect("JSON");
    line.push(b'\n');
    if line.len() > CONTROL_LINE_MAX {
        return Err(CoreError::refused("that input is longer than one line of the control stream (64 KiB)"));
    }
    Ok((line, droppable))
}

/// One line the computer wrote on the control stream as an event; None for a line this phone doesn't read (another `ev`,
/// a malformed one), which is skipped.
pub fn parse_control_line(line: &[u8]) -> Option<ScreenControlEvent> {
    let v: Value = serde_json::from_slice(line).ok()?;
    let shape_id = |v: &Value| v.get("shapeId").and_then(Value::as_str).filter(|s| s.encode_utf16().count() <= SHAPE_ID_MAX && !s.chars().any(unshown)).map(str::to_string);
    let num = |v: Option<&Value>| v.and_then(Value::as_f64).filter(|n| n.is_finite());
    match v.get("ev").and_then(Value::as_str)? {
        "cursor" => Some(ScreenControlEvent::Cursor { x: num(v.get("x"))?, y: num(v.get("y"))?, shape_id: shape_id(&v)? }),
        "cursorShape" => {
            let png = from_b64(v.get("png").and_then(Value::as_str)?)?;
            let h = v.get("hotspot")?;
            Some(ScreenControlEvent::CursorShape { shape_id: shape_id(&v)?, png, hotspot_x: num(h.get("x"))?, hotspot_y: num(h.get("y"))? })
        }
        "notice" => notice_text(v.get("text")?.as_str()?).map(|text| ScreenControlEvent::Notice { text }),
        _ => None,
    }
}

/// A notice's text: cut at `NOTICE_UNITS` UTF-16 units (never inside a character), a hidden character drawn as its escape
/// (the computer's words, `computers_words`), None when nothing but blanks is left.
fn notice_text(raw: &str) -> Option<String> {
    let mut units = 0;
    let cut: String = raw
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= NOTICE_UNITS
        })
        .collect();
    let text = computers_words(cut.trim(), NOTICE_UNITS);
    (!text.trim().is_empty()).then_some(text)
}

/// Cuts the control stream's bytes into lines, however the link frames them. A line longer than `CONTROL_LINE_MAX` is
/// refused (`None`), and nothing more is read.
#[derive(Default)]
pub struct LineCutter {
    partial: Vec<u8>,
}

impl LineCutter {
    pub fn push(&mut self, bytes: &[u8]) -> Option<Vec<Vec<u8>>> {
        let mut out = vec![];
        for piece in bytes.split_inclusive(|b| *b == b'\n') {
            self.partial.extend_from_slice(piece);
            if self.partial.len() > CONTROL_LINE_MAX {
                return None;
            }
            if self.partial.last() == Some(&b'\n') {
                let mut line = std::mem::take(&mut self.partial);
                line.pop();
                if line.last() == Some(&b'\r') {
                    line.pop();
                }
                if !line.is_empty() {
                    out.push(line);
                }
            }
        }
        Some(out)
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The input waiting to be written, and the events waiting for the app
// ---------------------------------------------------------------------------------------------------------------

struct LineState {
    /// (droppable, line), oldest first.
    q: VecDeque<(bool, Vec<u8>)>,
    closed: bool,
    dropped: u64,
}

/// The input lines waiting for the control stream's writer, bounded: moves and wheel steps may be dropped when it is
/// backed up (the newest takes the place of a droppable one behind it); clicks, keys and text make room by dropping the
/// oldest droppable line, and are refused only at the hard cap.
pub struct LineQueue {
    s: StdMutex<LineState>,
    notify: Notify,
    done: StdMutex<Option<oneshot::Receiver<()>>>,
}

impl Default for LineQueue {
    fn default() -> Self {
        LineQueue { s: StdMutex::new(LineState { q: VecDeque::new(), closed: false, dropped: 0 }), notify: Notify::new(), done: StdMutex::new(None) }
    }
}

impl LineQueue {
    fn state(&self) -> std::sync::MutexGuard<'_, LineState> {
        self.s.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn push(&self, droppable: bool, line: Vec<u8>) -> Result<(), CoreError> {
        let mut g = self.state();
        if g.closed {
            return Err(CoreError::offline("the screen isn't being controlled from here any more"));
        }
        if g.q.len() >= INPUT_SOFT_MAX {
            if droppable {
                if g.q.back().is_some_and(|(d, _)| *d) {
                    g.q.pop_back();
                    g.q.push_back((true, line));
                }
                g.dropped += 1;
                return Ok(());
            }
            if let Some(at) = g.q.iter().position(|(d, _)| *d) {
                g.q.remove(at);
                g.dropped += 1;
            } else if g.q.len() >= INPUT_HARD_MAX {
                return Err(CoreError::refused("too much input is waiting to be sent to the computer; try again in a moment"));
            }
        }
        g.q.push_back((droppable, line));
        drop(g);
        self.notify.notify_one();
        Ok(())
    }

    async fn next(&self) -> Option<Vec<u8>> {
        loop {
            let notified = self.notify.notified();
            {
                let mut g = self.state();
                if let Some((_, l)) = g.q.pop_front() {
                    return Some(l);
                }
                if g.closed {
                    return None;
                }
            }
            notified.await;
        }
    }

    pub fn close(&self) {
        self.state().closed = true;
        self.notify.notify_one();
    }

    /// Closes it and waits (a moment) for what was queued to be written.
    async fn finish(&self) {
        self.close();
        let rx = self.done.lock().unwrap_or_else(PoisonError::into_inner).take();
        if let Some(rx) = rx {
            let _ = tokio::time::timeout(FLUSH_WAIT, rx).await;
        }
    }

    pub fn len(&self) -> usize {
        self.state().q.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn dropped(&self) -> u64 {
        self.state().dropped
    }
}

struct EventState {
    shapes: VecDeque<ScreenControlEvent>,
    shape_bytes: usize,
    /// Only the newest position waits: an older one is never worth showing.
    cursor: Option<ScreenControlEvent>,
    /// Only the newest notice waits too.
    notice: Option<ScreenControlEvent>,
    closed: bool,
}

/// The computer's control events waiting for the app: every shape in the order it came, then the newest notice and the
/// newest cursor.
pub struct EventQueue {
    s: StdMutex<EventState>,
    notify: Notify,
}

impl Default for EventQueue {
    fn default() -> Self {
        EventQueue { s: StdMutex::new(EventState { shapes: VecDeque::new(), shape_bytes: 0, cursor: None, notice: None, closed: false }), notify: Notify::new() }
    }
}

impl EventQueue {
    fn state(&self) -> std::sync::MutexGuard<'_, EventState> {
        self.s.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn push(&self, e: ScreenControlEvent) {
        let mut g = self.state();
        if g.closed {
            return;
        }
        let picture = match &e {
            ScreenControlEvent::CursorShape { png, .. } => Some(png.len()),
            ScreenControlEvent::Cursor { .. } | ScreenControlEvent::Notice { .. } => None,
        };
        match picture {
            None if matches!(e, ScreenControlEvent::Notice { .. }) => g.notice = Some(e),
            None => g.cursor = Some(e),
            Some(n) => {
                while !g.shapes.is_empty() && (g.shapes.len() >= SHAPES_MAX || g.shape_bytes + n > SHAPE_BYTES_MAX) {
                    if let Some(ScreenControlEvent::CursorShape { png: old, .. }) = g.shapes.pop_front() {
                        g.shape_bytes -= old.len();
                    }
                }
                g.shape_bytes += n;
                g.shapes.push_back(e);
            }
        }
        drop(g);
        self.notify.notify_one();
    }

    /// Takes the next event without waiting: a shape first, then the newest notice, then the cursor.
    pub fn take(&self) -> Option<ScreenControlEvent> {
        let mut g = self.state();
        if let Some(e) = g.shapes.pop_front() {
            if let ScreenControlEvent::CursorShape { png, .. } = &e {
                g.shape_bytes -= png.len();
            }
            return Some(e);
        }
        g.notice.take().or_else(|| g.cursor.take())
    }

    /// The next event, waiting for one; None once closed and empty.
    async fn next(&self, stop: &mut watch::Receiver<bool>) -> Option<ScreenControlEvent> {
        loop {
            let notified = self.notify.notified();
            if let Some(e) = self.take() {
                return Some(e);
            }
            if self.state().closed || *stop.borrow() {
                return None;
            }
            tokio::select! {
                _ = notified => {}
                _ = stop.changed() => {}
            }
        }
    }

    pub fn close(&self) {
        self.state().closed = true;
        self.notify.notify_one();
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The book of screens a session watches
// ---------------------------------------------------------------------------------------------------------------

struct Item {
    frame: TabFrame,
    _room: OwnedSemaphorePermit,
}

struct AckState {
    outstanding: VecDeque<i64>,
    newest: i64,
    out: Option<mpsc::UnboundedSender<Vec<u8>>>,
    out_rx: Option<mpsc::UnboundedReceiver<Vec<u8>>>,
}

/// One watch's state, shared by the app's `ScreenWatch`, the reader of its stream, the writer of its acks and its control
/// stream's two halves.
pub(super) struct ScreenShared {
    stream: String,
    display: u32,
    /// The environment the display is of; None: the one this phone is linked to.
    on: Option<String>,
    taken: AtomicBool,
    stop_tx: watch::Sender<bool>,
    stop_rx: watch::Receiver<bool>,
    /// The watch ended by itself (its end was read, its stream broke, the link dropped, the computer said it ended).
    over: AtomicBool,
    /// The one `Ended` was queued.
    end_sent: AtomicBool,
    room: Arc<Semaphore>,
    tx: StdMutex<Option<mpsc::Sender<Item>>>,
    rx: tokio::sync::Mutex<mpsc::Receiver<Item>>,
    acks: StdMutex<AckState>,
    arrived: StdMutex<Option<oneshot::Sender<()>>>,
    path: StdMutex<PathNote>,
    /// The input going to the computer, once the control stream is open.
    control: StdMutex<Option<Arc<LineQueue>>>,
    events: EventQueue,
}

impl ScreenShared {
    fn new(stream: String, display: u32, on: Option<String>) -> (Arc<Self>, oneshot::Receiver<()>) {
        let (tx, rx) = mpsc::channel(QUEUE_FRAMES);
        let (stop_tx, stop_rx) = watch::channel(false);
        let (out, out_rx) = mpsc::unbounded_channel();
        let (arrived, arrived_rx) = oneshot::channel();
        let w = Arc::new(ScreenShared {
            stream,
            display,
            on,
            taken: AtomicBool::new(false),
            stop_tx,
            stop_rx,
            over: AtomicBool::new(false),
            end_sent: AtomicBool::new(false),
            room: Arc::new(Semaphore::new(QUEUE_BYTES / 1024)),
            tx: StdMutex::new(Some(tx)),
            rx: tokio::sync::Mutex::new(rx),
            acks: StdMutex::new(AckState { outstanding: VecDeque::new(), newest: 0, out: Some(out), out_rx: Some(out_rx) }),
            arrived: StdMutex::new(Some(arrived)),
            path: StdMutex::new(PathNote::default()),
            control: StdMutex::new(None),
            events: EventQueue::default(),
        });
        (w, arrived_rx)
    }

    fn stopped(&self) -> bool {
        *self.stop_rx.borrow()
    }

    /// The control stream's input queue, taken out: no more input is accepted; what was queued is still written.
    fn take_control(&self) -> Option<Arc<LineQueue>> {
        let q = self.control.lock().unwrap_or_else(PoisonError::into_inner).take();
        if let Some(q) = &q {
            q.close();
        }
        q
    }

    /// Stops the watch for the app and every task of it.
    fn stop(&self) {
        self.take_control();
        self.events.close();
        let _ = self.stop_tx.send(true);
        self.acks.lock().unwrap_or_else(PoisonError::into_inner).out = None;
    }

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

    fn request_keyframe(&self) {
        let a = self.acks.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(out) = a.out.as_ref() {
            let _ = out.send(ack_with(a.newest, true));
        }
    }

    /// Hands a frame to the app's queue, waiting for room (which stops the reader reading). False once stopped or closed.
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

    /// Queues the watch's one end (a second is dropped), and closes the queue after it.
    async fn deliver_end(&self, end: TabFrame) {
        self.over.store(true, Ordering::Release);
        if self.end_sent.swap(true, Ordering::AcqRel) {
            return;
        }
        let _ = self.deliver(end).await;
        self.tx.lock().unwrap_or_else(PoisonError::into_inner).take();
    }
}

#[derive(Default)]
struct BookState {
    calls: usize,
    parked: usize,
    by_stream: HashMap<String, Arc<ScreenShared>>,
}

/// The screens one session (one connection's link) watches. A new session starts with an empty book: a stream of an
/// earlier connection is never matched here.
#[derive(Default)]
pub(super) struct ScreenBook {
    state: StdMutex<BookState>,
    changed: Notify,
}

impl ScreenBook {
    fn state(&self) -> std::sync::MutexGuard<'_, BookState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn register(&self, w: &Arc<ScreenShared>) -> Result<(), CoreError> {
        let mut g = self.state();
        if g.by_stream.values().any(|x| x.display == w.display && x.on == w.on) || g.by_stream.contains_key(&w.stream) {
            return Err(CoreError::refused("this display is already being watched from this phone"));
        }
        g.by_stream.insert(w.stream.clone(), w.clone());
        drop(g);
        self.changed.notify_waiters();
        Ok(())
    }

    fn remove(&self, stream: &str) {
        self.state().by_stream.remove(stream);
    }

    fn get(&self, stream: &str) -> Option<Arc<ScreenShared>> {
        self.state().by_stream.get(stream).cloned()
    }

    /// The watch that asked for this stream, once, for the display it asked for. A stream that arrives before its answer
    /// waits for it while a call is in flight; with none in flight, when the wait is over, or when too many wait, it is
    /// nobody's.
    async fn claim(&self, stream: &str, display: u32) -> Option<Arc<ScreenShared>> {
        let deadline = tokio::time::Instant::now() + PARK_MAX;
        let mut parked = false;
        let found = loop {
            let notified = self.changed.notified();
            {
                let mut g = self.state();
                if let Some(w) = g.by_stream.get(stream).cloned() {
                    break (w.display == display && !w.taken.swap(true, Ordering::AcqRel)).then_some(w);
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

    /// The computer says a session ended on its own (`screen_ended`): the watch it names, if this session holds it, ends
    /// with that reason.
    pub(super) fn ended_by_computer(&self, params: &Value) {
        let Some(stream) = params.get("stream").and_then(Value::as_str) else { return };
        let Some(w) = self.get(stream) else { return };
        if params.get("display").and_then(Value::as_f64).and_then(display_id) != Some(w.display) {
            return;
        }
        let reason = match params.get("reason").and_then(Value::as_str) {
            Some("stopped") => TabEnd::Stopped,
            _ => TabEnd::Failed,
        };
        let message = params.get("message").and_then(Value::as_str).map(|m| computers_words(m, 300));
        self.remove(stream);
        tokio::spawn(async move {
            w.deliver_end(TabFrame::Ended { reason, computers_message: message }).await;
            w.take_control();
            w.events.close();
        });
    }
}

/// A `watch_screen` call in flight: streams that arrive meanwhile wait for its answer.
struct CallGuard(Arc<Session>);

impl CallGuard {
    fn new(s: &Arc<Session>) -> Self {
        s.screens.state().calls += 1;
        CallGuard(s.clone())
    }
}

impl Drop for CallGuard {
    fn drop(&mut self) {
        self.0.screens.state().calls -= 1;
        self.0.screens.changed.notify_waiters();
    }
}

/// Tells the computer to stop a session this phone started but never came to hold, unless disarmed.
struct StopOnDrop {
    s: Arc<Session>,
    shared: Arc<ScreenShared>,
    armed: bool,
}

impl Drop for StopOnDrop {
    fn drop(&mut self) {
        if self.armed {
            self.s.screens.remove(&self.shared.stream);
            self.shared.stop();
            stop_call(self.s.clone(), &self.shared, None);
        }
    }
}

/// `screen.stop`, best effort, on the core's runtime, after the control stream's queued input was written.
fn stop_call(s: Arc<Session>, w: &ScreenShared, control: Option<Arc<LineQueue>>) {
    let params = whose(json!({ "stream": w.stream }), w.on.as_deref());
    crate::runtime::handle().spawn(async move {
        if let Some(q) = control {
            q.finish().await;
        }
        let _ = s.request("screen.stop", params, Some(STOP_CALL)).await;
    });
}

// ---------------------------------------------------------------------------------------------------------------
// The session's side
// ---------------------------------------------------------------------------------------------------------------

impl Inner {
    /// Starts watching a display (`screen.watch`) and waits for the computer's stream; then opens the control stream.
    /// `stills`: whole pictures only (`preview`), for a phone that can't decode the video.
    pub(super) async fn watch_screen(self: &Arc<Self>, display: u32, max_kbps: Option<u32>, stills: bool, on: Option<String>) -> Result<Arc<ScreenWatch>, CoreError> {
        // An older MOSS would show a display of its own: whose they are is asked first.
        if on.is_some() {
            screen_displays(&**self, on.as_deref()).await?;
        }
        let s = self.session(DIAL_TIMEOUT + HELLO_TIMEOUT).await?;
        let call = CallGuard::new(&s);
        // No `window`: the computer picks its own, and 1 on a relayed link, so stills never queue up.
        let mut params = json!({ "display": display });
        if stills {
            params["preview"] = json!(true);
        }
        if let Some(k) = max_kbps {
            params["maxKbps"] = json!(k.clamp(50, 50_000));
        }
        let params = whose(params, on.as_deref());
        let t = self.options.call_timeout_ms;
        let answer = s.request("screen.watch", params, (t > 0).then(|| Duration::from_millis(t))).await?;
        let stream = answer.get("stream").and_then(Value::as_str).filter(|x| clean_id(x)).ok_or_else(|| CoreError::protocol("screen.watch answered no stream"))?.to_string();
        if answer.get("display").and_then(Value::as_f64).and_then(display_id) != Some(display) {
            return Err(CoreError::protocol("screen.watch answered for another display"));
        }
        let (shared, arrived) = ScreenShared::new(stream, display, on);
        merge_path(&mut shared.path.lock().unwrap_or_else(PoisonError::into_inner), PathNote::from_json(&answer));
        s.screens.register(&shared)?;
        drop(call);
        let mut guard = StopOnDrop { s: s.clone(), shared: shared.clone(), armed: true };
        let arrived = tokio::time::timeout(ARRIVE_MAX, arrived).await;
        if !matches!(arrived, Ok(Ok(()))) {
            return Err(CoreError::offline("the computer didn't open the screen's stream"));
        }
        guard.armed = false;
        // The control stream: without it the screen is still shown, and `send_input` says why it can't be driven.
        if let Ok((q, recv)) = open_control(&s, &shared.stream).await {
            tokio::spawn(control_reader(shared.clone(), recv));
            *shared.control.lock().unwrap_or_else(PoisonError::into_inner) = Some(q);
            if shared.stopped() || shared.over.load(Ordering::Acquire) {
                shared.take_control();
            }
        }
        Ok(Arc::new(ScreenWatch { shared, session: s }))
    }

    /// A stream the computer opened with the label `screen.stream`: taken when it is one this phone asked for, else reset.
    /// Runs to the end of the watch.
    pub(super) async fn take_screen_stream(self: Arc<Self>, s: Arc<Session>, head: &Cbor, mut send: SendStream, mut recv: RecvStream) {
        let claimed = match screen_stream_header(head) {
            Some((stream, display)) => s.screens.claim(&stream, display).await,
            None => None,
        };
        let Some(w) = claimed else {
            let _ = send.reset(VarInt::from_u32(RESET_NOT_FOUND));
            let _ = recv.stop(VarInt::from_u32(RESET_NOT_FOUND));
            return;
        };
        merge_path(&mut w.path.lock().unwrap_or_else(PoisonError::into_inner), path_of_meta(head));
        let out_rx = w.acks.lock().unwrap_or_else(PoisonError::into_inner).out_rx.take();
        if let Some(rx) = out_rx {
            tokio::spawn(ack_writer(send, rx));
        }
        if let Some(a) = w.arrived.lock().unwrap_or_else(PoisonError::into_inner).take() {
            let _ = a.send(());
        }
        let (end, broken) = pump(&s, &w, &mut recv).await;
        s.screens.remove(&w.stream);
        if let Some(e) = end {
            w.deliver_end(e).await;
        }
        w.over.store(true, Ordering::Release);
        if broken {
            let _ = recv.stop(VarInt::from_u32(RESET_ABORTED));
            stop_call(s.clone(), &w, None);
        }
        // The watch is over: the control stream ends (the computer lets go of what it still held).
        w.take_control();
        w.events.close();
        w.tx.lock().unwrap_or_else(PoisonError::into_inner).take();
        w.acks.lock().unwrap_or_else(PoisonError::into_inner).out = None;
    }
}

/// Reads the stream's frames into the app's queue until it ends. Returns the end to hand the app (None when the end frame
/// was already queued, or the app stopped) and whether the computer broke the stream.
async fn pump(s: &Session, w: &ScreenShared, recv: &mut RecvStream) -> (Option<TabFrame>, bool) {
    let mut stop = w.stop_rx.clone();
    let mut have_config = false;
    let lost = || TabFrame::Ended { reason: TabEnd::LinkLost, computers_message: None };
    let broken = || (Some(TabFrame::Ended { reason: TabEnd::Broken, computers_message: None }), true);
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
            Ok(None) => return (Some(lost()), false),
            Err(CoreError::Protocol { .. }) => return broken(),
            Err(_) => return (Some(lost()), false),
        };
        s.heard();
        match parse_frame(&f, have_config) {
            // A screen's stream ends `stopped` or `failed`; a word the protocol doesn't have reads as failed.
            Ok(Some(TabFrame::Ended { reason, computers_message })) => {
                let reason = if reason == TabEnd::Stopped { TabEnd::Stopped } else { TabEnd::Failed };
                w.deliver_end(TabFrame::Ended { reason, computers_message }).await;
                return (None, false);
            }
            // The input stream's replies are a tab's; nothing on the video stream is one.
            Ok(Some(TabFrame::InputFailed { .. })) | Ok(None) => {}
            Ok(Some(frame)) => {
                have_config |= matches!(frame, TabFrame::Config { .. });
                if !w.deliver(frame).await {
                    return (None, false);
                }
            }
            Err(_) => return broken(),
        }
    }
}

async fn ack_writer(mut send: SendStream, mut rx: mpsc::UnboundedReceiver<Vec<u8>>) {
    while let Some(f) = rx.recv().await {
        if net::write_frame(&mut send, &f).await.is_err() {
            break;
        }
    }
    let _ = send.reset(VarInt::from_u32(RESET_ABORTED));
}

/// Opens the control stream to the computer for the session `stream` and starts its writer.
async fn open_control(s: &Arc<Session>, stream: &str) -> Result<(Arc<LineQueue>, RecvStream), CoreError> {
    let (mut send, recv) = s.conn.open_bi().await.map_err(|e| CoreError::offline(format!("no control stream: {e}")))?;
    let _ = send.set_priority(3);
    let head = Cbor::Array(vec![Cbor::text("S"), Cbor::text(SCREEN_CONTROL_LABEL), Cbor::text("control"), Cbor::map(vec![("stream", Cbor::text(stream))])]);
    net::write_frame(&mut send, &encode(&head)).await?;
    let q = Arc::new(LineQueue::default());
    let (tx, rx) = oneshot::channel();
    *q.done.lock().unwrap_or_else(PoisonError::into_inner) = Some(rx);
    tokio::spawn(control_writer(q.clone(), send, tx));
    Ok((q, recv))
}

async fn control_writer(q: Arc<LineQueue>, mut send: SendStream, done: oneshot::Sender<()>) {
    while let Some(line) = q.next().await {
        if net::write_frame(&mut send, &line).await.is_err() {
            q.close();
            break;
        }
    }
    let _ = send.finish();
    let _ = done.send(());
}

/// Reads the computer's control lines until the stream ends or the watch stops. A link frame or a line longer than
/// `CONTROL_LINE_MAX` stops the reading (the input goes on being written).
async fn control_reader(w: Arc<ScreenShared>, mut recv: RecvStream) {
    let mut stop = w.stop_rx.clone();
    let mut cut = LineCutter::default();
    loop {
        let read = tokio::select! {
            r = net::read_frame(&mut recv, CONTROL_LINE_MAX) => r,
            _ = stop.changed() => return,
        };
        match read {
            Ok(Some(f)) => {
                let Some(lines) = cut.push(&f) else { break };
                for line in lines {
                    if let Some(e) = parse_control_line(&line) {
                        w.events.push(e);
                    }
                }
            }
            Ok(None) | Err(CoreError::Offline { .. }) => return,
            Err(_) => break,
        }
    }
    let _ = recv.stop(VarInt::from_u32(RESET_ABORTED));
}

// ---------------------------------------------------------------------------------------------------------------
// What the app holds
// ---------------------------------------------------------------------------------------------------------------

/// A display being watched: take its frames with `next_frame` and acknowledge each, drive it with `send_input`, follow
/// the pointer with `next_control_event`, `stop` when done (dropping it stops it).
#[derive(uniffi::Object)]
pub struct ScreenWatch {
    shared: Arc<ScreenShared>,
    session: Arc<Session>,
}

impl std::fmt::Debug for ScreenWatch {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "ScreenWatch({})", self.shared.display)
    }
}

#[uniffi::export]
impl ScreenWatch {
    /// The display being watched.
    pub fn display(&self) -> u32 {
        self.shared.display
    }

    /// The link goes through a slow relay: the computer sends still pictures, no video. Show `SCREEN_RELAY_NOTICE`.
    pub fn relayed(&self) -> bool {
        self.shared.path.lock().unwrap_or_else(PoisonError::into_inner).relayed
    }

    /// The computer's name for how it sends (`"stills"`), when it says.
    pub fn mode(&self) -> Option<String> {
        self.shared.path.lock().unwrap_or_else(PoisonError::into_inner).mode.clone()
    }

    /// The next thing the watch brings (a config, a frame, the end), waiting for it; None once it has ended (after
    /// `Ended`) or was stopped. Safe to abandon.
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

    /// The frame stamped `timestamp_us` was decoded, or dropped: tell the computer (frames handed out before it are
    /// acknowledged first). A timestamp not waiting for an ack is ignored.
    pub fn ack(&self, timestamp_us: i64) -> Result<(), CoreError> {
        self.shared.ack(timestamp_us);
        Ok(())
    }

    /// A frame couldn't be decoded: ask the computer for a keyframe. Acknowledge that frame with `ack` as usual.
    pub fn request_keyframe(&self) {
        self.shared.request_keyframe();
    }

    /// The control stream is open: `send_input` reaches the computer.
    pub fn can_control(&self) -> bool {
        self.shared.control.lock().unwrap_or_else(PoisonError::into_inner).is_some()
    }

    /// One `ScreenInput` as JSON (`{"kind": "move", "x": .., "y": ..}`, ...), in the display's own points. Refused in plain
    /// words when it isn't one, or when the control stream isn't open. Moves and wheel steps may be dropped when the link is
    /// slow; clicks, keys and text never are.
    pub fn send_input(&self, json: String) -> Result<(), CoreError> {
        let (line, droppable) = input_line(&json)?;
        let q = self.shared.control.lock().unwrap_or_else(PoisonError::into_inner).clone();
        match q {
            Some(q) => q.push(droppable, line),
            None => Err(CoreError::refused("this screen can't be controlled from here right now")),
        }
    }

    /// The next thing the computer says about the pointer: every shape's picture first, then its newest position. None once
    /// the watch has ended or was stopped. Safe to abandon.
    pub async fn next_control_event(&self) -> Option<ScreenControlEvent> {
        let mut stop = self.shared.stop_rx.clone();
        self.shared.events.next(&mut stop).await
    }

    /// Stops watching: the control stream ends (what was queued is written first), then the computer is told (unless the
    /// watch ended by itself), and `next_frame` returns None. Safe to call again.
    pub fn stop(&self) {
        if self.shared.stopped() {
            return;
        }
        let over = self.shared.over.load(Ordering::Acquire);
        let control = self.shared.take_control();
        self.shared.stop();
        self.session.screens.remove(&self.shared.stream);
        // A watch that ended by itself needs no `screen.stop`; its closed queue is still written out by its writer.
        if !over {
            stop_call(self.session.clone(), &self.shared, control);
        }
    }
}

impl Drop for ScreenWatch {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn head(label: &str, meta: Cbor) -> Cbor {
        Cbor::Array(vec![Cbor::text("S"), Cbor::text(label), Cbor::text("screenshots"), meta])
    }

    fn meta(v: u64, stream: &str, display: Cbor) -> Cbor {
        Cbor::map(vec![("v", Cbor::Uint(v)), ("stream", Cbor::text(stream)), ("display", display), ("acks", Cbor::Bool(true)), ("window", Cbor::Uint(2))])
    }

    fn line(s: &str) -> serde_json::Value {
        let (l, _) = input_line(s).unwrap();
        assert_eq!(l.last(), Some(&b'\n'));
        serde_json::from_slice(&l[..l.len() - 1]).unwrap()
    }

    #[test]
    fn only_a_screen_stream_with_a_good_meta_is_a_watch() {
        assert_eq!(screen_stream_header(&head("screen.stream", meta(1, "sc_abc", Cbor::Uint(1)))), Some(("sc_abc".into(), 1)));
        assert_eq!(screen_stream_header(&head("screen.stream", meta(1, "sc_abc", Cbor::Uint(u32::MAX as u64)))), Some(("sc_abc".into(), u32::MAX)));
        // A tab's stream, another version, no stream id, a display that isn't one: not a screen's watch.
        assert_eq!(screen_stream_header(&head("browser.stream", meta(1, "sc_abc", Cbor::Uint(1)))), None);
        assert_eq!(screen_stream_header(&head("screen.stream", meta(2, "sc_abc", Cbor::Uint(1)))), None);
        assert_eq!(screen_stream_header(&head("screen.stream", meta(1, "", Cbor::Uint(1)))), None);
        assert_eq!(screen_stream_header(&head("screen.stream", meta(1, "sc_\u{202e}x", Cbor::Uint(1)))), None);
        assert_eq!(screen_stream_header(&head("screen.stream", meta(1, "sc_abc", Cbor::text("1")))), None);
        assert_eq!(screen_stream_header(&head("screen.stream", meta(1, "sc_abc", Cbor::Float(1.5)))), None);
        assert_eq!(screen_stream_header(&head("screen.stream", meta(1, "sc_abc", Cbor::Uint(u32::MAX as u64 + 1)))), None);
        assert_eq!(screen_stream_header(&head("screen.stream", Cbor::Null)), None);
        assert_eq!(screen_stream_header(&Cbor::Array(vec![Cbor::text("L")])), None);
    }

    #[test]
    fn the_meta_says_relayed_and_stills_and_an_answer_that_says_nothing_reads_as_direct() {
        let relayed = Cbor::map(vec![("v", Cbor::Uint(1)), ("stream", Cbor::text("sc_1")), ("display", Cbor::Uint(1)), ("relayed", Cbor::Bool(true)), ("mode", Cbor::text("stills"))]);
        assert_eq!(path_of_meta(&head("screen.stream", relayed)), PathNote { relayed: true, mode: Some("stills".into()) });
        assert_eq!(path_of_meta(&head("screen.stream", meta(1, "sc_1", Cbor::Uint(1)))), PathNote::default());
        let mut p = PathNote::from_json(&json!({ "stream": "sc_1", "display": 1, "window": 2 }));
        assert_eq!(p, PathNote::default());
        merge_path(&mut p, PathNote { relayed: false, mode: Some("stills".into()) });
        merge_path(&mut p, PathNote { relayed: true, mode: None });
        assert_eq!(p, PathNote { relayed: true, mode: Some("stills".into()) });
    }

    #[test]
    fn each_input_is_one_json_line_in_the_protocols_shape() {
        assert_eq!(line(r#"{"kind":"move","x":10.5,"y":20}"#), json!({ "kind": "move", "x": 10.5, "y": 20.0 }));
        // A button and clicks left out are a left single click, as the computer reads them.
        assert_eq!(line(r#"{"kind":"down","x":1,"y":2}"#), json!({ "kind": "down", "button": "left", "x": 1.0, "y": 2.0, "clicks": 1 }));
        assert_eq!(line(r#"{"kind":"up","button":"right","x":1,"y":2,"clicks":2}"#), json!({ "kind": "up", "button": "right", "x": 1.0, "y": 2.0, "clicks": 2 }));
        assert_eq!(line(r#"{"kind":"wheel","dx":0,"dy":-40}"#), json!({ "kind": "wheel", "dx": 0.0, "dy": -40.0 }));
        assert_eq!(line(r#"{"kind":"keyDown","code":36,"flags":["shift","command"]}"#), json!({ "kind": "keyDown", "code": 36, "flags": ["shift", "command"] }));
        assert_eq!(line(r#"{"kind":"keyUp","code":36,"flags":[]}"#), json!({ "kind": "keyUp", "code": 36 }));
        assert_eq!(line(r#"{"kind":"text","text":"héllo \"x\""}"#), json!({ "kind": "text", "text": "héllo \"x\"" }));
        // A field the protocol doesn't name never leaves the phone.
        assert_eq!(line(r#"{"kind":"move","x":1,"y":2,"extra":true}"#), json!({ "kind": "move", "x": 1.0, "y": 2.0 }));
    }

    #[test]
    fn only_moves_and_wheel_steps_may_be_dropped() {
        assert!(input_line(r#"{"kind":"move","x":1,"y":2}"#).unwrap().1);
        assert!(input_line(r#"{"kind":"wheel","dx":1,"dy":2}"#).unwrap().1);
        assert!(!input_line(r#"{"kind":"down","x":1,"y":2}"#).unwrap().1);
        assert!(!input_line(r#"{"kind":"keyUp","code":1}"#).unwrap().1);
        assert!(!input_line(r#"{"kind":"text","text":"a"}"#).unwrap().1);
    }

    #[test]
    fn an_input_the_computer_would_ignore_is_refused_here_in_plain_words() {
        for bad in [
            "not json",
            "[]",
            r#"{"kind":"fly"}"#,
            r#"{"kind":"move","x":1}"#,
            r#"{"kind":"move","x":"1","y":2}"#,
            r#"{"kind":"move","x":2000000,"y":2}"#,
            r#"{"kind":"down","button":"side","x":1,"y":2}"#,
            r#"{"kind":"down","x":1,"y":2,"clicks":4}"#,
            r#"{"kind":"down","x":1,"y":2,"clicks":0}"#,
            r#"{"kind":"wheel","dx":1}"#,
            r#"{"kind":"wheel","dx":1,"dy":200000}"#,
            r#"{"kind":"keyDown","code":70000}"#,
            r#"{"kind":"keyDown","code":-1}"#,
            r#"{"kind":"keyDown","code":1,"flags":["hyper"]}"#,
            r#"{"kind":"keyDown","code":1,"flags":["shift","shift","shift","shift","shift"]}"#,
            r#"{"kind":"text","text":""}"#,
        ] {
            assert!(input_line(bad).is_err(), "{bad} is refused");
        }
        let long = format!(r#"{{"kind":"text","text":"{}"}}"#, "a".repeat(TEXT_MAX + 1));
        assert!(input_line(&long).is_err());
        let exact = format!(r#"{{"kind":"text","text":"{}"}}"#, "a".repeat(TEXT_MAX));
        assert!(input_line(&exact).is_ok());
        assert!(matches!(input_line(&"x".repeat(CONTROL_LINE_MAX)), Err(CoreError::Refused { .. })));
    }

    #[test]
    fn the_computers_cursor_and_its_shapes_are_read_and_anything_else_is_skipped() {
        let c = parse_control_line(br#"{"ev":"cursor","x":12.5,"y":-3,"shapeId":"arrow"}"#);
        assert_eq!(c, Some(ScreenControlEvent::Cursor { x: 12.5, y: -3.0, shape_id: "arrow".into() }));
        let png = crate::bytes::b64(&[0x89, b'P', b'N', b'G']);
        let s = parse_control_line(format!(r#"{{"ev":"cursorShape","shapeId":"arrow","png":"{png}","hotspot":{{"x":4,"y":5}}}}"#).as_bytes());
        assert_eq!(s, Some(ScreenControlEvent::CursorShape { shape_id: "arrow".into(), png: vec![0x89, b'P', b'N', b'G'], hotspot_x: 4.0, hotspot_y: 5.0 }));
        assert_eq!(parse_control_line(br#"{"ev":"cursorShape","shapeId":"a","png":"not base64!","hotspot":{"x":1,"y":1}}"#), None);
        assert_eq!(parse_control_line(br#"{"ev":"cursorShape","shapeId":"a","png":""}"#), None);
        assert_eq!(parse_control_line(br#"{"ev":"cursor","x":1,"shapeId":"a"}"#), None);
        assert_eq!(parse_control_line("{\"ev\":\"cursor\",\"x\":1,\"y\":1,\"shapeId\":\"a\u{202e}b\"}".as_bytes()), None);
        assert_eq!(parse_control_line(br#"{"ev":"something new"}"#), None);
        assert_eq!(parse_control_line(br#"{"ev":"cursor","x":1,"y":2,"shapeId":"arrow","extra":true}"#), Some(ScreenControlEvent::Cursor { x: 1.0, y: 2.0, shape_id: "arrow".into() }));
        assert_eq!(parse_control_line(b"not json"), None);
    }

    #[test]
    fn a_notice_is_read_and_its_text_cut_and_cleaned() {
        let n = |t: &str| ScreenControlEvent::Notice { text: t.into() };
        assert_eq!(parse_control_line(br#"{"ev":"notice","text":"MOSS needs the Accessibility grant to control this screen."}"#), Some(n("MOSS needs the Accessibility grant to control this screen.")));
        // Too long: cut at 256 UTF-16 units, not refused; a two-unit character is never split.
        let long = format!(r#"{{"ev":"notice","text":"{}"}}"#, "x".repeat(300));
        assert_eq!(parse_control_line(long.as_bytes()), Some(n(&"x".repeat(256))));
        let wide = format!(r#"{{"ev":"notice","text":"{}"}}"#, "\u{1F600}".repeat(200));
        assert_eq!(parse_control_line(wide.as_bytes()), Some(n(&"\u{1F600}".repeat(128))));
        // A hidden character is drawn as its escape.
        assert_eq!(parse_control_line("{\"ev\":\"notice\",\"text\":\"a\u{202e}b\"}".as_bytes()), Some(n("aU+202Eb")));
        // No text, empty text, blanks, or a text that isn't a string: nothing to show.
        assert_eq!(parse_control_line(br#"{"ev":"notice"}"#), None);
        assert_eq!(parse_control_line(br#"{"ev":"notice","text":""}"#), None);
        assert_eq!(parse_control_line(br#"{"ev":"notice","text":"   "}"#), None);
        assert_eq!(parse_control_line(br#"{"ev":"notice","text":7}"#), None);
    }

    #[test]
    fn only_the_newest_notice_waits_and_it_comes_before_the_cursor() {
        let q = EventQueue::default();
        let notice = |t: &str| ScreenControlEvent::Notice { text: t.into() };
        let cursor = ScreenControlEvent::Cursor { x: 1.0, y: 1.0, shape_id: "arrow".into() };
        q.push(notice("first"));
        q.push(cursor.clone());
        q.push(notice("second"));
        assert_eq!(q.take(), Some(notice("second")));
        assert_eq!(q.take(), Some(cursor));
        assert_eq!(q.take(), None);
    }

    #[test]
    fn control_lines_are_cut_however_the_frames_carry_them_and_a_too_long_line_is_refused() {
        let mut c = LineCutter::default();
        assert_eq!(c.push(b"{\"a\":1}\n{\"b\""), Some(vec![b"{\"a\":1}".to_vec()]));
        assert_eq!(c.push(b":2}\r\n\n"), Some(vec![b"{\"b\":2}".to_vec()]));
        assert_eq!(c.push(b""), Some(vec![]));
        let mut long = LineCutter::default();
        assert_eq!(long.push(&vec![b'x'; CONTROL_LINE_MAX]), Some(vec![]));
        assert_eq!(long.push(b"x"), None);
        // Exactly the cap, its newline included, is one line.
        let mut exact = LineCutter::default();
        let mut l = vec![b'y'; CONTROL_LINE_MAX - 1];
        l.push(b'\n');
        assert_eq!(exact.push(&l).map(|v| v.len()), Some(1));
    }

    #[test]
    fn every_shape_waits_in_order_and_only_the_newest_cursor_does() {
        let q = EventQueue::default();
        let cursor = |x: f64| ScreenControlEvent::Cursor { x, y: 0.0, shape_id: "arrow".into() };
        let shape = |id: &str| ScreenControlEvent::CursorShape { shape_id: id.into(), png: vec![1, 2, 3], hotspot_x: 0.0, hotspot_y: 0.0 };
        q.push(cursor(1.0));
        q.push(shape("arrow"));
        q.push(cursor(2.0));
        q.push(shape("iBeam"));
        q.push(cursor(3.0));
        assert_eq!(q.take(), Some(shape("arrow")));
        assert_eq!(q.take(), Some(shape("iBeam")));
        assert_eq!(q.take(), Some(cursor(3.0)));
        assert_eq!(q.take(), None);
        q.close();
        q.push(cursor(4.0));
        assert_eq!(q.take(), None, "a closed queue takes nothing");
    }

    #[test]
    fn a_backed_up_input_queue_drops_moves_and_never_clicks_keys_or_text() {
        let mv = |x: u32| (true, format!("{{\"kind\":\"move\",\"x\":{x},\"y\":0}}\n").into_bytes());
        let q = LineQueue::default();
        for i in 0..INPUT_SOFT_MAX as u32 {
            let (d, l) = mv(i);
            q.push(d, l).unwrap();
        }
        let (d, l) = mv(1000);
        q.push(d, l).unwrap();
        assert_eq!(q.len(), INPUT_SOFT_MAX);
        assert_eq!(q.dropped(), 1);
        q.push(false, b"{\"kind\":\"text\",\"text\":\"a\"}\n".to_vec()).unwrap();
        assert_eq!(q.len(), INPUT_SOFT_MAX, "a key makes room by dropping the oldest move");
        let q = LineQueue::default();
        for _ in 0..INPUT_HARD_MAX {
            q.push(false, b"k\n".to_vec()).unwrap();
        }
        assert!(matches!(q.push(false, b"k\n".to_vec()), Err(CoreError::Refused { .. })));
        assert!(q.push(true, b"m\n".to_vec()).is_ok(), "a move is dropped quietly at the cap");
        q.close();
        assert!(matches!(q.push(false, b"k\n".to_vec()), Err(CoreError::Offline { .. })));
        assert!(!q.is_empty(), "what was queued before the close is still written");
    }

    fn watch_for_test() -> (Arc<ScreenShared>, ScreenBook, mpsc::UnboundedReceiver<Vec<u8>>) {
        let (w, _arrived) = ScreenShared::new("sc_1".into(), 7, None);
        let book = ScreenBook::default();
        book.register(&w).unwrap();
        let out = w.acks.lock().unwrap().out_rx.take().unwrap();
        (w, book, out)
    }

    #[tokio::test]
    async fn a_stream_nobody_asked_for_is_nobodys_and_a_matching_one_is_taken_once() {
        let (w, book, _out) = watch_for_test();
        assert!(book.claim("sc_other", 7).await.is_none());
        // The right id for another display is nobody's, and does not use up the watch's stream.
        assert!(book.claim("sc_1", 8).await.is_none());
        assert!(book.claim("sc_1", 7).await.is_some());
        assert!(book.claim("sc_1", 7).await.is_none(), "the same stream a second time is refused");
        let (w2, _a) = ScreenShared::new("sc_2".into(), 7, None);
        assert!(book.register(&w2).is_err(), "a second watch of the same display is refused");
        drop(w);
    }

    #[tokio::test]
    async fn a_stream_that_comes_before_its_answer_waits_for_it() {
        let book = Arc::new(ScreenBook::default());
        book.state().calls = 1;
        let b = book.clone();
        let early = tokio::spawn(async move { b.claim("sc_9", 2).await.is_some() });
        tokio::time::sleep(Duration::from_millis(50)).await;
        let (w, _a) = ScreenShared::new("sc_9".into(), 2, None);
        book.register(&w).unwrap();
        assert!(early.await.unwrap());
        book.state().calls = 0;
        assert!(book.claim("sc_x", 2).await.is_none());
    }

    #[tokio::test]
    async fn acks_go_out_in_order_and_a_keyframe_request_names_the_newest_frame() {
        let (w, _book, mut out) = watch_for_test();
        w.acks.lock().unwrap().outstanding.extend([10, 20, 30]);
        w.acks.lock().unwrap().newest = 30;
        w.ack(20);
        w.request_keyframe();
        w.ack(99);
        w.ack(30);
        let got: Vec<Vec<u8>> = std::iter::from_fn(|| out.try_recv().ok()).collect();
        assert_eq!(got, vec![ack_frame(10), ack_frame(20), ack_with(30, true), ack_frame(30)]);
    }

    #[tokio::test]
    async fn the_computers_screen_ended_ends_its_own_watch_once_and_no_other() {
        let (w, book, _out) = watch_for_test();
        // Another stream, or the right stream for another display: nothing ends.
        book.ended_by_computer(&json!({ "type": "screen_ended", "stream": "sc_other", "display": 7, "reason": "failed" }));
        book.ended_by_computer(&json!({ "type": "screen_ended", "stream": "sc_1", "display": 8, "reason": "failed" }));
        assert!(!w.over.load(Ordering::Acquire));
        book.ended_by_computer(&json!({ "type": "screen_ended", "stream": "sc_1", "display": 7, "reason": "failed", "message": "the screen helper stopped" }));
        let mut rx = w.rx.lock().await;
        let first = tokio::time::timeout(Duration::from_secs(2), rx.recv()).await.unwrap().map(|i| i.frame);
        assert_eq!(first, Some(TabFrame::Ended { reason: TabEnd::Failed, computers_message: Some("the screen helper stopped".into()) }));
        // The queue closed after the one end: a second end (the stream's own) adds nothing.
        drop(rx);
        w.deliver_end(TabFrame::Ended { reason: TabEnd::LinkLost, computers_message: None }).await;
        let mut rx = w.rx.lock().await;
        assert_eq!(tokio::time::timeout(Duration::from_secs(2), rx.recv()).await.unwrap().map(|i| i.frame), None);
        assert!(book.get("sc_1").is_none(), "the ended watch left the book");
    }

    #[test]
    fn a_display_from_screen_displays_decodes_and_one_without_an_id_is_dropped() {
        let d = crate::engine::screen_display(&json!({ "id": 1, "x": -1440, "y": 0, "width": 1440, "height": 900, "pixelWidth": 2880, "pixelHeight": 1800, "scale": 2, "main": true }));
        let d = d.unwrap();
        assert_eq!(d.id, 1);
        assert_eq!(d.x, -1440.0);
        assert_eq!(d.width, 1440.0);
        assert_eq!(d.pixel_width, 2880);
        assert_eq!(d.scale, 2.0);
        assert!(d.main);
        assert!(crate::engine::screen_display(&json!({ "x": 0, "y": 0, "width": 1, "height": 1 })).is_none());
        assert!(crate::engine::screen_display(&json!({ "id": 2, "x": 0, "y": 0, "width": 0, "height": 1 })).is_none(), "a display with no size isn't one");
    }
}
