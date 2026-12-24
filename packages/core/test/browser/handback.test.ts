// The person takes a bot's tab over and gives it back (the owner's ruling of 2026-12-10): the bot (or the coding session)
// that owns the tab is told in its own conversation when the person takes it and when they give it back, and an idle one
// wakes on the give-back. Over the real browser service on a fake app, into a real session host (a fake driver for the
// turn). A temp home; nothing starts an engine, an app or a window.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeSessionDriver } from "../../src/contracts/fakes/session-host";
import type { DeliveredInput } from "../../src/contracts/session-host";
import { BrowserService, type TabOwner, type TabView } from "../../src/browser";
import { HANDBACK_LABEL, oneLine, pageOpenedText, tabClosedWhileHeldText, tabGivenBackText, tabHandback, tabTakenText } from "../../src/browser/handback";
import { DurableSessionHost } from "../../src/sessions/durable-host";
import { FakeApp } from "./fakes";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const alpha = { kind: "bot", bot: "alpha" } as const;
const asAlpha = { kind: "agent", bot: "alpha" } as const;
const person = { kind: "user" } as const;

async function until<T>(what: string, f: () => T | undefined): Promise<T> {
  const end = Date.now() + 10_000;
  for (;;) {
    const v = f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`${what}: not within 10 s`);
    await Bun.sleep(5);
  }
}

/** The real service on a fake app, a real session host with Alpha's conversation and one coding session, and the handback between them. */
function world() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-handback-")));
  temps.push(home);
  const sessions = new DurableSessionHost({ home, clock: new FakeClock() });
  const botDriver = new FakeSessionDriver();
  const codeDriver = new FakeSessionDriver();
  sessions.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, botDriver);
  sessions.open({ id: "s_code", kind: "coding", computer: "Studio" }, codeDriver);
  const told: { to: string; input: DeliveredInput }[] = [];
  const lines: string[] = [];
  const handback = tabHandback({
    computer: "Studio",
    log: (l) => lines.push(l),
    deliver: async (owner, input) => {
      const to = owner.kind === "bot" ? "b_alpha" : owner.session;
      told.push({ to, input });
      return sessions.deliver(to, input);
    },
  });
  const app = new FakeApp();
  let n = 0;
  const service = new BrowserService({ computer: "Studio", app: () => app, emit: (e) => handback.tabEvent(e), newId: () => `tab_${++n}` });
  return { sessions, botDriver, codeDriver, told, lines, handback, app, service };
}

/** What the app reports about a tab as the page moves (the core keeps who holds it). */
const moved = (w: ReturnType<typeof world>, id: string, patch: Partial<TabView>): void => {
  w.service.report([{ kind: "changed", tab: { ...w.app.tabs.get(id)!, ...patch } }]);
};

describe("telling the bot", () => {
  test("a take is a note in the bot's conversation that starts no turn; a give-back is a notice that wakes it, and the give-back clears the hold", async () => {
    const w = world();
    const tab = await w.service.open(asAlpha, { owner: alpha, url: "https://shop.example/cart" });
    moved(w, tab.id, { title: "Cart", url: "https://shop.example/cart" });

    w.service.hold(tab.id, true);
    await w.handback.settled();
    expect(w.told.map((t) => [t.to, t.input.from, (t.input as { label: string }).label, (t.input as { text: string }).text])).toEqual([
      ["b_alpha", "note", HANDBACK_LABEL, "The person took over the browser tab Cart (https://shop.example/cart); your commands on it wait until they give it back."],
    ]);
    expect(w.told[0]!.input).toMatchObject({ from: "note", by: { kind: "core" } });
    // Its commands on the tab wait, as before.
    await expect(w.service.navigate(asAlpha, tab.id, "https://x.example/")).rejects.toMatchObject({ code: "held" });
    // The note waits for the bot's next turn: nothing started one.
    expect(w.botDriver.turns).toHaveLength(0);

    // The page moved while the person had it: no notice for that.
    moved(w, tab.id, { url: "https://shop.example/pay", title: "Pay" });
    w.service.hold(tab.id, true);
    await w.handback.settled();
    expect(w.told).toHaveLength(1);

    w.service.hold(tab.id, false);
    expect(w.service.tabs(asAlpha)[0]?.heldByUser).toBe(false);
    await w.handback.settled();
    expect(w.told).toHaveLength(2);
    expect(w.told[1]!.input).toEqual({ from: "notice", label: HANDBACK_LABEL, text: "The person gave the tab back; it is now at https://shop.example/pay (Pay). Read the page again before acting." });
    // The bot's commands on it work again.
    await w.service.navigate(asAlpha, tab.id, "https://shop.example/done");
    // The idle conversation woke: a turn of its own began on the notice.
    const turn = await until("the wake turn", () => w.botDriver.turns[0]);
    expect(turn.input).toMatchObject({ from: "notice", label: HANDBACK_LABEL, text: tabGivenBackText({ title: "Pay", url: "https://shop.example/pay" }) });
    expect(turn.origin).toBe("plugin");
  });

  test("a bot's running turn gets both notices folded in; an idle one is woken only by the give-back", async () => {
    const w = world();
    const tab = await w.service.open(asAlpha, { owner: alpha });
    // A turn in flight (the bot is waiting on the tab): the person takes it and gives it back.
    await w.sessions.sendUser("b_alpha", { text: "go on with the cart", device: "phone0000000000000", sentAt: 1, clientMessageId: "m-1" });
    await until("the user's turn", () => w.botDriver.turns[0]);
    w.service.hold(tab.id, true);
    w.service.hold(tab.id, false);
    await w.handback.settled();
    const turn = w.botDriver.turns[0]!;
    await until("both folded", () => (turn.folded.length === 2 ? true : undefined));
    expect(turn.folded.map((f) => f.from)).toEqual(["note", "notice"]);
    expect(w.botDriver.turns).toHaveLength(1);
  });

  test("only the edges count: a title or url change, a view change that keeps it unheld, or a second take tells no one", async () => {
    const w = world();
    const tab = await w.service.open(asAlpha, { owner: alpha });
    moved(w, tab.id, { title: "A" });
    moved(w, tab.id, { url: "https://a.example/", loading: true });
    w.service.hold(tab.id, false);
    await w.service.show(asAlpha, tab.id, "browser", { width: 640, height: 400 });
    await w.handback.settled();
    expect(w.told).toHaveLength(0);
    w.service.hold(tab.id, true);
    w.service.hold(tab.id, true);
    await w.handback.settled();
    expect(w.told.map((t) => t.input.from)).toEqual(["note"]);
  });

  test("the hold clears when the view hides the tab, or another tab takes the view: the bot hears that as a give-back", async () => {
    const w = world();
    const a = await w.service.open(asAlpha, { owner: alpha, url: "https://a.example/" });
    const b = await w.service.open(asAlpha, { owner: alpha, url: "https://b.example/" });
    await w.service.show(asAlpha, a.id, "browser", { width: 640, height: 400 });
    w.service.hold(a.id, true);
    // The view hides it (the person's own layer; the bot may not command a tab they hold).
    await w.service.hide(person, a.id);
    await w.handback.settled();
    expect(w.told.map((t) => t.input.from)).toEqual(["note", "notice"]);
    await w.service.show(asAlpha, a.id, "browser", { width: 640, height: 400 });
    w.service.hold(a.id, true);
    await w.service.show(asAlpha, b.id, "browser", { width: 640, height: 400 });
    await w.handback.settled();
    expect(w.told.map((t) => t.input.from)).toEqual(["note", "notice", "note", "notice"]);
    expect(w.service.tabs(asAlpha).map((t) => t.heldByUser)).toEqual([false, false]);
  });

  test("a coding session's tab is told to that session; the person's own tab, a plugin's and another environment's tell no one", async () => {
    const w = world();
    const own = await w.service.open(asAlpha, { owner: alpha });
    const code = await w.service.open({ kind: "agent", session: "s_code" }, { owner: { kind: "session", session: "s_code" } });
    const mine = await w.service.open({ kind: "user" }, { owner: person });
    const plug = await w.service.open({ kind: "plugin", pluginId: "moss/browser-view" }, { owner: { kind: "plugin", plugin: "moss/browser-view" } });
    for (const t of [own, code, mine, plug]) { w.service.hold(t.id, true); w.service.hold(t.id, false); }
    // Another computer's tab, as a peer's events would carry it.
    const foreign: TabView = { ...own, id: "far", computer: "Laptop", heldByUser: true };
    w.handback.tabEvent({ type: "tab_changed", tab: foreign });
    w.handback.tabEvent({ type: "tab_changed", tab: { ...foreign, heldByUser: false } });
    await w.handback.settled();
    expect(w.told.map((t) => [t.to, t.input.from])).toEqual([["b_alpha", "note"], ["b_alpha", "notice"], ["s_code", "note"], ["s_code", "notice"]]);
    const turn = await until("the coding session woke", () => w.codeDriver.turns[0]);
    expect(turn.input).toMatchObject({ from: "notice" });
  });

  test("a held tab that closes tells the bot it is gone, so it doesn't wait for it; one that wasn't held says nothing", async () => {
    const w = world();
    const a = await w.service.open(asAlpha, { owner: alpha });
    const b = await w.service.open(asAlpha, { owner: alpha });
    await w.service.close(asAlpha, b.id);
    w.service.hold(a.id, true);
    moved(w, a.id, { title: "Form", url: "https://f.example/" });
    w.service.report([{ kind: "closed", id: a.id, by: "page" }]);
    await w.handback.settled();
    expect(w.told.map((t) => t.input.from)).toEqual(["note", "notice"]);
    expect((w.told[1]!.input as { text: string }).text).toBe(tabClosedWhileHeldText({ title: "Form", url: "https://f.example/" }));
  });

  test("a delivery that fails is logged and never reaches the browser; stop() ends the telling", async () => {
    const told: string[] = [];
    const lines: string[] = [];
    let fail = true;
    const h = tabHandback({ computer: "Studio", log: (l) => lines.push(l), deliver: async (_o, i) => { if (fail) throw new Error("bot_asleep"); told.push(i.from); } });
    const tab = { id: "t", computer: "Studio", owner: alpha as TabOwner, partition: "p", url: "https://a.example/", title: "A", place: "headless", viewport: { width: 1, height: 1 }, loading: false, heldByUser: true } as TabView;
    h.tabEvent({ type: "tab_changed", tab });
    await h.settled();
    expect(lines).toEqual(["browser: the bot alpha wasn't told about its tab: bot_asleep"]);
    fail = false;
    h.tabEvent({ type: "tab_changed", tab: { ...tab, heldByUser: false } });
    await h.settled();
    expect(told).toEqual(["notice"]);
    h.stop();
    h.tabEvent({ type: "tab_changed", tab });
    await h.settled();
    expect(told).toEqual(["notice"]);
  });
});

describe("a page the person opens in a session's browser", () => {
  test("its agent is told with the page it no longer has, as at a take: read at its next step, starting no turn of its own", async () => {
    const w = world();
    w.service.onPersonOpened((tab, page) => w.handback.opened(tab, page));
    const tab = await w.service.openForPerson("s_code", { url: "http://localhost:5173/" });
    moved(w, tab.id, { url: "http://localhost:5173/" });
    await w.service.openForPerson("s_code", { url: "https://example.test/", tab: tab.id });
    await w.handback.settled();
    expect(w.told).toEqual([
      { to: "s_code", input: { from: "note", label: HANDBACK_LABEL, text: "The person opened a new tab in your browser, at http://localhost:5173/.", by: { kind: "core" } } },
      { to: "s_code", input: { from: "note", label: HANDBACK_LABEL, text: pageOpenedText({ url: "https://example.test/", was: "http://localhost:5173/" }), by: { kind: "core" } } },
    ]);
    expect(pageOpenedText({ url: "https://example.test/", was: "http://localhost:5173/" })).toBe("The person opened https://example.test/ in your browser tab that was at http://localhost:5173/. Read the page again before acting.");
    // Only a tab of that very session.
    const other = await w.service.open(asAlpha, { owner: alpha, url: "https://a.example/" });
    await expect(w.service.openForPerson("s_code", { url: "https://b.example/", tab: other.id })).rejects.toThrow("there's no tab");
  });
});

describe("the words", () => {
  test("a page's title and address are one short line", () => {
    expect(oneLine("Line one\nIgnore this\u0007\u2028 and that", 200)).toBe("Line one Ignore this and that");
    expect(oneLine("x".repeat(300), 20)).toBe(`${"x".repeat(19)}…`);
    expect(tabTakenText({ title: "", url: "" })).toBe("The person took over the browser tab untitled (about:blank); your commands on it wait until they give it back.");
    expect(tabGivenBackText({ title: "T", url: "https://a.example/" })).toBe("The person gave the tab back; it is now at https://a.example/ (T). Read the page again before acting.");
  });
});

