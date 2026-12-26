// Control names for the eight editors outside icons.json (Sheets and Design are there).
// A name belongs to a particular source revision. Only the MOSS kit contributes geometry.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import art from "../../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import panels from "../../vendor/craft/panel-icons.json" with { type: "json" };
import pins from "../../vendor/craft/pins.json" with { type: "json" };
import { drawnPath, enumPainter, namedPainter } from "./ui-icons";

/** A kit drawing by name, or `<name>:filled` (ui-icons.ts). */
type Icon = string;
export type Panel = keyof typeof panels;
export const panelNames = Object.keys(panels) as Panel[];

/** Editors that look their icons up by name in craft-libs' registry (and those of the page's own set beside it). */
export function registryPanel(id: string): id is "vectorcraft" | "pdfcraft" | "wordcraft" | "photocraft" {
  return id === "vectorcraft" || id === "pdfcraft" || id === "wordcraft" || id === "photocraft";
}

/** Editors whose icons are an enum of their own, one drawing a variant. */
export function enumPanel(id: string): id is "deckcraft" | "lightcraft" | "filmcraft" | "effectcraft" {
  return id === "deckcraft" || id === "lightcraft" || id === "filmcraft" || id === "effectcraft";
}

// Use the lookup keys the renderer receives. No path or colour from the
// upstream registries is used to make a MOSS drawing.
export function checkNames(label: string, text: string, keys: RegExp, count: number, controls: ReadonlyMap<string, string>) {
  const names = new Set([...text.matchAll(keys)].map(m => m[1]!));
  for (const key of names) if (!controls.has(key)) throw new Error(`Missing MOSS ${label} drawing for ${key}`);
  if (names.size !== count) throw new Error(`Expected ${count} registered ${label} commands, found ${names.size}`);
}

export function checkVectorKeys(registry: string, controls: ReadonlyMap<string, string>) {
  checkNames("Vector", registry, /\(\s*"([a-zA-Z0-9._-]+)"\s*,/g, 294, controls);
  const rail = panels.vectorcraft.rail.map(key => controls.get(key));
  if (rail.length !== 22 || rail.includes(undefined) || new Set(rail).size !== 22)
    throw new Error("The Vector panel column needs 22 distinct drawings");
}

export function checkBundledRegistry(id: "vectorcraft" | "pdfcraft" | "wordcraft" | "photocraft", source: string, controls: ReadonlyMap<string, string>, glyphs = "") {
  if (id === "vectorcraft") checkVectorKeys(source, controls);
  else if (id === "pdfcraft") checkNames("PDF", source, /^\s*icon!\(\s*"([\w.-]+)"/gm, 91, controls);
  else if (id === "photocraft") checkNames("Photo", source, /^\s*\(\s*"([\w.-]+)"\s*,\s*include_bytes!/gm, 48, controls);
  else {
    checkNames("Documents", source, /^\s*\(\s*"([\w.-]+)"\s*,\s*include_bytes!/gm, 328, controls);
    checkNames("formatting", glyphs, /\bTextIcon\("([\w.-]+)"\)/g, 62, panelControls("wordcraft"));
  }
}

export function panelControls(id: Panel) {
  const panel = panels[id];
  const source = pins.editors[id];
  if (source.repo !== "storytold/" + id || source.tag !== panel.tag || source.commit !== panel.commit ||
      ("libsRev" in panel && source.libsRev !== panel.libsRev)) {
    throw new Error(`Review ${panel.panel}'s icon names for its new source revision`);
  }
  const result = new Map<string, Icon>();
  for (const [drawing, names] of Object.entries(panel.controls)) {
    if (!drawnPath(drawing)) throw new Error(`Unknown MOSS drawing: ${drawing}`);
    for (const name of names) {
      if (!/^[a-zA-Z][a-zA-Z0-9._-]*$/.test(name) || result.has(name)) throw new Error(`Bad or duplicate ${id} name: ${name}`);
      result.set(name, drawing as Icon);
    }
  }
  return result;
}

function drawing(name: Icon) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${art.grid}" height="${art.grid}" viewBox="0 0 ${art.grid} ${art.grid}" fill="${name.endsWith(":filled") ? "currentColor" : "none"}" stroke="currentColor" stroke-width="${art.stroke}" stroke-linecap="round" stroke-linejoin="round"><path d="${drawnPath(name)}"/></svg>`;
}

// Keep the editor's enum variant or registry key. Never generate an anonymous wildcard
// arm for a new enum variant. A registry can also hold artwork from the person's file.
export function panelSource(id: Panel, controls = panelControls(id)): string {
  if (enumPanel(id))
    return enumPainter(Object.fromEntries(controls), id === "lightcraft");
  return namedPainter(controls);
}

export function exportPanels(dir: string) {
  const drawings = new Set<Icon>();
  mkdirSync(join(dir, "svg"), { recursive: true });
  for (const id of panelNames) {
    const controls = panelControls(id);
    const folder = join(dir, `${id}-${panels[id].tag}`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "moss_icons.rs"), panelSource(id, controls));
    writeFileSync(join(folder, "controls.json"), JSON.stringify(Object.fromEntries(controls), null, 2) + "\n");
    for (const name of controls.values()) drawings.add(name);
  }
  for (const name of drawings) writeFileSync(join(dir, "svg", name.replace(":", "-") + ".svg"), drawing(name) + "\n");
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir) throw new Error("Expected an output folder");
  exportPanels(dir);
}
