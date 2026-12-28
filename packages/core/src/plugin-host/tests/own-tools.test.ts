// `tools.read`: a plugin's host half calls a reading tool of its own server, by itself. Its own server alone, a tool marked as one that only reads, and only at
// Always allow; every no is an answer with a sentence.
import { describe, expect, test } from "bun:test";
import { apiCallAllowed } from "@waifucave/moss-plugin-sdk";
import type { ToolSettingAnswer } from "../../approvals/tool-permissions";
import { ContractError } from "../../contracts/common";
import { readOwnTool, type OwnToolsDeps } from "../own-tools";
import { FakeClock } from "../../contracts/fakes/clock";

function world(o: { setting?: ToolSettingAnswer; signedOut?: () => boolean; call?: OwnToolsDeps["call"]; clock?: FakeClock } = {}) {
  const calls: Parameters<OwnToolsDeps["call"]>[0][] = [];
  const d: OwnToolsDeps = {
    ...(o.clock && { clock: o.clock }),
    listing: () => [
      { server: "post", plugin: "moss/post", name: "post", tools: [{ name: "find", readOnly: true }, { name: "send" }] },
      { server: "other", plugin: "moss/other", name: "other", tools: [{ name: "find", readOnly: true }] },
    ],
    setting: (tool) => (tool === "mcp__post__find" ? o.setting ?? { setting: "allow" } : { setting: "allow" }),
    call: async (c) => { calls.push(c); return o.call === undefined ? { content: [{ type: "text", text: "three" }], structuredContent: { n: 3 } } as never : o.call(c); },
    waits: () => (o.signedOut?.() === true ? "Post needs the person to sign in first." : undefined),
    nameOf: () => "Post",
  };
  return { calls, read: (server = "post", tool = "find") => readOwnTool(d, "moss/post", server, tool, { q: "new" }) };
}

describe("tools.read", () => {
  test("a held watch can still answer after waking, without a second call", async () => {
    const clock = new FakeClock(), ready = Promise.withResolvers<void>();
    const w = world({ clock, call: async () => { await ready.promise; return { content: [{ type: "text", text: "changed" }] }; } });
    const waiting = w.read();
    clock.advance(35_000);
    clock.stall(5 * 3_600_000);
    clock.advance(5_000);
    expect(w.calls).toHaveLength(1);
    expect(w.calls[0]!.signal!.aborted).toBe(false);
    ready.resolve();
    expect(await waiting).toEqual({ ok: true, text: "changed" });
    expect(clock.pending()).toBe(0);
  });
  test("is a bundled host half's, with its capability", () => {
    expect(apiCallAllowed("tools.read", "moss", ["tools.read"])).toBe(true);
    expect(apiCallAllowed("tools.read", "moss", [])).toBe(false);
    for (const where of ["shared", "own", "ui"] as const) expect(apiCallAllowed("tools.read", where, ["tools.read"])).toBe(false);
  });

  test("answers with the tool's text and data, as the plugin and in no session", async () => {
    const w = world();
    expect(await w.read()).toEqual({ ok: true, text: "three", structured: { n: 3 } });
    expect(w.calls[0]).toMatchObject({ server: "post", tool: "find", input: { q: "new" }, as: { kind: "plugin", pluginId: "moss/post" }, session: "" });
    const failed = world({ call: async () => ({ content: [{ type: "text", text: "no" }], isError: true }) });
    expect(await failed.read()).toEqual({ ok: true, text: "no", failed: true });
  });

  test("another plugin's server, and a tool that isn't marked as one that only reads, aren't called", async () => {
    const w = world();
    expect(await w.read("other")).toMatchObject({ ok: false, why: "later" });
    expect(await w.read("post", "send")).toMatchObject({ ok: false, why: "setting", says: expect.stringContaining("doesn't mark its tool send") });
    expect(await w.read("post", "gone")).toMatchObject({ ok: false, why: "setting" });
    expect(w.calls).toEqual([]);
  });

  test("at Ask, Always block or off it isn't called, and says so", async () => {
    for (const setting of [{ setting: "ask", readOnly: true }, { setting: "deny", message: "blocked" }] as const) {
      const w = world({ setting });
      expect(await w.read()).toMatchObject({ ok: false, why: "setting", says: expect.stringContaining('isn\'t at "Always allow"') });
      expect(w.calls).toEqual([]);
    }
  });

  test("signed out before or at the call, and not reached, are told apart", async () => {
    const before = world({ signedOut: () => true });
    expect(await before.read()).toMatchObject({ ok: false, why: "sign-in", says: expect.stringContaining("isn't signed in to Post") });
    expect(before.calls).toEqual([]);
    let out = false;
    const at = world({ signedOut: () => out, call: async () => { out = true; throw new ContractError("refused", "sign in again"); } });
    expect(await at.read()).toMatchObject({ ok: false, why: "sign-in" });
    const away = world({ call: async () => { throw new ContractError("failed", "the server answered 429"); } });
    expect(await away.read()).toEqual({ ok: false, why: "later", says: "Post couldn't be asked: the server answered 429" });
  });
});
