// The Creative tools a bot calls (`mcp__creative__*`): each one is relayed to the panel frame of the editor it names, over
// that frame's channel, and answered with what the editor said, or plainly with why it couldn't be (no panel open, the
// panel not showing, the editor not downloaded or not started). A save is reported only once it was written.
import type { DownloadStatus } from "@waifucave/moss-plugin-sdk";
import { APPS, appForFile, appNamed, baseName, extOf, samePath, type CreativeApp } from "../shared/apps";
import { copyFormat, inPlaceRefusal, looksLike, SVG_NOTE } from "../shared/save";
import type { SaveAnswer, ToPanel } from "../shared/wire";
import { fitted } from "../../office/shared/fit";
import { changedText, hashOf, type Changed } from "../../office/shared/last-saved";
import { isPicked } from "../../office/shared/picked";
import { changedSince, readForPanel, writeDocument, type FileCalls } from "./files";
import { RELAY_TIMEOUT_MS, sessionOf, type Frame, type Frames } from "./frames";
import type { Photo } from "./photo";
import { libraryAdd, libraryBackup, libraryCommands, libraryExecute, libraryExport, libraryInspect, libraryList, libraryRestore, libraryStatus, Refusal as LibraryRefusal, type BackupStore } from "./library";

export interface ToolDef { name: string; description: string; inputSchema: Record<string, unknown>; annotations?: Record<string, unknown> }
export type ToolContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export interface ToolResult { content: ToolContent[]; isError?: boolean }

export interface ToolDeps {
  frames: Frames;
  files: FileCalls;
  downloads: { status(name: string): Promise<DownloadStatus> };
  /** The Photo tools (photo.ts): PhotoCraft's command-line program, with no panel. */
  photo?: Photo;
  /** The Photo library's tools (library.ts): its backup store and the ordinary card that asks the person. */
  library?: { store: BackupStore; confirm?: (text: string) => Promise<boolean> };
  /** The session a call comes from (`api.tools.currentCaller`). */
  caller?: () => Promise<string>;
  /** The relay's limit (tests shorten it). */
  timeoutMs?: number;
  /** The limit of a relayed save or copy, which takes longer than any other call (tests shorten it). */
  saveTimeoutMs?: number;
  /** How long a discard waits for the restarted editor (RESTART_WAIT_MS). */
  restartWaitMs?: number;
}

/** How long CreativeSave waits for the panel: above its worst case, every step of which is bounded (the editor's save and
 *  a fallback copy, EDITOR_SAVE_MAX_MS 74 s, or Photo's, PHOTO_SAVE_MS 120 s and its file, then the write, WRITE_MAX_MS 150 s), so the panel always
 *  answers first. */
export const SAVE_RELAY_MS = 300_000;
export const RESTART_WAIT_MS = 60_000;
/** How long CreativeStatus asks an editor for a document's name it hasn't been told. */
export const STATUS_ASK_MS = 3_000;

const APP_PARAM = { type: "string", description: "The editor: vector, pdf, design or photo (vectorcraft, pdfcraft, figcraft, photocraft also work)." };
const PHOTO_PATH = { type: "string", description: "The picture the program works on (opened if it isn't already). Without it: the one this session used last." };
const SHOW_PARAM = { type: "boolean", description: "Open it in the panel the person has in view, when this session has none of its own." };
const REPLACE_PARAM = { type: "boolean", description: "Write over a file that is already at `path` and isn't the open document, or over the document's own file when it was changed since. Never over a picture that was opened in Photo." };
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, ...(required.length > 0 ? { required } : {}), additionalProperties: false });

export const TOOLS: readonly ToolDef[] = [
  { name: "CreativeStatus", description: "Which Creative panels (Vector, PDF, Design, Photo) are open and showing, and each one's open file and unsaved state. Their editors are bundled with MOSS.", inputSchema: obj({}), annotations: { readOnlyHint: true } },
  { name: "CreativeOpen", description: "Opens a .svg, .ai, .eps, .pdf or .vectorcraft file in Vector, a .pdf file in PDF (the default for .pdf), a .figcraft, .fig or .json file in Design, or a picture (.psd, .png, .jpg, .webp, .tif, .bmp, .gif) in Photo, in its editor's panel. If the panel isn't open, the file waits there and the answer says to ask the person to open the panel. When only another session has the panel, that one is left alone: a picture is opened as a copy for the Photo tools, another file is refused, and `show: true` opens it there.", inputSchema: obj({ path: { type: "string", description: "The file's path." }, app: APP_PARAM, show: SHOW_PARAM, discard: { type: "boolean", description: "Replace a document with unsaved changes (they are lost; the replaced one is closed in the editor)." } }, ["path"]) },
  { name: "CreativeCommands", description: "The editor's commands (ids, titles and parameters), optionally only those matching `search`. Use them with CreativeExecute.", inputSchema: obj({ app: APP_PARAM, search: { type: "string" } }, ["app"]), annotations: { readOnlyHint: true } },
  { name: "CreativeInspect", description: "The open document's structure (`what: \"document\"`, the default) or the editor's interface state (`\"ui\"`), as JSON.", inputSchema: obj({ app: APP_PARAM, what: { type: "string", enum: ["document", "ui"] }, params: { type: "object" } }, ["app"]), annotations: { readOnlyHint: true } },
  { name: "CreativeExecute", description: "Runs one of the editor's commands (from CreativeCommands) on the open document, with its parameters.", inputSchema: obj({ app: APP_PARAM, command: { type: "string" }, params: { type: "object" } }, ["app", "command"]) },
  { name: "CreativeRequest", description: "Calls a method of the editor's control channel and answers its result. PDF: ui.state, ui.commands, ui.command {id}, ui.inspect {query}, ui.click {label}. Vector: ui.inspect, engine.commands, ui.menu.list, ui.tool.list, ui.tool.select {tool}, ui.render {artboard, scale, data: true}, ui.dialog.confirm, ui.dialog.cancel. Design and Photo: ui.inspect.", inputSchema: obj({ app: APP_PARAM, method: { type: "string" }, params: { type: "object" } }, ["app", "method"]) },
  { name: "CreativeScreenshot", description: "A picture of the editor as it is drawn now.", inputSchema: obj({ app: APP_PARAM }, ["app"]), annotations: { readOnlyHint: true } },
  { name: "CreativeSave", description: "Saves the open document. PDF and Design with no path: to the document's own .pdf or .figcraft. Vector never saves in place: a path ending .svg is always needed (a Save as; an .ai, .eps, .pdf or .vectorcraft is saved as .svg only). Design never writes a .fig or a .json in place: save a .figcraft, or export a .fig, .png, .jpg, .webp, .svg or .pdf under another name. With a path: the file there, in the format its extension names (it may be the file that was opened, except for a picture in Photo). A file that is already there and isn't the open document is refused without `replace: true`.", inputSchema: obj({ app: APP_PARAM, path: { type: "string" }, replace: REPLACE_PARAM }, ["app"]) },
  // Photo: PhotoCraft's own command-line program on a session's own copy of a picture, one process per call, no panel.
  { name: "PhotoStatus", description: "Whether PhotoCraft's command-line program is downloaded, and the picture this session has open in it (and whether it has unsaved edits). Never asks for the download.", inputSchema: obj({}), annotations: { readOnlyHint: true } },
  { name: "PhotoOpen", description: "Opens a .png, .jpg, .webp, .tif, .bmp, .gif, .psd or .pcraft file for editing without a panel: PhotoCraft's command-line program works on a copy that is this session's own. The first PhotoOpen or PhotoExecute asks the person to download the program.", inputSchema: obj({ path: { type: "string", description: "The picture's path." }, discard: { type: "boolean", description: "Drop this session's unsaved edits to it and read the file again." } }, ["path"]) },
  { name: "PhotoCommands", description: "PhotoCraft's commands (ids, titles), optionally only those matching `search`. Use them with PhotoExecute. Never asks for the download.", inputSchema: obj({ search: { type: "string" }, path: PHOTO_PATH }), annotations: { readOnlyHint: true } },
  { name: "PhotoInspect", description: "The open picture's size, mode and layers, as JSON. Never asks for the download.", inputSchema: obj({ path: PHOTO_PATH }), annotations: { readOnlyHint: true } },
  { name: "PhotoExecute", description: "Runs one PhotoCraft command (from PhotoCommands, e.g. image.adjustments.invert) on the open picture's copy, with its parameters. Layers stay from one command to the next: the command works on the top one, or on the one `layer` names; a layer.select of its own isn't kept. PhotoSave writes the result.", inputSchema: obj({ command: { type: "string" }, params: { type: "object" }, layer: { anyOf: [{ type: "integer" }, { type: "string" }], description: "The layer to work on: its id, or its name (the topmost of that name). For this command only." }, path: PHOTO_PATH }, ["command"]) },
  { name: "PhotoSave", description: "Saves the open picture. With no path: a .psd or .pcraft over its own file; any other picture stays as it is and a .psd is written beside it, which is the document from then on. With a path: a copy made in the format its extension names (.png, .jpg, .webp, .tif, .bmp, .gif, .psd), never over the picture that was opened; a file that is already there is refused without `replace: true`.", inputSchema: obj({ path: { type: "string" }, replace: REPLACE_PARAM }) },
  // Photo library: LightCraft's own web build in its panel, a library of photos (a copy of each is added; nothing here writes over a photo).
  { name: "LibraryStatus", description: "The Photo library: whether its panel is open and showing, how many photos it holds, and whether the library is backed up (size, when) or the backup could not be written. Its editor is bundled with MOSS.", inputSchema: obj({}), annotations: { readOnlyHint: true } },
  { name: "LibraryAdd", description: "Adds a photo (.jpg, .png, .webp, .tif; RAW is untested) to the library: a copy inside the library's own storage; the file on disk is never changed. Needs the Photo library panel open and showing.", inputSchema: obj({ path: { type: "string", description: "The photo's path." } }, ["path"]) },
  { name: "LibraryList", description: "The library's photos (id, file name, size, edited), optionally only those whose name contains `search`. Every photo in it was added by the person or a bot; a new library is empty.", inputSchema: obj({ search: { type: "string" }, limit: { type: "number", description: "At most this many lines (default 20, at most 50)." }, after: { type: "number", description: "The id of the last photo you have: the ones listed after it." } }), annotations: { readOnlyHint: true } },
  { name: "LibraryInspect", description: "One photo's file name, size, exposure and edits, in a few lines. All its settings: LibraryExecute develop.get {id}.", inputSchema: obj({ id: { type: "number" } }, ["id"]), annotations: { readOnlyHint: true } },
  { name: "LibraryCommands", description: "The Photo library editor's commands (ids, titles and parameters), optionally only those matching `search`. Use them with LibraryExecute.", inputSchema: obj({ search: { type: "string" } }), annotations: { readOnlyHint: true } },
  { name: "LibraryExecute", description: "Runs one of the editor's commands (from LibraryCommands) on the library (for example develop.set {values: {\"light.exposure\": 0.8}, ids: [id]}). develop.controls names every setting with its range, develop.get {id} reads a photo's, develop.adjust {control, delta} moves one, library.select {ids} selects, photo.rate {rating} rates the selected ones, edit.undo undoes. Backup and restore have their own tools.", inputSchema: obj({ command: { type: "string" }, params: { type: "object" } }, ["command"]) },
  { name: "LibraryExport", description: "Exports one photo (its edits applied) to a NEW file: .jpg, .png, .tif or .webp by the path's extension. A path that already exists, the photo the library took in included, is refused.", inputSchema: obj({ id: { type: "number" }, path: { type: "string", description: "The new file's path." } }, ["id", "path"]) },
  { name: "LibraryBackup", description: "Writes the library's backup (a .zip) to a new file through MOSS's files.", inputSchema: obj({ path: { type: "string", description: "The new .zip file's path." } }, ["path"]) },
  { name: "LibraryRestore", description: "Restores the library from a backup .zip: asks the person first. The panel then shows the backup's library.", inputSchema: obj({ path: { type: "string", description: "The backup's path." } }, ["path"]) },
];

export const READ_ONLY_TOOLS = TOOLS.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name);

const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });
const json = (v: unknown): string => {
  try {
    return JSON.stringify(v ?? null, null, 1);
  } catch {
    return String(v);
  }
};
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

class Refusal extends Error {}
const refuse = (m: string): never => {
  throw new Refusal(m);
};

function appOf(args: Record<string, unknown>): CreativeApp {
  const name = typeof args.app === "string" ? args.app : "";
  return appNamed(name) ?? refuse(`there's no Creative editor called "${name.slice(0, 40)}": use vector, pdf, design or photo`);
}

type Served = ToolDeps & { /** The calling session, when it is known. */ me?: string };
const own = (d: Served, f: Frame): boolean => d.me === undefined || sessionOf(f) === d.me;
const panelOf = (d: Served, app: CreativeApp, f: Frame): string => `the ${app.title} panel${own(d, f) ? "" : sessionOf(f) === undefined ? " of another session" : ` of session ${sessionOf(f)}`}`;
/** The panel an answer about an open or a save names: by its title, and the session when it isn't the caller's own. */
const whereOf = (d: Served, app: CreativeApp, f: Frame): string => (own(d, f) ? app.title : panelOf(d, app, f));
/** The first line of an answer about a panel's document: which one it is. */
const lineOf = (d: Served, app: CreativeApp, f: Frame): string => `In ${f.state?.name || (f.state?.target !== undefined ? baseName(f.state.target) : "a document with no file yet")} (${panelOf(d, app, f)}):`;

/** The panel a call goes to: the calling session's own (one in view first, then the one used last), else the one `Frames.choose` finds. */
async function chosen(d: Served, app: CreativeApp): Promise<Frame | undefined> {
  const mine = d.me === undefined ? [] : d.frames.list(app.id).filter((f) => sessionOf(f) === d.me);
  return mine.sort((a, b) => Number(a.state?.hidden === true) - Number(b.state?.hidden === true) || (b.state?.activeAt ?? 0) - (a.state?.activeAt ?? 0))[0] ?? d.frames.choose(app.id);
}

/** Whether `path` names the file a panel's document is. */
const opened = async (d: ToolDeps, f: Frame, path: string): Promise<boolean> => (f.state?.target !== undefined && samePath(f.state.target, path)) || (await isPicked(d.files, f.state?.picked, path));

/** Whether a file is at `path`. A place that can't be asked about is refused as that: nothing is written over a file nobody saw. */
const there = (d: ToolDeps, path: string): Promise<boolean> =>
  d.files.stat(path).then((s) => s !== null, (e) => refuse(`Not saved: it couldn't be checked whether ${baseName(path)} is already there (${message(e)}). Give a path that can be reached.`));

/** A copy is never written over a file a panel has open or a picture it keeps, and over any other file that is there only when the call says so. */
async function mayWrite(d: Served, path: string, replace: boolean): Promise<void> {
  for (const app of APPS) {
    for (const f of d.frames.list(app.id)) {
      if (await opened(d, f, path)) refuse(`Not saved: ${baseName(path)} is open in ${panelOf(d, app, f)}, and a copy is never written over an open file. Give another path.`);
      if (f.state?.kept !== undefined && samePath(f.state.kept, path)) refuse(`Not saved: ${baseName(path)} is the picture that was opened in ${panelOf(d, app, f)}, and it stays as it is. Give another path.`);
    }
  }
  if (!replace && (await there(d, path))) refuse(`Not saved: ${baseName(path)} is already there and isn't the open document. Pass replace: true to write over it, or give another path.`);
}

const button = (app: CreativeApp) => `its "${app.title}" button in the session's bar`;

/** The frame a call goes to, ready to answer: or why there isn't one. */
async function readyFrame(d: Served, app: CreativeApp): Promise<Frame> {
  const frame = await chosen(d, app);
  if (frame === undefined) return refuse(`the ${app.title} panel isn't open. Ask the person to open it (${button(app)}).`);
  const s = frame.state;
  if (s === undefined || s.fetched !== "ready") {
    if (app.bundled) return refuse(s?.fetched === "failed" ? `This build of MOSS is missing the ${app.title} editor.` : `${app.title}'s editor is still starting; try again in a moment.`);
    return refuse(s?.fetched === "fetching" ? `${app.title}'s editor is still downloading; try again in a moment.` : `${app.title}'s editor isn't downloaded yet. Ask the person to press "Get the editor" in the ${app.title} panel.`);
  }
  if (!s.ready) return refuse(`${app.title}'s editor is still starting; try again in a moment.`);
  if (s.hidden) return refuse(`the ${app.title} panel is open but not showing, and its editor answers only while it shows. Ask the person to bring it into view (${button(app)}).`);
  return frame;
}

async function relay(d: ToolDeps, frame: Frame, msg: ToPanel, timeoutMs = d.timeoutMs ?? RELAY_TIMEOUT_MS): Promise<{ msg: unknown; bytes?: Uint8Array }> {
  try {
    return await frame.channel.request(msg, undefined, { timeoutMs });
  } catch (e) {
    const m = message(e);
    if ((e as { code?: unknown }).code === "timeout") {
      if (msg.op === "save" || msg.op === "copy") refuse(`the panel didn't finish saving in ${Math.round(timeoutMs / 1000)} s, so it isn't known whether the file was written. Check with CreativeStatus (an unsaved document still shows as unsaved) before saving again.`);
      refuse(`the editor didn't answer in ${Math.round(timeoutMs / 1000)} s (answers come while the panel shows). A command that timed out may still apply later: inspect before trying it again.`);
    }
    return refuse(m);
  }
}

const result = (m: { msg: unknown }): unknown => (m.msg as { result?: unknown } | null)?.result;

export async function runTool(deps: ToolDeps, name: string, raw: unknown): Promise<ToolResult> {
  const args = (raw !== null && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  try {
    const me = await deps.caller?.();
    const d: Served = { ...deps, ...(me !== undefined ? { me } : {}) };
    /** One of the editor's own methods, answered under the line that names the document. */
    const asked = async (method: "docInspect" | "uiInspect" | "execute" | "request", params: unknown[], more = ""): Promise<ToolResult> => {
      const app = appOf(args);
      const frame = await readyFrame(d, app);
      const line = lineOf(d, app, frame);
      return text(`${line}\n${fitted(result(await relay(d, frame, { op: "call", method, args: params })), more)}`);
    };
    switch (name) {
      case "CreativeStatus":
        return text(json(await status(d)));
      case "CreativeOpen":
        return text(await open(d, args));
      case "CreativeCommands": {
        const app = appOf(args);
        const list = commandList(result(await relay(d, await readyFrame(d, app), { op: "call", method: "commands", args: [] })));
        const q = typeof args.search === "string" ? args.search.trim().toLowerCase() : "";
        const found = q === "" ? list : list.filter((c) => JSON.stringify(c).toLowerCase().includes(q));
        return text(`${found.length} of ${list.length} commands${q !== "" ? ` matching "${q}"` : ""}:\n${fitted(found, "Find one with search.")}`);
      }
      case "CreativeInspect":
        return await asked(args.what === "ui" ? "uiInspect" : "docInspect", args.params === undefined ? [] : [args.params]);
      case "CreativeExecute":
        appOf(args);
        if (typeof args.command !== "string" || args.command === "") refuse("CreativeExecute needs a command (see CreativeCommands)");
        return await asked("execute", [args.command, args.params ?? {}]);
      case "CreativeRequest":
        appOf(args);
        if (typeof args.method !== "string" || args.method === "") refuse("CreativeRequest needs a method");
        return await asked("request", [args.method, args.params ?? {}]);
      case "CreativeScreenshot": {
        const app = appOf(args);
        const frame = await readyFrame(d, app);
        let shot: { data?: unknown; base64?: unknown } | null;
        try {
          shot = result(await relay(d, frame, { op: "call", method: "screenshot", args: [{}] })) as { data?: unknown; base64?: unknown } | null;
        } catch (e) {
          // An editor that presented no frame (a hidden window, a locked screen) still draws its document on request.
          if (!/no frame was presented|ui\.render/i.test(message(e))) throw e;
          shot = result(await relay(d, frame, { op: "call", method: "request", args: ["ui.render", {}] })) as { data?: unknown; base64?: unknown } | null;
        }
        const pic = typeof shot?.data === "string" ? shot.data : typeof shot?.base64 === "string" ? shot.base64 : undefined;
        if (pic === undefined) refuse("the editor gave no picture");
        return { content: [{ type: "text", text: lineOf(d, app, frame) }, { type: "image", data: pic!, mimeType: "image/png" }] };
      }
      case "CreativeSave":
        return text(await save(d, args));
      case "PhotoStatus":
        return text(json(await photoOf(d).status(me)));
      case "PhotoOpen": {
        if (typeof args.path !== "string" || args.path === "") refuse("PhotoOpen needs a path");
        return text(await photoOf(d).open(args.path as string, args.discard === true, true, me));
      }
      case "PhotoCommands":
        return text(await photoOf(d).commands(typeof args.search === "string" ? args.search : "", args.path, me));
      case "PhotoInspect":
        return text(await photoOf(d).inspect(args.path, me));
      case "PhotoExecute": {
        if (typeof args.command !== "string" || args.command === "") refuse("PhotoExecute needs a command (see PhotoCommands)");
        const layer = args.layer;
        if (layer !== undefined && typeof layer !== "string" && typeof layer !== "number") refuse("PhotoExecute takes `layer` as a layer's id or its name (see PhotoInspect)");
        return text(await photoOf(d).execute(args.command as string, args.params, args.path, me, layer as string | number | undefined));
      }
      case "PhotoSave":
        return text(await photoOf(d).save(args.path, me, args.replace === true));
      case "LibraryStatus":
        return text(await libraryStatus(libraryOf(d)));
      case "LibraryAdd":
        return text(await libraryAdd(libraryOf(d), args));
      case "LibraryList":
        return text(await libraryList(libraryOf(d), args));
      case "LibraryInspect":
        return text(await libraryInspect(libraryOf(d), args));
      case "LibraryCommands":
        return text(await libraryCommands(libraryOf(d), args));
      case "LibraryExecute":
        return text(await libraryExecute(libraryOf(d), args));
      case "LibraryExport":
        return text(await libraryExport(libraryOf(d), args));
      case "LibraryBackup":
        return text(await libraryBackup(libraryOf(d), args));
      case "LibraryRestore":
        return text(await libraryRestore(libraryOf(d), args));
      default:
        return text(`unknown tool ${name}`, true);
    }
  } catch (e) {
    return text(message(e), true);
  }
}

function libraryOf(d: ToolDeps) {
  if (d.library === undefined) throw new LibraryRefusal("the Photo library tools aren't available here");
  return { frames: d.frames, files: d.files, downloads: d.downloads, store: d.library.store, ...(d.library.confirm !== undefined ? { confirm: d.library.confirm } : {}), ...(d.timeoutMs !== undefined ? { timeoutMs: d.timeoutMs } : {}) };
}

const photoOf = (d: ToolDeps): Photo => d.photo ?? refuse("the Photo tools aren't available here");

/** A `commands()` answer as a list, whatever its shape (a list, `{ commands }`, or an object keyed by id). */
export function commandList(r: unknown): Record<string, unknown>[] {
  const list = Array.isArray(r) ? r : r !== null && typeof r === "object" && Array.isArray((r as { commands?: unknown }).commands) ? (r as { commands: unknown[] }).commands : r !== null && typeof r === "object" ? Object.entries(r).map(([id, v]) => ({ id, ...(v !== null && typeof v === "object" ? v : {}) })) : [];
  return list.map((c) => (typeof c === "string" ? { id: c } : (c as Record<string, unknown>)));
}

/** A document's name or title from the editor's own inspection, for a panel that hasn't said one (a frame mounted again). */
async function askedName(d: ToolDeps, f: Frame): Promise<string | null> {
  if (f.state?.ready !== true || f.state.hidden) return null;
  try {
    const doc = result(await relay(d, f, { op: "call", method: "docInspect", args: [] }, STATUS_ASK_MS)) as Record<string, unknown> | null;
    for (const k of ["path", "name", "fileName", "file", "fileInfoTitle", "title"]) if (typeof doc?.[k] === "string" && doc[k] !== "") return baseName(doc[k] as string);
    const nested = (doc?.document ?? doc?.active) as Record<string, unknown> | undefined;
    for (const k of ["path", "name", "title"]) if (typeof nested?.[k] === "string" && nested[k] !== "") return baseName(nested[k] as string);
  } catch {
    // An editor that doesn't answer in time: the name stays unknown.
  }
  return null;
}

export async function status(d: ToolDeps): Promise<unknown> {
  const out: Record<string, unknown> = {};
  for (const app of APPS) {
    const fetched = app.bundled ? "bundled" : await d.downloads.status(app.id).then((s) => s.state, (e) => `unknown (${message(e)})`);
    const p = d.frames.pending(app.id);
    out[app.panel] = {
      editor: `${app.editor} ${app.version}`,
      downloaded: fetched,
      panels: await Promise.all(d.frames.list(app.id).map(async (f) => ({
        ...(f.session !== undefined ? { session: f.session } : {}),
        editor: f.state === undefined ? "not reported yet" : f.state.ready ? "ready" : f.state.fetched === "ready" ? "starting" : f.state.fetched,
        showing: f.state === undefined ? undefined : !f.state.hidden,
        file: f.state?.name ?? (await askedName(d, f)),
        savesTo: f.state?.target ?? null,
        unsaved: f.state?.dirty ?? false,
      }))),
      ...(p !== undefined ? { waitingToOpen: p.path ?? p.name } : {}),
    };
  }
  return out;
}

async function open(d: Served, args: Record<string, unknown>): Promise<string> {
  const path = typeof args.path === "string" ? args.path : refuse("CreativeOpen needs a path");
  const app = typeof args.app === "string" && args.app !== "" ? appOf(args) : appForFile(path) ?? refuse(`${baseName(path)}: no Creative editor opens .${extOf(path) || "(no extension)"} files`);
  if (!app.opens.includes(extOf(path))) refuse(`${app.title} doesn't open .${extOf(path) || "(no extension)"} files`);
  // Another session's panel is the person's to look at: a file lands in it only when the call says it is to be seen.
  const frames = d.frames.list(app.id), inView = frames.find((f) => f.state?.ready === true && !f.state.hidden);
  if (inView !== undefined && args.show !== true && !frames.some((f) => own(d, f))) {
    const name = baseName(path), there = panelOf(d, app, inView), shown = inView.state?.name || "a document with no file yet";
    if (await opened(d, inView, path)) return `${name} is open already in ${there}: the tools work there, in front of the person.`;
    if (app.panel === "photo" && d.photo !== undefined) return `${await d.photo.open(path, args.discard === true, true, d.me)} Work on it with PhotoExecute, PhotoInspect and PhotoSave. The person doesn't see it: CreativeOpen with show: true opens it in ${there}, in place of ${shown}.`;
    return refuse(`${name} wasn't opened: this session has no ${app.title} panel of its own, and ${there} shows ${shown}. Pass show: true to open it there in place of ${shown}, or ask the person to open the ${app.title} panel in this session.`);
  }
  const file = await readForPanel(d.files, path, app);
  const frame = await chosen(d, app);
  const r = await d.frames.open(app, { name: baseName(path), path, ...file, ...(d.me !== undefined && args.show !== true ? { by: d.me } : {}) }, frame, args.discard === true);
  // Vector never writes the file it opened in place: say what its saves are.
  const says = inPlaceRefusal(app, path);
  const notes = app.inPlace.includes(extOf(path)) ? "" : app.beside?.includes(extOf(path)) === true ? ` ${baseName(path)} stays as it is: a save with no path writes a .${app.copies[0]} beside it.` : says !== undefined ? ` ${says[0]!.toUpperCase()}${says.slice(1)}.` : ` ${app.title} never saves a .${extOf(path)} in place: saving it needs CreativeSave with a path ending .${app.copies[0]}.`;
  if (r.delivered) return `Opened ${baseName(path)} in ${whereOf(d, app, r.frame)}.${notes}`;
  if (!r.delivered && "restarting" in r && r.restarting === true) {
    // The panel starts its editor again to drop the unsaved work; the file opens in the frame that comes back.
    const name = baseName(path);
    const wait = d.restartWaitMs ?? RESTART_WAIT_MS;
    const until = Date.now() + wait;
    while (Date.now() < until) {
      await new Promise((res) => setTimeout(res, 100));
      if (d.frames.pending(app.id) === undefined && d.frames.list(app.id).some((f) => f.state?.ready === true && f.state.name === name)) return `Opened ${name} in ${app.title}, in an editor started again to drop the changes.${notes}`;
    }
    refuse(`${name} wasn't opened: ${app.title} was started again to drop the unsaved changes and didn't show the file within ${Math.round(wait / 1000)} s`);
  }
  // The panel's open document has unsaved changes: nothing moved.
  if ("refused" in r) return refuse(`${r.refused}. Save it first, or pass discard: true`);
  // The editor didn't show the file as a document of its own: the panel's open document and its save target are as they were.
  if ("failed" in r) return refuse(`${baseName(path)} wasn't opened: ${r.failed}. The panel's file name and where it saves are unchanged.`);
  if (r.frame?.state?.ready === true && r.frame.state.hidden === true) return `${baseName(path)} will open in ${app.title} when its panel is showing. Ask the person to bring it into view (${button(app)}).`;
  if (r.frame === undefined) return `${baseName(path)} will open in ${app.title} when its panel opens. Ask the person to open the ${app.title} panel (${button(app)}).`;
  if (app.bundled && r.frame.state?.fetched !== "ready") return `${baseName(path)} will open when the bundled ${app.title} editor is ready.`;
  if (r.frame.state?.fetched !== "ready") return `${baseName(path)} will open once ${app.title}'s editor is downloaded. Ask the person to press "Get the editor" in the ${app.title} panel.`;
  return `${baseName(path)} will open in ${app.title} as soon as its editor has started.`;
}

async function save(d: Served, args: Record<string, unknown>): Promise<string> {
  const app = appOf(args);
  const frame = await readyFrame(d, app);
  const path = typeof args.path === "string" && args.path !== "" ? args.path : undefined;
  const target = frame.state?.target;
  // A path that is the open document's own file (canonical paths) is that document's save: gated, never an ungated copy.
  const itself = path !== undefined && (await opened(d, frame, path)), replace = args.replace === true;
  // A document opened from a file that is never written in place (a .fig, a .json) says so, word for word, whether the save
  // names that file or none: before anything is asked of the editor.
  const says = path === undefined ? (target !== undefined ? inPlaceRefusal(app, target) : undefined) : itself ? inPlaceRefusal(app, path) : undefined;
  if (says !== undefined) return refuse(says);
  const there = own(d, frame) ? "" : ` (${panelOf(d, app, frame)})`;
  const changed = (by: Changed): string => changedText({ name: frame.state?.name ?? "the document's file", changed: by, ...(d.me !== undefined ? { me: d.me } : {}), plugin: "Creative", open: "CreativeOpen" });
  if (path === undefined || (itself && app.inPlace.includes(extOf(path)))) {
    if (app.inPlace.length === 0) return refuse(`${app.title} never saves a file in place: save with a path ending .${app.copies[0]}.`);
    const answer = (await relay(d, frame, { op: "save", ...(replace ? { replace: true } : {}) }, d.saveTimeoutMs ?? SAVE_RELAY_MS)).msg as SaveAnswer;
    if (answer?.saved === true) return `Saved ${answer.name} to ${answer.to}${there}.${answer.kept !== undefined ? ` ${answer.kept} stays as it is; the document is ${answer.name} from now on.` : ""}`;
    if (answer?.saved === false && answer.changed !== undefined) return refuse(changed(answer.changed));
    return refuse(`Not saved: ${answer?.reason ?? "the panel didn't say why"}`);
  }
  // The picture the person opened is kept: only they write over it (Save a copy in the panel, which asks).
  const kept = frame.state?.kept ?? (itself && app.beside?.includes(extOf(path)) === true ? target : undefined);
  if (kept !== undefined && samePath(path, kept)) return refuse(`${baseName(path)} is the picture that was opened, and it stays as it is: save with no path (a .${app.copies[0]} beside it), or give the copy another name`);
  const f = copyFormat(app, path);
  if ("refused" in f) return refuse(itself ? `${baseName(path)} is never saved in place: save a .${app.copies[0]} instead (a path ending .${app.copies[0]}). ${f.refused}` : f.refused);
  if (!itself) await mayWrite(d, path, replace);
  // The copy is the editor's, of the document Creative opened (it refuses when the editor shows another); the write is ours,
  // through MOSS's files as the calling session, and its replace rules are the engine's.
  const got = await relay(d, frame, { op: "copy", format: f.format, name: baseName(path) }, d.saveTimeoutMs ?? SAVE_RELAY_MS);
  if (got.bytes === undefined || got.bytes.length === 0) refuse("the editor gave no file to save");
  if (!looksLike(f.format, got.bytes!)) refuse(`the editor's file isn't a .${f.format} file, so nothing was written`);
  // Making the file takes a while: what came to `path` meanwhile is not written over either.
  if (!itself) await mayWrite(d, path, replace);
  // Vector's own .svg: its save is a copy over the file that was opened.
  const since = itself && !replace ? await changedSince(d.files, path, (got.msg as { was?: string } | null)?.was) : undefined;
  if (since !== undefined) return refuse(changed(since));
  try {
    await writeDocument(d.files, path, got.bytes!, d.me, itself && !replace ? (got.msg as { was?: string } | null)?.was : undefined);
  } catch (e) {
    return refuse(`Not saved: ${e instanceof Error ? e.message : String(e)}`);
  }
  let after = " The open document keeps its own file.";
  // A Save as in the document's own format becomes its file when it has none to write in place; an export never does.
  const becomes = app.copies.includes(f.format) && (app.inPlace.length === 0 || target === undefined || !app.inPlace.includes(extOf(target)));
  if (becomes) {
    const adopted = await relay(d, frame, { op: "adopt", path, was: hashOf(got.bytes!) }).then(() => true, () => false);
    after = adopted ? (app.inPlace.length === 0 ? " The drawing is now that file." : " The document's Save now writes there.") : " The panel didn't take the path.";
  }
  // Every .svg Vector writes is the editor's rewrite of the artwork, whatever the document's history: the answer says so.
  const note = app.panel === "vector" && f.format === "svg" ? ` ${SVG_NOTE}.` : "";
  return `Saved ${baseName(path)} (${got.bytes!.length} bytes) at ${path}${there}.${after}${note}`;
}
