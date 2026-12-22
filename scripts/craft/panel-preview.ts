// Picture the seven additional canvases: an editor's regular preparation, with
// only the picture observer added afterwards.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import panels from "../../vendor/craft/panel-icons.json" with { type: "json" };
import { prepareCraft } from "./prepare";
import { enumPanel, panelControls, panelNames, type Panel } from "./panel-icons";

export function insertAt(source: string, anchor: string, extra: string) {
  const offset = source.indexOf(anchor);
  if (offset < 0 || offset !== source.lastIndexOf(anchor)) throw new Error(`Expected one editor entry point: ${anchor}`);
  const end = offset + anchor.length;
  return source.slice(0, end) + "\n" + extra + source.slice(end);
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

async function prepare(id: Panel, root: string, env: string) {
  const pin = panels[id];
  const controls = panelControls(id);
  const dir = join(root, id);
  await prepareCraft(["fetch", "--editor", id, "--into", root]);
  const bindgen = bindingVersion(readFileSync(join(dir, "Cargo.lock"), "utf8"));
  const contract = join(root, "libs/crates/ui-contract"), ui = join(dir, "crates/ui-egui");
  const watch = (crate: string, mod: string, rail: readonly string[] = [], group?: "Vector" | "Font") =>
    install(crate, mod, readFileSync(join(crate, "src", mod, "moss_icons.rs"), "utf8"), bindgen, rail, group);
  if (id === "wordcraft") {
    const font = [...new Set(panels.wordcraft.fontRows.flat())];
    watch(contract, "primitives/icon", font, "Font");
    watch(ui, "icons", font, "Font");
    watch(join(root, "libs/crates/ui-widgets"), "controls/disclosure", font, "Font");
  } else if (enumPanel(id)) watch(ui, "icons");
  else watch(contract, "primitives/icon", id === "vectorcraft" ? panels.vectorcraft.rail : []);
  appendFileSync(env, `WASM_BINDGEN_VERSION=${bindgen}\n`);
  console.log(`Prepared ${controls.size} controls for ${pin.panel} at ${pin.tag}`);
}

if (import.meta.main) {
  const id = panelNames.find(name => name === process.argv[2]);
  if (!id || process.env.GITHUB_ACTIONS !== "true" || process.env.GITHUB_WORKFLOW !== "picture-craft" || !process.env.GITHUB_ENV)
    throw new Error("Only the editor picture job prepares preview canvases");
  await prepare(id, resolve(".craft-work"), process.env.GITHUB_ENV);
}
