// The 3D plugin's host half (moss/scene). It keeps each scope's scene document (store.ts), applies operations
// through the pure `applyOp` (the person's, from the panel, and a bot's, from the `scene` MCP server's tools), announces
// every applied change to the open panels so they redraw, and puts the requests only an open panel can answer (a
// snapshot, an export) to it. See shared/contract.ts for the panel's side.
//
// Exports (the SDK's `HostModule`):
//   start(api) / stop(reason)        the host half's lifecycle
//   mcp.scene                        serves the `scene` server's tools (tools.ts) on one in-process transport
//   ui.get, ui.apply                 the panel's reads and edits
//   ui.swap, ui.seen                 the kept copies of a scene: one shown instead, and that the person knows of them
//   ui.snapshotDone, ui.exportDone,
//   ui.meshOpDone                    the panel's answers to requests
//   ui.exportData                    a piece of a big file for an export (uploads.ts)
//   ui.modelInfo                     what the panel found in a model file it loaded
//   ask                              one request to the open panels and the first answer (a seam the tests use)
//   exportScene, addModel            the handlers of this plugin's entry in the 3D files plugin's point `scene-files.scenes`: the
//                                    scene as file bytes (a stream), and a model node added for a bot's `scene_add_model`
//
// This half holds no file capability: the files plugin reads and writes the files, and reaches this half only through
// those handlers (its point's declarer calls them) and, the other way, through the point `scene.models` this plugin declares.
import type { HostPluginApi } from "@waifucave/moss-plugin-sdk";
import type { ApplyArgs, ApplyResult, ExportDone, GetArgs, GetResult, Scope } from "../shared/contract";
import { MODEL_FORMATS, modelFormatOf } from "../shared/formats";
import { serveMcp, type McpServerTransport } from "./mcp";
import { askMeshOp } from "./mesh-tools";
import { askFirst } from "./requests";
import { Scenes } from "./scenes";
import { nodeLine, runSceneTool, SCENE_TOOLS, type ToolDeps } from "./tools";
import type { UploadAnswer } from "./uploads";
import type { SceneApi, SnapshotPiece, ToolCaller } from "./types";

let scenes: Scenes | undefined;

export async function start(a: HostPluginApi): Promise<void> {
  scenes = new Scenes(a as unknown as SceneApi);
  await scenes.store.start();
}

export async function stop(): Promise<void> {
  scenes?.stop();
  scenes = undefined;
}

const running = (): Scenes => {
  if (scenes === undefined) throw new Error("the 3D plugin is not running");
  return scenes;
};

const scopeOf = (args: unknown): Scope => {
  const a = (args ?? {}) as { session?: unknown; bot?: unknown };
  if (typeof a.session === "string" && a.session !== "") return { session: a.session };
  if (typeof a.bot === "string" && a.bot !== "") return { bot: a.bot };
  throw new Error("name a session or a bot");
};

/** The scene a tool call is about: a bot's call is its bot's scene (the panel shown with only a bot), any other session's call is that session's. */
export const scopeOfCaller = (c: ToolCaller): Scope => (c.bot !== undefined ? { bot: c.bot } : { session: c.sessionId });

/** The scope of the tool call being served, from the core's own record of it (`tools.currentCaller`, a host half's call
 *  that needs no capability), never from anything in the call's arguments. */
async function callerScope(a: HostPluginApi): Promise<Scope> {
  const tools = "tools" in a ? (a as unknown as { tools?: { currentCaller?: () => Promise<ToolCaller> } }).tools : undefined;
  if (tools === undefined || typeof tools.currentCaller !== "function") throw new Error("The 3D tools can't tell whose call this is (this build has no way to read the caller), so nothing was changed.");
  let c: ToolCaller;
  try {
    c = await tools.currentCaller();
  } catch (e) {
    throw new Error(`The 3D tools can't tell which session this call is for (${(e instanceof Error ? e.message : String(e)).slice(0, 160)}), so nothing was changed.`);
  }
  return scopeOfCaller(c);
}

function depsFor(a: HostPluginApi, s: Scenes): ToolDeps {
  return {
    scopeOfCall: () => callerScope(a),
    read: (scope) => s.read(scope),
    beside: async (scope) => ({ copies: await s.store.copies(scope), elsewhere: await s.store.elsewhere(scope) }),
    apply: (scope, op) => s.apply(scope, op),
    modelInfo: (scope, path) => s.modelInfo(scope, path),
    snapshot: (scope, o) => s.snapshot(scope, o),
    meshOp: (scope, op) => askMeshOp(s.requests, a as unknown as SceneApi, scope, op),
  };
}

export const mcp = {
  scene: async (transport: McpServerTransport, a: HostPluginApi): Promise<void> => {
    const s = scenes ?? (scenes = new Scenes(a as unknown as SceneApi));
    // `a` is the api handed with this transport: its calls made inside a `tools/call` act as that call's session.
    await serveMcp(transport, { name: "scene", version: "1.0.0", tools: SCENE_TOOLS, call: (name, args) => runSceneTool(name, args, depsFor(a, s)) });
  },
};

/** Hands one request to the open panels and resolves with the first answer; undefined when none answers in `ms`. */
export async function ask(a: Pick<SceneApi, "ui">, event: string, request: Record<string, unknown>, ms = 5_000): Promise<unknown> {
  return askFirst(running().requests, a, event, request, ms);
}

export const ui = {
  get: async (args: unknown): Promise<GetResult> => {
    const s = running();
    return s.get(scopeOf(args as GetArgs));
  },
  apply: async (args: unknown): Promise<ApplyResult> => {
    const s = running();
    return s.apply(scopeOf(args as ApplyArgs), (args as { op?: unknown }).op);
  },
  /** A kept copy becomes the scene, and the scene a kept copy. */
  swap: async (args: unknown): Promise<ApplyResult> => running().swap(scopeOf(args), String((args as { copy?: unknown }).copy)),
  removeCopy: async (args: unknown) => running().removeCopy(scopeOf(args), String((args as { copy?: unknown }).copy)),
  copyPage: async (args: unknown) => {
    const start = Math.max(0, Math.trunc(Number((args as { start?: number }).start) || 0));
    const all = await running().store.copies(scopeOf(args));
    return { copies: all.slice(start, start + 20), moreCopies: all.length > start + 20 };
  },
  seen: async (args: unknown): Promise<void> => running().store.seen(scopeOf(args), (args as { ids?: string[] }).ids),
  snapshotDone: (args: unknown): void => void scenes?.requests.deliver(args as SnapshotPiece),
  exportDone: (args: unknown): void => void scenes?.requests.deliver(args as ExportDone),
  /** The panel's answer to a mesh operation (the bot's `scene_decimate`, `scene_paint`). */
  meshOpDone: (args: unknown): void => void scenes?.requests.deliver(args),
  /** A piece of a big file the panel sends for an export; the last writes it. */
  exportData: async (args: unknown): Promise<UploadAnswer> => running().exportData(args),
  modelInfo: (args: unknown): void => void scenes?.noteModel(args),
};

const NO_PANEL_EXPORT = "Open the 3D panel to let me export: nothing answered, so no file was written. (Open it from the panel buttons beside this session, then ask again.)";
const plural = (k: number, w: string) => `${k} ${w}${k === 1 ? "" : "s"}`;
const FORMAT_RE = /^[a-z0-9]{2,5}$/;

/** `scene-files.scenes`' `exportScene`: the scene as the open panel holds it, as the bytes of a file of `format`. The panel
 *  sends it in pieces and they are held here; the caller (the files plugin) writes them where its own caller may. */
export async function exportScene(args: unknown): Promise<Uint8Array> {
  const a = (args ?? {}) as { format?: unknown; scope?: unknown };
  const scope = scopeOf(a.scope);
  if (typeof a.format !== "string" || !FORMAT_RE.test(a.format)) throw new Error("name a format, like glb");
  let held: Uint8Array | undefined;
  const r = await running().export(scope, a.format, `scene.${a.format}`, undefined, { write: async (_path, data) => { held = data; } });
  if (r === undefined) throw new Error(NO_PANEL_EXPORT);
  // A sentence of the panel's own is said as it is.
  if (!r.ok) throw new Error(/[.。!?]$/.test(r.error) ? r.error : `The panel couldn't write it: ${r.error}.`);
  if (held === undefined) throw new Error("the panel sent no file");
  return held;
}

/** `scene-files.scenes`' `addModel`: puts a model file's node into a scope's scene (the files plugin has checked the file is
 *  there). The operation is validated as the panel's own are (shared/ops.ts). */
export async function addModel(args: unknown): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const a = (args ?? {}) as Record<string, unknown>;
  const scope = scopeOf(a.scope);
  const { path, node, scope: _scope, ...rest } = a;
  if (typeof path !== "string" || path === "") return { ok: false, error: "A model needs a path: the model file's path in the file tree." };
  const f = modelFormatOf(path);
  if (f === undefined) return { ok: false, error: `${JSON.stringify(path.slice(0, 120))} isn't a model file the 3D panel knows: it takes ${MODEL_FORMATS.map((x) => x.ext).join(", ")}.` };
  const r = await running().apply(scope, { op: "add", ...rest, kind: { type: "model", path, ...(typeof node === "string" ? { node } : {}) } });
  if (!r.ok) return { ok: false, error: r.error };
  const added = r.doc.nodes.find((x) => x.id === r.id);
  return { ok: true, text: `Added ${added === undefined ? "the model" : nodeLine(added)}${r.note === undefined ? "" : ` (${r.note})`}. The scene has ${plural(r.doc.nodes.length, "node")} (rev ${r.doc.rev}).` };
}
