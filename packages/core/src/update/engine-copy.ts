// Where an engine copy lives, how one is placed under the home, and which copies the engine will take (spec §3.1 "Where
// the copies are found", ruling D). RL's.
//
// The layout is the server install's (`packages/cli/src/server-install.ts`): the engine at `<home>/bin/daemon/moss-core`,
// the files that sit beside it, and its bundled tree at `<home>/bin/plugins`, which `bundledPluginsDir` finds as `../plugins`
// beside the binary and whose files the compiled-in manifest checks one by one. The files beside the engine are the
// SIDECARS (`bundled-identities.ts`'s `engineSidecars`: the plugin Bun, the link sidecar and, on macOS, the process holder):
// the engine looks for each in its own folder and nowhere else, so an engine placed without them runs with no plugin code,
// no links and no process holder. The marker `<home>/bin/engine.json` names the release and build of what was placed, and
// is written LAST: a crash before it leaves the old marker, so the next install of a newer copy places it again.
//
// WHAT A HALF-PLACED SET MEANS (the guarantee, extended from the engine to the set): everything is staged first (each
// file as `<name>.new`, the tree as `plugins.new`) and every staged file is checked before the first rename, so a copy that
// would be refused is refused with the installed set untouched. The renames then go sidecars, tree, engine, marker; one
// that fails is undone in reverse (the `.old` put back), so an error leaves the old set as it was. What no code can undo
// is the process being killed between two renames: that leaves the marker old, and the next install of a newer copy (or of
// the same one, when `intact` says the set is not whole) places the set again. Renaming each file, never the engine's own
// folder, is deliberate: Windows cannot rename a folder that holds a running executable, and a release switch places a
// copy while the old engine still runs. The one folder the copy renames is a FOLDER ENTRY of the set (a signed app bundle
// beside the engine, `engineSidecars`' `folder`): macOS can rename a folder that holds a running program, which is why
// folder entries are macOS's alone and any other OS refuses a list that names one. A folder entry is staged as
// `<name>.new` and swapped with the sidecars, its old copy kept as `<name>.old` and undone like a file's.
//
// A FILE THAT IS HELD (Windows: a virus scanner reading a file just written, or the image of a program that just ran): every
// removal and rename waits for it, bounded (`heldWait`), and one that stays held is said in a plain sentence. Clearing the
// staging after a failure never replaces that failure's own error: what can't be cleared stays as `.new`, which the next
// install clears first.
//
// A COPY THAT IS STOPPED PART-WAY (the app waits only so long, and a slow disk takes longer): what it staged stays, and the next try of the
// very same copy goes on from there, each file compared by its hash (`staging.ts`). Another copy, or one that was refused, starts afresh.
//
// WHAT DECIDES WHICH BINARY RUNS (the reviewer's list):
//   * `engineBinaryPath`: the login item and the apps start the engine from here, never from an app's own resources.
//   * `isNewerCopy`: a copy replaces the installed one only with a newer release, or the same release and a newer build
//     (a stamped build is newer than an unstamped one; an unstamped copy never replaces anything of its release).
//   * `copyAcceptable`: a path an app or a record names is taken only when it passes this (macOS: its code requirement;
//     elsewhere: a path an app recorded).
//   * the sidecars: only the names `engineSidecars` lists, each a regular file whose real path is the same folder as the
//     engine's own (a link out of the bundle, or to another name, names nothing), each checked on its staged bytes against
//     its own identifier's requirement on macOS. Nothing in the bundle's folder that the list doesn't name is placed.
//     A folder entry is a directory (never a link) whose real path is beside the engine under its own name, with no link
//     inside it that leads outside it; it is copied as it is (links kept, file modes kept) and its STAGED folder is the one
//     checked, against the entry's own identifier's requirement on macOS.
//     A sidecar the list marks optional (Windows' moss-conpty.exe) is placed when the bundle has it and skipped when it hasn't:
//     a bundle without it is still a whole engine (its terminal runs on pipes), and an installed one is left as it is.
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, statfsSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { compareReleases, type AppInstallRecord } from "@waifucave/moss-protocol";
import { DEVELOPER_ID_CLAUSES, MOSS_TEAM_ID, engineSidecars, type SidecarSpec } from "../bundled-identities";
import { TEST_KEYCHAIN_ENV } from "../auth/test-isolation";
import type { MossProfile } from "../profile";
import type { EngineCopy } from "../contracts/release-home";
import { programAnswer, programAnswerLater, type ProgramAnswer } from "../platform/program-answer";
import { runHelper } from "../fence/win-profile";
import { answerTo, heldSteps, heldWork, isHeldError, runHeld, runHeldAsync, type Asks, type Waits } from "../platform/rename-retry";
import { canLink, linkOrCopy, Staging, type StagingFs } from "./staging";
import { bytesText, freeBytesOn } from "../computers/copy-room";

export const ENGINE_MARKER = join("bin", "engine.json");
const MAX_MARKER_BYTES = 4096;

export function engineBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "moss-core.exe" : "moss-core";
}

/** `<home>/bin/daemon/moss-core`: the one place the engine runs from once it is installed. */
export function engineBinaryPath(home: string, platform: NodeJS.Platform = process.platform): string {
  return join(home, "bin", "daemon", engineBinaryName(platform));
}

/** `<home>/bin/plugins`: the bundled tree of the installed engine. */
export function engineTreePath(home: string): string {
  return join(home, "bin", "plugins");
}

/** The installed copy's marker, read strictly and bounded; undefined for anything that isn't one. */
export function readEngineMarker(home: string): EngineCopy | undefined {
  try {
    const path = join(home, ENGINE_MARKER);
    if (lstatSync(path).size > MAX_MARKER_BYTES) return undefined;
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown> | null;
    if (raw === null || typeof raw !== "object" || typeof raw.release !== "string" || typeof raw.from !== "string") return undefined;
    compareReleases(raw.release, raw.release);
    if (raw.build !== undefined && typeof raw.build !== "string") return undefined;
    // A build is digits only (a stamp): anything else would sort above every stamp and hold its release for ever, so it reads as none.
    return { release: raw.release, from: raw.from, ...(typeof raw.build === "string" && /^\d{1,20}$/.test(raw.build) ? { build: raw.build } : {}) };
  } catch {
    return undefined;
  }
}

function* writeEngineMarker(home: string, copy: EngineCopy, renameHeld: Steps["rename"]): Waits<void> {
  const path = join(home, ENGINE_MARKER);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ release: copy.release, ...(copy.build !== undefined ? { build: copy.build } : {}), from: copy.from })}\n`, { mode: 0o600 });
  yield* renameHeld(tmp, path);
}

/** Order of two builds of one release: digit strings (the build stamp, `ENGINE_BUILD`: UTC time of the build, fixed width) by
 *  number; anything else by numeric-aware text. Negative when `a` is older. */
export function compareBuilds(a: string, b: string): number {
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
    const x = a.replace(/^0+(?=\d)/, ""), y = b.replace(/^0+(?=\d)/, "");
    return x.length !== y.length ? x.length - y.length : x < y ? -1 : x > y ? 1 : 0;
  }
  return a.localeCompare(b, "en", { numeric: true });
}

/** Whether `a` should replace `b`: a newer release, or the same release and a newer build. A build with a stamp is newer
 *  than one with none (a copy placed before builds were stamped); a copy with none replaces nothing of its release. */
export function isNewerCopy(a: EngineCopy, b: EngineCopy | undefined): boolean {
  if (b === undefined) return true;
  const c = compareReleases(a.release, b.release);
  if (c !== 0) return c > 0;
  if (a.build === undefined) return false;
  return b.build === undefined || compareBuilds(a.build, b.build) > 0;
}

/** Whether two copies are the same one: the same release and the same build (neither stamped counts as the same). */
export function isSameCopy(a: EngineCopy, b: EngineCopy): boolean {
  return compareReleases(a.release, b.release) === 0 && (a.build === b.build || (a.build !== undefined && b.build !== undefined && compareBuilds(a.build, b.build) === 0));
}

/** Where an app bundle keeps its engine and tree (electron-builder's `extraResources`, the same places
 *  `locateDaemonBinary` reads): macOS `<app>/Contents/Resources`, Windows and a deb's folder `<dir>/resources`. An AppImage
 *  is a file: its engine can't be read from outside, so the app installs it itself (`moss-core engine install`). */
export function locateEngineIn(bundlePath: string, platform: NodeJS.Platform = process.platform, specs: readonly SidecarSpec[] = engineSidecars(platform)): { binary: string; tree: string; sidecars: string[] } | undefined {
  if (!isAbsolute(bundlePath)) return undefined;
  const resources = platform === "darwin" ? join(bundlePath, "Contents", "Resources") : join(bundlePath, "resources");
  return { binary: join(resources, "daemon", engineBinaryName(platform)), tree: join(resources, "plugins"), sidecars: specs.map((s) => join(resources, "daemon", s.file)) };
}

/** `<home>/bin/daemon/<file>` of every sidecar of this OS: what the copy places beside the engine. */
export function engineSidecarPaths(home: string, platform: NodeJS.Platform = process.platform, specs: readonly SidecarSpec[] = engineSidecars(platform)): string[] {
  return specs.map((s) => join(dirname(engineBinaryPath(home, platform)), s.file));
}

/** What a copy is placed from: the engine, the files beside it, the bundled tree, and the folder every real path must stay in.
 *  `specs` is the list of entries the copy knows (default: `engineSidecars` of the copy's OS): which names are optional, which are folders. */
export interface EngineSource { binary: string; tree?: string; root?: string; sidecars?: readonly string[]; specs?: readonly SidecarSpec[] }

/** Refuses a folder entry that holds a link leading outside it, naming the link. A link that stays inside is fine (it is copied as
 *  it is). `folder` is the entry's real path. */
function refuseLinksOut(file: string, folder: string): void {
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isSymbolicLink()) {
        let target: string;
        try { target = realpathSync(p); } catch (err) {
          // A link to nothing: where it would point decides, and anything but "not there" is no answer.
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`${file}: ${relative(folder, p)} is a link that can't be followed`);
          target = resolve(dir, readlinkSync(p));
        }
        if (target !== folder && !target.startsWith(folder + sep)) throw new Error(`${file}: ${relative(folder, p)} is a link that leads outside the folder`);
      } else if (e.isDirectory()) {
        walk(p);
      }
    }
  };
  walk(folder);
}

/** The source's files as real paths, refused unless each is what it says: a regular file whose real path is inside `root` (when
 *  given), and, for a sidecar, in the engine's own folder under its own name. A link out of the bundle, or to another file,
 *  names nothing. A FOLDER entry (macOS's only) must be a directory itself (never a link), beside the engine under its own
 *  name, with no link inside it that leads outside it. Throws, naming the file, before anything is copied. */
function resolveSource(src: EngineSource, platform: NodeJS.Platform = process.platform): { binary: string; tree: string | undefined; sidecars: { file: string; from: string; folder: boolean }[] } {
  const specs = src.specs ?? engineSidecars(platform);
  if (platform !== "darwin" && specs.some((s) => s.folder === true)) throw new Error("folder entries are macOS's only");
  const specOf = (file: string): SidecarSpec | undefined => specs.find((s) => s.file === file);
  const root = src.root === undefined ? undefined : realpathSync(src.root);
  const inside = (p: string): string => {
    const real = realpathSync(p);
    if (root !== undefined && real !== root && !real.startsWith(root + sep)) throw new Error(`${p} leads outside ${src.root}`);
    return real;
  };
  const binary = inside(src.binary);
  if (!lstatSync(binary).isFile()) throw new Error(`${src.binary} is not a file`);
  // A folder entry is looked for as it is (a link is something, not nothing); a file is looked for through links as it always was.
  const there = (p: string, folder: boolean): boolean => { if (!folder) return existsSync(p); try { lstatSync(p); return true; } catch { return false; } };
  // An optional sidecar (the Windows terminal's pseudo-console helper; its name is Windows' alone) missing from the bundle
  // is skipped, never a refusal. Whether a name is optional is asked of the entry's spec, the copy's own OS's list by default.
  const sidecars = (src.sidecars ?? []).filter((p) => there(p, specOf(basename(p))?.folder === true) || specOf(basename(p))?.optional !== true).map((p) => {
    const file = basename(p);
    const folder = specOf(file)?.folder === true;
    if (!there(p, folder)) throw new Error(`${file} is missing from the bundle: the engine would run without it`);
    if (folder) {
      const st = lstatSync(p);
      if (st.isSymbolicLink()) throw new Error(`${file} is a link, not a folder`);
      if (!st.isDirectory()) throw new Error(`${file} is not a folder`);
      const real = inside(p);
      if (dirname(real) !== dirname(binary) || basename(real) !== file) throw new Error(`${file} isn't a folder beside the engine (it leads elsewhere)`);
      refuseLinksOut(file, real);
      return { file, from: real, folder };
    }
    const real = inside(p);
    if (dirname(real) !== dirname(binary) || basename(real) !== file) throw new Error(`${file} isn't a file beside the engine (it leads elsewhere)`);
    if (!lstatSync(real).isFile()) throw new Error(`${file} is not a file`);
    return { file, from: real, folder };
  });
  return { binary, tree: src.tree !== undefined && existsSync(src.tree) ? inside(src.tree) : undefined, sidecars };
}

/** A folder entry copied as it is: links kept as they are, file modes kept, the folder itself not chmodded. */
const copyFolder = (from: string, to: string): void => cpSync(from, to, { recursive: true, verbatimSymlinks: true });

/** How a copy's files are renamed and removed, and how a wait for a held one passes (`sleep` in `placeEngine`, `pause` in `placeEngineAsync`). The
 *  defaults are the real ones; tests give their own. */
export interface EngineFs extends StagingFs {
  rename(from: string, to: string): void;
  remove(path: string): void;
  sleep?(ms: number): void;
  pause?(ms: number): Promise<unknown>;
  /** What is free on the disk holding `dir` (default: the disk's own answer), and whether a copy from `from` to there takes no room. */
  free?(dir: string): number | undefined;
  clones?(from: string, dir: string): boolean;
}
const realEngineFs: EngineFs = { rename: renameSync, remove: (p) => rmSync(p, { recursive: true, force: true }) };

/** What must stay free beyond the copy itself, for what the engine writes at its start. */
const ROOM_OVER = 100 * 1024 ** 2;

/** A copy refused before it began: the disk it goes to has too little room, by `missing` bytes. */
export class NoRoomForEngine extends Error {
  readonly code = "ENOSPC";
  constructor(readonly missing: number, dir: string) {
    super(`there isn't room for MOSS's engine on the disk holding ${dir}: free ${bytesText(missing)} more`);
  }
}

/** The bytes of a file, or of a folder with all it holds; a link counts as itself, and what isn't there as nothing. */
function sizeOf(path: string): number {
  let st;
  try { st = lstatSync(path); } catch { return 0; }
  return st.isDirectory() ? readdirSync(path).reduce((n, name) => n + sizeOf(join(path, name)), 0) : st.size;
}

/** Whether a copy from `from` into `dir` takes no room: a clone on APFS (one volume) and btrfs (`staging.ts` asks for one), a
 *  second name on Windows. */
function clonesTo(from: string, dir: string, platform: NodeJS.Platform): boolean {
  try {
    if (platform === "darwin") return statSync(from).dev === statSync(dir).dev;
    if (platform === "win32") return canLink(from, dir);
    if (platform === "linux") return [from, dir].every((p) => statfsSync(p).type === 0x9123683e);
  } catch { /* the disk can't say: the room is asked for */ }
  return false;
}

/** The steps on a copy's files, each waiting for a held one. */
interface Steps { rename(from: string, to: string): Waits<void>; remove(path: string): Waits<void>; check(path: string, step: () => Waits<void>): Waits<void> }
/** A staged file's check, as the staging asks for it: with the thread held (`placeEngine`) or free (`placeEngineAsync`). */
type StagedCheck = (staged: string, file: string) => Waits<void>;
const asked = (check: ((staged: string, file: string) => void | Promise<void>) | undefined): StagedCheck | undefined => (check === undefined ? undefined
  : (staged, file) => answerTo<void>({
    // A check whose answer comes later can't be had here, and a file no check has answered for is never placed.
    now: () => { if ((check(staged, file) as unknown) instanceof Promise) throw new Error(`${file}'s check has no answer yet`); },
    later: async () => { await check(staged, file); },
  }));

/** `fs` with every step waiting for a held file, all of them on one budget. A new one is made for each part of a placement that must have
 *  its own time (putting the old set back is never short of it because the swap used it up). */
function patient(fs: EngineFs, platform: NodeJS.Platform): Steps {
  const wait = heldWork({ platform });
  return { rename: (from, to) => wait(from, function* () { fs.rename(from, to); }), remove: (p) => wait(p, function* () { fs.remove(p); }), check: wait };
}

/** Places a copy: stages `moss-core.new`, each sidecar's `.new` and `plugins.new` beside their places, checks every staged file
 *  (`verifyStaged` the engine, `verifySidecar` each sidecar: the bytes that will run are the ones checked), moves the old ones
 *  aside (`.old`: a running binary can be renamed on every OS but not overwritten on Windows; a good start of the new engine
 *  removes them, cli/self-update.ts `bootWasGood`, and the next install what is still there), moves the new ones in (sidecars, tree, engine) and writes the marker. Synchronous: a half-placed
 *  copy is never visible to a second caller, which waits on the install lock. The sources must be regular files whose real
 *  paths are inside `root` (a link out of the bundle names nothing) and a sidecar must sit beside the engine. Throws on any
 *  failure, leaving the old set as it was (a failed rename is undone) or restorable from `.old`. */
export function placeEngine(home: string, src: EngineSource, copy: EngineCopy, platform: NodeJS.Platform = process.platform, verifyStaged?: (staged: string) => void, verifySidecar?: (staged: string, file: string) => void, fs: EngineFs = realEngineFs): void {
  const { sleep } = fs;
  runHeld(swapSet(home, runHeld(stageSet(home, src, copy, platform, fs, asked(verifyStaged), asked(verifySidecar)), sleep), copy), sleep);
}

/** `placeEngine` with one step between the staging (every file copied and checked) and the first rename: `beforeSwap`, which
 *  the release switch uses to stop what runs from the installed tree (a bundled plugin's server started from a placed
 *  folder, registry/placed.ts: Windows can't rename a folder that holds a running program). It runs only once the new set
 *  is whole and checked, so a copy that is refused stops nothing. A rename that still fails is undone as `placeEngine`'s:
 *  the old set stays in use, and the step's answer (an undo) runs, so what it stopped runs again from the old set. The engine places
 *  its own next copy through this: a file held on Windows, and each staged file's check, are waited for with the main thread free, one after
 *  the other as in `placeEngine`, and every check has answered before the first rename. */
export async function placeEngineAsync(home: string, src: EngineSource, copy: EngineCopy, platform: NodeJS.Platform = process.platform, verifyStaged?: (staged: string) => void | Promise<void>, verifySidecar?: (staged: string, file: string) => void | Promise<void>, beforeSwap?: () => Promise<void | (() => void)>, fs: EngineFs = realEngineFs): Promise<void> {
  const run = <T>(work: Waits<T>): Promise<T> => runHeldAsync(work, fs.pause);
  const set = await run(stageSet(home, src, copy, platform, fs, asked(verifyStaged), asked(verifySidecar)));
  let undo: void | (() => void);
  try {
    undo = await beforeSwap?.();
  } catch (err) {
    await run(set.drop());
    throw err;
  }
  try {
    await run(swapSet(home, set, copy));
  } catch (err) {
    // The old set is still in place (swapSet put it back): what the step stopped for the swap runs again from it.
    try { undo?.(); } catch { /* the swap's own error is the one to answer */ }
    throw err;
  }
}

/** A set staged beside its places (`.new`) and checked: what `swapSet` moves in, and how to clear the staging. */
interface StagedSet {
  swaps: { dest: string; folder: boolean }[];
  stale: { dest: string; folder: boolean }[];
  /** The files' steps, waiting for a held file: a new budget at each call. */
  steps(): Steps;
  /** The set is in: the notes of its staging go. */
  end(): void;
  /** Clears the staging after a failure: never throws, so the failure's own error is the one that is said. */
  drop(): Waits<void>;
}

function* stageSet(home: string, src: EngineSource, copy: EngineCopy, platform: NodeJS.Platform, fs: EngineFs, verifyStaged?: StagedCheck, verifySidecar?: StagedCheck): Waits<StagedSet> {
  const from = resolveSource(src, platform);
  const specs = src.specs ?? engineSidecars(platform);
  const bin = engineBinaryPath(home, platform);
  const plugins = engineTreePath(home);
  const sidecars = from.sidecars.map((s) => ({ ...s, dest: join(dirname(bin), s.file) }));
  mkdirSync(dirname(bin), { recursive: true });
  const staged = [bin, ...sidecars.map((s) => s.dest), plugins];
  // An optional sidecar an earlier copy installed that this bundle doesn't carry: named exactly (the known optional names of
  // this OS, in the engine's own folder), never found by a pattern, and only a regular file (a folder entry: only a real
  // directory); a link planted there is left.
  const carried = new Set(sidecars.map((s) => s.file));
  // Only when the engine's folder itself is a plain folder (not a link to somewhere else).
  const binDirPlain = ((): boolean => { try { return lstatSync(dirname(bin)).isDirectory(); } catch { return false; } })();
  const stale = !binDirPlain ? [] : specs.filter((x) => x.optional === true && !carried.has(x.file)).map((x) => ({ dest: join(dirname(bin), x.file), folder: x.folder === true }));
  const steps = (): Steps => patient(fs, platform);
  const { remove, check } = steps();
  const staging = new Staging(home, copy, remove, platform === "win32" && fs.copy === undefined ? { ...fs, copy: linkOrCopy } : fs);
  const drop = function* (): Waits<void> {
    const { remove } = steps();
    // First its notes: what stays because it is held is never taken over.
    try { staging.end(); } catch { /* the files below go all the same */ }
    for (const d of staged) { try { yield* remove(`${d}.new`); } catch { /* still held: the next install clears it first */ } }
  };
  for (const d of staged) yield* remove(`${d}.old`);
  if (!staging.goesOn) for (const d of staged) yield* remove(`${d}.new`);
  for (const d of stale) {
    yield* remove(`${d.dest}.old`);
    if (d.folder) yield* remove(`${d.dest}.new`);
  }
  try {
    // Asked before the first byte, so a full disk is said with what is missing and not found out half way through.
    if (!(fs.clones ?? ((a, b) => clonesTo(a, b, platform)))(from.binary, dirname(bin))) {
      const whole = [from.binary, ...sidecars.map((s) => s.from), ...(from.tree !== undefined ? [from.tree] : [])].reduce((n, p) => n + sizeOf(p), 0);
      const need = whole - staged.reduce((n, d) => n + sizeOf(`${d}.new`), 0) + ROOM_OVER;
      const free = (fs.free ?? freeBytesOn)(dirname(bin));
      if (free !== undefined && need > free) throw new NoRoomForEngine(need - free, dirname(bin));
    }
    yield* staging.file(basename(bin), from.binary, `${bin}.new`, 0o755);
    // The bytes that will run are the ones checked: the staged copy, not the path it came from. (The check starts it: held, it is waited for.)
    if (verifyStaged !== undefined) yield* check(`${bin}.new`, () => verifyStaged(`${bin}.new`, basename(bin)));
    for (const s of sidecars) {
      if (s.folder) {
        yield* remove(`${s.dest}.new`);
        copyFolder(s.from, `${s.dest}.new`);
      } else {
        yield* staging.file(s.file, s.from, `${s.dest}.new`, 0o755);
      }
      if (verifySidecar !== undefined) yield* verifySidecar(`${s.dest}.new`, s.file);
    }
    if (from.tree !== undefined) yield* staging.folder("plugins", from.tree, `${plugins}.new`);
  } catch (err) {
    yield* drop();
    throw err;
  }
  const swaps = [...sidecars.map((s) => ({ dest: s.dest, folder: s.folder })), ...(from.tree !== undefined ? [{ dest: plugins, folder: false }] : []), { dest: bin, folder: false }];
  return { swaps, stale, steps, drop, end: () => staging.end() };
}

/** Moves a staged set in (sidecars, tree, engine), the old ones aside as `.old`, and writes the marker; a failure is undone. */
function* swapSet(home: string, { swaps, stale, steps, drop, end }: StagedSet, copy: EngineCopy): Waits<void> {
  const { rename } = steps();
  const done: { dest: string; hadOld: boolean }[] = [];
  try {
    for (const { dest, folder } of swaps) {
      // A folder is there when anything is at its place (a link is renamed aside like the folder it stands for), a file when it resolves.
      const hadOld = folder ? ((): boolean => { try { lstatSync(dest); return true; } catch { return false; } })() : existsSync(dest);
      if (hadOld) yield* rename(dest, `${dest}.old`);
      done.push({ dest, hadOld });
      yield* rename(`${dest}.new`, dest);
    }
    for (const { dest, folder } of stale) {
      let real = false;
      try { const st = lstatSync(dest); real = folder ? st.isDirectory() : st.isFile(); } catch { /* not there: nothing to remove */ }
      if (!real) continue;
      yield* rename(dest, `${dest}.old`);
      done.push({ dest, hadOld: true });
    }
    yield* writeEngineMarker(home, copy, rename);
  } catch (err) {
    const back = steps();
    for (const d of done.reverse()) {
      try {
        yield* back.remove(d.dest);
        if (d.hadOld) yield* back.rename(`${d.dest}.old`, d.dest);
      } catch { /* what could not be put back stays as `.old`, which the next install makes room of */ }
    }
    yield* drop();
    throw err;
  }
  try { end(); } catch { /* the set is in; the next copy starts its own notes */ }
}

// ---- which copies are taken ----

/** The requirement an engine binary must meet on macOS: its own identifier, Apple's chain, MOSS's team, and for the dist
 *  build a Developer ID leaf (without it only when this daemon is itself not Developer ID signed: a checkout or the dev-
 *  signed alpha, which would otherwise refuse every copy). */
export function engineCopyRequirement(profile: MossProfile, developerId: boolean, identifier: { readonly dist: string; readonly dev: string } = { dist: "com.waifucave.moss.core", dev: "com.waifucave.moss.core.dev" }): string {
  const id = profile === "dist" ? identifier.dist : identifier.dev;
  return `identifier "${id}" and anchor apple generic${developerId ? ` and ${DEVELOPER_ID_CLAUSES}` : ""} and certificate leaf[subject.OU] = "${MOSS_TEAM_ID}"`;
}

/** The requirement a sidecar must meet on macOS: the engine's, under the sidecar's own identifier (a folder entry's is its
 *  own too). `specs` is the list of entries the copy knows, `engineSidecars(platform)` by default. */
export function sidecarCopyRequirement(profile: MossProfile, developerId: boolean, file: string, platform: NodeJS.Platform = "darwin", specs: readonly SidecarSpec[] = engineSidecars(platform)): string {
  const spec = specs.find((s) => s.file === file);
  if (spec === undefined) throw new Error(`${file} isn't one of the files placed beside the engine`);
  return engineCopyRequirement(profile, developerId, spec.identifier);
}

/** The requirement an app bundle must meet on macOS before the host is launched from it: either app's identifier. */
export function appBundleRequirement(profile: MossProfile, developerId: boolean): string {
  const real = profile === "dist" ? ["com.waifucave.moss", "com.waifucave.moss.code"] : ["com.waifucave.moss.dev", "com.waifucave.moss.code.dev"];
  // A test-marked build (compiled out of a real one, the ids with it): the test twin's own ids too, spelled out in the folded branch (scripts/test-build.ts TEST_TWIN_IDENTIFIERS).
  const ids = typeof __MOSS_TEST_BUILD__ === "string" ? [...real, "com.waifucave.moss-test-twin.moss", "com.waifucave.moss-test-twin.code"] : real;
  return `(${ids.map((i) => `identifier "${i}"`).join(" or ")}) and anchor apple generic${developerId ? ` and ${DEVELOPER_ID_CLAUSES}` : ""} and certificate leaf[subject.OU] = "${MOSS_TEAM_ID}"`;
}

/** `codesign --verify` of a path against a requirement: a STATIC check of the file as it is on disk (`--strict`), the one
 *  macOS gives for a path no process runs yet. False on any failure, never throws. */
export type CodeCheck = (path: string, requirement: string) => boolean;

export const codesignCheck: CodeCheck = (path, requirement) => {
  try {
    const r = spawnSync(CODESIGN, codesignArgs(path, requirement), { timeout: CODESIGN_MS, stdio: "ignore", env: CODESIGN_ENV });
    return r.status === 0;
  } catch {
    return false;
  }
};
const CODESIGN = "/usr/bin/codesign", CODESIGN_MS = 30_000, CODESIGN_ENV = { PATH: "/usr/bin:/bin" };
const codesignArgs = (path: string, requirement: string): string[] => ["--verify", "--strict", `-R=${requirement}`, path];

/** How a check's program is run with the thread free (tests give their own). On Windows beside the main thread: starting a program holds the thread that starts
 *  it for as long as the disk takes to read it, and a new engine is some 100 MB. Throws where it can't be started, when asked to. */
export type RunsLater = (command: string, args: readonly string[], o: { env: Record<string, string>; limitMs: number; startThrows?: true }) => Promise<ProgramAnswer>;
const runLater: RunsLater = async (command, args, o) => {
  if (process.platform !== "win32") return await programAnswerLater(command, args, o);
  const r = await runHelper([command, ...args], { env: o.env, timeoutMs: o.limitMs });
  if (r.notStarted !== undefined && o.startThrows === true) throw Object.assign(new Error(r.stderr), { code: r.notStarted });
  return { code: r.timedOut === true || r.notStarted !== undefined ? null : r.code, stdout: r.stdout };
};

export interface CopyPolicy {
  platform: NodeJS.Platform;
  profile: MossProfile;
  /** True when this daemon is Developer ID signed (so a dist copy must be too). */
  developerId: boolean;
  /** The apps' records (`ReleaseHome.apps()`), which every OS holds a path to. */
  records(): readonly AppInstallRecord[];
  check?: CodeCheck;
  /** The entries beside the engine this policy knows (default: `engineSidecars` of `platform`). */
  specs?: readonly SidecarSpec[];
  /** `<binary> --version`'s first line, or undefined (default: runs it with PATH alone, for at most 10 s). */
  versionOf?(binary: string): string | undefined;
  /** What runs `codesign` and `--version` where they are waited for with the thread free (default: the real one). */
  later?: RunsLater;
}

/** The code check of `path`, as a question: `policy.check` or `codesign`. */
const codeCheckOf = (path: string, requirement: string, policy: CopyPolicy): Asks<boolean> => {
  const own = policy.check;
  return own !== undefined ? { now: () => own(path, requirement), later: async () => own(path, requirement) } : {
    now: () => codesignCheck(path, requirement),
    later: async () => { try { return (await (policy.later ?? runLater)(CODESIGN, codesignArgs(path, requirement), { env: CODESIGN_ENV, limitMs: CODESIGN_MS })).code === 0; } catch { return false; } },
  };
};
const versionAskedOf = (binary: string, policy: CopyPolicy): Asks<string | undefined> => {
  const own = policy.versionOf;
  return own !== undefined ? { now: () => own(binary), later: async () => own(binary) } : { now: () => engineVersionOf(binary), later: () => engineVersionLater(binary, policy.later ?? runLater) };
};

/**
 * Whether the engine may take an engine copy from, or start the host from, `bundlePath`: an absolute path that exists and
 * is the bundle some app RECORDED; for the host on macOS also one whose signature meets the requirement (the bundle
 * itself). An engine copy's signature and version are checked on the STAGED file (`verifyStagedEngine`, so the bytes
 * checked are the bytes that run). Windows and Linux have no signature to ask of a path (peer-signature.ts says why), so a
 * recorded path is the whole check there: a record is written only by the app or by the engine for a connected app
 * (`release.record`), and the home's default-deny keeps every runner from writing it. `reason` is for the log and the
 * refusal, never a path's content.
 */
export function copyAcceptable(bundlePath: string, what: "engine" | "host", policy: CopyPolicy): { ok: true } | { ok: false; reason: string } {
  if (!isAbsolute(bundlePath) || !existsSync(bundlePath)) return { ok: false, reason: "that path isn't there" };
  if (!policy.records().some((r) => r.bundlePath === bundlePath)) return { ok: false, reason: "no app recorded that path" };
  if (what === "host" && policy.platform === "darwin" && !(policy.check ?? codesignCheck)(bundlePath, appBundleRequirement(policy.profile, policy.developerId))) {
    return { ok: false, reason: "its code signature isn't MOSS's" };
  }
  return { ok: true };
}

/** The check on a staged engine binary, before it takes the engine's place: on macOS its code requirement, on every OS
 *  that it says it is `release` (`moss <release>`, the way a server update checks its new binary). Throws the refusal. */
export function verifyStagedEngine(staged: string, release: string, policy: CopyPolicy): void {
  runHeld(stagedEngineCheck(staged, release, policy));
}

/** `verifyStagedEngine` with the thread free while `codesign` and the new engine answer, for the engine itself. */
export function verifyStagedEngineAsync(staged: string, release: string, policy: CopyPolicy): Promise<void> {
  return runHeldAsync(stagedEngineCheck(staged, release, policy));
}

function* stagedEngineCheck(staged: string, release: string, policy: CopyPolicy): Waits<void> {
  if (policy.platform === "darwin" && !(yield* answerTo(codeCheckOf(staged, engineCopyRequirement(policy.profile, policy.developerId), policy)))) {
    throw new Error("the engine copy's code signature isn't MOSS's");
  }
  const said = yield* answerTo(versionAskedOf(staged, policy));
  const m = said === undefined ? null : /^moss (\S+)/.exec(said);
  if (m === null || m[1] !== release) throw new Error(`the engine copy says ${said === undefined ? "nothing" : JSON.stringify(said.slice(0, 60))}, not release ${release}`);
}

/** The check on a staged sidecar, before the set takes its place: on macOS its own code requirement (`policy.check`, the same
 *  seam as the engine's; a folder entry's is asked of the staged folder). Elsewhere there is no signature to ask of a file (the engine's own check says why), and the
 *  source rules of `placeEngine` are the check. Throws the refusal. */
export function verifyStagedSidecar(staged: string, file: string, policy: CopyPolicy): void {
  runHeld(stagedSidecarCheck(staged, file, policy));
}

/** `verifyStagedSidecar` with the thread free while `codesign` answers, for the engine itself. */
export function verifyStagedSidecarAsync(staged: string, file: string, policy: CopyPolicy): Promise<void> {
  return runHeldAsync(stagedSidecarCheck(staged, file, policy));
}

function* stagedSidecarCheck(staged: string, file: string, policy: CopyPolicy): Waits<void> {
  if (policy.platform === "darwin" && !(yield* answerTo(codeCheckOf(staged, sidecarCopyRequirement(policy.profile, policy.developerId, file, policy.platform, policy.specs), policy)))) {
    throw new Error(`${file}'s code signature isn't MOSS's`);
  }
}

/** Why the set under `<home>/bin/daemon/` is not whole, or undefined when it is: every file a copy places is there as a plain
 *  file (a folder entry: as a folder), never a link, and, on macOS, meets its code requirement as it sits on disk. What decides that an installed copy of the
 *  same release and build is placed again (`EngineReleaseHome`'s `intact`). */
export function installedSetProblem(home: string, policy: CopyPolicy): string | undefined {
  const check = policy.check ?? codesignCheck;
  const specs = policy.specs ?? engineSidecars(policy.platform);
  const files = [
    { path: engineBinaryPath(home, policy.platform), name: engineBinaryName(policy.platform), requirement: engineCopyRequirement(policy.profile, policy.developerId), folder: false, optional: false },
    ...specs.map((s) => ({ path: join(dirname(engineBinaryPath(home, policy.platform)), s.file), name: s.file, requirement: sidecarCopyRequirement(policy.profile, policy.developerId, s.file, policy.platform, specs), folder: s.folder === true, optional: s.optional === true })),
  ];
  for (const f of files) {
    let plain = false, there = false;
    try {
      const st = lstatSync(f.path);
      there = true;
      plain = (f.folder ? st.isDirectory() : st.isFile()) && !st.isSymbolicLink();
    } catch { /* missing */ }
    // A folder entry is absent only when nothing is at its place: a file or a link there is not an absent optional one.
    if (!plain && !(f.folder ? there : existsSync(f.path)) && f.optional) continue;
    if (!plain) return `${f.name} is missing from ${dirname(f.path)}`;
    if (policy.platform === "darwin" && !check(f.path, f.requirement)) return `${f.name}'s code signature isn't MOSS's`;
  }
  return undefined;
}

declare const __MOSS_TEST_BUILD__: string | false | undefined;

/** The environment `<binary> --version` runs in: PATH alone (a staged file is given nothing of this process's). A TEST-MARKED build
 *  also hands on the two variables a test-marked engine needs to start at all (its throwaway keychain file and the temp HOME:
 *  startup-guard.ts `testBuildStartRefusal`, which refuses even `--version` without them), so the real install path can be run on
 *  a packaged test pair; a release build is compiled without that branch (`__MOSS_TEST_BUILD__` is false there). */
export function engineVersionEnv(source: Record<string, string | undefined>, testBuild: boolean = typeof __MOSS_TEST_BUILD__ === "string", platform: NodeJS.Platform = process.platform): Record<string, string> {
  const env: Record<string, string> = { PATH: source.PATH ?? source.Path ?? "" };
  if (platform === "win32") { for (const k of ["SystemRoot", "windir"]) if (source[k] !== undefined) env[k] = source[k]!; }
  if (testBuild) { for (const k of [TEST_KEYCHAIN_ENV, "HOME"]) if (source[k] !== undefined && source[k] !== "") env[k] = source[k]!; }
  return env;
}

/** `<binary> --version`, run in `engineVersionEnv` for at most 10 s: its first line, or undefined when it failed. On Windows a file that can't
 *  be started because another program holds it is thrown as it is, for the caller's wait (`heldSteps`); an answer, right or wrong, is taken as it is. */
export function engineVersionOf(binary: string): string | undefined {
  try {
    return versionIn(programAnswer(binary, ["--version"], { env: engineVersionEnv(process.env), limitMs: VERSION_MS, startThrows: true }));
  } catch (err) {
    if (isHeldError(err)) throw err;
    return undefined;
  }
}
const VERSION_MS = 10_000;
const versionIn = (r: ProgramAnswer): string | undefined => (r.code === 0 ? r.stdout.trim().split("\n")[0] : undefined);

/** `engineVersionOf` with the thread free. */
async function engineVersionLater(binary: string, run: RunsLater): Promise<string | undefined> {
  try {
    return versionIn(await run(binary, ["--version"], { env: engineVersionEnv(process.env), limitMs: VERSION_MS, startThrows: true }));
  } catch (err) {
    if (isHeldError(err)) throw err;
    return undefined;
  }
}

/**
 * Stages the engine a bundle carries, and every file beside it, in a scratch folder under the home's `bin/` and runs the
 * staged-copy checks on them (the code requirement on macOS for each, and `--version` saying the release for the engine),
 * then removes the scratch. `release.bring` runs it BEFORE it waits for idle or stops anything, so a copy that would be
 * refused is refused at once, not after the person has waited or pressed "Switch now". The swap checks the bytes again at
 * `placeEngine` (the bytes that run are the ones checked last). Throws the refusal.
 */
export function verifyBundleEngine(home: string, bundlePath: string, release: string, policy: CopyPolicy): void {
  runHeld(stagedBundleCheck(home, bundlePath, release, policy));
}

/** `verifyBundleEngine` for the engine itself: a held file, `codesign` and the new engine's answer are waited for with the main thread free. */
export function verifyBundleEngineAsync(home: string, bundlePath: string, release: string, policy: CopyPolicy): Promise<void> {
  return runHeldAsync(stagedBundleCheck(home, bundlePath, release, policy));
}

function* stagedBundleCheck(home: string, bundlePath: string, release: string, policy: CopyPolicy): Waits<void> {
  const src = locateEngineIn(bundlePath, policy.platform, policy.specs);
  if (src === undefined) throw new Error("no engine to find in that bundle");
  const scratch = join(home, "bin", `.verify-${process.pid}`);
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  try {
    const from = resolveSource({ binary: src.binary, sidecars: src.sidecars, root: bundlePath, ...(policy.specs !== undefined ? { specs: policy.specs } : {}) }, policy.platform);
    const staged = join(scratch, engineBinaryName(policy.platform));
    cpSync(from.binary, staged);
    chmodSync(staged, 0o755);
    yield* heldWork({ platform: policy.platform })(staged, () => stagedEngineCheck(staged, release, policy));
    for (const s of from.sidecars) {
      const sidecar = join(scratch, s.file);
      if (s.folder) {
        copyFolder(s.from, sidecar);
      } else {
        cpSync(s.from, sidecar);
        chmodSync(sidecar, 0o755);
      }
      yield* stagedSidecarCheck(sidecar, s.file, policy);
    }
  } finally {
    // Its engine just ran: Windows may hold the file a moment longer. The check's own answer is the one that counts, so a scratch that stays
    // held is left (`engine reset` clears `.verify-*`).
    try { yield* heldSteps({ platform: policy.platform })(scratch, () => rmSync(scratch, { recursive: true, force: true })); } catch { /* left */ }
  }
}
