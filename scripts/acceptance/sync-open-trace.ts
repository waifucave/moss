// THE ENGINE'S OWN FILE CALLS INTO A LIVE FOLDER, traced (a TEST-ONLY switch of the acceptance run's `computers` unit).
// A live folder (`<MOSS home>/scratch/<bot>/home/<Computer>`, or `scratch/_/<id>/home/<Computer>`) is another computer's
// folder mounted on this one. A synchronous file call of the engine's own that opens a path there waits in the kernel for
// the mount's answer, and while it waits the engine's main thread answers nothing (CI: `session.history` and
// `computer.setLevel` unanswered for 45 s, the main thread sampled in `openat`). Which call it is can't be read from a
// sample (the JavaScript frames are unnamed), so the run's source engines are started with the preload
// `sync-open-trace-preload.ts`, which writes one line to the engine's log BEFORE any such call (the caller is named even
// when the call never returns) and one after any traced call that took long.
//
// Only the acceptance run turns it on: it starts its source engines with `bun --preload` and MOSS_TEST_SYNC_OPEN_TRACE.
// Nothing here is part of an engine a person runs: the release build is compiled from packages/core and never loads
// scripts/acceptance, and the product itself reads no such variable.
//
// This file is the pure half (the path judgement, the line format, the reading of the logs); no side effects.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";

/** The switch: the other computers' names, comma separated, whose `home/<name>` folders are live folders ("*": any name). */
export const TRACE_ENV = "MOSS_TEST_SYNC_OPEN_TRACE";
/** A traced call slower than this (ms) is said after it returns (default 500; the unit test sets 0). */
export const TRACE_SLOW_ENV = "MOSS_TEST_SYNC_OPEN_SLOW_MS";
/** Every line the tracer writes starts with this. */
export const TRACE_PREFIX = "[sync-open-trace] ";
/** The preload the run hands `bun --preload`. */
export const TRACE_PRELOAD = join(import.meta.dir, "sync-open-trace-preload.ts");

/** The judged row (the `computers` unit, a Mac). */
export const ENGINE_NO_LIVE_OPEN_STEP = "live folders: the engine itself never opens a path inside a live folder (its own synchronous file calls, traced over the whole unit: none into home/<Computer> or under it)";

/** The args before the script for a source engine started with `env`: the preload when the switch is in it. */
export function traceArgs(env: Record<string, string | undefined>): string[] {
  const v = env[TRACE_ENV];
  return v === undefined || v === "" ? [] : ["--preload", TRACE_PRELOAD];
}

/** Where a path lies against the live folders, by its text alone (never by looking at the disk):
 *  - "inside": under `home/<name>`;
 *  - "point": the live folder `home/<name>` itself;
 *  - "above": (a recursive call only) a folder whose walk reaches a live folder: the MOSS home's `scratch/` or a folder
 *    above it, a bot's scratch folder or its `home/`.
 *  `names` folded to lower case ("*" for any); `homes`: the MOSS home's spellings (for "above"). */
export type TraceKind = "inside" | "point" | "above";

const SCRATCH_HOME = /\/scratch\/(?:_\/)?[^/]+\/home\/([^/]+)(\/.*)?$/;

export function liveKind(path: string, o: { names: readonly string[]; homes: readonly string[]; recursive?: boolean; cwd?: string; fold?: boolean }): TraceKind | undefined {
  let p = resolve(o.cwd ?? "/", path);
  if (sep === "\\") p = p.replace(/\\/g, "/");
  const fold = o.fold ?? process.platform !== "linux";
  const k = fold ? p.toLowerCase() : p;
  const m = SCRATCH_HOME.exec(k);
  if (m !== null) {
    const any = o.names.includes("*");
    if (any || o.names.includes(m[1]!)) return m[2] === undefined || m[2] === "/" ? "point" : "inside";
  }
  if (o.recursive !== true) return undefined;
  for (const h of o.homes) {
    const scratch = (fold ? h.toLowerCase() : h).replace(/\/+$/, "") + "/scratch";
    // At or above `scratch/`: its walk reaches every bot's home/.
    if (scratch === k || scratch.startsWith(k.endsWith("/") ? k : `${k}/`)) return "above";
    if (k.startsWith(`${scratch}/`)) {
      const rest = k.slice(scratch.length + 1).split("/").filter((x) => x !== "");
      // `<bot>`, `<bot>/home`, `_`, `_/<id>`, `_/<id>/home`.
      if (rest[0] === "_" ? rest.length <= 3 && (rest.length < 3 || rest[2] === "home") : rest.length <= 2 && (rest.length < 2 || rest[1] === "home")) return "above";
    }
  }
  return undefined;
}

/** One line of the tracer. */
export interface TraceLine {
  ev: "on" | "enter" | "slow" | "count";
  fn?: string;
  path?: string;
  kind?: TraceKind;
  ms?: number;
  thread?: "main" | "worker";
  stack?: string;
  pid?: number;
  /** "count": wrapped calls seen, and modules whose `node:fs` import was pointed at the traced one. */
  calls?: number;
  modules?: number;
}

export function formatLine(l: TraceLine): string {
  return `${TRACE_PREFIX}${JSON.stringify(l)}\n`;
}

export function parseLines(text: string): TraceLine[] {
  const out: TraceLine[] = [];
  for (const raw of text.split("\n")) {
    const at = raw.indexOf(TRACE_PREFIX);
    if (at < 0) continue;
    try { out.push(JSON.parse(raw.slice(at + TRACE_PREFIX.length)) as TraceLine); } catch { /* a line cut by the engine's end */ }
  }
  return out;
}

/** Every trace line in the `.log` files of `dir` (each engine's log), with the file each came from. */
export function readTrace(dir: string): { file: string; line: TraceLine }[] {
  let names: string[];
  try { names = readdirSync(dir).filter((n) => n.endsWith(".log")).sort(); } catch { return []; }
  const out: { file: string; line: TraceLine }[] = [];
  for (const n of names) {
    let text = "";
    try { text = readFileSync(join(dir, n), "utf8"); } catch { continue; }
    if (!text.includes(TRACE_PREFIX)) continue;
    for (const line of parseLines(text)) out.push({ file: n, line });
  }
  return out;
}

/** The trace's verdict: the engines that had it on (the last count of each), and each distinct caller into a live folder
 *  (by stack) with how often and in which logs. Only the main thread's calls are judged (a Worker's wait stops no answer). */
export interface TraceVerdict {
  engines: { file: string; pid?: number; thread?: string; calls: number; modules: number }[];
  into: { fn: string; kind: TraceKind; path: string; stack: string; count: number; files: string[] }[];
  worker: { fn: string; kind: TraceKind; path: string; stack: string; count: number; files: string[] }[];
  slow: { fn: string; path: string; ms: number; stack: string; count: number; files: string[]; thread: string }[];
}

export function judge(lines: readonly { file: string; line: TraceLine }[]): TraceVerdict {
  const engines = new Map<string, TraceVerdict["engines"][number]>();
  const into = new Map<string, TraceVerdict["into"][number]>();
  const worker = new Map<string, TraceVerdict["worker"][number]>();
  const slow = new Map<string, TraceVerdict["slow"][number]>();
  for (const { file, line: l } of lines) {
    const key = `${file}\0${l.pid ?? 0}\0${l.thread ?? "main"}`;
    if (l.ev === "on" && !engines.has(key)) engines.set(key, { file, pid: l.pid, thread: l.thread ?? "main", calls: 0, modules: 0 });
    if (l.ev === "count") engines.set(key, { file, pid: l.pid, thread: l.thread ?? "main", calls: l.calls ?? 0, modules: l.modules ?? 0 });
    if (l.ev === "enter" && l.kind !== undefined) {
      const m = l.thread === "worker" ? worker : into;
      const k = `${l.fn}\0${l.stack ?? ""}`;
      const e = m.get(k) ?? { fn: l.fn ?? "?", kind: l.kind, path: l.path ?? "", stack: l.stack ?? "", count: 0, files: [] };
      e.count++;
      if (!e.files.includes(file)) e.files.push(file);
      m.set(k, e);
    }
    if (l.ev === "slow") {
      const k = `${l.fn}\0${l.stack ?? ""}`;
      const e = slow.get(k) ?? { fn: l.fn ?? "?", path: l.path ?? "", ms: 0, stack: l.stack ?? "", count: 0, files: [], thread: l.thread ?? "main" };
      e.count++;
      e.ms = Math.max(e.ms, l.ms ?? 0);
      if (!e.files.includes(file)) e.files.push(file);
      slow.set(k, e);
    }
  }
  return { engines: [...engines.values()], into: [...into.values()], worker: [...worker.values()], slow: [...slow.values()] };
}

/** The stack as printed: the tracer's own frames dropped, one frame per line, indented. */
function shownStack(stack: string): string {
  return stack.split(" | ").filter((f) => !f.includes("sync-open-trace")).map((f) => `      ${f.trim()}`).join("\n");
}

/** The report the run prints (each distinct caller once, with its stack). */
export function report(v: TraceVerdict, title: string): string {
  const out = [`acceptance: ${title}: the engines' own file calls into a live folder (${v.engines.length} engine log(s) traced: ${v.engines.map((e) => `${e.file} pid ${e.pid ?? "?"} (${e.thread ?? "main"}) ${e.calls} call(s), ${e.modules} module(s)`).join("; ") || "none"})`];
  if (v.into.length === 0) out.push("  main thread: none");
  for (const e of v.into) out.push(`  main thread: ${e.fn} (${e.kind}) x${e.count} in ${e.files.join(", ")}, e.g. ${e.path}\n${shownStack(e.stack)}`);
  for (const e of v.worker) out.push(`  a Worker (not judged): ${e.fn} (${e.kind}) x${e.count} in ${e.files.join(", ")}, e.g. ${e.path}\n${shownStack(e.stack)}`);
  for (const e of v.slow) out.push(`  slow (${e.thread}): ${e.fn} up to ${e.ms} ms x${e.count} in ${e.files.join(", ")}, e.g. ${e.path}\n${shownStack(e.stack)}`);
  return out.join("\n");
}
