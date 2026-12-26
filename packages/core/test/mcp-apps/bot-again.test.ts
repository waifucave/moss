// A bot's page after MOSS started again (`McpAppsDeps.again`, mcp-apps/again.ts): kept when the bot sends it, seen or not, and otherwise read from the
// conversation's log.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionRecord } from "../../src/contracts/session-host";
import { botCall, type PageCall } from "../../src/mcp-apps/again";
import { KeptPages } from "../../src/mcp-apps/kept";
import { McpAppsService, type AppSite } from "../../src/mcp-apps/service";

const home = mkdtempSync(join(tmpdir(), "moss-bot-again-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
const URI = "ui://acme/chart", BOT = "b_luna";
const tool = { name: "plot", inputSchema: { type: "object" }, _meta: { ui: { resourceUri: URI, visibility: ["model", "app"] } } };
const site = (call: Pick<PageCall, "input" | "result">): AppSite => ({
  pluginId: "acme", server: "acme-charts", tool: "plot", resourceUri: URI, ...call,
  listTools: async () => [tool], readResource: async () => [{ uri: URI, mimeType: "text/html;profile=mcp-app", text: "<p>chart</p>" }],
  approve: async () => ({ allowed: false, message: "no" }), callTool: async () => ({ content: [] }),
});
const service = (log?: readonly SessionRecord[]) => new McpAppsService({
  version: "0", deliver: async () => {}, kept: new KeptPages({ home, may: () => true, secrets: async () => [] }),
  again: async (_s, callId, kept) => {
    const call = kept ?? (log === undefined ? undefined : await botCall({ length: () => log.length, read: (from, to) => log.slice(from, to) }, callId));
    return call === undefined ? undefined : site(call as PageCall);
  },
});
/** What the page is given as it starts. */
async function drawn(s: McpAppsService, callId: string): Promise<unknown> {
  await s.open(BOT, callId);
  await s.request(BOT, callId, { jsonrpc: "2.0", id: 1, method: "ui/initialize", params: {} });
  return (await s.request(BOT, callId, { jsonrpc: "2.0", method: "ui/notifications/initialized" })).messages[1]!["params"];
}
const event = (seq: number, e: Record<string, unknown>) => ({ type: "driver", seq, at: seq, event: e }) as unknown as SessionRecord;

describe("a bot's page after MOSS started again", () => {
  test("comes back whole though nobody had seen it, for it was kept when the bot sent it", async () => {
    const before = service(), result = { content: [{ type: "text", text: "12 points" }], structuredContent: { points: [1, 2] } };
    before.bind(BOT, "toolu_1", site({ input: { week: 2 }, result }));
    expect(await before.sent(BOT, "toolu_1")).toBe("acme-charts");
    expect(await before.sent(BOT, "toolu_9")).toBeUndefined();
    expect(await drawn(service(), "toolu_1")).toMatchObject(result);
  });

  test("is said to be its connector's by the name the person knows, or by its server's where there is none", async () => {
    const named = new McpAppsService({ version: "0", deliver: async () => {}, name: (id) => (id === "acme" ? "Acme\nCharts" : undefined) });
    named.bind(BOT, "toolu_1", site({ input: {}, result: { content: [] } }));
    named.bind(BOT, "toolu_2", { ...site({ input: {}, result: { content: [] } }), pluginId: "other" });
    expect([await named.sent(BOT, "toolu_1"), await named.sent(BOT, "toolu_2"), (await named.open(BOT, "toolu_1")).from]).toEqual(["Acme Charts", "acme-charts", "Acme Charts"]);
  });

  test("with nothing kept it is drawn from the log, by the call's input and its result's text", async () => {
    const work = Array.from({ length: 1_200 }, (_, i) => event(i + 2, { type: "thinking_block", id: `t${i}` }));
    const log = [event(0, { type: "tool_call", callId: "toolu_2", name: "mcp__acme-charts__plot", argsJson: "{\"week\":3}" }), event(1, { type: "tool_result", callId: "toolu_2", output: "9 points", isError: false, app: { resourceUri: URI } }), ...work];
    expect(await botCall({ length: () => log.length, read: (from, to) => log.slice(from, to) }, "toolu_2")).toEqual({ server: "acme-charts", tool: "plot", resourceUri: URI, input: { week: 3 }, result: { content: [{ type: "text", text: "9 points" }] } });
    expect(await drawn(service(log), "toolu_2")).toEqual({ content: [{ type: "text", text: "9 points" }] });
  });

  test("a call that drew no page has none", async () => {
    const log = [event(0, { type: "tool_call", callId: "c", name: "Read", argsJson: "{}" }), event(1, { type: "tool_result", callId: "c", output: "x", isError: false })];
    await expect(service(log).open(BOT, "c")).rejects.toThrow("can't be shown any more");
  });
});
