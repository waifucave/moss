// What a model's textures may take of the graphics memory, held while they are read: every image is a full bitmap before it is a texture, and a model may
// bring 256 MiB of them. They are read one after another, each no larger than fits.
import type { GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import { imageSize, type VrmStats } from "./validate";

const MiB = 1024 * 1024;
/** Four bytes a pixel, and a third more for the smaller copies a texture keeps of itself. */
const BYTES_PER_PIXEL = 4 * (4 / 3);
/** A morph target's texture holds four floats for each vertex, target and attribute; nothing makes it smaller. */
const BYTES_PER_MORPH = 16;
const SIDES = [4096, 2048, 1024, 512, 256, 128, 64];

/** The longest side an image may keep so that a model's textures come to `budget` MiB at most; undefined: it can't be shown in so little. */
export function longestSide(stats: Pick<VrmStats, "imageSizes" | "morphElements">, budget: number): number | undefined {
  const room = budget * MiB - stats.morphElements * BYTES_PER_MORPH;
  return SIDES.find((side) => stats.imageSizes.reduce((sum, i) => {
    const { width, height } = fitted(i, side);
    return sum + width * height * BYTES_PER_PIXEL * i.uploads;
  }, 0) <= room);
}
export function fitted(size: { width: number; height: number }, side: number): { width: number; height: number } {
  const by = Math.min(1, side / Math.max(size.width, size.height));
  return { width: Math.max(1, Math.round(size.width * by)), height: Math.max(1, Math.round(size.height * by)) };
}

type Decode = (image: Blob, options: ImageBitmapOptions) => Promise<ImageBitmap>;
/** Reads a model's images for the glTF loader, one at a time, none longer than `side`. */
export class FittedImages {
  /** What the loader makes a texture of: a bitmap. */
  readonly isImageBitmapLoader = true;
  #last: Promise<unknown> = Promise.resolve();
  constructor(private readonly side: number, private readonly decode: Decode = (image, options) => createImageBitmap(image, options)) {}

  load(url: string, done: (image: ImageBitmap) => void, _progress: unknown, failed: (error: unknown) => void): void {
    // (Its bytes are taken at once: the loader takes the address back.)
    const bytes = fetch(url).then((r) => r.blob());
    this.#last = this.#last.then(async () => {
      const image = await bytes, size = imageSize(new Uint8Array(await image.arrayBuffer()));
      const small = size !== null && Math.max(size.width, size.height) > this.side ? fitted(size, this.side) : undefined;
      done(await this.decode(image, { premultiplyAlpha: "none", colorSpaceConversion: "none", ...(small === undefined ? {} : { resizeWidth: small.width, resizeHeight: small.height, resizeQuality: "medium" }) }));
    }).catch(failed);
  }
}
/** The glTF loader's plugin that has it read images so. */
export const fittedTextures = (side: number, decode?: Decode) => (parser: GLTFParser) => {
  (parser as unknown as { textureLoader: unknown }).textureLoader = new FittedImages(side, decode);
  return { name: "MOSS_fitted_textures" };
};
