// A-M2's done-when: conformance for every model plugin, against recorded fakes (no network, no real key).
//
// * DECLARATIVE (212): each runs on the generic adapter its endpoint names, as a session's registry built from the
//   plugins resolves it: one turn per plugin against its protocol's loopback fake, at the endpoint path it declares,
//   with the key in the header its manifest's placement says (or none for a local runner).
// * CODE (7): the conformance kit's model adapter cases (`runModelAdapterConformance`) on each plugin's own adapter:
//   it speaks interface 1, reads only its context, sends every request through the keyed fetch, never sets a
//   credential header itself, and stops on an abort. Bedrock, Vertex and Claude on Google Cloud sign, so they run in a real process of their
//   own from their `host/process.ts`, reading their secret there; the kit then checks the host side made no request.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { GENERIC_ADAPTER_IDS, catalogFromModelPlugins, loadCatalog, type ModelEntry, type WinterCatalog } from "@waifucave/clover-provider-catalog";
import { createGenericAdapters, createKeyedFetch, createRegistry, runWithProviderTransport, spawnModelAdapterProcess, type AdapterContext, type CredentialMaterial, type KeyPlacement, type ModelAdapter, type ProviderContext, type ProviderEvent } from "@waifucave/clover-provider-runtime";
import { MODEL_ADAPTER_CASES, formatConformanceReport, runModelAdapterConformance } from "@waifucave/clover-provider-conformance";
import { anthropicFake, azureFake, bedrockFake, codexFake, geminiFake, openaiChatFake, openaiResponsesFake, startFake, stalledResponse, vertexFake, type FakeServer, type RecordedRequest } from "@waifucave/clover-provider-conformance/fakes";
import { BUNDLED_CHILDREN_DIR, CODE_PLUGINS, modelPluginFolder, modelPluginId } from "../../../src/runtime-sdk/model-plugins/bundled";

const sdk = loadCatalog();
const KEY = "test-key-not-a-secret-conformance";
// All but the model MOSS runs itself (`local-model/`): the core's own, no plugin.
const declarative = sdk.providers.filter((p) => GENERIC_ADAPTER_IDS.has(p.adapterId) && p.id !== "local");

async function readPlugin(id: string): Promise<{ entry: ModelEntry; file: unknown }> {
  const dir = join(BUNDLED_CHILDREN_DIR, modelPluginFolder(id));
  const manifest = (await Bun.file(join(dir, "moss.json")).json()) as { contributes: { models: ModelEntry[] } };
  return { entry: manifest.contributes.models[0]!, file: await Bun.file(join(dir, "catalog.json")).json() };
}

/** Raw credential headers as the fake received them, per request. */
interface Seen {
  path: string;
  authorization: string | null;
  xApiKey: string | null;
}

/** One loopback fake for every generic protocol: it answers by the path's last segment, whatever the prefix. */
async function genericFake(seen: Seen[]): Promise<FakeServer> {
  return startFake({
    routes: [],
    fallback: (req, recorded: RecordedRequest) => {
      seen.push({ path: recorded.path, authorization: req.headers.get("authorization"), xApiKey: req.headers.get("x-api-key") });
      if (recorded.path.endsWith("/chat/completions")) return openaiChatFake.chatStream({ text: ["ok from ", "chat"], finishReason: "stop", usage: { prompt: 2, completion: 2 } });
      if (recorded.path.endsWith("/responses")) return openaiResponsesFake.responsesStream({ text: ["ok from ", "responses"] });
      if (recorded.path.endsWith("/messages")) return anthropicFake.anthropicTurnResponse({ blocks: [{ type: "text", chunks: ["ok from ", "messages"] }], stopReason: "end_turn" });
      return new Response(`no route for ${recorded.path}`, { status: 404 });
    },
  });
}

/**
 * A session's connection for a provider, by the agent SDK's own rule (`connectionFrom` in the runtime's
 * `provider/session-provider.ts`, not exported): a user's base URL wins; else an adapter that serves more than one
 * provider gets the catalog's `defaultEndpoints.api`, stamped reviewed; else the adapter's own default.
 */
function sessionConnection(catalog: WinterCatalog, provider: WinterCatalog["providers"][number], userBase: string | undefined): ProviderContext["connection"] {
  if (userBase !== undefined) return { providerId: provider.id, baseUrl: userBase, endpointOrigin: "user" };
  const shares = catalog.providers.filter((p) => p.adapterId === provider.adapterId).length > 1;
  const api = provider.defaultEndpoints["api"];
  if (!shares || api === undefined || api.length === 0) return { providerId: provider.id };
  return { providerId: provider.id, baseUrl: api, endpointOrigin: "reviewed", ...(provider.modelDiscovery === "local" ? { local: true } : {}) };
}

async function drainText(events: AsyncIterable<ProviderEvent>): Promise<string> {
  let out = "";
  for await (const e of events) {
    if (e.type === "error") throw new Error(`${e.error.code}: ${e.error.message}`);
    if (e.type === "text_delta") out += e.text;
  }
  return out;
}

describe("conformance: every declarative model plugin, on its generic adapter", () => {
  test(`all ${declarative.length}: each answers a turn at the endpoint a session's connection resolves, under its declared one, with the key where its manifest puts it (the one whose sign-in is the core's own is named)`, async () => {
    const seen: Seen[] = [];
    const fake = await genericFake(seen);
    try {
      const inputs = await Promise.all(declarative.map(async (p) => ({ pluginId: modelPluginId(p.id), ...(await readPlugin(p.id)) })));
      const built = catalogFromModelPlugins(inputs.map((i) => ({ pluginId: i.pluginId, entry: i.entry, catalog: i.file, trusted: true })), { families: sdk.families, catalogVersion: "conformance" });
      expect(built.refused).toEqual([]);
      const catalog: WinterCatalog = built.catalog;
      const registry = createRegistry(catalog);
      for (const a of createGenericAdapters(catalog)) registry.register(a);
      const failures: string[] = [];
      const coreSignIn: string[] = [];
      for (const { entry } of inputs) {
        const provider = catalog.providers.find((p) => p.id === entry.provider)!;
        const row = catalog.models.find((m) => m.providerId === provider.id && m.status !== "blocked" && (m.endpoints.includes("chat") || m.endpoints.includes("responses")));
        const resolved = registry.resolve(row !== undefined ? { model: row.key } : { model: `${provider.id}/conformance-probe`, provider: { providerId: provider.id, allowUnlisted: true } });
        if (!("adapter" in resolved)) {
          if (provider.risk.class === "blocked") continue; // a blocked provider resolves to nothing, by design
          failures.push(`${provider.id}: ${resolved.code}`);
          continue;
        }
        // The endpoint is the one a session's connection gets from the catalog (the review: never a base URL the test
        // builds itself). Only a per-tenant template, which has no endpoint until a user names one, gets its declared
        // template filled in, as a user's.
        const templated = /\$\{setting:/.test(entry.endpoint!.baseUrl);
        const declared = entry.endpoint!.baseUrl.replace(/\$\{setting:[^}]+\}/g, "tenant");
        const keyed = entry.auth.find((a) => a.method === "api-key");
        const material: CredentialMaterial | null = keyed === undefined ? null : { kind: "api-key", key: KEY };
        // Every hop the adapter sends is recorded as it sent it, then answered by the loopback fake.
        const sent: string[] = [];
        const transport = (url: string, init: RequestInit): Promise<Response> => {
          sent.push(url);
          const u = new URL(url);
          return fetch(`${fake.url}${u.pathname}${u.search}`, init);
        };
        const ctx: ProviderContext = {
          connection: sessionConnection(catalog, provider, templated ? declared : undefined),
          credentials: { get: async () => material, set: async () => {}, delete: async () => {} },
          authRef: material === null ? { kind: "none" } : { kind: "keychain", account: `${provider.id}:default` },
          stallTimeoutMs: 5000,
          log: () => {},
        };
        // A remote provider whose only sign-in is a flow the core runs (`custom`, no `auth` entry: uncloseai) has no
        // credential here, and the adapter refuses it without one, as a session would until the core signs it in.
        if (keyed === undefined && provider.modelDiscovery !== "local" && provider.authKinds.includes("custom")) {
          coreSignIn.push(provider.id);
          continue;
        }
        const before = seen.length;
        try {
          const text = await runWithProviderTransport(transport, () => drainText(resolved.adapter.streamTurn({ model: resolved.providerModelId, messages: [{ role: "user", content: "hi" }], maxOutputTokens: 64 }, ctx)));
          if (!text.startsWith("ok from")) failures.push(`${provider.id}: answered ${JSON.stringify(text)}`);
        } catch (err) {
          failures.push(`${provider.id}: ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
        const req = seen.slice(before).at(-1);
        if (req === undefined) {
          failures.push(`${provider.id}: no request reached the fake`);
          continue;
        }
        const target = sent.at(-1);
        const want = new URL(declared);
        if (target === undefined) failures.push(`${provider.id}: nothing went out through the transport`);
        else {
          const got = new URL(target);
          if (got.origin !== want.origin || !got.pathname.startsWith(want.pathname.replace(/\/$/, ""))) failures.push(`${provider.id}: sent to ${got.origin}${got.pathname}, not under its declared ${want.origin}${want.pathname}`);
          if (!templated && provider.defaultEndpoints["api"] !== entry.endpoint!.baseUrl) failures.push(`${provider.id}: the catalog's endpoint ${provider.defaultEndpoints["api"]} isn't the declared ${entry.endpoint!.baseUrl}`);
        }
        const placement = (keyed as { placement?: KeyPlacement } | undefined)?.placement;
        if (keyed === undefined) {
          if (req.authorization !== null || req.xApiKey !== null) failures.push(`${provider.id}: a key-less plugin's request carried a credential header`);
        } else if (placement?.header === "x-api-key") {
          if (req.xApiKey !== KEY || req.authorization !== null) failures.push(`${provider.id}: the key wasn't in x-api-key alone`);
        } else if (req.authorization !== `Bearer ${KEY}` || req.xApiKey !== null) {
          failures.push(`${provider.id}: the key wasn't Authorization: Bearer alone`);
        }
      }
      expect(failures).toEqual([]);
      // Agent SDK 0.0.85: uncloseai, the one provider of that kind, is blocked in the catalog (its key-less endpoint closed),
      // so it resolves to nothing above and never reaches the branch; no other provider signs in through the core alone.
      expect(coreSignIn).toEqual([]);
    } finally {
      await fake.close();
    }
  }, 120_000);
});

// --- the seven code plugins --------------------------------------------------------------------------

/** A code plugin's adapter in a real process of its own, from its `host/process.ts` (Bedrock, Vertex). */
async function ownProcessAdapter(id: string, secrets: { get(name: string): Promise<CredentialMaterial | null> }, hosts: string[]) {
  const local = await codeAdapter(id);
  return spawnModelAdapterProcess({ command: [process.execPath, join(BUNDLED_CHILDREN_DIR, modelPluginFolder(id), "host", "process.ts")], local, secrets, hosts, env: { PATH: process.env["PATH"] ?? "" } });
}

async function codeAdapter(id: string): Promise<ModelAdapter> {
  return ((await import(join(BUNDLED_CHILDREN_DIR, modelPluginFolder(id), "host", "index.ts"))) as { modelAdapter: ModelAdapter }).modelAdapter;
}

function keyedOver(fake: FakeServer, auth: Record<string, { value: string; placement?: KeyPlacement }>) {
  return createKeyedFetch({
    hosts: [new URL(fake.url).host],
    auth: Object.fromEntries(Object.entries(auth).map(([name, a]) => [name, { source: { current: async () => ({ value: a.value, generation: 1 }), newer: async () => null }, ...(a.placement !== undefined ? { placement: a.placement } : {}) }])),
  });
}

async function kit(subject: string, adapter: ModelAdapter, context: () => AdapterContext, model: string, extra: { ownProcess?: boolean; signs?: boolean; fakeRequests?: () => number; turn?: Record<string, unknown> } = {}) {
  const report = await runModelAdapterConformance({
    subject,
    adapter,
    context,
    turn: { model, messages: [{ role: "user", content: "hi" }], maxOutputTokens: 64, ...(extra.turn ?? {}) },
    holdingTurn: { model, messages: [{ role: "user", content: "hold" }], maxOutputTokens: 64, ...(extra.turn ?? {}) },
    ...(extra.ownProcess === true ? { ownProcess: true, fakeRequests: extra.fakeRequests! } : {}),
    ...(extra.signs === true ? { signs: true } : {}),
  });
  expect(report.outcomes.map((o) => o.id)).toEqual(MODEL_ADAPTER_CASES.map((c) => c.id));
  if (!report.ok) throw new Error(formatConformanceReport(report, MODEL_ADAPTER_CASES));
  return report;
}

/** A plugin's `network:` hosts, as its committed manifest declares them. */
async function declaredHosts(id: string): Promise<string[]> {
  const manifest = (await Bun.file(join(BUNDLED_CHILDREN_DIR, modelPluginFolder(id), "moss.json")).json()) as { capabilities: string[] };
  return manifest.capabilities.filter((c) => c.startsWith("network:")).map((c) => c.slice("network:".length));
}

/** The keyed fetch the plugin host gives a plugin: its declared hosts only, each real host answered by a loopback fake. */
function declaredFetch(hosts: string[], routes: Record<string, FakeServer>) {
  return createKeyedFetch({
    hosts,
    fetch: async (url, init) => {
      const u = new URL(url);
      const fake = routes[u.host];
      if (fake === undefined) throw new Error(`no fake for ${u.host}`);
      // The request keeps the real host it was signed for (SigV4 signs the Host header).
      const headers = new Headers(init.headers);
      headers.set("host", u.host);
      return fetch(`${fake.url}${u.pathname}${u.search}`, { ...init, headers });
    },
  });
}

const holding = (recorded: RecordedRequest, answer: () => Response): Response => (recorded.body.includes("hold") ? stalledResponse(10_000) : answer());

describe("conformance: every code model plugin, on the model adapter interface", () => {
  test("the seven code plugins are the ones tested here", () => {
    expect(Object.keys(CODE_PLUGINS).sort()).toEqual(["azure-openai", "bedrock", "codex-oauth", "google", "vertex", "vertex-anthropic", "xai-oauth"]);
  });

  test("moss/model-google, keyless on the keyed fetch (x-goog-api-key)", async () => {
    const fake = await startFake({ routes: geminiFake.geminiFakeRoutes({ stream: { "gemini-2.5-flash": (rec) => holding(rec, () => geminiFake.geminiStreamResponse([{ parts: [{ text: "ok" }], finishReason: "STOP" }])) } }) });
    try {
      await kit("moss/model-google", await codeAdapter("google"), () => ({ connection: { providerId: "google", baseUrl: fake.url, local: true }, fetch: keyedOver(fake, { "api-key": { value: KEY, placement: { header: "x-goog-api-key" } } }), stallTimeoutMs: 5000, log: () => {} }), "gemini-2.5-flash");
    } finally {
      await fake.close();
    }
  }, 30_000);

  test("moss/model-azure-openai, keyless on the keyed fetch (api-key)", async () => {
    const fake = await azureFake.startAzureFake({ chatScenarios: { "gpt-4o": (rec) => holding(rec, () => openaiChatFake.chatStream({ text: ["ok"], finishReason: "stop" })) } });
    try {
      const adapter = await codeAdapter("azure-openai");
      const row = sdk.models.find((m) => m.providerId === "azure-openai" && m.upstreamId === "gpt-4o") ?? sdk.models.find((m) => m.providerId === "azure-openai")!;
      await kit("moss/model-azure-openai", adapter, () => ({ connection: { providerId: "azure-openai", baseUrl: fake.url, local: true, deployment: row.upstreamId, apiVersion: "2024-10-21" }, fetch: keyedOver(fake, { "api-key": { value: KEY, placement: { header: "api-key" } } }), stallTimeoutMs: 5000, log: () => {} }), row.upstreamId);
    } finally {
      await fake.close();
    }
  }, 30_000);

  test("moss/model-codex-oauth, keyless on the keyed fetch (the core's ChatGPT sign-in as Bearer)", async () => {
    const fake = await codexFake.startCodexFake({ scenarios: { "gpt-5.6-luna": (rec) => holding(rec, () => openaiResponsesFake.responsesStream({ text: ["ok"] })) } });
    try {
      await kit("moss/model-codex-oauth", await codeAdapter("codex-oauth"), () => ({ connection: { providerId: "codex-oauth", baseUrl: fake.url, local: true, account: codexFake.FAKE_ACCOUNT_ID }, fetch: keyedOver(fake, { chatgpt: { value: codexFake.FAKE_ACCESS_TOKEN } }), stallTimeoutMs: 5000, log: () => {} }), "gpt-5.6-luna");
      // Its privileged headers (originator `moss`, the account id) go only to the reviewed endpoint: service.test.ts.
      expect(fake.bearers.every((b) => b === codexFake.FAKE_ACCESS_TOKEN)).toBe(true);
    } finally {
      await fake.close();
    }
  }, 30_000);

  test("moss/model-xai-oauth, keyless on the keyed fetch (the core's xAI sign-in as Bearer)", async () => {
    const fake = await openaiChatFake.startOpenAiChatFake({ scenarios: {}, unknownModel: (rec) => holding(rec, () => openaiChatFake.chatStream({ text: ["ok"], finishReason: "stop" })) });
    try {
      const row = sdk.models.find((m) => m.providerId === "xai-oauth")!;
      await kit("moss/model-xai-oauth", await codeAdapter("xai-oauth"), () => ({ connection: { providerId: "xai-oauth", baseUrl: `${fake.url}/v1`, local: true }, fetch: keyedOver(fake, { signIn: { value: "test-token-xai-0001" } }), stallTimeoutMs: 5000, log: () => {} }), row.upstreamId);
    } finally {
      await fake.close();
    }
  }, 30_000);

  test("moss/model-bedrock, signing in a process of its own (secrets.get there, SigV4 verified by the fake)", async () => {
    const fake = await bedrockFake.startBedrockFake({ scenarios: { "amazon.nova-lite-v1:0": (rec) => holding(rec, () => bedrockFake.eventStreamResponse(bedrockFake.textTurnFrames("ok"))) } });
    try {
      const secrets = { get: async (name: string): Promise<CredentialMaterial | null> => (name === "aws" ? { kind: "aws", accessKeyId: bedrockFake.FAKE_ACCESS_KEY_ID, secretAccessKey: bedrockFake.FAKE_SECRET_ACCESS_KEY } : null) };
      const proc = await ownProcessAdapter("bedrock", secrets, [new URL(fake.url).host]);
      try {
        await kit("moss/model-bedrock", proc, () => ({ connection: { providerId: "bedrock", region: bedrockFake.FAKE_REGION, baseUrl: fake.url, local: true }, fetch: createKeyedFetch({ hosts: [new URL(fake.url).host] }), stallTimeoutMs: 5000, log: () => {} }), "amazon.nova-lite-v1:0", { ownProcess: true, fakeRequests: () => fake.requests.length });
      } finally {
        await proc.close();
      }
      expect(fake.signatures.length).toBeGreaterThan(0);
      expect(fake.signatures.every((s) => s.verified)).toBe(true);
    } finally {
      await fake.close();
    }
  }, 30_000);

  test("moss/model-vertex, signing in a process of its own (a service account's JWT, verified by the fake)", async () => {
    const { privateKeyPem, publicKey } = await vertexFake.generateTestKeyPair();
    const row = sdk.models.find((m) => m.providerId === "vertex" && m.upstreamId.startsWith("gemini")) ?? sdk.models.find((m) => m.providerId === "vertex")!;
    const opts = { publicKey, project: "moss-test-project", location: "us-central1", tokenUri: "", verified: [] as { header: Record<string, unknown>; claims: Record<string, unknown> }[], stream: { [row.upstreamId]: (rec: RecordedRequest) => holding(rec, () => geminiFake.geminiStreamResponse([{ parts: [{ text: "ok" }], finishReason: "STOP" }])) } };
    const fake = await startFake({ routes: vertexFake.vertexFakeRoutes(opts) });
    opts.tokenUri = vertexFake.vertexTokenUrl(fake.url);
    try {
      const material: CredentialMaterial = { kind: "gcp-service-account", clientEmail: "moss-test@moss-test-project.iam.gserviceaccount.com", privateKeyPem, tokenUri: opts.tokenUri };
      const secrets = { get: async (name: string): Promise<CredentialMaterial | null> => (name === "gcp-service-account" ? material : null) };
      const proc = await ownProcessAdapter("vertex", secrets, [new URL(fake.url).host]);
      try {
        await kit("moss/model-vertex", proc, () => ({ connection: { providerId: "vertex", baseUrl: fake.url, local: true, project: opts.project, location: opts.location }, fetch: createKeyedFetch({ hosts: [new URL(fake.url).host] }), stallTimeoutMs: 5000, log: () => {} }), row.upstreamId, { ownProcess: true, fakeRequests: () => fake.requests.length });
      } finally {
        await proc.close();
      }
      expect(opts.verified.length).toBeGreaterThan(0);
    } finally {
      await fake.close();
    }
  }, 30_000);

  /** Claude on Google Cloud, answered here: Google's token endpoint as the Vertex fake has it, and a turn at the model's address in `global`. */
  async function claudeOnGoogle(tokenHost?: string) {
    const { privateKeyPem, publicKey } = await vertexFake.generateTestKeyPair();
    const opts = { publicKey, project: "moss-test-project", location: "global", tokenUri: "", verified: [] as { header: Record<string, unknown>; claims: Record<string, unknown> }[], stream: {} };
    const token = vertexFake.vertexFakeRoutes(opts).filter((r) => r.path === "/token");
    const fake = await startFake({ routes: [...token, {
      path: `/v1/projects/${opts.project}/locations/global/publishers/anthropic/models/claude-haiku-5-5:streamRawPredict`, method: "POST",
      handler: (_req: Request, rec: RecordedRequest) => holding(rec, () => anthropicFake.anthropicTurnResponse({ blocks: [{ type: "text", chunks: ["ok"] }], stopReason: "end_turn" })),
    }] });
    opts.tokenUri = tokenHost === undefined ? vertexFake.vertexTokenUrl(fake.url) : `https://${tokenHost}/token`;
    const material: CredentialMaterial = { kind: "gcp-service-account", clientEmail: "moss-test@moss-test-project.iam.gserviceaccount.com", privateKeyPem, tokenUri: opts.tokenUri };
    return { opts, fake, secrets: { get: async (name: string): Promise<CredentialMaterial | null> => (name === "gcp-service-account" ? material : null) } };
  }

  test("moss/model-vertex-anthropic, signing in a process of its own (a service account's JWT, verified by the fake)", async () => {
    const { opts, fake, secrets } = await claudeOnGoogle();
    try {
      const proc = await ownProcessAdapter("vertex-anthropic", secrets, [new URL(fake.url).host]);
      try {
        await kit("moss/model-vertex-anthropic", proc, () => ({ connection: { providerId: "vertex-anthropic", baseUrl: fake.url, local: true, project: opts.project, location: opts.location }, fetch: createKeyedFetch({ hosts: [new URL(fake.url).host] }), stallTimeoutMs: 5000, log: () => {} }), "claude-haiku-5-5", { ownProcess: true, fakeRequests: () => fake.requests.length });
      } finally {
        await proc.close();
      }
      expect(opts.verified.length).toBeGreaterThan(0);
    } finally {
      await fake.close();
    }
  }, 30_000);

  // The production path (agent SDK 0.0.65): the plugin's own adapter as its own process runs it in the plugin host,
  // every request out through the keyed fetch on the plugin's DECLARED hosts at the provider's real endpoint, never a
  // loopback base URL. It signs, so the kit's own-process cases apply (it sets its own credential header).
  test("moss/model-bedrock on its declared hosts: the real regional endpoint answers, and a region it didn't declare is refused with nothing sent", async () => {
    const fake = await bedrockFake.startBedrockFake({ scenarios: { "amazon.nova-lite-v1:0": (rec) => holding(rec, () => bedrockFake.eventStreamResponse(bedrockFake.textTurnFrames("ok"))) } });
    try {
      const secrets = { get: async (name: string): Promise<CredentialMaterial | null> => (name === "aws" ? { kind: "aws", accessKeyId: bedrockFake.FAKE_ACCESS_KEY_ID, secretAccessKey: bedrockFake.FAKE_SECRET_ACCESS_KEY } : null) };
      const hosts = await declaredHosts("bedrock");
      expect(hosts).toContain(`bedrock-runtime.${bedrockFake.FAKE_REGION}.amazonaws.com`);
      expect(hosts.some((h) => h.includes("*"))).toBe(false);
      const routes = { [`bedrock-runtime.${bedrockFake.FAKE_REGION}.amazonaws.com`]: fake, [`bedrock.${bedrockFake.FAKE_REGION}.amazonaws.com`]: fake };
      const adapter = await codeAdapter("bedrock");
      await kit("moss/model-bedrock (declared hosts)", adapter, () => ({ connection: { providerId: "bedrock", region: bedrockFake.FAKE_REGION }, fetch: declaredFetch(hosts, routes), secrets, stallTimeoutMs: 5000, log: () => {} }), "amazon.nova-lite-v1:0", { signs: true });
      expect(fake.signatures.length).toBeGreaterThan(0);
      expect(fake.signatures.every((s) => s.verified)).toBe(true);
      const before = fake.requests.length;
      const events = adapter.streamTurn({ model: "amazon.nova-lite-v1:0", messages: [{ role: "user", content: "hi" }] }, { connection: { providerId: "bedrock", region: "xx-nowhere-9" }, fetch: declaredFetch(hosts, { "bedrock-runtime.xx-nowhere-9.amazonaws.com": fake }), secrets, stallTimeoutMs: 5000, log: () => {} });
      await expect(drainText(events)).rejects.toThrow(/host_not_declared/);
      expect(fake.requests.length).toBe(before);
    } finally {
      await fake.close();
    }
  }, 30_000);

  test("moss/model-vertex on its declared hosts: the location endpoint and Google's token endpoint, nothing else", async () => {
    const { privateKeyPem, publicKey } = await vertexFake.generateTestKeyPair();
    const row = sdk.models.find((m) => m.providerId === "vertex" && m.upstreamId.startsWith("gemini")) ?? sdk.models.find((m) => m.providerId === "vertex")!;
    const opts = { publicKey, project: "moss-test-project", location: "us-central1", tokenUri: "", verified: [] as { header: Record<string, unknown>; claims: Record<string, unknown> }[], stream: { [row.upstreamId]: (rec: RecordedRequest) => holding(rec, () => geminiFake.geminiStreamResponse([{ parts: [{ text: "ok" }], finishReason: "STOP" }])) } };
    const fake = await startFake({ routes: vertexFake.vertexFakeRoutes(opts) });
    opts.tokenUri = `https://oauth2.googleapis.com${new URL(vertexFake.vertexTokenUrl(fake.url)).pathname}`;
    try {
      const material: CredentialMaterial = { kind: "gcp-service-account", clientEmail: "moss-test@moss-test-project.iam.gserviceaccount.com", privateKeyPem, tokenUri: opts.tokenUri };
      const secrets = { get: async (name: string): Promise<CredentialMaterial | null> => (name === "gcp-service-account" ? material : null) };
      const hosts = await declaredHosts("vertex");
      expect(hosts).toEqual(expect.arrayContaining(["us-central1-aiplatform.googleapis.com", "oauth2.googleapis.com"]));
      expect(hosts.some((h) => h.includes("*"))).toBe(false);
      const routes = { "us-central1-aiplatform.googleapis.com": fake, "oauth2.googleapis.com": fake };
      await kit("moss/model-vertex (declared hosts)", await codeAdapter("vertex"), () => ({ connection: { providerId: "vertex", project: opts.project, location: opts.location }, fetch: declaredFetch(hosts, routes), secrets, stallTimeoutMs: 5000, log: () => {} }), row.upstreamId, { signs: true });
      expect(opts.verified.length).toBeGreaterThan(0);
    } finally {
      await fake.close();
    }
  }, 30_000);

  test("moss/model-vertex-anthropic on its declared hosts: the place's own address and Google's token endpoint, nothing else", async () => {
    const { opts, fake, secrets } = await claudeOnGoogle("oauth2.googleapis.com");
    try {
      const hosts = await declaredHosts("vertex-anthropic");
      expect(hosts.some((h) => h.includes("*"))).toBe(false);
      const routes = { "aiplatform.googleapis.com": fake, "oauth2.googleapis.com": fake };
      await kit("moss/model-vertex-anthropic (declared hosts)", await codeAdapter("vertex-anthropic"), () => ({ connection: { providerId: "vertex-anthropic", project: opts.project, location: opts.location }, fetch: declaredFetch(hosts, routes), secrets, stallTimeoutMs: 5000, log: () => {} }), "claude-haiku-5-5", { signs: true });
      expect(opts.verified.length).toBeGreaterThan(0);
    } finally {
      await fake.close();
    }
  }, 30_000);
});
