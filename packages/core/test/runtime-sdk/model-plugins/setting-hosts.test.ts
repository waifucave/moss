// The providers whose address takes a label from the person's settings: what they typed is the one host their plugin's `network:` entry
// names, in B's gate and in the keyed fetch and socket behind it, read at each call; and it is where a request really goes. The plugins are
// the shipped ones, the settings the real file, and every answer a recorded one on loopback.
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { query } from "@waifucave/clover-agent-sdk";
import { loadCatalog } from "@waifucave/clover-provider-catalog";
import { defaultWsConnect } from "@waifucave/clover-provider-runtime";
import { anthropicFake, openaiChatFake } from "@waifucave/clover-provider-conformance/fakes";
import { catalogPointDecl } from "../../../../plugin-sdk/src/catalogs/index";
import { pluginFromFolder, removeTemps, tempDir } from "../../../src/bots/tests/fixtures";
import { FakeClock } from "../../../src/contracts/fakes/clock";
import { FakePluginHost } from "../../../src/contracts/fakes/plugin-host";
import { FakePluginRegistry, type FakePluginInput } from "../../../src/contracts/fakes/plugin-registry";
import { MemorySecretStore } from "../../../src/contracts/fakes/secret-store";
import type { PluginRecord } from "../../../src/contracts/plugin-registry";
import type { HostModule } from "../../../src/contracts/sdk-types";
import { createApiRouter } from "../../../src/plugin-host/api/router";
import { filePluginSettings, PluginSettings } from "../../../src/plugin-host/api/settings";
import { pluginNetworkAllowed } from "../../../src/plugin-host/daemon-host";
import { buildCoreBrand } from "../../../src/runtime-sdk/brand";
import { createEmbeddedSessionHost } from "../../../src/runtime-sdk/embedded";
import { BUNDLED_CHILDREN_DIR, modelPluginId } from "../../../src/runtime-sdk/model-plugins/bundled";
import { modelPluginApiHandlers } from "../../../src/runtime-sdk/model-plugins/plugin-api";
import { ModelPlugins } from "../../../src/runtime-sdk/model-plugins/service";
import { withSettingHosts } from "../../../src/runtime-sdk/model-plugins/setting-hosts";
import { tenantRoute } from "../../../src/runtime-sdk/model-plugins/tenant";

const KEY = "test-key-not-a-secret-hosts";
let bundled: FakePluginInput[];
beforeAll(async () => { bundled = (await pluginFromFolder(join(BUNDLED_CHILDREN_DIR, ".."), { bundled: true })).inputs; });
afterEach(removeTemps);

interface Case { field: string; title: string; host: (label: string) => string; rest: Record<string, string>; model: string; sent: string; path: string; key: [string, string] }
const CASES: Record<string, Case> = {
  "azure-openai": { field: "resource", title: "Azure resource name", host: (l) => `${l}.openai.azure.com`, rest: { apiVersion: "2024-10-21", deployments: "gpt-4o=desk" }, model: "gpt-4o", sent: "gpt-4o", path: "/openai/deployments/desk/chat/completions?api-version=2024-10-21", key: ["api-key", KEY] },
  "azure-anthropic": { field: "resource", title: "Azure resource name", host: (l) => `${l}.services.ai.azure.com`, rest: { deployments: "claude-opus-5-6=desk" }, model: "claude-opus-5-6", sent: "desk", path: "/anthropic/v1/messages", key: ["x-api-key", KEY] },
  "snowflake-cortex": { field: "accountIdentifier", title: "Account identifier", host: (l) => `${l}.snowflakecomputing.com`, rest: {}, model: "claude-haiku-4-5", sent: "claude-haiku-4-5", path: "/api/v2/cortex/v1/chat/completions", key: ["authorization", `Bearer ${KEY}`] },
  "alibaba-us": { field: "workspaceId", title: "Workspace ID", host: (l) => `${l}.us-east-1.maas.aliyuncs.com`, rest: { modelId: "qwen-desk" }, model: "qwen-desk", sent: "qwen-desk", path: "/compatible-mode/v1/chat/completions", key: ["authorization", `Bearer ${KEY}`] },
};

/** Its label stands in the address's path, not in its host, so it has no entry to fill. */
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const IN_THE_PATH: Record<string, Case> = {
  "cloudflare-workers-ai": { field: "accountId", title: "Account ID", host: () => "api.cloudflare.com", rest: { accountId: ACCOUNT }, model: "@cf/openai/gpt-oss-120b", sent: "@cf/openai/gpt-oss-120b", path: `/client/v4/accounts/${ACCOUNT}/ai/v1/chat/completions`, key: ["authorization", `Bearer ${KEY}`] },
};
const ALL = { ...CASES, ...IN_THE_PATH };

/** The bundled plugins with the person's real settings file, B's gate and the model plugins' own handlers behind it. */
function world(extra: FakePluginInput[] = []) {
  const home = tempDir("moss-setting-hosts-");
  const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [...bundled, ...extra] });
  const settings = new PluginSettings({ registry, backend: filePluginSettings(home), secrets: new MemorySecretStore(),
    // Such a setting moves the key: its change raises a sealed card, which the person says yes to here.
    openCard: async () => ({ allowed: Promise.resolve(true) }) } as never);
  const settingHosts = (record: PluginRecord) => withSettingHosts(record, (id) => settings.valuesOf(id).account);
  const sent: { url: string; headers: Headers; body: string }[] = [], shaken: string[] = [];
  const answers = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req, s) => (s.upgrade(req) ? undefined : new Response("no")), websocket: { message() {} } });
  const handlers = modelPluginApiHandlers({
    registry, settingHosts, secret: async () => undefined, tokens: () => ({ current: async () => ({ value: KEY, generation: 1 }), newer: async () => null }),
    fetch: async (url, init) => { sent.push({ url, headers: new Headers(init.headers), body: String(init.body ?? "") }); return openaiChatFake.chatStream({ text: ["from the desk"], finishReason: "stop" }); },
    socketConnect: (host, _port, c) => { shaken.push(host); return defaultWsConnect("127.0.0.1", answers.port!, { ...c, tls: false }); },
  });
  const router = createApiRouter({ registry, handlers: [handlers], allowNetwork: pluginNetworkAllowed, settingHosts });
  const call = (id: string, path: string, ...args: unknown[]) => router({ pluginId: id, process: "moss", path, args, caller: { kind: "plugin", pluginId: id } as never });
  const set = async (provider: string, values: Record<string, string | null>) => { for (const [k, v] of Object.entries(values)) await settings.setByUser(modelPluginId(provider), k, v); };
  return { home, registry, settings, router, call, set, sent, shaken, stop: () => answers.stop(true) };
}

for (const [provider, c] of Object.entries(CASES)) describe(provider, () => {
  const id = modelPluginId(provider);
  /** Azure OpenAI's plugin names two general hosts beside its own, so another resource's host counts there as before. */
  const others = provider !== "azure-openai";

  test("a request goes to the host its settings name, with its key, by a fetch and by a socket", async () => {
    const w = world();
    try {
      await w.set(provider, { [c.field]: "Team-1", ...c.rest });
      await w.call(id, "net.fetch", `https://${c.host("team-1")}/v1/x`);
      expect(w.sent.map((s) => [s.url, s.headers.get(c.key[0])])).toEqual([[`https://${c.host("team-1")}/v1/x`, c.key[1]]]);
      const socket = await w.call(id, "net.socket", `wss://${c.host("team-1")}/v1/x`) as { close(): void };
      expect(w.shaken).toEqual([c.host("team-1")]);
      socket.close();
      if (others) for (const url of [`https://${c.host("other")}/`, `https://${c.host("team-1").replace("team-1.", "")}/`, `https://x.${c.host("team-1")}/`]) await expect(w.call(id, "net.fetch", url)).rejects.toThrow();
      await expect(w.call(id, "net.fetch", `https://${c.host("team-1")}.example.test/`)).rejects.toThrow();
      expect(w.sent.length).toBe(1);
    } finally { w.stop(); }
  });

  test("another value counts from the next request, and the old host no longer does", async () => {
    const w = world();
    try {
      await w.set(provider, { [c.field]: "one" });
      await w.call(id, "net.fetch", `https://${c.host("one")}/`);
      await w.set(provider, { [c.field]: "two" });
      await w.call(id, "net.fetch", `https://${c.host("two")}/`);
      expect(w.sent.map((s) => new URL(s.url).hostname)).toEqual([c.host("one"), c.host("two")]);
      if (!others) return;
      await expect(w.call(id, "net.fetch", `https://${c.host("one")}/`)).rejects.toThrow();
      await expect(w.call(id, "net.socket", `wss://${c.host("one")}/`)).rejects.toThrow();
      expect([w.sent.length, w.shaken]).toEqual([2, []]);
    } finally { w.stop(); }
  });

  test("an empty value, or one that can't be a host's label, allows nothing and names the field", async () => {
    const w = world();
    try {
      // Its other hosts are no address of this provider's: a host off its list shows the refusal of each alike.
      const url = others ? `https://${c.host("team")}/` : "https://team.example.test/";
      for (const value of [undefined, "", "a.b", "team/..", "-team", "team@evil"]) {
        if (value !== undefined) await w.set(provider, { [c.field]: value }).catch(() => w.set(provider, { [c.field]: null }));
        for (const [path, at] of [["net.fetch", url], ["net.socket", url.replace("https", "wss")]] as const) await expect(w.call(id, path, at)).rejects.toThrow(`Enter “${c.title}”`);
      }
      expect([w.sent, w.shaken]).toEqual([[], []]);
    } finally { w.stop(); }
  });
});

test("another plugin's entry of this kind is never filled: its host stays refused, its others count", async () => {
  const w = world([{ id: "acme", source: "local", manifest: {
    manifest: 1, id: "acme", name: "acme", capabilities: ["network:${setting:resource}.services.ai.azure.com", "network:api.example.com"],
    settings: { resource: { type: "string", title: "Resource" } },
    contributes: { models: [{ provider: "acme-p", name: "P", catalog: [], auth: [{ method: "api-key", secret: "api-key" }], adapter: "adapter" }] },
  } as never }]);
  try {
    await w.settings.setByUser("acme", "resource", "team");
    await expect(w.call("acme", "net.fetch", "https://team.services.ai.azure.com/")).rejects.toThrow(/network:team\.services\.ai\.azure\.com/);
    await w.call("acme", "net.fetch", "https://api.example.com/");
    expect(w.sent.map((s) => s.url)).toEqual(["https://api.example.com/"]);
  } finally { w.stop(); }
});

describe("from the person's setting to the request that goes out", () => {
  /** What a session on this provider is given: the model, and the connection its settings make. */
  async function given(w: ReturnType<typeof world>, provider: string, host: FakePluginHost) {
    const plugins = new ModelPlugins({ registry: w.registry, host, home: w.home, settings: w.settings });
    const snapshot = await plugins.start();
    return { plugins, snapshot, route: tenantRoute(provider, ALL[provider]!.model, snapshot.tenants?.[provider])! };
  }

  test("azure-openai: its own plugin's adapter, through the gate", async () => {
    const w = world(), provider = "azure-openai", c = CASES[provider]!;
    const host = new FakePluginHost({ clock: new FakeClock() });
    const record = w.registry.get(modelPluginId(provider))!;
    host.define(record.id, (await import(join(record.folder, record.manifest!.host!.entry))) as HostModule, { source: "bundled", runtime: "bun" });
    host.serveApi(w.router);
    await w.set(provider, { [c.field]: "team", ...c.rest });
    const { plugins, route } = await given(w, provider, host);
    try {
      const adapter = plugins.providerAdapterFor(provider, { caller: { kind: "core" } as never })!;
      let text = "";
      for await (const e of adapter.streamTurn({ model: route.model, messages: [{ role: "user", content: "hi" }], maxOutputTokens: 64 } as never, { connection: { providerId: provider, ...route.connection }, signal: new AbortController().signal, stallTimeoutMs: 5_000, log: () => {} } as never)) if (e.type === "text_delta") text += e.text;
      expect(text).toBe("from the desk");
      expect(w.sent.map((s) => [s.url, s.headers.get(c.key[0])])).toEqual([[`https://${c.host("team")}${c.path}`, c.key[1]]]);
    } finally { plugins.stop(); w.stop(); }
  }, 30_000);

  test("the switch of a provider's connection is told as the person turns it, and only that one", async () => {
    const w = world(), told: [string, boolean][] = [];
    const plugins = new ModelPlugins({ registry: w.registry, host: new FakePluginHost({ clock: new FakeClock() }), home: w.home, settings: w.settings, connectionSwitched: (p, off) => void told.push([p, off]) });
    await plugins.start();
    try {
      await w.settings.setByUser(modelPluginId("openai"), "websocket", false);
      await w.settings.setByUser(modelPluginId("openai"), "websocket", true);
      expect(told).toEqual([["openai", true], ["openai", false]]);
    } finally { plugins.stop(); w.stop(); }
  });

  // These have no host code: a session's own thread asks them, so the address its connection carries is what counts.
  for (const provider of ["azure-anthropic", "alibaba-us", "snowflake-cortex", "cloudflare-workers-ai"]) test(`${provider}: a session's own thread`, async () => {
    const w = world(), c = ALL[provider]!;
    await w.set(provider, { [c.field]: "team", ...c.rest });
    const { plugins, snapshot, route } = await given(w, provider, new FakePluginHost({ clock: new FakeClock() }));
    const asked: { url: string; key: string | null; model: string }[] = [];
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async (req) => {
      asked.push({ url: req.headers.get("x-asked")!, key: req.headers.get(c.key[0]), model: ((await req.json()) as { model: string }).model });
      return provider !== "azure-anthropic" ? openaiChatFake.chatStream({ text: ["from the desk"], finishReason: "stop" }) : anthropicFake.anthropicTurnResponse({ blocks: [{ type: "text", chunks: ["from the desk"] }], stopReason: "end_turn" });
    } });
    const Thread = globalThis.Worker;
    globalThis.Worker = class extends Thread { constructor(entry: string | URL, o?: WorkerOptions) { super(entry, { ...o, preload: [join(import.meta.dir, "../fixtures/led-thread.ts")] } as WorkerOptions); } };
    const sessions = createEmbeddedSessionHost({ log: () => {} });
    try {
      const q = query({ prompt: "hi", options: {
        brand: buildCoreBrand(undefined, w.home), model: `${provider}/${route.model}`, cwd: w.home, settingSources: [], persistSession: false, tools: [],
        env: { PATH: process.env.PATH ?? "", MOSS_HOME: w.home, LED_KEY: KEY, LED_PORT: String(server.port) },
        provider: { providerId: provider, authRef: { kind: "env", name: "LED_KEY" }, connection: route.connection, allowUnlisted: route.allowUnlisted },
        modelProviders: { catalog: { path: snapshot.catalogPath, sha256: snapshot.catalogSha256 } },
        spawnClaudeCodeProcess: (o: never) => sessions.spawn(o),
      } as never });
      let answer = "";
      for await (const m of q) if (m.type === "result") answer = (m as { result?: string }).result ?? JSON.stringify(m);
      expect(answer).toBe("from the desk");
      expect(new Set(asked.map((a) => JSON.stringify(a)))).toEqual(new Set([JSON.stringify({ url: `https://${c.host("team")}${c.path}`, key: c.key[1], model: c.sent })]));
    } finally {
      globalThis.Worker = Thread;
      await sessions.shutdown();
      plugins.stop();
      void server.stop(true);
      w.stop();
    }
  }, 60_000);
});

test("every bundled provider that keeps a list of hosts has the host of its own address on it, and one that keeps none has no host code to ask through the gate", () => {
  const w = world();
  try {
    const catalog = loadCatalog(), seen: string[] = [], wrong: string[] = [];
    for (const { id } of bundled.filter((p) => /^moss\/model-/.test(p.id))) {
      const shipped = w.registry.get(id)!, entry = shipped.manifest?.contributes?.models?.[0];
      if (entry === undefined) continue;
      const label = (text: string) => text.replace(/\$\{setting:[^}]+\}/g, "team");
      const { record, missing } = withSettingHosts(shipped, () => Object.fromEntries(Object.keys(shipped.manifest!.settings ?? {}).map((k) => [k, "team"])));
      const hosts = record.granted.filter((x) => x.startsWith("network:"));
      const own = entry.endpoint?.baseUrl ?? catalog.providers.find((p) => p.id === entry.provider)?.defaultEndpoints.api ?? ADDRESSES[entry.provider];
      seen.push(entry.provider);
      if (hosts.length === 0 && shipped.manifest?.host === undefined) continue;
      if (missing !== undefined || own === undefined || !pluginNetworkAllowed(record.granted, new URL(label(own)).hostname, 443)) wrong.push(`${entry.provider}: ${own} is not on ${JSON.stringify(hosts)}`);
    }
    expect(wrong).toEqual([]);
    expect(seen.length).toBeGreaterThan(200);
  } finally { w.stop(); }
});

/** The code plugins whose address is made at the call, from a region, a location or a resource. */
const ADDRESSES: Record<string, string> = {
  "azure-openai": "https://team.openai.azure.com/openai/v1",
  bedrock: "https://bedrock-runtime.us-east-1.amazonaws.com",
  vertex: "https://us-central1-aiplatform.googleapis.com",
  "moss-cloud": "https://cloud.waifucave.com",
  "vertex-anthropic": "https://aiplatform.googleapis.com",
};
