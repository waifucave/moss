// Getting a file's bytes to a place. One `files.write` call carries up to 1.5 MB serialized (the bytes as base64), and a
// write replaces the whole file (there is no append or offset), so a file past DIRECT_WRITE_MAX_BYTES goes to the host
// half in pieces (`exportData`), which writes it whole with no such limit. The pieces go one call at a time, at most ten a
// second.
import { DIRECT_WRITE_MAX_BYTES, MAX_EXPORT_BYTES, type ExportChunk, type ExportData } from "../shared/contract";
import { chunkBytes, sendPaced } from "./chunks";
import { S } from "./strings";

export interface WriteDeps {
  write(path: string, data: Uint8Array): Promise<void>;
  exportData(chunk: ExportChunk): Promise<ExportData>;
}

/** `viaHost` sends it to the host half whatever its size (a bot's export is written there, as the bot's call).
 *  Writes `bytes` at `path` (a tree path or a `grant:` token) by the road its size needs. Returns `{ ok: true }` or why not, in a sentence. */
export async function writeOut(deps: WriteDeps, id: string, path: string, bytes: Uint8Array, perSecond = 10, viaHost = false): Promise<{ ok: true; bytes: number } | { ok: false; error: string }> {
  if (bytes.length > MAX_EXPORT_BYTES) return { ok: false, error: S.tooBig(Math.ceil(bytes.length / 1048576)) };
  if (!viaHost && bytes.length <= DIRECT_WRITE_MAX_BYTES) {
    try {
      await deps.write(path, bytes);
      return { ok: true, bytes: bytes.length };
    } catch (e) {
      return { ok: false, error: e instanceof Error && e.message !== "" ? e.message : S.saveFailed };
    }
  }
  let failure: string | undefined;
  const sent = await sendPaced(chunkBytes(bytes), async (data, seq, last) => {
    const r = await deps.exportData({ id, path, seq, last, data });
    if (!r.ok) {
      failure = r.error;
      throw new Error(r.error);
    }
  }, perSecond);
  if (!sent.ok) return { ok: false, error: failure ?? sent.error };
  return { ok: true, bytes: bytes.length };
}
