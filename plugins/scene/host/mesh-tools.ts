// The bot's mesh tools (`scene_decimate`, `scene_paint`): they act through the open panel, which holds the meshes, exactly as
// `scene_look` does: the host resolves the node, asks the panel (EVENT_MESH_OP) and reports its answer; with no panel open the
// caller is told so plainly and nothing changes. The edit stays in the panel until the scene is saved or exported.
import { z } from "zod";
import { EVENT_MESH_OP, type MeshOpRequest, type Scope } from "../shared/contract";
import type { SceneDoc } from "../shared/doc";
import { RATIO_MAX, RATIO_MIN } from "../shared/mesh-ops";
import type { ToolDef, ToolResult } from "./mcp";
import { Requests } from "./requests";
import type { SceneApi } from "./types";

export const NO_PANEL_EDIT = "Open the 3D panel to let me edit a mesh: nothing answered, so nothing was changed. (Open it from the panel buttons beside this session, then ask again.)";
/** A simplify of a big mesh takes a while in the panel. */
export const MESH_OP_MS = 60_000;

/** A request without the id and scope the host adds (taken apart per variant: `Omit` of a union would lose the variants). */
export type MeshOpBody = MeshOpRequest extends infer T ? (T extends unknown ? Omit<T, "id" | "scope"> : never) : never;
export type MeshAnswer = { ok: true; note: string } | { ok: false; error: string } | undefined;
export interface MeshDeps {
  read(scope: Scope): Promise<SceneDoc>;
  /** Asks the open panel to do `op` on a node (an id); undefined when no panel answered. */
  meshOp(scope: Scope, op: MeshOpBody): Promise<MeshAnswer>;
}

const ref = { type: "string", minLength: 1, maxLength: 80, description: "A node's id (n1…) or its name when no other node has it." };
const mk = (name: string, title: string, description: string, properties: Record<string, unknown>, required: string[]): ToolDef => ({
  name, title, description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
  annotations: { title, readOnlyHint: false, destructiveHint: false, openWorldHint: false },
});

export const MESH_TOOLS: readonly ToolDef[] = [
  mk("scene_decimate", "Simplify a node's mesh", `Reduce the triangles of a node's mesh(es) to a share of what they have now, keeping the shape (meshoptimizer's simplifier). The 3D panel must be open. A rigged (skinned) or multi-material mesh is left alone and named. The change is held in the panel (the person can undo it there) and goes to a file when the scene is exported or the person saves the mesh.`, {
    node: ref,
    ratio: { type: "number", minimum: RATIO_MIN, maximum: RATIO_MAX, description: `The share of triangles to KEEP, ${RATIO_MIN} to ${RATIO_MAX}: 0.5 halves them, 0.1 keeps a tenth.` },
  }, ["node", "ratio"]),
  mk("scene_paint", "Paint a node's mesh one colour", "Paint every vertex of a node's mesh(es) one colour, as vertex colours that are saved with the mesh (unlike scene_set_material, which tints the material in the scene only). The 3D panel must be open. The person can undo it there.", {
    node: ref,
    color: { type: "string", pattern: "^#[0-9a-fA-F]{6}$", description: "#rrggbb" },
  }, ["node", "color"]),
];

const Ref = z.string().min(1).max(80);
const DecimateArgs = z.object({ node: Ref, ratio: z.number().finite() }).strict();
const PaintArgs = z.object({ node: Ref, color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "a colour is #rrggbb") }).strict();

const say = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const refuse = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

/** True for the tools this file serves. */
export const isMeshTool = (name: string): boolean => MESH_TOOLS.some((t) => t.name === name);

/** Runs a mesh tool for `scope`. */
export async function runMeshTool(name: string, args: unknown, scope: Scope, d: MeshDeps): Promise<ToolResult> {
  const parsed = (name === "scene_decimate" ? DecimateArgs : PaintArgs).safeParse(args ?? {});
  if (!parsed.success) {
    const i = parsed.error.issues[0]!;
    const extra = i.code === "unrecognized_keys" ? `: it has no ${(i as { keys?: string[] }).keys?.join(", ")} argument` : "";
    return refuse(`Not a valid call: ${i.path.length === 0 ? "" : `${i.path.join(".")}: `}${i.message}${extra}.`);
  }
  const a = parsed.data as { node: string; ratio?: number; color?: string };
  if (name === "scene_decimate" && !(a.ratio! >= RATIO_MIN && a.ratio! <= RATIO_MAX)) return refuse(`ratio is the share of triangles to keep, from ${RATIO_MIN} to ${RATIO_MAX} (0.5 halves them), not ${a.ratio}.`);
  const doc = await d.read(scope);
  const hit = doc.nodes.find((x) => x.id === a.node);
  const named = doc.nodes.filter((x) => x.name === a.node);
  const node = hit ?? (named.length === 1 ? named[0] : undefined);
  if (node === undefined) return refuse(named.length > 1 ? `${named.length} nodes are named ${JSON.stringify(a.node)} (${named.map((x) => x.id).join(", ")}): use an id.` : `no node ${JSON.stringify(a.node)} in the scene.`);
  if (node.kind.type === "group") return refuse(`${node.id} is a group: it holds other nodes and has no mesh of its own. Name one of the nodes under it.`);
  const r = await d.meshOp(scope, name === "scene_decimate" ? { op: "decimate", node: node.id, ratio: a.ratio! } : { op: "paint", node: node.id, color: a.color! });
  if (r === undefined) return refuse(NO_PANEL_EDIT);
  if (!r.ok) return refuse(`The panel couldn't do it: ${r.error}.`);
  return say(`${node.id} ${JSON.stringify(node.name)}: ${r.note}`);
}

/** Asks the open panel(s) for one mesh operation and waits for the first answer. */
export async function askMeshOp(requests: Requests, api: Pick<SceneApi, "ui">, scope: Scope, op: MeshOpBody, ms = MESH_OP_MS): Promise<MeshAnswer> {
  const a = await requests.request<{ ok: boolean; note?: unknown; error?: unknown }>(api, EVENT_MESH_OP, { scope, ...op }, ms, (m) => m as { ok: boolean });
  if (a === undefined) return undefined;
  if (a.ok === true) return { ok: true, note: typeof a.note === "string" ? a.note.slice(0, 600) : "done" };
  return { ok: false, error: typeof a.error === "string" ? a.error.slice(0, 300) : "the panel could not do it" };
}
