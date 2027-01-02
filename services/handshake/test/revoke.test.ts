// A device the person removed, told by the account service itself (services/accounts PROTOCOL.md, "Revocation"): it is off at once, with the token it
// still holds too, and the token that says so is good for that alone.

import { describe, expect, test } from "vitest";

import { HandshakeError } from "../client";
import { accountToken, box, client, worker } from "./helpers";

let accounts = 0;
const uniqueAccount = () => `acct-revoke-${Date.now()}-${++accounts}`;
const device = (account: string, id: string) => client().account(() => accountToken({ account, device: id }));
const LAPTOP = "l".repeat(32), STUDIO = "s".repeat(32);

const status = (promise: Promise<unknown>): Promise<number> => promise.then(() => 200, (err) => {
  if (err instanceof HandshakeError) return err.status;
  throw err;
});
const removal = async (account: string, says: string, asked: string) =>
  (await worker(new Request(`https://handshake.test/v1/accounts/self/devices/${asked}`, {
    method: "DELETE", headers: { authorization: `Bearer ${await accountToken({ account, device: "account-revoke", revoke: says })}`, "cf-connecting-ip": "203.0.113.9" },
  }))).status;

describe("a removed device", () => {
  test("is off at once: what it left goes, the token it still holds is refused, and no other device is touched", async () => {
    const account = uniqueAccount();
    const laptop = device(account, LAPTOP), studio = device(account, STUDIO);
    await laptop.putRecord("addr", STUDIO, { gen: 1, box: box() });
    expect((await studio.get()).records).toHaveLength(1);
    expect(await removal(account, LAPTOP, LAPTOP)).toBe(204);
    expect((await studio.get()).records).toHaveLength(0);
    expect(await status(laptop.get())).toBe(403);
    expect(await status(studio.putRecord("addr", LAPTOP, { gen: 1, box: box() }))).toBe(403);
  });

  test("the account service's own word is taken whatever a device has sent here before", async () => {
    const account = uniqueAccount();
    const laptop = device(account, LAPTOP), studio = device(account, STUDIO);
    await laptop.putRecord("addr", STUDIO, { gen: 1, box: box() });
    await worker(new Request("https://handshake.test/v1/accounts/self/devices/account-revoke", {
      method: "DELETE", headers: { authorization: `Bearer ${await accountToken({ account, device: STUDIO })}`, "cf-connecting-ip": "203.0.113.9" },
    }));
    expect(await removal(account, LAPTOP, LAPTOP)).toBe(204);
    expect((await studio.get()).records).toHaveLength(0);
    expect(await status(laptop.get())).toBe(403);
  });

  test("the account service's token does nothing else: not another device's removal, no other call", async () => {
    const account = uniqueAccount();
    const studio = device(account, STUDIO);
    await studio.get();
    expect(await removal(account, LAPTOP, STUDIO)).toBe(401);
    const teller = client().account(() => accountToken({ account, device: "account-revoke", revoke: LAPTOP }));
    expect(await status(teller.get())).toBe(401);
    expect(await status(studio.get())).toBe(200);
  });
});
