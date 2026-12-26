// MossExecTools: `exec_command`, `write_stdin` and `apply_patch` for a coding harness's MOSS session. ONE implementation: the bridge's
// tool group (`agents/bridge/group.ts`) calls it, and nothing else holds a second process table or a second patch parser.
//
// NOTHING HERE JUDGES. The group asks the session's approval check (level, cards, read rules, key files) before it calls; what is inside
// is only the fence: a command here runs through the fenced spawn of the session's folder (`local.ts`), a command on another computer
// goes through the door and is judged and fenced by that computer's own holder, and a patch is the runtime's own check-then-write over
// the same two places.
//
// What a session's commands are: a command starts, and the call waits `yield_time_ms` for output (Codex's own waits, `execYieldMs` and
// `writeYieldMs`). One that has ended answers with its exit code. One still running answers with a session ID, and `write_stdin`
// continues it: it writes `chars` (empty: only reads what is new) and waits. Unless given a timeout a command ends when it exits, when
// it is stopped, or when its session is closed; a session holds 64 commands at most, and past that the least recently used goes. The table remembers where each command runs: a `write_stdin` goes to the computer the command started on, whatever
// the session is attached to now. `close(sessionId)` stops every command of a session, wherever it runs.
import type { ApplyPatchInput, ExecCommandInput, ExecSession, ExecToolResult, MossExecTools, WriteStdinInput } from "../contracts/exec-tools";
import type { RoutedOutcome } from "../tree/door";
import { stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { applyPatchFor, type PatchDeps } from "./patch";
import {
  CommandTable, DEFAULT_EXEC_YIELD_MS, DEFAULT_WRITE_YIELD_MS, MAX_EMPTY_POLL_MS, MAX_PROCESSES, MAX_YIELD_MS, MIN_EMPTY_POLL_MS, MIN_YIELD_MS, REAL_CLOCK, WINDOWS_FIRST_YIELD_FLOOR_MS,
  type Clock, type CommandEnd, type CommandHandle, type ProcessTable, type ShellCommand, type StartContext,
} from "./table";
import type { LocalStarter } from "./local";
import { findGitBash } from "../fence/git-bash";
import { backgroundTimeoutMs } from "../fence/command-timeout";

export interface MossExecToolsDeps {
  /** How a command is started on this computer (`runtimeLocalStarter`, or `fencedLocalStarter` on Windows). */
  local: LocalStarter;
  patch: PatchDeps;
  clock?: Clock;
  /** Tells this engine start's door call ids from an earlier one's (a holder may still hold an older call): `exec-<session>-<this>-<n>`. */
  engineStartId?: string;
  /** The process table (default: `CommandTable`, whose commands are rows of the runtime's shell-task kit). */
  table?: ProcessTable;
  /** Where the default table's kits keep their output files: an engine-owned folder no command may write (`TablePlace.root`). */
  tasksRoot?: string;
  /** The platform `exec_command`'s first wait is floored for (Windows': 10 s), and whose shells a command here runs in. Default: this one. */
  platform?: NodeJS.Platform;
  /** Windows: whether Git for Windows' bash is installed here (the fence's own lookup, `windowsShells`), asked only for a command that
   *  names `shell: "bash"`: without it that command is answered in one line (`GIT_BASH_MISSING`). Default: `findGitBash` on Windows;
   *  elsewhere unused. */
  gitBash?: () => boolean | Promise<boolean>;
  log?(line: string): void;
}

/** The most output tokens an answer carries when the call names none (Codex's own default), and the characters one stands for. */
export const DEFAULT_OUTPUT_TOKENS = 10_000;
const CHARS_PER_TOKEN = 4;

/** `tty`, `login` and `shell` are Codex's. A command runs with no terminal and not as a login shell, and the answer says so. Its shell, here:
 *  `/bin/sh` on macOS and Linux; on Windows Windows PowerShell by default (MOSS installs no Git Bash, and it is what agents know there), and
 *  Git Bash when `shell: "bash"` asks for it by name and Git for Windows is installed (else one line, `GIT_BASH_MISSING`: no switch to
 *  another shell for a shell asked by name). On another computer a named shell goes with the command; with none, a Windows environment
 *  runs it in PowerShell too (`TreeTools`, which knows that computer's system) and a Mac or Linux one in its own shell. */
export const TTY_NOTE = "(tty isn't available here: the command ran without a terminal; run it with its non-interactive flag (-y, --no-input, CI=1) or pipe the input with write_stdin)";
export const LOGIN_NOTE = "(login isn't available here: the command ran in a plain shell, not a login shell)";
/** `shell: "bash"` for a command on Windows where Git for Windows' bash isn't installed, in one line; nothing runs. */
export const GIT_BASH_MISSING = "exec_command: shell \"bash\" needs Git for Windows' bash, which isn't installed in this environment; leave shell out to run the command in Windows PowerShell.";
/** `shell: "powershell"` for a command on macOS or Linux, in one line. */
export const POWERSHELL_REFUSED = "exec_command: shell \"powershell\" runs only on Windows; leave shell out (or name \"bash\") to run the command in this environment's shell.";

/** The shell a call names: "bash", "powershell" (any case), none, or a value that is neither. */
export function shellOf(raw: unknown): "bash" | "powershell" | undefined | { bad: string } {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") return { bad: String(raw) };
  const v = raw.trim().toLowerCase();
  if (v === "") return undefined;
  if (v === "bash" || v === "powershell") return v;
  return { bad: raw.trim() };
}
/** Why the cap stops a command, in the lines the model reads. */
const CAP_REASON = `this session had ${MAX_PROCESSES} commands; the oldest unused one is stopped first`;
const prunedLine = (p: { id: number; command: string }): string => `session ${p.id} (${clip(p.command.replace(/\s+/g, " "), 60)}) was stopped: ${CAP_REASON}`;
/** What a command that was still running is told when the call that started or polled it was interrupted. */
const INTERRUPTED = "The call was interrupted; the command keeps running.";
/** A link that dropped under a command on another computer (`TreeTools`): the plain line it ends with. */
const LOST = /was lost; its command was stopped there$/;

const err = (t: string): ExecToolResult => ({ text: t, isError: true });
const clip = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/** `exec_command`'s wait in ms, as Codex bounds it: 10 s when none is named, never under 250 ms or over 30 s, and on Windows never under 10 s. */
export function execYieldMs(requested: number | undefined, platform: NodeJS.Platform = process.platform): number {
  const asked = requested === undefined || !Number.isFinite(requested) || requested < 0 ? DEFAULT_EXEC_YIELD_MS : Math.floor(requested);
  const floored = platform === "win32" ? Math.max(asked, WINDOWS_FIRST_YIELD_FLOOR_MS) : asked;
  return Math.min(Math.max(floored, MIN_YIELD_MS), MAX_YIELD_MS);
}

/** `write_stdin`'s wait in ms, as Codex bounds it: 250 ms when none is named; with characters to write 250 ms to 30 s; a call that writes none
 *  (a poll, or only an end of input) 5 s to 300 s, as Codex's empty write is. */
export function writeYieldMs(requested: number | undefined, hasInput: boolean): number {
  const asked = requested === undefined || !Number.isFinite(requested) || requested < 0 ? DEFAULT_WRITE_YIELD_MS : Math.floor(requested);
  const atLeast = Math.max(asked, MIN_YIELD_MS);
  return hasInput ? Math.min(atLeast, MAX_YIELD_MS) : Math.min(Math.max(atLeast, MIN_EMPTY_POLL_MS), MAX_EMPTY_POLL_MS);
}

/** How a command's one outcome through the door reads as the table's end. */
function endOf(outcome: RoutedOutcome): CommandEnd {
  if (outcome.kind === "answered") {
    const raw = outcome.raw as { code?: unknown; timedOut?: unknown; aborted?: unknown; note?: unknown; error?: unknown } | null | undefined;
    const note = typeof raw?.note === "string" && raw.note !== "" ? raw.note : undefined;
    // The holder's own answer for a command that ran (a refusal is `{ error, message }`; a failing command is still one that ran).
    const ran = raw !== null && raw !== undefined && typeof raw === "object" && typeof raw.error !== "string" && ("code" in raw || "timedOut" in raw || "aborted" in raw);
    if (ran) {
      if (raw.timedOut === true) return { code: null, why: "timeout", ...(note === undefined ? {} : { note }) };
      if (raw.aborted === true) return { code: null, why: "stopped", ...(note === undefined ? {} : { note }) };
      return { code: typeof raw.code === "number" ? raw.code : 0, why: "exited", ...(note === undefined ? {} : { note }) };
    }
    if (LOST.test(outcome.text)) return { code: null, why: "lost", note: outcome.text };
    return { code: null, why: "refused", note: outcome.text.replace(/^Error: /, "") };
  }
  if (outcome.kind === "denied") return { code: null, why: "refused", note: outcome.reason };
  if (outcome.kind === "local") return { code: null, why: "refused", note: "that environment is where this session runs: run the command again" };
  return { code: null, why: "refused", note: "the command couldn't be run there" };
}

export function createMossExecTools(deps: MossExecToolsDeps): MossExecTools {
  return new ExecTools(deps);
}

class ExecTools implements MossExecTools {
  readonly #d: MossExecToolsDeps;
  readonly #clock: Clock;
  readonly #table: ProcessTable;
  readonly #engine: string;
  #n = 0;
  readonly #platform: NodeJS.Platform;
  readonly #gitBash: () => boolean | Promise<boolean>;

  constructor(d: MossExecToolsDeps) {
    this.#d = d;
    this.#clock = d.clock ?? REAL_CLOCK;
    this.#table = d.table ?? new CommandTable(this.#clock, d.tasksRoot === undefined ? {} : { root: d.tasksRoot });
    this.#platform = d.platform ?? process.platform;
    this.#gitBash = d.gitBash ?? (() => findGitBash() !== null);
    this.#engine = d.engineStartId ?? Date.now().toString(36);
  }

  async exec_command(session: ExecSession, input: ExecCommandInput, signal: AbortSignal): Promise<ExecToolResult> {
    const cmd = input.cmd;
    if (typeof cmd !== "string" || cmd.trim() === "") return err("exec_command needs a command to run (cmd).");
    const timeoutMs = backgroundTimeoutMs(input.timeout);
    if (input.timeout !== undefined && timeoutMs === 0) return err("exec_command needs a positive timeout in milliseconds or none.");
    const notes: string[] = [];
    if (input.tty === true) notes.push(TTY_NOTE);
    if (input.login === true) notes.push(LOGIN_NOTE);
    const asked = shellOf(input.shell);
    if (typeof asked === "object") return err(`exec_command: shell is "bash" or "powershell", not "${clip(asked.bad, 40)}".`);
    const workdir = typeof input.workdir === "string" && input.workdir.trim() !== "" ? input.workdir.trim() : undefined;
    const started = this.#clock.now();
    let command: ShellCommand;
    let pruned: Array<{ id: number; command: string }>;
    const a = session.attached;
    if (a === undefined) {
      let shell: "bash" | "powershell" | undefined;
      if (this.#platform === "win32") {
        // Windows PowerShell by default; Git Bash only when asked for by name, and then only where it is installed.
        if (asked !== "bash") shell = "powershell";
        else if (await this.#gitBash()) shell = "bash";
        else return err(GIT_BASH_MISSING);
      } else if (asked === "powershell") return err(POWERSHELL_REFUSED);
      const cwd = workdir === undefined ? session.folder : isAbsolute(workdir) ? workdir : resolve(session.folder, workdir);
      if (workdir !== undefined) {
        const isFolder = await stat(cwd).then((s) => s.isDirectory(), () => false);
        if (!isFolder) return err(`cd to '${cwd}' failed: no such folder`);
      }
      const starter = this.#d.local({ session: session.id, command: cmd, cwd, ...(timeoutMs ? { timeoutMs } : {}), ...(shell === undefined ? {} : { shell }) });
      try {
        ({ command, pruned } = this.#table.start(session.id, cmd, { kind: "here" }, starter));
      } catch (e) {
        return err(`The command could not run: ${e instanceof Error ? e.message : String(e)}`);
      }
    } else {
      // A named shell goes with the command; that computer's holder runs it there or refuses it in one line (PowerShell off Windows).
      try {
        ({ command, pruned } = this.#table.start(session.id, cmd, { kind: "attached", computer: a.computer }, (ctx) => this.#startAttached(session, a, cmd, workdir, asked, timeoutMs, ctx)));
      } catch (e) {
        return err(`The command could not run: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    // A command the cap stopped to make room for this one: the model is told which, in the answer to the call that caused it.
    for (const p of pruned) notes.push(prunedLine(p));
    await command.settle({ waitMs: execYieldMs(input.yield_time_ms, this.#platform), signal, clock: this.#clock });
    return await this.#answer(command, { started, maxTokens: input.max_output_tokens, notes, interrupted: signal.aborted });
  }

  async write_stdin(session: ExecSession, input: WriteStdinInput, signal: AbortSignal): Promise<ExecToolResult> {
    const raw = input.session_id;
    const id = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN;
    if (!Number.isInteger(id) || id < 0) return err("write_stdin needs the session ID exec_command gave (session_id).");
    const chars = input.chars ?? "";
    if (typeof chars !== "string") return err("write_stdin: chars must be text.");
    const command = this.#table.get(session.id, id);
    if (command === undefined || (!command.running && command.endReported)) return err(this.#unknown(session.id, id));
    const started = this.#clock.now();
    const notes: string[] = [];
    const eof = input.eof === true;
    if (command.running && (chars.length > 0 || eof)) {
      try {
        await command.write(chars, eof, signal);
      } catch (e) {
        return err(`could not write to session ID ${id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    } else if (!command.running && chars.length > 0) {
      notes.push("The command had already ended; nothing was written.");
    }
    // Only characters count as input for the wait: an end of input alone (`eof` with no `chars`) waits as a poll does, as Codex's empty write does.
    if (command.running) await command.settle({ waitMs: writeYieldMs(input.yield_time_ms, chars.length > 0), signal, clock: this.#clock });
    return await this.#answer(command, { started, maxTokens: input.max_output_tokens, notes, interrupted: signal.aborted });
  }

  apply_patch(session: ExecSession, input: ApplyPatchInput, signal: AbortSignal): Promise<ExecToolResult> {
    if (typeof input.input !== "string" || input.input.trim() === "") return Promise.resolve(err("apply_patch needs the patch text (input)."));
    return applyPatchFor(session, input.input, signal, `exec-${session.id}-${this.#engine}-p${++this.#n}`, this.#d.patch);
  }

  async close(sessionId: string): Promise<void> {
    try {
      await this.#table.closeSession(sessionId);
    } catch (e) {
      this.#d.log?.(`exec tools: closing ${sessionId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** A command on another computer: through the door, kept open, its output coming back as it arrives. */
  async #startAttached(session: ExecSession, a: NonNullable<ExecSession["attached"]>, cmd: string, workdir: string | undefined, shell: "bash" | "powershell" | undefined, timeoutMs: number, ctx: StartContext): Promise<CommandHandle> {
    const callId = `exec-${session.id}-${this.#engine}-${++this.#n}`;
    let streamed = 0;
    const run = await a.start({ name: "Bash", input: { command: cmd, ...(timeoutMs ? { timeout: timeoutMs } : {}), ...(workdir === undefined ? {} : { workdir }), ...(shell === undefined ? {} : { shell }) }, callId }, {
      onOutput: (chunk, stream) => { streamed += chunk.length; ctx.onOutput(chunk, stream); },
      signal: ctx.signal,
    });
    const done = run.done.then((outcome): CommandEnd => {
      // A holder too old to stream gives its output with its end.
      const raw = outcome.kind === "answered" ? (outcome.raw as { stdout?: unknown; stderr?: unknown } | null | undefined) : undefined;
      if (streamed === 0 && raw !== null && raw !== undefined && typeof raw === "object") {
        if (typeof raw.stdout === "string" && raw.stdout !== "") ctx.onOutput(raw.stdout, "stdout");
        if (typeof raw.stderr === "string" && raw.stderr !== "") ctx.onOutput(raw.stderr, "stderr");
      }
      return endOf(outcome);
    });
    return { input: (data, eof, callSignal) => run.input(data, eof, callSignal), stop: () => {}, done };
  }

  /** The line a write to an id that isn't (or is no longer) there gets: what is running now. */
  #unknown(session: string, id: number): string {
    const cut = this.#table.pruned(session, id);
    if (cut !== undefined) return `session ID ${id} (${clip(cut.command.replace(/\s+/g, " "), 60)}) was stopped by the cap: ${CAP_REASON}; start it again if you still need it`;
    const ended = this.#table.ended(session, id) !== undefined;
    const running = this.#table.running(session);
    const list = running.length === 0 ? "nothing is running" : `running now: ${running.map((c) => `${c.id} (${clip(c.command.replace(/\s+/g, " "), 60)})`).join(", ")}`;
    return `no command with session ID ${id} is running${ended ? " (it ended)" : ""}; ${list}`;
  }

  /** What a call answers: the wall time, how the command stands, any notes, and the output since the last answer. */
  async #answer(c: ShellCommand, o: { started: number; maxTokens: number | undefined; notes: string[]; interrupted: boolean }): Promise<ExecToolResult> {
    // How the command stands is read first: an end seen here comes after every piece of its output, which the read below then waits for.
    const end = c.end;
    const { text: printed, dropped } = await c.take();
    const secs = ((this.#clock.now() - o.started) / 1000).toFixed(2);
    let status: string;
    let isError = false;
    if (end === undefined) status = `Process running with session ID ${c.id}`;
    else if (end.why === "exited") status = `Process exited with code ${end.code ?? 0}`;
    else if (end.why === "timeout") status = "Process was ended: it ran past its time limit";
    else if (end.why === "stopped") status = "Process was stopped";
    else if (end.why === "lost") { status = end.note ?? "The link to its environment was lost; the command was stopped there"; isError = true; }
    else { status = `The command could not run: ${end.note ?? "it was refused"}`; isError = true; }
    const lines = [`Wall time: ${secs} seconds`, status];
    if (end?.note !== undefined && end.why !== "lost" && end.why !== "refused") lines.push(end.note);
    lines.push(...o.notes);
    if (end === undefined && o.interrupted) lines.push(INTERRUPTED);
    if (dropped > 0) lines.push(`(${dropped} earlier characters of output were dropped: more came out than is kept)`);
    const tokens = o.maxTokens !== undefined && Number.isFinite(o.maxTokens) && o.maxTokens > 0 ? Math.floor(o.maxTokens) : DEFAULT_OUTPUT_TOKENS;
    const limit = tokens * CHARS_PER_TOKEN;
    let body = printed;
    if (body.length > limit) {
      const keep = Math.max(1, Math.floor(limit / 2));
      body = `${body.slice(0, keep)}\n… ${body.length - 2 * keep} characters cut from the middle (max_output_tokens is ${tokens}) …\n${body.slice(body.length - keep)}`;
    }
    lines.push("Output:", body);
    if (end !== undefined) {
      c.reportEnd();
      this.#table.retire(c);
    }
    return { text: lines.join("\n"), isError };
  }
}
