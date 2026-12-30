// A model that has ended (`src/model-ended.ts`): where it goes, at which effort, the one sentence, and what a picker says of a day that is announced.
import { afterEach, describe, expect, test } from "bun:test";
import type { WinterCatalog, WinterModelDescriptor } from "@waifucave/clover-provider-catalog";
import type { BotSessionContext } from "../../src/bots/service";
import { FakeClock } from "../../src/contracts/fakes/clock";
import type { SessionDriver } from "../../src/contracts/session-host";
import { effortKept, endedRefusalText, MODEL_ENDED_NOTE, movedOn, movedText, withEndedModels } from "../../src/model-ended";
import { catalogModelListings, endsSoon } from "../../src/runtime-sdk/models-list";
import { activeCatalog } from "../../src/runtime-sdk/model-plugins/catalog-source";
import { DurableSessionHost } from "../../src/sessions/durable-host";
import { cleanUp, cleanUpWith, temp } from "../local-model/helpers";

afterEach(cleanUp);
const OLD = "anthropic/claude-opus-5-5", NEW = "anthropic/claude-opus-5-6";
const day = (d: string) => new Date(`${d}T12:00:00Z`);

/** The catalog with other facts for one row. */
function withRow(key: string, facts: Partial<WinterModelDescriptor>): WinterCatalog {
  const from = activeCatalog();
  return { ...from, models: from.models.map((m) => { if (m.key !== key) return m; const { successor: _s, endsOn: _e, ...row } = m; return { ...row, ...facts } as WinterModelDescriptor; }) };
}
const successor = (confidence: "documented" | "inferred" = "documented") => ({ value: "claude-opus-5-6", confidence }) as WinterModelDescriptor["successor"];
const endsOn = (value: string, confidence: "documented" | "inferred" = "documented") => ({ value, confidence }) as WinterModelDescriptor["endsOn"];

describe("where it goes", () => {
  test("to the one the catalog names, from its last day on; a model still served stays", () => {
    const ended = withRow(OLD, { status: "deprecated", successor: successor() });
    expect(movedOn(ended, OLD, "high")).toEqual({ model: NEW, effort: "high", from: OLD });
    expect([movedOn(ended, NEW, "high"), movedOn(ended, "anthropic/unknown")]).toEqual([undefined, undefined]);
    const announced = withRow(OLD, { successor: successor(), endsOn: endsOn("2027-03-01") });
    expect([movedOn(announced, OLD, undefined, day("2027-02-28")), movedOn(announced, OLD, undefined, day("2027-03-01"))?.model]).toEqual([undefined, NEW]);
  });

  test("a differently priced successor is offered without switching, and a blocked row names the next step", () => {
    const source = withRow(OLD, { status: "deprecated", successor: successor() });
    const models = source.models.map(row => row.key !== NEW ? row : { ...row, pricing: { ...row.pricing!, value: { ...row.pricing!.value, inputPerMTokUsd: 90 } } });
    expect(movedOn({ models }, OLD)).toBeUndefined();
    expect(endedRefusalText({ models }, OLD, undefined, "bot")).toContain("Claude Opus 5.6");
    const blocked = withRow(OLD, { status: "blocked", successor: successor() });
    expect(movedOn(blocked, OLD)).toBeUndefined();
    expect(endedRefusalText(blocked, OLD, undefined, "session")).toContain("Claude Opus 5.6");
    expect(endedRefusalText(withRow(OLD, { status: "blocked" }), OLD, undefined, "bot")).toContain("bot's settings");
  });

  test("its effort as far as the other one has it, else the strongest below, else that one's own", () => {
    const has = ["low", "medium", "high"];
    expect([effortKept("medium", has), effortKept("max", has), effortKept("minimal", has), effortKept(undefined, has), effortKept("high", null)]).toEqual(["medium", "high", undefined, undefined, undefined]);
  });

  test("the sentence has both names, and says that MOSS chose where the provider names none", () => {
    expect(movedText(withRow(OLD, { successor: successor() }), OLD, NEW)).toBe("Claude Opus 5.5 has ended. Claude Opus 5.6 answers from now on.");
    expect(movedText(withRow(OLD, { successor: successor("inferred") }), OLD, NEW)).toBe("Claude Opus 5.5 has ended. Its provider names no successor, so MOSS chose Claude Opus 5.6, which answers from now on.");
  });

  test("refused: where to pick another, for a bot and a session; a model still served keeps its own words", () => {
    const none = withRow(OLD, { status: "deprecated" });
    expect(endedRefusalText(none, OLD, undefined, "bot")).toBe("Claude Opus 5.5 has ended. Pick another model in the bot's settings.");
    expect(endedRefusalText(none, NEW, OLD, "session")).toBe("Claude Opus 5.5 has ended, and your account can't use Claude Opus 5.6. Pick another model for this session.");
    expect(endedRefusalText(none, NEW, undefined, "bot")).toBeUndefined();
  });
});

describe("in a picker", () => {
  test("the day is in the model's row from a month before, never one given only as the earliest possible", () => {
    const soon = (value: string, now: string, confidence?: "inferred") => endsSoon({ status: "supported", endsOn: endsOn(value, confidence) }, day(now));
    expect([soon("2027-03-15", "2027-02-14"), soon("2027-03-15", "2027-02-15"), soon("2027-03-15", "2027-03-14"), soon("2027-03-15", "2027-03-15")]).toEqual([undefined, "2027-03-15", "2027-03-15", undefined]);
    expect([soon("2027-03-31", "2027-02-27"), soon("2027-03-31", "2027-02-28"), soon("2027-01-10", "2026-12-10")]).toEqual([undefined, "2027-03-31", "2027-01-10"]);
    expect(soon("2027-03-15", "2027-03-01", "inferred")).toBeUndefined();
  });

  test("a model whose day has come is offered no more, but for what still runs on it", () => {
    const listed = (now: string, inUse: string[] = []) => catalogModelListings(withRow(OLD, { endsOn: endsOn(now) }), new Set(), undefined, undefined, new Set(inUse)).find((m) => m.id === OLD);
    const today = new Date().toISOString().slice(0, 10), tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    expect([listed(today), listed(today, [OLD])?.id, listed(tomorrow)?.endsOn]).toEqual([undefined, OLD, tomorrow]);
  });
});

describe("a bot set to it", () => {
  const catalog = withRow(OLD, { status: "deprecated", successor: successor() });
  /** One conversation on a real host, its bot set to `set()`; `refuses` is what the account can't use. */
  function bot(home: string, kind: "bot" | "side-thread", refuses: string[] = []) {
    const host = new DurableSessionHost({ home, clock: new FakeClock() });
    const current = () => { const to = movedOn(catalog, OLD); return { id: "luna", model: to!.model, movedFrom: to!.from }; };
    const driver = withEndedModels((ctx): SessionDriver => ({
      canFold: true, acksInputs: true, interrupt: async () => {}, stop: async () => {},
      turn: async (_input, ctl) => {
        ctl.inputsTaken?.(1);
        const model = ctx.current().model;
        if (!refuses.includes(model)) return { reason: "end_turn", text: `from ${model}` };
        ctl.record({ type: "agent_error", threadId: ctx.sessionId, message: "not available to this account", code: "model_not_found" });
        return { reason: "failed", failure: "error", text: "not available to this account" };
      },
    }), { catalog: () => catalog, history: (id) => host.history(id) });
    host.open({ id: "b_luna", kind, bot: "luna", computer: "Studio" }, driver({ sessionId: "b_luna", botId: "luna", kind, current } as unknown as BotSessionContext));
    cleanUpWith(() => host.close?.());
    const history = () => host.history("b_luna");
    const say = async () => {
      const before = history().filter((r) => r.type === "turn_ended").length;
      await host.sendUser("b_luna", { text: "hello", device: "d_user", sentAt: 1, clientMessageId: crypto.randomUUID() });
      for (let i = 0; i < 400 && history().filter((r) => r.type === "turn_ended").length === before; i++) await Bun.sleep(5);
    };
    const ends = () => history().flatMap((r) => (r.type === "turn_ended" ? [(r.end as { text?: string }).text] : []));
    const said = () => history().flatMap((r) => (r.type === "driver" && r.event["warning"] === MODEL_ENDED_NOTE ? [r.event["text"]] : []));
    const errors = () => history().flatMap((r) => (r.type === "driver" && r.event["type"] === "agent_error" ? [r.event["message"]] : []));
    return { host, say, ends, said, errors };
  }

  test("answers with the other one and says so once, not at every turn, and not again after a restart", async () => {
    const home = temp();
    const b = bot(home, "bot");
    await b.say();
    await b.say();
    expect([b.ends(), b.said()]).toEqual([[`from ${NEW}`, `from ${NEW}`], ["Claude Opus 5.5 has ended. Claude Opus 5.6 answers from now on."]]);
    await b.host.close?.();
    const again = bot(home, "bot");
    await again.say();
    expect([again.ends().length, again.said().length]).toEqual([3, 1]);
  });

  test("the account can't use the other one: the sentence with both names, and the way to pick a model", async () => {
    const b = bot(temp(), "bot", [NEW]);
    await b.say();
    const text = "Claude Opus 5.5 has ended, and your account can't use Claude Opus 5.6. Pick another model in the bot's settings.";
    expect([b.ends(), b.errors()]).toEqual([[text], [text]]);
  });
});
