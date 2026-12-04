// FORM A, THE HANDED-DOWN LINK (Linux; protocol `mount.ts`, WHO MAY CONNECT; lane XC's engine slice 2): a local bot's
// Bash runs under the agent runtime's bubblewrap, and the mount launcher is the runtime's one OUTER launcher stage for
// that command (the per-command `sandboxFor` callback, `command-sandbox.ts`). Per command and per live point:
//   * a socketpair, both ends close-on-exec: the engine keeps one and talks the link on it; the other is the stage's
//     `{fd:0}` (the runtime dups it into the launcher and owns and closes the original once the child has it);
//   * a pipe holding the token (64 hex characters and a newline, then the write end closed): its read end is `{fd:1}`;
//   * the stage `[moss-mount, --link-fd, {fd:0}, --token-fd, {fd:1}, --ready-fd, {ready}, --mount, <point>, --expect,
//     <the three folders' dev:ino>]`, `ready`.
// There is no listening socket and no pid check: holding the descriptor is the proof. Nothing grant-related goes to
// the helper (the engine attaches a grant to each holder call itself).
// The mount counts as live for the command on the launcher's `mount.mounted` (1.3): hello accepted, then that request
// naming exactly this point, `fuse.host-mount` and `host-mount:<mountId>`, within `startMs`. A link that closes
// without it (the launcher exited 125 before its ready byte, or never mounted) is `failed` with a plain reason, which
// the manager turns into the once-told line.
// WRITES TO THE HELPER: an answer is written whole and in order, however large (a 1 MiB read is about 1.4 MB of base64,
// more than a socketpair's buffer holds). What the socket doesn't take at once waits in `out`, in order, and goes when
// the socket says it has room again (`drain`); nothing is dropped or reordered. The helper keeps at most
// `MOUNT_INFLIGHT` requests in flight, so `out` stays small; a helper that stops reading while more than `OUT_MAX`
// bytes wait has its link ended (the command fails plainly) rather than the engine holding more for ever.
import { randomBytes } from "node:crypto";
import { MOUNT_DEADLINE } from "@waifucave/moss-protocol";
import { ffiLib, ffiPtr } from "../platform/ffi";
import { MountError, MountLink, type MountLinkOptions, type MountRequests } from "./link";
import { mountTrace, mountTraceOn } from "./trace";

/** The most bytes that may wait for the helper's socket before the link is ended. */
export const OUT_MAX = 128 * 1024 * 1024;

/** Why a link closed when the launcher's end simply closed: a command's normal end, or a launcher that died. */
export const LAUNCHER_LINK_CLOSED = "the launcher's link closed";

/** One launcher stage, as the runtime's `SandboxLauncherStage` (clover-sdk PR 107). */
export interface LauncherStage {
  argv: string[];
  fds?: number[];
  ready?: boolean;
}

/** The descriptor calls (tests and other OSes fake them). */
export interface FdOps {
  /** Two connected stream sockets, both close-on-exec. */
  socketpair(): [number, number];
  /** A pipe's read end, close-on-exec, already holding `bytes` (its write end closed). */
  pipeHolding(bytes: Uint8Array): number;
  close(fd: number): void;
}

function libc() {
  const path = process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6";
  return ffiLib(`mount-fds-${process.platform}`, path, {
    socketpair: { args: ["i32", "i32", "i32", "ptr"], returns: "i32" },
    pipe: { args: ["ptr"], returns: "i32" },
    fcntl: { args: ["i32", "i32", "i32"], returns: "i32" },
    write: { args: ["i32", "ptr", "u64"], returns: "i64" },
    close: { args: ["i32"], returns: "i32" },
  });
}

/** The real calls: POSIX `socketpair`, `pipe`, `fcntl(FD_CLOEXEC)` (set at once, before anything can be spawned: this
 *  is synchronous JavaScript, so no spawn of the engine's runs in between). */
export function realFdOps(): FdOps | undefined {
  if (process.platform === "win32") return undefined;
  const l = libc();
  if (l === null) return undefined;
  const cloexec = (fd: number) => { if ((l.fcntl!(fd, 2 /* F_SETFD */, 1 /* FD_CLOEXEC */) as number) !== 0) throw new Error("fcntl failed"); };
  return {
    socketpair: () => {
      const sv = new Int32Array(2);
      if ((l.socketpair!(1 /* AF_UNIX */, 1 /* SOCK_STREAM */, 0, ffiPtr(sv)) as number) !== 0) throw new Error("socketpair failed");
      cloexec(sv[0]!); cloexec(sv[1]!);
      return [sv[0]!, sv[1]!];
    },
    pipeHolding: (bytes) => {
      const fds = new Int32Array(2);
      if ((l.pipe!(ffiPtr(fds)) as number) !== 0) throw new Error("pipe failed");
      cloexec(fds[0]!); cloexec(fds[1]!);
      const buf = new Uint8Array(bytes);
      const n = Number(l.write!(fds[1]!, ffiPtr(buf), buf.length));
      l.close!(fds[1]!);
      if (n !== buf.length) { l.close!(fds[0]!); throw new Error("the token couldn't be written"); }
      return fds[0]!;
    },
    close: (fd) => { l.close!(fd); },
  };
}

export interface FormALink {
  readonly mountId: string;
  readonly computer: string;
  readonly point: string;
  /** The command's outer launcher stage for this mount. */
  readonly stage: LauncherStage;
  /** Settles `true` once `mount.mounted` matched; `false` when the link ended without it. */
  readonly mounted: Promise<boolean>;
  /** Settles with why when the link ends (the command's end closes it). */
  readonly closed: Promise<string>;
  /** Why the mount never came, once `mounted` is false. */
  failure(): string | undefined;
  /** Ends the link (`mount.end`), e.g. the session stopped mid-command. */
  end(reason: string): void;
  /** Tells the helper to drop everything it kept of the other computer's files (`mount.invalidate`, all); nothing before the mount is up. */
  invalidate?(): void;
}

export interface FormAOptions {
  /** `moss-mount`'s absolute path (its real path outside every writable root: the runtime checks it too). */
  mossMount: string;
  computer: string;
  point: string;
  /** The three folders' identities the launcher must find, scratch, `home` and the point (`<dev>:<ino>,…`): it mounts
   *  by handle, every component opened with no link followed (lane FS; the review's condition 1). */
  expect: string;
  requests: MountRequests;
  writable: () => boolean;
  fds: FdOps;
  /** From the stage's start to its `mount.mounted` (the runtime's ready byte follows it). */
  startMs?: number;
  /** Tests: the cache lifetimes the hello names (see `MountLinkOptions.cache`). */
  cache?: MountLinkOptions["cache"];
  /** Wraps the engine's end in a socket (Bun's `connect({ fd })`; tests fake it). */
  connect?: (fd: number, io: { data(b: Uint8Array): void; close(): void; drain(): void }) => Promise<{ write(b: Uint8Array): number; flush(): void; end(): void }>;
}

const bunConnect: NonNullable<FormAOptions["connect"]> = async (fd, io) => {
  // Bun connects to a descriptor it is given (`FdSocketOptions`), which its `connect` overloads don't name.
  // `drain`: the socket has room again after a write it took only part of (the rest of a large answer goes then).
  const s = await Bun.connect({ fd, socket: { data(_s: unknown, b: Uint8Array) { io.data(b); }, drain() { io.drain(); }, close() { io.close(); }, error() { io.close(); } } } as unknown as Parameters<typeof Bun.connect>[0]);
  return { write: (b) => s.write(b), flush: () => s.flush(), end: () => s.end() };
};

/** The link and the stage for one live point of one command. Throws when the descriptors can't be had (the command
 *  then runs without this mount, and the bot is told). */
export async function formALink(o: FormAOptions): Promise<FormALink> {
  const mountId = `m_${randomBytes(12).toString("base64url")}`;
  const token = randomBytes(32).toString("hex");
  const [mine, theirs] = o.fds.socketpair();
  let tokenFd: number;
  try { tokenFd = o.fds.pipeHolding(new TextEncoder().encode(`${token}\n`)); } catch (e) { o.fds.close(mine); o.fds.close(theirs); throw e; }
  let failure: string | undefined;
  let settleMounted!: (ok: boolean) => void;
  const mounted = new Promise<boolean>((r) => { settleMounted = r; });
  let isMounted = false;
  const handle: MountRequests = async (method, params, signal) => {
    if (method === "mount.mounted") {
      const p = params as { mountPoint: string; fstype: string; source: string };
      if (isMounted) throw new MountError("EINVAL", "already mounted");
      if (p.mountPoint !== o.point || p.fstype !== "fuse.host-mount" || p.source !== `host-mount:${mountId}`) {
        failure = "the mount launcher reported another mount than the one asked for";
        throw new MountError("EINVAL", "not this mount");
      }
      isMounted = true;
      settleMounted(true);
      return { ok: true };
    }
    // Nothing is served before the launcher's word: its command doesn't run until then.
    if (!isMounted) throw new MountError("EACCES", "not mounted yet");
    return o.requests(method, params, signal);
  };
  const out: Uint8Array[] = [];
  let waiting = 0;
  let sock: { write(b: Uint8Array): number; flush(): void; end(): void } | undefined;
  const flush = () => {
    if (sock === undefined) return;
    while (out.length > 0) {
      const head = out[0]!;
      const n = sock.write(head);
      if (n < head.length) {
        const took = Math.max(0, n);
        waiting -= took;
        if (mountTraceOn) mountTrace(`form-a wrote ${took} of ${head.length} bytes; ${out.length} message(s) wait for the socket`);
        out[0] = head.subarray(took);
        break;
      }
      waiting -= head.length;
      out.shift();
    }
    sock.flush();
  };
  const link = new MountLink({
    token, expect: { os: "linux", mechanism: "fuse" },
    // The long wait (FUSE sets no timeout under the helper's): a slow other computer is waited for while its link is up.
    deadlineMs: MOUNT_DEADLINE.linuxEngineMs,
    facts: () => ({ mountId, computer: o.computer, writable: o.writable(), watch: "none" }),
    ...(o.cache === undefined ? {} : { cache: o.cache }),
    handle,
    send: (b) => {
      if (waiting + b.length > OUT_MAX) { link.lost("the mount launcher stopped reading its link"); return; }
      out.push(b);
      waiting += b.length;
      if (out.length === 1) flush();
    },
    close: () => { sock?.end(); },
  });
  try {
    sock = await (o.connect ?? bunConnect)(mine, { data: (b) => link.receive(b), close: () => link.lost(LAUNCHER_LINK_CLOSED), drain: () => flush() });
  } catch (e) {
    o.fds.close(mine); o.fds.close(theirs); o.fds.close(tokenFd);
    throw e;
  }
  flush();
  const timer = setTimeout(() => {
    if (isMounted) return;
    failure ??= "the mount launcher didn't mount in time";
    link.lost(failure);
  }, o.startMs ?? 10_000);
  void link.closed.then((why) => {
    clearTimeout(timer);
    if (!isMounted) { failure ??= why; settleMounted(false); }
  });
  return {
    mountId, computer: o.computer, point: o.point, mounted, closed: link.closed,
    stage: { argv: [o.mossMount, "--link-fd", "{fd:0}", "--token-fd", "{fd:1}", "--ready-fd", "{ready}", "--mount", o.point, "--expect", o.expect, ...(mountTraceOn ? ["--trace"] : [])], fds: [theirs, tokenFd], ready: true },
    failure: () => failure,
    end: (reason) => link.end(reason),
    invalidate: () => link.notify("mount.invalidate", { paths: [], all: true }),
  };
}
