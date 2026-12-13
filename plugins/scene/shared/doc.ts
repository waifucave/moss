// The scene document: what one session's 3D scene IS, as data. It lives in `storage.synced` (one JSON value per
// session, see contract.ts), so it is small by rule: the document never holds geometry, textures or file bytes, only
// references (a model is a file path plus an optional node path inside that file). Both halves read it: the panel
// draws it and the host's bot tools edit it, through the pure operations in ops.ts.
//
// Decisions the two lanes build on:
//  * Rotation is Euler angles in DEGREES, order XYZ (the order three.js uses by default). A bot writes "rotate 90
//    about y" far more reliably than a quaternion, and the person reads it in the panel's fields as it is. Relative
//    rotations are composed through quaternions in ops.ts, so gimbal trouble only shows in the numbers read back.
//  * Nodes are a flat array in sibling order (parent = another node's id, or null for the top level), not a nested
//    tree: ids stay stable under a reparent and a patch touches one entry.
//  * The selection is NOT in the document: it is the panel's own state (a bot selecting would fight the person).
//  * Units are metres, +Y up, as in glTF.
//
// Limits (the synced store holds 1 MB of JSON for the WHOLE plugin, all sessions together: SYNCED_STORE_LIMIT_BYTES in
// packages/plugin-sdk/src/api/plugin-api.ts:29, enforced in packages/core/src/plugin-host/api/storage.ts:122; a
// `ui.send` value and a component's call carry at most 64 KiB: daemon-host.ts:207 and plugin-host/ui.ts:162). So one
// document is held to MAX_DOC_BYTES (56 KiB, which fits a `ui.send` with its envelope) and MAX_NODES nodes; the host
// prunes old sessions' documents when the store as a whole is full (3D-2's part).
import { z } from "zod";

export const DOC_VERSION = 1 as const;
/** At most this many serialized UTF-8 bytes per document. */
export const MAX_DOC_BYTES = 56 * 1024;
export const MAX_NODES = 200;
export const MAX_NAME = 80;
export const MAX_PATH = 512;
export const MAX_COORD = 1_000_000;

export const SHAPES = ["box", "sphere", "cylinder", "cone", "torus", "plane", "capsule"] as const;
export type Shape = (typeof SHAPES)[number];

/** The parameters each primitive takes, in metres, with their defaults (a missing one takes it). */
export const SHAPE_PARAMS: Readonly<Record<Shape, Readonly<Record<string, number>>>> = {
  box: { width: 1, height: 1, depth: 1 },
  sphere: { radius: 0.5 },
  cylinder: { radius: 0.5, height: 1 },
  cone: { radius: 0.5, height: 1 },
  torus: { radius: 0.5, tube: 0.15 },
  plane: { width: 1, height: 1 },
  capsule: { radius: 0.25, length: 0.5 },
};
export const MAX_PARAM = 10_000;

export type Vec3 = readonly [number, number, number];

const num = z.number().finite();
const coord = num.min(-MAX_COORD).max(MAX_COORD);
const vec3 = z.tuple([coord, coord, coord]);
const factor = num.min(1e-6).max(MAX_COORD);
const scale3 = z.tuple([factor, factor, factor]);
const degrees = num.min(-36000).max(36000);
const angle = z.tuple([degrees, degrees, degrees]);

export const Id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/, "an id is lower-case letters, digits, - and _ (at most 32)");
export const Name = z.string().min(1).max(MAX_NAME);
const Color = z.string().regex(/^#[0-9a-fA-F]{6}$/, "a colour is #rrggbb");
const Unit = num.min(0).max(1);

/** A small material override on one node; a field left out keeps the model's own (or the default grey). */
export const MaterialSchema = z.object({
  color: Color.optional(),
  metalness: Unit.optional(),
  roughness: Unit.optional(),
  opacity: Unit.optional(),
}).strict();
export type Material = z.infer<typeof MaterialSchema>;

/** The most bones a pose keeps, and the longest bone name. */
export const MAX_POSE_BONES = 128;
export const MAX_BONE_NAME = 64;
const quatPart = num.min(-1.001).max(1.001);
/** A pose on a model node: the rotation of each bone it moved (by the bone's name, a quaternion x, y, z, w in the bone's parent's
 *  space) and the hips bone's position in its parent's space. Kept small: only bones away from rest, rounded. */
export const PoseSchema = z.object({
  bones: z.record(z.string().min(1).max(MAX_BONE_NAME), z.tuple([quatPart, quatPart, quatPart, quatPart]))
    .refine((b) => Object.keys(b).length <= MAX_POSE_BONES, `a pose keeps at most ${MAX_POSE_BONES} bones`)
    .refine((b) => Object.values(b).every((q) => Math.hypot(...q) > 0.5), "a bone's rotation is a unit quaternion"),
  hips: vec3.optional(),
}).strict();
export type DocPose = { bones: Record<string, [number, number, number, number]>; hips?: [number, number, number] };

const PathText = z.string().min(1).max(MAX_PATH);

export const KindSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("group") }).strict(),
  z.object({ type: z.literal("primitive"), shape: z.enum(SHAPES), params: z.record(z.string(), num.gt(0).max(MAX_PARAM)) }).strict(),
  // A model from a file: its tree path (`home/<Computer>/…`), and optionally the path of one node inside that file
  // (names joined with `/`, as the model's own scene graph names them).
  z.object({ type: z.literal("model"), path: PathText, node: PathText.optional() }).strict(),
]);
export type Kind = z.infer<typeof KindSchema>;

export const NodeSchema = z.object({
  id: Id,
  name: Name,
  parent: Id.nullable(),
  kind: KindSchema,
  position: vec3,
  /** Euler degrees, order XYZ. */
  rotation: angle,
  scale: scale3,
  visible: z.boolean(),
  material: MaterialSchema.optional(),
  /** A model node's pose (a humanoid's bones turned from rest); none: the model as its file has it. */
  pose: PoseSchema.optional(),
}).strict();
export type SceneNode = z.infer<typeof NodeSchema>;

export const DocSchema = z.object({
  v: z.literal(DOC_VERSION),
  /** Counts every change: a panel that holds an older one knows to reload. */
  rev: z.number().int().min(0),
  /** The number the next generated id ("n<next>") takes; never reused after a remove. */
  next: z.number().int().min(1),
  nodes: z.array(NodeSchema).max(MAX_NODES),
}).strict();
export type SceneDoc = z.infer<typeof DocSchema>;

export function emptyDoc(): SceneDoc {
  return { v: DOC_VERSION, rev: 0, next: 1, nodes: [] };
}

export const docBytes = (doc: unknown): number => new TextEncoder().encode(JSON.stringify(doc)).length;

/** `{ doc }` for a good document, else `{ error }` saying the first thing wrong, in a sentence. Checks the shape, the
 *  size, unique ids, that every parent exists, no cycle, and that each primitive's parameters are its shape's. */
export function validateDoc(value: unknown): { doc: SceneDoc } | { error: string } {
  const parsed = DocSchema.safeParse(value);
  if (!parsed.success) {
    const i = parsed.error.issues[0]!;
    return { error: `the scene is not valid: ${i.path.join(".") || "(root)"}: ${i.message}` };
  }
  const doc = parsed.data;
  const bytes = docBytes(doc);
  if (bytes > MAX_DOC_BYTES) return { error: `the scene is too big: ${bytes} bytes, at most ${MAX_DOC_BYTES}` };
  const byId = new Map<string, SceneNode>();
  for (const n of doc.nodes) {
    if (byId.has(n.id)) return { error: `two nodes have the id ${n.id}` };
    byId.set(n.id, n);
    if (n.kind.type === "primitive") {
      const allowed = SHAPE_PARAMS[n.kind.shape];
      for (const k of Object.keys(n.kind.params)) if (!(k in allowed)) return { error: `${n.id}: a ${n.kind.shape} has no parameter ${k} (it takes ${Object.keys(allowed).join(", ")})` };
    }
  }
  for (const n of doc.nodes) {
    if (n.parent === null) continue;
    if (!byId.has(n.parent)) return { error: `${n.id}: its parent ${n.parent} is not in the scene` };
    let at: string | null = n.parent;
    for (let hops = 0; at !== null; hops++) {
      if (at === n.id || hops > doc.nodes.length) return { error: `${n.id} is its own ancestor` };
      at = byId.get(at)!.parent;
    }
  }
  return { doc };
}
