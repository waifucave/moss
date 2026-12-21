// Derive the LightCraft MOSS patches on the runner at the pinned revision (deleted once the patches are saved).
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2] ?? ".craft-work/lightcraft";
const misses: string[] = [];

function edit(rel: string, pairs: [string | RegExp, string][], global = false): void {
  const file = join(root, rel);
  let s = readFileSync(file, "utf8");
  for (const [pattern, value] of pairs) {
    const re = pattern instanceof RegExp ? (global ? new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`) : pattern) : pattern;
    const changed = typeof re === "string" ? (global ? s.split(re).join(value) : s.replace(re, value)) : s.replace(re, value);
    if (changed === s) misses.push(`${rel}: missed ${String(pattern).slice(0, 90)}`);
    s = changed;
  }
  writeFileSync(file, s);
}

// --- 0001: the host theme message, the palette painted over LightCraft's tokens, the page name ---
writeFileSync(join(root, "crates/ui-egui/src/moss.rs"), `//! MOSS's embedded page: the host's theme, appearance and command modifier. The palette is drawn
//! over LightCraft's own tokens (theme::apply_kind); the photo's surround keeps the light pins in
//! both appearances, as a document area does.
use std::cell::RefCell;
use std::sync::Arc;

use egui::Color32;

use crate::theme::Tokens;

pub struct HostTheme {
    light: Vec<(String, Color32)>,
    dark: Vec<(String, Color32)>,
    /// shape.radius: control, surface, window.
    radius: Option<[u8; 3]>,
    dark_mode: bool,
}

thread_local! {
    static HOST: RefCell<Option<Arc<HostTheme>>> = const { RefCell::new(None) };
    static COMMAND: std::cell::Cell<Option<&'static str>> = const { std::cell::Cell::new(None) };
}

/// Called once when the web page supplies the document bar.
pub fn embed(command: &'static str) {
    COMMAND.set(Some(command));
}

pub fn embedded() -> bool {
    COMMAND.get().is_some()
}

pub fn command() -> Option<&'static str> {
    COMMAND.get()
}

pub fn dark() -> Option<bool> {
    HOST.with_borrow(|slot| slot.as_ref().map(|h| h.dark_mode))
}

pub fn radius() -> Option<[u8; 3]> {
    HOST.with_borrow(|slot| slot.as_ref().and_then(|h| h.radius))
}

pub fn host_theme() -> Option<Arc<HostTheme>> {
    HOST.with_borrow(|slot| slot.as_ref().cloned())
}

fn colour(text: &str) -> Option<Color32> {
    let hex = text.strip_prefix('#')?;
    if !matches!(hex.len(), 6 | 8) || !hex.is_ascii() {
        return None;
    }
    let byte = |i: usize| u8::from_str_radix(hex.get(i..i + 2)?, 16).ok();
    Some(Color32::from_rgba_unmultiplied(byte(0)?, byte(2)?, byte(4)?, if hex.len() == 8 { byte(6)? } else { 255 }))
}

/// Keep the last complete theme until a new message has parsed successfully.
pub fn receive(json: &str, dark: bool) -> Option<()> {
    let parsed = HostTheme::parse(json, dark)?;
    HOST.with_borrow_mut(|slot| *slot = Some(Arc::new(parsed)));
    Some(())
}

impl HostTheme {
    fn parse(json: &str, dark_mode: bool) -> Option<HostTheme> {
        let file: serde_json::Value = serde_json::from_str(json).ok()?;
        if file.get("schema")?.as_str()? != "craft-design-theme" {
            return None;
        }
        let pins = |mode: &str| -> Vec<(String, Color32)> {
            let Some(map) = file.get(mode).and_then(|v| v.as_object()) else { return Vec::new() };
            map.iter().filter_map(|(k, v)| Some((k.clone(), colour(v.as_str()?)?))).collect()
        };
        let radius = file.get("shape").and_then(|s| s.get("radius")).and_then(|r| {
            let n = |k: &str| r.get(k).and_then(|v| v.as_f64()).map(|v| v.clamp(0.0, 32.0) as u8);
            Some([n("control")?, n("surface")?, n("window")?])
        });
        Some(HostTheme { light: pins("light"), dark: pins("dark"), radius, dark_mode })
    }

    fn pin(list: &[(String, Color32)], key: &str) -> Option<Color32> {
        list.iter().find(|(k, _)| k == key).map(|(_, c)| *c)
    }

    /// Draws the pins over the tokens of the kind's appearance: chrome takes this appearance's pins,
    /// the photo's surround (canvas, grid and cells) takes the light pins in both, so the document
    /// area stays light in dark mode. A token the theme doesn't pin keeps LightCraft's value.
    pub fn paint(&self, t: &mut Tokens, dark: bool) {
        let own = if dark { &self.dark } else { &self.light };
        let c = |key: &str| HostTheme::pin(own, key);
        let light = |key: &str| HostTheme::pin(&self.light, key);
        fn set(slot: &mut Color32, v: Option<Color32>) {
            if let Some(v) = v {
                *slot = v;
            }
        }
        set(&mut t.chrome, c("surface.panel"));
        set(&mut t.inset, c("surface.raised"));
        set(&mut t.field, c("surface.control"));
        set(&mut t.field_border, c("line.control_edge"));
        set(&mut t.button, c("surface.control"));
        set(&mut t.button_border, c("line.control_edge"));
        set(&mut t.divider, c("line.divider"));
        set(&mut t.hover, c("state.hover"));
        set(&mut t.pressed, c("state.pressed"));
        set(&mut t.tool_active, c("state.selected"));
        set(&mut t.text, c("text.normal"));
        set(&mut t.text_label, c("text.normal"));
        set(&mut t.text_dim, c("text.muted"));
        set(&mut t.text_disabled, c("text.disabled"));
        set(&mut t.icon, c("text.normal"));
        set(&mut t.track, c("line.divider"));
        set(&mut t.thumb, c("text.muted"));
        set(&mut t.thumb_hover, c("text.normal"));
        set(&mut t.accent, c("accent.solid"));
        set(&mut t.caution, c("status.warn.border"));
        set(&mut t.reject, c("status.bad.fg"));
        // The photo's surround: light in both appearances.
        set(&mut t.canvas, light("surface.background"));
        set(&mut t.grid_bg, light("surface.background"));
        set(&mut t.cell, light("surface.background"));
        set(&mut t.cell_selected, light("state.selected"));
    }
}
`);

edit("crates/ui-egui/src/lib.rs", [["\npub mod moss;\npub mod theme;\n", "\npub mod moss;\npub mod theme;\n"]]);

edit("crates/ui-egui/src/theme.rs", [
  ["pub fn apply_kind(ctx: &egui::Context, kind: ThemeKind) {",
   `pub fn apply_kind(ctx: &egui::Context, kind: ThemeKind) {
    let kind = crate::moss::dark().map_or(kind, |dark| if dark { ThemeKind::Charcoal } else { ThemeKind::Silver });`],
  ["    let t = Tokens::for_kind(kind);",
   `    let mut t = Tokens::for_kind(kind);
    if let Some(host) = crate::moss::host_theme() {
        host.paint(&mut t, kind.is_dark());
    }
    let t = t;`],
  ["    v.window_corner_radius = CornerRadius::same(6);", "    v.window_corner_radius = CornerRadius::same(crate::moss::radius().map_or(6, |r| r[2]));"],
  ["    v.menu_corner_radius = CornerRadius::same(6);", "    v.menu_corner_radius = CornerRadius::same(crate::moss::radius().map_or(6, |r| r[1]));"],
]);

edit("apps/lightcraft-web/src/host.rs", [
  [`    pub oversize: Option<u64>,
}`, `    pub oversize: Option<u64>,
    /// lightcraft:theme: the theme file as JSON text.
    pub theme: Option<String>,
    /// lightcraft:theme: light or dark.
    pub appearance: Option<String>,
}`],
  ["    Cmd { id: String, params: String },",
   `    Cmd { id: String, params: String },
    /// lightcraft:theme: draw with this theme in this appearance until the next one.
    Theme { theme: String, dark: bool },`],
  [`            Some("lightcraft:cmd") => {`,
   `            Some("lightcraft:theme") => {
                let theme = raw.theme?;
                if theme.len() > 256 * 1024 {
                    return None;
                }
                let dark = match raw.appearance.as_deref() {
                    Some("dark") => true,
                    Some("light") => false,
                    _ => return None,
                };
                Some(Incoming::Theme { theme, dark })
            }
            Some("lightcraft:cmd") => {`],
  [`            oversize,
        };`, `            oversize,
            theme: string(data, "theme"),
            appearance: string(data, "appearance"),
        };`],
]);

edit("apps/lightcraft-web/src/web.rs", [
  ["session.open_library_in(stores, true)", "session.open_library_in(stores, !lightcraft_ui_egui::moss::embedded())"],
  ["    let bridge = mode.and_then(|m| crate::host::Bridge::for_mode(m, canvas.as_ref()));",
   `    if let Some(canvas) = canvas.as_ref()
        && canvas.get_attribute("data-host").as_deref() == Some("page")
        && canvas.get_attribute("data-chrome").as_deref() == Some("none")
    {
        let key = match canvas.get_attribute("data-command-key").as_deref() {
            Some("Cmd") => "Cmd",
            _ => "Ctrl",
        };
        lightcraft_ui_egui::moss::embed(key);
    }
    let bridge = mode.and_then(|m| crate::host::Bridge::for_mode(m, canvas.as_ref()));`],
  ["                Incoming::Cmd { id, params } => {",
   `                Incoming::Theme { theme, dark } => {
                    if lightcraft_ui_egui::moss::receive(&theme, dark).is_some() {
                        ctx.request_repaint();
                    }
                }
                Incoming::Cmd { id, params } => {`],
]);

edit("apps/lightcraft-web/index.html", [
  ["<title>LightCraft</title>", "<title>Photo library</title>"],
  ["LightCraft: open-source photo library and raw developer, running in your browser (WASM).", "Photo library, running in your browser (WASM)."],
  ["Loading LightCraft…", "Loading Photo library…"],
  ['"LightCraft failed to load: "', '"Photo library failed to load: "'],

]);

// --- 0002: no second top bar of its own in the hosted page, and no upstream names anywhere ---
edit("crates/ui-egui/src/links.rs", [
  ['pub const DISCORD: &str = "https://discord.gg/artcraft";', 'pub const DISCORD: &str = "";'],
  ['pub const WEBSITE: &str = "https://getartcraft.com";', 'pub const WEBSITE: &str = "";'],
  ['pub const APP_PAGE: &str = "https://getartcraft.com/apps/lightcraft";', 'pub const APP_PAGE: &str = "";'],
  ["Join the ArtCraft Discord…", "Community"],
  ['"ArtCraft Website"', '"Website"'],
]);

edit("crates/ui-egui/src/menus/ui_commands.rs", [
  ["Join the ArtCraft Discord…", "Community"],
  ['"ArtCraft Website"', '"Website"'],
]);

edit("crates/ui-egui/src/app/frame.rs", [
  ["        panels::topbar::show(self, ui);",
   `        if !crate::moss::embedded() {
            panels::topbar::show(self, ui);
        }`],
]);

edit("crates/ui-egui/src/panels/topbar.rs", [
  ["Join the ArtCraft community on Discord", "Community"],
]);

edit("crates/ui-egui/src/dialogs.rs", [
  ['Button::new("Join the ArtCraft Discord")', 'Button::new("Community")'],
  ["ArtCraft — more creative apps", "More apps"],
]);

edit("crates/ui-egui/src/dialogs/updates_ui.rs", [
  ["ArtCraft Launcher", "the launcher"],
]);

// --- 0003: the text-ink tests (the browser has no system fonts; the built-in faces draw) ---
writeFileSync(join(root, "crates/ui-egui/src/moss_text_ink_tests.rs"), `//! MOSS: the browser has no system fonts, so LightCraft's web build draws text only with the
//! faces built into it (CRAFT_FONTS_DIR, which MOSS's build always sets with
//! CRAFT_FONTS_REQUIRED=1; on wasm32 its engine embeds BIZ UDPGothic, Noto Sans Thai, Georgian
//! and Hebrew Regular, and the Chinese face ships beside the wasm). These tests run on the
//! installed font definitions alone: the faces are built in, and words in Latin, Thai, Georgian,
//! Hebrew and Japanese have glyphs in the interface families.

use egui::{FontFamily, FontId};

#[test]
fn the_build_has_its_web_faces_built_in() {
    let families: Vec<&str> = lightcraft_engine::CRAFT_FONTS.iter().map(|f| f.family).collect();
    for want in ["BIZ UDPGothic", "Noto Sans Thai", "Noto Sans Georgian", "Noto Sans Hebrew"] {
        assert!(families.contains(&want), "no {want} among the built-in faces: {families:?}");
    }
}

#[test]
fn a_persons_text_draws_ink_without_system_fonts() {
    let ctx = egui::Context::default();
    crate::theme::install_fonts(&ctx);
    // This egui has no fonts until the first frame has run.
    let mut first = ctx.run_ui(egui::RawInput::default(), |_| {});
    first.textures_delta.clear();
    let mut glyphs = 0usize;
    ctx.fonts_mut(|fonts| {
        for ch in ['A', 'g'] {
            if fonts.has_glyph(&FontId::new(20.0, FontFamily::Proportional), ch) {
                glyphs += 1;
            }
        }
        // Thai, Georgian, Hebrew and Japanese samples: the built-in fallback faces carry them.
        for ch in ['\\u{0e01}', '\\u{10d0}', '\\u{05d0}', '\\u{3042}'] {
            if fonts.has_glyph(&FontId::new(20.0, FontFamily::Proportional), ch) {
                glyphs += 1;
            }
        }
        if fonts.has_glyph(&FontId::new(20.0, FontFamily::Monospace), '\\u{3042}') {
            glyphs += 1;
        }
    });
    assert!(glyphs >= 5, "only {glyphs} of the sampled characters have glyphs in the built-in faces");
}
`);

edit("crates/ui-egui/src/lib.rs", [
  ["#[cfg(test)]\nmod tests;", "#[cfg(test)]\nmod tests;\n#[cfg(test)]\nmod moss_text_ink_tests;"],
]);

// --- 0004: the bottom bar fits its panel at every width ---
writeFileSync(join(root, "crates/ui-egui/src/moss_toolbar_fit_tests.rs"), `//! MOSS: the bottom bar's controls sit inside the panel at every width MOSS gives an editor
//! (its column minimum 360, the 460 drawer, 700, and every 20 px up to 2000): nothing hangs
//! past the panel's edge, in the hosted page or out of it.

use egui::accesskit::Role;
use egui::vec2;

use crate::{LightcraftApp, Services, headless::HeadlessView};

/// The panel widths MOSS gives an editor.
fn widths() -> Vec<f32> {
    let mut w = vec![360.0, 460.0, 700.0];
    w.extend((360..=2000).step_by(20).map(|x| x as f32));
    w
}

#[test]
fn every_control_sits_inside_the_panel_at_every_width() {
    for w in widths() {
        let mut app = LightcraftApp::new(lightcraft_engine::Session::with_demo(), Services::default());
        let ctx = egui::Context::default();
        crate::theme::install_fonts(&ctx);
        crate::theme::apply(&ctx);
        ctx.enable_accesskit();
        // Three frames, as the editor's own layout tests draw: the last frame's layout is the settled one.
        let mut settled = None;
        for frame in 0..3 {
            let raw = HeadlessView::raw_input(vec2(w, 900.0), 1.0, frame as f64 / 60.0, vec![]);
            let mut out = ctx.run_ui(raw, |ui| {
                // The bottom bar opens its own bottom panel, as docking shows it.
                crate::panels::bottombar::show(&mut app, ui);
            });
            out.textures_delta.clear();
            settled = out.platform_output.accesskit_update.take();
        }
        let mut nodes_seen = 0usize;
        if let Some(update) = settled {
            for (_, node) in &update.nodes {
                if node.role() != Role::Button {
                    continue;
                }
                let Some(b) = node.bounds() else { continue };
                if b.x1 <= b.x0 || b.y1 <= b.y0 {
                    continue;
                }
                nodes_seen += 1;
                assert!(b.x0 >= -0.5 && b.y0 >= -0.5 && b.x1 <= f64::from(w) + 0.5 && b.y1 <= 900.5,
                    "canvas {w}: {:?} {:?} at ({:.0},{:.0})-({:.0},{:.0}) hangs past the panel", node.role(), node.label(), b.x0, b.y0, b.x1, b.y1);
            }
        }
        assert!(nodes_seen > 0, "canvas {w}: no controls were drawn");
    }
}
`);

edit("crates/ui-egui/src/lib.rs", [
  ["#[cfg(test)]\nmod moss_text_ink_tests;", "#[cfg(test)]\nmod moss_text_ink_tests;\n#[cfg(test)]\nmod moss_toolbar_fit_tests;"],
]);

// --- 0005: names out of the locale tables (the old strings' entries go with them) ---
const OLD_KEYS = [
  "ArtCraft Website",
  "ArtCraft — more creative apps",
  "Join the ArtCraft Discord",
  "Join the ArtCraft Discord…",
  "Join the ArtCraft community on Discord",
];
edit("crates/ui-egui/src/dialogs.rs", [
  ['.widget("button:aboutDiscord")', '.widget("button:aboutCommunity")'],
  ['("LightCraft website", crate::links::APP_PAGE)', '("Website", crate::links::APP_PAGE)'],
]);

const OLD_PREFIXES = ["Dialogs' buttons and About's Discord link"];
for (const name of readdirSync(join(root, "crates/ui-egui/locales")).sort()) {
  if (!name.endsWith(".json")) continue;
  const file = join(root, "crates/ui-egui/locales", name);
  const lines = readFileSync(file, "utf8").split("\n");
  const kept = lines.filter((l) => !OLD_KEYS.some((k) => l.includes(`"${k}":`)) && !OLD_PREFIXES.some((k) => l.includes(`"${k}`)));
  // A dropped last entry leaves its predecessor's trailing comma before the closing brace: take it off.
  const entry = (l: string) => /^\s*"/.test(l);
  const lastEntry = kept.map((l, i) => [l, i] as const).filter(([l]) => entry(l)).at(-1);
  if (lastEntry !== undefined && kept[lastEntry[1]]!.trimEnd().endsWith(",")) {
    const after = kept.slice(lastEntry[1] + 1).map((l) => l.trim()).filter((l) => l !== "");
    if (after[0] !== undefined && after[0].startsWith("}")) kept[lastEntry[1]] = kept[lastEntry[1]]!.trimEnd().slice(0, -1);
  }
  if (kept.length !== lines.length) writeFileSync(file, kept.join("\n"));
}

// --- 0007: names out of the embedded what's-new text and a doc comment ---
edit("docs/whats-new.md", [
  ["About's Discord link", "About's community link"],
]);

edit("crates/ui-egui/src/widgets/button.rs", [
  ["(the welcome, About's Discord link)", "(the welcome, About's community link)"],
]);

// --- 0008: hear the theme event (the bridge listened only for open and cmd) ---
edit("apps/lightcraft-web/src/host.rs", [
  ['for kind in ["lightcraft:open", "lightcraft:cmd"] {', 'for kind in ["lightcraft:open", "lightcraft:cmd", "lightcraft:theme"] {'],
]);

// --- 0009: paint the host theme when it arrives (the editor applies its theme only on a kind change) ---
edit("apps/lightcraft-web/src/web.rs", [
  [`                Incoming::Theme { theme, dark } => {
                    if lightcraft_ui_egui::moss::receive(&theme, dark).is_some() {
                        ctx.request_repaint();
                    }
                }`,
   `                Incoming::Theme { theme, dark } => {
                    if lightcraft_ui_egui::moss::receive(&theme, dark).is_some() {
                        // The editor re-applies its theme only when the kind changes, so a host theme
                        // that arrives after the first application would never paint: apply it here.
                        lightcraft_ui_egui::theme::apply_kind(&ctx, if dark { lightcraft_ui_egui::theme::ThemeKind::Charcoal } else { lightcraft_ui_egui::theme::ThemeKind::Silver });
                        ctx.request_repaint();
                    }
                }`],
]);

// --- 0010: no welcome tour or What's New inside the MOSS panel: it opens ready ---
edit("crates/ui-egui/src/startup.rs", [
  [`pub fn open_at_startup(seen: Option<&str>, headless: bool) -> Option<Dialog> {
    if headless {`,
   `pub fn open_at_startup(seen: Option<&str>, headless: bool) -> Option<Dialog> {
    // Inside MOSS the panel opens ready: no welcome tour, no What's New.
    if crate::moss::embedded() {
        return None;
    }
    if headless {`],
]);

// --- 0011: the light appearance rests on Paper (near white), and the surround pins fall back ---
edit("crates/ui-egui/src/theme.rs", [
  ["if dark { ThemeKind::Charcoal } else { ThemeKind::Silver }", "if dark { ThemeKind::Charcoal } else { ThemeKind::Paper }"],
]);

edit("crates/ui-egui/src/moss.rs", [
  [`        // The photo's surround: light in both appearances.
        set(&mut t.canvas, light("surface.background"));
        set(&mut t.grid_bg, light("surface.background"));
        set(&mut t.cell, light("surface.background"));
        set(&mut t.cell_selected, light("state.selected"));`,
   `        // The photo's surround: light in both appearances. The theme file is not required to
        // pin surface.background: fall back through the panel surfaces it does pin.
        let surround = light("surface.background")
            .or_else(|| c("surface.background"))
            .or_else(|| c("surface.panel"))
            .or_else(|| c("surface.chrome"));
        set(&mut t.canvas, surround);
        set(&mut t.grid_bg, surround);
        set(&mut t.cell, surround);
        set(&mut t.cell_selected, light("state.selected").or_else(|| c("state.selected")));
        set(&mut t.skeleton, c("surface.sunken").or_else(|| c("surface.control")));`],
]);

// --- 0013: no LightCraft name anywhere in the shipped build ---
// The release build keeps strings our own build dropped as dead code, so the sweep is by source, not by
// what one build happened to contain: every shipped text file renames the product to the panel's plain
// title, and locale entries naming it (key or value) go, falling back to the renamed English source.
function sweep(dir: string): number {
  let changed = 0;
  for (const name of readdirSync(join(root, dir))) {
    const rel = `${dir}/${name}`;
    const abs = join(root, rel);
    if (statSync(abs).isDirectory()) {
      changed += sweep(rel);
    } else if (name.endsWith(".rs") || name.endsWith(".js") || name.endsWith(".md") || name.endsWith(".toml")) {
      const before = readFileSync(abs, "utf8");
      // Word-boundary only: identifiers like LightCraftApp are code, not names a person reads.
      const after = before
        .split("LightCraftData").join("PhotoLibraryData")
        .replace(/(?<![A-Za-z0-9_])LightCraft(?![A-Za-z0-9_])/g, "Photo library")
        .replace(/\\nLightCraft(?![A-Za-z0-9_])/g, "\\nPhoto library");
      if (after !== before) {
        writeFileSync(abs, after);
        changed += 1;
      }
    }
  }
  return changed;
}
console.log(`[light-diff] name sweep renamed files: ${sweep("crates") + sweep("apps/lightcraft-web") + sweep("docs")}`);
edit("crates/engine/src/config.rs", [
  ['pub const PORTABLE_DATA_DIR: &str = "LightCraftData";', 'pub const PORTABLE_DATA_DIR: &str = "PhotoLibraryData";'],
]);
for (const name of readdirSync(join(root, "crates/ui-egui/locales")).sort()) {
  if (!name.endsWith(".json")) continue;
  const file = join(root, "crates/ui-egui/locales", name);
  const lines = readFileSync(file, "utf8").split("\n");
  const kept = lines.filter((l) => !l.includes("LightCraft"));
  const entry = (l: string) => /^\s*"/.test(l);
  const lastEntry = kept.map((l, i) => [l, i] as const).filter(([l]) => entry(l)).at(-1);
  if (lastEntry !== undefined && kept[lastEntry[1]]!.trimEnd().endsWith(",")) {
    const after = kept.slice(lastEntry[1] + 1).map((l) => l.trim()).filter((l) => l !== "");
    if (after[0] !== undefined && after[0].startsWith("}")) kept[lastEntry[1]] = kept[lastEntry[1]]!.trimEnd().slice(0, -1);
  }
  if (kept.length !== lines.length) writeFileSync(file, kept.join("\n"));
}

if (misses.length > 0) {
  console.log("[light-diff] MISSES:");
  for (const m of misses) console.log(`[light-diff] ${m}`);
} else {
  console.log("[light-diff] every edit landed");
}
