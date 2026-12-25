import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import art from "../../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import built from "../../vendor/craft/icons.json" with { type: "json" };
import panels from "../../vendor/craft/panel-icons.json" with { type: "json" };
import pins from "../../vendor/craft/pins.json" with { type: "json" };
import { drawnPath } from "./ui-icons";
import { checkBundledRegistry, exportPanels, panelControls, panelNames, type Panel } from "./panel-icons";

const counts = {
  wordcraft: 375, deckcraft: 245, vectorcraft: 405, pdfcraft: 91,
  lightcraft: 86, filmcraft: 102, effectcraft: 106, photocraft: 48,
} satisfies Record<Panel, number>;

test("Paste is the ordinary kit drawing in each editor, independent of its slot in the ribbon", () => {
  expect(panelControls("wordcraft").get("paste")).toBe("paste");
  expect(panelControls("deckcraft").get("Paste")).toBe("paste");
  expect(panelControls("pdfcraft").get("clipboard-paste")).toBe("paste");
  expect(built.gridcraft.Paste).toBe("paste");
  expect(art.paths.paste).not.toBe(art.paths.copy);
  expect(art.paths.paste).not.toBe(art.paths.clipboard);
});

test("every panel's names are for the source revision MOSS builds", () => {
  for (const id of panelNames) {
    expect(pins.editors[id].commit).toBe(panels[id].commit);
    expect(panelControls(id).size).toBe(counts[id]);
  }
  expect(() => checkBundledRegistry("pdfcraft", 'icon!("absent", ...)', panelControls("pdfcraft"))).toThrow("Missing MOSS PDF drawing");
  expect(() => checkBundledRegistry("pdfcraft", 'icon!("clipboard-paste", ...)', panelControls("pdfcraft"))).toThrow("Expected 91");
  expect(() => checkBundledRegistry("wordcraft", '    ("absent", include_bytes!("a.svg")),', panelControls("wordcraft"))).toThrow("Missing MOSS Documents drawing");
  expect(() => checkBundledRegistry("wordcraft", '    ("comment", include_bytes!("a.svg")),', panelControls("wordcraft"))).toThrow("Expected 328");
  expect(() => checkBundledRegistry("photocraft", '    ("absent", include_bytes!("a.svg")),', panelControls("photocraft"))).toThrow("Missing MOSS Photo drawing");
});

test("the eight panels have a drawing for each of the recorded command and tool names", () => {
  const dir = mkdtempSync(join(tmpdir(), "moss-panel-art-"));
  try {
    exportPanels(dir);
    for (const id of panelNames) {
      const folder = join(dir, id + "-" + panels[id].tag);
      const index = JSON.parse(readFileSync(join(folder, "controls.json"), "utf8"));
      const rust = readFileSync(join(folder, "moss_icons.rs"), "utf8");
      const registry = ["pdfcraft", "wordcraft", "vectorcraft", "photocraft"].includes(id);
      const commands = panelControls(id);
      expect(commands.size, id).toBe(counts[id]);
      expect(Object.keys(index)).toEqual([...commands.keys()]);
      expect(rust).toContain("pub(super) fn paint(");
      expect(rust).toContain(`Stroke::new(${art.stroke.toFixed(4)} * k, ink)`);
      if (!registry) expect(rust).not.toContain("_ =>");
      else expect(rust).toContain("_ => &[]");
      for (const [command, drawing] of commands) {
        expect(index[command], id).toBe(drawing);
        expect(rust).toContain(registry ? JSON.stringify(command) : "Icon::" + command);
        const svg = readFileSync(join(dir, "svg", drawing.replace(":", "-") + ".svg"), "utf8");
        expect(svg).toContain('d="' + drawnPath(drawing) + '"');
        expect(svg).toContain('stroke="currentColor" stroke-width="' + art.stroke + '"');
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a set star and an empty one are told apart by their inside, and a grid is a grid", () => {
  const photos = panelControls("lightcraft");
  expect(photos.get("StarFilled")).toBe("star:filled");
  expect(photos.get("Star")).toBe("star");
  expect(drawnPath("star:filled")).toBe(art.paths.star);
  expect(drawnPath("no-such-drawing:filled")).toBe("");
  expect(panelControls("vectorcraft").get("grid-3x3")).toBe("gridlines");
  // Masking a photo or a layer is a region, not a face; Design's Move tool is its cursor.
  expect(photos.get("Mask")).toBe("object-matte");
  expect(built.figcraft.Mask).toBe("object-matte");
  expect(built.figcraft.Move).toBe("pointer");
});

test("similar panel commands retain their directions and their distinct tool meanings", () => {
  const slides = panelControls("deckcraft");
  expect(slides.get("RotateLeft")).toBe("rotate");
  expect(slides.get("RotateRight")).toBe("rotate-right");
  const vector = panelControls("vectorcraft");
  expect(vector.get("tool-mesh")).toBe("mesh-gradient");
  const tools = [...vector].filter(([name]) => name.startsWith("tool-")).map(([, id]) => id);
  expect(new Set(tools).size).toBe(tools.length);
  const film = panelControls("filmcraft");
  expect(film.get("TrackMaskFwdFrame")).toBe("mask-forward-one");
  expect(film.get("TrackMaskBackFrame")).toBe("mask-back-one");
});
