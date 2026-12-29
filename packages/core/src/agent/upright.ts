// A photo as it was held. A camera often keeps the pixels as its sensor lies and says in a tag how to turn them. A model reads no tag
// (nothing of a picture's metadata reaches it), and the runtime's resize keeps the pixels as they lie: such a photo would reach the
// model on its side. So what is put where a model looks has its pixels turned, and no tag.
import { STAGE_IMAGE_B64_MAX_LENGTH, STAGE_IMAGE_MAX_BYTES } from "@waifucave/moss-protocol";
import { jpegTurn } from "@waifucave/moss-protocol/raster-picture";
import { oneAtATime } from "../sessions/picture-shrink";

/** `bytes` with the pixels upright, when they are a JPEG that says it lies turned; else `bytes` themselves. What comes out is never more than
 *  one request carries; one that can't be read or made so stays as it is, for the door to judge. */
export async function upright(bytes: Uint8Array): Promise<Uint8Array> {
  if (jpegTurn(bytes) === 1) return bytes;
  return oneAtATime(async () => {
    try {
      // (The engine's own decoder turns by the tag, and writes none.)
      for (const quality of [92, 80, 60]) {
        const out = await new Bun.Image(bytes, { maxPixels: 100_000_000 }).jpeg({ quality }).bytes();
        if (out.length <= STAGE_IMAGE_MAX_BYTES) return out;
      }
    } catch { /* not a picture it reads */ }
    return bytes;
  });
}

/** The same for what a request carries. Anything that isn't a turned JPEG comes back unchanged, so every check reads what was sent. */
export async function uprightData(dataBase64: string): Promise<string> {
  // "/9j/": a JPEG's first three bytes.
  if (!dataBase64.startsWith("/9j/") || dataBase64.length > STAGE_IMAGE_B64_MAX_LENGTH) return dataBase64;
  const sent = Buffer.from(dataBase64, "base64");
  const out = await upright(sent);
  return out === sent ? dataBase64 : Buffer.from(out).toString("base64");
}
