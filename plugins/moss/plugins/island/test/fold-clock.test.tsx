// The island's untouched time for a card (`readSeconds`, 12 s for a plugin's approval) counts from when the card is FIRST SHOWN, which for a card whose sealed frames
// arrive late (the app's real kit holds it back until they are whole) is not when it arrived: a card must never fold into the strip before a person could have seen it.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { useEffect, useState, type ReactElement } from "react";
import { mockSealedKit } from "../src/mock-kit";
import { SEALED, APPROVAL, APPROVAL_2, NOTCH } from "../src/fixtures";
import type { IslandCard } from "../src/model/cards";
import { Island, type IslandTimers } from "../src/ui/Island";
import { SealedKitContext, type SealedCardKit } from "../src/ui/sealed";

afterEach(cleanup);

function clock() {
  let now = 0;
  let seq = 0;
  const timeouts = new Map<number, { at: number; fn: () => void }>();
  const frames = new Map<number, () => void>();
  const timers: IslandTimers = {
    now: () => now,
    setTimeout: (fn, ms) => { timeouts.set(++seq, { at: now + ms, fn }); return seq; },
    clearTimeout: (h) => void timeouts.delete(h as number),
    requestFrame: (fn) => { frames.set(++seq, fn); return seq; },
    cancelFrame: (h) => void frames.delete(h as number),
  };
  const advance = (ms: number) => act(() => {
    for (let step = 0; step < ms; step += 16) {
      now += 16;
      for (const [id, t] of [...timeouts]) if (t.at <= now) (timeouts.delete(id), t.fn());
      for (const [id, fn] of [...frames]) (frames.delete(id), fn());
    }
  });
  return { timers, advance };
}

/** A kit that holds each card until `open(id)` says its frames are whole, as the app's real one does. */
function gatedKit() {
  const base = mockSealedKit(SEALED);
  const listeners = new Set<() => void>();
  const wholeIds = new Set<string>();
  const kit: SealedCardKit = {
    ...base,
    holdsUntilWhole: true,
    Card: (props): ReactElement => {
      const [, bump] = useState(0);
      useEffect(() => { const l = () => bump((n) => n + 1); listeners.add(l); return () => void listeners.delete(l); }, []);
      const w = wholeIds.has(props.id);
      useEffect(() => { props.onReady?.(w); }, [w]); // eslint-disable-line react-hooks/exhaustive-deps
      return base.Card(props);
    },
  };
  return { kit, open: (id = "approval-1") => act(() => { wholeIds.add(id); for (const l of listeners) l(); }) };
}

/** What the person has of the card: "shown" (drawn and visible), "held" (in the page, hidden until whole), "folded" (not on the island: in the strip). */
function stateOf(container: HTMLElement, id = "approval-1"): "shown" | "held" | "folded" {
  const card = container.querySelector(`[data-sealed-card="${id}"]`);
  if (card === null) return "folded";
  for (let el: HTMLElement | null = card as HTMLElement; el !== null; el = el.parentElement) if (el.style.visibility === "hidden") return "held";
  return "shown";
}

function mount(cards: IslandCard[], kit: SealedCardKit) {
  const c = clock();
  const ui = (list: IslandCard[], signal: number) => <SealedKitContext.Provider value={kit}><Island shape={NOTCH} cards={list} timers={c.timers} bringBackSignal={signal} /></SealedKitContext.Provider>;
  const view = render(ui(cards, 0));
  let signal = 0;
  return { ...c, container: view.container, update: (list: IslandCard[]) => view.rerender(ui(list, signal)), bringBack: (list: IslandCard[]) => { signal++; view.rerender(ui(list, signal)); } };
}

describe("the island's untouched time for a card starts when it is first shown", () => {
  test("a card whose frames become whole 13 s after it arrived is shown for its full 12 s, then folds", () => {
    const g = gatedKit();
    const c = mount([APPROVAL], g.kit);
    const container = c.container;
    c.advance(13_000);
    expect(stateOf(container)).toBe("held"); // not whole yet, and not folded away unseen
    g.open();
    c.advance(100);
    expect(stateOf(container)).toBe("shown");
    c.advance(11_000);
    expect(stateOf(container)).toBe("shown"); // 11.1 s after it was first shown
    c.advance(1_500);
    expect(stateOf(container)).toBe("folded"); // 12.6 s after
  });

  test("a card shown at once folds 12 s after it arrived (today's behaviour, pinned)", () => {
    const c = clock();
    const kit = mockSealedKit(SEALED);
    const { container } = render(<SealedKitContext.Provider value={kit}><Island shape={NOTCH} cards={[APPROVAL]} timers={c.timers} /></SealedKitContext.Provider>);
    c.advance(100);
    expect(stateOf(container)).toBe("shown");
    c.advance(11_500);
    expect(stateOf(container)).toBe("shown");
    c.advance(900);
    expect(stateOf(container)).toBe("folded");
  });

  test("a card that is never whole stays on top, hidden, for 60 s, then folds into the strip (still pending), and the strip's cards can come back up", () => {
    const g = gatedKit();
    const c = mount([APPROVAL], g.kit);
    c.advance(59_000);
    expect(stateOf(c.container)).toBe("held");
    c.advance(2_000);
    expect(stateOf(c.container)).toBe("folded");
    c.bringBack([APPROVAL]); // the bring-back signal works again once nothing is held on top
    c.advance(100);
    expect(stateOf(c.container)).toBe("held");
    g.open();
    c.advance(100);
    expect(stateOf(c.container)).toBe("shown");
  });

  test("a card pre-empted before it was ever shown, then on top again, starts its clock at its first real show", () => {
    const g = gatedKit();
    const c = mount([APPROVAL], g.kit);
    c.advance(5_000);
    c.update([APPROVAL, APPROVAL_2]); // a newcomer replaces the held card, which folds into the strip
    g.open("approval-2");
    c.advance(100);
    expect(stateOf(c.container, "approval-2")).toBe("shown");
    expect(stateOf(c.container, "approval-1")).toBe("folded");
    c.bringBack([APPROVAL]); // the newcomer is answered; the first card comes up again, still not whole
    c.advance(20_000);
    expect(stateOf(c.container, "approval-1")).toBe("held"); // 20 s up and not shown: no wait has begun
    g.open("approval-1");
    c.advance(100);
    expect(stateOf(c.container, "approval-1")).toBe("shown");
    c.advance(11_000);
    expect(stateOf(c.container, "approval-1")).toBe("shown");
    c.advance(1_500);
    expect(stateOf(c.container, "approval-1")).toBe("folded");
  });

  test("shown, folded, then brought back: a fresh wait, neither folded at once nor never", () => {
    const g = gatedKit();
    g.open();
    const c = mount([APPROVAL], g.kit);
    c.advance(13_000);
    expect(stateOf(c.container)).toBe("folded");
    c.bringBack([APPROVAL]);
    c.advance(100);
    expect(stateOf(c.container)).toBe("shown");
    c.advance(11_000);
    expect(stateOf(c.container)).toBe("shown");
    c.advance(1_500);
    expect(stateOf(c.container)).toBe("folded");
  });
});
