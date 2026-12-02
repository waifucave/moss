// macOS: A SESSION MOUNT READ BACK FROM THE MOUNT TABLE (lane XC's engine slice 4; the security review's condition 3):
// `getfsstat` with `MNT_NOWAIT` returns the kernel's table as it is, without asking any file system (a `statfs` on an
// NFS point could wait on its server; the engine never makes a call that reaches a mount). The live folder counts only
// when an entry is mounted on EXACTLY the point's path as the engine made it, is `nfs`, and is mounted from
// `localhost:/…` naming this mount's id; any other recorded path is no mount.
import { ffiLib, ffiPtr } from "../platform/ffi";
import type { MountHandle } from "./manager";

/** One entry of the table. */
export interface MountEntry {
  fstype: string;
  from: string;
  on: string;
  /** `f_fsid`'s two words (signed 32-bit), as the helper's `--unmount --fsid <v0>:<v1>` names the entry. Absent in a
   *  table a test makes by hand. */
  fsid?: [number, number];
}

// `struct statfs` (64-bit inodes, the only layout on arm64 and the default since 10.6): 2168 bytes.
const STATFS_SIZE = 2168;
const FSID = 48; // fsid_t: int32_t val[2]
const FSTYPENAME = 72; // char[16]
const MNTONNAME = 88; // char[1024]
const MNTFROMNAME = 1112; // char[1024]
const MNT_NOWAIT = 2;

function lib() {
  return ffiLib("mount-table-darwin", "/usr/lib/libSystem.B.dylib", {
    // x86_64 names the 64-bit-inode call `getfsstat$INODE64`; arm64 has only this one.
    [process.arch === "x64" ? "getfsstat$INODE64" : "getfsstat"]: { args: ["ptr", "i32", "i32"], returns: "i32" },
  });
}

const cString = (buf: Uint8Array, at: number, max: number): string => {
  const end = buf.subarray(at, at + max).indexOf(0);
  return new TextDecoder().decode(buf.subarray(at, end < 0 ? at + max : at + end));
};

/** The kernel's mount table, read without waiting on any file system; undefined off macOS or when it can't be read. */
export function mountTable(): MountEntry[] | undefined {
  if (process.platform !== "darwin") return undefined;
  const l = lib();
  const call = l?.[process.arch === "x64" ? "getfsstat$INODE64" : "getfsstat"];
  if (call === undefined) return undefined;
  for (let tries = 0; tries < 3; tries++) {
    const n = call(null, 0, MNT_NOWAIT) as number;
    if (n <= 0) return undefined;
    const room = n + 8; // mounts may appear between the two calls
    const buf = new Uint8Array(room * STATFS_SIZE);
    const got = call(ffiPtr(buf), buf.length, MNT_NOWAIT) as number;
    if (got < 0) return undefined;
    if (got >= room) continue; // the table grew past the room: read it again
    const out: MountEntry[] = [];
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let i = 0; i < got; i++) {
      const at = i * STATFS_SIZE;
      out.push({
        fstype: cString(buf, at + FSTYPENAME, 16), on: cString(buf, at + MNTONNAME, 1024), from: cString(buf, at + MNTFROMNAME, 1024),
        fsid: [view.getInt32(at + FSID, true), view.getInt32(at + FSID + 4, true)],
      });
    }
    return out;
  }
  return undefined;
}

/** The one entry mounted on exactly `point` (undefined when none, or when more than one is stacked there, or the table
 *  can't be read). */
export function macosEntryAt(point: string, table: () => MountEntry[] | undefined = mountTable): MountEntry | undefined {
  const on = (table() ?? []).filter((e) => e.on === point);
  return on.length === 1 ? on[0] : undefined;
}

/** The entry of the volume `path` lies on: the one mounted on the longest leading part of it (the table read without
 *  waiting). Undefined when the table can't be read. */
export function volumeOf(path: string, table: () => MountEntry[] | undefined = mountTable): MountEntry | undefined {
  const t = table();
  if (t === undefined) return undefined;
  let best: MountEntry | undefined;
  for (const e of t) {
    const under = e.on === "/" || path === e.on || path.startsWith(`${e.on}/`);
    if (under && (best === undefined || e.on.length > best.on.length)) best = e;
  }
  return best;
}

/** Whether `e` is a MOSS helper's NFS mount (`localhost:/moss-…`, the helper's own source name). */
export function isMossNfs(e: MountEntry): boolean {
  return e.fstype === "nfs" && e.from.startsWith("localhost:/moss-");
}

/** The manager's `verify` on macOS: this mount, and only it, is on exactly `point`. */
export function macosMountIsAt(point: string, handle: Pick<MountHandle, "mountId">, table: () => MountEntry[] | undefined = mountTable): boolean {
  const entries = table();
  if (entries === undefined) return false;
  const on = entries.filter((e) => e.on === point);
  if (on.length !== 1) return false; // none, or something stacked over it
  const e = on[0]!;
  return e.fstype === "nfs" && e.from.startsWith("localhost:/") && e.from.includes(handle.mountId);
}
