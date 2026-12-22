//! MOSS's Quiet parts, one file for every editor (vendor/craft/README.md): where the bar, the cards, the
//! zoom row and the selection's bubble sit on a canvas that fills its panel, and how they are painted. The
//! measures are those of the page the style was picked from. Plain egui: an editor passes its own colours
//! and ids, so the same file builds at every egui revision the editors pin. The name, undo, options and
//! the black button above the canvas are the panel's own (plugins/creative/client/quiet.tsx).
#![allow(dead_code)]

use std::cell::{Cell, RefCell};

use egui::{Color32, CornerRadius, Id, Painter, Rect, Response, Sense, Shadow, Stroke, StrokeKind, Ui, pos2, vec2};

/// Between the canvas's edge and what rests on it, and between two of those.
pub const GAP: f32 = 10.0;
/// A button in the bar or the bubble, its corners, and the gap between two.
pub const CELL: f32 = 30.0;
pub const CELL_R: u8 = 8;
pub const CELL_GAP: f32 = 2.0;
/// The mark in a button.
pub const MARK: f32 = 18.0;
/// The bar: its height, the room at its ends, its corners, and what a divider takes.
pub const BAR: f32 = 46.0;
pub const BAR_PAD: f32 = 8.0;
pub const BAR_R: u8 = 18;
pub const DIVIDER: f32 = 11.0;
/// The bubble's room around its buttons.
pub const BUBBLE_PAD: f32 = 5.0;
pub const CARD_R: u8 = 12;
/// A card in a narrow panel is a sheet from below.
pub const SHEET_R: u8 = 14;
/// Room inside a card.
pub const CARD_PAD: f32 = 12.0;
/// The strip at the top with the name and the black button, and the row at the bottom left.
pub const TOP: f32 = 52.0;
pub const FOOT: f32 = 42.0;
/// Panels narrower than this show one card at a time, from below.
pub const NARROW: f32 = 760.0;
pub const LEFT_W: f32 = 218.0;
pub const RIGHT_W: f32 = 240.0;

/// The colours the parts are painted with.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Look {
    pub dark: bool,
    pub card: Color32,
    pub hover: Color32,
    pub selected: Color32,
    pub line: Color32,
}

/// Which cards are open.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Open {
    pub left: bool,
    pub right: bool,
}

thread_local! {
    static OPEN: Cell<Open> = const { Cell::new(Open { left: false, right: false }) };
    /// The cards as last settled: which of two is the newer.
    static WAS: Cell<Open> = const { Cell::new(Open { left: false, right: false }) };
    /// The height of the card along the bottom (a timeline); 0 without one.
    static DOCK: Cell<f32> = const { Cell::new(0.0) };
    static ASKED: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    /// The page behind the parts is dark: a shadow for a dark page is a smudge on a light one.
    static DARK_PAGE: Cell<bool> = const { Cell::new(false) };
    /// The parts were drawn since the panel last heard ([`told`]).
    static DRAWN: Cell<bool> = const { Cell::new(false) };
    static TOLD: RefCell<String> = const { RefCell::new(String::new()) };
}

pub fn open() -> Open {
    OPEN.get()
}

pub fn set_left(on: bool) {
    OPEN.set(Open { left: on, ..OPEN.get() });
}

pub fn set_right(on: bool) {
    OPEN.set(Open { right: on, ..OPEN.get() });
}

/// Once a frame, before the cards draw: a narrow panel has room for one, the one opened last.
pub fn settle(narrow: bool) -> Open {
    let mut now = OPEN.get();
    if narrow && now.left && now.right {
        if WAS.get().left { now.left = false } else { now.right = false }
    }
    OPEN.set(now);
    WAS.set(now);
    now
}

pub fn dock() -> f32 {
    DOCK.get()
}

pub fn set_dock(height: f32) {
    DOCK.set(height.max(0.0));
}

/// What the panel around the canvas asked for (a button in its top strip, a line of the name's menu).
pub fn ask(what: String) {
    ASKED.with_borrow_mut(|q| {
        if q.len() < 32 {
            q.push(what)
        }
    });
}

pub fn asked() -> Vec<String> {
    ASKED.take()
}

/// What the panel around the canvas shows: the open cards, the ink that reads on the page behind the strip, whether
/// something undone can be done again, and the server a link online would put the file on (empty without one).
/// Whether it changed (the page hears of it with the next frame).
pub fn tell(page: Color32, redo: bool, online: &str) -> bool {
    DARK_PAGE.set(reads_light(page));
    DRAWN.set(true);
    let o = OPEN.get();
    let host: String = online.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':')).take(80).collect();
    let ink = if reads_light(page) { "light" } else { "dark" };
    let state = format!(r#"{{"left":{},"right":{},"ink":"{ink}","redo":{redo},"online":"{host}"}}"#, o.left, o.right);
    TOLD.with_borrow_mut(|t| {
        let new = *t != state;
        if new {
            *t = state;
        }
        new
    })
}

/// What to say to the panel after a frame. A frame without the parts (a presentation, the interface hidden) has no
/// strip over it either.
pub fn told() -> String {
    if DRAWN.replace(false) { TOLD.with_borrow(Clone::clone) } else { r#"{"away":true}"#.into() }
}

/// Whether light ink reads better than dark on `c`.
pub fn reads_light(c: Color32) -> bool {
    let lin = |v: u8| {
        let v = f32::from(v) / 255.0;
        if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
    };
    0.2126 * lin(c.r()) + 0.7152 * lin(c.g()) + 0.0722 * lin(c.b()) < 0.179
}

/// The quieter ink for what is written straight on the page `c`.
pub fn ink_on(c: Color32) -> Color32 {
    if reads_light(c) { Color32::from_gray(0xA0) } else { Color32::from_gray(0x6B) }
}

/// Where things rest on a canvas.
#[derive(Clone, Copy, Debug)]
pub struct Places {
    pub canvas: Rect,
}

impl Places {
    pub fn new(canvas: Rect) -> Self {
        Self { canvas }
    }

    pub fn narrow(&self) -> bool {
        self.canvas.width() < NARROW
    }

    /// The widest the bar may be.
    pub fn room(&self) -> f32 {
        (self.canvas.width() - 2.0 * GAP).max(0.0)
    }

    pub fn bar(&self, width: f32) -> Rect {
        let below = if dock() > 0.0 { dock() } else { FOOT };
        let max = self.canvas.max.y - GAP - below - GAP;
        Rect::from_center_size(pos2(self.canvas.center().x, max - BAR / 2.0), vec2(width.min(self.room()), BAR))
    }

    /// The row at the bottom left.
    pub fn foot(&self, width: f32) -> Rect {
        Rect::from_min_size(pos2(self.canvas.min.x + GAP, self.canvas.max.y - GAP - FOOT), vec2(width, FOOT))
    }

    /// The card along the bottom.
    pub fn docked(&self) -> Rect {
        let c = self.canvas;
        Rect::from_min_max(pos2(c.min.x + GAP, c.max.y - GAP - dock()), pos2(c.max.x - GAP, c.max.y - GAP))
    }

    /// The tallest a card at the side may be, or a sheet.
    pub fn tallest(&self) -> f32 {
        if self.narrow() { (self.canvas.height() * 0.58).max(120.0) } else { (self.bar(0.0).min.y - GAP - self.canvas.min.y - TOP - GAP).max(120.0) }
    }

    /// A card `height` high inside, at the left or the right; a sheet from below in a narrow panel.
    pub fn card(&self, left: bool, width: f32, height: f32) -> Rect {
        let (c, h) = (self.canvas, height.min(self.tallest()));
        if self.narrow() {
            return Rect::from_min_max(pos2(c.min.x + GAP, c.max.y - GAP - h), pos2(c.max.x - GAP, c.max.y - GAP));
        }
        let x = if left { c.min.x + GAP } else { c.max.x - GAP - width };
        Rect::from_min_size(pos2(x, c.min.y + TOP + GAP), vec2(width, h))
    }

    /// The bubble of `n` buttons beside `around`, standing (`tall`) or lying: beside it where there is room,
    /// else over or under it, always clear of the strip at the top and of the bar.
    pub fn bubble(&self, around: Rect, n: usize, tall: bool) -> Rect {
        let long = n as f32 * CELL + n.saturating_sub(1) as f32 * CELL_GAP + 2.0 * BUBBLE_PAD;
        let short = CELL + 2.0 * BUBBLE_PAD;
        let c = self.canvas;
        let (top, bottom) = (c.min.y + TOP + 4.0, self.bar(0.0).min.y - GAP);
        let clamp_y = |y: f32, h: f32| y.min(bottom - h).max(top);
        let clamp_x = |x: f32, w: f32| x.min(c.max.x - GAP - w).max(c.min.x + GAP);
        if tall {
            let y = clamp_y(around.min.y - 4.0, long);
            for off in [30.0, 14.0] {
                if around.max.x + off + short <= c.max.x - GAP {
                    return Rect::from_min_size(pos2(around.max.x + off, y), vec2(short, long));
                }
            }
            for off in [30.0, 14.0] {
                if around.min.x - off - short >= c.min.x + GAP {
                    return Rect::from_min_size(pos2(around.min.x - off - short, y), vec2(short, long));
                }
            }
        }
        let x = clamp_x(around.center().x - long / 2.0, long);
        let y = if around.min.y - 14.0 - short >= top { around.min.y - 14.0 - short } else { clamp_y(around.max.y + 14.0, short) };
        Rect::from_min_size(pos2(x, y), vec2(long, short))
    }
}

/// The soft surface every part rests on: two shadows, the fill, and a rim that only shows on a like ground.
pub fn surface(p: &Painter, rect: Rect, radius: u8, look: &Look) {
    let r = CornerRadius::same(radius);
    let (far, near) = if look.dark && DARK_PAGE.get() { (136, 102) } else { (30, 20) };
    for (y, blur, a) in [(10, 30, far), (2, 8, near)] {
        p.add(Shadow { offset: [0, y], blur, spread: 0, color: Color32::from_rgba_unmultiplied(0x0E, 0x0E, 0x11, a) }.as_shape(rect, r));
    }
    p.rect_filled(rect, r, look.card);
    let rim = if look.dark { Color32::from_white_alpha(20) } else { Color32::from_black_alpha(13) };
    p.rect_stroke(rect, r, Stroke::new(1.0, rim), StrokeKind::Inside);
}

/// A button: grey while it is on, lighter under the pointer. The caller names it and paints its mark in
/// [`mark_rect`].
pub fn cell(ui: &Ui, rect: Rect, id: Id, on: bool, look: &Look) -> Response {
    let resp = ui.interact(rect, id, Sense::click());
    if on || resp.is_pointer_button_down_on() {
        ui.painter().rect_filled(rect, CornerRadius::same(CELL_R), look.selected);
    } else if resp.hovered() || resp.has_focus() {
        ui.painter().rect_filled(rect, CornerRadius::same(CELL_R), look.hover);
    }
    resp
}

pub fn mark_rect(rect: Rect) -> Rect {
    Rect::from_center_size(rect.center(), vec2(MARK, MARK))
}

pub fn divider(p: &Painter, x: f32, cy: f32, look: &Look) {
    p.line_segment([pos2(x + DIVIDER / 2.0, cy - 9.0), pos2(x + DIVIDER / 2.0, cy + 9.0)], Stroke::new(1.0, look.line));
}

/// The `i`th button of a bubble at `rect`.
pub fn bubble_cell(rect: Rect, i: usize) -> Rect {
    let along = BUBBLE_PAD + i as f32 * (CELL + CELL_GAP);
    let at = if rect.height() > rect.width() { vec2(BUBBLE_PAD, along) } else { vec2(along, BUBBLE_PAD) };
    Rect::from_min_size(rect.min + at, vec2(CELL, CELL))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn panel(w: f32) -> Places {
        set_dock(0.0);
        Places::new(Rect::from_min_size(pos2(0.0, 0.0), vec2(w, 698.0)))
    }

    #[test]
    fn the_parts_sit_where_the_picked_page_has_them() {
        let p = panel(1286.0);
        assert_eq!(p.bar(314.0), Rect::from_min_size(pos2(486.0, 590.0), vec2(314.0, 46.0)));
        assert_eq!(p.foot(100.0).min, pos2(10.0, 646.0));
        assert_eq!(p.card(true, LEFT_W, 210.0), Rect::from_min_size(pos2(10.0, 62.0), vec2(218.0, 210.0)));
        assert_eq!(p.card(false, RIGHT_W, 9999.0), Rect::from_min_size(pos2(1036.0, 62.0), vec2(240.0, 518.0)));
        let n = panel(470.0);
        let sheet = n.card(false, RIGHT_W, 9999.0);
        assert_eq!((sheet.min.x, sheet.max.x, sheet.max.y), (10.0, 460.0, 688.0));
        assert!((sheet.height() - 698.0 * 0.58).abs() < 0.01);
    }

    #[test]
    fn the_bubble_stays_between_the_strip_and_the_bar() {
        for w in [360.0, 470.0, 1286.0] {
            let p = panel(w);
            let inside = Rect::from_min_max(pos2(GAP, TOP), pos2(w - GAP, p.bar(0.0).min.y));
            for (x, y, s) in [(0.0, 0.0, 40.0), (w - 60.0, 600.0, 300.0), (w / 2.0, 300.0, 100.0), (-200.0, -200.0, 2000.0)] {
                for tall in [true, false] {
                    let b = p.bubble(Rect::from_min_size(pos2(x, y), vec2(s, s)), 5, tall);
                    assert!(inside.contains_rect(b), "{b:?} in {inside:?} for {x},{y} {s} at {w}");
                }
            }
        }
    }

    #[test]
    fn the_panel_is_told_what_shows_what_can_be_redone_and_where_a_link_would_go() {
        set_left(false);
        set_right(true);
        assert!(tell(Color32::WHITE, true, "share.example"));
        assert_eq!(told(), r#"{"left":false,"right":true,"ink":"dark","redo":true,"online":"share.example"}"#);
        assert!(!tell(Color32::WHITE, true, "share.example"), "the same is not said twice");
        assert!(tell(Color32::BLACK, false, ""));
        assert_eq!(told(), r#"{"left":false,"right":true,"ink":"light","redo":false,"online":""}"#);
        assert_eq!(told(), r#"{"away":true}"#, "a frame that drew none of it");
    }

    #[test]
    fn a_narrow_panel_keeps_the_card_opened_last() {
        set_left(true);
        set_right(false);
        settle(true);
        set_right(true);
        assert_eq!(settle(true), Open { left: false, right: true });
        set_left(true);
        assert_eq!(settle(true), Open { left: true, right: false });
        set_right(true);
        assert_eq!(settle(false), Open { left: true, right: true });
    }
}
