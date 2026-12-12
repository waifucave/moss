//! The phone's own browser (Path A): the engine opens a link stream labelled `browser.phone` (control priority) to the
//! phone and drives the phone's tabs over it with JSON requests `{id, method, params}`; the phone answers `{id, ok, value |
//! error}` and tells the tab events, each as one JSON object per link frame, on the same stream. A phone serves no other
//! stream, and this one only from the computer it is paired with (every stream on the link is the paired computer's).
//!
//! This is the transport only: the core bounds and passes the JSON objects through (`Connection::next_phone_item`,
//! `send_phone_message`) and the app serves them with its WKWebView tabs. What a request or an event means is the app's
//! (and lane B3e's wire) business, not parsed here.

use std::sync::{Arc, Mutex as StdMutex, PoisonError};

use iroh::endpoint::{RecvStream, SendStream, VarInt};
use serde_json::Value;
use tokio::sync::{mpsc, watch};

use super::{Inner, Session};
use crate::{error::CoreError, net};

/// What the app hears about the computer's browser stream, in order.
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum PhoneBrowserItem {
    /// One request from the computer (a JSON object `{id, method, params}`).
    Request { json: String },
    /// The computer's stream ended, or a newer one replaced it: the tabs its bot opened are no longer the computer's (the
    /// engine forgets them too), so the app closes them, except one the person is holding.
    StreamEnded,
}

pub const PHONE_LABEL: &str = "browser.phone";
/// The most one request from the computer may be.
pub const REQUEST_MAX: usize = 1024 * 1024;
/// Requests read and not yet taken by the app: the reader stops reading past this, and the stream's own flow control
/// stops the computer.
const QUEUE: usize = 32;
const RESET_ABORTED: u32 = 1;
/// What the phone says first on the stream.
const READY: &[u8] = br#"{"ev":"ready","v":1}"#;

pub(super) struct PhoneBridge {
    /// Requests, each with the number of the stream it came on.
    tx: mpsc::Sender<(u64, String)>,
    rx: tokio::sync::Mutex<mpsc::Receiver<(u64, String)>>,
    /// The writer of the stream now open (one at a time: a newer stream replaces it).
    out: StdMutex<Option<mpsc::UnboundedSender<Vec<u8>>>>,
    /// The number of the newest stream: a request from an older one is never served (the engine's ids start again at 1
    /// on each stream, so a stale request could be taken for an answer to a new ask).
    generation: watch::Sender<u64>,
    /// How many streams have ended (or been replaced), and how many of those the app was told of.
    endings: watch::Sender<u64>,
    told: StdMutex<u64>,
    closed: watch::Sender<bool>,
}

impl Default for PhoneBridge {
    fn default() -> Self {
        let (tx, rx) = mpsc::channel(QUEUE);
        PhoneBridge { tx, rx: tokio::sync::Mutex::new(rx), out: StdMutex::new(None), generation: watch::channel(0).0, endings: watch::channel(0).0, told: StdMutex::new(0), closed: watch::channel(false).0 }
    }
}

/// A line the computer sent: one JSON object, nothing else.
pub fn request_text(frame: &[u8]) -> Option<String> {
    let v: Value = serde_json::from_slice(frame).ok()?;
    v.is_object().then(|| String::from_utf8_lossy(frame).into_owned())
}

/// A message to the computer: one JSON object, at most one link frame.
pub fn message_bytes(text: &str) -> Result<Vec<u8>, CoreError> {
    let v: Value = serde_json::from_str(text).map_err(|_| CoreError::invalid("a browser message isn't JSON"))?;
    if !v.is_object() {
        return Err(CoreError::invalid("a browser message is a JSON object"));
    }
    if text.len() > net::MAX_FRAME {
        return Err(CoreError::refused("that is more than the link carries in one message (16 MiB)"));
    }
    Ok(text.as_bytes().to_vec())
}

/// The answer to a request the app has no room for: a plain error, so the bot doesn't wait out its ask.
pub fn busy_answer(request: &str) -> Option<Vec<u8>> {
    let id = serde_json::from_str::<Value>(request).ok()?.get("id")?.as_u64()?;
    Some(serde_json::to_vec(&serde_json::json!({ "id": id, "ok": false, "error": { "code": "app_failed", "message": "The phone's browser is busy; try again in a moment." } })).expect("JSON"))
}

impl PhoneBridge {
    pub(super) fn close(&self) {
        let _ = self.closed.send(true);
    }

    fn out(&self) -> std::sync::MutexGuard<'_, Option<mpsc::UnboundedSender<Vec<u8>>>> {
        self.out.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A new stream starts: it takes the writer's place and the number, and every request still queued from an older stream
    /// is dropped when it comes up. Returns its number.
    fn begin(&self, out: mpsc::UnboundedSender<Vec<u8>>) -> u64 {
        // A stream already open is replaced by this one: that is its end.
        if self.out().is_some() {
            self.endings.send_modify(|e| *e += 1);
        }
        let mut n = 0;
        self.generation.send_modify(|g| {
            *g += 1;
            n = *g;
        });
        *self.out() = Some(out);
        n
    }

    /// The stream numbered `mine` ends: it lets go of the writer, unless a newer stream already took it.
    fn end(&self, mine: u64) {
        if *self.generation.borrow() == mine {
            *self.out() = None;
            self.endings.send_modify(|e| *e += 1);
        }
    }

    /// Queues a request of stream `mine`. False when the app has no room (the request is answered busy) or the bridge is
    /// closed (nothing more is read).
    fn offer(&self, mine: u64, text: String) -> bool {
        match self.tx.try_send((mine, text.clone())) {
            Ok(()) => true,
            Err(mpsc::error::TrySendError::Full(_)) => {
                if let (Some(a), Some(o)) = (busy_answer(&text), self.out().as_ref()) {
                    let _ = o.send(a);
                }
                true
            }
            Err(mpsc::error::TrySendError::Closed(_)) => false,
        }
    }

    /// The next thing the computer's browser stream brings, waiting for it; None once the connection is closed. A stream's
    /// end is told before anything from a newer stream, and a request from an older stream is never served.
    pub(super) async fn next(&self) -> Option<PhoneBrowserItem> {
        let mut closed = self.closed.subscribe();
        let mut endings = self.endings.subscribe();
        if *closed.borrow() {
            return None;
        }
        let mut rx = self.rx.lock().await;
        loop {
            {
                let total = *endings.borrow_and_update();
                let mut told = self.told.lock().unwrap_or_else(PoisonError::into_inner);
                if *told < total {
                    *told += 1;
                    return Some(PhoneBrowserItem::StreamEnded);
                }
            }
            // Biased: an ending that is ready together with a request is handled first, so a late end of the old stream is never
            // told after (and so never closes what) the new stream's first request opened.
            tokio::select! {
                biased;
                _ = endings.changed() => {}
                _ = closed.changed() => return None,
                r = rx.recv() => {
                    let (from, json) = r?;
                    if from == *self.generation.borrow() {
                        return Some(PhoneBrowserItem::Request { json });
                    }
                }
            }
        }
    }

    pub(super) fn send(&self, text: &str) -> Result<(), CoreError> {
        let bytes = message_bytes(text)?;
        match self.out().as_ref() {
            Some(o) => o.send(bytes).map_err(|_| CoreError::offline("the computer's browser stream has ended")),
            None => Err(CoreError::offline("the computer hasn't opened its browser stream")),
        }
    }
}

impl Inner {
    /// The computer's `browser.phone` stream: read for requests, written with the app's answers. Runs to the stream's end,
    /// or until a newer stream replaces it (its writer is stopped, its stream let go, and what it had queued is never served).
    pub(super) async fn take_phone_stream(self: Arc<Self>, s: Arc<Session>, mut send: SendStream, mut recv: RecvStream) {
        let bridge = self.phone.clone();
        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        // MOSS is open on this phone, so the browser is awake: the computer waits for this first, a few seconds at most.
        let _ = out_tx.send(READY.to_vec());
        let mine = bridge.begin(out_tx);
        // Subscribed after this stream's own number was set, so only a NEWER stream moves it.
        let mut replaced = bridge.generation.subscribe();
        let already = *replaced.borrow() != mine;
        let writer = tokio::spawn(async move {
            while let Some(f) = out_rx.recv().await {
                if net::write_frame(&mut send, &f).await.is_err() {
                    break;
                }
            }
            let _ = send.finish();
        });
        loop {
            if already {
                let _ = recv.stop(VarInt::from_u32(RESET_ABORTED));
                break;
            }
            let read = tokio::select! {
                r = net::read_frame(&mut recv, REQUEST_MAX) => r,
                // A newer stream replaced this one.
                _ = replaced.changed() => {
                    let _ = recv.stop(VarInt::from_u32(RESET_ABORTED));
                    break;
                }
            };
            let frame = match read {
                Ok(Some(f)) => f,
                // Ended, lost, or a frame longer than a request may be: this stream ends, the link stays.
                _ => break,
            };
            s.heard();
            match request_text(&frame) {
                Some(t) => {
                    if !bridge.offer(mine, t) {
                        break;
                    }
                }
                None => {
                    let _ = recv.stop(VarInt::from_u32(RESET_ABORTED));
                    break;
                }
            }
        }
        bridge.end(mine);
        writer.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(json: &str) -> PhoneBrowserItem {
        PhoneBrowserItem::Request { json: json.into() }
    }

    #[test]
    fn a_request_is_one_json_object_and_so_is_a_message() {
        assert!(request_text(br#"{"id":1,"method":"tab.list","params":{}}"#).is_some());
        assert!(request_text(b"[1]").is_none());
        assert!(request_text(b"not json").is_none());
        assert!(request_text(b"").is_none());
        assert!(message_bytes(r#"{"id":1,"ok":true,"value":null}"#).is_ok());
        assert!(matches!(message_bytes("[]"), Err(CoreError::Invalid { .. })));
        assert!(matches!(message_bytes("nope"), Err(CoreError::Invalid { .. })));
    }

    #[tokio::test]
    async fn requests_come_out_in_order_and_a_close_ends_the_wait() {
        let b = Arc::new(PhoneBridge::default());
        let (out, _rx) = mpsc::unbounded_channel();
        let n = b.begin(out);
        assert!(b.offer(n, "{\"id\":1}".into()));
        assert!(b.offer(n, "{\"id\":2}".into()));
        assert_eq!(b.next().await, Some(req("{\"id\":1}")));
        assert_eq!(b.next().await, Some(req("{\"id\":2}")));
        let waiting = { let b = b.clone(); tokio::spawn(async move { b.next().await }) };
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        b.close();
        assert_eq!(waiting.await.unwrap(), None);
        assert_eq!(b.next().await, None);
    }

    #[tokio::test]
    async fn an_ending_ready_with_a_new_request_is_handled_first() {
        let b = Arc::new(PhoneBridge::default());
        let (old_out, _old_rx) = mpsc::unbounded_channel();
        let _old = b.begin(old_out);
        // The reader is parked with nothing to serve; then a newer stream replaces the old one and its first request lands
        // before the reader runs again, so the end and the request are ready together.
        let waiting = { let b = b.clone(); tokio::spawn(async move { (b.next().await, b.next().await) }) };
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let (new_out, _new_rx) = mpsc::unbounded_channel();
        let new = b.begin(new_out);
        assert!(b.offer(new, "{\"id\":1,\"method\":\"tab.open\"}".into()));
        let (first, second) = waiting.await.unwrap();
        assert_eq!(first, Some(PhoneBrowserItem::StreamEnded));
        assert_eq!(second, Some(req("{\"id\":1,\"method\":\"tab.open\"}")));
    }

    #[tokio::test]
    async fn a_newer_stream_replaces_the_old_one_and_what_the_old_one_queued_is_never_served() {
        let b = Arc::new(PhoneBridge::default());
        let (old_out, mut old_rx) = mpsc::unbounded_channel();
        let old = b.begin(old_out);
        assert!(b.offer(old, "{\"id\":1,\"method\":\"tab.list\"}".into()));
        assert!(b.offer(old, "{\"id\":2,\"method\":\"tab.list\"}".into()));
        // The engine's ids start again at 1 on a new stream: a stale id 1 must not be mistaken for the new one.
        let (new_out, mut new_rx) = mpsc::unbounded_channel();
        let new = b.begin(new_out);
        assert_ne!(old, new);
        assert!(b.offer(new, "{\"id\":1,\"method\":\"tab.open\"}".into()));
        // The old stream's end is told first (it was replaced), then the new stream's own request.
        assert_eq!(b.next().await, Some(PhoneBrowserItem::StreamEnded));
        assert_eq!(b.next().await, Some(req("{\"id\":1,\"method\":\"tab.open\"}")));
        // The old stream's end doesn't take the new one's writer, and answers go to the new stream only.
        b.end(old);
        assert!(b.offer(new, "{\"id\":2}".into()));
        assert_eq!(b.next().await, Some(req("{\"id\":2}")), "the old stream's late end tells nothing more");
        b.send(r#"{"id":1,"ok":true}"#).unwrap();
        assert_eq!(new_rx.try_recv().unwrap(), br#"{"id":1,"ok":true}"#.to_vec());
        assert!(old_rx.try_recv().is_err(), "the old writer is let go: nothing is sent to it");
        assert!(old_rx.recv().await.is_none(), "its channel is closed, which ends its writer");
        b.end(new);
        // The newest stream ending is told too.
        assert_eq!(b.next().await, Some(PhoneBrowserItem::StreamEnded));
        assert!(matches!(b.send("{}"), Err(CoreError::Offline { .. })));
    }

    #[tokio::test]
    async fn a_full_queue_answers_the_request_busy_instead_of_waiting() {
        let b = PhoneBridge::default();
        let (out, mut rx) = mpsc::unbounded_channel();
        let n = b.begin(out);
        for i in 0..QUEUE {
            assert!(b.offer(n, format!("{{\"id\":{i}}}")));
        }
        // The app has stopped draining: the next request is answered with a plain error, not left to time out.
        assert!(b.offer(n, "{\"id\":99,\"method\":\"tab.list\"}".into()));
        let a: Value = serde_json::from_slice(&rx.try_recv().unwrap()).unwrap();
        assert_eq!((a["id"].clone(), a["ok"].clone(), a["error"]["code"].clone()), (serde_json::json!(99), serde_json::json!(false), serde_json::json!("app_failed")));
        assert!(a["error"]["message"].as_str().unwrap().contains("busy"));
        assert_eq!(busy_answer("not json"), None);
        assert_eq!(busy_answer("{\"method\":\"x\"}"), None);
    }

    #[test]
    fn nothing_is_sent_before_the_computer_opens_its_stream() {
        let b = PhoneBridge::default();
        assert!(matches!(b.send(r#"{"id":1,"ok":true}"#), Err(CoreError::Offline { .. })));
        let (tx, mut rx) = mpsc::unbounded_channel();
        let _ = b.begin(tx);
        b.send(r#"{"id":1,"ok":true}"#).unwrap();
        assert_eq!(rx.try_recv().unwrap(), br#"{"id":1,"ok":true}"#.to_vec());
        assert!(b.send("[]").is_err());
    }
}
