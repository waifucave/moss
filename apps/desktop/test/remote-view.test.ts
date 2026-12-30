// The window half of the browser while the host runs the pages (lane HS): MOSS Code's panel shows a host's tab from the
// engine's pictures and sends the person's own input, and nothing else, as `browser.view.input`.
import { expect, test } from "bun:test";
import type { TabView } from "@waifucave/moss-protocol";
import { PRESS_SPAN_MS, RealInput, tabInputOf, REAL_INPUT_WINDOW_MS } from "../src/main/browser/remote-input";
import { pictureFit, pictureOffset } from "../src/main/browser/picture-offset";
import { RemoteViews, type RemoteViewport } from "../src/main/browser/remote-view";
import type { ViewportInput } from "../src/main/browser/viewport";

function tab(id: string, owner: TabView["owner"], view?: string): TabView {
  return { id, computer: "c", owner, partition: "p", url: "https://example.test/", title: "", place: view !== undefined ? "shown" : "headless", viewport: { width: 800, height: 600 }, loading: false, heldByUser: false, ...(view !== undefined ? { view } : {}) };
}

function harness(clipboard = "", took?: (events: unknown[]) => Promise<void>) {
  let now = 1_000;
  const calls: { method: string; params: unknown }[] = [], logs: string[] = [];
  const vps: (RemoteViewport & { drawn: number; destroyed: boolean; loading: boolean[]; send(ev: ViewportInput, focused?: boolean): void })[] = [];
  const views = new RemoteViews({
    settleMs: 0,
    log: (l) => { logs.push(l); },
    clipboardText: async () => clipboard,
    request: async (method, params) => { calls.push({ method, params }); if (method === "browser.view.input") await took?.((params as { events: unknown[] }).events); return method === "browser.view.open" ? { stream: `s${calls.length}` } : { ok: true }; },
    makeViewport: () => {
      let fn: ((ev: ViewportInput, focused: boolean) => void) | undefined;
      const vp = { real: new RealInput(() => now), drawn: 0, destroyed: false, loading: [] as boolean[], setLoading: (on: boolean) => { vp.loading.push(on); }, take: [] as boolean[], setTake: (on: boolean) => { vp.take.push(on); }, place: () => undefined, draw: () => { vp.drawn++; }, onInput: (f: typeof fn) => { fn = f; }, destroy: () => { vp.destroyed = true; }, send: (ev: ViewportInput, focused = false) => fn?.(ev, focused) };
      vps.push(vp as never);
      return vp as never;
    },
  });
  return { views, calls, logs, vps, advance: (ms: number) => { now += ms; } };
}
const target = { windowId: 1, bounds: { x: 10, y: 20, width: 640, height: 480 } };
const settle = () => new Promise((r) => setTimeout(r, 0));

test("a session's tab shown in the panel's view opens a view stream at the panel's size and draws its pictures", async () => {
  const h = harness();
  h.views.enable(true);
  h.views.setTarget("browser", target);
  h.views.tabChanged(tab("t1", { kind: "session", session: "s_1" } as TabView["owner"], "browser"));
  await settle();
  expect(h.calls[0]).toEqual({ method: "browser.view.open", params: { tab: "t1", viewport: { width: 640, height: 480 } } });
  h.views.frame({ stream: "s1", format: "jpeg", width: 640, height: 480, data: "AAAA" });
  h.views.frame({ stream: "other", format: "jpeg", width: 1, height: 1, data: "AAAA" });
  expect(h.vps[0]!.drawn).toBe(1);
  // The tab moves away: the view closes its stream.
  h.views.tabChanged(tab("t1", { kind: "session", session: "s_1" } as TabView["owner"]));
  expect(h.vps[0]!.destroyed).toBe(true);
  expect(h.calls.at(-1)).toEqual({ method: "browser.view.close", params: { stream: "s1" } });
});

test("in a window with larger or smaller text the page is asked for at the panel's own size, not at its points", async () => {
  for (const [scale, viewport] of [[1.125, { width: 569, height: 427 }], [0.9, { width: 711, height: 533 }]] as const) {
    const h = harness();
    h.views.enable(true);
    h.views.setTarget("browser", { ...target, scale });
    h.views.tabChanged(tab("t1", { kind: "user" }, "browser"));
    await settle();
    expect(h.calls[0]).toEqual({ method: "browser.view.open", params: { tab: "t1", viewport } });
  }
});

test("a picture that comes before the answer that names its stream is drawn once the answer is in (a page at rest sends no other)", async () => {
  const h = harness();
  h.views.enable(true);
  h.views.setTarget("browser", target);
  h.views.tabChanged(tab("t1", { kind: "user" }, "browser"));
  // The engine gives the tab's newest picture as it opens the view, ahead of its answer.
  h.views.frame({ stream: "s1", format: "jpeg", width: 640, height: 480, data: "AAAA" });
  h.views.frame({ stream: "someone-else", format: "jpeg", width: 1, height: 1, data: "AAAA" });
  expect(h.vps[0]!.drawn).toBe(0);
  await settle();
  expect(h.vps[0]!.drawn).toBe(1);
  // With no view opening, a picture of a stream no view has is dropped, as before.
  h.views.frame({ stream: "s9", format: "jpeg", width: 640, height: 480, data: "AAAA" });
  expect(h.vps[0]!.drawn).toBe(1);
});

test("the panel asks for whatever tab is placed in its view (the engine's rule decides), and nothing while the window runs its own pages", async () => {
  const h = harness();
  h.views.setTarget("browser", target);
  h.views.tabChanged(tab("t1", { kind: "user" }, "browser"));
  expect(h.calls).toEqual([]);
  h.views.enable(true);
  h.views.tabChanged(tab("t2", { kind: "bot", bot: "b_1" } as TabView["owner"], "panel-2"));
  h.views.setTarget("panel-2", target);
  await settle();
  expect(h.calls.map((c) => (c.params as { tab: string }).tab)).toEqual(["t1", "t2"]);
});

test("the person's input goes out only after a real press in the panel's own frame; a forged one never does", async () => {
  const h = harness();
  h.views.enable(true);
  h.views.setTarget("browser", target);
  h.views.tabChanged(tab("t1", { kind: "user" }, "browser"));
  await settle();
  const vp = h.vps[0]!;
  const down: ViewportInput = { type: "mouseDown", x: 5, y: 6, button: "left", clickCount: 1 };
  // A page's word with no press the main process saw: refused.
  vp.send(down);
  expect(h.calls.filter((c) => c.method === "browser.view.input")).toEqual([]);
  // A real press in its frame: that one down goes, then its moves and release.
  vp.real.saw("down");
  vp.send(down);
  vp.send({ type: "mouseMove", x: 7, y: 8 });
  vp.send(down);
  await settle();
  const sent = h.calls.filter((c) => c.method === "browser.view.input").flatMap((c) => (c.params as { events: unknown[] }).events);
  expect(sent).toEqual([{ kind: "mouse", type: "down", x: 5, y: 6, button: "left", clicks: 1 }, { kind: "mouse", type: "move", x: 7, y: 8 }]);
  // A real key long ago doesn't stand for a key now.
  vp.real.saw("key");
  h.advance(REAL_INPUT_WINDOW_MS + 1);
  vp.send({ type: "keyDown", keyCode: "A" }, true);
  expect(h.calls.filter((c) => c.method === "browser.view.input").length).toBe(2);
});

test("a press reported late goes by its own clock once, and an old press stays expired", async () => {
  const h = harness();
  h.views.enable(true);
  h.views.setTarget("browser", target);
  h.views.tabChanged(tab("t1", { kind: "user" }, "browser"));
  await settle();
  const vp = h.vps[0]!;
  const down: ViewportInput = { type: "mouseDown", x: 8, y: 9, button: "left", pressedAt: 1_000 };
  vp.real.saw("down");
  h.advance(REAL_INPUT_WINDOW_MS + 340);
  vp.send(down);
  vp.send(down);
  vp.real.saw("down");
  h.advance(PRESS_SPAN_MS + 1);
  vp.send({ ...down, pressedAt: 2_340 });
  await settle();
  expect(h.calls.filter((c) => c.method === "browser.view.input").map((c) => c.params)).toEqual([
    { stream: "s1", events: [{ kind: "mouse", type: "down", button: "left", x: 8, y: 9 }] },
  ]);
});

test("the log says of a refused press whether there was none, or how late the page reported it", async () => {
  const h = harness();
  h.views.enable(true);
  h.views.setTarget("browser", target);
  h.views.tabChanged(tab("t1", { kind: "user" }, "browser"));
  await settle();
  const vp = h.vps[0]!, down: ViewportInput = { type: "mouseDown", x: 5, y: 6, button: "left", clickCount: 1 };
  vp.send(down);
  vp.real.saw("down");
  h.advance(REAL_INPUT_WINDOW_MS + 340);
  vp.send(down);
  expect(h.logs.filter((l) => l.includes("refused"))).toEqual([
    "browser: input to the host's tab t1 refused (mouse: no real press in the panel)",
    "browser: input to the host's tab t1 refused (mouse: reported 1340 ms after the real one)",
  ]);
  expect(h.calls.filter((c) => c.method === "browser.view.input")).toEqual([]);
});

test("the viewport's events as the protocol's: mouse, wheel, keys and text; the edit commands stay local", () => {
  expect(tabInputOf({ type: "mouseWheel", x: 1, y: 2, deltaX: 0, deltaY: -40 })).toEqual({ kind: "wheel", x: 1, y: 2, dx: 0, dy: -40 });
  expect(tabInputOf({ type: "keyDown", keyCode: "Enter", modifiers: ["shift"] })).toEqual({ kind: "key", type: "down", key: "Enter", modifiers: ["shift"] });
  expect(tabInputOf({ kind: "ime-commit", text: "日本" })).toEqual({ kind: "ime", text: "日本" });
  expect(tabInputOf({ kind: "paste" })).toBeUndefined();
  expect(tabInputOf({ kind: "edit", cmd: "copy" })).toBeUndefined();
});

test("the engine's stream commands are taken field by field; anything else is the protocol schema's to judge", async () => {
  const { streamCommandOf } = await import("../src/main/browser/stream-command");
  expect(streamCommandOf({ id: "t1", command: { kind: "stream", stream: "frames-1", on: true, codecs: ["jpeg"] } })).toEqual({ id: "t1", command: { kind: "stream", stream: "frames-1", on: true, codecs: ["jpeg"] } });
  expect(streamCommandOf({ id: "t1", command: { kind: "stream-control", stream: "s", keyframe: true } })).toEqual({ id: "t1", command: { kind: "stream-control", stream: "s", keyframe: true } });
  for (const bad of [{ id: "t1", command: { kind: "stream", stream: "s", on: "yes" } }, { id: "t1", command: { kind: "stream", stream: "s", on: true, codecs: ["gif"] } }, { id: "", command: { kind: "stream", stream: "s", on: false } }, { id: "t1", command: { kind: "navigate", url: "x" } }]) expect(streamCommandOf(bad)).toBeUndefined();
});

test("a tab re-placed several times in a moment is opened once, at the place it settles on", async () => {
  const calls: string[] = [];
  const views = new RemoteViews({
    settleMs: 30,
    request: async (method) => { calls.push(method); return method === "browser.view.open" ? { stream: "s1" } : { ok: true }; },
    makeViewport: () => ({ real: new RealInput(), place: () => undefined, draw: () => undefined, onInput: () => undefined, destroy: () => undefined }) as never,
  });
  views.enable(true);
  views.setTarget("browser", target);
  const t = tab("t1", { kind: "user" }, "browser");
  views.tabChanged(t);
  views.tabChanged({ ...t, place: "headless", view: undefined } as TabView);
  views.tabChanged(t);
  await new Promise((r) => setTimeout(r, 80));
  expect(calls).toEqual(["browser.view.open"]);
  views.dispose();
});

test("the panel's view shows a loading bar while the tab loads, and not once it has", async () => {
  const h = harness();
  h.views.enable(true);
  h.views.setTarget("browser", target);
  const owner = { kind: "session", session: "s_1" } as TabView["owner"];
  // The tab is still loading when its view opens: the bar is on from the start.
  h.views.tabChanged({ ...tab("t1", owner, "browser"), loading: true });
  await settle();
  expect(h.vps).toHaveLength(1);
  expect(h.vps[0]!.loading).toEqual([true]);
  // Loading ends: the bar goes. Loading starts again (a new page): it comes back.
  h.views.tabChanged({ ...tab("t1", owner, "browser"), loading: false });
  h.views.tabChanged({ ...tab("t1", owner, "browser"), loading: true });
  h.views.tabChanged({ ...tab("t1", owner, "browser"), loading: false });
  expect(h.vps[0]!.loading).toEqual([true, false, true, false]);
  // Another tab's loading is not this view's.
  h.views.tabChanged({ ...tab("other", owner), loading: true });
  expect(h.vps[0]!.loading).toEqual([true, false, true, false]);
});

test("a panel press lands on the centred picture, including after a resize", () => {
  expect(pictureOffset(1281, 800)).toBe(240);
  expect(pictureOffset(820, 600)).toBe(110);
  expect(pictureOffset(802, 800)).toBe(0);
  expect(pictureOffset(600, 800)).toBe(0);
});

test("a page of another environment is shown whoever runs this computer's pages, whole in the panel", async () => {
  const h = harness();
  h.views.setTarget("browser", target);
  h.views.tabChanged(tab("t1", { kind: "session", session: "s_1" } as TabView["owner"], "browser"));
  await settle();
  expect(h.calls).toEqual([]);
  h.views.tabChanged({ ...tab("away_1", { kind: "session", session: "s_1" } as TabView["owner"], "browser") });
  h.views.tabClosed("t1");
  await settle();
  expect(h.calls[0]).toEqual({ method: "browser.view.open", params: { tab: "away_1", viewport: { width: 640, height: 480 } } });
});

test("such a page fits into the panel whole, centred, and never grows past its own size", () => {
  expect(pictureFit({ w: 460, h: 700 }, { w: 1280, h: 800 })).toEqual({ w: 460, h: 288, left: 0, top: 206 });
  expect(pictureFit({ w: 1600, h: 900 }, { w: 1280, h: 800 })).toEqual({ w: 1280, h: 800, left: 160, top: 50 });
  expect(pictureFit({ w: 0, h: 0 }, { w: 1280, h: 800 })).toEqual({ w: 1, h: 1, left: 0, top: 0 });
});

test("the person's paste into such a page goes there as their own text, in pieces that never cut a character; without a real key, or into this computer's own pages, nothing goes", async () => {
  const h = harness("a".repeat(599) + "\u{1F600}b");
  h.views.enable(true);
  h.views.setTarget("browser", target);
  h.views.tabChanged(tab("away_1", { kind: "session", session: "s_1" } as TabView["owner"], "browser"));
  await settle();
  const texts = () => h.calls.filter((c) => c.method === "browser.view.input").flatMap((c) => (c.params as { events: { kind: string; text: string }[] }).events.map((e) => [e.kind, e.text]));
  h.vps[0]!.send({ kind: "paste" }, true);
  await settle();
  expect(texts()).toEqual([]);
  h.vps[0]!.real.saw("key");
  h.vps[0]!.send({ kind: "paste" }, true);
  await settle();
  expect(texts()).toEqual([["ime", "a".repeat(599)], ["ime", "\u{1F600}b"]]);
  h.views.tabClosed("away_1");
  h.views.tabChanged(tab("t1", { kind: "session", session: "s_1" } as TabView["owner"], "browser"));
  await settle();
  h.vps[1]!.real.saw("key");
  h.vps[1]!.send({ kind: "paste" }, true);
  await settle();
  expect(texts()).toHaveLength(2);
});

test("what is typed while the engine is still busy with the press before it goes after it, together and in order: one call at a time", async () => {
  // An engine that takes two calls up at once and is done with the first one last, as it may be while a press takes a tab over.
  const typed: string[] = [];
  let calls = 0, busy = 0, most = 0;
  const h = harness("", async (events) => {
    most = Math.max(most, ++busy);
    await new Promise((r) => setTimeout(r, calls++ === 0 ? 30 : 1));
    for (const e of events as { kind: string; type?: string; key?: string }[]) if (e.kind === "key" && e.type === "char") typed.push(e.key!);
    busy--;
  });
  h.views.enable(true);
  h.views.setTarget("browser", target);
  h.views.tabChanged(tab("t1", { kind: "session", session: "s_1" } as TabView["owner"], "browser"));
  await settle();
  const vp = h.vps[0]!;
  vp.real.saw("down");
  vp.send({ type: "mouseDown", x: 5, y: 5, button: "left", clickCount: 1 } as ViewportInput);
  for (const key of "typedfromhere") {
    vp.real.saw("key");
    vp.send({ type: "keyDown", keyCode: key } as ViewportInput);
    vp.send({ type: "char", keyCode: key } as ViewportInput);
    if (key === "f") await settle();
  }
  for (let i = 0; i < 100 && typed.length < 13; i++) await new Promise((r) => setTimeout(r, 5));
  expect([typed.join(""), most]).toEqual(["typedfromhere", 1]);
  // A pointer moving on while a call is out needs its last place alone.
  const before = h.calls.length;
  for (let x = 1; x <= 50; x++) vp.send({ type: "mouseMove", x, y: 5 } as ViewportInput);
  await new Promise((r) => setTimeout(r, 20));
  const moves = h.calls.slice(before).flatMap((c) => (c.params as { events: { x: number }[] }).events.map((e) => e.x));
  expect(moves).toEqual([1, 50]);
});

test("a page of another environment has Take over until the person has it; their press on it, or their key, takes it over and says nothing to the page", async () => {
  const h = harness();
  h.views.setTarget("browser", target);
  const away = tab("away_1", { kind: "session", session: "s_1" } as TabView["owner"], "browser");
  h.views.tabChanged(away);
  await settle();
  const vp = h.vps[0]! as unknown as { take: boolean[]; real: RealInput; send(ev: ViewportInput, focused?: boolean): void };
  expect(vp.take).toEqual([true]);
  const sent = () => h.calls.filter((c) => c.method === "browser.view.input").map((c) => (c.params as { events: unknown }).events);
  // A page that says so by itself takes nothing.
  vp.send({ kind: "take", by: "press" });
  await settle();
  expect(sent()).toEqual([]);
  vp.real.saw("down");
  vp.send({ kind: "take", by: "press" });
  await settle();
  vp.real.saw("key");
  vp.send({ kind: "take", by: "key" }, true);
  await settle();
  expect(sent()).toEqual([[{ kind: "ime", text: "" }], [{ kind: "ime", text: "" }]]);
  h.views.tabChanged({ ...away, heldByUser: true } as TabView);
  expect(vp.take).toEqual([true, false]);
  vp.real.saw("down");
  vp.send({ kind: "take", by: "press" });
  await settle();
  expect(sent()).toHaveLength(2);
  // One of this environment's own is taken by using it.
  h.views.enable(true);
  h.views.tabChanged({ ...away, view: undefined, place: "headless" } as TabView);
  h.views.tabChanged(tab("t1", { kind: "user" }, "browser"));
  await settle();
  expect((h.vps.at(-1)! as unknown as { take: boolean[] }).take).toEqual([false]);
});
