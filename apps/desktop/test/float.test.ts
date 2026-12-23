// The floating picture (src/main/float/): what the side panel shows live, in one small window above the other apps. The rules (model.ts) and its
// life (controller.ts) with a fake window and engine; no window is drawn.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { FloatingPicture, FLOAT_FPS, type FloatDeps, type FloatHooks, type ToFloatPage } from "../src/main/float/controller";
import { canFloat, cleanFloatOf, firstPlace, Hand, LEAST_SIDE, MOST_SHARE, resizedAt, sizeFor, within, FIRST_AREA, type Floating } from "../src/main/float/model";
import { cleanFromPage } from "../src/main/float/clean";
import { cleanAsk } from "../src/main/session-windows";
import { WaitingSessions } from "../src/main/waiting";

const WORK = { x: 0, y: 25, width: 1440, height: 850 };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const DISPLAY = { id: 1, width: 1440, height: 900, os: "macos" as const };
const PAGE: Floating = { session: "s_1", of: { kind: "page", tab: "t_1" } };
const SCREEN: Floating = { session: "s_1", of: { kind: "screen", computer: "Studio", display: DISPLAY } };

describe("what may float", () => {
  test("a page's tab or another environment's screen, field by field; anything else is nothing", () => {
    expect(cleanFloatOf({ kind: "page", tab: "t_1", extra: 1 })).toEqual({ kind: "page", tab: "t_1" });
    expect(cleanFloatOf({ kind: "screen", computer: "Studio", display: { ...DISPLAY, scale: 2 } })).toEqual({ kind: "screen", computer: "Studio", display: DISPLAY });
    expect(cleanFloatOf({ kind: "screen", computer: "Studio", display: { id: 1, width: 0, height: 900 } })).toBeUndefined();
    expect(cleanFloatOf({ kind: "page", tab: "" })).toBeUndefined();
    expect(cleanFloatOf({ kind: "file", path: "x" })).toBeUndefined();
    expect(cleanFloatOf(null)).toBeUndefined();
  });

  test("the shell's asks: float with its session, and unfloat", () => {
    expect(cleanAsk({ op: "float", session: "s_1", of: { kind: "page", tab: "t_1" } })).toEqual({ op: "float", session: "s_1", of: { kind: "page", tab: "t_1" } });
    expect(cleanAsk({ op: "float", of: { kind: "page", tab: "t_1" } })).toBeUndefined();
    expect(cleanAsk({ op: "float", session: "s_1", of: {} })).toBeUndefined();
    expect(cleanAsk({ op: "unfloat" })).toEqual({ op: "unfloat" });
  });

  test("a system that keeps no window above the others says so", () => {
    expect(canFloat({ platform: "darwin", wayland: false })).toEqual({ can: true });
    expect(canFloat({ platform: "win32", wayland: false })).toEqual({ can: true });
    expect(canFloat({ platform: "linux", wayland: false })).toEqual({ can: true });
    expect(canFloat({ platform: "linux", wayland: true })).toMatchObject({ can: false, why: expect.stringContaining("above the others") });
  });

  test("the page's words are read field by field", () => {
    expect(cleanFromPage({ op: "hand", phase: "down", how: "size" })).toEqual({ op: "hand", phase: "down", how: "size" });
    expect(cleanFromPage({ op: "hand", phase: "sideways" })).toBeUndefined();
    expect(cleanFromPage({ op: "size", width: 1e9, height: 2 })).toBeUndefined();
    expect(cleanFromPage({ op: "navigate" })).toBeUndefined();
  });
});

describe("its size and place", () => {
  test("a wide picture and a tall one take the same room, in the picture's own shape", () => {
    const wide = sizeFor(16 / 9, FIRST_AREA, WORK), tall = sizeFor(9 / 16, FIRST_AREA, WORK);
    expect(wide.width / wide.height).toBeCloseTo(16 / 9, 1);
    expect(tall.width / tall.height).toBeCloseTo(9 / 16, 1);
    expect(Math.abs(wide.width * wide.height - tall.width * tall.height)).toBeLessThan(600);
  });

  test("never smaller than its least side, never more than its share of the display", () => {
    const least = sizeFor(2, 10, WORK);
    expect(Math.min(least.width, least.height)).toBe(LEAST_SIDE);
    const most = sizeFor(16 / 10, 1e9, WORK);
    expect(most.width).toBeLessThanOrEqual(Math.ceil(WORK.width * MOST_SHARE));
    expect(most.height).toBeLessThanOrEqual(Math.ceil(WORK.height * MOST_SHARE));
  });

  test("it opens in the bottom right corner, and another shape keeps the corner it is nearest to", () => {
    const at = firstPlace(sizeFor(16 / 10, FIRST_AREA, WORK), WORK);
    expect([at.x + at.width, at.y + at.height]).toEqual([1424, 859]);
    const tall = resizedAt(at, sizeFor(0.5, FIRST_AREA, WORK), WORK);
    expect([tall.x + tall.width, tall.y + tall.height]).toEqual([1424, 859]);
    const left = resizedAt({ x: 10, y: 40, width: 380, height: 238 }, { width: 200, height: 380 }, WORK);
    expect([left.x, left.y]).toEqual([10, 40]);
  });

  test("a place off the display comes back whole", () => {
    expect(within({ x: 1400, y: -50, width: 380, height: 238 }, WORK)).toEqual({ x: 1060, y: 25, width: 380, height: 238 });
  });

  test("a press that stays where it is is a press; one that goes further moves the window; the corner makes it larger in its shape", () => {
    const hand = new Hand(), from = { x: 500, y: 300, width: 320, height: 200 }, i = { aspect: 1.6, work: WORK };
    hand.down("move", { x: 600, y: 400 }, from);
    expect(hand.move({ x: 602, y: 401 }, i)).toBeUndefined();
    expect(hand.up()).toBe("press");
    hand.down("move", { x: 600, y: 400 }, from);
    expect(hand.move({ x: 640, y: 390 }, i)).toEqual({ x: 540, y: 290, width: 320, height: 200 });
    expect(hand.up()).toBe("moved");
    hand.down("size", { x: 820, y: 500 }, from);
    const larger = hand.move({ x: 980, y: 520 }, i)!;
    expect([larger.x, larger.y, larger.width, larger.height]).toEqual([500, 300, 480, 300]);
    // A press on the corner that doesn't move is no press on the picture.
    hand.up();
    hand.down("size", { x: 820, y: 500 }, from);
    expect(hand.up()).toBe("moved");
    expect(hand.up()).toBeUndefined();
  });
});

function rig(o: Partial<FloatDeps> = {}) {
  const calls: [string, any][] = [], told: [Floating | undefined, string | undefined][] = [], back: [Floating, string][] = [], stopped: string[] = [];
  const windows: { f: Floating; name: string; hooks: FloatHooks; sent: ToFloatPage[]; shown: { width: number; height: number }[]; gone: boolean }[] = [];
  const waiting = new Set<string>();
  let n = 0;
  const p = new FloatingPicture({
    makeWindow: (f, name, hooks) => {
      const w = { f, name, hooks, sent: [] as ToFloatPage[], shown: [] as { width: number; height: number }[], gone: false };
      windows.push(w);
      return { send: (m) => void w.sent.push(m), show: (s) => void w.shown.push(s), destroy: () => { w.gone = true; hooks.closed(); } };
    },
    request: async (method, params) => { calls.push([method, params]); return method === "browser.view.open" ? { stream: `v_${++n}` } : { ok: true }; },
    screens: { watch: async (computer, display) => ({ ok: true, session: "sr_1", viewer: "tok", window: 2, only: { ...DISPLAY, id: display }, computer }) as never, stop: async (s) => void stopped.push(s) },
    tab: (id) => (id.startsWith("t_") ? { title: "Shop", viewport: { width: 1200, height: 800 } } : undefined),
    waits: (s) => waiting.has(s),
    back: (f, to) => void back.push([f, to]),
    told: (now, problem) => void told.push([now, problem]),
    ...o,
  });
  const frame = (stream: string, width = 1200, height = 800) => p.frame({ stream, format: "jpeg", width, height, data: "/9g=" });
  const pictures = (i = 0) => windows[i]!.sent.filter((m) => m.type === "picture").map((m) => (m as { seq: number }).seq);
  return { p, calls, told, back, stopped, windows, waiting, frame, pictures };
}

describe("its life", () => {
  test("a page's pictures are only watched; the window shows with the first one, in its shape", async () => {
    const r = rig();
    r.p.open(PAGE);
    expect(r.told).toEqual([[PAGE, undefined]]);
    await tick();
    expect(r.calls).toEqual([["browser.view.open", { tab: "t_1", viewport: { width: 1200, height: 800 }, maxFps: FLOAT_FPS, watch: true }]]);
    expect(r.windows[0]!.shown).toEqual([]);
    r.windows[0]!.hooks.said({ op: "ready" });
    r.frame("v_1");
    expect(r.windows[0]!.shown).toEqual([{ width: 1200, height: 800 }]);
    expect(r.windows[0]!.name).toBe("Shop");
    r.p.close();
  });

  test("the first picture may come before the answer that names its stream", async () => {
    let answer!: (v: unknown) => void;
    const r = rig({ request: () => new Promise((ok) => { answer = ok; }) });
    r.p.open(PAGE);
    r.windows[0]!.hooks.said({ op: "ready" });
    r.frame("v_9");
    expect(r.pictures()).toEqual([]);
    answer({ stream: "v_9" });
    await tick();
    expect(r.pictures()).toEqual([1]);
    r.p.close();
  });

  test("one picture is on its way at a time, and the newest is the next", async () => {
    const r = rig();
    r.p.open(PAGE);
    await tick();
    r.windows[0]!.hooks.said({ op: "ready" });
    for (let i = 0; i < 4; i++) r.frame("v_1");
    expect(r.pictures()).toEqual([1]);
    r.windows[0]!.hooks.said({ op: "drawn", seq: 1 });
    expect(r.pictures()).toEqual([1, 4]);
    r.p.close();
  });

  test("hidden or covered, its pictures stop coming; seen again, they come again", async () => {
    const r = rig();
    r.p.open(PAGE);
    await tick();
    const { said } = r.windows[0]!.hooks;
    said({ op: "ready" });
    r.frame("v_1");
    said({ op: "seen", on: false });
    expect(r.calls.at(-1)).toEqual(["browser.view.close", { stream: "v_1" }]);
    r.frame("v_1");
    expect(r.pictures()).toEqual([1]);
    said({ op: "seen", on: true });
    await tick();
    expect(r.calls.at(-1)![0]).toBe("browser.view.open");
    r.p.close();
  });

  test("one at a time: another takes its place, and the cross ends it", async () => {
    const r = rig();
    r.p.open(PAGE);
    await tick();
    r.p.open({ session: "s_2", of: { kind: "page", tab: "t_2" } });
    await tick();
    expect(r.windows.map((w) => w.gone)).toEqual([true, false]);
    expect(r.calls.some(([m, p]) => m === "browser.view.close" && p.stream === "v_1")).toBe(true);
    r.windows[1]!.hooks.said({ op: "close" });
    expect(r.windows[1]!.gone).toBe(true);
    expect(r.p.now).toBeUndefined();
    expect(r.told.at(-1)).toEqual([undefined, undefined]);
  });

  test("it goes away with what it shows: the tab, the session, the pages' program, the engine, the screen", async () => {
    const ends: [Floating, (p: FloatingPicture) => void][] = [
      [PAGE, (p) => p.tabClosed("t_1")], [PAGE, (p) => p.sessionRemoved("s_1")], [PAGE, (p) => p.lost("pages")], [PAGE, (p) => p.lost("engine")], [SCREEN, (p) => p.lost("engine")],
    ];
    for (const [f, end] of ends) {
      const r = rig();
      r.p.open(f);
      await tick();
      end(r.p);
      expect([r.windows[0]!.gone, r.p.now]).toEqual([true, undefined]);
    }
    const r = rig();
    r.p.open(SCREEN);
    r.p.tabClosed("t_1");
    r.p.lost("pages");
    expect(r.p.now).toEqual(SCREEN);
    r.windows[0]!.hooks.said({ op: "size", width: 1440, height: 900 });
    r.windows[0]!.hooks.said({ op: "ended" });
    expect([r.windows[0]!.gone, r.told.at(-1)]).toEqual([true, [undefined, undefined]]);
  });

  test("what gives no picture opens no window: the panel says why", async () => {
    const gone = rig();
    gone.p.open({ session: "s_1", of: { kind: "page", tab: "x" } });
    expect([gone.windows.length, gone.told]).toEqual([0, [[undefined, "This page isn't open any more."]]]);
    const refused = rig({ request: async () => { throw new Error("The browser is starting."); } });
    refused.p.open(PAGE);
    await tick();
    expect(refused.told.at(-1)).toEqual([undefined, "The page couldn't be shown. The browser is starting."]);
    const silent = rig({ firstPictureMs: 5 });
    silent.p.open(PAGE);
    await tick(20);
    expect([silent.windows[0]!.shown, silent.told.at(-1)]).toEqual([[], [undefined, "The page gave no picture."]]);
  });

  test("a press leads back to the panel's tab and it goes; the dot leads to the session and it stays", async () => {
    const r = rig();
    r.p.open(PAGE);
    r.windows[0]!.hooks.said({ op: "ready" });
    expect(r.windows[0]!.sent).toEqual([{ type: "waiting", on: false }]);
    r.waiting.add("s_1");
    r.p.sessionChanged("s_1");
    r.p.sessionChanged("s_2");
    expect(r.windows[0]!.sent.slice(1)).toEqual([{ type: "waiting", on: true }]);
    r.windows[0]!.hooks.said({ op: "waiting" });
    expect([r.back, r.windows[0]!.gone]).toEqual([[[PAGE, "session"]], false]);
    r.windows[0]!.hooks.pressed();
    expect([r.back.at(-1), r.windows[0]!.gone]).toEqual([[PAGE, "panel"], true]);
  });

  test("a screen is watched by the window's own page, that screen alone and once, and its session ends with the window", async () => {
    const r = rig();
    expect(await r.p.watch()).toMatchObject({ ok: false });
    r.p.open(SCREEN);
    r.windows[0]!.hooks.said({ op: "ready" });
    expect(r.windows[0]!.sent.at(-1)).toEqual({ type: "screen", computer: "Studio", display: DISPLAY });
    expect(await r.p.watch()).toMatchObject({ ok: true, session: "sr_1", only: { id: 1 } });
    expect(await r.p.watch()).toMatchObject({ ok: false });
    expect([r.p.holds("sr_1"), r.p.holds("sr_2")]).toEqual([true, false]);
    r.p.close();
    expect(r.stopped).toEqual(["sr_1"]);
  });

  test("a screen's session that begins after the window went is ended", async () => {
    let answer!: (v: unknown) => void;
    const stopped: string[] = [];
    const r = rig({ screens: { watch: () => new Promise((ok) => { answer = ok as never; }), stop: async (s) => void stopped.push(s) } });
    r.p.open(SCREEN);
    const w = r.p.watch();
    r.p.close();
    answer({ ok: true, session: "sr_7" });
    expect(await w).toMatchObject({ ok: false });
    expect(stopped).toEqual(["sr_7"]);
  });
});

describe("its amber dot", () => {
  test("follows the app's one list of who waits: on with its session's card or question, off with the answer, and nothing for another session's", () => {
    let p: FloatingPicture | undefined;
    const list = new WaitingSessions((id) => p?.sessionChanged(id));
    const r = rig({ waits: (id) => list.waits(id) });
    p = r.p;
    const view = (id: string, cards: number, questions = 0) => ({ id, kind: "coding" as const, title: id, updatedAt: 1, needsYou: { cards, questions } });
    list.list([view("s_1", 0), view("s_2", 0)]);
    p.open(PAGE);
    const w = r.windows[0]!;
    w.hooks.said({ op: "ready" });
    const dots = () => w.sent.filter((m) => m.type === "waiting").map((m) => (m as { on: boolean }).on);
    expect(dots()).toEqual([false]);
    list.hear(view("s_1", 1));
    list.hear(view("s_1", 1, 1));
    list.hear(view("s_2", 1));
    expect(dots()).toEqual([false, true]);
    list.hear(view("s_1", 0));
    expect(dots()).toEqual([false, true, false]);
  });

  test("the app's main process ties the two together, and keeps no second list", () => {
    const main = readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8");
    const wires = [
      "const waiting = new WaitingSessions((id) => floatNow?.sessionChanged(id));",
      "waits: (session) => waiting.waits(session),",
      "if (waiting.list(sessions)) tellBell();",
      "if (waiting.hear(row)) tellBell();",
      "if (waiting.gone(id)) tellBell();\n        floatNow?.sessionRemoved(id);",
    ];
    expect(wires.filter((w) => !main.includes(w))).toEqual([]);
  });
});
