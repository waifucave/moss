// Build only the web client and tiny sample used for a preview. This is separate
// from the public editor packages and the normal full-window picture job.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { entryData, listEntries } from "../../packages/core/src/browser/headless/unzip";
import { richDocx, richXlsx } from "../acceptance/craft-fixtures";
import { pptxWithPicture, storedZip } from "../acceptance/office-step";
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

/** The deck the picked page has in its Slides panel: a title over a row of bars, first of three. */
export function quarterlyReview(): Uint8Array {
  // The page draws the slide 640 wide; a widescreen slide is 12192000 across.
  const at = (n: number) => Math.round(n * 19050);
  let id = 10;
  const shape = (name: string, box: [number, number, number, number], geometry: string, fill: string, text = "") =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id++}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${at(box[0])}" y="${at(box[1])}"/><a:ext cx="${at(box[2])}" cy="${at(box[3])}"/></a:xfrm><a:prstGeom prst="${geometry}"><a:avLst/></a:prstGeom>${fill}<a:ln><a:noFill/></a:ln></p:spPr>${text}</p:sp>`;
  const words = (name: string, box: [number, number, number, number], size: number, hex: string, t: string, o: { bold?: boolean; centre?: boolean } = {}) =>
    shape(name, box, "rect", "<a:noFill/>", `<p:txBody><a:bodyPr wrap="square" lIns="68580" tIns="0" rIns="0" bIns="0" anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="${o.centre === true ? "ctr" : "l"}"/><a:r><a:rPr lang="en-US" sz="${size * 100}" b="${o.bold === true ? 1 : 0}"><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill></a:rPr><a:t>${t}</a:t></a:r></a:p></p:txBody>`);
  const bar = (month: string, i: number, height: number) =>
    shape(month, [38 + i * 98, 309 - height, 75, height], "rect", `<a:solidFill><a:srgbClr val="${i === 5 ? "1F1F1F" : "DCDCDC"}"/></a:solidFill>`) + words(`${month} label`, [38 + i * 98, 311, 75, 18], 15, "6B6B6B", month, { centre: true });
  const slides = [
    words("Title", [70, 64, 253, 48], 46, "1F1F1F", "Quarterly review", { bold: true }) + words("Subtitle", [70, 116, 300, 22], 19, "6B6B6B", "Costs by month, in thousands") + ["Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].map((m, i) => bar(m, i, [60, 73, 65, 92, 105, 140][i]!)).join(""),
    words("Title", [70, 64, 420, 48], 46, "1F1F1F", "What moved the costs", { bold: true }),
    words("Title", [70, 64, 420, 48], 46, "1F1F1F", "Next quarter", { bold: true }),
  ];
  const one = pptxWithPicture(solidPng(4, 4, [255, 255, 255]));
  const parts: Record<string, string | Uint8Array> = {};
  for (const e of listEntries(one)) if (!e.isDir) parts[e.name] = entryData(one, e, d => Bun.hash.crc32(d), e.size);
  const text = (name: string) => { const p = parts[name]!; return typeof p === "string" ? p : new TextDecoder().decode(p); };
  const swap = (name: string, from: string | RegExp, to: string) => { const was = text(name); parts[name] = was.replace(from, to); if (parts[name] === was) throw new Error(`${name} isn't as expected`); };
  const more = slides.slice(1).map((_, i) => i + 2);
  const slide = text("ppt/slides/slide1.xml"), rels = text("ppt/slides/_rels/slide1.xml.rels");
  slides.forEach((inner, i) => {
    parts[`ppt/slides/slide${i + 1}.xml`] = slide.replace(/<p:pic>.*<\/p:pic>/s, () => inner);
    parts[`ppt/slides/_rels/slide${i + 1}.xml.rels`] = rels;
  });
  swap("[Content_Types].xml", '<Override PartName="/ppt/theme/theme1.xml"', more.map(n => `<Override PartName="/ppt/slides/slide${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join("") + '<Override PartName="/ppt/theme/theme1.xml"');
  swap("ppt/presentation.xml", "</p:sldIdLst>", more.map(n => `<p:sldId id="${255 + n}" r:id="rId${10 + n}"/>`).join("") + "</p:sldIdLst>");
  swap("ppt/presentation.xml", 'cx="9144000" cy="6858000"', 'cx="12192000" cy="6858000"');
  swap("ppt/_rels/presentation.xml.rels", "</Relationships>", more.map(n => `<Relationship Id="rId${10 + n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${n}.xml"/>`).join("") + "</Relationships>");
  return storedZip(parts);
}

function sample(id: Canvas): [string, Uint8Array] {
  switch (id) {
    case "wordcraft": return ["Report.docx", richDocx()];
    case "deckcraft": return ["Quarterly review.pptx", quarterlyReview()];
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
