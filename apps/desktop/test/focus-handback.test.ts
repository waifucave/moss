// A surface that hides hands key back to the window it took key from, in order, and never focuses anything else.
import { expect, test } from "bun:test";
import { FocusHandBack, HAND_BACK_WINDOW_MS } from "../src/main/focus-handback";

const MAIN = 1;
const PILL = 7;

function tracker() {
  let now = 1_000;
  const t = new FocusHandBack(() => now);
  return { t, tick: (ms: number) => { now += ms; } };
}

test("a press on the pill while the window was key, then it goes: key goes back to the window", () => {
  const { t, tick } = tracker();
  t.focused(MAIN, false);
  // The press: the panel becomes key (the window resigns first, as AppKit orders it).
  t.blurred(MAIN, false);
  tick(5);
  t.focused(PILL, true);
  tick(800);
  expect(t.hiding(PILL, true)).toBe(MAIN);
  // Once: going a second time hands nothing back.
  expect(t.hiding(PILL, true)).toBeUndefined();
});

test("nothing is handed back that the person did not have in front", () => {
  // The person was in another app (no window of this program key): the panel took key from nothing.
  const a = tracker();
  a.t.focused(PILL, true);
  expect(a.t.hiding(PILL, true)).toBeUndefined();
  // The window had lost key long before (the person went to another app, then pressed the panel).
  const b = tracker();
  b.t.focused(MAIN, false);
  b.t.blurred(MAIN, false);
  b.tick(HAND_BACK_WINDOW_MS + 1);
  b.t.focused(PILL, true);
  expect(b.t.hiding(PILL, true)).toBeUndefined();
  // The pill is no longer key when it hides (the person clicked back into the window, or elsewhere): nothing to do.
  const c = tracker();
  c.t.focused(MAIN, false);
  c.t.blurred(MAIN, false);
  c.t.focused(PILL, true);
  expect(c.t.hiding(PILL, false)).toBeUndefined();
  // The window closed in between: no window to focus.
  const d = tracker();
  d.t.focused(MAIN, false);
  d.t.blurred(MAIN, false);
  d.t.focused(PILL, true);
  d.t.closed(MAIN);
  expect(d.t.hiding(PILL, true)).toBeUndefined();
});

test("a press focuses nothing by itself: only its going hands back, and the window becoming key again clears it", () => {
  const { t } = tracker();
  t.focused(MAIN, false);
  t.blurred(MAIN, false);
  t.focused(PILL, true);
  // The person clicks back into the window before it goes: the pill owes it nothing.
  t.focused(MAIN, false);
  expect(t.hiding(PILL, true)).toBeUndefined();
  // Another surface hiding never hands back a key it did not take.
  t.blurred(MAIN, false);
  t.focused(PILL, true);
  expect(t.hiding(8, true)).toBeUndefined();
});
