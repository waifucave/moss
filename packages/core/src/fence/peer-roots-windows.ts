// Windows: the grant a peer's folder keeps, and the folders MOSS couldn't check (lane PW, docs/windows-peer-folder.md §3b,
// §4). The Windows fence makes every write root a PERSISTENT root (`acl grant --persistent`: its entries outlive the
// command, so a root's first grant walks its tree once rather than at every command), so a folder another computer's
// command was given stays granted after the call. This keeps the record that lets it be taken back:
//
//  * `<mossHome>/run/peer-roots.json` holds one entry per peer-only root (a folder that wasn't a persistent root before
//    the peer's first call: its path, identity, the computer, the first and last call, `wasRoot`), written BEFORE the
//    grant, removed after the forget (`srt-win acl forget <root>`) succeeds. A folder that already was a root (a local
//    session's, in `user status` at its first call, or granted by a local session since) is `wasRoot: true` and never
//    forgotten.
//  * A peer-only root is forgotten after 10 minutes with no call to it, when the engine stops, or at the next start
//    after a crash (before any command), never while a command in flight opens it (`openedInFlight`), and never while a
//    peer call to it runs (one queue per folder). A forget that fails stays recorded and is tried again.
//  * The unchecked list (§3, §3b): a folder whose after-walk couldn't check or move something. No later peer call gets
//    it until the person has looked; only the person clears it (`clearUnchecked`). A record that can't be read counts
//    every folder as unchecked: it fails closed.
//
// The residual (the design's §4): another MOSS home of the same Windows user, granting the same folder, loses write access
// there for the rest of a command that is running at that moment; its next command grants the folder again.
import { randomBytes } from "node:crypto";
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, win32 } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { pathWithin } from "./fold";
import { USER_STATUS_ARGS } from "./win-sandbox";

/** How long a peer-only root stays granted with no call to it. */
export const PEER_ROOT_IDLE_MS = 10 * 60_000;
/** How long the engine's stop waits for the forgets (what is left is forgotten at the next start). */
export const PEER_ROOT_STOP_WAIT_MS = 60_000;

export interface PeerRootRecord {
  readonly path: string;
  readonly id: string;
  readonly computer: string;
  readonly first: number;
  readonly last: number;
  readonly wasRoot: boolean;
}
export interface UncheckedRecord { readonly path: string; readonly why: string; readonly at: number }
interface Shape { version: 1; roots: PeerRootRecord[]; unchecked: UncheckedRecord[] }

type Exec = (argv: readonly string[], o?: { timeoutMs?: number }) => Promise<{ code: number; stdout: string; stderr: string }>;

export interface PeerRootsOptions {
  readonly mossHome: string;
  /** The pinned launcher (`srt-win`), run by its path with argv, never through a shell. */
  readonly launcher: string;
  readonly exec: Exec;
  readonly now?: () => number;
  readonly idleMs?: number;
  /** The folders a command in flight opens, every spawner of this process (win-fenced.ts `openedInFlight`). */
  readonly inFlight?: () => readonly string[];
  /** Resolves once the engine's start duties are done (win-fenced.ts `startDutiesDone`): `acl forget` takes srt-win's lock, whose crash
   *  recovery lifts a dead holder's stamps for every account, so no forget runs before the start reap has answered. Bounded by its own limit. */
  readonly afterStartDuties?: () => Promise<void>;
  readonly log?: (line: string) => void;
}

const fold = (p: string) => win32.normalize(p).replace(/[\\/]+$/, "").toLowerCase();
const same = (a: string, b: string) => fold(a) === fold(b);

/** The persistent roots srt-win lists for this user (win-fenced.ts's `parsePersistentRoots`, kept here to need no
 *  import of the spawner's module state): null when the output isn't that shape. */
function persistentRoots(stdout: string): string[] | null {
  try {
    const g = (JSON.parse(stdout) as { persistent_grants?: { roots?: unknown; pending?: unknown } }).persistent_grants;
    const ok = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
    if (g === undefined || !ok(g.roots) || (g.pending !== undefined && !ok(g.pending))) return null;
    return [...g.roots, ...(g.pending ?? [])].map((x) => x.replace(/^\\\\\?\\/, ""));
  } catch { return null; }
}

/** The forget's own words: done when it exited 0 and named every root removed or absent. */
export function forgetDone(r: { code: number; stdout: string }, path: string): boolean {
  if (r.code !== 0) return false;
  try {
    const out = JSON.parse(r.stdout) as { path?: unknown; status?: unknown }[];
    return Array.isArray(out) && out.length > 0 && out.every((e) => e.status === "removed" || e.status === "absent") && out.some((e) => typeof e.path === "string" && same(e.path.replace(/^\\\\\?\\/, ""), path));
  } catch { return false; }
}

export class PeerRoots {
  readonly #o: PeerRootsOptions;
  readonly #file: string;
  readonly #queues = new Map<string, Promise<unknown>>();
  #timer: ReturnType<typeof setInterval> | undefined;
  #started: Promise<void> | undefined;
  #stopped = false;
  /** The folders put on the unchecked list in this engine run: they hold even when the record can't be written (or read). */
  readonly #unchecked = new Map<string, UncheckedRecord>();

  constructor(o: PeerRootsOptions) {
    this.#o = o;
    this.#file = join(o.mossHome, "run", "peer-roots.json");
  }

  #now(): number { return (this.#o.now ?? Date.now)(); }

  /** The record, or null when it is there and can't be read (then every folder counts as unchecked). */
  #read(): Shape | null {
    let text: string;
    try {
      const st = lstatSync(this.#file);
      if (!st.isFile() || st.size > 4_000_000) return null;
      text = readFileSync(this.#file, "utf8");
    } catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT" ? { version: 1, roots: [], unchecked: [] } : null; }
    try {
      const j = JSON.parse(text) as Partial<Shape>;
      if (j.version !== 1 || !Array.isArray(j.roots) || !Array.isArray(j.unchecked)) return null;
      return { version: 1, roots: j.roots.filter((r) => typeof r?.path === "string"), unchecked: j.unchecked.filter((u) => typeof u?.path === "string") };
    } catch { return null; }
  }

  /** Writes the record whole (a temporary name, then a rename): false when it can't. */
  #write(s: Shape): boolean {
    const tmp = `${this.#file}.${randomBytes(6).toString("hex")}.tmp`;
    try { writeFileSync(tmp, `${JSON.stringify(s, null, 1)}\n`, { flag: "wx" }); renameSync(tmp, this.#file); return true; } catch {
      try { rmSync(tmp, { force: true }); } catch { /* gone */ }
      return false;
    }
  }

  /** One queue per folder: a peer call and a forget of the same folder never overlap. */
  withFolder<T>(folder: string, fn: () => Promise<T>): Promise<T> {
    const k = fold(folder);
    const next = (this.#queues.get(k) ?? Promise.resolve()).then(fn, fn);
    const held = next.catch(() => {});
    this.#queues.set(k, held);
    void held.then(() => { if (this.#queues.get(k) === held) this.#queues.delete(k); });
    return next;
  }

  /** Why a peer call gets no folder here because of the unchecked list, or undefined. */
  uncheckedWhy(folder: string): string | undefined {
    const s = this.#read();
    if (s === null) return `the record of the folders MOSS couldn't check (${this.#file}) can't be read`;
    const hit = [...this.#unchecked.values(), ...s.unchecked].find((u) => pathWithin(folder, u.path, "windows") || pathWithin(u.path, folder, "windows"));
    return hit === undefined ? undefined : `a command from another environment left more in ${hit.path} than MOSS could check (${hit.why}); the person here has to look at it first, then clear it with \`moss device folders clear\``;
  }

  /** Puts `folder` on the unchecked list (with the first reason): in this engine run at once, and in the record. A record
   *  that can't be read is never overwritten (that would drop the folders on it and the roots still to forget); a write
   *  that fails leaves the folder held for this engine run, and says so in the log. */
  markUnchecked(folder: string, why: string): void {
    const rec: UncheckedRecord = { path: folder, why: why.slice(0, 300), at: this.#now() };
    if (![...this.#unchecked.values()].some((u) => same(u.path, folder))) this.#unchecked.set(fold(folder), rec);
    const s = this.#read();
    if (s === null) { this.#o.log?.(`[peer-folder] ${folder} is unchecked for this engine run only: ${this.#file} can't be read, and is left as it is`); return; }
    if (s.unchecked.some((u) => same(u.path, folder))) return;
    s.unchecked.push(rec);
    if (!this.#write(s)) this.#o.log?.(`[peer-folder] ${folder} is unchecked for this engine run only: ${this.#file} can't be written`);
  }

  /** The unchecked folders, the record's and this engine run's (`moss computer folders`); null when the record can't be read. */
  unchecked(): readonly UncheckedRecord[] | null {
    const s = this.#read();
    if (s === null) return null;
    const out = [...s.unchecked];
    for (const u of this.#unchecked.values()) if (!out.some((x) => same(x.path, u.path))) out.push(u);
    return out;
  }

  /** The person has looked: `folder` leaves the unchecked list. */
  clearUnchecked(folder: string): boolean {
    const s = this.#read();
    if (s === null) return false;
    const had = s.unchecked.some((u) => same(u.path, folder)) || this.#unchecked.has(fold(folder));
    if (!had) return false;
    s.unchecked = s.unchecked.filter((u) => !same(u.path, folder));
    if (!this.#write(s)) return false;
    this.#unchecked.delete(fold(folder));
    return true;
  }

  /** Before the grant of a peer's call to `folder`: its record, made at its first call (`wasRoot` from srt-win's own list
   *  of this user's persistent roots now), its last call kept fresh. Why the call gets no folder, or undefined. */
  async noteCall(folder: string, id: string, computer: string): Promise<string | undefined> {
    await this.start();
    const s = this.#read();
    if (s === null) return `the record of the folders other environments' commands were given (${this.#file}) can't be read`;
    const at = this.#now();
    const had = s.roots.find((r) => same(r.path, folder));
    if (had !== undefined) {
      s.roots = s.roots.map((r) => (r === had ? { ...r, id, last: at, computer } : r));
    } else {
      const st = await this.#o.exec([this.#o.launcher, ...USER_STATUS_ARGS], { timeoutMs: 30_000 });
      const roots = st.code === 0 ? persistentRoots(st.stdout) : null;
      if (roots === null) return "the sandbox's list of folders it already opened (srt-win user status) couldn't be read";
      s.roots.push({ path: folder, id, computer, first: at, last: at, wasRoot: roots.some((r) => same(r, folder)) });
    }
    if (!this.#write(s)) return `the record of the folders other environments' commands were given (${this.#file}) can't be written`;
    this.#arm();
    return undefined;
  }

  /** A command of a LOCAL caller granted `roots` (win-fenced.ts `rootGrantListeners`): a recorded peer-only root among them
   *  is now that session's root too, and is never forgotten. */
  noteGrant(roots: readonly string[], caller: Caller): void {
    if (caller.kind === "peer") return;
    const s = this.#read();
    if (s === null) return;
    let changed = false;
    s.roots = s.roots.map((r) => (!r.wasRoot && roots.some((x) => same(x, r.path)) ? (changed = true, { ...r, wasRoot: true }) : r));
    if (changed) this.#write(s);
  }

  /** The recorded roots (tests, and the log). */
  roots(): readonly PeerRootRecord[] { return this.#read()?.roots ?? []; }

  /** Forgets one peer-only root now (in its folder's queue), unless a command in flight opens it. */
  async forget(path: string, o: { idleBefore?: number } = {}): Promise<boolean> {
    return this.withFolder(path, async () => {
      const s = this.#read();
      const rec = s?.roots.find((r) => same(r.path, path));
      if (s === null || rec === undefined) return false;
      // An idle forget looks at the last call again in the folder's queue: a call that ran meanwhile keeps it.
      if (o.idleBefore !== undefined && !rec.wasRoot && rec.last > o.idleBefore) return false;
      if (rec.wasRoot) { s.roots = s.roots.filter((r) => r !== rec); this.#write(s); return true; }
      if ((this.#o.inFlight?.() ?? []).some((p) => pathWithin(p, path, "windows") || pathWithin(path, p, "windows"))) return false;
      await this.#o.afterStartDuties?.();
      const r = await this.#o.exec([this.#o.launcher, "acl", "forget", "--json", path], { timeoutMs: 600_000 });
      if (!forgetDone(r, path)) {
        this.#o.log?.(`[peer-folder] the grant on ${path} couldn't be taken back yet (srt-win acl forget exited ${r.code}); tried again later`);
        return false;
      }
      const now = this.#read();
      if (now !== null) { now.roots = now.roots.filter((x) => !same(x.path, path)); this.#write(now); }
      this.#o.log?.(`[peer-folder] the grant another environment's commands had on ${path} was taken back`);
      return true;
    });
  }

  /** The forgets due now: every peer-only root idle for `idleMs` (or every one, at the engine's stop). */
  async tick(all = false): Promise<void> {
    const idle = this.#o.idleMs ?? PEER_ROOT_IDLE_MS;
    const at = this.#now();
    for (const r of this.roots()) if (r.wasRoot || all || at - r.last >= idle) await this.forget(r.path, all ? {} : { idleBefore: at - idle });
  }

  /** At the engine's start, before any peer call: a root recorded by an engine that stopped without its forgets (a
   *  crash) and still a persistent root is forgotten; one no longer a root leaves the record. Once per instance. */
  start(): Promise<void> {
    this.#started ??= (async () => {
      const s = this.#read();
      if (s === null || s.roots.length === 0) return;
      const st = await this.#o.exec([this.#o.launcher, ...USER_STATUS_ARGS], { timeoutMs: 30_000 });
      const live = st.code === 0 ? persistentRoots(st.stdout) : null;
      for (const r of s.roots) {
        if (live !== null && !live.some((x) => same(x, r.path))) {
          const now = this.#read();
          if (now !== null) { now.roots = now.roots.filter((x) => !same(x.path, r.path)); this.#write(now); }
          this.#o.log?.(`[peer-folder] the grant another environment's commands had on ${r.path} was gone already at this start`);
          continue;
        }
        await this.forget(r.path);
      }
      this.#arm();
    })();
    return this.#started;
  }

  /** The idle check, once a minute while a peer-only root is recorded (never keeping the process up). */
  #arm(): void {
    if (this.#timer !== undefined || this.#stopped) return;
    this.#timer = setInterval(() => { void this.tick().then(() => { if (this.roots().length === 0) this.#disarm(); }); }, 60_000);
    (this.#timer as { unref?: () => void }).unref?.();
  }
  #disarm(): void { if (this.#timer !== undefined) { clearInterval(this.#timer); this.#timer = undefined; } }

  /** At the engine's stop: every peer-only root forgotten, waiting at most `waitMs`; what is left is the next start's. */
  async stop(waitMs = PEER_ROOT_STOP_WAIT_MS): Promise<void> {
    this.#stopped = true;
    this.#disarm();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.tick(true), new Promise<void>((done) => { timer = setTimeout(done, waitMs); })]);
    if (timer !== undefined) clearTimeout(timer);
  }
}
