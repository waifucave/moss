// A bot's own socket disk on a Mac: a small private disk image per bot, attached by the engine, for the socket files its own tools make (a browser, tmux,
// a build helper). The runtime's Unix-socket rule on macOS (`SandboxSettings.unixSocketRoots`) keeps a command from sockets it cannot MOVE; the one place a
// command may move a socket into is its own volume's root, and nothing of the person's (Docker's, a key agent's, 1Password's) can get onto that volume.
// What this file does: make and attach the image lazily with a stated budget, keep the engine's records, watch the mount while commands use it, stop them when
// it goes, and take it away with the bot. All the disk calls go through `DiskOps` (hdiutil.ts is the real one, and runs only on a GitHub-hosted runner or behind
// the switch; the rows here use a fake). The switch is ON by default on a Mac (`MOSS_SOCKET_DISK=0` turns it off).
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { diskPaths, disksFolder, socketsFolder } from "./paths";

/** An image's size: sparse, so only what is written takes room (the spike: ~8 MB on disk for a 16 MB image). */
export const DISK_SIZE_MB = 32;
/** The most a bot's first socket command waits for its disk (create, attach and the checks), then it falls back to the approval card with the reason. */
export const ATTACH_BUDGET_MS = 15_000;
/** The most disks one engine keeps (60 attached at once worked in the spike); another bot's first command falls back to the card. */
export const MAX_DISKS = 32;
/** The most the engine's stop waits for its socket disks to detach (all at once, forced); then one line says which were left and the stop goes on. */
export const SHUTDOWN_DETACH_MS = 4_000;
/** How often a mount used by a running command is looked at. */
export const WATCH_MS = 1_000;

/** What a second `hdiutil create` cannot change: no room, a policy or a permission refusal, a file already there. */
const CREATE_FINAL = /no space|not permitted|permission|policy|denied|exists|too long|invalid/i;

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

/** Whether the file at `image` is the one the record names: its inode and birth time, on the volume of the folder it lies in. The device number of then
 *  (`imageDev`, kept for earlier versions) says nothing: macOS numbers a volume anew when the Mac starts. */
function sameFile(r: Rec, image: string): boolean {
  const s = stat(image), folder = stat(dirname(image));
  return s !== undefined && folder !== undefined && s.dev === folder.dev && String(s.ino) === r.imageIno && String(s.birthtimeNs) === r.imageBirth;
}

interface Rec { bot: string; alias: string; image: string; mountPoint: string; imageDev: string; imageIno: string; imageBirth: string }

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const defaultEvery = (fn: () => void, ms: number): (() => void) => { const t = setInterval(fn, ms); (t as { unref?: () => void }).unref?.(); return () => clearInterval(t); };
/** The same file or folder, through links (hdiutil reports resolved paths: /private/var for /var). */
const same = (a: string, b: string): boolean => { if (a === b) return true; try { return realpathSync(a) === realpathSync(b); } catch { return false; } };
const stat = (p: string) => { try { return statSync(p, { bigint: true }); } catch { return undefined; } };
const realOr = (p: string): string => { try { return realpathSync(p); } catch { return p; } };
const lstatMaybe = (p: string) => { try { return lstatSync(p); } catch { return undefined; } };

export function volumeRootByStat(path: string): boolean {
  const a = stat(path), b = stat(dirname(path));
  return a !== undefined && b !== undefined && a.dev !== b.dev;
}

interface Use { stop: () => void }
interface State { alias: string; root: string; uses: Set<Use>; told: boolean }

/** Whether the engine keeps socket disks: on a Mac by default; `MOSS_SOCKET_DISK=0` turns it off and `=1` is on; a unit-test process has none unless it says `=1` (nothing is attached from a test on a developer's Mac). */
export function socketDiskWanted(o: { os: string; env: string | undefined; unitTest: boolean }): boolean {
  if (o.os !== "macos" || o.env === "0") return false;
  return o.env === "1" || !o.unitTest;
}

export class SocketDisks {
  readonly #d: SocketDiskDeps;
  readonly #isRoot: (p: string) => boolean;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #state = new Map<string, State>();
  readonly #pending = new Map<string, Promise<Ensured>>();
  /** Bots whose disk call outlived the budget and is still running: what it makes is dealt with when it ends (a late attach is detached, a late image recorded), and nothing new is started for the bot meanwhile. */
  readonly #late = new Set<string>();
  /** The reap at the engine's start: a first open waits for it, so it never meets a disk the reap is about to detach. */
  #reaping: Promise<unknown> = Promise.resolve();
  #stopWatch: (() => void) | undefined;
  /** The engine is stopping: nothing new is attached, and an attach still going when the stop began is detached by itself the moment it ends. */
  #stopping = false;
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
    await this.#within(this.#reaping, left(), "the clean-up of an earlier run's disks").catch(() => undefined);
    if (this.#stopping) return refuse("the engine is stopping");
    if (this.#late.has(bot)) return refuse("an earlier try at its disk is still finishing");
    if (this.#state.size >= (this.#d.maxDisks ?? MAX_DISKS) && !this.#state.has(bot)) return refuse(`this environment already has ${this.#d.maxDisks ?? MAX_DISKS} socket disks attached`);
    if (!(await this.#within(this.#d.ops.guiSession(), left(), "the check for the person's session"))) return refuse("MOSS is not running in the person's own session (a disk is attached only there)");
    const paths = diskPaths(this.#d.home, bot, this.#d.mountPointMax);
    if (!paths.ok) return refuse(`the folder for the bot's socket disk is too long: ${paths.reason}`);
    if (paths.usedShortAlias) this.#log(`${bot}: ${paths.alias} used as its short name`);
    // One alias is one bot's: a record or a held disk of another bot at it (a name that came out the same) refuses this one, and the other's disk is never touched.
    const owner = this.#records()[paths.alias]?.bot ?? [...this.#state].find(([, st]) => st.alias === paths.alias)?.[0];
    if (owner !== undefined && owner !== bot) return refuse("the name for its disk is already another bot's");
    const stale = this.#state.get(bot);
    if (stale !== undefined) this.#state.delete(bot); // its mount went away: made again below
    // A disk of the engine's OWN image already on this bot's mount point (a run that ended without its stop, whose record is gone or whose reap did not finish) is let go of first.
    await this.#letGoOfLeftover(bot, paths.mountPoint, left());
    try {
      this.#engineFolder(socketsFolder(this.#d.home));
      this.#engineFolder(disksFolder(this.#d.home));
      this.#mountDir(paths.mountPoint);
    } catch (err) { return refuse(`the engine's folders for it are not as they should be (${err instanceof Error ? err.message : String(err)})`); }
    const had = lstatMaybe(paths.image) !== undefined;
    let createMs = 0;
    if (!had) {
      const t = this.#now();
      // One failed `hdiutil create` is tried once more (a loaded machine gave exit 1 with no words at all, which is not the "busy" kind the attach's tries
      // read): after a pause, only when the first left no file at the image's path, and never for what a second try cannot change (no space, a policy, a
      // refusal). The first failure's reason is logged; the second's is the one the bot is refused with.
      for (let tried = 1; ; tried++) {
        const made = this.#d.ops.create(paths.image, DISK_SIZE_MB, `moss-${paths.alias}`);
        try { await this.#within(made, left(), "making the disk image", { bot, after: async () => { this.#sealImage(bot, paths.alias, paths.image, paths.mountPoint); } }); break; } catch (err) {
          const why = err instanceof Error ? err.message : String(err);
          if (tried >= 2 || !(err instanceof DiskError) || CREATE_FINAL.test(why) || lstatMaybe(paths.image) !== undefined || left() <= 1_000) return refuse(tried > 1 ? `${why} (${tried} tries)` : why);
          this.#log(`${bot}: ${why}; trying once more`);
          await this.#sleep(1_000);
        }
      }
      createMs = this.#now() - t;
      // Recorded the moment it exists, before any attach: the record is what every later attach compares the file with.
      this.#sealImage(bot, paths.alias, paths.image, paths.mountPoint);
    }
    // Before EVERY attach: the file is a plain file of the person's and it is the very file the engine made (inode, birth time, on its folder's volume). Anything else is refused, and never repaired by deleting it.
    const why = this.#imageProblem(bot, paths.alias, paths.image);
    if (why !== undefined) return refuse(why);
    const t1 = this.#now();
    let attempts = 0;
    let wait = 250;
    for (;;) {
      attempts++;
      try {
        const attaching = this.#d.ops.attach(paths.image, paths.mountPoint);
        await this.#within(attaching, left(), "attaching the disk", { bot, after: async () => { await this.#detach(paths.mountPoint, true); this.#log(`${bot}: a disk attached after the time limit was detached`); } });
        break;
      } catch (err) {
        const transient = err instanceof DiskError ? err.transient : false;
        if (!transient || left() <= wait) return refuse(`${err instanceof Error ? err.message : String(err)} (${attempts} ${attempts === 1 ? "try" : "tries"}, ${Math.round((this.#now() - start) / 100) / 10} s of ${this.#budget / 1000} s)`);
        await this.#sleep(wait);
        wait = Math.min(wait * 2, 4_000);
      }
    }
    const attachMs = this.#now() - t1;
    if (this.#stopping) { await this.#detach(paths.mountPoint, true); return refuse("the engine is stopping"); }
    // After the attach: the mount point is a volume of its own, and the disk table says it is OUR image there (a swapped mount point would show another).
    if (!this.#isRoot(paths.mountPoint)) { await this.#detach(paths.mountPoint, true); return refuse("the attached disk is not a volume of its own at the mount point"); }
    // The check after an attach is given at least a third of the budget even when the attach used it up (a disk attached must be checked, and a table that does not answer detaches it again).
    const table = await this.#within(this.#d.ops.attached(), Math.max(left(), this.#budget / 3), "the disk table").catch(() => undefined);
    if (table === undefined || !table.some((e) => same(e.image, paths.image) && same(e.mountPoint, paths.mountPoint))) { await this.#detach(paths.mountPoint, true); return refuse("the disk table does not show the bot's image at its mount point"); }
    try { chmodSync(paths.mountPoint, 0o700); } catch { /* owners are enforced by the attach */ }
    this.#state.set(bot, { alias: paths.alias, root: paths.mountPoint, uses: stale?.uses ?? new Set(), told: false });
    const m: Measure = { bot, created: !had, createMs, attachMs, attempts, totalMs: this.#now() - start };
    this.#d.measure?.(m);
    this.#log(`${bot}: attached (${m.created ? `made in ${createMs} ms, ` : ""}attach ${attachMs} ms, ${attempts} ${attempts === 1 ? "try" : "tries"}, ${m.totalMs} ms in all)`);
    return { ok: true, root: paths.mountPoint };
  }

  /** The mount point is already a volume: when the disk table says it is an image of the engine's own folder (`socket-disks/` of its home) at this very path, it is detached; anything else there is left alone (the checks after refuse it). */
  async #letGoOfLeftover(bot: string, mountPoint: string, ms: number): Promise<void> {
    if (!this.#isRoot(mountPoint)) return;
    const table = await this.#within(this.#d.ops.attached(), Math.max(ms, this.#budget / 3), "the disk table").catch(() => undefined);
    const own = table?.find((e) => same(e.mountPoint, mountPoint) && same(dirname(e.image), disksFolder(this.#d.home)));
    if (own === undefined) return;
    if (await this.#detach(mountPoint, true)) this.#log(`${bot}: an earlier run's disk at its mount point was detached`);
    else this.#log(`${bot}: an earlier run's disk at its mount point would not detach`);
  }

  /** A promise raced against what is left of the budget: a call that does not answer in time is refused, never waited for. */
  async #within<T>(p: Promise<T>, ms: number, what: string, late?: { bot: string; after: (v: T) => Promise<void> }): Promise<T> {
    const gaveUp = (): void => {
      // The call goes on; the bot starts nothing new until it ends, and what it made is dealt with then (a late attach is detached, a late image recorded), so nothing is left with no record.
      if (late !== undefined) {
        this.#late.add(late.bot);
        void p.then((v) => late.after(v), () => undefined).catch(() => undefined).finally(() => { this.#late.delete(late.bot); });
      }
    };
    void p.catch(() => undefined);
    const tooLong = () => new Error(`the private socket disk took longer than ${this.#budget / 1000} s (${what})`);
    if (ms <= 0) { gaveUp(); throw tooLong(); }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([p, new Promise<never>((_, rej) => { timer = setTimeout(() => { gaveUp(); rej(tooLong()); }, ms); })]);
    } finally { if (timer !== undefined) clearTimeout(timer); }
  }

  /** The image the engine just made: the record of it (device, inode, birth time) is written and the file kept to the person only. */
  #sealImage(bot: string, alias: string, image: string, mountPoint: string): void {
    try { chmodSync(image, 0o600); } catch { /* the folder is 0700 anyway */ }
    this.#record({ bot, alias, image, mountPoint });
  }

  /** Whether the image file at `image` may be attached: a plain file, not a link, the person's, and the one the record names. A reason when it may not. */
  #imageProblem(bot: string, alias: string, image: string): string | undefined {
    const s = lstatMaybe(image);
    if (s === undefined) return "its disk image is not there";
    if (s.isSymbolicLink() || !s.isFile()) return "its disk image is not a plain file";
    if (this.#d.uid !== undefined && s.uid !== this.#d.uid) return "its disk image is not the engine's";
    const rec = this.#records()[alias];
    if (rec === undefined) return "its disk image has no record, so it is not known to be the one the engine made";
    if (rec.bot !== bot) return "its disk image is recorded for another bot";
    if (!sameFile(rec, image)) return "its disk image is not the file the engine made (it has been replaced); it was left as it is";
    return undefined;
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

  /** Detaches the disk at `mountPoint` and takes the empty mount point away; whether that is done. Seatbelt grants by PATH: a process that was given the root keeps its rights on the path, and once the disk is
   *  gone the path is a plain folder on the home's own disk, where a socket of the person's could be moved in and connected to (measured on a runner). With the folder removed the process can neither make
   *  it again nor use it. When the disk will not detach, or the folder will not go, the answer is false and the reason is logged: nothing treats the disk as gone. */
  async #detach(mountPoint: string, force: boolean): Promise<boolean> {
    const t0 = this.#now();
    await this.#d.ops.detach(mountPoint, force).catch((err: unknown) => { this.#log(`detach of ${mountPoint}${force ? " (forced)" : ""} failed after ${this.#now() - t0} ms: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`); });
    if (this.#isRoot(mountPoint)) return false;
    try { rmdirSync(mountPoint); } catch (err) {
      if (existsSync(mountPoint)) { this.#log(`the folder ${mountPoint} could not be removed after the detach (${err instanceof Error ? err.message : String(err)}): it is left, and refused for use`); return false; }
    }
    return true;
  }

  /** The disk-table entries of `image` that are not at `mountPoint` (the engine's own path): the disk is attached somewhere else. A table that does not answer in time says none, and the image is then kept by the checks after it. */
  async #attachedElsewhere(image: string, mountPoint: string): Promise<{ image: string; mountPoint: string }[]> {
    const table = await this.#within(this.#d.ops.attached(), this.#budget, "the disk table").catch(() => undefined);
    if (table === undefined) return [{ image, mountPoint: "(the disk table did not answer)" }];
    return table.filter((e) => same(e.image, image) && !same(e.mountPoint, mountPoint));
  }

  /** The bot is gone: its commands end, its disk is detached and its image, mount point and record deleted. When the disk will not detach (even forced) NOTHING is deleted, the image and the record
   *  stay, so the next start's clean-up still knows the device; false then. */
  async remove(bot: string): Promise<boolean> {
    const records = this.#records();
    const alias = this.#state.get(bot)?.alias ?? Object.values(records).find((r) => r.bot === bot)?.alias ?? (() => { const p = diskPaths(this.#d.home, bot, this.#d.mountPointMax); return p.ok ? p.alias : undefined; })();
    const st = this.#state.get(bot);
    if (st !== undefined) { for (const u of [...st.uses]) { try { u.stop(); } catch { /* best effort */ } } this.#state.delete(bot); }
    if (alias === undefined) return true;
    const rec = records[alias];
    const image = rec?.image ?? join(disksFolder(this.#d.home), `${alias}.sparseimage`);
    const mountPoint = rec?.mountPoint ?? join(socketsFolder(this.#d.home), alias);
    // The person may have renamed the mounted folder: the path above then holds nothing, and the disk is attached elsewhere. It is found by its image (the recorded file) in the disk table and detached where it is;
    // an image that is still attached is never deleted, and neither is its record.
    const stray = await this.#attachedElsewhere(image, mountPoint);
    if (stray.length > 0) { for (const e of stray) if (!e.mountPoint.startsWith("(")) await this.#d.ops.detach(e.mountPoint, true).catch(() => undefined); }
    const left = await this.#attachedElsewhere(image, mountPoint);
    if (left.length > 0) { this.#log(`${bot}: the disk is still attached at ${left[0]!.mountPoint} (not where the engine put it), so its image and record were kept`); return false; }
    if (!(await this.#detach(mountPoint, true))) { this.#log(`${bot}: the disk at ${mountPoint} is still attached after a forced detach, or its folder could not be removed, so its image and record were kept (the next start's clean-up detaches it)`); return false; }
    try { rmSync(image, { force: true }); } catch { /* not there */ }
    if (rec !== undefined) { delete records[alias]; this.#write(records); }
    this.#log(`${bot}: removed`);
    return true;
  }

  /** MOSS is uninstalled or reset: every disk is detached and every image, mount point and record deleted, the recorded ones and any other file in the engine's two folders. A disk that will not detach keeps
   *  its image and the record (and its mount point's folder is never emptied through); the count of those is returned. */
  async removeAll(): Promise<number> {
    for (const bot of [...this.#state.keys()]) await this.remove(bot);
    for (const r of Object.values(this.#records())) await this.remove(r.bot);
    const folder = disksFolder(this.#d.home);
    const mine = async () => (await this.#within(this.#d.ops.attached(), this.#budget, "the disk table").catch(() => [])).filter((e) => same(dirname(e.image), folder));
    for (const e of await mine()) await this.#detach(e.mountPoint, true);
    const still = await mine();
    const keep = new Set(still.map((e) => realOr(e.image)));
    for (const dir of [socketsFolder(this.#d.home), folder]) {
      let names: string[] = [];
      try { names = readdirSync(dir); } catch { continue; }
      for (const n of names) {
        const p = join(dir, n);
        if (this.#isRoot(p)) continue; // still a disk of someone's: never emptied through
        if (keep.has(realOr(p)) || (still.length > 0 && p === this.#recordsFile)) continue; // an image still attached stays, and the record that names it
        try { rmSync(p, { recursive: true, force: true }); } catch { /* best effort */ }
      }
      try { rmdirSync(dir); } catch { /* not empty, or gone */ }
    }
    if (still.length > 0) this.#log(`${still.length} disk(s) would not detach: their images and records were kept`);
    this.#stopWatchTimer();
    return still.length;
  }

  /** At the engine's start: a disk of ours that an earlier run left attached is detached. ONLY one whose image is the recorded file AND whose mount point is the recorded one;
   *  anything else attached, whatever it is called, is not touched. */
  reapOrphans(): Promise<string[]> {
    const p = this.#reap();
    this.#reaping = p.catch(() => undefined); // a first open waits for it
    return p;
  }

  async #reap(): Promise<string[]> {
    const records = Object.values(this.#records());
    const reaped: string[] = [];
    for (const e of await this.#within(this.#d.ops.attached(), this.#budget, "the disk table").catch(() => [])) {
      const r = records.find((x) => same(x.image, e.image) && same(x.mountPoint, e.mountPoint));
      if (r === undefined) continue;
      if (!sameFile(r, r.image)) continue;
      if (this.#state.has(r.bot)) continue;
      if (!(await this.#detach(e.mountPoint, true))) { this.#log(`${r.bot}: an earlier run's disk would not detach`); continue; }
      reaped.push(r.bot);
      this.#log(`${r.bot}: an earlier run's disk detached`);
    }
    return reaped;
  }

  /** The engine stops: every disk it holds is detached (the images stay for the next start). All at once and forced (the sessions' commands are stopped first, and the engine is going away), and for at most
   *  `budgetMs` in all: a detach that does not answer is left running, one line names the bots whose disk may still be attached (the next start's reap lets go of it), and the stop goes on. */
  async shutdown(budgetMs: number = SHUTDOWN_DETACH_MS): Promise<void> {
    this.#stopWatchTimer();
    this.#stopping = true;
    const began = this.#now();
    // An attach that is still going finishes first (it sees the stop and detaches itself), so no disk is attached after this returns; the same bound covers the wait and the detaches.
    if (this.#pending.size > 0) {
      let wait: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.allSettled([...this.#pending.values()]), new Promise<void>((r) => { wait = setTimeout(r, budgetMs); })]);
      if (wait !== undefined) clearTimeout(wait);
    }
    const held = [...this.#state];
    // A disk the engine's records name at its own mount point that is still a volume but is no longer held (a bot's removal whose detach did not finish) goes too.
    for (const r of Object.values(this.#records())) {
      if (held.some(([bot]) => bot === r.bot) || !this.#isRoot(r.mountPoint) || !same(dirname(r.mountPoint), socketsFolder(this.#d.home))) continue;
      held.push([r.bot, { alias: r.alias, root: r.mountPoint, uses: new Set(), told: false }]);
    }
    const t0 = this.#now();
    this.#log(`the engine's stop: ${held.length} disk(s) to detach`);
    const open = new Set(held.map(([bot]) => bot));
    const one = async ([bot, st]: [string, State]): Promise<void> => {
      for (const u of [...st.uses]) { try { u.stop(); } catch { /* best effort */ } }
      this.#state.delete(bot);
      try { if (await this.#detach(st.root, true)) this.#log(`${bot}: detached at the engine's stop (${this.#now() - t0} ms)`); } catch { /* logged below if it is still open */ }
      open.delete(bot);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = await Promise.race([Promise.all(held.map(one)).then(() => false), new Promise<boolean>((r) => { timer = setTimeout(() => r(true), Math.max(0, budgetMs - (this.#now() - began))); })]);
    if (timer !== undefined) clearTimeout(timer);
    if (timedOut && open.size > 0) this.#log(`the stop did not wait longer than ${budgetMs / 1000} s for the disk(s) of ${[...open].join(", ")} to detach: the next start lets go of them`);
  }

  /** The disks held now (tests, the log). */
  get attachedBots(): string[] { return [...this.#state.keys()]; }
}
