// An environment's account from a paired phone: who is signed in, a sign-in whose page opens on that environment, and signing out.
import { describe, expect, test } from "bun:test";
import { DEVICES_METHODS as M, type AccountView, type Caller } from "@waifucave/moss-protocol";
import type { MethodContext } from "../../rpc/handler";
import { devicesMethods, type DevicesMethodsDeps } from "../rpc";

const phone: Caller = { kind: "user", client: "ios", device: "p".repeat(32) }, app: Caller = { kind: "user", client: "app" };
const PAGE = "https://auth.test/authorize?provider=google";

function start(o: { opens?: boolean } = {}) {
  let view: AccountView = { signedIn: true, provider: "discord", user: { id: "u_1", name: "Sam" } };
  const opened: string[] = [], asked: string[] = [];
  const methods = devicesMethods({
    registry: { self: () => ({ id: "a".repeat(32), name: "Studio" }) }, pairing: {}, transport: {}, clock: {}, revoke: {},
    account: {
      status: async () => view, signOut: async () => { view = { signedIn: false }; return { left: true }; },
      startSignIn: async (provider: string) => { asked.push(provider); return { url: PAGE, done: new Promise<AccountView>(() => {}) }; },
    },
    ...(o.opens === false ? {} : { openPage: async (url: string) => { opened.push(url); } }),
  } as unknown as DevicesMethodsDeps);
  return { opened, asked, call: (method: string, params: unknown, caller: Caller, more: Partial<MethodContext> = {}) => Promise.resolve(methods[method]!(params, { caller, ...more })) };
}

describe("the account from a phone", () => {
  test("says who is signed in, signs out, and says so then", async () => {
    const a = start();
    expect(await a.call(M.accountStatus.name, { computer: "studio" }, phone)).toMatchObject({ signedIn: true, user: { name: "Sam" } });
    expect(await a.call(M.accountSignOut.name, { computer: "Studio" }, phone)).toEqual({ ok: true });
    expect(await a.call(M.accountStatus.name, {}, phone)).toEqual({ signedIn: false });
  });

  test("a sign-in opens its page on the environment and tells the phone no address; at the computer the app opens it, as before", async () => {
    const a = start();
    expect(await a.call(M.accountSignIn.name, { provider: "google", computer: "Studio" }, phone)).toEqual({ opened: true });
    expect(await a.call(M.accountSignIn.name, { provider: "google" }, app, { from: { device: "b".repeat(32) } })).toEqual({ opened: true });
    expect(a.opened).toEqual([PAGE, PAGE]);
    expect(await a.call(M.accountSignIn.name, { provider: "discord" }, app)).toEqual({ url: PAGE });
    expect([a.opened.length, a.asked]).toEqual([2, ["google", "google", "discord"]]);
  });

  test("with no window to open its page nothing is started, and an environment of another name is not this one", async () => {
    const a = start({ opens: false });
    await expect(a.call(M.accountSignIn.name, { provider: "google" }, phone)).rejects.toThrow("isn't open on this environment");
    expect(a.asked).toEqual([]);
    for (const method of [M.accountStatus.name, M.accountSignOut.name]) await expect(a.call(method, { computer: "Laptop" }, phone)).rejects.toThrow("Laptop");
  });
});
