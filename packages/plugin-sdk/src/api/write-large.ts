// `writeLarge`: a file of any size written through the files API's pieced write (`files.writeBegin`, `writePiece`,
// `writeEnd`), the same in a host half and a page. The engine writes a hidden temp beside the file and puts it in the
// file's place in one rename at the end, so a reader sees the old file or the whole new one; on any error the write is
// ended without commit (the temp removed) and the error is thrown.
import type { FilesApi } from "./plugin-api";

/** A piece's size by default: under a page's call cap (1,500,000 bytes of JSON, the bytes as base64) as well as a host
 *  half's (16 MiB). A host half may pass a bigger `pieceSize`, up to 16 MiB. */
export const WRITE_LARGE_PIECE = 1_000_000;

export type WriteLargeFiles = Pick<FilesApi, "writeBegin" | "writePiece" | "writeEnd">;

export interface WriteLargeOptions {
  /** The folders on the way are made (as `write`'s `createDirs`). */
  createDirs?: boolean;
  /** The file's executable bit; by default an existing file's is kept. */
  executable?: boolean;
  /** Bytes per piece (default WRITE_LARGE_PIECE). */
  pieceSize?: number;
  /** Keep a folder save active through the final replacement. */
  saveHandle?: string;
  /** The hash at open, or null for a new file. Required with a save handle. */
  expectedHash?: string | null;
}

/** Writes `data` to `path` (a tree path or a `grant:` save file) in pieces; the file's size when it is in place.
 *  `api` is the plugin API (`ctx.api` in a host half, `usePluginApi()` in a page) or its `files` member. */
export async function writeLarge(
  api: { files?: WriteLargeFiles } | WriteLargeFiles,
  path: string,
  data: Uint8Array | Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
  opts: WriteLargeOptions = {},
): Promise<{ size: number }> {
  const files: WriteLargeFiles | undefined = "files" in api ? api.files : (api as WriteLargeFiles);
  const begin = files?.writeBegin, piece = files?.writePiece, end = files?.writeEnd;
  if (begin === undefined || piece === undefined || end === undefined) throw new Error("this files API has no pieced write (writeBegin, writePiece, writeEnd)");
  const size = opts.pieceSize ?? WRITE_LARGE_PIECE;
  if (!Number.isSafeInteger(size) || size < 1) throw new Error("pieceSize is a whole number of bytes, 1 or more");
  const { handle } = await begin.call(files, path, {
    ...(opts.createDirs === true ? { createDirs: true } : {}),
    ...(opts.expectedHash === undefined ? {} : { expectedHash: opts.expectedHash }),
    ...(opts.saveHandle === undefined ? {} : { saveHandle: opts.saveHandle }),
    ...(opts.executable === undefined ? {} : { executable: opts.executable }),
  });
  let offset = 0;
  try {
    for await (const chunk of pieces(data, size)) {
      await piece.call(files, handle, chunk, offset);
      offset += chunk.length;
    }
  } catch (err) {
    await Promise.resolve().then(() => end.call(files, handle, { commit: false })).catch(() => {});
    throw err;
  }
  // A failed commit has already removed the temp in the engine: nothing is left to end.
  await end.call(files, handle, { commit: true });
  return { size: offset };
}

/** `data` cut or gathered into pieces of `size` bytes (the last may be shorter); none for empty data. */
async function* pieces(data: Uint8Array | Iterable<Uint8Array> | AsyncIterable<Uint8Array>, size: number): AsyncGenerator<Uint8Array> {
  if (data instanceof Uint8Array) {
    for (let at = 0; at < data.length; at += size) yield data.subarray(at, Math.min(at + size, data.length));
    return;
  }
  let held: Uint8Array[] = [];
  let heldBytes = 0;
  const take = (n: number): Uint8Array => {
    const out = new Uint8Array(n);
    let filled = 0;
    while (filled < n) {
      const first = held[0]!;
      const use = Math.min(first.length, n - filled);
      out.set(first.subarray(0, use), filled);
      filled += use;
      if (use === first.length) held.shift();
      else held[0] = first.subarray(use);
    }
    heldBytes -= n;
    return out;
  };
  for await (const chunk of data as AsyncIterable<Uint8Array>) {
    if (!(chunk instanceof Uint8Array)) throw new Error("writeLarge takes Uint8Array chunks");
    if (chunk.length === 0) continue;
    held.push(chunk);
    heldBytes += chunk.length;
    while (heldBytes >= size) yield take(size);
  }
  if (heldBytes > 0) yield take(heldBytes);
  held = [];
}
