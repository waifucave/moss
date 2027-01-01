// The engine holds each lock for one plugin and one picked writable folder.
// Project content still travels through the ordinary pieced writer.
import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, link, lstat, open, readFile, readlink, rename, unlink } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { processStartTime } from "../platform/win-acl";
import { uptime } from "node:os";
import { basename, join, dirname, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { ContractError } from "../contracts/common";
import { machineName } from "../platform/machine-name";
import { replaceUnchanged, revision } from "../files-pieced/revision";
import { inUseSaid, whileHeld, type HeldIo } from "../files-pieced/held";
interface Grants {
  environment?(): string;
  resolve(plugin: string, ref: string, access: "read" | "write"): { path: string; grant: { path: string; kind: string } };
}

// Flush the directory entry after the file data. On Windows a directory
// handle cannot be flushed: flush the published file, or the remaining
// transaction file after an unlink, using a writable handle.
// NTFS logs renames in order. Flush each published file before the next step.
async function flushName(path: string, remaining?: string) {
  const windows = process.platform === "win32";
  const flushed = windows ? remaining ?? path : dirname(path);
  // A file just put in its place is looked at by others at once: that is no failed save.
  const file = await whileHeld(flushed, () => open(flushed, windows ? "r+" : "r"), { doing: "folder save: flushing" });
  try {
    await file.sync();
  } catch (e) {
    if (windows || !["EINVAL", "ENOTSUP", "EOPNOTSUPP"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
  } finally { await file.close(); }
}

async function flushMember(root: string, path: string, remaining?: string) {
  await flushName(path, remaining);
  if (process.platform !== "win32") {
    for (let dir = dirname(path); dir !== root && dir.startsWith(root + sep); dir = dirname(dir))
      await flushName(dir);
  }
}

// One ordering point per committed name, with the same barriers for recovery.
export const saveIO = { flushMember, rename };
export async function verifyMember(path: string, expected: unknown) {
  if (expected !== null && !digest(expected)) throw refused();
  const actual = await heldId(path) === undefined ? null : await fileHash(path);
  if (actual !== expected) throw conflict();
}

const refused = () => new ContractError("refused", "This file is not part of the active folder save.");
const conflict = () => new ContractError("conflict", "A file changed during the folder save.");
type Held = { path: string; id: string; token: string };
type RecordState = { id: string; hash: string; removals: Map<string, string>; previous: Map<string, string | null> };
type Save = Held & { plugin: string; root: string; journal: string; record?: RecordState; tail: Promise<unknown> };

const code = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;
// The session identifier stays the same when the wall clock changes.
let sessionId: Promise<string | undefined> | undefined;
async function bootSession(): Promise<string | undefined> {
  try {
    let value: string;
    if (process.platform === "linux") value = await readFile("/proc/sys/kernel/random/boot_id", "utf8");
    else if (process.platform === "darwin") value = (await promisify(execFile)("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], { timeout: 3000 })).stdout;
    else return;
    return /^[a-f0-9-]{36}$/i.test(value.trim()) ? value.trim().toLowerCase() : undefined;
  } catch { return; }
}

// Field 22 counts ticks since boot. The command in parentheses can contain spaces.
async function startTicks(pid: number): Promise<string | undefined> {
  if (process.platform !== "linux") return;
  try {
    const stat = await readFile("/proc/" + pid + "/stat", "utf8");
    const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(" ")[19];
    return ticks && /^\d+$/.test(ticks) ? ticks : undefined;
  } catch { return; }
}

const identity = async () => ({
  bootId: await (sessionId ??= bootSession()), startTicks: await startTicks(process.pid),
  hostname: machineName(), pid: process.pid, started: performance.timeOrigin, boot: Date.now() - uptime() * 1000,
  pidNamespace: process.platform === "linux" ? await readlink("/proc/self/ns/pid").catch(() => undefined) : undefined,
});

async function heldId(path: string): Promise<string | undefined> {
  try {
    const s = await lstat(path, { bigint: true });
    return [s.dev, s.ino, s.mtimeNs, s.size].join("/");
  } catch (e) { if (code(e) === "ENOENT") return undefined; throw e; }
}

// An unknown writer may still be saving, even if its process number is unused here.
async function abandoned(read: () => Promise<string>, local: Awaited<ReturnType<typeof identity>>): Promise<boolean> {
  try {
    const owner = JSON.parse(await read());
    if (owner?.hostname !== local.hostname || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 ||
        !Number.isFinite(owner.started) || !Number.isFinite(owner.boot)) return false;
    if (owner.pidNamespace !== local.pidNamespace || (process.platform === "linux" && !local.pidNamespace)) return false;
    if (owner.pid > 0x7fffffff) return false;
    try { process.kill(owner.pid, 0); } catch (e) { return code(e) === "ESRCH"; }
    if (typeof owner.bootId === "string" && local.bootId && /^[a-f0-9-]{36}$/i.test(owner.bootId) && owner.bootId.toLowerCase() !== local.bootId) return true;
    if (owner.pid === local.pid) return owner.started !== local.started;
    if (process.platform === "linux" && typeof owner.startTicks === "string") {
      const current = await startTicks(owner.pid);
      return current !== undefined && owner.startTicks !== current;
    }
    if (process.platform === "win32") {
      const time = processStartTime(owner.pid);
      if (time === null) return true;
      if (time !== undefined) return Number(BigInt(time) / 10000n - 11644473600000n) > owner.started + 2000;
    }
  } catch { /* Leave an unreadable lock in place. */ }
  return false;
}

async function claim(token: string, root: string, name: string, path: string): Promise<Held | undefined> {
  const tmp = join(root, `.${name}-${randomUUID()}.tmp`);
  const local = await identity();
  const file = await open(tmp, "wx");
  try {
    try {
      local.boot = (await file.stat()).mtimeMs - uptime() * 1000;
      await file.writeFile(JSON.stringify(local));
      await file.sync();
    } finally { await file.close(); }
    const take = async (source = tmp) => {
      try { await link(source, path); } catch (e) {
        if (!["EPERM", "ENOTSUP", "EXDEV", "EMLINK", "ENOSYS", "EOPNOTSUPP"].includes(code(e) ?? "")) throw e;
        await copyFile(source, path, constants.COPYFILE_EXCL);
      }
    };
    try { await take(); } catch (e) {
      if (code(e) !== "EEXIST") throw e;
      const previous = await heldId(path);
      const stat = await lstat(path);
      if (!previous || !stat.isFile() || stat.size > 1024 ||
          !await abandoned(() => readFile(path, "utf8"), local) || await heldId(path) !== previous) return undefined;
      const aside = join(root, `.${name}-${randomUUID()}.tmp`);
      try { await saveIO.rename(path, aside); } catch (move) { if (code(move) === "ENOENT") return undefined; throw move; }
      if (await heldId(aside) !== previous) {
        // A different writer got here first. Never unlink its live name or replace a later claim.
        await take(aside).then(() => unlink(aside)).catch(() => {});
        return undefined;
      }
      await unlink(aside);
      try { await take(); } catch (again) { if (code(again) === "EEXIST") return undefined; throw again; }
    }
    const id = await heldId(path);
    if (!id) throw new Error("The project lock disappeared.");
    try { await saveIO.flushMember(root, path); }
    catch (error) { if (await heldId(path) === id) await unlink(path); throw error; }
    return { token, path, id };
  } finally { await unlink(tmp).catch(() => {}); }
}

async function busy(path: string) {
  try {
    const s = await lstat(path);
    return !s.isFile() || s.size > 1024 || !await abandoned(() => readFile(path, "utf8"), await identity());
  } catch (e) { if (code(e) === "ENOENT") return false; throw e; }
}

const digest = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
/** Closed again when it answers: a stream closes its file a moment after its end, and on Windows an open file can't be replaced. */
async function fileHash(path: string) {
  const h = createHash("sha256"), file = await open(path, "r");
  try {
    const piece = Buffer.allocUnsafe(1024 ** 2);
    for (let n: number; (n = (await file.read(piece, 0, piece.length, null)).bytesRead) > 0;) h.update(piece.subarray(0, n));
  } finally { await file.close(); }
  return h.digest("hex");
}

// Validate the record on disk, never a list of names supplied with a removal.
// Large version-one records carry a single change per line.
async function recordAt(path: string, id: string, hash: string): Promise<RecordState> {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > 1024 ** 3) throw refused();
  const removals = new Map<string, string>(), previous = new Map<string, string | null>();
  const change = (c: { path?: unknown; oldHash?: unknown; newHash?: unknown; text?: unknown }) => {
    if (!c || typeof c.path !== "string" || previous.has(c.path) || previous.size >= 100010) throw refused();
    if (c.oldHash !== null && !digest(c.oldHash)) throw refused();
    previous.set(c.path, c.oldHash);
    if (c.text === null && c.newHash === null && digest(c.oldHash)) removals.set(c.path, c.oldHash);
    else if (typeof c.text !== "string" || !digest(c.newHash)) throw refused();
  };
  if (stat.size <= 256 * 1024 ** 2) {
    const bytes = await readFile(path);
    if (createHash("sha256").update(bytes).digest("hex") !== hash) throw conflict();
    const record = JSON.parse(bytes.toString("utf8"));
    if (record?.version !== 1 || !Array.isArray(record.files)) throw refused();
    for (const c of record.files) change(c);
  } else {
    const h = createHash("sha256");
    let header = false, chunks: Buffer[] = [], length = 0;
    for await (const chunk of createReadStream(path)) {
      h.update(chunk);
      for (let at = 0; at < chunk.length;) {
        const end = chunk.indexOf(10, at), part = chunk.subarray(at, end < 0 ? chunk.length : end);
        length += part.length;
        if (length > 128 * 1024 ** 2 + 4096) throw refused();
        chunks.push(part);
        if (end < 0) break;
        const line = Buffer.concat(chunks).toString("utf8");
        chunks = [];
        length = 0;
        if (!header) {
          if (line !== '{"version":1,"files":[') throw refused();
          header = true;
        } else {
          if ((previous.size > 0) !== line.startsWith(",")) throw refused();
          change(JSON.parse(previous.size ? line.slice(1) : line));
        }
        at = end + 1;
      }
    }
    const last = Buffer.concat(chunks).toString("utf8"), prefix = '],"unchanged":';
    if (!header || !last.startsWith(prefix) || !last.endsWith("}") || !JSON.parse(last.slice(prefix.length, -1))) throw refused();
    if (h.digest("hex") !== hash) throw conflict();
  }
  if (await revision(path) !== id) throw conflict();
  return { id, hash, removals, previous };
}

export class FolderSaves {
  private readonly held = new Map<string, Save>();
  private readonly pending = new Set<{ plugin: string; stopped: boolean }>();
  constructor(private readonly grants: Grants, private readonly io: Partial<HeldIo> = {}) {}

  private folder(plugin: string, token: string, read = false): string {
    if (token.includes("/")) throw refused();
    const { path, grant } = this.grants.resolve(plugin, token, read ? "read" : "write");
    if (grant.kind !== "folder" || path !== grant.path) throw refused();
    return path;
  }

  private target(plugin: string, token: string, root: string, member: string, read = false): string {
    if (!member || /[\\:\0]/.test(member) || member.split("/").some(n => !n || n === "." || n === "..")) throw refused();
    const { path } = this.grants.resolve(plugin, token + "/" + member, read ? "read" : "write");
    const wanted = join(root, member);
    if (path !== wanted && (process.platform === "linux" || path.normalize("NFC").toLowerCase() !== wanted.normalize("NFC").toLowerCase())) throw refused();
    return path;
  }

  private serial<T>(s: Save, task: () => Promise<T>): Promise<T> {
    const next = s.tail.then(task, task);
    s.tail = next.catch(() => {});
    return next;
  }

  private release(handle: string, s: Save) {
    this.held.delete(handle);
    return this.serial(s, async () => {
      if (await heldId(s.path) === s.id) {
        await unlink(s.path);
        if (process.platform !== "win32") await saveIO.flushMember(s.root, s.path);
      }
    });
  }

  async stop(plugin: string): Promise<void> {
    for (const p of this.pending) if (p.plugin === plugin) p.stopped = true;
    const releases = [];
    for (const [handle, s] of this.held) if (s.plugin === plugin) releases.push(this.release(handle, s));
    await Promise.allSettled(releases);
  }

  async use<T>(plugin: string, ref: string, handle: string, task: () => Promise<T>): Promise<T> {
    const s = this.held.get(handle);
    if (!s || s.plugin !== plugin || !ref.startsWith(s.token + "/")) throw refused();
    return this.serial(s, async () => {
      const member = ref.slice(s.token.length + 1);
      const path = this.target(plugin, s.token, s.root, member);
      if (path === s.path || await heldId(s.path) !== s.id) throw refused();
      return task();
    });
  }

  async run(plugin: string, token: string, op: Record<string, unknown>): Promise<{ handle?: string; busy?: boolean; linked?: string }> {
    if (op.action === "inspect") {
      const root = this.folder(plugin, token, true);
      if (!Array.isArray(op.members) || op.members.length > 256) throw refused();
      for (const name of op.members) {
        if (typeof name !== "string") throw refused();
        const file = this.target(plugin, token, root, name, true);
        const info = await lstat(file);
        if (info.isSymbolicLink() || (info.isFile() && info.nlink > 1)) return { linked: name };
      }
      return {};
    }
    if (op.action === "begin" || op.action === "status") {
      const read = op.action === "status", root = this.folder(plugin, token, read);
      if (typeof op.name !== "string" || !/^[a-z][a-z0-9-]{0,62}$/.test(op.name)) throw refused();
      const stem = "." + op.name + "-save", journal = stem + ".json";
      const path = this.target(plugin, token, root, stem + ".lock", read);
      if (read) return { busy: await busy(path) };
      this.target(plugin, token, root, journal);
      const pending = { plugin, stopped: false };
      this.pending.add(pending);
      try {
        const lock = await claim(token, root, op.name, path);
        if (!lock) return { busy: true };
        const handle = randomUUID();
        const s: Save = { ...lock, root, journal, plugin, tail: Promise.resolve() };
        this.held.set(handle, s);
        if (pending.stopped) { await this.release(handle, s); throw refused(); }
        return { handle };
      } finally { this.pending.delete(pending); }
    }

    const handle = op.handle;
    if (typeof handle !== "string") throw refused();
    const s = this.held.get(handle);
    if (!s || s.plugin !== plugin || s.token !== token) throw refused();
    if (op.action === "release") { await this.release(handle, s); return {}; }
    const preserve = op.action === "preserve";
    const hash = op.journalHash, finish = op.action === "finish" || preserve;
    if (!digest(hash) || (!finish && op.action !== "remove")) throw refused();
    const name = finish ? s.journal : op.member;
    if (typeof name !== "string" || (!finish && name === s.journal)) throw refused();
    return this.use(plugin, token + "/" + name, handle, async () => {
      const journal = this.target(plugin, token, s.root, s.journal);
      const id = await revision(journal);
      if (!s.record || s.record.id !== id || s.record.hash !== hash) s.record = await recordAt(journal, id, hash);
      if (preserve) {
        // A journal contains no bytes for undoing a replacement that already landed.
        for (const [member, oldHash] of s.record.previous)
          await verifyMember(this.target(plugin, token, s.root, member), oldHash);
      }
      const file = this.target(plugin, token, s.root, name);
      const before = finish ? id : await revision(file);
      if (!finish) {
        const expected = s.record.removals.get(name);
        if (!expected || !(await lstat(file)).isFile()) throw refused();
        if (await fileHash(file) !== expected) throw conflict();
      }
      await replaceUnchanged(file, before, async (still) => {
        const ours = async () => {
          if (await revision(journal) !== id || await heldId(s.path) !== s.id) throw conflict();
          if (this.target(plugin, token, s.root, name) !== file) throw refused();
        };
        await ours();
        const waiting = (doing: string) => ({ doing, io: this.io, again: async () => { await ours(); await still(); } });
        if (preserve) {
          const saved = this.target(plugin, token, s.root, s.journal.slice(0, -5) + "-" + randomUUID() + ".ignored");
          await whileHeld(journal, () => saveIO.rename(journal, saved), waiting("folder save: renaming"));
          await saveIO.flushMember(s.root, saved);
        } else {
          await whileHeld(file, () => unlink(file), waiting("folder save: removing"));
          await saveIO.flushMember(s.root, file, finish ? s.path : journal);
        }
      }).catch((e: unknown) => { throw inUseSaid(e, basename(file), this.grants.environment?.() ?? "this environment"); });
      return {};
    });
  }
}
