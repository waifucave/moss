//! Input on a Wayland desktop goes through the RemoteDesktop portal's Notify* calls on the session the person allowed: the pointer as
//! absolute positions on the stream's node, buttons as evdev BTN_* codes, scrolling as discrete wheel steps, keys as evdev key codes
//! (the core's map, without X's +8) and text as keysyms. Command is Super here, as on X11; sending it as Ctrl is the viewers' job.

use crate::input::keysym_for;
use moss_screen_core::input::{Button, InputBackend, Modifiers};
use moss_screen_core::keymap;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::{Arc, Mutex};
use zvariant::{OwnedObjectPath, Value};

pub const BTN_LEFT: i32 = 0x110;
pub const BTN_RIGHT: i32 = 0x111;
pub const BTN_MIDDLE: i32 = 0x112;
pub const AXIS_VERTICAL: u32 = 0;
pub const AXIS_HORIZONTAL: u32 = 1;

/// One portal call.
#[derive(Debug, Clone, PartialEq)]
pub enum Call {
    /// NotifyPointerMotionAbsolute on the stream's node, in the stream's own coordinates.
    Motion { x: f64, y: f64 },
    /// NotifyPointerButton.
    Button { code: i32, down: bool },
    /// NotifyPointerAxisDiscrete: positive steps scroll down (vertical) or right (horizontal).
    AxisDiscrete { axis: u32, steps: i32 },
    /// NotifyKeyboardKeycode (evdev).
    Key { code: i32, down: bool },
    /// NotifyKeyboardKeysym.
    Keysym { sym: i32, down: bool },
}

pub fn button_code(b: Button) -> i32 {
    match b {
        Button::Left => BTN_LEFT,
        Button::Right => BTN_RIGHT,
        Button::Middle => BTN_MIDDLE,
    }
}

/// Turns the core's input into portal calls. Points arrive on the display the helper listed (`announced`); the stream may be another
/// size, so they are scaled to it.
#[derive(Debug, Default)]
pub struct Planner {
    pub announced: (f64, f64),
    pub size: (f64, f64),
    pressed: BTreeSet<i32>,
    auto_mods: BTreeMap<u16, Vec<i32>>,
}

impl Planner {
    pub fn new(announced: (u32, u32), size: (u32, u32)) -> Planner {
        Planner { announced: (f64::from(announced.0.max(1)), f64::from(announced.1.max(1))), size: (f64::from(size.0.max(1)), f64::from(size.1.max(1))), ..Planner::default() }
    }

    pub fn point(&self, x: f64, y: f64) -> (f64, f64) {
        let sx = (x * self.size.0 / self.announced.0).clamp(0.0, self.size.0 - 1.0);
        let sy = (y * self.size.1 / self.announced.1).clamp(0.0, self.size.1 - 1.0);
        (sx, sy)
    }

    pub fn motion(&self, x: f64, y: f64) -> Vec<Call> {
        let (x, y) = self.point(x, y);
        vec![Call::Motion { x, y }]
    }

    pub fn button(&self, b: Button, down: bool, x: f64, y: f64) -> Vec<Call> {
        let mut v = self.motion(x, y);
        v.push(Call::Button { code: button_code(b), down });
        v
    }

    /// Positive `dy` is up and positive `dx` is left (the Mac's scroll sense); a step for about 40 pixels, 1 to 20 a call.
    pub fn wheel(&self, dx: i32, dy: i32) -> Vec<Call> {
        let mut v = Vec::new();
        for (amount, axis) in [(dy, AXIS_VERTICAL), (dx, AXIS_HORIZONTAL)] {
            if amount == 0 {
                continue;
            }
            let steps = (amount.unsigned_abs() / 40).clamp(1, 20) as i32;
            v.push(Call::AxisDiscrete { axis, steps: if amount > 0 { -steps } else { steps } });
        }
        v
    }

    pub fn key(&mut self, code: u16, down: bool, flags: Modifiers) -> Result<Vec<Call>, String> {
        let key = keymap::mac_to_evdev(code).map(i32::from).ok_or_else(|| format!("no key for code {code}"))?;
        let mut v = Vec::new();
        if down {
            let mut autos = Vec::new();
            for m in flags.members() {
                let mk = i32::from(keymap::modifier_to_evdev(m));
                if mk != key && !self.pressed.contains(&mk) {
                    v.push(Call::Key { code: mk, down: true });
                    self.pressed.insert(mk);
                    autos.push(mk);
                }
            }
            v.push(Call::Key { code: key, down: true });
            self.pressed.insert(key);
            if !autos.is_empty() {
                self.auto_mods.insert(code, autos);
            }
        } else {
            v.push(Call::Key { code: key, down: false });
            self.pressed.remove(&key);
            for mk in self.auto_mods.remove(&code).unwrap_or_default() {
                v.push(Call::Key { code: mk, down: false });
                self.pressed.remove(&mk);
            }
        }
        Ok(v)
    }

    pub fn text(&self, text: &str) -> Vec<Call> {
        let mut v = Vec::new();
        for ch in text.chars() {
            let ks = keysym_for(ch);
            if ks == 0 {
                continue;
            }
            v.push(Call::Keysym { sym: ks as i32, down: true });
            v.push(Call::Keysym { sym: ks as i32, down: false });
        }
        v
    }

    /// Every key still down, released.
    pub fn release_all(&mut self) -> Vec<Call> {
        self.auto_mods.clear();
        std::mem::take(&mut self.pressed).into_iter().map(|code| Call::Key { code, down: false }).collect()
    }
}

/// The session the person allowed, for the Notify* calls.
pub struct Remote {
    pub conn: zbus::blocking::Connection,
    pub session: OwnedObjectPath,
    pub node: u32,
    /// The devices allowed (keyboard 1, pointer 2).
    pub devices: u32,
}

impl Remote {
    pub fn send(&self, c: &Call) -> Result<(), String> {
        use super::portal::{DEST, PATH, REMOTE};
        let o: HashMap<&str, Value> = HashMap::new();
        let s = &self.session;
        let r = match *c {
            Call::Motion { x, y } => self.conn.call_method(Some(DEST), PATH, Some(REMOTE), "NotifyPointerMotionAbsolute", &(s, o, self.node, x, y)),
            Call::Button { code, down } => self.conn.call_method(Some(DEST), PATH, Some(REMOTE), "NotifyPointerButton", &(s, o, code, u32::from(down))),
            Call::AxisDiscrete { axis, steps } => self.conn.call_method(Some(DEST), PATH, Some(REMOTE), "NotifyPointerAxisDiscrete", &(s, o, axis, steps)),
            Call::Key { code, down } => self.conn.call_method(Some(DEST), PATH, Some(REMOTE), "NotifyKeyboardKeycode", &(s, o, code, u32::from(down))),
            Call::Keysym { sym, down } => self.conn.call_method(Some(DEST), PATH, Some(REMOTE), "NotifyKeyboardKeysym", &(s, o, sym, u32::from(down))),
        };
        r.map(|_| ()).map_err(|e| super::lines::input_not_sent(&e.to_string()))
    }
}

/// What the stream worker shares with the input side: the allowed session once there is one, and the stream's size.
#[derive(Default)]
pub struct Link {
    pub remote: Option<Remote>,
    pub size: (u32, u32),
    /// The session started and its first picture came: whether control is offered is known from here on.
    pub started: bool,
}

/// The input backend of a Wayland watch.
pub struct PortalInput {
    link: Arc<Mutex<Link>>,
    planner: Planner,
}

impl std::fmt::Debug for PortalInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PortalInput")
    }
}

impl PortalInput {
    pub fn new(link: Arc<Mutex<Link>>, announced: (u32, u32)) -> PortalInput {
        let size = link.lock().unwrap_or_else(|e| e.into_inner()).size;
        PortalInput { link, planner: Planner::new(announced, size) }
    }

    fn run(&mut self, calls: Vec<Call>) -> Result<(), String> {
        let g = self.link.lock().unwrap_or_else(|e| e.into_inner());
        self.planner.size = (f64::from(g.size.0.max(1)), f64::from(g.size.1.max(1)));
        let Some(r) = g.remote.as_ref() else { return Err(super::lines::NO_CONTROL.to_string()) };
        for c in &calls {
            r.send(c)?;
        }
        Ok(())
    }

    /// Lets go of every key held.
    pub fn release_everything(&mut self) {
        let calls = self.planner.release_all();
        let _ = self.run(calls);
    }
}

impl InputBackend for PortalInput {
    fn pointer_move(&mut self, x: f64, y: f64, _drag: Option<Button>) -> Result<(), String> {
        let c = self.planner.motion(x, y);
        self.run(c)
    }
    fn button(&mut self, button: Button, down: bool, x: f64, y: f64, _clicks: u8) -> Result<(), String> {
        let c = self.planner.button(button, down, x, y);
        self.run(c)
    }
    fn wheel(&mut self, dx: i32, dy: i32) -> Result<(), String> {
        let c = self.planner.wheel(dx, dy);
        self.run(c)
    }
    fn key(&mut self, code: u16, down: bool, flags: Modifiers) -> Result<(), String> {
        let c = self.planner.key(code, down, flags)?;
        self.run(c)
    }
    fn text(&mut self, text: &str) -> Result<(), String> {
        let c = self.planner.text(text);
        self.run(c)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use moss_screen_core::input::Modifier;

    #[test]
    fn points_are_scaled_from_the_listed_display_to_the_stream() {
        let p = Planner::new((1920, 1080), (2560, 1440));
        assert_eq!(p.motion(960.0, 540.0), vec![Call::Motion { x: 1280.0, y: 720.0 }]);
        assert_eq!(p.motion(5000.0, -3.0), vec![Call::Motion { x: 2559.0, y: 0.0 }]);
        let same = Planner::new((1280, 720), (1280, 720));
        assert_eq!(same.motion(321.0, 234.0), vec![Call::Motion { x: 321.0, y: 234.0 }]);
    }

    #[test]
    fn buttons_are_evdev_btn_codes_after_a_move() {
        let p = Planner::new((100, 100), (100, 100));
        assert_eq!(p.button(Button::Left, true, 10.0, 20.0), vec![Call::Motion { x: 10.0, y: 20.0 }, Call::Button { code: 0x110, down: true }]);
        assert_eq!(p.button(Button::Right, false, 10.0, 20.0)[1], Call::Button { code: 0x111, down: false });
        assert_eq!(p.button(Button::Middle, true, 0.0, 0.0)[1], Call::Button { code: 0x112, down: true });
    }

    #[test]
    fn the_wheel_is_discrete_steps_down_and_right_positive() {
        let p = Planner::default();
        assert_eq!(p.wheel(0, 120), vec![Call::AxisDiscrete { axis: 0, steps: -3 }]);
        assert_eq!(p.wheel(0, -10), vec![Call::AxisDiscrete { axis: 0, steps: 1 }]);
        assert_eq!(p.wheel(80, 0), vec![Call::AxisDiscrete { axis: 1, steps: -2 }]);
        assert_eq!(p.wheel(0, 100_000), vec![Call::AxisDiscrete { axis: 0, steps: -20 }]);
        assert!(p.wheel(0, 0).is_empty());
    }

    #[test]
    fn keys_are_plain_evdev_with_their_modifiers_pressed_and_let_go() {
        let mut p = Planner::default();
        // kVK_ANSI_A (0) is KEY_A (30); Command is Super (KEY_LEFTMETA 125).
        let down = p.key(0, true, Modifiers::NONE.with(Modifier::Command)).unwrap();
        assert_eq!(down, vec![Call::Key { code: 125, down: true }, Call::Key { code: 30, down: true }]);
        let up = p.key(0, false, Modifiers::NONE.with(Modifier::Command)).unwrap();
        assert_eq!(up, vec![Call::Key { code: 30, down: false }, Call::Key { code: 125, down: false }]);
        assert!(p.key(0xfff0, true, Modifiers::NONE).is_err());
    }

    #[test]
    fn release_all_lets_go_of_what_is_held() {
        let mut p = Planner::default();
        p.key(56, true, Modifiers::NONE).unwrap(); // kVK_Shift
        p.key(0, true, Modifiers::NONE).unwrap();
        let mut r = p.release_all();
        r.sort_by_key(|c| if let Call::Key { code, .. } = c { *code } else { 0 });
        assert_eq!(r, vec![Call::Key { code: 30, down: false }, Call::Key { code: 42, down: false }]);
        assert!(p.release_all().is_empty());
    }

    #[test]
    fn text_is_keysyms_down_and_up() {
        let p = Planner::default();
        assert_eq!(p.text("aé\u{1}"), vec![
            Call::Keysym { sym: 0x61, down: true }, Call::Keysym { sym: 0x61, down: false },
            Call::Keysym { sym: 0xe9, down: true }, Call::Keysym { sym: 0xe9, down: false },
        ]);
    }
}
