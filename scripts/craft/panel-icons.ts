// Drawing handoff for the seven panels installed as standalone web packages.
// This produces data for the next editor builds. The downloaded packages are immutable.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import art from "../../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import panels from "../../vendor/craft/panel-icons.json" with { type: "json" };
import { enumPainter } from "./ui-icons";

type Icon = keyof typeof art.paths;
export type Panel = keyof typeof panels;
export const panelNames = Object.keys(panels) as Panel[];

export function panelControls(id: Panel) {
  const panel = panels[id];
  const { downloads } = JSON.parse(readFileSync(join(import.meta.dir, "../../plugins", panel.plugin, "moss.json"), "utf8"));
  const url = `https://github.com/storytold/${id}/releases/download/${panel.tag}/${id}-web-${panel.tag.slice(1)}.zip`;
  if (downloads[id]?.url !== url) throw new Error(`Review ${panel.panel}'s icon names for its new web build`);
  const result = new Map<string, Icon>();
  for (const [drawing, names] of Object.entries(panel.controls)) {
    if (!Object.hasOwn(art.paths, drawing)) throw new Error(`Unknown MOSS drawing: ${drawing}`);
    for (const name of names) {
      if (!/^[a-zA-Z][a-zA-Z0-9._-]*$/.test(name) || result.has(name)) throw new Error(`Bad or duplicate ${id} name: ${name}`);
      result.set(name, drawing as Icon);
    }
  }
  return result;
}

function drawing(name: Icon) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${art.grid}" height="${art.grid}" viewBox="0 0 ${art.grid} ${art.grid}" fill="none" stroke="currentColor" stroke-width="${art.stroke}" stroke-linecap="round" stroke-linejoin="round"><path d="${art.paths[name]}"/></svg>`;
}

// Keep the editor's enum variant or registry key. Never generate an anonymous wildcard
// arm for a new enum variant. A registry can also hold artwork from the person's file.
export function panelSource(id: Panel, controls = panelControls(id)): string {
  if (id === "deckcraft" || id === "lightcraft" || id === "filmcraft" || id === "effectcraft")
    return enumPainter(Object.fromEntries(controls), id === "lightcraft");
  const names: Record<string, readonly string[]> = panels[id].controls;
  const arms = Object.entries(names).map(([name, aliases]) =>
    `        ${aliases.map(key => JSON.stringify(key)).join(" | ")} => Some(r#"${drawing(name as Icon)}"#),`);
  return `// MOSS's controls for ${panels[id].panel}.
pub(super) fn svg(name: &str) -> Option<&'static str> {
    match name {
${arms.join("\n")}
        _ => None,
    }
}
`;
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
  for (const name of drawings) writeFileSync(join(dir, "svg", name + ".svg"), drawing(name) + "\n");
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir) throw new Error("Expected an output folder");
  exportPanels(dir);
}
