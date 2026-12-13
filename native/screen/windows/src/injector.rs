//! Input through `SendInput`: the pointer absolute over the virtual desktop, buttons, the wheel, keys from the core's key map
//! (a protocol key code to a Windows virtual key, with its extended flag) and text as Unicode. The core's `Injector` keeps what is
//! held and lets go of it on stop and on exit.
//!
//! Command is the Windows key here. Sending a phone keyboard's Command as Ctrl is the viewers' job, not this helper's.
//!
//! `SendInput` cannot reach a window that runs as an administrator, the UAC prompt, the lock screen or the sign-in screen: an
//! input that is not taken is refused with a line saying so, never a crash.

use crate::display::Layout;
use moss_screen_core::input::{utf16_chunks, Button, InputBackend, Modifier, Modifiers};
use moss_screen_core::keymap::{mac_to_windows, modifier_to_windows, WinKey};
use std::mem::size_of;
use std::time::{Duration, Instant};
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN};

/// What an input answers when Windows did not take it.
pub const REFUSED: &str = "that window runs as an administrator, or it is a Windows security screen, so it can't be controlled from here";

/// The wheel: 120 units is one notch, and a notch is taken as 100 pixels of scrolling.
const WHEEL_UNITS_PER_PIXEL: f64 = 1.2;
/// Unicode text goes in pieces of this many UTF-16 units a call.
const TEXT_PIECE_UNITS: usize = 16;

/// Which modifier keys are down because a viewer pressed them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct HeldMods {
    pub shift: bool,
    pub control: bool,
    pub alt: bool,
    pub win: bool,
}

impl HeldMods {
    fn has(&self, m: Modifier) -> bool {
        match m {
            Modifier::Shift => self.shift,
            Modifier::Control => self.control,
            Modifier::Option => self.alt,
            Modifier::Command => self.win,
        }
    }

    /// Notes a modifier key going down or up; false when `vk` is not a modifier key.
    fn note(&mut self, vk: u16, down: bool) -> bool {
        let slot = match vk {
            0x10 | 0xA0 | 0xA1 => &mut self.shift,
            0x11 | 0xA2 | 0xA3 => &mut self.control,
            0x12 | 0xA4 | 0xA5 => &mut self.alt,
            0x5B | 0x5C => &mut self.win,
            _ => return false,
        };
        *slot = down;
        true
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyStep {
    Down(WinKey),
    Up(WinKey),
}

/// The key events one `key` input makes. A modifier key is passed on as it is and remembered. Any other key going down brings the
/// modifiers named in `flags` that are not already held down around it (pressed before it, let go after it); going up it is the
/// key alone.
pub fn plan_key(code: u16, down: bool, flags: Modifiers, held: &mut HeldMods) -> Result<Vec<KeyStep>, String> {
    let key = mac_to_windows(code).ok_or_else(|| format!("key code {code} has no key on Windows"))?;
    if held.note(key.vk, down) {
        return Ok(vec![if down { KeyStep::Down(key) } else { KeyStep::Up(key) }]);
    }
    if !down {
        return Ok(vec![KeyStep::Up(key)]);
    }
    let around: Vec<WinKey> = flags.members().into_iter().filter(|m| !held.has(*m)).map(modifier_to_windows).collect();
    let mut steps: Vec<KeyStep> = around.iter().map(|k| KeyStep::Down(*k)).collect();
    steps.push(KeyStep::Down(key));
    steps.extend(around.iter().rev().map(|k| KeyStep::Up(*k)));
    Ok(steps)
}

/// A piece of typed text: characters sent as Unicode, or a key (Enter and Tab are keys, not characters).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TextPiece {
    Units(Vec<u16>),
    Key(u16),
}

pub fn split_text(text: &str) -> Vec<TextPiece> {
    let mut out: Vec<TextPiece> = Vec::new();
    let mut run = String::new();
    let flush = |run: &mut String, out: &mut Vec<TextPiece>| {
        if !run.is_empty() {
            for chunk in utf16_chunks(run, TEXT_PIECE_UNITS) {
                out.push(TextPiece::Units(chunk));
            }
            run.clear();
        }
    };
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\r' | '\n' => {
                flush(&mut run, &mut out);
                if c == '\r' && chars.peek() == Some(&'\n') {
                    chars.next();
                }
                out.push(TextPiece::Key(VK_RETURN.0));
            }
            '\t' => {
                flush(&mut run, &mut out);
                out.push(TextPiece::Key(VK_TAB.0));
            }
            _ => run.push(c),
        }
    }
    flush(&mut run, &mut out);
    out
}

/// A pixel of the virtual desktop as the 0 to 65535 range `SendInput` takes for an absolute position.
pub fn normalize(px: i32, origin: i32, extent: i32) -> i32 {
    let extent = i64::from(extent.max(1));
    (((i64::from(px) - i64::from(origin)) * 2 + 1) * 65536 / (extent * 2)).clamp(0, 65535) as i32
}

fn virtual_screen() -> (i32, i32, i32, i32) {
    // SAFETY: plain system metrics.
    unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
        )
    }
}

fn mouse_input(dx: i32, dy: i32, data: u32, flags: MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: data, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
}

fn key_input(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
}

fn key_event(key: WinKey, up: bool) -> INPUT {
    // SAFETY: a plain lookup.
    let scan = unsafe { MapVirtualKeyW(u32::from(key.vk), MAPVK_VK_TO_VSC) } as u16;
    let mut flags = KEYBD_EVENT_FLAGS(0);
    if key.extended {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    if up {
        flags |= KEYEVENTF_KEYUP;
    }
    key_input(key.vk, scan, flags)
}

fn send(inputs: &[INPUT]) -> Result<(), String> {
    if inputs.is_empty() {
        return Ok(());
    }
    // SAFETY: `inputs` are fully built INPUT records.
    let n = unsafe { SendInput(inputs, size_of::<INPUT>() as i32) };
    if (n as usize) < inputs.len() {
        return Err(REFUSED.to_string());
    }
    Ok(())
}

/// The `InputBackend` the core's `Injector` drives.
pub struct WinInput {
    layout: Layout,
    layout_at: Option<Instant>,
    held: HeldMods,
}

impl Default for WinInput {
    fn default() -> Self {
        Self::new()
    }
}

impl WinInput {
    pub fn new() -> WinInput {
        WinInput { layout: Layout::default(), layout_at: None, held: HeldMods::default() }
    }

    fn pixel(&mut self, x: f64, y: f64) -> Result<(i32, i32), String> {
        let stale = self.layout_at.is_none_or(|t| t.elapsed() > Duration::from_secs(2));
        if stale || self.layout.monitors.is_empty() {
            self.layout = crate::display::monitors();
            self.layout_at = Some(Instant::now());
        }
        self.layout.point_to_pixel(x, y).ok_or_else(|| "there is no display".to_string())
    }

    fn absolute(&mut self, x: f64, y: f64) -> Result<(i32, i32), String> {
        let (px, py) = self.pixel(x, y)?;
        let (vx, vy, vw, vh) = virtual_screen();
        Ok((normalize(px, vx, vw), normalize(py, vy, vh)))
    }
}

impl InputBackend for WinInput {
    fn pointer_move(&mut self, x: f64, y: f64, _drag: Option<Button>) -> Result<(), String> {
        let (nx, ny) = self.absolute(x, y)?;
        send(&[mouse_input(nx, ny, 0, MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK | MOUSEEVENTF_MOVE)])
    }

    fn button(&mut self, button: Button, down: bool, x: f64, y: f64, _clicks: u8) -> Result<(), String> {
        let (nx, ny) = self.absolute(x, y)?;
        let edge = match (button, down) {
            (Button::Left, true) => MOUSEEVENTF_LEFTDOWN,
            (Button::Left, false) => MOUSEEVENTF_LEFTUP,
            (Button::Right, true) => MOUSEEVENTF_RIGHTDOWN,
            (Button::Right, false) => MOUSEEVENTF_RIGHTUP,
            (Button::Middle, true) => MOUSEEVENTF_MIDDLEDOWN,
            (Button::Middle, false) => MOUSEEVENTF_MIDDLEUP,
        };
        send(&[mouse_input(nx, ny, 0, MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK | MOUSEEVENTF_MOVE | edge)])
    }

    fn wheel(&mut self, dx: i32, dy: i32) -> Result<(), String> {
        let units = |pixels: i32| -> u32 {
            if pixels == 0 {
                return 0;
            }
            let u = (f64::from(pixels) * WHEEL_UNITS_PER_PIXEL).round() as i32;
            (if u == 0 { pixels.signum() } else { u }) as u32
        };
        let mut events = Vec::new();
        if dy != 0 {
            events.push(mouse_input(0, 0, units(dy), MOUSEEVENTF_WHEEL));
        }
        if dx != 0 {
            events.push(mouse_input(0, 0, units(dx), MOUSEEVENTF_HWHEEL));
        }
        send(&events)
    }

    fn key(&mut self, code: u16, down: bool, flags: Modifiers) -> Result<(), String> {
        let steps = plan_key(code, down, flags, &mut self.held)?;
        let events: Vec<INPUT> = steps
            .iter()
            .map(|s| match s {
                KeyStep::Down(k) => key_event(*k, false),
                KeyStep::Up(k) => key_event(*k, true),
            })
            .collect();
        send(&events)
    }

    fn text(&mut self, text: &str) -> Result<(), String> {
        for piece in split_text(text) {
            match piece {
                TextPiece::Key(vk) => send(&[key_event(WinKey { vk, extended: false }, false), key_event(WinKey { vk, extended: false }, true)])?,
                TextPiece::Units(units) => {
                    let mut events = Vec::with_capacity(units.len() * 2);
                    for u in units {
                        events.push(key_input(0, u, KEYEVENTF_UNICODE));
                        events.push(key_input(0, u, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
                    }
                    send(&events)?;
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KVK_ANSI_A: u16 = 0;
    const KVK_SHIFT: u16 = 56;
    const KVK_COMMAND: u16 = 55;

    #[test]
    fn a_plain_key_is_one_event_each_way() {
        let mut held = HeldMods::default();
        let down = plan_key(KVK_ANSI_A, true, Modifiers::NONE, &mut held).unwrap();
        assert_eq!(down, vec![KeyStep::Down(WinKey { vk: 0x41, extended: false })]);
        let up = plan_key(KVK_ANSI_A, false, Modifiers::NONE, &mut held).unwrap();
        assert_eq!(up, vec![KeyStep::Up(WinKey { vk: 0x41, extended: false })]);
    }

    #[test]
    fn flags_bring_their_modifiers_around_the_key() {
        let mut held = HeldMods::default();
        let steps = plan_key(KVK_ANSI_A, true, Modifiers::NONE.with(Modifier::Shift), &mut held).unwrap();
        let shift = modifier_to_windows(Modifier::Shift);
        let a = WinKey { vk: 0x41, extended: false };
        assert_eq!(steps, vec![KeyStep::Down(shift), KeyStep::Down(a), KeyStep::Up(shift)]);
        // Going up, the key is alone.
        assert_eq!(plan_key(KVK_ANSI_A, false, Modifiers::NONE.with(Modifier::Shift), &mut held).unwrap(), vec![KeyStep::Up(a)]);
    }

    #[test]
    fn a_modifier_the_viewer_holds_is_not_pressed_twice() {
        let mut held = HeldMods::default();
        let m = plan_key(KVK_SHIFT, true, Modifiers::NONE, &mut held).unwrap();
        assert_eq!(m.len(), 1);
        assert!(held.shift);
        let steps = plan_key(KVK_ANSI_A, true, Modifiers::NONE.with(Modifier::Shift), &mut held).unwrap();
        assert_eq!(steps, vec![KeyStep::Down(WinKey { vk: 0x41, extended: false })]);
        plan_key(KVK_SHIFT, false, Modifiers::NONE, &mut held).unwrap();
        assert!(!held.shift);
    }

    #[test]
    fn command_is_the_windows_key() {
        let mut held = HeldMods::default();
        let steps = plan_key(KVK_COMMAND, true, Modifiers::NONE, &mut held).unwrap();
        assert_eq!(steps, vec![KeyStep::Down(WinKey { vk: 0x5B, extended: true })]);
        assert!(held.win);
    }

    #[test]
    fn a_key_with_no_windows_counterpart_is_refused() {
        let mut held = HeldMods::default();
        assert!(plan_key(63, true, Modifiers::NONE, &mut held).is_err());
        assert!(plan_key(60000, true, Modifiers::NONE, &mut held).is_err());
    }

    #[test]
    fn text_keeps_characters_as_units_and_turns_enter_and_tab_into_keys() {
        let pieces = split_text("hi\r\nyo\tz");
        assert_eq!(
            pieces,
            vec![
                TextPiece::Units("hi".encode_utf16().collect()),
                TextPiece::Key(0x0D),
                TextPiece::Units("yo".encode_utf16().collect()),
                TextPiece::Key(0x09),
                TextPiece::Units("z".encode_utf16().collect()),
            ]
        );
        // A character beyond the BMP stays whole in a piece.
        let pieces = split_text(&"a".repeat(15).chars().chain(std::iter::once('\u{1F600}')).collect::<String>());
        assert!(pieces.iter().all(|p| matches!(p, TextPiece::Units(u) if u.len() <= 16)));
        assert_eq!(pieces.len(), 2);
    }

    #[test]
    fn absolute_positions_land_on_the_pixel() {
        // 1024 wide: pixel 202 maps to the middle of its slice of 65536.
        let n = normalize(202, 0, 1024);
        assert_eq!(n, ((202 * 2 + 1) * 65536 / 2048) as i32);
        // Windows maps it back to 202 by n * 1024 / 65536.
        assert_eq!(i64::from(n) * 1024 / 65536, 202);
        assert_eq!(normalize(-1, 0, 1024), 0);
        assert_eq!(normalize(5000, 0, 1024), 65535);
        assert_eq!(normalize(100, 100, 1024), normalize(0, 0, 1024));
    }
}
