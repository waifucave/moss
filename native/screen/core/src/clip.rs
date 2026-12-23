//! What a person copies or pastes while he controls this computer from another one: text or a picture (PNG), base64 on the wire. The clipboards
//! themselves are the systems' own; here is what crosses between them. Nothing of the content is ever logged.

use crate::events::{ClipboardContent, Event};
use crate::pictures::base64_encode;
use serde_json::{Map, Value};

/// The most that goes over, either way (the protocol's).
pub const CLIP_MAX: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Clip {
    Text(String),
    Png(Vec<u8>),
}

/// Why nothing of the clipboard goes over: the engine has the words for the person.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NoClip {
    /// Files aren't copied between the two screens.
    Files,
    /// More than `CLIP_MAX`.
    Large,
    /// Nothing there that goes, or the program that copied it didn't answer.
    Empty,
}

impl NoClip {
    fn word(self) -> &'static str {
        match self {
            NoClip::Files => "files",
            NoClip::Large => "large",
            NoClip::Empty => "empty",
        }
    }
}

impl Clip {
    /// `text` or `png` with its bytes; `None` for another kind, text that isn't UTF-8, a PNG that isn't one, or more than the most.
    pub fn of(kind: &str, bytes: Vec<u8>) -> Option<Clip> {
        if bytes.len() > CLIP_MAX {
            return None;
        }
        match kind {
            "text" => String::from_utf8(bytes).ok().map(Clip::Text),
            "png" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => Some(Clip::Png(bytes)),
            _ => None,
        }
    }

    pub fn kind(&self) -> &'static str {
        match self {
            Clip::Text(_) => "text",
            Clip::Png(_) => "png",
        }
    }

    pub fn bytes(&self) -> &[u8] {
        match self {
            Clip::Text(t) => t.as_bytes(),
            Clip::Png(d) => d,
        }
    }

    pub(crate) fn parse(m: &Map<String, Value>) -> Result<Clip, String> {
        let field = |k: &str| m.get(k).and_then(Value::as_str);
        field("type").zip(field("data").and_then(base64_decode)).and_then(|(kind, bytes)| Clip::of(kind, bytes)).ok_or_else(|| "nothing to put on the clipboard".to_string())
    }
}

/// The answer to `clipboardRead`.
pub fn event(read: Result<Clip, NoClip>) -> Event {
    let read = read.and_then(|c| if c.bytes().len() > CLIP_MAX { Err(NoClip::Large) } else if c.bytes().is_empty() { Err(NoClip::Empty) } else { Ok(c) });
    Event::Clipboard(match read {
        Ok(c) => ClipboardContent { kind: Some(c.kind().to_string()), data: Some(base64_encode(c.bytes())), none: None },
        Err(why) => ClipboardContent { kind: None, data: None, none: Some(why.word().to_string()) },
    })
}

/// Standard base64 (RFC 4648) with its padding; `None` for anything else.
pub fn base64_decode(text: &str) -> Option<Vec<u8>> {
    let b = text.as_bytes();
    if !b.len().is_multiple_of(4) {
        return None;
    }
    let pad = b.iter().rev().take(2).take_while(|c| **c == b'=').count();
    let mut out = Vec::with_capacity(b.len() / 4 * 3);
    let (mut acc, mut n) = (0u32, 0u32);
    for c in &b[..b.len() - pad] {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        acc = (acc << 6) | u32::from(v);
        n += 6;
        if n >= 8 {
            n -= 8;
            out.push((acc >> n) as u8);
            acc &= (1 << n) - 1;
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control::{parse_op, Op};
    use serde_json::json;

    fn json_of(e: &Event) -> Value {
        serde_json::to_value(e).unwrap()
    }

    #[test]
    fn base64_comes_back_as_it_went() {
        for n in 0..70usize {
            let data: Vec<u8> = (0..n).map(|i| (i * 37 + 250) as u8).collect();
            assert_eq!(base64_decode(&base64_encode(&data)), Some(data));
        }
        for bad in ["A", "AAA", "AA=A", "A A=", "====", "AA\n="] {
            assert_eq!(base64_decode(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn a_paste_is_read_from_its_op() {
        let op = |v: Value| parse_op(v.to_string().as_bytes());
        assert_eq!(op(json!({"op": "clipboard", "type": "text", "data": base64_encode("žlutý".as_bytes())})), Ok(Op::Clipboard(Clip::Text("žlutý".into()))));
        assert_eq!(op(json!({"op": "clipboardRead"})), Ok(Op::ClipboardRead));
        for bad in [json!({"op": "clipboard"}), json!({"op": "clipboard", "type": "file", "data": "AAAA"}), json!({"op": "clipboard", "type": "png", "data": "AAAA"}), json!({"op": "clipboard", "type": "text", "data": "/w=="})] {
            assert_eq!(op(bad), Err("nothing to put on the clipboard".to_string()));
        }
    }

    #[test]
    fn a_copy_is_said_with_its_kind_or_why_not() {
        assert_eq!(json_of(&event(Ok(Clip::Text("hi".into())))), json!({"ev": "clipboard", "type": "text", "data": "aGk="}));
        assert_eq!(json_of(&event(Err(NoClip::Files))), json!({"ev": "clipboard", "none": "files"}));
        assert_eq!(json_of(&event(Ok(Clip::Text("a".repeat(CLIP_MAX + 1))))), json!({"ev": "clipboard", "none": "large"}));
        assert_eq!(json_of(&event(Ok(Clip::Text(String::new())))), json!({"ev": "clipboard", "none": "empty"}));
        assert_eq!(json_of(&Event::ClipboardChanged), json!({"ev": "clipboardChanged"}));
    }
}
