// Input to a command running on another computer (`tool.run` with `stdin: true`, then `tool.input`): the holder's side
// (`ToolInput` and the fenced run's stdin), the link's (who may send, what an older holder says, a lost link), and the
// caller's (pieces in order, one sink for the output). Ordinary rows on the fake link; the commands are `cat` and `sh`,
// so POSIX only (the Windows spawn is the same `runCommand`, which the fenced-executor rows cover with a recording spawner).
import { afterEach, describe, expect, test } from "bun:test";
import { realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LINK_FEATURE_KEPT_COMMANDS, TOOL_INPUT_MAX_BYTES } from "@waifucave/moss-protocol";
import { ContractError } from "../../src/contracts/common";
import { RUN_AS_USER } from "../../src/fence/spawn";
import type { ToolExecutor } from "../../src/tree/service";
import { TOOL_INPUT_CLOSED, ToolInput } from "../../src/tree/tool-input";
import { Cluster, type ClusterOptions, until } from "./cluster-support";

const posix = process.platform !== "win32";
const test_ = posix ? test : test.skip;
const refusal = async (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as { code?: string; message?: string });

describe("the command's stdin, held open for input", () => {
  const run = (command: string, input: ToolInput, seen: string[], timeoutMs = 15_000) => RUN_AS_USER.run({
    command, cwd: realpathSync(tmpdir()), env: { PATH: process.env.PATH ?? "" }, timeoutMs, stdinPort: input, who: { caller: { kind: "session", sessionId: "tool-input-test", sessionKind: "coding" } },
    onOutput: (t) => seen.push(t),
  });

  test_("input reaches a running cat and its output streams back; eof ends it", async () => {
    const input = new ToolInput();
    const seen: string[] = [];
    const ended = run("cat", input, seen);
    await input.write(Buffer.from("hello\n"));
    await until(() => seen.join("").includes("hello"), 5000, "cat's output");
    input.eof();
    const r = await ended;
    expect(r).toMatchObject({ kind: "exited", code: 0 });
  });

  test_("answering a prompt: a script that reads a line and prints it", async () => {
    const input = new ToolInput();
    const seen: string[] = [];
    const ended = run('printf "name? "; read n; echo "hi $n"', input, seen);
    await until(() => seen.join("").includes("name?"), 5000, "the prompt");
    await input.write(Buffer.from("ada\n"));
    expect(await ended).toMatchObject({ kind: "exited", code: 0, stdout: "name? hi ada\n" });
  });

  test_("input written before the command attached its stdin is kept and delivered in order", async () => {
    const input = new ToolInput();
    await input.write(Buffer.from("one\n"));
    await input.write(Buffer.from("two\n"));
    input.eof();
    const r = await run("cat", input, []);
    expect(r).toMatchObject({ kind: "exited", code: 0, stdout: "one\ntwo\n" });
  });

  test_("input after eof, and input to a command that has ended, are refused with one line", async () => {
    const input = new ToolInput();
    const ended = run("cat", input, []);
    input.eof();
    expect((await refusal(input.write(Buffer.from("late"))))?.message).toBe(TOOL_INPUT_CLOSED);
    await ended;
    const done = new ToolInput();
    const finished = run("true", done, []);
    await finished;
    done.ended();
    expect((await refusal(done.write(Buffer.from("x"))))?.message).toBe(TOOL_INPUT_CLOSED);
  });
});

/** A plain shell that keeps stdin open for the call's port (the daemon's executor does the same through `runCommand`). */
function stdinExecutor(seen: { stdin: boolean[]; background: boolean[]; aborted: string[] }): ToolExecutor {
  return {
    async run(_tool, input, ctx) {
      const { command, timeoutMs } = input as { command: string; timeoutMs?: number };
      seen.stdin.push(ctx.stdin !== undefined);
      seen.background.push(ctx.background === true);
      const r = await RUN_AS_USER.run({
        command, cwd: ctx.cwd, env: { PATH: process.env.PATH ?? "" }, timeoutMs: timeoutMs ?? (ctx.background ? 0 : 60_000), signal: ctx.signal, who: { caller: ctx.as },
        ...(ctx.stdin === undefined ? {} : { stdinPort: ctx.stdin }),
        onOutput: (t, s) => ctx.output(t, s),
      });
      if (ctx.signal.aborted) seen.aborted.push(ctx.callId);
      if (r.kind === "refused") return { output: { error: r.reason }, isError: true };
      return { output: { stdout: r.stdout, stderr: r.stderr, code: r.kind === "exited" ? r.code : null, aborted: ctx.signal.aborted, timedOut: r.kind === "timeout" }, isError: false };
    },
  };
}

let cluster: Cluster;
afterEach(() => cluster?.close());

async function two(o: { features?: readonly string[]; keptTimes?: ClusterOptions["keptTimes"] } = {}) {
  const seen = { stdin: [] as boolean[], background: [] as boolean[], aborted: [] as string[] };
  cluster = new Cluster(o.features === undefined ? {} : { features: o.features });
  const times = o.keptTimes === undefined ? {} : { keptTimes: o.keptTimes };
  const studio = await cluster.add("Studio", times);
  const laptop = await cluster.add("Laptop1", { ...times, executor: () => stdinExecutor(seen) });
  for (const n of ["Studio", "Laptop1"]) await cluster.get(n).node.registry.setLevel(n, "automatic", { via: "terminal" });
  await cluster.join();
  return { studio, laptop, seen };
}

const ctxOf = (callId: string, over: Record<string, unknown> = {}) => ({ session: "s_alpha", sessionKind: "bot" as const, callId, cwd: "home/Studio", ...over });
const lines = (chunks: string[]) => chunks.join("");

describe("input across the link", () => {
  test_("input reaches a running cat on the other environment, its output streams to the sink, and eof ends it", async () => {
    const { studio, laptop } = await two();
    const sink: string[] = [];
    const run = studio.node.tools.run("Bash", { command: "cd home/Laptop1 && cat" }, ctxOf("c1", { stdin: true, onOutput: (c: string) => sink.push(c) }));
    await until(() => laptop.node.service.counts.running === 1, 5000, "cat to start on Laptop1");
    await studio.node.tools.input("s_alpha", "c1", "hello\n");
    await until(() => lines(sink).includes("hello"), 5000, "the echo to come back");
    await studio.node.tools.input("s_alpha", "c1", "", true);
    const r = await run;
    expect((r.output as { code: number }).code).toBe(0);
    expect(lines(sink)).toBe("hello\n");
  });

  test_("a script that reads a line answers across the link", async () => {
    const { studio, laptop } = await two();
    const sink: string[] = [];
    const run = studio.node.tools.run("Bash", { command: 'cd home/Laptop1 && printf "name? "; read n; echo "hi $n"' }, ctxOf("c2", { stdin: true, onOutput: (c: string) => sink.push(c) }));
    await until(() => lines(sink).includes("name?"), 5000, "the prompt");
    await studio.node.tools.input("s_alpha", "c2", "ada\n");
    const r = await run;
    expect((r.output as { stdout: string }).stdout).toBe("name? hi ada\n");
    expect(laptop.node.service.counts.running).toBe(0);
  });

  test_("a write larger than one message goes in several, in order", async () => {
    const { studio, laptop } = await two();
    const run = studio.node.tools.run("Bash", { command: "cd home/Laptop1 && wc -c" }, ctxOf("c3", { stdin: true }));
    await until(() => laptop.node.service.counts.running === 1, 5000, "wc to start on Laptop1");
    const size = TOOL_INPUT_MAX_BYTES * 2 + 123;
    await studio.node.tools.input("s_alpha", "c3", new Uint8Array(size).fill(97), true);
    const r = await run;
    expect(Number((r.output as { stdout: string }).stdout.trim())).toBe(size);
  });

  test_("input for another session's call, and for an unknown call, is refused in one line; so is input after eof", async () => {
    const { studio } = await two();
    const run = studio.node.tools.run("Bash", { command: "cd home/Laptop1 && cat" }, ctxOf("c4", { stdin: true }));
    await until(() => cluster.get("Laptop1").node.service.counts.running === 1, 5000, "cat to start");
    expect((await refusal(studio.node.tools.input("s_beta", "c4", "x")))?.message).toBe(TOOL_INPUT_CLOSED);
    expect((await refusal(studio.node.tools.input("s_alpha", "nope", "x")))?.message).toBe(TOOL_INPUT_CLOSED);
    await studio.node.tools.input("s_alpha", "c4", "", true);
    await run;
    expect((await refusal(studio.node.tools.input("s_alpha", "c4", "x")))?.message).toBe(TOOL_INPUT_CLOSED);
  });

  test_("the holder refuses input from another environment for the same call id, and another session's, on its own", async () => {
    cluster = new Cluster();
    const studio = await cluster.add("Studio");
    const laptop = await cluster.add("Laptop1", { executor: () => stdinExecutor({ stdin: [], background: [], aborted: [] }) });
    const third = await cluster.add("Desk1");
    for (const n of ["Studio", "Laptop1", "Desk1"]) await cluster.get(n).node.registry.setLevel(n, "automatic", { via: "terminal" });
    await cluster.join();
    const run = studio.node.tools.run("Bash", { command: "cd home/Laptop1 && cat" }, ctxOf("c5", { stdin: true }));
    await until(() => laptop.node.service.counts.running === 1, 5000, "cat to start");
    const data = Buffer.from("x").toString("base64");
    const fromThird = await cluster.net.endpoint(third.device).connect(laptop.device);
    expect((await refusal(fromThird.request("tool.input", { session: "s_alpha", callId: "c5", data })))?.message).toBe(TOOL_INPUT_CLOSED);
    const fromStudio = await cluster.net.endpoint(studio.device).connect(laptop.device);
    expect((await refusal(fromStudio.request("tool.input", { session: "s_beta", callId: "c5", data })))?.message).toBe(TOOL_INPUT_CLOSED);
    await studio.node.tools.input("s_alpha", "c5", "", true);
    await run;
  });

  test_("a command started without stdin takes no input, and its executor is given no port", async () => {
    const { studio, seen } = await two();
    const run = studio.node.tools.run("Bash", { command: "cd home/Laptop1 && sleep 0.3 && echo done" }, ctxOf("c6"));
    expect((await refusal(studio.node.tools.input("s_alpha", "c6", "x")))?.message).toBe(TOOL_INPUT_CLOSED);
    const r = await run;
    expect((r.output as { stdout: string }).stdout).toBe("done\n");
    expect(seen.stdin).toEqual([false]);
  });

  test_("an older holder (no tool.input) is answered with the one line to update", async () => {
    const { studio, laptop } = await two();
    cluster.net.endpoint(laptop.device).handle("tool.input", () => { throw new ContractError("not_found", "d_Laptop1 serves no `tool.input`"); });
    const run = studio.node.tools.run("Bash", { command: "cd home/Laptop1 && cat" }, ctxOf("c7", { stdin: true }));
    await until(() => laptop.node.service.counts.running === 1, 5000, "cat to start");
    const e = await refusal(studio.node.tools.input("s_alpha", "c7", "x"));
    expect(e?.message).toBe("Laptop1's MOSS needs an update for input to a running command");
    await cluster.net.endpoint(studio.device).connect(laptop.device).then((l) => l.request("tool.cancel", { callId: "c7", session: "s_alpha" }));
    await run;
  });

  test_("a background command's explicit deadline crosses the link without an older-holder warning", async () => {
    const { studio } = await two();
    const r = await studio.node.tools.run("Bash", { command: "cd home/Laptop1 && sleep 3", timeout: 50 }, ctxOf("timed", { background: true }));
    expect(r.output).toMatchObject({ timedOut: true, aborted: false });
    expect(r.output).not.toHaveProperty("note");
  });

  test_("a background run reaches the executor flagged, and its output streams to the sink", async () => {
    const { studio, seen } = await two();
    const sink: string[] = [];
    const r = await studio.node.tools.run("Bash", { command: "cd home/Laptop1 && echo bg" }, ctxOf("c8", { background: true, onOutput: (c: string) => sink.push(c) }));
    expect((r.output as { stdout: string }).stdout).toBe("bg\n");
    expect(seen.background).toEqual([true]);
    expect(lines(sink)).toBe("bg\n");
  });
});

describe("a link that is lost", () => {
  test_("the holder ends the command when the link to its caller drops, and nothing is left running", async () => {
    const { studio, laptop, seen } = await two();
    const run = studio.node.tools.run("Bash", { command: "cd home/Laptop1 && sleep 30" }, ctxOf("c9", { stdin: true }));
    await until(() => laptop.node.service.counts.running === 1, 5000, "the command to start");
    cluster.net.partition(studio.device);
    await until(() => laptop.node.service.counts.running === 0, 8000, "the holder to end the command");
    expect(seen.aborted).toEqual(["c9"]);
    await run;
  });

  test_("the caller ends the call in one line when the link is lost, for a command that kept its input open", async () => {
    const { studio, laptop } = await two();
    const run = studio.node.tools.run("Bash", { command: "cd home/Laptop1 && sleep 30" }, ctxOf("c10", { stdin: true }));
    await until(() => laptop.node.service.counts.running === 1, 5000, "the command to start");
    cluster.net.partition(laptop.device);
    const r = await run;
    expect((r.output as { message: string }).message).toBe("the link to Laptop1 was lost; its command was stopped there");
  });

  // Both on a MOSS that keeps a background command (`tree/kept-commands.ts`).
  const kept = (keptTimes?: ClusterOptions["keptTimes"]) => two({ features: [LINK_FEATURE_KEPT_COMMANDS], ...(keptTimes === undefined ? {} : { keptTimes }) });
  const cut = "[MOSS: the link to Laptop1 was lost; the command goes on there]";
  const printed = (sink: string[]) => lines(sink).replace(`\n${cut}\n`, "");

  test_("a background command goes on while the link is down; what it printed and its end arrive once when it is back", async () => {
    const { studio, laptop, seen } = await kept();
    const sink: string[] = [];
    let ends = 0;
    const run = studio.node.tools.run("Bash", { command: "cd home/Laptop1 && echo one; while [ ! -f go ]; do sleep 0.05; done; echo two; exit 3" }, ctxOf("k1", { background: true, onOutput: (c: string) => sink.push(c) }));
    void run.then(() => { ends++; });
    await until(() => lines(sink).includes("one"), 5000, "the first line");
    cluster.net.partition(laptop.device);
    await until(() => lines(sink).includes(cut), 5000, "the word that the link was lost");
    writeFileSync(join(laptop.home, "go"), "");
    await until(() => laptop.node.service.counts.running === 0, 5000, "the command to end there");
    expect(ends).toBe(0);
    cluster.net.heal(laptop.device);
    expect((await run).output).toMatchObject({ code: 3, stdout: "one\ntwo\n" });
    expect(printed(sink)).toBe("one\ntwo\n");
    expect([ends, seen.aborted]).toEqual([1, []]);
  });

  test_("one that still runs when the link is back takes input and goes on to its end", async () => {
    const { studio, laptop } = await kept();
    const sink: string[] = [];
    const run = studio.node.tools.run("Bash", { command: 'cd home/Laptop1 && echo ready; read n; echo "hi $n"' }, ctxOf("k2", { stdin: true, background: true, onOutput: (c: string) => sink.push(c) }));
    await until(() => lines(sink).includes("ready"), 5000, "the command to start");
    cluster.net.partition(laptop.device);
    await until(() => lines(sink).includes(cut), 5000, "the word that the link was lost");
    cluster.net.heal(laptop.device);
    await studio.node.tools.input("s_alpha", "k2", "ada\n");
    expect((await run).output).toMatchObject({ code: 0 });
    expect(printed(sink)).toBe("ready\nhi ada\n");
  });

  test_("a stop while the link is down answers at once, and ends the command when it is back", async () => {
    const { studio, laptop, seen } = await kept();
    const stop = new AbortController();
    const run = studio.node.tools.run("Bash", { command: "cd home/Laptop1 && sleep 30" }, ctxOf("k3", { background: true, signal: stop.signal }));
    await until(() => laptop.node.service.counts.running === 1, 5000, "the command to start");
    cluster.net.partition(laptop.device);
    await Bun.sleep(50);
    stop.abort();
    expect((await run).output).toMatchObject({ aborted: true, note: "Laptop1 is out of reach now: the command is stopped there as soon as it is back" });
    expect(laptop.node.service.counts.running).toBe(1);
    cluster.net.heal(laptop.device);
    await until(() => laptop.node.service.counts.running === 0, 5000, "the command to be stopped");
    expect(seen.aborted).toEqual(["k3"]);
  });

  test_("a stop after the link came back ends it there, and the call says it was stopped", async () => {
    const { studio, laptop, seen } = await kept();
    const stop = new AbortController();
    const sink: string[] = [];
    const run = studio.node.tools.run("Bash", { command: "cd home/Laptop1 && echo up; sleep 30" }, ctxOf("k4", { background: true, signal: stop.signal, onOutput: (c: string) => sink.push(c) }));
    await until(() => lines(sink).includes("up"), 5000, "the command to start");
    cluster.net.partition(laptop.device);
    await Bun.sleep(50);
    cluster.net.heal(laptop.device);
    await Bun.sleep(100);
    stop.abort();
    expect((await run).output).toMatchObject({ aborted: true });
    expect(seen.aborted).toEqual(["k4"]);
  });

  test_("an environment that never comes back is said so, once the wait for it is over", async () => {
    const { studio, laptop } = await kept({ followAwayMs: 300 });
    const run = studio.node.tools.run("Bash", { command: "cd home/Laptop1 && sleep 30" }, ctxOf("k5", { background: true }));
    await until(() => laptop.node.service.counts.running === 1, 5000, "the command to start");
    cluster.net.partition(laptop.device);
    const r = await run;
    expect(r).toMatchObject({ isError: true });
    expect((r.output as { message: string }).message).toBe("Laptop1 has been out of reach for 1 hour. The command may still run there; how it ended can't be said");
  });

  test_("a command whose caller never reads on is ended, whether that is away or back", async () => {
    const { studio, laptop, seen } = await kept({ awayMs: 200, backMs: 200, followAwayMs: 1 });
    const run = (id: string) => studio.node.tools.run("Bash", { command: "cd home/Laptop1 && sleep 30" }, ctxOf(id, { background: true }));
    const first = run("k6");
    await until(() => laptop.node.service.counts.running === 1, 5000, "the command to start");
    cluster.net.partition(laptop.device);
    await first;
    await until(() => laptop.node.service.counts.running === 0, 5000, "the command to be ended");
    // (Ended is when it is stopped; its own answer comes once its shell is gone.)
    await until(() => seen.aborted.length > 0, 5000, "the command's shell to be gone");
    expect(seen.aborted).toEqual(["k6"]);
  });

  test_("a command that was asked with no background still ends with the link", async () => {
    const { studio, laptop, seen } = await kept();
    const run = studio.node.tools.run("Bash", { command: "cd home/Laptop1 && sleep 30" }, ctxOf("k7"));
    await until(() => laptop.node.service.counts.running === 1, 5000, "the command to start");
    cluster.net.partition(laptop.device);
    await run;
    await until(() => laptop.node.service.counts.running === 0, 5000, "the command to be ended");
    expect(seen.aborted).toEqual(["k7"]);
  });

  test_("only the environment and the session that started it read on in it", async () => {
    const { studio, laptop } = await kept();
    const run = studio.node.tools.run("Bash", { command: "cd home/Laptop1 && cat" }, ctxOf("k8", { stdin: true, background: true }));
    await until(() => laptop.node.service.counts.running === 1, 5000, "the command to start");
    const link = await cluster.net.endpoint(studio.device).connect(laptop.device);
    expect(await link.request("tool.follow", { session: "s_beta", callId: "k8", next: 0 })).toEqual({ known: false });
    await studio.node.tools.input("s_alpha", "k8", "", true);
    await run;
  });
});
