// Unpacking a plugin's download, only ever after its size and SHA-256 matched the manifest's pin (`store.ts`). Into a
// fresh folder, each file created exclusively (on a case-insensitive disk `A` and `a` clash and refuse it), mode 0644.
// Refused, with the reason: an absolute path, `..`, `.` or an empty part, a backslash or a control character; a link of
// any kind, a device or any entry that isn't a file or a folder; more than `UNPACK_MAX_FILES` entries; more than
// `UNPACK_MAX_BYTES` unpacked. A zip is read with the headless installer's reader (stored and deflated entries, ZIP64,
// CRC checked), a `.tar.gz` with MOSS's own tar reader (`registry/indexes/unpack.ts`), and `none` keeps the one file
// under its URL's last path segment.
import { closeSync, copyFileSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { downloadFileName, downloadRoot, type Download } from "@waifucave/moss-plugin-sdk";
import { entryData, listEntries } from "../browser/headless/unzip";
import { unpackTarGz } from "../registry/indexes/unpack";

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

/** Writes `data` to a new file at `rel` under `dest` (its folders made), refusing anything already there. */
function writeNew(dest: string, rel: string, data: Uint8Array): void {
  const parts = rel.split("/");
  if (parts.length > 1) mkdirSync(join(dest, ...parts.slice(0, -1)), { recursive: true, mode: 0o755 });
  let fd: number;
  try {
    fd = openSync(join(dest, ...parts), "wx", 0o644);
  } catch (err) {
    return refuse(`${rel} can't be written (${(err as NodeJS.ErrnoException).code ?? "error"}): two entries share its name`);
  }
  try {
    let off = 0;
    while (off < data.byteLength) off += writeSync(fd, data, off, data.byteLength - off);
  } finally {
    closeSync(fd);
  }
}

const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;

/** A zip into `dest`. */
export function unpackZip(zip: Uint8Array, dest: string): void {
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
  mkdirSync(dest, { recursive: true, mode: 0o755 });
  for (const { e, path } of checked) {
    if (e.isDir) {
      mkdirSync(join(dest, ...path.split("/")), { recursive: true, mode: 0o755 });
      continue;
    }
    let data: Uint8Array;
    try {
      data = entryData(zip, e, (d) => Bun.hash.crc32(d), Math.max(1, e.size));
    } catch (err) {
      return refuse(`${path} can't be read (${(err as Error).message.slice(0, 120)})`);
    }
    writeNew(dest, path, data);
  }
}

/** One file of the folder as `.moss-download.json` lists it. */
export interface PlacedFile { path: string; size: number }

/** Every file under `dir`, by its `/` path, refusing any link (none should be there: nothing above makes one). */
export function listFiles(dir: string): PlacedFile[] {
  const out: PlacedFile[] = [];
  const walk = (at: string, rel: string) => {
    for (const name of readdirSync(at).sort()) {
      const full = join(at, name);
      const r = rel === "" ? name : `${rel}/${name}`;
      const st = lstatSync(full);
      if (st.isSymbolicLink()) refuse(`${r} is a link`);
      if (st.isDirectory()) walk(full, r);
      else if (st.isFile()) out.push({ path: r, size: st.size });
      else refuse(`${r} isn't a file or a folder`);
    }
  };
  walk(dir, "");
  return out;
}

/** Unpacks the archive at `archive` (already checked against its pin) as `d.unpack` says into `files` (made here), keeping
 *  only `d.root`'s contents when it names one. `work` is a fresh folder beside `files` for the whole archive. */
export function unpackDownload(archive: string, d: Pick<Download, "url" | "unpack" | "root">, files: string, work: string): PlacedFile[] {
  if (d.unpack === "none") {
    const name = downloadFileName(d.url) ?? refuse("its URL doesn't end in a file name");
    mkdirSync(files, { recursive: true, mode: 0o755 });
    copyFileSync(archive, join(files, name));
    return listFiles(files);
  }
  const all = join(work, "all");
  if (d.unpack === "zip") unpackZip(new Uint8Array(readFileSync(archive)), all);
  else {
    try {
      unpackTarGz(new Uint8Array(readFileSync(archive)), all, { root: "none", maxFiles: UNPACK_MAX_FILES, maxBytes: UNPACK_MAX_BYTES });
    } catch (err) {
      return refuse((err instanceof Error ? err.message : String(err)).replace(/^the download isn't a plugin archive MOSS takes: /, ""));
    }
  }
  mkdirSync(all, { recursive: true });
  let from = all;
  if (d.root !== undefined) {
    const root = downloadRoot(d.root) ?? refuse(`its root ${JSON.stringify(d.root)} isn't a folder path`);
    from = join(all, ...root.split("/"));
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(from);
    } catch {
      return refuse(`it has no folder ${root}`);
    }
    if (!st.isDirectory()) refuse(`${root} in it isn't a folder`);
  }
  renameSync(from, files);
  rmSync(all, { recursive: true, force: true });
  return listFiles(files);
}
