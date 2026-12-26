// Who works with the whole screen here now (approvals/screen-use.ts): when the apps hear that it was taken and let go.
import { describe, expect, test } from "bun:test";
import { APP_ACCESS_FOREGROUND, BOT_FACE_COLORS, ScreenUseChangedEvent, type ScreenUse } from "@waifucave/moss-protocol";
import { AccessQuestion, AppAccess } from "../../src/approvals/app-access";
import { AsideQuestion, asideAnswer, ScreenUseList, StoppedNotice, whoOnScreen } from "../../src/approvals/screen-use";

const ALPHA: Omit<ScreenUse, "since"> = { session: "alpha:main", kind: "bots", bot: "alpha", name: "Alpha" };
const CODE: Omit<ScreenUse, "since"> = { session: "s_code", kind: "sessions", name: "The invitation" };
function world(o: { idleMs?: number; roomMs?: number; small?: boolean } = {}) {
  const told: { list: ScreenUse[]; small: boolean }[] = [];
  let small = o.small ?? true, now = 0;
  const use = new ScreenUseList({ now: () => ++now, small: () => small, changed: (now) => { told.push(now); }, idleMs: o.idleMs ?? 20, roomMs: o.roomMs ?? 0 });
  return { use, told, names: () => use.now().list.map((u) => u.name), turn: (on: boolean) => { small = on; use.told(); } };
}

describe("who works with the screen", () => {
  test("the first use says whose it is, and the ones after it say nothing new", async () => {
    const w = world();
    await w.use.used("alpha:main", ALPHA);
    await w.use.used("alpha:main", ALPHA);
    expect(w.told).toEqual([{ list: [{ ...ALPHA, since: 1 }], small: true }]);
    expect(ScreenUseChangedEvent.safeParse({ type: "computers_screen_use_changed", ts: 1, ...w.told[0]! }).success).toBe(true);
  });

  test("the first use waits until the window can be small, later ones and those with the switch off don't", async () => {
    const waited = async (use: ScreenUseList) => { const from = performance.now(); await use.used("s_code", CODE); return performance.now() - from; };
    const on = world({ roomMs: 80 }), off = world({ roomMs: 80, small: false });
    expect(await waited(on.use)).toBeGreaterThan(70);
    expect(await waited(on.use)).toBeLessThan(50);
    expect(await waited(off.use)).toBeLessThan(50);
  });

  test("between two calls it stays; without another it is let go by itself", async () => {
    const w = world({ idleMs: 60 });
    await w.use.used("s_code", CODE);
    w.use.callOver("s_code");
    await w.use.used("s_code", CODE);
    await Bun.sleep(120);
    expect(w.names()).toEqual(["The invitation"]);
    w.use.callOver("s_code");
    await Bun.sleep(120);
    expect([w.names(), w.told.at(-1)?.list]).toEqual([[], []]);
  });

  test("after a pause in the same turn it is the same use; the next turn's is a new one", async () => {
    const w = world({ idleMs: 10 });
    const since = async () => { await w.use.used("s_code", CODE); return w.use.now().list[0]?.since; };
    expect(await since()).toBe(1);
    w.use.callOver("s_code");
    await Bun.sleep(60);
    expect([w.names(), await since()]).toEqual([[], 1]);
    w.use.ended("s_code");
    expect(await since()).not.toBe(1);
  });

  test("the end of the turn lets it go at once, each its own", async () => {
    const w = world();
    await w.use.used("alpha:main", ALPHA);
    await w.use.used("s_code", CODE);
    w.use.ended("alpha:main");
    expect(w.names()).toEqual(["The invitation"]);
    w.use.gone(["s_code"]);
    expect(w.names()).toEqual([]);
  });

  test("the person's switch reaches the apps while the screen is in use", async () => {
    const w = world();
    await w.use.used("s_code", CODE);
    w.turn(false);
    expect(w.told.at(-1)).toEqual({ list: [{ ...CODE, since: 1 }], small: false });
  });
});

describe("the sign that names who works with the screen", () => {
  test("a coding session is MOSS, in blue", () => { expect(whoOnScreen()).toEqual({ name: "MOSS", color: "#1767D2" }); });

  test("a bot is named in its own colour: the one it was given, one the person picked, and the one its name gives", () => {
    expect(whoOnScreen({ name: "Maple", face: { color: "ember" } })).toEqual({ name: "Maple", color: "#D15F0C" });
    expect(whoOnScreen({ name: "Fig", face: { color: "#33aa77" } })).toEqual({ name: "Fig", color: "#33aa77" });
    expect(whoOnScreen({ name: "Alpha" }).color).toMatch(/^#[0-9A-F]{6}$/);
  });

  test("a black bot is white in dark", () => { expect(whoOnScreen({ name: "Juniper", face: { color: "ink" } })).toEqual({ name: "Juniper", color: "#141414", darkColor: "#FAFAFA" }); });

  test("every colour a bot can have by name has its own", () => {
    const all = BOT_FACE_COLORS.map((color) => whoOnScreen({ name: "Alpha", face: { color } }).color);
    expect(new Set(all).size).toBe(BOT_FACE_COLORS.length);
  });

  test("the person's Stop on it is read as OpenSky says it", () => {
    expect(StoppedNotice.safeParse({ version: 1, kind: "stopped", session: "s_code" }).success).toBe(true);
    expect(StoppedNotice.safeParse({ version: 1, kind: "stopped" }).success).toBe(false);
  });
});

// With the screen's lock (screen-lock.ts): the answer first, then whether the screen can be used, and only then room is made.
test("a locked screen refuses the act and the window keeps its size; unlocked, the display is ready before the window goes small", async () => {
  const w = world({ roomMs: 40 }), order: string[] = [];
  let locked = true;
  const access = new AppAccess({
    store: { load: () => [], save: () => {} }, broker: () => undefined, computer: () => "Studio", now: () => 1, standing: () => [APP_ACCESS_FOREGROUND],
    ready: async () => { order.push("looked at the screen"); return locked ? "The screen is locked." : undefined; },
    acted: async () => { await w.use.used("s_code", CODE); order.push("small"); },
  });
  access.set(APP_ACCESS_FOREGROUND, "always");
  const ask = () => access.ask(AccessQuestion.parse({ version: 1, kind: "foreground", id: APP_ACCESS_FOREGROUND, name: "your mouse and keyboard", system: "mac", action: "click", session: "s_code" }), { session: "s_code", waits: true });
  expect(await ask()).toEqual({ refused: "The screen is locked." });
  expect([order, w.told]).toEqual([["looked at the screen"], []]);
  locked = false;
  expect(await ask()).toBe("accept");
  expect(order).toEqual(["looked at the screen", "looked at the screen", "small"]);
  expect(w.names()).toEqual(["The invitation"]);
});

describe("the small window, when OpenSky asks about it", () => {
  const ask = (answer: unknown, seen: unknown[] = []) => async (method: string, params: unknown) => { seen.push([method, params]); if (answer instanceof Error) throw answer; return answer; };
  const question = (points?: [number, number][]) => AsideQuestion.parse({ version: 1, kind: "aside", id: "foreground", name: "your mouse and keyboard", system: "mac", action: "click", session: "s_code", ...(points === undefined ? {} : { points }) });

  test("each app is asked with the points, and the one whose window is small says its number", async () => {
    const seen: unknown[] = [];
    expect(await asideAnswer(question([[500, 400]]), [ask(new Error("an older app")), ask({ small: false }, seen), ask({ small: true, window: 4711 }, seen)])).toEqual({ accept: { window: 4711 } });
    expect(seen).toEqual([["app.window.aside", { points: [[500, 400]] }], ["app.window.aside", { points: [[500, 400]] }]]);
  });

  test("small without a number (Windows, X11) is a plain yes, and no small window a no", async () => {
    expect(await asideAnswer(question(), [ask({ small: true })])).toEqual({ accept: {} });
    expect(await asideAnswer(question(), [ask({ small: false }), ask("nothing I know")])).toBe("decline");
    expect(await asideAnswer(question(), [])).toBe("decline");
  });
});
