// A plugin tool's description by approval level (spec §5.2), over the REAL registry and PluginMcp with a stand-in for a
// stdio server (its channel, in this process): a tool whose `tools/list` entry carries
// `_meta["moss/descriptionByLevel"]` is served the text for the session's level, else `*`, else its own description; a
// tool without it is served exactly as before; an unknown level key or a text over a description's size refuses the field
// for that tool (said once in the plugin's log); the server's tools are listed once however many levels ask; and each
// `tools/call` carries the session's level as `_meta["moss/level"]` and the calling session as
// `_meta["moss/session"]`. A preloaded level-specific description can also be acknowledged by its digest.
// Temp homes, the fake approval broker and an in-memory secret store; nothing opens a window.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { inProcessBridgeServer } from "../../agents/bridge/in-process";
import { agentPluginTools } from "../../agents/plugin-reach";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import { LEVELS, type Caller } from "@waifucave/moss-protocol";
import { Listeners } from "../../contracts/common";
import type { McpChannel } from "../../contracts/plugin-host";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { openPluginRegistry } from "../../registry/open";
import { PluginMcp, localMcpRunner } from "../../runtime-sdk/turn-loop/plugin-mcp";
import { mergedServers, serversSignature } from "../../runtime-sdk/turn-loop/driver";
import { routedMcpServer } from "../../runtime-sdk/turn-loop/servers";
import { MCP_LIST_DESCRIPTION_MAX } from "../mcp-listing";

setDefaultTimeout(60_000);
const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const BOT = { kind: "session", sessionId: "b_alpha", botId: "alpha" } as unknown as Caller;
const SERVER = "levels-tools";

const PER_LEVEL = Object.fromEntries(LEVELS.map((l) => [l, `Text for ${l}.`]));
const SHORT_AND_STAR = { automatic: "The short list.", "*": "The full list." };

/** What the stand-in server lists, by tool name. */
function listed(extra: Record<string, unknown> = {}) {
  const tool = (name: string, description: string, meta?: Record<string, unknown>) => ({ name, description, inputSchema: { type: "object" }, ...(meta === undefined ? {} : { _meta: meta }) });
  return [
    tool("all5", "Plain all5.", { "moss/descriptionByLevel": PER_LEVEL }),
    tool("shortstar", "Plain shortstar.", { "moss/descriptionByLevel": SHORT_AND_STAR }),
    tool("onlyautomatic", "Plain onlyautomatic.", { "moss/descriptionByLevel": { automatic: "Only at automatic." } }),
    tool("plain", "Plain plain."),
    tool("otherMeta", "Plain otherMeta.", { somethingElse: 1 }),
    tool("badkey", "Plain badkey.", { "moss/descriptionByLevel": { automatic: "never served", expert: "an unknown level" } }),
    tool("toobig", "Plain toobig.", { "moss/descriptionByLevel": { "*": "x".repeat(MCP_LIST_DESCRIPTION_MAX + 1) } }),
    tool("atcap", "Plain atcap.", { "moss/descriptionByLevel": { "*": "y".repeat(MCP_LIST_DESCRIPTION_MAX) } }),
    ...Object.entries(extra).map(([n, d]) => tool(n, String(d))),
  ];
}

async function world(computers: string[] = ["Studio"], preload = false) {
  const home = mkdtempSync(join(tmpdir(), "moss-by-level-"));
  temps.push(home);
  const files: Record<string, unknown> = {
    "levels/moss.json": { manifest: 1, id: "levels", name: "levels", version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, contributes: { mcpServers: { tools: { type: "stdio", command: "bin/levels" } } } },
    "levels/bin/levels": "#!/bin/sh\n",
  };
  for (const [path, value] of Object.entries(files)) {
    mkdirSync(dirname(join(home, "plugins", path)), { recursive: true });
    writeFileSync(join(home, "plugins", path), typeof value === "string" ? value : JSON.stringify(value));
  }
  const broker = new FakeApprovalBroker({ clock: new FakeClock() });
  const opened = await openPluginRegistry({ mossHome: home, os: "linux", broker, secrets: new MemorySecretStore(), settleMs: 50 });
  for (let i = 0; i < 250 && opened.registry.get("levels") === undefined; i++) await Bun.sleep(20);
  const { card } = await opened.registry.installed("levels", "app");
  if (card !== undefined) {
    const shown = broker.cards().find((c) => c.id === card)!;
    await broker.answer(card, { optionId: "approve", hash: shown.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card)!, input: "click", at: Date.now() }, ...((shown.children ?? []).some((c) => c.checked) ? { children: shown.children!.filter((c) => c.checked).map((c) => c.id) } : {}) }, { role: "app" });
  }
  for (let i = 0; i < 250 && opened.registry.get("levels")?.state === "found"; i++) await Bun.sleep(20);
  const seen: { method: string; params: Record<string, unknown> | undefined }[] = [];
  const stdio = {
    async openMcp(): Promise<McpChannel> {
      const out = new Listeners<Record<string, unknown>>();
      let closed = false;
      const reply = (m: Record<string, unknown>) => queueMicrotask(() => { if (!closed) out.emit(m); });
      return {
        send(m: Record<string, unknown>) {
          if (typeof m.method === "string") seen.push({ method: m.method, params: m.params as Record<string, unknown> | undefined });
          if (m.method === "initialize") reply({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "levels", version: "1" } } });
          else if (m.method === "tools/list") reply({ jsonrpc: "2.0", id: m.id, result: { tools: listed() } });
          else if (m.method === "tools/call") reply({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "ran" }] } });
        },
        onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn),
        close() { closed = true; },
        get closed() { return closed; },
      } as unknown as McpChannel;
    },
  };
  const log: string[] = [];
  const pluginLog: string[] = [];
  const mcp = new PluginMcp({
    ...(preload ? { availability: (_server: string, name: string) => name === "shortstar" ? "always" as const : undefined } : {}),
    registry: opened.registry, host: {} as never, stdio: stdio as never, self: () => "Studio", computers: () => computers,
    log: (l) => log.push(l), pluginLog: (_id, l) => pluginLog.push(l),
  });
  await mcp.refresh();
  return { mcp, seen, log, pluginLog, registry: opened.registry, close: () => { mcp.close(); opened.close(); } };
}

const descriptionOf = (w: Awaited<ReturnType<typeof world>>, tool: string, level?: (typeof LEVELS)[number]) =>
  w.mcp.servers("bot", undefined, "alpha", level === undefined ? {} : { level }).find((s) => s.server === SERVER)?.tools.find((t) => t.name === tool)?.description;

describe("a plugin tool's description by level", () => {
  for (const level of LEVELS) {
    test(`at ${level} a tool with texts is served the ${level} text`, async () => {
      const w = await world();
      try {
        expect(descriptionOf(w, "all5", level)).toBe(`Text for ${level}.`);
      } finally { w.close(); }
    });
  }

  test("the server's tools are listed once, however many levels ask", async () => {
    const w = await world();
    try {
      for (const level of LEVELS) descriptionOf(w, "all5", level);
      expect(w.seen.filter((m) => m.method === "tools/list").length).toBe(1);
    } finally { w.close(); }
  });

  test("a server on two environments serves the same texts, with the environment field added", async () => {
    const w = await world(["Studio", "Laptop"]);
    try {
      const tools = w.mcp.servers("bot", undefined, "alpha", { level: "automatic" }).find((s) => s.server === SERVER)!.tools;
      expect(tools.find((t) => t.name === "shortstar")!.description).toBe("The short list.");
      expect(Object.keys((tools.find((t) => t.name === "shortstar")!.inputSchema.properties ?? {}) as object)).toContain("computer");
      expect(descriptionOf(w, "shortstar", "ask")).toBe("The full list.");
      expect(tools.find((t) => t.name === "plain")!.description).toBe("Plain plain.");
    } finally { w.close(); }
  });

  test("a level with no text of its own gets `*`, then the tool's own description", async () => {
    const w = await world();
    try {
      expect(descriptionOf(w, "shortstar", "automatic")).toBe("The short list.");
      for (const level of LEVELS.filter((l) => l !== "automatic")) expect(descriptionOf(w, "shortstar", level)).toBe("The full list.");
      // No level known (a caller with none): `*`, never a level's own text.
      expect(descriptionOf(w, "shortstar")).toBe("The full list.");
      // No `*`: the tool's own description.
      expect(descriptionOf(w, "onlyautomatic", "automatic")).toBe("Only at automatic.");
      expect(descriptionOf(w, "onlyautomatic", "ask")).toBe("Plain onlyautomatic.");
      expect(descriptionOf(w, "onlyautomatic")).toBe("Plain onlyautomatic.");
    } finally { w.close(); }
  });

  test("a tool without the field is served exactly as before, and a level change leaves the signature alone", async () => {
    const w = await world();
    try {
      for (const level of [undefined, ...LEVELS]) {
        expect(descriptionOf(w, "plain", level)).toBe("Plain plain.");
        expect(descriptionOf(w, "otherMeta", level)).toBe("Plain otherMeta.");
      }
      const tools = w.mcp.servers("bot", undefined, "alpha", { level: "automatic" }).find((s) => s.server === SERVER)!.tools;
      expect(tools.find((t) => t.name === "plain")!.description).toBe("Plain plain.");
      // The signature the driver compares at each turn's start: a level change moves it for no tool, so it never reopens a
      // runtime by itself; the text reaches the model when the runtime next opens.
      const at = (level: (typeof LEVELS)[number], names: string[]) => serversSignature(mergedServers(w.mcp.servers("bot", undefined, "alpha", { level }).map((s) => ({ ...s, tools: s.tools.filter((t) => names.includes(t.name)) }))));
      expect(at("ask", ["all5"])).toContain("all5");
      expect(at("ask", ["all5"])).toBe(at("automatic", ["all5"]));
      expect(at("ask", ["shortstar", "all5"])).toBe(at("accept-edits", ["shortstar", "all5"]));
      expect(at("ask", ["plain", "otherMeta"])).toBe(at("automatic", ["plain", "otherMeta"]));
    } finally { w.close(); }
  });

  test("an unknown level key is refused: the plain description is served and the plugin's log names the key once", async () => {
    const w = await world();
    try {
      for (const level of [undefined, ...LEVELS]) expect(descriptionOf(w, "badkey", level)).toBe("Plain badkey.");
      const said = w.pluginLog.filter((l) => l.includes("badkey"));
      expect(said.length).toBe(1);
      expect(said[0]).toContain("expert");
      // The same server listed again says nothing more.
      await w.mcp.refresh();
      await w.mcp.relist("levels", ["tools"]);
      expect(w.pluginLog.filter((l) => l.includes("badkey")).length).toBe(1);
    } finally { w.close(); }
  });

  test("a text over a description's size is refused, one of exactly that size is served", async () => {
    const w = await world();
    try {
      expect(descriptionOf(w, "toobig", "ask")).toBe("Plain toobig.");
      expect(w.pluginLog.some((l) => l.includes("toobig") && l.includes(String(MCP_LIST_DESCRIPTION_MAX)))).toBe(true);
      expect(descriptionOf(w, "atcap", "ask")?.length).toBe(MCP_LIST_DESCRIPTION_MAX);
      expect(w.pluginLog.some((l) => l.includes("atcap"))).toBe(false);
    } finally { w.close(); }
  });

  test("another environment's listing carries the plain description alone", async () => {
    const w = await world();
    try {
      const wire = JSON.stringify(w.mcp.listing());
      expect(wire).not.toContain("descriptionByLevel");
      expect(wire).not.toContain("The short list.");
      expect(wire).toContain("Plain shortstar.");
    } finally { w.close(); }
  });
});

describe("the session's level in a plugin tool call", () => {
  const callParams = (w: Awaited<ReturnType<typeof world>>) => w.seen.filter((m) => m.method === "tools/call").map((m) => m.params);

  test("only a preloaded description actually listed at the current level is acknowledged", async () => {
    const w = await world(["Studio"], true);
    try {
      let level: (typeof LEVELS)[number] = "ask";
      const def = w.mcp.servers("bot", undefined, "alpha", { level }).find((s) => s.server === SERVER)!;
      const routed = routedMcpServer({ server: def, runner: localMcpRunner(w.mcp, () => "Studio"), session: "b_alpha", as: BOT, level: () => level });
      const server = routed.instance as unknown as { listTools(): unknown; callTool(name: string, input: object, extra: object): Promise<unknown> };
      const call = (name = "shortstar") => server.callTool(name, {}, {});
      await call();
      expect(JSON.stringify(await server.listTools())).not.toContain("descriptionShown");
      await call();
      await call("all5"); // on demand
      level = "accept-edits"; // identical text, different level
      await call();
      level = "automatic";
      await call();
      const digest = createHash("sha256").update(JSON.stringify(["ask", "The full list."])).digest("hex");
      expect(callParams(w).map((p) => (p?._meta as Record<string, unknown>)["moss/descriptionShown"])).toEqual([undefined, digest, undefined, undefined, undefined]);
    } finally { w.close(); }
  });

  test("the in-process coding bridge acknowledges the original description before its plugin attribution", async () => {
    const w = await world(["Studio"], true);
    try {
      const source = agentPluginTools({
        servers: (kind, backend, bot, opts) => w.mcp.servers(kind, backend, bot, opts),
        registry: w.registry, runner: localMcpRunner(w.mcp, () => "Studio"), judge: async (_s, _ctx, c) => ({ allowed: true, input: c.input }),
      });
      const session = { id: "s_code", kind: "coding", backend: "moss-code", computer: "Studio", root: tmpdir(), descriptionLevel: "automatic" } as const;
      const bridge = await inProcessBridgeServer({
        sessionInfo: () => ({}), tools: async (id) => ({ tools: await source.tools(id, session), instructions: "" }),
        call: (id, c, shown) => source.call(id, c, { session, computer: "Studio", origin: "user", ...(shown ? { descriptionShown: shown } : {}) }),
        sendMessage: async () => {}, listSessions: async () => ({ sessions: [] }), glossary: async () => ({ results: [], loaded: [] }),
      }, { sessionId: session.id, name: "bridge", live: () => true });
      const server = bridge.instance as unknown as { listTools(): { name: string; description: string }[]; callTool(name: string, input: object): Promise<unknown> };
      const tools = await server.listTools();
      const tool = tools.find((t) => t.name === `${SERVER}__shortstar`)!;
      expect(tool.description).toBe("The short list. (from the plugin levels)");
      expect(tool).not.toHaveProperty("descriptionDigest");
      await server.callTool(tool.name, {});
      const digest = createHash("sha256").update(JSON.stringify(["automatic", "The short list."])).digest("hex");
      expect(callParams(w)).toEqual([{ name: "shortstar", arguments: {}, _meta: { "moss/session": "s_code", "moss/level": "automatic", "moss/descriptionShown": digest } }]);
    } finally { w.close(); }
  });

  test("each call carries `moss/level` and the calling session in `_meta`, nothing else", async () => {
    const w = await world();
    try {
      for (const level of LEVELS) await w.mcp.call({ server: SERVER, tool: "plain", input: { a: 1 }, as: BOT, session: "b_alpha", sessionLevel: level });
      expect(callParams(w)).toEqual(LEVELS.map((level) => ({ name: "plain", arguments: { a: 1 }, _meta: { "moss/level": level, "moss/session": "b_alpha" } })));
    } finally { w.close(); }
  });

  test("a call with no level still carries the calling session", async () => {
    const w = await world();
    try {
      await w.mcp.call({ server: SERVER, tool: "plain", input: { a: 1 }, as: BOT, session: "b_alpha" });
      expect(callParams(w)).toEqual([{ name: "plain", arguments: { a: 1 }, _meta: { "moss/session": "b_alpha" } }]);
    } finally { w.close(); }
  });

  test("the runner and the session's routed server pass the level as it is at each call", async () => {
    const w = await world();
    try {
      const runner = localMcpRunner(w.mcp, () => "Studio");
      let now: (typeof LEVELS)[number] | undefined = "automatic";
      const server = routedMcpServer({ server: w.mcp.servers("bot", undefined, "alpha").find((s) => s.server === SERVER)!, runner, session: "b_alpha", as: BOT, level: () => now });
      const call = () => (server.instance as unknown as { callTool(name: string, args: unknown, extra: unknown): Promise<unknown> }).callTool("plain", {}, {});
      await call();
      now = "ask";
      await call();
      now = undefined;
      await call();
      expect(callParams(w)).toEqual([
        { name: "plain", arguments: {}, _meta: { "moss/level": "automatic", "moss/session": "b_alpha" } },
        { name: "plain", arguments: {}, _meta: { "moss/level": "ask", "moss/session": "b_alpha" } },
        { name: "plain", arguments: {}, _meta: { "moss/session": "b_alpha" } },
      ]);
    } finally { w.close(); }
  });
});
