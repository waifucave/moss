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
import { PluginMcp } from "../../../src/runtime-sdk/turn-loop/plugin-mcp";

const homes: string[] = [];
afterAll(() => { for (const d of homes) rmSync(d, { recursive: true, force: true }); });
const newHome = (): string => { const d = mkdtempSync(join(tmpdir(), "moss-kept-")); homes.push(d); return d; };
const BOT = { kind: "session", sessionId: "s1" } as unknown as Caller, KEY = new Uint8Array(32).fill(7);
const until = async (what: string, ok: () => boolean): Promise<void> => { for (let i = 0; i < 300; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error(`${what}: not in time`); };

type Plugin = { tools: string[]; tree?: string; version?: string; granted?: string[]; dev?: true; fails?: true };
/** One start of the engine on `home`, with one plugin whose program is asleep until something starts it. */
function started(home: string, plugin: Plugin, o: { self?: string; key?: Uint8Array } = {}) {
  const watchers = new Listeners<HostedStatus>(), changes = new Listeners<RegistryChange>(), woken: string[] = [], ran: string[] = [];
  let state: HostedStatus["state"] = "idle";
  const set = (s: HostedStatus["state"]): void => { state = s; watchers.emit({ pluginId: "acme", state, crashes: 0 }); };
  const host = {
    status: (pluginId: string): HostedStatus => ({ pluginId, state, crashes: 0 }),
    watch: (fn: (s: HostedStatus) => void) => watchers.add(fn),
    async openMcp(): Promise<McpChannel> {
      if (plugin.fails) throw new Error("its program ended");
      if (state !== "running") { woken.push("acme"); set("running"); }
      const out = new Listeners<Record<string, unknown>>();
      const reply = (id: unknown, result: unknown) => queueMicrotask(() => out.emit({ jsonrpc: "2.0", id, result }));
      return {
        send(m: Record<string, unknown>) {
          if (m.method === "initialize") reply(m.id, { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "x", version: "1" } });
          else if (m.method === "tools/list") reply(m.id, { tools: plugin.tools.map((name) => ({ name, description: `Does ${name}.`, inputSchema: { type: "object" } })) });
          else if (m.method === "tools/call") { const { name } = m.params as { name: string }; ran.push(name); reply(m.id, { content: [{ type: "text", text: `ran ${name}` }] }); }
        },
        onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn), close() {}, get closed() { return false; },
      } as unknown as McpChannel;
    },
  };
  const record = () => ({ id: "acme", source: "user", folder: home, manifest: { name: "Acme" }, enabled: true, state: "active", granted: plugin.granted ?? [], version: plugin.version ?? "1", ...(plugin.dev ? { dev: true } : {}), ...(plugin.tree === undefined ? {} : { treeHash: plugin.tree }) });
  const registry = {
    entries: (point: string) => point === "mcpServers" ? [{ point, pluginId: "acme", ref: "mcpServers/tools", entryId: "tools", value: { name: "tools", type: "host", tools: { "*": "preload" } }, state: "active" } as unknown as Contribution] : [],
    get: (id: string) => id === "acme" ? record() : undefined, watch: (fn: (c: RegistryChange) => void) => changes.add(fn),
  };
  const kept = KeptListings.open({ home, macKey: o.key ?? KEY });
  const mcp = new PluginMcp({ registry: registry as never, host: host as never, self: () => o.self ?? "Studio", kept: () => kept });
  const names = (): string[] => mcp.servers("coding").flatMap((s) => s.tools.map((t) => t.name));
  const server = (): string => mcp.servers("coding")[0]!.server;
  return { mcp, plugin, woken, ran, names, start: () => set("running"), call: (tool: string) => mcp.call({ server: server(), tool, input: {}, as: BOT, session: "s1" }) };
}
const written = (home: string): Promise<void> => until("the answers on the disk", () => { try { return readFileSync(join(home, "run", "plugins", "kept-listings.json"), "utf8") !== ""; } catch { return false; } });
/** A first start, whose plugin was asked and is stopped with it. */
async function before(plugin: Plugin): Promise<string> {
  const home = newHome(), first = started(home, plugin);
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
  next.mcp.close();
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
