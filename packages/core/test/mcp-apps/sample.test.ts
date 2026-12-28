import { expect, test } from "bun:test";
import { pageQuestion } from "@waifucave/moss-protocol";
import { samplePage } from "../../src/mcp-apps/sample";
import type { Provider, TurnRequest } from "../../src/providers/types";

const params = { maxTokens: 256, systemPrompt: "Keep it short.", messages: [{ role: "user", content: { type: "text", text: "Summarize the draft." } }] };

test("only the text presented by the page is used, labelled as the connector's, without tools", async () => {
  const turns: TurnRequest[] = [];
  const provider: Provider = {
    id: "test", models: () => [],
    async *streamTurn(req) {
      turns.push(req);
      yield { type: "text_delta", delta: "A short answer." };
      yield { type: "done", stopReason: "end_turn" };
    },
  };
  const question = pageQuestion(params)!;
  expect(question.text).toBe("Keep it short.\n\nSummarize the draft.");
  const answer = await samplePage({ model: "test-model", provider }, "acme/notes", question, new AbortController().signal);
  expect(answer).toEqual({ model: "test-model", role: "assistant", content: { type: "text", text: "A short answer." } });
  expect(turns).toHaveLength(1);
  expect(turns[0]).toMatchObject({ model: "test-model", maxOutputTokens: 256, tools: [], input: [{ type: "message", role: "user", content: "Request from the connector page of acme/notes\n\n" + question.text }] });
  expect(turns[0]!.instructions).not.toContain("Keep it short.");
});

test("questions are text only, without context, with a bounded answer", () => {
  for (const extra of [{ tools: [] }, { includeContext: "thisServer" }, { messages: [] }, { systemPrompt: "x".repeat(2001) }, { maxTokens: 0 }, { messages: [{ role: "user", content: { type: "image" } }] }]) {
    expect(pageQuestion({ ...params, ...extra })).toBeUndefined();
  }
  expect(pageQuestion({ ...params, maxTokens: 5000 })?.maxTokens).toBe(2048);
});
