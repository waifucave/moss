// Running a plugin's code with Bun, held to the plugin's own tree at run time (#234's review, F2, the controller's
// ruling). A static read of loader configs can't see every way one sends a load elsewhere (a `paths` target with `..`
// after its `*`, a `jsxImportSource`, a dependency's `main`, a bunfig `preload`, a `.env` `NODE_OPTIONS`), so the
// processes for a plugin's code run with what follows, always on the plugin Bun (`pluginBun`). Exactly these are
// covered: a supervised plugin host (`plugins/supervisor.ts`, which starts only a Bun command), a hook
// (`plugins/hook-runner.ts`, and any `bun` its shell command starts, which the PATH makes MOSS's), and a plugin's stdio
// MCP server whose command is Bun (`guardedMcpServer`, the one door a plugin-sourced stdio entry takes into a runtime's
// config). Not covered, by the controller's rulings: an agent backend (its quirks rule), and any program that isn't Bun
// (a `stdio` server's other command, a helper, a `node` the plugin's code starts), which is code by declaration that
// the OK covers and MOSS doesn't confine. Neither is what the approved code chooses to do itself: `eval`, a child it
// starts with a clean environment. Nor an ESM load of a file without an extension, which Bun 1.4.4 hands to no plugin
// hook: the fence keeps runners from writing a `node_modules` above a plugin (`pluginLoadDenies`), and the OK refuses
// a plugin that imports a dependency it doesn't ship (`loaderReach`'s `missing`). Each process runs with:
//
// * MOSS's own `bunfig.toml` (`--config`), never the plugin's: no `preload`, and no auto-install from the network;
// * no `.env` loading (`--no-env-file`), no Bun macros (`--no-macros`, and the guard in every worker), and no
//   inherited `NODE_OPTIONS`, `BUN_OPTIONS` or `NODE_PATH`;
// * MOSS's guard preloaded (`--preload`): a Bun plugin whose `onLoad` sees every file the process loads, by its real
//   path after links, and refuses one outside the plugin's tree and MOSS's shared packages, whatever its name or
//   loader; `process.dlopen` (native addons) held to the same rule; every worker (`Worker`, `node:worker_threads`)
//   preloading the guard first, pinned to the same plugin folder; and no `ShadowRealm`.
//
// The flags go in `BUN_OPTIONS` too, so a `bun` a hook's shell command starts gets them, whatever its cwd (measured on
// Bun 1.4.4: a plugin folder's `.env` `NODE_OPTIONS=--require <file>` and bunfig `preload` both run without them, and
// neither does with them). The static check (`loaderReach`) stays as `moss plugin validate`'s early error.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { ownerOnlyProblem } from "../platform/win-acl";
import { currentUserSid } from "../platform/win-pipe";
import { systemDirectory } from "../secrets/private-file";
import { copyFileSync, linkSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, type Stats } from "node:fs";
import { RESERVED_ENV } from "@waifucave/moss-plugin-sdk";
import { fencedCommand, fencedSpawn, pluginFenceAvailable, SPAWN_TRAMPOLINE_FILE, SPAWN_TRAMPOLINE_SOURCE, toolFence, type PluginFenceInput, type ProjectAccess } from "./plugin-fence";
import type { PluginHelperAccess } from "./plugin-helper";
import { PLUGIN_BUN_FILE, pluginBunRequirement } from "../bundled-identities";
import { resolveMossHome } from "../moss-dir";
import { resolveMossProfile } from "../profile";
import { checkRunFiles, sha256Hex, writeRunFile, type RunFileCheck } from "../plugin-host/run-file";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";
import { blocking, during } from "../loop-watch";
import { answerOf } from "../platform/program-answer";
import { runHelper } from "../fence/win-profile";
import { copyFile } from "node:fs/promises";

/** MOSS's bunfig for plugin processes: nothing installed at run time. */
export const PLUGIN_BUNFIG = `# MOSS's own config for plugin processes; a plugin's bunfig.toml never applies.\n[install]\nauto = "disable"\n`;

/** The guard, preloaded into every plugin process. It reads its plugin's root and the shared roots from the env. */
const GUARD_TEMPLATE = String.raw`// MOSS's load guard for a __MOSS_GUARD_KIND__ (registry/plugin-run.ts). Generated; do not edit.
import { realpathSync, statSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
// Through require, never an ESM import: the plugin's own ESM imports of it then see the wrapped Worker below (measured
// on Bun 1.4.4; an ESM import here would fix its named exports before the wrap).
const workerThreads = createRequire(import.meta.url)("node:worker_threads");
// On Windows the native realpath, which also expands an 8.3 short name (RUNNER~1, a long user name's TEMP), as the long form Bun gives
// its main file and its modules is compared with: the plain one leaves it short and refuses the host's own entry (measured on a runner).
const rp = process.platform === "win32" ? realpathSync.native : realpathSync;
const real = (p) => { try { return rp(p); } catch { return p; } };
// Bun hands a loaded file's path to the filter in the form the importer spelled it (the short one on Windows), so every
// root is held in both forms, which are one where there is no short name.
const plain = (p) => { try { return realpathSync(p); } catch { return p; } };
const forms = (p) => [...new Set([plain(p), real(p)])];
const fail = (why) => { throw new Error("moss: " + why); };
// What this thread was started with, pinned before any plugin code runs: a worker gets these, never process.env's.
// Never Bun's "be Bun" switch in a plugin's process, whatever started it (#234's check 5, K2).
delete process.env.BUN_BE_BUN;
// One guard per thread: a second one (the host's guard named in a plugin process's arguments, or the plugin's after the
// host's) refuses, so the process ends, whichever loads first.
const GUARDED = Symbol.for("moss.loadGuard");
if (Object.prototype.hasOwnProperty.call(globalThis, GUARDED)) fail("a thread runs one load guard; a second one was preloaded");
Object.defineProperty(globalThis, GUARDED, { value: true, writable: false, configurable: false, enumerable: false });
const guardFile = fileURLToPath(import.meta.url);
// A plugin-host process's own thread (B-M2) runs MOSS's code only, never a plugin's, and starts one worker per plugin,
// each pinned to that plugin's folder. Host mode is this file's, not an environment variable's (#322's review, B1): the
// host's guard is a separate file that only the daemon's launch names, and it holds only on a process's main thread
// whose entry is the host bundle beside it. A worker always gets the plugin guard.
const hostThread = __MOSS_HOST_MODE__;
if (hostThread) {
  if (!workerThreads.isMainThread) fail("the plugin host's guard runs on its process's own thread only");
  if (real(Bun.main) !== real(join(dirname(guardFile), "plugin-host.js"))) fail("the plugin host's guard runs only the plugin host (" + Bun.main + " isn't it)");
}
const rootEnv = hostThread ? undefined : process.env.MOSS_PLUGIN_ROOT;
const sharedEnv = process.env.MOSS_PLUGIN_SHARED ?? "[]";
if (!hostThread && (typeof rootEnv !== "string" || rootEnv === "")) fail("a plugin process starts only with its plugin's folder");
if (hostThread) delete process.env.MOSS_PLUGIN_ROOT;
// A process that holds more than one plugin (the bundled moss tree's) runs no native code of a plugin's (#322's
// review, B3): a worker's bun:ffi or a native addon could read every other worker's memory. The daemon says so to the
// host process alone, and its guard hands it to each worker.
const noNatives = process.env.MOSS_PLUGIN_NO_NATIVES === "1";
delete process.env.MOSS_PLUGIN_NO_NATIVES;
if (noNatives && !hostThread) {
  // A preload's onResolve never sees a Bun builtin, so the module itself is disarmed: every export a throwing stub,
  // then frozen (measured on Bun 1.4.4: require and import, static and dynamic, get the stubs, in every thread).
  const ffi = createRequire(import.meta.url)("bun:ffi");
  const none = () => fail("bun:ffi isn't available in a process that holds more than one plugin");
  for (const k of Object.keys(ffi)) Object.defineProperty(ffi, k, { value: typeof ffi[k] === "function" ? none : undefined, writable: false, configurable: false });
  Object.freeze(ffi);
}
const root = hostThread ? undefined : realpathSync(rootEnv);
const rootNative = hostThread ? undefined : rp(rootEnv);
// The guard's own folder (its run files) loads too: a worker preloads the guard from there.
const shared = [...JSON.parse(sharedEnv), dirname(guardFile)].flatMap(forms);
const inside = (p, r) => p === r || p.startsWith(r.endsWith(sep) ? r : r + sep);
// No Bun macros, in every thread (#289): a macro runs its module's code while the file importing it is transpiled. The
// process's --no-macros (and a bunfig's) holds its main thread only: a Worker runs a macro whatever the process was
// started with (measured on Bun 1.4.4), and a plugin host's plugins run in workers. A macro's module resolves from a
// "macro//" importer, which this refuses before it loads. Every other import falls through untouched.
Bun.plugin({
  name: "moss-no-macros",
  setup(build) {
    build.onResolve({ filter: /.*/ }, (args) => {
      if (/^macro:?\/\//.test(args.importer ?? "")) fail("refused " + args.path + ": a Bun macro (an import with { type: \"macro\" }) runs code while its file loads, and MOSS runs none");
      return undefined;
    });
  },
});
// The guard stays registered.
Object.defineProperty(Bun.plugin, "clearAll", { value: () => fail("the load guard stays"), writable: false, configurable: false });
if (!hostThread) {
// A node_modules above the plugin's folder is where Bun looks for a dependency the plugin doesn't ship, and a file there
// without an extension skips onLoad (#234's check 6, L4): this process doesn't start beside one, unless it holds
// MOSS's shared packages.
for (let d = dirname(root); ; d = dirname(d)) {
  const nm = d.endsWith(sep) ? d + "node_modules" : d + sep + "node_modules";
  let found = false;
  try { found = statSync(nm).isDirectory(); } catch {}
  if (found && !shared.some((s) => inside(s, real(nm)))) fail("a node_modules folder at " + nm + " is above the plugin's folder; remove or move it (or move the plugin)");
  if (dirname(d) === d) break;
}
// What a file may be is judged on its fully resolved form (the native realpath: links, junctions and 8.3 names followed) against the roots'
// resolved forms: the weaker of two spellings never decides. Both spellings of a root stay in the onLoad filter below, which only has to
// match the path as Bun hands it, and refuses what is outside; whatever it lets through is then judged here.
const sharedReal = shared.map(real);
const allowed = (p) => { const r = real(p); return (rootNative !== undefined && inside(r, rootNative)) || sharedReal.some((s) => inside(r, s)); };
const refuse = (p) => fail("refused to load " + p + ": it is outside the plugin's own folder");
// The filter matches every file outside the plugin's root and the shared roots, whatever its name or the loader asked
// for (Bun hands it the resolved real path), so onLoad runs only to refuse, and the plugin's own files load as Bun
// loads them (contents onLoad returns lose CommonJS interop, as measured on Bun 1.4.4). Case-sensitive: a case-folded
// prefix would let a sibling folder through on Linux.
const esc = (s) => Array.from(s, (c) => ("\\^$.*+?()[]{}|/".includes(c) ? "\\" + c : c)).join("");
const roots = [...new Set([root, rootNative, ...shared])].filter((r) => r !== undefined).map((r) => esc(r.endsWith(sep) ? r : r + sep)).join("|");
// "bun -e" and "--print": the command's own code (its arguments, which the plugin's OK card named), loaded as
// "<working folder>/[eval]", never a file. Bun sends it through onLoad when a folder on the way has a dot in its name
// (measured on Bun 1.4.4: the data folder under ~/.moss, so every pasted "bun -e" server was refused at start);
// that one name in this process's own working folder, as it started, is left out of the filter. Only as Bun's own entry
// (imported by "bun:main") and never a real file of that name: a "[eval]" on disk, or one imported by the plugin's
// code, is refused when it resolves.
const evalDirs = [...new Set([process.cwd(), real(process.cwd())])];
const evals = evalDirs.map((d) => esc(d.endsWith(sep) ? d : d + sep) + "\\[eval\\]$").join("|");
const onDisk = (p) => { try { statSync(p); return true; } catch { return false; } };
Bun.plugin({
  name: "moss-plugin-guard",
  setup(build) {
    build.onResolve({ filter: /\[eval\]$/ }, (args) => {
      const p = /^(?:\/|[A-Za-z]:[\\/])/.test(args.path) || args.importer === undefined || args.importer === "" ? args.path : join(dirname(args.importer), args.path);
      if (!evalDirs.some((d) => p === join(d, "[eval]"))) return undefined;
      if (args.importer !== "bun:main" || onDisk(p)) refuse(p);
      return undefined;
    });
    build.onLoad({ filter: new RegExp("^(?!(?:" + roots + "|" + evals + "))(?:/|[A-Za-z]:[\\\\/]|\\\\\\\\)") }, (args) => refuse(args.path));
  },
});
// A require of a file with no extension Bun knows skips onLoad (measured on Bun 1.4.4), never the resolver: held to
// the same rule there.
// Bun takes an override through the property's setter, so it is assigned, then locked.
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  const f = resolveFilename.call(this, request, ...rest);
  if (typeof f === "string" && /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(f) && !allowed(f)) refuse(f);
  return f;
};
const guardedResolve = Module._resolveFilename;
Object.defineProperty(Module, "_resolveFilename", { get: () => guardedResolve, set: () => fail("the load guard stays"), enumerable: true, configurable: false });
// A native addon loads through process.dlopen: held to the same rule; refused outright where natives are off; and a
// bundled plugin's checked against the digest its staging verified (the worker publishes the check, S2).
const dlopen = process.dlopen.bind(process);
const verifiedNative = (filename) => {
  const check = globalThis[Symbol.for("moss.verifiedFile")];
  if (typeof check === "function") check(filename);
};
Object.defineProperty(process, "dlopen", {
  value: (module, filename, ...rest) => {
    if (noNatives) fail("refused " + filename + ": a native addon doesn't load in a process that holds more than one plugin");
    if (!allowed(filename)) refuse(filename);
    verifiedNative(filename);
    return dlopen(module, filename, ...rest);
  },
  writable: false, configurable: false,
});
}
// Every worker runs the guard first, with this thread's plugin folder (never one the plugin set in process.env). A
// host thread's worker is one plugin's: the host names its folder (the option mossPluginRoot), and it is required.
const guarded = (opts) => {
  const o = opts !== null && typeof opts === "object" ? { ...opts } : {};
  const named = o.mossPluginRoot;
  delete o.mossPluginRoot;
  const workerRoot = hostThread ? named : rootEnv;
  if (typeof workerRoot !== "string" || workerRoot === "") fail("a plugin host's worker starts only with its plugin's folder");
  const own = o.preload === undefined ? [] : [].concat(o.preload);
  const env = { ...(o.env !== null && typeof o.env === "object" ? o.env : process.env) };
  // A host's worker runs the plugin guard (never the host's), and a Bun its plugin starts gets the plugin flags.
  if (hostThread) env.BUN_OPTIONS = __MOSS_WORKER_BUN_OPTIONS__;
  if (hostThread && noNatives) env.MOSS_PLUGIN_NO_NATIVES = "1";
  return { ...o, preload: [hostThread ? __MOSS_WORKER_GUARD__ : guardFile, ...own], env: { ...env, MOSS_PLUGIN_ROOT: workerRoot, MOSS_PLUGIN_SHARED: sharedEnv } };
};
const wrap = (Original) => {
  // A plain function, not a subclass: the original isn't reachable through the wrapper's prototype chain.
  const Worker = function Worker(url, opts) {
    if (new.target === undefined) fail("Worker needs new");
    return new Original(url, guarded(opts));
  };
  Worker.prototype = Original.prototype;
  Object.defineProperty(Original.prototype, "constructor", { value: Worker, writable: false, configurable: false });
  return Worker;
};
const lock = (obj, key, value) => Object.defineProperty(obj, key, { value, writable: false, configurable: false, enumerable: true });
lock(globalThis, "Worker", wrap(globalThis.Worker));
// A ShadowRealm's importValue loads a module with none of this (#234's check 4, H2): there is none.
lock(globalThis, "ShadowRealm", function ShadowRealm() { fail("ShadowRealm isn't available to a plugin"); });
lock(workerThreads, "Worker", wrap(workerThreads.Worker));
`;

const fill = (template: string, values: Record<string, string>): string =>
  Object.entries(values).reduce((text, [k, v]) => text.split(k).join(v), template);

/** The guard preloaded into every plugin process and every plugin's worker. */
export const PLUGIN_GUARD_SOURCE = fill(GUARD_TEMPLATE, {
  __MOSS_GUARD_KIND__: "plugin process", __MOSS_HOST_MODE__: "false", __MOSS_WORKER_BUN_OPTIONS__: "undefined", __MOSS_WORKER_GUARD__: "undefined",
});

/** The plugin host's guard (B-M2): preloaded by the host process's own arguments only (`hostProcessLaunch`). Its
 *  workers get the plugin guard (`files.guard`) and the plugin flags. */
export function pluginHostGuardSource(files: Pick<PluginRunFiles, "guard" | "bunfig">): string {
  return fill(GUARD_TEMPLATE, {
    __MOSS_GUARD_KIND__: "plugin-host process", __MOSS_HOST_MODE__: "true",
    __MOSS_WORKER_BUN_OPTIONS__: JSON.stringify(bunOptions(pluginBunFlags(files))), __MOSS_WORKER_GUARD__: JSON.stringify(files.guard),
  });
}

export interface PluginRunFiles {
  bunfig: string;
  guard: string;
  /** The plugin host's guard (`pluginHostGuardSource`), named only in the host process's arguments. */
  hostGuard: string;
  /** The MOSS home whose `bin/` holds the dev plugin Bun (`pluginBun`): the daemon's own. */
  mossHome: string;
  /** A folder holding `bun`, a link to the plugin Bun (`pluginBun`): first on a hook's and an MCP server's PATH, so
   *  their `bun` is it. */
  bin: string;
}

/** True inside a `bun build --compile` binary, whose modules live under `/$bunfs/` (`B:/~BUN/` on Windows). */
const compiled = () => import.meta.path.startsWith("/$bunfs/") || import.meta.path.includes("~BUN");

/** The plugin Bun's file name (`bundled-identities.ts`). */
export const PLUGIN_BUN_NAME = PLUGIN_BUN_FILE;

/** Where plugin code runs (#234's checks 5 and 6, the controller's rulings; lane M's layout): a Bun of its own,
 *  `moss-plugin-bun`, the core's version, signed under its own identifier, so no Keychain item's access list (which
 *  names `moss-core` alone) lets plugin code in. Never the core's own binary, never with `BUN_BE_BUN`, never a `bun`
 *  the plugin or the PATH names.
 *  - a packaged core (compiled, the dist profile): the one beside it (`<resources>/daemon/`, or `<home>/bin/` for a
 *    server), signed by MOSS's team under `com.waifucave.moss.core.plugin-bun`;
 *  - from source with a test Keychain service (the test preloads set `MOSS_KEYCHAIN_SERVICE` to one): the Bun it
 *    runs on, which no access list names;
 *  - otherwise (the dev daemon, compiled or under plain Bun): `<MOSS home>/bin/moss-plugin-bun`, which
 *    `dev:daemon` makes and whose digest (macOS: its cdhash) it records beside it, inside the home no runner writes.
 *  Every one is checked (`checkPluginBun`) once per process and again whenever the file changes, and a failed check
 *  refuses: plugin code doesn't run. */
export function pluginBun(mossHome: string = resolveMossHome()): string {
  return pluginBunFor(pluginBunOptionsHere(mossHome));
}

/** Whether a Keychain service is a test one (the test preloads' `…core.test-isolated`). */
export const isTestKeychainService = (service: string | undefined): boolean => service !== undefined && /(^|[.-])test([.-]|$)/.test(service);

export interface PluginBunOptions {
  compiled: boolean;
  execPath: string;
  profile: "dist" | "dev";
  keychainService?: string;
  mossHome: string;
  platform?: NodeJS.Platform;
  /** The macOS requirement a shipped copy must meet (`pluginBunRequirement()` by default; tests pass their own). */
  requirement?: string;
}

/** Which file `pluginBun` names for a given process, and what `checkPluginBun` is asked about it; none for a test's own Bun. */
function pluginBunCheckOf(o: PluginBunOptions): Parameters<typeof checkPluginBun>[0] | undefined {
  const platform = o.platform ?? process.platform;
  if (!o.compiled && isTestKeychainService(o.keychainService)) return undefined;
  const file = platform === "win32" ? `${PLUGIN_BUN_FILE}.exe` : PLUGIN_BUN_FILE;
  const shipped = o.compiled && o.profile === "dist";
  const folder = shipped ? dirname(o.execPath) : join(o.mossHome, "bin");
  return { path: join(folder, file), folder, core: o.execPath, platform, kind: shipped ? "shipped" : "dev", requirement: o.requirement ?? pluginBunRequirement() };
}

/** `pluginBun`'s rule for a given process (tests). */
export function pluginBunFor(o: PluginBunOptions): string {
  const check = pluginBunCheckOf(o);
  if (check === undefined) return o.execPath;
  checkPluginBun(check);
  return check.path;
}

/** Tests: the `PluginBunOptions` every launch uses in place of this process's (a packaged layout, Windows' rules). */
let optionsForTests: PluginBunOptions | undefined;
export function setPluginBunOptionsForTests(o?: PluginBunOptions): void {
  optionsForTests = o;
}

/** This process's `PluginBunOptions` for a MOSS home. */
function pluginBunOptionsHere(mossHome: string): PluginBunOptions {
  if (optionsForTests !== undefined) return optionsForTests;
  return { compiled: compiled(), execPath: process.execPath, profile: resolveMossProfile(), keychainService: process.env.MOSS_KEYCHAIN_SERVICE, mossHome };
}

/** `pluginBunFor` for a launch, with the loop turning while a whole file is read (Windows: the file's SHA-256 at every launch, and the
 *  core's when the two are the same size) or macOS's `codesign` looks at its signature: the same file, the same checks in the same order,
 *  the same answers and refusals. Each begins after the launch asked; launches that ask while one is in flight share it, and nothing read
 *  before is used again. Off Windows an accepted file's answer is kept until the file changes, as `checkPluginBun` keeps it, so a
 *  `pluginBun` right after this one starts no program. Answers the file's SHA-256 too when this check read it on Windows. */
export async function pluginBunForLaunch(o: PluginBunOptions): Promise<{ path: string; sha256?: string }> {
  const check = pluginBunCheckOf(o);
  if (check === undefined) return { path: o.execPath };
  const sha256 = await checkPluginBunStreamed(check);
  return sha256 === undefined ? { path: check.path } : { path: check.path, sha256 };
}

/** The plugin Bun a launch starts, checked for it (`pluginBunForLaunch`) without holding the loop. */
export async function pluginBunForStart(mossHome: string = resolveMossHome()): Promise<string> {
  return (await pluginBunForLaunch(pluginBunOptionsHere(mossHome))).path;
}

/** Whether a launch has a plugin Bun to check (a packaged or dev copy, not a test's own Bun), which may take a while: then it waits for
 *  `verifyPluginBun`, with the loop turning. */
export function pluginBunCheckWaits(): boolean {
  return pluginBunCheckOf(pluginBunOptionsHere(resolveMossHome())) !== undefined;
}

/** The checks' results, by what the file and the core were when checked: a check runs once per process and again only
 *  when either changes (inode, size, times). */
const checked = new Map<string, string>();
/** Windows: each plugin Bun's SHA-256 as first accepted in this process; a later launch re-hashes it and refuses a
 *  change, since there the times can't be trusted to show one. */
const acceptedOnWindows = new Map<string, string>();

/** Refuses (throws) unless `path` is a plugin Bun MOSS made: a plain file (never a link) whose real path sits in
 *  `folder`, sharing no inode or content with the core, and either signed by MOSS's team under the plugin Bun's
 *  identifier (`shipped`, macOS) or matching the digest `dev:daemon` recorded beside it (`dev`). */
export function checkPluginBun(o: { path: string; folder: string; core: string; platform: NodeJS.Platform; kind: "shipped" | "dev"; requirement: string }): void {
  const looked = lookAtPluginBun(o);
  if (looked === undefined) return;
  // One read of each file for the one check.
  const read = new Map<string, string>();
  judgePluginBun(o, looked, (p) => { let h = read.get(p); if (h === undefined) { h = sha256File(p); read.set(p, h); } return h; });
}

type PluginBunCheck = Parameters<typeof checkPluginBun>[0];
interface PluginBunLook { st: Stats; core: Stats; coreReal: string; digestFile: string; digestStat: Stats | undefined; key: string }

const pluginBunRefusal = (o: PluginBunCheck, why: string): never => {
  throw new Error(`${PLUGIN_BUN_FILE} at ${o.path} ${why}; plugin code can't run`);
};

/** `checkPluginBun`'s checks that read no whole file, in its order; undefined when the answer kept for the file still stands. */
function lookAtPluginBun(o: PluginBunCheck): PluginBunLook | undefined {
  const refuse = (why: string): never => pluginBunRefusal(o, why);
  let st: Stats;
  try {
    st = lstatSync(o.path);
  } catch {
    return refuse("is missing");
  }
  if (st.isSymbolicLink() || !st.isFile()) refuse("isn't a plain file");
  const coreReal = realpathSync(o.core);
  const core = statSync(coreReal);
  const digestFile = `${o.path}.digest`;
  let digestStat: Stats | undefined;
  try {
    digestStat = lstatSync(digestFile);
  } catch {
    digestStat = undefined;
  }
  const key = JSON.stringify([o, st.ino, st.dev, st.size, st.mtimeMs, st.ctimeMs, core.ino, core.mtimeMs, digestStat?.ino, digestStat?.mtimeMs, digestStat?.ctimeMs]);
  // On Windows a user can set a file's NTFS ChangeTime, so the times don't prove it unchanged: there every launch checks
  // again, hashing the file (the dev copy's digest, the shipped copy against the core's), with no cache.
  if (o.platform !== "win32" && checked.get(o.path) === key) return undefined;
  checked.delete(o.path);
  if (dirname(realpathSync(o.path)) !== realpathSync(o.folder)) refuse(`isn't in ${o.folder}`);
  if (st.ino === core.ino && st.dev === core.dev) refuse("is the core's own binary (a hard link)");
  return { st, core, coreReal, digestFile, digestStat, key };
}

/** What macOS's `codesign` says of a plugin Bun: asked here and now, or asked already (`checkPluginBunApart`). */
interface SignatureAnswers { satisfies(path: string, requirement: string): boolean; digest(path: string): string | undefined }
const SIGNATURE_NOW: SignatureAnswers = { satisfies: codesignSatisfies, digest: (path) => pluginBunDigest(path, "darwin") };

/** The rest of `checkPluginBun`, with each whole file's SHA-256 from `sha256Of` and the signature's answers from `signature`. */
function judgePluginBun(o: PluginBunCheck, l: PluginBunLook, sha256Of: (path: string) => string, signature: SignatureAnswers = SIGNATURE_NOW): void {
  const refuse = (why: string): never => pluginBunRefusal(o, why);
  if (l.st.size === l.core.size && sha256Of(o.path) === sha256Of(l.coreReal)) refuse("is a copy of the core's own binary");
  // A shipped copy's signature is checked on macOS only: on Linux and Windows a shipped plugin Bun has no signature
  // check, which is acceptable because no secret there is tied to a code identity (the Secret Service and the
  // Credential Manager don't admit a process by its signature), so a swapped binary gains no secret the user's own
  // processes couldn't already reach. The file checks above still hold there.
  if (o.kind === "shipped") {
    if (o.platform === "darwin" && !signature.satisfies(o.path, o.requirement)) refuse("isn't signed by MOSS's team as the plugin Bun");
  } else {
    if (!hasDigest(l)) refuse("has no digest recorded beside it (run `bun run dev:daemon`)");
    const recorded = readFileSync(l.digestFile, "utf8").trim();
    const actual = o.platform === "darwin" ? signature.digest(o.path) : `sha256:${sha256Of(o.path)}`;
    if (actual === undefined || recorded !== actual) refuse("isn't the copy `dev:daemon` made (its digest doesn't match the one recorded)");
  }
  if (o.platform === "win32") {
    const hash = sha256Of(o.path);
    const first = acceptedOnWindows.get(o.path);
    if (first !== undefined && first !== hash) refuse("changed since this process first accepted it");
    acceptedOnWindows.set(o.path, hash);
  } else checked.set(o.path, l.key);
}

/** Whether `dev:daemon`'s digest is there, as a plain file. */
const hasDigest = (l: PluginBunLook): boolean => l.digestStat !== undefined && !l.digestStat.isSymbolicLink() && l.digestStat.isFile();

/** The checks off Windows in flight, by what the file and the core were when each began. */
const checking = new Map<string, Promise<void>>();

/** `checkPluginBun`'s rest off Windows with the loop turning: what it reads whole, and what macOS's `codesign` says, waited for first, then
 *  judged as ever (an accepted file's answer is kept, a refusal isn't). */
function checkPluginBunApart(o: PluginBunCheck, l: PluginBunLook): Promise<void> {
  const inFlight = checking.get(l.key);
  if (inFlight !== undefined) return inFlight;
  const check = (async (): Promise<void> => {
    const sums = new Map<string, string>();
    const mac = o.platform === "darwin";
    const sameSize = l.st.size === l.core.size;
    if (sameSize || (!mac && o.kind === "dev" && hasDigest(l))) sums.set(o.path, await sha256Streamed(o.path));
    if (sameSize) sums.set(l.coreReal, await sha256Streamed(l.coreReal));
    const copy = sameSize && sums.get(o.path) === sums.get(l.coreReal);
    const signed = mac && !copy && o.kind === "shipped" ? await codesignSatisfiesLater(o.path, o.requirement) : false;
    const digest = mac && !copy && o.kind === "dev" && hasDigest(l) ? await pluginBunDigestLater(o.path) : undefined;
    judgePluginBun(o, l, (p) => sums.get(p) ?? sha256File(p), { satisfies: () => signed, digest: () => digest });
  })();
  const shared = check.finally(() => { if (checking.get(l.key) === shared) checking.delete(l.key); });
  checking.set(l.key, shared);
  return shared;
}

/** `checkPluginBun` with the loop turning while it reads whole files or `codesign` runs. Answers the file's SHA-256 when it read it for
 *  Windows, where each launch's is a new one. */
async function checkPluginBunStreamed(o: PluginBunCheck): Promise<string | undefined> {
  const looked = lookAtPluginBun(o);
  if (looked === undefined) return undefined;
  if (o.platform !== "win32") {
    await checkPluginBunApart(o, looked);
    return undefined;
  }
  const own = await sha256Streamed(o.path);
  const core = looked.st.size === looked.core.size ? await sha256Streamed(looked.coreReal) : undefined;
  judgePluginBun(o, looked, (p) => (p === o.path ? own : p === looked.coreReal && core !== undefined ? core : sha256File(p)));
  return own;
}

/** A file's bytes in the pieces its stream gives, read through the stream's reader (the stream type is not iterable on
 *  every lib the repository is checked against). */
async function* fileChunks(path: string): AsyncIterable<Uint8Array> {
  const reader = Bun.file(path).stream().getReader();
  let done = false;
  try {
    for (;;) {
      const r = await reader.read();
      if (r.done) { done = true; return; }
      yield r.value;
    }
  } finally {
    if (!done) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** How a whole file is read for its SHA-256 (tests put a slow one in). */
let readWhole: (path: string) => AsyncIterable<Uint8Array> = fileChunks;
/** Tests: the reader `sha256Streamed` uses; none puts the file's own stream back. */
export function setWholeFileReader(r?: (path: string) => AsyncIterable<Uint8Array>): void {
  readWhole = r ?? fileChunks;
}
/** The reads in flight, by path: a launch that asks while one runs shares it; once it ends it is gone. */
const reading = new Map<string, Promise<string>>();

/** A file's SHA-256, streamed (the loop turns between its pieces): a read already in flight for the path, or a new one. */
function sha256Streamed(path: string, o: { fresh?: boolean } = {}): Promise<string> {
  const inFlight = o.fresh === true ? undefined : reading.get(path);
  if (inFlight !== undefined) return inFlight;
  const read = during("plugin Bun: whole-file hash (streamed)", async () => {
    const h = new Bun.CryptoHasher("sha256");
    for await (const piece of readWhole(path)) h.update(piece);
    return h.digest("hex");
  });
  if (o.fresh === true) return read;
  const shared = read.finally(() => { if (reading.get(path) === shared) reading.delete(path); });
  reading.set(path, shared);
  return shared;
}

/** A plugin Bun's digest as `dev:daemon` records it: on macOS its cdhash, once its signature verifies (`cdhash:<hex>`);
 *  elsewhere its SHA-256 (`sha256:<hex>`). Undefined when the signature doesn't verify. */
export function pluginBunDigest(path: string, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform !== "darwin") return `sha256:${sha256File(path)}`;
  if (blocking("codesign verify (child process)", () => spawnSync(CODESIGN, verifyArgs(path), { stdio: "ignore" })).status !== 0) return undefined;
  const shown = blocking("codesign details (child process)", () => spawnSync(CODESIGN, detailArgs(path), { encoding: "utf8" }));
  return cdhashIn(`${shown.stdout ?? ""}\n${shown.stderr ?? ""}`);
}

const CODESIGN = "/usr/bin/codesign";
const verifyArgs = (path: string, requirement?: string): string[] => ["--verify", "--strict", ...(requirement === undefined ? [] : [`-R=${requirement}`]), path];
const detailArgs = (path: string): string[] => ["-dvvv", path];
const cdhashIn = (said: string): string | undefined => {
  const m = /^CDHash=([0-9a-f]{40,64})$/m.exec(said);
  return m === null ? undefined : `cdhash:${m[1]}`;
};

/** `codesign`'s exit code (null: it couldn't be started) and all it said. */
export interface CodesignAnswer { code: number | null; said: string }

/** `codesign` with the loop turning. Never rejects: one that can't be started is no answer, which every check here refuses. */
async function runCodesign(args: readonly string[]): Promise<CodesignAnswer> {
  try {
    const child = Bun.spawn([CODESIGN, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const { code, stdout, stderr } = await answerOf(child, "codesign");
    return { code, said: `${stdout}\n${stderr}` };
  } catch {
    return { code: null, said: "" };
  }
}
let codesign: typeof runCodesign = runCodesign;
/** Tests: what answers in `codesign`'s place where it is waited for; none puts the system's back. */
export function setCodesignForTests(run?: typeof runCodesign): void {
  codesign = run ?? runCodesign;
}

/** `pluginBunDigest` on macOS with the loop turning. */
async function pluginBunDigestLater(path: string): Promise<string | undefined> {
  if ((await during("codesign verify (waited for)", () => codesign(verifyArgs(path)))).code !== 0) return undefined;
  return cdhashIn((await during("codesign details (waited for)", () => codesign(detailArgs(path)))).said);
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** macOS: whether the signature verifies (`--strict`) and meets `requirement`. */
function codesignSatisfies(path: string, requirement: string): boolean {
  return blocking("codesign requirement check (child process)", () => spawnSync(CODESIGN, verifyArgs(path, requirement), { stdio: "ignore" })).status === 0;
}

/** `codesignSatisfies` with the loop turning. */
async function codesignSatisfiesLater(path: string, requirement: string): Promise<boolean> {
  return (await during("codesign requirement check (waited for)", () => codesign(verifyArgs(path, requirement)))).code === 0;
}

/** Whether a command asks for Bun (`bun`, or a path to one): the manifest chooses Bun or not, never which Bun. */
export function isBunCommand(command: string): boolean {
  return /^bun(\.exe)?$/i.test(basename(command.replace(/\\/g, "/")));
}

/** What a process runner needs to hold a plugin's processes to its tree: the run files, and the shared roots (default:
 *  `mossSharedRoots()`). */
export interface PluginRunGuard {
  files: PluginRunFiles;
  shared?: readonly string[];
  /** The plugin-process fence (`plugin-fence.ts`, 2f): on by default where the OS has one; false runs unfenced (tests
   *  of what the load guard alone holds); `userHome` names the home it denies (tests pass a temp one). */
  fence?: false | { userHome?: string };
  /** A plugin tree's network proxy (2g, `startPluginHost`'s `proxyFor`): a fenced process reaches the network only
   *  through it; with none, not at all. */
  proxyFor?: (pluginId: string) => { port: number; env: Record<string, string> } | undefined;
  /** Whether a plugin's stdio MCP servers and hooks reach any host rather than only through its proxy: a wrapper's
   *  with the grant on its install record and no `network:` host declared (`wrapperOpensNetwork`, the owner's ruling
   *  of 2026-11-10). Fenced for files the same. Absent or false: through the proxy. */
  openNetwork?: (pluginId: string) => boolean;
  /** A wrapped stdio server's own folders in the user's home, read-only (its install record's `wrapped.reads`,
   *  re-checked: `wrapperReads`). Absent: none. */
  reads?: (pluginId: string) => readonly string[];
  /** The files and folders the user picked for a plugin (`PluginGrants.fencePaths`): its processes read the open picks
   *  and read and write the save picks and export folders. Absent: none. */
  picked?: (pluginId: string) => { read: readonly string[]; write: readonly string[] };
  /** The helper a plugin may use (§5.2, `plugin-helper.ts`: its own, or the one whose owner lists it): its stdio servers
   *  connect to its socket, read its data folder, and hold a lease on it while they run. Absent, or undefined for a
   *  plugin: it may use none. */
  helper?: (pluginId: string) => PluginHelperAccess | undefined;
}

const lockedFolders = new Set<string>();
/** Windows: the folder is the user's alone (inheritance removed, the user's SID granted full control, as `lockRunDir` does the run folder),
 *  through System32's `icacls`. The guard and the `bin\\bun.exe` link inside are only as private as this folder is. Throws when it can't:
 *  no plugin process starts in a folder anyone else may write. */
function lockFolderToUser(folder: string): void {
  if (lockedFolders.has(folder)) return;
  const { sid, argv } = lockOf(folder);
  const r = blocking("icacls.exe (child process)", () => spawnSync(argv[0]!, argv.slice(1), { stdio: "ignore", windowsHide: true }));
  lockedNow(folder, sid, r.status === 0);
}
/** The same lock made ahead of `ensurePluginRunFiles`, the engine's main thread free while icacls runs: the engine waits for it before it makes
 *  the run files, which find the folder locked. Refuses (rejects) as they would, and for one that didn't end in time. Off Windows nothing. */
export function lockPluginRunFolder(dir: string, o: { platform?: NodeJS.Platform; sid?: string; run?: typeof runHelper; look?: typeof lockedNow } = {}): Promise<void> {
  const folder = join(dir, "plugin-run");
  if ((o.platform ?? process.platform) !== "win32" || lockedFolders.has(folder)) return Promise.resolve();
  const under = locking.get(folder);
  if (under !== undefined) return under;
  const mine = (async () => {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (!lstatSync(folder).isDirectory()) return; // a link, or no folder: refused there too
    const { sid, argv } = lockOf(folder, o.sid);
    const r = await (o.run ?? runHelper)(argv, { timeoutMs: LOCK_WAIT_MS });
    if (r.timedOut === true) throw new Error(`plugin processes can't start: locking ${folder} to this user took longer than ${LOCK_WAIT_MS / 1000} s`);
    (o.look ?? lockedNow)(folder, sid, r.code === 0);
  })().finally(() => locking.delete(folder));
  locking.set(folder, mine);
  return mine;
}
const LOCK_WAIT_MS = 120_000;
const locking = new Map<string, Promise<void>>();

function lockOf(folder: string, sid: string | null = currentUserSid()): { sid: string; argv: string[] } {
  if (sid === null) throw new Error(`plugin processes can't start: no user SID to lock ${folder} to`);
  return { sid, argv: [`${systemDirectory()}\\icacls.exe`, folder, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`] };
}
function lockedNow(folder: string, sid: string, ended: boolean): void {
  if (!ended) throw new Error(`plugin processes can't start: icacls refused to lock ${folder} to this user`);
  // And look: the guard's whole Windows case is this ACL, so what icacls said is not taken for what is there. The owner must be the
  // user, Administrators or SYSTEM and nobody else allowed (the Windows sandbox's own check, fence/win-sandbox.ts).
  const problem = ownerOnlyProblem(folder, sid);
  if (problem !== null) throw new Error(`plugin processes can't start: ${folder} is not owner-only (${problem})`);
  lockedFolders.add(folder);
}

/** Windows: `bin\\bun.exe` is the plugin Bun by a symlink where the user may make one, and otherwise (a standard user without Developer
 *  Mode: EPERM) by a hard link, which needs no privilege, and where that can't be made either (another volume) by a copy checked against the
 *  original's SHA-256 when it is made and again at every start (never by size and time). Each is judged again at every start, so a swapped file is replaced. The folder is the user's alone (`lockFolderToUser`). */
export function placeBunOnWindows(bunLink: string, bun: string, ops: { symlink: typeof symlinkSync; link: typeof linkSync } = { symlink: symlinkSync, link: linkSync }): void {
  const current = (): boolean => {
    try {
      const l = lstatSync(bunLink);
      if (l.isSymbolicLink()) return readlinkSync(bunLink) === bun;
      const b = statSync(bun);
      if (!l.isFile() || l.size !== b.size) return false;
      if (l.ino !== 0 && l.ino === b.ino && l.dev === b.dev) return true; // a hard link: the one file, whose bytes `checkPluginBun` judges
      // A copy is the same bytes or it is replaced: its size and time can be set by anyone who can write it, so they prove nothing.
      return sha256Hex(readFileSync(bunLink)) === sha256Hex(readFileSync(bun));
    } catch {
      return false;
    }
  };
  if (current()) return;
  try { unlinkSync(bunLink); } catch { /* none yet */ }
  try {
    ops.symlink(bun, bunLink);
    return;
  } catch (err) {
    if ((err as { code?: string }).code !== "EPERM" && (err as { code?: string }).code !== "EACCES") throw err;
  }
  try {
    ops.link(bun, bunLink);
    return;
  } catch { /* another volume, or a file system with no hard links: a copy */ }
  copyFileSync(bun, bunLink);
  const t = statSync(bun);
  utimesSync(bunLink, t.atime, t.mtime);
  if (sha256Hex(readFileSync(bunLink)) !== sha256Hex(readFileSync(bun))) {
    rmSync(bunLink, { force: true });
    throw new Error("plugin processes can't start: the copy of the plugin Bun differs from the original");
  }
}

/** `placeBunOnWindows`'s links, made with no whole-file read: a symlink or hard link to the plugin Bun stays or is made; a copy (another
 *  volume) is left for `placeBunOnWindowsStreamed` to judge, or to make. */
export function linkBunOnWindows(bunLink: string, bun: string, ops: { symlink: typeof symlinkSync; link: typeof linkSync } = { symlink: symlinkSync, link: linkSync }): void {
  if (placing.has(bunLink)) return; // a placement under way judges it
  try {
    const l = lstatSync(bunLink);
    if (l.isSymbolicLink() && readlinkSync(bunLink) === bun) return;
    const b = statSync(bun);
    if (l.isFile() && l.ino !== 0 && l.ino === b.ino && l.dev === b.dev) return;
    if (l.isFile() && !l.isSymbolicLink() && l.size === b.size) return; // a copy: its bytes are judged by the streamed placement
  } catch { /* none yet */ }
  try { unlinkSync(bunLink); } catch { /* none yet */ }
  try {
    ops.symlink(bun, bunLink);
    return;
  } catch (err) {
    if ((err as { code?: string }).code !== "EPERM" && (err as { code?: string }).code !== "EACCES") throw err;
  }
  try { ops.link(bun, bunLink); } catch { /* another volume: the streamed placement copies it */ }
}

/** `placeBunOnWindows` for a launch: the copy's bytes judged against the plugin Bun's SHA-256 this launch read (`programSha256`), each
 *  read streamed, the copy written off the loop and hashed after it is written. One placement at a time per link. */
export function placeBunOnWindowsStreamed(bunLink: string, bun: string, programSha256: string | undefined, ops: StreamedPlaceOps = { symlink: symlinkSync, link: linkSync }): Promise<void> {
  const before = placing.get(bunLink) ?? Promise.resolve();
  const mine = before.catch(() => undefined).then(() => placeStreamed(bunLink, bun, programSha256, ops));
  const kept = mine.finally(() => { if (placing.get(bunLink) === kept) placing.delete(bunLink); });
  placing.set(bunLink, kept);
  return mine;
}
const placing = new Map<string, Promise<void>>();
/** The calls a streamed placement makes (tests): the links, and the copy (fs/promises' by default). */
export type StreamedPlaceOps = { symlink: typeof symlinkSync; link: typeof linkSync; copy?: (from: string, to: string) => Promise<void> };

async function placeStreamed(bunLink: string, bun: string, programSha256: string | undefined, ops: StreamedPlaceOps): Promise<void> {
  const program = (): Promise<string> => (programSha256 !== undefined ? Promise.resolve(programSha256) : sha256Streamed(bun));
  const current = async (): Promise<boolean> => {
    try {
      const l = lstatSync(bunLink);
      if (l.isSymbolicLink()) return readlinkSync(bunLink) === bun;
      const b = statSync(bun);
      if (!l.isFile() || l.size !== b.size) return false;
      if (l.ino !== 0 && l.ino === b.ino && l.dev === b.dev) return true; // a hard link: the one file, whose bytes `checkPluginBun` judges
      // A copy is the same bytes or it is replaced: its size and time can be set by anyone who can write it, so they prove nothing.
      return (await sha256Streamed(bunLink)) === (await program());
    } catch {
      return false;
    }
  };
  if (await current()) return;
  // Made at a name of its own in the same folder and renamed into place: a start by the PATH meanwhile finds the old file
  // or the whole new one, never none and never part of a copy.
  const next = `${bunLink}.${process.pid}-${Math.random().toString(36).slice(2)}.new`;
  const place = (): void => {
    try {
      renameSync(next, bunLink);
    } catch (err) {
      rmSync(next, { force: true });
      throw err;
    }
  };
  try {
    ops.symlink(bun, next);
    return place();
  } catch (err) {
    if ((err as { code?: string }).code !== "EPERM" && (err as { code?: string }).code !== "EACCES") throw err;
  }
  try {
    ops.link(bun, next);
    return place();
  } catch { /* another volume, or a file system with no hard links: a copy */ }
  try {
    await during("plugin Bun: copy into the run folder", () => (ops.copy ?? copyFile)(bun, next));
    const t = statSync(bun);
    utimesSync(next, t.atime, t.mtime);
    if ((await sha256Streamed(next, { fresh: true })) !== (await program())) throw new Error("plugin processes can't start: the copy of the plugin Bun differs from the original");
  } catch (err) {
    rmSync(next, { force: true });
    throw err;
  }
  place();
}

/** Before a plugin Bun starts: the plugin Bun checked for this launch (`pluginBunForLaunch`) and, on Windows, `bin\\bun.exe` judged
 *  against it (`placeBunOnWindowsStreamed`, the one read of the plugin Bun serving both); answers the plugin Bun's path. Off Windows it
 *  is `pluginBun`. Every launch of a plugin Bun waits for one that ended for it. */
export async function verifyPluginBun(files: PluginRunFiles, o: { options?: PluginBunOptions; ops?: StreamedPlaceOps } = {}): Promise<string> {
  const options = o.options ?? pluginBunOptionsHere(files.mossHome);
  const platform = options.platform ?? process.platform;
  const { path, sha256 } = await pluginBunForLaunch(options);
  if (platform === "win32") await placeBunOnWindowsStreamed(join(files.bin, "bun.exe"), path, sha256, o.ops);
  return path;
}

/** The run files' folder in `dir`, made, and refused (thrown) unless it is this user's alone. */
function privateRunFolder(dir: string): string {
  const folder = join(dir, "plugin-run");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  // The guard is only as good as its file: the folder must be a real one of this user's that no one else can write.
  const st = lstatSync(folder);
  const uid = process.getuid?.();
  // Windows reports every folder as 0o777 and has no owner uid, so the mode test refused every Windows home ("not a private folder")
  // and no plugin process ever started there. What keeps this folder private there is the ACL on its parent, the run folder
  // (`lockRunDir`, platform/pair/run-files.ts: the user's SID alone, inheritance removed), which a folder made inside it inherits. That
  // runs after this does, and not at all for a daemon with no pair, and a home on another drive inherits Authenticated Users:Modify,
  // so the folder is locked here too, and a start that can't lock it fails closed (`lockFolderToUser`).
  const windows = process.platform === "win32";
  if (windows && st.isDirectory()) lockFolderToUser(folder);
  if (!st.isDirectory() || (!windows && ((uid !== undefined && st.uid !== uid) || (st.mode & 0o022) !== 0))) {
    throw new Error(`${folder} is not a private folder of this user's; plugin processes can't start`);
  }
  return folder;
}

/** `ensurePluginRunFiles` for the engine: off Windows the plugin Bun is checked first with the loop turning (macOS's `codesign` reads all of
 *  it), and only then are the files made, which finds that answer kept. A refusal throws and nothing is made, as there. On Windows nothing is
 *  waited for here: with `verifyAtLaunch` the whole-file check is the caller's `verifyPluginBun`. */
export async function pluginRunFilesReady(dir: string, o: Parameters<typeof ensurePluginRunFiles>[1]): Promise<PluginRunFiles> {
  const options = pluginBunOptionsHere(o.mossHome);
  if ((options.platform ?? process.platform) !== "win32") {
    privateRunFolder(dir);
    await pluginBunForLaunch(options);
  }
  return blocking("plugin run files: written", () => ensurePluginRunFiles(dir, o));
}

/** Writes MOSS's bunfig and guard for plugin processes into `dir` (the daemon's run folder), and returns their paths.
 *  On Windows it checks the plugin Bun and places `bin\\bun.exe` before it returns, throwing on a refusal; `verifyAtLaunch`
 *  leaves the whole-file part to `verifyPluginBun`, and only a caller that waits for that verify before every start of the
 *  plugin Bun may pass it (the plugin host, a supervised host, a client build). `bunOps`: the link calls (tests).
 *  The home's path may be any (a person called Jo Smith has a space in theirs): `bunOptions` writes the flags so. Never a
 *  folder in the shared temp folder, where one plugin's process could rewrite the guard the others load (#345's review). */
export function ensurePluginRunFiles(dir: string, o: { mossHome: string; verifyAtLaunch?: boolean; bunOps?: { symlink: typeof symlinkSync; link: typeof linkSync } }): PluginRunFiles {
  const folder = privateRunFolder(dir);
  // Always named by the caller, never `~/.moss` by default: a fenced process's temp and data folders are made under
  // it, so a default would put a test's folders in the real home (#345).
  const mossHome = o.mossHome;
  // Every run file by its real path (`/var` is `/private/var` on macOS): a fenced process can't resolve a link through
  // a folder it may only stat, so what it's handed must need no resolving (2f).
  const real = realpathSync(folder);
  const files: PluginRunFiles = { bunfig: join(real, "bunfig.toml"), guard: join(real, "guard.mjs"), hostGuard: join(real, "host-guard.mjs"), bin: join(real, "bin"), mossHome };
  mkdirSync(files.bin, { recursive: true, mode: 0o700 });
  const bunWindows = (pluginBunOptionsHere(mossHome).platform ?? process.platform) === "win32";
  const bunLink = join(files.bin, bunWindows ? "bun.exe" : "bun");
  if (bunWindows && o.verifyAtLaunch === true) {
    // The caller waits for `verifyPluginBun` for its launch before it starts the plugin Bun: here only the checks that read
    // no whole file, and the links (a copy is judged, or made, by that verify).
    const options = pluginBunOptionsHere(mossHome);
    const check = pluginBunCheckOf(options);
    if (check !== undefined) lookAtPluginBun(check);
    linkBunOnWindows(bunLink, check?.path ?? options.execPath, o.bunOps);
  } else if (bunWindows) {
    // Everything before it returns, refusing (throwing) as a launch would: what reaches `bun` from here (a hook, a stdio
    // server's own script by the PATH) is the plugin Bun, judged.
    placeBunOnWindows(bunLink, pluginBun(mossHome), o.bunOps);
  } else {
    const bun = pluginBun(mossHome);
    let linked: string | undefined;
    try {
      linked = readlinkSync(bunLink);
    } catch {
      linked = undefined;
    }
    if (linked !== bun) {
      try {
        unlinkSync(bunLink);
      } catch {
        /* none yet */
      }
      symlinkSync(bun, bunLink);
    }
  }
  // Written whole, never through a planted link (plugin-host/run-file.ts); `pluginRunFileChecks` names what each
  // start then checks.
  for (const [path, text] of [[files.bunfig, PLUGIN_BUNFIG], [files.guard, PLUGIN_GUARD_SOURCE], [files.hostGuard, pluginHostGuardSource(files)], [join(real, SPAWN_TRAMPOLINE_FILE), SPAWN_TRAMPOLINE_SOURCE]] as const) {
    writeRunFile(path, text);
  }
  return files;
}

/** The run files a plugin process starts from, with the SHA-256 of the text MOSS writes into each: the bunfig and
 *  the plugin guard for every plugin process (and each host worker), the host guard too for a host process. Checked
 *  (`checkRunFiles`) immediately before the start, so a file a plugin rewrote refuses it (#312's review, S1). */
export function pluginRunFileChecks(files: PluginRunFiles, o: { host?: boolean } = {}): RunFileCheck[] {
  return [
    { path: files.bunfig, sha256: sha256Hex(PLUGIN_BUNFIG) },
    { path: files.guard, sha256: sha256Hex(PLUGIN_GUARD_SOURCE) },
    // The spawn trampoline a fenced start runs through (#357), beside the guard.
    { path: join(dirname(files.guard), SPAWN_TRAMPOLINE_FILE), sha256: sha256Hex(SPAWN_TRAMPOLINE_SOURCE) },
    ...(o.host === true ? [{ path: files.hostGuard, sha256: sha256Hex(pluginHostGuardSource(files)) }] : []),
  ];
}

/** The Bun flags every plugin process runs with. */
export function pluginBunFlags(files: Pick<PluginRunFiles, "bunfig" | "guard">): string[] {
  return [`--config=${files.bunfig}`, "--no-env-file", "--no-macros", `--preload=${files.guard}`];
}

/** Flags as `BUN_OPTIONS` carries them. Bun splits it on spaces, and what holds a space is one option only when the quotes are around the
 *  whole of it: `"--config=/Users/Jo Smith/x"`, a backslash before a quote or a backslash inside. Then every flag is quoted, since a bare one
 *  takes a quoted one after it for its value: `--no-macros "--preload=..."` starts without the guard, and says nothing (Bun 1.4.4). */
export function bunOptions(flags: readonly string[]): string {
  if (!flags.some((f) => /\s/.test(f))) return flags.join(" ");
  return flags.map((f) => `"${f.replace(/["\\]/g, "\\$&")}"`).join(" ");
}

/** The plugin host process's flags: the plugin flags with the host's guard in place of the plugin guard. */
export function pluginHostBunFlags(files: PluginRunFiles): string[] {
  return [`--config=${files.bunfig}`, "--no-env-file", "--no-macros", `--preload=${files.hostGuard}`];
}

/** Variables a plugin process never inherits: they change what Bun or Node loads, or they're what MOSS's guard and
 *  host read, which only MOSS sets (#322's review, B1). */
const DROPPED_ENV_SOURCE = "^(NODE_OPTIONS|BUN_OPTIONS|NODE_PATH|BUN_BE_BUN|BUN_CONFIG_.+|NODE_EXTRA_CA_CERTS_.+|MOSS_PLUGIN_(HOST|ROOT|SHARED|WORKER|NO_NATIVES))$";
/** On Windows environment names are case-insensitive (`node_options` is NODE_OPTIONS), so there they match without case. */
export const droppedEnv = (platform: NodeJS.Platform = process.platform): RegExp => new RegExp(DROPPED_ENV_SOURCE, platform === "win32" ? "i" : "");
const DROPPED_ENV = droppedEnv();

/** Names a plugin's manifest never sets in a process's environment (#322's review, B1): MOSS's own (`MOSS_*`), and
 *  what changes how Bun, Node or the dynamic loader loads code. `NODE_ENV` and `NODE_NO_WARNINGS` load nothing. The
 *  SDK's validation refuses the same (`reserved_env`). */
export const RESERVED_PLUGIN_ENV = RESERVED_ENV;

/** Throws, naming each one, when `env` (a plugin manifest's) sets a reserved name (`RESERVED_PLUGIN_ENV`). */
export function refuseReservedPluginEnv(env: Readonly<Record<string, string>> | undefined, what: string): void {
  const reserved = Object.keys(env ?? {}).filter((k) => RESERVED_PLUGIN_ENV.test(k)).sort();
  if (reserved.length > 0) throw new Error(`${what} sets ${reserved.join(", ")} in its environment, which only MOSS sets; it doesn't start`);
}

/** How a plugin's Bun process starts (a supervised host): the plugin Bun with `args`, and the guarded environment.
 *  The supervisor and the compiled-core probe (`packages/cli/src/plugin-run-probe.ts`) share it. */
export function pluginBunLaunch(args: readonly string[], base: Readonly<Record<string, string | undefined>>, o: { pluginRoot: string; files: PluginRunFiles; shared?: readonly string[]; bun?: string }): { cmd: string[]; env: Record<string, string> } {
  return { cmd: [o.bun ?? pluginBun(o.files.mossHome), ...args], env: guardedPluginEnv(base, o) };
}

/** What one start of a `stdio` server has beside its manifest's command. */
export interface ServerStart {
  /** The user's folders it names to write (`outside.write`), as real paths (`foldersHere`). */
  writes?: readonly string[];
  /** The session it runs for, where each session has a process of its own (`process: "session"`). */
  session?: string;
  /** What it may reach and its sandbox's profile, where both were worked out already (`serverReach`, `readyToStart`); else they are here. */
  reach?: ServerReach & { profile?: string };
}

/** What a plugin's stdio server may reach, and the environment that comes with it. */
export interface ServerReach { fence: PluginFenceInput; env: Record<string, string> }

/** The fence of a plugin's stdio server (2f) as things stand now; none where this computer has none, or it is off. */
export function serverReach(pluginRoot: string, guard: PluginRunGuard, pluginId?: string, project?: ProjectAccess, o: Pick<ServerStart, "writes"> = {}): ServerReach | undefined {
  if (guard.fence === false || !pluginFenceAvailable()) return undefined;
  const open = pluginId !== undefined && guard.openNetwork?.(pluginId) === true;
  const proxy = pluginId !== undefined && !open ? guard.proxyFor?.(pluginId) : undefined;
  const { fence, env } = toolFence({ files: guard.files, shared: guard.shared ?? mossSharedRoots(), pluginRoot, ...(pluginId !== undefined ? { pluginId } : {}), ...(guard.fence?.userHome ? { userHome: guard.fence.userHome } : {}), name: `mcp-${pluginId ?? basename(pluginRoot)}`, ...(project !== undefined ? { project } : {}), ...(proxy !== undefined ? { proxyPort: proxy.port } : {}), ...(open ? { openNetwork: true } : {}), ...(pluginId !== undefined ? { reads: guard.reads?.(pluginId) ?? [] } : {}), ...(pluginId !== undefined && guard.picked ? { picked: guard.picked(pluginId) } : {}), ...((o.writes?.length ?? 0) > 0 ? { writes: o.writes! } : {}), ...helperReach(guard, pluginId) });
  return { fence, env: { ...env, ...(proxy?.env ?? {}) } };
}
/** The environment variable that says so: the id every call carries as `_meta["moss/session"]`. */
export const SESSION_ENV = "MOSS_SESSION";

/** A plugin's stdio MCP server, as the runtime starts it (#234's checks 4 and 5). Every one, whatever its command, gets
 *  the guarded environment, as a hook does: MOSS's flags in `BUN_OPTIONS`, the plugin's folder, the plugin Bun's
 *  folder first on the PATH (so `sh -c "bun server.ts"` runs guarded on it), and empties for what changes loading, so
 *  no merge of the runtime's own environment under it brings `NODE_OPTIONS`, `NODE_PATH`, `BUN_CONFIG_*` or another
 *  `BUN_OPTIONS` back; `BUN_BE_BUN` it never carries, and the guard deletes it. A Bun command runs on the plugin Bun (`pluginBun`); any other program
 *  is the plugin's own, which the OK covers and MOSS doesn't confine. Every plugin-sourced stdio entry goes through
 *  this. */
export function guardedMcpServer<E extends { command: string; args?: string[]; env?: Record<string, string> }>(entry: E, pluginRoot: string, guard: PluginRunGuard, pluginId?: string, project?: ProjectAccess, o: ServerStart = {}): E {
  const own = entry.env ?? {};
  refuseReservedPluginEnv(own, `the plugin MCP server at ${pluginRoot} (${basename(entry.command)})`);
  // The runtime starts the server later; this is the last moment MOSS holds it: the bunfig and guard it will preload
  // are checked here (#312's review, S1), so a rewritten one refuses the hand-off.
  checkRunFiles(pluginRunFileChecks(guard.files), `the plugin MCP server at ${pluginRoot}`);
  const env = guardedPluginEnv({ ...own, PATH: [guard.files.bin, own.PATH ?? process.env.PATH].filter((p) => p !== undefined && p !== "").join(delimiter) }, { pluginRoot, ...guard });
  // Never `BUN_BE_BUN`, not even empty: Bun may take it as set. The runtime's merge copies six baseline names only.
  for (const k of ["NODE_OPTIONS", "NODE_PATH", ...Object.keys(process.env).filter((k) => DROPPED_ENV.test(k) && k !== "BUN_OPTIONS" && k !== "BUN_BE_BUN")]) env[k] = "";
  if (o.session !== undefined && !o.session.includes("\0")) env[SESSION_ENV] = o.session;
  // The person's home, as a host half of its own has it: a folder it names is `~/…` there. What it may open stays the fence's. (Fenced, it starts with
  // this environment alone, so the launcher's own HOME never reaches it.) A server that names another home itself keeps that.
  const homeName = process.platform === "win32" ? "USERPROFILE" : "HOME";
  if (env[homeName] === undefined) env[homeName] = (guard.fence !== false ? guard.fence?.userHome : undefined) ?? homedir();
  const command = isBunCommand(entry.command) ? pluginBun(guard.files.mossHome) : entry.command;
  // Under the fence (2f): the command runs through sandbox-exec with a profile for this plugin.
  const reach = o.reach ?? serverReach(pluginRoot, guard, pluginId, project, o);
  if (reach !== undefined) {
    Object.assign(env, reach.env);
    // Started by the runtime, in the folder it chooses; the trampoline makes it its own TCC-responsible process.
    const spawned = fencedSpawn({ cmd: [command, ...(entry.args ?? [])], env, fence: reach.fence, files: guard.files, ...(o.reach?.profile !== undefined ? { profile: o.reach.profile } : {}) });
    const [cmd, ...args] = spawned.cmd;
    return { ...entry, command: cmd!, args, env: spawned.env };
  }
  return { ...entry, command, env };
}

/** A plugin's helper's socket and data folder, for its stdio server's fence (§5.2); none for a plugin without one. */
function helperReach(guard: PluginRunGuard, pluginId: string | undefined): { helper?: { socket: string; data: string } } {
  const h = pluginId !== undefined ? guard.helper?.(pluginId) : undefined;
  return h !== undefined ? { helper: { socket: h.socket, data: h.data } } : {};
}

/** The packages a plugin may load from MOSS's own install (the plugin SDK and what it imports), as folders. */
export function mossSharedRoots(): string[] {
  const out: string[] = [];
  for (const name of ["@waifucave/moss-plugin-sdk", "@waifucave/moss-protocol", "zod"]) {
    try {
      // Resolved from this file (its folder, as before), so the loop watch's module line names it as the importer.
      out.push(realpathSync(dirname(Bun.resolveSync(`${name}/package.json`, import.meta.path))));
    } catch {
      /* not installed beside the core: not shared */
    }
  }
  return out;
}

/** The first `node_modules` folder above `pluginRoot`, to the filesystem root, that doesn't hold one of MOSS's shared
 *  package roots, or undefined (#234's check 6, L4). Bun looks there for a dependency a plugin doesn't ship, including
 *  one a computed `import()` names, which no static check can read, so a plugin process doesn't start beside one. */
export function nodeModulesAbove(pluginRoot: string, shared: readonly string[]): string | undefined {
  let root: string;
  try {
    root = realpathSync(pluginRoot);
  } catch {
    root = resolve(pluginRoot);
  }
  const holds = (folder: string) => shared.some((s) => s === folder || s.startsWith(folder.endsWith(sep) ? folder : folder + sep));
  for (let d = dirname(root); ; d = dirname(d)) {
    const nm = join(d, "node_modules");
    let real: string | undefined;
    try {
      real = statSync(nm).isDirectory() ? realpathSync(nm) : undefined;
    } catch {
      real = undefined;
    }
    if (real !== undefined && !holds(real)) return nm;
    if (dirname(d) === d) return undefined;
  }
}

/** Throws, naming the folder, when a `node_modules` sits above the plugin's folder (`nodeModulesAbove`). */
export function refuseNodeModulesAbove(pluginRoot: string, shared: readonly string[]): void {
  const nm = nodeModulesAbove(pluginRoot, shared);
  if (nm !== undefined) {
    throw new Error(`a node_modules folder at ${nm} is above the plugin's folder ${pluginRoot}: Bun would look there for a dependency the plugin doesn't ship, so its code doesn't run. Remove or move ${nm}, or move the plugin (a development folder) somewhere without one above it`);
  }
}

/** `base` without the dropped names. On Windows, where a name's case doesn't matter, each name is written in capitals
 *  first, so `Path` and `PATH` (or `node_options` and the guard's own names) can't both reach the process and leave which
 *  one wins to the OS (#322's reviewer); the later one in `base` wins. */
export function envWithoutDropped(base: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const env: Record<string, string> = {};
  const dropped = platform === process.platform ? DROPPED_ENV : droppedEnv(platform);
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined || dropped.test(k)) continue;
    env[platform === "win32" ? k.toUpperCase() : k] = v;
  }
  return env;
}

/** A plugin process's environment: `base` without what changes loading, MOSS's flags in `BUN_OPTIONS`, and what the
 *  guard reads. `pluginRoot` is the plugin's top-level folder. */
export function guardedPluginEnv(base: Readonly<Record<string, string | undefined>>, o: { pluginRoot: string; files: PluginRunFiles; shared?: readonly string[] }): Record<string, string> {
  const env = envWithoutDropped(base);
  env.BUN_OPTIONS = bunOptions(pluginBunFlags(o.files));
  let root: string;
  try {
    root = realpathSync(o.pluginRoot);
  } catch {
    root = resolve(o.pluginRoot); // missing: the guard's own realpath fails, and the process loads nothing
  }
  env.MOSS_PLUGIN_ROOT = root;
  const shared = o.shared ?? mossSharedRoots();
  refuseNodeModulesAbove(root, shared);
  env.MOSS_PLUGIN_SHARED = JSON.stringify(shared);
  return env;
}
