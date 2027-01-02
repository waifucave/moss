import { expect, test } from "bun:test";
import { checkEchoAbsent, endsWithAChange } from "./code-tools-step";
import type { ExampleCtx } from "./example-steps";
import { ownTurnEvents } from "./turn-end";

type Requests = ReturnType<ExampleCtx["requests"]>;
const timeout = "[agents] coding: moss-code couldn't open its saved session: the agent refused session/set_config_option: session/set_config_option got no answer within 30000 ms";
const echo = "mcp__moss_0123456789abcdef__acceptance-echo-echo__Echo";

function probe(sent: (ask: string) => Requests, stopReason = "end_turn", log = "") {
  const requests: Requests = [];
  let daemon = timeout + "\n"; // A failure before this send is not evidence about this turn.
  return {
    requests: () => requests, daemonLog: () => daemon,
    async turn(session: string, text: string, ms?: number) {
      expect([session, ms]).toEqual(["coding", 150_000]);
      requests.push(...sent(text));
      daemon += log;
      const events = ownTurnEvents([
        { type: "user_message", seq: 10, text }, { type: "turn_started", seq: 11 },
        { type: "turn_completed", seq: 19, stopReason: "end_turn" },
        { type: "user_message", seq: 21, text }, { type: "turn_started", seq: 22, messages: [21] },
        { type: "turn_completed", seq: 25, stopReason },
      ], 21, text)!;
      return { events, cards: [], changes: [] };
    },
  };
}

test("the repeated ask that failed to reopen reports its own end and the empty request list", async () => {
  await expect(checkEchoAbsent(probe(() => [], "error", timeout), "coding", "off"))
    .rejects.toThrow("0 requests, 0 matching asks, 0 with tool results; turn 22 to 25, stopReason=error; saved session failed to reopen (session/set_config_option timed out)");
});

test("a previous answer in history, a tool result and a title request do not prove the ask reached the model", async () => {
  const ctx = probe((lastUserText) => [
    { lastUserText, tools: ["Glossary"], body: "ACCEPTANCE-CHILD-NO-ECHO", toolResult: { text: "done", isError: false } },
    { lastUserText, tools: [] },
  ], "end_turn", timeout.replace("coding:", "other:"));
  await expect(checkEchoAbsent(ctx, "coding", "off"))
    .rejects.toThrow("2 requests, 0 matching asks, 1 with tool results; turn 22 to 25, stopReason=end_turn)");
});

test("the actual request must still omit Echo and offer Glossary on demand", async () => {
  const ask = (tools: string[]) => probe((lastUserText) => [{ lastUserText, tools }]);
  await checkEchoAbsent(ask(["Glossary"]), "coding", "on-demand");
  await expect(checkEchoAbsent(ask(["Read"]), "coding", "on-demand")).rejects.toThrow("not offered Glossary");
  await expect(checkEchoAbsent(ask([echo]), "coding", "off")).rejects.toThrow("still offered");
  const called = probe((lastUserText) => [{ lastUserText, tools: ["Glossary"], toolUse: echo }]);
  await expect(checkEchoAbsent(called, "coding", "off")).rejects.toThrow("called the echo tool");
});

test("a change of the tools is a system message with content after the person's newest message", () => {
  const user = { role: "user", content: [{ type: "text", text: "hi" }] }, change = { role: "system", content: [{ type: "tool_removal" }] }, effort = { role: "system", content: [], output_config: { effort: "high" } };
  expect([[user, change], [user, effort, change], [user, effort], [user, change, { role: "assistant", content: [] }, user], []].map((messages) => endsWithAChange({ messages }))).toEqual([true, true, false, false, false]);
  expect(endsWithAChange(undefined)).toBe(false);
});
