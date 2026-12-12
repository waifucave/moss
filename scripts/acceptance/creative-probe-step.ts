// A probe of two more ArtCraft web builds (VectorCraft 0.25.3, an Illustrator-like vector editor; PdfCraft 0.23.2, an
// Acrobat-like PDF editor) in a TOP-LEVEL plugin's own panel frame, in the real headless app, on a coding session's tab.
// The plugin is a fixture (fixtures/acc-creative-probe): installed from its folder behind its OK card; each of its
// two panels downloads its pinned release through the ENGINE on the person's press (the panel's own "Get the editor"
// button, so the fetch is the engine's, from GitHub, on this runner) and starts the editor in "page host mode". What the
// editor can then do is printed, one line per fact: `creative-probe <os> <app> <pass>.<fact>=<value>`. It is a probe that
// becomes a row: it passes only when, for the app, the editor said ready, its API answered (PdfCraft: with `?control`),
// the document opened shows in its inspect or state, and a save produced bytes with the format's magic. Where no renderer
// exists the row says `NOT ASSERTED: <reason>` and nothing is claimed.
//
// The download is the engine's, over the network, so these rows run on GitHub's runners only: off a runner each row says
// so and skips. Nothing is fetched by this file.
import { cpSync, existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { downloadFilesFolder } from "../../packages/core/src/plugin-downloads/paths";
import { fail, layerDocs, leave, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";
import { dumpFrames, ensureCodingSession, toCodingSession } from "./ui-steps";
import { parseIndex, type IndexNames } from "./fixtures/acc-creative-probe/shared/names";

export const CREATIVE_VECTOR_STEP = "creative-probe: the fixture plugin installed behind its OK card; its Vector panel's \"Get the editor\" pressed, the engine fetches VectorCraft 0.25.3 from GitHub; the editor starts in the panel's own frame, answers its API, shows an opened SVG, takes an edit and saves bytes (its worker, font and CSP facts printed)";
export const CREATIVE_PDF_STEP = "creative-probe: the PDF panel's PdfCraft 0.23.2 fetched by the engine and started with ?control added to the frame's URL: its API answers, an opened one-page PDF shows in its state, and its Save hands over a PDF (also without ?control, and its worker, model and CSP facts printed)";
export const CREATIVE_PROBE_STEPS = [CREATIVE_VECTOR_STEP, CREATIVE_PDF_STEP] as const;

export const PLUGIN_ID = "acc-creative-probe";
export const SKIPPED_OFF_GITHUB = "creative-probe: runs on GitHub's runners only (the engine downloads the editors)";

export function onRunner(env: Record<string, string | undefined> = process.env): boolean {
  return env.GITHUB_ACTIONS === "true";
}

export function osName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux";
}

export type Kind = "vector" | "pdf";

/** The two downloads, as the fixture's manifest pins them (a test holds them equal to it). */
export const DOWNLOADS: Record<Kind, { name: string; url: string; sha256: string; size: number }> = {
  vector: { name: "vectorcraft", url: "https://github.com/storytold/vectorcraft/releases/download/v0.25.3/vectorcraft-web-0.25.3.zip", sha256: "5b51e4b63f54f1e624beba2a65ed7570eac5d14998849bddfdf9d2ca398e4e24", size: 74095340 },
  pdf: { name: "pdfcraft", url: "https://github.com/storytold/pdfcraft/releases/download/v0.23.2/pdfcraft-web-0.23.2.zip", sha256: "b5e754838b000e4ad1633cfe9f73b268a3a1dc905ffcfbfdbadd530c9358dedb", size: 49477450 },
};

// ---- what the step opens in the editors ----

/** A small SVG: a rectangle, a circle and a line of text (the text makes the editor ask for a font). */
export function probeSvg(): Uint8Array {
  return new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160" viewBox="0 0 240 160"><rect id="probe-rect" x="10" y="10" width="100" height="70" fill="#cc3344"/><circle id="probe-circle" cx="170" cy="60" r="40" fill="#2255cc"/><text id="probe-text" x="20" y="130" font-size="18" font-family="sans-serif" fill="#111111">Probe</text></svg>`);
}

/** A hand-written SVG for the round-trip fact: a rect, a circle, a path, text, a group, a gradient and an embedded image (a 1x1 PNG as a data URI). */
export const RICH_SVG_NAME = "rich.svg";
export function richSvg(): Uint8Array {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  return new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="300" height="200" viewBox="0 0 300 200"><defs><linearGradient id="g1" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient></defs><rect id="r1" x="10" y="10" width="120" height="60" fill="url(#g1)"/><g id="grp" transform="translate(150 20)"><circle id="c1" cx="40" cy="40" r="30" fill="#33aa55" stroke="#003311" stroke-width="3"/><path id="p1" d="M0 90 L40 70 L80 90 Z" fill="#aa5533"/></g><text id="t1" x="10" y="120" font-size="20" font-family="sans-serif" fill="#111111">Round trip text</text><image id="i1" x="200" y="120" width="40" height="40" xlink:href="data:image/png;base64,${png}"/></svg>`);
}

/** A one-page PDF with a line of text, its xref offsets true. */
export function probePdf(): Uint8Array {
  const content = "BT /F1 18 Tf 20 90 Td (PROBE PDF PAGE) Tj ET";
  const objs = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 220 160]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${content.length}>>\nstream\n${content}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

// ---- what the runner's disk holds of a download (the engine's own unpacked files; a listing, no network) ----

export interface TreeFacts {
  files: number;
  dirs: number;
  bytes: number;
  /** The top level, `name(size)` or `name/(files)`. */
  top: string[];
  worker: string[];
  fonts: string[];
  models: string[];
  onnx: string[];
  docs: string[];
  exts: string;
  /** Every file, relative, with its size. */
  all: { path: string; size: number }[];
}

export function summarizeTree(root: string): TreeFacts {
  const all: { path: string; size: number }[] = [];
  let dirs = 0;
  const walk = (dir: string, depth: number): void => {
    if (depth > 8 || all.length > 20_000) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      const st = lstatSync(p);
      if (st.isDirectory()) { dirs++; walk(p, depth + 1); } else if (st.isFile()) all.push({ path: relative(root, p).split("\\").join("/"), size: st.size });
    }
  };
  walk(root, 0);
  const top: string[] = [];
  for (const e of readdirSync(root, { withFileTypes: true })) {
    const p = join(root, e.name);
    if (e.isDirectory()) top.push(`${e.name}/(${all.filter((f) => f.path.startsWith(`${e.name}/`)).length})`);
    else top.push(`${e.name}(${lstatSync(p).size})`);
  }
  const ext = new Map<string, number>();
  for (const f of all) {
    const m = /\.([A-Za-z0-9]+)$/.exec(f.path);
    ext.set(m ? m[1]!.toLowerCase() : "(none)", (ext.get(m ? m[1]!.toLowerCase() : "(none)") ?? 0) + 1);
  }
  const some = (re: RegExp, n = 8) => all.filter((f) => re.test(f.path)).slice(0, n).map((f) => `${f.path}(${f.size})`);
  return {
    files: all.length, dirs, bytes: all.reduce((n, f) => n + f.size, 0),
    top: top.slice(0, 40),
    worker: some(/worker/i),
    fonts: some(/(^|\/)fonts\//i, 6),
    models: some(/(^|\/)models\//i, 6),
    onnx: some(/\.onnx$/i, 6),
    docs: some(/\.md$/i, 8),
    exts: [...ext.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => `${k}:${v}`).join(" "),
    all,
  };
}

/** The text around each needle's first few places in a file (non-printable bytes as dots), for the names a host contract uses. */
export function needleScan(buf: Uint8Array, needles: readonly string[], perNeedle = 4, around = 70): string[] {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  const out: string[] = [];
  for (const n of needles) {
    const seen = new Set<string>();
    for (let at = b.indexOf(n); at >= 0 && seen.size < perNeedle; at = b.indexOf(n, at + n.length)) {
      const text = b.subarray(Math.max(0, at - around), Math.min(b.length, at + n.length + around)).toString("latin1").replace(/[^\x20-\x7e]/g, ".").replace(/\.{3,}/g, "..");
      seen.add(text);
    }
    if (seen.size > 0) out.push(`[${n}] ${[...seen].join(" | ")}`);
  }
  return out;
}

// ---- the verdict ----

export interface ProbeResult {
  kind?: Kind;
  ready?: boolean;
  readyEvent?: boolean;
  apiPresent?: boolean;
  docShown?: boolean;
  saveOk?: boolean;
  saveRoute?: string;
  saveBytes?: number;
  rendererExists?: boolean;
  sameDocument?: boolean;
  urlTrouble?: boolean;
  workersConstructed?: number;
  pictureColours?: number;
  csp?: number;
  edited?: boolean;
  hidden?: boolean;
  nonce?: string;
}

export interface Verdict { verdict: "pass" | "fail" | "not-asserted"; why: string }

/** The row's verdict on the asserted pass: the editor said ready, its API answered, the opened document shows, and a save
 *  produced bytes with the right magic. Where the editor never started and the window has no renderer (not macOS), nothing is
 *  claimed. */
export function judge(os: string, r: ProbeResult | undefined): Verdict {
  if (r === undefined) return { verdict: "fail", why: "the pass gave no result" };
  if (r.sameDocument === true) return { verdict: "fail", why: "the asserted pass ran in a document that had started the editor already" };
  if (r.ready !== true) {
    if (os !== "macos" && r.rendererExists === false) return { verdict: "not-asserted", why: "the window has no renderer (no WebGPU adapter and no WebGL2 context), so the editor cannot start" };
    return { verdict: "fail", why: "the editor never said ready" };
  }
  if (r.apiPresent !== true) return { verdict: "fail", why: "the editor's API never answered" };
  if (r.docShown !== true) return { verdict: "fail", why: "the opened document shows neither in the editor's inspect nor in its state" };
  if (r.saveOk !== true) return { verdict: "fail", why: "no save produced bytes with the format's magic" };
  return { verdict: "pass", why: `ready (event ${r.readyEvent === true}), API answered, the opened document shows, saved ${r.saveBytes ?? "?"} bytes by ${r.saveRoute ?? "?"}` };
}

/** One printed line, cut into pieces of at most `max` characters (the value's, each piece named `key~i/n`). */
export function pieces(line: string, max = 600): string[] {
  const eq = line.indexOf("=");
  if (line.length <= max || eq < 0) return [line];
  const key = line.slice(0, eq);
  const value = line.slice(eq + 1);
  const n = Math.ceil(value.length / max);
  return Array.from({ length: n }, (_, i) => `${key}~${i + 1}/${n}=${value.slice(i * max, (i + 1) * max)}`);
}

const b64 = (b: Uint8Array): string => Buffer.from(b).toString("base64");

// ---- the run's state, kept between the two rows ----

interface ProbeRun { session?: string; installed?: boolean; failed?: string; tree: Partial<Record<Kind, TreeFacts>>; disk: Partial<Record<Kind, ReturnType<typeof readDisk>>> }
const run: ProbeRun = { tree: {}, disk: {} };

const emit = (app: string, line: string): void => {
  for (const p of pieces(line)) console.error(`creative-probe ${osName()} ${app} ${p.replace(/\s+/g, " ")}`);
};

// ---- driving the app: the same moves as the office rows' (copied, so a change there cannot start this unit) ----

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

interface PanelSel { title: string; key: Kind; button: string; view: string; root: string }
const panelOf = (title: string, key: Kind): PanelSel => ({ title, key, button: `[data-own-panel="${PLUGIN_ID}#${key}"]`, view: `[data-view="${PLUGIN_ID}#${key}"]`, root: `[data-probe-panel=${key}]` });
const PANELS: Record<Kind, PanelSel> = { vector: panelOf("Vector probe", "vector"), pdf: panelOf("PDF probe", "pdf") };
const stateOf = (ctx: ExampleCtx, p: PanelSel) => inLayer<string>(ctx, `(document.querySelector(${JSON.stringify(p.root)}) || {}).getAttribute?.('data-probe-state') || ''`);
const isOpen = (ctx: ExampleCtx, p: PanelSel) => inTreeHas(ctx, p.view);

async function togglePanel(ctx: ExampleCtx, p: PanelSel, ms: number): Promise<string> {
  const onBar = `.cl-panel-toggles--own > button${p.button}`;
  const found = await until(`the ${p.title} panel's button or the Other panels menu`, ms, async () => ((await inTreeHas(ctx, onBar)) ? "bar" : (await inTreeHas(ctx, "[data-own-menu]")) ? "menu" : undefined));
  if (found === "bar") {
    await pressInTree(ctx, `the ${p.title} panel's button`, onBar, undefined, 10_000);
    return "bar";
  }
  await pressInTree(ctx, "the Other panels menu", "[data-own-menu]", undefined, 10_000);
  await pressInTree(ctx, `${p.title} in the Other panels menu`, `[role=menuitemcheckbox]${p.button}`, undefined, 10_000);
  return "menu";
}

/** The panel open on the coding session's tab with its frame drawn (the window may load again when the layer is first
 *  served, which closes the panel: it is opened again until it stands). */
async function openPanel(ctx: ExampleCtx, p: PanelSel): Promise<string> {
  let why = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      if (!(await isOpen(ctx, p))) emit(p.key, `panel.toggled_from=${await togglePanel(ctx, p, attempt === 0 ? 45_000 : 15_000)}`);
      return await until(`the ${p.title} panel's frame`, 20_000, async () => (await stateOf(ctx, p))?.value);
    } catch (e) {
      why = String((e as Error).message ?? e).slice(0, 200);
    }
  }
  return fail(`the ${p.title} panel didn't open (${why})`);
}

async function closePanel(ctx: ExampleCtx, p: PanelSel): Promise<void> {
  for (let attempt = 0; attempt < 3 && (await isOpen(ctx, p)); attempt++) {
    await togglePanel(ctx, p, 10_000).catch(() => undefined);
    await sleep(500);
  }
}

// ---- the fixture plugin and the coding session's tab ----

interface Card { id: string; kind: string; pluginId?: string }

async function ensureInstalled(ctx: ExampleCtx): Promise<void> {
  const state = async () => (await ctx.rpc.request<{ plugin: { state: string } }>("plugin.get", { id: PLUGIN_ID }).catch(() => undefined))?.plugin.state;
  if ((await state()) === undefined) {
    const folder = join(ctx.root, "plugin-src", PLUGIN_ID);
    cpSync(join(import.meta.dir, "fixtures", PLUGIN_ID), folder, { recursive: true });
    const installed = await ctx.rpc.request<{ id: string; state?: string; card?: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
    emit("plugin", `install id=${installed.id} state=${installed.state ?? "?"} card=${installed.card ?? "none named"}`);
    if (installed.id !== PLUGIN_ID) fail(`the fixture installed as ${installed.id}`);
    const ok = await until(`${PLUGIN_ID}'s OK card`, 60_000, async () => (await ctx.rpc.request<{ cards: Card[] }>("card.list")).cards.find((c) => c.kind === "plugin-ok" && c.pluginId === PLUGIN_ID));
    const text = JSON.stringify((await ctx.rpc.request<{ card: unknown }>("card.get", { id: ok.id })).card);
    emit("plugin", `ok_card names_vectorcraft=${/vectorcraft/i.test(text)} names_pdfcraft=${/pdfcraft/i.test(text)} names_github=${/github\.com/i.test(text)} chars=${text.length}`);
    await ctx.pressCard(`${PLUGIN_ID}'s OK card`, (c) => c.id === ok.id);
    await until(`${PLUGIN_ID} enabled after its OK`, 90_000, async () => {
      const s = await state();
      return s === "enabled" || s === "running" ? s : undefined;
    });
  }
  emit("plugin", `state=${await state()}`);
  run.installed = true;
}

async function codingTab(ctx: ExampleCtx): Promise<string> {
  if (run.session === undefined) run.session = (await ensureCodingSession(ctx)) ?? fail("this run could not start a coding session");
  await toCodingSession(ctx.cdp, run.session, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));
  return run.session;
}

// ---- one pass: the panel opened (a new document), the editor started, the probe run and read ----

interface Pass { label: string; control: boolean; shim: boolean }
interface Snap { app: string; state: string; nonce: string; done: boolean; n: number; lines: string[]; result?: ProbeResult; error?: string }

const probeExpr = (kind: Kind, call: string): string => `(() => { const a = window.__creativeProbe && window.__creativeProbe.apps && window.__creativeProbe.apps[${JSON.stringify(kind)}]; return a ? (${call}) : ""; })()`;

/** What the browser logged for the plugin's documents since `from`: errors, exceptions and warnings (the 404s of files that
 *  weren't there are logged by the network layer with their address). */
function consoleFacts(ctx: ExampleCtx, from: number): string[] {
  const mine = ctx.cdp.console.slice(from).filter((e) => e.url.startsWith(`moss-plugin://${PLUGIN_ID}/`) && /error|exception|warn/i.test(e.level));
  const out = [`console.errors_and_warnings=${mine.length} (the whole pass, our own index.html and file checks included: a refused index.html or an absent font file there is ours, not the editor's)`];
  for (const e of mine.slice(0, 8)) out.push(`console.${e.level}=${e.text.replace(/\s+/g, " ").slice(0, 260)}`);
  return out;
}

/** The disk side of a download, once: its tree, its index.html's names, and what the editor's own docs say about saving. */
function readDisk(ctx: ExampleCtx, kind: Kind): { names?: IndexNames; read: string[]; serve: string[]; lines: string[] } {
  const d = DOWNLOADS[kind];
  const root = downloadFilesFolder(ctx.home, PLUGIN_ID, d.name, d.sha256);
  const lines: string[] = [];
  if (!existsSync(root)) {
    lines.push(`tree=NOT FOUND at the expected place under the run's home (downloads folder holds: ${existsSync(join(ctx.home, "run", "plugin-downloads")) ? readdirSync(join(ctx.home, "run", "plugin-downloads")).join(",") || "nothing" : "no such folder"})`);
    return { read: [], serve: [], lines };
  }
  const t = summarizeTree(root);
  run.tree[kind] = t;
  lines.push(`tree.total=files=${t.files} dirs=${t.dirs} bytes=${t.bytes}`, `tree.top=${t.top.join(" ")}`, `tree.extensions=${t.exts}`, `tree.workers=${t.worker.join(" ") || "none"}`, `tree.fonts=${t.fonts.join(" ") || "none"}`, `tree.models=${t.models.join(" ") || "none"}`, `tree.onnx=${t.onnx.join(" ") || "none"}`, `tree.docs=${t.docs.join(" ") || "none"}`);
  let names: IndexNames | undefined;
  try {
    names = parseIndex(readFileSync(join(root, "index.html"), "utf8"));
    lines.push(`tree.index_html_names=glue=${names.glue ?? "none"} wasm=${names.wasm ?? "none"}`);
    lines.push(`tree.index_html_tags=${names.tags.join(" ")}`);
  } catch (e) {
    lines.push(`tree.index_html=ERROR ${String((e as Error).message).slice(0, 160)}`);
  }
  // The page the editor ships, whole (a few KB): how its own page starts it.
  try { lines.push(`tree.index_html=${readFileSync(join(root, "index.html"), "utf8").replace(/\s+/g, " ").slice(0, 4000)}`); } catch { /* said above */ }
  // What the editor's own notes say about embedding, saving and its page host contract (a few lines each).
  for (const doc of t.all.filter((f) => /(^|\/)docs\/.*embed.*\.md$/i.test(f.path) || /(^|\/)(README|HOSTING)(\.md)?$/i.test(f.path)).slice(0, 3)) {
    try {
      const keep = readFileSync(join(root, doc.path), "utf8").split(/\r?\n/).filter((l) => /captureDownloads|saveAs|saveCopy|file\.save|pending|svgOptions|\?control|embedded|baseURI|data-host|page host|host mode|iframe|CustomEvent|:ready|:open|:save|vectorcraft:|pdfcraft:|postMessage|window\.(vector|pdf)craft/i.test(l)).slice(0, 20);
      lines.push(`doc.${doc.path}=${keep.map((l) => l.trim().slice(0, 220)).join(" // ") || "(no line about embedding or saving)"}`);
    } catch { /* not readable */ }
  }
  // What the glue and the wasm hold as text around the names a host contract uses (their event names, their page flags).
  const needles = ["vectorcraft:", "pdfcraft:", "data-host", "?control", "embedded", "host=", "postMessage"];
  for (const f of t.all.filter((x) => /-[0-9a-f]{8,}(_bg\.wasm|\.js)$/.test(x.path) && !/worker/i.test(x.path)).slice(0, 2)) {
    try {
      const hits = needleScan(readFileSync(join(root, f.path)), needles);
      lines.push(`scan.${f.path}=${hits.join(" // ") || "none of the names"}`);
    } catch (e) {
      lines.push(`scan.${f.path}=ERROR ${String((e as Error).message).slice(0, 120)}`);
    }
  }
  const pick = (re: RegExp, n: number) => t.all.filter((f) => re.test(f.path)).slice(0, n);
  const read = [...pick(/worker.*\.js$/i, 3), ...pick(/(^|\/)fonts\/.+/i, 1), ...pick(/\.md$/i, 1), ...pick(/\.onnx$/i, 1)].filter((f) => f.size <= 4 * 1024 * 1024).map((f) => f.path);
  const serve = [...(names?.glue ? [names.glue] : []), ...(names?.wasm ? [names.wasm] : []), ...pick(/worker.*\.(js|wasm)$/i, 3).map((f) => f.path), ...pick(/(^|\/)fonts\/.+/i, 2).map((f) => f.path), ...pick(/\.onnx$/i, 2).map((f) => f.path), ...pick(/\.md$/i, 1).map((f) => f.path)];
  return { ...(names !== undefined ? { names } : {}), read, serve: [...new Set(serve)].slice(0, 12), lines };
}

async function drive(ctx: ExampleCtx, kind: Kind, pass: Pass): Promise<ProbeResult | undefined> {
  const p = PANELS[kind];
  const label = pass.label;
  const c0 = ctx.cdp.console.length;
  await openPanel(ctx, p);
  // The panel reads where the download stands as it mounts: its first state ("idle") is not yet an answer.
  const first = await until(`the ${p.title} panel's download state`, 30_000, async () => {
    const s = (await stateOf(ctx, p))?.value;
    return s !== undefined && s !== "idle" ? s : undefined;
  });
  emit(kind, `${label}.panel_state_at_open=${first}`);
  if (first === "absent" || first === "failed") {
    emit(kind, `${label}.download.status_before_press=${first} (nothing has fetched it yet)`);
    await pressInLayer(ctx, "Get the editor", `${p.root} button[data-probe-get]`);
    emit(kind, `${label}.download.pressed=Get the editor`);
  }
  const t0 = Date.now();
  let lastState = "";
  await until(`the ${p.title} download ready`, 8 * 60_000, async () => {
    const s = (await stateOf(ctx, p))?.value;
    if (s !== undefined && s !== lastState) { lastState = s; emit(kind, `${label}.download.state=${s} after_ms=${Date.now() - t0}`); }
    if (s === "failed") {
      const why = (await inLayer<string>(ctx, `[...document.querySelectorAll('${p.root} [role=alert]')].map((e) => e.textContent).join(' | ')`))?.value;
      emit(kind, `${label}.download.failed=${why ?? "no reason shown"}`);
      fail(`the ${p.title} download failed: ${why ?? "no reason shown"}`);
    }
    return s === "ready" ? s : undefined;
  }, async () => `state ${(await stateOf(ctx, p))?.value ?? "no frame"}; ${await dumpFrames(ctx.cdp)}`);
  emit(kind, `${label}.download.ready_after_ms=${Date.now() - t0}`);
  // The disk side, read once the download is there (the first pass prints it).
  const known = run.disk[kind];
  const disk = known ?? (run.disk[kind] = readDisk(ctx, kind));
  if (known === undefined) for (const l of disk.lines) emit(kind, l);

  const options = {
    control: pass.control, shim: pass.shim,
    ...(disk.names !== undefined ? { names: { ...(disk.names.glue ? { glue: disk.names.glue } : {}), ...(disk.names.wasm ? { wasm: disk.names.wasm } : {}) } } : {}),
    read: disk.read, serve: disk.serve,
    open: kind === "vector" ? { name: "probe.svg", b64: b64(probeSvg()) } : { name: "probe.pdf", b64: b64(probePdf()) },
    ...(kind === "vector" ? { roundtrip: { name: RICH_SVG_NAME, b64: b64(richSvg()) } } : {}),
    ...(kind === "vector" ? { extra: { name: "probe-other.pdf", b64: b64(probePdf()) } } : {}),
  };
  emit(kind, `${label}.pass=control=${pass.control} shim=${pass.shim}`);
  const started = await inLayer<string>(ctx, probeExpr(kind, `(void a.run(${JSON.stringify(options)}), "started")`));
  if (started === undefined) fail(`the ${p.title} panel's document has no probe to run`);
  let from = 0;
  let missed = 0;
  let result: ProbeResult | undefined;
  const end = Date.now() + 9 * 60_000;
  for (;;) {
    const got = await inLayer<string>(ctx, probeExpr(kind, `a.snapshot(${from})`));
    if (got === undefined) {
      if (++missed > 60) { emit(kind, `${label}.pass=the panel's document went away (no answer for about 2 minutes)`); break; }
      await sleep(2000);
      continue;
    }
    missed = 0;
    const snap = JSON.parse(got.value) as Snap;
    if (snap.n < from) { emit(kind, `${label}.pass=the document's lines restarted (it loaded again mid-pass)`); break; }
    for (const l of snap.lines) emit(kind, `${label}.${l}`);
    from = snap.n;
    if (snap.done) { result = snap.result; break; }
    if (Date.now() > end) { emit(kind, `${label}.pass=NO END in 9 minutes (the probe is still running)`); break; }
    await sleep(2000);
  }
  for (const l of consoleFacts(ctx, c0)) emit(kind, `${label}.${l}`);
  emit(kind, `${label}.result=${JSON.stringify(result ?? null)}`);
  return result;
}

/** The passes of one app: the asserted one first, then what the brief asks to be told besides. */
export function passesFor(kind: Kind, first: ProbeResult | undefined): Pass[] {
  const out: Pass[] = [{ label: "p1", control: kind === "pdf", shim: false }];
  if (kind === "pdf") out.push({ label: "p2", control: false, shim: false });
  if (first?.urlTrouble === true) out.push({ label: kind === "pdf" ? "p3" : "p2", control: kind === "pdf", shim: true });
  return out;
}

async function appRow(ctx: ExampleCtx, kind: Kind): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  const os = osName();
  const p = PANELS[kind];
  try {
    await ensureInstalled(ctx);
    const code = await codingTab(ctx);
    emit(kind, `coding_session=${code}`);
    const results: Record<string, ProbeResult | undefined> = {};
    const nonces = new Map<string, string>();
    let queue = passesFor(kind, undefined);
    for (let i = 0; i < queue.length; i++) {
      const pass = queue[i]!;
      // A module starts once per document: the next pass needs a new one, which closing and opening the panel should give.
      if (i > 0) { await closePanel(ctx, p); await sleep(1500); }
      // A later pass that goes wrong is a fact, not the row's failure: the asserted pass is the first.
      const result = i === 0 ? await drive(ctx, kind, pass) : await drive(ctx, kind, pass).catch((e: unknown) => { emit(kind, `${pass.label}.pass=ERROR ${String((e as Error).message ?? e).slice(0, 300)}`); return undefined; });
      results[pass.label] = result;
      if (result?.nonce !== undefined) {
        const same = [...nonces.entries()].find(([, n]) => n === result.nonce);
        if (same !== undefined) emit(kind, `${pass.label}.document=NOT MEASURED: same document as pass ${same[0]}`);
        nonces.set(pass.label, result.nonce);
      }
      if (i === 0) queue = passesFor(kind, result);
    }
    const v = judge(os, results.p1);
    emit(kind, `verdict=${v.verdict}: ${v.why}`);
    if (v.verdict === "not-asserted") {
      console.error(`creative-probe ${os} NOT ASSERTED: ${kind}: ${v.why}`);
      return `creative-probe ${os} NOT ASSERTED (${kind}): ${v.why}`;
    }
    if (v.verdict === "fail") fail(`creative-probe ${os} ${kind}: ${v.why} (every fact is in the log above)`);
    const r1 = results.p1!;
    return `creative-probe ${os} ${kind}: ${v.why}; picture colours=${r1.pictureColours ?? "none"}; csp violations=${r1.csp ?? "?"}; worker/font trouble=${r1.urlTrouble === true}; passes run=${Object.keys(results).join(",")}`;
  } catch (e) {
    run.failed = kind;
    throw e;
  }
}

export async function creativeVectorStep(ctx: ExampleCtx): Promise<string> {
  return appRow(ctx, "vector");
}

export async function creativePdfStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  try {
    // Two panels show at most: the Vector probe goes so this one and the Files panel fit.
    if (run.session !== undefined) await closePanel(ctx, PANELS.vector).catch(() => undefined);
    return await appRow(ctx, "pdf");
  } finally {
    // The plugin goes after its rows, whatever happened: no row after it runs with it installed.
    await leave(ctx, PLUGIN_ID).catch(() => undefined);
  }
}
