// The plugins' API names the call each of its members stands for (src/catalogs/api-lives.ts), so MOSS Code's window, which reads its sessions through
// this door, has every session the apps' and the phones' calls have. Which environment a call goes to is said once, in the protocol.
import { describe, expect, test } from "bun:test";
import { LIVES, MOSS_METHODS } from "@waifucave/moss-protocol";
import { API_CALLS } from "../src/catalogs/api-calls";
import { API_LIVES } from "../src/catalogs/api-lives";

describe("where the plugins' API reaches", () => {
  test("every member has a line, and every line is a member", () => {
    expect(Object.keys(API_CALLS).filter((c) => !(c in API_LIVES))).toEqual([]);
    expect(Object.keys(API_LIVES).filter((c) => !(c in API_CALLS))).toEqual([]);
  });

  test("a line names a call the protocol has, with where its thing lives, or it is this device's own", () => {
    expect(Object.entries(API_LIVES).filter(([, m]) => m !== "here" && (MOSS_METHODS.get(m) === undefined || !LIVES.has(m))).map(([c, m]) => `${c}: ${m}`)).toEqual([]);
  });

  test("a member named like one of the person's things isn't called this device's own", () => {
    // (`routines.fire` and `routines.say` are of the routines the calling plugin's own trigger is armed for, which run where its host half does. `sessions.names` and
    // `sessions.watchNames` are of the sessions the plugin's host half can hand a message, which are its own environment's.)
    const things = /^(?:conversation|sessions|routines|bots|memory|usage)\./;
    expect(Object.entries(API_LIVES).filter(([c, m]) => m === "here" && things.test(c)).map(([c]) => c)).toEqual(["routines.fire", "routines.say", "sessions.names", "sessions.watchNames"]);
  });
});
