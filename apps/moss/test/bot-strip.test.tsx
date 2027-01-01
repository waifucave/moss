// The strip of bots (the iPhone's side panel on a desktop), as a person uses it: they choose a bot, look who a face is, open its menu,
// search, make a new one, reach the Plugins page and Settings, with a mouse and with the keyboard alone; and what a screen reader says.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BotRow, MossBridge, MossView } from "../src/shared/view";

GlobalRegistrator.register();
const noop = new Proxy({}, { get: (_, key) => (key === "createRadialGradient" || key === "createLinearGradient") ? () => ({ addColorStop() {} }) : () => undefined });
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noop;
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, cleanup, fireEvent, render } = await import("@testing-library/react");
const { createElement: h, useState } = await import("react");
const { BotList } = await import("../src/window/list/BotList");
const { dotOn, FACE } = await import("../src/window/list/RailFace");
const { FIRST, LINE, PITCH } = await import("../src/window/list/Rows");
type Page = import("../src/window/list/BotList").Page;

const src = join(import.meta.dir, "..", "src", "window");
const css = readFileSync(join(src, "window.css"), "utf8");
const phone = readFileSync(join(import.meta.dir, "../../ios/Packages/MossPhoneKit/Sources/MossPhoneKit/Views/HostRail.swift"), "utf8");

const NOW = Date.now();
const BOTS: BotRow[] = [
  { id: "luna", name: "Luna", mood: "thinking", face: { shape: "bowl", color: "orchid" }, last: { text: "Looking through the receipts", from: "bot", at: NOW - 60_000 }, unread: false },
  { id: "alpha", name: "Alpha", mood: "asking", face: { shape: "drop", color: "coral" }, last: { text: "May I remove the two old builds?", from: "bot", at: NOW - 120_000 }, unread: true },
  { id: "fig", name: "Fig", mood: "working", tool: "Read", face: { shape: "pill", color: "#336699" }, last: { text: "Thanks, that is the one", from: "user", at: NOW - 180_000 }, unread: false },
  { id: "wren", name: "Wren", mood: "idle", unread: false },
];
const view = (over: Partial<MossView> = {}): MossView => ({ connection: { kind: "connected" }, pieces: { bots: "ready" }, bots: BOTS, cards: [], ...over });

let pages: Page[] = [], settings: string[] = [], placed: { bot: string; pinned: boolean; index?: number }[] = [];
let reorder: (bot: string, to: { pinned: boolean; index: number }) => void = () => {};
async function draw(v: MossView = view(), first: Page = { bot: "luna" }) {
  pages = []; settings = []; placed = [];
  (window as unknown as { moss: Partial<MossBridge> }).moss = { models: async () => [], createBot: async () => ({ ok: true, id: "new" }), noticesSeen: async () => true, noticesDismiss: async () => true, placeBot: (bot, to) => { placed.push({ bot, ...to }); reorder(bot, to); }, pinBot: (bot, pinned) => { placed.push({ bot, pinned }); } };
  function Host() {
    const [page, setPage] = useState<Page>(first);
    const [bots, setBots] = useState(v.bots);
    // The engine's word: the moved bot in its place.
    reorder = (bot, to) => setBots((all) => {
      const moved = { ...all.find((b) => b.id === bot)!, pinned: to.pinned }, rest = all.filter((b) => b.id !== bot);
      const top = rest.filter((b) => b.pinned === true), others = rest.filter((b) => b.pinned !== true);
      (to.pinned ? top : others).splice(to.index, 0, moved);
      return [...top, ...others];
    });
    return h(BotList, { view: { ...v, bots }, page, onPage: (p: Page) => { pages.push(p); setPage(p); }, onBotSettings: (b: string) => settings.push(b) });
  }
  const r = render(h(Host));
  await act(async () => {});
  const q = (s: string) => r.container.querySelector<HTMLElement>(s);
  return { ...r, q, face: (id: string) => q(`[data-bot-row="${id}"]`)!, key: async (key: string, more = {}) => { await act(async () => { fireEvent.keyDown(document.activeElement!, { key, ...more }); }); } };
}
const press = async (el: HTMLElement | null) => { await act(async () => { fireEvent.click(el!); }); };
const wait = async (ms: number) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const stands = () => document.activeElement?.getAttribute("data-bot-row");

afterEach(cleanup);

describe("the strip", () => {
  test("shows only faces, and marks the chosen bot with a bar in its own colour that moves to the next one", async () => {
    const r = await draw();
    expect([...r.container.querySelectorAll(".rows [data-bot-row]")].map((e) => e.getAttribute("data-bot-row"))).toEqual(["luna", "alpha", "fig", "wren"]);
    // Every word in a face's button is for a screen reader alone.
    for (const b of r.container.querySelectorAll("[data-bot-row]")) expect([...b.children].map((c) => c.className)).toEqual(["rail-face", "visually-hidden"]);
    const bar = () => { const e = r.q("[data-pick]")!; return [e.dataset.pick, e.style.transform, e.style.getPropertyValue("--bar")]; };
    expect(bar()).toEqual(["luna", `translateY(${FIRST}px)`, "var(--bot-orchid)"]);
    const same = r.q("[data-pick]");
    await press(r.face("fig"));
    expect(pages).toEqual([{ bot: "fig" }]);
    expect(bar()).toEqual(["fig", `translateY(${FIRST + 2 * PITCH}px)`, "#336699"]);
    // The same bar moved, so it can glide.
    expect(r.q("[data-pick]")).toBe(same);
    expect(r.face("fig").getAttribute("aria-current")).toBe("true");
    expect(r.face("luna").getAttribute("aria-current")).toBeNull();
  });

  test("stands at the iPhone's sizes and distances", () => {
    expect(phone).toMatch(new RegExp(`size: ${FACE}[,)]`));
    expect(phone).toContain(".frame(width: Self.width, height: 56)");
    expect(PITCH).toBe(56 + 10);
    expect(css).toMatch(/\.rows \{[^}]*gap: 10px;[^}]*padding: 8px 0 44px;/);
    expect(css).toMatch(/\.row \{[^}]*height: 56px;/);
    expect(css).toMatch(/\.rows__pick \{[^}]*width: 4px; height: 30px;/);
    // One ground, also outside the page's round corners (a real Mac window showed its material there).
    expect(css).toMatch(/\.list \{[^}]*background: var\(--list-bg\);/);
    expect(css).toMatch(/\.window \{[^}]*background: var\(--list-bg\);/);
    expect(phone).toContain(".frame(width: 4, height: 30)");
  });

  test("a waiting bot has the orange dot and an unread one its own, each on that face's body", async () => {
    const r = await draw(view({
      cards: [{ id: "c1", kind: "tool", bot: "wren", place: "strip" }, { id: "c2", kind: "tool", bot: "luna", own: true, place: "strip" }],
      secretPrompts: [{ request: "r", bot: "fig", name: "calendar", purpose: "Read", replacing: false }],
    }));
    const has = (id: string, what: string) => r.face(id).querySelector(what) !== null;
    // One that asks, one with a card, one that needs a private entry; a person's own change waits for nobody.
    expect(["luna", "alpha", "fig", "wren"].map((id) => has(id, "[data-needs-you]"))).toEqual([false, true, true, true]);
    expect(["luna", "alpha", "fig", "wren"].map((id) => has(id, "[data-unread]"))).toEqual([false, true, false, false]);
    expect(r.face("alpha").querySelector<HTMLElement>("[data-needs-you]")!.style.transform).toBe("translate(9px, -11px)");
    expect(r.face("alpha").querySelector<HTMLElement>("[data-unread]")!.style.transform).toBe("translate(15px, 15px)");
    // The iPhone's own places, shape by shape.
    for (const [shape, top, foot] of [["drop", [9, 11], [15, 15]], ["gem", [12, 12], [12, 12]], ["pill", [16, 10], [16, 10]], ["ball", [14, 14], [14, 14]], ["tile", [16, 16], [16, 16]]] as const) {
      expect([shape, dotOn(shape, true), dotOn(shape, false)]).toEqual([shape, { x: top[0], y: -top[1] }, { x: foot[0], y: foot[1] }]);
    }
    expect(phone).toContain('case "drop", "peak": top ? (9, 11) : (15, 15)');
  });

  test("a screen reader hears each bot's name, what it does, that it needs the person and that it is unread", async () => {
    const r = await draw();
    expect(["luna", "alpha", "fig", "wren"].map((id) => r.face(id).textContent)).toEqual(["Luna, Thinking", "Alpha, Needs you, unread", "Fig, Reading a file", "Wren, Idle"]);
    expect(r.q("nav")?.getAttribute("aria-label")).toBe("Bots");
  });

  test("the bar and the card move only for people who have not asked for less motion", () => {
    const bare = css.replace(/@media \(prefers-reduced-motion: no-preference\) \{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}/g, "");
    expect(css).toMatch(/\.rows__pick \{ transition: transform/);
    expect(bare).not.toMatch(/\.rows__pick \{ transition/);
    expect(bare).not.toMatch(/animation: bot-tip/);
  });
});

describe("who a face is", () => {
  test("the card opens once the pointer rests, follows from face to face at once, and goes when it leaves", async () => {
    const r = await draw();
    const enter = (id: string) => act(async () => { fireEvent.pointerEnter(r.q(`[data-bot-place="${id}"]`)!, { pointerType: "mouse" }); });
    const leave = (id: string) => act(async () => { fireEvent.pointerLeave(r.q(`[data-bot-place="${id}"]`)!, { pointerType: "mouse" }); });
    await enter("alpha");
    expect(r.q("[data-bot-tip]")).toBeNull();
    await wait(400);
    const tip = r.q("[data-bot-tip]")!;
    expect(tip.dataset.botTip).toBe("alpha");
    expect([".row__name", "[data-mood-words]", ".row__last", ".row__time"].map((s) => tip.querySelector(s)?.textContent)).toEqual(["Alpha", "Needs you", "May I remove the two old builds?", "2m"]);
    await leave("alpha");
    expect(r.q("[data-bot-tip]")).toBeNull();
    await enter("fig");
    expect(r.q("[data-bot-tip]")?.dataset.botTip).toBe("fig");
    expect(r.q("[data-bot-tip] .row__last")?.textContent).toBe("You: Thanks, that is the one");
    // A press opens the bot and the card is gone.
    await press(r.face("fig"));
    expect(r.q("[data-bot-tip]")).toBeNull();
  });

  test("the paused bots' cards say which environment can't be reached", async () => {
    const r = await draw(view({ botsRun: { state: "paused", name: "Laptop" } }));
    await act(async () => { fireEvent.pointerEnter(r.q('[data-bot-place="luna"]')!, { pointerType: "mouse" }); });
    await wait(400);
    expect(r.q("[data-bot-tip]")?.textContent).toContain("Paused: can't reach Laptop");
  });
});

describe("the keyboard", () => {
  test("Tab stops once in the strip, at the chosen bot; the arrows, Home and End go from face to face and Return opens", async () => {
    const r = await draw(view(), { bot: "alpha" });
    const stops = () => [...r.container.querySelectorAll<HTMLElement>("[data-bot-row]")].filter((e) => e.tabIndex === 0).map((e) => e.dataset.botRow);
    expect(stops()).toEqual(["alpha"]);
    await act(async () => { r.face("alpha").focus(); });
    await r.key("ArrowDown");
    expect(stands()).toBe("fig");
    expect(stops()).toEqual(["fig"]);
    await r.key("End");
    expect(stands()).toBe("wren");
    await r.key("ArrowDown");
    expect(stands()).toBe("wren");
    await r.key("Home");
    expect(stands()).toBe("luna");
    await r.key("ArrowUp");
    expect(stands()).toBe("luna");
    expect(pages).toEqual([]);
    await press(document.activeElement as HTMLElement);
    expect(pages).toEqual([{ bot: "luna" }]);
  });

  test("the menu key opens a bot's menu; Escape gives the face its focus back", async () => {
    const r = await draw();
    await act(async () => { r.face("fig").focus(); });
    await r.key("F10", { shiftKey: true });
    expect(r.q("[data-bot-menu=fig]")).not.toBeNull();
    await r.key("Escape");
    expect(r.q("[data-bot-menu]")).toBeNull();
    expect(stands()).toBe("fig");
    await act(async () => { fireEvent.contextMenu(r.face("fig"), { clientX: 40, clientY: 200 }); });
    await press(r.q("[data-bot-menu-settings]"));
    expect(settings).toEqual(["fig"]);
  });
});

describe("their order", () => {
  const mine = () => view({ bots: BOTS.map((b, i) => (i === 0 ? { ...b, pinned: true } : b)) });
  const order = (r: { container: HTMLElement }) => [...r.container.querySelectorAll("[data-bot-place]")].map((e) => e.getAttribute("data-bot-place"));
  /** The strip as it is drawn: rows of 56, 66 apart, the line after the first with its own 11. */
  const lay = (r: { container: HTMLElement }) => {
    const box = (el: Element, top: number, height: number) => { el.getBoundingClientRect = () => ({ top, height, bottom: top + height, left: 0, right: 76, width: 76, x: 0, y: top, toJSON() {} }) as DOMRect; };
    r.container.querySelectorAll("[data-bot-place]").forEach((el, i) => box(el, FIRST + i * PITCH + (i > 0 ? LINE : 0), 56));
    box(r.container.querySelector("[data-bot-line]")!, FIRST + PITCH, 1);
    box(r.container.querySelector(".rows")!, 0, 600);
  };

  test("a face dragged with the mouse goes to its place and opens nothing; the chosen bot's bar goes with it", async () => {
    const r = await draw(mine(), { bot: "wren" });
    lay(r);
    const li = r.q('[data-bot-place="wren"]')!, bar = () => r.q("[data-pick]")!.style.transform, at = (i: number) => `translateY(${FIRST + i * PITCH + LINE}px)`;
    expect(bar()).toBe(at(3));
    fireEvent.pointerDown(li, { button: 0, clientY: 245, pointerId: 1, pointerType: "mouse" });
    fireEvent.pointerMove(li, { clientY: 235, pointerId: 1 });
    fireEvent.pointerMove(li, { clientY: 150, pointerId: 1 });
    expect(li.className).toBe("is-held");
    // It follows the hand, and the ones it passed make room.
    expect(bar()).toBe(`translateY(${FIRST + 3 * PITCH + LINE - 95}px)`);
    expect(r.q('[data-bot-place="fig"]')!.style.transform).toBe(`translateY(${PITCH}px)`);
    // No card beside a face while one is in the hand.
    fireEvent.pointerEnter(r.q('[data-bot-place="fig"]')!, { pointerType: "mouse" });
    fireEvent.pointerUp(li, { clientY: 150, pointerId: 1 });
    fireEvent.click(r.face("wren"));
    await wait(400);
    expect(placed).toEqual([{ bot: "wren", pinned: false, index: 1 }]);
    expect(order(r)).toEqual(["luna", "alpha", "wren", "fig"]);
    expect(bar()).toBe(at(2));
    expect(pages).toEqual([]);
    expect(r.q("[data-bot-tip]")).toBeNull();
  });

  test("the strip says why a move or a pin failed until the next try", async () => {
    const r = await draw(mine());
    const api = (window as unknown as { moss: MossBridge }).moss;
    api.placeBot = async () => "Move refused.";
    api.pinBot = async () => "Pin refused.";
    await act(async () => { r.face("fig").focus(); });
    await r.key("ArrowUp", { altKey: true });
    expect(r.q("[role=alert]")?.textContent).toBe("Move refused.");
    const pin = async () => { fireEvent.contextMenu(r.face("alpha")); await press(r.q("[data-bot-menu-pin]")); };
    await pin();
    expect(r.q("[role=alert]")?.textContent).toBe("Pin refused.");
    api.pinBot = async () => undefined;
    await pin();
    expect(r.q("[role=alert]")).toBeNull();
  });

  test("Alt and the arrows move the bot the keyboard stands on, which keeps the focus; its menu pins it", async () => {
    const r = await draw(mine());
    await act(async () => { r.face("fig").focus(); });
    await r.key("ArrowUp", { altKey: true });
    expect(order(r)).toEqual(["luna", "fig", "alpha", "wren"]);
    expect(stands()).toBe("fig");
    await r.key("ArrowUp", { altKey: true });
    expect(r.face("fig").textContent).toContain(", pinned");
    expect(r.container.querySelectorAll("[data-bot-line]").length).toBe(1);
    expect(stands()).toBe("fig");
    expect(placed).toEqual([{ bot: "fig", pinned: false, index: 0 }, { bot: "fig", pinned: true, index: 1 }]);
    fireEvent.contextMenu(r.face("alpha"));
    expect(r.q("[data-bot-menu-pin]")?.textContent).toBe("Pin");
    await press(r.q("[data-bot-menu-pin]"));
    expect(placed.at(-1)).toEqual({ bot: "alpha", pinned: true });
  });

  test("the line under the pinned ones is the iPhone's", () => {
    expect(css).toMatch(/\.rows__line \{ width: 24px; height: 1px;/);
    expect(phone).toContain("frame(width: 24, height: 1)");
  });
});

describe("the search", () => {
  test("lists every bot; typing keeps those whose name matches; the arrows and Return open one", async () => {
    const r = await draw();
    await press(r.q("[data-find-open]"));
    const field = r.q('.finder input') as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    const found = () => [...r.container.querySelectorAll("[data-find]")].map((e) => e.getAttribute("data-find"));
    expect(found()).toEqual(["luna", "alpha", "fig", "wren"]);
    await act(async () => { fireEvent.change(field, { target: { value: "a" } }); });
    expect(found()).toEqual(["luna", "alpha"]);
    await r.key("ArrowDown");
    expect(r.q("[data-find][aria-selected=true]")?.dataset.find).toBe("alpha");
    expect(field.getAttribute("aria-activedescendant")).toBe("find-1");
    await r.key("Enter");
    expect(pages).toEqual([{ bot: "alpha" }]);
    expect(r.q(".finder")).toBeNull();
  });

  test("says when nothing matches; Escape closes it and gives the button its focus back; a press outside closes it", async () => {
    const r = await draw();
    await press(r.q("[data-find-open]"));
    await act(async () => { fireEvent.change(r.q(".finder input")!, { target: { value: "zzz" } }); });
    expect(r.q(".finder [role=status]")?.textContent).toBe("Nothing found for “zzz”.");
    await r.key("Enter");
    expect(pages).toEqual([]);
    await r.key("Escape");
    expect(r.q(".finder")).toBeNull();
    expect(document.activeElement).toBe(r.q("[data-find-open]"));
    await press(r.q("[data-find-open]"));
    await act(async () => { fireEvent.mouseDown(r.q(".finder-layer")!); });
    expect(r.q(".finder")).toBeNull();
  });
});

describe("the person's button", () => {
  test("opens the Plugins page and Settings, and says where the bots run", async () => {
    const r = await draw(view({ botsRun: { state: "running", name: "Studio" } }));
    await press(r.q("[data-person]"));
    expect(r.q("[data-bots-run]")?.textContent).toBe("Running on Studio");
    const items = () => [...r.container.querySelectorAll<HTMLElement>(".list__bottom .nav-item")];
    expect(items().map((e) => e.textContent)).toEqual(["Plugins", "Settings"]);
    await r.key("ArrowDown");
    expect(document.activeElement).toBe(items()[1]!);
    await press(items()[0]!);
    expect(r.q(".person-menu")).toBeNull();
    // On a page no bot is chosen: no bar.
    expect(r.q("[data-pick]")).toBeNull();
    await press(r.q("[data-person]"));
    await press(r.q(".nav-item.account"));
    expect(pages).toEqual([{ page: "plugins" }, { page: "settings" }]);
  });
});

describe("a new bot", () => {
  test("what is typed stays while the person looks something up in another app; a made bot opens", async () => {
    const r = await draw();
    (window as unknown as { moss: Partial<MossBridge> }).moss.models = async () => [{ id: "a/b", title: "B", provider: "A", ready: true }] as never;
    await press(r.q('[aria-label="New bot"]'));
    const field = r.q(".new-bot input") as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    await act(async () => { fireEvent.change(field, { target: { value: "Moth" } }); });
    await act(async () => { window.dispatchEvent(new Event("blur")); });
    expect((r.q(".new-bot input") as HTMLInputElement).value).toBe("Moth");
    await press(r.q("[data-make-bot]"));
    expect(pages).toEqual([{ bot: "new" }]);
    expect(r.q(".new-bot")).toBeNull();
  });
});

describe("a new bot, with a person's mishaps", () => {
  const openNew = async () => {
    const r = await draw();
    const bridge = (window as unknown as { moss: Partial<MossBridge> }).moss;
    bridge.models = async () => [{ id: "a/b", title: "B", provider: "A", ready: true }] as never;
    await press(r.q('[aria-label="New bot"]'));
    const name = () => r.q(".new-bot input") as HTMLInputElement;
    const type = async (value: string) => { await act(async () => { fireEvent.change(name(), { target: { value } }); }); };
    return { ...r, bridge, name, type };
  };

  test("Make and Return pressed again while the bot is made make one bot", async () => {
    const r = await openNew();
    const made: string[] = [];
    let answer!: () => void;
    r.bridge.createBot = (n: string) => { made.push(n); return new Promise((res) => { answer = () => res({ ok: true, id: "new" }); }); };
    await r.type("Moth");
    await press(r.q("[data-make-bot]"));
    await press(r.q("[data-make-bot]"));
    await act(async () => { fireEvent.keyDown(r.name(), { key: "Enter" }); });
    expect(made).toEqual(["Moth"]);
    expect((r.q("[data-make-bot]") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { answer(); });
    expect(pages).toEqual([{ bot: "new" }]);
  });

  test("Escape that only cancels a word's conversion keeps the card and what is typed", async () => {
    const r = await openNew();
    await r.type("もす");
    await act(async () => { fireEvent.keyDown(r.name(), { key: "Escape", isComposing: true }); });
    await act(async () => { fireEvent.keyDown(r.name(), { key: "Escape", keyCode: 229 }); });
    expect(r.name()?.value).toBe("もす");
    await act(async () => { fireEvent.keyDown(r.name(), { key: "Escape" }); });
    expect(r.q(".new-bot")).toBeNull();
  });

  test("what was typed is there again after a press elsewhere, and is gone once the bot is made", async () => {
    const r = await openNew();
    await r.type("Heron");
    await act(async () => { fireEvent.change(r.q(".new-bot__task")!, { target: { value: "Watch the tide tables." } }); });
    await act(async () => { fireEvent.mouseDown(r.face("fig")); });
    expect(r.q(".new-bot")).toBeNull();
    await press(r.q('[aria-label="New bot"]'));
    expect([r.name().value, (r.q(".new-bot__task") as HTMLTextAreaElement).value]).toEqual(["Heron", "Watch the tide tables."]);
    await press(r.q("[data-make-bot]"));
    await press(r.q('[aria-label="New bot"]'));
    expect([r.name().value, (r.q(".new-bot__task") as HTMLTextAreaElement).value]).toEqual(["", ""]);
  });
});

describe("few bots and none", () => {
  test("none: the plus is there, and the words are for a screen reader (the page says them to the eye)", async () => {
    const r = await draw(view({ bots: [] }), { page: "plugins" });
    expect(r.q("[data-bot-row]")).toBeNull();
    expect(r.q(".list > [role=status]")?.textContent).toBe("No bots yet. Make one with +.");
    await press(r.q('[aria-label="New bot"]'));
    expect(r.q("[data-make-bot]")).not.toBeNull();
  });
  test("others still being read: an empty place at the end of the faces", async () => {
    const r = await draw(view({ bots: BOTS.slice(0, 1), botsLoading: true }));
    expect(r.q(".rows__more")).not.toBeNull();
    expect(r.q("[data-bots-loading]")?.textContent).toBe("Loading your other bots…");
  });
});
