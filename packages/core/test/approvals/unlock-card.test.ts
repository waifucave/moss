// The card that asks the person to unlock a locked Mac for a bot or an agent (approvals/screen-lock.ts, approvals/unlock-card.ts), here and where the
// conversation is on another environment. MOSS Screen is a stand-in, the passwords are made up, and no screen is locked or unlocked.
import { afterEach, describe, expect, test } from "bun:test";
import { APP_ACCESS_UNLOCK, LINK_FEATURE_APP_ACCESS, LINK_FEATURE_SCREEN_LOCK, LINK_FEATURE_SCREEN_UNLOCK, LINK_FEATURE_SYSTEM_QUESTION, SETTINGS_LIST_METHODS as M, type Card } from "@waifucave/moss-protocol";
import { AccessLink, partsOfPeerSession, type AccessConversation } from "../../src/approvals/app-access-link";
import { AccessQuestion, AppAccess, accessRowId, type AccessAsker } from "../../src/approvals/app-access";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { askedLine, declinedLine, lockedLine, ScreenLock, unlockedLine, type ScreenLockOptions } from "../../src/approvals/screen-lock";
import type { QuestionTurn } from "../../src/approvals/system-question";
import { UnlockAlways, type UnlockHolder } from "../../src/approvals/unlock-always";
import { openPassword, sealPassword, UnlockCards } from "../../src/approvals/unlock-card";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeLinkNetwork } from "../../src/contracts/fakes/link-transport";
import { BoxKey } from "../../src/identity/box-key";
import type { MethodContext } from "../../src/rpc/handler";
import { DisplayKeeper, type DisplayHelperSays, type DisplayState } from "../../src/screen/display";
import type { ScreenOpener, UnlockEnd, UnlockWith } from "../../src/screen/unlock";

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
  enter = async (password: string) => {
    this.steps.push("enter");
    if (password !== this.password) return false;
    this.held = password;
    return true;
  };
  unlock = async (how: UnlockWith) => {
    this.steps.push(`unlock ${how}`);
    await Bun.sleep(1);
    this.meanwhile?.();
    const kept = how === "kept", given = kept ? this.saved : this.held, end = this.ends;
    if (!kept) this.held = undefined;
    this.ends = undefined;
    if (given === undefined) return "none";
    if (given !== this.password) { if (kept) this.saved = undefined; return "wrong"; }
    if (how === "typed-and-keep") this.saved = given;
    if (end !== undefined) return end;
    this.locked = false;
    return "unlocked";
  };
  lock = async () => { this.steps.push("lock"); if (!this.used) this.locked = true; };
  forget = async () => { this.saved = undefined; };
}

/** One environment with its broker, its cards and, with `mac`, its screen. */
function environment(name: string, mac?: FakeMac, more: { agentWaitMs?: number; againMs?: number; display?: ScreenLockOptions["display"]; unasked?: true; turn?: ScreenLockOptions["turn"] } = {}) {
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "automatic" });
  if (more.unasked === true) broker.setUnasked(() => true);
  broker.setBotNames((id) => (id === "alpha" ? "Alpha" : undefined));
  const cards: Card[] = [], settled: string[] = [], told: [string, string][] = [], waits: (string | undefined)[] = [], blind: boolean[] = [], waiting = new Set<string>();
  broker.watch((e) => { if (e.type === "requested") cards.push(e.card); else settled.push(e.outcome); });
  const unlockCards = new UnlockCards(() => broker);
  const box = BoxKey.generate();
  let listed: readonly UnlockHolder[] = [];
  const always = new UnlockAlways({ store: { load: () => [], save: (all) => { listed = [...all]; } }, now: () => 1, emptied: async () => { await mac?.forget(); } });
  const lock = new ScreenLock({
    display: {
      need: async (): Promise<DisplayState> => (mac?.locked === true ? "locked" : "on"), waitFor: (s) => { waiting.add(s); }, forget: (s) => { waiting.delete(s); }, ended: () => {},
    },
    computer: () => name, tell: (s, t) => told.push([s, t]), waits: (_s, c) => waits.push(c), ...(mac === undefined ? {} : { opener: mac, always }), cards: unlockCards, called: (who) => (who.bot === "alpha" ? "Alpha" : "Notes"),
    key: async () => ({ key: box.publicKeyBase64Url, open: (ask, sealed) => openPassword(box, ask, sealed) }), named: (who) => (who.bot === "alpha" ? "Alpha" : "MOSS Code"),
    blind: (on) => blind.push(on), agentWaitMs: 60, againMs: 5, ...more,
  });
  const access = new AppAccess({
    store: { load: () => [], save: () => {} }, broker: () => broker, computer: () => name, now: () => 1, ready: (q, who, waitMs) => lock.ready(q.id, who, waitMs), agentWaitMs: more.agentWaitMs ?? 60, ended: (s) => lock.turnEnded(s),
  });
  const methods = unlockCards.methods((device) => device === "dev_phone");
  const call = <T>(method: string, params: unknown, ctx: MethodContext = { caller: { kind: "user", client: "app" }, role: "app" } as MethodContext) => methods[method]!(params as never, ctx) as Promise<T>;
  return {
    name, broker, cards, settled, told, waits, blind, unlockCards, box, lock, access, call, always, listed: () => listed,
    /** The person unlocks it themselves: the display's helper says so to whoever waits. */
    byHand: () => { mac!.locked = false; for (const s of [...waiting]) { waiting.delete(s); lock.unlocked(s, true); } },
    about: async (card: Card) => (await call<{ card: { computer: string; field: boolean; kept?: true; ask: string; key: string } | null }>(M.unlockAbout.name, { card: card.id })).card,
    enter: (card: Card, password: string, keep = false) => call<{ ok: boolean; say?: string }>(M.unlockEnter.name, { card: card.id, password, keep }),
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
  test("a bot's act is refused while the card shows; the card says who needs which screen, has its three answers and a field, and never expires", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    expect(await e.lock.ready(APP, bot)).toBe(askedLine("Delta"));
    expect(await e.lock.ready(APP, bot)).toBe(askedLine("Delta"));
    expect(e.cards).toHaveLength(1);
    const c = e.cards[0]!;
    expect(c).toMatchObject({ computer: "Delta", session: "s_alpha", bot: "alpha", access: "foreground", accessRow: accessRowId(APP_ACCESS_UNLOCK), expiresAt: null });
    expect(c.say).toMatchObject({ title: "Unlock Delta?", line: "Alpha needs Delta's screen, and it is locked. MOSS types your password and locks Delta again when Alpha is done." });
    expect(c.say?.always).toBe("Always allow counts for Alpha on Delta.");
    expect(c.options).toEqual([{ id: "unlock", kind: "approve", label: "Unlock once" }, { id: "always", kind: "approve", label: "Always allow" }, { id: "no", kind: "deny", label: "Not now" }]);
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
    expect(mac.steps).toEqual(["enter", "enter", "unlock typed"]);
    expect([e.told, e.waits, e.blind]).toEqual([[["s_alpha", unlockedLine("Delta")]], ["Delta", undefined], [true, false]]);
    expect(await e.lock.ready(APP, bot)).toBeUndefined();
    expect(JSON.stringify([e.cards, e.told, e.waits])).not.toContain(PASSWORD);
  });

  test("\"Unlock once\" asks for the password every time and keeps nothing, whatever an older app's switch says; one kept before stays, and isn't used", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    for (const [n, saved] of [[0, undefined], [1, PASSWORD]] as const) {
      mac.locked = true;
      mac.saved = saved;
      await e.lock.ready(APP, bot);
      const c = e.cards[n]!;
      expect(await e.about(c)).toMatchObject({ field: true, ...(saved === undefined ? {} : { kept: true }) });
      await e.enter(c, PASSWORD, true);
      await e.answer(c, "unlock");
      expect([mac.locked, mac.saved, mac.steps.at(-1), e.always.list()]).toEqual([false, saved, "unlock typed", []]);
      e.lock.sessionEnded("s_alpha");
      await turns(10);
    }
    // Answered with none typed: it says so, and the kept one isn't taken instead.
    await e.lock.ready(APP, bot);
    await e.answer(e.cards[2]!, "unlock");
    expect([mac.locked, mac.steps.at(-1), text(e.cards[3]!, "reason")]).toEqual([true, "lock", "Enter Delta's password in MOSS on an environment or a phone."]);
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
    await e.answer(e.cards[0]!, "always");
    expect(text(e.cards[1]!, "reason")).toBe("Delta's lock screen didn't look as expected, so nothing was typed. Unlock it yourself.");
    expect(e.cards[1]!.say?.acts).toEqual(["reason"]);
    mac.password = "changed since";
    await e.answer(e.cards[1]!, "always");
    expect([text(e.cards[2]!, "reason"), await e.about(e.cards[2]!), e.told]).toMatchObject(["The password kept on Delta is no longer right. Nothing was typed. Enter it again.", { field: true }, []]);
    expect((await e.about(e.cards[2]!))?.kept).toBeUndefined();
  });

  test("while it is opened no other act goes through", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    let through: string | undefined = "waits";
    mac.meanwhile = () => { void e.lock.ready(APP, { ...bot, session: "s_other" }).then((r) => { through = r; expect(mac.locked).toBe(false); }); expect(through).toBe("waits"); };
    await e.lock.ready(APP, bot);
    await e.enter(e.cards[0]!, PASSWORD);
    await e.answer(e.cards[0]!, "unlock");
    expect([through, e.blind] as unknown[]).toEqual([undefined, [true, false]]);
  });
});

describe("locked again after", () => {
  test("when the last agent that uses it is done with its turn, not before", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    await e.lock.ready(APP, bot);
    await e.enter(e.cards[0]!, PASSWORD);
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
    expect([mac.locked, mac.steps]).toEqual([true, ["enter", "unlock typed", "lock"]]);
    expect(e.lock.callOver("s_code")).toBe(false);
  });
});

describe("the screen is locked again at every end", () => {
  const open = async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    await e.lock.ready(APP, bot);
    await e.enter(e.cards[0]!, PASSWORD);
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
    mac.meanwhile = () => e.lock.sessionEnded("s_alpha");
    await e.lock.ready(APP, bot);
    await e.enter(e.cards[0]!, PASSWORD);
    await e.answer(e.cards[0]!, "unlock");
    expect([mac.steps, mac.locked, e.told]).toEqual([["enter", "unlock typed", "lock"], true, []]);
  });
  test("its conversation gone before it used the screen", async () => {
    const { mac, e } = await open();
    e.lock.sessionEnded("s_alpha");
    await turns(10);
    expect(mac.locked).toBe(true);
  });
});

describe("\"Always allow\"", () => {
  /** Alpha has it, and the Mac is locked again. */
  const given = async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    await e.lock.ready(APP, bot);
    await e.enter(e.cards[0]!, PASSWORD);
    await e.answer(e.cards[0]!, "always");
    await e.lock.ready(APP, bot);
    e.lock.turnEnded("s_alpha");
    await turns(15);
    mac.steps = [];
    return { mac, e };
  };

  test("the password is asked the first time and kept; from then on that bot needs no card, and the Mac is locked again after", async () => {
    const { mac, e } = await given();
    expect([mac.locked, mac.saved, e.listed()]).toEqual([true, PASSWORD, [{ holder: "bot:alpha", name: "Alpha", at: 1 }]]);
    expect(await e.lock.ready(APP, bot)).toBeUndefined();
    expect([mac.locked, mac.steps, e.cards.length, e.blind.slice(-2)]).toEqual([false, ["unlock kept"], 1, [true, false]]);
    e.lock.turnEnded("s_alpha");
    await turns(15);
    expect([mac.locked, mac.steps]).toEqual([true, ["unlock kept", "lock"]]);
    expect(JSON.stringify([e.cards, e.told, e.listed()])).not.toContain(PASSWORD);
  });

  test("it is that bot's, in a side thread and a routine's own run too; any other bot or session still has its card, and a routine of another bot is refused", async () => {
    const { mac, e } = await given();
    expect(await e.lock.ready(APP, { ...bot, session: "s_run", quiet: true })).toBeUndefined();
    e.lock.sessionEnded("s_run");
    await turns(10);
    expect(mac.locked).toBe(true);
    expect(await e.lock.ready(APP, { session: "s_beta", bot: "beta", waits: false, quiet: true })).toBe(lockedLine("Delta", false));
    expect(await e.lock.ready(APP, { session: "s_beta", bot: "beta", waits: false })).toBe(askedLine("Delta"));
    expect(await e.lock.ready(APP, agent)).toBe(askedLine("Delta"));
    expect(e.cards).toHaveLength(3);
  });

  test("a coding session's is its own and its helpers', and its card says so", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    await e.lock.ready(APP, { ...agent, session: "s_helper", top: "s_code" });
    expect(e.cards[0]!.say?.always).toBe("Always allow counts for this session on Delta.");
    await e.enter(e.cards[0]!, PASSWORD);
    await e.answer(e.cards[0]!, "always");
    expect(e.listed()).toEqual([{ holder: "session:s_code", name: "Notes", at: 1 }]);
    for (const session of ["s_code", "s_helper2"]) {
      mac.locked = true;
      expect(await e.lock.ready(APP, { ...agent, session, ...(session === "s_code" ? {} : { top: "s_code" }) })).toBeUndefined();
    }
    mac.locked = true;
    expect(await e.lock.ready(APP, { ...agent, session: "s_other" })).toBe(askedLine("Delta"));
  });

  test("where a password is kept already the next one needs none typed", async () => {
    const { mac, e } = await given(), beta: AccessAsker = { session: "s_beta", bot: "beta", waits: false };
    await e.lock.ready(APP, beta);
    expect(await e.about(e.cards[1]!)).toMatchObject({ field: true, kept: true });
    await e.answer(e.cards[1]!, "always");
    expect([mac.locked, mac.steps, e.listed().map((h) => h.holder)]).toEqual([false, ["unlock kept"], ["bot:alpha", "bot:beta"]]);
  });

  test("the kept password is no longer right: one try, then the card with its field says so, and nothing is tried by itself after that", async () => {
    const { mac, e } = await given();
    mac.password = "changed since";
    expect(await e.lock.ready(APP, bot)).toBe(askedLine("Delta"));
    expect([mac.steps, text(e.cards[1]!, "reason"), (await e.about(e.cards[1]!))?.kept]).toEqual([["unlock kept"], "The password kept on Delta is no longer right. Nothing was typed. Enter it again.", undefined]);
    await e.lock.ready(APP, bot);
    expect([mac.steps.length, e.cards.length]).toEqual([1, 2]);
    await e.enter(e.cards[1]!, "changed since");
    await e.answer(e.cards[1]!, "always");
    expect([mac.locked, mac.saved]).toEqual([false, "changed since"]);
  });

  test("a lock screen that isn't as expected, or stays locked: one try, in words, and none by itself until it was open", async () => {
    for (const [end, says] of [["unexpected", "Delta's lock screen didn't look as expected, so nothing was typed. Unlock it yourself."], ["stayed", "Delta stayed locked. Unlock it yourself."]] as const) {
      const { mac, e } = await given();
      mac.ends = end;
      expect(await e.lock.ready(APP, { ...bot, session: "s_run", quiet: true })).toBe(lockedLine("Delta", false));
      expect(await e.lock.ready(APP, { ...bot, session: "s_run", quiet: true })).toBe(lockedLine("Delta", false));
      expect([mac.steps, e.cards.length]).toEqual([["unlock kept"], 1]);
      expect(await e.lock.ready(APP, bot)).toBe(askedLine("Delta"));
      expect([mac.steps.length, text(e.cards[1]!, "reason")]).toEqual([1, undefined]);
      e.byHand();
      mac.locked = true;
      expect(await e.lock.ready(APP, { ...bot, session: "s_run", quiet: true })).toBeUndefined();
      const second = await given();
      second.mac.ends = end;
      await second.e.lock.ready(APP, bot);
      expect(text(second.e.cards[1]!, "reason")).toBe(says);
    }
  });

  test("the real display's keeper: after a try that didn't open it, the person unlocking it by hand is still heard, and the next time it is tried again", async () => {
    // A helper that ends as soon as nobody needs or waits for the display, as the real one.
    const mac = new FakeMac();
    let says: DisplayHelperSays | undefined, running = 0, e: ReturnType<typeof environment>;
    const keeper = new DisplayKeeper({
      start: async (s) => {
        running++;
        says = s;
        const look = () => s.line(JSON.stringify({ ev: "screen", awake: true, locked: mac.locked }));
        queueMicrotask(look);
        return { look: () => queueMicrotask(look), end: () => { running--; if (says === s) says = undefined; queueMicrotask(() => s.gone()); } };
      },
      unlocked: (session, really) => e.lock.unlocked(session, really), betweenMs: 5, afterMs: 1,
    });
    closing.push(() => keeper.close());
    e = environment("Delta", mac, { display: keeper });
    mac.saved = PASSWORD;
    e.always.give(bot, "Alpha");
    // (MOSS Screen takes its time to answer.)
    e.lock.turnEnded("s_alpha");
    const kept = mac.kept;
    mac.kept = async () => { await Bun.sleep(10); return kept(); };
    const byHand = async () => { mac.locked = false; says?.line(JSON.stringify({ ev: "unlocked" })); await settle(); };
    for (const quiet of [false, true]) {
      mac.locked = true;
      mac.ends = "unexpected";
      const steps = mac.steps.length, who = { ...bot, ...(quiet ? { quiet: true as const } : {}) };
      expect(await e.lock.ready(APP, who)).toBe(quiet ? lockedLine("Delta", false) : askedLine("Delta"));
      await turns(15);
      expect(running).toBe(1);
      await byHand();
      expect([e.settled, e.told]).toEqual([["withdrawn"], [["s_alpha", unlockedLine("Delta")]]]);
      mac.locked = true;
      expect(await e.lock.ready(APP, who)).toBeUndefined();
      expect(mac.steps.slice(steps).filter((s) => s !== "lock")).toEqual(["unlock kept", "unlock kept"]);
    }
  });

  test("an act that looked at the locked screen when it began is told to look again once it is open", async () => {
    const { mac, e } = await given();
    expect(await e.lock.ready(APP, bot, 60, false, true)).toBe(unlockedLine("Delta"));
    expect([mac.locked, mac.steps, e.cards.length]).toEqual([false, ["unlock kept"], 1]);
    expect(await e.lock.ready(APP, bot, 60, false, true)).toBeUndefined();
  });

  test("two at once: it is opened once, for both", async () => {
    const { mac, e } = await given();
    expect(await Promise.all([e.lock.ready(APP, bot), e.lock.ready(APP, { ...bot, session: "s_side" })])).toEqual([undefined, undefined]);
    expect(mac.steps).toEqual(["unlock kept"]);
  });

  test("an \"Always allow\" pressed while the screen is being opened for another is kept too; one of a session deleted meanwhile isn't", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac), beta: AccessAsker = { session: "s_beta", bot: "beta", waits: false };
    await e.lock.ready(APP, bot);
    await e.lock.ready(APP, beta);
    await e.enter(e.cards[0]!, PASSWORD);
    // The second answer comes while the first one's opening goes on.
    let second: Promise<void> | undefined;
    mac.meanwhile = () => { mac.meanwhile = undefined; second = e.answer(e.cards[1]!, "always"); };
    await e.answer(e.cards[0]!, "always");
    await second;
    await settle();
    expect([mac.locked, e.listed().map((h) => h.holder)]).toEqual([false, ["bot:alpha", "bot:beta"]]);
    const gone = new FakeMac(), d = environment("Delta", gone);
    await d.lock.ready(APP, agent);
    await d.enter(d.cards[0]!, PASSWORD);
    gone.meanwhile = () => d.lock.sessionEnded("s_code");
    await d.answer(d.cards[0]!, "always");
    expect(d.always.list()).toEqual([]);
  });

  test("taken away: that bot has its card again, and the password goes with the last one", async () => {
    const { mac, e } = await given();
    await e.lock.ready(APP, { session: "s_beta", bot: "beta", waits: false });
    await e.answer(e.cards[1]!, "always");
    await e.always.take("bot:alpha");
    expect(mac.saved).toBe(PASSWORD);
    mac.locked = true;
    expect(await e.lock.ready(APP, bot)).toBe(askedLine("Delta"));
    e.always.gone("bot:beta");
    await settle();
    expect([mac.saved, e.listed()]).toEqual([undefined, []]);
  });

  test("a password kept from before, with nobody allowed: not used without a card", async () => {
    const mac = new FakeMac(), e = environment("Delta", mac);
    mac.saved = PASSWORD;
    expect(await e.lock.ready(APP, bot)).toBe(askedLine("Delta"));
    expect([mac.steps, mac.locked]).toEqual([[], true]);
  });
});

describe("the screen locked for what the bot does by itself", () => {
  /** When the person last wrote to Alpha. */
  let said = 1;
  const HOME = { session: "s_alpha", bot: "alpha", waits: false } as const, LATER = askedLine("Delta", false, true);
  const run = (session: string): AccessAsker => ({ session, bot: "alpha", waits: false, quiet: true });
  const world = () => {
    said = 1;
    const mac = new FakeMac();
    return { mac, e: environment("Delta", mac, { unasked: true, turn: async (who) => ({ alone: true, said, ...(who.quiet === true ? { home: HOME, by: "Look after the game" } : {}) }) }) };
  };

  test("a routine's run brings one card in the bot's conversation, which says which routine needs it; its next run brings no second one", async () => {
    const { mac, e } = world();
    expect(await e.lock.ready(APP, run("s_run1"))).toBe(LATER);
    e.lock.turnEnded("s_run1");
    e.lock.sessionEnded("s_run1");
    expect(await e.lock.ready(APP, run("s_run2"))).toBe(LATER);
    expect([e.cards.length, e.settled, mac.steps]).toEqual([1, [], []]);
    expect(e.cards[0]).toMatchObject({ session: "s_alpha", bot: "alpha", expiresAt: null, say: { title: "Unlock Delta?" } });
    expect(text(e.cards[0]!, "reason")).toBe("Alpha · Look after the game");
  });

  test("answered after the run ended, it is opened once; the bot's conversation hears it, and it is locked again once that is done", async () => {
    const { mac, e } = world();
    await e.lock.ready(APP, run("s_run"));
    e.lock.sessionEnded("s_run");
    await e.enter(e.cards[0]!, PASSWORD);
    await e.answer(e.cards[0]!, "unlock");
    expect([mac.steps, e.told]).toEqual([["enter", "unlock typed"], [["s_alpha", unlockedLine("Delta", "Look after the game")]]]);
    expect(await e.lock.ready(APP, HOME)).toBeUndefined();
    e.lock.turnEnded("s_alpha");
    await turns(10);
    expect([mac.steps.at(-1), mac.locked]).toEqual(["lock", true]);
  });

  test("a run that still goes hears it too, and it isn't locked before that is done", async () => {
    const { mac, e } = world();
    await e.lock.ready(APP, run("s_run"));
    await e.enter(e.cards[0]!, PASSWORD);
    await e.answer(e.cards[0]!, "unlock");
    expect(e.told.map((t) => t[0])).toEqual(["s_alpha", "s_run"]);
    expect(await e.lock.ready(APP, HOME)).toBeUndefined();
    expect(await e.lock.ready(APP, run("s_run"))).toBeUndefined();
    e.lock.turnEnded("s_alpha");
    await turns(10);
    expect(mac.locked).toBe(false);
    e.lock.turnEnded("s_run");
    await turns(10);
    expect(mac.locked).toBe(true);
  });

  test("a turn the bot began itself brings the card, also where that turn shows no other", async () => {
    const { e } = world();
    expect(await e.lock.ready(APP, HOME)).toBe(askedLine("Delta"));
    expect(e.cards).toHaveLength(1);
  });

  test("\"Not now\" holds for the later runs, until the person writes to the bot or the screen was open once", async () => {
    const { mac, e } = world();
    await e.lock.ready(APP, run("s_run1"));
    await e.answer(e.cards[0]!, "no");
    e.lock.turnEnded("s_alpha");
    expect(await e.lock.ready(APP, run("s_run2"))).toBe(declinedLine("Delta"));
    expect(e.cards).toHaveLength(1);
    said = 2;
    expect(await e.lock.ready(APP, run("s_run3"))).toBe(LATER);
    await e.answer(e.cards[1]!, "no");
    expect(await e.lock.ready(APP, run("s_run4"))).toBe(declinedLine("Delta"));
    e.byHand();
    mac.locked = true;
    expect(await e.lock.ready(APP, run("s_run5"))).toBe(LATER);
    expect(e.cards).toHaveLength(3);
  });

  test("the person unlocks it themselves: the card goes", async () => {
    const { e } = world();
    await e.lock.ready(APP, run("s_run"));
    e.lock.sessionEnded("s_run");
    e.byHand();
    expect([e.settled, e.told]).toEqual([["withdrawn"], [["s_alpha", unlockedLine("Delta", "Look after the game")]]]);
  });
});

describe("where nobody can be asked", () => {
  test("an environment that nothing can open keeps the plain line, and so does a run whose conversation nobody here knows", async () => {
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
  function world(features: readonly string[] = [LINK_FEATURE_APP_ACCESS, LINK_FEATURE_SCREEN_LOCK, LINK_FEATURE_SCREEN_UNLOCK], turn?: (session: string) => QuestionTurn) {
    const net = new FakeLinkNetwork(), mac = new FakeMac();
    const names: Record<string, string> = { dev_beta: "Beta", dev_delta: "Delta" };
    const said: string[] = [];
    const here: Record<string, boolean> = {}, links: Record<string, AccessLink> = {};
    const end = (device: string, m?: FakeMac, conversations: Record<string, AccessConversation> = {}) => {
      const e = environment(names[device]!, m, turn === undefined ? {} : { turn: async (who) => { const at = partsOfPeerSession(who.session)!; return links[device]!.questionAsker(at.device, at.session); } }), transport = net.endpoint(device);
      const waits: (string | undefined)[] = [];
      const link = new AccessLink({
        transport, mayCall: () => true, features: () => features, access: e.access, conversation: (s) => conversations[s], nameOf: (d) => names[d], broker: () => e.broker,
        tell: (s, t) => e.told.push([s, t]), lock: e.lock, unlockCards: e.unlockCards, ...(turn === undefined ? {} : { questionTurn: turn }), named: () => "Alpha", called: (s) => (s === "s_notes" ? "Notes" : "Alpha"), always: e.always, still: (w) => here[w.bot ?? w.session!] !== false, waitsForUnlock: (_s, c) => waits.push(c),
      });
      links[device] = link;
      closing.push(() => link.close());
      return { ...e, link, far: waits };
    };
    const beta = end("dev_beta", undefined, { s_alpha: { bot: "alpha", waits: false }, ...(turn === undefined ? {} : { s_run: { bot: "alpha", waits: false } }), s_helper: { agent: "MOSS Code", waits: false, top: "s_notes" } }), delta = end("dev_delta", mac);
    return { mac, net, here, beta, delta, said, act: async (session = "s_alpha") => delta.lock.ready(APP, (await delta.link.asker("dev_beta", session))!) };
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
    expect([w.mac.locked, w.mac.saved, w.beta.told, w.beta.far]).toEqual([false, undefined, [["s_alpha", unlockedLine("Delta")]], ["Delta", undefined]]);
    // Its turn there is over: locked again here.
    await w.act();
    w.beta.link.turnEnded("s_alpha");
    await turns(25);
    expect(w.mac.locked).toBe(true);
  });

  test("a routine's run there brings one card in the bot's conversation there; answered once the run is over it is opened here, and \"Not now\" holds until the person writes", async () => {
    let said = 1;
    const w = world([LINK_FEATURE_APP_ACCESS, LINK_FEATURE_SCREEN_LOCK, LINK_FEATURE_SCREEN_UNLOCK, LINK_FEATURE_SYSTEM_QUESTION], (s) => ({ bot: "alpha", said, alone: true, ...(s === "s_run" ? { quiet: true, main: "s_alpha", by: "Look after the game" } : {}) }));
    const LATER = askedLine("Delta", false, true);
    expect(await w.act("s_run")).toBe(LATER);
    w.beta.link.sessionEnded("s_run");
    await settle();
    expect(await w.act("s_run")).toBe(LATER);
    await settle();
    expect([w.beta.cards.map((c) => [c.session, text(c, "reason")]), w.beta.settled]).toEqual([[["s_alpha", "Alpha · Look after the game"]], []]);
    await w.beta.answer(w.beta.cards[0]!, "no");
    w.beta.link.turnEnded("s_alpha");
    await settle();
    expect(await w.act("s_run")).toBe(declinedLine("Delta"));
    said = 2;
    expect(await w.act("s_run")).toBe(LATER);
    w.beta.link.sessionEnded("s_run");
    await settle();
    const c = w.beta.cards[1]!;
    await w.beta.enter(c, PASSWORD);
    await w.beta.answer(c, "unlock");
    expect([w.beta.cards.length, w.mac.locked, w.beta.told.at(-1)]).toEqual([2, false, ["s_alpha", unlockedLine("Delta", "Look after the game")]]);
  });

  test("a \"Not now\" there holds until a turn there is over", async () => {
    const w = world();
    await w.act();
    await settle();
    await w.beta.answer(w.beta.cards[0]!, "no");
    expect(await w.act()).toBe(declinedLine("Delta"));
    w.beta.link.turnEnded("s_alpha");
    await settle();
    expect(await w.act()).toBe(askedLine("Delta"));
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

  test("\"Always allow\" is kept on the locked Mac for that bot, or that session and its helpers; the next time there is no card, and it is locked again when the turn there is over", async () => {
    const w = world();
    await w.act();
    await settle();
    expect(w.beta.cards[0]!.say?.always).toBe("Always allow counts for Alpha on Delta.");
    await w.beta.enter(w.beta.cards[0]!, PASSWORD);
    await w.beta.answer(w.beta.cards[0]!, "always");
    expect([w.mac.locked, w.mac.saved, w.delta.listed(), w.beta.listed()]).toEqual([false, PASSWORD, [{ holder: "bot:alpha", name: "Alpha", at: 1, device: "dev_beta" }], []]);
    for (let turn = 0; turn < 2; turn++) {
      expect(await w.act()).toBeUndefined();
      w.beta.link.turnEnded("s_alpha");
      await turns(25);
      expect([w.mac.locked, w.beta.cards.length]).toEqual([true, 1]);
    }
    await w.act("s_helper");
    await settle();
    await w.beta.answer(w.beta.cards[1]!, "always");
    expect(w.delta.listed().at(-1)).toEqual({ holder: "session:peer:dev_beta:s_notes", name: "Notes", at: 1, device: "dev_beta" });
    // Deleted there: it is taken away here, and with the last one the password.
    w.beta.link.goneForGood({ session: "s_notes" });
    w.beta.link.goneForGood({ bot: "alpha" });
    await settle();
    expect([w.delta.listed(), w.mac.saved]).toEqual([[], undefined]);
  });

  test("one deleted while that environment was away is taken away once it is back, and one still there stays", async () => {
    const w = world();
    for (const [n, s] of ["s_alpha", "s_helper"].entries()) {
      w.mac.locked = true;
      await w.act(s);
      await settle();
      await w.beta.enter(w.beta.cards[n]!, PASSWORD);
      await w.beta.answer(w.beta.cards[n]!, "always");
    }
    w.net.partition("dev_beta", "dev_delta");
    w.here.s_notes = false;
    w.net.heal("dev_beta", "dev_delta");
    await settle();
    expect([w.delta.listed().map((h) => h.holder), w.mac.saved]).toEqual([["bot:alpha"], PASSWORD]);
  });

  test("a locked Mac whose MOSS is older takes no \"Always allow\": the card has the two answers it knows", async () => {
    const w = world();
    const asker = (await w.delta.link.asker("dev_beta", "s_alpha"))!;
    await asker.there!.unlock!({ ask: "0".repeat(24), field: false, key: w.delta.box.publicKeyBase64Url });
    await asker.there!.unlock!({ ask: "1".repeat(24), field: true, key: w.delta.box.publicKeyBase64Url });
    expect(w.beta.cards.map((c) => c.options.map((o) => o.label))).toEqual([["Unlock", "Not now"], ["Unlock once", "Not now"]]);
    expect(w.beta.cards[0]!.say?.always).toBeUndefined();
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
