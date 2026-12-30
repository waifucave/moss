// A device the person removes is off at every service that runs, told by the account service itself (PROTOCOL.md, "Revocation"): with a token good
// for that one removal, before the revoke answers where the services are quick, and again until each has confirmed it.

import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { verifyAccountTokenFrom, verifyEraseTokenFrom, verifyRevokeTokenFrom } from "../../shared/jwks";
import type { AccountDO } from "../src/account-do";
import { retryDelayMs, REVOKE_DEVICE, revokeStepsOf, runRevokeStep } from "../src/deletion";
import { deleteStatement, LIMITS } from "../src/wire";
import { call, jwksFetcher, newDevice, register, type Session, signIn, type TestDevice } from "./helpers";

interface Told { host: string; path: string; method: string; claims: Record<string, unknown>; token: string }

const told = async (): Promise<Told[]> => (await (await fetch("https://push.test/__erases")).json()) as Told[];
const about = async (device: TestDevice): Promise<Told[]> => (await told()).filter((t) => t.claims.revoke === device.id);
const setServicesDown = async (down: boolean) => void (await fetch("https://push.test/__down", { method: "POST", body: JSON.stringify({ down }) }));
const remove = (session: Session, device: TestDevice) => call("DELETE", `/v1/devices/${device.id}`, { session });
const objectOf = (session: Session) => env.ACCOUNTS.getByName(session.account);
const waiting = (session: Session) => runInDurableObject(objectOf(session), (_o: AccountDO, state) =>
  state.storage.sql.exec<{ service: string; tries: number }>("SELECT service, tries FROM revoke_calls ORDER BY service").toArray());
/** Every waiting call's turn has come. */
const due = (session: Session) => runInDurableObject(objectOf(session), (_o: AccountDO, state) => void state.storage.sql.exec("UPDATE revoke_calls SET next = 0"));

async function account(): Promise<{ session: Session; studio: TestDevice; phone: TestDevice }> {
  const session = await signIn();
  const studio = await newDevice(), phone = await newDevice();
  expect((await register(session, studio)).status).toBe(201);
  expect((await register(session, phone, { name: "phone", kind: "phone", os: "" })).status).toBe(201);
  return { session, studio, phone };
}

beforeEach(() => setServicesDown(false));

describe("removing a device", () => {
  test("each service that runs is told of it before the revoke answers, and nothing is left to do", async () => {
    const { session, phone } = await account();
    expect((await remove(session, phone)).status).toBe(204);
    const sent = await about(phone);
    expect(sent.map((t) => `${t.method} ${t.host}${t.path}`).sort()).toEqual([
      `DELETE handshake.test/v1/accounts/self/devices/${phone.id}`,
      `DELETE hooks.test/v1/devices/${phone.id}`,
      `DELETE push.test/v1/devices/${phone.id}`,
    ]);
    for (const t of sent) {
      expect(t.claims).toMatchObject({ sub: session.account, dev: REVOKE_DEVICE, revoke: phone.id, aud: t.host.replace(".test", ".waifucave.com") });
      expect(t.claims.erase).toBeUndefined();
      expect(Number(t.claims.exp) - Number(t.claims.iat)).toBeLessThanOrEqual(300);
    }
    expect(await waiting(session)).toEqual([]);
    // Again: the same answer, and nobody is told twice.
    expect((await remove(session, phone)).status).toBe(204);
    expect(await about(phone)).toHaveLength(3);
  });

  test("a device that never was on the account's list is told of the same way, once", async () => {
    const { session } = await account(), phone = await newDevice();
    expect((await remove(session, phone)).status).toBe(204);
    expect((await about(phone)).map((t) => t.host).sort()).toEqual(["handshake.test", "hooks.test", "push.test"]);
    expect((await remove(session, phone)).status).toBe(204);
    expect(await about(phone)).toHaveLength(3);
    expect(await waiting(session)).toEqual([]);
  });

  test("the services take its token for that device's removal, and as no other token", async () => {
    const { session, studio, phone } = await account();
    await remove(session, phone);
    const [sent] = (await about(phone)).filter((t) => t.host === "push.test");
    const service = { ACCOUNT_ISSUER: env.ISSUER, ACCOUNT_JWKS_URL: `${env.ISSUER}/.well-known/jwks.json` }, aud = "push.waifucave.com", keys = jwksFetcher();
    expect(await verifyRevokeTokenFrom(sent!.token, service, aud, phone.id, keys)).toMatchObject({ account: session.account, revoke: phone.id });
    expect(await verifyRevokeTokenFrom(sent!.token, service, aud, studio.id, keys)).toBeNull();
    expect(await verifyRevokeTokenFrom(sent!.token, service, "hooks.waifucave.com", phone.id, keys)).toBeNull();
    expect(await verifyAccountTokenFrom(sent!.token, service, aud, keys)).toBeNull();
    expect(await verifyEraseTokenFrom(sent!.token, service, aud, keys)).toBeNull();
  });

  test("with the services away it is removed all the same, and they are told again until each has confirmed", async () => {
    const { session, studio, phone } = await account();
    await setServicesDown(true);
    expect((await remove(session, phone)).status).toBe(204);
    const { devices } = (await (await call("GET", "/v1/devices", { session })).json()) as { devices: { id: string; revokedAt?: number }[] };
    expect(devices.find((d) => d.id === phone.id)?.revokedAt).toBeTypeOf("number");
    expect(devices.find((d) => d.id === studio.id)?.revokedAt).toBeUndefined();
    expect(await waiting(session)).toEqual([{ service: "handshake", tries: 1 }, { service: "hooks", tries: 1 }, { service: "push", tries: 1 }]);
    expect(await runInDurableObject(objectOf(session), async (_o: AccountDO, state) => ((await state.storage.getAlarm()) ?? Infinity) - Date.now())).toBeLessThanOrEqual(15_000);

    await due(session);
    expect(await runDurableObjectAlarm(objectOf(session))).toBe(true);
    expect((await waiting(session)).map((w) => w.tries)).toEqual([2, 2, 2]);
    expect(await about(phone)).toEqual([]);

    await setServicesDown(false);
    await due(session);
    expect(await runDurableObjectAlarm(objectOf(session))).toBe(true);
    expect(await about(phone)).toHaveLength(3);
    expect(await waiting(session)).toEqual([]);
  });

  test("a service that is slow to answer doesn't hold the revoke, and is told again if it never does", async () => {
    const { session, phone } = await account();
    const slow = { fetch: () => new Promise<Response>(() => {}) } as unknown as Fetcher;
    const reply = await runInDurableObject(objectOf(session), async (o: AccountDO) => {
      const own = o as unknown as { env: typeof env }, all = own.env;
      own.env = { ...all, PUSH_SERVICE: slow };
      try { return await o.revoke(session.account, phone.id, Date.now()); } finally { own.env = all; }
    });
    expect(reply).toEqual({ status: 204 });
    expect((await about(phone)).map((t) => t.host).sort()).toEqual(["handshake.test", "hooks.test"]);
    expect(await waiting(session)).toEqual([{ service: "push", tries: 1 }]);
    await due(session);
    expect(await runDurableObjectAlarm(objectOf(session))).toBe(true);
    expect((await about(phone)).map((t) => t.host).sort()).toEqual(["handshake.test", "hooks.test", "push.test"]);
    expect(await waiting(session)).toEqual([]);
  });

  test("only the services that run are told, and one that no longer runs is waited for no more", async () => {
    expect(revokeStepsOf({ DELETION_SERVICES: "cloud, push" })).toEqual(["push", "cloud"]);
    expect(revokeStepsOf({ DELETION_SERVICES: "" })).toEqual([]);
    const { session, phone } = await account();
    await setServicesDown(true);
    await remove(session, phone);
    await setServicesDown(false);
    await due(session);
    await runInDurableObject(objectOf(session), async (o: AccountDO) => {
      const own = o as unknown as { env: typeof env }, all = own.env;
      own.env = { ...all, DELETION_SERVICES: "hooks" };
      try { await o.alarm(); } finally { own.env = all; }
    });
    expect((await about(phone)).map((t) => t.host)).toEqual(["hooks.test"]);
    expect(await waiting(session)).toEqual([]);
  });

  test("a service that never confirms is told for a month, then no more, and the log says which", async () => {
    const { session, phone } = await account();
    await setServicesDown(true);
    await remove(session, phone);
    const lines: string[] = [], log = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    try {
      const again = async () => { await due(session); expect(await runDurableObjectAlarm(objectOf(session))).toBe(true); };
      const tries = (n: number) => runInDurableObject(objectOf(session), (_o: AccountDO, state) => void state.storage.sql.exec("UPDATE revoke_calls SET tries = ?", n));
      // The waits add up to the month a removed device's row is kept, and a little more.
      const waited = LIMITS.revokeFirstRetryMs + Array.from({ length: LIMITS.revokeTries - 1 }, (_, i) => retryDelayMs(i)).reduce((a, b) => a + b, 0);
      expect(waited / LIMITS.revokedRowKeepMs).toBeGreaterThanOrEqual(1);
      expect(waited / LIMITS.revokedRowKeepMs).toBeLessThan(1.05);
      await tries(LIMITS.revokeTries - 1);
      await again();
      expect((await waiting(session)).map((w) => w.tries)).toEqual(Array(3).fill(LIMITS.revokeTries));
      expect(lines).toEqual([]);
      await again();
      expect(await waiting(session)).toEqual([]);
      expect(lines.sort()).toEqual(["handshake", "hooks", "push"].map((s) => `accounts: ${s} never confirmed a removed device`));
      // What is left to wake up for is the row's own trim.
      expect(await runInDurableObject(objectOf(session), async (_o: AccountDO, state) => ((await state.storage.getAlarm()) ?? 0) - Date.now())).toBeGreaterThan(24 * 3600_000);
    } finally { log.mockRestore(); }
    // The removal itself stands.
    expect((await register(session, phone, { name: "phone", kind: "phone", os: "" })).status).toBe(403);
  });

  test("MOSS Cloud is told too where it runs", async () => {
    const device = "c".repeat(32), three = env.AUDIENCES.split(",").slice(0, 3).join(",");
    expect(await runRevokeStep({ ...env, AUDIENCES: `${three},cloud.example.test`, CLOUD_URL: "https://cloud.test" }, "somebody", device, "cloud")).toBe(true);
    expect((await told()).filter((t) => t.claims.revoke === device)).toMatchObject([
      { method: "DELETE", host: "cloud.test", path: `/v1/devices/${device}`, claims: { aud: "cloud.example.test", sub: "somebody", dev: REVOKE_DEVICE } }]);
  });

  test("a service where the whole account is gone has nothing left to be told", async () => {
    const gone = { fetch: async () => new Response(null, { status: 410 }) } as unknown as Fetcher;
    expect(await runRevokeStep({ ...env, PUSH_SERVICE: gone }, "somebody", "a".repeat(32), "push")).toBe(true);
    const refused = { fetch: async () => new Response(null, { status: 401 }) } as unknown as Fetcher;
    expect(await runRevokeStep({ ...env, PUSH_SERVICE: refused }, "somebody", "a".repeat(32), "push")).toBe(false);
  });

  test("the account's deletion takes what was still to be told with it", async () => {
    const { session, studio, phone } = await account();
    await setServicesDown(true);
    await remove(session, phone);
    await setServicesDown(false);
    const t = Date.now();
    const res = await call("POST", "/v1/account/delete", { session, body: { dev: studio.id, t, sig: await studio.sign(deleteStatement(session.account, studio.id, t)) } });
    expect(((await res.json()) as { deletion: { pending: string[] } }).deletion.pending).toEqual([]);
    expect(await waiting(session)).toEqual([]);
    expect(await about(phone)).toEqual([]);
  });
});
