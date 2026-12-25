// A page after MOSS started again (`mcp-apps/kept.ts`): from what was kept of it, else from the session's log; its tool is never called again.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_METHODS } from "@waifucave/moss-protocol";
import { personMethods } from "../../src/ipc/moss";
import { mcpAppMethods } from "../../src/mcp-apps/methods";
import { McpAppRefusal } from "../../src/mcp-apps/resource";
import { actHere } from "../../src/sessions/kept-there";
import { loggedCall } from "../../src/agents/page-again";
import { agentPageAgain, type AgentPluginReachDeps } from "../../src/agents/plugin-reach";
import type { AgentSessionFacts } from "../../src/agents/bridge/tools";
import type { SessionRecord } from "../../src/contracts/session-host";
import { sessionSidePaths } from "../../src/deletion/session-files";
import { fileWritesSettled } from "../../src/file-writes";
import { KEPT_PAGES_MAX, KeptPages, pagesDir, secretParts, type KeptPage } from "../../src/mcp-apps/kept";
import { pageResult, type PageResult } from "../../src/mcp-apps/bridge";
import { McpAppsService } from "../../src/mcp-apps/service";
import type { BotMcpServer } from "../../src/runtime-sdk/turn-loop/servers";

const homes: string[] = [];
afterAll(async () => { await fileWritesSettled(); for (const h of homes) rmSync(h, { recursive: true, force: true }); });
let home = "";
beforeEach(() => { homes.push(home = mkdtempSync(join(tmpdir(), "moss-kept-pages-"))); });

const SERVER = {
  server: "acme-charts", plugin: "acme",
  tools: [{ name: "plot", inputSchema: { type: "object" }, ui: { resourceUri: "ui://charts/p", visibility: ["model", "app"] } }],
} as unknown as BotMcpServer;
const FACTS: AgentSessionFacts = { id: "s_one", kind: "coding", backend: "moss-code", computer: "Studio", root: "/tmp" };
const TITLE = "mcp__moss_0123456789abcdef__acme-charts__plot";
const RESULT: PageResult = { content: [{ type: "text", text: "3 rows" }], structuredContent: { rows: [1, 2, 3] } };
const LOG = [
  { type: "agent_tool_call", id: "t1", title: TITLE, rawInput: { q: 1 }, status: "pending" },
  { type: "agent_tool_call_update", id: "t1", status: "completed", output: "3 rows", app: { resourceUri: "ui://charts/p" } },
  { type: "agent_tool_call", id: "t2", title: "Bash", rawInput: {}, status: "pending" },
  { type: "agent_tool_call_update", id: "t2", status: "completed", output: "ok" },
].map((event, seq) => ({ type: "driver", seq, sessionId: "s_one", ts: 1, event })) as unknown as SessionRecord[];

/** One run of the engine over `home`. */
function engine(o: { private?: true; secrets?: string[]; servers?: BotMcpServer[]; log?: SessionRecord[] } = {}) {
  const ran: string[] = [];
  const kept = new KeptPages({ home, may: () => o.private !== true, secrets: async () => o.secrets ?? [] });
  const service: McpAppsService = new McpAppsService({
    version: "0", deliver: async () => {}, kept,
    again: async (_sid, callId, was) => {
      if (was !== undefined) return agentPageAgain(reach, FACTS, { ...was, result: was.result as PageResult });
      const call = loggedCall(o.log ?? LOG, callId);
      return call === undefined ? undefined : agentPageAgain(reach, FACTS, { title: call.title, input: call.input, resourceUri: call.resourceUri, result: pageResult([{ type: "text", text: call.text }], false) });
    },
  });
  const reach = {
    servers: () => o.servers ?? [SERVER], hooks: () => "none", registry: {} as never,
    runner: { run: async (_s: string, tool: string) => { ran.push(tool); return { result: { content: [] }, computer: "Studio" }; } },
    judge: async (_s: unknown, _c: unknown, call: { input: Record<string, unknown> }) => ({ allowed: true as const, input: call.input }),
    mcpApps: { service, ui: { tools: () => [{ name: "plot", ui: { resourceUri: "ui://charts/p", visibility: ["model", "app"] } }], read: async (_s: string, _t: string, uri: string) => [{ uri, mimeType: "text/html;profile=mcp-app", text: "<p>chart</p>" }] } },
  } as unknown as AgentPluginReachDeps;
  const site = () => agentPageAgain(reach, FACTS, { server: "acme-charts", tool: "plot", input: { q: 1 }, resourceUri: "ui://charts/p", result: RESULT });
  /** The page starts, as its library has it start: what it is handed. */
  const start = async (callId = "t1") => {
    await service.open("s_one", callId);
    const said = (await service.request("s_one", callId, { jsonrpc: "2.0", id: 1, method: "ui/initialize", params: {} })).messages[0] as { result: { hostContext: Record<string, unknown>; hostCapabilities: Record<string, unknown> } };
    const [input, result] = (await service.request("s_one", callId, { jsonrpc: "2.0", method: "ui/notifications/initialized" })).messages as { params: Record<string, unknown> }[];
    return { state: said.result.hostContext["viewState"], keeps: said.result.hostCapabilities["viewState"] !== undefined, input: input!.params["arguments"], result: result!.params };
  };
  const ask = async (method: string, params: unknown, callId = "t1") => (await service.request("s_one", callId, { jsonrpc: "2.0", id: 9, method, params })).messages[0] as { result?: unknown; error?: { code: number } };
  return { service, kept, ran, site, start, ask };
}
const files = () => { try { return readdirSync(pagesDir(home, "s_one")); } catch { return []; } };

describe("a page after MOSS started again", () => {
  test("shows again whole, with its own state, and its tool isn't called again", async () => {
    const first = engine();
    first.service.bind("s_one", "t1", (await first.site())!);
    expect(files()).toEqual([]);
    expect(await first.start()).toEqual({ state: null, keeps: true, input: { q: 1 }, result: { ...RESULT } });
    expect(await first.ask("ui/set-view-state", { state: { tab: "Rows" } })).toMatchObject({ result: {} });
    await first.ask("ui/update-model-context", { structuredContent: { picked: 2 } });
    // (Said beside the page's work, so it isn't waited for: a save that follows it is.)
    await first.ask("ui/set-view-state", { state: { tab: "Rows" } });
    const again = engine();
    expect(await again.start()).toEqual({ state: { tab: "Rows" }, keeps: true, input: { q: 1 }, result: { ...RESULT } });
    // What it last told the agent, which nobody had been told, is still to be said; once.
    expect(again.service.takeContext("s_one")).toEqual([{ pluginId: "acme", tool: "plot", text: '{"picked":2}' }]);
    expect(again.service.takeContext("s_one")).toEqual([]);
    expect([...first.ran, ...again.ran]).toEqual([]);
  });

  test("a view that stayed open while MOSS started again goes on", async () => {
    const first = engine();
    first.service.bind("s_one", "t1", (await first.site())!);
    await first.start();
    await fileWritesSettled();
    expect(await engine().ask("ui/set-view-state", { state: { a: 1 } })).toMatchObject({ result: {} });
  });

  test("with nothing kept, or a file that can't be read, it is built from the session's log: its text", async () => {
    expect(await engine().start()).toMatchObject({ input: { q: 1 }, result: { content: [{ type: "text", text: "3 rows" }] } });
    await fileWritesSettled();
    writeFileSync(join(pagesDir(home, "s_one"), files()[0]!), "{ not json");
    expect((await engine().start()).result).toEqual({ content: [{ type: "text", text: "3 rows" }] });
  });

  test("a call with no page, one nobody made, and a connector that is gone show as text", async () => {
    const why = async (e: ReturnType<typeof engine>, callId: string) => e.service.open("s_one", callId).then(() => "shown", (err: { code?: string }) => err.code);
    expect(await why(engine(), "t2")).toBe("not_here");
    expect(await why(engine(), "never")).toBe("not_here");
    expect(await why(engine({ servers: [] }), "t1")).toBe("not_here");
  });
});

describe("a connector's page read on the environment it runs on", () => {
  test("comes back as its server gave it, for the person's own environments; another kind of address, and one the server refuses, don't", async () => {
    const asked: unknown[] = [];
    const methods = mcpAppMethods(() => undefined, async (p) => { asked.push(p); if (p.tool === "gone") throw new McpAppRefusal("not_found", "the server has no such page now"); return [{ uri: p.uri, mimeType: "text/html;profile=mcp-app", text: "<p>there</p>" }]; });
    const there = (params: Record<string, unknown>) => actHere({ host: { get: () => undefined, keptHere: () => false }, method: personMethods(methods) as never, self: () => ({ name: "Attic", level: "read-only" }) as never }, { method: "mcpApp.read", params });
    const page = { environment: "Attic", server: "acme-charts", tool: "plot", uri: "ui://charts/p" };
    expect(APP_METHODS.mcpAppRead.result.parse(await there(page))).toEqual({ contents: [{ uri: "ui://charts/p", mimeType: "text/html;profile=mcp-app", text: "<p>there</p>" }] });
    expect(asked).toEqual([{ server: "acme-charts", tool: "plot", uri: "ui://charts/p" }]);
    await expect(there({ ...page, uri: "file:///etc/hosts" })).rejects.toThrow();
    await expect(there({ ...page, tool: "gone" })).rejects.toThrow("no such page");
  });
});

test("a page of a session kept here, asked for from the person's other environment, opens and answers here; another session's doesn't", async () => {
  const e = engine();
  e.service.bind("s_one", "t1", (await e.site())!);
  const methods = mcpAppMethods(() => e.service, async () => []);
  const act = (method: string, params: Record<string, unknown>) => actHere({ host: { get: (id: string) => (id === "s_one" ? { id, kind: "coding" } : undefined), keptHere: (id: string) => id === "s_one" } as never, method: personMethods(methods) as never }, { method, params });
  expect(await act("mcpApp.open", { session: "s_one", callId: "t1" })).toMatchObject({ html: "<p>chart</p>" });
  const told = await act("mcpApp.request", { session: "s_one", callId: "t1", message: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "plot", arguments: {} } } });
  expect(told).toMatchObject({ messages: [{ id: 1, result: { content: [{ type: "text", text: "" }] } }] });
  expect(e.ran).toEqual(["plot"]);
  await expect(act("mcpApp.open", { session: "s_two", callId: "t1" })).rejects.toThrow();
});

describe("what is kept", () => {
  test("nothing of a private chat: no file, and the page isn't told that it can keep its state", async () => {
    const e = engine({ private: true });
    e.service.bind("s_one", "t1", (await e.site())!);
    expect((await e.start()).keeps).toBe(false);
    expect((await e.ask("ui/set-view-state", { state: {} })).error).toBeDefined();
    await fileWritesSettled();
    expect(existsSync(join(home, "pages"))).toBe(false);
  });

  test("no value the connector was given as a secret: not in the result, not in the page's state, and not in what it tells the agent", async () => {
    const secret = 'dummy "quoted" value';
    const e = engine({ secrets: [secret] });
    e.service.bind("s_one", "t1", { ...(await e.site())!, result: { content: [{ type: "text", text: `key: ${secret}` }] } });
    expect((await e.start()).keeps).toBe(false);
    e.service.bind("s_one", "t3", (await e.site())!);
    expect((await e.start("t3")).keeps).toBe(true);
    expect((await e.ask("ui/set-view-state", { state: { typed: secret } }, "t3")).error?.code).toBe(-32602);
    await e.ask("ui/update-model-context", { structuredContent: { typed: secret } }, "t3");
    await fileWritesSettled();
    expect(files().length).toBe(1);
    expect(readFileSync(join(pagesDir(home, "s_one"), files()[0]!), "utf8")).not.toContain("dummy");
    expect(secretParts('{"access":"0123456789abcdef","type":"Bearer"}')).toEqual(['{"access":"0123456789abcdef","type":"Bearer"}', "0123456789abcdef"]);
  });

  test("the newest pages of a session, in files only the person can read, which go with the session", async () => {
    const page = (n: number): KeptPage => ({ v: 1, plugin: "acme", server: "acme-charts", tool: "plot", resourceUri: "ui://charts/p", input: { n }, result: { content: [] }, state: null });
    const { kept } = engine();
    for (let n = 0; n <= KEPT_PAGES_MAX; n++) { await kept.write("s_one", `c${n}`, page(n)); if (n === 0) await Bun.sleep(15); }
    await fileWritesSettled();
    expect(files().length).toBe(KEPT_PAGES_MAX);
    expect(await kept.read("s_one", "c0")).toBeUndefined();
    expect((await kept.read("s_one", `c${KEPT_PAGES_MAX}`))?.input).toEqual({ n: KEPT_PAGES_MAX });
    if (process.platform !== "win32") {
      expect(statSync(join(pagesDir(home, "s_one"), files()[0]!)).mode & 0o777).toBe(0o600);
      expect(statSync(pagesDir(home, "s_one")).mode & 0o777).toBe(0o700);
    }
    await expect(kept.write("s_one", "big", { ...page(0), input: { x: "é".repeat(600_000) } })).rejects.toThrow();
    expect(sessionSidePaths(home, { id: "s_one", kind: "coding" })).toContain(pagesDir(home, "s_one"));
  });
});
