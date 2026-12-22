import { expect, test } from "bun:test";
import { WEB_TOOLS, webTools } from "../src/tools";

test("deep search delegates the question and returns the task id without a foreground request", async () => {
  const requests: unknown[] = [];
  const tools = webTools({
    fetch: async () => { throw new Error("unexpected fetch"); },
    search: { search: async () => { throw new Error("unexpected search"); }, close: async () => {} },
    background: async (r) => { requests.push(r); return { taskId: "child_1" }; },
  });
  expect(WEB_TOOLS[0].inputSchema.properties.deep.type).toBe("boolean");
  const r = await tools.call("WebSearch", { query: "Compare the sources", deep: true }, new AbortController().signal);
  expect(r.content).toEqual([{ type: "text", text: "Started research task child_1. The report will arrive as a notification." }]);
  expect(requests).toEqual([{ prompt: expect.stringContaining("Compare the sources"), tools: ["mcp__moss__WebSearch", "mcp__moss__WebFetch"] }]);
  await tools.close();
});
