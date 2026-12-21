// Picture the seven additional canvases. Where MOSS already builds an editor,
// run its regular preparation and add only the picture observer afterwards.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import panels from "../../vendor/craft/panel-icons.json" with { type: "json" };
import { cargoPatchSection, checkout, libsMembers, prepareCraft, prepareDisclosures, putCraftFonts, readPins } from "./prepare";
import { bundledPanel, checkNames, panelControls, panelNames, panelSource, type Panel } from "./panel-icons";
import { commonControls, namedPainter } from "./ui-icons";

export function insertAt(source: string, anchor: string, extra: string) {
  const offset = source.indexOf(anchor);
  if (offset < 0 || offset !== source.lastIndexOf(anchor)) throw new Error(`Expected one editor entry point: ${anchor}`);
  const end = offset + anchor.length;
  return source.slice(0, end) + "\n" + extra + source.slice(end);
}

// Keep the editor's state, disabled appearance and rotation. These are entry point
// signatures only. None of the previous drawing routines contribute to the new paths.
const paint = {
  deckcraft: {
    signature: "pub fn paint(painter: &egui::Painter, rect: egui::Rect, icon: Icon, ink: egui::Color32, disabled: bool) {",
    args: "painter, rect, icon, if disabled { ink.gamma_multiply(0.35) } else { ink }",
  },
  filmcraft: {
    signature: "pub fn paint(painter: &Painter, rect: Rect, icon: Icon, color: Color32) {",
    args: "painter, rect, icon, color",
  },
  effectcraft: {
    signature: "pub fn paint(painter: &Painter, rect: Rect, icon: Icon, color: Color32) {",
    args: "painter, rect, icon, color",
  },
};

export function connectEnum(id: keyof typeof paint, source: string) {
  const { signature, args } = paint[id];
  return insertAt(source, signature, `    if cfg!(target_arch = "wasm32") {
        return moss_icons::paint(${args});
    }`) + "\nmod moss_icons;\n";
}

// An editor can also use this registry for its document or for third-party commands.
// Preserve the registry lookup and direction. Replace only a recognised toolbar entry.
export function connectRegistry(source: string) {
  const latest = source.includes("enum LayerInks {");
  const signature = latest ? "fn paint_in(&self, painter: &Painter, square: Rect, inks: LayerInks, fit: bool) {"
    : "pub(crate) fn paint_layers(&self, painter: &Painter, square: Rect, inks: LayerInks) {";
  const ink = latest ? "match inks { LayerInks::Single(ink) | LayerInks::Layered { ink, .. } => ink }" : "inks.ink";
  return insertAt(source, signature, `        let name = svg_set::moss_control_name(self.entry);
        if moss_icons::known(name) {
            let ink = ${ink};
            return moss_icons::paint(painter, square, name, ink, self.mirrored);
        }`) + "\nmod moss_icons;\n";
}

// Documents also routes its text formatting controls through a typed glyph.
export function connectText(source: string) {
  const signature = "fn paint(&self, painter: &Painter, tokens: &UiTokens, rect: Rect, color: Color32, _mirrored: bool) {";
  return insertAt(source, signature, `        if super::moss_icons::known(self.0) {
            return super::moss_icons::paint(painter, rect, self.0, color, _mirrored);
        }`);
}

// Picture builds only. Signal after a visible drawing, then record the
// positions of the known panel controls without emitting any document data.
export function observed(rust: string, rail: readonly string[] = [], group: "Vector" | "Font" = "Vector"): string {
  const hook = "            p.add(Shape::line(points, pen));\n        }\n    }";
  return insertAt(rust, hook, `    #[cfg(target_arch = "wasm32")]
    {
        static FIRST: std::sync::Once = std::sync::Once::new();
        FIRST.call_once(|| mark("MOSS panel icon drawn"));${rail.length ? "\n        observe_rail(icon, rect);" : ""}
    }`) + (rail.length ? `
#[cfg(target_arch = "wasm32")]
fn observe_rail(icon: &str, rect: Rect) {
    let slot: u8 = match icon {
${rail.map((name, i) => `        ${JSON.stringify(name)} => ${i},`).join("\n")}
        _ => return,
    };
    let (x, y) = (rect.center().x.round() as i32, rect.center().y.round() as i32);
    if !(${group === "Vector" ? "620..1240" : "0..610"}).contains(&x) || !(0..${group === "Vector" ? 800 : 170}).contains(&y) { return; }
    std::thread_local! {
        static SEEN: std::cell::RefCell<std::collections::BTreeSet<(u8, i32, i32)>> = Default::default();
    }
    if SEEN.with(|set| set.borrow_mut().insert((slot, x, y))) {
        mark(&format!("MOSS ${group} ink {slot} {x} {y}"));
    }
}
` : "") + `
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::wasm_bindgen;

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = console, js_name = info)]
    fn mark(message: &str);
}
`;
}

function edit(file: string, transform: (s: string) => string) {
  const source = readFileSync(file, "utf8");
  writeFileSync(file, transform(source));
}

function install(crate: string, mod: string, rust: string, bindgen: string, rail?: readonly string[], group?: "Vector" | "Font") {
  const output = join(crate, "src", mod, "moss_icons.rs");
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, observed(rust, rail, group));
  // Use the wasm-bindgen version the editor already locks for this web app.
  appendFileSync(join(crate, "Cargo.toml"), `\n[target.'cfg(target_arch = "wasm32")'.dependencies.wasm-bindgen]\nversion = "=${bindgen}"\n`);
}

export function bindingVersion(lock: string) {
  const versions = [...lock.matchAll(/^name = "wasm-bindgen"\r?\nversion = "(0\.2\.\d+)"$/gm)];
  if (versions.length !== 1) throw new Error("Expected one wasm-bindgen version in Cargo.lock");
  return versions[0]![1]!;
}

export function lockedMembers(lock: string, rev: string) {
  const members = new Set<string>();
  for (const entry of lock.split("[[package]]")) {
    if (!entry.includes('source = "git+https://github.com/storytold/craft-libs') || !entry.includes("#" + rev + '"')) continue;
    const name = entry.match(/^name = "([a-zA-Z0-9_-]+)"/m)?.[1];
    if (name) members.add(name);
  }
  return members;
}

async function prepare(id: Panel, root: string, env: string) {
  const pin = panels[id];
  const controls = panelControls(id);
  const dir = join(root, id);
  const pins = readPins();
  if (bundledPanel(id)) {
    await prepareCraft(["fetch", "--editor", id, "--into", root]);
    const bindgen = bindingVersion(readFileSync(join(dir, "Cargo.lock"), "utf8"));
    const [crate, mod] = id === "lightcraft"
      ? [join(dir, "crates/ui-egui"), "icons"] as const
      : [join(root, "libs/crates/ui-contract"), "primitives/icon"] as const;
    const rust = readFileSync(join(crate, "src", mod, "moss_icons.rs"), "utf8");
    install(crate, mod, rust, bindgen, id === "vectorcraft" ? panels.vectorcraft.rail : []);
    appendFileSync(env, `WASM_BINDGEN_VERSION=${bindgen}\n`);
    console.log(`Prepared ${controls.size} controls for ${pin.panel} at ${pin.tag}`);
    return;
  }
  checkout("storytold/" + id, pin.commit, dir);
  const lock = readFileSync(join(dir, "Cargo.lock"), "utf8");
  const bindgen = bindingVersion(lock);
  const ui = join(dir, "crates/ui-egui");
  const icons = join(ui, "src/icons.rs");
  if ("libsRev" in pin) {
    const libs = join(root, "libs");
    const contract = join(libs, "crates/ui-contract");
    if (!lock.includes("#" + pin.libsRev + '"')) throw new Error(`${id} does not lock the selected craft-libs`);
    checkout(pins.libs.repo, pin.libsRev, libs);
    prepareDisclosures(libs, pins);
    const font = id === "wordcraft" ? [...new Set(panels.wordcraft.fontRows.flat())] : [];
    const names = commonControls(readFileSync(join(contract, "icons/icons.toml"), "utf8"));
    if (!(id in paint)) for (const [command, drawing] of controls) names.set(command, drawing);
    edit(join(contract, "src/primitives/icon.rs"), connectRegistry);
    appendFileSync(join(contract, "src/primitives/svg_set.rs"), `
pub(super) fn moss_control_name(entry: Entry) -> &'static str {
    match entry {
        Entry::Catalog(index) => names()[index],
        Entry::App { set, icon } => app_icon(set, icon).0,
    }
}
`);
    if (id === "wordcraft") {
      checkNames("Documents", readFileSync(icons, "utf8"), /^\s*\(\s*"([\w.-]+)"\s*,\s*include_bytes!/gm, 330, names);
      checkNames("formatting", readFileSync(join(ui, "src/icons/glyphs.rs"), "utf8"), /\bTextIcon\("([\w.-]+)"\)/g, 62, controls);
    }
    install(contract, "primitives/icon", namedPainter(names), bindgen, font, "Font");
    // Media editors lock some unrelated format crates at a different revision.
    // Redirect just the packages belonging to this UI revision.
    const packages = lockedMembers(lock, pin.libsRev);
    const members = libsMembers(libs).filter(m => packages.has(m.name));
    if (!members.some(m => m.name === "craft-ui-contract")) throw new Error(`${id} is missing the UI registry`);
    appendFileSync(join(dir, ".cargo/config.toml"), "\n" + cargoPatchSection(members));
    if (id === "wordcraft") {
      appendFileSync(icons, "\nmod moss_icons;\n");
      edit(join(ui, "src/icons/glyphs.rs"), connectText);
      install(ui, "icons", namedPainter(controls), bindgen, font, "Font");
      const widgets = join(libs, "crates/ui-widgets");
      const widgetRust = readFileSync(join(widgets, "src/controls/disclosure/moss_icons.rs"), "utf8");
      install(widgets, "controls/disclosure", widgetRust, bindgen, font, "Font");
    }
  }
  if (id in paint) {
    edit(icons, source => connectEnum(id as keyof typeof paint, source));
    install(ui, "icons", panelSource(id, controls), bindgen);
  }
  const fonts = join(root, "craft-fonts");
  putCraftFonts(fonts, pins.craftFonts!, id);
  appendFileSync(env, `CRAFT_FONTS_DIR=${fonts}\nCRAFT_FONTS_REQUIRED=1\nWASM_BINDGEN_VERSION=${bindgen}\n`);
  console.log(`Prepared ${controls.size} controls for ${pin.panel} at ${pin.tag}`);
}

if (import.meta.main) {
  const id = panelNames.find(name => name === process.argv[2]);
  if (!id || process.env.GITHUB_ACTIONS !== "true" || process.env.GITHUB_WORKFLOW !== "picture-craft" || !process.env.GITHUB_ENV)
    throw new Error("Only the editor picture job prepares preview canvases");
  await prepare(id, resolve(".craft-work"), process.env.GITHUB_ENV);
}
