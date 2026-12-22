// The process table's commands are rows of the agent runtime's shell-task kit (`createShellTasks`, `remote()`): each session's output files
// are under the table's own folder, an answer's output is read back from its row's file, and closing the session lets its kit go and
// removes its folder. The waits and the texts are MOSS's (exec-tools-bounds.test.ts).
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandTable, type Clock, type CommandEnd, type CommandHandle, type CommandStarter } from "../../src/exec-tools";
import type { TableCommand } from "../../src/exec-tools/table";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const newRoot = (): string => { const r = mkdtempSync(join(tmpdir(), "kit-table-")); roots.push(r); return join(r, "tasks"); };

/** A clock whose sleeps pass at once. */
const fakeClock = (): Clock => { let t = 0; return { now: () => t, sleep: async (ms: number) => { t += ms; } }; };
const signal = () => new AbortController().signal;

/** A command the test drives: `emit` prints, `end` ends it; `stopped` once the table stops it. */
function fake(): { starter: CommandStarter; emit(c: string | Uint8Array): void; end(code: number): void; stopped: () => boolean } {
  let out: (c: string | Uint8Array) => void = () => {};
  let finish: (e: CommandEnd) => void = () => {};
  let stopped = false;
  const starter: CommandStarter = async (ctx) => {
    out = (c) => ctx.onOutput(c, "stdout");
    const done = new Promise<CommandEnd>((r) => { finish = r; });
    const handle: CommandHandle = { input: async () => {}, stop: () => { stopped = true; finish({ code: null, why: "stopped" }); }, done };
    return handle;
  };
  return { starter, emit: (c) => out(c), end: (code) => finish({ code, why: "exited" }), stopped: () => stopped };
}

describe("the table over the runtime's shell-task kit", () => {
  test("a command's output is in its kit row's file under the table's folder, and an answer reads it back from there", async () => {
    const root = newRoot();
    const table = new CommandTable(fakeClock(), { root });
    const f = fake();
    const { command } = table.start("s1", "echo hi", { kind: "here" }, f.starter);
    const row = command as TableCommand;
    await row.started;
    f.emit("hello\n");
    f.emit(new TextEncoder().encode("world\n"));
    expect(row.taskId.length).toBeGreaterThan(0);
    expect(row.outputFile.startsWith(root)).toBe(true);
    expect(await command.take()).toEqual({ text: "hello\nworld\n", dropped: 0 });
    expect(readFileSync(row.outputFile, "utf8")).toBe("hello\nworld\n");
    f.emit("more\n");
    expect(await command.take()).toEqual({ text: "more\n", dropped: 0 });
  });

  test("a character cut between two pieces of output comes out whole", async () => {
    const table = new CommandTable(fakeClock(), { root: newRoot() });
    const f = fake();
    const { command } = table.start("s1", "x", { kind: "here" }, f.starter);
    await (command as TableCommand).started;
    const bytes = new TextEncoder().encode("é!");
    f.emit(bytes.subarray(0, 1));
    expect((await command.take()).text).toBe("");
    f.emit(bytes.subarray(1));
    expect((await command.take()).text).toBe("é!");
  });

  test("an ended command's answer has all of its output", async () => {
    const table = new CommandTable(fakeClock(), { root: newRoot() });
    const f = fake();
    const { command } = table.start("s1", "x", { kind: "here" }, f.starter);
    await (command as TableCommand).started;
    f.emit("a".repeat(200_000));
    f.emit("end\n");
    f.end(0);
    await command.settle({ waitMs: 1_000, signal: signal(), clock: table.clock });
    expect(command.end).toEqual({ code: 0, why: "exited" });
    const { text } = await command.take();
    expect(text.length).toBe(200_004);
    expect(text.endsWith("end\n")).toBe(true);
  });

  test("an ended command whose end was told leaves the table, and its output file goes", async () => {
    const table = new CommandTable(fakeClock(), { root: newRoot() });
    const f = fake();
    const { command } = table.start("s1", "x", { kind: "here" }, f.starter);
    await (command as TableCommand).started;
    const file = (command as TableCommand).outputFile;
    f.emit("done\n");
    f.end(0);
    await command.settle({ waitMs: 1_000, signal: signal(), clock: table.clock });
    expect((await command.take()).text).toBe("done\n");
    command.reportEnd();
    table.retire(command);
    expect(table.get("s1", command.id)).toBeUndefined();
    expect(table.ended("s1", command.id)).toEqual({ code: 0, why: "exited" });
    for (let i = 0; i < 100 && existsSync(file); i++) await Bun.sleep(10);
    expect(existsSync(file)).toBe(false);
  });

  test("closing the session stops its commands through the kit and removes its folder", async () => {
    const root = newRoot();
    const table = new CommandTable(fakeClock(), { root });
    const f = fake();
    const { command } = table.start("s1", "serve", { kind: "here" }, f.starter);
    await (command as TableCommand).started;
    const file = (command as TableCommand).outputFile;
    expect(existsSync(file)).toBe(true);
    await table.closeSession("s1", 50);
    expect(f.stopped()).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(table.running("s1")).toEqual([]);
  });

  test("each session has its own folder; one session's close leaves the other's", async () => {
    const table = new CommandTable(fakeClock(), { root: newRoot() });
    const a = fake();
    const b = fake();
    const ca = table.start("A", "a", { kind: "here" }, a.starter).command as TableCommand;
    const cb = table.start("B", "b", { kind: "here" }, b.starter).command as TableCommand;
    await Promise.all([ca.started, cb.started]);
    expect(join(ca.outputFile, "..", "..")).not.toBe(join(cb.outputFile, "..", ".."));
    await table.closeSession("A", 50);
    expect(existsSync(cb.outputFile)).toBe(true);
    expect(b.stopped()).toBe(false);
  });
});
