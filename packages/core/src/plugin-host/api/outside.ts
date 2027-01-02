// P5 (the owner, 2026-11-15: "Yes, named on the card"): the programs of the user's a plugin's host half runs OUTSIDE the
// plugin sandbox, and the folders of the user's it reads.
//
// * `outside.run(program, args, opts)`: only a program its manifest names (`host.outside.programs`, a top-level plugin's,
//   each on its OK card with a warning) runs, and the daemon starts it, not the plugin's fenced process, so it runs with
//   the user's own access: their sign-ins, their Keychain, their files and their network. A bare name is found on the
//   user's PATH (the login shell's, which the daemon merged into its own); an absolute path is taken as it is. No shell:
//   `args` go to it as given. Its output comes back as text, each stream cut at `OUTSIDE_OUTPUT_MAX` bytes; its time is
//   60 s unless asked, at most 10 minutes, and it is killed when that runs out. `closeInputAfter` (with `input`) keeps its
//   input open after `input` is written, until its output holds that text; then the input closes and it has a short
//   grace (`OUTSIDE_CLOSE_GRACE_MS`) to end by itself, after which it is ended (not `timedOut`). Every run is one line in the daemon's
//   log (the plugin, the program and how it ended; never its arguments or its output).
// * "Of yours" holds (the reviewer's read 44): a program inside the MOSS home, the plugin's own folder or a folder
//   it can write (its picks with write access) is refused, whether named by its path or found on the PATH (a PATH
//   folder in one of those is skipped); the folder it runs in is the user's home unless asked, never in the MOSS home.
// * The folders (`host.outside.read`): `outsideReadFolders` turns them into real paths for the plugin's host process's
//   fence, read only, never inside the MOSS home (the fence's last denies, the Keychain's files and the tools'
//   credential files, still hold).
// * A program of the person's that macOS still has to ask them about (platform/first-open.ts) isn't started by what runs by itself: a call made for
//   the engine or for the plugin itself (a usage reader). One made for the person or a session goes ahead.
// * A program in one of the plugin's own downloads (`download:<name>/<path>`): the file that download placed, only while
//   its hash matched and the file is still the one checked (its size and modification time, `plugin-downloads/
//   program.ts`), reached through no link. It is the plugin's own file, so "of yours" doesn't apply; the list is the grant.
// * A file the build staged for the plugin's tree (`staged:<path>`, from the tree's top folder, the app's own plugins
//   only): it runs only for a plugin of the build's verified copy (`StagedPrograms.built`, by its manifest's digest, never
//   an id), only from that copy (`<MOSS home>/run/bundled-plugins/<top>/`, which the fence denies every tool and runner
//   to write), and only while EVERY file of the program's own folder (a helper sits in `bin/<helper>/`) hashes to the
//   digest staging measured, checked at each start: so a file changed after staging (on Windows, where a plugin may run
//   with no fence, too) is refused, and nothing planted beside it runs. It is MOSS's own file, so "of yours" doesn't
//   apply; the manifest's list and the digests are the grant.
// * `outside.serve` / `outside.stop`: the servers its manifest lists (`host.outside.servers`), started as the person and
//   kept running by the engine (`outside-servers.ts`). `outside.spawn`: the programs it lists in `host.outside.spawns`, started
//   the same way and talked to through their input and output as byte streams (`outside-spawns.ts`). One `outside.stop(name)`
//   covers a server or a spawn: a name is unique across both.
// * Everything else the plugin does stays fenced as before.
import { createHash } from "node:crypto";
import { createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { outputOf } from "../../platform/program-answer";
import { parseStagedProgram, STAGED_PROGRAM_PREFIX } from "@waifucave/moss-plugin-sdk";
import { realPathSync } from "../../real-path";
import { foldersHere, outsideWritesOf } from "../../registry/outside-homes";
import { inPlaced } from "../../registry/placed";
import { topPluginIdOf } from "@waifucave/moss-protocol";
import { OUTSIDE_OUTPUT_MAX, OUTSIDE_TIMEOUT_MAX_MS, OUTSIDE_TIMEOUT_MS } from "@waifucave/moss-plugin-sdk/api-calls";
import type { HostProcess } from "@waifucave/moss-protocol";
import { ContractError } from "../../contracts/common";
import type { PluginRecord } from "../../contracts/plugin-registry";
import { parseDownloadProgram, type PluginDownloads } from "../../plugin-downloads";
import { cmdReadsPath, spawnPlan } from "../../agents/process/spawn-plan";
import { programStart } from "../../agents/program-path";
import { findOnPath, realPathOf } from "../../platform/find-program";
import { firstOpen, notOpenedYet, type FirstOpen } from "../../platform/first-open";
import type { PluginServers } from "./outside-servers";
import type { PluginSpawns } from "./outside-spawns";
import type { ApiHandlers } from "./router";

/** What a manifest names outside its sandbox (`host.outside`), as its record's manifest has it. */
export function outsideOf(record: Pick<PluginRecord, "manifest"> | undefined): { programs: string[]; read: string[]; servers: { name: string; program: string }[]; spawns: { name: string; program: string }[] } {
  const o = (record?.manifest as { host?: { outside?: { programs?: unknown; read?: unknown; servers?: unknown; spawns?: unknown } } } | undefined)?.host?.outside;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const named = (v: unknown) => (Array.isArray(v) ? (v as unknown[]) : [])
    .filter((s): s is { name: string; program: string } => typeof s === "object" && s !== null && typeof (s as { name?: unknown }).name === "string" && typeof (s as { program?: unknown }).program === "string")
    .map((s) => ({ name: s.name, program: s.program }));
  return { programs: list(o?.programs), read: list(o?.read), servers: named(o?.servers), spawns: named(o?.spawns) };
}

/** The build's verified copy, for a program the build staged for a plugin's tree (`staged:<path>`). */
export interface StagedPrograms {
  /** Whether a plugin is of the build's copy (`builtCopy`: installed as bundled, in the staged copy, its manifest the one
   *  staging measured). */
  built: (pluginId: string) => boolean;
  /** The staged copy's folder (`stagedBundledDir`: `<MOSS home>/run/bundled-plugins`). */
  dir: string;
  /** Every staged file's SHA-256, by its path in the staged copy, as staging measured it (`stageBundledPlugins`); a placed
   *  folder's files by their path where they are used, with the compiled-in manifest's digests. */
  digests: ReadonlyMap<string, string>;
  /** By top plugin: the folders used in place (registry/placed.ts) and the tree they are in (`StageResult.inPlace`). */
  inPlace?: ReadonlyMap<string, { tree: string; folders: readonly string[] }>;
}

function stagedSite(program: string, path: string, pluginId: string, staged: StagedPrograms | undefined): { at: string; folder: string; tree: string } {
  if (staged === undefined || !staged.built(pluginId)) {
    throw new ContractError("refused", `${program} is a file MOSS's build stages, and ${pluginId} isn't of MOSS's verified build here, so it doesn't run`);
  }
  let copy: string;
  let tree: string;
  // A program of a placed folder runs where the build's copy keeps it (never copied into the staged copy): its tree is there.
  const placed = staged.inPlace?.get(topPluginIdOf(pluginId));
  const inPlace = placed !== undefined && inPlaced(placed.folders, path);
  try {
    copy = realPathSync(inPlace ? dirname(placed.tree) : staged.dir);
    tree = realPathSync(inPlace ? placed.tree : join(staged.dir, topPluginIdOf(pluginId)));
  } catch {
    throw new ContractError("refused", `${program} isn't staged on this environment, so it doesn't run`);
  }
  if (tree === copy || !inside(tree, copy)) throw new ContractError("refused", `${program} isn't in MOSS's verified build, so it doesn't run`);
  let at = join(tree, ...path.split("/"));
  // On Windows a program is named without its extension, as a bare program name is found (`node` is `node.exe`): the staged file is the one the build staged under that name.
  if (process.platform === "win32" && !staged.digests.has(at) && staged.digests.has(`${at}.exe`)) at = `${at}.exe`;
  const folder = dirname(at);
  const notStaged = () => new ContractError("refused", `${program} isn't a file MOSS's build staged, so it doesn't run`);
  if (!staged.digests.has(at)) throw notStaged();
  // A program sits in a folder of its own (`bin/<helper>/`): that folder is what is checked at each start.
  if (folder === tree) throw new ContractError("refused", `${program} isn't in a folder of its own in MOSS's build (bin/<helper>/), so it doesn't run`);
  return { at, folder, tree };
}

/** Where a staged program is: `path` (from the tree's top folder) in the build's verified copy of `pluginId`'s tree,
 *  after every file of its own folder is hashed against the digests staging measured. Throws a `ContractError` saying
 *  why not: not a plugin of the build's copy, not a staged file, a folder of its own missing, a link, a file changed,
 *  missing or added. */
export function resolveStagedProgram(program: string, path: string, pluginId: string, staged: StagedPrograms | undefined): string {
  const { at, folder, tree } = stagedSite(program, path, pluginId, staged);
  const changed = (rel: string) => new ContractError("refused", `${program} was changed after MOSS staged it (${rel} isn't what the build shipped), so it doesn't run`);
  const prefix = folder + sep;
  const seen = new Set<string>();
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const st = lstatSync(p);
      const rel = relative(tree, p).split(sep).join("/");
      if (st.isDirectory()) { walk(p); continue; }
      // No link, nothing but a plain file the build staged, with the bytes it measured.
      const want = st.isFile() ? staged!.digests.get(p) : undefined;
      if (want === undefined || createHash("sha256").update(readFileSync(p)).digest("hex") !== want) throw changed(rel);
      seen.add(p);
    }
  };
  try {
    walk(folder);
  } catch (err) {
    if (err instanceof ContractError) throw err;
    throw changed(relative(tree, folder).split(sep).join("/"));
  }
  // A staged file of that folder that is gone is a change too.
  for (const p of staged!.digests.keys()) if (p.startsWith(prefix) && !seen.has(p)) throw changed(relative(tree, p).split(sep).join("/"));
  return at;
}

/** What the engine has already hashed this run, by the digests map staging made (one per engine run): a staged file's path to
 *  `<size>:<mtimeMs>:<sha256 it matched>`. Kept in memory only, never in a file: a start finds a file with the same size, time
 *  and digest already checked and doesn't read it again; any other (a file changed, or not seen yet) is hashed. */
const checkedStaged = new WeakMap<ReadonlyMap<string, string>, Map<string, string>>();

/** A file's SHA-256, read in pieces (the event loop is free between them: a 90 MB tree never holds it for a second). */
function sha256OfFile(path: string): Promise<string> {
  return new Promise((done, bad) => {
    const h = createHash("sha256");
    createReadStream(path, { highWaterMark: 1 << 20 }).on("data", (c) => h.update(c)).on("error", bad).on("end", () => done(h.digest("hex")));
  });
}

/** `resolveStagedProgram` for a program the engine starts and keeps running (a server, a spawn): the same checks, the same
 *  answers, but each file is read asynchronously in pieces, and a file already checked this run (the same size, modification
 *  time and digest) is not read again, so a start after the first costs a listing, not a hash of the whole folder. */
export async function resolveStagedProgramAsync(
  program: string, path: string, pluginId: string, staged: StagedPrograms | undefined, measured?: (m: StagedCheck) => void,
): Promise<string> {
  const from = performance.now();
  const m = { files: 0, hashed: 0, bytes: 0 };
  const site = stagedSite(program, path, pluginId, staged);
  const { at, folder, tree } = site;
  const digests = staged!.digests;
  let seenBefore = checkedStaged.get(digests);
  if (seenBefore === undefined) checkedStaged.set(digests, (seenBefore = new Map()));
  const changed = (rel: string) => new ContractError("refused", `${program} was changed after MOSS staged it (${rel} isn't what the build shipped), so it doesn't run`);
  const prefix = folder + sep;
  const seen = new Set<string>();
  const walk = async (dir: string): Promise<void> => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const st = lstatSync(p);
      const rel = relative(tree, p).split(sep).join("/");
      if (st.isDirectory()) { await walk(p); continue; }
      const want = st.isFile() ? digests.get(p) : undefined;
      if (want === undefined) throw changed(rel);
      const stamp = `${st.size}:${st.mtimeMs}:${want}`;
      m.files++;
      if (seenBefore!.get(p) !== stamp) {
        if ((await sha256OfFile(p)) !== want) throw changed(rel);
        seenBefore!.set(p, stamp);
        m.hashed++;
        m.bytes += st.size;
      }
      seen.add(p);
    }
  };
  try {
    await walk(folder);
  } catch (err) {
    if (err instanceof ContractError) throw err;
    throw changed(relative(tree, folder).split(sep).join("/"));
  }
  for (const p of digests.keys()) if (p.startsWith(prefix) && !seen.has(p)) throw changed(relative(tree, p).split(sep).join("/"));
  measured?.({ ms: Math.round(performance.now() - from), ...m });
  return at;
}

/** What a staged program's check cost: its time, the files of its folder, and the ones read and hashed (not already checked this run). */
export interface StagedCheck { readonly ms: number; readonly files: number; readonly hashed: number; readonly bytes: number }

/** One phrase for a log line: what the check of a staged program's folder cost. */
export const stagedCheckText = (c: StagedCheck): string =>
  `its folder checked in ${c.ms} ms (${c.files} files, ${c.hashed} read and hashed, ${(c.bytes / 1_048_576).toFixed(1)} MB)`;

/** `resolveOutsideProgram` for a server or a spawn: a staged file is checked by `resolveStagedProgramAsync`, and its folder is the
 *  `cwd` the program runs in (the signed app's own files: it is given nothing to write there). Anything else as `resolveOutsideProgram`. */
export async function resolveOutsideProgramAsync(
  program: string,
  ctx: { pluginId: string; record: Pick<PluginRecord, "manifest" | "folder"> | undefined },
  o: { mossHome: string; path: string | undefined; writable: readonly string[]; downloads?: Pick<PluginDownloads, "program">; staged?: StagedPrograms },
): Promise<{ at: string; downloadDir?: string; cwd?: string; check?: StagedCheck }> {
  const s = parseStagedProgram(program);
  if (s === undefined) return resolveOutsideProgram(program, ctx, o);
  let check: StagedCheck | undefined;
  const at = await resolveStagedProgramAsync(program, s.path, ctx.pluginId, o.staged, (c) => { check = c; });
  return { at, cwd: dirname(at), ...(check !== undefined ? { check } : {}) };
}

/** Where a program named in `host.outside` is, for the engine to start it as the person: a file of one of the plugin's
 *  own downloads (checked, `downloadDir` its download's folder), a file the build staged for its tree (checked,
 *  `resolveStagedProgram`), or a program of the user's (found on the PATH or by its absolute path, never in MOSS's
 *  folder, the plugin's own or one it can write). Throws a `ContractError` saying why not. */
export async function resolveOutsideProgram(
  program: string,
  ctx: { pluginId: string; record: Pick<PluginRecord, "manifest" | "folder"> | undefined },
  o: { mossHome: string; path: string | undefined; writable: readonly string[]; downloads?: Pick<PluginDownloads, "program">; staged?: StagedPrograms },
): Promise<{ at: string; downloadDir?: string }> {
  const s = parseStagedProgram(program);
  if (s !== undefined) return { at: resolveStagedProgram(program, s.path, ctx.pluginId, o.staged) };
  if (program.startsWith(STAGED_PROGRAM_PREFIX)) throw new ContractError("invalid", `${program} isn't a file the build staged: "staged:" and a plain path from the tree's top folder`);
  const d = parseDownloadProgram(program);
  if (d !== undefined) {
    const all = (ctx.record?.manifest as { downloads?: Record<string, { sha256?: unknown }> } | undefined)?.downloads;
    const pin = all !== undefined && Object.hasOwn(all, d.name) ? all[d.name] : undefined;
    if (pin === undefined || typeof pin.sha256 !== "string") throw new ContractError("refused", `${program} names the download ${d.name}, which ${ctx.pluginId}'s manifest doesn't have`);
    if (o.downloads === undefined) throw new ContractError("refused", `a program in a download doesn't run here (no download store), so ${program} doesn't run`);
    const placed = o.downloads.program(ctx.pluginId, d.name, { sha256: pin.sha256 }, d.path);
    return { at: placed.path, downloadDir: placed.folder };
  }
  if (program.startsWith("download:")) throw new ContractError("invalid", `${program} isn't a file of one of its downloads: "download:", the download's name, "/" and a plain path in it`);
  const roots = await notTheUsers({ mossHome: o.mossHome, ...(ctx.record?.folder !== undefined ? { folder: ctx.record.folder } : {}), writable: o.writable });
  const at = await findProgram(program, o.path, roots);
  if (at === undefined) throw new ContractError("failed", `${program} isn't on your PATH`);
  // "Of yours": never a program in MOSS's folder, the plugin's own or one it can write, however it is reached.
  const really = await realPathOf(at);
  if (roots.some((r) => inside(really, r))) {
    throw new ContractError("refused", `${program} is in MOSS's folder, ${ctx.pluginId}'s own or one it can write, so it isn't a program of yours; it doesn't run`);
  }
  return { at };
}

/** A path as the manifest gives it (`~/…` or absolute), in the user's home. */
export function expandUserPath(p: string, userHome: string): string {
  return p === "~" ? userHome : p.startsWith("~/") ? join(userHome, p.slice(2)) : resolve(p);
}

const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};
/** Whether `p` is `root` or inside it. Windows paths compare without regard to case (`C:\Users` is `c:\users`). */
const inside = (p: string, root: string, windows: boolean = process.platform === "win32") => {
  const a = windows ? p.toLowerCase() : p;
  const r = windows ? root.toLowerCase() : root;
  return a === r || a.startsWith(r.endsWith(sep) ? r : r + sep);
};

/** The folders a plugin's host process reads outside its sandbox: its manifest's `host.outside.read`, in the user's home,
 *  as real paths; never the MOSS home or anything in it, and never the whole home. */
export function outsideReadFolders(record: Pick<PluginRecord, "manifest"> | undefined, o: { userHome: string; mossHome: string }): string[] {
  return foldersHere(outsideOf(record).read, o);
}

/** The folders of the user's it reads and writes there: its manifest's `host.outside.write`, held to the same. */
export function outsideWriteFolders(record: Pick<PluginRecord, "manifest"> | undefined, o: { userHome: string; mossHome: string }): string[] {
  return foldersHere(outsideWritesOf(record?.manifest).host, o);
}

/** What Windows runs by name: `PATHEXT`'s programs MOSS can start (`.exe`, `.com`, and `.cmd`/`.bat` through `cmd.exe`), in its order. */
function windowsExtensions(pathext: string | undefined): string[] {
  const listed = (pathext ?? "").split(";").map((e) => e.trim().toLowerCase()).filter((e) => /^\.(exe|com|cmd|bat)$/.test(e));
  return listed.length > 0 ? [...new Set(listed)] : [".com", ".exe", ".bat", ".cmd"];
}

/** The value of an environment variable by its name as the platform spells it: on Windows a copy of the environment
 *  keeps the spelling the system gave (`Path`, not `PATH`), and names are case-insensitive. */
export function envValue(env: Readonly<Record<string, string | undefined>>, name: string, windows: boolean = process.platform === "win32"): string | undefined {
  if (!windows) return env[name];
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

/** Where a named program is: an absolute path as it is; a bare name, the first executable file of that name on `PATH`,
 *  skipping any PATH folder inside one of `skip` (the MOSS home, the plugin's own folder and what it can write).
 *  On Windows the folders are split on `;`, the name is tried with each of `PATHEXT`'s program extensions (`.exe`,
 *  `.com`, `.cmd`, `.bat`; one that already has one is tried as it is), and there is no execute bit to look for. */
export async function findProgram(name: string, path: string | undefined, skip: readonly string[] = [], o: { platform?: NodeJS.Platform; pathext?: string } = {}): Promise<string | undefined> {
  const windows = (o.platform ?? process.platform) === "win32";
  if ((windows ? win32 : { isAbsolute }).isAbsolute(name)) return name;
  const roots = await Promise.all(skip.map(realPathOf));
  return findOnPath(name, path, {
    windows, extensions: windows ? windowsExtensions(o.pathext ?? envValue(process.env, "PATHEXT", true)) : [],
    counts: async (dir) => { const d = await realPathOf(dir); return !roots.some((r) => inside(d, r, windows)); },
  });
}

/** Reads a stream to text, keeping at most `max` bytes. `onText`, when given, sees every chunk as text (all of it, also
 *  what the cap drops) as it arrives. */
async function capped(stream: AsyncIterable<Uint8Array>, max: number, onText?: (text: string) => void): Promise<{ text: string; cut: boolean }> {
  const parts: Uint8Array[] = [];
  let kept = 0;
  let cut = false;
  const decoder = onText === undefined ? undefined : new TextDecoder();
  for await (const chunk of stream) {
    if (decoder !== undefined) onText?.(decoder.decode(chunk, { stream: true }));
    if (kept >= max) { cut = true; continue; }
    const take = chunk.subarray(0, max - kept);
    if (take.length < chunk.length) cut = true;
    parts.push(take);
    kept += take.length;
  }
  return { text: new TextDecoder().decode(Buffer.concat(parts)), cut };
}

/** The environment a program outside the sandbox gets: the daemon's, which is the user's (their login PATH merged in),
 *  without MOSS's own variables. */
export function userEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !(process.platform === "win32" ? /^(MOSS|WAIFUCAVE)_/i : /^(MOSS|WAIFUCAVE)_/).test(k)) env[k] = v;
  return env;
}

/** The folders a plugin's program may never be in, for "of yours" to hold: the MOSS home, the plugin's own folder,
 *  and the folders it can write (its picks with write access), as real paths. */
export async function notTheUsers(o: { mossHome: string; folder?: string; writable?: readonly string[] }): Promise<string[]> {
  return [...new Set(await Promise.all([o.mossHome, ...(o.folder !== undefined ? [o.folder] : []), ...(o.writable ?? [])].map(realPathOf)))];
}

/** Where a program runs, and what a plugin's folders are judged against, when the daemon names no user home (a test's,
 *  or a daemon not on its default home): an empty folder in the temp area (never MOSS's own, which a program may not run
 *  in), not the real one. The daemon passes the user's home for the one on its default home (`daemon.ts`). */
export function noUserHome(): string {
  const dir = join(tmpdir(), "moss-no-user-home");
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { /* the folder check below says so */ }
  return dir;
}

/** How long a program gets to end by itself after `closeInputAfter` saw its text and the input was closed. */
export const OUTSIDE_CLOSE_GRACE_MS = 2_000;
/** The longest `closeInputAfter` text. */
const CLOSE_AFTER_MAX = 1_000;

export function outsideApi(o: {
  preview?: import("../preview-lifetime").PreviewLifetime;
  userHome?: string; mossHome: string; log?: (line: string) => void; path?: () => string | undefined; writable?: (pluginId: string) => readonly string[];
  /** The engine's download store: a program in one of the plugin's downloads (`download:<name>/<path>`) runs only with it. */
  downloads?: Pick<PluginDownloads, "program">;
  /** The build's verified copy: a file the build staged for a plugin's tree (`staged:<path>`) runs only with it. */
  staged?: StagedPrograms;
  /** Whether macOS still has to ask about a program; the engine's own by default. */
  firstOpen?: Pick<FirstOpen, "asks" | "answered">;
}): ApiHandlers {
  const first = o.firstOpen ?? firstOpen;
  /** The programs left alone, by plugin and name: each is said once in the log, until it is started. */
  const left = new Set<string>();
  const userHome = o.userHome ?? noUserHome();
  const moss = real(o.mossHome);
  return {
    "outside.run": async (ctx, args) => {
      const program = args[0];
      if (typeof program !== "string" || program === "") throw new ContractError("invalid", "outside.run takes the program's name as its manifest names it");
      const named = outsideOf(ctx.record).programs;
      if (!named.includes(program)) {
        throw new ContractError("refused", `${program} isn't a program ${ctx.pluginId} names outside its sandbox (host.outside.programs), so it doesn't run there`);
      }
      const argv = args[1] === undefined ? [] : args[1];
      if (!Array.isArray(argv) || argv.some((a) => typeof a !== "string")) throw new ContractError("invalid", "outside.run's arguments are a list of strings");
      const opts = (args[2] ?? {}) as { cwd?: unknown; input?: unknown; timeoutMs?: unknown; closeInputAfter?: unknown };
      const cwd = typeof opts.cwd === "string" && opts.cwd !== "" ? expandUserPath(opts.cwd, userHome) : userHome;
      if (!existsSync(cwd)) throw new ContractError("invalid", `outside.run's folder ${opts.cwd as string} isn't there`);
      if (inside(real(cwd), moss)) throw new ContractError("refused", `outside.run doesn't run a program in MOSS's own folder (${opts.cwd as string})`);
      const timeoutMs = typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) ? Math.min(OUTSIDE_TIMEOUT_MAX_MS, Math.max(1_000, Math.floor(opts.timeoutMs))) : OUTSIDE_TIMEOUT_MS;
      const env = userEnv();
      const { at } = await resolveOutsideProgram(program, ctx, { mossHome: o.mossHome, path: o.path?.() ?? envValue(env, "PATH"), writable: o.writable?.(ctx.pluginId) ?? [], ...(o.downloads !== undefined ? { downloads: o.downloads } : {}), ...(o.staged !== undefined ? { staged: o.staged } : {}) });
      // MOSS's own files (a download it checked, a staged one) have no mark and nobody to ask.
      const theirs = parseStagedProgram(program) === undefined && parseDownloadProgram(program) === undefined;
      const byItself = ctx.caller?.kind !== "user" && ctx.caller?.kind !== "session" && ctx.caller?.kind !== "peer";
      const key = `${ctx.pluginId}\0${program}`;
      if (theirs && byItself && await first.asks(at)) {
        if (!left.has(key)) o.log?.(`[plugins] ${ctx.pluginId}: ${notOpenedYet(program)}`);
        left.add(key);
        throw new ContractError("refused", notOpenedYet(program));
      }
      left.delete(key);
      // `closeInputAfter`: the program's input stays open after `input` is written, until its output holds this text.
      const closeAfter = opts.closeInputAfter;
      if (closeAfter !== undefined) {
        if (typeof closeAfter !== "string" || closeAfter === "" || closeAfter.length > CLOSE_AFTER_MAX) throw new ContractError("invalid", `outside.run's closeInputAfter is a text of 1 to ${CLOSE_AFTER_MAX} characters`);
        if (typeof opts.input !== "string") throw new ContractError("invalid", "outside.run's closeInputAfter needs an input");
      }
      let timedOut = false;
      const held = typeof closeAfter === "string";
      // A `.cmd` or `.bat` (an npm bin's shim) runs through `cmd.exe` with each part quoted, as every other program MOSS starts does.
      const [start, ...before] = await programStart(at, env);
      let plan: ReturnType<typeof spawnPlan>;
      try {
        plan = spawnPlan(start, [...before, ...(argv as string[])]);
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        throw new ContractError("invalid", cmdReadsPath(start) ? `outside.run can't start ${program} from where it is: ${why}` : `outside.run can't pass ${program} those arguments: ${why}`);
      }
      const child = Bun.spawn([plan.file, ...plan.args], {
        windowsVerbatimArguments: plan.verbatim,
        cwd, env, stdin: held ? "pipe" : typeof opts.input === "string" ? new TextEncoder().encode(opts.input) : "ignore", stdout: "pipe", stderr: "pipe",
      });
      const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      let onText: ((text: string) => void) | undefined;
      if (held) {
        const sink = child.stdin as unknown as { write(d: string): unknown; flush(): unknown; end(): unknown };
        const closeInput = () => { try { sink.end(); } catch { /* the program already ended */ } };
        try { sink.write(opts.input as string); sink.flush(); } catch { /* the program already ended */ }
        let seen = "";
        let closed = false;
        onText = (text) => {
          if (closed) return;
          const joined = seen + text;
          if (joined.includes(closeAfter)) {
            closed = true;
            closeInput();
            graceTimer = setTimeout(() => child.kill("SIGKILL"), OUTSIDE_CLOSE_GRACE_MS);
          } else {
            // The tail that could still begin the text (nothing, for a one-character text: `slice(-0)` would keep it all).
            seen = closeAfter.length > 1 ? joined.slice(-(closeAfter.length - 1)) : "";
          }
        };
      }
      try {
        const [out, err, code] = await Promise.all([capped(outputOf(child, child.stdout, `${ctx.pluginId}'s ${program}`), OUTSIDE_OUTPUT_MAX, onText), capped(outputOf(child, child.stderr, `${ctx.pluginId}'s ${program}`), OUTSIDE_OUTPUT_MAX), child.exited]);
        if (!timedOut && code === 0 && !child.signalCode && ctx.pluginId === "preview" && ctx.record.source === "bundled" && program === "xcrun" && at === "/usr/bin/xcrun") {
          const id = argv[2];
          o.preview?.observed(argv, ctx.caller.kind === "session" ? ctx.caller.sessionId : undefined, async () => {
            const cleanup = Bun.spawn(["/usr/bin/xcrun", "simctl", "shutdown", id], { cwd, env, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
            const limit = setTimeout(() => cleanup.kill(), 5000);
            try { await cleanup.exited; } finally { clearTimeout(limit); }
          });
        }
        const ended = timedOut ? "its time ran out" : child.signalCode !== null && child.signalCode !== undefined ? `signal ${child.signalCode}` : `exit ${code}`;
        o.log?.(`[plugins] ${ctx.pluginId} ran ${program} outside its sandbox: ${ended}`);
        if (theirs && !byItself && !timedOut && code === 0) await first.answered(at);
        return {
          code: child.signalCode !== null && child.signalCode !== undefined ? null : code,
          stdout: out.text, stderr: err.text,
          ...(out.cut || err.cut ? { truncated: true } : {}),
          ...(timedOut ? { timedOut: true } : {}),
        };
      } finally {
        clearTimeout(timer);
        if (graceTimer !== undefined) clearTimeout(graceTimer);
      }
    },
  };
}

/** `outside.serve` and `outside.stop`, served by the engine's supervisor of plugins' servers (`outside-servers.ts`). The
 *  plugin host composes them beside `outsideApi` (`daemon-host.ts`). */
export function outsideServersApi(servers: Pick<PluginServers, "serve" | "stop">, spawns?: Pick<PluginSpawns, "stop">): ApiHandlers {
  return {
    "outside.serve": (ctx, args) => servers.serve(ctx, args[0], args[1], args[2]),
    // A name is unique across a plugin's servers and spawns (the validator), so this stops whichever has it.
    "outside.stop": async (ctx, args) => {
      const name = args[0];
      if (typeof name !== "string" || name === "") throw new ContractError("invalid", "outside.stop takes a server's or a spawn's name");
      servers.stop(ctx.pluginId, name, "its plugin stopped it");
      spawns?.stop(ctx.pluginId, name, "its plugin stopped it (outside.stop)");
    },
  };
}

/** `outside.spawn`, served by the engine's supervisor of plugins' spawned programs (`outside-spawns.ts`): the answer names the two
 *  engine streams the host half's runtime opens (`outside/<id>/out` and `/in`); the plugin never sees the names. */
export function outsideSpawnsApi(spawns: Pick<PluginSpawns, "spawn">): ApiHandlers {
  return {
    "outside.spawn": (ctx, args) => spawns.spawn({ pluginId: ctx.pluginId, process: ctx.process as HostProcess, record: ctx.record }, args[0], args[1], args[2]),
  };
}
