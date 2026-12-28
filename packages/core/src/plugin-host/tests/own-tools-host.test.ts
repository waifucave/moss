// `tools.read` whole: a bundled plugin's trigger, in the real plugin-host process, asks a tool of its own remote server on this computer, through the core's MCP
// client and by the person's setting for the tool. What the server doesn't mark, and what isn't at Always allow, is never asked of it.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import type { ConnectorPermissionTable } from "../../agent/mcp/connector-permissions";
import { toolSettingFor } from "../../approvals/tool-permissions";
import { measureBundledTree } from "../../bundled-plugins-dir";
import { HttpMcpOpener } from "../../computers/http-mcp";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { stageBundledPlugins, stagedBundledDir } from "../../registry/bundled-stage";
import { openPluginRegistry } from "../../registry/open";
import { PluginMcp } from "../../runtime-sdk/turn-loop/plugin-mcp";
import { startPluginHost } from "../daemon-host";
import { ownToolsApi } from "../own-tools";
import { pinnedFetch } from "../pinned-fetch";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

test("a bundled plugin's trigger reads its own server by itself, only what is marked as reading and at Always allow", async () => {
  const called: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      if (req.method !== "POST") return new Response(null, { status: 200 });
      const m = await req.json() as { id?: number; method: string; params?: { name?: string; arguments?: unknown } };
      if (m.id === undefined) return new Response(null, { status: 202 });
      const answer = (result: unknown) => Response.json({ jsonrpc: "2.0", id: m.id, result });
      if (m.method === "initialize") return answer({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "post", version: "1" } });
      if (m.method === "tools/list") return answer({ tools: [{ name: "find", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }, { name: "send", inputSchema: { type: "object" } }] });
      called.push(m.params!.name!);
      return answer({ content: [{ type: "text", text: `found ${JSON.stringify(m.params!.arguments)}` }], structuredContent: { n: 1 } });
    },
  });
  const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-own-tools-")));
  temps.push(home);
  const src = join(home, "bundled-src"), write = (folder: string, m: Record<string, unknown>) => { mkdirSync(join(folder, "host"), { recursive: true }); writeFileSync(join(folder, "moss.json"), JSON.stringify({ manifest: 1, version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, ...m })); };
  write(join(src, "moss"), { id: "moss", name: "MOSS" });
  const post = join(src, "moss", "plugins", "post");
  write(post, {
    name: "Post", host: { entry: "host/index.js", runtime: "bun" }, capabilities: ["tools.read"],
    contributes: { triggers: [{ type: "post", title: "When post comes", handler: "it" }], mcpServers: { post: { type: "http", url: `http://localhost:${server.port}/mcp` } } },
  });
  writeFileSync(join(post, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(post, "host", "index.js"), "let api; export const start = (a) => { api = a; }; export const it = { async check({ fields }) { return { says: JSON.stringify(await api.tools.read(fields.server, fields.tool, { q: 'new' })) }; }, arm() {}, disarm() {} };\n");
  const staged = stageBundledPlugins({ root: src, manifest: measureBundledTree(src), out: stagedBundledDir(home) }), secrets = new MemorySecretStore();
  const opened = await openPluginRegistry({ mossHome: home, os: "linux", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets, bundledDirs: [staged.dir!], settleMs: 50 });
  let mcp: PluginMcp | undefined, table: ConnectorPermissionTable = {};
  const ph = await startPluginHost({
    home, computer: "Studio", registry: opened.registry, secrets, bundledDigests: staged.digests, log: () => undefined,
    handlers: [ownToolsApi(() => mcp && {
      listing: () => mcp!.toolListing(), call: mcp.call, waits: () => undefined, nameOf: () => "Post",
      setting: (tool) => toolSettingFor({ table: () => table, readOnly: () => undefined }, mcp!.toolListing(), tool),
    })],
  });
  try {
    mcp = new PluginMcp({
      registry: opened.registry, host: ph.host, self: () => "Studio",
      http: new HttpMcpOpener({ registry: opened.registry, settings: () => ({ account: {}, device: {} }), secrets: (id) => ph.pluginSecrets.forPlugin(id), fetch: pinnedFetch(), localFetch: pinnedFetch({}, { localNames: true }) }),
    });
    await mcp.refresh();
    const read = async (tool: string, of = "post") => JSON.parse((await ph.triggers.check("post", { server: of, tool })).says!) as Record<string, unknown>;
    expect(await read("find")).toEqual({ ok: true, text: 'found {"q":"new"}', structured: { n: 1 } });
    expect(await read("send")).toMatchObject({ ok: false, why: "setting", says: expect.stringContaining("doesn't mark") });
    expect(await read("find", "other")).toMatchObject({ ok: false, why: "later" });
    table = { post: { find: "ask" } };
    expect(await read("find")).toMatchObject({ ok: false, why: "setting", says: expect.stringContaining("Always allow") });
    expect(called).toEqual(["find"]);
  } finally {
    mcp?.close();
    await ph.close();
    opened.close();
    await server.stop(true);
  }
}, 60_000);
