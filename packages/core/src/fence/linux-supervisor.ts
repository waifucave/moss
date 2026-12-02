// The Linux sandbox's supervisor (spec item 1116): a seccomp user-notification filter over the sandboxed
// command that refuses planted startup files no mount can cover — the fenced login-start files that don't exist
// yet, so no read-only bind can name them. The filter traps the path-taking mutating syscalls (openat and the older
// open, creat, mkdir(at), rename(at)(2), link(at), symlink(at), mknodat and openat2); reads pass untouched. Each
// trapped call is judged in userspace against the supervised folders: a write into one is refused with EACCES,
// everything else continues.
//
// Soundness notes, measured against the kernel's own header (`include/uapi/linux/seccomp.h`):
//   * every decision re-checks the notification id (`SECCOMP_IOCTL_NOTIF_ID_VALID`) immediately before answering it,
//     so a dead target (and a recycled pid) never gets an answer meant for someone else;
//   * the target's path is resolved relative to its own dirfd through `/proc/<pid>/fd`, never trusting a bare
//     relative path (the header's warning stands: a traced thread can rewrite its pointed-to arguments while the
//     supervisor reads them, so this is defense in depth behind the mounts, the belt check, and the fence itself —
///     not a proof).
// Where user-notify is unavailable (a kernel or arch this build doesn't cover: only x86-64 today) the sandbox runs
// without the supervisor and the belt below still quarantines anything planted.
import { closeSync, constants as fsConstants, existsSync, fchmodSync, fstatSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, writeSync } from "node:fs";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { ffiLib, ffiPtr } from "../platform/ffi";
import { sendFds } from "./socket-table";

/** This machine's supervisor arch, or null where there is none (x86-64 measured live; arm64 by table). */
export function supervisorArch(arch: string = process.arch): "x64" | "arm64" | null {
  return arch === "x64" ? "x64" : arch === "arm64" ? "arm64" : null;
}

/** A trapped syscall: which argument holds the dir fd (-1 for none: AT_FDCWD), which hold paths, for an
 *  open-like call how to tell a write from a read (`open` for open/openat/openat2, `creat` for creat which always
 *  writes, `mutate` for the rest which always change the tree), which argument (if any) holds an open_how struct,
 *  and which argument (if any) holds the *at flags word (absent on legacy rename/renameat/link: always 0). */
export interface TrapSpec {
  readonly nr: number;
  readonly dirfd: number;
  readonly paths: readonly number[];
  readonly kind: "open" | "creat" | "mutate" | "socket";
  readonly how?: number;
  readonly flagsAt?: number;
}

/** The mutating path syscalls and their arguments on x86-64 (`asm/unistd_64.h`). symlinkat's linkpath is its
 *  third argument (its dirfd its second): checking the target would refuse ordinary links to odd names. */
const TRAPS_X64: readonly TrapSpec[] = [
  { nr: 257, dirfd: 0, paths: [1], kind: "open" }, // openat
  { nr: 437, dirfd: 0, paths: [1], kind: "open", how: 2 }, // openat2
  { nr: 2, dirfd: -1, paths: [0], kind: "open" }, // open
  { nr: 85, dirfd: -1, paths: [0], kind: "creat" }, // creat
  { nr: 258, dirfd: 0, paths: [1], kind: "mutate" }, // mkdirat
  { nr: 83, dirfd: -1, paths: [0], kind: "mutate" }, // mkdir
  { nr: 259, dirfd: 0, paths: [1], kind: "mutate" }, // mknodat
  { nr: 133, dirfd: -1, paths: [0], kind: "mutate" }, // mknod
  { nr: 316, dirfd: 0, paths: [1, 3], kind: "mutate", flagsAt: 4 }, // renameat2
  { nr: 264, dirfd: 0, paths: [1, 3], kind: "mutate" }, // renameat (no flags)
  { nr: 82, dirfd: -1, paths: [0, 1], kind: "mutate" }, // rename (no flags). 82: the table had 38, which is setitimer on x86-64, so rename(2) (glibc, Python, libuv, Rust std) was never trapped
  { nr: 265, dirfd: 0, paths: [1, 3], kind: "mutate", flagsAt: 4 }, // linkat
  { nr: 86, dirfd: -1, paths: [0, 1], kind: "mutate" }, // link (no flags)
  { nr: 266, dirfd: 1, paths: [2], kind: "mutate" }, // symlinkat (target, newdirfd, linkpath)
  { nr: 88, dirfd: -1, paths: [1], kind: "mutate" }, // symlink (target, linkpath): only the linkpath is walked
];

/** The same on arm64 (`asm-generic/unistd.h`): only the `*at` forms and openat2 exist there — no legacy
 *  open/creat/mkdir/mknod/rename/link/symlink. Untested live (an arm64 live check is on the owner's list). */
const TRAPS_ARM64: readonly TrapSpec[] = [
  { nr: 56, dirfd: 0, paths: [1], kind: "open" }, // openat
  { nr: 437, dirfd: 0, paths: [1], kind: "open", how: 2 }, // openat2
  { nr: 34, dirfd: 0, paths: [1], kind: "mutate" }, // mkdirat
  { nr: 33, dirfd: 0, paths: [1], kind: "mutate" }, // mknodat
  { nr: 276, dirfd: 0, paths: [1, 3], kind: "mutate", flagsAt: 4 }, // renameat2 (276 in asm-generic; 382 is the 32-bit ARM number the table had)
  { nr: 38, dirfd: 0, paths: [1, 3], kind: "mutate" }, // renameat (no flags)
  { nr: 37, dirfd: 0, paths: [1, 3], kind: "mutate", flagsAt: 4 }, // linkat
  { nr: 36, dirfd: 1, paths: [2], kind: "mutate" }, // symlinkat (target, newdirfd, linkpath)
];

/** The trapped syscalls for an arch, or null where there is no supervisor. */
export function trapTable(arch: string = process.arch): readonly TrapSpec[] | null {
  if (arch === "x64") return TRAPS_X64;
  if (arch === "arm64") return TRAPS_ARM64;
  return null;
}

/** `bind` and `connect` (a socket's descriptor, an address in the caller's memory, its length), trapped only where the sandbox lets a command use Unix sockets
 *  of its own (`buildUserNotifFilter` with `sockets`): each is answered by the supervisor on the caller's own socket, never continued, since the kernel would read the
 *  address again after the answer (`performSocket`). */
const SOCKET_TRAPS_X64: readonly TrapSpec[] = [
  { nr: 42, dirfd: -1, paths: [], kind: "socket" }, // connect
  { nr: 49, dirfd: -1, paths: [], kind: "socket" }, // bind
];
const SOCKET_TRAPS_ARM64: readonly TrapSpec[] = [
  { nr: 203, dirfd: -1, paths: [], kind: "socket" }, // connect
  { nr: 200, dirfd: -1, paths: [], kind: "socket" }, // bind
];
export function socketTrapTable(arch: string = process.arch): readonly TrapSpec[] | null {
  if (arch === "x64") return SOCKET_TRAPS_X64;
  if (arch === "arm64") return SOCKET_TRAPS_ARM64;
  return null;
}

/** seccomp classic BPF that traps the table above with `SECCOMP_RET_USER_NOTIF` and allows everything else.
 *  Syscall numbers with the x32 bit (>= 0x40000000) and any other architecture are refused with EPERM first:
 *  otherwise an x32 `openat` (same arch, different number) would sail past the traps. Null where there is no
 *  supervisor. */
export function buildUserNotifFilter(arch: string = process.arch, o: { sockets?: boolean; paths?: boolean; belt?: boolean } = {}): Buffer | null {
  const full = trapTable(arch);
  if (full === null) return null;
  // `paths: false`: only the Unix socket calls are trapped (a supervisor INSIDE another sandbox that holds paths itself, the agent runtime's), and with `belt` the calls that MOVE or LINK a name
  // too (the two-path rename and link calls), so that a socket of the person's can't be moved or linked into the command's socket folder (`sourceIsOutsideSocket`); nothing else of the path table.
  const base = o.paths === false ? (o.belt === true ? full.filter((t) => t.kind === "mutate" && t.paths.length === 2) : []) : full;
  const traps = o.sockets === true ? [...base, ...(socketTrapTable(arch) ?? [])] : base;
  const LD = 0x20, JEQ = 0x15, JGE = 0x35, RET = 0x06;
  const ALLOW = 0x7fff0000, NOTIF = 0x7fc00000, EPERM = 0x00050001;
  const AUDIT = arch === "arm64" ? 0xc00000b7 : 0xc000003e;
  const X32 = 0x40000000;
  const k = traps.length;
  if (k + 8 > 255) throw new Error(`the trap table has ${k} calls: a classic-BPF jump is one byte, so the filter builder cannot place more than ${255 - 8}`);
  const ENOSYS_RET = 0x00050026; // SECCOMP_RET_ERRNO | ENOSYS: what a kernel without io_uring answers, so a program falls back to its other I/O. A second line only: the inner unix-socket filter (seccomp.ts, installed later, so it runs first) answers EPERM today.
  const IO_URING_SETUP = 425; // the same number on x86-64 and arm64
  // 0: the architecture; 1: wrong arch goes to EPERM; 2: the call number; 3: x32 numbers go to EPERM;
  // 4..: one JEQ per trapped call, each jumping forward to the trap; then `io_uring_setup` answered ENOSYS (io_uring does file I/O the traps never see, so a ring can't be made);
  // then `open_by_handle_at` answered EPERM, then allow, trap, EPERM.
  // `open_by_handle_at` opens an EXISTING file with no path, so the open trap never sees it. Since Linux 6.10 its permission check is capabilities over the mount's own user namespace, and a
  // command that makes a user and mount namespace (allowed here) could pass a mount descriptor for the read-write home and open a held file for writing under its read-only bind. Nothing a
  // shell legitimately needs uses it: refused with EPERM, before anything else.
  const OPEN_BY_HANDLE_AT = arch === "arm64" ? 265 : 304;
  const prog: [number, number, number, number][] = [
    [LD, 0, 0, 4],
    [JEQ, 0, k + 8, AUDIT],
    [LD, 0, 0, 0],
    [JGE, k + 6, 0, X32],
  ];
  traps.forEach((t, i) => prog.push([JEQ, k + 4 - i, 0, t.nr]));
  prog.push([JEQ, 0, 1, OPEN_BY_HANDLE_AT]);
  prog.push([RET, 0, 0, EPERM]);
  prog.push([JEQ, 0, 1, IO_URING_SETUP]);
  prog.push([RET, 0, 0, ENOSYS_RET]);
  prog.push([RET, 0, 0, ALLOW]);
  prog.push([RET, 0, 0, NOTIF]);
  prog.push([RET, 0, 0, EPERM]);
  const b = Buffer.alloc(prog.length * 8);
  prog.forEach(([code, jt, jf, v], i) => { b.writeUInt16LE(code, i * 8); b.writeUInt8(jt, i * 8 + 2); b.writeUInt8(jf, i * 8 + 3); b.writeUInt32LE(v >>> 0, i * 8 + 4); });
  return b;
}

/** Flags that make an open a write (`O_ACCMODE` and the creating/truncating flags). */
const O_WRONLY = 0o1, O_RDWR = 0o2, O_CREAT = 0o100, O_TRUNC = 0o1000, O_APPEND = 0o2000;
const O_NOCTTY = 0o400;
const O_CLOEXEC = 0o2000000, O_EXCL = 0o200, O_PATH = 0o10000000;
/** O_NOFOLLOW and therefore O_TMPFILE (`__O_TMPFILE|O_DIRECTORY`) differ by platform (i386 values on some ARM
 *  kernels): always take them from the platform's own constants, never hardcode them. Everything else above is
 *  universal across the platforms MOSS ships (verified against both). */
const O_NOFOLLOW: number = fsConstants.O_NOFOLLOW as number;
const O_TMPFILE: number = (0o20000000 | (fsConstants.O_DIRECTORY as number)) >>> 0;
const AT_FDCWD = -100, AT_SYMLINK_NOFOLLOW = 0x100, AT_SYMLINK_FOLLOW = 0x400;
/** openat2 resolve flags (linux/openat2.h) the walk must not silently ignore. */
const RESOLVE_BENEATH = 0x08, RESOLVE_IN_ROOT = 0x10;

/** Whether an open-like call writes, from its flags word (openat2's comes from its open_how). */
export function openWrites(flags: bigint): boolean {
  const f = Number(flags & 0xffffffffffffffffn);
  return (f & 0o3) !== 0 || (f & (O_CREAT | O_TRUNC | O_APPEND)) !== 0 || (f & O_TMPFILE) !== 0;
}

/** Case- and Unicode-insensitive name compare, the way the disks fold. */
export function foldName(s: string): string {
  return s.normalize("NFC").toUpperCase().toLowerCase();
}

/** Splits a raw path into parent and final name, dropping trailing slashes (the kernel ignores them except to
 *  require a directory, which it reports itself). Never empty-names a real final component. */
export function splitParent(path: string): { dir: string; name: string } {
  const absolute = path.startsWith("/");
  const t = path.replace(/\/+$/, "");
  if (t === "" || t === "/") return { dir: absolute ? "/" : "", name: "" };
  const i = t.lastIndexOf("/");
  if (i < 0) return { dir: "", name: t };
  if (i === 0) return { dir: "/", name: t.slice(1) };
  return { dir: t.slice(0, i), name: t.slice(i + 1) };
}

/** Which mode this kernel's sandbox runs in, decided by PROBING (never by a version string): `names` when the supervisor can do everything the nothing-made-in-the-home mode needs
 *  (`pidfd_open` and `pidfd_getfd` for the caller's own descriptors; the add-descriptor ioctl the supervisor's performed opens already depend on is older than neither of them), else
 *  `placeholders`: the older mode, exactly as before (holder folders, empty start files, read-only binds, decide-only traps). The probe runs once per engine. */
export interface SandboxMode { readonly mode: "names" | "placeholders"; readonly why: string }
let probedMode: SandboxMode | undefined;
export function probeSandboxMode(): SandboxMode {
  if (probedMode !== undefined) return probedMode;
  const old = (why: string): SandboxMode => (probedMode = { mode: "placeholders", why });
  try {
    const lib = openSupervisorLib();
    if (lib === null) return old("no libc through ffi");
    const SYS_PIDFD_OPEN = 434, SYS_PIDFD_GETFD = 438;
    const pidfd = Number(lib.syscall(SYS_PIDFD_OPEN, lib.getpid() as number, 0, null));
    if (pidfd < 0) return old(errNo(lib) === 38 ? "this kernel has no pidfd_open" : `pidfd_open failed (errno ${errNo(lib)})`);
    try {
      const r = Number(lib.syscall(SYS_PIDFD_GETFD, pidfd, 0, null)); // our own stdin: any answer but ENOSYS means the call exists
      if (r >= 0) { try { closeSync(r); } catch { /* probe fd */ } } else if (errNo(lib) === 38) return old("this kernel has no pidfd_getfd");
    } finally { try { closeSync(pidfd); } catch { /* probe fd */ } }
    return (probedMode = { mode: "names", why: "pidfd_open and pidfd_getfd are there" });
  } catch (e) {
    return old(`the probe failed (${e instanceof Error ? e.message : String(e)})`);
  }
}

/** Links the walk will follow on one path, as the kernel's own limit (ELOOP past it). */
const WALK_LINK_HOPS = 40;

/** Opens the directory holding the final name, component by component, on OUR handles: each step opens with O_PATH|O_NOFOLLOW (never blocking), so the object looked at is the very
 *  object held. A component that is a symlink is RESOLVED, not refused (a pnpm `node_modules` is symlinked folders; `~/work -> /mnt/data/work`): its text is read from the handle of the
 *  link itself (`readlinkat(fd, "")`, so a link swapped after the open can't change what was read), and the walk goes on from the link's own folder (a relative text) or from the target's
 *  root (an absolute one: needs `procFd`, else the walk fails closed), at most 40 links, `..` taken on the walked handles and never as text. Every check the callers make (the held names,
 *  the belt, the mount ids, the sockets' folders) is on the handle the walk ends at, the place the call REALLY lands, and the operation is performed on that handle: nothing is looked up
 *  again by name afterwards, so a link retargeted during or after the walk can't move where the call lands. The kernel still applies the target's mounts at every step. The base is
 *  consumed; the caller closes the returned parent. Returns the kernel's errno on failure (`visit`, when given, is asked about each component (never `..`) from the handle it is looked up in, and `true` stops the walk with WALK_STOPPED; at most WALK_COMPONENT_CAP components in all). (The LAST component, the final name, is not resolved here: a rename or a link of it acts on the link itself.) */
/** Most components one walk handles in all, the links' own components put back on the queue included: past it the walk stops with ENAMETOOLONG. */
export const WALK_COMPONENT_CAP = 4096;
/** Why a walk ended early. `judged` is set only when it ended at a component that does not exist (ENOENT: `rest` is that component and everything after it, `handlePath` the last folder the walk really
 *  reached, when a `visit` callback was given) or at a file where a folder was needed (ENOTDIR): everything up to it was asked of `visit`. Every other ending (the component cap, ELOOP, EACCES, anything) is
 *  not judged: a caller that guards a name must treat it as a refusal. */
export interface WalkFailure { readonly errno: number; readonly judged?: true; readonly rest?: readonly string[]; readonly handlePath?: string }
/** The errno `openParentDir` gives back when its `visit` callback stopped the walk. */
export const WALK_STOPPED = -1;

export function openParentDir(lib: SupervisorLib, baseFd: number, dir: string, procFd = -1, visit?: (parentFd: number, name: string) => boolean): { parentFd: number } | WalkFailure {
  if (dir === "") return { parentFd: baseFd };
  let queue = dir.split("/").filter((c) => c !== "" && c !== ".");
  let cur = baseFd;
  let hops = 0;
  const fail = (errno: number): { errno: number } => { try { closeSync(cur); } catch { /* gone */ } return { errno }; };
  let walked = 0;
  while (queue.length > 0) {
    const c = queue.shift()!;
    if (++walked > WALK_COMPONENT_CAP) return fail(36); // ENAMETOOLONG
    if (visit !== undefined && c !== ".." && visit(cur, c)) return fail(WALK_STOPPED); // the caller's check of this very step, on our own handle
    const nfd = Number(lib.openat(cur, bufOf(c), O_PATH | O_NOFOLLOW, 0));
    if (nfd < 0) {
      const e = errNo(lib);
      if (e === 2 && visit !== undefined) { // ENOENT: judged up to here; the rest of the path is for the caller to judge by name
        let handlePath: string | undefined;
        try { handlePath = readlinkSync(`/proc/self/fd/${cur}`); } catch { /* unreadable: the caller refuses */ }
        const failure: WalkFailure = { errno: 2, judged: true, rest: [c, ...queue], ...(handlePath !== undefined ? { handlePath } : {}) };
        try { closeSync(cur); } catch { /* gone */ }
        return failure;
      }
      return fail(e);
    }
    let kind: "dir" | "link" | "other" = "other";
    try { const st = fstatSync(nfd); kind = st.isDirectory() ? "dir" : st.isSymbolicLink() ? "link" : "other"; } catch { /* gone */ }
    if (kind === "dir") { try { closeSync(cur); } catch { /* gone */ } cur = nfd; continue; }
    if (kind !== "link") { try { closeSync(nfd); } catch { /* gone */ } try { closeSync(cur); } catch { /* gone */ } return visit !== undefined ? { errno: 20, judged: true } : { errno: 20 }; } // ENOTDIR: a file where a folder was needed, judged by `visit` already
    if (++hops > WALK_LINK_HOPS) { try { closeSync(nfd); } catch { /* gone */ } return fail(40); } // ELOOP
    const text = readLinkAt(lib, nfd, "");
    try { closeSync(nfd); } catch { /* gone */ }
    if (text === null) return fail(2);
    if (text.startsWith("/")) {
      if (procFd < 0) return fail(20);
      const root = resolveBase(lib, procFd, true, AT_FDCWD);
      if (root.fd < 0) return fail(root.err);
      try { closeSync(cur); } catch { /* gone */ }
      cur = root.fd;
    }
    queue = [...text.split("/").filter((x) => x !== "" && x !== "."), ...queue];
  }
  return { parentFd: cur };
}

/** Dir fds arrive as unsigned words: AT_FDCWD (-100) reads as 2^64-100 or, when the caller passes a 32-bit
 *  int, 2^32-100 (both forms appear on x86-64). Convert back to signed, or every relative path misresolves. */
function signedArg(v: bigint): number {
  const low32 = Number(v & 0xffffffffn);
  return low32 >= 0x80000000 ? low32 - 0x100000000 : low32;
}

/** Reads `len` bytes at `addr` in the target process, ONCE (process_vm_readv): a thread rewriting the pointer
 *  afterwards cannot change what was read. Null when unreadable. */
export function readPathOnce(lib: SupervisorLib, pid: number, addr: bigint, len: number): Buffer | null {
  lastReadErrno = 0;
  if (addr === 0n) return null;
  try {
    const out = Buffer.alloc(Math.min(len, 4096));
    const liov = Buffer.alloc(16);
    liov.writeBigUInt64LE(BigInt(ffiPtr(out) as unknown as number), 0);
    liov.writeBigUInt64LE(BigInt(out.length), 8);
    const riov = Buffer.alloc(16);
    riov.writeBigUInt64LE(addr & 0xffffffffffffffffn, 0);
    riov.writeBigUInt64LE(BigInt(out.length), 8);
    const n = Number(lib.process_vm_readv(pid, ffiPtr(liov), 1, ffiPtr(riov), 1, 0));
    if (!(n > 0)) { lastReadErrno = n < 0 ? errNo(lib) : EFAULT; return null; }
    return out.subarray(0, n);
  } catch { return null; }
}

/** Why the last `readPathOnce` read nothing (0: nothing read yet or it worked). EPERM/EACCES means the kernel refused the READ (Yama's `ptrace_scope` lets a process read only its DESCENDANTS' memory, and a
 *  command that daemonizes is re-parented away from us unless we are its subreaper), which is not the caller's bad pointer. */
let lastReadErrno = 0;

/** Makes this process the subreaper of everything under it (so a command that forks twice and lets its parent exit, as `tmux`, `ssh-agent` and a dev server's supervisor do, stays OUR descendant and the
 *  address reads above keep working under Yama), and the reaper for what it adopts. */
export function becomeSubreaper(lib: SupervisorLib): boolean { return Number(lib.prctl(36 /* PR_SET_CHILD_SUBREAPER */, 1, 0, 0, 0)) === 0; }

/** Reaps the zombies of the orphans this process adopted (never `mainPid`, whose exit the spawn itself waits for): `waitpid(pid, WNOHANG)` on each child listed in `/proc/self/task/<tid>/children`.
 *  Where that file is absent (a kernel built without CONFIG_PROC_CHILDREN) nothing is reaped: the adopted zombies stay until the command ends and the shim exits (a few table entries, never a wrong status). Throttled: at most once per 500 ms. */
let lastReapAt = 0;
export function reapAdopted(lib: SupervisorLib, mainPid: number): void {
  // The command's pid is stored by the worker only AFTER its spawn returns; until then it reads 0, and reaping then could collect the COMMAND itself (it may already have exited) and
  // leave the worker's wait with no status. Nothing is reaped until the pid is known.
  if (!(mainPid > 0)) return;
  const now = Date.now();
  if (now - lastReapAt < 500) return;
  lastReapAt = now;
  try {
    const status = Buffer.alloc(4);
    for (const tid of readdirSync("/proc/self/task")) {
      let kids = "";
      try { kids = readFileSync(`/proc/self/task/${tid}/children`, "utf8"); } catch { continue; }
      for (const k of kids.split(/\s+/)) { const pid = Number(k); if (pid > 0 && pid !== mainPid) lib.waitpid(pid, ffiPtr(status), 1 /* WNOHANG */); }
    }
  } catch { /* nothing to reap */ }
}

/** Reads a NUL-terminated string at `addr` in the target (one read). Null when missing or unterminated. */
export function readCString(lib: SupervisorLib, pid: number, addr: bigint): string | null {
  const b = readPathOnce(lib, pid, addr, 4096);
  if (b === null) return null;
  const end = b.indexOf(0);
  if (end < 0) return null;
  return b.subarray(0, end).toString("utf8");
}

/** The target's credentials and umask, from its status. Real, effective and filesystem uids are all
 *  read (a setuid gain changes only some of them); null when unreadable. */
export interface TargetIds { readonly ruid: number; readonly euid: number; readonly fsuid: number; readonly umask: number }
export function targetIds(pid: number): TargetIds | null {
  try {
    let ruid = -1, euid = -1, fsuid = -1, umask = 0o22;
    for (const line of readFileSync(`/proc/${pid}/status`, "utf8").split("\n")) {
      if (line.startsWith("Uid:")) {
        const p = line.split(/\s+/);
        ruid = Number(p[1]); euid = Number(p[2]); fsuid = Number(p[4] ?? p[1]);
      } else if (line.startsWith("Umask:")) umask = parseInt(line.split(/\s+/)[1]!, 8);
    }
    return ruid < 0 ? null : { ruid, euid, fsuid, umask };
  } catch { return null; }
}

/** The target's umask, read through the pinned `/proc/<pid>` handle (never by pid string, so a recycled
 *  pid cannot substitute another process's mask). Null when unreadable — the trap is refused then, never
 *  run under a guessed mask. */
export function targetUmask(procFd: number): number | null {
  try {
    for (const line of readFileSync(`/proc/self/fd/${procFd}/status`, "utf8").split("\n")) {
      if (line.startsWith("Umask:")) {
        const m = parseInt(line.split(/\s+/)[1]!, 8);
        return Number.isSafeInteger(m) ? m : null;
      }
    }
  } catch { /* gone */ }
  return null;
}

/** Our own real/effective/filesystem uids, for the credential check. Null when unreadable. */
export function selfIds(): { ruid: number; euid: number; fsuid: number } | null {
  try {
    for (const line of readFileSync("/proc/self/status", "utf8").split("\n")) {
      if (line.startsWith("Uid:")) {
        const p = line.split(/\s+/);
        return { ruid: Number(p[1]), euid: Number(p[2]), fsuid: Number(p[4] ?? p[1]) };
      }
    }
  } catch { /* gone */ }
  return null;
}

/** Whether this process may supervise: never as root and never with effective capabilities (a performed
 *  call runs with our credentials, so a privileged supervisor would hand its privilege to the target).
 *  Returns the refusal reason, or null when running unprivileged. Unreadable credentials refuse too. */
/** What Yama's `ptrace_scope` (the text of `/proc/sys/kernel/yama/ptrace_scope`, null when unreadable) means for the supervisor, which reads a trapped call's arguments with `process_vm_readv` (a ptrace-attach check):
 *  0 and 1 work (1 only for our own descendants, which the shim keeps by being their subreaper); 2 (admin only) and 3 (no attach at all) refuse EVERY read, so every trapped call would fail "Permission denied"
 *  with the person told nothing. Unreadable (no Yama in the kernel, or /proc/sys hidden) goes ahead: with no Yama nothing is refused, and where the file is merely hidden a refused read still fails closed
 *  (EACCES), never lets a call through. */
export function yamaRefusal(scope: string | null): string | null {
  if (scope === null) return null;
  const n = Number(scope.trim());
  if (!Number.isFinite(n) || n < 2) return null;
  return `can't run: this machine's kernel.yama.ptrace_scope is ${n} (2 or 3 forbid the sandbox from reading the commands it supervises); set it to 1 (sudo sysctl kernel.yama.ptrace_scope=1) and start again`;
}

export function supervisorSelfRefusal(): string | null {
  try {
    let scope: string | null = null;
    try { scope = readFileSync("/proc/sys/kernel/yama/ptrace_scope", "utf8"); } catch { scope = null; }
    const yama = yamaRefusal(scope);
    if (yama !== null) return yama;
    if (typeof process.geteuid === "function" && process.geteuid() === 0) return "refuses to run as root (euid 0)";
    const self = selfIds();
    if (self === null) return "refuses to run where its own credentials can't be read";
    if (self.ruid === 0 || self.euid === 0 || self.fsuid === 0) return "refuses to run as root (uid 0)";
    for (const line of readFileSync("/proc/self/status", "utf8").split("\n")) {
      if (line.startsWith("CapEff:")) {
        if (BigInt(`0x${line.split(/\s+/)[1]}`) !== 0n) return "refuses to run with effective capabilities";
        break;
      }
    }
  } catch {
    return "refuses to run where its own credentials can't be read";
  }
  return null;
}

/** Opens `/proc/<pid>` itself as a dir fd (O_PATH|O_DIRECTORY|O_NOFOLLOW), pinning the process against
 *  pid reuse: root, cwd and fd lookups below resolve relative to this handle, not by pid string. Returns -1
 *  on failure, with the kernel's errno in `err`. */
export function openProcPid(lib: SupervisorLib, pid: number): { fd: number; err: number } {
  const fd = Number(lib.openat(AT_FDCWD, bufOf(`/proc/${pid}`), (O_PATH | (fsConstants.O_DIRECTORY as number) | O_NOFOLLOW) >>> 0, 0));
  if (fd < 0) return { fd: -1, err: errNo(lib) };
  return { fd, err: 0 };
}

/** Opens the base a trapped path resolves from: the target's cwd, one of its dir fds, or its root — all
 *  resolved relative to the pinned `/proc/<pid>` handle (never by pid string, so a recycled pid cannot
 *  redirect them). Opens with O_PATH (never blocking, no read permission needed) and checks the result is
 *  a directory. The base is consumed; the caller closes the returned parent. Returns -1 on failure. */
export function resolveBase(lib: SupervisorLib, procFd: number, absolute: boolean, dirfd: number): { fd: number; err: number } {
  const openDir = (rel: string): { fd: number; err: number } => {
    const fd = Number(lib.openat(procFd, bufOf(rel), O_PATH, 0));
    if (fd < 0) return { fd: -1, err: errNo(lib) };
    try {
      if (!fstatSync(fd).isDirectory()) { try { closeSync(fd); } catch { /* gone */ } return { fd: -1, err: 20 }; // ENOTDIR
      }
    } catch { try { closeSync(fd); } catch { /* gone */ } return { fd: -1, err: 13 }; }
    return { fd, err: 0 };
  };
  if (absolute) return openDir("root");
  if (dirfd === AT_FDCWD) return openDir("cwd");
  return openDir(`fd/${dirfd}`);
}

/** The kernel errno for a failed call: our own libc errno where there is one, EACCES where there isn't. */
function errnoOf(e: unknown): number {
  const c = (e as NodeJS.ErrnoException)?.code;
  if (c === "ENOENT") return 2;
  if (c === "ELOOP") return 40;
  if (c === "ENOTDIR") return 20;
  if (c === "EACCES" || c === "EPERM") return 13;
  if (c === "EEXIST") return 17;
  return 13; // fail closed everywhere else
}

/** Walks one trapped path to its open parent: resolves the base (cwd, dirfd or root — all magic links
 *  resolved relative to the pinned /proc/pid handle, no traversal), then lets the kernel resolve every
 *  component but the last (`openParentDir`). The path string was read ONCE from the target; nothing the
 *  target does afterwards (rewriting pointers, swapping links, moving mounts) redirects it. The base is
 *  consumed; the caller closes the returned parent. */
function walkOne(lib: SupervisorLib, procFd: number, dirfd: number, path: string, absolute: boolean): { parentFd: number; name: string } | { errno: number } {
  const { dir, name } = splitParent(path);
  if (name === "") {
    // An empty final component: ENOENT, except the root itself (`/`), which names `.` under its own root.
    if (!absolute) return { errno: 2 };
    const base = resolveBase(lib, procFd, true, dirfd);
    if (base.fd < 0) return { errno: base.err };
    return { parentFd: base.fd, name: "." };
  }
  const base = resolveBase(lib, procFd, absolute, dirfd);
  if (base.fd < 0) return { errno: base.err };
  if (dir === "" && !absolute) return { parentFd: base.fd, name };
  const w = openParentDir(lib, base.fd, dir, procFd);
  if ("errno" in w) return w;
  return { parentFd: w.parentFd, name };
}

/** A NUL-terminated scratch Buffer for an FFI path argument. */
function bufOf(s: string): unknown {
  return ffiPtr(Buffer.from(`${s}\0`, "utf8"));
}

/** The device and inode behind an open fd, or null. */
export function parentIdentity(fd: number): { dev: bigint; ino: bigint } | null {
  try {
    const s = fstatSync(fd);
    return { dev: BigInt(s.dev), ino: BigInt(s.ino) };
  } catch { return null; }
}

/** The mount id of an open file, from its fdinfo (the kernel's own view — unlike device numbers, this catches
 *  same-filesystem bind mounts too). Null when unreadable. */
export function mntIdOf(fd: number): number | null {
  try {
    for (const line of readFileSync(`/proc/self/fdinfo/${fd}`, "utf8").split("\n")) {
      const m = /^mnt_id:\s*(\d+)$/.exec(line.trim());
      if (m !== null) return parseInt(m[1]!, 10);
    }
  } catch { /* gone */ }
  return null;
}

/** Whether `(parentFd, finalName)` IS one of the supervised files: the folded final name matches, and the walked
 *  parent is the same directory as the supervised file's parent today (device and inode, both read now — a
 *  planted rename or replacement changes one side and stops matching). */
export function matchSupervised(parentFd: number, finalName: string, unsafe: readonly string[]): boolean {
  const id = parentIdentity(parentFd);
  if (id === null) return false;
  const want = foldName(finalName);
  for (const u of unsafe) {
    const slash = u.lastIndexOf("/");
    if (slash < 0 || foldName(u.slice(slash + 1)) !== want) continue;
    try {
      const st = lstatSync(u.slice(0, slash));
      if (BigInt(st.dev) === id.dev && BigInt(st.ino) === id.ino) return true;
    } catch { /* parent missing now: nothing to plant through */ }
  }
  return false;
}

/** Every held NAME of the fence on this computer, files and folders alike, by their folded final name: the sandbox's mode where MOSS makes nothing in the home
 *  (mq-18). A held name that doesn't exist yet needs no placeholder: the supervisor refuses the creation that would make it, and the creation that would make
 *  a folder above it by a rename (a staged tree renamed into place), while `mkdir` of such a folder stays allowed. Matching is by identity: the walked parent of
 *  the final name must be the very folder the held name's own parent is today (device and inode, both read now), so a renamed folder or a link never matches by
 *  spelling alone. */
export interface HeldEntry { readonly parent: string; readonly kind: "exact" | "ancestor" }
export type HeldIndex = ReadonlyMap<string, readonly HeldEntry[]>;

/** Indexes `paths` (absolute, inside `home`): each path's own `(dirname, name)` as `exact`, and each folder strictly between the home and it as `ancestor`. */
export function buildHeldIndex(home: string, paths: readonly string[]): HeldIndex {
  const out = new Map<string, HeldEntry[]>();
  const add = (path: string, kind: HeldEntry["kind"]): void => {
    const slash = path.lastIndexOf("/");
    if (slash <= 0) return;
    const key = foldName(path.slice(slash + 1));
    const list = out.get(key) ?? [];
    const parent = path.slice(0, slash);
    if (!list.some((e) => e.parent === parent && e.kind === kind)) list.push({ parent, kind });
    out.set(key, list);
  };
  const base = home.replace(/\/+$/, "");
  for (const p of paths) {
    if (p.includes("*") || !p.startsWith(`${base}/`)) continue;
    add(p, "exact");
    for (let a = p.slice(0, p.lastIndexOf("/")); a.length > base.length && a.startsWith(`${base}/`); a = a.slice(0, a.lastIndexOf("/"))) add(a, "ancestor");
  }
  return out;
}

/** What the final name `(parentFd, name)` is among the held names: `exact` (a held name itself), `ancestor` (a folder above a held name, which may not exist), or null. */
export function matchHeld(parentFd: number, finalName: string, held: HeldIndex | null): "exact" | "ancestor" | null {
  if (held === null) return null;
  const entries = held.get(foldName(finalName));
  if (entries === undefined) return null;
  const id = parentIdentity(parentFd);
  if (id === null) return null;
  let hit: "exact" | "ancestor" | null = null;
  for (const e of entries) {
    try {
      const st = lstatSync(e.parent);
      if (BigInt(st.dev) !== id.dev || BigInt(st.ino) !== id.ino) continue;
      if (e.kind === "exact") return "exact";
      hit = "ancestor";
    } catch { /* that parent isn't there now: nothing to plant through it */ }
  }
  return hit;
}

/** Whether a link made in `parentFd` with this target text would lead to a held name or INSIDE a held folder: the target is WALKED on handles from the command's own root (an absolute text) or from the
 *  link's folder (a relative one), the way every other call is, so the places a link or a bind in the command's view leads to are the places judged, not the supervisor's own view of the same names. Each
 *  component, the final one and the ones a link on the way puts back included, is asked of the held names from the handle it is looked up in (`matchHeld`: by identity of that folder, a held entry's
 *  `exact` name), so a held FOLDER holds everything under it; a mere ancestor of a held name (`~/.config`, the home) is an ordinary target. The answer is REFUSE unless the walk finished, or ended at a
 *  component that does not exist (or a file where a folder was needed) that `visit` had already judged; after a missing component the rest is judged by name (`lexicallyHeld`). The component cap, ELOOP,
 *  EACCES and any other ending refuse: a link that can't be followed to its end may still lead to a held name when the kernel follows it later. */
export function heldTargetRefuses(lib: SupervisorLib, procFd: number, target: string, parentFd: number): boolean {
  if (heldNow === null || target === "") return false;
  try {
    let base: number;
    if (target.startsWith("/")) { const r = resolveBase(lib, procFd, true, AT_FDCWD); if (r.fd < 0) return true; base = r.fd; }
    else { base = Number(lib.openat(parentFd, bufOf("."), O_PATH, 0)); if (base < 0) return true; }
    const held = heldNow;
    const w = openParentDir(lib, base, target, procFd, (folderFd, name) => matchHeld(folderFd, name, held) === "exact");
    if (!("errno" in w)) { try { closeSync(w.parentFd); } catch { /* inspected */ } return false; } // the walk finished: nothing on it was held
    if (w.errno === WALK_STOPPED) return true;
    if (w.judged !== true || (w.handlePath ?? "").endsWith(" (deleted)")) { noteUnfollowableLink(target); return true; } // not followed to its end, or the last folder reached is gone: refused, and said    // Anything but an ending that `visit` had already judged (the component cap, ELOOP, EACCES, ...) REFUSES: a link whose target can't be followed to its end may still lead to a held name
    // when the kernel follows it later.
    if (w.errno === 2) return w.handlePath === undefined || w.rest === undefined || lexicallyHeld(w.handlePath, w.rest, held);
    return false;
  } catch { return true; }
}

/** After a missing component the REST of a target is judged by name: `handlePath` (the last folder the walk reached) plus the remaining components, `..` folded lexically; refused when that path is at or
 *  under a literal held entry. The held names are the supervisor's own list, so the path is read in its view: a stricter answer than none for a place that does not exist yet. */
function lexicallyHeld(handlePath: string, rest: readonly string[], held: HeldIndex): boolean {
  const full = resolvePath(handlePath, rest.join("/"));
  for (let p = full; p !== "/" && p !== "." && p !== ""; p = dirname(p)) {
    const entries = held.get(foldName(basename(p)));
    if (entries === undefined) continue;
    const dir = dirname(p);
    if (entries.some((e) => e.kind === "exact" && ((): boolean => { try { return realpathSync(e.parent) === dir; } catch { return e.parent === dir; } })())) return true;
  }
  return false;
}

/** The held names of this supervised run (set by `supervise`, one run per process); null in the older mode, which supervises files only. */
let heldNow: HeldIndex | null = null;
/** The folders a command's own Unix sockets may live in (set by `supervise`, one run per process); empty when the run traps no `bind` or `connect`. */
let socketRootsNow: readonly string[] = [];
/** Where a refused socket's path is reported to the engine (a pipe's write end, the shim's own), or -1. */
let notesFdNow = -1;
/** The Unix sockets this run's own `bind`s made (by (device, inode)), each held by an `O_PATH` handle so the inode can't be freed and its number given to another socket while the run lives.
 *  A `connect` is allowed only to one of them: the rule judges WHICH socket it is, never where its name is (a socket of the person's moved or linked in is another inode). Oldest dropped at `BOUND_MAX`. */
const boundSockets = new Map<string, number>();
const BOUND_MAX = 256;
function socketKey(st: { dev: bigint; ino: bigint }): string { return `${st.dev}:${st.ino}`; }
/** Records the socket a supervised `bind` just made at `name` in `parentFd`: opened by that name without following a link, kept only if it is a socket. */
function recordBoundSocket(lib: SupervisorLib, parentFd: number, name: string): void {
  const h = Number(lib.openat(parentFd, bufOf(name), O_PATH | O_NOFOLLOW, 0));
  if (h < 0) return;
  try {
    const st = fstatSync(h, { bigint: true });
    if (!st.isSocket()) { closeSync(h); return; }
    const key = socketKey(st);
    if (boundSockets.has(key)) { closeSync(h); return; }
    while (boundSockets.size >= BOUND_MAX) {
      const [oldKey, oldFd] = boundSockets.entries().next().value as [string, number];
      boundSockets.delete(oldKey);
      try { closeSync(oldFd); } catch { /* dropped */ }
    }
    boundSockets.set(key, h);
    if (tableChannel >= 0) sendFds(tableChannel, [h]); // the session's table (`socket-table.ts`) keeps its own copy of the handle; a failed send only means this run alone knows it
  } catch { try { closeSync(h); } catch { /* gone */ } }
}
/** The channel to the engine's session table (the shim's end of a socketpair), or -1: each socket this run's bind makes is sent down it. */
let tableChannel = -1;
export function setTableChannel(fd: number): void { tableChannel = fd; }
/** Loads the session's earlier entries (descriptors the engine sent): each is kept under the identity of the descriptor itself, and dropped when it is not a socket. */
export function loadBoundSockets(fds: readonly number[]): void {
  for (const fd of fds) {
    const st = (() => { try { return fstatSync(fd, { bigint: true }); } catch { return null; } })();
    if (st === null || !st.isSocket() || boundSockets.has(socketKey(st))) { try { closeSync(fd); } catch { /* gone */ } continue; }
    while (boundSockets.size >= BOUND_MAX) {
      const [oldKey, oldFd] = boundSockets.entries().next().value as [string, number];
      boundSockets.delete(oldKey);
      try { closeSync(oldFd); } catch { /* dropped */ }
    }
    boundSockets.set(socketKey(st), fd);
  }
}
/** Whether `fd` (a handle on a socket) is one this run's `bind` made. */
export function boundHere(fd: number): boolean {
  try { return boundSockets.has(socketKey(fstatSync(fd, { bigint: true }))); } catch { return false; }
}
/** Tests: forget every recorded socket and release its handle. */
export function forgetBoundSockets(): void { for (const fd of boundSockets.values()) { try { closeSync(fd); } catch { /* gone */ } } boundSockets.clear(); }
const notedRefusals = new Set<string>();
const refusedList: { op: "bind" | "connect" | "move"; path: string }[] = [];
/** The refusals this run made, for a supervisor that tells the command itself (the inner shim). */
export function refusedSockets(): readonly { op: "bind" | "connect" | "move"; path: string }[] { return refusedList; }
/** The most distinct refusals one run reports. */
const NOTES_MAX = 8;

/** Reports one refused `bind` or `connect` to the engine, once per path and at most `NOTES_MAX` a run, as `<op>\t<path>\n` (the path with its control characters taken out and cut). The pipe is never waited on:
 *  the records are far fewer than it holds, and a full one drops the record. The engine words the note (`unixSocketNote`). A program's probe of a socket every system has (glibc's name-service cache) is not reported. */
function noteRefusal(op: "bind" | "connect" | "move", path: string): void {
  if (notedRefusals.size >= NOTES_MAX || /\/nscd\/socket$/.test(path)) return;
  const shown = path.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "?").slice(0, 200);
  const key = `${op}\t${shown}`;
  if (notedRefusals.has(key)) return;
  notedRefusals.add(key);
  refusedList.push({ op, path: shown });
  if (notesFdNow < 0) return;
  try { writeSync(notesFdNow, `${key}\n`); } catch { /* the engine reads none: the command still got its refusal */ }
}

/** Whether creating `name` in `parentFd` by this kind of call must be refused: a held name for every kind of creation; a folder above a held name for every kind but
 *  `mkdir` (a plain mkdir of it is how an ordinary tool makes its own folder, and what it makes is empty) and the creation of a regular file (a file where a folder
 *  was due plants nothing). */
export function heldRefuses(parentFd: number, name: string, how: "mkdir" | "file" | "other"): boolean {
  const hit = matchHeld(parentFd, name, heldNow);
  if (hit === null) return false;
  if (hit === "exact") return true;
  return how === "other";
}

// --- The user-notification plumbing (ioctl numbers from include/uapi/linux/seccomp.h) ---
const NOTIF_RECV = 0xc0502100; // _IOR(0x21, 0, struct seccomp_notif[80])
const NOTIF_SEND = 0xc0182101; // _IOWR(0x21, 1, struct seccomp_notif_resp[24])
const NOTIF_ID_VALID = 0x40082102; // _IOW(0x21, 2, __u64)
const NOTIF_ADDFD = 0x40182103; // _IOW(0x21, 3, struct seccomp_notif_addfd[24])
const NOTIF_CONTINUE = 1; // SECCOMP_USER_NOTIF_FLAG_CONTINUE
const ADDFD_FLAG_SEND = 0x2; // SECCOMP_ADDFD_FLAG_SEND (5.14+): answer with the remote fd
const FILTER_FLAG_WAIT_KILLABLE_RECV = 0x20; // SECCOMP_FILTER_FLAG_WAIT_KILLABLE_RECV (5.19+)
const EACCES = 13, EINVAL = 22;

/** libc for the supervisor's own calls. Null where bun:ffi or libc isn't there. */
export function openSupervisorLib(): {
  syscall(nr: number, op: number, flags: number, prog: unknown): number;
  prctl(option: number, arg2: number, arg3: number, arg4: number, arg5: number): number;
  ioctl(fd: number, req: number, arg: unknown): number;
  poll(fds: unknown, nfds: number, timeout: number): number;
  openat(dirfd: number, path: unknown, flags: number, mode: number): number;
  mkdirat(dirfd: number, path: unknown, mode: number): number;
  mknodat(dirfd: number, path: unknown, mode: number, dev: number | bigint): number;
  linkat(olddirfd: number, oldpath: unknown, newdirfd: number, newpath: unknown, flags: number): number;
  symlinkat(target: unknown, newdirfd: number, newpath: unknown): number;
  renameat2(olddirfd: number, oldpath: unknown, newdirfd: number, newpath: unknown, flags: number): number;
  process_vm_readv(pid: number, local: unknown, liovcnt: number, remote: unknown, riovcnt: number, flags: number): number;
  connect(fd: number, addr: unknown, len: number): number;
  bind(fd: number, addr: unknown, len: number): number;
  getsockopt(fd: number, level: number, name: number, value: unknown, len: unknown): number;
  fcntl(fd: number, cmd: number, arg: number): number;
  readlinkat(dirfd: number, path: unknown, buf: unknown, size: number): number | bigint;
  __errno_location(): unknown;
  umask(mask: number): number;
  getpid(): number;
  waitpid(pid: number, status: unknown, options: number): number;
} | null {
  const lib = ffiLib("linux-supervisor", "libc.so.6", {
    syscall: { args: ["u64", "u64", "u64", "ptr"], returns: "i32" },
    prctl: { args: ["i32", "u64", "u64", "u64", "u64"], returns: "i32" },
    ioctl: { args: ["i32", "u64", "ptr"], returns: "i32" },
    poll: { args: ["ptr", "u64", "i32"], returns: "i32" },
    openat: { args: ["i32", "ptr", "i32", "u32"], returns: "i32" },
    mkdirat: { args: ["i32", "ptr", "u32"], returns: "i32" },
    mknodat: { args: ["i32", "ptr", "u32", "u64"], returns: "i32" },
    linkat: { args: ["i32", "ptr", "i32", "ptr", "i32"], returns: "i32" },
    symlinkat: { args: ["ptr", "i32", "ptr"], returns: "i32" },
    renameat2: { args: ["i32", "ptr", "i32", "ptr", "u32"], returns: "i32" },
    process_vm_readv: { args: ["i32", "ptr", "u64", "ptr", "u64", "u64"], returns: "i32" },
    connect: { args: ["i32", "ptr", "u32"], returns: "i32" },
    bind: { args: ["i32", "ptr", "u32"], returns: "i32" },
    getsockopt: { args: ["i32", "i32", "i32", "ptr", "ptr"], returns: "i32" },
    fcntl: { args: ["i32", "i32", "u64"], returns: "i32" },
    readlinkat: { args: ["i32", "ptr", "ptr", "u64"], returns: "i64" },
    __errno_location: { args: [], returns: "ptr" },
    umask: { args: ["u32"], returns: "u32" },
    getpid: { args: [], returns: "i32" },
    waitpid: { args: ["i32", "ptr", "i32"], returns: "i32" },
  });
  return lib as never;
}

/** Our own libc errno after a failed call (the wrappers return -1 and set it). */
function errNo(lib: SupervisorLib): number {
  try {
    const f = (lib as unknown as Record<string, () => unknown>).__errno_location;
    if (typeof f !== "function") return EACCES;
    const p = f() as unknown;
    const { toArrayBuffer } = require("bun:ffi") as typeof import("bun:ffi");
    return Buffer.from(toArrayBuffer(p as never, 0, 4) as ArrayBuffer).readInt32LE(0);
  } catch { return EACCES; }
}

/** Installs the filter with a new listener, returning the listener fd, or null. Unprivileged installs need
 *  no-new-privs first (the sandbox runs that way anyway); libc has no seccomp wrapper everywhere, so this uses
 *  the raw call (317 on x86-64, 277 on arm64). WAIT_KILLABLE_RECV (5.19+) is tried first so a stuck supervisor
 *  stays killable, falling back to plain NEW_LISTENER where the kernel predates it (EINVAL). */
export function installUserNotifFilter(lib: NonNullable<ReturnType<typeof openSupervisorLib>>, filter: Buffer, arch: string = process.arch): number | null {
  const PR_SET_NO_NEW_PRIVS = 38;
  const SYS_SECCOMP = arch === "arm64" ? 277 : 317;
  const SET_MODE_FILTER = 1;
  const NEW_LISTENER = 8; // SECCOMP_FILTER_FLAG_NEW_LISTENER
  if (lib.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) !== 0) return null;
  const prog = Buffer.alloc(16);
  prog.writeUInt16LE(filter.length / 8, 0);
  prog.writeBigUInt64LE(BigInt(ffiPtr(filter) as unknown as number), 8);
  let fd: number | bigint = lib.syscall(SYS_SECCOMP, SET_MODE_FILTER, NEW_LISTENER | FILTER_FLAG_WAIT_KILLABLE_RECV, ffiPtr(prog));
  let n = typeof fd === "bigint" ? Number(fd) : fd;
  if (n < 0 && errNo(lib as never) === EINVAL) {
    fd = lib.syscall(SYS_SECCOMP, SET_MODE_FILTER, NEW_LISTENER, ffiPtr(prog));
    n = typeof fd === "bigint" ? Number(fd) : fd;
  }
  return n < 0 ? null : n;
}

/** A notification: id, target pid, call number and arguments. */
export interface SupervisorNotif {
  readonly id: bigint;
  readonly pid: number;
  readonly nr: number;
  readonly args: readonly bigint[];
}

/** The next notification, blocking; null on a hard error. */
export function recvNotif(lib: NonNullable<ReturnType<typeof openSupervisorLib>>, listener: number): SupervisorNotif | null {
  const b = Buffer.alloc(80);
  if ((lib.ioctl(listener, NOTIF_RECV, ffiPtr(b)) as number) !== 0) return null;
  const args: bigint[] = [];
  for (let i = 0; i < 6; i++) args.push(b.readBigUInt64LE(32 + i * 8));
  return { id: b.readBigUInt64LE(0), pid: b.readUInt32LE(8), nr: b.readInt32LE(16), args };
}

/** Whether the notification's target is still the process that trapped. Check immediately before answering. */
export function notifIdValid(lib: NonNullable<ReturnType<typeof openSupervisorLib>>, listener: number, id: bigint): boolean {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(id, 0);
  return (lib.ioctl(listener, NOTIF_ID_VALID, ffiPtr(b)) as number) === 0;
}

/** What answering a notification carries: the value to return, a negative errno (0 for none), and whether the
 *  original call continues (`cont`). Performed calls never continue: the supervisor did the work itself, so the
 *  kernel must not redo it (its re-read of the target's pointers is exactly the TOCTOU this design removes). */
export interface SuperviseVerdict { readonly val: number; readonly error: number; readonly cont: boolean }

/** Answers a notification: continue, a performed result, or a refused plant. */
export function sendVerdict(lib: NonNullable<ReturnType<typeof openSupervisorLib>>, listener: number, id: bigint, v: SuperviseVerdict): void {
  const b = Buffer.alloc(24);
  b.writeBigUInt64LE(id, 0);
  b.writeBigInt64LE(BigInt(v.val), 8);
  b.writeInt32LE(v.error, 16);
  b.writeUInt32LE(v.cont ? NOTIF_CONTINUE : 0, 20);
  lib.ioctl(listener, NOTIF_SEND, ffiPtr(b));
}

const VERDICT_CONT: SuperviseVerdict = { val: 0, error: 0, cont: true };
const VERDICT_DENY: SuperviseVerdict = { val: 0, error: -EACCES, cont: false };
const verdictErr = (errno: number): SuperviseVerdict => ({ val: 0, error: -errno, cont: false });

/** Injects our local fd into the target process and answers with it. ADDFD_FLAG_SEND (5.14+) makes the
 *  ioctl return the remote fd directly; older kernels predate the flag (EINVAL), where the ioctl returns 0
 *  and the fd is still installed — but without its number we cannot answer it, so that path fails closed.
 *  Closes the local fd either way. */
function injectFd(lib: SupervisorLib, listener: number, id: bigint, localFd: number, cloexec: boolean): SuperviseVerdict {
  const attempt = (flags: number): number => {
    const b = Buffer.alloc(24);
    b.writeBigUInt64LE(id, 0);
    b.writeUInt32LE(flags, 8);
    b.writeInt32LE(localFd, 12); // srcfd
    b.writeInt32LE(0, 16); // newfd unused without SETFD
    b.writeUInt32LE(cloexec ? O_CLOEXEC : 0, 20); // newfd_flags
    return Number(lib.ioctl(listener, NOTIF_ADDFD, ffiPtr(b)));
  };
  let remote = attempt(ADDFD_FLAG_SEND);
  if (remote < 0 && errNo(lib) === EINVAL) remote = attempt(0);
  try { closeSync(localFd); } catch { /* answered anyway */ }
  // The target's 0-2 are runCommand's pipes, so a fresh open never allocates 0; a 0 here is the pre-SEND
  // kernel's success-without-a-number, which cannot be answered truthfully — fail closed.
  if (remote <= 0) return VERDICT_DENY; // fail closed: no fd, no call
  return { val: remote, error: 0, cont: false };
}

/** Opens the final component for lstat-equivalent inspection without following it (`O_PATH|O_NOFOLLOW`), then
 *  stats the fd itself: links, directories and the missing case without ever resolving through a link. The
 *  device comes along for mountpoint checks. */
export function lstatFinal(lib: SupervisorLib, parentFd: number, name: string): { kind: "missing" } | { kind: "link" | "dir" | "other"; dev: bigint } | { errno: number } {
  const fd = Number(lib.openat(parentFd, bufOf(name), 0o10000000 | O_NOFOLLOW, 0)); // O_PATH|O_NOFOLLOW
  if (fd < 0) {
    const e = errNo(lib);
    return e === 2 ? { kind: "missing" } : { errno: e };
  }
  try {
    const s = fstatSync(fd);
    if (s.isSymbolicLink()) return { kind: "link", dev: BigInt(s.dev) };
    if (s.isDirectory()) return { kind: "dir", dev: BigInt(s.dev) };
    return { kind: "other", dev: BigInt(s.dev) };
  } catch (e) { return { errno: errnoOf(e) }; }
  finally { try { closeSync(fd); } catch { /* inspected */ } }
}

/** Performs an open-like call (open/openat/openat2/creat) with write intent: walks, refuses supervised finals
 *  and finals reached through links, then performs the open on the walked handle and injects the fd. Reads and
 *  opens of an existing file without O_CREAT continue (the ruling) — unless `noCont` (openat2 is never
 *  continued: its flags live in the target's memory, so continuing would let the kernel re-read them).
 *  The kernel never re-reads the target's pointers. The caller's umask is already the target's (switched per
 *  trap in `supervise`), so created files get the kernel's own setgid-inheritance and default-ACL behavior. */
function performOpen(lib: SupervisorLib, listener: number, id: bigint, procFd: number, dirfd: number, path: string, absolute: boolean, flags: bigint, mode: number, unsafe: readonly string[], noCont: boolean): SuperviseVerdict {
  const f = Number(flags & 0xffffffffffffffffn);
  // Reads never need the walk: continue, so the kernel handles even paths no walk could name (like `/` itself).
  if (!openWrites(flags) && !noCont) return VERDICT_CONT;
  const w = walkOne(lib, procFd, dirfd, path, absolute);
  if ("errno" in w) return verdictErr(w.errno);
  const { parentFd, name } = w;
  const done = (v: SuperviseVerdict): SuperviseVerdict => { try { closeSync(parentFd); } catch { /* answered */ } return v; };
  const fin = lstatFinal(lib, parentFd, name);
  if ("errno" in fin) return done(verdictErr(fin.errno)); // missing without O_CREAT lands here as ENOENT
  if (fin.kind === "link") {
    if ((f & O_NOFOLLOW) !== 0) return done(verdictErr(40)); // ELOOP
    // The ONE link a write-open may follow: `/dev/ptmx`, which the sandbox's own `/dev` makes a link to `pts/ptmx` (bubblewrap's `--dev`). Every program that allocates a terminal opens it (tmux, script, ssh -t, a REPL
    // under a pty); refusing it left a command no terminal. Served by the supervisor, never continued (the kernel must not re-read the pointer): the link's text must be exactly `pts/ptmx`, the name it leads to is
    // walked from the caller's root like any other and opened WITHOUT following, and what came back must be the pseudo-terminal master device (char 5:2). It is the master of the devpts instance in the
    // CALLER's own mount tree (that walk), which `--dev` made private to the sandbox. Names mode only: placeholders mode (kernels below 5.6) does not serve it, so a bot's command has NO pseudo-terminal there. No create, truncate or append; anything else about the link is refused as before.
    if (path === "/dev/ptmx" && (f & (O_CREAT | O_TRUNC | O_APPEND | O_TMPFILE)) === 0 && readLinkAt(lib, parentFd, name) === "pts/ptmx") {
      const target = walkOne(lib, procFd, AT_FDCWD, "/dev/pts/ptmx", true);
      if ("errno" in target) return done(verdictErr(target.errno));
      try {
        const t = lstatFinal(lib, target.parentFd, target.name);
        if ("errno" in t || t.kind !== "other") return done(VERDICT_DENY);
        const fd = Number(lib.openat(target.parentFd, bufOf(target.name), (f | O_NOFOLLOW | O_CLOEXEC | O_NOCTTY) >>> 0, 0)); // the supervisor's OWN copy is close-on-exec and never a controlling terminal; the injected copy's close-on-exec is the caller's
        if (fd < 0) return done(verdictErr(errNo(lib)));
        let isMaster = false;
        try { const st = fstatSync(fd, { bigint: true }); const rdev = st.rdev; isMaster = st.isCharacterDevice() && ((rdev >> 8n) & 0xfffn) === 5n && (((rdev & 0xffn) | ((rdev >> 12n) & 0xfff00n)) === 2n); } catch { isMaster = false; }
        if (!isMaster) { try { closeSync(fd); } catch { /* refused */ } return done(VERDICT_DENY); }
        return done(injectFd(lib, listener, id, fd, (f & O_CLOEXEC) !== 0));
      } finally { try { closeSync(target.parentFd); } catch { /* walked */ } }
    }
    return done(VERDICT_DENY); // refused
  }
  // Without O_CREAT a missing final is ENOENT — never create it (an O_TMPFILE name is the exception: it names
  // the directory to create inside, and is handled below).
  if (fin.kind === "missing" && (f & O_CREAT) === 0 && (f & O_TMPFILE) === 0) return done(verdictErr(2));
  if (fin.kind !== "missing" && (f & O_CREAT) === 0 && !noCont) return done(VERDICT_CONT); // an existing file without O_CREAT may continue
  if (matchSupervised(parentFd, name, unsafe) || heldRefuses(parentFd, name, "file")) return done(VERDICT_DENY);
  // O_TMPFILE names a directory to create an unnamed file in: every supervised entry is a file, so this
  // branch can never match one — it is kept (not removed) so the performed call still returns the kernel's
  // own result for ordinary uses rather than inventing an error.
  if ((f & O_TMPFILE) !== 0) {
    const fd = Number(lib.openat(parentFd, bufOf(name), (f | O_NOFOLLOW) >>> 0, mode));
    if (fd < 0) return done(verdictErr(errNo(lib)));
    const v = injectFd(lib, listener, id, fd, (f & O_CLOEXEC) !== 0);
    return done(v);
  }
  if (fin.kind !== "missing") {
    // Exists, O_CREAT set: open it (O_NOFOLLOW already refused links above), keeping its permissions.
    const fd = Number(lib.openat(parentFd, bufOf(name), (f | O_NOFOLLOW) >>> 0, 0));
    if (fd < 0) return done(verdictErr(errNo(lib)));
    const v = injectFd(lib, listener, id, fd, (f & O_CLOEXEC) !== 0);
    return done(v);
  }
  // Missing with O_CREAT: exclusive create (a race becomes EEXIST, handled below), then inject.
  let fd = Number(lib.openat(parentFd, bufOf(name), ((f | O_CREAT | O_EXCL | O_NOFOLLOW) >>> 0), mode));
  if (fd < 0) {
    if (errNo(lib) !== 17) return done(verdictErr(errNo(lib))); // not EEXIST: truthful error
    fd = Number(lib.openat(parentFd, bufOf(name), ((f | O_CREAT | O_NOFOLLOW) >>> 0), 0));
    if (fd < 0) return done(verdictErr(errNo(lib)));
  }
  const v = injectFd(lib, listener, id, fd, (f & O_CLOEXEC) !== 0);
  return done(v);
}

/** What a create-open's copied path means when it names the CALLER's own descriptors or `/proc` entries: the supervisor performs the open in its own process, where `/proc/self`,
 *  `/dev/stdout` and `/dev/fd/N` would name the SUPERVISOR's, so they are rewritten first (`translateMagic`). `fd`: the caller's own descriptor N (served by taking that descriptor with
 *  `pidfd_getfd` and reopening it through the supervisor's own `/proc/self/fd` with the caller's flags); `proc`: a path under the caller's own `/proc/<tid>/`, performed as written (a
 *  redirect into `/proc/self/oom_score_adj` keeps working); `refuse`: a create under ANOTHER process's `/proc/<n>/`, which can't be told from the caller's own across the two pid
 *  namespaces. */
export type MagicTarget = { readonly kind: "fd"; readonly fd: number } | { readonly kind: "proc"; readonly path: string } | { readonly kind: "refuse" };

/** Rewrites the copied path of a create-open: `/proc/self/…` and `/proc/thread-self/…` to the caller's `/proc/<tid>/…`, `/dev/fd/N` and `/dev/stdin|stdout|stderr` to the caller's fd. Null: an
 *  ordinary path, walked as before. `tid` is the notification's pid (the supervisor's own view of the calling thread; its descriptors are the process's). */
export function translateMagic(path: string, tid: number): MagicTarget | null {
  const dev = /^\/dev\/(?:fd\/(\d{1,9})|(stdin|stdout|stderr))\/?$/.exec(path);
  if (dev !== null) return { kind: "fd", fd: dev[1] !== undefined ? Number(dev[1]) : ({ stdin: 0, stdout: 1, stderr: 2 } as const)[dev[2] as "stdin" | "stdout" | "stderr"] };
  const m = /^\/proc\/(self|thread-self|(\d+))(\/.*)?$/.exec(path);
  if (m === null) return null;
  if (m[2] !== undefined) return { kind: "refuse" }; // another process's number (or our own spelled out: unknowable across the pid namespaces)
  const rest = m[3] ?? "";
  const fd = /^\/fd\/(\d{1,9})\/?$/.exec(rest);
  if (fd !== null) return { kind: "fd", fd: Number(fd[1]) };
  // CREATING opens only (a non-creating open under /proc is continued before this is asked): an explicit allow-list of the caller's OWN plain files that have nothing behind them. A
  // creating open of anything else under `/proc/self` is refused: `root`, `cwd`, `fd/N/...`, `task/*/{cwd,root,exe,fd,map_files,ns}`, `map_files/*`, `exe` are magic links into the CALLER's
  // root, working folder and open folders, and the supervisor's `O_NOFOLLOW` covers only the last component. A list fails closed where a structural rule would fail open on a new kernel's link.
  if (/^\/(?:oom_score_adj|oom_adj|comm|coredump_filter|timerslack_ns|uid_map|gid_map|projid_map|setgroups|autogroup|clear_refs|sched|loginuid|attr\/(?:current|exec|fscreate|keycreate|sockcreate|prev))$/.test(rest)) return { kind: "proc", path: `/proc/${tid}${rest}` };
  // `task/<tid>/...` is NOT served for a creating open: it would need a path through the caller's own root (`/proc/<tid>/root/...`), resolved as a string in a mount tree the caller can
  // reshape (a planted link in its own `/proc`). Non-creating writes to it are continued, so only a shell redirect to another thread's comm is refused.
  return { kind: "refuse" };
}

/** The thread-group id of a thread (the process `pidfd_open` wants), through its `/proc/<tid>/status`. Null when unreadable. */
function tgidOf(tid: number): number | null {
  try {
    for (const line of readFileSync(`/proc/${tid}/status`, "utf8").split("\n")) if (line.startsWith("Tgid:")) return Number(line.split(/\s+/)[1]);
  } catch { /* gone */ }
  return null;
}

/** Performs a create-open whose path is magic (see `MagicTarget`), with the caller's own flags, and answers with the new descriptor. */
function performMagic(lib: SupervisorLib, listener: number, n: SupervisorNotif, flags: bigint, mode: number, t: MagicTarget): SuperviseVerdict {
  if (t.kind === "refuse") return VERDICT_DENY;
  const f = Number(flags & 0xffffffffn);
  const cloexec = (f & O_CLOEXEC) !== 0;
  if (t.kind === "proc") {
    const path = t.path; // only ever `/proc/<tid>/<plain name>` in the supervisor's own procfs: no component of it comes from the caller
    const fd = Number(lib.openat(AT_FDCWD, bufOf(path), (f | O_NOFOLLOW) >>> 0, mode));
    return fd < 0 ? verdictErr(errNo(lib)) : injectFd(lib, listener, n.id, fd, cloexec);
  }
  const tgid = tgidOf(n.pid);
  if (tgid === null) return VERDICT_DENY;
  const SYS_PIDFD_OPEN = 434, SYS_PIDFD_GETFD = 438; // the same on x86-64 and arm64
  const pidfd = Number(lib.syscall(SYS_PIDFD_OPEN, tgid, 0, null));
  if (pidfd < 0) return verdictErr(errNo(lib) === 38 ? 38 : EACCES);
  // The caller may have died and its pid been reused between the notification and `pidfd_open`: the id still being valid means the process we opened is the one that asked.
  if (!notifIdValid(lib, listener, n.id)) { try { closeSync(pidfd); } catch { /* gone */ } return VERDICT_DENY; }
  let ours: number;
  try { ours = Number(lib.syscall(SYS_PIDFD_GETFD, pidfd, t.fd, null)); } finally { try { closeSync(pidfd); } catch { /* gone */ } }
  if (ours < 0) return verdictErr(errNo(lib));
  try {
    // A new open file description with the caller's flags (a file, a pipe, a terminal): never the caller's own, never created.
    const reopenFlags = (f & ~(O_CREAT | O_EXCL | O_TMPFILE | O_NOFOLLOW)) >>> 0;
    const fd = Number(lib.openat(AT_FDCWD, bufOf(`/proc/self/fd/${ours}`), reopenFlags, 0));
    return fd < 0 ? verdictErr(errNo(lib)) : injectFd(lib, listener, n.id, fd, cloexec);
  } finally { try { closeSync(ours); } catch { /* gone */ } }
}

/** Performs a single-path mutating call (mkdir/mknod): walks, refuses supervised finals, runs it on the walked
 *  parent handle, and returns the real result or errno. Creation syscalls report EEXIST truthfully. The
 *  caller's umask is already the target's (switched per trap in `supervise`), so no chmod correction is
 *  needed — and none is done, so setgid inheritance and default ACLs behave exactly as the kernel does them. */
function performMake(lib: SupervisorLib, procFd: number, dirfd: number, path: string, absolute: boolean, unsafe: readonly string[], mode: number, how: "mkdir" | "other", make: (parentFd: number, name: string) => number): SuperviseVerdict {
  const w = walkOne(lib, procFd, dirfd, path, absolute);
  if ("errno" in w) return verdictErr(w.errno);
  const { parentFd, name } = w;
  const done = (v: SuperviseVerdict): SuperviseVerdict => { try { closeSync(parentFd); } catch { /* answered */ } return v; };
  if (matchSupervised(parentFd, name, unsafe) || heldRefuses(parentFd, name, how)) return done(VERDICT_DENY);
  const r = make(parentFd, name);
  if (r !== 0) return done(verdictErr(errNo(lib)));
  return done({ val: 0, error: 0, cont: false });
}

const toldUnfollowable = new Set<string>();
/** Tells the command (on its stderr) that a link was refused because its target can't be followed to its end, once per target, at most eight. */
function noteUnfollowableLink(target: string): void {
  if (toldUnfollowable.size >= 8 || toldUnfollowable.has(target)) return;
  toldUnfollowable.add(target);
  const shown = target.replace(/[^\x20-\x7e]/g, "?").slice(0, 200);
  try { process.stderr.write(`moss: a link whose target this sandbox can't follow to its end is refused ("${shown}"): it may lead to a protected place.\n`); } catch { /* the command ended */ }
}

const toldHeldMoves = new Set<string>();
/** Tells the command (on its stderr: the shim's is the command's) that a held place was not moved, once per path, at most eight paths. */
function noteHeldMove(path: string): void {
  if (toldHeldMoves.size >= 8 || toldHeldMoves.has(path)) return;
  toldHeldMoves.add(path);
  const shown = path.replace(/[^\x20-\x7e]/g, "?").slice(0, 200);
  try { process.stderr.write(`moss: "${shown}" is a protected start-up place, or a folder holding one, and a command can't move it away from its name; it stays where it is.\n`); } catch { /* the command ended */ }
}

/** Whether the source of a rename or link is a socket whose folder is not under the run's socket folders (fstat by handle, no path walked again), or can't be told. */
function sourceIsOutsideSocket(lib: SupervisorLib, parentFd: number, name: string): boolean {
  const h = Number(lib.openat(parentFd, bufOf(name), O_PATH | O_NOFOLLOW, 0));
  if (h < 0) return false; // missing: the kernel's own error follows
  try {
    if (!fstatSync(h).isSocket()) return false;
    return !folderUnderRoots(lib, parentFd, socketRootsNow);
  } catch { return true; } finally { try { closeSync(h); } catch { /* inspected */ } }
}

/** Performs a two-path mutating call (rename/link): walks both parents, refuses a supervised destination, runs
 *  it on the walked handles, and returns the real result or errno. */
function performMove(lib: SupervisorLib, procFd: number, srcDirfd: number, srcPath: string, srcAbsolute: boolean, dstDirfd: number, dstPath: string, dstAbsolute: boolean, unsafe: readonly string[], exchange: boolean, move: (srcFd: number, srcName: string, dstFd: number, dstName: string) => number): SuperviseVerdict {
  const src = walkOne(lib, procFd, srcDirfd, srcPath, srcAbsolute);
  if ("errno" in src) return verdictErr(src.errno);
  const dst = walkOne(lib, procFd, dstDirfd, dstPath, dstAbsolute);
  if ("errno" in dst) { try { closeSync(src.parentFd); } catch { /* gone */ } return verdictErr(dst.errno); }
  const done = (v: SuperviseVerdict): SuperviseVerdict => {
    try { closeSync(src.parentFd); } catch { /* gone */ }
    try { closeSync(dst.parentFd); } catch { /* gone */ }
    return v;
  };
  if (matchSupervised(dst.parentFd, dst.name, unsafe) || heldRefuses(dst.parentFd, dst.name, "other")) return done(VERDICT_DENY);
  // The SOURCE too, in every move: a held name, or a folder above one, is never moved away from its name (a folder moved aside takes its read-only binds with it, and a staged copy could then be put
  // at the old name). An exchange puts the source's name where the destination's was as well, so it is a destination too. The command is told, once per path, on its own stderr.
  if (heldRefuses(src.parentFd, src.name, "other")) { noteHeldMove(srcPath); return done(VERDICT_DENY); }
  // An exchange puts the DESTINATION's file at the source's name: a socket there that lies outside the command's socket folders is moved by it as much as a source socket is.
  if (exchange && socketRootsNow.length > 0 && sourceIsOutsideSocket(lib, dst.parentFd, dst.name)) { noteRefusal("move", `${dstPath}`); return done(VERDICT_DENY); }
  // Mountpoints can never be renamed (the kernel reports EBUSY): a final name whose mount id differs from its
  // parent's lives on another mount — including same-filesystem bind mounts, which share the parent's device
  // and a dev+ino check would miss. Detected through the supervisor's own fds; fail closed when unreadable.
  const EBUSY = 16;
  for (const [fd, name] of [[src.parentFd, src.name], [dst.parentFd, dst.name]] as const) {
    const fin = lstatFinal(lib, fd, name);
    if ("errno" in fin) { if (fin.errno !== 2) return done(verdictErr(fin.errno)); else continue; } // missing: fine
    if (fin.kind === "missing") continue; // nothing there: no mount to protect
    const self = Number(lib.openat(fd, bufOf(name), O_PATH | O_NOFOLLOW, 0));
    if (self < 0) return done(verdictErr(errNo(lib)));
    let verdict: SuperviseVerdict | null = null;
    try {
      const selfMnt = mntIdOf(self);
      const parentMnt = mntIdOf(fd);
      if (selfMnt === null || parentMnt === null) verdict = VERDICT_DENY;
      else if (selfMnt !== parentMnt) verdict = verdictErr(EBUSY);
    } finally { try { closeSync(self); } catch { /* inspected */ } }
    if (verdict !== null) return done(verdict);
  }
  // The belt: a socket lying outside the command's socket folders is never moved or linked (a listener stays reachable under its new name), whichever name it is asked by.
  if (socketRootsNow.length > 0 && sourceIsOutsideSocket(lib, src.parentFd, src.name)) {
    noteRefusal("move", `${srcPath}`);
    return done(VERDICT_DENY);
  }
  const r = move(src.parentFd, src.name, dst.parentFd, dst.name);
  if (r !== 0) return done(verdictErr(errNo(lib)));
  return done({ val: 0, error: 0, cont: false });
}

// --- Unix sockets of a command's own (`bind` and `connect`) ---
// Where the sandbox lets a command use Unix sockets (names mode: `buildUserNotifFilter` with `sockets`, `unixSocketFilter` with `supervised`), `bind` and `connect`
// are answered HERE, on the caller's own socket, by the path's resolved handle, and never continued: the kernel would read the address in the caller's memory a second
// time after the answer (a thread can rewrite it between), and a continued call acts on whatever the descriptor number names by then (a `dup2` can swap it).
//   * the socket: taken from the caller with `pidfd_getfd` (the same open socket, so a `bind` or `connect` made on it is the caller's own);
//   * the address: read once (`process_vm_readv`) and parsed here; an address that is not a path (an abstract name, no address, another family) is performed as it came,
//     as is every call on a socket that is not a Unix one (the same call, on the same socket, the address read once);
//   * a path is walked from the caller's own root or working folder by handles (`walkOne`: a link on the way is refused), a link as the LAST name is followed by hand
//     (at most 8, each hop walked the same way: Chrome's profile holds a link to its socket), and the socket's folder, or one above it, must be one of the command's own
//     folders (`socketRootsNow`: compared by device and inode, up the folder's own `..` chain), else EACCES;
//   * `connect` needs a socket as the last name that is not a mount point (a bind mount made inside the command's own user namespace could put another socket there:
//     its mount id differs from its folder's), and is made through `/proc/self/fd/N` of OUR handle on it, never through the name; `bind` makes the name through
//     `/proc/self/fd/N/<name>` of our handle on its folder, and a name that exists is EADDRINUSE as the kernel says;
//   * a socket that blocks is made not to for the call (`O_NONBLOCK`, put back), so the single thread that answers every trap never waits on a full listener: a full
//     backlog on a blocking socket answers EAGAIN, where the kernel would have waited.
const SYS_PIDFD_OPEN = 434, SYS_PIDFD_GETFD = 438; // the same on x86-64 and arm64
const AF_UNIX = 1, SOL_SOCKET = 1, SO_DOMAIN = 39;
const EBADF = 9, EFAULT = 14, ENAMETOOLONG = 36, ENOTSOCK = 88, EADDRINUSE = 98, ECONNREFUSED = 111;
const F_GETFL = 3, F_SETFL = 4, O_NONBLOCK = 0o4000;
const LINK_HOPS = 8;

/** The caller's descriptor `fd`, taken with `pidfd_getfd` (a new descriptor of ours on the same open file), or the errno. */
function takeCallerFd(lib: SupervisorLib, listener: number, n: SupervisorNotif, fd: number): { fd: number } | { errno: number } {
  const tgid = tgidOf(n.pid);
  if (tgid === null) return { errno: EACCES };
  const pidfd = Number(lib.syscall(SYS_PIDFD_OPEN, tgid, 0, null));
  if (pidfd < 0) return { errno: errNo(lib) === 38 ? 38 : EACCES };
  // The caller may have died and its pid been reused between the notification and `pidfd_open`: the id still being valid means the process we opened is the one that asked.
  if (!notifIdValid(lib, listener, n.id)) { try { closeSync(pidfd); } catch { /* gone */ } return { errno: EACCES }; }
  let ours: number;
  let err = 0;
  try { ours = Number(lib.syscall(SYS_PIDFD_GETFD, pidfd, fd, null)); if (ours < 0) err = errNo(lib); } finally { try { closeSync(pidfd); } catch { /* gone */ } }
  return ours < 0 ? { errno: err === 0 ? EACCES : err } : { fd: ours };
}

/** The domain of a socket (`SO_DOMAIN`), or minus the errno (ENOTSOCK for a descriptor that is not one). */
function socketDomain(lib: SupervisorLib, fd: number): number {
  const value = Buffer.alloc(4);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(4, 0);
  if (lib.getsockopt(fd, SOL_SOCKET, SO_DOMAIN, ffiPtr(value), ffiPtr(len)) !== 0) return -(errNo(lib) || ENOTSOCK);
  return value.readInt32LE(0);
}

/** A `sockaddr_un` naming `path`, and its length; null when it doesn't fit (108 bytes with the closing NUL). */
function sockaddrUn(path: string): { buf: Buffer; len: number } | null {
  const bytes = Buffer.from(path, "utf8");
  if (bytes.length + 1 > 108) return null;
  const buf = Buffer.alloc(110);
  buf.writeUInt16LE(AF_UNIX, 0);
  bytes.copy(buf, 2);
  return { buf, len: 2 + bytes.length + 1 };
}

/** A folder's device and inode (bigints, read now), or null. */
function folderId(fd: number): { dev: bigint; ino: bigint } | null {
  try { const s = fstatSync(fd, { bigint: true }); return { dev: s.dev, ino: s.ino }; } catch { return null; }
}

/** Whether the folder `dirFd`, or one above it, is one of `roots` (by device and inode, read now), climbing its own `..` by handles up to the caller's root.
 *
 *  THE INVARIANT (why this is the whole defence against a socket that is not really in a root): every step of the climb is on ONE mount (the mount id never changes), so the `..` chain is the real
 *  directory tree of that mount; a root is matched by device and inode on that same mount; and the caller (`socketByPath`) checks that the socket file is on its folder's mount. So the socket
 *  lies in the root. Every way to make an outside socket appear inside a root puts a mount boundary between the socket and the root, or changes the identity of the folder it matches: a bind or
 *  rbind of a folder into the root (the folder is a mount: its first `..` changes the mount id), a bind OVER the root itself or over a folder above it (the folder's identity is no longer the
 *  root's: no match), an overlay (its mount is another), a FUSE mount of the command's own, a moved mount. A command in a namespace of its own with no extra mounts sees the same files, so it keeps
 *  its sockets. The climb never needs to know which namespace the caller is in. */
export function folderUnderRoots(lib: SupervisorLib, dirFd: number, roots: readonly string[]): boolean {
  const ids: { dev: bigint; ino: bigint }[] = [];
  for (const r of roots) { try { const s = lstatSync(r, { bigint: true }); if (s.isDirectory()) ids.push({ dev: s.dev, ino: s.ino }); } catch { /* not there now: nothing is inside it */ } }
  if (ids.length === 0) return false;
  let cur = Number(lib.openat(dirFd, bufOf("."), O_PATH, 0));
  if (cur < 0) return false;
  // The climb never crosses a mount boundary: a folder that is itself a mount (a command in its own mount namespace can `mount --rbind /run "$TMPDIR/x"`) has `..` on the
  // mount point's other side, so climbing out of it would "reach" a root that the folder is not part of. Every step must be on the mount the climb started on.
  const mount0 = mntIdOf(cur);
  if (mount0 === null) { try { closeSync(cur); } catch { /* refused */ } return false; }
  try {
    for (let i = 0; i < 256; i++) {
      const id = folderId(cur);
      if (id === null) return false;
      if (ids.some((x) => x.dev === id.dev && x.ino === id.ino)) return true;
      const up = Number(lib.openat(cur, bufOf(".."), O_PATH, 0));
      if (up < 0) return false;
      if (mntIdOf(up) !== mount0) { try { closeSync(up); } catch { /* refused */ } return false; }
      const upId = folderId(up);
      try { closeSync(cur); } catch { /* climbed */ }
      cur = up;
      if (upId === null || (upId.dev === id.dev && upId.ino === id.ino)) return upId !== null && ids.some((x) => x.dev === upId.dev && x.ino === upId.ino); // the root: nothing above it
    }
    return false;
  } finally { try { closeSync(cur); } catch { /* climbed */ } }
}

/** The text of a link (`readlinkat` on a handle), or null. */
function readLinkAt(lib: SupervisorLib, parentFd: number, name: string): string | null {
  const buf = Buffer.alloc(4097);
  const n = Number(lib.readlinkat(parentFd, bufOf(name), ffiPtr(buf), 4096));
  return n > 0 && n <= 4096 ? buf.subarray(0, n).toString("utf8") : null;
}

/** As `walkOne`, from one of OUR folder handles for a relative path (consumed, like `walkOne`'s base) and from the caller's root for an absolute one. */
function walkFrom(lib: SupervisorLib, procFd: number, baseFd: number, path: string): { parentFd: number; name: string } | { errno: number } {
  const absolute = path.startsWith("/");
  const { dir, name } = splitParent(path);
  let base = baseFd;
  if (absolute) {
    try { closeSync(baseFd); } catch { /* replaced */ }
    const r = resolveBase(lib, procFd, true, AT_FDCWD);
    if (r.fd < 0) return { errno: r.err };
    base = r.fd;
  }
  if (name === "") {
    if (!absolute) { try { closeSync(base); } catch { /* refused */ } return { errno: 2 }; }
    return { parentFd: base, name: "." };
  }
  if (dir === "" && !absolute) return { parentFd: base, name };
  const w = openParentDir(lib, base, dir, procFd);
  if ("errno" in w) return w;
  return { parentFd: w.parentFd, name };
}

/** `bind` or `connect` on a Unix socket by a path: see the head of this section. */
function socketByPath(lib: SupervisorLib, procFd: number, sock: number, isBind: boolean, path: string, unsafe: readonly string[]): SuperviseVerdict {
  if (socketRootsNow.length === 0) return VERDICT_DENY; // the filter traps nothing without roots
  let w = walkOne(lib, procFd, AT_FDCWD, path, path.startsWith("/"));
  if ("errno" in w) return w.errno === 20 ? VERDICT_DENY : verdictErr(w.errno); // a link on the way is refused, not "not a folder"
  for (let hops = 0; ; hops++) {
    const { parentFd, name } = w as { parentFd: number; name: string };
    const closeParent = (): void => { try { closeSync(parentFd); } catch { /* answered */ } };
    const fin = lstatFinal(lib, parentFd, name);
    if ("errno" in fin) { closeParent(); return verdictErr(fin.errno); }
    if (fin.kind === "link" && !isBind) {
      const text = hops >= LINK_HOPS ? null : readLinkAt(lib, parentFd, name);
      if (text === null) { closeParent(); return hops >= LINK_HOPS ? verdictErr(40) : VERDICT_DENY; }
      w = walkFrom(lib, procFd, parentFd, text); // consumes parentFd
      if ("errno" in w) return w.errno === 20 ? VERDICT_DENY : verdictErr(w.errno);
      continue;
    }
    try {
      if (isBind) {
        if (fin.kind !== "missing") return verdictErr(EADDRINUSE); // the kernel's own answer, a dangling link included
        if (!folderUnderRoots(lib, parentFd, socketRootsNow)) return VERDICT_DENY;
        if (matchSupervised(parentFd, name, unsafe) || heldRefuses(parentFd, name, "file")) return VERDICT_DENY;
        const at = sockaddrUn(`/proc/self/fd/${parentFd}/${name}`);
        if (at === null) return verdictErr(ENAMETOOLONG);
        if (Number(lib.bind(sock, ffiPtr(at.buf), at.len)) !== 0) return verdictErr(errNo(lib));
        recordBoundSocket(lib, parentFd, name);
        return { val: 0, error: 0, cont: false };
      }
      if (fin.kind === "missing") return verdictErr(2);
      if (fin.kind === "dir") return verdictErr(ECONNREFUSED);
      if (!folderUnderRoots(lib, parentFd, socketRootsNow)) return VERDICT_DENY;
      const self = Number(lib.openat(parentFd, bufOf(name), O_PATH | O_NOFOLLOW, 0));
      if (self < 0) return verdictErr(errNo(lib));
      try {
        let isSocket = false;
        try { isSocket = fstatSync(self).isSocket(); } catch { return VERDICT_DENY; }
        if (!isSocket) return verdictErr(ECONNREFUSED);
        const selfMnt = mntIdOf(self), parentMnt = mntIdOf(parentFd);
        if (selfMnt === null || parentMnt === null || selfMnt !== parentMnt) return VERDICT_DENY; // a mount point: not the file the folder holds
        if (!boundHere(self)) return VERDICT_DENY; // a socket this run's own bind didn't make, whatever its name or folder
        const at = sockaddrUn(`/proc/self/fd/${self}`);
        if (at === null) return VERDICT_DENY;
        const flags = Number(lib.fcntl(sock, F_GETFL, 0));
        if (flags < 0) return verdictErr(errNo(lib));
        const blocking = (flags & O_NONBLOCK) === 0;
        if (blocking && Number(lib.fcntl(sock, F_SETFL, (flags | O_NONBLOCK) >>> 0)) < 0) return verdictErr(errNo(lib));
        let r: number, err = 0;
        try { r = Number(lib.connect(sock, ffiPtr(at.buf), at.len)); if (r !== 0) err = errNo(lib); } finally { if (blocking) lib.fcntl(sock, F_SETFL, flags >>> 0); }
        return r === 0 ? { val: 0, error: 0, cont: false } : verdictErr(err === 0 ? EACCES : err);
      } finally { try { closeSync(self); } catch { /* inspected */ } }
    } finally { closeParent(); }
  }
}

/** One trapped `bind` or `connect`: see the head of this section. */
function performSocket(lib: SupervisorLib, listener: number, n: SupervisorNotif, proc: { fd: number }, unsafe: readonly string[]): SuperviseVerdict {
  const isBind = n.nr === 49 || n.nr === 200;
  const fd = signedArg(n.args[0] ?? -1n);
  const addrPtr = n.args[1] ?? 0n;
  const len = Number((n.args[2] ?? 0n) & 0xffffffffn);
  if (fd < 0) return verdictErr(EBADF);
  if (len === 0 || len > 128) return verdictErr(22); // EINVAL: the kernel's own, a `sockaddr_storage` at most
  if (addrPtr === 0n) return verdictErr(EFAULT);
  const addr = readPathOnce(lib, n.pid, addrPtr, len);
  if (addr === null && (lastReadErrno === 1 || lastReadErrno === EACCES)) return verdictErr(EACCES); // the read was REFUSED (not a bad pointer): never answered as one
  if (addr === null || addr.length < len) return verdictErr(EFAULT);
  const got = takeCallerFd(lib, listener, n, fd);
  if ("errno" in got) return verdictErr(got.errno);
  const sock = got.fd;
  try {
    const domain = socketDomain(lib, sock);
    if (domain < 0) return verdictErr(-domain);
    const asIs = (): SuperviseVerdict => {
      const r = Number(isBind ? lib.bind(sock, ffiPtr(addr), len) : lib.connect(sock, ffiPtr(addr), len));
      return r === 0 ? { val: 0, error: 0, cont: false } : verdictErr(errNo(lib) || EACCES);
    };
    // Not a Unix socket, or an address that isn't a path (no address: bind's autobind; an abstract name, private to the command's own network namespace; another family): as it came.
    if (domain !== AF_UNIX || len <= 2 || addr.readUInt16LE(0) !== AF_UNIX || addr[2] === 0) return asIs();
    const end = addr.indexOf(0, 2);
    const path = addr.subarray(2, end < 0 ? len : end).toString("utf8");
    const v = socketByPath(lib, proc.fd, sock, isBind, path, unsafe);
    if (v === VERDICT_DENY) noteRefusal(isBind ? "bind" : "connect", path);
    return v;
  } finally { try { closeSync(sock); } catch { /* ours */ } }
}

/** Dispatches one trapped call: pins `/proc/<pid>`, checks the notification is still live, runs the call
 *  under the target's own umask (read through the pinned handle), then performs the operation on walked
 *  handles (or continues a read, or refuses a supervised plant). Never lets the kernel re-read the target's
 *  pointers. The supervisor is single-threaded here (the loop awaits only between traps), so switching the
 *  umask around each performed call is safe. */
function performTrap(lib: SupervisorLib, listener: number, n: SupervisorNotif, unsafe: readonly string[]): SuperviseVerdict {
  const spec = [...(trapTable() ?? TRAPS_X64), ...(socketTrapTable() ?? [])].find((t) => t.nr === n.nr);
  if (spec === undefined) return VERDICT_DENY; // fail closed: the filter only traps the table
  // Pin /proc/<pid> FIRST, then check the id is still valid: a recycled pid gets a fresh id, so answering
  // would hit the wrong process — the loop's second check (before answering) closes the other side.
  const proc = openProcPid(lib, n.pid);
  if (proc.fd < 0) return VERDICT_DENY;
  try {
    if (!notifIdValid(lib, listener, n.id)) return VERDICT_DENY;
    // The target's umask, read through the pinned handle and switched around the single-threaded perform,
    // so setgid inheritance and default ACLs behave exactly as the kernel does them. Unreadable refuses:
    // never run a performed call under a guessed mask.
    const umask = targetUmask(proc.fd);
    if (umask === null) return VERDICT_DENY;
    const prev = lib.umask(umask);
    try {
      return dispatchTrap(lib, listener, n, spec, proc, unsafe);
    } finally {
      lib.umask(prev);
    }
  } finally {
    try { closeSync(proc.fd); } catch { /* pinned */ }
  }
}

/** Runs one trapped call: reads every pointer argument ONCE, then performs the operation on walked handles
 *  (or continues a read, or refuses a supervised plant). The umask is already the target's. */
function dispatchTrap(lib: SupervisorLib, listener: number, n: SupervisorNotif, spec: TrapSpec, proc: { fd: number }, unsafe: readonly string[]): SuperviseVerdict {
    if (spec.kind === "socket") return performSocket(lib, listener, n, proc, unsafe);
    const dirfdAt = (at: number): number => signedArg(n.args[at - 1] ?? -100n);
    const dirfdOf = (at: number): number => (spec.dirfd === -1 ? AT_FDCWD : dirfdAt(at));
    // Every pointer argument is read ONCE per trapped call: later reads hit this cache, so a thread rewriting
    // the target's memory mid-decision cannot change what the supervisor acts on.
    const cache = new Map<number, string | null>();
    const readAt = (at: number): string | null => {
      if (cache.has(at)) return cache.get(at)!;
      const a = n.args[at];
      const s = a === undefined ? null : readCString(lib, n.pid, a);
      cache.set(at, s);
      return s;
    };
    // The *at flags word (absent on legacy rename/renameat/link: always 0 — never a neighbouring register).
    const atFlags = spec.flagsAt === undefined ? 0 : Number(n.args[spec.flagsAt] ?? 0n);
    if (spec.kind === "open" || spec.kind === "creat") {
      // Flags and mode are values, not pointers: no TOCTOU in reading them.
      const isOpenAt2 = spec.how !== undefined;
      let flags: bigint;
      let mode = 0;
      if (isOpenAt2) {
        // openat2: flags, mode and resolve live in its open_how struct. Never CONTINUE: the kernel would
        // re-read that memory — perform every openat2. The walk refuses every link and stays pinned under
        // the target's root (as strict as RESOLVE_NO_SYMLINKS), but it cannot emulate a scoped lookup, so
        // RESOLVE_BENEATH and RESOLVE_IN_ROOT are refused rather than silently ignored.
        const howAddr = n.args[spec.how];
        if (howAddr === undefined || howAddr === 0n) return VERDICT_DENY;
        const how = readPathOnce(lib, n.pid, howAddr, 32);
        if (how === null || how.length < 24) return VERDICT_DENY;
        flags = how.readBigUInt64LE(0);
        mode = Number(how.readBigUInt64LE(8) & 0o7777n);
        const resolve = how.readBigUInt64LE(16);
        if ((resolve & BigInt(RESOLVE_BENEATH | RESOLVE_IN_ROOT)) !== 0n) return VERDICT_DENY;
      } else if (spec.kind === "creat") {
        flags = BigInt(O_CREAT | O_WRONLY | O_TRUNC);
        mode = Number((n.args[1] ?? 0n) & 0o7777n);
      } else {
        flags = n.args[spec.dirfd === -1 ? 1 : 2] ?? 0n;
        if ((flags & BigInt(O_CREAT)) !== 0n) mode = Number((n.args[spec.dirfd === -1 ? 2 : 3] ?? 0n) & 0o7777n);
      }
      if (!openWrites(flags) && !isOpenAt2) return VERDICT_CONT; // reads pass untouched
      const at = spec.paths[0]!;
      const s = readAt(at);
      if (s === null) return VERDICT_DENY; // unreadable: fail closed
      // `> /dev/stderr`, `> /proc/self/fd/1`, a redirect into `/proc/self/oom_score_adj`: names that mean the CALLER's own descriptors and /proc entries, not ours.
      // Only a TRUE write or create: `openWrites` also says yes to a plain `opendir` (O_DIRECTORY is one of O_TMPFILE's bits), and a read of `/proc/<n>/fd` is the kernel's own
      // answer to give, never a refusal here. Any true write under another process's `/proc/<n>/` is refused (the supervisor's pid numbers are not the caller's).
      const f32 = Number(flags & 0xffffffffn);
      // An open of a /proc or /dev/fd name that neither creates (O_CREAT) nor makes an unnamed file (O_TMPFILE) can make no name: continued, like any other non-creating open of an
      // existing file. Flags are in registers (no thread can add one after this check); a swapped path can reach only another existing file under the same mounts; an existing held
      // file's read-only bind still refuses it and a missing one is ENOENT. This serves `unshare -Ur`, `newuidmap` and a parent writing its CHILD's `/proc/<pid>/uid_map`.
      if (!isOpenAt2 && /^\/(?:proc\/|dev\/(?:fd\/|std(?:in|out|err)$))/.test(s) && (f32 & O_CREAT) === 0 && (f32 & O_TMPFILE) !== O_TMPFILE) return VERDICT_CONT;
      const trueWrite = (f32 & 0o3) !== 0 || (f32 & (O_CREAT | O_TRUNC | O_APPEND)) !== 0 || (f32 & O_TMPFILE) === O_TMPFILE;
      if (trueWrite) {
        const magic = translateMagic(s, n.pid);
        if (magic !== null) return performMagic(lib, listener, n, flags, mode, magic);
      }
      return performOpen(lib, listener, n.id, proc.fd, dirfdOf(at), s, s.startsWith("/"), flags, mode, unsafe, isOpenAt2);
    }
    if (spec.paths.length === 1) {
      const at = spec.paths[0]!;
      const s = readAt(at);
      if (s === null) return VERDICT_DENY;
      const dirfd = dirfdOf(at);
      const absolute = s.startsWith("/");
      if (spec.nr === 266 || spec.nr === 36 || spec.nr === 88) {
        // symlink(linkpath): the target is just bytes, never resolved — only the linkpath is walked.
        const linkAt = spec.paths[spec.paths.length - 1]!;
        const link = readAt(linkAt);
        if (link === null) return VERDICT_DENY;
        const linkDirfd = spec.dirfd === -1 ? AT_FDCWD : dirfdAt(linkAt);
        const w = walkOne(lib, proc.fd, linkDirfd, link, link.startsWith("/"));
        if ("errno" in w) return verdictErr(w.errno);
        const done = (v: SuperviseVerdict): SuperviseVerdict => { try { closeSync(w.parentFd); } catch { /* answered */ } return v; };
        if (matchSupervised(w.parentFd, w.name, unsafe) || heldRefuses(w.parentFd, w.name, "other")) return done(VERDICT_DENY);
        const target = readAt(0); // the TARGET is argument 0 of symlink and symlinkat; `at` is the walked linkpath, and reading it made every link point at its own name
        if (target === null) return done(VERDICT_DENY);
        if (heldTargetRefuses(lib, proc.fd, target, w.parentFd)) return done(VERDICT_DENY); // a link whose target IS a held name: a program of the person's writing through it later (outside this sandbox) would edit the held file
        const r = lib.symlinkat(bufOf(target), w.parentFd, bufOf(w.name));
        if (r !== 0) return done(verdictErr(errNo(lib)));
        return done({ val: 0, error: 0, cont: false });
      }
      const isMknod = n.nr === 133 || n.nr === 259 || n.nr === 33;
      // mknod's mode carries the file-type bits (S_IFIFO and friends) above the permission bits: keep them,
      // so a FIFO is still a FIFO. mkdir's mode is permissions only.
      const mode = spec.kind === "mutate" ? Number((n.args[at + 1] ?? 0o777n) & (isMknod ? 0o177777n : 0o7777n)) : 0;
      const isMkdir = spec.nr === 83 || spec.nr === 258 || spec.nr === 34;
      return performMake(lib, proc.fd, dirfd, s, absolute, unsafe, mode, isMkdir ? "mkdir" : "other", (parentFd, name) => {
        if (spec.nr === 83 || spec.nr === 258 || spec.nr === 34) return lib.mkdirat(parentFd, bufOf(name), mode >>> 0);
        const dev = isMknod ? Number(n.args[at + 2] ?? 0n) : 0;
        return lib.mknodat(parentFd, bufOf(name), mode >>> 0, dev);
      });
    }
    // rename/link: two paths. The destination is identity-checked; the source is walked so the handles the
    // kernel acts on are ours (a link on the way is refused, never followed).
    const srcAt = spec.paths[0]!, dstAt = spec.paths[1]!;
    const src = readAt(srcAt);
    const dst = readAt(dstAt);
    if (src === null || dst === null) return VERDICT_DENY;
    const isLink = n.nr === 265 || n.nr === 37 || n.nr === 86;
    if (isLink && (atFlags & AT_SYMLINK_FOLLOW) !== 0) return VERDICT_DENY; // following a link to hardlink it: refuse
    const move = (srcFd: number, srcName: string, dstFd: number, dstName: string): number => {
      if (isLink) return lib.linkat(srcFd, bufOf(srcName), dstFd, bufOf(dstName), atFlags);
      return lib.renameat2(srcFd, bufOf(srcName), dstFd, bufOf(dstName), atFlags);
    };
    const exchange = !isLink && (atFlags & 2) !== 0; // RENAME_EXCHANGE
    return performMove(lib, proc.fd, dirfdOf(srcAt), src, src.startsWith("/"), dirfdOf(dstAt), dst, dst.startsWith("/"), unsafe, exchange, move);
}

/** Whether the listener has a notification waiting (milliseconds to wait). */
export function pollReadable(lib: NonNullable<ReturnType<typeof openSupervisorLib>>, listener: number, timeoutMs: number): boolean {
  const fds = Buffer.alloc(8);
  fds.writeInt32LE(listener, 0);
  fds.writeUInt16LE(1, 4); // POLLIN
  return (lib.poll(ffiPtr(fds), 1, timeoutMs) as number) > 0;
}

export type SupervisorLib = NonNullable<ReturnType<typeof openSupervisorLib>>;

/** Runs the supervisor loop until `isDone`: performs every trapped call and answers with the real result,
 *  re-checking each notification's id immediately before answering it. Yields between polls so the child's exit
 *  is noticed. The supervisor runs as the sandbox's user (no user namespace in the sandbox) with its own
 *  unfiltered thread, so performed operations carry identical ownership and permission semantics; each trap
 *  runs under the target's own umask (switched around the single-threaded perform), and kernel mounts still
 *  apply to every performed call.
 *
 *  Note on future confinement: any Landlock or LSM policy applied to the supervisor itself would be bypassed
 *  by design here — performed calls act with the supervisor's credentials on the supervisor's fds, not the
 *  target's. Confinement belongs in the mounts (read-only binds) and the identity checks, not in restricting
 *  this process. */
/** Called once per turn of the supervise loop (the shim reaps adopted orphans there). */
let idleHook: (() => void) | null = null;
export function setSuperviseIdleHook(fn: (() => void) | null): void { idleHook = fn; }

export async function supervise(lib: SupervisorLib, listener: number, unsafe: readonly string[], isDone: () => boolean, held: HeldIndex | null = null, socketRoots: readonly string[] = [], notesFd = -1): Promise<void> {
  heldNow = held;
  socketRootsNow = socketRoots;
  notesFdNow = notesFd;
  const selfRefusal = supervisorSelfRefusal();
  if (selfRefusal !== null) return; // fail closed: the shim maps a supervisor that never answers to refusal
  const me = lib.getpid() as number;
  // A trap from our own process (the worker thread that installed the filter shares our pid as its tgid but
  // reports its own tid): always continue without touching it.
  const isOurs = (tid: number): boolean => {
    if (tid === me) return true;
    try { return existsSync(`/proc/self/task/${tid}`); } catch { return false; }
  };
  // The target must run as us (the sandbox keeps the user's uid; no-new-privs blocks setuid gain): real,
  // effective AND filesystem uids must all match ours. Checked once against the first foreign trap — a
  // foreign user means fail closed for the rest of the run.
  let idsOk: boolean | null = null;
  const self = selfIds();
  for (;;) {
    if (isDone()) return;
    idleHook?.();
    if (!pollReadable(lib, listener, 50)) continue;
    // Drain what's queued: re-poll (0ms) before every receive, since a receive blocks on an empty queue.
    for (;;) {
      if (!pollReadable(lib, listener, 0)) break;
      const n = recvNotif(lib, listener);
      if (n === null) break;
      if (isOurs(n.pid)) {
        if (notifIdValid(lib, listener, n.id)) sendVerdict(lib, listener, n.id, VERDICT_CONT);
        continue;
      }
      if (idsOk === null) {
        const t = targetIds(n.pid);
        idsOk = t !== null && self !== null &&
          t.ruid === self.ruid && t.euid === self.euid && t.fsuid === self.fsuid;
      }
      if (!idsOk) {
        if (notifIdValid(lib, listener, n.id)) sendVerdict(lib, listener, n.id, VERDICT_DENY);
        continue;
      }
      // The trap runs under the target's own umask (read through its pinned /proc handle inside the trap,
      // refused when unreadable); the loop's pre-answer id check is the second half of the pid sandwich.
      const verdict = performTrap(lib, listener, n, unsafe);
      if (notifIdValid(lib, listener, n.id)) sendVerdict(lib, listener, n.id, verdict);
    }
    await Bun.sleep(0);
  }
}
