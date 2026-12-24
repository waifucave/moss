// The shared "put the window on that tab" of the acceptance's rows, against a window that loads anew between two looks (row 70, run 51575071988: the
// bundled conversation switched off, the tab seen in the window that was going and not yet in the one that came).
import { expect, test } from "bun:test";
import { broughtUp } from "./example-steps";

/** A window whose looks answer in this order, the last one for good; the presses made on it are counted. */
const windowOf = (...looks: boolean[]) => {
  const w = { presses: 0, drawn: async () => (looks.length > 1 ? looks.shift()! : looks[0]!), bring: async () => { w.presses++; } };
  return w;
};

test("a tab that is up and stays is taken as it is, with nothing pressed", async () => {
  const w = windowOf(true);
  expect([await broughtUp(w.drawn, w.bring, 10), w.presses]).toEqual([undefined, 0]);
});
test("a window that loads anew between two looks is waited for, with nothing pressed", async () => {
  const w = windowOf(true, false, false, true);
  expect([await broughtUp(w.drawn, w.bring, 2_000), w.presses]).toEqual([undefined, 0]);
});
test("a window that came without the tab is told, and no press hides it", async () => {
  const w = windowOf(true, false);
  expect([await broughtUp(w.drawn, w.bring, 10), w.presses]).toEqual(["lost", 0]);
});
test("a tab that isn't up is pressed for, three times at most", async () => {
  const once = windowOf(false, true);
  expect([await broughtUp(once.drawn, once.bring, 10), once.presses]).toEqual([undefined, 1]);
  const never = windowOf(false);
  expect([await broughtUp(never.drawn, never.bring, 10), never.presses]).toEqual(["never", 3]);
});
