// "Many agents" of a coding session (the owner's word, 2026-12-24): what decides before each of them starts, the card the person gets, and
// what the session shows while they work. What starts them is the runtime's; here it is a made-up one that asks as the real one does.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options } from "@waifucave/clover-agent-sdk";
import { botQuestions } from "../../bots/questions";
import { FakeClock } from "../../contracts/fakes/clock";
import { FakeFence } from "../../contracts/fakes/fence";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { DurableSessionHost } from "../../sessions/durable-host";
import { fullestWindow, MANY_ASK_AFTER, MANY_TOKENS, ManyAgents, manyQuestion, planSourceOf, type ManyAsk, type ManyAgentStart } from "../many-agents";
import { MossCodeBackend, type MossCodeDeps } from "../moss-code/backend";
import { sessionWork } from "../../sessions/work/rpc";
import { waitFor } from "./world";

const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-many-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const MODEL = "winter-test/calls";
const agent = (more: Partial<ManyAgentStart> = {}): ManyAgentStart => ({ agentId: "a1", taskId: "run", runId: "wf_1", workflow: "texts", label: "one", started: 0, running: 0, ...more });
const alive = new AbortController().signal;

describe("what decides before each agent starts", () => {
  const deciding = (o: { percent?: () => number | undefined; says?: (about: ManyAsk) => boolean | Promise<boolean> } = {}) => {
    const asked: ManyAsk[] = [];
    return { asked, many: new ManyAgents({ planPercent: async () => o.percent?.(), ask: async (about) => { asked.push(about); return await (o.says?.(about) ?? true); } }) };
  };

  test("the first 100 start unasked; then the person is asked once for that task, and a task of its own counts for itself", async () => {
    const { asked, many } = deciding();
    for (const started of [0, 1, MANY_ASK_AFTER - 1, MANY_ASK_AFTER, MANY_ASK_AFTER + 1, 500]) expect(await many.may(agent({ started }), alive)).toBe("start");
    expect(asked).toEqual([{ why: "count", started: 100 }]);
    await many.may(agent({ runId: "wf_2", started: 100 }), alive);
    expect(asked).toHaveLength(2);
  });

  test("at 90% of the plan's window no new one starts by itself; go on holds for the rest of that task", async () => {
    let percent = 89.9;
    const { asked, many } = deciding({ percent: () => percent });
    expect(await many.may(agent(), alive)).toBe("start");
    percent = 90;
    expect(await many.may(agent({ started: 1 }), alive)).toBe("start");
    percent = 97;
    expect(await many.may(agent({ started: 2 }), alive)).toBe("start");
    expect(asked).toEqual([{ why: "plan", percent: 90 }]);
  });

  test("where no plan is read the tokens of the task count, from where the session stood, and again after as many more", async () => {
    const { asked, many } = deciding();
    const at = (spentTokens: number) => many.may(agent({ spentTokens }), alive);
    for (const spent of [900, 900 + MANY_TOKENS - 1, 900 + MANY_TOKENS, 900 + MANY_TOKENS + 10, 900 + 2 * MANY_TOKENS]) expect(await at(spent)).toBe("start");
    expect(asked).toEqual([{ why: "tokens", tokens: MANY_TOKENS }, { why: "tokens", tokens: 2 * MANY_TOKENS }]);
    // With a plan it is the plan's window that counts, whatever was used.
    const planned = deciding({ percent: () => 10 });
    await planned.many.may(agent({ spentTokens: 0 }), alive);
    expect([await planned.many.may(agent({ spentTokens: 10 * MANY_TOKENS }), alive), planned.asked]).toEqual(["start", []]);
  });

  test("Stop, a question that couldn't be asked and a task that ended meanwhile are all a stop; a plan that can't be read is no plan", async () => {
    expect(await deciding({ says: () => false }).many.may(agent({ started: 100 }), alive)).toBe("stop");
    expect(await deciding({ says: () => Promise.reject(new Error("no card")) }).many.may(agent({ started: 100 }), alive)).toBe("stop");
    expect(await deciding().many.may(agent({ started: 100 }), AbortSignal.abort())).toBe("stop");
    const many = new ManyAgents({ planPercent: () => Promise.reject(new Error("its program is gone")), ask: async () => false });
    expect(await many.may(agent(), alive)).toBe("start");
  });

  test("a plan's fullest window counts, never one of a single model or an old reading; only a model on a plan has one", () => {
    const w = (usedPercent: number, more: object = {}) => ({ usedPercent, stale: false, ...more });
    expect(fullestWindow([w(40), w(71), w(99, { scope: "a model" }), w(95, { stale: true })])).toBe(71);
    expect(fullestWindow([w(95, { stale: true })])).toBeUndefined();
    expect([planSourceOf("codex-oauth/gpt-6"), planSourceOf("openai/gpt-6"), planSourceOf(MODEL)]).toEqual(["codex", undefined, undefined]);
  });
});

/** A runtime that keeps the options it was opened with and says the frames it is given. */
function kept(): { query: MossCodeDeps["query"]; options(): Options & { workflowAgents?: { atOnce?: number; onStart?: (a: ManyAgentStart, o: { signal: AbortSignal }) => Promise<string> } }; say(frame: object): void } {
  let options: Options | undefined, next: ((f: object) => void) | undefined;
  const waiting: object[] = [];
  return {
    options: () => options as never,
    say: (frame) => { if (next !== undefined) { const n = next; next = undefined; n(frame); } else waiting.push(frame); },
    query: ((args: { prompt: AsyncIterable<string>; options: Options }) => {
      options = args.options;
      async function* run() {
        yield { type: "system", subtype: "init", model: MODEL, permissionMode: "default" };
        // It ends with its session's messages, as the real one does.
        const over = (async () => { for await (const _ of args.prompt) { /* idle */ } return undefined; })();
        for (;;) {
          const frame = waiting.shift() ?? await Promise.race([over, new Promise<object>((n) => { next = n; })]);
          if (frame === undefined) return;
          yield frame;
        }
      }
      return Object.assign(run(), { interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, supportedModels: async () => [], stopTask: async () => {} });
    }) as unknown as MossCodeDeps["query"],
  };
}
const frame = (subtype: string, task: string, more: object = {}) => ({ type: "system", subtype, task_id: task, uuid: `${task}-${subtype}`, session_id: "x", ...more });

describe("a session with many agents on", () => {
  const session = async (o: { many?: true; percent?: number; limit?: number } = { many: true }) => {
    const host = new DurableSessionHost({ home: mkdtempSync(join(root, "home-")), clock: new FakeClock() });
    host.open({ id: "s_code", kind: "coding", computer: "Studio", backend: "moss-code" }, new FakeSessionDriver());
    const questions = botQuestions({ host });
    const rt = kept();
    const backend = new MossCodeBackend({
      clock: { now: () => Date.now() } as never, defaultModel: () => MODEL, sandboxReady: () => true, pause: { mayAct: () => true },
      baseOptions: (x) => ({ model: x.model, cwd: x.cwd, env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin" }, settingSources: [] }) as Options,
      query: rt.query, questions: (id, inner) => questions.canUseTool(id, inner),
      helperLimit: () => o.limit ?? 60,
      many: { atOnce: () => 7, planPercent: async () => o.percent },
      tasks: { started: (s, t, info) => host.taskStarted(s, t, info), ended: (s, t, failed) => host.taskEnded(s, t, failed), used: (s, t, n) => host.tasks.used(s, t, n), gone: (s) => host.tasksGone(s) },
    });
    const fence = new FakeFence({ home: root, mossHome: join(root, ".moss") });
    const s = await backend.start({ sessionId: "s_code", root, bridge: { name: "moss_testbridge", command: "x", args: [], env: {}, tools: [] }, fence: fence.policy(), ...(o.many === true ? { manyAgents: true } : {}), inProcessBridge: { type: "sdk", name: "moss_testbridge", instance: { listTools: () => [], callTool: async () => { throw new Error("no tool"); } } } } as never);
    await waitFor(() => rt.options(), "the runtime's options");
    return { host, questions, rt, s };
  };

  test("the agent has the tool, the number at once and the word about it; without the switch none of that", async () => {
    const on = await session(), off = await session({});
    const tools = (x: typeof on) => x.rt.options().tools as string[];
    try {
      expect([tools(on).includes("Workflow"), on.rt.options().workflowAgents?.atOnce]).toEqual([true, 7]);
      expect(JSON.stringify(on.rt.options().systemPrompt)).toContain("up to 7 at once");
      expect([tools(off).includes("Workflow"), off.rt.options().workflowAgents]).toEqual([false, undefined]);
      expect(JSON.stringify(off.rt.options().systemPrompt ?? "")).not.toContain("Many agents");
    } finally { await on.s.stop(); await off.s.stop(); }
  });

  test("the question is a card in the session; Go on starts the agent, Stop and a skip don't", async () => {
    const { host, questions, rt, s } = await session({ many: true, percent: 93 });
    try {
      const ask = manyQuestion({ why: "plan", percent: 93 }).questions[0]!;
      const card = () => host.openQuestions("s_code")[0];
      for (const [answer, says] of [[{ [ask.question]: "Go on" }, "start"], [{ [ask.question]: "Stop" }, "stop"], [{ [ask.question]: "only two more" }, "stop"]] as const) {
        const may = rt.options().workflowAgents!.onStart!(agent({ runId: `wf_${says}_${Object.values(answer)[0]}` }), { signal: alive });
        await waitFor(card, "the card");
        expect((card()!.questions[0] as typeof ask).options.map((o) => o.label)).toEqual(["Go on", "Stop"]);
        expect(s.waitingOnUser()).toBe(true);
        expect(questions.answer("s_code", card()!.callId, answer, "user")).toEqual({ ok: true });
        expect(await may).toBe(says);
        expect([host.openQuestions("s_code"), s.waitingOnUser()]).toEqual([[], false]);
      }
    } finally { await s.stop(); }
  });

  test("a full pool shows the next agent waiting until the first ends, without a stop or a notice", async () => {
    const { host, rt, s } = await session({ many: true, limit: 1 });
    const start = (agentId: string, signal = alive) => rt.options().workflowAgents!.onStart!(agent({ agentId, label: agentId }), { signal });
    const work = sessionWork({ view: (x) => host.get(x), localFolder: () => ({ reason: "not looked at" }), host: host as never }).handlers as never as Record<string, (p: unknown, ctx: unknown) => Promise<unknown>>;
    const rows = () => work["session.tasks"]!({ id: "s_code" }, { caller: { kind: "user", client: "app" } });
    try {
      rt.say(frame("task_started", "run", { task_type: "local_workflow", tool_use_id: "call", description: "texts" }));
      expect(await start("a1")).toBe("start");
      rt.say(frame("task_started", "a1", { task_type: "local_agent", tool_use_id: "a1", workflow_task_id: "run" }));
      const second = start("a2");
      await waitFor(() => host.tasks.list("s_code").find(t => t.many)?.waiting?.(), "the second agent in line");
      expect(await rows()).toMatchObject({ running: 1, tasks: expect.arrayContaining([expect.objectContaining({ of: "run", title: "Waiting for a place · a2", canStop: false })]) });
      rt.say(frame("task_notification", "a1", { status: "completed" }));
      expect(await second).toBe("start");
      rt.say(frame("task_started", "a2", { task_type: "local_agent", tool_use_id: "a2", workflow_task_id: "run" }));
      const stop = new AbortController();
      const last = start("a3", stop.signal);
      await waitFor(() => host.tasks.list("s_code").find(t => t.many)?.waiting?.(), "the third agent in line");
      stop.abort();
      expect(await last).toBe("stop");
      expect(host.tasks.list("s_code").find(t => t.many)?.waiting?.()).toBeUndefined();
      await host.settled("s_code");
      expect(host.history("s_code").some(r => r.type === "driver" && r.event.type === "agent_notice")).toBe(false);
    } finally { await s.stop(); }
  });

  test("closing a session answers a pending start even when the workflow signal is still live", async () => {
    const { host, rt, s } = await session({ many: true, limit: 1 });
    const start = (agentId: string) => rt.options().workflowAgents!.onStart!(agent({ agentId }), { signal: alive });
    try {
      rt.say(frame("task_started", "run", { task_type: "local_workflow", tool_use_id: "call", description: "texts" }));
      expect(await start("a1")).toBe("start");
      const next = start("a2");
      await waitFor(() => host.tasks.list("s_code").find(t => t.many)?.waiting?.(), "the second agent in line");
      await s.stop();
      expect(await next).toBe("stop");
      expect(alive.aborted).toBe(false);
    } finally { await host.close(); }
  });

  test("the view counts them while they run, each is a task that names the whole, and they wake the session as one", async () => {
    const { host, rt, s } = await session();
    try {
      rt.say(frame("task_started", "run", { task_type: "local_workflow", tool_use_id: "toolu_1", description: "texts", is_backgrounded: true }));
      for (const id of ["a1", "a2", "a3"]) rt.say(frame("task_started", id, { task_type: "local_agent", tool_use_id: id, workflow_task_id: "run", description: `Read ${id}` }));
      rt.say(frame("task_progress", "run", { usage: { total_tokens: 41_000 } }));
      rt.say(frame("task_notification", "a1", { status: "completed" }));
      rt.say(frame("task_notification", "a2", { status: "stopped" }));
      const view = () => host.get("s_code")!;
      await waitFor(() => view().manyAgents?.finished === 2, "two are back");
      expect(view().manyAgents).toEqual({ call: "toolu_1", running: 1, finished: 2, tokens: 41_000 });
      expect(view().waiting?.tasks).toBe(1);
      expect(host.tasks.list("s_code").map((t) => [t.id, t.title, t.of, t.failed ?? false])).toEqual([["run", "texts", undefined, false], ["a1", "Read a1", "run", false], ["a2", "Read a2", "run", true], ["a3", "Read a3", "run", false]]);
      // Its end, whoever stopped it, is no failure.
      rt.say(frame("task_notification", "a3", { status: "completed" }));
      rt.say(frame("task_notification", "run", { status: "stopped" }));
      await waitFor(() => view().manyAgents === undefined, "the end");
      expect([view().waiting, host.tasks.list("s_code")[0]!.failed]).toEqual([undefined, undefined]);
    } finally { await s.stop(); }
  });
});
