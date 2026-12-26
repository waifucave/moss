//! `moss-screen-core`: the logic the Windows and Linux screen helpers share, with no operating-system call in it.
//! It is a port of the macOS helper's `ScreenCore` (native/screen/macos), whose Swift tests are the oracle.

pub mod annexb;
pub mod awake;
pub mod clip;
pub mod control;
pub mod events;
pub mod input;
pub mod keymap;
pub mod pacer;
pub mod pictures;
pub mod refiner;
pub mod scaling;
pub mod stills;
pub mod wire;

/// The `version` the helper's `ready` event carries.
pub const PROTOCOL_VERSION: u32 = 1;
