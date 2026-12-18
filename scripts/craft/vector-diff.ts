// Derive the VectorCraft MOSS patches on the runner at the pinned revision (deleted once the patches are saved).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2] ?? ".craft-work/vectorcraft";
const misses: string[] = [];

function edit(rel: string, pairs: [string | RegExp, string][], global = false): void {
  const file = join(root, rel);
  let s = readFileSync(file, "utf8");
  for (const [pattern, value] of pairs) {
    const re = pattern instanceof RegExp ? (global ? new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`) : pattern) : pattern;
    const changed = typeof re === "string" ? s.replace(re, value) : s.replace(re, value);
    if (changed === s) misses.push(`${rel}: missed ${String(pattern).slice(0, 90)}`);
    s = changed;
  }
  writeFileSync(file, s);
}

// --- 0001: the host theme, the palette over the framework root, the page name ---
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

edit("crates/ui-egui/src/lib.rs", [["\npub mod theme;\n", "\npub mod moss;\npub mod theme;\n"]]);

edit("crates/ui-egui/src/theme.rs", [
  [`pub fn root_theme(prefs: &Prefs) -> (ThemeId, ModeChoice, Option<Rgba>) {
    let brightness = Brightness::parse(&prefs.ui_brightness).unwrap_or_default();`,
   `pub fn root_theme(prefs: &Prefs) -> (ThemeId, ModeChoice, Option<Rgba>) {
    if let Some(dark) = crate::moss::dark() {
        return (theme_id("craft.artcraft"), if dark { ModeChoice::Dark } else { ModeChoice::Light }, None);
    }
    let brightness = Brightness::parse(&prefs.ui_brightness).unwrap_or_default();`],
]);

edit("crates/ui-egui/src/app.rs", [
  ["    let mut root = RootEnv::new().theme(theme).mode(mode).accent(accent).scale(Scale::new(scaling)).tooltips(prefs.show_tool_tips);",
   `    let mut root = RootEnv::new().theme(theme).mode(mode).accent(accent).scale(Scale::new(scaling)).tooltips(prefs.show_tool_tips);
    if let Some(def) = crate::moss::definition() {
        root = root.library_theme(def);
    }`],
]);

edit("apps/vectorcraft-web/index.html", [
  ['<meta name="apple-mobile-web-app-title" content="VectorCraft">', '<meta name="apple-mobile-web-app-title" content="Vector">'],
  ["<title>VectorCraft</title>", "<title>Vector</title>"],
  [/[^\n]*rel="copy-file"[^\n]*\n/, ""],
  [/[^\n]*rel="(icon|apple-touch-icon)"[^\n]*\n/, ""],
  ["Loading VectorCraft&hellip;", "Loading Vector&hellip;"],
  ["background: #262626;", "background: #f4f4f4;"],
  ["  </style>", "    @media (prefers-color-scheme: dark) { html, body { background: #262626; } }\n  </style>"],
], true);

// --- 0002: no upstream chrome of its own in the hosted page, and no upstream names anywhere ---
edit("crates/ui-egui/src/app.rs", [
  [".title_bar_if(true, |_| None, chrome::app_bar)", ".title_bar_if(!crate::moss::embedded(), |_| None, chrome::app_bar)"],
  ["if !presenting && let Ok(mut app) = app.try_borrow_mut() {", "if !presenting && !crate::moss::embedded() && let Ok(mut app) = app.try_borrow_mut() {"],
]);

edit("crates/engine/src/cmd/help.rs", [
  ['pub const DISCORD_URL: &str = "https://discord.gg/artcraft";', 'pub const DISCORD_URL: &str = "";'],
  ['pub const WEBSITE_URL: &str = "https://getartcraft.com";', 'pub const WEBSITE_URL: &str = "";'],
  ["Join Our Discord", "Community"],
  ["VectorCraft on getartcraft.com", "Web page"],
  ["the ArtCraft community Discord", "the community"],
]);

edit("apps/vectorcraft-web/Cargo.toml", [
  ['"CustomEventInit", "ErrorEvent",', '"CustomEvent", "CustomEventInit", "ErrorEvent",'],
]);

edit("apps/vectorcraft-web/src/web.rs", [
  [`    let Some(canvas) = element(CANVAS_ID).and_then(|e| e.dyn_into::<web_sys::HtmlCanvasElement>().ok()) else {
        log::error!("missing <canvas id=\\"{CANVAS_ID}\\">");
        return;
    };`,
   `    let Some(canvas) = element(CANVAS_ID).and_then(|e| e.dyn_into::<web_sys::HtmlCanvasElement>().ok()) else {
        log::error!("missing <canvas id=\\"{CANVAS_ID}\\">");
        return;
    };
    if canvas.get_attribute("data-host").as_deref() == Some("page")
        && canvas.get_attribute("data-chrome").as_deref() == Some("none")
    {
        let key = match canvas.get_attribute("data-command-key").as_deref() {
            Some("Cmd") => "Cmd",
            _ => "Ctrl",
        };
        vectorcraft_ui_egui::moss::embed(key);
    }`],
  ["                *host.ctx.borrow_mut() = Some(ctx.clone());",
   `                *host.ctx.borrow_mut() = Some(ctx.clone());
                watch_theme(&page, ctx);`],
  ["fn fresh_canvas(old: &web_sys::HtmlCanvasElement)",
   `/// Hear the host page's theme (vectorcraft:theme events on the canvas: the theme as JSON text and its
/// appearance), and repaint once it is taken.
fn watch_theme(canvas: &web_sys::HtmlCanvasElement, ctx: &egui::Context) {
    let ctx = ctx.clone();
    let on_theme = wasm_bindgen::closure::Closure::<dyn FnMut(web_sys::CustomEvent)>::new(move |event: web_sys::CustomEvent| {
        let detail = event.detail();
        let get = |k: &str| js_sys::Reflect::get(&detail, &wasm_bindgen::JsValue::from_str(k)).ok()?.as_string();
        let (Some(theme), Some(appearance)) = (get("theme"), get("appearance")) else { return };
        let dark = match appearance.as_str() {
            "dark" => true,
            "light" => false,
            _ => return,
        };
        if vectorcraft_ui_egui::moss::receive(&theme, dark).is_some() {
            ctx.request_repaint();
        }
    });
    if let Err(e) = canvas.add_event_listener_with_callback("vectorcraft:theme", on_theme.as_ref().unchecked_ref()) {
        log::error!("couldn't watch for the host theme: {e:?}");
    }
    on_theme.forget();
}

fn fresh_canvas(old: &web_sys::HtmlCanvasElement)`],
  ['"VectorCraft failed to start:', '"Vector failed to start:'],
]);

edit("crates/ui-egui/src/menus/model.rs", [
  [`pub(crate) fn home_showing(app: &VectorcraftApp) -> bool {
    app.ui.home.is_some() || (app.session.active().is_none() && app.session.prefs.show_home_screen)`,
   `pub(crate) fn home_showing(app: &VectorcraftApp) -> bool {
    if crate::moss::embedded() {
        return false;
    }
    app.ui.home.is_some() || (app.session.active().is_none() && app.session.prefs.show_home_screen)`],
]);

edit("crates/ui-egui/src/community.rs", [
  ['Button::new(tl!("Discord")).icon(icon).tooltip(tl!("Join the ArtCraft community on Discord (discord.gg/artcraft)")).show(ui)',
   'Button::new(tl!("Community")).icon(icon).tooltip(tl!("Join our community")).show(ui)'],
  ['tl!("ArtCraft website")', 'tl!("Website")'],
  ['tl!("VectorCraft on getartcraft.com")', 'tl!("Web page")'],
]);

edit("crates/ui-egui/src/credits.rs", [
  ["Part of ArtCraft. MIT OR Apache-2.0. Fonts: Source Sans 3, Inter, JetBrains Mono (OFL). Icons: Lucide (ISC) + VectorCraft.",
   "MIT OR Apache-2.0. Fonts: Source Sans 3, Inter, JetBrains Mono (OFL). Icons: Lucide (ISC)."],
  ['tl!("Join our Discord")', 'tl!("Join our community")'],
]);

edit("crates/ui-egui/src/menus/tree.rs", [
  ["Join Our Discord", "Community"],
  ["ArtCraft Website", "Website"],
  ["VectorCraft on getartcraft.com", "Web page"],
], true);

edit("crates/ui-egui/src/canvas/home.rs", [["Join our Discord", "Join our community"]], true);

edit("crates/ui-egui/src/prefs_dialog/model.rs", [
  ["The ArtCraft Launcher's Settings › AI agents switch", "The launcher's Settings › AI agents switch"],
  ['"agents AI MCP ArtCraft Launcher control port folders"', '"agents AI MCP control port folders"'],
]);

edit("crates/ui-egui/src/updates_ui.rs", [
  ['tl!("VectorCraft Nightly\'s updates come from ArtCraft Launcher.")', 'tl!("Updates come from the launcher.")'],
]);

if (misses.length > 0) {
  console.log("[vector-diff] MISSES:");
  for (const m of misses) console.log(`[vector-diff] ${m}`);
} else {
  console.log("[vector-diff] every edit landed");
}
