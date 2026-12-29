// The scene document as three.js objects, with no renderer: `SceneGraph` keeps one object per node and, given a new
// document, changes only what differs. A node whose kind (and, for a model, its path and node) is unchanged keeps its
// object, so a model is never loaded or built again for a move, a rename or a colour; a model loads once per path and
// each node holds a clone of it. Tests drive it with three's own objects; the view (view.ts) adds the GPU.
import {
  BoxGeometry, CapsuleGeometry, ConeGeometry, CylinderGeometry, DoubleSide, Group, Mesh, MeshStandardMaterial, Object3D,
  PlaneGeometry, SphereGeometry, TorusGeometry, type BufferGeometry, type Material as ThreeMaterial,
} from "three";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import type { Material, SceneDoc, SceneNode } from "../shared/doc";
import { applyDocPose } from "../shared/pose-rig";

const RAD = Math.PI / 180;
export const ORIGINAL = "originalMaterial";
export const OWN = "ownMaterial";

export interface GraphHooks {
  /** Loads a model's objects (read and parse); the graph keeps what it returns and clones it for each node. */
  loadModel(path: string): Promise<Object3D>;
  /** A model finished loading (`error` when it did not, or when its node path was not in it). */
  modelLoaded?(path: string, source: Object3D | undefined, error?: string): void;
  /** Something drawn changed: the view draws again. */
  changed(): void;
}

interface Entry {
  object: Object3D;
  /** What the object was built from: when it changes the object is built again. */
  signature: string;
  /** The node as last applied, so an unchanged node costs nothing. */
  applied: string;
  /** Set while a model is still loading. */
  loading: boolean;
  /** A model node's file path. */
  path?: string;
  /** A model node's copy of its file, once loaded (the node's own child nodes sit beside it). */
  model?: Object3D;
}

export const signatureOf = (n: SceneNode): string => (n.kind.type === "model" ? `model:${n.kind.path}:${n.kind.node ?? ""}` : JSON.stringify(n.kind));

function geometryFor(kind: Extract<SceneNode["kind"], { type: "primitive" }>): BufferGeometry {
  const p = kind.params;
  const g = (k: string, d: number): number => p[k] ?? d;
  switch (kind.shape) {
    case "box": return new BoxGeometry(g("width", 1), g("height", 1), g("depth", 1));
    case "sphere": return new SphereGeometry(g("radius", 0.5), 32, 16);
    case "cylinder": return new CylinderGeometry(g("radius", 0.5), g("radius", 0.5), g("height", 1), 32);
    case "cone": return new ConeGeometry(g("radius", 0.5), g("height", 1), 32);
    case "torus": return new TorusGeometry(g("radius", 0.5), g("tube", 0.15), 16, 48);
    case "plane": return new PlaneGeometry(g("width", 1), g("height", 1));
    case "capsule": return new CapsuleGeometry(g("radius", 0.25), g("length", 0.5), 8, 24);
  }
}

/** A VRM's spring-bone colliders (three-vrm's `VRMSpringBoneCollider`) take their shape in the constructor, so the copy three's
 *  `clone` makes has none, and its `updateWorldMatrix` then reads `shape.offset` of nothing: measuring the copy (the selection
 *  outline, Fit to view) threw, and the panel stopped. The copy keeps the same hierarchy as its source, so the shapes are carried
 *  over pairwise; a shape holds only its size and offset, so sharing it is safe. */
export function keepColliderShapes<T extends Object3D>(source: Object3D, copy: T): T {
  const walk = (a: Object3D, b: Object3D): void => {
    const from = a as Object3D & { shape?: unknown };
    const to = b as Object3D & { shape?: unknown };
    if (from.shape !== undefined && to.shape === undefined && b.constructor === a.constructor) to.shape = from.shape;
    for (let i = 0; i < Math.min(a.children.length, b.children.length); i++) walk(a.children[i]!, b.children[i]!);
  };
  walk(source, copy);
  return copy;
}

/** The object a name path (`A/B/C`, each a child's name) leads to inside `root`, or undefined. */
export function findNodePath(root: Object3D, path: string): Object3D | undefined {
  let at: Object3D | undefined = root;
  for (const name of path.split("/").filter((s) => s !== "")) {
    at = at.children.find((c) => c.name === name) ?? at.getObjectByName(name);
    if (at === undefined) return undefined;
  }
  return at;
}

/** Changes the colour, metalness, roughness and opacity of every mesh under `root`, on materials of its own (a
 *  model's materials are shared with its other clones, so each is copied first); `undefined` puts the originals back. */
export function applyMaterial(root: Object3D, m: Material | undefined): void {
  const one = (mesh: Mesh): void => {
    mesh.userData[ORIGINAL] ??= mesh.material;
    const original = mesh.userData[ORIGINAL] as ThreeMaterial | ThreeMaterial[];
    const own = mesh.userData[OWN] as ThreeMaterial[] | undefined;
    own?.forEach((x) => x.dispose());
    delete mesh.userData[OWN];
    if (m === undefined) {
      mesh.material = original;
      return;
    }
    const copies = (Array.isArray(original) ? original : [original]).map((src) => {
      const c = src.clone() as ThreeMaterial & { color?: { set(v: string): void }; metalness?: number; roughness?: number };
      if (m.color !== undefined && c.color !== undefined) c.color.set(m.color);
      if (m.metalness !== undefined && "metalness" in c) c.metalness = m.metalness;
      if (m.roughness !== undefined && "roughness" in c) c.roughness = m.roughness;
      if (m.opacity !== undefined) {
        c.opacity = m.opacity;
        c.transparent = m.opacity < 1;
      }
      return c;
    });
    mesh.userData[OWN] = copies;
    mesh.material = Array.isArray(original) ? copies : copies[0]!;
  };
  // Only this node's own meshes: another node under it (its child in the document) has its own material.
  const visit = (o: Object3D, top: boolean): void => {
    if (!top && o.userData.nodeId !== undefined) return;
    if ((o as Mesh).isMesh === true) one(o as Mesh);
    for (const c of o.children) visit(c, false);
  };
  visit(root, true);
}

function disposeObject(root: Object3D, geometry: boolean): void {
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (mesh.isMesh !== true) return;
    if (geometry) mesh.geometry?.dispose();
    (mesh.userData[OWN] as ThreeMaterial[] | undefined)?.forEach((x) => x.dispose());
    if (geometry) {
      const original = mesh.userData[ORIGINAL] ?? mesh.material;
      (Array.isArray(original) ? original : [original]).forEach((x: ThreeMaterial) => x.dispose());
    }
  });
}

export class SceneGraph {
  /** What the scene shows and exports: one object per node, under it. */
  readonly root = new Group();
  private readonly entries = new Map<string, Entry>();
  private readonly sources = new Map<string, Promise<Object3D>>();
  /** The parsed models that finished loading, by path. */
  private readonly loaded = new Map<string, Object3D>();
  private disposed = false;
  private doc: SceneDoc | undefined;

  constructor(private readonly hooks: GraphHooks) {
    this.root.name = "scene";
  }

  objectOf(id: string): Object3D | undefined {
    return this.entries.get(id)?.object;
  }

  /** The model node whose pose handle is being dragged (the Pose bar): a document change doesn't put its pose back meanwhile. */
  private heldPose: string | undefined;
  holdPose(id: string | undefined): void {
    this.heldPose = id;
  }

  /** A model node's loaded copy of its file (what is posed or rigged), or undefined while it loads or for a shape. */
  modelOf(id: string): Object3D | undefined {
    return this.entries.get(id)?.model;
  }

  /** How many models are still loading. */
  get loading(): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.loading) n++;
    return n;
  }

  /** The names of the models that are to be seen and aren't there: their file couldn't be loaded, or lacks the part they name. */
  get notLoaded(): string[] {
    const shown = (o: Object3D | null): boolean => o === null || (o.visible && shown(o.parent));
    return [...this.entries.values()].filter((e) => e.path !== undefined && !e.loading && e.model === undefined && shown(e.object)).map((e) => e.object.name);
  }

  /** Whether a file of `format` has anything to hold: shapes, and in glTF a model's lights and cameras too. */
  drawn(format: string): boolean {
    const kinds = ["isMesh", "isPoints", "isLine", ...(format === "glb" || format === "gltf" ? ["isLight", "isCamera"] : [])];
    let any = false;
    this.root.traverseVisible((o) => { any ||= kinds.some((k) => (o as unknown as Record<string, unknown>)[k] === true); });
    return any;
  }

  /** The node id an object, or one of its ancestors under the root, stands for. */
  nodeIdOf(object: Object3D | null): string | undefined {
    for (let at = object; at !== null && at !== this.root; at = at.parent) if (typeof at.userData.nodeId === "string") return at.userData.nodeId;
    return undefined;
  }

  /** Brings the objects to the document. `keepTransform` is a node being dragged: its object is left where the hand has it. */
  apply(doc: SceneDoc, opts: { keepTransform?: string } = {}): void {
    if (this.disposed) return;
    this.doc = doc;
    const ids = new Set(doc.nodes.map((n) => n.id));
    for (const [id, e] of [...this.entries]) {
      if (!ids.has(id)) this.drop(id, e);
    }
    // Build what is new or changed, then attach, so a child may come before its parent in the list.
    for (const n of doc.nodes) {
      const signature = signatureOf(n);
      let e = this.entries.get(n.id);
      if (e !== undefined && e.signature !== signature) {
        this.drop(n.id, e);
        e = undefined;
      }
      if (e === undefined) {
        e = this.build(n, signature);
        this.entries.set(n.id, e);
      }
    }
    for (const n of doc.nodes) {
      const e = this.entries.get(n.id)!;
      const wantParent = n.parent === null ? this.root : this.entries.get(n.parent)!.object;
      if (e.object.parent !== wantParent) wantParent.add(e.object);
      const applied = JSON.stringify(n);
      const dragging = opts.keepTransform === n.id;
      if (e.applied === applied && !dragging) continue;
      if (!dragging) {
        e.object.position.set(...n.position);
        e.object.rotation.set(n.rotation[0] * RAD, n.rotation[1] * RAD, n.rotation[2] * RAD, "XYZ");
        e.object.scale.set(...n.scale);
      }
      e.object.name = n.name;
      e.object.visible = n.visible;
      applyMaterial(e.object, n.material);
      // A figure whose pose handle is held keeps the pose being dragged; the document's comes back at the next change after release.
      const held = this.heldPose === n.id;
      if (e.model !== undefined && !held) applyDocPose(e.model, n.pose);
      e.applied = dragging || held ? "" : applied;
    }
    this.sweep();
    this.hooks.changed();
  }

  private build(n: SceneNode, signature: string): Entry {
    let object: Object3D;
    if (n.kind.type === "primitive") {
      const material = new MeshStandardMaterial({ color: 0xb8b8b8, roughness: 0.6, metalness: 0.05, ...(n.kind.shape === "plane" ? { side: DoubleSide } : {}) });
      object = new Mesh(geometryFor(n.kind), material);
    } else object = new Group();
    object.userData.nodeId = n.id;
    const entry: Entry = { object, signature, applied: "", loading: false };
    if (n.kind.type === "model") {
      entry.loading = true;
      entry.path = n.kind.path;
      void this.fill(entry, n.id, n.kind.path, n.kind.node);
    }
    return entry;
  }

  /** The parsed model at `path`, loaded once however many nodes ask. Its load is reported once, here, whoever asked
   *  and whether or not they are still in the scene when it ends. */
  private source(path: string): Promise<Object3D> {
    const cached = this.sources.get(path);
    if (cached !== undefined) return cached;
    const made = this.hooks.loadModel(path).then(
      (source) => {
        if (this.disposed) {
          disposeObject(source, true);
          return source;
        }
        this.loaded.set(path, source);
        this.hooks.modelLoaded?.(path, source);
        return source;
      },
      (e: unknown) => {
        this.sources.delete(path);
        if (!this.disposed) this.hooks.modelLoaded?.(path, undefined, e instanceof Error ? e.message : String(e));
        throw e;
      },
    );
    this.sources.set(path, made);
    return made;
  }

  /** Frees each loaded model no node uses any more. */
  private sweep(): void {
    for (const [path, object] of [...this.loaded]) {
      if ([...this.entries.values()].some((e) => e.path === path)) continue;
      disposeObject(object, true);
      this.loaded.delete(path);
      this.sources.delete(path);
    }
  }

  private async fill(entry: Entry, id: string, path: string, node: string | undefined): Promise<void> {
    try {
      const source = await this.source(path);
      if (this.disposed) return;
      if (this.entries.get(id) !== entry) {
        this.sweep();
        return;
      }
      const target = node === undefined ? source : findNodePath(source, node);
      if (target === undefined) {
        this.hooks.modelLoaded?.(path, source, `the file has no node ${JSON.stringify(node)}`);
        entry.loading = false;
        this.hooks.changed();
        return;
      }
      const copy = keepColliderShapes(target, cloneSkinned(target));
      // The node keeps its own place: the copy sits at the holder's origin whatever it had inside the file.
      if (node !== undefined) copy.position.set(0, 0, 0), copy.rotation.set(0, 0, 0), copy.scale.set(1, 1, 1);
      entry.object.add(copy);
      entry.model = copy;
      entry.loading = false;
      entry.applied = "";
      const n = this.doc?.nodes.find((x) => x.id === id);
      if (n !== undefined) applyMaterial(entry.object, n.material);
      if (n !== undefined) applyDocPose(copy, n.pose);
      this.hooks.changed();
    } catch {
      // Reported once by `source`.
      entry.loading = false;
      this.hooks.changed();
    }
  }

  private drop(id: string, e: Entry): void {
    e.object.removeFromParent();
    // Its child nodes' objects go back under the root (`apply` attaches them to their parents again) before anything
    // is freed. A model's clone shares geometry and materials with the source (freed with the graph), so only a
    // primitive frees its own.
    for (const c of [...e.object.children]) if (c.userData.nodeId !== undefined) this.root.add(c);
    if (e.signature.startsWith("model:")) {
      e.object.traverse((o) => { if ((o as Mesh).isMesh === true) ((o as Mesh).userData[OWN] as ThreeMaterial[] | undefined)?.forEach((x) => x.dispose()); });
    } else disposeObject(e.object, true);
    this.entries.delete(id);
  }

  dispose(): void {
    this.disposed = true;
    for (const [id, e] of [...this.entries]) this.drop(id, e);
    this.loaded.forEach((o) => disposeObject(o, true));
    this.loaded.clear();
    this.sources.clear();
  }
}

/** The transform an object has, as the document stores it: position, rotation in degrees (XYZ), scale. */
export function transformOf(o: Object3D): { position: [number, number, number]; rotation: [number, number, number]; scale: [number, number, number] } {
  const r = (n: number, places: number) => { const f = 10 ** places; const v = Math.round(n * f) / f; return Object.is(v, -0) ? 0 : v; };
  return {
    position: [r(o.position.x, 5), r(o.position.y, 5), r(o.position.z, 5)],
    rotation: [r(o.rotation.x / RAD, 4), r(o.rotation.y / RAD, 4), r(o.rotation.z / RAD, 4)],
    scale: [r(o.scale.x, 6), r(o.scale.y, 6), r(o.scale.z, 6)],
  };
}
