// The waifucave account against a local sign-in stack (lane M's GoTrue stub) and a stand-in account service: sign-in
// by password and by PKCE through the loopback, refresh, minted tokens that lane I's verifier accepts, the account's
// devices, and revocation's fan-out to the services that keep per-device state.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyAccountToken } from "@waifucave/moss-service-shared/account-token";
import { startSignInStub } from "@waifucave/moss-test-harness/signin-stub";
import { ContractError, isContractError } from "../../contracts/common";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { Secret } from "../../contracts/secret-store";
import { revokeDevice, syncAccountDevices } from "../../devices/account-devices";
import { FileDeviceRegistry } from "../../devices/registry";
import { ACCOUNT_SESSION_REF, AccountClient } from "../account";
import { startFakeAccountService } from "../account-fake";
import { BoxKey, sealToBoxKey } from "../box-key";
import { DeviceKey } from "../device-key";
import { generateEd25519 } from "../keys";
import { utf8 } from "../bytes";

let stops: (() => void)[] = [];
afterEach(() => {
  for (const s of stops.reverse()) s();
  stops = [];
});

const clock = { now: () => Date.now() };

function stack() {
  const auth = startSignInStub();
  stops.push(() => auth.stop());
  const service = startFakeAccountService({ authUrl: auth.url, anonKey: auth.anonKey });
  stops.push(() => service.stop());
  auth.addUser({ email: "someone@example.invalid", password: "correct horse" });
  return { auth, service };
}

async function device(s: ReturnType<typeof stack>, name: string, opts: { emailSignIn?: boolean } = {}) {
  const store = new MemorySecretStore();
  const key = await DeviceKey.loadOrCreate(store);
  const boxKey = await BoxKey.loadOrCreate(store);
  const home = mkdtempSync(join(tmpdir(), "moss-h-account-"));
  const registry = await FileDeviceRegistry.open({ home, key, clock, self: { name, os: "macos" } });
  const account = new AccountClient({ config: { authUrl: s.auth.url, anonKey: s.auth.anonKey, serviceUrl: s.service.url, ...(opts.emailSignIn ? { emailSignInUrl: s.auth.emailSignInUrl } : {}) }, store, device: key, clock });
  stops.push(() => account.close());
  return { name, store, key, boxKey, registry, account, home };
}

describe("the account service's statements, byte for byte with lane I's", () => {
  test("mint names the account, as services/accounts' own test vector has it", async () => {
    const { mintStatement } = await import("../account");
    expect(new TextDecoder().decode(mintStatement("acct", "push.waifucave.com", "dev", 1793000000123))).toBe("clover-account-v1 mint\nacct\npush.waifucave.com\ndev\n1793000000123");
  });
});

describe("account", () => {
  test("password sign-in keeps the session as a device item, never in the registry's file", async () => {
    const s = stack();
    const d = await device(s, "Studio");
    expect(await d.account.status()).toEqual({ signedIn: false });
    const view = await d.account.signInWithPassword("someone@example.invalid", new Secret("correct horse"));
    expect(view).toMatchObject({ signedIn: true, provider: "email", user: { email: "someone@example.invalid" } });
    const meta = (await d.store.list()).find((m) => m.ref.name === ACCOUNT_SESSION_REF.name)!;
    expect(meta.synced).toBe(false);
    const session = JSON.parse((await d.store.get(ACCOUNT_SESSION_REF))!.value.reveal()) as { refreshToken: string };
    expect(readFileSync(join(d.home, "devices", "registry.json"), "utf8")).not.toContain(session.refreshToken);
    expect(isContractError(await d.account.signInWithPassword("someone@example.invalid", new Secret("wrong")).catch((e: unknown) => e), "refused")).toBe(true);
  });

  test("PKCE sign-in through the loopback redirect", async () => {
    const s = stack();
    const d = await device(s, "Studio");
    const { url, done } = await d.account.startSignIn("discord");
    expect(url).toContain("code_challenge_method=s256");
    expect(url).not.toContain("code_verifier");
    const consent = await fetch(url, { redirect: "manual" });
    expect(consent.status).toBe(302);
    const back = await fetch(consent.headers.get("location")!);
    expect(back.status).toBe(200);
    expect(await done).toMatchObject({ signedIn: true, provider: "discord" });
  });

  test("email sign-in through the sign-in page and the loopback redirect", async () => {
    const s = stack();
    const d = await device(s, "Studio", { emailSignIn: true });
    const { url, done } = await d.account.startSignIn("email");
    expect(url.startsWith(`${s.auth.emailSignInUrl}?`)).toBe(true);
    expect(url).not.toContain("code_verifier");
    // What the browser does: open the page, then send its form back filled in.
    const page = await fetch(url);
    expect(page.status).toBe(200);
    const fields = Object.fromEntries([...(await page.text()).matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1]!, m[2]!.replaceAll("&#38;", "&")]));
    expect(Object.keys(fields).sort()).toEqual(["code_challenge", "code_challenge_method", "redirect_to"]);
    const sent = await fetch(s.auth.emailSignInUrl, {
      method: "POST", redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...fields, email: "someone@example.invalid", password: "correct horse", action: "signin" }).toString(),
    });
    expect(sent.status).toBe(302);
    const back = await fetch(sent.headers.get("location")!);
    expect(back.status).toBe(200);
    expect(await done).toMatchObject({ signedIn: true, provider: "email", user: { email: "someone@example.invalid" } });
  });

  test("email sign-in is refused where no sign-in page is set up, and Cancel on the page ends the wait", async () => {
    const s = stack();
    const bare = await device(s, "Bare");
    expect(isContractError(await bare.account.startSignIn("email").catch((e: unknown) => e), "refused")).toBe(true);
    const d = await device(s, "Studio", { emailSignIn: true });
    const { url, done } = await d.account.startSignIn("email");
    const outcome = done.catch((e: unknown) => e);
    const fields = new URL(url).searchParams;
    const cancelled = await fetch(s.auth.emailSignInUrl, {
      method: "POST", redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ redirect_to: fields.get("redirect_to")!, code_challenge: fields.get("code_challenge")!, action: "cancel" }).toString(),
    });
    expect(cancelled.status).toBe(302);
    expect((await fetch(cancelled.headers.get("location")!)).status).toBe(400);
    expect(isContractError(await outcome, "refused")).toBe(true);
    expect(await d.account.status()).toEqual({ signedIn: false });
  });

  test("an expired access token is refreshed once, even when two callers ask at the same time", async () => {
    const s = stack();
    const d = await device(s, "Studio");
    await d.account.signInWithPassword("someone@example.invalid", new Secret("correct horse"));
    const first = await d.account.accessToken();
    s.auth.advanceClock(3600);
    // The stub's clock moved, not ours: make the stored session look expired too.
    const stored = JSON.parse((await d.store.get(ACCOUNT_SESSION_REF))!.value.reveal()) as Record<string, unknown>;
    await d.store.set(ACCOUNT_SESSION_REF, new Secret(JSON.stringify({ ...stored, expiresAt: Date.now() - 1 })), { synced: false });
    const other = new AccountClient({ config: { authUrl: s.auth.url, anonKey: s.auth.anonKey, serviceUrl: s.service.url }, store: d.store, device: d.key, clock });
    // Two refreshes with one refresh token would end the session at the stub (a reused token); one refresh doesn't.
    const [a, b] = await Promise.all([other.accessToken(), other.accessToken()]);
    expect(a).toBe(b);
    expect(a).not.toBe(first);
    expect(await other.status()).toMatchObject({ signedIn: true });
  });

  test("minted tokens: one per audience, at most 5 minutes, accepted by lane I's verifier for that audience only", async () => {
    const s = stack();
    const d = await device(s, "Studio");
    await d.account.signInWithPassword("someone@example.invalid", new Secret("correct horse"));
    await d.account.registerDevice({ name: "Studio", kind: "desktop", os: "macos", boxKey: d.boxKey.publicKeyBase64Url });
    const token = await d.account.tokens.current("push.waifucave.com");
    expect(token).not.toBeNull();
    expect(String(token!.value)).toBe("[secret]");
    const id = await verifyAccountToken(token!.value.reveal(), { jwks: s.service.jwks, issuer: s.service.issuer, audience: "push.waifucave.com" });
    expect(id).toMatchObject({ account: (await d.account.accountId())!, device: d.key.id });
    expect(await verifyAccountToken(token!.value.reveal(), { jwks: s.service.jwks, issuer: s.service.issuer, audience: "hooks.waifucave.com" })).toBeNull();
    const claims = JSON.parse(Buffer.from(token!.value.reveal().split(".")[1]!, "base64url").toString()) as { iat: number; exp: number; jti: string };
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(300);
    expect(typeof claims.jti).toBe("string");
    // Cached per audience.
    expect((await d.account.tokens.current("push.waifucave.com"))!.generation).toBe(token!.generation);
    expect(s.service.mints.filter((m) => m.aud === "push.waifucave.com")).toHaveLength(1);
  });

  test("two devices on one account take each other from its list, with their box keys", async () => {
    const s = stack();
    const a = await device(s, "Studio");
    const b = await device(s, "Laptop 2");
    for (const d of [a, b]) await d.account.signInWithPassword("someone@example.invalid", new Secret("correct horse"));
    await syncAccountDevices({ registry: a.registry, account: a.account, device: a.key, boxKey: a.boxKey });
    expect((await syncAccountDevices({ registry: b.registry, account: b.account, device: b.key, boxKey: b.boxKey })).added).toEqual([a.key.id]);
    expect((await syncAccountDevices({ registry: a.registry, account: a.account, device: a.key, boxKey: a.boxKey })).added).toEqual([b.key.id]);
    expect(a.registry.get(b.key.id)?.addedBy).toBe("account");
    // Its tree name is one lane J takes, made from its name (S4), never the raw name.
    expect(a.registry.get(b.key.id)?.computer).toBe("Laptop-2");
    // A's box key, as B holds it, opens what is sealed to it.
    const sealed = sealToBoxKey(Buffer.from(b.registry.boxKey(a.key.id)!, "base64url"), utf8("aad"), utf8("hello"));
    expect(new TextDecoder().decode(a.boxKey.open(sealed, utf8("aad"))!)).toBe("hello");
    expect(a.boxKey.open(sealed, utf8("other aad"))).toBeUndefined();
  });

  test("revoking an account device: here at once, then the account, hooks, push and the handshake", async () => {
    const s = stack();
    const a = await device(s, "Studio");
    const b = await device(s, "Laptop");
    for (const d of [a, b]) await d.account.signInWithPassword("someone@example.invalid", new Secret("correct horse"));
    await syncAccountDevices({ registry: a.registry, account: a.account, device: a.key, boxKey: a.boxKey });
    await syncAccountDevices({ registry: b.registry, account: b.account, device: b.key, boxKey: b.boxKey });
    await syncAccountDevices({ registry: a.registry, account: a.account, device: a.key, boxKey: a.boxKey });
    const seen: string[] = [];
    const services = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (req) => {
        const url = new URL(req.url);
        const audience = url.pathname.startsWith("/hooks") ? "hooks.waifucave.com" : url.pathname.startsWith("/push") ? "push.waifucave.com" : "handshake.waifucave.com";
        const token = (req.headers.get("authorization") ?? "").slice("Bearer ".length);
        const who = await verifyAccountToken(token, { jwks: s.service.jwks, issuer: s.service.issuer, audience });
        if (!who) return new Response(null, { status: 401 });
        seen.push(`${req.method} ${url.pathname} by ${who.device === a.key.id ? "a" : "?"}`);
        return new Response(null, { status: 204 });
      },
    });
    stops.push(() => services.stop(true));
    const base = `http://127.0.0.1:${services.port}`;
    const out = await revokeDevice({
      registry: a.registry, store: a.store, account: a.account,
      services: { hooks: { url: `${base}/hooks`, audience: "hooks.waifucave.com" }, push: { url: `${base}/push`, audience: "push.waifucave.com" }, handshake: { url: `${base}/hs`, audience: "handshake.waifucave.com" } },
    }, b.key.id, "lost");
    expect(out.steps.every((x) => x.ok)).toBe(true);
    expect(a.registry.get(b.key.id)?.revokedAt).toBeDefined();
    expect(seen.sort()).toEqual([
      `DELETE /hooks/v1/devices/${b.key.id} by a`,
      `DELETE /hs/v1/accounts/self/devices/${b.key.id} by a`,
      `DELETE /push/v1/devices/${b.key.id} by a`,
    ]);
    // The account refuses the revoked device's mints, and a sync on B can't bring it back on A.
    expect(await b.account.mint("push.waifucave.com").catch((e: unknown) => e)).toBeInstanceOf(Error);
    expect((await syncAccountDevices({ registry: a.registry, account: a.account, device: a.key, boxKey: a.boxKey })).added).toEqual([]);
  });

  describe("a device removed on the account", () => {
    const sync = (d: Awaited<ReturnType<typeof device>>, more: Partial<Parameters<typeof syncAccountDevices>[0]> = {}) =>
      syncAccountDevices({ registry: d.registry, account: d.account, device: d.key, boxKey: d.boxKey, ...more });
    const signIn = (d: Awaited<ReturnType<typeof device>>, email = "someone@example.invalid") => d.account.signInWithPassword(email, new Secret("correct horse"));
    const phoneOf = async () => { const k = await DeviceKey.fromKey(generateEd25519()); return { id: k.id, name: "Phone", kind: "phone" as const, runsCore: false, publicKey: k.publicKeyBase64 }; };

    test("a phone and a computer that never were on its list are out on a computer that was off, once it has synced, and its group is told", async () => {
      const s = stack();
      const a = await device(s, "Studio"), b = await device(s, "Laptop");
      for (const d of [a, b]) { await signIn(d); await sync(d); }
      const phone = await phoneOf(), mini = { ...await phoneOf(), name: "Mini", kind: "desktop" as const, runsCore: true, computer: "Mini" }, other = await phoneOf();
      for (const d of [a, b]) for (const x of [phone, mini, other]) await d.registry.add(x, { via: "terminal" });
      for (const x of [phone, mini]) await revokeDevice({ registry: a.registry, store: a.store, account: a.account }, x.id);
      expect(s.service.removed((await a.account.accountId())!)).toEqual([mini.id, phone.id]);
      expect(b.registry.get(phone.id)?.revokedAt).toBeUndefined();
      const told: string[] = [];
      let heard: ReadonlySet<string> = new Set();
      const out = await sync(b, { group: { signRemoved: (ids) => told.push(...ids), tellAll: () => told.push("all") }, ended: (ids) => told.push(...ids), heard: (ids) => { heard = ids; } });
      expect(out.revoked.sort()).toEqual([mini.id, phone.id].sort());
      expect(b.registry.list().map((d) => d.id).sort()).toEqual([a.key.id, b.key.id, other.id].sort());
      expect(told.sort()).toEqual([mini.id, mini.id, phone.id, phone.id, "all"].sort());
      expect([...heard].sort()).toEqual([mini.id, phone.id].sort());
      // The next sync finds nobody new.
      expect((await sync(b, { group: { signRemoved: (ids) => told.push(...ids), tellAll: () => undefined } })).revoked).toEqual([]);
    });

    test("its sign-in ends with it: the removed computer hears that it was, and one that has another key now is signed out", async () => {
      const s = stack();
      const a = await device(s, "Studio"), b = await device(s, "Laptop");
      for (const d of [a, b]) { await signIn(d); await sync(d); }
      await a.account.revokeDevice(b.key.id);
      expect(await b.account.listDevices()).toEqual({ devices: [], removed: [b.key.id] });
      expect(await b.account.registerDevice({ name: "Laptop", kind: "desktop", boxKey: b.boxKey.publicKeyBase64Url }).catch((e: unknown) => (e as ContractError).code)).toBe("refused");
      expect((await b.account.status()).signedIn).toBe(true);
      // The same sign-in under a new key belongs to the removed one all the same.
      const anew = new AccountClient({ config: { authUrl: s.auth.url, anonKey: s.auth.anonKey, serviceUrl: s.service.url }, store: b.store, device: await DeviceKey.fromKey(generateEd25519()), clock: { now: () => Date.now() } });
      expect((await anew.status()).signedIn).toBe(true);
      await expect(anew.listDevices()).rejects.toThrow("sign in again");
      expect((await anew.status()).signedIn).toBe(false);
      expect((await a.account.listDevices()).devices.map((d) => d.id).sort()).toEqual([a.key.id, b.key.id].sort());
    });

    test("what another account removed changes nothing here, and neither does an id nobody has", async () => {
      const s = stack();
      s.auth.addUser({ email: "other@example.invalid", password: "correct horse" });
      const a = await device(s, "Studio"), b = await device(s, "Elsewhere");
      await signIn(a);
      await signIn(b, "other@example.invalid");
      const phone = await phoneOf();
      await a.registry.add(phone, { via: "terminal" });
      await b.account.revokeDevice(phone.id);
      await a.account.revokeDevice("z".repeat(32));
      expect((await sync(a)).revoked).toEqual([]);
      expect(a.registry.get(phone.id)?.revokedAt).toBeUndefined();
    });

    test("an older service names no removed ids, and one that refuses this computer still tells it who was removed", async () => {
      const s = stack();
      const a = await device(s, "Studio"), phone = await phoneOf();
      await signIn(a);
      await a.registry.add(phone, { via: "terminal" });
      const plain = a.account.listDevices.bind(a.account);
      const old = async () => ({ devices: (await plain()).devices, removed: [] });
      a.account.listDevices = old;
      expect((await sync(a)).revoked).toEqual([]);
      a.account.listDevices = plain;
      await a.account.revokeDevice(phone.id);
      a.account.registerDevice = () => Promise.reject(new ContractError("conflict", "the account service answered 409"));
      await expect(sync(a)).rejects.toThrow("409");
      expect(a.registry.get(phone.id)?.revokedAt).toBeDefined();
    });

    test("a computer the account removed hears it for itself, also when its row is long gone", async () => {
      const s = stack();
      const a = await device(s, "Studio"), b = await device(s, "Laptop");
      for (const d of [a, b]) { await signIn(d); await sync(d); }
      let mine = 0;
      const selfRemoved = async () => { mine++; };
      await sync(b, { selfRemoved });
      expect(mine).toBe(0);
      await a.account.revokeDevice(b.key.id);
      await sync(b, { selfRemoved });
      expect(mine).toBe(1);
      const c = await device(s, "Never listed");
      await signIn(c);
      await a.account.revokeDevice(c.key.id);
      await sync(c, { selfRemoved });
      expect(mine).toBe(2);
    });
  });
});
