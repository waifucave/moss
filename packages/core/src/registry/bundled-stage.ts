// The bundled plugins the registry loads (#259's rule; B-M2's dev layout): never a folder read in place. Each bundled
// top-level plugin is read once through `readBundledPlugin` (every file's size and hash against the manifest, and
// nothing in its folder the manifest doesn't name), and the verified bytes are written into a private copy under the
// MOSS home's `run/` (which no runner writes). The registry's `bundledDirs` is that copy, so a file swapped in the
// app's resources after the check changes nothing that runs.
//
// Where the manifest comes from:
// * an installed core (compiled, the dist profile): the one compiled into it (`bundledManifest()`), over the folder
//   `bundledPluginsDir` finds by layout;
// * the dev profile, or a core run from source: the dev stage, `<home>/run/dev-bundled/`, which `buildDevBundledPlugins`
//   makes from the repository's `plugins/` with `buildPluginForShipping({ dev: true, bundled: true })` and measures. A
//   dist core never reads a dev stage. So in a dev run, the checkout's own `plugins/` is what counts as bundled: a local
//   edit to `plugins/alpha` is MOSS's own there (its model asks nothing, `stagedBotChoice`).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import {
  BUNDLED_MANIFEST_FILE, bundledPluginIds, formatBundledManifest, measureBundledTree, parseBundledManifest, readBundledPlugin, readBundledPluginAsync,
  type BundledManifest,
} from "../bundled-plugins-dir";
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
 *  verified file's digest by its real path, and what it read and wrote (each copied file is read once and written once). */
export interface StageResult { dir: string | undefined; staged: string[]; refused: string[]; digests: ReadonlyMap<string, string>; written: { files: number; bytes: number } }

/** Copies every bundled plugin that verifies against `manifest` into `out`, replacing what was there, and returns `out`
 *  (undefined when the manifest names none). A plugin that fails is left out with its refusal, never copied in part.
 *  `digests` holds each copied file's SHA-256 by its real path, as verified: the plugin host runs a bundled plugin's
 *  entry only from bytes that match it (#322's review, S2), so a file rewritten after staging doesn't run. */
export function stageBundledPlugins(o: { root: string; manifest: BundledManifest; out: string; log?: (line: string) => void }): StageResult {
  const ids = bundledPluginIds(o.manifest);
  rmSync(o.out, { recursive: true, force: true });
  const digests = new Map<string, string>();
  const written = { files: 0, bytes: 0 };
  if (ids.length === 0) return { dir: undefined, staged: [], refused: [], digests, written };
  const verified: string[] = [];
  const tmp = `${o.out}.tmp-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true, mode: 0o700 });
  const staged: string[] = [];
  const refused: string[] = [];
  try {
    for (const id of ids) {
      const read = readBundledPlugin(o.root, id, o.manifest);
      if (!read.ok) {
        refused.push(read.refusal);
        o.log?.(`bundled plugin refused: ${read.refusal}`);
        continue;
      }
      for (const [rel, bytes] of read.files) {
        const file = join(tmp, ...rel.split("/"));
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        // A file that is executable in the bundled tree (a helper app's binary) stays executable for its owner.
        writeFileSync(file, bytes, { mode: read.executable.has(rel) ? 0o700 : 0o600 });
        written.files++;
        written.bytes += bytes.length;
        verified.push(rel);
      }
      staged.push(id);
    }
    renameSync(tmp, o.out);
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
  const out = realpathSync(o.out);
  for (const rel of verified) digests.set(join(out, ...rel.split("/")), o.manifest.files[rel]!.sha256);
  return { dir: o.out, staged, refused, digests, written };
}

/** `stageBundledPlugins` on node:fs/promises, for the daemon's start: the same order, the same all-or-nothing tmp folder,
 *  the same modes, refusals, log lines and `digests`, but each file's I/O yields the event loop instead of holding it. */
export async function stageBundledPluginsAsync(o: { root: string; manifest: BundledManifest; out: string; log?: (line: string) => void }): Promise<StageResult> {
  const ids = bundledPluginIds(o.manifest);
  await rm(o.out, { recursive: true, force: true });
  const digests = new Map<string, string>();
  const written = { files: 0, bytes: 0 };
  if (ids.length === 0) return { dir: undefined, staged: [], refused: [], digests, written };
  const verified: string[] = [];
  const tmp = `${o.out}.tmp-${process.pid}`;
  await rm(tmp, { recursive: true, force: true });
  await mkdir(tmp, { recursive: true, mode: 0o700 });
  const staged: string[] = [];
  const refused: string[] = [];
  try {
    for (const id of ids) {
      const read = await readBundledPluginAsync(o.root, id, o.manifest);
      if (!read.ok) {
        refused.push(read.refusal);
        o.log?.(`bundled plugin refused: ${read.refusal}`);
        continue;
      }
      for (const [rel, bytes] of read.files) {
        const file = join(tmp, ...rel.split("/"));
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        await writeFile(file, bytes, { mode: read.executable.has(rel) ? 0o700 : 0o600 });
        written.files++;
        written.bytes += bytes.length;
        verified.push(rel);
      }
      staged.push(id);
    }
    await rename(tmp, o.out);
  } catch (err) {
    await rm(tmp, { recursive: true, force: true });
    throw err;
  }
  const out = await realpath(o.out);
  for (const rel of verified) digests.set(join(out, ...rel.split("/")), o.manifest.files[rel]!.sha256);
  return { dir: o.out, staged, refused, digests, written };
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
export async function buildDevBundledPlugins(o: { sources: string; ids: readonly string[]; mossHome: string; /** Folders a plugin's source has that the release would have staged (a pinned fetch's output), by plugin id: copied as they are. */ staged?: Readonly<Record<string, readonly StagedFolder[]>> }): Promise<{ ms: number; built: string[] }> {
  const started = performance.now();
  const target = hostShipTarget();
  if (target === undefined) throw new Error(`no release target builds for ${process.platform}-${process.arch}`);
  const dir = devBundledDir(o.mossHome);
  const tmp = `${dir}.tmp-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(join(tmp, "plugins"), { recursive: true, mode: 0o700 });
  try {
    for (const id of o.ids) {
      await buildPluginForShipping(join(o.sources, id), { target, out: join(tmp, "plugins", id), dev: true, bundled: true, ...(o.staged?.[id] !== undefined ? { staged: o.staged[id]! } : {}) });
    }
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
    const root = realpathSync(o.stagedDir);
    const folder = realpathSync(o.folder);
    if (!(folder + sep).startsWith(root.endsWith(sep) ? root : root + sep)) return undefined;
    const manifest = realpathSync(join(folder, "moss.json"));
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
export function stageEvidence(ms: number, r: Pick<StageResult, "written">, mem: { peak?: number; now: number } = engineMemory()): string {
  return `stage evidence: ${ms} ms; read and wrote ${r.written.files} files (${mb(r.written.bytes)}); memory peak ${mem.peak === undefined ? "unknown" : mb(mem.peak)}, now ${mb(mem.now)}`;
}

function engineMemory(): { peak?: number; now: number } {
  let peak: number | undefined;
  // `maxRSS` is in kilobytes on every system.
  try { peak = process.resourceUsage().maxRSS * 1024; } catch { /* not given here */ }
  return { ...(peak !== undefined ? { peak } : {}), now: process.memoryUsage().rss };
}
