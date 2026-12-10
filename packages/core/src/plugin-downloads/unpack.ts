// Unpacking a plugin's download, only ever after its size and SHA-256 matched the manifest's pin (`store.ts`). Into a
// fresh folder, each file created exclusively (on a case-insensitive disk `A` and `a` clash and refuse it), mode 0644.
// Refused, with the reason: an absolute path, `..`, `.` or an empty part, a backslash or a control character; a link of
// any kind, a device or any entry that isn't a file or a folder; more than `UNPACK_MAX_FILES` entries; more than
// `UNPACK_MAX_BYTES` unpacked. A zip is read with the headless installer's reader (stored and deflated entries, ZIP64,
// CRC checked), a `.tar.gz` with MOSS's own tar reader (`registry/indexes/unpack.ts`), and `none` keeps the one file
// under its URL's last path segment.
//
// Off the engine's own thread, in all but the small parts: the engine serves everything else while a download of 100 MB
// and more unpacks. The archive is read, inflated (zlib's thread pool), written and listed asynchronously, its CRCs
// taken a piece at a time, with a turn of the event loop between pieces; only judging the entries' names and headers runs
// in one go, which is short beside the bytes. (A Bun Worker would hold the same code, but a compiled engine reaches a
// worker only through an entry of its own built into the binary; this needs none.)
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { gunzip, inflateRaw } from "node:zlib";
import { downloadFileName, downloadRoot, type Download } from "@waifucave/moss-plugin-sdk";
import { entryRaw, listEntries, type ZipEntry } from "../browser/headless/unzip";
import { readTar, tarInflateCap } from "../registry/indexes/unpack";

const inflateRawAsync = promisify(inflateRaw) as (buf: Uint8Array, opts: { maxOutputLength: number }) => Promise<Buffer>;
const gunzipAsync = promisify(gunzip) as (buf: Uint8Array, opts: { maxOutputLength: number }) => Promise<Buffer>;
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

/** An entry's path checked: relative, `/`-separated, nothing that leaves the folder. A folder's trailing `/` is dropped. */
export function entryPath(raw: string): string {
  const shown = JSON.stringify(raw.slice(0, 200));
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) refuse(`it holds an absolute path, ${shown}`);
  let p = raw.startsWith("./") ? raw.slice(2) : raw;
  p = p.replace(/\/+$/, "");
  // eslint-disable-next-line no-control-regex
  if (p === "" || p.length > PATH_MAX || p.includes("\\") || /[\u0000-\u001f\u007f]/.test(p)) refuse(`it holds a path MOSS doesn't take, ${shown}`);
  const parts = p.split("/");
  if (parts.includes("..")) refuse(`it holds a path that leaves its folder, ${shown}`);
  if (parts.length > DEPTH_MAX || parts.some((x) => x === "" || x === ".")) refuse(`it holds a path MOSS doesn't take, ${shown}`);
  return p;
}

/** Writes `data` to a new file at `rel` under `dest` (its folders made), refusing anything already there, a piece at a time. */
async function writeNew(dest: string, rel: string, data: Uint8Array, exec = false): Promise<void> {
  const parts = rel.split("/");
  if (parts.length > 1) await mkdir(join(dest, ...parts.slice(0, -1)), { recursive: true, mode: 0o755 });
  let fh: Awaited<ReturnType<typeof open>>;
  try {
    fh = await open(join(dest, ...parts), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, exec ? 0o755 : 0o644);
  } catch (err) {
    return refuse(`${rel} can't be written (${(err as NodeJS.ErrnoException).code ?? "error"}): two entries share its name`);
  }
  try {
    let off = 0;
    while (off < data.byteLength) off += (await fh.write(data, off, Math.min(PIECE, data.byteLength - off))).bytesWritten;
  } finally {
    await fh.close();
  }
}

/** A CRC-32 taken a piece at a time, with a turn of the event loop between pieces. */
async function crc32Yielding(data: Uint8Array): Promise<number> {
  let crc = 0;
  for (let at = 0; at < data.byteLength; at += PIECE) {
    crc = Bun.hash.crc32(data.subarray(at, Math.min(data.byteLength, at + PIECE)), crc);
    if (at + PIECE < data.byteLength) await yieldTurn();
  }
  return crc >>> 0;
}

/** One zip entry's bytes, as `entryData` takes them (stored or deflated, its size and CRC checked), inflated on zlib's
 *  thread pool. */
async function entryBytes(zip: Uint8Array, e: ZipEntry): Promise<Uint8Array> {
  const raw = entryRaw(zip, e);
  let data: Uint8Array;
  if (e.method === 0) data = raw;
  else if (e.method === 8) data = new Uint8Array(await inflateRawAsync(raw, { maxOutputLength: Math.max(1, e.size) }));
  else throw new Error(`unsupported compression ${e.method} for ${e.name}`);
  if (data.length !== e.size) throw new Error(`size mismatch for ${e.name}`);
  if ((await crc32Yielding(data)) !== e.crc) throw new Error(`CRC mismatch for ${e.name}`);
  return data;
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
    const path = entryPath(e.name);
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
      await mkdir(join(dest, ...path.split("/")), { recursive: true, mode: 0o755 });
      continue;
    }
    let data: Uint8Array;
    try {
      data = await entryBytes(zip, e);
    } catch (err) {
      return refuse(`${path} can't be read (${(err as Error).message.slice(0, 120)})`);
    }
    await writeNew(dest, path, data);
  }
}

/** A `.tar.gz` into `dest`: inflated on zlib's thread pool, read with every check of MOSS's tar reader (`readTar`), each
 *  file written as `unpackTarGz` writes it (exclusively, 0644 or 0755). */
export async function unpackTarGzYielding(gz: Uint8Array, dest: string, signal?: AbortSignal): Promise<void> {
  const limits = { root: "none" as const, maxFiles: UNPACK_MAX_FILES, maxBytes: UNPACK_MAX_BYTES };
  let tar: Uint8Array;
  try {
    tar = new Uint8Array(await gunzipAsync(gz, { maxOutputLength: tarInflateCap(limits) }));
  } catch (err) {
    return refuse(`it doesn't inflate (${(err as Error).message.slice(0, 120)})`);
  }
  let files: ReturnType<typeof readTar>["files"];
  try {
    files = readTar(tar, limits).files;
  } catch (err) {
    return refuse((err instanceof Error ? err.message : String(err)).replace(/^the download isn't a plugin archive MOSS takes: /, ""));
  }
  await mkdir(dest, { recursive: true, mode: 0o700 });
  for (const f of files) {
    stopIfAborted(signal);
    await writeNew(dest, f.rel, f.data, f.exec);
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
  // The archive is read whole (a zip's directory is at its end, and a tar.gz is inflated in one call), on the I/O pool.
  const bytes = new Uint8Array(await readFile(archive));
  if (d.unpack === "zip") await unpackZip(bytes, all, signal);
  else await unpackTarGzYielding(bytes, all, signal);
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
