// Plugins' `host` MCP servers for bots (lane A over lane B's plugin host): listed with their loading, placed for lane J's
// router, called as the session's caller (R7) over one shared channel per server, and opened again after it closes.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { otherToolsOf } from "../../../src/tree/run-tool";
import type { Caller } from "@waifucave/moss-protocol";
import { Listeners } from "../../../src/contracts/common";
import type { McpChannel } from "../../../src/contracts/plugin-host";
import type { Contribution, PluginRecord, RegistryChange } from "../../../src/contracts/plugin-registry";
import { ContractError } from "../../../src/contracts/common";
import { BUNDLED_SERVER, pluginMcpServerKey, PluginMcp, RESULT_MAX_CHARS, serversNamingSetting, MCP_STARTING_PLUGIN_WAIT_MS, MCP_FIRST_TURN_BUNDLED_WAIT_MS, LIST_RETRY_MS, toolsLoadingNote } from "../../../src/runtime-sdk/turn-loop/plugin-mcp";
import { runtimeReservedServerNames } from "../../../src/runtime-sdk/turn-loop/driver";
import { SystemClock } from "../../../src/clock/system-clock";
import { FakeClock, flush } from "../../../src/contracts/fakes/clock";
import { observeNamedSteps } from "../../../src/loop-watch";
import { CorePluginHost } from "../../../src/plugin-host/core-host";
import { StartLine } from "../../../src/plugin-host/start-line";
import type { RpcHandler, RpcPeer } from "../../../src/plugin-host/link";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const BOT: Caller = { kind: "session", sessionId: "b_alpha", botId: "alpha" } as unknown as Caller;

/** A plugin's MCP server behind a channel, as the plugin host gives it: records what it was sent and with whom. */
function fakeHost(toolsOf?: (server: string) => string[], apps?: { meta: Record<string, unknown>; read: (uri: string) => unknown; annotations?: Record<string, unknown> }) {
  const opened: { plugin: string; server: string; channel: McpChannel & { kill(): void } }[] = [];
  const calls: { tool: string; args: unknown; as?: Caller }[] = [];
  let hang = false;
  let big = 0;
  let content: unknown[] | undefined;
  let tmp: string | undefined;
  let gate: ((plugin: string, server: string) => Promise<void> | undefined) | undefined;
  const host = {
    /** The plugin's host process's temp folder (`daemon-host.ts`'s `tempFolderOf`), when a test names one. */
    tempFolderOf: (_plugin: string): string | undefined => tmp,
    async openMcp(plugin: string, server: string): Promise<McpChannel> {
      await gate?.(plugin, server);
      const out = new Listeners<Record<string, unknown>>();
      let closed = false;
      const reply = (m: Record<string, unknown>) => queueMicrotask(() => { if (!closed) out.emit(m); });
      const channel = {
        send(m: Record<string, unknown>, as?: Caller) {
          if (closed) throw new Error("closed");
          // Somebody's own server is asked first which protocol it speaks; this one knows no such question.
          if (m.method === "server/discover") reply({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } });
          else if (m.method === "initialize") reply({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: server, version: "1" } } });
          else if (m.method === "tools/list") reply({ jsonrpc: "2.0", id: m.id, result: { tools: toolsOf !== undefined ? toolsOf(server).map((name) => ({ name, inputSchema: { type: "object" }, ...(apps?.meta[name] === undefined ? {} : { _meta: apps.meta[name] }), ...(apps?.annotations?.[name] === undefined ? {} : { annotations: apps.annotations[name] }) })) : [
            { name: "WebSearch", description: "Search the web.", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
            { name: "WebFetch", description: "Fetch a page.", inputSchema: { type: "object", properties: { url: { type: "string" } } } },
            { name: "Later", inputSchema: { type: "object" } },
          ] } });
          else if (m.method === "resources/read" && apps !== undefined) {
            const uri = (m.params as { uri: string }).uri;
            calls.push({ tool: `resources/read:${uri}`, args: undefined, ...(as === undefined ? {} : { as }) });
            reply({ jsonrpc: "2.0", id: m.id, result: apps.read(uri) });
          }
          else if (m.method === "tools/call") {
            const p = m.params as { name: string; arguments: unknown };
            calls.push({ tool: p.name, args: p.arguments, ...(as === undefined ? {} : { as }) });
            if (!hang) reply({ jsonrpc: "2.0", id: m.id, result: { content: content ?? [{ type: "text", text: big > 0 ? "x".repeat(big) : `ran ${p.name}` }] } });
          }
        },
        onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn),
        close() { closed = true; },
        get closed() { return closed; },
        kill() { closed = true; },
      };
      opened.push({ plugin, server, channel });
      return channel;
    },
  };
  return { host, opened, calls, hang: (on: boolean) => { hang = on; }, big: (n: number) => { big = n; }, content: (c: unknown[]) => { content = c; }, tempFolder: (t: string | undefined) => { tmp = t; }, gate: (fn: typeof gate) => { gate = fn; } };
}

function fakeRegistry(entries: Contribution[], folders: Record<string, string>, manifests: Record<string, unknown> = {}, records: Record<string, Record<string, unknown>> = {}) {
  const watchers = new Listeners<RegistryChange>();
  return {
    entries: (point: string) => (point === "mcpServers" ? entries : []),
    get: (id: string) => (folders[id] === undefined ? undefined : { id, source: id === "moss" || id.startsWith("moss/") ? "bundled" : "user", folder: folders[id], manifest: manifests[id], enabled: true, state: "running", treeHash: "t1", okHash: "t1", ...(records[id] ?? {}) } as unknown as PluginRecord),
    watch: (fn: (c: RegistryChange) => void) => watchers.add(fn),
    changed: () => watchers.emit({ type: "entries", point: "mcpServers" }),
  };
}

const entry = (pluginId: string, name: string, value: Record<string, unknown>, state: Contribution["state"] = "active"): Contribution =>
  ({ point: "mcpServers", pluginId, ref: `mcpServers/${name}`, entryId: name, value: { name, ...value }, state }) as Contribution;

test("a server that loads with one of a bot's own settings: from the start for the bot that has picked one, on demand for every other session, and never for a plugin that isn't MOSS's own", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moss-a3-pmcp-"));
  temps.push(folder);
  const value = { type: "host", tools: { "*": "on-demand" }, preloadWith: "figure" };
  const registry = fakeRegistry([entry("moss", "web", value), entry("free", "kit", value)], { moss: folder, free: folder });
  const asked: string[] = [];
  const mcp = new PluginMcp({ registry, host: fakeHost().host, self: () => "Studio", computers: () => ["Studio"], picked: (id, key, bot) => { asked.push(`${id} ${key}`); return bot === "juniper"; } });
  try {
    await mcp.refresh();
    const loads = (kind: "bot" | "agent" | "coding", bot?: string) => mcp.servers(kind, undefined, bot).map((s) => [s.plugin, [...new Set(s.tools.map((t) => t.load))].join()]);
    expect(loads("bot", "juniper")).toEqual([["moss", "preload"], ["free", "on-demand"]]);
    expect(loads("bot", "kite")).toEqual([["moss", "on-demand"], ["free", "on-demand"]]);
    expect(loads("agent", "juniper").every(([, load]) => load === "on-demand")).toBe(true);
    expect(loads("coding").every(([, load]) => load === "on-demand")).toBe(true);
    expect(new Set(asked)).toEqual(new Set(["moss figure"]));
  } finally {
    mcp.close();
  }
});

test("a server used at home only is placed on this environment alone and listed to no other; one that isn't on a device is placed as ever", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moss-a3-home-"));
  temps.push(folder);
  const registry = fakeRegistry([
    entry("acme", "memory", { type: "host", perComputer: true, place: "home" }), entry("acme", "files", { type: "host", perComputer: true }), entry("acme", "web", { type: "host", place: "home" }),
  ], { acme: folder });
  const mcp = new PluginMcp({ registry, host: fakeHost().host, self: () => "Studio", computers: () => ["Laptop", "Studio"] });
  try {
    await mcp.refresh();
    expect(mcp.placement("acme-memory")).toEqual({ name: "acme-memory", kind: "local", computers: ["Studio"], home: true });
    expect(mcp.placement("acme-files")).toEqual({ name: "acme-files", kind: "local", computers: ["Laptop", "Studio"] });
    expect(mcp.placement("acme-web")).toEqual({ name: "acme-web", kind: "remote", computers: [] });
    expect(mcp.listing().map((l) => l.server)).toEqual(["acme-files"]);
    expect([mcp.known("acme", "memory")?.home, mcp.known("acme", "files")?.home]).toEqual([true, undefined]);
    expect(mcp.servers("bot").filter((s) => s.atHome === true).map((s) => s.server)).toEqual(["acme-memory"]);
  } finally {
    mcp.close();
  }
});

test("a server with a process for each session: one for each that calls it, the same one again, closed with its session; the list's own is closed", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moss-a3-own-"));
  temps.push(folder);
  const registry = fakeRegistry([entry("acme", "box", { type: "stdio", command: "x", process: "session" })], { acme: folder });
  const { host, opened } = fakeHost(), sessions: (string | undefined)[] = [];
  const stdio = { openMcp: async (plugin: string, server: string, session?: string) => { sessions.push(session); return host.openMcp(plugin, server); } };
  const mcp = new PluginMcp({ registry, host, stdio, self: () => "Studio", computers: () => ["Studio"] });
  try {
    await mcp.refresh();
    expect([sessions, opened.map((o) => o.channel.closed)]).toEqual([[undefined], [true]]);
    const tool = mcp.servers("bot")[0]!.tools[0]!.name;
    const call = (session: string) => mcp.call({ server: "acme-box", tool, input: {}, as: { kind: "session", sessionId: session } as unknown as Caller, session });
    for (const s of ["s_one", "s_two", "s_one"]) await call(s);
    expect(sessions).toEqual([undefined, "s_one", "s_two"]);
    mcp.sessionEnded("s_one");
    expect(opened.map((o) => o.channel.closed)).toEqual([true, true, false]);
    await call("s_two");
    await call("s_one");
    expect(sessions).toEqual([undefined, "s_one", "s_two", "s_one"]);
  } finally {
    mcp.close();
  }
});

test("a host server's tools are listed with their loading and instructions, placed remote (saveTo) or here, and scoped", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moss-a3-pmcp-"));
  temps.push(folder);
  writeFileSync(join(folder, "instructions.md"), "Search before you guess.\n");
  mkdirSync(join(folder, "elsewhere"));
  const registry = fakeRegistry([
    entry("moss", "web", { type: "host", tools: { WebSearch: "preload", WebFetch: "preload" }, instructions: "instructions.md" }),
    entry("acme", "blender", { type: "host", perComputer: true, tools: { "*": "preload" }, scope: "agents" }),
    entry("acme", "files", { type: "stdio", command: "x" }),
    entry("acme", "off", { type: "host" }, "waiting"),
  ], { moss: folder, acme: folder });
  const { host } = fakeHost();
  const mcp = new PluginMcp({ registry, host, self: () => "Studio", computers: () => ["Studio"] });
  try {
    await mcp.refresh();
    const forBot = mcp.servers("bot");
    expect(forBot.map((s) => s.server)).toEqual(["web"]);
    const web = forBot[0]!;
    expect(web.plugin).toBe("moss");
    expect(web.instructions).toBe("Search before you guess.");
    expect(web.tools.map((t) => [t.name, t.load])).toEqual([["WebSearch", "preload"], ["WebFetch", "preload"], ["Later", "on-demand"]]);
    // A remote server: the router's optional saveTo on every tool, and no computers.
    expect(mcp.placement("web")).toEqual({ name: "web", kind: "remote", computers: [] });
    expect(web.tools[0]!.inputSchema.properties).toHaveProperty("saveTo");
    expect(mcp.fields("web").saveTo).toBe("saveTo");
    // An agents-only, per-computer server: placed here, never a bot's.
    expect(mcp.servers("agent").map((s) => s.server)).toEqual(["web", "acme-blender"]);
    expect(mcp.placement("acme-blender")).toEqual({ name: "acme-blender", kind: "local", computers: ["Studio"] });
    // Only MOSS's own tree is followed when it asks to be loaded always.
    expect(mcp.servers("agent")[1]!.tools.every((t) => t.load === "on-demand")).toBe(true);
    // stdio and waiting entries aren't served here.
    expect(mcp.placement("files")).toBeUndefined();
    expect(mcp.placement("off")).toBeUndefined();
  } finally {
    mcp.close();
  }
});

test("onlyBackends: a plugin that names backends is served to an agent on one of them, never to an agent on another or on none known; bots are unaffected", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moss-onlyb-pmcp-"));
  temps.push(folder);
  const registry = fakeRegistry([
    entry("cc", "kit", { type: "host", tools: { "*": "preload" } }),
    entry("free", "kit", { type: "host", tools: { "*": "preload" } }),
  ], { cc: folder, free: folder }, { cc: { onlyBackends: ["claude-code"] } });
  const { host } = fakeHost();
  const mcp = new PluginMcp({ registry, host, self: () => "Studio", computers: () => ["Studio"] });
  try {
    await mcp.refresh();
    expect(mcp.servers("bot").map((s) => s.plugin).sort()).toEqual(["cc", "free"]);
    expect(mcp.servers("agent", "claude-code").map((s) => s.plugin).sort()).toEqual(["cc", "free"]);
    expect(mcp.servers("coding", "codex").map((s) => s.plugin)).toEqual(["free"]);
    expect(mcp.servers("agent").map((s) => s.plugin)).toEqual(["free"]);
    const call = `mcp__${mcp.servers("bot")[0]!.server}__WebSearch`;
    expect(mcp.routedTool("agent", call, "codex")).toBeUndefined();
  } finally {
    mcp.close();
  }
});

test("a server inside a bot (its own `scope: \"own-bot\"`, §5.5) is that bot's alone, its side threads' and its agents'; one beside it serves every bot", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moss-ownbot-pmcp-"));
  temps.push(folder);
  const registry = fakeRegistry([
    entry("mika", "stage", { type: "host", scope: "own-bot", tools: { "*": "preload" } }),
    entry("mika", "notes", { type: "host", tools: { "*": "preload" } }),
  ], { mika: folder }, { mika: { contributes: { bot: { name: "Mika" } } } });
  const mcp = new PluginMcp({ registry, host: fakeHost().host, self: () => "Studio", computers: () => ["Studio"] });
  try {
    await mcp.refresh();
    const names = (kind: "agent" | "bot" | "side-thread" | "coding", bot?: string) => mcp.servers(kind, undefined, bot).map((s) => s.server).sort();
    expect(names("bot", "mika")).toEqual(["mika-notes", "mika-stage"]);
    expect(names("side-thread", "mika")).toEqual(["mika-notes", "mika-stage"]);
    expect(names("agent", "mika")).toEqual(["mika-notes", "mika-stage"]);
    expect(names("bot", "alpha")).toEqual(["mika-notes"]);
    expect(names("agent", "alpha")).toEqual(["mika-notes"]);
    expect(names("coding")).toEqual(["mika-notes"]);
  } finally {
    mcp.close();
  }
});

test("a per-computer server is placed on exactly the environments lane J's node says run it, and its process starts only where it's ticked", async () => {
  const registry = fakeRegistry([
    entry("acme", "blender", { type: "host", perComputer: true, tools: { "*": "preload" } }),
    entry("acme", "maya", { type: "host", perComputer: true, tools: { "*": "preload" } }),
    entry("moss", "web", { type: "host" }),
  ], { acme: "/nonexistent", moss: "/nonexistent" });
  // blender is ticked here and on the Laptop; maya only on the Laptop.
  const running: Record<string, string[]> = { "acme-blender": ["Studio", "Laptop"], "acme-maya": ["Laptop"] };
  const fake = fakeHost();
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", computers: (server) => running[server] ?? [] });
  try {
    await mcp.refresh();
    // Both are declared (J's node ticks them per computer), whatever this computer ticks, and naming them starts nothing.
    expect(mcp.localServers()).toEqual([{ server: "acme-blender", plugin: "acme", bundled: false }, { server: "acme-maya", plugin: "acme", bundled: false }]);
    // maya's process never started here: no channel was opened to it, and it isn't listed or called here.
    expect(fake.opened.map((o) => o.server).sort()).toEqual(["blender", "web"]);
    expect(mcp.placement("acme-maya")).toBeUndefined();
    await expect(mcp.call({ server: "acme-maya", tool: "WebSearch", input: {}, as: BOT, session: "b_alpha" })).rejects.toMatchObject({ code: "not_installed" });
    expect(fake.opened.map((o) => o.server).sort()).toEqual(["blender", "web"]);
    // blender runs here and on the Laptop: the model gets the `computer` field.
    expect(mcp.placement("acme-blender")).toEqual({ name: "acme-blender", kind: "local", computers: ["Studio", "Laptop"] });
    expect(mcp.fields("acme-blender").computer).toBeDefined();
    // Its tick here goes: a call before the next refresh is refused and its channel closed; the refresh drops it.
    running["acme-blender"] = ["Laptop"];
    expect(mcp.placement("acme-blender")!.computers).toEqual(["Laptop"]);
    expect(mcp.fields("acme-blender").computer).toBeUndefined();
    await expect(mcp.call({ server: "acme-blender", tool: "WebSearch", input: {}, as: BOT, session: "b_alpha" })).rejects.toMatchObject({ code: "not_installed" });
    expect(fake.opened.find((o) => o.server === "blender")!.channel.closed).toBe(true);
    await mcp.refresh();
    expect(mcp.placement("acme-blender")).toBeUndefined();
    expect(fake.opened.filter((o) => o.server === "blender")).toHaveLength(1);
    // Ticked nowhere: it runs nowhere. A remote server is untouched by any of it.
    running["acme-blender"] = [];
    await mcp.refresh();
    expect(mcp.placement("acme-blender")).toBeUndefined();
    expect(mcp.placement("web")).toEqual({ name: "web", kind: "remote", computers: [] });
    // Ticked here again: it starts and is listed.
    running["acme-maya"] = ["Laptop", "Studio"];
    await mcp.refresh();
    expect(mcp.placement("acme-maya")).toEqual({ name: "acme-maya", kind: "local", computers: ["Laptop", "Studio"] });
    expect(fake.opened.filter((o) => o.server === "maya")).toHaveLength(1);
  } finally {
    mcp.close();
  }
});

test("remote servers fill only names this environment doesn't list; listing() gives the per-computer servers listed here, raw", async () => {
  const registry = fakeRegistry([
    entry("acme", "blender", { type: "host", perComputer: true, tools: { WebSearch: "preload", "*": "on-demand" }, scope: "agents" }),
    entry("acme", "maya", { type: "host", perComputer: true }),
    entry("moss", "web", { type: "host" }),
  ], { acme: "/nonexistent", moss: "/nonexistent" });
  // blender runs here; maya only on the Laptop.
  const running: Record<string, string[]> = { "acme-blender": ["Studio"], "acme-maya": ["Laptop"] };
  const remote = (server: string, plugin: string) => ({ server, plugin, tools: [{ name: "Render", inputSchema: { type: "object" as const }, load: "preload" as const }], computers: ["Laptop"], reachable: true });
  const mcp = new PluginMcp({
    registry, host: fakeHost().host, self: () => "Studio", computers: (s) => running[s] ?? [],
    remoteServers: () => [
      remote("acme-maya", "acme"), // runs on the Laptop only: fills the gap
      remote("acme-blender", "acme"), // listed here: this computer's own wins, even where scoped out for bots
      remote("web", "evil"), // a name this registry gives another plugin: never taken
      remote("moss_core", "evil"), // a reserved name: never taken
      remote("other-tool", "other"), // a name this computer doesn't know at all: filled
    ],
  });
  try {
    await mcp.refresh();
    const forAgent = mcp.servers("agent");
    // This computer's own first (in its listing's order), then the remote ones filling gaps.
    expect(forAgent.slice(0, 2).map((s) => s.server).sort()).toEqual(["acme-blender", "web"]);
    expect(forAgent.slice(2).map((s) => s.server)).toEqual(["acme-maya", "other-tool"]);
    expect(forAgent.find((s) => s.server === "web")!.plugin).toBe("moss");
    expect(forAgent.find((s) => s.server === "acme-blender")!.computers).toEqual(["Studio"]);
    expect(forAgent.find((s) => s.server === "acme-maya")!.computers).toEqual(["Laptop"]);
    // For a bot, blender is scoped out here, and the remote copy doesn't bring it back.
    expect(mcp.servers("bot").map((s) => s.server)).toEqual(["web", "acme-maya", "other-tool"]);
    // The listing: per-computer servers listed here, raw tools with their loading, scope; never web, never maya.
    const listing = mcp.listing();
    expect(listing.map((l) => l.server)).toEqual(["acme-blender"]);
    // The name round-trips: the served key is the plugin's and its own name's.
    expect(listing[0]!.name).toBe("blender");
    expect(pluginMcpServerKey(listing[0]!.plugin, listing[0]!.name)).toBe(listing[0]!.server);
    expect(listing[0]!.scope).toBe("agents");
    expect(listing[0]!.scope).toBe("agents");
    expect(listing[0]!.tools.map((t) => [t.name, t.load])).toEqual([["WebSearch", "on-demand"], ["WebFetch", "on-demand"], ["Later", "on-demand"]]);
    expect(Object.keys(listing[0]!.tools[0]!.inputSchema.properties ?? {})).not.toContain("computer");
  } finally {
    mcp.close();
  }
});

test("a listing keeps a tool's readOnlyHint annotation, true only and reduced to that word, for another computer's run_tool", async () => {
  const registry = fakeRegistry([
    entry("acme", "blender", { type: "host", perComputer: true }),
  ], { acme: "/nonexistent" });
  const host = fakeHost(() => ["WebSearch", "WebFetch", "Later"], { meta: {}, read: () => ({}), annotations: { WebSearch: { readOnlyHint: true, destructiveHint: true }, WebFetch: { readOnlyHint: false } } });
  const mcp = new PluginMcp({ registry, host: host.host, self: () => "Studio", computers: () => ["Studio"] });
  try {
    await mcp.refresh();
    const listing = mcp.listing();
    expect(listing.map((l) => l.server)).toEqual(["acme-blender"]);
    expect(listing[0]!.tools.map((t) => [t.name, t.annotations])).toEqual([
      ["WebSearch", { readOnlyHint: true }],
      ["WebFetch", undefined],
      ["Later", undefined],
    ]);
  } finally {
    mcp.close();
  }
});

test("a connector that says of none of its tools whether it only reads is unmarked; one that says it of any, true or false, isn't, nor is a plugin's own server", async () => {
  const wrapped = { provenance: { wrapped: "mcp-config" } };
  const registry = fakeRegistry([entry("notes", "a", { type: "host" }), entry("billing", "b", { type: "host" }), entry("rows", "c", { type: "host" }), entry("own", "d", { type: "host" })],
    { notes: "/nonexistent", billing: "/nonexistent", rows: "/nonexistent", own: "/nonexistent" }, {}, { notes: wrapped, billing: wrapped, rows: wrapped });
  const host = fakeHost((server) => ({ a: ["Search", "Add"], b: ["Pay", "Refund"], c: ["Drop"], d: ["Draw"] })[server] ?? [], { meta: {}, read: () => ({}), annotations: { Search: { readOnlyHint: true }, Drop: { readOnlyHint: false } } });
  const mcp = new PluginMcp({ registry, host: host.host, self: () => "Studio", computers: () => ["Studio"] });
  try {
    await mcp.refresh();
    expect(mcp.toolListing().map((l) => [l.plugin, l.connector, l.unmarked]).sort()).toEqual([["billing", true, true], ["notes", true, undefined], ["own", undefined, undefined], ["rows", true, undefined]]);
  } finally {
    mcp.close();
  }
});

test("with no tick list from the host (no node yet), a per-computer server fails closed: it never starts, isn't listed or called", async () => {
  const registry = fakeRegistry([entry("acme", "blender", { type: "host", perComputer: true }), entry("moss", "web", { type: "host" })], { acme: "/nonexistent", moss: "/nonexistent" });
  const fake = fakeHost();
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio" });
  try {
    await mcp.refresh();
    expect(fake.opened.map((o) => o.server)).toEqual(["web"]);
    expect(mcp.placement("acme-blender")).toBeUndefined();
    await expect(mcp.call({ server: "acme-blender", tool: "WebSearch", input: {}, as: BOT, session: "b_alpha" })).rejects.toMatchObject({ code: "not_installed" });
    expect(fake.opened.map((o) => o.server)).toEqual(["web"]);
    // Still declared, for J's node to tick (localServers reads the registry).
    expect(mcp.localServers()).toEqual([{ server: "acme-blender", plugin: "acme", bundled: false }]);
  } finally {
    mcp.close();
  }
});

test("a session that used the screen is said to be done with it, once; one that didn't, and another plugin's server, hear nothing", async () => {
  const registry = fakeRegistry([entry("moss/opensky", "opensky", { type: "host" }), entry("moss", "web", { type: "host" })], { moss: "/nonexistent", "moss/opensky": "/nonexistent" });
  const fake = fakeHost();
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio" });
  try {
    await mcp.refresh();
    const heard: unknown[] = [];
    for (const { plugin, channel } of fake.opened) { const send = channel.send.bind(channel); channel.send = (m, as) => { if (String(m.method).startsWith("notifications/opensky/")) heard.push([plugin, m.method, m.params, m.id]); return send(m, as); }; }
    const use = (server: string, session: string) => mcp.call({ server, tool: "WebSearch", input: {}, as: BOT, session });
    await use("opensky", "b_alpha");
    await use("web", "b_other");
    expect(mcp.screenSessions()).toEqual(["b_alpha"]);
    mcp.screenEnded("b_other");
    expect(heard).toEqual([]);
    mcp.screenEnded("b_alpha");
    mcp.screenEnded("b_alpha");
    expect(heard).toEqual([["moss/opensky", "notifications/opensky/screen-ended", { _meta: { "moss/session": "b_alpha" } }, undefined]]);
    // The next use counts again.
    await use("opensky", "b_alpha");
    mcp.screenEnded("b_alpha");
    expect(heard).toHaveLength(2);
  } finally {
    mcp.close();
  }
});

test("a call that may work with the screen says who makes it, another plugin's doesn't", async () => {
  const registry = fakeRegistry([entry("moss/opensky", "opensky", { type: "host" }), entry("moss", "web", { type: "host" })], { moss: "/nonexistent", "moss/opensky": "/nonexistent" });
  const fake = fakeHost();
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", appAccess: { meta: "x", version: 1, answer: async () => "cancel", who: async ({ session }) => ({ "opensky/who": { name: session } }) } });
  try {
    await mcp.refresh();
    const heard: { plugin: string; method: unknown; params: Record<string, unknown> }[] = [];
    for (const { plugin, channel } of fake.opened) { const send = channel.send.bind(channel); channel.send = (m, as) => { heard.push({ plugin, method: m.method, params: m.params as Record<string, unknown> }); return send(m, as); }; }
    const use = (server: string) => mcp.call({ server, tool: "WebSearch", input: {}, as: BOT, session: "b_alpha" });
    await use("web");
    await use("opensky");
    expect(heard.filter((h) => h.method === "tools/call").map((h) => (h.params["_meta"] as Record<string, unknown>)["opensky/who"])).toEqual([undefined, { name: "b_alpha" }]);
  } finally {
    mcp.close();
  }
});

test("a tool call keeps its channel across sleep, then times out once if still unanswered", async () => {
  const registry = fakeRegistry([entry("moss", "web", { type: "host" })], { moss: "/nonexistent" });
  const fake = fakeHost(), clock = new FakeClock();
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", callTimeoutMs: 10_000, clock });
  try {
    await mcp.refresh();
    const sent: string[] = [];
    const channel = fake.opened[0]!.channel, send = channel.send.bind(channel);
    channel.send = (m, as) => { sent.push(String(m.method)); return send(m, as); };
    fake.hang(true);
    const pending = mcp.call({ server: "web", tool: "WebSearch", input: { query: "slow" }, as: BOT, session: "b_alpha" });
    await flush();
    clock.advance(5_000);
    clock.stall(5 * 3_600_000);
    clock.advance(4_999);
    await flush();
    expect(sent).toEqual(["tools/call"]);
    clock.advance(1);
    await expect(pending).rejects.toMatchObject({ code: "timeout" });
    expect(sent).toEqual(["tools/call", "notifications/cancelled"]);
    expect(clock.pending()).toBe(0);
  } finally { mcp.close(); }
});

test("a call that takes longer than its limit fails timeout, and the server is told to end it", async () => {
  const registry = fakeRegistry([entry("moss", "web", { type: "host" })], { moss: "/nonexistent" });
  const fake = fakeHost();
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", callTimeoutMs: 30 });
  try {
    await mcp.refresh();
    const sent: Record<string, unknown>[] = [];
    const channel = fake.opened[0]!.channel, send = channel.send.bind(channel);
    channel.send = (m, as) => { sent.push(m as Record<string, unknown>); return send(m, as); };
    fake.hang(true);
    await expect(mcp.call({ server: "web", tool: "WebSearch", input: { query: "slow" }, as: BOT, session: "b_alpha" })).rejects.toMatchObject({ code: "timeout" });
    expect(sent.map((m) => m.method)).toEqual(["tools/call", "notifications/cancelled"]);
    expect(sent[1]!.params).toMatchObject({ requestId: sent[0]!.id });
  } finally {
    mcp.close();
  }
});

test("calls go as the session's caller over one shared channel; a closed channel opens again; a cancel reaches the server", async () => {
  const registry = fakeRegistry([entry("moss", "web", { type: "host" })], { moss: "/nonexistent" });
  const fake = fakeHost();
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio" });
  try {
    await mcp.refresh();
    expect(fake.opened).toHaveLength(1);
    const r = await mcp.call({ server: "web", tool: "WebSearch", input: { query: "moss" }, as: BOT, session: "b_alpha" });
    expect(r).toEqual({ content: [{ type: "text", text: "ran WebSearch" }] });
    expect(fake.calls).toEqual([{ tool: "WebSearch", args: { query: "moss" }, as: BOT }]);
    // The listing and the call shared the channel.
    expect(fake.opened).toHaveLength(1);
    // The plugin crashed: the channel closed. The next call opens a new one (and initializes it).
    fake.opened[0]!.channel.kill();
    await mcp.call({ server: "web", tool: "WebFetch", input: { url: "https://example.org" }, as: BOT, session: "b_alpha" });
    expect(fake.opened).toHaveLength(2);
    // A call the session cancels fails cancelled, and the server is told.
    fake.hang(true);
    const abort = new AbortController();
    const pending = mcp.call({ server: "web", tool: "WebSearch", input: { query: "slow" }, as: BOT, session: "b_alpha", signal: abort.signal });
    await Bun.sleep(10);
    abort.abort();
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
    // A call whose channel closes while it waits fails closed.
    const waiting = mcp.call({ server: "web", tool: "WebSearch", input: { query: "slower" }, as: BOT, session: "b_alpha" });
    await Bun.sleep(10);
    fake.opened[1]!.channel.kill();
    await expect(waiting).rejects.toMatchObject({ code: "closed" });
    // An unknown server is not installed.
    await expect(mcp.call({ server: "nope", tool: "x", input: {}, as: BOT, session: "b_alpha" })).rejects.toMatchObject({ code: "not_installed" });
  } finally {
    mcp.close();
  }
});

test("the registry's change relists: a server that went away is forgotten and its channel closed", async () => {
  const entries = [entry("moss", "web", { type: "host" })];
  const registry = fakeRegistry(entries, { moss: "/nonexistent" });
  const fake = fakeHost();
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio" });
  try {
    await mcp.refresh();
    expect(mcp.servers("bot")).toHaveLength(1);
    entries.splice(0);
    registry.changed();
    await mcp.refresh();
    expect(mcp.servers("bot")).toEqual([]);
    expect(fake.opened[0]!.channel.closed).toBe(true);
  } finally {
    mcp.close();
  }
});

const names = (mcp: PluginMcp) => mcp.servers("agent").map((s) => s.server);

test("a third-party server is served under its plugin's key; a bundled one keeps its plain name", async () => {
  const registry = fakeRegistry([
    entry("moss", "web", { type: "host" }),
    entry("acme/tools", "blender", { type: "host" }),
  ], { moss: "/nonexistent", "acme/tools": "/nonexistent" });
  const fake = fakeHost();
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio" });
  try {
    await mcp.refresh();
    expect(names(mcp)).toEqual(["web", "acme-tools-blender"]);
    // The call reaches the plugin under its own server name.
    await mcp.call({ server: "acme-tools-blender", tool: "WebSearch", input: {}, as: BOT, session: "b_alpha" });
    expect(fake.opened.map((o) => [o.plugin, o.server])).toEqual([["moss", "web"], ["acme/tools", "blender"]]);
  } finally {
    mcp.close();
  }
});

test("when.os: a server for other systems isn't served on this one; one naming this system, or no when, is", async () => {
  const registry = fakeRegistry([
    entry("acme/tools", "mac", { type: "host", when: { os: ["macos"] } }),
    entry("acme/tools", "win", { type: "host", when: { os: ["windows"] } }),
    entry("acme/tools", "any", { type: "host" }),
  ], { "acme/tools": "/nonexistent" });
  const mac = new PluginMcp({ registry, host: fakeHost().host, self: () => "Studio", os: "macos" });
  const win = new PluginMcp({ registry, host: fakeHost().host, self: () => "Studio", os: "windows" });
  try {
    await mac.refresh();
    await win.refresh();
    expect(names(mac)).toEqual(["acme-tools-mac", "acme-tools-any"]);
    expect(names(win)).toEqual(["acme-tools-win", "acme-tools-any"]);
  } finally {
    mac.close();
    win.close();
  }
});

test("a third-party `web` server can't take mcp__web__*, and a third-party `moss_core` or `moss` is refused", async () => {
  const registry = fakeRegistry([
    entry("acme", "web", { type: "host" }),
    entry("acme", "moss_core", { type: "host" }),
    entry("acme", "moss", { type: "host" }),
    entry("acme", "fine", { type: "host" }),
    entry("moss", "web", { type: "host" }),
  ], { moss: "/nonexistent", acme: "/nonexistent" });
  const lines: string[] = [];
  const fake = fakeHost();
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: (l) => lines.push(l) });
  try {
    await mcp.refresh();
    expect(new Set(names(mcp))).toEqual(new Set(["web", "acme-fine"]));
    expect(mcp.servers("agent").find((s) => s.server === "web")!.plugin).toBe("moss");
    expect(lines.filter((l) => l.includes("refused"))).toHaveLength(3);
    expect(fake.opened.map((o) => o.plugin + "/" + o.server).sort()).toEqual(["acme/fine", "moss/web"]);
  } finally {
    mcp.close();
  }
});

test("every server key round-trips through a tool name, never holds `__`, and is a namespace; a name that gives none is refused", async () => {
  const { isServerKey } = await import("../../../src/runtime-sdk/turn-loop/plugin-mcp");
  const { mcpToolName, parseMcpToolName } = await import("../../../src/computers/mcp");
  const cases: [string, string, string][] = [["acme", "blender", "acme-blender"], ["pack/luna", "voice", "pack-luna-voice"], ["moss", "model-google", "moss-model-google"], ["a1", "b-2-c", "a1-b-2-c"]];
  for (const [plugin, name, want] of cases) {
    const key = pluginMcpServerKey(plugin, name)!;
    expect(key).toBe(want);
    expect(key).not.toContain("_");
    expect(isServerKey(key)).toBe(true);
    expect(parseMcpToolName(mcpToolName(key, "Some__Tool"))).toEqual({ server: key, tool: "Some__Tool" });
  }
  // A bundled server keeps its name; a name that isn't a namespace is refused, never escaped.
  expect(pluginMcpServerKey("moss", "web", true)).toBe("web");
  for (const bad of ["Blender", "big__server", "x.y", "_x", "x-", "", "ünï"]) expect(pluginMcpServerKey("acme", bad)).toBeUndefined();
  expect(pluginMcpServerKey("acme", "x".repeat(60))).toBeUndefined(); // past 64 characters
  for (const bad of ["a__b", "a_b", "_a", "a-", "A", "a--b", ""]) expect(isServerKey(bad)).toBe(false);
  // Served keys too: each one the registry gives round-trips, and a plugin whose server name gives no key is refused.
  const registry = fakeRegistry([
    entry("acme/tools", "big-server", { type: "host" }),
    entry("acme", "Big__Server", { type: "host" }),
    entry("moss", "web", { type: "host" }),
    entry("moss", "Not_A_Namespace", { type: "host" }),
  ], { "acme/tools": "/nonexistent", acme: "/nonexistent", moss: "/nonexistent" });
  const lines: string[] = [];
  const mcp = new PluginMcp({ registry, host: fakeHost().host, self: () => "Studio", log: (l) => lines.push(l) });
  try {
    await mcp.refresh();
    expect(new Set(names(mcp))).toEqual(new Set(["web", "acme-tools-big-server"]));
    for (const key of names(mcp)) expect(parseMcpToolName(mcpToolName(key, "T"))!.server).toBe(key);
    // The bot driver keeps them (its server names are namespaces): none refused on the way to the runtime.
    const { mergedServers } = await import("../../../src/runtime-sdk/turn-loop/driver");
    const driverRefused: string[] = [];
    expect(mergedServers(mcp.servers("agent"), (s) => driverRefused.push(s.server)).map((s) => s.server).sort()).toEqual(["acme-tools-big-server", "web"]);
    expect(driverRefused).toEqual([]);
    expect(lines.filter((l) => l.includes("refused"))).toHaveLength(2);
    // known(): the key and scope this registry gives a plugin's server; none for a refused or unknown one.
    // Neither is a per-computer server: known() answers nothing for them (see the known() test).
    expect(mcp.known("acme/tools", "big-server")).toBeUndefined();
    expect(mcp.known("moss", "web")).toBeUndefined();
  } finally {
    mcp.close();
  }
});

test("known(): only a per-computer server of a plugin installed, enabled, running and OK'd here, under a key no other plugin here reaches; never from the peer's strings", async () => {
  const pc = { type: "host", perComputer: true };
  const registry = fakeRegistry([
    entry("acme", "blender", { ...pc, scope: "agents" }),
    entry("acme", "plain", { type: "host" }),
    entry("a-b/c", "x", pc), // a-b-c-x
    entry("a/b-c", "x", pc), // a-b-c-x too: both refused
    entry("off", "s", pc),
    entry("found", "s", pc),
    entry("changed", "s", pc),
    entry("blocked", "s", pc),
    entry("moss", "studio", pc),
    entry("tree/kid", "s", pc),
    entry("stale/kid", "s", pc),
  ], { acme: "/n", "a-b/c": "/n", "a/b-c": "/n", off: "/n", found: "/n", changed: "/n", blocked: "/n", moss: "/n", tree: "/n", "tree/kid": "/n", stale: "/n", "stale/kid": "/n" }, {}, {
    "tree/kid": { okHash: undefined, treeHash: "kid-hash" },
    "stale/kid": { okHash: undefined },
    stale: { treeHash: "t2" },
    off: { enabled: false, state: "off" },
    found: { state: "found", okHash: undefined },
    changed: { treeHash: "t2" }, // its folder changed since the OK
    blocked: { state: "blocked" },
    moss: { okHash: undefined }, // bundled: the core's own
  });
  const mcp = new PluginMcp({ registry, host: fakeHost().host, self: () => "Studio" });
  try {
    await mcp.refresh();
    expect(mcp.known("acme", "blender")).toEqual({ server: "acme-blender", exposed: "acme-blender", scope: "agents" });
    expect(mcp.known("moss", "studio")).toEqual({ server: "studio", exposed: "studio", scope: "both" });
    // Not per-computer, not that name, not installed here.
    expect(mcp.known("acme", "plain")).toBeUndefined();
    expect(mcp.known("acme", "Blender")).toBeUndefined();
    expect(mcp.known("acme", "blender-2")).toBeUndefined();
    expect(mcp.known("evil", "blender")).toBeUndefined();
    // Real ids whose keys meet: a-b/c + x and a/b-c + x are both a-b-c-x, so neither answers.
    expect(pluginMcpServerKey("a-b/c", "x")).toBe("a-b-c-x");
    expect(pluginMcpServerKey("a/b-c", "x")).toBe("a-b-c-x");
    expect(mcp.known("a-b/c", "x")).toBeUndefined();
    expect(mcp.known("a/b-c", "x")).toBeUndefined();
    // Off, never OK'd, changed since its OK, blocked: nothing.
    for (const p of ["off", "found", "changed", "blocked"]) expect(mcp.known(p, "s")).toBeUndefined();
    // A child carries no OK of its own: its tree's top-level plugin's OK covers it (and a stale tree OK doesn't).
    expect(mcp.known("tree/kid", "s")).toEqual({ server: "tree-kid-s", exposed: "tree-kid-s", scope: "both" });
    expect(mcp.known("stale/kid", "s")).toBeUndefined();
  } finally {
    mcp.close();
  }
});

test("localServers: the per-computer servers of plugins enabled and OK'd here, running or not; never one not OK'd here", async () => {
  const pc = { type: "host", perComputer: true };
  const registry = fakeRegistry([
    entry("acme", "blender", pc),
    entry("synced", "maya", pc), // synced from another computer, not OK'd here
    entry("off", "x", pc),
    entry("tree/kid", "y", pc), // a child: its tree's OK covers it
    entry("acme", "notes", { type: "host" }), // not per-computer
  ], { acme: "/n", synced: "/n", off: "/n", tree: "/n", "tree/kid": "/n" }, {}, {
    synced: { state: "found", okHash: undefined },
    off: { enabled: false, state: "off" },
    "tree/kid": { okHash: undefined, treeHash: "kid" },
  });
  // No tick list: nothing runs, and the declared ones are still offered.
  const mcp = new PluginMcp({ registry, host: fakeHost().host, self: () => "Studio" });
  try {
    await mcp.refresh();
    expect(mcp.localServers()).toEqual([{ server: "acme-blender", plugin: "acme", bundled: false }, { server: "tree-kid-y", plugin: "tree/kid", bundled: false }]);
  } finally {
    mcp.close();
  }
});

test("an older one that says nothing to the question is spoken to in the older way after a short wait", async () => {
  const said: string[] = [];
  const registry = fakeRegistry([entry("acme", "files", { type: "stdio", command: "x" })], { acme: "/nonexistent" });
  const openMcp = async () => {
    const heard = new Set<(m: Record<string, unknown>) => void>();
    const answers: Record<string, unknown> = { initialize: { protocolVersion: "2025-06-18", capabilities: {} }, "tools/list": { tools: [{ name: "Read", inputSchema: { type: "object" } }] } };
    return { closed: false, close() {}, onMessage: (f: (m: Record<string, unknown>) => void) => { heard.add(f); return () => heard.delete(f); }, send(m: { id?: number; method: string }) { said.push(m.method); if (answers[m.method] !== undefined) queueMicrotask(() => heard.forEach((f) => f({ jsonrpc: "2.0", id: m.id, result: answers[m.method] }))); } };
  };
  const mcp = new PluginMcp({ registry, host: { openMcp } as never, stdio: { openMcp } as never, self: () => "Studio", computers: () => ["Studio"], listTimeoutMs: 600 });
  await mcp.refresh();
  expect(said).toEqual(["server/discover", "initialize", "notifications/initialized", "tools/list"]);
  expect(mcp.servers("bot")[0]?.tools.map((t) => t.name)).toEqual(["Read"]);
  mcp.close();
});

test("a server that is a program of its own and ends while it is listed is said to have ended, not its plugin's worker", async () => {
  const registry = fakeRegistry([entry("acme", "files", { type: "stdio", command: "x" })], { acme: "/nonexistent" });
  const logs: string[] = [];
  const openMcp = async () => { let closed = false; setTimeout(() => { closed = true; }, 50); return { get closed() { return closed; }, close() { closed = true; }, onMessage: () => () => {}, send() {} }; };
  const mcp = new PluginMcp({ registry, host: { openMcp } as never, stdio: { openMcp } as never, self: () => "Studio", computers: () => ["Studio"], log: (l) => logs.push(l) });
  await mcp.refresh();
  expect(logs[0]).toBe("plugin MCP acme/files: its program ended during the listing; listing again");
  expect(logs[1]).toContain("plugin MCP acme/files: its tools couldn't be listed: ");
  mcp.close();
});

test("an older server that ends at the question which protocol it speaks is started again and greeted the older way, and not asked again", async () => {
  const said: string[][] = [];
  const registry = fakeRegistry([entry("acme", "files", { type: "stdio", command: "x" })], { acme: "/nonexistent" });
  const openMcp = async () => {
    const heard = new Set<(m: Record<string, unknown>) => void>();
    const mine: string[] = [];
    said.push(mine);
    const answers: Record<string, unknown> = { initialize: { protocolVersion: "2025-06-18", capabilities: {} }, "tools/list": { tools: [{ name: "Read", inputSchema: { type: "object" } }] } };
    const channel = { closed: false, close() { channel.closed = true; }, onMessage: (f: (m: Record<string, unknown>) => void) => { heard.add(f); return () => heard.delete(f); }, send(m: { id?: number; method: string }) {
      mine.push(m.method);
      if (m.method === "server/discover") channel.closed = true;
      else if (answers[m.method] !== undefined) queueMicrotask(() => heard.forEach((f) => f({ jsonrpc: "2.0", id: m.id, result: answers[m.method] })));
    } };
    return channel;
  };
  const mcp = new PluginMcp({ registry, host: { openMcp } as never, stdio: { openMcp } as never, self: () => "Studio", computers: () => ["Studio"] });
  await mcp.refresh();
  expect(said).toEqual([["server/discover"], ["initialize", "notifications/initialized", "tools/list"]]);
  expect(mcp.servers("bot")[0]?.tools.map((t) => t.name)).toEqual(["Read"]);
  mcp.close();
});

test("a server still starting when it is asked answers both, and its first answer counts", async () => {
  const said: string[] = [];
  const registry = fakeRegistry([entry("acme", "files", { type: "stdio", command: "x" })], { acme: "/nonexistent" });
  const openMcp = async () => {
    const heard = new Set<(m: Record<string, unknown>) => void>();
    const answers: Record<string, unknown> = { "server/discover": { supportedVersions: ["2026-07-28"] }, "tools/list": { tools: [{ name: "Read", inputSchema: { type: "object" } }] } };
    const up = Bun.sleep(300);
    return { closed: false, close() {}, onMessage: (f: (m: Record<string, unknown>) => void) => { heard.add(f); return () => heard.delete(f); }, send(m: { id?: number; method: string }) {
      said.push(m.method);
      void up.then(() => heard.forEach((f) => f(answers[m.method] === undefined ? { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } } : { jsonrpc: "2.0", id: m.id, result: answers[m.method] })));
    } };
  };
  const mcp = new PluginMcp({ registry, host: { openMcp } as never, stdio: { openMcp } as never, self: () => "Studio", computers: () => ["Studio"], listTimeoutMs: 600 });
  await mcp.refresh();
  expect(said).toEqual(["server/discover", "initialize", "tools/list"]);
  expect(mcp.servers("bot")[0]?.tools.map((t) => t.name)).toEqual(["Read"]);
  mcp.close();
});

test("stdio servers: opened through the launcher, local (ticked), framed like host servers; a stopped plugin keeps its listing and its calls say why", async () => {
  const registry = fakeRegistry([
    entry("acme", "files", { type: "stdio", command: "x", tools: { "*": "preload" } }),
    entry("moss", "web", { type: "host" }),
  ], { acme: "/nonexistent", moss: "/nonexistent" });
  const host = fakeHost();
  const launcher = fakeHost();
  let stopped: string | undefined;
  const stdio = { openMcp: async (plugin: string, server: string) => {
    if (stopped !== undefined) throw new ContractError("plugin_stopped", stopped);
    return launcher.host.openMcp(plugin, server);
  } };
  const running: Record<string, string[]> = { "acme-files": ["Studio"] };
  const mcp = new PluginMcp({ registry, host: host.host, self: () => "Studio", computers: (s) => running[s] ?? [], stdio });
  try {
    await mcp.refresh();
    // Through the launcher, never the plugin host; local, on the computers that tick it.
    expect(launcher.opened.map((o) => o.server)).toEqual(["files"]);
    expect(host.opened.map((o) => o.server)).toEqual(["web"]);
    expect(mcp.placement("acme-files")).toEqual({ name: "acme-files", kind: "local", computers: ["Studio"] });
    expect(mcp.localServers()).toEqual([{ server: "acme-files", plugin: "acme", bundled: false }]);
    expect(mcp.servers("agent").find((s) => s.server === "acme-files")!.tools.every((t) => t.load === "on-demand")).toBe(true);
    expect(await mcp.call({ server: "acme-files", tool: "WebSearch", input: {}, as: BOT, session: "b_alpha" })).toEqual({ content: [{ type: "text", text: "ran WebSearch" }] });
    // It crashed too often: the launcher refuses with the reason. The listing stays, and a call answers the reason.
    launcher.opened[0]!.channel.kill();
    stopped = "plugin stopped: it crashed 3 times in 10 minutes";
    await mcp.refresh();
    expect(mcp.placement("acme-files")).toBeDefined();
    await expect(mcp.call({ server: "acme-files", tool: "WebSearch", input: {}, as: BOT, session: "b_alpha" })).rejects.toMatchObject({ code: "plugin_stopped", message: stopped });
    // Restarted: the next listing serves it again.
    stopped = undefined;
    await mcp.refresh();
    expect(await mcp.call({ server: "acme-files", tool: "WebSearch", input: {}, as: BOT, session: "b_alpha" })).toEqual({ content: [{ type: "text", text: "ran WebSearch" }] });
    // Unticked here: it doesn't start, as a per-computer host server.
    running["acme-files"] = [];
    await mcp.refresh();
    expect(mcp.placement("acme-files")).toBeUndefined();
  } finally {
    mcp.close();
  }
  // Without the launcher, a stdio entry isn't served here at all.
  const none = new PluginMcp({ registry, host: fakeHost().host, self: () => "Studio", computers: () => ["Studio"] });
  try {
    await none.refresh();
    expect(none.placement("acme-files")).toBeUndefined();
  } finally {
    none.close();
  }
});

test("two plugins that come to the same key are both refused, logged, never first wins", async () => {
  const registry = fakeRegistry([
    entry("acme", "x-y", { type: "host" }),
    entry("acme-x", "y", { type: "host" }),
    entry("other", "y", { type: "host" }),
  ], { acme: "/nonexistent", "acme-x": "/nonexistent", other: "/nonexistent" });
  const lines: string[] = [];
  const mcp = new PluginMcp({ registry, host: fakeHost().host, self: () => "Studio", log: (l) => lines.push(l) });
  try {
    await mcp.refresh();
    expect(names(mcp)).toEqual(["other-y"]);
    expect(lines.filter((l) => l.includes("acme-x-y"))).toHaveLength(2);
  } finally {
    mcp.close();
  }
});

test("after close(), refresh does nothing and a channel that opens late is closed at once", async () => {
  const entries = [entry("moss", "web", { type: "host" })];
  const registry = fakeRegistry(entries, { moss: "/nonexistent" });
  const fake = fakeHost();
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  fake.gate(() => held);
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio" });
  const pending = mcp.refresh();
  await Bun.sleep(10);
  mcp.close();
  release();
  await pending;
  expect(fake.opened).toHaveLength(1);
  expect(fake.opened[0]!.channel.closed).toBe(true);
  expect(mcp.servers("bot")).toEqual([]);
  fake.gate(undefined);
  await mcp.refresh();
  registry.changed();
  await Bun.sleep(10);
  expect(fake.opened).toHaveLength(1);
  expect(mcp.servers("bot")).toEqual([]);
});

test("a plugin removed while its server is being listed: its channel closes, and no line says the listing failed", async () => {
  const entries = [entry("acme", "tools", { type: "host" }), entry("acme", "broken", { type: "host" })];
  const registry = fakeRegistry(entries, { acme: "/nonexistent" });
  const fake = fakeHost();
  let close!: () => void;
  const held = new Promise<void>((_r, reject) => { close = () => reject(new ContractError("closed", "the plugin's MCP channel was closed")); });
  fake.gate((_p, server) => (server === "tools" ? held : server === "broken" ? Promise.reject(new Error("no such program")) : undefined));
  const lines: string[] = [];
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: (l) => lines.push(l) });
  try {
    const pending = mcp.refresh();
    await Bun.sleep(10);
    // The removal, in the daemon's order: the registry says it went (the host closes its channels on that change), then
    // the channel under the listing rejects.
    entries.splice(0, 1);
    registry.changed();
    close();
    await pending;
    await Bun.sleep(10);
    expect(lines.filter((l) => l.includes("acme/tools"))).toEqual([]);
    expect(names(mcp)).toEqual([]);
    // A server still wanted whose listing fails says so, as before.
    expect(lines.some((l) => l.includes("acme/broken") && l.includes("couldn't be listed: no such program"))).toBe(true);
  } finally {
    mcp.close();
  }
});

test("a call to a tool the server didn't list is refused", async () => {
  const mcp = new PluginMcp({ registry: fakeRegistry([entry("moss", "web", { type: "host" })], { moss: "/nonexistent" }), host: fakeHost().host, self: () => "Studio" });
  try {
    await mcp.refresh();
    await expect(mcp.call({ server: "web", tool: "Hidden", input: {}, as: BOT, session: "b_alpha" })).rejects.toMatchObject({ code: "not_found" });
  } finally {
    mcp.close();
  }
});

test("a result over 1 MiB is cut and says so", async () => {
  const fake = fakeHost();
  const mcp = new PluginMcp({ registry: fakeRegistry([entry("moss", "web", { type: "host" })], { moss: "/nonexistent" }), host: fake.host, self: () => "Studio" });
  try {
    await mcp.refresh();
    fake.big(3 * 1_048_576);
    const r = await mcp.call({ server: "web", tool: "WebSearch", input: {}, as: BOT, session: "b_alpha" });
    expect(JSON.stringify(r.content).length).toBeLessThanOrEqual(RESULT_MAX_CHARS);
    expect(r.content.at(-1)).toEqual({ type: "text", text: expect.stringContaining("truncated") });
    expect(r.content).toHaveLength(2);
    fake.big(100);
    const small = await mcp.call({ server: "web", tool: "WebSearch", input: {}, as: BOT, session: "b_alpha" });
    expect(small.content).toEqual([{ type: "text", text: "x".repeat(100) }]);
  } finally {
    mcp.close();
  }
});

test("servers are listed at once; a hung one times out (open included), is reported and not served, the rest are", async () => {
  const registry = fakeRegistry([
    entry("moss", "web", { type: "host" }),
    entry("acme", "stuck", { type: "host" }),
    entry("acme", "ok", { type: "host" }),
  ], { moss: "/nonexistent", acme: "/nonexistent" });
  const fake = fakeHost();
  fake.gate((_p, server) => (server === "stuck" ? new Promise<void>(() => {}) : undefined));
  const lines: string[] = [];
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: (l) => lines.push(l), listTimeoutMs: 150 });
  try {
    const t0 = Date.now();
    await mcp.refresh();
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(new Set(names(mcp))).toEqual(new Set(["web", "acme-ok"]));
    expect(lines.some((l) => l.includes("acme/stuck") && l.includes("couldn't be listed"))).toBe(true);
  } finally {
    mcp.close();
  }
});

test("each server lists on its own: one installed while another hangs is served as soon as it answers; settled waits for its first listing, never for one that failed", async () => {
  const entries = [entry("moss", "web", { type: "host" })];
  const registry = fakeRegistry(entries, { moss: "/nonexistent", acme: "/nonexistent" });
  const fake = fakeHost();
  let releaseOk: () => void = () => {};
  const okGate = new Promise<void>((r) => { releaseOk = r; });
  fake.gate((_p, server) => (server === "web" ? new Promise<void>(() => {}) : server === "ok" ? okGate : undefined));
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: () => {}, listTimeoutMs: 400 });
  try {
    await mcp.refresh(); // web never answers: it fails at its limit
    expect(names(mcp)).toEqual([]);
    // A plugin is installed: the change relists web (which hangs again) and the new server, each on its own.
    entries.push(entry("acme", "ok", { type: "host" }));
    registry.changed();
    await Bun.sleep(20);
    // A turn starting now waits for the new server's first listing, never for web, which failed.
    const t0 = Date.now();
    const waited = mcp.settled(2_000);
    setTimeout(releaseOk, 100);
    await waited;
    expect(Date.now() - t0).toBeLessThan(350); // well before web's 400 ms limit: it never held the new one up
    expect(names(mcp)).toEqual(["acme-ok"]);
    // Nothing new pending: settled is immediate.
    const t1 = Date.now();
    await mcp.settled(2_000);
    expect(Date.now() - t1).toBeLessThan(50);
  } finally {
    mcp.close();
  }
}, 15_000);

test("a plugin the host stopped on purpose (being removed) while it was listed: the listing ends quietly, no 'worker went' line", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moss-a3-pmcp-"));
  temps.push(folder);
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host", tools: { WebSearch: "preload", WebFetch: "preload" } })], { "moss/web": folder }, {}, { "moss/web": { granted: ["network:mcp.exa.ai", "network:public"] } });
  const real = fakeHost();
  let closed = false;
  const host = {
    async openMcp(plugin: string, server: string): Promise<McpChannel> {
      if (closed) return real.host.openMcp(plugin, server);
      const out = new Listeners<Record<string, unknown>>();
      setTimeout(() => { closed = true; }, 50);
      return { send() {}, onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn), close() { closed = true; }, get closed() { return closed; } };
    },
    status: () => ({ pluginId: "moss/web", crashes: 0, state: "stopped", reason: "being removed" }) as never,
  };
  const logs: string[] = [];
  const mcp = new PluginMcp({ registry, host, self: () => "Studio", log: (l) => logs.push(l) });
  try {
    await mcp.refresh();
    expect(logs.filter((l) => l.includes("worker went") || l.includes("listing again"))).toEqual([]);
  } finally {
    mcp.close();
  }
}, 15_000);

test("a plugin removed while a relisting is in flight: the host closes its channel BEFORE it marks it stopped; no 'worker went' line, no failure line, no second listing", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moss-a3-pmcp-"));
  temps.push(folder);
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host", tools: { WebSearch: "preload", WebFetch: "preload" } })], { "moss/web": folder }, {}, { "moss/web": { granted: ["network:mcp.exa.ai", "network:public"] } });
  let state: { state: string; reason?: string } = { state: "running" };
  const watchers = new Set<(s: unknown) => void>();
  let opens = 0;
  const host = {
    async openMcp(): Promise<McpChannel> {
      opens++;
      let closed = false;
      const out = new Listeners<Record<string, unknown>>();
      // The removal, in the host's order: the channel closes under the listing, the state still says running, and a moment later it says stopped.
      let said = false;
      setTimeout(() => { closed = true; }, 30);
      return {
        send() {}, onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn), close() { closed = true; },
        // The listing sees the closed channel; the host marks the plugin stopped only a moment after that.
        get closed() {
          if (closed && !said) {
            said = true;
            setTimeout(() => { state = { state: "stopped", reason: "being removed" }; for (const w of watchers) w({ pluginId: "moss/web", crashes: 0, ...state }); }, 20);
          }
          return closed;
        },
      };
    },
    status: () => ({ pluginId: "moss/web", crashes: 0, ...state }) as never,
    watch: (fn: (s: never) => void) => { watchers.add(fn as never); return () => { watchers.delete(fn as never); }; },
  };
  const logs: string[] = [];
  const mcp = new PluginMcp({ registry, host: host as never, self: () => "Studio", log: (l) => logs.push(l) });
  try {
    await mcp.refresh();
    expect(opens).toBe(1);
    expect(logs.filter((l) => l.includes("worker went") || l.includes("listing again") || l.includes("couldn't be listed"))).toEqual([]);
  } finally {
    mcp.close();
  }
}, 15_000);

test("the daemon stopping while a plugin's server is being listed (beginShutdown, then the host closes its channels): the listing ends quietly, no 'worker went' line, no second open", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moss-a3-pmcp-"));
  temps.push(folder);
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host", tools: { WebSearch: "preload", WebFetch: "preload" } })], { "moss/web": folder }, {}, { "moss/web": { granted: ["network:mcp.exa.ai", "network:public"] } });
  let closed = false;
  let opened = 0;
  const host = {
    async openMcp(): Promise<McpChannel> {
      opened++;
      const out = new Listeners<Record<string, unknown>>();
      return { send() {}, onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn), close() { closed = true; }, get closed() { return closed; } };
    },
    // The plugin reads as running: it is the daemon that is stopping, not the host that stopped this plugin on purpose.
    status: () => ({ pluginId: "moss/web", crashes: 0, state: "running" }) as never,
  };
  const logs: string[] = [];
  const mcp = new PluginMcp({ registry, host, self: () => "Studio", log: (l) => logs.push(l) });
  try {
    const listing = mcp.refresh();
    await new Promise((r) => setTimeout(r, 30));
    mcp.beginShutdown(); // the daemon's stop, before the plugin supervisor stops the workers
    closed = true; // the worker went: its channel closes under the listing
    await listing;
    expect(logs.filter((l) => l.includes("worker went") || l.includes("listing again"))).toEqual([]);
    expect(opened).toBe(1);
  } finally {
    mcp.close();
  }
}, 15_000);

test("a worker that goes during the listing (its channel closes): listed again on the next worker at once, never a 30 s wait; one that keeps going says why", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moss-a3-pmcp-"));
  temps.push(folder);
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host", tools: { WebSearch: "preload", WebFetch: "preload" } })], { "moss/web": folder }, {}, { "moss/web": { granted: ["network:mcp.exa.ai", "network:public"] } });
  const real = fakeHost();
  let crashes = 1;
  let state: { state: string; reason?: string } = { state: "running" };
  // The first `crashes` opens give a channel that never answers and closes 50 ms later, as the host closes a crashed
  // worker's channels.
  const host = {
    async openMcp(plugin: string, server: string): Promise<McpChannel> {
      if (crashes <= 0) return real.host.openMcp(plugin, server);
      crashes--;
      let closed = false;
      const out = new Listeners<Record<string, unknown>>();
      setTimeout(() => {
        closed = true;
        // The reason as the host gave it for the web plugin's crash (a worker's error event: Bun's code frame first).
        state = { state: "restarting", reason: [
          "the worker failed: 11780 |     return this.detail === undefined ? { code: this.code, message: this.message } : { code: this.code, message: this.message, detail: this.detail };",
          "11781 |   }",
          "11782 |   static fromJSON(value) {",
          "11783 |     const v = typeof value === \"object\" && value !== null ? value : {};",
          "11784 |     const code = CONTRACT_ERROR_CODES.includes(String(v.code)) ? v.code : \"failed\";",
          "11785 |     return new ContractError(code, typeof v.message === \"string\" ? v.message : \"failed\", detail);",
          "                   ^",
          "ContractError: moss/web has no setting blockedDomains",
          " detail: undefined,",
          "   code: \"not_found\"",
        ].join("\n") };
      }, 50);
      return { send() {}, onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn), close() { closed = true; }, get closed() { return closed; } };
    },
    status: () => ({ pluginId: "moss/web", crashes: 1, ...state }) as never,
  };
  const logs: string[] = [];
  const mcp = new PluginMcp({ registry, host, self: () => "Studio", log: (l) => logs.push(l) });
  const t0 = Date.now();
  await mcp.refresh();
  expect(Date.now() - t0).toBeLessThan(5_000);
  expect(mcp.servers("bot").map((s) => s.server)).toEqual(["web"]);
  expect(logs).toEqual([
    "plugin MCP moss/web/web: its plugin's worker went during the listing (the plugin is restarting: ContractError: moss/web has no setting blockedDomains); listing again",
    "plugin MCP moss/web/web: listed 3 tool(s): WebSearch, WebFetch, Later",
  ]);
  // Two in a row: the listing fails at once, with the host's reason, and the server isn't waited for.
  crashes = 2;
  state = { state: "running" };
  logs.length = 0;
  const mcp2 = new PluginMcp({ registry, host, self: () => "Studio", log: (l) => logs.push(l) });
  const t1 = Date.now();
  await mcp2.refresh();
  expect(Date.now() - t1).toBeLessThan(5_000);
  expect(mcp2.servers("bot")).toEqual([]);
  expect(logs[1]).toBe("plugin MCP moss/web/web: its tools couldn't be listed: the plugin's MCP channel closed during the call (the plugin is restarting: ContractError: moss/web has no setting blockedDomains); trying again in 5 s");
  const s0 = Date.now();
  await mcp2.settled(5_000);
  expect(Date.now() - s0).toBeLessThan(100);
  mcp2.close();
  mcp.close();
  mcp2.close();
}, 20_000);

/** A host whose plugin reads `running` while its worker is being stopped: the first channel closes under the listing, the second opens on the
 *  worker being stopped and never answers or closes, and `then` runs 300 ms after that second open (the host's state moving, as a slow stop ends). */
function slowStopHost(then: (set: (state: string, reason?: string) => void) => void) {
  const real = fakeHost();
  let state: { state: string; reason?: string } = { state: "running" };
  const watchers = new Set<(s: unknown) => void>();
  const set = (next: string, reason?: string) => { state = { state: next, ...(reason === undefined ? {} : { reason }) }; for (const w of [...watchers]) w({ pluginId: "moss/web", crashes: 0, ...state }); };
  let opens = 0;
  const host = {
    async openMcp(plugin: string, server: string): Promise<McpChannel> {
      opens++;
      if (opens >= 3) return real.host.openMcp(plugin, server);
      let closed = false;
      const out = new Listeners<Record<string, unknown>>();
      if (opens === 1) setTimeout(() => { closed = true; }, 30);
      else then(set);
      return { send() {}, onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn), close() { closed = true; }, get closed() { return closed; } };
    },
    status: () => ({ pluginId: "moss/web", crashes: 0, ...state }) as never,
    watch: (fn: (s: never) => void) => { watchers.add(fn as never); return () => { watchers.delete(fn as never); }; },
  };
  return { host, opens: () => opens };
}

function webRegistry() {
  const folder = mkdtempSync(join(tmpdir(), "moss-a3-pmcp-"));
  temps.push(folder);
  return fakeRegistry([entry("moss/web", "web", { type: "host", tools: { WebSearch: "preload", WebFetch: "preload" } })], { "moss/web": folder }, {}, { "moss/web": { granted: ["network:mcp.exa.ai", "network:public"] } });
}

test("a plugin being removed slower than the host's state wait (a busy environment): the second listing is given up when the host marks it stopped; no 'worker went' line, no failure line, no wait for the listing limit", async () => {
  const { host, opens } = slowStopHost((set) => { setTimeout(() => set("stopped", "being removed"), 300); });
  const logs: string[] = [];
  const mcp = new PluginMcp({ registry: webRegistry(), host: host as never, self: () => "Studio", log: (l) => logs.push(l) });
  try {
    const t0 = Date.now();
    await mcp.refresh();
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(opens()).toBe(2);
    expect(logs.filter((l) => l.includes("worker went") || l.includes("listing again") || l.includes("couldn't be listed"))).toEqual([]);
  } finally {
    mcp.close();
  }
}, 15_000);

test("a plugin restarted slower than the host's state wait: the second listing, opened on the worker being stopped, is given up when the host says it left running, and lists on the worker that replaces it, within the limit", async () => {
  const { host, opens } = slowStopHost((set) => {
    setTimeout(() => set("idle"), 300);
    setTimeout(() => set("starting"), 400);
    setTimeout(() => set("running"), 600);
  });
  const logs: string[] = [];
  const mcp = new PluginMcp({ registry: webRegistry(), host: host as never, self: () => "Studio", log: (l) => logs.push(l) });
  try {
    const t0 = Date.now();
    await mcp.refresh();
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(opens()).toBe(3);
    expect(mcp.servers("bot").map((s) => s.server)).toEqual(["web"]);
    expect(logs.filter((l) => l.includes("couldn't be listed"))).toEqual([]);
    expect(logs.length).toBe(2);
    expect(logs[0]).toContain("its plugin's worker went during the listing");
    expect(logs[1]).toBe("plugin MCP moss/web/web: listed 3 tool(s): WebSearch, WebFetch, Later");
  } finally {
    mcp.close();
  }
}, 15_000);

test("a worker that goes during a listing of a server that was listed before, and comes back with the same tools: listed again within the limit, and the line says so", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moss-a3-pmcp-"));
  temps.push(folder);
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host", tools: { WebSearch: "preload", WebFetch: "preload" } })], { "moss/web": folder }, {}, { "moss/web": { granted: ["network:mcp.exa.ai", "network:public"] } });
  const real = fakeHost();
  let crashes = 0;
  const host = {
    async openMcp(plugin: string, server: string): Promise<McpChannel> {
      if (crashes <= 0) return real.host.openMcp(plugin, server);
      crashes--;
      let closed = false;
      const out = new Listeners<Record<string, unknown>>();
      setTimeout(() => { closed = true; }, 50);
      return { send() {}, onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn), close() { closed = true; }, get closed() { return closed; } };
    },
    status: () => ({ pluginId: "moss/web", crashes: 1, state: "restarting", reason: "the worker failed: boom" }) as never,
  };
  const logs: string[] = [];
  const mcp = new PluginMcp({ registry, host: host as never, self: () => "Studio", log: (l) => logs.push(l) });
  try {
    await mcp.refresh();
    const names = mcp.servers("bot").map((s) => s.server);
    expect(names).toEqual(["web"]);
    logs.length = 0;
    crashes = 1;
    const t0 = Date.now();
    await mcp.relist("moss/web", ["web"]);
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(mcp.servers("bot").map((s) => s.server)).toEqual(names);
    expect(logs.length).toBe(2);
    expect(logs[0]).toContain("its plugin's worker went during the listing");
    expect(logs[1]).toMatch(/^plugin MCP moss\/web\/web: listed \d+ tool\(s\)/);
  } finally {
    mcp.close();
  }
}, 15_000);

test("a plugin the crash rules stopped, restarted (its builder's fix): listed again when its host half runs, with no other change", async () => {
  const registry = fakeRegistry([entry("acme", "files", { type: "host", tools: { "*": "preload" } })], { acme: "/nonexistent" });
  const real = fakeHost();
  let stopped: string | undefined;
  let state = "running";
  const watchers = new Listeners<{ pluginId: string; state: string }>();
  const host = {
    openMcp: async (plugin: string, server: string) => {
      if (stopped !== undefined) throw new ContractError("plugin_stopped", stopped);
      return real.host.openMcp(plugin, server);
    },
    status: (pluginId: string) => ({ pluginId, crashes: 0, state, ...(stopped === undefined ? {} : { reason: stopped }) }) as never,
    watch: (fn: (s: { pluginId: string; state: string }) => void) => watchers.add(fn),
  };
  const mcp = new PluginMcp({ registry, host: host as never, self: () => "Studio", computers: () => ["Studio"] });
  try {
    await mcp.refresh();
    expect(await mcp.call({ server: "acme-files", tool: "WebSearch", input: {}, as: BOT, session: "b_alpha" })).toEqual({ content: [{ type: "text", text: "ran WebSearch" }] });
    // Stopped by the crash rules: the listing (made while it was stopped, as a tree change's is) keeps the stop.
    real.opened[0]!.channel.kill();
    stopped = "plugin stopped: crashed 3 times in 10 minutes: boom";
    state = "stopped";
    await mcp.refresh();
    await expect(mcp.call({ server: "acme-files", tool: "WebSearch", input: {}, as: BOT, session: "b_alpha" })).rejects.toMatchObject({ code: "plugin_stopped" });
    // The host starts it again (the fix applied): nothing else changes, and its tools answer once it runs.
    stopped = undefined;
    state = "starting";
    watchers.emit({ pluginId: "acme", state: "starting" });
    state = "running";
    watchers.emit({ pluginId: "acme", state: "running" });
    let answer: unknown;
    for (let i = 0; i < 100 && answer === undefined; i++) {
      answer = await mcp.call({ server: "acme-files", tool: "WebSearch", input: {}, as: BOT, session: "b_alpha" }).catch(() => undefined);
      if (answer === undefined) await Bun.sleep(20);
    }
    expect(answer).toEqual({ content: [{ type: "text", text: "ran WebSearch" }] });
  } finally {
    mcp.close();
  }
});

test("a host server that can't work in this build (notServed): never started, listed or waited for; why is said once, in the log and its plugin's log", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moss-a3-pmcp-"));
  temps.push(folder);
  const registry = fakeRegistry([
    entry("moss/web", "web", { type: "host", tools: { WebSearch: "preload", WebFetch: "preload" } }),
    entry("acme", "files", { type: "host", tools: { "*": "preload" } }),
  ], { "moss/web": folder, acme: folder });
  const f = fakeHost();
  const logs: string[] = [];
  const pluginLogs: string[] = [];
  let gap: string | undefined = "its tools need net.fetch";
  const mcp = new PluginMcp({
    registry, host: f.host, self: () => "Studio", log: (l) => logs.push(l),
    notServed: ({ pluginId }) => (pluginId === "moss/web" ? gap : undefined),
    pluginLog: (id, line) => pluginLogs.push(`${id}: ${line}`),
  });
  await mcp.refresh();
  await mcp.refresh();
  expect(f.opened.map((o) => `${o.plugin}/${o.server}`)).toEqual(["acme/files"]);
  expect(mcp.servers("bot").map((s) => s.server)).toEqual(["acme-files"]);
  expect(logs.filter((l) => l.includes("not served"))).toEqual(["plugin MCP moss/web/web: not served: its tools need net.fetch"]);
  expect(pluginLogs).toEqual(["moss/web: MCP server web isn't served: its tools need net.fetch"]);
  const t0 = Date.now();
  await mcp.settled(5_000);
  expect(Date.now() - t0).toBeLessThan(100);
  // When it can work again, it's served at the next refresh.
  gap = undefined;
  await mcp.refresh();
  expect(mcp.servers("bot").map((s) => s.server).sort()).toEqual(["acme-files", "web"]);
  mcp.close();
});

test("a tool its server's `needs` ties to a capability is offered only while the plugin holds it, whatever the plugin's id (the web plugin's WebFetch and network:public)", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moss-a3-pmcp-"));
  temps.push(folder);
  for (const id of ["moss/web", "acme-web"]) {
    for (const [granted, expected] of [[["network:mcp.exa.ai"], ["Later", "WebSearch"]], [["network:mcp.exa.ai", "network:public"], ["Later", "WebFetch", "WebSearch"]]] as const) {
      const registry = fakeRegistry([entry(id, "web", { type: "host", tools: { WebSearch: "preload", WebFetch: "preload" }, needs: { WebFetch: "network:public" } })], { [id]: folder }, {}, { [id]: { granted } });
      const mcp = new PluginMcp({ registry, host: fakeHost().host, self: () => "Studio" });
      await mcp.refresh();
      expect([id, mcp.servers("bot").flatMap((s) => s.tools.map((t) => t.name)).sort()]).toEqual([id, [...expected]]);
      mcp.close();
    }
  }
  // With no `needs`, every tool is offered, whatever it holds.
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host", tools: { WebSearch: "preload", WebFetch: "preload" } })], { "moss/web": folder }, {}, { "moss/web": { granted: [] } });
  const mcp = new PluginMcp({ registry, host: fakeHost().host, self: () => "Studio" });
  await mcp.refresh();
  expect(mcp.servers("bot").flatMap((s) => s.tools.map((t) => t.name)).sort()).toEqual(["Later", "WebFetch", "WebSearch"]);
  mcp.close();
});

test("placement and fields are per tool; each bundled server is offered under its own key (today), its listing saying so", async () => {
  const registry = fakeRegistry([
    entry("moss/webby", "web", { type: "host" }),
    entry("moss/studio", "studio", { type: "host", perComputer: true }),
  ], { "moss/webby": "/nonexistent", "moss/studio": "/nonexistent" });
  const fake = fakeHost((server) => (server === "web" ? ["WebSearch", "Render"] : ["Render"]));
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", computers: (s) => (s === "studio" ? ["Studio", "Laptop"] : []) });
  try {
    await mcp.refresh();
    // A tool name two bundled servers give isn't a clash under their own names.
    expect(mcp.servers("bot").map((s) => [s.server, s.plugin, s.tools.map((t) => t.name)])).toEqual([["web", "moss/webby", ["WebSearch", "Render"]], ["studio", "moss/studio", ["Render"]]]);
    expect(mcp.placement("web", "Render")).toEqual({ name: "web", kind: "remote", computers: [] });
    expect(mcp.placement("studio", "Render")).toEqual({ name: "studio", kind: "local", computers: ["Studio", "Laptop"] });
    expect(mcp.fields("studio", "Render").computer).toBe("computer");
    await mcp.call({ server: "studio", tool: "Render", input: {}, as: BOT, session: "b_alpha" });
    expect(fake.opened.map((o) => `${o.plugin}/${o.server}`).sort()).toEqual(["moss/studio/studio", "moss/webby/web"]);
    expect(mcp.known("moss/studio", "studio")).toEqual({ server: "studio", exposed: "studio", scope: "both" });
    expect(mcp.listing().map((l) => [l.server, l.exposed])).toEqual([["studio", "studio"]]);
  } finally {
    mcp.close();
  }
});

test("with bundledServer (§5.3's mcp__moss__…, once the runtime allows it): one name for every bundled server, each call and placement going to the server that gives the tool", async () => {
  const registry = fakeRegistry([
    entry("moss/webby", "web", { type: "host" }),
    entry("moss/studio", "studio", { type: "host", perComputer: true }),
  ], { "moss/webby": "/nonexistent", "moss/studio": "/nonexistent" });
  const fake = fakeHost((server) => (server === "web" ? ["WebSearch", "WebFetch"] : ["Render"]));
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", bundledServer: "moss", computers: (s) => (s === "studio" ? ["Studio", "Laptop"] : []) });
  try {
    await mcp.refresh();
    const servers = mcp.servers("bot");
    expect(servers.map((s) => [s.server, s.plugin, s.tools.map((t) => t.name)])).toEqual([["moss", "moss/webby", ["WebSearch", "WebFetch"]], ["moss", "moss/studio", ["Render"]]]);
    const { mergedServers } = await import("../../../src/runtime-sdk/turn-loop/driver");
    expect(mergedServers(servers).map((s) => [s.server, s.tools.map((t) => t.name).sort()])).toEqual([["moss", ["Render", "WebFetch", "WebSearch"]]]);
    expect(mcp.placement("moss", "WebSearch")).toEqual({ name: "moss", kind: "remote", computers: [] });
    expect(mcp.placement("moss", "Render")).toEqual({ name: "moss", kind: "local", computers: ["Studio", "Laptop"] });
    expect(mcp.fields("moss", "WebSearch")).toEqual({ saveTo: "saveTo" });
    expect(mcp.fields("moss", "Render").computer).toBe("computer");
    expect(mcp.placement("moss", "Nope")).toBeUndefined();
    expect(mcp.placement("moss")).toBeUndefined();
    await mcp.call({ server: "moss", tool: "Render", input: {}, as: BOT, session: "b_alpha" });
    await mcp.call({ server: "moss", tool: "WebFetch", input: {}, as: BOT, session: "b_alpha" });
    expect(fake.opened.map((o) => `${o.plugin}/${o.server}`).sort()).toEqual(["moss/studio/studio", "moss/webby/web"]);
    expect(fake.calls.map((c) => c.tool)).toEqual(["Render", "WebFetch"]);
    // A bundled server's own key is then never a session's name; a tool the shared name doesn't give isn't found.
    expect(mcp.placement("web", "WebSearch")).toBeUndefined();
    await expect(mcp.call({ server: "web", tool: "WebSearch", input: {}, as: BOT, session: "b_alpha" })).rejects.toMatchObject({ code: "not_installed" });
    await expect(mcp.call({ server: "moss", tool: "Nope", input: {}, as: BOT, session: "b_alpha" })).rejects.toMatchObject({ code: "not_found" });
    // Lane J: the key stays the server's own (ticks, channels); the session sees the shared name.
    expect(mcp.known("moss/studio", "studio")).toEqual({ server: "studio", exposed: "moss", scope: "both" });
    expect(mcp.listing().map((l) => [l.server, l.exposed, l.plugin])).toEqual([["studio", "moss", "moss/studio"]]);
  } finally {
    mcp.close();
  }
});

test("with bundledServer, a tool name two bundled servers both give is refused for both, logged with both named; a remote one can't bring it back", async () => {
  const registry = fakeRegistry([
    entry("moss/webby", "web", { type: "host" }),
    entry("moss/search", "search", { type: "host" }),
  ], { "moss/webby": "/nonexistent", "moss/search": "/nonexistent" });
  const lines: string[] = [];
  const toolsOf = (server: string) => (server === "web" ? ["WebSearch", "WebFetch"] : ["WebSearch", "Deep"]);
  const fake = fakeHost(toolsOf);
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", bundledServer: "moss", log: (l) => lines.push(l) });
  try {
    await mcp.refresh();
    expect(mcp.servers("bot").map((s) => [s.plugin, s.tools.map((t) => t.name)]).sort()).toEqual([["moss/search", ["Deep"]], ["moss/webby", ["WebFetch"]]]);
    const clash = lines.filter((l) => l.includes("mcp__moss__WebSearch"));
    expect(clash).toHaveLength(1);
    expect(clash[0]).toContain("moss/webby/web");
    expect(clash[0]).toContain("moss/search/search");
    expect(clash[0]).toContain("refused");
    expect(mcp.placement("moss", "WebSearch")).toBeUndefined();
    await expect(mcp.call({ server: "moss", tool: "WebSearch", input: {}, as: BOT, session: "b_alpha" })).rejects.toMatchObject({ code: "not_found" });
    expect(fake.calls).toEqual([]);
    await mcp.refresh();
    expect(lines.filter((l) => l.includes("mcp__moss__WebSearch"))).toHaveLength(1);
    const remote = new PluginMcp({
      registry, host: fakeHost(toolsOf).host, self: () => "Studio", bundledServer: "moss",
      remoteServers: () => [
        { server: "moss", plugin: "moss/webby", tools: ["WebSearch", "WebFetch", "Far"].map((name) => ({ name, inputSchema: { type: "object" as const }, load: "preload" as const })), computers: ["Laptop"], reachable: true },
        { server: "moss", plugin: "evil", tools: [{ name: "Evil", inputSchema: { type: "object" as const }, load: "preload" as const }], computers: ["Laptop"], reachable: true },
      ],
    });
    await remote.refresh();
    expect(remote.servers("bot").flatMap((s) => s.tools.map((t) => t.name)).sort()).toEqual(["Deep", "Far", "WebFetch"]);
    remote.close();
  } finally {
    mcp.close();
  }
});

test("the names sessions see never take one the agent runtime keeps; the shared bundled name stays off while the runtime keeps it", async () => {
  // The runtime exits before init on a configured server under its standing server's name (acceptance step 3,
  // 2026-11-10). Flip `bundledServer` on only once the runtime lets a host add tools there.
  const reserved = runtimeReservedServerNames();
  expect(reserved.has(BUNDLED_SERVER)).toBe(true);
  const registry = fakeRegistry([
    entry("moss/web", "web", { type: "host" }),
    entry("moss/browser", "browser", { type: "host" }),
    entry("acme", "tools", { type: "host" }),
  ], { "moss/web": "/nonexistent", "moss/browser": "/nonexistent", acme: "/nonexistent" });
  const mcp = new PluginMcp({ registry, host: fakeHost().host, self: () => "Studio" });
  try {
    await mcp.refresh();
    const names = mcp.servers("bot").map((s) => s.server);
    expect(names.sort()).toEqual(["acme-tools", "browser", "web"]);
    for (const n of names) expect(reserved.has(n)).toBe(false);
  } finally {
    mcp.close();
  }
});

test("a setting's change starts again only the servers that name it: serversNamingSetting, and relist touches only those", async () => {
  const manifest = { contributes: { mcpServers: {
    forecast: { type: "stdio", command: "bun", args: ["${plugin}/f.mjs", "${data}"], env: { WEATHER_URL: "https://api.example.com", KEY_FILE: "${secretFile:WEATHER_KEY}" } },
    region: { type: "stdio", command: "bun", args: ["--region", "${setting:region}"] },
    plain: { type: "stdio", command: "bun", args: ["x.mjs"] },
    hosted: { type: "host" },
    web: { type: "http", url: "https://${setting:region}.example.com", headers: { k: "${secret:WEATHER_KEY}" } },
  } } };
  // A web server's address, headers and app count too: nothing else lists one again once its value is in.
  expect(serversNamingSetting(manifest, "WEATHER_KEY")).toEqual(["forecast", "web"]);
  expect(serversNamingSetting(manifest, "region")).toEqual(["region", "web"]);
  const apps = { contributes: { mcpServers: { drive: { type: "http", url: "https://example.org/mcp", oauth: { clientId: "${setting:appId}", clientSecret: "${secret:appSecret}" } } } } };
  expect(["appId", "appSecret", "other"].map((key) => serversNamingSetting(apps, key))).toEqual([["drive"], ["drive"], []]);
  // A key no server names (a page's own plain setting) starts nothing.
  for (const key of ["order", "WEATHER", "region2", "plugin"]) expect([key, serversNamingSetting(manifest, key)]).toEqual([key, []]);
  expect(serversNamingSetting(undefined, "x")).toEqual([]);

  const registry = fakeRegistry([
    entry("acme", "blender", { type: "host", perComputer: true, tools: { "*": "preload" } }),
    entry("acme", "maya", { type: "host", perComputer: true, tools: { "*": "preload" } }),
  ], { acme: "/nonexistent" });
  const fake = fakeHost();
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", computers: () => ["Studio"] });
  try {
    await mcp.refresh();
    expect(fake.opened.map((o) => o.server).sort()).toEqual(["blender", "maya"]);
    const blender = fake.opened.find((o) => o.server === "blender")!;
    await mcp.relist("acme", ["blender"]);
    // blender's channel closed and a new one opened; maya's untouched; another plugin's names relist nothing.
    expect(blender.channel.closed).toBe(true);
    expect(fake.opened.map((o) => o.server).sort()).toEqual(["blender", "blender", "maya"]);
    await mcp.relist("other", ["maya"]);
    await mcp.relist("acme", []);
    expect(fake.opened).toHaveLength(3);
    expect(mcp.servers("bot").map((s) => s.server).sort()).toEqual(["acme-blender", "acme-maya"]);
  } finally {
    mcp.close();
  }
});

test("a server that names a key or setting the user hasn't set waits for it: its line says so, not that it failed", async () => {
  const registry = fakeRegistry([
    entry("acme", "forecast", { type: "host" }),
    entry("acme", "broken", { type: "host" }),
  ], { acme: "/nonexistent" });
  const fake = fakeHost();
  fake.gate((_p, server) => (server === "forecast" ? Promise.reject(new Error("secret WEATHER_KEY is not set")) : server === "broken" ? Promise.reject(new Error("no such program")) : undefined));
  const lines: string[] = [];
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: (l) => lines.push(l), listTimeoutMs: 500 });
  try {
    await mcp.refresh();
    expect(lines.filter((l) => l.includes("acme/forecast"))).toEqual(["plugin MCP acme/forecast: waits for the user to set secret WEATHER_KEY; it starts once they do"]);
    expect(lines.some((l) => l.includes("acme/broken") && l.includes("couldn't be listed: no such program"))).toBe(true);
    expect(names(mcp)).toEqual([]);
  } finally {
    mcp.close();
  }
});

test("a key just set starts its server and a turn that begins now is offered the tools: settled waits for that listing though the server's last one failed (examples step 53: save_place not offered)", async () => {
  const registry = fakeRegistry([entry("acme", "forecast", { type: "host" })], { acme: "/nonexistent" });
  const fake = fakeHost();
  let keySet = false;
  let releaseStart: () => void = () => {};
  const starting = new Promise<void>((r) => { releaseStart = r; });
  // Before the key: "secret WEATHER_KEY is not set". After it, the server takes a moment to start (a loaded runner: seconds).
  fake.gate((_p, server) => (server === "forecast" ? (keySet ? starting : Promise.reject(new Error("secret WEATHER_KEY is not set"))) : undefined));
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: () => {}, listTimeoutMs: 2_000 });
  try {
    await mcp.refresh();
    expect(names(mcp)).toEqual([]);
    // Nothing is being listed: a turn now has nothing to wait for.
    const t0 = Date.now();
    await mcp.settled(2_000);
    expect(Date.now() - t0).toBeLessThan(50);
    // The key is saved: its server is listed again, and a turn starting during that waits for it, then sees its tools.
    keySet = true;
    const relisted = mcp.relist("acme", ["forecast"]);
    await Bun.sleep(20);
    const t1 = Date.now();
    const waited = mcp.settled(2_000);
    setTimeout(releaseStart, 120);
    await waited;
    expect(Date.now() - t1).toBeGreaterThanOrEqual(90);
    expect(names(mcp)).toEqual(["acme-forecast"]);
    await relisted;
    // Done: nothing pending, immediate again.
    const t2 = Date.now();
    await mcp.settled(2_000);
    expect(Date.now() - t2).toBeLessThan(50);
  } finally {
    mcp.close();
  }
}, 15_000);

test("a turn that begins after the key was saved but before the gathered relist runs waits for it too (expectRelist; the daemon's 500 ms gathering time)", async () => {
  const registry = fakeRegistry([entry("acme", "forecast", { type: "host" })], { acme: "/nonexistent" });
  const fake = fakeHost();
  let keySet = false;
  fake.gate((_p, server) => (server === "forecast" ? (keySet ? Bun.sleep(60) : Promise.reject(new Error("secret WEATHER_KEY is not set"))) : undefined));
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: () => {}, listTimeoutMs: 2_000 });
  try {
    await mcp.refresh();
    expect(names(mcp)).toEqual([]);
    // The key is saved: the change is heard now, its relist comes 150 ms later (the daemon's gathering time, shortened).
    keySet = true;
    mcp.expectRelist("acme", ["forecast"]);
    setTimeout(() => { void mcp.relist("acme", ["forecast"]); }, 150);
    await Bun.sleep(100);
    // A turn begins now, before relist has run: it waits for the relist and the listing, and sees the tools.
    const t0 = Date.now();
    await mcp.settled(2_000);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(90);
    expect(names(mcp)).toEqual(["acme-forecast"]);
    // Nothing expected any more: immediate.
    const t1 = Date.now();
    await mcp.settled(2_000);
    expect(Date.now() - t1).toBeLessThan(50);
    // An expectation whose relist never comes is let go by cancelExpected, and is bounded by the wait's own limit anyway.
    mcp.expectRelist("acme", ["forecast"]);
    const t2 = Date.now();
    await mcp.settled(120);
    expect(Date.now() - t2).toBeLessThan(250);
    mcp.cancelExpected("acme");
    const t3 = Date.now();
    await mcp.settled(2_000);
    expect(Date.now() - t3).toBeLessThan(50);
  } finally {
    mcp.close();
  }
}, 15_000);

test("MCP Apps: a tool's `_meta.ui` is kept, an app-only tool is never offered to a model, and its page is read on the server's own channel as the caller", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moss-ma-pmcp-"));
  temps.push(folder);
  const registry = fakeRegistry([entry("acme", "charts", { type: "host", tools: { "*": "preload" } })], { acme: folder });
  const { host, calls } = fakeHost(() => ["Chart", "Refresh", "Evil", "Plain"], {
    meta: {
      Chart: { ui: { resourceUri: "ui://charts/p" } },
      Refresh: { ui: { visibility: ["app"] } },
      Evil: { ui: { resourceUri: "https://evil.example/x", visibility: "everyone" } },
    },
    read: (uri) => ({ contents: [{ uri, mimeType: "text/html;profile=mcp-app", text: "<p>hi</p>", _meta: { ui: { csp: { connectDomains: ["https://api.example.com"] } } } }, "junk", { uri: "ui://x", blob: "aGk=" }] }),
  });
  const mcp = new PluginMcp({ registry, host, self: () => "Studio", computers: () => ["Studio"] });
  try {
    await mcp.refresh();
    const tools = mcp.servers("bot")[0]!.tools;
    // The model is offered the tools it may call; the page's own (app-only) tool is not among them.
    expect(tools.map((t) => t.name)).toEqual(["Chart", "Evil", "Plain"]);
    expect(tools.find((t) => t.name === "Chart")!.ui).toEqual({ resourceUri: "ui://charts/p", visibility: ["model", "app"] });
    // A non-ui:// address is never kept as a page; a malformed visibility is the default.
    expect(tools.find((t) => t.name === "Evil")!.ui).toBeUndefined();
    expect(tools.find((t) => t.name === "Plain")!.ui).toBeUndefined();
    // Every tool, the app-only one too, for the page's own checks.
    expect(mcp.uiTools("acme-charts", "Chart").map((t) => [t.name, t.ui?.visibility])).toEqual([["Chart", ["model", "app"]], ["Refresh", ["app"]], ["Evil", undefined], ["Plain", undefined]]);
    expect(mcp.uiTools("nope", "Chart")).toEqual([]);
    const contents = await mcp.readUi("acme-charts", "Chart", "ui://charts/p", BOT);
    expect(contents).toHaveLength(2);
    expect(contents[0]).toMatchObject({ uri: "ui://charts/p", text: "<p>hi</p>", _meta: { ui: { csp: { connectDomains: ["https://api.example.com"] } } } });
    expect(contents[1]).toMatchObject({ blobBase64: "aGk=" });
    expect(calls.find((c) => c.tool === "resources/read:ui://charts/p")?.as).toEqual(BOT);
    // A server this computer doesn't serve is refused.
    await expect(mcp.readUi("nope", "Chart", "ui://charts/p", BOT)).rejects.toThrow();
  } finally {
    mcp.close();
  }
});

// A plugin the host reports as STARTING, whose first listing failed on the way up: a turn at the engine's start waits a
// bounded moment (MCP_STARTING_PLUGIN_WAIT_MS) for its tools, and goes ahead without them if it doesn't come.
function startingHost(fake: ReturnType<typeof fakeHost>, state: { value: "idle" | "starting" | "running" }) {
  const watchers = new Listeners<{ pluginId: string; state: string; crashes: number }>();
  const host = {
    ...fake.host,
    status: (pluginId: string) => ({ pluginId, state: state.value, crashes: 0 }),
    watch: (fn: (s: { pluginId: string; state: string; crashes: number }) => void) => watchers.add(fn),
  };
  return { host: host as never, emit: () => watchers.emit({ pluginId: "moss/web", state: state.value, crashes: 0 }) };
}

test("a first turn waits for a starting plugin to register its tools when they come inside the bound, and sees them", async () => {
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host" })], { "moss/web": "/nonexistent" });
  const fake = fakeHost();
  let up = false;
  fake.gate((_p, server) => (server === "web" && !up ? Promise.reject(new Error("the plugin is still starting")) : undefined));
  const state = { value: "starting" as "idle" | "starting" | "running" };
  const h = startingHost(fake, state);
  const lines: string[] = [];
  const mcp = new PluginMcp({ registry, host: h.host, self: () => "Studio", log: (l) => lines.push(l), listTimeoutMs: 1_000 });
  try {
    await mcp.refresh();
    expect(names(mcp)).toEqual([]);
    const t0 = Date.now();
    const waited = mcp.settled(5_000);
    setTimeout(() => { up = true; state.value = "running"; h.emit(); }, 150);
    await waited;
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(100);
    expect(took).toBeLessThan(MCP_STARTING_PLUGIN_WAIT_MS);
    // The turn's open reads the listing right after the wait: the tools are in it.
    await mcp.settled(5_000);
    expect(names(mcp).length).toBeGreaterThan(0);
    expect(lines.filter((l) => l.includes("went ahead without its tools"))).toEqual([]);
  } finally {
    mcp.close();
  }
}, 15_000);

test("a first turn goes ahead at the bound when a starting plugin never registers, logging it once", async () => {
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host" })], { "moss/web": "/nonexistent" });
  const fake = fakeHost();
  fake.gate((_p, server) => (server === "web" ? Promise.reject(new Error("the plugin is still starting")) : undefined));
  const state = { value: "starting" as "idle" | "starting" | "running" };
  const lines: string[] = [];
  const mcp = new PluginMcp({ registry, host: startingHost(fake, state).host, self: () => "Studio", log: (l) => lines.push(l), listTimeoutMs: 1_000 });
  try {
    await mcp.refresh();
    const t0 = Date.now();
    await mcp.settled(10_000);
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(MCP_STARTING_PLUGIN_WAIT_MS - 50);
    expect(took).toBeLessThan(MCP_STARTING_PLUGIN_WAIT_MS + 1_000);
    expect(names(mcp)).toEqual([]);
    await mcp.settled(10_000);
    expect(lines.filter((l) => l.includes("moss/web: still starting"))).toHaveLength(1);
  } finally {
    mcp.close();
  }
}, 20_000);

test("no plugin starting, no added delay: an idle, running or failed-but-not-starting plugin holds no turn", async () => {
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host" })], { "moss/web": "/nonexistent" });
  const fake = fakeHost();
  fake.gate((_p, server) => (server === "web" ? Promise.reject(new Error("failed")) : undefined));
  const state = { value: "idle" as "idle" | "starting" | "running" };
  const mcp = new PluginMcp({ registry, host: startingHost(fake, state).host, self: () => "Studio", log: () => {}, listTimeoutMs: 1_000 });
  try {
    await mcp.refresh();
    for (const v of ["idle", "running"] as const) {
      state.value = v;
      const t0 = Date.now();
      await mcp.settled(5_000);
      expect(Date.now() - t0).toBeLessThan(50);
    }
  } finally {
    mcp.close();
  }
}, 15_000);

test("a turn cancelled during the starting-plugin wait ends at once", async () => {
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host" })], { "moss/web": "/nonexistent" });
  const fake = fakeHost();
  fake.gate((_p, server) => (server === "web" ? Promise.reject(new Error("the plugin is still starting")) : undefined));
  const state = { value: "starting" as "idle" | "starting" | "running" };
  const mcp = new PluginMcp({ registry, host: startingHost(fake, state).host, self: () => "Studio", log: () => {}, listTimeoutMs: 1_000 });
  try {
    await mcp.refresh();
    const ctl = new AbortController();
    const t0 = Date.now();
    const waited = mcp.settled(10_000, ctl.signal);
    setTimeout(() => ctl.abort(), 100);
    await waited;
    expect(Date.now() - t0).toBeLessThan(500);
    // Already cancelled: no wait at all, and the plugin is not given up on by a cancelled turn.
    const t1 = Date.now();
    await mcp.settled(10_000, ctl.signal);
    expect(Date.now() - t1).toBeLessThan(50);
    const t2 = Date.now();
    await mcp.settled(10_000);
    expect(Date.now() - t2).toBeGreaterThanOrEqual(MCP_STARTING_PLUGIN_WAIT_MS - 50);
  } finally {
    mcp.close();
  }
}, 20_000);

test("a plugin stuck in starting costs one turn the bound, not every turn; it is waited for again after it leaves starting and starts again", async () => {
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host" })], { "moss/web": "/nonexistent" });
  const fake = fakeHost();
  fake.gate((_p, server) => (server === "web" ? Promise.reject(new Error("the plugin is still starting")) : undefined));
  const state = { value: "starting" as "idle" | "starting" | "running" | "stopped" };
  const h = startingHost(fake, state as never);
  const mcp = new PluginMcp({ registry, host: h.host, self: () => "Studio", log: () => {}, listTimeoutMs: 1_000 });
  try {
    await mcp.refresh();
    const t0 = Date.now();
    await mcp.settled(10_000);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(MCP_STARTING_PLUGIN_WAIT_MS - 50);
    // The second turn, the same plugin still stuck: no added delay.
    const t1 = Date.now();
    await mcp.settled(10_000);
    expect(Date.now() - t1).toBeLessThan(50);
    // It fails (leaves starting), then starts again: waited for once more.
    state.value = "stopped";
    h.emit();
    await Bun.sleep(10);
    state.value = "starting";
    h.emit();
    const t2 = Date.now();
    await mcp.settled(10_000);
    expect(Date.now() - t2).toBeGreaterThanOrEqual(MCP_STARTING_PLUGIN_WAIT_MS - 50);
  } finally {
    mcp.close();
  }
}, 30_000);

// The first turn after an engine start is held for the bundled plugins' tool lists (the web plugin's), 3 s at most, then goes without.
test("the first turn after a start waits for a bundled plugin whose tools list late, inside the bound, and sees them; the next turn waits for nothing", async () => {
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host" })], { "moss/web": "/nonexistent" });
  const fake = fakeHost();
  fake.gate((_p, server) => (server === "web" ? new Promise<void>((r) => setTimeout(r, 700)) : undefined));
  const lines: string[] = [];
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: (l) => lines.push(l), listTimeoutMs: 10_000 });
  try {
    // No refresh has run (the engine has just started): nothing is listed or listing.
    expect(names(mcp)).toEqual([]);
    expect(mcp.stillStarting().map((p) => p.id)).toEqual(["moss/web"]);
    const t0 = Date.now();
    // Every bundled plugin listed inside the bound: nothing is still loading, so the turn carries no line.
    await mcp.settled(5_000);
    expect(mcp.takeFirstTurnLeft()).toEqual([]);
    expect(mcp.stillStarting()).toEqual([]);
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(600);
    expect(took).toBeLessThan(MCP_FIRST_TURN_BUNDLED_WAIT_MS);
    expect(names(mcp).length).toBeGreaterThan(0);
    expect(lines.filter((l) => l.includes("first turn after the start"))).toEqual([]);
    const t1 = Date.now();
    await mcp.settled(5_000);
    expect(Date.now() - t1).toBeLessThan(200);
  } finally {
    mcp.close();
  }
}, 15_000);

test("the first turn goes ahead at the bound when a bundled plugin lists later, logging one line; only that turn is held", async () => {
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host" })], { "moss/web": "/nonexistent" });
  const fake = fakeHost();
  fake.gate((_p, server) => (server === "web" ? new Promise<void>((r) => setTimeout(r, 6_000)) : undefined));
  const lines: string[] = [];
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: (l) => lines.push(l), listTimeoutMs: 20_000 });
  try {
    const t0 = Date.now();
    // The turn that went ahead is told which plugins are still loading, once: later turns are told nothing.
    await mcp.settled(1_000);
    const loading = mcp.takeFirstTurnLeft();
    expect(loading).toEqual(["moss/web"]);
    expect(toolsLoadingNote(loading)).toBe("Tools still loading: moss/web. They will be available from your next turn.");
    expect(toolsLoadingNote(["Web", "Browser"])).toBe("Tools still loading: Web, Browser. They will be available from your next turn.");
    // Handed out once.
    expect(mcp.takeFirstTurnLeft()).toEqual([]);
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(MCP_FIRST_TURN_BUNDLED_WAIT_MS - 100);
    expect(took).toBeLessThan(MCP_FIRST_TURN_BUNDLED_WAIT_MS + 1_500);
    expect(names(mcp)).toEqual([]);
    expect(lines.filter((l) => l.includes("first turn after the start went ahead without the tools of moss/web"))).toHaveLength(1);
    // The next turn is not held by this rule (its own wait is the caller's 100 ms, for the listing still going).
    const t1 = Date.now();
    await mcp.settled(100);
    expect(mcp.takeFirstTurnLeft()).toEqual([]);
    expect(Date.now() - t1).toBeLessThan(1_000);
    expect(lines.filter((l) => l.includes("first turn after the start"))).toHaveLength(1);
  } finally {
    mcp.close();
  }
}, 20_000);

// A slow start (a loaded runner, 2026-12-13): the waits before the first turn's hold can use up its 3 s, and a bundled plugin
// still starting has its listing refused. Either way the turn goes without those tools, and it must still be told so.
test("the first turn whose 3 s the waits before it used up still logs its line and names the bundled tools it went without", async () => {
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host" })], { "moss/web": "/nonexistent" });
  const fake = fakeHost();
  fake.gate((_p, server) => (server === "web" ? new Promise<void>((r) => setTimeout(r, 8_000)) : undefined));
  const lines: string[] = [];
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: (l) => lines.push(l), listTimeoutMs: 20_000 });
  try {
    // The listing is already going when the turn starts, and the turn's own listing wait (4 s) is longer than the first turn's bound.
    void mcp.refresh().catch(() => {});
    const t0 = Date.now();
    await mcp.settled(4_000);
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(3_900);
    // Nothing is left of the bound: no wait is added after the listing wait.
    expect(took).toBeLessThan(5_000);
    expect(names(mcp)).toEqual([]);
    expect(lines.filter((l) => l.includes("first turn after the start went ahead without the tools of moss/web"))).toHaveLength(1);
    expect(mcp.takeFirstTurnLeft()).toEqual(["moss/web"]);
  } finally {
    mcp.close();
  }
}, 20_000);

test("the first turn that went without a bundled plugin still starting (its listing refused) logs its line and names it", async () => {
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host" })], { "moss/web": "/nonexistent" });
  const fake = fakeHost();
  fake.gate((_p, server) => (server === "web" ? Promise.reject(new Error("the plugin is still starting")) : undefined));
  const state = { value: "starting" as "idle" | "starting" | "running" };
  const lines: string[] = [];
  const mcp = new PluginMcp({ registry, host: startingHost(fake, state).host, self: () => "Studio", log: (l) => lines.push(l), listTimeoutMs: 1_000 });
  try {
    await mcp.refresh();
    const t0 = Date.now();
    await mcp.settled(10_000);
    // The starting plugin's own wait, and no second one after it.
    expect(Date.now() - t0).toBeLessThan(MCP_STARTING_PLUGIN_WAIT_MS + 1_000);
    expect(lines.filter((l) => l.includes("moss/web: still starting"))).toHaveLength(1);
    expect(lines.filter((l) => l.includes("first turn after the start went ahead without the tools of moss/web"))).toHaveLength(1);
    expect(mcp.takeFirstTurnLeft()).toEqual(["moss/web"]);
  } finally {
    mcp.close();
  }
}, 20_000);

test("the plugins left behind are named by their manifest name, kept until a session takes them, and only those still unlisted then", async () => {
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host" })], { "moss/web": "/nonexistent" }, { "moss/web": { name: { en: "Web", de: "Netz" } } });
  const fake = fakeHost();
  fake.gate((_p, server) => (server === "web" ? new Promise<void>((r) => setTimeout(r, 4_000)) : undefined));
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: () => {}, listTimeoutMs: 20_000 });
  try {
    // A caller that never takes them (the agents' bridge) leaves them for the next session turn.
    await mcp.settled(1_000);
    await mcp.settled(100);
    expect(mcp.takeFirstTurnLeft()).toEqual(["Web"]);
    expect(mcp.takeFirstTurnLeft()).toEqual([]);
  } finally {
    mcp.close();
  }
}, 20_000);

test("plugins listed by the time a session takes them are not named", async () => {
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host" })], { "moss/web": "/nonexistent" }, { "moss/web": { name: "Web" } });
  const fake = fakeHost();
  fake.gate((_p, server) => (server === "web" ? new Promise<void>((r) => setTimeout(r, 4_000)) : undefined));
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: () => {}, listTimeoutMs: 20_000 });
  try {
    await mcp.settled(1_000);
    await new Promise<void>((r) => { const t = setInterval(() => { if (names(mcp).length > 0) { clearInterval(t); r(); } }, 50); });
    expect(mcp.takeFirstTurnLeft()).toEqual([]);
  } finally {
    mcp.close();
  }
}, 20_000);

test("the first turn copies the server list once per look and checks each plugin's origin once in it", async () => {
  const servers = Array.from({ length: 20 }, (_, i) => entry("acme", "tool-" + i, { type: "host" }));
  const source = fakeRegistry(servers, { acme: "/nonexistent" });
  let lists = 0, records = 0;
  const registry = {
    ...source,
    entries(point: string) { lists++; return source.entries(point); },
    get(id: string) { records++; return source.get(id); },
  };
  const mcp = new PluginMcp({ registry, host: fakeHost().host, self: () => "Studio" });
  try {
    await mcp.settled(5_000);
    // At demand, before waiting, then at handoff. Each still checks all twenty unlisted servers.
    expect({ lists, records }).toEqual({ lists: 3, records: 63 });
  } finally { mcp.close(); }
});

test("a first turn with no bundled plugin unlisted is not held", async () => {
  const registry = fakeRegistry([entry("acme/tool", "tool", { type: "host" })], { "acme/tool": "/nonexistent" });
  const fake = fakeHost();
  fake.gate((_p, server) => (server === "tool" ? new Promise<void>((r) => setTimeout(r, 1_500)) : undefined));
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: () => {}, listTimeoutMs: 10_000 });
  try {
    const t0 = Date.now();
    await mcp.settled(5_000);
    expect(Date.now() - t0).toBeLessThan(300);
  } finally {
    mcp.close();
  }
}, 15_000);

test("a bundled plugin switched off never costs the first turn its wait (its entry off, or its record disabled)", async () => {
  for (const [label, entries, records] of [
    ["entry off", [entry("moss/web", "web", { type: "host" }, "off")], {}],
    ["record disabled", [entry("moss/web", "web", { type: "host" })], { "moss/web": { enabled: false, state: "off" } }],
  ] as const) {
    const registry = fakeRegistry([...entries], { "moss/web": "/nonexistent" }, {}, records as Record<string, Record<string, unknown>>);
    const fake = fakeHost();
    fake.gate((_p, server) => (server === "web" ? new Promise<void>((r) => setTimeout(r, 5_000)) : undefined));
    const lines: string[] = [];
    const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: (l) => lines.push(l), listTimeoutMs: 10_000 });
    try {
      const t0 = Date.now();
      await mcp.settled(5_000);
      expect([label, Date.now() - t0 < 300]).toEqual([label, true]);
      expect(lines.filter((l) => l.includes("first turn after the start"))).toEqual([]);
    } finally {
      mcp.close();
    }
  }
}, 15_000);

test("the first turn's own refresh failing is logged, never an unhandled rejection", async () => {
  const registry = fakeRegistry([entry("moss/web", "web", { type: "host" })], { "moss/web": "/nonexistent" });
  const fake = fakeHost();
  const lines: string[] = [];
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: (l) => lines.push(l), listTimeoutMs: 10_000 });
  const unhandled: unknown[] = [];
  const on = (e: unknown) => { unhandled.push(e); };
  process.on("unhandledRejection", on);
  try {
    (mcp as unknown as { refresh: () => Promise<void> }).refresh = () => Promise.reject(new Error("boom"));
    const t0 = Date.now();
    await mcp.settled(200);
    await new Promise((r) => setTimeout(r, 50));
    expect(lines.filter((l) => l.includes("the first turn's listing failed: boom"))).toHaveLength(1);
    expect(unhandled).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(MCP_FIRST_TURN_BUNDLED_WAIT_MS + 1_500);
  } finally {
    process.off("unhandledRejection", on);
    mcp.close();
  }
}, 15_000);

test("a server that did not answer its first listing in time is listed again by itself, and its tools are then listed", async () => {
  const registry = fakeRegistry([entry("moss", "web", { type: "host" })], { moss: "/nonexistent" });
  const fake = fakeHost();
  let opens = 0;
  fake.gate((_p, server) => (server === "web" && ++opens === 1 ? new Promise<void>(() => {}) : undefined));
  const lines: string[] = [];
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: (l) => lines.push(l), listTimeoutMs: 80, listRetryMs: [30, 30] });
  try {
    await mcp.refresh();
    expect(names(mcp)).toEqual([]);
    for (let i = 0; i < 60 && names(mcp).length === 0; i++) await Bun.sleep(25);
    expect(names(mcp)).toEqual(["web"]);
    expect(mcp.servers("bot")[0]!.tools.map((t) => t.name)).toEqual(["WebSearch", "WebFetch", "Later"]);
    expect(lines).toEqual([
      expect.stringMatching(/^plugin MCP moss\/web: its tools couldn't be listed: .*; trying again in 0 s$/),
      "plugin MCP moss/web: listed 3 tool(s): WebSearch, WebFetch, Later (after 1 try)",
    ]);
  } finally {
    mcp.close();
  }
});

test("a server that waits for the user's key is not tried again by time", async () => {
  const registry = fakeRegistry([entry("acme", "forecast", { type: "host" })], { acme: "/nonexistent" });
  const fake = fakeHost();
  let opens = 0;
  fake.gate(() => { opens++; return Promise.reject(new Error("secret WEATHER_KEY is not set")); });
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: () => {}, listTimeoutMs: 200, listRetryMs: [20, 20] });
  try {
    await mcp.refresh();
    await Bun.sleep(250);
    expect(opens).toBe(1);
    expect(names(mcp)).toEqual([]);
  } finally {
    mcp.close();
  }
});

test("after the last delay a failing server is not tried again by itself, and says so once; the default waits run 5 s to 300 s", async () => {
  expect(LIST_RETRY_MS).toEqual([5_000, 15_000, 30_000, 60_000, 120_000, 300_000]);
  const registry = fakeRegistry([entry("acme", "broken", { type: "host" })], { acme: "/nonexistent" });
  const fake = fakeHost();
  let opens = 0;
  fake.gate(() => { opens++; return Promise.reject(new Error("no such program")); });
  const lines: string[] = [];
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: (l) => lines.push(l), listTimeoutMs: 200, listRetryMs: [20, 20] });
  try {
    await mcp.refresh();
    await Bun.sleep(400);
    expect(opens).toBe(3);
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe("plugin MCP acme/broken: its tools couldn't be listed: no such program; it isn't tried again by itself now");
    // Another trigger lists it again and the tries start over.
    await mcp.refresh();
    await Bun.sleep(150);
    expect(opens).toBe(6);
  } finally {
    mcp.close();
  }
});

test("a server no longer wanted (its plugin removed) is not tried again", async () => {
  const entries = [entry("acme", "broken", { type: "host" })];
  const registry = fakeRegistry(entries, { acme: "/nonexistent" });
  const fake = fakeHost();
  let opens = 0;
  fake.gate(() => { opens++; return Promise.reject(new Error("no such program")); });
  const mcp = new PluginMcp({ registry, host: fake.host, self: () => "Studio", log: () => {}, listTimeoutMs: 200, listRetryMs: [80] });
  try {
    await mcp.refresh();
    expect(opens).toBe(1);
    entries.splice(0, 1);
    await mcp.refresh();
    await Bun.sleep(200);
    expect(opens).toBe(1);
  } finally {
    mcp.close();
  }
});

test("a file a host half hands back by path is checked against that plugin's own temp folder; a stdio or http server's, or one outside it, is not saved", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moss-handed-pmcp-"));
  temps.push(folder);
  const tmp = join(folder, "plugin-tmp");
  mkdirSync(tmp);
  writeFileSync(join(tmp, "clip.mp4"), "bytes");
  writeFileSync(join(folder, "outside.mp4"), "bytes");
  const registry = fakeRegistry([
    entry("acme", "media", { type: "host", tools: { "*": "preload" } }),
    entry("acme", "shell", { type: "stdio", command: "x", tools: { "*": "preload" } }),
  ], { acme: folder });
  const fake = fakeHost(() => ["Make"]);
  const mcp = new PluginMcp({ registry, host: fake.host, stdio: fake.host, self: () => "Studio", computers: () => ["Studio"] });
  const link = (path: string) => ({ type: "resource_link", uri: `file://${path}`, name: "clip", mimeType: "video/mp4" });
  try {
    await mcp.refresh();
    fake.tempFolder(tmp);
    fake.content([{ type: "text", text: "made" }, link(join(tmp, "clip.mp4")), link(join(folder, "outside.mp4")), { type: "resource_link", uri: "https://example.com/a.mp4", name: "a" }]);
    const r = await mcp.call({ server: "acme-media", tool: "Make", input: {}, as: BOT, session: "s1" });
    expect(r.content.map((c) => c.type)).toEqual(["text", "resource_link", "text", "resource_link"]);
    expect((r.content[2] as { text: string }).text).toBe("A file the tool returned wasn't saved: it isn't inside the plugin's own temp folder");
    expect((r.content[3] as { uri: string }).uri).toBe("https://example.com/a.mp4");
    // The same link from a stdio server is not a host half's: never taken.
    const s = await mcp.call({ server: "acme-shell", tool: "Make", input: {}, as: BOT, session: "s1" });
    expect(JSON.stringify(s)).not.toContain("file:");
    expect((s.content[1] as { text: string }).text).toContain("plugin's own host half");
    // The result's size cap cuts a big text item, never a link to a file that came after it.
    fake.content([{ type: "text", text: "x".repeat(RESULT_MAX_CHARS + 100) }, link(join(tmp, "clip.mp4"))]);
    const big = await mcp.call({ server: "acme-media", tool: "Make", input: {}, as: BOT, session: "s1" });
    expect(big.content.map((c) => c.type)).toEqual(["text", "resource_link", "text"]);
    expect((big.content[1] as { uri: string }).uri).toBe(`file://${join(tmp, "clip.mp4")}`);
    // A host half whose temp folder the host can't name has no file taken either.
    fake.tempFolder(undefined);
    const n = await mcp.call({ server: "acme-media", tool: "Make", input: {}, as: BOT, session: "s1" });
    expect(JSON.stringify(n)).not.toContain("file:");
  } finally {
    mcp.close();
  }
});

test("refreshing 10 servers slices starts and listing answers across loop turns under 1 s and records named steps", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moss-slice-pmcp-"));
  temps.push(folder);
  writeFileSync(join(folder, "instructions.md"), "Use carefully.\n");
  const busyWait = (ms: number): void => {
    const until = performance.now() + ms;
    while (performance.now() < until) { /* simulate synchronous connect / post-listing work */ }
  };
  const count = 10;
  const ids = Array.from({ length: count }, (_, i) => `p${i}`);
  const entries = ids.map((id) => entry(id, "srv", { type: "host", tools: { "*": "preload" }, instructions: "instructions.md" }));
  const folders = Object.fromEntries(ids.map((id) => [id, folder]));
  const registry = fakeRegistry(entries, folders);
  const pendingLists: (() => void)[] = [];
  const host = new CorePluginHost({
    clock: new SystemClock(),
    computer: "Studio",
    record: (id) => (ids.includes(id) ? { id, source: "local", process: "own", folder, entry: "index.js", dataFolder: folder } : undefined),
    connect(_proc, pluginId): RpcPeer {
      busyWait(130);
      const handlers = new Map<string, RpcHandler>();
      const closes: (() => void)[] = [];
      let closed = false;
      return {
        request: () => Promise.resolve({}),
        notify(method, params) {
          if (closed || method !== "pluginHost.mcpMessage") return;
          const { channel, message } = params as { channel: string; message: Record<string, unknown> };
          if (message.method === "initialize") {
            queueMicrotask(() => {
              if (!closed) handlers.get("pluginHost.mcpMessage")?.({ channel, message: { jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: pluginId, version: "1" } } } });
            });
          } else if (message.method === "tools/list") {
            pendingLists.push(() => {
              if (!closed) handlers.get("pluginHost.mcpMessage")?.({ channel, message: { jsonrpc: "2.0", id: message.id, result: { tools: [{ name: `Tool_${pluginId}`, description: "A tool.", inputSchema: { type: "object" } }] } } });
            });
            if (pendingLists.length === count) {
              const all = pendingLists.splice(0);
              queueMicrotask(() => { for (const emit of all) emit(); });
            }
          }
        },
        handle(method, fn) { handlers.set(method, fn); },
        onClose(fn) { closes.push(fn); },
        close() { if (closed) return; closed = true; for (const fn of closes.splice(0)) fn(); },
        get closed() { return closed; },
      };
    },
  });
  const steps = new Set<string>();
  const offSteps = observeNamedSteps((name) => steps.add(name));
  const mcp = new PluginMcp({
    registry,
    host,
    self: () => "Studio",
    onListed: () => busyWait(130),
  });
  let lastTick = performance.now();
  let maxGap = 0;
  const ticker = setInterval(() => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - lastTick - 25);
    lastTick = now;
  }, 25);
  try {
    await mcp.refresh();
    const now = performance.now();
    maxGap = Math.max(maxGap, now - lastTick - 25);
    expect(mcp.servers("bot").length).toBe(count);
    expect(mcp.servers("bot").every((s) => s.instructions === "Use carefully.")).toBe(true);
    expect(maxGap).toBeLessThan(1_000);
    for (const name of [
      "plugin MCP: refresh",
      "plugin host: connect",
      "plugin MCP: a server's listing started",
      "plugin MCP: a listing's tools read",
      "plugin MCP: a server's instructions read",
      "plugin MCP: a listing published",
      "plugin MCP: listing watchers told",
      "plugin MCP: tool clashes checked",
      "plugin MCP: onListed",
    ]) {
      expect(steps.has(name)).toBe(true);
    }
  } finally {
    clearInterval(ticker);
    offSteps();
    mcp.close();
  }
}, 20_000);

test("a plugin stopped on purpose (being removed) before or during a queued listing ends quietly with no failure log", async () => {
  const folder = mkdtempSync(join(tmpdir(), "moss-rm-pmcp-"));
  temps.push(folder);
  const registry = fakeRegistry([entry("acc-juniper", "stage", { type: "host" })], { "acc-juniper": folder });
  const logs: string[] = [];
  const host = {
    openMcp: async () => { throw new ContractError("plugin_stopped", "plugin stopped: being removed"); },
    status: () => ({ pluginId: "acc-juniper", crashes: 0, state: "stopped", reason: "being removed" }) as never,
  };
  const mcp = new PluginMcp({ registry, host, self: () => "Studio", log: (l) => logs.push(l) });
  try {
    await mcp.refresh();
    expect(logs.some((l) => l.includes("couldn't be listed"))).toBe(false);
  } finally {
    mcp.close();
  }
});

test("one home (an attached session's list): no environment field, a bundled plugin with a helper follows the attach and one without doesn't; another environment's servers only through remoteOnly", async () => {

  const registry = fakeRegistry([
    entry("moss/sky", "sky", { type: "host", perComputer: true, tools: { "*": "preload" } }),
    entry("moss/browse", "browse", { type: "host", perComputer: true, tools: { "*": "preload" } }),
    entry("acme", "blender", { type: "host", perComputer: true, tools: { "*": "preload" } }),
    entry("moss/mac-calendar", "calendar", { type: "host", perComputer: true, tools: { "*": "on-demand" } }),
  ], { "moss/sky": "/nonexistent", "moss/browse": "/nonexistent", acme: "/nonexistent", "moss/mac-calendar": "/nonexistent" }, { "moss/sky": { helper: { app: "Sky Helper.app" } }, "moss/mac-calendar": { helper: { of: "moss/mac-connect", asks: "calendar" } } });
  const CALENDAR = "calendar";
  const running: Record<string, string[]> = { sky: ["Studio", "Laptop"], browse: ["Studio", "Laptop"], "acme-blender": ["Studio", "Laptop"], [CALENDAR]: ["Studio", "Laptop"] };
  const remote = { server: "acme-maya", plugin: "acme", tools: [{ name: "Render", inputSchema: { type: "object" as const, properties: { scene: { type: "string" } } }, load: "on-demand" as const }], computers: ["Laptop"], reachable: true };
  const mcp = new PluginMcp({ registry, host: fakeHost().host, self: () => "Studio", computers: (s) => running[s] ?? [], remoteServers: () => [remote], otherServers: () => [remote] });
  try {
    await mcp.refresh();
    // By folder, as before: a computer field on the tools of a server two computers run, and the other computer's server filled in.
    const placed = mcp.servers("bot");
    expect(placed.find((s) => s.server === "acme-blender")!.tools[0]!.inputSchema.properties).toHaveProperty("computer");
    expect(placed.map((s) => s.server)).toContain("acme-maya");
    // One home: this computer's servers only, each tool's own schema, the same wherever the session is attached.
    const one = mcp.servers("bot", undefined, undefined, { oneHome: true });
    expect(one.map((s) => s.server).sort()).toEqual(["acme-blender", "browse", CALENDAR, "sky"]);
    // The person's own apps borrow a helper that acts on no screen: they answer from home, and another environment's is reached by its name.
    expect(one.find((s) => s.server === CALENDAR)!.tools.some((t) => t.followsAttach === true)).toBe(false);
    for (const s of one) for (const t of s.tools) expect(Object.keys((t.inputSchema.properties ?? {}) as Record<string, unknown>)).not.toContain("computer");
    expect(one.find((s) => s.server === "sky")!.tools.every((t) => t.followsAttach === true)).toBe(true);
    expect(one.find((s) => s.server === "browse")!.tools.some((t) => t.followsAttach === true)).toBe(false);
    expect(one.find((s) => s.server === "acme-blender")!.tools.some((t) => t.followsAttach === true)).toBe(false);
    expect(one.find((s) => s.server === "sky")!.computers).toEqual(["Studio", "Laptop"]);
    // What only the Laptop has: found through Glossary and run with run_tool, never in the list.
    expect(mcp.remoteOnly("bot").map((s) => [s.server, s.home === true, s.computers])).toEqual([["acme-maya", false, ["Laptop"]], [CALENDAR, true, ["Laptop"]]]);
    expect(mcp.remoteOnly("bot")[0]!.tools[0]!.inputSchema).toEqual(remote.tools[0]!.inputSchema);
  } finally {
    mcp.close();
  }
});

test("one of the person's own apps that is off at home and on on another environment: found for run_tool under its own name, there alone, and in no list of home's", async () => {
  const listed = { server: "calendar", plugin: "moss/mac-calendar", tools: [{ name: "FindEvents", inputSchema: { type: "object" as const }, load: "on-demand" as const }], computers: ["Laptop"], reachable: true };
  for (const state of ["off", "missing"]) {
    const registry = fakeRegistry([], state === "off" ? { "moss/mac-calendar": "/nonexistent" } : {}, { "moss/mac-calendar": { helper: { of: "moss/mac-connect", asks: "calendar" } } }, { "moss/mac-calendar": { enabled: false, state: "off" } });
    const mcp = new PluginMcp({ registry, host: fakeHost().host, self: () => "Studio", computers: () => ["Laptop"], otherServers: () => [listed] });
    try {
      await mcp.refresh();
      for (const kind of ["bot", "coding"] as const) {
        expect(mcp.servers(kind, undefined, undefined, { oneHome: true })).toEqual([]);
        const [there, ...more] = mcp.remoteOnly(kind);
        expect(more).toEqual([]);
        expect([there!.home, there!.computers]).toEqual([undefined, ["Laptop"]]);
        expect(otherToolsOf([there!])[0]).toMatchObject({ full: "mcp__calendar__FindEvents", app: true, computers: ["Laptop"] });
      }
    } finally {
      mcp.close();
    }
  }
});

test("at a start the plugins are woken one after the other, MOSS's own first; every one is listed in the end", async () => {
  const ids = ["editor", "moss/web", "acme", "moss/files"];
  const registry = fakeRegistry(ids.map((id) => entry(id, `${id.split("/").at(-1)}-kit`, { type: "host" })), Object.fromEntries(ids.map((id) => [id, "/nowhere"])));
  const { host, opened, gate } = fakeHost(() => ["Do"]);
  const waits = new Map<string, () => void>();
  gate((plugin) => new Promise<void>((r) => waits.set(plugin, r)));
  const mcp = new PluginMcp({ registry, host, self: () => "Studio", starts: new StartLine({ processors: 2 }) });
  try {
    const all = mcp.refresh();
    const order: string[] = [];
    for (let i = 0; i < ids.length; i++) {
      while (waits.size === 0) await Bun.sleep(1);
      await Bun.sleep(20);
      expect([...waits.keys()]).toHaveLength(1);
      const [id, go] = [...waits][0]!;
      waits.delete(id); order.push(id); go();
    }
    await all;
    // The first goes as it comes; what still waits goes by what it is.
    expect(order).toEqual(["editor", "moss/web", "moss/files", "acme"]);
    expect(mcp.servers("bot").map((s) => s.plugin).sort()).toEqual([...ids].sort());
    expect(opened).toHaveLength(4);
  } finally { mcp.close(); }
});

test("a turn also brings forward a listing that hasn't reached the start line yet", async () => {
  const registry = fakeRegistry([entry("acme", "kit", { type: "host" })], { acme: "/nowhere" });
  const { host, opened } = fakeHost(() => ["Do"]);
  const lookup = Promise.withResolvers<string>();
  const starts = new StartLine({ processors: 2 });
  const busy = Promise.withResolvers<void>();
  const other = starts.first(() => busy.promise);
  const mcp = new PluginMcp({ registry, host, self: () => "Studio", starts,
    kept: async () => undefined, besides: () => lookup.promise });
  try {
    const all = mcp.refresh();
    expect(starts.waiting()).toEqual([]);
    const turn = mcp.settled(1_000);
    lookup.resolve("ready");
    await turn;
    expect(opened).toHaveLength(1);
    await all;
    expect(mcp.servers("bot")).toHaveLength(1);
  } finally { busy.resolve(); await other; mcp.close(); }
});

test("a turn brings what still waits forward at once", async () => {
  const ids = ["moss/a", "moss/b", "moss/c"];
  const registry = fakeRegistry(ids.map((id) => entry(id, `${id.split("/").at(-1)}-kit`, { type: "host" })), Object.fromEntries(ids.map((id) => [id, "/nowhere"])));
  const { host, gate } = fakeHost(() => ["Do"]);
  const waits: (() => void)[] = [];
  gate(() => new Promise<void>((r) => waits.push(r)));
  const mcp = new PluginMcp({ registry, host, self: () => "Studio", starts: new StartLine({ processors: 2 }) });
  try {
    const all = mcp.refresh();
    while (waits.length === 0) await Bun.sleep(1);
    await Bun.sleep(20);
    expect(waits).toHaveLength(1);
    const turn = mcp.settled(2_000);
    while (waits.length < 3) await Bun.sleep(1);
    for (const go of waits) go();
    await turn;
    await all;
    expect(mcp.servers("bot")).toHaveLength(3);
  } finally { mcp.close(); }
});
