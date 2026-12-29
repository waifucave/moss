import { describe, expect, test } from "bun:test";
import { cleanAsk, clampTo, dropDecision, listedSessions, MAX_SESSION_WINDOWS, newWindowBounds, placeOnDisplays, readKept, restorePlan, SessionWindowBook, sessionWindowTitle } from "../src/main/session-windows";
import { SESSIONS_METHODS } from "@waifucave/moss-protocol";
import { focusedWindowOf, mossFront, presenceOf, pressMayBeTaken, PresenceReporter, MAIN_WINDOW, type WatchedWindow } from "../src/main/card-place";
import { readPrefs, writePrefs } from "../src/main/prefs";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const MAIN = { x: 100, y: 100, width: 1280, height: 820 };
const AREA = { x: 0, y: 25, width: 2560, height: 1415 };

describe("a session window: the three ways in", () => {
  test("a tab dragged out of the main window and let go outside it opens the session in a window of its own", () => {
    expect(dropDecision({ from: "main", point: { x: 1800, y: 600 }, source: MAIN, barHeight: 45 })).toBe("open");
  });
  test("a tab let go inside the main window opens nothing (a reorder, or a slip)", () => {
    expect(dropDecision({ from: "main", point: { x: 400, y: 120 }, source: MAIN, barHeight: 45 })).toBe("none");
  });
  test("with no pointer point from the system (Wayland) the page's own word decides a drag out", () => {
    expect(dropDecision({ from: "main", point: undefined, source: MAIN, barHeight: 45, outside: true })).toBe("open");
    expect(dropDecision({ from: "main", point: undefined, source: MAIN, barHeight: 45 })).toBe("none");
  });
  test("a shift-click and the menu's item ask to open: the ask is checked field by field", () => {
    expect(cleanAsk({ op: "open", session: "s_1" })).toEqual({ op: "open", session: "s_1" });
    expect(cleanAsk({ op: "drop", session: "s_1", outside: true })).toEqual({ op: "drop", session: "s_1", outside: true });
    expect(cleanAsk({ op: "focus", session: "s_1" })).toEqual({ op: "focus", session: "s_1" });
    expect(cleanAsk({ op: "back", session: "s_1" })).toEqual({ op: "back", session: "s_1" });
    expect(cleanAsk({ op: "main" })).toEqual({ op: "main" });
    expect(cleanAsk({ op: "title", title: "Fix the login" })).toEqual({ op: "title", title: "Fix the login" });
    expect(cleanAsk({ op: "open", session: "../x y" })).toBeUndefined();
    expect(cleanAsk({ op: "close-all" })).toBeUndefined();
    expect(cleanAsk("open")).toBeUndefined();
  });
  test("a new window opens under the drop point, whole on its display", () => {
    const b = newWindowBounds({ point: { x: 2550, y: 1430 }, workArea: AREA });
    expect(b.x + b.width).toBeLessThanOrEqual(AREA.x + AREA.width);
    expect(b.y + b.height).toBeLessThanOrEqual(AREA.y + AREA.height);
    const c = newWindowBounds({ main: MAIN, workArea: AREA });
    expect(c).toMatchObject({ x: 140, y: 140 });
  });
});

describe("one place at a time", () => {
  test("a session has one window in the book; the book names the sessions it holds, in order", () => {
    const book = new SessionWindowBook<string>();
    const n1 = book.add("s_1", "w1", MAIN);
    const n2 = book.add("s_2", "w2", MAIN);
    expect(n1).not.toBe(n2);
    expect(n1).toMatch(/^[A-Za-z0-9._:-]{1,64}$/);
    expect(book.sessions()).toEqual(["s_1", "s_2"]);
    expect(book.windowOf("s_1")).toBe("w1");
    expect(book.sessionOf("w2")).toBe("s_2");
    expect(book.nameOf("w1")).toBe(n1);
    book.remove("s_1");
    expect(book.has("s_1")).toBe(false);
    expect(book.sessions()).toEqual(["s_2"]);
  });
});

describe("move back", () => {
  test("the window's own tab let go over the main window's tab bar moves the session back", () => {
    expect(dropDecision({ from: "session", point: { x: 600, y: 120 }, source: { x: 1500, y: 200, width: 900, height: 700 }, main: MAIN, barHeight: 45 })).toBe("back");
  });
  test("let go anywhere else (the main window's conversation, the desktop) it stays in its window", () => {
    expect(dropDecision({ from: "session", point: { x: 600, y: 500 }, source: { x: 1500, y: 200, width: 900, height: 700 }, main: MAIN, barHeight: 45 })).toBe("none");
    expect(dropDecision({ from: "session", point: { x: 50, y: 50 }, source: { x: 1500, y: 200, width: 900, height: 700 }, main: MAIN, barHeight: 45 })).toBe("none");
    expect(dropDecision({ from: "session", point: { x: 600, y: 120 }, source: { x: 1500, y: 200, width: 900, height: 700 }, barHeight: 45 })).toBe("none");
  });
});

describe("the kept state across a restart", () => {
  test("a session.list reply reopens the surviving window, without discarding places on a broken reply", () => {
    const kept = [{ session: "s_1", bounds: MAIN }, { session: "s_gone", bounds: MAIN }];
    const reply = SESSIONS_METHODS.sessionList.result.parse({ sessions: [
      { id: "s_1", kind: "coding", computer: "desk", status: "idle", startedAt: 1, updatedAt: 2 },
    ] });
    expect(restorePlan(kept, listedSessions(reply), [AREA]).open).toEqual([kept[0]!]);
    expect(restorePlan(kept, listedSessions({ sessions: [{}] }), [AREA])).toEqual({ open: [], keep: kept });
    expect(restorePlan(kept, listedSessions({ sessions: [] }), [AREA]).keep).toEqual([]);
  });
  test("each open session window is kept with its place, and opens again where it was", () => {
    const book = new SessionWindowBook<string>();
    book.add("s_1", "w1", { x: 200, y: 200, width: 900, height: 700 });
    book.moved("s_1", { x: 300, y: 260, width: 960, height: 720 });
    const kept = book.kept();
    expect(kept).toEqual([{ session: "s_1", bounds: { x: 300, y: 260, width: 960, height: 720 } }]);
    const plan = restorePlan(kept, new Set(["s_1"]), [AREA]);
    expect(plan.open).toEqual(kept);
  });
  test("prefs.json keeps the list, and a damaged entry reads as none", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-sw-"));
    try {
      const file = join(dir, "prefs.json");
      writePrefs(file, { ...readPrefs(file), sessionWindows: [{ session: "s_1", bounds: { x: 1, y: 2, width: 800, height: 600 } }] });
      expect(readPrefs(file).sessionWindows).toEqual([{ session: "s_1", bounds: { x: 1, y: 2, width: 800, height: 600 } }]);
      writeFileSync(file, JSON.stringify({ sessionWindows: [{ session: "s_1" }, { session: "../x", bounds: { x: 0, y: 0, width: 1, height: 1 } }, "nonsense"] }));
      expect(readPrefs(file).sessionWindows).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("a window whose display is gone opens on the first display, whole", () => {
    const b = placeOnDisplays({ x: 4000, y: 300, width: 900, height: 700 }, [AREA]);
    expect(b.x).toBeGreaterThanOrEqual(AREA.x);
    expect(b.x + b.width).toBeLessThanOrEqual(AREA.x + AREA.width);
    expect(b.width).toBe(900);
  });
  test("a window on a display that is still there keeps its place", () => {
    const second = { x: 2560, y: 0, width: 1920, height: 1080 };
    expect(placeOnDisplays({ x: 2700, y: 100, width: 900, height: 700 }, [AREA, second])).toEqual({ x: 2700, y: 100, width: 900, height: 700 });
  });
  test("the list is bounded and each session is kept once", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ session: `s_${i % 20}`, bounds: { x: 0, y: 0, width: 800, height: 600 } }));
    const read = readKept(many);
    expect(read.length).toBe(MAX_SESSION_WINDOWS);
    expect(new Set(read.map((k) => k.session)).size).toBe(read.length);
  });
});

describe("a gone session", () => {
  test("a session the engine no longer has does not open a window again, and is no longer kept", () => {
    const kept = [{ session: "s_1", bounds: MAIN }, { session: "s_gone", bounds: MAIN }];
    const plan = restorePlan(kept, new Set(["s_1"]), [AREA]);
    expect(plan.open.map((k) => k.session)).toEqual(["s_1"]);
    expect(plan.keep.map((k) => k.session)).toEqual(["s_1"]);
  });
  test("a list that could not be read is not a gone session: nothing opens yet and everything stays kept", () => {
    const kept = [{ session: "s_1", bounds: MAIN }];
    expect(restorePlan(kept, undefined, [AREA])).toEqual({ open: [], keep: kept });
  });
});

describe("cards placed in the session's window", () => {
  const win = (o: Partial<Record<"focused" | "visible" | "minimized" | "destroyed", boolean>>): WatchedWindow => ({ isDestroyed: () => o.destroyed ?? false, isFocused: () => o.focused ?? false, isVisible: () => o.visible ?? true, isMinimized: () => o.minimized ?? false });
  test("a session window in front counts as MOSS Code in front, with the main window behind or closed", () => {
    expect(mossFront(win({}), [], [win({ focused: true })])).toEqual({ exists: true, visible: true, minimized: false, focused: true });
    expect(mossFront(undefined, [], [win({ focused: true })])).toMatchObject({ exists: true, focused: true });
    expect(mossFront(win({ minimized: true }), [], [win({})])).toMatchObject({ visible: true, minimized: false, focused: false });
    // The main window alone reads as before.
    expect(mossFront(win({ minimized: true }), [])).toEqual({ exists: true, visible: true, minimized: true, focused: false });
  });
  test("the presence report names the session window as the focused one, showing its session", () => {
    const report = presenceOf({ exists: true, visible: true, minimized: false, front: true }, { kind: "session", id: "s_main" }, [{ window: "session.1", visible: true, minimized: false, showing: { kind: "session", id: "s_1" } }], "session.1");
    expect(report.windows).toEqual([
      { window: MAIN_WINDOW, focused: false, visible: true, showing: { kind: "session", id: "s_main" } },
      { window: "session.1", focused: true, visible: true, showing: { kind: "session", id: "s_1" } },
    ]);
  });
  test("the window in front is the one with the focus, else the last one that had it, else the main window", () => {
    expect(focusedWindowOf([{ name: "main", focused: false }, { name: "session.1", focused: true }], "main")).toBe("session.1");
    expect(focusedWindowOf([{ name: "main", focused: false }, { name: "session.1", focused: false }], "session.1")).toBe("session.1");
    expect(focusedWindowOf([{ name: "main", focused: false }], "session.9")).toBe(MAIN_WINDOW);
  });
  test("a press is taken from the window the card is placed in, and refused from the other", () => {
    const placed = { kind: "conversation" as const, program: "code" as const, window: "session.1" };
    expect(pressMayBeTaken({ from: "window", placed, front: true, window: "session.1" })).toBe(true);
    expect(pressMayBeTaken({ from: "window", placed, front: true, window: MAIN_WINDOW })).toBe(false);
    expect(pressMayBeTaken({ from: "window", placed, front: true })).toBe(false);
  });
  test("a click from the main window to a session window is reported before a press is judged", async () => {
    let at = "main";
    const sent: unknown[] = [];
    const r = new PresenceReporter({
      read: () => ({ exists: true, visible: true, minimized: false, front: true }),
      showing: () => null,
      others: () => [{ window: "session.1", visible: true, minimized: false, showing: { kind: "session", id: "s_1" } }],
      focusedWindow: () => at,
      send: async (report) => { sent.push(report); return "sent"; },
    });
    r.settled(true);
    await r.report();
    at = "session.1";
    await r.beforePress();
    expect(sent.length).toBe(2);
    expect((sent[1] as { windows: { window: string; focused: boolean }[] }).windows.find((w) => w.focused)?.window).toBe("session.1");
  });
});

describe("the window's title", () => {
  test("says the session's name and the app's", () => {
    expect(sessionWindowTitle("Fix the  login page", "MOSS Code")).toBe("Fix the login page — MOSS Code");
    expect(sessionWindowTitle("  ", "MOSS Code")).toBe("MOSS Code");
  });
  test("clampTo keeps a window whole inside an area", () => {
    expect(clampTo({ x: -50, y: -50, width: 300, height: 200 }, AREA)).toMatchObject({ x: 0, y: 25 });
  });
});
