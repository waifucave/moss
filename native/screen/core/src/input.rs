//! The `input` kinds, their validation, and the pure part of an input injector: which buttons and keys are held, and
//! what is released when the control stream ends. The operating system's own injection stays out: a helper implements
//! `InputBackend`. Coordinates are global display points, top-left origin. Key codes are the protocol's (macOS
//! `kVK_*`); the backend maps them (see `keymap`).
//!
//! The kinds, as the engine sends them:
//!
//! ```text
//! {"op":"input","kind":"move","x":,"y":}
//! {"op":"input","kind":"down"|"up","button":"left"|"right"|"middle","x":,"y":,"clicks":1}
//! {"op":"input","kind":"wheel","dx":,"dy":}
//! {"op":"input","kind":"keyDown"|"keyUp","code":,"flags":["shift","control","option","command"]}
//! {"op":"input","kind":"text","text":"…"}
//! ```

use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

/// The largest coordinate magnitude an input may carry (the protocol's).
pub const POINT_MAX: f64 = 1_000_000.0;
/// The largest wheel delta magnitude, in pixels.
pub const WHEEL_MAX: f64 = 100_000.0;
/// The most a `text` input carries, in UTF-16 code units.
pub const TEXT_MAX_UNITS: usize = 1024;

/// Ordered as their names are: left, middle, right.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Button {
    Left,
    Middle,
    Right,
}

impl Button {
    pub fn name(self) -> &'static str {
        match self {
            Button::Left => "left",
            Button::Middle => "middle",
            Button::Right => "right",
        }
    }

    pub fn from_name(name: &str) -> Option<Button> {
        match name {
            "left" => Some(Button::Left),
            "middle" => Some(Button::Middle),
            "right" => Some(Button::Right),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Modifier {
    Shift,
    Control,
    Option,
    Command,
}

impl Modifier {
    pub const ALL: [Modifier; 4] = [Modifier::Shift, Modifier::Control, Modifier::Option, Modifier::Command];

    pub fn name(self) -> &'static str {
        match self {
            Modifier::Shift => "shift",
            Modifier::Control => "control",
            Modifier::Option => "option",
            Modifier::Command => "command",
        }
    }

    pub fn from_name(name: &str) -> Option<Modifier> {
        Modifier::ALL.into_iter().find(|m| m.name() == name)
    }

    fn bit(self) -> u8 {
        match self {
            Modifier::Shift => 1,
            Modifier::Control => 2,
            Modifier::Option => 4,
            Modifier::Command => 8,
        }
    }
}

/// A set of held modifiers.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Modifiers(u8);

impl Modifiers {
    pub const NONE: Modifiers = Modifiers(0);

    pub fn with(mut self, m: Modifier) -> Self {
        self.0 |= m.bit();
        self
    }

    pub fn contains(self, m: Modifier) -> bool {
        self.0 & m.bit() != 0
    }

    pub fn is_empty(self) -> bool {
        self.0 == 0
    }

    /// The members, in the order shift, control, option, command.
    pub fn members(self) -> Vec<Modifier> {
        Modifier::ALL.into_iter().filter(|m| self.contains(*m)).collect()
    }

    /// From names; a name that is not one of the four is dropped.
    pub fn from_names<'a>(names: impl IntoIterator<Item = &'a str>) -> Modifiers {
        names.into_iter().filter_map(Modifier::from_name).fold(Modifiers::NONE, Modifiers::with)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Input {
    Move { x: f64, y: f64 },
    /// A position left out means where the pointer last was.
    Down { button: Button, x: Option<f64>, y: Option<f64>, clicks: u8 },
    Up { button: Button, x: Option<f64>, y: Option<f64>, clicks: u8 },
    Wheel { dx: i32, dy: i32 },
    KeyDown { code: u16, flags: Modifiers },
    KeyUp { code: u16, flags: Modifiers },
    Text { text: String },
}

fn number(m: &Map<String, Value>, key: &str) -> Option<f64> {
    m.get(key).and_then(Value::as_f64)
}

fn point(m: &Map<String, Value>, key: &str) -> Result<Option<f64>, String> {
    match number(m, key) {
        None => Ok(None),
        Some(v) if v.abs() <= POINT_MAX => Ok(Some(v)),
        Some(_) => Err(format!("{key} is out of range")),
    }
}

/// One `input` message (its object, `op` and all). The error is the reason, as the helper reports it.
pub fn parse_input(m: &Map<String, Value>) -> Result<Input, String> {
    let kind = m.get("kind").and_then(Value::as_str).ok_or_else(|| "input needs a kind".to_string())?;
    match kind {
        "move" => match (point(m, "x")?, point(m, "y")?) {
            (Some(x), Some(y)) => Ok(Input::Move { x, y }),
            _ => Err("move needs x and y".to_string()),
        },
        "down" | "up" => {
            let name = m.get("button").and_then(Value::as_str).unwrap_or("left");
            let button = Button::from_name(name).ok_or_else(|| format!("unknown button {name}"))?;
            let (x, y) = (point(m, "x")?, point(m, "y")?);
            let clicks = number(m, "clicks").unwrap_or(1.0).clamp(1.0, 3.0) as u8;
            if kind == "down" {
                Ok(Input::Down { button, x, y, clicks })
            } else {
                Ok(Input::Up { button, x, y, clicks })
            }
        }
        "wheel" => {
            let dx = number(m, "dx").unwrap_or(0.0);
            let dy = number(m, "dy").unwrap_or(0.0);
            if dx.abs() > WHEEL_MAX || dy.abs() > WHEEL_MAX {
                return Err("wheel is out of range".to_string());
            }
            Ok(Input::Wheel { dx: dx as i32, dy: dy as i32 })
        }
        "keyDown" | "keyUp" => {
            let code = number(m, "code").ok_or_else(|| "key needs a code".to_string())?;
            if !(0.0..=65535.0).contains(&code) {
                return Err("key code is out of range".to_string());
            }
            let flags = match m.get("flags").and_then(Value::as_array) {
                Some(list) => Modifiers::from_names(list.iter().filter_map(Value::as_str)),
                None => Modifiers::NONE,
            };
            let code = code as u16;
            if kind == "keyDown" {
                Ok(Input::KeyDown { code, flags })
            } else {
                Ok(Input::KeyUp { code, flags })
            }
        }
        "text" => {
            let text = m.get("text").and_then(Value::as_str).filter(|t| !t.is_empty()).ok_or_else(|| "text needs text".to_string())?;
            if text.encode_utf16().count() > TEXT_MAX_UNITS {
                return Err("text is too long".to_string());
            }
            Ok(Input::Text { text: text.to_string() })
        }
        other => Err(format!("unknown input kind {other}")),
    }
}

/// Splits text into pieces of at most `max_units` UTF-16 code units without cutting a surrogate pair (a backend that types
/// Unicode in small pieces uses 16).
pub fn utf16_chunks(text: &str, max_units: usize) -> Vec<Vec<u16>> {
    let mut out: Vec<Vec<u16>> = Vec::new();
    let mut cur: Vec<u16> = Vec::new();
    for ch in text.chars() {
        let mut buf = [0u16; 2];
        let units = ch.encode_utf16(&mut buf);
        if !cur.is_empty() && cur.len() + units.len() > max_units {
            out.push(std::mem::take(&mut cur));
        }
        cur.extend_from_slice(units);
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// What an operating system's input injection does for a helper. Each call returns the reason it could not be made.
pub trait InputBackend {
    /// The pointer moves; a button held makes it a drag of that button.
    fn pointer_move(&mut self, x: f64, y: f64, drag: Option<Button>) -> Result<(), String>;
    fn button(&mut self, button: Button, down: bool, x: f64, y: f64, clicks: u8) -> Result<(), String>;
    fn wheel(&mut self, dx: i32, dy: i32) -> Result<(), String>;
    /// `code` is the protocol's key code; a code the backend has no key for is refused with a reason.
    fn key(&mut self, code: u16, down: bool, flags: Modifiers) -> Result<(), String>;
    fn text(&mut self, text: &str) -> Result<(), String>;
}

/// The held state over a backend. A button or key counts as held only once the backend accepted its press, and is let go
/// of whatever the backend says to its release.
#[derive(Debug)]
pub struct Injector<B: InputBackend> {
    backend: B,
    held_buttons: BTreeSet<Button>,
    held_keys: BTreeMap<u16, Modifiers>,
    last_point: (f64, f64),
}

impl<B: InputBackend> Injector<B> {
    pub fn new(backend: B) -> Self {
        Injector { backend, held_buttons: BTreeSet::new(), held_keys: BTreeMap::new(), last_point: (0.0, 0.0) }
    }

    pub fn backend(&self) -> &B {
        &self.backend
    }

    pub fn backend_mut(&mut self) -> &mut B {
        &mut self.backend
    }

    /// Makes one input. Ok when it worked, otherwise the reason it did not.
    pub fn handle(&mut self, input: &Input) -> Result<(), String> {
        match input {
            Input::Move { x, y } => {
                self.last_point = (*x, *y);
                let drag = [Button::Left, Button::Right, Button::Middle].into_iter().find(|b| self.held_buttons.contains(b));
                self.backend.pointer_move(*x, *y, drag)
            }
            Input::Down { button, x, y, clicks } | Input::Up { button, x, y, clicks } => {
                let down = matches!(input, Input::Down { .. });
                let p = (x.unwrap_or(self.last_point.0), y.unwrap_or(self.last_point.1));
                self.last_point = p;
                let result = self.backend.button(*button, down, p.0, p.1, *clicks);
                if !down {
                    self.held_buttons.remove(button);
                } else if result.is_ok() {
                    self.held_buttons.insert(*button);
                }
                result
            }
            Input::Wheel { dx, dy } => self.backend.wheel(*dx, *dy),
            Input::KeyDown { code, flags } => {
                let result = self.backend.key(*code, true, *flags);
                if result.is_ok() {
                    self.held_keys.insert(*code, *flags);
                }
                result
            }
            Input::KeyUp { code, flags } => {
                self.held_keys.remove(code);
                self.backend.key(*code, false, *flags)
            }
            Input::Text { text } => self.backend.text(text),
        }
    }

    /// What is held down by what this injector made: buttons (by name order) and keys (by code).
    pub fn held(&self) -> (Vec<Button>, Vec<u16>) {
        (self.held_buttons.iter().copied().collect(), self.held_keys.keys().copied().collect())
    }

    /// Lets go of everything held: the engine that held it is gone (its stream ended, or it died), and a button or key
    /// held for a person who is no longer there would otherwise stay down. Buttons go up where the pointer last was, keys
    /// with the modifiers they were pressed with. Returns the reasons any release could not be made.
    pub fn release_all(&mut self) -> Vec<String> {
        let buttons: Vec<Button> = self.held_buttons.iter().copied().collect();
        let keys: Vec<(u16, Modifiers)> = self.held_keys.iter().map(|(k, f)| (*k, *f)).collect();
        let mut failed = Vec::new();
        for button in buttons {
            let up = Input::Up { button, x: None, y: None, clicks: 1 };
            if let Err(why) = self.handle(&up) {
                failed.push(why);
            }
        }
        for (code, flags) in keys {
            if let Err(why) = self.handle(&Input::KeyUp { code, flags }) {
                failed.push(why);
            }
        }
        failed
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[derive(Debug, PartialEq)]
    enum Ev {
        Move(f64, f64, Option<Button>),
        Button(Button, bool, f64, f64, u8),
        Wheel(i32, i32),
        Key(u16, bool, Modifiers),
        Text(String),
    }

    #[derive(Default)]
    struct Rec {
        seen: Vec<Ev>,
        /// Key codes the backend has no key for.
        refuse: Vec<u16>,
    }

    impl InputBackend for Rec {
        fn pointer_move(&mut self, x: f64, y: f64, drag: Option<Button>) -> Result<(), String> {
            self.seen.push(Ev::Move(x, y, drag));
            Ok(())
        }
        fn button(&mut self, b: Button, down: bool, x: f64, y: f64, clicks: u8) -> Result<(), String> {
            self.seen.push(Ev::Button(b, down, x, y, clicks));
            Ok(())
        }
        fn wheel(&mut self, dx: i32, dy: i32) -> Result<(), String> {
            self.seen.push(Ev::Wheel(dx, dy));
            Ok(())
        }
        fn key(&mut self, code: u16, down: bool, flags: Modifiers) -> Result<(), String> {
            if self.refuse.contains(&code) {
                return Err(format!("no key for code {code}"));
            }
            self.seen.push(Ev::Key(code, down, flags));
            Ok(())
        }
        fn text(&mut self, text: &str) -> Result<(), String> {
            self.seen.push(Ev::Text(text.to_string()));
            Ok(())
        }
    }

    fn parse(v: Value) -> Result<Input, String> {
        parse_input(v.as_object().unwrap())
    }

    fn handle(inj: &mut Injector<Rec>, v: Value) -> Result<(), String> {
        let input = parse(v)?;
        inj.handle(&input)
    }

    #[test]
    fn release_all_lets_go_of_a_held_button_and_key_and_posts_their_ups() {
        let mut inj = Injector::new(Rec::default());
        assert_eq!(handle(&mut inj, json!({"kind": "down", "button": "left", "x": 10.0, "y": 20.0})), Ok(()));
        assert_eq!(handle(&mut inj, json!({"kind": "keyDown", "code": 0, "flags": ["shift"]})), Ok(()));
        assert_eq!(handle(&mut inj, json!({"kind": "keyDown", "code": 8})), Ok(()));
        assert_eq!(handle(&mut inj, json!({"kind": "keyUp", "code": 8})), Ok(()));
        assert_eq!(inj.held(), (vec![Button::Left], vec![0]));
        inj.backend_mut().seen.clear();
        assert!(inj.release_all().is_empty());
        assert_eq!(
            inj.backend().seen,
            vec![Ev::Button(Button::Left, false, 10.0, 20.0, 1), Ev::Key(0, false, Modifiers::NONE.with(Modifier::Shift))]
        );
        assert_eq!(inj.held(), (vec![], vec![]));
        // Nothing is held now: a second release posts nothing.
        inj.backend_mut().seen.clear();
        assert!(inj.release_all().is_empty());
        assert!(inj.backend().seen.is_empty());
    }

    #[test]
    fn a_held_modifier_key_is_let_go_of_too() {
        let mut inj = Injector::new(Rec::default());
        assert_eq!(handle(&mut inj, json!({"kind": "keyDown", "code": 55, "flags": ["command"]})), Ok(()));
        assert_eq!(inj.held().1, vec![55]);
        inj.backend_mut().seen.clear();
        assert!(inj.release_all().is_empty());
        assert!(inj.held().1.is_empty());
        assert_eq!(inj.backend().seen.len(), 1, "its release was handed on once");
        assert!(matches!(inj.backend().seen[0], Ev::Key(55, false, _)));
    }

    #[test]
    fn a_right_button_is_released_where_it_was_pressed() {
        let mut inj = Injector::new(Rec::default());
        assert_eq!(handle(&mut inj, json!({"kind": "down", "button": "right", "x": 33.0, "y": 44.0})), Ok(()));
        inj.backend_mut().seen.clear();
        inj.release_all();
        assert_eq!(inj.backend().seen, vec![Ev::Button(Button::Right, false, 33.0, 44.0, 1)]);
    }

    #[test]
    fn buttons_are_released_in_name_order_and_a_move_drags_the_first_held() {
        let mut inj = Injector::new(Rec::default());
        for b in ["right", "left", "middle"] {
            assert_eq!(handle(&mut inj, json!({"kind": "down", "button": b, "x": 1.0, "y": 2.0})), Ok(()));
        }
        assert_eq!(inj.held().0, vec![Button::Left, Button::Middle, Button::Right]);
        assert_eq!(handle(&mut inj, json!({"kind": "move", "x": 5.0, "y": 6.0})), Ok(()));
        assert_eq!(inj.backend().seen.last(), Some(&Ev::Move(5.0, 6.0, Some(Button::Left))));
        inj.backend_mut().seen.clear();
        inj.release_all();
        let order: Vec<Button> = inj.backend().seen.iter().filter_map(|e| if let Ev::Button(b, ..) = e { Some(*b) } else { None }).collect();
        assert_eq!(order, vec![Button::Left, Button::Middle, Button::Right]);
        // The release is at the last point.
        assert_eq!(inj.backend().seen[0], Ev::Button(Button::Left, false, 5.0, 6.0, 1));
    }

    #[test]
    fn a_key_the_backend_refuses_is_never_held() {
        let mut inj = Injector::new(Rec { refuse: vec![0x3f], ..Rec::default() });
        assert_eq!(handle(&mut inj, json!({"kind": "keyDown", "code": 0x3f})), Err("no key for code 63".to_string()));
        assert!(inj.held().1.is_empty());
    }

    #[test]
    fn a_down_without_a_position_uses_where_the_pointer_was() {
        let mut inj = Injector::new(Rec::default());
        assert_eq!(handle(&mut inj, json!({"kind": "move", "x": 7.0, "y": 8.0})), Ok(()));
        assert_eq!(handle(&mut inj, json!({"kind": "down"})), Ok(()));
        assert_eq!(inj.backend().seen.last(), Some(&Ev::Button(Button::Left, true, 7.0, 8.0, 1)));
    }

    #[test]
    fn the_kinds_parse_with_swifts_defaults_and_messages() {
        assert_eq!(parse(json!({"kind": "wheel", "dx": 3.7, "dy": -4.2})), Ok(Input::Wheel { dx: 3, dy: -4 }));
        assert_eq!(parse(json!({"kind": "wheel"})), Ok(Input::Wheel { dx: 0, dy: 0 }));
        assert_eq!(
            parse(json!({"kind": "keyDown", "code": 36, "flags": ["shift", "command", "bogus", 7]})),
            Ok(Input::KeyDown { code: 36, flags: Modifiers::NONE.with(Modifier::Shift).with(Modifier::Command) })
        );
        assert_eq!(parse(json!({"kind": "up", "button": "middle", "x": 1, "y": 2, "clicks": 9})), Ok(Input::Up { button: Button::Middle, x: Some(1.0), y: Some(2.0), clicks: 3 }));
        assert_eq!(parse(json!({"kind": "text", "text": "héllo 😀"})), Ok(Input::Text { text: "héllo 😀".to_string() }));
        assert_eq!(parse(json!({})), Err("input needs a kind".to_string()));
        assert_eq!(parse(json!({"kind": "move", "x": 1})), Err("move needs x and y".to_string()));
        assert_eq!(parse(json!({"kind": "keyUp"})), Err("key needs a code".to_string()));
        assert_eq!(parse(json!({"kind": "text"})), Err("text needs text".to_string()));
        assert_eq!(parse(json!({"kind": "down", "button": "x"})), Err("unknown button x".to_string()));
        assert_eq!(parse(json!({"kind": "zoom"})), Err("unknown input kind zoom".to_string()));
    }

    #[test]
    fn values_out_of_the_protocols_ranges_are_refused() {
        assert!(parse(json!({"kind": "move", "x": 1_000_001, "y": 0})).is_err());
        assert!(parse(json!({"kind": "move", "x": 0, "y": -1_000_001})).is_err());
        assert!(parse(json!({"kind": "move", "x": 1_000_000, "y": -1_000_000})).is_ok());
        assert!(parse(json!({"kind": "wheel", "dx": 100_001, "dy": 0})).is_err());
        assert!(parse(json!({"kind": "keyDown", "code": 65536})).is_err());
        assert!(parse(json!({"kind": "keyDown", "code": -1})).is_err());
        assert!(parse(json!({"kind": "keyDown", "code": 65535})).is_ok());
        let long = "a".repeat(TEXT_MAX_UNITS + 1);
        assert!(parse(json!({"kind": "text", "text": long})).is_err());
        let ok = "a".repeat(TEXT_MAX_UNITS);
        assert!(parse(json!({"kind": "text", "text": ok})).is_ok());
        // Two emoji are four units: 513 of them are 1026.
        let emoji = "😀".repeat(513);
        assert!(parse(json!({"kind": "text", "text": emoji})).is_err());
    }

    #[test]
    fn text_is_cut_into_pieces_without_splitting_a_pair() {
        let chunks = utf16_chunks("abc😀def", 4);
        assert_eq!(chunks.iter().map(Vec::len).collect::<Vec<_>>(), vec![3, 4, 1]);
        for c in &chunks {
            assert!(String::from_utf16(c).is_ok());
        }
        assert_eq!(chunks.concat(), "abc😀def".encode_utf16().collect::<Vec<_>>());
        assert!(utf16_chunks("", 16).is_empty());
    }
}
