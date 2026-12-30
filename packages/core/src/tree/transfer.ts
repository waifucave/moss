import { SessionActor } from "./session-level";
// The direct path for moves and copies between computers (the owner's item 89; J-M0 edit 8; J-M1 review S1): the files
// stream from the computer that holds them straight to the one that will, over a link stream between those two, never
// through a third computer and never one round trip per file.
//
//   caller ──tree.receive──▶ destination ──stream "tree.send"──▶ source
//                                        ◀── entries, in order ──
//            ◀── ok ──────── (renamed into place) ──tree.sent──▶ (a move removes what it sent)
//
// * Each holder judges the whole operation once, before anything lands: the destination before it asks for the files,
//   the source before it sends any. Each judges at the stricter of its own level and the call's (review N2). One card
//   covers both (the controller's ruling): it binds `tree.transfer` with the operation, both paths and both computers,
//   and each holder checks the one signed answer against the card it rebuilds itself.
// * The destination takes the entries into a hidden folder beside the destination, made exclusively (`O_EXCL`), and
//   moves it into place only once everything arrived, never over something that's there. A failure removes only that
//   hidden copy.
// * The source sends what its fence lets the caller read. For a move it first checks it may remove every entry, and it
//   removes only what it sent, each only if it is unchanged since (size, time and inode): anything that changed or
//   came meanwhile stays, and the move says so (two copies, never none).
// * Links travel as links when their target stays inside what moves; anything that isn't a file, a folder or a link
//   refuses the whole operation before anything moves.
// * No cap per file (item 89), and frames stay at 256 KiB, so memory is bounded. Another computer's transfers here
//   (its `tree.receive`, and its `tree.send` stream) count in the same per-computer bulk slots as its writes
//   (`BULK_PER_DEVICE`, check 2's N3), so one computer can't run unbounded transfers at once at a holder.
// * R1, the caller's side (`transferAsking`): before it sends the call, it asks each holder that will judge it as a
//   peer whether its level needs the user's answer (`tree.judge`, which takes no answer and so spends none). If any
//   does, the user sees one card naming both computers and the whole operation, and its answer goes with the call.
import { randomUUID } from "node:crypto";
import { constants as FS, promises as fsp, type BigIntStats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve as resolvePath, sep } from "node:path";
import { z } from "zod";
import { COMPUTERS_METHODS, FencingToken, Level, SessionId, SignedCardAnswer, TreePath, type Caller, type TurnOrigin } from "@waifucave/moss-protocol";
import { ContractError, isContractError, type Unsubscribe } from "../contracts/common";
import type { Link, LinkStream, LinkTransport } from "../contracts/link-transport";
import { transferChange, transferEndsHold } from "../contracts/tree";
import { checkActFence, fenceParam, type ActFence } from "./fencing";
import type { HolderCall, LocalHolder } from "./holder";
import { atOps } from "./at";
import { answerNeeded, askWithNotice, type AnswerAsker, type CardNotice, type NeedsAnswer } from "./judge";
import type { HereJudge } from "./here-judge";
import type { BulkSlots } from "./service";
import { askedParam, type AskedOf, offlineAs } from "./remote";

/** Bytes per frame of file data. */
const CHUNK = 256 * 1024;
/** A sent move whose destination never says it has the files is forgotten after this (the source stays). */
const SENT_WAIT_MS = 10 * 60 * 1000;

export const ReceiveParams = z.object({
  from: TreePath, to: TreePath, move: z.boolean(),
  session: SessionId.optional(), actor: SessionActor.optional(), level: Level,
  /** The one signed answer for the whole operation (ruling R15), which both holders check; the destination passes it
   *  to the source with the stream. */
  answer: SignedCardAnswer.optional(),
  /** The calling computer's fencing token (`fencing.ts`). */
  fence: FencingToken.optional(),
});
export type ReceiveParams = z.infer<typeof ReceiveParams>;
const SendMeta = z.object({ from: TreePath, to: TreePath, move: z.boolean(), session: SessionId.optional(), actor: SessionActor.optional(), level: Level, answer: SignedCardAnswer.optional(), fence: FencingToken.optional() });

export interface TransferResult {
  files: number;
  bytes: number;
  /** A move's entries that changed at the source while they moved, and stay there too. */
  kept: number;
  /** A move whose source stopped letting go part-way: why (a session's level lowered meanwhile). */
  stopped?: string;
}

export { transferChange };

/** One holder's part: the destination judges the whole operation, the source a move (a copy only reads there). A
 *  holder whose own rule is stricter (read-only) refuses whatever the answer. */
async function judgeEnd(
  holder: LocalHolder, call: HolderCall, role: "source" | "destination", move: boolean, from: string, to: string, source: string, destination: string,
  /** This holder's own tree, for R15's ends (`transferEndsHold`): `from` on the source, `to` on the destination. */
  resolve?: (path: string) => { computer: string },
): Promise<void> {
  if (resolve && !transferEndsHold({ operation: move ? "move" : "copy", from, to, source, destination }, resolve)) {
    throw new ContractError("refused", `${from} isn't on ${source}, or ${to} isn't on ${destination}`);
  }
  if (role === "source" && !move) return;
  await holder.judge(call, transferChange(move, from, to, source, destination), role === "source" || move ? "move" : "edit", [role === "source" ? from : to], role !== "source");
}

export interface Entry {
  kind: "dir" | "file" | "link";
  /** Inside what moves, with `/`; "" is the folder (or file) itself. */
  rel: string;
  mode: number;
  size?: number;
  target?: string;
}
/** The source's own record of an entry: what it was when sent. */
interface Sent extends Entry {
  mtimeMs: number;
  mtimeNs: bigint;
  ino: bigint;
}

function unchanged(e: Sent, st: BigIntStats): boolean {
  return st.ino === e.ino && st.mtimeNs === e.mtimeNs && (e.kind !== "file" || Number(st.size) === e.size);
}

async function checkSource(fh: FileHandle, root: string, e: Sent): Promise<void> {
  if (!unchanged(e, await fh.stat({ bigint: true }))) throw new ContractError("conflict", `${e.rel || basename(root)} changed while it was being sent`);
}

// ---- framing: 1 byte type, 4 bytes length, payload ------------------------------------------------------------------

export const T_START = 0x53; // 'S': { sendId }
export const T_ENTRY = 0x48; // 'H': an Entry
export const T_DATA = 0x44; // 'D': file bytes
export const T_ERROR = 0x58; // 'X': a ContractError, as JSON

export function frame(type: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, payload.length);
  out.set(payload, 5);
  return out;
}

class Frames {
  #buf = new Uint8Array(0);
  push(chunk: Uint8Array, fn: (type: number, payload: Uint8Array) => void): void {
    const next = new Uint8Array(this.#buf.length + chunk.length);
    next.set(this.#buf);
    next.set(chunk, this.#buf.length);
    this.#buf = next;
    while (this.#buf.length >= 5) {
      const len = new DataView(this.#buf.buffer, this.#buf.byteOffset).getUint32(1);
      if (len > CHUNK * 2) throw new ContractError("invalid", "a frame larger than the direct path sends");
      if (this.#buf.length < 5 + len) break;
      fn(this.#buf[0]!, this.#buf.slice(5, 5 + len));
      this.#buf = this.#buf.slice(5 + len);
    }
  }
}

export const json = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));
const unjson = (b: Uint8Array) => JSON.parse(new TextDecoder().decode(b)) as unknown;
const at = (root: string, rel: string) => (rel === "" ? root : join(root, ...rel.split("/")));

/** Whether `child` is `parent` or inside it. */
function inside(parent: string, child: string): boolean {
  const r = relative(parent, child);
  return r === "" || (r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r));
}

// ---- the source -------------------------------------------------------------------------------------------------

/** Walks what's sent: folders before their contents, files and links, nothing the caller may not see. For a move,
 *  every entry must be one the caller may remove. Anything else (a socket, a device, a link out) refuses the whole
 *  operation before a byte moves. */
async function walk(holder: LocalHolder, root: string, call: HolderCall, move: boolean): Promise<Sent[]> {
  const out: Sent[] = [];
  const visit = async (real: string, rel: string) => {
    const st = await fsp.lstat(real, { bigint: true });
    const name = rel || basename(root);
    // A person's read rule rules out this file (or folder): the whole transfer is refused, in words, never a silent skip
    // (a copy of a folder that leaves its ruled-out file behind would look complete).
    const personRule = holder.personDenied(real, call);
    if (personRule !== undefined) throw new ContractError("fenced", personRule);
    if (!holder.visible(real, call)) {
      if (move) throw new ContractError("fenced", `${name} is fenced; it can't move`);
      return;
    }
    if (move && !holder.changeable(real, call)) throw new ContractError("fenced", `${name} is fenced; it can't move`);
    const base = { rel, mode: Number(st.mode) & 0o777, mtimeMs: Number(st.mtimeMs), mtimeNs: st.mtimeNs, ino: st.ino };
    if (st.isDirectory()) {
      out.push({ kind: "dir", ...base });
      for (const child of (await fsp.readdir(real)).sort()) await visit(join(real, child), rel === "" ? child : `${rel}/${child}`);
    } else if (st.isFile()) {
      if (st.nlink > 1n && call.as.kind !== "user" && call.as.kind !== "core") throw new ContractError("refused", `${name} has other names (hard links)`);
      out.push({ kind: "file", ...base, size: Number(st.size) });
    } else if (st.isSymbolicLink()) {
      const raw = await fsp.readlink(real);
      if (isAbsolute(raw) || !inside(root, resolvePath(dirname(real), raw))) {
        throw new ContractError("invalid", `${name} is a link that leads out of what's moving`);
      }
      out.push({ kind: "link", ...base, target: raw.split(sep).join("/") });
    } else {
      throw new ContractError("invalid", `${name} isn't a file, folder or link`);
    }
  };
  await visit(root, "");
  return out;
}

const wire = ({ kind, rel, mode, size, target }: Sent): Entry => ({ kind, rel, mode, ...(size === undefined ? {} : { size }), ...(target === undefined ? {} : { target }) });

async function send(stream: LinkStream, root: string, entries: readonly Sent[], sendId: string): Promise<void> {
  await stream.write(frame(T_START, json({ sendId })));
  for (const e of entries) {
    await stream.write(frame(T_ENTRY, json(wire(e))));
    if (e.kind !== "file") continue;
    const fh = await fsp.open(at(root, e.rel), FS.O_RDONLY | (process.platform === "win32" ? 0 : FS.O_NOFOLLOW ?? 0));
    try {
      await checkSource(fh, root, e);
      const buf = new Uint8Array(CHUNK);
      let left = e.size ?? 0;
      let pos = 0;
      while (left > 0) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK, left), pos);
        if (bytesRead === 0) throw new ContractError("conflict", `${e.rel || basename(root)} got shorter while it was being sent`);
        await stream.write(frame(T_DATA, buf.slice(0, bytesRead)));
        left -= bytesRead;
        pos += bytesRead;
      }
      await checkSource(fh, root, e);
    } finally {
      await fh.close();
    }
  }
}

/** Removes what was sent, and only what is unchanged since: files and links, then the folders left empty, deepest
 *  first. Returns how many entries stay. An entry replaced in the instant between its check and its removal is
 *  removed too (no `unlinkat` takes an inode); the folders below are the source's own, and only a writer on the
 *  source computer could make that swap. */
async function removeSent(root: string, entries: readonly Sent[], may?: (path: string) => Promise<string | undefined>): Promise<{ kept: number; stopped?: string }> {
  let kept = 0;
  let stopped: string | undefined;
  for (const e of entries) {
    if (e.kind === "dir") continue;
    const p = at(root, e.rel);
    // A session's move (lane XC's C, the review's item 3): its level read again before each removal; once it refuses,
    // nothing more is removed here.
    if (stopped === undefined && may !== undefined) stopped = await may(p);
    if (stopped !== undefined) { kept++; continue; }
    const st = await fsp.lstat(p, { bigint: true }).catch(() => null);
    if (!st) continue;
    if (!unchanged(e, st)) {
      kept++;
      continue;
    }
    await fsp.unlink(p).catch(() => { kept++; });
  }
  for (const e of [...entries].reverse()) {
    if (e.kind !== "dir") continue;
    await fsp.rmdir(at(root, e.rel)).catch((err: NodeJS.ErrnoException) => { if (err.code !== "ENOENT") kept++; });
  }
  return { kept, ...(stopped === undefined ? {} : { stopped }) };
}

/** What a session sends from this computer to a place that isn't a computer (the phone): the same walk of what the caller may
 *  read (and, for a move, remove), each file read from the very one that was walked, and for a move the removal of what was sent
 *  and is unchanged since. The call was judged before (`TreeTools`' transfer). */
export async function sourceHere(holder: LocalHolder, call: HolderCall, from: string, move: boolean): Promise<{
  entries: readonly (Entry & { mtimeMs: number })[];
  read(e: Entry, offset: number, length: number): Promise<Uint8Array>;
  letGo(): Promise<{ kept: number; stopped?: string }>;
}> {
  const src = await holder.realEntry(from, call, move ? "delete" : "read");
  if (!src.exists) throw new ContractError("not_found", `${from} doesn't exist`);
  const entries = await walk(holder, src.real, call, move);
  const byRel = new Map(entries.map((e) => [e.rel, e]));
  return {
    entries,
    async read(e, offset, length) {
      const sent = byRel.get(e.rel);
      if (sent === undefined) throw new ContractError("invalid", `${e.rel} isn't one of what is sent`);
      const fh = await fsp.open(at(src.real, e.rel), FS.O_RDONLY | (process.platform === "win32" ? 0 : FS.O_NOFOLLOW ?? 0));
      try {
        await checkSource(fh, src.real, sent);
        const buf = new Uint8Array(length);
        const { bytesRead } = await fh.read(buf, 0, length, offset);
        await checkSource(fh, src.real, sent);
        return buf.subarray(0, bytesRead);
      } finally {
        await fh.close();
      }
    },
    async letGo() {
      const r = await removeSent(src.real, entries, call.here === undefined ? undefined : removalCheck(call.here));
      holder.changedAt(src.real);
      return r;
    },
  };
}

// ---- the destination ----------------------------------------------------------------------------------------------

/** Where an entry lands in `staging`, refusing anything that isn't a plain relative path. */
function landing(staging: string, rel: string): string {
  const parts = rel === "" ? [] : rel.split("/");
  if (parts.some((p) => p === "" || p === "." || p === ".." || p.includes("\\") || p.includes("\0") || (process.platform === "win32" && p.includes(":")))) {
    throw new ContractError("invalid", `${rel} isn't a plain path`);
  }
  return at(staging, rel);
}

/** One entry into `staging`, made exclusively. */
async function make(staging: string, e: Entry): Promise<FileHandle | null> {
  const p = landing(staging, e.rel);
  if (e.kind === "dir") {
    await fsp.mkdir(p, { mode: (e.mode & 0o777) | 0o700 });
    return null;
  }
  if (e.kind === "link") {
    const t = String(e.target ?? "");
    if (t === "" || isAbsolute(t) || t.includes("\\") || !inside(staging, resolvePath(dirname(p), t))) throw new ContractError("refused", `${e.rel} would lead out of what's moving`);
    await fsp.symlink(t.split("/").join(sep), p);
    return null;
  }
  return fsp.open(p, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL, 0o600);
}

/** How much a file takes in before its flush to the disk is started (not awaited): the bytes are written to the disk while the rest is still arriving,
 *  and the file is whole on the disk only when the last of these flushes and the final one have finished (`finishFile`). */
const FLUSH_EVERY = 64 * 1024 * 1024;

/** The flush of one file handle. A seam for the tests alone (a flush that fails); nothing in the product sets it. */
export const flushOf: { sync: (fh: FileHandle) => Promise<void> } = { sync: (fh) => fh.datasync() };

/** Milliseconds a copy spent taking the stream in and flushing at its end, as the destination saw them: read by a test's table, set by nothing in the product. */
export const phasesSeen: { on?: (p: { files: number; bytes: number; streamMs: number; flushMs: number; flushesDuring: number }) => void } = {};

/** Flushes started while a file arrived, each kept with the first failure: awaited before the file is reported (`finishFile`). */
interface Flushes { started: Promise<void>[]; failure?: unknown }

async function finishFile(fh: FileHandle, mode: number, flushes?: Flushes): Promise<void> {
  try {
    // Every flush started on the way finishes first, then the last one: the file is reported only when all of it is on the disk.
    if (flushes) {
      await Promise.all(flushes.started);
      if (flushes.failure !== undefined) throw flushes.failure;
    }
    await flushOf.sync(fh);
    if (process.platform !== "win32") await fh.chmod(mode & 0o777);
  } finally {
    await fh.close();
  }
}

/** Takes a stream of entries into `staging` (which must not exist). */
function receive(stream: LinkStream, staging: string, fileMask = 0o777): Promise<{ sendId: string; files: number; bytes: number }> {
  return new Promise((resolveP, rejectP) => {
    const frames = new Frames();
    let sendId = "";
    let files = 0;
    let bytes = 0;
    let current: { fh: FileHandle; left: number; mode: number; sinceFlush: number; flushes: Flushes } | null = null;
    const phase = { startedAt: 0, lastDataAt: 0, flushMs: 0, flushesDuring: 0 };
    let chain = Promise.resolve();
    let failed = false;
    const fail = (e: unknown) => {
      if (failed) return;
      failed = true;
      stream.abort("the destination couldn't take it");
      const c = current;
      current = null;
      void c?.fh.close().catch(() => {});
      rejectP(e);
    };
    const onFrame = async (type: number, payload: Uint8Array) => {
      if (type === T_ERROR) throw ContractError.fromJSON(unjson(payload));
      if (type === T_START) {
        sendId = String((unjson(payload) as { sendId?: unknown }).sendId ?? "");
        phase.startedAt = performance.now();
        return;
      }
      if (!sendId) throw new ContractError("invalid", "entries came before the start");
      if (type === T_ENTRY) {
        if (current) throw new ContractError("failed", "an entry came before the last file was whole");
        const e = unjson(payload) as Entry;
        const fh = await make(staging, e);
        if (fh) {
          files++;
          if ((e.size ?? 0) === 0) await finishFile(fh, e.mode & fileMask);
          else current = { fh, left: e.size ?? 0, mode: e.mode & fileMask, sinceFlush: 0, flushes: { started: [] } };
        }
        return;
      }
      if (type === T_DATA) {
        const c = current;
        if (!c) throw new ContractError("failed", "file bytes came with no file");
        if (payload.length > c.left) throw new ContractError("failed", "a file came longer than it said");
        let off = 0;
        while (off < payload.length) off += (await c.fh.write(payload, off, payload.length - off)).bytesWritten;
        c.left -= payload.length;
        bytes += payload.length;
        c.sinceFlush += payload.length;
        // Written to the disk while the rest arrives, never waited for here: the writes go on, and the file is reported only after all of them.
        if (c.left > 0 && c.sinceFlush >= FLUSH_EVERY) {
          c.sinceFlush = 0;
          phase.flushesDuring++;
          c.flushes.started.push(flushOf.sync(c.fh).catch((err: unknown) => { c.flushes.failure ??= err; }));
        }
        if (c.left === 0) {
          current = null;
          const t = performance.now();
          phase.lastDataAt = t;
          try { await finishFile(c.fh, c.mode, c.flushes); } finally { phase.flushMs += performance.now() - t; }
        }
        return;
      }
      throw new ContractError("invalid", "a frame the direct path doesn't send");
    };
    stream.onData((chunk) => {
      try {
        frames.push(chunk, (type, payload) => {
          chain = chain.then(() => (failed ? undefined : onFrame(type, payload))).catch(fail);
        });
      } catch (e) {
        fail(e);
      }
    });
    stream.onEnd((err) => {
      chain = chain.then(() => {
        if (failed) return;
        if (err) throw err;
        if (current) throw new ContractError("failed", "the stream ended in the middle of a file");
        if (!sendId) throw new ContractError("failed", "nothing was sent");
        phasesSeen.on?.({ files, bytes, streamMs: phase.lastDataAt - phase.startedAt, flushMs: phase.flushMs, flushesDuring: phase.flushesDuring });
        resolveP({ sendId, files, bytes });
      }).catch(fail);
    });
  });
}

/** A file's bytes from the source into `fh`, in parts, from the very file that was walked (opened without following
 *  a link, its inode compared). */
async function copyInto(root: string, e: Sent, fh: FileHandle): Promise<void> {
  const src = await fsp.open(at(root, e.rel), FS.O_RDONLY | (process.platform === "win32" ? 0 : FS.O_NOFOLLOW ?? 0));
  try {
    await checkSource(src, root, e);
    const buf = new Uint8Array(CHUNK);
    let left = e.size ?? 0;
    let pos = 0;
    while (left > 0) {
      const { bytesRead } = await src.read(buf, 0, Math.min(CHUNK, left), pos);
      if (bytesRead === 0) throw new ContractError("conflict", `${e.rel || basename(root)} got shorter while it was being copied`);
      let off = 0;
      while (off < bytesRead) off += (await fh.write(buf, off, bytesRead - off)).bytesWritten;
      left -= bytesRead;
      pos += bytesRead;
    }
    await checkSource(src, root, e);
  } finally {
    await src.close();
  }
}

/** Moves the finished copy into place, never over something that's there: a file by a new link (which refuses an
 *  existing name); a folder by a rename that refuses one too (`renameat2`'s `RENAME_NOREPLACE`, `renameatx_np`'s
 *  `RENAME_EXCL`), anchored at the destination's folder (check 2's N2). Where the C library has neither (Windows,
 *  whose rename doesn't replace a folder anyway), a checked rename. */
async function placeInto(staging: string, real: string, label: string, root?: string): Promise<void> {
  const st = await fsp.lstat(staging);
  if (st.isFile()) {
    try {
      await fsp.link(staging, real);
      await fsp.unlink(staging);
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new ContractError("conflict", `${label} already exists`);
      // A disk without hard links: the rename below, after the same check.
    }
  }
  const at = process.platform === "win32" || root === undefined ? null : atOps();
  if (at && root !== undefined) {
    const rel = relative(root, dirname(real));
    if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)) {
      if (at.renameNew(root, rel === "" ? [] : rel.split(sep), basename(staging), basename(real), label)) return;
    }
  }
  if (await fsp.lstat(real).then(() => true, () => false)) throw new ContractError("conflict", `${label} already exists`);
  await fsp.rename(staging, real);
}

/** Every entry of what arrived in `staging`, judged at the real path it will have under `real` as the holder judges a
 *  write there for `call` (`LocalHolder.mayLand`); the first refused one refuses the whole transfer. */
async function landingsAllowed(holder: LocalHolder, call: HolderCall, staging: string, real: string): Promise<void> {
  const finals: string[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    const final = rel === "" ? real : join(real, rel);
    holder.mayLand(final, call);
    finals.push(final);
    const st = await fsp.lstat(dir);
    if (st.isFile() && st.nlink > 1) throw new ContractError("refused", `${rel || basename(real)} has other names (hard links)`);
    if (!st.isDirectory()) return;
    for (const name of await fsp.readdir(dir)) await walk(join(dir, name), rel === "" ? name : join(rel, name));
  };
  await walk(staging, "");
  // A session's (lane XC's C): every path that lands, as its own Write of that path is judged here (the secret places,
  // the fence, the run-later places: a `.git/hooks/…`, a shell's start file, a PATH folder's entry), after the command's
  // one judgement of the level and its card (`TreeTools`' transfer).
  if (call.as.kind === "session") await call.here!.judge({ effect: "write", paths: finals, top: false });
}

/** What a transfer keeps of a file's mode where it lands: a session's lands as its Write makes a file, never
 *  executable (lane XC's C); anyone else's as it was. */
function fileMaskFor(as: Caller): number {
  return as.kind === "session" ? 0o666 : 0o777;
}

/** The deepest folder above `real` that exists already: what a failure leaves in place. */
async function existingAbove(real: string): Promise<string> {
  let d = dirname(real);
  while (!(await fsp.lstat(d).then(() => true, () => false))) {
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }
  return d;
}

/** After a failure: the hidden copy, and the folders made above it for it while they are still empty. */
async function cleanUp(staging: string, made: string): Promise<void> {
  await fsp.rm(staging, { recursive: true, force: true }).catch(() => {});
  for (let d = dirname(staging); d !== made && inside(made, d); d = dirname(d)) {
    if (!(await fsp.rmdir(d).then(() => true, () => false))) break;
  }
}

/** A move or copy whose two ends are on this disk: two holders here (the conformance harness), or one. */
/** Which of `holders` holds a tree path (its own `realPathOf` takes it, for `as`), for `transferEndsHold`; else
 *  `fallback`. */
function heldBy(holders: readonly LocalHolder[], fallback = "", as?: Caller): (path: string) => { computer: string } {
  return (path) => {
    for (const h of holders) {
      try {
        h.realPathOf(path, as);
        return { computer: h.name };
      } catch {
        // not this holder's
      }
    }
    return { computer: fallback };
  };
}

export async function localTransfer(src: LocalHolder, dst: LocalHolder, p: ReceiveParams, as: Caller, here?: HereJudge): Promise<TransferResult> {
  const dcall: HolderCall = { as, actor: p.actor, level: p.level, ...(p.answer ? { answer: p.answer } : {}), ...(here === undefined ? {} : { here }) };
  const scall: HolderCall = { as, actor: p.actor, level: p.level, ...(p.answer ? { answer: p.answer } : {}), ...(here === undefined ? {} : { here }) };
  const to = await dst.realEntry(p.to, dcall, "write");
  if (to.exists) throw new ContractError("conflict", `${p.to} already exists`);
  const from = await src.realEntry(p.from, scall, p.move ? "delete" : "read");
  if (!from.exists) throw new ContractError("not_found", `${p.from} doesn't exist`);
  if (inside(from.real, to.real)) throw new ContractError("invalid", `${p.to} is inside ${p.from}`);
  // The whole operation, judged once at each end before anything lands; R15's ends by which holder holds each path.
  const ends = heldBy([src, dst], "", as);
  await judgeEnd(dst, dcall, "destination", p.move, p.from, p.to, src.name, dst.name, ends);
  if (src !== dst) await judgeEnd(src, scall, "source", p.move, p.from, p.to, src.name, dst.name, ends);
  const entries = await walk(src, from.real, scall, p.move);
  const kept = await existingAbove(to.real);
  await dst.makeParents(to, p.to);
  const staging = join(dirname(to.real), `.moss-receiving-${randomUUID()}`);
  let files = 0;
  let bytes = 0;
  try {
    for (const e of entries) {
      const fh = await make(staging, e);
      if (!fh) continue;
      try {
        await copyInto(from.real, e, fh);
      } catch (err) {
        await fh.close().catch(() => {});
        throw err;
      }
      await finishFile(fh, e.mode & fileMaskFor(as));
      files++;
      bytes += e.size ?? 0;
    }
    await landingsAllowed(dst, dcall, staging, to.real);
    await placeInto(staging, to.real, p.to, to.root);
  } catch (e) {
    await cleanUp(staging, kept);
    throw e;
  }
  dst.changedAt(to.real);
  const changed = p.move ? (await removeSent(from.real, entries, here === undefined ? undefined : removalCheck(here))).kept : 0;
  if (p.move) src.changedAt(from.real);
  return { files, bytes, kept: changed };
}

// ---- serving both ends --------------------------------------------------------------------------------------------

export interface TransferOptions {
  transport: LinkTransport;
  holder: LocalHolder;
  /** This computer's fencing token for the acts it asks, and its guard for the ones asked of it (`fencing.ts`). */
  fence?: ActFence;
  /** Where a tree path lives: its computer and device, or a null device for this computer. */
  deviceFor: (path: string) => { computer: string; device: string | null };
  /** Whether `device` may call at all: a paired computer, not revoked. */
  mayCall: (device: string) => boolean;
  /** A source that isn't a computer (the MOSS folder on the person's phone, `phone-holder.ts`): what stands for the link to it,
   *  speaking the same frames, so what lands here is staged and judged in the one way. */
  sourceOf?: (p: ReceiveParams) => Pick<Link, "openStream" | "request"> | undefined;
  /** The per-computer bulk slots this computer's tree service uses: another computer's transfers here count in them,
   *  as its writes do (the controller's call on check 2's N3). */
  bulk: BulkSlots;
}

const SentParams = z.object({ sendId: z.string().min(1).max(128), fence: FencingToken.optional() });
const JudgeParams = z.object({ from: TreePath, to: TreePath, move: z.boolean(), role: z.enum(["source", "destination"]), session: SessionId.optional(), actor: SessionActor.optional(), level: Level, fence: FencingToken.optional(), asked: COMPUTERS_METHODS.treeJudge.params.shape.asked });

/** Ends a `tree.send` stream with the error, so the destination answers with its code. */
async function refuseStream(stream: LinkStream, e: unknown): Promise<void> {
  const err = e instanceof ContractError ? e : new ContractError("failed", (e as Error)?.message ?? "failed");
  try {
    await stream.write(frame(T_ERROR, json(err.toJSON())));
    stream.end();
  } catch {
    stream.abort(err.message);
  }
}

/** Serves `tree.receive` (this computer is the destination), the `tree.send` stream and `tree.sent` (the source), and
 *  `tree.judge`: whether this computer's level needs the user's answer for its part, with its card if so. */
export function serveTransfer(o: TransferOptions): {
  receiveHere: (p: ReceiveParams, as: Caller, here?: HereJudge) => Promise<TransferResult>;
  /** A session's copy or move out of this computer is about to go: its judgement, for a move's removals later, and the
   *  mark that the destination's stream back here is the return leg of this computer's own call. */
  expectSource: (session: string, from: string, here: HereJudge) => Unsubscribe;
  close: Unsubscribe;
} {
  const t = o.transport;
  const pending = new Map<string, { device: string; real: string; entries: Sent[]; timer: ReturnType<typeof setTimeout>; here?: HereJudge }>();
  /** A session's copy or move out of this computer, by session and source path: its judgement, for the removals the
   *  destination's `tree.sent` asks for later after a move, and the mark of the call this computer began
   *  (`expectSource`). In-process only. */
  const sources = new Map<string, HereJudge>();
  const sourceKey = (session: string, from: string) => `${session}\u0000${from}`;
  const offs: Unsubscribe[] = [];

  const ends = (path: string) => ({ computer: o.deviceFor(path).computer });
  const receiveHere = async (p: ReceiveParams, as: Caller, here?: HereJudge): Promise<TransferResult> => {
    const src = o.deviceFor(p.from);
    if (src.device === null) return localTransfer(o.holder, o.holder, p, as, here);
    const call: HolderCall = { as, actor: p.actor, level: p.level, ...(p.answer ? { answer: p.answer } : {}), ...(here === undefined ? {} : { here }) };
    const dst = await o.holder.realEntry(p.to, call, "write");
    if (dst.exists) throw new ContractError("conflict", `${p.to} already exists`);
    await judgeEnd(o.holder, call, "destination", p.move, p.from, p.to, src.computer, o.holder.name, ends);
    const above = await existingAbove(dst.real);
    await o.holder.makeParents(dst, p.to);
    const staging = join(dirname(dst.real), `.moss-receiving-${randomUUID()}`);
    const other = o.sourceOf?.(p);
    let link: Pick<Link, "openStream" | "request">;
    try {
      link = other ?? await t.connect(src.device);
    } catch (e) {
      await cleanUp(staging, above);
      throw offlineAs(src.computer, e);
    }
    const stream = link.openStream("tree.send", "files", {
      from: p.from, to: p.to, move: p.move, actor: p.actor, level: p.level,
      ...(p.session ? { session: p.session } : {}), ...(p.answer ? { answer: p.answer } : {}), ...fenceParam(o.fence),
    } satisfies z.infer<typeof SendMeta>);
    let got: { sendId: string; files: number; bytes: number };
    try {
      got = await receive(stream, staging, fileMaskFor(as));
      // Each entry where it will land, as a write there: a folder that brings a `.git/hooks/…` or a shell's start file
      // into a peer's reach is refused whole, as a peer's write of that one file is (fence/peer-floor.ts).
      await landingsAllowed(o.holder, call, staging, dst.real);
      await placeInto(staging, dst.real, p.to, dst.root);
      // Again where it landed: an entry a local runner slipped into the staging folder after the check above is
      // judged too, and a refused one takes back the whole placement (what this call made, which wasn't there before).
      try {
        await landingsAllowed(o.holder, call, dst.real, dst.real);
      } catch (e) {
        await fsp.rm(dst.real, { recursive: true, force: true });
        throw e;
      }
      o.holder.changedAt(dst.real);
    } catch (e) {
      await cleanUp(staging, above);
      throw isContractError(e, "fenced") || other !== undefined ? e : offlineAs(src.computer, e);
    }
    // In place: the source may let go of what it sent. A source that doesn't hear this keeps it (two copies, never none).
    let kept = 0;
    let stopped: string | undefined;
    if (p.move) {
      const r = await link.request<{ kept?: number; stopped?: unknown }>("tree.sent", { sendId: got.sendId, ...fenceParam(o.fence) }, { priority: "files" }).catch(() => undefined);
      if (r?.kept === undefined || r.kept < 0) {
        // Even a directory tree with no regular files can still be at the source.
        stopped = `removal at ${p.from} wasn't confirmed. Check both places before moving it again.`;
      } else {
        kept = r.kept;
        if (typeof r.stopped === "string") stopped = r.stopped.slice(0, 300);
      }
    }
    return { files: got.files, bytes: got.bytes, kept, ...(stopped === undefined ? {} : { stopped }) };
  };

  offs.push(t.handle("tree.receive", async (raw, from) => {
    if (!o.mayCall(from)) throw new ContractError("refused", "this environment isn't paired with yours");
    const p = ReceiveParams.safeParse(raw);
    if (!p.success) throw new ContractError("invalid", `tree.receive: ${p.error.issues[0]?.message ?? "bad params"}`);
    checkActFence(o.fence, p.data.fence, "tree.receive", from);
    // The receiver stamps who the call is for (review N2): a peer, for the session it names.
    const as: Caller = { kind: "peer", device: from, ...(p.data.session ? { sessionId: p.data.session } : {}) };
    return o.bulk.run(from, () => receiveHere(p.data, as));
  }));

  offs.push(t.onStream("tree.send", (stream, meta, from) => {
    void o.bulk.run(from, async () => {
      try {
        if (!o.mayCall(from)) throw new ContractError("refused", "this environment isn't paired with yours");
        const parsed = SendMeta.safeParse(meta);
        if (!parsed.success) throw new ContractError("invalid", "tree.send: bad params");
        const m = parsed.data;
        // The stream of a copy or move this computer began from these files (the session's call it keeps by session and
        // source path, `expectSource`): the holder takes it in the exception's window too.
        checkActFence(o.fence, m.fence, "tree.send", from, m.session !== undefined && sources.has(sourceKey(m.session, m.from)));
        if (o.deviceFor(m.from).device !== null) throw new ContractError("invalid", `${m.from} isn't on this environment`);
        const as: Caller = { kind: "peer", device: from, ...(m.session ? { sessionId: m.session } : {}) };
        const call: HolderCall = { as, actor: m.actor, level: m.level, ...(m.answer ? { answer: m.answer } : {}) };
        const src = await o.holder.realEntry(m.from, call, m.move ? "delete" : "read");
        if (!src.exists) throw new ContractError("not_found", `${m.from} doesn't exist`);
        await judgeEnd(o.holder, call, "source", m.move, m.from, m.to, o.holder.name, o.deviceFor(m.to).computer, ends);
        const entries = await walk(o.holder, src.real, call, m.move);
        const sendId = randomUUID();
        const here = !m.move || m.session === undefined ? undefined : sources.get(sourceKey(m.session, m.from));
        await send(stream, src.real, entries, sendId);
        // The wait for a receipt starts after the last piece, even on a slow link.
        if (m.move) {
          const timer = setTimeout(() => pending.delete(sendId), SENT_WAIT_MS);
          (timer as { unref?: () => void }).unref?.();
          pending.set(sendId, { device: from, real: src.real, entries, timer, ...(here === undefined ? {} : { here }) });
        }
        stream.end();
      } catch (e) {
        await refuseStream(stream, e);
      }
    }).catch((e: unknown) => refuseStream(stream, e));
  }));

  offs.push(t.handle("tree.judge", async (raw, from) => {
    if (!o.mayCall(from)) throw new ContractError("refused", "this environment isn't paired with yours");
    const p = JudgeParams.safeParse(raw);
    if (!p.success) throw new ContractError("invalid", `tree.judge: ${p.error.issues[0]?.message ?? "bad params"}`);
    checkActFence(o.fence, p.data.fence, "tree.judge", from);
    const as: Caller = { kind: "peer", device: from, ...(p.data.session ? { sessionId: p.data.session } : {}) };
    // No answer goes with it, so none is spent: allowed, refused, or a refusal that names this computer's card.
    const d = p.data;
    await judgeEnd(o.holder, { as, actor: d.actor, level: d.level, ahead: true, ...(d.asked === undefined ? {} : { asked: d.asked }) }, d.role, d.move, d.from, d.to, o.deviceFor(d.from).computer, o.deviceFor(d.to).computer, ends);
    return { ok: true };
  }));

  offs.push(t.handle("tree.sent", async (raw, from) => {
    if (!o.mayCall(from)) throw new ContractError("refused", "this environment isn't paired with yours");
    const p = SentParams.safeParse(raw);
    if (!p.success) throw new ContractError("invalid", `tree.sent: ${p.error.issues[0]?.message ?? "bad params"}`);
    // For a send this computer served that device (its id): the holder takes it in the exception's window too.
    checkActFence(o.fence, p.data.fence, "tree.sent", from, pending.get(p.data.sendId)?.device === from);
    const id = p.data.sendId;
    const s = pending.get(id);
    if (!s || s.device !== from) throw new ContractError("not_found", "this move is no longer waiting for confirmation");
    pending.delete(id);
    clearTimeout(s.timer);
    const r = await removeSent(s.real, s.entries, s.here === undefined ? undefined : removalCheck(s.here));
    o.holder.changedAt(s.real);
    return r;
  }));

  return {
    receiveHere,
    expectSource: (session, from, here) => {
      const k = sourceKey(session, from);
      sources.set(k, here);
      return () => { if (sources.get(k) === here) sources.delete(k); };
    },
    close: () => {
      for (const off of offs) off();
      for (const s of pending.values()) clearTimeout(s.timer);
      pending.clear();
    },
  };
}

/** The caller's side: asks the destination to take `from` straight from its holder. */
export async function transfer(o: {
  transport: LinkTransport;
  /** The destination's computer and device, or a null device when it is this computer. */
  destination: { computer: string; device: string | null };
  /** This computer's own `receiveHere`, for a destination here. */
  receiveHere: (p: ReceiveParams, as: Caller, here?: HereJudge) => Promise<TransferResult>;
  params: ReceiveParams;
  as: Caller;
  /** In-process only: this computer's judgement of a session's call (`here-judge.ts`). */
  here?: HereJudge;
}): Promise<TransferResult> {
  if (o.destination.device === null) return o.receiveHere(o.params, o.as, o.here);
  let link: Link;
  try {
    link = await o.transport.connect(o.destination.device);
  } catch (e) {
    throw offlineAs(o.destination.computer, e);
  }
  try {
    return await link.request<TransferResult>("tree.receive", o.params, { priority: "files" });
  } catch (e) {
    throw offlineAs(o.destination.computer, e);
  }
}

type End = { computer: string; device: string | null };

/** R1 for the direct path: asks every holder that will judge the operation as a peer whether it needs the user's
 *  answer, asks the user with each holder's card, then sends the call once with every answer. A holder that still
 *  asks (its reviewer changed its mind) is asked about once more. */
export async function transferAsking(o: {
  transport: LinkTransport;
  /** This computer's holder, for its own part when it is the source. */
  holder: LocalHolder;
  receiveHere: (p: ReceiveParams, as: Caller, here?: HereJudge) => Promise<TransferResult>;
  source: End;
  destination: End;
  params: ReceiveParams;
  as: Caller;
  /** What started the caller's turn, for the card (`AskContext`). */
  origin?: TurnOrigin;
  /** Run after the user's answer, before the operation goes with it (`AskContext.afterAnswer`). */
  afterAnswer?: () => Promise<void>;
  /** Told when the card goes up and comes down (`tree/judge.ts` `askWithNotice`). */
  cardNotice?: CardNotice;
  ask?: AnswerAsker;
  /** This computer's fencing token, on the `tree.judge` and `tree.receive` it asks. */
  fence?: ActFence;
  /** What the session's turn was asked, for each end's reviewer. */
  asked?: AskedOf;
  /** In-process only: this computer's judgement of a session's call (`here-judge.ts`). */
  here?: HereJudge;
  /** `serveTransfer`'s, for a session's move out of this computer. */
  expectSource?: (session: string, from: string, here: HereJudge) => Unsubscribe;
}): Promise<TransferResult> {
  // A copy's too, not only a move's: its source is told which stream is the one this session's call began here.
  const offSource = o.here !== undefined && o.params.session !== undefined && o.source.device === null && o.expectSource !== undefined
    ? o.expectSource(o.params.session, o.params.from, o.here) : undefined;
  try {
    return await transferAskingOnce(o);
  } finally {
    offSource?.();
  }
}

async function transferAskingOnce(o: Parameters<typeof transferAsking>[0]): Promise<TransferResult> {
  const p: ReceiveParams = { ...o.params, ...fenceParam(o.fence) };
  const askCtx = { as: o.as, ...(o.origin === undefined ? {} : { origin: o.origin }), ...(o.afterAnswer === undefined ? {} : { afterAnswer: o.afterAnswer }), ...(o.cardNotice === undefined ? {} : { cardNotice: o.cardNotice }) };
  // One card for the whole operation, whichever holders ask: the same signed answer goes to both.
  const put = (answer: SignedCardAnswer) => {
    p.answer = answer;
  };
  if (o.ask && !p.answer) {
    const parts: { role: "source" | "destination"; end: End }[] = [];
    // The destination judges the call as a peer's unless it is this computer; the source judges the destination's
    // stream as a peer's whenever the two differ.
    if (o.destination.device !== null) parts.push({ role: "destination", end: o.destination });
    if (o.source.computer !== o.destination.computer) parts.push({ role: "source", end: o.source });
    let need: NeedsAnswer | null = null;
    for (const { role, end } of parts) {
      const n = await judgeAt(o, role, end, p).then(() => null, (e: unknown) => {
        const got = answerNeeded(e);
        if (!got) throw e; // a holder that refuses outright (read-only) refuses the whole operation
        return got;
      });
      need ??= n;
    }
    if (need) {
      const answer = await askWithNotice(o.ask, need, askCtx);
      if (!answer) throw new ContractError("refused", "The transfer was refused because the person didn't approve it.");
      await askCtx.afterAnswer?.();
      put(answer);
    }
  }
  for (let attempt = 0; ; attempt++) {
    try {
      return await transfer({ transport: o.transport, destination: o.destination, receiveHere: o.receiveHere, params: p, as: o.as, ...(o.here === undefined ? {} : { here: o.here }) });
    } catch (e) {
      const need = answerNeeded(e);
      if (!need || !o.ask || attempt >= 1) throw e;
      const answer = await askWithNotice(o.ask, need, askCtx);
      if (!answer) throw e;
      await askCtx.afterAnswer?.();
      put(answer);
    }
  }
}

/** One holder's answer to `tree.judge`, here or over the link. */
async function judgeAt(o: { transport: LinkTransport; holder: LocalHolder; source: End; destination: End; as: Caller; asked?: AskedOf }, role: "source" | "destination", end: End, p: ReceiveParams): Promise<void> {
  if (end.device === null) {
    // This computer as the source: it will judge the destination's stream as that computer's peer call.
    const as: Caller = { kind: "peer", device: o.destination.device ?? "", ...(p.session ? { sessionId: p.session } : {}) };
    await judgeEnd(o.holder, { as, actor: p.actor, level: p.level, ahead: true, ...askedParam(o.asked, o.as) }, role, p.move, p.from, p.to, o.source.computer, o.destination.computer, heldBy([o.holder], o.destination.computer));
    return;
  }
  let link: Link;
  try {
    link = await o.transport.connect(end.device);
  } catch (e) {
    throw offlineAs(end.computer, e);
  }
  try {
    await link.request("tree.judge", { from: p.from, to: p.to, move: p.move, role, actor: p.actor, level: p.level, ...(p.session ? { session: p.session } : {}), ...(p.fence ? { fence: p.fence } : {}), ...askedParam(o.asked, o.as) });
  } catch (e) {
    throw offlineAs(end.computer, e);
  }
}

/** A session's removal of one path here, judged again now (its level read again): undefined when it may go, else why
 *  it stops (what already landed on the other computer stays there, and the source stays here). */
function removalCheck(here: HereJudge): (path: string) => Promise<string | undefined> {
  return async (path) => {
    try {
      await here.judge({ effect: "delete", paths: [path], top: false });
      return undefined;
    } catch (e) {
      return `the rest wasn't removed here (${e instanceof Error ? e.message : String(e)}); what already arrived stays there, and the source stays here`;
    }
  };
}
