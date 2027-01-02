// A large file written in pieces.
//
// On Windows one write call with a large file's whole contents waits for the disk: 99 MB took 0.8 s on a quiet runner, 1.8 s beside a
// program that reads the disk and 10 s at worst, and 20 s and more in a start whose disk was busy. The same bytes in pieces of 8 MB took
// 0.03 s in both cases (Windows takes them into its cache and writes them out later). It is the size of the one call that counts: Bun's
// and Node's calls, awaited or not, are all the same there, and a synchronous one holds the engine's main thread for that long.
// `copyFile` has no such wait.
import { closeSync, openSync, writeFileSync, writeSync } from "node:fs";
import { open, writeFile } from "node:fs/promises";

/** The most one call reads or writes. */
export const FILE_PIECE = 8 * 1024 * 1024;

/** `writeFileSync` for contents that may be large. */
export function writeFileInPiecesSync(path: string, data: Uint8Array | string, o: { mode?: number; flag?: string } = {}): void {
  if (typeof data === "string" || data.byteLength <= FILE_PIECE) return writeFileSync(path, data, o);
  const fd = openSync(path, o.flag ?? "w", o.mode);
  try {
    for (let at = 0; at < data.byteLength;) {
      const n = writeSync(fd, data, at, Math.min(FILE_PIECE, data.byteLength - at), at);
      if (n === 0) throw new Error(`nothing more was written after ${at} of ${data.byteLength} bytes`);
      at += n;
    }
  } finally {
    closeSync(fd);
  }
}

/** `writeFile` (`node:fs/promises`) for contents that may be large. */
export async function writeFileInPieces(path: string, data: Uint8Array, o: { mode?: number; flag?: string } = {}): Promise<void> {
  if (data.byteLength <= FILE_PIECE) return writeFile(path, data, o);
  const file = await open(path, o.flag ?? "w", o.mode);
  try {
    for (let at = 0; at < data.byteLength;) {
      const { bytesWritten } = await file.write(data, at, Math.min(FILE_PIECE, data.byteLength - at), at);
      if (bytesWritten === 0) throw new Error(`nothing more was written after ${at} of ${data.byteLength} bytes`);
      at += bytesWritten;
    }
  } finally {
    await file.close();
  }
}
