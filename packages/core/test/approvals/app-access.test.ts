// Whether a bot or an agent may use an app here (approvals/app-access.ts): what each answer of the card keeps and for how long,
// that a bot's turn never waits on it, what read-only leaves, the list in Settings, and the card itself, over the real broker.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Card, cardHashInput, type AppAccessAnswer, type Level } from "@waifucave/moss-protocol";
import { createHash } from "node:crypto";
import { ALWAYS_REACH_LINE, AccessQuestion, AppAccess, RUNS_COMMANDS_NOTE, accessRowId, fileAccessStore, fileIconStore, type AccessAsker } from "../../src/approvals/app-access";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { cardMetaOf } from "../../src/contracts/approval-broker";
import { FakeClock } from "../../src/contracts/fakes/clock";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const home = () => { const d = mkdtempSync(join(tmpdir(), "moss-app-access-")); temps.push(d); return d; };
/** A PNG of one pixel, padded to look like a small icon. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64").toString("base64");

const TEXTEDIT = "com.apple.TextEdit";
const question = (over: Partial<AccessQuestion> = {}): AccessQuestion => AccessQuestion.parse({
  version: 1, kind: "app", id: TEXTEDIT, name: "TextEdit", system: "mac", action: "click", session: "s_alpha", ...over,
});
const mouse = (over: Partial<AccessQuestion> = {}) => question({ kind: "foreground", id: "foreground", name: "your mouse and keyboard", action: "screen_click", app: null, ...over });
const bot = (over: Partial<AccessAsker> = {}): AccessAsker => ({ session: "s_alpha", bot: "alpha", waits: false, ...over });
const agent = (over: Partial<AccessAsker> = {}): AccessAsker => ({ session: "s_code", agent: "MOSS Code", waits: true, ...over });

function world(o: { home?: string; standing?: string[]; about?: (id: string) => string | undefined; wait?: number; levels?: () => Level } = {}) {
  const dir = o.home ?? home();
  const cards: Card[] = [];
  const settled: string[] = [];
  const told: [string, string][] = [];
  const work: string[] = [];
  let changed = 0;
  let now = 1_000;
  const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: o.levels ?? (() => "automatic") });
  broker.setBotNames((id) => (id === "alpha" ? "Alpha" : id === "beta" ? "Beta" : undefined));
  broker.watch((e) => { if (e.type === "requested") cards.push(e.card); else settled.push(`${e.outcome}${e.optionId === undefined ? "" : ` ${e.optionId}`}`); });
  const access = new AppAccess({
    store: fileAccessStore(dir), icons: fileIconStore(dir), broker: () => broker, computer: () => "Studio", now: () => now++, agentWaitMs: o.wait ?? 30,
    standing: () => o.standing ?? ["foreground", "browser-extension"], ...(o.about !== undefined ? { about: o.about } : {}), tell: (s, t) => told.push([s, t]), changed: () => { changed++; },
    acted: (q, who) => { work.push(`${who.session} ${q.action} ${q.name}`); }, ended: (s) => { work.push(`${s} ended`); }, screenBack: () => { work.push("screen taken back"); },
  });
  const answer = async (card: Card, option: string) => {
    expect(await broker.answer(card.id, { optionId: option, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: 1 } }, { role: "app" })).toBe("accepted");
    await Bun.sleep(0);
  };
  return { dir, broker, access, cards, settled, told, work, answer, changes: () => changed };
}

describe("who is at work", () => {
  test("only an act that was let through is told, and the end of its turn and of its session", async () => {
    const w = world();
    expect(await w.access.ask(question(), bot())).toBe("cancel");
    expect(w.work).toEqual([]);
    await w.answer(w.cards[0]!, "always");
    expect(await w.access.ask(question(), bot())).toBe("accept");
    expect(w.work).toEqual(["s_alpha click TextEdit"]);
    w.access.turnEnded("s_alpha");
    w.access.set(TEXTEDIT, "refuse");
    expect(await w.access.ask(question(), bot())).toBe("decline");
    w.access.sessionEnded("s_alpha");
    expect(w.work).toEqual(["s_alpha click TextEdit", "s_alpha ended", "s_alpha ended"]);
  });
});

describe("the person's screen, mouse and keyboard", () => {
  test("set to Ask or refused after they were allowed: said to be taken back; an app's own answer says nothing of them", async () => {
    const w = world();
    expect(await w.access.ask(mouse(), bot())).toBe("cancel");
    await w.answer(w.cards[0]!, "always");
    w.work.length = 0;
    w.access.set("foreground", "ask");
    w.access.set("foreground", "refuse");
    expect(w.work).toEqual(["screen taken back", "screen taken back"]);
    expect(await w.access.ask(question(), bot())).toBe("cancel");
    await w.answer(w.cards[1]!, "refuse");
    expect(w.work).toHaveLength(2);
  });
});

describe("the card", () => {
  test("one question with the bot's name, Always allow in view and the other answers behind More options, at every level", async () => {
    for (const level of ["ask", "ask-risky", "accept-edits", "automatic"] as const) {
      const w = world({ levels: () => level });
      expect(await w.access.ask(question(), bot())).toBe("cancel");
      expect(w.cards).toHaveLength(1);
      const c = w.cards[0]!;
      expect(c.fields.title).toEqual({ type: "text", text: "Allow Alpha to use TextEdit?" });
      expect(c.options).toEqual([
        { id: "always", kind: "approve", label: "Always allow" },
        { id: "session", kind: "approve", label: "Allow until MOSS restarts", more: true },
        { id: "once", kind: "approve", label: "Allow once", more: true },
        { id: "refuse", kind: "deny", label: "Deny", more: true },
      ]);
      expect(c).toMatchObject({ kind: "tool", computer: "Studio", session: "s_alpha", bot: "alpha", access: "app", accessRow: "opensky:com.apple.TextEdit", expiresAt: null });
      expect(Object.keys(c.fields).sort()).toEqual(["computer", "title"]);
      expect(c.say).toMatchObject({ ask: "Allow Alpha to use TextEdit?", always: ALWAYS_REACH_LINE, said: ["computer", "title"] });
    }
  });

  test("a coding session is offered its session, a bot the time until MOSS restarts; every card says how far Always allow reaches", async () => {
    const w = world();
    await w.access.ask(question(), agent());
    await w.access.ask(mouse(), bot());
    expect(w.cards.map((c) => c.options[1]!.label)).toEqual(["Allow this session", "Allow until MOSS restarts"]);
    expect(w.cards.map((c) => c.say?.always)).toEqual([ALWAYS_REACH_LINE, ALWAYS_REACH_LINE]);
  });

  test("the whole card passes the protocol's own shape unchanged, so a phone counts the same hash", async () => {
    const w = world();
    await w.access.ask(question({ note: "This app can run commands." }), bot());
    const c = w.cards[0]!;
    expect(Card.parse(JSON.parse(JSON.stringify(c)))).toEqual(c);
    expect(createHash("sha256").update(cardHashInput(c)).digest("hex")).toBe(c.hash);
    expect(cardMetaOf(c)).toMatchObject({ access: "app", options: [{ id: "always", kind: "approve" }, { id: "session", kind: "approve", more: true }, { id: "once", kind: "approve", more: true }, { id: "refuse", kind: "deny", more: true }] });
    expect(JSON.stringify(cardMetaOf(c))).not.toContain("TextEdit");
  });

  test("the mouse and keyboard and the person's own browser read as what they are; a coding agent asks as itself", async () => {
    const w = world();
    await w.access.ask(mouse(), bot());
    await w.access.ask(question({ id: "browser-extension", name: "your own browser", action: "attach" }), bot());
    await w.access.ask(question(), agent());
    expect(w.cards.map((c) => (c.fields.title as { text: string }).text)).toEqual(["Allow Alpha to use your mouse and keyboard?", "Allow Alpha to use your own browser?", "Allow MOSS Code to use TextEdit?"]);
    expect(w.cards.map((c) => c.access)).toEqual(["foreground", "app", "app"]);
  });

  test("a terminal's card carries one line in MOSS's words; an app's name shows with nothing hidden in it", async () => {
    const w = world();
    await w.access.ask(question({ id: "com.apple.Terminal", name: "Term\u202Einal\nNow", note: "anything a server says" }), bot());
    expect(w.cards[0]!.fields.reason).toEqual({ type: "text", text: RUNS_COMMANDS_NOTE });
    expect(w.cards[0]!.fields.title).toEqual({ type: "text", text: "Allow Alpha to use Terminal Now?" });
  });
});

describe("what each answer keeps", () => {
  test("Always allow holds for every bot and agent, and after a restart", async () => {
    const w = world();
    await w.access.ask(question(), bot());
    await w.answer(w.cards[0]!, "always");
    expect(await w.access.ask(question(), bot())).toBe("accept");
    expect(await w.access.ask(question({ session: "s_beta" }), bot({ session: "s_beta", bot: "beta" }))).toBe("accept");
    const again = world({ home: w.dir });
    expect(await again.access.ask(question(), agent())).toBe("accept");
    expect(again.cards).toHaveLength(0);
    if (process.platform !== "win32") expect(statSync(join(w.dir, "rules", "app-access.json")).mode & 0o777).toBe(0o600);
  });

  test("Allow this session holds for that coding session only, and ends with it", async () => {
    const w = world({ wait: 1 });
    await w.access.ask(question(), agent());
    await w.answer(w.cards[0]!, "session");
    w.access.turnEnded("s_code");
    expect(await w.access.ask(question(), agent())).toBe("accept");
    expect(await w.access.ask(question(), agent({ session: "s_other" }))).toBe("cancel");
    expect(w.cards).toHaveLength(2);
    w.access.sessionEnded("s_code");
    expect(await w.access.ask(question(), agent())).toBe("cancel");
    expect(w.cards).toHaveLength(3);
  });

  test("Allow until MOSS restarts holds for that bot wherever it works, and is over with a restart or the bot", async () => {
    const w = world();
    const routine = bot({ session: "s_alpha_routine" });
    await w.access.ask(question(), bot());
    await w.access.ask(question(), routine);
    await w.answer(w.cards[0]!, "session");
    // One answer settles the card its routine left open, and holds once either conversation has ended.
    expect(w.settled).toEqual(["approved session", "withdrawn"]);
    w.access.sessionEnded("s_alpha_routine");
    expect(await w.access.ask(question(), bot())).toBe("accept");
    expect(await w.access.ask(question(), bot({ session: "s_beta", bot: "beta" }))).toBe("cancel");
    expect(await world({ home: w.dir }).access.ask(question(), bot())).toBe("cancel");
    w.access.botGone("alpha");
    expect(await w.access.ask(question(), bot())).toBe("cancel");
  });

  test("Allow once lasts to the end of the turn that uses it, also when the answer came after the turn that asked", async () => {
    const w = world();
    await w.access.ask(question(), bot());
    w.access.turnEnded("s_alpha");
    await w.answer(w.cards[0]!, "once");
    // The bot was told, and its new turn uses it, more than once.
    expect(await w.access.ask(question(), bot())).toBe("accept");
    expect(await w.access.ask(question({ action: "type_text" }), bot())).toBe("accept");
    w.access.turnEnded("s_alpha");
    expect(await w.access.ask(question(), bot())).toBe("cancel");
    expect(w.cards).toHaveLength(2);
  });

  test("Refuse holds for everyone until the person changes it in Settings", async () => {
    const w = world();
    await w.access.ask(question(), bot());
    await w.answer(w.cards[0]!, "refuse");
    expect(await w.access.ask(question({ session: "s_beta" }), bot({ session: "s_beta", bot: "beta" }))).toBe("decline");
    w.access.setRow(accessRowId(TEXTEDIT), "ask");
    expect(await w.access.ask(question(), bot())).toBe("cancel");
    expect(w.cards).toHaveLength(2);
  });

  test("one card per conversation and app; an answer for everyone settles the other conversations' cards", async () => {
    const w = world();
    await w.access.ask(question(), bot());
    await w.access.ask(question({ action: "get_app_state" }), bot());
    expect(w.cards).toHaveLength(1);
    await w.access.ask(question({ session: "s_beta" }), bot({ session: "s_beta", bot: "beta" }));
    expect(w.cards).toHaveLength(2);
    await w.answer(w.cards[0]!, "always");
    expect(w.settled).toEqual(["approved always", "withdrawn"]);
    expect(w.told.map(([s]) => s).sort()).toEqual(["s_alpha", "s_beta"]);
    expect(w.broker.cards()).toEqual([]);
  });

  test("the mouse and keyboard: an allowed app needs no question of its own, a refused one stays refused, anything else asks once", async () => {
    const w = world();
    await w.access.ask(question(), bot());
    await w.answer(w.cards[0]!, "always");
    expect(await w.access.ask(mouse({ app: { id: TEXTEDIT, name: "TextEdit" } }), bot())).toBe("accept");
    expect(await w.access.ask(mouse({ app: { id: "com.apple.finder", name: "Finder" } }), bot())).toBe("cancel");
    expect(w.cards[1]!.access).toBe("foreground");
    w.access.setRow(accessRowId(TEXTEDIT), "refuse");
    await w.answer(w.cards[1]!, "always");
    expect(await w.access.ask(mouse({ app: { id: TEXTEDIT, name: "TextEdit" } }), bot())).toBe("decline");
    expect(await w.access.ask(mouse({ app: { id: "com.apple.finder", name: "Finder" } }), bot())).toBe("accept");
  });
});

describe("waiting for the person", () => {
  test("a bot is told at once that the answer is open, and hears it as a message when it comes", async () => {
    const w = world();
    expect(await w.access.ask(question(), bot())).toBe("cancel");
    expect(w.told).toEqual([]);
    await w.answer(w.cards[0]!, "session");
    expect(w.told).toEqual([["s_alpha", "The person lets you use TextEdit until MOSS restarts. Go on with what you needed it for."]]);
    await w.access.ask(question({ id: "com.apple.Notes", name: "Notes" }), bot());
    await w.answer(w.cards[1]!, "refuse");
    expect(w.told[1]).toEqual(["s_alpha", "The person doesn't want you to use Notes. Go on without it, or tell them what you can't do."]);
  });

  test("a coding agent's call waits for the answer and needs no message; past its wait it goes on and is told", async () => {
    const w = world({ wait: 10_000 });
    const asked = w.access.ask(question(), agent());
    const second = w.access.ask(question({ action: "type_text" }), agent());
    await Bun.sleep(5);
    await w.answer(w.cards[0]!, "once");
    expect([await asked, await second]).toEqual(["accept", "accept"]);
    expect(w.cards).toHaveLength(1);
    expect(w.told).toEqual([]);
    const late = world({ wait: 5 });
    expect(await late.access.ask(question(), agent())).toBe("cancel");
    await late.answer(late.cards[0]!, "always");
    expect(late.told.map(([s]) => s)).toEqual(["s_code"]);
  });

  test("a conversation or a bot that is gone takes its open cards with it", async () => {
    const w = world();
    await w.access.ask(question(), bot());
    w.access.sessionEnded("s_alpha");
    expect(w.broker.cards()).toEqual([]);
    await w.access.ask(question(), bot());
    w.access.botGone("alpha");
    expect(w.broker.cards()).toEqual([]);
    expect(w.settled).toEqual(["withdrawn", "withdrawn"]);
    expect(w.told).toEqual([]);
  });

  test("read-only leaves looking: an act is refused with no card, a look asks as anywhere", async () => {
    const w = world({ levels: () => "read-only" });
    w.access.judged("s_alpha", "read-only");
    expect(await w.access.ask(question({ action: "click" }), bot())).toBe("decline");
    expect(await w.access.ask(mouse(), bot())).toBe("decline");
    expect(w.cards).toHaveLength(0);
    expect(await w.access.ask(question({ action: "get_app_state" }), bot())).toBe("cancel");
    await w.answer(w.cards[0]!, "always");
    expect(await w.access.ask(question({ action: "get_app_state" }), bot())).toBe("accept");
    expect(await w.access.ask(question({ action: "type_text" }), bot())).toBe("decline");
    w.access.judged("s_alpha", "automatic");
    expect(await w.access.ask(question({ action: "type_text" }), bot())).toBe("accept");
  });
});

describe("the list in Settings", () => {
  test("empty until the first answer; then the mouse and keyboard, the person's own browser, and the apps by name", async () => {
    const w = world();
    expect(w.access.settingRows()).toEqual([]);
    await w.access.ask(question(), bot());
    expect(w.access.settingRows()).toEqual([]);
    await w.answer(w.cards[0]!, "always");
    await w.access.ask(question({ id: "com.apple.Notes", name: "Notes" }), bot());
    await w.answer(w.cards[1]!, "once");
    expect(w.access.settingRows().map(({ row, name, answer }) => [row, name, answer])).toEqual([
      ["opensky:foreground", "Your mouse and keyboard", "ask"], ["opensky:browser-extension", "Your own browser", "ask"],
      ["opensky:com.apple.Notes", "Notes", "ask"], ["opensky:com.apple.TextEdit", "TextEdit", "always"],
    ]);
    expect(w.changes()).toBe(2);
  });

  test("a row that doesn't work on this environment says so in one line of its own", async () => {
    const w = world({ about: (id) => (id === "foreground" ? "Not in this session." : undefined) });
    await w.access.ask(question(), bot());
    await w.answer(w.cards[0]!, "always");
    expect(w.access.settingRows().map((r) => r.help)).toEqual(["Not in this session.", undefined, undefined]);
  });

  test("a change counts from the next act on, for one app and for the mouse and keyboard, and answers a card still open", async () => {
    const w = world();
    await w.access.ask(question(), bot());
    await w.answer(w.cards[0]!, "session");
    const set = (id: string, a: AppAccessAnswer) => w.access.setRow(accessRowId(id), a);
    set(TEXTEDIT, "ask");
    expect(await w.access.ask(question(), bot())).toBe("cancel");
    expect(w.cards).toHaveLength(2);
    set(TEXTEDIT, "always");
    expect(w.settled.at(-1)).toBe("withdrawn");
    expect(w.told.at(-1)![1]).toContain("The person lets you use TextEdit.");
    set(TEXTEDIT, "refuse");
    expect(await w.access.ask(question(), bot())).toBe("decline");
    set("foreground", "always");
    expect(await w.access.ask(mouse(), bot())).toBe("accept");
    expect(() => set("com.example.unknown", "always")).toThrow("no such app");
  });

  test("a file that isn't one of ours counts as no answers", async () => {
    const dir = home();
    mkdirSync(join(dir, "rules"), { recursive: true });
    for (const text of ["{", JSON.stringify({ version: 1, apps: [{ id: TEXTEDIT, answer: "yes" }] }), JSON.stringify({ version: 9, apps: [] })]) {
      writeFileSync(join(dir, "rules", "app-access.json"), text);
      const w = world({ home: dir });
      expect(w.access.settingRows()).toEqual([]);
      expect(await w.access.ask(question(), bot())).toBe("cancel");
    }
  });
});

describe("an app's icon", () => {
  test("is asked of the server once, kept beside the answers and read by its row; anything but a small PNG is left", async () => {
    const w = world();
    let asked = 0;
    const icon = async () => { asked++; return PNG; };
    await w.access.ask(question(), bot({ icon }));
    expect(w.access.icon("opensky:com.apple.TextEdit")).toBe(PNG);
    await w.answer(w.cards[0]!, "once");
    w.access.turnEnded("s_alpha");
    await w.access.ask(question(), bot({ icon }));
    expect(asked).toBe(1);
    await w.access.ask(question({ id: "com.example.big", name: "Big" }), bot({ icon: async () => "x".repeat(10) }));
    expect(w.access.icon("opensky:com.example.big")).toBeNull();
    expect(w.access.icon("opensky:com.example.unheard")).toBeNull();
  });

  test("a card doesn't wait long for one, and shows without it", async () => {
    const w = world();
    const t = performance.now();
    await w.access.ask(question(), bot({ icon: () => new Promise(() => {}) }));
    expect(performance.now() - t).toBeLessThan(3_000);
    expect(w.cards).toHaveLength(1);
  });
});

test("an app whose id is longer than a settings id gets a row all the same", () => {
  expect(accessRowId("a".repeat(500)).length).toBeLessThan(100);
  expect(accessRowId("a".repeat(500))).not.toBe(accessRowId("a".repeat(501)));
});
