// The host half's reads and writes of a document: read whole in pieces (`files.readBytes` with offset and length), and
// written by one `files.write` call when the bytes fit it (the way a small file has always been saved) and otherwise through
// the SDK's `writeLarge` (a pieced write: a hidden temp beside the file, moved into its place at the end, so the old file
// stays whole if a write fails part way). There is no size cap on a write.
import { writeLarge, type FilesApi } from "@waifucave/moss-plugin-sdk";
import { OPEN_MAX, READ_PIECE, WRITE_ONE_MAX } from "../shared/apps";

export type FileCalls = Pick<FilesApi, "stat" | "readBytes" | "write" | "writeBegin" | "writePiece" | "writeEnd">;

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

/** A refusal said plainly; anything else keeps its own words. The engine marks a refusal that waits on the person's
 *  answer with `detail.needsAnswer` (and `detail.computer`); the text is never matched. When the detail names no
 *  computer it is named from the tree path (`home/<computer>/…`). */
export function writeFailure(err: unknown, path = ""): Error {
  const text = err instanceof Error ? err.message : String(err);
  const d = (err as { detail?: { needsAnswer?: unknown; computer?: unknown } } | null)?.detail;
  if (d?.needsAnswer === true) {
    const name = typeof d.computer === "string" && d.computer !== "" ? d.computer : /^(?:home|computers)\/([^/]+)\//.exec(path)?.[1];
    return new Error(`Saving to ${name ?? "that computer"} needs MOSS to ask you first: save it on this computer or raise the level.`);
  }
  return err instanceof Error ? err : new Error(text);
}

/** How the last save was written, for OfficeStatus: `single` (one `files.write`) or `pieced` (`writeLarge`). */
export interface WriteRecord { via: "single" | "pieced"; bytes: number }
let last: WriteRecord | undefined;
export const lastWrite = (): WriteRecord | undefined => last;

/** Writes `bytes` to `path` (a tree path or a save grant's token), of any size: one `files.write` call up to WRITE_ONE_MAX,
 *  the pieced write above it (the old file or the whole new one, never part of either). A failure is thrown with its reason. */
export async function writeDocument(files: FileCalls, path: string, bytes: Uint8Array): Promise<WriteRecord> {
  const via = bytes.length <= WRITE_ONE_MAX ? "single" : "pieced";
  try {
    if (via === "single") await files.write(path, bytes);
    else await writeLarge(files, path, bytes);
  } catch (e) {
    throw writeFailure(e, path);
  }
  last = { via, bytes: bytes.length };
  return last;
}
