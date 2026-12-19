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

if (misses.length > 0) {
  console.log("[pdf-diff] MISSES:");
  for (const m of misses) console.log(`[pdf-diff] ${m}`);
} else {
  console.log("[pdf-diff] every edit landed");
}
