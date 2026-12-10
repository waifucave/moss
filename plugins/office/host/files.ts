// The host half's reads and writes of a document: read whole in pieces (`files.readBytes` with offset and length), and
// written in one call, which a size cap keeps under what the host link carries.
import type { FilesApi } from "@waifucave/moss-plugin-sdk";
import { OPEN_MAX, READ_PIECE, WRITE_MAX } from "../shared/apps";

export type FileCalls = Pick<FilesApi, "stat" | "readBytes" | "write">;

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

/** The whole file at `path` (a tree path or a grant token), read in pieces of READ_PIECE. */
export async function readWhole(files: FileCalls, path: string, piece = READ_PIECE): Promise<Uint8Array> {
  const st = await files.stat(path);
  if (st === null) throw new Error(`${path} doesn't exist`);
  if (st.type !== "file") throw new Error(`${path} isn't a file`);
  if (st.size > OPEN_MAX) throw new Error(`${path} is ${mb(st.size)}; the Office panels open files of up to ${mb(OPEN_MAX)}`);
  const out = new Uint8Array(st.size);
  let at = 0;
  while (at < st.size) {
    const part = await files.readBytes(path, { offset: at, length: Math.min(piece, st.size - at) });
    if (part.length === 0) break;
    out.set(part.subarray(0, Math.min(part.length, st.size - at)), at);
    at += part.length;
  }
  if (at < st.size) throw new Error(`${path} ended after ${at} of ${st.size} bytes (it changed while it was read)`);
  return out;
}

/** Writes `bytes` to `path` (a tree path or a save grant's token), refusing past WRITE_MAX with a plain reason. */
export async function writeChecked(files: FileCalls, path: string, bytes: Uint8Array): Promise<void> {
  if (bytes.length > WRITE_MAX) throw new Error(`the file is ${mb(bytes.length)}; the Office panels write files of up to ${mb(WRITE_MAX)}, so it wasn't saved`);
  await files.write(path, bytes);
}
