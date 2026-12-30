// The Media plugin (plugins/media) in the real headless app, on a coding session's tab. Motion's rows (the second half of this file) run the
// second panel the same way: EffectCraft, which comes with MOSS, started with no ready event, a footage-free .ecproj opened from Files and
// saved in place, a project that records footage refused an in-place save, GIF and WebM renders written through MOSS's files, and an
// unsaved edit refused and discarded. Video's: its Video panel's editor,
// MOSS's own FilmCraft build staged into the plugin (CI fills plugins/media/editors/ first), started with no press; a project built in the editor (a clip imported from a file
// beside it, a sequence made of it) and saved by the bot; that .fcproj opened from the Files panel's "Open in Video" with its clip
// loaded from beside it (recorded by its relative name), edited and saved in place by the bot, the media file byte-identical; the
// fence (a project recording one clip inside its folder and two outside: a `..` path and an absolute path: only the inside one is
// read); the exports (each offered format makes a file, H.264 is not offered, every other format the editor lists is tried and printed);
// and an unsaved edit discarded (the file on disk unchanged, the next open clean). The plugin is one of the repo's top-level plugins,
// so a source run has it bundled and running with no card; nothing is installed here.
//
// The builds are staged by the CI job, so these rows run on GitHub's runners only: off a runner each row says so and skips.
// Every fact is printed as an evidence line, `media <os> <fact>=<value>`. Rows say what they assert.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { answerOf, callTurn, checkEditorTab, closeOwnPanel, fail, layerDocs, openOwnPanel, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";
import { recordsFootage } from "../../plugins/media/shared/ecproj";
import { dumpFrames, ensureCodingSession, FILES_FOLDER, toCodingSession } from "./ui-steps";
import { cameBack, copied, stopPage } from "./kept-step";
import { savedByKey } from "./save-key";

export const MEDIA_OPEN_SAVE_STEP = "media: a .fcproj with a clip beside it (recorded by its relative name) opened from the Files panel's \"Open in Video\": the clip is loaded, not missing; a save with no change is the same project (only its name, which follows the file, and its id counter move; the clip still recorded by its relative name); the bot's one edit (MediaExecute) saved in place (MediaSave); the project reopened shows the edit and the clip file's sha256 is unchanged";
export const MEDIA_DEFERRED_STEP = "media: a project opened from the Files panel while the Video panel is closed (the file waits for the editor and is handed over once it says ready), three times over: each time the clip is found beside the project, online, as the project's one item, and the open's own steps (what it imported, relinked and dropped, and anything that failed) are printed";
export const MEDIA_FENCE_STEP = "media: a project recording one clip inside its folder and two outside (a .. path and an absolute path): the inside one loads, each outside one is reported missing with the Import… choice and its refusal text, and nothing outside the folder is read";
export const MEDIA_EXPORT_STEP = "media: each offered export (MediaExport: GIF, the .mov and MXF video, the audio formats, and the EDL, OTIO, FCP7 XML and AAF interchange files) produces a file with bytes whose own beginning is that format's (format=bytes sniff=ok printed); MP4 (H.264, HEVC, AV1) is not offered and is refused with \"MP4 export isn't available in the panel yet; ProRes, DNxHR and the others are\"";
export const MEDIA_DISCARD_STEP = "media: an unsaved edit then discarded (a bot's MediaOpen with discard, and the panel closed with \"Close anyway\"): the .fcproj on disk is byte-identical both times, and the next open is clean";
export const MEDIA_MOTION_OPEN_STEP = "media: the Motion panel starts MOSS's own EffectCraft build from the plugin's folder with no \"Get the editor\" and no download (the poll: no ready event); a project with no footage opened from the Files panel's \"Open in Motion\"; a save with no change in place is the same project (compared by meaning, ignoring only the footage \"missing\" flags and the open composition tabs, and printing whether the bytes are equal); a bot's edit (MediaExecute) saved in place and the .ecproj changed";
export const MEDIA_MOTION_GUARD_STEP = "media: the save guard: a Motion project that records footage (a still imported by the bot and saved as a copy, then opened again from Files, where the footage is missing): MediaSave with no path and MediaSave to its own path are each refused with \"This project records footage, and Motion can't relink footage, so it is never saved over its own file; use Save as to write a copy at another path.\" and the .ecproj on disk is byte-identical; a Save as to another path is written and still records the footage";
export const MEDIA_MOTION_RENDER_STEP = "media: each render Motion offers (GIF and WebM) written through MOSS's files to a new path and sniffed by its own beginning (GIF8, 1A 45 DF A3); a PNG sequence not offered; MP4 (H.264, HEVC, AV1) refused with \"MP4 export isn't available in the panel yet; GIF and WebM are\" and no file written; the frame's isolation printed";
export const MEDIA_MOTION_DISCARD_STEP = "media: opening B over an edited A in Motion refused (\"A.ecproj has unsaved changes. Save it first, or pass discard: true\"), the .ecproj on disk unchanged, then opened with discard: true: B is shown and clean";
export const MEDIA_KEY_STEP = "media: the person's own save key (Cmd+S on macOS, Ctrl+S elsewhere, real key presses) in Video and in Motion writes the change: closed, opened again, and the change is in the file; the same with Shift, which asks for a place and leaves the first file as it was";
export const MEDIA_KEPT_STEP = "media: the page of Video, and then of Motion, stopped with an edit that isn't saved: each has the project back by itself and says so, Video with its clip loaded, the file on disk is as it was, and a save writes the edit";
export const MEDIA_STEPS = [MEDIA_OPEN_SAVE_STEP, MEDIA_DEFERRED_STEP, MEDIA_FENCE_STEP, MEDIA_EXPORT_STEP, MEDIA_DISCARD_STEP, MEDIA_MOTION_OPEN_STEP, MEDIA_MOTION_GUARD_STEP, MEDIA_MOTION_RENDER_STEP, MEDIA_MOTION_DISCARD_STEP, MEDIA_KEY_STEP, MEDIA_KEPT_STEP] as const;

export const PLUGIN_ID = "media";
export const SKIPPED_OFF_GITHUB = "media: runs on GitHub's runners only (the CI job stages the editors)";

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

/** The sniff a format's file takes: by extension for the containers several formats share (.mov, .mxf), else by the format. */
export const sniffKey = (format: string, extension: string): string => (extension === "mov" || extension === "mxf" || extension === "m4a" ? extension : format);

/** What a file's own beginning says it is, for the formats Video offers: "ok" when it is, else what was found. */
export function sniff(format: string, b: Uint8Array): string {
  const ascii = (at: number, n: number): string => String.fromCharCode(...b.subarray(at, at + n));
  const head = ascii(0, 200);
  const found = `found ${JSON.stringify(head.slice(0, 24).replace(/[^\x20-\x7e]/g, "."))} / ${[...b.subarray(0, 12)].map((x) => x.toString(16).padStart(2, "0")).join(" ")}`;
  switch (format) {
    case "gif": return ascii(0, 4) === "GIF8" ? "ok" : found;
    case "edl": return ascii(0, 6) === "TITLE:" ? "ok" : found;
    case "otio": try { return JSON.stringify(JSON.parse(new TextDecoder().decode(b))).includes("OTIO_SCHEMA") ? "ok" : "JSON with no OTIO_SCHEMA"; } catch { return found; }
    case "fcp7xml": return ascii(0, 4000).includes("<xmeml") ? "ok" : found;
    case "aaf": return [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((x, i) => b[i] === x) ? "ok" : found;
    case "webm": return [0x1a, 0x45, 0xdf, 0xa3].every((x, i) => b[i] === x) ? "ok" : found;
    case "png": return b[0] === 0x89 && ascii(1, 3) === "PNG" ? "ok" : found;
    case "wav": return ascii(0, 4) === "RIFF" && ascii(8, 4) === "WAVE" ? "ok" : found;
    case "aiff": return ascii(0, 4) === "FORM" && (ascii(8, 4) === "AIFF" || ascii(8, 4) === "AIFC") ? "ok" : found;
    case "m4a": return ascii(4, 4) === "ftyp" ? "ok" : found;
    case "mp3": return ascii(0, 3) === "ID3" || (b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0) ? "ok" : found;
    case "flac": return ascii(0, 4) === "fLaC" ? "ok" : found;
    case "mov": case "mp4": return ascii(4, 4) === "ftyp" && /^[ -~]{4}$/.test(ascii(8, 4)) ? "ok" : found;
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

/** Two saved project texts compared by meaning: the editor writes a project's name after its file (`project.name`, `project.root.name`) and moves
 *  its id counter (`project.next_id`) on a save, so exactly those three are set aside (and listed); everything else must be deep-equal. */
export function compareProjects(before: string, after: string): { differences: string[]; ignored: string[]; afterNames: unknown[] } {
  const FIELDS = ["project.name", "project.root.name", "project.next_id"] as const;
  const a = JSON.parse(before) as Record<string, any>;
  const b = JSON.parse(after) as Record<string, any>;
  const get = (j: Record<string, any>, path: string): unknown => path.split(".").reduce<any>((x, k) => (x === undefined || x === null ? undefined : x[k]), j);
  const ignored = FIELDS.filter((f) => JSON.stringify(get(a, f)) !== JSON.stringify(get(b, f))).map((f) => `${f}: ${JSON.stringify(get(a, f))} -> ${JSON.stringify(get(b, f))}`);
  const strip = (j: Record<string, any>): Record<string, any> => {
    const c = JSON.parse(JSON.stringify(j)) as Record<string, any>;
    if (c.project !== undefined && c.project !== null) {
      delete c.project.name;
      delete c.project.next_id;
      if (c.project.root !== undefined && c.project.root !== null) delete c.project.root.name;
    }
    return c;
  };
  return { differences: jsonDiff(strip(a), strip(b)), ignored, afterNames: [get(b, "project.name"), get(b, "project.root.name")] };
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
const panelOf = (title: string, key: string, app: string): PanelSel => ({ title, key, app, button: `[data-own-panel="${PLUGIN_ID}#${key}"]`, view: `[data-view="${PLUGIN_ID}#${key}"], [data-view^="${PLUGIN_ID}#${key}:"]`, root: `[data-media-panel=${app}]` });
const VIDEO = panelOf("Video", "video", "filmcraft");
const MOTION = panelOf("Motion", "motion", "effectcraft");
const stateOf = (ctx: ExampleCtx, p: PanelSel) => inLayer<string>(ctx, `(document.querySelector(${JSON.stringify(p.root)}) || {}).getAttribute?.('data-media-state') || ''`);
const isOpen = (ctx: ExampleCtx, p: PanelSel) => inTreeHas(ctx, p.view);
const nameIn = async (ctx: ExampleCtx, p: PanelSel): Promise<string> => (await inLayer<string>(ctx, `(document.querySelector('${p.root} .media__name') || {}).textContent || ''`))?.value ?? "";
const dirtyDot = async (ctx: ExampleCtx, p: PanelSel): Promise<boolean> => inLayerHas(ctx, `${p.root} [data-media-dirty]`);

async function togglePanel(ctx: ExampleCtx, p: PanelSel, ms: number): Promise<string> {
  // One way to open or close an added panel (the bar's button, a plugin's own menu, or Other panels), by its title.
  const action = (await isOpen(ctx, p))
    ? closeOwnPanel(ctx.cdp, p.title, ms, `${PLUGIN_ID}#${p.key}`)
    : openOwnPanel(ctx.cdp, p.title, ms);
  return action;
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

/** The panel's editor, which comes with MOSS, started with no press: how long it took. */
async function editorUp(ctx: ExampleCtx, p: PanelSel): Promise<number> {
  let first = await openPanel(ctx, p);
  out(`${p.key} panel_state_at_open=${first}`);
  // A panel's first state is "checking" (it looks for the editor's build): the answer is waited for.
  if (first === "download-checking") {
    first = await until(`the ${p.title} panel's look for its editor`, 30_000, async () => {
      const s = (await stateOf(ctx, p))?.value;
      return s !== undefined && s !== "download-checking" ? s : undefined;
    });
    out(`${p.key} panel_state_after_check=${first}`);
  }
  if (first === "download-unbundled") fail(`the ${p.title} panel says this MOSS has no build of its editor: plugins/media/editors/ wasn't staged`);
  const button = (await inLayer<boolean>(ctx, `!!document.querySelector('${p.root} .media__card button.media__primary')`))?.value === true;
  out(`${p.key} bundled get_the_editor_button=${button}`);
  if (button) fail(`the ${p.title} panel shows "Get the editor", though its editor comes with MOSS`);
  const t0 = Date.now();
  await until(`the ${p.title} editor ready`, 8 * 60_000, async () => {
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

/** A panel with a fresh editor (closed, then opened again), so no row inherits another's project. */
async function freshEditor(ctx: ExampleCtx, discarding = false, p: PanelSel = VIDEO): Promise<void> {
  await closePanel(ctx, p, discarding);
  await editorUp(ctx, p);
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
  // With two editors a call names its own (Video's rows send no app; Motion's send `motion`).
  input = { app: "video", ...input };
  const r = await callTurn(ctx, session, name, input);
  const images = ctx.requests().slice(seen).map((q) => q.toolResult?.images ?? 0).reduce((a, b) => Math.max(a, b), 0);
  out(`${name} ${JSON.stringify(input).slice(0, 120)} isError=${r.result.isError} images=${images} cards=${r.cards.length} text=${r.result.text.slice(0, 300)}`);
  if (r.result.isError && !allowError) fail(`${name}: ${r.result.text.slice(0, 240)}`);
  return { text: r.result.text, images, isError: r.result.isError === true };
}

/** The JSON of a tool answer, or a plain failure when the row's capture cut it (it keeps 2000 characters): never a parse error on half a text. */
function capJson<T>(r: { text: string }, what: string): T {
  if (r.text.length >= 1990) fail(`${what}: the answer is ${r.text.length} characters, which the row's capture may have cut (it keeps 2000): ask for a shorter part`);
  try {
    return JSON.parse(answerOf(r.text)) as T;
  } catch {
    return fail(`${what} answered no JSON (${r.text.length} characters): ${r.text.slice(0, 160)}`);
  }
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
const named = async (ctx: ExampleCtx, p: PanelSel, name: string) => {
  await until(`${name} in the ${p.title} panel`, 120_000, async () => ((await nameIn(ctx, p)) === name ? true : undefined));
  await checkEditorTab(ctx, PLUGIN_ID, p.key, name);
};

/** The Files panel with the file selected in its tree (a real press). */
async function selectInFiles(ctx: ExampleCtx, name: string): Promise<void> {
  await until("the Files toggle", 30_000, async () => {
    // Switch through the shared tab row. Hiding an editor to reach the
    // old shortcut would ask about its unsaved document.
    if (await inTreeHas(ctx, ".cl-panel__view[data-view=files]:not([hidden])")) return true;
    await openOwnPanel(ctx.cdp, "Files", 5_000);
    return undefined;
  });
  await pressInTree(ctx, `${name} in the Files tree`, "[role=treeitem]", name, 20_000);
}

/** Files → "Open in Video" on a file in the tree, to the panel's header naming it. */
async function openFromFiles(ctx: ExampleCtx, name: string, p: PanelSel = VIDEO): Promise<string> {
  await selectInFiles(ctx, name);
  await pressInLayer(ctx, `the Files panel's Open in ${p.title}`, `[data-media-open=${p.app}] button`, `Open in ${p.title}`, 30_000);
  const said = await until("the button's answer", 120_000, async () => {
    const t = (await inLayer<string>(ctx, "(document.querySelector('[data-media-open] [role=status]') || {}).textContent || ''"))?.value;
    return t !== undefined && !/^(Opening|Importing)/.test(t) ? t : undefined;
  }).catch(() => "no answer");
  out(`open_in_${p.key}_said=${said}`);
  await named(ctx, p, name);
  return said;
}

// ---- reading what the editor says ----

interface Inspected {
  project?: { path?: string; name?: string; dirty?: boolean; revision?: number };
  media?: { item: number; name: string; path: string; status: string }[];
  beside?: { loaded?: { file: string; editorPath: string }[]; missing?: { name: string; recorded: string; why: string }[]; steps?: string[] };
}

async function inspectProject(ctx: ExampleCtx): Promise<Inspected> {
  const media = capJson<Inspected>(await tool(ctx, "MediaInspect", { what: "media" }), "MediaInspect media");
  const beside = capJson<Inspected>(await tool(ctx, "MediaInspect", { what: "beside" }), "MediaInspect beside");
  return { ...media, beside: beside.beside };
}

/** The video clips on the active sequence's tracks, as the editor lists them. */
async function clipCount(ctx: ExampleCtx): Promise<number> {
  return capJson<{ videoItems: number }>(await tool(ctx, "MediaInspect", { what: "clips" }), "MediaInspect clips").videoItems;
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
  if (process.env.PROOF_ROUNDS !== undefined) return "left out of the proof";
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
    const opened = await sayOpened(ctx, "opened");
    const rows = opened.media ?? [];
    out(`opened_media=${JSON.stringify(rows).slice(0, 500)} beside_loaded=${JSON.stringify(opened.beside?.loaded ?? [])} beside_missing=${JSON.stringify(opened.beside?.missing ?? [])}`);
    const clipRow = rows.find((r) => r.name === CLIP || r.path.endsWith(CLIP));
    if (clipRow === undefined) fail(`the opened project lists no ${CLIP} (${JSON.stringify(rows).slice(0, 300)})`);
    if (clipRow!.status !== "online") fail(`${CLIP} is ${clipRow!.status} in the opened project, not loaded (Files said: ${said}; the open's steps: ${(opened.beside?.steps ?? []).join(" | ").slice(0, 600)})`);
    if ((opened.beside?.loaded ?? []).length !== 1 || (opened.beside?.missing ?? []).length !== 0) fail("the panel doesn't report the clip as loaded from beside the project");
    if (await dirtyDot(ctx, VIDEO)) fail("the panel shows unsaved changes just after opening (loading the clip is not an edit)");
    out("dirty_after_open=false");
    const clips0 = await clipCount(ctx);
    const projectBefore = bytesOf(join(folder, EDIT));
    // Nothing changed: a save writes the same project. The editor writes the project's name after the file and moves its id counter, so
    // those three fields are the only difference allowed; the rest (the timeline, the clips, their times, the settings) must be deep-equal.
    const same0 = await tool(ctx, "MediaSave", {}, true);
    const unchanged = bytesOf(join(folder, EDIT));
    const textBefore = new TextDecoder().decode(projectBefore), textAfter = new TextDecoder().decode(unchanged);
    out(`no_change_save text=${same0.text.slice(0, 80)} sha_before=${sha(projectBefore)} sha_after=${sha(unchanged)} recorded_paths_before=${JSON.stringify(recordedPaths(textBefore))} after=${JSON.stringify(recordedPaths(textAfter))}`);
    if (same0.isError) fail(`MediaSave with no change: ${same0.text.slice(0, 200)}`);
    if (!same(projectBefore, unchanged)) {
      out(`no_change_diff ${describeDiff(textBefore, textAfter)}`);
      for (const l of jsonDiff(JSON.parse(textBefore), JSON.parse(textAfter))) out(`no_change_changed ${l}`);
    }
    const cmp = compareProjects(textBefore, textAfter);
    for (const l of cmp.ignored) out(`no_change_allowed ${l}`);
    if (cmp.differences.length > 0) fail(`a save with no change changed the project beyond its name and id counter: ${cmp.differences.slice(0, 5).join("; ")}`);
    if (cmp.afterNames.some((n) => n !== "Edit")) fail(`the saved project's names are ${JSON.stringify(cmp.afterNames)}, not "Edit" (the file's own name)`);
    if (JSON.stringify(recordedPaths(textBefore)) !== JSON.stringify(recordedPaths(textAfter))) fail("the saved project records its media differently");
    const edit = await editProject(ctx);
    const clips1 = await clipCount(ctx);
    const savedAgain = await tool(ctx, "MediaSave", {});
    if (!savedAgain.text.startsWith("Saved")) fail(`MediaSave: ${savedAgain.text.slice(0, 200)}`);
    const projectAfter = bytesOf(join(folder, EDIT));
    const pathsAfter = recordedPaths(new TextDecoder().decode(projectAfter));
    out(`project_before sha=${sha(unchanged)} after sha=${sha(projectAfter)} recorded_paths_after=${JSON.stringify(pathsAfter)}`);
    if (same(unchanged, projectAfter)) fail("the .fcproj on disk didn't change after the edit and the save");
    if (!pathsAfter.includes(CLIP)) fail(`the project saved in place no longer records the clip by its name beside it (${JSON.stringify(pathsAfter)})`);
    if (await dirtyDot(ctx, VIDEO)) fail("the panel still shows unsaved changes after the save");
    // Reopened: the edit is there.
    await freshEditor(ctx);
    await openFromFiles(ctx, EDIT);
    const reopened = await sayOpened(ctx, "reopened");
    const clipAgain = (reopened.media ?? []).find((r) => r.name === CLIP || r.path.endsWith(CLIP));
    const clips2 = await clipCount(ctx);
    const clipAfter = bytesOf(clipFile);
    out(`reopened clip_status=${clipAgain?.status} clips=${clips0}->${clips1}->${clips2} clip_after sha=${sha(clipAfter)}`);
    if (clipAgain?.status !== "online") fail(`the reopened project shows ${CLIP} ${clipAgain?.status ?? "absent"} (the open's steps: ${(reopened.beside?.steps ?? []).join(" | ").slice(0, 600)})`);
    if (clips2 !== clips1 || clips2 <= clips0) fail(`the reopened project doesn't show the edit (clips ${clips0} before, ${clips1} after the edit, ${clips2} reopened)`);
    if (!same(clipBefore, clipAfter)) fail(`${CLIP} on disk changed: media files are read-only`);
    return `media ${osName()}: the editor fetched through the engine and started (ready in ${ms} ms); ${EDIT} built from ${CLIP} and saved with the clip recorded as "${CLIP}"; opened from Files with the clip loaded (online) and no unsaved dot; ${edit} then MediaSave in place said "${savedAgain.text.slice(0, 50)}" (${sha(unchanged)} → ${sha(projectAfter)}); reopened it shows the edit (${clips0} → ${clips2} clips) and ${CLIP} is byte-identical (${sha(clipAfter)})`;
  })();
}

/** The open project's media as the person would see them, said in one line with the open's own steps (what was imported, relinked and
 *  dropped, and what failed): printed whether or not the row then passes, so a run that ends with the clip missing says where the open stopped. */
async function sayOpened(ctx: ExampleCtx, label: string): Promise<Inspected> {
  const now = await inspectProject(ctx);
  out(`${label} media=${JSON.stringify(now.media ?? []).slice(0, 400)} beside_loaded=${JSON.stringify(now.beside?.loaded ?? []).slice(0, 200)} beside_missing=${JSON.stringify(now.beside?.missing ?? [])}`);
  for (const line of now.beside?.steps ?? []) out(`${label} step: ${line}`);
  // How many panels (frames) the plugin's host half knows and which project each holds: a call can be answered by another one than the
  // call before it, and then the lines above would be about two different editors.
  const panels = await tool(ctx, "MediaStatus", { part: "panels" }).catch((e: unknown) => ({ text: `not readable: ${String(e).slice(0, 100)}` }));
  out(`${label} panels=${panels.text.replace(/\s+/g, " ").slice(0, 700)}`);
  return now;
}

/** The project opened from Files with its panel closed: the file waits for the editor (the host keeps it) and is handed over when the editor
 *  is ready. Done three times in a row, so the order that went wrong once in a while happens every time here. */
export async function mediaDeferredOpenStep(ctx: ExampleCtx): Promise<string> {
  if (process.env.PROOF_ROUNDS !== undefined) return "left out of the proof";
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("deferred", async () => {
    need();
    const said: string[] = [];
    const rounds = process.platform === "darwin" ? 5 : 3;
    for (let round = 1; round <= rounds; round++) {
      await closePanel(ctx, VIDEO);
      if (await isOpen(ctx, VIDEO)) fail("the Video panel wouldn't close");
      const answer = await openFromFiles(ctx, EDIT);
      said.push(answer.slice(0, 60));
      const now = await sayOpened(ctx, `deferred round=${round} answer="${answer.slice(0, 60)}"`);
      const rows = now.media ?? [];
      const clipRows = rows.filter((r) => r.name === CLIP || r.path.endsWith(CLIP));
      if (clipRows.length !== 1) fail(`round ${round}: the reopened project lists ${clipRows.length} ${CLIP} items, not one (${JSON.stringify(rows).slice(0, 300)}; the open's steps: ${(now.beside?.steps ?? []).join(" | ").slice(0, 600)})`);
      if (clipRows[0]!.status !== "online") fail(`round ${round}: the reopened project shows ${CLIP} ${clipRows[0]!.status} (the open's steps: ${(now.beside?.steps ?? []).join(" | ").slice(0, 600)})`);
      if (rows.length !== 1) fail(`round ${round}: the reopened project has ${rows.length} media items, not its one (${JSON.stringify(rows).slice(0, 300)})`);
    }
    return `media ${osName()}: ${EDIT} opened from Files with the Video panel closed, ${rounds} times over: each time the clip was found beside it, online, as the one item (the answers: ${said.join(" | ")})`;
  })();
}

/** Row 2: a project recording one clip inside its folder and two outside. */
export async function mediaFenceStep(ctx: ExampleCtx): Promise<string> {
  if (process.env.PROOF_ROUNDS !== undefined) return "left out of the proof";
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
    const log = capJson<{ project: string; read: string[]; refused: { recorded: string; why: string }[] } | null>(await tool(ctx, "MediaStatus", { part: "lastProjectMedia" }), "MediaStatus lastProjectMedia") ?? undefined;
    out(`host_read=${JSON.stringify(log?.read ?? [])} host_refused=${JSON.stringify(log?.refused ?? [])}`);
    const inside = await treePath(ctx, CLIP_IN);
    if (log === undefined || log.read.length !== 1 || log.read[0] !== inside) return fail(`the host half read ${JSON.stringify(log?.read)}, not only ${inside}`);
    if (log.refused.length !== 2) return fail(`the host half refused ${log.refused.length} names, not the two outside ones`);
    return `media ${osName()}: ${FENCE} opened: ${CLIP_IN} loaded from beside it (online); ${UP_NAME} ("${outsideUp}") refused as "${dots.why}" and ${ABS_NAME} (an absolute path) as "${abs.why}", both missing with the Import… choice; the host half read only ${inside}`;
  })();
}

/** Row 3: each offered export makes bytes; H.264 isn't offered; the others are tried and printed. */
export async function mediaExportStep(ctx: ExampleCtx): Promise<string> {
  if (process.env.PROOF_ROUNDS !== undefined) return "left out of the proof";
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("export", async () => {
    const folder = need();
    await freshEditor(ctx);
    await tool(ctx, "MediaOpen", { path: await treePath(ctx, EDIT) });
    await named(ctx, VIDEO, EDIT);
    const offered = capJson<{ offered?: { format: string; extension: string }[] }>(await tool(ctx, "MediaStatus", { part: "exports", app: "video" }), "MediaStatus exports").offered ?? [];
    out(`offered=${offered.map((o) => o.format).join(",")}`);
    // An empty list would let every check below pass with nothing tried.
    if (offered.length < 16 || !offered.some((o) => o.format === "gif")) fail(`Video offers ${offered.length} exports (${offered.map((o) => o.format).join(", ")}), not its sixteen`);
    if (offered.some((o) => /^(h264|h\.264|hevc|av1|mp4)$/i.test(o.format))) fail("an MP4 format is offered");
    // Is the panel's frame cross-origin isolated (the editor's H.264 encoder needs threads)? Seen from inside each frame of the plugin's layer.
    for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) {
      const info = await ctx.cdp.evaluate(d.session, "JSON.stringify({ href: location.href.slice(0, 120), crossOriginIsolated: self.crossOriginIsolated, sab: typeof SharedArrayBuffer, parentSame: window.parent === window, allowAttr: (window.frameElement && window.frameElement.getAttribute('allow')) || null, canvases: [...document.querySelectorAll('canvas')].map((c) => c.id) })").catch((e: unknown) => `error ${String(e).slice(0, 120)}`);
      out(`frame ${String(info)}`);
    }
    // H.264 to .mp4 through the editor's own command: tried and printed (the offered list changes only on a proven file).
    const mp4 = await tool(ctx, "MediaExecute", { command: "file.exportMedia", params: { format: "h264", path: "/exports/try-h264.mp4", range: "entire", wait: true } }, true);
    let mp4Head = "";
    if (!mp4.isError) {
      const h = await tool(ctx, "MediaInspect", { what: "head", path: "/exports/try-h264.mp4" }, true);
      try {
        const j = capJson<{ size: number; hex: string; text: string }>(h, "MediaInspect head");
        const bytes = new Uint8Array(j.hex.split(" ").map((x) => parseInt(x, 16)));
        mp4Head = ` size=${j.size} sniff=${sniff("m4a", bytes)} brand=${JSON.stringify(j.text.slice(8, 12))}`;
      } catch { mp4Head = ` head_unreadable=${h.text.slice(0, 100)}`; }
    }
    out(`try format=h264 ${mp4.isError ? `REFUSED ${mp4.text.slice(0, 240)}` : `EXPORTED${mp4Head}`}`);
    const failures: string[] = [];
    const lines: string[] = [];
    for (const o of offered) {
      const path = await treePath(ctx, `Export-${o.format}.${o.extension}`);
      const r = await tool(ctx, "MediaExport", { format: o.format, path }, true);
      const file = join(folder, `Export-${o.format}.${o.extension}`);
      const bytes = existsSync(file) ? bytesOf(file).length : 0;
      const seen = existsSync(file) ? sniff(sniffKey(o.format, o.extension), bytesOf(file)) : "no file";
      out(`export format=${o.format} bytes=${bytes} sniff=${seen} text=${r.text.slice(0, 120)}`);
      if (r.isError || bytes === 0) failures.push(`MediaExport ${o.format}: ${r.isError ? r.text.slice(0, 200) : "no file"}`);
      else if (seen !== "ok") failures.push(`the ${o.format} export isn't a ${o.format} file (${seen})`);
      else lines.push(`${o.format}=${bytes} sniff=ok`);
    }
    const want = "MP4 export isn't available in the panel yet; ProRes, DNxHR and the others are";
    const refusals: string[] = [];
    for (const f of ["h264", "hevc", "av1"]) {
      const r = await tool(ctx, "MediaExport", { format: f, path: await treePath(ctx, `Export-${f}.mp4`) }, true);
      if (!r.isError || !r.text.includes(want)) failures.push(`MediaExport ${f} wasn't refused in words a person understands (${r.text.slice(0, 200)})`);
      else if (existsSync(join(folder, `Export-${f}.mp4`))) failures.push(`a ${f} file was written`);
      else refusals.push(f);
    }
    if (failures.length > 0) fail(`${failures.length} export check(s) failed: ${failures.join(" | ")}`);
    out(`mp4_family_refused=${refusals.join(",")} said="${want}"`);
    return `media ${osName()}: offered ${offered.map((o) => o.format).join(", ")}; each wrote a file (${lines.join(", ")}); H264, HEVC and AV1 refused: "${want}"`;
  })();
}

/** Row 4: an unsaved edit discarded two ways; the file is unchanged and the next open is clean. */
export async function mediaDiscardStep(ctx: ExampleCtx): Promise<string> {
  if (process.env.PROOF_ROUNDS !== undefined) return "left out of the proof";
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
    const unsaved = capJson<{ video?: { unsaved?: boolean }[] }>(await tool(ctx, "MediaStatus", { part: "panels" }), "MediaStatus panels").video?.[0]?.unsaved;
    const clips2 = await clipCount(ctx);
    out(`next_open unsaved=${unsaved} dot=${await dirtyDot(ctx, VIDEO)} clips=${clips2}`);
    if (unsaved !== false || (await dirtyDot(ctx, VIDEO))) fail("the next open isn't clean");
    if (clips2 !== clips0) fail(`the next open shows ${clips2} clips, not the saved ${clips0}`);
    return `media ${osName()}: an unsaved edit was refused as "${refused.text.slice(0, 60)}", dropped by MediaOpen with discard (${EDIT} byte-identical ${sha(afterDiscard)}), edited again and dropped by Close anyway (still ${sha(afterClose)}); the next open is clean (${clips2} clips)`;
  })();
}

// ---- Motion (the second panel: EffectCraft) ----

const M_INTRO = "Intro.ecproj";
const M_OTHER = "Other.ecproj";
const M_FOOT = "Footage.ecproj";
const M_FOOT_COPY = "Footage-copy.ecproj";
/** A small, short composition: its renders take seconds, not minutes. */
const M_COMP = { width: 160, height: 90, frameRate: 10, duration: 1 };

const motionTool = (ctx: ExampleCtx, name: string, input: Record<string, unknown>, allowError = false) => tool(ctx, name, { app: "motion", ...input }, allowError);

/** Two saved .ecproj texts compared by meaning: only the footage items' `missing` flags (the editor sets one when it can't find a file) and the two
 *  fields that say which composition tabs are open (`activeComp`, `openComps`) are set aside, and listed when they differ; everything else must be
 *  deep-equal. `equalBytes` says whether the two files are the same bytes. */
export function compareEcproj(before: string, after: string): { equalBytes: boolean; differences: string[]; ignored: string[] } {
  const a = JSON.parse(before) as unknown;
  const b = JSON.parse(after) as unknown;
  const VIEW = ["activeComp", "openComps"] as const;
  const ignored: string[] = [];
  const strip = (x: unknown, at: string, side: "before" | "after"): unknown => {
    if (Array.isArray(x)) return x.map((v, i) => strip(v, `${at}[${i}]`, side));
    if (x === null || typeof x !== "object") return x;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
      const here = at === "" ? k : `${at}.${k}`;
      if ((k === "missing" && typeof v === "boolean") || (at === "" && (VIEW as readonly string[]).includes(k))) {
        if (side === "before") ignored.push(here);
        continue;
      }
      out[k] = strip(v, here, side);
    }
    return out;
  };
  const stripped = [strip(a, "", "before"), strip(b, "", "after")];
  // What was set aside counts only where the two differ.
  const get = (j: unknown, path: string): unknown => path.split(".").reduce<any>((x, k) => (x === undefined || x === null ? undefined : x[k]), j);
  const moved = ignored.filter((p) => JSON.stringify(get(a, p)) !== JSON.stringify(get(b, p))).map((p) => `${p}: ${JSON.stringify(get(a, p))?.slice(0, 40)} -> ${JSON.stringify(get(b, p))?.slice(0, 40)}`);
  return { equalBytes: before === after, differences: jsonDiff(stripped[0], stripped[1]), ignored: moved };
}

/** Closes the Video panel (its editor holds memory the second editor needs) and makes the coding session's tab. */
async function motionTab(ctx: ExampleCtx): Promise<string> {
  const state = (await ctx.rpc.request<{ plugin: { state: string } }>("plugin.get", { id: PLUGIN_ID }).catch(() => undefined))?.plugin.state;
  out(`plugin_state=${state}`);
  if (state !== "running") fail(`the bundled media plugin is ${state ?? "not installed"}, not running`);
  const code = await codingTab(ctx);
  await closePanel(ctx, VIDEO, true);
  return code;
}

/** The Motion panel's editor, fresh. */
const freshMotion = (ctx: ExampleCtx, discarding = true) => freshEditor(ctx, discarding, MOTION);

/** One real edit by the bot in Motion: a new composition, until the panel shows the unsaved dot. */
async function editMotion(ctx: ExampleCtx, name: string): Promise<void> {
  const r = await motionTool(ctx, "MediaExecute", { command: "comp.new", params: { name, ...M_COMP } }, true);
  const dot = await until(`the unsaved dot after comp.new ${name}`, 15_000, async () => ((await dirtyDot(ctx, MOTION)) ? true : undefined)).then(() => true, () => false);
  out(`motion edit comp.new ${name} isError=${r.isError} dirty=${dot}`);
  if (r.isError || !dot) fail(`the edit comp.new ${name} didn't mark the project as changed (${r.text.slice(0, 200)})`);
}

/** The two projects the rows open, made in the editor by the bot (no footage): saved as copies beside the other files. */
async function motionProjects(ctx: ExampleCtx): Promise<void> {
  const folder = need();
  if (existsSync(join(folder, M_INTRO)) && existsSync(join(folder, M_OTHER))) return;
  await freshMotion(ctx);
  const made = await motionTool(ctx, "MediaExecute", { command: "comp.new", params: { name: "Row", ...M_COMP } });
  out(`motion fixture comp.new=${made.text.replace(/\s+/g, " ").slice(0, 100)}`);
  const solid = await motionTool(ctx, "MediaExecute", { command: "layer.newSolid", params: { color: "#ff8800" } }, true);
  out(`motion fixture layer.newSolid isError=${solid.isError} ${solid.text.replace(/\s+/g, " ").slice(0, 100)}`);
  const first = await motionTool(ctx, "MediaSave", { path: await treePath(ctx, M_INTRO) });
  if (!first.text.startsWith("Saved")) fail(`MediaSave of ${M_INTRO}: ${first.text.slice(0, 200)}`);
  await motionTool(ctx, "MediaExecute", { command: "comp.new", params: { name: "Second", ...M_COMP } });
  const second = await motionTool(ctx, "MediaSave", { path: await treePath(ctx, M_OTHER) });
  if (!second.text.startsWith("Saved")) fail(`MediaSave of ${M_OTHER}: ${second.text.slice(0, 200)}`);
  for (const f of [M_INTRO, M_OTHER]) out(`motion fixture ${f} bytes=${bytesOf(join(folder, f)).length} head=${JSON.stringify(new TextDecoder().decode(bytesOf(join(folder, f)).subarray(0, 60)))}`);
}

/** Every frame of the plugin's layer: its isolation, as the editor's threads would see it. */
async function printFrames(ctx: ExampleCtx): Promise<void> {
  for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) {
    const info = await ctx.cdp.evaluate(d.session, "JSON.stringify({ href: location.href.slice(0, 120), crossOriginIsolated: self.crossOriginIsolated, sab: typeof SharedArrayBuffer, canvases: [...document.querySelectorAll('canvas')].map((c) => c.id) })").catch((e: unknown) => `error ${String(e).slice(0, 120)}`);
    out(`frame ${String(info)}`);
  }
}

/** Row 1 (Motion): the editor fetched and started; a footage-free project opened from Files; a save with no change; an edit saved in place. */
export async function mediaMotionOpenStep(ctx: ExampleCtx): Promise<string> {
  if (process.env.PROOF_ROUNDS !== undefined) return "left out of the proof";
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("motion-open", async () => {
    const code = await motionTab(ctx);
    out(`coding_session=${code}`);
    const folder = need();
    const ms = await editorUp(ctx, MOTION);
    const status = capJson<{ motion?: { editor?: string; downloaded?: string } }>(await motionTool(ctx, "MediaStatus", { part: "panels" }), "MediaStatus panels");
    out(`motion_panels=${JSON.stringify(status).slice(0, 300)}`);
    const first = capJson<{ restored?: boolean | null; project?: { dirty?: boolean; items?: number } }>(await motionTool(ctx, "MediaInspect", {}), "MediaInspect");
    out(`motion_start restored=${first.restored} blank_project_items=${first.project?.items} dirty=${first.project?.dirty}`);
    // A blank project, not the demo (which holds dozens of items).
    if ((first.project?.items ?? 99) > 5) fail(`the editor started on a project with ${first.project?.items} items, not a blank one (the blank-project flag didn't take)`);
    await motionProjects(ctx);
    await freshMotion(ctx);
    // A second start in the same origin, after a session was worked in: nothing of it is restored.
    const second = capJson<{ restored?: boolean | null; project?: { dirty?: boolean; items?: number } }>(await motionTool(ctx, "MediaInspect", {}), "MediaInspect");
    out(`motion_second_start restored=${second.restored} items=${second.project?.items} dirty=${second.project?.dirty}`);
    if (second.restored === true || (second.project?.items ?? 99) > 5 || second.project?.dirty === true) fail(`the second start brought an earlier session back (restored=${second.restored}, items=${second.project?.items}, dirty=${second.project?.dirty})`);
    const said = await openFromFiles(ctx, M_INTRO, MOTION);
    if (await dirtyDot(ctx, MOTION)) fail("the panel shows unsaved changes just after opening");
    const inspected = capJson<{ project?: { path?: string; dirty?: boolean; items?: number; byType?: Record<string, number> } }>(await motionTool(ctx, "MediaInspect", {}), "MediaInspect");
    out(`motion_opened said=${said} project=${JSON.stringify(inspected.project)}`);
    const before = bytesOf(join(folder, M_INTRO));
    const textBefore = new TextDecoder().decode(before);
    out(`motion_project_before sha=${sha(before)} bytes=${before.length}`);
    // A save with no change.
    const same0 = await motionTool(ctx, "MediaSave", {}, true);
    if (same0.isError) fail(`MediaSave with no change: ${same0.text.slice(0, 200)}`);
    if (!same0.text.includes("(Motion)")) fail(`the save's answer doesn't name its panel: ${same0.text.slice(0, 120)}`);
    const unchanged = bytesOf(join(folder, M_INTRO));
    const cmp = compareEcproj(textBefore, new TextDecoder().decode(unchanged));
    out(`motion_no_change_save text=${same0.text.slice(0, 80)} equal_bytes=${cmp.equalBytes} sha_before=${sha(before)} sha_after=${sha(unchanged)}`);
    for (const l of cmp.ignored) out(`motion_no_change_ignored ${l}`);
    for (const l of cmp.differences.slice(0, 12)) out(`motion_no_change_changed ${l}`);
    if (cmp.differences.length > 0) fail(`a save with no change changed the project beyond the footage flags and the open tabs: ${cmp.differences.slice(0, 5).join("; ")}`);
    // The bot's edit, saved in place.
    await editMotion(ctx, "Edited");
    const saved = await motionTool(ctx, "MediaSave", {});
    if (!saved.text.startsWith("Saved")) fail(`MediaSave: ${saved.text.slice(0, 200)}`);
    const after = bytesOf(join(folder, M_INTRO));
    out(`motion_project_after sha=${sha(after)} bytes=${after.length} has_edit=${new TextDecoder().decode(after).includes("Edited")}`);
    if (same(unchanged, after)) fail(`${M_INTRO} on disk didn't change after the edit and the save`);
    if (!new TextDecoder().decode(after).includes("Edited")) fail(`${M_INTRO} on disk doesn't hold the edit`);
    if (await dirtyDot(ctx, MOTION)) fail("the panel still shows unsaved changes after the save");
    return `media ${osName()}: Motion fetched through the engine and started (ready in ${ms} ms, no ready event, blank project, a second start restored=${second.restored}); ${M_INTRO} built by the bot (no footage) opened from Files; a save with no change in place: equal_bytes=${cmp.equalBytes}, same by meaning (set aside only ${cmp.ignored.length === 0 ? "nothing that differed" : cmp.ignored.join(", ")}); the bot's edit then MediaSave in place said "${saved.text.slice(0, 60)}" (${sha(unchanged)} → ${sha(after)})`;
  })();
}

/** The sentence the person and the bot are told when a project that records footage is saved over its own file. */
export const SAVE_GUARD_SENTENCE = "This project records footage, and Motion can't relink footage, so it is never saved over its own file; use Save as to write a copy at another path.";

/** The footage items a saved .ecproj holds, by name and flag, from its own item list (printed as evidence). */
export function footageItems(text: string): { name: string; missing: unknown }[] {
  const items = (JSON.parse(text) as { items?: Record<string, { name?: string; kind?: { type?: string; missing?: unknown } }> }).items ?? {};
  return Object.values(items).filter((i) => i.kind?.type === "Footage").map((i) => ({ name: String(i.name), missing: i.kind?.missing }));
}

/** Row 2 (Motion): the save guard (red-first: this row is committed before the guard). */
export async function mediaMotionGuardStep(ctx: ExampleCtx): Promise<string> {
  if (process.env.PROOF_ROUNDS !== undefined) return "left out of the proof";
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("motion-guard", async () => {
    await motionTab(ctx);
    const folder = need();
    await freshMotion(ctx);
    // The project: a still imported into the blank project by the bot (only read), saved as a copy: a project that records footage.
    const imp = await motionTool(ctx, "MediaOpen", { path: await treePath(ctx, CLIP) });
    if (!/^Imported/.test(imp.text)) fail(`MediaOpen of ${CLIP}: ${imp.text.slice(0, 200)}`);
    const own = await treePath(ctx, M_FOOT);
    const made = await motionTool(ctx, "MediaSave", { path: own });
    if (!made.text.startsWith("Saved")) fail(`MediaSave of ${M_FOOT}: ${made.text.slice(0, 200)}`);
    const fileText = new TextDecoder().decode(bytesOf(join(folder, M_FOOT)));
    out(`motion_footage_project footage_items=${JSON.stringify(footageItems(fileText))} records_footage=${recordsFootage(bytesOf(join(folder, M_FOOT)))}`);
    if (!recordsFootage(bytesOf(join(folder, M_FOOT)))) fail(`${M_FOOT} doesn't record the still as footage (the editor's file has ${JSON.stringify(footageItems(fileText))})`);
    // Opened again from Files: the footage is missing (never relinked), and a save in place is refused.
    await freshMotion(ctx);
    await openFromFiles(ctx, M_FOOT, MOTION);
    const rows = capJson<{ media?: { name: string; status: string }[] }>(await motionTool(ctx, "MediaInspect", { what: "media" }), "MediaInspect media").media ?? [];
    out(`motion_footage_opened media=${JSON.stringify(rows).slice(0, 300)}`);
    const before = bytesOf(join(folder, M_FOOT));
    out(`motion_footage_before sha=${sha(before)} bytes=${before.length}`);
    for (const [label, input] of [["no path", {}], ["its own path", { path: own }]] as const) {
      const r = await motionTool(ctx, "MediaSave", input, true);
      out(`motion_guard ${label} isError=${r.isError} text=${r.text.slice(0, 220)}`);
      if (!r.isError || !r.text.includes(SAVE_GUARD_SENTENCE)) fail(`MediaSave with ${label} wasn't refused with the sentence (${r.text.slice(0, 220)})`);
      if (!same(before, bytesOf(join(folder, M_FOOT)))) fail(`${M_FOOT} on disk changed though MediaSave with ${label} was refused`);
    }
    const note = (await inLayer<string>(ctx, "(document.querySelector('[data-media-panel=effectcraft] [data-media-note]') || {}).textContent || ''"))?.value ?? "";
    out(`motion_guard panel_note=${note.slice(0, 200)}`);
    // A Save as to another path is written, and records the footage; the original is untouched.
    const copy = await motionTool(ctx, "MediaSave", { path: await treePath(ctx, M_FOOT_COPY) });
    if (!copy.text.startsWith("Saved")) fail(`MediaSave as ${M_FOOT_COPY}: ${copy.text.slice(0, 200)}`);
    const copied = bytesOf(join(folder, M_FOOT_COPY));
    out(`motion_save_as bytes=${copied.length} records_footage=${recordsFootage(copied)} original_sha=${sha(bytesOf(join(folder, M_FOOT)))}`);
    if (!recordsFootage(copied)) fail(`${M_FOOT_COPY} doesn't record the footage`);
    if (!same(before, bytesOf(join(folder, M_FOOT)))) fail(`${M_FOOT} changed when its copy was written`);
    return `media ${osName()}: ${M_FOOT} (records ${footageItems(fileText).map((f) => f.name).join(", ")}) opened from Files with its footage ${rows.map((r) => r.status).join("/") || "missing"}; MediaSave with no path and to its own path each refused with "${SAVE_GUARD_SENTENCE}" and the file byte-identical (${sha(before)}); Save as ${M_FOOT_COPY} written (${copied.length} bytes, records the footage)`;
  })();
}

/** Row 3 (Motion): each offered render written through MOSS's files and sniffed; MP4 refused. */
export async function mediaMotionRenderStep(ctx: ExampleCtx): Promise<string> {
  if (process.env.PROOF_ROUNDS !== undefined) return "left out of the proof";
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("motion-render", async () => {
    await motionTab(ctx);
    const folder = need();
    await motionProjects(ctx);
    await freshMotion(ctx);
    const opened = await motionTool(ctx, "MediaOpen", { path: await treePath(ctx, M_INTRO) });
    if (!opened.text.startsWith("Opened")) fail(`MediaOpen: ${opened.text.slice(0, 200)}`);
    await named(ctx, MOTION, M_INTRO);
    await printFrames(ctx);
    const offered = capJson<{ offered?: { format: string; extension: string }[] }>(await motionTool(ctx, "MediaStatus", { part: "exports", app: "motion" }), "MediaStatus exports").offered ?? [];
    out(`motion_offered=${offered.map((o) => o.format).join(",")}`);
    if (offered.map((o) => o.format).join(",") !== "gif,webm") fail(`Motion offers ${offered.map((o) => o.format).join(", ")}, not gif and webm`);
    const failures: string[] = [];
    const lines: string[] = [];
    for (const o of offered) {
      const name = `Render-${o.format}.${o.extension}`;
      const t0 = Date.now();
      // The render's default size (the composition's own: the comp is small, so this is quick).
      const r = await motionTool(ctx, "MediaExport", { format: o.format, path: await treePath(ctx, name) }, true);
      const file = join(folder, name);
      const bytes = existsSync(file) ? bytesOf(file).length : 0;
      const seen = existsSync(file) ? sniff(sniffKey(o.format, o.extension), bytesOf(file)) : "no file";
      out(`render format=${o.format} bytes=${bytes} sniff=${seen} ms=${Date.now() - t0} text=${r.text.slice(0, 120)}`);
      if (r.isError || bytes === 0) failures.push(`MediaExport ${o.format}: ${r.isError ? r.text.slice(0, 200) : "no file"}`);
      else if (seen !== "ok") failures.push(`the ${o.format} render isn't a ${o.format} file (${seen})`);
      else lines.push(`${o.format}=${bytes} sniff=ok`);
    }
    // Not offered: a PNG sequence (many files), and the MP4 formats, refused in words.
    const png = await motionTool(ctx, "MediaExport", { format: "png", path: await treePath(ctx, "Render-png.png") }, true);
    if (!png.isError || !png.text.includes("isn't an export Motion offers")) failures.push(`a PNG sequence wasn't refused as not offered (${png.text.slice(0, 160)})`);
    const want = "MP4 export isn't available in the panel yet; GIF and WebM are";
    const refusals: string[] = [];
    for (const f of ["h264", "hevc", "av1", "mp4"]) {
      const r = await motionTool(ctx, "MediaExport", { format: f, path: await treePath(ctx, `Render-${f}.mp4`) }, true);
      if (!r.isError || !r.text.includes(want)) failures.push(`MediaExport ${f} wasn't refused in words a person understands (${r.text.slice(0, 200)})`);
      else if (existsSync(join(folder, `Render-${f}.mp4`))) failures.push(`a ${f} file was written`);
      else refusals.push(f);
    }
    out(`motion_dirty_after_renders=${await dirtyDot(ctx, MOTION)} mp4_refused=${refusals.join(",")} said="${want}"`);
    if (failures.length > 0) fail(`${failures.length} render check(s) failed: ${failures.join(" | ")}`);
    return `media ${osName()}: Motion offers ${offered.map((o) => o.format).join(", ")}; each wrote one file through MOSS's files (${lines.join(", ")}); a PNG sequence is not offered; ${refusals.join(", ")} refused: "${want}"`;
  })();
}

/** Row 4 (Motion): B over an edited A is refused, then opened with discard. */
export async function mediaMotionDiscardStep(ctx: ExampleCtx): Promise<string> {
  if (process.env.PROOF_ROUNDS !== undefined) return "left out of the proof";
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("motion-discard", async () => {
    await motionTab(ctx);
    const folder = need();
    await motionProjects(ctx);
    await freshMotion(ctx);
    const intro = await treePath(ctx, M_INTRO);
    const other = await treePath(ctx, M_OTHER);
    const opened = await motionTool(ctx, "MediaOpen", { path: intro });
    if (!opened.text.startsWith("Opened")) fail(`MediaOpen of ${M_INTRO}: ${opened.text.slice(0, 200)}`);
    await named(ctx, MOTION, M_INTRO);
    const before = bytesOf(join(folder, M_INTRO));
    await editMotion(ctx, "Unsaved");
    const refused = await motionTool(ctx, "MediaOpen", { path: other }, true);
    out(`motion_refused_without_discard=${refused.isError} text=${refused.text.slice(0, 160)}`);
    const want = `${M_INTRO} has unsaved changes. Save it first, or pass discard: true`;
    if (!refused.isError || refused.text !== want) fail(`opening over the unsaved edit wasn't refused with "${want}" (${refused.text.slice(0, 200)})`);
    if (!same(before, bytesOf(join(folder, M_INTRO)))) fail(`${M_INTRO} on disk changed though the open was refused`);
    const dropped = await motionTool(ctx, "MediaOpen", { path: other, discard: true });
    if (!dropped.text.startsWith("Opened")) fail(`MediaOpen with discard: ${dropped.text.slice(0, 200)}`);
    await named(ctx, MOTION, M_OTHER);
    await until("the panel clean again", 60_000, async () => ((await stateOf(ctx, MOTION))?.value === "ready" && !(await dirtyDot(ctx, MOTION)) ? true : undefined));
    const afterDiscard = bytesOf(join(folder, M_INTRO));
    const unsaved = capJson<{ motion?: { unsaved?: boolean }[] }>(await motionTool(ctx, "MediaStatus", { part: "panels" }), "MediaStatus panels").motion?.[0]?.unsaved;
    out(`motion_after_discard intro_sha=${sha(afterDiscard)} unsaved=${unsaved} dot=${await dirtyDot(ctx, MOTION)}`);
    if (!same(before, afterDiscard)) fail(`${M_INTRO} on disk changed though the edit was discarded`);
    if (unsaved !== false) fail("the project opened after the discard isn't clean");
    await closePanel(ctx, MOTION, true);
    return `media ${osName()}: an unsaved edit in Motion was refused as "${refused.text.slice(0, 70)}", ${M_INTRO} byte-identical (${sha(afterDiscard)}); MediaOpen with discard opened ${M_OTHER}, clean`;
  })();
}

/** The person's save key in Motion and in Video. */
export async function mediaKeyStep(ctx: ExampleCtx): Promise<string> {
  return guard("save-key", async () => {
    await motionTab(ctx);
    const folder = need();
    await motionProjects(ctx);
    await closePanel(ctx, MOTION, true);
    const seen: string[] = [], rounds = Number(process.env.PROOF_ROUNDS ?? "60"), end = Date.now() + 28 * 60_000;
    let left = 0, asked = 0, copies = 0, n = 0;
    for (; n < rounds && Date.now() < end; n++) {
      const video = n % 2 === 1, p = video ? VIDEO : MOTION, app = video ? "video" : "motion", name = video ? `Round-${n}.fcproj` : `Round-${n}.ecproj`, file = join(folder, name);
      writeFileSync(file, bytesOf(join(folder, video ? EDIT : M_INTRO)));
      const was = sha(bytesOf(file));
      await editorUp(ctx, p);
      await tool(ctx, "MediaOpen", { app, path: await treePath(ctx, name), discard: true });
      await named(ctx, p, name);
      if (video) { await tool(ctx, "MediaExecute", { app, command: "sequence.addEdit", params: { seconds: 0.5 } }, true); await clipCount(ctx); }
      await tool(ctx, "MediaExecute", video ? { app, command: "sequence.addEdit", params: { seconds: 0.75 } } : { app, command: "comp.new", params: { name: "Round", ...M_COMP } }, true);
      const at = Date.now();
      await until("the unsaved dot", 20_000, async () => ((await dirtyDot(ctx, p)) ? true : undefined));
      const wait = video ? 600 + Math.random() * 1_500 : 2_300 + Math.random() * 2_500;
      await sleep(Math.max(0, at + wait - Date.now()));
      const kept = (await inLayer<string>(ctx, `(document.querySelector('${p.root}') || { dataset: {} }).dataset.kept || ''`))?.value;
      if (kept === "current" || kept === "behind") copies++;
      for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) await ctx.cdp.evaluate(d.session, `(document.querySelector('${p.root} canvas') && void window.${p.app}.execute("file.save", {}), true)`).catch(() => undefined);
      await until(`${name} written`, 60_000, async () => (sha(bytesOf(file)) !== was ? true : undefined));
      await until("the dot gone", 45_000, async () => ((await dirtyDot(ctx, p)) ? undefined : true));
      const saved = Date.now() - at, trace = async () => (await inLayer<string>(ctx, `document.querySelector('${p.root}') ? (globalThis.__kt || []).join('; ') : undefined`))?.value;
      const before = await trace();
      await closePanel(ctx, p);
      await editorUp(ctx, p);
      await sleep(2_500);
      const offer = await inLayerHas(ctx, "[data-kept-keep]"), back = await dirtyDot(ctx, p);
      if (offer || back) {
        left++;
        console.error(`TRACE round ${n} ${app} BEFORE ${before} AFTER ${await trace()}`);
        seen.push(`round ${n} ${app} before=${kept} pressed=${Math.round(wait)} saved=${saved} offer=${offer} back=${back}`);
        if (offer) { asked++; await inLayer(ctx, "document.querySelector('[data-kept-discard]').click()"); await sleep(500); }
      }
      out(`PROOF round ${n} ${app} before=${kept || "none"} pressed_after=${Math.round(wait)} saved_after=${saved} asked=${offer} back=${back}`);
      await closePanel(ctx, p, true);
    }
    out(`PROOF ${process.env.PROOF_KEEPER}: ${n} rounds, ${copies} with a copy before the save, ${left} came back or asked (${asked} asked): ${seen.join(" | ")}`);
    return `proof: ${left} of ${n}`;
  })();
}

/** The last row: an unsaved project comes back after its page stopped. */
export async function mediaKeptStep(ctx: ExampleCtx): Promise<string> {
  if (process.env.PROOF_ROUNDS !== undefined) return "left out of the proof";
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("kept", async () => {
    const folder = need(), of = (p: PanelSel) => ({ plugin: PLUGIN_ID, root: p.root, title: p.title }), note = (p: PanelSel) => `${p.root} [data-media-note]`;
    const video = join(folder, EDIT), videoBefore = bytesOf(video);
    if (await isOpen(ctx, MOTION)) await closePanel(ctx, MOTION, true);
    await freshEditor(ctx, true);
    await tool(ctx, "MediaOpen", { path: await treePath(ctx, EDIT) });
    await named(ctx, VIDEO, EDIT);
    const clips0 = await clipCount(ctx);
    await editProject(ctx);
    const edited = await clipCount(ctx), videoMs = await copied(ctx, of(VIDEO));
    await stopPage(ctx, of(VIDEO));
    const said = await cameBack(ctx, of(VIDEO), note(VIDEO), "video");
    await named(ctx, VIDEO, EDIT);
    const clips1 = await clipCount(ctx), missing = await inLayerHas(ctx, `${VIDEO.root} [data-media-missing]`);
    out(`kept video copied_after_ms=${videoMs} clips=${clips0}->${edited} back=${clips1} missing=${missing} said=${said}`);
    if (clips1 !== edited || !(await dirtyDot(ctx, VIDEO))) fail(`the project that came back has ${clips1} clips, not the ${edited} it had, or says it is saved`);
    if (missing) fail("the project came back without its clip");
    if (!same(videoBefore, bytesOf(video))) fail("the .fcproj on disk changed though nothing was saved");
    await tool(ctx, "MediaSave", {});
    if (same(videoBefore, bytesOf(video))) fail("the save of the project that came back wrote nothing");
    await closePanel(ctx, VIDEO);

    await motionProjects(ctx);
    const motion = join(folder, M_INTRO), motionBefore = bytesOf(motion);
    await freshMotion(ctx);
    await motionTool(ctx, "MediaOpen", { path: await treePath(ctx, M_INTRO) });
    await named(ctx, MOTION, M_INTRO);
    await editMotion(ctx, "Kept comp");
    const motionMs = await copied(ctx, of(MOTION));
    await stopPage(ctx, of(MOTION));
    const told = await cameBack(ctx, of(MOTION), note(MOTION), "motion");
    await named(ctx, MOTION, M_INTRO);
    if (!same(motionBefore, bytesOf(motion))) fail("the .ecproj on disk changed though nothing was saved");
    await motionTool(ctx, "MediaSave", {});
    const after = new TextDecoder().decode(bytesOf(motion));
    out(`kept motion copied_after_ms=${motionMs} comp_in_file=${after.includes("Kept comp")} said=${told}`);
    if (!after.includes("Kept comp")) fail("the saved project doesn't hold the composition that came back");
    await closePanel(ctx, MOTION);
    return `media ${osName()}: Video after its page stopped: "${said}", ${clips1} clips as before the stop, its clip loaded, and MediaSave wrote ${EDIT}; Motion: "${told}", the new composition in the saved ${M_INTRO}`;
  })();
}
