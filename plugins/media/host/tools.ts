// The Media tools a bot calls (`mcp__media__*`): each one is relayed to the panel frame of the editor it names, over that frame's
// channel, and answered with what the editor said, or plainly with why it couldn't be (no panel open, the panel not showing, the
// editor not there or not started). A save or an export is reported only once it was written. Media files are only ever read:
// a save is a .fcproj, an export is one file of an offered format, and neither is written over a media file the panel loaded.
import { isPicked } from "../../office/shared/picked";
import { fitted } from "../../office/shared/fit";
import { changedText } from "../../office/shared/last-saved";
import type { DownloadStatus } from "@waifucave/moss-plugin-sdk";
import { APPS, appNamed, baseName, extOf, kindOf, samePath, type MediaApp } from "../shared/apps";
import { allExportNames, exportKindOf, exportNamesOf, exportsOf, isMp4Family, REFUSALS, wrongExtension } from "../shared/exports";
import { copyFormat } from "../shared/save";
import type { SaveAnswer, ToPanel } from "../shared/wire";
import { readWhole, writeDocument, type FileCalls } from "./files";
import { RELAY_TIMEOUT_MS, type Frame, type Frames } from "./frames";

export interface ToolDef { name: string; description: string; inputSchema: Record<string, unknown>; annotations?: Record<string, unknown> }
export type ToolContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export interface ToolResult { content: ToolContent[]; isError?: boolean }

export interface ToolDeps {
  /** The session whose call is served (`tools.currentCaller`): an answer about another session's panel names that session. */
  caller?: () => Promise<string>;
  frames: Frames;
  files: FileCalls;
  downloads: { status(name: string): Promise<DownloadStatus> };
  /** The relay's limit (tests shorten it). */
  timeoutMs?: number;
  /** The limit of a relayed save, copy or export, which takes longer than any other call (tests shorten it). */
  saveTimeoutMs?: number;
  /** How long a discard waits for the restarted editor (RESTART_WAIT_MS). */
  restartWaitMs?: number;
}

/** How long MediaSave and MediaExport wait for the panel: above its worst case, every step of which is bounded, so the panel always answers first. */
export const SAVE_RELAY_MS = 150_000;
export const RESTART_WAIT_MS = 60_000;
/** How long MediaStatus asks an editor for a project's name it hasn't been told. */
export const STATUS_ASK_MS = 3_000;

const PANELS = APPS.map((a) => a.panel).join(" or ");
const TITLES = APPS.map((a) => a.title).join(" and ");
const APP_PARAM = { type: "string", description: `The editor: ${PANELS}. Optional when only one of the panels is open.` };
const SHOW_PARAM = { type: "boolean", description: "Open it in the panel the person has in view, when this session has none of its own." };
const REPLACE_PARAM = { type: "boolean", description: "Write over a file that is already at `path` and isn't the open project, or over the project's own file when it was changed since." };
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, ...(required.length > 0 ? { required } : {}), additionalProperties: false });

export const TOOLS: readonly ToolDef[] = [
  { name: "MediaStatus", description: `Which Media panels (${TITLES}) are open and showing, each one's open project and unsaved state, the exports offered, and which media files the last project open read or refused.`, inputSchema: obj({ app: { type: "string", description: `Only this editor: ${PANELS}.` }, part: { type: "string", enum: ["panels", "exports", "lastProjectMedia"], description: "Only this part of the answer: the open panels, the exports offered, or what the last project open read and refused." } }), annotations: { readOnlyHint: true } },
  { name: "MediaOpen", description: "Opens a .fcproj project in Video or a .ecproj project in Motion. Video loads the media a project records only from files in the project's own folder or below it, by the names it records; Motion never relinks footage, so a project that records footage opens with it missing. Any other stays missing. Or imports a video, audio or still file into the open project (the file is only read). If the panel isn't open, the file waits there and the answer says to ask the person to open it. While only another session's panel is in view, nothing is opened there without show: true.", inputSchema: obj({ path: { type: "string", description: "The file's path." }, app: APP_PARAM, discard: { type: "boolean", description: "Replace a project with unsaved changes (they are lost)." }, show: SHOW_PARAM }, ["path"]) },
  { name: "MediaCommands", description: "The editor's commands (ids, titles and parameters), optionally only those matching `search`. Use them with MediaExecute.", inputSchema: obj({ app: APP_PARAM, search: { type: "string" } }), annotations: { readOnlyHint: true } },
  { name: "MediaInspect", description: "The open project: `what: \"project\"` (the default: its name, path, unsaved state and tree) with its media's status (online or missing) and why each missing one is missing; `\"media\"` just the project's name, path and unsaved state with its media status; `\"beside\"` which media were loaded from beside the project and which are missing, and why; `\"sequence\"` the active sequence; `\"clips\"` how many items each track holds; `\"exports\"` the formats the editor lists (it lists more than this panel offers); `\"ui\"` the editor's interface state; `\"head\"` the first 32 bytes of one of them (`path`); `\"files\"` the files the editor holds (paths and sizes: what it was handed and what it exported). As JSON.", inputSchema: obj({ app: APP_PARAM, what: { type: "string", enum: ["project", "media", "beside", "sequence", "clips", "exports", "ui", "files", "head"] }, path: { type: "string", description: "For what: head, a file the editor holds (see what: files)." } }), annotations: { readOnlyHint: true } },
  { name: "MediaExecute", description: "Runs one of the editor's commands (from MediaCommands) on the open project, with its parameters. The answer starts with the project it changed.", inputSchema: obj({ app: APP_PARAM, command: { type: "string" }, params: { type: "object" } }, ["command"]) },
  { name: "MediaSave", description: "Saves the open project. With no path: to its own file (.fcproj in Video, .ecproj in Motion). With a path ending .fcproj or .ecproj: a copy there (the open project keeps its own file). A Motion project that records footage is never saved in place: only as a copy at another path. A file already there is only replaced with replace: true; a media file is never written.", inputSchema: obj({ app: APP_PARAM, path: { type: "string" }, replace: REPLACE_PARAM }) },
  { name: "MediaScreenshot", description: "A picture of the editor as it is drawn now.", inputSchema: obj({ app: APP_PARAM }), annotations: { readOnlyHint: true } },
  { name: "MediaExport", description: `Exports the active sequence (Video) or composition (Motion) to one file of an offered format (${allExportNames().join(", ")}) at \`path\`, which ends with the format's extension; a file already there is only replaced with replace: true. Video offers all of them but webm; Motion offers gif and webm (see MediaStatus). MP4 (H.264, HEVC, AV1) isn't offered yet.`, inputSchema: obj({ app: APP_PARAM, format: { type: "string", enum: allExportNames() }, path: { type: "string" }, resolution: { type: "string", enum: ["full", "half", "third", "quarter"], description: "Motion only (refused in Video): the render's size against the composition's own (default full; a smaller one renders faster)." }, replace: REPLACE_PARAM }, ["format", "path"]) },
];

/** An export that isn't offered is refused with why, and with what is. */
export const OWN_WORDS = { MediaExport: ["format"] } as const;

export const READ_ONLY_TOOLS = TOOLS.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name);

export const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });
/** An answer with its first line put before it. */
const about = (line: string, r: ToolResult): ToolResult => ({ ...r, content: r.content.map((c, i) => (i === 0 && c.type === "text" ? { type: "text", text: `${line}\n${c.text}` } : c)) });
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

/** The editor a call names. With none named: the only one among `among` whose panel is open; with none open, the only one there is. */
function appOf(d: ToolDeps, args: Record<string, unknown>, among: readonly MediaApp[] = APPS): MediaApp {
  const name = typeof args.app === "string" ? args.app.trim() : "";
  if (name !== "") return appNamed(name) ?? refuse(`there's no Media editor called "${name.slice(0, 40)}": use ${PANELS}`);
  if (among.length === 1) return among[0]!;
  const open = among.filter((a) => d.frames.list(a.id).length > 0);
  if (open.length === 1) return open[0]!;
  if (open.length === 0) return refuse(`no Media panel is open. Ask the person to open one (${among.map((a) => a.title).join(" or ")}), or name the editor with app: ${among.map((a) => a.panel).join(" or ")}.`);
  return refuse(`the ${open.map((a) => a.title).join(" and ")} panels are both open: say which with app: ${open.map((a) => a.panel).join(" or ")}.`);
}

type Served = ToolDeps & { /** The calling session, when it is known. */ me?: string };
const sessionOf = (f: Frame): string | undefined => f.state?.session ?? f.session;
const panelOf = (d: Served, app: MediaApp, f: Frame): string => `the ${app.title} panel${d.me === undefined || sessionOf(f) === d.me ? "" : sessionOf(f) === undefined ? " of another session" : ` of session ${sessionOf(f)}`}`;
/** The first line of an answer about a panel's project: which one it is. */
const lineOf = (d: Served, app: MediaApp, f: Frame): string => `In ${f.state?.name ?? (f.state?.target !== undefined ? baseName(f.state.target) : "a project with no file yet")} (${panelOf(d, app, f)}):`;
/** The panel an answer about a save or an export names: by its title, and the session when it isn't the caller's own. */
const whereOf = (d: Served, app: MediaApp, f: Frame): string => (d.me === undefined || sessionOf(f) === d.me ? app.title : panelOf(d, app, f));

/** The panel a call goes to: the calling session's own (one in view first, then the one used last), else the one `Frames.choose` finds. */
async function chosen(d: Served, app: MediaApp): Promise<Frame | undefined> {
  const own = d.me === undefined ? [] : d.frames.list(app.id).filter((f) => sessionOf(f) === d.me);
  return own.sort((a, b) => Number(a.state?.hidden === true) - Number(b.state?.hidden === true) || (b.state?.activeAt ?? 0) - (a.state?.activeAt ?? 0))[0] ?? d.frames.choose(app.id);
}

/** Whether `path` names the file a panel's project is. */
const opened = async (d: ToolDeps, f: Frame, path: string): Promise<boolean> => (f.state?.target !== undefined && samePath(f.state.target, path)) || (await isPicked(d.files, f.state?.picked, path));

/** Whether a file is at `path`. A place that can't be asked about is refused as that: nothing is written over a file nobody saw. */
const there = (d: ToolDeps, path: string): Promise<boolean> =>
  d.files.stat(path).then((s) => s !== null, (e) => refuse(`Nothing was written: it couldn't be checked whether ${baseName(path)} is already there (${message(e)}). Give a path that can be reached.`));

/** A copy or an export is never written over a project a panel has open, and over any other file that is there only when the call says so. */
async function mayWrite(d: Served, path: string, replace: boolean): Promise<void> {
  for (const app of APPS) {
    for (const f of d.frames.list(app.id)) if (await opened(d, f, path)) refuse(`Nothing was written: ${baseName(path)} is open in ${panelOf(d, app, f)}, and an open project is never written over. Give another path.`);
  }
  if (!replace && (await there(d, path))) refuse(`Nothing was written: ${baseName(path)} is already there and isn't the open project. Pass replace: true to write over it, or give another path.`);
}

const button = (app: MediaApp) => `its "${app.title}" button in the session's bar`;

/** Why a panel's editor isn't there: one this MOSS doesn't ship, or a download the person gets. */
const notThere = (app: MediaApp): string =>
  app.bundled !== undefined
    ? `${app.title}'s editor comes with MOSS, and this copy of MOSS doesn't have it`
    : `${app.title}'s editor isn't downloaded yet. Ask the person to press "Get the editor" in the ${app.title} panel`;

/** The frame a call goes to, ready to answer: or why there isn't one. */
async function readyFrame(d: Served, app: MediaApp): Promise<Frame> {
  const frame = await chosen(d, app);
  if (frame === undefined) return refuse(`the ${app.title} panel isn't open. Ask the person to open it (${button(app)}).`);
  const s = frame.state;
  if (s === undefined || s.fetched !== "ready") {
    if (s?.fetched === "fetching") return refuse(`${app.title}'s editor is still downloading; try again in a moment.`);
    if (s?.fetched === "checking") return refuse(`${app.title} is still looking for its editor; try again in a moment.`);
    return refuse(`${notThere(app)}.`);
  }
  if (!s.ready) return refuse(`${app.title}'s editor is still starting; try again in a moment.`);
  if (s.hidden) return refuse(`the ${app.title} panel is open but not showing, and its editor answers only while it shows. Ask the person to bring it into view (${button(app)}).`);
  // A file being handed to the editor (its open, its media read from beside the project) is finished first: the answer is the project as opened.
  const lost = await d.frames.settled(app.id);
  if (lost.length > 0) return refuse(`the ${app.title} editor didn't finish opening ${lost.join(", ")}: it went before it took the file. Open it again with MediaOpen.`);
  return frame;
}

async function relay(d: ToolDeps, frame: Frame, msg: ToPanel, timeoutMs = d.timeoutMs ?? RELAY_TIMEOUT_MS): Promise<{ msg: unknown; bytes?: Uint8Array }> {
  try {
    return await frame.channel.request(msg, undefined, { timeoutMs });
  } catch (e) {
    const m = message(e);
    if ((e as { code?: unknown }).code === "timeout") {
      if (msg.op === "save" || msg.op === "copy" || msg.op === "export") refuse(`the panel didn't finish in ${Math.round(timeoutMs / 1000)} s, so it isn't known whether the file was written. Check with MediaStatus (an unsaved project still shows as unsaved) before trying again.`);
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
    switch (name) {
      case "MediaStatus":
      {
        const only = typeof args.app === "string" && args.app.trim() !== "" ? appNamed(args.app) ?? refuse(`there's no Media editor called "${args.app.slice(0, 40)}": use ${PANELS}`) : undefined;
        const all = (await status(d, only)) as Record<string, any>;
        const part = args.part;
        const shown = APPS.filter((a) => only === undefined || a.id === only.id);
        if (part === "exports") return text(json(only !== undefined ? all.exports[only.panel] : all.exports));
        if (part === "lastProjectMedia") return text(json(all.lastProjectMedia ?? null));
        if (part === "panels") return text(json(Object.fromEntries(shown.map((a) => [a.panel, all[a.panel]?.panels ?? []]))));
        return text(json(all));
      }
      case "MediaOpen":
        return text(await open(d, args));
      case "MediaCommands": {
        const app = appOf(d, args);
        const list = commandList(result(await relay(d, await readyFrame(d, app), { op: "call", method: "commands", args: [] })));
        const q = typeof args.search === "string" ? args.search.trim().toLowerCase() : "";
        const found = q === "" ? list : list.filter((c) => JSON.stringify(c).toLowerCase().includes(q));
        return text(`${found.length} of ${list.length} commands${q !== "" ? ` matching "${q}"` : ""}:\n${fitted(found, "Find one with search.")}`);
      }
      case "MediaInspect": {
        const app = appOf(d, args);
        const what = args.what === "ui" || args.what === "sequence" || args.what === "files" || args.what === "clips" || args.what === "exports" || args.what === "media" || args.what === "beside" || args.what === "head" ? args.what : "project";
        const frame = await readyFrame(d, app);
        return about(lineOf(d, app, frame), text(fitted(result(await relay(d, frame, { op: "call", method: "inspect", args: [what, args.path] })), "Ask for less with what: clips, media, exports or sequence.")));
      }
      case "MediaExecute": {
        const app = appOf(d, args);
        if (typeof args.command !== "string" || args.command === "") refuse("MediaExecute needs a command (see MediaCommands)");
        const frame = await readyFrame(d, app);
        const line = lineOf(d, app, frame);
        return about(line, text(fitted(result(await relay(d, frame, { op: "call", method: "execute", args: [args.command, args.params ?? {}] })))));
      }
      case "MediaScreenshot": {
        const app = appOf(d, args);
        const frame = await readyFrame(d, app);
        const shot = result(await relay(d, frame, { op: "call", method: "screenshot", args: [{}] })) as { data?: unknown; base64?: unknown; pngBase64?: unknown } | null;
        const pic = typeof shot?.data === "string" ? shot.data : typeof shot?.pngBase64 === "string" ? shot.pngBase64 : typeof shot?.base64 === "string" ? shot.base64 : undefined;
        if (pic === undefined) refuse("the editor gave no picture");
        return { content: [{ type: "text", text: lineOf(d, app, frame) }, { type: "image", data: pic!, mimeType: "image/png" }] };
      }
      case "MediaSave":
        return text(await save(d, args));
      case "MediaExport":
        return text(await exportTo(d, args));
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

/** A project's name from the editor's own inspection, for a panel that hasn't said one (a frame mounted again). */
async function askedName(d: ToolDeps, f: Frame): Promise<string | null> {
  if (f.state?.ready !== true || f.state.hidden) return null;
  try {
    const doc = result(await relay(d, f, { op: "call", method: "inspect", args: ["project"] }, STATUS_ASK_MS)) as { project?: { path?: unknown; name?: unknown } } | null;
    for (const k of ["path", "name"] as const) {
      const v = doc?.project?.[k];
      if (typeof v === "string" && v !== "") return baseName(v);
    }
  } catch {
    // An editor that doesn't answer in time: the name stays unknown.
  }
  return null;
}

export async function status(d: ToolDeps, only?: MediaApp): Promise<unknown> {
  const out: Record<string, unknown> = {};
  const exportsOut: Record<string, unknown> = {};
  for (const app of APPS.filter((a) => only === undefined || a.id === only.id)) {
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
        ...(f.state?.media !== undefined && f.state.media.length > 0 ? { mediaLoaded: f.state.media } : {}),
      }))),
      ...(p !== undefined ? { waitingToOpen: p.path ?? p.name } : {}),
    };
    exportsOut[app.panel] = { offered: exportsOf(app).map((e) => ({ format: e.id, extension: e.ext })), note: REFUSALS[app.id] };
  }
  out.exports = exportsOut;
  const log = d.frames.lastMediaLog();
  if (log !== undefined) out.lastProjectMedia = { project: log.project, read: log.read, refused: log.refused };
  return out;
}

async function open(d: Served, args: Record<string, unknown>): Promise<string> {
  const path = typeof args.path === "string" ? args.path : refuse("MediaOpen needs a path");
  // The editor that takes the file; among several that do (a still, a clip), the one whose panel is open.
  const named = typeof args.app === "string" && args.app !== "";
  const takers = APPS.filter((a) => kindOf(a, path) !== undefined);
  if (!named && takers.length === 0) refuse(`${baseName(path)}: no Media editor takes .${extOf(path) || "(no extension)"} files`);
  const app = named ? appOf(d, args) : takers.find((a) => d.frames.list(a.id).length > 0) ?? takers[0]!;
  const kind = kindOf(app, path) ?? refuse(`${app.title} doesn't open .${extOf(path) || "(no extension)"} files`);
  const importing = kind === "media";
  // Another session's panel is the person's to look at: a file lands in it only when the call says it is to be seen.
  const frames = d.frames.list(app.id), inView = frames.find((f) => f.state?.ready === true && !f.state.hidden);
  if (inView !== undefined && args.show !== true && d.me !== undefined && !frames.some((f) => sessionOf(f) === d.me)) {
    const shown = inView.state?.name ?? "a project with no file yet";
    if (await opened(d, inView, path)) return `${baseName(path)} is open already in ${panelOf(d, app, inView)}: the tools work there, in front of the person.`;
    return refuse(`${baseName(path)} wasn't ${importing ? "imported" : "opened"}: this session has no ${app.title} panel of its own, and ${panelOf(d, app, inView)} shows ${shown}. Pass show: true to ${importing ? "import it into that project" : `open it there in place of ${shown}`}, or ask the person to open the ${app.title} panel in this session.`);
  }
  const bytes = await readWhole(d.files, path);
  const frame = await chosen(d, app);
  const r = await d.frames.open(app, { name: baseName(path), path, bytes, ...(d.me !== undefined && args.show !== true ? { by: d.me } : {}), ...(importing ? { import: true as const } : {}) }, frame, args.discard === true);
  const name = baseName(path);
  if (r.delivered) return importing ? `Imported ${name} into the open project in ${whereOf(d, app, r.frame)}. The file itself is only read, never written.${r.note !== undefined ? ` ${r.note}` : ""}` : `Opened ${name} in ${whereOf(d, app, r.frame)}.${r.note !== undefined ? ` ${r.note}` : ""}`;
  if ("restarting" in r && r.restarting === true) {
    // The panel starts its editor again to drop the unsaved work; the file opens in the frame that comes back.
    const wait = d.restartWaitMs ?? RESTART_WAIT_MS;
    const until = Date.now() + wait;
    while (Date.now() < until) {
      await new Promise((res) => setTimeout(res, 100));
      if (d.frames.pending(app.id) === undefined && d.frames.list(app.id).some((f) => f.state?.ready === true && f.state.name === name)) return `Opened ${name} in ${app.title}, in an editor started again to drop the changes.`;
    }
    refuse(`${name} wasn't opened: ${app.title} was started again to drop the unsaved changes and didn't show the file within ${Math.round(wait / 1000)} s`);
  }
  // The panel's open project has unsaved changes: nothing moved.
  if ("refused" in r) return refuse(`${r.refused}. Save it first, or pass discard: true`);
  if ("failed" in r) return refuse(`${name} wasn't opened: ${r.failed}. The panel's file name and where it saves are unchanged.`);
  if (r.frame?.state?.ready === true && r.frame.state.hidden === true) return `${name} will ${importing ? "be imported" : "open"} in ${app.title} when its panel is showing. Ask the person to bring it into view (${button(app)}).`;
  if (r.frame === undefined) return `${name} will ${importing ? "be imported" : "open"} in ${app.title} when its panel opens. Ask the person to open the ${app.title} panel (${button(app)}).`;
  if (r.frame.state?.fetched === "failed") return refuse(`${name} can't ${importing ? "be imported" : "open"}: ${notThere(app)}.`);
  return `${name} will ${importing ? "be imported" : "open"} in ${app.title} as soon as its editor has started.`;
}

/** Why `path` can't be written by a save or an export: a media file this panel loaded, or any file the editor imports. Media are read-only. */
export function readOnlyReason(app: MediaApp, frame: Frame, path: string): string | undefined {
  if (frame.state?.media?.some((m) => samePath(m, path)) === true) return `${baseName(path)} is a media file the project loaded: media files are read-only and are never written`;
  return undefined;
}

async function save(d: Served, args: Record<string, unknown>): Promise<string> {
  const app = appOf(d, args);
  const frame = await readyFrame(d, app);
  const path = typeof args.path === "string" && args.path !== "" ? args.path : undefined;
  const target = frame.state?.target;
  // A path that is the open project's own file (canonical paths) is that project's save: gated, never an ungated copy.
  const own = path !== undefined && (await opened(d, frame, path));
  if (path === undefined || (own && app.inPlace.includes(extOf(path)))) {
    const answer = (await relay(d, frame, { op: "save", ...(args.replace === true ? { replace: true } : {}) }, d.saveTimeoutMs ?? SAVE_RELAY_MS)).msg as SaveAnswer;
    if (answer?.saved === true) return `Saved ${answer.name} to ${answer.to} (${whereOf(d, app, frame)}).`;
    if (answer?.saved === false && answer.changed !== undefined) return refuse(changedText({ name: frame.state?.name ?? "the project's file", changed: answer.changed, ...(d.me !== undefined ? { me: d.me } : {}), plugin: "Media", open: "MediaOpen" }));
    return refuse(`Not saved: ${answer?.reason ?? "the panel didn't say why"}`);
  }
  const f = copyFormat(app, path);
  if ("refused" in f) return refuse(f.refused);
  const ro = readOnlyReason(app, frame, path);
  if (ro !== undefined) return refuse(ro);
  if (!own) await mayWrite(d, path, args.replace === true);
  // The copy is the editor's, of the project Media opened (it refuses when the editor shows another); the write is ours,
  // through MOSS's files as the calling session, and its replace rules are the engine's.
  const got = await relay(d, frame, { op: "copy", name: baseName(path), path }, d.saveTimeoutMs ?? SAVE_RELAY_MS);
  if (got.bytes === undefined || got.bytes.length === 0) refuse("the editor gave no file to save");
  // Making the file takes a while: what came to `path` meanwhile is not written over either.
  if (!own) await mayWrite(d, path, args.replace === true);
  try {
    await writeDocument(d.files, path, got.bytes!, d.me);
  } catch (e) {
    return refuse(`Not saved: ${e instanceof Error ? e.message : String(e)}`);
  }
  const after = target === undefined ? " The project has no file of its own yet: this is a copy." : " The open project keeps its own file.";
  return `Saved ${baseName(path)} (${got.bytes!.length} bytes) at ${path} (${whereOf(d, app, frame)}).${after}`;
}

async function exportTo(d: Served, args: Record<string, unknown>): Promise<string> {
  const format = typeof args.format === "string" ? args.format : "";
  // With no editor named: the editors that offer this format; an MP4 family name is refused by the one whose panel is open.
  if (isMp4Family(format) && !(typeof args.app === "string" && args.app.trim() !== "")) {
    const open = APPS.filter((a) => d.frames.list(a.id).length > 0);
    if (open.length === 1) return refuse(`${REFUSALS[open[0]!.id]} Offered: ${exportNamesOf(open[0]!).join(", ")}.`);
    return refuse(APPS.map((a) => `${a.title}: ${REFUSALS[a.id]} Offered: ${exportNamesOf(a).join(", ")}.`).join(" "));
  }
  const offering = APPS.filter((a) => exportKindOf(a, format) !== undefined);
  const app = appOf(d, args, offering.length > 0 ? offering : APPS);
  const kind = exportKindOf(app, format);
  if (kind === undefined) return refuse(isMp4Family(format) ? `${REFUSALS[app.id]} Offered: ${exportNamesOf(app).join(", ")}.` : `"${format.slice(0, 40)}" isn't an export ${app.title} offers. Offered: ${exportNamesOf(app).join(", ")}.`);
  const path = typeof args.path === "string" && args.path !== "" ? args.path : refuse("MediaExport needs a path");
  const bad = wrongExtension(kind, path);
  if (bad !== undefined) return refuse(bad);
  const frame = await readyFrame(d, app);
  const ro = readOnlyReason(app, frame, path);
  if (ro !== undefined) return refuse(ro);
  await mayWrite(d, path, args.replace === true);
  if (args.resolution !== undefined && app.id !== "effectcraft") return refuse(`${app.title} exports at the sequence's own size, so nothing was exported: leave out resolution (it is Motion's).`);
  const resolution = typeof args.resolution === "string" && ["full", "half", "third", "quarter"].includes(args.resolution) ? args.resolution : undefined;
  const got = await relay(d, frame, { op: "export", format: kind.id, ...(resolution !== undefined && app.id === "effectcraft" ? { resolution } : {}) }, d.saveTimeoutMs ?? SAVE_RELAY_MS);
  if (got.bytes === undefined || got.bytes.length === 0) {
    const why = (got.msg as { reason?: unknown } | null)?.reason;
    return refuse(`the editor gave no ${kind.label} file${typeof why === "string" ? `: ${why}` : ""}`);
  }
  // A render takes minutes: what came to `path` meanwhile is not written over either.
  await mayWrite(d, path, args.replace === true);
  try {
    await writeDocument(d.files, path, got.bytes!, d.me);
  } catch (e) {
    return refuse(`Not exported: ${e instanceof Error ? e.message : String(e)}`);
  }
  return `Exported ${kind.label} to ${path} (${got.bytes!.length} bytes, ${whereOf(d, app, frame)}).`;
}
