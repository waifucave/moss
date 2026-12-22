// Build only the web client and tiny sample used for a preview. This is separate
// from the public editor packages and the normal full-window picture job.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { richDocx, richXlsx, titledPptx } from "../acceptance/craft-fixtures";
import { designRestJson, onePagePdf, smallSvg, solidPng } from "../acceptance/creative-step";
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

function sample(id: Canvas): [string, Uint8Array] {
  switch (id) {
    case "wordcraft": return ["Report.docx", richDocx()];
    case "deckcraft": return ["Deck.pptx", titledPptx(solidPng(96, 72, [135, 113, 90]))];
    case "gridcraft": return ["Budget.xlsx", richXlsx()];
    case "figcraft": return ["Design.json", designRestJson("Design")];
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
