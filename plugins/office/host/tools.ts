// The Office tools a bot calls (`mcp__office__*`): each one is relayed to the panel frame of the editor it names, over
// that frame's channel, and answered with what the editor said, or plainly with why it couldn't be (no panel open, the
// panel not showing, the editor not downloaded or not started). A save is reported only once it was written.
import type { DownloadStatus } from "@waifucave/moss-plugin-sdk";
import { APPS, appForFile, appNamed, baseName, extOf, samePath, type OfficeApp } from "../shared/apps";
import { copyFormat, looksLike } from "../shared/save";
import type { SaveAnswer, ToPanel } from "../shared/wire";
import { lastWrite, readWhole, sameFile, writeDocument, type FileCalls, type SaveGuards } from "./files";
import { RELAY_TIMEOUT_MS, type Frame, type Frames } from "./frames";
import { isRefusalText } from "../shared/save-guard";
import type { Headless } from "./headless";

export interface ToolDef { name: string; description: string; inputSchema: Record<string, unknown>; annotations?: Record<string, unknown> }
export type ToolContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export interface ToolResult { content: ToolContent[]; isError?: boolean }

export interface ToolDeps {
  frames: Frames;
  files: FileCalls;
  /** What each open document held when it was opened (a write back to its file is checked against it). */
  guards: SaveGuards;
  downloads: { status(name: string): Promise<DownloadStatus> };
  /** The tools without a panel (headless.ts): absent, a panel that isn't showing is refused as it always was. */
  headless?: Headless;
  /** How long OfficeOpen waits for the editor's round trip of the document, to say what it can't keep (tests shorten it). */
  checkWaitMs?: number;
  /** The relay's limit (tests shorten it). */
  timeoutMs?: number;
  /** The limit of a relayed save or copy, which takes longer than any other call (tests shorten it). */
  saveTimeoutMs?: number;
}

/** The longest text a tool answers with. */
export const ANSWER_MAX = 100_000;
/** How long OfficeSave waits for the panel: above its worst case, every step of which is bounded (the editor's save and
 *  a fallback copy, EDITOR_SAVE_MAX_MS 74 s, then its write, WRITE_MS 40 s), so the panel always answers first. */
export const SAVE_RELAY_MS = 150_000;
/** How long OfficeOpen waits for the editor's round trip of the opened document. */
export const CHECK_WAIT_MS = 15_000;
/** How long OfficeStatus asks an editor for a document's name it hasn't been told. */
export const STATUS_ASK_MS = 3_000;

const APP_PARAM = { type: "string", description: "The editor: documents, sheets or slides (wordcraft, gridcraft, deckcraft also work)." };
const DOC_PARAM = { type: "string", description: "Only without the app's panel showing: the file the command-line program works on (opened if it isn't already)." };
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, ...(required.length > 0 ? { required } : {}), additionalProperties: false });

export const TOOLS: readonly ToolDef[] = [
  { name: "OfficeStatus", description: "Which Office editors (Documents, Sheets, Slides) are downloaded, which panels are open and showing, and each one's open file and unsaved state.", inputSchema: obj({}), annotations: { readOnlyHint: true } },
  { name: "OfficeOpen", description: "Opens a .docx/.odt/.doc, .xlsx/.xls/.ods or .pptx/.ppt file. With the editor's panel showing: in the panel. With no panel showing: the editor's command-line program works on a copy (OfficeExecute, OfficeSave); a file held by a panel that isn't showing is refused.", inputSchema: obj({ path: { type: "string", description: "The file's path." }, app: APP_PARAM, discard: { type: "boolean", description: "Replace a document with unsaved changes (they are lost)." } }, ["path"]) },
  { name: "OfficeCommands", description: "The editor's commands (ids, titles and parameters), optionally only those matching `search`. Use them with OfficeExecute.", inputSchema: obj({ app: APP_PARAM, search: { type: "string" }, path: DOC_PARAM }, ["app"]), annotations: { readOnlyHint: true } },
  { name: "OfficeInspect", description: "The open document's structure (`what: \"document\"`, the default) or the editor's interface state (`\"ui\"`), as JSON.", inputSchema: obj({ app: APP_PARAM, what: { type: "string", enum: ["document", "ui"] }, params: { type: "object" }, path: DOC_PARAM }, ["app"]), annotations: { readOnlyHint: true } },
  { name: "OfficeExecute", description: "Runs one of the editor's commands (from OfficeCommands) on the open document, with its parameters.", inputSchema: obj({ app: APP_PARAM, command: { type: "string" }, params: { type: "object" }, path: DOC_PARAM }, ["app", "command"]) },
  { name: "OfficeRequest", description: "Calls any method of the editor's control channel (e.g. Sheets' sheet.read or cell.get, Documents' ui.render) and answers its result.", inputSchema: obj({ app: APP_PARAM, method: { type: "string" }, params: { type: "object" } }, ["app", "method"]) },
  { name: "OfficeScreenshot", description: "A picture of the editor as it is drawn now.", inputSchema: obj({ app: APP_PARAM }, ["app"]), annotations: { readOnlyHint: true } },
  { name: "OfficeSave", description: "Saves the open document. With no path: to its own file, in its own format (a new document, or one in a format the editor only reads, needs a path). With a path: a copy there, in the format its extension names.", inputSchema: obj({ app: APP_PARAM, path: { type: "string" } }, ["app"]) },
];

export const READ_ONLY_TOOLS = TOOLS.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name);

const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t.length > ANSWER_MAX ? `${t.slice(0, ANSWER_MAX)}\n… (cut at ${ANSWER_MAX} characters)` : t }], ...(isError ? { isError: true } : {}) });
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
async function readyFrame(d: ToolDeps, app: OfficeApp): Promise<Frame> {
  const frame = await d.frames.choose(app.id);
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

/** Whether a tool's call goes to the app's showing panel or to its command-line program. Never two writers on one file: a file
 *  that a panel holds (the file named, or the one the program's own copy was made from) is never worked on by the program; a
 *  panel that isn't showing is refused plainly, and a showing panel that holds the file a copy with unsaved program edits was made
 *  from is refused too, so neither the panel's file nor those edits are lost or written under it. */
async function route(d: ToolDeps, app: OfficeApp, path?: unknown, discard = false): Promise<"panel" | "headless"> {
  if (d.headless === undefined) return "panel";
  const frames = d.frames.list(app.id);
  const showing = frames.some((f) => f.state?.ready === true && f.state.hidden !== true && f.state.fetched === "ready");
  const held = [...frames.map((f) => f.state?.target), d.frames.pending(app.id)?.path].filter((t): t is string => typeof t === "string");
  const holds = async (file: string): Promise<boolean> => {
    for (const t of held) if (samePath(t, file) || (await sameFile(d.files, t, file))) return true;
    return false;
  };
  const copy = d.headless.copyOf(app.id);
  if (copy !== undefined && (await holds(copy.target))) {
    if (!showing) return refuse(`${baseName(copy.target)} is open in the ${app.title} panel, which isn't showing, so the command-line program won't touch it (two editors on one file). Bring the panel into view (${button(app)}) or close the file there.`);
    if (copy.dirty && !discard) return refuse(`${baseName(copy.target)} is open in the ${app.title} panel, and the edits made to it without the panel aren't saved: nothing is written under the panel. Close the file in the panel and OfficeSave to keep those edits, or OfficeOpen it with discard: true to drop them.`);
    d.headless.forget(app.id);
  }
  if (showing) return "panel";
  if (typeof path === "string" && path !== "" && (await holds(path))) {
    return refuse(`${baseName(path)} is open in the ${app.title} panel, which isn't showing, so the command-line program won't touch it (two editors on one file). Bring the panel into view (${button(app)}) or close the file there.`);
  }
  return "headless";
}

const NO_PANEL = (app: OfficeApp, what: string): string => `${what} needs the ${app.title} panel showing (its editor draws it); without the panel only OfficeOpen, OfficeCommands, OfficeInspect (the document), OfficeExecute and OfficeSave work, through the command-line program.`;

async function relay(d: ToolDeps, frame: Frame, msg: ToPanel, timeoutMs = d.timeoutMs ?? RELAY_TIMEOUT_MS): Promise<{ msg: unknown; bytes?: Uint8Array }> {
  try {
    return await frame.channel.request(msg, undefined, { timeoutMs });
  } catch (e) {
    const m = message(e);
    if ((e as { code?: unknown }).code === "timeout") {
      if (msg.op === "save" || msg.op === "copy") refuse(`the panel didn't finish saving in ${Math.round(timeoutMs / 1000)} s, so it isn't known whether the file was written. Check with OfficeStatus (an unsaved document still shows as unsaved) before saving again.`);
      refuse(`the editor didn't answer in ${Math.round(timeoutMs / 1000)} s (answers come while the panel shows). A command that timed out may still apply later: inspect before trying it again.`);
    }
    return refuse(m);
  }
}

const result = (m: { msg: unknown }): unknown => (m.msg as { result?: unknown } | null)?.result;

export async function runTool(d: ToolDeps, name: string, raw: unknown): Promise<ToolResult> {
  const args = (raw !== null && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  try {
    switch (name) {
      case "OfficeStatus":
        return text(json(await status(d)));
      case "OfficeOpen": {
        const path = typeof args.path === "string" ? args.path : refuse("OfficeOpen needs a path");
        const app = typeof args.app === "string" && args.app !== "" ? appOf(args) : appForFile(path) ?? refuse(`${baseName(path)}: no Office editor opens .${extOf(path) || "(no extension)"} files`);
        if (await route(d, app, path, args.discard === true) === "headless") return text(await d.headless!.open(app, path, args.discard === true));
        const mine = args.discard === true ? undefined : d.headless?.dirtyCopy(app.id);
        if (mine !== undefined) refuse(`${app.title} has changes made without the panel${mine.target !== undefined ? ` to ${baseName(mine.target)}` : ""} that aren't saved: OfficeSave first, so the panel doesn't open an older file.`);
        d.headless?.forget(app.id);
        return text(await open(d, args));
      }
      case "OfficeCommands": {
        const app = appOf(args);
        if (await route(d, app, args.path) === "headless") return text(await d.headless!.commands(app, typeof args.search === "string" ? args.search : "", args.path));
        const list = commandList(result(await relay(d, await readyFrame(d, app), { op: "call", method: "commands", args: [] })));
        const q = typeof args.search === "string" ? args.search.trim().toLowerCase() : "";
        const found = q === "" ? list : list.filter((c) => JSON.stringify(c).toLowerCase().includes(q));
        return text(`${found.length} of ${list.length} commands${q !== "" ? ` matching "${q}"` : ""}:\n${json(found)}`);
      }
      case "OfficeInspect": {
        const app = appOf(args);
        if (await route(d, app, args.path) === "headless") return args.what === "ui" ? refuse(NO_PANEL(app, "The editor's interface state")) : text(await d.headless!.inspect(app, args.path));
        const method = args.what === "ui" ? "uiInspect" : "docInspect";
        return text(json(result(await relay(d, await readyFrame(d, app), { op: "call", method, args: args.params === undefined ? [] : [args.params] }))));
      }
      case "OfficeExecute": {
        const app = appOf(args);
        if (typeof args.command !== "string" || args.command === "") refuse("OfficeExecute needs a command (see OfficeCommands)");
        if (await route(d, app, args.path) === "headless") return text(await d.headless!.execute(app, args.command as string, args.params, args.path));
        return text(json(result(await relay(d, await readyFrame(d, app), { op: "call", method: "execute", args: [args.command, args.params ?? {}] }))));
      }
      case "OfficeRequest": {
        const app = appOf(args);
        if (typeof args.method !== "string" || args.method === "") refuse("OfficeRequest needs a method");
        if (await route(d, app) === "headless") refuse(NO_PANEL(app, "OfficeRequest"));
        return text(json(result(await relay(d, await readyFrame(d, app), { op: "call", method: "request", args: [args.method, args.params ?? {}] }))));
      }
      case "OfficeScreenshot": {
        const app = appOf(args);
        if (await route(d, app) === "headless") refuse(NO_PANEL(app, "OfficeScreenshot"));
        const frame = await readyFrame(d, app);
        let shot: { data?: unknown } | null;
        try {
          shot = result(await relay(d, frame, { op: "call", method: "screenshot", args: [{}] })) as { data?: unknown } | null;
        } catch (e) {
          // An editor that presented no frame (a hidden window, a locked screen) still draws its document on request.
          if (!/no frame was presented|ui\.render/i.test(message(e))) throw e;
          shot = result(await relay(d, frame, { op: "call", method: "request", args: ["ui.render", {}] })) as { data?: unknown } | null;
        }
        if (typeof shot?.data !== "string") refuse("the editor gave no picture");
        return { content: [{ type: "image", data: shot!.data as string, mimeType: "image/png" }] };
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

export async function status(d: ToolDeps): Promise<unknown> {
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
  if (d.headless !== undefined) out.withoutPanel = await d.headless.status();
  const w = lastWrite();
  if (w !== undefined) out.lastSave = { wrote: `${w.bytes} bytes by the pieced write` };
  return out;
}

async function open(d: ToolDeps, args: Record<string, unknown>): Promise<string> {
  const path = typeof args.path === "string" ? args.path : refuse("OfficeOpen needs a path");
  const app = typeof args.app === "string" && args.app !== "" ? appOf(args) : appForFile(path) ?? refuse(`${baseName(path)}: no Office editor opens .${extOf(path) || "(no extension)"} files`);
  if (![...app.writes, ...app.importOnly].includes(extOf(path))) refuse(`${app.title} doesn't open .${extOf(path) || "(no extension)"} files`);
  const bytes = await readWhole(d.files, path);
  // What the file holds is read now; it is kept as the document's baseline only once the panel has taken the open (a
  // refused open leaves the open document's own baseline alone).
  const prep = await d.guards.prepare(path, bytes);
  const { notes: found, blocked } = prep.opened;
  const frame = await d.frames.choose(app.id);
  const r = await d.frames.open(app, { name: baseName(path), path, bytes, ...(found.length > 0 ? { notes: found } : {}), ...(blocked !== undefined ? { blocked } : {}), guard: { id: prep.id, accept: prep.accept } }, frame, args.discard === true);
  const notes = `${app.importOnly.includes(extOf(path)) ? ` ${app.title} can't write .${extOf(path)}: saving it needs OfficeSave with a path ending .${app.native}.` : ""}${found.length > 0 ? ` ${found.join(" ")}` : ""}`;
  if (r.delivered) {
    // The panel round-trips the opened document through the editor, unchanged, to see what it fails to take in: said here once it has.
    const waiting = d.guards.has(path) && !(await d.guards.settled(path, d.checkWaitMs ?? CHECK_WAIT_MS));
    const said = d.guards.notes(path);
    const late = said.filter((n) => !found.includes(n));
    return `Opened ${baseName(path)} in ${app.title}.${notes}${late.length > 0 ? ` ${late.join(" ")}` : ""}${waiting ? ` ${app.title} is still checking what the editor keeps of it; OfficeStatus lists what it found.` : ""}`;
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

async function save(d: ToolDeps, args: Record<string, unknown>): Promise<string> {
  const app = appOf(args);
  if (await route(d, app) === "headless") return d.headless!.save(app, args.path);
  const frame = await readyFrame(d, app);
  // A path that is the open document's own file (the same path spelled another way, or the same file by the files API's own
  // id: a link) is its Save, not a copy: checked against the document the editor shows, and by the guard, inside the panel's
  // one line of opens, saves and copies, so a refusal writes nothing and a pass writes once.
  const target = frame.state?.target;
  const own = typeof args.path === "string" && target !== undefined && (samePath(args.path, target) || await sameFile(d.files, target, args.path));
  if (typeof args.path === "string" && args.path !== "" && !own) {
    const path = args.path;
    const f = copyFormat(app, path);
    if ("refused" in f) return refuse(f.refused);
    const got = await relay(d, frame, { op: "copy", format: f.format, name: baseName(path) }, d.saveTimeoutMs ?? SAVE_RELAY_MS);
    if (got.bytes === undefined || got.bytes.length === 0) refuse("the editor gave no file to save");
    if (!looksLike(f.format, got.bytes!)) refuse(`the editor's file isn't a .${f.format} file, so nothing was written`);
    try {
      await writeDocument(d.files, path, got.bytes!);
      // The file at this path is something else now: what was kept of a document read from it doesn't apply.
      d.guards.forget(path);
    } catch (e) {
      return refuse(`Not saved: ${e instanceof Error ? e.message : String(e)}`);
    }
    let after = " The open document keeps its own file.";
    if (frame.state?.target === undefined && app.writes.includes(f.format)) {
      const adopted = await relay(d, frame, { op: "adopt", path }).then(() => true, () => false);
      after = adopted ? " The document's Save now writes there." : " The open document still has no file of its own (the panel didn't take the path).";
      // The editor wrote that whole file: the person's later deletions in it are theirs.
      if (adopted) d.guards.adopted(path);
    }
    return `Saved ${baseName(path)} (${got.bytes!.length} bytes) at ${path}.${after}`;
  }
  const answer = (await relay(d, frame, { op: "save" }, d.saveTimeoutMs ?? SAVE_RELAY_MS)).msg as SaveAnswer;
  if (answer?.saved === true) return `Saved ${answer.name} to ${answer.to}.`;
  const why = (answer as { reason?: string } | null)?.reason;
  return refuse(`Not saved: ${why ?? "the panel didn't say why"}${why !== undefined && isRefusalText(why) ? `.${SAVE_AS_HINT}` : ""}`);
}
