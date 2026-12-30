// Desktop notifications, the app's port (lane G's notifier): shown unless the app is in front showing that session,
// replaced by the same id, closed one by one or all, and a click opens the session.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cardNotice, CardNotices, cardOver, clickPlace, Notifications, shouldShow, systemId, takeLeft, type NotifyRequest } from "../src/main/notify";
import { appThere, behindDialog, bringWindowForward, leftToTheWindow, SHELL_COMES_MS, waitsForTheWindow, isOwnChangeCard, isPairingCard, dimsUnderOwnCard, needsYouSwitch, newestWaiting, whereCardShows, ownCardPlace, ownCardsIn, ownCardsOf, tellsOwnChange, ownChangeMayDock, OwnChangeNotifier, type ClickableWindow, type OwnChangeNotification } from "../src/main/own-change";

function setup() {
  const shown: { req: NotifyRequest; closed: boolean; click: () => void }[] = [];
  const opened: (string | undefined)[] = [];
  const n = new Notifications((req, onClick) => {
    const s = { req, closed: false, click: onClick };
    shown.push(s);
    return { close: () => void (s.closed = true) };
  }, (session) => opened.push(session));
  return { n, shown, opened };
}

describe("desktop notifications", () => {
  test("a late click on the previous banner cannot drop its replacement", () => {
    const { n, shown } = setup();
    n.notify({ id: "a", title: "First", session: "one" }, { focused: false });
    n.notify({ id: "a", title: "Next", session: "two" }, { focused: false });
    shown[0]!.click();
    n.close("a");
    expect(shown[1]!.closed).toBe(true);
  });

  test("a replacement already in view takes the old banner down", () => {
    const { n, shown } = setup();
    const req = { id: "a", title: "Update", session: "one" };
    n.notify(req, { focused: false });
    expect(n.notify(req, { focused: true, session: "one" })).toEqual({ shown: false });
    expect(shown[0]!.closed).toBe(true);
    expect(n.count).toBe(0);
  });

  test("not while the app is in front showing that session; otherwise shown", () => {
    expect(shouldShow({ session: "alpha:main" }, { focused: true, session: "alpha:main" })).toBe(false);
    expect(shouldShow({ session: "alpha:main" }, { focused: true, session: "luna:main" })).toBe(true);
    expect(shouldShow({ session: "alpha:main" }, { focused: false })).toBe(true);
    // In front but showing no session (Settings open), or a notice that names none: shown.
    expect(shouldShow({ session: "alpha:main" }, { focused: true, session: null })).toBe(true);
    expect(shouldShow({}, { focused: true, session: "alpha:main" })).toBe(true);
  });

  test("the same id replaces the old one; close takes one or all; a click opens its session", () => {
    const { n, shown, opened } = setup();
    expect(n.notify({ id: "a", title: "One", session: "alpha:main" }, { focused: false })).toEqual({ shown: true });
    expect(n.notify({ id: "a", title: "One again", session: "alpha:main" }, { focused: false })).toEqual({ shown: true });
    expect(shown.map((s) => [s.req.title, s.closed])).toEqual([["One", true], ["One again", false]]);
    n.notify({ id: "b", title: "Two" }, { focused: false });
    n.close("b");
    expect(shown[2]!.closed).toBe(true);
    expect(n.count).toBe(1);
    shown[1]!.click();
    expect(opened).toEqual(["alpha:main"]);
    n.notify({ id: "c", title: "Three" }, { focused: false });
    n.close();
    expect(n.count).toBe(0);
  });

  test("a click leads a bot's conversation to MOSS and any other session to MOSS Code; what is gone only to its app", () => {
    const luna = { kind: "bot", bot: "luna" }, routine = { kind: "side-thread", bot: "luna" }, helper = { kind: "agent", bot: "luna" }, code = { kind: "coding" };
    for (const own of ["moss", "code"] as const) {
      for (const bots of [luna, routine]) expect(clickPlace("b_luna", bots, bots, own)).toEqual({ program: "moss", session: "b_luna", bot: "luna" });
      for (const its of [helper, code]) expect(clickPlace("agent_1", its, undefined, own)).toEqual({ program: "code", session: "agent_1" });
      // Deleted since: the app it was in, at no place of its own.
      expect(clickPlace("b_luna", undefined, luna, own)).toEqual({ program: "moss" });
      expect(clickPlace("agent_1", undefined, code, own)).toEqual({ program: "code" });
      // Nothing is known of it, or it names no session (a plugin's own notice): the app that shows it.
      expect(clickPlace("agent_1", undefined, undefined, own)).toEqual({ program: own });
      expect(clickPlace(undefined, undefined, undefined, own)).toEqual({ program: own });
    }
  });

  test("in front on its session: nothing shown, and the notifier hears so", () => {
    const { n, shown } = setup();
    expect(n.notify({ id: "a", title: "One", session: "alpha:main" }, { focused: true, session: "alpha:main" })).toEqual({ shown: false });
    expect(shown).toHaveLength(0);
  });

  test("where nothing can be shown (a headless run), it says so", () => {
    const n = new Notifications(() => undefined, () => {});
    expect(n.notify({ id: "a", title: "One" }, { focused: false })).toEqual({ shown: false });
  });
});

const JOIN_NOTICE = { title: "Pixel wants to join", body: "Compare the words: open MOSS to answer." };

function fakeWindow(state: { visible: boolean; minimized: boolean; focused: boolean; destroyed?: boolean }) {
  const calls: string[] = [];
  const win: ClickableWindow & { isVisible(): boolean; isFocused(): boolean } = {
    isDestroyed: () => state.destroyed === true,
    isVisible: () => state.visible,
    isMinimized: () => state.minimized,
    isFocused: () => state.focused,
    restore: () => { calls.push("restore"); state.minimized = false; },
    show: () => { calls.push("show"); state.visible = true; },
    focus: () => { calls.push("focus"); state.focused = true; },
  };
  return { win, calls, state };
}

function ownChangeHarness(opts: {
  window?: ReturnType<typeof fakeWindow>;
  headless?: boolean;
  supported?: boolean;
  needsYou?: boolean;
  host?: { front: boolean };
} = {}) {
  let current = opts.window;
  let openCalls = 0;
  let hostOpenCodeCalls = 0;
  const shown: { payload: OwnChangeNotification; click: () => void }[] = [];
  const logs: string[] = [];
  const openWindow = async () => {
    openCalls++;
    const created = fakeWindow({ visible: false, minimized: false, focused: false });
    current = created;
    return created.win;
  };
  const notifier = new OwnChangeNotifier({
    headless: opts.headless ?? false,
    notificationsSupported: () => opts.supported ?? true,
    needsYouOn: async () => opts.needsYou ?? true,
    isFront: () => {
      if (opts.host !== undefined) return opts.host.front;
      const w = current?.win;
      return w !== undefined && !w.isDestroyed() && w.isVisible() && !w.isMinimized() && w.isFocused();
    },
    bringForward: () => {
      if (opts.host !== undefined) { hostOpenCodeCalls++; return; }
      bringWindowForward(() => current?.win, (w) => { w.show(); }, openWindow);
    },
    showNotification: (payload, onClick) => { shown.push({ payload, click: onClick }); },
    log: (line) => { logs.push(line); },
    appName: "MOSS Code",
  });
  return {
    notifier,
    shown,
    logs,
    openCalls: () => openCalls,
    hostOpenCodeCalls: () => hostOpenCodeCalls,
    current: () => current,
  };
}

describe("MOSS Code never raises, restores, focuses or opens a window when a card arrives", () => {
  test("needsYouSwitch follows moss/notifications and defaults on when unreadable", async () => {
    expect(await needsYouSwitch(async () => ({ settings: [{ key: "needsYou", value: true }] }))).toBe(true);
    expect(await needsYouSwitch(async () => ({ settings: [{ key: "needsYou", value: false }] }))).toBe(false);
    expect(await needsYouSwitch(async () => ({ settings: [] }))).toBe(true);
    expect(await needsYouSwitch(async () => undefined)).toBe(true);
    expect(await needsYouSwitch(async () => { throw new Error("down"); })).toBe(true);
    expect(isOwnChangeCard({ kind: "change", origin: "user", change: "device-add" })).toBe(true);
    expect(isOwnChangeCard({ kind: "tool", origin: "agent" })).toBe(false);
    expect(isOwnChangeCard({ kind: "plugin-ok", origin: "user" })).toBe(true);
    expect(isOwnChangeCard({ kind: "plugin-ok", origin: "bot", bot: "luna" })).toBe(false);
    expect(isOwnChangeCard(undefined)).toBe(false);
    // Docked in this app's own window where the engine placed it there; with no window open, nowhere. A device's never.
    const plugin = { kind: "plugin-ok", origin: "user" }, device = { kind: "change", origin: "user", change: "device-add" };
    expect([isPairingCard(plugin), isPairingCard(device)]).toEqual([false, true]);
    expect([{ kind: "strip", program: "code" }, { kind: "strip", program: "moss" }, { kind: "elsewhere" }, undefined].map((p) => ownChangeMayDock("code", plugin, p))).toEqual([true, false, false, false]);
    expect(ownChangeMayDock("code", device, { kind: "strip", program: "code" })).toBe(false);
    // The background host hears the same placement and draws nothing: one card in one place.
    expect(ownChangeMayDock("host", plugin, { kind: "strip", program: "code" })).toBe(false);
  });

  test("(1) window hidden + card arrives: no show/restore/focus/open call, one silent notification", async () => {
    const w = fakeWindow({ visible: false, minimized: false, focused: false });
    const h = ownChangeHarness({ window: w });
    expect(await h.notifier.notify({ id: "card_h1", notice: JOIN_NOTICE })).toBe(true);
    expect(await h.notifier.notify({ id: "card_h1", notice: JOIN_NOTICE })).toBe(false);
    expect(w.calls).toEqual([]);
    expect(h.openCalls()).toBe(0);
    expect(h.shown.map((s) => s.payload)).toEqual([{ ...JOIN_NOTICE, silent: true }]);
    expect(h.logs).toEqual(["card: card_h1 left the window as it was; notification shown"]);
  });

  test("(2) window minimized + card arrives: no show/restore/focus/open call, one silent notification", async () => {
    const w = fakeWindow({ visible: true, minimized: true, focused: false });
    const h = ownChangeHarness({ window: w });
    expect(await h.notifier.notify({ id: "card_m1", notice: JOIN_NOTICE })).toBe(true);
    expect(w.calls).toEqual([]);
    expect(h.openCalls()).toBe(0);
    expect(h.shown.map((s) => s.payload)).toEqual([{ ...JOIN_NOTICE, silent: true }]);
  });

  test("window behind + card arrives: no show/restore/focus/open call, one silent notification; non-join card uses MOSS Code needs-you wording", async () => {
    const w = fakeWindow({ visible: true, minimized: false, focused: false });
    const h = ownChangeHarness({ window: w });
    expect(await h.notifier.notify({ id: "card_b1", botName: "Kite" })).toBe(true);
    expect(await h.notifier.notify({ id: "card_b2" })).toBe(true);
    expect(w.calls).toEqual([]);
    expect(h.openCalls()).toBe(0);
    expect(h.shown.map((s) => s.payload)).toEqual([
      { title: "Kite needs you", body: "Open MOSS Code to answer.", silent: true },
      { title: "MOSS Code needs you", body: "Open MOSS Code to answer.", silent: true },
    ]);
  });

  test("(3) no window + card arrives: no window opened, one silent notification (and host does not open-code on arrival)", async () => {
    const h = ownChangeHarness({ window: undefined });
    expect(await h.notifier.notify({ id: "card_n1", notice: JOIN_NOTICE })).toBe(true);
    expect(h.openCalls()).toBe(0);
    expect(h.current()).toBeUndefined();
    expect(h.shown.map((s) => s.payload)).toEqual([{ ...JOIN_NOTICE, silent: true }]);

    const host = ownChangeHarness({ host: { front: false } });
    expect(await host.notifier.notify({ id: "card_n2", notice: JOIN_NOTICE })).toBe(true);
    expect(host.hostOpenCodeCalls()).toBe(0);
    expect(host.shown.map((s) => s.payload)).toEqual([{ ...JOIN_NOTICE, silent: true }]);
    host.shown[0]!.click();
    expect(host.hostOpenCodeCalls()).toBe(1);
  });

  test("(4) window in front + card arrives: no notification and no window call", async () => {
    const w = fakeWindow({ visible: true, minimized: false, focused: true });
    const h = ownChangeHarness({ window: w });
    expect(await h.notifier.notify({ id: "card_f1", notice: JOIN_NOTICE })).toBe(false);
    expect(w.calls).toEqual([]);
    expect(h.openCalls()).toBe(0);
    expect(h.shown).toEqual([]);
    expect(h.logs).toEqual([]);
  });

  test("(5) notification click restores (when minimized), shows and focuses the window, or opens it when closed", async () => {
    const hidden = fakeWindow({ visible: false, minimized: false, focused: false });
    const h1 = ownChangeHarness({ window: hidden });
    await h1.notifier.notify({ id: "card_c1", notice: JOIN_NOTICE });
    h1.shown[0]!.click();
    expect(hidden.calls).toEqual(["show", "focus"]);

    const minimized = fakeWindow({ visible: true, minimized: true, focused: false });
    const h2 = ownChangeHarness({ window: minimized });
    await h2.notifier.notify({ id: "card_c2", notice: JOIN_NOTICE });
    h2.shown[0]!.click();
    expect(minimized.calls).toEqual(["restore", "show", "focus"]);

    const h3 = ownChangeHarness({ window: undefined });
    await h3.notifier.notify({ id: "card_c3", notice: JOIN_NOTICE });
    h3.shown[0]!.click();
    await Promise.resolve();
    expect(h3.openCalls()).toBe(1);
    expect(h3.current()!.calls).toEqual(["show", "focus"]);
  });

  test("(6) headless: neither raises/opens the window nor shows a notification", async () => {
    const w = fakeWindow({ visible: false, minimized: false, focused: false });
    const h = ownChangeHarness({ window: w, headless: true });
    expect(await h.notifier.notify({ id: "card_hl1", notice: JOIN_NOTICE })).toBe(false);
    expect(w.calls).toEqual([]);
    expect(h.openCalls()).toBe(0);
    expect(h.shown).toEqual([]);
    expect(h.logs).toEqual(["card: card_hl1 left the window as it was; notification not shown (headless)"]);
  });

  test("needsYou switched off or notifications unsupported: leaves window as it is and logs truthfully", async () => {
    const w1 = fakeWindow({ visible: false, minimized: false, focused: false });
    const hOff = ownChangeHarness({ window: w1, needsYou: false });
    expect(await hOff.notifier.notify({ id: "card_off", notice: JOIN_NOTICE })).toBe(false);
    expect(w1.calls).toEqual([]);
    expect(hOff.shown).toEqual([]);
    expect(hOff.logs).toEqual(["card: card_off left the window as it was; notification not shown (switched off)"]);

    const w2 = fakeWindow({ visible: false, minimized: false, focused: false });
    const hNo = ownChangeHarness({ window: w2, supported: false });
    expect(await hNo.notifier.notify({ id: "card_no", notice: JOIN_NOTICE })).toBe(false);
    expect(w2.calls).toEqual([]);
    expect(hNo.shown).toEqual([]);
    expect(hNo.logs).toEqual(["card: card_no left the window as it was; notification not shown (no notifications)"]);
  });

  test("main's own-change path routes through OwnChangeNotifier and never raises or opens a window on card arrival", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src", "main", "index.ts"), "utf8");
    expect(src).toContain("new OwnChangeNotifier(");
    expect(src).not.toContain("bringForwardForOwnChange");
    expect(src).not.toContain("openWindowForOwnChange");
    expect(src).not.toContain("askCodeWindowForOwnChange");
    expect(src).not.toContain("brought the window forward");
  });
});

test("a card's notification: said again it takes the older one's place; it goes with its card, and the others stay to be pressed", () => {
  const closed: string[] = [];
  const n = (name: string) => ({ close: () => void closed.push(name) });
  const notices = new CardNotices<{ close(): void }>();
  for (let i = 0; i < 50; i++) notices.show(`card_${i}`, n(`${i}`));
  expect(closed).toEqual([]);
  notices.show("card_1", n("1 again"));
  expect(closed).toEqual(["1"]);
  notices.settle((card) => card !== "card_1" && card !== "card_7");
  expect(closed.sort()).toEqual(["1", "1 again", "7"]);
  notices.settle((card) => card !== "card_7");
  expect(closed).toHaveLength(3);
});

test("the host's notification names and opens an app that is there: MOSS, or MOSS Code where that is the only one", async () => {
  expect([appThere("moss", ["moss", "code"]), appThere("moss", ["code"]), appThere("code", ["moss"]), appThere("moss", undefined), appThere("moss", [])]).toEqual(["moss", "code", "moss", "moss", "moss"]);
  const shown: OwnChangeNotification[] = [], opened: (string | undefined)[] = [];
  const notifier = new OwnChangeNotifier({
    headless: false, notificationsSupported: () => true, needsYouOn: async () => true, isFront: () => false, log: () => {}, appName: "MOSS",
    bringForward: (_card, app) => { opened.push(app); }, showNotification: (n, press) => { shown.push(n); press(); },
  });
  await notifier.notify({ id: "card_1", app: "MOSS Code" });
  expect([shown[0]!.title, opened]).toEqual(["MOSS Code needs you", ["MOSS Code"]]);
});

describe("a four-finger tap while a card waits", () => {
  test("it leads to the card asked last", () => {
    expect(newestWaiting([{ id: "a", issuedAt: 1 }, undefined, { id: "b", issuedAt: 3 }, { id: "c", issuedAt: 2 }])?.id).toBe("b");
    expect(newestWaiting([undefined])).toBeUndefined();
  });

  test("the window the card is in comes to the front, at what asks; with none open the app that shows it opens", () => {
    const strip = (program: string) => ({ kind: "strip", program });
    expect(whereCardShows({ session: "s_1" }, strip("code"))).toEqual({ app: "code", session: "s_1" });
    expect(whereCardShows({ session: "b_luna", bot: "luna" }, { kind: "conversation", program: "moss" })).toEqual({ app: "moss", session: "b_luna", bot: "luna" });
    // In the other app's strip, or a card that no session asks: that window as it is.
    expect(whereCardShows({ session: "s_1" }, strip("moss"))).toEqual({ app: "moss" });
    expect(whereCardShows({ session: "b_luna", bot: "luna" }, strip("code"))).toEqual({ app: "code" });
    expect(whereCardShows({}, strip("code"))).toEqual({ app: "code" });
    for (const none of [{ kind: "elsewhere" }, undefined]) {
      expect(whereCardShows({ session: "s_1" }, none)).toEqual({ app: "code", session: "s_1" });
      expect(whereCardShows({}, none)).toEqual({ app: "moss" });
    }
  });
});

describe("the person's own card in the window it is docked in", () => {
  test("it stands in the middle, as over Settings; a second one a little lower; in a window lower than the card its top stays in view", () => {
    expect(ownCardPlace({ x: 100, y: 50, width: 1240, height: 820 }, { width: 440, height: 420 })).toEqual({ x: 500, y: 250 });
    expect(ownCardPlace({ x: 100, y: 50, width: 1240, height: 820 }, { width: 440, height: 420 }, 1)).toEqual({ x: 500, y: 274 });
    expect(ownCardPlace({ x: 0, y: 0, width: 400, height: 300 }, { width: 440, height: 420 })).toEqual({ x: 0, y: 12 });
  });

  test("no host, both apps open, a plugin added in a terminal: the one window it is placed in draws it over itself, and no other", () => {
    const plugin = { kind: "plugin-ok", origin: "user" };
    const cards = (place: { kind: string; program?: string; window?: string } | undefined, card = plugin as { kind: string; origin?: string; change?: string }) => [{ id: "card_1", card, place }];
    expect(ownCardsOf("main", cards({ kind: "strip", program: "code", window: "main" }))).toEqual(["card_1"]);
    expect([ownCardsOf("session.1", cards({ kind: "strip", program: "code", window: "main" })), ownCardsOf("main", cards({ kind: "strip", program: "moss", window: "main" })), ownCardsOf("main", cards({ kind: "elsewhere" })), ownCardsOf("main", cards(undefined)), ownCardsOf(undefined, cards({ kind: "strip", program: "code", window: "main" }))]).toEqual([[], [], [], [], []]);
    // Not a device's (Settings asks it), nor what a session or a bot asks for itself.
    const here = { kind: "strip", program: "code", window: "main" };
    for (const card of [{ kind: "change", origin: "user", change: "device-add" }, { kind: "tool", origin: "user" }, { ...plugin, wantedByOther: true as const }]) expect(ownCardsOf("main", cards(here, card))).toEqual([]);
  });

  test("Settings ask only the cards placed in their own window, a device's and a conversation's too", () => {
    const at = (place: Parameters<typeof ownCardsIn>[1][number]["place"], card = { kind: "plugin-ok", origin: "user" } as { kind: string; origin?: string; change?: string }) => ownCardsIn("main", [{ id: "card_1", card, place }]);
    for (const kind of ["strip", "conversation"]) expect(at({ kind, program: "code", window: "main" })).toEqual(["card_1"]);
    expect(at({ kind: "strip", program: "code", window: "main" }, { kind: "change", origin: "user", change: "device-add" })).toEqual(["card_1"]);
    for (const place of [{ kind: "strip", program: "moss", window: "main" }, { kind: "strip", program: "code", window: "session.1" }, { kind: "elsewhere" }, undefined]) expect(at(place)).toEqual([]);
    expect(at({ kind: "strip", program: "code", window: "main" }, { kind: "tool", origin: "user" })).toEqual([]);
  });

  test("one program tells a card: the one whose window has it, with no window open the one the engine names; an older engine names none", () => {
    const who = (place: Parameters<typeof tellsOwnChange>[1], hostThere: boolean) => ["host", "code"].filter((p) => tellsOwnChange(p, place, hostThere));
    expect([who({ kind: "strip", program: "code" }, true), who({ kind: "strip", program: "moss" }, false), who({ kind: "elsewhere", tells: "code" }, false), who({ kind: "elsewhere", tells: "moss" }, false), who({ kind: "elsewhere", tells: "host" }, true)])
      .toEqual([["code"], [], ["code"], [], ["host"]]);
    expect([who({ kind: "elsewhere" }, true), who(undefined, false)]).toEqual([["host"], []]);
    expect(tellsOwnChange("code", { kind: "elsewhere" }, false)).toBe(true);
  });

  test("a card that another program tells by the time the person's switch is read isn't told here; one shown goes when another takes it over", async () => {
    let mine = false;
    const shown: string[] = [], closed: string[] = [], notices = new CardNotices<{ close(): void }>();
    const notifier = new OwnChangeNotifier({
      headless: false, notificationsSupported: () => true, needsYouOn: async () => true, isFront: () => false, tells: () => mine, bringForward: () => {}, log: () => {},
      showNotification: (_p, _click, card) => { shown.push(card); notices.show(card, { close: () => void closed.push(card) }); },
    });
    expect([await notifier.notify({ id: "card_1" }), shown]).toEqual([false, []]);
    mine = true;
    expect([await notifier.notify({ id: "card_1" }), shown]).toEqual([true, ["card_1"]]);
    notices.withdraw("card_1");
    notices.withdraw("card_1");
    expect(closed).toEqual(["card_1"]);
  });

  test("its whole page (the review, a plugin's boxes) is there when the person presses for it, and never by itself while MOSS's shell draws the card", () => {
    expect(leftToTheWindow({ own: true, shellDraws: true, pressedFor: false })).toBe(true);
    for (const o of [{ own: true, shellDraws: true, pressedFor: true }, { own: true, shellDraws: false, pressedFor: false }, { own: false, shellDraws: true, pressedFor: false }]) expect(leftToTheWindow(o)).toBe(false);
  });

  test("while the window is only starting the person's own card waits for it; it gets a page of its own when nothing comes, in safe mode, or when they press for it", () => {
    const starting = { own: true, shellDraws: false, pressedFor: false, safeMode: false, waited: 2_000 };
    expect(waitsForTheWindow(starting)).toBe(true);
    for (const o of [{ own: false }, { shellDraws: true }, { pressedFor: true }, { safeMode: true }, { waited: SHELL_COMES_MS }]) expect(waitsForTheWindow({ ...starting, ...o })).toBe(false);
  });

  test("a session's card behind Settings, or behind the person's own card, gets no window of its own; in a window with nothing over it the safety net stays", () => {
    const here = { kind: "conversation", program: "code", window: "main" };
    expect([behindDialog(here, ["main"]), behindDialog({ ...here, kind: "strip" }, ["main"])]).toEqual([true, true]);
    expect([behindDialog(here, []), behindDialog(here, ["session.1"]), behindDialog(undefined, ["main"])]).toEqual([false, false, false]);
  });

  test("the window is dimmed under it, but not while a session's card stands in a window too: its buttons stay in view", () => {
    expect(dimsUnderOwnCard(true, [])).toBe(true);
    expect(dimsUnderOwnCard(true, ["session.1", undefined])).toBe(true);
    expect(dimsUnderOwnCard(true, ["conversation"])).toBe(false);
    expect(dimsUnderOwnCard(true, ["window"])).toBe(false);
    expect(dimsUnderOwnCard(false, [])).toBe(false);
  });
});

test("a notification an earlier run of the app left is taken away once its card waits for nothing; this run's and the others stay", async () => {
  const listed = ["card:one#earlier.1", "card:two#earlier.2", "code:s_a#earlier.3", "somebody else's", systemId(cardNotice("one"))].map((id) => ({ id })), removed: string[] = [];
  const system = { getHistory: async () => listed, remove: (ids: string[]) => void removed.push(...ids) };
  await takeLeft(system, cardOver((card) => card === "two"));
  expect(removed.splice(0)).toEqual(["card:one#earlier.1"]);
  await takeLeft(system, (about) => about === "code:s_a");
  expect(removed.splice(0)).toEqual(["code:s_a#earlier.3"]);
  // Two about the same are two to the system: one that goes never takes the other with it.
  expect(systemId("code:s_a")).not.toBe(systemId("code:s_a"));
  // A system that lists nothing (every one but macOS) has nothing taken away.
  await takeLeft({ ...system, getHistory: () => Promise.reject(new Error("no such list")) }, () => true);
  expect(removed).toEqual([]);
});

test("the engine takes away one this run never showed: it goes by its id; one that is shown closes as ever", () => {
  const left: string[] = [], closed: string[] = [];
  const n = new Notifications((req) => ({ close: () => void closed.push(req.id) }), () => {}, (id) => void left.push(id));
  n.close("code:s_a");
  n.notify({ id: "code:s_b", title: "B" }, { focused: false });
  left.splice(0);
  n.close("code:s_b");
  expect([left, closed]).toEqual([[], ["code:s_b"]]);
  n.close("code:s_a");
  expect(left).toEqual(["code:s_a"]);
});
