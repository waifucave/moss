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

/** One entry, opened itself (never through a link), given `sid` as owner and the closed access list. Why not, or undefined. */
function closeOne(path: string, sid: string): string | undefined {
  const l = libs();
  if (l === null) return "the system's security calls aren't available";
  const sdBuf = new BigUint64Array(1);
  if (l.a.ConvertStringSecurityDescriptorToSecurityDescriptorW!(ffiPtr(Buffer.from(`${closedSddl(sid)}\0`, "utf16le")), 1, ffiPtr(sdBuf), null) === 0) return "its access list couldn't be built";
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
