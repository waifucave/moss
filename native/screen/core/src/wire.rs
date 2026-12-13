//! The local wire between the engine and the helper (native/screen/README.md): a big-endian u32 length, then that many
//! bytes, the first of which is the type. Video messages carry one frame of the browser stream's format.

use serde::{Deserialize, Serialize};

pub const TYPE_CONTROL: u8 = 0;
pub const TYPE_VIDEO: u8 = 1;
/// A video frame is at most 16 MiB plus its 16-byte header; the type byte makes it one more.
pub const MAX_PAYLOAD: usize = 16 * 1024 * 1024 + 16;

/// One wire message: the length, the type byte and the payload. None when the length does not fit a u32 (such a message
/// cannot be sent; a reader would refuse it long before).
pub fn encode(kind: u8, payload: &[u8]) -> Option<Vec<u8>> {
    let n = u32::try_from(payload.len().checked_add(1)?).ok()?;
    let mut out = Vec::with_capacity(5 + payload.len());
    out.extend_from_slice(&n.to_be_bytes());
    out.push(kind);
    out.extend_from_slice(payload);
    Some(out)
}

/// A control message (an event, usually) as JSON. None when it cannot be serialised or is too long.
pub fn control<T: Serialize>(message: &T) -> Option<Vec<u8>> {
    encode(TYPE_CONTROL, &serde_json::to_vec(message).ok()?)
}

/// One whole stream frame as a video message. None when it is too long.
pub fn video(stream_frame: &[u8]) -> Option<Vec<u8>> {
    encode(TYPE_VIDEO, stream_frame)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WireMessage {
    pub kind: u8,
    pub payload: Vec<u8>,
}

/// Cuts a byte stream into messages; bytes may arrive in any pieces.
#[derive(Debug, Default)]
pub struct WireReader {
    buf: Vec<u8>,
    failed: bool,
}

impl WireReader {
    pub fn new() -> Self {
        Self::default()
    }

    /// Set when a length is zero or above the limit; the stream is broken and nothing more is read.
    pub fn failed(&self) -> bool {
        self.failed
    }

    pub fn feed(&mut self, bytes: &[u8]) -> Vec<WireMessage> {
        if self.failed {
            return Vec::new();
        }
        self.buf.extend_from_slice(bytes);
        let mut out = Vec::new();
        let mut pos = 0;
        while self.buf.len() - pos >= 4 {
            let n = u32::from_be_bytes([self.buf[pos], self.buf[pos + 1], self.buf[pos + 2], self.buf[pos + 3]]) as usize;
            if n == 0 || n > MAX_PAYLOAD + 1 {
                self.failed = true;
                break;
            }
            if self.buf.len() - pos - 4 < n {
                break;
            }
            let kind = self.buf[pos + 4];
            out.push(WireMessage { kind, payload: self.buf[pos + 5..pos + 4 + n].to_vec() });
            pos += 4 + n;
        }
        if self.failed {
            self.buf.clear();
        } else {
            self.buf.drain(..pos);
        }
        out
    }
}

pub const HEADER_BYTES: usize = 16;
pub const VERSION: u8 = 1;
pub const KIND_CONFIG: u8 = 1;
pub const KIND_FRAME: u8 = 2;
pub const KIND_ENDED: u8 = 3;
pub const KIND_ACK: u8 = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StreamCodec {
    H264,
    Jpeg,
}

/// The config frame's JSON: `{"codec","width","height","codecString"}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigJson {
    pub codec: StreamCodec,
    pub width: u32,
    pub height: u32,
    pub codec_string: String,
}

impl ConfigJson {
    pub fn parse(payload: &[u8]) -> Option<Self> {
        serde_json::from_slice(payload).ok()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EndReason {
    Stopped,
    Closed,
    Failed,
}

/// The ended frame's JSON: `{"reason"}`, with an optional `message`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EndedJson {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub reason: EndReason,
}

impl EndedJson {
    pub fn parse(payload: &[u8]) -> Option<Self> {
        serde_json::from_slice(payload).ok()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedFrame {
    pub kind: u8,
    pub key: bool,
    pub timestamp_us: i64,
    pub payload: Vec<u8>,
}

/// The browser stream's frame (packages/core/src/browser/stream.ts): a 16-byte header, then the payload. Version, kind
/// (1 config, 2 frame, 3 ended, 4 ack), flags (bit 0 = keyframe), a reserved byte, the timestamp in microseconds
/// (signed 64-bit), the payload length (u32), all big-endian.
pub struct StreamFrame;

impl StreamFrame {
    /// None when the payload's length does not fit the header's u32.
    pub fn encode(kind: u8, key: bool, timestamp_us: i64, payload: &[u8]) -> Option<Vec<u8>> {
        let mut out = Vec::with_capacity(HEADER_BYTES + payload.len());
        out.extend_from_slice(&[VERSION, kind, u8::from(key), 0]);
        out.extend_from_slice(&timestamp_us.to_be_bytes());
        out.extend_from_slice(&u32::try_from(payload.len()).ok()?.to_be_bytes());
        out.extend_from_slice(payload);
        Some(out)
    }

    pub fn config(codec: StreamCodec, width: u32, height: u32, codec_string: &str) -> Vec<u8> {
        let json = ConfigJson { codec, width, height, codec_string: codec_string.to_string() };
        Self::small(KIND_CONFIG, &json)
    }

    /// A frame whose payload is a small JSON object, which always fits.
    fn small<T: Serialize>(kind: u8, json: &T) -> Vec<u8> {
        let payload = serde_json::to_vec(json).unwrap_or_default();
        Self::encode(kind, false, 0, &payload).unwrap_or_default()
    }

    pub fn h264_config(width: u32, height: u32, codec_string: &str) -> Vec<u8> {
        Self::config(StreamCodec::H264, width, height, codec_string)
    }

    /// A stills stream: the codec string is `jpeg` too.
    pub fn jpeg_config(width: u32, height: u32) -> Vec<u8> {
        Self::config(StreamCodec::Jpeg, width, height, "jpeg")
    }

    /// None when the payload is too long for the header.
    pub fn frame(timestamp_us: i64, key: bool, payload: &[u8]) -> Option<Vec<u8>> {
        Self::encode(KIND_FRAME, key, timestamp_us, payload)
    }

    pub fn ended(reason: EndReason, message: Option<&str>) -> Vec<u8> {
        let json = EndedJson { message: message.map(str::to_string), reason };
        Self::small(KIND_ENDED, &json)
    }

    /// One whole frame; None when the version, the flags or the length are not right.
    pub fn parse(b: &[u8]) -> Option<ParsedFrame> {
        if b.len() < HEADER_BYTES || b[0] != VERSION || b[3] != 0 {
            return None;
        }
        let timestamp_us = i64::from_be_bytes(b[4..12].try_into().ok()?);
        let n = u32::from_be_bytes(b[12..16].try_into().ok()?) as usize;
        if b.len() != HEADER_BYTES + n {
            return None;
        }
        Some(ParsedFrame { kind: b[1], key: b[2] & 1 == 1, timestamp_us, payload: b[HEADER_BYTES..].to_vec() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn encode_layout() {
        assert_eq!(encode(1, &[9, 8, 7]).unwrap(), vec![0, 0, 0, 4, 1, 9, 8, 7]);
    }

    #[test]
    fn reader_cuts_messages_from_any_pieces() {
        let a = control(&json!({"op": "keyframe"})).unwrap();
        let b = video(&[1, 2, 3, 4, 5]).unwrap();
        let all = [a.clone(), b, a].concat();
        for step in [1, 2, 3, 7, all.len()] {
            let mut r = WireReader::new();
            let mut got = Vec::new();
            for piece in all.chunks(step) {
                got.extend(r.feed(piece));
            }
            assert_eq!(got.iter().map(|m| m.kind).collect::<Vec<_>>(), vec![0, 1, 0], "step {step}");
            assert_eq!(got[1].payload, vec![1, 2, 3, 4, 5]);
            let v: Value = serde_json::from_slice(&got[0].payload).unwrap();
            assert_eq!(v["op"], "keyframe");
            assert!(!r.failed());
        }
    }

    #[test]
    fn zero_and_oversize_lengths_break_the_stream() {
        let mut z = WireReader::new();
        assert!(z.feed(&[0, 0, 0, 0, 1]).is_empty());
        assert!(z.failed());
        let mut big = WireReader::new();
        let n = (MAX_PAYLOAD + 2) as u32;
        let mut head = n.to_be_bytes().to_vec();
        head.push(1);
        assert!(big.feed(&head).is_empty());
        assert!(big.failed());
        assert!(big.feed(&control(&json!({"op": "stop"})).unwrap()).is_empty());
    }

    #[test]
    fn the_largest_allowed_length_is_not_a_break() {
        let mut r = WireReader::new();
        let n = (MAX_PAYLOAD + 1) as u32;
        assert!(r.feed(&n.to_be_bytes()).is_empty());
        assert!(!r.failed());
    }

    #[test]
    fn stream_frame_header_layout() {
        let b = StreamFrame::frame(0x0102_0304_0506_0708, true, &[0xaa, 0xbb]).unwrap();
        assert_eq!(b[0..16], [1, 2, 1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 0, 0, 0, 2]);
        assert_eq!(b[16..], [0xaa, 0xbb]);
        let p = StreamFrame::parse(&b).unwrap();
        assert_eq!(p.kind, 2);
        assert!(p.key);
        assert_eq!(p.timestamp_us, 0x0102_0304_0506_0708);
        assert_eq!(p.payload, vec![0xaa, 0xbb]);
    }

    #[test]
    fn delta_frame_and_negative_timestamp() {
        let b = StreamFrame::frame(-5, false, &[1]).unwrap();
        assert_eq!(b[2], 0);
        assert_eq!(StreamFrame::parse(&b).unwrap().timestamp_us, -5);
    }

    #[test]
    fn config_payload() {
        let b = StreamFrame::h264_config(1024, 768, "avc1.42E028");
        let p = StreamFrame::parse(&b).unwrap();
        assert_eq!(p.kind, 1);
        assert_eq!(
            String::from_utf8(p.payload.clone()).unwrap(),
            "{\"codec\":\"h264\",\"width\":1024,\"height\":768,\"codecString\":\"avc1.42E028\"}"
        );
        let v: Value = serde_json::from_slice(&p.payload).unwrap();
        assert_eq!(v["width"], 1024);
        let c = ConfigJson::parse(&p.payload).unwrap();
        assert_eq!(c.codec, StreamCodec::H264);
        assert_eq!(c.codec_string, "avc1.42E028");
    }

    #[test]
    fn ended_payload() {
        let p = StreamFrame::parse(&StreamFrame::ended(EndReason::Stopped, None)).unwrap();
        assert_eq!(p.kind, 3);
        assert_eq!(String::from_utf8(p.payload.clone()).unwrap(), "{\"reason\":\"stopped\"}");
        assert_eq!(EndedJson::parse(&p.payload).unwrap().reason, EndReason::Stopped);
        let m = StreamFrame::parse(&StreamFrame::ended(EndReason::Failed, Some("gone"))).unwrap();
        let v: Value = serde_json::from_slice(&m.payload).unwrap();
        assert_eq!(v, json!({"reason": "failed", "message": "gone"}));
        for (r, s) in [(EndReason::Closed, "closed"), (EndReason::Stopped, "stopped"), (EndReason::Failed, "failed")] {
            assert_eq!(serde_json::to_string(&r).unwrap(), format!("\"{s}\""));
        }
    }

    #[test]
    fn parse_refuses_bad_frames() {
        let mut b = StreamFrame::frame(1, false, &[1, 2, 3]).unwrap();
        assert!(StreamFrame::parse(&b[..b.len() - 1]).is_none());
        let mut longer = b.clone();
        longer.push(0);
        assert!(StreamFrame::parse(&longer).is_none());
        let mut reserved = b.clone();
        reserved[3] = 1;
        assert!(StreamFrame::parse(&reserved).is_none());
        b[0] = 2;
        assert!(StreamFrame::parse(&b).is_none());
        assert!(StreamFrame::parse(&[1, 2]).is_none());
    }

    #[test]
    fn ack_frame_from_a_receiver_has_no_payload() {
        let a = StreamFrame::encode(KIND_ACK, false, 777, &[]).unwrap();
        assert_eq!(a.len(), 16);
        assert_eq!(StreamFrame::parse(&a).unwrap().timestamp_us, 777);
    }

    #[test]
    fn stills_config_is_jpeg_and_video_config_is_h264() {
        let cfg = StreamFrame::parse(&StreamFrame::jpeg_config(1440, 900)).unwrap();
        assert_eq!(cfg.kind, KIND_CONFIG);
        let v: Value = serde_json::from_slice(&cfg.payload).unwrap();
        assert_eq!(v["codec"], "jpeg");
        assert_eq!(v["codecString"], "jpeg");
        let video = StreamFrame::parse(&StreamFrame::h264_config(4, 4, "avc1.640033")).unwrap();
        let v: Value = serde_json::from_slice(&video.payload).unwrap();
        assert_eq!(v["codec"], "h264");
    }
}
