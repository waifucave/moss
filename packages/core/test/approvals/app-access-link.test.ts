// A bot of one environment that uses an app on another (approvals/app-access-link.ts): one card where its conversation is, naming the
// app and its environment; the answer kept where the app is. Two whole ends over the fake link, each with its own broker and answers.
import { afterEach, describe, expect, test } from "bun:test";
import { LINK_FEATURE_APP_ACCESS, LINK_FEATURE_BROWSER_CHOICE, LINK_FEATURE_SCREEN_LOCK, type Card } from "@waifucave/moss-protocol";
import { AccessLink, peerSession, type AccessConversation } from "../../src/approvals/app-access-link";
import { AccessQuestion, AppAccess, accessRowId, type AccessRow } from "../../src/approvals/app-access";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { OpenCalls, withCardWaits } from "../../src/approvals/card-waits";
import { BlockedQuestion, BrowserChoice, BusyQuestion, type BlockedWhy, type ScreenAccess } from "../../src/approvals/browser-choice";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeLinkNetwork } from "../../src/contracts/fakes/link-transport";

const TEXTEDIT = "com.apple.TextEdit";
const STUDIO = "dev_studio", LAPTOP = "dev_laptop";
const NAMES: Record<string, string> = { [STUDIO]: "Studio", [LAPTOP]: "Laptop" };
const closing: (() => void)[] = [];
afterEach(() => { for (const c of closing.splice(0)) c(); });

const settle = () => Bun.sleep(5);

/** One environment: its own answers, its own broker, its own conversations. */
function environment(net: FakeLinkNetwork, device: string, o: { conversations?: Record<string, AccessConversation>; features?: readonly string[]; paired?: () => boolean; holds?: (device: string, session: string) => () => void } = {}) {
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => "automatic" });
  broker.setBotNames((id) => (id === "alpha" ? "Alpha" : undefined));
  const cards: Card[] = [];
  const settled: string[] = [];
  broker.watch((e) => { if (e.type === "requested") cards.push(e.card); else settled.push(`${e.outcome}${e.optionId === undefined ? "" : ` ${e.optionId}`}`); });
  const told: [string, string][] = [];
  const waits: [string, string | undefined][] = [];
  let rows: AccessRow[] = [];
  const access = new AppAccess({
    store: { load: () => rows, save: (r) => { rows = [...r]; } }, broker: () => broker, computer: () => NAMES[device]!, now: () => 1, agentWaitMs: 200,
    tell: (s, t) => told.push([s, t]),
  });
  const mac = { access: "missing" as ScreenAccess, guides: 0, closed: (_open: boolean) => {} };
  const choice = new BrowserChoice({
    broker: () => broker, computer: () => NAMES[device]!, readOnly: () => false, tell: (s, t) => told.push([s, t]), agentWaitMs: 200,
    screen: () => ({ access: async () => mac.access, guide: async () => { mac.guides++; }, watch: (fn) => { mac.closed = fn; return () => {}; } }),
  });
  const link = new AccessLink({
    choice,
    transport: net.endpoint(device), mayCall: () => o.paired?.() ?? true, features: () => o.features ?? [LINK_FEATURE_APP_ACCESS], access,
    conversation: (s) => o.conversations?.[s], nameOf: (d) => NAMES[d], broker: () => broker, tell: (s, t) => told.push([s, t]), waits: (s, app) => waits.push([s, app]),
    ...(o.holds === undefined ? {} : { holds: o.holds }),
    waitsForUnlock: (s, on) => waits.push([s, on === undefined ? undefined : `unlock ${on}`]),
  });
  closing.push(() => link.close());
  const answer = async (card: Card, option: string) => {
    expect(await broker.answer(card.id, { optionId: option, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: 1 } }, { role: "app" })).toBe("accepted");
    await settle();
  };
  return { broker, access, link, choice, mac, cards, settled, told, waits, answer, rows: () => rows };
}

function world(o: { conversations?: Record<string, AccessConversation>; studioFeatures?: readonly string[]; holds?: (device: string, session: string) => () => void } = {}) {
  const net = new FakeLinkNetwork();
  const studio = environment(net, STUDIO, { conversations: o.conversations ?? { s_alpha: { bot: "alpha", waits: false }, s_routine: { bot: "alpha", waits: false }, s_code: { agent: "MOSS Code", waits: true } }, ...(o.holds === undefined ? {} : { holds: o.holds }) });
  const laptop = environment(net, LAPTOP, o.studioFeatures === undefined ? {} : { features: o.studioFeatures });
  /** A question of OpenSky on Laptop, for a call Studio's session made. */
  const ask = async (session: string, over: Partial<AccessQuestion> = {}) => {
    const who = await laptop.link.asker(STUDIO, session);
    if (who === undefined) return "nobody";
    return laptop.access.ask(AccessQuestion.parse({ version: 1, kind: "app", id: TEXTEDIT, name: "TextEdit", system: "mac", action: "click", session, ...over }), who);
  };
  return { net, studio, laptop, ask };
}
const title = (c: Card) => (c.fields.title as { text: string }).text;

describe("a bot that works on another environment", () => {
  test("the screen is locked there: its conversation shows that it waits, and hears once when it is unlocked; an older environment is sent neither", async () => {
    const w = world({ studioFeatures: [LINK_FEATURE_APP_ACCESS, LINK_FEATURE_SCREEN_LOCK] });
    const who = (await w.laptop.link.asker(STUDIO, "s_alpha"))!;
    who.there!.lock!(true);
    await settle();
    expect([w.studio.waits, w.studio.told]).toEqual([[["s_alpha", "unlock Laptop"]], []]);
    who.there!.lock!(false, "unlocked");
    await settle();
    expect(w.studio.waits).toEqual([["s_alpha", "unlock Laptop"], ["s_alpha", undefined]]);
    expect(w.studio.told).toEqual([["s_alpha", "Laptop is unlocked. Look at it again and go on where you were."]]);
    expect((await world().laptop.link.asker(STUDIO, "s_alpha"))!.there!.lock).toBeUndefined();
  });

  test("a private chat is said to be one, so what it does there is told to nobody; no other conversation is", async () => {
    const w = world({ conversations: { s_private: { waits: true, private: true }, s_code: { waits: true } } });
    expect([(await w.laptop.link.asker(STUDIO, "s_private"))?.private, (await w.laptop.link.asker(STUDIO, "s_code"))?.private]).toEqual([true, undefined]);
  });

  test("while its card, or the wait for a locked screen, is up here, the calls that conversation has open there are held, and go on however it ends", async () => {
    const calls = new OpenCalls(), heard: [string, boolean][] = [];
    /** A script's call of `session` that runs on `device` until it is over. */
    const running = (id: string, device: string, session: string) => {
      let over = () => {};
      const { mcpServers } = withCardWaits({ mcpServers: { there: { type: "sdk", name: "there", instance: { callTool: () => { over = calls.begin(`${device} ${session}`).over; } } } } } as never, () => id, (call, open) => { heard.push([call, open]); }) as unknown as { mcpServers: { there: { instance: { callTool(): void } } } };
      mcpServers.there.instance.callTool();
      return () => over();
    };
    const taken = () => heard.splice(0).sort();
    const w = world({ studioFeatures: [LINK_FEATURE_APP_ACCESS, LINK_FEATURE_SCREEN_LOCK], holds: (device, session) => calls.hold(`${device} ${session}`) });
    const first = running("first", LAPTOP, "s_code"), second = running("second", LAPTOP, "s_code");
    running("elsewhere", STUDIO, "s_code");
    running("another's", LAPTOP, "s_alpha");
    const asked = w.ask("s_code");
    await settle();
    expect(taken()).toEqual([["first", true], ["second", true]]);
    // One of the two is over: it isn't held any longer, and hears nothing of the card's end.
    second();
    expect(taken()).toEqual([["second", false]]);
    await w.studio.answer(w.studio.cards[0]!, "once");
    expect(await asked).toBe("accept");
    expect(taken()).toEqual([["first", false]]);
    // A question that is closed there, unanswered here, and a screen that waits to be unlocked.
    const other = w.ask("s_code", { id: "com.apple.Notes", name: "Notes" });
    await settle();
    expect(taken()).toEqual([["first", true]]);
    expect(await other).toBe("cancel");
    w.studio.link.sessionEnded("s_code");
    expect(taken()).toEqual([["first", false]]);
    const who = (await w.laptop.link.asker(STUDIO, "s_code"))!;
    who.there!.lock!(true);
    await settle();
    who.there!.lock!(false, "unlocked");
    await settle();
    expect(heard.splice(0)).toEqual([["first", true], ["first", false]]);
    first();
    expect(taken()).toEqual([]);
  });

  test("one card, where its conversation is: it names the app and its environment, and nothing shows where the app is", async () => {
    const w = world();
    expect(await w.ask("s_alpha")).toBe("cancel");
    expect(await w.ask("s_alpha", { action: "type_text" })).toBe("cancel");
    expect(w.laptop.cards).toEqual([]);
    expect(w.studio.cards).toHaveLength(1);
    const c = w.studio.cards[0]!;
    expect(title(c)).toBe("Allow Alpha to use TextEdit on Laptop?");
    expect(c).toMatchObject({ computer: "Laptop", session: "s_alpha", bot: "alpha", access: "app", accessRow: accessRowId(TEXTEDIT), expiresAt: null });
    expect(c.options.map((x) => x.label)).toEqual(["Always allow", "Allow until MOSS restarts there", "Allow once", "Deny"]);
    expect(c.say).toMatchObject({ ask: title(c), always: "Always allow counts for all bots and agents on Laptop." });
  });

  test("the answer is kept where the app is, before the bot hears of it; there it counts for everyone", async () => {
    const w = world();
    await w.ask("s_alpha");
    await w.studio.answer(w.studio.cards[0]!, "always");
    expect(w.laptop.rows()).toMatchObject([{ id: TEXTEDIT, name: "TextEdit", answer: "always" }]);
    expect(w.studio.rows()).toEqual([]);
    expect(w.studio.told).toEqual([["s_alpha", "The person lets you use TextEdit on Laptop. Go on with what you needed it for."]]);
    expect(w.laptop.told).toEqual([]);
    expect(await w.ask("s_alpha")).toBe("accept");
    expect(await w.ask("s_code")).toBe("accept");
    expect(w.studio.cards).toHaveLength(1);
  });

  test("a coding agent's call waits for the answer and needs no message", async () => {
    const w = world();
    const asked = w.ask("s_code");
    await settle();
    expect(title(w.studio.cards[0]!)).toBe("Allow MOSS Code to use TextEdit on Laptop?");
    expect(w.studio.cards[0]!.options[1]!.label).toBe("Allow this session");
    await w.studio.answer(w.studio.cards[0]!, "session");
    expect(await asked).toBe("accept");
    expect(w.studio.told).toEqual([]);
    w.studio.link.sessionEnded("s_code");
    await settle();
    void w.ask("s_code");
    await settle();
    expect(w.studio.cards).toHaveLength(2);
  });

  test("until MOSS restarts there: the bot's routine has it too, and it is over once the bot is gone", async () => {
    const w = world();
    await w.ask("s_alpha");
    await w.studio.answer(w.studio.cards[0]!, "session");
    expect(await w.ask("s_routine")).toBe("accept");
    w.studio.link.botGone("alpha");
    await settle();
    expect(await w.ask("s_alpha")).toBe("cancel");
  });

  test("once: over with the turn that used it, also when the answer came after the turn that asked", async () => {
    const w = world();
    await w.ask("s_alpha");
    w.studio.link.turnEnded("s_alpha");
    await w.studio.answer(w.studio.cards[0]!, "once");
    w.studio.link.turnEnded("s_alpha");
    await settle();
    expect(await w.ask("s_alpha")).toBe("accept");
    w.studio.link.turnEnded("s_alpha");
    await settle();
    expect(await w.ask("s_alpha")).toBe("cancel");
    expect(w.studio.cards).toHaveLength(2);
  });

  test("the mouse and keyboard, and a terminal's one line", async () => {
    const w = world();
    await w.ask("s_alpha", { kind: "foreground", id: "foreground", name: "x", action: "screen_click", app: null });
    await w.ask("s_alpha", { id: "com.apple.Terminal", name: "Terminal", note: "anything" });
    expect(w.studio.cards.map(title)).toEqual(["Allow Alpha to use your mouse and keyboard on Laptop?", "Allow Alpha to use Terminal on Laptop?"]);
    expect(w.studio.cards[1]!.fields.reason).toEqual({ type: "text", text: "This app can run commands." });
    await w.studio.answer(w.studio.cards[0]!, "refuse");
    expect(w.studio.told[0]![1]).toBe("The person doesn't want you to use their mouse and keyboard on Laptop. Go on without it, or tell them what you can't do.");
  });
});

describe("what ends the card", () => {
  test("an answer in Settings where the app is, and an answer for everyone there: the card goes, and the bot is told", async () => {
    for (const how of ["Settings", "another conversation"]) {
      const w = world();
      const first = w.ask("s_code");
      await settle();
      await w.studio.answer(w.studio.cards[0]!, "once");
      expect(await first).toBe("accept");
      await w.ask("s_alpha");
      if (how === "Settings") w.laptop.access.setRow(accessRowId(TEXTEDIT), "always");
      else {
        await w.laptop.access.ask(AccessQuestion.parse({ version: 1, kind: "app", id: TEXTEDIT, name: "TextEdit", system: "mac", action: "click", session: "s_own" }), { session: "s_own", agent: "MOSS Code", waits: false });
        await w.laptop.answer(w.laptop.cards[0]!, "always");
      }
      await settle();
      expect(w.studio.settled).toEqual(["approved once", "withdrawn"]);
      expect(w.studio.told).toEqual([["s_alpha", "The person lets you use TextEdit on Laptop. Go on with what you needed it for."]]);
    }
  });

  test("the conversation's end, or its bot's, takes its card and its question", async () => {
    const w = world();
    await w.ask("s_alpha");
    w.studio.link.sessionEnded("s_alpha");
    await settle();
    expect(w.studio.broker.cards()).toEqual([]);
    expect(w.studio.told).toEqual([]);
    expect(await w.ask("s_alpha")).toBe("cancel");
    expect(w.studio.cards).toHaveLength(2);
  });
});

describe("environments that come and go", () => {
  test("an answer given while the app's environment is away is kept once it is back, and then the bot is told", async () => {
    const w = world();
    await w.ask("s_alpha");
    w.net.partition(STUDIO, LAPTOP);
    await w.studio.answer(w.studio.cards[0]!, "always");
    expect(w.studio.told).toEqual([]);
    expect(w.laptop.rows()).toEqual([]);
    w.net.heal(STUDIO, LAPTOP);
    await settle();
    expect(w.laptop.rows()).toMatchObject([{ answer: "always" }]);
    expect(w.studio.told).toHaveLength(1);
  });

  test("a question whose card can't be shown now is asked again with the next act", async () => {
    const w = world();
    const who = (await w.laptop.link.asker(STUDIO, "s_alpha"))!;
    w.net.partition(STUDIO, LAPTOP);
    const q = AccessQuestion.parse({ version: 1, kind: "app", id: TEXTEDIT, name: "TextEdit", system: "mac", action: "click", session: "s_alpha" });
    expect(await w.laptop.access.ask(q, who)).toBe("cancel");
    w.net.heal(STUDIO, LAPTOP);
    await settle();
    expect(await w.laptop.access.ask(q, who)).toBe("cancel");
    expect(w.studio.cards).toHaveLength(1);
  });

  test("a conversation whose MOSS restarted has its card back with the next act; one whose app's MOSS restarted hears that it must ask again", async () => {
    const w = world();
    await w.ask("s_alpha");
    w.studio.link.close();
    const again = environment(w.net, STUDIO, { conversations: { s_alpha: { bot: "alpha", waits: false } } });
    expect(await w.ask("s_alpha")).toBe("cancel");
    expect(again.cards.map(title)).toEqual(["Allow Alpha to use TextEdit on Laptop?"]);
    w.laptop.link.close();
    const laptop = environment(w.net, LAPTOP);
    await again.answer(again.cards[0]!, "always");
    expect(laptop.rows()).toEqual([]);
    expect(again.told).toEqual([["s_alpha", "The person's answer about TextEdit on Laptop couldn't be kept there, because MOSS restarted there in the meantime. If you still need it, try again and they are asked again."]]);
  });
});

describe("who is heard", () => {
  test("an answer to a question that isn't open for that conversation is not kept, and neither is one from an environment that isn't paired", async () => {
    const w = world();
    await w.ask("s_alpha");
    const link = await w.net.endpoint(STUDIO).connect(LAPTOP);
    expect(await link.request<unknown>("access.answer", { ask: "0".repeat(24), session: "s_alpha", choice: "always" })).toEqual({ open: false, tell: false });
    expect(w.laptop.rows()).toEqual([]);
    const net = new FakeLinkNetwork();
    environment(net, LAPTOP, { paired: () => false });
    const stranger = await net.endpoint("dev_other").connect(LAPTOP);
    for (const method of ["access.who", "access.ask", "access.answer", "access.ended"]) await expect(stranger.request(method, {})).rejects.toThrow("isn't paired");
  });

  test("a card shows only for a session that is here; a session of the same id on both sides is two", async () => {
    const w = world();
    expect(await w.ask("s_unknown")).toBe("nobody");
    expect(peerSession(STUDIO, "s_alpha")).not.toBe("s_alpha");
    await w.ask("s_alpha");
    await w.studio.answer(w.studio.cards[0]!, "once");
    // Laptop's own session of that id was allowed nothing.
    const own = await w.laptop.access.ask(AccessQuestion.parse({ version: 1, kind: "app", id: TEXTEDIT, name: "TextEdit", system: "mac", action: "click", session: "s_alpha" }), { session: "s_alpha", agent: "MOSS Code", waits: false });
    expect(own).toBe("cancel");
    expect(w.laptop.cards).toHaveLength(1);
  });

  test("with an older MOSS on the other side nobody is asked there", async () => {
    const w = world({ studioFeatures: ["settings-1"] });
    expect(await w.ask("s_alpha")).toBe("nobody");
    expect(w.studio.cards).toEqual([]);
  });
});

describe("their browser on another environment", () => {
  const BOTH = [LINK_FEATURE_APP_ACCESS, LINK_FEATURE_BROWSER_CHOICE];
  const CHROME = { version: 1, id: "com.google.Chrome", name: "Google Chrome", system: "mac", action: "" };
  const blocked = async (w: ReturnType<typeof world>, session: string, why: BlockedWhy) =>
    w.laptop.choice.blocked(BlockedQuestion.parse({ ...CHROME, kind: "blocked", session, why }), (await w.laptop.link.asker(STUDIO, session))!);

  test("the card shows where the conversation is and names the environment; MOSS's browser is told there", async () => {
    const w = world({ studioFeatures: BOTH });
    expect(await blocked(w, "s_alpha", "refused")).toBe("cancel");
    expect(w.laptop.cards).toEqual([]);
    expect((w.studio.cards[0]!.fields.reason as { text: string }).text).toBe("You don't let bots and agents use Google Chrome on Laptop. You can change that in Settings.");
    await w.studio.answer(w.studio.cards[0]!, "builtin");
    expect(w.studio.told.map(([s, t]) => [s, t.slice(0, 81)])).toEqual([["s_alpha", "The person wants you to use MOSS's own browser instead of Google Chrome on Laptop"]]);
    expect(w.laptop.told).toEqual([]);
  });

  test("a coding agent there waits for the answer; Set up access opens the guide where the browser is", async () => {
    const w = world({ studioFeatures: BOTH });
    const asked = blocked(w, "s_code", "refused");
    await settle();
    await w.studio.answer(w.studio.cards[0]!, "builtin");
    expect(await asked).toBe("accept");
    expect(await blocked(w, "s_alpha", "permissions")).toBe("cancel");
    await w.studio.answer(w.studio.cards[1]!, "setup");
    expect([w.laptop.mac.guides, w.studio.mac.guides]).toEqual([1, 0]);
    w.laptop.mac.access = "given";
    w.laptop.mac.closed(false);
    await settle();
    expect(w.studio.told).toEqual([["s_alpha", "Google Chrome on Laptop can be used now. Go on with what you needed it for."]]);
  });

  test("the word that the person has stopped reaches it; an older environment gets neither, and the card goes with the conversation", async () => {
    const w = world({ studioFeatures: BOTH });
    expect(w.laptop.choice.busy(BusyQuestion.parse({ ...CHROME, kind: "busy", session: "s_alpha" }), (await w.laptop.link.asker(STUDIO, "s_alpha"))!, true)).toBe("accept");
    w.laptop.choice.free({ id: CHROME.id, name: CHROME.name, session: "s_alpha" });
    await settle();
    expect(w.studio.told).toEqual([["s_alpha", "The person has stopped using Google Chrome on Laptop. Look at it again and go on where you were."]]);
    expect([w.studio.waits, w.laptop.waits]).toEqual([[["s_alpha", "Chrome on Laptop"], ["s_alpha", undefined]], []]);
    await blocked(w, "s_alpha", "refused");
    w.studio.link.sessionEnded("s_alpha");
    await settle();
    expect(w.studio.broker.cards()).toEqual([]);
    const old = world();
    expect(await blocked(old, "s_alpha", "refused")).toBe("decline");
    expect(old.studio.cards).toEqual([]);
  });
});
