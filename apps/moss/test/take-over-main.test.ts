// MOSS's main process half of taking a bot's browser tab over (the owner's ruling of 2026-12-10), over a fake engine and a fake
// press record: which tab a picture is, that only the person's own press takes it, that the input goes to the engine's view of the
// tab in order, that Give back and leaving the panel release it, and that a take main refuses is told to the window.
import { describe, expect, test } from "bun:test";
import { MossEngine, MOSS_EVENT_AREAS } from "../src/main/engine";
import { SealedFrames } from "../src/main/sealed";
import { BotTabTakeOver, BROWSER_PUBLISHER, VIEW_MAX_FPS, VIEW_SIZE, type TabEvent, type TabLite } from "../src/main/take-over";

const tab = (id: string, over: Partial<TabLite> = {}): TabLite => ({ id, owner: { kind: "bot", bot: "juniper" }, title: "Cart", heldByUser: false, ...over });
const down = { kind: "mouse", type: "down", x: 10, y: 20, button: "left", clicks: 1 } as const;
const move = { kind: "mouse", type: "move", x: 11, y: 21 } as const;
const wheel = { kind: "wheel", x: 11, y: 21, dx: 0, dy: -40 } as const;
const settle = () => new Promise((r) => setTimeout(r, 5));

function world(tabs: TabLite[] = [tab("tab_1")], opts: { publisher?: string; presses?: boolean[]; failInput?: boolean; failHold?: boolean; holdMs?: number } = {}) {
  const asked: { method: string; params: unknown }[] = [];
  const opened: string[] = [];
  const closed: string[] = [];
  const presses = [...(opts.presses ?? [])];
  let streams = 0;
  const take = new BotTabTakeOver({
    request: async (method: string, params: unknown) => {
      asked.push({ method, params });
      if (method === "browser.tabs") return { tabs } as never;
      if (method === "browser.view.open") return { stream: `view-${++streams}` } as never;
      if (method === "browser.view.input" && opts.failInput === true) throw new Error("the host isn't running");
      if (method === "browser.hold" && opts.holdMs !== undefined) await new Promise((r) => setTimeout(r, opts.holdMs));
      if (method === "browser.hold" && opts.failHold === true) throw new Error("refused");
      return { ok: true } as never;
    },
    picture: (id) => (id === "pic1" ? { bot: "juniper", publisher: opts.publisher ?? BROWSER_PUBLISHER } : undefined),
    pressed: () => presses.shift() === true,
    viewOpened: (s) => opened.push(s),
    viewClosed: (s) => closed.push(s),
  });
  const heard: [string, boolean][] = [];
  take.onHeld((t, h) => heard.push([t, h]));
  const of = (method: string) => asked.filter((a) => a.method === method).map((a) => a.params);
  return { take, asked, of, opened, closed, heard };
}

describe("which tab a picture is", () => {
  test("a Browser tool's picture of a bot with one tab is that tab, with whether the person holds it", async () => {
    const w = world([tab("tab_1", { heldByUser: true })]);
    expect(await w.take.tab("pic1")).toEqual({ tab: "tab_1", title: "Cart", held: true });
    expect(w.of("browser.tabs")).toEqual([{ owner: { kind: "bot", bot: "juniper" } }]);
  });

  test("another tool's picture, an unknown picture, a bot with no tab or several, and an engine that doesn't answer have none: they stay watch only", async () => {
    expect(await world([tab("a")], { publisher: "someone/else" }).take.tab("pic1")).toBeUndefined();
    expect(await world().take.tab("pic9")).toBeUndefined();
    expect(await world([]).take.tab("pic1")).toBeUndefined();
    expect(await world([tab("a"), tab("b")]).take.tab("pic1")).toBeUndefined();
    expect(await world([tab("a", { owner: { kind: "bot", bot: "other" } })]).take.tab("pic1")).toBeUndefined();
    const down2 = new BotTabTakeOver({ request: async () => { throw new Error("no"); }, picture: () => ({ bot: "juniper", publisher: BROWSER_PUBLISHER }), pressed: () => true, viewOpened: () => {}, viewClosed: () => {} });
    expect(await down2.tab("pic1")).toBeUndefined();
  });
});

describe("the person's input", () => {
  test("Take over beside the picture: an empty text takes the tab with the person's press, and not without one", async () => {
    const empty = { kind: "ime", text: "" };
    for (const press of [true, false]) {
      const w = world([tab("tab_1")], { presses: [press] });
      await w.take.tab("pic1");
      w.take.input("tab_1", [empty]);
      await settle();
      expect(w.of("browser.view.input")).toEqual(press ? [{ stream: "view-1", events: [empty] }] : []);
    }
  });

  test("a press the check takes opens the engine's view of the tab once and sends the input in order; the rest goes on without a press each", async () => {
    const w = world([tab("tab_1")], { presses: [true] });
    await w.take.tab("pic1");
    w.take.input("tab_1", [down]);
    w.take.input("tab_1", [move, wheel]);
    w.take.input("tab_1", [{ kind: "key", type: "down", key: "a" }, { kind: "key", type: "char", key: "a" }]);
    await settle();
    expect(w.of("browser.view.open")).toEqual([{ tab: "tab_1", viewport: VIEW_SIZE, maxFps: VIEW_MAX_FPS }]);
    expect(w.opened).toEqual(["view-1"]);
    expect(w.of("browser.view.input")).toEqual([
      { stream: "view-1", events: [down] },
      { stream: "view-1", events: [move, wheel] },
      { stream: "view-1", events: [{ kind: "key", type: "down", key: "a" }, { kind: "key", type: "char", key: "a" }] },
    ]);
    expect(w.heard).toEqual([]);
  });

  test("a take without the person's own press goes nowhere and the window is told it isn't theirs; a move or a wheel before a take is dropped quietly", async () => {
    const w = world([tab("tab_1")], { presses: [false] });
    await w.take.tab("pic1");
    w.take.input("tab_1", [move, wheel]);
    w.take.input("tab_1", [down]);
    await settle();
    expect(w.of("browser.view.input")).toEqual([]);
    expect(w.of("browser.view.open")).toEqual([]);
    expect(w.heard).toEqual([["tab_1", false]]);
  });

  test("input for a tab main didn't resolve, and events the protocol doesn't take, are dropped; a batch is capped", async () => {
    const w = world([tab("tab_1")], { presses: [true] });
    w.take.input("tab_1", [down]);
    await w.take.tab("pic1");
    w.take.input("other", [down]);
    w.take.input("tab_1", [{ kind: "mouse", type: "teleport", x: 1, y: 1 }, "nope", { kind: "key", type: "down", key: "x".repeat(40) }]);
    w.take.input("tab_1", [down, ...Array.from({ length: 400 }, () => move)]);
    await settle();
    const sent = w.of("browser.view.input") as { events: unknown[] }[];
    expect(sent).toHaveLength(1);
    expect(sent[0]!.events).toHaveLength(256);
  });

  test("a view the host can't serve ends the take: the window is told, and the next press tries again", async () => {
    const w = world([tab("tab_1")], { presses: [true, true], failInput: true });
    await w.take.tab("pic1");
    w.take.input("tab_1", [down]);
    await settle();
    expect(w.heard).toEqual([["tab_1", false]]);
    expect(w.closed).toEqual(["view-1"]);
    w.take.input("tab_1", [down]);
    await settle();
    expect(w.of("browser.view.open")).toHaveLength(2);
  });
});

describe("giving it back", () => {
  test("Give back asks the engine with held false (opening the view it needs), and the next input needs a press again", async () => {
    const w = world([tab("tab_1")], { presses: [true, true] });
    await w.take.tab("pic1");
    w.take.input("tab_1", [down]);
    expect(await w.take.giveBack("tab_1")).toBe(true);
    expect(w.of("browser.hold")).toEqual([{ id: "tab_1", held: false }]);
    expect(w.of("browser.view.open")).toHaveLength(1);
    const sent = w.of("browser.view.input").length;
    w.take.input("tab_1", [move]);
    await settle();
    expect(w.of("browser.view.input").length).toBe(sent);
    w.take.input("tab_1", [down]);
    await settle();
    expect(w.of("browser.view.input").length).toBe(sent + 1);
  });

  test("a give-back the engine refuses, or for a tab main doesn't know, is false and keeps the take", async () => {
    const w = world([tab("tab_1")], { presses: [true], failHold: true });
    await w.take.tab("pic1");
    w.take.input("tab_1", [down]);
    expect(await w.take.giveBack("tab_1")).toBe(false);
    expect(await w.take.giveBack("nope")).toBe(false);
    w.take.input("tab_1", [move]);
    await settle();
    expect((w.of("browser.view.input") as unknown[]).length).toBe(2);
  });

  test("leaving the panel gives a held tab back first (the bot is told), then closes the view", async () => {
    const w = world([tab("tab_1")], { presses: [true] });
    await w.take.tab("pic1");
    w.take.input("tab_1", [down]);
    await settle();
    await w.take.release("pic1");
    const order = w.asked.map((a) => a.method).filter((m) => m === "browser.hold" || m === "browser.view.close");
    expect(order).toEqual(["browser.hold", "browser.view.close"]);
    expect(w.closed).toEqual(["view-1"]);
    // Nothing held, nothing to give back: only the view goes.
    const v = world([tab("tab_1")]);
    await v.take.tab("pic1");
    await v.take.release("pic1");
    expect(v.of("browser.hold")).toEqual([]);
  });
});

describe("leaving", () => {
  test("a picture of the same tab that arrives while a release waits keeps its entry; with nothing showing the tab afterwards the entry goes", async () => {
    const w = world([tab("tab_1")], { presses: [true, true], holdMs: 30 });
    await w.take.tab("pic1");
    w.take.input("tab_1", [down]);
    await settle();
    // The panel opens the same bot's tab again while the give-back of the old one is still on its way.
    const releasing = w.take.release("pic1");
    await w.take.tab("pic1");
    await releasing;
    w.take.input("tab_1", [down]);
    await settle();
    expect(w.of("browser.view.input")).toHaveLength(2);
    // Nothing showing the tab afterwards: its entry goes and input for it is dropped.
    const gone = world([tab("tab_1")], { presses: [true] });
    await gone.take.tab("pic1");
    await gone.take.release("pic1");
    gone.take.input("tab_1", [down]);
    await settle();
    expect(gone.of("browser.view.input")).toEqual([]);
  });

  test("the window closing or the app quitting gives every tab the window holds back (the bots are told) and closes every view", async () => {
    const w = world([tab("tab_1")], { presses: [true] });
    await w.take.tab("pic1");
    w.take.input("tab_1", [down]);
    await settle();
    await w.take.releaseAll();
    const order = w.asked.map((a) => a.method).filter((m) => m === "browser.hold" || m === "browser.view.close");
    expect(order).toEqual(["browser.hold", "browser.view.close"]);
    expect(w.of("browser.hold")).toEqual([{ id: "tab_1", held: false }]);
    expect(w.closed).toEqual(["view-1"]);
    // Nothing is held afterwards: input and give-backs for the tab go nowhere, and a second call asks the engine nothing more.
    const asked = w.asked.length;
    w.take.input("tab_1", [down]);
    expect(await w.take.giveBack("tab_1")).toBe(false);
    await w.take.releaseAll();
    expect(w.asked.length).toBe(asked);
    // A tab the person only looked at has no give-back to make, and an engine that is already gone doesn't stop the rest.
    const quiet = world([tab("tab_1")], { failHold: true, presses: [true] });
    await quiet.take.tab("pic1");
    quiet.take.input("tab_1", [down]);
    await settle();
    await expect(quiet.take.releaseAll()).resolves.toBeUndefined();
    expect(quiet.closed).toEqual(["view-1"]);
  });
});

describe("what the engine says", () => {
  test("the engine's held state reaches the window, and a tab it lets go (the view hid it) is no longer taken", async () => {
    const w = world([tab("tab_1")], { presses: [true, true] });
    await w.take.tab("pic1");
    w.take.input("tab_1", [down]);
    await settle();
    w.take.tabEvent({ type: "tab_changed", tab: tab("tab_1", { heldByUser: true }) });
    w.take.tabEvent({ type: "tab_changed", tab: tab("tab_1", { heldByUser: true, title: "Pay" }) });
    w.take.tabEvent({ type: "tab_changed", tab: tab("tab_1", { heldByUser: false }) });
    w.take.tabEvent({ type: "tab_changed", tab: tab("stranger", { heldByUser: true }) });
    expect(w.heard).toEqual([["tab_1", true], ["tab_1", false]]);
    // No longer taken: a move is dropped, a press needs the check again.
    const sent = w.of("browser.view.input").length;
    w.take.input("tab_1", [move]);
    await settle();
    expect(w.of("browser.view.input").length).toBe(sent);
    w.take.input("tab_1", [down]);
    await settle();
    expect(w.of("browser.view.input").length).toBe(sent + 1);
  });

  test("a closed tab is forgotten, with its view", async () => {
    const w = world([tab("tab_1")], { presses: [true] });
    await w.take.tab("pic1");
    w.take.input("tab_1", [down]);
    await settle();
    w.take.tabEvent({ type: "tab_closed", id: "tab_1" });
    await settle();
    expect(w.closed).toEqual(["view-1"]);
    expect(await w.take.giveBack("tab_1")).toBe(false);
  });
});

describe("MOSS's engine seam for it", () => {
  test("the engine's tab events reach the take-over, the browser area is followed, and a request needs the connection", async () => {
    expect(MOSS_EVENT_AREAS).toContain("browser");
    const engine = new MossEngine(new SealedFrames("moss"));
    const heard: TabEvent[] = [];
    const off = engine.onTab((e) => heard.push(e));
    engine.notification("core.event", { type: "tab_changed", ts: 1, tab: tab("tab_1", { heldByUser: true }) });
    engine.notification("core.event", { type: "tab_changed", ts: 1, tab: { nope: true } });
    engine.notification("core.event", { type: "tab_closed", ts: 1, id: "tab_1", computer: "Studio" });
    off();
    engine.notification("core.event", { type: "tab_closed", ts: 1, id: "tab_2", computer: "Studio" });
    expect(heard).toEqual([{ type: "tab_changed", tab: tab("tab_1", { heldByUser: true }) }, { type: "tab_closed", id: "tab_1" }]);
    await expect(engine.request("browser.tabs", {})).rejects.toThrow("isn't connected");
    expect(engine.pictureInfo("pic1")).toBeUndefined();
  });
});
