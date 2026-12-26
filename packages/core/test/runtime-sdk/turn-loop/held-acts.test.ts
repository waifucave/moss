// The pause ends a running computer use call and nothing else (turn-loop/held-acts.ts): for a bot's conversation, for the agent a bot started, and on
// another environment. The bot reads that it was paused once it may act again.
import { afterEach, expect, test } from "bun:test";
import type { Caller } from "@waifucave/moss-protocol";
import { agentPluginTools, type AgentPluginReachDeps } from "../../../src/agents/plugin-reach";
import type { AgentSessionFacts } from "../../../src/agents/bridge/tools";
import { McpRouter } from "../../../src/computers/mcp";
import { ContractError } from "../../../src/contracts/common";
import { PAUSED_MID_ACT, PAUSED_STILL, type ActGate } from "../../../src/runtime-sdk/turn-loop/held-acts";
import { routedMcpServer, type BotMcpServer, type McpRunner } from "../../../src/runtime-sdk/turn-loop/servers";

const BOT = { kind: "session", sessionId: "b_alpha", sessionKind: "bot", bot: "alpha" } as Caller;
const serverOf = (plugin: string): BotMcpServer => ({ server: plugin.split("/").at(-1)!, plugin, tools: [{ name: "js", inputSchema: { type: "object" } }] });
const tick = () => Bun.sleep(5);

/** The pause switch, and who waits for it to lift. */
function pauseSwitch() {
  let paused = false;
  const fns = new Set<() => void>();
  const waiting: (() => void)[] = [];
  const gate: ActGate = { mayAct: () => !paused, watch: (fn) => { fns.add(fn); return () => fns.delete(fn); } };
  return {
    gate, watchers: () => fns.size,
    set: (on: boolean) => { paused = on; for (const fn of [...fns]) fn(); if (!on) for (const go of waiting.splice(0)) go(); },
    lifted: () => (paused ? new Promise<boolean>((r) => { waiting.push(() => r(true)); }) : Promise.resolve(true)),
  };
}

/** Calls that run until they are ended or let finish. */
function runner() {
  const calls: { ended: boolean; finish(): void }[] = [];
  const run: McpRunner["run"] = (_server, _tool, _input, ctx) => new Promise((resolve, reject) => {
    const call = { ended: false, finish: () => resolve({ result: { content: [{ type: "text", text: "done" }] }, computer: "Studio" }) };
    calls.push(call);
    ctx.signal?.addEventListener("abort", () => { call.ended = true; reject(new ContractError("cancelled", "the call was cancelled")); }, { once: true });
  });
  return { calls, runner: { run } as McpRunner };
}

type Instance = { instance: { callTool(n: string, a: unknown, e?: { signal?: AbortSignal }): Promise<{ content: { text: string }[]; isError: boolean }> } };
const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); });

for (const plugin of ["moss/opensky", "moss/opensky-browser"]) {
  test(`${plugin}: the pause ends the running call; the bot is answered once it is let go again, and its next call runs`, async () => {
    const p = pauseSwitch(), r = runner();
    const { instance } = routedMcpServer({ server: serverOf(plugin), runner: r.runner, session: "b_alpha", as: BOT, pause: { gate: p.gate, lifted: () => p.lifted() } }) as unknown as Instance;
    let answered = false;
    const call = instance.callTool("js", {}).finally(() => { answered = true; });
    await tick();
    p.set(true);
    await tick();
    expect(r.calls[0]!.ended).toBe(true);
    expect(answered).toBe(false);
    p.set(false);
    expect(await call).toEqual({ content: [{ type: "text", text: PAUSED_MID_ACT }] as never, isError: true });
    expect(p.watchers()).toBe(0);
    const next = instance.callTool("js", {});
    await tick();
    r.calls[1]!.finish();
    expect((await next).content[0]!.text).toBe("done");
  });
}

test("a pause that outlasts the wait: the bot reads that part may be done and to look first, never that nothing was done", async () => {
  for (const lifted of [async () => false, async () => { throw new ContractError("closed", "the turn is over"); }]) {
    const p = pauseSwitch(), r = runner();
    const { instance } = routedMcpServer({ server: serverOf("moss/opensky"), runner: r.runner, session: "b_alpha", as: BOT, pause: { gate: p.gate, lifted } }) as unknown as Instance;
    const call = instance.callTool("js", {});
    await tick();
    p.set(true);
    expect(await call).toEqual({ content: [{ type: "text", text: PAUSED_STILL }] as never, isError: true });
  }
  for (const words of [PAUSED_MID_ACT, PAUSED_STILL]) {
    expect(words).toContain("Part of it may be done");
    expect(words).toContain("look first at what is done".slice(1));
    expect(words).not.toMatch(/nothing was done|started over/i);
  }
});

test("another plugin's call goes on through the pause", async () => {
  const p = pauseSwitch(), r = runner();
  const { instance } = routedMcpServer({ server: serverOf("acme/mail"), runner: r.runner, session: "b_alpha", as: BOT, pause: { gate: p.gate, lifted: () => p.lifted() } }) as unknown as Instance;
  const call = instance.callTool("js", {});
  await tick();
  p.set(true);
  await tick();
  expect(r.calls[0]!.ended).toBe(false);
  r.calls[0]!.finish();
  expect(await call).toMatchObject({ content: [{ text: "done" }], isError: false });
});

test("the person's stop is told as a stop, paused or not", async () => {
  const p = pauseSwitch(), r = runner(), stop = new AbortController();
  const { instance } = routedMcpServer({ server: serverOf("moss/opensky"), runner: r.runner, session: "b_alpha", as: BOT, pause: { gate: p.gate, lifted: () => p.lifted() } }) as unknown as Instance;
  const call = instance.callTool("js", {}, { signal: stop.signal });
  await tick();
  stop.abort();
  p.set(true);
  expect(await call).toMatchObject({ content: [{ text: "the call was cancelled (cancelled)" }], isError: true });
});

test("the agent a bot started: its running computer use call ends with the pause too; without a pause of its own it goes on", async () => {
  const p = pauseSwitch(), r = runner();
  const tools = agentPluginTools({ servers: () => [serverOf("moss/opensky")], runner: r.runner, judge: (async (_s, _c, call) => ({ allowed: true, input: call.input })) satisfies AgentPluginReachDeps["judge"], registry: {} } as unknown as AgentPluginReachDeps);
  const session: AgentSessionFacts = { id: "s_agent", kind: "agent", backend: "codex", bot: "alpha", computer: "Studio", root: "/tmp" };
  const ctx = { computer: "Studio", origin: "agent" as const, session };
  const tool = "opensky__js";
  const held = tools.call("s_agent", { tool, input: {}, callId: "c1" }, { ...ctx, pause: { gate: p.gate, lifted: () => p.lifted() } });
  const own = tools.call("s_code", { tool, input: {}, callId: "c2" }, { ...ctx, session: { ...session, id: "s_code", kind: "coding", bot: undefined } });
  await tick();
  expect(r.calls).toHaveLength(2);
  p.set(true);
  await tick();
  expect(r.calls.map((c) => c.ended)).toEqual([true, false]);
  p.set(false);
  expect(await held).toEqual({ content: [{ type: "text", text: PAUSED_MID_ACT }], isError: true });
  r.calls[1]!.finish();
  expect((await own).isError).toBe(false);
});

test("a call on another environment that is ended here is ended there: tool.cancel names its session and call", async () => {
  const sent: { method: string; params: Record<string, unknown> }[] = [];
  let answer: (() => void) | undefined;
  const link = { request: (method: string, params: Record<string, unknown>) => {
    sent.push({ method, params });
    if (method === "tool.cancel") { answer?.(); return Promise.resolve({ ok: true }); }
    return new Promise((_r, reject) => { answer = () => reject(new ContractError("cancelled", "the call was cancelled")); });
  } };
  const router = new McpRouter({
    tree: {}, holder: {}, directory: { self: () => "Studio", get: (n: string) => ({ name: n, online: true, level: "ask-risky" }) }, transport: { connect: async () => link }, deviceOf: () => "dev_desk",
    placement: () => ({ kind: "local", computers: ["Desk"] }), fields: () => ({}), call: async () => ({ content: [] }), scratch: () => "x",
  } as never);
  const stop = new AbortController();
  const call = router.run("opensky", "js", {}, { session: "b_alpha", as: BOT, callId: "c1", at: "Desk", signal: stop.signal } as never);
  await tick();
  stop.abort();
  await expect(call).rejects.toMatchObject({ code: "cancelled" });
  expect(sent.map((s) => s.method)).toEqual(["tool.run", "tool.cancel"]);
  expect(sent[1]!.params).toMatchObject({ session: "b_alpha", callId: "c1" });
  // Ended before it was sent: nothing runs there.
  await expect(router.run("opensky", "js", {}, { session: "b_alpha", as: BOT, callId: "c2", at: "Desk", signal: stop.signal } as never)).rejects.toMatchObject({ code: "cancelled" });
  expect(sent).toHaveLength(2);
});
