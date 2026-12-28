// The card that asks the person to unlock a locked Mac for a bot or an agent (approvals/screen-lock.ts, approvals/unlock-card.ts), here and where the
// conversation is on another environment. MOSS Screen is a stand-in, the passwords are made up, and no screen is locked or unlocked.
import { afterEach, describe, expect, test } from "bun:test";
import { APP_ACCESS_UNLOCK, LINK_FEATURE_APP_ACCESS, LINK_FEATURE_SCREEN_LOCK, LINK_FEATURE_SCREEN_UNLOCK, SETTINGS_LIST_METHODS as M, type Card } from "@waifucave/moss-protocol";
import { AccessLink, type AccessConversation } from "../../src/approvals/app-access-link";
import { AccessQuestion, AppAccess, accessRowId, type AccessAsker } from "../../src/approvals/app-access";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { askedLine, declinedLine, lockedLine, ScreenLock, unlockedLine } from "../../src/approvals/screen-lock";
import { openPassword, sealPassword, UnlockCards } from "../../src/approvals/unlock-card";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeLinkNetwork } from "../../src/contracts/fakes/link-transport";
import { BoxKey } from "../../src/identity/box-key";
import type { MethodContext } from "../../src/rpc/handler";
import type { DisplayState } from "../../src/screen/display";
import type { ScreenOpener, UnlockEnd } from "../../src/screen/unlock";

const PASSWORD = "made up for this row";
const closing: (() => void)[] = [];
afterEach(() => { for (const c of closing.splice(0)) c(); });
/** At least `ms`, in as many turns of the loop: on a busy machine one long wait is over before the steps that follow each other had theirs (52191405273). */
const turns = async (ms: number) => { for (let i = 0; i < ms; i++) await Bun.sleep(1); };
const settle = () => turns(8);

/** A Mac with a lock screen that opens for one password, and what MOSS Screen does there. */
class FakeMac implements ScreenOpener {
  locked = true;
  password = PASSWORD;
  saved: string | undefined;
  held: string | undefined;
  steps: string[] = [];
  /** How the next unlock ends, whatever the password. */
  ends: UnlockEnd | undefined;
  used = false;
  meanwhile: (() => void) | undefined;
  kept = async () => this.saved !== undefined;
  enter = async (password: string, keep: boolean) => {
    this.steps.push(`enter${keep ? " and keep" : ""}`);
    if (password !== this.password) return false;
    if (keep) this.saved = password; else this.held = password;
    return true;
  };
  unlock = async () => {
    this.steps.push("unlock");
    await Bun.sleep(1);
    this.meanwhile?.();
    const given = this.held ?? this.saved, end = this.ends;
    this.held = undefined;
    this.ends = undefined;
    if (end !== undefined) return end;
    if (given === undefined) return "none";
    if (given !== this.password) { this.saved = undefined; return "wrong"; }
    this.locked = false;
    return "unlocked";
  };
  lock = async () => { this.steps.push("lock"); if (!this.used) this.locked = true; };
  forget = async () => { this.saved = undefined; };
}

/** One environment with its broker, its cards and, with `mac`, its screen. */
function environment(name: string, mac?: FakeMac, more: { agentWaitMs?: number; againMs?: number } = {}) {
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "automatic" });
  broker.setBotNames((id) => (id === "alpha" ? "Alpha" : undefined));
  const cards: Card[] = [], settled: string[] = [], told: [string, string][] = [], waits: (string | undefined)[] = [], blind: boolean[] = [], waiting = new Set<string>();
  broker.watch((e) => { if (e.type === "requested") cards.push(e.card); else settled.push(e.outcome); });
  const unlockCards = new UnlockCards(() => broker);
  const box = BoxKey.generate();
  const lock = new ScreenLock({
    display: {
      need: async (): Promise<DisplayState> => (mac?.locked === true ? "locked" : "on"), waitFor: (s) => { waiting.add(s); }, forget: (s) => { waiting.delete(s); }, ended: () => {},
    },
    computer: () => name, tell: (s, t) => told.push([s, t]), waits: (_s, c) => waits.push(c), ...(mac === undefined ? {} : { opener: mac }), cards: unlockCards,
    key: async () => ({ key: box.publicKeyBase64Url, open: (ask, sealed) => openPassword(box, ask, sealed) }), named: (who) => (who.bot === "alpha" ? "Alpha" : "MOSS Code"),
    blind: (on) => blind.push(on), agentWaitMs: 60, againMs: 5, ...more,
  });
  const access = new AppAccess({
    store: { load: () => [], save: () => {} }, broker: () => broker, computer: () => name, now: () => 1, ready: (q, who, waitMs) => lock.ready(q.id, who, waitMs), agentWaitMs: more.agentWaitMs ?? 60, ended: (s) => lock.turnEnded(s),
  });
  const methods = unlockCards.methods((device) => device === "dev_phone");
  const call = <T>(method: string, params: unknown, ctx: MethodContext = { caller: { kind: "user", client: "app" }, role: "app" } as MethodContext) => methods[method]!(params as never, ctx) as Promise<T>;
  return {
    name, broker, cards, settled, told, waits, blind, unlockCards, box, lock, access, call,
    /** The person unlocks it themselves: the display's helper says so to whoever waits. */
    byHand: () => { mac!.locked = false; for (const s of [...waiting]) { waiting.delete(s); lock.unlocked(s, true); } },
    about: async (card: Card) => (await call<{ card: { computer: string; field: boolean; ask: string; key: string } | null }>(M.unlockAbout.name, { card: card.id })).card,
    enter: (card: Card, password: string, keep = true) => call<{ ok: boolean; say?: string }>(M.unlockEnter.name, { card: card.id, password, keep }),
    answer: async (card: Card, option: string) => {
      expect(await broker.answer(card.id, { optionId: option, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: 1 } }, { role: "app" })).toBe("accepted");
      await settle();
    },
  };
}
const bot: AccessAsker = { session: "s_alpha", bot: "alpha", waits: false }, agent: AccessAsker = { session: "s_code", agent: "MOSS Code", waits: true };
const APP = "com.apple.TextEdit";
const text = (c: Card, field: string) => (c.fields[field as "reason"] as { text: string } | undefined)?.text;

describe("a locked Mac asks the person", () => {
  test("a bot's act is refused while the card shows; the card says who needs which screen, has two answers and no \"always\", and never expires", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    expect(await e.lock.ready(APP, bot)).toBe(askedLine("Delta"));
    expect(await e.lock.ready(APP, bot)).toBe(askedLine("Delta"));
    expect(e.cards).toHaveLength(1);
    const c = e.cards[0]!;
    expect(c).toMatchObject({ computer: "Delta", session: "s_alpha", bot: "alpha", access: "foreground", accessRow: accessRowId(APP_ACCESS_UNLOCK), expiresAt: null });
    expect(c.say).toMatchObject({ title: "Unlock Delta?", line: "Alpha needs Delta's screen, and it is locked. MOSS types your password and locks Delta again when Alpha is done." });
    expect(c.say?.always).toBeUndefined();
    expect(c.options).toEqual([{ id: "unlock", kind: "approve", label: "Unlock" }, { id: "no", kind: "deny", label: "Not now" }]);
    expect(await e.about(c)).toEqual({ computer: "Delta", field: true, ask: expect.any(String), key: e.box.publicKeyBase64Url });
    expect(mac.steps).toEqual([]);
  });

  test("the password is checked before the answer: a wrong one is said on the card, the right one opens it, and the bot hears one line", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    await e.lock.ready(APP, bot);
    const c = e.cards[0]!;
    expect(await e.enter(c, "another")).toEqual({ ok: false, say: "That isn't Delta's password. Nothing was typed." });
    expect(await e.enter(c, PASSWORD)).toEqual({ ok: true });
    await e.answer(c, "unlock");
    expect(mac.steps).toEqual(["enter and keep", "enter and keep", "unlock"]);
    expect([e.told, e.waits, e.blind]).toEqual([[["s_alpha", unlockedLine("Delta")]], ["Delta", undefined], [true, false]]);
    expect(await e.lock.ready(APP, bot)).toBeUndefined();
    expect(JSON.stringify([e.cards, e.told, e.waits])).not.toContain(PASSWORD);
    // Kept: the next card is only the question.
    mac.locked = true;
    await e.lock.ready(APP, bot);
    expect((await e.about(e.cards[1]!))?.field).toBe(false);
    await e.answer(e.cards[1]!, "unlock");
    expect(mac.locked).toBe(false);
  });

  test("for this once: the next time it asks for the password again", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    await e.lock.ready(APP, bot);
    await e.enter(e.cards[0]!, PASSWORD, false);
    await e.answer(e.cards[0]!, "unlock");
    expect([mac.locked, mac.saved]).toEqual([false, undefined]);
    mac.locked = true;
    await e.lock.ready(APP, bot);
    expect((await e.about(e.cards[1]!))?.field).toBe(true);
  });

  test("\"Not now\": the bot hears it, and is refused without another card until its next turn is over", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    await e.lock.ready(APP, bot);
    await e.answer(e.cards[0]!, "no");
    expect([e.told, e.waits, mac.steps]).toEqual([[["s_alpha", declinedLine("Delta")]], ["Delta", undefined], []]);
    expect(await e.lock.ready(APP, bot)).toBe(declinedLine("Delta"));
    expect(e.cards).toHaveLength(1);
    e.access.turnEnded("s_alpha");
    expect(await e.lock.ready(APP, bot)).toBe(askedLine("Delta"));
    expect(e.cards).toHaveLength(2);
  });

  test("an agent's call waits for the answer: it goes on by itself once the screen is open, and is told of a no", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac, { agentWaitMs: 2_000 });
    const act = e.access.ask(AccessQuestion.parse({ version: 1, kind: "app", id: APP, name: "TextEdit", system: "mac", action: "click", session: "s_code" }), agent);
    await settle();
    await e.answer(e.cards[0]!, "always");
    const c = e.cards[1]!;
    expect(c.say?.line).toBe("MOSS Code needs Delta's screen, and it is locked. MOSS types your password and locks Delta again when MOSS Code is done.");
    await e.enter(c, PASSWORD);
    await e.answer(c, "unlock");
    expect([await act, e.told]).toEqual(["accept", []]);
    mac.locked = true;
    const second = e.lock.ready(APP, agent);
    await settle();
    await e.answer(e.cards[2]!, "no");
    expect([await second, e.told]).toEqual([declinedLine("Delta"), []]);
  });

  test("nobody answers for long: the agent hears that and goes on; the card stays, and its answer is told later", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    expect(await e.lock.ready(APP, agent)).toBe(askedLine("Delta"));
    expect(e.settled).toEqual([]);
    await e.enter(e.cards[0]!, PASSWORD);
    await e.answer(e.cards[0]!, "unlock");
    expect(e.told).toEqual([["s_code", unlockedLine("Delta")]]);
  });

  test("the app's own card and this one together take no longer than one question may", async () => {
    const e = environment("Delta", new FakeMac(), { agentWaitMs: 300 }), began = performance.now();
    const act = e.access.ask(AccessQuestion.parse({ version: 1, kind: "app", id: APP, name: "TextEdit", system: "mac", action: "click", session: "s_code" }), agent);
    await Bun.sleep(200);
    await e.answer(e.cards[0]!, "always");
    expect(await act).toEqual({ refused: askedLine("Delta") });
    expect(performance.now() - began).toBeLessThan(420);
  });

  test("once the task is over the card is gone, and a password sent after that does nothing but say so", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    await e.lock.ready(APP, bot);
    e.lock.sessionEnded("s_alpha");
    expect(e.settled).toEqual(["withdrawn"]);
    expect(await e.enter(e.cards[0]!, PASSWORD)).toEqual({ ok: false, say: "This card is over. Nothing was typed." });
    expect([await e.about(e.cards[0]!), mac.steps, e.told]).toEqual([null, [], []]);
  });

  test("the person unlocks it themselves: every card goes, each bot hears it once, and nothing is locked after them", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    await e.lock.ready(APP, bot);
    await e.lock.ready(APP, { ...bot, session: "s_beta" });
    e.byHand();
    expect(e.settled).toEqual(["withdrawn", "withdrawn"]);
    expect(e.told).toEqual([["s_alpha", unlockedLine("Delta")], ["s_beta", unlockedLine("Delta")]]);
    expect(await e.lock.ready(APP, bot)).toBeUndefined();
    e.lock.turnEnded("s_alpha");
    await turns(20);
    expect([mac.steps, mac.locked]).toEqual([[], false]);
  });

  test("a lock screen that isn't as expected: the card is back and says so; so it is with a kept password that is no longer right, with its field", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    mac.saved = PASSWORD;
    mac.ends = "unexpected";
    await e.lock.ready(APP, bot);
    await e.answer(e.cards[0]!, "unlock");
    expect(text(e.cards[1]!, "reason")).toBe("Delta's lock screen didn't look as expected, so nothing was typed. Unlock it yourself.");
    expect(e.cards[1]!.say?.acts).toEqual(["reason"]);
    mac.password = "changed since";
    await e.answer(e.cards[1]!, "unlock");
    expect([text(e.cards[2]!, "reason"), (await e.about(e.cards[2]!))?.field, e.told]).toEqual(["That isn't Delta's password. Nothing was typed.", true, []]);
  });

  test("while it is opened no other act goes through", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    mac.saved = PASSWORD;
    let through: string | undefined = "waits";
    mac.meanwhile = () => { void e.lock.ready(APP, { ...bot, session: "s_other" }).then((r) => { through = r; expect(mac.locked).toBe(false); }); expect(through).toBe("waits"); };
    await e.lock.ready(APP, bot);
    await e.answer(e.cards[0]!, "unlock");
    expect([through, e.blind] as unknown[]).toEqual([undefined, [true, false]]);
  });
});

describe("locked again after", () => {
  test("when the last agent that uses it is done with its turn, not before", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    mac.saved = PASSWORD;
    await e.lock.ready(APP, bot);
    await e.answer(e.cards[0]!, "unlock");
    // The turn that was refused ends; the bot hasn't used it yet.
    expect(e.access.turnEnded("s_alpha")).toBe(true);
    await turns(15);
    expect(mac.locked).toBe(false);
    await e.lock.ready(APP, bot);
    await e.lock.ready(APP, agent);
    expect(e.lock.callOver("s_alpha")).toBe(true);
    expect(e.access.turnEnded("s_alpha")).toBe(false);
    await turns(15);
    expect(mac.locked).toBe(false);
    e.access.turnEnded("s_code");
    await turns(15);
    expect([mac.locked, mac.steps]).toEqual([true, ["unlock", "lock"]]);
    expect(e.lock.callOver("s_code")).toBe(false);
  });
});

describe("the screen is locked again at every end", () => {
  const open = async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    mac.saved = PASSWORD;
    await e.lock.ready(APP, bot);
    await e.answer(e.cards[0]!, "unlock");
    return { mac, e };
  };
  test("the turn over, stopped, or its conversation deleted or failed, and the bot removed", async () => {
    for (const end of [(e: ReturnType<typeof environment>) => e.access.turnEnded("s_alpha"), (e: ReturnType<typeof environment>) => e.lock.sessionEnded("s_alpha"), (e: ReturnType<typeof environment>) => e.lock.botGone("alpha")]) {
      const { mac, e } = await open();
      await e.lock.ready(APP, bot);
      end(e);
      await turns(15);
      expect([mac.locked, mac.steps.at(-1)]).toEqual([true, "lock"]);
    }
  });
  test("its conversation gone while the screen was being opened", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    mac.saved = PASSWORD;
    mac.meanwhile = () => e.lock.sessionEnded("s_alpha");
    await e.lock.ready(APP, bot);
    await e.answer(e.cards[0]!, "unlock");
    expect([mac.steps, mac.locked, e.told]).toEqual([["unlock", "lock"], true, []]);
  });
  test("its conversation gone before it used the screen", async () => {
    const { mac, e } = await open();
    e.lock.sessionEnded("s_alpha");
    await turns(10);
    expect(mac.locked).toBe(true);
  });
});

describe("where nobody can be asked", () => {
  test("an environment that nothing can open keeps the plain line, and so does a routine's own run", async () => {
    const mac = new FakeMac(), e = environment("Delta");
    const none = new ScreenLock({ display: { need: async () => "locked", waitFor: () => {}, forget: () => {}, ended: () => {} }, computer: () => "Delta", tell: () => {}, waits: () => {} });
    expect(await none.ready(APP, bot)).toBe(lockedLine("Delta", true));
    const here = environment("Delta", mac);
    expect(await here.lock.ready(APP, { ...bot, quiet: true })).toBe(lockedLine("Delta", false));
    expect([here.cards, e.cards]).toEqual([[], []]);
  });

  test("only the person's own window or paired phone reads the card's needs or sends a password", async () => {
    const e = environment("Delta", new FakeMac());
    await e.lock.ready(APP, bot);
    const card = e.cards[0]!.id;
    const as = (caller: unknown) => ({ caller, role: "remote" }) as MethodContext;
    for (const caller of [{ kind: "session", sessionId: "s_alpha", bot: "alpha" }, { kind: "user", client: "cli" }, { kind: "user", client: "ios", device: "dev_other" }]) {
      for (const [m, p] of [[M.unlockAbout.name, { card }], [M.unlockEnter.name, { card, password: PASSWORD, keep: true }]] as const) await expect((async () => e.call(m, p, as(caller)))()).rejects.toThrow();
    }
    expect(await e.call(M.unlockAbout.name, { card }, as({ kind: "user", client: "ios", device: "dev_phone" }))).toMatchObject({ card: { field: true } });
  });
});

describe("a conversation on another environment", () => {
  function world(features: readonly string[] = [LINK_FEATURE_APP_ACCESS, LINK_FEATURE_SCREEN_LOCK, LINK_FEATURE_SCREEN_UNLOCK]) {
    const net = new FakeLinkNetwork(), mac = new FakeMac();
    const names: Record<string, string> = { dev_beta: "Beta", dev_delta: "Delta" };
    const said: string[] = [];
    const end = (device: string, m?: FakeMac, conversations: Record<string, AccessConversation> = {}) => {
      const e = environment(names[device]!, m), transport = net.endpoint(device);
      const waits: (string | undefined)[] = [];
      const link = new AccessLink({
        transport, mayCall: () => true, features: () => features, access: e.access, conversation: (s) => conversations[s], nameOf: (d) => names[d], broker: () => e.broker,
        tell: (s, t) => e.told.push([s, t]), lock: e.lock, unlockCards: e.unlockCards, named: () => "Alpha", waitsForUnlock: (_s, c) => waits.push(c),
      });
      closing.push(() => link.close());
      return { ...e, link, far: waits };
    };
    const beta = end("dev_beta", undefined, { s_alpha: { bot: "alpha", waits: false } }), delta = end("dev_delta", mac);
    return { mac, beta, delta, said, act: async () => delta.lock.ready(APP, (await delta.link.asker("dev_beta", "s_alpha"))!) };
  }

  test("the card shows where the conversation is; the password goes sealed to the locked Mac, and the bot hears it there", async () => {
    const w = world();
    expect(await w.act()).toBe(askedLine("Delta"));
    await settle();
    expect([w.delta.cards, w.beta.cards.length, w.beta.far]).toEqual([[], 1, ["Delta"]]);
    const c = w.beta.cards[0]!;
    expect(c.say).toMatchObject({ title: "Unlock Delta?", line: "Alpha needs Delta's screen, and it is locked. MOSS types your password and locks Delta again when Alpha is done." });
    expect(await w.beta.about(c)).toMatchObject({ computer: "Delta", field: true, key: w.delta.box.publicKeyBase64Url });
    expect(await w.beta.enter(c, "another")).toEqual({ ok: false, say: "That isn't Delta's password. Nothing was typed." });
    expect(await w.beta.enter(c, PASSWORD)).toEqual({ ok: true });
    await w.beta.answer(c, "unlock");
    expect([w.mac.locked, w.mac.saved, w.beta.told, w.beta.far]).toEqual([false, PASSWORD, [["s_alpha", unlockedLine("Delta")]], ["Delta", undefined]]);
    // Its turn there is over: locked again here.
    await w.act();
    w.beta.link.turnEnded("s_alpha");
    await turns(25);
    expect(w.mac.locked).toBe(true);
  });

  test("a phone seals it itself: the environment in between passes on what only the locked Mac opens", async () => {
    const w = world();
    await w.act();
    await settle();
    const c = w.beta.cards[0]!, about = (await w.beta.about(c))!;
    const sealed = sealPassword(about.key, about.ask, PASSWORD);
    expect([openPassword(w.beta.box, about.ask, sealed), openPassword(w.delta.box, "0".repeat(24), sealed), openPassword(w.delta.box, about.ask, sealed)]).toEqual([undefined, undefined, PASSWORD]);
    const phone = { caller: { kind: "user", client: "ios", device: "dev_phone" }, role: "remote" } as MethodContext;
    expect(await w.beta.call(M.unlockEnter.name, { card: c.id, sealed, keep: false }, phone)).toEqual({ ok: true });
    await w.beta.answer(c, "unlock");
    expect([w.mac.locked, w.mac.saved]).toEqual([false, undefined]);
  });

  test("\"Not now\" goes back too, and the card goes when the person unlocks that Mac themselves", async () => {
    const w = world();
    await w.act();
    await settle();
    await w.beta.answer(w.beta.cards[0]!, "no");
    expect(w.beta.told).toEqual([["s_alpha", declinedLine("Delta")]]);
    w.delta.lock.turnEnded("peer:dev_beta:s_alpha");
    await w.act();
    await settle();
    w.delta.byHand();
    await settle();
    expect(w.beta.settled).toEqual(["denied", "withdrawn"]);
    expect(w.beta.told.at(-1)).toEqual(["s_alpha", unlockedLine("Delta")]);
  });

  test("an answer that comes when nothing there waits any more types nothing, and the conversation hears that", async () => {
    const w = world();
    await w.act();
    await settle();
    // That MOSS started again: its question is gone, the card here isn't.
    const { mac } = w, was = w.delta.lock.answered;
    w.delta.lock.answered = () => false;
    await w.beta.answer(w.beta.cards[0]!, "unlock");
    w.delta.lock.answered = was;
    expect(mac.steps).toEqual([]);
    expect(w.beta.told).toEqual([["s_alpha", "The person wanted to unlock Delta, but nothing there waits for it any more, so nothing was typed. If you still need its screen, try again and they are asked again."]]);
  });

  test("an environment whose MOSS is older shows that the conversation waits, and no card", async () => {
    const w = world([LINK_FEATURE_APP_ACCESS, LINK_FEATURE_SCREEN_LOCK]);
    expect(await w.act()).toBe(lockedLine("Delta", true));
    await settle();
    expect([w.beta.cards, w.beta.far]).toEqual([[], ["Delta"]]);
  });
});
