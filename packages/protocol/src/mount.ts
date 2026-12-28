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
//   * Linux: one end of a socketpair the engine has already connected, handed down to the launcher (Form A below); no
//     socket is listened on.
//   * macOS: a Unix socket at `<MOSS_HOME>/run/mounts/<mountId>.sock`, its folder 0700, the socket 0600 (Form B).
//   * Windows: the helper's own standard input and output, made by the engine when it starts the helper as the person's
//     account (the helper runs as the person, never as a pool account); nothing is listened on.
// The helper connects; the engine never connects to a helper. Requests go helper → engine; the engine sends only the
// notifications `mount.invalidate` and `mount.end`.
//
// WHO MAY CONNECT. Only the helper the engine started (or had started) for that mount, in one of two forms:
//   A. THE HANDED-DOWN LINK (Linux, where a local bot's Bash runs under the agent runtime's bubblewrap and the mount
//      launcher is started through the runtime's launcher hook, not spawned by the engine). The link is one end of a
//      socketpair the engine has already connected and hands down; there is no listening socket and no pid check:
//      possession of the descriptor is the proof. The token arrives on a descriptor the engine declares (the read end
//      of a pipe holding it), or on stdin. The launcher and the helper are one process, outside the command's pid
//      namespace and not dumpable, so the command can neither name nor trace it. REQUIRED, with a runner row (lane FS's
//      launcher, lane MQ's hook): inside the command `/proc/self/fd` holds neither the socketpair end nor the token pipe
//      (both close-on-exec before the bubblewrap chain, and on none of bubblewrap's `--sync-fd`, `--info-fd` or
//      passed-through descriptors).
//   B. THE LISTENING CHANNEL (macOS's NFS helper, and Windows, where the engine spawns the helper itself):
//      1. The engine makes the mount id (unguessable) and a 32-byte random token, spawns the helper, and writes the
//         token (64 hex characters and a newline) to the helper's STDIN, then closes it. Never on argv, in the
//         environment or in a file.
//      2. The channel: on macOS a Unix socket in a folder the engine makes 0700 before it binds, refused if the folder
//         exists and isn't a plain folder of the engine's own, no link followed; on Windows a named pipe created with
//         FILE_FLAG_FIRST_PIPE_INSTANCE and PIPE_REJECT_REMOTE_CLIENTS, its DACL naming only the engine's and the pool
//         account's SIDs.
//      3. Before reading a byte of a connection, the engine reads the peer's process id from the kernel at accept
//         (`LOCAL_PEERPID` on macOS, `GetNamedPipeClientProcessId` on Windows) and compares it with the helper it
//         spawned and has NOT reaped. Any other process: closed without an answer, and the engine keeps listening for
//         the right one.
//   In both forms the first request is `mount.hello` with the token, compared with a timing-safe equal on buffers of
//   equal length, and `MOUNT_PROTOCOL`. A wrong token or protocol: the error, then closed. The token is spent at hello;
//   any later connection is refused, even after the first one closes; a helper that loses its link is ended, and the
//   mount with it. The helper never chooses, holds or forwards a write grant's id: the engine attaches the grant to each
//   holder call itself.
//
// THE MOUNT POINT (the security review's conditions; every OS). `<scratch>/home/<Computer>` sits inside the bot's own
// writable scratch, and the engine's check and the kernel's mount are separate steps, so:
//   * The engine alone makes the scratch folder's `home` and the point (no link followed, the person's own), and reads
//     each of the three folders' identity right after making or checking it (a bigint lstat). It passes them to the
//     helper or the launcher as ONE argument, `--expect <dev>:<ino>,<dev>:<ino>,<dev>:<ino>` (decimal; the scratch
//     folder, `home`, the point, in that order).
//   * The helper mounts BY HANDLE, every component: it opens the scratch folder, then `home`, then the point, each with
//     no link followed (O_NOFOLLOW|O_DIRECTORY relative to the one before; Linux: `openat2` without symlinks), checks
//     each handle's owner and that it IS the folder `--expect` names, and mounts onto the last handle. Anything else:
//     no mount (Linux's launcher: exit 125 before its ready byte). It never creates or removes anything at the point.
//   * Every caller's profile denies writes to each scratch's `home/` and its points, the bot's own commands included,
//     so no command can swap or rename them while a mount is live (`fence/sandbox-settings.ts`, `mountHomePatterns`).
//   * Reads (macOS, condition 24): every caller is read-denied every scratch's `home/`, but a session reads ITS OWN
//     scratch's `home/` STATICALLY, live or not, its shell and its file tools alike, with no wait for a mount that
//     comes up during a turn. Safe because that `home/` is write-denied to every caller at all times: nothing a bot made
//     can be in it, only the folders the engine made and what the bot's own mounts show, which the HOLDER decides by the
//     grant. SHARED BY DESIGN: there is one mount per scratch folder, so every session of the same bot (its conversation
//     and its side threads) reads the same points. Drawn by leaving the own `home/` out of the read denies: the agent
//     runtime's `allowRead` can't re-open it (an allow counts only strictly inside a plain deny, and every pattern deny
//     is rendered after the allows). So the one pattern matching it (`scratch/*/home` for a bot, `scratch/_/*/home` for a
//     botless session) is left out of that session's READ list, and every other scratch's `home/` is denied there by its
//     literal path; writes keep every pattern and literal. THE WINDOW (accepted; a runtime item would let the pattern
//     stay whole): a scratch of the same kind made after the draw isn't read-denied to that session until its next draw
//     (its next turn); its writes stay denied. MOSS's own fenced profile reads the own `home/` too (its read allow,
//     rendered after the pattern denies), with no window.
//   * Writes through a live folder (condition 25): per command only, never in a session's drawn settings, through the
//     runtime's per-command `sandboxFor` answer taken after the mount came up for that command. NOT macOS-only: on
//     EVERY OS the drawn settings write-deny the scratch's `home/`, so a write through a point needs the runtime to
//     re-open it (`filesystem.allowWriteWithin`, 0.0.102, `MOUNT_WRITES_RUNTIME_MIN`): the answer for a command holding
//     a grant there drops the one pattern matching the session's own `home/`, keeps that `home/`'s literal deny and
//     names it alone in `allowWriteWithin`, and adds the point to `allowWrite` (`withWritesThrough`); a command without a
//     grant gets none of it; below 0.0.102 the point stays read-only and the bot is told. Linux: the launcher stage per
//     live point. macOS: no launcher (the mount is the session's): the same filesystem answer, and the helper's
//     `mount.writable` opened while that command runs (`macCommandSandboxFor`), in one answer with the bot's socket disk.
//   * STATUS: macOS is ON in production (THE SWITCH, `mountSwitchOn`): `moss-mount` beside the engine's executable
//     (`macosHelperPath`) is started by the engine at a bot's first command, the place made and read back, the hard guard
//     (the profiles' denies, the home's volume, the engine records, no older MOSS running) said yes. Linux is ON too, with
//     the launcher a deb or rpm installs (the launcher pair, the runtime's deny union at 0.0.101). Windows is ON wherever
//     WinFsp is installed (`mount/windows-mounts.ts`: the person's `moss-mount.exe` beside the engine, leases per command). A mount's
//     requests and a grant reach the other computer as the session's own tree call (`CoreTree.mountReach`).
//   * The walk that makes the scratch folder's `home/` and the point is by HANDLE on Linux (`MountManager.#pointByHandle`) and by path
//     elsewhere; the helper then mounts by handle on every OS, refusing any folder that isn't the one `--expect` names.
//   * macOS: the engine reads the mount back itself from the mount table without waiting: `f_fstypename` `nfs`,
//     `f_mntfromname` naming the mount id, and `f_mntonname` exactly the point's path as the engine made it; any other
//     recorded path is no mount. Linux: the launcher's `mount.mounted` (below). The engine keeps answering "no live
//     folder" for a session-scoped mount until the helper mounts by handle and the profiles deny (its hard guard).
//   * A helper that is gone never leaves its mount (macOS, the review's condition 13): when the helper exits or its link
//     closes, the engine unmounts that point AT ONCE, by force, through the helper's own `--unmount --mount <point>
//     --expect <scratch D:I>,<home D:I> --fsid <v0>:<v1> --from <mounted-from name>` (exit 0 gone, 3 nothing of ours,
//     125 refused, with `moss-mount: <reason>`), the fsid and source recorded when it mounted. Before every command a
//     session mount is live only with its helper running, its link open AND the mount table's check. A helper whose
//     link dies unmounts and exits by itself; an engine never adopts a MOSS mount it finds at a point: it unmounts it
//     the same way before making its own.
//   * What `--expect` proves: "a folder with that number on that device", never "the very folder the engine made".
//     On Linux, ext4 gives a freed inode number straight to the next folder made, so a folder removed and made again
//     at the same path can carry the same dev:ino (APFS doesn't reuse numbers). The rest is carried by the walk with no
//     link followed and the owner check, the mount living in the command's own namespace, the profiles' write denies on
//     `home/` and its points (nothing sandboxed can remove and remake them), and the engine's check before each command,
//     which catches a rename (a renamed folder keeps its number, so whatever replaces it has another). A same-number
//     folder can only follow a removed one, so no live mount is redirected: the mount lands at the path the engine made.
//
// DEADLINES (a silent link must become an error, never a frozen mount: lane FS's probe, S6):
//   * The engine answers every request within `MOUNT_DEADLINE.engineMs` of reading it. A holder call still running then
//     is abandoned: the engine answers `ETIMEDOUT` and drops the late result; the call may still complete on the
//     holder (as the helper never retries, below). A computer that is off answers `EIO` at once (`computer_offline` is never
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
// CACHING (1.1: speed; the targets at 20 ms a call, warm: `git status` on a 2,000-file repository under 3 s, a grep
// over 2,000 small files under 20 s). hello's `watch` says what the engine watches on the holder:
//   * "mount": the WHOLE mount (macOS FSEvents and Windows ReadDirectoryChangesW watch a home recursively at one cost).
//     Everything may then be kept, data across opens too, for `cache.watchedMaxMs` as a backstop, until
//     `mount.invalidate` names it. The helper invalidates the kernel's caches on each `mount.invalidate`.
//   * "subtrees": a Linux holder (inotify: one watch per folder, so never a whole home), watching the subtrees
//     `mount.tree` answered `watched: true` for; the rule below for those, the short lifetimes elsewhere.
//   * "none": no watch could be had; the short lifetimes everywhere.
//   WHAT "mount" PROMISES (condition 23; it lets the helper keep a MISS, which nothing else may, so it must hold
//   exactly). The engine says `watch: "mount"` in hello, or `mount.watching` later, only while ALL of these hold:
//     1. Coverage: it holds on the holder ONE recursive watch over the whole folder the mount shows (its root), armed
//        AND shown listening (the holder's catch-up rule in `tree/watch.ts`: the state noted as it is armed, compared
//        on catch-up looks until the watcher's first event) before the promise is made. Until then: "none".
//     2. What is reported: every name made, removed or renamed under the root (a rename by both its names), every
//        content write, every attribute change (size, mtime, mode, ownership) and every link made or changed, by ANY
//        process on the holder (the person, its own bots, another computer's mount, a sync tool). For each, the engine
//        sends `mount.invalidate` naming the path AND its folder (whose listing and misses changed); for a rename, both
//        names and both folders.
//     3. How fast: a change on the holder reaches the helper as `mount.invalidate` within 2 s (the holder's coalescing,
//        the platform watcher's own latency, the link); until then the helper may answer what it kept. Past that the
//        promise is broken: the engine says `mount.unwatched` `""` instead.
//     4. Loss is never silent: an event the watcher can't name (FSEvents' MustScanSubDirs, UserDropped or
//        KernelDropped; ReadDirectoryChangesW's buffer overflow; more paths in one window than an event carries), the
//        watch failing, the root replaced, the link to the holder lost or the holder restarted: `mount.unwatched` `""`
//        BEFORE the engine answers anything else for that mount; the helper drops everything it kept, and the promise
//        is made again (`mount.watching`) only once a new watch is armed and listening, as in 1.
//     5. The engine's own changes and those it knows of outside this mount (its file tools, another mount) are
//        invalidated as before, whether or not the holder's watch also reports them.
//   A holder that can't watch a whole folder at one cost (Linux, inotify) is never "mount". Until a holder accepts a
//   mount's whole-root watch (the holder refuses whole homes today), the engine says "none".
//   WHAT THE HOLDER NEEDS FOR A MOUNT-SCOPED WATCH (next branch, a speed item): `tree/holder.ts`'s `watch` refuses a
//   whole area (`r.real === r.root`) and `tree/watch.ts` counts each watch against a per-watcher budget. A mount needs
//   (a) a watch request scoped to ONE mount, keyed by its mount id and rooted at exactly the folder the mount shows (the
//   grant's root, never the area above it), allowed when that root is a whole home only on a holder whose watcher costs
//   one recursive stream (FSEvents, ReadDirectoryChangesW); (b) the reporting of 2-4 above rather than the Files panel's
//   coalesced `changed` paths: every kind of change with its folder, both names of a rename, the 2 s bound, and loss
//   (MustScanSubDirs, UserDropped, KernelDropped, an overflow, the root replaced) said as `resync` before anything else;
//   (c) a budget of its own (one per live mount), and the watch ended with the mount; (d) the catch-up rule as it is.
//   Until then `watch` stays "none".
//   A watch that fails or overflows (Windows' buffer, FSEvents' MustScanSubDirs, inotify's queue or watch limit) is
//   `mount.unwatched` for its path (`""`: the whole mount) BEFORE anything else is answered, and what was kept under it is
//   dropped: never stale data served silently. The engine arms a whole-mount watch again with backoff and says so by
//   `mount.watching`.
// The two kinds of place:
//   * A WATCHED subtree (or under "mount", everywhere): one `mount.tree` answered `watched: true` for, because the engine armed a watch over it on the
//     holder. Under it the helper keeps attributes, listings, misses (a name that isn't there) and file data (by `id`,
//     size and mtime) until `mount.invalidate` names them or `mount.unwatched` drops the subtree, and re-checks at most
//     every `MOUNT_CACHE.watchedMaxMs` as a backstop. The engine forwards every change the holder's watch reports.
//   * Anywhere else: attributes and listings for `attrTtlMs`/`entryTtlMs`, misses never (`negativeTtlMs: 0`), file
//     data close-to-open (re-checked at each open by its attributes). One exception, macOS's helper only: a name
//     asked for in a folder whose WHOLE listing (every page) the helper read within `entryTtlMs` and that isn't in
//     it may be answered "not there" from that listing, by the freshness a listing already has; the listing is
//     dropped on every `mount.invalidate` naming the folder or a name in it (and `all`), on `mount.unwatched`, and
//     on any change the mount itself makes in the folder. The kernel is still told nothing is kept
//     (`negativeTtlMs: 0`).
//   What a holder can watch: macOS FSEvents and Windows ReadDirectoryChangesW watch a subtree whole at one cost; Linux
//   inotify needs one watch per folder (`fs.inotify.max_user_watches`: 8,192 on older kernels, about 1% of memory's
//   worth since 5.11) and refuses past it, so a subtree with many folders may be answered `watched: false`. A holder
//   watches at most `WATCH_BUDGET` (64) subtrees for one other computer and `WATCH_TOTAL` (256) in all; never a whole
//   home (the mount's root is never watched: the subtree is the folder the command works in, or below). An overflowed
//   or failed watch is `mount.unwatched`, and the subtree falls back to the short lifetimes.
// A READ RULE THE PERSON ADDS ON THE SERVING COMPUTER changes no file's stamp, so what a helper kept would still be served: the serving
//   engine tells every paired computer that runs the core (`tree.readRules`) and each sends `mount.invalidate {paths: [], all: true}` to
//   every live mount of it (`mount/invalidators.ts`); and kept FILE DATA is good for at most `watchedMaxMs` whatever its stamp, so a
//   notice that never arrives costs at most that long. Every request that does reach the serving computer is judged there as ever, and a
//   reopen reaches it once the helper's attribute lifetime has run out (`attrTtlMs`: 1 s where nothing is watched). What a process already
//   read, or holds a descriptor open on, or has mapped, is not recalled: a rule governs what is read from then on.
// The engine also sends `mount.invalidate` for every path it knows changed outside this mount (its own file tools,
// another mount) and after each of this mount's own changes.
//
// CONCURRENCY (a rule, with a row in the fake holder's tests). Requests are answered CONCURRENTLY, in any order, matched
// by JSON-RPC id: one slow request never holds the others back. The helper may keep up to `MOUNT_INFLIGHT` in flight. Reads may be issued ahead (`MOUNT_READAHEAD` per open file). The engine queues its own work per mount
// and never answers a refusal for its own load (the link's bulk queue is the engine's to wait on, within the deadline).
// `mount.open` brings a file's attributes and its first `MOUNT_OPEN_INLINE` bytes in one round trip; `mount.read` answers
// with the file's attributes; `mount.readdir` with `inlineMax` brings small files' data with their entries (a cold grep
// costs one call per folder); `mount.tree` a subtree's attributes to `depth` in pages of `MOUNT_TREE_MAX` entries.
// Every entry of a bulk answer passes the holder's read judge as a single call would: an entry the fence hides from a
// listing is left out; one it lists but won't let be read comes without `data` (`refused: true`).
//
// A request answered `ETIMEDOUT` or `EIO` may still have been carried out on the holder (a create, a rename, a write):
// the helper never retries a request on its own; a program that retries a create-exclusive then sees `EEXIST`.
//
// WRITES. Every change is judged on the holder per request (fence, peer floor) and passes only under a write grant
// settled before the command (`tree.grant`, lane XC's slice b), which the engine attaches to each holder call.
//   * Linux: a mount lives in the command's own namespace, so the grant is exactly "this command".
//   * macOS: one mount per session at the bot's stable path (`<scratch>/home/<Computer>`), and the caller is told apart
//     by its Seatbelt profile, applied by the kernel before a request reaches NFS: every other caller's profile (other
//     bots, coding sessions, plugins, peers' commands) denies the session's `<scratch>/home/` for reads and writes; the
//     session's own commands may read it; a command's profile denies writes there unless THAT command holds a grant,
//     and then allows them only under F's path beneath the mount (a background command keeps the profile it started
//     with). `mount.writable` is the second lock: open only while a granted command of the session is live; closed, a
//     change is answered `EROFS` (the helper may answer it without asking).
//   * Windows: the helper (the person's account) admits only the LEASES the engine names (`mount.callers`): a pool
//     account's SID together with the logon session of the one command it runs. An opener outside them is refused first,
//     before any lookup or request here; a handle whose lease is dropped is refused at its next request. The volume's
//     descriptor names the leased accounts (read or modify, never WRITE_DAC or WRITE_OWNER) and can't be changed; the
//     point is a junction the helper makes by handle in `<scratch>\home\` with a protected access list of its own.
//
// PATHS. Every path is relative to the mount's root (the other computer's `home/<Computer>/` in the folder tree),
// `/`-separated, without `.`, `..`, empty or NUL parts; `""` is the root. A file's `id` is stable for the file's life on
// its computer (the same file under a new name keeps it), and different for every live file there.
import { z } from "zod";

/** The mount link's version, `major.minor`; a helper and an engine of different majors don't talk. */
export const MOUNT_PROTOCOL = { major: 1, minor: 3 } as const;

/** The deadlines above. */
export const MOUNT_DEADLINE = {
  /** The engine answers every request within this (or answers `ETIMEDOUT`). */
  engineMs: 1500,
  /** A Windows mount (WinFsp) waits longer for the other computer: its hello carries this and the helper waits it plus
   *  500 ms, with WinFsp's own limit on a request set above that; a lost link still fails a request at once. */
  windowsEngineMs: 55_000,
  /** The helper answers the kernel within this (`EIO` when the engine hasn't). */
  helperMs: 2000,
  /** macOS NFS: the mount's `timeo` at least this (60 s per try, the kernel's most), above the Mac's long wait plus 500 ms. */
  nfsTimeoDeciseconds: 600,
  /** A Linux FUSE mount (Form A) waits longer for the other computer: FUSE has no kernel timeout of its own under the
   *  helper's, so a slow link (100 ms to seconds a call) is waited for while the link is up; a lost link fails a request
   *  at once (the link's liveness check). Its hello carries this, and the helper waits it plus 500 ms. The other forms
   *  keep `engineMs` until their kernel's timeouts are set above a long wait. */
  linuxEngineMs: 55_000,
  /** A Mac's NFS mount waits as long, the same way (its hello carries this; the helper waits it plus 500 ms): its
   *  `timeo` is 60 s and its dead timeout 90 s, both above it. */
  macEngineMs: 55_000,
} as const;

/** What may be cached, and for how long. */
export const MOUNT_CACHE = { attrTtlMs: 1000, entryTtlMs: 1000, negativeTtlMs: 0, data: "close-to-open", watchedMaxMs: 300_000 } as const;

/** Requests one helper may keep in flight. */
export const MOUNT_INFLIGHT = 32;
/** How far ahead of the program a helper may read one file. */
export const MOUNT_READAHEAD = 4 * 1024 * 1024;
/** The most bytes `mount.open` brings inline. */
export const MOUNT_OPEN_INLINE = 128 * 1024;
/** The most entries one `mount.tree` page carries. */
export const MOUNT_TREE_MAX = 10_000;
/** The most bytes one file may carry inline in `mount.readdir`, and the most inline bytes one page carries in all (a
 *  page ends early rather than pass it). */
export const MOUNT_READDIR_INLINE_MAX = 64 * 1024;
export const MOUNT_READDIR_INLINE_TOTAL = 4 * 1024 * 1024;

/** The most one read or write carries (a kernel request larger than this is split by the helper). */
export const MOUNT_IO_MAX = 1024 * 1024;
/** The most entries one `mount.readdir` page carries. */
export const MOUNT_READDIR_MAX = 1024;

export const MountErrno = z.enum([
  "ENOENT", "EEXIST", "EACCES", "EPERM", "EROFS", "ENOTDIR", "EISDIR", "ENOTEMPTY", "EINVAL", "EFBIG", "EXDEV",
  "ENOSPC", "EIO", "ETIMEDOUT", "ENOTSUP", "ESTALE", "ENAMETOOLONG", "ELOOP",
  // More requests in flight than the hello's `inflight`: refused at once by the engine (a helper keeps under it).
  "EAGAIN",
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
/** The lease that opened the file a change request is about (Windows: `<account SID>/<logon SID>`, the helper reads it
 *  from the opener's token): the engine judges the change by THAT command's grant, not the narrowest of the bot's
 *  sessions. Optional: a helper that can't tell (or another system's) leaves it out. */
export const MountOpener = z.string().max(256).regex(/^S-1-[0-9]+(?:-[0-9]+)+\/S-1-5-5-[0-9]+-[0-9]+$/);
/** A lease the engine names on Windows: an opener's key, or `<account SID>/*` (every logon of that sandbox account). */
export const MountLease = z.string().max(256).regex(/^S-1-5-21-[0-9]{1,10}-[0-9]{1,10}-[0-9]{1,10}-[0-9]{1,10}\/(?:\*|S-1-5-5-[0-9]+-[0-9]+)$/);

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
      /** What the engine watches on the holder (CACHING above). */
      watch: z.enum(["mount", "subtrees", "none"]),
      deadlineMs: z.number().int().positive(),
      ioMax: z.number().int().positive(),
      cache: z.object({ attrTtlMs: z.number().int().nonnegative(), entryTtlMs: z.number().int().nonnegative(), negativeTtlMs: z.number().int().nonnegative(), watchedMaxMs: z.number().int().nonnegative() }),
      inflight: z.number().int().positive(),
    }),
  },
  /** A subtree's metadata, depth first in name order, links not followed, fenced entries left out; `cookie` when there
   *  are more. `watched`: the engine holds a watch over `path` on the holder (CACHING above). */
  "mount.tree": {
    params: z.object({ path: MountPath, depth: z.number().int().min(1).max(64).optional(), cookie: z.string().max(4096).optional(), limit: z.number().int().min(1).max(MOUNT_TREE_MAX).optional() }),
    result: z.object({ entries: z.array(z.object({ path: MountPath, attr: MountAttr })), cookie: z.string().max(4096).optional(), watched: z.boolean() }),
  },
  /** A file's attributes and its first bytes, one round trip (an open, and most small files whole). */
  "mount.open": {
    params: z.object({ path: MountPath, length: z.number().int().min(0).max(MOUNT_OPEN_INLINE).optional() }),
    result: z.object({ attr: MountAttr, data: z.string().max(Math.ceil(MOUNT_OPEN_INLINE / 3) * 4), eof: z.boolean() }),
  },
  "mount.getattr": { params: z.object({ path: MountPath }), result: z.object({ attr: MountAttr.nullable() }) },
  "mount.readdir": {
    params: z.object({
      path: MountPath, cookie: z.string().max(256).optional(), limit: z.number().int().min(1).max(MOUNT_READDIR_MAX).optional(),
      /** Files up to this size come with their whole data (base64). */
      inlineMax: z.number().int().min(0).max(MOUNT_READDIR_INLINE_MAX).optional(),
    }),
    /** A page of entries (each with its attributes, `readdirplus`); `cookie` when there are more. `data`: a small file's
     *  whole content; `refused`: listed, but not to be read (no data). */
    result: z.object({
      entries: z.array(z.object({ name: z.string().min(1).max(255), attr: MountAttr, data: z.string().optional(), refused: z.literal(true).optional() })),
      cookie: z.string().max(256).optional(),
    }),
  },
  "mount.read": {
    params: z.object({ path: MountPath, offset: z.number().int().nonnegative(), length: z.number().int().min(1).max(MOUNT_IO_MAX) }),
    result: z.object({ data: Data, eof: z.boolean(), attr: MountAttr }),
  },
  /** Writes `data` at `offset` (past the end: the gap reads as zeros); durable on the other computer when answered. */
  "mount.write": {
    params: z.object({ path: MountPath, offset: z.number().int().nonnegative(), data: Data, as: MountOpener.optional() }),
    result: z.object({ attr: MountAttr }),
  },
  /** A new empty file; `exclusive`: `EEXIST` when the name is taken (O_EXCL), else an existing file is opened as is. */
  "mount.create": {
    params: z.object({ path: MountPath, exclusive: z.boolean(), executable: z.boolean().optional(), as: MountOpener.optional() }),
    result: z.object({ attr: MountAttr }),
  },
  "mount.mkdir": { params: z.object({ path: MountPath, as: MountOpener.optional() }), result: z.object({ attr: MountAttr }) },
  "mount.unlink": { params: z.object({ path: MountPath, as: MountOpener.optional() }), result: Ok },
  "mount.rmdir": { params: z.object({ path: MountPath, as: MountOpener.optional() }), result: Ok },
  /** POSIX rename: replaces an existing `to` of the same kind (a folder only when empty); `noReplace`: `EEXIST` instead. */
  "mount.rename": { params: z.object({ from: MountPath, to: MountPath, noReplace: z.boolean().optional(), as: MountOpener.optional() }), result: Ok },
  /** Size (truncate or extend with zeros), times, and the executable bit (the only mode the tree keeps). */
  "mount.setattr": {
    params: z.object({ path: MountPath, size: z.number().int().nonnegative().optional(), mtimeMs: z.number().nonnegative().optional(), atimeMs: z.number().nonnegative().optional(), executable: z.boolean().optional(), as: MountOpener.optional() }),
    result: z.object({ attr: MountAttr }),
  },
  "mount.symlink": { params: z.object({ path: MountPath, target: z.string().min(1).max(4096), as: MountOpener.optional() }), result: z.object({ attr: MountAttr }) },
  "mount.readlink": { params: z.object({ path: MountPath }), result: z.object({ target: z.string().max(4096) }) },
  /** macOS waits for a full sync of the existing file on its holder, under the write grant. */
  "mount.fsync": { params: z.object({ path: MountPath }), result: Ok },
  /** 1.3, LINUX ONLY (Form A): the launcher's word that the mount is made, sent once, after the hello and before it
   *  execs bubblewrap, right after its OWN read of `/proc/self/mountinfo` shows exactly the mount point with type
   *  `fuse.host-mount` and source `host-mount:<mountId>`. The engine can't read the mount back itself (it lives in the
   *  command's private namespace, and the launcher isn't dumpable), so a command's mount is live on this request, its
   *  three fields matching what the engine asked for, within the start deadline; otherwise the bot gets the plain line.
   *  It is the helper's word, over the link only this launcher holds: a false one could mislead only its own command.
   *  macOS needs none (the engine reads the mount back with `statfs`: `f_fstypename` `nfs`, `f_mntfromname`
   *  `localhost:/<the one-time export path>`, which carries the mount id); Windows' form is lane FS's WinFsp slice. */
  "mount.mounted": {
    params: z.union([
      z.object({ mountPoint: z.string().min(1).max(4096), fstype: z.literal("fuse.host-mount"), source: z.string().regex(/^host-mount:[A-Za-z0-9_-]{8,64}$/) }),
      // Windows: the WinFsp volume the helper's junction at the point leads to.
      z.object({ mountPoint: z.string().min(1).max(4096), fstype: z.literal("winfsp"), source: z.string().regex(/^\\Device\\Volume\{[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\}\\$/) }),
    ]),
    result: Ok,
  },
  /** Windows: the leases of `mount.callers` `generation` (and the volume's descriptor for them) are in force. */
  "mount.callersApplied": { params: z.object({ generation: z.number().int().nonnegative() }), result: Ok },
} as const;
export type MountMethod = keyof typeof MOUNT_METHODS;

/** Engine → helper notifications. */
export const MOUNT_NOTIFICATIONS = {
  /** Drop the cached attributes and entries of these paths (and, with `all`, of everything). */
  "mount.invalidate": z.object({ paths: z.array(MountPath).max(10_000), all: z.boolean().optional() }),
  /** The watch over a subtree ended or overflowed: drop everything kept under it; it has the short lifetimes now. */
  "mount.unwatched": z.object({ path: MountPath }),
  /** A whole-mount watch is armed again after `mount.unwatched {path: ""}`: the long lifetimes apply from now. */
  "mount.watching": z.object({}),
  /** The write window opened or closed (WRITES above). */
  "mount.writable": z.object({ writable: z.boolean() }),
  /** The mount ends (the command or session ended, the computer was unpaired, main moved): unmount and exit. */
  "mount.end": z.object({ reason: z.string().max(500) }),
  /** Windows: the leases that may open from now on, whole (`generation` grows with each set). */
  "mount.callers": z.object({ generation: z.number().int().nonnegative(), callers: z.array(z.object({ sid: MountLease, access: z.enum(["r", "rw"]) })).max(256) }),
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
