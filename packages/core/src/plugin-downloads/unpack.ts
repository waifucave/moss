// Unpacking a plugin's download, only ever after its size and SHA-256 matched the manifest's pin (`store.ts`). Into a
// fresh folder, each file created exclusively (on a case-insensitive disk `A` and `a` clash and refuse it), mode 0644.
// Refused, with the reason: an absolute path, `..`, `.` or an empty part, a backslash or a control character; a link of
// any kind, a device or any entry that isn't a file or a folder; more than `UNPACK_MAX_FILES` entries; more than
// `UNPACK_MAX_BYTES` unpacked. A zip is read with the headless installer's reader (stored and deflated entries, ZIP64,
// CRC checked), a `.tar.gz` with MOSS's own tar reader's checks as it streams (`tar-stream.ts`), and `none` keeps the
// one file under its URL's last path segment. Nothing is held twice: the zip is held once as read (a view), each entry
// and the tar are written as they inflate, a piece at a time.
//
// Off the engine's own thread, in all but the small parts: the engine serves everything else while a download of 100 MB
// and more unpacks. The archive is read, inflated (zlib's thread pool), written and listed asynchronously, its CRCs
// taken a piece at a time, with a turn of the event loop between pieces; only judging the entries' names and headers runs
// in one go, which is short beside the bytes. (A Bun Worker would hold the same code, but a compiled engine reaches a
// worker only through an entry of its own built into the binary; this needs none.)
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { createInflateRaw } from "node:zlib";
import { downloadFileName, downloadRoot, type Download } from "@waifucave/moss-plugin-sdk";
import { entryRaw, listEntries, type ZipEntry } from "../browser/headless/unzip";
import { tarInflateCap } from "../registry/indexes/unpack";
import { unpackTarGzStreamed } from "./tar-stream";
import { fileMode } from "./modes";
export { fileMode } from "./modes";

/** How much is written, or CRC'd, between turns of the event loop. */
const PIECE = 4 * 1024 * 1024;
/** A turn of the event loop, so timers and the engine's connections are served. */
export const yieldTurn = (): Promise<void> => new Promise((r) => setImmediate(r));

/** The most entries (files and folders) one archive may hold, and the most bytes it may unpack to. */
export const UNPACK_MAX_FILES = 20_000;
export const UNPACK_MAX_BYTES = 1024 * 1024 * 1024;
const PATH_MAX = 1024;
const DEPTH_MAX = 64;

export class UnpackRefused extends Error {
  constructor(why: string) {
    super(why);
    this.name = "UnpackRefused";
  }
}

const refuse = (why: string): never => {
  throw new UnpackRefused(why);
};

/** An entry's path checked: relative, `/`-separated, nothing that leaves the folder. A folder's trailing `/` and a
 *  leading `./` are dropped; the archive's own top folder (`./`) is "" (skipped by the caller). */
export function entryPath(raw: string, isDir = false): string {
  const shown = JSON.stringify(raw.slice(0, 200));
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) refuse(`it holds an absolute path, ${shown}`);
  let p = raw.replace(/^(\.\/)+/, "");
  if (isDir && (p.replace(/\/+$/, "") === "" || p.replace(/\/+$/, "") === ".")) return "";
  p = p.replace(/\/+$/, "");
  // eslint-disable-next-line no-control-regex
  if (p === "" || p.length > PATH_MAX || p.includes("\\") || /[\u0000-\u001f\u007f]/.test(p)) refuse(`it holds a path MOSS doesn't take, ${shown}`);
  const parts = p.split("/");
  if (parts.includes("..")) refuse(`it holds a path that leaves its folder, ${shown}`);
  if (parts.length > DEPTH_MAX || parts.some((x) => x === "" || x === ".")) refuse(`it holds a path MOSS doesn't take, ${shown}`);
  return p;
}

/** A view of a Buffer's bytes, never a copy. */
const view = (b: Uint8Array): Uint8Array => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

/** One zip entry, written to a new file at `path` under `dest` as it inflates (zlib's thread pool), a piece at a time:
 *  its size and CRC checked as `entryData` checks them, over the pieces, never the whole entry held at once. */
async function writeZipEntry(zip: Uint8Array, e: ZipEntry, dest: string, path: string): Promise<void> {
  const raw = entryRaw(zip, e);
  if (e.method !== 0 && e.method !== 8) throw new Error(`unsupported compression ${e.method} for ${e.name}`);
  const parts = path.split("/");
  if (parts.length > 1) await mkdir(join(dest, ...parts.slice(0, -1)), { recursive: true, mode: 0o755 });
  let fh: Awaited<ReturnType<typeof open>>;
  try {
    fh = await open(join(dest, ...parts), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644);
  } catch (err) {
    return refuse(`${path} can't be written (${(err as NodeJS.ErrnoException).code ?? "error"}): two entries share its name`);
  }
  // The mode the zip recorded, when it was made on Unix (a program keeps its execute bits), without setuid, setgid or
  // sticky; 0644 otherwise. Set exactly, whatever the umask.
  await fh.chmod(fileMode(e.mode)).catch(async (err: unknown) => { await fh.close(); throw err; });
  let size = 0;
  let crc = 0;
  const sink = async (piece: Uint8Array) => {
    size += piece.byteLength;
    if (size > e.size) throw new Error(`size mismatch for ${e.name}`);
    crc = Bun.hash.crc32(piece, crc);
    let off = 0;
    while (off < piece.byteLength) off += (await fh.write(piece, off, piece.byteLength - off)).bytesWritten;
    await yieldTurn();
  };
  try {
    if (e.method === 0) {
      for (let at = 0; at < raw.byteLength; at += PIECE) await sink(raw.subarray(at, Math.min(raw.byteLength, at + PIECE)));
    } else {
      const inflate = createInflateRaw();
      inflate.end(raw);
      try {
        for await (const chunk of inflate as AsyncIterable<Buffer>) await sink(view(chunk));
      } finally {
        inflate.destroy();
      }
    }
  } finally {
    await fh.close();
  }
  if (size !== e.size) throw new Error(`size mismatch for ${e.name}`);
  if ((crc >>> 0) !== e.crc) throw new Error(`CRC mismatch for ${e.name}`);
}

const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;

/** A zip into `dest`. */
/** Stops an unpack whose fetch was stopped (its plugin removed, its pin changed), between one entry and the next. */
function stopIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) refuse("it was cancelled");
}

export async function unpackZip(zip: Uint8Array, dest: string, signal?: AbortSignal): Promise<void> {
  let entries: ReturnType<typeof listEntries>;
  try {
    entries = listEntries(zip);
  } catch (err) {
    return refuse(`it isn't a zip MOSS can read (${(err as Error).message.slice(0, 120)})`);
  }
  if (entries.length > UNPACK_MAX_FILES) refuse(`it holds more than ${UNPACK_MAX_FILES} entries`);
  // Every entry is judged before anything is written: its path, its kind and the sizes it declares.
  let total = 0;
  const checked = entries.map((e) => {
    const path = entryPath(e.name, e.isDir);
    const type = e.mode === undefined ? 0 : e.mode & S_IFMT;
    if (e.isSymlink || type === S_IFLNK) refuse(`${path} is a link`);
    if (type !== 0 && type !== S_IFREG && type !== S_IFDIR) refuse(`${path} isn't a file or a folder`);
    if (type === S_IFDIR && !e.isDir) refuse(`${path} isn't a file or a folder`);
    if (!e.isDir) total += e.size;
    if (total > UNPACK_MAX_BYTES) refuse(`it unpacks to more than ${Math.round(UNPACK_MAX_BYTES / (1024 * 1024))} MB`);
    return { e, path };
  });
  await mkdir(dest, { recursive: true, mode: 0o755 });
  for (const { e, path } of checked) {
    stopIfAborted(signal);
    if (e.isDir) {
      if (path === "") continue; // the archive's own top folder (`./`)
      await mkdir(join(dest, ...path.split("/")), { recursive: true, mode: 0o755 });
      continue;
    }
    try {
      await writeZipEntry(zip, e, dest, path);
    } catch (err) {
      if (err instanceof UnpackRefused) throw err;
      return refuse(`${path} can't be read (${(err as Error).message.slice(0, 120)})`);
    }
  }
}

/** A `.tar.gz` into `dest`, unpacked as it streams from `archive` (`tar-stream.ts`): every check of MOSS's tar reader,
 *  each file written as it arrives (exclusively, 0644 or 0755), nothing held whole. */
export async function unpackTarGzStreaming(archive: string, dest: string, signal?: AbortSignal): Promise<void> {
  const limits = { root: "none" as const, maxFiles: UNPACK_MAX_FILES, maxBytes: UNPACK_MAX_BYTES };
  try {
    await unpackTarGzStreamed(archive, dest, { maxFiles: limits.maxFiles, maxBytes: limits.maxBytes, inflateMax: tarInflateCap(limits) }, () => stopIfAborted(signal));
  } catch (err) {
    if (err instanceof UnpackRefused) throw err;
    return refuse((err as Error).message);
  }
}

/** One file of the folder as `.moss-download.json` lists it. */
export interface PlacedFile { path: string; size: number }

/** Every file under `dir`, by its `/` path, refusing any link (none should be there: nothing above makes one). */
export async function listFiles(dir: string): Promise<PlacedFile[]> {
  const out: PlacedFile[] = [];
  const walk = async (at: string, rel: string): Promise<void> => {
    for (const name of (await readdir(at)).sort()) {
      const full = join(at, name);
      const r = rel === "" ? name : `${rel}/${name}`;
      const st = await lstat(full);
      if (st.isSymbolicLink()) refuse(`${r} is a link`);
      if (st.isDirectory()) await walk(full, r);
      else if (st.isFile()) out.push({ path: r, size: st.size });
      else refuse(`${r} isn't a file or a folder`);
    }
  };
  await walk(dir, "");
  return out;
}

/** Unpacks the archive at `archive` (already checked against its pin) as `d.unpack` says into `files` (made here), keeping
 *  only `d.root`'s contents when it names one. `work` is a fresh folder beside `files` for the whole archive. */
export async function unpackDownload(archive: string, d: Pick<Download, "url" | "unpack" | "root">, files: string, work: string, signal?: AbortSignal): Promise<PlacedFile[]> {
  stopIfAborted(signal);
  if (d.unpack === "none") {
    const name = downloadFileName(d.url) ?? refuse("its URL doesn't end in a file name");
    await mkdir(files, { recursive: true, mode: 0o755 });
    await copyFile(archive, join(files, name));
    return listFiles(files);
  }
  const all = join(work, "all");
  // A zip is read whole (its directory is at its end), held once as read (a view, never copied); a tar.gz streams.
  if (d.unpack === "zip") await unpackZip(view(await readFile(archive)), all, signal);
  else await unpackTarGzStreaming(archive, all, signal);
  stopIfAborted(signal);
  await mkdir(all, { recursive: true });
  let from = all;
  if (d.root !== undefined) {
    const root = downloadRoot(d.root) ?? refuse(`its root ${JSON.stringify(d.root)} isn't a folder path`);
    from = join(all, ...root.split("/"));
    let st: Awaited<ReturnType<typeof lstat>>;
    try {
      st = await lstat(from);
    } catch {
      return refuse(`it has no folder ${root}`);
    }
    if (!st.isDirectory()) refuse(`${root} in it isn't a folder`);
  }
  await rename(from, files);
  await rm(all, { recursive: true, force: true });
  return listFiles(files);
}
