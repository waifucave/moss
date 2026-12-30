// What runs a bot's command the person allowed on its card (lane M16, bots/deferred-commands.ts): lane C's fenced process
// (`fencedSpawner`: Seatbelt on macOS, bubblewrap on Linux, the Windows fence), the same door the computer node's Bash
// goes through (computers/fenced-executor.ts), here for the bot's OWN session: `who` is that session, and the fence it is
// drawn from is held to the bot's own reach and never more (`reachFence`: the daemon gives it the sandbox the bot's own
// Bash gets at its level now, its secret places and key places read-denied, and the person's read rules). Never unsandboxed: a spawner that can't fence here refuses, and the
// run is told so; there is no fallback.
//
// The child's environment is built here, whole, as the node's Bash builds it (`fencedPath`): a fixed PATH, the user's
// home, the bot's own scratch folder as TMPDIR, nothing of the daemon's. It runs in the working folder the ask recorded.
//
// Its output is written as it comes to a log the engine owns (`<MOSS home>/logs/approved/<session>/<task>.log`, capped at
// `LOG_CAP`), never in a folder the bot writes, so what the engine reads back after a restart is its own file. At the end
// the bot is given at most `OUTPUT_MAX` characters (the Bash tool's own inline size: the start and the end of a longer
// output) and, when that cut anything, a copy of the whole log in its scratch folder, made new (never written through a
// link or over a file that is there).
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, writeSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { maskedForReadsLine, splitDenyPathsByGlobShape } from "@waifucave/clover-agent-runtime/sandbox";
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import type { Caller, Os } from "@waifucave/moss-protocol";
import type { Fence, FenceContext, SandboxPolicy } from "../contracts/fence";
import { fencedPath } from "../computers/fenced-executor";
import { mkdirNoLinks } from "../fence/fenced-process";
import { GLOB_MASK_CAP } from "../fence/linux-bwrap";
import { withPersonReads } from "../fence/person-fence";
import type { PersonReadRules } from "../fence/person-reads";
import { openEnv } from "../fence/open-env";
import { OPEN_SPAWNER, type FencedRun, type FencedSpawner } from "../fence/spawn";
import { sessionFileStem } from "../sessions/ids";
import { botPaths } from "./paths";
import { writeAll } from "../sessions/durable-io";

/** The most of a run's output the bot's message carries: the Bash tool's inline size (the agent runtime's `INLINE_CAP`). */
export const OUTPUT_MAX = 30_000;
/** Existing limit for commands originally requested in the foreground and run after approval. */
export const APPROVED_RUN_MAX_MS = 24 * 3_600_000;
/** How much of a run's output the engine's log keeps; past it, one line says the rest was dropped. */
export const LOG_CAP = 64 * 1024 * 1024;

/** One allowed command to run, as its ask recorded it. */
export interface ApprovedRunJob {
  sessionId: string;
  bot: string | undefined;
  taskId: string;
  callId: string;
  tool: "Bash" | "PowerShell";
  command: string;
  /** The real working folder the ask recorded. */
  cwd: string;
  timeoutMs: number;
  signal: AbortSignal;
}

/** How a run ended, and what the bot reads of its output. */
export interface ApprovedRunEnd {
  kind: "exited" | "timeout" | "refused";
  code?: number;
  /** Why it was refused (the sandbox's own reason). */
  reason?: string;
  /** What it printed, at most `OUTPUT_MAX` characters (the start and the end, with a line between, when longer). */
  output: string;
  /** The copy of its whole output in the bot's scratch folder, when `output` is cut. */
  file?: string;
  /** The sandbox's own word on the run's end (what it moved aside, what it couldn't check), never the command's output. */
  note?: string;
}

export interface ApprovedRunner {
  run(job: ApprovedRunJob): Promise<ApprovedRunEnd>;
  /** What a run cut off by the engine's stop had printed, from the engine's log (at the next start). */
  soFar(job: Pick<ApprovedRunJob, "sessionId" | "bot" | "taskId">): Pick<ApprovedRunEnd, "output" | "file">;
}

/** A run's fenced process, and the line its sandbox adds to the run's note (the folders it hid from reads). */
export interface ApprovedSpawn {
  spawner: FencedSpawner;
  note?: string;
}

export interface ApprovedRunnerOptions {
  /** The fenced process for one run, as the daemon builds it for the bot's own reach (`approvedRunFence`): made before the
   *  run starts, with the line its sandbox adds to the run's note (`ApprovedSpawn`). */
  spawner: (job: Pick<ApprovedRunJob, "sessionId" | "bot" | "signal">) => FencedSpawner | Promise<FencedSpawner | ApprovedSpawn>;
  /** Whether the bot works with no sandbox at its level now (`fence/open-level.ts`): the command then runs as its own Bash would, as the person's, with the
   *  environment such a command has (`fence/open-env.ts`), and `spawner` isn't asked. macOS and Linux. */
  open?: (job: Pick<ApprovedRunJob, "sessionId" | "bot">) => boolean;
  /** The plugins folder: a new one there after a bot's command is that bot's, as after its own Bash (`BotDriverDeps.pluginDrops`). */
  pluginDrops?: { folder: string; dropped(name: string, bot: string): void };
  mossHome: string;
  /** The user's home: HOME in the child's environment. */
  userHome: string;
  os: Os;
  /** The bot's own session as the fence's caller. */
  caller: (job: Pick<ApprovedRunJob, "sessionId" | "bot">) => Caller;
  /** Windows: the very settings the bot's own Bash and PowerShell are held to (`windowsShellTools`' `sandbox`), and the
   *  person's read denies. macOS and Linux ignore them (the spawner's fence holds the bot's reach there). */
  windows?: (job: Pick<ApprovedRunJob, "sessionId" | "bot">) => Pick<FencedRun, "sandbox" | "personReadDenies">;
  log?: (line: string) => void;
}

/** A fence policy held to a bot's own reach (`reach`: the very sandbox settings its own Bash gets at its level, with its
 *  secret places and the MOSS home's key places read-denied): its write roots are the reach's, never the policy's wider
 *  ones, and the reach's read and write denies are added to the policy's. The network stays the policy's (none). Linux's
 *  fence holds plain paths only, so a pattern is not added here: `approvedRunFence` holds the read-deny patterns there by
 *  the places they name. */
export function reachPolicy(base: SandboxPolicy, reach: SandboxSettingsConfig | undefined, os: Os): SandboxPolicy {
  const fs = reach?.filesystem;
  if (fs === undefined) return base;
  const plain = (list: readonly string[] | undefined) => (list ?? []).filter((p) => os !== "linux" || !/[*?[]/.test(p));
  return {
    ...base,
    allowWrite: fs.allowWrite === undefined ? base.allowWrite : [...fs.allowWrite],
    denyWrite: [...new Set([...base.denyWrite, ...plain(fs.denyWrite)])],
    denyRead: [...new Set([...base.denyRead, ...plain(fs.denyRead)])],
  };
}

/** `fence`, its every policy held to `reach` (`reachPolicy`): what an allowed command's run is drawn from. */
export function reachFence<F extends Pick<Fence, "policy">>(fence: F, reach: SandboxSettingsConfig | undefined, os: Os): F {
  return new Proxy(fence, {
    get(target, key) {
      if (key === "policy") return (ctx?: FenceContext) => reachPolicy(target.policy(ctx), reach, os);
      const v = Reflect.get(target, key, target) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

/** The fence an allowed command's run is drawn from on macOS and Linux: `fence` with the person's read rules
 *  (`withPersonReads`, as the node's own spawner has them), its every policy then held to the bot's own reach. On Linux,
 *  whose fence holds named places only, the read-deny patterns (the person's and the reach's) are held as the bot's own
 *  Bash holds them: each place a pattern names is found before the run starts and read-denied by name
 *  (`linuxPatternReads`), and `note` names the folders hidden because the walk didn't reach them. */
export async function approvedRunFence<F extends Pick<Fence, "policy">>(fence: F, reach: SandboxSettingsConfig | undefined, personReads: () => PersonReadRules | undefined, os: Os, walk: PatternWalkOptions = {}): Promise<{ fence: F; note?: string }> {
  const held = reachFence(withPersonReads(fence, personReads, os), reach, os);
  if (os !== "linux") return { fence: held };
  let rules: PersonReadRules | undefined;
  try { rules = personReads(); } catch { rules = undefined; }
  const patterns = [...new Set([...(rules?.patterns ?? []), ...(reach?.filesystem?.denyRead ?? []).filter(isPattern)])];
  if (patterns.length === 0) return { fence: held };
  const walked = await linuxPatternReads(patterns, reach?.filesystem?.allowWrite ?? held.policy().allowWrite, walk);
  if (walked.places.length === 0) return { fence: held };
  const policy = (ctx?: FenceContext): SandboxPolicy => {
    const base = held.policy(ctx);
    return { ...base, denyRead: [...new Set([...base.denyRead, ...walked.places])] };
  };
  const out = new Proxy(held, {
    get(target, key) {
      if (key === "policy") return policy;
      const v = Reflect.get(target, key, target) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  // The same line the bot's own Bash gets for folders its walk didn't reach.
  const note = walked.hidden.length === 0 ? "" : maskedForReadsLine([{ folder: walked.hidden[0]!, masked: walked.hidden, by: walked.byClock ? ["time"] : [] }]);
  return { fence: out, ...(note === "" ? {} : { note }) };
}

const isPattern = (p: string): boolean => /[*?[]/.test(p);

/** The disk, as the pattern walk reads it (for tests). Neither call follows a link. */
export interface PatternWalkFs {
  kind(path: string): Promise<"dir" | "file" | "other" | null>;
  /** A folder's entries, each with whether it is a folder itself. */
  list(dir: string): Promise<readonly { name: string; dir: boolean }[]>;
}

export interface PatternWalkOptions {
  fs?: PatternWalkFs;
  now?: () => number;
  /** The walk's bound (`PATTERN_WALK`). */
  bound?: Partial<Record<keyof typeof PATTERN_WALK, number>>;
  /** The run's stop: the walk ends at once (`stopped`), and nothing is started. */
  signal?: AbortSignal;
}

/** How far one run's pattern walk goes, as the bot's own Bash's walk on Linux: entries looked at, folders deep, time, and
 *  how many folders it didn't reach, and how many places it found, are hidden one by one before their parents are hidden
 *  instead. */
export const PATTERN_WALK = { maxVisited: 400_000, maxDepth: 16, maxMs: 3_000, maxUnwalked: 512, maxFound: GLOB_MASK_CAP } as const;

const walkDisk: PatternWalkFs = {
  async kind(path) {
    try { const s = await lstat(path); return s.isDirectory() ? "dir" : s.isFile() ? "file" : "other"; } catch { return null; }
  },
  async list(dir) {
    try { return (await readdir(dir, { withFileTypes: true })).map((e) => ({ name: e.name, dir: e.isDirectory() })); } catch { return []; }
  },
};

const within = (p: string, root: string): boolean => p === root || p.startsWith(root.endsWith("/") ? root : `${root}/`);

/** What a pattern walk found: the places a run read-denies by name, those of them hidden because the walk didn't reach
 *  what is in them (`hidden`), whether its clock stopped it, and whether the run's stop ended it (`stopped`). */
export interface PatternWalk {
  places: string[];
  hidden: string[];
  byClock: boolean;
  stopped: boolean;
}

/** The places a Linux run read-denies by name for read-deny `patterns`, found as the bot's own Bash's sandbox finds them:
 *  a pattern with a fixed folder of its own that holds none of the write `roots` is looked for under that folder; any
 *  other (`**` from the top, or a fixed folder above a root) under the write roots. A file or folder a pattern names is
 *  listed (a folder whole, nothing under it walked); links are never followed. A walk past its bound (`PATTERN_WALK`)
 *  lists the folders it didn't reach, so they are hidden from the run rather than read unchecked. It reads the disk
 *  without blocking the engine, folder by folder. */
export async function linuxPatternReads(patterns: readonly string[], roots: readonly string[], o: PatternWalkOptions = {}): Promise<PatternWalk> {
  const fs = o.fs ?? walkDisk;
  const now = o.now ?? Date.now;
  const bound = { ...PATTERN_WALK, ...o.bound };
  // Per place: its patterns, and how many folders deep one of them can name (none: any depth, a `**`).
  const byPlace = new Map<string, { res: RegExp[]; levels: number | undefined }>();
  for (const p of patterns) {
    const shape = splitDenyPathsByGlobShape([p]);
    const source = shape.regexes[0];
    if (source === undefined) continue;
    let re: RegExp;
    try { re = new RegExp(source); } catch { continue; }
    const fixed = shape.globFixedPrefixes[0] ?? "/";
    const own = !(fixed === "/" || fixed === "" || roots.some((r) => within(r, fixed)));
    // A pattern under its own folder with no `**` names places a fixed number of folders down: the walk goes no deeper.
    const levels = own && !p.includes("**") ? p.slice(fixed.length).split("/").filter((x) => x !== "").length : undefined;
    for (const place of own ? [fixed] : roots) {
      const had = byPlace.get(place);
      byPlace.set(place, { res: [...(had?.res ?? []), re], levels: had === undefined ? levels : had.levels === undefined || levels === undefined ? undefined : Math.max(had.levels, levels) });
    }
  }
  const found = new Set<string>();
  const unwalked: string[] = [];
  const until = now() + bound.maxMs;
  let left = bound.maxVisited;
  let byClock = false;
  for (const [place, { res, levels }] of byPlace) {
    if (o.signal?.aborted) return { places: [], hidden: [], byClock, stopped: true };
    if (res.some((re) => re.test(place))) { if ((await fs.kind(place)) !== null) found.add(place); continue; }
    if ((await fs.kind(place)) !== "dir") continue;
    const queue: { dir: string; depth: number }[] = [{ dir: place, depth: 0 }];
    for (let head = 0; head < queue.length; head++) {
      if (o.signal?.aborted) return { places: [], hidden: [], byClock, stopped: true };
      const { dir, depth } = queue[head]!;
      const late = now() > until;
      if (left <= 0 || depth > bound.maxDepth || late) { byClock ||= late; unwalked.push(dir); continue; }
      for (const e of await fs.list(dir)) {
        left--;
        const path = join(dir, e.name);
        if (res.some((re) => re.test(path))) { found.add(path); continue; }
        if (e.dir && (levels === undefined || depth + 1 < levels)) queue.push({ dir: path, depth: depth + 1 });
      }
    }
  }
  // Each place is one mount: past `maxUnwalked` folders not reached, or `maxFound` places found, their parents are
  // hidden instead (as the fence's own glob masks, `GLOB_MASK_CAP`), never above the folder a walk started in.
  const starts = new Set(byPlace.keys());
  const fewer = (list: string[], cap: number): string[] => {
    let out = [...new Set(list)];
    while (out.length > cap) {
      const up = [...new Set(out.map((d) => (starts.has(d) ? d : dirname(d))))].filter((d, _i, all) => !all.some((a) => a !== d && within(d, a)));
      if (up.length === out.length && up.every((d, i) => d === out[i])) break; // every one is a folder a walk started in
      out = up;
    }
    return out;
  };
  const places = fewer([...found, ...fewer(unwalked, bound.maxUnwalked)], bound.maxFound);
  return { places, hidden: places.filter((p) => !found.has(p)), byClock, stopped: false };
}

/** The room the line between the start and the end of a cut output takes (it is shorter than this). */
const CUT_LINE_ROOM = 80;
/** How much of the start, and of the end, a cut output keeps: with the line between, at most `OUTPUT_MAX` in all. */
const CUT_HALF = Math.floor((OUTPUT_MAX - CUT_LINE_ROOM) / 2);

/** The start and the end of a long output, with a line between: at most `OUTPUT_MAX` characters in all. */
function cutOutput(head: string, tail: string, total: number): string {
  if (total <= OUTPUT_MAX) return head;
  return `${head.slice(0, CUT_HALF)}\n(${total - 2 * CUT_HALF} characters left out here)\n${tail.slice(-CUT_HALF)}`;
}

export function approvedRunner(o: ApprovedRunnerOptions): ApprovedRunner {
  const logOf = (job: Pick<ApprovedRunJob, "sessionId" | "taskId">): string => join(o.mossHome, "logs", "approved", sessionFileStem(job.sessionId), `${job.taskId}.log`);
  const scratchOf = (bot: string | undefined): string | undefined => (bot === undefined ? undefined : botPaths(o.mossHome, bot).scratch);

  /** A copy of the engine's log in the bot's scratch folder: a new file (`wx`: never through a link, never over a file there). */
  const copyOut = (job: Pick<ApprovedRunJob, "bot" | "taskId">, log: string): string | undefined => {
    const scratch = scratchOf(job.bot);
    if (scratch === undefined) return undefined;
    let src: number | undefined;
    let dst: number | undefined;
    try {
      mkdirNoLinks(scratch);
      if (!lstatSync(scratch).isDirectory()) return undefined;
      const path = join(scratch, `moss-approved-${job.taskId}.log`);
      src = openSync(log, "r");
      dst = openSync(path, "wx", 0o600);
      const buf = Buffer.alloc(1 << 20);
      for (let n = readSync(src, buf, 0, buf.length, null); n > 0; n = readSync(src, buf, 0, buf.length, null)) {
        writeAll(n, (at) => writeSync(dst!, buf, at, n - at));
      }
      return path;
    } catch (err) {
      o.log?.(`[approvals] the output of ${job.taskId} couldn't be copied for its bot: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    } finally {
      if (src !== undefined) closeSync(src);
      if (dst !== undefined) closeSync(dst);
    }
  };

  return {
    async run(job) {
      const log = logOf(job);
      let fd: number | undefined;
      try {
        mkdirSync(join(o.mossHome, "logs", "approved", sessionFileStem(job.sessionId)), { recursive: true, mode: 0o700 });
        fd = openSync(log, "wx", 0o600);
      } catch (err) {
        return { kind: "refused", reason: `its log couldn't be made (${err instanceof Error ? err.message : String(err)})`, output: "" };
      }
      let head = "";
      let tail = "";
      let total = 0;
      let written = 0;
      let full = false;
      const put = (text: string): void => {
        if (head.length < OUTPUT_MAX) head += text.slice(0, OUTPUT_MAX - head.length);
        tail = (tail + text).slice(-CUT_HALF);
        total += text.length;
        if (full || fd === undefined) return;
        const bytes = Buffer.from(text, "utf8");
        if (written + bytes.length > LOG_CAP) {
          full = true;
          try { writeSync(fd, `\n[moss: the log reached ${LOG_CAP / 1048576} MB; later output is dropped]\n`); } catch { /* the log is best kept */ }
          return;
        }
        try {
          writeAll(bytes.length, (at) => writeSync(fd!, bytes, at, bytes.length - at));
          written += bytes.length;
        } catch { /* as above */ }
      };
      const scratch = scratchOf(job.bot);
      if (scratch !== undefined) { try { mkdirNoLinks(scratch); } catch { /* TMPDIR falls back to the cwd's own */ } }
      const open = o.open?.(job) === true;
      const env: Record<string, string> = {
        ...(open ? openEnv() : { PATH: fencedPath(o.os), LANG: "en_US.UTF-8" }), HOME: o.userHome, TERM: "dumb", ...(scratch === undefined ? {} : { TMPDIR: scratch }),
      };
      let seen = false;
      try {
        // Made first (on Linux its read-deny patterns are looked for on the disk), and never started once stopped.
        const made = open && o.os !== "windows" ? OPEN_SPAWNER : await o.spawner(job);
        const { spawner, note: fenceNote } = "run" in made ? { spawner: made, note: undefined } : made;
        const pluginNames = async (): Promise<string[]> => (o.pluginDrops === undefined || job.bot === undefined ? [] : await readdir(o.pluginDrops.folder).catch(() => []));
        const before = new Set(await pluginNames());
        if (job.signal.aborted) return { kind: "refused", reason: "it was stopped before it started", output: "" };
        const r = await spawner.run({
          command: job.command, cwd: job.cwd, env, timeoutMs: job.timeoutMs, signal: job.signal,
          who: { caller: o.caller(job) },
          ...(o.os === "windows" ? { shell: job.tool === "PowerShell" ? "powershell" as const : "bash" as const, ...(open ? { network: true } : o.windows?.(job) ?? {}) } : {}),
          onOutput: (text) => { seen = true; put(text); },
        });
        if (r.kind === "refused") return { kind: "refused", reason: r.reason, output: "" };
        for (const name of await pluginNames()) if (!before.has(name) && !name.startsWith(".")) o.pluginDrops!.dropped(name, job.bot!);
        // A spawner that gives its output only at the end: the result's own streams.
        if (!seen) { if (r.stdout) put(r.stdout); if (r.stderr) put(r.stderr); }
        if (fd !== undefined) { closeSync(fd); fd = undefined; }
        const cut = total > OUTPUT_MAX;
        const file = cut ? copyOut(job, log) : undefined;
        const note = [r.note, fenceNote].filter((x) => x !== undefined && x !== "").join("\n");
        const base = { output: cutOutput(head, tail, total), ...(file === undefined ? {} : { file }), ...(note === "" ? {} : { note }) };
        return r.kind === "timeout" ? { kind: "timeout", ...base } : { kind: "exited", code: r.code, ...base };
      } catch (err) {
        // A spawner that throws ran nothing MOSS can vouch for: refused, with the reason.
        return { kind: "refused", reason: `the fenced process failed to start: ${err instanceof Error ? err.message : String(err)}`, output: "" };
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
    },
    soFar(job) {
      const log = logOf(job);
      let fd: number | undefined;
      try {
        fd = openSync(log, "r");
        const size = fstatSync(fd).size;
        const take = Math.min(size, OUTPUT_MAX * 4);
        const first = Buffer.alloc(take);
        readSync(fd, first, 0, take, 0);
        const last = Buffer.alloc(take);
        readSync(fd, last, 0, take, Math.max(0, size - take));
        const whole = size <= take ? first.toString("utf8") : undefined;
        if (whole !== undefined && whole.length <= OUTPUT_MAX) return { output: whole };
        const head = first.toString("utf8");
        const tail = last.toString("utf8");
        const file = copyOut(job, log);
        const start = head.slice(0, CUT_HALF), end = tail.slice(-CUT_HALF);
        const omitted = size - Buffer.byteLength(start) - Buffer.byteLength(end);
        return { output: `${start}\n(${omitted} bytes left out here)\n${end}`, ...(file === undefined ? {} : { file }) };
      } catch {
        return { output: "" };
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
    },
  };
}
