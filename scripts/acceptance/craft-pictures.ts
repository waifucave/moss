// The Craft editors' picture job (lane CE1, `.github/workflows/picture-craft.yml`): MOSS Code from source over a real engine on a runner,
// headless, a coding session's tab with the Files panel open, and for each of the nine editor panels (Documents, Sheets, Slides; Vector,
// PDF, Design, Photo library; Video, Motion) the person's own path to it: the panel's "Get the editor" press, the engine fetching the
// pinned upstream build, a small real document opened in it. Then the whole MOSS window is pictured (the app's own capture,
// `moss-core app screenshot`: Electron's capturePage of the window, never the screen) at two panel widths and in both appearances:
//
//   <panel>-460-<light|dark>.png      the panel at the drawer's default width (460 px, the shell's `.cl-window[data-panel-mode="drawer"]`)
//   <panel>-column-<light|dark>.png   the panel at the column layout's width (`minmax(360px, 2fr) minmax(0, 3fr)`) in a 1440x900 window
//   files-column-<light|dark>.png     the Files panel alone, the MOSS-native reference
//
// The appearance is the app's own Theme choice (the run's appearance file, which the app applies as `nativeTheme.themeSource`, the same path
// the Settings choice takes: theme-source.ts); the width is the window's own size, moved until the panel measures what is asked.
// Nothing here fakes a style. It is no acceptance row: run.ts's `--craft-pictures <dir>` hands this the app's context and takes the job's
// verdict from its throw; the rows and the units are untouched.
//
// The failures that fail the job: a picture missing, an editor that never answered ready, a document the panel never showed, a picture
// that is (near) one colour, a window that would not take the width, light and dark that came out the same bytes.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { callTurn, closeOwnPanel, fail, layerDocs, openOwnPanel, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";
import { dumpFrames, ensureCodingSession, FILES_FOLDER, toCodingSession } from "./ui-steps";
import { minimalDocx, minimalXlsx, pptxWithPicture } from "./office-step";
import { designRestJson, onePagePdf, smallSvg, solidPng } from "./creative-step";
import { smallPng } from "./media-step";
import {
  blankPicture, DRAWER_WIDTH, EDITORS, expectedPictures, indexMarkdown, nextWindowWidth, parseEditors, pictureName, pngSize, SCHEMES, selectorsOf, versionOf, WINDOW, widthReached,
  type EditorSpec, type PictureLine, type Scheme, type Width,
} from "./craft-pictures-lib";

const REPO = resolve(import.meta.dir, "..", "..");

/** What run.ts gives the job besides the app's context: the window's size, as a person's drag would set it. */
export interface CraftSeams {
  setWindowSize(width: number, height: number): void;
}

export interface CraftOptions {
  /** The folder the pictures, index.md and result.json go in. */
  out: string;
  editors: readonly EditorSpec[];
  /** Said in the index: the git ref the run is of. */
  ref: string;
}

const say = (line: string): void => console.error(`craft-pictures ${line.replace(/\s+/g, " ").slice(0, 700)}`);

// ---- the files the editors open ----

const DOCS = { documents: "Report.docx", sheets: "Budget.xlsx", slides: "Deck.pptx", vector: "Logo.svg", pdf: "Plan.pdf", design: "Design.json", photoA: "Photo-orange.png", photoB: "Photo-blue.png", clip: "Clip.png" } as const;

/** The small real documents, generated here (no file of the repository's): written into the coding session's folder. */
function fixtures(): Record<string, Uint8Array> {
  return {
    [DOCS.documents]: minimalDocx(),
    [DOCS.sheets]: minimalXlsx(),
    [DOCS.slides]: pptxWithPicture(solidPng(64, 48, [40, 120, 200])),
    [DOCS.vector]: smallSvg("Logo"),
    [DOCS.pdf]: onePagePdf("CRAFT PICTURE"),
    [DOCS.design]: designRestJson("Design"),
    [DOCS.photoA]: solidPng(96, 64, [210, 122, 44]),
    [DOCS.photoB]: solidPng(96, 64, [44, 95, 210]),
    [DOCS.clip]: smallPng([200, 40, 60], 160, 90),
  };
}

// ---- driving the window (the same moves as the office, creative and media rows') ----

type Doc = { session: string; url: string };

async function inTree<T>(ctx: ExampleCtx, expr: string): Promise<T | undefined> {
  for (const d of await treeDocs(ctx.cdp)) {
    const v = await ctx.cdp.evaluate(d.session, expr).catch(() => undefined);
    if (v !== undefined && v !== null && v !== false && v !== "") return v as T;
  }
  return undefined;
}

const inTreeHas = async (ctx: ExampleCtx, sel: string): Promise<boolean> => (await inTree<boolean>(ctx, `!!document.querySelector(${JSON.stringify(sel)})`)) === true;

async function inLayer<T>(ctx: ExampleCtx, plugin: string, expr: string): Promise<T | undefined> {
  for (const d of await layerDocs(ctx.cdp, plugin)) {
    const v = await ctx.cdp.evaluate(d.session, expr).catch(() => undefined);
    if (v !== undefined && v !== null && v !== false && v !== "") return v as T;
  }
  return undefined;
}

async function press(ctx: ExampleCtx, docs: () => Promise<Doc[]>, what: string, selector: string, text?: string, ms = 30_000): Promise<void> {
  const at = await until(what, ms, async () => {
    for (const d of await docs()) {
      const c = await ctx.cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { session: d.session, c };
    }
    return undefined;
  }, () => dumpFrames(ctx.cdp));
  await ctx.cdp.click(at.session, at.c.x, at.c.y);
  await sleep(700);
}
const pressInTree = (ctx: ExampleCtx, what: string, selector: string, text?: string, ms?: number) => press(ctx, () => treeDocs(ctx.cdp), what, selector, text, ms);
const pressInLayer = (ctx: ExampleCtx, plugin: string, what: string, selector: string, text?: string, ms?: number) => press(ctx, () => layerDocs(ctx.cdp, plugin), what, selector, text, ms);

const isOpen = (ctx: ExampleCtx, e: EditorSpec): Promise<boolean> => inTreeHas(ctx, selectorsOf(e).view);
const stateOf = (ctx: ExampleCtx, e: EditorSpec): Promise<string | undefined> => inLayer<string>(ctx, e.plugin, `(document.querySelector(${JSON.stringify(selectorsOf(e).root)}) || {}).getAttribute?.(${JSON.stringify(selectorsOf(e).stateAttr)}) || ''`);

/** The question a panel with unsaved work asks when it is closed: answered "Close anyway", as a person who is done with it would. */
async function answerCloseQuestion(ctx: ExampleCtx): Promise<boolean> {
  if (await inTreeHas(ctx, "[data-close-confirm]")) { await pressInTree(ctx, "Close anyway", "[data-close-confirm] button", "Close anyway", 5_000).catch(() => undefined); return true; }
  if (await inTreeHas(ctx, "[role=alertdialog].cl-confirm__box")) { await pressInTree(ctx, "Close anyway", "[role=alertdialog].cl-confirm__box button", "=Close anyway", 5_000).catch(() => undefined); return true; }
  return false;
}

async function closeEditor(ctx: ExampleCtx, e: EditorSpec): Promise<void> {
  for (let attempt = 0; attempt < 3 && (await isOpen(ctx, e)); attempt++) {
    await closeOwnPanel(ctx.cdp, e.title, 10_000).catch(() => undefined);
    for (let i = 0; i < 10 && (await isOpen(ctx, e)); i++) {
      await answerCloseQuestion(ctx);
      await sleep(400);
    }
  }
  if (await isOpen(ctx, e)) fail(`the ${e.title} panel would not close`);
}

/** Every editor panel closed: the panel column holds the Files panel and one editor at most. */
async function closeAllEditors(ctx: ExampleCtx): Promise<void> {
  for (const e of EDITORS) if (await isOpen(ctx, e)) await closeEditor(ctx, e);
}

async function filesPanelOpen(ctx: ExampleCtx): Promise<void> {
  await until("the Files panel open", 30_000, async () => {
    if (await inTreeHas(ctx, "button.cl-panel-toggle[aria-label=Files][aria-pressed=true]")) return true;
    await pressInTree(ctx, "the Files toggle", "button.cl-panel-toggle[aria-label=Files][aria-pressed=false]", undefined, 5_000).catch(() => undefined);
    return undefined;
  });
}

/** The panel open and its frame drawn (the window may load again when the layer is first served, which closes the panel: it is opened again). */
async function openPanel(ctx: ExampleCtx, e: EditorSpec): Promise<string> {
  let why = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      if (!(await isOpen(ctx, e))) await openOwnPanel(ctx.cdp, e.title, attempt === 0 ? 45_000 : 15_000);
      return await until(`the ${e.title} panel's frame`, 20_000, async () => (await stateOf(ctx, e)) || undefined);
    } catch (err) {
      why = String((err as Error).message ?? err).slice(0, 300);
    }
  }
  return fail(`the ${e.title} panel didn't open (${why})`);
}

/** THE PLACE where an editor's files come from. Today: the person's own path, the panel's "Get the editor" press, and the engine fetches
 *  the pinned upstream build (the "before" set). A later lane that pictures a locally built editor changes this one function: it puts its
 *  build in place of the download (or tells the panel where it is) before the panel is opened, and returns what it used as `source`. */
async function getEditor(ctx: ExampleCtx, e: EditorSpec): Promise<{ source: string; ms: number }> {
  const s = selectorsOf(e);
  let state = await openPanel(ctx, e);
  say(`${e.key} panel_state_at_open=${state}`);
  // A new panel says "download-checking" until the engine has answered whether the editor is downloaded: waited for, never pressed over.
  if (state === "download-checking") state = await until(`the ${e.title} panel's check of the download`, 30_000, async () => {
    const v = await stateOf(ctx, e);
    return v !== undefined && v !== "download-checking" ? v : undefined;
  });
  if (state === "download-absent" || state === "download-failed") {
    await pressInLayer(ctx, e.plugin, "Get the editor", `${s.root} ${s.primary}`);
    say(`${e.key} pressed=Get the editor`);
  }
  const t0 = Date.now();
  let progress = "";
  await until(`the ${e.title} editor ready`, 8 * 60_000, async () => {
    const v = await stateOf(ctx, e);
    const g = await inLayer<string>(ctx, e.plugin, `(document.querySelector(${JSON.stringify(`${s.root} ${s.progress}`)}) || {}).textContent || ''`);
    if (g !== undefined && g !== progress) { progress = g; say(`${e.key} progress=${g}`); }
    if (v === "download-failed" || v === "failed") {
      const why = await inLayer<string>(ctx, e.plugin, `[...document.querySelectorAll(${JSON.stringify(`${s.root} [role=alert]`)})].map((x) => x.textContent).join(' | ')`);
      fail(`the ${e.title} panel says ${v}: ${why ?? "no reason shown"}`);
    }
    return v === "ready" ? v : undefined;
  }, async () => `state ${(await stateOf(ctx, e)) ?? "no frame"}; ${await dumpFrames(ctx.cdp)}`);
  const ms = Date.now() - t0;
  say(`${e.key} ready_after_ms=${ms}`);
  return { source: "the pinned upstream build, fetched by the engine on Get the editor", ms };
}

// ---- a small real document in each editor ----

interface Run { folder: string; session: string }

async function treePath(ctx: ExampleCtx, name: string): Promise<string> {
  const computer = (await ctx.rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
  return `home/${computer}/${FILES_FOLDER}/${name}`;
}

async function tool(ctx: ExampleCtx, run: Run, name: string, input: Record<string, unknown>, allowError = false): Promise<{ text: string; isError: boolean }> {
  const r = await callTurn(ctx, run.session, name, input);
  say(`${name} ${JSON.stringify(input).slice(0, 140)} isError=${r.result.isError} text=${r.result.text.slice(0, 200)}`);
  if (r.result.isError && !allowError) fail(`${name}: ${r.result.text.slice(0, 240)}`);
  return { text: r.result.text, isError: r.result.isError === true };
}

/** The coding session's tab, with the documents in its folder. */
async function codingTab(ctx: ExampleCtx): Promise<Run> {
  const session = (await ensureCodingSession(ctx, { withFile: true })) ?? fail("this run could not start a coding session");
  const folder = join(dirname(ctx.home), FILES_FOLDER);
  mkdirSync(folder, { recursive: true });
  for (const [name, bytes] of Object.entries(fixtures())) if (!existsSync(join(folder, name))) writeFileSync(join(folder, name), bytes);
  await toCodingSession(ctx.cdp, session, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));
  return { folder, session };
}

/** The file each opening editor shows: the name its header says once the document is in. */
const FILE_OF: Record<string, string> = { documents: DOCS.documents, sheets: DOCS.sheets, slides: DOCS.slides, vector: DOCS.vector, pdf: DOCS.pdf, design: DOCS.design };

/** What the panel's header names now. */
const nameIn = async (ctx: ExampleCtx, e: EditorSpec): Promise<string> => (await inLayer<string>(ctx, e.plugin, `(document.querySelector(${JSON.stringify(`${selectorsOf(e).root} ${selectorsOf(e).name}`)}) || {}).textContent || ''`)) ?? "";

/** Opens the editor's small document through the coding session's own tool (as a bot does), and says what the panel then shows. */
async function openDocument(ctx: ExampleCtx, run: Run, e: EditorSpec): Promise<string> {
  switch (e.open) {
    case "office": {
      const opened = await tool(ctx, run, "OfficeOpen", { path: await treePath(ctx, FILE_OF[e.key]!), app: e.key, discard: true });
      if (!opened.text.startsWith("Opened")) fail(`OfficeOpen: ${opened.text.slice(0, 200)}`);
      break;
    }
    case "creative": {
      const opened = await tool(ctx, run, "CreativeOpen", { path: await treePath(ctx, FILE_OF[e.key]!), app: e.key, discard: true });
      if (!opened.text.startsWith("Opened")) fail(`CreativeOpen: ${opened.text.slice(0, 200)}`);
      break;
    }
    case "library": {
      for (const name of [DOCS.photoA, DOCS.photoB]) {
        const added = await tool(ctx, run, "LibraryAdd", { path: await treePath(ctx, name) });
        if (!added.text.startsWith(`Added ${name} to the library`)) fail(`LibraryAdd ${name}: ${added.text.slice(0, 200)}`);
      }
      return "two photos added to the library";
    }
    case "video": {
      const imp = await tool(ctx, run, "MediaOpen", { path: await treePath(ctx, DOCS.clip), app: "video" });
      if (!/^Imported/.test(imp.text)) fail(`MediaOpen of the clip: ${imp.text.slice(0, 200)}`);
      const seen = await tool(ctx, run, "MediaInspect", { app: "video", what: "media" });
      const item = (JSON.parse(seen.text) as { media?: { item: number }[] }).media?.[0]?.item ?? fail("the editor lists no media after the import");
      await tool(ctx, run, "MediaExecute", { app: "video", command: "file.newSequenceFromClip", params: { items: [item] } });
      return "a clip imported and a sequence made of it";
    }
    case "motion": {
      await tool(ctx, run, "MediaExecute", { app: "motion", command: "comp.new", params: { name: "Picture", width: 960, height: 540, frameRate: 24, duration: 2 } });
      await tool(ctx, run, "MediaExecute", { app: "motion", command: "layer.newSolid", params: { color: "#ff8800" } }, true);
      return "a composition with a solid layer";
    }
  }
  // The panel's header names the file once the editor confirmed the open.
  const want = FILE_OF[e.key]!;
  const shown = await until(`${want} named in the ${e.title} panel`, 120_000, async () => {
    const n = await nameIn(ctx, e);
    return n.includes(want.replace(/\.[^.]+$/, "")) ? n : undefined;
  }).catch(async () => `NOT SHOWN: the header says "${await nameIn(ctx, e)}"`);
  return shown.startsWith("NOT SHOWN") ? shown : `${want} open`;
}

// ---- the window's size and look ----

/** The window's content size now, as its main page sees it, and the panel column's width (0 with no panel). */
async function readLayout(ctx: ExampleCtx): Promise<{ inner: [number, number]; panel: number }> {
  const v = await inTree<string>(ctx, `(() => { const p = document.querySelector('.cl-window__panel'); return JSON.stringify({ inner: [innerWidth, innerHeight], panel: p ? p.getBoundingClientRect().width : 0 }); })()`);
  if (v === undefined) fail("the window's main page didn't answer");
  return JSON.parse(v!) as { inner: [number, number]; panel: number };
}

/** The window made `width` x `height` (its content), waited for until its page says so; the layout then. */
async function sizeWindow(ctx: ExampleCtx, seams: CraftSeams, width: number, height: number): Promise<{ inner: [number, number]; panel: number }> {
  seams.setWindowSize(width, height);
  const got = await until(`the window ${width}x${height}`, 20_000, async () => {
    const l = await readLayout(ctx);
    return Math.abs(l.inner[0] - width) <= 1 && Math.abs(l.inner[1] - height) <= 1 ? l : undefined;
  }, async () => `the page says ${JSON.stringify(await readLayout(ctx).catch(() => "?"))}`);
  await sleep(1_200);
  return readLayout(ctx).catch(() => got);
}

/** The window's width moved until the panel column measures `target` px; the layout it stood at. */
async function fitPanel(ctx: ExampleCtx, seams: CraftSeams, target: number, from: number): Promise<{ inner: [number, number]; panel: number }> {
  let width = from;
  let last = await sizeWindow(ctx, seams, width, WINDOW.height);
  for (let i = 0; i < 6 && !widthReached(last.panel, target); i++) {
    const next = nextWindowWidth(width, last.panel, target);
    say(`panel ${last.panel}px in a window ${width} wide; asked ${target}: trying ${next}`);
    if (next === width) break;
    width = next;
    last = await sizeWindow(ctx, seams, width, WINDOW.height);
  }
  if (!widthReached(last.panel, target)) fail(`the panel measures ${last.panel}px in a window ${width} wide, not ${target}px (the window would not go narrower, or the panel is not at its asked width)`);
  return last;
}

/** The app's Theme choice set to `scheme`, waited for in the window's page and in the editor's frame. */
async function setScheme(ctx: ExampleCtx, scheme: Scheme, plugin: string | undefined): Promise<void> {
  const set = ctx.setAppearance ?? fail("this run has no appearance file");
  set(scheme);
  const dark = scheme === "dark";
  await until(`the window in the ${scheme} appearance`, 20_000, async () => ((await inTree<boolean>(ctx, `matchMedia('(prefers-color-scheme: dark)').matches === ${dark}`)) === true ? true : undefined));
  if (plugin !== undefined) await until(`the ${plugin} frame in the ${scheme} appearance`, 20_000, async () => ((await inLayer<boolean>(ctx, plugin, `matchMedia('(prefers-color-scheme: dark)').matches === ${dark}`)) === true ? true : undefined)).catch(() => say(`the ${plugin} frame did not say ${scheme} within 20 s (the picture is taken anyway)`));
  await sleep(1_500);
}

/** A frame drawn after the change (an offscreen window with nothing new to paint can hand back its last frame), then the app's own capture of the main window. */
async function capture(ctx: ExampleCtx): Promise<Uint8Array> {
  for (const d of await treeDocs(ctx.cdp)) await ctx.cdp.evaluate(d.session, "(() => { const b = document.body; b.style.outline = '1px solid transparent'; return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => { b.style.outline = ''; r(true); }))); })()").catch(() => undefined);
  await sleep(1_200);
  const appCli = ctx.appCli ?? fail("this run has no `moss-core app` command");
  const dir = mkdtempSync(join(ctx.root, "craft-shot-"));
  const r = await appCli(["screenshot", "--window", "main", "--out", dir]);
  const file = join(dir, "main.png");
  if (r.code !== 0 || !existsSync(file)) fail(`moss-core app screenshot ended ${r.code} (${(r.stderr || r.stdout).replace(/\s+/g, " ").slice(0, 300)})`);
  return new Uint8Array(readFileSync(file));
}

const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex").slice(0, 16);

// ---- the job ----

interface Taken { lines: PictureLine[]; problems: string[] }

/** One width of one panel (an editor's or the Files panel alone), both appearances: the pictures saved, each checked. */
async function pictureWidth(ctx: ExampleCtx, seams: CraftSeams, o: CraftOptions, panel: string, width: Width, version: string, plugin: string | undefined, into: Taken): Promise<void> {
  const shas: string[] = [];
  for (const scheme of SCHEMES) {
    const name = pictureName(panel, width, scheme);
    try {
      await setScheme(ctx, scheme, plugin);
      const l = await readLayout(ctx);
      const png = await capture(ctx);
      writeFileSync(join(o.out, name), png);
      const size = pngSize(png);
      const blank = size === undefined ? { blank: true, reason: "not a PNG" } : blankPicture(png);
      shas.push(sha(png));
      into.lines.push({ file: name, panel, width: width === "drawer" ? String(DRAWER_WIDTH) : "column", scheme, version, panelWidth: Math.round(l.panel), window: `${l.inner[0]}x${l.inner[1]}`, size: size === undefined ? "?" : `${size.width}x${size.height}` });
      say(`${name}: ${blank.reason}; panel ${Math.round(l.panel)}px; window ${l.inner.join("x")}`);
      if (blank.blank) into.problems.push(`${name} is blank (${blank.reason})`);
    } catch (err) {
      into.problems.push(`${name}: ${(err as Error).message.slice(0, 300)}`);
    }
  }
  if (shas.length === 2 && shas[0] === shas[1]) into.problems.push(`${pictureName(panel, width, "light")} and ${pictureName(panel, width, "dark")} are the same bytes: the appearance did not change what was drawn`);
}

/** The manifest's pinned download title for an editor (`WordCraft 0.21.0 (word processor)`). */
function pinnedTitle(e: EditorSpec): string {
  try {
    const m = JSON.parse(readFileSync(join(REPO, "plugins", e.plugin, "moss.json"), "utf8")) as { downloads?: Record<string, { title?: string }> };
    return m.downloads?.[e.app]?.title ?? e.app;
  } catch {
    return e.app;
  }
}

export async function craftPictures(ctx: ExampleCtx, seams: CraftSeams, o: CraftOptions): Promise<string> {
  mkdirSync(o.out, { recursive: true });
  const taken: Taken = { lines: [], problems: [] };
  const editorRows: { key: string; title: string; version: string; source: string; note: string }[] = [];
  const run = await codingTab(ctx);
  say(`coding_session=${run.session}; window ${WINDOW.width}x${WINDOW.height}; editors ${o.editors.map((e) => e.key).join(",")}`);

  // The Files panel alone: the MOSS-native reference.
  try {
    await closeAllEditors(ctx);
    await filesPanelOpen(ctx);
    await sizeWindow(ctx, seams, WINDOW.width, WINDOW.height);
    await pictureWidth(ctx, seams, o, "files", "column", "MOSS", undefined, taken);
  } catch (err) {
    taken.problems.push(`the Files panel alone: ${(err as Error).message.slice(0, 300)}`);
  }

  for (const e of o.editors) {
    const title = pinnedTitle(e);
    const version = versionOf(title);
    const row = { key: e.key, title: e.title, version, source: "", note: "" };
    editorRows.push(row);
    say(`== ${e.key}: ${title}`);
    try {
      await closeAllEditors(ctx);
      await filesPanelOpen(ctx);
      await sizeWindow(ctx, seams, WINDOW.width, WINDOW.height);
      const got = await getEditor(ctx, e);
      row.source = got.source;
      const doc = await openDocument(ctx, run, e);
      row.note = `ready after ${Math.round(got.ms / 1000)} s; ${doc}`;
      if (doc.startsWith("NOT SHOWN")) taken.problems.push(`${e.key}: ${doc}`);
      await sleep(2_500);
      // The column layout's width, in the full window; then the drawer's, the window narrowed until the panel measures 460.
      await sizeWindow(ctx, seams, WINDOW.width, WINDOW.height);
      await pictureWidth(ctx, seams, o, e.key, "column", version, e.plugin, taken);
      await fitPanel(ctx, seams, DRAWER_WIDTH, WINDOW.width);
      await pictureWidth(ctx, seams, o, e.key, "drawer", version, e.plugin, taken);
    } catch (err) {
      const why = `${e.key}: ${(err as Error).message.slice(0, 500)}`;
      say(`FAILED ${why}`);
      row.note = `FAILED: ${why.slice(0, 200)}`;
      taken.problems.push(why);
    }
  }

  // Every picture asked for is there.
  for (const name of expectedPictures(o.editors)) {
    if (!existsSync(join(o.out, name))) taken.problems.push(`missing: ${name}`);
  }
  writeFileSync(join(o.out, "index.md"), indexMarkdown({ when: new Date().toISOString(), ref: o.ref, windowSize: `${WINDOW.width}x${WINDOW.height}`, lines: taken.lines, editors: editorRows, problems: taken.problems }));
  writeFileSync(join(o.out, "result.json"), JSON.stringify({ problems: taken.problems, pictures: taken.lines.length, expected: expectedPictures(o.editors).length }, null, 2));
  say(`pictures ${taken.lines.length} of ${expectedPictures(o.editors).length}; problems ${taken.problems.length}`);
  for (const p of taken.problems) say(`PROBLEM ${p}`);
  if (taken.problems.length > 0) fail(`${taken.problems.length} problem(s): ${taken.problems.slice(0, 6).join(" | ").slice(0, 900)}`);
  return `${taken.lines.length} pictures`;
}

export { parseEditors };
