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

/// MOSS's colours, for an editor that has no theme of its own to give them to. The host sends them with every change.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Palette {
    pub dark: bool,
    /// Behind the page, and the cards on it.
    pub ground: Color32,
    pub card: Color32,
    pub field: Color32,
    pub hover: Color32,
    pub selected: Color32,
    pub line: Color32,
    pub text: Color32,
    pub muted: Color32,
    pub faint: Color32,
    /// The one accent: near black, near white in the dark, and what is written on it.
    pub strong: Color32,
    pub on_strong: Color32,
    pub danger: Color32,
}

impl Palette {
    /// The base theme's own, until the host has spoken.
    pub fn base(dark: bool) -> Self {
        let g = Color32::from_gray;
        if dark {
            Palette {
                dark,
                ground: g(0x19),
                card: g(0x24),
                field: g(0x2A),
                hover: g(0x2A),
                selected: g(0x3D),
                line: g(0x37),
                text: g(0xED),
                muted: g(0xA0),
                faint: g(0x7A),
                strong: g(0xF2),
                on_strong: g(0x11),
                danger: Color32::from_rgb(0xE5, 0x6B, 0x6B),
            }
        } else {
            Palette {
                dark,
                ground: g(0xF5),
                card: g(0xFF),
                field: g(0xF0),
                hover: g(0xEF),
                selected: g(0xDF),
                line: g(0xE8),
                text: g(0x1F),
                muted: g(0x6B),
                faint: g(0x8A),
                strong: g(0x0A),
                on_strong: g(0xFF),
                danger: Color32::from_rgb(0xC9, 0x3C, 0x3C),
            }
        }
    }

    /// From the host's theme (`vendor/craft/host-theme.ts`): `pin` gives the colour of one of its names.
    pub fn of(dark: bool, pin: impl Fn(&str) -> Option<Color32>) -> Self {
        let b = Self::base(dark);
        let get = |name: &str, or: Color32| pin(name).filter(|c| c.a() == 255).unwrap_or(or);
        Palette {
            dark,
            // The quieter of the two surfaces is behind, and the cards are lighter than it in both.
            ground: get(if dark { "surface.panel" } else { "surface.background" }, b.ground),
            card: get(if dark { "surface.chrome" } else { "surface.panel" }, b.card),
            field: get("surface.control", b.field),
            hover: get("state.hover", b.hover),
            selected: get("state.selected", b.selected),
            line: get("line.control_edge", b.line),
            text: get("text.normal", b.text),
            muted: get("text.muted", b.muted),
            faint: get("text.disabled", b.faint),
            strong: get("accent.solid", b.strong),
            on_strong: get("text.on_accent", b.on_strong),
            danger: get("status.bad.fg", b.danger),
        }
    }

    pub fn look(&self) -> Look {
        Look { dark: self.dark, card: self.card, hover: self.hover, selected: self.selected, line: self.line }
    }
}

/// Which cards are open.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Open {
    pub left: bool,
    pub right: bool,
}

thread_local! {
    /// The host page asked for the Quiet parts, and its colours.
    static JAPANESE: Cell<bool> = const { Cell::new(false) };
    static HOSTED: Cell<bool> = const { Cell::new(false) };
    static PALETTE: Cell<Option<Palette>> = const { Cell::new(None) };
    static OPEN: Cell<Open> = const { Cell::new(Open { left: false, right: false }) };
    /// The cards as last settled: which of two is the newer.
    static WAS: Cell<Open> = const { Cell::new(Open { left: false, right: false }) };
    /// The height of the card along the bottom (a timeline); 0 without one.
    static DOCK: Cell<f32> = const { Cell::new(0.0) };
    static ASKED: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    /// The page behind the parts is dark: a shadow for a dark page is a smudge on a light one.
    static DARK_PAGE: Cell<bool> = const { Cell::new(false) };
    /// The work under the parts is light paper on that page ([`on_paper`]).
    static PAPER: Cell<bool> = const { Cell::new(false) };
    /// The parts were drawn since the panel last heard ([`told`]).
    static DRAWN: Cell<bool> = const { Cell::new(false) };
    static WANTED: RefCell<Vec<&'static str>> = const { RefCell::new(Vec::new()) };
    static TOLD: RefCell<String> = const { RefCell::new(String::new()) };
}

/// Whether the editor is in MOSS's panel. Everything here is for that; elsewhere it is the editor its makers drew.
pub fn hosted() -> bool {
    HOSTED.get()
}

pub fn host(on: bool) {
    HOSTED.set(on);
    if !on { JAPANESE.set(false); }
}

pub fn palette() -> Palette {
    PALETTE.get().unwrap_or_else(|| Palette::base(false))
}

pub fn set_palette(p: Palette) {
    PALETTE.set(Some(p));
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

pub fn japanese() -> bool {
    JAPANESE.get()
}

/// Local panel labels only. Callers pass filenames, document contents and command identifiers through unchanged.
pub fn caption(text: &str) -> &str {
    if !JAPANESE.get() {
        return text;
    }
    match text {
        "command `edit.undo` is not available right now: nothing to undo" | "nothing to undo" => "元に戻せる操作はありません",
        "command `edit.redo` is not available right now: nothing to redo" | "nothing to redo" => "やり直せる操作はありません",
        "Slide" => "スライド",
        "New slide" => "新しいスライド",
        "Move on" => "画面切り替え",
        "Layout" => "レイアウト",
        "None" => "なし",
        "Background…" => "背景…",
        "Color" => "色",
        "Size" => "サイズ",
        "Text" => "テキスト",
        "Bold" => "太字",
        "Italic" => "斜体",
        "Underline" => "下線",
        "Strikethrough" => "取り消し線",
        "Alignment" => "配置",
        "Line spacing" => "行間",
        "Spacing" => "行間",
        "Paragraph…" => "段落…",
        "Notes" => "ノート",
        "More" => "その他",
        "Tools" => "ツール",
        "Panels" => "パネル",
        "All panels" => "すべてのパネル",
        "All options" => "すべての設定",
        "Picture" => "画像",
        "Shapes" => "図形",
        "Table" => "表",
        "Chart" => "グラフ",
        "List" => "リスト",
        "Close" => "閉じる",
        "Home" => "ホーム",
        "Insert" => "挿入",
        "Design" => "デザイン",
        "Transitions" => "画面切り替え",
        "Animations" => "アニメーション",
        "Slide Show" => "スライドショー",
        "Review" => "校閲",
        "View" => "表示",
        "Format" => "書式",
        "Play" => "再生",
        "Pause" => "一時停止",
        "Playback and view" => "再生と表示",
        "Media" => "メディア",
        "Whole project" => "プロジェクト全体",
        "Clip" => "クリップ",
        "Graphics" => "グラフィック",
        "Track mixer" => "トラックミキサー",
        "Clip mixer" => "クリップミキサー",
        "Properties" => "プロパティ",
        "Keyframes and effects" => "キーフレームとエフェクト",
        "Sound" => "サウンド",
        "Effects" => "エフェクト",
        "Effects and presets" => "エフェクトとプリセット",
        "Markers" => "マーカー",
        "History" => "履歴",
        "Timeline" => "タイムライン",
        "Opacity" => "不透明度",
        "Warmth" => "色温度",
        "Contrast" => "コントラスト",
        "Shadows" => "シャドウ",
        "Speed" => "速度",
        "Volume" => "音量",
        "Position" => "位置",
        "Scale" => "スケール",
        "Rotation" => "回転",
        "Transition" => "トランジション",
        "Record voice" => "音声を録音",
        "Keyframe" => "キーフレーム",
        "Import" => "読み込み",
        "Export" => "書き出し",
        "Duplicate" => "複製",
        "Order" => "順序",
        "Snap" => "スナップ",
        "Select a clip first" => "先にクリップを選択してください",
        "All keyframes" => "すべてのキーフレーム",
        "All transitions and effects" => "すべてのトランジションとエフェクト",
        "Add sound…" => "音声を追加…",
        "Recording settings…" => "録音設定…",
        "Record at the playhead" => "再生ヘッドの位置から録音",
        "Video transition here" => "ここに映像のトランジションを追加",
        "Audio transition here" => "ここに音声のトランジションを追加",
        "Text to speech" => "テキスト読み上げ",
        "Delete Repeated Word" => "重複した単語を削除",
        "Ignore All" => "すべて無視",
        "Add to Dictionary" => "辞書に追加",
        "(no spelling suggestions)" => "（修正候補なし）",
        "Not on this computer, shown in a similar font" => "このフォントが見つからないため、似たフォントで表示しています",
        "Bullets" => "箇条書き",
        "Numbering" => "段落番号",
        "Align Left" => "左揃え",
        "Align Right" => "右揃え",
        "Center" => "中央揃え",
        "Justify" => "両端揃え",
        _ => text,
    }
}

/// What the panel around the canvas asked for (a button in its top strip, a line of the name's menu).
pub fn ask(what: String) {
    if what == "locale:ja" || what == "locale:en" {
        JAPANESE.set(what == "locale:ja");
        return;
    }
    ASKED.with_borrow_mut(|q| {
        if q.len() < 32 {
            q.push(what)
        }
    });
}

pub fn asked() -> Vec<String> {
    ASKED.take()
}

/// Asks the panel for something only it can do (`import`: a file from the person's computer).
pub fn want(what: &'static str) {
    WANTED.with_borrow_mut(|w| {
        if !w.contains(&what) {
            w.push(what)
        }
    });
}

pub fn wanted() -> Vec<&'static str> {
    WANTED.take()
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

/// A bar of buttons and dividers. `keep` says of each how soon it gives way in a narrow panel: 0 never, else the highest
/// first; a divider is [`GAP_ITEM`]. Where each is, or nothing for one that found no room (it belongs in More).
pub fn lay_bar(places: &Places, keep: &[u8]) -> (Rect, Vec<Option<Rect>>) {
    let mut shown: Vec<bool> = vec![true; keep.len()];
    let gaps = |shown: &[bool]| -> Vec<bool> {
        // A divider stands between two buttons, never at an end and never beside another.
        let mut after_cell = false;
        let mut out = vec![false; keep.len()];
        for i in 0..keep.len() {
            let cell = keep.get(i) != Some(&GAP_ITEM);
            if cell {
                after_cell |= shown.get(i) == Some(&true);
            } else if after_cell && (i + 1..keep.len()).any(|k| keep.get(k) != Some(&GAP_ITEM) && shown.get(k) == Some(&true)) {
                if let Some(o) = out.get_mut(i) {
                    *o = true;
                }
                after_cell = false;
            }
        }
        out
    };
    let width = |shown: &[bool]| {
        let cells = keep.iter().zip(shown).filter(|(k, s)| **k != GAP_ITEM && **s).count();
        let bars = gaps(shown).iter().filter(|b| **b).count();
        2.0 * BAR_PAD + cells as f32 * CELL + bars as f32 * DIVIDER + (cells.saturating_sub(1 + bars)) as f32 * CELL_GAP
    };
    while width(&shown) > places.room() {
        let next = keep
            .iter()
            .enumerate()
            .filter(|(i, k)| **k != 0 && **k != GAP_ITEM && shown.get(*i) == Some(&true))
            .max_by_key(|(i, k)| (**k, *i))
            .map(|(i, _)| i);
        let Some(s) = next.and_then(|i| shown.get_mut(i)) else { break };
        *s = false;
    }
    let rect = places.bar(width(&shown));
    let dividers = gaps(&shown);
    let (mut x, mut first) = (rect.min.x + BAR_PAD, true);
    let at = (0..keep.len())
        .map(|i| {
            if keep.get(i) == Some(&GAP_ITEM) {
                if dividers.get(i) != Some(&true) {
                    return None;
                }
                let r = Rect::from_min_size(pos2(x, rect.min.y + BAR_PAD), vec2(DIVIDER, CELL));
                x += DIVIDER;
                first = true;
                return Some(r);
            }
            if shown.get(i) != Some(&true) {
                return None;
            }
            x += if first { 0.0 } else { CELL_GAP };
            first = false;
            let r = Rect::from_min_size(pos2(x, rect.min.y + BAR_PAD), vec2(CELL, CELL));
            x += CELL;
            Some(r)
        })
        .collect();
    (rect, at)
}

/// A divider's place in [`lay_bar`]'s list.
pub const GAP_ITEM: u8 = u8::MAX;

/// The caret of a field is written in ink; the toolkit's own is blue.
pub fn ink_caret(ui: &mut Ui) {
    let ink = palette().text;
    if ui.visuals().text_cursor.stroke.color != ink {
        ui.visuals_mut().text_cursor.stroke.color = ink;
    }
    let ctx = ui.ctx().clone();
    if ctx.global_style().visuals.text_cursor.stroke.color != ink {
        ctx.global_style_mut(|s| s.visuals.text_cursor.stroke.color = ink);
    }
}

/// Pages, cells and slides stay light in the dark: what rests on them casts the shadow it has on light.
pub fn on_paper() {
    PAPER.set(true);
}

/// How far a shadow is blurred under a part of this size: one as wide as the part is high has no inside left, and its corners
/// are painted twice along a thin line.
fn blur_under(size: egui::Vec2, blur: u8) -> u8 {
    blur.min((size.min_elem() * 0.8) as u8)
}

/// The soft surface every part rests on: two shadows, the fill, and a rim that only shows on a like ground.
pub fn surface(p: &Painter, rect: Rect, radius: u8, look: &Look) {
    let r = CornerRadius::same(radius);
    let (far, near) = if look.dark && DARK_PAGE.get() && !PAPER.get() { (136, 102) } else { (30, 20) };
    for (y, blur, a) in [(10, 30, far), (2, 8, near)] {
        let blur = blur_under(rect.size(), blur);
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

/// Which card: at the left, at the right, or over the bar (as wide as given, in the middle).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Left,
    Right,
    OverBar,
}

/// A card that is as high as what is in it, up to the room there is; the rest scrolls. It takes the presses on it.
pub fn card(ui: &mut Ui, places: &Places, side: Side, width: f32, name: &str, look: &Look, add: impl FnOnce(&mut Ui)) -> Rect {
    let key = Id::unique(("moss_quiet_card", name));
    let high: f32 = ui.data(|d| d.get_temp(key)).unwrap_or(220.0);
    let rect = match side {
        Side::Left => places.card(true, width, high),
        Side::Right => places.card(false, width, high),
        Side::OverBar => {
            let bar = places.bar(0.0);
            let h = high.min((bar.min.y - GAP - places.canvas.min.y - TOP).max(80.0));
            Rect::from_min_size(pos2(bar.center().x - width.min(places.room()) / 2.0, bar.min.y - GAP - h), vec2(width.min(places.room()), h))
        }
    };
    ui.interact(rect, key.with("hold"), Sense::click_and_drag());
    let sheet = places.narrow() && side != Side::OverBar;
    surface(ui.painter(), rect, if sheet { SHEET_R } else { CARD_R }, look);
    let inside = rect.shrink(CARD_PAD);
    let mut body = ui.new_child(egui::UiBuilder::new().id_salt(key).max_rect(inside).layout(egui::Layout::top_down(egui::Align::Min)));
    body.set_clip_rect(rect.shrink2(vec2(1.0, 3.0)).intersect(ui.clip_rect()));
    let used = egui::ScrollArea::vertical()
        .id_salt(key)
        .max_height(inside.height())
        .auto_shrink([false, false])
        .scroll_bar_visibility(egui::scroll_area::ScrollBarVisibility::AlwaysHidden)
        .show(&mut body, |ui| {
            let top = ui.cursor().min.y;
            ui.set_width(inside.width());
            add(ui);
            ui.min_rect().max.y - top
        })
        .inner;
    let now = used + 2.0 * CARD_PAD;
    if (now - high).abs() > 0.5 {
        ui.data_mut(|d| d.insert_temp(key, now));
        ui.ctx().request_repaint();
    }
    rect
}

/// A field's height in a card.
pub const FIELD: f32 = 30.0;

/// The line between two groups in a card.
pub fn rule(ui: &mut Ui, look: &Look) {
    ui.add_space(10.0);
    let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 1.0), Sense::hover());
    ui.painter().rect_filled(r, CornerRadius::ZERO, look.line);
    ui.add_space(10.0);
}

/// A group's name.
pub fn heading(ui: &mut Ui, text: &str, font: egui::FontId, ink: Color32) {
    let (r, resp) = ui.allocate_exact_size(vec2(ui.available_width(), 20.0), Sense::hover());
    resp.widget_info(|| egui::WidgetInfo::labeled(egui::Role::Label, true, text));
    ui.painter().text(r.left_center(), egui::Align2::LEFT_CENTER, text, font, ink);
    ui.add_space(4.0);
}

/// A field that opens something: a quiet word, then what is chosen. The caller paints the chevron in the square returned.
pub fn field(ui: &mut Ui, width: f32, word: &str, value: &str, font: &egui::FontId, p: &Palette) -> (Response, Rect) {
    let (r, resp) = ui.allocate_exact_size(vec2(width, FIELD), Sense::click());
    let name = if word.is_empty() { value } else { word };
    resp.widget_info(|| egui::WidgetInfo { current_text_value: Some(value.into()), ..egui::WidgetInfo::labeled(egui::Role::ComboBox, true, name) });
    ui.painter().rect_filled(r, CornerRadius::same(CELL_R), if resp.hovered() || resp.has_focus() { p.selected } else { p.field });
    let end = Rect::from_center_size(pos2(r.max.x - 14.0, r.center().y), vec2(14.0, 14.0));
    let painter = ui.painter_at(Rect::from_min_max(r.min, pos2(end.min.x - 2.0, r.max.y)));
    let mut x = r.min.x + 9.0;
    if !word.is_empty() {
        x = painter.text(pos2(x, r.center().y), egui::Align2::LEFT_CENTER, word, font.clone(), p.muted).max.x + 8.0;
    }
    painter.text(pos2(x, r.center().y), egui::Align2::LEFT_CENTER, value, font.clone(), p.text);
    (resp, end)
}

/// A row of `names.len()` choices as wide as the card, the ones that are on in grey; `mark` paints each. What was pressed.
pub fn segments(ui: &mut Ui, id: Id, names: &[&str], on: impl Fn(usize) -> bool, p: &Palette, mark: impl Fn(&Painter, Rect, usize)) -> Option<usize> {
    let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), FIELD), Sense::hover());
    ui.painter().rect_filled(r, CornerRadius::same(CELL_R), p.field);
    let w = r.width() / names.len().max(1) as f32;
    let mut out = None;
    for (i, name) in names.iter().enumerate() {
        let c = Rect::from_min_size(pos2(r.min.x + i as f32 * w, r.min.y), vec2(w, FIELD));
        let resp = ui.interact(c, id.with(i), Sense::click()).on_hover_text(*name);
        let is = on(i);
        resp.widget_info(|| egui::WidgetInfo::selected(egui::Role::Button, true, is, *name));
        if is || resp.hovered() {
            ui.painter().rect_filled(c, CornerRadius::same(CELL_R), if is { p.selected } else { p.hover });
        }
        mark(ui.painter(), Rect::from_center_size(c.center(), vec2(MARK, MARK)), i);
        if resp.clicked() {
            out = Some(i);
        }
    }
    out
}

/// A quiet word, a track and its number. The new value while it is dragged or stepped with the arrows, and the response
/// (`drag_stopped` for what is only done once).
pub fn slider(ui: &mut Ui, id: Id, word: &str, value: f64, range: (f64, f64), shown: &str, font: &egui::FontId, p: &Palette) -> (Option<f64>, Response) {
    let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), 32.0), Sense::hover());
    let cy = r.center().y;
    ui.painter().text(pos2(r.min.x, cy), egui::Align2::LEFT_CENTER, word, font.clone(), p.muted);
    let track = Rect::from_min_max(pos2(r.min.x + 84.0, cy - 4.0), pos2((r.max.x - 46.0).max(r.min.x + 104.0), cy + 4.0));
    let resp = ui.interact(track.expand2(vec2(7.0, 10.0)), id, Sense::click_and_drag());
    let (low, high) = range;
    let span = (high - low).max(f64::EPSILON);
    let mut now = value.clamp(low, high);
    let mut out = None;
    if let Some(at) = resp.interact_pointer_pos().filter(|_| resp.dragged() || resp.clicked() || resp.drag_stopped()) {
        now = low + f64::from(((at.x - track.min.x) / track.width()).clamp(0.0, 1.0)) * span;
        out = Some(now);
    }
    if resp.has_focus() {
        let step = ui.input(|i| f64::from(i.num_presses(egui::Key::ArrowRight) as u8) - f64::from(i.num_presses(egui::Key::ArrowLeft) as u8));
        if step != 0.0 {
            now = (now + step * span / 100.0).clamp(low, high);
            out = Some(now);
        }
    }
    resp.widget_info(|| egui::WidgetInfo::slider(true, now, word));
    let knob = pos2(track.min.x + track.width() * ((now - low) / span) as f32, cy);
    ui.painter().rect(track, CornerRadius::same(4), p.field, Stroke::new(1.0, p.line), egui::StrokeKind::Inside);
    ui.painter().rect_filled(Rect::from_min_max(track.min, pos2(knob.x.max(track.min.x + 4.0), track.max.y)), CornerRadius::same(4), p.strong);
    ui.painter().circle_filled(knob, 7.5, p.strong);
    ui.painter().text(pos2(track.max.x + 14.0, cy), egui::Align2::LEFT_CENTER, shown, font.clone(), p.muted);
    (out, resp)
}

/// Colours as rounds, the one in use with a ring. What was pressed.
pub fn swatches(ui: &mut Ui, id: Id, colours: &[(Color32, &str)], current: Option<Color32>, p: &Palette) -> Option<usize> {
    let (r, _) = ui.allocate_exact_size(vec2(ui.available_width(), FIELD), Sense::hover());
    let mut out = None;
    for (i, (c, name)) in colours.iter().enumerate() {
        let at = pos2(r.min.x + 12.0 + i as f32 * 30.0, r.center().y);
        let resp = ui.interact(Rect::from_center_size(at, vec2(28.0, 28.0)), id.with(i), Sense::click()).on_hover_text(*name);
        let is = current == Some(*c);
        resp.widget_info(|| egui::WidgetInfo::selected(egui::Role::Button, true, is, *name));
        ui.painter().circle_filled(at, 11.0, *c);
        ui.painter().circle_stroke(at, 11.0, Stroke::new(1.0, if p.dark { Color32::from_white_alpha(38) } else { Color32::from_black_alpha(26) }));
        if is || resp.hovered() {
            ui.painter().circle_stroke(at, 13.5, Stroke::new(1.5, if is { p.text } else { p.line }));
        }
        if resp.clicked() {
            out = Some(i);
        }
    }
    out
}

/// The names of the panel's settings an ask can carry after `word:`.
pub fn asked_for<'a>(what: &'a str, word: &str) -> Option<&'a str> {
    what.strip_prefix(word)?.strip_prefix(':')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_shadow_is_never_as_wide_as_its_part_is_high() {
        // The page's count over a page (30 high) has a little less of it; the bar and every card keep theirs.
        assert_eq!((blur_under(vec2(190.0, 30.0), 30), blur_under(vec2(190.0, 30.0), 8)), (24, 8));
        assert_eq!((blur_under(vec2(456.0, BAR), 30), blur_under(vec2(250.0, 372.0), 30)), (30, 30));
    }

    #[test]
    fn japanese_panel_labels_follow_the_host_without_changing_commands() {
        ask("locale:ja".into());
        assert_eq!(caption("command `edit.redo` is not available right now: nothing to redo"), "やり直せる操作はありません");
        assert_eq!(caption("nothing to undo"), "元に戻せる操作はありません");
        assert_eq!(caption("Speed"), "速度");
        assert_eq!(caption("Move on"), "画面切り替え");
        assert_eq!(caption("file.new"), "file.new");
        ask("locale:en".into());
        assert_eq!(caption("Speed"), "Speed");
    }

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
    fn a_bar_gives_way_from_the_least_used_and_keeps_its_ends() {
        let keep = [0, GAP_ITEM, 1, 2, GAP_ITEM, 3, 4, GAP_ITEM, 0];
        let (wide, all) = lay_bar(&panel(1286.0), &keep);
        assert!(all.iter().all(Option::is_some));
        assert_eq!(all.last().copied().flatten().map(|r| r.max.x), Some(wide.max.x - BAR_PAD));
        let (bar, some) = lay_bar(&panel(190.0), &keep);
        assert!(bar.width() <= 170.0 && some[0].is_some() && some[8].is_some(), "{bar:?}");
        assert!(some[6].is_none() && some[5].is_none(), "the highest go first");
        assert_eq!(some.last().copied().flatten().map(|r| r.max.x), Some(bar.max.x - BAR_PAD));
        for r in some.iter().flatten() {
            assert!(bar.contains_rect(*r));
        }
    }

    #[test]
    fn the_hosts_colours_fall_back_to_the_base_themes() {
        let p = Palette::of(true, |name| (name == "accent.solid").then_some(Color32::from_rgb(1, 2, 3)));
        assert_eq!((p.strong, p.card, p.dark), (Color32::from_rgb(1, 2, 3), Color32::from_gray(0x24), true));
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
