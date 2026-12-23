// Key sync's origin fields on the rows a person sees (lead L12): `credential.list` rows and `plugin.auth.list` entries carry
// `from` and `renewsOn` when the origins say so, and nothing when they don't. In-memory stores, dummy names only.
import { describe, expect, test } from "bun:test";
import { CredentialRow, PluginAuthView } from "@waifucave/moss-protocol";
import { EXA_API_KEY_SECRET } from "../../src/agent/exa-key";
import type { SecretStore } from "../../src/auth/secret-store";
import { MemorySecretStore } from "../../src/contracts/fakes/secret-store";
import type { PluginRecord } from "../../src/contracts/plugin-registry";
import { credentialRows } from "../../src/runtime-sdk/credentials";
import { modelPluginSlotFor } from "../../src/runtime-sdk/model-plugins/keychain-tokens";
import { announceAuthOnOrigins, createPluginAuth } from "../../src/runtime-sdk/plugin-auth";
import { NO_KEY_ORIGINS, type KeyItemId, type KeyOrigins } from "../../src/sync/key-origin";

class Store implements SecretStore {
  readonly values = new Map<string, string>();
  async get(name: string): Promise<string | null> { return this.values.get(name) ?? null; }
  async set(name: string, value: string): Promise<void> { this.values.set(name, value); }
  async delete(name: string): Promise<boolean> { return this.values.delete(name); }
}
const same = (a: KeyItemId, b: KeyItemId) => JSON.stringify(a) === JSON.stringify(b);
const originsFor = (o: { from?: [KeyItemId, { computer: string; at: number }]; renews?: [KeyItemId, { computer: string; self: boolean; waiting?: "off" }] }): KeyOrigins => ({
  fromOf: (i) => (o.from !== undefined && same(i, o.from[0]) ? o.from[1] : undefined),
  renewsOn: (i) => (o.renews !== undefined && same(i, o.renews[0]) ? o.renews[1] : undefined),
  versionOf: () => undefined,
  watch: () => () => {},
});

describe("credential.list rows", () => {
  test("a row carries `from` when the origins say another environment wrote it, and nothing when they don't", async () => {
    const store = new Store();
    await store.set(EXA_API_KEY_SECRET, "dummy123");
    const plain = await credentialRows(store);
    expect(plain.every((r) => !("from" in r) && !("renewsOn" in r))).toBe(true);
    const rows = await credentialRows(store, undefined, undefined, originsFor({ from: [{ store: "named", name: EXA_API_KEY_SECRET }, { computer: "Studio", at: 1_800_000_000_000 }] }));
    const exa = rows.find((r) => r.providerId === "exa")!;
    expect(exa.from).toEqual({ computer: "Studio", at: 1_800_000_000_000 });
    expect(rows.filter((r) => r.from !== undefined).length).toBe(1);
    for (const r of rows) expect(CredentialRow.safeParse(r).success).toBe(true);
    const none = await credentialRows(store, undefined, undefined, NO_KEY_ORIGINS);
    expect(none.find((r) => r.providerId === "exa")!.from).toBeUndefined();
  });
});

const rec = (id: string, source: string, manifest: unknown): PluginRecord => ({ id, source, manifest } as unknown as PluginRecord);
const THIRD = rec("acme/models", "folder", { contributes: { models: [{ provider: "acme", auth: [{ method: "api-key", secret: "key" }] }] } });
const CODEX = rec("moss/model-codex-oauth", "bundled", { contributes: { models: [{ provider: "codex-oauth", auth: [{ method: "oauth-pkce", authorizeUrl: "https://auth.example/a", tokenUrl: "https://auth.example/t", clientId: "c", secret: "token" }] }] } });

describe("plugin.auth.list entries", () => {
  const make = (origins?: KeyOrigins) => {
    const records = new Map([THIRD, CODEX].map((r) => [r.id, r]));
    return createPluginAuth({
      registry: { get: (id) => records.get(id) }, host: { invoke: async () => undefined as never },
      secrets: new Store(), pluginSecrets: new MemorySecretStore(), changed: () => {}, credentialChanged: () => {},
      modelProviders: () => [{ provider: "acme", pluginId: THIRD.id }, { provider: "codex-oauth", pluginId: CODEX.id }],
      ...(origins ? { origins } : {}),
    });
  };
  test("a plugin's own key carries `from`; a bundled sign-in carries `renewsOn` from its provider's slot; neither without origins", async () => {
    const slot = { store: "named", name: modelPluginSlotFor("codex-oauth").account } as const;
    const withOrigins = make(originsFor({
      from: [{ store: "plugin", pluginId: "acme/models", name: "key" }, { computer: "Studio", at: 1_800_000_000_000 }],
      renews: [slot, { computer: "Studio", self: false, waiting: "off" }],
    }));
    const [k] = await withOrigins.list(THIRD.id);
    expect(k!.from).toEqual({ computer: "Studio", at: 1_800_000_000_000 });
    expect(k!.renewsOn).toBeUndefined();
    const [o] = await withOrigins.list(CODEX.id);
    expect(o!.renewsOn).toEqual({ computer: "Studio", self: false, waiting: "off" });
    expect(PluginAuthView.safeParse(o).success && PluginAuthView.safeParse(k).success).toBe(true);
    const bare = make();
    for (const e of [...(await bare.list(THIRD.id)), ...(await bare.list(CODEX.id))]) {
      expect("from" in e || "renewsOn" in e).toBe(false);
    }
  });
});

describe("announcing a moved origin to the rows", () => {
  test("a burst of news is one plugin_auth_changed per sign-in that moved, a moment later; news that moved nothing reads and tells nothing; stopped, none", async () => {
    const records = [THIRD, CODEX];
    // The key sync's records as they are now: which version of each item, and who renews the sign-in.
    const versions = new Map<string, string>();
    let renewsHere = true;
    let reads = 0;
    const secrets = new Store();
    const pluginSecrets = new MemorySecretStore();
    const [get, getRef] = [secrets.get.bind(secrets), pluginSecrets.get.bind(pluginSecrets)];
    secrets.get = (name) => { reads++; return get(name); };
    pluginSecrets.get = (ref) => { reads++; return getRef(ref); };
    const fns = new Set<() => void>();
    const origins: KeyOrigins = {
      fromOf: () => undefined,
      renewsOn: () => ({ computer: "Studio", self: renewsHere }),
      versionOf: (i) => versions.get(i.store === "plugin" ? i.pluginId : i.name),
      watch: (fn) => { fns.add(fn); return () => void fns.delete(fn); },
    };
    const auth = createPluginAuth({
      registry: { get: (id) => records.find((r) => r.id === id) }, host: { invoke: async () => undefined as never },
      secrets, pluginSecrets, changed: () => {}, credentialChanged: () => {}, origins,
      modelProviders: () => [{ provider: "acme", pluginId: THIRD.id }, { provider: "codex-oauth", pluginId: CODEX.id }],
    });
    const news = async () => { for (let i = 0; i < 300; i++) for (const f of [...fns]) f(); await Bun.sleep(80); };
    const heard: string[] = [];
    const stop = announceAuthOnOrigins({ origins, registry: { list: () => records }, auth, emit: (id, v) => heard.push(`${id}#${v.index}`), quietMs: 20 });
    // A renewed lease, a link's news: nothing of a sign-in moved.
    await news();
    expect([heard, reads]).toEqual([[], 0]);
    // A key written on another computer, then who renews the sign-in: each told alone.
    versions.set(THIRD.id, "studio 1");
    const first = news();
    expect(heard).toEqual([]);
    await first;
    expect(heard).toEqual(["acme/models#0"]);
    renewsHere = false;
    await news();
    expect(heard).toEqual(["acme/models#0", "moss/model-codex-oauth#0"]);
    // The key removed there.
    versions.set(THIRD.id, "studio 2 removed");
    await news();
    expect(heard).toEqual(["acme/models#0", "moss/model-codex-oauth#0", "acme/models#0"]);
    // News that never pauses doesn't put a real change off.
    versions.set(THIRD.id, "studio 3");
    for (let i = 0; i < 12; i++) { for (const f of [...fns]) f(); await Bun.sleep(5); }
    expect(heard).toHaveLength(4);
    stop();
    expect(fns.size).toBe(0);
    for (const f of [...fns]) f();
    await Bun.sleep(60);
    expect(heard).toHaveLength(4);
  });
});
