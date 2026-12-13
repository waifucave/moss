// The Media plugin (plugins/media) in the real headless app, on a coding session's tab: its Video panel's editor fetched by the ENGINE
// from its pinned GitHub release on the person's press ("Get the editor"); a project built in the editor (a clip imported from a file
// beside it, a sequence made of it) and saved by the bot; that .fcproj opened from the Files panel's "Open in Video" with its clip
// loaded from beside it (recorded by its relative name), edited and saved in place by the bot, the media file byte-identical; the
// fence (a project recording one clip inside its folder and two outside: a `..` path and an absolute path: only the inside one is
// read); the exports (each offered format makes a file, H.264 is not offered, every other format the editor lists is tried and printed);
// and an unsaved edit discarded (the file on disk unchanged, the next open clean). The plugin is one of the repo's top-level plugins,
// so a source run has it bundled and running with no card; nothing is installed here.
//
// The download is the engine's, over the network, so these rows run on GitHub's runners only: off a runner each row says so and skips.
// Every fact is printed as an evidence line, `media <os> <fact>=<value>`. Rows say what they assert.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { callTurn, fail, layerDocs, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";
import { dumpFrames, ensureCodingSession, FILES_FOLDER, toCodingSession } from "./ui-steps";

export const MEDIA_OPEN_SAVE_STEP = "media: a .fcproj with a clip beside it (recorded by its relative name) opened from the Files panel's \"Open in Video\": the clip is loaded, not missing; the bot's one edit (MediaExecute) saved in place (MediaSave); the project reopened shows the edit and the clip file's sha256 is unchanged";
export const MEDIA_FENCE_STEP = "media: a project recording one clip inside its folder and two outside (a .. path and an absolute path): the inside one loads, each outside one is reported missing with the Import… choice and its refusal text, and nothing outside the folder is read";
export const MEDIA_EXPORT_STEP = "media: each offered export (MediaExport) produces a file with bytes (format=bytes printed), H.264 is not offered and is refused with the reason; every format the editor lists, and the interchange exports, is tried and printed with its byte count or its refusal";
export const MEDIA_DISCARD_STEP = "media: an unsaved edit then discarded (a bot's MediaOpen with discard, and the panel closed with \"Close anyway\"): the .fcproj on disk is byte-identical both times, and the next open is clean";
export const MEDIA_STEPS = [MEDIA_OPEN_SAVE_STEP, MEDIA_FENCE_STEP, MEDIA_EXPORT_STEP, MEDIA_DISCARD_STEP] as const;

export const PLUGIN_ID = "media";
export const SKIPPED_OFF_GITHUB = "media: runs on GitHub's runners only (the engine downloads the editor)";

export function onRunner(env: Record<string, string | undefined> = process.env): boolean {
  return env.GITHUB_ACTIONS === "true";
}

export function osName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux";
}

// ---- the files the rows work on ----

const CLIP = "Clip.png";
const EDIT = "Edit.fcproj";
const FENCE = "Fence.fcproj";
const CLIP_IN = "Inside.png";
const CLIP_UP = "Upper.png";
const CLIP_ABS = "Absolute.png";
const UP_NAME = "Upper-outside.png";
const ABS_NAME = "Absolute-outside.png";

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (b: Uint8Array): number => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** A small solid-colour PNG (the clip the project is made of: a still imports as a clip). */
export function smallPng(rgb: [number, number, number], w = 64, h = 48): Uint8Array {
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, w);
  iv.setUint32(4, h);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const raw = new Uint8Array((1 + w * 3) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(rgb, y * (1 + w * 3) + 1 + x * 3);
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", new Uint8Array(deflateSync(raw))), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** What a file's own beginning says it is, for the formats Video offers: "ok" when it is, else what was found. */
export function sniff(format: string, b: Uint8Array): string {
  const head = new TextDecoder().decode(b.subarray(0, 200));
  const found = `found ${JSON.stringify(head.slice(0, 24))} / ${[...b.subarray(0, 8)].map((x) => x.toString(16).padStart(2, "0")).join(" ")}`;
  switch (format) {
    case "gif": return head.startsWith("GIF8") ? "ok" : found;
    case "edl": return head.startsWith("TITLE:") ? "ok" : found;
    case "otio": try { return JSON.stringify(JSON.parse(new TextDecoder().decode(b))).includes("OTIO_SCHEMA") ? "ok" : "JSON with no OTIO_SCHEMA"; } catch { return found; }
    case "fcp7xml": return new TextDecoder().decode(b.subarray(0, 4000)).includes("<xmeml") ? "ok" : found;
    case "aaf": return [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((x, i) => b[i] === x) ? "ok" : found;
    case "png": return b[0] === 0x89 && head.slice(1, 4) === "PNG" ? "ok" : found;
    case "mov": case "mp4": return head.slice(4, 8) === "ftyp" || head.includes("moov") || head.includes("mdat") || head.includes("wide") ? "ok" : found;
    case "mxf": return [0x06, 0x0e, 0x2b, 0x34].every((x, i) => b[i] === x) ? "ok" : found;
    default: return `no sniff for ${format}`;
  }
}

/** Where two project texts differ: both lengths, the first differing offset with the text around it on each side, and the top-level and
 *  `project` keys each holds that the other doesn't (the shape of a re-save, if the editor writes its own order and fields). */
export function describeDiff(a: string, b: string): string {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const around = (t: string) => JSON.stringify(t.slice(Math.max(0, i - 60), i + 90));
  const keys = (t: string): string[] => {
    try {
      const j = JSON.parse(t) as Record<string, unknown>;
      return [...Object.keys(j), ...Object.keys((j.project ?? {}) as object).map((k) => `project.${k}`)];
    } catch {
      return [];
    }
  };
  const ka = keys(a), kb = keys(b);
  return `lengths ${a.length}/${b.length} first_difference_at=${i} before=${around(a)} after=${around(b)} only_before=[${ka.filter((k) => !kb.includes(k))}] only_after=[${kb.filter((k) => !ka.includes(k))}] same_keys_same_order=${JSON.stringify(ka) === JSON.stringify(kb)}`;
}

/** Every path at which two parsed JSON values differ, with both values (`a.b[2]`), at most `max` of them, and how many more there were. */
export function jsonDiff(a: unknown, b: unknown, max = 40): string[] {
  const found: string[] = [];
  const show = (v: unknown) => (v === undefined ? "(absent)" : JSON.stringify(v)?.slice(0, 160));
  const walk = (x: unknown, y: unknown, at: string): void => {
    if (JSON.stringify(x) === JSON.stringify(y)) return;
    const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object";
    if (isObj(x) && isObj(y) && Array.isArray(x) === Array.isArray(y)) {
      for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) walk((x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k], Array.isArray(x) ? `${at}[${k}]` : at === "" ? k : `${at}.${k}`);
      return;
    }
    found.push(`${at || "(root)"}: ${show(x)} -> ${show(y)}`);
  };
  walk(a, b, "");
  return found.length > max ? [...found.slice(0, max), `${found.length - max} more`] : found;
}

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex").slice(0, 16);
const bytesOf = (file: string): Uint8Array => new Uint8Array(readFileSync(file));
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && sha(a) === sha(b);

interface Run { folder?: string; session?: string; failed?: string }
const run: Run = {};

const out = (line: string): void => console.error(`media ${osName()} ${line.replace(/\s+/g, " ").slice(0, 700)}`);

// ---- driving the app (the same moves as the office and creative rows') ----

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

const inLayerHas = async (ctx: ExampleCtx, sel: string): Promise<boolean> => (await inLayer<boolean>(ctx, `!!document.querySelector(${JSON.stringify(sel)})`)) !== undefined;

interface PanelSel { title: string; key: string; app: string; button: string; view: string; root: string }
const panelOf = (title: string, key: string, app: string): PanelSel => ({ title, key, app, button: `[data-own-panel="${PLUGIN_ID}#${key}"]`, view: `[data-view="${PLUGIN_ID}#${key}"]`, root: `[data-media-panel=${app}]` });
const VIDEO = panelOf("Video", "video", "filmcraft");
const stateOf = (ctx: ExampleCtx, p: PanelSel) => inLayer<string>(ctx, `(document.querySelector(${JSON.stringify(p.root)}) || {}).getAttribute?.('data-media-state') || ''`);
const isOpen = (ctx: ExampleCtx, p: PanelSel) => inTreeHas(ctx, p.view);
const nameIn = async (ctx: ExampleCtx, p: PanelSel): Promise<string> => (await inLayer<string>(ctx, `(document.querySelector('${p.root} .media__name') || {}).textContent || ''`))?.value ?? "";
const dirtyDot = async (ctx: ExampleCtx, p: PanelSel): Promise<boolean> => inLayerHas(ctx, `${p.root} [data-media-dirty]`);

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

async function openPanel(ctx: ExampleCtx, p: PanelSel): Promise<string> {
  let why = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      if (!(await isOpen(ctx, p))) out(`${p.key} toggled_from=${await togglePanel(ctx, p, attempt === 0 ? 45_000 : 15_000)}`);
      return await until(`the ${p.title} panel's frame`, 20_000, async () => (await stateOf(ctx, p))?.value);
    } catch (e) {
      why = String((e as Error).message ?? e).slice(0, 200);
    }
  }
  return fail(`the ${p.title} panel didn't open (${why})`);
}

/** Closes a panel; one holding unsaved work asks first, and "Close anyway" is the person's answer (`discarding`). */
async function closePanel(ctx: ExampleCtx, p: PanelSel, discarding = false): Promise<void> {
  for (let attempt = 0; attempt < 3 && (await isOpen(ctx, p)); attempt++) {
    await togglePanel(ctx, p, 10_000).catch(() => undefined);
    await sleep(500);
    if (await inTreeHas(ctx, "[data-close-confirm]")) {
      if (!discarding) fail(`closing the ${p.title} panel asked about unsaved changes, and nothing was meant to be unsaved`);
      await pressInTree(ctx, "Close anyway", "[data-close-confirm] button", "Close anyway", 5_000).catch(() => undefined);
    }
  }
}

/** The editor of the panel fetched (on "Get the editor", if it isn't there) and started: how long it took. */
async function editorUp(ctx: ExampleCtx, p: PanelSel): Promise<number> {
  const first = await openPanel(ctx, p);
  out(`${p.key} panel_state_at_open=${first}`);
  if (first === "download-absent" || first === "download-failed") {
    await pressInLayer(ctx, "Get the editor", `${p.root} button.media__primary`);
    out(`${p.key} pressed=Get the editor`);
  }
  const t0 = Date.now();
  let progress = "";
  await until(`the ${p.title} editor ready`, 8 * 60_000, async () => {
    const s = (await stateOf(ctx, p))?.value;
    const g = (await inLayer<string>(ctx, `(document.querySelector('${p.root} [data-media-progress]') || {}).textContent || ''`))?.value;
    if (g !== undefined && g !== progress) { progress = g; out(`${p.key} progress=${g}`); }
    if (s === "download-failed" || s === "failed") {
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

/** A panel with a fresh editor (closed, then opened again), so no row inherits another's project. */
async function freshEditor(ctx: ExampleCtx, discarding = false): Promise<void> {
  await closePanel(ctx, VIDEO, discarding);
  await editorUp(ctx, VIDEO);
}

/** The coding session's tab, with the rows' files in its folder. */
async function codingTab(ctx: ExampleCtx): Promise<string> {
  const codeId = (await ensureCodingSession(ctx, { withFile: true })) ?? fail("this run could not start a coding session");
  const folder = join(dirname(ctx.home), FILES_FOLDER);
  mkdirSync(folder, { recursive: true });
  const put = (dir: string, name: string, bytes: Uint8Array) => {
    mkdirSync(dir, { recursive: true });
    if (!existsSync(join(dir, name))) writeFileSync(join(dir, name), bytes);
  };
  put(folder, CLIP, smallPng([200, 40, 60]));
  put(folder, CLIP_IN, smallPng([30, 160, 70]));
  put(folder, CLIP_UP, smallPng([40, 80, 200]));
  put(folder, CLIP_ABS, smallPng([220, 190, 30]));
  // The files the fence's project will name from outside its folder: one in the folder above it, one at an absolute path elsewhere.
  put(dirname(folder), UP_NAME, smallPng([40, 80, 200]));
  put(join(ctx.root, "outside"), ABS_NAME, smallPng([220, 190, 30]));
  run.folder = folder;
  run.session = codeId;
  await toCodingSession(ctx.cdp, codeId, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));
  return codeId;
}

async function treePath(ctx: ExampleCtx, name: string): Promise<string> {
  const computer = (await ctx.rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
  return `home/${computer}/${FILES_FOLDER}/${name}`;
}

/** A bot's tool call in the coding session; its evidence line. An error answer is returned (not thrown) when `allowError`. */
async function tool(ctx: ExampleCtx, name: string, input: Record<string, unknown>, allowError = false): Promise<{ text: string; images: number; isError: boolean }> {
  const session = run.session ?? fail("no coding session");
  const seen = ctx.requests().length;
  const r = await callTurn(ctx, session, name, input);
  const images = ctx.requests().slice(seen).map((q) => q.toolResult?.images ?? 0).reduce((a, b) => Math.max(a, b), 0);
  out(`${name} ${JSON.stringify(input).slice(0, 120)} isError=${r.result.isError} images=${images} cards=${r.cards.length} text=${r.result.text.slice(0, 300)}`);
  if (r.result.isError && !allowError) fail(`${name}: ${r.result.text.slice(0, 240)}`);
  return { text: r.result.text, images, isError: r.result.isError === true };
}

const need = (): string => run.folder ?? fail(`needs the first row (${run.failed ?? "not run"})`);
const guard = <T>(row: string, f: () => Promise<T>) => async (): Promise<T> => {
  try {
    return await f();
  } catch (e) {
    run.failed = row;
    throw e;
  }
};

/** Waits until the panel's header names `name` (the panel's name moves only when the editor confirmed the open). */
const named = (ctx: ExampleCtx, p: PanelSel, name: string) => until(`${name} in the ${p.title} panel`, 120_000, async () => ((await nameIn(ctx, p)) === name ? true : undefined));

/** The Files panel with the file selected in its tree (a real press). */
async function selectInFiles(ctx: ExampleCtx, name: string): Promise<void> {
  await until("the Files toggle", 30_000, async () => {
    if (await inTreeHas(ctx, "button.cl-panel-toggle[aria-label=Files][aria-pressed=true]")) return true;
    await pressInTree(ctx, "the Files toggle", "button.cl-panel-toggle[aria-label=Files][aria-pressed=false]", undefined, 5_000).catch(() => undefined);
    return undefined;
  });
  await pressInTree(ctx, `${name} in the Files tree`, "[role=treeitem]", name, 20_000);
}

/** Files → "Open in Video" on a file in the tree, to the panel's header naming it. */
async function openFromFiles(ctx: ExampleCtx, name: string): Promise<string> {
  await selectInFiles(ctx, name);
  await pressInLayer(ctx, "the Files panel's Open in Video", "[data-media-open=filmcraft] button", "Open in Video", 30_000);
  const said = await until("the button's answer", 120_000, async () => {
    const t = (await inLayer<string>(ctx, "(document.querySelector('[data-media-open] [role=status]') || {}).textContent || ''"))?.value;
    return t !== undefined && !/^(Opening|Importing)/.test(t) ? t : undefined;
  }).catch(() => "no answer");
  out(`open_in_video_said=${said}`);
  await named(ctx, VIDEO, name);
  return said;
}

// ---- reading what the editor says ----

interface Inspected {
  project?: { path?: string; name?: string; dirty?: boolean; revision?: number };
  media?: { item: number; name: string; path: string; status: string }[];
  beside?: { loaded?: { file: string; editorPath: string }[]; missing?: { name: string; recorded: string; why: string }[] };
}

async function inspectProject(ctx: ExampleCtx): Promise<Inspected> {
  const r = await tool(ctx, "MediaInspect", { what: "media" });
  try {
    return JSON.parse(r.text) as Inspected;
  } catch {
    return fail(`MediaInspect answered no JSON: ${r.text.slice(0, 200)}`);
  }
}

/** The video clips on the active sequence's tracks, as the editor lists them. */
async function clipCount(ctx: ExampleCtx): Promise<number> {
  const r = await tool(ctx, "MediaInspect", { what: "clips" });
  try {
    return (JSON.parse(r.text) as { videoItems: number }).videoItems;
  } catch {
    return fail(`MediaInspect (sequence) answered no JSON: ${r.text.slice(0, 200)}`);
  }
}

/** The paths of the media a saved project records, as its text holds them (every string under a `path` key). */
export function recordedPaths(text: string): string[] {
  const found = new Set<string>();
  const walk = (v: unknown, key: string): void => {
    if (typeof v === "string") {
      if (/^(path|file|media_path|saved_media_paths)$/i.test(key) && /[./\\]/.test(v)) found.add(v);
      return;
    }
    if (Array.isArray(v)) return void v.forEach((x) => walk(x, key));
    if (v !== null && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, /^\d+$/.test(k) ? key : k);
  };
  try {
    walk(JSON.parse(text), "");
  } catch {
    // not JSON: nothing recorded that can be named
  }
  return [...found];
}

/** One real edit by the bot: each candidate is tried until the panel shows the unsaved dot; every try is printed. */
const EDITS: readonly { command: string; params: Record<string, unknown> }[] = [
  { command: "sequence.addEdit", params: { seconds: 1 } },
  { command: "timeline.razor", params: { seconds: 1 } },
  { command: "sequence.addEdit", params: {} },
];
async function editProject(ctx: ExampleCtx): Promise<string> {
  const before = await clipCount(ctx);
  for (const e of EDITS) {
    const r = await tool(ctx, "MediaExecute", { command: e.command, params: e.params }, true);
    const dot = await until(`the unsaved dot after ${e.command}`, 10_000, async () => ((await dirtyDot(ctx, VIDEO)) ? true : undefined)).then(() => true, () => false);
    const now = await clipCount(ctx);
    out(`edit ${e.command} ${JSON.stringify(e.params)} isError=${r.isError} dirty=${dot} clips=${before}->${now}`);
    if (dot) return e.command;
  }
  return fail("no edit command marked the project as changed (each try is printed above)");
}

// ---- the rows ----

/** Row 1: the project is built in the editor and saved by the bot; opened from Files with its clip loaded; one edit, saved in place; reopened. */
export async function mediaOpenSaveStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("open-save", async () => {
    const state = (await ctx.rpc.request<{ plugin: { state: string } }>("plugin.get", { id: PLUGIN_ID }).catch(() => undefined))?.plugin.state;
    out(`plugin_state=${state}`);
    if (state !== "running") fail(`the bundled media plugin is ${state ?? "not installed"}, not running`);
    const code = await codingTab(ctx);
    out(`coding_session=${code}`);
    const folder = need();
    const ms = await editorUp(ctx, VIDEO);
    const clipFile = join(folder, CLIP);
    const clipBefore = bytesOf(clipFile);
    out(`clip_before sha=${sha(clipBefore)} bytes=${clipBefore.length}`);
    // The project: the clip imported from its file (only read), a sequence made of it, saved by the bot as a .fcproj beside the clip.
    const imp = await tool(ctx, "MediaOpen", { path: await treePath(ctx, CLIP) });
    if (!/^Imported/.test(imp.text)) fail(`MediaOpen of the clip: ${imp.text.slice(0, 200)}`);
    const seeded = await inspectProject(ctx);
    out(`seed_media=${JSON.stringify(seeded.media ?? []).slice(0, 400)}`);
    const item = seeded.media?.[0]?.item ?? fail("the editor lists no media after the import");
    const made = await tool(ctx, "MediaExecute", { command: "file.newSequenceFromClip", params: { items: [item] } });
    out(`sequence_made=${made.text.replace(/\s+/g, " ").slice(0, 120)}`);
    const editPath = await treePath(ctx, EDIT);
    const first = await tool(ctx, "MediaSave", { path: editPath });
    if (!first.text.startsWith("Saved")) fail(`MediaSave: ${first.text.slice(0, 200)}`);
    // The editor records the clip by its own path (/files/<name>); the project the rows open is that file with the clip recorded by its
    // name beside it, as a project made on a desktop records it.
    const rawText = new TextDecoder().decode(bytesOf(join(folder, EDIT)));
    const rawPaths = recordedPaths(rawText);
    out(`edit_fcproj_as_the_editor_saved_it bytes=${rawText.length} format=${/"format":"filmcraft\.project"/.test(rawText)} recorded_paths=${JSON.stringify(rawPaths)}`);
    if (!rawText.includes(JSON.stringify(`/files/${CLIP}`)) && !rawText.includes(JSON.stringify(`../files/${CLIP}`))) fail(`the saved project doesn't record the clip as /files/${CLIP} (it records ${JSON.stringify(rawPaths)})`);
    const made2 = rawText.split(JSON.stringify(`/files/${CLIP}`)).join(JSON.stringify(CLIP)).split(JSON.stringify(`../files/${CLIP}`)).join(JSON.stringify(CLIP));
    writeFileSync(join(folder, EDIT), made2);
    const paths = recordedPaths(made2);
    out(`edit_fcproj_now_records=${JSON.stringify(paths)}`);
    if (!paths.includes(CLIP)) fail(`the project doesn't record the clip by its name beside it (${JSON.stringify(paths)})`);
    // The project opened from the Files panel in a fresh editor: the clip is found beside it. (The project it was built in is a copy's
    // source with no file of its own: it is thrown away, on the person's "Close anyway".)
    await freshEditor(ctx, true);
    const said = await openFromFiles(ctx, EDIT);
    const opened = await inspectProject(ctx);
    const rows = opened.media ?? [];
    out(`opened_media=${JSON.stringify(rows).slice(0, 500)} beside_loaded=${JSON.stringify(opened.beside?.loaded ?? [])} beside_missing=${JSON.stringify(opened.beside?.missing ?? [])}`);
    const clipRow = rows.find((r) => r.name === CLIP || r.path.endsWith(CLIP));
    if (clipRow === undefined) fail(`the opened project lists no ${CLIP} (${JSON.stringify(rows).slice(0, 300)})`);
    if (clipRow!.status !== "online") fail(`${CLIP} is ${clipRow!.status} in the opened project, not loaded (Files said: ${said})`);
    if ((opened.beside?.loaded ?? []).length !== 1 || (opened.beside?.missing ?? []).length !== 0) fail("the panel doesn't report the clip as loaded from beside the project");
    if (await dirtyDot(ctx, VIDEO)) fail("the panel shows unsaved changes just after opening (loading the clip is not an edit)");
    out("dirty_after_open=false");
    const clips0 = await clipCount(ctx);
    const projectBefore = bytesOf(join(folder, EDIT));
    // Nothing changed: a save writes the same project, byte for byte.
    const same0 = await tool(ctx, "MediaSave", {}, true);
    const unchanged = bytesOf(join(folder, EDIT));
    out(`no_change_save text=${same0.text.slice(0, 80)} sha_before=${sha(projectBefore)} sha_after=${sha(unchanged)} recorded_paths_before=${JSON.stringify(recordedPaths(new TextDecoder().decode(projectBefore)))} after=${JSON.stringify(recordedPaths(new TextDecoder().decode(unchanged)))}`);
    if (same0.isError) fail(`MediaSave with no change: ${same0.text.slice(0, 200)}`);
    if (!same(projectBefore, unchanged)) {
      const ta = new TextDecoder().decode(projectBefore), tb = new TextDecoder().decode(unchanged);
      out(`no_change_diff ${describeDiff(ta, tb)}`);
      let pa: unknown, pb: unknown, parsed = "";
      try { pa = JSON.parse(ta); parsed += "before_parses=true "; } catch { parsed += "before_parses=false "; }
      try { pb = JSON.parse(tb); parsed += "after_parses=true"; } catch { parsed += "after_parses=false"; }
      out(`no_change_diff_parse ${parsed}`);
      if (pa !== undefined && pb !== undefined) for (const l of jsonDiff(pa, pb)) out(`no_change_changed ${l}`);
    }
    if (!same(projectBefore, unchanged)) fail("a save with no change wrote a different .fcproj (sha before and after are printed above)");
    const edit = await editProject(ctx);
    const clips1 = await clipCount(ctx);
    const savedAgain = await tool(ctx, "MediaSave", {});
    if (!savedAgain.text.startsWith("Saved")) fail(`MediaSave: ${savedAgain.text.slice(0, 200)}`);
    const projectAfter = bytesOf(join(folder, EDIT));
    const pathsAfter = recordedPaths(new TextDecoder().decode(projectAfter));
    out(`project_before sha=${sha(projectBefore)} after sha=${sha(projectAfter)} recorded_paths_after=${JSON.stringify(pathsAfter)}`);
    if (same(projectBefore, projectAfter)) fail("the .fcproj on disk didn't change after the edit and the save");
    if (!pathsAfter.includes(CLIP)) fail(`the project saved in place no longer records the clip by its name beside it (${JSON.stringify(pathsAfter)})`);
    if (await dirtyDot(ctx, VIDEO)) fail("the panel still shows unsaved changes after the save");
    // Reopened: the edit is there.
    await freshEditor(ctx);
    await openFromFiles(ctx, EDIT);
    const reopened = await inspectProject(ctx);
    const clipAgain = (reopened.media ?? []).find((r) => r.name === CLIP || r.path.endsWith(CLIP));
    const clips2 = await clipCount(ctx);
    const clipAfter = bytesOf(clipFile);
    out(`reopened clip_status=${clipAgain?.status} clips=${clips0}->${clips1}->${clips2} clip_after sha=${sha(clipAfter)}`);
    if (clipAgain?.status !== "online") fail(`the reopened project shows ${CLIP} ${clipAgain?.status ?? "absent"}`);
    if (clips2 !== clips1 || clips2 <= clips0) fail(`the reopened project doesn't show the edit (clips ${clips0} before, ${clips1} after the edit, ${clips2} reopened)`);
    if (!same(clipBefore, clipAfter)) fail(`${CLIP} on disk changed: media files are read-only`);
    return `media ${osName()}: the editor fetched through the engine and started (ready in ${ms} ms); ${EDIT} built from ${CLIP} and saved with the clip recorded as "${CLIP}"; opened from Files with the clip loaded (online) and no unsaved dot; ${edit} then MediaSave in place said "${savedAgain.text.slice(0, 50)}" (${sha(projectBefore)} → ${sha(projectAfter)}); reopened it shows the edit (${clips0} → ${clips2} clips) and ${CLIP} is byte-identical (${sha(clipAfter)})`;
  })();
}

/** Row 2: a project recording one clip inside its folder and two outside. */
export async function mediaFenceStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("fence", async () => {
    const folder = need();
    await freshEditor(ctx);
    // A project with three clips, saved by the bot (each recorded by its name beside the project), then two of the names are changed on disk.
    for (const name of [CLIP_IN, CLIP_UP, CLIP_ABS]) {
      const r = await tool(ctx, "MediaOpen", { path: await treePath(ctx, name) });
      if (!/^Imported/.test(r.text)) fail(`MediaOpen of ${name}: ${r.text.slice(0, 200)}`);
    }
    const saved = await tool(ctx, "MediaSave", { path: await treePath(ctx, FENCE) });
    if (!saved.text.startsWith("Saved")) fail(`MediaSave: ${saved.text.slice(0, 200)}`);
    const file = join(folder, FENCE);
    let text = new TextDecoder().decode(bytesOf(file));
    out(`fence_fcproj_recorded=${JSON.stringify(recordedPaths(text))}`);
    for (const n of [CLIP_IN, CLIP_UP, CLIP_ABS]) if (!text.includes(JSON.stringify(`/files/${n}`))) fail(`the saved project doesn't record /files/${n}`);
    text = text.split(JSON.stringify(`/files/${CLIP_IN}`)).join(JSON.stringify(CLIP_IN)).split(JSON.stringify(`/files/${CLIP_UP}`)).join(JSON.stringify(CLIP_UP)).split(JSON.stringify(`/files/${CLIP_ABS}`)).join(JSON.stringify(CLIP_ABS));
    const outsideUp = `../${UP_NAME}`;
    const outsideAbs = join(ctx.root, "outside", ABS_NAME);
    text = text.split(JSON.stringify(CLIP_UP)).join(JSON.stringify(outsideUp)).split(JSON.stringify(CLIP_ABS)).join(JSON.stringify(outsideAbs));
    writeFileSync(file, text);
    out(`fence_fcproj_now_records=${JSON.stringify(recordedPaths(text))} (the real files exist: ${existsSync(join(dirname(folder), UP_NAME))} and ${existsSync(outsideAbs)})`);
    await freshEditor(ctx, true);
    const opened = await tool(ctx, "MediaOpen", { path: await treePath(ctx, FENCE) });
    if (!opened.text.startsWith("Opened")) fail(`MediaOpen: ${opened.text.slice(0, 200)}`);
    await named(ctx, VIDEO, FENCE);
    const info = await inspectProject(ctx);
    out(`fence_media=${JSON.stringify(info.media ?? []).slice(0, 600)}`);
    const status = (n: string) => (info.media ?? []).find((m) => m.name === n || m.path.endsWith(n))?.status;
    if (status(CLIP_IN) !== "online") fail(`${CLIP_IN}, inside the folder, is ${status(CLIP_IN) ?? "absent"}, not loaded`);
    for (const n of [UP_NAME, ABS_NAME]) if (status(n) === "online") fail(`${n}, outside the folder, was loaded`);
    const missing = info.beside?.missing ?? [];
    for (const m of missing) out(`refusal ${m.name}: ${m.why}`);
    if (missing.length !== 2) fail(`the panel reports ${missing.length} missing, not the two outside ones (${JSON.stringify(missing).slice(0, 300)})`);
    const dots = missing.find((m) => m.recorded === outsideUp);
    const abs = missing.find((m) => m.recorded === outsideAbs);
    if (dots === undefined || !dots.why.includes("..")) return fail(`the .. path isn't refused as such (${JSON.stringify(missing).slice(0, 300)})`);
    if (abs === undefined || !abs.why.includes("absolute")) return fail(`the absolute path isn't refused as such (${JSON.stringify(missing).slice(0, 300)})`);
    // The panel offers Import… for them.
    const items = await inLayer<string>(ctx, "[...document.querySelectorAll('[data-media-missing] li')].map((e) => e.textContent).join(' | ')");
    out(`panel_missing_list=${items?.value ?? "none shown"}`);
    if (items === undefined || (items.value.match(/Import…/g) ?? []).length < 2) fail("the panel doesn't offer Import… for each missing clip");
    // What the host half read and refused.
    const st = JSON.parse((await tool(ctx, "MediaStatus", {})).text) as { lastProjectMedia?: { project: string; read: string[]; refused: { recorded: string; why: string }[] } };
    const log = st.lastProjectMedia;
    out(`host_read=${JSON.stringify(log?.read ?? [])} host_refused=${JSON.stringify(log?.refused ?? [])}`);
    const inside = await treePath(ctx, CLIP_IN);
    if (log === undefined || log.read.length !== 1 || log.read[0] !== inside) return fail(`the host half read ${JSON.stringify(log?.read)}, not only ${inside}`);
    if (log.refused.length !== 2) return fail(`the host half refused ${log.refused.length} names, not the two outside ones`);
    return `media ${osName()}: ${FENCE} opened: ${CLIP_IN} loaded from beside it (online); ${UP_NAME} ("${outsideUp}") refused as "${dots.why}" and ${ABS_NAME} (an absolute path) as "${abs.why}", both missing with the Import… choice; the host half read only ${inside}`;
  })();
}

/** Row 3: each offered export makes bytes; H.264 isn't offered; the others are tried and printed. */
export async function mediaExportStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("export", async () => {
    const folder = need();
    await freshEditor(ctx);
    await tool(ctx, "MediaOpen", { path: await treePath(ctx, EDIT) });
    await named(ctx, VIDEO, EDIT);
    const st = JSON.parse((await tool(ctx, "MediaStatus", {})).text) as { exports?: { offered?: { format: string; extension: string }[] } };
    const offered = st.exports?.offered ?? [];
    out(`offered=${offered.map((o) => o.format).join(",")}`);
    if (offered.some((o) => /^(h264|h\.264|mp4)$/i.test(o.format))) fail("H.264 is offered");
    const lines: string[] = [];
    for (const o of offered) {
      const path = await treePath(ctx, `Export-${o.format}.${o.extension}`);
      const r = await tool(ctx, "MediaExport", { format: o.format, path }, true);
      const file = join(folder, `Export-${o.format}.${o.extension}`);
      const bytes = existsSync(file) ? bytesOf(file).length : 0;
      const seen = existsSync(file) ? sniff(o.format, bytesOf(file)) : "no file";
      out(`export format=${o.format} bytes=${bytes} sniff=${seen} text=${r.text.slice(0, 120)}`);
      if (r.isError || bytes === 0) fail(`MediaExport ${o.format}: ${r.isError ? r.text.slice(0, 200) : "no file"}`);
      if (seen !== "ok") fail(`the ${o.format} export isn't a ${o.format} file (${seen})`);
      lines.push(`${o.format}=${bytes} sniff=ok`);
    }
    const h264 = await tool(ctx, "MediaExport", { format: "h264", path: await treePath(ctx, "Export-h264.mp4") }, true);
    if (!h264.isError || !h264.text.includes("H.264 export isn't available")) fail(`MediaExport h264 wasn't refused with the reason (${h264.text.slice(0, 200)})`);
    if (existsSync(join(folder, "Export-h264.mp4"))) fail("an H.264 file was written");
    out(`h264_refused=${h264.text.slice(0, 160)}`);
    await tryEveryFormat(ctx);
    return `media ${osName()}: offered ${offered.map((o) => o.format).join(", ")}; each wrote a file (${lines.join(", ")}); H.264 refused: "${h264.text.slice(0, 80)}"`;
  })();
}

/** Every format the editor lists, and each interchange export, tried through the editor's own commands (nothing is written to disk): the
 *  byte count of the file the editor made, or its refusal. Printed only: what the offered list holds is decided from these lines. */
async function tryEveryFormat(ctx: ExampleCtx): Promise<void> {
  const listed = await tool(ctx, "MediaInspect", { what: "exports" }, true);
  let formats: { id: string; extension: string; available?: boolean; imageSequence?: boolean }[] = [];
  try {
    formats = (JSON.parse(listed.text) as string[]).map((x) => {
      const [id = "", extension = "", ...flags] = x.split(":");
      return { id, extension, available: !flags.includes("unavailable"), imageSequence: flags.includes("sequence") };
    });
  } catch {
    out(`export_formats_unreadable=${listed.text.slice(0, 200)}`);
  }
  out(`export_formats=${formats.map((f) => `${f.id}:${f.extension}${f.available === false ? ":unavailable" : ""}${f.imageSequence === true ? ":sequence" : ""}`).join(",")}`);
  const sizeOf = async (path: string): Promise<number | undefined> => {
    const f = await tool(ctx, "MediaInspect", { what: "files" }, true);
    try {
      return (JSON.parse(f.text) as { path: string; size: number }[]).find((x) => x.path === path)?.size;
    } catch {
      return undefined;
    }
  };
  for (const f of formats) {
    if (f.available === false) {
      out(`try format=${f.id} NOT TRIED: the editor lists it as unavailable`);
      continue;
    }
    if (f.imageSequence === true) {
      out(`try format=${f.id} NOT TRIED: an image sequence writes many files`);
      continue;
    }
    const at = `/exports/try-${f.id}.${f.extension}`;
    const r = await tool(ctx, "MediaExecute", { command: "file.exportMedia", params: { format: f.id, path: at, range: "entire", wait: true } }, true);
    const bytes = r.isError ? undefined : await sizeOf(at);
    let seen = "";
    if (bytes !== undefined) {
      const h = await tool(ctx, "MediaInspect", { what: "head", path: at }, true);
      try {
        const j = JSON.parse(h.text) as { hex: string };
        const b = new Uint8Array(j.hex.split(" ").map((x) => parseInt(x, 16)));
        seen = ` sniff=${sniff(f.extension === "mov" ? "mov" : f.id === "png" ? "png" : f.extension, b)} head=${j.hex.slice(0, 47)}`;
      } catch { seen = ` sniff=unreadable (${h.text.slice(0, 80)})`; }
    }
    out(`try format=${f.id} ${r.isError ? `REFUSED ${r.text.slice(0, 160)}` : `bytes=${bytes ?? "no file listed"}${seen}`}`);
  }
  for (const [name, command, ext] of [["edl", "file.exportEdl", "edl"], ["otio", "file.exportOtio", "otio"], ["fcp7xml", "file.exportFcp7Xml", "xml"], ["aaf", "file.exportAaf", "aaf"]] as const) {
    const at = `/exports/try-${name}.${ext}`;
    const r = await tool(ctx, "MediaExecute", { command, params: { path: at } }, true);
    const bytes = r.isError ? undefined : await sizeOf(at);
    out(`try format=${name} ${r.isError ? `REFUSED ${r.text.slice(0, 160)}` : `bytes=${bytes ?? "no file listed"} answer=${r.text.replace(/\s+/g, " ").slice(0, 100)}`}`);
  }
}

/** Row 4: an unsaved edit discarded two ways; the file is unchanged and the next open is clean. */
export async function mediaDiscardStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("discard", async () => {
    const folder = need();
    const file = join(folder, EDIT);
    const before = bytesOf(file);
    out(`edit_before sha=${sha(before)}`);
    await freshEditor(ctx);
    const editPath = await treePath(ctx, EDIT);
    await tool(ctx, "MediaOpen", { path: editPath });
    await named(ctx, VIDEO, EDIT);
    const clips0 = await clipCount(ctx);
    await editProject(ctx);
    // Discarded by the bot's open with discard: the unsaved edit is refused first, then dropped.
    const refused = await tool(ctx, "MediaOpen", { path: editPath }, true);
    out(`refused_without_discard=${refused.isError} text=${refused.text.slice(0, 160)}`);
    if (!refused.isError || !refused.text.includes("has unsaved changes")) fail(`opening over the unsaved edit wasn't refused (${refused.text.slice(0, 200)})`);
    const dropped = await tool(ctx, "MediaOpen", { path: editPath, discard: true });
    if (!dropped.text.startsWith("Opened")) fail(`MediaOpen with discard: ${dropped.text.slice(0, 200)}`);
    await until("the panel clean again", 60_000, async () => ((await stateOf(ctx, VIDEO))?.value === "ready" && !(await dirtyDot(ctx, VIDEO)) ? true : undefined));
    const afterDiscard = bytesOf(file);
    const clips1 = await clipCount(ctx);
    out(`after_discard sha=${sha(afterDiscard)} clips=${clips0}->${clips1}`);
    if (!same(before, afterDiscard)) fail("the .fcproj on disk changed though the edit was discarded");
    if (clips1 !== clips0) fail(`the opened project shows ${clips1} clips, not the saved ${clips0}`);
    // Discarded by closing the panel on "Close anyway".
    await editProject(ctx);
    await closePanel(ctx, VIDEO, true);
    const afterClose = bytesOf(file);
    out(`after_close sha=${sha(afterClose)}`);
    if (!same(before, afterClose)) fail("the .fcproj on disk changed though the panel was closed on Close anyway");
    await editorUp(ctx, VIDEO);
    const opened = await tool(ctx, "MediaOpen", { path: editPath });
    if (!opened.text.startsWith("Opened")) fail(`MediaOpen after the close: ${opened.text.slice(0, 200)}`);
    await named(ctx, VIDEO, EDIT);
    const st = JSON.parse((await tool(ctx, "MediaStatus", {})).text) as { video?: { panels?: { unsaved?: boolean }[] } };
    const unsaved = st.video?.panels?.[0]?.unsaved;
    const clips2 = await clipCount(ctx);
    out(`next_open unsaved=${unsaved} dot=${await dirtyDot(ctx, VIDEO)} clips=${clips2}`);
    if (unsaved !== false || (await dirtyDot(ctx, VIDEO))) fail("the next open isn't clean");
    if (clips2 !== clips0) fail(`the next open shows ${clips2} clips, not the saved ${clips0}`);
    return `media ${osName()}: an unsaved edit was refused as "${refused.text.slice(0, 60)}", dropped by MediaOpen with discard (${EDIT} byte-identical ${sha(afterDiscard)}), edited again and dropped by Close anyway (still ${sha(afterClose)}); the next open is clean (${clips2} clips)`;
  })();
}
