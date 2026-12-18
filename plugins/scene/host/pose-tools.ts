// The bot's rigging and posing tools (`scene_rig`, `scene_pose`, `scene_pose_reset`): like the mesh tools they act through the open
// panel, which holds the model's objects and runs the solver; with no panel open the caller is told so plainly and nothing changes.
import { z } from "zod";
import type { Scope } from "../shared/contract";
import type { ToolDef, ToolResult } from "./mcp";
import type { MeshDeps } from "./mesh-tools";

export const NO_PANEL_POSE = "Open the 3D panel to let me rig or pose a figure: nothing answered, so nothing was changed. (Open it from the panel buttons beside this session, then ask again.)";

const EFFECTORS = ["leftHand", "rightHand", "leftFoot", "rightFoot", "head", "hips"] as const;
const ref = { type: "string", minLength: 1, maxLength: 80, description: "A model node's id (n1…) or its name when no other node has it." };
const point = { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "[x, y, z] in the scene, metres (+Y up)." };
const mk = (name: string, title: string, description: string, properties: Record<string, unknown>): ToolDef => ({
  name, title, description,
  inputSchema: { type: "object", properties, required: ["node"], additionalProperties: false },
  annotations: { title, readOnlyHint: false, destructiveHint: false, openWorldHint: false },
});
const byEffector = (value: Record<string, unknown>, description: string) => ({
  type: "object", properties: Object.fromEntries(EFFECTORS.map((e) => [e, value])), additionalProperties: false, description,
});

export const POSE_TOOLS: readonly ToolDef[] = [
  mk("scene_rig", "Rig a humanoid mesh", "Give a model node that is one unrigged humanoid mesh (standing, +Y up, facing +Z, arms held out to the sides) a skeleton of the humanoid bones and automatic skin weights, so it can be posed. The 3D panel must be open. The rigged model is saved as a new glTF file beside the scene and the node shows it.", { node: ref }),
  mk("scene_pose", "Pose a humanoid", "Pose a model node that has a humanoid skeleton (a VRM, a Mixamo or similar rig, or one made by scene_rig) by full-body IK: move its hands, feet, head or hips to points, hold others where they are, keep its weight over its feet (balance), or let it settle under gravity onto the ground. Joint limits keep the pose natural; a point out of reach straightens the limb toward it and says how far it fell short. The 3D panel must be open. The pose is saved in the scene.", {
    node: ref,
    targets: byEffector(point, "Where to move each of leftHand, rightHand, leftFoot, rightFoot, head, hips."),
    pins: byEffector({ type: "boolean" }, "Effectors to hold where they are now (true), e.g. both feet while a hand moves."),
    balance: { type: "boolean", description: "Move the hips so the centre of mass stays over the feet that are on the ground." },
    settle: { type: "boolean", description: "Let free arms and legs hang under gravity and bring the body down onto its feet on the ground (y = 0)." },
  }),
  mk("scene_pose_reset", "Put a figure back in its rest pose", "Take the pose off a model node: it stands as its file has it. The 3D panel must be open.", { node: ref }),
];

/** True for the tools this file serves. */
export const isPoseTool = (name: string): boolean => POSE_TOOLS.some((t) => t.name === name);

const Ref = z.string().min(1).max(80);
const Num = z.number().finite().min(-1_000_000).max(1_000_000);
const Point = z.tuple([Num, Num, Num]);
const NodeArgs = z.object({ node: Ref }).strict();
const PoseArgs = z.object({
  node: Ref,
  targets: z.object(Object.fromEntries(EFFECTORS.map((e) => [e, Point.optional()])) as Record<(typeof EFFECTORS)[number], z.ZodOptional<typeof Point>>).strict().optional(),
  pins: z.object(Object.fromEntries(EFFECTORS.map((e) => [e, z.boolean().optional()])) as Record<(typeof EFFECTORS)[number], z.ZodOptional<z.ZodBoolean>>).strict().optional(),
  balance: z.boolean().optional(),
  settle: z.boolean().optional(),
}).strict();

const say = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const refuse = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

/** Runs a pose tool for `scope`. */
export async function runPoseTool(name: string, args: unknown, scope: Scope, d: MeshDeps): Promise<ToolResult> {
  const parsed = (name === "scene_pose" ? PoseArgs : NodeArgs).safeParse(args ?? {});
  if (!parsed.success) {
    const i = parsed.error.issues[0]!;
    const extra = i.code === "unrecognized_keys" ? `: it has no ${(i as { keys?: string[] }).keys?.join(", ")} argument` : "";
    return refuse(`Not a valid call: ${i.path.length === 0 ? "" : `${i.path.join(".")}: `}${i.message}${extra}.`);
  }
  const a = parsed.data as z.infer<typeof PoseArgs>;
  const targets = Object.fromEntries(Object.entries(a.targets ?? {}).filter(([, v]) => v !== undefined)) as Record<string, [number, number, number]>;
  const pins = Object.fromEntries(Object.entries(a.pins ?? {}).filter(([, v]) => v !== undefined)) as Record<string, boolean>;
  if (name === "scene_pose" && Object.keys(targets).length === 0 && a.settle !== true && a.balance !== true) {
    return refuse("Say what to do: targets (where hands, feet, head or hips go), balance: true, or settle: true.");
  }
  const doc = await d.read(scope);
  const hit = doc.nodes.find((x) => x.id === a.node);
  const named = doc.nodes.filter((x) => x.name === a.node);
  const node = hit ?? (named.length === 1 ? named[0] : undefined);
  if (node === undefined) return refuse(named.length > 1 ? `${named.length} nodes are named ${JSON.stringify(a.node)} (${named.map((x) => x.id).join(", ")}): use an id.` : `no node ${JSON.stringify(a.node)} in the scene.`);
  if (node.kind.type === "group") return refuse(`${node.id} is a group: it holds other nodes. Name the model node of the figure.`);
  if (node.kind.type !== "model") return refuse(`${node.id} is a ${node.kind.shape}, not a figure: only a model node can be rigged or posed.`);
  const op = name === "scene_rig" ? { op: "rig" as const, node: node.id }
    : name === "scene_pose_reset" ? { op: "poseReset" as const, node: node.id }
    : {
      op: "pose" as const, node: node.id,
      ...(Object.keys(targets).length > 0 ? { targets } : {}),
      ...(Object.keys(pins).length > 0 ? { pins } : {}),
      ...(a.balance !== undefined ? { balance: a.balance } : {}),
      ...(a.settle !== undefined ? { settle: a.settle } : {}),
    };
  const r = await d.meshOp(scope, op);
  if (r === undefined) return refuse(NO_PANEL_POSE);
  if (!r.ok) return refuse(`The panel couldn't do it: ${r.error}.`);
  return say(`${node.id} ${JSON.stringify(node.name)}: ${r.note}`);
}
