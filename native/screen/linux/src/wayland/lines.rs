//! Every fixed sentence the Wayland path sends (a `waiting`, `notice` or `error` event, or an `ended` frame's message). Each is at most
//! 200 UTF-16 units: the engine drops a longer notice, never clips it. Provisional words; the product's final ones come from its owner.

/// While the desktop's own dialog waits for someone at the computer (a `waiting` event during `start`).
pub const WAITING: &str = "waiting for someone at the computer to allow it";
/// The person at the computer pressed the dialog's cancel (the portal's response 1).
pub const DECLINED: &str = "declined at the computer";
/// The portal ended the request itself (response 2): no picture was shared.
pub const FAILED_TO_START: &str = "the desktop couldn't start sharing its screen";
/// The desktop closed the session while it was being watched (its own stop button, or the session ended).
pub const CLOSED: &str = "the desktop stopped sharing its screen";
/// A desktop with no RemoteDesktop portal (wlroots: Sway, Hyprland): watching only. Said on the control stream at the first input.
pub const NO_CONTROL: &str = "control isn't offered on this desktop";
/// No libpipewire-0.3 on the system.
pub const NO_PIPEWIRE: &str = "this desktop has no PipeWire, so it can't be watched";
/// No ScreenCast portal on the session bus.
pub const NO_PORTAL: &str = "this desktop has no screen sharing portal, so it can't be watched";
/// No session bus in the desktop session's variables.
pub const NO_BUS: &str = "this desktop's session bus can't be reached, so it can't be watched";
/// The portal offered no cursor as metadata: the pointer is in the picture.
pub const CURSOR_EMBEDDED: &str = "this desktop draws the pointer into the picture";
/// The PipeWire stream never sent a picture.
pub const NO_PICTURE: &str = "the desktop's screen stream sent no picture";
/// The PipeWire stream broke while it was being watched.
pub const STREAM_LOST: &str = "the desktop's screen stream ended";
/// The portal handed over no stream.
pub const NO_STREAM: &str = "the desktop shared no screen";
/// The stream's picture format is not one this helper reads.
pub const BAD_FORMAT: &str = "the desktop's screen stream is in a format this helper can't read";
/// Nobody answered the dialog in time.
pub const TIMED_OUT: &str = "nobody allowed it at the computer in time";
/// Input while no watch runs (the X11 path's sentence, the same words).
pub const INPUT_NOT_WATCHING: &str = "input is taken only while a screen is being watched";

/// All of them, for the length row.
pub const ALL: &[&str] = &[
    WAITING, DECLINED, FAILED_TO_START, CLOSED, NO_CONTROL, NO_PIPEWIRE, NO_PORTAL, NO_BUS, CURSOR_EMBEDDED, NO_PICTURE, STREAM_LOST, NO_STREAM,
    BAD_FORMAT, TIMED_OUT, INPUT_NOT_WATCHING,
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_sentence_is_at_most_200_utf16_units_plain_and_distinct() {
        for s in ALL {
            let units = s.encode_utf16().count();
            assert!(units <= 200, "{units} units: {s}");
            assert!(!s.is_empty() && s.trim() == *s, "{s:?}");
            assert!(s.chars().all(|c| !c.is_control()), "{s:?}");
        }
        let mut seen = std::collections::HashSet::new();
        assert!(ALL.iter().all(|s| seen.insert(*s)), "a sentence is listed twice");
    }

    #[test]
    fn the_brief_s_words() {
        assert_eq!(WAITING, "waiting for someone at the computer to allow it");
        assert_eq!(DECLINED, "declined at the computer");
        assert_eq!(NO_CONTROL, "control isn't offered on this desktop");
        assert_eq!(NO_PIPEWIRE, "this desktop has no PipeWire, so it can't be watched");
    }
}
