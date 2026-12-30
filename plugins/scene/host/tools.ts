// The 3D plugin's tools (its `scene` MCP server): a bot reads the scene, edits it by the same operations the person's panel
// uses (shared/ops.ts: one tool, one `applyOp`), looks at it through the open panel's view and exports it. Every refusal is
// a sentence that says what to change. `ToolDeps` is what the tools need of the host half; a test hands fakes.
import { z } from "zod";
import { MAX_NAME, MaterialSchema, SHAPES, SHAPE_PARAMS, type SceneDoc, type SceneNode } from "../shared/doc";
import type { ApplyResult, Elsewhere, SceneCopy, Scope } from "../shared/contract";
import type { ToolDef, ToolResult } from "./mcp";
import type { ModelInfo } from "./types";
import type { Picture } from "./requests";
import { isMeshTool, MESH_TOOLS, runMeshTool, type MeshDeps } from "./mesh-tools";
import { isPoseTool, POSE_TOOLS, runPoseTool } from "./pose-tools";

export const NO_PANEL_LOOK = "Open the 3D panel to let me look: nothing answered, so I couldn't draw the scene. (Open it from the panel buttons beside this session, then ask again.)";
/** The most base64 text of a picture handed to the model: a tool result is held to 1 MiB of JSON by the core, and a picture past it would be dropped. */
export const IMAGE_MAX_CHARS = 900_000;
export const LOOK_DEFAULT = { width: 768, height: 512 } as const;
export const LOOK_MIN = 64;
export const LOOK_MAX = 1600;

export interface ToolDeps extends Partial<Pick<MeshDeps, "meshOp">> {
  /** The scope (session or bot) whose scene this call is about, from the core's own record of the call; throws a sentence when it can't be told. */
  scopeOfCall(): Promise<Scope>;
  read(scope: Scope): Promise<SceneDoc>;
  /** What is known of the scene beside itself: copies kept of it, and a newer one that is on another environment. */
  beside?(scope: Scope): Promise<{ copies: readonly SceneCopy[]; elsewhere?: Elsewhere }>;
  apply(scope: Scope, op: unknown): Promise<ApplyResult>;
  modelInfo(scope: Scope, path: string): ModelInfo | undefined;
  snapshot(scope: Scope, o: { width: number; height: number; focus?: string }): Promise<Picture | undefined>;
}

// ---- the tool list ---------------------------------------------------------------------------------------------
const tool = (name: string, title: string, description: string, properties: Record<string, unknown>, required: string[] = [], readOnly = false): ToolDef => ({
  name, title, description,
  inputSchema: { type: "object", properties, ...(required.length > 0 ? { required } : {}), additionalProperties: false },
  annotations: { title, readOnlyHint: readOnly, destructiveHint: false, openWorldHint: false },
});
const ref = { type: "string", minLength: 1, maxLength: 80, description: "A node's id (n1…) or its name when no other node has it." };
const vec3 = (what: string) => ({ type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: what });
const SHAPE_HELP = SHAPES.map((s) => `${s} (${Object.keys(SHAPE_PARAMS[s]).join(", ")})`).join("; ");
const UNITS = "Metres, +Y up; rotations are Euler degrees, order XYZ.";
const nullable = (type: string, description: string, extra: Record<string, unknown> = {}) => ({ type: [type, "null"], description, ...extra });

export const SCENE_TOOLS: readonly ToolDef[] = [
  tool("scene_read", "Read the 3D scene", "Read the scene as a tree: each node's id, name, kind, transform and material, and for each model file what the panel found in it (size, parts, bones) once the panel has loaded it. Read it first, and again after the person may have edited it.", {}, [], true),
  tool("scene_add", "Add to the 3D scene", `Add a shape (${SHAPE_HELP}), or an empty group to the scene (a 3D model file goes in with scene_add_model, from the 3D files plugin). ${UNITS} Use scene_read to see what is there.`, {
    kind: { type: "string", enum: [...SHAPES, "group"], description: "A shape or \"group\"." },
    name: { type: "string", minLength: 1, maxLength: MAX_NAME, description: "Optional node name." },
    parent: nullable("string", "A node (id or name) to put it under; omit for the top level."),
    params: { type: "object", additionalProperties: { type: "number" }, description: "For shapes only. Sizes in metres, e.g. {\"width\":2,\"height\":0.1,\"depth\":1} for a box; a missing one takes its default." },
    position: vec3("[x, y, z] metres."), rotation: vec3("[x, y, z] Euler degrees."),
    scale: { oneOf: [{ type: "number" }, vec3("[x, y, z]")], description: "One number for all axes, or [x, y, z]; above 0." },
    visible: { type: "boolean" },
    material: { type: "object", properties: { color: { type: "string", description: "#rrggbb" }, metalness: { type: "number", minimum: 0, maximum: 1 }, roughness: { type: "number", minimum: 0, maximum: 1 }, opacity: { type: "number", minimum: 0, maximum: 1 } }, additionalProperties: false },
  }, ["kind"]),
  tool("scene_transform", "Move, turn or scale a node", `Set a node's position, rotation and/or scale (mode "absolute", the default) or change them by an amount (mode "relative": add to the position, turn further, multiply the scale). ${UNITS} Values are in the node's parent's space.`, {
    ref, mode: { type: "string", enum: ["absolute", "relative"] },
    position: vec3("[x, y, z] metres."), rotation: vec3("[x, y, z] Euler degrees."),
    scale: { oneOf: [{ type: "number" }, vec3("[x, y, z]")], description: "One number for all axes, or [x, y, z]; above 0." },
  }, ["ref"]),
  tool("scene_rename", "Rename a node", "Give a node a new name.", { ref, name: { type: "string", minLength: 1, maxLength: MAX_NAME } }, ["ref", "name"]),
  tool("scene_reparent", "Move a node under another", "Put a node under another node (or null for the top level). Its position, rotation and scale are kept as numbers, now relative to the new parent.", { ref, parent: nullable("string", "The new parent (id or name), or null for the top level.") }, ["ref", "parent"]),
  tool("scene_set_visible", "Show or hide a node", "Hide a subtree or show it again. Children keep their own visibility settings.", { ref, visible: { type: "boolean" } }, ["ref", "visible"]),
  tool("scene_set_material", "Colour a node", "Change a node's material: colour, metalness, roughness, opacity. A field set to null goes back to the model's own (or the default grey); reset: true clears all four.", {
    ref, color: nullable("string", "#rrggbb"), metalness: nullable("number", "0 to 1", { minimum: 0, maximum: 1 }), roughness: nullable("number", "0 to 1", { minimum: 0, maximum: 1 }),
    opacity: nullable("number", "0 to 1", { minimum: 0, maximum: 1 }), reset: { type: "boolean" },
  }, ["ref"]),
  tool("scene_remove", "Remove a node", "Remove a node and everything under it.", { ref }, ["ref"]),
  tool("scene_clear", "Clear the 3D scene", "Remove every node from the scene.", {}),
  tool("scene_look", "Look at the 3D scene", "Take a picture of the scene as the open 3D panel draws it, and see it. The 3D panel must be open beside this session. Look after you build or change something.", {
    width: { type: "integer", minimum: LOOK_MIN, maximum: LOOK_MAX, description: `Pixels (default ${LOOK_DEFAULT.width}).` },
    height: { type: "integer", minimum: LOOK_MIN, maximum: LOOK_MAX, description: `Pixels (default ${LOOK_DEFAULT.height}).` },
    focus: { ...ref, description: "A node (id or name) to frame; the whole scene when omitted." },
  }, [], true),
  ...MESH_TOOLS,
  ...POSE_TOOLS,
];

// ---- results -------------------------------------------------------------------------------------------------
const say = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const refuse = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });
const where = (path: ReadonlyArray<PropertyKey>) => (path.length === 0 ? "" : `${path.join(".")}: `);

const Num = z.number().finite();
const Vec = z.tuple([Num, Num, Num]);
const Scale = z.union([Num, Vec]).transform((s): [number, number, number] => (typeof s === "number" ? [s, s, s] : s));
const Ref = z.string().min(1).max(80);
const Name = z.string().min(1).max(MAX_NAME);

const AddArgs = z.object({
  kind: z.enum([...SHAPES, "group"] as const),
  name: Name.optional(), parent: Ref.nullable().optional(), params: z.record(z.string(), Num).optional(),
  position: Vec.optional(), rotation: Vec.optional(), scale: Scale.optional(), visible: z.boolean().optional(), material: MaterialSchema.optional(),
}).strict();
const TransformArgs = z.object({ ref: Ref, mode: z.enum(["absolute", "relative"]).optional(), position: Vec.optional(), rotation: Vec.optional(), scale: Scale.optional() }).strict();
const RenameArgs = z.object({ ref: Ref, name: Name }).strict();
const ReparentArgs = z.object({ ref: Ref, parent: Ref.nullable() }).strict();
const VisibleArgs = z.object({ ref: Ref, visible: z.boolean() }).strict();
const MaterialArgs = z.object({ ref: Ref, color: z.string().nullable().optional(), metalness: Num.nullable().optional(), roughness: Num.nullable().optional(), opacity: Num.nullable().optional(), reset: z.boolean().optional() }).strict();
const RefArgs = z.object({ ref: Ref }).strict();
const NoArgs = z.object({}).strict();
const LookArgs = z.object({ width: z.number().int().min(LOOK_MIN).max(LOOK_MAX).optional(), height: z.number().int().min(LOOK_MIN).max(LOOK_MAX).optional(), focus: Ref.optional() }).strict();

function parse<S extends z.ZodType>(schema: S, args: unknown): { value: z.output<S> } | { refusal: ToolResult } {
  const r = schema.safeParse(args ?? {});
  if (r.success) return { value: r.data };
  const i = r.error.issues[0]!;
  const extra = i.code === "unrecognized_keys" ? `: it has no ${(i as { keys?: string[] }).keys?.join(", ")} argument` : "";
  return { refusal: refuse(`Not a valid call: ${where(i.path)}${i.message}${extra}.`) };
}

const n = (x: number) => String(Math.round(x * 1e5) / 1e5);
const v3 = (v: readonly number[]) => `[${v.map(n).join(", ")}]`;
const plural = (k: number, w: string) => `${k} ${w}${k === 1 ? "" : "s"}`;

export function nodeLine(node: SceneNode): string {
  const k = node.kind;
  const kind = k.type === "primitive" ? `${k.shape} ${Object.entries(k.params).map(([p, x]) => `${p}=${n(x)}`).join(" ")}` : k.type === "model" ? `model ${JSON.stringify(k.path)}${k.node === undefined ? "" : ` node ${JSON.stringify(k.node)}`}` : "group";
  const bits = [`${node.id} ${JSON.stringify(node.name)} ${kind}`];
  if (node.position.some((x) => x !== 0)) bits.push(`at ${v3(node.position)}`);
  if (node.rotation.some((x) => x !== 0)) bits.push(`rot ${v3(node.rotation)}`);
  if (node.scale.some((x) => x !== 1)) bits.push(`scale ${v3(node.scale)}`);
  if (node.material !== undefined) bits.push(`material ${Object.entries(node.material).map(([p, x]) => `${p} ${typeof x === "number" ? n(x) : x}`).join(", ")}`);
  if (!node.visible) bits.push("hidden");
  return bits.join(", ");
}

const names = (xs: readonly string[]) => (xs.length === 0 ? "none" : xs.slice(0, 40).join(", ") + (xs.length > 40 ? `, … (${xs.length - 40} more)` : ""));
function infoLine(i: ModelInfo | undefined): string {
  if (i === undefined) return "not loaded in the panel yet (open the 3D panel; its parts show here once it has loaded the file)";
  if (i.error !== undefined) return `the panel could not load it: ${i.error}`;
  const size = i.bounds === undefined ? undefined : i.bounds.max.map((x, k) => x - i.bounds!.min[k]!);
  return `loaded: ${i.bounds === undefined || size === undefined ? "size unknown" : `bounds ${v3(i.bounds.min)} to ${v3(i.bounds.max)} (size ${v3(size)} m)`}, ${plural(i.triangles, "triangle")}; nodes: ${names(i.nodeNames)}; bones: ${names(i.boneNames)}`;
}

/** The scene as a compact tree, for `scene_read`. */
export function renderScene(doc: SceneDoc, infoOf: (path: string) => ModelInfo | undefined): string {
  const lines: string[] = [`Scene rev ${doc.rev}: ${plural(doc.nodes.length, "node")}. ${UNITS}`];
  const walk = (parent: string | null, depth: number) => {
    for (const node of doc.nodes) {
      if (node.parent !== parent) continue;
      const pad = "  ".repeat(depth);
      lines.push(`${pad}- ${nodeLine(node)}`);
      if (node.kind.type === "model") lines.push(`${pad}    ${infoLine(infoOf(node.kind.path))}`);
      walk(node.id, depth + 1);
    }
  };
  walk(null, 0);
  if (doc.nodes.length === 0) lines.push("(empty: add something with scene_add)");
  return lines.join("\n");
}

const BIG = /^the scene is (too big|full)/;
/** An operation's refusal, with what to do when the scene hit one of its own limits. */
const refusalOf = (error: string): ToolResult => refuse(BIG.test(error) ? `${error}. Remove nodes you no longer need (scene_remove, scene_clear) or use fewer, simpler ones.` : error);

/** Runs one tool. A failure of the host half itself (not the call's) is thrown and the server reports it as the tool's error. */
export async function runSceneTool(name: string, args: unknown, d: ToolDeps): Promise<ToolResult> {
  const known = SCENE_TOOLS.some((t) => t.name === name);
  if (!known) return refuse(`unknown tool ${name.slice(0, 64)}`);
  let scope: Scope;
  try {
    scope = await d.scopeOfCall();
  } catch (e) {
    return refuse(e instanceof Error ? e.message : String(e));
  }
  if (isMeshTool(name)) {
    if (d.meshOp === undefined) return refuse("Mesh editing isn't available in this build.");
    return runMeshTool(name, args, scope, { read: d.read, meshOp: d.meshOp });
  }
  if (isPoseTool(name)) {
    if (d.meshOp === undefined) return refuse("Posing isn't available in this build.");
    return runPoseTool(name, args, scope, { read: d.read, meshOp: d.meshOp });
  }
  /** One operation, run and described. */
  const edit = async (op: Record<string, unknown>, did: (r: Extract<ApplyResult, { ok: true }>) => string): Promise<ToolResult> => {
    const r = await d.apply(scope, op);
    if (!r.ok) return refusalOf(r.error);
    return say(`${did(r)}${r.note === undefined ? "" : ` (${r.note})`}. The scene has ${plural(r.doc.nodes.length, "node")} (rev ${r.doc.rev}).`);
  };

  switch (name) {
    case "scene_read": {
      const p = parse(NoArgs, args);
      if ("refusal" in p) return p.refusal;
      const scene = renderScene(await d.read(scope), (path) => d.modelInfo(scope, path)), { copies = [], elsewhere } = (await d.beside?.(scope)) ?? {};
      const from = (v: { by: string; at: number }) => `${v.by === "" ? "another environment" : v.by}${v.at > 0 ? `, ${new Date(v.at).toISOString()}` : ""}`;
      return say([scene,
        ...(elsewhere === undefined ? [] : [`A newer version of this scene is on another environment (${from(elsewhere)}) and hasn't reached this one. Tell the person: opening it there and changing something brings it here.`]),
        ...(copies.length === 0 ? [] : [`It was changed on two environments at the same time: this is the later one, and ${copies.length === 1 ? "the other is" : `${copies.length} others are`} kept (${copies.map(from).join("; ")}). The person can switch to it in the 3D panel.`]),
      ].join("\n"));
    }
    case "scene_add": {
      const p = parse(AddArgs, args);
      if ("refusal" in p) return p.refusal;
      const a = p.value;
      const common = {
        ...(a.name === undefined ? {} : { name: a.name }), ...(a.parent === undefined ? {} : { parent: a.parent }),
        ...(a.position === undefined ? {} : { position: a.position }), ...(a.rotation === undefined ? {} : { rotation: a.rotation }), ...(a.scale === undefined ? {} : { scale: a.scale }),
        ...(a.visible === undefined ? {} : { visible: a.visible }), ...(a.material === undefined ? {} : { material: a.material }),
      };
      let kind: Record<string, unknown>;
      if (a.kind === "group") {
        if (a.params !== undefined) return refuse("A group takes no params: they are for shapes.");
        kind = { type: "group" };
      } else {
        kind = { type: "primitive", shape: a.kind, ...(a.params === undefined ? {} : { params: a.params }) };
      }
      return edit({ op: "add", kind, ...common }, (r) => {
        const node = r.doc.nodes.find((x) => x.id === r.id);
        return `Added ${node === undefined ? a.kind : nodeLine(node)}`;
      });
    }
    case "scene_transform": {
      const p = parse(TransformArgs, args);
      if ("refusal" in p) return p.refusal;
      const a = p.value;
      return edit({ op: "transform", ref: a.ref, ...(a.mode === undefined ? {} : { mode: a.mode }), ...(a.position === undefined ? {} : { position: a.position }), ...(a.rotation === undefined ? {} : { rotation: a.rotation }), ...(a.scale === undefined ? {} : { scale: a.scale }) },
        (r) => `Now ${nodeLine(r.doc.nodes.find((x) => x.id === r.id)!)}`);
    }
    case "scene_rename": {
      const p = parse(RenameArgs, args);
      if ("refusal" in p) return p.refusal;
      return edit({ op: "rename", ref: p.value.ref, name: p.value.name }, (r) => `Renamed ${r.id} to ${JSON.stringify(p.value.name)}`);
    }
    case "scene_reparent": {
      const p = parse(ReparentArgs, args);
      if ("refusal" in p) return p.refusal;
      return edit({ op: "reparent", ref: p.value.ref, parent: p.value.parent }, (r) => `Moved ${r.id} ${p.value.parent === null ? "to the top level" : `under ${p.value.parent}`}`);
    }
    case "scene_set_visible": {
      const p = parse(VisibleArgs, args);
      if ("refusal" in p) return p.refusal;
      return edit({ op: "setVisible", ref: p.value.ref, visible: p.value.visible }, (r) => `${r.id} is ${p.value.visible ? "shown" : "hidden"}`);
    }
    case "scene_set_material": {
      const p = parse(MaterialArgs, args);
      if ("refusal" in p) return p.refusal;
      const { ref: target, reset, ...fields } = p.value;
      const set = Object.entries(fields).filter(([, v]) => v !== undefined);
      if (reset !== true && set.length === 0) return refuse("Say what to change: a color, metalness, roughness or opacity, or reset: true.");
      if (reset === true && set.length > 0) return refuse("reset: true clears every field; don't combine it with others.");
      return edit({ op: "setMaterial", ref: target, material: reset === true ? null : Object.fromEntries(set) }, (r) => `Material of ${r.id} is now ${JSON.stringify(r.doc.nodes.find((x) => x.id === r.id)?.material ?? "default")}`);
    }
    case "scene_remove": {
      const p = parse(RefArgs, args);
      if ("refusal" in p) return p.refusal;
      return edit({ op: "remove", ref: p.value.ref }, (r) => `Removed ${r.id}`);
    }
    case "scene_clear": {
      const p = parse(NoArgs, args);
      if ("refusal" in p) return p.refusal;
      return edit({ op: "clear" }, () => "Cleared the scene");
    }
    case "scene_look": {
      const p = parse(LookArgs, args);
      if ("refusal" in p) return p.refusal;
      let focus: string | undefined;
      if (p.value.focus !== undefined) {
        const doc = await d.read(scope);
        const hit = doc.nodes.find((x) => x.id === p.value.focus);
        const named = doc.nodes.filter((x) => x.name === p.value.focus);
        if (hit !== undefined) focus = hit.id;
        else if (named.length === 1) focus = named[0]!.id;
        else return refuse(named.length > 1 ? `${named.length} nodes are named ${JSON.stringify(p.value.focus)} (${named.map((x) => x.id).join(", ")}): use an id.` : `no node ${JSON.stringify(p.value.focus)} in the scene.`);
      }
      const width = p.value.width ?? LOOK_DEFAULT.width, height = p.value.height ?? LOOK_DEFAULT.height;
      const pic = await d.snapshot(scope, { width, height, ...(focus === undefined ? {} : { focus }) });
      if (pic === undefined) return refuse(NO_PANEL_LOOK);
      if ("error" in pic) return refuse(`The panel couldn't draw the scene: ${pic.error}.`);
      if (pic.png.length > IMAGE_MAX_CHARS) return refuse(`The picture came out too big to show (${Math.round(pic.png.length / 1024)} KB): look again with a smaller width and height.`);
      return { content: [{ type: "text", text: `The scene as the 3D panel draws it${focus === undefined ? "" : `, framed on ${focus}`} (${width}×${height}).` }, { type: "image", data: pic.png, mimeType: "image/png" }] };
    }
    default:
      return refuse(`unknown tool ${name.slice(0, 64)}`);
  }
}
