import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bringWindowForward, cardNotice, CardNotices, cardOver, needsYouShown, OwnChangeNotifier, systemId, takeLeft, type ClickableWindow, type OwnChangeNotification } from "../src/main/needs-you";

const ON = { needsYou: true, agentDone: true, sounds: true };
const JOIN_NOTICE = { title: "Pixel wants to join", body: "Compare the words: open MOSS to answer." };

describe("MOSS's \"<Bot> needs you\" notification follows the notifier's needsYou switch", () => {
  test("needsYou on: the notification shows", async () => {
    expect(await needsYouShown(async () => ON)).toBe(true);
  });
  test("needsYou off: no notification", async () => {
    expect(await needsYouShown(async () => ({ ...ON, needsYou: false }))).toBe(false);
  });
  test("other switches off do not hide it", async () => {
    expect(await needsYouShown(async () => ({ needsYou: true, agentDone: false, sounds: false }))).toBe(true);
  });
  test("no answer from the engine (waiting, or a failed read): it shows, so a card is never left unseen", async () => {
    expect(await needsYouShown(async () => ({ waiting: true as const }))).toBe(true);
    expect(await needsYouShown(async () => { throw new Error("gone"); })).toBe(true);
  });
});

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

function harness(opts: {
  window?: ReturnType<typeof fakeWindow>;
  headless?: boolean;
  supported?: boolean;
  needsYou?: boolean;
} = {}) {
  let current = opts.window;
  let openCalls = 0;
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
      const w = current?.win;
      return w !== undefined && !w.isDestroyed() && w.isVisible() && !w.isMinimized() && w.isFocused();
    },
    bringForward: () => { bringWindowForward(() => current?.win, openWindow); },
    showNotification: (payload, onClick) => { shown.push({ payload, click: onClick }); },
    log: (line) => { logs.push(line); },
    appName: "MOSS",
  });
  return {
    notifier,
    shown,
    logs,
    openCalls: () => openCalls,
    current: () => current,
  };
}

describe("MOSS never raises, restores, focuses or opens its window when a card arrives", () => {
  test("(1) window hidden + card arrives: no show/restore/focus/open call, one silent notification", async () => {
    const w = fakeWindow({ visible: false, minimized: false, focused: false });
    const h = harness({ window: w });
    expect(await h.notifier.notify({ id: "card_h1", notice: JOIN_NOTICE })).toBe(true);
    // Repeated placement for the same card still shows only one notification.
    expect(await h.notifier.notify({ id: "card_h1", notice: JOIN_NOTICE })).toBe(false);
    expect(w.calls).toEqual([]);
    expect(h.openCalls()).toBe(0);
    expect(h.shown.map((s) => s.payload)).toEqual([{ ...JOIN_NOTICE, silent: true }]);
    expect(h.logs).toEqual(["card: card_h1 (a change the person made) left the window as it was; notification shown"]);
  });

  test("(2) window minimized + card arrives: no show/restore/focus/open call, one silent notification", async () => {
    const w = fakeWindow({ visible: true, minimized: true, focused: false });
    const h = harness({ window: w });
    expect(await h.notifier.notify({ id: "card_m1", notice: JOIN_NOTICE })).toBe(true);
    expect(w.calls).toEqual([]);
    expect(h.openCalls()).toBe(0);
    expect(h.shown.map((s) => s.payload)).toEqual([{ ...JOIN_NOTICE, silent: true }]);
    expect(h.logs).toEqual(["card: card_m1 (a change the person made) left the window as it was; notification shown"]);
  });

  test("window behind another app + card arrives: no show/restore/focus/open call, one silent notification; non-join card uses needs-you wording", async () => {
    const w = fakeWindow({ visible: true, minimized: false, focused: false });
    const h = harness({ window: w });
    expect(await h.notifier.notify({ id: "card_b1", botName: "Kite" })).toBe(true);
    expect(await h.notifier.notify({ id: "card_b2" })).toBe(true);
    expect(w.calls).toEqual([]);
    expect(h.openCalls()).toBe(0);
    expect(h.shown.map((s) => s.payload)).toEqual([
      { title: "Kite needs you", body: "Open MOSS to answer.", silent: true },
      { title: "MOSS needs you", body: "Open MOSS to answer.", silent: true },
    ]);
  });

  test("(3) no window + card arrives: no window opened, one silent notification", async () => {
    const h = harness({ window: undefined });
    expect(await h.notifier.notify({ id: "card_n1", notice: JOIN_NOTICE })).toBe(true);
    expect(h.openCalls()).toBe(0);
    expect(h.current()).toBeUndefined();
    expect(h.shown.map((s) => s.payload)).toEqual([{ ...JOIN_NOTICE, silent: true }]);
  });

  test("(4) window in front + card arrives: no notification and no window call", async () => {
    const w = fakeWindow({ visible: true, minimized: false, focused: true });
    const h = harness({ window: w });
    expect(await h.notifier.notify({ id: "card_f1", notice: JOIN_NOTICE })).toBe(false);
    expect(w.calls).toEqual([]);
    expect(h.openCalls()).toBe(0);
    expect(h.shown).toEqual([]);
    expect(h.logs).toEqual([]);
  });

  test("(5) notification click restores (when minimized), shows and focuses the window, or opens it when closed", async () => {
    const hidden = fakeWindow({ visible: false, minimized: false, focused: false });
    const h1 = harness({ window: hidden });
    await h1.notifier.notify({ id: "card_c1", notice: JOIN_NOTICE });
    h1.shown[0]!.click();
    expect(hidden.calls).toEqual(["show", "focus"]);

    const minimized = fakeWindow({ visible: true, minimized: true, focused: false });
    const h2 = harness({ window: minimized });
    await h2.notifier.notify({ id: "card_c2", notice: JOIN_NOTICE });
    h2.shown[0]!.click();
    expect(minimized.calls).toEqual(["restore", "show", "focus"]);

    const h3 = harness({ window: undefined });
    await h3.notifier.notify({ id: "card_c3", notice: JOIN_NOTICE });
    h3.shown[0]!.click();
    await Promise.resolve();
    expect(h3.openCalls()).toBe(1);
    expect(h3.current()!.calls).toEqual(["show", "focus"]);
  });

  test("(6) headless: neither raises/opens the window nor shows a notification", async () => {
    const w = fakeWindow({ visible: false, minimized: false, focused: false });
    const h = harness({ window: w, headless: true });
    expect(await h.notifier.notify({ id: "card_hl1", notice: JOIN_NOTICE })).toBe(false);
    expect(w.calls).toEqual([]);
    expect(h.openCalls()).toBe(0);
    expect(h.shown).toEqual([]);
    expect(h.logs).toEqual(["card: card_hl1 (a change the person made) left the window as it was; notification not shown (headless)"]);
  });

  test("needsYou switched off or notifications unsupported: leaves window as it is and logs truthfully", async () => {
    const w1 = fakeWindow({ visible: false, minimized: false, focused: false });
    const hOff = harness({ window: w1, needsYou: false });
    expect(await hOff.notifier.notify({ id: "card_off", notice: JOIN_NOTICE })).toBe(false);
    expect(w1.calls).toEqual([]);
    expect(hOff.shown).toEqual([]);
    expect(hOff.logs).toEqual(["card: card_off (a change the person made) left the window as it was; notification not shown (switched off)"]);

    const w2 = fakeWindow({ visible: false, minimized: false, focused: false });
    const hNo = harness({ window: w2, supported: false });
    expect(await hNo.notifier.notify({ id: "card_no", notice: JOIN_NOTICE })).toBe(false);
    expect(w2.calls).toEqual([]);
    expect(hNo.shown).toEqual([]);
    expect(hNo.logs).toEqual(["card: card_no (a change the person made) left the window as it was; notification not shown (no notifications)"]);
  });

  test("main's onOwnChange handler routes through OwnChangeNotifier and never raises the window itself", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src", "main", "index.ts"), "utf8");
    expect(src).toContain("new OwnChangeNotifier(");
    expect(src).not.toContain("brought the window forward");
    expect(src).not.toContain("(a change the person made) opens the window");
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
