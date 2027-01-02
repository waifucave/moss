// What a turn cost, as the runtime's results tell it, through the real driver and the in-process agent.
// A price is put on the test's model here, and one more cent a result; a compaction costs five.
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
const reporting = (basis: "list" | "reported"): typeof sdkQuery => (args) => {
  const q = sdkQuery(args);
  let results = 0;
  return new Proxy(q, {
    get(target, prop) {
      if (prop === Symbol.asyncIterator) return () => (async function* () {
        for await (const m of target) {
          if (m.type !== "result") { yield m; continue; }
          const n = ++results;
          yield { ...m, modelUsage: { [MODEL]: { inputTokens: 100 * n, outputTokens: 10 * n, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: n / 100, costBasis: basis } } } as unknown as typeof m;
        }
      })();
      if (prop === "compact") return async () => ({ retainedCount: 1, modelUsage: { [MODEL]: { inputTokens: 100 * results + 500, outputTokens: 10 * results, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: results / 100 + 0.05, costBasis: basis } } });
      const v = Reflect.get(target, prop, target) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
};

describeWithEmbeddedRuntime("what a turn cost", (spawn) => {
  for (const basis of ["list", "reported"] as const) test(`is recorded with each turn of a bot, that turn's part alone (${basis}); a compaction tells its own`, async () => {
    const home = temp();
    const bot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: MODEL, modelFrom: "user", userLayer: [] };
    const ctx = { bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths: botPaths(home, "luna"), caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" }, current: () => bot, memoryBlock: () => "", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false } as never;
    const driver = new BotSessionDriver(ctx, { home, spawn, query: reporting(basis), sandbox: () => ({ enabled: false }), stopGraceMs: 5_000, log: () => {}, canUseTool: () => async (_n: string, input: unknown) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }) } as never);
    const recorded: Record<string, unknown>[] = [];
    try {
      for (const text of ["one", "two"]) {
        const end = await driver.turn({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: text } as never, { origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: (e: Record<string, unknown>) => { if (e.type === "turn_usage") recorded.push(e); } } as never);
        expect(end.reason).toBe("end_turn");
      }
      const compacted = await driver.compact({ reason: "user", signal: new AbortController().signal });
      expect(compacted).toMatchObject({ compacted: true, spent: [{ type: "turn_usage", model: MODEL, inputTokens: 500, ...(basis === "list" ? {} : { reportedUsd: 0.05 }) }] });
    } finally { await driver.stop(); }
    expect(recorded.map((e) => [e.model, e.inputTokens, Number((e.costUsd as number).toFixed(4)), e.reportedUsd === undefined ? undefined : Number((e.reportedUsd as number).toFixed(4))])).toEqual([1, 2].map(() => [MODEL, 100, 0.01, basis === "reported" ? 0.01 : undefined]));
  }, 60_000);

  test("is told by an agent that runs in the engine", async () => {
    const root = temp();
    const session = await inProcessAgentBackend({ home: temp(), spawn, query: reporting("reported"), defaultModel: () => MODEL, pauseGateFor: () => ({ mayAct: () => true }), sandboxReady: () => true }).start({
      sessionId: "s_agent", root, model: MODEL, instructions: "Answer.", bridge: { name: "moss_bridge", command: "/bin/sh", args: ["-c", "exit 0"], env: {}, tools: [] },
      fence: { allowWrite: [root], denyWrite: [], denyRead: [], closedDoors: [], blockedAddresses: ["169.254.169.254"], network: "none" },
    });
    const events: AgentEvent[] = [];
    session.onEvent((e) => events.push(e));
    try { expect((await session.prompt({ text: "hello" })).stopReason).toBe("end_turn"); } finally { await session.stop(); }
    expect(events.filter((e) => e.type === "cost")).toMatchObject([{ rows: [{ model: MODEL, inputTokens: 100, costUsd: 0.01, reportedUsd: 0.01 }] }]);
  }, 60_000);
});
