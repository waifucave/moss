// The bundled plugins the registry loads (#259's rule; B-M2's dev layout). Each bundled top-level plugin is read once through
// `readBundledPlugin` (every file's size and hash against the manifest, and nothing in its folder the manifest doesn't name),
// and the verified bytes are written into a private copy under the MOSS home's `run/` (which no runner writes). The
// registry's `bundledDirs` is that copy, so a file swapped in the app's resources after the check changes nothing that runs.
//
// The one exception is a plugin's PLACED folders (registry/placed.ts): the folders its build staged from another project
// (an editor's server, an editor's web build), which its own list `moss.placed.json` names. They are used where the build's
// copy keeps them (`<home>/bin/plugins/<id>/…`, read-only to every runner: fence/layout.ts `selfUpdateDirs`; or the dev
// stage under `run/`) and are never opened, read or copied at a start: their files keep the digests the compiled-in
// manifest has, under their real paths there, and whatever uses one checks it against those (a server's or a spawn's
// program folder on its first start, `resolveStagedProgramAsync`). So a start costs the same with them as without them,
// and their bytes are in the home once.
//
// Where the manifest comes from:
// * an installed core (compiled, the dist profile): the one compiled into it (`bundledManifest()`), over the folder
//   `bundledPluginsDir` finds by layout;
// * the dev profile, or a core run from source: the dev stage, `<home>/run/dev-bundled/`, which `buildDevBundledPlugins`
//   makes from the repository's `plugins/` with `buildPluginForShipping({ dev: true, bundled: true })` and measures. A
//   dist core never reads a dev stage. So in a dev run, the checkout's own `plugins/` is what counts as bundled: a local
//   edit to `plugins/alpha` is MOSS's own there (its model asks nothing, `stagedBotChoice`).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  BUNDLED_MANIFEST_FILE, bundledPluginIds, bundledReadWidth, formatBundledManifest, measureBundledTree, parseBundledManifest, readBundledFile, readBundledFileAsync, readBundledPlugin, readBundledPluginAsync,
  type BundledManifest, type BundledRead,
} from "../bundled-plugins-dir";
import { FILE_PIECE, writeFileInPiecesSync } from "../file-pieces";
import { lateSteps, type LateSteps, type Step } from "../late-steps";
import { realPathSync } from "../real-path";
import { inPlaced, parsePlacedList, PLACED_FILE } from "./placed";
import { buildPluginForShipping, hostShipTarget, type StagedFolder } from "./ship";
import { parseJsonc } from "@waifucave/moss-plugin-sdk";

/** The private copy of the verified bundled plugins (the registry's `bundledDirs`). */
export function stagedBundledDir(mossHome: string): string {
  return join(mossHome, "run", "bundled-plugins");
}

/** The dev stage: `plugins/` (each top-level plugin built for this computer) and the manifest measured from it. */
export function devBundledDir(mossHome: string): string {
  return join(mossHome, "run", "dev-bundled");
}

/** What a staging did: the copy's folder (undefined when the manifest names no plugin), the plugins staged and refused, every
 *  verified file's digest by its real path (a copied file's in the copy, a placed file's where it is used: the compiled-in
 *  manifest's), what it read and wrote (each copied file is read once and written once), what it left in place (not read),
 *  and, by top plugin, the folders used in place and the real path of the tree they are in. */
export interface StageResult {
  dir: string | undefined;
  staged: string[];
  refused: string[];
  digests: ReadonlyMap<string, string>;
  written: { files: number; bytes: number };
  placed: { files: number; bytes: number };
  /** By top plugin id: its folders used in place (relative to its top folder) and the real path of its tree there. */
  inPlace: ReadonlyMap<string, { tree: string; folders: readonly string[] }>;
}

/** A plugin's list, as read: its folders, nothing (no list, or one that can't be read: copied as before, said in the log),
 *  or a refusal of the plugin (a list that isn't one). */
type ListOf = { folders: string[]; note?: string } | { refusal: string };

function listFrom(id: string, read: BundledRead | undefined): ListOf {
  if (read === undefined) return { folders: [], note: "no list" };
  if (!read.ok) return { folders: [], note: `its list can't be read (${read.refusal})` };
  const list = parsePlacedList(read.bytes);
  if (!list.ok) return { refusal: `${id}: ${list.reason}` };
  return { folders: list.folders };
}

const listRel = (id: string): string => `${id}/${PLACED_FILE}`;

/** Every staging's bookkeeping: the plugins, the copy's files, the placed ones' digests (from the manifest, never read). */
class Tally {
  constructor(readonly manifest: BundledManifest) {}
  readonly digests = new Map<string, string>();
  readonly written = { files: 0, bytes: 0 };
  readonly placed = { files: 0, bytes: 0 };
  readonly inPlace = new Map<string, { tree: string; folders: readonly string[] }>();
  readonly verified: string[] = [];
  readonly staged: string[] = [];
  readonly refused: string[] = [];
  readonly notes: string[] = [];
  readonly placedNames: string[] = [];
  /** Plugins that name no list: copied whole, as every plugin was before. */
  unlisted = 0;

  /** A placed folder's files: their digests from the compiled-in manifest, by their real path in `source`, never read. */
  place(id: string, folders: readonly string[], manifest: BundledManifest, source: string): void {
    if (folders.length === 0) return;
    const tree = join(source, id);
    this.inPlace.set(id, { tree, folders: [...folders] });
    for (const [rel, e] of Object.entries(manifest.files)) {
      if (!rel.startsWith(`${id}/`) || !inPlaced(folders, rel.slice(id.length + 1))) continue;
      this.digests.set(join(source, ...rel.split("/")), e.sha256);
      this.placed.files++;
      this.placed.bytes += e.size;
    }
    this.placedNames.push(...folders.map((f) => `${id}/${f}`));
  }

  result(dir: string | undefined, out: string | undefined): StageResult {
    if (out !== undefined) for (const rel of this.verified) this.digests.set(join(out, ...rel.split("/")), this.manifest.files[rel]!.sha256);
    return { dir, staged: this.staged, refused: this.refused, digests: this.digests, written: this.written, placed: this.placed, inPlace: this.inPlace };
  }

  /** One line for the log when a folder is used in place or a list couldn't be read: what is in place, how many plugins name no
   *  list (copied whole, as before), and the lists not read. A plugin whose build stages folders always ships its list
   *  (ship.ts `placedListProblems`), so a missing list is the common case and says nothing on its own. */
  line(): string | undefined {
    if (this.placedNames.length === 0 && this.notes.length === 0) return undefined;
    return `in place: ${this.placedNames.join(", ") || "none"} (${this.placed.files} files, not read); no list: ${this.unlisted} plugins, copied whole${this.notes.length > 0 ? `; a list not read, copied whole: ${this.notes.join(", ")}` : ""}`;
  }
}

/** Copies every bundled plugin that verifies against `manifest` into `out`, replacing what was there, and returns `out`
 *  (undefined when the manifest names none). A plugin that fails is left out with its refusal, never copied in part.
 *  `digests` holds each copied file's SHA-256 by its real path, as verified: the plugin host runs a bundled plugin's
 *  entry only from bytes that match it (#322's review, S2), so a file rewritten after staging doesn't run. A plugin's
 *  placed folders (`moss.placed.json`) are not read or copied: their digests are the manifest's, under `root`. */
export function stageBundledPlugins(o: { root: string; manifest: BundledManifest; out: string; log?: (line: string) => void }): StageResult {
  const ids = bundledPluginIds(o.manifest);
  rmSync(o.out, { recursive: true, force: true });
  const t = new Tally(o.manifest);
  if (ids.length === 0) return t.result(undefined, undefined);
  const tmp = `${o.out}.tmp-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true, mode: 0o700 });
  let source: string | undefined;
  try {
    for (const id of ids) {
      const list = listFrom(id, Object.hasOwn(o.manifest.files, listRel(id)) ? readBundledFile(o.root, listRel(id), o.manifest) : undefined);
      if ("refusal" in list) {
        t.refused.push(list.refusal);
        o.log?.(`bundled plugin refused: ${list.refusal}`);
        continue;
      }
      if (list.note === "no list") t.unlisted++;
      else if (list.note !== undefined) t.notes.push(`${id} (${list.note})`);
      const read = readBundledPlugin(o.root, id, o.manifest, list.folders.length === 0 ? undefined : (rel) => inPlaced(list.folders, rel.slice(id.length + 1)));
      if (!read.ok) {
        t.refused.push(read.refusal);
        o.log?.(`bundled plugin refused: ${read.refusal}`);
        continue;
      }
      for (const [rel, bytes] of read.files) {
        const file = join(tmp, ...rel.split("/"));
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        // A file that is executable in the bundled tree (a helper app's binary) stays executable for its owner.
        writeFileInPiecesSync(file, bytes, { mode: read.executable.has(rel) ? 0o700 : 0o600 });
        t.written.files++;
        t.written.bytes += bytes.length;
        t.verified.push(rel);
      }
      if (list.folders.length > 0) t.place(id, list.folders, o.manifest, (source ??= realPathSync(o.root)));
      t.staged.push(id);
    }
    renameSync(tmp, o.out);
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
  const line = t.line();
  if (line !== undefined) o.log?.(line);
  return t.result(o.out, realPathSync(o.out));
}

/** The engine stopped while the bundled trees were being staged or built: nothing more was written, and the tmp folder went. */
export class BundledStageStopped extends Error {
  constructor() {
    super("the engine stopped while the bundled plugins were being staged");
    this.name = "BundledStageStopped";
  }
}

/** Recheck the private copy against this build's manifest. No saved index, version file or path
 *  chooses what to trust or replace. A miss goes through the full staging path below. */
async function reuseBundled(o: { root: string; manifest: BundledManifest; out: string }, ids: string[], stopped: () => void, step: Step): Promise<Tally | undefined> {
  const t = new Tally(o.manifest);
  try {
    if (!(await step("look at the copy there is", () => lstat(o.out))).isDirectory()) return;
    const entries = await step("list the copy there is", () => readdir(o.out, { withFileTypes: true }));
    if (entries.length !== ids.length || entries.some((e) => !e.isDirectory() || !ids.includes(e.name))) return;
    let source: string | undefined;
    for (const id of ids) {
      stopped();
      const rel = listRel(id);
      const list = listFrom(id, Object.hasOwn(o.manifest.files, rel) ? await readBundledFileAsync(o.out, rel, o.manifest, step) : undefined);
      if ("refusal" in list) return;
      if (list.note === "no list") t.unlisted++;
      else if (list.note !== undefined) return;
      // The private copy must contain no placed files, even if they belong to the build.
      const copied = list.folders.length === 0 ? o.manifest : {
        files: Object.fromEntries(Object.entries(o.manifest.files).filter(([path]) =>
          path.startsWith(`${id}/`) && !inPlaced(list.folders, path.slice(id.length + 1)))),
      };
      const read = await readBundledPluginAsync(o.out, id, copied, undefined, bundledReadWidth("existing"), step);
      if (!read.ok) return;
      for (const path of read.files.keys()) t.verified.push(path);
      if (list.folders.length > 0) t.place(id, list.folders, o.manifest, (source ??= await realpath(o.root)));
      t.staged.push(id);
    }
    return t;
  } catch (err) {
    if (err instanceof BundledStageStopped || err instanceof Superseded) throw err;
    return;
  }
}

/** Another try of the same staging has published its copy (or took over the copy's place): this one ends, and its tmp folder goes. */
class Superseded extends Error {}

/** One step of at most `FILE_PIECE` bytes that has been away this long counts as one that doesn't come back: the staging is
 *  begun again beside it, in a tmp folder of its own. A slow disk brings its pieces back long before. */
export const STAGE_AGAIN_MS = 60_000;
/** The first try and two more. After them the staging goes on waiting for any of the three, and the log goes on saying for what. */
const STAGE_TRIES = 3;

/** What the tries of one staging share. */
interface Tries {
  begun: number;
  /** The try whose copy is, or is about to be, the staged one. */
  winner: number | undefined;
  /** The old copy is gone, so no later try touches its place before it publishes. */
  cleared: boolean;
  /** A try is removing the old copy or putting its own there: no other may begin meanwhile. */
  inPlaceOfOut: boolean;
}

type StageAsync = { root: string; manifest: BundledManifest; out: string; log?: (line: string) => void; stopping?: () => boolean };

/** Writes a verified file; a large one in pieces: in one call it waits for the disk on Windows (file-pieces.ts), 20 s and more where
 *  something else reads it. */
async function writeStaged(file: string, rel: string, bytes: Uint8Array, mode: number, step: Step): Promise<void> {
  if (bytes.length <= FILE_PIECE) return step(`write ${rel} (${bytes.length} bytes)`, () => writeFile(file, bytes, { mode }));
  const handle = await step(`make ${rel}`, () => open(file, "w", mode));
  try {
    for (let at = 0; at < bytes.length;) {
      const from = at;
      const { bytesWritten } = await step(`write ${rel} (from byte ${from} of ${bytes.length})`, () => handle.write(bytes, from, Math.min(FILE_PIECE, bytes.length - from), from));
      if (bytesWritten === 0) throw new Error(`${rel}: nothing more was written after ${from} of ${bytes.length} bytes`);
      at += bytesWritten;
    }
  } finally {
    await step(`close ${rel}`, () => handle.close());
  }
}

/** How many files are written at once. On Windows a small file waits 15 to 20 ms for a disk that something else reads, and the copy has
 *  over a thousand; elsewhere they are written one by one, as they were. */
export function stageWriteWidth(platform: NodeJS.Platform = process.platform): 1 | 8 {
  return platform === "win32" ? 8 : 1;
}

/** One try: the private copy rechecked (the first try's alone), or every plugin read, checked and written into `tmp`, which then takes
 *  `out`'s place. Whatever try it is, every file's checks are the same. */
async function stageOnce(o: StageAsync, ids: string[], tries: Tries, n: number, step: Step): Promise<StageResult> {
  const stopped = (): void => {
    if (o.stopping?.() === true) throw new BundledStageStopped();
    if (tries.winner !== undefined && tries.winner !== n) throw new Superseded();
  };
  const publish = (): void => { stopped(); tries.winner = n; };
  if (n === 1) {
    const reused = await reuseBundled(o, ids, stopped, step);
    // A later try took over while a read of the copy was away: the copy's place is that one's now.
    if (tries.begun > 1) throw new Superseded();
    if (reused) {
      publish();
      const line = reused.line();
      if (line !== undefined) o.log?.(line);
      o.log?.(`reused ${reused.verified.length} files verified against the bundled manifest`);
      return reused.result(o.out, await step("find the copy's real path", () => realpath(o.out)));
    }
  }
  if (!tries.cleared) {
    tries.inPlaceOfOut = true;
    try { await step("remove the old copy", () => rm(o.out, { recursive: true, force: true })); } finally { tries.inPlaceOfOut = false; }
    tries.cleared = true;
  }
  const t = new Tally(o.manifest);
  const tmp = stageTmp(o.out, n);
  await step("remove an unfinished copy", () => rm(tmp, { recursive: true, force: true }));
  stopped();
  await step("make the copy's folder", () => mkdir(tmp, { recursive: true, mode: 0o700 }));
  const width = stageWriteWidth();
  let source: string | undefined;
  const sourceOf = async (): Promise<string> => (source ??= await step("find the build's real path", () => realpath(o.root)));
  try {
    for (const id of ids) {
      const list = listFrom(id, Object.hasOwn(o.manifest.files, listRel(id)) ? await readBundledFileAsync(o.root, listRel(id), o.manifest, step) : undefined);
      if ("refusal" in list) {
        t.refused.push(list.refusal);
        o.log?.(`bundled plugin refused: ${list.refusal}`);
        continue;
      }
      if (list.note === "no list") t.unlisted++;
      else if (list.note !== undefined) t.notes.push(`${id} (${list.note})`);
      const read = await readBundledPluginAsync(o.root, id, o.manifest, list.folders.length === 0 ? undefined : (rel) => inPlaced(list.folders, rel.slice(id.length + 1)), bundledReadWidth("new"), step);
      if (!read.ok) {
        t.refused.push(read.refusal);
        o.log?.(`bundled plugin refused: ${read.refusal}`);
        continue;
      }
      const files = [...read.files];
      for (let i = 0; i < files.length; i += width) {
        const some = files.slice(i, i + width);
        const ended = await Promise.allSettled(some.map(async ([rel, bytes]) => {
          const file = join(tmp, ...rel.split("/"));
          stopped();
          await step(`make the folder of ${rel}`, () => mkdir(dirname(file), { recursive: true, mode: 0o700 }));
          stopped();
          await writeStaged(file, rel, bytes, read.executable.has(rel) ? 0o700 : 0o600, step);
        }));
        // Every one of them has ended by here, so nothing more is written into a folder that goes.
        for (const r of ended) if (r.status === "rejected") throw r.reason;
        for (const [rel, bytes] of some) {
          t.written.files++;
          t.written.bytes += bytes.length;
          t.verified.push(rel);
        }
      }
      if (list.folders.length > 0) t.place(id, list.folders, o.manifest, await sourceOf());
      t.staged.push(id);
    }
    publish();
    tries.inPlaceOfOut = true;
    await step("put the copy in its place", () => rename(tmp, o.out));
  } catch (err) {
    await rm(tmp, { recursive: true, force: true });
    throw err;
  }
  const line = t.line();
  if (line !== undefined) o.log?.(line);
  return t.result(o.out, await step("find the copy's real path", () => realpath(o.out)));
}

const stageTmp = (out: string, n: number): string => `${out}.tmp-${process.pid}${n === 1 ? "" : `-${n}`}`;

/** The unfinished copies engines before this one left beside `out` (ended mid-copy): some 300 MB each, which nothing else removes. */
async function removeLeftCopies(out: string, stopping?: () => boolean): Promise<void> {
  const own = `${basename(out)}.tmp-${process.pid}`;
  for (const name of await readdir(dirname(out))) {
    if (stopping?.() === true) return;
    if (name.startsWith(`${basename(out)}.tmp-`) && name !== own && !name.startsWith(`${own}-`)) await rm(join(dirname(out), name), { recursive: true, force: true });
  }
}

/** `stageBundledPlugins` on node:fs/promises, for the daemon's start: the same order, the same all-or-nothing tmp folder,
 *  the same modes, refusals, log lines, `digests` and placed folders, but each file's I/O yields the event loop instead of
 *  holding it. With `stopping`, an engine that stops meanwhile ends it before its next folder, file or rename
 *  (`BundledStageStopped`).
 *
 *  A step that is late (a disk something else is reading holds one write for 20 s and more) is named in the log with its file while it
 *  is under way (late-steps.ts). One that stays away for `againMs` doesn't keep the plugins from the engine: the whole staging is begun
 *  again beside it, every check the same, in a tmp folder of its own, and the first copy that is whole is the staged one. `againMs` and
 *  `lateMs` are for tests: shorter waits. */
export async function stageBundledPluginsAsync(o: StageAsync & { againMs?: number; lateMs?: number }): Promise<StageResult> {
  if (o.stopping?.() === true) throw new BundledStageStopped();
  const ids = bundledPluginIds(o.manifest);
  if (ids.length === 0) {
    await rm(o.out, { recursive: true, force: true });
    return new Tally(o.manifest).result(undefined, undefined);
  }
  const againMs = o.againMs ?? STAGE_AGAIN_MS;
  const tries: Tries = { begun: 0, winner: undefined, cleared: false, inPlaceOfOut: false };
  /** The tries that haven't ended. */
  const live = new Map<number, LateSteps>();
  const { promise, resolve, reject } = Promise.withResolvers<StageResult>();
  const begin = (): void => {
    const n = ++tries.begun;
    const watch = lateSteps({
      say: (line) => o.log?.(`the staging${n === 1 ? "" : ` (try ${n})`}: ${line}`),
      ...(o.lateMs !== undefined ? { lateMs: o.lateMs } : {}),
      look: () => {
        if (n !== tries.begun || n === STAGE_TRIES || tries.inPlaceOfOut || tries.winner !== undefined || o.stopping?.() === true) return;
        const waits = [...live.values()].map((w) => w.oldest());
        if (waits.length === 0 || waits.some((w) => w === undefined || w.ms < againMs)) return;
        o.log?.(`the staging begins again in a folder of its own: this step hasn't come back for ${Math.round(waits.at(-1)!.ms / 1000)} s: ${waits.at(-1)!.what}`);
        begin();
      },
    });
    live.set(n, watch);
    stageOnce(o, ids, tries, n, watch.step).then(resolve, (err: unknown) => {
      live.delete(n);
      // Another took over: that one gives the result.
      if (err instanceof Superseded) return;
      // The step that was away came back with an error, and a newer try is at it: the staging is that one's.
      if (n < tries.begun && tries.winner !== n && !(err instanceof BundledStageStopped)) { o.log?.(`the staging (try ${n}) failed, try ${tries.begun} goes on: ${(err as Error).message}`); return; }
      // Any older one still waiting ends when its step comes back.
      tries.winner = n;
      reject(err);
    }).finally(() => watch.end());
  };
  begin();
  const staged = await promise;
  void removeLeftCopies(o.out, o.stopping).catch(() => undefined);
  return staged;
}

/** The dev stage's root and manifest, or undefined when there is none (or it's unreadable). */
export function devBundledSource(mossHome: string): { root: string; manifest: BundledManifest } | undefined {
  const dir = devBundledDir(mossHome);
  const file = join(dir, BUNDLED_MANIFEST_FILE);
  if (!existsSync(file)) return undefined;
  try {
    return { root: join(dir, "plugins"), manifest: parseBundledManifest(readFileSync(file, "utf8")) };
  } catch {
    return undefined;
  }
}

/** Builds the dev stage from the repository's `plugins/`: each of `ids` built for this computer as a release would
 *  build it (`dev: true` lets it copy natives from this checkout), then measured into the manifest beside them.
 *  Replaces the stage whole, or leaves the old one when a build fails. Returns how long it took and what it built. */
export async function buildDevBundledPlugins(o: { sources: string; ids: readonly string[]; mossHome: string; /** Folders a plugin's source has that the release would have staged (a pinned fetch's output), by plugin id: copied as they are. */ staged?: Readonly<Record<string, readonly StagedFolder[]>>; stopping?: () => boolean }): Promise<{ ms: number; built: string[] }> {
  const stopped = (): void => { if (o.stopping?.() === true) throw new BundledStageStopped(); };
  stopped();
  const started = performance.now();
  const target = hostShipTarget();
  if (target === undefined) throw new Error(`no release target builds for ${process.platform}-${process.arch}`);
  const dir = devBundledDir(o.mossHome);
  const tmp = `${dir}.tmp-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(join(tmp, "plugins"), { recursive: true, mode: 0o700 });
  try {
    for (const id of o.ids) {
      stopped();
      await buildPluginForShipping(join(o.sources, id), { target, out: join(tmp, "plugins", id), dev: true, bundled: true, ...(o.staged?.[id] !== undefined ? { staged: o.staged[id]! } : {}) });
    }
    stopped();
    writeFileSync(join(tmp, BUNDLED_MANIFEST_FILE), formatBundledManifest(measureBundledTree(join(tmp, "plugins"))), { mode: 0o600 });
    rmSync(dir, { recursive: true, force: true });
    renameSync(tmp, dir);
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
  return { ms: Math.round(performance.now() - started), built: [...o.ids] };
}

/** A bundled plugin's manifest bytes, only when its folder is inside this run's staged copy and the manifest still
 *  has the digest staging recorded for it; undefined otherwise (never throws). */
export function stagedManifest(o: { folder: string; stagedDir: string; digests: ReadonlyMap<string, string> | undefined }): Buffer | undefined {
  if (o.digests === undefined) return undefined;
  try {
    const root = realPathSync(o.stagedDir);
    const folder = realPathSync(o.folder);
    if (!(folder + sep).startsWith(root.endsWith(sep) ? root : root + sep)) return undefined;
    const manifest = realPathSync(join(folder, "moss.json"));
    const want = o.digests.get(manifest);
    if (want === undefined) return undefined;
    const bytes = readFileSync(manifest);
    return createHash("sha256").update(bytes).digest("hex") === want ? bytes : undefined;
  } catch {
    return undefined;
  }
}

/** What MOSS's own bundled plugin chose for its bot (its `contributes.bot` model tag), read from a staged
 *  folder's manifest as staging verified it, or undefined on any doubt: the folder must be inside the staged copy
 *  (`stagedBundledDir`, under `run/`, which no runner reads or writes), and the manifest's bytes, read once, must hash
 *  to the digest staging measured (`digests`, by real path); the choice is parsed from those same bytes. The bot side
 *  (`BotServiceOptions.bundledChoice`) exempts a loaded tag from the provider card only when it equals this, so what
 *  is exempt is a tag MOSS's verified bytes chose, never the id, the name or a manifest's claim.
 *
 *  In a dev run (`dev:daemon`, or a core run from source) the staged copy is built from this checkout's own
 *  `plugins/` (`devBundledSource`): a local edit to `plugins/alpha` is staged, verified and exempt there, as the
 *  checkout's owner is the one choosing. A dist core stages only the bytes its compiled manifest names. */
export function stagedBotChoice(o: { folder: string; stagedDir: string; digests: ReadonlyMap<string, string> | undefined }): { model?: string } | undefined {
  const bytes = stagedManifest(o);
  if (bytes === undefined) return undefined;
  try {
    const parsed = parseJsonc(bytes.toString("utf8"));
    if (!parsed.ok) return undefined;
    const bot = (parsed.value as { contributes?: { bot?: { model?: unknown } } } | null)?.contributes?.bot;
    if (bot === null || typeof bot !== "object") return undefined;
    const str = (v: unknown): v is string => typeof v === "string";
    const m = bot.model as { default?: unknown } | undefined;
    return {
      ...(m !== null && typeof m === "object" && str(m.default) ? { model: m.default } : {}),
    };
  } catch {
    return undefined;
  }
}

const mb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** The start's one evidence line for the staging (beside the step "plugins: stage the bundled trees", whose name stays as it
 *  is): how long it took, what it read and wrote, and this engine's memory (its peak so far and now). Cheap: counters the
 *  staging kept and the process's own figures, nothing read from the disk. */
export function stageEvidence(ms: number, r: Pick<StageResult, "written" | "placed">, mem: { peak?: number; now: number } = engineMemory()): string {
  return `stage evidence: ${ms} ms; read and wrote ${r.written.files} files (${mb(r.written.bytes)}); in place, not read: ${r.placed.files} files (${mb(r.placed.bytes)}); memory peak ${mem.peak === undefined ? "unknown" : mb(mem.peak)}, now ${mb(mem.now)}`;
}

function engineMemory(): { peak?: number; now: number } {
  let peak: number | undefined;
  // `maxRSS` is in kilobytes on every system.
  try { peak = process.resourceUsage().maxRSS * 1024; } catch { /* not given here */ }
  return { ...(peak !== undefined ? { peak } : {}), now: process.memoryUsage().rss };
}

/** A bundled plugin's placed folders as its UI view names them (`UiPluginView.placed`): each relative to the plugin's own
 *  folder in the staged copy (a child of a tree sees the ones inside its own folder), with where it is used. None for a
 *  plugin that isn't of the staged copy or has none. */
export function placedViewOf(r: { id: string; folder: string; source: string }, stagedDir: string, inPlace: StageResult["inPlace"]): { folder: string; at: string }[] {
  if (r.source !== "bundled") return [];
  const top = r.id.split("/")[0] ?? "";
  const info = inPlace.get(top);
  if (info === undefined) return [];
  const rel = relative(join(stagedDir, top), r.folder).split(sep).join("/");
  if (rel.startsWith("..") || isAbsolute(rel)) return [];
  const out: { folder: string; at: string }[] = [];
  for (const f of info.folders) {
    if (rel === "") out.push({ folder: f, at: join(info.tree, ...f.split("/")) });
    else if (f.startsWith(`${rel}/`)) out.push({ folder: f.slice(rel.length + 1), at: join(info.tree, ...f.split("/")) });
  }
  return out;
}
