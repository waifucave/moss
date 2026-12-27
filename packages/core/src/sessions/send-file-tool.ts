// `send_file`: the tool a bot or a coding agent calls to show the person a file or a picture. The files become
// `ReplyFile` entries on the conversation at the call (`reply_files`, recorded by the host through `record`),
// so they show on the computer and on a paired phone as soon as the call returns, mid-turn too. Each file is
// checked exactly as the scan in `reply-files.ts` checks a reply's pictures (that session's read rules and
// guarded files, then stat, then size; a preview for a picture drawn inline): a refused or missing file yields
// no entry and is answered to the model in one plain line while the others still go. Showing asks nothing: it
// is an ordinary tool for cards and levels.
import { REPLY_FILE_CAPTION_MAX, REPLY_FILE_SEND_TOOL_MAX, REPLY_FILE_TITLE_MAX, REPLY_PREVIEWS_MAX, type ReplyFile } from "@waifucave/moss-protocol";
import type { CoreToolDef } from "../runtime-sdk/turn-loop/servers";
import { isFileId } from "./file-by-id";
import { sendFileEntries, type Keeping, type ReplyCheck, type ReplyFilesDeps, type SentFileOutcome } from "./reply-files";

/** Why the library didn't take a file that was shown, for the agent. */
export const notKeptLine = (given: string, why: "large" | "full"): string =>
  `${given} is shown from where it lies, ${why === "large" ? "too large for the library (1 GB at most)" : "as the disk has no room for the library's copy"}: use transfer_files to bring it to another environment.`;

export interface SendFileToolDeps {
  /** One given path as the session's file tools would read it: where it is (a real path here, or a folder-tree
   *  place on whichever computer holds it), or why it names no place. */
  resolve(given: string): Promise<Omit<ReplyCheck, "written"> | { refused: string }>;
  /** The checks, made for this session (`reply-files.ts`). */
  checks: ReplyFilesDeps;
  /** Records the entries that went, at the call's place; false when they could not be recorded. */
  record(entries: readonly ReplyFile[], caption?: string): boolean | Promise<boolean>;
}

const SHOW_HINT = "Use send_file for anything the person would want to see or keep — a picture you made, a report, a built file — as soon as it is ready. Not for scratch or working files: do not send those. Send a file again only when it changed.";

/** One file to show: a path, or the library's id of a file of this conversation, and what is said with it. */
export interface Given { given: string; title?: string; caption?: string }
export interface Shown {
  shown: string[]; notShown: string[];
  /** Nothing could be recorded (the files' names). */
  unrecorded?: string[];
  /** The library's ids, by what was given. */
  ids?: Map<string, string>;
  /** The files' names, by what was given. */
  names?: Map<string, string>;
  /** A line for each the library couldn't take. */
  notKept?: string[];
}

/** Checks the named files, puts them into the library and answers for each, in order. The one way for whatever shows a file and for what only uploads one. */
export async function checkFiles(d: Pick<SendFileToolDeps, "resolve" | "checks">, givens: readonly string[], o: { display?: "show" | "attach"; keeping?: Keeping } = {}): Promise<SentFileOutcome[]> {
  const at = await Promise.all(givens.map(async (given): Promise<{ check: Omit<ReplyCheck, "written">; given: string } | SentFileOutcome> => {
    let path = given, keeping = o.keeping;
    if (isFileId(given)) {
      if (d.checks.byId === undefined) return { given, refused: "this conversation keeps nothing in the library: give the file's path" };
      const f = await d.checks.byId(given).catch(() => ({ refused: "it couldn't be looked up now" }));
      if ("refused" in f) return { given, refused: f.refused };
      if ("entry" in f) {
        const { preview, ...card } = f.entry;
        return { given, entry: { n: 1, ...(o.display === "attach" ? { ...card, kind: "file" as const } : f.entry) } };
      }
      path = f.path;
      if (f.as !== undefined) keeping = { as: f.as };
    }
    const r = await d.resolve(path).catch(() => ({ refused: "That isn't a place MOSS can name." } as const));
    return "refused" in r ? { given, refused: r.refused } : { given: path, check: { ...r, ...(keeping === undefined ? {} : { keeping }) } };
  }));
  const paths = at.filter((r) => "check" in r), { outcomes } = paths.length === 0 ? { outcomes: [] } : await sendFileEntries(paths, o.display, d.checks);
  return at.map((r, i) => ("check" in r ? { ...outcomes[paths.indexOf(r)]!, given: givens[i]! } : r));
}

/** Shows those that pass, at this place of the conversation: which were shown, and each other one with why. For `send_file`, a bot's message, and the files
 *  a bot names in its text (`bots/file-forms.ts`). */
export async function showFiles(d: SendFileToolDeps, files: readonly (string | Given)[], caption?: string, display?: "show" | "attach", keeping?: Keeping): Promise<Shown> {
  const all = files.map((f) => (typeof f === "string" ? { given: f } : f));
  const outcomes = await checkFiles(d, all.map((f) => f.given), { ...(display === undefined ? {} : { display }), ...(keeping === undefined ? {} : { keeping }) });
  const entries: ReplyFile[] = [], out: Shown = { shown: [], notShown: [] }, ids = new Map<string, string>(), names = new Map<string, string>(), notKept: string[] = [];
  let previews = 0;
  outcomes.forEach((o, i) => {
    if (o.entry === undefined) { out.notShown.push(`${o.given}: ${o.refused ?? "not shown"}`); return; }
    const { preview, ...rest } = o.entry, title = said(all[i]!.title, REPLY_FILE_TITLE_MAX), text = said(all[i]!.caption, REPLY_FILE_CAPTION_MAX);
    entries.push({ ...rest, n: entries.length + 1, ...(preview === undefined || ++previews > REPLY_PREVIEWS_MAX ? {} : { preview }), ...(title === undefined ? {} : { title }), ...(text === undefined ? {} : { caption: text }) });
    out.shown.push(o.given);
    names.set(o.given, o.entry.name);
    if (o.entry.file !== undefined) ids.set(o.given, o.entry.file);
    if (o.notKept !== undefined) notKept.push(notKeptLine(o.given, o.notKept));
  });
  if (entries.length > 0 && !(await d.record(entries, caption))) return { shown: [], notShown: [], unrecorded: entries.map((e) => e.name) };
  return { ...out, ...(ids.size === 0 ? {} : { ids }), ...(names.size === 0 ? {} : { names }), ...(notKept.length === 0 ? {} : { notKept }) };
}
/** Words on one line, as long as an entry may have them; none for a blank one. */
const said = (v: string | undefined, most: number): string | undefined => { const t = v?.replace(/\s+/g, " ").trim().slice(0, most).toWellFormed().trim(); return t === undefined || t === "" ? undefined : t; };

export function sendFileTool(d: SendFileToolDeps): CoreToolDef {
  return {
    name: "send_file",
    description: `Shows the person a file or a picture: it appears in their conversation at once, mid-turn too. ${SHOW_HINT} Paths are absolute, ~, or relative to your folder; on the attached environment they are that environment's, as your file tools read them. A file of this conversation can also be given by its file_… id. A file this session may not read, or that is not there, is not shown and the answer says so.`,
    inputSchema: {
      type: "object",
      properties: {
        files: { type: "array", items: { type: "string" }, minItems: 1, maxItems: REPLY_FILE_SEND_TOOL_MAX, description: "The paths, or file_… ids, to show: at least one, at most 10." },
        caption: { type: "string", maxLength: 500, description: "One short line over the files." },
        display: { type: "string", enum: ["show", "attach"], description: "\"show\" draws a picture (or page) inline now; \"attach\" shows a file card only. Left out: pictures inline, the rest as cards." },
      },
      required: ["files"],
      additionalProperties: false,
    },
    async run(input) {
      const i = (input ?? {}) as { files?: unknown; caption?: unknown; display?: unknown };
      const givens = Array.isArray(i.files) ? i.files.filter((f): f is string => typeof f === "string" && f !== "") : [];
      if (givens.length === 0 || givens.length !== (Array.isArray(i.files) ? i.files.length : 0)) {
        return { text: `send_file takes files: a list of at least one path (at most ${REPLY_FILE_SEND_TOOL_MAX}).`, isError: true };
      }
      if (givens.length > REPLY_FILE_SEND_TOOL_MAX) {
        return { text: `send_file takes at most ${REPLY_FILE_SEND_TOOL_MAX} files in one call; send them in two calls.`, isError: true };
      }
      const display = i.display === "show" || i.display === "attach" ? i.display : undefined;
      if (i.display !== undefined && display === undefined) {
        return { text: "send_file's display is \"show\" or \"attach\".", isError: true };
      }
      const caption = typeof i.caption === "string" && i.caption.trim() !== "" ? i.caption.trim().slice(0, 500) : undefined;
      const { shown, notShown, unrecorded, ids, names, notKept } = await showFiles(d, givens, caption, display);
      if (unrecorded !== undefined) return { text: `The files could not be shown right now (${unrecorded.join(", ")}). Try again in a moment.`, isError: true };
      const lines: string[] = [];
      if (shown.length > 0) lines.push(`Shown to the person: ${shown.map((g) => (isFileId(g) ? `${names?.get(g) ?? g} (${g})` : ids?.has(g) === true ? `${g} (${ids.get(g)!})` : g)).join(", ")}.`);
      if (notKept !== undefined) lines.push(...notKept);
      if (notShown.length > 0) lines.push(`Not shown: ${notShown.join("; ")}.`);
      if (shown.length === 0) lines.push("Nothing was shown.");
      return { text: lines.join("\n"), isError: shown.length === 0 };
    },
  };
}
