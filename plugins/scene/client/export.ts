// The scene as a file: the objects of the graph written by three.js's own exporters.
import type { Object3D } from "three";
import { MODEL_FORMATS } from "../shared/formats";

export const EXPORT_FORMATS = MODEL_FORMATS.filter((f) => f.exports);

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const bytesOf = (v: ArrayBuffer | ArrayBufferView | string): Uint8Array =>
  typeof v === "string" ? enc(v) : v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);

/** The bytes of `root` in format `ext` (one of EXPORT_FORMATS). Only what is visible is written (the exporters' own rule
 *  for glTF and STL). Throws a sentence for a format that can't be written. */
export async function exportObject(root: Object3D, ext: string): Promise<Uint8Array> {
  root.updateMatrixWorld(true);
  switch (ext) {
    case "glb":
    case "gltf": {
      const { GLTFExporter } = await import("three/examples/jsm/exporters/GLTFExporter.js");
      const out = await new GLTFExporter().parseAsync(root, { binary: ext === "glb", onlyVisible: true });
      return out instanceof ArrayBuffer ? new Uint8Array(out) : enc(JSON.stringify(out));
    }
    case "obj": {
      const { OBJExporter } = await import("three/examples/jsm/exporters/OBJExporter.js");
      return enc(new OBJExporter().parse(root));
    }
    case "stl": {
      const { STLExporter } = await import("three/examples/jsm/exporters/STLExporter.js");
      return bytesOf(new STLExporter().parse(root, { binary: true }) as DataView | string);
    }
    case "ply": {
      const { PLYExporter } = await import("three/examples/jsm/exporters/PLYExporter.js");
      return new Promise<Uint8Array>((resolve, reject) => {
        try {
          const done = (r: ArrayBuffer | string | undefined) => (r === undefined ? reject(new Error("nothing to write")) : resolve(bytesOf(r)));
          new PLYExporter().parse(root, done as never, { binary: true });
        } catch (e) {
          reject(e);
        }
      });
    }
    case "usdz": {
      const { USDZExporter } = await import("three/examples/jsm/exporters/USDZExporter.js");
      return bytesOf(await new USDZExporter().parseAsync(root));
    }
    default:
      throw new Error(`a scene can't be saved as .${ext}`);
  }
}
