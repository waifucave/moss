import { actorField, targetLevel } from "../tree/session-level";
import { attachFirst } from "../tree/attach-first";
// MCP tools across computers (spec §9.1 "MCP tools across computers", the owner's design of November 3; plan §4 J,
// M2, with lane B). The MCP host itself (servers, sign-ins, the MCP block in the prompt) is lanes B's and D's; this
// is where a call runs and where its files land.
//
// * A local server (a `stdio` command, or plugin code bound to its computer) runs on each computer it is installed on.
//   On two or more, each of its tools gains a required `computer` field listing them, and the call runs there; on one,
//   there is no field and every call goes to it. A server that gained a computer since the prompt's list was made has
//   no field yet, so its calls go to its first computer until the refresh; a field's value is checked against the
//   live list.
// * A remote server (`http`, or plugin code that only talks to the web) runs from anywhere. Each of its tools gains an
//   optional `saveTo` folder in the tree: the computer that holds that folder makes the call, so the files land there
//   without a second transfer. Without it, the computer running the session makes the call and the files go to the
//   session's scratch folder.
// * A call's files are its embedded resources and images: the computer that made the call writes them into the folder
//   and puts their tree paths in the result instead.
// * A host half's tool may also hand back a large file by path: an MCP `resource_link` whose `file:` address names a
//   file the half wrote in its own temp folder (`<home>/run/plugin-tmp/<process>/`, its `TMPDIR`). The computer that ran
//   the call checks it (`handedFile`: a regular file, no link on the way, inside that folder; there is no size limit) and
//   then moves it to where an embedded file would be saved, named and judged the same
//   (`saveFiles`: a rename of any size, or, across disks, a copy that is first checked to fit), and the result says "Saved a file to <path>". A link that fails the checks becomes "A file the tool
//   returned wasn't saved: <why>"; a `file:` link never reaches the model as it is. Any other scheme passes unchanged.
// * A name clash: a server whose tools already have a `computer` or `saveTo` field gets `mossComputer` or
//   `mossSaveTo` instead, for that server.
// * Another computer's call is `tool.run` with the tool `mcp__<server>__<tool>`, judged there as a command at the
//   stricter of that computer's level and the call's (R1), its answer bound to the tool and its input.
// * Mirror installs a local server on the other computers, each copy running on its own computer: `mcp.mirror` to
//   each, which installs only with the user's answer for that computer's own card.
// * An attached session (the owner's decision of 2026-12-18, normal tool mode) names where each call runs itself (`at`): its
//   tools carry no `computer` field, so their schemas never change when it attaches elsewhere.
import { checkActFence, fenceParam, type ActFence } from "../tree/fencing";
import { copyFile, lstat, rename, unlink } from "node:fs/promises";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join as joinPath, resolve as resolvePath, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { FILE_EXT_BY_TYPE } from "@waifucave/moss-plugin-sdk";
import { checkRoomToCopy, NoRoomToCopy } from "./copy-room";
import { holdFile, putNew } from "./held-files";
import type { HereJudge } from "../tree/here-judge";
import { z } from "zod";
import { FencingToken, Level, SessionId, SignedCardAnswer, type Caller, type TurnOrigin } from "@waifucave/moss-protocol";
import { ContractError, isContractError, type Unsubscribe } from "../contracts/common";
import type { LinkTransport } from "../contracts/link-transport";
import { isTreePath, onAbort } from "../tree/tools";
import { OpenCalls } from "../approvals/card-waits";
import { askContextOf, judgePeer, withAnswer, type AnswerAsker, type Answers, type AskContext } from "../tree/judge";
import { askedParam, type AskedOf, offlineAs } from "../tree/remote";
import type { LocalHolder } from "../tree/holder";
import type { CoreTree, TreeDirectory } from "../tree/tree";

/** A tool as the MCP host lists it. */
export interface McpToolDef {
  /** A plugin tool's own title, plain and bounded (`runtime-sdk/tool-display.ts`): display only, never sent to the
   *  model. A save card can display it, but a rule always uses the served name. A remote listing's tools never take one (`mcp-listing.ts`). */
  title?: string;
  name: string;
  description?: string;
  inputSchema: { type: "object"; properties?: Record<string, unknown>; required?: string[]; [k: string]: unknown };
  /** A `host` server's tool: the tool of the same server that says what a call would do (`moss/cardLine`), and the input fields that hold the session's
   *  files (`moss/inputFiles`), and whether a call spends money (`moss/costs`); from a local listing only (`runtime-sdk/turn-loop/plugin-extras.ts`). */
  cardLine?: string;
  costs?: true;
  inputFiles?: readonly string[];
  /** MCP Apps (`mcp-apps/`): the tool's `_meta.ui` as the engine keeps it, from a local listing only (a remote computer's
   *  listing carries none): the page it names (`ui://`, checked) and who may call it. */
  ui?: ToolUi;
  /** The tool's `_meta["moss/descriptionByLevel"]` once checked (`runtime-sdk/turn-loop/description-by-level.ts`), from a
   *  local listing only: the text a session at each level is offered, `*` for the rest. Never sent to another computer. */
  descriptionByLevel?: Readonly<Record<string, string>>;
  /** The tool's MCP `annotations`, reduced to the one word a listing keeps: `readOnlyHint`, as the owning
   *  computer's listing gave it (`runtime-sdk/turn-loop/plugin-mcp.ts` reads it from `tools/list`; every other
   *  annotation is never read). Sent to another computer in its `mcp.list` listing, where it decides only
   *  whether a `run_tool` call of this tool may run beside a round's other calls (`tree/run-tool.ts`): never
   *  what the tool may do, and never a permission. */
  annotations?: { readOnlyHint?: boolean };
}

/** `_meta.ui` of a tool, reduced: the page's address when it names one, and who may call the tool (default both). */
export interface ToolUi {
  entry?: true;
  resourceUri?: string;
  visibility: readonly ("model" | "app")[];
}

/** Where a server runs: local ones on the computers it is installed (or ticked) on, in order; remote ones anywhere. */
export interface McpServerPlacement {
  name: string;
  kind: "local" | "remote";
  /** Local servers: the computers that have it, the first first. */
  computers: readonly string[];
  /** Used only from this computer, by the sessions that live on it (`plugin-place.ts`): `computers` is this one alone, wherever a session is attached. */
  home?: true;
}

/** What another computer's call of a server that is used at home only is answered: that computer's session has its own. */
export const usedAtHomeOnly = (server: string, self: string): string => `${server} on ${self} is used only by the bots and sessions that live there`;

/** The fields a server's tools carry, as the prompt's list gave them. */
export interface McpFields {
  computer?: string;
  saveTo?: string;
}

export type McpContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | { type: "resource"; resource: { uri: string; mimeType?: string; text?: string; blob?: string } }
  | { type: "resource_link"; uri: string; name?: string; mimeType?: string; [k: string]: unknown }
  | { type: string; [k: string]: unknown };

export interface McpResult {
  content: McpContent[];
  isError?: boolean;
  [k: string]: unknown;
}

/** Calls a tool of a server running on this computer (lanes B and D's MCP host). */
export type McpCaller = (call: { server: string; tool: string; input: Record<string, unknown>; as: Caller; session: string; /** The call's own id, as its card had it (`moss/fixed`). */ callId?: string; signal?: AbortSignal; sessionLevel?: Level; descriptionShown?: string; /** Who asks can be shown a tool's page (`mcp-apps/window-words.ts`). */ pages?: boolean }) => Promise<McpResult>;

/** Each server's tools with the fields this placement gives them, and the names it used. */
export function placementFields(server: McpServerPlacement, tools: readonly McpToolDef[]): { tools: McpToolDef[]; fields: McpFields } {
  const has = (name: string) => tools.some((t) => Object.prototype.hasOwnProperty.call(t.inputSchema.properties ?? {}, name));
  if (server.kind === "local") {
    if (server.computers.length < 2) return { tools: tools.map((t) => structuredClone(t)), fields: {} };
    const field = has("computer") ? "mossComputer" : "computer";
    return {
      fields: { computer: field },
      tools: tools.map((t) => {
        const s = structuredClone(t.inputSchema);
        s.properties = { ...(s.properties ?? {}), [field]: { type: "string", enum: [...server.computers], description: "The environment to run this on." } };
        s.required = [...new Set([...(s.required ?? []), field])];
        return { ...structuredClone(t), inputSchema: s };
      }),
    };
  }
  const field = has("saveTo") ? "mossSaveTo" : "saveTo";
  return {
    fields: { saveTo: field },
    tools: tools.map((t) => {
      // A plugin tool that says what a call would do, or is handed the session's files, stays with the session's environment: its own marks hold there alone.
      if (t.cardLine !== undefined || t.inputFiles !== undefined || t.costs === true) return structuredClone(t);
      const s = structuredClone(t.inputSchema);
      s.properties = { ...(s.properties ?? {}), [field]: { type: "string", description: "A folder in the tree (home/<Environment>/…) for the files this returns; the environment that holds it makes the call." } };
      return { ...structuredClone(t), inputSchema: s };
    }),
  };
}

/** The tool name `tool.run` carries for an MCP call. */
export const mcpToolName = (server: string, tool: string) => `mcp__${server}__${tool}`;
export function parseMcpToolName(name: string): { server: string; tool: string } | null {
  const m = /^mcp__([^_](?:[^_]|_(?!_))*)__(.+)$/.exec(name);
  return m ? { server: m[1]!, tool: m[2]! } : null;
}

/** The extension a saved file gets, from its declared MIME type alone (the review's should-fix 1): never from a name
 *  the tool or the model chose. Anything else is `.bin`. The table is the plugin SDK's, shared with the plugins. */
export const SAVED_FILE_EXT: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(FILE_EXT_BY_TYPE).map(([type, ext]) => [type, `.${ext}`]));

/** A plain file name for a call's file: `<call id>-<n>[-<the resource's name>]<extension>`, each part from a safe set
 *  (letters and digits of any language, `_` and `-`: no separator, no dot, so no leading dot and no extension of its own),
 *  bounded, and the extension by the declared MIME type only. */
export function savedFileName(callId: string, i: number, c: McpContent): string {
  // Bounded by its bytes: a letter can be three or four, and a disk takes 255 of them for a name.
  const safe = (s: string, n: number) => {
    let out = [...s.normalize("NFC").replace(/[^\p{L}\p{M}\p{N}_-]/gu, "_")].slice(0, n).join("");
    while (Buffer.byteLength(out) > n * 2) out = [...out].slice(0, -1).join("");
    return out;
  };
  const prefix = `${safe(callId, 80)}-${i}`;
  const link = c.type === "resource_link";
  const mime = c.type === "image" || link ? (c as { mimeType?: unknown }).mimeType : (c as { resource: { mimeType?: unknown } }).resource.mimeType;
  const ext = typeof mime === "string" ? SAVED_FILE_EXT[mime.toLowerCase().split(";")[0]!.trim()] ?? ".bin" : ".bin";
  if (c.type === "image") return `${prefix}${ext}`;
  const uri = String(link ? (c as { uri?: unknown }).uri ?? "" : (c as { resource: { uri?: unknown } }).resource.uri ?? "");
  let base = "";
  try {
    base = decodeURIComponent(new URL(uri).pathname.split("/").pop() ?? "");
  } catch {
    base = uri.split(/[\\/]/).pop() ?? "";
  }
  // A handed file's own name for it, when it gives one (the link's `name`), else the file's.
  if (link && typeof (c as { name?: unknown }).name === "string" && (c as { name: string }).name !== "") base = (c as { name: string }).name;
  // The name without whatever extension it says: the MIME type gives the one it gets.
  const dot = base.lastIndexOf(".");
  base = safe(dot > 0 ? base.slice(0, dot) : base, 60);
  return `${prefix}${base ? `-${base}` : ""}${ext}`;
}

/** Pictures that are shown to the model and already saved: the savers below leave them as they are. */
const shownOnly = new WeakSet<object>();

/** A handed file its tool marked `moss/output` (a `host` server's alone: the caller's to hold to), moved into the session's outputs folder. The engine names it
 *  and picks a free name there, so nothing is written over and no path comes from the plugin. A picture is shown to the model too, as `preview` makes it
 *  small; the file stays whole. One that can't be put there is kept and said so, never removed (`held-files.ts`). Any other item is returned as it is. */
export async function keepOutputFiles(result: McpResult, dir: { real: string; tree?: string }, o: { session: string; callId: string; preview(path: string): Promise<string | undefined>; kept?(path: string): void; put?: typeof putNew }): Promise<McpResult> {
  const marked = (c: McpContent): boolean => handed.has(c) && (c as { _meta?: Record<string, unknown> })._meta?.["moss/output"] === true;
  if (!(result.content ?? []).some(marked)) return result;
  const out: McpContent[] = [];
  let i = 0;
  for (const c of result.content ?? []) {
    if (!marked(c)) {
      out.push(c);
      continue;
    }
    const link = handed.get(c)!;
    const name = savedFileName(o.callId, i++, c);
    let at: string, said: string;
    try {
      const saved = await (o.put ?? putNew)(link.path, dir.real, name);
      at = joinPath(dir.real, saved);
      said = `Saved a file to ${dir.tree === undefined ? at : `${dir.tree.replace(/\/+$/, "")}/${saved}`}`;
    } catch (e) {
      at = await holdFile(link.path, o.session, name);
      said = `A file was made but couldn't be put in the outputs folder: ${moveFailure(e)}. It is kept at ${at}, and is moved to the outputs folder once there is room. Don't make it again.`;
    }
    o.kept?.(at);
    const small = /\.(png|jpe?g|webp|gif)$/i.test(at) ? await o.preview(at).catch(() => undefined) : undefined;
    if (small !== undefined) {
      const picture = { type: "image", data: small, mimeType: "image/jpeg" } as McpContent;
      shownOnly.add(picture);
      out.push(picture);
    }
    out.push({ type: "text", text: said });
  }
  return { ...result, content: out };
}

/** What a call made for a session that was deleted meanwhile: the files are removed, and the result says nothing of them. */
export async function dropOutputFiles(result: McpResult): Promise<McpResult> {
  const files = (result.content ?? []).filter((c) => handed.has(c));
  await Promise.all(files.map((c) => unlink(handed.get(c)!.path).catch(() => {})));
  return { ...result, content: (result.content ?? []).filter((c) => !handed.has(c)) };
}

/** The text that stands for a file link that was not taken. */
const notSaved = (why: string): McpContent => ({ type: "text", text: `A file the tool returned wasn't saved: ${why}` });

/** The links `handedFile` accepted, by the item itself: only the engine can put an item here (a tool's JSON is never in the
 *  set), so a `file:` link anywhere else is one nothing checked. */
const handed = new WeakMap<object, { path: string; size: number }>();

const isFileLink = (c: McpContent): boolean => c.type === "resource_link" && typeof (c as { uri?: unknown }).uri === "string" && /^file:/i.test((c as { uri: string }).uri);

/** A `file:` resource_link as a host half's tool handed it back: the same item when it names a regular file inside `tmp`
 *  (the folder of the plugin's own host process, which is its `TMPDIR`) with no link on the way, of any size,
 *  else the text that says it wasn't saved and why. Nothing is read, only looked at (`lstat`). Any other item is returned
 *  as it is. */
export function handedFile(c: McpContent, tmp: string | undefined, env: { win32?: boolean; realpath?: (p: string) => string } = {}): McpContent {
  const win32 = env.win32 ?? process.platform === "win32";
  const real = env.realpath ?? ((p: string) => realpathSync.native(p));
  // Windows spells a path in any case and may name a folder by its 8.3 short name: names are compared folded.
  const fold = (p: string) => (win32 ? p.toLowerCase() : p);
  const within = (p: string, r: string) => fold(p) === fold(r) || fold(p).startsWith(fold(r.endsWith(sep) ? r : r + sep));
  if (!isFileLink(c)) return c;
  if (tmp === undefined) return notSaved("only a plugin's own host half may hand back a file by path");
  let path: string;
  try {
    const url = new URL((c as { uri: string }).uri);
    if (url.host !== "" && url.host.toLowerCase() !== "localhost") return notSaved("a file address names this environment's own files only");
    path = fileURLToPath(url);
  } catch {
    return notSaved("its address isn't a file path");
  }
  if (!isAbsolute(path)) return notSaved("its path isn't absolute");
  path = resolvePath(path);
  // The folder as the plugin may have been told it (`TMPDIR`) or as the disk spells it (a link above it, `/var` on a Mac).
  let base: string | undefined;
  const roots = [resolvePath(tmp)];
  try {
    roots.push(real(tmp));
  } catch {
    return notSaved("the plugin's temp folder isn't there");
  }
  for (const r of roots) if (within(path, r)) base = r;
  // On Windows a path the lexical check doesn't place may still be in the folder under another case or a short name: the
  // disk's own spelling of it decides (a link there is resolved by that spelling, and the result is inside the folder).
  if (base === undefined && win32) {
    try {
      const canonical = real(path);
      const hit = roots.find((r) => within(canonical, r));
      if (hit !== undefined) {
        path = canonical;
        base = hit;
      }
    } catch {
      // Not inside by name, and the disk can't place it either: outside, whether or not anything is there.
    }
  }
  if (base === undefined) return notSaved("it isn't inside the plugin's own temp folder");
  const parts = path.slice(base.length).split(sep).filter((x) => x !== "");
  if (parts.length === 0) return notSaved("it names the temp folder itself, not a file");
  try {
    let at = base;
    for (const [i, part] of parts.entries()) {
      at = joinPath(at, part);
      const st = lstatSync(at);
      if (st.isSymbolicLink()) return notSaved("a link is on the way to it");
      if (i < parts.length - 1) {
        if (!st.isDirectory()) return notSaved("a part of its path isn't a folder");
        continue;
      }
      if (!st.isFile()) return notSaved("it isn't a regular file");
      if (st.nlink > 1) return notSaved("it has more than one name on the disk");
      handed.set(c, { path, size: st.size });
    }
  } catch {
    return notSaved("it isn't there");
  }
  return c;
}

/** Deletes every handed file of `result` still on the disk: a file the call took was moved and is gone; one it didn't (a
 *  refused judgement, no folder, a failed move, any early exit) is the plugin's leftover and is removed, never followed
 *  through a link (an unlink of a link removes the link). */
async function discardHanded(result: McpResult): Promise<void> {
  for (const c of result.content ?? []) {
    const link = handed.get(c);
    if (link !== undefined) await unlink(link.path).catch(() => {});
  }
}

/** Moves a handed file to `dest` (an existing file there is replaced): a rename, of any size, or, across volumes, a copy
 *  and then the source removed, which is first checked to fit (`NoRoomToCopy`, before a byte is written). `env` is a
 *  test seam. */
export async function placeFile(from: string, dest: string, env: { rename?: typeof rename; free?: (dir: string) => number | undefined } = {}): Promise<void> {
  try {
    await (env.rename ?? rename)(from, dest);
    return;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
  }
  checkRoomToCopy((await lstat(from)).size, dirname(dest), env.free);
  try {
    await copyFile(from, dest);
  } catch (e) {
    await unlink(dest).catch(() => {});
    throw e;
  }
  await unlink(from);
}

/** Why a move failed, said plainly: a copy that wouldn't fit names both sizes; anything else names its code. */
const moveFailure = (e: unknown): string => (e instanceof NoRoomToCopy ? e.message : `it couldn't be moved (${(e as NodeJS.ErrnoException).code ?? "an error"})`);

/** Another computer's answer, a `file:` link in it taken out: this computer checked no file for it (a computer on an older
 *  build hands such a link back as it came), so it never reaches the model. */
export function withoutFileLinks(result: McpResult): McpResult {
  if (!(result.content ?? []).some((c) => isFileLink(c))) return result;
  return { ...result, content: result.content.map((c) => (isFileLink(c) ? notSaved("the environment that ran the tool didn't save it") : c)) };
}

/** Another computer's answer: its pictures as pictures only within the bounds this computer keeps them to here (an image type,
 *  base64 data, `INLINE_IMAGES_MAX_CHARS` in all); a picture past them is left out with one line (its file line stays). */
export function boundedImages(result: McpResult): McpResult {
  const content = result.content ?? [];
  if (!content.some((c) => c.type === "image")) return result;
  let left = INLINE_IMAGES_MAX_CHARS;
  return {
    ...result,
    content: content.map((c) => {
      if (c.type !== "image") return c;
      const { data, mimeType } = c as { data?: unknown; mimeType?: unknown };
      const ok = typeof data === "string" && typeof mimeType === "string" && /^image\/[a-z0-9.+-]+$/i.test(mimeType) && /^[A-Za-z0-9+/=\r\n]*$/.test(data) && data.length <= left;
      if (!ok) return { type: "text" as const, text: "(a picture in this result wasn't shown: it isn't one this environment shows, or the result's pictures are too large)" };
      left -= (data as string).length;
      return c;
    }),
  };
}

/** Where there is no computer node (no links, so no router and no holder: `localMcpRunner`): a result's handed files moved
 *  into `folder` (`real`, a real folder on this disk, a session's scratch folder; `tree` the name the result gives it), with no
 *  judgement of a destination, as the rest of that runner saves nothing elsewhere. With no folder, a handed file isn't saved and the result says so. */
export async function saveHandedFiles(result: McpResult, folder: (() => { real: string; tree?: string }) | undefined, callId: string): Promise<McpResult> {
  try {
    return await saveHandedFilesInner(result, folder, callId);
  } finally {
    await discardHanded(result);
  }
}

async function saveHandedFilesInner(result: McpResult, folder: (() => { real: string; tree?: string }) | undefined, callId: string): Promise<McpResult> {
  if (!(result.content ?? []).some((c) => isFileLink(c))) return result;
  const out: McpContent[] = [];
  let i = 0;
  for (const c of result.content ?? []) {
    const link = handed.get(c);
    if (link === undefined) {
      out.push(isFileLink(c) ? notSaved("this environment didn't take it from a plugin's own host half") : c);
      continue;
    }
    if (folder === undefined) {
      out.push(notSaved("this environment has no folder to save it in"));
      continue;
    }
    const saved = savedFileName(callId, i++, c);
    try {
      const dir = folder();
      await placeFile(link.path, joinPath(dir.real, saved));
      out.push({ type: "text", text: `Saved a file to ${dir.tree === undefined ? joinPath(dir.real, saved) : `${dir.tree.replace(/\/+$/, "")}/${saved}`}` });
    } catch (e) {
      out.push(notSaved(moveFailure(e)));
    }
  }
  return { ...result, content: out };
}

/** Writes a result's files into `folder` (a tree folder on this computer) and puts their tree paths in the result
 *  instead. A session's (lane XC's C, the review's should-fix 1): the folder and every file are judged first as that
 *  bot's own Write of each (`here`, one judgement for the call, its one card), then written under that judgement; with
 *  no judgement nothing is written. Anyone else's are part of the call that was approved; the fence still applies. */
/** The most of a result's pictures, in base64 characters, that ride inline beside their saved files (`inlineImages`): one link
 *  frame holds 16 MiB, and the answer carries the rest of the result too. A picture past it is only saved, as before. */
export const INLINE_IMAGES_MAX_CHARS = 8 * 1024 * 1024;

export async function saveFiles(holder: LocalHolder, result: McpResult, folderOf: string | (() => string), callId: string, as: Caller, here?: HereJudge, ownScratch = false, sink?: (name: string, file: { base64: boolean; data: string; from?: string }) => void | Promise<void>, o?: { inlineImages?: boolean }): Promise<McpResult> {
  try {
    return await saveFilesInner(holder, result, folderOf, callId, as, here, ownScratch, sink, o?.inlineImages === true);
  } finally {
    await discardHanded(result);
  }
}

async function saveFilesInner(holder: LocalHolder, result: McpResult, folderOf: string | (() => string), callId: string, as: Caller, here?: HereJudge, ownScratch = false, sink?: (name: string, file: { base64: boolean; data: string; from?: string }) => void | Promise<void>, inlineImages = false): Promise<McpResult> {
  const out: McpContent[] = [];
  let i = 0;
  // `inlineImages`: each picture also stays in the result as the picture (the model sees it, as a tool run with no node shows it),
  // within `INLINE_IMAGES_MAX_CHARS` in all.
  let inlineLeft = inlineImages ? INLINE_IMAGES_MAX_CHARS : 0;
  const files = (result.content ?? []).filter((c) => (c.type === "image" && !shownOnly.has(c)) || handed.has(c) || (c.type === "resource" && (c as { resource?: { blob?: unknown; text?: unknown } }).resource !== undefined
    && ((c as { resource: { blob?: unknown; text?: unknown } }).resource.blob !== undefined || (c as { resource: { blob?: unknown; text?: unknown } }).resource.text !== undefined)));
  // The folder is named only when there is a file to save (a session's scratch folder may have no folder-tree name,
  // a MOSS home outside the user's home): a result of text alone never needs it.
  let folder: string | undefined;
  // A session with no judgement of this computer's (a coding session's tools, outside the bot driver) saves only into
  // its own scratch folder, which the engine names, never a folder the model named; the fence still applies.
  const scratchOnly = as.kind === "session" && here === undefined && ownScratch;
  if (as.kind === "session" && files.length > 0 && !scratchOnly) {
    if (here === undefined) throw new ContractError("refused", "this environment can't judge where this call's files would be saved, so none was saved");
    folder = typeof folderOf === "string" ? folderOf : folderOf();
    const realFolder = holder.realPathOf(folder.replace(/\/+$/, ""), as);
    const reals = [realFolder, ...files.map((c, k) => joinPath(realFolder, savedFileName(callId, k, c)))];
    await here.judge({ effect: "write", paths: reals, resultFolder: realFolder, top: true });
  }
  const call = as.kind === "session" && !scratchOnly ? { as, ...(here === undefined ? {} : { here }) } : { as, approved: true };
  for (const c of result.content ?? []) {
    // A file handed back by path: the checks passed in `handedFile`; here it is moved to the name an embedded file would
    // get, under the same judgement (the destination is made by the holder's own write, then the file replaces it).
    const link = handed.get(c);
    if (link !== undefined) {
      folder ??= typeof folderOf === "string" ? folderOf : folderOf();
      const saved = savedFileName(callId, i++, c);
      const path = `${folder.replace(/\/+$/, "")}/${saved}`;
      if (sink !== undefined) {
        try {
          await sink(saved, { base64: false, data: "", from: link.path });
        } catch (e) {
          if (!(e instanceof NoRoomToCopy)) throw e;
          out.push(notSaved(e.message));
          continue;
        }
      } else {
        await holder.write(path, { encoding: "utf8", text: "" }, call);
        const real = holder.realPathOf(path, as);
        try {
          await placeFile(link.path, real);
        } catch (e) {
          await unlink(real).catch(() => {});
          out.push(notSaved(moveFailure(e)));
          continue;
        }
      }
      out.push({ type: "text", text: `Saved a file to ${path}` });
      continue;
    }
    // A `file:` link nothing checked never goes on to the model.
    if (isFileLink(c)) {
      out.push(notSaved("this environment didn't take it from a plugin's own host half"));
      continue;
    }
    if (shownOnly.has(c)) {
      out.push(c);
      continue;
    }
    const file = c.type === "image" ? { data: (c as { data: string }).data, base64: true }
      : c.type === "resource" && (c as { resource: { blob?: string; text?: string } }).resource
        ? ((r) => (r.blob !== undefined ? { data: r.blob, base64: true } : r.text !== undefined ? { data: r.text, base64: false } : null))((c as { resource: { blob?: string; text?: string } }).resource)
        : null;
    if (!file) {
      out.push(c);
      continue;
    }
    folder ??= typeof folderOf === "string" ? folderOf : folderOf();
    const saved = savedFileName(callId, i++, c);
    const path = `${folder.replace(/\/+$/, "")}/${saved}`;
    // With a `sink` the engine itself writes the file (another computer's, into its own folder, `bots/peer-files.ts`); else
    // the holder does, judged by the fence.
    if (sink !== undefined) await sink(saved, file);
    else await holder.write(path, file.base64 ? { encoding: "base64", data: file.data } : { encoding: "utf8", text: file.data }, call);
    if (c.type === "image" && file.data.length <= inlineLeft) {
      inlineLeft -= file.data.length;
      out.push(c);
    }
    out.push({ type: "text", text: `Saved ${c.type === "image" ? "an image" : "a file"} to ${path}` });
  }
  return { ...result, content: out };
}

export interface McpRouterOptions {
  tree: CoreTree;
  /** This computer's holder, where a call made here saves its files. */
  holder: LocalHolder;
  directory: TreeDirectory;
  transport: LinkTransport;
  deviceOf: (computer: string) => string | undefined;
  /** Where a server's tool runs, live (lanes A, B and D), asked per tool: servers can share a name (every bundled
   *  plugin's tools read `mcp__moss__…`, each from its own server). */
  placement: (server: string, tool: string) => McpServerPlacement | undefined;
  /** The fields the session's prompt gave a server's tool (`placementFields` at its last refresh). */
  fields: (server: string, session: string, tool: string) => McpFields;
  /** This computer's MCP host. */
  call: McpCaller;
  /** A session's scratch folder, a tree folder on this computer (§6.4; lane D). */
  scratch: (session: string) => string;
  /** Where another computer's results are saved here when its call names no folder: one folder per paired device, made by
   *  the engine from the device alone and written only by it (`bots/peer-files.ts`); a peer frame's session id never picks
   *  a folder (`serveHere`). */
  peerFiles?: (device: string) => { folder: string; write(name: string, file: { base64: boolean; data: string; from?: string }): void | Promise<void> };
  /** Shows the user another computer's card where its level needs their answer (R1). */
  /** This computer's fencing token, on every call it asks of another (`fencing.ts`). */
  /** As the folder tree's tools'. */
  asked?: AskedOf;
  fence?: ActFence;
  ask?: AnswerAsker;
}

export interface McpCallContext {
  session: string;
  as: Caller;
  callId: string;
  level?: Level;
  /** The session's own level, told to the plugin's server in the call's `_meta` (`moss/level`); never what the call is judged at. */
  sessionLevel?: Level;
  /** Local to the runtime's own listing. Never travels to another environment. */
  descriptionShown?: string;
  answer?: SignedCardAnswer;
  epoch?: number;
  /** What started the session's turn, for a card shown here (`AskContext`). */
  origin?: TurnOrigin;
  signal?: AbortSignal;
  /** In-process only: this computer's judgement of where a session's call saves its files here (`here-judge.ts`). */
  here?: HereJudge;
  /** The result's pictures stay in it as pictures, beside the saved-file line (`saveFiles`' `inlineImages`), here and from another
   *  computer (`tool.run`'s `images: "inline"`): what a session's call asks, so the model sees a screenshot. */
  inlineImages?: boolean;
  /** Who asks can be shown a tool's page, now (`mcp-apps/window-words.ts`): the server is told, here and on another computer (`tool.run`'s `pages`). */
  pages?: boolean;
  /** An attached session selects this host. Legacy targets and explicit connector destinations must agree. */
  at?: string;
}

/** Where each MCP call runs, and where its files land. */
export class McpRouter {
  readonly #o: McpRouterOptions;

  constructor(o: McpRouterOptions) {
    this.#o = o;
  }

  /** Runs `server`'s `tool` where it belongs; answers with the computer that ran it. */
  async run(server: string, tool: string, rawInput: Record<string, unknown>, ctx: McpCallContext): Promise<{ result: McpResult; computer: string }> {
    const placement = this.#o.placement(server, tool);
    if (!placement) throw new ContractError("not_installed", `no MCP server ${server} with the tool ${tool}`);
    const fields = this.#o.fields(server, ctx.session, tool);
    const input = { ...rawInput };
    let target: string;
    let saveTo: string | undefined;
    const self = this.#o.directory.self();
    if (placement.kind === "local") {
      if (placement.computers.length === 0) throw new ContractError("not_installed", `${server} isn't installed on any environment`);
      if (placement.home === true) {
        // Used at home only: the session's own computer's copy, wherever it is attached and whatever an old call still names.
        if (fields.computer) delete input[fields.computer];
        target = placement.computers[0]!;
      } else if (ctx.at !== undefined) {
        if (fields.computer) {
          const old = input[fields.computer];
          if (typeof old === "string" && old !== "") {
            const named = this.#o.directory.get(old)?.name ?? old;
            if (named !== ctx.at) throw new ContractError("invalid", attachFirst(named));
          }
          delete input[fields.computer];
        }
        const c = this.#o.directory.get(ctx.at);
        const name = c?.name ?? ctx.at;
        if (!placement.computers.includes(name)) throw new ContractError("not_installed", `${server}'s ${tool} isn't on ${name}`, { computer: name });
        target = name;
      } else if (fields.computer) {
        const named = input[fields.computer];
        delete input[fields.computer];
        if (typeof named !== "string" || named === "") throw new ContractError("invalid", `say which environment runs this in ${fields.computer}: ${placement.computers.join(", ")}`);
        const c = this.#o.directory.get(named);
        const name = c?.name ?? named;
        if (!placement.computers.includes(name)) throw new ContractError("invalid", `${server} isn't on ${named}; it is on ${placement.computers.join(", ")}`);
        target = name;
      } else {
        target = placement.computers[0]!;
      }
    } else {
      if (fields.saveTo) {
        const folder = input[fields.saveTo];
        delete input[fields.saveTo];
        if (folder !== undefined) {
          if (!isTreePath(folder)) throw new ContractError("invalid", `${fields.saveTo} is a folder in the tree (home/<Environment>/…)`);
          saveTo = folder.replace(/\/+$/, "");
        }
      }
      target = saveTo ? this.#o.tree.resolve(saveTo, ctx.as).computer : self;
      // A connector without a destination returns files to MOSS's scratch folder.
      if (saveTo && ctx.at !== undefined && target !== ctx.at && !/^home\/memory(?:\/|$)/i.test(saveTo)) {
        throw new ContractError("invalid", attachFirst(target));
      }
    }
    const c = this.#o.directory.get(target);
    if (!c) throw new ContractError("not_found", `no environment ${target}`);
    if (!c.online) throw new ContractError("computer_offline", `${c.name} is offline`, { computer: c.name });
    if (c.name === self) {
      const sessionLevel = ctx.sessionLevel;
      const result = await this.#o.call({ server, tool, input, as: ctx.as, session: ctx.session, callId: ctx.callId, ...(ctx.signal ? { signal: ctx.signal } : {}), ...(sessionLevel === undefined ? {} : { sessionLevel }), ...(ctx.descriptionShown ? { descriptionShown: ctx.descriptionShown } : {}), ...(ctx.pages === true ? { pages: true } : {}) });
      return { result: await saveFiles(this.#o.holder, result, () => saveTo ?? this.#o.scratch(ctx.session), ctx.callId, ctx.as, ctx.here, saveTo === undefined, undefined, { inlineImages: ctx.inlineImages === true }), computer: c.name };
    }
    // Another computer: `tool.run`, at this computer's level for it; it saves the files on its own disk.
    const device = this.#o.deviceOf(c.name);
    if (!device) throw new ContractError("computer_offline", `${c.name} can't be reached`, { computer: c.name });
    const actor = actorField(ctx.as);
    const level = ctx.level ?? targetLevel(c, actor.actor);
    // The folder rides under the tool's own field name (`saveTo`, or `mossSaveTo` when the tool has a `saveTo` of
    // its own), so the holder never takes a tool's own argument for it.
    const carried = { ...input, ...(saveTo && fields.saveTo ? { [fields.saveTo]: saveTo } : {}) };
    let off = () => {};
    const open = this.#there.begin(`${device}\0${ctx.session}`);
    try {
      const link = await this.#o.transport.connect(device);
      if (ctx.signal?.aborted) throw new ContractError("cancelled", "the call was cancelled");
      // Ended here (the person's stop, the pause), it ends there too, as a command does.
      if (ctx.signal !== undefined) off = onAbort(ctx.signal, () => { void link.request("tool.cancel", { session: ctx.session, callId: ctx.callId, ...fenceParam(this.#o.fence) }).catch(() => {}); });
      const r = await withAnswer(ctx.answer ? undefined : this.#o.ask, askContextOf(ctx), (answer) => link.request<{ output: McpResult; isError: boolean }>("tool.run", {
        session: ctx.session, callId: ctx.callId, epoch: ctx.epoch ?? 0, tool: mcpToolName(server, tool), input: carried, level, ...actor, ...askedParam(this.#o.asked, ctx.as), ...fenceParam(this.#o.fence),
        // The pictures back as pictures (an older holder ignores it and answers saved-file lines, as before).
        ...(ctx.inlineImages === true ? { images: "inline" } : {}),
        // (An older one doesn't know the word: its server does the work itself, as before.)
        ...(ctx.pages === true ? { pages: true } : {}),
        ...((answer ?? ctx.answer) ? { answer: answer ?? ctx.answer } : {}),
      }, { priority: "control" }));
      return { result: boundedImages(withoutFileLinks(r.output)), computer: c.name };
    } catch (e) {
      throw offlineAs(c.name, e);
    } finally {
      off();
      open.over();
    }
  }

  /** The calls of this environment's sessions that run on another one now. */
  readonly #there = new OpenCalls();
  /** A card raised here for what a session's call does on `device` (`approvals/app-access-link.ts`), until what this gives is called: the call
   *  waits for the person, not for time. */
  cardFor(device: string, session: string): () => void { return this.#there.hold(`${device}\0${session}`); }

  /** The holder's side of another computer's MCP call (`tool.run` with an `mcp__` tool, already judged): runs it on
   *  this computer's host and saves its files here, in `saveTo` or the session's scratch folder. */
  async serveHere(p: { tool: string; input: unknown; as: Caller; session: string; callId: string; signal: AbortSignal; images?: "inline"; pages?: true }): Promise<{ output: McpResult; isError: boolean }> {
    const name = parseMcpToolName(p.tool);
    if (!name) throw new ContractError("not_installed", `${p.tool} isn't an MCP tool`);
    const placement = this.#o.placement(name.server, name.tool);
    const self = this.#o.directory.self();
    if (!placement || (placement.kind === "local" && !placement.computers.includes(self))) throw new ContractError("not_installed", `${name.server} isn't on ${self}`);
    if (placement.home === true) throw new ContractError("not_installed", usedAtHomeOnly(name.server, self));
    const input = { ...((p.input ?? {}) as Record<string, unknown>) };
    // The folder, under the tool's own field name (its fields here, as the caller's router read them there).
    const field = placement.kind === "remote" ? this.#o.fields(name.server, p.session, name.tool).saveTo : undefined;
    const saveTo = field !== undefined && typeof input[field] === "string" ? input[field] : undefined;
    if (field !== undefined) delete input[field];
    if (saveTo && this.#o.tree.resolve(saveTo).computer !== self) throw new ContractError("invalid", `${saveTo} isn't on ${self}`);
    const result = await this.#o.call({ server: name.server, tool: name.tool, input, as: p.as, session: p.session, signal: p.signal, ...(p.pages === true ? { pages: true } : {}) });
    // With no `saveTo`: the peer's own folder here, from its device (the session id in its frame is the PEER's claim and never
    // names a local session's folder), written by the engine and by no one else.
    let own: ReturnType<NonNullable<McpRouterOptions["peerFiles"]>> | undefined;
    const peerOwn = () => {
      if (p.as.kind !== "peer" || this.#o.peerFiles === undefined) throw new ContractError("refused", "this environment has no folder for another environment's files, so none was saved");
      return (own ??= this.#o.peerFiles(p.as.device));
    };
    const saved = await saveFiles(this.#o.holder, result, () => saveTo ?? peerOwn().folder, p.callId, p.as, undefined, false, saveTo === undefined ? (name, file) => peerOwn().write(name, file) : undefined, { inlineImages: p.images === "inline" });
    return { output: saved, isError: saved.isError === true };
  }
}

/** Installs a mirrored server here (lanes B and D: a `stdio` command's config, or ticking this computer for a
 *  plugin's server). */
export type McpInstaller = (server: string, config: unknown) => Promise<void>;

const MirrorParams = z.object({ server: z.string().min(1).max(256), config: z.unknown(), session: SessionId.optional(), level: Level, answer: SignedCardAnswer.optional(), fence: FencingToken.optional() });

/** Mirror: another computer asks this one to install a server. It always takes the user's answer for this computer's
 *  own card, bound to the server and its config, whatever the levels: a server runs commands. */
export function serveMirror(o: { transport: LinkTransport; self: () => string; mayCall: (device: string) => boolean; install?: McpInstaller; answers?: Answers; clock: { now(): number }; fence?: ActFence }): Unsubscribe {
  return o.transport.handle("mcp.mirror", async (raw, from) => {
    if (!o.mayCall(from)) throw new ContractError("refused", "this environment isn't paired with yours");
    const p = MirrorParams.safeParse(raw);
    if (!p.success) throw new ContractError("invalid", `mcp.mirror: ${p.error.issues[0]?.message ?? "bad params"}`);
    checkActFence(o.fence, p.data.fence, "mcp.mirror", from);
    if (!o.install) throw new ContractError("not_installed", `${o.self()} can't install MCP servers yet`);
    const as: Caller = { kind: "peer", device: from, ...(p.data.session ? { sessionId: p.data.session } : {}) };
    await judgePeer({
      computer: o.self(), ownLevel: "ask", callLevel: p.data.level, effect: "execute",
      method: "mcp.mirror", params: { server: p.data.server, config: p.data.config ?? null }, as, now: o.clock.now(),
      ...(p.data.answer ? { answer: p.data.answer } : {}), ...(o.answers ? { answers: o.answers } : {}),
    });
    await o.install(p.data.server, p.data.config ?? null);
    return { ok: true };
  });
}

/** Presses Mirror: installs `server` (with `config`) on each of `computers`, asking the user for each computer's
 *  card. Answers which took it and why the others didn't. */
export async function mirror(o: {
  transport: LinkTransport;
  directory: TreeDirectory;
  deviceOf: (computer: string) => string | undefined;
  server: string;
  config: unknown;
  computers: readonly string[];
  session?: string;
  ask?: AnswerAsker;
  /** Whose Mirror it is, for the cards; the user's own (the app's Mirror) when left out. */
  askAs?: AskContext;
  /** This computer's fencing token, on each computer's `mcp.mirror`. */
  fence?: ActFence;
}): Promise<{ installed: string[]; failed: { computer: string; code: string; message: string }[] }> {
  const installed: string[] = [];
  const failed: { computer: string; code: string; message: string }[] = [];
  for (const name of o.computers) {
    const c = o.directory.get(name);
    try {
      if (!c) throw new ContractError("not_found", `no environment ${name}`);
      if (!c.online) throw new ContractError("computer_offline", `${c.name} is offline`, { computer: c.name });
      const device = o.deviceOf(c.name);
      if (!device) throw new ContractError("computer_offline", `${c.name} can't be reached`, { computer: c.name });
      const link = await o.transport.connect(device).catch((e) => { throw offlineAs(c.name, e); });
      await withAnswer(o.ask, o.askAs ?? { as: { kind: "user", client: "app" }, origin: "user" }, (answer) => link.request("mcp.mirror", {
        server: o.server, config: o.config, level: c.level, ...fenceParam(o.fence),
        ...(o.session ? { session: o.session } : {}), ...(answer ? { answer } : {}),
      })).catch((e) => { throw offlineAs(c.name, e); });
      installed.push(c.name);
    } catch (e) {
      failed.push({ computer: c?.name ?? name, code: isContractError(e) ? e.code : "failed", message: (e as Error).message });
    }
  }
  return { installed, failed };
}
