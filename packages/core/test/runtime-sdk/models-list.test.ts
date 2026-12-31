// `models.list` (lane A): built from the model plugins' catalog, every key inside the protocol's limits, blocked rows
// and blocked providers left out, signed-in state per provider, a session's own list.
import { describe, expect, test } from "bun:test";
import { ERR } from "@waifucave/moss-protocol";
import { loadCatalog, modelEnded, type WinterCatalog } from "@waifucave/clover-provider-catalog";
import { catalogModelListings, listModels, MODELS_LIST, ModelListing, modelsMethods, variantOfRow } from "../../src/runtime-sdk/models-list";
import { modelPluginId } from "../../src/runtime-sdk/model-plugins/bundled";
import { canBeHad, credentialPresenceFrom } from "../../src/runtime-sdk/keychain";
import { installedModelPlugins, installModelPlugins } from "../../src/runtime-sdk/model-plugins/index";
import { TENANTS, tenantProfile } from "../../src/runtime-sdk/model-plugins/tenant";
import { toolsRefusedFor } from "../../src/runtime-sdk/provider-selection";
import { setLocalServers } from "../../src/runtime-sdk/model-plugins/local-servers";

const catalog = loadCatalog();
const everyProvider = new Set(catalog.providers.map((p) => p.id));

describe("models.list", () => {
  // No local-server prober: a daemon an earlier file started in this process lets its own go at stop, and this file
  // pins the catalog rows as they are with none.
  setLocalServers(undefined);
  test("every model of the catalog fits the protocol's limits, none dropped", async () => {
    const result = await listModels({ signedIn: () => everyProvider, catalog: () => catalog }, {});
    // The method's own result schema takes the whole answer.
    expect(MODELS_LIST.result.safeParse(result).success).toBe(true);
    for (const m of result.models) {
      const parsed = ModelListing.safeParse(m);
      if (!parsed.success) throw new Error(`${m.id}: ${parsed.error.message}`);
    }
    // Every servable row is there: nothing was cut to fit. (The model MOSS runs itself is listed where this computer has it: `test/local-model`.)
    const blockedProviders = new Set(catalog.providers.filter((p) => p.risk.class === "blocked" || p.scope !== "llm" || p.id === "local" || !canBeHad(p)).map((p) => p.id));
    // A mode the account's own list must show (the Codex tiers) is offered only once that list is read: none here.
    // A model whose maker ended it is listed until that day and not from then on.
    const servable = catalog.models.filter((r) => !blockedProviders.has(r.providerId) && r.status !== "blocked" && r.status !== "deprecated" && !modelEnded(r) && !toolsRefusedFor(r) && r.variant?.value.accountListed !== true);
    expect(result.models.map((m) => m.id).sort()).toEqual(servable.map((r) => r.key).sort());
    expect(result.models.length).toBeGreaterThan(100);
    // Each row's efforts are the catalog's own, whole.
    for (const r of servable) {
      const listed = result.models.find((m) => m.id === r.key)!;
      const vocab = r.reasoning?.supported.value === false ? [] : (r.reasoning?.efforts ?? []);
      expect(listed.efforts).toEqual(vocab);
    }
  });

  test("blocked rows and blocked providers are never offered; signedIn follows the credentials", () => {
    const base = loadCatalog();
    const [a, b] = base.providers.filter((p) => p.scope === "llm" && p.risk.class !== "blocked" && base.models.some((m) => m.providerId === p.id && m.status !== "blocked" && !toolsRefusedFor(m)));
    const rowsOf = (id: string) => base.models.filter((m) => m.providerId === id && m.status !== "blocked" && m.status !== "deprecated" && !toolsRefusedFor(m));
    const blockedRow = rowsOf(a!.id)[0]!;
    const cat: WinterCatalog = {
      ...base,
      providers: [a!, { ...b!, risk: { class: "blocked", reasons: ["test"] } }],
      models: [...rowsOf(a!.id).map((m) => (m.key === blockedRow.key ? { ...m, status: "blocked" as const } : m)), ...rowsOf(b!.id)],
    };
    const listed = catalogModelListings(cat, new Set([a!.id]));
    expect(listed.some((m) => m.id === blockedRow.key)).toBe(false);
    expect(listed.some((m) => m.provider === b!.id)).toBe(false);
    expect(listed.length).toBe(rowsOf(a!.id).length - 1);
    expect(listed.every((m) => m.signedIn && m.plugin === modelPluginId(a!.id) && m.providerName === a!.displayName)).toBe(true);
    expect(catalogModelListings(cat, new Set()).every((m) => !m.signedIn)).toBe(true);
  });

  test("no model is listed that nobody could use: each one's provider has a place for its key or sign-in, or takes none, and an address", () => {
    const typed = { resource: "team", workspaceId: "team", modelId: "team", accountIdentifier: "team", accountId: "0".repeat(32) };
    // Where these answer is a place among the ones their plugin offers, chosen in its settings or by itself.
    const byPlace = new Set(["bedrock", "vertex-anthropic"]);
    const listed = new Set(catalogModelListings(catalog, everyProvider).map((m) => m.provider));
    const wrong = [...listed].filter((id) => {
      const p = catalog.providers.find((x) => x.id === id)!;
      return !canBeHad(p) || !(p.defaultEndpoints.api !== undefined || byPlace.has(id) || (TENANTS.some((t) => t === id) && tenantProfile(id, typed) !== undefined));
    });
    expect(wrong).toEqual([]);
    expect(listed.size).toBeGreaterThan(150);
    for (const id of ["snowflake-cortex", "cloudflare-workers-ai", "xai-oauth", "codex-oauth", "bedrock", "vertex-anthropic"]) expect([id, listed.has(id)]).toEqual([id, true]);
    // Gemini on Google Cloud has nowhere to say the project and the place it runs in.
    for (const id of ["vertex", "azure-ai", "oci"]) expect([id, listed.has(id)]).toEqual([id, false]);
  });

  test("a sign-in to xAI's subscription counts once its plugin is served, and its models are listed as signed in", async () => {
    const before = installedModelPlugins();
    const store = { get: async (name: string) => (name === "xai-oauth:default" ? JSON.stringify({ kind: "oauth", accessToken: "t", refreshToken: "r", expiresAt: 1 }) : null), set: async () => {}, delete: async () => false };
    const plugins = (served: { provider: string }[]) => ({ snapshot: { served: new Map(served.map((s) => [catalog.providers.find((p) => p.id === s.provider)!.adapterId, { ...s, pluginId: "moss/model-xai-oauth", description: { version: "1" } }])), set: { byProvider: new Map() } }, catalog, sessionKey: () => String(served.length), providerAdapterFor: () => undefined }) as never;
    try {
      installModelPlugins(plugins([{ provider: "xai-oauth" }]));
      const now = await credentialPresenceFrom(store);
      expect(now).toEqual({ byProvider: { "xai-oauth": "keychain" }, authByProvider: { "xai-oauth": { authFamily: "custom" } } });
      const listed = catalogModelListings(catalog, new Set(Object.keys(now.byProvider))).filter((m) => m.signedIn);
      expect(new Set(listed.map((m) => m.provider))).toEqual(new Set(["xai-oauth"]));
      installModelPlugins(plugins([]));
      expect((await credentialPresenceFrom(store)).byProvider).toEqual({});
    } finally { installModelPlugins(before); }
  });

  test("the default model rides along; a session's runtime decides its list", async () => {
    const own = [{ id: "cursor/auto", name: "Auto", provider: "cursor", providerName: "Cursor", plugin: "moss/agent-cursor", efforts: [], images: false, signedIn: true }];
    const deps = {
      signedIn: () => new Set<string>(),
      catalog: () => catalog,
      defaultModel: () => "anthropic/claude-opus-5-5",
      sessionModels: (id: string) => (id === "s_agent" ? { kind: "own" as const, models: own } : id === "b_alpha" ? { kind: "catalog" as const } : undefined),
    };
    const agent = await listModels(deps, { session: "s_agent" });
    expect(agent).toEqual({ models: own, default: "anthropic/claude-opus-5-5" });
    const withOptions = await listModels({ ...deps, sessionModels: () => ({ kind: "own" as const, models: own, options: [{ id: "verbosity", name: "Verbosity", current: "terse", values: [{ value: "terse" }, { value: "chatty", name: "Chatty" }] }] }) }, { session: "s_agent" });
    expect(MODELS_LIST.result.safeParse(withOptions).success).toBe(true);
    expect(withOptions.options?.[0]).toMatchObject({ id: "verbosity", current: "terse" });
    const bot = await listModels(deps, { session: "b_alpha" });
    expect(bot.models.length).toBeGreaterThan(100);
    const methods = modelsMethods(deps);
    const call = methods["models.list"]!;
    await expect(call({ session: "s_nope" }, { caller: { kind: "user", client: "app" } as never })).rejects.toMatchObject({ code: ERR.NOT_FOUND });
    await expect(call({ session: 5 }, { caller: { kind: "user", client: "app" } as never })).rejects.toMatchObject({ code: ERR.INVALID_PARAMS });
    const all = (await call({}, { caller: { kind: "user", client: "app" } as never })) as { models: unknown[]; default?: string };
    expect(all.default).toBe("anthropic/claude-opus-5-5");
    expect(MODELS_LIST.result.safeParse(all).success).toBe(true);
  });
});

describe("faster modes in models.list (a row's `variant` field)", () => {
  setLocalServers(undefined);
  const listed = (tiers?: ReadonlyMap<string, ReadonlySet<string>>) => catalogModelListings(catalog, everyProvider, undefined, tiers === undefined ? undefined : (p) => (p === "codex-oauth" ? tiers : undefined));

  test("a mode is listed as its own model, naming its base and the provider's own word", () => {
    const fast = listed().find((m) => m.id === "anthropic/claude-opus-5-5-fast");
    expect(fast?.variantOf).toEqual({ model: "anthropic/claude-opus-5-5", label: "fast" });
    expect(listed().find((m) => m.id === "openai/gpt-6.2-sol-ultrafast")?.variantOf).toEqual({ model: "openai/gpt-6.2-sol", label: "ultrafast" });
    expect(listed().find((m) => m.id === "anthropic/claude-opus-5-5")?.variantOf).toBeUndefined();
    // A mode carries its base's efforts (the provider documents no other).
    expect(fast?.efforts).toEqual(listed().find((m) => m.id === "anthropic/claude-opus-5-5")!.efforts);
  });

  test("a model whose name ends in -fast or -flash but has no variant field is an ordinary model", () => {
    const ordinary = listed().filter((m) => /-(fast|flash)(-|$)/.test(m.id) && catalog.models.find((r) => r.key === m.id)?.variant === undefined);
    expect(ordinary.length).toBeGreaterThan(0);
    for (const m of ordinary) expect(m.variantOf).toBeUndefined();
    const base = catalog.models.find((m) => m.key === "anthropic/claude-opus-5-5")!;
    const lookalike = { ...base, key: "anthropic/claude-opus-5-5-turbo", upstreamId: "claude-opus-5-5-turbo", aliases: [] };
    expect(variantOfRow(catalog, lookalike, undefined)).toBeUndefined();
  });

  test("a Codex mode is offered only where the account's own list shows its tier", () => {
    expect(listed().some((m) => m.id === "codex-oauth/gpt-6.2-sol-fast")).toBe(false);
    const tiers = new Map([["gpt-6.2-sol", new Set(["priority"])]]);
    const withList = listed(tiers);
    expect(withList.find((m) => m.id === "codex-oauth/gpt-6.2-sol-fast")?.variantOf).toEqual({ model: "codex-oauth/gpt-6.2-sol", label: "fast" });
    expect(withList.some((m) => m.id === "codex-oauth/gpt-6.2-sol-ultrafast")).toBe(false);
    expect(withList.some((m) => m.id === "codex-oauth/gpt-6-astra-fast")).toBe(false);
  });

  test("a mode whose base row is missing from the catalog is not offered", () => {
    const fast = catalog.models.find((m) => m.key === "anthropic/claude-opus-5-5-fast")!;
    const without: WinterCatalog = { ...catalog, models: catalog.models.filter((m) => m.key !== "anthropic/claude-opus-5-5") };
    expect(variantOfRow(without, fast, undefined)).toBeNull();
  });
});
