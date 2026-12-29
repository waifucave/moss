// The Office tools a bot calls (`mcp__office__*`): each one is relayed to the panel frame of the editor it names, over
// that frame's channel, and answered with what the editor said, or plainly with why it couldn't be (no panel open, the
// panel not showing, the editor not downloaded or not started). A save is reported only once it was written.
import { isPicked } from "../shared/picked";
import { fitted, fittedCells } from "../shared/fit";
import { changedText, hashOf, IN_A_PANEL } from "../shared/last-saved";
import type { DownloadStatus, ToolCaller } from "@waifucave/moss-plugin-sdk";
import { APPS, appForFile, appNamed, baseName, extOf, samePath, type OfficeApp } from "../shared/apps";
import { copyFormat, looksLike } from "../shared/save";
import type { SaveAnswer, ToPanel } from "../shared/wire";
import { lastWrite, readWhole, sameFile, writeDocument, type FileCalls, type SaveGuards } from "./files";
import { RELAY_TIMEOUT_MS, type Frame, type Frames } from "./frames";
import { isRefusalText } from "../shared/save-guard";
import type { Copy, Headless } from "./headless";

export interface ToolDef { name: string; description: string; inputSchema: Record<string, unknown>; annotations?: Record<string, unknown> }
export type ToolContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export interface ToolResult { content: ToolContent[]; isError?: boolean }

export interface ToolDeps {
  frames: Frames;
  files: FileCalls;
  /** What each open document held when it was opened (a write back to its file is checked against it). */
  guards: SaveGuards;
  downloads: { status(name: string): Promise<DownloadStatus> };
  /** The session whose call is served (`tools.currentCaller`): its own panel and its own copies are what the call means. */
  caller?: () => Promise<string | ToolCaller>;
  /** The tools without a panel (headless.ts): absent, a panel that isn't showing is refused as it always was. */
  headless?: Headless;
  /** How long OfficeOpen waits for the editor's round trip of the document, to say what it can't keep (tests shorten it). */
  checkWaitMs?: number;
  /** The relay's limit (tests shorten it). */
  timeoutMs?: number;
  /** The limit of a relayed save or copy, which takes longer than any other call (tests shorten it). */
  saveTimeoutMs?: number;
}

/** How long OfficeSave waits for the panel: above its worst case, every step of which is bounded (the editor's save and
 *  a fallback copy, EDITOR_SAVE_MAX_MS 74 s, then its write, WRITE_MS 40 s), so the panel always answers first. */
export const SAVE_RELAY_MS = 150_000;
/** How long OfficeOpen waits for the editor's round trip of the opened document. */
export const CHECK_WAIT_MS = 15_000;
/** How long OfficeStatus asks an editor for a document's name it hasn't been told. */
export const STATUS_ASK_MS = 3_000;

const APP_PARAM = { type: "string", description: "The editor: documents, sheets or slides (wordcraft, gridcraft, deckcraft also work)." };
const DOC_PARAM = { type: "string", description: "The file this is about. With the panel showing, another file than the one open there is refused. Without the panel it is opened if it isn't already." };
const SHOW_PARAM = { type: "boolean", description: "Open it in the panel the person has in view, when this session has none of its own." };
const REPLACE_PARAM = { type: "boolean", description: "Write over a file that is already at `path` and isn't the open document, or over the document's own file when it was changed since." };
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, ...(required.length > 0 ? { required } : {}), additionalProperties: false });

export const TOOLS: readonly ToolDef[] = [
  { name: "OfficeStatus", description: "Which Office editors (Documents, Sheets, Slides) are downloaded, which panels are open and showing, and each one's open file and unsaved state.", inputSchema: obj({}), annotations: { readOnlyHint: true } },
  { name: "OfficeOpen", description: "Opens a .docx/.odt/.doc, .xlsx/.xls/.ods or .pptx/.ppt file. In this session's own panel when it has one. Without one: a copy of the session's own, which the editor's command-line program works on (OfficeExecute, OfficeSave), or, with show: true, the panel the person has in view. The answer says which. A file held by a panel that isn't showing is refused.", inputSchema: obj({ path: { type: "string", description: "The file's path." }, app: APP_PARAM, discard: { type: "boolean", description: "Replace a document with unsaved changes (they are lost)." }, show: SHOW_PARAM }, ["path"]) },
  { name: "OfficeCommands", description: "The editor's commands (ids, titles and parameters), optionally only those matching `search`. Use them with OfficeExecute.", inputSchema: obj({ app: APP_PARAM, search: { type: "string" }, path: DOC_PARAM }, ["app"]), annotations: { readOnlyHint: true } },
  { name: "OfficeInspect", description: "The open document's structure (`what: \"document\"`, the default), a sheet's cells (`\"cells\"`, Sheets only) or the editor's interface state (`\"ui\"`), as JSON.", inputSchema: obj({ app: APP_PARAM, what: { type: "string", enum: ["document", "cells", "ui"] }, params: { type: "object", description: "With cells: range (\"A1:D10\"; without it the used range), sheet (its name; without it the one shown), formulas: true for formulas, formatted: true for the text as shown." }, path: DOC_PARAM }, ["app"]), annotations: { readOnlyHint: true } },
  { name: "OfficeExecute", description: "Runs one of the editor's commands (from OfficeCommands) on the open document, with its parameters. The answer starts with the document it changed.", inputSchema: obj({ app: APP_PARAM, command: { type: "string" }, params: { type: "object" }, path: DOC_PARAM }, ["app", "command"]) },
  { name: "OfficeRequest", description: "Calls any method of the editor's control channel (e.g. Sheets' sheet.read or cell.get, Documents' ui.render) and answers its result.", inputSchema: obj({ app: APP_PARAM, method: { type: "string" }, params: { type: "object" } }, ["app", "method"]) },
  { name: "OfficeScreenshot", description: "A picture of the editor as it is drawn now.", inputSchema: obj({ app: APP_PARAM }, ["app"]), annotations: { readOnlyHint: true } },
  { name: "OfficeSave", description: "Saves the open document. With no path: to its own file, in its own format (a new document, or one in a format the editor only reads, needs a path). With a path: a copy there, in the format its extension names; a file already there is only replaced with replace: true.", inputSchema: obj({ app: APP_PARAM, path: { type: "string" }, replace: REPLACE_PARAM }, ["app"]) },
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

/** What a read of cells may name, for `sheet.read`: a query, whatever else the call carries. */
function cellsOf(app: OfficeApp, params: unknown): Record<string, unknown> {
  if (app.id !== "gridcraft") refuse(`cells are read in Sheets; ${app.title} has none: use what: "document"`);
  const p = (params !== null && typeof params === "object" ? params : {}) as Record<string, unknown>;
  return Object.fromEntries(["range", "sheet", "formulas", "formatted"].filter((k) => p[k] !== undefined).map((k) => [k, p[k]]));
}

class Refusal extends Error {}
const refuse = (m: string): never => {
  throw new Refusal(m);
};

function appOf(args: Record<string, unknown>): OfficeApp {
  const name = typeof args.app === "string" ? args.app : "";
  return appNamed(name) ?? refuse(`there's no Office editor called "${name.slice(0, 40)}": use documents, sheets or slides`);
}

const button = (app: OfficeApp) => `its "${app.title}" button in the session's bar`;

/** Why a panel's editor isn't there: a download the person gets, or (MOSS's own build) one this MOSS doesn't ship. */
const notThere = (app: OfficeApp): string =>
  app.bundled !== undefined
    ? `${app.title}'s editor comes with MOSS, and this copy of MOSS doesn't have it`
    : `${app.title}'s editor isn't downloaded yet. Ask the person to press "Get the editor" in the ${app.title} panel`;

/** The frame a call goes to, ready to answer: or why there isn't one. */
async function readyFrame(d: Served, app: OfficeApp, at?: Frame): Promise<Frame> {
  const frame = at ?? (await chosen(d, app));
  if (frame === undefined) return refuse(`the ${app.title} panel isn't open. Ask the person to open it (${button(app)}).`);
  const s = frame.state;
  if (s === undefined || s.fetched !== "ready") {
    // An editor that comes with MOSS is only missing once the panel has looked for it ("failed").
    if (app.bundled !== undefined && s?.fetched !== "failed") return refuse(`${app.title}'s editor is still starting; try again in a moment.`);
    return refuse(s?.fetched === "fetching" ? `${app.title}'s editor is still downloading; try again in a moment.` : `${notThere(app)}.`);
  }
  if (!s.ready) return refuse(`${app.title}'s editor is still starting; try again in a moment.`);
  if (s.hidden) return refuse(`the ${app.title} panel is open but not showing, and its editor answers only while it shows. Ask the person to bring it into view (${button(app)}).`);
  return frame;
}

type Served = ToolDeps & { /** The calling session, when it is known. */ me?: string };

const showing = (f: Frame | undefined): f is Frame => f?.state?.ready === true && f.state.hidden !== true && f.state.fetched === "ready";
const sessionOf = (f: Frame): string | undefined => f.state?.session ?? f.session;
const mine = (d: Served, f: Frame): boolean => d.me === undefined || sessionOf(f) === d.me;
const fileOf = (f: Frame): string => f.state?.name ?? (f.state?.target !== undefined ? baseName(f.state.target) : "a document with no file yet");
/** The panel by its title, and whose it is when it isn't the caller's own. */
const panelOf = (d: Served, app: OfficeApp, f: Frame): string => `the ${app.title} panel${mine(d, f) ? "" : sessionOf(f) === undefined ? " of another session" : ` of session ${sessionOf(f)}`}`;
/** The first line of an answer about a panel's document: which one it is. */
const lineOf = (d: Served, app: OfficeApp, f: Frame): string => `In ${fileOf(f)} (${panelOf(d, app, f)}):`;
const given = (path: unknown): string | undefined => (typeof path === "string" && path !== "" ? path : undefined);

/** The panel a call goes to: the calling session's own (one in view first, then the one used last), else the one `Frames.choose` finds. */
async function chosen(d: Served, app: OfficeApp): Promise<Frame | undefined> {
  const own = d.me === undefined ? [] : d.frames.list(app.id).filter((f) => sessionOf(f) === d.me);
  return own.sort((a, b) => Number(a.state?.hidden === true) - Number(b.state?.hidden === true) || (b.state?.activeAt ?? 0) - (a.state?.activeAt ?? 0))[0] ?? d.frames.choose(app.id);
}

/** The panel that holds the file at `path`. */
/** Whether `path` names the file a panel's document is. */
const opened = async (d: ToolDeps, f: Frame, path: string): Promise<boolean> => (f.state?.target !== undefined && (samePath(f.state.target, path) || (await sameFile(d.files, f.state.target, path)))) || (await isPicked(d.files, f.state?.picked, path));

async function holderOf(d: ToolDeps, app: OfficeApp, path: string): Promise<Frame | undefined> {
  const holds: Frame[] = [];
  for (const f of d.frames.list(app.id)) if (await opened(d, f, path)) holds.push(f);
  return holds.find(showing) ?? holds[0];
}

const notShowing = (app: OfficeApp, path: string): string => `${baseName(path)} is open in the ${app.title} panel, which isn't showing, so the command-line program won't touch it (two editors on one file). Bring the panel into view (${button(app)}) or close the file there.`;

/** The caller's copy of a file that a panel holds is never worked on: with unsaved edits the call is refused (neither the panel's file nor
 *  those edits are lost or written under it), without any it is let go. Answers the copy while no panel holds its file. */
async function free(d: Served, app: OfficeApp, c: Copy | undefined, discard = false): Promise<Copy | undefined> {
  if (c === undefined) return undefined;
  const f = await holderOf(d, app, c.from);
  const waits = d.frames.pending(app.id)?.path;
  if (f === undefined && !(waits !== undefined && samePath(waits, c.from))) return c;
  if (!showing(f)) return refuse(notShowing(app, c.from));
  if (c.dirty && !discard) return refuse(`${baseName(c.from)} is open in the ${app.title} panel, and the edits made to it without the panel aren't saved: nothing is written under the panel. Close the file in the panel and OfficeSave to keep those edits, or OfficeOpen it with discard: true to drop them.`);
  d.headless!.drop(app.id, d.me ?? "", c);
  return undefined;
}

/** Where a call works: in a panel (its frame), or on a copy without one. A path means that file and no other: the panel that holds it, or the
 *  caller's copy of it; while the caller's own panel shows another file it is refused, with that file named. Without a path it is the caller's own panel or the
 *  copy it used last (both at once: refused, naming both; `either` lets a call that touches neither pass), then the panel used last. */
async function place(d: Served, app: OfficeApp, path: string | undefined, either = false): Promise<Frame | "copy"> {
  const h = d.headless, me = d.me ?? "";
  const copy = await free(d, app, path === undefined ? h?.copyOf(app.id, me) : await h?.copyAt(app.id, me, path));
  if (path !== undefined) {
    if (copy !== undefined) return "copy";
    const holder = await holderOf(d, app, path);
    if (showing(holder)) {
      // The call names the panel's file: from here on a call without a path means it too.
      if (mine(d, holder)) h?.leave(app.id, me);
      return holder;
    }
    const waits = d.frames.pending(app.id)?.path;
    if (h !== undefined && (holder !== undefined || (waits !== undefined && samePath(waits, path)))) return refuse(notShowing(app, path));
  }
  const frame = await chosen(d, app);
  if (!showing(frame)) return h === undefined ? readyFrame(d, app, frame) : "copy";
  // Another session's panel is not in the way of a file of the caller's own: it is worked on as a copy.
  if (path !== undefined && h !== undefined && !mine(d, frame)) return "copy";
  if (path !== undefined) return refuse(`${baseName(path)} isn't the document in ${panelOf(d, app, frame)}: that is ${fileOf(frame)}. Nothing was done. Leave out path to work on ${fileOf(frame)}, or OfficeOpen ${baseName(path)} first.`);
  if (copy === undefined || (either && mine(d, frame))) return frame;
  if (!mine(d, frame)) return "copy";
  return refuse(`two documents are open for this session: ${fileOf(frame)} in the ${app.title} panel, and a copy of ${baseName(copy.from)} without the panel${copy.dirty ? " (with changes that aren't saved)" : ""}. Nothing was done: say which with its path.`);
}

/** The panel for a call only a panel answers. */
async function shownPanel(d: Served, app: OfficeApp, what: string, path?: string): Promise<Frame> {
  if (path !== undefined) {
    const at = await place(d, app, path);
    return at === "copy" ? refuse(NO_PANEL(app, what)) : at;
  }
  const frame = await chosen(d, app);
  return d.headless !== undefined && !showing(frame) ? refuse(NO_PANEL(app, what)) : readyFrame(d, app, frame);
}

/** Whether a file is at `path`. A place that can't be asked about is refused as that: nothing is written over a file nobody saw. */
const there = (d: ToolDeps, path: string): Promise<boolean> =>
  d.files.stat(path).then((s) => s !== null, (e) => refuse(`Not saved: it couldn't be checked whether ${baseName(path)} is already there (${message(e)}). Give a path that can be reached.`));

/** A copy is never written over a file a panel has open, and over any other file that is there only when the call says so. */
async function mayWrite(d: Served, path: string, replace: boolean): Promise<void> {
  for (const app of APPS) {
    const f = await holderOf(d, app, path);
    if (f !== undefined) refuse(`Not saved: ${baseName(path)} is open in ${panelOf(d, app, f)}, and a copy is never written over an open file. Give another path.`);
  }
  if (!replace && (await there(d, path))) refuse(`Not saved: ${baseName(path)} is already there and isn't the open document. Pass replace: true to write over it, or give another path.`);
}

const NO_PANEL = (app: OfficeApp, what: string): string => `${what} needs the ${app.title} panel showing (its editor draws it); without the panel only OfficeOpen, OfficeCommands, OfficeInspect (the document), OfficeExecute and OfficeSave work, through the command-line program.`;

async function relay(d: ToolDeps, frame: Frame, msg: ToPanel, timeoutMs = d.timeoutMs ?? RELAY_TIMEOUT_MS): Promise<{ msg: unknown; bytes?: Uint8Array }> {
  try {
    return await frame.channel.request(msg, undefined, { timeoutMs });
  } catch (e) {
    const m = message(e);
    if ((e as { code?: unknown }).code === "timeout") {
      if (msg.op === "save" || msg.op === "copy") refuse(`the panel didn't finish saving in ${Math.round(timeoutMs / 1000)} s, so it isn't known whether the file was written. Check with OfficeStatus (an unsaved document still shows as unsaved, and lastSave names the last file written) before saving again.`);
      refuse(`the editor didn't answer in ${Math.round(timeoutMs / 1000)} s (answers come while the panel shows). A command that timed out may still apply later: inspect before trying it again.`);
    }
    return refuse(m);
  }
}

const result = (m: { msg: unknown }): unknown => (m.msg as { result?: unknown } | null)?.result;

/** Documents' CLI takes --author. Both panels and the Sheets CLI take a per-command author. */
function commentAuthor(app: OfficeApp, command: unknown, author?: string) {
  if (app.id === "wordcraft" && (command === "review.newComment" || command === "review.reply")) return author;
  if (app.id === "gridcraft" && (command === "review.newComment" || command === "review.replyComment" || command === "review.newNote")) return author;
  return undefined;
}

function signed(params: unknown, author?: string) {
  if (!author || (params != null && (typeof params !== "object" || Array.isArray(params)))) return params;
  return { ...((params ?? {}) as Record<string, unknown>), author };
}

function signedRequest(app: OfficeApp, method: unknown, params: unknown, author?: string) {
  // Sheets also accepts a command id directly as a request method.
  if (app.id === "gridcraft") {
    const direct = commentAuthor(app, method, author);
    if (direct) return signed(params, direct);
  }
  if (method !== "engine.execute" && method !== "command" && !(app.id === "gridcraft" && method === "ui.menu.invoke")) return params;
  if (!params || typeof params !== "object") return params;
  const request = params as Record<string, unknown>;
  const by = commentAuthor(app, typeof request.command === "string" ? request.command : request.id, author);
  return by ? { ...request, params: signed(request.params, by) } : params;
}

export async function runTool(deps: ToolDeps, name: string, raw: unknown): Promise<ToolResult> {
  const args = (raw !== null && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  try {
    const caller = await deps.caller?.();
    const me = typeof caller === "string" ? caller : caller?.sessionId;
    const author = typeof caller === "object"
      ? caller.botName?.trim() || caller.bot?.trim() || (caller.sessionKind === "coding" ? "MOSS Code" : "Agent")
      : undefined;
    const d: Served = { ...deps, ...(me !== undefined ? { me } : {}) };
    switch (name) {
      case "OfficeStatus":
        return text(json(await status(d)));
      case "OfficeOpen": {
        const path = typeof args.path === "string" ? args.path : refuse("OfficeOpen needs a path");
        const app = typeof args.app === "string" && args.app !== "" ? appOf(args) : appForFile(path) ?? refuse(`${baseName(path)}: no Office editor opens .${extOf(path) || "(no extension)"} files`);
        const h = d.headless, by = me ?? "", discard = args.discard === true;
        if (h === undefined) return text(await open(d, args));
        const own = await h.copyAt(app.id, by, path), show = args.show === true;
        const frames = d.frames.list(app.id), inView = frames.find(showing), holder = await holderOf(d, app, path);
        // Another session's panel is the person's to look at: an open lands in it only when the call says it is to be seen.
        const alone = d.me !== undefined && !frames.some((f) => mine(d, f));
        if (inView === undefined || (alone && !show)) {
          const waits = d.frames.pending(app.id)?.path;
          if (showing(holder)) {
            await free(d, app, own, discard);
            h.leave(app.id, by);
            return text(`${baseName(path)} is open already in ${panelOf(d, app, holder)}, so no copy was made: a call with its path works there, in front of the person.`);
          }
          if (holder !== undefined || (waits !== undefined && samePath(waits, path))) refuse(notShowing(app, path));
          if (!(show && inView === undefined && alone)) {
            const said = await h.open(app, path, discard, true, by);
            return text(`${said}${inView !== undefined ? ` The person doesn't see it: OfficeOpen with show: true opens it in ${panelOf(d, app, inView)}, in place of ${fileOf(inView)}.` : ""}`);
          }
        }
        if (own?.dirty === true && !discard) refuse(`${app.title} has changes made without the panel to ${baseName(path)} that aren't saved: OfficeSave first, so the panel doesn't open an older file; discard: true drops them.`);
        const said = await open(d, args);
        // The panel has it: from here on a call without a path means the panel.
        if (own !== undefined) h.drop(app.id, by, own);
        h.leave(app.id, by);
        return text(`${said}${await h.notesFor(app.id, by, path)}`);
      }
      case "OfficeCommands": {
        const app = appOf(args);
        const at = await place(d, app, given(args.path), true);
        if (at === "copy") return text(await d.headless!.commands(app, typeof args.search === "string" ? args.search : "", args.path, me));
        const list = commandList(result(await relay(d, await readyFrame(d, app, at), { op: "call", method: "commands", args: [] })));
        const q = typeof args.search === "string" ? args.search.trim().toLowerCase() : "";
        const found = q === "" ? list : list.filter((c) => JSON.stringify(c).toLowerCase().includes(q));
        return text(`${found.length} of ${list.length} commands${q !== "" ? ` matching "${q}"` : ""}:\n${fitted(found, "Find one with search.")}`);
      }
      case "OfficeInspect": {
        const app = appOf(args);
        const at = args.what === "ui" ? await shownPanel(d, app, "The editor's interface state", given(args.path)) : await place(d, app, given(args.path));
        const cells = args.what === "cells" ? cellsOf(app, args.params) : undefined;
        if (at === "copy") return text(await d.headless!.inspect(app, args.path, me, cells));
        const method = args.what === "ui" ? "uiInspect" : "docInspect";
        const frame = await readyFrame(d, app, at);
        if (cells !== undefined) return text(`${lineOf(d, app, frame)}\n${fittedCells(result(await relay(d, frame, { op: "call", method: "request", args: ["sheet.read", cells] })))}`);
        return text(`${lineOf(d, app, frame)}\n${fitted(result(await relay(d, frame, { op: "call", method, args: args.params === undefined ? [] : [args.params] })))}`);
      }
      case "OfficeExecute": {
        const app = appOf(args);
        if (typeof args.command !== "string" || args.command === "") refuse("OfficeExecute needs a command (see OfficeCommands)");
        const at = await place(d, app, given(args.path));
        const by = commentAuthor(app, args.command, author);
        const params = signed(args.params, by);
        if (at === "copy") {
          const input = app.id === "wordcraft" ? args.params : params;
          return text(await d.headless!.execute(app, args.command as string, input, args.path, me, by));
        }
        const frame = await readyFrame(d, app, at);
        const line = lineOf(d, app, frame);
        return text(`${line}\n${fitted(result(await relay(d, frame, { op: "call", method: "execute", args: [args.command, params ?? {}] })))}`);
      }
      case "OfficeRequest": {
        const app = appOf(args);
        if (typeof args.method !== "string" || args.method === "") refuse("OfficeRequest needs a method");
        const frame = await shownPanel(d, app, "OfficeRequest");
        const line = lineOf(d, app, frame);
        return text(`${line}\n${fitted(result(await relay(d, frame, { op: "call", method: "request", args: [args.method, signedRequest(app, args.method, args.params, author) ?? {}] })))}`);
      }
      case "OfficeScreenshot": {
        const app = appOf(args);
        const frame = await shownPanel(d, app, "OfficeScreenshot");
        let shot: { data?: unknown } | null;
        try {
          shot = result(await relay(d, frame, { op: "call", method: "screenshot", args: [{}] })) as { data?: unknown } | null;
        } catch (e) {
          // An editor that presented no frame (a hidden window, a locked screen) still draws its document on request.
          if (!/no frame was presented|ui\.render/i.test(message(e))) throw e;
          shot = result(await relay(d, frame, { op: "call", method: "request", args: ["ui.render", {}] })) as { data?: unknown } | null;
        }
        if (typeof shot?.data !== "string") refuse("the editor gave no picture");
        return { content: [{ type: "text", text: lineOf(d, app, frame) }, { type: "image", data: shot!.data as string, mimeType: "image/png" }] };
      }
      case "OfficeSave":
        return text(await save(d, args));
      default:
        return text(`unknown tool ${name}`, true);
    }
  } catch (e) {
    return text(message(e), true);
  }
}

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
    for (const k of ["path", "name", "fileName", "file", "title"]) if (typeof doc?.[k] === "string" && doc[k] !== "") return baseName(doc[k] as string);
    const nested = (doc?.document ?? doc?.workbook ?? doc?.presentation) as Record<string, unknown> | undefined;
    for (const k of ["path", "name", "title"]) if (typeof nested?.[k] === "string" && nested[k] !== "") return baseName(nested[k] as string);
  } catch {
    // An editor that doesn't answer in time: the name stays unknown.
  }
  return null;
}

/** What was said at open about the file a panel's document saves to. */
const noted = (d: ToolDeps, f: Frame): string[] => d.guards.notes(f.state?.target);

/** "40 s", "3 min", "2 h": how long ago, for a call that wonders whether its own save landed. */
const agoOf = (ms: number): string => (ms < 120_000 ? `${Math.max(0, Math.round(ms / 1000))} s` : ms < 7_200_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 3_600_000)} h`);

export async function status(d: Served): Promise<unknown> {
  const out: Record<string, unknown> = {};
  for (const app of APPS) {
    const fetched = app.bundled !== undefined ? "comes with MOSS" : await d.downloads.status(app.id).then((s) => s.state, (e) => `unknown (${message(e)})`);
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
        ...(noted(d, f).length > 0 ? { notes: noted(d, f) } : {}),
        ...(d.guards.roundTrip(f.state?.target) !== undefined ? { roundTrip: d.guards.roundTrip(f.state?.target) } : {}),
        ...(d.guards.why(f.state?.target) !== undefined ? { roundTripFailed: d.guards.why(f.state?.target) } : {}),
        ...(f.state?.held !== undefined ? { waitingForSaveAs: f.state.held } : {}),
      }))),
      ...(p !== undefined ? { waitingToOpen: p.path ?? p.name } : {}),
    };
  }
  if (d.headless !== undefined) out.withoutPanel = await d.headless.status(d.me);
  const w = lastWrite();
  if (w !== undefined) out.lastSave = { file: w.path.startsWith("grant:") ? "a file the person picked" : w.path, bytes: w.bytes, by: w.by === IN_A_PANEL ? "a panel" : w.by === d.me ? "this session" : `session ${w.by}`, ago: agoOf(Date.now() - w.at) };
  return out;
}

async function open(d: Served, args: Record<string, unknown>): Promise<string> {
  const path = typeof args.path === "string" ? args.path : refuse("OfficeOpen needs a path");
  const app = typeof args.app === "string" && args.app !== "" ? appOf(args) : appForFile(path) ?? refuse(`${baseName(path)}: no Office editor opens .${extOf(path) || "(no extension)"} files`);
  if (![...app.writes, ...app.importOnly].includes(extOf(path))) refuse(`${app.title} doesn't open .${extOf(path) || "(no extension)"} files`);
  const bytes = await readWhole(d.files, path);
  // What the file holds is read now; it is kept as the document's baseline only once the panel has taken the open (a
  // refused open leaves the open document's own baseline alone).
  const prep = await d.guards.prepare(path, bytes);
  const { notes: found, blocked } = prep.opened;
  const frame = await chosen(d, app);
  const r = await d.frames.open(app, { name: baseName(path), path, bytes, ...(d.me !== undefined && args.show !== true ? { by: d.me } : {}), ...(found.length > 0 ? { notes: found } : {}), ...(blocked !== undefined ? { blocked } : {}), guard: { id: prep.id, accept: prep.accept } }, frame, args.discard === true);
  const notes = `${app.importOnly.includes(extOf(path)) ? ` ${app.title} can't write .${extOf(path)}: saving it needs OfficeSave with a path ending .${app.native}.` : ""}${found.length > 0 ? ` ${found.join(" ")}` : ""}`;
  if (r.delivered) {
    // The panel round-trips the opened document through the editor, unchanged, to see what it fails to take in: said here once it has.
    const waiting = d.guards.has(path) && !(await d.guards.settled(path, d.checkWaitMs ?? CHECK_WAIT_MS));
    const said = d.guards.notes(path);
    const late = said.filter((n) => !found.includes(n));
    return `Opened ${baseName(path)} in ${mine(d, r.frame) ? app.title : panelOf(d, app, r.frame)}.${notes}${late.length > 0 ? ` ${late.join(" ")}` : ""}${waiting ? ` ${app.title} is still checking what the editor keeps of it; OfficeStatus lists what it found.` : ""}`;
  }
  if ("refused" in r) return refuse(`${baseName(path)} wasn't opened: ${r.refused}. Save it first, or pass discard: true to replace it.`);
  // The editor didn't show the file as a document of its own: the panel's open document and its save target are as they were.
  if ("failed" in r) return refuse(`${baseName(path)} wasn't opened: ${r.failed}. The panel's file name and where it saves are unchanged.`);
  if (r.frame?.state?.ready === true && r.frame.state.hidden === true) return `${baseName(path)} will open in ${app.title} when its panel is showing. Ask the person to bring it into view (${button(app)}).${notes}`;
  if (r.frame === undefined) return `${baseName(path)} will open in ${app.title} when its panel opens. Ask the person to open the ${app.title} panel (${button(app)}).${notes}`;
  if (app.bundled !== undefined && r.frame.state?.fetched === "failed") return `${baseName(path)} can't open: ${notThere(app)}.${notes}`;
  if (app.bundled === undefined && r.frame.state?.fetched !== "ready") return `${baseName(path)} will open once ${app.title}'s editor is downloaded. Ask the person to press "Get the editor" in the ${app.title} panel.${notes}`;
  return `${baseName(path)} will open in ${app.title} as soon as its editor has started.${notes}`;
}

/** What a bot does with a refused save. */
const SAVE_AS_HINT = " The original file is unchanged. OfficeSave with a path of its own writes a copy, or tell the person to use Save as.";

async function save(d: Served, args: Record<string, unknown>): Promise<string> {
  const app = appOf(args);
  const h = d.headless, by = d.me ?? "", replace = args.replace === true, to = given(args.path);
  // A path that is a file this session has a copy of is that copy's save, whatever else is open.
  if (to !== undefined && h !== undefined && (await free(d, app, await h.copyAt(app.id, by, to))) !== undefined) return h.save(app, to, by, replace);
  // The panel that holds the file named, else what a call without a path means.
  const holder = to === undefined ? undefined : await holderOf(d, app, to);
  const at = showing(holder) && mine(d, holder) ? holder : await place(d, app, undefined);
  if (at === "copy") {
    if (to !== undefined) await mayWrite(d, to, replace);
    return h!.save(app, to, by, replace);
  }
  const frame = await readyFrame(d, app, at);
  const whose = mine(d, frame) ? "" : ` (${panelOf(d, app, frame)})`;
  // A path that is the open document's own file (the same path spelled another way, or the same file by the files API's own
  // id: a link) is its Save, not a copy: checked against the document the editor shows, and by the guard, inside the panel's
  // one line of opens, saves and copies, so a refusal writes nothing and a pass writes once.
  const own = typeof args.path === "string" && args.path !== "" && (await opened(d, frame, args.path));
  if (typeof args.path === "string" && args.path !== "" && !own) {
    const path = args.path;
    const f = copyFormat(app, path);
    if ("refused" in f) return refuse(f.refused);
    await mayWrite(d, path, replace);
    const got = await relay(d, frame, { op: "copy", format: f.format, name: baseName(path) }, d.saveTimeoutMs ?? SAVE_RELAY_MS);
    if (got.bytes === undefined || got.bytes.length === 0) refuse("the editor gave no file to save");
    if (!looksLike(f.format, got.bytes!)) refuse(`the editor's file isn't a .${f.format} file, so nothing was written`);
    // Making the file takes a while: what came to `path` meanwhile is not written over either.
    await mayWrite(d, path, replace);
    try {
      await writeDocument(d.files, path, got.bytes!, d.me);
      // The file at this path is something else now: what was kept of a document read from it doesn't apply.
      d.guards.forget(path);
    } catch (e) {
      return refuse(`Not saved: ${e instanceof Error ? e.message : String(e)}`);
    }
    let after = ` ${fileOf(frame)} stays the open document.`;
    if (frame.state?.target === undefined && app.writes.includes(f.format)) {
      const adopted = await relay(d, frame, { op: "adopt", path, was: hashOf(got.bytes!) }).then(() => true, () => false);
      after = adopted ? " The document's Save now writes there." : " The open document still has no file of its own (the panel didn't take the path).";
      // The editor wrote that whole file: the person's later deletions in it are theirs.
      if (adopted) d.guards.adopted(path);
    }
    return `Saved ${baseName(path)} (${got.bytes!.length} bytes) at ${path}${whose}.${after}`;
  }
  const answer = (await relay(d, frame, { op: "save", ...(replace ? { replace } : {}) }, d.saveTimeoutMs ?? SAVE_RELAY_MS)).msg as SaveAnswer;
  if (answer?.saved === true) return `Saved ${answer.name} to ${answer.to}${whose}.`;
  if (answer?.saved === false && answer.changed !== undefined) return refuse(changedText({ name: fileOf(frame), changed: answer.changed, ...(d.me !== undefined ? { me: d.me } : {}), plugin: "Office", open: "OfficeOpen" }));
  const why = (answer as { reason?: string } | null)?.reason;
  return refuse(`Not saved: ${why ?? "the panel didn't say why"}${why !== undefined && isRefusalText(why) ? `.${SAVE_AS_HINT}` : ""}`);
}
