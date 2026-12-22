// Build only the web client and tiny sample used for a preview. This is separate
// from the public editor packages and the normal full-window picture job.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { richDocx, richXlsx, titledPptx } from "../acceptance/craft-fixtures";
import { onePagePdf, smallSvg, solidPng } from "../acceptance/creative-step";
import { panelNames, type Panel } from "./panel-icons";
import { pickFiles } from "./stage-web";
import panels from "../../vendor/craft/panel-icons.json" with { type: "json" };

/** Every editor MOSS can picture: the seven panels with recorded names, and Sheets and Design. */
export type Canvas = Panel | "gridcraft" | "figcraft";
export const canvases: readonly Canvas[] = [...panelNames, "gridcraft", "figcraft"];

/** Trunk can also build worker modules, including PDF's OCR worker. Match the
 * editor entry point and the exact binary its glue loads. */
export function previewFiles(id: Canvas, paths: readonly string[]) {
  const pair = id === "lightcraft" || id === "filmcraft" || id === "effectcraft"
    ? { glue: id + "_web.js", wasm: id + "_web_bg.wasm" }
    : pickFiles(id, paths);
  if (!paths.includes(pair.glue) || !paths.includes(pair.wasm) || pair.glue.replace(/\.js$/, "_bg.wasm") !== pair.wasm)
    throw new Error("Missing or mismatched editor modules for " + id);
  return pair;
}

/** The screen the picked page has in its Design panel (`editor-styles`), so a picture can be laid beside it. */
export function runningApp(): Uint8Array {
  const box = (x: number, y: number, width: number, height: number) => ({ absoluteBoundingBox: { x, y, width, height } });
  const fill = (hex: string) => ({ fills: [{ type: "SOLID", color: { r: parseInt(hex.slice(0, 2), 16) / 255, g: parseInt(hex.slice(2, 4), 16) / 255, b: parseInt(hex.slice(4, 6), 16) / 255, a: 1 } }] });
  let n = 1;
  const text = (characters: string, x: number, y: number, width: number, size: number, ink: string, weight = 400, align = "LEFT") =>
    ({ id: `1:${++n}`, name: characters, type: "TEXT", characters, ...box(x, y, width, size * 1.35), ...fill(ink), style: { fontFamily: "Inter", fontSize: size, fontWeight: weight, textAlignHorizontal: align } });
  const frame = (name: string, x: number, y: number, width: number, height: number, ink: string, cornerRadius: number, children: unknown[]) =>
    ({ id: `1:${++n}`, name, type: "FRAME", ...box(x, y, width, height), ...fill(ink), cornerRadius, clipsContent: true, children });
  const run = (name: string, far: string, y: number) => frame(name, 18, y, 214, 44, "f2f2f2", 10, [text(name, 30, y + 14, 100, 12, "1f1f1f"), text(far, 150, y + 14, 70, 12, "1f1f1f", 400, "RIGHT")]);
  const screen = frame("Home", 0, 0, 250, 440, "ffffff", 4, [
    text("Tuesday", 18, 22, 120, 10, "777777"),
    text("Morning run", 18, 52, 200, 21, "1f1f1f", 600),
    frame("Route card", 18, 97, 214, 132, "3f6f8f", 14, [text("River loop", 32, 111, 150, 14, "ffffff", 600), text("5.2 km", 32, 131, 150, 12, "ffffff")]),
    run("Old bridge", "3.8 km", 239), run("Hill path", "7.1 km", 293), run("Harbour", "4.4 km", 347),
  ]);
  return new TextEncoder().encode(JSON.stringify({
    name: "Running app", schemaVersion: 0, components: {}, styles: {},
    document: { id: "0:0", name: "Document", type: "DOCUMENT", children: [{ id: "0:1", name: "Page 1", type: "CANVAS", children: [screen] }] },
  }));
}

function sample(id: Canvas): [string, Uint8Array] {
  switch (id) {
    case "wordcraft": return ["Report.docx", richDocx()];
    case "deckcraft": return ["Deck.pptx", titledPptx(solidPng(96, 72, [135, 113, 90]))];
    case "gridcraft": return ["Budget.xlsx", richXlsx()];
    case "figcraft": return ["Running app.json", runningApp()];
    case "vectorcraft": return ["Logo.svg", smallSvg("Logo")];
    case "pdfcraft": return ["Plan.pdf", onePagePdf("CRAFT PICTURE")];
    case "lightcraft": return ["Amber.png", solidPng(96, 64, [210, 122, 44])];
    case "filmcraft":
    case "effectcraft": return ["Clip.png", solidPng(160, 90, [161, 98, 68])];
  }
}

if (import.meta.main) {
  const id = canvases.find(panel => panel === process.argv[2]);
  const out = process.argv[3];
  const dist = process.argv[4];
  if (!id || !out || !dist || !["picture-craft", "craft-build"].includes(process.env.GITHUB_WORKFLOW ?? "") || process.env.GITHUB_ACTIONS !== "true")
    throw new Error("Expected an editor picture job");
  const files = previewFiles(id, readdirSync(dist));
  const [name, data] = sample(id);
  mkdirSync(out, { recursive: true });
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, "panel-page.ts")],
    target: "browser",
    format: "esm",
    ...{ macros: false },
  });
  if (!result.success || result.outputs.length !== 1) throw new AggregateError(result.logs, "The preview page did not build");
  await Bun.write(join(out, "page.js"), result.outputs[0]!);
  writeFileSync(join(out, "sample"), data);
  writeFileSync(join(out, "file.json"), JSON.stringify({
    id, name, files, rail: id === "vectorcraft" ? panels.vectorcraft.rail : [],
    fontRows: id === "wordcraft" ? panels.wordcraft.fontRows : [],
  }));
}
