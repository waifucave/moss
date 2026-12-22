// Control names for three bundled editors and four separately downloaded panels.
// A name belongs to a particular source revision. Only the MOSS kit contributes geometry.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import art from "../../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import panels from "../../vendor/craft/panel-icons.json" with { type: "json" };
import pins from "../../vendor/craft/pins.json" with { type: "json" };
import { drawnPath, enumPainter, namedPainter } from "./ui-icons";

/** A kit drawing by name, or `<name>:filled` (ui-icons.ts). */
type Icon = string;
export type Panel = keyof typeof panels;
export const panelNames = Object.keys(panels) as Panel[];

export function bundledPanel(id: Panel): id is "vectorcraft" | "pdfcraft" | "lightcraft" {
  return id === "vectorcraft" || id === "pdfcraft" || id === "lightcraft";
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

export function checkBundledRegistry(id: "vectorcraft" | "pdfcraft", source: string, controls: ReadonlyMap<string, string>) {
  if (id === "vectorcraft") checkVectorKeys(source, controls);
  else checkNames("PDF", source, /^\s*icon!\(\s*"([\w.-]+)"/gm, 91, controls);
}

export function panelControls(id: Panel) {
  const panel = panels[id];
  if (bundledPanel(id)) {
    const source = pins.editors[id];
    if (source.repo !== "storytold/" + id || source.tag !== panel.tag || source.commit !== panel.commit ||
        ("libsRev" in panel && source.libsRev !== panel.libsRev)) {
      throw new Error(`Review ${panel.panel}'s icon names for its new source revision`);
    }
  } else {
    const { downloads } = JSON.parse(readFileSync(join(import.meta.dir, "../../plugins", panel.plugin, "moss.json"), "utf8"));
    const url = `https://github.com/storytold/${id}/releases/download/${panel.tag}/${id}-web-${panel.tag.slice(1)}.zip`;
    if (downloads[id]?.url !== url) throw new Error(`Review ${panel.panel}'s icon names for its new web build`);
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
  if (id === "deckcraft" || id === "lightcraft" || id === "filmcraft" || id === "effectcraft")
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
