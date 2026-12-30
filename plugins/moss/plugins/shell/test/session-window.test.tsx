// A session in a window of its own, as the shell draws it (the owner's word of 2026-12-15): a session window shows its one session
// and goes nowhere else (the main window shows the rest); the main window has no tab for a session in a window of its own, going to
// one brings its window forward, and the way out of each is an ask to the app (open, focus, back, main). One place at a time.
import { type TestEntry as UiEntry, card, catalogSpot, fakeApi, fakeApprovals, fakeCore, settle, runtimeWith, TestLayer, bridgeCalls } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import type { SessionWindowAsk } from "@waifucave/moss-plugin-sdk/ui/bridge";
import type { EntryComponent } from "../client/local";
import { Spot } from "@waifucave/moss-plugin-sdk/ui";
import { CARD_SEEN_MS } from "@waifucave/moss-plugin-sdk/card-starter";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AgentTab } from "../client/Tabs";
import { Shell } from "../client/Shell";

afterEach(cleanup);
afterEach(() => sessionStorage.clear());

const s = (id: string, extra: Partial<SessionView>): SessionView => ({ id, kind: "coding", computer: "Studio", status: "idle", startedAt: 0, updatedAt: 0, ...extra });
const OWN = [
  s("code-1", { root: "home/Studio/projects/moss", title: "The panels", startedAt: 5 }),
  s("code-0", { root: "home/Studio/projects/old", title: "Older", startedAt: 1 }),
];

const SidebarStub: EntryComponent = ({ props }) => (
  <nav data-stub="sidebar" data-windows={JSON.stringify(props.windows ?? null)}>
    {JSON.stringify(props.route)}
    <button type="button" onClick={() => (props.navigate as (r: unknown) => void)({ route: "agent", params: { session: "code-1" } })}>go code</button>
    <button type="button" onClick={() => (props.navigate as (r: unknown) => void)({ route: "agent", params: { session: "code-0" } })}>go older</button>
    <button type="button" onClick={() => (props.navigate as (r: unknown) => void)({ route: "start", params: {} })}>go start</button>
    <button type="button" onClick={() => (props.navigate as (r: unknown) => void)({ route: "settings", params: {} })}>go settings</button>
    <button type="button" onClick={() => (props.onOpenWindow as (id: string) => void)("code-0")}>shift older</button>
  </nav>
);
const stub = (label: string): EntryComponent => ({ props }) => <div data-stub={label}>{`${label} ${String((props as { session?: unknown }).session ?? "")}`}</div>;

/** The cards whose Review took a whole press. */
const reviews: string[] = [];
/** A press as a hand makes it: down, up, and the click only where the thing is still there. */
const handPress = (e: Element) => { fireEvent.pointerDown(e); fireEvent.mouseDown(e); fireEvent.pointerUp(e); fireEvent.mouseUp(e); if (e.isConnected) fireEvent.click(e); };
const COMPONENTS: Record<string, EntryComponent> = { Shell: Shell as EntryComponent, AgentTab: AgentTab as EntryComponent, Sidebar: SidebarStub, Conversation: stub("conversation"), Composer: stub("composer"), Settings: (({ props }) => {
  const own = (props as { ownCards?: string[] }).ownCards;
  return (
    <div data-stub="main:settings" data-own={JSON.stringify(own ?? null)} data-here={JSON.stringify((props as { cardsHere?: string[] }).cardsHere ?? null)}>
      {own?.map((id) => <div key={id} data-moss-card={id}><div className="cl-settings__card" /><button type="button" className="moss-card-review" onClick={() => reviews.push(id)}>Review</button></div>)}
    </div>
  );
}) as EntryComponent };
const entry = (pluginId: string, spot: string, component: string, extra: Partial<UiEntry> = {}): UiEntry => ({ pluginId, id: extra.id ?? `${spot}${extra.key ? `:${extra.key}` : ""}`, spot, component, source: "bundled", enabledAt: 0, ...extra });
const ENTRIES: UiEntry[] = [
  entry("moss/shell", "app.root", "Shell"),
  entry("moss/shell", "main", "AgentTab", { key: "agent" }),
  entry("moss/sidebar", "sidebar", "Sidebar"),
  entry("moss/conversation", "conversation", "Conversation"),
  entry("moss/composer", "composer", "Composer"),
  entry("moss/settings", "main", "Settings", { key: "settings" }),
];

async function mount(props: Record<string, unknown>, SESSIONS: SessionView[] = OWN, computers: unknown[] = [], approvals = fakeApprovals()) {
  const asks: SessionWindowAsk[] = [];
  const api = fakeApi({ sessions: { list: async () => SESSIONS, get: async (id: string) => SESSIONS.find((x) => x.id === id)!, watch: () => () => undefined, history: async () => ({ events: [], hasMore: false }), follow: () => () => undefined } as never, ...(computers.length > 0 ? { computers: { list: async () => computers, watch: () => () => undefined } as never } : {}) });
  const runtime = runtimeWith({ spot: catalogSpot, entries: ENTRIES, component: (_p, name) => COMPONENTS[name], api: () => api, core: () => fakeCore({}), approvals, sessionKind: (id) => SESSIONS.find((x) => x.id === id)?.kind });
  const tree = (p: Record<string, unknown>) => (
    <TestLayer runtime={runtime}>
      <Spot name="app.root" props={{ ...p, onWindow: (a: SessionWindowAsk) => asks.push(a) }} />
    </TestLayer>
  );
  const r = render(tree(props));
  await act(() => settle(20));
  return { asks, rerender: async (p: Record<string, unknown>) => { r.rerender(tree(p)); await act(() => settle(20)); } };
}

const tabIds = () => [...document.querySelectorAll(".cl-window__bar .cl-tab[data-tab]")].map((e) => e.getAttribute("data-tab"));
const selected = () => document.querySelector(".cl-window__bar .cl-tab[data-selected]")?.getAttribute("data-tab") ?? null;
const press = async (name: string) => { fireEvent.click(screen.getByRole("button", { name })); await act(() => settle(20)); };

describe("a session window (app.root's `session`)", () => {
  test("shows its one session from its first frame: one tab, no start tab, its conversation", async () => {
    await mount({ session: "code-0" });
    expect(tabIds()).toEqual(["code-0"]);
    expect(selected()).toBe("code-0");
    expect(document.querySelector(".cl-tab--start")).toBeNull();
    expect(document.querySelector('[data-stub="conversation"]')?.textContent).toContain("code-0");
  });

  test("with `onlyPanel`, one panel a plugin adds fills it: no bar, no row, no list and no conversation", async () => {
    ENTRIES.push(entry("acme/charts", "panel", "Composer", { key: "charts", id: "charts", source: "installed", fields: { title: "Charts" } }));
    try {
      await mount({ session: "code-0", onlyPanel: "acme/charts#charts" });
      expect(document.querySelector('.cl-window[data-panel-only] [data-view="acme/charts#charts"]:not([hidden]) [data-stub="composer"]')?.textContent).toContain("code-0");
      for (const other of [".cl-window__bar", ".cl-panel-tabs", '[data-stub="sidebar"]', '[data-stub="conversation"]']) expect([other, document.querySelector(other)]).toEqual([other, null]);
    } finally { ENTRIES.pop(); }
  });

  test("its title is its session's name, said to the app", async () => {
    const { asks } = await mount({ session: "code-1" });
    expect(asks).toContainEqual({ op: "title", title: "The panels" });
  });

  test("the side panel opens and closes by its one sign, in the bar and then in the panel's row", async () => {
    await mount({ session: "code-0" });
    const sign = () => document.querySelectorAll("[data-panel-button]");
    expect([sign().length, sign()[0]!.closest(".cl-window__bar") !== null]).toEqual([1, true]);
    await press("Panel");
    expect([sign().length, sign()[0]!.closest(".cl-panel-tabs") !== null]).toEqual([1, true]);
    await press("Panel");
    expect([sign().length, sign()[0]!.closest(".cl-window__bar") !== null]).toEqual([1, true]);
  });

  test("going to another session or the start page is the main window's: an ask, and the window stays on its session", async () => {
    const { asks } = await mount({ session: "code-0" });
    // A session window starts with its sidebar put away; the person shows it to reach the list.
    await press("Show the sidebar");
    await press("go code");
    await press("go start");
    expect(asks).toContainEqual({ op: "main", session: "code-1" });
    expect(asks).toContainEqual({ op: "main" });
    expect(selected()).toBe("code-0");
  });

  test("Settings opens over it, and closing Settings shows its session again", async () => {
    await mount({ session: "code-0" });
    await press("Show the sidebar");
    await press("go settings");
    expect(document.querySelector('[data-stub="main:settings"]')).not.toBeNull();
    expect(selected()).toBe("code-0");
  });

  test("its tab's menu offers Move back, which asks the app to move it back", async () => {
    const calls = bridgeCalls;
    const { asks } = await mount({ session: "code-0" });
    fireEvent.contextMenu(document.querySelector('.cl-tab[data-tab="code-0"]')!, { clientX: 10, clientY: 10 });
    await act(() => settle(20));
    const menus = calls("menu");
    expect(JSON.stringify(menus[menus.length - 1])).toContain("Move back to the main window");
    // The test layer's menu picks nothing: nothing is asked.
    expect(asks.some((a) => a.op === "back")).toBe(false);
  });
});

describe("the window's first row", () => {
  const computer = (name: string, link: string) => ({ name, device: `d-${name}`, link, state: "online", os: "macos", hasDisplay: true, agents: [], aliases: [], level: "ask", isMain: link === "self" });
  const names = () => [...document.querySelectorAll(".cl-tab__environment")].map((e) => e.textContent);
  const start = { start: { route: { route: "agent", params: { session: "a" } }, tabs: ["a", "b", "c"] } };

  test("a tab names the session's environment only when it is another one than this computer", async () => {
    await mount(start, [
      s("a", { title: "Here", shellMode: "attached" }),
      s("b", { title: "Here too", shellMode: "attached", attachedComputer: "d-Studio" }),
      s("c", { title: "There", shellMode: "attached", attachedComputer: "d-Laptop" }),
    ], [computer("Studio", "self"), computer("Laptop", "lan")]);
    expect(names()).toEqual(["Laptop"]);
  });

  test("the bar leaves the notices' bell its room while there are notices", async () => {
    const { rerender } = await mount({ notices: true });
    expect(document.querySelector(".cl-window")!.hasAttribute("data-notices")).toBe(true);
    await rerender({ notices: false });
    expect(document.querySelector(".cl-window")!.hasAttribute("data-notices")).toBe(false);
  });

  test("while a card waits the shell draws the bell, and a press goes to the session that waits", async () => {
    const { rerender } = await mount({ start: { route: { route: "agent", params: { session: "code-0" } } }, waiting: [{ id: "code-1", open: "code-1", title: "The panels", since: Date.now() }] });
    const bell = () => document.querySelector<HTMLElement>(".cl-bell__button");
    expect(bell()).not.toBeNull();
    fireEvent.click(bell()!);
    fireEvent.click(document.querySelector<HTMLElement>("[data-waiting-open=code-1]")!);
    await act(() => settle(20));
    expect(selected()).toBe("code-1");
    await rerender({});
    expect(bell()).toBeNull();
  });
});

test("what the person started stands over the window itself, dimmed, with no Settings open; Settings asks it once they are open; Escape or a press beside it lets it wait, and nothing lies over the window", async () => {
  const own = (id: string) => card(id, { kind: "plugin-ok", origin: "user" });
  const approvals = fakeApprovals([own("card-plug"), card("card-bots", { kind: "plugin-ok", origin: "user", wantedByOther: true })]);
  const { rerender } = await mount({ ownCards: ["card-plug", "card-bots", "card-gone"] }, OWN, [], approvals);
  const layers = () => [...document.querySelectorAll<HTMLElement>(".cl-window__dialog:not([hidden])")];
  const asked = () => layers().map((l) => l.querySelector("[data-stub='main:settings']")?.getAttribute("data-own"));
  expect(asked()).toEqual([JSON.stringify(["card-plug"])]);
  // Its Review is the card's own: a press on it reaches it, and the card stays.
  handPress(layers()[0]!.querySelector(".moss-card-review")!);
  await act(() => settle(20));
  expect([reviews, asked()]).toEqual([["card-plug"], [JSON.stringify(["card-plug"])]]);
  await press("go settings");
  expect(asked()).toEqual(["null"]);
  fireEvent.keyDown(layers()[0]!, { key: "Escape" });
  await act(() => settle(20));
  expect(asked()).toEqual([JSON.stringify(["card-plug"])]);
  fireEvent.keyDown(layers()[0]!, { key: "Escape" });
  await act(() => settle(20));
  expect(layers()).toHaveLength(0);
  // Another one comes: that one alone is asked; a press beside it lets it wait too.
  act(() => approvals.set([own("card-plug"), own("card-next")]));
  await rerender({ ownCards: ["card-plug", "card-next"] });
  expect(asked()).toEqual([JSON.stringify(["card-next"])]);
  // (A press that was on its way as the card came was meant for what is under it: the card stays.)
  fireEvent.pointerDown(layers()[0]!);
  await act(() => settle(20));
  expect(asked()).toEqual([JSON.stringify(["card-next"])]);
  await act(() => settle(CARD_SEEN_MS));
  fireEvent.pointerDown(layers()[0]!);
  await act(() => settle(20));
  expect(layers()).toHaveLength(0);
});

test("Settings open in a window are told which of the person's cards are placed in that window", async () => {
  const { rerender } = await mount({ placedCards: ["card-here"] }, OWN);
  await press("go settings");
  const here = () => document.querySelector("[data-stub='main:settings']")?.getAttribute("data-here");
  expect(here()).toBe(JSON.stringify(["card-here"]));
  await rerender({ placedCards: [] });
  expect(here()).toBe("[]");
});

describe("the main window, one place at a time", () => {
  test("a session in a window of its own has no tab here, and the list hears which sessions are in their own windows", async () => {
    const { rerender } = await mount({ start: { route: { route: "agent", params: { session: "code-1" } }, tabs: ["code-1", "code-0"] } });
    expect(tabIds()).toEqual(["code-1", "code-0"]);
    await rerender({ start: { route: { route: "agent", params: { session: "code-1" } }, tabs: ["code-1", "code-0"] }, elsewhere: ["code-0"] });
    expect(tabIds()).toEqual(["code-1"]);
    expect(document.querySelector('[data-stub="sidebar"]')?.getAttribute("data-windows")).toBe(JSON.stringify(["code-0"]));
  });

  test("going to a session in its own window brings that window forward and leaves this window where it is", async () => {
    const { asks } = await mount({ start: { route: { route: "agent", params: { session: "code-1" } } }, elsewhere: ["code-0"] });
    await press("go older");
    expect(asks).toContainEqual({ op: "focus", session: "code-0" });
    expect(selected()).toBe("code-1");
  });

  test("the session shown here going to a window of its own: this window shows its neighbour's tab", async () => {
    const { rerender } = await mount({ start: { route: { route: "agent", params: { session: "code-1" } }, tabs: ["code-1", "code-0"] } });
    await rerender({ start: { route: { route: "agent", params: { session: "code-1" } }, tabs: ["code-1", "code-0"] }, elsewhere: ["code-1"] });
    expect(tabIds()).toEqual(["code-0"]);
    expect(selected()).toBe("code-0");
  });

  test("a shift-click on a tab and the list's shift-click ask to open the session in a window of its own", async () => {
    const { asks } = await mount({ start: { route: { route: "agent", params: { session: "code-1" } }, tabs: ["code-1", "code-0"] } });
    fireEvent.click(document.querySelector('.cl-tab[data-tab="code-0"] .cl-tab__main')!, { shiftKey: true });
    await act(() => settle(20));
    await press("shift older");
    expect(asks.filter((a) => a.op === "open")).toEqual([{ op: "open", session: "code-0" }, { op: "open", session: "code-0" }]);
    expect(selected()).toBe("code-1");
  });

  test("a tab's menu offers Open in its own window", async () => {
    await mount({ start: { route: { route: "agent", params: { session: "code-1" } }, tabs: ["code-1", "code-0"] } });
    fireEvent.contextMenu(document.querySelector('.cl-tab[data-tab="code-0"]')!, { clientX: 10, clientY: 10 });
    await act(() => settle(20));
    const menus = bridgeCalls("menu");
    expect(JSON.stringify(menus[menus.length - 1])).toContain("Open in its own window");
  });

  test("a tab dragged out and let go where nothing took it asks the app to decide (its drop handler)", async () => {
    const { asks } = await mount({ start: { route: { route: "agent", params: { session: "code-1" } }, tabs: ["code-1", "code-0"] } });
    fireEvent.dragEnd(document.querySelector('.cl-tab[data-tab="code-0"]')!, { clientX: -40, clientY: 300 });
    await act(() => settle(20));
    expect(asks).toContainEqual({ op: "drop", session: "code-0", outside: true });
  });
});
