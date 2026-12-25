//! The computer's `files.phone` streams: requests for the MOSS folder in, answers out (`crate::folder` does the work). Several may be open
//! at once (another of the person's computers reaches the phone through this one); each is served one request at a time, in order.

use std::sync::Arc;

use iroh::endpoint::{RecvStream, SendStream, VarInt};

use super::Session;
use crate::{folder::PhoneFolder, net};

pub(super) const FILES_LABEL: &str = "files.phone";
/// Named in `protocol.hello`'s features by an app that serves its folder (`PHONE_FILES_FEATURE`).
pub(super) const FILES_FEATURE: &str = "phone-files";
/// The most one request may be: a piece of a file in base64, with room for its path.
const REQUEST_MAX: usize = 1024 * 1024;
const READY: &[u8] = br#"{"ev":"ready","v":1}"#;

pub(super) async fn serve(folder: Arc<PhoneFolder>, s: Arc<Session>, mut send: SendStream, mut recv: RecvStream) {
    if net::write_frame(&mut send, READY).await.is_err() {
        return;
    }
    // Ended, lost, or a frame longer than a request may be: this stream ends, the link stays.
    while let Ok(Some(frame)) = net::read_frame(&mut recv, REQUEST_MAX).await {
        s.heard();
        let f = folder.clone();
        // The disk, off the link's own threads.
        let Ok(Some(answer)) = tokio::task::spawn_blocking(move || f.answer(&frame)).await else { break };
        if net::write_frame(&mut send, &answer).await.is_err() {
            break;
        }
    }
    let _ = recv.stop(VarInt::from_u32(1));
    let _ = send.finish();
}
