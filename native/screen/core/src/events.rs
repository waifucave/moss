//! Events, helper to engine (`{"ev": …}`), with the field names of native/screen/README.md.

use crate::wire::{self, StreamCodec};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "ev", rename_all = "camelCase")]
pub enum Event {
    Ready(Ready),
    Displays(DisplayList),
    Encoders(EncoderList),
    Permissions(Permissions),
    Started(Started),
    Stopped(Stopped),
    Cursor(Cursor),
    CursorShape(CursorShape),
    Stats(Stats),
    Error(ErrorMessage),
    Notice(Notice),
    Waiting(Waiting),
    RestoreToken(RestoreToken),
    /// Someone else changed the clipboard while a stream runs; nothing of its content is said.
    ClipboardChanged,
    Clipboard(ClipboardContent),
}

/// The answer to `clipboardRead` (`clip::event`): what is there, or why nothing goes over.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClipboardContent {
    #[serde(rename = "type", default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub none: Option<String>,
}

impl Event {
    /// The event as one wire message (None when it cannot be serialised).
    pub fn to_wire(&self) -> Option<Vec<u8>> {
        wire::control(self)
    }
}

/// The first thing the helper sends.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ready {
    pub version: u32,
    pub pid: u32,
    /// Whether the process is its own responsible process (macOS TCC). Absent from the JSON when None: the engine takes a
    /// `ready` without it as a helper that does not answer `permissions` or `ask`. A helper that answers them sends it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub responsible: Option<bool>,
    /// What video this helper can make (the Linux helper sends it; the macOS helper does not, so it is absent from its JSON).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<ReadyVideo>,
    /// It reads and writes this computer's clipboard.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub clipboard: bool,
}

/// `ready`'s `video`: the encoder a watch will use (`openh264`, or `stills` when the system has no H.264 encoder) and whether a
/// VA-API driver offers H.264 encode (named, not used).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadyVideo {
    pub encoder: String,
    pub vaapi_h264: bool,
    /// Plain text (at most 200 characters), set only when the helper will send stills for lack of an encoder: what to install.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

impl Ready {
    /// A `ready` without `responsible`, with `video` and whether the clipboard is this helper's to use.
    pub fn event_video(pid: u32, video: ReadyVideo, clipboard: bool) -> Event {
        Event::Ready(Ready { version: crate::PROTOCOL_VERSION, pid, responsible: None, video: Some(video), clipboard })
    }

    /// A `ready` without `responsible`.
    pub fn event(pid: u32) -> Event {
        Event::Ready(Ready { version: crate::PROTOCOL_VERSION, pid, responsible: None, video: None, clipboard: false })
    }

    pub fn event_responsible(pid: u32, responsible: bool) -> Event {
        Event::Ready(Ready { version: crate::PROTOCOL_VERSION, pid, responsible: Some(responsible), video: None, clipboard: false })
    }
}

/// The answer to `permissions` and `ask`. Windows and X11 have no grants and answer true and true.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Permissions {
    pub screen_recording: bool,
    pub accessibility: bool,
}

impl Permissions {
    pub fn event(screen_recording: bool, accessibility: bool) -> Event {
        Event::Permissions(Permissions { screen_recording, accessibility })
    }
}

/// One display, in points (the operating system's layout units) and in the display's own pixels.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfo {
    pub id: u32,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub pixel_width: u32,
    pub pixel_height: u32,
    pub scale: f64,
    pub main: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DisplayList {
    pub displays: Vec<DisplayInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EncoderInfo {
    pub id: String,
    pub name: String,
    pub codec: String,
    pub hardware: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncoderList {
    pub encoders: Vec<EncoderInfo>,
    /// The first hardware encoder's id; empty when there is none.
    pub hardware_id: String,
}

impl EncoderList {
    pub fn new(encoders: Vec<EncoderInfo>) -> Self {
        let hardware_id = encoders.iter().find(|e| e.hardware).map(|e| e.id.clone()).unwrap_or_default();
        EncoderList { encoders, hardware_id }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Started {
    pub display: u32,
    /// Pixels, of the picture sent.
    pub width: u32,
    pub height: u32,
    /// The display's own scale.
    pub scale: f64,
    /// The picture's width over the display's pixel width.
    pub output_scale: f64,
    pub fps: f64,
    pub max_kbps: u32,
    pub window: u32,
    pub codec: StreamCodec,
    pub encoder: String,
    pub hardware: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StopReason {
    Requested,
    Restarted,
    Shutdown,
    Failed,
    /// The screen could not be captured for want of the person's permission. The `stopped` event comes first and the engine
    /// ends the viewers in its own words, so no `ended` frame follows.
    Permission,
}

impl StopReason {
    /// A stream replaced by a new `start` is not ended: its viewers go on from the new stream's config. A stop for want of
    /// permission sends no `ended` frame either. Every other stop ends the stream with one.
    pub fn sends_ended(self) -> bool {
        !matches!(self, StopReason::Restarted | StopReason::Permission)
    }

    /// The reason the `ended` frame carries: `failed` for a failure, `stopped` for everything else.
    pub fn end_reason(self) -> wire::EndReason {
        if self == StopReason::Failed {
            wire::EndReason::Failed
        } else {
            wire::EndReason::Stopped
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stopped {
    pub reason: StopReason,
}

/// Only when the position or the shape changed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cursor {
    pub x: f64,
    pub y: f64,
    pub shape_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Hotspot {
    pub x: f64,
    pub y: f64,
}

/// Once per shape. The cursor is never in the video.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CursorShape {
    pub shape_id: String,
    /// Base64 of a PNG.
    pub png: String,
    pub hotspot: Hotspot,
    /// The same picture with more pixels to a point, for a sharp display.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub sharp: Option<SharpShape>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharpShape {
    /// Base64 of a PNG.
    pub png: String,
    /// Its pixels to a point.
    pub scale: f64,
}

/// Once a second while a stream runs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub kbps: u32,
    pub max_kbps: u32,
    pub sent: u64,
    pub bytes: u64,
    pub keyframes: u64,
    pub dropped: u64,
    pub lowered: u64,
    pub raised: u64,
    pub rtt_ms: f64,
    pub outstanding: u32,
    pub busy: u64,
    pub captured: u64,
    pub skipped_empty: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorMessage {
    pub message: String,
}

impl ErrorMessage {
    pub fn event(message: impl Into<String>) -> Event {
        Event::Error(ErrorMessage { message: message.into() })
    }
}

/// A line for the person, sent when a condition starts (at most 200 characters, only the helper's own fixed text). The macOS helper
/// does not send it; the Linux helper sends it on a Wayland desktop.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Notice {
    pub text: String,
    /// Said for a moment: about what the person just did, or that a condition said before is over. A line without it stands until then.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub brief: bool,
    /// The line said before that is no longer so.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub over: Option<String>,
}

impl Notice {
    pub fn event(text: impl Into<String>) -> Event {
        Event::Notice(Notice { text: text.into(), brief: false, over: None })
    }

    pub fn brief(text: impl Into<String>) -> Event {
        Event::Notice(Notice { text: text.into(), brief: true, over: None })
    }

    /// `text` for a moment, and the line `what` stands no longer.
    pub fn over(what: impl Into<String>, text: impl Into<String>) -> Event {
        Event::Notice(Notice { text: text.into(), brief: true, over: Some(what.into()) })
    }
}

/// A `start` that waits on someone at the computer (a Wayland desktop's own dialog): sent once, before `started` or the start's
/// error. `text` is the helper's own fixed line (at most 200 UTF-16 units). Only the Linux helper sends it; an engine that doesn't know
/// it ignores it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Waiting {
    pub text: String,
}

impl Waiting {
    pub fn event(text: impl Into<String>) -> Event {
        Event::Waiting(Waiting { text: text.into() })
    }
}

/// A Wayland portal's new restore token, sent after a portal session started (and after `ask`): the engine keeps it in its home and
/// sends it back on the next `start`, `ask` and `permissions`. The helper writes no file. Only the Linux helper sends it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RestoreToken {
    pub token: String,
}

impl RestoreToken {
    pub fn event(token: impl Into<String>) -> Event {
        Event::RestoreToken(RestoreToken { token: token.into() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn as_json(e: &Event) -> Value {
        serde_json::to_value(e).unwrap()
    }

    #[test]
    fn notice_names() {
        assert_eq!(as_json(&Notice::event("hello")), json!({"ev": "notice", "text": "hello"}));
        let back: Event = serde_json::from_value(json!({"ev": "notice", "text": "x"})).unwrap();
        assert_eq!(back, Notice::event("x"));
        assert_eq!(as_json(&Notice::brief("just now")), json!({"ev": "notice", "text": "just now", "brief": true}));
        assert_eq!(as_json(&Notice::over("locked", "back")), json!({"ev": "notice", "text": "back", "brief": true, "over": "locked"}));
    }

    #[test]
    fn waiting_and_restore_token_names() {
        assert_eq!(as_json(&Waiting::event("w")), json!({"ev": "waiting", "text": "w"}));
        assert_eq!(as_json(&RestoreToken::event("t-1")), json!({"ev": "restoreToken", "token": "t-1"}));
        let back: Event = serde_json::from_value(json!({"ev": "restoreToken", "token": "t"})).unwrap();
        assert_eq!(back, RestoreToken::event("t"));
    }

    #[test]
    fn ready_names() {
        assert_eq!(as_json(&Ready::event(42)), json!({"ev": "ready", "version": 1, "pid": 42}));
        assert_eq!(as_json(&Ready::event_responsible(42, false)), json!({"ev": "ready", "version": 1, "pid": 42, "responsible": false}));
        assert_eq!(as_json(&Ready::event_responsible(7, true))["responsible"], true);
        // The macOS helper's shape parses, and so does one without `responsible`.
        let with: Event = serde_json::from_value(json!({"ev": "ready", "version": 1, "pid": 1, "responsible": true})).unwrap();
        assert_eq!(with, Ready::event_responsible(1, true));
        let without: Event = serde_json::from_value(json!({"ev": "ready", "version": 1, "pid": 1})).unwrap();
        assert_eq!(without, Ready::event(1));
        // `video` is additive: absent when None, and the field names are camelCase.
        let v = Ready::event_video(5, ReadyVideo { encoder: "stills".into(), vaapi_h264: true, note: None }, false);
        assert_eq!(as_json(&v), json!({"ev": "ready", "version": 1, "pid": 5, "video": {"encoder": "stills", "vaapiH264": true}}));
        let back: Event = serde_json::from_value(as_json(&v)).unwrap();
        assert_eq!(back, v);
        assert!(as_json(&Ready::event(1)).get("video").is_none());
        // `note` is absent when None and present when set.
        assert!(as_json(&v)["video"].get("note").is_none());
        let n = Ready::event_video(5, ReadyVideo { encoder: "stills".into(), vaapi_h264: false, note: Some("install libopenh264-7 for smooth video".into()) }, true);
        assert_eq!(as_json(&n)["video"]["note"], "install libopenh264-7 for smooth video");
        assert_eq!(as_json(&n)["clipboard"], true);
        assert_eq!(serde_json::from_value::<Event>(as_json(&n)).unwrap(), n);
    }

    #[test]
    fn permissions_names() {
        assert_eq!(as_json(&Permissions::event(true, true)), json!({"ev": "permissions", "screenRecording": true, "accessibility": true}));
        assert_eq!(as_json(&Permissions::event(false, true)), json!({"ev": "permissions", "screenRecording": false, "accessibility": true}));
    }

    #[test]
    fn displays_names() {
        let e = Event::Displays(DisplayList {
            displays: vec![DisplayInfo { id: 1, x: 0.0, y: -10.0, width: 1440.0, height: 900.0, pixel_width: 2880, pixel_height: 1800, scale: 2.0, main: true }],
        });
        assert_eq!(
            as_json(&e),
            json!({"ev": "displays", "displays": [{"id": 1, "x": 0.0, "y": -10.0, "width": 1440.0, "height": 900.0,
                "pixelWidth": 2880, "pixelHeight": 1800, "scale": 2.0, "main": true}]})
        );
    }

    #[test]
    fn encoders_names_and_the_hardware_id() {
        let soft = EncoderInfo { id: "soft".into(), name: "Software".into(), codec: "avc1".into(), hardware: false };
        let hard = EncoderInfo { id: "hw".into(), name: "GPU".into(), codec: "avc1".into(), hardware: true };
        let list = EncoderList::new(vec![soft.clone(), hard]);
        assert_eq!(list.hardware_id, "hw");
        let v = as_json(&Event::Encoders(list));
        assert_eq!(v["ev"], "encoders");
        assert_eq!(v["hardwareId"], "hw");
        assert_eq!(v["encoders"][0], json!({"id": "soft", "name": "Software", "codec": "avc1", "hardware": false}));
        assert_eq!(EncoderList::new(vec![soft]).hardware_id, "");
    }

    #[test]
    fn started_names() {
        let e = Event::Started(Started {
            display: 3, width: 1440, height: 900, scale: 2.0, output_scale: 0.5, fps: 60.0, max_kbps: 6000, window: 2,
            codec: StreamCodec::H264, encoder: "x".into(), hardware: false,
        });
        let v = as_json(&e);
        for k in ["ev", "display", "width", "height", "scale", "outputScale", "fps", "maxKbps", "window", "codec", "encoder", "hardware"] {
            assert!(v.get(k).is_some(), "missing {k}");
        }
        assert_eq!(v["codec"], "h264");
        assert_eq!(v.as_object().unwrap().len(), 12);
    }

    #[test]
    fn stopped_reasons() {
        for (r, s) in [(StopReason::Requested, "requested"), (StopReason::Restarted, "restarted"), (StopReason::Shutdown, "shutdown"), (StopReason::Failed, "failed"), (StopReason::Permission, "permission")] {
            assert_eq!(as_json(&Event::Stopped(Stopped { reason: r })), json!({"ev": "stopped", "reason": s}));
        }
    }

    #[test]
    fn the_ended_frame_follows_the_stop_reason() {
        assert!(!StopReason::Restarted.sends_ended());
        assert!(StopReason::Requested.sends_ended());
        assert!(StopReason::Shutdown.sends_ended());
        assert!(StopReason::Failed.sends_ended());
        // A stop for want of permission: the `stopped` event comes first and no `ended` frame follows.
        assert!(!StopReason::Permission.sends_ended());
        assert_eq!(StopReason::Permission.end_reason(), wire::EndReason::Stopped);
        assert_eq!(StopReason::Failed.end_reason(), wire::EndReason::Failed);
        assert_eq!(StopReason::Requested.end_reason(), wire::EndReason::Stopped);
        assert_eq!(StopReason::Shutdown.end_reason(), wire::EndReason::Stopped);
    }

    #[test]
    fn cursor_names() {
        let c = Event::Cursor(Cursor { x: 1.5, y: 2.0, shape_id: "arrow".into() });
        assert_eq!(as_json(&c), json!({"ev": "cursor", "x": 1.5, "y": 2.0, "shapeId": "arrow"}));
        let s = Event::CursorShape(CursorShape { shape_id: "arrow".into(), png: "AAAA".into(), hotspot: Hotspot { x: 1.0, y: 2.0 }, sharp: None });
        assert_eq!(as_json(&s), json!({"ev": "cursorShape", "shapeId": "arrow", "png": "AAAA", "hotspot": {"x": 1.0, "y": 2.0}}));
    }

    #[test]
    fn stats_names() {
        let s = Stats { kbps: 1, max_kbps: 2, sent: 3, bytes: 4, keyframes: 5, dropped: 6, lowered: 7, raised: 8, rtt_ms: 9.5, outstanding: 10, busy: 11, captured: 12, skipped_empty: 13 };
        assert_eq!(
            as_json(&Event::Stats(s)),
            json!({"ev": "stats", "kbps": 1, "maxKbps": 2, "sent": 3, "bytes": 4, "keyframes": 5, "dropped": 6, "lowered": 7,
                "raised": 8, "rttMs": 9.5, "outstanding": 10, "busy": 11, "captured": 12, "skippedEmpty": 13})
        );
    }

    #[test]
    fn error_and_the_wire_form_round_trip() {
        let e = ErrorMessage::event("unknown op x");
        assert_eq!(as_json(&e), json!({"ev": "error", "message": "unknown op x"}));
        let mut r = wire::WireReader::new();
        let got = r.feed(&e.to_wire().unwrap());
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].kind, wire::TYPE_CONTROL);
        let back: Event = serde_json::from_slice(&got[0].payload).unwrap();
        assert_eq!(back, e);
    }
}
