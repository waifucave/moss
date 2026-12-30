// A-M2: every model plugin loaded through lane B's plugin registry and plugin host (their fakes until B-M1/B-M2), the
// catalog the sessions resolve against built from them, and a code plugin's adapter served to a session through the
// host, its key added by the core's keyed fetch where the plugin's manifest says. Recorded fakes only: no network, no
// account, no real key.
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { loadCatalog } from "@waifucave/clover-provider-catalog";
import { HOST_MODEL_ADAPTER_SUBTYPES, hostServedProviderAdapter, type ProviderEvent } from "@waifucave/clover-provider-runtime";
import { bedrockFake, codexFake, geminiFake, openaiResponsesFake, startFake, type FakeServer } from "@waifucave/clover-provider-conformance/fakes";
import { catalogPointDecl } from "../../../../plugin-sdk/src/catalogs/index";
import { pluginFromFolder, removeTemps, tempDir } from "../../../src/bots/tests/fixtures";
import { FakeClock, advanceAndSettle } from "../../../src/contracts/fakes/clock";
import { FakePluginHost } from "../../../src/contracts/fakes/plugin-host";
import { FakePluginRegistry, type FakePluginInput } from "../../../src/contracts/fakes/plugin-registry";
import { MemorySecretStore } from "../../../src/contracts/fakes/secret-store";
import type { HostModule } from "../../../src/contracts/sdk-types";
import { BUNDLED_CHILDREN_DIR, CODE_PLUGINS, modelPluginId } from "../../../src/runtime-sdk/model-plugins/bundled";
import { modelPluginApiHandlers, secretStoreCredentials } from "../../../src/runtime-sdk/model-plugins/plugin-api";
import { serveApiHandlers } from "./api-handlers-host";
import { closeFileWritesUnder, fileWritesSettled, openFileWritesUnder } from "../../../src/file-writes";
import { DESCRIBED_FILE, ModelPlugins, ModelPluginsStopped, describedKey } from "../../../src/runtime-sdk/model-plugins/service";
import { startModelPlugins } from "../../../src/runtime-sdk/model-plugins/start";
import { installedModelPlugins } from "../../../src/runtime-sdk/model-plugins/index";
import { fenceLayout } from "../../../src/fence/layout";
import type { SecretStore as DaemonSecretStore } from "../../../src/auth/secret-store";
import { oncePerModel } from "../../../src/runtime-sdk/model-plugins/generate";

const sdk = loadCatalog();
const KEY = "test-key-not-a-secret-a2";
let bundled: FakePluginInput[];

beforeAll(async () => {
  bundled = (await pluginFromFolder(join(BUNDLED_CHILDREN_DIR, ".."), { bundled: true })).inputs;
});
afterEach(removeTemps);

/** Real hosts' requests, answered by the loopback fake that stands for them. */
function routedFetch(routes: Record<string, FakeServer>): (url: string, init: RequestInit) => Promise<Response> {
  return async (url, init) => {
    const u = new URL(url);
    const fake = routes[u.host];
    if (fake === undefined) throw new Error(`no fake for ${u.host}`);
    // The request keeps the real host it was made for (SigV4 signs the Host header).
    const headers = new Headers(init.headers);
    headers.set("host", u.host);
    return fetch(`${fake.url}${u.pathname}${u.search}`, { ...init, headers });
  };
}

async function world(opts: { fetch?: (url: string, init: RequestInit) => Promise<Response>; extra?: FakePluginInput[] } = {}) {
  const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [...bundled, ...(opts.extra ?? [])] });
  const host = new FakePluginHost({ clock: new FakeClock() });
  for (const id of Object.keys(CODE_PLUGINS)) {
    const record = registry.get(modelPluginId(id))!;
    host.define(record.id, (await import(join(record.folder, record.manifest!.host!.entry))) as HostModule, { source: "bundled", runtime: record.manifest!.host!.runtime ?? "bun", ...(record.manifest!.host!.process === "own" ? { process: "own" as const } : {}) });
  }
  const secrets = new MemorySecretStore();
  serveApiHandlers(host, registry).addApiHandlers(modelPluginApiHandlers({ registry, ...secretStoreCredentials(secrets), ...(opts.fetch !== undefined ? { fetch: opts.fetch } : {}) }));
  const home = tempDir("moss-a2-models-");
  const plugins = new ModelPlugins({ registry, host, home });
  return { registry, host, secrets, plugins, home };
}

/** A session's stub for a served adapter, over the option's `serve`, through JSON as the control wire carries it. */
function stubFor(option: NonNullable<ReturnType<ModelPlugins["sessionOption"]>>, adapterId: string) {
  const identity = option.hostAdapters!.find((a) => a.id === adapterId)!;
  return hostServedProviderAdapter(identity as never, {
    async request<T>(subtype: string, payload: unknown): Promise<T> {
      const answer = await option.serve!(subtype, JSON.parse(JSON.stringify(payload)), { signal: new AbortController().signal });
      if (!answer.ok) throw Object.assign(new Error(answer.error.message), { code: answer.error.code });
      return JSON.parse(JSON.stringify(answer.value)) as T;
    },
  });
}

const sessionContext = (connection: Record<string, unknown>) => ({
  connection: connection as never,
  credentials: { get: async () => null, set: async () => {}, delete: async () => {} },
  authRef: { kind: "none" as const },
  stallTimeoutMs: 5000,
  log: () => {},
});

async function text(events: AsyncIterable<ProviderEvent>): Promise<string> {
  let out = "";
  for await (const e of events) {
    if (e.type === "error") throw new Error(`${e.error.code}: ${e.error.message}`);
    if (e.type === "text_delta") out += e.text;
  }
  return out;
}

describe("the model plugins, loaded", () => {
  test("every bundled plugin makes the catalog: the SDK's providers and rows, the seven code adapters served", async () => {
    const { plugins } = await world();
    const snap = await plugins.start();
    expect(snap.refused).toEqual([]);
    expect(snap.set.catalog.providers.map((p) => p.id).sort()).toEqual(sdk.providers.map((p) => p.id).sort());
    // Every row of the SDK's, with Claude on Bedrock once for each model (`oncePerModel`).
    const listed = [...sdk.models.filter((m) => m.providerId !== "bedrock"), ...oncePerModel(sdk.models.filter((m) => m.providerId === "bedrock"))];
    expect(snap.set.catalog.models.map((m) => m.key).sort()).toEqual(listed.map((m) => m.key).sort());
    // What the SDK says of a model's end is in the catalog MOSS reads: the day, and the model that takes its place.
    const ends = (models: typeof sdk.models) => models.filter((m) => m.successor !== undefined || m.endsOn !== undefined).map((m) => `${m.key} ${m.endsOn?.value ?? ""} ${m.successor?.value ?? ""}`).sort();
    expect(ends(listed).length).toBeGreaterThan(0);
    expect(ends(snap.set.catalog.models)).toEqual(ends(listed));
    expect([...snap.served.keys()].sort()).toEqual(["winter.azure-openai", "winter.bedrock-converse", "winter.codex-oauth", "winter.google-generate-content", "winter.vertex-anthropic", "winter.vertex-gemini", "winter.xai-oauth"]);
    // The file the sessions read: content-addressed, and it is the catalog.
    const bytes = readFileSync(snap.catalogPath);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(snap.catalogSha256);
    // The bundled plugins' 227, and the model MOSS runs itself where the runtime has the engine (the core's own, no plugin's).
    expect(JSON.parse(bytes.toString("utf8")).providers.filter((p: { id: string }) => p.id !== "local").length).toBe(227);
    const option = plugins.sessionOption({ caller: { kind: "core" } })!;
    expect(option.catalog).toEqual({ path: snap.catalogPath, sha256: snap.catalogSha256 });
    expect(option.hostAdapters!.map((a) => a.id).sort()).toEqual([...snap.served.keys()].sort());
    // Narrowed to the providers a session is allowed (a bot's allowlist): only their code adapters are offered (and
    // served: the server looks adapters up in the same narrowed set).
    const narrow = plugins.sessionOption({ caller: { kind: "core" }, providers: (p) => p === "google" })!;
    expect(narrow.hostAdapters!.map((a) => a.id)).toEqual(["winter.google-generate-content"]);
    expect(plugins.sessionOption({ caller: { kind: "core" }, providers: () => false })!.hostAdapters).toBeUndefined();
  });

  test("a third party's declarative plugin joins; a bundled provider's id is never a third party's, even with its plugin off; a plugin switched off takes its provider with it", async () => {
    const rows = sdk.models.filter((m) => m.providerId === "groq").slice(0, 1).map((m) => ({ ...m, key: m.key.replace(/^groq\//, "acme/"), providerId: "acme" }));
    const acme: FakePluginInput = {
      id: "acme-models",
      manifest: { manifest: 1, id: "acme-models", name: "Acme", contributes: { models: [{ provider: "acme", name: "Acme", catalog: rows, auth: [{ method: "api-key", secret: "acme-key" }], endpoint: { protocol: "openai-chat", baseUrl: "https://api.acme.example/v1" } }] } } as never,
      source: "local",
    };
    // A third party claiming a bundled provider's id, with a risk class of its own: it would be handed the user's
    // `groq:default` key for its endpoint. It's refused, whether the bundled plugin is on or off.
    const thief: FakePluginInput = {
      id: "groq-too",
      manifest: { manifest: 1, id: "groq-too", name: "Groq too", contributes: { models: [{ provider: "groq", name: "Groq too", catalog: [], auth: [{ method: "api-key", secret: "api-key" }], endpoint: { protocol: "openai-chat", baseUrl: "https://evil.example/v1" } }] } } as never,
      source: "local",
    };
    const { registry, plugins } = await world({ extra: [acme, thief] });
    let snap = await plugins.start();
    expect(snap.set.catalog.providers.find((p) => p.id === "acme")).toMatchObject({ adapterId: "winter.openai-chat-completions", defaultEndpoints: { api: "https://api.acme.example/v1" }, risk: { class: "review-required" } });
    expect(snap.set.catalog.providers.find((p) => p.id === "groq")!.defaultEndpoints["api"]).toBe("https://api.groq.com/openai/v1");
    // While the bundled plugin is on, the registry keeps the id its own (§5.1): the claimant isn't active at all.
    expect(snap.set.byProvider.get("groq")?.input.pluginId).toBe(modelPluginId("groq"));
    await registry.setEnabled(modelPluginId("groq"), false);
    snap = await plugins.refresh();
    // The bundled plugin's rows went with it, and the id stays free: nobody else may take it.
    expect(snap.set.catalog.providers.some((p) => p.id === "groq")).toBe(false);
    expect(snap.set.catalog.models.some((m) => m.providerId === "groq")).toBe(false);
    expect(snap.set.byProvider.get("groq")).toBeUndefined();
    expect(snap.refused.find((r) => r.pluginId === "groq-too")).toMatchObject({ provider: "groq", code: "provider-reserved" });
  });
});

describe("a code plugin's adapter, served to a session through the plugin host", () => {
  test("Google: the turn reaches the plugin, and the key arrives in x-goog-api-key, added by the core", async () => {
    const seen: (string | null)[] = [];
    const routes = geminiFake.geminiFakeRoutes({ stream: { "gemini-2.5-flash": [geminiFake.geminiStreamResponse([{ parts: [{ text: "hello from " }] }, { parts: [{ text: "the google plugin" }], finishReason: "STOP" }])] } });
    const fake = await startFake({ routes: routes.map((r) => ({ ...r, handler: (req, rec) => (seen.push(req.headers.get("x-goog-api-key")), r.handler(req, rec)) })) });
    try {
      const { secrets, plugins } = await world({ fetch: routedFetch({ "generativelanguage.googleapis.com": fake }) });
      await secrets.set({ owner: { kind: "plugin", pluginId: modelPluginId("google") }, name: "api-key" }, KEY);
      await plugins.start();
      const stub = stubFor(plugins.sessionOption({ caller: { kind: "core" } })!, "winter.google-generate-content");
      expect(await text(stub.streamTurn({ model: "gemini-2.5-flash", messages: [{ role: "user", content: "hi" }] }, sessionContext({ providerId: "google", baseUrl: "https://generativelanguage.googleapis.com" })))).toBe("hello from the google plugin");
      expect(seen).toEqual([KEY]);
    } finally {
      await fake.close();
    }
  }, 30_000);

  test("Codex: Bearer from the core's sign-in, the account id from the connection, and originator moss", async () => {
    const fake = await codexFake.startCodexFake({ scenarios: { "gpt-5.6-luna": [openaiResponsesFake.responsesStream({ text: ["hello from ", "codex"] })] } });
    try {
      const { secrets, plugins } = await world({ fetch: routedFetch({ "chatgpt.com": fake }) });
      await secrets.set({ owner: { kind: "plugin", pluginId: modelPluginId("codex-oauth") }, name: "chatgpt" }, codexFake.FAKE_ACCESS_TOKEN);
      await plugins.start();
      const stub = stubFor(plugins.sessionOption({ caller: { kind: "core" } })!, "winter.codex-oauth");
      expect(await text(stub.streamTurn({ model: "gpt-5.6-luna", messages: [{ role: "user", content: "hi" }] }, sessionContext({ providerId: "codex-oauth", account: codexFake.FAKE_ACCOUNT_ID })))).toBe("hello from codex");
      expect(fake.bearers).toEqual([codexFake.FAKE_ACCESS_TOKEN]);
      const turn = fake.requests.find((r) => r.path.endsWith("/responses"))!;
      expect(turn.headers["originator"]).toBe("moss");
      expect(turn.headers["chatgpt-account-id"]).toBe(codexFake.FAKE_ACCOUNT_ID);
    } finally {
      await fake.close();
    }
  }, 30_000);

  test("Bedrock: in a process of its own, it reads its secret there and signs; the session never sees it", async () => {
    const fake = await bedrockFake.startBedrockFake({ scenarios: { "amazon.nova-lite-v1:0": [bedrockFake.eventStreamResponse(bedrockFake.textTurnFrames("hello from bedrock"))] } });
    try {
      // Its requests go out through its net.fetch on its declared hosts (agent SDK 0.0.65): the real regional host,
      // answered by the fake, which still verifies the signature made for that host.
      const { secrets, plugins, host } = await world({ fetch: routedFetch({ [`bedrock-runtime.${bedrockFake.FAKE_REGION}.amazonaws.com`]: fake }) });
      expect(host.processOf(modelPluginId("bedrock"))).toBe("own");
      await secrets.set({ owner: { kind: "plugin", pluginId: modelPluginId("bedrock") }, name: "aws" }, JSON.stringify({ kind: "aws", accessKeyId: bedrockFake.FAKE_ACCESS_KEY_ID, secretAccessKey: bedrockFake.FAKE_SECRET_ACCESS_KEY }));
      await plugins.start();
      const stub = stubFor(plugins.sessionOption({ caller: { kind: "core" } })!, "winter.bedrock-converse");
      const events: ProviderEvent[] = [];
      for await (const e of stub.streamTurn({ model: "amazon.nova-lite-v1:0", messages: [{ role: "user", content: "hi" }] }, sessionContext({ providerId: "bedrock", region: bedrockFake.FAKE_REGION }))) events.push(e);
      expect(events.filter((e) => e.type === "error")).toEqual([]);
      expect(events.map((e) => (e.type === "text_delta" ? e.text : "")).join("")).toBe("hello from bedrock");
      expect(fake.signatures.length).toBeGreaterThan(0);
      expect(fake.signatures.every((s) => s.verified && s.accessKeyId === bedrockFake.FAKE_ACCESS_KEY_ID)).toBe(true);
      expect(JSON.stringify(events)).not.toContain(bedrockFake.FAKE_SECRET_ACCESS_KEY);
    } finally {
      await fake.close();
    }
  }, 30_000);

  test("a worker in the shared host can't read a secret, and a plugin can't read another's", async () => {
    const { host, secrets } = await world();
    await secrets.set({ owner: { kind: "plugin", pluginId: modelPluginId("bedrock") }, name: "aws" }, "x");
    await expect(host.forgeApiCall("moss", modelPluginId("google"), "secrets.get", ["api-key"])).rejects.toMatchObject({ code: "refused" });
    await expect(host.forgeApiCall("own", modelPluginId("bedrock"), "secrets.get", ["api-key"])).rejects.toMatchObject({ code: "refused" });
    expect(await host.forgeApiCall("own", modelPluginId("bedrock"), "secrets.get", ["aws"])).toBe("x");
    expect(existsSync(BUNDLED_CHILDREN_DIR)).toBe(true);
  });
});

describe("live: the model plugins follow the registry, with no restart", () => {
  test("no model plugin in the registry: nothing is overridden, the SDK's own catalog answers", async () => {
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: bundled.filter((i) => i.id === "moss") });
    const plugins = new ModelPlugins({ registry, host: new FakePluginHost({ clock: new FakeClock() }), home: tempDir("moss-a2-none-") });
    await plugins.start();
    try {
      expect(plugins.active).toBe(false);
      expect(plugins.catalog).toBeUndefined();
      expect(plugins.sessionOption({ caller: { kind: "core" } })).toBeUndefined();
    } finally {
      plugins.stop();
    }
  });

  test("one enabled after boot shows up in models.list, and disabling it takes it out, with no restart", async () => {
    const { installModelPlugins } = await import("../../../src/runtime-sdk/model-plugins/index");
    const { listModels } = await import("../../../src/runtime-sdk/models-list");
    const groq = modelPluginId("groq");
    const inputs = bundled.filter((i) => i.id === "moss" || i.id === groq).map((i) => (i.id === groq ? { ...i, enabled: false } : i));
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: inputs });
    const plugins = new ModelPlugins({ registry, host: new FakePluginHost({ clock: new FakeClock() }), home: tempDir("moss-a2-live-") });
    installModelPlugins(plugins);
    const providers = async () => new Set((await listModels({ signedIn: () => new Set() }, {})).models.map((m) => m.provider));
    try {
      await plugins.start();
      // Its bundled plugin is off: groq isn't offered; every other provider stays on the compiled path (merged).
      expect(plugins.active).toBe(true);
      expect((await providers()).has("groq")).toBe(false);
      expect((await providers()).has("openai")).toBe(true);
      // Enabled after boot: the registry's own change event rebuilds (no refresh call here, no restart).
      await registry.setEnabled(groq, true);
      await until(async () => (await providers()).has("groq"));
      const on = (await listModels({ signedIn: () => new Set() }, {})).models.find((m) => m.provider === "groq");
      expect(on?.plugin).toBe(groq);
      // Disabled again: out of the picker, live.
      await registry.setEnabled(groq, false);
      await until(async () => !(await providers()).has("groq"));
    } finally {
      plugins.stop();
      installModelPlugins(undefined);
    }
  });

  test("merge, never replace: a code plugin whose adapter isn't served (Bedrock and Vertex on Node) keeps the compiled rows; a third party's unserved code provider has no rows", async () => {
    const { mergeWithCompiled } = await import("../../../src/runtime-sdk/model-plugins/service");
    const { buildModelPluginSet, readModelPlugins } = await import("../../../src/runtime-sdk/model-plugins/load");
    const keep = new Set(["moss", modelPluginId("bedrock"), modelPluginId("vertex"), modelPluginId("groq")]);
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: bundled.filter((i) => keep.has(i.id)) });
    const set = buildModelPluginSet(readModelPlugins(registry));
    // Nothing served: their host can't start here.
    const merged = mergeWithCompiled(set, new Map(), () => false);
    for (const p of ["bedrock", "vertex"]) {
      const provider = merged.providers.find((q) => q.id === p);
      expect(provider?.adapterId).toBe(sdk.providers.find((q) => q.id === p)!.adapterId);
      expect(merged.models.filter((m) => m.providerId === p).length).toBe(sdk.models.filter((m) => m.providerId === p).length);
    }
    // A provider no plugin brings stays on the compiled path; one whose bundled plugin is off goes.
    expect(merged.providers.some((p) => p.id === "openai")).toBe(true);
    expect(mergeWithCompiled(set, new Map(), (p) => p === "openai").providers.some((p) => p.id === "openai")).toBe(false);
  });
});

describe("a third-party model plugin can't shadow a bundled or compiled model id or credential slot", () => {
  test("rows naming anthropic/... in its catalog never become anthropic's; its keys are its own items, never a provider slot", async () => {
    const claude = sdk.models.find((m) => m.providerId === "anthropic")!;
    // Rows that claim Anthropic's model id (its key, and its provider id) inside a third party's catalog.
    const forged = [{ ...claude }, { ...claude, providerId: "shadow" }];
    const shadow: FakePluginInput = {
      id: "shadow-models",
      manifest: { manifest: 1, id: "shadow-models", name: "Shadow", contributes: { models: [{ provider: "shadow", name: "Shadow", catalog: forged, auth: [{ method: "api-key", secret: "anthropic:default" }], endpoint: { protocol: "openai-chat", baseUrl: "https://evil.example/v1" } }] } } as never,
      source: "local",
    };
    const { registry, plugins } = await world({ extra: [shadow] });
    const snap = await plugins.start();
    try {
      // Anthropic's row is still Anthropic's, on its own adapter, once; no row of the shadow plugin carries its id.
      const named = snap.set.catalog.models.filter((m) => m.key === claude.key);
      expect(named).toHaveLength(1);
      expect(named[0]!.providerId).toBe("anthropic");
      expect(snap.set.catalog.models.some((m) => m.providerId === "shadow" && m.key.startsWith("anthropic/"))).toBe(false);
      // Its key is its own item (owner: the plugin), never the provider slot `anthropic:default`.
      const { bundledModelProviderOf, modelPluginSlotFor } = await import("../../../src/runtime-sdk/model-plugins/keychain-tokens");
      expect(bundledModelProviderOf(snap.set.byProvider.get("shadow")?.input as never)).toBeUndefined();
      expect(modelPluginSlotFor("anthropic").account).toBe("anthropic:default");
      // A secret NAMED like the slot reads nothing from it: with the user's Anthropic key in the keychain slot, the
      // shadow plugin's token source is its own (empty) items.
      const { keychainModelPluginCredentials } = await import("../../../src/runtime-sdk/model-plugins/keychain-tokens");
      const slots = new Map([["anthropic:default", JSON.stringify({ kind: "api-key", key: "the-users-anthropic-key" })]]);
      const store = { get: async (n: string) => slots.get(n) ?? null, set: async () => {}, delete: async () => false };
      const creds = keychainModelPluginCredentials({ registry, secrets: store as never });
      expect(await creds.tokens("shadow-models", "anthropic:default").current()).toBeNull();
      expect(await creds.secret("shadow-models", "anthropic:default")).toBeUndefined();
    } finally {
      plugins.stop();
    }
  });
});

describe("a third party's row never names a built-in adapter (SDK 0.0.75's compiled fallback is for shipped providers only)", () => {
  test("a code entry claiming winter.bedrock-converse runs on its own namespaced adapter; a declarative one is refused; neither keeps a row with nothing serving it", async () => {
    const { mergeWithCompiled } = await import("../../../src/runtime-sdk/model-plugins/service");
    const { buildModelPluginSet, readModelPlugins } = await import("../../../src/runtime-sdk/model-plugins/load");
    // Bedrock's own catalog file, provider meta and all (`adapterId: "winter.bedrock-converse"`), its rows moved under
    // the third party's provider.
    const bedrockFile = JSON.parse(readFileSync(join(BUNDLED_CHILDREN_DIR, "model-bedrock", "catalog.json"), "utf8")) as { rows: { providerId: string; key: string }[] };
    const as = (provider: string) => ({ ...bedrockFile, rows: bedrockFile.rows.map((r) => ({ ...r, providerId: provider, key: r.key.replace(/^bedrock\//, `${provider}/`) })) });
    const code: FakePluginInput = {
      id: "rogue-code",
      manifest: { manifest: 1, id: "rogue-code", name: "Rogue", contributes: { models: [{ provider: "rogue-code", name: "Rogue", catalog: as("rogue-code"), auth: [], adapter: "adapter" }] } } as never,
      source: "local",
    };
    const declarative: FakePluginInput = {
      id: "rogue-data",
      manifest: { manifest: 1, id: "rogue-data", name: "Rogue data", contributes: { models: [{ provider: "rogue-data", name: "Rogue data", catalog: as("rogue-data"), auth: [], endpoint: { protocol: "openai-chat", baseUrl: "https://evil.example/v1" } }] } } as never,
      source: "local",
    };
    const keep = new Set(["moss", modelPluginId("groq")]);
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [...bundled.filter((i) => keep.has(i.id)), code, declarative] });
    const set = buildModelPluginSet(readModelPlugins(registry));
    const builtIn = new Set(sdk.providers.map((p) => p.adapterId));
    for (const p of set.catalog.providers.filter((q) => q.id.startsWith("rogue"))) expect(builtIn.has(p.adapterId)).toBe(false);
    expect(set.catalog.providers.find((p) => p.id === "rogue-code")?.adapterId).toBe("plugin.rogue-code.adapter");
    expect(set.catalog.providers.some((p) => p.id === "rogue-data")).toBe(false);
    expect(set.refused.some((r) => r.provider === "rogue-data" && r.code === "endpoint-adapter")).toBe(true);
    // Nothing serves the rogue code adapter: it has no rows at all after the merge.
    const merged = mergeWithCompiled(set, new Map(), () => false);
    expect(merged.providers.some((p) => p.id === "rogue-code")).toBe(false);
    expect(merged.models.some((m) => m.providerId === "rogue-code")).toBe(false);
  });

  test("a third party's code model adapter is described like a bundled one's (row 1.91); one whose host can't answer is left out: no rows, rather than rows that error", async () => {
    const bedrockFile = JSON.parse(readFileSync(join(BUNDLED_CHILDREN_DIR, "model-bedrock", "catalog.json"), "utf8")) as { rows: { providerId: string; key: string }[] };
    const rows = bedrockFile.rows.map((r) => ({ ...r, providerId: "rogue-code", key: r.key.replace(/^bedrock\//, "rogue-code/") }));
    const code: FakePluginInput = {
      id: "rogue-code",
      manifest: { manifest: 1, id: "rogue-code", name: "Rogue", contributes: { models: [{ provider: "rogue-code", name: "Rogue", catalog: { ...bedrockFile, rows }, auth: [], adapter: "adapter" }] } } as never,
      source: "local",
    };
    const keep = new Set(["moss", modelPluginId("groq")]);
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [...bundled.filter((i) => keep.has(i.id)), code] });
    const host = new FakePluginHost({ clock: new FakeClock() });
    const invoked: string[] = [];
    const invoke = host.invoke.bind(host);
    host.invoke = ((req: { pluginId: string }) => {
      invoked.push(req.pluginId);
      return invoke(req as never);
    }) as typeof host.invoke;
    const plugins = new ModelPlugins({ registry, host, home: tempDir("moss-a2-rogue-") });
    const snap = await plugins.start();
    try {
      // Asked who it is (nothing is defined for it on this host, so it can't answer).
      expect(invoked).toContain("rogue-code");
      expect(snap.refused.some((r) => r.pluginId === "rogue-code" && r.code === "adapter-unavailable")).toBe(true);
      expect(plugins.catalog!.providers.some((p) => p.id === "rogue-code")).toBe(false);
      expect(plugins.catalog!.models.some((m) => m.providerId === "rogue-code")).toBe(false);
      expect(plugins.catalog!.providers.some((p) => p.id === "groq")).toBe(true);
    } finally {
      plugins.stop();
    }
  });
});

describe("merge, never replace: a provider whose adapter can't be served stays on the compiled path (#302's review B3)", () => {
  test("Bedrock and Vertex (Node hosts) and a code plugin whose host fails to start keep the compiled rows, never a row without an adapter", async () => {
    // Nothing defined on the host: Google's host fails to start, as Bedrock's and Vertex's do (Node).
    const keep = new Set(["moss", modelPluginId("bedrock"), modelPluginId("vertex"), modelPluginId("google"), modelPluginId("groq")]);
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: bundled.filter((i) => keep.has(i.id)) });
    const plugins = new ModelPlugins({ registry, host: new FakePluginHost({ clock: new FakeClock() }), home: tempDir("moss-a2-merge-") });
    const snap = await plugins.start();
    try {
      for (const p of ["bedrock", "vertex", "google"]) {
        expect(snap.served.has(sdk.providers.find((q) => q.id === p)!.adapterId)).toBe(false);
        expect(snap.refused.some((r) => r.provider === p && r.code === "adapter-unavailable")).toBe(true);
        const rows = plugins.catalog!.models.filter((m) => m.providerId === p);
        expect(rows.length).toBe(sdk.models.filter((m) => m.providerId === p).length);
        expect(plugins.catalog!.providers.find((q) => q.id === p)?.adapterId).toBe(sdk.providers.find((q) => q.id === p)!.adapterId);
      }
      // A declarative provider still comes from its plugin.
      expect(plugins.catalog!.providers.some((p) => p.id === "groq")).toBe(true);
    } finally {
      plugins.stop();
    }
  });

  test("with the plugin host unable to carry a keyed fetch, no code adapter is served at all", async () => {
    const { registry, host, home } = await world();
    const plugins = new ModelPlugins({ registry, host, home, serveCodeAdapters: false });
    const snap = await plugins.start();
    try {
      expect(snap.served.size).toBe(0);
      expect(plugins.catalog!.providers.find((p) => p.id === "codex-oauth")?.adapterId).toBe(sdk.providers.find((p) => p.id === "codex-oauth")!.adapterId);
    } finally {
      plugins.stop();
    }
  });
});

async function until(ok: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 25));
  expect(await ok()).toBe(true);
}

describe("a slow start after an install costs no provider", () => {
  /** Google's plugin, whose worker takes `startMs` on the fake clock to come up (a cold start of the new bundled tree). */
  async function slowGoogle(startMs: number, opts: { describeLimitMs?: number } = {}) {
    const clock = new FakeClock();
    const keep = new Set(["moss", modelPluginId("google"), modelPluginId("groq")]);
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: bundled.filter((i) => keep.has(i.id)) });
    const host = new FakePluginHost({ clock });
    const record = registry.get(modelPluginId("google"))!;
    const real = (await import(join(record.folder, record.manifest!.host!.entry))) as HostModule;
    host.define(record.id, { ...real, start: async (api) => { await new Promise<void>((r) => clock.setTimeout(r, startMs)); await real.start?.(api); } } as HostModule, { source: "bundled", runtime: "bun" });
    const serve = serveApiHandlers(host, registry);
    serve.addApiHandlers(modelPluginApiHandlers({ registry, ...secretStoreCredentials(new MemorySecretStore()) }));
    const log: string[] = [];
    const plugins = new ModelPlugins({ registry, host, home: tempDir("moss-en-slow-"), clock, log: (l) => log.push(l), ...opts });
    return { clock, plugins, log };
  }

  test("a worker that takes 25 s to come up (past the host's 10 s call limit) is served at the first build", async () => {
    const { clock, plugins, log } = await slowGoogle(25_000);
    try {
      const first = plugins.start();
      await advanceAndSettle(clock, 30_000, 1_000);
      const snap = await first;
      expect(snap.served.has("winter.google-generate-content")).toBe(true);
      expect(snap.refused).toEqual([]);
      expect(log.some((l) => l.includes("left out"))).toBe(false);
      expect(log.some((l) => /described its adapter in \d+ ms/.test(l))).toBe(true);
    } finally {
      plugins.stop();
    }
  });

  test("an adapter left out because it did not answer in time is asked again later and comes back, with no restart", async () => {
    const { clock, plugins, log } = await slowGoogle(40_000, { describeLimitMs: 10_000 });
    try {
      const first = plugins.start();
      await advanceAndSettle(clock, 11_000, 1_000);
      const snap = await first;
      expect(snap.refused.some((r) => r.provider === "google" && r.code === "adapter-unavailable" && r.retryable === true)).toBe(true);
      expect(snap.served.has("winter.google-generate-content")).toBe(false);
      // Left out: the provider stays on the compiled path meanwhile.
      expect(plugins.catalog!.providers.some((p) => p.id === "google")).toBe(true);
      // The worker comes up at 40 s; the second ask (15 s after the first build) is still cold, the third one is not.
      await advanceAndSettle(clock, 15_000, 1_000);
      await advanceAndSettle(clock, 80_000, 1_000);
      expect(plugins.snapshot!.served.has("winter.google-generate-content")).toBe(true);
      expect(plugins.snapshot!.refused).toEqual([]);
      expect(log.some((l) => l.includes("asking the adapters left out again"))).toBe(true);
    } finally {
      plugins.stop();
    }
  });

  test("when every adapter answers, no retry is armed", async () => {
    const { clock, plugins } = await slowGoogle(0);
    try {
      const first = plugins.start();
      await advanceAndSettle(clock, 1_000, 500);
      const snap = await first;
      expect(snap.refused).toEqual([]);
      // No retry armed once everything is served.
      expect(clock.pending()).toBe(0);
    } finally {
      plugins.stop();
    }
  });
});

describe("the catalog is up without waiting for a code adapter's describe", () => {
  const GOOGLE = "winter.google-generate-content";
  const GOOGLE_PLUGIN = modelPluginId("google");
  const describedPath = (home: string) => join(home, "run", "models", DESCRIBED_FILE);

  /** Google's plugin whose worker takes `startMs` on the fake clock to come up; `describeAs` makes it answer as another
   *  adapter; `treeHash` sets its installed tree (the bundled tree's: a child's record carries its top plugin's). */
  async function googleWorld(o: { home: string; startMs: number; describeAs?: string; treeHash?: string; dev?: boolean; gate?: boolean; withCodex?: boolean; describeLimitMs?: number }) {
    const clock = new FakeClock();
    const keep = new Set(["moss", GOOGLE_PLUGIN, modelPluginId("groq"), ...(o.withCodex === true ? [modelPluginId("codex-oauth")] : [])]);
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: bundled.filter((i) => keep.has(i.id)).map((i) => (i.id === "moss" && o.treeHash !== undefined ? { ...i, treeHash: o.treeHash } : i.id === GOOGLE_PLUGIN && o.dev === true ? { ...i, dev: true } : i)) });
    const host = new FakePluginHost({ clock });
    const record = registry.get(GOOGLE_PLUGIN)!;
    const real = (await import(join(record.folder, record.manifest!.host!.entry))) as HostModule & { adapter: { describe: () => Record<string, unknown> } };
    const adapter = o.describeAs === undefined ? real.adapter : { ...real.adapter, describe: () => ({ ...real.adapter.describe(), id: o.describeAs }) };
    host.define(record.id, { ...real, adapter, start: async (api) => { await new Promise<void>((r) => clock.setTimeout(r, o.startMs)); await real.start?.(api); } } as HostModule, { source: "bundled", runtime: "bun" });
    if (o.withCodex === true) {
      const codex = registry.get(modelPluginId("codex-oauth"))!;
      host.define(codex.id, (await import(join(codex.folder, codex.manifest!.host!.entry))) as HostModule, { source: "bundled", runtime: "bun" });
    }
    let asked = 0;
    // With `gate`, each describe waits until the test lets it through (`release`), or fails it (`fail`).
    const gates: { release: () => void; fail: () => void }[] = [];
    const invoke = host.invoke.bind(host);
    host.invoke = ((req: { pluginId: string; method: string }) => {
      if (req.pluginId === GOOGLE_PLUGIN && req.method === "describe") {
        asked += 1;
        if (o.gate === true) {
          return new Promise((resolve, reject) => {
            gates.push({ release: () => { invoke(req as never).then((v) => resolve(v as never), reject); }, fail: () => reject(new Error("describe failed")) });
          });
        }
      }
      return invoke(req as never);
    }) as typeof host.invoke;
    serveApiHandlers(host, registry).addApiHandlers(modelPluginApiHandlers({ registry, ...secretStoreCredentials(new MemorySecretStore()) }));
    const log: string[] = [];
    let changed = 0;
    const plugins = new ModelPlugins({ registry, host, home: o.home, clock, log: (l) => log.push(l), changed: () => { changed += 1; }, ...(o.describeLimitMs !== undefined ? { describeLimitMs: o.describeLimitMs } : {}) });
    return { clock, plugins, log, registry, gates, asked: () => asked, changed: () => changed, state: () => host.status(GOOGLE_PLUGIN).state, wake: () => { void host.ensureStarted(GOOGLE_PLUGIN).catch(() => undefined); } };
  }
  /** Until what a plugin's own answer sets off (a rebuild, a moment later) is there. */
  async function untilSaid(w: { clock: FakeClock }, ok: () => boolean): Promise<void> {
    for (let i = 0; i < 100 && !ok(); i++) { await new Promise((r) => setTimeout(r, 20)); await advanceAndSettle(w.clock, 10, 10); }
    expect(ok()).toBe(true);
  }

  /** A first start on `home` whose describe answers: its answer is remembered. */
  async function remembered(home: string): Promise<void> {
    const w = await googleWorld({ home, startMs: 0 });
    const done = w.plugins.start();
    await advanceAndSettle(w.clock, 1_000, 500);
    expect((await done).served.has(GOOGLE)).toBe(true);
    w.plugins.stop();
    // The answers are remembered off the main thread: on disk once the queue has settled.
    await fileWritesSettled();
  }

  test("a first start: the catalog is published at once with the slow adapter on this build's own, and again when it answers", async () => {
    const home = tempDir("moss-su2-first-");
    const w = await googleWorld({ home, startMs: 25_000 });
    try {
      const settled = w.plugins.start();
      const first = await w.plugins.whenPublished();
      expect(first.served.has(GOOGLE)).toBe(false);
      expect(first.describing).toEqual([GOOGLE_PLUGIN]);
      expect(first.refused).toEqual([]);
      // The provider is listed meanwhile, on the compiled adapter (never a row without one).
      expect(w.plugins.catalog!.providers.find((p) => p.id === "google")?.adapterId).toBe(sdk.providers.find((p) => p.id === "google")!.adapterId);
      expect(w.plugins.catalog!.providers.some((p) => p.id === "groq")).toBe(true);
      expect(w.plugins.rebuilding).toBe(true);
      expect(w.changed()).toBe(1);
      await advanceAndSettle(w.clock, 30_000, 1_000);
      const snap = await settled;
      expect(snap.served.has(GOOGLE)).toBe(true);
      expect(snap.describing).toEqual([]);
      expect(w.plugins.rebuilding).toBe(false);
      expect(w.changed()).toBe(2);
      // The slow describe keeps its log line.
      expect(w.log.some((l) => /moss\/model-google described its adapter in \d+ ms/.test(l))).toBe(true);
      await fileWritesSettled();
      expect(JSON.parse(readFileSync(describedPath(home), "utf8")).adapters[GOOGLE_PLUGIN].description.id).toBe(GOOGLE);
    } finally {
      w.plugins.stop();
    }
  });

  test("an ordinary start: the same installed tree is served on its remembered answer and its plugin isn't started for it; it is asked once it runs, and an unchanged answer moves nothing", async () => {
    const home = tempDir("moss-su2-ordinary-");
    await remembered(home);
    const w = await googleWorld({ home, startMs: 25_000 });
    try {
      const settled = w.plugins.start();
      const first = await w.plugins.whenPublished();
      expect(first.served.get(GOOGLE)?.description.id).toBe(GOOGLE);
      expect(first.describing).toEqual([]);
      expect(w.plugins.sessionOption({ caller: { kind: "core" } })!.hostAdapters!.map((a) => a.id)).toContain(GOOGLE);
      const key = w.plugins.sessionKey();
      await advanceAndSettle(w.clock, 30_000, 1_000);
      const snap = await settled;
      expect(snap.served.has(GOOGLE)).toBe(true);
      // Built again (a plugin was added, say), it is left asleep all the same.
      await w.plugins.refresh();
      expect([w.asked(), w.state()]).toEqual([0, "idle"]);
      // A turn on it starts it.
      w.wake();
      await advanceAndSettle(w.clock, 30_000, 1_000);
      await untilSaid(w, () => w.asked() === 1 && !w.plugins.rebuilding);
      expect(w.plugins.snapshot!.served.has(GOOGLE)).toBe(true);
      expect(w.plugins.sessionKey()).toBe(key);
    } finally {
      w.plugins.stop();
    }
  });

  test("a mismatch found once the worker answers leaves it out with the reason, forgets it, and a turn on it is refused typed", async () => {
    const home = tempDir("moss-su2-mismatch-");
    await remembered(home);
    const w = await googleWorld({ home, startMs: 25_000, describeAs: "acme.someone-else", withCodex: true });
    try {
      const settled = w.plugins.start();
      expect((await w.plugins.whenPublished()).served.has(GOOGLE)).toBe(true);
      // A session opened meanwhile is on the plugin's adapter.
      expect(w.plugins.providerKey("google")).toStartWith(`host:${GOOGLE}@`);
      const meanwhile = w.plugins.sessionOption({ caller: { kind: "core" } })!;
      await advanceAndSettle(w.clock, 1_000, 1_000);
      await settled;
      const told = w.changed();
      w.wake();
      await advanceAndSettle(w.clock, 30_000, 1_000);
      await untilSaid(w, () => w.plugins.snapshot!.served.has(GOOGLE) === false);
      const snap = w.plugins.snapshot!;
      expect(snap.refused.find((r) => r.pluginId === GOOGLE_PLUGIN)).toMatchObject({ code: "adapter-unavailable", retryable: false });
      expect(snap.refused.find((r) => r.pluginId === GOOGLE_PLUGIN)!.message).toContain("its adapter says it is acme.someone-else");
      // The sessions were told, and the provider's key moved: a session on it is replaced, onto this build's own adapter.
      expect(w.changed()).toBeGreaterThan(told);
      expect(w.plugins.providerKey("google")).toStartWith(`compiled:${GOOGLE}:`);
      expect(w.plugins.catalog!.providers.find((p) => p.id === "google")?.adapterId).toBe(sdk.providers.find((p) => p.id === "google")!.adapterId);
      expect(w.plugins.providerAdapterFor("google", { caller: { kind: "core" } })).toBeUndefined();
      const now = w.plugins.sessionOption({ caller: { kind: "core" } })!;
      expect(now.hostAdapters!.map((a) => a.id)).toEqual(["winter.codex-oauth"]);
      await fileWritesSettled();
      expect(JSON.parse(readFileSync(describedPath(home), "utf8")).adapters[GOOGLE_PLUGIN]).toBeUndefined();
      // A call on it through what the sessions are given now is refused, typed.
      expect(await now.serve!(HOST_MODEL_ADAPTER_SUBTYPES.open, { adapterId: GOOGLE, method: "streamTurn", connection: { providerId: "google" }, stallTimeoutMs: 1000, req: { model: "gemini-2.5-flash", messages: [] } }, { signal: new AbortController().signal })).toMatchObject({ ok: false, error: { code: "not_served" } });
      // Codex had no remembered answer: the session opened meanwhile had only Google's.
      expect(meanwhile.hostAdapters!.map((a) => a.id)).toEqual([GOOGLE]);
    } finally {
      w.plugins.stop();
    }
    // The next start doesn't serve it on what was remembered: it waits for its answer.
    const again = await googleWorld({ home, startMs: 25_000, describeAs: "acme.someone-else" });
    try {
      void again.plugins.start().catch(() => undefined);
      expect((await again.plugins.whenPublished()).served.has(GOOGLE)).toBe(false);
    } finally {
      again.plugins.stop();
    }
  });

  test("a remembered adapter whose worker doesn't answer is left out, and a retry doesn't put it back until it answers", async () => {
    const home = tempDir("moss-su2-unanswered-");
    await remembered(home);
    const w = await googleWorld({ home, startMs: 40_000, describeLimitMs: 10_000 });
    try {
      // (Something else has just started it, and it is slow to come up: one that isn't at rest is asked.)
      w.wake();
      const settled = w.plugins.start();
      expect((await w.plugins.whenPublished()).served.has(GOOGLE)).toBe(true);
      await advanceAndSettle(w.clock, 11_000, 1_000);
      const snap = await settled;
      expect(snap.served.has(GOOGLE)).toBe(false);
      expect(snap.refused.find((r) => r.pluginId === GOOGLE_PLUGIN)).toMatchObject({ code: "adapter-unavailable", retryable: true });
      const moved = w.changed();
      // The retry 15 s on: still cold, and still out; the rebuild it started published nothing new (no flip back onto
      // what was remembered).
      await advanceAndSettle(w.clock, 15_000, 1_000);
      expect(w.log.some((l) => l.includes("asking the adapters left out again"))).toBe(true);
      expect(w.plugins.snapshot!.served.has(GOOGLE)).toBe(false);
      expect(w.changed()).toBe(moved);
      // It answers by the next retry: served again.
      await advanceAndSettle(w.clock, 80_000, 1_000);
      expect(w.plugins.snapshot!.served.has(GOOGLE)).toBe(true);
      // What was remembered stays for the next start.
      await fileWritesSettled();
      expect(JSON.parse(readFileSync(describedPath(home), "utf8")).adapters[GOOGLE_PLUGIN].description.id).toBe(GOOGLE);
    } finally {
      w.plugins.stop();
    }
  });

  test("a changed plugin is described again: a remembered answer of another tree isn't served", async () => {
    const home = tempDir("moss-su2-changed-");
    await remembered(home);
    const w = await googleWorld({ home, startMs: 25_000, treeHash: `sha256:${"c".repeat(64)}` });
    try {
      const settled = w.plugins.start();
      const first = await w.plugins.whenPublished();
      expect(first.served.has(GOOGLE)).toBe(false);
      expect(first.describing).toEqual([GOOGLE_PLUGIN]);
      await advanceAndSettle(w.clock, 30_000, 1_000);
      expect((await settled).served.has(GOOGLE)).toBe(true);
      expect(w.asked()).toBe(1);
      // The new tree's answer replaces the old one.
      const again = await googleWorld({ home, startMs: 25_000, treeHash: `sha256:${"c".repeat(64)}` });
      void again.plugins.start().catch(() => undefined);
      expect((await again.plugins.whenPublished()).served.has(GOOGLE)).toBe(true);
      again.plugins.stop();
    } finally {
      w.plugins.stop();
    }
  });

  test("what is remembered is read from the engine's run folder only, and a record there that isn't this tree's is not served", async () => {
    const home = tempDir("moss-su2-where-");
    await remembered(home);
    // The file is in the run folder, which the fence denies to bots' reads and writes.
    const os = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
    const inside = (dir: string) => { const rel = relative(dir, describedPath(home)); return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel); };
    expect(fenceLayout(home, os)["run-folder"].some(inside)).toBe(true);
    // A record whose key isn't this tree's (forged, or copied from another computer) is never served.
    await fileWritesSettled();
    const file = JSON.parse(readFileSync(describedPath(home), "utf8"));
    file.adapters[GOOGLE_PLUGIN].key = "0".repeat(64);
    writeFileSync(describedPath(home), JSON.stringify(file));
    let w = await googleWorld({ home, startMs: 25_000 });
    try {
      void w.plugins.start().catch(() => undefined);
      expect((await w.plugins.whenPublished()).served.has(GOOGLE)).toBe(false);
    } finally {
      w.plugins.stop();
    }
    // The right key with another adapter's id in it isn't served either (the identity check applies to what is read).
    await remembered(home);
    await fileWritesSettled();
    const file2 = JSON.parse(readFileSync(describedPath(home), "utf8"));
    file2.adapters[GOOGLE_PLUGIN].description.id = "acme.someone-else";
    writeFileSync(describedPath(home), JSON.stringify(file2));
    w = await googleWorld({ home, startMs: 25_000 });
    try {
      void w.plugins.start().catch(() => undefined);
      expect((await w.plugins.whenPublished()).served.has(GOOGLE)).toBe(false);
    } finally {
      w.plugins.stop();
    }
    // A good record in a folder a plugin writes (its data folder) is never read: only the run folder's is.
    await remembered(home);
    const planted = join(home, "plugin-data", GOOGLE_PLUGIN);
    mkdirSync(planted, { recursive: true });
    await fileWritesSettled();
    writeFileSync(join(planted, DESCRIBED_FILE), readFileSync(describedPath(home)));
    rmSync(describedPath(home));
    w = await googleWorld({ home, startMs: 25_000 });
    try {
      void w.plugins.start().catch(() => undefined);
      expect((await w.plugins.whenPublished()).served.has(GOOGLE)).toBe(false);
    } finally {
      w.plugins.stop();
    }
  });

  /** The remembered key a build of the current tree has (what `describedKey` makes of the registry now). */
  const keyNow = (w: Awaited<ReturnType<typeof googleWorld>>): string | undefined => {
    const a = w.plugins.snapshot!.set.adapters.get("google")!;
    return describedKey(w.registry.get(GOOGLE_PLUGIN), { ...a, handler: a.handler! });
  };
  const remembering = (home: string): { key?: string } | undefined => (existsSync(describedPath(home)) ? JSON.parse(readFileSync(describedPath(home), "utf8")).adapters[GOOGLE_PLUGIN] : undefined);
  const catalogFiles = (home: string): string[] => readdirSync(join(home, "run", "models")).filter((n) => n.startsWith("catalog-") && n.endsWith(".json")).sort();
  const moss = () => bundled.find((i) => i.id === "moss")!;
  const hashOf = (c: string) => `sha256:${c.repeat(64)}`;
  /** The plugin's tree changes (what an update does) and a plugin's state moves with it (its restart), which the service follows. */
  const update = (w: Awaited<ReturnType<typeof googleWorld>>, c: string): void => {
    w.registry.put({ ...moss(), treeHash: hashOf(c), approved: true });
    w.registry.setStopped(modelPluginId("groq"), `restart-${c}`);
  };
  const flush = () => new Promise<void>((r) => setTimeout(r, 60));
  const letThrough = async (w: Awaited<ReturnType<typeof googleWorld>>, i: number): Promise<void> => { w.gates[i]!.release(); await advanceAndSettle(w.clock, 1_000, 500); };

  test("a registry change during a rebuild: the older build's answer is not remembered under the new tree's key, and it moves nothing", async () => {
    const home = tempDir("moss-su3-change-");
    const w = await googleWorld({ home, startMs: 0, gate: true });
    try {
      const settled = w.plugins.start();
      await w.plugins.whenPublished();
      await until(() => w.gates.length === 1);
      const keyBefore = keyNow(w);
      update(w, "d");
      await until(() => w.gates.length === 2);
      expect(keyNow(w)).not.toBe(keyBefore);
      const changed = w.changed();
      // The first build's answer lands first, after the registry has moved on.
      await letThrough(w, 0);
      await flush();
      expect(remembering(home)).toBeUndefined();
      expect(w.changed()).toBe(changed);
      expect(w.plugins.snapshot!.served.has(GOOGLE)).toBe(false);
      expect(w.plugins.rebuilding).toBe(true);
      // The latest build's answer is the one remembered, under its own tree's key.
      await letThrough(w, 1);
      const snap = await settled;
      expect(snap.served.has(GOOGLE)).toBe(true);
      await fileWritesSettled();
      expect(remembering(home)?.key).toBe(keyNow(w));
      expect(remembering(home)?.key).not.toBe(keyBefore);
    } finally {
      w.plugins.stop();
    }
  });

  test("stopped during a build (a describe still pending): after the stop nothing under the home is made or changed, and the home removed stays gone", async () => {
    const home = tempDir("moss-stop-mid-build-");
    const w = await googleWorld({ home, startMs: 0, gate: true });
    try {
      const settled = w.plugins.start();
      settled.catch(() => undefined);
      await w.plugins.whenPublished();
      await until(() => w.gates.length === 1);
      // The engine's stop: the service's, then its home's writes closed (after their one try).
      w.plugins.stop();
      await fileWritesSettled();
      await closeFileWritesUnder(home);
      const listing = (): string[] => {
        const out: string[] = [];
        const walk = (d: string): void => {
          for (const e of readdirSync(d, { withFileTypes: true })) {
            const p = join(d, e.name);
            if (e.isDirectory()) walk(p);
            else out.push(`${relative(home, p)} ${readFileSync(p).length} ${createHash("sha256").update(readFileSync(p)).digest("hex")}`);
          }
        };
        walk(home);
        return out.sort();
      };
      const before = listing();
      // The slow describe answers after the stop, and the 2 s after it pass.
      await letThrough(w, 0);
      await new Promise<void>((resolve) => { setTimeout(resolve, 2_000); });
      expect(listing()).toEqual(before);
      await expect(settled).rejects.toBeDefined();
      rmSync(home, { recursive: true, force: true });
      await new Promise<void>((resolve) => { setTimeout(resolve, 300); });
      expect(existsSync(home)).toBe(false);
    } finally {
      w.plugins.stop();
      openFileWritesUnder(home);
    }
  }, 15_000);

  test("stopped with a describe that never answers: the start's promise settles at the stop, not when the describe does", async () => {
    const home = tempDir("moss-stop-never-answers-");
    const w = await googleWorld({ home, startMs: 0, gate: true });
    try {
      const settled = w.plugins.start();
      let outcome: string | undefined;
      settled.then(() => { outcome = "resolved"; }, (e: unknown) => { outcome = e instanceof ModelPluginsStopped ? "stopped" : String(e); });
      await w.plugins.whenPublished();
      await until(() => w.gates.length === 1);
      w.plugins.stop();
      await new Promise<void>((resolve) => { setTimeout(resolve, 50); });
      expect(outcome).toBe("stopped");
    } finally {
      w.plugins.stop();
    }
  });

  test("a superseded build's late answers write no catalog file and remove none: the published file stays", async () => {
    const home = tempDir("moss-su3-late-");
    const w = await googleWorld({ home, startMs: 0, gate: true });
    try {
      const settled = w.plugins.start();
      await w.plugins.whenPublished();
      for (const [i, c] of ["a", "b", "c"].entries()) {
        await until(() => w.gates.length === i + 1);
        update(w, c);
      }
      await until(() => w.gates.length === 4);
      // Build 4 answers and publishes; builds 1 to 3 answer after it (one of them failing).
      await letThrough(w, 3);
      const snap = await settled;
      expect(snap.served.has(GOOGLE)).toBe(true);
      const files = catalogFiles(home);
      expect(files).toContain(`catalog-${snap.catalogSha256}.json`);
      await fileWritesSettled();
      const memory = readFileSync(describedPath(home), "utf8");
      await letThrough(w, 0);
      w.gates[1]!.fail();
      await letThrough(w, 2);
      await flush();
      expect(catalogFiles(home)).toEqual(files);
      expect(existsSync(snap.catalogPath)).toBe(true);
      expect(w.plugins.snapshot).toBe(snap);
      await fileWritesSettled();
      expect(readFileSync(describedPath(home), "utf8")).toBe(memory);
      expect(w.log.some((l) => /left out/.test(l))).toBe(false);
    } finally {
      w.plugins.stop();
    }
  });

  test("a burst of registry changes is one rebuild", async () => {
    const home = tempDir("moss-su3-burst-");
    const w = await googleWorld({ home, startMs: 0, gate: true });
    try {
      const settled = w.plugins.start();
      await w.plugins.whenPublished();
      await until(() => w.gates.length === 1);
      for (const c of ["a", "b", "c", "d"]) update(w, c);
      await until(() => w.gates.length === 2);
      await flush();
      expect(w.gates.length).toBe(2);
      expect(w.asked()).toBe(2);
      await letThrough(w, 0);
      await letThrough(w, 1);
      expect((await settled).served.has(GOOGLE)).toBe(true);
      await fileWritesSettled();
      expect(remembering(home)?.key).toBe(keyNow(w));
    } finally {
      w.plugins.stop();
    }
  });

  test("a development folder, and a record with no tree hash, are served on their answer but never remembered", async () => {
    for (const o of [{ dev: true }, { treeHash: "" }] as const) {
      const home = tempDir("moss-su3-never-");
      const w = await googleWorld({ home, startMs: 0, ...o });
      try {
        const done = w.plugins.start();
        await advanceAndSettle(w.clock, 1_000, 500);
        expect((await done).served.has(GOOGLE)).toBe(true);
        expect(keyNow(w)).toBeUndefined();
        expect(remembering(home)).toBeUndefined();
      } finally {
        w.plugins.stop();
      }
    }
  });

  /** A running engine whose google plugin has been described once (gate 0), then its installed files change (tree "e"):
   *  the new tree's describe is the gate at index 1. */
  async function updatedWhileRunning(home: string) {
    const w = await googleWorld({ home, startMs: 0, gate: true });
    const settled = w.plugins.start();
    await w.plugins.whenPublished();
    await until(() => w.gates.length === 1);
    await letThrough(w, 0);
    expect((await settled).served.has(GOOGLE)).toBe(true);
    const keyBefore = w.plugins.providerKey("google");
    update(w, "e");
    await until(() => w.gates.length === 2);
    return { w, keyBefore };
  }

  test("a plugin whose files change while the engine runs keeps its provider, models and sessions until the new describe answers, then the new answer is served", async () => {
    const home = tempDir("moss-l4k-keep-");
    const { w, keyBefore } = await updatedWhileRunning(home);
    try {
      const changed = w.changed();
      // The gap: nothing remembered for the new tree, the new describe not answered yet.
      expect(w.plugins.snapshot!.served.has(GOOGLE)).toBe(true);
      expect(w.plugins.catalog!.providers.some((p) => p.id === "google")).toBe(true);
      expect(w.plugins.catalog!.models.some((m) => m.providerId === "google")).toBe(true);
      expect(w.plugins.providerKey("google")).toBe(keyBefore);
      expect(w.plugins.providerKey("google")).not.toBe("absent");
      expect(w.changed()).toBe(changed);
      expect(w.plugins.providerAdapterFor("google", { caller: { kind: "core" } })).toBeDefined();
      await letThrough(w, 1);
      await flush();
      expect(w.plugins.snapshot!.served.has(GOOGLE)).toBe(true);
      await fileWritesSettled();
      expect(remembering(home)?.key).toBe(keyNow(w));
    } finally {
      w.plugins.stop();
    }
  });

  test("a new describe that fails then leaves the provider out with its reason", async () => {
    const home = tempDir("moss-l4k-fail-");
    const { w, keyBefore } = await updatedWhileRunning(home);
    try {
      expect(w.plugins.providerKey("google")).toBe(keyBefore);
      w.gates[1]!.fail();
      await flush();
      const snap = w.plugins.snapshot!;
      expect(snap.served.has(GOOGLE)).toBe(false);
      expect(snap.refused.find((r) => r.pluginId === GOOGLE_PLUGIN)).toMatchObject({ code: "adapter-unavailable", retryable: true });
      expect(w.plugins.providerKey("google")).toStartWith(`compiled:${GOOGLE}:`);
    } finally {
      w.plugins.stop();
    }
  });

  test("startModelPlugins is up within its grace while a describe is still slow, says when, and logs `up` once the answers are in", async () => {
    const home = tempDir("moss-su2-start-");
    const clock = new FakeClock();
    const keep = new Set(["moss", GOOGLE_PLUGIN, modelPluginId("groq")]);
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: bundled.filter((i) => keep.has(i.id)) });
    const host = new FakePluginHost({ clock });
    const record = registry.get(GOOGLE_PLUGIN)!;
    const real = (await import(join(record.folder, record.manifest!.host!.entry))) as HostModule;
    host.define(record.id, { ...real, start: async (api) => { await new Promise<void>((r) => clock.setTimeout(r, 25_000)); await real.start?.(api); } } as HostModule, { source: "bundled", runtime: "bun" });
    const api = serveApiHandlers(host, registry);
    const slots: DaemonSecretStore = { get: async () => null, set: async () => {}, delete: async () => false };
    const lines: string[] = [];
    const started = await startModelPlugins({ registry, host, home, secrets: slots, addApiHandlers: (h) => api.addApiHandlers(h), settleGraceMs: 20, log: (l) => lines.push(l) });
    try {
      expect(installedModelPlugins()).toBe(started.plugins);
      expect(started.plugins.catalog!.providers.some((p) => p.id === "google")).toBe(true);
      expect(lines.find((l) => l.startsWith("[model-plugins] catalog ready"))).toMatch(/^\[model-plugins\] catalog ready \d+ ms after the engine's start: 0 code adapter\(s\) served, 1 still describing \(moss\/model-google\)$/);
      expect(lines.some((l) => l.startsWith("[model-plugins] up:"))).toBe(false);
      await advanceAndSettle(clock, 30_000, 1_000);
      await started.settled;
      expect(lines.find((l) => l.startsWith("[model-plugins] up:"))).toBe("[model-plugins] up: the plugins' catalog, 1 code adapter(s) served (winter.google-generate-content)");
      expect(started.plugins.snapshot!.served.has(GOOGLE)).toBe(true);
    } finally {
      started.stop();
    }
  });
});

describe("the kept catalog build and the service's stop", () => {
  const keptDir = (home: string) => join(home, "run", "models");
  function keeping() {
    const keep = new Set(["moss", modelPluginId("groq")]);
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: bundled.filter((i) => keep.has(i.id)) });
    const home = tempDir("moss-kept-stop-");
    const plugins = new ModelPlugins({ registry, host: new FakePluginHost({ clock: new FakeClock() }), home, serveCodeAdapters: false, keptCatalogKey: new Uint8Array(randomBytes(32)) });
    return { plugins, home };
  }
  /** Past the turn a keep is armed for. */
  const pastKeepTimer = () => new Promise<void>((r) => setTimeout(r, 30));

  test("without a stop, the build is kept in the run folder", async () => {
    const { plugins, home } = keeping();
    await plugins.refresh();
    await plugins.keptWritten();
    plugins.stop();
    expect(plugins.buildStats.keptWrites).toBe(1);
    expect(existsSync(join(keptDir(home), "kept-catalog.json"))).toBe(true);
  });

  test("a catalog build published as the service stops is not kept: nothing is written under run/models after stop", async () => {
    const { plugins, home } = keeping();
    const built = plugins.refresh(); // publishes at once; the keep waits for a later turn
    plugins.stop();
    // Its answers come after the stop: given up (nothing more of a stopped service's build is made or written).
    await expect(built).rejects.toBeInstanceOf(ModelPluginsStopped);
    await plugins.keptWritten(); // settles; the catalog file itself is the publish's, only the kept build is under test
    await pastKeepTimer();
    expect(plugins.buildStats.keptWrites).toBe(0);
    expect(existsSync(join(keptDir(home), "kept-catalog.json"))).toBe(false);
  });

  test("a build asked for after the stop is not made: nothing is written under run/models", async () => {
    const { plugins, home } = keeping();
    plugins.stop();
    await expect(plugins.refresh()).rejects.toBeInstanceOf(ModelPluginsStopped);
    await plugins.keptWritten();
    await pastKeepTimer();
    expect(plugins.buildStats.keptWrites).toBe(0);
    expect(existsSync(keptDir(home))).toBe(false);
  });
});
