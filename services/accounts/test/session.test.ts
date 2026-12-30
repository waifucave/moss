// Who is signed in (src/session.ts), with the sign-in project's answer made here: what it says decides between an
// account, a refusal and "can't tell now", and an answer that makes no sense is never a refusal.

import { describe, expect, test } from "vitest";

import { sessionOf } from "../src/session";

const project = { AUTH_URL: "https://auth.test", AUTH_ANON_KEY: "test-anon-key" };
const answering = (body: string, status = 200): typeof fetch => (async () => new Response(body, { status })) as unknown as typeof fetch;

describe("the sign-in project's answer", () => {
  test("a user is the account; an anonymous one, or a refusal, is refused", async () => {
    expect(await sessionOf("token", project, answering(JSON.stringify({ id: "account-1" })))).toEqual({ account: "account-1" });
    expect(await sessionOf("token", project, answering(JSON.stringify({ id: "account-1", is_anonymous: true })))).toEqual({ refused: true });
    expect(await sessionOf("token", project, answering(JSON.stringify({ msg: "invalid JWT" }), 403))).toEqual({ refused: true });
  });

  test("an answer that isn't a user at all can't tell: nobody is signed out by it", async () => {
    for (const body of ["null", "[]", "7", '"ok"', "", "<html>", "{}"]) {
      expect([body, await sessionOf("token", project, answering(body))]).toEqual([body, { unavailable: true }]);
    }
  });

  test("a project that fails or can't be reached can't tell either", async () => {
    expect(await sessionOf("token", project, answering("{}", 503))).toEqual({ unavailable: true });
    const broken = (async () => {
      throw new TypeError("network");
    }) as unknown as typeof fetch;
    expect(await sessionOf("token", project, broken)).toEqual({ unavailable: true });
  });
});
