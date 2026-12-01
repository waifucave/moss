// An in-memory Windows file system for the peer folder's walks (lane PW): case-insensitive names, inodes shared by hard
// links, links (junctions and symbolic links) that lstat follows on the way and never at the last name, renames that carry
// a whole subtree. Every path is a Windows path (`C:\…`); nothing touches the disk.
import { win32 } from "node:path";
import type { WinEntry, WinFs } from "../../src/fence/peer-folder-windows";

interface Inode { ino: bigint; kind: WinEntry["kind"]; dev: bigint; target?: string }
const fold = (p: string) => win32.normalize(p).replace(/[\\/]+$/, "").toLowerCase();

export class FakeWinFs implements WinFs {
  readonly entries = new Map<string, { path: string; node: Inode }>();
  #next = 100n;
  /** Paths whose listing fails (a folder closed to the person), and paths whose lstat fails. */
  readonly unlistable = new Set<string>();
  readonly unstatable = new Set<string>();
  /** Files whose names can't be read (`names` gives undefined). */
  readonly unnamed = new Set<string>();
  /** A rename that throws (with this code) for these sources. */
  readonly failRename = new Map<string, string>();
  readonly renames: [string, string][] = [];

  constructor(readonly dev = 7n) {
    this.#put("C:\\", { ino: 5n, kind: "folder", dev });
  }

  #put(p: string, node: Inode): void { this.entries.set(fold(p), { path: win32.normalize(p), node }); }
  #node(kind: WinEntry["kind"], dev = this.dev, target?: string): Inode { this.#next += 1n; return { ino: this.#next, kind, dev, ...(target ? { target } : {}) }; }

  /** The path with every link on the way (not the last name) replaced by its target. */
  #resolve(p: string): string | undefined {
    const parts = win32.normalize(p).split("\\").filter((x) => x !== "");
    let at = `${parts[0]}\\`;
    for (let i = 1; i < parts.length; i++) {
      const next = win32.join(at, parts[i]!);
      if (i === parts.length - 1) return next;
      const e = this.entries.get(fold(next));
      if (e === undefined) return undefined;
      at = e.node.kind === "link" ? e.node.target! : next;
    }
    return at;
  }

  mkdirp(p: string, dev?: bigint): this {
    const parts = win32.normalize(p).split("\\").filter((x) => x !== "");
    let at = `${parts[0]}\\`;
    for (const n of parts.slice(1)) { at = win32.join(at, n); if (!this.entries.has(fold(at))) this.#put(at, this.#node("folder", dev)); }
    return this;
  }
  file(p: string): this { this.mkdirp(win32.dirname(p)); this.#put(p, this.#node("file")); return this; }
  link(p: string, target: string): this { this.mkdirp(win32.dirname(p)); this.#put(p, this.#node("link", this.dev, target)); return this; }
  hardlink(p: string, to: string): this { const e = this.entries.get(fold(to))!; this.#put(p, e.node); return this; }
  remove(p: string): this { for (const k of [...this.entries.keys()]) if (k === fold(p) || k.startsWith(`${fold(p)}\\`)) this.entries.delete(k); return this; }
  exists(p: string): boolean { return this.entries.has(fold(p)); }
  idOf(p: string): string { const e = this.entries.get(fold(p))!; return `${e.node.dev}:${e.node.ino}`; }

  lstat(p: string): WinEntry | undefined {
    if (this.unstatable.has(fold(p))) return undefined;
    const r = this.#resolve(p);
    const e = r === undefined ? undefined : this.entries.get(fold(r));
    if (e === undefined) return undefined;
    const nlink = BigInt([...this.entries.values()].filter((x) => x.node === e.node).length);
    return { dev: e.node.dev, ino: e.node.ino, nlink, kind: e.node.kind };
  }
  names(p: string): string[] | undefined {
    if (this.unnamed.has(fold(p))) return undefined;
    const r = this.#resolve(p);
    const e = r === undefined ? undefined : this.entries.get(fold(r));
    if (e === undefined || e.node.kind !== "file") return undefined;
    return [...this.entries.values()].filter((x) => x.node === e.node).map((x) => x.path);
  }
  list(d: string): { name: string; kind: WinEntry["kind"] }[] | undefined {
    if (this.unlistable.has(fold(d))) return undefined;
    const r = this.#resolve(win32.join(d, "x"));
    const dir = r === undefined ? undefined : win32.dirname(r);
    const self = dir === undefined ? undefined : this.entries.get(fold(dir));
    if (self === undefined || self.node.kind !== "folder") return undefined;
    return [...this.entries.values()].filter((e) => fold(win32.dirname(e.path)) === fold(dir!) && fold(e.path) !== fold(dir!)).map((e) => ({ name: win32.basename(e.path), kind: e.node.kind }));
  }
  rename(from: string, to: string): void {
    const code = this.failRename.get(fold(from));
    if (code !== undefined) throw Object.assign(new Error(code), { code });
    const src = fold(from);
    if (!this.entries.has(src)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    this.renames.push([from, to]);
    for (const [k, e] of [...this.entries]) {
      if (k !== src && !k.startsWith(`${src}\\`)) continue;
      this.entries.delete(k);
      const moved = win32.normalize(to) + e.path.slice(win32.normalize(from).length);
      this.#put(moved, e.node);
    }
  }
  mkdir(p: string): void {
    if (this.entries.has(fold(p))) throw Object.assign(new Error("EEXIST"), { code: "EEXIST" });
    if (!this.entries.has(fold(win32.dirname(p)))) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    this.#put(p, this.#node("folder"));
  }
}
