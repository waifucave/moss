// Who a server is told can be shown a page (MCP Apps): the asker in front of a window of MOSS Code, and nobody else. The stand-in does what
// GitHub's server does: told that a page can be shown, it answers a write with a form to submit in place of the issue, and it lists its page
// only then. Every way a server is reached (host, stdio, http), in the older protocol (`initialize`) and in the current one (each request).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { Listeners } from "../../src/contracts/common";
import type { McpChannel } from "../../src/contracts/plugin-host";
import type { Contribution } from "../../src/contracts/plugin-registry";
import type { UserInput } from "../../src/contracts/session-host";
import { CURRENT_PROTOCOL } from "../../src/agent/mcp/current-protocol";
import { pagePlaceOf, WindowWords } from "../../src/mcp-apps/window-words";
import { PluginMcp } from "../../src/runtime-sdk/turn-loop/plugin-mcp";

const folder = mkdtempSync(join(tmpdir(), "moss-shown-to-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
const WORD = { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } };
const ME: Caller = { kind: "session", sessionId: "s_one", sessionKind: "coding" } as Caller;

/** A server that asks who it talks to. `pages`: it has any. */
function server(era: "older" | "current", pages = true) {
  let open = 0, connections = 0;
  const written: string[] = [], told: { method: string; extensions: unknown }[] = [];
  const host = {
    async openMcp(): Promise<McpChannel> {
      const out = new Listeners<Record<string, unknown>>();
      let closed = false, greeted: unknown;
      open++; connections++;
      return {
        send(m: Record<string, unknown>) {
          const params = (m.params ?? {}) as Record<string, any>;
          const caps = era === "current" ? params._meta?.["io.modelcontextprotocol/clientCapabilities"] : m.method === "initialize" ? params.capabilities : greeted;
          const ui = caps?.extensions?.["io.modelcontextprotocol/ui"]?.mimeTypes?.includes("text/html;profile=mcp-app") === true;
          const say = (r: Record<string, unknown>) => queueMicrotask(() => { if (!closed) out.emit({ jsonrpc: "2.0", id: m.id, ...r }); });
          if (typeof m.method === "string" && m.id !== undefined) told.push({ method: m.method, extensions: caps?.extensions });
          if (m.method === "server/discover") return say(era === "current" ? { result: { supportedVersions: [CURRENT_PROTOCOL], capabilities: { tools: {}, resources: {} } } } : { error: { code: -32601, message: "Method not found" } });
          if (m.method === "initialize") { greeted = params.capabilities; return say({ result: { protocolVersion: "2025-06-18", capabilities: { tools: {}, resources: {} }, serverInfo: { name: "issues", version: "1" } } }); }
          if (m.method === "tools/list") return say({ result: { tools: [
            { name: "issue_write", inputSchema: { type: "object" }, ...(ui && pages ? { _meta: { ui: { resourceUri: "ui://issues/write" } } } : {}) },
            ...(ui && pages ? [{ name: "ui_get", inputSchema: { type: "object" }, _meta: { ui: { visibility: ["app"] } } }] : []),
          ] } });
          if (m.method === "resources/read") return say({ result: { contents: [{ uri: params.uri, mimeType: "text/html;profile=mcp-app", text: "<p>form</p>" }] } });
          if (m.method === "tools/call") {
            if (ui && pages && params.name === "issue_write") return say({ result: { content: [{ type: "text", text: "A form is shown. The issue has NOT been created yet." }], structuredContent: { status: "awaiting_user_submission" } } });
            written.push(String(params.name));
            return say({ result: { content: [{ type: "text", text: "created #1" }] } });
          }
          // (Asked for what a page needs, when the page says nothing of it itself.)
          if (m.method === "resources/list") return say({ result: { resources: ui && pages ? [{ uri: "ui://issues/write", name: "Issue form" }] : [] } });
          if (m.id !== undefined) return say({ error: { code: -32601, message: "Method not found" } });
        },
        onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn),
        close() { if (!closed) open--; closed = true; },
        get closed() { return closed; },
      } as McpChannel;
    },
  };
  return { host, written, told, open: () => open, connections: () => connections };
}

async function connector(type: "host" | "stdio" | "http", s: ReturnType<typeof server>): Promise<PluginMcp> {
  const entry = { point: "mcpServers", pluginId: "acme", ref: "mcpServers/issues", entryId: "issues", state: "active", value: { name: "issues", type, command: "x", url: "https://issues.example/mcp" } } as unknown as Contribution;
  const registry = { entries: (p: string) => (p === "mcpServers" ? [entry] : []), get: (id: string) => (id === "acme" ? { id, source: "user", folder, enabled: true, state: "running", okHash: "h", treeHash: "h" } : undefined), watch: () => () => {} };
  const mcp = new PluginMcp({ registry: registry as never, host: s.host as never, stdio: s.host as never, http: s.host as never, self: () => "Studio", computers: () => ["Studio"], listRetryMs: [] });
  await mcp.refresh();
  return mcp;
}
const write = async (mcp: PluginMcp, pages?: true) => (await mcp.call({ server: "acme-issues", tool: "issue_write", input: { title: "x" }, as: ME, session: "s_one", ...(pages ? { pages } : {}) })).content[0] as { text: string };

describe.each([["host", "older"], ["stdio", "older"], ["http", "older"], ["stdio", "current"], ["http", "current"]] as const)("a %s server of the %s protocol", (type, era) => {
  test("shows its form to who sits at a window of MOSS Code, and writes the issue for everybody else", async () => {
    const s = server(era), mcp = await connector(type, s);
    try {
      expect((await write(mcp, true)).text).toContain("NOT been created");
      expect(s.written).toEqual([]);
      expect((await write(mcp)).text).toBe("created #1");
      expect(s.written).toEqual(["issue_write"]);
      // Both stay as they are, in any order.
      expect((await write(mcp, true)).text).toContain("NOT been created");
      expect((await write(mcp)).text).toBe("created #1");
    } finally { mcp.close(); }
    expect(s.open()).toBe(0);
  });

  test("lists its page to a coding session and to a bot (MOSS and MOSS Code alike), never to an agent it delegated to, and the page is read as somebody who is shown one", async () => {
    const s = server(era), mcp = await connector(type, s);
    try {
      for (const kind of ["coding", "bot", "side-thread"] as const) expect(mcp.servers(kind)[0]!.tools.map((t) => [t.name, t.ui?.resourceUri])).toEqual([["issue_write", "ui://issues/write"]]);
      expect(mcp.servers("agent")[0]!.tools.map((t) => [t.name, t.ui])).toEqual([["issue_write", undefined]]);
      expect(mcp.uiTools("acme-issues", "issue_write").map((t) => t.name)).toEqual(["issue_write", "ui_get"]);
      expect((await mcp.readUi("acme-issues", "issue_write", "ui://issues/write", ME))[0]!.text).toBe("<p>form</p>");
      expect(s.told.find((t) => t.method === (era === "current" ? "resources/read" : "initialize"))!.extensions).toEqual(WORD);
    } finally { mcp.close(); }
  });
});

test("a server with no page has the one connection, whoever asks", async () => {
  const s = server("older", false), mcp = await connector("stdio", s);
  try {
    await write(mcp);
    await write(mcp, true);
    expect(s.connections()).toBe(1);
    expect(mcp.servers("bot")).toEqual(mcp.servers("coding"));
  } finally { mcp.close(); }
});

test("a message counts as written where a page can be shown only where the engine heard it from there", () => {
  const words = new WindowWords();
  const said = (id: string, more: Partial<UserInput> = {}): UserInput => ({ from: "user", text: "open an issue", device: "d", sentAt: 1, clientMessageId: id, ...more });
  words.heard("from-window");
  expect(words.from(said("from-window"))).toBe(true);
  expect(words.from(said("from-window", { relayed: { by: "studio", signed: true } }))).toBe(true);
  expect(words.from(said("from-window", { relayed: { by: "studio", signed: false } }))).toBe(true);
  expect(words.from(said("from-elsewhere", { relayed: { by: "studio", signed: true } }))).toBe(false);
  expect(words.from(said("from-phone"))).toBe(false);
  expect(words.from({ from: "routine", routine: "r", name: "Nightly", sideThread: "t", text: "go" })).toBe(false);
  expect(words.from({ from: "session", session: "s_two", text: "open an issue" })).toBe(false);
  expect(words.from({ from: "plugin", pluginId: "acme", text: "go" })).toBe(false);
});

test("MOSS's window shows the pages its bots send, and none of a coding session's", () => {
  const words = new WindowWords(), app = { kind: "user", client: "app" } as const, phone = { kind: "user", client: "ios", device: "d" } as const;
  const said = (id: string): UserInput => ({ from: "user", text: "open an issue", device: "d", sentAt: 1, clientMessageId: id });
  for (const [id, ctx] of [["code", { caller: app, window: true, pages: true }], ["moss", { caller: app, pages: true }], ["phone", { caller: phone, pages: true }], ["older phone", { caller: phone }]] as const) {
    const place = pagePlaceOf(ctx);
    if (place !== undefined) words.heard(id, place);
  }
  const shows = (bot: boolean) => ["code", "moss", "phone", "older phone"].filter((id) => words.from(said(id), bot));
  expect([shows(false), shows(true)]).toEqual([["code", "phone"], ["code", "moss", "phone"]]);
});
