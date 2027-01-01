// What main opens for a plugin's sign-in: a secure page, or one of a server on this computer; any other is said, not opened.
import { expect, test } from "bun:test";
import { signInThen, startSignIn, type SignInEngine } from "../src/main/account-sign-in";

const engine = (authorizeUrl: string): SignInEngine => ({ signIn: async () => ({ state: "refreshing", authorizeUrl }), accountSignIn: async () => ({ ok: false, why: "no" }), settingsCall: async () => ({ ok: false }) });

test("a secure page opens, and one of a server on this computer; another address is not opened and the row says so", async () => {
  for (const [address, opens] of [["https://notes.example/authorize", true], ["http://127.0.0.1:4100/authorize", true], ["http://localhost:4100/", true], ["http://notes.example/authorize", false], ["http://localhost.notes.example/", false], ["http://localhost:1@notes.example/", false], ["no address", false]] as const) {
    const opened: string[] = [];
    const r = await startSignIn(engine(address), "notes", 0, undefined, undefined, (u) => { opened.push(u); });
    expect([address, opened, "ok" in r]).toEqual([address, opens ? [address] : [], !opens]);
  }
});

test("what goes on from a sign-in is an account's sign-in or one choice, nothing else the page says", () => {
  expect(signInThen({ account: "google", more: 1 })).toEqual({ account: "google" });
  expect(signInThen({ pick: { computer: "Studio", id: "plugin:moss/voice.listener", value: "x#x", confirmed: true } })).toEqual({ pick: { computer: "Studio", id: "plugin:moss/voice.listener", value: "x#x" } });
  for (const raw of [undefined, null, {}, { account: "email" }, { pick: { computer: "Studio", id: "a" } }]) expect(signInThen(raw)).toBeUndefined();
});
