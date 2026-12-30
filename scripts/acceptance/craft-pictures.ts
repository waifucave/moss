// The Craft editors' picture job (lane CE1, `.github/workflows/picture-craft.yml`): MOSS Code from source over a real engine on a runner,
// headless, a coding session's tab with the Files panel open, and for each of the nine editor panels (Documents, Sheets, Slides; Vector,
// PDF, Design, Photo library; Video, Motion) the person's own path to it: the panel opened (its editor, MOSS's own build, comes with
// the plugin), a small real document opened in it. Then the whole MOSS window is pictured (the app's own capture,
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
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { answerOf, callTurn, closeOwnPanel, fail, layerDocs, openOwnPanel, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";
import { dumpFrames, ensureCodingSession, FILES_FOLDER, readPng, toCodingSession } from "./ui-steps";
import { hasCommentAuthor } from "../craft/office-author";
import { LINE, richDocx, richXlsx, titledPptx } from "./craft-fixtures";
import { designRestJson, onePagePdf, paintedPng, smallSvg, solidPng, UNIT_FILE_PICKS } from "./creative-step";
import { smallPng } from "./media-step";
import { pluginDownloadsFolder } from "../../packages/core/src/plugin-downloads/paths";
import { thisPlatform } from "../../packages/core/src/registry/core";
import { mochiFolders } from "./mochi-folder-step";
import { MOCHI_STATES, mochiLook, openMochi, showMochi } from "./mochi-pictures";
import {
  ACCENT_FLAG, ALL_PANELS, UNRELEASED, appearanceProblem, blankPicture, commonestOpaque, contrastRatio, firstFillHex, inkLines, weightProblems, boxColours, DRAWER_WIDTH, expectedPictures, indexMarkdown, nextWindowWidth, outsideHosts, parseEditors, pictureName, pngSize, regionStats, SCHEMES, selectorsOf, systemOfPlatform, themeFollows, toolBarFit, versionOf, WINDOW, widthReached,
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

const DOCS = { documents: "Report.docx", sheets: "Budget.xlsx", slides: "Deck.pptx", vector: "Logo.svg", pdf: "Plan.pdf", design: "Design.json", photoA: "Photo-orange.png", photoB: "Photo-blue.png", photo: "Hill at dawn.png", clip: "Clip.png" } as const;

/** A sun over a hill, 1040 x 586: a picture a person could have. */
const hillAtDawn = (): Uint8Array => paintedPng(1040, 586, (x, y) => {
  if (y > 366 + ((x - 500) / 500) ** 2 * 62) return [112, 129, 108];
  if (Math.hypot(x - 749, y - 238) < 63) return [255, 239, 219];
  const low = Math.min(1, Math.max(0, (y - 270) / 80));
  return [168 + low * 62, 193 + low * 20, 220 - low * 32];
});

/** The small real documents, generated here (no file of the repository's): written into the coding session's folder. */
export function fixtures(): Record<string, Uint8Array> {
  return {
    [DOCS.documents]: richDocx(),
    [DOCS.sheets]: richXlsx(),
    [DOCS.slides]: titledPptx(solidPng(96, 72, [40, 120, 200])),
    [DOCS.vector]: smallSvg("Logo"),
    [DOCS.pdf]: onePagePdf("CRAFT PICTURE"),
    [DOCS.design]: designRestJson("Design"),
    [DOCS.photoA]: solidPng(96, 64, [210, 122, 44]),
    [DOCS.photoB]: solidPng(96, 64, [44, 95, 210]),
    [DOCS.photo]: hillAtDawn(),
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

/** The photo library's question for files its export made (plugins/creative/client/library.ts, `saveMade`). */
const PHOTOS_MADE = "photos-made";
const MADE = "[data-library-made]";
/** What the library says when MOSS ended while exported photos waited: their names, kept by the plugin (host/library.ts `WAITING_FILE`). */
const PHOTOS_LOST = "photos-lost";
const LOST = "[data-library-lost]";
function photosWereLost(ctx: ExampleCtx, plugin: string): void {
  const dir = join(ctx.home, "plugin-data", plugin);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "library-waiting.json"), JSON.stringify({ "the last run's panel": ["Photo-orange.jpg", "Photo-blue.jpg"] }));
}

/** The editor's own export of the photos in the library, each to a file, as its export window makes them: the panel then asks where they go. */
async function photosMade(ctx: ExampleCtx, plugin: string): Promise<void> {
  const asked = await inLayer<string>(ctx, plugin, `(async () => {
    if (window.lightcraft === undefined) return '';
    const run = async (id, params) => JSON.parse(await window.lightcraft.command(id, JSON.stringify(params)));
    const { photos } = await run('catalog.query', { limit: 10 });
    for (const p of photos) await run('app.export', { path: p.fileName.replace(/\\.[^.]*$/, '') + '.jpg', ids: [p.id] });
    return photos.length + ' exported';
  })()`);
  await until("the panel's question for the exported photos", 60_000, async () => ((await inLayer<string>(ctx, plugin, `(document.querySelector('${MADE} p') || {}).textContent || ''`)) === "2 photos are ready." ? true : undefined),
    async () => `${asked ?? "nothing exported"}; the question: ${(await inLayer<string>(ctx, plugin, `(document.querySelector('${MADE}') || {}).textContent || ''`)) ?? "none"}`);
}

/** The cover "Opening your library…", on show for a moment between the editor's start and the library: it stays while the page counts as hidden
 *  (the panel waits for a page that shows before it reads the library), so the page is told so until the pictures are taken. A cover that wasn't
 *  met is said, and nothing fails for it. */
async function photosCover(ctx: ExampleCtx, o: CraftOptions, e: EditorSpec): Promise<string> {
  await closeEditor(ctx, e);
  await sleep(1_000);
  await openOwnPanel(ctx.cdp, e.title);
  const held = await until("the panel's new page", 30_000, async () => (await inLayer<string>(ctx, e.plugin, `(() => {
    if (document.querySelector('[data-creative-panel=lightcraft]') === null) return '';
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    return 'held';
  })()`)) || undefined).catch(() => undefined);
  try {
    const words = held === undefined ? undefined : await until("the cover", 60_000, async () => (await inLayer<string>(ctx, e.plugin, "(document.querySelector('[data-library-restoring]') || {}).textContent || ''")) || undefined).catch(() => undefined);
    if (words === undefined) return "the cover while the library opens wasn't met";
    for (const scheme of SCHEMES) {
      await setScheme(ctx, scheme, e.plugin);
      const png = await capture(ctx), name = pictureName("photos-opening", "column", scheme);
      writeFileSync(join(o.out, name), png);
      printPicture(name, png);
    }
    return `the cover said "${words}"`;
  } finally {
    await inLayer(ctx, e.plugin, "delete document.hidden");
    await waitReady(ctx, e, 5 * 60_000);
  }
}

/** The picture's own pixels in the job's log, on GitHub's runners. */
function printPicture(name: string, png: Uint8Array): void {
  if (process.env.GITHUB_ACTIONS !== "true") return;
  const data = Buffer.from(png).toString("base64");
  console.log(`@@BEGIN craft ${name} ${png.length} ${createHash("sha256").update(png).digest("hex")}`);
  for (let i = 0; i < data.length; i += 3000) console.log(`@@D ${data.slice(i, i + 3000)}`);
  console.log(`@@END craft ${name}`);
}

/** The contrast of the words on each of the question's buttons with what is behind them (WCAG's ratio): a main button whose
 *  words can't be read in one of the two looks is a problem, as it was in dark with a colour name MOSS doesn't give. */
async function cardReadable(ctx: ExampleCtx, plugin: string, card: string): Promise<{ line: string; low: string[] }> {
  const said = await inLayer<string>(ctx, plugin, `(() => {
    const px = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgba = (c) => { px.clearRect(0, 0, 1, 1); px.fillStyle = c; px.fillRect(0, 0, 1, 1); return [...px.getImageData(0, 0, 1, 1).data]; };
    const light = (c) => { const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const card = document.querySelector('${card}');
    if (card === null) return '[]';
    return JSON.stringify([...card.querySelectorAll('p, button')].map((el) => {
      const own = rgba(getComputedStyle(el).backgroundColor), ground = own[3] > 250 ? own : rgba(getComputedStyle(card).backgroundColor);
      const a = light(rgba(getComputedStyle(el).color)), b = light(ground);
      return [el.textContent, Math.round(10 * (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) / 10];
    }));
  })()`);
  const all = JSON.parse(said || "[]") as [string, number][];
  return { line: all.map(([t, r]) => `"${t}" ${r}`).join(", ") || "no question", low: all.length === 0 ? ["no question"] : all.filter(([, r]) => r < 4.5).map(([t, r]) => `"${t}" ${r}`) };
}

/** Closing the panel meanwhile asks; kept open, the press on Save them… puts both into the folder picked, and the question is gone. */
async function photosMadeSaved(ctx: ExampleCtx, e: EditorSpec): Promise<string> {
  const folder = join(ctx.userHome, "photos-made"), picks = join(ctx.root, UNIT_FILE_PICKS);
  mkdirSync(folder, { recursive: true });
  await pressInTree(ctx, "the panel's close mark", `button.cl-panel-tabs__close[aria-label="Close ${e.title}"]`);
  const question = await until("the question before the panel closes", 20_000, async () => {
    for (const d of await treeDocs(ctx.cdp)) {
      const said = String(await ctx.cdp.evaluate(d.session, "(document.querySelector('[data-close-confirm] .cl-confirm__text') || {}).textContent || ''").catch(() => ""));
      if (said !== "") return said;
    }
    return undefined;
  });
  await pressInTree(ctx, "Keep open", "[data-close-confirm] button", "Keep open");
  writeFileSync(picks, `folder=${folder}\n`);
  try {
    await pressInLayer(ctx, e.plugin, "Save them…", `${MADE} button`, "Save them…");
    await until("both photos in the picked folder", 60_000, async () => (readdirSync(folder).filter((f) => f.endsWith(".jpg") && readFileSync(join(folder, f)).length > 100).length === 2 ? true : undefined), async () => `the folder: ${readdirSync(folder).join(", ") || "empty"}`);
    await until("the question gone", 20_000, async () => ((await inLayer<boolean>(ctx, e.plugin, `document.querySelector('${MADE}') === null && document.querySelector('[data-library-photos]') !== null`)) ? true : undefined));
  } finally {
    writeFileSync(picks, "");
  }
  return `closing the panel with two exported photos waiting asked "${question}"; kept open, Save them… wrote ${readdirSync(folder).sort().join(" and ")} into the folder picked`;
}

/** The question a panel with unsaved work asks when it is closed: answered "Close anyway", as a person who is done with it would. */
async function answerCloseQuestion(ctx: ExampleCtx): Promise<boolean> {
  if (await inTreeHas(ctx, "[data-close-confirm]")) { await pressInTree(ctx, "Close anyway", "[data-close-confirm] button", "Close anyway", 5_000).catch(() => undefined); return true; }
  if (await inTreeHas(ctx, "[role=alertdialog].cl-confirm__box")) { await pressInTree(ctx, "Close anyway", "[role=alertdialog].cl-confirm__box button", "=Close anyway", 5_000).catch(() => undefined); return true; }
  return false;
}

async function closeEditor(ctx: ExampleCtx, e: EditorSpec): Promise<void> {
  for (let attempt = 0; attempt < 3 && (await isOpen(ctx, e)); attempt++) {
    await closeOwnPanel(ctx.cdp, e.title, 10_000, `${e.plugin}#${e.panelKey}`).catch(() => undefined);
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
  // Use the visible controls. Hiding an editor after importing media asks whether to discard the
  // current work. The panel's + opens Files alongside it and keeps that work in place.
  await until("the Files panel open", 30_000, async () => {
    if (await inTreeHas(ctx, ".cl-panel__view[data-view=files]:not([hidden])")) return true;
    const tab = "[data-panel-tab=files] button[role=tab]";
    const shortcut = "button.cl-panel-toggle[aria-label=Files]";
    const option = "button[data-panel-option=files]";
    if (await inTreeHas(ctx, shortcut)) await pressInTree(ctx, "the Files toggle", shortcut, undefined, 5_000);
    else if (await inTreeHas(ctx, tab)) await pressInTree(ctx, "the Files tab", tab, undefined, 5_000);
    else if (await inTreeHas(ctx, option)) await pressInTree(ctx, "Files in the tab picker", option, undefined, 5_000);
    else if (await inTreeHas(ctx, "button.cl-panel-tabs__new")) await pressInTree(ctx, "the panel's new tab button", "button.cl-panel-tabs__new", undefined, 5_000);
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

/** The panel's tab in the side panel's tab row in front (a no-op when it is). */
async function frontPanelTab(ctx: ExampleCtx, e: EditorSpec): Promise<void> {
  const tab = `[data-panel-tab="${e.plugin}#${e.panelKey}"] button[role=tab]`;
  if (await inTreeHas(ctx, `${tab}[aria-selected=true]`)) return;
  await pressInTree(ctx, `the ${e.title} tab`, `${tab}[aria-selected=false]`, undefined, 15_000);
  await until(`the ${e.title} tab in front`, 10_000, async () => ((await inTreeHas(ctx, `${tab}[aria-selected=true]`)) ? true : undefined));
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
  vscode: `(() => { const out = (state, why) => JSON.stringify({ state, why }); if (document.querySelector('[data-vscode=frame]')) return out('ready', ''); const st = document.querySelector('[data-vscode]'); const k = st ? st.getAttribute('data-vscode') : ''; if (!st || k === 'loading' || k === 'prime') return out('waiting', k || 'no frame'); return out('failed', (st.textContent || '').trim()); })()`,
  scene: `(() => { const out = (state, why) => JSON.stringify({ state, why }); if (document.querySelector('.moss-scene__bar')) { const h = document.querySelector('.moss-scene__view .moss-scene__hint'); return out('ready', h ? (h.textContent || '').trim() : ''); } const h = document.querySelector('.moss-scene__hint'); return h ? out('failed', (h.textContent || '').trim()) : out('waiting', 'no panel'); })()`,
  preview: `(() => { const out = (state, why) => JSON.stringify({ state, why }); if (document.querySelector('.pv__bar')) return out('ready', ''); const st = document.querySelector('[data-preview=status]'); const t = st ? (st.textContent || '').trim() : ''; if (!st || /Looking for simulators/.test(t)) return out('waiting', t || 'no frame'); return out('ready', t); })()`,
};

/** What a Craft editor panel's first open did: the state it opened in. */
interface CraftOpen { initial: string }

/** A Craft editor's panel opened and its editor ready. The files are MOSS's own build, which the workflow staged into the plugin's
 *  `editors/` folder before the run (its build file's pin), and the panel starts it with no press. */
async function getEditor(ctx: ExampleCtx, e: EditorSpec): Promise<{ source: string; ms: number } & CraftOpen> {
  // The clock starts at the press that opens the panel and stops when its frame answers ready.
  const t0 = Date.now();
  let state = await openPanel(ctx, e);
  say(`${e.key} panel_state_at_open=${state}`);
  const initial = state;
  // A new panel says "download-checking" until it has found its editor's build.
  if (state === "download-checking") state = await until(`the ${e.title} panel's look for its editor`, 30_000, async () => {
    const v = await stateOf(ctx, e);
    return v !== undefined && v !== "download-checking" ? v : undefined;
  });
  if (state === "download-unbundled") throw new DidNotOpen(`MOSS's ${e.title} build isn't staged in plugins/${e.plugin}/editors/ (download-unbundled)`);
  await waitReady(ctx, e, 8 * 60_000);
  const ms = Date.now() - t0;
  say(`${e.key} ready_after_ms=${ms}`);
  return { source: `MOSS's own ${e.app} build (vendor/craft)`, ms, initial };
}

/** Waits for the panel to say ready; a panel that says failed ends the wait with a DidNotOpen carrying its words. */
async function waitReady(ctx: ExampleCtx, e: EditorSpec, ms: number): Promise<void> {
  const s = selectorsOf(e);
  try {
    await until(`the ${e.title} panel ready`, ms, async () => {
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
/** The coding session the job's tools run in (Sheets' style samples are found through its OfficeInspect). */
let sheetsRun: Run | undefined;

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
/** Design's own format: the pictures show the imported .json saved as this and opened. */
const DESIGN_NATIVE = "Design.figcraft";
const FILE_OF: Record<string, string> = { documents: DOCS.documents, sheets: DOCS.sheets, slides: DOCS.slides, vector: DOCS.vector, pdf: DOCS.pdf, design: DOCS.design, photo: DOCS.photo };

/** What the panel's header names now. */
const nameIn = async (ctx: ExampleCtx, e: EditorSpec): Promise<string> => (await inLayer<string>(ctx, e.plugin, `(document.querySelector(${JSON.stringify(`${selectorsOf(e).root} ${selectorsOf(e).name}`)}) || {}).textContent || ''`)) ?? "";

/** Design's new text with no fill on a default page: its document fill and its colour in an export, finished by the first dark
 *  picture (the drawn page colour and the contrast). Evidence only: nothing here is a problem. */
let designNote: { facts: string[]; fill: string | undefined; exported: string | undefined; said: boolean } | undefined;

async function addNote(ctx: ExampleCtx, run: Run, facts: string[]): Promise<void> {
  // node.create with no fill, in the app: the engine gives the text the readable fill its Text tool gives a person's text
  // (readable_text_fills, from the page's stored colour).
  const made = await tool(ctx, run, "CreativeExecute", { app: "design", command: "node.create", params: { type: "text", text: "A note", name: "Note", x: 440, y: 40 } }, true);
  const id = /"id":\s*(\d+)/.exec(made.text)?.[1];
  if (made.isError || id === undefined) {
    facts.push(`new text: not created (${made.text.slice(0, 160)})`);
    return;
  }
  const got = await tool(ctx, run, "CreativeExecute", { app: "design", command: "node.get", params: { id: Number(id), fields: ["fills"] } }, true);
  const fill = firstFillHex(got.text);
  // At 2x the PNG's base64 stays inside the 2000 characters of a tool result the fake model keeps (4x was cut off).
  const out = await tool(ctx, run, "CreativeExecute", { app: "design", command: "file.export", params: { ids: [Number(id)], format: "png", scale: 2 } }, true);
  const data = /"data":\s*"([A-Za-z0-9+/=]+)"/.exec(out.text)?.[1];
  const exported = data === undefined ? undefined : commonestOpaque(Buffer.from(data, "base64"));
  facts.push(`new text "A note" (node.create on the page, no fill): document fill ${fill ?? `unread (${got.text.slice(0, 120)})`}; its colour in a PNG export ${exported ?? `unread (${out.text.slice(0, 120)})`}`);
  designNote = { facts, fill, exported, said: false };
}

/** The commonest colour of the Design panel's body below its bars: the page as drawn. */
async function drawnPage(ctx: ExampleCtx, png: Uint8Array, pngWidth: number, innerWidth: number): Promise<string | undefined> {
  const v = await inTree<string>(ctx, `(() => { const p = document.querySelector('.cl-window__panel'); if (!p) return ''; const r = p.getBoundingClientRect(); return JSON.stringify([r.left, r.top, r.width, r.height]); })()`);
  if (v === undefined || v === "") return undefined;
  const [left, top, w, h] = JSON.parse(v) as [number, number, number, number];
  const k = pngWidth / Math.max(1, innerWidth);
  const below = 48 + 80;
  return boxColours(png, { x: left * k, y: (top + below) * k, w: w * k, h: Math.max(0, h - below) * k }, [], 1).top[0]?.[0];
}

const photoProblems: string[] = [];

/** Photo with the real editor: a changed picture saves as a .psd beside it, the picture's own bytes stay, the .psd opens again and
 *  its copy as a PNG has the change. Throws where one of these is not so. */
async function keepsThePicture(ctx: ExampleCtx, run: Run): Promise<string> {
  const at = (name: string) => join(run.folder, name);
  const before = readFileSync(at(DOCS.photoA));
  const psd = DOCS.photoA.replace(/\.png$/, ".psd"), copy = "Photo-inverted.png";
  await tool(ctx, run, "CreativeOpen", { path: await treePath(ctx, DOCS.photoA), app: "photo", discard: true });
  await tool(ctx, run, "CreativeExecute", { app: "photo", command: "image.adjustments.invert", params: {} });
  const saved = await tool(ctx, run, "CreativeSave", { app: "photo" });
  if (!saved.text.startsWith(`Saved ${psd}`)) fail(`CreativeSave of a changed picture: ${saved.text.slice(0, 200)}`);
  if (!readFileSync(at(DOCS.photoA)).equals(before)) fail(`${DOCS.photoA} was changed by a save`);
  if (readFileSync(at(psd)).toString("latin1", 0, 4) !== "8BPS") fail(`${psd} is no .psd`);
  await tool(ctx, run, "CreativeOpen", { path: await treePath(ctx, psd), app: "photo", discard: true });
  await tool(ctx, run, "CreativeSave", { app: "photo", path: await treePath(ctx, copy) });
  // The picture was one colour, (210, 122, 44): inverted it is (45, 133, 211).
  const colour = commonestOpaque(readFileSync(at(copy)));
  if (colour !== "#2D85D3") fail(`${psd} opened again and copied as a PNG is ${colour}, not #2D85D3`);
  // The same file, read by the command-line program, once the panel shows another: one file is never in two editors.
  const read = "Photo-read.png";
  await tool(ctx, run, "CreativeOpen", { path: await treePath(ctx, DOCS.photoB), app: "photo", discard: true });
  await tool(ctx, run, "PhotoOpen", { path: await treePath(ctx, psd), discard: true });
  await tool(ctx, run, "PhotoSave", { path: await treePath(ctx, read) });
  const second = commonestOpaque(readFileSync(at(read)));
  if (second !== colour) fail(`the command-line program reads ${psd} as ${second}, not ${colour}`);
  return `${DOCS.photoA} stayed as it was; ${psd} was written beside it, opened again and copied as a PNG in the changed colour ${colour}; the command-line program reads the same colour`;
}

/** The memory of MOSS's largest window process now, in MB (this runner runs no other Electron app). */
function largestWindowMB(): number {
  const win = process.platform === "win32";
  const r = win ? spawnSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" }) : spawnSync("ps", ["-A", "-o", "rss=,comm="], { encoding: "utf8" });
  const sizes = (r.stdout ?? "").split("\n").filter((l) => /electron/i.test(l)).map((l) => Number(win ? (l.split('","')[4] ?? "").replace(/\D/g, "") : /^\s*(\d+)/.exec(l)?.[1] ?? 0));
  return Math.round(Math.max(0, ...sizes) / 1024);
}

/** A 24-megapixel photo opened, changed and saved in the panel: the times, the sizes and the memory; the saved copy has the change. */
async function largePhoto(ctx: ExampleCtx, run: Run): Promise<string> {
  const [w, h] = [6000, 4000];
  const name = "Large.png", copy = "Large-inverted.png";
  const colourAt = (x: number, y: number): [number, number, number] => {
    // A soft slope with a grain, as a camera's: a plain fill would pack to nothing.
    const grain = ((x * 7919 + y * 104729) >>> 3) % 9;
    return [40 + Math.floor((x * 180) / w) + grain, 60 + Math.floor((y * 160) / h) + grain, 120 + grain];
  };
  writeFileSync(join(run.folder, name), paintedPng(w, h, colourAt));
  const mb = (file: string): number => Math.round(readFileSync(join(run.folder, file)).length / 1_000_000);
  // When MOSS begins to write (its hidden file beside the document's): what is before is the editor's work, what is after the write's.
  let began = 0;
  const known = new Set(readdirSync(run.folder));
  const watching = setInterval(() => { if (began === 0 && readdirSync(run.folder).some((f) => f.startsWith(".") && !known.has(f))) began = Date.now(); }, 50);
  const answered = { window: 0, panel: 0 };
  const seen: string[] = [];
  /** During a save: the longest MOSS's window and the panel took to answer, and what the panel said, each with its second. Each page is
   *  asked straight: `documents()` waits for the one that is busy. */
  const watched = async <T>(work: () => Promise<T>): Promise<T> => {
    const saysNow = "[...document.querySelectorAll('[data-creative-note]')].filter((e) => getComputedStyle(e).visibility === 'visible').map((e) => e.textContent.trim()).join(' / ')";
    const page = (await treeDocs(ctx.cdp))[0];
    let panel: string | undefined;
    for (const d of await layerDocs(ctx.cdp, "creative")) if ((await ctx.cdp.evaluate(d.session, "document.querySelector('canvas') !== null").catch(() => false)) === true) panel = d.session;
    if (page === undefined || panel === undefined) return work();
    let over = false;
    const start = Date.now();
    const ask = async (which: "window" | "panel", session: string, expr: string): Promise<void> => {
      while (!over) {
        const t = Date.now(), v = await ctx.cdp.evaluate(session, expr).catch(() => undefined), took = Date.now() - t;
        answered[which] = Math.max(answered[which], took);
        if (took > 1_000) seen.push(`${which} busy ${((t - start) / 1000).toFixed(1)} to ${((t - start + took) / 1000).toFixed(1)} s`);
        if (which === "panel" && typeof v === "string" && v !== "" && !seen.some((x) => x.endsWith(`"${v}"`))) seen.push(`${((Date.now() - start) / 1000).toFixed(1)} s "${v}"`);
        await sleep(100);
      }
    };
    const asks = [ask("window", page.session, "document.body.childElementCount"), ask("panel", panel, saysNow)];
    try { return await work(); } finally { over = true; await Promise.all(asks); }
  };
  const timed = async (what: string, input: Record<string, unknown>): Promise<number> => {
    const t = Date.now();
    await tool(ctx, run, what, { app: "photo", ...input });
    return Date.now() - t;
  };
  const before = largestWindowMB();
  try {
  const openMs = await timed("CreativeOpen", { path: await treePath(ctx, name), discard: true });
  const open = largestWindowMB();
  await timed("CreativeExecute", { command: "image.adjustments.invert", params: {} });
  began = 0;
  const saveMs = await timed("CreativeSave", {}), saveWrite = began === 0 ? undefined : Date.now() - began;
  await timed("CreativeSave", { path: await treePath(ctx, copy) });
  const after = largestWindowMB();
  const png = readPng(readFileSync(join(run.folder, copy)));
  if (png.width !== w || png.height !== h) fail(`the saved copy of ${name} is ${png.width}x${png.height}`);
  for (let y = 0; y < h; y += 137) for (let x = 0; x < w; x += 151) {
    const got = png.rows[y]!.subarray(x * png.bpp, x * png.bpp + 3), want = colourAt(x, y).map((c) => 255 - c);
    if (want.some((c, i) => Math.abs(c - got[i]!) > 1)) fail(`pixel ${x},${y} of the saved copy is ${[...got].join(",")}, not ${want.join(",")}`);
  }
  // With a second layer the file is about twice as large: saved in its place, and opened again after another picture.
  const psd = name.replace(".png", ".psd"), one = mb(psd);
  await timed("CreativeExecute", { command: "layer.duplicate", params: {} });
  began = 0;
  const secondMs = await watched(() => timed("CreativeSave", {})), secondWrite = began === 0 ? undefined : Date.now() - began;
  // The person goes on while the file is written: what they change then is unsaved, and what was written is the picture before it.
  await timed("CreativeExecute", { command: "image.adjustments.invert", params: {} });
  began = 0;
  let edited = "";
  const third = timed("CreativeSave", {});
  const during3 = (async () => {
    await until("the write to begin", 150_000, async () => (began === 0 ? undefined : true));
    edited = (await inLayer<string>(ctx, "creative", `(async () => { if (window.photocraft === undefined) return ""; await window.photocraft.execute("image.adjustments.invert", {}); return "colours inverted"; })().catch((e) => "failed " + e)`)) ?? "";
  })();
  await third;
  const inTime = edited !== "";
  await during3;
  await sleep(1_000);
  const unsaved = (await inLayer<boolean>(ctx, "creative", "document.querySelector('[data-creative-dirty]') !== null")) === true;
  if (edited !== "colours inverted" || !unsaved) fail(`an edit during the write: "${edited}", shown as ${unsaved ? "unsaved" : "saved"}`);
  await timed("CreativeSave", {});
  await timed("CreativeOpen", { path: await treePath(ctx, DOCS.photoB) });
  const during = `during that save MOSS's window took at most ${answered.window} ms to answer and the panel ${answered.panel} ms; in order: ${seen.join(" | ") || "nothing"}`;
  const againMs = await timed("CreativeOpen", { path: await treePath(ctx, psd) });
  return `a photo of 24 megapixels (${mb(name)} MB): opened in ${openMs} ms, saved as a .psd of ${one} MB in ${saveMs} ms (the write ${saveWrite ?? "unseen"} ms of it); with a second layer ${mb(psd)} MB, saved in ${secondMs} ms (the write ${secondWrite ?? "unseen"} ms of it) and opened again in ${againMs} ms; the largest window process held ${before} MB before, ${open} MB with it open, ${after} MB after two saves and ${largestWindowMB()} MB at the end; an edit ${inTime ? "while the file was written" : "begun while the file was written, done after it"} stayed unsaved; ${during}`;
  } finally { clearInterval(watching); }
}

/** Opens the editor's small document through the coding session's own tool (as a bot does), and says what the panel then shows. */
async function openDocument(ctx: ExampleCtx, run: Run, e: EditorSpec, facts: string[]): Promise<string> {
  switch (e.open) {
    case "office": {
      const opened = await tool(ctx, run, "OfficeOpen", { path: await treePath(ctx, FILE_OF[e.key]!), app: e.key, discard: true });
      if (!opened.text.startsWith("Opened")) fail(`OfficeOpen: ${opened.text.slice(0, 200)}`);
      break;
    }
    case "creative": {
      if (e.key === "photo") for (const proof of [keepsThePicture, largePhoto]) {
        // A proof that fails is a problem of the run, and the pictures are taken all the same.
        try { facts.push(await proof(ctx, run)); } catch (err) { photoProblems.push(`photo: ${(err as Error).message.slice(0, 400)}`); }
      }
      const opened = await tool(ctx, run, "CreativeOpen", { path: await treePath(ctx, FILE_OF[e.key]!), app: e.key, discard: true });
      if (!opened.text.startsWith("Opened")) fail(`CreativeOpen: ${opened.text.slice(0, 200)}`);
      if (e.key === "photo") {
        const text = await tool(ctx, run, "CreativeExecute", { app: "photo", command: "type.create", params: { text: LINE, x: 60, y: 120, size: 48 } }, true);
        if (text.isError) photoProblems.push(`photo: no text was made: ${text.text.slice(0, 200)}`);
      }
      if (e.key === "design") {
        // A person's new text straight on the default page, for the evidence the dark picture completes (no assertion).
        await addNote(ctx, run, facts);
        // The .json is an import (Design shows an import report for it); the pictures are of a normal open of Design's own
        // format: the import saved as a .figcraft and that file opened.
        const saved = await tool(ctx, run, "CreativeSave", { app: "design", path: await treePath(ctx, DESIGN_NATIVE) });
        if (!saved.text.startsWith("Saved")) fail(`CreativeSave ${DESIGN_NATIVE}: ${saved.text.slice(0, 200)}`);
        const native = await tool(ctx, run, "CreativeOpen", { path: await treePath(ctx, DESIGN_NATIVE), app: "design", discard: true });
        if (!native.text.startsWith("Opened")) fail(`CreativeOpen ${DESIGN_NATIVE}: ${native.text.slice(0, 200)}`);
        facts.push(`opened ${DESIGN_NATIVE}, saved from the imported ${DOCS.design}`);
      }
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
      const item = (JSON.parse(answerOf(seen.text)) as { media?: { item: number }[] }).media?.[0]?.item ?? fail("the editor lists no media after the import");
      await tool(ctx, run, "MediaExecute", { app: "video", command: "file.newSequenceFromClip", params: { items: [item] } });
      return "a clip imported and a sequence made of it";
    }
    case "none": {
      if (e.key === "mochi") {
        return openMochi(ctx, e.plugin);
      }
      if (e.key !== "scene") return "no document of the job's: the panel as it opens";
      // Draw the object-specific marks as well as the viewport tools. This is the picture job's
      // disposable scene. The panel loads the primitives from its own model as it does in a session.
      for (const [kind, x, height] of [["cylinder", -1.35, 0.5], ["sphere", 0, 0.5], ["torus", 1.35, 0.65]] as const) {
        await tool(ctx, run, "scene_add", { kind, position: [x, height, 0] });
      }
      await until("the 3D panel's three objects and visibility buttons", 30_000, () => inLayer<boolean>(ctx, e.plugin, `(() => {
        const rows = [...document.querySelectorAll('.moss-scene__tree [role="treeitem"]')];
        return ["cylinder", "sphere", "torus"].every(name => rows.some(row =>
          row.querySelector('[data-moss-icon="' + name + '"]') && row.querySelector('[data-moss-icon="eye"]')));
      })()`));
      await until("the 3D call in the transcript", 30_000, () => inTree<boolean>(ctx,
        `!!document.querySelector('.cl-conv-tools__summary .cl-conv-tools__icon[data-icon="cube"]')`));
      await pressInLayer(ctx, e.plugin, "Fit to view", ".moss-scene__bar button", "Fit to view");
      return "a cylinder, a sphere and a torus, framed in the 3D panel";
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
  const v = await inTree<string>(ctx, `(() => { if (!document.querySelector('.cl-window')) return ''; const p = document.querySelector('.cl-window__panel'); return JSON.stringify({ inner: [innerWidth, innerHeight], panel: p ? p.getBoundingClientRect().width : 0 }); })()`);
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

/** MOSS's own fills, light and dark, from the plain copy of the theme (docs/brand.md, rule 11). */
const MOSS_FILLS = (() => {
  const r = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "plugins", "moss", "plugins", "base-theme", "tokens.resolved.json"), "utf8")) as Record<Scheme, Record<string, string>>;
  const of = (s: Scheme) => ["color.canvas", "color.surface", "color.raised", "color.control"].map((k) => String(r[s][k]).slice(0, 7).toUpperCase());
  return { light: of("light"), dark: of("dark") };
})();

/** What the editor panel's body (below its header) is drawn in, in a picture: its commonest colours, its blue share, and the share
 *  of MOSS's own fills of this appearance and of the other one (a theme that reached the editor shows its appearance's fills). */
async function editorColours(ctx: ExampleCtx, png: Uint8Array, pngWidth: number, innerWidth: number, scheme: Scheme): Promise<{ line: string; own: number; other: number; blue: number; barsOwn: number }> {
  const v = await inTree<string>(ctx, `(() => { const p = document.querySelector('.cl-window__panel'); if (!p) return ''; const r = p.getBoundingClientRect(); return JSON.stringify([r.left, r.top, r.width, r.height]); })()`);
  if (v === undefined || v === "") return { line: "no panel box", own: 0, other: 1, blue: 0, barsOwn: 0 };
  const [left, top, w, h] = JSON.parse(v) as [number, number, number, number];
  const k = pngWidth / Math.max(1, innerWidth);
  const HEADER = 48;
  const other: Scheme = scheme === "dark" ? "light" : "dark";
  const c = boxColours(png, { x: left * k, y: (top + HEADER) * k, w: w * k, h: Math.max(0, h - HEADER) * k }, [...MOSS_FILLS[scheme], ...MOSS_FILLS[other]]);
  const sum = (hs: string[]) => Math.round(hs.reduce((n, x) => n + (c.watched[x] ?? 0), 0) * 1000) / 1000;
  // The blue share leaves out MOSS's own panel header rows (PANEL_HEADER_ROWS), as every accent measure does, for every editor.
  const below = HEADER + PANEL_HEADER_ROWS;
  const blue = boxColours(png, { x: left * k, y: (top + below) * k, w: w * k, h: Math.max(0, h - below) * k }).blue;
  // The body in five bands from the top (the editor's bars, then its sheet): each band's three commonest colours.
  const bodyH = Math.max(0, h - HEADER) / 5;
  const bands = [0, 1, 2, 3, 4].map((i) => { const b = boxColours(png, { x: left * k, y: (top + HEADER + i * bodyH) * k, w: w * k, h: bodyH * k }, [], 3); return `${b.top.map(([x, n]) => `${x} ${n}`).join(" ")} (hued: ${b.tinted.slice(0, 3).map(([x, n]) => `${x} ${n}`).join(" ") || "none"})`; });
  // Twenty strips top to bottom, each strip's commonest colour: where in the body each fill sits.
  const stripH = Math.max(0, h - HEADER) / 20;
  const strips = Array.from({ length: 20 }, (_, i) => { const t = boxColours(png, { x: left * k, y: (top + HEADER + i * stripH) * k, w: w * k, h: stripH * k }, [], 1).top[0]; return t === undefined ? "-" : `${t[0]}@${Math.round(t[1] * 100)}`; });
  const line = `strips ${Math.round(stripH)}px: ${strips.join(" ")}; top ${c.top.map(([x, n]) => `${x} ${n}`).join(", ")}; blue ${blue} (${c.blue} with MOSS's header rows); MOSS ${scheme} fills ${sum(MOSS_FILLS[scheme])}, MOSS ${other} fills ${sum(MOSS_FILLS[other])}; bands ${bands.map((x, i) => `${i + 1}: ${x}`).join(" | ")}`;
  // The editor's bars: the toolbar row and the formula bar, the body's first 80 px above the grid of cells.
  const bars = boxColours(png, { x: left * k, y: (top + HEADER) * k, w: w * k, h: 80 * k }, MOSS_FILLS[scheme]);
  const barsOwn = Math.round(MOSS_FILLS[scheme].reduce((n, x) => n + (bars.watched[x] ?? 0), 0) * 1000) / 1000;
  return { line: `${line}; bars in MOSS ${scheme} fills ${barsOwn}`, own: sum(MOSS_FILLS[scheme]), other: sum(MOSS_FILLS[other]), blue, barsOwn };
}

/** Route B: each button of MOSS's toolbar over the sheet pressed, and whether the editor refused it (the toolbar's alert). */
/** The Sheets file as opened, before any press: no unsaved dot, no Save as… offer, and the editor's interface state (its
 *  active cell and the first row and column it shows) as it says it. */
async function untouched(ctx: ExampleCtx, run: Run, plugin: string): Promise<string[]> {
  const problems: string[] = [];
  const dirty = (await inLayer<boolean>(ctx, plugin, `!!document.querySelector('[data-office-panel=gridcraft] [data-office-dirty]')`)) === true;
  const offer = (await inLayer<boolean>(ctx, plugin, `!!document.querySelector('[data-office-panel=gridcraft] [data-office-saveas-offer]')`)) === true;
  const ui = (await tool(ctx, run, "OfficeInspect", { app: "sheets", what: "ui" }, true)).text;
  let state: { scroll?: unknown; documents?: { dirty?: unknown }[] } = {};
  try { state = JSON.parse(answerOf(ui)) as typeof state; } catch { /* said below */ }
  const scroll = Array.isArray(state.scroll) ? (state.scroll as unknown[]).slice(0, 2).join(",") : "unread";
  const editorDirty = (state.documents ?? []).some((d) => d.dirty === true);
  say(`sheets untouched: unsaved_dot=${dirty} saveas_offer=${offer} editor_dirty=${editorDirty} scroll=${scroll} (0,0: the sheet shown from A1)`);
  if (dirty) problems.push("the file as opened shows the unsaved dot");
  if (offer) problems.push("the file as opened offers Save as…");
  if (editorDirty) problems.push("the editor counts the file as opened as changed");
  if (scroll !== "0,0") problems.push(`the file as opened is not shown from A1 (the editor's scroll is ${scroll})`);
  return problems;
}

/** The editors in the Quiet style: the buttons of the strip over the canvas, from the left. */
const STRIPS: Partial<Record<string, { kind: "creative" | "office" | "media"; buttons: string; chrome?: string }>> = {
  design: { kind: "creative", buttons: "Layers,name,Undo,All options,Share", chrome: "none" },
  pdf: { kind: "creative", buttons: "Pages,name,Undo,All options,Share" },
  vector: { kind: "creative", buttons: "Layers,name,Undo,All options,Share" },
  photos: { kind: "creative", buttons: "Library,name,Undo,All options,Share" },
  documents: { kind: "office", buttons: "Outline,name,Undo,All options,Share" },
  sheets: { kind: "office", buttons: "Sheets,name,Undo,All options,Share", chrome: "none" },
  slides: { kind: "office", buttons: "Slides,name,Undo,All options,Present" },
  video: { kind: "media", buttons: "Media,name,Undo,All options,Export" },
  motion: { kind: "media", buttons: "Media,name,Undo,All options,Export" },
};

/** The panel's view in the window (CSS pixels), where the panel stack puts it; undefined when it is not there. */
async function viewRect(ctx: ExampleCtx, e: EditorSpec): Promise<(Rect & { viewportWidth: number }) | undefined> {
  const v = await inTree<string>(ctx, `(() => { const v = document.querySelector(${JSON.stringify(selectorsOf(e).view)}); if (!v) return ''; const r = v.getBoundingClientRect(); return JSON.stringify({ x: r.x, y: r.y, width: r.width, height: r.height, viewportWidth: innerWidth }); })()`);
  return v === undefined ? undefined : (JSON.parse(v) as Rect & { viewportWidth: number });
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

/** Keep the acceptance fixture as it stands. Do not select another tab or edit the document
 *  for the picture: some rows deliberately open a second file in a background editor. */
export async function pictureOpenEditor(ctx: ExampleCtx, key: string): Promise<void> {
  const out = process.env.MOSS_ACCEPT_RENDERS;
  if (!out) return;
  const panel = [...ALL_PANELS, ...UNRELEASED].find((e) => e.key === key) ?? fail(`unknown editor ${key}`);
  const file = (scheme: Scheme) => join(out, `editor-${key}-${scheme}.png`);
  if (SCHEMES.every((scheme) => existsSync(file(scheme)))) return;
  if (!(await inTreeHas(ctx, `[data-panel-tab="${panel.plugin}#${panel.panelKey}"] [role=tab][aria-selected=true]`))) return;
  mkdirSync(out, { recursive: true });
  const hashes = new Set<string>();
  try {
    for (const scheme of SCHEMES) {
      await setScheme(ctx, scheme, panel.plugin);
      const rect = await viewRect(ctx, panel);
      if (!rect || rect.width <= 0 || rect.height <= 0) return fail(`${key} has no visible panel in ${scheme}`);
      const png = await capture(ctx);
      writeFileSync(file(scheme), png);
      const size = pngSize(png) ?? fail(`${key} ${scheme} did not return a PNG`);
      const blank = blankPicture(png);
      if (blank.blank) fail(`${key} ${scheme}: ${blank.reason}`);
      hashes.add(sha(png));
      // The tree also has small child frames. Scale from the document that owns this
      // rectangle, never from whichever frame answered first.
      const scale = size.width / rect.viewportWidth;
      const body = regionStats(png, bodyOf(rect), scale);
      const strip = regionStats(png, stripOf(rect), scale);
      if (!body.pixels) fail(`${key} ${scheme} has no editor pixels: ${JSON.stringify({ rect, size, scale })}`);
      say(`${key} ${scheme}: body lightness ${body.lightness.toFixed(3)}, top strip saturated ${(100 * strip.saturated).toFixed(2)}%`);
    }
    if (hashes.size !== SCHEMES.length) fail(`${key} returned identical light and dark pictures`);
  } finally {
    ctx.setAppearance?.("system");
  }
}

// ---- the job ----

interface Taken { lines: PictureLine[]; problems: string[] }

/** What one panel's pictures said of its look: the lightness of its region and the saturated share of its top strip, per appearance. */
type Looks = Partial<Record<Scheme, { lightness: number; accent: number }>>;

/** MOSS's own panel header rows (title, file name and its buttons, the status line), in CSS px below the panel's view: MOSS's, not the
 *  editor's. Every look measure starts below them, the same for every editor: their light text over a dark fill is drawn with sub-pixel
 *  anti-aliasing, whose coloured fringes would count as the editor's accent or blue. */
const PANEL_HEADER_ROWS = 96;

/** The panel's body: its view below the panel's own header rows, which are MOSS's. */
const bodyOf = (r: Rect): Rect => ({ x: r.x, y: r.y + PANEL_HEADER_ROWS, width: r.width, height: Math.max(0, r.height - PANEL_HEADER_ROWS) });

/** The editor frame's top strip as the job measures it: below the panel's own header rows (title, file name and its buttons) and as tall as an editor's toolbars. */
const stripOf = (r: Rect): Rect => ({ x: r.x, y: r.y + PANEL_HEADER_ROWS, width: r.width, height: Math.max(0, Math.min(150, r.height - PANEL_HEADER_ROWS)) });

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

/** Check the pseudo-elements in the running workbench. A selected theme alone won't
 * catch an invalid font or a file type that silently fell back to the editor default. */
async function workbenchIcons(ctx: ExampleCtx, scheme: Scheme, opening = false) {
  let why = "the workbench has no visible controls";
  const found = await until("MOSS Editor icon fonts on screen", 20_000, async () => {
    for (const d of await ctx.cdp.documents()) {
      if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/.test(d.url)) continue;
      const result = await ctx.cdp.evaluate(d.session, `(() => {
        const workbench = document.querySelector('.monaco-workbench');
        if (!workbench) return '';
        const theme = workbench.classList.contains('vs-dark') ? 'dark' : workbench.classList.contains('vs') ? 'light' : 'loading';
        const shown = selector => [...document.querySelectorAll(selector)].filter(n => n.getBoundingClientRect().width > 0);
        const themed = (n, family) => {
          const s = getComputedStyle(n, '::before');
          const value = s.content.replace(/^["']|["']$/g, '').codePointAt(0);
          return s.fontFamily.includes(family) && value >= 0xe000 && value <= 0xf8ff;
        };
        const fonts = [...document.fonts].filter(f => f.family.includes('moss-controls') && f.status === 'loaded');
        const controls = shown('.codicon').filter(n => themed(n, 'pi-moss-controls')).length;
        const files = shown('.show-file-icons .file-icon');
        return JSON.stringify({ theme, fonts: fonts.length, controls, files: files.length, themedFiles: files.filter(n => themed(n, 'moss-controls')).length });
      })()`).catch(() => undefined);
      if (typeof result !== "string" || !result) continue;
      const facts = JSON.parse(result);
      why = result;
      if (facts.theme === scheme && facts.fonts > 0 && facts.controls > 0 && facts.files === facts.themedFiles &&
          (!opening || (facts.files > 0 && facts.fonts >= 2))) return d.session;
    }
    return undefined;
  }).catch(() => undefined);
  return { found, why };
}

/** The panel fills the room right of the sidebar, or stands beside the conversation again (MOSS's own button). */
async function fillWindow(ctx: ExampleCtx, on: boolean): Promise<void> {
  const is = () => inTreeHas(ctx, "[data-panel-full]");
  if ((await is()) === on) return;
  await pressInTree(ctx, "the button that fills the window with the panel", "[data-panel-expand]");
  await until(`the panel ${on ? "at its full size" : "beside the conversation"}`, 10_000, async () => ((await is()) === on ? true : undefined));
}

/** One layout of one panel (an editor's or the Files panel alone), both appearances: the pictures saved, each checked, and read for lightness and accent. */
async function pictureWidth(ctx: ExampleCtx, o: CraftOptions, panel: EditorSpec | undefined, name0: string, width: Width, version: string, into: Taken): Promise<Looks> {
  const shas: string[] = [];
  const looks: Looks = {};
  for (const scheme of SCHEMES) {
    const name = pictureName(name0, width, scheme);
    try {
      await setScheme(ctx, scheme, panel?.plugin);
      const plugin = panel?.plugin;
      if (panel?.ready === "mochi" && plugin !== undefined) {
        const { line, problems } = await mochiLook(ctx, plugin, scheme);
        say(`${name} Mochi Maker ${line}`);
        for (const p of problems) into.problems.push(`${name}: ${p}`);
      }
      if (panel?.ready === "vscode") {
        const icons = await workbenchIcons(ctx, scheme);
        say(`${name} MOSS editor icons ${icons.why}`);
        if (!icons.found) into.problems.push(`${name}: MOSS Editor didn't show the ${scheme} icons, ${icons.why}`);
        else if (width === "column" && scheme === "light") {
          const { editorInkCheck } = await import("./editor-icon-ink");
          const ink = await ctx.cdp.evaluate(icons.found, editorInkCheck())
            .then(r => r as { count: number; worst: number; changed: [string, number][] })
            .catch(() => undefined);
          if (!ink?.count) into.problems.push(`${name}: could not compare the workbench font with the kit`);
          else {
            say(`${name} measured ${ink.count} editor drawings, largest difference in ink ${(100 * ink.worst).toFixed(2)}%`);
            if (ink.changed.length) into.problems.push(`${name}: ${ink.changed.length} changed drawings ${JSON.stringify(ink.changed.slice(0, 12))}`);
          }
        }
      }
      const strip = panel === undefined ? undefined : STRIPS[panel.key];
      if (panel !== undefined && strip !== undefined && plugin !== undefined) {
        const bar = await until(`${name0}'s strip over its canvas in ${scheme}`, 20_000, async () => {
          const result = await inLayer<string>(ctx, plugin, `(() => {
            const p = document.querySelector('[data-${strip.kind}-panel=${panel.app}]');
            const t = p?.querySelector('[data-${strip.kind}-${strip.kind === "creative" ? "toolbar" : "strip"}]');
            const c = p?.querySelector('canvas');
            if (!t || !c || c.dataset.mossAppearance !== '${scheme}') return '';
            const buttons = [...t.querySelectorAll('button')];
            const undo = /^mac/i.test(navigator.userAgentData?.platform || navigator.platform) ? '⌘Z' : 'Ctrl+Z';
            return JSON.stringify({ headers: p.querySelectorAll('header').length, chrome: c.dataset.chrome,
              buttons: buttons.map(b => b.getAttribute('aria-label') || (b.hasAttribute('data-quiet-file') ? 'name' : b.textContent)).join(','),
              fits: t.scrollWidth <= t.clientWidth && new Set(buttons.map(b => Math.round(b.getBoundingClientRect().top))).size === 1,
              fills: Math.abs(c.getBoundingClientRect().height - p.getBoundingClientRect().height) < 1,
              undo: buttons.some(b => b.title.includes('(' + undo + ')')) });
          })()`);
          return result || undefined;
        });
        say(`${name} strip ${bar}`);
        const b = JSON.parse(bar);
        if (b.headers !== 1 || (strip.chrome !== undefined && b.chrome !== strip.chrome) || b.buttons !== strip.buttons || !b.fits || !b.fills || !b.undo) into.problems.push(`${name}: strip ${bar}`);
      }
      if ((name0 === PHOTOS_MADE || name0 === PHOTOS_LOST) && plugin !== undefined) {
        const { line, low } = await cardReadable(ctx, plugin, name0 === PHOTOS_MADE ? MADE : LOST);
        say(`${name} the question's contrast ${line}`);
        if (low.length > 0) into.problems.push(`${name}: words of the question that can't be read well: ${low.join(", ")}`);
      }
      // Sheets' editor is told MOSS's look with each change (its theme message): the appearance it was last sent follows the switch.
      if (panel?.key === "sheets" && plugin !== undefined) {
        const sent = await until(`Sheets' editor told the ${scheme} appearance`, 20_000, async () => {
          const v = await inLayer<string>(ctx, plugin, `(document.querySelector('[data-office-panel=gridcraft] canvas') || { getAttribute: () => '' }).getAttribute('data-moss-appearance') || ''`);
          return v === scheme ? v : undefined;
        }).catch(() => undefined);
        say(`sheets editor_appearance_sent=${sent ?? "not " + scheme} (what MOSS sent; the colours below are what was drawn)`);
        if (sent === undefined) into.problems.push(`${name}: Sheets' editor was not told the ${scheme} appearance within 20 s of the switch`);
      }
      const l = await readLayout(ctx);
      const rect = panel === undefined ? undefined : await viewRect(ctx, panel);
      const png = await capture(ctx);
      writeFileSync(join(o.out, name), png);
      // The named fixtures only, as in the other desktop picture jobs. Keep both appearances with
      // their original pixels even if a different panel fails after this one has been photographed.
      if ((width === "column" || name0 === PHOTOS_MADE || name0 === PHOTOS_LOST) && /^[a-z0-9-]+-(460|column|full)-(light|dark)\.png$/.test(name)) printPicture(name, png);
      const size = pngSize(png);
      const blank = size === undefined ? { blank: true, reason: "not a PNG" } : blankPicture(png);
      shas.push(sha(png));
      into.lines.push({ file: name, panel: name0, width: width === "drawer" ? String(DRAWER_WIDTH) : width, scheme, version, panelWidth: Math.round(l.panel), window: `${l.inner[0]}x${l.inner[1]}`, size: size === undefined ? "?" : `${size.width}x${size.height}` });
      say(`${name}: ${blank.reason}; panel ${Math.round(l.panel)}px; window ${l.inner.join("x")}`);
      if (blank.blank) into.problems.push(`${name} is blank (${blank.reason})`);
      // The appearance the picture was taken for, read from MOSS's own window (not the panel): its left column, else its top bar.
      if (size !== undefined) {
        const shell = await shellRect(ctx);
        if (shell === undefined) into.problems.push(`${name}: MOSS's left column and top bar are not in the window, so its appearance can't be read`);
        else {
          const lightness = regionStats(png, shell.rect, size.width / l.inner[0]).lightness;
          say(`${name}: MOSS's ${shell.what} lightness ${lightness.toFixed(3)} (asked ${scheme})`);
          const wrong = appearanceProblem(name, scheme, lightness);
          if (wrong !== undefined) into.problems.push(wrong);
        }
      }
      if (rect !== undefined && size !== undefined && width === "column") {
        const scale = size.width / l.inner[0];
        const code = panel === undefined ? [] : await codeTextOf(ctx, panel, rect);
        const whole = regionStats(png, bodyOf(rect), scale, code);
        const strip = regionStats(png, stripOf(rect), scale, code);
        looks[scheme] = { lightness: whole.lightness, accent: strip.saturated };
        if (panel?.ready === "vscode" && appearanceProblem(name, scheme, whole.lightness)) {
          into.problems.push(`${name}: the editor behind the icons didn't switch to ${scheme} (lightness ${whole.lightness.toFixed(3)})`);
        }
        say(`${name}: the panel's body ${Math.round(rect.width)}x${Math.round(rect.height - 96)} lightness ${whole.lightness.toFixed(3)}; top strip saturated ${(strip.saturated * 100).toFixed(2)}%`);
        // Photo library's own surfaces (panels, canvas surround, filmstrip) are light in the light appearance, as MOSS's are.
        if (panel?.key === "photos" && scheme === "light" && whole.lightness < 0.6) into.problems.push(`${name}: Photo library's body is dark in the light theme (lightness ${whole.lightness.toFixed(3)})`);
      }
      if (panel?.key === "design" && size !== undefined) {
        // The bottom tool bar sits inside the panel at every width, its last control inside the bar (none cut off at its edge).
        if (rect === undefined) into.problems.push(`${name}: the panel's view is not in the window, so Design's tool bar can't be placed`);
        else {
          const k = size.width / l.inner[0];
          const bar = toolBarFit(png, { x: rect.x * k, y: rect.y * k, w: rect.width * k, h: rect.height * k }, k);
          say(`${name} tool bar: ${bar.why} (its fill ${bar.fill})`);
          if (!bar.fits) into.problems.push(`${name}: Design's tool bar doesn't fit its panel: ${bar.why}`);
          // The page is the document's own (like the Sheets grid of cells) and nothing is docked beside it: the look is judged on the bar.
          if (!MOSS_FILLS[scheme].includes(bar.fill)) into.problems.push(`${name}: Design's tool bar isn't in a MOSS ${scheme} fill (${bar.fill})`);
        }
        const drawn = await editorColours(ctx, png, size.width, l.inner[0], scheme);
        say(`${name} drawn: ${drawn.line}`);
        // The fixture is neutral with a red rectangle. It contains no blue artwork.
        if (drawn.blue > 0.001) into.problems.push(`${name}: ${drawn.blue} of Design is blue`);
        if (scheme === "dark" && designNote !== undefined && !designNote.said) {
          designNote.said = true;
          const page = await drawnPage(ctx, png, size.width, l.inner[0]);
          // The contrast of the text's drawn ink (its commonest opaque colour in the export) on the page as the picture shows it.
          const ink = designNote.exported;
          const ratio = ink !== undefined && page !== undefined ? `${contrastRatio(ink, page)}:1` : "unread";
          const line = `${name}: the new text's ink ${ink ?? "unread"} (document fill ${designNote.fill ?? "unread"}) on the drawn page ${page ?? "unread"}: contrast ${ratio}`;
          say(`evidence ${line}`);
          designNote.facts.push(line);
        }
      }
      if ((panel?.key === "vector" || panel?.key === "pdf") && size !== undefined) {
        // MOSS's look is neutral: no saturated blue in the editor's body (its chrome, selection and links included).
        // PDF's fixture is monochrome text, so blue there is the editor's own; Vector's fixture is a coloured
        // drawing (the file's own artwork, like Design's page), so its blue is printed, not judged.
        const drawn = await editorColours(ctx, png, size.width, l.inner[0], scheme);
        say(`${name} drawn: ${drawn.line}`);
        if (panel.key === "pdf" && drawn.blue > 0.001) into.problems.push(`${name}: ${drawn.blue} of ${panel.title} is blue`);
      }
      if (panel?.key === "sheets" && size !== undefined) {
        const drawn = await editorColours(ctx, png, size.width, l.inner[0], scheme);
        say(`${name} drawn: ${drawn.line}`);
        // MOSS's look reached the editor: its body is drawn in this appearance's fills, the grid of cells included (in dark a cell with no
        // colour of its own lies on the dark ground). At full height the fixture's own coloured cells are a larger share: there the fills
        // are printed, not judged.
        const barsWrong = drawn.barsOwn < 0.6;
        const bodyWrong = drawn.own + drawn.other < 0.85 || drawn.own < 0.6 || drawn.other > 0.15;
        if (width !== "full" && (barsWrong || bodyWrong)) into.problems.push(`${name}: the Sheets panel is not drawn in MOSS's ${scheme} fills (${drawn.own} of its body, ${drawn.other} in the other appearance's; its bars ${drawn.barsOwn})`);
        if (drawn.blue > 0.001) into.problems.push(`${name}: ${drawn.blue} of the Sheets panel's body is blue`);
        // The DRAWN weight and slant of the style samples (A9 to A12: the same words regular, bold, italic, bold italic), read from the
        // picture's ink, not from any toggle. The full-height layout shows all twelve rows.
        if (width === "full") {
          const strip = await sampleStrip(ctx, panel, l.inner);
          if (typeof strip === "string") into.problems.push(`${name}: the style samples can't be placed (${strip})`);
          else {
            const lines = inkLines(png, strip, size.width / l.inner[0]);
            say(`${name} style lines: ${lines.map((x) => `${x.top.toFixed(0)}-${x.bottom.toFixed(0)} ink ${x.ink.toFixed(1)} slant ${x.lean.toFixed(3)}`).join(" | ")}`);
            for (const p of weightProblems(lines)) into.problems.push(`${name}: ${p}`);
          }
        }
      }
    } catch (err) {
      into.problems.push(`${name}: ${(err as Error).message.slice(0, 300)}`);
    }
  }
  if (shas.length === 2 && shas[0] === shas[1]) into.problems.push(`${pictureName(name0, width, "light")} and ${pictureName(name0, width, "dark")} are the same bytes: the appearance did not change what was drawn`);
  return looks;
}

/** Where MOSS's own window shows its appearance: the left column when it is open, else the top bar (CSS pixels, a few pixels inside). */
async function shellRect(ctx: ExampleCtx): Promise<{ what: string; rect: Rect } | undefined> {
  const v = await inTree<string>(ctx, `(() => { for (const [what, sel] of [["left column", ".cl-window__sidebar"], ["top bar", ".cl-window__bar"]]) { const el = document.querySelector(sel); if (!el) continue; const r = el.getBoundingClientRect(); if (r.width > 40 && r.height > 20) return JSON.stringify({ what, rect: { x: r.x + 4, y: r.y + 4, width: r.width - 8, height: r.height - 8 } }); } return ''; })()`);
  return v === undefined || v === "" ? undefined : (JSON.parse(v) as { what: string; rect: Rect });
}

/** How much of the grid's foot the bar of tools and the row of sheets cover (vendor/craft/quiet/moss_quiet.rs), CSS px. */
const OVER_THE_GRID = 130;

/** Where Sheets' style samples are in the window (CSS pixels): column A of the grid, from the editor's own grid rect (OfficeInspect
 *  `ui`, in its canvas's points) placed by its canvas in the panel's frame and that frame in the window. A string says why not. */
async function sampleStrip(ctx: ExampleCtx, panel: EditorSpec, inner: [number, number]): Promise<Rect | string> {
  if (sheetsRun === undefined) return "no coding session";
  const ui = (await tool(ctx, sheetsRun, "OfficeInspect", { app: "sheets", what: "ui" }, true)).text;
  let grid: unknown;
  try { grid = (JSON.parse(answerOf(ui)) as { grid?: unknown }).grid; } catch { return "the editor's interface state is not JSON"; }
  if (!Array.isArray(grid) || grid.length !== 4) return "the editor gave no grid rect";
  const [gl, gt, , gh] = grid as number[];
  const v = await inLayer<string>(ctx, panel.plugin, `(() => { const c = document.querySelector('[data-office-panel=gridcraft] canvas'); if (!c) return ''; const r = c.getBoundingClientRect(); return JSON.stringify({ x: r.x, y: r.y, vw: innerWidth, vh: innerHeight }); })()`);
  if (v === undefined) return "the editor's canvas is not in the panel";
  const c = JSON.parse(v) as { x: number; y: number; vw: number; vh: number };
  const view = await viewRect(ctx, panel);
  // The panel's frame is its view's box, or the part of it under the view's own header row (same width, bottom-aligned),
  // or (when the plugin's page fills the window) the window itself.
  const near = (a: number, b: number) => Math.abs(a - b) <= 2;
  const off =
    view !== undefined && near(c.vw, view.width) && c.vh <= view.height + 2
      ? { x: view.x, y: view.y + Math.max(0, view.height - c.vh) }
      : near(c.vw, inner[0]) && near(c.vh, inner[1])
        ? { x: 0, y: 0 }
        : undefined;
  say(`sample strip: frame ${c.vw}x${c.vh}, view ${view === undefined ? "none" : `${view.x},${view.y} ${view.width}x${view.height}`}, window ${inner[0]}x${inner[1]}, canvas at ${c.x},${c.y}, grid ${gl},${gt} h${gh}`);
  if (off === undefined) return `the panel's frame (${c.vw}x${c.vh}) is neither its view nor the window`;
  // The bar of tools and the row of sheets lie over the grid's last rows: their marks and words are no sample.
  return { x: off.x + c.x + gl! + 4, y: off.y + c.y + gt!, width: 110, height: gh! - OVER_THE_GRID };
}

/** The Files tab closed, or open again in front of the side panel. Only the tab in front shows its close mark, so it is brought there first, as a
 *  person does (`closeOwnPanel`). */
async function setFiles(ctx: ExampleCtx, open: boolean): Promise<void> {
  if (open) await filesPanelOpen(ctx);
  else {
    await closeOwnPanel(ctx.cdp, "Files", 30_000, "files");
    await until("the Files panel closed", 30_000, async () => ((await inTreeHas(ctx, "[data-panel-tab=files]")) ? undefined : true));
  }
  await sleep(1_000);
}

/** The manifest's pinned download title for a panel (`WordCraft 0.21.0 (word processor)`); for a plugin with none, its own version. */
function pinnedTitle(e: EditorSpec): string {
  if (e.key === "design" || e.key === "sheets" || e.key === "photo") {
    const build = JSON.parse(readFileSync(join(REPO, "plugins", e.plugin, "editors", `${e.app}-web`, "moss-editor.json"), "utf8"));
    return `${e.title} ${build.version}`;
  }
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

/** The open document belongs to the coding tab. Ask the bot, in its own session,
 *  to sign a comment through Office, then check the name in the saved document too. */
async function pictureAuthor(ctx: ExampleCtx, seams: CraftSeams, run: Run, out: string, app: "documents" | "sheets"): Promise<string> {
  const { bots } = await ctx.rpc.request<{ bots: { id: string; mainSession: string; name: string | { en: string } }[] }>("bot.list", {});
  const bot = bots.find(b => b.id === "alpha") ?? fail("No default bot for the comment");
  const name = typeof bot.name === "string" ? bot.name : bot.name.en;
  if (!name || name === bot.id) fail("The comment needs a display name distinct from the bot id");
  const file = DOCS[app];
  const path = await treePath(ctx, file);
  const writer = { ...run, session: bot.mainSession };
  const act = (command: string, params: Record<string, unknown>) => tool(ctx, writer, "OfficeExecute", { app, command, path, params });
  const doc = app === "documents";
  const text = doc ? "Which plan grew the most?" : "Does this total include tax?";
  await sizeWindow(ctx, seams, 1512, 949);
  if (doc) await act("select.text", { text: "Subscriptions up 18 percent" });
  await act("review.newComment", doc ? { text } : { text, cell: "D7" });
  if (doc) await act("view.commentsPane", { value: true });
  else await act("review.showComments", { on: true });
  const hashes = new Set<string>();
  for (const scheme of SCHEMES) {
    await setScheme(ctx, scheme, "office");
    const png = await capture(ctx);
    const shot = `${app}-author-${scheme}.png`;
    writeFileSync(join(out, shot), png);
    const size = pngSize(png) ?? fail(`${shot}: no image`);
    const blank = blankPicture(png);
    if (blank.blank) fail(`${shot}: ${blank.reason}`);
    hashes.add(sha(png));
    say(`${shot}: ${size.width}x${size.height}`);
  }
  if (hashes.size !== SCHEMES.length) fail(`${app}: identical comment pictures`);
  await tool(ctx, run, "OfficeSave", { app });
  if (!hasCommentAuthor(readFileSync(join(run.folder, file)), name, text)) fail(`${app}: the saved comment lacks the bot's display name`);
  return `${file} saved the comment as ${name} (bot id ${bot.id})`;
}

export async function craftPictures(ctx: ExampleCtx, seams: CraftSeams, o: CraftOptions): Promise<string> {
  mkdirSync(o.out, { recursive: true });
  const os = systemOfPlatform();
  const taken: Taken = { lines: [], problems: [] };
  const editorRows: { key: string; title: string; version: string; source: string; note: string }[] = [];
  const measures: Measure[] = [];
  const run = await codingTab(ctx);
  sheetsRun = run;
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
      if (e.key === "photos") photosWereLost(ctx, e.plugin);
      // (a) the first open: from the press that opens the panel to its frame answering ready.
      try {
        if (e.ready === "craft") {
          const got = await getEditor(ctx, e);
          row.source = got.source;
          m.firstMs = got.ms;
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
      m.firstIncludes = fetched.length > 0 ? `the engine's download of ${fetched.join(", ")} (no press: the panel fetched it itself)` : "a start only (nothing to download)";
      m.network = fetched.length > 0 || hosts.length > 0 ? "yes" : "no";
      m.networkWhat = [fetched.length > 0 ? `the engine downloaded ${fetched.join(", ")}` : "", hosts.length > 0 ? `the page asked ${hosts.join(", ")}` : ""].filter((x) => x !== "").join("; ");
      m.asked = newCards.length > 0 ? "yes" : "no";
      m.askedWhat = newCards.length > 0 ? `${newCards.length} card(s)` : "";
      // The second open, warm.
      try { m.warmMs = await warmOpen(ctx, e); say(`${e.key} warm_ms=${m.warmMs}`); } catch (err) { m.reason = `${m.reason}${m.reason === "" ? "" : "; "}the warm open: ${(err as Error).message.slice(0, 160)}`; await openPanel(ctx, e).catch(() => undefined); }
      const doc = await openDocument(ctx, run, e, m.facts);
      taken.problems.push(...photoProblems.splice(0));
      for (const f of m.facts) say(`${e.key} fact: ${f}`);
      row.note = `${row.note}; ${doc}`;
      if (doc.startsWith("NOT SHOWN")) taken.problems.push(`${e.key}: ${doc}`);
      if (e.ready === "vscode") {
        // On a warm open, the panel's "ready" means only that it has requested a page.
        // Require the real workbench and file tree in the current appearance before
        // switching it. Each later switch has its own check and the original budget.
        const opening = await inLayer<Scheme>(ctx, e.plugin, `matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'`);
        if (!opening) taken.problems.push("MOSS Editor's initial appearance was missing");
        else {
          const first = await workbenchIcons(ctx, opening, true);
          say(`MOSS Editor on open, expected ${opening}, drew ${first.why}`);
          if (!first.found) taken.problems.push(`MOSS Editor didn't open in ${opening}: ${first.why}`);
        }
      }
      if (e.key === "photos") {
        await sizeWindow(ctx, seams, WINDOW.width, WINDOW.height);
        await pictureWidth(ctx, o, e, PHOTOS_LOST, "column", version, taken);
        await fitPanel(ctx, seams, DRAWER_WIDTH, WINDOW.width);
        await pictureWidth(ctx, o, e, PHOTOS_LOST, "drawer", version, taken);
        await pressInLayer(ctx, e.plugin, "OK", `${LOST} button`, "OK");
      }
      await sleep(2_500);
      // A file opened and not touched: no unsaved dot, no Save as… offered, and the editor's view where the file left it.
      if (e.key === "sheets") for (const p of await untouched(ctx, run, e.plugin)) taken.problems.push(`sheets: ${p}`);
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
      // What a person opens over the model, at the panel's usual width and in the wide column.
      if (e.key === "mochi") {
        for (const width of ["drawer", "column"] as const) {
          if (width === "column") await sizeWindow(ctx, seams, WINDOW.width, WINDOW.height);
          for (const state of MOCHI_STATES) {
            await showMochi(ctx, e.plugin, state);
            await pictureWidth(ctx, o, e, `mochi-${state}`, width, version, taken);
          }
          await showMochi(ctx, e.plugin, "model");
        }
        // The build under test keeps each project to its own folder on disk (the app's own row, here before the build is released).
        const kept = await mochiFolders(ctx);
        say(`mochi folders: ${kept}`);
        m.facts.push(kept);
        await openMochi(ctx, e.plugin);
      }
      if (e.key === "photos") {
        await photosMade(ctx, e.plugin);
        await pictureWidth(ctx, o, e, PHOTOS_MADE, "drawer", version, taken);
        await sizeWindow(ctx, seams, WINDOW.width, WINDOW.height);
        await pictureWidth(ctx, o, e, PHOTOS_MADE, "column", version, taken);
      }
      // The third layout: the panel at its full size, by its own button, over the conversation (the Files panel closed).
      await sizeWindow(ctx, seams, WINDOW.width, WINDOW.height);
      await setFiles(ctx, false);
      await openOwnPanel(ctx.cdp, e.title);
      try {
        await fillWindow(ctx, true);
        await pictureWidth(ctx, o, e, e.key === "photos" ? PHOTOS_MADE : e.key, "full", version, taken);
        if (process.env.MOSS_OFFICE_AUTHOR_PICTURES === "1" && (e.key === "documents" || e.key === "sheets")) {
          const fact = await pictureAuthor(ctx, seams, run, o.out, e.key);
          m.facts.push(fact);
          say(fact);
        }
        if (e.key === "photos") {
          m.facts.push(await photosMadeSaved(ctx, e));
          say(`photos fact: ${m.facts.at(-1)}`);
          await pictureWidth(ctx, o, e, e.key, "full", version, taken);
        }
      } finally {
        await fillWindow(ctx, false);
        await setFiles(ctx, true);
      }
      if (e.key === "photos") {
        m.facts.push(await photosCover(ctx, o, e));
        say(`photos fact: ${m.facts.at(-1)}`);
      }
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
