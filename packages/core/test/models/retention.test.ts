// The default model refused because the organisation allows no data retention (`src/model-retention.ts`): one card offers Opus 5.5, one press makes it the
// default and answers what waited; a chat with a model of its own says what is wrong and which model works. Over the real session host, scripted drivers.
import { afterEach, describe, expect, test } from "bun:test";
import { loadCatalog } from "@waifucave/clover-provider-catalog";
import type { BotSessionContext } from "../../src/bots/service";
import { FakeClock } from "../../src/contracts/fakes/clock";
import type { SessionDriver } from "../../src/contracts/session-host";
import { DATA_RETENTION_TEXT, RetentionOffer, retentionCard, withoutRetention, withRetentionOffer } from "../../src/model-retention";
import { DurableSessionHost } from "../../src/sessions/durable-host";
import { cleanUp, cleanUpWith, temp } from "../local-model/helpers";

afterEach(cleanUp);
const NEW = "anthropic/claude-opus-5-6", OLD = "anthropic/claude-opus-5-5";
const until = async (what: () => boolean, why: string): Promise<void> => { for (let i = 0; i < 400 && !what(); i++) await Bun.sleep(5); expect([why, what()]).toEqual([why, true]); };

/** Bots on the default, one with Opus 5.6 as its own, and an organisation that allows no retention. */
function organisation() {
  const s = { default: NEW, allows: false, own: { vega: NEW } as Record<string, string> };
  const cards: { session: string; from: string; to: string; answer(use: boolean): void; open: boolean; id: string }[] = [];
  const ran: string[] = [];
  const offer: RetentionOffer = new RetentionOffer({
    catalog: loadCatalog, use: async (m) => { s.default = m; }, resume: () => host.resume(), stillWaits: (id) => host.waiting(id) > 0 || host.turnOrigin(id) !== undefined, lookMs: 10,
    ask: (session, from, to, answered) => { const c = { id: `card_${cards.length}`, session, from, to, open: true, answer: (use: boolean) => { c.open = false; answered(use); } }; cards.push(c); return c.id; },
    withdraw: (id) => { cards.find((c) => c.id === id)!.open = false; },
  });
  const host = new DurableSessionHost({ home: temp(), clock: new FakeClock(), mayStart: (v) => offer.mayStart(v.id) });
  const driver = withRetentionOffer((ctx): SessionDriver => ({
    canFold: true, acksInputs: true, interrupt: async () => {}, stop: async () => {},
    turn: async (input, ctl) => {
      ctl.inputsTaken?.(1);
      const model = ctx.current().model;
      ran.push(`${ctx.botId}: ${(input as { text: string }).text} on ${model}`);
      if (model === NEW && !s.allows) { ctl.record({ type: "agent_error", threadId: ctx.sessionId, message: DATA_RETENTION_TEXT, code: "data_retention" }); return { reason: "failed", failure: "error", text: DATA_RETENTION_TEXT }; }
      return { reason: "end_turn", text: "answered" };
    },
  }), offer);
  for (const bot of ["luna", "wren", "vega"]) {
    const current = () => ({ id: bot, model: s.own[bot] ?? s.default, modelFrom: s.own[bot] === undefined ? "default" : "user" });
    host.open({ id: `b_${bot}`, kind: "bot", bot, computer: "Studio" }, driver({ sessionId: `b_${bot}`, botId: bot, kind: "bot", current } as unknown as BotSessionContext));
  }
  cleanUpWith(() => { offer.close(); return host.close?.(); });
  const say = (bot: string, text: string) => host.sendUser(`b_${bot}`, { text, device: "d_user", sentAt: 1, clientMessageId: crypto.randomUUID() });
  const errors = (bot: string) => host.history(`b_${bot}`).filter((r) => JSON.stringify(r).includes('"data_retention"')).length;
  const answers = (bot: string) => host.history(`b_${bot}`).filter((r) => r.type === "turn_ended" && r.end.reason === "end_turn").length;
  return { s, cards, ran, say, errors, answers };
}

describe("Opus 5.6 asked for by an organisation that allows no data retention", () => {
  test("a chat on the default: one card for all of them, and one press makes Opus 5.5 the default and answers what waited", async () => {
    const o = organisation();
    await o.say("luna", "hello");
    await until(() => o.cards.length === 1, "the card");
    expect([o.cards[0]!.session, o.cards[0]!.from, o.cards[0]!.to, o.errors("luna")]).toEqual(["b_luna", "Claude Opus 5.6", "Claude Opus 5.5", 0]);
    await o.say("wren", "me too"); // the card follows the person to the chat he writes in
    await until(() => o.cards.length === 2, "the card there");
    expect(o.cards.map((c) => [c.session, c.open])).toEqual([["b_luna", false], ["b_wren", true]]);
    o.cards[1]!.answer(true);
    await until(() => o.answers("luna") === 1 && o.answers("wren") === 1, "both answered");
    expect([o.s.default, o.errors("luna"), o.errors("wren"), o.cards.length]).toEqual([OLD, 0, 0, 2]);
    expect(o.ran.filter((r) => r.endsWith(OLD)).sort()).toEqual([`luna: hello on ${OLD}`, `wren: me too on ${OLD}`]);
  });

  test("Not now: the chat says what is wrong and which model works, and no card comes again", async () => {
    const o = organisation();
    await o.say("luna", "hello");
    await until(() => o.cards.length === 1, "the card");
    o.cards[0]!.answer(false);
    await until(() => o.errors("luna") === 1, "said");
    await o.say("luna", "again");
    await until(() => o.errors("luna") === 2, "said again");
    expect([o.cards.length, o.s.default]).toEqual([1, NEW]);
  });

  test("a bot with Opus 5.6 as its own model keeps it: no card, the plain sentence", async () => {
    const o = organisation();
    await o.say("vega", "hello");
    await until(() => o.errors("vega") === 1, "said");
    expect([o.cards.length, o.s.default]).toEqual([0, NEW]);
    expect(DATA_RETENTION_TEXT).toContain("Claude Opus 5.5 works without it");
  });

  test("another default picked in Settings meanwhile: the card goes and the message is answered", async () => {
    const o = organisation();
    await o.say("luna", "hello");
    await until(() => o.cards.length === 1, "the card");
    o.s.default = "anthropic/claude-sonnet-5-6";
    await until(() => o.answers("luna") === 1, "answered");
    expect(o.cards[0]!.open).toBe(false);
  });

  test("the same provider's Opus 5.5 is offered; nothing where it isn't served", () => {
    const catalog = loadCatalog();
    expect(withoutRetention(catalog, "openrouter/anthropic/claude-opus-5.6")?.to.model).toStartWith("openrouter/");
    expect(withoutRetention(catalog, "vertex-anthropic/claude-opus-5-6")).toEqual({ from: { model: "vertex-anthropic/claude-opus-5-6", name: "Claude Opus 5.6" }, to: { model: "vertex-anthropic/claude-opus-5-5", name: "Claude Opus 5.5" } });
    expect(withoutRetention(catalog, OLD)).toBeUndefined();
    expect(withoutRetention(catalog, "openai/gpt-6.2-sol")).toBeUndefined();
    const card = retentionCard("s_a", "luna", "Claude Opus 5.6", "Claude Opus 5.5");
    expect(card.fields).toEqual({
      title: { type: "text", text: "Use Claude Opus 5.5 instead?" },
      what: { type: "text", text: "Claude Opus 5.6 needs 30-day data retention, which your organisation doesn't allow. Claude Opus 5.5 works without it and becomes your default." },
    });
    // Google Cloud asks for data sharing on the project instead, and the card says that.
    expect(retentionCard("s_a", "luna", "Claude Opus 5.6", "Claude Opus 5.5", true).fields.what).toEqual({ type: "text", text: "Claude Opus 5.6 needs data sharing with Anthropic, which isn't on for your Google Cloud project. Claude Opus 5.5 works without it and becomes your default." });
  });
});
