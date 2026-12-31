// What a provider reports of a turn's cost, through the real driver and the in-process agent: the runtime's results say it here as one that knows it does.
import { afterAll, expect, test } from "bun:test";
import { query as sdkQuery } from "@waifucave/clover-agent-sdk";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botPaths } from "../../../src/bots/paths";
import type { AgentEvent } from "../../../src/contracts/agent-backend";
import { BotSessionDriver } from "../../../src/runtime-sdk/turn-loop/driver";
import { inProcessAgentBackend } from "../../../src/runtime-sdk/turn-loop/subagent-backend";
import { describeWithEmbeddedRuntime } from "../../helpers/embedded-runtime";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "moss-cost-"))); temps.push(d); return d; };
const MODEL = "winter-test/echo";

/** The runtime with a price of its provider's in each result: a cent more each time. */
const reporting = (reports: boolean): typeof sdkQuery => (args) => {
  const q = sdkQuery(args);
  let results = 0;
  return new Proxy(q, {
    get(target, prop) {
      if (prop === Symbol.asyncIterator) return () => (async function* () {
        for await (const m of target) {
          if (m.type !== "result") { yield m; continue; }
          const n = ++results;
          yield { ...m, modelUsage: { [MODEL]: { inputTokens: 100 * n, outputTokens: 10 * n, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: n / 100, costBasis: reports ? "reported" : "list" } } } as unknown as typeof m;
        }
      })();
      const v = Reflect.get(target, prop, target) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
};

describeWithEmbeddedRuntime("a cost the provider reported", (spawn) => {
  for (const reports of [true, false]) test(reports ? "is recorded with each turn of a bot, that turn's part alone" : "is not made up from a listed price", async () => {
    const home = temp();
    const bot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: MODEL, modelFrom: "user", userLayer: [] };
    const ctx = { bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths: botPaths(home, "luna"), caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" }, current: () => bot, memoryBlock: () => "", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false } as never;
    const driver = new BotSessionDriver(ctx, { home, spawn, query: reporting(reports), sandbox: () => ({ enabled: false }), stopGraceMs: 5_000, log: () => {}, canUseTool: () => async (_n: string, input: unknown) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }) } as never);
    const recorded: Record<string, unknown>[] = [];
    try {
      for (const text of ["one", "two"]) {
        const end = await driver.turn({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: text } as never, { origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: (e: Record<string, unknown>) => { if (e.type === "turn_usage") recorded.push(e); } } as never);
        expect(end.reason).toBe("end_turn");
      }
    } finally { await driver.stop(); }
    expect(recorded.map((e) => [e.model, e.inputTokens, Number((e.costUsd as number).toFixed(4)), Number((e.reportedUsd as number).toFixed(4))])).toEqual(reports ? [[MODEL, 100, 0.01, 0.01], [MODEL, 100, 0.01, 0.01]] : []);
  }, 60_000);

  test("is told by an agent that runs in the engine", async () => {
    const root = temp();
    const session = await inProcessAgentBackend({ home: temp(), spawn, query: reporting(true), defaultModel: () => MODEL, pauseGateFor: () => ({ mayAct: () => true }), sandboxReady: () => true }).start({
      sessionId: "s_agent", root, model: MODEL, instructions: "Answer.", bridge: { name: "moss_bridge", command: "/bin/sh", args: ["-c", "exit 0"], env: {}, tools: [] },
      fence: { allowWrite: [root], denyWrite: [], denyRead: [], closedDoors: [], blockedAddresses: ["169.254.169.254"], network: "none" },
    });
    const events: AgentEvent[] = [];
    session.onEvent((e) => events.push(e));
    try { expect((await session.prompt({ text: "hello" })).stopReason).toBe("end_turn"); } finally { await session.stop(); }
    expect(events.filter((e) => e.type === "cost")).toMatchObject([{ rows: [{ model: MODEL, inputTokens: 100, costUsd: 0.01, reportedUsd: 0.01 }] }]);
  }, 60_000);
});
