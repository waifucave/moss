// The session panels' reads (spec §5.5 "Which panels a tab gets"): what a coding session's or an agent's column and its
// diff panel, and a bot's slim column, draw. Each serves what the core already knows, read only, nothing new kept:
// - `session.diff`: the changes in the session's folder (`diff.ts`), when the folder is on this computer.
// - `session.outputs`: the files the session delivered to its outputs folder (`<home>/outputs/<session>`), names only.
// - `session.context`: its last turn's measured prompt (`turn_completed.contextTokens`) against its model's window; for an
//   agent, the context its agent reported (an agent that reports none: `{ reported: false }`, said as such, never nothing).
// - `session.connectors`: how many plugin MCP servers it gets, and how many of their plugins wait for a sign-in.
// The roles and the capability are the other session reads' (`conversation.read`); the server applies them first. A
// plugin's own connection (a `layer`) also needs `files` for `session.diff`, since the diff carries the folder's file
// contents: the bundled diff panel's OK lists both, a third-party layer with `conversation.read` alone is refused.
import { readdirSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { MOSS_ERR, SESSIONS_METHODS, type SessionDiff, type SessionView } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { sessionFolder, type PanelAccess } from "./session-folder";
import { handler, requireUser, MethodError, type MethodHandler } from "../rpc/handler";
import { folderDiff } from "./diff";
import { outdirPath } from "./outdir";
import type { SessionRecord } from "../contracts/session-host";
import { projectRecords } from "./wire";

/** Keep the phone's JSON reply inside the 1 MiB frame, including escaped characters and line numbers. */
export function phoneDiff(diff: SessionDiff): SessionDiff {
  let left = 900 * 1024;
  const files: SessionDiff["files"] = [];
  let cut = false;
  for (const original of diff.files) {
    let file = original;
    let cost = Buffer.byteLength(JSON.stringify(file)) + 1;
    if (cost > left && file.hunks) {
      const { hunks: _lines, ...details } = file;
      file = { ...details, tooLarge: true };
      cost = Buffer.byteLength(JSON.stringify(file)) + 1;
      cut = true;
    }
    if (cost > left) { cut = true; break; }
    left -= cost;
    files.push(file);
  }
  return cut ? { ...diff, files, notice: "Some changes are too large to show on this phone." } : diff;
}

/** How far back `session.context` looks for the last measured turn, in records. */
export const CONTEXT_SCAN_RECORDS = 2_000;
const CONTEXT_SCAN_STEP = 200;

export interface SessionPanelDeps {
  access?: PanelAccess;
  /** The session's view (its kind, folder, computer, model), undefined for one this computer doesn't know. */
  view(id: string): SessionView | undefined;
  /** Whether `id` is a bot's conversation listed from its record while the runner's copy is still on the way: the reads
   *  below answer their empty value for it, not "no session". */
  awaiting?(id: string): boolean;
  /** Its records (`DurableSessionHost.history`/`length`), for the last measured turn. */
  history(id: string, opts: { afterSeq: number; limit: number }): readonly SessionRecord[];
  length(id: string): number;
  /** A tree path as a folder on this computer, or why it isn't one (another computer's, not in the tree). */
  localFolder(root: string): { path: string } | { reason: string };
  /** The MOSS home, where the outputs folders are. */
  home: string;
  /** A model tag's context window, when the catalog knows it. */
  contextWindowOf?(model: string): number | undefined;
  /** The plugin MCP servers a session gets, with whether each one's plugin waits for a sign-in. */
  connectorsOf?(view: SessionView): Promise<{ total: number; needSignIn: number }>;
  /** What a plugin's OK grants now (the registry's `grantsInForce`), for `session.diff`'s second capability. Absent: a
   *  plugin caller holds nothing, so `session.diff` refuses every plugin. */
  grantsOf?(pluginId: string): readonly string[];
}

/** The second capability `session.diff` needs from a plugin caller: it reads the folder's file contents. */
export const DIFF_PLUGIN_CAPABILITY = "files";

const IMAGE = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".heic", ".avif", ".bmp"]);
const PAGE = new Set([".html", ".htm", ".md", ".markdown", ".pdf"]);
const kindOf = (name: string): "page" | "file" | "image" => {
  const ext = extname(name).toLowerCase();
  return IMAGE.has(ext) ? "image" : PAGE.has(ext) ? "page" : "file";
};

export function sessionPanelMethods(deps: SessionPanelDeps): Record<string, MethodHandler> {
  const M = SESSIONS_METHODS;
  const viewOf = (id: string): SessionView => {
    const v = deps.view(id);
    if (v === undefined) throw new ContractError("not_found", `no session ${id}`);
    return v;
  };
  /** Such a conversation: no view here yet, but it is coming. */
  const waiting = (id: string): boolean => deps.view(id) === undefined && deps.awaiting?.(id) === true;
  return {
    [M.sessionFiles.name]: handler(M.sessionFiles, async ({ id, path, offset }, ctx) => {
      const caller = requireUser(ctx, "browse a session folder");
      if (!deps.access) throw new ContractError("refused", "This environment has no folder tree");
      return sessionFolder(deps.access, viewOf(id), caller).read(path, offset);
    }),

    [M.sessionDiff.name]: handler(M.sessionDiff, async ({ id }, ctx): Promise<SessionDiff> => {
      if (ctx.caller.kind === "plugin" && !(deps.grantsOf?.(ctx.caller.pluginId) ?? []).includes(DIFF_PLUGIN_CAPABILITY)) {
        throw new MethodError(MOSS_ERR.CAPABILITY_REFUSED, `${M.sessionDiff.name} needs the capability ${DIFF_PLUGIN_CAPABILITY} as well, which ${ctx.caller.pluginId}'s OK doesn't list`);
      }
      const none = (notice: string): SessionDiff => ({ base: "", target: "working tree", targets: [], files: [], notice });
      if (waiting(id)) return none("This conversation's copy is on its way, so it has no changes to show yet.");
      const v = viewOf(id);
      if (v.root === undefined) return none("This session has no folder, so it has no changes to show.");
      const at = deps.localFolder(v.root);
      if ("reason" in at) return none(at.reason);
      const phone = ctx.caller.kind === "user" && (ctx.caller.client === "ios" || ctx.caller.client === "android");
      if (!phone) return folderDiff(at.path);
      if (!deps.access) throw new ContractError("refused", "This environment has no folder tree");
      const folder = sessionFolder(deps.access, v, ctx.caller);
      if (!await folder.allowed("")) throw new ContractError("refused", "This session cannot read that folder");
      return phoneDiff(await folderDiff(at.path, folder.allowed));
    }),

    [M.sessionOutputs.name]: handler(M.sessionOutputs, async ({ id, limit }) => {
      if (waiting(id)) return { items: [], more: 0 };
      viewOf(id);
      let dir: string;
      try { dir = outdirPath(deps.home, id); } catch { return { items: [], more: 0 }; }
      let names: string[];
      try { names = readdirSync(dir); } catch { return { items: [], more: 0 }; }
      const files = names
        .filter((n) => !n.startsWith(".") && n.length <= 255)
        .map((n) => { try { const st = statSync(join(dir, n)); return st.isFile() ? { n, at: st.mtimeMs } : undefined; } catch { return undefined; } })
        .filter((f): f is { n: string; at: number } => f !== undefined)
        .sort((a, b) => b.at - a.at || a.n.localeCompare(b.n));
      const max = limit ?? 20;
      return { items: files.slice(0, max).map((f) => ({ id: f.n, name: f.n, kind: kindOf(f.n) })), more: Math.max(0, files.length - max) };
    }),

    [M.sessionContext.name]: handler(M.sessionContext, async ({ id }) => {
      if (waiting(id)) return null;
      const v = viewOf(id);
      // An agent's context is what its agent reports: one that reports none is said to, whatever its model's window.
      const agent = v.kind === "coding" || v.kind === "agent";
      const unknown = agent ? { reported: false as const } : null;
      const window = v.model === undefined ? undefined : deps.contextWindowOf?.(v.model);
      if (window === undefined || window <= 0) return unknown;
      // Back from the end, a page at a time, for the last turn whose prompt was measured.
      const length = deps.length(id);
      for (let end = length; end > 0 && length - end < CONTEXT_SCAN_RECORDS; end -= CONTEXT_SCAN_STEP) {
        const start = Math.max(0, end - CONTEXT_SCAN_STEP);
        const events = projectRecords(deps.history(id, { afterSeq: start - 1, limit: end - start }), { kind: v.kind, sealed: true });
        for (let i = events.length - 1; i >= 0; i--) {
          const e = events[i]!;
          if (e.type !== "turn_completed") continue;
          const tokens = e.contextTokens;
          if (typeof tokens === "number" && Number.isInteger(tokens) && tokens > 0) return { used: Math.min(1, tokens / window), tokens, window };
        }
      }
      return unknown;
    }),

    [M.sessionConnectors.name]: handler(M.sessionConnectors, async ({ id }) => {
      if (waiting(id)) return { total: 0, needSignIn: 0 };
      const v = viewOf(id);
      return deps.connectorsOf === undefined ? { total: 0, needSignIn: 0 } : deps.connectorsOf(v);
    }),
  };
}
