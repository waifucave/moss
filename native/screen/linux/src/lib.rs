//! `moss-screen` for Linux on X11 and Wayland: the helper the engine starts for screen viewing. The wire, the pacer, the stills planner
//! and the key maps come from `moss-screen-core`; this crate holds what touches the system (the X server, libopenh264, libva).

pub mod awake;
pub mod clipboard;
pub mod convert;
pub mod encoder;
pub mod helper;
pub mod input;
pub mod out;
pub mod session;
pub mod stream;
pub mod wayland;
pub mod x11;

use std::sync::OnceLock;
use std::time::Instant;

static T0: OnceLock<Instant> = OnceLock::new();

/// Milliseconds on a clock that starts at the first call (the pacer's and the stills plan's time base).
pub fn now_ms() -> f64 {
    T0.get_or_init(Instant::now).elapsed().as_secs_f64() * 1000.0
}
