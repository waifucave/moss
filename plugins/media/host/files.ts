// The host half's reads and writes of a document: read whole in pieces (`files.readBytes` with offset and length), and
// written through the SDK's `writeLarge` (a pieced write: a hidden temp beside the file, moved into its place at the
// end, so the old file stays whole if a write fails part way). There is no size cap on a write.
import { checkedBytes } from "../../../vendor/craft/edit";
import { writeLarge, type FilesApi } from "@waifucave/moss-plugin-sdk";
import { hashOf, IN_A_PANEL, LastSaved, type Changed } from "../../office/shared/last-saved";
import { OPEN_MAX, READ_PIECE } from "../shared/apps";
import { GONE_LINE } from "../../office/shared/save";

export type FileCalls = Pick<FilesApi, "stat" | "readBytes" | "writeBegin" | "writePiece" | "writeEnd" | "move">;

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

/** The whole file at `path` (a tree path or a grant token), read in pieces of READ_PIECE. */
export async function readWhole(files: FileCalls, path: string, piece = READ_PIECE): Promise<Uint8Array> {
  const st = await files.stat(path);
  if (st === null) throw new Error(`${path} doesn't exist`);
  if (st.type !== "file") throw new Error(`${path} isn't a file`);
  if (st.size > OPEN_MAX) throw new Error(`${path} is ${mb(st.size)}; the Media panels open files of up to ${mb(OPEN_MAX)}`);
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
    return new Error(`Saving to ${name ?? "that environment"} needs your OK first, and it can't be asked for here. Save it on this environment, or change the permission mode.`);
  }
  return err instanceof Error ? err : new Error(text);
}

/** Writes `bytes` to `path` (a tree path or a save grant's token) in pieces, of any size. The file at `path` is the old
 *  one or the whole new one, never part of either; a failure is thrown with its reason. */
export async function writeDocument(files: FileCalls, path: string, bytes: Uint8Array, by: string = IN_A_PANEL, was?: string): Promise<void> {
  try {
    await writeLarge(files, path, was === undefined ? bytes : checkedBytes(bytes, async () => {
      if ((await files.stat(path)) === null) throw new Error(GONE_LINE);
      if (hashOf(await readWhole(files, path)) !== was) throw new Error("The file changed while saving. Save a copy to keep both versions.");
    }));
  } catch (e) {
    throw writeFailure(e, path);
  }
  lastSaved.saved(path, bytes, by);
}

/** Who saved each project last through this plugin, and what (office/shared/last-saved.ts). */
const lastSaved = new LastSaved((path) => path.split("/").filter((p) => p !== "" && p !== ".").join("/").normalize("NFC").toLowerCase());
export const changedSince = (files: FileCalls, path: string, was: string | undefined): Promise<Changed | undefined> => lastSaved.since((p) => readWhole(files, p), path, was);
