//! MOSS Screen for Windows (`moss-screen.exe`): the engine's screen-watch helper. The wire, the pacer, the stills planner, the
//! key maps and the picture encoders come from `moss-screen-core`; this crate holds what only Windows can do: the displays,
//! DXGI Desktop Duplication (with a GDI fallback), the Media Foundation H.264 encoder, `SendInput`, and the loop that ties them to
//! the wire. See native/screen/README.md for the wire and native/screen/windows/README.md for this helper.
#![allow(clippy::too_many_arguments, clippy::needless_range_loop, clippy::missing_safety_doc, clippy::type_complexity, clippy::chunks_exact_to_as_chunks)]

pub mod awake;
pub mod capture;
pub mod clipboard;
pub mod convert;
pub mod cursor;
pub mod display;
pub mod encoder;
pub mod helper;
pub mod injector;
