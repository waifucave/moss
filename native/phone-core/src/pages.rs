//! Connectors' pages (MCP Apps) on a phone: which message or tool result has one, the page itself, and what it says. The engine judges everything a page
//! asks; the app shows it closed off from everything else and keeps nothing of it.
use serde_json::{json, Value};

use crate::engine::Caller;
use crate::error::CoreError;

/// Named in `protocol.hello`'s features: this app draws connectors' pages (`packages/core/src/ipc/moss.ts`).
pub(crate) const PAGES_FEATURE: &str = "mcp-pages";

/// The engine's own bounds (`packages/protocol/src/app.ts`).
const MESSAGE_MAX: usize = 1_000_000;
const HEIGHT_MAX: u64 = 1_200;

/// The page a bot sent with its message: the call it was drawn for, and the connector it is from.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct SentPage {
    pub call: String,
    pub from: String,
}

/// A page's document, and the policy it is to be served with (its server's declared hosts, built by the engine).
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct OpenPage {
    pub html: String,
    pub csp: String,
    pub max_height: u32,
    /// Absent means the page may declare its modes when it starts.
    pub modes: Option<Vec<String>>,
    /// Whose page it is: its connector's name; empty from an older engine.
    pub from: String,
}

/// What goes back into the page, in order, each as JSON; its height, and an address to open for the person.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct PageReply {
    pub messages: Vec<String>,
    pub height: Option<u32>,
    pub open_link: Option<String>,
}

fn short(v: &Value, key: &str, max: usize) -> Option<String> {
    v.get(key)?.as_str().filter(|s| !s.is_empty() && s.encode_utf16().count() <= max).map(str::to_string)
}

pub(crate) fn sent_page(event: &Value) -> Option<SentPage> {
    let page = event.get("page")?;
    let from = crate::visible::sealed_escape(&short(page, "from", 255)?, true);
    Some(SentPage { call: short(page, "callId", 128)?, from })
}

/// A tool's result says which page the engine holds for it.
pub(crate) fn names_page(event: &Value) -> bool {
    event.get("app").and_then(|a| a.get("resourceUri")).and_then(Value::as_str).is_some_and(|u| u.starts_with("ui://"))
}

pub async fn open(c: &impl Caller, session: &str, call: &str) -> Result<OpenPage, CoreError> {
    let r = c.call_json("mcpApp.open", json!({ "session": session, "callId": call })).await?;
    let (Some(html), Some(csp)) = (short(&r, "html", MESSAGE_MAX), short(&r, "csp", 8_000)) else {
        return Err(CoreError::refused("that page can't be shown"));
    };
    // One line, as a header has it.
    if csp.chars().any(char::is_control) {
        return Err(CoreError::refused("that page can't be shown"));
    }
    let max = r.get("maxHeight").and_then(Value::as_u64).unwrap_or(HEIGHT_MAX).clamp(1, HEIGHT_MAX);
    let from = short(&r, "from", 255).map(|f| crate::visible::sealed_escape(&f, true)).unwrap_or_default();
    let modes = r.get("modes").map(|v| {
        v.as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect()
    });
    Ok(OpenPage { html, csp, max_height: max as u32, modes, from })
}

pub async fn message(c: &impl Caller, session: &str, call: &str, message: &str, pressed: bool) -> Result<PageReply, CoreError> {
    let said: Value = Some(message).filter(|m| m.len() <= MESSAGE_MAX).and_then(|m| serde_json::from_str(m).ok()).filter(Value::is_object).ok_or_else(|| CoreError::refused("that isn't a page's message"))?;
    let mut p = json!({ "session": session, "callId": call, "message": said });
    if pressed {
        p["pressed"] = json!(true);
    }
    Ok(reply(&c.call_json("mcpApp.request", p).await?, pressed))
}

fn reply(r: &Value, pressed: bool) -> PageReply {
    let messages = r.get("messages").and_then(Value::as_array).map(|m| m.iter().filter(|x| x.is_object()).take(8).map(Value::to_string).collect()).unwrap_or_default();
    let height = r.get("size").and_then(|s| s.get("height")).and_then(Value::as_u64).map(|h| h.min(HEIGHT_MAX) as u32);
    // An address opens only after the person's press, and only one a browser opens.
    let open_link = short(r, "openLink", 2_048).filter(|u| pressed && (u.starts_with("https://") || u.starts_with("http://")));
    PageReply { messages, height, open_link }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_message_says_whose_page_it_carries() {
        let v = json!({ "type": "assistant_message", "text": "The chart", "page": { "callId": "call-1", "from": "acme-charts" } });
        assert_eq!(sent_page(&v), Some(SentPage { call: "call-1".into(), from: "acme-charts".into() }));
        for page in [json!(null), json!({}), json!({ "callId": "", "from": "a" }), json!({ "callId": 3, "from": "a" })] {
            assert_eq!(sent_page(&json!({ "page": page })), None);
        }
    }

    #[test]
    fn a_result_names_a_page_by_its_address() {
        assert!(names_page(&json!({ "app": { "resourceUri": "ui://acme/chart" } })));
        assert!(!names_page(&json!({ "app": { "resourceUri": "https://acme.example/" } })));
        assert!(!names_page(&json!({})));
    }

    #[test]
    fn a_reply_opens_an_address_only_after_a_press() {
        let r = json!({ "messages": [{ "jsonrpc": "2.0", "id": 1, "result": {} }, 4], "size": { "width": 300, "height": 5000 }, "openLink": "https://example.com/" });
        let pressed = reply(&r, true);
        assert_eq!((pressed.messages.len(), pressed.height, pressed.open_link.as_deref()), (1, Some(1_200), Some("https://example.com/")));
        assert_eq!(reply(&r, false).open_link, None);
        assert_eq!(reply(&json!({ "openLink": "file:///etc/hosts" }), true).open_link, None);
    }
}
