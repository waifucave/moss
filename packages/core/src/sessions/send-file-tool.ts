// `send_file`: the tool a bot or a coding agent calls to show the person a file or a picture. The files become
// `ReplyFile` entries on the conversation at the call (`reply_files`, recorded by the host through `record`),
// so they show on the computer and on a paired phone as soon as the call returns, mid-turn too. Each file is
// checked exactly as the scan in `reply-files.ts` checks a reply's pictures (that session's read rules and
// guarded files, then stat, then size; a preview for a picture drawn inline): a refused or missing file yields
// no entry and is answered to the model in one plain line while the others still go. Showing asks nothing: it
// is an ordinary tool for cards and levels.
import { REPLY_FILE_SEND_TOOL_MAX, type ReplyFile } from "@waifucave/moss-protocol";
import type { CoreToolDef } from "../runtime-sdk/turn-loop/servers";
import { sendFileEntries, type ReplyCheck, type ReplyFilesDeps } from "./reply-files";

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

/** Checks the named files and shows those that pass, at this place of the conversation: which were shown, and each other one with why. The one way for
 *  this tool and for the files a bot names in its message (`bots/file-forms.ts`). `unrecorded`: nothing could be recorded (the files' names). */
export async function showFiles(d: SendFileToolDeps, givens: readonly string[], caption?: string, display?: "show" | "attach"): Promise<{ shown: string[]; notShown: string[]; unrecorded?: string[]; /** The library's ids, by the path given. */ ids?: Map<string, string>; /** A line for each the library couldn't take. */ notKept?: string[] }> {
  const resolved: { given: string; check: Omit<ReplyCheck, "written"> }[] = [];
  const refusedEarly = new Map<string, string>();
  for (const given of givens) {
    const at = await d.resolve(given).catch(() => ({ refused: "That isn't a place MOSS can name." } as const));
    if ("refused" in at) refusedEarly.set(given, at.refused);
    else resolved.push({ given, check: at });
  }
  const none: Awaited<ReturnType<typeof sendFileEntries>> = { entries: [], outcomes: [] };
  const { entries, outcomes } = resolved.length === 0 ? none : await sendFileEntries(resolved, display, d.checks);
  if (entries.length > 0 && !(await d.record(entries, caption))) return { shown: [], notShown: [], unrecorded: entries.map((e) => e.name) };
  const shown: string[] = [];
  const notShown: string[] = [];
  const ids = new Map<string, string>(), notKept: string[] = [];
  for (const o of outcomes) {
    if (o.entry?.file !== undefined) ids.set(o.given, o.entry.file);
    if (o.notKept !== undefined) notKept.push(notKeptLine(o.given, o.notKept));
    if (o.entry !== undefined) shown.push(o.given);
    else notShown.push(`${o.given}: ${o.refused ?? "not shown"}`);
  }
  for (const [given, why] of refusedEarly) notShown.push(`${given}: ${why}`);
  return { shown, notShown, ...(ids.size === 0 ? {} : { ids }), ...(notKept.length === 0 ? {} : { notKept }) };
}

export function sendFileTool(d: SendFileToolDeps): CoreToolDef {
  return {
    name: "send_file",
    description: `Shows the person a file or a picture: it appears in their conversation at once, mid-turn too. ${SHOW_HINT} Paths are absolute, ~, or relative to your folder; on the attached environment they are that environment's, as your file tools read them. A file this session may not read, or that is not there, is not shown and the answer says so.`,
    inputSchema: {
      type: "object",
      properties: {
        files: { type: "array", items: { type: "string" }, minItems: 1, maxItems: REPLY_FILE_SEND_TOOL_MAX, description: "The paths to show, at least one, at most 10." },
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
      const { shown, notShown, unrecorded, ids, notKept } = await showFiles(d, givens, caption, display);
      if (unrecorded !== undefined) return { text: `The files could not be shown right now (${unrecorded.join(", ")}). Try again in a moment.`, isError: true };
      const lines: string[] = [];
      if (shown.length > 0) lines.push(`Shown to the person: ${shown.map((g) => (ids?.has(g) === true ? `${g} (${ids.get(g)!})` : g)).join(", ")}.`);
      if (notKept !== undefined) lines.push(...notKept);
      if (notShown.length > 0) lines.push(`Not shown: ${notShown.join("; ")}.`);
      if (shown.length === 0) lines.push("Nothing was shown.");
      return { text: lines.join("\n"), isError: shown.length === 0 };
    },
  };
}
