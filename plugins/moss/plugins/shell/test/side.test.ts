// The window's two sides, chats and coding: which one a route is on, and where the switch leads.
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { describe, expect, test } from "bun:test";
import { newRoute, placeOn, sideOf } from "../client/side";

const at = (session: string) => ({ route: "agent", params: { session } });
const s = (id: string, more: Partial<SessionView> = {}): SessionView => ({ id, kind: "coding", computer: "Studio", status: "idle", startedAt: 0, updatedAt: 0, ...more });

describe("the window's side", () => {
  test("a chat and the page that starts one are the chats'; a session, its page and the canvas are coding's; Settings is neither's", () => {
    expect([sideOf(at("c"), s("c", { chat: {} })), sideOf(newRoute("chat"), undefined)]).toEqual(["chat", "chat"]);
    expect([sideOf(at("x"), s("x")), sideOf(newRoute("code"), undefined), sideOf({ route: "start", params: {} }, undefined)]).toEqual(["code", "code", "code"]);
    expect([sideOf({ route: "settings", params: {} }, undefined), sideOf(at("not-read-yet"), undefined), sideOf(undefined, undefined)]).toEqual([undefined, undefined, undefined]);
  });

  test("the switch goes back to the last place on that side, and to where the side begins when that is gone", () => {
    const last = { chat: at("c"), code: at("x") };
    expect(placeOn("chat", last, [s("c", { chat: {} })])).toEqual(at("c"));
    expect(placeOn("chat", last, [])).toEqual(newRoute("chat"));
    expect(placeOn("code", last, [s("x", { archived: true })])).toEqual({ route: "start", params: {} });
    expect(placeOn("code", {}, undefined)).toEqual({ route: "start", params: {} });
    expect(placeOn("chat", { chat: newRoute("chat") }, undefined)).toEqual(newRoute("chat"));
  });
});
