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
    expect(adapter.describe()).toMatchObject({ interfaceVersion: 1, id: catalogFile.provider.adapterId, protocol: "openai-chat-completions" });
    expect(ENTRY.provider).toBe("moss-cloud");
    const [row, ...more] = catalogFile.rows;
    expect(more).toEqual([]);
    expect(modelAdapter.capabilities(row as never).toolCalling).toBe("native");
    expect(row!.inputModalities.value).toEqual(["text", "image"]);
    expect(modelAdapter.mapEffort("medium", row as never)).toMatchObject({ ok: true });
    expect(modelAdapter.mapEffort("max", row as never)).toMatchObject({ ok: false });
  });

  test("the day is a plan's window: how much is used and when it is new, with a sentence where the share is smaller", async () => {
    const day = { model: "muse-ember-1.1", usedPercent: 62.5, resetsAt: NOW + 3_600_000, reduced: false };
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
