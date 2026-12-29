// A start wakes no plugin only to ask which tools it has: what the plugin last answered counts for the same files of it, on the same environment, and once
// it runs its own answer stands. A call to a tool starts the plugin, and says in plain words when the tool is gone.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { Listeners } from "../../../src/contracts/common";
import type { HostedStatus, McpChannel } from "../../../src/contracts/plugin-host";
import type { Contribution, RegistryChange } from "../../../src/contracts/plugin-registry";
import { KeptListings } from "../../../src/runtime-sdk/turn-loop/kept-listings";
import { hostServersOf, PluginMcp, toolsNotAnsweredNote } from "../../../src/runtime-sdk/turn-loop/plugin-mcp";

const homes: string[] = [];
afterAll(() => { for (const d of homes) rmSync(d, { recursive: true, force: true }); });
const newHome = (): string => { const d = mkdtempSync(join(tmpdir(), "moss-kept-")); homes.push(d); return d; };
const BOT = { kind: "session", sessionId: "s1" } as unknown as Caller, KEY = new Uint8Array(32).fill(7);
const until = async (what: string, ok: () => boolean): Promise<void> => { for (let i = 0; i < 300; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error(`${what}: not in time`); };

type Plugin = { tools: string[]; tree?: string; version?: string; granted?: string[]; dev?: true; fails?: true; /** What its failed start threw, kept as its host's reason. */ threw?: string; /** It answers no question about its tools until then. */ waits?: Promise<void>; /** Its server is a program of its own, started so. */ program?: [string, ...string[]] };
/** One start of the engine on `home`, with one plugin whose program is asleep until something starts it. */
function started(home: string, plugin: Plugin, o: { self?: string; key?: Uint8Array; /** Its settings and sign-ins. */ besides?: () => string; awake?: boolean; off?: Set<string> } = {}) {
  const watchers = new Listeners<HostedStatus>(), changes = new Listeners<RegistryChange>(), woken: string[] = [], ran: string[] = [];
  let state: HostedStatus["state"] = "idle", running = 0;
  const set = (s: HostedStatus["state"]): void => { state = s; watchers.emit({ pluginId: "acme", state, crashes: 0 }); };
  const host = {
    status: (pluginId: string): HostedStatus => ({ pluginId, state, crashes: 0, ...(state === "restarting" && plugin.threw !== undefined ? { reason: plugin.threw } : {}) }),
    watch: (fn: (s: HostedStatus) => void) => watchers.add(fn),
    async openMcp(): Promise<McpChannel> {
      if (plugin.fails) { if (plugin.threw !== undefined) set("restarting"); throw new Error("its program ended"); }
      if (plugin.program !== undefined) { woken.push("acme"); running++; } else if (state !== "running") { woken.push("acme"); set("running"); }
      let closed = false;
      const out = new Listeners<Record<string, unknown>>();
      const reply = (id: unknown, result: unknown) => queueMicrotask(() => out.emit({ jsonrpc: "2.0", id, result }));
      return {
        send(m: Record<string, unknown>) {
          // (Somebody's own server is asked first which protocol it speaks: this one knows no such question.)
          if (m.method === "server/discover") queueMicrotask(() => out.emit({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } }));
          else if (m.method === "initialize") reply(m.id, { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "x", version: "1" } });
          else if (m.method === "tools/list") void (plugin.waits ?? Promise.resolve()).then(() => reply(m.id, { tools: plugin.tools.map((name) => ({ name, description: `Does ${name}.`, inputSchema: { type: "object" } })) }));
          else if (m.method === "tools/call") { const { name } = m.params as { name: string }; ran.push(name); reply(m.id, { content: [{ type: "text", text: `ran ${name}` }] }); }
        },
        onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn), close() { if (!closed && plugin.program !== undefined) running--; closed = true; }, get closed() { return closed; },
      } as unknown as McpChannel;
    },
  };
  const record = () => ({ id: "acme", source: "user", folder: home, manifest: { name: "Acme" }, enabled: true, state: "active", granted: plugin.granted ?? [], version: plugin.version ?? "1", ...(plugin.dev ? { dev: true } : {}), ...(plugin.tree === undefined ? {} : { treeHash: plugin.tree, okHash: plugin.tree }) });
  const registry = {
    entries: (point: string) => point === "mcpServers" ? [{ point, pluginId: "acme", ref: "mcpServers/tools", entryId: "tools", value: { name: "tools", ...(plugin.program === undefined ? { type: "host" } : { type: "stdio", command: plugin.program[0], args: plugin.program.slice(1) }), tools: { "*": "preload" } }, state: "active" } as unknown as Contribution] : [],
    get: (id: string) => id === "acme" ? record() : undefined, watch: (fn: (c: RegistryChange) => void) => changes.add(fn),
  };
  const said: string[] = [];
  const kept = KeptListings.open({ home, macKey: o.key ?? KEY });
  const mcp = new PluginMcp({ registry: registry as never, host: host as never, self: () => o.self ?? "Studio", kept: () => kept, log: (line) => void said.push(line), stdio: host as never, computers: () => [o.self ?? "Studio"], ...(o.besides === undefined ? {} : { besides: async () => o.besides!() }), ...(o.awake === undefined ? {} : { awake: () => o.awake! }),
    ...(o.off === undefined ? {} : { availability: (_server: string, tool: string) => o.off?.has(tool) ? "off" as const : undefined }) });
  const names = (): string[] => mcp.servers("coding").flatMap((s) => s.tools.map((t) => t.name));
  const server = (): string => mcp.servers("coding")[0]!.server;
  return { mcp, plugin, said, woken, ran, names, running: () => running, start: () => set("running"), call: (tool: string) => mcp.call({ server: server(), tool, input: {}, as: BOT, session: "s1" }) };
}
const written = (home: string): Promise<void> => until("the answers on the disk", () => { try { return readFileSync(join(home, "run", "plugins", "kept-listings.json"), "utf8") !== ""; } catch { return false; } });
/** A first start, whose plugin was asked and is stopped with it. */
async function before(plugin: Plugin, o: Parameters<typeof started>[2] = {}): Promise<string> {
  const home = newHome(), first = started(home, plugin, o);
  await first.mcp.refresh();
  expect([first.names(), first.woken]).toEqual([plugin.tools, ["acme"]]);
  if (plugin.tree !== undefined && plugin.dev !== true) await written(home);
  first.mcp.close();
  return home;
}

test("the next start lists a plugin's tools and starts no plugin for it, however often the list is made again", async () => {
  const plugin = { tools: ["draw", "paint"], tree: "t1" }, next = started(await before(plugin), plugin);
  await next.mcp.refresh();
  await next.mcp.refresh();
  await next.mcp.settled(1_000);
  expect([next.names(), next.woken, next.mcp.stillStarting()]).toEqual([["draw", "paint"], [], []]);
  // Its log says so, as for a plugin that was asked.
  expect(next.said.filter((l) => l.includes("listed "))).toEqual([`plugin MCP acme/tools: listed ${next.names().length} tool(s): ${next.names().join(", ")} (as it last said; it isn't started for that)`]);
  next.mcp.close();
});

test("the first coding turn filters a saved listing by today's tool settings", async () => {
  const plugin = { tools: ["draw", "paint"], tree: "t1" }, off = new Set(["draw"]);
  const next = started(await before(plugin), plugin, { off });
  try {
    await next.mcp.refresh();
    await next.mcp.settled(1_000);
    expect([next.names(), next.woken]).toEqual([["paint"], []]);
    off.add("paint");
    expect(next.names()).toEqual([]);
    off.delete("draw");
    expect(next.names()).toEqual(["draw"]);
  } finally { next.mcp.close(); }
});

test("a call starts the plugin and runs the tool", async () => {
  const plugin = { tools: ["draw"], tree: "t1" }, next = started(await before(plugin), plugin);
  await next.mcp.refresh();
  expect(await next.call("draw")).toMatchObject({ content: [{ type: "text", text: "ran draw" }] });
  expect([next.woken, next.ran]).toEqual([["acme"], ["draw"]]);
  next.mcp.close();
});

test("a call to a tool that is gone says so and runs nothing; what the plugin has now is offered", async () => {
  const home = await before({ tools: ["draw", "paint"], tree: "t1" }), next = started(home, { tools: ["paint", "cut"], tree: "t1" });
  await next.mcp.refresh();
  expect(next.names()).toEqual(["draw", "paint"]);
  await expect(next.call("draw")).rejects.toThrow("Acme has no tool draw any more. Nothing was done. The tools it has now are offered from the next turn.");
  expect([next.names(), next.ran]).toEqual([["paint", "cut"], []]);
  next.mcp.close();
});

test("a plugin that doesn't start says so at the call", async () => {
  const home = await before({ tools: ["draw"], tree: "t1" }), next = started(home, { tools: ["draw"], tree: "t1", fails: true });
  await next.mcp.refresh();
  await expect(next.call("draw")).rejects.toThrow(/^Acme didn't start.*so draw can't be used now\. Nothing was done\.$/);
  next.mcp.close();
});

test("what a plugin threw as it started isn't repeated at the call", async () => {
  const home = await before({ tools: ["draw"], tree: "t1" }), next = started(home, { tools: ["draw"], tree: "t1", fails: true, threw: "start failed: Error: GET https://api.example.test/?key=sample-key-123 failed" });
  await next.mcp.refresh();
  await expect(next.call("draw")).rejects.toThrow(/^Acme didn't start \(the plugin is restarting; why is on its page in Settings, Plugins\), so draw can't be used now\. Nothing was done\.$/);
  next.mcp.close();
});

test("a plugin that is started for something else is asked then, and its own answer stands", async () => {
  const home = await before({ tools: ["draw"], tree: "t1" }), next = started(home, { tools: ["draw", "cut"], tree: "t1" });
  await next.mcp.refresh();
  expect(next.names()).toEqual(["draw"]);
  next.start();
  await until("its own answer", () => next.names().length === 2);
  next.mcp.close();
});

test("a changed or updated plugin, other grants, another environment, and an answer that isn't MOSS's own are asked anew", async () => {
  const was: Plugin = { tools: ["draw"], tree: "t1", version: "1", granted: ["a"] };
  for (const [what, now, o] of [
    ["its files", { ...was, tree: "t2" }, {}], ["its version", { ...was, version: "2" }, {}], ["its grants", { ...was, granted: ["a", "b"] }, {}],
    ["the environment", was, { self: "Laptop" }], ["the signature", was, { key: new Uint8Array(32).fill(8) }],
  ] as [string, Plugin, { self?: string; key?: Uint8Array }][]) {
    const next = started(await before(was), { ...now, tools: ["cut"] }, o);
    await next.mcp.refresh();
    expect([what, next.names(), next.woken]).toEqual([what, ["cut"], ["acme"]]);
    next.mcp.close();
  }
});

test("a plugin in a development folder, one with no hash of its files, and a file that can't be read: each is asked", async () => {
  for (const plugin of [{ tools: ["draw"], tree: "t1", dev: true as const }, { tools: ["draw"] }]) {
    const next = started(await before(plugin), plugin);
    await next.mcp.refresh();
    expect(next.woken).toEqual(["acme"]);
    next.mcp.close();
  }
  const plugin = { tools: ["draw"], tree: "t1" }, home = await before(plugin);
  writeFileSync(join(home, "run", "plugins", "kept-listings.json"), "{");
  const next = started(home, plugin);
  await next.mcp.refresh();
  expect([next.names(), next.woken]).toEqual([["draw"], ["acme"]]);
  next.mcp.close();
});

test("a setting the server names was changed: the plugin is asked", async () => {
  const plugin = { tools: ["draw"], tree: "t1" }, next = started(await before(plugin), plugin);
  await next.mcp.refresh();
  await next.mcp.relist("acme", ["tools"]);
  expect(next.woken).toEqual(["acme"]);
  next.mcp.close();
});

test("a tool that a setting, a key or a sign-in makes possible is there at once: a plugin that rests, and one that runs, is asked as it changes", async () => {
  let signedIn = false;
  const plugin: Plugin = { tools: ["search"], tree: "t1" }, o = { besides: () => JSON.stringify({ signedIn }) };
  for (const runs of [false, true]) {
    signedIn = false;
    plugin.tools = ["search"];
    const next = started(await before(plugin, o), plugin, o);
    await next.mcp.refresh();
    if (runs) next.start();
    expect(next.names()).toEqual(["search"]);
    signedIn = true;
    plugin.tools = ["search", "post"];
    // A turn the person sends right after it waits for the answer.
    void next.mcp.askAgain("acme");
    await next.mcp.settled(2_000);
    expect([runs, next.names()]).toEqual([runs, ["search", "post"]]);
    next.mcp.close();
  }
});

test("changed while MOSS was off, or told that its answer depends on something that can't be read: the plugin is asked at the start", async () => {
  const plugin: Plugin = { tools: ["search"], tree: "t1" }, home = await before(plugin, { besides: () => "signed out" });
  for (const besides of [() => "signed in", () => { throw new Error("locked"); }]) {
    const next = started(home, { ...plugin, tools: ["search", "post"] }, { besides });
    await next.mcp.refresh();
    expect([next.names(), next.woken]).toEqual([["search", "post"], ["acme"]]);
    next.mcp.close();
  }
});

test("a program of the plugin's own folder is started for its first answer and let go; the next start starts nothing; a call starts it, and it stays", async () => {
  for (const program of [["${plugin}/bin/sky"], ["bun", "${plugin}/launcher/sky.mjs", "repl"]] as [string, ...string[]][]) {
    const plugin: Plugin = { tools: ["js"], tree: "t1", program }, home = newHome(), first = started(home, plugin);
    await first.mcp.refresh();
    expect([first.names(), first.woken.length, first.running()]).toEqual([["js"], 1, 0]);
    await written(home);
    first.mcp.close();
    const next = started(home, plugin);
    await next.mcp.refresh();
    await next.mcp.settled(1_000);
    expect([next.names(), next.woken]).toEqual([["js"], []]);
    await next.call("js");
    await next.call("js");
    await next.mcp.refresh();
    expect([next.ran, next.woken.length, next.running()]).toEqual([["js", "js"], 1, 1]);
    next.mcp.close();
  }
});

test("a program that is to run though nobody calls it is started; one that isn't the plugin's own file is asked at each start", async () => {
  const own: Plugin = { tools: ["js"], tree: "t1", program: ["${plugin}/bin/sky"] }, on = started(await before(own), own, { awake: true });
  await on.mcp.refresh();
  expect([on.names(), on.running()]).toEqual([["js"], 1]);
  on.mcp.close();
  const other: Plugin = { tools: ["x"], tree: "t1", program: ["npx", "somebodys-server"] };
  for (let i = 0; i < 2; i++) {
    const next = started(newHome(), other);
    await next.mcp.refresh();
    expect([next.names(), next.woken.length, next.running()]).toEqual([["x"], 1, 1]);
    next.mcp.close();
  }
});

test("a setting being written gathers for a moment: a turn sent meanwhile waits, the plugin's own half is asked once, and a program that doesn't name it isn't started", async () => {
  expect(hostServersOf({ contributes: { mcpServers: { tools: { type: "host" }, sky: { type: "stdio" }, far: { type: "http" } } } })).toEqual(["tools"]);
  expect(hostServersOf(undefined)).toEqual([]);
  let region = "eu";
  const plugin: Plugin = { tools: ["search"], tree: "t1" }, o = { besides: () => region };
  const next = started(await before(plugin, o), plugin, o);
  await next.mcp.refresh();
  region = "us";
  plugin.tools = ["search", "post"];
  next.mcp.expectRelist("acme", ["tools"]);
  let turn = false;
  const waits = next.mcp.settled(2_000).then(() => { turn = true; });
  await Bun.sleep(5);
  expect([turn, next.woken]).toEqual([false, []]);
  await next.mcp.askAgain("acme", ["tools"]);
  await waits;
  expect([next.names(), next.woken]).toEqual([["search", "post"], ["acme"]]);
  next.mcp.close();
});

test("a plugin asked anew that never answers holds a turn once and no longer than its bound: it keeps the tools it had, and the turn is told; its answer still counts when it comes", async () => {
  let signedIn = false;
  const plugin: Plugin = { tools: ["search"], tree: "t1" }, o = { besides: () => JSON.stringify({ signedIn }) };
  const next = started(await before(plugin, o), plugin, o);
  await next.mcp.refresh();
  signedIn = true;
  plugin.tools = ["search", "post"];
  let answer = (): void => {};
  plugin.waits = new Promise<void>((r) => { answer = r; });
  const asked = next.mcp.askAgain("acme");
  const held = async (): Promise<number> => { const from = performance.now(); expect((await next.mcp.settled(150)).map((p) => p.id)).toEqual(["acme"]); return performance.now() - from; };
  const first = await held();
  expect(first).toBeGreaterThanOrEqual(140);
  expect(first).toBeLessThan(1_500);
  expect(next.names()).toEqual(["search"]);
  // The next message is not held again, and is told as well.
  expect(await held()).toBeLessThan(140);
  answer();
  await asked;
  expect([next.names(), await next.mcp.settled(150)]).toEqual([["search", "post"], []]);
  next.mcp.close();
  expect(toolsNotAnsweredNote(["Acme"])).toBe("Asked for their tools again after a change, no answer yet: Acme. You have their tools as they last were, if there were any; what is new comes with a later turn.");
});
