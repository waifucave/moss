// The island's untouched time for a card (`readSeconds`, 12 s for a plugin's approval) counts from when the card is FIRST SHOWN, which for a card whose sealed frames
// arrive late (the app's real kit holds it back until they are whole) is not when it arrived: a card must never fold into the strip before a person could have seen it.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { useEffect, useState, type ReactElement } from "react";
import { mockSealedKit } from "../src/mock-kit";
import { SEALED, APPROVAL, NOTCH } from "../src/fixtures";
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

/** A kit that holds the card until `gate.open()` says its frames are whole, as the app's real one does. */
function gatedKit() {
  const base = mockSealedKit(SEALED);
  const listeners = new Set<(whole: boolean) => void>();
  let whole = false;
  const kit: SealedCardKit = {
    ...base,
    holdsUntilWhole: true,
    Card: (props): ReactElement => {
      const [w, setW] = useState(whole);
      useEffect(() => { listeners.add(setW); return () => void listeners.delete(setW); }, []);
      useEffect(() => { props.onReady?.(w); }, [w]); // eslint-disable-line react-hooks/exhaustive-deps
      return base.Card(props);
    },
  };
  return { kit, open: () => act(() => { whole = true; for (const l of listeners) l(true); }) };
}

/** What the person has of the card: "shown" (drawn and visible), "held" (in the page, hidden until whole), "folded" (not on the island: in the strip). */
function stateOf(container: HTMLElement): "shown" | "held" | "folded" {
  const card = container.querySelector('[data-sealed-card="approval-1"]');
  if (card === null) return "folded";
  for (let el: HTMLElement | null = card as HTMLElement; el !== null; el = el.parentElement) if (el.style.visibility === "hidden") return "held";
  return "shown";
}

describe("the island's untouched time for a card starts when it is first shown", () => {
  test("a card whose frames become whole 13 s after it arrived is shown for its full 12 s, then folds", () => {
    const c = clock();
    const g = gatedKit();
    const { container } = render(<SealedKitContext.Provider value={g.kit}><Island shape={NOTCH} cards={[APPROVAL]} timers={c.timers} /></SealedKitContext.Provider>);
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
});
