// Windows: what a peer folder's after-walk moved aside is closed to every other account (lane PW, the security reviewer's
// item 5). A file or folder a pool account made keeps its owner and access list when it is renamed into the quarantine,
// and a process of that account knowing the path could open it again (every account may pass through folders it can't
// list). So each entry moved aside, and everything under it, gets the person as its owner and a protected access list of
// the person and SYSTEM alone, the quarantine's own.
//
// Never `icacls /T` (it could follow a junction inside the moved tree and rewrite access lists elsewhere): the tree is
// walked here, never through a link, and each entry is opened ITSELF (`FILE_FLAG_OPEN_REPARSE_POINT`: a link is closed as
// the link, never its target) and set through that handle (`SetSecurityInfo`, which changes that one object and nothing
// below it). Bounded: past `limit` entries, what is left is said.
//
// And `fileNames`: every name a file has on its volume (`FindFirstFileNameW` / `FindNextFileNameW`), so the after-walk
// moves a hard link aside only when one of its other names is held or outside the folder (the Windows reviewer's item 3).
import { lstatSync, readdirSync } from "node:fs";
import { win32 } from "node:path";
import { ffiLib, ffiPtr } from "../platform/ffi";

/** Entries one close may change at most (across the whole moved tree). */
export const CLOSE_LIMIT = 50_000;

const GENERIC = { WRITE_DAC: 0x0004_0000, WRITE_OWNER: 0x0008_0000, READ_CONTROL: 0x0002_0000 };
const FLAGS = { BACKUP_SEMANTICS: 0x0200_0000, OPEN_REPARSE_POINT: 0x0020_0000 };
const SECINFO = { OWNER: 0x1, DACL: 0x4, PROTECTED_DACL: 0x8000_0000 };

function libs() {
  const k = ffiLib("win-close-k32", "kernel32.dll", {
    CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "u64" },
    CloseHandle: { args: ["u64"], returns: "i32" },
    LocalFree: { args: ["u64"], returns: "u64" },
  });
  const a = ffiLib("win-close-adv", "advapi32.dll", {
    ConvertStringSecurityDescriptorToSecurityDescriptorW: { args: ["ptr", "u32", "ptr", "ptr"], returns: "i32" },
    GetSecurityDescriptorOwner: { args: ["u64", "ptr", "ptr"], returns: "i32" },
    GetSecurityDescriptorDacl: { args: ["u64", "ptr", "ptr", "ptr"], returns: "i32" },
    SetSecurityInfo: { args: ["u64", "u32", "u32", "u64", "u64", "u64", "u64"], returns: "u32" },
  });
  return k && a ? { k, a } : null;
}

/** The security the quarantine's entries get: the person owns it; the person and SYSTEM alone, protected. */
export function closedSddl(sid: string): string {
  return `O:${sid}D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;${sid})`;
}

/** The person's own file: theirs alone, protected. */
export function personSddl(sid: string): string {
  return `O:${sid}D:P(A;;FA;;;${sid})`;
}

/** One entry, opened itself (never through a link), given `sid` as owner and the closed access list (or `sddl`'s). Why not, or undefined. */
export function closeOne(path: string, sid: string, sddl: string = closedSddl(sid)): string | undefined {
  const l = libs();
  if (l === null) return "the system's security calls aren't available";
  const sdBuf = new BigUint64Array(1);
  if (l.a.ConvertStringSecurityDescriptorToSecurityDescriptorW!(ffiPtr(Buffer.from(`${sddl}\0`, "utf16le")), 1, ffiPtr(sdBuf), null) === 0) return "its access list couldn't be built";
  const sd = sdBuf[0]!;
  try {
    const owner = new BigUint64Array(1), dacl = new BigUint64Array(1), present = new Int32Array(1), defaulted = new Int32Array(1);
    if (l.a.GetSecurityDescriptorOwner!(sd, ffiPtr(owner), ffiPtr(defaulted)) === 0 || l.a.GetSecurityDescriptorDacl!(sd, ffiPtr(present), ffiPtr(dacl), ffiPtr(defaulted)) === 0 || present[0] === 0 || dacl[0] === 0n) {
      return "its access list couldn't be read back";
    }
    const name = Buffer.from(`\\\\?\\${path}\0`, "utf16le");
    const h = BigInt(l.k.CreateFileW!(ffiPtr(name), GENERIC.WRITE_DAC | GENERIC.WRITE_OWNER | GENERIC.READ_CONTROL, 7, null, 3, FLAGS.BACKUP_SEMANTICS | FLAGS.OPEN_REPARSE_POINT, null) as bigint | number);
    if (h === 0n || h === 0xffff_ffff_ffff_ffffn) return "it couldn't be opened to change its owner and access list";
    try {
      const err = l.a.SetSecurityInfo!(h, 1 /* SE_FILE_OBJECT */, SECINFO.OWNER | SECINFO.DACL | SECINFO.PROTECTED_DACL, owner[0]!, 0n, dacl[0]!, 0n) as number;
      return err === 0 ? undefined : `its owner and access list couldn't be set (error ${err})`;
    } finally { l.k.CloseHandle!(h); }
  } finally { l.k.LocalFree!(sd); }
}

/** Closes `root` (an entry moved aside) and everything under it to every account but the person and SYSTEM. Top-down,
 *  never through a link. Why not all of it, or undefined. `one` is the per-entry call (tests pass a fake). */
export function closeToOthers(root: string, sid: string, o: { limit?: number; one?: (path: string) => string | undefined; lstat?: (p: string) => { isDirectory(): boolean; isSymbolicLink(): boolean } | undefined; list?: (d: string) => string[] | undefined } = {}): string | undefined {
  if (!/^S-1-5-21-[0-9-]+$/.test(sid)) return "the person's SID isn't a local account's";
  const one = o.one ?? ((p: string) => closeOne(p, sid));
  const lstat = o.lstat ?? ((p: string) => { try { return lstatSync(p); } catch { return undefined; } });
  const list = o.list ?? ((d: string) => { try { return readdirSync(d); } catch { return undefined; } });
  let left = o.limit ?? CLOSE_LIMIT;
  const queue = [root];
  for (let i = 0; i < queue.length; i++) {
    if (left-- <= 0) return `more than ${o.limit ?? CLOSE_LIMIT} entries under it`;
    const p = queue[i]!;
    const st = lstat(p);
    if (st === undefined) return `${p} is gone`;
    const bad = one(p);
    if (bad !== undefined) return `${p}: ${bad}`;
    // Closed first, then listed: a folder's own access list is the person's before its children are read.
    if (st.isDirectory() && !st.isSymbolicLink()) {
      const names = list(p);
      if (names === undefined) return `${p} couldn't be listed`;
      for (const n of names) queue.push(win32.join(p, n));
    }
  }
  return undefined;
}

function nameLibs() {
  return ffiLib("win-names-k32", "kernel32.dll", {
    GetVolumePathNameW: { args: ["ptr", "ptr", "u32"], returns: "i32" },
    FindFirstFileNameW: { args: ["ptr", "u32", "ptr", "ptr"], returns: "u64" },
    FindNextFileNameW: { args: ["u64", "ptr", "ptr"], returns: "i32" },
    FindClose: { args: ["u64"], returns: "i32" },
    CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "u64" },
    GetFinalPathNameByHandleW: { args: ["u64", "ptr", "u32", "u32"], returns: "u32" },
    CloseHandle: { args: ["u64"], returns: "i32" },
  });
}

/** Most names one file is asked for (NTFS allows 1,024 per file). */
const NAMES_MAX = 2048;
const NAME_CHARS = 32_768;
const wide = (s: string) => Buffer.from(`${s}\0`, "utf16le");
const unwide = (b: Buffer) => { const s = b.toString("utf16le"); const z = s.indexOf("\0"); return z === -1 ? s : s.slice(0, z); };

const longName = (p: string) => (p.startsWith("\\\\?\\") ? p : `\\\\?\\${p}`);

/** `path` as its volume names it (`GetFinalPathNameByHandleW`, normalized, with its drive letter): links on the way, an
 *  8.3 spelling and a `\\?\` prefix resolved. Undefined when it can't be read or isn't on a lettered drive. */
export function finalPathOf(path: string): string | undefined {
  const l = nameLibs();
  if (l === null) return undefined;
  const h = BigInt(l.CreateFileW!(ffiPtr(wide(longName(path))), 0x80 /* FILE_READ_ATTRIBUTES */, 7, null, 3, FLAGS.BACKUP_SEMANTICS, null) as bigint | number);
  if (h === 0n || h === 0xffff_ffff_ffff_ffffn) return undefined;
  try {
    const buf = Buffer.alloc(2 * NAME_CHARS);
    const n = l.GetFinalPathNameByHandleW!(h, ffiPtr(buf), NAME_CHARS, 0) as number;
    if (n === 0 || n >= NAME_CHARS) return undefined;
    const got = unwide(buf);
    const plain = got.startsWith("\\\\?\\") ? got.slice(4) : got;
    return /^[A-Za-z]:\\/.test(plain) ? plain : undefined;
  } finally { l.CloseHandle!(h); }
}

/** Every name of the file at `path`, full paths on its volume as the volume names them (its final path's drive);
 *  undefined when they can't be read (the caller then fails closed). The cost: one open for its final path, one volume
 *  lookup, one open of the name list, one call per further name. */
export function fileNames(path: string): string[] | undefined {
  const l = nameLibs();
  if (l === null) return undefined;
  const real = finalPathOf(path);
  if (real === undefined) return undefined;
  const vol = Buffer.alloc(2 * 1024);
  if (l.GetVolumePathNameW!(ffiPtr(wide(real)), ffiPtr(vol), 1024) === 0) return undefined;
  const root = unwide(vol).replace(/\\+$/, "");
  if (!/^[A-Za-z]:/.test(root)) return undefined;
  const buf = Buffer.alloc(2 * NAME_CHARS);
  const len = new Uint32Array([NAME_CHARS]);
  const h = BigInt(l.FindFirstFileNameW!(ffiPtr(wide(longName(real))), 0, ffiPtr(len), ffiPtr(buf)) as bigint | number);
  if (h === 0n || h === 0xffff_ffff_ffff_ffffn) return undefined;
  const out: string[] = [];
  try {
    for (;;) {
      const n = unwide(buf);
      if (n === "") return undefined;
      out.push(win32.join(`${root}\\`, n.startsWith("\\") ? n.slice(1) : n));
      if (out.length >= NAMES_MAX) break;
      buf.fill(0);
      len[0] = NAME_CHARS;
      if (l.FindNextFileNameW!(h, ffiPtr(len), ffiPtr(buf)) === 0) break;
    }
  } finally { l.FindClose!(h); }
  return out;
}

/** Opens each folder ITSELF (never through a link) and keeps it open WITHOUT `FILE_SHARE_DELETE`, so no account can rename
 *  or remove it while the handles are held (the drive-root quarantine during an after-walk: the security reviewer's item
 *  2). Entries renamed INTO it still go in (that opens the folder to add a file, which the sharing allows). The release, or
 *  undefined when one can't be opened (none is then held). */
export function holdFolders(paths: readonly string[]): (() => void) | undefined {
  const l = nameLibs();
  if (l === null) return undefined;
  const held: bigint[] = [];
  const release = () => { for (const h of held.splice(0)) l.CloseHandle!(h); };
  for (const p of paths) {
    // FILE_LIST_DIRECTORY (a data access): Windows records a handle's sharing only when it holds one, so a handle with
    // FILE_READ_ATTRIBUTES alone blocks nothing (run 46568026298: the <SID> folder was renamed while "held").
    const h = BigInt(l.CreateFileW!(ffiPtr(wide(longName(p))), 0x1 /* FILE_LIST_DIRECTORY */ | 0x80 /* FILE_READ_ATTRIBUTES */ | 0x10_0000 /* SYNCHRONIZE */, 3 /* READ | WRITE, never DELETE */, null, 3, FLAGS.BACKUP_SEMANTICS | FLAGS.OPEN_REPARSE_POINT, null) as bigint | number);
    if (h === 0n || h === 0xffff_ffff_ffff_ffffn) { release(); return undefined; }
    held.push(h);
  }
  return release;
}
