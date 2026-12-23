//! Control messages, engine to helper (`{"op": …}`), parsed with serde_json and with each field's range kept as
//! native/screen/README.md says. As the macOS helper does, a number is read as a double and truncated, an unknown field
//! is ignored, a missing or mistyped optional field takes its default, and a value outside its range is brought to the
//! range (the window to 1 to 8, `scale` to 0.25 to 1, `quality` to 0.05 to 1).

use crate::clip::Clip;
use crate::input::{parse_input, Input};
use crate::wire::StreamCodec;
use serde_json::{Map, Value};

pub const DEFAULT_MAX_KBPS: u32 = 6000;
pub const MIN_MAX_KBPS: u32 = 50;
pub const MAX_MAX_KBPS: u32 = 50_000;
pub const DEFAULT_FPS: u32 = 60;
pub const MAX_VIDEO_FPS: u32 = 120;
pub const DEFAULT_WINDOW: u32 = 2;
pub const MAX_WINDOW: u32 = 8;
pub const DEFAULT_QUALITY: f64 = 0.6;

#[derive(Debug, Clone, PartialEq)]
pub struct StartOp {
    /// None means the main display.
    pub display: Option<u32>,
    pub max_kbps: u32,
    /// As asked; `video_fps` and `stills_fps` give what a stream uses.
    pub fps: Option<f64>,
    pub window: u32,
    pub encoder_id: Option<String>,
    pub codec: StreamCodec,
    /// 0.25 to 1.
    pub scale: Option<f64>,
    /// Pixels.
    pub max_width: Option<u32>,
    /// 0.05 to 1, for stills.
    pub quality: f64,
}

impl StartOp {
    /// Frames a second of a video stream: 1 to 120, 60 by default.
    pub fn video_fps(&self) -> u32 {
        match self.fps {
            Some(f) => (f as u32).clamp(1, MAX_VIDEO_FPS),
            None => DEFAULT_FPS,
        }
    }

    /// Pictures a second of a stills stream: 0.2 up to `ceiling` (2 on the Mac), 1 by default.
    pub fn stills_fps(&self, ceiling: f64) -> f64 {
        crate::stills::clamp_fps(self.fps, ceiling)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Op {
    Displays,
    Encoders,
    Start(StartOp),
    Stop,
    Keyframe,
    Bitrate { kbps: u32 },
    Ack { timestamp_us: i64, need_keyframe: bool },
    Input(Input),
    /// Something the person pasted: on the clipboard before the next input.
    Clipboard(Clip),
    /// Answer with a `clipboard` event.
    ClipboardRead,
    /// Answer with a `permissions` event; reads only, raises no prompt.
    Permissions,
    /// Ask the system for the grants (its prompts), then answer with a `permissions` event. The engine sends it only for a
    /// person's own press.
    Ask,
    Stats,
    Shutdown,
}

fn number(m: &Map<String, Value>, key: &str) -> Option<f64> {
    m.get(key).and_then(Value::as_f64)
}

fn clamp_kbps(v: f64) -> u32 {
    (v as i64).clamp(i64::from(MIN_MAX_KBPS), i64::from(MAX_MAX_KBPS)) as u32
}

fn parse_start(m: &Map<String, Value>) -> Result<StartOp, String> {
    let display = match number(m, "display") {
        None => None,
        Some(v) if (0.0..=f64::from(u32::MAX)).contains(&v) => Some(v as u32),
        Some(_) => return Err("display is not a display id".to_string()),
    };
    let codec = match m.get("codec").and_then(Value::as_str) {
        None | Some("h264") => StreamCodec::H264,
        Some("jpeg") => StreamCodec::Jpeg,
        Some(other) => return Err(format!("unknown codec {other}")),
    };
    Ok(StartOp {
        display,
        max_kbps: number(m, "maxKbps").map_or(DEFAULT_MAX_KBPS, clamp_kbps),
        fps: number(m, "fps"),
        window: number(m, "window").map_or(DEFAULT_WINDOW, |w| (w as i64).clamp(1, i64::from(MAX_WINDOW)) as u32),
        encoder_id: m.get("encoderId").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string),
        codec,
        scale: number(m, "scale").map(|s| s.clamp(0.25, 1.0)),
        max_width: number(m, "maxWidth").filter(|w| *w >= 1.0).map(|w| w.min(f64::from(u32::MAX)) as u32),
        quality: number(m, "quality").map_or(DEFAULT_QUALITY, |q| q.clamp(0.05, 1.0)),
    })
}

/// The most bytes a restore token may have (a portal's are a UUID; anything longer is not one).
pub const RESTORE_TOKEN_MAX: usize = 4096;

/// The Wayland portal's restore token the engine sends on `start`, `ask` and `permissions` (`restoreToken`), when it holds one. It is
/// additive: the macOS and Windows helpers never read it, and the ops parse as they always did. Only printable ASCII without spaces,
/// 1 to `RESTORE_TOKEN_MAX` bytes; anything else is no token at all.
pub fn restore_token(payload: &[u8]) -> Option<String> {
    let value: Value = serde_json::from_slice(payload).ok()?;
    let t = value.as_object()?.get("restoreToken")?.as_str()?;
    let ok = !t.is_empty() && t.len() <= RESTORE_TOKEN_MAX && t.bytes().all(|b| (0x21..=0x7e).contains(&b));
    ok.then(|| t.to_string())
}

/// One control message's payload. The error is the reason, as the helper reports it in an `error` event.
pub fn parse_op(payload: &[u8]) -> Result<Op, String> {
    let needs_op = || "a control message needs an op".to_string();
    let value: Value = serde_json::from_slice(payload).map_err(|_| needs_op())?;
    let m = value.as_object().ok_or_else(needs_op)?;
    let op = m.get("op").and_then(Value::as_str).ok_or_else(needs_op)?;
    match op {
        "displays" => Ok(Op::Displays),
        "encoders" => Ok(Op::Encoders),
        "start" => parse_start(m).map(Op::Start),
        "stop" => Ok(Op::Stop),
        "permissions" => Ok(Op::Permissions),
        "ask" => Ok(Op::Ask),
        "keyframe" => Ok(Op::Keyframe),
        "bitrate" => match number(m, "kbps") {
            Some(k) => Ok(Op::Bitrate { kbps: clamp_kbps(k) }),
            None => Err("bitrate needs kbps".to_string()),
        },
        "ack" => match number(m, "timestamp") {
            Some(t) => Ok(Op::Ack { timestamp_us: t as i64, need_keyframe: m.get("needKeyframe").and_then(Value::as_bool).unwrap_or(false) }),
            None => Err("ack needs a timestamp".to_string()),
        },
        "input" => parse_input(m).map(Op::Input),
        "clipboard" => Clip::parse(m).map(Op::Clipboard),
        "clipboardRead" => Ok(Op::ClipboardRead),
        "stats" => Ok(Op::Stats),
        "shutdown" => Ok(Op::Shutdown),
        other => Err(format!("unknown op {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::input::{Modifier, Modifiers};
    use crate::wire::{control, WireReader};
    use serde_json::json;

    fn op(v: Value) -> Result<Op, String> {
        parse_op(v.to_string().as_bytes())
    }

    #[test]
    fn the_plain_ops() {
        assert_eq!(op(json!({"op": "displays"})), Ok(Op::Displays));
        assert_eq!(op(json!({"op": "encoders"})), Ok(Op::Encoders));
        assert_eq!(op(json!({"op": "stop"})), Ok(Op::Stop));
        assert_eq!(op(json!({"op": "keyframe"})), Ok(Op::Keyframe));
        assert_eq!(op(json!({"op": "stats"})), Ok(Op::Stats));
        assert_eq!(op(json!({"op": "permissions"})), Ok(Op::Permissions));
        assert_eq!(op(json!({"op": "ask"})), Ok(Op::Ask));
        assert_eq!(op(json!({"op": "shutdown"})), Ok(Op::Shutdown));
        assert_eq!(op(json!({"op": "bitrate", "kbps": 2500})), Ok(Op::Bitrate { kbps: 2500 }));
        assert_eq!(op(json!({"op": "bitrate", "kbps": 5})), Ok(Op::Bitrate { kbps: 50 }));
        assert!(op(json!({"op": "bitrate"})).is_err());
        assert_eq!(op(json!({"op": "ack", "timestamp": 1234567, "needKeyframe": true})), Ok(Op::Ack { timestamp_us: 1_234_567, need_keyframe: true }));
        assert_eq!(op(json!({"op": "ack", "timestamp": 9})), Ok(Op::Ack { timestamp_us: 9, need_keyframe: false }));
        assert!(op(json!({"op": "ack"})).is_err());
    }

    #[test]
    fn errors_say_why() {
        assert_eq!(parse_op(b"not json"), Err("a control message needs an op".to_string()));
        assert_eq!(op(json!([1])), Err("a control message needs an op".to_string()));
        assert_eq!(op(json!({"x": 1})), Err("a control message needs an op".to_string()));
        assert_eq!(op(json!({"op": "dance"})), Err("unknown op dance".to_string()));
    }

    #[test]
    fn start_defaults() {
        let Ok(Op::Start(s)) = op(json!({"op": "start"})) else { panic!("not a start") };
        assert_eq!(s.display, None);
        assert_eq!(s.max_kbps, 6000);
        assert_eq!(s.fps, None);
        assert_eq!(s.video_fps(), 60);
        assert_eq!(s.window, 2);
        assert_eq!(s.codec, StreamCodec::H264);
        assert_eq!(s.scale, None);
        assert_eq!(s.max_width, None);
        assert_eq!(s.quality, 0.6);
        assert_eq!(s.encoder_id, None);
        assert_eq!(s.stills_fps(2.0), 1.0);
    }

    #[test]
    fn start_ranges() {
        let Ok(Op::Start(s)) = op(json!({"op": "start", "display": 7, "maxKbps": 1e9, "fps": 500, "window": 99, "encoderId": "hw",
            "codec": "jpeg", "scale": 0.01, "maxWidth": 960.9, "quality": 7, "extra": true})) else { panic!("not a start") };
        assert_eq!(s.display, Some(7));
        assert_eq!(s.max_kbps, 50_000);
        assert_eq!(s.video_fps(), 120);
        assert_eq!(s.window, 8);
        assert_eq!(s.encoder_id.as_deref(), Some("hw"));
        assert_eq!(s.codec, StreamCodec::Jpeg);
        assert_eq!(s.scale, Some(0.25));
        assert_eq!(s.max_width, Some(960));
        assert_eq!(s.quality, 1.0);
        assert_eq!(s.stills_fps(2.0), 2.0);
        assert_eq!(s.stills_fps(10.0), 10.0);
        let Ok(Op::Start(low)) = op(json!({"op": "start", "window": 0, "maxKbps": 1, "fps": 0.01, "scale": 9, "quality": 0, "maxWidth": 0})) else { panic!("not a start") };
        assert_eq!((low.window, low.max_kbps, low.scale, low.quality, low.max_width), (1, 50, Some(1.0), 0.05, None));
        assert_eq!(low.video_fps(), 1);
        assert_eq!(low.stills_fps(2.0), 0.2);
    }

    #[test]
    fn start_refuses_a_display_that_is_not_an_id_and_an_unknown_codec() {
        assert!(op(json!({"op": "start", "display": -1})).is_err());
        assert!(op(json!({"op": "start", "display": 4294967296u64})).is_err());
        assert!(op(json!({"op": "start", "display": 4294967295u64})).is_ok());
        assert_eq!(op(json!({"op": "start", "codec": "vp9"})), Err("unknown codec vp9".to_string()));
        // A mistyped optional field takes its default.
        let Ok(Op::Start(s)) = op(json!({"op": "start", "window": "x", "fps": null})) else { panic!("not a start") };
        assert_eq!((s.window, s.fps), (2, None));
    }

    #[test]
    fn the_restore_token_is_read_beside_the_op_and_changes_nothing_else() {
        let start = json!({"op": "start", "restoreToken": "7b0c3c1e-91aa-4f6e-8d5c-0123456789ab"}).to_string();
        assert_eq!(restore_token(start.as_bytes()).as_deref(), Some("7b0c3c1e-91aa-4f6e-8d5c-0123456789ab"));
        assert!(matches!(parse_op(start.as_bytes()), Ok(Op::Start(_))));
        let ask = json!({"op": "ask", "restoreToken": "abc"}).to_string();
        assert_eq!(parse_op(ask.as_bytes()), Ok(Op::Ask));
        assert_eq!(restore_token(ask.as_bytes()).as_deref(), Some("abc"));
        let perms = json!({"op": "permissions", "restoreToken": "abc"}).to_string();
        assert_eq!(parse_op(perms.as_bytes()), Ok(Op::Permissions));
        for bad in [json!({"op": "ask"}), json!({"op": "ask", "restoreToken": ""}), json!({"op": "ask", "restoreToken": 7}),
            json!({"op": "ask", "restoreToken": "has space"}), json!({"op": "ask", "restoreToken": "x".repeat(RESTORE_TOKEN_MAX + 1)}),
            json!({"op": "ask", "restoreToken": "caf\u{e9}"})] {
            assert_eq!(restore_token(bad.to_string().as_bytes()), None, "{bad}");
        }
        assert_eq!(restore_token(json!({"op": "ask", "restoreToken": "x".repeat(RESTORE_TOKEN_MAX)}).to_string().as_bytes()).map(|t| t.len()), Some(RESTORE_TOKEN_MAX));
        assert_eq!(restore_token(b"not json"), None);
    }

    #[test]
    fn control_messages_round_trip() {
        let m = json!({"op": "input", "kind": "keyDown", "code": 36, "flags": ["shift", "command"]});
        let mut r = WireReader::new();
        let got = r.feed(&control(&m).unwrap());
        assert_eq!(
            parse_op(&got[0].payload),
            Ok(Op::Input(Input::KeyDown { code: 36, flags: Modifiers::NONE.with(Modifier::Shift).with(Modifier::Command) }))
        );
        assert_eq!(op(json!({"op": "input", "kind": "zoom"})), Err("unknown input kind zoom".to_string()));
    }
}
