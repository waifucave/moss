// A plugin download's `.tar.gz`, unpacked as it streams: gunzipped a chunk at a time (zlib's thread pool) and its tar
// headers walked as they arrive, each file's bytes written straight to its new file. Nothing is held beyond a chunk, a
// header and a pax or long-name record, so a 1 GiB archive needs no 1 GiB of memory. Every check of MOSS's tar reader
// (`registry/indexes/unpack.ts`, `readTar`, for `root: "none"`) holds, with its own pieces (the checksum, the numbers,
// the pax records, the paths): a header whose checksum doesn't match, a link, a device or any kind of entry but a file or
// a folder, a path that leaves the folder, a path twice or one under a file, more than the caps' entries or bytes, an
// archive that ends before its end marker or inflates past the cap. A refusal stops it where it is; the caller's staging
// folder (written only beside the download's final one) is removed then, as for any failure.
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream";
import { mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import { createGunzip } from "node:zlib";
import { fileMode } from "./modes";
import { BLOCK, checksumOk, field, isTopFolder, octal, paxPath, safeArchivePath } from "../registry/indexes/unpack";

/** The most a pax or GNU long-name record may be (a path is at most 1024 characters). */
const RECORD_MAX = 64 * 1024;

export interface TarStreamLimits {
  maxFiles: number;
  maxBytes: number;
  /** The most the archive may inflate to (`tarInflateCap`). */
  inflateMax: number;
}

const prefixed = (err: unknown): Error => new Error((err instanceof Error ? err.message : String(err)).replace(/^the download isn't a plugin archive MOSS takes: /, ""));

/** Unpacks the `.tar.gz` at `archive` into `dest` (made here) as it streams. Throws with why; `stop()` is asked between
 *  entries and throws to end it (a fetch stopped). */
export async function unpackTarGzStreamed(archive: string, dest: string, limits: TarStreamLimits, stop: () => void): Promise<void> {
  await mkdir(dest, { recursive: true, mode: 0o700 });
  const files = new Set<string>();
  const dirs = new Set<string>();
  const parents = new Set<string>();
  let total = 0;
  let inflated = 0;
  let longName: string | undefined;
  let paxName: string | undefined;
  let ended = false;

  // The bytes as they come: a queue of chunks and a reader of exact lengths over it.
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  // Joined with `pipeline`, so an error of either (the file's read, the inflate) ends both and reaches the reader below
  // as a refusal; both are destroyed when this ends, however it ends (a refusal mid-stream, an end marker with bytes left).
  const file = createReadStream(archive);
  const source = createGunzip();
  pipeline(file, source, () => undefined);
  const chunks = source[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  const more = async (): Promise<boolean> => {
    let next: IteratorResult<Buffer>;
    try {
      next = await chunks.next();
    } catch (err) {
      throw new Error(`it doesn't inflate (${(err as Error).message.slice(0, 120)})`);
    }
    const { value, done } = next;
    if (done) return false;
    inflated += value.byteLength;
    if (inflated > limits.inflateMax) throw new Error(`it doesn't inflate (it inflates past ${limits.inflateMax} bytes)`);
    // A view of the chunk, never a copy.
    pending.push(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    pendingBytes += value.byteLength;
    return true;
  };
  /** Exactly `n` bytes, or fewer at the end of the stream. Copies only to join a short header or record across chunks. */
  const take = async (n: number): Promise<Uint8Array> => {
    while (pendingBytes < n) if (!(await more())) break;
    const want = Math.min(n, pendingBytes);
    if (pending.length > 0 && pending[0]!.byteLength >= want) {
      const first = pending[0]!;
      const out = first.subarray(0, want);
      if (first.byteLength === want) pending.shift();
      else pending[0] = first.subarray(want);
      pendingBytes -= want;
      return out;
    }
    const out = new Uint8Array(want);
    let at = 0;
    while (at < want) {
      const first = pending[0]!;
      const k = Math.min(first.byteLength, want - at);
      out.set(first.subarray(0, k), at);
      at += k;
      if (k === first.byteLength) pending.shift();
      else pending[0] = first.subarray(k);
    }
    pendingBytes -= want;
    return out;
  };
  /** Streams `n` bytes to `sink` a piece at a time (each piece as it arrived, never gathered). */
  const pump = async (n: number, sink: (piece: Uint8Array) => Promise<void>): Promise<void> => {
    let left = n;
    while (left > 0) {
      if (pendingBytes === 0 && !(await more())) throw new Error("an entry runs past the end");
      const first = pending[0]!;
      const k = Math.min(first.byteLength, left);
      const piece = first.subarray(0, k);
      if (k === first.byteLength) pending.shift();
      else pending[0] = first.subarray(k);
      pendingBytes -= k;
      left -= k;
      await sink(piece);
    }
  };
  const skip = (n: number) => pump(n, async () => undefined);
  const padding = (size: number) => (BLOCK - (size % BLOCK)) % BLOCK;

  try {
    for (;;) {
      stop();
      const h = await take(BLOCK);
      if (h.byteLength < BLOCK) throw new Error("it ends before its end marker");
      if (h.every((b) => b === 0)) {
        ended = true;
        break;
      }
      if (!checksumOk(h)) throw new Error("a header's checksum doesn't match");
      const type = String.fromCharCode(h[156]!);
      const size = octal(h, 124, 12);
      const mode = octal(h, 100, 8);
      if (type === "x" || type === "L") {
        if (size > RECORD_MAX) throw new Error(`a ${type === "x" ? "pax header" : "long name"} of ${size} bytes`);
        const data = await take(size);
        if (data.byteLength < size) throw new Error("an entry runs past the end");
        await skip(padding(size));
        if (type === "x") paxName = paxPath(data);
        else longName = new TextDecoder().decode(data).replace(/\0+$/, "");
        continue;
      }
      if (type === "g") {
        await skip(size + padding(size)); // a global pax header: nothing in it is used
        continue;
      }
      const magic = field(h, 257, 6);
      const prefix = magic.startsWith("ustar") ? field(h, 345, 155) : "";
      const rawName = paxName ?? longName ?? (prefix !== "" ? `${prefix}/${field(h, 0, 100)}` : field(h, 0, 100));
      paxName = undefined;
      longName = undefined;
      if (type === "5" && isTopFolder(rawName)) {
        await skip(size + padding(size)); // the archive's own top folder (`./`): nothing to make
        continue;
      }
      const path = safeArchivePath(rawName);
      const parts = path.split("/");
      // Under a file: a folder above it already a file; or a file where a folder was already needed.
      for (let i = 1; i < parts.length; i++) if (files.has(parts.slice(0, i).join("/"))) throw new Error(`${path} is under a file`);
      if (type === "5") {
        if (files.has(path)) throw new Error(`${path} is both a file and a folder`);
        dirs.add(path);
        if (files.size + dirs.size > limits.maxFiles) throw new Error(`it holds more than ${limits.maxFiles} entries`);
        await skip(size + padding(size));
        continue;
      }
      if (type !== "0" && type !== "\0" && type !== "7") throw new Error(`${path} isn't a regular file or a folder (type ${JSON.stringify(type)})`);
      if (files.has(path) || dirs.has(path)) throw new Error(`${path} is in it twice`);
      if (parents.has(path)) throw new Error(`${path} is under a file`);
      total += size;
      if (total > limits.maxBytes) throw new Error(`it holds more than ${Math.round(limits.maxBytes / (1024 * 1024))} MB`);
      if (files.size + dirs.size + 1 > limits.maxFiles) throw new Error(`it holds more than ${limits.maxFiles} ${dirs.size > 0 ? "entries" : "files"}`);
      files.add(path);
      for (let i = 1; i < parts.length; i++) parents.add(parts.slice(0, i).join("/"));
      if (parts.length > 1) await mkdir(join(dest, ...parts.slice(0, -1)), { recursive: true, mode: 0o755 });
      let fh: Awaited<ReturnType<typeof open>>;
      try {
        // Created, never opened over: a clash on a case-insensitive disk (or anything already there) refuses it.
        fh = await open(join(dest, ...parts), "wx", 0o644);
      } catch (err) {
        throw new Error(`${path} can't be written (${(err as NodeJS.ErrnoException).code ?? "error"})`);
      }
      // The mode the archive records, without setuid, setgid or sticky (`fileMode`), set exactly, whatever the umask.
      await fh.chmod(fileMode(mode)).catch(async (err: unknown) => { await fh.close(); throw err; });
      try {
        await pump(size, async (piece) => {
          let off = 0;
          while (off < piece.byteLength) off += (await fh.write(piece, off, piece.byteLength - off)).bytesWritten;
        });
      } finally {
        await fh.close();
      }
      await skip(padding(size));
    }
  } catch (err) {
    throw prefixed(err);
  } finally {
    pending = [];
    source.destroy();
    file.destroy();
  }
  if (!ended) throw new Error("it ends before its end marker");
}
