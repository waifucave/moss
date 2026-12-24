// The person's own browser, when a bot or an agent can't use it here (approvals/browser-choice.ts): what the card offers and what each
// answer does, macOS's guide, the word when the person has stopped using an app, and that one refusal stands for both ways to it.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Card, accessCardOf, cardHashInput, splitOptions } from "@waifucave/moss-protocol";
import { AccessQuestion, AppAccess, type AccessAsker } from "../../src/approvals/app-access";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { BlockedQuestion, BrowserChoice, BusyQuestion, type BlockedWhy, type ScreenAccess } from "../../src/approvals/browser-choice";
import { FakeClock } from "../../src/contracts/fakes/clock";

const CHROME = "com.google.Chrome", OWN = "browser-extension";
const bot = (over: Partial<AccessAsker> = {}): AccessAsker => ({ session: "s_alpha", bot: "alpha", waits: false, ...over });
const agent = (over: Partial<AccessAsker> = {}): AccessAsker => ({ session: "s_code", agent: "MOSS Code", waits: true, ...over });
const blocked = (why: BlockedWhy, session = "s_alpha") => BlockedQuestion.parse({ version: 1, kind: "blocked", id: CHROME, name: "Google Chrome", system: "mac", action: "", session, why });
const busy = (session = "s_alpha") => BusyQuestion.parse({ version: 1, kind: "busy", id: CHROME, name: "Google Chrome", system: "mac", action: "", session });

function world(o: { access?: ScreenAccess; readOnly?: boolean; wait?: number } = {}) {
  const cards: Card[] = [];
  const settled: string[] = [];
  const told: [string, string][] = [];
  const waits: [string, string | undefined][] = [];
  const watchers: ((open: boolean) => void)[] = [];
  const mac = { access: o.access ?? "missing" as ScreenAccess, fails: false, guides: 0 };
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "automatic" });
  broker.watch((e) => { if (e.type === "requested") cards.push(e.card); else settled.push(`${e.outcome}${e.optionId === undefined ? "" : ` ${e.optionId}`}`); });
  const choice = new BrowserChoice({
    broker: () => broker, computer: () => "Studio", readOnly: () => o.readOnly === true, tell: (s, t) => told.push([s, t]), waits: (s, app) => waits.push([s, app]), agentWaitMs: o.wait ?? 2_000,
    screen: () => ({ access: async () => { if (mac.fails) throw new Error("no answer"); return mac.access; }, guide: async () => { mac.guides++; }, watch: (fn) => { watchers.push(fn); return () => {}; } }),
  });
  const answer = async (option: string, card = cards.at(-1)!) => {
    expect(await broker.answer(card.id, { optionId: option, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: 1 } }, { role: "app" })).toBe("accepted");
    await Bun.sleep(0);
  };
  const guideCloses = async () => { for (const w of watchers) w(false); await Bun.sleep(5); };
  return { broker, choice, cards, settled, told, waits, mac, answer, guideCloses };
}
const labels = (c: Card) => { const { shown, more } = splitOptions(c.options); return [shown.map((x) => x.label), more.map((x) => x.label)]; };

describe("the card when their browser can't be used", () => {
  test("MOSS's browser is a button on it, whatever the reason; the small card of an app, and the protocol's shape", async () => {
    const said: Record<BlockedWhy, [string, string, string[][]]> = {
      refused: ["Use MOSS's browser instead?", "You don't let bots and agents use Google Chrome. You can change that in Settings.", [["Use MOSS's browser", "Not now"], []]],
      permissions: ["Allow MOSS to use Google Chrome?", "macOS asks you for two permissions first.", [["Set up access", "Use MOSS's browser"], ["Not now"]]],
      reopen: ["Close Google Chrome and open it again once", "Then your bots and agents can use it.", [["It's open again", "Use MOSS's browser"], ["Not now"]]],
      unavailable: ["Use MOSS's browser instead?", "Google Chrome can't be used here right now.", [["Use MOSS's browser", "Not now"], []]],
    };
    for (const [why, [title, note, buttons]] of Object.entries(said) as [BlockedWhy, [string, string, string[][]]][]) {
      const w = world();
      expect(await w.choice.blocked(blocked(why), bot())).toBe("cancel");
      const c = w.cards[0]!;
      expect(accessCardOf(c)).toMatchObject({ title, note, mark: why === "permissions" ? "browser" : "app" });
      expect(labels(c)).toEqual(buttons);
      expect(c).toMatchObject({ session: "s_alpha", bot: "alpha", computer: "Studio", expiresAt: null });
      expect(c.say?.ask).toBe(title);
      expect(Card.parse(JSON.parse(JSON.stringify(c)))).toEqual(c);
      expect(createHash("sha256").update(cardHashInput(c)).digest("hex")).toBe(c.hash);
      expect(JSON.stringify(c.fields) + JSON.stringify(c.options)).not.toMatch(/opensky|terminal|command/i);
    }
  });

  test("a bot goes on and hears the choice; an agent's call waits and has it at once", async () => {
    const w = world();
    expect(await w.choice.blocked(blocked("refused"), bot())).toBe("cancel");
    await w.answer("builtin");
    expect(w.told).toEqual([["s_alpha", 'The person wants you to use MOSS\'s own browser instead of Google Chrome: cua.browsers.get("builtin"). Go on there with what you needed it for.']]);
    const waits = w.choice.blocked(blocked("refused", "s_code"), agent());
    await Bun.sleep(5);
    await w.answer("builtin");
    expect(await waits).toBe("accept");
    expect(w.told).toHaveLength(1);
  });

  test("an agent whose wait ended hears it as a bot does", async () => {
    const w = world({ wait: 5 });
    expect(await w.choice.blocked(blocked("unavailable", "s_code"), agent())).toBe("cancel");
    await w.answer("builtin");
    expect(w.told.map(([s]) => s)).toEqual(["s_code"]);
  });

  test("one card per conversation; Not now says nothing and holds until the turn ends", async () => {
    const w = world();
    await w.choice.blocked(blocked("refused"), bot());
    await w.choice.blocked(blocked("refused"), bot());
    expect(w.cards).toHaveLength(1);
    await w.answer("no");
    expect(w.told).toEqual([]);
    expect(await w.choice.blocked(blocked("refused"), bot())).toBe("decline");
    w.choice.turnEnded("s_alpha");
    expect(await w.choice.blocked(blocked("refused"), bot())).toBe("cancel");
    expect(w.cards).toHaveLength(2);
  });

  test("no card where the call may only look; a conversation that ends takes its card with it", async () => {
    const quiet = world({ readOnly: true });
    expect(await quiet.choice.blocked(blocked("refused"), bot())).toBe("decline");
    expect(quiet.cards).toEqual([]);
    const w = world();
    await w.choice.blocked(blocked("refused"), bot());
    w.choice.sessionEnded("s_alpha");
    await Bun.sleep(0);
    expect([w.broker.cards().length, w.told]).toEqual([0, []]);
  });
});

test("in MOSS Code's window the app is MOSS Code on every card", async () => {
  for (const [why, title] of [["refused", "Use MOSS Code's browser instead?"], ["permissions", "Allow MOSS Code to use Google Chrome?"]] as const) {
    const w = world({ wait: 1 });
    void w.choice.blocked(blocked(why, "s_code"), { session: "s_code", waits: true });
    await Bun.sleep(5);
    expect(accessCardOf(w.cards[0]!)).toMatchObject({ title });
    expect(labels(w.cards[0]!)[0]).toContain("Use MOSS Code's browser");
    w.choice.sessionEnded("s_code");
  }
});

describe("macOS's permissions", () => {
  test("Set up access opens the guide; with both given the conversation goes on, told once", async () => {
    const w = world();
    await w.choice.blocked(blocked("permissions"), bot());
    await w.answer("setup");
    expect(w.mac.guides).toBe(1);
    expect(w.told).toEqual([]);
    w.mac.access = "given";
    await w.guideCloses();
    await w.guideCloses();
    expect(w.told).toEqual([["s_alpha", "Google Chrome can be used now. Go on with what you needed it for."]]);
  });

  test("given without the card (the guide came up by itself): the card goes and the conversation hears it", async () => {
    const w = world();
    await w.choice.blocked(blocked("permissions"), bot());
    w.mac.access = "given";
    await w.guideCloses();
    expect([w.broker.cards().length, w.told.length, w.mac.guides]).toEqual([0, 1, 0]);
  });

  test("closed without them, nothing is said and the next try shows the card again; both there already, none shows", async () => {
    const w = world();
    await w.choice.blocked(blocked("permissions"), bot());
    await w.answer("setup");
    await w.guideCloses();
    expect(w.told).toEqual([]);
    await w.choice.blocked(blocked("permissions"), bot());
    expect(w.cards).toHaveLength(2);
    const has = world({ access: "given" });
    expect(await has.choice.blocked(blocked("permissions"), bot())).toBe("decline");
    expect(has.cards).toEqual([]);
  });

  test("where MOSS Screen can't run or doesn't answer, there is nothing to set up: the card says so and has MOSS's browser", async () => {
    for (const access of ["none", "fails"] as const) {
      const w = world(access === "none" ? { access } : {});
      if (access === "fails") w.mac.fails = true;
      // Its app was never looked up, so it comes by its name alone.
      const q = BlockedQuestion.parse({ ...blocked("permissions"), id: "Google Chrome" });
      expect(await w.choice.blocked(q, bot())).toBe("cancel");
      expect(accessCardOf(w.cards[0]!)).toMatchObject({ title: "Use MOSS's browser instead?", note: "Google Chrome can't be used here right now.", mark: "browser" });
      expect(labels(w.cards[0]!)).toEqual([["Use MOSS's browser", "Not now"], []]);
      await w.answer("no");
      // The next try in that turn shows no second card.
      expect([await w.choice.blocked(q, bot()), w.cards.length]).toEqual(["decline", 1]);
    }
  });
});

describe("the person is using it", () => {
  test("the conversation hears once when they have stopped, and only if it was told to wait", async () => {
    const w = world();
    w.choice.free({ id: CHROME, name: "Google Chrome", session: "s_alpha" });
    expect(w.told).toEqual([]);
    expect(w.choice.busy(busy(), bot(), true)).toBe("accept");
    w.choice.free({ id: CHROME, name: "Google Chrome", session: "s_alpha" });
    w.choice.free({ id: CHROME, name: "Google Chrome", session: "s_alpha" });
    expect(w.told).toEqual([["s_alpha", "The person has stopped using Google Chrome. Look at it again and go on where you were."]]);
  });

  test("its session waits for it by the name the person uses, until they stop, the agent gets through, or OpenSky is gone", () => {
    const w = world();
    const about = { id: CHROME, name: "Google Chrome", session: "s_alpha" };
    w.choice.busy(busy(), bot(), true);
    expect(w.waits).toEqual([["s_alpha", "Chrome"]]);
    w.choice.free({ ...about, through: true });
    expect([w.waits.at(-1), w.waits.length, w.told]).toEqual([["s_alpha", undefined], 2, []]);
    w.choice.busy(busy(), bot(), true);
    w.choice.free(about);
    expect([w.waits.at(-1), w.waits.length, w.told.length]).toEqual([["s_alpha", undefined], 4, 1]);
    w.choice.busy(busy(), bot(), true);
    w.choice.gone(["s_other"]);
    expect(w.waits.length).toBe(5);
    w.choice.gone(["s_alpha"]);
    w.choice.free(about);
    expect([w.waits.at(-1), w.waits.length, w.told.length]).toEqual([["s_alpha", undefined], 6, 1]);
  });

  test("a routine's own run isn't told to wait for it, and a conversation that ended hears nothing", async () => {
    const w = world();
    expect(w.choice.busy(busy(), bot(), false)).toBe("cancel");
    w.choice.busy(busy(), bot(), true);
    w.choice.sessionEnded("s_alpha");
    w.choice.free({ id: CHROME, name: "Google Chrome", session: "s_alpha" });
    expect(w.told).toEqual([]);
  });
});

describe("one browser, two ways to it", () => {
  let now = 0;
  const ask = (access: AppAccess, id: string, also: string[]) => access.ask(AccessQuestion.parse({ version: 1, kind: "app", id, name: id === OWN ? "your own browser" : "Google Chrome", system: "mac", action: "click", session: "s_alpha", also }), bot());
  const answers = (rows: [string, "always" | "ask" | "refuse"][]) => {
    const access = new AppAccess({
      store: { load: () => rows.map(([id, answer]) => ({ id, kind: "app" as const, name: id, answer, at: ++now })), save: () => {} },
      broker: () => new MossApprovalBroker({ clock: new FakeClock(), levels: () => "automatic" }), computer: () => "Studio", now: () => ++now, standing: () => [OWN],
    });
    return access;
  };

  test("refusing their own browser refuses Chrome as an app, and the other way round, whatever the case of its name", async () => {
    expect(await ask(answers([[OWN, "refuse"]]), CHROME, [OWN])).toBe("decline");
    expect(await ask(answers([[CHROME, "always"], [OWN, "refuse"]]), CHROME, [OWN])).toBe("decline");
    expect(await ask(answers([["com.google.chrome", "refuse"]]), OWN, [CHROME, "com.brave.Browser"])).toBe("decline");
    expect(await ask(answers([["com.apple.TextEdit", "refuse"]]), OWN, [CHROME])).toBe("cancel");
  });

  test("an always for one is no yes to the other, and their later word about it counts", async () => {
    const access = answers([[OWN, "always"]]);
    expect(await ask(access, CHROME, [OWN])).toBe("cancel");
    const later = answers([[CHROME, "ask"], [OWN, "refuse"]]);
    expect(await ask(later, CHROME, [OWN])).toBe("decline");
    later.set(CHROME, "always");
    expect(await ask(later, CHROME, [OWN])).toBe("accept");
  });
});
