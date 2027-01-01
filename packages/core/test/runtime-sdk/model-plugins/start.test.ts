// A-M2: the daemon's one call (`startModelPlugins`) and where a bundled model plugin's keys come from there: today's
// provider keychain slots (`keychain-tokens.ts`). Fakes only: lane B's registry and host fakes, an in-memory daemon
// secret store, a recorded Codex fake. No network, no account, no real key, no real Keychain.
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadCatalog } from "@waifucave/clover-provider-catalog";
import type { ProviderEvent } from "@waifucave/clover-provider-runtime";
import { anthropicFake, bedrockFake, codexFake, openaiResponsesFake, startFake, vertexFake, type FakeServer } from "@waifucave/clover-provider-conformance/fakes";
import { catalogPointDecl } from "../../../../plugin-sdk/src/catalogs/index";
import type { SecretStore } from "../../../src/auth/secret-store";
import { pluginFromFolder, removeTemps, tempDir } from "../../../src/bots/tests/fixtures";
import { FakeClock } from "../../../src/contracts/fakes/clock";
import { FakePluginHost } from "../../../src/contracts/fakes/plugin-host";
import { FakePluginRegistry, type FakePluginInput } from "../../../src/contracts/fakes/plugin-registry";
import { MemorySecretStore } from "../../../src/contracts/fakes/secret-store";
import type { HostModule } from "../../../src/contracts/sdk-types";
import { memoryPluginSettings, PluginSettings } from "../../../src/plugin-host/api/settings";
import { internalEligibleProviderIds } from "../../../src/settings";
import { credentialPresenceFrom, credentialRefFor } from "../../../src/runtime-sdk/keychain";
import { internalAdapterFor } from "../../../src/providers/internal-adapters";
import { catalogModelListings } from "../../../src/runtime-sdk/models-list";
import { providerFor } from "../../../src/runtime-sdk/provider-selection";
import { SettingsList } from "../../../src/settings-list/service";
import { UsagePricer } from "../../../src/usage/pricing";
import { BUNDLED_CHILDREN_DIR, CODE_PLUGINS, modelPluginId } from "../../../src/runtime-sdk/model-plugins/bundled";
import { activeCatalog, installedModelPlugins, modelProviderKey } from "../../../src/runtime-sdk/model-plugins/index";
import { bundledModelProviderOf, keychainModelPluginCredentials, modelPluginSlotFor } from "../../../src/runtime-sdk/model-plugins/keychain-tokens";
import { secretStoreCredentials } from "../../../src/runtime-sdk/model-plugins/plugin-api";
import { startModelPlugins, type StartedModelPlugins } from "../../../src/runtime-sdk/model-plugins/start";
import { serveApiHandlers } from "./api-handlers-host";

/** The daemon's store, in memory. */
class DaemonStore implements SecretStore {
  readonly values = new Map<string, string>();
  async get(name: string): Promise<string | null> {
    return this.values.get(name) ?? null;
  }
  async set(name: string, value: string): Promise<void> {
    this.values.set(name, value);
  }
  async delete(name: string): Promise<boolean> {
    return this.values.delete(name);
  }
}

let bundled: FakePluginInput[];
beforeAll(async () => {
  bundled = (await pluginFromFolder(join(BUNDLED_CHILDREN_DIR, ".."), { bundled: true })).inputs;
});
let started: StartedModelPlugins | undefined;
afterEach(() => {
  started?.stop();
  started = undefined;
  removeTemps();
});

const registryOf = (extra: FakePluginInput[] = []) => new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [...bundled, ...extra] });

describe("a bundled model plugin's keys come from its provider's keychain slot", () => {
  test("the slot is the provider's inventory slot, else <provider>:default", () => {
    expect(modelPluginSlotFor("openai").account).toBe("openai:default");
    expect(modelPluginSlotFor("codex-oauth").account).toBe("codex-oauth:default");
    expect(modelPluginSlotFor("anthropic").account).toBe("anthropic:default");
    expect(modelPluginSlotFor("console").account).toBe("anthropic:console");
    expect(modelPluginSlotFor("groq").account).toBe("groq:default");
    expect(modelPluginSlotFor("bedrock").account).toBe("bedrock:default");
  });

  test("an api-key record gives its key; a new value is a new generation; nothing stored is null", async () => {
    const registry = registryOf();
    expect(bundledModelProviderOf(registry.get(modelPluginId("groq")))).toBe("groq");
    const store = new DaemonStore();
    const creds = keychainModelPluginCredentials({ registry, secrets: store });
    const source = creds.tokens(modelPluginId("groq"), "api-key");
    expect(await source.current()).toBeNull();
    store.values.set("groq:default", JSON.stringify({ kind: "api-key", key: "k-one" }));
    expect(await source.current()).toEqual({ value: "k-one", generation: 1 });
    expect(await source.current()).toEqual({ value: "k-one", generation: 1 });
    expect(await source.newer(1)).toBeNull();
    store.values.set("groq:default", JSON.stringify({ kind: "api-key", key: "k-two" }));
    expect(await source.newer(1)).toEqual({ value: "k-two", generation: 2 });
  });

  test("Codex: the access token, a 401 runs the slot's refresher, and the account id fills the connection", async () => {
    const registry = registryOf();
    const store = new DaemonStore();
    store.values.set("codex-oauth:default", JSON.stringify({ kind: "oauth", accessToken: "a-one", refreshToken: "r", accountId: "acct-1" }));
    const refreshed: string[] = [];
    const creds = keychainModelPluginCredentials({
      registry,
      secrets: store,
      refreshers: {
        "codex-oauth:default": async (account) => {
          refreshed.push(account);
          store.values.set(account, JSON.stringify({ kind: "oauth", accessToken: "a-two", refreshToken: "r", accountId: "acct-1" }));
        },
      },
    });
    await creds.prime();
    expect(await creds.connectionFor(modelPluginId("codex-oauth"), { providerId: "codex-oauth" } as { account?: string })).toEqual({ providerId: "codex-oauth", account: "acct-1" } as never);
    expect(await creds.connectionFor(modelPluginId("codex-oauth"), { account: "stated" })).toEqual({ account: "stated" });
    // A sign-in made after the start (a new account) is read at the call, before any token is.
    store.values.set("codex-oauth:default", JSON.stringify({ kind: "oauth", accessToken: "a-one", refreshToken: "r", accountId: "acct-2" }));
    expect(await creds.connectionFor(modelPluginId("codex-oauth"), { providerId: "codex-oauth" } as { account?: string })).toEqual({ providerId: "codex-oauth", account: "acct-2" } as never);
    store.values.set("codex-oauth:default", JSON.stringify({ kind: "oauth", accessToken: "a-one", refreshToken: "r", accountId: "acct-1" }));
    const source = creds.tokens(modelPluginId("codex-oauth"), "chatgpt");
    expect(await source.current()).toEqual({ value: "a-one", generation: 1 });
    expect(await source.newer(1)).toEqual({ value: "a-two", generation: 2 });
    expect(refreshed).toEqual(["codex-oauth:default"]);
  });

  test("every auth name a bundled plugin declares reads its provider's slot: xAI's custom signIn, Codex's chatgpt", async () => {
    const store = new DaemonStore();
    store.values.set("xai-oauth:default", JSON.stringify({ kind: "oauth", accessToken: "xai-token", refreshToken: "r" }));
    store.values.set("codex-oauth:default", JSON.stringify({ kind: "oauth", accessToken: "codex-token" }));
    const creds = keychainModelPluginCredentials({ registry: registryOf(), secrets: store });
    expect(modelPluginSlotFor("xai-oauth").account).toBe("xai-oauth:default");
    expect((await creds.tokens(modelPluginId("xai-oauth"), "signIn").current())?.value).toBe("xai-token");
    expect((await creds.tokens(modelPluginId("codex-oauth"), "chatgpt").current())?.value).toBe("codex-token");
  });

  test("a signing plugin's own secret is its provider's record, as stored", async () => {
    const store = new DaemonStore();
    const aws = JSON.stringify({ kind: "aws", accessKeyId: "AKIDEXAMPLE", secretAccessKey: "not-a-secret" });
    store.values.set("bedrock:default", aws);
    const creds = keychainModelPluginCredentials({ registry: registryOf(), secrets: store });
    expect(await creds.secret(modelPluginId("bedrock"), "aws")).toBe(aws);
    expect(await creds.secret(modelPluginId("vertex"), "gcp-service-account")).toBeUndefined();
  });

  test("a plugin that isn't bundled never reads a provider slot: its own items serve it", async () => {
    const extra: FakePluginInput[] = [
      {
        id: "third-groq",
        manifest: { manifest: 1, id: "third-groq", name: "Third", contributes: { models: [{ provider: "groq-third", name: "Groq", catalog: [], auth: [{ method: "api-key", secret: "api-key" }], endpoint: { protocol: "openai-chat", baseUrl: "https://api.groq.com/openai/v1" } }] } } as never,
        source: "local",
      },
    ];
    const registry = registryOf(extra);
    expect(bundledModelProviderOf(registry.get("third-groq"))).toBeUndefined();
    const store = new DaemonStore();
    store.values.set("groq:default", JSON.stringify({ kind: "api-key", key: "the-users-groq-key" }));
    const own = new MemorySecretStore();
    await own.set({ owner: { kind: "plugin", pluginId: "third-groq" }, name: "api-key" }, "third-party-key");
    const creds = keychainModelPluginCredentials({ registry, secrets: store, fallback: secretStoreCredentials(own) });
    expect((await creds.tokens("third-groq", "api-key").current())?.value).toBe("third-party-key");
    expect(await keychainModelPluginCredentials({ registry, secrets: store }).tokens("third-groq", "api-key").current()).toBeNull();
  });
});

async function text(events: AsyncIterable<ProviderEvent>): Promise<string> {
  let out = "";
  for await (const e of events) {
    if (e.type === "error") throw new Error(`${e.error.code}: ${e.error.message}`);
    if (e.type === "text_delta") out += e.text;
  }
  return out;
}

describe("startModelPlugins", () => {
  test("Claude on Google Cloud: helpers and sessions run in the chosen place, in the key's own project unless one is named, and the key stays in the plugin", async () => {
    const { privateKeyPem, publicKey } = await vertexFake.generateTestKeyPair();
    const opts = { publicKey, project: "", location: "", tokenUri: "https://oauth2.googleapis.com/token", verified: [] as { header: Record<string, unknown>; claims: Record<string, unknown> }[], stream: {} };
    const fake = await startFake({ routes: vertexFake.vertexFakeRoutes(opts).filter((r) => r.path === "/token"), fallback: () => anthropicFake.anthropicTurnResponse({ blocks: [{ type: "text", chunks: ["hello"] }] }) });
    try {
      const registry = registryOf(), host = new FakePluginHost({ clock: new FakeClock() });
      const provider = "vertex-anthropic", id = modelPluginId(provider), record = registry.get(id)!;
      host.define(id, (await import(join(record.folder, record.manifest!.host!.entry))) as HostModule, { source: "bundled", runtime: "bun", process: "own" });
      const settings = new PluginSettings({ registry, backend: memoryPluginSettings() });
      expect((await settings.views(id)).map((v) => [v.key, v.value])).toEqual([["projectId", undefined], ["claudeLocation", "global"]]);
      const store = new DaemonStore();
      // As the sign-in keeps the file Google gives.
      store.values.set("vertex-anthropic:default", JSON.stringify({ kind: "api-key", key: JSON.stringify({ type: "service_account", project_id: "keys-project", private_key: privateKeyPem, client_email: "moss-test@keys-project.iam.gserviceaccount.com", token_uri: opts.tokenUri }) }));
      const sent: string[] = [];
      const api = serveApiHandlers(host, registry);
      started = await startModelPlugins({ registry, host, settings, home: tempDir("moss-google-"), secrets: store,
        addApiHandlers: (h) => api.addApiHandlers(h),
        fetch: async (url, init) => {
          const u = new URL(url);
          sent.push(u.host + u.pathname);
          return globalThis.fetch(fake.url + u.pathname, init);
        },
      });
      await started.settled;
      expect((await credentialPresenceFrom(store)).byProvider[provider]).toBe("keychain");
      expect(credentialRefFor(provider)).toBeUndefined();
      expect(internalEligibleProviderIds().has(provider)).toBe(true);
      const turn = async (model = "claude-haiku-5-5") => text(internalAdapterFor(provider)!.streamTurn({ model, messages: [{ role: "user", content: "hi" }] }, {
        connection: { providerId: provider }, credentials: { get: async () => null, set: async () => {}, delete: async () => {} }, authRef: { kind: "none" }, stallTimeoutMs: 5000, log: () => {},
      }));
      expect(await turn()).toBe("hello");
      const before = started.plugins.providerKey(provider);
      settings.set(id, "projectId", "other-project");
      await started.plugins.refresh();
      const named = started.plugins.providerKey(provider);
      expect(named).not.toBe(before);
      expect(await turn()).toBe("hello");
      settings.set(id, "claudeLocation", "eu");
      await started.plugins.refresh();
      expect(started.plugins.providerKey(provider)).not.toBe(named);
      expect(await turn()).toBe("hello");
      const path = (project: string, place: string) => `/v1/projects/${project}/locations/${place}/publishers/anthropic/models/claude-haiku-5-5:streamRawPredict`;
      expect(sent.filter((x) => !x.startsWith("oauth2."))).toEqual([`aiplatform.googleapis.com${path("keys-project", "global")}`, `aiplatform.googleapis.com${path("other-project", "global")}`, `aiplatform.eu.rep.googleapis.com${path("other-project", "eu")}`]);
      expect(opts.verified.length).toBeGreaterThan(0);
      expect(JSON.stringify(fake.requests)).not.toContain("PRIVATE KEY");
      // The person's price is the place's, and a model that isn't served there is refused before a turn.
      expect(new UsagePricer().price(provider, "claude-opus-5-6", { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 })?.costUsd).toBeCloseTo(4.4, 6);
      const calls = sent.length;
      settings.set(id, "claudeLocation", "europe-west1");
      await started.plugins.refresh();
      expect(() => providerFor("vertex-anthropic/claude-haiku-5-5")).toThrow("Claude Haiku 5.5 isn't available with “Only in Belgium (older models)”");
      await expect(turn()).rejects.toThrow(/isn't offered in "europe-west1"/);
      // Settings' list of models: what runs there with its price, the rest greyed out with the reason; the chat's list leaves them out.
      const listed = catalogModelListings(activeCatalog(), new Set([provider]));
      expect(listed.some((m) => m.id === "vertex-anthropic/claude-haiku-5-5")).toBe(false);
      const choices = await new SettingsList({ sources: { call: async () => ({ models: listed }) } } as never).choicesHere("models");
      expect(choices.find((c) => c.value === "vertex-anthropic/claude-opus-4-6")).toEqual({ value: "vertex-anthropic/claude-opus-4-6", title: "Claude Opus 4.6 · Claude on Google Cloud", detail: "$5.50 in · $27.50 out / 1M tokens" });
      expect(choices.find((c) => c.value === "vertex-anthropic/claude-opus-5-6")).toEqual({ value: "vertex-anthropic/claude-opus-5-6", title: "Claude Opus 5.6 · Claude on Google Cloud", off: "Claude Opus 5.6 isn't available with “Only in Belgium (older models)”. Change where Claude runs." });
      expect(sent.length).toBe(calls);
    } finally {
      await fake.close();
    }
  }, 30_000);

  test("a provider's WebSocket turned off in its settings leaves the sessions' catalog at once, for that provider alone, and comes back", async () => {
    const registry = registryOf(), host = new FakePluginHost({ clock: new FakeClock() });
    const settings = new PluginSettings({ registry, backend: memoryPluginSettings() });
    started = await startModelPlugins({ registry, host, settings, home: tempDir("moss-websocket-"), secrets: new DaemonStore() });
    await started.settled;
    const takes = () => activeCatalog().providers.filter((p) => p.websocket === "responses").map((p) => p.id).sort();
    const until = async (n: number) => { for (let i = 0; i < 400 && takes().length !== n; i++) await Bun.sleep(10); return takes(); };
    const key = modelProviderKey("openai"), other = modelProviderKey("xai");
    expect(takes()).toEqual(["azure-openai", "codex-oauth", "openai", "xai"]);
    settings.set(modelPluginId("openai"), "websocket", false);
    expect(await until(3)).toEqual(["azure-openai", "codex-oauth", "xai"]);
    // What a running session is replaced by, where it stands idle: OpenAI's, and no other provider's.
    expect([modelProviderKey("openai") === key, modelProviderKey("xai") === other]).toEqual([false, true]);
    settings.set(modelPluginId("openai"), "websocket", undefined);
    expect(await until(4)).toContain("openai");
    expect(modelProviderKey("openai")).toBe(key);
  }, 30_000);

  test("Bedrock helpers and sessions use the chosen profile on the signed request, and the key stays in the plugin", async () => {
    const respond = (r: { path: string }) => bedrockFake.textTurnFor(r, "hello");
    const fake = await bedrockFake.startBedrockFake({ scenarios: {
      "eu.anthropic.claude-haiku-5-5": respond, "global.anthropic.claude-haiku-5-5": respond,
    } });
    try {
      const registry = registryOf(), host = new FakePluginHost({ clock: new FakeClock() });
      const id = modelPluginId("bedrock"), record = registry.get(id)!;
      host.define(id, (await import(join(record.folder, record.manifest!.host!.entry))) as HostModule, { source: "bundled", runtime: "bun", process: "own" });
      const settings = new PluginSettings({ registry, backend: memoryPluginSettings() });
      settings.set(id, "awsRegion", "eu-west-1");
      expect((await settings.views(id)).find((v) => v.key === "claudeLocation")?.value).toBe("eu");
      const store = new DaemonStore();
      const material = { kind: "aws", accessKeyId: bedrockFake.FAKE_ACCESS_KEY_ID, secretAccessKey: bedrockFake.FAKE_SECRET_ACCESS_KEY };
      store.values.set("bedrock:default", JSON.stringify({ kind: "api-key", key: JSON.stringify(material) }));
      const api = serveApiHandlers(host, registry);
      started = await startModelPlugins({ registry, host, settings, home: tempDir("moss-bedrock-"), secrets: store,
        addApiHandlers: (h) => api.addApiHandlers(h),
        fetch: async (url, init) => {
          const u = new URL(url);
          if (u.host !== "bedrock-runtime.eu-west-1.amazonaws.com") throw new Error("unexpected Region");
          const headers = new Headers(init.headers);
          headers.set("host", u.host);
          return globalThis.fetch(fake.url + u.pathname, { ...init, headers });
        },
      });
      await started.settled;
      expect((await credentialPresenceFrom(store)).byProvider.bedrock).toBe("keychain");
      expect(credentialRefFor("bedrock")).toBeUndefined();
      expect(internalEligibleProviderIds().has("bedrock")).toBe(true);
      const turn = async () => text(internalAdapterFor("bedrock")!.streamTurn({ model: "global.anthropic.claude-haiku-5-5", messages: [{ role: "user", content: "hi" }] }, {
        connection: { providerId: "bedrock" }, credentials: { get: async () => null, set: async () => {}, delete: async () => {} }, authRef: { kind: "none" }, stallTimeoutMs: 5000, log: () => {},
      }));
      expect(await turn()).toBe("hello");
      const before = started.plugins.providerKey("bedrock");
      settings.set(id, "claudeLocation", "global");
      await started.plugins.refresh();
      expect(started.plugins.providerKey("bedrock")).not.toBe(before);
      expect(await turn()).toBe("hello");
      expect(fake.requests.map((r) => r.path)).toEqual(["/model/eu.anthropic.claude-haiku-5-5/invoke-with-response-stream", "/model/global.anthropic.claude-haiku-5-5/invoke-with-response-stream"]);
      expect(fake.signatures.every((s) => s.verified && s.region === "eu-west-1")).toBe(true);
    } finally { await fake.close(); }
  }, 30_000);

  test("a first load that fails rolls back (no handlers, nothing installed); a clean stop leaves the router as it was", async () => {
    const registry = registryOf();
    const host = new FakePluginHost({ clock: new FakeClock() });
    const api = serveApiHandlers(host, registry);
    let serveApiCalls = 0;
    const serveApi = host.serveApi.bind(host);
    host.serveApi = (r) => { serveApiCalls += 1; serveApi(r); };
    // A home whose catalog folder can't be made: the first load fails.
    const blocker = join(tempDir("moss-a2-start-bad-"), "a-file");
    writeFileSync(blocker, "x");
    await expect(startModelPlugins({ registry, host, home: blocker, secrets: new DaemonStore(), addApiHandlers: (h) => api.addApiHandlers(h) })).rejects.toThrow();
    expect(api.served()).toBe(0);
    expect(installedModelPlugins()).toBeUndefined();
    // A clean start and stop: the handlers come and go; the host's router is never replaced.
    const ok = await startModelPlugins({ registry, host, home: tempDir("moss-a2-start-ok-"), secrets: new DaemonStore(), addApiHandlers: (h) => api.addApiHandlers(h) });
    expect(api.served()).toBe(1);
    ok.stop();
    ok.stop();
    expect(api.served()).toBe(0);
    expect(installedModelPlugins()).toBeUndefined();
    expect(serveApiCalls).toBe(0);
  });

  test("with serving off no code adapter is served through the plugin host: every code provider stays on this build's compiled adapter, and sessions get no host adapters", async () => {
    const registry = registryOf();
    const host = new FakePluginHost({ clock: new FakeClock() });
    for (const id of Object.keys(CODE_PLUGINS)) {
      const record = registry.get(modelPluginId(id))!;
      host.define(record.id, (await import(join(record.folder, record.manifest!.host!.entry))) as HostModule, { source: "bundled", runtime: record.manifest!.host!.runtime ?? "bun", ...(record.manifest!.host!.process === "own" ? { process: "own" as const } : {}) });
    }
    const api = serveApiHandlers(host, registry);
    const lines: string[] = [];
    started = await startModelPlugins({ registry, host, home: tempDir("moss-a2-start-off-"), secrets: new DaemonStore(), addApiHandlers: (h) => api.addApiHandlers(h), serveCodeAdapters: false, log: (l) => lines.push(l) });
    expect(started.plugins.snapshot!.served.size).toBe(0);
    expect(lines.some((l) => l.includes("code providers stay on the compiled path"))).toBe(true);
    const option = started.plugins.sessionOption({ caller: { kind: "core" } });
    expect(option === undefined || (option.hostAdapters ?? []).length === 0).toBe(true);
    const compiled = new Map(loadCatalog().providers.map((p) => [p.id, p.adapterId]));
    for (const id of Object.keys(CODE_PLUGINS)) {
      const row = activeCatalog().providers.find((p) => p.id === id);
      expect(row?.adapterId).toBe(compiled.get(id));
    }
    started.stop();
    started = undefined;
  }, 30_000);

  test("installs the plugins: the catalog readers read theirs, the internal jobs run Codex on its plugin with the keychain's sign-in; stop puts the compiled catalog back", async () => {
    const fake: FakeServer & { bearers: string[]; requests: Array<{ path: string; headers: Record<string, string> }> } = (await codexFake.startCodexFake({
      scenarios: { "gpt-5.6-luna": [openaiResponsesFake.responsesStream({ text: ["hello from ", "codex"] })] },
    })) as never;
    try {
      const registry = registryOf();
      const host = new FakePluginHost({ clock: new FakeClock() });
      for (const id of Object.keys(CODE_PLUGINS)) {
        const record = registry.get(modelPluginId(id))!;
        host.define(record.id, (await import(join(record.folder, record.manifest!.host!.entry))) as HostModule, { source: "bundled", runtime: record.manifest!.host!.runtime ?? "bun", ...(record.manifest!.host!.process === "own" ? { process: "own" as const } : {}) });
      }
      const store = new DaemonStore();
      store.values.set("codex-oauth:default", JSON.stringify({ kind: "oauth", accessToken: codexFake.FAKE_ACCESS_TOKEN, accountId: codexFake.FAKE_ACCOUNT_ID }));
      const fetch = async (url: string, init: RequestInit): Promise<Response> => {
        const u = new URL(url);
        if (u.host !== "chatgpt.com") throw new Error(`no fake for ${u.host}`);
        return globalThis.fetch(`${fake.url}${u.pathname}${u.search}`, init);
      };
      const api = serveApiHandlers(host, registry);
        started = await startModelPlugins({ registry, host, home: tempDir("moss-a2-start-home-"), secrets: store, fetch, addApiHandlers: (h) => api.addApiHandlers(h), serveCodeAdapters: true });
      expect(installedModelPlugins()).toBe(started.plugins);
      expect(activeCatalog()).not.toBe(loadCatalog());
      expect(activeCatalog().providers.length).toBe(loadCatalog().providers.length);

      const adapter = internalAdapterFor("codex-oauth")!;
      const ctx = { connection: { providerId: "codex-oauth" } as never, credentials: { get: async () => null, set: async () => {}, delete: async () => {} }, authRef: { kind: "none" as const }, stallTimeoutMs: 5000, log: () => {} };
      expect(await text(adapter.streamTurn({ model: "gpt-5.6-luna", messages: [{ role: "user", content: "hi" }] }, ctx as never))).toBe("hello from codex");
      expect(fake.bearers).toEqual([codexFake.FAKE_ACCESS_TOKEN]);
      const turn = fake.requests.find((r) => r.path.endsWith("/responses"))!;
      expect(turn.headers["chatgpt-account-id"]).toBe(codexFake.FAKE_ACCOUNT_ID);
      expect(turn.headers["originator"]).toBe("moss");

      started.stop();
      started = undefined;
      expect(installedModelPlugins()).toBeUndefined();
      expect(activeCatalog()).toBe(loadCatalog());
    } finally {
      await fake.close();
    }
  }, 30_000);
});
