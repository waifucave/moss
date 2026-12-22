// The unpacker for a plugin download (spec §5.1: "A version downloads as a `.tar.gz` whose tree hash must match"; an
// npm package the same). MOSS's own reader, no `tar` program and no library: a downloaded archive is untrusted.
//
// * gzip, inflated with a cap on what comes out (`maxOutputLength`), so a small archive can't fill the disk.
// * tar (ustar, with pax `path` and GNU long names): regular files and directories only; a folder entry is checked
//   and counted but never made (only the folders files sit in are, so nothing unhashed lands). A link, a device, a FIFO,
//   a sparse or any other kind of entry refuses the whole archive; so does a checksum that doesn't match.
// * Paths: relative, `/`-separated, no `..`, no empty or `.` part, no backslash, no NUL or control character, at most
//   1024 characters and 32 deep. A path given twice, one under a path that is a file, or one the tree hash leaves
//   out (`.git/`, `.DS_Store`, `Thumbs.db`: it would be installed unchecked) refuses it.
// * Written into a fresh folder only (each file created exclusively, so on a case-insensitive disk `A` and `a` clash
//   and refuse it), its mode 0644, or 0755 when the archive marks it executable (the tree hash keeps that bit).
// * Bounded: `INSTALL_MAX_FILES` files and `INSTALL_MAX_BYTES` bytes, as a folder install.
// * Its root: the archive's files, or the one folder they all sit in (`package/` for npm), whichever holds
//   `moss.json`. The tree hash, checked after, decides what's installed.
import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { isTreeHashExcluded, MANIFEST_FILE } from "@waifucave/moss-plugin-sdk";
import { ContractError } from "../../contracts/common";
import { INSTALL_MAX_BYTES, INSTALL_MAX_FILES } from "../install-folder";
import { markExecutable } from "../exec-mark";

/** The tar reader's own pieces, which the plugin downloads' streamed reader (`plugin-downloads/tar-stream.ts`) shares, so
 *  both judge a header the same way. */
export const BLOCK = 512;
export const PATH_MAX = 1024;
export const DEPTH_MAX = 32;

const bad = (why: string): never => {
  throw new ContractError("invalid", `the download isn't a plugin archive MOSS takes: ${why}`);
};

export function field(h: Uint8Array, at: number, len: number): string {
  const end = h.subarray(at, at + len).indexOf(0);
  return new TextDecoder("utf-8", { fatal: false }).decode(h.subarray(at, end === -1 ? at + len : at + end));
}

export function octal(h: Uint8Array, at: number, len: number): number {
  // A base-256 number (high bit set) is never needed for a plugin's sizes: refused.
  if ((h[at]! & 0x80) !== 0) bad("a size or mode in base-256");
  const text = field(h, at, len).trim();
  if (text === "") return 0;
  if (!/^[0-7]+$/.test(text)) bad("a header number that isn't octal");
  return parseInt(text, 8);
}

export function checksumOk(h: Uint8Array): boolean {
  const want = octal(h, 148, 8);
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i]!;
  return sum === want;
}

/** A path as the archive gives it, checked: relative, `/`-separated, nothing that leaves the folder. */
export function safeArchivePath(raw: string): string {
  // `./a/b` is `a/b` (`tar -C dist .` writes every name so).
  let p = raw.replace(/^(\.\/)+/, "");
  p = p.replace(/\/+$/, "");
  // eslint-disable-next-line no-control-regex
  if (p === "" || p.length > PATH_MAX || p.includes("\\") || /[\u0000-\u001f\u007f]/.test(p) || p.startsWith("/")) bad(`the path ${JSON.stringify(raw.slice(0, 200))}`);
  const parts = p.split("/");
  if (parts.length > DEPTH_MAX || parts.some((x) => x === "" || x === "." || x === "..")) bad(`the path ${JSON.stringify(raw.slice(0, 200))}`);
  return p;
}

/** Whether a folder entry names the archive's own top (`./`, `.`, as `tar -C dist .` writes first): skipped, not refused. */
export function isTopFolder(raw: string): boolean {
  const p = raw.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  return p === "" || p === ".";
}

/** pax records (`<len> <key>=<value>\n`, `len` counting BYTES, the record's own included): parsed over the raw
 *  bytes, each value decoded (UTF-8) only once its record is cut out, so a non-ASCII name shifts nothing. */
export function paxPath(data: Uint8Array): string | undefined {
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  let at = 0;
  let path: string | undefined;
  while (at < data.byteLength) {
    let sp = at;
    while (sp < data.byteLength && data[sp] !== 0x20) sp++;
    if (sp >= data.byteLength) break;
    const lenText = String.fromCharCode(...data.subarray(at, sp));
    if (!/^[1-9][0-9]{0,7}$/.test(lenText)) bad("a pax header");
    const len = Number(lenText);
    const end = at + len;
    if (end > data.byteLength || data[end - 1] !== 0x0a) bad("a pax header");
    const rec = data.subarray(sp + 1, end - 1);
    const eq = rec.indexOf(0x3d);
    if (eq <= 0) bad("a pax header");
    let key: string;
    let value: string;
    try {
      key = utf8.decode(rec.subarray(0, eq));
      value = utf8.decode(rec.subarray(eq + 1));
    } catch {
      return bad("a pax header that isn't UTF-8");
    }
    if (key === "path") path = value;
    // `linkpath` only matters to a link, which is refused anyway; sizes and times beyond ustar's aren't needed.
    if (key === "size") bad("a pax size");
    at = end;
  }
  return path;
}

export interface UnpackLimits {
  maxFiles?: number;
  maxBytes?: number;
  /** What marks the archive's root: the plugin manifest (default), or `package.json`, for an npm package that isn't a
   *  plugin (an agent adapter MOSS provides, `agents/adapter/store.ts`); or `none`, for a plugin's pinned download
   *  (`plugin-downloads/`): every file, as the archive lays it out, with no marker looked for and no name left out (no
   *  tree hash checks it: its own SHA-256 was checked before it was unpacked). */
  root?: "plugin" | "package" | "none";
}

/** Unpacks a `.tar.gz` into `dest` (a fresh, empty folder) and gives back the folder that holds `moss.json` (or
 *  `package.json`, `limits.root: "package"`; with `limits.root: "none"`, `dest` with every file). Throws
 *  `ContractError` (`invalid`) with why. */
export function unpackTarGz(gz: Uint8Array, dest: string, limits: UnpackLimits = {}): string {
  let tar: Uint8Array;
  try {
    tar = gunzipSync(gz, { maxOutputLength: tarInflateCap(limits) });
  } catch (err) {
    return bad(`it doesn't inflate (${(err as Error).message.slice(0, 120)})`);
  }
  const read = readTar(tar, limits);
  mkdirSync(dest, { recursive: true, mode: 0o700 });
  for (const f of read.files) {
    const parts = f.rel.split("/");
    if (parts.length > 1) mkdirSync(join(dest, ...parts.slice(0, -1)), { recursive: true, mode: 0o755 });
    let fd: number;
    try {
      // Created, never opened over: a clash on a case-insensitive disk (or anything already there) refuses it.
      fd = openSync(join(dest, ...parts), "wx", f.exec ? 0o755 : 0o644);
    } catch (err) {
      return bad(`${f.rel} can't be written (${(err as NodeJS.ErrnoException).code ?? "error"})`);
    }
    try {
      let off = 0;
      while (off < f.data.byteLength) off += writeSync(fd, f.data, off, f.data.byteLength - off);
    } finally {
      closeSync(fd);
    }
    // Windows has no mode to keep the archive's executable bit in; it is kept with the file (`exec-mark.ts`).
    if (f.exec) markExecutable(join(dest, ...parts));
  }
  return dest;
}

/** The most a `.tar.gz` may inflate to under these limits: the files' bytes, plus at most a block per entry and padding for
 *  the tar framing. */
export function tarInflateCap(limits: UnpackLimits = {}): number {
  return (limits.maxBytes ?? INSTALL_MAX_BYTES) + ((limits.maxFiles ?? INSTALL_MAX_FILES) + 2) * BLOCK * 2;
}

/** A file of an inflated tar to write: its path under the folder (its root stripped), its bytes and whether it is
 *  executable. */
export interface TarFile { rel: string; data: Uint8Array; exec: boolean }

/** Reads an inflated tar with every check `unpackTarGz` makes (the header checksums, the kinds of entry, the paths, the
 *  caps, a path twice or under a file, the root's marker) and gives the files to write, in the archive's order, writing
 *  nothing. Throws `ContractError` (`invalid`) with why. */
export function readTar(tar: Uint8Array, limits: UnpackLimits = {}): { files: TarFile[] } {
  const maxBytes = limits.maxBytes ?? INSTALL_MAX_BYTES;
  const maxFiles = limits.maxFiles ?? INSTALL_MAX_FILES;
  const files = new Map<string, { data: Uint8Array; exec: boolean }>();
  const dirs = new Set<string>();
  let total = 0;
  let at = 0;
  let longName: string | undefined;
  let paxName: string | undefined;
  for (;;) {
    if (at + BLOCK > tar.length) bad("it ends before its end marker");
    const h = tar.subarray(at, at + BLOCK);
    if (h.every((b) => b === 0)) break;
    if (!checksumOk(h)) bad("a header's checksum doesn't match");
    const type = String.fromCharCode(h[156]!);
    const size = octal(h, 124, 12);
    const mode = octal(h, 100, 8);
    const dataAt = at + BLOCK;
    const next = dataAt + Math.ceil(size / BLOCK) * BLOCK;
    if (next > tar.length) bad("an entry runs past the end");
    const data = tar.subarray(dataAt, dataAt + size);
    at = next;
    if (type === "x") {
      paxName = paxPath(data);
      continue;
    }
    if (type === "L") {
      longName = new TextDecoder().decode(data).replace(/\0+$/, "");
      continue;
    }
    if (type === "g") continue; // a global pax header: nothing in it is used
    const magic = field(h, 257, 6);
    const prefix = magic.startsWith("ustar") ? field(h, 345, 155) : "";
    const rawName = paxName ?? longName ?? (prefix !== "" ? `${prefix}/${field(h, 0, 100)}` : field(h, 0, 100));
    paxName = undefined;
    longName = undefined;
    if (type === "5" && isTopFolder(rawName)) continue; // the archive's own top folder: nothing to make
    const path = safeArchivePath(rawName);
    // What the tree hash leaves out (`.git/`, `.DS_Store`, `Thumbs.db`) would be installed unchecked: refused.
    if (limits.root !== "none" && isTreeHashExcluded(path)) bad(`${path} is something the tree hash leaves out, so it can't be checked`);
    if (type === "5") {
      // A folder entry is checked and dropped: only files' parents are made. An empty folder isn't in the tree hash,
      // so one would land unchecked, and folder headers would cost nothing against the caps. They count as entries.
      if (files.has(path)) bad(`${path} is both a file and a folder`);
      dirs.add(path);
      if (files.size + dirs.size > maxFiles) bad(`it holds more than ${maxFiles} entries`);
      continue;
    }
    if (type !== "0" && type !== "\0" && type !== "7") bad(`${path} isn't a regular file or a folder (type ${JSON.stringify(type)})`);
    if (files.has(path) || dirs.has(path)) bad(`${path} is in it twice`);
    total += size;
    if (total > maxBytes) bad(`it holds more than ${Math.round(maxBytes / (1024 * 1024))} MB`);
    if (files.size + dirs.size + 1 > maxFiles) bad(`it holds more than ${maxFiles} ${dirs.size > 0 ? "entries" : "files"}`);
    files.set(path, { data, exec: (mode & 0o111) !== 0 });
  }
  // No file under a path that is a file.
  for (const p of [...files.keys(), ...dirs]) {
    const parts = p.split("/");
    for (let i = 1; i < parts.length; i++) if (files.has(parts.slice(0, i).join("/"))) bad(`${p} is under a file`);
  }
  // Its root: the archive's top, or the one folder everything sits in.
  let root = "";
  const marker = limits.root === "package" ? "package.json" : MANIFEST_FILE;
  if (limits.root !== "none" && !files.has(marker)) {
    const tops = new Set([...files.keys()].map((p) => p.split("/")[0]!));
    const only = tops.size === 1 ? [...tops][0]! : undefined;
    if (only === undefined || !files.has(`${only}/${marker}`)) bad(`it has no ${marker} at its top or in its one folder`);
    root = only!;
  }
  const strip = (p: string) => (root === "" ? p : p.slice(root.length + 1));
  const out: TarFile[] = [];
  for (const [p, f] of files) {
    if (root !== "" && !p.startsWith(`${root}/`)) continue;
    out.push({ rel: strip(p), data: f.data, exec: f.exec });
  }
  return { files: out };
}
