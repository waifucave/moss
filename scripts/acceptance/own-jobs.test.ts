// What a row takes for a session's turn: anything the model is asked but MOSS's own small jobs, each known by the engine's own instruction.
import { describe, expect, test } from "bun:test";
import { TITLE_INSTRUCTION } from "../../packages/core/src/agent/titles";
import { NEXT_MESSAGES_INSTRUCTION } from "../../packages/core/src/sessions/next-messages";
import { startFakeAnthropic } from "./fake-anthropic";
import { firstTurn } from "./own-jobs";

describe("the first turn after a start", () => {
  test("a coding session's next messages and a title are passed over; a turn is judged, also one that offers no tools", async () => {
    const fake = startFakeAnthropic({ key: "acceptance-dummy", writePath: "/nonexistent/own-jobs", writeContent: "x" });
    try {
      const ask = (system: unknown, text: string, tools: string[] = []) => fetch(`${fake.url}/v1/messages`, {
        method: "POST", headers: { "x-api-key": "acceptance-dummy", "content-type": "application/json", "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 50, system, messages: [{ role: "user", content: text }], ...(tools.length > 0 ? { tools: tools.map((name) => ({ name, input_schema: { type: "object" } })) } : {}) }),
      }).then((r) => r.text());
      await ask(NEXT_MESSAGES_INSTRUCTION, "MESSAGE:\nhello\n\nANSWER:\nDone.");
      await ask([{ type: "text", text: TITLE_INSTRUCTION }], "USER MESSAGE:\nhello");
      await ask("You are Alpha.", "hello");
      await ask("You are Alpha.", "hello again", ["Glossary"]);
      expect(fake.requests.map((r) => r.job)).toEqual(["next messages", "title", undefined, undefined]);
      // The bare turn is the one judged: what it lacks is the row's to say.
      expect([firstTurn(fake.requests, 0), firstTurn(fake.requests, 3), firstTurn(fake.requests, 4), firstTurn(fake.requests, 0, (r) => !r.lastUserText.includes("hello"))]).toEqual([2, 3, -1, -1]);
    } finally {
      fake.close();
    }
  });
});
