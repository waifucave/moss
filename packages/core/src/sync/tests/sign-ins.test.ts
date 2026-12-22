// The sign-ins on the person's computers (lead L12's key sync, lane KS2): a sign-in made on one computer reaches the
// others with that computer as its refresher; only the refresher calls the token endpoint, and the others ask it over
// the link; a refresher that is off is taken over only by the computer holding the main lease; a sign-in made again
// elsewhere moves the role; a dead refresh token is never signed out while another computer holds a newer sign-in;
// hand-over and revocation move the role; a phone gets nothing; `anthropic:console` never leaves; no file or log line
// holds a token. A fake token endpoint counts the grants per computer and rotates the refresh token on every grant.
// Throwaway stores and dummy values only; nothing here starts the engine.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeviceKind } from "@waifucave/moss-protocol";
import { refreshOauthMaterial } from "@waifucave/clover-provider-runtime";
import {
  createMemoryMcpOAuthStore,
  decodeMcpOAuthTokenRecord,
  encodeMcpOAuthClientRecord,
  encodeMcpOAuthTokenRecord,
  MCP_OAUTH_HOST_HELD_REFRESH_TOKEN,
  refreshMcpOAuthToken,
  type RefreshMcpOAuthTokenOptions,
  type RefreshMcpOAuthTokenResult,
} from "@waifucave/clover-agent-runtime/mcp-auth";
import { codexFake, openaiResponsesFake } from "@waifucave/clover-provider-conformance/fakes";
import { SystemClock } from "../../clock/system-clock";
import type { SecretStore as NamedSecretStore } from "../../auth/secret-store";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { FileDeviceRegistry } from "../../devices/registry";
import { type ClusterDevice, makeDeviceKey, makeLinkCluster, recordFor } from "../../links/testing";
import { credentialStoreOverSecretStore } from "../../providers/credential-store";
import { createInternalProviderView } from "../../providers/internal-view";
import { createInternalRouter, isInternalRefusal } from "../../providers/internal-router";
import { NO_RENEWAL_HERE } from "../../providers/manager";
import { createCodexOauthRuntimeProvider } from "../../providers/runtime-provider";
import { Settings } from "../../settings";
import { TokenExchangeError } from "../../providers/pkce";
import { createHostCredentialBroker } from "../../runtime-sdk/host-credentials";
import { createOAuthRenewal, oauthKeptRef, type OAuthRenewal } from "../../runtime-sdk/model-plugins/oauth-renewal";
import { MOSS_METHODS } from "@waifucave/moss-protocol";
import { gateMossRequest } from "../../auth/moss-caller";
import { oauthMaterialGrant, SignInGate, SIGNIN_LINK, signInMethods, startSignInSync, type SignInSync } from "../refresher";
import { notifyingSecretStore } from "../keys";
import { notifyingMcpStore } from "../sign-ins";

const clock = new SystemClock();
setDefaultTimeout(30_000);
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

const CODEX = "codex-oauth:default";
const CODEX_ID = `named:${CODEX}`;
const XAI = "xai-oauth:default";
const PLUGIN = "acme/fish";
const PLUGIN_SECRET = "FISH_TOKEN";
const PLUGIN_ID = `plugin:${PLUGIN}:${PLUGIN_SECRET}`;
const MCP = "mcp-oauth:0123456789abcdef";
const MCP_ID = `named:${MCP}`;
const PLUGIN_RECORD = {
  id: PLUGIN,
  manifest: { name: "Fish", auth: [{ method: "oauth-pkce", authorizeUrl: "https://fish.example/authorize", tokenUrl: "https://fish.example/token", clientId: "fish-client", secret: PLUGIN_SECRET }] },
};

/** A token endpoint that rotates the refresh token on every grant and refuses a dead one (`invalid_grant`). */
class FakeTokenEndpoint {
  readonly posts: { by: string; refreshToken: string; ok: boolean }[] = [];
  /** Every token it ever gave out (dummies), to look for in files and logs. */
  readonly issued: string[] = [];
  readonly #live = new Set<string>();
  #n = 0;

  mint(expiresInMs = 3_600_000): { accessToken: string; refreshToken: string; expiresAt: number } {
    this.#n++;
    const t = { accessToken: `at-dummy-${this.#n}-x7q`, refreshToken: `rt-dummy-${this.#n}-k3v`, expiresAt: Date.now() + expiresInMs };
    this.#live.add(t.refreshToken);
    this.issued.push(t.accessToken, t.refreshToken);
    return t;
  }

  grant(by: string, refreshToken: string, expiresInMs?: number) {
    const ok = this.#live.has(refreshToken);
    this.posts.push({ by, refreshToken, ok });
    if (!ok) throw new TokenExchangeError(400, "invalid_grant", "");
    this.#live.delete(refreshToken);
    return this.mint(expiresInMs);
  }

  /** The provider ends a token family (a sign-in elsewhere, a revocation on its side). */
  kill(refreshToken: string): void {
    this.#live.delete(refreshToken);
  }

  alive(refreshToken: string): boolean {
    return this.#live.has(refreshToken);
  }

  grantsBy(name: string): number {
    return this.posts.filter((p) => p.by === name && p.ok).length;
  }

  postsBy(name: string): number {
    return this.posts.filter((p) => p.by === name).length;
  }

  /** Refresh tokens posted more than once. */
  reused(): string[] {
    const seen = new Map<string, number>();
    for (const p of this.posts) seen.set(p.refreshToken, (seen.get(p.refreshToken) ?? 0) + 1);
    return [...seen].filter(([, n]) => n > 1).map(([t]) => t);
  }
}

const endpoints: FakeTokenEndpoint[] = [];

/** A row's evidence: a count or a yes/no, never a value. */
function ev(what: string, v: number | boolean): void {
  console.log(`[evidence] ${what}: ${v}`);
}

class NamedStore implements NamedSecretStore {
  readonly m = new Map<string, string>();
  async get(n: string) {
    return this.m.get(n) ?? null;
  }
  async set(n: string, v: string) {
    this.m.set(n, v);
  }
  async delete(n: string) {
    return this.m.delete(n);
  }
}

async function waitFor(cond: () => boolean | Promise<boolean>, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(10);
  }
}

interface Box {
  name: string;
  d: ClusterDevice;
  home: string;
  named: NamedSecretStore;
  contract: MemorySecretStore;
  mcp: ReturnType<typeof notifyingMcpStore>;
  sync: SignInSync;
  renewal: OAuthRenewal;
  logs: string[];
  signedOut: string[];
  /** Called when this computer's plugin grant is refused, before the refusal is thrown. */
  hooks: { onRefused?: () => void; hold?: Promise<void> };
}

async function world(names: string[], o: { codexGrant?: (name: string, named: NamedSecretStore) => ((account: string) => Promise<void>) | undefined } = {}) {
  const ep = new FakeTokenEndpoint();
  endpoints.push(ep);
  // Every row: no refresh token is ever posted twice.
  stops.push(() => expect(ep.reused()).toEqual([]));
  const c = await makeLinkCluster(names, { clock });
  stops.push(() => c.close());
  const lease = { holder: null as string | null };
  const boxes = new Map<string, Box>();
  for (const name of names) {
    const d = c.devices.get(name)!;
    const home = mkdtempSync(join(tmpdir(), "moss-ks2-signins-"));
    stops.push(() => rmSync(home, { recursive: true, force: true }));
    // Wrapped as the daemon wraps them, so a write made here reaches the stream with no `changed` call.
    const named = notifyingSecretStore(new NamedStore());
    const contract = new MemorySecretStore();
    const mcp = notifyingMcpStore(createMemoryMcpOAuthStore());
    const logs: string[] = [];
    const signedOut: string[] = [];
    const hooks: Box["hooks"] = {};
    const refreshMcp = async (o: RefreshMcpOAuthTokenOptions): Promise<RefreshMcpOAuthTokenResult> => {
      const raw = await o.store.read(o.account);
      if (raw === null) return { ok: false, reason: "needs_auth" };
      const rec = decodeMcpOAuthTokenRecord(raw);
      if (o.generation !== undefined && rec.generation !== o.generation) return { ok: true, generation: rec.generation };
      if (rec.refreshToken === undefined || rec.refreshToken === MCP_OAUTH_HOST_HELD_REFRESH_TOKEN) return { ok: false, reason: "needs_auth" };
      try {
        const t = ep.grant(name, rec.refreshToken);
        await o.store.write(o.account, encodeMcpOAuthTokenRecord({ ...rec, accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt, generation: rec.generation + 1 }));
        return { ok: true, generation: rec.generation + 1 };
      } catch {
        await o.store.remove(o.account);
        return { ok: false, reason: "needs_auth" };
      }
    };
    const sync = await startSignInSync({
      home, self: d.id, key: d.key, stores: { named, contract, mcp }, transport: d.transport, registry: d.registry, now: () => Date.now(),
      holdsLease: () => lease.holder === d.id,
      grants: {
        [CODEX]: o.codexGrant?.(name, named) ?? (async (account) => {
          if (hooks.hold) await hooks.hold;
          const m = JSON.parse((await named.get(account))!) as { refreshToken: string };
          const t = ep.grant(name, m.refreshToken);
          await named.set(account, JSON.stringify({ ...m, accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt }));
        }),
      },
      refreshMcp,
      more: () => [PLUGIN_ID, MCP_ID],
      timeouts: { reachMs: 300, askMs: 5_000, waitMs: 3_000, catchUpMs: 3_000 },
      log: (l) => logs.push(l),
    });
    stops.push(() => sync.close());
    const renewal = createOAuthRenewal({
      store: contract,
      registry: { get: () => PLUGIN_RECORD as never },
      // The grant below never fetches; this stands in for the plugin's pinned fetch.
      tokenFetch: () => async () => new Response(null, { status: 599 }),
      refresh: async (_url, _client, refreshToken) => {
        let t;
        try {
          t = ep.grant(name, refreshToken);
        } catch (e) {
          hooks.onRefused?.();
          throw e;
        }
        return { accessToken: t.accessToken, refreshToken: t.refreshToken, idToken: null, accountId: null, expiresAt: t.expiresAt };
      },
      route: (p, s, here) => sync.router.routePlugin(p, s, here),
      adoptNewer: (p, s) => sync.router.adoptNewerPlugin(p, s),
      onSignedOut: (p, s) => {
        signedOut.push(`${p}:${s}`);
      },
      log: (l) => logs.push(l),
    });
    sync.router.setPluginGrant((p, s) => renewal.renewHere(p, s));
    boxes.set(name, { name, d, home, named, contract, mcp, sync, renewal, logs, signedOut, hooks });
  }
  const at = (n: string) => boxes.get(n)!;
  /** Links two computers; after a computer comes back, the first dials may still fail fast, so it tries again. */
  const link = async (a: string, b: string) => {
    const end = Date.now() + 5_000;
    for (;;) {
      try {
        await at(a).d.transport.connect(at(b).d.id);
        return;
      } catch (e) {
        if (Date.now() > end) throw e;
        await Bun.sleep(50);
      }
    }
  };
  /** A Codex sign-in on this computer's own door. */
  const codexSignIn = async (n: string, expiresInMs?: number) => {
    const t = ep.mint(expiresInMs);
    await at(n).named.set(CODEX, JSON.stringify({ kind: "oauth", accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt, accountId: "acct-dummy" }));
    await at(n).sync.stream.changed(CODEX_ID);
    return t;
  };
  const codexOf = async (n: string) => {
    const raw = await at(n).named.get(CODEX);
    return raw === null ? null : (JSON.parse(raw) as { accessToken: string; refreshToken: string; expiresAt: number });
  };
  const pluginSignIn = async (n: string, expiresInMs?: number) => {
    const t = ep.mint(expiresInMs);
    await at(n).contract.set({ owner: { kind: "plugin", pluginId: PLUGIN }, name: PLUGIN_SECRET }, t.accessToken);
    await at(n).renewal.remember(PLUGIN, PLUGIN_SECRET, { accessToken: t.accessToken, refreshToken: t.refreshToken, idToken: null, accountId: null, expiresAt: t.expiresAt });
    await at(n).sync.stream.changed(PLUGIN_ID);
    return t;
  };
  const pluginOf = async (n: string) => {
    const token = await at(n).contract.get({ owner: { kind: "plugin", pluginId: PLUGIN }, name: PLUGIN_SECRET });
    const kept = await at(n).contract.get(oauthKeptRef(PLUGIN, PLUGIN_SECRET));
    const keptName = oauthKeptRef(PLUGIN, PLUGIN_SECRET).name;
    const keptSynced = (await at(n).contract.list({ kind: "device" })).find((m) => m.ref.name === keptName)?.synced;
    return { token: token?.value.reveal() ?? null, kept: kept === null ? null : (JSON.parse(kept.value.reveal()) as { refreshToken: string; expiresAt: number }), keptSynced };
  };
  const mcpSignIn = async (n: string, expiresInMs?: number) => {
    const t = ep.mint(expiresInMs);
    const serverUrl = "https://mcp.example/mcp";
    const issuer = "https://auth.example";
    await at(n).mcp.write(`mcp-oauth-client:${MCP.slice("mcp-oauth:".length)}`, encodeMcpOAuthClientRecord({ v: 1, kind: "mcp-oauth-client", serverUrl, issuer, clientId: "client-dummy", registeredVia: "dcr", redirectUri: "http://127.0.0.1:4567/callback" }));
    await at(n).mcp.write(MCP, encodeMcpOAuthTokenRecord({ v: 1, kind: "mcp-oauth", serverUrl, issuer, accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt, generation: 1 }));
    await at(n).sync.stream.changed(MCP_ID);
    return t;
  };
  const mcpOf = async (n: string) => {
    const raw = await at(n).mcp.read(MCP);
    return raw === null ? null : decodeMcpOAuthTokenRecord(raw);
  };
  /** Turns a computer off: no link reaches it. */
  const off = (n: string) => c.net.partition(at(n).d.key.publicKey);
  const on = (n: string) => c.net.heal(at(n).d.key.publicKey);
  return { c, ep, lease, at, link, codexSignIn, codexOf, pluginSignIn, pluginOf, mcpSignIn, mcpOf, off, on };
}

describe("a sign-in reaches the person's other environments, and one environment renews it", () => {
  test("A signs in, and B gets the sign-in with refresher = A", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const t = await w.codexSignIn("Studio");
    await waitFor(async () => (await w.codexOf("Laptop"))?.accessToken === t.accessToken);
    const studio = w.at("Studio").d.id;
    expect(w.at("Laptop").sync.source.refresherOf(CODEX_ID)).toBe(studio);
    expect(w.at("Studio").sync.source.refresherOf(CODEX_ID)).toBe(studio);
    expect(w.at("Laptop").sync.renewsOn({ store: "named", name: CODEX })).toEqual({ computer: "Studio", self: false });
    expect(w.at("Studio").sync.renewsOn({ store: "named", name: CODEX })).toEqual({ computer: "Studio", self: true });
    expect((await w.codexOf("Laptop"))?.refreshToken).toBe(t.refreshToken);
    expect(w.ep.posts).toEqual([]);
    ev("B names A as the refresher", w.at("Laptop").sync.source.refresherOf(CODEX_ID) === studio);
    ev("token endpoint posts", w.ep.posts.length);
  });

  test("a renewal on A reaches B at once", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    await w.codexSignIn("Studio");
    await waitFor(async () => (await w.codexOf("Laptop")) !== null);
    await w.at("Studio").sync.router.renewAccount(CODEX);
    const renewed = await w.codexOf("Studio");
    await waitFor(async () => (await w.codexOf("Laptop"))?.accessToken === renewed?.accessToken, 2_000);
    expect(w.ep.grantsBy("Studio")).toBe(1);
    expect(w.ep.postsBy("Laptop")).toBe(0);
    ev("grants by A", w.ep.grantsBy("Studio"));
    ev("posts by B", w.ep.postsBy("Laptop"));
  });

  test("B never calls the token endpoint: near expiry its credential broker asks A and gets the new token", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const first = await w.codexSignIn("Studio", 20_000);
    await waitFor(async () => (await w.codexOf("Laptop"))?.accessToken === first.accessToken);
    const laptop = w.at("Laptop");
    const broker = createHostCredentialBroker({
      secrets: laptop.named, keychainService: "moss-test-service",
      refreshers: { [CODEX]: (account) => laptop.sync.router.renewAccount(account) },
    });
    const resolve = broker.resolverFor({ accounts: new Set([CODEX]), mcpAccounts: new Map() });
    const answer = await resolve({ ref: { kind: "keychain", account: CODEX } } as never, { signal: new AbortController().signal });
    expect(answer.ok).toBe(true);
    const material = JSON.parse((answer as { material: string }).material) as { accessToken: string; refreshToken?: string };
    expect(material.accessToken).not.toBe(first.accessToken);
    expect(material.accessToken).toBe((await w.codexOf("Studio"))!.accessToken);
    // Never a refresh token to a session, as before.
    expect(material.refreshToken).toBeUndefined();
    expect(w.ep.grantsBy("Studio")).toBe(1);
    expect(w.ep.postsBy("Laptop")).toBe(0);
    ev("grants by A", w.ep.grantsBy("Studio"));
    ev("posts by B", w.ep.postsBy("Laptop"));
  });

  test("an internal job's 401 on B goes through store.refresh to A", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const first = await w.codexSignIn("Studio");
    await waitFor(async () => (await w.codexOf("Laptop"))?.accessToken === first.accessToken);
    const laptop = w.at("Laptop");
    // The internal jobs' store, as `buildInternalProvider` makes it with the router: the runtime's own 401 refresh asks
    // `store.refresh` and posts nothing (the token URL here is never dialled).
    const store = credentialStoreOverSecretStore(laptop.named, laptop.sync.router);
    expect(store.refresh).toBeDefined();
    const fresh = await refreshOauthMaterial({ store, ref: { kind: "keychain", account: CODEX }, tokenUrl: "http://127.0.0.1:9/never", clientId: "never" });
    expect(fresh.accessToken).not.toBe(first.accessToken);
    expect(fresh.accessToken).toBe((await w.codexOf("Studio"))!.accessToken);
    expect(w.ep.grantsBy("Studio")).toBe(1);
    expect(w.ep.postsBy("Laptop")).toBe(0);
    // A slot that isn't a sign-in answers what is stored, as `get` does.
    await laptop.named.set("openai:default", JSON.stringify({ kind: "api-key", key: "sk-dummy-1" }));
    expect(await store.refresh!({ kind: "keychain", account: "openai:default" })).toEqual({ kind: "api-key", key: "sk-dummy-1" });
    ev("grants by A", w.ep.grantsBy("Studio"));
    ev("posts by B", w.ep.postsBy("Laptop"));
  });
});

describe("the refresher is off", () => {
  test("A off, B holding the lease: B takes over and exactly one grant is made", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const first = await w.codexSignIn("Studio");
    await waitFor(async () => (await w.codexOf("Laptop"))?.accessToken === first.accessToken);
    w.off("Studio");
    await waitFor(() => !w.at("Laptop").d.transport.links().some((l) => l.peer === w.at("Studio").d.id && l.up));
    w.lease.holder = w.at("Laptop").d.id;
    await w.at("Laptop").sync.router.renewAccount(CODEX);
    expect(w.ep.posts.length).toBe(1);
    expect(w.ep.grantsBy("Laptop")).toBe(1);
    expect(w.at("Laptop").sync.source.refresherOf(CODEX_ID)).toBe(w.at("Laptop").d.id);
    expect(w.at("Laptop").sync.renewsOn({ store: "named", name: CODEX })).toEqual({ computer: "Laptop", self: true });
    // A comes back and takes B's version and role, with no grant of its own.
    w.on("Studio");
    await w.link("Laptop", "Studio");
    const now = (await w.codexOf("Laptop"))!;
    await waitFor(async () => (await w.codexOf("Studio"))?.accessToken === now.accessToken);
    expect(w.at("Studio").sync.source.refresherOf(CODEX_ID)).toBe(w.at("Laptop").d.id);
    await w.at("Studio").sync.router.renewAccount(CODEX);
    expect(w.ep.postsBy("Studio")).toBe(0);
    ev("posts in all", w.ep.posts.length);
    ev("grants by B", w.ep.grantsBy("Laptop"));
    ev("posts by A after it came back", w.ep.postsBy("Studio"));
  });

  test("A off, no lease: zero grants from B and renewsOn.waiting is off", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const first = await w.codexSignIn("Studio");
    await waitFor(async () => (await w.codexOf("Laptop"))?.accessToken === first.accessToken);
    w.off("Studio");
    await waitFor(() => !w.at("Laptop").d.transport.links().some((l) => l.peer === w.at("Studio").d.id && l.up));
    w.lease.holder = w.at("Studio").d.id;
    await expect(w.at("Laptop").sync.router.renewAccount(CODEX)).rejects.toThrow("which is off");
    expect(w.ep.posts).toEqual([]);
    expect(w.at("Laptop").sync.renewsOn({ store: "named", name: CODEX })).toEqual({ computer: "Studio", self: false, waiting: "off", id: CODEX_ID });
    expect((await w.codexOf("Laptop"))?.accessToken).toBe(first.accessToken);
    ev("posts in all", w.ep.posts.length);
    ev("B shows waiting off", w.at("Laptop").sync.renewsOn({ store: "named", name: CODEX })?.waiting === "off");
  });

  test("B signs in again: B becomes the refresher, and A adopts it on reconnect with no grant", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    await w.codexSignIn("Studio");
    await waitFor(async () => (await w.codexOf("Laptop")) !== null);
    w.off("Studio");
    await waitFor(() => !w.at("Laptop").d.transport.links().some((l) => l.peer === w.at("Studio").d.id && l.up));
    const again = await w.codexSignIn("Laptop");
    expect(w.at("Laptop").sync.source.refresherOf(CODEX_ID)).toBe(w.at("Laptop").d.id);
    w.on("Studio");
    await w.link("Laptop", "Studio");
    await waitFor(async () => (await w.codexOf("Studio"))?.accessToken === again.accessToken);
    expect(w.at("Studio").sync.source.refresherOf(CODEX_ID)).toBe(w.at("Laptop").d.id);
    expect(w.at("Studio").sync.renewsOn({ store: "named", name: CODEX })).toEqual({ computer: "Laptop", self: false });
    expect(w.ep.posts).toEqual([]);
    ev("posts in all", w.ep.posts.length);
    ev("A names B as the refresher", w.at("Studio").sync.source.refresherOf(CODEX_ID) === w.at("Laptop").d.id);
  });
});

describe("a dead refresh token", () => {
  test("A's invalid_grant while B holds a newer version: A adopts it with no sign-out", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const first = await w.pluginSignIn("Studio");
    await waitFor(async () => (await w.pluginOf("Laptop")).token === first.accessToken);
    // B signs in again; its push is held on the way to A, and the provider ends A's token family.
    const pair = [w.at("Laptop").d.key.publicKey, w.at("Studio").d.key.publicKey] as const;
    w.c.net.mute(...pair);
    const again = await w.pluginSignIn("Laptop");
    w.ep.kill(first.refreshToken);
    // A still renews it in its own view (its grant, past the router's catch-up): the grant is refused, the held push is
    // let through at that moment, and A takes what Laptop holds and signs nothing out.
    w.at("Studio").hooks.onRefused = () => w.c.net.unmute(...pair);
    expect(await w.at("Studio").renewal.renewHere(PLUGIN, PLUGIN_SECRET)).toBe("renewed");
    expect(w.ep.posts.filter((p) => !p.ok).map((p) => p.by)).toEqual(["Studio"]);
    expect(w.at("Studio").signedOut).toEqual([]);
    const a = await w.pluginOf("Studio");
    expect(a.token).toBe(again.accessToken);
    expect(a.kept?.refreshToken).toBe(again.refreshToken);
    expect(w.at("Studio").sync.source.refresherOf(PLUGIN_ID)).toBe(w.at("Laptop").d.id);
    expect((await w.pluginOf("Laptop")).token).toBe(again.accessToken);
    ev("refused grants by A", w.ep.posts.filter((p) => !p.ok && p.by === "Studio").length);
    ev("sign-outs on A", w.at("Studio").signedOut.length);
  });

  test("the refresher's invalid_grant with no newer version anywhere: a sign-out that reaches B", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const first = await w.pluginSignIn("Studio");
    await waitFor(async () => (await w.pluginOf("Laptop")).token === first.accessToken);
    w.ep.kill(first.refreshToken);
    expect(await w.at("Studio").renewal.renew(PLUGIN, PLUGIN_SECRET)).toBe("refused");
    expect(w.at("Studio").signedOut).toEqual([`${PLUGIN}:${PLUGIN_SECRET}`]);
    expect(await w.pluginOf("Studio")).toEqual({ token: null, kept: null, keptSynced: undefined });
    await waitFor(async () => (await w.pluginOf("Laptop")).token === null);
    expect((await w.pluginOf("Laptop")).kept).toBeNull();
    expect(w.at("Laptop").sync.stream.meta(PLUGIN_ID)?.deleted).toBe(true);
    expect(w.ep.postsBy("Laptop")).toBe(0);
    ev("sign-outs on A", w.at("Studio").signedOut.length);
    ev("B holds the removal", w.at("Laptop").sync.stream.meta(PLUGIN_ID)?.deleted === true);
    ev("posts by B", w.ep.postsBy("Laptop"));
  });
});

describe("plugin and MCP sign-ins", () => {
  test("a plugin oauth-pkce sign-in syncs with its renewal material, and B near expiry renews through A", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const first = await w.pluginSignIn("Studio", 30_000);
    await waitFor(async () => (await w.pluginOf("Laptop")).token === first.accessToken);
    const b = await w.pluginOf("Laptop");
    expect(b.kept?.refreshToken).toBe(first.refreshToken);
    // On B the renewal material is a device item, never synced on.
    expect(b.keptSynced).toBe(false);
    // B's keyed token source finds it near expiry: A renews, B gets the new token.
    const t = await w.at("Laptop").renewal.tokens(PLUGIN, PLUGIN_SECRET).current();
    const studio = await w.pluginOf("Studio");
    expect(studio.token).not.toBe(first.accessToken);
    expect(t?.value).toBe(studio.token!);
    expect(w.ep.grantsBy("Studio")).toBe(1);
    expect(w.ep.postsBy("Laptop")).toBe(0);
    ev("B keeps the renewal material as a device item", b.keptSynced === false);
    ev("grants by A", w.ep.grantsBy("Studio"));
    ev("posts by B", w.ep.postsBy("Laptop"));
  });

  test("an MCP sign-in syncs with its registration; on B the in-process view holds no refresh token and the broker's refresh goes to A", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const first = await w.mcpSignIn("Studio");
    await waitFor(async () => (await w.mcpOf("Laptop"))?.accessToken === first.accessToken);
    const laptop = w.at("Laptop");
    expect(await laptop.mcp.read("mcp-oauth-client:0123456789abcdef")).toBe(await w.at("Studio").mcp.read("mcp-oauth-client:0123456789abcdef"));
    const view = laptop.sync.router.mcpStore(laptop.mcp);
    expect(decodeMcpOAuthTokenRecord((await view.read(MCP))!).refreshToken).toBe(MCP_OAUTH_HOST_HELD_REFRESH_TOKEN);
    expect(decodeMcpOAuthTokenRecord((await w.at("Studio").sync.router.mcpStore(w.at("Studio").mcp).read(MCP))!).refreshToken).toBe(first.refreshToken);
    const broker = createHostCredentialBroker({
      secrets: laptop.named, keychainService: "moss-test-service", mcpOAuthStore: view,
      refreshMcp: (o) => laptop.sync.router.refreshMcp(o),
    });
    const ask = broker.mcpRefresherFor({ accounts: new Set(), mcpAccounts: new Map([[MCP, new Set(["fish"])]]) });
    expect(await (ask as (r: unknown, o: unknown) => Promise<unknown>)({ server: "fish", account: MCP, generation: 1 }, { signal: new AbortController().signal })).toEqual({ ok: true });
    const b = (await w.mcpOf("Laptop"))!;
    expect(b.generation).toBe(2);
    expect(b.accessToken).toBe((await w.mcpOf("Studio"))!.accessToken);
    expect(w.ep.grantsBy("Studio")).toBe(1);
    expect(w.ep.postsBy("Laptop")).toBe(0);
    ev("grants by A", w.ep.grantsBy("Studio"));
    ev("posts by B", w.ep.postsBy("Laptop"));
  });
});

describe("every renewal seam goes through the refresher", () => {
  test("an internal job's 401 on B, through the internal router, is renewed on A: B posts no grant", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const first = await w.codexSignIn("Studio");
    await waitFor(async () => (await w.codexOf("Laptop"))?.accessToken === first.accessToken);
    const fake = await codexFake.startCodexFake({ scenarios: { "gpt-6-luna": [openaiResponsesFake.responsesStream({ text: ["Codex Title"] })] }, requireRefreshFor: ["gpt-6-luna"] });
    stops.push(() => fake.close());
    const laptop = w.at("Laptop");
    const view = createInternalProviderView({ secrets: laptop.named, log: () => {} });
    await view.refresh();
    const router = createInternalRouter({ view, secrets: laptop.named, renewal: laptop.sync.router, testBackendUrl: (id) => (id === "codex-oauth" ? fake.url : undefined), log: () => {} });
    const call = router.resolve("titles.model", Settings.parse({ schemaVersion: 3, provider: { model: "codex-oauth/gpt-6.1-terra" } }));
    if (isInternalRefusal(call)) throw new Error(`refused: ${call.reason}`);
    const out: string[] = [];
    for await (const e of call.provider.streamTurn({ model: call.model, instructions: "t", input: [{ type: "message", role: "user", content: "hi" }], tools: [] })) {
      if (e.type === "text_delta") out.push(e.delta);
      if (e.type === "error") throw new Error(`provider error: ${e.code}`);
    }
    expect(out.join("")).toBe("Codex Title");
    // The 401 was answered with the token A renewed, and nothing reached the fake's own token route.
    const renewed = (await w.codexOf("Studio"))!.accessToken;
    expect(fake.bearers.length).toBe(2);
    expect(fake.bearers[0] === first.accessToken && fake.bearers[1] === renewed).toBe(true);
    const fakeTokenPosts = fake.requests.filter((r) => r.path === "/oauth/token").length;
    expect(fakeTokenPosts).toBe(0);
    expect(w.ep.grantsBy("Studio")).toBe(1);
    expect(w.ep.postsBy("Laptop")).toBe(0);
    ev("B's retry carried A's renewed token", fake.bearers[1] === renewed);
    ev("grants B posted to the backend's token route", fakeTokenPosts);
    ev("grants by A", w.ep.grantsBy("Studio"));
    ev("posts by B", w.ep.postsBy("Laptop"));
  });

  test("the mcp.list probe's in-process refresh on B posts nothing: the shared view holds no refresh token, and a token near expiry is renewed on A first", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const first = await w.mcpSignIn("Studio", 20_000);
    await waitFor(async () => (await w.mcpOf("Laptop"))?.accessToken === first.accessToken);
    const laptop = w.at("Laptop");
    const view = laptop.sync.router.mcpStore(laptop.mcp);
    // One instance per store, so the agent runtime's single-flight (keyed on the store object) is shared.
    expect(laptop.sync.router.mcpStore(laptop.mcp)).toBe(view);
    let fetched = 0;
    // The agent runtime's own refresh, as the probe's in-process session provider runs it.
    const r = await refreshMcpOAuthToken({ account: MCP, store: view, fetch: (async () => {
      fetched++;
      return new Response(null, { status: 500 });
    }) as unknown as typeof fetch });
    expect(r).toEqual({ ok: false, reason: "needs_auth" });
    expect(fetched).toBe(0);
    expect((await w.mcpOf("Laptop"))!.accessToken).toBe((await w.mcpOf("Studio"))!.accessToken);
    expect(w.ep.grantsBy("Studio")).toBe(1);
    expect(w.ep.postsBy("Laptop")).toBe(0);
    ev("requests B's in-process refresh sent", fetched);
    ev("grants by A", w.ep.grantsBy("Studio"));
    ev("posts by B", w.ep.postsBy("Laptop"));
  });

  test("a provider built outside the daemon (the CLI's provider-smoke, through createProvider's renewal) never renews: its 401 posts no grant", async () => {
    const fake = await codexFake.startCodexFake({ scenarios: { "gpt-6-luna": [openaiResponsesFake.responsesStream({ text: ["Codex Title"] })] }, requireRefreshFor: ["gpt-6-luna"] });
    stops.push(() => fake.close());
    const secrets = new NamedStore();
    const t = new FakeTokenEndpoint().mint();
    await secrets.set(CODEX, JSON.stringify({ kind: "oauth", accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt }));
    // The same builder and renewal `createProvider` uses; the test seam points its token route at the fake too.
    const provider = createCodexOauthRuntimeProvider(secrets, fake.url, undefined, NO_RENEWAL_HERE);
    let failed = false;
    let text = "";
    try {
      for await (const e of provider.streamTurn({ model: "gpt-6-luna", instructions: "t", input: [{ type: "message", role: "user", content: "hi" }], tools: [] })) {
        if (e.type === "text_delta") text += e.delta;
        if (e.type === "error") failed = true;
      }
    } catch {
      failed = true;
    }
    const tokenPosts = fake.requests.filter((r) => r.path === "/oauth/token").length;
    expect(failed).toBe(true);
    expect(text).toBe("");
    expect(tokenPosts).toBe(0);
    expect(JSON.parse((await secrets.get(CODEX))!).refreshToken === t.refreshToken).toBe(true);
    ev("the turn failed instead of renewing", failed);
    ev("grants posted to the token route", tokenPosts);
  });

  test("xAI's sign-in syncs with A as its refresher; with no grant registered no environment renews it", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const t = w.ep.mint(20_000);
    const material = JSON.stringify({ kind: "oauth", accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt });
    await w.at("Studio").named.set(XAI, material);
    await w.at("Studio").sync.stream.changed(`named:${XAI}`);
    await waitFor(async () => (await w.at("Laptop").named.get(XAI)) === material);
    expect(w.at("Laptop").sync.source.refresherOf(`named:${XAI}`)).toBe(w.at("Studio").d.id);
    await w.at("Laptop").sync.router.renewAccount(XAI);
    await w.at("Studio").sync.router.renewAccount(XAI);
    expect(w.ep.posts.length).toBe(0);
    expect(await w.at("Laptop").named.get(XAI)).toBe(material);
    // Nobody has a grant for it: no "Renews on" row.
    expect(w.at("Laptop").sync.renewsOn({ store: "named", name: XAI })).toBeUndefined();
    ev("B shows a Renews-on row for xAI", w.at("Laptop").sync.renewsOn({ store: "named", name: XAI }) !== undefined);
    ev("B names A as the refresher", w.at("Laptop").sync.source.refresherOf(`named:${XAI}`) === w.at("Studio").d.id);
    ev("token endpoint posts", w.ep.posts.length);
  });
});

describe("a renewal in the air", () => {
  /** A gate a computer's Codex grant waits at. */
  const gate = () => {
    let open!: () => void;
    const p = new Promise<void>((r) => (open = r));
    return { p, open };
  };

  test("hand-over waits for a grant in the air: the environment taking over never posts the token it spent", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    await w.codexSignIn("Studio");
    await waitFor(async () => (await w.codexOf("Laptop")) !== null);
    const g = gate();
    w.at("Studio").hooks.hold = g.p;
    const renewing = w.at("Studio").sync.router.renewAccount(CODEX);
    await Bun.sleep(20);
    const handing = w.at("Studio").sync.router.handOver();
    // Laptop renews as soon as it is the refresher; the held grant is let go a little later.
    setTimeout(g.open, 150);
    const laptopId = w.at("Laptop").d.id;
    await waitFor(() => w.at("Laptop").sync.source.refresherOf(CODEX_ID) === laptopId);
    await w.at("Laptop").sync.router.renewAccount(CODEX);
    await Promise.all([renewing, handing]);
    expect(w.ep.grantsBy("Studio")).toBe(1);
    expect(w.ep.grantsBy("Laptop")).toBe(1);
    expect(w.ep.reused()).toEqual([]);
    ev("grants by A", w.ep.grantsBy("Studio"));
    ev("grants by B", w.ep.grantsBy("Laptop"));
    ev("refresh tokens posted twice", w.ep.reused().length);
  });

  test("a claim and an ask at the same moment make one grant", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    await w.codexSignIn("Studio");
    await waitFor(async () => (await w.codexOf("Laptop")) !== null);
    const studio = w.at("Studio").d.id;
    const laptop = w.at("Laptop");
    await laptop.d.registry.revoke(studio);
    const g = gate();
    laptop.hooks.hold = g.p;
    const claiming = laptop.sync.router.claimFrom(studio);
    await waitFor(() => laptop.sync.source.refresherOf(CODEX_ID) === laptop.d.id);
    const asking = laptop.sync.router.renewAccount(CODEX);
    await Bun.sleep(30);
    g.open();
    await Promise.all([claiming, asking]);
    expect(w.ep.posts.length).toBe(1);
    ev("token endpoint posts", w.ep.posts.length);
  });

  test("a revoked refresher is never taken over by the lease holder: only the revoking environment renews", async () => {
    const w = await world(["Studio", "Laptop", "Server"]);
    await w.link("Studio", "Laptop");
    await w.link("Studio", "Server");
    await w.link("Laptop", "Server");
    await w.codexSignIn("Studio");
    await waitFor(async () => (await w.codexOf("Laptop")) !== null && (await w.codexOf("Server")) !== null);
    const studio = w.at("Studio").d.id;
    await w.at("Laptop").d.registry.revoke(studio);
    await w.at("Server").d.registry.revoke(studio);
    w.lease.holder = w.at("Server").d.id;
    // The lease holder can't reach the revoked refresher: it doesn't take over (its ask fails, or joins the claim).
    const [claimed] = await Promise.allSettled([w.at("Laptop").sync.router.claimFrom(studio), w.at("Server").sync.router.renewAccount(CODEX)]);
    expect(claimed.status).toBe("fulfilled");
    expect(w.ep.posts.length).toBe(1);
    expect(w.ep.grantsBy("Laptop")).toBe(1);
    const renewed = (await w.codexOf("Laptop"))!.accessToken;
    await waitFor(async () => (await w.codexOf("Server"))?.accessToken === renewed);
    expect(w.at("Server").sync.source.refresherOf(CODEX_ID)).toBe(w.at("Laptop").d.id);
    ev("token endpoint posts", w.ep.posts.length);
    ev("grants by the lease holder", w.ep.grantsBy("Server"));
  });

  test("a takeover that meets a dead token signs nothing out, gives the role back, and adopts the newer sign-in when it shows up", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const first = await w.codexSignIn("Studio");
    await waitFor(async () => (await w.codexOf("Laptop"))?.accessToken === first.accessToken);
    w.off("Studio");
    await waitFor(() => !w.at("Laptop").d.transport.links().some((l) => l.peer === w.at("Studio").d.id && l.up));
    // Cut off, Studio signs in again, and the provider ends the old token family.
    const again = await w.codexSignIn("Studio");
    w.ep.kill(first.refreshToken);
    w.lease.holder = w.at("Laptop").d.id;
    await expect(w.at("Laptop").sync.router.renewAccount(CODEX)).rejects.toThrow("which is off");
    // Tried once: the same dead token is not posted again.
    await expect(w.at("Laptop").sync.router.renewAccount(CODEX)).rejects.toThrow("which is off");
    expect(w.ep.posts.length).toBe(1);
    expect(w.ep.posts[0]!.ok).toBe(false);
    expect((await w.codexOf("Laptop"))?.accessToken).toBe(first.accessToken);
    expect(w.at("Laptop").sync.source.refresherOf(CODEX_ID)).toBe(w.at("Studio").d.id);
    expect(w.at("Laptop").sync.renewsOn({ store: "named", name: CODEX })?.waiting).toBe("off");
    w.on("Studio");
    await w.link("Laptop", "Studio");
    await waitFor(async () => (await w.codexOf("Laptop"))?.accessToken === again.accessToken);
    expect(w.at("Laptop").sync.source.refresherOf(CODEX_ID)).toBe(w.at("Studio").d.id);
    ev("token endpoint posts", w.ep.posts.length);
    ev("B kept the sign-in", (await w.codexOf("Laptop")) !== null);
    ev("B adopted the newer sign-in", (await w.codexOf("Laptop"))?.accessToken === again.accessToken);
  });
});

describe("Renew here instead (the person's button on a row whose renewing environment is off)", () => {
  /** Studio signs in to Codex and the plugin; Laptop has both; then Studio is off and Laptop holds no main lease. */
  const studioOff = async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const codex = await w.codexSignIn("Studio");
    const plugin = await w.pluginSignIn("Studio");
    await waitFor(async () => (await w.codexOf("Laptop"))?.accessToken === codex.accessToken && (await w.pluginOf("Laptop")).token === plugin.accessToken);
    w.off("Studio");
    await waitFor(() => !w.at("Laptop").d.transport.links().some((l) => l.peer === w.at("Studio").d.id && l.up));
    w.lease.holder = w.at("Studio").d.id;
    await expect(w.at("Laptop").sync.router.renewAccount(CODEX)).rejects.toThrow("which is off");
    return { w, codex, plugin };
  };

  test("the click renews on Laptop, and Laptop renews it from then on (renewsOn self)", async () => {
    const { w } = await studioOff();
    const laptop = w.at("Laptop");
    expect(laptop.sync.renewsOn({ store: "named", name: CODEX })).toEqual({ computer: "Studio", self: false, waiting: "off", id: CODEX_ID });
    expect(laptop.sync.renewsOn({ store: "plugin", pluginId: PLUGIN, name: PLUGIN_SECRET })?.id).toBe(PLUGIN_ID);
    expect(await laptop.sync.router.renewHere(CODEX_ID)).toBe("renewed");
    expect(await laptop.sync.router.renewHere(PLUGIN_ID)).toBe("renewed");
    expect(w.ep.posts.length).toBe(2);
    expect(w.ep.grantsBy("Laptop")).toBe(2);
    expect(laptop.sync.source.refresherOf(CODEX_ID)).toBe(laptop.d.id);
    expect(laptop.sync.source.refresherOf(PLUGIN_ID)).toBe(laptop.d.id);
    expect(laptop.sync.renewsOn({ store: "named", name: CODEX })).toEqual({ computer: "Laptop", self: true });
    expect(laptop.sync.renewsOn({ store: "plugin", pluginId: PLUGIN, name: PLUGIN_SECRET })).toEqual({ computer: "Laptop", self: true });
    // Its own renewals from now on post here, with no lease.
    await laptop.sync.router.renewAccount(CODEX);
    expect(w.ep.grantsBy("Laptop")).toBe(3);
    ev("grants by Laptop", w.ep.grantsBy("Laptop"));
    ev("Laptop renews Codex and the plugin", laptop.sync.renewsOn({ store: "named", name: CODEX })?.self === true && laptop.sync.renewsOn({ store: "plugin", pluginId: PLUGIN, name: PLUGIN_SECRET })?.self === true);
  });

  test("Studio coming back takes the newer record and never renews its old token", async () => {
    const { w, codex, plugin } = await studioOff();
    const laptop = w.at("Laptop");
    expect(await laptop.sync.router.renewHere(CODEX_ID)).toBe("renewed");
    expect(await laptop.sync.router.renewHere(PLUGIN_ID)).toBe("renewed");
    const now = { codex: (await w.codexOf("Laptop"))!.accessToken, plugin: (await w.pluginOf("Laptop")).token };
    w.on("Studio");
    await w.link("Laptop", "Studio");
    await waitFor(async () => (await w.codexOf("Studio"))?.accessToken === now.codex && (await w.pluginOf("Studio")).token === now.plugin);
    const studio = w.at("Studio");
    expect(studio.sync.source.refresherOf(CODEX_ID)).toBe(laptop.d.id);
    expect(studio.sync.source.refresherOf(PLUGIN_ID)).toBe(laptop.d.id);
    // Studio's own seams now go to Laptop: Studio posts nothing, and its old refresh tokens are never posted again.
    await studio.sync.router.renewAccount(CODEX);
    expect(await studio.renewal.renew(PLUGIN, PLUGIN_SECRET)).toBe("renewed");
    expect(w.ep.postsBy("Studio")).toBe(0);
    expect(w.ep.posts.filter((p) => p.refreshToken === codex.refreshToken || p.refreshToken === plugin.refreshToken).length).toBe(2);
    expect(studio.signedOut).toEqual([]);
    ev("posts by Studio after it came back", w.ep.postsBy("Studio"));
    ev("Studio names Laptop as the refresher", studio.sync.source.refresherOf(CODEX_ID) === laptop.d.id && studio.sync.source.refresherOf(PLUGIN_ID) === laptop.d.id);
  });

  test("a dead token renews nothing, keeps the sign-in, answers sign-in, and a second click posts nothing", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const first = await w.codexSignIn("Studio");
    const firstPlugin = await w.pluginSignIn("Studio");
    await waitFor(async () => (await w.codexOf("Laptop"))?.accessToken === first.accessToken && (await w.pluginOf("Laptop")).token === firstPlugin.accessToken);
    w.off("Studio");
    await waitFor(() => !w.at("Laptop").d.transport.links().some((l) => l.peer === w.at("Studio").d.id && l.up));
    // Cut off, Studio renewed both meanwhile (a sign-in again here): the tokens Laptop holds are dead.
    const again = await w.codexSignIn("Studio");
    const againPlugin = await w.pluginSignIn("Studio");
    w.ep.kill(first.refreshToken);
    w.ep.kill(firstPlugin.refreshToken);
    const laptop = w.at("Laptop");
    for (let i = 0; i < 2; i++) {
      expect(await laptop.sync.router.renewHere(CODEX_ID)).toBe("sign-in");
      expect(await laptop.sync.router.renewHere(PLUGIN_ID)).toBe("sign-in");
    }
    // One refused post each, on the first click only; the role stays Studio's and nothing is signed out.
    expect(w.ep.posts.map((p) => p.ok)).toEqual([false, false]);
    expect(laptop.signedOut).toEqual([]);
    expect((await w.codexOf("Laptop"))?.accessToken).toBe(first.accessToken);
    expect((await w.pluginOf("Laptop")).token).toBe(firstPlugin.accessToken);
    expect(laptop.sync.source.refresherOf(CODEX_ID)).toBe(w.at("Studio").d.id);
    expect(laptop.sync.renewsOn({ store: "named", name: CODEX })).toEqual({ computer: "Studio", self: false, waiting: "off", id: CODEX_ID });
    // Studio back: Laptop takes the newer sign-ins.
    w.on("Studio");
    await w.link("Laptop", "Studio");
    await waitFor(async () => (await w.codexOf("Laptop"))?.accessToken === again.accessToken && (await w.pluginOf("Laptop")).token === againPlugin.accessToken);
    ev("token endpoint posts", w.ep.posts.length);
    ev("sign-outs on Laptop", laptop.signedOut.length);
    ev("Laptop adopted Studio's newer sign-ins", (await w.codexOf("Laptop"))?.accessToken === again.accessToken);
  });

  test("Codex through the daemon's own grant (the provider runtime's refresh): a dead token answers sign-in, and a second click posts nothing", async () => {
    // A token endpoint that refuses every refresh token as dead (400 invalid_grant), counting its posts.
    let posts = 0;
    const stub = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => { posts++; await req.text(); return Response.json({ error: "invalid_grant" }, { status: 400 }); } });
    stops.push(() => stub.stop(true));
    const tokenUrl = `http://127.0.0.1:${stub.port}/oauth/token`;
    const w = await world(["Studio", "Laptop"], {
      codexGrant: (name, named) => (name === "Laptop" ? oauthMaterialGrant({ store: credentialStoreOverSecretStore(named), tokenUrl, clientId: "client-dummy" }) : undefined),
    });
    await w.link("Studio", "Laptop");
    const first = await w.codexSignIn("Studio");
    await waitFor(async () => (await w.codexOf("Laptop"))?.accessToken === first.accessToken);
    w.off("Studio");
    await waitFor(() => !w.at("Laptop").d.transport.links().some((l) => l.peer === w.at("Studio").d.id && l.up));
    w.lease.holder = w.at("Studio").d.id;
    const laptop = w.at("Laptop");
    expect(await laptop.sync.router.renewHere(CODEX_ID)).toBe("sign-in");
    expect(await laptop.sync.router.renewHere(CODEX_ID)).toBe("sign-in");
    expect(posts).toBe(1);
    expect(laptop.sync.source.refresherOf(CODEX_ID)).toBe(w.at("Studio").d.id);
    expect((await w.codexOf("Laptop"))?.accessToken).toBe(first.accessToken);
    ev("posts to the token endpoint after two clicks", posts);
    ev("Laptop kept the sign-in", (await w.codexOf("Laptop")) !== null);
  });

  test("before the sign-in sync is up, or without it, the click posts nothing", async () => {
    const { w } = await studioOff();
    const laptop = w.at("Laptop");
    const gate = new SignInGate({ home: laptop.home, self: () => laptop.d.id, waitMs: 50, granted: [CODEX] });
    expect(await gate.renewHere(CODEX_ID)).toBe("failed");
    gate.settle(undefined);
    expect(await gate.renewHere(PLUGIN_ID)).toBe("failed");
    expect(w.ep.posts.length).toBe(0);
    // With the sync up it goes through the router.
    const up = new SignInGate({ home: laptop.home, self: () => laptop.d.id, granted: [CODEX] });
    up.settle(laptop.sync);
    expect(await up.renewHere(CODEX_ID)).toBe("renewed");
    expect(w.ep.grantsBy("Laptop")).toBe(1);
    ev("posts without the sync", 0);
    ev("grants by Laptop with the sync up", w.ep.grantsBy("Laptop"));
  });

  test("a bot, a plugin layer and a link caller are refused; the person's app works", async () => {
    const { w } = await studioOff();
    const laptop = w.at("Laptop");
    const spec = MOSS_METHODS.get("signins.renewHere")!;
    expect([...spec.roles].sort()).toEqual(["app", "cli"]);
    expect(spec.userOnly).toBe(true);
    const user = { kind: "user", client: "app" } as const;
    const bot = { kind: "session", sessionId: "s_alpha", sessionKind: "bot", bot: "alpha" } as const;
    const plugin = { kind: "plugin", pluginId: "acme/fish" } as const;
    const peer = { kind: "peer", device: w.at("Studio").d.id } as const;
    // The gate: a layer and a link caller may not call it at all, a bot's session on the CLI is not the user.
    expect(gateMossRequest("layer", plugin as never, spec.name)?.code).toBeDefined();
    expect(gateMossRequest("peer", peer as never, spec.name)?.code).toBeDefined();
    expect(gateMossRequest("bridge", { kind: "session", sessionId: "s_agent", sessionKind: "agent" } as never, spec.name)?.code).toBeDefined();
    expect(gateMossRequest("cli", bot as never, spec.name)?.code).toBeDefined();
    expect(gateMossRequest("app", user as never, spec.name)).toBeNull();
    expect(gateMossRequest("cli", { kind: "user", client: "cli" } as never, spec.name)).toBeNull();
    // The handler itself refuses any caller but the user.
    const gate = new SignInGate({ home: laptop.home, self: () => laptop.d.id, granted: [CODEX] });
    gate.settle(laptop.sync);
    const h = signInMethods(gate)[spec.name]!;
    for (const caller of [bot, plugin, peer]) await expect(h({ id: CODEX_ID }, { caller: caller as never })).rejects.toThrow("only the user");
    expect(w.ep.posts.length).toBe(0);
    await expect(h({ id: "not-a-sign-in" }, { caller: user as never })).rejects.toThrow();
    expect(await h({ id: CODEX_ID }, { caller: user as never })).toEqual({ state: "renewed" });
    expect(w.ep.grantsBy("Laptop")).toBe(1);
    ev("posts by refused callers", 0);
    ev("grants after the person's click", w.ep.grantsBy("Laptop"));
  });
});

describe("the stores tell the stream", () => {
  test("sign-ins made through the stores' own doors (no changed call) reach the other computer: Codex, a plugin's, an MCP server's", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const studio = w.at("Studio");
    const t1 = w.ep.mint();
    await studio.named.set(CODEX, JSON.stringify({ kind: "oauth", accessToken: t1.accessToken, refreshToken: t1.refreshToken, expiresAt: t1.expiresAt }));
    const t2 = w.ep.mint();
    await studio.contract.set({ owner: { kind: "plugin", pluginId: PLUGIN }, name: PLUGIN_SECRET }, t2.accessToken);
    await studio.renewal.remember(PLUGIN, PLUGIN_SECRET, { accessToken: t2.accessToken, refreshToken: t2.refreshToken, idToken: null, accountId: null, expiresAt: t2.expiresAt });
    const t3 = w.ep.mint();
    await studio.mcp.write(MCP, encodeMcpOAuthTokenRecord({ v: 1, kind: "mcp-oauth", serverUrl: "https://mcp.example/mcp", issuer: "https://auth.example", accessToken: t3.accessToken, refreshToken: t3.refreshToken, expiresAt: t3.expiresAt, generation: 1 }));
    await waitFor(async () => (await w.codexOf("Laptop"))?.accessToken === t1.accessToken && (await w.pluginOf("Laptop")).kept?.refreshToken === t2.refreshToken && (await w.mcpOf("Laptop"))?.accessToken === t3.accessToken);
    const laptopRefresher = [CODEX_ID, PLUGIN_ID, MCP_ID].every((id) => w.at("Laptop").sync.source.refresherOf(id) === studio.d.id);
    expect(laptopRefresher).toBe(true);
    // A sign-out through a door reaches it too.
    await studio.named.delete(CODEX);
    await waitFor(async () => (await w.codexOf("Laptop")) === null);
    ev("B got all three sign-ins with A renewing them", laptopRefresher);
    ev("B's Codex sign-in removed with A's", (await w.codexOf("Laptop")) === null);
  });
});

describe("before the sign-in sync is up, or without it", () => {
  /** B holding A's three sign-ins (its recorded role for each: A). */
  const synced = async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    await w.codexSignIn("Studio");
    await w.pluginSignIn("Studio");
    await w.mcpSignIn("Studio");
    await waitFor(async () => (await w.codexOf("Laptop")) !== null && (await w.pluginOf("Laptop")).kept !== null && (await w.mcpOf("Laptop")) !== null);
    return w;
  };
  /** Each seam of the gate on `n`, every local grant counted: what was posted, and what each seam answered. */
  const tryAll = async (w: Awaited<ReturnType<typeof world>>, n: string, gate: SignInGate) => {
    let local = 0;
    const box = w.at(n);
    const codex = await gate.renewAccount(CODEX, async () => { local++; }).then(() => "renewed", (e: { code?: string }) => e.code ?? "error");
    const mcp = await gate.refreshMcp({ account: MCP, store: box.mcp, generation: 1 }, async () => { local++; return { ok: true, generation: 2 }; });
    const plugin = await gate.routePlugin(PLUGIN, PLUGIN_SECRET, async () => { local++; return "renewed"; });
    return { local, codex, mcp, plugin };
  };

  test("an environment another one renews for (recorded role = A), with the sync not up or after a failed start: zero posts", async () => {
    const w = await synced();
    const laptop = w.at("Laptop");
    // Not up yet (the wait is short here), then a start that failed.
    const waiting = new SignInGate({ home: laptop.home, self: () => laptop.d.id, waitMs: 50, granted: [CODEX] });
    const failed = new SignInGate({ home: laptop.home, self: () => laptop.d.id, granted: [CODEX] });
    failed.settle(undefined);
    let localTried = 0;
    let readersSawRefreshToken = false;
    for (const gate of [waiting, failed]) {
      const r = await tryAll(w, "Laptop", gate);
      localTried += r.local;
      expect(r).toEqual({ local: 0, codex: "offline", mcp: { ok: false, reason: "transient" }, plugin: "failed" });
      // The readers' view holds no refresh token for it, and the row says it waits for its refresher.
      const seen = decodeMcpOAuthTokenRecord((await gate.mcpStore(laptop.mcp).read(MCP))!).refreshToken;
      if (seen !== MCP_OAUTH_HOST_HELD_REFRESH_TOKEN) readersSawRefreshToken = true;
      expect(seen).toBe(MCP_OAUTH_HOST_HELD_REFRESH_TOKEN);
      expect(gate.renewsOn({ store: "named", name: CODEX }, () => "Studio")).toEqual({ computer: "Studio", self: false, waiting: "off", id: CODEX_ID });
    }
    expect(w.ep.posts.length).toBe(0);
    ev("local grants tried on B without the sync", localTried);
    ev("token endpoint posts", w.ep.posts.length);
    ev("B's readers see a refresh token", readersSawRefreshToken);
  });

  test("a single environment with no recorded roles still renews locally", async () => {
    const w = await world(["Studio"]);
    const home = mkdtempSync(join(tmpdir(), "moss-ks2-gate-"));
    stops.push(() => rmSync(home, { recursive: true, force: true }));
    const gate = new SignInGate({ home, self: () => w.at("Studio").d.id, granted: [CODEX] });
    gate.settle(undefined);
    const r = await tryAll(w, "Studio", gate);
    expect(r).toEqual({ local: 3, codex: "renewed", mcp: { ok: true, generation: 2 }, plugin: "renewed" });
    ev("local renewals (Codex, MCP, plugin)", r.local);
  });

  test("an environment whose recorded role is itself renews locally before the sync is up", async () => {
    const w = await synced();
    const studio = w.at("Studio");
    const gate = new SignInGate({ home: studio.home, self: () => studio.d.id, waitMs: 50, granted: [CODEX] });
    const r = await tryAll(w, "Studio", gate);
    expect(r).toEqual({ local: 3, codex: "renewed", mcp: { ok: true, generation: 2 }, plugin: "renewed" });
    expect(decodeMcpOAuthTokenRecord((await gate.mcpStore(studio.mcp).read(MCP))!).refreshToken).not.toBe(MCP_OAUTH_HOST_HELD_REFRESH_TOKEN);
    ev("local renewals (Codex, MCP, plugin)", r.local);
  });

  test("a seam that asks before the sync is up waits for it, then goes through its router", async () => {
    const w = await synced();
    const laptop = w.at("Laptop");
    const gate = new SignInGate({ home: laptop.home, self: () => laptop.d.id, waitMs: 5_000, granted: [CODEX] });
    setTimeout(() => gate.settle(laptop.sync), 100);
    let local = 0;
    await gate.renewAccount(CODEX, async () => { local++; });
    expect(local).toBe(0);
    expect(w.ep.grantsBy("Studio")).toBe(1);
    expect(w.ep.postsBy("Laptop")).toBe(0);
    ev("local grants on B", local);
    ev("grants by A", w.ep.grantsBy("Studio"));
  });
});

describe("the role moves", () => {
  test("hand-over passes the role", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    await w.codexSignIn("Studio");
    await w.pluginSignIn("Studio");
    await waitFor(async () => (await w.codexOf("Laptop")) !== null && (await w.pluginOf("Laptop")).token !== null);
    const laptop = w.at("Laptop").d.id;
    const moved = await w.at("Studio").sync.router.handOver();
    expect(moved.map((m) => m.to)).toEqual([laptop, laptop]);
    for (const n of ["Studio", "Laptop"]) {
      expect(w.at(n).sync.source.refresherOf(CODEX_ID)).toBe(laptop);
      expect(w.at(n).sync.source.refresherOf(PLUGIN_ID)).toBe(laptop);
    }
    // The old one stops renewing at once: its renewal goes to Laptop.
    await w.at("Studio").sync.router.renewAccount(CODEX);
    expect(w.ep.postsBy("Studio")).toBe(0);
    expect(w.ep.grantsBy("Laptop")).toBe(1);
    ev("posts by A after the hand-over", w.ep.postsBy("Studio"));
    ev("grants by B", w.ep.grantsBy("Laptop"));
  });

  test("revoking the refresher makes the revoker claim the role and renew once", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    const first = await w.codexSignIn("Studio");
    await waitFor(async () => (await w.codexOf("Laptop"))?.accessToken === first.accessToken);
    const studio = w.at("Studio").d.id;
    await w.at("Laptop").d.registry.revoke(studio);
    expect(await w.at("Laptop").sync.router.claimFrom(studio)).toEqual([CODEX_ID]);
    expect(w.ep.grantsBy("Laptop")).toBe(1);
    expect(w.ep.posts.length).toBe(1);
    expect(w.at("Laptop").sync.source.refresherOf(CODEX_ID)).toBe(w.at("Laptop").d.id);
    // The revoked computer's copy is dead at the provider.
    expect(w.ep.alive(first.refreshToken)).toBe(false);
    ev("grants by the revoker", w.ep.grantsBy("Laptop"));
    ev("the revoked environment's refresh token still works", w.ep.alive(first.refreshToken));
  });
});

describe("only the person's environments, and only sign-ins", () => {
  test("a phone gets nothing: no push goes to it, its renew ask and pulls are refused, its heads list nothing", async () => {
    const l = await lone([{ name: "Phone", kind: "phone" }, { name: "Laptop", kind: "desktop" }]);
    await l.named.set(CODEX, JSON.stringify({ kind: "oauth", accessToken: "at-dummy-phone-1", refreshToken: "rt-dummy-phone-1" }));
    await l.sync.stream.changed(CODEX_ID);
    await Bun.sleep(30);
    expect(l.sent.filter((s) => s.method === "sync.push").map((s) => s.peer)).toEqual([l.id("Laptop")]);
    await expect(l.call(SIGNIN_LINK.renew, { id: CODEX_ID, force: true }, "Phone")).rejects.toThrow("only a paired environment asks");
    await expect(l.call(SIGNIN_LINK.pull, {}, "Phone")).rejects.toThrow("only a paired environment asks");
    await expect(l.call("sync.pull", { stream: "signins:all" }, "Phone")).rejects.toThrow("only a paired environment syncs");
    expect(await l.call("sync.heads", { prefixes: ["signins:"] }, "Phone")).toEqual({ heads: {} });
    ev("pushes to the phone", l.sent.filter((s) => s.method === "sync.push" && s.peer === l.id("Phone")).length);
  });

  test("anthropic:console never leaves the environment", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    await w.at("Studio").named.set("anthropic:console", JSON.stringify({ kind: "bearer", token: "bearer-dummy-1" }));
    await w.at("Studio").sync.stream.changed("named:anthropic:console");
    await w.codexSignIn("Studio");
    await w.at("Studio").sync.stream.scan();
    await waitFor(async () => (await w.codexOf("Laptop")) !== null);
    expect(await w.at("Laptop").named.get("anthropic:console")).toBeNull();
    expect(w.at("Studio").sync.stream.ids()).toEqual([CODEX_ID]);
    expect(w.at("Studio").sync.source.accepts("named:anthropic:console")).toBe(false);
    ev("console sign-in on B", (await w.at("Laptop").named.get("anthropic:console")) !== null);
  });

  test("no log line or state file holds a dummy token, nor a plain hash of one", async () => {
    const w = await world(["Studio", "Laptop"]);
    await w.link("Studio", "Laptop");
    await w.codexSignIn("Studio");
    await w.pluginSignIn("Studio");
    await w.mcpSignIn("Studio");
    await waitFor(async () => (await w.mcpOf("Laptop")) !== null && (await w.pluginOf("Laptop")).token !== null && (await w.codexOf("Laptop")) !== null);
    await w.at("Laptop").sync.router.renewAccount(CODEX);
    await w.at("Laptop").renewal.renew(PLUGIN, PLUGIN_SECRET);
    await w.at("Laptop").sync.router.refreshMcp({ account: MCP, store: w.at("Laptop").mcp, generation: 1 });
    await w.at("Studio").sync.router.handOver();
    w.ep.kill((await w.pluginOf("Laptop")).kept!.refreshToken);
    await w.at("Laptop").renewal.renew(PLUGIN, PLUGIN_SECRET);
    expect(w.ep.issued.length).toBeGreaterThan(6);
    let found = 0;
    for (const n of ["Studio", "Laptop"]) {
      const dir = join(w.at(n).home, "sync");
      const files = readdirSync(dir).sort();
      expect(files).toEqual(["sign-in-roles.json", "sign-ins.json"]);
      const text = files.map((f) => readFileSync(join(dir, f), "utf8")).join("\n") + w.at(n).logs.join("\n");
      for (const v of w.ep.issued) if (text.includes(v) || text.includes(createHash("sha256").update(v).digest("hex"))) found++;
    }
    ev("tokens looked for", w.ep.issued.length);
    ev("tokens or hashes found in files and logs", found);
    expect(found).toBe(0);
  });
});

// Each row above checks its own endpoint when it ends; this one makes many renewals at once on its own.
test("across every row, never two grants with the same refresh token", async () => {
  const w = await world(["Studio", "Laptop", "Server"]);
  await w.link("Studio", "Laptop");
  await w.link("Studio", "Server");
  await w.link("Laptop", "Server");
  await w.codexSignIn("Studio");
  await w.pluginSignIn("Studio");
  await waitFor(async () => (await w.codexOf("Server")) !== null && (await w.pluginOf("Server")).token !== null);
  const all: Promise<unknown>[] = [];
  for (const n of ["Studio", "Laptop", "Server"]) {
    for (let i = 0; i < 3; i++) {
      all.push(w.at(n).sync.router.renewAccount(CODEX).catch(() => undefined));
      all.push(w.at(n).renewal.renew(PLUGIN, PLUGIN_SECRET));
    }
  }
  await Promise.all(all);
  await w.at("Studio").sync.router.handOver();
  await Promise.all(["Studio", "Laptop", "Server"].map((n) => w.at(n).sync.router.renewAccount(CODEX).catch(() => undefined)));
  expect(w.ep.posts.length).toBeGreaterThan(0);
  ev("posts across the three environments", w.ep.posts.length);
  ev("refresh tokens posted twice", w.ep.reused().length);
  ev("rows checked for reuse", endpoints.length);
  expect(w.ep.reused()).toEqual([]);
});

/** One computer with a fake transport whose every peer is "up": what it sends, and its handlers called directly. */
async function lone(peers: { name: string; kind: DeviceKind }[]) {
  const home = mkdtempSync(join(tmpdir(), "moss-ks2-lone-"));
  stops.push(() => rmSync(home, { recursive: true, force: true }));
  const key = await makeDeviceKey();
  const registry = await FileDeviceRegistry.open({ home, key, clock, self: { name: "Studio" } });
  const keys = new Map<string, Awaited<ReturnType<typeof makeDeviceKey>>>();
  for (const p of peers) {
    const k = await makeDeviceKey();
    const runsCore = p.kind === "desktop" || p.kind === "server" || p.kind === "cloud";
    await registry.add({ ...recordFor(k, p.name), kind: p.kind, runsCore, ...(runsCore ? {} : { computer: undefined }) }, { via: "terminal" });
    keys.set(p.name, k);
  }
  const handlers = new Map<string, (params: unknown, from: string) => unknown>();
  const sent: { peer: string; method: string }[] = [];
  const transport = {
    handle(m: string, fn: (params: unknown, from: string) => unknown) {
      handlers.set(m, fn);
      return () => handlers.delete(m);
    },
    links: () => [...keys.values()].map((k) => ({ peer: k.id, up: true })) as never,
    watch: () => () => {},
    connect: async (peer: string) => ({
      request: async (method: string) => {
        sent.push({ peer, method });
        return method === "sync.heads" ? { heads: {} } : { ok: true, took: 0, conflicts: 0 };
      },
    }) as never,
  };
  const named = new NamedStore();
  const sync = await startSignInSync({
    home, self: key.id, key, stores: { named, contract: new MemorySecretStore() }, transport, registry, now: () => Date.now(), holdsLease: () => false,
  });
  stops.push(() => sync.close());
  const id = (n: string) => keys.get(n)!.id;
  return { named, sync, sent, id, call: async (method: string, params: unknown, from: string) => handlers.get(method)!(params, id(from)) };
}
