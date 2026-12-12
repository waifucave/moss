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
import { join } from "node:path";
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import type { Caller, Os } from "@waifucave/moss-protocol";
import type { Fence, FenceContext, SandboxPolicy } from "../contracts/fence";
import { fencedPath } from "../computers/fenced-executor";
import { mkdirNoLinks } from "../fence/fenced-process";
import { withPersonReads } from "../fence/person-fence";
import type { PersonReadRules } from "../fence/person-reads";
import type { FencedRun, FencedSpawner } from "../fence/spawn";
import { WIN_SHELL_BACKGROUND_MAX_MS } from "../fence/win-shell-tools";
import { sessionFileStem } from "../sessions/ids";
import { botPaths } from "./paths";

/** The most of a run's output the bot's message carries: the Bash tool's inline size (the agent runtime's `INLINE_CAP`). */
export const OUTPUT_MAX = 30_000;
/** How long an allowed command may run: the limit of the engine's own background commands (`WIN_SHELL_BACKGROUND_MAX_MS`,
 *  a day). (The agent runtime's background Bash on macOS and Linux ends at its call's Bash timeout, at most ten minutes;
 *  this is not that limit.) */
export const APPROVED_RUN_MAX_MS = WIN_SHELL_BACKGROUND_MAX_MS;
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

export interface ApprovedRunnerOptions {
  /** The fenced process for one run, as the daemon builds it for the bot's own reach (`reachFence`). */
  spawner: (job: Pick<ApprovedRunJob, "sessionId" | "bot">) => FencedSpawner;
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
 *  fence holds plain paths only, so a pattern there is left to the policy's own denies (as `withPersonReads` does). */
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
 *  (`withPersonReads`, as the node's own spawner has them), its every policy then held to the bot's own reach. */
export function approvedRunFence<F extends Pick<Fence, "policy">>(fence: F, reach: SandboxSettingsConfig | undefined, personReads: () => PersonReadRules | undefined, os: Os): F {
  return reachFence(withPersonReads(fence, personReads, os), reach, os);
}

/** The room the line between the start and the end of a cut output takes (it is shorter than this). */
const CUT_LINE_ROOM = 80;
/** How much of the start, and of the end, a cut output keeps: with the line between, at most `OUTPUT_MAX` in all. */
const CUT_HALF = Math.floor((OUTPUT_MAX - CUT_LINE_ROOM) / 2);

/** The start and the end of a long output, with a line between: at most `OUTPUT_MAX` characters in all. */
function cutOutput(head: string, tail: string, total: number): string {
  if (total <= OUTPUT_MAX) return head;
  return `${head.slice(0, CUT_HALF)}\n… (${total - 2 * CUT_HALF} characters left out here) …\n${tail.slice(-CUT_HALF)}`;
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
      for (let n = readSync(src, buf, 0, buf.length, null); n > 0; n = readSync(src, buf, 0, buf.length, null)) writeSync(dst, buf, 0, n);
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
        try { writeSync(fd, bytes); written += bytes.length; } catch { /* as above */ }
      };
      const scratch = scratchOf(job.bot);
      if (scratch !== undefined) { try { mkdirNoLinks(scratch); } catch { /* TMPDIR falls back to the cwd's own */ } }
      const env: Record<string, string> = { PATH: fencedPath(o.os), HOME: o.userHome, LANG: "en_US.UTF-8", TERM: "dumb", ...(scratch === undefined ? {} : { TMPDIR: scratch }) };
      let seen = false;
      try {
        const r = await o.spawner(job).run({
          command: job.command, cwd: job.cwd, env, timeoutMs: job.timeoutMs, signal: job.signal,
          who: { caller: o.caller(job) },
          ...(o.os === "windows" ? { shell: job.tool === "PowerShell" ? "powershell" as const : "bash" as const, ...(o.windows?.(job) ?? {}) } : {}),
          onOutput: (text) => { seen = true; put(text); },
        });
        if (r.kind === "refused") return { kind: "refused", reason: r.reason, output: "" };
        // A spawner that gives its output only at the end: the result's own streams.
        if (!seen) { if (r.stdout) put(r.stdout); if (r.stderr) put(r.stderr); }
        if (fd !== undefined) { closeSync(fd); fd = undefined; }
        const cut = total > OUTPUT_MAX;
        const file = cut ? copyOut(job, log) : undefined;
        const base = { output: cutOutput(head, tail, total), ...(file === undefined ? {} : { file }), ...(r.note === undefined || r.note === "" ? {} : { note: r.note }) };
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
        return { output: `${head.slice(0, CUT_HALF)}\n… (the middle is left out here) …\n${tail.slice(-CUT_HALF)}`, ...(file === undefined ? {} : { file }) };
      } catch {
        return { output: "" };
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
    },
  };
}
