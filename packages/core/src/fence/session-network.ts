// Linux: ONE private network namespace per SESSION (a bot's conversation and side threads, a coding session), for its shell commands' loopback
// (the owner's decision of 2 December 2026: a bot's or coding session's commands may use localhost ports, no card, no setting). The runtime makes
// a network namespace for each command, so a server one command started could not be reached by the next. This holds one for the session instead:
//   * a holder: one bubblewrap with its own user and network namespaces (`--unshare-user --unshare-net`: bubblewrap brings `lo` up in it, and
//     there is no other interface), running a shell that prints its own pid and waits. The holder is the engine's own child (`--die-with-parent`
//     ends it with the engine);
//   * THE ENGINE TRUSTS NOTHING A COMMAND CAN WRITE. No file, no folder: the pid is the first line of the holder's stdout pipe, and it is
//     only taken after the engine has checked that it is the holder's own descendant (`/proc/<pid>/stat`: its parent chain ends at the child
//     the engine started, whose own parent is the engine), before its namespaces are opened and again after. A command that wrote to that pipe
//     (a same-user process can open `/proc/<pid>/fd/1`) names a pid that is not the holder's descendant, and is refused. A namespace whose
//     inode another live session holds, or the engine's own, is refused too: no two sessions ever share one;
//   * descriptors of the holder's network namespace and of the user namespace that OWNS it (the kernel's NS_GET_USERNS: bubblewrap's shell is
//     one user namespace below the owner, and joining a network namespace needs rights in its owner), kept open for as long as any HOLD on
//     the session's namespace stands: closed when the last hold is given back, never before, since the launcher carries their raw numbers
//     and a number closed and reused would join a command to another session's namespace. THE INVARIANT: no descriptor of a session's
//     namespace closes while any runtime that received its number can still spawn. A hold is taken when the namespace is opened (the
//     numbers go into options at that moment) and has exactly two ways back, decided by whoever opened it: the runtime it was made for
//     ended (its process `exited`, the embedded Worker's close: `runtime/src/embedded-host.ts` 190-208), or the open settled without any
//     runtime process ever being created. Nothing else (a stop, an end, an eviction, a reopen, a release) gives one back;
//   * the settings the session's runtime gets: an OUTER launcher stage and `launcher.networkNamespace: "joined"`, which makes the runtime
//     leave out its own `--unshare-net` and refuse any command whose shell is not in a namespace other than the engine's with `lo` alone
//     (agent runtime, `joinedNetworkCheck`). The stage is `/bin/sh -c '<check>; exec nsenter …'` (`networkStageArgv`): it reads, through
//     the very descriptors it inherited, what they are (`readlink /proc/self/fd/N`) and refuses (exit 125) unless they are the user and
//     network namespaces whose inodes the engine recorded when it opened them, then joins through those SAME descriptors in the same
//     process (`exec`), so there is no gap between the check and the join. WHAT THE CHECK CAN AND CANNOT DO: it refuses a closed number, a file
//     that is not a namespace, and ANOTHER LIVE namespace under the session's number. It cannot tell a namespace whose inode number was REUSED: the
//     kernel hands out the lowest free number, so a destroyed namespace's number is very likely given to the next one made, and a stale stage that
//     names it passes. The invariant rests on the holds above, not on this check; and a stopped namespace's two descriptor NUMBERS are never closed
//     (`#park`): `/dev/null` is put on both in place (`dup2`) and the numbers stay reserved (the last `QUARANTINE_PAIRS`, then the oldest really
//     closes), so no other namespace can ever be given a number a stale runtime may still name, and a stale stage reads `/dev/null`, fails the
//     check and exits 125.
// Nothing of the person's is in that namespace: it has loopback and nothing else, so a command reaches the servers of its own session and none
// of the computer's, and nothing leaves the machine from it (abstract Unix sockets belong to the network namespace, so a session's commands
// share those as they share loopback). A system without bubblewrap, `nsenter` or user namespaces gets nothing here (`undefined`), and its
// commands keep a namespace each, as before.
import { dlopen, FFIType } from "bun:ffi";
import { spawn } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readlinkSync } from "node:fs";
import { localPortsGate } from "../runtime-sdk/versions";

/** A hold on a session's namespace, taken at the open and given back by whoever claimed it: `claimed` says a runtime process now owns it. */
export interface NetworkLease { claimed: boolean }

/** What a per-command answer needs to know about the session's network stage besides the launcher (kept out of it: the runtime is not told). */
export interface SessionNetworkFacts {
  /** The identities of the stage's descriptors, in their order (`SessionNetwork.identities`). */
  readonly identities: readonly { readonly dev: number; readonly ino: number }[];
}

/** What a session's runtime is given: its `sandbox.launcher`. */
export interface SessionLauncher {
  readonly outer: readonly [{ readonly argv: readonly string[]; readonly fds: readonly number[] }];
  readonly bwrap: string;
  readonly networkNamespace: "joined";
}

/** One live holder: the launcher, and what ends it. */
export interface SessionNetwork {
  readonly launcher: SessionLauncher;
  /** The namespace's name, `net:[…]`, for logs and tests. */
  readonly namespace: string;
  /** What the launcher's two descriptors are, as the engine fstat'ed them when it opened them (`[user namespace, network namespace]`, the
   *  order of the stage's `fds`). Kept BESIDE the launcher, never in it (the runtime is not told of it): a copy made later from the
   *  launcher's numbers is checked against this, so a number closed and reused by something else is never copied. */
  readonly identities: readonly { readonly dev: number; readonly ino: number }[];
  stop(): void;
}

/** A holder's process, as the pieces below need it (a test passes its own). */
export interface HolderProcess {
  /** The engine's own child (bubblewrap's outer process); the holder's shell is its descendant. */
  readonly pid: number | undefined;
  /** Resolves with the pid the holder's shell printed on its stdout pipe, or rejects with why it could not start. */
  ready(): Promise<number>;
  kill(): void;
}

export interface SessionNetworksOptions {
  /** bubblewrap's path, as the runtime finds it (`launcherBwrapPath()`), or undefined when there is none. */
  bwrap: string | undefined;
  /** `nsenter`'s path, or undefined; the default looks in the system's folders. */
  nsenter?: string | undefined;
  /** `readlink`'s and the shell's paths (absolute; the default looks in the system's folders): the stage uses no PATH. */
  readlink?: string | undefined;
  sh?: string | undefined;
  log?: (line: string) => void;
  /** Tests: start the holder. */
  startHolder?: (bwrap: string) => HolderProcess;
  /** Tests: the namespaces of a pid, as descriptors (`net` is a descriptor of the network namespace, `ino` its inode). */
  openNamespaces?: (pid: number) => { user: number; net: number; name: string; ino: number; userIdentity?: { dev: number; ino: number }; netIdentity?: { dev: number; ino: number } };
  /** Tests: whose child a pid is (its parent's pid), or undefined when there is no such process. */
  parentOf?: (pid: number) => number | undefined;
  /** Tests: the engine's own pid and network namespace inode. */
  self?: { pid: number; netIno: number };
  /** Tests: run the session's own stage once over the two descriptors and say what is wrong, or undefined when it joined and saw loopback alone. */
  probe?: (stage: string[], ns: { user: number; net: number }) => Promise<string | undefined>;
  /** Tests: put `/dev/null` over a stopped namespace's descriptors (default: `dup2`); false when it could not. */
  quarantine?: (fds: readonly number[]) => boolean;
  /** Tests: how many stopped namespaces' descriptor pairs stay reserved (default `QUARANTINE_PAIRS`). */
  quarantinePairs?: number;
  /** Told ONCE PER ENGINE RUN per distinct reason (not per session: on a computer that can never make the holder every new conversation would re-raise it), in one plain sentence,
   *  when this computer can't give a session a shared namespace (the daemon puts it among the person's notices). `session` is the first one that met the reason. Not told where the
   *  feature is simply off (another system, an older runtime): that is no failure of this computer. */
  tell?: (session: string, sentence: string) => void;
  readyTimeoutMs?: number;
}

const NSENTER_PLACES = ["/usr/bin/nsenter", "/bin/nsenter"] as const;
const READLINK_PLACES = ["/usr/bin/readlink", "/bin/readlink"] as const;

/** The outer stage's argv for a session's namespaces (descriptors `{fd:0}` = the user namespace, `{fd:1}` = the network namespace): `/bin/sh` checks,
 *  by absolute paths only (no PATH is read) and with nothing of any command's text in the script, that the two descriptors it inherited ARE
 *  the namespaces the engine recorded (inode numbers, from `fstat` at the open), then `exec`s `nsenter` through those same descriptors. The runtime
 *  appends `--` and the next stage after this argv, so the script's `"$@"` starts with `--`. */
export function networkStageArgv(o: { sh: string; readlink: string; nsenter: string; userIno: number; netIno: number }): string[] {
  if (!Number.isSafeInteger(o.userIno) || !Number.isSafeInteger(o.netIno) || o.userIno <= 0 || o.netIno <= 0) throw new Error("a namespace's inode is not a number");
  const q = (t: string): string => `'${t.replace(/'/g, "'\\''")}'`;
  const script = [
    `[ "$1" = -- ] || exit 125`,
    `[ "$(${q(o.readlink)} /proc/self/fd/{fd:0})" = 'user:[${o.userIno}]' ] || exit 125`,
    `[ "$(${q(o.readlink)} /proc/self/fd/{fd:1})" = 'net:[${o.netIno}]' ] || exit 125`,
    `exec ${q(o.nsenter)} --user=/proc/self/fd/{fd:0} --net=/proc/self/fd/{fd:1} --preserve-credentials "$@"`,
  ].join("; ");
  return [o.sh, "-c", script, "sh"];
}

/** The holder: the shell prints its own pid as the first line of its stdout and waits. Nothing is written to any folder, and nothing is
 *  read from one: the engine reads the pid from a pipe it owns, and still checks it is the holder's own (`descendantOf`). */
function realHolder(bwrap: string, timeoutMs: number): HolderProcess {
  const child = spawn(bwrap, ["--die-with-parent", "--unshare-user", "--unshare-net", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--", "/bin/sh", "-c", "echo $$; exec /bin/sleep 2147483647"], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "", stderr = "";
  child.stderr?.on("data", (d: Buffer) => { if (stderr.length < 4096) stderr += d.toString("utf8"); });
  const line = new Promise<number>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("the holder was not ready in time")), timeoutMs);
    child.stdout?.on("data", (d: Buffer) => {
      if (out.length > 64) return;
      out += d.toString("utf8");
      const nl = out.indexOf("\n");
      if (nl < 0) return;
      const pid = Number(out.slice(0, nl).trim());
      clearTimeout(t);
      if (Number.isInteger(pid) && pid > 1) resolve(pid); else reject(new Error("the holder printed no pid"));
    });
    const ended = (): void => { clearTimeout(t); reject(new Error(`the holder ended before it was ready${stderr.trim() === "" ? "" : `: ${stderr.trim().split("\n")[0]}`}`)); };
    child.on("exit", ended);
    child.on("error", (e) => { clearTimeout(t); reject(e); });
  });
  line.catch(() => undefined);
  // The shell's own pid (its `sleep`): bubblewrap's --die-with-parent doesn't take it down when bubblewrap itself is killed, so it is
  // killed first, while bubblewrap still runs (its child, not yet reaped: the number is still that process's).
  let commandPid: number | undefined;
  line.then((pid) => { commandPid = pid; }, () => undefined);
  return {
    pid: child.pid, ready: () => line,
    kill() {
      if (commandPid !== undefined && child.exitCode === null && child.signalCode === null) { try { process.kill(commandPid, "SIGKILL"); } catch { /* it ended */ } }
      try { child.kill("SIGKILL"); } catch { /* it ended */ }
    },
  };
}

/** A process's parent, from `/proc/<pid>/stat` (the command's name may hold spaces and parentheses: the fields start after the LAST `)`). */
function procParent(pid: number): number | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const ppid = Number(rest[1]);
    return Number.isInteger(ppid) ? ppid : undefined;
  } catch { return undefined; }
}

/** Whether `pid` is a descendant of `ancestor`: its parent chain reaches it within a few steps (the holder's shell is two below bubblewrap's
 *  outer process at most). A pid anyone else's process holds, or one that is gone, is not. */
export function descendantOf(pid: number, ancestor: number, parentOf: (pid: number) => number | undefined): boolean {
  let at = pid;
  for (let i = 0; i < 4; i++) {
    const parent = parentOf(at);
    if (parent === undefined || parent <= 1) return false;
    if (parent === ancestor) return true;
    at = parent;
  }
  return false;
}

/** The user namespace that OWNS a network namespace, as a new descriptor (`ioctl(fd, NS_GET_USERNS)`): joining a network namespace needs
 *  CAP_SYS_ADMIN in its owner, and bubblewrap's shell runs one nested user namespace below the owner, so the shell's own is no use. */
export function ownerUserNamespace(netFd: number): number {
  let lib: { symbols: { ioctl(fd: number, request: bigint, arg: number): number } } | undefined;
  for (const name of ["libc.so.6", "libc.musl-x86_64.so.1", "libc.musl-aarch64.so.1"]) {
    try { lib = dlopen(name, { ioctl: { args: [FFIType.i32, FFIType.u64, FFIType.i32], returns: FFIType.i32 } }); break; } catch { /* the next name */ }
  }
  if (lib === undefined) throw new Error("no libc to ask the kernel for a namespace's owner");
  const fd = lib.symbols.ioctl(netFd, 0xb701n, 0);
  if (fd < 0) throw new Error("the kernel gave no owner for the holder's network namespace");
  return fd;
}

function realNamespaces(pid: number): { user: number; net: number; name: string; ino: number } {
  const net = openSync(`/proc/${pid}/ns/net`, "r");
  try {
    return { user: ownerUserNamespace(net), net, name: readlinkSync(`/proc/${pid}/ns/net`), ino: fstatSync(net).ino };
  } catch (e) { closeSync(net); throw e; }
}

/** Runs the session's own stage (`networkStageArgv`) once, the way the runtime will, over the two descriptors, and asks what the command sees: `lo` alone, or the
 *  problem. A computer where the stage refuses or the join is refused (a kernel or a security module that stops it, a shell that can't run the check) gets
 *  no namespace, instead of a shell whose every command fails. */
async function realProbe(stage: string[], ns: { user: number; net: number }): Promise<string | undefined> {
  // `Bun.spawn`, never `node:child_process`, for a child with a descriptor past 2 (test/platform/child-process-stdio.test.ts). The runtime gives a stage
  // its descriptors after its own; here they are 3 and 4.
  const args = stage.map((a) => a.replace(/\{fd:0\}/g, "3").replace(/\{fd:1\}/g, "4"));
  const probe = [...args, "--", "/bin/sh", "-c", "tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d ' '"];
  let child: ReturnType<typeof Bun.spawn>;
  // An explicit minimal environment (no `BASH_ENV`, `ENV`, `LD_*` or anything else of the engine's): where `/bin/sh` is bash it is not in POSIX mode here and
  // would read `BASH_ENV`. This covers THIS spawn, the engine's own probe. For a command's run the runtime (0.0.104) already holds every startup variable
  // back from each stage of a joined run (`holdStartupEnv`), so the stage never sees them there. The probe needs `PATH` only for its own `tail`, `cut`, `tr`.
  try { child = Bun.spawn(probe, { env: { PATH: "/usr/bin:/bin" }, stdio: ["ignore", "pipe", "pipe", ns.user, ns.net] }); } catch (e) { return `the stage could not start: ${e instanceof Error ? e.message : String(e)}`; }
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; try { child.kill(9); } catch { /* ended */ } }, 10_000);
  try {
    const [out, err, code] = await Promise.all([new Response(child.stdout as ReadableStream).text(), new Response(child.stderr as ReadableStream).text(), child.exited]);
    if (timedOut) return "joining it took too long";
    return code === 0 && out.trim() === "lo" ? undefined : `joining it failed (exit ${String(code)}, interfaces "${out.trim().slice(0, 200)}"${err.trim() === "" ? "" : `, ${err.trim().split("\n")[0]!.slice(0, 300)}`})`;
  } finally { clearTimeout(timer); }
}

/** How many pairs of stopped namespaces' descriptor numbers are kept reserved (see `SessionNetworks`'s quarantine): 256 pairs, 512 descriptors. Enough that a
 *  stale runtime that names a number from long ago is still looking at `/dev/null`, few enough not to eat the engine's descriptor limit (a typical soft
 *  limit is 1024 or more); the oldest pair beyond it is really closed. An engine that ends frees them all. */
export const QUARANTINE_PAIRS = 256;

/** How many distinct reasons the person is told per engine run (a bound, so what is remembered never grows with sessions). */
const MAX_TOLD = 16;

/** The calls that take a number over, loaded ONCE and kept (the library handle is never closed: it is a handful of functions for the engine's life). Linux:
 *  `dup3(nul, fd, O_CLOEXEC)` (one call: the new descriptor is close-on-exec from the first instant). macOS has no `dup3`: `dup2`, then `fcntl(fd, F_SETFD,
 *  FD_CLOEXEC)`. A plain `dup2` would clear close-on-exec, and every child the engine starts (plugin hosts, MCP servers, holders, the runtime's commands) would
 *  inherit up to 512 `/dev/null` descriptors. */
type TakeOver = (nul: number, fd: number) => boolean;
let takeOver: TakeOver | null | undefined;
function takeOverCall(): TakeOver | null {
  if (takeOver !== undefined) return takeOver;
  takeOver = null;
  const names = process.platform === "darwin" ? ["/usr/lib/libSystem.B.dylib"] : ["libc.so.6", "libc.musl-x86_64.so.1", "libc.musl-aarch64.so.1"];
  for (const name of names) {
    try {
      if (process.platform === "darwin") {
        const lib = dlopen(name, { dup2: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 }, fcntl: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 } });
        // F_SETFD = 2, FD_CLOEXEC = 1. The window between the two calls: a child the engine spawns on another thread in between inherits one `/dev/null`: harmless.
        takeOver = (nul, fd) => lib.symbols.dup2(nul, fd) >= 0 && lib.symbols.fcntl(fd, 2, 1) >= 0;
      } else {
        const lib = dlopen(name, { dup3: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 } });
        takeOver = (nul, fd) => lib.symbols.dup3(nul, fd, 0o2000000) >= 0;   // O_CLOEXEC
      }
      return takeOver;
    } catch { /* the next name */ }
  }
  return takeOver;
}

/** Puts `/dev/null` on each number IN PLACE (the number stays taken, atomically, and what it named is released, so the namespace dies with its holder), close-on-exec.
 *  False when it can't. A failure on the SECOND number leaves the pair half `/dev/null`, half still the namespace: still safe, because both numbers stay taken (a
 *  stale stage reads one or the other, and a namespace left open is this session's own, never another's); the numbers are never closed here. */
export function nullOver(fds: readonly number[]): boolean {
  const take = takeOverCall();
  if (take === null) return false;
  let nul: number | undefined;
  try {
    nul = openSync("/dev/null", "r");
    for (const fd of fds) if (!take(nul, fd)) return false;
    return true;
  } catch { return false; } finally { if (nul !== undefined) { try { closeSync(nul); } catch { /* closed */ } } }
}

interface Held {
  readonly made: Promise<SessionNetwork | undefined>;
  /** Who still holds the session's namespace (a driver each): it ends when the last lets go. */
  readonly owners: Set<unknown>;
}

/** The sessions' namespaces, one each, made at the session's first open and ended when its last owner lets go. */
export class SessionNetworks {
  readonly #o: SessionNetworksOptions;
  readonly #held = new Map<string, Held>();
  /** The network namespace inodes live sessions hold: a second session is never given one of them. */
  readonly #inodes = new Map<number, string>();
  #said = false;
  /** The reasons the person was already told this engine run (normalized, at most `MAX_TOLD`): one notice per reason per run, never one per session. */
  readonly #told = new Set<string>();
  /** Descriptor numbers of namespaces that are gone, reserved (`/dev/null` on them) so nothing else is ever given a number a stale runtime may still name. */
  readonly #parked: (readonly number[])[] = [];

  constructor(o: SessionNetworksOptions) { this.#o = o; }

  /** Whether this computer can hold one (Linux, with bubblewrap and `nsenter`). */
  get available(): boolean {
    return this.#o.bwrap !== undefined && this.#nsenter() !== undefined && this.#readlink() !== undefined && this.#sh() !== undefined && (this.#o.startHolder !== undefined || process.platform === "linux");
  }

  #nsenter(): string | undefined {
    if ("nsenter" in this.#o) return this.#o.nsenter;
    return NSENTER_PLACES.find((p) => existsSync(p));
  }

  #readlink(): string | undefined {
    if ("readlink" in this.#o) return this.#o.readlink;
    return READLINK_PLACES.find((p) => existsSync(p));
  }

  #sh(): string | undefined {
    if ("sh" in this.#o) return this.#o.sh;
    return existsSync("/bin/sh") ? "/bin/sh" : undefined;
  }

  /** The session's namespace, made now if it has none, held for `owner` (a driver; the session's id when none is given) until `close(session,
   *  owner)`; undefined (said once) when this computer can't. A failure is not kept: the next open tries again. */
  open(session: string, owner: unknown = session): Promise<SessionNetwork | undefined> {
    let held = this.#held.get(session);
    if (held === undefined) {
      const fresh: Held = { made: this.#make(session), owners: new Set() };
      held = fresh;
      this.#held.set(session, fresh);
      // Only a failure of THIS attempt takes this entry out: a newer attempt (the entry was closed and opened again) is another entry.
      const forget = (): void => { if (this.#held.get(session) === fresh) this.#held.delete(session); };
      fresh.made.then((net) => { if (net === undefined) forget(); }, forget);
    }
    held.owners.add(owner);
    const entry = held;
    // Handed back only while `owner` STILL holds it when the namespace is ready: one let go meanwhile (its `close` ran, and the namespace is stopped
    // as soon as it exists, its descriptors closed) gets nothing, so no caller, present or future, is given the numbers of a closed namespace.
    return entry.made.then((net) => (net !== undefined && entry.owners.has(owner) ? net : undefined));
  }

  /** `owner` lets go of the session's namespace; the last one to do so ends it (its descriptors close, its holder is killed). A command still
   *  running in it keeps the namespace itself until it ends. */
  close(session: string, owner: unknown = session): void {
    const held = this.#held.get(session);
    if (held === undefined || !held.owners.delete(owner) || held.owners.size > 0) return;
    this.#held.delete(session);
    void held.made.then((n) => n?.stop(), () => undefined);
  }

  /** A stopped namespace's two numbers are NOT closed: `/dev/null` goes on both (the namespace dies with its holder), and the numbers stay taken, so a
   *  stale runtime's stage (which can never get one back in a state to join anything) reads `/dev/null`, fails its check and exits 125. The oldest pair beyond
   *  the cap is really closed. If `/dev/null` can't be put on them they stay as they were (open, never closed), and count toward the cap the same. */
  #park(fds: readonly number[]): void {
    (this.#o.quarantine ?? nullOver)(fds);
    this.#parked.push(fds);
    while (this.#parked.length > (this.#o.quarantinePairs ?? QUARANTINE_PAIRS)) {
      for (const fd of this.#parked.shift()!) { try { closeSync(fd); } catch { /* closed */ } }
    }
  }

  /** Every session's, at the engine's end: each namespace is stopped, then every reserved number is really closed (the engine's end frees them all). */
  closeAll(): Promise<void> {
    const stops: Promise<unknown>[] = [];
    for (const [session, held] of [...this.#held]) {
      this.#held.delete(session);
      held.owners.clear();
      stops.push(held.made.then((n) => n?.stop(), () => undefined));
    }
    return Promise.allSettled(stops).then(() => { for (const pair of this.#parked.splice(0)) for (const fd of pair) { try { closeSync(fd); } catch { /* closed */ } } });
  }

  async #make(session: string): Promise<SessionNetwork | undefined> {
    const bwrap = this.#o.bwrap, nsenter = this.#nsenter();
    const say = (line: string): void => { if (!this.#said) { this.#said = true; this.#o.log?.(`[local-ports] ${line}`); } };
    /** Local ports are unavailable for this session: said once in the log (`say`) and once to the person, with the reason in plain words. */
    const fail = (why: string, line: string): undefined => {
      say(line);
      // One notice per reason per run: the key is the reason with its numbers (pids, inodes) taken out, so the same refusal is the same reason; the set is bounded.
      const key = why.replace(/\d+/g, "#").slice(0, 160);
      if (!this.#told.has(key) && this.#told.size < MAX_TOLD) {
        this.#told.add(key);
        try { this.#o.tell?.(session, `Local ports are unavailable on this environment: a server or helper that a bot or a coding session starts in one command can't be reached by its next command here (${why}). Every command still runs, in its own isolated network, as before.`); } catch { /* telling never fails the open */ }
      }
      return undefined;
    };
    if (bwrap === undefined) return fail("bubblewrap isn't installed", "no bubblewrap here: each command keeps a network namespace of its own");
    if (nsenter === undefined) return fail("the tool `nsenter` isn't installed", "no nsenter here: each command keeps a network namespace of its own");
    const readlink = this.#readlink(), sh = this.#sh();
    if (readlink === undefined || sh === undefined) return fail("a basic system tool (`readlink` or `/bin/sh`) is missing", "no readlink or /bin/sh here to check a namespace with: each command keeps a network namespace of its own");
    const holder = (this.#o.startHolder ?? ((b) => realHolder(b, this.#o.readyTimeoutMs ?? 15_000)))(bwrap);
    const parentOf = this.#o.parentOf ?? procParent;
    const self = this.#o.self ?? { pid: process.pid, netIno: Number(/\[(\d+)\]/.exec(readlinkSync("/proc/self/ns/net"))?.[1]) };
    // The engine's own namespace must be known to be told from the holder's: a name that does not parse fails closed (a NaN would match nothing).
    if (!Number.isInteger(self.netIno)) { holder.kill(); return fail("this environment's network namespace could not be read", "this process's own network namespace could not be read: each command keeps a network namespace of its own"); }
    let ns: { user: number; net: number; name: string; ino: number; userIdentity?: { dev: number; ino: number }; netIdentity?: { dev: number; ino: number } } | undefined;
    let claimed: number | undefined;
    try {
      const pid = await holder.ready();
      // The pid is the holder's own, or nothing is opened: the holder is this engine's child, and the shell is below it.
      const ours = (): boolean => holder.pid !== undefined && parentOf(holder.pid) === self.pid && descendantOf(pid, holder.pid, parentOf);
      if (!ours()) throw new Error("the pid the holder printed is not its own descendant");
      ns = (this.#o.openNamespaces ?? realNamespaces)(pid);
      if (!ours()) throw new Error("the holder's shell is gone or is not the holder's own after its namespaces were opened");
      if (ns.ino === self.netIno) throw new Error("the holder's network namespace is the engine's own");
      const heldBy = this.#inodes.get(ns.ino);
      if (heldBy !== undefined) throw new Error(`the holder's network namespace is already held by another session`);
      this.#inodes.set(ns.ino, session);
      claimed = ns.ino;
      const joined = ns, inode = ns.ino;
      const identityOf = (fd: number, given: { dev: number; ino: number } | undefined): { dev: number; ino: number } => { if (given !== undefined) return given; const st = fstatSync(fd); return { dev: st.dev, ino: st.ino }; };
      const identities = [identityOf(joined.user, joined.userIdentity), identityOf(joined.net, joined.netIdentity)] as const;
      const argv = networkStageArgv({ sh, readlink, nsenter, userIno: identities[0].ino, netIno: identities[1].ino });
      const problem = await (this.#o.probe ?? realProbe)(argv, ns);
      if (problem !== undefined) throw new Error(problem);
      let stopped = false;
      return {
        namespace: joined.name,
        identities,
        launcher: { outer: [{ argv, fds: [joined.user, joined.net] }], bwrap, networkNamespace: "joined" },
        stop: () => {
          if (stopped) return;
          stopped = true;
          holder.kill();
          this.#park([joined.user, joined.net]);
          if (this.#inodes.get(inode) === session) this.#inodes.delete(inode);
        },
      };
    } catch (e) {
      if (ns !== undefined) for (const fd of [ns.user, ns.net]) { try { closeSync(fd); } catch { /* closed */ } }
      holder.kill();
      if (claimed !== undefined && this.#inodes.get(claimed) === session) this.#inodes.delete(claimed);
      const reason = e instanceof Error ? e.message : String(e);
      return fail(`this environment would not let MOSS make a private network space for it: ${reason.split("\n")[0]!.slice(0, 200)}`, `a private network namespace could not be made (${reason}): each command keeps a network namespace of its own`);
    }
  }
}

/** What the daemon builds at its start: the sessions' namespaces where local ports are ON (Linux, agent runtime at or above `LOCAL_PORTS_RUNTIME_MIN`), else none (each command keeps a
 *  namespace of its own). The daemon calls exactly this, so a test that calls it drives the production decision. */
export function sessionNetworksFor(o: { os: string; runtimeVersion: string; bwrap: string | undefined; log: (line: string) => void; tell: NonNullable<SessionNetworksOptions["tell"]> }): SessionNetworks | undefined {
  return localPortsGate(o.os, o.runtimeVersion) ? new SessionNetworks({ bwrap: o.bwrap, log: o.log, tell: o.tell }) : undefined;
}
