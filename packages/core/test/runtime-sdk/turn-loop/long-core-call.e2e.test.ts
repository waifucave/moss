// A call of one of MOSS's own in-process tools that runs past 2 minutes returns its own result. The bot's Bash, and a
// plugin's tools, are served to the agent runtime the same way (`coreToolsServer`, `pluginServer`); with no `timeout` of
// their server's, the runtime gave up on a call after 2 minutes and told the bot "control request 'sdk_mcp_call' timed out
// after 120000ms", whatever the command's own limit was (the computers unit on Windows, run 47335058795, rows 172 and 173).
// One turn through the embedded runtime with a core tool that waits 125 s.
//
// Run only: scripts/pinned-bun test packages/core/test/runtime-sdk/turn-loop/long-core-call.e2e.test.ts (Linux, CI).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TurnControl, TurnInput } from "../../../src/contracts/session-host";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { botPaths } from "../../../src/bots/paths";
import { BotSessionDriver, type BotDriverDeps } from "../../../src/runtime-sdk/turn-loop/driver";
import { coreToolsServer, SERVER_CALL_LIMIT_MS, type CoreToolDef } from "../../../src/runtime-sdk/turn-loop/servers";
import { UNATTENDED_CARD_TIMEOUT_MS } from "@waifucave/moss-protocol";
import { BASH_MAX_TIMEOUT_MS } from "../../../src/computers/fenced-executor";
import { PLUGIN_CALL_MAX_TIMEOUT_MS } from "../../../src/contracts/plugin-host";
import { describeWithEmbeddedRuntime } from "../../helpers/embedded-runtime";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const linuxTest = process.platform === "linux" ? test : test.skip;

function control(): TurnControl {
  const ac = new AbortController();
  return { origin: "user", signal: ac.signal, onFold: () => () => {}, record: () => {} } as unknown as TurnControl;
}
const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });
const results = (end: { text?: string }) => JSON.parse(end.text ?? "[]") as { name: string | null; isError: boolean; content: string }[];

test("the servers' call limit is above every call's own longest limit", () => {
  expect(SERVER_CALL_LIMIT_MS).toBeGreaterThan(BASH_MAX_TIMEOUT_MS);
  expect(SERVER_CALL_LIMIT_MS).toBeGreaterThan(PLUGIN_CALL_MAX_TIMEOUT_MS);
});

test("a call that waits for a person's answer: the runtime is given the longest a timer holds, so the answer or the person's stop ends the wait", () => {
  // A timer longer than this fires at once (Node and Bun clamp it to 1 ms): the limit is exactly the longest that waits.
  expect(SERVER_CALL_LIMIT_MS).toBe(2 ** 31 - 1);
  expect(coreToolsServer(() => []).timeout).toBe(SERVER_CALL_LIMIT_MS);
  // Longer than any wait with a bound of its own inside a call: an unattended card (10 minutes), the Windows profile
  // grant (30 minutes) before a 10-minute command.
  expect(SERVER_CALL_LIMIT_MS).toBeGreaterThan(UNATTENDED_CARD_TIMEOUT_MS + 30 * 60_000 + BASH_MAX_TIMEOUT_MS);
});

describeWithEmbeddedRuntime("a long call of MOSS's own tools", (spawn) => {
  linuxTest("a core tool call that runs 125 s (past the runtime's 2-minute default) returns its own result", async () => {
    const userDir = realpathSync(mkdtempSync(join(tmpdir(), "moss-long-call-")));
    temps.push(userDir);
    const home = join(userDir, ".moss");
    const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
    const ctx: BotSessionContext = {
      botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths: botPaths(home, "luna"),
      caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
      current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
      mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
    };
    mkdirSync(ctx.paths.scratch, { recursive: true });
    const long: CoreToolDef = {
      name: "LongJob", description: "Waits 125 s, then answers.", inputSchema: { type: "object", properties: {} },
      run: async () => { await new Promise((r) => setTimeout(r, 125_000)); return { text: "past-two-minutes", isError: false }; },
    };
    const deps: BotDriverDeps = {
      home, spawn, stopGraceMs: 5_000, log: () => {},
      canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
      coreTools: () => [long],
    };
    const driver = new BotSessionDriver(ctx, deps);
    try {
      const t0 = Date.now();
      const end = await driver.turn(user(`CALL LongJob {}`), control());
      const r = results(end);
      console.log(`long core call: ${Math.round((Date.now() - t0) / 1000)} s, result ${JSON.stringify(r).slice(0, 300)}`);
      expect(r[0]?.isError).toBe(false);
      expect(r[0]?.content).toContain("past-two-minutes");
    } finally {
      await driver.stop();
    }
  }, 400_000);
});
