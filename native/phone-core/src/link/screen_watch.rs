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
//! * Sound (`set_sound`, `next_sound`): Opus packets between the pictures (kind 7), sent only while this phone asks. They wait
//!   in a short queue of their own whose oldest goes first: the pictures never wait for the sound, and none is acknowledged.
//! * Copy and paste: what the person pastes here goes as parts on the control stream, whole or not at all, before the paste
//!   keys (`paste_text`, `paste_picture`); what he copies there comes the same way and is put together here (`CopiedText`,
//!   `CopiedPicture`), once the app said that it takes copies (`take_copies`). Its content is never logged.
//! * What the computer sends is bounded and never trusted, as on a tab's stream; a frame that isn't one ends that watch
//!   and resets its stream, never the link.
//! * A watch ends with exactly one `Ended`: the stream's own ended frame, the computer's `screen_ended` event for it, the
//!   stream's end, or the link's loss. `stop` ends the control stream (what was queued is written first) and then tells
//!   the computer (`screen.stop`).

use std::{
    collections::{HashMap, VecDeque},
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Arc, Mutex as StdMutex, PoisonError,
    },
    time::Duration,
};

use iroh::endpoint::{RecvStream, SendStream, VarInt};
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, watch, Notify, OwnedSemaphorePermit, Semaphore};

use super::tab_watch::{ack_frame, ack_with, parse_frame, PathNote, TabEnd, TabFrame, MAX_PAYLOAD, TAKE_CALL};
use super::{Inner, Session, DIAL_TIMEOUT, HELLO_TIMEOUT};
use crate::{
    bytes::{b64, from_b64},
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
/// A stream frame's kind that carries one Opus packet (`SCREEN_FRAME_SOUND`), and the longest one read.
const KIND_SOUND: u8 = 7;
const SOUND_PACKET_MAX: usize = 8 * 1024;
/// The packets of 20 ms that wait for the app: half a second. Older sound is worth nothing.
const SOUND_WAITING_MAX: usize = 25;
/// The most apps listed (`SCREEN_SOUND_APPS_MAX`), and the longest id and name, in UTF-16 units.
const SOUND_APPS_MAX: usize = 12;
const SOUND_APP_ID_MAX: usize = 256;
const SOUND_APP_NAME_MAX: usize = 80;
/// The most base64 a line of a copy carries, the most bytes a copy has, and the most through a relay, where only text goes
/// (`SCREEN_CLIP_PART`, `SCREEN_CLIP_MAX`, `SCREEN_CLIP_RELAY_MAX`).
const CLIP_PART: usize = 24_000;
const CLIP_MAX: usize = 8 * 1024 * 1024;
const CLIP_RELAY_MAX: usize = 256 * 1024;
const PNG_HEAD: &[u8] = b"\x89PNG\r\n\x1a\n";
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
    /// A notice about what the person did just now (a copy that couldn't be taken): shown for a moment, then gone.
    BriefNotice { text: String },
    /// What this computer offers and what is on its screen; said once the watch runs and again when it changes. `sound`: it can
    /// send what it plays (`set_sound`). `clip`: it takes a paste and sends what is copied there. `path`: the way the link runs
    /// now (`lan`, `direct`, `relay`). `limit`: why there are no more pictures, one of the protocol's words (`ScreenLimit`).
    /// `locked`: the pictures are of its lock screen. `other_user`: another user's session is on that screen. `sound_from`: it can
    /// send the sound of one app, or of the one in front (`hear`); None where it sends all of it or none.
    Session { sound: bool, clip: bool, path: Option<String>, limit: Option<String>, locked: bool, other_user: bool, sound_from: Option<ScreenSoundFrom> },
    /// The answer to `mark`: the stream's own time when it arrived. The first picture stamped at or after it was taken after the
    /// input before the mark.
    Mark { id: u32, at_us: i64 },
    /// A shape as `CursorShape`, its picture with `scale` pixels to a display point, for a sharp display; the hotspot is in points.
    SharpCursorShape { shape_id: String, png: Vec<u8>, scale: f64, hotspot_x: f64, hotspot_y: f64 },
    /// What the person copied there just now, as it is: it belongs on his clipboard here, never on the screen.
    CopiedText { text: String },
    CopiedPicture { png: Vec<u8> },
}

/// An app there, as it is asked for (`hear`), and its name.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ScreenSoundApp {
    pub app: String,
    pub name: String,
}

/// Whose sound can be had: the apps that play something there now, and whether the app this phone chose isn't open there (then
/// nothing is heard).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ScreenSoundFrom {
    pub apps: Vec<ScreenSoundApp>,
    pub gone: bool,
}

/// One Opus packet of what the computer plays (48 kHz, stereo, 20 ms), stamped by the pictures' clock.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ScreenSound {
    pub timestamp_us: i64,
    pub opus: Vec<u8>,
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
            let h = v.get("hotspot")?;
            let (shape_id, hotspot_x, hotspot_y) = (shape_id(&v)?, num(h.get("x"))?, num(h.get("y"))?);
            let sharp = v.get("sharp").and_then(|s| {
                let scale = num(s.get("scale")).filter(|n| *n > 1.0 && *n <= 8.0)?;
                Some((from_b64(s.get("png").and_then(Value::as_str)?).filter(|p| !p.is_empty())?, scale))
            });
            if let Some((png, scale)) = sharp {
                return Some(ScreenControlEvent::SharpCursorShape { shape_id, png, scale, hotspot_x, hotspot_y });
            }
            let png = from_b64(v.get("png").and_then(Value::as_str)?)?;
            Some(ScreenControlEvent::CursorShape { shape_id, png, hotspot_x, hotspot_y })
        }
        "notice" => {
            let text = notice_text(v.get("text")?.as_str()?)?;
            // What stands is no longer so: the line goes (an empty one is none, to both apps), and nothing need be said over the picture that is back.
            if v.get("over").and_then(Value::as_bool) == Some(true) {
                return Some(ScreenControlEvent::Notice { text: String::new() });
            }
            Some(if v.get("brief").and_then(Value::as_bool) == Some(true) { ScreenControlEvent::BriefNotice { text } } else { ScreenControlEvent::Notice { text } })
        }
        "stats" => {
            let says = |k: &str| v.get(k).and_then(Value::as_bool) == Some(true);
            let word = |k: &str, known: &[&str]| v.get(k).and_then(Value::as_str).filter(|w| known.contains(w)).map(str::to_string);
            Some(ScreenControlEvent::Session {
                sound: says("sound"),
                clip: says("clip"),
                path: word("path", &["lan", "direct", "relay"]),
                limit: word("limit", &["relay", "shared", "preview", "encoder", "link", "busy", "quiet"]),
                locked: says("locked"),
                other_user: says("otherUser"),
                sound_from: v.get("soundFrom").and_then(sound_from),
            })
        }
        "mark" => Some(ScreenControlEvent::Mark { id: v.get("id").and_then(Value::as_u64)?.try_into().ok()?, at_us: num(v.get("at"))? as i64 }),
        _ => None,
    }
}

/// Whose sound can be had, as `soundFrom` says it; an app that isn't one is left out.
fn sound_from(v: &Value) -> Option<ScreenSoundFrom> {
    let word = |v: &Value, k: &str, max: usize| v.get(k).and_then(Value::as_str).filter(|s| !s.is_empty() && s.encode_utf16().count() <= max && !s.chars().any(unshown)).map(str::to_string);
    let apps = v.get("apps")?.as_array()?.iter();
    Some(ScreenSoundFrom {
        apps: apps.filter_map(|a| Some(ScreenSoundApp { app: word(a, "app", SOUND_APP_ID_MAX)?, name: word(a, "name", SOUND_APP_NAME_MAX)? })).take(SOUND_APPS_MAX).collect(),
        gone: v.get("gone").and_then(Value::as_bool) == Some(true),
    })
}

/// A stream frame that is sound: its time and its packet. `None` for any other frame, and for a packet that isn't one.
pub fn sound_of(f: &[u8]) -> Option<ScreenSound> {
    let head: &[u8; HEADER] = f.get(..HEADER)?.try_into().ok()?;
    let len = u32::from_be_bytes([head[12], head[13], head[14], head[15]]) as usize;
    if head[0] != 1 || head[1] != KIND_SOUND || len == 0 || len > SOUND_PACKET_MAX || f.len() != HEADER + len {
        return None;
    }
    let timestamp_us = i64::from_be_bytes([head[4], head[5], head[6], head[7], head[8], head[9], head[10], head[11]]);
    Some(ScreenSound { timestamp_us, opus: f[HEADER..].to_vec() })
}

/// Puts the parts of a copy together (`ScreenControlClip`). One at a time: a part of another copy drops what was begun, and one
/// that is longer than a copy may be is dropped whole.
#[derive(Default)]
pub struct ClipReader {
    id: Option<u64>,
    picture: bool,
    data: String,
    too_long: bool,
}

impl ClipReader {
    /// One line of the control stream; the whole copy with its last part, `None` for every other line.
    pub fn push(&mut self, line: &[u8]) -> Option<ScreenControlEvent> {
        let v: Value = serde_json::from_slice(line).ok()?;
        if v.get("ev").and_then(Value::as_str) != Some("clip") {
            return None;
        }
        let id = v.get("id").and_then(Value::as_u64)?;
        let picture = match v.get("type").and_then(Value::as_str)? {
            "text" => false,
            "png" => true,
            _ => return None,
        };
        let data = v.get("data").and_then(Value::as_str)?;
        if self.id != Some(id) {
            *self = ClipReader { id: Some(id), picture, ..Default::default() };
        }
        if self.data.len() + data.len() > CLIP_MAX.div_ceil(3) * 4 {
            self.too_long = true;
            self.data = String::new();
        }
        if !self.too_long {
            self.data.push_str(data);
        }
        if v.get("last").and_then(Value::as_bool) != Some(true) {
            return None;
        }
        let whole = std::mem::take(self);
        if whole.too_long {
            return None;
        }
        let bytes = from_b64(&whole.data)?;
        if whole.picture {
            bytes.starts_with(PNG_HEAD).then_some(ScreenControlEvent::CopiedPicture { png: bytes })
        } else {
            String::from_utf8(bytes).ok().filter(|t| !t.is_empty()).map(|text| ScreenControlEvent::CopiedText { text })
        }
    }
}

/// Why this isn't pasted there, for the person (the desktop's own sentences), or None when it is.
pub fn paste_problem(picture: bool, bytes: usize, relayed: bool) -> Option<&'static str> {
    if relayed && picture {
        return Some("Pictures aren't pasted while the connection goes through a relay.");
    }
    if relayed && bytes > CLIP_RELAY_MAX {
        return Some("Not pasted: that is more than 256 KB, the most through a relay.");
    }
    (bytes > CLIP_MAX).then_some("Not pasted: that is more than 8 MB.")
}

/// Something pasted, as the control stream's lines (`ScreenViewerClip`).
pub fn clip_lines(id: u32, picture: bool, bytes: &[u8]) -> Vec<Vec<u8>> {
    let parts: Vec<&[u8]> = if bytes.is_empty() { vec![bytes] } else { bytes.chunks(CLIP_PART / 4 * 3).collect() };
    let count = parts.len();
    parts
        .into_iter()
        .enumerate()
        .map(|(i, part)| {
            let mut o = json!({ "kind": "clip", "id": id, "type": if picture { "png" } else { "text" }, "data": b64(part) });
            if i + 1 == count {
                o["last"] = json!(true);
            }
            note_line(&o)
        })
        .collect()
}

/// This phone's figures as the protocol's `report`, each within its bounds.
fn report_note(fps: f64, width: u32, height: u32, delay_ms: Option<f64>, decode_ms: Option<f64>) -> Value {
    let tenth = |n: f64, max: f64| {
        let n = if n.is_finite() { n.clamp(0.0, max) } else { 0.0 };
        (n * 10.0).round() / 10.0
    };
    let mut o = json!({ "kind": "report", "fps": tenth(fps, 1000.0), "width": width.min(100_000), "height": height.min(100_000) });
    if let Some(d) = delay_ms {
        o["delayMs"] = json!(tenth(d, 60_000.0).round());
    }
    if let Some(d) = decode_ms {
        o["decodeMs"] = json!(tenth(d, 60_000.0));
    }
    o
}

/// A line of this phone's own that is no input.
fn note_line(o: &Value) -> Vec<u8> {
    let mut line = serde_json::to_vec(o).expect("JSON");
    line.push(b'\n');
    line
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

    /// Lines that mean something only together (the parts of a paste): all of them, or none and why.
    pub fn push_all(&self, lines: Vec<Vec<u8>>) -> Result<(), CoreError> {
        let mut g = self.state();
        if g.closed {
            return Err(CoreError::offline("the screen isn't being controlled from here any more"));
        }
        if g.q.len() + lines.len() > INPUT_HARD_MAX {
            return Err(CoreError::refused("Not pasted: what you pasted before is still on its way. Try again in a moment."));
        }
        g.q.extend(lines.into_iter().map(|l| (false, l)));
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
    /// Only the newest notice waits too, the newest copy, and the newest word about the session.
    notice: Option<ScreenControlEvent>,
    copied: Option<ScreenControlEvent>,
    session: Option<ScreenControlEvent>,
    mark: Option<ScreenControlEvent>,
    closed: bool,
}

/// The computer's control events waiting for the app: every shape in the order it came, then the newest of each other kind,
/// the cursor last.
pub struct EventQueue {
    s: StdMutex<EventState>,
    notify: Notify,
}

impl Default for EventQueue {
    fn default() -> Self {
        EventQueue { s: StdMutex::new(EventState { shapes: VecDeque::new(), shape_bytes: 0, cursor: None, notice: None, copied: None, session: None, mark: None, closed: false }), notify: Notify::new() }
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
        match &e {
            ScreenControlEvent::Cursor { .. } => g.cursor = Some(e),
            ScreenControlEvent::Notice { .. } | ScreenControlEvent::BriefNotice { .. } => g.notice = Some(e),
            ScreenControlEvent::CopiedText { .. } | ScreenControlEvent::CopiedPicture { .. } => g.copied = Some(e),
            ScreenControlEvent::Session { .. } => g.session = Some(e),
            ScreenControlEvent::Mark { .. } => g.mark = Some(e),
            ScreenControlEvent::CursorShape { png, .. } | ScreenControlEvent::SharpCursorShape { png, .. } => {
                let n = png.len();
                while !g.shapes.is_empty() && (g.shapes.len() >= SHAPES_MAX || g.shape_bytes + n > SHAPE_BYTES_MAX) {
                    if let Some(ScreenControlEvent::CursorShape { png: old, .. } | ScreenControlEvent::SharpCursorShape { png: old, .. }) = g.shapes.pop_front() {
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

    /// Takes the next event without waiting: a shape first, then the mark, the session, the copy, the notice, and last the cursor.
    pub fn take(&self) -> Option<ScreenControlEvent> {
        let mut g = self.state();
        if let Some(e) = g.shapes.pop_front() {
            if let ScreenControlEvent::CursorShape { png, .. } | ScreenControlEvent::SharpCursorShape { png, .. } = &e {
                g.shape_bytes -= png.len();
            }
            return Some(e);
        }
        let first = g.mark.take().or_else(|| g.session.take()).or_else(|| g.copied.take());
        first.or_else(|| g.notice.take()).or_else(|| g.cursor.take())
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

#[derive(Default)]
struct SoundState {
    q: VecDeque<ScreenSound>,
    /// The person wants to hear the computer.
    on: bool,
    closed: bool,
}

/// The computer's sound waiting for the app: at most half a second of it, the oldest dropped first; none while it is off.
#[derive(Default)]
pub struct SoundQueue {
    s: StdMutex<SoundState>,
    notify: Notify,
}

impl SoundQueue {
    fn state(&self) -> std::sync::MutexGuard<'_, SoundState> {
        self.s.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn turn(&self, on: bool) {
        let mut g = self.state();
        g.on = on;
        g.q.clear();
    }

    pub fn push(&self, p: ScreenSound) {
        let mut g = self.state();
        if g.closed || !g.on {
            return;
        }
        while g.q.len() >= SOUND_WAITING_MAX {
            g.q.pop_front();
        }
        g.q.push_back(p);
        drop(g);
        self.notify.notify_one();
    }

    pub fn take(&self) -> Option<ScreenSound> {
        self.state().q.pop_front()
    }

    /// The next packet, waiting for one; None once the watch is over.
    async fn next(&self, stop: &mut watch::Receiver<bool>) -> Option<ScreenSound> {
        loop {
            let notified = self.notify.notified();
            if self.state().closed || *stop.borrow() {
                return None;
            }
            if let Some(p) = self.take() {
                return Some(p);
            }
            tokio::select! {
                _ = notified => {}
                _ = stop.changed() => {}
            }
        }
    }

    pub fn close(&self) {
        let mut g = self.state();
        g.closed = true;
        g.q.clear();
        drop(g);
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
    sound: SoundQueue,
    /// The pastes of this watch, counted: each has an id of its own.
    pastes: AtomicU32,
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
            sound: SoundQueue::default(),
            pastes: AtomicU32::new(0),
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
        self.sound.close();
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
            w.sound.close();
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

/// What `screen.watch` is asked. No `window`: the computer picks its own, and 1 on a relayed link, so stills never queue up. Nothing named is nothing said.
fn watch_params(display: u32, max_kbps: Option<u32>, stills: bool, codecs: &[String]) -> Value {
    let mut params = json!({ "display": display });
    if stills {
        params["preview"] = json!(true);
    }
    if let Some(k) = max_kbps {
        params["maxKbps"] = json!(k.clamp(50, 50_000));
    }
    if !codecs.is_empty() {
        params["codecs"] = json!(codecs);
    }
    params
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
    pub(super) async fn watch_screen(self: &Arc<Self>, display: u32, max_kbps: Option<u32>, stills: bool, codecs: Vec<String>, on: Option<String>) -> Result<Arc<ScreenWatch>, CoreError> {
        // An older MOSS would show a display of its own: whose they are is asked first.
        if on.is_some() {
            screen_displays(&**self, on.as_deref()).await?;
        }
        let s = self.session(DIAL_TIMEOUT + HELLO_TIMEOUT).await?;
        let call = CallGuard::new(&s);
        let params = whose(watch_params(display, max_kbps, stills, &codecs), on.as_deref());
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
        w.sound.close();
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
        // Never through the pictures' queue, which may be full: late sound is worth nothing.
        if let Some(p) = sound_of(&f) {
            w.sound.push(p);
            continue;
        }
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
    let mut clip = ClipReader::default();
    let mut session = None;
    loop {
        let read = tokio::select! {
            r = net::read_frame(&mut recv, CONTROL_LINE_MAX) => r,
            _ = stop.changed() => return,
        };
        match read {
            Ok(Some(f)) => {
                let Some(lines) = cut.push(&f) else { break };
                for line in lines {
                    let Some(e) = parse_control_line(&line).or_else(|| clip.push(&line)) else { continue };
                    if let ScreenControlEvent::Session { path, .. } = &e {
                        // Said every second: the app hears it when it changes.
                        if session.as_ref() == Some(&e) {
                            continue;
                        }
                        if let Some(path) = path {
                            w.path.lock().unwrap_or_else(PoisonError::into_inner).relayed = path == "relay";
                        }
                        session = Some(e.clone());
                    }
                    w.events.push(e);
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

    /// Takes the screen over from a bot or a coding session (`screen.take`), through this watch: it stops there until it is given back, or a moment after the watch ended.
    /// Refused in the environment's own words. Asked again for the same one it changes nothing.
    pub async fn take_from(&self, worker: crate::engine::ScreenWorker) -> Result<(), CoreError> {
        let (shared, session) = (self.shared.clone(), self.session.clone());
        crate::runtime::spawn(async move {
            if shared.stopped() || shared.over.load(Ordering::Acquire) {
                return Err(CoreError::Closed { reason: "the watch has ended".into() });
            }
            let mut p = worker.named();
            p["stream"] = json!(shared.stream);
            let r = session.request("screen.take", whose(p, shared.on.as_deref()), Some(TAKE_CALL)).await?;
            if r.is_object() && r.get("ok").and_then(Value::as_bool) != Some(false) {
                return Ok(());
            }
            Err(CoreError::refused("the screen couldn't be taken over"))
        })
        .await
    }

    /// This phone's decoder failed on the video that came: the computer is asked again for the same watch with what is named here, and the stream goes on in
    /// that after a new config. What failed is not named again.
    pub async fn name_codecs(&self, codecs: Vec<String>) -> Result<(), CoreError> {
        let (shared, session) = (self.shared.clone(), self.session.clone());
        crate::runtime::spawn(async move {
            if shared.stopped() || shared.over.load(Ordering::Acquire) {
                return Err(CoreError::Closed { reason: "the watch has ended".into() });
            }
            let r = session.request("screen.watch", whose(watch_params(shared.display, None, false, &codecs), shared.on.as_deref()), Some(TAKE_CALL)).await?;
            if r.get("stream").and_then(Value::as_str) == Some(shared.stream.as_str()) {
                return Ok(());
            }
            Err(CoreError::protocol("screen.watch answered another stream"))
        })
        .await
    }

    /// Hears the computer, or no longer. Only after it said that it can be heard (`Session`): an older one skips the line.
    pub fn set_sound(&self, on: bool) -> Result<(), CoreError> {
        self.shared.sound.turn(on);
        self.note(&json!({ "kind": "sound", "on": on }))
    }

    /// Hears one app there, or without one whichever is in front, in place of what was heard. Only after it said that it can
    /// (`Session`'s `sound_from`). A note of its own: an older MOSS in between leaves it out, and then nothing is heard, never
    /// everything.
    pub fn hear(&self, app: Option<String>) -> Result<(), CoreError> {
        if let Some(a) = &app {
            if a.is_empty() || a.encode_utf16().count() > SOUND_APP_ID_MAX {
                return Err(CoreError::invalid("that isn't an app to hear"));
            }
        }
        self.shared.sound.turn(true);
        self.note(&match app {
            Some(a) => json!({ "kind": "hear", "app": a }),
            None => json!({ "kind": "hear" }),
        })
    }

    /// The next packet of what the computer plays, waiting for one while the sound is off or nothing plays. At most half a
    /// second waits, the newest. None once the watch has ended or was stopped. Safe to abandon.
    pub async fn next_sound(&self) -> Option<ScreenSound> {
        let mut stop = self.shared.stop_rx.clone();
        self.shared.sound.next(&mut stop).await
    }

    /// This phone puts what the person copies there on his clipboard here: from now on the computer sends it, after his own
    /// press only (`CopiedText`, `CopiedPicture`). Only after it said that it can (`Session`).
    pub fn take_copies(&self) -> Result<(), CoreError> {
        self.note(&json!({ "kind": "clips" }))
    }

    /// Asks for the stream's time right after an input (`Mark` answers with the same id): what measures the delay from an input to
    /// its picture. Only after a `Session`, as `report`.
    pub fn mark(&self, id: u32) -> Result<(), CoreError> {
        self.note(&json!({ "kind": "mark", "id": id % (1 << 31) }))
    }

    /// How this phone sees the watch, for the computers' logs: pictures drawn a second, the size they come in, the delay from an
    /// input to its picture and the time a picture takes to decode, in milliseconds, when they were measured.
    pub fn report(&self, fps: f64, width: u32, height: u32, delay_ms: Option<f64>, decode_ms: Option<f64>) -> Result<(), CoreError> {
        self.note(&report_note(fps, width, height, delay_ms, decode_ms))
    }

    /// Text the person pastes: it is on the computer's clipboard before anything sent after it arrives, so the paste keys follow
    /// it. Refused whole, in words for the person, when it is too long for the way it goes.
    pub fn paste_text(&self, text: String) -> Result<(), CoreError> {
        self.paste(false, text.as_bytes())
    }

    /// A picture the person pastes (PNG), as `paste_text`.
    pub fn paste_picture(&self, png: Vec<u8>) -> Result<(), CoreError> {
        if !png.starts_with(PNG_HEAD) {
            return Err(CoreError::invalid("a picture is pasted as PNG"));
        }
        self.paste(true, &png)
    }

    /// The next thing the computer says on the control stream: every shape's picture first, then what it offers, what was copied
    /// there, its notice, and the pointer's newest position. None once the watch has ended or was stopped. Safe to abandon.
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

impl ScreenWatch {
    fn queue(&self) -> Result<Arc<LineQueue>, CoreError> {
        let q = self.shared.control.lock().unwrap_or_else(PoisonError::into_inner).clone();
        q.ok_or_else(|| CoreError::offline("this screen can't be controlled from here right now"))
    }

    fn note(&self, o: &Value) -> Result<(), CoreError> {
        self.queue()?.push(false, note_line(o))
    }

    fn paste(&self, picture: bool, bytes: &[u8]) -> Result<(), CoreError> {
        if let Some(why) = paste_problem(picture, bytes.len(), self.relayed()) {
            return Err(CoreError::refused(why));
        }
        let q = self.queue()?;
        let id = self.shared.pastes.fetch_add(1, Ordering::AcqRel) % (1 << 31);
        q.push_all(clip_lines(id, picture, bytes))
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
        assert_eq!(watch_params(7, None, false, &[]), json!({ "display": 7 }));
        assert_eq!(watch_params(7, Some(10), true, &[]), json!({ "display": 7, "preview": true, "maxKbps": 50 }));
        assert_eq!(watch_params(7, None, false, &["hevc".into(), "h264-high".into()]), json!({ "display": 7, "codecs": ["hevc", "h264-high"] }));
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
        // What stood is over: an empty line takes its place.
        assert_eq!(parse_control_line(br#"{"ev":"notice","text":"the view is back","brief":true,"over":true}"#), Some(n("")));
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
    fn what_the_computer_offers_is_read_from_its_own_line_a_second() {
        let quiet = ScreenControlEvent::Session { sound: false, clip: false, path: Some("lan".into()), limit: None, locked: false, other_user: false, sound_from: None };
        assert_eq!(parse_control_line(br#"{"ev":"stats","path":"lan","fps":30,"kbps":8000,"maxKbps":8000}"#), Some(quiet));
        let all = ScreenControlEvent::Session { sound: true, clip: true, path: Some("relay".into()), limit: Some("relay".into()), locked: true, other_user: true, sound_from: None };
        assert_eq!(parse_control_line(br#"{"ev":"stats","path":"relay","fps":3.5,"kbps":600,"maxKbps":600,"limit":"relay","locked":true,"otherUser":true,"sound":true,"clip":true}"#), Some(all));
        assert_eq!(parse_control_line(br#"{"ev":"mark","id":4,"at":1234567.5}"#), Some(ScreenControlEvent::Mark { id: 4, at_us: 1_234_567 }));
        // A word this phone doesn't know is left out, the rest is read.
        let from = |line: &str| match parse_control_line(format!(r#"{{"ev":"stats","sound":true,"soundFrom":{line}}}"#).as_bytes()) {
            Some(ScreenControlEvent::Session { sound_from, .. }) => sound_from,
            other => panic!("{other:?}"),
        };
        let music = ScreenSoundApp { app: "com.example.music".into(), name: "Music".into() };
        assert_eq!(from(r#"{"apps":[{"app":"com.example.music","name":"Music"},{"app":"","name":"x"},{"name":"y"},7]}"#), Some(ScreenSoundFrom { apps: vec![music], gone: false }));
        assert_eq!(from(r#"{"apps":[],"gone":true}"#), Some(ScreenSoundFrom { apps: vec![], gone: true }));
        assert_eq!(from(r#"{"gone":true}"#), None);
        assert_eq!(from(&format!(r#"{{"apps":[{}]}}"#, vec![r#"{"app":"a","name":"b"}"#; 20].join(","))).map(|f| f.apps.len()), Some(SOUND_APPS_MAX));
        assert!(matches!(parse_control_line(br#"{"ev":"stats","path":"pigeon","limit":"moon","clip":true}"#), Some(ScreenControlEvent::Session { path: None, limit: None, clip: true, .. })));
        assert_eq!(parse_control_line(br#"{"ev":"notice","text":"Files aren't copied between the two screens.","brief":true}"#), Some(ScreenControlEvent::BriefNotice { text: "Files aren't copied between the two screens.".into() }));
    }

    #[test]
    fn a_sharp_shape_is_taken_in_the_place_of_the_plain_one() {
        let (plain, sharp) = (b64(&[1, 2]), b64(&[3, 4, 5]));
        let line = |scale: &str| format!(r#"{{"ev":"cursorShape","shapeId":"a","png":"{plain}","hotspot":{{"x":4,"y":5}},"sharp":{{"png":"{sharp}","scale":{scale}}}}}"#);
        assert_eq!(parse_control_line(line("2").as_bytes()), Some(ScreenControlEvent::SharpCursorShape { shape_id: "a".into(), png: vec![3, 4, 5], scale: 2.0, hotspot_x: 4.0, hotspot_y: 5.0 }));
        assert_eq!(parse_control_line(line("0").as_bytes()), Some(ScreenControlEvent::CursorShape { shape_id: "a".into(), png: vec![1, 2], hotspot_x: 4.0, hotspot_y: 5.0 }));
    }

    #[test]
    fn a_report_stays_within_the_protocols_bounds() {
        assert_eq!(report_note(29.96, 1920, 1080, Some(81.4), Some(3.24)), json!({ "kind": "report", "fps": 30.0, "width": 1920, "height": 1080, "delayMs": 81.0, "decodeMs": 3.2 }));
        assert_eq!(report_note(f64::NAN, 1, 200_000, Some(1e9), None), json!({ "kind": "report", "fps": 0.0, "width": 1, "height": 100_000, "delayMs": 60_000.0 }));
    }

    fn sound_frame(kind: u8, timestamp_us: i64, opus: &[u8]) -> Vec<u8> {
        let mut f = vec![1, kind, 0, 0];
        f.extend(timestamp_us.to_be_bytes());
        f.extend((opus.len() as u32).to_be_bytes());
        f.extend(opus);
        f
    }

    #[test]
    fn a_sound_packet_is_read_with_its_time_and_a_picture_is_not_one() {
        assert_eq!(sound_of(&sound_frame(7, 20_000, &[1, 2, 3])), Some(ScreenSound { timestamp_us: 20_000, opus: vec![1, 2, 3] }));
        assert_eq!(sound_of(&sound_frame(2, 20_000, &[1, 2, 3])), None);
        assert_eq!(sound_of(&sound_frame(7, 0, &[])), None);
        assert_eq!(sound_of(&sound_frame(7, 0, &vec![0; SOUND_PACKET_MAX + 1])), None);
        assert_eq!(sound_of(&[1, 7, 0]), None);
        // Whatever this doesn't read, the pictures' reader skips.
        assert_eq!(parse_frame(&sound_frame(7, 0, &[]), true), Ok(None));
    }

    #[test]
    fn half_a_second_of_sound_waits_the_newest_and_none_while_it_is_off() {
        let q = SoundQueue::default();
        let p = |i: i64| ScreenSound { timestamp_us: i, opus: vec![1] };
        q.push(p(0));
        assert_eq!(q.take(), None, "nobody asked for it");
        q.turn(true);
        for i in 0..40 {
            q.push(p(i));
        }
        assert_eq!(q.take(), Some(p(15)));
        q.turn(false);
        assert_eq!(q.take(), None, "what waited goes with the sound");
        q.turn(true);
        q.close();
        q.push(p(1));
        assert_eq!(q.take(), None);
    }

    fn there(line: &[u8]) -> Vec<u8> {
        // The computer's lines differ from the phone's only in their first key.
        String::from_utf8(line.to_vec()).unwrap().replacen(r#""kind":"clip""#, r#""ev":"clip""#, 1).into_bytes()
    }

    #[test]
    fn a_paste_goes_as_lines_of_the_protocol_and_a_copy_is_put_together_again() {
        let text = "Straße, 你好\n".repeat(4_000);
        let lines = clip_lines(3, false, text.as_bytes());
        assert!(lines.len() > 1);
        for (i, l) in lines.iter().enumerate() {
            assert!(l.len() <= CONTROL_LINE_MAX && l.last() == Some(&b'\n'));
            let v: Value = serde_json::from_slice(l).unwrap();
            assert_eq!((v["kind"].as_str(), v["id"].as_u64(), v["type"].as_str()), (Some("clip"), Some(3), Some("text")));
            assert!(v["data"].as_str().unwrap().len() <= CLIP_PART);
            assert_eq!(v.get("last"), (i + 1 == lines.len()).then_some(&json!(true)));
        }
        let mut r = ClipReader::default();
        let got: Vec<_> = lines.iter().filter_map(|l| r.push(&there(l))).collect();
        assert_eq!(got, vec![ScreenControlEvent::CopiedText { text }]);
        let png = [PNG_HEAD, &[7; 40_000]].concat();
        let got: Vec<_> = clip_lines(4, true, &png).iter().filter_map(|l| r.push(&there(l))).collect();
        assert_eq!(got, vec![ScreenControlEvent::CopiedPicture { png }]);
        let one: Value = serde_json::from_slice(&clip_lines(0, false, b"")[0]).unwrap();
        assert_eq!(one, json!({ "kind": "clip", "id": 0, "type": "text", "data": "", "last": true }));
    }

    #[test]
    fn a_copy_that_is_broken_off_too_long_or_not_what_it_says_is_dropped_whole() {
        let mut r = ClipReader::default();
        assert_eq!(r.push(br#"{"ev":"clip","id":1,"type":"text","data":"YWJj"}"#), None);
        assert_eq!(r.push(br#"{"ev":"clip","id":2,"type":"text","data":"ZGVm","last":true}"#), Some(ScreenControlEvent::CopiedText { text: "def".into() }));
        assert_eq!(r.push(br#"{"ev":"clip","id":3,"type":"png","data":"ZGVm","last":true}"#), None, "not a PNG");
        assert_eq!(r.push(br#"{"ev":"clip","id":4,"type":"text","data":"/w==","last":true}"#), None, "not text");
        assert_eq!(r.push(br#"{"ev":"clip","id":5,"type":"text","data":"not base64","last":true}"#), None);
        assert_eq!(r.push(br#"{"ev":"cursor","x":1,"y":1,"shapeId":"a"}"#), None);
        let mut got = vec![];
        for l in clip_lines(6, false, &vec![b'a'; CLIP_MAX + 3]) {
            got.extend(r.push(&there(&l)));
        }
        assert_eq!(got, vec![]);
        assert_eq!(r.push(br#"{"ev":"clip","id":7,"type":"text","data":"b2s=","last":true}"#), Some(ScreenControlEvent::CopiedText { text: "ok".into() }));
    }

    #[test]
    fn what_is_too_much_to_paste_says_so() {
        assert_eq!(paste_problem(false, CLIP_MAX, false), None);
        assert_eq!(paste_problem(true, CLIP_MAX, false), None);
        assert_eq!(paste_problem(true, CLIP_MAX + 1, false), Some("Not pasted: that is more than 8 MB."));
        assert_eq!(paste_problem(false, CLIP_RELAY_MAX, true), None);
        assert_eq!(paste_problem(false, CLIP_RELAY_MAX + 1, true), Some("Not pasted: that is more than 256 KB, the most through a relay."));
        assert_eq!(paste_problem(true, 10, true), Some("Pictures aren't pasted while the connection goes through a relay."));
    }

    #[test]
    fn a_paste_goes_whole_or_not_at_all_and_its_keys_come_after_it() {
        let q = LineQueue::default();
        let largest = clip_lines(1, true, &vec![0; CLIP_MAX]);
        assert!(largest.len() * 2 < INPUT_HARD_MAX);
        q.push_all(largest.clone()).unwrap();
        q.push(false, b"keys\n".to_vec()).unwrap();
        assert_eq!(q.state().q.back().unwrap().1, b"keys\n".to_vec());
        q.push_all(largest.clone()).unwrap();
        let before = q.len();
        assert!(matches!(q.push_all(largest.clone()), Err(CoreError::Refused { .. })));
        assert_eq!(q.len(), before, "nothing of it is sent");
        q.close();
        assert!(matches!(q.push_all(vec![b"x\n".to_vec()]), Err(CoreError::Offline { .. })));
    }

    #[test]
    fn only_the_newest_copy_and_session_wait_and_they_come_before_the_cursor() {
        let q = EventQueue::default();
        let session = |sound: bool| ScreenControlEvent::Session { sound, clip: true, path: None, limit: None, locked: false, other_user: false, sound_from: None };
        let copied = |t: &str| ScreenControlEvent::CopiedText { text: t.into() };
        q.push(ScreenControlEvent::Cursor { x: 1.0, y: 1.0, shape_id: "arrow".into() });
        q.push(copied("one"));
        q.push(session(false));
        q.push(copied("two"));
        q.push(session(true));
        assert_eq!(q.take(), Some(session(true)));
        assert_eq!(q.take(), Some(copied("two")));
        assert!(matches!(q.take(), Some(ScreenControlEvent::Cursor { .. })));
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
