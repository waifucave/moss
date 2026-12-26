// moss/model-moss-cloud: its adapter speaks for this plugin alone, and what the service says of an account's day becomes a plan reading and a plain sentence.
import { describe, expect, test } from "bun:test";
import catalogFile from "../catalog.json" with { type: "json" };
import { adapter, ENTRY, modelAdapter } from "../host/index";
import { checked, planOf } from "../src/allowance";

const NOW = 1_797_000_000_000;
const says = (status: number, body: unknown) => async () => Response.json(body, { status });
const signedOut = async (): Promise<Response> => { throw Object.assign(new Error("no waifucave account is signed in on this environment"), { code: "no_account" }); };

describe("moss/model-moss-cloud", () => {
  test("describes the adapter its catalog file names, whose one model takes tools, pictures and the efforts the service serves", () => {
    expect(adapter.describe()).toMatchObject({ interfaceVersion: 1, id: catalogFile.provider.adapterId, protocol: "anthropic-messages" });
    expect(ENTRY.provider).toBe("moss-cloud");
    const [row, ...more] = catalogFile.rows;
    expect(more).toEqual([]);
    expect(modelAdapter.capabilities(row as never).toolCalling).toBe("native");
    expect(row!.inputModalities.value).toEqual(["text", "image"]);
    expect(modelAdapter.mapEffort("high", row as never)).toMatchObject({ ok: true });
    expect(modelAdapter.mapEffort("max", row as never)).toMatchObject({ ok: false });
  });

  test("a turn goes to MOSS Cloud alone, thinking and at the effort asked for, with its beginning marked to be kept for an hour", async () => {
    const sent: { url: string; body: Record<string, any>; auth?: string }[] = [];
    const ctx = {
      connection: { providerId: "moss-cloud" }, stallTimeoutMs: 5_000, log: () => {},
      fetch: async (url: string, init: RequestInit, o?: { auth?: string }) => { sent.push({ url: String(url), body: JSON.parse(String(init.body)), ...(o?.auth === undefined ? {} : { auth: o.auth }) }); return Response.json({ error: { type: "bad_request", code: "bad_request", message: "no" } }, { status: 400 }); },
    };
    const req = { model: "claude-haiku-5-5", system: "You are Luna.", systemBlocks: [{ text: "You are Luna.", cacheScope: "org" }], messages: [{ role: "user", content: "hi" }], effort: "high", requestSummary: true };
    for await (const _ of modelAdapter.streamTurn(req as never, ctx as never)) { /* refused */ }
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: "https://cloud.waifucave.com/v1/messages", auth: "waifucave" });
    const hour = { type: "ephemeral", ttl: "1h" };
    expect(sent[0]!.body).toMatchObject({
      model: "claude-haiku-5-5", max_tokens: 16_384, thinking: { type: "adaptive", display: "summarized" }, output_config: { effort: "high" },
      system: [{ type: "text", text: "You are Luna.", cache_control: hour }], messages: [{ role: "user", content: [{ type: "text", text: "hi", cache_control: hour }] }],
    });
  });

  test("the day is a plan's window: how much is used and when it is new, with a sentence where the share is smaller", async () => {
    const day = { model: "claude-haiku-5-5", usedPercent: 62.5, resetsAt: NOW + 3_600_000, reduced: false };
    const { reading } = await planOf(NOW, says(200, day));
    expect(reading).toEqual({ source: "moss-cloud", at: NOW, planType: "Free", windows: [{ id: "day", kind: "other", windowMinutes: 1440, usedPercent: 62.5, resetsAt: NOW + 3_600_000, stale: false }] });
    expect((await planOf(NOW, says(200, { ...day, reduced: true }))).reading!.note).toBe("Today’s share is smaller because many people use MOSS Cloud.");
    expect((await planOf(NOW, says(200, { ...day, everyone: { usedPercent: 81, resetsAt: NOW + 86_400_000 } }))).reading!.windows[1]).toMatchObject({ usedPercent: 81, scope: "Everyone, this month" });
  });

  test("nobody signed in, or MOSS Cloud not on, is no plan at all; no answer keeps the last one", async () => {
    expect(await planOf(NOW, signedOut)).toEqual({ notInstalled: true });
    expect(await planOf(NOW, says(503, {}))).toEqual({ failure: "status 503" });
    expect(await planOf(NOW, says(200, { usedPercent: "much" }))).toEqual({ failure: "an answer that can't be read" });
  });

  test("turning it on asks whether the account is served, and says the service's own words where it isn't", async () => {
    expect(await checked(says(200, { usedPercent: 0, resetsAt: NOW, reduced: false }))).toEqual({ ok: true });
    expect(await checked(says(403, { error: { code: "not_served", message: "MOSS Cloud isn't open to this account yet." } }))).toEqual({ ok: false, code: "invalid", message: "MOSS Cloud isn't open to this account yet." });
    expect(await checked(signedOut)).toMatchObject({ ok: false, code: "missing" });
    expect(await checked(async () => { throw new Error("away"); })).toMatchObject({ ok: false, code: "network" });
  });
});
