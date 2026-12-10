// The 3D plugin's host half (moss/scene), a STUB that holds the contract (shared/contract.ts): it keeps each scope's
// scene document in the synced store, applies operations through the pure `applyOp`, announces every change to the open
// panels, and serves the `ui` table the panel calls. The bot's MCP tools, live-sync details, pruning and the
// snapshot/export requests are lane 3D-2's, who owns host/**.
//
// Exports (the SDK's `HostModule`):
//   start(api) / stop(reason)   the host half's lifecycle
//   ui.get, ui.apply            the panel's reads and edits
//   ui.snapshotDone, ui.exportDone   the panel's answers to requests (`ask`)
import type { HostPluginApi } from "@waifucave/moss-plugin-sdk";
import { emptyDoc, validateDoc, type SceneDoc } from "../shared/doc";
import { applyOp } from "../shared/ops";
import { EVENT_CHANGED, sceneKey, type ApplyArgs, type ApplyResult, type ChangedMessage, type ExportDone, type GetArgs, type GetResult, type Scope, type SnapshotDone } from "../shared/contract";

type Api = Pick<HostPluginApi, "storage" | "ui">;
let api: Api | undefined;
/** Requests waiting for a panel's answer, by id. */
const waiting = new Map<string, (answer: unknown) => void>();
let n = 0;

export async function start(a: Api): Promise<void> {
  api = a;
}

export async function stop(): Promise<void> {
  for (const done of waiting.values()) done(undefined);
  waiting.clear();
  api = undefined;
}

const scopeOf = (args: unknown): Scope => {
  const a = (args ?? {}) as { session?: unknown; bot?: unknown };
  if (typeof a.session === "string" && a.session !== "") return { session: a.session };
  if (typeof a.bot === "string" && a.bot !== "") return { bot: a.bot };
  throw new Error("name a session or a bot");
};

export async function readScene(a: Api, scope: Scope): Promise<SceneDoc> {
  const stored = await a.storage.synced.get(sceneKey(scope));
  if (stored === undefined) return emptyDoc();
  const valid = validateDoc(stored);
  return "doc" in valid ? valid.doc : emptyDoc();
}

/** Applies one operation to a scope's scene: saved, then announced; a refusal changes and announces nothing. */
export async function applyToScene(a: Api, scope: Scope, op: unknown): Promise<ApplyResult> {
  const now = await readScene(a, scope);
  const result = applyOp(now, op);
  if ("error" in result) return { ok: false, error: result.error };
  try {
    await a.storage.synced.set(sceneKey(scope), result.doc);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "the scene could not be saved" };
  }
  const message: ChangedMessage = { scope, doc: result.doc };
  await a.ui.send(EVENT_CHANGED, message);
  return { ok: true, doc: result.doc, ...(result.id === undefined ? {} : { id: result.id }), ...(result.note === undefined ? {} : { note: result.note }) };
}

/** Hands one request to the open panels and waits for the first answer; undefined when none answers in `ms`. */
export async function ask(a: Api, event: string, request: Record<string, unknown>, ms = 5_000): Promise<unknown> {
  const id = `s${++n}-${Date.now().toString(36)}`;
  const answered = new Promise<unknown>((resolve) => {
    const timer = setTimeout(() => { waiting.delete(id); resolve(undefined); }, ms);
    waiting.set(id, (answer) => { clearTimeout(timer); waiting.delete(id); resolve(answer); });
  });
  await a.ui.send(event, { id, ...request });
  return answered;
}

const answer = (args: unknown): void => {
  const id = (args as { id?: unknown } | undefined)?.id;
  if (typeof id === "string") waiting.get(id)?.(args);
};

export const ui = {
  get: async (args: unknown): Promise<GetResult> => {
    if (api === undefined) throw new Error("the 3D plugin is not running");
    return { doc: await readScene(api, scopeOf(args as GetArgs)) };
  },
  apply: async (args: unknown): Promise<ApplyResult> => {
    if (api === undefined) throw new Error("the 3D plugin is not running");
    return applyToScene(api, scopeOf(args as ApplyArgs), (args as { op?: unknown }).op);
  },
  snapshotDone: (args: unknown): void => answer(args as SnapshotDone),
  exportDone: (args: unknown): void => answer(args as ExportDone),
};
