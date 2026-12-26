// Codex's waits and caps for the exec tools (codex-rs/core/src/unified_exec at f03392de): the bounds of each wait, no time limit, 64 commands a
// session with the least recently used going first, the lines the model reads when one is stopped, and the proof that the table behind the tools
// can be swapped (a second, kit-shaped table gives the same texts). A fake clock whose sleeps pass at once drives every wait.
import { describe, expect, test } from "bun:test";
import type { ExecSession } from "../../src/contracts/exec-tools";
import {
  CommandTable, createMossExecTools, execYieldMs, MAX_PROCESSES, NO_TIME_LIMIT_MS, runtimeLocalStarter, TTY_NOTE, writeYieldMs,
  type Clock, type CommandEnd, type CommandHandle, type CommandStarter, type LocalStarter, type ProcessTable, type PrunedCommand, type ShellCommand, type StartContext, type Where,
} from "../../src/exec-tools";
import { OUTPUT_KEEP } from "../../src/exec-tools/table";
import { runtimeCommandTimeoutMs } from "../../src/runtime-sdk/command-timeout";
import { setRuntimeVersionForTestsOnly } from "../../src/runtime-sdk/versions";

/** A clock whose sleeps pass at once and move it on: a wait of N ms is exactly N ms here. */
function fakeClock(): Clock & { t: number } {
  const c = { t: 0, now: () => c.t, sleep: async (ms: number) => { c.t += ms; } };
  return c;
}
const signal = () => new AbortController().signal;

/** A command the test controls: it prints and ends when told, and takes input into `inputs`. */
interface Fake { emit(text: string, stream?: "stdout" | "stderr"): void; end(code: number | null, why?: CommandEnd["why"]): void; inputs: Array<{ data: string; eof: boolean }>; stopped: boolean; started: boolean }
function fakeStarter(onStart?: (f: Fake) => void): { starter: CommandStarter; fake: Fake } {
  const fake: Fake = { emit: () => {}, end: () => {}, inputs: [], stopped: false, started: false };
  const starter: CommandStarter = async (ctx: StartContext) => {
    fake.started = true;
    fake.emit = (text, stream = "stdout") => ctx.onOutput(text, stream);
    let finish!: (e: CommandEnd) => void;
    const done = new Promise<CommandEnd>((r) => { finish = r; });
    fake.end = (code, why = "exited") => finish({ code, why });
    const handle: CommandHandle = { input: async (data, eof) => { fake.inputs.push({ data, eof }); }, stop: () => { fake.stopped = true; finish({ code: null, why: "stopped" }); }, done };
    onStart?.(fake);
    return handle;
  };
  return { starter, fake };
}

describe("the bounds of each wait", () => {
  test("exec_command: 10 s when none is named, never under 250 ms or over 30 s", () => {
    expect(execYieldMs(undefined, "linux")).toBe(10_000);
    expect(execYieldMs(100, "linux")).toBe(250);
    expect(execYieldMs(5_000, "linux")).toBe(5_000);
    expect(execYieldMs(99_999, "linux")).toBe(30_000);
    expect(execYieldMs(0, "darwin")).toBe(250);
  });

  test("exec_command on Windows: never under 10 s", () => {
    expect(execYieldMs(undefined, "win32")).toBe(10_000);
    expect(execYieldMs(1_000, "win32")).toBe(10_000);
    expect(execYieldMs(20_000, "win32")).toBe(20_000);
    expect(execYieldMs(99_999, "win32")).toBe(30_000);
  });

  test("write_stdin with input: 250 ms when none is named, 250 ms to 30 s", () => {
    expect(writeYieldMs(undefined, true)).toBe(250);
    expect(writeYieldMs(10, true)).toBe(250);
    expect(writeYieldMs(4_000, true)).toBe(4_000);
    expect(writeYieldMs(99_999, true)).toBe(30_000);
  });

  test("write_stdin with no input (a poll): 5 s to 300 s", () => {
    expect(writeYieldMs(undefined, false)).toBe(5_000);
    expect(writeYieldMs(1_000, false)).toBe(5_000);
    expect(writeYieldMs(20_000, false)).toBe(20_000);
    expect(writeYieldMs(999_999, false)).toBe(300_000);
  });

  test("the calls wait exactly those times when the command stays quiet", async () => {
    const clock = fakeClock();
    const quiet = fakeStarter();
    const t = createMossExecTools({ local: () => quiet.starter, clock, patch: { tempDir: () => "/tmp", home: "/tmp" } });
    const s: ExecSession = { id: "s1", folder: process.cwd() };
    const r = await t.exec_command(s, { cmd: "x" }, signal());
    expect(clock.t).toBe(10_000);
    expect(r.text).toContain("Wall time: 10.00 seconds");
    const id = Number(/session ID (\d+)/.exec(r.text)![1]);
    clock.t = 0;
    await t.write_stdin(s, { session_id: id, chars: "hi\n" }, signal());
    expect(clock.t).toBe(250);
    clock.t = 0;
    await t.write_stdin(s, { session_id: id }, signal());
    expect(clock.t).toBe(5_000);
    expect(quiet.fake.inputs).toEqual([{ data: "hi\n", eof: false }]);
  });

  test("an end of input with no characters waits as a poll does: a 1 s wait is raised to 5 s; a write of characters is not raised", async () => {
    const clock = fakeClock();
    const quiet = fakeStarter();
    const t = createMossExecTools({ local: () => quiet.starter, clock, patch: { tempDir: () => "/tmp", home: "/tmp" } });
    const s: ExecSession = { id: "s1", folder: process.cwd() };
    const r = await t.exec_command(s, { cmd: "x", yield_time_ms: 250 }, signal());
    const id = Number(/session ID (\d+)/.exec(r.text)![1]);
    clock.t = 0;
    await t.write_stdin(s, { session_id: id, chars: "line\n", yield_time_ms: 1_000 }, signal());
    expect(clock.t).toBe(1_000);
    clock.t = 0;
    await t.write_stdin(s, { session_id: id, chars: "last\n", eof: true, yield_time_ms: 1_000 }, signal());
    expect(clock.t).toBe(1_000);
    clock.t = 0;
    await t.write_stdin(s, { session_id: id, chars: "", eof: true, yield_time_ms: 1_000 }, signal());
    expect(clock.t).toBe(5_000);
    expect(quiet.fake.inputs).toEqual([{ data: "line\n", eof: false }, { data: "last\n", eof: true }, { data: "", eof: true }]);
  });

  test("the answer's output is 10,000 tokens at most when none is named; 1 MiB of a command's output is kept", async () => {
    const clock = fakeClock();
    const big = fakeStarter((f) => f.emit("x".repeat(OUTPUT_KEEP + 500_000)));
    const t = createMossExecTools({ local: () => big.starter, clock, patch: { tempDir: () => "/tmp", home: "/tmp" } });
    const s: ExecSession = { id: "s1", folder: process.cwd() };
    const r = await t.exec_command(s, { cmd: "flood", yield_time_ms: 250 }, signal());
    expect(r.text).toContain("(max_output_tokens is 10000)");
    expect(r.text).toContain("earlier characters of output were dropped");
    expect(r.text.length).toBeLessThan(50_000);
  });
});

describe("no time limit", () => {
  test("only the older sandbox still needs a long timer for zero", () => {
    expect(runtimeCommandTimeoutMs(0, "0.0.155")).toBe(2_147_483_647);
    expect(runtimeCommandTimeoutMs(0, "0.0.156")).toBe(0);
    for (const version of ["0.0.155", "0.0.156"]) expect(runtimeCommandTimeoutMs(42, version)).toBe(42);
  });

  test("a command goes on past the old four hours, and the sandbox gets the deadline its version understands", async () => {
    const clock = fakeClock();
    const long = fakeStarter();
    const t = createMossExecTools({ local: () => long.starter, clock, patch: { tempDir: () => "/tmp", home: "/tmp" } });
    const s: ExecSession = { id: "s1", folder: process.cwd() };
    const first = await t.exec_command(s, { cmd: "server", yield_time_ms: 250 }, signal());
    const id = Number(/session ID (\d+)/.exec(first.text)![1]);
    clock.t += 5 * 60 * 60 * 1000;
    const later = await t.write_stdin(s, { session_id: id }, signal());
    expect(later.text).toContain(`Process running with session ID ${id}`);
    expect(long.fake.stopped).toBe(false);

    let seen: { timeoutMs?: number; stdin?: boolean } | undefined;
    const entry = {
      linuxSandboxReady: () => true, sandboxUnavailableMessage: () => "", buildHostSandboxRunInputs: (i: object) => ({ ...i }), movedAsideNote: () => "",
      runCommand: (o: { timeoutMs?: number; stdin?: boolean; onSpawned?: (i: object) => void }) => { seen = o; o.onSpawned?.({ pid: 1 }); return new Promise(() => {}); },
    };
    const starter: LocalStarter = runtimeLocalStarter({ settings: () => ({}) as never, env: () => ({}), home: "/h", mossHome: "/m", entry: async () => entry as never });
    expect(NO_TIME_LIMIT_MS).toBe(0);
    try {
      for (const version of ["0.0.155", "0.0.156"]) {
        setRuntimeVersionForTestsOnly(version);
        await starter({ session: "s1", command: "x", cwd: "/w" })({ onOutput: () => {}, signal: signal() });
        expect(seen?.timeoutMs).toBe(version === "0.0.155" ? 2_147_483_647 : 0);
      }
    } finally { setRuntimeVersionForTestsOnly(undefined); }
    expect(seen?.stdin).toBe(true);
  });
});

describe("what a command's own sandbox on Linux keeps from it", () => {
  const run = async (report: object, cwd = "/w") => {
    let end!: (r: object) => void;
    const entry = {
      linuxSandboxReady: () => true, sandboxUnavailableMessage: () => "", buildHostSandboxRunInputs: (i: object) => ({ ...i }), movedAsideNote: () => "", notePath: (p: string) => p,
      notWritableLine: (r: string[]) => (r.length === 0 ? "" : `not writable: ${r.join(", ")}`), maskedForReadsLine: (w: { folder: string }[]) => (w.length === 0 ? "" : `hidden: ${w.map((x) => x.folder).join(", ")}`),
      runCommand: (o: { onSpawned?: (i: object) => void }) => { o.onSpawned?.({ pid: 1, startReport: report }); return new Promise((r) => { end = r; }); },
    };
    const handle = await runtimeLocalStarter({ settings: () => ({}) as never, env: () => ({}), home: "/h", mossHome: "/m", entry: async () => entry as never })({ session: "s1", command: "x", cwd })({ onOutput: () => {}, signal: signal() });
    end({ exitCode: 1, ...report });
    return { said: handle.readOnlyFolder, note: (await handle.done).note };
  };

  test("its own folder read-only: known as it starts, and said with its end as the session's Bash is told", async () => {
    expect(await run({ notWritable: ["/tmp", "/w"] })).toEqual({ said: "This folder is read-only to this command: its sandbox couldn't look through all of it for protected files.", note: "not writable: /tmp, /w" });
    expect(await run({ writeRootsLeftOut: [{ path: "/w", reason: "missing" }] })).toEqual({ said: "This folder is read-only to this command.", note: "[sandbox] left out of this command's writable folders (read-only to it): /w (missing)" });
  });

  test("another folder than its own: said with its end alone; nothing kept from it: nothing said", async () => {
    expect(await run({ notWritable: ["/tmp"], unfinishedReadWalks: [{ folder: "/tmp" }] }, "/tmp/w")).toEqual({ said: undefined, note: "not writable: /tmp\nhidden: /tmp" });
    expect(await run({})).toEqual({ said: undefined, note: undefined });
  });
});

describe("64 commands a session", () => {
  const where: Where = { kind: "here" };

  test("the cap is per session: a 65th command of one session stops one of its own, and another session is untouched", () => {
    const table = new CommandTable(fakeClock());
    const a = Array.from({ length: MAX_PROCESSES }, (_, i) => table.start("A", `a${i}`, where, fakeStarter().starter));
    const b = table.start("B", "b0", where, fakeStarter().starter);
    expect(table.running("A").length).toBe(MAX_PROCESSES);
    const over = table.start("A", "a-new", where, fakeStarter().starter);
    expect(over.pruned).toEqual([{ id: a[0]!.command.id, command: "a0" }]);
    expect(table.running("A").length).toBe(MAX_PROCESSES);
    expect(table.get("B", b.command.id)).toBeDefined();
    expect(table.start("B", "b1", where, fakeStarter().starter).pruned).toEqual([]);
  });

  test("an exited command goes before a running one, the least recently used first, and never one of the 8 most recently used", async () => {
    const table = new CommandTable(fakeClock());
    const made = Array.from({ length: MAX_PROCESSES }, (_, i) => {
      const f = fakeStarter();
      return { ...table.start("A", `c${i}`, where, f.starter), fake: f.fake };
    });
    await Promise.resolve();
    // c3 and c60 have exited; c60 is among the 8 most recently used, c3 is not.
    made[3]!.fake.end(0);
    made[60]!.fake.end(0);
    await new Promise((r) => setTimeout(r, 5));
    // Using c0 makes it recent: the least recently used one that is not protected is now c1, but an exited one goes first: c3.
    await made[0]!.command.take();
    const first = table.start("A", "n1", where, fakeStarter().starter);
    expect(first.pruned).toEqual([]);
    expect(table.get("A", made[3]!.command.id)).toBeUndefined();
    expect(table.get("A", made[60]!.command.id)).toBeDefined();
    // No exited one left that is not protected: the least recently used running one goes: c1 (c0 was used).
    const second = table.start("A", "n2", where, fakeStarter().starter);
    expect(second.pruned).toEqual([{ id: made[1]!.command.id, command: "c1" }]);
    expect(made[1]!.fake.stopped).toBe(true);
    expect(table.get("A", made[0]!.command.id)).toBeDefined();
  });

  test("the call that caused it tells the model which command was stopped, and a later write_stdin says the cap did it, not an end", async () => {
    const clock = fakeClock();
    const t = createMossExecTools({ local: () => fakeStarter().starter, clock, patch: { tempDir: () => "/tmp", home: "/tmp" } });
    const s: ExecSession = { id: "s1", folder: process.cwd() };
    const ids: number[] = [];
    for (let i = 0; i < MAX_PROCESSES; i++) {
      const r = await t.exec_command(s, { cmd: `job ${i}`, yield_time_ms: 250 }, signal());
      ids.push(Number(/session ID (\d+)/.exec(r.text)![1]));
    }
    const over = await t.exec_command(s, { cmd: "job last", yield_time_ms: 250 }, signal());
    expect(over.text).toContain(`session ${ids[0]} (job 0) was stopped: this session had ${MAX_PROCESSES} commands; the oldest unused one is stopped first`);
    const later = await t.write_stdin(s, { session_id: ids[0]!, chars: "x" }, signal());
    expect(later.isError).toBe(true);
    expect(later.text).toBe(`session ID ${ids[0]} (job 0) was stopped by the cap: this session had ${MAX_PROCESSES} commands; the oldest unused one is stopped first; start it again if you still need it`);
    expect(later.text).not.toContain("ended");
  });
});

describe("tty", () => {
  test("is one plain line that says what to do instead", async () => {
    const t = createMossExecTools({ local: () => fakeStarter().starter, clock: fakeClock(), patch: { tempDir: () => "/tmp", home: "/tmp" } });
    const r = await t.exec_command({ id: "s1", folder: process.cwd() }, { cmd: "x", tty: true, yield_time_ms: 250 }, signal());
    expect(r.text).toContain(TTY_NOTE);
    expect(TTY_NOTE).toContain("-y, --no-input, CI=1");
    expect(TTY_NOTE).toContain("write_stdin");
    expect(TTY_NOTE.includes("\n")).toBe(false);
  });
});

// A second table with other insides (its output a list of chunks in memory, read by offset) behind the same interface.
class KitCommand implements ShellCommand {
  readonly id: number;
  readonly session: string;
  readonly command: string;
  readonly where: Where;
  readonly #chunks: string[] = [];
  #offset = 0;
  #end: CommandEnd | undefined;
  #reported = false;
  #handle: CommandHandle | undefined;
  readonly #ready: Promise<void>;
  constructor(id: number, session: string, command: string, where: Where, starter: CommandStarter) {
    this.id = id; this.session = session; this.command = command; this.where = where;
    const abort = new AbortController();
    this.#ready = starter({ onOutput: (c) => { this.#chunks.push(typeof c === "string" ? c : new TextDecoder().decode(c)); }, signal: abort.signal }).then(
      (h) => { this.#handle = h; void h.done.then((e) => { this.#end ??= e; }); },
      (e: unknown) => { this.#end = { code: null, why: "refused", note: e instanceof Error ? e.message : String(e) }; },
    );
  }
  get running(): boolean { return this.#end === undefined; }
  get end(): CommandEnd | undefined { return this.#end; }
  get endReported(): boolean { return this.#reported; }
  reportEnd(): void { this.#reported = true; }
  async take(): Promise<{ text: string; dropped: number }> {
    const all = this.#chunks.join("");
    const text = all.slice(this.#offset);
    this.#offset = all.length;
    return { text, dropped: 0 };
  }
  async write(data: string, eof: boolean, signal?: AbortSignal): Promise<void> {
    await this.#ready;
    if (this.#handle === undefined || this.#end !== undefined) throw new Error("the command has ended or its input is closed; it takes no more input");
    await this.#handle.input(data, eof, signal);
  }
  stop(): void { this.#handle?.stop(); }
  async settle(o: { waitMs: number; signal: AbortSignal; clock: Clock }): Promise<void> {
    const until = o.clock.now() + o.waitMs;
    await Promise.race([this.#ready, o.clock.sleep(o.waitMs)]);
    while (o.clock.now() < until && this.running && !o.signal.aborted) await o.clock.sleep(20);
    await o.clock.sleep(0);
  }
}
class KitTable implements ProcessTable {
  readonly clock: Clock;
  readonly #tasks = new Map<number, KitCommand>();
  readonly #done = new Map<number, { session: string; end: CommandEnd }>();
  #next = 1;
  constructor(clock: Clock) { this.clock = clock; }
  start(session: string, command: string, where: Where, starter: CommandStarter): { command: ShellCommand; pruned: PrunedCommand[] } {
    const c = new KitCommand(this.#next++, session, command, where, starter);
    this.#tasks.set(c.id, c);
    return { command: c, pruned: [] };
  }
  get(session: string, id: number): ShellCommand | undefined { const c = this.#tasks.get(id); return c?.session === session ? c : undefined; }
  running(session: string): ShellCommand[] { return [...this.#tasks.values()].filter((c) => c.session === session && c.running); }
  ended(session: string, id: number): CommandEnd | undefined { const d = this.#done.get(id); return d?.session === session ? d.end : undefined; }
  pruned(): PrunedCommand | undefined { return undefined; }
  retire(c: ShellCommand): void { if (!c.running && this.#tasks.delete(c.id)) this.#done.set(c.id, { session: c.session, end: c.end! }); }
  async closeSession(session: string): Promise<void> { for (const c of this.running(session)) c.stop(); }
}

describe("the table behind the tools can be swapped", () => {
  async function scenes(makeTable: (clock: Clock) => ProcessTable | undefined): Promise<string[]> {
    const out: string[] = [];
    const clock = fakeClock();
    const mk = (starter: (run: { command: string }) => CommandStarter) => {
      const table = makeTable(clock);
      return createMossExecTools({ local: (run) => starter(run), clock, patch: { tempDir: () => "/tmp", home: "/tmp" }, ...(table === undefined ? {} : { table }) });
    };
    const s: ExecSession = { id: "s1", folder: process.cwd() };
    // 1. a command that ends inside its wait, and one that can't start
    const t = mk((run) => (run.command === "refuse" ? async () => { throw new Error("no sandbox here"); } : fakeStarter((f) => { f.emit("hello\n"); f.end(3); }).starter));
    out.push((await t.exec_command(s, { cmd: "quick", yield_time_ms: 300 }, signal())).text);
    out.push((await t.exec_command(s, { cmd: "refuse" }, signal())).text);
    // 2. a long one, continued, answered, ended, asked about once more
    const long = fakeStarter((f) => f.emit("listening\n"));
    const t2 = mk(() => long.starter);
    out.push((await t2.exec_command(s, { cmd: "serve", yield_time_ms: 1000 }, signal())).text);
    out.push((await t2.write_stdin(s, { session_id: 1, chars: "ping\n" }, signal())).text);
    long.fake.emit("pong\n");
    long.fake.end(0);
    out.push((await t2.write_stdin(s, { session_id: 1, yield_time_ms: 6000 }, signal())).text);
    out.push((await t2.write_stdin(s, { session_id: 1 }, signal())).text);
    out.push((await t2.write_stdin(s, { session_id: 7 }, signal())).text);
    // 3. an output cut
    const t3 = mk(() => fakeStarter((f) => { f.emit("y".repeat(5_000)); f.end(0); }).starter);
    out.push((await t3.exec_command(s, { cmd: "big", yield_time_ms: 250, max_output_tokens: 50 }, signal())).text);
    return out;
  }

  test("the same scenes over the ordinary table (the runtime's shell-task kit) and over another one give the same texts, word for word", async () => {
    const ordinary = await scenes(() => undefined);
    const other = await scenes((clock) => new KitTable(clock));
    expect(other).toEqual(ordinary);
    expect(ordinary.length).toBe(8);
  });

  test("the answers over the runtime's shell-task kit are the texts the table gave before it, word for word", async () => {
    const y100 = "y".repeat(100);
    expect(await scenes(() => undefined)).toEqual([
      "Wall time: 0.30 seconds\nProcess exited with code 3\nOutput:\nhello\n",
      "Wall time: 10.00 seconds\nThe command could not run: no sandbox here\nOutput:\n",
      "Wall time: 1.00 seconds\nProcess running with session ID 1\nOutput:\nlistening\n",
      "Wall time: 0.25 seconds\nProcess running with session ID 1\nOutput:\n",
      "Wall time: 6.00 seconds\nProcess exited with code 0\nOutput:\npong\n",
      "no command with session ID 1 is running (it ended); nothing is running",
      "no command with session ID 7 is running; nothing is running",
      `Wall time: 0.25 seconds\nProcess exited with code 0\nOutput:\n${y100}\n… 4800 characters cut from the middle (max_output_tokens is 50) …\n${y100}`,
    ]);
  });
});
