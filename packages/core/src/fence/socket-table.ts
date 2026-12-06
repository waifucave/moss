// The sockets a session's commands have made, kept for the session's life (Linux).
//
// Rule 1 (`linux-supervisor.ts`): a command connects only to a socket whose (device, inode) THIS run's supervised bind recorded, each held by an O_PATH handle so the
// inode can't be freed and its number given to another socket. That table lived and died with one command's supervisor, so a server one command left running (a
// browser's remote-debugging socket, a language server, `ssh-agent`) could not be reached by the session's next command. The table is now the session's:
//   * the entries come ONLY from the supervisor's own binds, never from a path or a name: the supervisor sends each new handle to the engine over a socketpair that
//     only the engine and the shim hold (the command never does: neither end is in the descriptors handed to bwrap), as an SCM_RIGHTS message;
//   * the engine keeps the handles in a `SessionSocketTable`, one per session and bot (`SessionSockets`), at most 256, the oldest dropped, and ends it with the session;
//   * at each spawn the engine sends what it holds down a fresh socketpair, and the shim loads it before the command runs. The shim takes each descriptor's
//     identity from `fstat` on the descriptor it was handed, never from anything the message says, and drops what is not a socket.
// What a loaded entry allows is unchanged: the connect rule still needs a socket (not a mount point) inside the command's own folders by its resolved handle, and the
// connection is made through the handle, never the name. The consequence is intended: a socket one command of a session made is reachable from that session's later
// commands (and from another process of the same command), and from no other session's.
import { closeSync, fstatSync } from "node:fs";
import { ffiLib, ffiPtr } from "../platform/ffi";

const lib = () => ffiLib("linux-socket-table", "libc.so.6", {
  socketpair: { args: ["i32", "i32", "i32", "ptr"], returns: "i32" },
  sendmsg: { args: ["i32", "ptr", "i32"], returns: "i64" },
  recvmsg: { args: ["i32", "ptr", "i32"], returns: "i64" },
  close: { args: ["i32"], returns: "i32" },
});

const AF_UNIX = 1, SOCK_SEQPACKET = 5, SOCK_CLOEXEC = 0o2000000;
const SOL_SOCKET = 1, SCM_RIGHTS = 1;
const MSG_DONTWAIT = 0x40, MSG_CMSG_CLOEXEC = 0x40000000;
/** A table holds at most this many handles; the oldest is dropped past it. */
export const TABLE_MAX = 256;
/** ALL the engine's tables together hold at most this many handles (each a descriptor of the engine's own process, against `RLIMIT_NOFILE`): past it the LEAST RECENTLY USED table is dropped whole
 *  (its session's later commands then start with none, like a resumed one), never the table being added to. A table is "used" when a run takes it or a handle is added to it. */
export const GLOBAL_MAX = 512;
/** At most this many descriptors ride one message (the kernel's limit is 253). */
const PER_MESSAGE = 64;

/** A connected pair of seqpacket Unix sockets, close-on-exec, or null. */
export function socketPair(): [number, number] | null {
  const l = lib();
  if (l === null) return null;
  const out = new Int32Array(2);
  if ((l.socketpair!(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, ffiPtr(out)) as number) !== 0) return null;
  return [out[0]!, out[1]!];
}

export function closeQuiet(fd: number): void { try { closeSync(fd); } catch { /* gone */ } }

/** Sends descriptors down `sock` without ever blocking (`MSG_DONTWAIT`): false when it could not (a full queue, a closed peer). */
export function sendFds(sock: number, fds: readonly number[]): boolean {
  const l = lib();
  if (l === null || fds.length === 0 || fds.length > PER_MESSAGE) return false;
  const control = Buffer.alloc(16 + 4 * fds.length + ((8 - ((16 + 4 * fds.length) % 8)) % 8));
  control.writeBigUInt64LE(BigInt(16 + 4 * fds.length), 0); // cmsg_len
  control.writeInt32LE(SOL_SOCKET, 8);
  control.writeInt32LE(SCM_RIGHTS, 12);
  fds.forEach((fd, i) => control.writeInt32LE(fd, 16 + 4 * i));
  const payload = Buffer.from("x");
  const iov = Buffer.alloc(16);
  iov.writeBigUInt64LE(BigInt(ffiPtr(payload) as unknown as number), 0);
  iov.writeBigUInt64LE(BigInt(payload.length), 8);
  const msg = Buffer.alloc(56);
  msg.writeBigUInt64LE(BigInt(ffiPtr(iov) as unknown as number), 16); // msg_iov
  msg.writeBigUInt64LE(1n, 24); // msg_iovlen
  msg.writeBigUInt64LE(BigInt(ffiPtr(control) as unknown as number), 32); // msg_control
  msg.writeBigUInt64LE(BigInt(control.length), 40); // msg_controllen
  return Number(l.sendmsg!(sock, ffiPtr(msg), MSG_DONTWAIT)) >= 0;
}

/** Sends any number of descriptors in messages of at most PER_MESSAGE. False if any message could not be sent. */
export function sendAll(sock: number, fds: readonly number[]): boolean {
  let ok = true;
  for (let i = 0; i < fds.length; i += PER_MESSAGE) ok = sendFds(sock, fds.slice(i, i + PER_MESSAGE)) && ok;
  return ok;
}

/** Reads one message without blocking: the descriptors it carried (close-on-exec), or null when nothing is queued or the peer is gone. */
export function recvFds(sock: number): number[] | null {
  const l = lib();
  if (l === null) return null;
  const data = Buffer.alloc(8);
  const iov = Buffer.alloc(16);
  iov.writeBigUInt64LE(BigInt(ffiPtr(data) as unknown as number), 0);
  iov.writeBigUInt64LE(BigInt(data.length), 8);
  const control = Buffer.alloc(16 + 4 * PER_MESSAGE + 8);
  const msg = Buffer.alloc(56);
  msg.writeBigUInt64LE(BigInt(ffiPtr(iov) as unknown as number), 16);
  msg.writeBigUInt64LE(1n, 24);
  msg.writeBigUInt64LE(BigInt(ffiPtr(control) as unknown as number), 32);
  msg.writeBigUInt64LE(BigInt(control.length), 40);
  const n = Number(l.recvmsg!(sock, ffiPtr(msg), MSG_DONTWAIT | MSG_CMSG_CLOEXEC));
  if (n < 0) return null;
  const got = Number(msg.readBigUInt64LE(40));
  const fds: number[] = [];
  if (got >= 16 && control.readInt32LE(8) === SOL_SOCKET && control.readInt32LE(12) === SCM_RIGHTS) {
    const len = Number(control.readBigUInt64LE(0));
    for (let off = 16; off + 4 <= len && off + 4 <= control.length; off += 4) fds.push(control.readInt32LE(off));
  }
  return fds;
}

/** Everything queued on `sock` right now. */
export function recvAll(sock: number): number[] {
  const all: number[] = [];
  for (let i = 0; i < 64; i++) { // a bounded number of messages: 64 × 64 descriptors is more than any table
    const got = recvFds(sock);
    if (got === null) break;
    all.push(...got);
  }
  return all;
}

/** `dev:ino` of a descriptor that is a socket, or null (anything else is not an entry). The identity is read from the descriptor itself. */
export function socketIdOf(fd: number): string | null {
  try {
    const s = fstatSync(fd, { bigint: true });
    return s.isSocket() ? `${s.dev}:${s.ino}` : null;
  } catch { return null; }
}

/** One session's table: the handles of the sockets its commands' own binds made, oldest first, at most TABLE_MAX. */
export class SessionSocketTable {
  readonly #held = new Map<string, number>();
  #ended = false;
  /** Called after a handle is added: the registry keeps the global ceiling. */
  onAdd: (() => void) | undefined;
  /** When a run last took this table (the registry's counter). */
  used = 0;

  get size(): number { return this.#held.size; }
  has(id: string): boolean { return this.#held.has(id); }

  /** Takes ownership of `fd` (a socket handle from the supervisor): kept under its own identity, or closed (not a socket, already held, the table ended). */
  add(fd: number): void {
    const id = this.#ended ? null : socketIdOf(fd);
    if (id === null || this.#held.has(id)) { closeQuiet(fd); return; }
    while (this.#held.size >= TABLE_MAX) {
      const [oldId, oldFd] = this.#held.entries().next().value as [string, number];
      this.#held.delete(oldId);
      closeQuiet(oldFd);
    }
    this.#held.set(id, fd);
    this.onAdd?.();
  }

  /** Every handle closed; the table stays usable (the registry dropped it for the global ceiling). */
  dropAll(): void {
    for (const fd of this.#held.values()) closeQuiet(fd);
    this.#held.clear();
  }

  /** The handles to send to the next command's supervisor (still ours: the kernel duplicates them). */
  fds(): number[] { return [...this.#held.values()]; }

  /** Takes what a command's supervisor sent back down `sock`. */
  drain(sock: number): void { for (const fd of recvAll(sock)) this.add(fd); }

  /** The session ended: every handle closed, nothing added after. */
  end(): void {
    this.#ended = true;
    for (const fd of this.#held.values()) closeQuiet(fd);
    this.#held.clear();
  }
}

/** The engine's tables, one per session and bot. */
export class SessionSockets {
  readonly #tables = new Map<string, SessionSocketTable>();
  #clock = 0;
  readonly #ceiling: number;
  constructor(ceiling: number = GLOBAL_MAX) { this.#ceiling = ceiling; }
  static key(sessionId: string, botId?: string): string { return `${sessionId}\0${botId ?? ""}`; }
  table(sessionId: string, botId?: string): SessionSocketTable {
    const k = SessionSockets.key(sessionId, botId);
    let t = this.#tables.get(k);
    if (t === undefined) {
      const made = new SessionSocketTable();
      made.onAdd = () => this.#enforce(made);
      this.#tables.set(k, made);
      t = made;
    }
    t.used = ++this.#clock;
    return t;
  }
  /** The handles held by every table together. */
  get held(): number { let n = 0; for (const t of this.#tables.values()) n += t.size; return n; }
  /** Past the ceiling, the least recently used table other than `keep` is dropped whole, until it holds. */
  #enforce(keep: SessionSocketTable): void {
    keep.used = ++this.#clock;
    while (this.held > this.#ceiling) {
      let lru: SessionSocketTable | undefined;
      for (const t of this.#tables.values()) if (t !== keep && t.size > 0 && (lru === undefined || t.used < lru.used)) lru = t;
      if (lru === undefined) return;
      lru.dropAll();
    }
  }
  /** The session ended (stopped, failed or deleted): its tables, for every bot, end. */
  end(sessionId: string): void {
    for (const [k, t] of this.#tables) if (k.startsWith(`${sessionId}\0`)) { t.end(); this.#tables.delete(k); }
  }
  get size(): number { return this.#tables.size; }
}

/** The engine's one registry. */
export const sessionSockets = new SessionSockets();
