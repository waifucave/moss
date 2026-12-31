// A session's background command and watch on another environment (`src/tree/far-commands.ts`): two environments on the fake link, the real door
// and tree, a plain shell, and a host that keeps what it was told.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LINK_FEATURE_KEPT_COMMANDS } from "@waifucave/moss-protocol";
import { FarCommands } from "../../src/tree/far-commands";
import type { DeliveredInput } from "../../src/contracts/session-host";
import { Cluster, until } from "./cluster-support";

const test_ = process.platform === "win32" ? test.skip : test;
let cluster: Cluster | undefined;
let all: FarCommands[] = [];
afterEach(async () => {
  for (const f of all.splice(0)) f.close();
  await cluster?.close();
  cluster = undefined;
});

const SESSION = "c_far";
type Task = { id: string; stop?: () => unknown; note?: () => string | undefined; read?: () => string | undefined; ended?: { failed: boolean; killed: boolean } };

async function world() {
  cluster = new Cluster({ features: [LINK_FEATURE_KEPT_COMMANDS] });
  const studio = await cluster.add("Studio"), laptop = await cluster.add("Laptop1");
  for (const c of [studio, laptop]) await c.node.registry.setLevel(c.name, "automatic", { via: "terminal" });
  await cluster.join();
  const told: DeliveredInput[] = [], tasks = new Map<string, Task>();
  let act = true;
  const changes = new Set<() => void>(), views = new Set<(v: { id: string; status: string }) => void>();
  const host = {
    get: (id: string) => (id === SESSION ? { id, kind: "coding", status: "idle" } : undefined),
    deliver: async (_id: string, input: DeliveredInput) => { told.push(input); return { disposition: "turn", seq: told.length }; },
    taskStarted: (_s: string, id: string, info: Task) => { tasks.set(id, { ...info, id }); },
    taskEnded: (_s: string, id: string, failed: boolean, killed: boolean) => { tasks.get(id)!.ended = { failed, killed }; },
    watch: (fn: (v: { id: string; status: string }) => void) => { views.add(fn); return () => views.delete(fn); },
  };
  const file = join(studio.mossHome, "far-commands.json");
  const make = () => {
    const f = new FarCommands({ file, now: () => Date.now(), firstMs: 150, host: () => host as never, tools: () => studio.node.tools, gate: () => ({ mayAct: () => act, watch: (fn) => { changes.add(fn); return () => changes.delete(fn); } }) });
    all.push(f);
    return f;
  };
  const far = make();
  let n = 0;
  const start = (tool: "Bash" | "Monitor", input: Record<string, unknown>, by = far) => {
    const callId = `call-${++n}`;
    return by.start({
      session: SESSION, callId, device: laptop.device, computer: "Laptop1", tool, input,
      run: async (i, onOutput, signal) => {
        const r = await studio.node.tools.run("Bash", i, { session: SESSION, sessionKind: "coding", callId, cwd: "home/Laptop1", attached: true, background: true, onOutput, signal });
        return { kind: "answered", text: "", isError: r.isError, raw: r.output };
      },
    }, new AbortController().signal);
  };
  const kept = () => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { commands: unknown[] }).commands.length : 0);
  return { studio, laptop, told, tasks, far, make, start, kept, only: () => [...tasks.values()][0]!, go: () => writeFileSync(join(laptop.home, "go"), ""), pause: () => { act = false; for (const fn of changes) fn(); }, view: (status: string) => { for (const fn of views) fn({ id: SESSION, status }); } };
}
const WAITS = "echo one; while [ ! -f go ]; do sleep 0.05; done; echo two; exit 3";

describe("a background command on another environment", () => {
  test_("the call answers at once; its end arrives once, with what it printed", async () => {
    const w = await world();
    const said = await w.start("Bash", { command: WAITS, description: "Build it" });
    expect(said).toEqual({ text: `Runs in the background on Laptop1 as task ${w.only().id}. You'll be told when it ends, with the last of what it printed; don't wait for it. TaskStop with that id ends it.`, isError: false });
    expect([w.only().note?.(), w.only().read?.(), w.kept()]).toEqual(["On Laptop1", "one\n", 1]);
    w.go();
    await until(() => w.told.length > 0, 5000, "its end");
    expect(w.told).toMatchObject([{ from: "task", task: w.only().id, status: "failed", text: 'The command "Build it" on Laptop1 ended with exit code 3.\nIts output:\none\ntwo' }]);
    expect([w.only().ended, w.kept()]).toEqual([{ failed: true, killed: false }, 0]);
  });

  test_("one that ends right away is the call's own answer", async () => {
    const w = await world();
    expect(await w.start("Bash", { command: "echo quick" })).toEqual({ text: 'The command "echo quick" on Laptop1 ended with exit code 0.\nIts output:\nquick', isError: false });
    expect([w.tasks.size, w.told.length]).toEqual([0, 0]);
  });

  test_("a lost link ends nothing: it is said to go on there, and its end arrives once when the link is back", async () => {
    const w = await world();
    await w.start("Bash", { command: WAITS });
    cluster!.net.partition(w.laptop.device);
    await until(() => w.only().note?.() === "Laptop1 can't be reached now; it goes on there", 5000, "the task's note");
    w.go();
    await until(() => w.laptop.node.service.counts.running === 0, 5000, "its end there");
    expect(w.told).toEqual([]);
    cluster!.net.heal(w.laptop.device);
    await until(() => w.told.length > 0, 5000, "its end here");
    await Bun.sleep(100);
    expect(w.told).toHaveLength(1);
    expect(w.told[0]).toMatchObject({ status: "failed", text: expect.stringContaining("ended with exit code 3") });
  });

  test_("a restart of the engine here reads on in it", async () => {
    const w = await world();
    await w.start("Bash", { command: WAITS });
    w.far.close();
    const next = w.make();
    next.restore();
    w.go();
    await until(() => w.told.length > 0, 5000, "its end");
    expect(w.told).toMatchObject([{ status: "failed", text: expect.stringContaining("one\ntwo") }]);
    expect(w.kept()).toBe(0);
  });

  test_("the person's stop ends it there and is told; the agent's ends it and says no more", async () => {
    const w = await world();
    await w.start("Bash", { command: "sleep 30" });
    await w.only().stop!();
    await until(() => w.told.length > 0, 5000, "the word of the stop");
    expect(w.told).toMatchObject([{ status: "stopped", text: 'The command "sleep 30" on Laptop1 was stopped by the person.' }]);
    await w.start("Bash", { command: "sleep 31" });
    const id = [...w.tasks.keys()][1]!;
    expect(w.far.stopFor("c_other", id)).toBeNull();
    expect(w.far.stopFor(SESSION, id)).toEqual({ text: `Stopped ${id} on Laptop1.`, isError: false });
    await until(() => w.laptop.node.service.counts.running === 0 && w.kept() === 0, 5000, "its end there");
    expect(w.told).toHaveLength(1);
  });

  test_("the pause ends it, and so does the end of its session, which is told nothing", async () => {
    const w = await world();
    await w.start("Bash", { command: "sleep 30" });
    w.view("stopped");
    await until(() => w.laptop.node.service.counts.running === 0 && w.kept() === 0, 5000, "its end with the session");
    expect(w.told).toEqual([]);
    await w.start("Bash", { command: "sleep 31" });
    w.pause();
    await until(() => w.told.length > 0, 5000, "its end with the pause");
    expect(w.told).toMatchObject([{ status: "stopped", text: 'The command "sleep 31" on Laptop1 was stopped with the pause.' }]);
  });
});

describe("a watch on another environment", () => {
  test_("each line arrives as an event, over a lost link too, and its end once", async () => {
    const w = await world();
    expect((await w.start("Monitor", { command: WAITS, description: "The log", persistent: true })).text).toStartWith("Watching on Laptop1 as task far-");
    await until(() => w.told.length === 1, 5000, "the first line");
    expect(w.told[0]).toMatchObject({ from: "task", status: "event", text: "one" });
    cluster!.net.partition(w.laptop.device);
    w.go();
    await until(() => w.laptop.node.service.counts.running === 0, 5000, "its end there");
    cluster!.net.heal(w.laptop.device);
    await until(() => w.told.length === 3, 8000, "the second line and the end");
    expect(w.told.slice(1)).toMatchObject([{ status: "event", text: "two" }, { status: "failed", text: 'The watch "The log" on Laptop1 ended with exit code 3.' }]);
  });
});
