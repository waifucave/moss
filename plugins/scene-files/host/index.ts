// The 3D files plugin's host half (scene-files). It holds the file access the 3D plugin does not:
//   mcp["scene-files"]    the tools `scene_add_model` and `scene_export` (tools.ts), as the calling session
//   read                  the entry it fills in the 3D plugin's point `scene.models`: a file's bytes, as a stream, for the panel
//   ui.save               the Save button: the scene as bytes (from the 3D plugin's entry in `scene-files.scenes`) into a file
//                         the person picked (a `grant:` token)
// The 3D plugin is the point's filler and this plugin its declarer, so only this plugin calls its handlers.
import { writeLarge, type FilesApi, type HandlerContext, type HostPluginApi } from "@waifucave/moss-plugin-sdk";
import { serveMcp, type McpServerTransport } from "./mcp";
import { MeshSaves, type SaveMeshAnswer } from "./save-mesh";
import { exportBytes, exportFormatOf, FILE_TOOLS, runFileTool, SCENES_POINT, type Deps, type Entry, type Scope } from "./tools";

const SCENE_PLUGIN = "scene";
/** One `files.readBytes` call carries about 2.2 MB; a stream answers in pieces of this. */
const PIECE = 1024 * 1024;
/** The most one `read` answers (the panel asks again for the rest). */
const READ_MAX = 8 * 1024 * 1024;

interface ToolCaller { sessionId: string; sessionKind: string; bot?: string }
type Files = {
  stat(p: string): Promise<{ type: string } | null>;
  readBytes(p: string, o?: { offset?: number; length?: number }): Promise<Uint8Array>;
} & Pick<FilesApi, "writeBegin" | "writePiece" | "writeEnd">;
/** A file at `path`, of any size: one call to the engine carries about 17 MB, so it goes in pieces, seen whole or not at all. */
export const writeWhole = async (f: Files, path: string, data: Uint8Array): Promise<void> => void (await writeLarge(f, path, data));
const filesOf = (a: HostPluginApi): Files => {
  const f = (a as unknown as { files?: Files }).files;
  if (f === undefined) throw new Error("this plugin has no file access here");
  return f;
};

/** A bot's call is its bot's scene, any other session's call is that session's. */
export const scopeOfCaller = (c: ToolCaller): Scope => (c.bot !== undefined ? { bot: c.bot } : { session: c.sessionId });

async function callerScope(a: HostPluginApi): Promise<Scope> {
  const tools = (a as unknown as { tools?: { currentCaller?: () => Promise<ToolCaller> } }).tools;
  if (tools === undefined || typeof tools.currentCaller !== "function") throw new Error("The 3D tools can't tell whose call this is (this build has no way to read the caller), so nothing was changed.");
  try {
    return scopeOfCaller(await tools.currentCaller());
  } catch (e) {
    throw new Error(`The 3D tools can't tell which session this call is for (${(e instanceof Error ? e.message : String(e)).slice(0, 160)}), so nothing was changed.`);
  }
}

/** Where the 3D plugin's entry is: the entry its plugin has in the point this plugin declares. */
async function sceneEntry(a: HostPluginApi): Promise<Entry | undefined> {
  const entries = await a.points.entries(SCENES_POINT);
  const e = entries.find((x) => x.pluginId === SCENE_PLUGIN);
  return e === undefined ? undefined : { pluginId: e.pluginId, entryId: e.entryId };
}

export function depsFor(a: HostPluginApi): Deps {
  return {
    scopeOfCall: () => callerScope(a),
    entry: () => sceneEntry(a),
    stat: (p) => filesOf(a).stat(p),
    write: (p, d) => writeWhole(filesOf(a), p, d),
    addModel: (entry, args) => a.points.call(SCENES_POINT, entry, "addModel", args),
    exportScene: (entry, args) => a.points.stream(SCENES_POINT, entry, "exportScene", args),
  };
}

export const mcp = {
  "scene-files": async (transport: McpServerTransport, a: HostPluginApi): Promise<void> => {
    // `a` is the api handed with this transport: its calls made inside a `tools/call` act as that call's session.
    await serveMcp(transport, { name: "scene-files", version: "1.0.0", tools: FILE_TOOLS, call: (name, args) => runFileTool(name, args, depsFor(a)) });
  },
};

/** The `scene.models` entry's `read`: `{ path, offset?, length? }` -> that part of the file's bytes, a piece at a time. */
export async function* read(args: unknown, ctx: HandlerContext): AsyncGenerator<Uint8Array, void, undefined> {
  const a = (args ?? {}) as { path?: unknown; offset?: unknown; length?: unknown };
  if (typeof a.path !== "string" || a.path === "") throw new Error("name a file");
  const files = filesOf(ctx.api);
  let at = typeof a.offset === "number" && a.offset >= 0 ? Math.floor(a.offset) : 0;
  let left = Math.min(typeof a.length === "number" && a.length > 0 ? Math.floor(a.length) : PIECE, READ_MAX);
  while (left > 0) {
    const n = Math.min(left, PIECE);
    const piece = await files.readBytes(a.path, { offset: at, length: n });
    if (piece.length === 0) return;
    yield piece;
    at += piece.length;
    left -= piece.length;
    if (piece.length < n) return;
  }
}

let saveApi: HostPluginApi | undefined;
const meshSaves = new MeshSaves(() => ({ stat: (p) => filesOf(saveApi!).stat(p), write: (p, d) => writeWhole(filesOf(saveApi!), p, d) }));

/** The `scene.models` entry's `saveMesh`: a piece of an edited mesh (a glb) from the panel; the last writes it next to the
 *  original as `<name>-edited.glb` and answers with the path (save-mesh.ts). */
export async function saveMesh(args: unknown, ctx: HandlerContext): Promise<SaveMeshAnswer> {
  saveApi = ctx.api;
  return meshSaves.piece(args);
}

let started: HostPluginApi | undefined;
export async function start(a: HostPluginApi): Promise<void> { started = a; }
export async function stop(): Promise<void> { started = undefined; }

export const ui = {
  /** Save: the scene in `format`, written into the file the person picked (`token`, a save grant). */
  save: async (args: unknown): Promise<{ ok: true; bytes: number } | { ok: false; error: string }> => {
    const a = (args ?? {}) as { scope?: unknown; token?: unknown; format?: unknown };
    const s = a.scope as { session?: unknown; bot?: unknown } | undefined;
    const scope: Scope | undefined = typeof s?.session === "string" && s.session !== "" ? { session: s.session } : typeof s?.bot === "string" && s.bot !== "" ? { bot: s.bot } : undefined;
    if (started === undefined) return { ok: false, error: "the 3D files plugin is not running" };
    if (scope === undefined || typeof a.token !== "string" || !a.token.startsWith("grant:") || typeof a.format !== "string" || exportFormatOf(`x.${a.format}`) === undefined) return { ok: false, error: "name a scene, a saved file and a format" };
    try {
      const bytes = await exportBytes(depsFor(started), scope, a.format);
      await writeWhole(filesOf(started), a.token, bytes);
      return { ok: true, bytes: bytes.length };
    } catch (e) {
      return { ok: false, error: (e instanceof Error && e.message !== "" ? e.message : "Couldn't save the file.").slice(0, 300) };
    }
  },
};
