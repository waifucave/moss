//! Taking over a watched tab (`browser.take`, `browser.giveBack`): the person's taps, drags, scrolling and typing go to
//! the computer's tab on a link stream THIS phone opens (a phone serves no streams, but it may open one): label
//! `browser.input`, priority `control`, meta `{ stream }` (the watch's stream id). Each write is one link frame holding
//! one `TabInputEvent` as a JSON line (`packages/protocol/src/host.ts`), at most `LINE_MAX` bytes with its newline;
//! coordinates are in the stream config's width and height (the tab's CSS pixels).
//!
//! Back-pressure: the events wait in a bounded queue the writer drains. Moves, wheel steps, enters and leaves may be
//! dropped when it is backed up (the newest move replaces the one behind it); clicks and keys never are, down to the
//! hard cap, past which `send_input` refuses in plain words.
//!
//! The computer may write one line back on the same stream (`{"error": "<a sentence>", "code": "input_failed"}`) when the
//! page isn't taking the input. It is read here, bounded: one link frame of at most `LINE_MAX` bytes (a longer one is
//! refused, and nothing more is read from that stream), and handed to the app as a `TabFrame::InputFailed`.

use std::{
    collections::VecDeque,
    sync::{Arc, Mutex as StdMutex, PoisonError},
    time::Duration,
};

use iroh::endpoint::{RecvStream, SendStream};
use serde_json::json;
use tokio::sync::{oneshot, Notify};

use super::Session;
use crate::{
    cbor::{encode, Cbor},
    error::CoreError,
    names::computers_words,
    net,
};

pub const INPUT_LABEL: &str = "browser.input";
/// A line with its newline: the engine reads at most 4 KiB.
pub const LINE_MAX: usize = 4096;
/// Queued events past which droppable ones are dropped (the newest replaces the one behind it), and past which even
/// clicks and keys are refused.
pub const SOFT_MAX: usize = 128;
pub const HARD_MAX: usize = 1024;
/// How long giving back waits for the queued clicks and keys to be written first.
const FLUSH_WAIT: Duration = Duration::from_secs(2);

#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum MouseAction {
    Down,
    Up,
    Move,
    Enter,
    Leave,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum MouseButton {
    Left,
    Middle,
    Right,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum KeyAction {
    Down,
    Up,
    Char,
}

/// The person's input to the tab, as the engine takes it (`TabInputEvent`).
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum TabInput {
    /// A mouse event at (x, y) in the tab's own coordinates; `clicks` 0 to 3 (a double click is 2).
    Mouse { action: MouseAction, x: f64, y: f64, button: Option<MouseButton>, clicks: Option<u8>, modifiers: Vec<String> },
    /// A wheel step at (x, y), in the sign the engine takes (MOSS Code's view's): NEGATIVE `dy` scrolls the page down, as
    /// fingers dragged up the screen do (and `dx` the same way across).
    Wheel { x: f64, y: f64, dx: f64, dy: f64 },
    /// A key: `key` as the web names it (`Enter`, `Backspace`, a character), 1 to 32 characters.
    Key { action: KeyAction, key: String, code: Option<String>, modifiers: Vec<String> },
    /// Text from the system keyboard (its IME's committed text), at most 1024 characters.
    Ime { text: String },
}

fn units(s: &str) -> usize {
    s.encode_utf16().count()
}

fn mods(m: &[String]) -> Result<(), CoreError> {
    if m.len() > 8 || m.iter().any(|x| units(x) > 16) {
        return Err(CoreError::invalid("an input event names at most 8 modifiers of 16 characters"));
    }
    Ok(())
}

fn coord(v: f64) -> Result<(), CoreError> {
    if v.is_finite() && v.abs() <= 1.0e7 {
        Ok(())
    } else {
        Err(CoreError::invalid("an input event's point isn't a place"))
    }
}

impl TabInput {
    /// May this be dropped when the queue is backed up: a move, an enter or leave, a wheel step. Never a click or a key.
    pub fn droppable(&self) -> bool {
        matches!(self, TabInput::Wheel { .. } | TabInput::Mouse { action: MouseAction::Move | MouseAction::Enter | MouseAction::Leave, .. })
    }

    /// The event's JSON line (with its newline), checked against the engine's schema and its 4 KiB.
    pub fn line(&self) -> Result<Vec<u8>, CoreError> {
        let v = match self {
            TabInput::Mouse { action, x, y, button, clicks, modifiers } => {
                coord(*x)?;
                coord(*y)?;
                mods(modifiers)?;
                if clicks.is_some_and(|c| c > 3) {
                    return Err(CoreError::invalid("clicks are 0 to 3"));
                }
                let mut o = json!({
                    "kind": "mouse",
                    "type": match action { MouseAction::Down => "down", MouseAction::Up => "up", MouseAction::Move => "move", MouseAction::Enter => "enter", MouseAction::Leave => "leave" },
                    "x": x, "y": y,
                });
                if let Some(b) = button {
                    o["button"] = json!(match b { MouseButton::Left => "left", MouseButton::Middle => "middle", MouseButton::Right => "right" });
                }
                if let Some(c) = clicks {
                    o["clicks"] = json!(c);
                }
                if !modifiers.is_empty() {
                    o["modifiers"] = json!(modifiers);
                }
                o
            }
            TabInput::Wheel { x, y, dx, dy } => {
                for v in [x, y, dx, dy] {
                    coord(*v)?;
                }
                json!({ "kind": "wheel", "x": x, "y": y, "dx": dx, "dy": dy })
            }
            TabInput::Key { action, key, code, modifiers } => {
                mods(modifiers)?;
                if units(key) == 0 || units(key) > 32 || code.as_deref().is_some_and(|c| units(c) > 32) {
                    return Err(CoreError::invalid("a key is 1 to 32 characters, its code at most 32"));
                }
                let mut o = json!({ "kind": "key", "type": match action { KeyAction::Down => "down", KeyAction::Up => "up", KeyAction::Char => "char" }, "key": key });
                if let Some(c) = code {
                    o["code"] = json!(c);
                }
                if !modifiers.is_empty() {
                    o["modifiers"] = json!(modifiers);
                }
                o
            }
            TabInput::Ime { text } => {
                if text.is_empty() || units(text) > 1024 {
                    return Err(CoreError::invalid("typed text is 1 to 1024 characters at a time"));
                }
                json!({ "kind": "ime", "text": text })
            }
        };
        let mut line = serde_json::to_vec(&v).expect("JSON");
        line.push(b'\n');
        if line.len() > LINE_MAX {
            return Err(CoreError::refused("that input is more than one line of the link carries (4 KiB)"));
        }
        Ok(line)
    }
}

struct QState {
    /// (droppable, line), oldest first.
    q: VecDeque<(bool, Vec<u8>)>,
    closed: bool,
    /// Droppable events dropped for back-pressure (for tests and diagnostics).
    dropped: u64,
}

/// The events waiting to be written, bounded.
pub struct InputQueue {
    s: StdMutex<QState>,
    notify: Notify,
    /// Fires when the writer has written what was queued and finished (or failed).
    done: StdMutex<Option<oneshot::Receiver<()>>>,
}

impl Default for InputQueue {
    fn default() -> Self {
        InputQueue { s: StdMutex::new(QState { q: VecDeque::new(), closed: false, dropped: 0 }), notify: Notify::new(), done: StdMutex::new(None) }
    }
}

impl InputQueue {
    fn state(&self) -> std::sync::MutexGuard<'_, QState> {
        self.s.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Queues an event. Droppable ones are dropped when the queue is backed up (the newest takes the place of a droppable
    /// one behind it); a click or a key makes room by dropping the oldest droppable one, and is refused only at the hard cap.
    pub fn push(&self, e: &TabInput) -> Result<(), CoreError> {
        let line = e.line()?;
        let droppable = e.droppable();
        let mut g = self.state();
        if g.closed {
            return Err(CoreError::offline("the tab isn't being controlled from here any more"));
        }
        if droppable {
            if g.q.len() >= SOFT_MAX {
                if g.q.back().is_some_and(|(d, _)| *d) {
                    g.q.pop_back();
                    g.q.push_back((true, line));
                }
                g.dropped += 1;
                return Ok(());
            }
        } else if g.q.len() >= SOFT_MAX {
            if let Some(at) = g.q.iter().position(|(d, _)| *d) {
                g.q.remove(at);
                g.dropped += 1;
            } else if g.q.len() >= HARD_MAX {
                return Err(CoreError::refused("too much input is waiting to be sent to the computer; try again in a moment"));
            }
        }
        g.q.push_back((droppable, line));
        drop(g);
        self.notify.notify_one();
        Ok(())
    }

    /// The next line to write: None once it is closed and everything queued was taken.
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

    /// No more events are taken; the writer writes what is queued and finishes.
    pub fn close(&self) {
        self.state().closed = true;
        self.notify.notify_one();
    }

    /// Closes it and waits (a moment) for what was queued to be written.
    pub async fn finish(&self) {
        self.close();
        let rx = self.done.lock().unwrap_or_else(PoisonError::into_inner).take();
        if let Some(rx) = rx {
            let _ = tokio::time::timeout(FLUSH_WAIT, rx).await;
        }
    }

    pub fn len(&self) -> usize {
        self.state().q.len()
    }
    pub fn dropped(&self) -> u64 {
        self.state().dropped
    }
}

/// Opens the input stream to the computer for the watch `stream` and starts its writer.
pub(super) async fn open(s: &Arc<Session>, stream: &str) -> Result<(Arc<InputQueue>, RecvStream), CoreError> {
    let (mut send, recv) = s.conn.open_bi().await.map_err(|e| CoreError::offline(format!("no input stream: {e}")))?;
    let _ = send.set_priority(3);
    let head = Cbor::Array(vec![Cbor::text("S"), Cbor::text(INPUT_LABEL), Cbor::text("control"), Cbor::map(vec![("stream", Cbor::text(stream))])]);
    net::write_frame(&mut send, &encode(&head)).await?;
    let q = Arc::new(InputQueue::default());
    let (tx, rx) = oneshot::channel();
    *q.done.lock().unwrap_or_else(PoisonError::into_inner) = Some(rx);
    tokio::spawn(writer(q.clone(), send, tx));
    Ok((q, recv))
}

async fn writer(q: Arc<InputQueue>, mut send: SendStream, done: oneshot::Sender<()>) {
    while let Some(line) = q.next().await {
        if net::write_frame(&mut send, &line).await.is_err() {
            // The stream is gone: nothing more is taken, and a sender hears that.
            q.close();
            break;
        }
    }
    let _ = send.finish();
    let _ = done.send(());
}

/// What the computer says back on the input stream: the page isn't taking the input.
#[derive(Clone, Debug, PartialEq)]
pub struct InputReply {
    /// The computer's sentence, cleaned (`names::computers_words`): show it as the computer's.
    pub computers_message: String,
    /// The computer's code for it (`input_failed`), cleaned; an unknown one is kept and its sentence still shown.
    pub code: String,
}

/// The replies in one link frame: JSON lines, each an object with an `error` sentence. None when the frame is longer than
/// a line may be (refused); anything in it that isn't such a line is ignored.
pub fn parse_replies(frame: &[u8]) -> Option<Vec<InputReply>> {
    if frame.len() > LINE_MAX {
        return None;
    }
    let mut out = vec![];
    for line in frame.split(|b| *b == b'\n') {
        let Ok(v) = serde_json::from_slice::<serde_json::Value>(line) else { continue };
        let Some(error) = v.get("error").and_then(serde_json::Value::as_str).filter(|e| !e.trim().is_empty()) else { continue };
        let code = v.get("code").and_then(serde_json::Value::as_str).unwrap_or("");
        out.push(InputReply { computers_message: computers_words(error, 200), code: computers_words(code, 32) });
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn an_error_line_from_the_computer_is_read_and_a_too_long_reply_is_refused() {
        let line = br#"{"error":"The page isn't taking your input right now.","code":"input_failed"}"#;
        let mut with_newline = line.to_vec();
        with_newline.push(b'\n');
        let want = InputReply { computers_message: "The page isn't taking your input right now.".into(), code: "input_failed".into() };
        assert_eq!(parse_replies(line), Some(vec![want.clone()]));
        assert_eq!(parse_replies(&with_newline), Some(vec![want.clone()]));
        // An unknown code is kept, and its sentence is still shown; a hidden character in it is shown as an escape.
        let odd = parse_replies(br#"{"error":"Try again\u202e","code":"something_new"}"#).unwrap();
        assert_eq!(odd.len(), 1);
        assert_eq!(odd[0].code, "something_new");
        assert!(odd[0].computers_message.starts_with("Try again") && !odd[0].computers_message.contains('\u{202e}'));
        // Not a reply: ignored. Several lines in one frame are each read.
        assert_eq!(parse_replies(b"not json\n{\"other\":1}\n{\"error\":\"\"}\n"), Some(vec![]));
        let two = [line.as_slice(), b"\n", line.as_slice()].concat();
        assert_eq!(parse_replies(&two).map(|v| v.len()), Some(2));
        // Longer than a line may be: refused.
        let long = format!("{{\"error\":\"{}\",\"code\":\"input_failed\"}}", "x".repeat(LINE_MAX));
        assert_eq!(parse_replies(long.as_bytes()), None);
        assert_eq!(parse_replies(&vec![b' '; LINE_MAX + 1]), None);
        // A sentence is cut to 200 characters.
        let cut = parse_replies(format!("{{\"error\":\"{}\"}}", "y".repeat(3000)).as_bytes()).unwrap();
        assert_eq!(cut[0].computers_message.chars().count(), 200);
    }

    fn mv(x: f64) -> TabInput {
        TabInput::Mouse { action: MouseAction::Move, x, y: 1.0, button: None, clicks: None, modifiers: vec![] }
    }
    fn click() -> TabInput {
        TabInput::Mouse { action: MouseAction::Down, x: 5.0, y: 6.0, button: Some(MouseButton::Left), clicks: Some(1), modifiers: vec![] }
    }
    fn key(k: &str) -> TabInput {
        TabInput::Key { action: KeyAction::Down, key: k.into(), code: None, modifiers: vec![] }
    }
    fn drain(q: &InputQueue) -> Vec<Value> {
        let mut g = q.state();
        let all: Vec<Value> = g.q.drain(..).map(|(_, l)| serde_json::from_slice(&l).unwrap()).collect();
        all
    }

    #[test]
    fn each_event_is_one_json_line_in_the_engines_shape() {
        let l = |e: TabInput| String::from_utf8(e.line().unwrap()).unwrap();
        assert_eq!(l(click()), "{\"button\":\"left\",\"clicks\":1,\"kind\":\"mouse\",\"type\":\"down\",\"x\":5.0,\"y\":6.0}\n");
        assert_eq!(l(mv(2.5)), "{\"kind\":\"mouse\",\"type\":\"move\",\"x\":2.5,\"y\":1.0}\n");
        assert_eq!(l(TabInput::Wheel { x: 1.0, y: 2.0, dx: 0.0, dy: -40.0 }), "{\"dx\":0.0,\"dy\":-40.0,\"kind\":\"wheel\",\"x\":1.0,\"y\":2.0}\n");
        assert_eq!(
            l(TabInput::Key { action: KeyAction::Up, key: "Enter".into(), code: Some("Enter".into()), modifiers: vec!["shift".into()] }),
            "{\"code\":\"Enter\",\"key\":\"Enter\",\"kind\":\"key\",\"modifiers\":[\"shift\"],\"type\":\"up\"}\n"
        );
        assert_eq!(l(TabInput::Ime { text: "héllo\n\"x\"".into() }), "{\"kind\":\"ime\",\"text\":\"héllo\\n\\\"x\\\"\"}\n");
    }

    #[test]
    fn what_the_engine_would_refuse_is_refused_here_in_plain_words() {
        assert!(mv(f64::NAN).line().is_err());
        assert!(mv(f64::INFINITY).line().is_err());
        assert!(key("").line().is_err());
        assert!(key(&"k".repeat(33)).line().is_err());
        assert!(TabInput::Ime { text: String::new() }.line().is_err());
        assert!(TabInput::Ime { text: "a".repeat(1025) }.line().is_err());
        assert!(TabInput::Mouse { action: MouseAction::Down, x: 1.0, y: 1.0, button: None, clicks: Some(4), modifiers: vec![] }.line().is_err());
        assert!(TabInput::Mouse { action: MouseAction::Down, x: 1.0, y: 1.0, button: None, clicks: None, modifiers: vec!["m".into(); 9] }.line().is_err());
        // 1024 characters that escape to six bytes each are more than a line of 4 KiB.
        assert!(matches!(TabInput::Ime { text: "\u{1}".repeat(1024) }.line(), Err(CoreError::Refused { .. })));
        // Exactly what fits is taken.
        assert!(TabInput::Ime { text: "a".repeat(1024) }.line().is_ok());
    }

    #[test]
    fn only_moves_and_wheel_steps_may_be_dropped() {
        assert!(mv(1.0).droppable());
        assert!(TabInput::Wheel { x: 0.0, y: 0.0, dx: 0.0, dy: 1.0 }.droppable());
        assert!(TabInput::Mouse { action: MouseAction::Leave, x: 0.0, y: 0.0, button: None, clicks: None, modifiers: vec![] }.droppable());
        assert!(!click().droppable());
        assert!(!key("a").droppable());
        assert!(!TabInput::Ime { text: "a".into() }.droppable());
    }

    #[test]
    fn a_backed_up_queue_drops_moves_and_never_clicks_or_keys() {
        let q = InputQueue::default();
        for i in 0..SOFT_MAX {
            q.push(&mv(i as f64)).unwrap();
        }
        // Full of moves: the next moves are dropped (the newest replaces the one behind it) and the length holds.
        q.push(&mv(1000.0)).unwrap();
        q.push(&mv(1001.0)).unwrap();
        assert_eq!(q.len(), SOFT_MAX);
        assert_eq!(q.dropped(), 2);
        // A click and a key still get in: each makes room by dropping the oldest move.
        q.push(&click()).unwrap();
        q.push(&key("a")).unwrap();
        assert_eq!(q.len(), SOFT_MAX);
        let lines = drain(&q);
        assert_eq!(lines.iter().filter(|v| v["kind"] == "key").count(), 1);
        assert_eq!(lines.iter().filter(|v| v["type"] == "down" && v["kind"] == "mouse").count(), 1);
        // The last move kept is the newest one; the oldest moves went first.
        let moves: Vec<f64> = lines.iter().filter(|v| v["type"] == "move").map(|v| v["x"].as_f64().unwrap()).collect();
        assert_eq!(moves.last(), Some(&1001.0));
        assert_eq!(moves.first(), Some(&2.0));
        // Events leave in the order they came.
        assert_eq!(lines[lines.len() - 2]["kind"], "mouse");
        assert_eq!(lines[lines.len() - 1]["kind"], "key");
    }

    #[test]
    fn clicks_and_keys_are_refused_only_at_the_hard_cap_and_a_closed_queue_takes_nothing() {
        let q = InputQueue::default();
        for _ in 0..HARD_MAX {
            q.push(&click()).unwrap();
        }
        assert!(matches!(q.push(&click()), Err(CoreError::Refused { .. })));
        assert!(q.push(&mv(1.0)).is_ok(), "a move is dropped quietly at the cap");
        assert_eq!(q.len(), HARD_MAX);
        let q = InputQueue::default();
        q.push(&click()).unwrap();
        q.close();
        assert!(matches!(q.push(&click()), Err(CoreError::Offline { .. })));
        assert_eq!(q.len(), 1, "what was queued before the close is still written");
    }

    #[tokio::test]
    async fn the_writer_takes_events_in_order_and_ends_after_a_close() {
        let q = Arc::new(InputQueue::default());
        q.push(&click()).unwrap();
        q.push(&key("a")).unwrap();
        q.close();
        let first = q.next().await.unwrap();
        let second = q.next().await.unwrap();
        assert!(String::from_utf8(first).unwrap().contains("\"mouse\""));
        assert!(String::from_utf8(second).unwrap().contains("\"key\""));
        assert!(q.next().await.is_none());
    }
}
