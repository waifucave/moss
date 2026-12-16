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
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { callTurn, closeOwnPanel, fail, layerDocs, openOwnPanel, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";
import { dumpFrames, ensureCodingSession, FILES_FOLDER, toCodingSession } from "./ui-steps";
import { richDocx, richXlsx, titledPptx } from "./craft-fixtures";
import { designRestJson, onePagePdf, smallSvg, solidPng } from "./creative-step";
import { smallPng } from "./media-step";
import { pluginDownloadsFolder } from "../../packages/core/src/plugin-downloads/paths";
import { thisPlatform } from "../../packages/core/src/registry/core";
import {
  ACCENT_FLAG, ALL_PANELS, blankPicture, DRAWER_WIDTH, expectedPictures, indexMarkdown, nextWindowWidth, outsideHosts, parseEditors, pictureName, pngSize, regionStats, SCHEMES, selectorsOf, systemOfPlatform, themeFollows, versionOf, WINDOW, widthReached,
  type EditorSpec, type Measure, type PictureLine, type Rect, type Scheme, type Width,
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
    [DOCS.documents]: richDocx(),
    [DOCS.sheets]: richXlsx(),
    [DOCS.slides]: titledPptx(solidPng(96, 72, [40, 120, 200])),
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

/** Every other panel closed: the panel column holds the Files panel and one more at most. */
async function closeAllEditors(ctx: ExampleCtx): Promise<void> {
  for (const e of ALL_PANELS) if (await isOpen(ctx, e)) await closeEditor(ctx, e);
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
      // A Craft editor's frame says its state at once; another plugin's panel is open when its view is in the window (waitReady then reads its own marks).
      if (e.ready !== "craft") return await until(`the ${e.title} panel's view`, 20_000, async () => ((await isOpen(ctx, e)) ? "open" : undefined));
      return await until(`the ${e.title} panel's frame`, 20_000, async () => (await stateOf(ctx, e)) || undefined);
    } catch (err) {
      why = String((err as Error).message ?? err).slice(0, 300);
    }
  }
  return fail(`the ${e.title} panel didn't open (${why})`);
}

/** A panel that did not open on this system: the plugin's own words, kept as a measured row. */
class DidNotOpen extends Error {}

/** Where a panel says it stands: ready, still waiting, or failed with the plugin's words. */
async function readyOf(ctx: ExampleCtx, e: EditorSpec): Promise<{ state: "ready" | "waiting" | "failed"; why: string }> {
  if (e.ready === "craft") {
    const v = await stateOf(ctx, e);
    if (v === "ready") return { state: "ready", why: "" };
    if (v === "download-failed" || v === "failed") {
      const s = selectorsOf(e);
      const why = await inLayer<string>(ctx, e.plugin, `[...document.querySelectorAll(${JSON.stringify(`${s.root} [role=alert]`)})].map((x) => x.textContent).join(' | ')`);
      return { state: "failed", why: `the panel says ${v}: ${why ?? "no reason shown"}` };
    }
    return { state: "waiting", why: v ?? "no frame" };
  }
  const r = await inLayer<string>(ctx, e.plugin, PROBES[e.ready]!);
  if (r === undefined) return { state: "waiting", why: "no frame" };
  try { return JSON.parse(r) as { state: "ready" | "waiting" | "failed"; why: string }; } catch { return { state: "waiting", why: `unreadable: ${String(r).slice(0, 80)}` }; }
}

/** Each other plugin's own marks of a panel that is up, still starting, or failed (in the plugin's frame): a JSON `{ state, why }`. */
const PROBES: Record<string, string> = {
  mochi: `(() => { const st = document.querySelector('[role=status]'); const t = st ? (st.textContent || '').trim() : ''; const out = (state, why) => JSON.stringify({ state, why }); if (!st) return out(document.querySelector('iframe') ? 'ready' : 'waiting', ''); return /^Opening Mochi Maker/.test(t) ? out('waiting', t) : out('failed', t); })()`,
  vscode: `(() => { const out = (state, why) => JSON.stringify({ state, why }); if (document.querySelector('[data-vscode=frame]')) return out('ready', ''); const st = document.querySelector('[data-vscode]'); const k = st ? st.getAttribute('data-vscode') : ''; if (!st || k === 'loading') return out('waiting', k || 'no frame'); return out('failed', (st.textContent || '').trim()); })()`,
  scene: `(() => { const out = (state, why) => JSON.stringify({ state, why }); if (document.querySelector('.moss-scene__bar')) { const h = document.querySelector('.moss-scene__view .moss-scene__hint'); return out('ready', h ? (h.textContent || '').trim() : ''); } const h = document.querySelector('.moss-scene__hint'); return h ? out('failed', (h.textContent || '').trim()) : out('waiting', 'no panel'); })()`,
  preview: `(() => { const out = (state, why) => JSON.stringify({ state, why }); if (document.querySelector('.pv__bar')) return out('ready', ''); const st = document.querySelector('[data-preview=status]'); const t = st ? (st.textContent || '').trim() : ''; if (!st || /Looking for simulators/.test(t)) return out('waiting', t || 'no frame'); return out('ready', t); })()`,
};

/** What a Craft editor panel's first open did: pressed "Get the editor" or not, and the state it opened in. */
interface CraftOpen { pressed: boolean; initial: string }

/** THE PLACE where a Craft editor's files come from. Today: the person's own path, the panel's "Get the editor" press, and the engine fetches
 *  the pinned upstream build (the "before" set). A later lane that pictures a locally built editor changes this one function: it puts its
 *  build in place of the download (or tells the panel where it is) before the panel is opened, and returns what it used as `source`. */
async function getEditor(ctx: ExampleCtx, e: EditorSpec): Promise<{ source: string; ms: number } & CraftOpen> {
  const s = selectorsOf(e);
  // The clock starts at the press that opens the panel and stops when its frame answers ready: a press of Get the editor and the download count.
  const t0 = Date.now();
  let state = await openPanel(ctx, e);
  say(`${e.key} panel_state_at_open=${state}`);
  const initial = state;
  // A new panel says "download-checking" until the engine has answered whether the editor is downloaded: waited for, never pressed over.
  if (state === "download-checking") state = await until(`the ${e.title} panel's check of the download`, 30_000, async () => {
    const v = await stateOf(ctx, e);
    return v !== undefined && v !== "download-checking" ? v : undefined;
  });
  let pressed = false;
  if (state === "download-absent" || state === "download-failed") {
    await pressInLayer(ctx, e.plugin, "Get the editor", `${s.root} ${s.primary}`);
    pressed = true;
    say(`${e.key} pressed=Get the editor`);
  }
  let progress = "";
  await waitReady(ctx, e, 8 * 60_000, (g) => { if (g !== progress) { progress = g; say(`${e.key} progress=${g}`); } });
  const ms = Date.now() - t0;
  say(`${e.key} ready_after_ms=${ms}`);
  return { source: "the pinned upstream build, fetched by the engine on Get the editor", ms, pressed, initial };
}

/** Waits for the panel to say ready; a panel that says failed ends the wait with a DidNotOpen carrying its words. */
async function waitReady(ctx: ExampleCtx, e: EditorSpec, ms: number, progress?: (line: string) => void): Promise<void> {
  const s = selectorsOf(e);
  try {
    await until(`the ${e.title} panel ready`, ms, async () => {
      if (e.ready === "craft" && progress !== undefined) {
        const g = await inLayer<string>(ctx, e.plugin, `(document.querySelector(${JSON.stringify(`${s.root} ${s.progress}`)}) || {}).textContent || ''`);
        if (g !== undefined) progress(g);
      }
      const r = await readyOf(ctx, e);
      if (r.state === "failed") throw new DidNotOpen(r.why);
      return r.state === "ready" ? r : undefined;
    }, async () => `${JSON.stringify(await readyOf(ctx, e))}; ${await dumpFrames(ctx.cdp)}`);
  } catch (err) {
    if (err instanceof DidNotOpen) throw err;
    throw new DidNotOpen(`never answered ready (${String((err as Error).message).slice(0, 240)})`);
  }
}

/** The other panels' first open: the press that opens the panel, until its frame says ready. */
async function startPanel(ctx: ExampleCtx, e: EditorSpec): Promise<{ ms: number; note: string }> {
  const t0 = Date.now();
  await openPanel(ctx, e).catch((err) => { throw new DidNotOpen(String((err as Error).message).slice(0, 240)); });
  await waitReady(ctx, e, 12 * 60_000);
  const ms = Date.now() - t0;
  const r = await readyOf(ctx, e);
  say(`${e.key} ready_after_ms=${ms} ${r.why}`);
  // MOSS Editor's frame is "ready" when its page is asked for; the editor draws a while after. The picture waits for the page's own document to say something.
  let note = r.why;
  if (e.ready === "vscode") {
    const t1 = Date.now();
    const drawn = await until("the editor's page drawn", 150_000, async () => {
      for (const d of await ctx.cdp.documents()) if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/.test(d.url) && d.text.trim().length > 40) return true;
      return undefined;
    }).then(() => true, () => false);
    note = `${note}${note === "" ? "" : "; "}${drawn ? `the editor's page drew ${Math.round((Date.now() - t1) / 1000)} s after its frame answered` : "the editor's page drew nothing within 150 s of its frame answering"}`;
    say(`${e.key} ${note}`);
  }
  return { ms, note };
}

/** The second, warm open: the panel closed and opened again. */
async function warmOpen(ctx: ExampleCtx, e: EditorSpec): Promise<number> {
  await closeEditor(ctx, e);
  await sleep(1_000);
  const t0 = Date.now();
  await openPanel(ctx, e);
  await waitReady(ctx, e, 5 * 60_000);
  return Date.now() - t0;
}

/** The names the engine holds as this plugin's downloads (`<home>/run/plugin-downloads/<plugin>/`). */
function downloadsOf(ctx: ExampleCtx, plugin: string): string[] {
  try { return readdirSync(pluginDownloadsFolder(ctx.home, plugin)); } catch { return []; }
}

const cardIds = async (ctx: ExampleCtx): Promise<Set<string>> => new Set((await ctx.rpc.request<{ cards: { id: string }[] }>("card.list").catch(() => ({ cards: [] as { id: string }[] }))).cards.map((c) => c.id));

/** The addresses the plugin's frames loaded that are not this computer's (what the page asked of the network on its own). */
async function outsideRequests(ctx: ExampleCtx, plugin: string): Promise<string[]> {
  const urls: string[] = [];
  for (const d of await layerDocs(ctx.cdp, plugin)) {
    const v = await ctx.cdp.evaluate(d.session, "JSON.stringify(performance.getEntriesByType('resource').map((x) => x.name))").catch(() => undefined);
    try { urls.push(...(JSON.parse(String(v)) as string[])); } catch { /* a frame that said nothing */ }
  }
  return outsideHosts(urls);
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
async function openDocument(ctx: ExampleCtx, run: Run, e: EditorSpec, facts: string[]): Promise<string> {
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
      // The status names the panel's photo count once the panel has answered; an early read has only the editor's line, so it is asked again for up to 40 s.
      const count = async (): Promise<string> => {
        let last = "";
        for (let i = 0; i < 20; i++) {
          last = (await tool(ctx, run, "LibraryStatus", {}, true)).text;
          const m = /^panel[^\n]*, (\d+) photos/m.exec(last);
          if (m !== null) return m[1]!;
          await sleep(2_000);
        }
        return `unread (${last.split("\n")[0]?.slice(0, 120)})`;
      };
      const before = await count();
      for (const name of [DOCS.photoA, DOCS.photoB]) {
        const added = await tool(ctx, run, "LibraryAdd", { path: await treePath(ctx, name) });
        if (!added.text.startsWith(`Added ${name} to the library`)) fail(`LibraryAdd ${name}: ${added.text.slice(0, 200)}`);
      }
      const after = await count();
      facts.push(`the library held ${before} photos when its editor first opened and ${after} after the job's two imports (a person's library should start empty)`);
      say(`photos library_before=${before} library_after=${after}`);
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
    case "none": return "no document of the job's: the panel as it opens";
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
    // The width is the one that decides the layout; a display shorter than asked (Windows' work area) gives the height it has, and the index says it.
    return Math.abs(l.inner[0] - width) <= 1 ? l : undefined;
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

/** The panel's view in the window (CSS pixels), where the panel stack puts it; undefined when it is not there. */
async function viewRect(ctx: ExampleCtx, e: EditorSpec): Promise<Rect | undefined> {
  const v = await inTree<string>(ctx, `(() => { const v = document.querySelector(${JSON.stringify(selectorsOf(e).view)}); if (!v) return ''; const r = v.getBoundingClientRect(); return JSON.stringify({ x: r.x, y: r.y, width: r.width, height: r.height }); })()`);
  return v === undefined ? undefined : (JSON.parse(v) as Rect);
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

/** What one panel's pictures said of its look: the lightness of its region and the saturated share of its top strip, per appearance. */
type Looks = Partial<Record<Scheme, { lightness: number; accent: number }>>;

/** The panel's body: its view below the panel's own header rows (title, file name and its buttons), which are MOSS's. */
const bodyOf = (r: Rect): Rect => ({ x: r.x, y: r.y + 96, width: r.width, height: Math.max(0, r.height - 96) });

/** The editor frame's top strip as the job measures it: below the panel's own header rows (title, file name and its buttons) and as tall as an editor's toolbars. */
const stripOf = (r: Rect): Rect => ({ x: r.x, y: r.y + 96, width: r.width, height: Math.max(0, Math.min(150, r.height - 96)) });

/** MOSS Editor's code text, in the window's CSS pixels: the one area the look's measures leave out (its syntax colours are the file's
 *  content; the gutter, tabs, cursor line, widgets and minimap stay measured). Its panel frame inside the layer, the text lines inside that. */
async function codeTextOf(ctx: ExampleCtx, e: EditorSpec, rect: Rect): Promise<Rect[]> {
  if (e.ready !== "vscode") return [];
  const frame = await inLayer<string>(ctx, e.plugin, `(() => { const f = document.querySelector('[data-vscode=frame]'); if (!f) return ''; const b = f.getBoundingClientRect(); return JSON.stringify({ x: b.left, y: b.top }); })()`);
  if (frame === undefined || frame === "") return [];
  const at = JSON.parse(frame) as { x: number; y: number };
  for (const d of await ctx.cdp.documents()) {
    if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/.test(d.url)) continue;
    const lines = await ctx.cdp.evaluate(d.session, `JSON.stringify([...document.querySelectorAll('.monaco-editor .view-lines')].map((v) => v.getBoundingClientRect()).filter((b) => b.width > 0 && b.height > 0).map((b) => ({ x: b.left, y: b.top, width: b.width, height: b.height })))`).catch(() => "[]");
    try {
      return (JSON.parse(String(lines)) as Rect[]).map((r) => ({ x: rect.x + at.x + r.x, y: rect.y + at.y + r.y, width: r.width, height: r.height }));
    } catch { return []; }
  }
  return [];
}

/** One layout of one panel (an editor's or the Files panel alone), both appearances: the pictures saved, each checked, and read for lightness and accent. */
async function pictureWidth(ctx: ExampleCtx, o: CraftOptions, panel: EditorSpec | undefined, name0: string, width: Width, version: string, into: Taken): Promise<Looks> {
  const shas: string[] = [];
  const looks: Looks = {};
  for (const scheme of SCHEMES) {
    const name = pictureName(name0, width, scheme);
    try {
      await setScheme(ctx, scheme, panel?.plugin);
      const l = await readLayout(ctx);
      const rect = panel === undefined ? undefined : await viewRect(ctx, panel);
      const png = await capture(ctx);
      writeFileSync(join(o.out, name), png);
      const size = pngSize(png);
      const blank = size === undefined ? { blank: true, reason: "not a PNG" } : blankPicture(png);
      shas.push(sha(png));
      into.lines.push({ file: name, panel: name0, width: width === "drawer" ? String(DRAWER_WIDTH) : width, scheme, version, panelWidth: Math.round(l.panel), window: `${l.inner[0]}x${l.inner[1]}`, size: size === undefined ? "?" : `${size.width}x${size.height}` });
      say(`${name}: ${blank.reason}; panel ${Math.round(l.panel)}px; window ${l.inner.join("x")}`);
      if (blank.blank) into.problems.push(`${name} is blank (${blank.reason})`);
      if (rect !== undefined && size !== undefined && width === "column") {
        const scale = size.width / l.inner[0];
        const code = panel === undefined ? [] : await codeTextOf(ctx, panel, rect);
        const whole = regionStats(png, bodyOf(rect), scale, code);
        const strip = regionStats(png, stripOf(rect), scale, code);
        looks[scheme] = { lightness: whole.lightness, accent: strip.saturated };
        say(`${name}: the panel's body ${Math.round(rect.width)}x${Math.round(rect.height - 96)} lightness ${whole.lightness.toFixed(3)}; top strip saturated ${(strip.saturated * 100).toFixed(2)}%`);
      }
    } catch (err) {
      into.problems.push(`${name}: ${(err as Error).message.slice(0, 300)}`);
    }
  }
  if (shas.length === 2 && shas[0] === shas[1]) into.problems.push(`${pictureName(name0, width, "light")} and ${pictureName(name0, width, "dark")} are the same bytes: the appearance did not change what was drawn`);
  return looks;
}

/** The Files panel closed or open again, by its own toggle. */
async function setFiles(ctx: ExampleCtx, open: boolean): Promise<void> {
  await until(`the Files panel ${open ? "open" : "closed"}`, 30_000, async () => {
    if (await inTreeHas(ctx, `button.cl-panel-toggle[aria-label=Files][aria-pressed=${open}]`)) return true;
    await pressInTree(ctx, "the Files toggle", `button.cl-panel-toggle[aria-label=Files][aria-pressed=${!open}]`, undefined, 5_000).catch(() => undefined);
    return undefined;
  });
  await sleep(1_000);
}

/** The manifest's pinned download title for a panel (`WordCraft 0.21.0 (word processor)`); for a plugin with none, its own version. */
function pinnedTitle(e: EditorSpec): string {
  try {
    const m = JSON.parse(readFileSync(join(REPO, "plugins", e.plugin, "moss.json"), "utf8")) as { version?: string; downloads?: Record<string, { title?: string }> };
    const keys = Object.keys(m.downloads ?? {});
    const key = e.app !== "" ? e.app : keys.find((k) => k.endsWith(String(thisPlatform()))) ?? keys[0];
    const t = key === undefined ? undefined : m.downloads?.[key]?.title;
    return t ?? `plugin ${m.version ?? "(unversioned)"}`;
  } catch {
    return e.app;
  }
}

export async function craftPictures(ctx: ExampleCtx, seams: CraftSeams, o: CraftOptions): Promise<string> {
  mkdirSync(o.out, { recursive: true });
  const os = systemOfPlatform();
  const taken: Taken = { lines: [], problems: [] };
  const editorRows: { key: string; title: string; version: string; source: string; note: string }[] = [];
  const measures: Measure[] = [];
  const run = await codingTab(ctx);
  say(`coding_session=${run.session}; os ${os}; window ${WINDOW.width}x${WINDOW.height}; panels ${o.editors.map((e) => e.key).join(",")}`);

  // The Files panel alone: the MOSS-native reference.
  try {
    await closeAllEditors(ctx);
    await filesPanelOpen(ctx);
    await sizeWindow(ctx, seams, WINDOW.width, WINDOW.height);
    await pictureWidth(ctx, o, undefined, "files", "column", "MOSS", taken);
  } catch (err) {
    taken.problems.push(`the Files panel alone: ${(err as Error).message.slice(0, 300)}`);
  }

  for (const e of o.editors) {
    const title = pinnedTitle(e);
    const version = versionOf(title);
    const row = { key: e.key, title: e.label ?? e.title, version, source: "", note: "" };
    editorRows.push(row);
    const m: Measure = { key: e.key, panel: e.label ?? e.title, plugin: e.plugin, os, status: "opened", reason: "", firstIncludes: "", network: "no", networkWhat: "", asked: "no", askedWhat: "", facts: [] };
    measures.push(m);
    say(`== ${e.key}: ${title}`);
    try {
      await closeAllEditors(ctx);
      await filesPanelOpen(ctx);
      await sizeWindow(ctx, seams, WINDOW.width, WINDOW.height);
      const cardsBefore = await cardIds(ctx);
      const downloadsBefore = new Set(downloadsOf(ctx, e.plugin));
      // (a) the first open: from the press that opens the panel to its frame answering ready.
      let pressed = false;
      try {
        if (e.ready === "craft") {
          const got = await getEditor(ctx, e);
          row.source = got.source;
          m.firstMs = got.ms;
          pressed = got.pressed;
          row.note = `ready after ${Math.round(got.ms / 1000)} s`;
        } else {
          const got = await startPanel(ctx, e);
          row.source = "the plugin's own start";
          m.firstMs = got.ms;
          m.reason = got.note.slice(0, 160);
          row.note = `ready after ${Math.round(got.ms / 1000)} s`;
        }
      } catch (err) {
        if (!(err instanceof DidNotOpen)) throw err;
        m.status = "did not open";
        m.reason = err.message.slice(0, 300);
        row.note = `did not open: ${m.reason}`;
        // The nine editors work on Linux: there a panel that never answered ready fails the job. Elsewhere, and for the other plugins, it is a measured row.
        if (os === "linux" && e.ready === "craft") taken.problems.push(`${e.key}: did not open: ${m.reason}`);
        say(`${e.key} did not open: ${m.reason}`);
        continue;
      }
      // (b) the first open's network and what it asked of the person.
      const fetched = downloadsOf(ctx, e.plugin).filter((n) => !downloadsBefore.has(n));
      const hosts = await outsideRequests(ctx, e.plugin);
      const newCards = [...(await cardIds(ctx))].filter((id) => !cardsBefore.has(id));
      m.firstIncludes = pressed ? `a press of Get the editor and the engine's download of ${fetched.join(", ") || "the editor"}` : fetched.length > 0 ? `the engine's download of ${fetched.join(", ")} (no press: the panel fetched it itself)` : "a start only (nothing to download)";
      m.network = fetched.length > 0 || hosts.length > 0 ? "yes" : "no";
      m.networkWhat = [fetched.length > 0 ? `the engine downloaded ${fetched.join(", ")}` : "", hosts.length > 0 ? `the page asked ${hosts.join(", ")}` : ""].filter((x) => x !== "").join("; ");
      const asks = [pressed ? "a press of Get the editor" : "", newCards.length > 0 ? `${newCards.length} card(s)` : ""].filter((x) => x !== "");
      m.asked = asks.length > 0 ? "yes" : "no";
      m.askedWhat = asks.join(" and ");
      // The second open, warm.
      try { m.warmMs = await warmOpen(ctx, e); say(`${e.key} warm_ms=${m.warmMs}`); } catch (err) { m.reason = `${m.reason}${m.reason === "" ? "" : "; "}the warm open: ${(err as Error).message.slice(0, 160)}`; await openPanel(ctx, e).catch(() => undefined); }
      const doc = await openDocument(ctx, run, e, m.facts);
      row.note = `${row.note}; ${doc}`;
      if (doc.startsWith("NOT SHOWN")) taken.problems.push(`${e.key}: ${doc}`);
      await sleep(2_500);
      // The column layout's width, in the full window; then the drawer's, the window narrowed until the panel measures 460.
      await sizeWindow(ctx, seams, WINDOW.width, WINDOW.height);
      const looks = await pictureWidth(ctx, o, e, e.key, "column", version, taken);
      if (looks.light !== undefined && looks.dark !== undefined) {
        m.theme = { light: looks.light.lightness, dark: looks.dark.lightness, follows: themeFollows(looks.light.lightness, looks.dark.lightness) };
        m.accent = { light: looks.light.accent, dark: looks.dark.accent };
        say(`${e.key} theme light ${m.theme.light.toFixed(3)} dark ${m.theme.dark.toFixed(3)} follows ${m.theme.follows}; accent ${(m.accent.light * 100).toFixed(2)}% / ${(m.accent.dark * 100).toFixed(2)}%${Math.max(m.accent.light, m.accent.dark) >= ACCENT_FLAG ? " ACCENT" : ""}`);
      }
      await fitPanel(ctx, seams, DRAWER_WIDTH, WINDOW.width);
      await pictureWidth(ctx, o, e, e.key, "drawer", version, taken);
      // The third layout: the panel alone, at the window's full height (the Files panel closed), in the full window.
      await sizeWindow(ctx, seams, WINDOW.width, WINDOW.height);
      await setFiles(ctx, false);
      try { await pictureWidth(ctx, o, e, e.key, "full", version, taken); } finally { await setFiles(ctx, true); }
    } catch (err) {
      const why = `${e.key}: ${(err as Error).message.slice(0, 500)}`;
      say(`FAILED ${why}`);
      row.note = `FAILED: ${why.slice(0, 200)}`;
      taken.problems.push(why);
    }
  }

  // Every picture of a panel that opened is there.
  const opened = o.editors.filter((e) => measures.find((m) => m.key === e.key)?.status === "opened");
  for (const name of expectedPictures(opened)) {
    if (!existsSync(join(o.out, name))) taken.problems.push(`missing: ${name}`);
  }
  writeFileSync(join(o.out, "measures.json"), JSON.stringify({ os, window: `${WINDOW.width}x${WINDOW.height}`, rows: measures }, null, 2));
  writeFileSync(join(o.out, "index.md"), indexMarkdown({ when: new Date().toISOString(), ref: o.ref, os, measures, windowSize: `${WINDOW.width}x${WINDOW.height}`, lines: taken.lines, editors: editorRows, problems: taken.problems }));
  writeFileSync(join(o.out, "result.json"), JSON.stringify({ os, problems: taken.problems, pictures: taken.lines.length, expected: expectedPictures(opened).length, notOpened: measures.filter((m) => m.status !== "opened").map((m) => m.key) }, null, 2));
  say(`pictures ${taken.lines.length} of ${expectedPictures(opened).length}; panels that did not open ${measures.filter((m) => m.status !== "opened").length}; problems ${taken.problems.length}`);
  for (const p of taken.problems) say(`PROBLEM ${p}`);
  if (taken.problems.length > 0) fail(`${taken.problems.length} problem(s): ${taken.problems.slice(0, 6).join(" | ").slice(0, 900)}`);
  return `${taken.lines.length} pictures`;
}

export { parseEditors };
