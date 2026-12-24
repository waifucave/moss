// The process table: the commands a MOSS session's `exec_command` left running, by session id, with where each one runs, what it
// has printed, and how it ended. It holds no spawn logic: a command is STARTED by a `CommandStarter` (the fenced spawn here, the
// door on another computer) and the table only keeps it, feeds it, waits on it and stops it.
//
// THE RUNTIME'S SHELL-TASK KIT KEEPS THE COMMANDS (`createShellTasks`, agent runtime 0.0.118 and later). Each MOSS session has one kit,
// and every command, here or on another computer, is a row of the runtime's one process table through the kit's `remote()`: the
// starter's output is fed into the row's output file, its input and its stop go through the row, and its end closes it. An answer's
// output is read back from that file at the offset the last answer reached. The starters stay MOSS's (the fenced spawn and the door),
// so where and under which sandbox a command runs is unchanged; and the waits stay MOSS's (Codex's, below), since a command has no
// time limit and an empty poll may wait up to 300 s, while the kit's own `exec_command` limits a command to 10 minutes and its
// `write_stdin` waits 10 s at most. `moss-exec-tools.ts` talks to the table only through `ProcessTable` and `ShellCommand` below,
// and its answers are the texts they were (`exec-tools-bounds.test.ts` holds them word for word).
import { randomUUID } from "node:crypto";
import { open, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createShellTasks, type RemoteTask, type ShellTasks } from "@waifucave/clover-agent-runtime";

// The numbers are Codex's (codex-rs/core/src/unified_exec at f03392de, mod.rs:69-78 and process_manager.rs:1159-1166, 1846-1905):

/** `exec_command`'s wait when it names none; the least and the most any wait is; Windows' first wait is never under its floor. */
export const DEFAULT_EXEC_YIELD_MS = 10_000;
export const MIN_YIELD_MS = 250;
export const MAX_YIELD_MS = 30_000;
export const WINDOWS_FIRST_YIELD_FLOOR_MS = 10_000;
/** `write_stdin`'s wait when it names none and it writes; an empty poll (no input) waits between these. */
export const DEFAULT_WRITE_YIELD_MS = 250;
export const MIN_EMPTY_POLL_MS = 5_000;
export const MAX_EMPTY_POLL_MS = 300_000;
export const POLL_MS = 20;
/** The most output one answer reads back (1 MiB); anything older that no answer read is dropped (and said) once past it. */
export const OUTPUT_KEEP = 1024 * 1024;
/** The most commands one session holds: past it the least recently used goes (exited ones first), never the 8 most recently used. */
export const MAX_PROCESSES = 64;
export const PROTECTED_RECENT = 8;
/** The most a command may print in all, in bytes (the runtime's own `maxStreamedBytes`: 5 GiB): past it the command is stopped, its output is no longer taken, and the end says so. */
export const MAX_STREAMED = 5 * 1024 * 1024 * 1024;
export const STREAM_KILLED = "[streamed output exceeded 5GB, killed]";

export type Where = { kind: "here" } | { kind: "attached"; computer: string };

/** How a command ended. `code` is null when it has none (a signal, a stop, a lost link). */
export interface CommandEnd {
  code: number | null;
  why: "exited" | "timeout" | "stopped" | "lost" | "refused";
  /** A line the command's own output doesn't carry: what the sandbox or the link said about the end. */
  note?: string;
}

/** A started command, as the table drives it. */
export interface CommandHandle {
  /** Input for the command, in order; `eof` closes its input after `data`. Rejects, in one line, when it can't take any more. */
  input(data: string, eof: boolean, signal?: AbortSignal): Promise<void>;
  /** Ends the command (never throws). */
  stop(): void;
  /** Settles once, when the command has ended; never rejects. */
  done: Promise<CommandEnd>;
  /** Its own folder is read-only to it, known as it starts: why, in a sentence. */
  readOnlyFolder?: string;
}

/** What the table gives a starter: where output goes, and what ends the command from outside. */
export interface StartContext {
  onOutput(chunk: Uint8Array | string, stream: "stdout" | "stderr"): void;
  signal: AbortSignal;
}

/** Starts one command. Rejects (a refusal in one line) when it could not start at all. */
export type CommandStarter = (ctx: StartContext) => Promise<CommandHandle>;

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}
export const REAL_CLOCK: Clock = { now: () => Date.now(), sleep: (ms) => new Promise<void>((done) => setTimeout(done, ms)) };

/** A command as `moss-exec-tools.ts` drives it (the kit's task, when it takes over). */
export interface ShellCommand {
  readonly id: number;
  readonly session: string;
  readonly command: string;
  readonly where: Where;
  readonly running: boolean;
  readonly end: CommandEnd | undefined;
  /** The end was given to the model in an answer. */
  readonly endReported: boolean;
  reportEnd(): void;
  /** What the command printed since the last `take`, and how much of it was dropped before it could be read. */
  take(): Promise<{ text: string; dropped: number }>;
  /** Input; rejects in one line when the command can't take any. */
  write(data: string, eof: boolean, signal?: AbortSignal): Promise<void>;
  /** Ends the command. */
  stop(): void;
  /** Waits until the command ends, or `waitMs` pass, or `signal` aborts. */
  settle(o: { waitMs: number; signal: AbortSignal; clock: Clock }): Promise<void>;
}

/** A command the cap stopped to make room, for the line the call that caused it carries. */
export interface PrunedCommand {
  id: number;
  command: string;
}

/** The table `moss-exec-tools.ts` keeps its commands in. */
export interface ProcessTable {
  readonly clock: Clock;
  /** Starts `command` for `session`; when the session already holds `MAX_PROCESSES`, the one to go is removed first (`pruned`: those that were still running). */
  start(session: string, command: string, where: Where, starter: CommandStarter): { command: ShellCommand; pruned: PrunedCommand[] };
  /** The command with this id if it is `session`'s and still in the table (running, or ended with its end not yet reported). */
  get(session: string, id: number): ShellCommand | undefined;
  /** `session`'s running commands, oldest first. */
  running(session: string): ShellCommand[];
  /** How `id` ended, if it was one of `session`'s that ended and was reported. */
  ended(session: string, id: number): CommandEnd | undefined;
  /** `id`, if it was one of `session`'s that the cap stopped while it ran. */
  pruned(session: string, id: number): PrunedCommand | undefined;
  /** An ended command whose end was reported leaves the table. */
  retire(c: ShellCommand): void;
  /** Stops every command of `session`, here and where else they run, and waits (a little) for them to end. */
  closeSession(session: string, graceMs?: number): Promise<void>;
}

/** How long a read waits, at most, for the output file to hold every piece already fed to it (its writes are asynchronous). */
const FILE_CATCH_UP_MS = 2_000;

/** The size of `path`, or 0. Asynchronous, as is every read of a row's file: reading output back never holds the engine's main thread. */
async function sizeOf(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

/** The bytes of `path` from `from` to `to`. */
async function readRange(path: string, from: number, to: number): Promise<Uint8Array> {
  if (to <= from) return new Uint8Array(0);
  let file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    file = await open(path, "r");
    const buf = Buffer.alloc(to - from);
    const { bytesRead } = await file.read(buf, 0, buf.length, from);
    return buf.subarray(0, bytesRead);
  } catch {
    return new Uint8Array(0);
  } finally {
    await file?.close().catch(() => { /* closed */ });
  }
}

/** A read that starts inside a UTF-8 character (after a drop) starts at the next whole one. */
function fromWholeCharacter(bytes: Uint8Array): Uint8Array {
  let i = 0;
  while (i < bytes.length && i < 3 && (bytes[i]! & 0xc0) === 0x80) i++;
  return i === 0 ? bytes : bytes.subarray(i);
}

/** One command in the table: a row of its session's kit. */
export class TableCommand implements ShellCommand {
  readonly id: number;
  readonly session: string;
  readonly command: string;
  readonly where: Where;
  readonly startedAt: number;
  readonly #kit: ShellTasks;
  readonly #task: RemoteTask;
  /** Bytes handed to the row's output file, and the offset the next read starts at. */
  #fed = 0;
  #read = 0;
  #decoder = new TextDecoder();
  /** Settles once the file has been handed every piece so far. */
  #pending: Promise<void> = Promise.resolve();
  /** Settles once the row has ended and its file is closed. */
  #closed: Promise<void> | undefined;
  #handle: CommandHandle | undefined;
  #end: CommandEnd | undefined;
  #endReported = false;
  /** Whether the cap above stopped it. */
  #killed = false;
  readonly #stop = new AbortController();
  /** When the command was last used, as a count the table keeps (never a clock): the cap prunes the least recently used. */
  lastUsed: number;
  readonly #tick: () => number;
  /** Settles once the starter has answered (a handle, or a refusal that ended the command). */
  readonly started: Promise<void>;

  constructor(id: number, session: string, command: string, where: Where, starter: CommandStarter, clock: Clock, kit: ShellTasks, tick: () => number = () => 0) {
    this.#tick = tick;
    this.lastUsed = tick();
    this.id = id;
    this.session = session;
    this.command = command;
    this.where = where;
    this.startedAt = clock.now();
    this.#kit = kit;
    this.#task = kit.remote({ command, description: command, writeInput: (data, eof) => this.write(data, eof), stop: () => this.#halt() });
    this.started = starter({ onOutput: (chunk, stream) => this.#append(chunk, stream), signal: this.#stop.signal }).then(
      (handle) => {
        this.#handle = handle;
        void handle.done.then((end) => {
          const final = this.#killed ? { code: null, why: "stopped" as const, note: STREAM_KILLED } : end;
          this.#close(final);
          this.#end ??= final;
        });
      },
      (err: unknown) => {
        const refused: CommandEnd = { code: null, why: "refused", note: err instanceof Error ? err.message : String(err) };
        this.#close(refused);
        this.#end ??= refused;
      },
    );
  }

  /** The row's end, after every piece fed has been handed to its file (the kit closes the file at the end). */
  #close(end: CommandEnd): void {
    this.#closed = this.#pending.then(() => this.#task.end({ exit_code: end.code, ...(end.why === "timeout" ? { timed_out: true } : {}) }));
  }

  /** An ended command that left the table: its output file goes once the row has closed it. */
  release(): void {
    if (this.#closed === undefined) return;
    void this.#closed.then(() => rm(this.#task.output_file, { force: true })).catch(() => { /* removed with its session's folder */ });
  }

  #append(chunk: Uint8Array | string, stream: "stdout" | "stderr"): void {
    if (this.#killed) return;
    const bytes = typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.byteLength;
    if (bytes === 0) return;
    if (this.#fed + bytes > MAX_STREAMED) {
      // Nothing more is taken (so a command that floods can't fill the disk), and it is ended.
      this.#killed = true;
      queueMicrotask(() => this.stop());
      return;
    }
    this.#fed += bytes;
    const handed = this.#task.onOutput(chunk, stream);
    this.#pending = this.#pending.then(() => handed, () => handed);
  }

  /** The file's size once it holds every piece fed so far (or once a short wait for it runs out). */
  async #caughtUp(): Promise<number> {
    const until = Date.now() + FILE_CATCH_UP_MS;
    for (;;) {
      const size = await sizeOf(this.#task.output_file);
      if (size >= this.#fed || Date.now() >= until) return size;
      await new Promise<void>((done) => setTimeout(done, 5));
    }
  }

  get running(): boolean {
    return this.#end === undefined;
  }
  get end(): CommandEnd | undefined {
    return this.#end;
  }
  /** The row's id in the runtime's process table, and its output file. */
  get taskId(): string {
    return this.#task.task_id;
  }
  get outputFile(): string {
    return this.#task.output_file;
  }
  get endReported(): boolean {
    return this.#endReported;
  }
  reportEnd(): void {
    this.#endReported = true;
  }

  /** What the command printed since the last `take` (read back from its file), and how much of it was dropped before it could be read.
   *  When the command had ended as the read began, the read has all of its output. */
  async take(): Promise<{ text: string; dropped: number }> {
    this.lastUsed = this.#tick();
    const ended = this.#end !== undefined;
    const size = await this.#caughtUp();
    let from = this.#read;
    let dropped = 0;
    if (size - from > OUTPUT_KEEP) {
      dropped = size - OUTPUT_KEEP - from;
      from = size - OUTPUT_KEEP;
      this.#decoder = new TextDecoder();
    }
    const raw = await readRange(this.#task.output_file, from, size);
    this.#read = from + raw.byteLength;
    const bytes = dropped > 0 ? fromWholeCharacter(raw) : raw;
    let text = this.#decoder.decode(bytes, { stream: true });
    // At the end, a character cut between two reads is whatever the decoder still holds.
    if (ended) text += this.#decoder.decode();
    return { text, dropped };
  }

  /** Input to the command. Rejects in one line when it has ended, or can't take input. */
  async write(data: string, eof: boolean, signal?: AbortSignal): Promise<void> {
    this.lastUsed = this.#tick();
    await this.started;
    if (this.#handle === undefined || this.#end !== undefined) throw new Error("the command has ended or its input is closed; it takes no more input");
    await this.#handle.input(data, eof, signal);
  }

  /** Ends the command where it runs (an abort of its own signal first, which cancels it there). */
  #halt(): void {
    this.#stop.abort();
    this.#handle?.stop();
  }

  /** Ends the command, and its row in the kit. */
  stop(): void {
    this.#halt();
    this.#kit.stop(this.#task.task_id);
  }

  /** Waits until the command ends, or `waitMs` pass, or `signal` aborts: the answer is what it printed by then (Codex's rule: the wait is not cut short by a quiet command). */
  async settle(o: { waitMs: number; signal: AbortSignal; clock: Clock }): Promise<void> {
    const { clock } = o;
    this.lastUsed = this.#tick();
    const deadline = clock.now() + o.waitMs;
    await Promise.race([this.started, clock.sleep(o.waitMs)]);
    while (clock.now() < deadline && this.running && !o.signal.aborted) await clock.sleep(POLL_MS);
    await clock.sleep(0);
  }
}

/** Where the table's kits keep their output files: one folder a session under `root` (made when missing), removed when the session closes.
 *  `root` is an engine-owned folder no command may write; without it, a folder made in the OS's temp folder. */
export interface TablePlace {
  root?: string;
}

/** The table: every command of every session this engine started, `MAX_PROCESSES` a session at most, each session's in its own kit. */
export class CommandTable implements ProcessTable {
  readonly #byId = new Map<number, TableCommand>();
  /** Ids that ended and were reported, for the line a later write to one gets. */
  readonly #gone = new Map<number, { session: string; end: CommandEnd }>();
  /** Ids the cap stopped while they ran. */
  readonly #prunedRunning = new Map<number, { session: string; command: string }>();
  /** Each session's kit and its folder. */
  readonly #kits = new Map<string, { kit: ShellTasks; dir: string }>();
  readonly #place: TablePlace;
  #root: string | undefined;
  #next = 1;
  #uses = 0;
  readonly #clock: Clock;

  constructor(clock: Clock = REAL_CLOCK, place: TablePlace = {}) {
    this.#clock = clock;
    this.#place = place;
  }

  get clock(): Clock {
    return this.#clock;
  }

  /** The session's kit, made at its first command. */
  #kitOf(session: string): ShellTasks {
    const have = this.#kits.get(session);
    if (have !== undefined) return have.kit;
    // A new folder by an unguessable name; the kit makes it (and `root`, when missing), owner-only, as it starts.
    this.#root ??= this.#place.root ?? join(tmpdir(), `moss-exec-tasks-${randomUUID()}`);
    const dir = join(this.#root, `s-${randomUUID()}`);
    // Its own name in the runtime's table (never the bare session id, which a runtime session of the same id could hold), and a cap
    // above this table's own, which stops a command first and says so.
    const kit = createShellTasks({ cwd: dir, outputDir: dir, sessionId: `moss-exec:${session}:${randomUUID()}`, maxStreamedBytes: MAX_STREAMED + OUTPUT_KEEP });
    this.#kits.set(session, { kit, dir });
    return kit;
  }

  start(session: string, command: string, where: Where, starter: CommandStarter): { command: ShellCommand; pruned: PrunedCommand[] } {
    const pruned: PrunedCommand[] = [];
    const mine = (): TableCommand[] => [...this.#byId.values()].filter((c) => c.session === session);
    // Codex's rule: at the cap, the least recently used goes, an exited one before a running one, and never one of the 8 most recently used.
    while (mine().length >= MAX_PROCESSES) {
      const all = mine();
      const protectedIds = new Set([...all].sort((a, b) => b.lastUsed - a.lastUsed).slice(0, PROTECTED_RECENT).map((c) => c.id));
      const lru = [...all].sort((a, b) => a.lastUsed - b.lastUsed);
      const victim = lru.find((c) => !protectedIds.has(c.id) && !c.running) ?? lru.find((c) => !protectedIds.has(c.id));
      if (victim === undefined) break;
      const wasRunning = victim.running;
      victim.stop();
      this.#byId.delete(victim.id);
      if (wasRunning) {
        this.#prunedRunning.set(victim.id, { session, command: victim.command });
        pruned.push({ id: victim.id, command: victim.command });
      } else {
        this.#remember(victim);
        victim.release();
      }
    }
    const id = this.#next++;
    const c = new TableCommand(id, session, command, where, starter, this.#clock, this.#kitOf(session), () => ++this.#uses);
    this.#byId.set(id, c);
    return { command: c, pruned };
  }
  get(session: string, id: number): ShellCommand | undefined {
    const c = this.#byId.get(id);
    return c !== undefined && c.session === session ? c : undefined;
  }

  running(session: string): ShellCommand[] {
    return [...this.#byId.values()].filter((c) => c.session === session && c.running);
  }

  ended(session: string, id: number): CommandEnd | undefined {
    const g = this.#gone.get(id);
    return g !== undefined && g.session === session ? g.end : undefined;
  }

  pruned(session: string, id: number): PrunedCommand | undefined {
    const p = this.#prunedRunning.get(id);
    return p !== undefined && p.session === session ? { id, command: p.command } : undefined;
  }

  /** An ended command whose end was reported leaves the table (and is remembered, a short while, by id); its output file goes. */
  retire(c: ShellCommand): void {
    const row = this.#byId.get(c.id);
    if (c.running || row !== c) return;
    this.#byId.delete(c.id);
    this.#remember(c);
    row.release();
  }

  #remember(c: ShellCommand): void {
    this.#gone.set(c.id, { session: c.session, end: c.end ?? { code: null, why: "stopped" } });
    for (const old of [...this.#gone.keys()].slice(0, Math.max(0, this.#gone.size - 256))) this.#gone.delete(old);
    for (const old of [...this.#prunedRunning.keys()].slice(0, Math.max(0, this.#prunedRunning.size - 256))) this.#prunedRunning.delete(old);
  }

  /** Stops every command of `session`, here and where else they run, and waits (a little) for them to end; then its kit is let go and its folder removed. */
  async closeSession(session: string, graceMs = 3_000): Promise<void> {
    const mine = [...this.#byId.values()].filter((c) => c.session === session);
    for (const c of mine) c.stop();
    await Promise.race([Promise.all(mine.map((c) => c.started.then(() => c.settle({ waitMs: graceMs, signal: new AbortController().signal, clock: this.#clock })))), this.#clock.sleep(graceMs + 500)]);
    for (const c of mine) this.#byId.delete(c.id);
    const kit = this.#kits.get(session);
    if (kit === undefined) return;
    this.#kits.delete(session);
    kit.kit.dispose();
    await rm(kit.dir, { recursive: true, force: true }).catch(() => { /* left for the next engine start's sweep, or the OS's */ });
  }
}
