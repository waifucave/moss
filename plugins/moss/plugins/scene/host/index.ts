// The 3D plugin's host half (moss/scene). It keeps each scope's scene document in the synced store, applies operations
// through the pure `applyOp` (the person's, from the panel, and a bot's, from the `scene` MCP server's tools), announces
// every applied change to the open panels so they redraw, and puts the requests only an open panel can answer (a
// snapshot, an export) to it. See shared/contract.ts for the panel's side.
//
// Exports (the SDK's `HostModule`):
//   start(api) / stop(reason)        the host half's lifecycle
//   mcp.scene                        serves the `scene` server's tools (tools.ts) on one in-process transport
//   ui.get, ui.apply                 the panel's reads and edits
//   ui.snapshotDone, ui.exportDone   the panel's answers to requests
//   ui.exportData                    a piece of a big file for an export (uploads.ts)
//   ui.modelInfo                     what the panel found in a model file it loaded
//   ask                              one request to the open panels and the first answer (a seam the tests use)
import type { HostPluginApi } from "@waifucave/moss-plugin-sdk";
import type { ApplyArgs, ApplyResult, ExportDone, GetArgs, GetResult, Scope } from "../shared/contract";
import { serveMcp, type McpServerTransport } from "./mcp";
import { askFirst } from "./requests";
import { Scenes } from "./scenes";
import { runSceneTool, SCENE_TOOLS, type ToolDeps } from "./tools";
import type { UploadAnswer } from "./uploads";
import type { SceneApi, SnapshotPiece, ToolCaller } from "./types";

let scenes: Scenes | undefined;

export async function start(a: HostPluginApi): Promise<void> {
  scenes = new Scenes(a as unknown as SceneApi);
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
    apply: (scope, op) => s.apply(scope, op),
    modelInfo: (scope, path) => s.modelInfo(scope, path),
    stat: async (path) => {
      const files = "files" in a ? (a as unknown as { files?: { stat(p: string): Promise<{ type: string } | null> } }).files : undefined;
      if (files === undefined) throw new Error("this plugin has no file access here");
      return files.stat(path);
    },
    snapshot: (scope, o) => s.snapshot(scope, o),
    // The file is written by this call, as the call's caller (the api handed with the transport carries the tool call).
    export: (scope, format, path) => s.export(scope, format, path, undefined, { write: async (p, data) => {
      const files = "files" in a ? (a as unknown as { files?: { write(p: string, d: Uint8Array): Promise<void> } }).files : undefined;
      if (files === undefined) throw new Error("this plugin has no file access here");
      await files.write(p, data);
    } }),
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
    return { doc: await s.read(scopeOf(args as GetArgs)) };
  },
  apply: async (args: unknown): Promise<ApplyResult> => {
    const s = running();
    return s.apply(scopeOf(args as ApplyArgs), (args as { op?: unknown }).op);
  },
  snapshotDone: (args: unknown): void => void scenes?.requests.deliver(args as SnapshotPiece),
  exportDone: (args: unknown): void => void scenes?.requests.deliver(args as ExportDone),
  /** A piece of a big file the panel sends for an export; the last writes it. */
  exportData: async (args: unknown): Promise<UploadAnswer> => running().exportData(args),
  modelInfo: (args: unknown): void => void scenes?.noteModel(args),
};
