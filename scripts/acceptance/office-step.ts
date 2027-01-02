// The Office plugin (plugins/office) in the real headless app, on a coding session's tab: its Sheets panel's editor,
// MOSS's own GridCraft build staged into the plugin (CI fills plugins/office/editors/ first), started with no press; a .xlsx opened from the Files panel's
// preview, which opens the panel itself; a bot in that coding session editing the open workbook with the office tools
// and saving it through MOSS's files (the cell's value read back from the file on disk); an export held for Save as…
// and saved where the person picks, the workbook unchanged; the panel's own Save; and a .docx in the Documents panel,
// edited and saved by the bot the same way. The plugin is one of the repo's top-level plugins, so a source run has it
// bundled and running with no card; nothing is installed here.
//
// The builds and the command-line programs are staged by the CI job, so these rows run on
// GitHub's runners only: off a runner each row says so and skips. Every fact is printed as an evidence line, `office <os> <fact>=<value>`.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { downloadNameFolder } from "../../packages/core/src/plugin-downloads/paths";
import { thisPlatform } from "../../packages/core/src/registry/core";
import { entryData, listEntries } from "../../packages/core/src/browser/headless/unzip";
import { answerOf, callTurn, checkEditorTab, closeOwnPanel, fail, layerDocs, openOwnPanel, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";
import { dumpFrames, ensureCodingSession, FILES_FOLDER, toCodingSession } from "./ui-steps";
import { makesInLibrary, renamesInLibrary, showsInLibrary } from "./library-step";
import { savedByKey } from "./save-key";
import { cameBack, copied, offeredInLibrary, stopPage } from "./kept-step";

export const OFFICE_FETCH_STEP = "office: the Sheets panel starts MOSS's own GridCraft build from the plugin's folder with no \"Get the editor\" and no download, the editor starts in the panel, and the coding session's OfficeScreenshot answers a picture of it";
export const OFFICE_SAVE_STEP = "office: with Sheets closed, the Files panel's preview \"Open in Sheets\" opens the panel and the .xlsx in it; the coding session's bot edits a cell with OfficeExecute and saves with OfficeSave through MOSS's files: on disk it is still a .xlsx and its cell holds the bot's value";
export const OFFICE_EXPORT_STEP = "office: a PDF export the bot asks of the editor is held, not written over the open file; the held file's Save as… writes it where the person picks, and the .xlsx on disk is unchanged";
export const OFFICE_PANEL_SAVE_STEP = "office: a bot's second edit (OfficeExecute) saved with the panel's own Save: on disk the cell holds it";
export const OFFICE_DOCS_STEP = "office: the Documents panel's editor, which comes with MOSS, started; a .docx opened by the bot (OfficeOpen), edited (OfficeExecute text.insert) and saved (OfficeSave) through MOSS's files: word/document.xml on disk holds the text; a copy saved to a path of its own (WordCraft's copy) holds it too";
export const OFFICE_BIG_SAVE_STEP = "office: a document over 16 MB saves through MOSS's files: a .docx with a large picture of random noise, opened by the bot and saved by OfficeSave in pieces, is on disk over 16 MB and still a package with its main part";
export const OFFICE_PICTURES_STEP = "office: a picture in a .docx, an .xlsx and a .pptx is kept when its editor saves the file: each is opened (the editor's own list of documents shows it), saved in place by OfficeSave, and the media part is on disk with the same bytes";
export const OFFICE_OPEN_SAVE_STEP = "office: a second file opened over an edited one is either shown by the editor and saved as itself, or answers \"wasn't opened\" with the first still the one saved: neither file is ever written with the other's content (Documents, Sheets, Slides); and a Save while the editor shows a document Office didn't open is refused, writing nothing";
export const OFFICE_REOPEN_EARLY_STEP = "office: a panel that was closed opens again before any file is opened: Sheets, Slides and Documents are each closed and opened again, twice round, from the bar or the Other panels menu, and the panel's frame answers each time";
export const OFFICE_REOPEN_STEP = "office: a panel that was closed opens again and its editor starts (Slides, Sheets, Documents): each panel is closed, opened again from the bar or the Other panels menu, and its frame answers ready";
export const OFFICE_GUARD_STEP = "office: a file whose content the editor can't keep (a Strict .xlsx, a .pptx with an equation, a .docx with a 3D model, an .xlsx with a slicer) is never written over: the bot's OfficeSave says the line and what is missing, the panel's Save shows the line with a Save as… offer, and the file on disk is byte-identical";
export const OFFICE_SAVE_AS_STEP = "office: Save as writes the new file and leaves the original untouched: a Strict .xlsx refused in place is written by the panel's Save as… offer and by the bot's OfficeSave with a path, and the original on disk is byte-identical";
export const OFFICE_KEY_STEP = "office: the person's own save key (Cmd+S on macOS, Ctrl+S elsewhere, real key presses) in Documents, Sheets and Slides writes the change: closed, opened again, and the change is in the file; the same with Shift, which asks for a place and leaves the first file as it was";
export const OFFICE_NAME_STEP = "office: \"Rename…\" in the menu under the document's name gives the open .docx the typed name on disk, in its folder and with its ending, and the old name is gone; a secondary click on Undo lists the last steps, and a press on the third takes three back: saved under the new name, the file holds none of them";
export const OFFICE_LIBRARY_STEP = "office: the library shows an .xlsx, a .docx and a .pptx a session made beside its list, each in its editor and unchanged on disk, and a page it made as the page, isolated, with its source a press away; New makes a sheet that lies in the person's own folder once it is saved";
export const OFFICE_LIBRARY_NAME_STEP = "office: a .docx of the person's own, open beside the library's list with a change that isn't saved, gets another name in its editor: the page, the list, the disk and a later opening go by it, the change stays and is saved there; a name that is taken is said and changes nothing";
export const OFFICE_KEPT_STEP = "office: Sheets' page stopped with a cell that isn't saved: the panel has it back by itself and says so, the file is as it was, and Save writes it; a .docx of the person's own beside the library's list asks when it opens again, Keep has the change and Discard hasn't; a whiteboard whose page stopped has its drawing back";
export const OFFICE_HEADLESS_FIRST_STEP = "office: with the Documents panel closed, a bot's first OfficeOpen of a .docx is done by the command-line program that comes with MOSS: no confirm card, nothing downloaded, and the panel stays closed";
export const OFFICE_HEADLESS_SHEETS_STEP = "office: with the Sheets panel closed, a bot's OfficeOpen, OfficeExecute and OfficeSave on an .xlsx are done by GridCraft's command-line program, which comes with MOSS (no confirm card, nothing downloaded): the cell holds the bot's value on disk, and no GridCraft application process is running";
export const OFFICE_HEADLESS_DOCS_DECK_STEP = "office: with their panels closed, the command-line programs do a .docx (text added, saved, and exported to a .pdf by OfficeSave with a path) and a .pptx (a slide added, saved): both on disk, the .pdf a PDF, no editor application running";
export const OFFICE_OWN_COPY_STEP = "office: two coding sessions with a workbook each and no panel: each one's OfficeExecute and OfficeSave land in its own file, by the real command-line program; a save over the other's file is refused; with one workbook open and unsaved in the Sheets panel, a call about the other is refused with the open one named, and a save over the open one is refused, its unsaved cell still in the editor and the file on disk as it was; a file the session without a panel opens is its own copy, and shown in the other's panel only with show: true";
export const OFFICE_UPDATE_STEP = "office: an edit the person has not saved in the Sheets panel shows the unsaved mark, Quit asks first and Keep open keeps it, and closing that panel asks first (what came of the cell, on disk and on reopening, is printed as evidence)";
export const OFFICE_STEPS = [OFFICE_FETCH_STEP, OFFICE_REOPEN_EARLY_STEP, OFFICE_SAVE_STEP, OFFICE_EXPORT_STEP, OFFICE_PANEL_SAVE_STEP, OFFICE_DOCS_STEP, OFFICE_BIG_SAVE_STEP, OFFICE_PICTURES_STEP, OFFICE_OPEN_SAVE_STEP, OFFICE_REOPEN_STEP, OFFICE_GUARD_STEP, OFFICE_SAVE_AS_STEP, OFFICE_KEY_STEP, OFFICE_LIBRARY_STEP, OFFICE_LIBRARY_NAME_STEP, OFFICE_KEPT_STEP, OFFICE_NAME_STEP, OFFICE_HEADLESS_FIRST_STEP, OFFICE_HEADLESS_SHEETS_STEP, OFFICE_HEADLESS_DOCS_DECK_STEP, OFFICE_OWN_COPY_STEP, OFFICE_UPDATE_STEP] as const;

export const PLUGIN_ID = "office";
export const SKIPPED_OFF_GITHUB = "office: runs on GitHub's runners only (the CI job stages the editors)";
export const WORKBOOK = "Budget.xlsx";
export const DOCUMENT = "Report.docx";
/** The file the unit's app reads its file pickers' answers from, in the run's folder (run.ts sets MOSS_TEST_PICK_FILES). */
export const UNIT_FILE_PICKS = "unit-files.pick";
/** The file the unit's app reads one Quit's answer from (`cancel` or `quit`), in the run's folder (run.ts sets MOSS_TEST_QUIT_FILE). */
export const UNIT_QUIT_FILE = "unit-quit-answer";
const MARK = "OFFICE-ROW-42";
const MARK2 = "OFFICE-ROW-43";
const DOC_MARK = "OFFICE-DOC-44";
export const BIG_DOCUMENT = "Big-report.docx";
/** The noise picture's size in the big document: past the 16 MiB a single write once carried. */
export const BIG_PICTURE_BYTES = 20 * 1024 * 1024;

export function onRunner(env: Record<string, string | undefined> = process.env): boolean {
  return env.GITHUB_ACTIONS === "true";
}

export function osName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux";
}

/** A zip of stored entries (no compression): enough for a minimal .xlsx or .docx the editors open. */
export function storedZip(files: Record<string, string | Uint8Array>): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = typeof text === "string" ? enc.encode(text) : text;
    const nameBytes = enc.encode(name);
    const crc = Bun.hash.crc32(data) >>> 0;
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0, true); lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true); lv.setUint16(12, 0x21, true); lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true); lv.setUint16(26, nameBytes.length, true); lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0, true); cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true); cv.setUint16(14, 0x21, true); cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true); cv.setUint16(30, 0, true); cv.setUint16(32, 0, true); cv.setUint16(34, 0, true); cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true); cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, centrals.length, true); ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22);
  let at = 0;
  for (const p of [...locals, ...centrals, end]) { out.set(p, at); at += p.length; }
  return out;
}

const NS = "http://schemas.openxmlformats.org";

/** A one-sheet workbook with a number in A1. */
export function minimalXlsx(): Uint8Array {
  return storedZip({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${NS}/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>`,
  });
}

/** A one-paragraph document. */
export function minimalDocx(): Uint8Array {
  return storedZip({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${NS}/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Quarterly report.</w:t></w:r></w:p></w:body></w:document>`,
  });
}

/** A PNG (8-bit grey, or RGB with `colorType` 2; `width` x `height`) whose pixels are random noise, so it neither compresses nor shrinks: its IDAT
 *  is a zlib stream of stored blocks, `height * (width + 1)` bytes of data and a little more. */
export function noisePng(width: number, height: number, colorType: 0 | 2 = 0): Uint8Array {
  const stride = width * (colorType === 2 ? 3 : 1) + 1;
  const raw = new Uint8Array(height * stride);
  for (let at = 0; at < raw.length; at += 65_536) crypto.getRandomValues(raw.subarray(at, Math.min(at + 65_536, raw.length)));
  for (let row = 0; row < height; row++) raw[row * stride] = 0; // each row's filter byte: none
  let a = 1, b = 0;
  for (let i = 0; i < raw.length; i += 3800) {
    const to = Math.min(i + 3800, raw.length);
    for (let j = i; j < to; j++) { a += raw[j]!; b += a; }
    a %= 65521; b %= 65521;
  }
  const blocks = Math.ceil(raw.length / 65_535);
  const z = new Uint8Array(2 + raw.length + blocks * 5 + 4);
  z[0] = 0x78; z[1] = 0x01;
  let at = 2;
  for (let i = 0; i < raw.length; i += 65_535) {
    const n = Math.min(65_535, raw.length - i);
    z[at++] = i + n >= raw.length ? 1 : 0;
    z[at++] = n & 0xff; z[at++] = n >> 8; z[at++] = ~n & 0xff; z[at++] = (~n >> 8) & 0xff;
    z.set(raw.subarray(i, i + n), at);
    at += n;
  }
  new DataView(z.buffer).setUint32(at, ((b << 16) | a) >>> 0, false);
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length, false);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    v.setUint32(8 + data.length, Bun.hash.crc32(out.subarray(4, 8 + data.length)) >>> 0, false);
    return out;
  };
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, width, false); hv.setUint32(4, height, false); ihdr[8] = 8; ihdr[9] = colorType;
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", z), chunk("IEND", new Uint8Array(0))];
  const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { png.set(p, o); o += p.length; }
  return png;
}

/** A document of `pictureBytes` or more: one paragraph and a picture of random noise that it shows, in word/media/. */
export function bigDocx(pictureBytes: number): Uint8Array {
  const width = 4096;
  const png = noisePng(width, Math.ceil(pictureBytes / (width + 1)));
  const A = `${NS}/drawingml/2006`;
  const drawingOf = (rid: string, n: number) => `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="${NS}/drawingml/2006/wordprocessingDrawing"><wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="Picture ${n}"/><a:graphic xmlns:a="${A}/main"><a:graphicData uri="${A}/picture"><pic:pic xmlns:pic="${A}/picture"><pic:nvPicPr><pic:cNvPr id="0" name="${rid}.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const drawing = drawingOf("rId1", 1) + drawingOf("rId2", 2);
  return storedZip({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/image" Target="media/noise.png"/><Relationship Id="rId2" Type="${NS}/officeDocument/2006/relationships/image" Target="media/small.png"/></Relationships>`,
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${NS}/wordprocessingml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Big report.</w:t></w:r></w:p>${drawing}</w:body></w:document>`,
    "word/media/noise.png": png,
    "word/media/small.png": noisePng(64, 64),
  });
}

/** The parts of an .xlsx a cell's value is written in: the sheet (a number or an inline string) and the shared strings. */
export const CELL_PARTS = ["xl/worksheets/sheet1.xml", "xl/sharedStrings.xml"];
/** The part of a .docx its body text is written in. */
export const DOC_PARTS = ["word/document.xml"];

/** What an Office file on disk holds: whether it is a zip with its main part (`main`), and whether one of `parts` has `text`. */
export function zipFacts(bytes: Uint8Array, text: string, main: string, parts: readonly string[]): { zip: boolean; main: boolean; has: boolean; parts: number } {
  const zip = bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!zip) return { zip, main: false, has: false, parts: 0 };
  try {
    const entries = listEntries(bytes);
    let has = false;
    for (const e of entries) {
      if (e.isDir || !parts.includes(e.name) || e.size > 32 * 1024 * 1024) continue;
      if (new TextDecoder().decode(entryData(bytes, e, (d) => Bun.hash.crc32(d), e.size)).includes(text)) has = true;
    }
    return { zip, main: entries.some((e) => e.name === main), has, parts: entries.length };
  } catch {
    return { zip, main: false, has: false, parts: 0 };
  }
}

/** What an .xlsx holds: a zip with xl/workbook.xml, and whether a cell part has `text`. */
export function xlsxFacts(bytes: Uint8Array, text: string): { zip: boolean; workbook: boolean; has: boolean; parts: number } {
  const f = zipFacts(bytes, text, "xl/workbook.xml", CELL_PARTS);
  return { zip: f.zip, workbook: f.main, has: f.has, parts: f.parts };
}

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex").slice(0, 16);

/** The unit's state, kept between its rows (each row needs the one before). */
interface OfficeRun { workbook?: string; folder?: string; session?: string; savedSha?: string; failed?: string }
const run: OfficeRun = {};

const out = (line: string): void => console.error(`office ${osName()} ${line.replace(/\s+/g, " ").slice(0, 600)}`);

async function inLayer<T>(ctx: ExampleCtx, expr: string): Promise<{ session: string; value: T } | undefined> {
  for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) {
    const v = await ctx.cdp.evaluate(d.session, expr).catch(() => undefined);
    if (v !== undefined && v !== null && v !== false && v !== "") return { session: d.session, value: v as T };
  }
  return undefined;
}

/** Evaluates `expr` only in the plugin document that holds `p`'s panel (the editor's page API and canvas live there; another
 *  panel's document answers an expression about this editor with an error string, which `inLayer` would take for the answer). */
async function inPanel<T>(ctx: ExampleCtx, p: PanelSel, expr: string): Promise<T | undefined> {
  for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) {
    if ((await ctx.cdp.evaluate(d.session, `!!document.querySelector(${JSON.stringify(p.root)})`).catch(() => false)) !== true) continue;
    const v = await ctx.cdp.evaluate(d.session, expr).catch(() => undefined);
    if (v !== undefined && v !== null) return v as T;
  }
  return undefined;
}

async function pressInLayer(ctx: ExampleCtx, what: string, selector: string, text?: string, ms = 30_000): Promise<void> {
  const at = await until(what, ms, async () => {
    for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) {
      const c = await ctx.cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { session: d.session, c };
    }
    return undefined;
  }, () => dumpFrames(ctx.cdp));
  await ctx.cdp.click(at.session, at.c.x, at.c.y);
  await sleep(700);
}

async function pressInTree(ctx: ExampleCtx, what: string, selector: string, text?: string, ms = 30_000): Promise<void> {
  const at = await until(what, ms, async () => {
    for (const d of await treeDocs(ctx.cdp)) {
      const c = await ctx.cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { session: d.session, c };
    }
    return undefined;
  }, async () => `${await dumpFrames(ctx.cdp)} | what covers it: ${await coverFacts(ctx, selector)}`);
  // A press with something on top of the button, or a dialog or a card in the window, says so (and what).
  const facts = await coverFacts(ctx, selector);
  if (/"covered":true|"dialogs":\[[^\]]|"cards":[1-9]/.test(facts)) out(`press_probe ${what}: ${facts}`);
  await ctx.cdp.click(at.session, at.c.x, at.c.y);
  await sleep(700);
}

/** How busy this machine is and how long the window takes to answer one trivial call: a press that does nothing may only be late. */
async function busyFacts(ctx: ExampleCtx): Promise<string> {
  const t0 = Date.now();
  let docs = 0;
  for (const d of await treeDocs(ctx.cdp)) {
    docs++;
    await ctx.cdp.evaluate(d.session, "1").catch(() => undefined);
  }
  return `load1=${loadavg()[0]!.toFixed(1)} cpus=${cpus().length} window_answers_in_ms=${Date.now() - t0} (${docs} tree documents)`;
}

/** What is at the centre of the first visible element matching `selector` in the tree's documents (the element there, whether it
 *  is the button or something over it), and any open dialog and in-window card: what a press that does nothing met. */
async function coverFacts(ctx: ExampleCtx, selector: string): Promise<string> {
  for (const d of await treeDocs(ctx.cdp)) {
    const v = await ctx.cdp.evaluate(d.session, `(() => {
      const desc = (e) => e ? e.tagName.toLowerCase() + (e.getAttribute('role') ? '[role=' + e.getAttribute('role') + ']' : '') + '.' + String(e.className && e.className.baseVal !== undefined ? e.className.baseVal : e.className).slice(0, 70) + ' "' + String(e.innerText || e.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').slice(0, 60) + '"' : 'none';
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; });
      if (!el) return '';
      const b = el.getBoundingClientRect();
      const cx = Math.min(Math.max(b.left + b.width / 2, 0), window.innerWidth - 1), cy = Math.min(Math.max(b.top + b.height / 2, 0), window.innerHeight - 1);
      const there = document.elementFromPoint(cx, cy);
      const dialogs = [...document.querySelectorAll('[role=dialog],[role=alertdialog],dialog[open]')].map((x) => desc(x) + ' text=' + String(x.innerText || '').replace(/\\s+/g, ' ').slice(0, 120));
      const cards = document.querySelectorAll('[class*="card"]:not([class*="cards"])').length;
      return JSON.stringify({ button: desc(el), at: [Math.round(cx), Math.round(cy)], top: desc(there), covered: !(there === el || el.contains(there) || (there && there.contains(el))), dialogs, cards, viewport: [window.innerWidth, window.innerHeight] });
    })()`).catch(() => "");
    if (typeof v === "string" && v !== "") return v.slice(0, 900);
  }
  return "no such element in the tree";
}

const inTreeHas = async (ctx: ExampleCtx, sel: string): Promise<boolean> => {
  for (const d of await treeDocs(ctx.cdp)) if ((await ctx.cdp.evaluate(d.session, `!!document.querySelector(${JSON.stringify(sel)})`).catch(() => false)) === true) return true;
  return false;
};

/** An Office panel's selectors: its button on the session's bar, its view, its root in the plugin's frame. */
interface PanelSel { title: string; key: string; app: string; button: string; view: string; root: string }
const panelOf = (title: string, key: string, app: string): PanelSel => ({ title, key, app, button: `[data-own-panel="${PLUGIN_ID}#${key}"]`, view: `[data-view="${PLUGIN_ID}#${key}"], [data-view^="${PLUGIN_ID}#${key}:"]`, root: `[data-office-panel=${app}]` });
const SHEETS = panelOf("Sheets", "sheets", "gridcraft");
const DOCS = panelOf("Documents", "documents", "wordcraft");
const stateOf = (ctx: ExampleCtx, p: PanelSel) => inLayer<string>(ctx, `(document.querySelector(${JSON.stringify(p.root)}) || {}).getAttribute?.('data-office-state') || ''`);
/** Open: the panel's view is in the window (its button may be on the bar or in the "Other panels" menu). */
const isOpen = (ctx: ExampleCtx, p: PanelSel) => inTreeHas(ctx, p.view);

/** Opens or closes a panel through the shared helper: its button on the bar, or its item in Office's own menu or in "Other
 *  panels" (opened first). Says which. */
async function togglePanel(ctx: ExampleCtx, p: PanelSel, ms: number): Promise<string> {
  // One way to open or close an added panel (the bar's button, a plugin's own menu, or Other panels), by its title.
  const action = (await isOpen(ctx, p))
    ? closeOwnPanel(ctx.cdp, p.title, ms, `${PLUGIN_ID}#${p.key}`)
    : openOwnPanel(ctx.cdp, p.title, ms);
  return action.catch(async (e: Error) => { throw new Error(`${e.message.slice(0, 160)} | the panel bar: ${await ownBarFacts(ctx)}`); });
}

/** What the panel bar holds now: how many added panels, whether the menu is open, and each one's button (bar or menu item) and
 *  whether it is pressed: what a failed press says, so a run shows the bar it met. */
async function ownBarFacts(ctx: ExampleCtx): Promise<string> {
  for (const d of await treeDocs(ctx.cdp)) {
    const v = await ctx.cdp.evaluate(d.session, `(() => { const r = document.querySelector('.cl-panel-toggles--own'); if (!r) return ''; const menu = r.querySelector('[data-own-menu]'); return JSON.stringify({ panels: r.getAttribute('data-own-panels'), menuExpanded: menu ? menu.getAttribute('aria-expanded') : 'no menu', items: [...r.querySelectorAll('[data-own-panel]')].map((b) => String(b.getAttribute('data-own-panel')).split('#').pop() + ':' + (b.getAttribute('role') ? 'menu' : 'bar') + ':' + (b.getAttribute('aria-pressed') ?? b.getAttribute('aria-checked'))) }); })()`).catch(() => "");
    if (typeof v === "string" && v !== "") return v;
  }
  return "no panel bar in the tree";
}

/** An Office panel open on the coding session's tab, its frame drawn (the window may load again when the layer is first
 *  served, which closes the panel: it is opened again until it stands). */
async function openPanel(ctx: ExampleCtx, p: PanelSel): Promise<string> {
  let why = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      if (!(await isOpen(ctx, p))) out(`${p.key} toggled_from=${await togglePanel(ctx, p, attempt === 0 ? 45_000 : 15_000)}`);
      return await until(`the ${p.title} panel's frame`, 20_000, async () => (await stateOf(ctx, p))?.value);
    } catch (e) {
      why = String((e as Error).message ?? e).slice(0, 600);
      // What the window held when the panel didn't stand: its view, its frame's state, the bar, the plugin's documents.
      out(`${p.key} open_attempt_${attempt}_failed view=${await isOpen(ctx, p)} frame_state=${(await stateOf(ctx, p))?.value ?? "none"} bar=${await ownBarFacts(ctx)} plugin_documents=${(await layerDocs(ctx.cdp, PLUGIN_ID)).length} button=${await coverFacts(ctx, `.cl-panel-toggles--own button${p.button}`)} menu_button=${await coverFacts(ctx, "[data-own-menu]")} busy=${await busyFacts(ctx)}`);
    }
  }
  return fail(`the ${p.title} panel didn't open (${why})`);
}

const CONFIRM = "[role=alertdialog].cl-confirm__box";

/** Closes a panel as a person does. A panel with unsaved changes asks first ("Close X? It has changes that aren't saved."): the
 *  row answers "Close anyway" so it goes on, prints that it was asked, and, unless the row says the panel may be dirty (`dirty`),
 *  FAILS afterwards: a panel whose document was saved or replaced must not still say it has unsaved changes. */
async function closePanel(ctx: ExampleCtx, p: PanelSel, o: { dirty?: boolean } = {}): Promise<void> {
  let asked: string | undefined;
  for (let attempt = 0; attempt < 3 && (await isOpen(ctx, p)); attempt++) {
    await togglePanel(ctx, p, 10_000).catch(async (e: Error) => out(`${p.key} close_press_failed: ${e.message.slice(0, 500)} busy=${await busyFacts(ctx)}`));
    // The view goes a moment after the press: pressed again too soon it would open the panel again.
    for (let i = 0; i < 10 && (await isOpen(ctx, p)); i++) {
      if (await inTreeHas(ctx, CONFIRM)) {
        asked = (await coverFacts(ctx, CONFIRM)).slice(0, 300);
        out(`${p.key} close_asked_to_confirm ${o.dirty === true ? "(expected: the row left it unsaved)" : "(unexpected)"}: ${asked}; answering Close anyway`);
        await pressInTree(ctx, "Close anyway", `${CONFIRM} button`, "=Close anyway", 10_000);
      }
      await sleep(400);
    }
  }
  if (asked !== undefined && o.dirty !== true) fail(`closing the ${p.title} panel asked to confirm unsaved changes, though its document was saved or replaced (${asked})`);
}

/** A panel's state once its download status has answered: a new panel says `download-checking` until then (it draws the same
 *  "Starting…" line as a start, never the button), so a read in that moment is "not yet known", not "absent". Bounded. */
async function settledState(ctx: ExampleCtx, p: PanelSel, first: string): Promise<string> {
  if (first !== "download-checking") return first;
  return until(`the ${p.title} panel's download check`, 30_000, async () => {
    const s = (await stateOf(ctx, p))?.value;
    return s !== undefined && s !== "download-checking" ? s : undefined;
  });
}

/** A panel's editor, which comes with MOSS (OfficeApp.bundled), started with no press: it never shows "Get the editor". */
async function editorUp(ctx: ExampleCtx, p: PanelSel): Promise<number> {
  const opened = await openPanel(ctx, p);
  out(`${p.key} panel_state_at_open=${opened}`);
  const first = await settledState(ctx, p, opened);
  if (first !== opened) out(`${p.key} panel_state_after_check=${first}`);
  out(`${p.key} graphics=${await graphicsFacts(ctx, p)}`);
  const button = (await inLayer<boolean>(ctx, `!!document.querySelector('${p.root} button.office__primary')`))?.value === true;
  out(`${p.key} bundled get_the_editor_button=${button}`);
  if (first === "download-unbundled") fail(`the ${p.title} panel says this MOSS has no build of its editor: plugins/office/editors/ wasn't staged`);
  if (button) fail(`the ${p.title} panel shows "Get the editor", though its editor comes with MOSS`);
  const t0 = Date.now();
  await until(`the ${p.title} editor ready`, 6 * 60_000, async () => {
    const s = (await stateOf(ctx, p))?.value;
    if (s === "failed") {
      const why = (await inLayer<string>(ctx, `[...document.querySelectorAll('${p.root} [role=alert]')].map((e) => e.textContent).join(' | ')`))?.value;
      out(`${p.key} panel_says=${s}: ${why ?? "no reason shown"}`);
      fail(`the ${p.title} panel says ${s}: ${why ?? "no reason shown"}`);
    }
    return s === "ready" ? s : undefined;
  }, async () => `state ${(await stateOf(ctx, p))?.value ?? "no frame"}; ${await dumpFrames(ctx.cdp)}`);
  const ms = Date.now() - t0;
  out(`${p.key} ready_after_ms=${ms}`);
  return ms;
}

/** The coding session's tab, with the workbook and the document in its folder. */
async function codingTab(ctx: ExampleCtx): Promise<string> {
  const codeId = (await ensureCodingSession(ctx, { withFile: true })) ?? fail("this run could not start a coding session");
  const folder = join(dirname(ctx.home), FILES_FOLDER);
  mkdirSync(folder, { recursive: true });
  const workbook = join(folder, WORKBOOK);
  if (!existsSync(workbook)) writeFileSync(workbook, minimalXlsx());
  if (!existsSync(join(folder, DOCUMENT))) writeFileSync(join(folder, DOCUMENT), minimalDocx());
  run.workbook = workbook;
  run.folder = folder;
  run.session = codeId;
  await toCodingSession(ctx.cdp, codeId, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));
  return codeId;
}

/** The tree path of a file in the coding session's folder, as a bot names it. */
async function treePath(ctx: ExampleCtx, name: string): Promise<string> {
  const computer = (await ctx.rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
  return `home/${computer}/${FILES_FOLDER}/${name}`;
}

/** What graphics the panel's frame has: a WebGPU adapter (and whose), and WebGL2 (and its renderer). */
async function graphicsFacts(ctx: ExampleCtx, p: PanelSel): Promise<string> {
  const r = await inLayer<string>(ctx, `(async () => {
    if (!document.querySelector(${JSON.stringify(p.root)})) return "";
    let gpu = "no navigator.gpu";
    if ("gpu" in navigator) {
      try { const a = await Promise.race([navigator.gpu.requestAdapter(), new Promise((r) => setTimeout(() => r("timeout"), 8000))]); gpu = a === "timeout" ? "requestAdapter timed out" : a ? "adapter " + [a.info && a.info.vendor, a.info && a.info.architecture].filter(Boolean).join("/") + (a.isFallbackAdapter ? " (fallback)" : "") : "no adapter"; } catch (e) { gpu = "error " + String(e && e.message || e).slice(0, 80); }
    }
    let gl = "no webgl2";
    try { const c = document.createElement("canvas"); const g = c.getContext("webgl2"); if (g) { const d = g.getExtension("WEBGL_debug_renderer_info"); gl = "webgl2 " + (d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER)); const l = g.getExtension("WEBGL_lose_context"); if (l) l.loseContext(); } } catch (e) { gl = "webgl2 error " + String(e && e.message || e).slice(0, 80); }
    return "webgpu: " + gpu + "; " + gl;
  })()`);
  return r?.value ?? "no frame answered";
}

/** A bot's tool call in the coding session whose tab holds the panel, its evidence line, and its failure when it errs. */
async function tool(ctx: ExampleCtx, name: string, input: Record<string, unknown>): Promise<{ text: string; images: number }> {
  const session = run.session ?? fail("no coding session");
  const seen = ctx.requests().length;
  const r = await callTurn(ctx, session, name, input);
  const images = ctx.requests().slice(seen).map((q) => q.toolResult?.images ?? 0).reduce((a, b) => Math.max(a, b), 0);
  out(`${name} session=${session} called=${r.called} isError=${r.result.isError} images=${images} cards=${r.cards.length} text=${r.result.text.slice(0, 300)}`);
  if (r.result.isError) fail(`${name}: ${r.result.text.slice(0, 240)}`);
  return { text: r.result.text, images };
}

/** A file on disk: changed from `before`, still a zip with its main part, one of `parts` holding `mark`. */
function onDisk(file: string, before: Uint8Array | undefined, mark: string, main: string, parts: readonly string[]): { after: Uint8Array; line: string } {
  if (!existsSync(file)) fail(`${file} isn't there`);
  const after = new Uint8Array(readFileSync(file));
  const f = zipFacts(after, mark, main, parts);
  const line = `sha=${sha(after)} bytes=${after.length} zip=${f.zip} ${main}=${f.main} parts=${f.parts} ${parts.join("|")}_has_${mark}=${f.has}`;
  out(`on_disk ${file.split(/[\\/]/).pop()} ${line}`);
  if (before !== undefined && sha(after) === sha(before)) fail("the file on disk didn't change");
  if (!f.zip || !f.main) fail(`the saved file isn't the format (zip=${f.zip}, ${main}=${f.main})`);
  if (!f.has) fail(`neither of ${parts.join(", ")} holds ${mark}`);
  return { after, line };
}

/** The picture a tool answered: inline (`images`), or a PNG file the coding session's bridge saved and named. */
export function pictureOf(ctx: Pick<ExampleCtx, "home">, r: { text: string; images: number }): string {
  if (r.images > 0) return `inline images=${r.images}`;
  const m = /Saved an image to home\/[^/\s]+\/(\S+\.png)/.exec(r.text);
  if (m === null) return "none: no image and no saved file named";
  // `home/<computer>/` is the folder the run's home sits in (as the coding session's own folder is: ensureCodingSession).
  const file = join(dirname(ctx.home), ...m[1]!.split("/"));
  if (!existsSync(file)) return `none: ${m[1]} isn't in the home`;
  const b = readFileSync(file);
  const png = b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  const w = png ? b.readUInt32BE(16) : 0;
  const h = png ? b.readUInt32BE(20) : 0;
  return png && w > 0 && h > 0 ? `file ${m[1]} png ${w}x${h} bytes=${b.length}` : `none: ${m[1]} isn't a PNG`;
}

/** Row 1: Sheets' bundled editor starts with no press and no download; the bot's OfficeScreenshot answers a picture. */
export async function officeFetchStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  try {
    const state = (await ctx.rpc.request<{ plugin: { state: string } }>("plugin.get", { id: PLUGIN_ID }).catch(() => undefined))?.plugin.state;
    out(`plugin_state=${state}`);
    if (state !== "running") fail(`the bundled office plugin is ${state ?? "not installed"}, not running`);
    const code = await codingTab(ctx);
    out(`coding_session=${code}`);
    const ms = await editorUp(ctx, SHEETS);
    const status = await tool(ctx, "OfficeStatus", {});
    if (!status.text.includes(code)) fail(`OfficeStatus doesn't list a Sheets panel on the coding session ${code}`);
    const shot = await tool(ctx, "OfficeScreenshot", { app: "sheets" });
    // A coding session's bridge keeps a tool's picture as a file and answers its path ("Saved an image to home/<computer>/…");
    // a bot's session gets it inline. Either way it is a real PNG of the editor.
    const picture = pictureOf(ctx, shot);
    out(`screenshot ${picture}`);
    if (picture.startsWith("none")) fail(`OfficeScreenshot answered no picture (${shot.text.slice(0, 160)})`);
    return `office ${osName()}: the Sheets panel started MOSS's own GridCraft build with no "Get the editor" (ready in ${ms} ms); the coding session ${code}'s OfficeStatus listed its panel and OfficeScreenshot answered a picture (${picture})`;
  } catch (e) {
    run.failed = "fetch";
    throw e;
  }
}

/** The Files panel, the workbook in its tree, and the preview's "Open in Sheets" (a real press: it opens the panel). */
async function openFromPreview(ctx: ExampleCtx): Promise<void> {
  await until("the Files toggle", 30_000, async () => {
    // Switch through the shared tab row. Hiding an editor to reach the
    // old shortcut would ask about its unsaved document.
    if (await inTreeHas(ctx, ".cl-panel__view[data-view=files]:not([hidden])")) return true;
    await openOwnPanel(ctx.cdp, "Files", 5_000);
    return undefined;
  });
  // The headless rows add files to this tree. Its rows can move between measuring a
  // centre and pressing it. Require the exact workbook selected before judging its preview.
  const path = await treePath(ctx, WORKBOOK);
  const item = `.cl-files__tree [role=treeitem][data-path=${JSON.stringify(path)}]`;
  await until(`${WORKBOOK} selected in Files`, 20_000, async () => {
    for (const d of await treeDocs(ctx.cdp)) {
      const first = await ctx.cdp.centerOf(d.session, item).catch(() => undefined);
      if (!first) continue;
      await sleep(250);
      const at = await ctx.cdp.centerOf(d.session, item).catch(() => undefined);
      if (!at || at.x !== first.x || at.y !== first.y) continue;
      await ctx.cdp.click(d.session, at.x, at.y);
      await sleep(700);
      if (await inTreeHas(ctx, `${item}[aria-selected=true]`)) return true;
      out(`the Files press missed ${WORKBOOK}: ${await coverFacts(ctx, item)}`);
    }
    return undefined;
  }, () => coverFacts(ctx, item));
  await pressInLayer(ctx, "the preview's Open in Sheets", "[data-office-preview=gridcraft] button", "Open in Sheets", 20_000);
  const said = await until("the preview's answer", 60_000, async () => {
    const t = (await inLayer<string>(ctx, "(document.querySelector('[data-office-preview] [role=status]') || {}).textContent || ''"))?.value;
    return t !== undefined && !t.startsWith("Opening") ? t : undefined;
  }).catch(() => "no answer");
  out(`preview_said=${said}`);
  const opened = await until("the Sheets panel open after the preview's press", 30_000, async () => ((await isOpen(ctx, SHEETS)) ? true : undefined)).then(() => true, () => false);
  out(`sheets_open_after_preview=${opened}`);
  if (!opened) fail(`the preview's press didn't open the Sheets panel (it said: ${said})`);
  await until(`${WORKBOOK} in the Sheets panel`, 60_000, async () => ((await inLayer<boolean>(ctx, `(document.querySelector('${SHEETS.root} .office__name') || {}).textContent === ${JSON.stringify(WORKBOOK)}`))?.value === true ? true : undefined));
  await checkEditorTab(ctx, PLUGIN_ID, SHEETS.key, WORKBOOK);
  out(`opened_from_preview=${WORKBOOK}`);
}

/** Row 2: Sheets closed; the preview's "Open in Sheets" opens it with the workbook; the bot edits and saves it. */
export async function officeSaveStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.failed !== undefined || run.workbook === undefined) fail(`needs the row before (${run.failed ?? "not run"})`);
  const before = new Uint8Array(readFileSync(run.workbook!));
  out(`workbook_before sha=${sha(before)} bytes=${before.length}`);
  await closePanel(ctx, SHEETS);
  const closed = !(await isOpen(ctx, SHEETS));
  out(`sheets_closed_before_preview=${closed}`);
  if (!closed) fail("the Sheets panel wouldn't close before the preview's press");
  await openFromPreview(ctx);
  const status = await tool(ctx, "OfficeStatus", {});
  if (!status.text.includes(WORKBOOK)) fail(`OfficeStatus doesn't name ${WORKBOOK} as open`);
  await tool(ctx, "OfficeExecute", { app: "sheets", command: "cell.set", params: { cell: "A2", input: MARK } });
  const read = await tool(ctx, "OfficeRequest", { app: "sheets", method: "cell.get", params: { cell: "A2" } });
  // Cells are read with a tool that only reads: no card.
  const cells = await callTurn(ctx, run.session!, "OfficeInspect", { app: "sheets", what: "cells", params: { range: "A1:B3" } });
  out(`inspect_cells cards=${cells.cards.length} isError=${cells.result.isError} text=${cells.result.text.slice(0, 300)}`);
  if (cells.result.isError || cells.cards.length > 0 || !answerOf(cells.result.text).startsWith('{"sheet": ') || !cells.result.text.includes(MARK)) fail(`OfficeInspect of the cells: ${cells.cards.length} cards, ${cells.result.text.slice(0, 240)}`);
  out(`cell_get_A2_has_mark=${read.text.includes(MARK)}`);
  const saved = await callTurn(ctx, run.session!, "OfficeSave", { app: "sheets" });
  // Which file was written last, as the host half says it.
  const how = await toolSoft(ctx, "OfficeStatus", {}, 20_000);
  let via = "(none reported)";
  try { via = (JSON.parse(how) as { lastSave?: { file?: string } }).lastSave?.file ?? via; } catch { /* not JSON */ }
  out(`last_save ${via}; OfficeSave isError=${saved.result.isError} text=${saved.result.text.slice(0, 600)}`);
  // The engine's own line, unchanged (on Windows it names the program holding the file).
  if (saved.result.isError || !saved.result.text.startsWith("Saved")) fail(`OfficeSave: ${saved.result.text.slice(0, 600)}`);
  if (!via.endsWith(`/${WORKBOOK}`)) fail(`OfficeStatus names ${via} as the last file saved, not ${WORKBOOK}`);
  const { after, line } = onDisk(run.workbook!, before, MARK, "xl/workbook.xml", CELL_PARTS);
  run.savedSha = sha(after);
  return `office ${osName()}: with Sheets closed, the Files preview's "Open in Sheets" opened the panel with ${WORKBOOK}; the coding session's OfficeExecute set A2 to ${MARK} and its OfficeSave said "${saved.result.text.slice(0, 80)}"; on disk ${line}`;
}

/** Row 3: a PDF export is held; its Save as… writes it where the person picks; the workbook on disk is unchanged. */
export async function officeExportStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.savedSha === undefined || run.workbook === undefined || run.folder === undefined) fail("needs the save row before");
  const tries: [string, Record<string, unknown>][] = [["file.exportPdf", {}], ["file.exportPdf", { path: "Budget.pdf" }], ["file.saveAs", { path: "Budget.pdf" }]];
  let held = "";
  for (const [command, params] of tries) {
    const session = run.session!;
    const r = await callTurn(ctx, session, "OfficeExecute", { app: "sheets", command, params });
    out(`export_try ${command} ${JSON.stringify(params)} isError=${r.result.isError} text=${r.result.text.slice(0, 160)}`);
    held = await until("the held export", 15_000, async () => (await inLayer<string>(ctx, "(document.querySelector('[data-office-held]') || {}).getAttribute?.('data-office-held') || ''"))?.value).catch(() => "");
    if (held !== "") break;
  }
  out(`held=${held || "none"}`);
  if (held === "") fail("the editor handed over no export for any of the commands tried");
  if (!held.toLowerCase().endsWith(".pdf")) fail(`the held file is ${held}, not a PDF`);
  const middle = sha(new Uint8Array(readFileSync(run.workbook!)));
  out(`workbook_after_export sha=${middle} (saved ${run.savedSha})`);
  if (middle !== run.savedSha) fail(`${WORKBOOK} on disk changed after the export (${run.savedSha} → ${middle})`);
  // The held file's Save as…: the person picks where (the test build's picker answers from the unit's answers file).
  const pdf = join(run.folder!, "Budget-export.pdf");
  const answers = join(ctx.root, UNIT_FILE_PICKS);
  writeFileSync(answers, `save=${pdf}\n`);
  try {
    await pressInLayer(ctx, "the held file's Save as…", "[data-office-held] button", "Save as…");
    await until("the exported PDF on disk", 30_000, async () => (existsSync(pdf) ? true : undefined)).catch(() => undefined);
  } finally {
    writeFileSync(answers, "");
  }
  const note = (await inLayer<string>(ctx, "(document.querySelector('[data-office-note]') || {}).textContent || ''"))?.value;
  out(`held_save_note=${note ?? "none"}`);
  if (!existsSync(pdf)) fail(`the held export's Save as… wrote nothing at ${pdf} (the panel said: ${note ?? "nothing"})`);
  const head = new TextDecoder().decode(readFileSync(pdf).subarray(0, 5));
  const now = sha(new Uint8Array(readFileSync(run.workbook!)));
  out(`exported_pdf bytes=${readFileSync(pdf).length} starts=${JSON.stringify(head)} workbook_sha=${now}`);
  if (head !== "%PDF-") fail(`the saved export isn't a PDF (it starts ${JSON.stringify(head)})`);
  if (now !== run.savedSha) fail(`${WORKBOOK} on disk changed (${run.savedSha} → ${now})`);
  const target = (await inLayer<string>(ctx, `(document.querySelector('${SHEETS.root} .office__name') || {}).textContent || ''`))?.value;
  if (target !== WORKBOOK) fail(`the panel's open file is ${target} after the export, not ${WORKBOOK}`);
  return `office ${osName()}: the bot's PDF export (${held}) was held, not written over the open file; its Save as… wrote ${pdf.split(/[\\/]/).pop()} (a PDF) where the person picked, and ${WORKBOOK} on disk is unchanged (${now}) and still the panel's file`;
}

/** Row 4: a bot's second edit, saved with the panel's own Save (the person's press). */
export async function officePanelSaveStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.savedSha === undefined || run.workbook === undefined) fail("needs the save row before");
  const before = new Uint8Array(readFileSync(run.workbook!));
  await tool(ctx, "OfficeExecute", { app: "sheets", command: "cell.set", params: { cell: "A3", input: MARK2 } });
  await pressSave(ctx, SHEETS);
  const note = await until("the Save's note", 60_000, async () => {
    const n = (await inLayer<string>(ctx, `(document.querySelector('${SHEETS.root} [data-office-note]') || {}).textContent || ''`))?.value;
    return n !== undefined && /^(Saved|Not saved)/.test(n) ? n : undefined;
  });
  out(`panel_save_note=${note}`);
  out(`dirty_after_save=${(await inLayer<boolean>(ctx, `!!document.querySelector('${SHEETS.root} [data-office-dirty]')`))?.value === true}`);
  if (!note.startsWith("Saved")) fail(`the panel's Save: ${note}`);
  const { line } = onDisk(run.workbook!, before, MARK2, "xl/workbook.xml", CELL_PARTS);
  return `office ${osName()}: a bot's OfficeExecute set A3 to ${MARK2}, the panel's own Save said "${note}"; on disk ${line}`;
}

/** Where the editor's round trip of `file` stands, by OfficeStatus: `checking` (also while the status names no such panel or no
 *  state yet: the rows' deadline fails that), `made`, `not made` or `skipped`, and why when it wasn't. */
async function roundTripOf(ctx: ExampleCtx, file: string): Promise<{ state: string; why?: string }> {
  const status = await tool(ctx, "OfficeStatus", {});
  try {
    for (const v of Object.values(JSON.parse(status.text) as Record<string, unknown>)) {
      const panels = (v as { panels?: { file?: string; roundTrip?: string; roundTripFailed?: string }[] } | null)?.panels;
      const p = Array.isArray(panels) ? panels.find((x) => x.file === file) : undefined;
      if (p !== undefined) return { state: p.roundTrip ?? "checking", ...(p.roundTripFailed !== undefined ? { why: p.roundTripFailed } : {}) };
    }
  } catch { /* not JSON: said below */ }
  return { state: "checking", why: `OfficeStatus names no panel with ${file}` };
}

/** Row 5: the Documents panel; a .docx opened, edited and saved by the bot; a copy at a path of its own. */
export async function officeDocsStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.failed !== undefined || run.folder === undefined) fail(`needs the first row (${run.failed ?? "not run"})`);
  // Two panels show at most: Sheets goes so Documents and Files fit.
  await closePanel(ctx, SHEETS);
  const ms = await editorUp(ctx, DOCS);
  const file = join(run.folder!, DOCUMENT);
  const before = new Uint8Array(readFileSync(file));
  const path = await treePath(ctx, DOCUMENT);
  const opened = await tool(ctx, "OfficeOpen", { path, app: "documents", discard: true });
  if (!opened.text.startsWith("Opened")) fail(`OfficeOpen: ${opened.text.slice(0, 200)}`);
  // The editor's round trip of the untouched document is made after the open: a plain document's is made, not given up and not
  // still going at the deadline.
  const trip = await until(`the round trip of ${DOCUMENT} to settle`, 100_000, async () => {
    const t = await roundTripOf(ctx, DOCUMENT);
    return t.state === "checking" ? undefined : t;
  }).catch(async () => ({ state: "checking", why: undefined as string | undefined }));
  out(`round_trip=${trip.state}${trip.why !== undefined ? ` why=${JSON.stringify(trip.why)}` : ""} open_said=${JSON.stringify(opened.text.slice(0, 240))}`);
  out(`docx_open_note=${JSON.stringify(await noteOf(ctx, DOCS))}`);
  if (trip.state !== "made") fail(`the editor's round trip of ${DOCUMENT} was ${trip.state === "checking" ? "still going after 100 s" : "not made"}${trip.why !== undefined ? ` (${trip.why})` : ""}`);
  if (/couldn't check what the editor kept/.test(opened.text)) fail(`OfficeOpen says the editor's round trip couldn't be made: ${opened.text.slice(0, 240)}`);
  await until(`${DOCUMENT} in the Documents panel`, 30_000, async () => ((await inLayer<boolean>(ctx, `(document.querySelector('${DOCS.root} .office__name') || {}).textContent === ${JSON.stringify(DOCUMENT)}`))?.value === true ? true : undefined));
  await tool(ctx, "OfficeExecute", { app: "documents", command: "text.insert", params: { text: ` ${DOC_MARK}` } });
  const saved = await tool(ctx, "OfficeSave", { app: "documents" });
  if (!saved.text.startsWith("Saved")) fail(`OfficeSave: ${saved.text.slice(0, 200)}`);
  const { line } = onDisk(file, before, DOC_MARK, "word/document.xml", DOC_PARTS);
  // WordCraft's copy (file.saveAs with copy): what it hands over is taken as the copy asked for, whatever its saveAs says.
  const copyPath = await treePath(ctx, "Report-copy.docx");
  const copy = await tool(ctx, "OfficeSave", { app: "documents", path: copyPath });
  if (!copy.text.startsWith("Saved")) fail(`OfficeSave with a path: ${copy.text.slice(0, 200)}`);
  const { line: copyLine } = onDisk(join(run.folder!, "Report-copy.docx"), undefined, DOC_MARK, "word/document.xml", DOC_PARTS);
  return `office ${osName()}: the Documents panel's editor started (${ms} ms); the coding session's OfficeOpen opened ${DOCUMENT}, OfficeExecute text.insert added ${DOC_MARK}, OfficeSave said "${saved.text.slice(0, 60)}"; on disk ${line}; a copy by OfficeSave with a path: ${copyLine}`;
}

/** Row 6: a document over 16 MB (a picture of random noise in word/media/) is opened and saved by the bot through MOSS's
 *  files, which write it in pieces; the file on disk is read back whole. */
export async function officeBigSaveStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.failed !== undefined || run.folder === undefined) fail(`needs the first row (${run.failed ?? "not run"})`);
  // The Documents panel is up from the row before; if it isn't, it is started here.
  if ((await inLayer<boolean>(ctx, `!!document.querySelector('${DOCS.root}')`))?.value !== true) await editorUp(ctx, DOCS);
  const bigFile = join(run.folder!, BIG_DOCUMENT);
  writeFileSync(bigFile, bigDocx(BIG_PICTURE_BYTES));
  const bigBefore = new Uint8Array(readFileSync(bigFile));
  out(`big_document_fixture parts=${listEntries(bigBefore).map((e) => `${e.name}=${e.size}`).join(",")}`);
  const openedFrom = Date.now();
  const bigOpened = await tool(ctx, "OfficeOpen", { path: await treePath(ctx, BIG_DOCUMENT), app: "documents", discard: true });
  if (!bigOpened.text.startsWith("Opened") || /not saved|can't be saved/i.test(bigOpened.text)) fail(`OfficeOpen of the big document: ${bigOpened.text.slice(0, 200)}`);
  const openMs = Date.now() - openedFrom;
  await until(`${BIG_DOCUMENT} in the Documents panel`, 60_000, async () => ((await inLayer<boolean>(ctx, `(document.querySelector('${DOCS.root} .office__name') || {}).textContent === ${JSON.stringify(BIG_DOCUMENT)}`))?.value === true ? true : undefined));
  await tool(ctx, "OfficeExecute", { app: "documents", command: "text.insert", params: { text: ` ${DOC_MARK}` } });
  const savedFrom = Date.now();
  const bigSaved = await tool(ctx, "OfficeSave", { app: "documents" });
  // Said, never judged: the machine and the turn around the call are in it too.
  out(`big_document took open=${(openMs / 1000).toFixed(1)}s save=${((Date.now() - savedFrom) / 1000).toFixed(1)}s`);
  if (!bigSaved.text.startsWith("Saved")) fail(`OfficeSave of the big document: ${bigSaved.text.slice(0, 200)}`);
  const { after: bigAfter, line: bigLine } = onDisk(bigFile, bigBefore, DOC_MARK, "word/document.xml", DOC_PARTS);
  out(`big_document_saved parts=${listEntries(bigAfter).map((e) => `${e.name}=${e.size}`).join(",")}`);
  const media = listEntries(bigAfter).filter((e) => !e.isDir && e.name.startsWith("word/media/")).map((e) => `${e.name}=${e.size}`);
  out(`big_document bytes=${bigAfter.length} before=${bigBefore.length} media=${media.join(",") || "none"}`);
  if (bigAfter.length <= 16 * 1024 * 1024) fail(`the saved document is ${bigAfter.length} bytes, not over 16 MB (media kept: ${media.join(", ") || "none"})`);
  return `office ${osName()}: a ${Math.round(bigBefore.length / 1048576)} MB document (${media.join(", ")}) opened by OfficeOpen, edited and saved by OfficeSave said "${bigSaved.text.slice(0, 60)}"; on disk ${bigLine} (over 16 MB)`;
}

// ---- Row 7: a picture in a document, a workbook and a presentation is kept when the editor saves it ----

const A_NS = `${NS}/drawingml/2006/main`;
const R_NS = `${NS}/officeDocument/2006/relationships`;
const DECKS = panelOf("Slides", "slides", "deckcraft");
const XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
const CT = (extra: string) => `${XML}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${extra}</Types>`;
const RELS = (items: [id: string, type: string, target: string][]) => `${XML}<Relationships xmlns="${NS}/package/2006/relationships">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="${R_NS}/${type}" Target="${target}"/>`).join("")}</Relationships>`;

/** A .docx whose body holds `pictures` as Word writes them (inline, with the frame locks and the stretch). */
export function docxWithPictures(pictures: { name: string; bytes: Uint8Array }[]): Uint8Array {
  const body = pictures.map((p, i) => `<w:p><w:r><w:rPr><w:noProof/></w:rPr><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="1828800" cy="1828800"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${i + 1}" name="Picture ${i + 1}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="${A_NS}" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="${A_NS}"><a:graphicData uri="${NS}/drawingml/2006/picture"><pic:pic xmlns:pic="${NS}/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${i + 1}" name="${p.name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId${i + 1}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1828800" cy="1828800"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`).join("");
  const files: Record<string, string | Uint8Array> = {
    "[Content_Types].xml": CT(`<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>`),
    "_rels/.rels": RELS([["rId1", "officeDocument", "word/document.xml"]]),
    "word/_rels/document.xml.rels": RELS(pictures.map((p, i) => [`rId${i + 1}`, "image", `media/${p.name}`] as [string, string, string])),
    "word/document.xml": `${XML}<w:document xmlns:w="${NS}/wordprocessingml/2006/main" xmlns:r="${R_NS}" xmlns:wp="${NS}/drawingml/2006/wordprocessingDrawing" xmlns:a="${A_NS}" xmlns:pic="${NS}/drawingml/2006/picture"><w:body><w:p><w:r><w:t>Picture report.</w:t></w:r></w:p>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`,
  };
  for (const p of pictures) files[`word/media/${p.name}`] = p.bytes;
  return storedZip(files);
}

/** A one-sheet .xlsx with a picture on it (a drawing part that points at xl/media/image1.png). */
export function xlsxWithPicture(png: Uint8Array): Uint8Array {
  const xdr = `${NS}/drawingml/2006/spreadsheetDrawing`;
  return storedZip({
    "[Content_Types].xml": CT(`<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`),
    "_rels/.rels": RELS([["rId1", "officeDocument", "xl/workbook.xml"]]),
    "xl/workbook.xml": `${XML}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${R_NS}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": RELS([["rId1", "worksheet", "worksheets/sheet1.xml"]]),
    "xl/worksheets/sheet1.xml": `${XML}<worksheet xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${R_NS}"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><drawing r:id="rId1"/></worksheet>`,
    "xl/worksheets/_rels/sheet1.xml.rels": RELS([["rId1", "drawing", "../drawings/drawing1.xml"]]),
    "xl/drawings/drawing1.xml": `${XML}<xdr:wsDr xmlns:xdr="${xdr}" xmlns:a="${A_NS}" xmlns:r="${R_NS}"><xdr:twoCellAnchor><xdr:from><xdr:col>2</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>2</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>6</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>10</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="Picture 1"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1828800" cy="1828800"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`,
    "xl/drawings/_rels/drawing1.xml.rels": RELS([["rId1", "image", "../media/image1.png"]]),
    "xl/media/image1.png": png,
  });
}

/** A one-slide .pptx with a picture on the slide (ppt/media/image1.png). */
export function pptxWithPicture(png: Uint8Array, extraShapes = ""): Uint8Array {
  const P = `${NS}/presentationml/2006/main`;
  const ns = `xmlns:a="${A_NS}" xmlns:r="${R_NS}" xmlns:p="${P}"`;
  const tree = (inner: string) => `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${inner}</p:spTree></p:cSld>`;
  const clr = (n: string, v: string) => `<a:${n}><a:srgbClr val="${v}"/></a:${n}>`;
  const fills = `<a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>`;
  const theme = `${XML}<a:theme xmlns:a="${A_NS}" name="Office"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>${clr("dk2", "44546A")}${clr("lt2", "E7E6E6")}${clr("accent1", "4472C4")}${clr("accent2", "ED7D31")}${clr("accent3", "A5A5A5")}${clr("accent4", "FFC000")}${clr("accent5", "5B9BD5")}${clr("accent6", "70AD47")}${clr("hlink", "0563C1")}${clr("folHlink", "954F72")}</a:clrScheme><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Office">${fills}</a:fmtScheme></a:themeElements></a:theme>`;
  return storedZip({
    "[Content_Types].xml": CT(`<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>`),
    "_rels/.rels": RELS([["rId1", "officeDocument", "ppt/presentation.xml"]]),
    "ppt/presentation.xml": `${XML}<p:presentation ${ns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": RELS([["rId1", "slideMaster", "slideMasters/slideMaster1.xml"], ["rId2", "slide", "slides/slide1.xml"], ["rId3", "theme", "theme/theme1.xml"]]),
    "ppt/slideMasters/slideMaster1.xml": `${XML}<p:sldMaster ${ns}>${tree("")}<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`,
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": RELS([["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"], ["rId2", "theme", "../theme/theme1.xml"]]),
    "ppt/slideLayouts/slideLayout1.xml": `${XML}<p:sldLayout ${ns} type="blank">${tree("")}</p:sldLayout>`,
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": RELS([["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"]]),
    "ppt/slides/slide1.xml": `${XML}<p:sld ${ns}>${tree(`<p:pic><p:nvPicPr><p:cNvPr id="2" name="Picture 1"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="2743200" cy="2743200"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>${extraShapes}`)}</p:sld>`,
    "ppt/slides/_rels/slide1.xml.rels": RELS([["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"], ["rId2", "image", "../media/image1.png"]]),
    "ppt/theme/theme1.xml": theme,
    "ppt/media/image1.png": png,
  });
}


/** The media parts of a package: name and a hash of their bytes. */
export function mediaOf(bytes: Uint8Array): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of listEntries(bytes)) {
    if (e.isDir || !/(^|\/)media\//.test(e.name)) continue;
    out.set(e.name, createHash("sha256").update(entryData(bytes, e, (d) => Bun.hash.crc32(d), e.size)).digest("hex").slice(0, 12));
  }
  return out;
}

const fmtMedia = (m: Map<string, string>) => [...m].map(([n, h]) => `${n}:${h}`).join(",") || "none";

/** What the editor keeps, by the hashes of the bytes (the names may change: a part is kept when its hash is still there). */
export function lostMedia(before: Map<string, string>, after: Map<string, string>): string[] {
  const have = new Set(after.values());
  return [...before].filter(([, h]) => !have.has(h)).map(([n]) => n);
}

/** A bot tool answered as text, an error included (the editor's frame can't be reached from here: the bot tools are the way in). */
async function toolSoft(ctx: ExampleCtx, name: string, input: Record<string, unknown>, limit = 700): Promise<string> {
  const r = await callTurn(ctx, run.session ?? fail("no coding session"), name, input);
  return `${r.result.isError ? "error: " : ""}${r.result.text}`.replace(/\s+/g, " ").slice(0, limit);
}

/** The editor's own list of its documents (and the shown one), as it answers through the bot tools: what an open is
 *  confirmed by, printed so a run says what each editor reported. */
async function editorList(ctx: ExampleCtx, p: PanelSel): Promise<string> {
  if (p.app === "wordcraft") return `view.switchWindows ${await toolSoft(ctx, "OfficeExecute", { app: p.key, command: "view.switchWindows", params: {} })}`;
  if (p.app === "gridcraft") return `window.list ${await toolSoft(ctx, "OfficeRequest", { app: p.key, method: "window.list", params: {} })}`;
  return `docInspect ${(await toolSoft(ctx, "OfficeInspect", { app: p.key })).slice(0, 350)} | ui ${(await toolSoft(ctx, "OfficeInspect", { app: p.key, what: "ui" })).slice(0, 350)}`;
}

/** The name of the document the editor shows now, as it says (the bot tools are the way in), or what it answered when it didn't say. */
async function shownDocument(ctx: ExampleCtx, p: PanelSel): Promise<string> {
  const raw = p.app === "wordcraft" ? await toolSoft(ctx, "OfficeExecute", { app: p.key, command: "view.switchWindows", params: {} }, 20_000)
    : p.app === "gridcraft" ? await toolSoft(ctx, "OfficeRequest", { app: p.key, method: "window.list", params: {} }, 20_000)
      : await toolSoft(ctx, "OfficeInspect", { app: p.key }, 20_000);
  try {
    const v = JSON.parse(answerOf(raw)) as unknown;
    const list = Array.isArray(v) ? v : (v as { documents?: unknown[] }).documents;
    if (Array.isArray(list)) {
      const live = (list as { title?: string; active?: boolean; hidden?: boolean }[]).filter((d) => d.hidden !== true);
      return String(live.find((d) => d.active === true)?.title ?? "(no shown document in the list)");
    }
    return String((v as { path?: unknown }).path ?? "(no path)");
  } catch {
    return `(unreadable: ${raw.slice(0, 120)})`;
  }
}

/** Makes the editor show a document that Office didn't open, not through Office: what a Save must then refuse to write over
 *  the file Office opened. First the editor's own new document (File > New); where the editor still shows `target`, a third
 *  file handed to it as a page does (`<app>:open`). Says what happened; `shown` is what the editor shows after, and the row
 *  fails if that is still `target` (it didn't exercise the refusal). */
async function showOtherDocument(ctx: ExampleCtx, p: PanelSel, target: string, other: { file: string; bytes: Uint8Array }): Promise<string> {
  const stem = target.replace(/\.[^.]*$/, "").toLowerCase();
  const still = (shown: string) => shown.toLowerCase().includes(stem);
  const fresh = await toolSoft(ctx, "OfficeExecute", { app: p.key, command: "file.new", params: {} });
  let shown = await shownDocument(ctx, p);
  let how = `file.new ${fresh.slice(0, 100)}`;
  if (still(shown)) {
    const sent = await inPanel<string>(ctx, p, `(() => { const c = document.getElementById(${JSON.stringify(`${p.app}_canvas`)}); if (!c) return "no canvas"; c.dispatchEvent(new CustomEvent(${JSON.stringify(`${p.app}:open`)}, { detail: { name: ${JSON.stringify(other.file)}, bytes: Uint8Array.from(atob(${JSON.stringify(Buffer.from(other.bytes).toString("base64"))}), (ch) => ch.charCodeAt(0)) } })); return "event sent"; })()`);
    await sleep(4000);
    shown = await shownDocument(ctx, p);
    how += `; ${p.app}:open ${other.file} ${sent ?? "no frame"}`;
  }
  out(`show_other ${how}; shown=${shown}`);
  if (still(shown)) fail(`the editor was made to show another document by neither File > New nor a file handed to it (${how}), so the refusal wasn't exercised; it still shows ${shown}`);
  return shown;
}

/** Row 7: each editor opens a file with a picture in it (a Word-style .docx small and big, an .xlsx, a .pptx), the open
 *  confirmed by the editor (OfficeOpen answers Opened only when its list of documents shows the file), and saves it in place;
 *  the picture's bytes must still be in the file on disk. Every variant prints what the editor reported; any lost picture or
 *  failed variant fails the row, at its end. A .docx the editor inserts a picture into itself is printed, not judged. */
export async function officePicturesStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.failed !== undefined || run.folder === undefined) fail(`needs the first row (${run.failed ?? "not run"})`);
  const lost: string[] = [];
  const found: string[] = [];
  const attempt = async (label: string, body: () => Promise<string>) => {
    try {
      found.push(`${label}: ${await body()}`);
    } catch (e) {
      lost.push(`${label}: ${(e as Error).message.slice(0, 200)}`);
      out(`picture_probe ${label} ERROR ${(e as Error).message.slice(0, 300)}`);
    }
  };
  const nameShown = (p: PanelSel, name: string) => until(`${name} in the ${p.title} panel`, 60_000, async () => ((await inLayer<boolean>(ctx, `(document.querySelector('${p.root} .office__name') || {}).textContent === ${JSON.stringify(name)}`))?.value === true ? true : undefined));
  /** Opens `file` (just written with `bytes`), prints what the editor reports, saves in place, compares the media on disk. */
  const probe = async (label: string, p: PanelSel, app: string, file: string, bytes: Uint8Array) => {
    await attempt(label, async () => {
      const path = join(run.folder!, file);
      writeFileSync(path, bytes);
      const want = mediaOf(bytes);
      if (want.size === 0) fail("the fixture holds no media");
      out(`picture_probe ${label} documents_before_open=${await editorList(ctx, p)}`);
      const opened = await tool(ctx, "OfficeOpen", { path: await treePath(ctx, file), app, discard: true });
      if (!opened.text.startsWith("Opened")) fail(`OfficeOpen: ${opened.text.slice(0, 160)}`);
      await nameShown(p, file);
      out(`picture_probe ${label} documents_after_open=${await editorList(ctx, p)}`);
      const inspect = (await tool(ctx, "OfficeInspect", { app })).text;
      out(`picture_probe ${label} fixture_media=${fmtMedia(want)} bytes=${bytes.length} inspect_hits=${(inspect.match(/image|picture|drawing|media|blip/gi) ?? []).length} inspect=${inspect.replace(/\s+/g, " ").slice(0, 400)}`);
      if (app === "documents") {
        out(`picture_probe ${label} file.info=${await toolSoft(ctx, "OfficeExecute", { app, command: "file.info", params: {} })}`);
        // WordCraft's own record of the pictures an open left out (#6005): file.strictReport's missing_pictures.
        const report = await tool(ctx, "OfficeExecute", { app, command: "file.strictReport", params: {} }).then((r) => r.text, (e: Error) => `error ${e.message}`);
        out(`picture_probe ${label} strict_report=${report.replace(/\s+/g, " ").slice(0, 500)}`);
      }
      const saved = await tool(ctx, "OfficeSave", { app });
      if (!saved.text.startsWith("Saved")) fail(`OfficeSave: ${saved.text.slice(0, 160)}`);
      const after = new Uint8Array(readFileSync(path));
      const got = mediaOf(after);
      out(`picture_probe ${label} saved bytes=${after.length} media=${fmtMedia(got)} parts=${listEntries(after).map((e) => e.name).join("|")}`);
      const missing = lostMedia(want, got);
      if (missing.length > 0) fail(`lost ${missing.join(", ")}`);
      return `kept ${fmtMedia(got)} (${after.length} bytes)`;
    });
  };
  const small = (type: 0 | 2) => noisePng(64, 64, type);
  // Documents.
  await attempt("docx_editor", async () => { await editorUp(ctx, DOCS); return "up"; });
  await probe("docx_rgb_small", DOCS, "documents", "Pic-rgb.docx", docxWithPictures([{ name: "p1.png", bytes: small(2) }]));
  await probe("docx_grey_small", DOCS, "documents", "Pic-grey.docx", docxWithPictures([{ name: "p1.png", bytes: small(0) }]));
  await probe("docx_rgb_big", DOCS, "documents", "Pic-big.docx", docxWithPictures([{ name: "big.png", bytes: noisePng(2048, 3400, 2) }]));
  // The editor's own picture insert, saved: printed for the record, not judged (its parameters are the editor's own).
  await attempt("docx_own_insert", async () => {
    // A few bytes: the scripted turn that carries the call reads a line of a limited length.
    const png = Buffer.from(noisePng(4, 4, 2)).toString("base64");
    const answer = await toolSoft(ctx, "OfficeExecute", { app: "documents", command: "insert.picture", params: { data: png, alt: "probe" } });
    out(`picture_probe docx_own_insert insert.picture=${answer.slice(0, 300)}`);
    const saved = await tool(ctx, "OfficeSave", { app: "documents" }).then((r) => r.text, (e: Error) => `error ${e.message}`);
    out(`picture_probe docx_own_insert OfficeSave=${saved.slice(0, 200)} file_media=${fmtMedia(mediaOf(new Uint8Array(readFileSync(join(run.folder!, "Pic-big.docx")))))}`);
    return "printed";
  });
  // Sheets.
  await closePanel(ctx, DOCS);
  await attempt("xlsx_editor", async () => { await editorUp(ctx, SHEETS); return "up"; });
  await probe("xlsx_rgb_small", SHEETS, "sheets", "Pic.xlsx", xlsxWithPicture(small(2)));
  // Slides.
  await closePanel(ctx, SHEETS);
  await attempt("pptx_editor", async () => { await editorUp(ctx, DECKS); return "up"; });
  await probe("pptx_rgb_small", DECKS, "slides", "Pic.pptx", pptxWithPicture(small(2)));
  out(`picture_probe summary ok=[${found.map((f) => f.split(":")[0]).join(",")}] failed=[${lost.map((f) => f.split(":")[0]).join(",")}]`);
  if (lost.length > 0) fail(`pictures not kept or a variant failed: ${lost.join(" | ")}`);
  return `office ${osName()}: ${found.join("; ")}`;
}

// ---- Row 8: opening a second file over an edited one never writes either file with the other's content ----

/** A one-sheet .xlsx with `text` in A1 (as an inline string: the editor keeps it in the shared strings). */
export function xlsxOf(text: string): Uint8Array {
  return storedZip({
    "[Content_Types].xml": `${XML}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    "_rels/.rels": RELS([["rId1", "officeDocument", "xl/workbook.xml"]]),
    "xl/workbook.xml": `${XML}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${R_NS}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": RELS([["rId1", "worksheet", "worksheets/sheet1.xml"]]),
    "xl/worksheets/sheet1.xml": `${XML}<worksheet xmlns="${NS}/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${text}</t></is></c></row></sheetData></worksheet>`,
  });
}

/** A one-paragraph .docx reading `text`. */
export function docxOf(text: string): Uint8Array {
  return storedZip({
    "[Content_Types].xml": `${XML}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    "_rels/.rels": RELS([["rId1", "officeDocument", "word/document.xml"]]),
    "word/document.xml": `${XML}<w:document xmlns:w="${NS}/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
  });
}

/** One editor's part of the crossing row. */
interface Crossing {
  label: string;
  panel: PanelSel;
  app: string;
  ext: string;
  /** The two files on disk, each known by what only it holds. */
  a: { file: string; bytes: Uint8Array };
  b: { file: string; bytes: Uint8Array };
  /** What a file's bytes hold: A's own content, B's, and the edit made to A. */
  isA(bytes: Uint8Array): boolean;
  isB(bytes: Uint8Array): boolean;
  hasEdit(bytes: Uint8Array): boolean;
  /** A third file, handed to the editor itself (not through Office) where File > New doesn't make it show another document. */
  other: { file: string; bytes: Uint8Array };
  /** The edit to A. */
  edit: { command: string; params: Record<string, unknown> };
}

const EDIT_MARK = "OFFICE-CROSS-EDIT";

/** The row's work for one editor: A opened and edited, B opened over it, the save, both files read back; then the editor made
 *  to show a document of its own, and a save that must write nothing. */
async function cross(ctx: ExampleCtx, c: Crossing, notes: string[]): Promise<void> {
  const { panel: p, app } = c;
  const fileA = join(run.folder!, c.a.file);
  const fileB = join(run.folder!, c.b.file);
  writeFileSync(fileA, c.a.bytes);
  writeFileSync(fileB, c.b.bytes);
  const shaA0 = sha(c.a.bytes);
  const shaB0 = sha(c.b.bytes);
  out(`${c.label} documents_before_open_A=${await editorList(ctx, p)}`);
  const opened = await tool(ctx, "OfficeOpen", { path: await treePath(ctx, c.a.file), app, discard: true });
  if (!opened.text.startsWith("Opened")) fail(`${c.label}: OfficeOpen of A: ${opened.text.slice(0, 200)}`);
  await until(`${c.a.file} in the ${p.title} panel`, 60_000, async () => ((await inLayer<boolean>(ctx, `(document.querySelector('${p.root} .office__name') || {}).textContent === ${JSON.stringify(c.a.file)}`))?.value === true ? true : undefined));
  await checkEditorTab(ctx, PLUGIN_ID, p.key, c.a.file);
  out(`${c.label} documents_after_open_A=${await editorList(ctx, p)}`);
  await tool(ctx, "OfficeExecute", { app, command: c.edit.command, params: c.edit.params });
  await sleep(500);
  out(`${c.label} documents_before_open_B=${await editorList(ctx, p)}`);
  // B over the edited A: without discard the unsaved work is refused; with it the open is the editor's to confirm.
  const plain = await callTurn(ctx, run.session!, "OfficeOpen", { path: await treePath(ctx, c.b.file), app });
  out(`${c.label} open_B_without_discard isError=${plain.result.isError} text=${plain.result.text.slice(0, 200)}`);
  let secondOpened = !plain.result.isError;
  if (plain.result.isError) {
    const forced = await callTurn(ctx, run.session!, "OfficeOpen", { path: await treePath(ctx, c.b.file), app, discard: true });
    out(`${c.label} open_B_with_discard isError=${forced.result.isError} text=${forced.result.text.slice(0, 260)}`);
    secondOpened = !forced.result.isError && forced.result.text.startsWith("Opened");
    if (forced.result.isError && !/wasn't opened/.test(forced.result.text)) fail(`${c.label}: OfficeOpen of B failed for another reason: ${forced.result.text.slice(0, 200)}`);
  }
  await sleep(1500);
  const shownName = (await inLayer<string>(ctx, `(document.querySelector('${p.root} .office__name') || {}).textContent || ''`))?.value;
  out(`${c.label} second_open=${secondOpened ? "opened" : "refused"} panel_name=${shownName} documents=${await editorList(ctx, p)}`);
  // The editor's own list holds the one document: a replaced document is closed in the editor, not left beside the new one.
  const holdsA = await editorHolds(ctx, p, c.a.file);
  const holdsB = await editorHolds(ctx, p, c.b.file);
  if (typeof holdsA === "string" || typeof holdsB === "string") fail(`${c.label}: the editor's list of documents couldn't be read after the second open: ${typeof holdsA === "string" ? holdsA : holdsB}`);
  if (secondOpened && (holdsB !== true || holdsA !== false)) fail(`${c.label}: B was opened over A, but the editor's documents are not just B (holds A=${holdsA}, holds B=${holdsB}): the replaced document was left open`);
  if (!secondOpened && holdsA !== true) fail(`${c.label}: B wasn't opened, but the editor no longer holds A (holds A=${holdsA}, holds B=${holdsB})`);
  if (secondOpened && shownName !== c.b.file) fail(`${c.label}: OfficeOpen said B opened, but the panel's file is ${shownName}`);
  if (!secondOpened && shownName !== c.a.file) fail(`${c.label}: OfficeOpen said B wasn't opened, but the panel's file is ${shownName}, not ${c.a.file}`);
  const saved = await tool(ctx, "OfficeSave", { app });
  if (!saved.text.startsWith("Saved")) fail(`${c.label}: OfficeSave: ${saved.text.slice(0, 200)}`);
  const a1 = new Uint8Array(readFileSync(fileA));
  const b1 = new Uint8Array(readFileSync(fileB));
  out(`${c.label} after_save A bytes=${a1.length} is_A=${c.isA(a1)} is_B=${c.isB(a1)} edit=${c.hasEdit(a1)}; B bytes=${b1.length} is_A=${c.isA(b1)} is_B=${c.isB(b1)} edit=${c.hasEdit(b1)}`);
  if (secondOpened) {
    // The editor shows B and Save wrote B: B holds its own content and none of A's; A was never saved.
    if (!c.isB(b1) || c.isA(b1) || c.hasEdit(b1)) fail(`${c.label}: B was opened but its file on disk is not B's content alone (is_B=${c.isB(b1)}, is_A=${c.isA(b1)}, edit=${c.hasEdit(b1)})`);
    if (sha(a1) !== shaA0) fail(`${c.label}: A changed on disk though B was the open document`);
    notes.push(`B shown and saved (B holds its own content, A untouched)`);
  } else {
    // B wasn't opened: Save wrote A, with its edit; B is exactly as it was.
    if (!c.isA(a1) || c.isB(a1) || !c.hasEdit(a1)) fail(`${c.label}: B wasn't opened but A's file on disk is not A's content with its edit (is_A=${c.isA(a1)}, is_B=${c.isB(a1)}, edit=${c.hasEdit(a1)})`);
    if (sha(b1) !== shaB0) fail(`${c.label}: B changed on disk though it wasn't opened`);
    notes.push(`B refused, A saved with its edit, B untouched`);
  }
  // The editor shows a document Office didn't open: a Save writes nothing, and says why.
  const target = secondOpened ? c.b.file : c.a.file;
  const targetFile = secondOpened ? fileB : fileA;
  const before = sha(new Uint8Array(readFileSync(targetFile)));
  const shownOther = await showOtherDocument(ctx, p, target, c.other);
  await sleep(1000);
  out(`${c.label} documents_after_other=${await editorList(ctx, p)} (shows ${shownOther})`);
  const refused = await callTurn(ctx, run.session!, "OfficeSave", { app });
  out(`${c.label} save_over_other isError=${refused.result.isError} text=${refused.result.text.slice(0, 260)}`);
  if (!refused.result.isError || !refused.result.text.includes("showing a different document")) fail(`${c.label}: a Save while the editor shows another document wasn't refused with the different-document line: ${refused.result.text.slice(0, 200)}`);
  out(`${c.label} before_close documents: ${await docsCompact(ctx, p)}; the panel shows unsaved dot=${(await inLayer<boolean>(ctx, `!!document.querySelector('${p.root} [data-office-dirty]')`))?.value === true}`);
  const afterRefusal = sha(new Uint8Array(readFileSync(targetFile)));
  out(`${c.label} ${target}_sha_before=${before} after=${afterRefusal}`);
  if (afterRefusal !== before) fail(`${c.label}: ${target} changed on disk though the Save was refused`);
}

/** The editor's documents (title, unsaved, shown), read through the bot tools; a string says why they couldn't be read. */
async function docsRead(ctx: ExampleCtx, p: PanelSel): Promise<{ title?: string; path?: string; dirty?: boolean; active?: boolean; hidden?: boolean }[] | string> {
  const raw = p.app === "wordcraft" ? await toolSoft(ctx, "OfficeExecute", { app: p.key, command: "view.switchWindows", params: {} }, 20_000)
    : p.app === "gridcraft" ? await toolSoft(ctx, "OfficeRequest", { app: p.key, method: "window.list", params: {} }, 20_000)
      : await toolSoft(ctx, "OfficeInspect", { app: p.key, what: "ui" }, 20_000);
  try {
    const v = JSON.parse(answerOf(raw)) as unknown;
    const list = Array.isArray(v) ? v : (v as { documents?: unknown[] }).documents;
    return Array.isArray(list) ? (list as { title?: string; path?: string }[]) : `(no list: ${raw.slice(0, 100)})`;
  } catch {
    return `(unreadable: ${raw.slice(0, 100)})`;
  }
}

/** A compact line of the editor's documents (title, unsaved, shown), for the line before a close. */
async function docsCompact(ctx: ExampleCtx, p: PanelSel): Promise<string> {
  const list = await docsRead(ctx, p);
  if (typeof list === "string") return list;
  return list.map((d) => `${d.title ?? d.path ?? "?"}${d.dirty === true ? " UNSAVED" : ""}${d.active === true ? " shown" : ""}${d.hidden === true ? " hidden" : ""}`).join(" | ") || "(none)";
}

/** Whether a file is among the editor's documents (by its name, with or without the extension, as the editors title it). */
async function editorHolds(ctx: ExampleCtx, p: PanelSel, file: string): Promise<boolean | string> {
  const list = await docsRead(ctx, p);
  if (typeof list === "string") return list;
  const stem = (s: string) => s.replace(/\.[a-z]+$/i, "").toLowerCase();
  return list.some((d) => [d.title, d.path].some((t) => typeof t === "string" && stem(t.split(/[\\/]/).pop()!) === stem(file)));
}

/** Row 8: with one document open and edited, a second is opened over it (OfficeOpen). Either the editor shows the second and Save
 *  writes the second's content, or the open answers "wasn't opened" and Save still writes the first: the two files are never
 *  written with each other's content, in each of the three editors. Then the editor is made to show a document of its own, and a
 *  Save (OfficeSave) is refused with the different-document line and writes nothing. */
export async function officeOpenSaveStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.failed !== undefined || run.folder === undefined) fail(`needs the first row (${run.failed ?? "not run"})`);
  const failures: string[] = [];
  const notes: string[] = [];
  const png = (n: number) => noisePng(32 + n, 32 + n, 2);
  const sections: { label: string; before?: () => Promise<void>; c: Crossing }[] = [
    {
      label: "pptx",
      before: async () => { await closePanel(ctx, SHEETS); await closePanel(ctx, DOCS); await editorUp(ctx, DECKS); },
      c: ((): Crossing => {
        const a = pptxWithPicture(png(1));
        const b = pptxWithPicture(png(2));
        const hashes = (x: Uint8Array) => new Set(mediaOf(x).values());
        const has = (x: Uint8Array, y: Uint8Array) => [...hashes(y)].every((h) => hashes(x).has(h));
        return {
          label: "pptx", panel: DECKS, app: "slides", ext: "pptx",
          a: { file: "Cross-A.pptx", bytes: a }, b: { file: "Cross-B.pptx", bytes: b },
          isA: (x) => has(x, a), isB: (x) => has(x, b),
          hasEdit: (x) => zipFacts(x, EDIT_MARK, "ppt/slides/slide1.xml", ["ppt/slides/slide1.xml"]).has,
          edit: { command: "shape.insert", params: { preset: "roundRect", rect: [100, 100, 240, 120], text: EDIT_MARK } },
          other: { file: "Cross-C.pptx", bytes: pptxWithPicture(png(3)) },
        };
      })(),
    },
    {
      label: "docx",
      before: async () => { await closePanel(ctx, SHEETS); await closePanel(ctx, DECKS); await editorUp(ctx, DOCS); },
      c: {
        label: "docx", panel: DOCS, app: "documents", ext: "docx",
        a: { file: "Cross-A.docx", bytes: docxOf("CROSS-A-BASE") }, b: { file: "Cross-B.docx", bytes: docxOf("CROSS-B-BASE") },
        isA: (b) => zipFacts(b, "CROSS-A-BASE", "word/document.xml", DOC_PARTS).has,
        isB: (b) => zipFacts(b, "CROSS-B-BASE", "word/document.xml", DOC_PARTS).has,
        hasEdit: (b) => zipFacts(b, EDIT_MARK, "word/document.xml", DOC_PARTS).has,
        edit: { command: "text.insert", params: { text: ` ${EDIT_MARK}` } },
        other: { file: "Cross-C.docx", bytes: docxOf("CROSS-C-BASE") },
      },
    },
    {
      label: "xlsx",
      before: async () => { await closePanel(ctx, DOCS); await closePanel(ctx, DECKS); await editorUp(ctx, SHEETS); },
      c: {
        label: "xlsx", panel: SHEETS, app: "sheets", ext: "xlsx",
        a: { file: "Cross-A.xlsx", bytes: xlsxOf("CROSS-A-BASE") }, b: { file: "Cross-B.xlsx", bytes: xlsxOf("CROSS-B-BASE") },
        isA: (b) => xlsxFacts(b, "CROSS-A-BASE").has,
        isB: (b) => xlsxFacts(b, "CROSS-B-BASE").has,
        hasEdit: (b) => xlsxFacts(b, EDIT_MARK).has,
        edit: { command: "cell.set", params: { cell: "A2", input: EDIT_MARK } },
        other: { file: "Cross-C.xlsx", bytes: xlsxOf("CROSS-C-BASE") },
      },
    },
  ];
  for (const s of sections) {
    try {
      out(`${s.label} section_start busy=${await busyFacts(ctx)} bar=${await ownBarFacts(ctx)}`);
      await s.before?.();
      out(`${s.label} section_panel_up busy=${await busyFacts(ctx)}`);
      await cross(ctx, s.c, notes);
    } catch (e) {
      failures.push(`${s.label}: ${(e as Error).message.slice(0, 300)}`);
      out(`cross ${s.label} ERROR ${(e as Error).message.slice(0, 400)}`);
    }
  }
  if (failures.length > 0) fail(`a file was written with another's content, or a refusal didn't hold: ${failures.join(" | ")}`);
  return `office ${osName()}: ${notes.join("; ")}; a Save while the editor showed another document (File > New, or a third file handed to the editor) was refused and wrote nothing`;
}


// ---- Row 9: a closed panel opens again and its editor starts ----

/** Row 9: each of the three panels is up, closed, and opened again: its frame must answer ready (a person who closes Slides and
 *  presses its button again gets an editor). Says, for each, how the button was reached (bar or menu) and how long the editor took. */
export async function officeReopenStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.failed !== undefined || run.folder === undefined) fail(`needs the first row (${run.failed ?? "not run"})`);
  const notes: string[] = [];
  for (const p of [DECKS, SHEETS, DOCS]) {
    await editorUp(ctx, p);
    await closePanel(ctx, p);
    if (await isOpen(ctx, p)) fail(`the ${p.title} panel didn't close (the panel bar: ${await ownBarFacts(ctx)})`);
    out(`reopen ${p.key} closed; the panel bar: ${await ownBarFacts(ctx)}`);
    const ms = await editorUp(ctx, p);
    const state = (await stateOf(ctx, p))?.value;
    if (state !== "ready") fail(`the ${p.title} panel opened again but says ${state ?? "nothing"}, not ready`);
    out(`reopen ${p.key} list=${await editorList(ctx, p)}`);
    notes.push(`${p.title} closed and opened again, ready in ${ms} ms`);
  }
  return `office ${osName()}: ${notes.join("; ")}`;
}

/** Row 2: before any file is opened (no OfficeOpen, no save, no editor started beyond Sheets' from the row before), each panel is
 *  opened, closed and opened again, twice round: the shell's bar and menu and the panel's frame, with none of this lane's open or
 *  save path in the way. A frame says what it holds (the editor's state) without the editor being fetched. Prints the code it ran. */
export async function officeReopenEarlyStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.failed !== undefined || run.folder === undefined) fail(`needs the first row (${run.failed ?? "not run"})`);
  const code = (process.env.GITHUB_SHA ?? "unknown").slice(0, 9);
  const notes: string[] = [];
  for (let round = 1; round <= 2; round++) {
    for (const p of [SHEETS, DECKS, DOCS]) {
      const first = await openPanel(ctx, p);
      await closePanel(ctx, p);
      if (await isOpen(ctx, p)) fail(`round ${round}: the ${p.title} panel didn't close (the panel bar: ${await ownBarFacts(ctx)})`);
      const again = await openPanel(ctx, p);
      out(`reopen_early code=${code} round=${round} ${p.key} first_state=${first} state_after_reopen=${again} bar=${await ownBarFacts(ctx)}`);
      notes.push(`${p.key}${round}:${again}`);
      await closePanel(ctx, p);
    }
  }
  return `office ${osName()}: each panel closed and opened again twice round before any file was opened (${notes.join(", ")}), code ${code}`;
}

// ---- Rows 8 and 9: a file whose content the editor can't keep is never written over; Save as writes a new file ----

/** What the panel and a bot's save say when the editor can't keep something (plugins/office/shared/save.ts). */
export const SAVE_REFUSED_LINE = "This document has content the editor can't keep: use Save as";
/** What a save refused after the editor's round trip couldn't be made starts with (the save is compared with the original instead). */
export const SAVE_REMOVES_START = "This save would remove content the original has";
/** Whether a text is one of the two refusals: the line, or (when the round trip fell back) the one that names what the save removes. */
const refusedText = (t: string): boolean => t.includes(SAVE_REFUSED_LINE) || t.includes(SAVE_REMOVES_START);

/** A package with parts added: each reached by a relationship of `type` from the part `from` (its relationships file is made when it has none). */
export function addParts(base: Uint8Array, parts: { path: string; data: string | Uint8Array; type: string; ct: string; from: string }[]): Uint8Array {
  const files: Record<string, string | Uint8Array> = {};
  const text = new TextDecoder();
  for (const e of listEntries(base)) if (!e.isDir) files[e.name] = entryData(base, e, (d) => Bun.hash.crc32(d), e.size);
  let types = text.decode(files["[Content_Types].xml"] as Uint8Array);
  const relsFile = (from: string) => `${from.slice(0, from.lastIndexOf("/") + 1)}_rels/${from.slice(from.lastIndexOf("/") + 1)}.rels`;
  for (const [i, p] of parts.entries()) {
    files[p.path] = p.data;
    types = types.replace("</Types>", `<Override PartName="/${p.path}" ContentType="${p.ct}"/></Types>`);
    const rels = relsFile(p.from);
    const dir = p.from.slice(0, p.from.lastIndexOf("/") + 1);
    const up = dir.split("/").filter(Boolean).length;
    const target = `${"../".repeat(up)}${p.path}`;
    const item = `<Relationship Id="rIdGuard${i + 1}" Type="${p.type}" Target="${target}"/>`;
    const have = files[rels];
    files[rels] = have === undefined ? `${XML}<Relationships xmlns="${NS}/package/2006/relationships">${item}</Relationships>` : text.decode(have as Uint8Array).replace("</Relationships>", `${item}</Relationships>`);
  }
  files["[Content_Types].xml"] = types;
  return storedZip(files);
}

/** A one-sheet .xlsx written as Strict Open XML (the `purl.oclc.org/ooxml` namespaces and relationship types). */
export function strictXlsx(): Uint8Array {
  const S = "http://purl.oclc.org/ooxml";
  return storedZip({
    "[Content_Types].xml": CT(`<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`),
    "_rels/.rels": `${XML}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${S}/officeDocument/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${XML}<workbook xmlns="${S}/spreadsheetml/main" xmlns:r="${S}/officeDocument/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `${XML}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${S}/officeDocument/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `${XML}<worksheet xmlns="${S}/spreadsheetml/main"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>`,
  });
}

/** A .docx with a picture and a 3D model (WordCraft's docs: "Dropped on read, not preserved on save"). */
export function docxWithModel(png: Uint8Array, model: Uint8Array): Uint8Array {
  return addParts(docxWithPictures([{ name: "p1.png", bytes: png }]), [{ path: "word/media/model1.glb", data: model, type: "http://schemas.microsoft.com/office/2017/06/relationships/model3d", ct: "model/gltf.binary", from: "word/document.xml" }]);
}

/** An .xlsx with a slicer part (GridCraft's docs: "Not preserved: slicers and slicer caches"). */
export function xlsxWithSlicer(): Uint8Array {
  return addParts(minimalXlsx(), [{ path: "xl/slicers/slicer1.xml", data: `${XML}<slicers xmlns="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"/>`, type: "http://schemas.microsoft.com/office/2007/relationships/slicer", ct: "application/vnd.ms-excel.slicer+xml", from: "xl/worksheets/sheet1.xml" }]);
}

/** A .pptx whose slide holds an equation (OMML in an `a14:m`; DeckCraft's docs: "equations (OMML) not kept"). */
export function pptxWithEquation(png: Uint8Array): Uint8Array {
  const shape = (inner: string) => `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Equation"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="4000000"/><a:ext cx="2743200" cy="500000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p>${inner}</a:p></p:txBody></p:sp>`;
  const math = `<a14:m xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"><m:oMathPara xmlns:m="${NS}/officeDocument/2006/math"><m:oMath><m:r><m:t>x+1</m:t></m:r></m:oMath></m:oMathPara></a14:m>`;
  return pptxWithPicture(png, `<mc:AlternateContent xmlns:mc="${NS}/markup-compatibility/2006"><mc:Choice Requires="a14">${shape(math)}</mc:Choice><mc:Fallback>${shape(`<a:r><a:t>x+1</a:t></a:r>`)}</mc:Fallback></mc:AlternateContent>`);
}

const same = (a: Uint8Array, b: Uint8Array): boolean => Buffer.from(a).equals(Buffer.from(b));

/** A tool call whose error is an answer here, not a failure of the row. */
async function toolAnswer(ctx: ExampleCtx, name: string, input: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const session = run.session ?? fail("no coding session");
  const r = await callTurn(ctx, session, name, input);
  out(`${name} session=${session} called=${r.called} isError=${r.result.isError} text=${r.result.text.slice(0, 400)}`);
  return r.result;
}

/** The panel's own Save, as a person presses it: a button of its header, or (the Quiet style) a row of its name's menu. */
async function pressSave(ctx: ExampleCtx, p: PanelSel): Promise<void> {
  const inMenu = (await inLayer<boolean>(ctx, `!!document.querySelector('${p.root} [data-quiet-file]')`))?.value === true;
  if (inMenu) await pressInLayer(ctx, "the file's menu", `${p.root} [data-quiet-file]`);
  await pressInLayer(ctx, "the panel's Save", `${p.root} [data-office-save]`);
}

const noteOf = async (ctx: ExampleCtx, p: PanelSel) => (await inLayer<string>(ctx, `(document.querySelector('${p.root} [data-office-note]') || {}).textContent || ''`))?.value ?? "";

/** Row 8: each file is opened by the bot, saved by the bot (OfficeSave) and by the panel's own Save. A file whose content the open scan says the
 *  editor can't keep (a Strict .xlsx, an equation in a .pptx) must be refused with the file byte-identical; a file the editor's own record
 *  decides (a 3D model in a .docx, a slicer in an .xlsx) is either refused the same way (the editor's round trip of the untouched document lacks the part, which OfficeOpen says), or, if the editor kept the part, saved with the
 *  part still in the package. Every variant prints what it found; the row fails at the end if any was written over with content lost. */
export async function officeGuardStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.failed !== undefined || run.folder === undefined) fail(`needs the first row (${run.failed ?? "not run"})`);
  const bad: string[] = [];
  const good: string[] = [];
  const nameShown = (p: PanelSel, name: string) => until(`${name} in the ${p.title} panel`, 60_000, async () => ((await inLayer<boolean>(ctx, `(document.querySelector('${p.root} .office__name') || {}).textContent === ${JSON.stringify(name)}`))?.value === true ? true : undefined));
  const png = noisePng(64, 64, 2);
  const model = new Uint8Array(4096);
  crypto.getRandomValues(model);
  const probe = async (label: string, p: PanelSel, app: string, file: string, bytes: Uint8Array, must: "refused" | "refused-or-kept", partOf: (zip: Uint8Array) => boolean) => {
    try {
      const path = join(run.folder!, file);
      writeFileSync(path, bytes);
      const before = new Uint8Array(readFileSync(path));
      const opened = await tool(ctx, "OfficeOpen", { path: await treePath(ctx, file), app, discard: true });
      if (!opened.text.startsWith("Opened")) fail(`OfficeOpen: ${opened.text.slice(0, 200)}`);
      await nameShown(p, file);
      out(`guard ${label} round_trip=${(await tool(ctx, "OfficeStatus", {})).text.match(/"roundTripFailed":\s*"[^"]*"/)?.[0] ?? "made"}`);
      // OfficeOpen waits for the editor's round trip of the untouched document and says what the editor failed to take in.
      const said = opened.text.includes(SAVE_REFUSED_LINE);
      out(`guard ${label} fixture bytes=${before.length} sha=${sha(before)} parts=${listEntries(before).map((e) => e.name).join("|")} open_says_the_line=${said} opened_says=${opened.text.slice(0, 400)}`);
      if (must === "refused" && !said) fail(`OfficeOpen didn't say the line: ${opened.text.slice(0, 200)}`);
      // The bot's save.
      const saved = await toolAnswer(ctx, "OfficeSave", { app });
      const afterBot = new Uint8Array(readFileSync(path));
      out(`guard ${label} bot_save isError=${saved.isError} text=${saved.text.slice(0, 300)} disk_sha=${sha(afterBot)} bytes=${afterBot.length} identical=${same(before, afterBot)}`);
      if (saved.isError) {
        if (!refusedText(saved.text)) fail(`the bot's save failed, but not with the line: ${saved.text.slice(0, 200)}`);
        if (must === "refused" && !saved.text.includes(SAVE_REFUSED_LINE)) fail(`the bot's save was refused, but not with the exact line: ${saved.text.slice(0, 200)}`);
        if (!same(before, afterBot)) fail(`the save was refused but the file on disk changed (${sha(before)} → ${sha(afterBot)})`);
      } else {
        if (must === "refused") fail(`the bot's save wasn't refused: ${saved.text.slice(0, 200)}`);
        if (!partOf(afterBot)) fail(`the editor saved the file and the part is gone from it (${listEntries(afterBot).map((e) => e.name).join("|")})`);
        out(`guard ${label} editor_kept_the_part=true`);
        return void good.push(`${label}: saved with the part kept (${afterBot.length} bytes)`);
      }
      // The panel's own Save: the line, the Save as… offer and what is missing, the file still identical.
      await pressSave(ctx, p);
      const note = await until("the Save's note", 60_000, async () => {
        const n = await noteOf(ctx, p);
        return /^(Saved|Not saved|This document has content|This save would remove)/.test(n) ? n : undefined;
      });
      const offer = (await inLayer<boolean>(ctx, `!!document.querySelector('${p.root} [data-office-saveas-offer]')`))?.value === true;
      const missing = (await inLayer<string>(ctx, `(document.querySelector('${p.root} [data-office-missing]') || {}).textContent || ''`))?.value ?? "";
      const afterPanel = new Uint8Array(readFileSync(path));
      out(`guard ${label} panel_save note=${JSON.stringify(note)} saveas_offer=${offer} missing=${JSON.stringify(missing)} disk_sha=${sha(afterPanel)} identical=${same(before, afterPanel)}`);
      const wording = note === SAVE_REFUSED_LINE ? "the line" : note.startsWith(SAVE_REMOVES_START) ? "the save-would-remove line (the editor's round trip fell back)" : undefined;
      out(`guard ${label} wording=${wording ?? "neither"}`);
      if (wording === undefined) fail(`the panel's note is ${JSON.stringify(note)}, not the line`);
      if (must === "refused" && note !== SAVE_REFUSED_LINE) fail(`the panel's note is ${JSON.stringify(note)}, not the exact line`);
      if (!offer) fail("the panel offers no Save as…");
      if (!same(before, afterPanel)) fail(`the panel's Save was refused but the file on disk changed (${sha(before)} → ${sha(afterPanel)})`);
      good.push(`${label}: refused, the line shown with Save as…, ${missing || "no kinds"}, disk identical (${sha(before)})`);
    } catch (e) {
      bad.push(`${label}: ${(e as Error).message.slice(0, 240)}`);
      out(`guard ${label} ERROR ${(e as Error).message.slice(0, 300)}`);
    }
  };
  // Documents: a picture and a 3D model.
  if ((await inLayer<boolean>(ctx, `!!document.querySelector('${DOCS.root}')`))?.value !== true) await editorUp(ctx, DOCS);
  await probe("docx_3d_model", DOCS, "documents", "Guard-model.docx", docxWithModel(png, model), "refused-or-kept", (z) => listEntries(z).some((e) => !e.isDir && e.size === model.length && sha(entryData(z, e, (d) => Bun.hash.crc32(d), e.size)) === sha(model)));
  // Documents: a picture the person (or a bot, through the editor) deletes is the person's own deletion: with the editor's round trip
  // passed, the save is written in place, the picture gone from the file, and nothing is refused.
  try {
    if ((await inLayer<boolean>(ctx, `!!document.querySelector('${DOCS.root}')`))?.value !== true) {
      await closePanel(ctx, SHEETS);
      await editorUp(ctx, DOCS);
    }
    const file = "Guard-delete.docx";
    const path = join(run.folder!, file);
    writeFileSync(path, docxWithPictures([{ name: "p1.png", bytes: png }]));
    const before = new Uint8Array(readFileSync(path));
    const mediaOf = (b: Uint8Array) => listEntries(b).filter((e) => !e.isDir && /^word\/media\//.test(e.name)).map((e) => e.name);
    const opened = await tool(ctx, "OfficeOpen", { path: await treePath(ctx, file), app: "documents", discard: true });
    if (!opened.text.startsWith("Opened")) fail(`OfficeOpen: ${opened.text.slice(0, 200)}`);
    await nameShown(DOCS, file);
    const trip = await until(`the round trip of ${file} to settle`, 100_000, async () => {
      const t = await roundTripOf(ctx, file);
      return t.state === "checking" ? undefined : t;
    }).catch(() => ({ state: "checking", why: undefined as string | undefined }));
    out(`guard docx_delete_picture round_trip=${trip.state}${trip.why !== undefined ? ` why=${JSON.stringify(trip.why)}` : ""} media_before=${mediaOf(before).join("|")}`);
    if (trip.state !== "made") fail(`the editor's round trip was ${trip.state === "checking" ? "still going after 100 s" : "not made"}${trip.why !== undefined ? ` (${trip.why})` : ""}`);
    // The editor's own commands: the row asks which ones select everything and delete it, and prints what it was told.
    const found = async (search: string) => (await tool(ctx, "OfficeCommands", { app: "documents", search })).text;
    const names = (text: string) => [...new Set(text.match(/\b[a-z][A-Za-z]*\.[A-Za-z]+\b/g) ?? [])];
    const selectors = names(await found("select all"));
    const deleters = names(await found("delete"));
    out(`guard docx_delete_picture select_candidates=${selectors.join("|")} delete_candidates=${deleters.join("|")}`);
    const selectAll = selectors.find((n) => /^(select|edit|selection)\.(selectAll|all)$/i.test(n)) ?? selectors.find((n) => /select.*all/i.test(n));
    const deleteIt = deleters.find((n) => /^(text|edit|selection)\.(delete|deleteSelection|deleteContent|remove|clear)$/i.test(n)) ?? deleters.find((n) => /^(text|edit|selection)\./i.test(n) && /delete|remove|clear/i.test(n));
    if (selectAll === undefined || deleteIt === undefined) fail(`no select-all or delete command found in the editor's own list (select: ${selectors.join(", ") || "none"}; delete: ${deleters.join(", ") || "none"})`);
    for (const command of [selectAll!, deleteIt!]) {
      const r = await toolAnswer(ctx, "OfficeExecute", { app: "documents", command, params: {} });
      if (r.isError) fail(`OfficeExecute ${command}: ${r.text.slice(0, 200)}`);
    }
    const saved = await toolAnswer(ctx, "OfficeSave", { app: "documents" });
    const after = new Uint8Array(readFileSync(path));
    out(`guard docx_delete_picture save isError=${saved.isError} text=${saved.text.slice(0, 300)} disk_sha=${sha(after)} bytes=${after.length} media_after=${mediaOf(after).join("|")} picture_absent=${mediaOf(after).length === 0}`);
    if (saved.isError) fail(`the person's own deletion was refused: ${saved.text.slice(0, 200)}`);
    if (same(before, after)) fail("the save said it wrote but the file is byte-identical");
    if (!listEntries(after).some((e) => !e.isDir && e.name === "word/document.xml")) fail(`the saved file holds no word/document.xml (${listEntries(after).map((e) => e.name).join("|")}): not a document with the picture removed`);
    if (mediaOf(after).length > 0) fail(`the saved file still holds ${mediaOf(after).join(", ")}: the deletion didn't reach it`);
    good.push(`docx_delete_picture: the deleted picture saved in place (${mediaOf(before).length} picture, then ${mediaOf(after).length}; ${after.length} bytes), nothing refused`);
  } catch (e) {
    bad.push(`docx_delete_picture: ${(e as Error).message.slice(0, 240)}`);
    out(`guard docx_delete_picture ERROR ${(e as Error).message.slice(0, 300)}`);
  }
  // Sheets: a Strict workbook (refused whatever the editor writes), and a slicer.
  await closePanel(ctx, DOCS);
  await editorUp(ctx, SHEETS);
  await probe("xlsx_strict", SHEETS, "sheets", GUARD_STRICT, strictXlsx(), "refused", () => false);
  await probe("xlsx_slicer", SHEETS, "sheets", "Guard-slicer.xlsx", xlsxWithSlicer(), "refused-or-kept", (z) => listEntries(z).some((e) => /slicer/i.test(e.name)));
  // Slides: an equation.
  await closePanel(ctx, SHEETS);
  await editorUp(ctx, DECKS);
  await probe("pptx_equation", DECKS, "slides", "Guard-equation.pptx", pptxWithEquation(png), "refused", () => false);
  out(`guard summary ok=[${good.map((f) => f.split(":")[0]).join(",")}] failed=[${bad.map((f) => f.split(":")[0]).join(",")}]`);
  if (bad.length > 0) fail(`a file was written over, or its refusal wasn't said: ${bad.join(" | ")}`);
  return `office ${osName()}: ${good.join("; ")}`;
}

/** The Strict workbook the guard row and the Save as row both use. */
export const GUARD_STRICT = "Guard-strict.xlsx";

/** Row 9: the Strict workbook is opened, the panel's Save refuses, and its Save as… offer writes a new file where the person picks; the bot's
 *  OfficeSave with a path writes another; the original stays byte-identical, and the new file is a package with its main part. */
export async function officeSaveAsStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.failed !== undefined || run.folder === undefined) fail(`needs the first row (${run.failed ?? "not run"})`);
  const path = join(run.folder!, GUARD_STRICT);
  if (!existsSync(path)) fail(`${GUARD_STRICT} isn't there: the guard row before this one writes it`);
  const before = new Uint8Array(readFileSync(path));
  await closePanel(ctx, DECKS);
  if ((await inLayer<boolean>(ctx, `!!document.querySelector('${SHEETS.root}')`))?.value !== true) await editorUp(ctx, SHEETS);
  const opened = await tool(ctx, "OfficeOpen", { path: await treePath(ctx, GUARD_STRICT), app: "sheets", discard: true });
  if (!opened.text.startsWith("Opened")) fail(`OfficeOpen: ${opened.text.slice(0, 200)}`);
  await until(`${GUARD_STRICT} in the Sheets panel`, 60_000, async () => ((await inLayer<boolean>(ctx, `(document.querySelector('${SHEETS.root} .office__name') || {}).textContent === ${JSON.stringify(GUARD_STRICT)}`))?.value === true ? true : undefined));
  out(`save_as original sha=${sha(before)} bytes=${before.length} opened_says=${opened.text.slice(0, 300)}`);
  await pressSave(ctx, SHEETS);
  const note = await until("the line", 60_000, async () => { const n = await noteOf(ctx, SHEETS); return /^(Saved|Not saved|This document has content)/.test(n) ? n : undefined; });
  out(`save_as panel_save note=${JSON.stringify(note)}`);
  if (note !== SAVE_REFUSED_LINE) fail(`the panel's Save said ${JSON.stringify(note)}, not the line`);
  // The Save as… offer: the person picks where (the test build's picker answers from the unit's answers file).
  const copy = join(run.folder!, "Guard-strict-copy.xlsx");
  const answers = join(ctx.root, UNIT_FILE_PICKS);
  writeFileSync(answers, `save=${copy}\n`);
  try {
    await pressInLayer(ctx, "the Save as… offer", `${SHEETS.root} [data-office-saveas-offer]`);
    await until("the new file on disk", 60_000, async () => (existsSync(copy) && readFileSync(copy).length > 4 ? true : undefined)).catch(() => undefined);
  } finally {
    writeFileSync(answers, "");
  }
  const after = new Uint8Array(readFileSync(path));
  const saveAsNote = await noteOf(ctx, SHEETS);
  out(`save_as panel_save_as note=${JSON.stringify(saveAsNote)} copy_exists=${existsSync(copy)} original_sha=${sha(after)} identical=${same(before, after)}`);
  if (!existsSync(copy)) fail(`the Save as… offer wrote nothing at ${copy} (the panel said: ${saveAsNote})`);
  const made = new Uint8Array(readFileSync(copy));
  const facts = xlsxFacts(made, "");
  out(`save_as copy sha=${sha(made)} bytes=${made.length} zip=${facts.zip} workbook=${facts.workbook} parts=${facts.parts}`);
  if (!facts.zip || !facts.workbook) fail(`the Save as… file isn't a workbook package (zip=${facts.zip}, workbook=${facts.workbook})`);
  if (!same(before, after)) fail(`the original changed after Save as… (${sha(before)} → ${sha(after)})`);
  // The bot's Save as: OfficeSave with a path of its own.
  const botCopy = join(run.folder!, "Guard-strict-bot.xlsx");
  const botSaved = await tool(ctx, "OfficeSave", { app: "sheets", path: await treePath(ctx, "Guard-strict-bot.xlsx") });
  if (!botSaved.text.startsWith("Saved")) fail(`OfficeSave with a path: ${botSaved.text.slice(0, 200)}`);
  const botMade = new Uint8Array(readFileSync(botCopy));
  const final = new Uint8Array(readFileSync(path));
  const botFacts = xlsxFacts(botMade, "");
  out(`save_as bot_copy sha=${sha(botMade)} bytes=${botMade.length} zip=${botFacts.zip} workbook=${botFacts.workbook} original_sha=${sha(final)} identical=${same(before, final)}`);
  if (!botFacts.zip || !botFacts.workbook) fail("the bot's Save as file isn't a workbook package");
  if (!same(before, final)) fail(`the original changed after the bot's Save as (${sha(before)} → ${sha(final)})`);
  return `office ${osName()}: ${GUARD_STRICT} (${before.length} bytes, ${sha(before)}) refused in place with the line; the panel's Save as… wrote ${copy.split(/[\\/]/).pop()} (${made.length} bytes, a workbook package) and the bot's OfficeSave with a path wrote ${botCopy.split(/[\\/]/).pop()} (${botMade.length} bytes); the original on disk is byte-identical (${sha(final)})`;
}


// ---- the tools without a panel: the apps' command-line programs (plugins/office/host/headless.ts) ----

/** Every process on this computer by name, to see that no editor application runs (the programs are `<app>-cli`). */
/** The person's save key in the three editors. */
export async function officeKeyStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.folder === undefined) fail(`needs the first row (${run.failed ?? "not run"})`);
  const folder = run.folder!;
  const marks = ["KEY-ONE", "KEY-TWO"];
  const editors: { p: PanelSel; app: string; ext: string; bytes: Uint8Array; edit(mark: string): { command: string; params: Record<string, unknown> }; has(bytes: Uint8Array, mark: string): boolean }[] = [
    { p: DOCS, app: "documents", ext: "docx", bytes: docxOf("KEY-BASE"), edit: (mark) => ({ command: "text.insert", params: { text: ` ${mark}` } }), has: (b, mark) => zipFacts(b, mark, "word/document.xml", DOC_PARTS).has },
    { p: SHEETS, app: "sheets", ext: "xlsx", bytes: xlsxOf("KEY-BASE"), edit: (mark) => ({ command: "cell.set", params: { cell: mark === "KEY-ONE" ? "A2" : "A3", input: mark } }), has: (b, mark) => xlsxFacts(b, mark).has },
    // The press before the save key may land under the thumbnails, where Slides adds a slide: the next shape is on that one.
    { p: DECKS, app: "slides", ext: "pptx", bytes: pptxWithPicture(noisePng(40, 40, 2)), edit: (mark) => ({ command: "shape.insert", params: { preset: "roundRect", rect: [100, mark === "KEY-ONE" ? 60 : 220, 240, 120], text: mark } }), has: (b, mark) => zipFacts(b, mark, "ppt/slides/slide1.xml", ["ppt/slides/slide1.xml", "ppt/slides/slide2.xml"]).has },
  ];
  const lines: string[] = [];
  for (const e of editors) {
    for (const other of [DOCS, SHEETS, DECKS]) if (other !== e.p) await closePanel(ctx, other, { dirty: true });
    const file = join(folder, `Key-${e.app}.${e.ext}`);
    writeFileSync(file, e.bytes);
    const dirty = async () => (await inLayer<boolean>(ctx, `!!document.querySelector('${e.p.root} [data-office-dirty]')`))?.value === true;
    lines.push(await savedByKey(ctx, {
      label: e.app, fresh: { start: async () => {
        await editorUp(ctx, e.p);
        await sleep(5000);
        // Documents makes its blank document behind its start page: a press in the middle would pick a template there, and the save be of that one.
        if (e.p === DOCS) await tool(ctx, "OfficeExecute", { app: e.app, command: "ui.backstage", params: { value: false } });
      },
        // Documents names a new document after its first words: saved under that very name, it is still written each time.
        to: join(folder, e.p === DOCS ? "KEY-ONE.docx" : `Key-${e.app}-new.${e.ext}`), one: "marks=KEY-ONE", both: "marks=KEY-ONE+KEY-TWO",
        // The press before the save key may land beside the text, where Documents selects the line, and the next text would replace it.
        ...(e.p === DOCS ? { between: async () => void (await tool(ctx, "OfficeExecute", { app: e.app, command: "caret.set", params: { pos: { story: "body", path: [0], off: " KEY-ONE".length } } })) } : {}) }, ...(e.p === SHEETS ? {} : { inside: `window.${e.p.app}.execute("file.save", {})` }), plugin: PLUGIN_ID, canvas: `${e.p.root} canvas`, file, as: join(folder, `Key-${e.app}-as.${e.ext}`), out, picks: join(ctx.root, UNIT_FILE_PICKS), dirty,
      open: async (name) => {
        await editorUp(ctx, e.p);
        const opened = await tool(ctx, "OfficeOpen", { path: await treePath(ctx, name), app: e.app, discard: true });
        if (!opened.text.startsWith("Opened")) fail(`OfficeOpen ${name}: ${opened.text.slice(0, 200)}`);
        await until(`${name} in the ${e.p.title} panel`, 60_000, async () => ((await inLayer<boolean>(ctx, `(document.querySelector('${e.p.root} .office__name') || {}).textContent === ${JSON.stringify(name)}`))?.value === true ? true : undefined));
      },
      edit: async (mark) => {
        await tool(ctx, "OfficeExecute", { app: e.app, ...e.edit(mark) });
        await until(`the unsaved dot after ${mark}`, 20_000, async () => ((await dirty()) ? true : undefined));
      },
      close: () => closePanel(ctx, e.p),
      note: () => noteOf(ctx, e.p),
      holds: async (path) => `marks=${marks.filter((mark) => e.has(new Uint8Array(readFileSync(path)), mark)).join("+") || "none"}`,
    }));
  }
  // A format Sheets opens and never writes: its first Save asks for a place, and from then on it is that workbook.
  const csv = join(folder, "Key-list.csv");
  writeFileSync(csv, "KEY-BASE,1\n");
  await closePanel(ctx, DECKS, { dirty: true });
  const csvDirty = async () => (await inLayer<boolean>(ctx, `!!document.querySelector('${SHEETS.root} [data-office-dirty]')`))?.value === true;
  lines.push(await savedByKey(ctx, {
    label: "a .csv in sheets", plugin: PLUGIN_ID, canvas: `${SHEETS.root} canvas`, file: csv, as: join(folder, "Key-list-as.xlsx"), third: join(folder, "Key-list-third.xlsx"), asksFirst: true, out, picks: join(ctx.root, UNIT_FILE_PICKS), dirty: csvDirty,
    open: async (name) => {
      await editorUp(ctx, SHEETS);
      const opened = await tool(ctx, "OfficeOpen", { path: await treePath(ctx, name), app: "sheets", discard: true });
      if (!opened.text.startsWith("Opened")) fail(`OfficeOpen ${name}: ${opened.text.slice(0, 200)}`);
      await until(`${name} in the Sheets panel`, 60_000, async () => ((await inLayer<boolean>(ctx, `(document.querySelector('${SHEETS.root} .office__name') || {}).textContent === ${JSON.stringify(name)}`))?.value === true ? true : undefined));
    },
    edit: async (mark) => {
      await tool(ctx, "OfficeExecute", { app: "sheets", command: "cell.set", params: { cell: `B${["KEY-ONE", "KEY-HOME", "KEY-TWO"].indexOf(mark) + 2}`, input: mark } });
      await until(`the unsaved dot after ${mark}`, 20_000, async () => ((await csvDirty()) ? true : undefined));
    },
    close: () => closePanel(ctx, SHEETS),
    note: () => noteOf(ctx, SHEETS),
    holds: async (path) => `marks=${path.endsWith(".csv") ? "none" : ["KEY-ONE", "KEY-HOME", "KEY-TWO"].filter((mark) => xlsxFacts(new Uint8Array(readFileSync(path)), mark).has).join("+") || "none"}`,
  }));
  return `office ${osName()}: ${lines.join("; ")}`;
}

/** The name's menu and the list on Undo, in Documents: real presses and typing, judged by the file on disk. */
export async function officeNameStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.folder === undefined) fail(`needs the first row (${run.failed ?? "not run"})`);
  const [was, now] = ["Name-one.docx", "Name-zwei für alle.docx"];
  const from = join(run.folder!, was), to = join(run.folder!, now);
  for (const other of [SHEETS, DECKS]) await closePanel(ctx, other, { dirty: true });
  writeFileSync(from, docxOf("NAME-BASE"));
  await editorUp(ctx, DOCS);
  const opened = await tool(ctx, "OfficeOpen", { path: await treePath(ctx, was), app: "documents", discard: true });
  if (!opened.text.startsWith("Opened")) fail(`OfficeOpen ${was}: ${opened.text.slice(0, 200)}`);
  const named = (name: string) => until(`${name} over the page`, 60_000, async () => ((await inLayer<boolean>(ctx, `(document.querySelector('${DOCS.root} .office__name') || {}).textContent === ${JSON.stringify(name)}`))?.value === true ? true : undefined), () => noteOf(ctx, DOCS));
  await named(was);
  await pressInLayer(ctx, "the document's name", `${DOCS.root} [data-quiet-file]`);
  await pressInLayer(ctx, "Rename…", `${DOCS.root} [data-quiet-rename]`);
  const field = await until("the name to write in", 10_000, () => inLayer<string>(ctx, `document.activeElement instanceof HTMLInputElement && document.activeElement.closest('${DOCS.root}') ? document.activeElement.value : ''`));
  // The name is selected without its ending: typing replaces it.
  await ctx.cdp.send("Input.insertText", { text: now.replace(".docx", "") }, field.session);
  for (const type of ["keyDown", "keyUp"]) await ctx.cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }, field.session);
  await named(now);
  if (existsSync(from) || !existsSync(to)) fail(`after Rename… the old file is ${existsSync(from) ? "still there" : "gone"} and the new one ${existsSync(to) ? "there" : "missing"}`);

  const holds = async (what: string) => {
    const saved = await tool(ctx, "OfficeSave", { app: "documents" });
    if (!saved.text.startsWith("Saved")) fail(`OfficeSave ${what}: ${saved.text.slice(0, 200)}`);
    const bytes = new Uint8Array(readFileSync(to));
    return ["NAME-BASE", "STEP-ONE", "STEP-TWO"].filter((mark) => zipFacts(bytes, mark, "word/document.xml", DOC_PARTS).has).join("+");
  };
  await tool(ctx, "OfficeExecute", { app: "documents", command: "text.insert", params: { text: "STEP-ONE " } });
  await tool(ctx, "OfficeExecute", { app: "documents", command: "format.bold", params: {} });
  await tool(ctx, "OfficeExecute", { app: "documents", command: "text.insert", params: { text: "STEP-TWO " } });
  const edited = await holds("after three steps");
  if (edited !== "NAME-BASE+STEP-ONE+STEP-TWO") fail(`after three steps the file holds ${edited || "nothing"}`);
  const undo = `${DOCS.root} button[aria-label="Undo"]`;
  const at = await until("the Undo button", 10_000, async () => {
    for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) {
      const c = await ctx.cdp.centerOf(d.session, undo).catch(() => undefined);
      if (c !== undefined) return { session: d.session, c };
    }
    return undefined;
  });
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await ctx.cdp.send("Input.dispatchMouseEvent", { type, x: at.c.x, y: at.c.y, button: "right", clickCount: 1, buttons: type === "mousePressed" ? 2 : 0 }, at.session);
  const steps = (await until("the list of steps", 10_000, () => inLayer<string[]>(ctx, `(() => { const s = [...document.querySelectorAll('${DOCS.root} [data-quiet-steps] [role=option]')].map((e) => e.textContent); return s.length ? s : ''; })()`))).value;
  if (steps.length < 3) fail(`Undo lists ${steps.length} steps: ${steps.join(", ")}`);
  await pressInLayer(ctx, "the third step", `${DOCS.root} [data-quiet-steps] [role=option]:nth-child(3)`);
  await sleep(1000);
  const left = await holds("after the undo");
  if (left !== "NAME-BASE") fail(`after three steps back the file holds ${left || "nothing"} (listed: ${steps.join(", ")})`);
  if (existsSync(from)) fail(`the save wrote ${was} again`);
  return `office ${osName()}: ${was} is ${now} on disk after Rename…, the old name gone; Undo listed ${steps.slice(0, 5).join(", ")}; the third took three back: the file held ${edited}, then ${left}`;
}

function processNames(): string[] {
  const r = process.platform === "win32" ? spawnSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" }) : spawnSync("ps", ["-A", "-o", "comm="], { encoding: "utf8" });
  const lines = (r.stdout ?? "").split("\n").map((l) => l.trim()).filter((l) => l !== "");
  return process.platform === "win32" ? lines.map((l) => l.split('","')[0]!.replace(/^"/, "")) : lines.map((l) => l.slice(l.lastIndexOf("/") + 1));
}

/** The editor applications (not their command-line programs) among the processes: none may run. */
function editorProcesses(): string[] {
  return processNames().filter((n) => /^(wordcraft|gridcraft|deckcraft)(\.exe)?$/i.test(n));
}

const cliName = (app: string): string => `${app}-cli-${thisPlatform()}`;

/** Whether the app's program was downloaded into the run's home: it comes with MOSS, so it never is. */
function programDownloaded(ctx: ExampleCtx, app: string): boolean {
  return existsSync(downloadNameFolder(ctx.home, PLUGIN_ID, cliName(app)));
}

async function headlessFile(ctx: ExampleCtx, name: string, bytes: Uint8Array): Promise<{ file: string; path: string }> {
  if (run.folder === undefined) fail("needs the first row (no folder of the coding session)");
  const file = join(run.folder!, name);
  writeFileSync(file, bytes);
  return { file, path: await treePath(ctx, name) };
}

async function noPanel(ctx: ExampleCtx, p: PanelSel): Promise<void> {
  await closePanel(ctx, p);
  if (await isOpen(ctx, p)) fail(`the ${p.title} panel wouldn't close`);
}

/** Row 13: no panel, the first use works at once: the program comes with MOSS. */
export async function officeHeadlessFirstStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.failed !== undefined || run.session === undefined) fail(`needs the first row (${run.failed ?? "not run"})`);
  await noPanel(ctx, DOCS);
  const { path } = await headlessFile(ctx, "Headless-first.docx", minimalDocx());
  const r = await callTurn(ctx, run.session!, "OfficeOpen", { path, app: "documents" });
  out(`first isError=${r.result.isError} cards=${JSON.stringify(r.cards).slice(0, 400)} text=${r.result.text.slice(0, 300)}`);
  if (r.cards.some((c) => /confirm card/.test(c))) fail(`the first use raised a confirm card (cards: ${r.cards.join("; ").slice(0, 300)})`);
  if (r.result.isError || !r.result.text.startsWith("Opened")) fail(`OfficeOpen: ${r.result.text.slice(0, 240)}`);
  if (programDownloaded(ctx, "wordcraft")) fail("WordCraft's command-line program was downloaded: it comes with MOSS");
  if (await isOpen(ctx, DOCS)) fail("the Documents panel opened: the program should do the work");
  return `office ${osName()}: with Documents closed, the bot's first OfficeOpen said "${r.result.text.slice(0, 100)}" with no confirm card; nothing was downloaded and the panel stayed closed`;
}

/** Row 14: the Sheets way: the program edits and saves the workbook. */
export async function officeHeadlessSheetsStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.failed !== undefined || run.session === undefined) fail(`needs the first row (${run.failed ?? "not run"})`);
  await noPanel(ctx, SHEETS);
  const { file, path } = await headlessFile(ctx, "Headless-budget.xlsx", minimalXlsx());
  const before = new Uint8Array(readFileSync(file));
  const asked = await callTurn(ctx, run.session!, "OfficeOpen", { path, app: "sheets" });
  out(`open isError=${asked.result.isError} cards=${JSON.stringify(asked.cards).slice(0, 300)} text=${asked.result.text.slice(0, 240)}`);
  if (asked.result.isError || !asked.result.text.startsWith("Opened")) fail(`OfficeOpen: ${asked.result.text.slice(0, 240)}`);
  if (asked.cards.some((c) => /confirm card/.test(c))) fail(`the first use raised a confirm card (cards: ${asked.cards.join("; ").slice(0, 300)})`);
  if (programDownloaded(ctx, "gridcraft")) fail("GridCraft's command-line program was downloaded: it comes with MOSS");
  if (await isOpen(ctx, SHEETS)) fail("the Sheets panel opened: the program should do the work");
  const exec = await tool(ctx, "OfficeExecute", { app: "sheets", command: "cell.set", params: { cell: "A2", input: MARK } });
  out(`execute said ${exec.text.slice(0, 200)}`);
  // Nothing is written until the save.
  if (sha(new Uint8Array(readFileSync(file))) !== sha(before)) fail("the file on disk changed before OfficeSave");
  const saved = await tool(ctx, "OfficeSave", { app: "sheets" });
  if (!saved.text.startsWith("Saved")) fail(`OfficeSave: ${saved.text.slice(0, 200)}`);
  const { line } = onDisk(file, before, MARK, "xl/workbook.xml", CELL_PARTS);
  const apps = editorProcesses();
  out(`editor_processes=${apps.join(",") || "none"}`);
  if (apps.length > 0) fail(`an editor application is running: ${apps.join(", ")}`);
  if (await isOpen(ctx, SHEETS)) fail("the Sheets panel opened during the work");
  return `office ${osName()}: with Sheets closed, the bot's OfficeOpen used GridCraft's command-line program with no confirm card and no download; OfficeExecute set A2 to ${MARK} and OfficeSave said "${saved.text.slice(0, 80)}"; on disk ${line}; no editor application was running and the Sheets panel stayed closed`;
}

/** Row 15: the Word and Deck ways. */
export async function officeHeadlessDocsDeckStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.failed !== undefined || run.session === undefined) fail(`needs the first row (${run.failed ?? "not run"})`);
  await noPanel(ctx, DOCS);
  await noPanel(ctx, DECKS);
  const word = await headlessFile(ctx, "Headless-report.docx", minimalDocx());
  const wordBefore = new Uint8Array(readFileSync(word.file));
  const opened = await tool(ctx, "OfficeOpen", { path: word.path, app: "documents" });
  if (!opened.text.startsWith("Opened")) fail(`OfficeOpen of the .docx: ${opened.text.slice(0, 200)}`);
  await tool(ctx, "OfficeExecute", { app: "documents", command: "text.insert", params: { text: ` ${DOC_MARK}` } });
  const saved = await tool(ctx, "OfficeSave", { app: "documents" });
  if (!saved.text.startsWith("Saved")) fail(`OfficeSave of the .docx: ${saved.text.slice(0, 200)}`);
  const { line } = onDisk(word.file, wordBefore, DOC_MARK, "word/document.xml", DOC_PARTS);
  const pdfName = "Headless-report.pdf";
  const pdfPath = await treePath(ctx, pdfName);
  const exported = await tool(ctx, "OfficeSave", { app: "documents", path: pdfPath });
  if (!exported.text.startsWith("Saved")) fail(`OfficeSave to a .pdf: ${exported.text.slice(0, 200)}`);
  const pdf = new Uint8Array(readFileSync(join(run.folder!, pdfName)));
  const head = new TextDecoder().decode(pdf.subarray(0, 5));
  out(`pdf bytes=${pdf.length} starts=${JSON.stringify(head)}`);
  if (head !== "%PDF-") fail(`the exported file isn't a PDF (it starts ${JSON.stringify(head)})`);
  // The deck: a slide added.
  const deck = await headlessFile(ctx, "Headless-deck.pptx", pptxWithPicture(noisePng(8, 8, 2)));
  const deckBefore = new Uint8Array(readFileSync(deck.file));
  const slidesOf = (b: Uint8Array): number => new Set(new TextDecoder("latin1").decode(b).match(/ppt\/slides\/slide\d+\.xml/g) ?? []).size;
  const dOpened = await tool(ctx, "OfficeOpen", { path: deck.path, app: "slides" });
  if (!dOpened.text.startsWith("Opened")) fail(`OfficeOpen of the .pptx: ${dOpened.text.slice(0, 200)}`);
  // The fixture deck has no slide layouts of its own, so a layout by name may not exist: the ways to add a slide are tried in turn.
  const adds: [string, Record<string, unknown>][] = [["slide.new", {}], ["slide.new", { title: "Headless slide" }], ["slide.duplicate", {}]];
  let added: string | undefined;
  for (const [command, params] of adds) {
    const r = await callTurn(ctx, run.session!, "OfficeExecute", { app: "slides", command, params });
    out(`slide_try ${command} ${JSON.stringify(params)} isError=${r.result.isError} text=${r.result.text.slice(0, 200)}`);
    if (!r.result.isError) { added = command; break; }
  }
  if (added === undefined) fail("no command added a slide to the deck");
  const dSaved = await tool(ctx, "OfficeSave", { app: "slides" });
  if (!dSaved.text.startsWith("Saved")) fail(`OfficeSave of the .pptx: ${dSaved.text.slice(0, 200)}`);
  const deckAfter = new Uint8Array(readFileSync(deck.file));
  out(`deck slides before=${slidesOf(deckBefore)} after=${slidesOf(deckAfter)} bytes=${deckAfter.length}`);
  if (sha(deckAfter) === sha(deckBefore)) fail("the .pptx on disk didn't change");
  if (slidesOf(deckAfter) <= slidesOf(deckBefore)) fail(`the .pptx has ${slidesOf(deckAfter)} slide parts after the added slide, from ${slidesOf(deckBefore)}`);
  const apps = editorProcesses();
  out(`editor_processes=${apps.join(",") || "none"}`);
  if (apps.length > 0) fail(`an editor application is running: ${apps.join(", ")}`);
  return `office ${osName()}: with Documents and Slides closed, WordCraft's and DeckCraft's command-line programs did the work: the .docx holds ${DOC_MARK} (${line}) and exported to a ${pdf.length}-byte PDF, the .pptx went from ${slidesOf(deckBefore)} to ${slidesOf(deckAfter)} slide parts; no editor application was running`;
}

/** Whose copy, which file: two sessions at once with the real program, then the panel with unsaved work. */
export async function officeOwnCopyStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.failed !== undefined || run.session === undefined) fail(`needs the first row (${run.failed ?? "not run"})`);
  await noPanel(ctx, SHEETS);
  const [a, b] = [await headlessFile(ctx, "Own-a.xlsx", xlsxOf("OWN-A")), await headlessFile(ctx, "Own-b.xlsx", xlsxOf("OWN-B"))];
  const computer = a.path.split("/")[1]!;
  const one = run.session!;
  const two = (await ctx.rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: a.path.slice(0, a.path.lastIndexOf("/")) }, 60_000)).session;
  const marks = (file: string): string => ["OWN-A", "OWN-B", "EDIT-ONE", "EDIT-TWO", "EDIT-UNSAVED"].filter((m) => xlsxFacts(new Uint8Array(readFileSync(file)), m).has).join("+");
  const call = async (session: string, name: string, input: Record<string, unknown>, starts: string, refused = false): Promise<string> => {
    const r = (await callTurn(ctx, session, name, { app: "sheets", ...input })).result;
    out(`own_copy ${session === one ? "one" : "two"} ${name} ${JSON.stringify(input).slice(0, 160)} isError=${r.isError} text=${r.text.slice(0, 300)}`);
    if (r.isError !== refused || !r.text.includes(starts)) fail(`${session === one ? "the first" : "the second"} session's ${name} answered ${r.text.slice(0, 240)}; expected ${refused ? "a refusal" : "an answer"} with "${starts}"`);
    return r.text;
  };
  await call(one, "OfficeOpen", { path: a.path }, "Opened Own-a.xlsx");
  await call(two, "OfficeOpen", { path: b.path }, "Opened Own-b.xlsx");
  await call(one, "OfficeExecute", { command: "cell.set", params: { cell: "B5", input: "EDIT-ONE" } }, "In Own-a.xlsx (without the panel):");
  await call(two, "OfficeExecute", { command: "cell.set", params: { cell: "B5", input: "EDIT-TWO" } }, "In Own-b.xlsx (without the panel):");
  await call(one, "OfficeInspect", { what: "cells", params: { range: "B5:B5" } }, "EDIT-ONE");
  await call(one, "OfficeSave", { path: a.path }, "Saved Own-a.xlsx");
  await call(two, "OfficeSave", {}, "Saved Own-b.xlsx");
  const after = `${marks(a.file)} ${marks(b.file)}`;
  out(`own_copy on_disk ${after}`);
  if (after !== "OWN-A+EDIT-ONE OWN-B+EDIT-TWO") fail(`after both saved, the files hold ${after}`);
  await call(one, "OfficeSave", { path: b.path }, "Own-b.xlsx is already there and isn't the open document. Pass replace: true", true);
  // The first session's own panel, with the workbook open and an edit nobody saved.
  await editorUp(ctx, SHEETS);
  await call(one, "OfficeOpen", { path: a.path }, "Opened Own-a.xlsx");
  await call(one, "OfficeExecute", { command: "cell.set", params: { cell: "B6", input: "EDIT-UNSAVED" } }, "In Own-a.xlsx (the Sheets panel):");
  await call(one, "OfficeExecute", { command: "cell.set", params: { cell: "B6", input: "WRONG" }, path: b.path }, "that is Own-a.xlsx. Nothing was done.", true);
  await call(two, "OfficeExecute", { command: "cell.set", params: { cell: "B6", input: "EDIT-TWO" } }, "In Own-b.xlsx (without the panel):");
  await call(two, "OfficeSave", { path: a.path, replace: true }, `Own-a.xlsx is open in the Sheets panel of session ${one}`, true);
  // The second session has no panel: what it opens is a copy of its own, and lands in the first one's panel only when it is to be seen, never over unsaved work.
  const c = await headlessFile(ctx, "Own-c.xlsx", xlsxOf("OWN-C"));
  await call(two, "OfficeOpen", { path: c.path }, "Opened Own-c.xlsx with GridCraft's command-line program");
  await call(two, "OfficeOpen", { path: c.path, show: true }, "Own-a.xlsx has unsaved changes", true);
  await call(one, "OfficeRequest", { method: "cell.get", params: { cell: "B6" } }, "EDIT-UNSAVED");
  const then = `${marks(a.file)} ${marks(b.file)}`;
  if (then !== after) fail(`the refused calls changed a file: ${then}`);
  await call(one, "OfficeSave", {}, "Saved Own-a.xlsx");
  if (marks(a.file) !== "OWN-A+EDIT-ONE+EDIT-UNSAVED") fail(`the panel's own save left ${marks(a.file)}`);
  await call(two, "OfficeOpen", { path: c.path, show: true }, `Opened Own-c.xlsx in the Sheets panel of session ${one}`);
  const shown = (await inLayer<string>(ctx, `(document.querySelector('${SHEETS.root} .office__name') || {}).textContent || ''`))?.value;
  if (shown !== "Own-c.xlsx") fail(`with show: true the first session's panel shows ${shown}, not Own-c.xlsx`);
  await closePanel(ctx, SHEETS);
  return `office ${osName()}: two sessions with a workbook each, no panel, GridCraft's command-line program: on disk ${after}; a save over the other's file was refused; with ${"Own-a.xlsx"} unsaved in the panel, a call about Own-b.xlsx and a save over Own-a.xlsx were refused, the cell stayed in the editor and the files as they were, and the panel's own save wrote it; the second session's Own-c.xlsx opened as its own copy, was refused in the panel while that held unsaved work, and was shown there with show: true after`;
}

/** The library's own page: the editors only look, and a made page is the page. */
export async function officeLibraryStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.session === undefined) fail(`needs the first row (${run.failed ?? "not run"})`);
  // Back to the session however it went: the rows after this one begin there.
  const back = () => toCodingSession(ctx.cdp, run.session!, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));
  const shows = async () => await showsInLibrary(ctx, run.session!, PLUGIN_ID, [
    { name: "Made-budget.xlsx", bytes: xlsxOf("LIBRARY-SHEET"), view: "[data-office-view=gridcraft]" },
    { name: "Made-report.docx", bytes: docxOf("LIBRARY-DOC"), view: "[data-office-view=wordcraft]" },
    { name: "Made-deck.pptx", bytes: pptxWithPicture(noisePng(40, 40, 2)), view: "[data-office-view=deckcraft]" },
  ], true) + `; ${await makesInLibrary(ctx)}`;
  const said = await shows().catch(async (e: unknown) => { await back().catch(() => undefined); throw e; });
  out(`library ${said}`);
  await back();
  return `office ${osName()}: ${said}`;
}

/** A document of the person's own renamed in its editor on the library's page. */
export async function officeLibraryNameStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.session === undefined) fail(`needs the first row (${run.failed ?? "not run"})`);
  const back = () => toCodingSession(ctx.cdp, run.session!, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));
  const said = await renamesInLibrary(ctx, {
    plugin: PLUGIN_ID, app: "wordcraft", name: "Letter one", to: "Letter für alle", taken: "Letter taken", ext: "docx", bytes: docxOf("LIBRARY-NAME"),
    edit: 'window.wordcraft.execute("text.insert", { text: "NOT-SAVED " })', has: (b) => zipFacts(b, "NOT-SAVED", "word/document.xml", DOC_PARTS).has,
  }).catch(async (e: unknown) => { await back().catch(() => undefined); throw e; });
  out(`library ${said}`);
  await back();
  return `office ${osName()}: ${said}`;
}

/** Unsaved work has its copy: in a session's panel it comes back by itself, in the library the file asks. */
export async function officeKeptStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.folder === undefined || run.session === undefined) fail(`needs the first row (${run.failed ?? "not run"})`);
  const KEPT = "OFFICE-KEPT-47", file = join(run.folder!, "Kept.xlsx"), bytes = xlsxOf("KEPT-SHEET"), panel = { plugin: PLUGIN_ID, root: SHEETS.root, title: SHEETS.title };
  writeFileSync(file, bytes);
  await editorUp(ctx, SHEETS);
  await tool(ctx, "OfficeOpen", { path: await treePath(ctx, "Kept.xlsx"), app: "sheets", discard: true });
  await tool(ctx, "OfficeExecute", { app: "sheets", command: "cell.set", params: { cell: "B3", input: KEPT } });
  const ms = await copied(ctx, panel);
  await stopPage(ctx, panel);
  const said = await cameBack(ctx, panel, `${SHEETS.root} [data-office-note]`, "sheets");
  const cell = await tool(ctx, "OfficeRequest", { app: "sheets", method: "cell.get", params: { cell: "B3" } });
  if (!cell.text.includes(KEPT)) fail(`after "${said}" the cell is ${cell.text.slice(0, 200)}`);
  if (sha(new Uint8Array(readFileSync(file))) !== sha(bytes)) fail("the workbook on disk changed though nothing was saved");
  await tool(ctx, "OfficeSave", { app: "sheets" });
  onDisk(file, bytes, KEPT, "xl/workbook.xml", CELL_PARTS);
  await closePanel(ctx, SHEETS);
  out(`kept sheets copied_after_ms=${ms} said=${said}`);

  // The whiteboard comes with MOSS, and its page is of another plugin.
  const board = { plugin: "whiteboard", root: "[data-whiteboard]", title: "Whiteboard" };
  await openOwnPanel(ctx.cdp, "Whiteboard", 45_000);
  await until("the whiteboard panel", 60_000, async () => { for (const d of await layerDocs(ctx.cdp, "whiteboard")) if ((await ctx.cdp.evaluate(d.session, "!!document.querySelector('[data-whiteboard]')").catch(() => false)) === true) return true; return undefined; }, () => dumpFrames(ctx.cdp));
  await tool(ctx, "WhiteboardEdit", { diagram: ["KEPT-START -> KEPT-END"] });
  const drawn = await copied(ctx, board);
  await stopPage(ctx, board);
  await until("the drawing back on the whiteboard", 120_000, async () => { for (const d of await layerDocs(ctx.cdp, "whiteboard")) if ((await ctx.cdp.evaluate(d.session, "(document.querySelector('[data-whiteboard]') || {}).textContent?.includes('KEPT-END') === true").catch(() => false)) === true) return true; return undefined; }, () => dumpFrames(ctx.cdp));
  await closeOwnPanel(ctx.cdp, "Whiteboard", 30_000, "whiteboard#whiteboard");
  await pressInTree(ctx, "Close anyway", `${CONFIRM} button`, "=Close anyway", 15_000);
  out(`kept whiteboard copied_after_ms=${drawn}`);

  const back = () => toCodingSession(ctx.cdp, run.session!, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));
  const library = await offeredInLibrary(ctx, {
    app: "wordcraft", file: "Letter kept.docx", bytes: docxOf("LIBRARY-KEPT"),
    edit: (mark) => `window.wordcraft.execute("text.insert", { text: ${JSON.stringify(mark)} })`, has: (b, mark) => zipFacts(b, mark, "word/document.xml", DOC_PARTS).has,
  }).catch(async (e: unknown) => { await back().catch(() => undefined); throw e; });
  out(`kept ${library}`);
  await back();
  return `office ${osName()}: Kept.xlsx, its page stopped with B3 unsaved (copied after ${ms} ms): "${said}", the cell was there, the file as it was, and Save wrote it; the whiteboard's drawing came back after its page stopped; ${library}`;
}

/** The last row: unsaved work and closing. A cell is set in the open Sheets panel and not saved; the panel says so (the mark the window's
 *  hold follows); closing the panel asks first, and what came of the cell is printed: after "Close anyway" the cell is gone, from the file
 *  and from the panel reopened. (A bundled plugin's folder is read once at start and an update of it is an update of MOSS itself, so the
 *  row cannot change its tree hash here; a live update of an installed plugin is the window runtime's unit row.) */
export async function officeUpdateStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.workbook === undefined || run.session === undefined) fail("needs the rows before");
  const UNSAVED = "OFFICE-UNSAVED-46";
  await closePanel(ctx, SHEETS);
  await openFromPreview(ctx);
  await tool(ctx, "OfficeExecute", { app: "sheets", command: "cell.set", params: { cell: "A5", input: UNSAVED } });
  const dirty = () => inLayer<boolean>(ctx, `!!document.querySelector('${SHEETS.root} [data-office-dirty]')`);
  await until("the panel's unsaved mark", 30_000, async () => ((await dirty())?.value === true ? true : undefined));
  out("unsaved mark_shown=true");
  // Quit with the edit unsaved: the app asks (answered Keep open by the seam), and nothing goes: the app is still there, the panel still open and unsaved, the cell in the editor.
  const quitFile = join(ctx.root, UNIT_QUIT_FILE);
  writeFileSync(quitFile, "cancel");
  await until("the quit question, answered Keep open", 30_000, async () => (/unsaved work in \d+ panel\(s\), kept open/.test(ctx.appLog()) ? true : undefined));
  const stillThere = (await dirty())?.value === true && (await isOpen(ctx, SHEETS));
  const cellKept = (await tool(ctx, "OfficeRequest", { app: "sheets", method: "cell.get", params: { cell: "A5" } })).text.includes(UNSAVED);
  out(`quit asked_and_kept_open=true panel_open_and_unsaved=${stillThere} cell_kept=${cellKept}`);
  if (!stillThere || !cellKept) fail("after Keep open on the Quit question the panel or its unsaved edit was gone");
  let asked = false;
  const origOut = console.error;
  console.error = (...a: unknown[]) => { if (String(a[0]).includes("close_asked_to_confirm")) asked = true; origOut(...a); };
  try { await closePanel(ctx, SHEETS, { dirty: true }); } finally { console.error = origOut; }
  out(`close asked_to_confirm=${asked}`);
  if (!asked) fail("closing the Sheets panel with an unsaved edit did not ask first");
  out(`close unsaved_cell_on_disk=${new TextDecoder("latin1").decode(readFileSync(run.workbook!)).includes(UNSAVED)}`);
  await openFromPreview(ctx);
  const back = await tool(ctx, "OfficeRequest", { app: "sheets", method: "cell.get", params: { cell: "A5" } });
  out(`reopen unsaved_cell_back=${back.text.includes(UNSAVED)}`);
  if (back.text.includes(UNSAVED)) fail("after Close anyway the edit came back");
  return `office ${osName()}: an unsaved A5 in Sheets showed the unsaved mark; Quit asked first and Keep open kept the edit; closing the panel asked first (answered Close anyway); the cell is ${back.text.includes(UNSAVED) ? "back after reopening" : "gone after reopening"}`;
}
