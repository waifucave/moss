//! The helper's stdout: whole wire messages, one writer at a time. A broken pipe means the engine is gone: exit.

use moss_screen_core::events::Event;
use moss_screen_core::wire;
use std::io::Write;
use std::sync::Mutex;

static OUT: Mutex<()> = Mutex::new(());

pub fn write_all(bytes: &[u8]) {
    let _guard = OUT.lock().unwrap_or_else(|e| e.into_inner());
    let mut so = std::io::stdout().lock();
    if so.write_all(bytes).is_err() || so.flush().is_err() {
        std::process::exit(0);
    }
}

pub fn event(ev: &Event) {
    if let Some(b) = ev.to_wire() {
        write_all(&b);
    }
}

/// One stream frame (config, frame or ended) as a video message.
pub fn video(stream_frame: &[u8]) {
    if let Some(b) = wire::video(stream_frame) {
        write_all(&b);
    }
}

/// Several stream frames in one write (a config and the keyframe after it).
pub fn videos(frames: &[Vec<u8>]) {
    let mut all = Vec::new();
    for f in frames {
        if let Some(b) = wire::video(f) {
            all.extend_from_slice(&b);
        }
    }
    if !all.is_empty() {
        write_all(&all);
    }
}
