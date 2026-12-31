// Says when this engine's event loop was held up for more than a second, and which named synchronous step ran in that time.
//
// A timer that fires late only says the loop was blocked; it fires after the blocking code has returned, so a "current step"
// marker would already be cleared. So each named step (`blocking`, around code with no `await` inside) records itself when
// it took 200 ms or more, and the late tick lists the steps that overlap the gap, with the process's CPU time in it (a gap
// with little CPU waited on a child process or on the machine; one with a lot was work in this process).
// A step with an `await` in it is a `during` span: other work ran in its awaits, so a gap lists it apart ("under way in
// it"), with the wall time and the CPU it used. One that goes on is said while it does (`STILL_AFTER_MS`). Every start also prints one summary line of the start's named steps.
// Every step also adds to a tally by name, whatever its length (how many times, the wall time, the CPU, the longest), and `count`
// adds plain events; one line of the totals is said when the engine's watch stops, and again every 30 s from the watch's own
// 250 ms tick while something was tallied (a Windows engine is ended without its stop running, so its log had no totals line).
// One line per gap, in the engine's log: "[loop] the event loop was blocked 6.3 s ...". A step of one second or more also
// says so itself when it ends, so a named step shows even where no timer runs (a worker).
// A `point` is a fixed name passed on the way (a phase of a command, a stage of a tool call), kept with its time in a small
// ring. A gap whose named steps don't account for it gets one more line: the points passed in it, in order, and the longest
// stretch between two of them (or between the tick before and the first, or the last and the late tick), so the part of
// the code the loop was held in is bracketed even where no step there is named. Print only: nothing waits on it.
// The run's records, in one line ("[loop] the longest block so far: …"): the longest block and what was in it, the most time
// one block had that no named step accounts for, and the longest named step. Said from the tick when a record of a second or
// more grows, with an interval totals line when one changed since it was said, and at the watch's stop ("in this run"), so an
// engine ended hard still leaves its last records; the acceptance verdict reads the last one (scripts/ci/acceptance-unit.ts).
// The sync-call clock (sync-clock.ts) hands this engine's watch each timed call; a block line names the sync call under way in
// it, and the watch says at its start and stop whether the clock was installed before the program ("(complete)") or late.
// The clock also hands it each import a module resolved, by package: a block with modules loading in it names their packages.
// The process's CPU counts its worker threads too, so it doesn't say what the main thread did. The engine's own watch also reads the main
// thread's CPU: a block's own line says how long the main thread worked in it and how long it waited, with the pages the process read from
// the disk and the times the system took a processor away from it, so work is told from a wait for the disk or for a full machine.
// The records line says the longest block's CPU too, so a block that was work in this process is told from one that waited.
import { FRAMES_SAMPLED, MODULE_SINK, NOTE_SINK, SYNC_SINK, clearFrameSamples, syncClockLine, syncClockState, type ModuleSink, type NoteSink, type SyncSink } from "./sync-clock";
import { startLoopWitness, type LoopWitness, type Seen } from "./loop-witness";

const TICK_MS = 250;
const SAY_MS = 1_000;
const NOTE_MS = 200;
/** A `during` step still under way is said after these times, and not again: its own line comes only when it ends, so one that waits on a
 *  slow disk (or never ends) would leave nothing in the log. */
const STILL_AFTER_MS = [10_000, 60_000, 600_000];
const KEEP = 64;
const SUMMARY_AFTER_MS = 60_000;
/** The names the tallies keep and the entries the totals line says: the names are fixed strings, never paths. */
const TALLY_NAMES_MAX = 400;
const TOTALS_SAID = 40;
/** The callers the callers line names for each sync call's name (the most time first), and the most it keeps per name. */
const CALLERS_SAID = 3;
const CALLERS_KEPT = 64;
/** The totals line is also said from the tick this often, when a step or a count was tallied since the last one: an engine
 *  that is ended hard (Windows has no signal to run its stop on) still leaves its tallies in its log, at most this late. */
const TOTALS_EVERY_MS = 30_000;
/** The first interval lines come every `TOTALS_EVERY_MS`; after this many the interval widens to `TOTALS_LATE_EVERY_MS`, so a
 *  long-lived engine's log stays bounded (about 6 lines an hour) and no tally is dropped: it keeps adding up until the next line. */
const TOTALS_EARLY_LINES = 20;
const TOTALS_LATE_EVERY_MS = 600_000;
/** The names the line always carries whatever their rank (the bot sandbox's draw, a turn or a Windows command started): fixed strings, bounded. */
const ALWAYS_SAID = /^bot (sandbox|turn started|command started)/;
const ALWAYS_SAID_MAX = 60;
/** The points kept (the newest), and the most one gap's line lists (the last ones in it). */
const POINTS_KEPT = 64;
const POINTS_SAID = 16;
/** The module resolutions kept (the newest), and the packages a block line names (the most of them first). */
const MODULES_KEPT = 512;
const MODULE_PACKAGES_SAID = 3;

interface Point { name: string; at: number }
interface Span { name: string; from: number; to: number; cpu: number; async: boolean; /** The main thread's own CPU in a step with no await. */ main?: number }
/** What the system says of this process since it started: the pages it had to read from the disk, and the times it was taken off a
 *  processor while it still had work. Windows counts neither: with `memory` (what the process holds, in bytes), `diskPages` is every page
 *  fault, those met from memory too. */
export interface Waits { diskPages: number; takenOff: number; memory?: number }
interface Tally { n: number; wall: number; cpu: number; max: number }
interface OpenSpan { name: string; from: number; cpu0: number; /** How many of `STILL_AFTER_MS` were said. */ said: number }

/** The process CPU a step used, as the line shows it. */
const used = (ms: number): string => `${seconds(Math.max(0, ms))} CPU`;

export interface LoopWatchOptions {
  /** Wall-clock milliseconds; a test's own. */
  now?(): number;
  /** This process's CPU time (user + system) in milliseconds; a test's own. */
  cpu?(): number;
  /** The main thread's own CPU time in milliseconds; without it the lines say the process's alone. */
  main?(): number;
  /** Read at a tick only; without it a block's line says nothing of the disk and the processor. */
  waits?(): Waits;
  /** What the witness thread saw of a stretch (loop-witness.ts); undefined where none runs. */
  witness?(from: number, to: number): Seen | undefined;
  say?(line: string): void;
  /** Called with the name of each step as it starts; a test's recorder. */
  started?(name: string): void;
  /** Called with the name of each plain count as it is added; a test's recorder. */
  counted?(name: string): void;
}

export interface LoopWatch {
  /** Runs `fn`, which must not await, and notes it when it took 200 ms or more. */
  blocking<T>(name: string, fn: () => T): T;
  /** Runs `fn`, which awaits, and notes it (wall time and CPU) when it took 200 ms or more; a gap it overlaps lists it as under way. */
  during<T>(name: string, fn: () => Promise<T>): Promise<T>;
  /** Adds `n` to the tally of a plain event (a folder read, a turn started), by a fixed name. */
  count(name: string, n?: number): void;
  /** Notes that the code passed the place `name` (a fixed string, never a path) now: said only in a gap's points line. */
  point(name: string): void;
  /** Says the totals of every named step and count since the last time, in one line, and starts the tallies again (the engine's watch at its stop; the tick says it too every 30 s while something was tallied). */
  stopSummary(): void;
  /** Says the start's named steps of 200 ms or more, once (the first call; later calls and the 60 s tick say nothing more). */
  startSummary(): void;
  /** Says the run's records in one line: the longest block, the most a block had with no named step, the longest named step (the watch's stop). */
  sayRecords(): void;
  /** One synchronous call the sync-call clock timed (sync-clock.ts), just returned after `ms`: tallied as `tallyName`, and
   *  kept for the block line when it took 200 ms or more (stamped on this watch's own clock, ending now). */
  syncCall(tallyName: string, name: string, arg: unknown, ms: number, where?: string): void;
  /** The sync-call clock is installed: a block line names the sync call under way in it. `complete` when it was installed
   *  before the program's modules loaded (every call is timed), so a block with none in it says "no sync call"; a clock
   *  installed later misses calls of functions imported by name, and says nothing when it saw none. */
  syncClockOn(complete: boolean): void;
  /** A module of package `pkg` resolved an import now (the sync-call clock's module watch): a block names the packages. */
  moduleResolved(pkg: string, coreFile?: string): void;
  /** One tick: says a line when this call came more than a second after it was due. */
  tick(): void;
  /** Starts the clock again from now (the first tick of a timer started late); a new start's summary is armed again. */
  reset(): void;
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
/** A time on the watch's clock (wall milliseconds) as the block line says it, so a harness can set it beside its own. */
const wall = (ms: number): string => { try { return new Date(ms).toISOString(); } catch { return "an unknown time"; } };

/** The places a sync call's path is named by on a block line: never the path itself, only its kind. */
export interface SyncPathKinds { mossHome?: string; home?: string; temp?: string; program?: string; os?: NodeJS.Platform }
let pathKinds: SyncPathKinds = {};
const foldPath = (p: string, os: NodeJS.Platform | undefined): string => {
  const slashed = p.replace(/\\/g, "/").replace(/\/+$/, "");
  return os === "linux" ? slashed : slashed.toLowerCase();
};
/** Tells the block line where MOSS's home, the person's home, the temp folder and the program are (the engine at its start). */
export function setSyncPathKinds(k: SyncPathKinds): void {
  const os = k.os ?? process.platform;
  const f = (p: string | undefined) => (p === undefined || p === "" ? undefined : foldPath(p, os));
  pathKinds = { os, ...(f(k.mossHome) ? { mossHome: f(k.mossHome) } : {}), ...(f(k.home) ? { home: f(k.home) } : {}), ...(f(k.temp) ? { temp: f(k.temp) } : {}), ...(f(k.program) ? { program: f(k.program) } : {}) };
}
/** The kind of the path a sync call was given: live folder, home, MOSS home, temp, program or other (a handle, a buffer of
 *  bytes, a place none of these). A command's program (spawnSync's first argument, or its argv's) by its own path; a bare
 *  name is a program. */
export function pathKind(arg: unknown): "live folder" | "home" | "MOSS home" | "temp" | "program" | "other" {
  // Bun.spawnSync({ cmd: [...] }) names its program in `cmd`.
  const cmd = arg !== null && typeof arg === "object" && !Array.isArray(arg) && !(arg instanceof URL) && !(arg instanceof Uint8Array) ? (arg as { cmd?: unknown }).cmd : undefined;
  let raw: unknown = Array.isArray(arg) ? arg[0] : Array.isArray(cmd) ? cmd[0] : arg;
  if (raw instanceof URL) raw = raw.protocol === "file:" ? decodeURIComponent(raw.pathname) : undefined;
  else if (raw instanceof Uint8Array) raw = Buffer.from(raw).toString("utf8");
  if (typeof raw !== "string" || raw === "") return "other";
  if (!/[\\/]/.test(raw)) return "program";
  const p = foldPath(raw, pathKinds.os);
  const under = (root: string | undefined): boolean => root !== undefined && (p === root || p.startsWith(`${root}/`));
  const m = pathKinds.mossHome;
  if (m !== undefined && p.startsWith(`${m}/scratch/`)) {
    // <MOSS home>/scratch/<bot>/home/<Computer>/… (or scratch/_/<id>/home/…): another computer's live folder, not the bot's memory.
    const rest = p.slice(m.length + "/scratch/".length).split("/");
    const at = rest[0] === "_" ? 2 : 1;
    if (rest[at] === "home" && rest.length > at + 1 && rest[at + 1] !== "memory") return "live folder";
  }
  if (under(m)) return "MOSS home";
  if (under(pathKinds.temp)) return "temp";
  if (under(pathKinds.program)) return "program";
  if (under(pathKinds.home)) return "home";
  return "other";
}

/** The names MOSS itself gives folders and files in its home. */
const OWN_NAMES: ReadonlySet<string> = new Set(`agents app-icons.json approved audit.jsonl background backups bin bots browser builtin-skills.json bundled-plugins cache catalog.json
  children cleaner.jsonl cloud.json computer-use computer-use.sock computer.json computers connector-icons connector-tasks.json core.lock core.sock cowork daemon deleted.json desk-notices.json
  devices diffs downloads earlier embedded-process-groups.json engine.json engine-records exclusions.json far-commands.json files grants.json history.jsonl home home.marker host host.json index.db
  install.json instructions.md keys keys-left.json last-opened.json lease leases levels library link-port local-model login logs made-in-home.jsonl main.json mcp-servers.json
  memory memory-keys.json memory-peers.json meta.json migration models moss-core moss.db moss.json moss.md notices.json notifications.json official-agent-spool opened-last.json
  outbox outputs package.json panels peer-files peer-roots.json permissions plugin-builds plugin-data plugin-downloads plugin-host plugin-install plugin-secrets
  plugin-settings-pending.json plugin-stores plugin-tmp plugins plugins-state points projects projects.json quarantine quirks registry.json addresses.json program-keys.json
  role-health.json routines routines-audit.jsonl routines-there.json routines.db rules run runs runtime-state.db runtimes sandbox sandbox-grants.json sandbox-setup.log
  saved-rules.json scratch screen sdk seen-changes.json session-models.json sessions sessions-runtime settings settings-lists.json settings.json shims skills socket-disks sockets
  state.json stdio-mcp stores sync terminal-changes.json transcripts trust trust.json agent-oks.json ui.json update uploads usage usage.db used-answers.json used-cards.json
  user-layers wakes.json recent-apps.json win-roots.json work workflows-runs worktrees worktrees-begun.json daemon.log daemon-beta.log daemon-dev.log`.split(/\s+/));
const OWN_KINDS = /\.(?:meta\.json|ndjson|jsonl|json|sqlite|db|db-wal|db-shm|log|lock|sock|tmp|md|bak|old|new|exe|dll|node|m?js|ts)$/;
/** Which of MOSS's own files a sync call was given, by its name in the home: a name MOSS gave is said, any other (a bot's, a session's, a file of the
 *  person's) is a star with its kind. Nothing for a path outside the home. */
export function mossFile(arg: unknown): string | undefined {
  const m = pathKinds.mossHome;
  if (m === undefined || pathKind(arg) !== "MOSS home") return undefined;
  const raw = arg instanceof URL ? decodeURIComponent(arg.pathname) : arg instanceof Uint8Array ? Buffer.from(arg).toString("utf8") : arg;
  if (typeof raw !== "string") return undefined;
  const parts = foldPath(raw, pathKinds.os).slice(m.length + 1).split("/").filter((x) => x !== "");
  if (parts.length === 0) return undefined;
  const named = parts.map((x) => {
    if (OWN_NAMES.has(x)) return x;
    // Written beside itself first (`main.json.<number>.tmp`, `.main.json-…`): which one it is, is known all the same.
    const of = /^\.?([a-z0-9_-]+\.(?:jsonl?|md|db|log))[.-]/.exec(x)?.[1];
    return of !== undefined && OWN_NAMES.has(of) ? `${of}.*` : `*${OWN_KINDS.exec(x)?.[0] ?? ""}`;
  });
  return named.length > 6 ? `${named.slice(0, 5).join("/")}/…/${named.at(-1)}` : named.join("/");
}

export function createLoopWatch(o: LoopWatchOptions = {}): LoopWatch {
  const now = o.now ?? (() => Date.now());
  const cpu = o.cpu ?? (() => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; });
  const { main, waits } = o;
  const say = o.say ?? ((line: string) => console.error(line));
  const spans: Span[] = [];
  const open = new Set<OpenSpan>();
  let begun: Span[] = [];
  let tallies = new Map<string, Tally>();
  let counts = new Map<string, number>();
  /** Each sync call name's callers since the last totals line (`file:line < file:line`): count and time. */
  let callers = new Map<string, Map<string, { n: number; wall: number }>>();
  const tally = (name: string, wall: number, cpuMs: number): void => {
    let t = tallies.get(name);
    if (t === undefined) {
      if (tallies.size >= TALLY_NAMES_MAX) return;
      t = { n: 0, wall: 0, cpu: 0, max: 0 };
      tallies.set(name, t);
    }
    t.n++;
    t.wall += wall;
    t.cpu += Math.max(0, cpuMs);
    if (wall > t.max) t.max = wall;
  };
  const count = (name: string, n = 1): void => {
    o.counted?.(name);
    const was = counts.get(name);
    if (was === undefined && counts.size >= TALLY_NAMES_MAX) return;
    counts.set(name, (was ?? 0) + n);
  };
  let lastTotalsAt = now();
  let totalsLines = 0;
  /** The line of the tallies since the last one, then the tallies start again. `since` words an interval line. */
  const sayTotals = (since?: string): void => {
    if (tallies.size === 0 && counts.size === 0) return;
    const fine = (ms: number): string => `${(Math.max(0, ms) / 1000).toFixed(2)} s`;
    // The biggest TOTALS_SAID of each, and the draw's own names whatever their rank (so the cut never hides them).
    const pick = <V>(all: Map<string, V>, big: (v: V) => number): [string, V][] => {
      const ranked = [...all].sort((a, b) => big(b[1]) - big(a[1]));
      const top = ranked.slice(0, TOTALS_SAID);
      const kept = new Set(top.map(([name]) => name));
      const always = ranked.filter(([name]) => ALWAYS_SAID.test(name) && !kept.has(name)).slice(0, ALWAYS_SAID_MAX);
      return [...top, ...always].sort((a, b) => big(b[1]) - big(a[1]));
    };
    const steps = pick(tallies, (t) => t.wall).map(([name, t]) => `${name} ×${t.n} (${fine(t.wall)}, max ${fine(t.max)}, ${fine(t.cpu)} CPU)`);
    const plain = pick(counts, (n) => n).map(([name, n]) => `${name} ×${n}`);
    const said = pick(tallies, (t) => t.wall).map(([name]) => name);
    tallies = new Map();
    counts = new Map();
    say(`[loop] named step totals${since === undefined ? "" : ` ${since}`}: ${steps.length === 0 ? "none" : steps.join(", ")}; counts: ${plain.length === 0 ? "none" : plain.join(", ")}`);
    // Who made the sync calls just said: the first FRAMES_SAMPLED of each name (and every slow one), by caller.
    const byCaller = said.filter((name) => callers.has(name)).map((name) => {
      const top = [...callers.get(name)!].sort((a, b) => b[1].wall - a[1].wall || b[1].n - a[1].n).slice(0, CALLERS_SAID);
      return `${name}: ${top.map(([at, c]) => `${at} ×${c.n} (${fine(c.wall)})`).join(", ")}`;
    });
    callers = new Map();
    clearFrameSamples();
    if (byCaller.length > 0) say(`[loop] sync callers (of the first ${FRAMES_SAMPLED} calls of each and every slow one): ${byCaller.join("; ")}`);
  };
  const stopSummary = (): void => {
    sayTotals();
    lastTotalsAt = now();
  };
  // The newest points, oldest first (a ring kept as a bounded array: one shift per point past the cap).
  const points: Point[] = [];
  const point = (name: string): void => {
    points.push({ name, at: now() });
    if (points.length > POINTS_KEPT) points.shift();
  };
  /** The points line of a gap from `from` (the tick before) to `to` (the late tick), or undefined when no point is kept. */
  const pointsLine = (from: number, to: number): string | undefined => {
    const inIt = points.filter((p) => p.at > from && p.at <= to);
    const before = [...points].reverse().find((p) => p.at <= from);
    if (inIt.length === 0 && before === undefined) return undefined;
    const beforeText = before === undefined ? "" : `; the last point before it: ${before.name} (${seconds(from - before.at)} before it)`;
    if (inIt.length === 0) return `[loop] no point was passed in it${beforeText}`;
    // The stretches: the tick before to the first point, point to point, the last point to the late tick.
    const ends: { name: string; at: number }[] = [{ name: "the tick before", at: from }, ...inIt, { name: "the late tick", at: to }];
    let longest = 0, widest = -1;
    for (let i = 1; i < ends.length; i++) {
      const d = ends[i]!.at - ends[i - 1]!.at;
      if (d > widest) { widest = d; longest = i - 1; }
    }
    const a = ends[longest]!, b = ends[longest + 1]!;
    const listed = inIt.slice(-POINTS_SAID).map((p) => `${p.name} +${seconds(p.at - from)}`);
    const more = inIt.length > POINTS_SAID ? `${inIt.length - POINTS_SAID} earlier, then ` : "";
    return `[loop] points passed in it: ${more}${listed.join(", ")}; the longest stretch ${seconds(b.at - a.at)}, from ${a.name} to ${b.name}${beforeText}`;
  };
  // The run's records (since the watch's start): the longest block and what was in it, the most one block had with no named
  // step, the longest named step. `recordsChanged` says one changed since the records line was last said.
  let longestBlock = { ms: 0, cpu: 0, what: "" };
  let mostUnnamed = 0;
  let longestStep = { ms: 0, name: "" };
  let recordsChanged = false;
  /** A named step of a second or more set the record since the last tick. */
  let stepGrew = false;
  /** What a block from `from` to `to` held: its longest named step, or where the code was by the points. */
  const whatWasIn = (from: number, to: number): string => {
    const sync = spans.filter((s) => !s.async && s.to > from && s.from < to).sort((a, b) => (b.to - b.from) - (a.to - a.from));
    if (sync.length > 0) return `its longest named step ${sync[0]!.name} ${seconds(sync[0]!.to - sync[0]!.from)}`;
    const call = syncIn(from, to);
    if (call !== undefined && !call.startsWith("no sync call")) return `no named step; ${call}`;
    // The modules that loaded in it come after the points (a count of imports says where, not for how long).
    const mods = modulesIn(from, to);
    const tail = `${call !== undefined && call !== "no sync call" ? `; ${call}` : ""}${mods === undefined ? "" : `; ${mods}`}`;
    const inIt = points.filter((p) => p.at > from && p.at <= to);
    const before = [...points].reverse().find((p) => p.at <= from);
    if (inIt.length > 0) return `no named step; points passed in it: ${inIt.slice(-3).map((p) => p.name).join(", ")}${tail}`;
    if (before !== undefined) return `no named step; the last point before it: ${before.name} (${seconds(from - before.at)} before it)${tail}`;
    return tail === "" ? "no named step, no point passed before it" : `no named step${tail}`;
  };
  const recordsLine = (when: string): string =>
    `[loop] the longest block ${when}: ${longestBlock.ms === 0 ? "none" : `${seconds(longestBlock.ms)} (${used(longestBlock.cpu)}), ${longestBlock.what}`}; the most a block had with no named step: ${seconds(mostUnnamed)}; the longest named step: ${longestStep.ms === 0 ? "none" : `${seconds(longestStep.ms)} (${longestStep.name})`}`;
  const sayRecords = (): void => {
    recordsChanged = false;
    say(recordsLine("in this run"));
  };
  // The sync-call clock's slow calls (200 ms or more), newest last, and whether the clock is installed.
  // Set by a test; otherwise the thread's clock state says it (sync-clock.ts).
  let syncOn: "off" | "some" | "all" = "off";
  const syncMode = (): "off" | "some" | "all" => {
    if (syncOn !== "off") return syncOn;
    const st = syncClockState();
    return !st.installed ? "off" : st.complete ? "all" : "some";
  };
  const syncCalls: { name: string; arg: unknown; from: number; to: number; where?: string }[] = [];
  /** The sync calls since the last tick that were too short to be kept one by one, by name: many of them can hold the loop as one long one does. */
  const short = new Map<string, { n: number; ms: number }>();
  const shortOnes = (): string => {
    const all = [...short].sort((a, b) => b[1].ms - a[1].ms);
    const n = all.reduce((x, [, c]) => x + c.n, 0), ms = all.reduce((x, [, c]) => x + c.ms, 0);
    return ms < NOTE_MS ? "" : ` of ${seconds(NOTE_MS)} or more; ${n} shorter ones took ${seconds(ms)}: ${all.slice(0, 3).map(([name, c]) => `${name} ×${c.n} ${seconds(c.ms)}`).join(", ")}`;
  };
  /** The longest slow sync call that overlaps `from`..`to`, as the block line says it; undefined with the clock off. */
  const syncIn = (from: number, to: number): string | undefined => {
    const mode = syncMode();
    if (mode === "off") return undefined;
    const inIt = syncCalls.filter((c) => c.to > from && c.from < to).sort((a, b) => (b.to - b.from) - (a.to - a.from));
    if (inIt.length === 0) return mode === "all" ? `no sync call${shortOnes()}` : undefined;
    const c = inIt[0]!;
    const own = mossFile(c.arg);
    return `a sync call was under way in it: ${c.name}${c.arg === undefined ? "" : ` ${pathKind(c.arg)}${own === undefined ? "" : ` (${own})`}`} ${seconds(c.to - c.from)}${c.where === undefined ? "" : ` at ${c.where}`}${inIt.length > 1 ? ` (and ${inIt.length - 1} more)` : ""}`;
  };
  // The newest module resolutions, a ring: the package and the time of each.
  const modPkg: string[] = new Array<string>(MODULES_KEPT);
  const modAt = new Float64Array(MODULES_KEPT);
  /** The core's own importing file of each (`coreFileOf`), when it is one. */
  const modFile: (string | undefined)[] = new Array<string | undefined>(MODULES_KEPT);
  let modNext = 0, modKept = 0;
  /** The packages whose modules resolved imports from `from` to `to`, as the block line says them; undefined when none. */
  const modulesIn = (from: number, to: number): string | undefined => {
    const byPkg = new Map<string, number>();
    const byFile = new Map<string, number>();
    let n = 0, oldestIn = false;
    for (let i = 0; i < modKept; i++) {
      const at = modAt[(modNext - 1 - i + MODULES_KEPT) % MODULES_KEPT]!;
      if (at <= from) break;
      if (at > to) continue;
      const pkg = modPkg[(modNext - 1 - i + MODULES_KEPT) % MODULES_KEPT]!;
      byPkg.set(pkg, (byPkg.get(pkg) ?? 0) + 1);
      const file = modFile[(modNext - 1 - i + MODULES_KEPT) % MODULES_KEPT];
      if (file !== undefined) byFile.set(file, (byFile.get(file) ?? 0) + 1);
      n++;
      oldestIn = i === modKept - 1;
    }
    if (n === 0) return undefined;
    // A full ring whose oldest entry is in the block: there were more than it kept.
    const atLeast = oldestIn && modKept === MODULES_KEPT ? "at least " : "";
    const top = [...byPkg].sort((a, b) => b[1] - a[1]).slice(0, MODULE_PACKAGES_SAID).map(([p, k]) => `${p} ×${k}`);
    const more = byPkg.size > MODULE_PACKAGES_SAID ? ` and ${byPkg.size - MODULE_PACKAGES_SAID} more` : "";
    // Which of the core's own files imported (a lazy import's module runs its top level in the block).
    const files = [...byFile].sort((a, b) => b[1] - a[1]).slice(0, MODULE_PACKAGES_SAID).map(([f, k]) => `${f} ×${k}`);
    const importers = files.length === 0 ? "" : `; the core's importing files: ${files.join(", ")}${byFile.size > MODULE_PACKAGES_SAID ? ` and ${byFile.size - MODULE_PACKAGES_SAID} more` : ""}`;
    return `modules loaded in it: ${atLeast}${n} imports resolved (${top.join(", ")}${more})${importers}`;
  };
  let summarised = false;
  let lastAt = now();
  let lastCpu = cpu();
  let lastMain = main?.();
  let lastWaits = waits?.();
  let startedAt = lastAt;
  const note = (name: string, from: number, to: number, cpu0: number, cpu1: number, async: boolean, mainCpu?: number): void => {
    if (to - from >= NOTE_MS) {
      const span = { name, from, to, cpu: Math.max(0, cpu1 - cpu0), async, ...(mainCpu === undefined ? {} : { main: Math.max(0, mainCpu) }) };
      spans.push(span);
      if (spans.length > KEEP) spans.shift();
      if (!summarised && begun.length < KEEP) begun.push(span);
    }
  };
  const startSummary = (): void => {
    if (summarised) return;
    summarised = true;
    const list = begun.map((s) => `${s.name} ${seconds(s.to - s.from)} (${used(s.cpu)})`);
    begun = [];
    say(`[loop] the start's named steps of 200 ms or more: ${list.length === 0 ? "none" : list.join(", ")}`);
  };
  return {
    blocking<T>(name: string, fn: () => T): T {
      o.started?.(name);
      const from = now();
      const cpu0 = cpu();
      const main0 = main?.();
      try {
        return fn();
      } finally {
        const to = now();
        const cpu1 = cpu();
        tally(name, to - from, cpu1 - cpu0);
        note(name, from, to, cpu0, cpu1, false, main0 === undefined || to - from < NOTE_MS ? undefined : main!() - main0);
        if (to - from > longestStep.ms) { longestStep = { ms: to - from, name }; recordsChanged = true; stepGrew ||= to - from >= SAY_MS; }
        if (to - from >= SAY_MS) say(`[loop] ${name} held this engine's event loop for ${seconds(to - from)}`);
      }
    },
    async during<T>(name: string, fn: () => Promise<T>): Promise<T> {
      o.started?.(name);
      const from = now();
      const cpu0 = cpu();
      const mine: OpenSpan = { name, from, cpu0, said: 0 };
      open.add(mine);
      try {
        return await fn();
      } finally {
        open.delete(mine);
        const to = now();
        const cpu1 = cpu();
        tally(name, to - from, cpu1 - cpu0);
        note(name, from, to, cpu0, cpu1, true);
        if (to - from >= SAY_MS) say(`[loop] ${name} was under way ${seconds(to - from)} (${seconds(Math.max(0, cpu1 - cpu0))} of CPU)`);
      }
    },
    count,
    point,
    stopSummary,
    startSummary,
    sayRecords,
    syncCall(tallyName: string, name: string, arg: unknown, ms: number, where?: string): void {
      tally(tallyName, ms, 0);
      if (where !== undefined && tallies.has(tallyName)) {
        let of = callers.get(tallyName);
        if (of === undefined) callers.set(tallyName, (of = new Map()));
        const c = of.get(where) ?? (of.size < CALLERS_KEPT ? { n: 0, wall: 0 } : undefined);
        if (c !== undefined) { c.n++; c.wall += ms; of.set(where, c); }
      }
      if (ms >= NOTE_MS) {
        const to = now();
        syncCalls.push({ name, arg, from: to - ms, to, ...(where === undefined ? {} : { where }) });
        if (syncCalls.length > KEEP) syncCalls.shift();
      } else {
        const c = short.get(name);
        if (c === undefined) short.set(name, { n: 1, ms }); else { c.n++; c.ms += ms; }
      }
    },
    syncClockOn(complete: boolean): void {
      if (syncOn !== "all") syncOn = complete ? "all" : "some";
    },
    moduleResolved(pkg: string, coreFile?: string): void {
      modPkg[modNext] = pkg;
      modFile[modNext] = coreFile;
      modAt[modNext] = now();
      modNext = (modNext + 1) % MODULES_KEPT;
      if (modKept < MODULES_KEPT) modKept++;
    },
    tick() {
      const at = now();
      const late = at - lastAt - TICK_MS;
      const total = cpu();
      const mainNow = main?.();
      const waitsNow = waits?.();
      // The main thread's part of the time since the last tick, which a late tick says.
      const worked = mainNow === undefined || lastMain === undefined ? undefined : Math.min(at - lastAt, Math.max(0, mainNow - lastMain));
      // The union of the named steps' time in the gap (a step nested in another counts once).
      let namedMs = 0;
      if (late >= NOTE_MS) {
        let reach = lastAt;
        for (const s of spans.filter((x) => !x.async && x.to > lastAt && x.from < at).sort((a, b) => a.from - b.from)) {
          const from = Math.max(s.from, reach), to = Math.min(s.to, at);
          if (to > from) { namedMs += to - from; reach = to; }
        }
      }
      let recordGrew = false;
      if (late > longestBlock.ms) {
        longestBlock = { ms: late, cpu: Math.max(0, total - lastCpu), what: `${whatWasIn(lastAt, at)}${worked === undefined ? "" : `, the main thread worked ${seconds(worked)} and waited ${seconds(at - lastAt - worked)}`}` };
        recordsChanged = true;
        recordGrew ||= late >= SAY_MS;
      }
      if (late - namedMs > mostUnnamed) {
        mostUnnamed = late - namedMs;
        recordsChanged = true;
        recordGrew ||= mostUnnamed >= SAY_MS;
      }
      if (late >= SAY_MS) {
        const within = spans.filter((s) => s.to > lastAt && s.from < at);
        const line = (s: Span) => `${s.name} ${seconds(s.to - s.from)} (${used(s.cpu)}${s.main === undefined ? "" : `, the main thread ${seconds(s.main)}`})`;
        const sync = within.filter((s) => !s.async).map(line);
        const under = [
          ...within.filter((s) => s.async).map(line),
          ...[...open].filter((s) => at - s.from >= NOTE_MS).map((s) => `${s.name} ${seconds(at - s.from)} (${used(total - s.cpu0)})`),
        ];
        const named = [
          sync.length === 0 ? "no named step ran in it" : `steps that ran in it: ${sync.join(", ")}`,
          ...(under.length === 0 ? [] : [`under way in it: ${under.join(", ")}`]),
        ].join("; ");
        const call = syncIn(lastAt, at);
        const mods = modulesIn(lastAt, at);
        say(`[loop] the event loop was blocked ${seconds(late)} from ${wall(lastAt + TICK_MS)}; this process used ${seconds(Math.max(0, total - lastCpu))} of CPU in the time; ${named}${call === undefined ? "" : `; ${call}`}${mods === undefined ? "" : `; ${mods}`}${sync.length === 0 ? "" : `; unnamed in it: ${seconds(Math.max(0, late - namedMs))}`}`);
        if (worked !== undefined) say(`[loop] in it the main thread worked ${seconds(worked)} and waited ${seconds(at - lastAt - worked)}${waitsNow === undefined || lastWaits === undefined ? "" : waitsNow.memory !== undefined && lastWaits.memory !== undefined ? `; this process took ${waitsNow.diskPages - lastWaits.diskPages} page faults and its memory went from ${Math.round(lastWaits.memory / 1e6)} to ${Math.round(waitsNow.memory / 1e6)} MB` : `; this process read ${waitsNow.diskPages - lastWaits.diskPages} pages from the disk and was taken off a processor ${waitsNow.takenOff - lastWaits.takenOff} times`}`);
        // A second or more the named steps don't account for: where the code was, by the points passed.
        if (late - namedMs >= SAY_MS) {
          const seen = o.witness?.(lastAt + TICK_MS, at);
          if (seen !== undefined) say(`[loop] the witness of a block of ${seconds(late)} with ${seconds(late - namedMs)} unnamed: it lost ${seconds(Math.min(seen.lost, late))}${seen.ready === undefined || worked === undefined ? "" : `; the main thread was ready to run for ${seconds(Math.min(seen.ready, late))} of it and had a processor for ${seconds(Math.min(worked, late))}`}${seen.busy === undefined ? "" : `; the processors were ${Math.round(100 * seen.busy)}% busy, ${Math.round(100 * (seen.own ?? 0))}% of that this process`}`);
          const line = pointsLine(lastAt, at);
          if (line !== undefined) say(line);
        }
      }
      if (recordGrew || stepGrew) { recordsChanged = false; stepGrew = false; say(recordsLine("so far")); }
      for (const s of open) {
        if (at - s.from < (STILL_AFTER_MS[s.said] ?? Infinity)) continue;
        while (at - s.from >= (STILL_AFTER_MS[s.said] ?? Infinity)) s.said++;
        say(`[loop] ${s.name} is still under way after ${seconds(at - s.from)}`);
      }
      short.clear();
      lastAt = at;
      lastCpu = total;
      lastMain = mainNow;
      lastWaits = waitsNow;
      if (at - lastTotalsAt >= (totalsLines < TOTALS_EARLY_LINES ? TOTALS_EVERY_MS : TOTALS_LATE_EVERY_MS)) {
        const window = at - lastTotalsAt;
        lastTotalsAt = at;
        if (tallies.size > 0 || counts.size > 0) {
          totalsLines++;
          sayTotals(`since the last totals line (${seconds(window)})`);
        }
        if (recordsChanged) { recordsChanged = false; say(recordsLine("so far")); }
      }
      if (!summarised && at - startedAt >= SUMMARY_AFTER_MS) startSummary();
    },
    reset() {
      lastAt = now();
      lastCpu = cpu();
      lastMain = main?.();
      lastWaits = waits?.();
      startedAt = lastAt;
      lastTotalsAt = lastAt;
      totalsLines = 0;
      summarised = false;
      begun = [];
      longestBlock = { ms: 0, cpu: 0, what: "" };
      mostUnnamed = 0;
      longestStep = { ms: 0, name: "" };
      recordsChanged = false;
      stepGrew = false;
      syncCalls.length = 0;
      callers = new Map();
      clearFrameSamples();
      modNext = 0;
      modKept = 0;
    },
  };
}

/** This process's own readings, those this system has: a reading that fails here is left out for the run. Windows counts other things (`Waits`). */
function mainReadings(): Pick<LoopWatchOptions, "main" | "waits"> {
  const main = (): number => { const t = process.threadCpuUsage(); return (t.user + t.system) / 1000; };
  const waits = (): Waits => { const r = process.resourceUsage(); return { diskPages: r.majorPageFault, takenOff: r.involuntaryContextSwitches, ...(process.platform === "win32" ? { memory: process.memoryUsage.rss() } : {}) }; };
  const works = (f: () => unknown): boolean => { try { f(); return true; } catch { return false; } };
  return { ...(works(main) ? { main } : {}), ...(works(waits) ? { waits } : {}) };
}
const listeners = new Set<(name: string) => void>();
const countListeners = new Set<(name: string) => void>();
const sayShared = (line: string): void => console.error(line);
const shared = createLoopWatch({
  // Fractions of a millisecond, so a step of a few microseconds adds up in its tally.
  now: () => performance.timeOrigin + performance.now(),
  ...mainReadings(),
  witness: (from, to) => witness?.saw(from, to),
  started: (name) => { for (const l of listeners) l(name); },
  counted: (name) => { for (const l of countListeners) l(name); },
  say: sayShared,
});
// The sync-call clock's calls go to this watch (one engine's watch per thread; the first copy of this file loaded keeps it).
{
  const g = globalThis as unknown as Record<symbol, unknown>;
  if (g[SYNC_SINK] === undefined) {
    g[SYNC_SINK] = ((t, n, a, ms, where) => shared.syncCall(t, n, a, ms, where)) satisfies SyncSink;
    g[MODULE_SINK] = ((pkg, coreFile) => shared.moduleResolved(pkg, coreFile)) satisfies ModuleSink;
    // The clock's lines (a database's settings), the ones said before this file loaded first.
    g[NOTE_SINK] = sayShared satisfies NoteSink;
    const notes = syncClockState().notes;
    for (const line of notes.splice(0)) sayShared(line);
  }
}

/** Test only: calls `listener` with the name of every step the engine's own watch sees start; returns the stop. */
export function observeNamedSteps(listener: (name: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
/** Test only: calls `listener` with the name of every plain count the engine's own watch sees added; returns the stop. */
export function observeCounts(listener: (name: string) => void): () => void {
  countListeners.add(listener);
  return () => { countListeners.delete(listener); };
}
let timer: ReturnType<typeof setInterval> | undefined;
let witness: LoopWitness | undefined;

/** The engine's own watch: a tick every 250 ms, once per process. It belongs to the call that started it: that call gets
 *  its stop, and a call while it runs gets a stop that does nothing, so a test process that started a daemon and stopped it
 *  prints no `[loop]` line for its own waits afterwards. */
export function startLoopWatch(): () => void {
  if (timer !== undefined) return () => {};
  if (process.env.MOSS_LOOP_WITNESS === "1") witness = startLoopWitness();
  shared.reset();
  const mine = setInterval(() => shared.tick(), TICK_MS);
  mine.unref?.();
  timer = mine;
  // Said at the start too: an engine ended hard (Windows) runs no stop.
  sayShared(syncClockLine());
  return () => {
    if (timer !== mine) return;
    clearInterval(mine);
    timer = undefined;
    witness?.stop();
    witness = undefined;
    shared.stopSummary();
    shared.sayRecords();
    sayShared(syncClockLine());
  };
}

/** Whether the engine's own watch is running. */
export function loopWatchRunning(): boolean {
  return timer !== undefined;
}

/** `fn`, a step with no `await` in it, noted by name when it holds the loop 200 ms or more. */
export const blocking = <T>(name: string, fn: () => T): T => shared.blocking(name, fn);

/** `fn`, a step with an `await` in it, noted by name (wall time and CPU) when it takes 200 ms or more. */
export const during = <T>(name: string, fn: () => Promise<T>): Promise<T> => shared.during(name, fn);


/** Says the start's named steps once (the model plugins' catalog is up); the watch says it itself 60 s after it started if this is not called. */
export const sayStartSummary = (): void => shared.startSummary();

/** Adds `n` to the engine's tally of a plain event, by a fixed name (never a path); said with the step totals at the watch's stop. */
export const count = (name: string, n = 1): void => shared.count(name, n);

/** Notes that the code passed the place `name` (a fixed string, never a path): a gap the named steps don't account for
 *  lists the points passed in it and the longest stretch between them. Print only. */
export const point = (name: string): void => shared.point(name);
