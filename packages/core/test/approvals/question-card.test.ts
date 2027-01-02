// The card about a question of macOS that a bot needs answered (approvals/system-question.ts, approvals/question-card.ts), here and where the bot's
// conversation is on another environment. macOS and OpenSky are stand-ins: no question is open anywhere and nothing is pressed.
import { afterEach, describe, expect, test } from "bun:test";
import { APP_ACCESS_QUESTION, LEVELS, LINK_FEATURE_APP_ACCESS, LINK_FEATURE_SYSTEM_QUESTION, type Card, type Level } from "@waifucave/moss-protocol";
import { AccessLink, type AccessConversation } from "../../src/approvals/app-access-link";
import { AppAccess, accessRowId } from "../../src/approvals/app-access";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { questionAnswerOf, questionRequest } from "../../src/approvals/question-card";
import { isOwnPermission, questionAskedLine, questionStandsLine, questionTurnOf, questionWord, QuestionAsked, SystemQuestions, type QuestionAsker, type QuestionDoor, type QuestionTurn } from "../../src/approvals/system-question";
import { UnlockAlways, type UnlockHolder } from "../../src/approvals/unlock-always";
import type { TurnInput } from "../../src/contracts/session-host";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeLinkNetwork } from "../../src/contracts/fakes/link-transport";

const closing: (() => void)[] = [];
afterEach(() => { for (const c of closing.splice(0)) c(); });
const settle = async () => { for (let i = 0; i < 8; i++) await Bun.sleep(1); };

const WORDS = "“claude” is an app downloaded from the Internet. Are you sure you want to open it?";
const asked = (over: Partial<QuestionAsked["question"]> = {}, wants = "Open", session = "s_alpha"): QuestionAsked => QuestionAsked.parse({
  version: 1, kind: "question", id: "system-question", name: "a question of the system", system: "mac", action: "answer_question", session, wants, why: "I need it to run your command.",
  question: { id: 33, pid: 41, program: "com.apple.coreservices.uiagent", words: WORDS, buttons: ["Cancel", "Open"], ...over },
});

/** OpenSky's side: what is open there, and what was pressed. */
class FakeMac implements QuestionDoor {
  open = true;
  end = "pressed";
  pressed: string[] = [];
  request = async (method: string, params: Record<string, unknown>) => {
    expect(method).toBe("opensky/question");
    if (typeof params.button !== "string") return { there: this.open };
    this.pressed.push(params.button);
    if (this.end === "pressed") this.open = false;
    return { end: this.end };
  };
}

function environment(name: string, o: { level?: Level; unasked?: boolean } = {}) {
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => o.level ?? "automatic" });
  broker.setBotNames((id) => (id === "alpha" ? "Alpha" : id === "beta" ? "Beta" : undefined));
  if (o.unasked === true) broker.setUnasked(() => true);
  const cards: Card[] = [], settled: string[] = [], told: [string, string][] = [];
  broker.watch((e) => { if (e.type === "requested") cards.push(e.card); else settled.push(e.outcome); });
  let listed: readonly UnlockHolder[] = [];
  const always = new UnlockAlways({ store: { load: () => [], save: (all) => { listed = [...all]; } }, now: () => 1 });
  const named = (who: { bot?: string }) => (who.bot === "beta" ? "Beta" : "Alpha");
  const questions = new SystemQuestions({
    computer: () => name, tell: (s, t) => told.push([s, t]), always, called: named, lookMs: 5,
    show: (card, who, answered) => broker.raiseHeld(questionRequest(card, { session: who.session, ...(who.bot === undefined ? {} : { bot: who.bot }), waits: false, named: named(who) }, name, name), (d) => answered(questionAnswerOf(d, card.buttons.length))),
    withdraw: (cardId) => { broker.withdrawHeld({ cardId }); },
  });
  closing.push(() => questions.close());
  return {
    name, broker, cards, settled, told, always, questions, listed: () => listed,
    answer: async (card: Card, option: string, role: "app" | "remote" = "app") => {
      const said = await broker.answer(card.id, { optionId: option, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: 1 } }, { role });
      await settle();
      return said;
    },
  };
}
const bot: QuestionAsker = { session: "s_alpha", bot: "alpha", waits: false, said: 1 }, beta: QuestionAsker = { session: "s_beta", bot: "beta", waits: false, said: 1 };
/** A run of Alpha's routine: its card is the bot's own conversation's. */
const run = (session: string, over: Partial<QuestionAsker> = {}): QuestionAsker => ({ session, bot: "alpha", waits: false, said: 1, quiet: true, alone: true, by: "Look after the game", home: { session: "s_alpha", bot: "alpha", waits: false }, ...over });
const text = (c: Card, field: string) => (c.fields[field as "reason"] as { text: string } | undefined)?.text;
const say = (s: string) => ({ say: s });

describe("a question of macOS in a bot's way", () => {
  test("the card shows at every level, and nothing is pressed meanwhile", async () => {
    for (const level of LEVELS) {
      const e = environment("Delta", { level }), mac = new FakeMac();
      expect(await e.questions.ask(asked(), bot, mac)).toEqual(say(questionAskedLine("Delta")));
      expect([level, e.cards.length, mac.pressed]).toEqual([level, 1, []]);
    }
  });

  test("it says which bot and why in the bot's words, and apart from that what macOS asks and its buttons, none of them as the one to press; it never expires", async () => {
    const e = environment("Delta");
    await e.questions.ask(asked(), bot, new FakeMac());
    const c = e.cards[0]!;
    expect(c).toMatchObject({ computer: "Delta", session: "s_alpha", bot: "alpha", access: "foreground", accessRow: accessRowId(APP_ACCESS_QUESTION), expiresAt: null });
    expect([text(c, "reason"), text(c, "detail")]).toEqual(["Alpha: “I need it to run your command.”", `macOS: ${WORDS}`]);
    expect(c.say).toMatchObject({ title: "Answer macOS on Delta?", line: "Alpha wants the answer “Open”.", acts: ["detail", "reason"],
      always: "Always allow counts for Alpha on Delta. MOSS can then open programs and give them access to this Mac without asking you." });
    expect(c.options).toEqual([{ id: "b0", kind: "approve", label: "Cancel" }, { id: "b1", kind: "approve", label: "Open" }, { id: "always", kind: "approve", label: "Always allow" }, { id: "no", kind: "deny", label: "Not now" }]);
  });

  test("the tapped button is pressed once, also where it isn't the one the bot wanted, and the bot hears what was asked and which button", async () => {
    const e = environment("Delta"), mac = new FakeMac();
    await e.questions.ask(asked(), bot, mac);
    await e.answer(e.cards[0]!, "b0");
    expect(mac.pressed).toEqual(["Cancel"]);
    expect(e.told).toEqual([["s_alpha", `The person chose “Cancel” for macOS's question on Delta (“${WORDS}”), and it was pressed. Look again and go on.`]]);
    expect(await e.answer(e.cards[0]!, "b1").catch(() => "over")).not.toBe("accepted");
    expect([mac.pressed, e.cards.length]).toEqual([["Cancel"], 1]);
  });

  test("a question that changed, is gone, covered or behind the lock isn't pressed, and a card says so", async () => {
    for (const [end, line] of [["changed", "macOS's question on Delta changed in the meantime."], ["gone", "macOS's question on Delta is no longer open."], ["covered", "Something lies over macOS's question on Delta."], ["locked", "Delta is locked, with macOS's question behind the lock."]] as const) {
      const e = environment("Delta"), mac = new FakeMac();
      mac.end = end;
      await e.questions.ask(asked(), bot, mac);
      await e.answer(e.cards[0]!, "b1");
      expect(e.cards[1]!.say).toMatchObject({ title: "Nothing was pressed", line });
      expect(e.cards[1]!.options).toEqual([{ id: "ok", kind: "deny", label: "OK" }]);
      expect(e.told[0]![1]).toContain("Nothing was pressed.");
      await e.answer(e.cards[1]!, "ok");
      expect([mac.pressed.length, e.told.length, e.cards.length]).toEqual([1, 1, 2]);
    }
  });

  test("where macOS takes no press from a program it is pressed once, and the card says to press it at the Mac, until the question is gone", async () => {
    const e = environment("Delta"), mac = new FakeMac();
    mac.end = "stands";
    await e.questions.ask(asked(), bot, mac);
    await e.answer(e.cards[0]!, "b1");
    expect(e.cards[1]!.say).toMatchObject({ title: "Press it at the Mac", line: "macOS wants this pressed at the Mac itself. The question is still on Delta's screen." });
    expect([mac.pressed, e.told.map((t) => t[1])]).toEqual([["Open"], [questionWord({ what: "stands", words: WORDS, button: "Open" }, "Delta")]]);
    mac.open = false;
    await Bun.sleep(20);
    expect([e.settled.at(-1), e.told.at(-1)![1]]).toEqual(["withdrawn", questionWord({ what: "over", words: WORDS }, "Delta")]);
  });

  test("\"Not now\" ends it: no second card for the same question until the person writes to the bot again", async () => {
    const e = environment("Delta"), mac = new FakeMac(), no = questionWord({ what: "declined", words: WORDS }, "Delta");
    await e.questions.ask(asked(), bot, mac);
    await e.answer(e.cards[0]!, "no");
    expect([e.told, mac.pressed]).toEqual([[["s_alpha", no]], []]);
    expect(await e.questions.ask(asked({ id: 34 }), bot, mac)).toEqual(say(no));
    expect(e.cards).toHaveLength(1);
    await e.questions.ask(asked({ words: "“other” is an app downloaded from the Internet." }), bot, mac);
    expect(e.cards).toHaveLength(2);
    expect(await e.questions.ask(asked({ id: 34 }), { ...bot, said: 2 }, mac)).toEqual(say(questionAskedLine("Delta")));
    expect(e.cards).toHaveLength(3);
  });

  test("asked again while its card waits, it stays one card; answered at the Mac itself, the card goes and the bot hears it", async () => {
    const e = environment("Delta"), mac = new FakeMac();
    await e.questions.ask(asked(), bot, mac);
    expect(await e.questions.ask(asked(), bot, mac)).toEqual(say(questionAskedLine("Delta")));
    expect(e.cards).toHaveLength(1);
    mac.open = false;
    await Bun.sleep(20);
    expect([e.settled, e.told, mac.pressed]).toEqual([["withdrawn"], [["s_alpha", questionWord({ what: "over", words: WORDS }, "Delta")]], []]);
  });

  test("a card of MOSS's own permissions is never raised; a download that came with MOSS is none of them", async () => {
    const e = environment("Delta"), mac = new FakeMac();
    e.always.give(bot, "Alpha");
    for (const [program, words] of [["com.apple.accessibility.universalAccessAuthWarn", "“MOSS Screen” would like to control this computer using accessibility features."], ["com.apple.UserNotificationCenter", "“MOSS Screen” would like to record this computer's screen and audio."]] as const) {
      const r = await e.questions.ask(asked({ program, words, buttons: ["Deny", "Open System Settings"] }, "Deny"), bot, mac);
      expect(r).toEqual(say(expect.stringContaining("a permission of MOSS's own") as unknown as string));
    }
    expect([e.cards, mac.pressed]).toEqual([[], []]);
    expect(isOwnPermission({ program: "com.apple.coreservices.uiagent", words: `${WORDS} MOSS downloaded this file today.` })).toBe(false);
    expect(isOwnPermission({ program: "com.apple.UserNotificationCenter", words: "“Mossy” would like to access the camera." })).toBe(false);
  });

  test("with the conversation its card goes, and a run whose conversation nobody here knows says it in its result", async () => {
    const e = environment("Delta"), mac = new FakeMac();
    await e.questions.ask(asked(), bot, mac);
    e.questions.sessionEnded("s_alpha");
    expect(e.settled).toEqual(["withdrawn"]);
    expect(await e.questions.ask(asked({}, "Open", "s_run"), { ...bot, session: "s_run", quiet: true }, mac)).toEqual(say(expect.stringContaining("Say in your result") as unknown as string));
    expect([e.cards.length, mac.pressed]).toEqual([1, []]);
  });
});

describe("a question in the way of what the bot does by itself", () => {
  const later = questionAskedLine("Delta", true);

  test("a routine's run brings one card in the bot's conversation, which says which routine asks; the run goes on", async () => {
    const e = environment("Delta", { unasked: true }), mac = new FakeMac();
    expect(await e.questions.ask(asked(), run("s_run"), mac)).toEqual(say(later));
    expect(e.cards).toHaveLength(1);
    expect(e.cards[0]).toMatchObject({ session: "s_alpha", bot: "alpha", expiresAt: null });
    expect(text(e.cards[0]!, "reason")).toBe("Alpha · Look after the game: “I need it to run your command.”");
    expect([e.cards[0]!.options.map((o) => o.id), e.cards[0]!.say?.always]).toEqual([["b0", "b1", "always", "no"], expect.stringContaining("Always allow counts for Alpha on Delta.")]);
    expect(mac.pressed).toEqual([]);
  });

  test("its next run brings no second one, in another window of the same question either; another question has its own card", async () => {
    const e = environment("Delta"), mac = new FakeMac();
    await e.questions.ask(asked(), run("s_run1"), mac);
    e.questions.sessionEnded("s_run1");
    expect(await e.questions.ask(asked(), run("s_run2"), mac)).toEqual(say(later));
    expect(await e.questions.ask(asked({ id: 71 }), run("s_run3"), mac)).toEqual(say(later));
    expect([e.cards.length, e.settled]).toEqual([1, []]);
    await e.questions.ask(asked({ id: 72, words: "“X” would like to access the camera." }), run("s_run3"), mac);
    expect(e.cards).toHaveLength(2);
  });

  test("answered after the run ended, it is pressed once, and the bot's conversation hears it", async () => {
    const e = environment("Delta"), mac = new FakeMac();
    await e.questions.ask(asked(), run("s_run"), mac);
    e.questions.sessionEnded("s_run");
    expect(e.settled).toEqual([]);
    await e.answer(e.cards[0]!, "b1");
    expect(mac.pressed).toEqual(["Open"]);
    expect(e.told).toEqual([["s_alpha", questionWord({ what: "pressed", words: WORDS, button: "Open", by: "Look after the game" }, "Delta")]]);
  });

  test("Always allow on a run's card counts for the bot: its next run presses without one", async () => {
    const e = environment("Delta"), mac = new FakeMac();
    await e.questions.ask(asked(), run("s_run1"), mac);
    await e.answer(e.cards[0]!, "always");
    expect(mac.pressed).toEqual([]);
    expect(await e.questions.ask(asked({ id: 90, words: "“X” would like to access the camera." }), run("s_run2"), mac)).toEqual({ press: true });
  });

  test("a run that still goes hears it too", async () => {
    const e = environment("Delta"), mac = new FakeMac();
    await e.questions.ask(asked(), run("s_run"), mac);
    await e.answer(e.cards[0]!, "b1");
    expect(e.told.map((t) => t[0])).toEqual(["s_alpha", "s_run"]);
  });

  test("a turn the bot began itself brings the card, also where that turn shows no other", async () => {
    const e = environment("Delta", { unasked: true }), mac = new FakeMac();
    expect(await e.questions.ask(asked(), { ...bot, alone: true }, mac)).toEqual(say(questionAskedLine("Delta")));
    expect(e.cards.map((c) => c.options.map((o) => o.id))).toEqual([["b0", "b1", "always", "no"]]);
    await e.answer(e.cards[0]!, "b1");
    expect(mac.pressed).toEqual(["Open"]);
  });

  test("\"Not now\" holds for the later runs, until the person writes to the bot or the question is another one", async () => {
    const e = environment("Delta"), mac = new FakeMac(), no = questionWord({ what: "declined", words: WORDS }, "Delta");
    await e.questions.ask(asked(), run("s_run1"), mac);
    await e.answer(e.cards[0]!, "no");
    expect(await e.questions.ask(asked({ id: 34 }), run("s_run2"), mac)).toEqual(say(no));
    expect(e.cards).toHaveLength(1);
    expect(await e.questions.ask(asked({ id: 35 }), run("s_run3", { said: 2 }), mac)).toEqual(say(later));
    expect([e.cards.length, mac.pressed]).toEqual([2, []]);
  });

  test("pressed once and still there: the next run is told that the person has the card, and it isn't pressed again", async () => {
    const e = environment("Delta"), mac = new FakeMac();
    mac.end = "stands";
    await e.questions.ask(asked(), run("s_run1"), mac);
    await e.answer(e.cards[0]!, "b1");
    expect(await e.questions.ask(asked(), run("s_run2"), mac)).toEqual(say(questionStandsLine("Delta")));
    expect([e.cards.length, mac.pressed]).toEqual([2, ["Open"]]);
  });
});

describe("Always allow for one bot", () => {
  /** Alpha's card was answered with it. */
  async function given() {
    const e = environment("Delta"), mac = new FakeMac();
    await e.questions.ask(asked(), bot, mac);
    await e.answer(e.cards[0]!, "always");
    return { e, mac };
  }

  test("it presses nothing by itself: the card is back for this question, without it, and the person picks the button", async () => {
    const { e, mac } = await given();
    expect([mac.pressed, e.listed()]).toEqual([[], [{ holder: "bot:alpha", name: "Alpha", at: 1 }]]);
    const c = e.cards[1]!;
    expect(c.say).toMatchObject({ title: "Answer macOS on Delta?", line: "Alpha may answer macOS on Delta from now on. Choose the answer to this question yourself." });
    expect([c.say?.always, c.options.map((o) => o.id)]).toEqual([undefined, ["b0", "b1", "no"]]);
    await e.answer(c, "b1");
    expect(mac.pressed).toEqual(["Open"]);
  });

  test("after Always allow the bot presses without a card, its routines too", async () => {
    const { e, mac } = await given();
    await e.answer(e.cards[1]!, "b1");
    expect(await e.questions.ask(asked({ id: 50, words: "“X” would like to access the camera.", program: "com.apple.UserNotificationCenter" }), bot, mac)).toEqual({ press: true });
    expect(await e.questions.ask(asked({}, "Open", "s_run"), { ...bot, session: "s_run", quiet: true }, mac)).toEqual({ press: true });
    expect(e.cards).toHaveLength(2);
  });

  test("another bot still gets the card, and so does Fully automatic alone", async () => {
    const { e, mac } = await given();
    expect(await e.questions.ask(asked({}, "Open", "s_beta"), beta, mac)).toEqual(say(questionAskedLine("Delta")));
    expect(e.cards.at(-1)).toMatchObject({ bot: "beta", options: expect.arrayContaining([{ id: "always", kind: "approve", label: "Always allow" }]) });
    const alone = environment("Delta", { level: "automatic" });
    await alone.questions.ask(asked(), bot, mac);
    expect(alone.cards).toHaveLength(1);
  });

  test("removed in Settings, or with the bot, the card is back", async () => {
    const { e, mac } = await given();
    await e.answer(e.cards[1]!, "b1");
    await e.always.take("bot:alpha");
    expect(await e.questions.ask(asked(), bot, mac)).toEqual(say(questionAskedLine("Delta")));
    expect(e.cards).toHaveLength(3);
  });

  test("a turn a message from outside began gets the card all the same", async () => {
    const { e, mac } = await given();
    await e.answer(e.cards[1]!, "b1");
    expect(await e.questions.ask(asked({ id: 51 }), { ...bot, outside: true }, mac)).toEqual(say(questionAskedLine("Delta")));
    expect([e.cards[2]!.options.map((o) => o.id), e.cards[2]!.say?.line]).toEqual([["b0", "b1", "no"], "Alpha wants the answer “Open”."]);
  });
});

test("only a bot's conversation, its routines' runs and its copies at a task may ask; a coding session never, whoever started it", () => {
  const views: Record<string, { kind: "bot" | "side-thread" | "agent" | "coding"; bot?: string; parent?: string; title?: string }> = {
    b_alpha: { kind: "bot", bot: "alpha" }, run: { kind: "side-thread", bot: "alpha", parent: "b_alpha", title: "Look after the game" }, agent: { kind: "agent", bot: "alpha", parent: "b_alpha" }, started: { kind: "coding", bot: "alpha" }, code: { kind: "coding" },
  };
  const host = { get: (id: string) => views[id], fromOutside: (id: string) => id === "run", personAt: () => 7, turnInputs: (): TurnInput[] => [] };
  expect(Object.keys(views).map((id) => questionTurnOf(host, id))).toEqual([{ bot: "alpha", said: 7, alone: true }, { bot: "alpha", outside: true, quiet: true, said: 7, main: "b_alpha", by: "Look after the game" }, undefined, undefined, undefined]);
  expect(questionTurnOf({ ...host, turnInputs: () => [{ from: "user", text: "Open it" }] as unknown as TurnInput[] }, "b_alpha")).toEqual({ bot: "alpha", said: 7 });
  expect(questionTurnOf(undefined, "b_alpha")).toBeUndefined();
});

describe("a bot whose conversation is on another environment", () => {
  function world(features: readonly string[] = [LINK_FEATURE_APP_ACCESS, LINK_FEATURE_SYSTEM_QUESTION]) {
    const net = new FakeLinkNetwork(), names: Record<string, string> = { dev_beta: "Beta", dev_delta: "Delta" }, turns: Record<string, QuestionTurn | undefined> = { s_alpha: { bot: "alpha", said: 1 } };
    const end = (device: string, conversations: Record<string, AccessConversation> = {}) => {
      const e = environment(names[device]!), access = new AppAccess({ store: { load: () => [], save: () => {} }, broker: () => e.broker, computer: () => e.name, now: () => 1 });
      const link = new AccessLink({
        transport: net.endpoint(device), mayCall: () => true, features: () => features, access, conversation: (s) => conversations[s], nameOf: (d) => names[d], broker: () => e.broker, tell: (s, t) => e.told.push([s, t]),
        questions: e.questions, questionTurn: (s) => (conversations[s] === undefined ? undefined : turns[s]), named: () => "Alpha", called: () => "Alpha", always: e.always,
      });
      closing.push(() => link.close());
      return { ...e, link };
    };
    const home = end("dev_beta", { s_alpha: { bot: "alpha", waits: false }, s_run: { bot: "alpha", waits: false }, s_code: { bot: "alpha", waits: true } }), delta = end("dev_delta");
    return { home, delta, turns, mac: new FakeMac(), who: (session = "s_alpha") => delta.link.questionAsker("dev_beta", session) };
  }

  test("the card shows there and names the Mac, the press is made here, and the bot hears it there", async () => {
    const { home, delta, mac, who } = world();
    expect(await delta.questions.ask(asked(), (await who())!, mac)).toEqual(say(questionAskedLine("Delta")));
    expect([home.cards.length, delta.cards.length]).toEqual([1, 0]);
    expect(home.cards[0]!.say?.title).toBe("Answer macOS on Delta?");
    await home.answer(home.cards[0]!, "b1");
    expect([mac.pressed, home.told]).toEqual([["Open"], [["s_alpha", questionWord({ what: "pressed", words: WORDS, button: "Open" }, "Delta")]]]);
  });

  test("a routine's run there brings one card in the bot's conversation there; answered once the run is over it is pressed here", async () => {
    const { home, delta, turns, mac, who } = world();
    turns.s_run = { bot: "alpha", said: 1, quiet: true, alone: true, main: "s_alpha", by: "Look after the game" };
    expect(await delta.questions.ask(asked(), (await who("s_run"))!, mac)).toEqual(say(questionAskedLine("Delta", true)));
    home.link.sessionEnded("s_run");
    await settle();
    expect(await delta.questions.ask(asked(), (await who("s_run"))!, mac)).toEqual(say(questionAskedLine("Delta", true)));
    expect([home.cards.map((c) => [c.session, c.options.map((o) => o.id)]), home.settled]).toEqual([[["s_alpha", ["b0", "b1", "always", "no"]]], []]);
    home.link.sessionEnded("s_run");
    await home.answer(home.cards[0]!, "b1");
    expect([mac.pressed, home.told[0]]).toEqual([["Open"], ["s_alpha", questionWord({ what: "pressed", words: WORDS, button: "Open", by: "Look after the game" }, "Delta")]]);
  });

  test("Always allow is kept on the Mac it was given for, and goes with the bot", async () => {
    const { home, delta, mac, who } = world();
    await delta.questions.ask(asked(), (await who())!, mac);
    await home.answer(home.cards[0]!, "always");
    expect([delta.listed().map((h) => [h.holder, h.device]), home.listed(), home.cards[1]!.options.map((o) => o.id)]).toEqual([[["bot:alpha", "dev_beta"]], [], ["b0", "b1", "no"]]);
    await home.answer(home.cards[1]!, "no");
    expect(await delta.questions.ask(asked({ id: 60, words: "Another?" }), (await who())!, mac)).toEqual({ press: true });
    delta.always.gone("bot:alpha");
    expect(await delta.questions.ask(asked({ id: 60, words: "Another?" }), (await who())!, mac)).toEqual(say(questionAskedLine("Delta")));
  });

  test("gone at the Mac itself, its card goes there too", async () => {
    const { home, delta, mac, who } = world();
    await delta.questions.ask(asked(), (await who())!, mac);
    mac.open = false;
    await Bun.sleep(30);
    expect([home.settled, home.told]).toEqual([["withdrawn"], [["s_alpha", questionWord({ what: "over", words: WORDS }, "Delta")]]]);
  });

  test("a coding session there is nobody who may ask, and an older MOSS neither", async () => {
    const { who } = world();
    expect(await who("s_code")).toBeUndefined();
    expect(await world([LINK_FEATURE_APP_ACCESS]).who()).toBeUndefined();
  });

  test("what began its turn is asked anew each time", async () => {
    const { turns, who } = world();
    expect((await who())!.outside).toBeUndefined();
    turns.s_alpha = { bot: "alpha", outside: true, said: 1 };
    expect((await who())!.outside).toBe(true);
  });
});
