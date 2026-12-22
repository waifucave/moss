// Manifest fields over the REAL registry (checklist row 26): `enabledByDefault` on a child decides whether it is on after
// its tree's OK; `scope` (bots, agents, both) decides which sessions get a plugin's MCP servers (PluginMcp over the real
// registry, a stand-in host for the servers); `locales` reach the app's view of the plugin (its language files). Temp
// homes, the fake approval broker and an in-memory secret store; nothing opens a window. `onlyBackends`: an agent on a
// backend its list leaves out gets none of the plugin's servers (or its skills, agent definitions and hooks, which read
// the same rule); bots aren't narrowed by it. `platforms` has its own real-host test (plugin-host/tests/platforms.test.ts).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import { Listeners } from "../../contracts/common";
import type { McpChannel } from "../../contracts/plugin-host";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { uiPluginViews } from "../../plugin-host/ui";
import { servesBackend } from "../../runtime-sdk/turn-loop/only-backends";
import { PluginMcp } from "../../runtime-sdk/turn-loop/plugin-mcp";
import { openPluginRegistry } from "../open";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const ENGINES = { moss: `^${PLUGIN_API_VERSION}` };

async function world(files: Record<string, unknown>) {
  const home = mkdtempSync(join(tmpdir(), "moss-b-fields-"));
  temps.push(home);
  for (const [path, value] of Object.entries(files)) {
    const at = join(home, "plugins", path);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, typeof value === "string" ? value : JSON.stringify(value));
  }
  const broker = new FakeApprovalBroker({ clock: new FakeClock() });
  const opened = await openPluginRegistry({ mossHome: home, os: "linux", broker, secrets: new MemorySecretStore(), settleMs: 50 });
  const approve = async (id: string) => {
    const { card } = await opened.registry.installed(id, "app");
    if (card === undefined) return;
    const shown = broker.cards().find((c) => c.id === card)!;
    // As a window answers: the boxes ticked on the card go with the approve (an answer with no list ticks none).
    const ticked = (shown.children ?? []).filter((c) => c.checked).map((c) => c.id);
    await broker.answer(card!, { optionId: "approve", hash: shown.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card!)!, input: "click", at: Date.now() }, ...(ticked.length > 0 ? { children: ticked } : {}) }, { role: "app" });
    for (let i = 0; i < 250 && opened.registry.get(id)?.state === "found"; i++) await Bun.sleep(20);
  };
  return { home, opened, approve };
}

/** A stand-in for the plugin host's MCP servers: each lists one tool. */
const host = {
  async openMcp(_plugin: string, server: string): Promise<McpChannel> {
    const out = new Listeners<Record<string, unknown>>();
    let closed = false;
    const reply = (m: Record<string, unknown>) => queueMicrotask(() => { if (!closed) out.emit(m); });
    return {
      send(m: Record<string, unknown>) {
        if (m.method === "initialize") reply({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: server, version: "1" } } });
        else if (m.method === "tools/list") reply({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: `${server}_tool`, inputSchema: { type: "object" } }] } });
      },
      onMessage: (fn: (m: Record<string, unknown>) => void) => out.add(fn),
      close() { closed = true; },
      get closed() { return closed; },
    } as unknown as McpChannel;
  },
};

describe("manifest fields over the real registry", () => {
  test("enabledByDefault: a child that says false is off after its tree's OK; one that says nothing is on", async () => {
    const w = await world({
      "kit/moss.json": { manifest: 1, id: "kit", name: "Kit", version: "1.0.0", engines: ENGINES, capabilities: ["notify"] },
      "kit/plugins/core/moss.json": { manifest: 1, name: "Kit core", engines: ENGINES, capabilities: ["notify"] },
      "kit/plugins/extra/moss.json": { manifest: 1, name: "Kit extra", engines: ENGINES, enabledByDefault: false, capabilities: ["notify"] },
    });
    try {
      await w.approve("kit");
      expect([w.opened.registry.get("kit")?.enabled, w.opened.registry.get("kit/core")?.enabled, w.opened.registry.get("kit/extra")?.enabled]).toEqual([true, true, false]);
    } finally {
      w.opened.close();
    }
  });

  test("scope: a plugin's MCP servers reach bots, agents or both as its manifest says", async () => {
    const plugin = (id: string, scope?: string) => ({
      manifest: 1, id, name: id, version: "1.0.0", engines: ENGINES, host: { entry: "host/index.js" },
      ...(scope !== undefined ? { scope } : {}),
      contributes: { mcpServers: { srv: { type: "host" } } },
    });
    const w = await world({
      "for-bots/moss.json": plugin("for-bots", "bots"), "for-bots/host/index.js": "export {};\n",
      "for-agents/moss.json": plugin("for-agents", "agents"), "for-agents/host/index.js": "export {};\n",
      "for-all/moss.json": plugin("for-all"), "for-all/host/index.js": "export {};\n",
    });
    const mcp = new PluginMcp({ registry: w.opened.registry, host: host as never, self: () => "Studio", computers: () => ["Studio"] });
    try {
      for (const id of ["for-bots", "for-agents", "for-all"]) await w.approve(id);
      await mcp.refresh();
      const plugins = (kind: "bot" | "side-thread" | "agent" | "coding") => mcp.servers(kind).map((s) => s.plugin).sort();
      expect(plugins("bot")).toEqual(["for-all", "for-bots"]);
      expect(plugins("side-thread")).toEqual(["for-all", "for-bots"]);
      expect(plugins("agent")).toEqual(["for-agents", "for-all"]);
      expect(plugins("coding")).toEqual(["for-agents", "for-all"]);
    } finally {
      mcp.close();
      w.opened.close();
    }
  });

  test("onlyBackends: an agent on a backend the list leaves out gets none of the plugin; bots and other backends do", async () => {
    const plugin = (id: string, only?: string[]) => ({
      manifest: 1, id, name: id, version: "1.0.0", engines: ENGINES, host: { entry: "host/index.js" },
      ...(only !== undefined ? { onlyBackends: only } : {}),
      contributes: { mcpServers: { srv: { type: "host" } } },
    });
    const w = await world({
      "cc-only/moss.json": plugin("cc-only", ["claude-code"]), "cc-only/host/index.js": "export {};\n",
      "cc-and-moss/moss.json": plugin("cc-and-moss", ["claude-code", "moss"]), "cc-and-moss/host/index.js": "export {};\n",
      "any/moss.json": plugin("any"), "any/host/index.js": "export {};\n",
    });
    const mcp = new PluginMcp({ registry: w.opened.registry, host: host as never, self: () => "Studio", computers: () => ["Studio"] });
    try {
      for (const id of ["cc-only", "cc-and-moss", "any"]) await w.approve(id);
      await mcp.refresh();
      const plugins = (kind: "bot" | "agent" | "coding", backend?: string) => mcp.servers(kind, backend).map((s) => s.plugin).sort();
      // MOSS's own backend (a bot's delegation, the user's coding session): not the Claude-Code-only plugin.
      expect(plugins("agent")).toEqual(["any", "cc-and-moss"]);
      expect(plugins("coding")).toEqual(["any", "cc-and-moss"]);
      // Claude Code: all three; Codex: only the one with no list.
      expect(plugins("agent", "claude-code")).toEqual(["any", "cc-and-moss", "cc-only"]);
      expect(plugins("agent", "codex")).toEqual(["any"]);
      // A bot isn't an agent backend: it gets all three.
      expect(plugins("bot")).toEqual(["any", "cc-and-moss", "cc-only"]);
      // The one rule the hooks and the glossary read too.
      expect([servesBackend(w.opened.registry, "cc-only", "agent", "codex"), servesBackend(w.opened.registry, "cc-only", "agent", "claude-code"), servesBackend(w.opened.registry, "cc-only", "side-thread")]).toEqual([false, true, true]);
    } finally {
      mcp.close();
      w.opened.close();
    }
  });

  test("locales: a plugin's language files reach the app's view of it", async () => {
    const w = await world({
      "words/moss.json": { manifest: 1, id: "words", name: "Words", version: "1.0.0", engines: ENGINES, contributes: { locales: [{ lang: "fr", file: "locales/fr.json" }, { lang: "de", file: "locales/de.json" }] } },
      "words/locales/fr.json": { locale: 1, lang: "fr", strings: { "words.hello": "Bonjour" } },
      "words/locales/de.json": { locale: 1, lang: "de", strings: { "words.hello": "Hallo" } },
    });
    try {
      // A data plugin applies with no card; its view lists its languages.
      for (let i = 0; i < 100 && w.opened.registry.get("words")?.state !== "running"; i++) {
        if (w.opened.registry.get("words")?.state === "found") await w.approve("words");
        await Bun.sleep(20);
      }
      const view = uiPluginViews(w.opened.registry).find((v) => v.pluginId === "words");
      expect(view?.locales).toEqual([{ lang: "fr", file: "locales/fr.json" }, { lang: "de", file: "locales/de.json" }]);
    } finally {
      w.opened.close();
    }
  });
});
