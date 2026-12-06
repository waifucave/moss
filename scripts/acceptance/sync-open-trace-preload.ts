// The acceptance run's TEST-ONLY tracer of the engine's own synchronous file calls into a live folder (what and why:
// sync-open-trace.ts). Loaded with `bun --preload` by the acceptance run alone, for the source engines of the
// `computers` unit, and only while MOSS_TEST_SYNC_OPEN_TRACE is set; a release engine is compiled from packages/core and
// never loads this file, and nothing of the product reads the variable.
//
// How it reaches every call (Bun 1.4, checked by sync-open-trace.test.ts): in Bun, replacing a function on the `node:fs`
// module object reaches `require("node:fs").x(...)` and the default import, but NOT a named or namespace import
// (`import { readFileSync } from "node:fs"`, `import * as fs from "node:fs"`): those are bound to the builtin's own
// functions, and neither `syncBuiltinESMExports()` nor a plugin's `module()`/`onResolve` can replace a builtin. So:
//   1. the functions are replaced on the module object (CommonJS callers, the default import, `realpathSync.native`);
//   2. a runtime plugin's `onLoad` points every TypeScript module's `node:fs` import at `sync-open-trace-fs.ts`, which
//      exports the replaced functions under the same names (the engine, and the agent runtime, which Bun loads from its
//      `src/*.ts` through the package's `bun` condition);
//   3. Bun's own entry points that can open a path are replaced on their objects: `process.chdir`, `Bun.Glob#scanSync`,
//      the `cwd` of `Bun.spawn`/`Bun.spawnSync`.
// Not reached: an ES module in plain `.js`/`.mjs` that names a `node:fs` import (a third-party package's; the agent SDK
// is one: Bun loads it from its `dist/index.js`), the asynchronous `node:fs` calls and `node:fs/promises` (Bun runs those
// off the main thread), a module load.
import fs from "node:fs";
import { plugin } from "bun";
import { isMainThread } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { isAbsolute, resolve } from "node:path";
import { formatLine, liveKind, TRACE_ENV, TRACE_SLOW_ENV, type TraceKind, type TraceLine } from "./sync-open-trace";

/** The `node:fs` functions replaced, with which arguments are paths and when the call walks below its path. The shim
 *  (sync-open-trace-fs.ts) exports each of these names. */
type Rec = (args: unknown[]) => boolean;
const opt = (i: number, key: string): Rec => (a) => typeof a[i] === "object" && a[i] !== null && (a[i] as Record<string, unknown>)[key] === true;
export const TRACED_FS: readonly { name: string; paths: readonly number[]; recursive?: Rec }[] = [
  { name: "openSync", paths: [0] },
  { name: "readFileSync", paths: [0] },
  { name: "writeFileSync", paths: [0] },
  { name: "appendFileSync", paths: [0] },
  { name: "readdirSync", paths: [0], recursive: opt(1, "recursive") },
  { name: "opendirSync", paths: [0], recursive: opt(1, "recursive") },
  { name: "realpathSync", paths: [0] },
  { name: "statSync", paths: [0] },
  { name: "lstatSync", paths: [0] },
  { name: "statfsSync", paths: [0] },
  { name: "existsSync", paths: [0] },
  { name: "accessSync", paths: [0] },
  { name: "readlinkSync", paths: [0] },
  { name: "rmSync", paths: [0], recursive: opt(1, "recursive") },
  { name: "unlinkSync", paths: [0] },
  { name: "rmdirSync", paths: [0], recursive: opt(1, "recursive") },
  { name: "mkdirSync", paths: [0] },
  { name: "mkdtempSync", paths: [0] },
  { name: "renameSync", paths: [0, 1] },
  { name: "copyFileSync", paths: [0, 1] },
  { name: "cpSync", paths: [0, 1], recursive: () => true },
  { name: "linkSync", paths: [0, 1] },
  { name: "symlinkSync", paths: [1] },
  { name: "chmodSync", paths: [0] },
  { name: "lchmodSync", paths: [0] },
  { name: "chownSync", paths: [0] },
  { name: "lchownSync", paths: [0] },
  { name: "utimesSync", paths: [0] },
  { name: "lutimesSync", paths: [0] },
  { name: "truncateSync", paths: [0] },
  { name: "watch", paths: [0], recursive: opt(1, "recursive") },
  { name: "watchFile", paths: [0] },
  { name: "createReadStream", paths: [0] },
  { name: "createWriteStream", paths: [0] },
];

const SHIM = resolve(import.meta.dir, "sync-open-trace-fs.ts");
const OWN = new Set([SHIM, resolve(import.meta.dir, "sync-open-trace.ts"), resolve(import.meta.dir, "sync-open-trace-preload.ts")]);

// Kept before anything is replaced: the tracer's own writes and reads are never traced.
const writeSync = fs.writeSync;
const readFileSync = fs.readFileSync;
const realpathNative = fs.realpathSync.native;

function asPath(v: unknown): string | undefined {
  if (typeof v === "string") return v;
  if (v instanceof URL) { try { return v.protocol === "file:" ? fileURLToPath(v) : undefined; } catch { return undefined; } }
  if (v instanceof Uint8Array) { try { return Buffer.from(v).toString("utf8"); } catch { return undefined; } }
  return undefined;
}

function stackHere(): string {
  const was = Error.stackTraceLimit;
  Error.stackTraceLimit = 50;
  const s = new Error().stack ?? "";
  Error.stackTraceLimit = was;
  return s.split("\n").slice(1).map((f) => f.trim()).filter((f) => f !== "").join(" | ");
}

let calls = 0;
let modules = 0;
let busy = false;

function say(l: TraceLine): void {
  try { writeSync(2, formatLine({ ...l, pid: process.pid })); } catch { /* the log is gone: nothing to say it to */ }
}

/** Installs the tracer (once). `names`: the live folders' computer names, folded as `liveKind` compares them. */
export function install(env: NodeJS.ProcessEnv = process.env): void {
  if ((globalThis as Record<string, unknown>).__mossSyncOpenTrace === true) return;
  (globalThis as Record<string, unknown>).__mossSyncOpenTrace = true;
  const fold = process.platform !== "linux";
  const names = (env[TRACE_ENV] ?? "").split(",").map((n) => n.trim()).filter((n) => n !== "").map((n) => (fold ? n.toLowerCase() : n));
  const homes: string[] = [];
  if (env.MOSS_HOME) {
    homes.push(resolve(env.MOSS_HOME));
    try { homes.push(realpathNative(env.MOSS_HOME)); } catch { /* not made yet: its spelling as given */ }
  }
  const slowMs = Number(env[TRACE_SLOW_ENV] ?? "500");
  const slowAt = Number.isFinite(slowMs) && slowMs >= 0 ? slowMs : 500;
  const thread: "main" | "worker" = isMainThread ? "main" : "worker";

  const wrap = (obj: Record<string, unknown>, key: string, label: string, pathsOf: (a: unknown[]) => unknown[], recursive?: Rec): ((...a: unknown[]) => unknown) | undefined => {
    const orig = obj[key];
    if (typeof orig !== "function") return undefined;
    const traced = function (this: unknown, ...args: unknown[]): unknown {
      if (busy) return (orig as (...a: unknown[]) => unknown).apply(this, args);
      calls++;
      let first: string | undefined;
      busy = true;
      try {
        const rec = recursive?.(args) === true;
        for (const raw of pathsOf(args)) {
          const p = asPath(raw);
          if (p === undefined || p === "") continue;
          first ??= p;
          const abs = isAbsolute(p) ? p : resolve(process.cwd(), p);
          const kind: TraceKind | undefined = liveKind(abs, { names, homes, recursive: rec, fold });
          if (kind !== undefined) say({ ev: "enter", fn: label, path: abs, kind, thread, stack: stackHere() });
        }
      } catch { /* never in the way of the call */ } finally { busy = false; }
      const t0 = performance.now();
      try {
        return (orig as (...a: unknown[]) => unknown).apply(this, args);
      } finally {
        const ms = performance.now() - t0;
        if (ms >= slowAt && ms > 0 && !busy) say({ ev: "slow", fn: label, path: first ?? "", ms: Math.round(ms), thread, stack: stackHere() });
      }
    };
    for (const k of Object.keys(orig)) (traced as unknown as Record<string, unknown>)[k] = (orig as unknown as Record<string, unknown>)[k];
    try { Object.defineProperty(traced, "name", { value: (orig as { name: string }).name }); } catch { /* a name only */ }
    try { obj[key] = traced; } catch { return undefined; }
    return obj[key] === traced ? traced : undefined;
  };

  // 1. node:fs, on the module object.
  const fsObj = fs as unknown as Record<string, unknown>;
  const origRealpath = fs.realpathSync;
  for (const t of TRACED_FS) wrap(fsObj, t.name, t.name, (a) => t.paths.map((i) => a[i]), t.recursive);
  // realpathSync.native: a property of the function, so one replacement reaches every caller (the original's too).
  const native = wrap({ native: realpathNative } as Record<string, unknown>, "native", "realpathSync.native", (a) => [a[0]]);
  if (native !== undefined) {
    (fs.realpathSync as unknown as Record<string, unknown>).native = native;
    try { (origRealpath as unknown as Record<string, unknown>).native = native; } catch { /* the wrapper's is enough */ }
  }

  // 3. Bun's own: process.chdir, Glob#scanSync (a walk from its cwd), and spawn's cwd.
  wrap(process as unknown as Record<string, unknown>, "chdir", "process.chdir", (a) => [a[0]]);
  const glob = (Bun as unknown as { Glob?: { prototype: Record<string, unknown> } }).Glob?.prototype;
  if (glob !== undefined) {
    wrap(glob, "scanSync", "Glob#scanSync", (a) => [typeof a[0] === "string" ? a[0] : (a[0] as { cwd?: unknown } | undefined)?.cwd ?? process.cwd()], () => true);
  }
  const spawnCwd = (a: unknown[]): unknown[] => [((Array.isArray(a[0]) ? a[1] : a[0]) as { cwd?: unknown } | undefined)?.cwd];
  wrap(Bun as unknown as Record<string, unknown>, "spawnSync", "Bun.spawnSync", spawnCwd);
  wrap(Bun as unknown as Record<string, unknown>, "spawn", "Bun.spawn", spawnCwd);

  // 2. Every TypeScript module's node:fs import pointed at the shim (named and namespace imports are bound at link time).
  plugin({
    name: "moss-sync-open-trace",
    setup(build) {
      build.onLoad({ filter: /\.(ts|tsx|mts)$/ }, (args) => {
        const path = args.path;
        const text = readFileSync(path, "utf8") as string;
        const loader = path.endsWith(".tsx") ? "tsx" : "ts";
        if (OWN.has(path) || path.endsWith(".d.ts")) return { contents: text, loader };
        const out = text.replace(/(\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)(["'])(?:node:)?fs\2/g, (_m, lead: string, q: string) => `${lead}${q}${SHIM}${q}`);
        if (out !== text) modules++;
        return { contents: out, loader };
      });
    },
  });

  say({ ev: "on", thread });
  let last = -1;
  const count = () => { if (calls !== last) { last = calls; say({ ev: "count", thread, calls, modules }); } };
  const timer = setInterval(count, 5_000);
  (timer as { unref?: () => void }).unref?.();
  process.on("exit", count);
}

if (process.env[TRACE_ENV] !== undefined && process.env[TRACE_ENV] !== "") install();
