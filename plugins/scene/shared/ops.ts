// The operations on a scene document. The person (through the panel) and a bot (through the host's tools) change a
// scene only by these, so both get the same rules and the same refusals. `applyOp` is PURE: it never mutates its
// argument, never reads a file, and returns either the new document or one sentence saying why not (a refusal changes
// nothing). A node is addressed by `ref`: its id, or its name when exactly one node has it.
import { z } from "zod";
import {
  DocSchema, Id, MAX_NODES, MAX_PARAM, MaterialSchema, Name, PoseSchema, SHAPE_PARAMS, validateDoc,
  type Kind, type Material, type SceneDoc, type SceneNode, type Vec3,
} from "./doc";

const num = z.number().finite();
const vec = z.tuple([num, num, num]);
const Ref = z.string().min(1).max(80);

const NewKind = z.discriminatedUnion("type", [
  z.object({ type: z.literal("group") }).strict(),
  z.object({ type: z.literal("primitive"), shape: z.enum(Object.keys(SHAPE_PARAMS) as [string, ...string[]]), params: z.record(z.string(), num).optional() }).strict(),
  z.object({ type: z.literal("model"), path: z.string().min(1).max(512), node: z.string().min(1).max(512).optional() }).strict(),
]);

/** A material change: a field set changes it, `null` takes the override off it; `null` for the whole thing takes all
 *  overrides off the node. */
const MaterialPatch = z.object({
  color: z.string().nullable().optional(),
  metalness: num.nullable().optional(),
  roughness: num.nullable().optional(),
  opacity: num.nullable().optional(),
}).strict().nullable();

export const OpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add"), id: Id.optional(), name: Name.optional(), parent: Ref.nullable().optional(), kind: NewKind,
    position: vec.optional(), rotation: vec.optional(), scale: vec.optional(), visible: z.boolean().optional(), material: MaterialSchema.optional(),
  }).strict(),
  z.object({ op: z.literal("remove"), ref: Ref }).strict(),
  z.object({ op: z.literal("rename"), ref: Ref, name: Name }).strict(),
  z.object({
    op: z.literal("transform"), ref: Ref, mode: z.enum(["absolute", "relative"]).optional(),
    position: vec.optional(), rotation: vec.optional(), scale: vec.optional(),
  }).strict(),
  z.object({ op: z.literal("reparent"), ref: Ref, parent: Ref.nullable() }).strict(),
  z.object({ op: z.literal("setVisible"), ref: Ref, visible: z.boolean() }).strict(),
  z.object({ op: z.literal("setMaterial"), ref: Ref, material: MaterialPatch }).strict(),
  // The node now shows the model file at `path` (a mesh the person edited and saved as a new file): its kind becomes a
  // model, its transform, parent, children and material stay. A model's `node` is dropped (the new file holds just the part).
  z.object({ op: z.literal("setModel"), ref: Ref, path: z.string().min(1).max(512) }).strict(),
  z.object({ op: z.literal("clear") }).strict(),
  // The panel's Undo after a remove or a clear: the nodes as they were before, while nothing else has changed since (`rev`).
  z.object({ op: z.literal("restore"), rev: z.number().int(), nodes: DocSchema.shape.nodes }).strict(),
  // A humanoid model's pose (the Pose bar, scene_pose); null puts the model back as its file has it.
  z.object({ op: z.literal("setPose"), ref: Ref, pose: PoseSchema.nullable() }).strict(),
]);
export type Op = z.infer<typeof OpSchema>;

/** What an applied op hands back: the new document, the id it made or touched (an add's), and a note for the caller
 *  (what else changed: the descendants a remove took with it). */
export type OpResult = { doc: SceneDoc; id?: string; note?: string } | { error: string };

const fail = (error: string): { error: string } => ({ error });

// ---- rotation maths: Euler degrees, order XYZ (three.js's default), composed through quaternions ----------------
type Quat = readonly [number, number, number, number]; // x, y, z, w
const RAD = Math.PI / 180;

export function eulerToQuat(e: Vec3): Quat {
  const [c1, c2, c3] = e.map((d) => Math.cos((d * RAD) / 2)) as [number, number, number];
  const [s1, s2, s3] = e.map((d) => Math.sin((d * RAD) / 2)) as [number, number, number];
  return [s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3];
}
const mulQuat = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
export function quatToEuler(q: Quat): Vec3 {
  const [x, y, z, w] = q;
  const m13 = Math.max(-1, Math.min(1, 2 * (x * z + w * y)));
  const ey = Math.asin(m13);
  let ex: number, ez: number;
  if (Math.abs(m13) < 0.9999999) {
    ex = Math.atan2(-2 * (y * z - w * x), 1 - 2 * (x * x + y * y));
    ez = Math.atan2(-2 * (x * y - w * z), 1 - 2 * (y * y + z * z));
  } else {
    ex = Math.atan2(2 * (y * z + w * x), 1 - 2 * (x * x + z * z));
    ez = 0;
  }
  return [ex / RAD, ey / RAD, ez / RAD];
}
/** The rotation `delta` applied after `base`, in the parent's space (both Euler degrees XYZ). */
export function composeRotation(base: Vec3, delta: Vec3): Vec3 {
  // The common case, turning further about the one axis it already turns about, just adds: the angles stay as the
  // person or the bot wrote them (two turns of 90 about y read 180, not an equal turn about the other axes).
  for (let a = 0; a < 3; a++) {
    if ([0, 1, 2].every((i) => i === a || (base[i] === 0 && delta[i] === 0))) return [0, 1, 2].map((i) => (i === a ? base[i]! + delta[i]! : 0)) as unknown as Vec3;
  }
  return quatToEuler(mulQuat(eulerToQuat(delta), eulerToQuat(base)));
}

const round = (n: number, places: number): number => {
  const f = 10 ** places;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
};
const tidyAngle = (v: Vec3): [number, number, number] => v.map((d) => round(d, 4)) as [number, number, number];
const tidyPos = (v: Vec3): [number, number, number] => v.map((d) => round(d, 5)) as [number, number, number];

// ---- finding nodes -----------------------------------------------------------------------------------------------
type Found = { node: SceneNode } | { error: string };
function find(doc: SceneDoc, ref: string): Found {
  const byId = doc.nodes.find((n) => n.id === ref);
  if (byId !== undefined) return { node: byId };
  const byName = doc.nodes.filter((n) => n.name === ref);
  if (byName.length === 1) return { node: byName[0]! };
  if (byName.length > 1) return { error: `${byName.length} nodes are named ${JSON.stringify(ref)} (${byName.map((n) => n.id).join(", ")}): use an id` };
  return { error: `no node ${JSON.stringify(ref)} in the scene` };
}
const descendantsOf = (doc: SceneDoc, id: string): Set<string> => {
  const out = new Set<string>();
  for (let grew = true; grew;) {
    grew = false;
    for (const n of doc.nodes) if (n.parent !== null && !out.has(n.id) && (n.parent === id || out.has(n.parent))) { out.add(n.id); grew = true; }
  }
  return out;
};

// ---- checking what an op brings --------------------------------------------------------------------------------
function primitiveKind(shape: string, given: Record<string, number> | undefined): { kind: Kind } | { error: string } {
  const allowed = SHAPE_PARAMS[shape as keyof typeof SHAPE_PARAMS]!;
  const params: Record<string, number> = { ...allowed };
  for (const [k, v] of Object.entries(given ?? {})) {
    if (!(k in allowed)) return fail(`a ${shape} has no parameter ${JSON.stringify(k)} (it takes ${Object.keys(allowed).join(", ")})`);
    if (!(v > 0 && v <= MAX_PARAM)) return fail(`${shape} ${k} must be above 0 and at most ${MAX_PARAM}, not ${v}`);
    params[k] = v;
  }
  return { kind: { type: "primitive", shape: shape as never, params } };
}
const checkVec = (what: string, v: readonly number[] | undefined, min: number, max: number): string | undefined =>
  v !== undefined && v.some((n) => n < min || n > max) ? `${what} must be between ${min} and ${max}` : undefined;
const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "") || "Model";

function mergeMaterial(current: Material | undefined, patch: z.infer<typeof MaterialPatch>): { material: Material | undefined } | { error: string } {
  if (patch === null) return { material: undefined };
  const next: Record<string, unknown> = { ...current };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (v === null) delete next[k];
    else next[k] = v;
  }
  const checked = MaterialSchema.safeParse(next);
  if (!checked.success) {
    const i = checked.error.issues[0]!;
    return fail(`the material is not valid: ${i.path.join(".")}: ${i.message}`);
  }
  return { material: Object.keys(checked.data).length === 0 ? undefined : checked.data };
}

const withNode = (doc: SceneDoc, node: SceneNode): SceneNode[] => doc.nodes.map((n) => (n.id === node.id ? node : n));
function done(doc: SceneDoc, nodes: SceneNode[], extra: { id?: string; note?: string; next?: number } = {}): OpResult {
  const next: SceneDoc = { v: doc.v, rev: doc.rev + 1, next: extra.next ?? doc.next, nodes };
  const valid = validateDoc(next);
  if ("error" in valid) return valid;
  return { doc: valid.doc, ...(extra.id === undefined ? {} : { id: extra.id }), ...(extra.note === undefined ? {} : { note: extra.note }) };
}

/** Applies one operation. `doc` is not changed; a refusal says why in one sentence. */
export function applyOp(doc: SceneDoc, op: unknown): OpResult {
  const have = DocSchema.safeParse(doc);
  if (!have.success) return fail("the scene it was asked to change is not a valid scene");
  const parsed = OpSchema.safeParse(op);
  if (!parsed.success) {
    const i = parsed.error.issues[0]!;
    return fail(`not a valid operation: ${i.path.join(".") || "(root)"}: ${i.message}`);
  }
  const o = parsed.data;
  switch (o.op) {
    case "clear":
      return done(doc, [], { note: `removed ${doc.nodes.length} node${doc.nodes.length === 1 ? "" : "s"}` });

    case "restore":
      return doc.rev === o.rev ? done(doc, o.nodes) : fail("the scene was changed since, so nothing was undone");

    case "add": {
      if (doc.nodes.length >= MAX_NODES) return fail(`the scene is full: at most ${MAX_NODES} nodes`);
      let parent: string | null = null;
      if (o.parent !== undefined && o.parent !== null) {
        const p = find(doc, o.parent);
        if ("error" in p) return p;
        parent = p.node.id;
      }
      let kind: Kind;
      if (o.kind.type === "primitive") {
        const k = primitiveKind(o.kind.shape, o.kind.params);
        if ("error" in k) return k;
        kind = k.kind;
      } else kind = o.kind;
      const id = o.id ?? `n${doc.next}`;
      if (doc.nodes.some((n) => n.id === id)) return fail(`there is already a node with the id ${id}`);
      const bad = checkVec("scale", o.scale, 1e-6, 1_000_000) ?? checkVec("position", o.position, -1_000_000, 1_000_000);
      if (bad !== undefined) return fail(bad);
      const name = o.name ?? (kind.type === "primitive" ? kind.shape : kind.type === "model" ? baseName(kind.path) : "group");
      const node: SceneNode = {
        id, name, parent, kind,
        position: o.position !== undefined ? tidyPos(o.position) : [0, 0, 0],
        rotation: o.rotation !== undefined ? tidyAngle(o.rotation) : [0, 0, 0],
        scale: o.scale !== undefined ? (o.scale.map((s) => round(s, 6)) as [number, number, number]) : [1, 1, 1],
        visible: o.visible ?? true,
        ...(o.material === undefined ? {} : { material: o.material }),
      };
      const m = /^n(\d+)$/.exec(id);
      const next = Math.max(doc.next, m === null ? 0 : Number(m[1]) + 1);
      return done(doc, [...doc.nodes, node], { id, next });
    }

    case "remove": {
      const f = find(doc, o.ref);
      if ("error" in f) return f;
      const gone = descendantsOf(doc, f.node.id);
      gone.add(f.node.id);
      const note = gone.size > 1 ? `removed ${f.node.id} and its ${gone.size - 1} descendant${gone.size === 2 ? "" : "s"}` : undefined;
      return done(doc, doc.nodes.filter((n) => !gone.has(n.id)), { id: f.node.id, ...(note === undefined ? {} : { note }) });
    }

    case "rename": {
      const f = find(doc, o.ref);
      if ("error" in f) return f;
      return done(doc, withNode(doc, { ...f.node, name: o.name }), { id: f.node.id });
    }

    case "transform": {
      const f = find(doc, o.ref);
      if ("error" in f) return f;
      if (o.position === undefined && o.rotation === undefined && o.scale === undefined) return fail("transform needs a position, a rotation or a scale");
      const relative = o.mode === "relative";
      const n = f.node;
      const bad = checkVec("position", o.position, -1_000_000, 1_000_000);
      if (bad !== undefined) return fail(bad);
      let scale: [number, number, number] = [...n.scale];
      if (o.scale !== undefined) {
        scale = relative ? (n.scale.map((s, i) => round(s * o.scale![i]!, 6)) as [number, number, number]) : (o.scale.map((s) => round(s, 6)) as [number, number, number]);
        if (scale.some((s) => !(s >= 1e-6 && s <= 1_000_000))) return fail("scale must stay between 0.000001 and 1000000 on every axis (never 0 or negative)");
      }
      const moved: SceneNode = {
        ...n,
        position: o.position === undefined ? n.position : tidyPos(relative ? [n.position[0] + o.position[0], n.position[1] + o.position[1], n.position[2] + o.position[2]] : o.position),
        rotation: o.rotation === undefined ? n.rotation : tidyAngle(relative ? composeRotation(n.rotation, o.rotation) : o.rotation),
        scale,
      };
      return done(doc, withNode(doc, moved), { id: n.id });
    }

    case "reparent": {
      const f = find(doc, o.ref);
      if ("error" in f) return f;
      let parent: string | null = null;
      if (o.parent !== null) {
        const p = find(doc, o.parent);
        if ("error" in p) return p;
        if (p.node.id === f.node.id || descendantsOf(doc, f.node.id).has(p.node.id)) return fail(`${f.node.id} can't go under ${p.node.id}: it is that node or one of its descendants`);
        parent = p.node.id;
      }
      return done(doc, withNode(doc, { ...f.node, parent }), { id: f.node.id, note: "its position, rotation and scale are kept as they were, now relative to the new parent" });
    }

    case "setVisible": {
      const f = find(doc, o.ref);
      if ("error" in f) return f;
      return done(doc, withNode(doc, { ...f.node, visible: o.visible }), { id: f.node.id });
    }

    case "setModel": {
      const f = find(doc, o.ref);
      if ("error" in f) return f;
      if (f.node.kind.type === "group") return fail(`${f.node.id} is a group: only a shape or a model can show a file`);
      // Another file: a pose made for the old one's bones goes.
      const { pose: _pose, ...kept } = f.node;
      return done(doc, withNode(doc, { ...kept, kind: { type: "model", path: o.path } }), { id: f.node.id });
    }

    case "setPose": {
      const f = find(doc, o.ref);
      if ("error" in f) return f;
      if (f.node.kind.type !== "model") return fail(`${f.node.id} is ${f.node.kind.type === "group" ? "a group" : "a shape"}: only a model with a humanoid skeleton can be posed`);
      const { pose: _old, ...rest } = f.node;
      return done(doc, withNode(doc, o.pose === null ? rest : { ...rest, pose: o.pose }), { id: f.node.id });
    }

    case "setMaterial": {
      const f = find(doc, o.ref);
      if ("error" in f) return f;
      const m = mergeMaterial(f.node.material, o.material);
      if ("error" in m) return m;
      const { material: _old, ...rest } = f.node;
      return done(doc, withNode(doc, m.material === undefined ? rest : { ...rest, material: m.material }), { id: f.node.id });
    }
  }
}
