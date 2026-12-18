// The gallery's pretend world (gallery/world.tsx), on its own: what Settings' Keys and sign-ins asks it, and that a call it
// cannot answer still ends, so the gallery's ready mark (no call in flight for a moment) is never held.
import { describe, expect, test } from "bun:test";
import { whenIdle, world } from "../gallery/world";

const call = (method: string, params?: unknown) => (world().core?.("moss/settings") as unknown as { call: (m: string, p?: unknown) => Promise<unknown> }).call(method, params);

describe("the gallery world", () => {
  test("the sign-ins: two connected, the rest signed out; a call with no params is answered, not thrown", async () => {
    expect(await call("plugin.auth.list", { id: "moss" })).toEqual({ auth: [{ index: 0, method: "api-key", secret: "moss", state: "signed-in" }] });
    expect(await call("plugin.auth.list", { id: "story-mode" })).toEqual({ auth: [{ index: 0, method: "oauth-pkce", state: "signed-in", account: "sam@example.com" }] });
    expect(await call("plugin.auth.list", { id: "weather-routine" })).toEqual({ auth: [{ index: 0, method: "api-key", secret: "weather-routine", state: "signed-out" }] });
    expect(await call("plugin.auth.list")).toEqual({ auth: [] });
  });

  test("a call it has no answer for ends with an error, and the world goes quiet after it; the calls are named", async () => {
    await expect(call("nothing.like.this", {})).rejects.toThrow("no such method: nothing.like.this");
    await whenIdle();
    const named = (globalThis as { __galleryInFlight?: () => string[] }).__galleryInFlight!();
    expect(named.some((n) => n.endsWith("in flight"))).toBe(false);
    expect(named.some((n) => n.startsWith("plugin.auth.list ×"))).toBe(true);
  });
});
