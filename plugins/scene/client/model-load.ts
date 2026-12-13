// Model files to three.js objects. A file is read through the plugin API's `files.readBytes` in pieces (one call
// carries at most ~2.2 MB of bytes, and a whole-file read is refused past that), so a file reached by a tree path or
// by a `grant:` token loads the same way. Each format has its loader by extension (shared/formats.ts); the loaders are
// imported when first used.
import { Group, Mesh, MeshStandardMaterial, type BufferGeometry, type Object3D } from "three";
import { modelFormatOf, type ModelFormat } from "../shared/formats";
import { vrmHumanBones } from "../shared/humanoid";

/** The most a model file may be read as. */
export const MAX_MODEL_BYTES = 256 * 1024 * 1024;
const PIECE = 1024 * 1024;

export interface ReadApi {
  stat?(path: string): Promise<{ size?: number } | null>;
  readBytes(path: string, opts?: { offset?: number; length?: number }): Promise<Uint8Array>;
}

export class ModelError extends Error {}

/** The whole file, a piece at a time. */
export async function readFileBytes(files: ReadApi, path: string, limit = MAX_MODEL_BYTES): Promise<Uint8Array> {
  const st = files.stat !== undefined ? await files.stat(path).catch(() => null) : null;
  const size = typeof st?.size === "number" ? st.size : undefined;
  if (size !== undefined && size > limit) throw new ModelError(`the file is ${Math.round(size / 1048576)} MB; the panel opens at most ${Math.round(limit / 1048576)} MB`);
  const pieces: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const piece = await files.readBytes(path, { offset: total, length: PIECE });
    if (piece.length === 0) break;
    pieces.push(piece);
    total += piece.length;
    if (total > limit) throw new ModelError(`the file is bigger than the ${Math.round(limit / 1048576)} MB the panel opens`);
    if (piece.length < PIECE && size === undefined) break;
    if (size !== undefined && total >= size) break;
  }
  if (total === 0) throw new ModelError("the file is empty, or couldn't be read");
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of pieces) { out.set(p, at); at += p.length; }
  return out;
}

const folderOf = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "");
const asBuffer = (b: Uint8Array): ArrayBuffer => (b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? (b.buffer as ArrayBuffer) : (b.slice().buffer as ArrayBuffer));
const text = (b: Uint8Array): string => new TextDecoder().decode(b);

/** A mesh of a loaded geometry, grey unless the file coloured its points. */
function meshOf(geometry: BufferGeometry): Mesh {
  if (geometry.getAttribute("normal") === undefined) geometry.computeVertexNormals();
  const colored = geometry.getAttribute("color") !== undefined;
  return new Mesh(geometry, new MeshStandardMaterial({ color: colored ? 0xffffff : 0xb8b8b8, vertexColors: colored, roughness: 0.7, metalness: 0.1 }));
}

/** What a loader needs of its surroundings: the file's own folder, for a model made of several files. */
export interface ParseContext {
  /** The bytes of a file beside the model, by the path it names, or undefined when there is none to read. */
  readSibling?: (relative: string) => Promise<Uint8Array>;
}

type Parser = (bytes: Uint8Array, ctx: ParseContext) => Promise<Object3D>;

const isExternal = (uri: unknown): uri is string => typeof uri === "string" && uri !== "" && !uri.startsWith("data:");

/** A `.gltf`'s buffers and images, named by relative paths, read and handed to the loader as blob URLs. */
async function gltfWithSiblings(json: string, ctx: ParseContext): Promise<{ json: string; revoke(): void }> {
  const doc = JSON.parse(json) as { buffers?: { uri?: unknown }[]; images?: { uri?: unknown }[] };
  const made: string[] = [];
  const bring = async (item: { uri?: unknown }) => {
    if (!isExternal(item.uri)) return;
    if (ctx.readSibling === undefined) throw new ModelError(`it uses a separate file, ${item.uri}, which isn't reachable from a file you picked`);
    const bytes = await ctx.readSibling(decodeURIComponent(item.uri));
    const url = URL.createObjectURL(new Blob([asBuffer(bytes)]));
    made.push(url);
    item.uri = url;
  };
  for (const b of doc.buffers ?? []) await bring(b);
  for (const i of doc.images ?? []) await bring(i);
  return { json: JSON.stringify(doc), revoke: () => made.forEach((u) => URL.revokeObjectURL(u)) };
}

export const PARSERS: Readonly<Record<string, Parser>> = {
  glb: async (bytes) => {
    const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
    return (await new GLTFLoader().parseAsync(asBuffer(bytes), "")).scene;
  },
  gltf: async (bytes, ctx) => {
    const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
    const prepared = await gltfWithSiblings(text(bytes), ctx);
    try {
      return (await new GLTFLoader().parseAsync(prepared.json, "")).scene;
    } finally {
      prepared.revoke();
    }
  },
  vrm: async (bytes) => {
    const [{ GLTFLoader }, { VRMLoaderPlugin, VRMUtils }] = await Promise.all([import("three/examples/jsm/loaders/GLTFLoader.js"), import("@pixiv/three-vrm")]);
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));
    const gltf = await loader.parseAsync(asBuffer(bytes), "");
    const vrm = gltf.userData.vrm as Parameters<typeof VRMUtils.rotateVRM0>[0] | undefined;
    if (vrm === undefined) throw new ModelError("the file has no VRM avatar in it");
    VRMUtils.rotateVRM0(vrm);
    // The avatar's own humanoid list (role -> node name), for posing (shared/pose-rig.ts): it names the bones whatever they are called.
    vrm.scene.userData.mossHumanoid = vrmHumanBones(gltf.parser.json);
    return vrm.scene;
  },
  obj: async (bytes) => {
    const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
    return new OBJLoader().parse(text(bytes));
  },
  stl: async (bytes) => {
    const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
    const g = new Group();
    g.add(meshOf(new STLLoader().parse(asBuffer(bytes))));
    return g;
  },
  ply: async (bytes) => {
    const { PLYLoader } = await import("three/examples/jsm/loaders/PLYLoader.js");
    const g = new Group();
    g.add(meshOf(new PLYLoader().parse(asBuffer(bytes))));
    return g;
  },
  fbx: async (bytes) => {
    const { FBXLoader } = await import("three/examples/jsm/loaders/FBXLoader.js");
    return new FBXLoader().parse(asBuffer(bytes), "");
  },
  usdz: async (bytes) => {
    const { USDZLoader } = await import("three/examples/jsm/loaders/USDZLoader.js");
    return new USDZLoader().parse(asBuffer(bytes)) as Object3D;
  },
};

/** What a file is, by its first bytes: a picked file's `grant:` token names no extension. A binary STL has no mark of its
 *  own, but its size is 84 + 50 bytes a triangle. */
export function sniffFormat(bytes: Uint8Array): ModelFormat | undefined {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 64));
  const ext = head.startsWith("glTF") ? "glb"
    : head.startsWith("ply") ? "ply"
    : head.startsWith("Kaydara FBX") ? "fbx"
    : head.startsWith("PK\u0003\u0004") ? "usdz"
    : head.trimStart().startsWith("{") ? "gltf"
    : head.startsWith("solid") ? "stl"
    : bytes.length >= 84 && bytes.length === 84 + 50 * new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true) ? "stl"
    : /^(#|v |o |g |mtllib|vn |f )/.test(head.trimStart()) ? "obj"
    : undefined;
  return ext === undefined ? undefined : modelFormatOf(`x.${ext}`);
}

/** The loader's format for a file: its extension's, else what its bytes say. */
export const formatOf = (path: string, bytes: Uint8Array): ModelFormat | undefined => modelFormatOf(path) ?? sniffFormat(bytes);

/** Parses a model file's bytes, by the extension of `path`. Throws a `ModelError` with a sentence for a person. */
export async function parseModel(path: string, bytes: Uint8Array, ctx: ParseContext = {}): Promise<Object3D> {
  const format = formatOf(path, bytes);
  const parse = format === undefined ? undefined : PARSERS[format.ext];
  if (parse === undefined) throw new ModelError("it isn't a 3D model file type the panel opens");
  try {
    const object = await parse(bytes, ctx);
    // A rest pose kept by posing (shared/pose-rig.ts) rides into a written file as glTF extras: the file's own pose is its rest now.
    object.traverse((o) => { delete o.userData.mossRest; });
    return object;
  } catch (e) {
    throw e instanceof ModelError ? e : new ModelError(e instanceof Error && e.message !== "" ? e.message : "the file couldn't be read as a model");
  }
}

/** Reads and parses a model by its path (a tree path, or a `grant:` token). A path in a folder can bring the files it
 *  names beside it; a token reaches only its own file. */
export async function loadModel(files: ReadApi, path: string): Promise<Object3D> {
  const bytes = await readFileBytes(files, path);
  const folder = path.startsWith("grant:") ? undefined : folderOf(path);
  return parseModel(path, bytes, folder === undefined ? {} : { readSibling: (rel) => readFileBytes(files, folder + rel) });
}
