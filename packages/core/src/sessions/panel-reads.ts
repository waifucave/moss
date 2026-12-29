// The session panels' reads (spec §5.5 "Which panels a tab gets"): what a coding session's or an agent's column and its
// diff panel, and a bot's slim column, draw. Each serves what the core already knows, read only, nothing new kept:
// - `session.diff` and the other calls about its folder and its tasks: `work/rpc.ts`, from the computer that runs it.
// - `session.outputs`: the files the session delivered to its outputs folder (`<home>/outputs/<session>`), names only.
// - `session.context`: its last turn's measured prompt (the turn's `contextTokens`) against its model's window; for an
//   agent, the context its agent reported (an agent that reports none: `{ reported: false }`, said as such, never nothing),
//   and what fills it where the agent says that (`context-kept.ts`).
// - `session.connectors`: how many plugin MCP servers it gets, and how many of their plugins wait for a sign-in.
// The roles and the capability are the other session reads' (`conversation.read`); the server applies them first. A
// plugin's own connection (a `layer`) also needs `files` for `session.diff`, since the diff carries the folder's file
// contents: the bundled diff panel's OK lists both, a third-party layer with `conversation.read` alone is refused.
import { readdirSync, statSync } from "node:fs";
import { lstat, readdir, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import { PICTURE_PREVIEW_MAX_BYTES, SESSIONS_METHODS, type SessionCompactPlace, type SessionView } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { sessionFolder, type PanelAccess } from "./session-folder";
import { folderSearch } from "./find-files";
import { isPhoneCaller } from "../rpc/phone-door";
import { handler, requireUser, type MethodHandler } from "../rpc/handler";
import { outdirPath } from "./outdir";
import { openWith, programsHere, type OpenWithDeps } from "./open-with";
import { osOpen } from "./reply-file-door";
import { keptContext, windowOf } from "./context-kept";
import type { SessionRecord } from "../contracts/session-host";
import type { NextMessages } from "./next-messages";
import type { WorkLabels, WorkRef } from "./work-labels";
import { sessionWork, type SessionWorkService } from "./work/rpc";

export { DIFF_PLUGIN_CAPABILITY, phoneDiff } from "./work/rpc";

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
  /** This computer's own device id: an app of another one opens nothing here. */
  localDevice?: string;
  /** The MOSS home, where the outputs folders are. */
  home: string;
  /** A model tag's context window, when the catalog knows it. */
  contextWindowOf?(model: string): number | undefined;
  /** Where a coding session's conversation is made short, where its agent takes a place for it (`AgentManager.compactPlace`). */
  compactPlaceOf?(id: string): SessionCompactPlace | undefined;
  /** The window of an agent's session (`AgentManager.windowOf`). */
  agentWindowOf?(id: string): number | undefined;
  /** Whether it is being made short now, or will be as its turn ends. */
  compactingOf?(id: string): "now" | "waits" | undefined;
  /** The plugin MCP servers a session gets, with whether each one's plugin waits for a sign-in. */
  connectorsOf?(view: SessionView): Promise<{ total: number; needSignIn: number; items?: { plugin: string; name: string; needSignIn: boolean; canSignIn?: true; off?: true; icon?: true; servers?: string[] }[] }>;
  /** Starts the browser sign-in of a session's connector; rejects with a sentence. */
  signInConnector?(session: string, plugin: string): Promise<void>;
  /** A coding session another environment keeps: its outputs as that one has them, and one of them opened here as if it were
   *  (sessions/library/, sessions/named-files.ts). */
  keptAway?: {
    is(v: SessionView): boolean;
    outputs(v: SessionView): Promise<{ made: readonly { name: string }[]; away?: string }>;
    open(id: string, output: string, action: "open" | "reveal"): Promise<{ exists?: boolean; why?: string }>;
  };
  /** What the person might write next (`next-messages.ts`); absent, none. */
  nextMessages?: Pick<NextMessages, "of">;
  /** Short labels for its work (`work-labels.ts`); absent, none. */
  labels?: Pick<WorkLabels, "of">;
  /** Opens a file of this computer in its usual app, or shows it in its folder (`osOpen` unless given). */
  open?(path: string, reveal: boolean): Promise<void>;
  /** Where the programs a folder opens in are looked for, and how one is started; a test's own. */
  programs?: OpenWithDeps;
  /** What a plugin's OK grants now (the registry's `grantsInForce`), for `session.diff`'s second capability. Absent: a
   *  plugin caller holds nothing, so `session.diff` refuses every plugin. */
  grantsOf?(pluginId: string): readonly string[];
}

const IMAGE = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".heic", ".avif", ".bmp"]);
const PAGE = new Set([".html", ".htm", ".md", ".markdown", ".pdf"]);
const kindOf = (name: string): "page" | "file" | "image" => {
  const ext = extname(name).toLowerCase();
  return IMAGE.has(ext) ? "image" : PAGE.has(ext) ? "page" : "file";
};

export function sessionPanelMethods(deps: SessionPanelDeps, work: Pick<SessionWorkService, "handlers"> = sessionWork(deps)): Record<string, MethodHandler> {
  const M = SESSIONS_METHODS;
  const search = folderSearch();
  const viewOf = (id: string): SessionView => {
    const v = deps.view(id);
    if (v === undefined) throw new ContractError("not_found", `no session ${id}`);
    return v;
  };
  /** Such a conversation: no view here yet, but it is coming. */
  const waiting = (id: string): boolean => deps.view(id) === undefined && deps.awaiting?.(id) === true;
  return {
    [M.sessionToolPreview.name]: handler(M.sessionToolPreview, ({ id, call, after }, ctx) => {
      requireUser(ctx, "view a tool picture");
      const view = viewOf(id);
      if (view.kind !== "coding" && view.kind !== "agent") return { items: [] };
      const items: { n: number; name: string; preview: string }[] = [];
      // Only a recorded thumbnail may be sent. Never read a file or return a tool's arguments.
      for (const record of deps.history(id, { afterSeq: after, limit: 200 })) {
        if (record.type !== "driver" || record.event.type !== "picture_preview" || record.event["callId"] !== call) continue;
        const got = M.sessionToolPreview.result.shape.items.element.safeParse(record.event);
        if (!got.success) continue;
        const bytes = Buffer.from(got.data.preview, "base64");
        if (bytes.length > PICTURE_PREVIEW_MAX_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.toString("base64") !== got.data.preview) continue;
        items.push(got.data);
        if (items.length === 8) break;
      }
      return { items };
    }),
    [M.sessionFindFiles.name]: handler(M.sessionFindFiles, (p, ctx) => {
      const caller = requireUser(ctx, "search a session folder");
      if (!deps.access) throw new ContractError("refused", "This environment has no folder tree");
      return search(deps.access, viewOf(p.id), caller, ctx.stream?.follows ?? ctx, p);
    }),
    [M.sessionFiles.name]: handler(M.sessionFiles, async ({ id, path, offset }, ctx) => {
      const caller = requireUser(ctx, "browse a session folder");
      if (!deps.access) throw new ContractError("refused", "This environment has no folder tree");
      return sessionFolder(deps.access, viewOf(id), caller).read(path, offset);
    }),

    [M.sessionSaveFile.name]: handler(M.sessionSaveFile, async ({ id, path, data, was }, ctx) => {
      const caller = requireUser(ctx, "change a file");
      if (!deps.access) throw new ContractError("refused", "This environment has no folder tree");
      return sessionFolder(deps.access, viewOf(id), caller).save(path, data, was);
    }),

    // Its changes, branches, pull requests and tasks (`work/rpc.ts`), `session.diff` among them.
    ...work.handlers,

    [M.sessionOutputs.name]: handler(M.sessionOutputs, async ({ id, limit }) => {
      if (waiting(id)) return { items: [], more: 0 };
      const v = viewOf(id);
      if (deps.keptAway?.is(v) === true) {
        const { made, away } = await deps.keptAway.outputs(v), max = limit ?? 20;
        return { items: made.slice(0, max).map((f) => ({ id: f.name, name: f.name, kind: kindOf(f.name) })), more: Math.max(0, made.length - max), ...(away === undefined ? {} : { away }) };
      }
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

    [M.sessionPrograms.name]: handler(M.sessionPrograms, async (_p, ctx) => {
      requireUser(ctx, "open a folder");
      return { programs: await programsHere(deps.programs) };
    }),

    [M.sessionFolderOpen.name]: handler(M.sessionFolderOpen, async ({ id, program }, ctx) => {
      const caller = requireUser(ctx, "open a folder");
      // The one door checks pairing. A phone can choose only an installed program, never a path or the file manager.
      const phoneProgram = isPhoneCaller(caller) && caller.device !== undefined && program !== undefined;
      if (!phoneProgram && caller.device !== undefined && caller.device !== deps.localDevice) throw new ContractError("refused", "A session's folder can only be opened from the app on its own environment.");
      const root = viewOf(id).root;
      const at = root === undefined ? undefined : deps.localFolder(root);
      if (at === undefined || !("path" in at)) throw new ContractError("refused", "This session's folder isn't on this environment.");
      let folder = false;
      try { folder = (await stat(at.path)).isDirectory(); } catch { /* gone */ }
      if (!folder) throw new ContractError("not_found", "This session's folder isn't there any more.");
      let opened = true;
      try { if (program === undefined) await (deps.open ?? osOpen)(at.path, false); else opened = await openWith(program, at.path, deps.programs); } catch { throw new ContractError("refused", "MOSS couldn't open this folder here."); }
      if (!opened) throw new ContractError("not_found", "That program isn't installed here any more.");
      return { ok: true as const };
    }),

    // A file the session delivered, opened at the person's press in their own app here. The name is one the list above gives: a plain
    // file of that folder itself, never a path.
    [M.sessionOutputOpen.name]: handler(M.sessionOutputOpen, async ({ id, output, action }, ctx) => {
      const caller = requireUser(ctx, "open a file");
      if (caller.device !== undefined && caller.device !== deps.localDevice) throw new ContractError("refused", "A session's file can only be opened from the app on its own environment.");
      const v = viewOf(id);
      if (deps.keptAway?.is(v) === true) {
        const got = await deps.keptAway.open(id, output, action);
        if (got.exists !== true) throw new ContractError(got.why === undefined ? "not_found" : "refused", got.why ?? `${output} isn't there any more.`);
        return { ok: true as const };
      }
      const dir = outdirPath(deps.home, id);
      let listed = false;
      try { listed = !output.startsWith(".") && (await readdir(dir)).includes(output) && (await lstat(join(dir, output))).isFile(); } catch { /* the folder is gone */ }
      if (!listed) throw new ContractError("not_found", `${output} isn't there any more.`);
      try { await (deps.open ?? osOpen)(join(dir, output), action === "reveal"); } catch { throw new ContractError("refused", `MOSS couldn't open ${output} here.`); }
      return { ok: true as const };
    }),

    [M.sessionNextMessages.name]: handler(M.sessionNextMessages, async ({ id }, ctx) => {
      requireUser(ctx, "ask for next messages");
      return { messages: waiting(id) ? [] : await deps.nextMessages?.of(id) ?? [] };
    }),

    [M.sessionLabels.name]: handler(M.sessionLabels, async ({ id, of, make }, ctx) => {
      requireUser(ctx, "ask for labels");
      return waiting(id) ? { labels: [], making: [] } : await deps.labels?.of(id, of as WorkRef[], make === true) ?? { labels: [], making: [] };
    }),

    [M.sessionContext.name]: handler(M.sessionContext, async ({ id, parts }) => {
      if (waiting(id)) return null;
      const v = viewOf(id);
      // An agent's context is what its agent reports: one that reports none is said to, whatever its model's window.
      const agent = v.kind === "coding" || v.kind === "agent";
      const unknown = agent ? { reported: false as const } : null;
      const kept = agent ? keptContext(deps.home, id) : undefined;
      const window = agent && deps.agentWindowOf !== undefined ? deps.agentWindowOf(id) : windowOf(kept?.fill, v.model, deps.contextWindowOf);
      if (window === undefined || window <= 0) return unknown;
      const compacting = agent ? deps.compactingOf?.(id) : undefined;
      const place = agent ? deps.compactPlaceOf?.(id) : undefined;
      const answer = (tokens: number, compactedAt?: number) => ({
        used: Math.min(1, tokens / window), tokens, window,
        ...(place === undefined ? {} : { place: { limit: Math.min(place.limit, window), room: place.room } }),
        ...(kept === undefined ? {} : { at: kept.at, measured: kept.fill.measured }),
        ...(kept !== undefined && parts ? { fill: { parts: kept.fill.parts, deferred: kept.fill.deferred, items: kept.fill.items } } : {}),
        ...(compacting === undefined ? {} : { compacting }), ...(compactedAt === undefined ? {} : { compactedAt }),
      });
      // Back from the end, a page at a time, for the last turn whose prompt was measured; or for the conversation being made short since.
      const length = deps.length(id);
      let compactedAt: number | undefined;
      for (let end = length; end > 0 && length - end < CONTEXT_SCAN_RECORDS; end -= CONTEXT_SCAN_STEP) {
        const start = Math.max(0, end - CONTEXT_SCAN_STEP);
        const page = [...deps.history(id, { afterSeq: start - 1, limit: end - start })];
        for (let i = page.length - 1; i >= 0; i--) {
          const r = page[i]!;
          if (agent && r.type === "driver" && r.event.type === "compaction" && r.event["outcome"] === "compacted") compactedAt ??= r.ts;
          if (r.type !== "turn_ended") continue;
          const tokens = r.end.usage?.contextTokens;
          if (typeof tokens !== "number" || !Number.isInteger(tokens) || tokens <= 0) continue;
          if (kept !== undefined) return answer(kept.fill.tokens, compactedAt);
          // Counted before it was made short: that number no longer holds.
          return compactedAt === undefined ? answer(tokens) : unknown;
        }
      }
      return kept === undefined ? unknown : answer(kept.fill.tokens, compactedAt);
    }),

    [M.sessionConnectors.name]: handler(M.sessionConnectors, async ({ id }) => {
      if (waiting(id)) return { total: 0, needSignIn: 0 };
      const v = viewOf(id);
      return deps.connectorsOf === undefined ? { total: 0, needSignIn: 0 } : deps.connectorsOf(v);
    }),

    [M.sessionConnectorSignIn.name]: handler(M.sessionConnectorSignIn, async ({ id, plugin }, ctx) => {
      requireUser(ctx, "sign in to a connector");
      viewOf(id);
      if (deps.signInConnector === undefined) throw new ContractError("refused", "MOSS's plugins aren't running yet. Try again in a moment.");
      await deps.signInConnector(id, plugin);
      return { ok: true as const };
    }),
  };
}
