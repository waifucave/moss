//! Input through XTEST. Keys come from the core's table (protocol key code to evdev, plus 8 as the X keycode); text is typed
//! by keysym lookup, with a temporary remap of a spare keycode only for a keysym the keyboard has no code for. Command is
//! Super here; sending it as Ctrl is the viewers' job. What is held is let go of on stop and on exit.

use moss_screen_core::input::{Button, InputBackend, Modifiers};
use moss_screen_core::keymap;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use x11rb::connection::Connection;
use x11rb::protocol::xproto::{self, ConnectionExt as _};
use x11rb::protocol::xtest;
use x11rb::rust_connection::RustConnection;

/// How long a remapped spare keycode stays mapped after the last character typed with it (applications read the new
/// mapping when they handle the key event, which is after it is made).
const REMAP_HOLD: Duration = Duration::from_millis(300);
const SHIFT_KEYCODE: u8 = 50;

/// The X keysym of a character, or 0 for one that is not typed (a control character other than newline and tab).
pub fn keysym_for(ch: char) -> u32 {
    match ch {
        '\n' | '\r' => 0xff0d,
        '\t' => 0xff09,
        c if (c as u32) < 0x20 || c as u32 == 0x7f => 0,
        c if (c as u32) <= 0xff => c as u32,
        c => 0x0100_0000 + c as u32,
    }
}

/// Where a keysym sits in a keyboard mapping (`syms` is `per` keysyms for each keycode from `first`): the keycode, and
/// whether Shift is needed for it. The unshifted column is preferred.
pub fn find_keysym(syms: &[u32], per: usize, first: u8, ks: u32) -> Option<(u8, bool)> {
    if per == 0 {
        return None;
    }
    let rows = syms.len() / per;
    for col in [0usize, 1] {
        if col >= per {
            break;
        }
        for r in 0..rows {
            if syms[r * per + col] == ks {
                return Some((first.checked_add(r as u8)?, col == 1));
            }
        }
    }
    None
}

/// The last keycode with no keysym at all, which a remap may borrow.
pub fn spare_keycode(syms: &[u32], per: usize, first: u8) -> Option<u8> {
    if per == 0 {
        return None;
    }
    let rows = syms.len() / per;
    (0..rows).rev().find(|r| syms[r * per..(r + 1) * per].iter().all(|&s| s == 0)).and_then(|r| first.checked_add(r as u8))
}

pub struct X11Input {
    conn: RustConnection,
    root: u32,
    min_keycode: u8,
    max_keycode: u8,
    pressed: BTreeSet<u8>,
    /// Modifier keys pressed on behalf of a key's flags, released with that key.
    auto_mods: BTreeMap<u16, Vec<u8>>,
    remapped: Option<(u8, usize)>,
    restore_at: Option<Instant>,
}

impl X11Input {
    pub fn connect() -> Result<Self, String> {
        let (conn, num) = crate::x11::connect()?;
        let (root, min_keycode, max_keycode) = {
            let setup = conn.setup();
            (setup.roots[num].root, setup.min_keycode, setup.max_keycode)
        };
        xtest::get_version(&conn, 2, 2).map_err(|e| e.to_string())?.reply().map_err(|_| "this X server has no XTEST, so input can't be sent".to_string())?;
        Ok(X11Input { conn, root, min_keycode, max_keycode, pressed: BTreeSet::new(), auto_mods: BTreeMap::new(), remapped: None, restore_at: None })
    }

    fn fake(&self, kind: u8, detail: u8, x: i16, y: i16) -> Result<(), String> {
        xtest::fake_input(&self.conn, kind, detail, 0, self.root, x, y, 0).map_err(|e| format!("input could not be sent: {e}"))?;
        Ok(())
    }

    fn flush(&self) -> Result<(), String> {
        self.conn.flush().map_err(|e| format!("input could not be sent: {e}"))
    }

    fn key_event(&mut self, keycode: u8, down: bool) -> Result<(), String> {
        self.fake(if down { xproto::KEY_PRESS_EVENT } else { xproto::KEY_RELEASE_EVENT }, keycode, 0, 0)?;
        if down {
            self.pressed.insert(keycode);
        } else {
            self.pressed.remove(&keycode);
        }
        Ok(())
    }

    fn move_to(&self, x: f64, y: f64) -> Result<(), String> {
        self.fake(xproto::MOTION_NOTIFY_EVENT, 0, x.round().clamp(-32768.0, 32767.0) as i16, y.round().clamp(-32768.0, 32767.0) as i16)
    }

    fn mapping(&self) -> Result<(Vec<u32>, usize), String> {
        let count = self.max_keycode - self.min_keycode + 1;
        let r = self.conn.get_keyboard_mapping(self.min_keycode, count).map_err(|e| e.to_string())?.reply().map_err(|e| e.to_string())?;
        Ok((r.keysyms, usize::from(r.keysyms_per_keycode)))
    }

    fn tap(&mut self, keycode: u8, shift: bool) -> Result<(), String> {
        let press_shift = shift && !self.pressed.contains(&SHIFT_KEYCODE);
        if press_shift {
            self.key_event(SHIFT_KEYCODE, true)?;
        }
        self.key_event(keycode, true)?;
        self.key_event(keycode, false)?;
        if press_shift {
            self.key_event(SHIFT_KEYCODE, false)?;
        }
        self.flush()
    }

    fn set_spare(&mut self, keycode: u8, per: usize, ks: u32) -> Result<(), String> {
        let syms = vec![ks; per.max(1)];
        self.conn.change_keyboard_mapping(1, keycode, per.max(1) as u8, &syms).map_err(|e| e.to_string())?;
        // A round trip, so the server has the new mapping before the key made with it.
        self.conn.get_input_focus().map_err(|e| e.to_string())?.reply().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Puts the borrowed keycode's mapping back (empty), when one is out.
    pub fn restore(&mut self) {
        if let Some((keycode, per)) = self.remapped.take() {
            let _ = self.set_spare(keycode, per, 0);
        }
        self.restore_at = None;
    }

    fn type_text(&mut self, text: &str) -> Result<(), String> {
        let (syms, per) = self.mapping()?;
        for ch in text.chars() {
            let ks = keysym_for(ch);
            if ks == 0 {
                continue;
            }
            if let Some((keycode, shift)) = find_keysym(&syms, per, self.min_keycode, ks) {
                self.tap(keycode, shift)?;
                continue;
            }
            let spare = match self.remapped {
                Some((k, _)) => k,
                None => spare_keycode(&syms, per, self.min_keycode).ok_or_else(|| "there is no spare key to type that character with".to_string())?,
            };
            self.set_spare(spare, per, ks)?;
            self.remapped = Some((spare, per));
            self.tap(spare, false)?;
            // Let the event reach whoever reads it before the next remap or the restore.
            std::thread::sleep(Duration::from_millis(8));
            self.restore_at = Some(Instant::now() + REMAP_HOLD);
        }
        Ok(())
    }

    fn release_everything(&mut self) {
        let keys: Vec<u8> = self.pressed.iter().copied().collect();
        for k in keys {
            let _ = self.key_event(k, false);
        }
        let _ = self.flush();
        self.auto_mods.clear();
        self.restore();
    }
}

fn button_number(b: Button) -> u8 {
    match b {
        Button::Left => 1,
        Button::Middle => 2,
        Button::Right => 3,
    }
}

impl InputBackend for X11Input {
    fn pointer_move(&mut self, x: f64, y: f64, _drag: Option<Button>) -> Result<(), String> {
        self.move_to(x, y)?;
        self.flush()
    }

    fn button(&mut self, button: Button, down: bool, x: f64, y: f64, _clicks: u8) -> Result<(), String> {
        self.move_to(x, y)?;
        self.fake(if down { xproto::BUTTON_PRESS_EVENT } else { xproto::BUTTON_RELEASE_EVENT }, button_number(button), 0, 0)?;
        self.flush()
    }

    fn wheel(&mut self, dx: i32, dy: i32) -> Result<(), String> {
        // X scrolls by buttons: 4 up, 5 down, 6 left, 7 right; a notch for about 40 pixels. Positive dy is up and positive dx
        // is left, as the Mac helper's scroll events have them.
        for (amount, plus, minus) in [(dy, 4u8, 5u8), (dx, 6u8, 7u8)] {
            if amount == 0 {
                continue;
            }
            let notches = (amount.unsigned_abs() / 40).clamp(1, 20);
            let b = if amount > 0 { plus } else { minus };
            for _ in 0..notches {
                self.fake(xproto::BUTTON_PRESS_EVENT, b, 0, 0)?;
                self.fake(xproto::BUTTON_RELEASE_EVENT, b, 0, 0)?;
            }
        }
        self.flush()
    }

    fn key(&mut self, code: u16, down: bool, flags: Modifiers) -> Result<(), String> {
        let keycode = keymap::mac_to_x11_keycode(code).and_then(|k| u8::try_from(k).ok()).ok_or_else(|| format!("no key for code {code}"))?;
        if down {
            let mut autos = Vec::new();
            for m in flags.members() {
                let mk = u8::try_from(keymap::modifier_to_evdev(m) + 8).unwrap_or(0);
                if mk != 0 && mk != keycode && !self.pressed.contains(&mk) {
                    self.key_event(mk, true)?;
                    autos.push(mk);
                }
            }
            self.key_event(keycode, true)?;
            if !autos.is_empty() {
                self.auto_mods.insert(code, autos);
            }
        } else {
            self.key_event(keycode, false)?;
            for mk in self.auto_mods.remove(&code).unwrap_or_default() {
                self.key_event(mk, false)?;
            }
        }
        self.flush()
    }

    fn text(&mut self, text: &str) -> Result<(), String> {
        self.type_text(text)
    }
}

/// The input backend the helper uses: the connection behind a lock, so a thread can put a remapped keycode back after
/// its hold has passed.
#[derive(Clone)]
pub struct SharedInput(Arc<Mutex<X11Input>>);

impl std::fmt::Debug for SharedInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SharedInput")
    }
}

impl SharedInput {
    pub fn connect() -> Result<Self, String> {
        let shared = SharedInput(Arc::new(Mutex::new(X11Input::connect()?)));
        let weak = Arc::downgrade(&shared.0);
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_millis(100));
            let Some(arc) = weak.upgrade() else { break };
            let mut g = arc.lock().unwrap_or_else(|e| e.into_inner());
            if g.restore_at.is_some_and(|t| Instant::now() >= t) {
                g.restore();
            }
        });
        Ok(shared)
    }

    fn lock(&self) -> MutexGuard<'_, X11Input> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Lets go of every key this helper holds down, and puts a borrowed keycode back.
    pub fn release_everything(&self) {
        self.lock().release_everything();
    }
}

impl InputBackend for SharedInput {
    fn pointer_move(&mut self, x: f64, y: f64, drag: Option<Button>) -> Result<(), String> {
        self.lock().pointer_move(x, y, drag)
    }
    fn button(&mut self, button: Button, down: bool, x: f64, y: f64, clicks: u8) -> Result<(), String> {
        self.lock().button(button, down, x, y, clicks)
    }
    fn wheel(&mut self, dx: i32, dy: i32) -> Result<(), String> {
        self.lock().wheel(dx, dy)
    }
    fn key(&mut self, code: u16, down: bool, flags: Modifiers) -> Result<(), String> {
        self.lock().key(code, down, flags)
    }
    fn text(&mut self, text: &str) -> Result<(), String> {
        self.lock().text(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keysyms_of_characters() {
        assert_eq!(keysym_for('a'), 0x61);
        assert_eq!(keysym_for('A'), 0x41);
        assert_eq!(keysym_for('é'), 0xe9);
        assert_eq!(keysym_for('\n'), 0xff0d);
        assert_eq!(keysym_for('\u{1}'), 0);
        assert_eq!(keysym_for('€'), 0x0100_20ac);
        assert_eq!(keysym_for('日'), 0x0100_65e5);
    }

    #[test]
    fn a_keysym_is_found_unshifted_before_shifted() {
        // Keycodes 8, 9, 10 with two columns each: a/A, 1/!, and a key with nothing.
        let syms = [0x61, 0x41, 0x31, 0x21, 0, 0];
        assert_eq!(find_keysym(&syms, 2, 8, 0x61), Some((8, false)));
        assert_eq!(find_keysym(&syms, 2, 8, 0x41), Some((8, true)));
        assert_eq!(find_keysym(&syms, 2, 8, 0x21), Some((9, true)));
        assert_eq!(find_keysym(&syms, 2, 8, 0xe9), None);
        assert_eq!(spare_keycode(&syms, 2, 8), Some(10));
        assert_eq!(spare_keycode(&[1, 2], 2, 8), None);
    }
}
