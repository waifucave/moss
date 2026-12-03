// A bot's own socket disk on a Mac: a small private disk image per bot, attached by the engine, for the socket files its own tools make (a browser, tmux,
// a build helper). The runtime's Unix-socket rule on macOS (`SandboxSettings.unixSocketRoots`) keeps a command from sockets it cannot MOVE; the one place a
// command may move a socket into is its own volume's root, and nothing of the person's (Docker's, a key agent's, 1Password's) can get onto that volume.
// What this file does: make and attach the image lazily with a stated budget, keep the engine's records, watch the mount while commands use it, stop them when
// it goes, and take it away with the bot. All the disk calls go through `DiskOps` (hdiutil.ts is the real one, and runs only on a GitHub-hosted runner or behind
// the switch; the rows here use a fake). The switch is OFF: nothing in the product constructs this unless `MOSS_SOCKET_DISK=1` (daemon wiring).
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { diskPaths, disksFolder, socketsFolder } from "./paths";

/** An image's size: sparse, so only what is written takes room (the spike: ~8 MB on disk for a 16 MB image). */
export const DISK_SIZE_MB = 32;
/** The most a bot's first socket command waits for its disk (create, attach and the checks), then it falls back to the approval card with the reason. */
export const ATTACH_BUDGET_MS = 15_000;
/** The most disks one engine keeps (60 attached at once worked in the spike); another bot's first command falls back to the card. */
export const MAX_DISKS = 32;
/** How often a mount used by a running command is looked at. */
export const WATCH_MS = 1_000;

/** A disk call that failed; `transient` is the "Resource temporarily unavailable" kind that a loaded runner gives and a retry clears. */
export class DiskError extends Error {
  constructor(message: string, readonly transient: boolean) { super(message); }
}

export interface DiskOps {
  /** Whether the engine is in the person's GUI session (an attach was proven there and from a shell, not from an SSH-only or locked session). */
  guiSession(): Promise<boolean>;
  /** Makes the sparse, journaled, case-insensitive HFS+ image at exactly `image`. */
  create(image: string, sizeMb: number, volname: string): Promise<void>;
  /** Attaches it at `mountPoint`: not shown in Finder, owners enforced, no prompt. */
  attach(image: string, mountPoint: string): Promise<void>;
  detach(mountPoint: string, force: boolean): Promise<void>;
  /** Every attached disk image: its file and where it is mounted. */
  attached(): Promise<{ image: string; mountPoint: string }[]>;
}

export interface Measure { bot: string; created: boolean; createMs: number; attachMs: number; attempts: number; totalMs: number }

export interface SocketDiskDeps {
  home: string;
  ops: DiskOps;
  /** Whether `path` is the root of a volume of its own (its device is not its parent's). Default: stat. */
  isVolumeRoot?: (path: string) => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Timers for the watch; default setInterval. */
  every?: (fn: () => void, ms: number) => () => void;
  log?: (line: string) => void;
  /** Said once to the bot when its disk went away under a running command (one plain sentence). */
  tell?: (bot: string, sentence: string) => void;
  /** What a first command cost, for the log and the runner's printout. */
  measure?: (m: Measure) => void;
  budgetMs?: number;
  /** The longest mount point (default the real one, `MOUNT_POINT_MAX`; a test's long temp folder passes more). */
  mountPointMax?: number;
  maxDisks?: number;
  uid?: number;
}

export type Ensured = { ok: true; root: string } | { ok: false; reason: string };

interface Rec { bot: string; alias: string; image: string; mountPoint: string; imageDev: string; imageIno: string; imageBirth: string }

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const defaultEvery = (fn: () => void, ms: number): (() => void) => { const t = setInterval(fn, ms); (t as { unref?: () => void }).unref?.(); return () => clearInterval(t); };
/** The same file or folder, through links (hdiutil reports resolved paths: /private/var for /var). */
const same = (a: string, b: string): boolean => { if (a === b) return true; try { return realpathSync(a) === realpathSync(b); } catch { return false; } };
const stat = (p: string) => { try { return statSync(p, { bigint: true }); } catch { return undefined; } };

export function volumeRootByStat(path: string): boolean {
  const a = stat(path), b = stat(dirname(path));
  return a !== undefined && b !== undefined && a.dev !== b.dev;
}

interface Use { stop: () => void }
interface State { alias: string; root: string; uses: Set<Use>; told: boolean }

export class SocketDisks {
  readonly #d: SocketDiskDeps;
  readonly #isRoot: (p: string) => boolean;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #state = new Map<string, State>();
  readonly #pending = new Map<string, Promise<Ensured>>();
  #stopWatch: (() => void) | undefined;
  /** Why a bot's last background attach was refused, until its next `begin`: a command that finds no root says so once (the hook) and does not ask again. */
  readonly #refused = new Map<string, string>();

  constructor(d: SocketDiskDeps) {
    this.#d = d;
    this.#isRoot = d.isVolumeRoot ?? volumeRootByStat;
    this.#now = d.now ?? Date.now;
    this.#sleep = d.sleep ?? defaultSleep;
  }

  get #budget(): number { return this.#d.budgetMs ?? ATTACH_BUDGET_MS; }
  get #recordsFile(): string { return join(disksFolder(this.#d.home), "records.json"); }
  #log(line: string): void { this.#d.log?.(`socket-disk: ${line}`); }

  /** The disk of a bot, made and attached if it is not, within the budget. Never throws: a refusal says why and the command runs as it does without one (the approval card). */
  ensure(bot: string): Promise<Ensured> {
    const have = this.#state.get(bot);
    if (have !== undefined && this.#isRoot(have.root)) return Promise.resolve({ ok: true, root: have.root });
    const running = this.#pending.get(bot);
    if (running !== undefined) return running;
    const p = this.#ensure(bot).catch((err): Ensured => ({ ok: false, reason: `the private socket disk could not be made (${err instanceof Error ? err.message : String(err)})` })).finally(() => { this.#pending.delete(bot); });
    this.#pending.set(bot, p);
    return p;
  }

  /** The root of the bot's disk if it is attached and a volume of its own right now; never waits and never makes one. */
  rootOf(bot: string): string | undefined {
    const have = this.#state.get(bot);
    return have !== undefined && this.#isRoot(have.root) ? have.root : undefined;
  }

  /** Whether the bot's disk is being made or attached right now. */
  pending(bot: string): boolean { return this.#pending.has(bot); }

  /** Why the bot's last background attach was refused (undefined: none was, or it worked). */
  refusal(bot: string): string | undefined { return this.#refused.get(bot); }

  /** The bot starts: its disk is made and attached in the background (the same budget and checks as `ensure`), and nothing waits for it. A command that runs before it is attached gets no root (the
   *  hook), and, if it needs sockets, the approval card as before. A refusal is kept (`refusal`) until the next `begin`. Does nothing when the disk is there or being made. */
  begin(bot: string): void {
    if (this.rootOf(bot) !== undefined || this.#pending.has(bot)) return;
    this.#refused.delete(bot);
    void this.ensure(bot).then((r) => { if (r.ok) this.#refused.delete(bot); else this.#refused.set(bot, r.reason); });
  }

  async #ensure(bot: string): Promise<Ensured> {
    const start = this.#now();
    const left = () => this.#budget - (this.#now() - start);
    const refuse = (reason: string): Ensured => { this.#log(`${bot}: not available (${reason})`); return { ok: false, reason }; };
    if (this.#state.size >= (this.#d.maxDisks ?? MAX_DISKS) && !this.#state.has(bot)) return refuse(`this computer already has ${this.#d.maxDisks ?? MAX_DISKS} socket disks attached`);
    if (!(await this.#within(this.#d.ops.guiSession(), left(), "the check for the person's session"))) return refuse("MOSS is not running in the person's own session (a disk is attached only there)");
    const paths = diskPaths(this.#d.home, bot, this.#d.mountPointMax);
    if (!paths.ok) return refuse(`the folder for the bot's socket disk is too long: ${paths.reason}`);
    if (paths.usedShortAlias) this.#log(`${bot}: ${paths.alias} used as its short name`);
    const stale = this.#state.get(bot);
    if (stale !== undefined) this.#state.delete(bot); // its mount went away: made again below
    try {
      this.#engineFolder(socketsFolder(this.#d.home));
      this.#engineFolder(disksFolder(this.#d.home));
      this.#mountDir(paths.mountPoint);
    } catch (err) { return refuse(`the engine's folders for it are not as they should be (${err instanceof Error ? err.message : String(err)})`); }
    const had = existsSync(paths.image);
    let createMs = 0;
    if (!had) {
      const t = this.#now();
      try { await this.#within(this.#d.ops.create(paths.image, DISK_SIZE_MB, `moss-${paths.alias}`), left(), "making the disk image"); } catch (err) { return refuse(err instanceof Error ? err.message : String(err)); }
      createMs = this.#now() - t;
      try { chmodSync(paths.image, 0o600); } catch { /* the folder is 0700 anyway */ }
    }
    const t1 = this.#now();
    let attempts = 0;
    let wait = 250;
    for (;;) {
      attempts++;
      try {
        await this.#within(this.#d.ops.attach(paths.image, paths.mountPoint), left(), "attaching the disk");
        break;
      } catch (err) {
        const transient = err instanceof DiskError ? err.transient : false;
        if (!transient || left() <= wait) return refuse(`${err instanceof Error ? err.message : String(err)} (${attempts} ${attempts === 1 ? "try" : "tries"}, ${Math.round((this.#now() - start) / 100) / 10} s of ${this.#budget / 1000} s)`);
        await this.#sleep(wait);
        wait = Math.min(wait * 2, 4_000);
      }
    }
    const attachMs = this.#now() - t1;
    // After the attach: the mount point is a volume of its own, and the disk table says it is OUR image there (a swapped mount point would show another).
    if (!this.#isRoot(paths.mountPoint)) { await this.#d.ops.detach(paths.mountPoint, true).catch(() => undefined); return refuse("the attached disk is not a volume of its own at the mount point"); }
    const table = await this.#d.ops.attached().catch(() => []);
    if (!table.some((e) => same(e.image, paths.image) && same(e.mountPoint, paths.mountPoint))) { await this.#d.ops.detach(paths.mountPoint, true).catch(() => undefined); return refuse("the disk table does not show the bot's image at its mount point"); }
    try { chmodSync(paths.mountPoint, 0o700); } catch { /* owners are enforced by the attach */ }
    this.#record({ bot, alias: paths.alias, image: paths.image, mountPoint: paths.mountPoint });
    this.#state.set(bot, { alias: paths.alias, root: paths.mountPoint, uses: stale?.uses ?? new Set(), told: false });
    const m: Measure = { bot, created: !had, createMs, attachMs, attempts, totalMs: this.#now() - start };
    this.#d.measure?.(m);
    this.#log(`${bot}: attached (${m.created ? `made in ${createMs} ms, ` : ""}attach ${attachMs} ms, ${attempts} ${attempts === 1 ? "try" : "tries"}, ${m.totalMs} ms in all)`);
    return { ok: true, root: paths.mountPoint };
  }

  /** A promise raced against what is left of the budget: a call that does not answer in time is refused, never waited for. */
  async #within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
    if (ms <= 0) { void p.catch(() => undefined); throw new Error(`the private socket disk took longer than ${this.#budget / 1000} s (${what})`); }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([p, new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`the private socket disk took longer than ${this.#budget / 1000} s (${what})`)), ms); })]);
    } finally { if (timer !== undefined) clearTimeout(timer); void p.catch(() => undefined); }
  }

  /** A folder only the engine writes: made 0700 if missing, and refused if it is a link or another user's or open to others. */
  #engineFolder(path: string): void {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    const s = lstatSync(path);
    if (s.isSymbolicLink() || !s.isDirectory()) throw new Error(`${path} is not a plain folder`);
    if (this.#d.uid !== undefined && s.uid !== this.#d.uid) throw new Error(`${path} is not the engine's`);
    if ((s.mode & 0o077) !== 0) chmodSync(path, 0o700);
  }

  /** The mount point: made 0700 by the engine, and before the attach a plain, empty folder that is not already a volume (opened as itself, not through a link). */
  #mountDir(path: string): void {
    if (!existsSync(path)) mkdirSync(path, { mode: 0o700 });
    const s = lstatSync(path);
    if (s.isSymbolicLink() || !s.isDirectory()) throw new Error(`${path} is not a plain folder`);
    if (this.#d.uid !== undefined && s.uid !== this.#d.uid) throw new Error(`${path} is not the engine's`);
    if (this.#isRoot(path)) throw new Error(`${path} already has a disk on it`);
    if (readdirSync(path).length > 0) throw new Error(`${path} is not empty`);
    if ((s.mode & 0o077) !== 0) chmodSync(path, 0o700);
  }

  #records(): Record<string, Rec> {
    try { return (JSON.parse(readFileSync(this.#recordsFile, "utf8")) as { disks?: Record<string, Rec> }).disks ?? {}; } catch { return {}; }
  }
  #write(disks: Record<string, Rec>): void {
    const tmp = `${this.#recordsFile}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, disks }), { mode: 0o600 });
    renameSync(tmp, this.#recordsFile);
  }
  #record(r: Omit<Rec, "imageDev" | "imageIno" | "imageBirth">): void {
    const s = stat(r.image);
    const disks = this.#records();
    // Device and inode, and the file's birth time: a file system reuses an inode number for a file made right after another was removed (ext4 does), so the number alone does not say it is the same file.
    disks[r.alias] = { ...r, imageDev: String(s?.dev ?? ""), imageIno: String(s?.ino ?? ""), imageBirth: String(s?.birthtimeNs ?? "") };
    this.#write(disks);
  }

  /** A command is about to use the bot's disk: while it runs the mount is watched, and `stop` ends it if the mount goes. Returns the command's end. */
  use(bot: string, stop: () => void): () => void {
    const st = this.#state.get(bot);
    if (st === undefined) return () => undefined;
    const u: Use = { stop };
    st.uses.add(u);
    this.#startWatch();
    return () => { st.uses.delete(u); if (![...this.#state.values()].some((s) => s.uses.size > 0)) this.#stopWatchTimer(); };
  }

  #startWatch(): void {
    if (this.#stopWatch !== undefined) return;
    this.#stopWatch = (this.#d.every ?? defaultEvery)(() => this.check(), WATCH_MS);
  }
  #stopWatchTimer(): void { this.#stopWatch?.(); this.#stopWatch = undefined; }

  /** One look at every disk a command is using: one that is no longer a volume has its commands stopped, and the bot told once. */
  check(): void {
    for (const [bot, st] of this.#state) {
      if (st.uses.size === 0 || this.#isRoot(st.root)) continue;
      this.#log(`${bot}: the disk went away under ${st.uses.size} running command(s)`);
      for (const u of [...st.uses]) { try { u.stop(); } catch { /* ending it is best effort */ } }
      st.uses.clear();
      this.#state.delete(bot);
      this.#d.tell?.(bot, "Your private socket disk went away while a command was using it, so that command was stopped; the next command that needs socket files makes it again.");
    }
    if (![...this.#state.values()].some((s) => s.uses.size > 0)) this.#stopWatchTimer();
  }

  /** The bot is gone: its commands end, its disk is detached and its image, mount point and record deleted. */
  async remove(bot: string): Promise<void> {
    const records = this.#records();
    const alias = this.#state.get(bot)?.alias ?? Object.values(records).find((r) => r.bot === bot)?.alias ?? (() => { const p = diskPaths(this.#d.home, bot, this.#d.mountPointMax); return p.ok ? p.alias : undefined; })();
    const st = this.#state.get(bot);
    if (st !== undefined) { for (const u of [...st.uses]) { try { u.stop(); } catch { /* best effort */ } } this.#state.delete(bot); }
    if (alias === undefined) return;
    const rec = records[alias];
    const image = rec?.image ?? join(disksFolder(this.#d.home), `${alias}.sparseimage`);
    const mountPoint = rec?.mountPoint ?? join(socketsFolder(this.#d.home), alias);
    await this.#d.ops.detach(mountPoint, true).catch(() => undefined);
    if (this.#isRoot(mountPoint)) this.#log(`${bot}: the disk is still attached at ${mountPoint} after the detach`);
    else { try { rmdirSync(mountPoint); } catch { /* not there */ } }
    try { rmSync(image, { force: true }); } catch { /* not there */ }
    if (rec !== undefined) { delete records[alias]; this.#write(records); }
    this.#log(`${bot}: removed`);
  }

  /** MOSS is uninstalled or reset: every disk is detached and every image, mount point and record deleted, the recorded ones and any other file in the engine's two folders. */
  async removeAll(): Promise<void> {
    for (const bot of [...this.#state.keys()]) await this.remove(bot);
    for (const r of Object.values(this.#records())) await this.remove(r.bot);
    const attached = await this.#d.ops.attached().catch(() => []);
    for (const e of attached) if (same(dirname(e.image), disksFolder(this.#d.home))) await this.#d.ops.detach(e.mountPoint, true).catch(() => undefined);
    for (const folder of [socketsFolder(this.#d.home), disksFolder(this.#d.home)]) {
      let names: string[] = [];
      try { names = readdirSync(folder); } catch { continue; }
      for (const n of names) {
        const p = join(folder, n);
        if (this.#isRoot(p)) continue; // still a disk of someone's: never emptied through
        try { rmSync(p, { recursive: true, force: true }); } catch { /* best effort */ }
      }
      try { rmdirSync(folder); } catch { /* not empty, or gone */ }
    }
    this.#stopWatchTimer();
  }

  /** At the engine's start: a disk of ours that an earlier run left attached is detached. ONLY one whose image is the recorded file (device and inode) AND whose mount point is the recorded one;
   *  anything else attached, whatever it is called, is not touched. */
  async reapOrphans(): Promise<string[]> {
    const records = Object.values(this.#records());
    const reaped: string[] = [];
    for (const e of await this.#d.ops.attached().catch(() => [])) {
      const r = records.find((x) => same(x.image, e.image) && same(x.mountPoint, e.mountPoint));
      if (r === undefined) continue;
      const s = stat(r.image);
      if (s === undefined || String(s.dev) !== r.imageDev || String(s.ino) !== r.imageIno || String(s.birthtimeNs) !== r.imageBirth) continue;
      if (this.#state.has(r.bot)) continue;
      await this.#d.ops.detach(e.mountPoint, true).catch(() => undefined);
      reaped.push(r.bot);
      this.#log(`${r.bot}: an earlier run's disk detached`);
    }
    return reaped;
  }

  /** The engine stops: every disk detached (the images stay for the next start). */
  async shutdown(): Promise<void> {
    this.#stopWatchTimer();
    for (const [bot, st] of [...this.#state]) { for (const u of [...st.uses]) { try { u.stop(); } catch { /* best effort */ } } await this.#d.ops.detach(st.root, false).catch(() => this.#d.ops.detach(st.root, true).catch(() => undefined)); this.#state.delete(bot); }
  }

  /** The disks held now (tests, the log). */
  get attachedBots(): string[] { return [...this.#state.keys()]; }
}
