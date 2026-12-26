// Short labels for a session's work (`work-labels.ts`): which lines get one, on whose model, how many requests, and where they are kept.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionTask, SessionView } from "@waifucave/moss-protocol";
import type { SessionRecord } from "../../contracts/session-host";
import { FRESH_MS, HOURLY, HOURLY_ALL, labelOf, rawOf, SENT_CHARS, WorkLabels, type WorkRef } from "../work-labels";

const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

const LONG = "cd packages/shop && bun install --frozen-lockfile && bun test src/orders --timeout 20000";
const NOW = 10 * 60 * 60_000;
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };

function world(o: { home?: string; view?: Partial<SessionView>; outside?: boolean; light?: false; writes?: (text: string) => string | Promise<string> } = {}) {
  const home = o.home ?? mkdtempSync(join(tmpdir(), "moss-labels-"));
  if (o.home === undefined) homes.push(home);
  const records: SessionRecord[] = [], tasks: SessionTask[] = [], asked: { model: string | undefined; content: string }[] = [], said: string[] = [];
  const clock = { now: NOW };
  const view = (id: string) => ({ id, kind: "coding", computer: "Studio", status: "prompting", startedAt: 0, updatedAt: 0, model: "openai/gpt-6", ...o.view }) as SessionView;
  const labels = new WorkLabels({
    home, view, history: (_, { afterSeq, limit }) => records.filter((r) => r.seq > afterSeq).slice(0, limit), length: () => records.length,
    tasks: async () => tasks, modelOf: (v) => (o.outside ? undefined : { model: v.model }),
    light: (model) => (o.light === false ? undefined : { write: async (_i, content) => { asked.push({ model, content }); return (o.writes ?? (() => "Run the order tests"))(content); } }),
    now: () => clock.now, warn: (l) => said.push(l),
  });
  return {
    home, labels, asked, said, clock, tasks,
    call(id: string, args: object, name = "Bash", age = 0) { records.push({ seq: records.length, ts: clock.now - age, type: "driver", event: { type: "tool_call", callId: id, name, argsJson: JSON.stringify(args) } } as never); },
    task(id: string, title: string, more: Partial<SessionTask> = {}) { tasks.push({ id, kind: "command", title, state: "running", startedAt: clock.now, failed: 0, canStop: true, ...more }); },
    /** Asks as a window does: a start, and once more when it is made. */
    async get(of: WorkRef[], id = "s_code") { const first = await labels.of(id, of, true); await flush(); return { first, labels: (await labels.of(id, of)).labels }; },
  };
}

describe("a session's labels", () => {
  test("a long command with no words of its agent's gets one: asked for once, on the session's own model, and the answer never waits", async () => {
    const w = world();
    w.call("c1", { command: LONG });
    expect(await w.labels.of("s_code", ["call:c1"])).toEqual({ labels: [], making: [] });
    expect(w.asked).toEqual([]);
    const got = await w.get(["call:c1"]);
    expect(got).toEqual({ first: { labels: [], making: ["call:c1"] }, labels: [{ of: "call:c1", label: "Run the order tests" }] });
    await w.get(["call:c1"]);
    expect(w.asked).toEqual([{ model: "openai/gpt-6", content: `TEXT\n${LONG}` }]);
  });

  test("a background command and an agent get one from their titles; short words, a described command, a file, another session and an unknown id get none", async () => {
    const w = world();
    w.task("t1", LONG);
    w.task("t2", "Go through every page of the shop and list the pictures that are too large", { kind: "agent" });
    w.task("t3", "Watch the build");
    w.task("t4", `${LONG} again`, { kind: "session", session: "s_two" });
    w.call("c1", { command: LONG, description: "Run the tests" });
    w.call("c2", { command: "git status" });
    w.call("c3", { file_path: `/${"deep/".repeat(20)}a.ts` }, "Read");
    const got = await w.get(["task:t1", "task:t2", "task:t3", "task:t4", "call:c1", "call:c2", "call:c3", "call:nope"]);
    expect(got.labels.map((l) => l.of)).toEqual(["task:t1", "task:t2"]);
    expect(w.asked.length).toBe(2);
  });

  test("none for an outside agent's session, without a light model of the session's provider, or for a bot: nothing is sent", async () => {
    for (const w of [world({ outside: true }), world({ light: false }), world({ view: { kind: "bot" } })]) {
      w.call("c1", { command: LONG });
      expect((await w.get(["call:c1"])).first).toEqual({ labels: [], making: [] });
      expect(w.asked).toEqual([]);
    }
  });

  test("work of long ago isn't paid for, but a task that still runs is", async () => {
    const w = world();
    w.call("c1", { command: LONG }, "Bash", FRESH_MS + 1);
    w.task("t1", LONG, { startedAt: NOW - 5 * FRESH_MS });
    w.task("t2", `${LONG} --watch`, { startedAt: NOW - 5 * FRESH_MS, state: "done" });
    expect((await w.get(["call:c1", "task:t1", "task:t2"])).labels.map((l) => l.of)).toEqual(["task:t1"]);
  });

  test("the same command again is no new request, and one that failed isn't tried again", async () => {
    const w = world();
    w.call("c1", { command: LONG });
    w.call("c2", { command: LONG });
    w.task("t1", LONG);
    expect((await w.get(["call:c1", "call:c2", "task:t1"])).labels.length).toBe(3);
    expect(w.asked.length).toBe(1);
    const bad = world({ writes: () => { throw new Error("busy"); } });
    bad.call("c1", { command: LONG });
    for (let i = 0; i < 3; i++) expect((await bad.get(["call:c1"])).labels).toEqual([]);
    expect([bad.asked.length, bad.said.length]).toEqual([1, 1]);
  });

  test("one request at a time", async () => {
    let now = 0, most = 0;
    const w = world({ writes: async () => { most = Math.max(most, ++now); await new Promise((r) => setImmediate(r)); now--; return "Run it"; } });
    const of = Array.from({ length: 5 }, (_, i) => { w.call(`c${i}`, { command: `${LONG} ${i}` }); return `call:c${i}` as const; });
    expect((await w.get(of)).labels.length).toBe(5);
    expect(most).toBe(1);
  });

  test("an hour of a hundred raw commands makes no more than the ceiling, in one session and in all of them; the next hour has room again", async () => {
    const w = world();
    const hour = async (session: string, from: number) => { for (let i = 0; i < 100; i++) { w.clock.now += 20_000; w.call(`${session}${from + i}`, { command: `${LONG} ${session} ${from + i}` }); await w.get([`call:${session}${from + i}`], session); } };
    await hour("s_a", 0);
    expect(w.asked.length).toBe(HOURLY);
    w.clock.now += 60 * 60_000;
    await hour("s_a", 100);
    expect(w.asked.length).toBe(2 * HOURLY);
    w.clock.now += 60 * 60_000;
    const before = w.asked.length;
    for (const s of ["s_b", "s_c", "s_d", "s_e"]) for (let i = 0; i < 30; i++) { w.call(`${s}${i}`, { command: `${LONG} ${s} ${i}` }); await w.get([`call:${s}${i}`], s); }
    expect(w.asked.length - before).toBe(HOURLY_ALL);
  });

  test("a step's is kept with the session, so a new engine has it with no request; a task's ends with the engine, as the task does; a private chat's are written nowhere", async () => {
    const w = world();
    w.call("c1", { command: LONG });
    w.task("t1", `${LONG} --watch`);
    expect((await w.get(["task:t1", "call:c1"])).labels.length).toBe(2);
    const again = world({ home: w.home });
    expect((await again.labels.of("s_code", ["call:c1", "task:t1"])).labels).toEqual([{ of: "call:c1", label: "Run the order tests" }]);
    expect(again.asked).toEqual([]);
    const own = world({ view: { private: true } });
    own.call("c1", { command: LONG });
    expect((await own.get(["call:c1"])).labels.length).toBe(1);
    expect(existsSync(join(own.home, "diffs", "s_code"))).toBe(false);
  });

  test("only the start of a long text is sent, and only a few plain words come back", async () => {
    const w = world();
    w.call("c1", { prompt: "Look at the shop. ".repeat(500) }, "Agent");
    await w.get(["call:c1"]);
    expect(w.asked[0]!.content.length).toBeLessThanOrEqual(SENT_CHARS + 5);
    expect(['"Run the tests."', "Run the tests\nIt runs them", "", "This command first changes the folder and then runs"].map(labelOf)).toEqual(["Run the tests", "Run the tests", undefined, undefined]);
    expect([rawOf("mcp__moss__Bash", JSON.stringify({ command: LONG })), rawOf("Bash", "{\"comm"), rawOf("Grep", JSON.stringify({ pattern: LONG }))]).toEqual([LONG, undefined, undefined]);
  });
});
