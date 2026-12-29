// The host half's reads and writes of a document: read whole in pieces (`files.readBytes` with offset and length), and
// written through the SDK's `writeLarge` (a pieced write: a hidden temp beside the file, moved into its place at the
// end, so the old file stays whole if a write fails part way). There is no size cap on a write.
import { checkedBytes } from "../../../vendor/craft/edit";
import { writeLarge, type FilesApi } from "@waifucave/moss-plugin-sdk";
import { createHash } from "node:crypto";
import { IN_A_PANEL, LastSaved, type Changed } from "../../office/shared/last-saved";
import { LARGE, OPEN_MAX, pathKey, READ_PIECE, type CreativeApp } from "../shared/apps";
import { writeFailure } from "../shared/files";
import { GONE_LINE } from "../../office/shared/save";

export { writeFailure };

export type FileCalls = Pick<FilesApi, "stat" | "readBytes" | "writeBegin" | "writePiece" | "writeEnd" | "move">;

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

/** The whole file at `path` (a tree path or a grant token), read in pieces of READ_PIECE. */
export async function readWhole(files: FileCalls, path: string, piece = READ_PIECE): Promise<Uint8Array> {
  const st = await files.stat(path);
  if (st === null) throw new Error(`${path} doesn't exist`);
  if (st.type !== "file") throw new Error(`${path} isn't a file`);
  if (st.size > OPEN_MAX) throw new Error(`${path} is ${mb(st.size)}; the Creative panels open files of up to ${mb(OPEN_MAX)}`);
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

/** A file for a panel: its bytes, or from LARGE on none: the panel reads it by its path, far quicker than through its channel. The first
 *  byte is read here all the same, so whoever asked must be allowed to read it; `read` is the old way, for a panel that can't. */
export async function readForPanel(files: FileCalls, path: string, app: CreativeApp): Promise<{ bytes: Uint8Array } | { read: () => Promise<Uint8Array> }> {
  const max = app.openMax ?? OPEN_MAX;
  const st = await files.stat(path);
  if (st === null || st.type !== "file" || st.size < LARGE) return { bytes: await readWhole(files, path) };
  if (st.size > max) throw new Error(`${path} is ${mb(st.size)}; ${app.title} opens files of up to ${mb(max)}`);
  await files.readBytes(path, { offset: 0, length: 1 });
  return { read: () => readWhole(files, path) };
}

/** Writes `bytes` to `path` (a tree path or a save grant's token) in pieces, of any size. The file at `path` is the old
 *  one or the whole new one, never part of either; a failure is thrown with its reason. `by`: the session that saves. */
export async function writeDocument(files: FileCalls, path: string, bytes: Uint8Array, by: string = IN_A_PANEL, was?: string): Promise<void> {
  try {
    await writeLarge(files, path, was === undefined ? bytes : checkedBytes(bytes, async () => {
      if (await hashAt(files, path) !== was) throw new Error("The file changed while saving. Save a copy to keep both versions.");
    }));
  } catch (e) {
    throw writeFailure(e, path);
  }
  lastSaved.saved(path, bytes, by);
}

/** Who saved what each file holds, by the file. */
export const lastSaved = new LastSaved(pathKey);

/** What the file at `path` holds, by its hash; read a piece at a time, so its size is no matter. */
async function hashAt(files: FileCalls, path: string): Promise<string> {
  const st = await files.stat(path);
  if (st === null) throw new Error(GONE_LINE);
  if (st.type !== "file") throw new Error(`${path} isn't a file`);
  const hash = createHash("sha256");
  for (let at = 0; at < st.size; ) {
    const part = await files.readBytes(path, { offset: at, length: Math.min(READ_PIECE, st.size - at) });
    if (part.length === 0) break;
    hash.update(part);
    at += part.length;
  }
  return hash.digest("hex");
}

/** Whether `path` holds something else than `was`, and who saved that. */
export const changedSince = (files: FileCalls, path: string, was: string | undefined): Promise<Changed | undefined> => lastSaved.sinceHash((p) => hashAt(files, p), path, was);
