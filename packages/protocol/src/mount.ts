// THE MOUNT LINK: what a file-server helper and the engine say to each other (the owner's ruling of 12-01: another
// computer's files as a real, live folder at `<scratch>/home/<Computer>/…` in the bot's own environment; nothing
// mounted on the peer; `cd home/<Computer>/x` still means "run there").
//
// The helper (one per OS, lane FS: FUSE in a private namespace on Linux, NFSv3 on loopback on macOS, WinFsp in the pool
// account's session on Windows) holds NO policy. It turns each kernel request into ONE call below, sent to the engine
// that started it; the engine answers each by the holder's `tree.*` code (`RemoteHolder` for another computer), so
// every request meets the holder's fence, peer floor and judge as a tool call does. What may be written comes from a
// grant settled before the command (`writable` and the holder's own check); the helper never decides.
//
// TRANSPORT. NDJSON JSON-RPC 2.0 (this package's `jsonrpc`/`ndjson`), on a channel the engine makes for ONE mount:
//   * macOS and Linux: a Unix socket at `<MOSS_HOME>/run/mounts/<mountId>.sock`, its folder 0700, the socket 0600.
//   * Windows: a named pipe `\\.\pipe\moss-mount-<mountId>` whose DACL names only the engine's and the pool account's
//     SIDs.
// The helper connects; the engine never connects to a helper. Requests go helper → engine; the engine sends only the
// notifications `mount.invalidate` and `mount.end`.
//
// WHO MAY CONNECT. Only the helper process the engine itself started for that mount:
//   1. The engine makes the mount id and a 32-byte random token, spawns the helper, and writes the token (64 hex
//      characters and a newline) to the helper's STDIN, then closes it. Never on argv, in the environment or in a file.
//   2. The engine accepts ONE connection on the channel. Before reading a byte it checks the peer's process id against
//      the helper it spawned: `SO_PEERCRED` (Linux), `LOCAL_PEERPID` (macOS), `GetNamedPipeClientProcessId` (Windows).
//      Any other process: closed without an answer.
//   3. The first request is `mount.hello` with the token (compared in constant time) and `MOUNT_PROTOCOL`. A wrong token
//      or protocol: the error, then closed. After a hello the channel accepts no other connection, and the token is
//      spent: a helper that loses its connection is ended, and the mount with it.
//
// DEADLINES (a silent link must become an error, never a frozen mount: lane FS's probe, S6):
//   * The engine answers every request within `MOUNT_DEADLINE.engineMs` of reading it. A holder call still running then
//     is cancelled and answered `ETIMEDOUT`. A computer that is off answers `EIO` at once (`computer_offline` is never
//     a hang).
//   * The helper answers the KERNEL within `MOUNT_DEADLINE.helperMs` of the kernel's request, with `EIO` when the
//     engine hasn't answered by then (or the channel broke). Every kernel-side timeout must exceed it: on macOS the NFS
//     mount's `timeo` (deciseconds) at least `MOUNT_DEADLINE.nfsTimeoDeciseconds`; FUSE waits as long as the helper
//     takes, so the helper's own deadline is the bound there; WinFsp's IRP timeout above it too.
//
// ERRORS. A refused request is a JSON-RPC error whose `data` is `MountErrorData` (`errno`, a short message). The engine
// maps the holder's typed failures by `mountErrnoOf`; the helper turns `errno` into the OS's own code (NFS3ERR_*,
// -errno for FUSE, NTSTATUS for WinFsp). The helper refuses itself, never sending: hard links (`EPERM`), device nodes and
// fifos (`EPERM`), and anything it can't express. It answers statfs and locks locally (locks are local-only: macOS
// `locallocks`, FUSE without lock forwarding, WinFsp's own).
//
// CACHING. Attributes and directory entries may be cached for `MOUNT_CACHE.attrTtlMs`; a lookup that found nothing is
// never cached (`negativeTtlMs: 0`), so a file made on the other computer shows at once. File data: close-to-open
// (re-checked at each open by its attributes). The engine sends `mount.invalidate` for every path it knows changed
// outside this mount (its own file tools, another mount, a `tree_changed` watch) and after each of this mount's own
// changes, which the helper applies at once.
//
// PATHS. Every path is relative to the mount's root (the other computer's `home/<Computer>/` in the folder tree),
// `/`-separated, without `.`, `..`, empty or NUL parts; `""` is the root. A file's `id` is stable for the file's life on
// its computer (the same file under a new name keeps it), and different for every live file there.
import { z } from "zod";

/** The mount link's version, `major.minor`; a helper and an engine of different majors don't talk. */
export const MOUNT_PROTOCOL = { major: 1, minor: 0 } as const;

/** The deadlines above. */
export const MOUNT_DEADLINE = {
  /** The engine answers every request within this (or answers `ETIMEDOUT`). */
  engineMs: 1500,
  /** The helper answers the kernel within this (`EIO` when the engine hasn't). */
  helperMs: 2000,
  /** macOS NFS: the mount's `timeo` at least this (3 s per try), above `helperMs`. */
  nfsTimeoDeciseconds: 30,
} as const;

/** What may be cached, and for how long. */
export const MOUNT_CACHE = { attrTtlMs: 1000, entryTtlMs: 1000, negativeTtlMs: 0, data: "close-to-open" } as const;

/** The most one read or write carries (a kernel request larger than this is split by the helper). */
export const MOUNT_IO_MAX = 1024 * 1024;
/** The most entries one `mount.readdir` page carries. */
export const MOUNT_READDIR_MAX = 1024;

export const MountErrno = z.enum([
  "ENOENT", "EEXIST", "EACCES", "EPERM", "EROFS", "ENOTDIR", "EISDIR", "ENOTEMPTY", "EINVAL", "EFBIG", "EXDEV",
  "ENOSPC", "EIO", "ETIMEDOUT", "ENOTSUP", "ESTALE", "ENAMETOOLONG", "ELOOP",
]);
export type MountErrno = z.infer<typeof MountErrno>;
/** A refused request's JSON-RPC error `data`. */
export const MountErrorData = z.object({ errno: MountErrno, message: z.string().max(1000) });
export type MountErrorData = z.infer<typeof MountErrorData>;

/** A path inside the mount: relative, `/`-separated, no `.`, `..`, empty or NUL part; `""` is the root. */
export const MountPath = z.string().max(4096).refine(
  (p) => p === "" || p.split("/").every((s) => s !== "" && s !== "." && s !== ".." && !s.includes("\0")),
  "a mount path is relative, with no empty, `.` or `..` part",
);
/** A file's id: stable for its life on its computer, as a decimal string of at most 63 bits. */
export const MountFileId = z.string().regex(/^[1-9][0-9]{0,18}$/);

/** A file's attributes. `mode` holds only what the tree has: 0o755 for a folder, an executable file or (0o777) a link;
 *  0o644 for any other file. No owner travels: the helper shows every file as the mounting user's. */
export const MountAttr = z.object({
  id: MountFileId,
  type: z.enum(["file", "dir", "symlink"]),
  size: z.number().int().nonnegative(),
  mode: z.number().int().min(0).max(0o777),
  mtimeMs: z.number().nonnegative(),
  ctimeMs: z.number().nonnegative(),
  nlink: z.literal(1),
});
export type MountAttr = z.infer<typeof MountAttr>;

const Ok = z.object({ ok: z.literal(true) });
const Data = z.string().max(Math.ceil(MOUNT_IO_MAX / 3) * 4); // base64

/** Every request, its params and its result. Helper → engine. */
export const MOUNT_METHODS = {
  "mount.hello": {
    params: z.object({
      protocol: z.object({ major: z.number().int(), minor: z.number().int() }),
      token: z.string().regex(/^[0-9a-f]{64}$/),
      os: z.enum(["linux", "macos", "windows"]),
      mechanism: z.enum(["fuse", "nfs3", "winfsp"]),
    }),
    result: z.object({
      mountId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
      /** The other computer, as the folder tree names it (`home/<computer>/`). */
      computer: z.string().min(1).max(128),
      /** Whether any write may succeed (a settled grant, `MountGrant`); false: the helper may present the mount read-only. */
      writable: z.boolean(),
      deadlineMs: z.number().int().positive(),
      ioMax: z.number().int().positive(),
      cache: z.object({ attrTtlMs: z.number().int().nonnegative(), entryTtlMs: z.number().int().nonnegative(), negativeTtlMs: z.number().int().nonnegative() }),
    }),
  },
  "mount.getattr": { params: z.object({ path: MountPath }), result: z.object({ attr: MountAttr.nullable() }) },
  "mount.readdir": {
    params: z.object({ path: MountPath, cookie: z.string().max(256).optional(), limit: z.number().int().min(1).max(MOUNT_READDIR_MAX).optional() }),
    /** A page of entries (each with its attributes, `readdirplus`); `cookie` when there are more. */
    result: z.object({ entries: z.array(z.object({ name: z.string().min(1).max(255), attr: MountAttr })), cookie: z.string().max(256).optional() }),
  },
  "mount.read": {
    params: z.object({ path: MountPath, offset: z.number().int().nonnegative(), length: z.number().int().min(1).max(MOUNT_IO_MAX) }),
    result: z.object({ data: Data, eof: z.boolean() }),
  },
  /** Writes `data` at `offset` (past the end: the gap reads as zeros); durable on the other computer when answered. */
  "mount.write": {
    params: z.object({ path: MountPath, offset: z.number().int().nonnegative(), data: Data }),
    result: z.object({ attr: MountAttr }),
  },
  /** A new empty file; `exclusive`: `EEXIST` when the name is taken (O_EXCL), else an existing file is opened as is. */
  "mount.create": {
    params: z.object({ path: MountPath, exclusive: z.boolean(), executable: z.boolean().optional() }),
    result: z.object({ attr: MountAttr }),
  },
  "mount.mkdir": { params: z.object({ path: MountPath }), result: z.object({ attr: MountAttr }) },
  "mount.unlink": { params: z.object({ path: MountPath }), result: Ok },
  "mount.rmdir": { params: z.object({ path: MountPath }), result: Ok },
  /** POSIX rename: replaces an existing `to` of the same kind (a folder only when empty); `noReplace`: `EEXIST` instead. */
  "mount.rename": { params: z.object({ from: MountPath, to: MountPath, noReplace: z.boolean().optional() }), result: Ok },
  /** Size (truncate or extend with zeros), times, and the executable bit (the only mode the tree keeps). */
  "mount.setattr": {
    params: z.object({ path: MountPath, size: z.number().int().nonnegative().optional(), mtimeMs: z.number().nonnegative().optional(), atimeMs: z.number().nonnegative().optional(), executable: z.boolean().optional() }),
    result: z.object({ attr: MountAttr }),
  },
  "mount.symlink": { params: z.object({ path: MountPath, target: z.string().min(1).max(4096) }), result: z.object({ attr: MountAttr }) },
  "mount.readlink": { params: z.object({ path: MountPath }), result: z.object({ target: z.string().max(4096) }) },
  /** Every answered write is already durable; answered at once. */
  "mount.fsync": { params: z.object({ path: MountPath }), result: Ok },
} as const;
export type MountMethod = keyof typeof MOUNT_METHODS;

/** Engine → helper notifications. */
export const MOUNT_NOTIFICATIONS = {
  /** Drop the cached attributes and entries of these paths (and, with `all`, of everything). */
  "mount.invalidate": z.object({ paths: z.array(MountPath).max(10_000), all: z.boolean().optional() }),
  /** The mount ends (the command or session ended, the computer was unpaired, main moved): unmount and exit. */
  "mount.end": z.object({ reason: z.string().max(500) }),
} as const;

/** The errno the engine answers for a holder's typed failure (`ContractError`'s code, and the `errno` its detail names
 *  where the holder saw one on its own disk). */
export function mountErrnoOf(code: string, detail?: { errno?: unknown; reason?: unknown }): MountErrno {
  const raw = typeof detail?.errno === "string" ? MountErrno.safeParse(detail.errno) : undefined;
  if (raw?.success) return raw.data;
  switch (code) {
    case "not_found": return "ENOENT";
    case "conflict": return "EEXIST";
    case "fenced": case "refused": case "user_working": case "held": return "EACCES";
    case "read_only": return "EROFS";
    case "unsupported": return "ENOTSUP";
    case "timeout": case "cancelled": return "ETIMEDOUT";
    case "invalid": return "EINVAL";
    default: return "EIO"; // computer_offline, offline, closed, failed, and anything new
  }
}
