// A large file between the panel and MOSS's files: the page reads and writes it itself, a megabyte a call. The panel's channel to the
// host half carries 32 KB at a time and at most 128 MB, which a photo's layers pass.
import { checkedBytes } from "../../../vendor/craft/edit";
import { writeLarge } from "@waifucave/moss-plugin-sdk/ui";
import type { FilesApi } from "@waifucave/moss-plugin-sdk";
import { writeFailure } from "../shared/files";

const PIECE = 1_000_000;
/** The engine takes 20 calls a second from a plugin's pages; the panel's own small ones need some of them. */
const CALL_EVERY_MS = 65;

/** `f`, begun at most once every `ms`. */
function paced<A extends unknown[], R>(f: (...args: A) => Promise<R>, ms: number): (...args: A) => Promise<R> {
  let next = 0;
  return async (...args) => {
    const now = Date.now(), at = Math.max(now, next);
    next = at + ms;
    if (at > now) await new Promise((done) => setTimeout(done, at - now));
    return f(...args);
  };
}

/** What a file holds, as the host half tells it (office/shared/last-saved.ts), or nothing where the page can't work it out. */
export async function heldBy(bytes: Uint8Array): Promise<string | undefined> {
  const d = await globalThis.crypto?.subtle?.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return d === undefined ? undefined : Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Whether these files can be written from the page (a test's or an old engine's may not). */
export const canWriteLarge = (files: Partial<FilesApi> | undefined): files is FilesApi =>
  files?.stat !== undefined && files.writeBegin !== undefined && files.writePiece !== undefined && files.writeEnd !== undefined;

/** Writes `bytes` to `path` (a tree path or a save pick's token): the whole new file or the old one, never a part. */
export async function writeFromPage(files: FilesApi, path: string, bytes: Uint8Array, everyMs = CALL_EVERY_MS, check?: () => Promise<void>): Promise<void> {
  const piece = paced((...a: Parameters<NonNullable<FilesApi["writePiece"]>>) => files.writePiece!(...a), everyMs);
  try {
    await writeLarge({ writeBegin: (...a) => files.writeBegin!(...a), writePiece: piece, writeEnd: (...a) => files.writeEnd!(...a) }, path, check ? checkedBytes(bytes, check) : bytes, { pieceSize: PIECE });
  } catch (e) {
    throw writeFailure(e, path);
  }
}

/** The whole file at a tree path. */
export async function readFromPage(files: FilesApi, path: string, everyMs = CALL_EVERY_MS): Promise<Uint8Array> {
  const st = await files.stat(path);
  if (st === null || st.type !== "file") throw new Error(`${path} isn't there any more`);
  const read = paced((offset: number, length: number) => files.readBytes(path, { offset, length }), everyMs);
  const out = new Uint8Array(st.size);
  for (let at = 0; at < st.size; ) {
    const part = await read(at, Math.min(PIECE, st.size - at));
    if (part.length === 0) throw new Error(`${path} ended after ${at} of ${st.size} bytes (it changed while it was read)`);
    out.set(part.subarray(0, st.size - at), at);
    at += part.length;
  }
  return out;
}
