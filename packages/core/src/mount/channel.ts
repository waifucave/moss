// FORM B, THE LISTENING CHANNEL (protocol `mount.ts`, WHO MAY CONNECT; lane XC's engine slice 2): macOS's NFS helper,
// which the engine spawns itself, connects to a Unix socket the engine made for ONE mount. Exactly the security
// reviewer's list, and which check carries what:
//   1. THE FOLDER. `<MOSS home>/run/mounts`, made 0700 by the engine before anything binds in it; refused when it
//      exists and isn't a plain folder of the person's own (a link, a file, another owner), never followed. The run
//      folder above it is the engine's (`run/` is denied to every command and file tool). This keeps every other user
//      off the socket.
//   2. THE SOCKET, `<mountId>.sock` (the id unguessable), made 0600 at once; one that is already there is refused
//      (never unlinked: the engine removes only what it made).
//   3. THE PEER'S PID, read from the kernel at accept (`LOCAL_PEERPID`; `SO_PEERCRED` on Linux) before a byte is read,
//      compared with the helper the engine spawned whose exit it has NOT seen yet (`expectedPid`). Any other process:
//      closed without an answer, and the engine keeps listening for the right one. Bun reaps its children itself, so
//      "not reaped" is "no exit seen yet, read synchronously at accept": THE WINDOW is a helper that has exited, whose
//      exit Bun hasn't delivered yet, and whose pid another process of the person's already got and used to connect
//      within that moment. The pid is therefore not the main lock:
//   4. THE TOKEN (the main lock, `link.ts`): 32 random bytes the helper got on its stdin only, compared timing-safe at
//      hello and spent there.
//   5. ONE CONNECTION: the first connection from the right pid takes the mount; the listener stops and its socket file
//      is removed at once, so any later connection is refused, even after the first one closes. A lost connection ends
//      the mount (`onLost`).
// Windows' pipe (FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_REJECT_REMOTE_CLIENTS, a DACL of two SIDs) is not here: Bun's
// listener can't make one, and the WinFsp helper is lane FS's later slice; it needs its own pipe server over FFI.
import { chmodSync, lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Socket } from "bun";
import { peerPid as kernelPeerPid, socketFd } from "../platform/caller-probe";
import type { MountLink } from "./link";

/** The longest Unix socket path both kernels take (macOS's `sun_path` is 104 bytes, its NUL included). */
const SUN_PATH_MAX = 103;

export interface ChannelFs {
  lstat(path: string): { isDirectory(): boolean; isSymbolicLink(): boolean; isSocket(): boolean; uid: number; mode: number };
  mkdir(path: string, mode: number): void;
  chmod(path: string, mode: number): void;
  unlink(path: string): void;
}

const REAL_FS: ChannelFs = {
  lstat: (p) => lstatSync(p),
  mkdir: (p, mode) => mkdirSync(p, { mode }),
  chmod: (p, mode) => chmodSync(p, mode),
  unlink: (p) => unlinkSync(p),
};

/** `<run>/mounts`, made 0700 where missing; why not, when it can't be the engine's own plain folder. */
export function mountSocketFolder(runDir: string, uid: number | undefined, fs: ChannelFs = REAL_FS): { folder: string } | { why: string } {
  const plainOurs = (p: string, what: string): string | undefined => {
    let st: ReturnType<ChannelFs["lstat"]>;
    try { st = fs.lstat(p); } catch { return `${what} isn't there`; }
    if (st.isSymbolicLink()) return `${what} is a link`;
    if (!st.isDirectory()) return `${what} isn't a folder`;
    if (uid !== undefined && st.uid !== uid) return `${what} isn't the person's own`;
    return undefined;
  };
  const run = plainOurs(runDir, "MOSS's run folder");
  if (run !== undefined) return { why: run };
  const folder = join(runDir, "mounts");
  try { fs.mkdir(folder, 0o700); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") return { why: "the mounts' socket folder couldn't be made" }; }
  const bad = plainOurs(folder, "the mounts' socket folder");
  if (bad !== undefined) return { why: bad };
  // Ours and plain: made 0700 again should something have widened it (never through a link: checked just above, in a
  // folder only the engine writes).
  if ((fs.lstat(folder).mode & 0o077) !== 0) {
    try { fs.chmod(folder, 0o700); } catch { return { why: "the mounts' socket folder couldn't be made 0700" }; }
  }
  return { folder };
}

export interface ChannelOptions {
  runDir: string;
  mountId: string;
  /** The helper the engine spawned, while no exit of it has been seen; undefined once it has (or before the spawn). */
  expectedPid: () => number | undefined;
  /** The link the accepted connection talks to: `send` writes to it, `close` ends it. */
  link: (io: { send(bytes: Uint8Array): void; close(): void }) => MountLink;
  /** The mount's link is gone (closed, lost, or ended): the mount ends with it. */
  onLost: (why: string) => void;
  uid?: number;
  log?: (line: string) => void;
  /** Seams: the peer's pid from the kernel, and the file system calls. */
  peerPid?: (socket: Socket<unknown>) => number | null;
  fs?: ChannelFs;
}

export interface Channel {
  /** The socket's path, for the helper's `--socket`. */
  readonly path: string;
  /** Whether the one connection has been taken. */
  readonly taken: boolean;
  /** Stops listening and removes the socket file (when it is still there); the link, when taken, is ended by its owner. */
  close(): void;
}

type Conn = { link?: MountLink; out: Uint8Array[] };

/** Opens one mount's channel, or says why it can't be had. */
export function openChannel(o: ChannelOptions): Channel | { why: string } {
  const fs = o.fs ?? REAL_FS;
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(o.mountId)) return { why: "not a mount id" };
  const dir = mountSocketFolder(o.runDir, o.uid, fs);
  if ("why" in dir) return dir;
  const path = join(dir.folder, `${o.mountId}.sock`);
  if (Buffer.byteLength(path) > SUN_PATH_MAX) return { why: "MOSS's home is too deep a folder for a mount's socket" };
  try { fs.lstat(path); return { why: "a mount's socket of that id is already there" }; } catch { /* the expected case: nothing there */ }
  const peerPidOf = o.peerPid ?? ((s: Socket<unknown>) => { const fd = socketFd(s); return fd === null ? null : kernelPeerPid(fd); });
  let taken = false;
  let removed = false;
  const unlinkOurs = () => {
    if (removed) return;
    removed = true;
    // Only the socket this listener made, by its exact path, and only while it is still a socket.
    try { if (fs.lstat(path).isSocket()) fs.unlink(path); } catch { /* already gone */ }
  };
  let server: ReturnType<typeof Bun.listen<Conn>>;
  try {
    server = Bun.listen<Conn>({
      unix: path,
      socket: {
        open(s) {
          s.data = { out: [] };
          if (taken) { s.end(); return; } // one connection per mount, ever
          const pid = peerPidOf(s as unknown as Socket<unknown>);
          const want = o.expectedPid();
          if (pid === null || want === undefined || pid !== want) {
            // Not the helper: closed without an answer; the engine keeps listening for the right one.
            o.log?.(`mount ${o.mountId}: a connection from another process was refused`);
            s.end();
            return;
          }
          taken = true;
          // No later connection can reach the socket: the listener stops (the taken connection stays) and its file goes.
          server.stop(false);
          unlinkOurs();
          const conn = s.data;
          const flush = () => {
            while (conn.out.length > 0) {
              const head = conn.out[0]!;
              const n = s.write(head);
              if (n < head.length) { conn.out[0] = head.subarray(Math.max(0, n)); return; }
              conn.out.shift();
            }
            // A write made outside the socket's own callbacks (a notification, `mount.end`) is sent now, not at the
            // next event on this socket.
            s.flush();
          };
          conn.link = o.link({
            send: (bytes) => { conn.out.push(bytes); if (conn.out.length === 1) flush(); },
            close: () => { s.end(); },
          });
          (conn as Conn & { flush?: () => void }).flush = flush;
          void conn.link.closed.then((why) => o.onLost(why));
        },
        drain(s) { (s.data as Conn & { flush?: () => void }).flush?.(); },
        data(s, chunk) { s.data.link?.receive(chunk); },
        close(s) { s.data?.link?.lost("the helper's link closed"); },
        error(s) { s.data?.link?.lost("the helper's link failed"); },
      },
    });
  } catch {
    return { why: "the mount's socket couldn't be made" };
  }
  try { fs.chmod(path, 0o600); } catch { server.stop(true); unlinkOurs(); return { why: "the mount's socket couldn't be made 0600" }; }
  return {
    path,
    get taken() { return taken; },
    close() { try { server.stop(false); } catch { /* stopped */ } unlinkOurs(); },
  };
}
