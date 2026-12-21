// Derive the PdfCraft MOSS patches on the runner at the pinned revision (deleted once the patches are saved).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2] ?? ".craft-work/pdfcraft";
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

// --- 0001: the host theme message, the palette over the framework root, the page name ---
writeFileSync(join(root, "crates/ui-egui/src/moss.rs"), `//! MOSS's embedded page: the host's theme, appearance and command modifier. The themed root is
//! the framework's, so the definition the host sends (moss::receive) is all the editor needs.
use std::cell::RefCell;
use std::sync::Arc;

struct HostTheme {
    definition: Arc<craft::theme::ThemeDef>,
    dark: bool,
}

thread_local! {
    static HOST: RefCell<Option<HostTheme>> = const { RefCell::new(None) };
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

pub fn definition() -> Option<Arc<craft::theme::ThemeDef>> {
    HOST.with_borrow(|slot| slot.as_ref().map(|h| h.definition.clone()))
}

pub fn dark() -> Option<bool> {
    HOST.with_borrow(|slot| slot.as_ref().map(|h| h.dark))
}

/// Keep the last complete theme until a new message has parsed successfully.
pub fn receive(json: &str, dark: bool) -> Option<()> {
    let definition = Arc::new(craft::theme::format::parse(json.as_bytes()).ok()?.theme);
    HOST.with_borrow_mut(|slot| *slot = Some(HostTheme { definition, dark }));
    Some(())
}
`);

edit("crates/ui-egui/src/lib.rs", [["\npub mod fonts;\nmod frame_guard;", "\npub mod fonts;\npub mod moss;\nmod frame_guard;"]]);

edit("crates/ui-egui/src/app.rs", [
  ["            .mode(self.theme_preference)",
   "            .mode(crate::moss::dark().map_or(self.theme_preference, |dark| if dark { craft::theme::ModeChoice::Dark } else { craft::theme::ModeChoice::Light }))"],
  [`        if let Ok(theme) = craft::theme::ThemeId::parse("craft.graphite") {
            root.set_theme(theme);
        }`,
   `        if let Some(def) = crate::moss::definition() {
            root = root.library_theme(def);
        } else if let Ok(theme) = craft::theme::ThemeId::parse("craft.graphite") {
            root.set_theme(theme);
        }`],
]);

edit("apps/pdfcraft-web/src/main.rs", [
  [`        pub fn listen(&self, opens: IntakeSender) {
            self.host.listen(move |message| {
                if let Message::Open { name, data } = message {
                    queue_open(&name, &data, &opens);
                }
            });
        }`,
   `        pub fn listen(&self, opens: IntakeSender, ctx: egui::Context) {
            self.host.listen(move |message| match message {
                Message::Open { name, data } => queue_open(&name, &data, &opens),
                Message::Theme { theme, dark } => {
                    if pdfcraft_ui_egui::moss::receive(&theme, dark).is_some() {
                        ctx.request_repaint();
                    }
                }
                _ => {}
            });
        }`],
  ["bridge.listen(opens.clone());", "bridge.listen(opens.clone(), cc.egui_ctx.clone());"],
  ["if let Some(bridge) = app_canvas().as_ref().and_then(host::Bridge::connect) {",
   `if let Some(canvas) = app_canvas()
                        && let Some(chrome) = craft_web_host::web::EmbeddedChrome::from_canvas(canvas.as_ref())
                        && chrome.host_bar
                    {
                        pdfcraft_ui_egui::moss::embed(chrome.command_key);
                    }
                    if let Some(bridge) = app_canvas().as_ref().and_then(host::Bridge::connect) {`],
]);

edit("apps/pdfcraft-web/index.html", [["<title>PdfCraft</title>", "<title>PDF</title>"]]);

// --- 0002: no upstream chrome of its own in the hosted page, and no upstream names anywhere ---
edit("crates/ui-egui/src/chrome.rs", [
  [".title_bar(|ui, _, app: &mut PdfCraftApp| title_bar(app, ui))",
   ".title_bar(|ui, _, app: &mut PdfCraftApp| { if !crate::moss::embedded() { title_bar(app, ui); } })"],
  [/[^\n]*Button::command\("help\.discord"\)[^\n]*\n/, ""],
]);

edit("crates/ui-egui/src/panes.rs", [
  ["None => crate::home::show(app, ui),",
   `None => {
            if crate::moss::embedded() {
                ui.centered_and_justified(|ui| { ui.label("Open a PDF to begin"); });
            } else {
                crate::home::show(app, ui);
            }
        }`],
]);

edit("crates/ui-egui/src/brand.rs", [
  [`pub(crate) fn mark(ui: &mut egui::Ui, size: PictureSize) {
    let _ = Picture::svg("ArtCraft".to_string(), MARK).extent(size).show(ui);`,
   `pub(crate) fn mark(ui: &mut egui::Ui, size: PictureSize) {
    if crate::moss::embedded() { return; }
    let _ = Picture::svg("PDF".to_string(), MARK).extent(size).show(ui);`],
]);

edit("crates/ui-egui/src/dialogs/about.rs", [
  ['"PdfCraft",', '"PDF",'],
  [/^[^\n]*\.mark\(AboutImage::svg\([^\n]*\n/m, ""],
  [/^[^\n]*\.part_of\(AboutImage::svg\([^\n]*\n/m, ""],
  ['let label = if i == 0 { tl!("Join our Discord") } else { tl!(l.label) };', "let label = tl!(l.label);"],
]);

edit("crates/engine/src/links.rs", [
  ['pub const DISCORD: &str = "https://discord.gg/artcraft";', 'pub const DISCORD: &str = "";'],
  ['pub const WEBSITE: &str = "https://getartcraft.com";', 'pub const WEBSITE: &str = "";'],
  ['pub const APP_PAGE: &str = "https://getartcraft.com/apps/pdfcraft";', 'pub const APP_PAGE: &str = "";'],
  [`pub const LINKS: &[Link] = &[
    Link { command: "help.discord", label: "Join the ArtCraft Discord", url: DISCORD, icon: "messages-square" },
    Link { command: "help.app_page", label: "PdfCraft web page", url: APP_PAGE, icon: "globe" },
    Link { command: "help.github", label: "PdfCraft on GitHub", url: GITHUB, icon: "code-xml" },
    Link { command: "help.website", label: "ArtCraft website", url: WEBSITE, icon: "open" },
];`,
   `pub const LINKS: &[Link] = &[
    Link { command: "help.github", label: "Source code", url: GITHUB, icon: "code-xml" },
];`],
]);

edit("crates/engine/src/commands.rs", [
  ['"Join the ArtCraft Discord"', '"Community"'],
  ['"ArtCraft website"', '"Website"'],
  ['"PdfCraft web page"', '"Web page"'],
  ['"PdfCraft on GitHub"', '"Source code"'],
  ['"About PdfCraft"', '"About PDF"'],
]);

// --- 0003: the text-ink tests (the browser has no system fonts; the built-in faces draw) ---
writeFileSync(join(root, "crates/fonts/src/moss_text_ink_tests.rs"), `//! MOSS: the browser has no system fonts, so PdfCraft's web build draws text only with the
//! craft-fonts faces built into it (CRAFT_FONTS_DIR, which MOSS's build always sets with
//! CRAFT_FONTS_REQUIRED=1; on wasm32 its fonts crate embeds BIZ UDPGothic Regular and the
//! Arab/Telu/Hebr/Thai/Deva faces). These tests run without the system's fonts: the faces are
//! built in, a glyph drawn from one has ink, and the fallback face the editor picks for a
//! character the document's fonts lack draws it too.

use crate::{CRAFT_FONTS, GlyphOutline, craft_glyph, document_latin_fonts};

/// Inside the outline's bounding box on a coarse grid, how many cells a contour covers (even-odd).
fn inked(outline: &GlyphOutline) -> usize {
    let [x0, y0, x1, y1] = outline.bbox;
    if !(x1 > x0 && y1 > y0) || outline.contours.iter().all(|c| c.len() < 3) {
        return 0;
    }
    let inside = |px: f64, py: f64| -> bool {
        let mut crossings = 0usize;
        for contour in &outline.contours {
            for w in contour.windows(2) {
                let ([ax, ay], [bx, by]) = (w[0], w[1]);
                if (ay > py) != (by > py) && px < (bx - ax) * (py - ay) / (by - ay) + ax {
                    crossings += 1;
                }
            }
        }
        crossings % 2 == 1
    };
    let step = ((x1 - x0).max(y1 - y0)) / 40.0;
    let mut n = 0;
    let mut y = y0 + step / 2.0;
    while y < y1 {
        let mut x = x0 + step / 2.0;
        while x < x1 {
            if inside(x, y) {
                n += 1;
            }
            x += step;
        }
        y += step;
    }
    n
}

#[test]
fn the_build_has_its_web_faces_built_in() {
    assert!(
        CRAFT_FONTS.iter().any(|f| f.family == "BIZ UDPGothic" && f.style == "Regular"),
        "no BIZ UDPGothic Regular among the built-in faces"
    );
}

#[test]
fn a_persons_text_draws_ink_without_system_fonts() {
    let face = CRAFT_FONTS
        .iter()
        .find(|f| f.family == "BIZ UDPGothic" && f.style == "Regular")
        .expect("the built-in Japanese face");
    for ch in ['A', 'g', '\\u{3042}'] {
        let outline = craft_glyph(face, ch).unwrap_or_else(|e| panic!("{ch:?}: {e:?}"));
        let ink = inked(&outline);
        assert!(ink > 20, "{ch:?} drew {ink} cells of ink");
    }
}

#[test]
fn the_fallback_face_for_a_missing_family_draws_the_character() {
    let face = document_latin_fonts(false)
        .into_iter()
        .find_map(|f| craft_glyph(f, 'A').ok().map(|outline| (f, outline)))
        .expect("a built-in fallback face draws A");
    let ink = inked(&face.1);
    assert!(ink > 20, "the fallback face ({}) drew {ink} cells of ink", face.0.family);
}
`);

edit("crates/fonts/src/lib.rs", [["\nmod script;\n", "\nmod script;\n#[cfg(test)]\nmod moss_text_ink_tests;\n"]]);

// --- 0004: names out (the mark's bytes and a remaining community string; applied on top of 0001-0003) ---
edit("crates/ui-egui/src/brand.rs", [
  [/^[^\n]*const MARK: &\[u8\] = include_bytes!\([^\n]*\n/m, ""],
  ['    let _ = Picture::svg("PDF".to_string(), MARK).extent(size).show(ui);', "    let _ = size;"],
]);

edit("crates/ui-egui/src/home.rs", [
  ["Join the ArtCraft community", "Community"],
  ["follow development on Discord", "follow development"],
  ["Join our Discord", "Join our community"],
], true);

// --- 0005: the tool bar fits its panel at every width ---
writeFileSync(join(root, "crates/ui-egui/src/moss_toolbar_fit_tests.rs"), `//! MOSS: the window's controls sit inside the panel at every width MOSS gives an editor
//! (its column minimum 360, the 460 drawer, 700, and every 20 px up to 2000): nothing hangs
//! past the panel's edge, in the hosted page or out of it.

use std::sync::Arc;

use craft::host::{AppInfo, Host, ManualJobs, ScriptedFiles, Wake};
use egui::accesskit::Role;
use egui_kittest::Harness;
use egui_kittest::kittest::{NodeT, Queryable};

/// The panel widths MOSS gives an editor.
fn widths() -> Vec<f32> {
    let mut w = vec![360.0, 460.0, 700.0];
    w.extend((360..=2000).step_by(20).map(|x| x as f32));
    w
}

/// A one-page document with a proper xref table (as editing/tests.rs builds one).
fn one_page_pdf() -> Vec<u8> {
    let objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 200 300] >>", "<< /Type /Page /Parent 2 0 R >>"];
    let mut out = b"%PDF-1.7\\n".to_vec();
    let mut offsets = Vec::new();
    for (i, o) in objs.iter().enumerate() {
        offsets.push(out.len());
        out.extend_from_slice(format!("{} 0 obj\\n{o}\\nendobj\\n", i + 1).as_bytes());
    }
    let xref = out.len();
    out.extend_from_slice(format!("xref\\n0 {}\\n0000000000 65535 f \\n", objs.len() + 1).as_bytes());
    for o in offsets {
        out.extend_from_slice(format!("{o:010} 00000 n \\n").as_bytes());
    }
    out.extend_from_slice(format!("trailer\\n<< /Size {} /Root 1 0 R >>\\nstartxref\\n{xref}\\n%%EOF\\n", objs.len() + 1).as_bytes());
    out
}

/// The app with the sample open, in a window \`width\` wide (as editing/tests.rs shows it).
fn shown_at(width: f32) -> Harness<'static, crate::PdfCraftApp> {
    let files = Arc::new(ScriptedFiles::held());
    let jobs = Arc::new(ManualJobs::new());
    let info = AppInfo { id: "pdfcraft", name: "PDF", version: env!("CARGO_PKG_VERSION") };
    let host = Host::builder(info).jobs(jobs).files(files).build();
    let (intake, _) = craft::platform::open::FileIntake::new(Wake::none());
    let clipboard = craft::platform::clipboard::Clipboard::new(craft::platform::clipboard::EventClipboard::new(|| 0, |_| Ok(0)));
    let watch = craft::platform::watch::FileWatch::new(Wake::none()).inline();
    let services = crate::AppServices::new(Wake::none(), clipboard, None, None, intake, watch);
    let mut h = Harness::builder().with_size(egui::vec2(width, 900.0)).build_eframe(move |cc| {
        crate::PdfCraftApp::install_runtime(&cc.egui_ctx);
        let mut app = crate::PdfCraftApp::with_host(Arc::new(host), services);
        app.set_option(&cc.egui_ctx, "language", "en").unwrap();
        app.open_bytes(&cc.egui_ctx, "sample.pdf", None, one_page_pdf()).expect("the sample opens");
        app
    });
    h.run_steps(3);
    h
}

#[test]
fn every_control_sits_inside_the_panel_at_every_width() {
    for w in widths() {
        let mut h = shown_at(w);
        let mut seen = 0usize;
        for node in h.query_all_by(|n| n.role() == Role::Button) {
            let r = node.rect();
            if r.width() <= 0.0 || r.height() <= 0.0 {
                continue;
            }
            seen += 1;
            assert!(r.left() >= -0.5 && r.top() >= -0.5 && r.right() <= w + 0.5 && r.bottom() <= 900.5,
                "canvas {w}: {:?} {:?} at ({:.0},{:.0})-({:.0},{:.0}) hangs past the panel", node.accesskit_node().role(), node.accesskit_node().label(), r.left(), r.top(), r.right(), r.bottom());
        }
        assert!(seen > 0, "canvas {w}: no controls were drawn");
    }
}
`);

edit("crates/ui-egui/src/lib.rs", [
  ["mod frame_guard;", "#[cfg(test)]\nmod moss_toolbar_fit_tests;\nmod frame_guard;"],
]);

// --- 0006: the accent family stays neutral (selection, links and tool borders take panel and text pins) ---
edit("crates/ui-egui/src/moss.rs", [
  [`pub fn receive(json: &str, dark: bool) -> Option<()> {
    let definition = Arc::new(craft::theme::format::parse(json.as_bytes()).ok()?.theme);`,
   `pub fn receive(json: &str, dark: bool) -> Option<()> {
    let mut definition = craft::theme::format::parse(json.as_bytes()).ok()?.theme;
    // MOSS: the accent family stays neutral. Tokens the theme file does not pin resolve from the
    // accent seed, so selection, links and tool borders would take the seed's hue; pin them to
    // the panel and text the host sent instead.
    definition.seeds.accent = definition.seeds.neutral;
    for pins in [&mut definition.pins.light, &mut definition.pins.dark] {
        let solid = pins.get(craft::theme::ColorToken::AccentSolid);
        let text = pins.get(craft::theme::ColorToken::TextNormal);
        let panel = pins.get(craft::theme::ColorToken::SurfacePanel);
        if let Some(solid) = solid {
            for token in [
                craft::theme::ColorToken::AccentHover,
                craft::theme::ColorToken::AccentPressed,
                craft::theme::ColorToken::AccentStrong,
                craft::theme::ColorToken::AccentStrongHover,
                craft::theme::ColorToken::AccentStrongPressed,
                craft::theme::ColorToken::AccentBorder,
            ] {
                pins.colors.insert(token, solid);
            }
        }
        if let Some(text) = text {
            pins.colors.insert(craft::theme::ColorToken::AccentText, text);
            pins.colors.insert(craft::theme::ColorToken::AccentOnSoft, text);
        }
        if let Some(panel) = panel {
            pins.colors.insert(craft::theme::ColorToken::AccentSoft, panel);
        }
    }
    let definition = Arc::new(definition);`],
]);

// --- 0007: tool icons in one ink (not each group's hue) ---
edit("crates/ui-egui/src/panels/all_tools_ui.rs", [
  [".hue(DataColor::new(Color32::from_rgb(g.hue[0], g.hue[1], g.hue[2])))", ".hue(DataColor::new(egui::Color32::from_gray(0x8A)))"],
]);

edit("crates/ui-egui/src/panels/tools.rs", [
  ["    DataColor::new(Color32::from_rgb(g.hue[0], g.hue[1], g.hue[2]))", "    DataColor::new(egui::Color32::from_gray(0x8A))"],
]);

edit("crates/ui-egui/src/home.rs", [
  ["    let hue = DataColor::new(egui::Color32::from_rgb(g.hue[0], g.hue[1], g.hue[2]));", "    let hue = DataColor::new(egui::Color32::from_gray(0x8A));"],
]);

// --- 0008: the solid accent pin itself stays neutral (it may carry the host's system accent) ---
edit("crates/ui-egui/src/moss.rs", [
  [`        let solid = pins.get(craft::theme::ColorToken::AccentSolid);`,
   `        let solid = pins.get(craft::theme::ColorToken::StateSelected).or_else(|| pins.get(craft::theme::ColorToken::AccentSolid));
        if let Some(solid) = solid {
            pins.colors.insert(craft::theme::ColorToken::AccentSolid, solid);
        }`],
  [`            pins.colors.insert(craft::theme::ColorToken::AccentText, text);`,
   `            pins.colors.insert(craft::theme::ColorToken::AccentText, text);
            pins.colors.insert(craft::theme::ColorToken::AccentBorder, text);`],
]);

// --- 0009: egui's own selection, link and widget-state visuals stay neutral ---
edit("crates/ui-egui/src/moss.rs", [
  [`pub fn dark() -> Option<bool> {`,
   `/// MOSS: selection, links and widget states stay neutral. The egui visuals those draw from are
/// pinned here to the host's selected fill and text colours, whatever the resolved accent is.
pub fn neutral_visuals(ctx: &egui::Context) {
    let picked = HOST.with_borrow(|slot| {
        let host = slot.as_ref()?;
        let pins = if host.dark { &host.definition.pins.dark } else { &host.definition.pins.light };
        let fill = pins.get(craft::theme::ColorToken::StateSelected).or_else(|| pins.get(craft::theme::ColorToken::SurfacePanel));
        let text = pins.get(craft::theme::ColorToken::TextNormal);
        Some((fill, text))
    });
    let Some((fill, text)) = picked else { return };
    let fill = fill.map(|c| egui::Color32::from_rgba_unmultiplied(c.0[0], c.0[1], c.0[2], c.0[3]));
    let text = text.map(|c| egui::Color32::from_rgba_unmultiplied(c.0[0], c.0[1], c.0[2], c.0[3]));
    for theme in [egui::Theme::Light, egui::Theme::Dark] {
        ctx.style_mut_of(theme, |style| {
            if let Some(fill) = fill {
                style.visuals.selection.bg_fill = fill;
                style.visuals.widgets.active.bg_fill = fill;
                style.visuals.widgets.open.bg_fill = fill;
                style.visuals.widgets.hovered.bg_fill = fill;
            }
            if let Some(text) = text {
                style.visuals.selection.stroke = egui::Stroke::new(1.0, text);
                style.visuals.hyperlink_color = text;
                style.visuals.widgets.active.bg_stroke = egui::Stroke::new(1.0, text);
                style.visuals.widgets.open.bg_stroke = egui::Stroke::new(1.0, text);
            }
        });
    }
}

pub fn dark() -> Option<bool> {`],
]);

edit("crates/ui-egui/src/app.rs", [
  [`        chrome::shell(self, ui);`,
   `        crate::moss::neutral_visuals(&ctx);
        chrome::shell(self, ui);`],
]);


// --- 0010: the host theme is received and its accent stays neutral (regression test) ---
edit("crates/ui-egui/src/moss.rs", [
  [`pub fn neutral_visuals(ctx: &egui::Context) {`,
   `pub fn neutral_visuals(ctx: &egui::Context) {
    // Diagnostic for the picture job: whether a host theme definition is held this frame.
    #[cfg(target_arch = "wasm32")]
    if let Some(canvas) = eframe::web_sys::window().and_then(|w| w.document()).and_then(|d| d.get_element_by_id("pdfcraft")) {
        let state = if HOST.with_borrow(|slot| slot.is_some()) { "present" } else { "absent" };
        canvas.set_attribute("data-moss-definition", state).ok();
    }`],
]);
writeFileSync(join(root, "crates/ui-egui/src/moss.rs"), readFileSync(join(root, "crates/ui-egui/src/moss.rs"), "utf8") + `
#[cfg(test)]
mod tests {
    use super::*;

    // A host theme as MOSS sends it on a system whose accent is blue (editorTheme pins and seeds).
    const MOSS_THEME: &str = r##"{"schema": "craft-design-theme", "schema_version": 1, "id": "moss.host", "name": "MOSS", "version": 1, "variants": "both", "seeds": {"neutral": "#6B6B6B", "accent": "#1B63E0", "status": {"good": "#1E7F47", "warn": "#C27C00", "bad": "#C93C3C", "info": "#6B6B6B"}}, "shape": {"radius": {"control": 8, "surface": 8, "window": 12, "panel": 8, "button": 8}}, "light": {"surface.background": "#F5F5F5", "surface.panel": "#FFFFFF", "surface.raised": "#FFFFFF", "surface.chrome": "#F7F7F7", "surface.sunken": "#F5F5F5", "line.border": "#E8E8E8", "line.divider": "#E8E8E8", "line.control_edge": "#DCDCDC", "line.focus": "#7A7A7A", "text.normal": "#1F1F1F", "text.muted": "#6B6B6B", "text.disabled": "#6D6D6D", "text.on_accent": "#FFFFFF", "accent.solid": "#1B63E0", "accent.pressed": "#3A3A3A", "accent.soft": "#00000012", "accent.border": "#DCDCDC", "state.hover": "#EFEFEF", "state.pressed": "#DFDFDF", "state.selected": "#DFDFDF", "status.bad.fg": "#C93C3C", "status.warn.bg": "#F7F7F7", "status.warn.border": "#C27C00", "status.info.bg": "#F7F7F7", "status.info.border": "#DCDCDC"}, "dark": {}}"##;

    #[test]
    fn the_host_theme_is_received_and_its_accent_stays_neutral() {
        assert!(receive(MOSS_THEME, false).is_some(), "the host theme parses");
        let def = definition().expect("the theme is stored");
        let solid = def.pins.light.get(craft::theme::ColorToken::AccentSolid).expect("accent.solid pinned");
        let selected = def.pins.light.get(craft::theme::ColorToken::StateSelected).expect("state.selected pinned");
        assert_eq!(solid, selected, "accent.solid takes the neutral selected fill");
        assert_eq!(def.seeds.accent, def.seeds.neutral, "the accent seed is neutral");
        let appearance = craft::theme::Appearance {
            mode: craft::theme::Mode::Light,
            contrast: craft::theme::Contrast::Standard,
            size: craft::theme::Size::Comfortable,
            text_size: craft::theme::TextSize::Small,
            reduced_motion: false,
        };
        let sizes = craft::theme::AppSizes::default();
        let ui = craft::ui::style::UiTokens::of_theme(&def, appearance, None, &sizes);
        assert_eq!(ui.tokens().color.accent.solid, selected, "the resolved accent.solid is the neutral selected fill");
        let text_pin = def.pins.light.get(craft::theme::ColorToken::TextNormal).expect("text.normal pinned");
        assert_eq!(ui.tokens().color.accent.text, text_pin, "the resolved accent.text is the host text colour");
    }
}
`);

// --- 0011: diagnostic — report the receive outcome on the canvas for the picture job ---
edit("crates/ui-egui/src/moss.rs", [
  [`pub fn receive(json: &str, dark: bool) -> Option<()> {
    let mut definition = craft::theme::format::parse(json.as_bytes()).ok()?.theme;`,
   `fn set_receive_diag(state: &str) {
    #[cfg(target_arch = "wasm32")]
    if let Some(canvas) = eframe::web_sys::window().and_then(|w| w.document()).and_then(|d| d.get_element_by_id("pdfcraft")) {
        canvas.set_attribute("data-moss-receive", state).ok();
    }
}

pub fn receive(json: &str, dark: bool) -> Option<()> {
    let mut definition = match craft::theme::format::parse(json.as_bytes()) {
        Ok(parsed) => {
            set_receive_diag("ok");
            parsed.theme
        }
        Err(_) => {
            set_receive_diag("parse-failed");
            return None;
        }
    };`],
]);

// --- 0012: diagnostic — the parse error itself on the canvas (temporary, with 0011) ---
edit("crates/ui-egui/src/moss.rs", [
  [`        Err(_) => {
            set_receive_diag("parse-failed");
            return None;
        }`,
   `        Err(e) => {
            set_receive_diag(&format!("parse-failed:{}", format!("{:?}", e).chars().take(180).collect::<String>()));
            return None;
        }`],
]);

if (misses.length > 0) {
  console.log("[pdf-diff] MISSES:");
  for (const m of misses) console.log(`[pdf-diff] ${m}`);
} else {
  console.log("[pdf-diff] every edit landed");
}
