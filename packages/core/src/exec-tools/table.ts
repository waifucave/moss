// The process table: the commands a MOSS session's `exec_command` left running, by session id, with where each one runs, what it
// has printed, and how it ended. It holds no spawn logic: a command is STARTED by a `CommandStarter` (the fenced spawn here, the
// door on another computer) and the table only keeps it, feeds it, waits on it and stops it.
//
// THE ONE FILE THAT CHANGES AT 0.0.118/0.0.119: the agent runtime's shell-task kit (`createShellTasks`) is this table. `moss-exec-tools.ts` talks
// to it only through `ProcessTable` and `ShellCommand` below, so when the kit takes over, its answers are the same and no row changes
// (`exec-tools.test.ts` runs the same scenes over a second, kit-shaped table and compares the texts).
//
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
/** The most output text kept for one command (1 MiB); older text is dropped (and said) once past it. */
export const OUTPUT_KEEP = 1024 * 1024;
/** The most commands one session holds: past it the least recently used goes (exited ones first), never the 8 most recently used. */
export const MAX_PROCESSES = 64;
export const PROTECTED_RECENT = 8;
/** The most a command may print in all (the runtime's own `maxStreamedBytes`: 5 GiB): past it the command is stopped, its output is no longer taken, and the end says so. */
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
  take(): { text: string; dropped: number };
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

/** One command in the table. */
export class TableCommand implements ShellCommand {
  readonly id: number;
  readonly session: string;
  readonly command: string;
  readonly where: Where;
  readonly startedAt: number;
  #text = "";
  /** Characters dropped from the front of `#text` (kept apart so offsets stay the same for the readers). */
  #base = 0;
  #decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
  #handle: CommandHandle | undefined;
  #end: CommandEnd | undefined;
  /** Where the next read starts (what an earlier answer already gave). */
  #read = 0;
  #endReported = false;
  /** Characters printed in all, and whether the cap above stopped it. */
  #printed = 0;
  #killed = false;
  readonly #stop = new AbortController();
  /** When the command was last used, as a count the table keeps (never a clock): the cap prunes the least recently used. */
  lastUsed: number;
  readonly #tick: () => number;
  /** Settles once the starter has answered (a handle, or a refusal that ended the command). */
  readonly started: Promise<void>;

  constructor(id: number, session: string, command: string, where: Where, starter: CommandStarter, clock: Clock, tick: () => number = () => 0) {
    this.#tick = tick;
    this.lastUsed = tick();
    this.id = id;
    this.session = session;
    this.command = command;
    this.where = where;
    this.startedAt = clock.now();
    this.started = starter({ onOutput: (chunk, stream) => this.#append(chunk, stream), signal: this.#stop.signal }).then(
      (handle) => {
        this.#handle = handle;
        void handle.done.then((end) => { this.#flush(); this.#end ??= this.#killed ? { code: null, why: "stopped", note: STREAM_KILLED } : end; });
      },
      (err: unknown) => {
        this.#end ??= { code: null, why: "refused", note: err instanceof Error ? err.message : String(err) };
      },
    );
  }

  #append(chunk: Uint8Array | string, stream: "stdout" | "stderr"): void {
    if (this.#killed) return;
    const text = typeof chunk === "string" ? chunk : this.#decoders[stream].decode(chunk, { stream: true });
    if (text.length === 0) return;
    this.#printed += text.length;
    if (this.#printed > MAX_STREAMED) {
      // Nothing more is taken (so a command that floods can't fill this process), and it is ended.
      this.#killed = true;
      queueMicrotask(() => this.stop());
      return;
    }
    this.#text += text;
    if (this.#text.length > OUTPUT_KEEP) {
      const cut = this.#text.length - OUTPUT_KEEP;
      this.#text = this.#text.slice(cut);
      this.#base += cut;
    }
  }

  /** At the end, a character cut between two chunks is whatever the decoders still hold. */
  #flush(): void {
    for (const stream of ["stdout", "stderr"] as const) this.#append(this.#decoders[stream].decode(), stream);
  }

  get running(): boolean {
    return this.#end === undefined;
  }
  get end(): CommandEnd | undefined {
    return this.#end;
  }
  /** The total characters the command has printed (the offset the next chunk lands at). */
  get size(): number {
    return this.#base + this.#text.length;
  }
  get endReported(): boolean {
    return this.#endReported;
  }
  reportEnd(): void {
    this.#endReported = true;
  }

  /** What the command printed since the last `take`, and how much of it was dropped before it could be read. */
  take(): { text: string; dropped: number } {
    this.lastUsed = this.#tick();
    const from = Math.max(this.#read, this.#base);
    const dropped = from - this.#read;
    const text = this.#text.slice(from - this.#base);
    this.#read = this.size;
    return { text, dropped };
  }

  /** Input to the command. Rejects in one line when it has ended, or can't take input. */
  async write(data: string, eof: boolean, signal?: AbortSignal): Promise<void> {
    this.lastUsed = this.#tick();
    await this.started;
    if (this.#handle === undefined || this.#end !== undefined) throw new Error("the command has ended or its input is closed; it takes no more input");
    await this.#handle.input(data, eof, signal);
  }

  /** Ends the command (an abort of its own signal first, which cancels it where it runs). */
  stop(): void {
    this.#stop.abort();
    this.#handle?.stop();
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

/** The table: every command of every session this engine started, `MAX_PROCESSES` a session at most. */
export class CommandTable implements ProcessTable {
  readonly #byId = new Map<number, TableCommand>();
  /** Ids that ended and were reported, for the line a later write to one gets. */
  readonly #gone = new Map<number, { session: string; end: CommandEnd }>();
  /** Ids the cap stopped while they ran. */
  readonly #prunedRunning = new Map<number, { session: string; command: string }>();
  #next = 1;
  #uses = 0;
  readonly #clock: Clock;

  constructor(clock: Clock = REAL_CLOCK) {
    this.#clock = clock;
  }

  get clock(): Clock {
    return this.#clock;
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
      }
    }
    const id = this.#next++;
    const c = new TableCommand(id, session, command, where, starter, this.#clock, () => ++this.#uses);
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

  /** An ended command whose end was reported leaves the table (and is remembered, a short while, by id). */
  retire(c: ShellCommand): void {
    if (c.running || this.#byId.get(c.id) !== c) return;
    this.#byId.delete(c.id);
    this.#remember(c);
  }

  #remember(c: ShellCommand): void {
    this.#gone.set(c.id, { session: c.session, end: c.end ?? { code: null, why: "stopped" } });
    for (const old of [...this.#gone.keys()].slice(0, Math.max(0, this.#gone.size - 256))) this.#gone.delete(old);
    for (const old of [...this.#prunedRunning.keys()].slice(0, Math.max(0, this.#prunedRunning.size - 256))) this.#prunedRunning.delete(old);
  }

  /** Stops every command of `session`, here and where else they run, and waits (a little) for them to end. */
  async closeSession(session: string, graceMs = 3_000): Promise<void> {
    const mine = [...this.#byId.values()].filter((c) => c.session === session);
    for (const c of mine) c.stop();
    await Promise.race([Promise.all(mine.map((c) => c.started.then(() => c.settle({ waitMs: graceMs, signal: new AbortController().signal, clock: this.#clock })))), this.#clock.sleep(graceMs + 500)]);
    for (const c of mine) this.#byId.delete(c.id);
  }
}
