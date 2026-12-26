// Build only the web client and tiny sample used for a preview. This is separate
// from the public editor packages and the normal full-window picture job.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { entryData, listEntries } from "../../packages/core/src/browser/headless/unzip";
import { richDocx } from "../acceptance/craft-fixtures";
import { pptxWithPicture, storedZip } from "../acceptance/office-step";
import { solidPng } from "../acceptance/creative-step";
import { panelNames, type Panel } from "./panel-icons";
import { pickFiles } from "./stage-web";
import panels from "../../vendor/craft/panel-icons.json" with { type: "json" };

/** Every editor MOSS can picture: the eight panels with recorded names, and Sheets and Design. */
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

/** The workbook the picked page has in its Sheets panel: what a year costs, and a second sheet. */
function budget(): Uint8Array {
  const S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const P = "http://schemas.openxmlformats.org/package/2006", head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', T = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const word = (at: string, text: string, style: number) => `<c r="${at}" s="${style}" t="inlineStr"><is><t>${text}</t></is></c>`;
  const row = (n: number, cells: string, all?: number) => `<row r="${n}" ht="24" customHeight="1"${all === undefined ? "" : ` s="${all}" customFormat="1"`}>${cells}</row>`;
  const items: [string, number, number][] = [["Hosting", 12, 49.5], ["Support seats", 8, 29], ["Storage (TB)", 4, 120], ["Design licences", 6, 15.75], ["Training days", 2, 600]];
  const rows = [row(1, ["Item", "Quantity", "Unit price", "Total"].map((t, i) => word("ABCD"[i] + "1", t, 1)).join(""), 1)];
  items.forEach(([name, n, price], i) => {
    const r = i + 2;
    rows.push(row(r, word(`A${r}`, name, 0) + `<c r="B${r}"><v>${n}</v></c><c r="C${r}" s="2"><v>${price}</v></c><c r="D${r}" s="2"><f>B${r}*C${r}</f><v>${n * price}</v></c>`));
  });
  rows.push(row(7, word("A7", "Total", 1) + `<c r="D7" s="3"><f>SUM(D2:D6)</f><v>2600.5</v></c>`, 1));
  const sheet = (body: string, cell: string) => `${head}<worksheet xmlns="${S}"><sheetViews><sheetView workbookViewId="0"><selection activeCell="${cell}" sqref="${cell}"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="24" customHeight="1" defaultColWidth="14"/><cols><col min="1" max="1" width="17" customWidth="1"/><col min="2" max="26" width="14" customWidth="1"/></cols><sheetData>${body}</sheetData></worksheet>`;
  const font = (bold: boolean) => `<font>${bold ? "<b/>" : ""}<sz val="11"/><name val="Calibri"/></font>`;
  return storedZip({
    "[Content_Types].xml": `${head}<Types xmlns="${P}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${T}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${T}.styles+xml"/>${[1, 2].map((n) => `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="${T}.worksheet+xml"/>`).join("")}</Types>`,
    "_rels/.rels": `${head}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${head}<workbook xmlns="${S}" xmlns:r="${R}"><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/><sheet name="Hosting" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `${head}<Relationships xmlns="${P}/relationships">${[1, 2].map((n) => `<Relationship Id="rId${n}" Type="${R}/worksheet" Target="worksheets/sheet${n}.xml"/>`).join("")}<Relationship Id="rId3" Type="${R}/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": `${head}<styleSheet xmlns="${S}"><numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/></numFmts><fonts count="2">${font(false)}${font(true)}</fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF5F5F5"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center"/></xf><xf numFmtId="164" fontId="1" fillId="2" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf></cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": sheet(rows.join(""), "D7"),
    "xl/worksheets/sheet2.xml": sheet(row(1, word("A1", "Server", 1), 1), "A1"),
  });
}

/** Two pages about a week of walks: a title, headings, plain words, a list and a small table. */
function walks(): Uint8Array {
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", P = "http://schemas.openxmlformats.org/package/2006", T = "application/vnd.openxmlformats-officedocument.wordprocessingml";
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const p = (text: string, style?: string, more = "") => `<w:p><w:pPr>${style === undefined ? "" : `<w:pStyle w:val="${style}"/>`}${more}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const item = (text: string) => p(text, undefined, '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:spacing w:after="60"/>');
  const line = '<w:top w:val="single" w:sz="4" w:color="D9D9D9"/><w:bottom w:val="single" w:sz="4" w:color="D9D9D9"/><w:insideH w:val="single" w:sz="4" w:color="D9D9D9"/>';
  const row = (cells: readonly string[], bold = false) => `<w:tr>${cells.map((c) => `<w:tc><w:tcPr><w:tcW w:w="3120" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:spacing w:before="60" w:after="60"/></w:pPr><w:r>${bold ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t>${c}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`;
  const body = [
    p("A week of slow walks", "Title"),
    p("Seven mornings, none of them longer than two hours. Every walk starts at the old mill and ends somewhere with coffee.", undefined),
    p("Before you set out", "Heading1"),
    p("The path along the river stays wet until ten. Good shoes help more than a good map, and the map is on the last page anyway."),
    item("Water, and something to eat"),
    item("A light jacket, also in June"),
    item("The key to the upper gate"),
    p("The first three mornings", "Heading1"),
    `<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/><w:tblBorders>${line}</w:tblBorders><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="3120"/><w:gridCol w:w="3120"/><w:gridCol w:w="3120"/></w:tblGrid>${row(["Day", "Walk", "Coffee"], true)}${row(["Monday", "River and mill", "At the lock"])}${row(["Tuesday", "Upper meadow", "Garden house"])}${row(["Wednesday", "Old orchard", "Bring your own"])}</w:tbl>`,
    p("After that", "Heading1"),
    p("From Thursday on the weather decides. Look at the board by the door in the morning: a blue card means the ridge, a white one means the woods, and no card means that breakfast takes longer that day."),
  ].join("");
  const style = (id: string, name: string, size: number, before: number, after: number) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="${before}" w:after="${after}"/>${id === "Heading1" ? '<w:outlineLvl w:val="0"/>' : ""}</w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`;
  return storedZip({
    "[Content_Types].xml": `${head}<Types xmlns="${P}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${T}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${T}.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="${T}.numbering+xml"/></Types>`,
    "_rels/.rels": `${head}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `${head}<Relationships xmlns="${P}/relationships"><Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${R}/numbering" Target="numbering.xml"/></Relationships>`,
    "word/styles.xml": `${head}<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${style("Title", "Title", 52, 0, 200)}${style("Heading1", "heading 1", 30, 320, 100)}</w:styles>`,
    "word/numbering.xml": `${head}<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="\u2022"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
    "word/document.xml": `${head}<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`,
  });
}

/** A plan of three pages, in the faces every reader has. */
function plan(): Uint8Array {
  const text = (x: number, y: number, size: number, words: string, bold = false) => `BT /${bold ? "B" : "F"} ${size} Tf ${x} ${y} Td (${words}) Tj ET\n`;
  const page = (title: string, parts: readonly (readonly [string, readonly string[]])[]) => {
    let y = 690, out = `0.12 g\n${text(72, y, 24, title, true)}`;
    y -= 40;
    for (const [head, lines] of parts) {
      out += text(72, y, 13, head, true);
      y -= 22;
      for (const l of lines) { out += text(72, y, 11, l); y -= 17; }
      y -= 16;
    }
    return out;
  };
  const pages = [
    page("Opening plan", [
      ["Where we are", ["The rooms on the ground floor are finished and the kitchen is in use.", "Two of the four guest rooms wait for their windows, which arrive on the ninth."]],
      ["What comes next", ["The windows go in during the second week, one room a day.", "The painters follow as soon as a room is dry, so nothing stands still.", "The last inspection is booked for the end of the month."]],
      ["Costs", ["Everything so far is within the sum we agreed in spring.", "The windows cost a little more; the lamps cost a little less."]],
    ]),
    page("Rooms", [["Ground floor", ["Kitchen, dining room, reading room."]], ["First floor", ["Four guest rooms, each with a view of the garden."]]]),
    page("People", [["Who does what", ["Maya keeps the calendar. Jonas orders. Ines signs for deliveries."]]]),
  ];
  const kids = pages.map((_, i) => `${5 + i * 2} 0 R`).join(" ");
  const objs = [
    "<</Type/Catalog/Pages 2 0 R>>",
    `<</Type/Pages/Kids[${kids}]/Count ${pages.length}/MediaBox[0 0 612 792]/Resources<</Font<</F 3 0 R/B 4 0 R>>>>>>`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold>>",
    ...pages.flatMap((p, i) => [`<</Type/Page/Parent 2 0 R/Contents ${6 + i * 2} 0 R>>`, `<</Length ${p.length}>>\nstream\n${p}\nendstream`]),
  ];
  let out = "%PDF-1.4\n";
  const offsets = objs.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

/** A small poster: a sun over hills, with words. */
function poster(): Uint8Array {
  return new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="440" viewBox="0 0 600 440">
<rect id="Sky" width="600" height="440" fill="#f3e3c8"/>
<circle id="Sun" cx="360" cy="150" r="78" fill="#d9763f"/>
<path id="Far_hills" d="M0 290 C90 220 170 230 250 280 S430 210 600 270 V440 H0 Z" fill="#8fa38c"/>
<path id="Near_hills" d="M0 350 C120 290 220 330 330 350 S500 300 600 340 V440 H0 Z" fill="#47625a"/>
<g id="Words"><text x="44" y="82" font-size="40" font-weight="bold" font-family="Inter, sans-serif" fill="#33413c">Slow walks</text><text x="46" y="112" font-size="16" font-family="Inter, sans-serif" fill="#33413c">Every Sunday, from the old mill</text></g>
</svg>`);
}

function sample(id: Canvas): [string, Uint8Array] {
  switch (id) {
    case "wordcraft": return ["A week of slow walks.docx", walks()];
    case "deckcraft": return ["Quarterly review.pptx", quarterlyReview()];
    case "gridcraft": return ["Budget.xlsx", budget()];
    case "figcraft": return ["Running app.json", runningApp()];
    case "vectorcraft": return ["Poster.svg", poster()];
    case "pdfcraft": return ["Plan.pdf", plan()];
    // The page draws the photo itself (panel-page.ts).
    case "photocraft": return ["Hill at dawn.png", solidPng(96, 64, [169, 195, 221])];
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
