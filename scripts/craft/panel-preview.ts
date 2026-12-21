// The optional CI picture job uses the sources of the seven separately packaged panels.
// The running app, its manifests and its normal download path do not read this file.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import panels from "../../vendor/craft/panel-icons.json" with { type: "json" };
import { cargoPatchSection, checkout, libsMembers, putCraftFonts, readPins } from "./prepare";
import { panelControls, panelNames, panelSource, type Panel } from "./panel-icons";
import { namedPainter } from "./ui-icons";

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
  lightcraft: {
    signature: "fn paint_with(p: &Painter, rect: Rect, icon: Icon, color: Color32, turn: Option<(f32, f32)>) {",
    args: "p, rect, icon, color, turn",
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
  const signature = "if let Some(icon) = SvgIcon::of(tokens, direction, side, id, spec.mirror) {";
  return insertAt(source, signature, `                if moss_icons::known(id.name()) {
                    return moss_icons::paint(painter, square, id.name(), color, icon.mirrored);
                }`) + "\nmod moss_icons;\n";
}

// Documents also routes its text formatting controls through a typed glyph.
export function connectText(source: string) {
  const signature = "fn paint(&self, painter: &Painter, tokens: &UiTokens, rect: Rect, color: Color32, _mirrored: bool) {";
  return insertAt(source, signature, `        if super::moss_icons::known(self.0) {
            return super::moss_icons::paint(painter, rect, self.0, color, _mirrored);
        }`);
}

// The runner needs evidence that the pictured canvas drew the new ink. Report
// one constant marker only after the actual painter submitted a visible shape.
// This helper is excluded from all exported artwork and the two bundled editors.
export function observed(rust: string): string {
  const hook = "            p.add(Shape::line(points, pen));\n        }\n    }";
  return insertAt(rust, hook, `    #[cfg(target_arch = "wasm32")]
    {
        static FIRST: std::sync::Once = std::sync::Once::new();
        FIRST.call_once(|| mark("MOSS panel icon drawn"));
    }`) + `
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

function install(crate: string, mod: string, rust: string, bindgen: string) {
  const output = join(crate, "src", mod, "moss_icons.rs");
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, observed(rust));
  // Use the wasm-bindgen version the editor already locks for this web app.
  appendFileSync(join(crate, "Cargo.toml"), `\n[target.'cfg(target_arch = "wasm32")'.dependencies.wasm-bindgen]\nversion = "=${bindgen}"\n`);
}

export function bindingVersion(lock: string) {
  const versions = [...lock.matchAll(/^name = "wasm-bindgen"\r?\nversion = "(0\.2\.\d+)"$/gm)];
  if (versions.length !== 1) throw new Error("Expected one wasm-bindgen version in Cargo.lock");
  return versions[0]![1]!;
}

function prepare(id: Panel, root: string, env: string) {
  const pin = panels[id];
  const controls = panelControls(id);
  const dir = join(root, id);
  const pins = readPins();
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
    const code = namedPainter(controls);
    edit(join(contract, "src/primitives/icon.rs"), connectRegistry);
    install(contract, "primitives/icon", code, bindgen);
    appendFileSync(join(dir, ".cargo/config.toml"), "\n" + cargoPatchSection(libsMembers(libs)));
    if (id === "wordcraft") {
      appendFileSync(icons, "\nmod moss_icons;\n");
      edit(join(ui, "src/icons/glyphs.rs"), connectText);
      install(ui, "icons", code, bindgen);
    }
  } else {
    if (!(id in paint)) throw new Error(`No toolbar entry point for ${id}`);
    edit(icons, source => connectEnum(id as keyof typeof paint, source));
    install(ui, "icons", panelSource(id, controls), bindgen);
  }
  const fonts = join(root, "craft-fonts");
  putCraftFonts(fonts, pins.craftFonts!);
  appendFileSync(env, `CRAFT_FONTS_DIR=${fonts}\nCRAFT_FONTS_REQUIRED=1\nWASM_BINDGEN_VERSION=${bindgen}\n`);
  console.log(`Prepared ${controls.size} controls for ${pin.panel} at ${pin.tag}`);
}

if (import.meta.main) {
  const id = panelNames.find(name => name === process.argv[2]);
  if (!id || process.env.GITHUB_ACTIONS !== "true" || process.env.GITHUB_WORKFLOW !== "picture-craft" || !process.env.GITHUB_ENV)
    throw new Error("Only the editor picture job prepares preview canvases");
  prepare(id, resolve(".craft-work"), process.env.GITHUB_ENV);
}
