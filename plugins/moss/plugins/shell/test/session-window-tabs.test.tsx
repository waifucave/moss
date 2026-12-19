// A session in a window of its own, as the tab strip offers it: a shift-click and the tab's menu ask for the window, a tab dragged
// and let go where nothing took it asks the app to decide (the drop's own decision is the main process's, session-windows.ts), and
// a session window's bar holds its one tab, with no start tab and no close mark.
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { SessionTabs, dropEndedOutside, type OpenTab } from "../client/SessionTabs";

afterEach(cleanup);

const TABS: OpenTab[] = ["a", "b"].map((id) => ({ id, title: `Tab ${id}` }));
const noop = () => undefined;

describe("the tab strip's ways into a window of its own", () => {
  test("a shift-click on a tab asks for its session's window and does not select it; a plain click selects", () => {
    const asked: string[] = [];
    const selected: string[] = [];
    const { container } = render(<SessionTabs tabs={TABS} selected="a" startSelected={false} onStart={noop} onSelect={(id) => selected.push(id)} onClose={noop} onOpenWindow={(id) => asked.push(id)} />);
    const b = container.querySelector<HTMLElement>('.cl-tab[data-tab="b"] .cl-tab__main')!;
    fireEvent.click(b, { shiftKey: true });
    expect(asked).toEqual(["b"]);
    expect(selected).toEqual([]);
    fireEvent.click(b);
    expect(selected).toEqual(["b"]);
  });

  test("a secondary click opens the tab's menu at the pointer", () => {
    const menus: { id: string; at: { x: number; y: number } }[] = [];
    const { container } = render(<SessionTabs tabs={TABS} selected="a" startSelected={false} onStart={noop} onSelect={noop} onClose={noop} onMenu={(id, at) => menus.push({ id, at })} />);
    fireEvent.contextMenu(container.querySelector<HTMLElement>('.cl-tab[data-tab="a"]')!, { clientX: 40, clientY: 12 });
    expect(menus).toEqual([{ id: "a", at: { x: 40, y: 12 } }]);
  });

  test("a tab is draggable once the app takes drops; a drag that ends where nothing took it is the app's to decide", () => {
    const drops: { id: string; outside: boolean }[] = [];
    const { container } = render(<SessionTabs tabs={TABS} selected="a" startSelected={false} onStart={noop} onSelect={noop} onClose={noop} onDropOut={(id, outside) => drops.push({ id, outside })} />);
    const tab = container.querySelector<HTMLElement>('.cl-tab[data-tab="a"]')!;
    expect(tab.getAttribute("draggable")).toBe("true");
    fireEvent.dragEnd(tab, { clientX: -30, clientY: 200 });
    // A drop nothing took, past the viewport (or with no point the page can read): outside, the main process decides by the pointer.
    expect(drops).toEqual([{ id: "a", outside: true }]);
  });

  test("the page's own word for a drop outside its window: past the viewport, or no point at all", () => {
    const view = { width: 1280, height: 800 };
    expect(dropEndedOutside({ x: -10, y: 300, screenX: 90, screenY: 400 }, view)).toBe(true);
    expect(dropEndedOutside({ x: 1400, y: 300, screenX: 1500, screenY: 400 }, view)).toBe(true);
    expect(dropEndedOutside({ x: 0, y: 0, screenX: 0, screenY: 0 }, view)).toBe(true);
    expect(dropEndedOutside({ x: Number.NaN, y: Number.NaN, screenX: Number.NaN, screenY: Number.NaN }, view)).toBe(true);
    expect(dropEndedOutside({ x: undefined as unknown as number, y: undefined as unknown as number, screenX: 0, screenY: 0 }, view)).toBe(true);
    expect(dropEndedOutside({ x: 300, y: 20, screenX: 400, screenY: 120 }, view)).toBe(false);
  });

  test("a session window's bar: its one tab, no start tab, no close mark, no shift-click", () => {
    const asked: string[] = [];
    const { container } = render(<SessionTabs tabs={[TABS[0]!]} single selected="a" startSelected={false} onStart={noop} onSelect={noop} onClose={noop} onOpenWindow={(id) => asked.push(id)} />);
    expect(container.querySelector(".cl-tab--start")).toBeNull();
    expect(container.querySelector(".cl-tab__close")).toBeNull();
    expect(container.querySelectorAll(".cl-tab[data-tab]").length).toBe(1);
    fireEvent.click(container.querySelector<HTMLElement>('.cl-tab[data-tab="a"] .cl-tab__main')!, { shiftKey: true });
    expect(asked).toEqual([]);
  });
});
