// Build the review diff on the runner at the pinned revision.
import { readFileSync, writeFileSync } from "node:fs";
const web = "apps/figcraft-web/src/";
const ui = "crates/ui-egui/src/";
function edit(file: string, ...pairs: [string | RegExp, string][]) {
  let s = readFileSync(file, "utf8");
  for (const [pattern, value] of pairs) {
    const changed = s.replace(pattern, value);
    if (changed === s) throw new Error(`${file}: missed ${pattern}`);
    s = changed;
  }
  writeFileSync(file, s);
}
edit(ui+"lib.rs", ["pub mod theme;", "pub mod moss;\npub mod theme;"]);
edit(web+"web.rs", ["        let confirms_saves =", `        if let Some(chrome) = craft_web_host::web::EmbeddedChrome::from_canvas(canvas.as_ref())
            && chrome.host_bar
        {
            figcraft_ui_egui::moss::embed(chrome.command_key);
        }
        let confirms_saves =`],
["let empty = app_bridge.is_some() ||", "let empty = (app_bridge.is_some() && !figcraft_ui_egui::moss::embedded()) ||"]);
edit(web+"host.rs", ["                Message::Saved { id }", `                Message::Theme { theme, dark } => {
                    if figcraft_ui_egui::moss::receive(&theme, dark).is_some() {
                        repaint.request_repaint();
                    }
                    None
                }
                Message::Saved { id }`]);
edit(ui+"app.rs", ["        self.ui.dark = dark;", `        let dark = crate::moss::palette().map_or(dark, |t| t.dark);
        self.ui.dark = dark;`],
["        if !view_only {\n            tabs::tab_bar(self, ui);", "        if !view_only && !crate::moss::embedded() {\n            tabs::tab_bar(self, ui);"],
["        if !self.has_files() || self.ui.home {", `        if crate::moss::embedded() {
            self.ui.home = false;
        }
        if !self.has_files() || self.ui.home {`],
["            home::show(self, ui);", `            if crate::moss::embedded() {
                ui.centered_and_justified(|ui| { ui.label("Open a design to begin"); });
            } else {
                home::show(self, ui);
            }`]);
edit(ui+"theme.rs", ["    let pick = if c(BRAND)", "    let pick = if let Some(t) = crate::moss::palette() {\n        if c(t.text).contrast(c(page)) > c(t.accent_on).contrast(c(page)) { t.text } else { t.accent_on }\n    } else if c(BRAND)"],
["    ctx.data_mut(|d| d.insert_temp(tokens_id(), t));", "    let t = crate::moss::palette().unwrap_or(t);\n    ctx.data_mut(|d| d.insert_temp(tokens_id(), t));"],
["        w.corner_radius = egui::CornerRadius::same(5);", "        w.corner_radius = egui::CornerRadius::same(crate::moss::radius().unwrap_or(5));"],
[/egui::CornerRadius::same\(13\)/g, "egui::CornerRadius::same(crate::moss::radius().unwrap_or(13))"],
[/Stroke::new\(1\.0, ACCENT\)/g, "Stroke::new(1.0, t.focus)"],
[/TextStyle::(Body|Button), FontId::new\(11\.0,/g,"TextStyle::$1, FontId::new(if crate::moss::embedded() { 13.0 } else { 11.0 },"],
[/pub fn paint_(wordmark|app_icon)\([^\n]*\{\n/g,"$&    if crate::moss::embedded() { return; }\n"]);
edit(ui+"framework.rs", ['name: "FigCraft"', 'name: "Design"'], ["        FrameInput::new(root).commands", `        let root = match crate::moss::definition() {
            Some(def) => root.library_theme(def),
            None => root,
        };
        FrameInput::new(root).commands`]);
edit(ui+"toolbar.rs", ['    figcraft_engine::keymap::display(s, crate::shortcuts::platform())', `    let shown = figcraft_engine::keymap::display(s, crate::shortcuts::platform());
    match crate::moss::command() {
        Some("Cmd") => shown.replace("Ctrl", "Cmd").replace("Alt", "Option"),
        Some("Ctrl") => shown.replace("Cmd", "Ctrl"),
        _ => shown,
    }`]);
edit(ui+"dialogs.rs", [/^ *ui\.hyperlink_to\(.*(?:getartcraft|Discord).*\n/gm,""], [", part of the ArtCraft Crafting Apps.", "."], [" Made by the ArtCraft team and community.", ""]);
edit(ui+"app/commands.rs", ['self.services.open_url("https://getartcraft.com/apps/figcraft")', '{}']);
edit("apps/figcraft-web/index.html", [/FigCraft/g,"Design"]);
