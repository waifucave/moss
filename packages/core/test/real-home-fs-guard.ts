// The preload's file-system guard on the real home's app folders: in a test process, no file-system call reaches
// `<home>/.moss*`, `<home>/.claude*` or the home of an install MOSS was renamed from (`OTHER_INSTALL_HOMES`,
// src/other-installs.ts, each name with any suffix) of the account's own home (the password database's), nor of the home this
// process started with when that IS the account's home or the account's is unknown (`homesToGuard`: a start home somebody
// already redirected to a throwaway folder is not guarded). Not even a stat or a realpath: a test
// runs with a throwaway home (./throwaway-home.ts), so every home a test resolves is that one.
//
// How: the `node:fs` and `node:fs/promises` calls that take a path, and `Bun.file` / `Bun.write`, are wrapped once.
// A wrapped call whose path is one of those folders, or under one, throws `RealHomeRefused` before the disk is asked,
// and is recorded. A caller that swallows errors (a realpath that falls back to the path as written) would hide the
// throw, so the record is what makes it visible: the preload's `afterEach` fails the test that made the call, and
// `afterAll` (and the exit check) the file, for calls made outside any test. A record names the call, the folder's
// class (`.moss*` and so on) and the first `src/` frame, never the path itself.
//
// Wrapping: the CommonJS `fs` object is changed in place (what `require("fs")` callers and `fs.promises` see), and
// `node:fs`, `fs`, `node:fs/promises` and `fs/promises` are mocked to the same objects (what ESM imports see: under
// Bun a named `node:fs` import does not follow the CommonJS object, and `mock.module` updates bindings already made).
import { mock } from "bun:test";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { LEGACY_DEV_HOME_DIR, LEGACY_HOME_DIR } from "../src/legacy-names";
import { OTHER_INSTALL_HOMES } from "../src/other-installs";

const require = createRequire(import.meta.url);
/** The runtime's own URL class, taken before a DOM preload (happy-dom) replaces the global. */
const NodeURL = URL;
type AnyFn = (...args: unknown[]) => unknown;

/** The folder classes refused, by the first name under a guarded home: MOSS's, Claude's, and the homes of the installs
 *  MOSS was renamed from (`OTHER_INSTALL_HOMES` but the legacy rollback homes), each by its plain name. */
const LEGACY = new Set([LEGACY_HOME_DIR, LEGACY_DEV_HOME_DIR]);
const CLASSES: readonly string[] = [".moss", ...new Set(OTHER_INSTALL_HOMES.filter((o) => !LEGACY.has(o.dir)).map((o) => o.dir.replace(/-dev$/, ""))), ".claude"];
/** Any of the classes anywhere in a path: a path without one is passed at once. */
const CLASS_NAME = new RegExp(CLASSES.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "i");

/** What a refused call throws (never ENOENT: a caller that reads "absent" from it would change behaviour unseen). */
export class RealHomeRefused extends Error {
  readonly code = "MOSS_TEST_REAL_HOME";
  constructor(call: string, cls: string) {
    super(`test guard: ${call} refused a path in the real home's ${cls}* folder (tests use throwaway default homes)`);
    this.name = "RealHomeRefused";
  }
}

export interface Refusal { call: string; cls: string; frame: string; chain: string }

const refusals: Refusal[] = [];
let homes: string[] = [];
const win = process.platform === "win32";
const fold = (p: string): string => (win || process.platform === "darwin" ? p.toLowerCase() : p);
const P = win ? win32 : posix;

/** The guarded homes (folded), each as given and as the disk spells it. */
export function guardHomes(list: readonly string[]): void {
  const real = (p: string): string => { try { return (originals.realpathSync as AnyFn)(p) as string; } catch { return p; } };
  homes = [...new Set(list.filter((h) => h !== "" && P.isAbsolute(h)).flatMap((h) => [P.resolve(h), P.resolve(real(h))]).map(fold))];
}

/** Which homes a test process guards, given the home it started with and the account's home folders (the password database's;
 *  empty when unknown). The account's home is ALWAYS guarded. The start home is guarded when it is the account's home (the same
 *  path or the same real path), and when the account's home is unknown (then it is all there is to guard). A start home that is a
 *  DIFFERENT folder from a known account home was already redirected by whoever started the run (a throwaway HOME): it is not
 *  guarded. `real` is the real-path lookup (a seam for the rows). */
export function homesToGuard(start: string, accounts: readonly string[], real: (p: string) => string = (p) => { try { return (originals.realpathSync as AnyFn)(p) as string; } catch { return p; } }): string[] {
  const known = accounts.filter((h) => h !== "");
  if (known.length === 0) return start === "" ? [] : [start];
  const mine = new Set([fold(P.resolve(start)), fold(P.resolve(real(start)))]);
  const isAccount = known.some((h) => mine.has(fold(P.resolve(h))) || mine.has(fold(P.resolve(real(h)))));
  return isAccount ? [...new Set([start, ...known])] : [...known];
}

/** The homes guarded now (folded). */
export function guardedHomes(): string[] { return [...homes]; }

/** The class `p` falls in under a guarded home, or undefined. Only a DIRECT child of a home counts: a throwaway home made
 *  somewhere under the real one (a CI runner's work folder) is not refused. */
export function refusedClass(p: unknown): string | undefined {
  let s: string;
  if (typeof p === "string") s = p;
  else if (p instanceof NodeURL || p instanceof URL) { if (p.protocol !== "file:") return undefined; s = fileURLToPath(p); }
  else if (p instanceof Uint8Array) s = Buffer.from(p).toString("utf8");
  else return undefined; // a descriptor, or a BunFile made through the wrapped Bun.file
  if (s === "" || homes.length === 0) return undefined;
  // The fast way out, for nearly every call: no class name anywhere in the path (nor, for a relative one, in the working folder).
  if (!CLASS_NAME.test(s) && (P.isAbsolute(s) || !CLASS_NAME.test(process.cwd()))) return undefined;
  const at = fold(P.resolve(s));
  for (const h of homes) {
    const prefix = h.endsWith(P.sep) ? h : h + P.sep;
    if (!at.startsWith(prefix)) continue;
    const first = at.slice(prefix.length).split(P.sep)[0] ?? "";
    const cls = CLASSES.find((c) => first.startsWith(c));
    if (cls !== undefined) return cls;
  }
  return undefined;
}

/** The `src/` frames of a refused call's stack, innermost first, each as `packages/…:line:col` (never the refused path). */
function srcFrames(stack: string | undefined): string[] {
  const lines = (stack ?? "").split("\n").slice(1).filter((l) => !/real-home-fs-guard/.test(l));
  const short = (l: string) => l.trim().replace(/^at /, "").replace(/.*[\\/](packages[\\/])/, "$1").replace(/\)$/, "");
  const src = lines.filter((l) => /[\\/]packages[\\/][^\\/]+[\\/]src[\\/]/.test(l) && !/node_modules/.test(l)).map(short);
  return src.length > 0 ? src : lines.slice(0, 1).map(short);
}

function check(call: string, args: readonly unknown[], at: readonly number[]): void {
  for (const i of at) {
    const cls = refusedClass(args[i]);
    if (cls === undefined) continue;
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 40;
    const err = new RealHomeRefused(call, cls);
    Error.stackTraceLimit = limit;
    // The preload's own watch (./real-home-watch.ts) lstats the places a fence makes first, some under `.claude`, to see that no test made them.
    if (/real-home-watch\.ts/.test(err.stack ?? "")) continue;
    const frames = srcFrames(err.stack);
    refusals.push({ call, cls, frame: frames[0] ?? "", chain: frames.slice(0, 6).join(" < ") });
    throw err;
  }
}

/** The refusals since the last take, then cleared. */
export function takeRefusals(): Refusal[] { return refusals.splice(0); }
/** How a list of refusals reads in a failure. */
export function describeRefusals(list: readonly Refusal[]): string {
  return `${list.length} file-system call(s) reached the real home's app folders: ${list.slice(0, 12).map((r) => `${r.call} in ${r.cls}* (from ${r.chain || "?"})`).join("; ")}${list.length > 12 ? "; …" : ""}`;
}

// Which arguments are paths, per call (the rest of a call's arguments are passed through).
const FIRST = [0];
const BOTH = [0, 1];
const SECOND = [1];
const SYNC: Record<string, number[]> = {
  statSync: FIRST, lstatSync: FIRST, readdirSync: FIRST, opendirSync: FIRST, openSync: FIRST, readFileSync: FIRST, existsSync: FIRST,
  accessSync: FIRST, mkdirSync: FIRST, writeFileSync: FIRST, appendFileSync: FIRST, readlinkSync: FIRST, rmSync: FIRST, rmdirSync: FIRST,
  unlinkSync: FIRST, renameSync: BOTH, copyFileSync: BOTH, cpSync: BOTH, symlinkSync: SECOND, linkSync: BOTH, chmodSync: FIRST,
  utimesSync: FIRST, truncateSync: FIRST, mkdtempSync: FIRST, statfsSync: FIRST, createReadStream: FIRST, createWriteStream: FIRST, watch: FIRST,
};
const CALLBACK: Record<string, number[]> = {
  stat: FIRST, lstat: FIRST, readdir: FIRST, opendir: FIRST, open: FIRST, readFile: FIRST, exists: FIRST, access: FIRST, mkdir: FIRST,
  writeFile: FIRST, appendFile: FIRST, readlink: FIRST, rm: FIRST, rmdir: FIRST, unlink: FIRST, rename: BOTH, copyFile: BOTH, cp: BOTH,
  symlink: SECOND, link: BOTH, chmod: FIRST, utimes: FIRST, truncate: FIRST, mkdtemp: FIRST, statfs: FIRST,
};
const PROMISES: Record<string, number[]> = {
  stat: FIRST, lstat: FIRST, realpath: FIRST, readdir: FIRST, opendir: FIRST, open: FIRST, readFile: FIRST, access: FIRST, mkdir: FIRST,
  writeFile: FIRST, appendFile: FIRST, readlink: FIRST, rm: FIRST, rmdir: FIRST, unlink: FIRST, rename: BOTH, copyFile: BOTH, cp: BOTH,
  symlink: SECOND, link: BOTH, chmod: FIRST, utimes: FIRST, truncate: FIRST, mkdtemp: FIRST, statfs: FIRST,
};

const fs = require("node:fs") as Record<string, unknown> & { promises: Record<string, unknown> };
const fsp = require("node:fs/promises") as Record<string, unknown>;
/** The real calls, taken before anything is wrapped (every wrapper calls these, never the wrapped object). */
const originals: Record<string, unknown> = { ...fs };
const promiseOriginals: Record<string, unknown> = { ...fsp };

/** Marks a wrapper, for the canary. */
export const WRAPPED = Symbol.for("moss.test.realHomeFsGuard");

function wrapSync(name: string, fn: AnyFn, at: readonly number[]): AnyFn {
  const w = function (this: unknown, ...args: unknown[]) { check(name, args, at); return fn.apply(this, args); };
  Object.defineProperty(w, WRAPPED, { value: true });
  return w;
}
function wrapAsync(name: string, fn: AnyFn, at: readonly number[]): AnyFn {
  const w = function (this: unknown, ...args: unknown[]) {
    try { check(name, args, at); } catch (err) { return Promise.reject(err); }
    return fn.apply(this, args);
  };
  Object.defineProperty(w, WRAPPED, { value: true });
  return w;
}

let installed = false;

/** Wraps the calls (once per process) and guards `list`'s homes. */
export function installRealHomeFsGuard(list: readonly string[] = [homedir()]): void {
  guardHomes(list);
  if (installed) return;
  installed = true;
  for (const [name, at] of Object.entries(SYNC)) if (typeof originals[name] === "function") fs[name] = wrapSync(name, originals[name] as AnyFn, at);
  for (const [name, at] of Object.entries(CALLBACK)) if (typeof originals[name] === "function") fs[name] = wrapSync(name, originals[name] as AnyFn, at);
  // realpath and realpathSync carry `.native`, wrapped too.
  for (const name of ["realpathSync", "realpath"] as const) {
    const orig = originals[name] as AnyFn & { native: AnyFn };
    const w = wrapSync(name, orig, FIRST) as AnyFn & { native: AnyFn };
    w.native = wrapSync(`${name}.native`, orig.native, FIRST);
    fs[name] = w;
  }
  for (const [name, at] of Object.entries(PROMISES)) if (typeof promiseOriginals[name] === "function") fsp[name] = wrapAsync(`promises.${name}`, promiseOriginals[name] as AnyFn, at);
  if (fs.promises !== fsp) for (const name of Object.keys(PROMISES)) if (typeof promiseOriginals[name] === "function") fs.promises[name] = fsp[name];
  const fsModule = () => ({ ...fs, default: fs });
  const fspModule = () => ({ ...fsp, default: fsp });
  void mock.module("node:fs", fsModule);
  void mock.module("fs", fsModule);
  void mock.module("node:fs/promises", fspModule);
  void mock.module("fs/promises", fspModule);
  if (typeof Bun !== "undefined") {
    const b = globalThis.Bun as unknown as Record<string, AnyFn>;
    const file = b.file!.bind(Bun);
    const write = b.write!.bind(Bun);
    b.file = wrapSync("Bun.file", file, FIRST);
    b.write = wrapAsync("Bun.write", write, FIRST);
  }
}

/** Whether the ESM bindings still reach the wrappers (a later mock of `node:fs` would drop the guard). */
export function guardStillWrapped(esm: { statSync: unknown; realpathSync: unknown }): boolean {
  return !installed || ((esm.statSync as Record<symbol, unknown>)[WRAPPED] === true && (esm.realpathSync as Record<symbol, unknown>)[WRAPPED] === true);
}
