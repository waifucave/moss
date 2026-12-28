// The 3D files plugin's tools (its `scene-files` MCP server) and the work behind its buttons. It reads and writes files
// (its `files` capability, which the 3D plugin does not hold) and reaches the 3D plugin's scenes only through the point it
// declares, `scene-files.scenes`, whose entry the 3D plugin fills. `Deps` is what the work needs; a test hands fakes.
import type { ToolDef, ToolResult } from "./mcp";

export const SCENES_POINT = "scene-files.scenes";
/** The most bytes of a scene file taken from the 3D plugin. */
export const MAX_EXPORT_BYTES = 256 * 1024 * 1024;
const MODEL_EXTS = ["glb", "gltf", "vrm", "obj", "stl", "ply", "fbx", "usdz"] as const;
const EXPORT_EXTS = ["glb", "gltf", "obj", "stl", "ply", "usdz"] as const;

export type Scope = { session: string } | { bot: string };
export interface Entry { pluginId: string; entryId: string }

export interface Deps {
  /** The scope (session or bot) whose scene this call is about, from the core's record of the call; throws a sentence. */
  scopeOfCall(): Promise<Scope>;
  /** The 3D plugin's entry in `scene-files.scenes`, or undefined when it isn't running. */
  entry(): Promise<Entry | undefined>;
  stat(path: string): Promise<{ type: string } | null>;
  write(path: string, data: Uint8Array): Promise<void>;
  /** `addModel` of the entry. */
  addModel(entry: Entry, args: Record<string, unknown>): Promise<{ ok: true; text: string } | { ok: false; error: string }>;
  /** `exportScene` of the entry: the scene's file bytes. */
  exportScene(entry: Entry, args: { scope: Scope; format: string }): Promise<ReadableStream<Uint8Array>>;
}

const vec3 = (what: string) => ({ type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: what });
const tool = (name: string, title: string, description: string, properties: Record<string, unknown>, required: string[]): ToolDef => ({
  name, title, description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
  annotations: { title, readOnlyHint: false, destructiveHint: false, openWorldHint: false },
});

export const FILE_TOOLS: readonly ToolDef[] = [
  tool("scene_add_model", "Add a 3D model file to the scene", `Add a 3D model file (a path in the file tree, e.g. home/<Environment>/models/chair.glb; ${MODEL_EXTS.join(", ")}) to the 3D scene. Metres, +Y up; rotations are Euler degrees, order XYZ. The 3D panel loads it; use scene_read to see its parts once it has.`, {
    path: { type: "string", minLength: 1, maxLength: 512, description: "The model file's path." },
    node: { type: "string", maxLength: 512, description: "Part name from scene_read, or a path like Body/Arm. Omit for the whole model." },
    name: { type: "string", minLength: 1, maxLength: 80, description: "A name for it (defaults to the file's name)." },
    parent: { type: ["string", "null"], description: "A node (id or name) to put it under; omit for the top level." },
    position: vec3("[x, y, z] metres."), rotation: vec3("[x, y, z] Euler degrees."),
    scale: { oneOf: [{ type: "number" }, vec3("[x, y, z]")], description: "One number for all axes, or [x, y, z]; above 0." },
    visible: { type: "boolean" },
    material: { type: "object", description: "color (#rrggbb), metalness, roughness, opacity (0 to 1)." },
  }, ["path"]),
  tool("scene_export", "Export the 3D scene to a file", `Write the open 3D panel’s scene (up to ${MAX_EXPORT_BYTES / 1048576} MiB). An existing file is replaced. Formats by extension: ${EXPORT_EXTS.join(", ")}.`, {
    path: { type: "string", minLength: 1, maxLength: 512, description: "Where to write it, e.g. home/<Environment>/models/scene.glb." },
  }, ["path"]),
];

const say = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const refuse = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });
export const NO_SCENE_PLUGIN = "The 3D plugin isn't running, so there is no scene to use: turn it on in Settings, then ask again.";
const extOf = (path: string): string => {
  const dot = path.lastIndexOf(".");
  return dot < 0 || path.lastIndexOf("/") > dot ? "" : path.slice(dot + 1).toLowerCase();
};
const ADD_KEYS = ["path", "node", "name", "parent", "position", "rotation", "scale", "visible", "material"] as const;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The scene as file bytes, read from the 3D plugin's stream; refused past `MAX_EXPORT_BYTES`. */
export async function exportBytes(d: Pick<Deps, "entry" | "exportScene">, scope: Scope, format: string): Promise<Uint8Array> {
  const entry = await d.entry();
  if (entry === undefined) throw new Error(NO_SCENE_PLUGIN);
  const reader = (await d.exportScene(entry, { scope, format })).getReader();
  const pieces: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_EXPORT_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error(`The scene would be more than ${MAX_EXPORT_BYTES / 1048576} MB, which is more than this writes.`);
    }
    pieces.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of pieces) { out.set(p, at); at += p.length; }
  return out;
}

export const exportFormatOf = (path: string): string | undefined => (EXPORT_EXTS as readonly string[]).includes(extOf(path)) ? extOf(path) : undefined;

/** Runs one tool. A failure of the host half itself is thrown and the server reports it as the tool's error. */
export async function runFileTool(name: string, args: unknown, d: Deps): Promise<ToolResult> {
  if (!FILE_TOOLS.some((t) => t.name === name)) return refuse(`unknown tool ${name.slice(0, 64)}`);
  if (!isObject(args)) return refuse("Not a valid call: the arguments are an object.");
  let scope: Scope;
  try {
    scope = await d.scopeOfCall();
  } catch (e) {
    return refuse(e instanceof Error ? e.message : String(e));
  }
  if (name === "scene_add_model") {
    const extra = Object.keys(args).filter((k) => !(ADD_KEYS as readonly string[]).includes(k));
    if (extra.length > 0) return refuse(`Not a valid call: it has no ${extra.join(", ")} argument.`);
    const path = args.path;
    if (typeof path !== "string" || path === "") return refuse("A model needs a path: the model file's path in the file tree.");
    if (!(MODEL_EXTS as readonly string[]).includes(extOf(path))) return refuse(`${JSON.stringify(path.slice(0, 120))} isn't a model file the 3D panel knows: it takes ${MODEL_EXTS.join(", ")}.`);
    const help = (why: string) => `${why} Name the file by its path in the file tree (like home/<Environment>/models/chair.glb): ${JSON.stringify(path.slice(0, 120))}`;
    let st: { type: string } | null;
    try {
      st = await d.stat(path);
    } catch (e) {
      return refuse(help(`I can't reach that file (${(e instanceof Error ? e.message : String(e)).slice(0, 160)}).`));
    }
    if (st === null) return refuse(help("There is no file there."));
    if (st.type !== "file") return refuse(`${JSON.stringify(path.slice(0, 120))} is a ${st.type}, not a file.`);
    const entry = await d.entry();
    if (entry === undefined) return refuse(NO_SCENE_PLUGIN);
    const r = await d.addModel(entry, { ...args, scope });
    return r.ok ? say(r.text) : refuse(r.error);
  }
  // scene_export
  const path = args.path;
  if (typeof path !== "string" || path === "" || Object.keys(args).length !== 1) return refuse("Not a valid call: it takes a path.");
  const format = exportFormatOf(path);
  if (format === undefined) return refuse(`The file's extension names the format; the 3D panel writes ${EXPORT_EXTS.join(", ")}${extOf(path) === "" ? "" : `, not ${extOf(path)}`}: name the file like scene.glb.`);
  let bytes: Uint8Array;
  try {
    bytes = await exportBytes(d, scope, format);
  } catch (e) {
    return refuse(e instanceof Error ? e.message : String(e));
  }
  try {
    await d.write(path, bytes);
  } catch (e) {
    return refuse(`The file could not be written: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
  }
  return say(`Wrote the scene to ${path} as ${format} (${bytes.length} bytes).`);
}
