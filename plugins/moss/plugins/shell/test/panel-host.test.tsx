import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { ReactElement, ReactNode } from "react";
import { PanelHost } from "../client/PanelHost";
import { firstOf, type PanelOption, PanelOptions } from "../client/PanelOptions";
import { FULL_SLOT, layoutFor, LIST_SLOT, listComes, PanelTabRow, revealFront, roomOf, TAB_GAP, TAB_ICON, TAB_READABLE, wholeWidth } from "../client/PanelTabRow";
import { belongsIn, PanelToggles } from "../client/PanelToggles";
import * as T from "../client/panel-tabs";
import type { PanelView } from "../client/panel-types";

afterEach(cleanup);

/** The host reads the core's notices of held frames (the close guard), so it renders in a test layer of its own, not in whatever
 *  layer an earlier test file in the same process left set up. */
const host = (ui: ReactElement) => render(ui, { wrapper: ({ children }: { children?: ReactNode }) => <TestLayer runtime={runtimeWith({})}>{children}</TestLayer> });

const none = () => undefined;
const props = { shown: false, onShortcut: none, onPanel: none };

describe("the bar", () => {
  test("with the panel closed: four shortcuts in full and one panel button; a press reaches the host", () => {
    const onShortcut = mock((_id: string) => undefined);
    const onPanel = mock(() => undefined);
    render(<PanelToggles kind="coding" shortcuts={["terminal", "diff", "files", "browser"]} shown={false} onShortcut={onShortcut} onPanel={onPanel} />);
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Terminal", "Changes", "Files", "Browser", "Panel"]);
    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));
    expect(onShortcut).toHaveBeenCalledWith("terminal");
    fireEvent.click(screen.getByRole("button", { name: "Panel" }));
    expect(onPanel).toHaveBeenCalledTimes(1);
  });

  test("the session column has a button of its own, first, pressed while it shows", () => {
    const onToggle = mock(() => undefined);
    render(<PanelToggles kind="coding" shortcuts={["terminal"]} shown={false} onShortcut={none} onPanel={none} column={{ open: true, onToggle }} />);
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Session", "Terminal", "Panel"]);
    expect(screen.getByRole("button", { name: "Session" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Session" }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  test("a button that arrives late takes the room held for it: every button drawn keeps its place in the row, a slot that ends up empty moves none while the pointer is on the bar, and the panel button never moves", () => {
    const places = () => [...document.querySelectorAll(".cl-panel-toggles > *")].map((e) => e.getAttribute("aria-label") ?? `slot:${e.getAttribute("data-slot")}`);
    const first = render(<PanelToggles kind="coding" shortcuts={[]} shown={false} onShortcut={none} onPanel={none} loading column={{ open: false, onToggle: none }} />);
    expect(places()).toEqual(["Session", "slot:terminal", "slot:diff", "slot:files", "slot:browser", "Panel"]);
    first.unmount();
    // The browser arrives first, then the files, then the terminal and the changes: in any order, each lands where its room was.
    for (const have of [["browser"], ["browser", "files"], ["files", "browser", "terminal"], ["terminal", "diff", "files", "browser"]] as const) {
      const view = render(<PanelToggles kind="coding" shortcuts={have} shown={false} onShortcut={none} onPanel={none} loading column={{ open: false, onToggle: none }} />);
      const now = places();
      expect(now).toHaveLength(6);
      expect(now.at(-1)).toBe("Panel");
      expect(now[0]).toBe("Session");
      for (const [i, name] of ["Terminal", "Changes", "Files", "Browser"].entries()) {
        const id = ["terminal", "diff", "files", "browser"][i]!;
        expect(now[i + 1]).toBe(have.includes(id as never) ? name : `slot:${id}`);
      }
      view.unmount();
    }
    // A slot that ends up empty (nothing fills the files panel) does not move a drawn button when the last answer lands: it is kept until the session changes.
    const tree = (props: { loading: boolean; roomKey: string }) => <PanelToggles kind="coding" shortcuts={["terminal", "diff", "browser"]} shown={false} onShortcut={none} onPanel={none} column={{ open: false, onToggle: none }} {...props} />;
    const view = render(tree({ loading: true, roomKey: "a" }));
    expect(places()).toEqual(["Session", "Terminal", "Changes", "slot:files", "Browser", "Panel"]);
    view.rerender(tree({ loading: false, roomKey: "a" }));
    expect(places()).toEqual(["Session", "Terminal", "Changes", "slot:files", "Browser", "Panel"]);
    // Another session: the room starts over, and with everything answered at once there is no gap.
    view.rerender(tree({ loading: false, roomKey: "b" }));
    expect(places()).toEqual(["Session", "Terminal", "Changes", "Browser", "Panel"]);
  });

  test("with the panel open the shortcuts are not drawn, and the panel button is pressed", () => {
    render(<PanelToggles kind="coding" shortcuts={["terminal"]} shown onShortcut={none} onPanel={none} />);
    expect(screen.queryByRole("button", { name: "Terminal" })).toBeNull();
    // Its own sign stands in the panel's row then.
    expect(screen.queryByRole("button", { name: "Panel" })).toBeNull();
  });

  test("a bot's tab never offers the terminal, the changes or the files, even when the host asks", () => {
    render(<PanelToggles kind="bot" shortcuts={["session", "terminal", "diff", "files", "browser"]} {...props} />);
    for (const name of ["Terminal", "Changes", "Files"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.getByRole("button", { name: "Browser" })).toBeTruthy();
  });
});

describe("the row, the options page and the host", () => {
  const model = T.openTab(T.openTab(T.EMPTY_TABS, "terminal"), "files");
  const look = (t: T.PanelTab) => ({ title: t.kind === "files" ? "Files" : "Terminal", icon: <i /> });

  test("the row draws a tab for each panel, the front one selected, with a close mark and a + for the options page", () => {
    const onFront = mock((_id: string) => undefined);
    const onClose = mock((_id: string) => undefined);
    const onNew = mock(() => undefined);
    render(<PanelTabRow model={model} look={look} onFront={onFront} onClose={onClose} onNew={onNew} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Terminal", "Files"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true"]);
    fireEvent.click(tabs[0]!);
    expect(onFront).toHaveBeenCalledWith("terminal");
    fireEvent.click(screen.getByRole("button", { name: "Close Files" }));
    expect(onClose).toHaveBeenCalledWith("files");
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  /** Gives the row the width a layout would. */
  const widthed = (px: number, ui: ReactElement) => {
    const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => px });
    try { return render(ui); } finally { if (was) Object.defineProperty(HTMLElement.prototype, "clientWidth", was); else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth; }
  };
  const TYPES = [{ id: "terminal", title: "Terminal", icon: <i /> }, { id: "diff", title: "Changes", icon: <i /> }, { id: "files", title: "Files", icon: <i /> }];
  const row = (extra: Partial<Parameters<typeof PanelTabRow>[0]> = {}) => <PanelTabRow model={model} look={look} onFront={none} onClose={none} onNew={none} types={TYPES} {...extra} />;

  test("the room decides: readable tabs, then icon-only tabs; a title is never cut below six letters", () => {
    // Two tabs need 2 x TAB_READABLE and a gap after each; + and padding 52.
    const need = 2 * (TAB_READABLE + TAB_GAP);
    expect(layoutFor(900, 2)).toEqual({ compact: false, icons: [] });
    expect(layoutFor(need + 52, 2)).toEqual({ compact: false, icons: [] });
    // One readable and one icon fit: the first keeps its name, the second is its icon.
    expect(layoutFor(need + 51, 2)).toEqual({ compact: false, icons: [1] });
    expect(layoutFor(2 * (TAB_ICON + TAB_GAP) + 52, 2)).toEqual({ compact: true, icons: [0, 1] });
    expect(layoutFor(undefined, 9)).toEqual({ compact: false, icons: [] });
  });

  test("the full-area button takes its slot out of the room the tabs share, and says what a press does", () => {
    const need = 2 * (TAB_READABLE + TAB_GAP);
    expect(layoutFor(need + 52, 2, -1, FULL_SLOT)).toEqual({ compact: false, icons: [1] });
    expect(layoutFor(need + 52 + FULL_SLOT, 2, -1, FULL_SLOT)).toEqual({ compact: false, icons: [] });
  });

  test("a row with the button draws it last, at the row's right end; a press asks for the other way, and the label and icon follow the state", () => {
    const onFull = mock(() => undefined);
    const { container, rerender } = render(row({ onFull, full: false }));
    const tabs = container.querySelector(".cl-panel-tabs")!;
    const button = screen.getByRole("button", { name: "Fill the window with the panel" });
    expect([...tabs.querySelectorAll("button")].at(-1) === button).toBe(true);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    const fillIcon = button.querySelector("svg")?.getAttribute("data-moss-icon");
    expect(fillIcon).toBe("expand");
    fireEvent.click(button);
    expect(onFull).toHaveBeenCalledTimes(1);
    rerender(row({ onFull, full: true }));
    const back = screen.getByRole("button", { name: "Back to the conversation and the panel" });
    expect(back.getAttribute("aria-pressed")).toBe("true");
    expect(back.querySelector("svg")?.getAttribute("data-moss-icon")).toBe("collapse");
  });

  test("a waiting question turns the button off, and the way back stays open", () => {
    const onFull = mock(() => undefined);
    const { rerender } = render(row({ onFull, fullBlocked: true }));
    const off = screen.getByRole("button", { name: "A question is waiting in the conversation" }) as HTMLButtonElement;
    expect(off.disabled).toBe(true);
    rerender(row({ onFull, fullBlocked: true, full: true }));
    expect((screen.getByRole("button", { name: "Back to the conversation and the panel" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("no handler, no button", () => {
    render(row());
    expect(document.querySelector("[data-panel-expand]")).toBeNull();
  });

  test("names use the room before any goes: at every width, no tab is its icon while the named ones could spare a readable name's room", () => {
    for (const tabs of [3, 5, 7, 9]) {
      for (let room = 1400; room >= 60; room -= 7) {
        const { icons } = layoutFor(room, tabs, 2);
        const named = tabs - icons.length;
        const avail = room - 52 - tabs * TAB_GAP;
        // What the row needs for what it draws fits (or nothing can be named), and one more name would not.
        if (named > 0) expect([tabs, room, named * TAB_READABLE + icons.length * TAB_ICON <= avail]).toEqual([tabs, room, true]);
        if (icons.length > 0) expect([tabs, room, (named + 1) * TAB_READABLE + (icons.length - 1) * TAB_ICON > avail]).toEqual([tabs, room, true]);
        // The tab in front keeps its name while any does; the rest keep theirs from the left.
        if (named > 0) expect([tabs, room, icons.includes(2)]).toEqual([tabs, room, false]);
        const keptOthers = [...Array(tabs).keys()].filter((i) => i !== 2 && !icons.includes(i));
        expect(keptOthers).toEqual([...Array(tabs).keys()].filter((i) => i !== 2).slice(0, keptOthers.length));
      }
    }
  });

  test("the tab in front keeps its whole name while the row has the room: the others go to their icons first, and it never takes more than those leave", () => {
    const front = 220, others = 2 * TAB_READABLE, rest = 52 + 3 * TAB_GAP;
    expect(layoutFor(front + others + rest, 3, 1, 0, front)).toEqual({ compact: false, icons: [] });
    expect(layoutFor(front + others + rest - 1, 3, 1, 0, front)).toEqual({ compact: false, icons: [2] });
    expect(layoutFor(front + 2 * TAB_ICON + rest, 3, 1, 0, front)).toEqual({ compact: false, icons: [0, 2] });
    // Less than its name and two icons: it keeps the rest of the room, and its name fades there.
    expect(layoutFor(TAB_READABLE + 2 * TAB_ICON + rest, 3, 1, 0, front)).toEqual({ compact: false, icons: [0, 2] });
    expect(layoutFor(TAB_READABLE + 2 * TAB_ICON + rest - 1, 3, 1, 0, front)).toEqual({ compact: true, icons: [0, 1, 2] });
    // What it takes is its width now and what its name lacks (of one in two parts, what each lacks).
    const tab = document.createElement("div");
    tab.innerHTML = '<span class="cl-tab__title cl-tab__title--split"><span class="cl-tab__stem"></span><span class="cl-tab__tail"></span></span>';
    const sized = (e: Element, o: Record<string, number>) => { for (const [k, value] of Object.entries(o)) Object.defineProperty(e, k, { value }); };
    sized(tab, { offsetWidth: 140 }); sized(tab.children[0]!, { scrollWidth: 300, clientWidth: 90 }); sized(tab.querySelector(".cl-tab__stem")!, { scrollWidth: 110, clientWidth: 40 }); sized(tab.querySelector(".cl-tab__tail")!, { scrollWidth: 50, clientWidth: 50 });
    expect(wholeWidth(tab)).toBe(210);
  });

  /** The row with names of which those in `cut` do not fit, as a layout would measure them. */
  const withCut = (px: number, cut: readonly string[], ui: ReactElement) => {
    const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollWidth");
    Object.defineProperty(HTMLElement.prototype, "scrollWidth", { configurable: true, get(this: HTMLElement) { return cut.includes(this.textContent ?? "") ? px + 40 : px; } });
    try { return widthed(px, ui); } finally { if (was) Object.defineProperty(HTMLElement.prototype, "scrollWidth", was); else delete (HTMLElement.prototype as { scrollWidth?: number }).scrollWidth; }
  };

  test("the list's arrow comes when a name is cut or a tab is its icon alone, right after the last tab and before +; with short names, or one tab, there is none", () => {
    expect([listComes(1, 0, 0), listComes(2, 0, 0), listComes(1, 0, 1), listComes(3, 0, 1), listComes(3, 1, 0)]).toEqual([false, false, false, true, true]);
    const arrow = () => document.querySelector<HTMLElement>("[data-open-tabs]");
    widthed(900, row());
    expect(arrow()).toBeNull();
    cleanup();
    withCut(900, ["Terminal"], row({ onHide: none }));
    const strip = document.querySelector(".cl-panel-tabs")!;
    expect([...strip.children].map((e) => e.className.split(" ")[0])).toEqual(["cl-tab", "cl-tab", "cl-panel-tabs__new-wrap", "cl-panel-tabs__end"]);
    // One group that stays in view: the arrow, then +, of one size.
    const wrap = strip.querySelector(".cl-panel-tabs__new-wrap")!;
    expect([...wrap.querySelectorAll("button")].map((b) => [b.className, b.getAttribute("aria-label")])).toEqual([["cl-panel-tabs__new", "Panel tabs"], ["cl-panel-tabs__new", "New tab"]]);
    expect(strip.querySelector(".cl-panel-tabs__end")!.contains(arrow())).toBe(false);
    expect((strip as HTMLElement).style.getPropertyValue("--cl-row-list")).toBe(`${LIST_SLOT}px`);
    cleanup();
    // Two tabs with room for one name: the other is its icon, and the arrow is there.
    widthed(2 * (TAB_READABLE + TAB_GAP) + 51, row());
    expect(arrow()).not.toBeNull();
  });

  test("a tab whose name was cut and is closed takes the arrow with it", () => {
    let three = T.EMPTY_TABS;
    for (const kind of ["terminal", "diff", "files"]) three = T.openTab(three, kind);
    const names = (m: T.PanelTabs) => <PanelTabRow model={m} look={(t) => ({ title: t.kind, icon: <i /> })} onFront={none} onClose={none} onNew={none} />;
    const { rerender } = withCut(900, ["diff"], names(three));
    expect(document.querySelector("[data-open-tabs]")).not.toBeNull();
    rerender(names(T.closeTab(three, three.tabs[1]!.id)));
    expect(document.querySelector("[data-open-tabs]")).toBeNull();
  });

  test("the list of a narrow row names and selects the open tabs in their order", () => {
    const onFront = mock((_id: string) => undefined);
    widthed(182, row({ onFront }));
    fireEvent.click(screen.getByRole("button", { name: "Panel tabs" }));
    const items = screen.getAllByRole("menuitemradio");
    expect(items.map((e) => [e.querySelector(".cl-menu__label")?.textContent, e.getAttribute("aria-checked")])).toEqual([["Terminal", "false"], ["Files", "true"]]);
    fireEvent.click(items[0]!);
    expect(onFront).toHaveBeenCalledWith("terminal");
    expect(document.querySelectorAll(".cl-panel-tabs__list")).toHaveLength(0);
  });

  test("a row too narrow for every name draws the rest as icons, one pill at a time", () => {
    // Five tabs in 450 px, including the list button: 450 - 52 - 5 x 2 - 32 leaves 356 px.
    let five = T.EMPTY_TABS;
    for (const kind of ["terminal", "diff", "files", "browser", "office#sheets"]) five = T.openTab(five, kind);
    five = T.front(five, five.tabs[3]!.id);
    widthed(450, <PanelTabRow model={five} look={(t) => ({ title: `Tab ${t.kind}`, icon: <i /> })} onFront={none} onClose={none} onNew={none} />);
    const pills = [...document.querySelectorAll(".cl-panel-tabs [data-panel-tab]")];
    const frontAt = five.tabs.findIndex((t) => t.id === five.front);
    // One name (the front tab's) and four icons. One more name would need 372 px.
    expect(pills.filter((p) => p.hasAttribute("data-compact"))).toHaveLength(4);
    expect(pills[frontAt]!.hasAttribute("data-compact")).toBe(false);
    expect(pills.map((p) => p.hasAttribute("data-compact"))).toEqual(five.tabs.map((_, i) => layoutFor(450, 5, frontAt, LIST_SLOT).icons.includes(i)));
  });

  test("the room kept for the window's own buttons is no room of the tabs': a narrow panel's one tab is its icon there, and keeps its name without them", () => {
    const one = T.openTab(T.EMPTY_TABS, "files");
    const signs = { onHide: none, onFull: none, onTools: none, float: { on: false } };
    // The panel at 380: 8 px at each side, and 138 more at the right where Windows draws the window's buttons.
    const drawn = (right: number, px: number) => {
      const style = document.createElement("style");
      style.textContent = `.cl-panel-tabs { padding: 0 ${8 + right}px 2px 8px; }`;
      document.head.append(style);
      try {
        const { container, unmount } = widthed(px, row({ model: one, ...signs }));
        const icon = container.querySelector("[data-panel-tab]")!.hasAttribute("data-compact");
        unmount();
        return icon;
      } finally { style.remove(); }
    };
    expect([drawn(0, 380), drawn(138, 380), drawn(138, 380 + 138)]).toEqual([false, true, false]);
    const el = document.createElement("div");
    Object.defineProperty(el, "clientWidth", { value: 380 });
    el.style.cssText = "padding: 0 146px 2px 8px";
    document.body.append(el);
    expect(roomOf(el)).toBe(242);
    el.remove();
  });

  test("more tabs than fit: the one in front is scrolled clear of the + and the signs, one that is clear stays put, and a wheel moves the row", () => {
    // 378 px from 646: 146 at the right for the window's buttons, 100 of signs and the + leave 654 to 742 for the tabs.
    const at = (left: number, scrolled = 0) => {
      const el = document.createElement("div");
      el.style.cssText = "padding: 0 146px 2px 8px";
      // (As the row draws it: TabPill's mark of the panel's tab in front.)
      el.innerHTML = '<div class="cl-tab" data-active=""></div>';
      Object.defineProperty(el, "clientWidth", { value: 378 });
      el.getBoundingClientRect = () => ({ left: 646, right: 1024 }) as DOMRect;
      (el.firstElementChild as HTMLElement).getBoundingClientRect = () => ({ left, right: left + 44 }) as DOMRect;
      let x = scrolled;
      Object.defineProperty(el, "scrollLeft", { get: () => x, set: (v: number) => { x = v; } });
      document.body.append(el);
      revealFront(el, 100);
      el.remove();
      return x;
    };
    expect([at(654), at(698), at(746), at(792), at(608, 88)]).toEqual([0, 0, 48, 94, 42]);
    const { container } = widthed(300, row());
    const strip = container.querySelector<HTMLElement>("[data-panel-tab-row]")!;
    let x = 0;
    Object.defineProperty(strip, "scrollLeft", { configurable: true, get: () => x, set: (v: number) => { x = v; } });
    fireEvent.wheel(strip, { deltaY: 40, deltaX: 0 });
    fireEvent.wheel(strip, { deltaY: 3, deltaX: 30 });
    expect(x).toBe(40);
  });

  test("the row draws no shortcuts (they are the bar's, while the panel is closed); a press on + opens the picker", () => {
    const onNew = mock(() => undefined);
    widthed(900, row({ onNew }));
    expect(document.querySelectorAll(".cl-panel-tabs [data-shortcut]")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "New tab" }));
    expect(onNew).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("the + menu by keyboard: Enter, Space or the down arrow opens it on its first type; the arrows move; Escape closes it and gives the focus back", () => {
    const onPick = mock((_id: string) => undefined);
    const onNew = mock(() => undefined);
    render(row({ onPick, onNew }));
    const plus = screen.getByRole("button", { name: "New tab" });
    expect(plus.getAttribute("aria-haspopup")).toBe("menu");
    for (const key of ["Enter", " ", "ArrowDown"]) {
      plus.focus();
      fireEvent.keyDown(plus, { key });
      expect([key, screen.getByRole("menu", { name: "Tab types" }) !== null, plus.getAttribute("aria-expanded")]).toEqual([key, true, "true"]);
      expect([key, document.activeElement?.textContent]).toEqual([key, "Terminal"]);
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      expect([key, screen.queryByRole("menu")]).toEqual([key, null]);
      expect(document.activeElement).toBe(plus);
    }
    expect(onNew).not.toHaveBeenCalled();
    fireEvent.keyDown(plus, { key: "Enter" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("Changes");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    // Past the first, round to the last: the picker itself.
    expect(document.activeElement?.textContent).toBe("All tab types");
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.click(document.activeElement!);
    expect(onPick).toHaveBeenCalledWith("diff");
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.keyDown(plus, { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("menuitem", { name: "All tab types" }));
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  test("the picker is a tab of its own while no panel tab is in front; its close mark goes back", () => {
    const onClosePicker = mock(() => undefined);
    render(<PanelTabRow model={T.showOptions(model)} look={look} onFront={none} onClose={none} onNew={none} onClosePicker={onClosePicker} />);
    const picker = document.querySelector("[data-panel-picker] [role=tab]")!;
    expect(picker.getAttribute("aria-selected")).toBe("true");
    expect(picker.textContent).toBe("New tab");
    // Not one of the panel's own tabs (the rows that find a panel's tab by its title read [data-panel-tab]).
    expect([...document.querySelectorAll("[data-panel-tab] [role=tab]")].map((t) => t.textContent)).toEqual(["Terminal", "Files"]);
    fireEvent.click(screen.getByRole("button", { name: "Close New tab" }));
    expect(onClosePicker).toHaveBeenCalledTimes(1);
    expect(T.closeOptions(T.showOptions(model)).front).toBe(model.front);
    expect(T.closeOptions(T.showOptions(T.EMPTY_TABS)).shown).toBe(false);
    // With nothing open the row has the + and no tab.
    cleanup();
    render(<PanelTabRow model={T.showOptions(T.EMPTY_TABS)} look={look} onFront={none} onClose={none} onNew={none} onClosePicker={onClosePicker} />);
    expect(screen.queryAllByRole("tab")).toEqual([]);
    expect(screen.getByRole("button", { name: "New tab" })).toBeTruthy();
  });

  test("a panel tab and a session tab are one component: the same pill, its name, its close mark", () => {
    render(row());
    const pills = [...document.querySelectorAll(".cl-panel-tabs [data-panel-tab]")];
    for (const p of pills) {
      expect(p.hasAttribute("data-pill")).toBe(true);
      expect(p.classList.contains("cl-tab")).toBe(true);
      expect(p.querySelector(":scope > button.cl-tab__main[role=tab] .cl-tab__title")).not.toBeNull();
      expect(p.querySelector(":scope > button.cl-tab__close")).not.toBeNull();
    }
  });

  test("too narrow for readable titles: each tab is its icon alone, named on hover and for a screen reader", () => {
    widthed(100, row());
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["", ""]);
    expect(tabs.map((t) => t.getAttribute("aria-label"))).toEqual(["Terminal", "Files"]);
    expect(tabs.map((t) => t.getAttribute("title"))).toEqual(["Terminal", "Files"]);
  });

  test("tabs drag to reorder, and the arrow keys move the front", () => {
    const onReorder = mock((_id: string, _to: number) => undefined);
    const onFront = mock((_id: string) => undefined);
    render(<PanelTabRow model={model} look={look} onFront={onFront} onClose={none} onNew={none} onReorder={onReorder} />);
    const [terminal, files] = [...document.querySelectorAll<HTMLElement>("[data-panel-tab]")];
    fireEvent.dragStart(files!);
    fireEvent.drop(terminal!);
    expect(onReorder).toHaveBeenCalledWith("files", 0);
    fireEvent.keyDown(screen.getByRole("tab", { name: "Files" }), { key: "ArrowLeft" });
    expect(onFront).toHaveBeenCalledWith("terminal");
  });

  test("the options page lists what it is given, each a press that opens it, and the session column's toggle", () => {
    const onOpen = mock((_id: string) => undefined);
    const onToggle = mock(() => undefined);
    render(<PanelOptions options={[{ id: "terminal", title: "Terminal", icon: <i /> }, { id: "p#x", title: "Notes", icon: <i /> }]} onOpen={onOpen} column={{ open: false, onToggle }} />);
    fireEvent.click(document.querySelector('[data-panel-option="p#x"]')!);
    expect(onOpen).toHaveBeenCalledWith("p#x");
    fireEvent.click(document.querySelector('[data-panel-option="session"]')!);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  test("a long list shows the app's own panels and a row More, which opens the rest in its place; a short one shows them all", () => {
    const own: PanelOption[] = ["diff", "browser", "files", "terminal", "tasks"].map((id) => ({ id, title: id, icon: <i /> }));
    const added: PanelOption[] = Array.from({ length: 7 }, (_, i) => ({ id: `p#${i}`, title: `Panel ${i}`, icon: <i />, ...(i === 3 ? {} : { later: true }) }));
    const shown = () => [...document.querySelectorAll("[data-panel-option]")].map((e) => e.getAttribute("data-panel-option"));
    render(<PanelOptions options={[...own, ...added]} onOpen={none} column={{ open: false, onToggle: none }} />);
    expect(shown()).toEqual(["diff", "browser", "files", "terminal", "tasks", "p#3"]);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(shown()).toEqual(["diff", "browser", "files", "terminal", "tasks", "p#3", "p#0", "p#1", "p#2", "p#4", "p#5", "p#6", "session"]);
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    expect(document.activeElement!.getAttribute("data-panel-option")).toBe("p#0");
    cleanup();
    // The + menu lists the same: its last row leads to the page with the rest.
    expect([firstOf([...own, ...added]).map((o) => o.id), firstOf([...own, ...added.slice(0, 3)]).length]).toEqual([["diff", "browser", "files", "terminal", "tasks", "p#3"], 8]);
    render(<PanelOptions options={[...own, ...added.slice(0, 3)]} onOpen={none} />);
    expect(shown().length).toBe(8);
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
  });

  test("a panel no installed plugin fills shows the host's placeholder, which says so", () => {
    const onFindPlugin = mock((_id: string) => undefined);
    host(<PanelHost kind="coding" views={[{ id: "browser", title: "Browser" }]} front="browser" row={null} options={null} onFindPlugin={onFindPlugin} />);
    expect(screen.getByText("No plugin shows the browser here yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Find a plugin" }));
    expect(onFindPlugin).toHaveBeenCalledWith("browser");
  });

  test("the front tab shows, the others stay drawn but hidden; no tab in front shows the options page; a view can bring its own header", () => {
    const views: PanelView[] = [
      { id: "browser", title: "Browser", content: (header) => <p>{header ? "has a header slot" : "page"}</p> },
      { id: "terminal", title: "Terminal", content: <p>shell</p> },
      { id: "files", title: "Files", content: <p>never shown</p> },
    ];
    const hidden = () => [...document.querySelectorAll<HTMLElement>(".cl-panel__view")].map((v) => `${v.getAttribute("data-view")}:${v.hasAttribute("hidden") ? "hidden" : "shown"}`);
    const first = host(<PanelHost kind="coding" views={views} front="terminal" row={<b>row</b>} options={<i data-options />} />);
    expect(hidden()).toEqual(["browser:hidden", "terminal:shown", "files:hidden"]);
    expect(document.querySelector("[data-options]")).toBeNull();
    first.unmount();
    host(<PanelHost kind="coding" views={views} front={null} options={<i data-options />} row={<b>row</b>} />);
    expect(document.querySelector("[data-options]")).not.toBeNull();
    expect(hidden()).toEqual(["browser:hidden", "terminal:hidden", "files:hidden"]);
  });

  test("a view marked onlyFront is drawn only while in front, and one view can serve several tabs", () => {
    const views: PanelView[] = [{ id: "browser", title: "Browser", onlyFront: true, covers: ["browser:1", "browser:2"], content: <p>a page</p> }, { id: "terminal", title: "Terminal", content: <p>shell</p> }];
    const first = host(<PanelHost kind="coding" views={views} front="browser:2" row={null} options={null} />);
    expect(screen.getByText("a page")).toBeTruthy();
    first.unmount();
    host(<PanelHost kind="coding" views={views} front="terminal" row={null} options={null} />);
    expect(screen.queryByText("a page")).toBeNull();
    expect(screen.getByText("shell")).toBeTruthy();
  });

  test("in a bot's tab, the terminal, the changes and the files are never drawn; its agent and the browser are", () => {
    host(
      <PanelHost
        kind="bot"
        views={[
          { id: "files", title: "Files", content: <p>a folder</p> },
          { id: "terminal", title: "Terminal", content: <p>a shell</p>, sessions: ["coding", "bot"] },
          { id: "diff", title: "Changes", content: <p>a diff</p> },
          { id: "agent:agent-export", title: "Fix the CSV export's dates", content: <p>the agent</p> },
          { id: "browser", title: "Browser", content: <p>a page</p> },
        ]}
        front="browser"
        row={null}
        options={null}
      />,
    );
    for (const text of ["a folder", "a shell", "a diff"]) expect(screen.queryByText(text)).toBeNull();
    expect(screen.getByText("the agent")).toBeTruthy();
    expect(screen.getByText("a page")).toBeTruthy();
  });

  test("a view's own kinds count, but never let a code-only panel into a bot's tab", () => {
    expect(belongsIn({ id: "notes", sessions: ["coding"] }, "bot")).toBe(false);
    expect(belongsIn({ id: "notes", sessions: ["coding"] }, "coding")).toBe(true);
    expect(belongsIn({ id: "notes" }, "bot")).toBe(true);
    expect(belongsIn({ id: "files", sessions: ["bot"] }, "bot")).toBe(false);
    expect(belongsIn({ id: "files" }, "coding")).toBe(true);
  });
});
