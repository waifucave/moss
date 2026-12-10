//! The phone's own browser (Path A): the engine opens a link stream labelled `browser.phone` (control priority) to the
//! phone and drives the phone's tabs over it with JSON requests `{id, method, params}`; the phone answers `{id, ok, value |
//! error}` and tells the tab events, each as one JSON object per link frame, on the same stream. A phone serves no other
//! stream, and this one only from the computer it is paired with (every stream on the link is the paired computer's).
//!
//! This is the transport only: the core bounds and passes the JSON objects through (`Connection::next_phone_request`,
//! `send_phone_message`) and the app serves them with its WKWebView tabs. What a request or an event means is the app's
//! (and lane B3e's wire) business, not parsed here.

use std::sync::{Arc, Mutex as StdMutex, PoisonError};

use iroh::endpoint::{RecvStream, SendStream, VarInt};
use serde_json::Value;
use tokio::sync::{mpsc, watch};

use super::{Inner, Session};
use crate::{error::CoreError, net};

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
    tx: mpsc::Sender<String>,
    rx: tokio::sync::Mutex<mpsc::Receiver<String>>,
    /// The writer of the stream now open (one at a time: a newer stream replaces it), and which one it is.
    out: StdMutex<(u64, Option<mpsc::UnboundedSender<Vec<u8>>>)>,
    closed: watch::Sender<bool>,
}

impl Default for PhoneBridge {
    fn default() -> Self {
        let (tx, rx) = mpsc::channel(QUEUE);
        PhoneBridge { tx, rx: tokio::sync::Mutex::new(rx), out: StdMutex::new((0, None)), closed: watch::channel(false).0 }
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

impl PhoneBridge {
    pub(super) fn close(&self) {
        let _ = self.closed.send(true);
    }

    fn out(&self) -> std::sync::MutexGuard<'_, (u64, Option<mpsc::UnboundedSender<Vec<u8>>>)> {
        self.out.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(super) async fn next(&self) -> Option<String> {
        let mut closed = self.closed.subscribe();
        if *closed.borrow() {
            return None;
        }
        let mut rx = self.rx.lock().await;
        tokio::select! {
            r = rx.recv() => r,
            _ = closed.changed() => None,
        }
    }

    pub(super) fn send(&self, text: &str) -> Result<(), CoreError> {
        let bytes = message_bytes(text)?;
        match self.out().1.as_ref() {
            Some(o) => o.send(bytes).map_err(|_| CoreError::offline("the computer's browser stream has ended")),
            None => Err(CoreError::offline("the computer hasn't opened its browser stream")),
        }
    }
}

impl Inner {
    /// The computer's `browser.phone` stream: read for requests, written with the app's answers. Runs to the stream's end.
    pub(super) async fn take_phone_stream(self: Arc<Self>, s: Arc<Session>, mut send: SendStream, mut recv: RecvStream) {
        let bridge = self.phone.clone();
        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        let out_tx_ready = out_tx.clone();
        let mine = {
            let mut g = bridge.out();
            g.0 += 1;
            g.1 = Some(out_tx);
            g.0
        };
        // MOSS is open on this phone, so the browser is awake: the computer waits for this first, a few seconds at most.
        let _ = out_tx_ready.send(READY.to_vec());
        let writer = tokio::spawn(async move {
            while let Some(f) = out_rx.recv().await {
                if net::write_frame(&mut send, &f).await.is_err() {
                    break;
                }
            }
            let _ = send.finish();
        });
        loop {
            let frame = match net::read_frame(&mut recv, REQUEST_MAX).await {
                Ok(Some(f)) => f,
                // Ended, lost, or a frame longer than a request may be: this stream ends, the link stays.
                _ => break,
            };
            s.heard();
            match request_text(&frame) {
                Some(t) => {
                    if bridge.tx.send(t).await.is_err() {
                        break;
                    }
                }
                None => {
                    let _ = recv.stop(VarInt::from_u32(RESET_ABORTED));
                    break;
                }
            }
        }
        let mut g = bridge.out();
        if g.0 == mine {
            g.1 = None;
        }
        drop(g);
        writer.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
        b.tx.send("{\"id\":1}".into()).await.unwrap();
        b.tx.send("{\"id\":2}".into()).await.unwrap();
        assert_eq!(b.next().await.as_deref(), Some("{\"id\":1}"));
        assert_eq!(b.next().await.as_deref(), Some("{\"id\":2}"));
        let waiting = { let b = b.clone(); tokio::spawn(async move { b.next().await }) };
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        b.close();
        assert_eq!(waiting.await.unwrap(), None);
        assert_eq!(b.next().await, None);
    }

    #[test]
    fn nothing_is_sent_before_the_computer_opens_its_stream() {
        let b = PhoneBridge::default();
        assert!(matches!(b.send(r#"{"id":1,"ok":true}"#), Err(CoreError::Offline { .. })));
        let (tx, mut rx) = mpsc::unbounded_channel();
        b.out().1 = Some(tx);
        b.send(r#"{"id":1,"ok":true}"#).unwrap();
        assert_eq!(rx.try_recv().unwrap(), br#"{"id":1,"ok":true}"#.to_vec());
        assert!(b.send("[]").is_err());
    }
}
