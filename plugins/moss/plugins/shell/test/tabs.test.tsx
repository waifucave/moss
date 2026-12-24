// The strip of session tabs on its own: the fade marks follow the scroll position, a wheel scrolls it sideways, and a newly selected tab scrolls into view.
// happy-dom has no layout, so the sizes the strip reads are given to its elements here.
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { SessionTabs, markOf, tightTabs, type OpenTab } from "../client/SessionTabs";

afterEach(cleanup);

const TABS: OpenTab[] = ["a", "b", "c", "d", "e"].map((id) => ({ id, title: `Tab ${id}` }));
const noop = () => undefined;
const strip = (selected: string | undefined) => <SessionTabs tabs={TABS} selected={selected} startSelected={false} onStart={noop} onSelect={noop} onClose={noop} />;

/** Gives an element the sizes a layout would, with a scrollLeft that holds what is set. */
function sized(el: HTMLElement, sizes: { clientWidth?: number; scrollWidth?: number; offsetLeft?: number; offsetWidth?: number }) {
  let left = 0;
  for (const [k, v] of Object.entries(sizes)) Object.defineProperty(el, k, { configurable: true, get: () => v });
  Object.defineProperty(el, "scrollLeft", { configurable: true, get: () => left, set: (v: number) => { left = v; } });
}

describe("the session tab strip's scroll", () => {
  test("the fade marks follow the scroll position: right at rest, both in the middle, left at the end, none when everything fits", () => {
    const { container } = render(strip("a"));
    const box = container.querySelector<HTMLElement>(".cl-tabs__scroll")!;
    sized(box, { clientWidth: 300, scrollWidth: 900 });
    const marks = () => [box.hasAttribute("data-more-left"), box.hasAttribute("data-more-right")];
    const scrollTo = (x: number) => { act(() => { box.scrollLeft = x; fireEvent.scroll(box); }); };
    scrollTo(0);
    expect(marks()).toEqual([false, true]);
    scrollTo(300);
    expect(marks()).toEqual([true, true]);
    scrollTo(600);
    expect(marks()).toEqual([true, false]);
    sized(box, { clientWidth: 900, scrollWidth: 900 });
    scrollTo(0);
    expect(marks()).toEqual([false, false]);
  });

  test("a wheel that turns up and down scrolls the strip sideways; a sideways swipe is left alone", () => {
    const { container } = render(strip("a"));
    const box = container.querySelector<HTMLElement>(".cl-tabs__scroll")!;
    sized(box, { clientWidth: 300, scrollWidth: 900 });
    fireEvent.wheel(box, { deltaY: 120, deltaX: 0 });
    expect(box.scrollLeft).toBe(120);
    fireEvent.wheel(box, { deltaY: 4, deltaX: 80 });
    expect(box.scrollLeft).toBe(120);
  });

  test("selecting a tab scrolls it into view, from either side", () => {
    const { container, rerender } = render(strip("a"));
    const box = container.querySelector<HTMLElement>(".cl-tabs__scroll")!;
    sized(box, { clientWidth: 300, scrollWidth: 900 });
    sized(container.querySelector<HTMLElement>('.cl-tab[data-tab="e"]')!, { offsetLeft: 720, offsetWidth: 180 });
    sized(container.querySelector<HTMLElement>('.cl-tab[data-tab="b"]')!, { offsetLeft: 180, offsetWidth: 180 });
    rerender(strip("e"));
    expect(box.scrollLeft).toBe(600);
    rerender(strip("b"));
    expect(box.scrollLeft).toBe(180);
  });

  test("tabs get narrower together only where that shows all of them; more than that go on past the row's end at their usual width", () => {
    // Three beside a panel in a window 1024 wide.
    expect([tightTabs(290, 3), tightTabs(364, 3), tightTabs(268, 3), tightTabs(267, 3)]).toEqual([true, false, true, false]);
    expect(tightTabs(700, 9)).toBe(false);
    const { container } = render(strip("a"));
    const box = container.querySelector<HTMLElement>(".cl-tabs__scroll")!;
    sized(box, { clientWidth: 470, scrollWidth: 608 });
    fireEvent.scroll(box);
    expect(box.hasAttribute("data-tight")).toBe(true);
  });

  test("a tab's mark is what the sidebar's row says", () => {
    expect(markOf({ status: "idle" })).toBeUndefined();
    expect(markOf({ status: "prompting" })).toBe("running");
    expect(markOf({ status: "idle", needsYou: { cards: 1, questions: 0 } })).toBe("needs-you");
    expect(markOf({ status: "failed" })).toBe("failed");
  });
});
