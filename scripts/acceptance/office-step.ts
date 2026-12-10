// The Office plugin (plugins/office) in the real headless app: its Sheets panel on a coding session's tab, the editor
// fetched by the engine from its pinned GitHub release on the person's press, a .xlsx opened from the Files panel's
// preview, edited and saved with the panel's own Save (the file on disk changed and is still an .xlsx), an export that
// leaves the open file alone, and a bot's tool call that reaches the open editor. The plugin is one of the repo's
// top-level plugins, so a source run has it bundled and running with no card; nothing is installed here.
//
// The download is the engine's, over the network, so these rows run on GitHub's runners only (as the office probe's):
// off a runner each row says so and skips. Every fact is printed as an evidence line, `office <os> <fact>=<value>`.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { entryData, listEntries } from "../../packages/core/src/browser/headless/unzip";
import { callTurn, fail, layerDocs, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";
import { dumpFrames, ensureCodingSession, FILES_FOLDER, toCodingSession } from "./ui-steps";

export const OFFICE_FETCH_STEP = "office: the Sheets panel's \"Get the editor\" pressed, the engine fetches the pinned editor from GitHub, the editor starts in the panel and its screenshot is not one colour";
export const OFFICE_SAVE_STEP = "office: a .xlsx opened from the Files panel's preview (\"Open in Sheets\"), edited and saved with the panel's Save: the file on disk changed and is still a .xlsx (a zip with xl/workbook.xml)";
export const OFFICE_EXPORT_STEP = "office: an export (PDF) from the editor is held for Save as… and the open .xlsx on disk is unchanged";
export const OFFICE_TOOL_STEP = "office: a bot's tool calls reach the open editor (OfficeStatus names the open file, OfficeInspect answers the document)";
export const OFFICE_STEPS = [OFFICE_FETCH_STEP, OFFICE_SAVE_STEP, OFFICE_EXPORT_STEP, OFFICE_TOOL_STEP] as const;

export const PLUGIN_ID = "office";
export const SKIPPED_OFF_GITHUB = "office: runs on GitHub's runners only (the engine downloads the editor)";
export const WORKBOOK = "Budget.xlsx";
const MARK = "OFFICE-ROW-42";

export function onRunner(env: Record<string, string | undefined> = process.env): boolean {
  return env.GITHUB_ACTIONS === "true";
}

export function osName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux";
}

/** A zip of stored entries (no compression): enough for a minimal .xlsx the editor opens. */
export function storedZip(files: Record<string, string>): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = enc.encode(text);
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

/** A one-sheet workbook with a number in A1. */
export function minimalXlsx(): Uint8Array {
  const ns = "http://schemas.openxmlformats.org";
  return storedZip({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${ns}/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>`,
  });
}

/** What an .xlsx on disk holds: whether it is a zip with xl/workbook.xml, and whether any of its XML parts has `text`. */
export function xlsxFacts(bytes: Uint8Array, text: string): { zip: boolean; workbook: boolean; has: boolean; parts: number } {
  const zip = bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!zip) return { zip, workbook: false, has: false, parts: 0 };
  try {
    const entries = listEntries(bytes);
    let has = false;
    for (const e of entries) {
      if (e.isDir || !e.name.endsWith(".xml") || e.size > 32 * 1024 * 1024) continue;
      if (new TextDecoder().decode(entryData(bytes, e, (d) => Bun.hash.crc32(d), e.size)).includes(text)) has = true;
    }
    return { zip, workbook: entries.some((e) => e.name === "xl/workbook.xml"), has, parts: entries.length };
  } catch {
    return { zip, workbook: false, has: false, parts: 0 };
  }
}

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex").slice(0, 16);

/** The unit's state, kept between its rows (each row needs the one before). */
interface OfficeRun { workbook?: string; savedSha?: string; frame?: string; failed?: string }
const run: OfficeRun = {};

const out = (line: string): void => console.error(`office ${osName()} ${line.replace(/\s+/g, " ").slice(0, 600)}`);

async function inLayer<T>(ctx: ExampleCtx, expr: string): Promise<{ session: string; value: T } | undefined> {
  for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) {
    const v = await ctx.cdp.evaluate(d.session, expr).catch(() => undefined);
    if (v !== undefined && v !== null && v !== false && v !== "") return { session: d.session, value: v as T };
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
  }, () => dumpFrames(ctx.cdp));
  await ctx.cdp.click(at.session, at.c.x, at.c.y);
  await sleep(700);
}

const inTreeHas = async (ctx: ExampleCtx, sel: string): Promise<boolean> => {
  for (const d of await treeDocs(ctx.cdp)) if ((await ctx.cdp.evaluate(d.session, `!!document.querySelector(${JSON.stringify(sel)})`).catch(() => false)) === true) return true;
  return false;
};

const BUTTON = `[data-own-panel="${PLUGIN_ID}#sheets"]`;
const VIEW = `[data-view="${PLUGIN_ID}#sheets"]`;
const PANEL = "[data-office-panel=gridcraft]";
const stateOf = (ctx: ExampleCtx) => inLayer<string>(ctx, `(document.querySelector(${JSON.stringify(PANEL)}) || {}).getAttribute?.('data-office-state') || ''`);

/** The Sheets panel open on the coding session's tab, its frame drawn (the window may load again when the layer is first
 *  served, which closes the panel: it is opened again until it stands). */
async function openSheets(ctx: ExampleCtx): Promise<string> {
  let why = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const pressed = await inTreeHas(ctx, `${BUTTON}[aria-pressed="true"]`);
      if (!pressed || !(await inTreeHas(ctx, VIEW))) {
        if (pressed) await pressInTree(ctx, "the Sheets button (close, to open again)", BUTTON, undefined, 10_000);
        await pressInTree(ctx, "the Sheets panel's button", BUTTON, undefined, attempt === 0 ? 45_000 : 15_000);
      }
      const s = await until("the Sheets panel's frame", 20_000, async () => (await stateOf(ctx))?.value);
      return s;
    } catch (e) {
      why = String((e as Error).message ?? e).slice(0, 200);
    }
  }
  return fail(`the Sheets panel didn't open (${why})`);
}

async function codingTab(ctx: ExampleCtx): Promise<string> {
  const codeId = (await ensureCodingSession(ctx, { withFile: true })) ?? fail("this run could not start a coding session");
  const folder = join(dirname(ctx.home), FILES_FOLDER);
  mkdirSync(folder, { recursive: true });
  const workbook = join(folder, WORKBOOK);
  if (!existsSync(workbook)) writeFileSync(workbook, minimalXlsx());
  run.workbook = workbook;
  await toCodingSession(ctx.cdp, codeId, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));
  return codeId;
}

/** Whether the page can fetch the editor's glue and wasm from the download's base: each one's status, type and size. */
async function servedFacts(ctx: ExampleCtx): Promise<string> {
  const r = await inLayer<string>(ctx, `(async () => {
    const one = async (f) => { try { const res = await fetch("/_x/office/gridcraft/" + f); const n = res.headers.get("content-length"); const t = res.headers.get("content-type"); await res.body?.cancel(); return f + " " + res.status + " " + t + " " + n; } catch (e) { return f + " error " + String(e && e.message || e).slice(0, 100); } };
    return [await one(${JSON.stringify("gridcraft-web-1e8d4f6cb124dea7.js")}), await one(${JSON.stringify("gridcraft-web-1e8d4f6cb124dea7_bg.wasm")})].join(" | ");
  })()`);
  return r?.value ?? "no frame answered";
}

/** Row 1: "Get the editor" pressed, the engine's fetch, the editor ready, a screenshot that isn't one colour. */
export async function officeFetchStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  try {
    const state = (await ctx.rpc.request<{ plugin: { state: string } }>("plugin.get", { id: PLUGIN_ID }).catch(() => undefined))?.plugin.state;
    out(`plugin_state=${state}`);
    if (state !== "running") fail(`the bundled office plugin is ${state ?? "not installed"}, not running`);
    const code = await codingTab(ctx);
    out(`coding_session=${code}`);
    const first = await openSheets(ctx);
    out(`panel_state_at_open=${first}`);
    if (first === "download-absent" || first === "download-failed") {
      await pressInLayer(ctx, "Get the editor", `${PANEL} button.office__primary`);
      out("pressed=Get the editor");
    }
    const t0 = Date.now();
    let progress = "";
    const ready = await until("the Sheets editor ready", 6 * 60_000, async () => {
      const s = (await stateOf(ctx))?.value;
      const p = (await inLayer<string>(ctx, "(document.querySelector('[data-office-progress]') || {}).textContent || ''"))?.value;
      if (p !== undefined && p !== progress) { progress = p; out(`progress=${p}`); }
      if (s === "download-failed" || s === "failed") {
        const why = (await inLayer<string>(ctx, `[...document.querySelectorAll('${PANEL} [role=alert]')].map((e) => e.textContent).join(' | ')`))?.value;
        out(`panel_says=${s}: ${why ?? "no reason shown"}`);
        if (s === "failed") out(`served_from_base=${await servedFacts(ctx)}`);
        fail(`the Sheets panel says ${s}: ${why ?? "no reason shown"}`);
      }
      return s === "ready" ? s : undefined;
    }, async () => `state ${(await stateOf(ctx))?.value ?? "no frame"}; ${await dumpFrames(ctx.cdp)}`);
    out(`ready_after_ms=${Date.now() - t0} state=${ready}`);
    const dl = await ctx.rpc.request<unknown>("plugin.get", { id: PLUGIN_ID }).catch(() => undefined);
    out(`plugin_get_downloads=${JSON.stringify((dl as { plugin?: { downloads?: unknown } } | undefined)?.plugin?.downloads ?? "not listed")}`);
    const shot = await inLayer<string>(ctx, `(async () => {
      const r = await window.gridcraft.screenshot({});
      const bin = atob(r.data); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const bmp = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
      const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
      const seen = new Set();
      for (let y = 0; y < 24; y++) for (let x = 0; x < 24; x++) { const p = g.getImageData(Math.floor((x + 0.5) * bmp.width / 24), Math.floor((y + 0.5) * bmp.height / 24), 1, 1).data; seen.add(p.join(",")); }
      return JSON.stringify({ bytes: bytes.length, size: bmp.width + "x" + bmp.height, colours: seen.size });
    })()`);
    const facts = JSON.parse(shot?.value ?? "{}") as { bytes?: number; size?: string; colours?: number };
    out(`screenshot=${JSON.stringify(facts)}`);
    if (!((facts.colours ?? 0) > 1)) fail(`the editor's screenshot is one colour or missing (${JSON.stringify(facts)})`);
    return `office ${osName()}: the Sheets panel's "Get the editor" fetched the pinned editor through the engine and it started (ready in ${Date.now() - t0} ms); its screenshot is ${facts.size} with ${facts.colours} colours`;
  } catch (e) {
    run.failed = "fetch";
    throw e;
  }
}

/** Row 2: the preview's "Open in Sheets", an edit, the panel's Save; the file on disk changed and is still an .xlsx. */
export async function officeSaveStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.failed !== undefined || run.workbook === undefined) fail(`needs the row before (${run.failed ?? "not run"})`);
  const before = new Uint8Array(readFileSync(run.workbook!));
  out(`workbook_before sha=${sha(before)} bytes=${before.length}`);
  // The Files panel, the workbook in its tree, and the preview's button (a real press: it opens the panel).
  await until("the Files toggle", 30_000, async () => {
    if (await inTreeHas(ctx, "button.cl-panel-toggle[aria-label=Files][aria-pressed=true]")) return true;
    await pressInTree(ctx, "the Files toggle", "button.cl-panel-toggle[aria-label=Files][aria-pressed=false]", undefined, 5_000).catch(() => undefined);
    return undefined;
  });
  let opened = false;
  for (let attempt = 0; attempt < 4 && !opened; attempt++) {
    await pressInTree(ctx, `${WORKBOOK} in the Files tree`, "[role=treeitem]", WORKBOOK, 20_000).catch(() => undefined);
    try {
      await pressInLayer(ctx, "the preview's Open in Sheets", "[data-office-preview=gridcraft] button", "Open in Sheets", 20_000);
      opened = await until(`${WORKBOOK} in the Sheets panel`, 60_000, async () => ((await inLayer<boolean>(ctx, `(document.querySelector('${PANEL} .office__name') || {}).textContent === ${JSON.stringify(WORKBOOK)}`))?.value === true ? true : undefined)).then(() => true, () => false);
    } catch (e) {
      out(`open_attempt_${attempt}=${String((e as Error).message ?? e).slice(0, 160)}`);
    }
    if (!opened) await openSheets(ctx).catch(() => undefined);
  }
  if (!opened) fail(`${WORKBOOK} never opened in the Sheets panel from the preview`);
  out(`opened_from_preview=${WORKBOOK}`);
  // An edit, as the person would make it: through the editor's own API in its frame.
  const edit = await inLayer<string>(ctx, `(async () => { await window.gridcraft.execute("cell.set", { cell: "A2", input: ${JSON.stringify(MARK)} }); return JSON.stringify(await window.gridcraft.request("cell.get", { cell: "A2" })); })()`);
  out(`edit cell.get A2=${edit?.value ?? "no answer"}`);
  await until("the unsaved dot", 15_000, async () => ((await inLayer<boolean>(ctx, "!!document.querySelector('[data-office-dirty]')"))?.value === true ? true : undefined)).then(() => out("dirty_before_save=true"), () => out("dirty_before_save=false (no dirty event)"));
  await pressInLayer(ctx, "the panel's Save", `${PANEL} [data-office-save]`);
  const note = await until("the Save's note", 60_000, async () => {
    const n = (await inLayer<string>(ctx, "(document.querySelector('[data-office-note]') || {}).textContent || ''"))?.value;
    return n !== undefined && /^(Saved|Not saved)/.test(n) ? n : undefined;
  });
  out(`save_note=${note}`);
  if (!note.startsWith("Saved")) fail(`the panel's Save: ${note}`);
  const after = new Uint8Array(readFileSync(run.workbook!));
  const f = xlsxFacts(after, MARK);
  out(`workbook_after sha=${sha(after)} bytes=${after.length} zip=${f.zip} xl_workbook_xml=${f.workbook} parts=${f.parts} has_edit=${f.has}`);
  const dirty = (await inLayer<boolean>(ctx, "!!document.querySelector('[data-office-dirty]')"))?.value === true;
  out(`dirty_after_save=${dirty}`);
  if (sha(after) === sha(before)) fail("the file on disk didn't change");
  if (!f.zip || !f.workbook) fail(`the saved file isn't an .xlsx (zip=${f.zip}, xl/workbook.xml=${f.workbook})`);
  if (!f.has) fail(`the saved file doesn't hold the edit ${MARK}`);
  run.savedSha = sha(after);
  return `office ${osName()}: ${WORKBOOK} opened from the Files preview's "Open in Sheets", A2 set to ${MARK}, the panel's Save said "${note}"; on disk it changed (${sha(before)} → ${sha(after)}, ${after.length} bytes), a zip with xl/workbook.xml holding the edit`;
}

/** Row 3: an export from the editor is held for Save as…; the open file on disk is unchanged. */
export async function officeExportStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.savedSha === undefined || run.workbook === undefined) fail("needs the save row before");
  const tries: [string, Record<string, unknown>][] = [["file.exportPdf", {}], ["file.exportPdf", { path: "Budget.pdf" }], ["file.saveAs", { path: "Budget.pdf" }]];
  let held = "";
  for (const [command, params] of tries) {
    const r = await inLayer<string>(ctx, `window.gridcraft.execute(${JSON.stringify(command)}, ${JSON.stringify(params)}).then((x) => "ok " + JSON.stringify(x).slice(0, 160), (e) => "error " + String(e && e.message || e).slice(0, 160))`);
    out(`export_try ${command} ${JSON.stringify(params)}=${r?.value ?? "no answer"}`);
    held = await until("the held export", 15_000, async () => (await inLayer<string>(ctx, "(document.querySelector('[data-office-held]') || {}).getAttribute?.('data-office-held') || ''"))?.value).catch(() => "");
    if (held !== "") break;
  }
  out(`held=${held || "none"}`);
  const now = sha(new Uint8Array(readFileSync(run.workbook!)));
  out(`workbook_after_export sha=${now} (saved ${run.savedSha})`);
  const target = (await inLayer<string>(ctx, `(document.querySelector('${PANEL} .office__name') || {}).textContent || ''`))?.value;
  out(`open_file_after_export=${target}`);
  if (held === "") fail("the editor handed over no export for any of the commands tried");
  if (!held.toLowerCase().endsWith(".pdf")) fail(`the held file is ${held}, not a PDF`);
  if (now !== run.savedSha) fail(`${WORKBOOK} on disk changed after the export (${run.savedSha} → ${now})`);
  if (target !== WORKBOOK) fail(`the panel's open file is ${target} after the export, not ${WORKBOOK}`);
  return `office ${osName()}: the editor's PDF export (${held}) is held for Save as… and ${WORKBOOK} on disk is unchanged (${now}); the panel still has ${WORKBOOK} open`;
}

/** Row 4: a bot's tool calls reach the open editor. */
export async function officeToolStep(ctx: ExampleCtx, session: string): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (run.savedSha === undefined) fail("needs the save row before");
  const status = await callTurn(ctx, session, "OfficeStatus", {});
  out(`OfficeStatus called=${status.called} isError=${status.result.isError} text=${status.result.text.slice(0, 300)}`);
  if (status.result.isError || !status.result.text.includes(WORKBOOK)) fail(`OfficeStatus didn't name ${WORKBOOK}: ${status.result.text.slice(0, 200)}`);
  const inspect = await callTurn(ctx, session, "OfficeInspect", { app: "sheets" });
  out(`OfficeInspect called=${inspect.called} isError=${inspect.result.isError} text=${inspect.result.text.slice(0, 300)}`);
  if (inspect.result.isError) fail(`OfficeInspect: ${inspect.result.text.slice(0, 200)}`);
  return `office ${osName()}: ${status.called} named ${WORKBOOK} as open in Sheets; ${inspect.called} answered the open workbook (${inspect.result.text.replace(/\s+/g, " ").slice(0, 80)}…)`;
}
