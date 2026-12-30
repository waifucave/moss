// A device the person removed, told by the account service itself (services/accounts PROTOCOL.md, "Revocation"): it is off at once, with the token it
// still holds too, and the token that says so is good for that alone.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import { b64u } from "../../../plugins/moss/plugins/forwarder/src/wire/bytes";
import forwarder from "../src/index";
import { accountToken, apiCall, openSocket, ORIGIN, postHook, registerComputer, registeredRoutine, uniqueAccount } from "./helpers";

const revoking = (account: string, id: string) => accountToken({ account, device: "account-revoke", extra: { revoke: id } });
const listed = async (token: string) => ((await (await apiCall(token, "GET", "/v1/devices")).json()) as { devices: { id: string }[] }).devices.map((d) => d.id).sort();

describe("a removed device", () => {
  it("is off at once: its key, routines and socket go, the token it still holds is refused, and no other computer is touched", async () => {
    const account = uniqueAccount();
    const laptop = await registerComputer(account, "laptop"), studio = await registerComputer(account, "studio");
    const routine = await registeredRoutine(laptop, "nightly"), kept = await registeredRoutine(studio, "weekly");
    const socket = await openSocket(laptop);
    expect((await apiCall(await revoking(account, "laptop"), "DELETE", "/v1/devices/laptop")).status).toBe(204);
    await socket.until(() => socket.closed !== null, 5000, "close");
    expect(await listed(studio.token)).toEqual(["studio"]);
    expect((await apiCall(laptop.token, "GET", "/v1/devices")).status).toBe(403);
    expect((await apiCall(laptop.token, "PUT", "/v1/devices/self", { encKey: b64u(laptop.key.publicKey), name: "back" })).status).toBe(403);
    expect((await postHook(routine.url, routine.key, "{}")).status).toBeGreaterThanOrEqual(400);
    expect((await postHook(kept.url, kept.key, "{}")).status).toBe(202);
  });

  it("the account service's own word is taken whatever a computer has sent here before", async () => {
    const account = uniqueAccount();
    const laptop = await registerComputer(account, "laptop"), studio = await registerComputer(account, "studio");
    await apiCall(studio.token, "DELETE", "/v1/devices/account-revoke");
    expect((await apiCall(await revoking(account, "laptop"), "DELETE", "/v1/devices/laptop")).status).toBe(204);
    expect(await listed(studio.token)).toEqual(["studio"]);
    expect((await apiCall(laptop.token, "GET", "/v1/devices")).status).toBe(403);
  });

  it("while the account service's keys can't be had, a call and its word of a removal are asked for again and nothing changes", async () => {
    const account = uniqueAccount(), studio = await registerComputer(account, "studio");
    await registerComputer(account, "laptop");
    const away = { ...env, ACCOUNT_JWKS: undefined, ACCOUNT_JWKS_URL: "https://accounts.test/away.json" } as unknown as typeof env;
    const ask = (method: string, path: string, token: string) => forwarder.fetch(new Request(`${ORIGIN}${path}`, { method, headers: { authorization: `Bearer ${token}` } }), away);
    for (const r of [await ask("GET", "/v1/devices", studio.token), await ask("DELETE", "/v1/devices/laptop", await revoking(account, "laptop")), await ask("DELETE", "/v1/account", studio.token)]) {
      expect([r.status, await r.json(), r.headers.get("retry-after")]).toEqual([503, { error: "auth_unavailable" }, "10"]);
    }
    expect(await listed(studio.token)).toEqual(["laptop", "studio"]);
  });

  it("the account service's token does nothing else: not another device's removal, not another account's, no other call", async () => {
    const account = uniqueAccount();
    const studio = await registerComputer(account, "studio");
    await registerComputer(account, "laptop");
    const token = await revoking(account, "laptop");
    expect((await apiCall(token, "DELETE", "/v1/devices/studio")).status).toBe(401);
    expect((await apiCall(token, "DELETE", "/v1/account")).status).toBe(401);
    expect((await apiCall(token, "GET", "/v1/devices")).status).toBe(401);
    expect((await apiCall(token, "POST", "/v1/tickets")).status).toBe(401);
    expect((await apiCall(await revoking(uniqueAccount(), "laptop"), "DELETE", "/v1/devices/laptop")).status).toBe(204);
    expect(await listed(studio.token)).toEqual(["laptop", "studio"]);
  });
});
