// The app's end just after an engine came back waits until no page loads (`src/main/quiet-end.ts`).
import { expect, test } from "bun:test";
import { LONGEST_MS, mayLoad, onceQuiet, QUIET_MS } from "../src/main/quiet-end";

/** When the app ends, with pages that load while `loads` says so. */
function endsAt(loads: (at: number) => boolean): number {
  let at = 0, ended: number | undefined;
  const due: { fn: () => void; at: number }[] = [];
  onceQuiet({ loading: () => loads(at), now: () => at, later: (fn, ms) => void due.push({ fn, at: at + ms }) }, () => { ended = at; });
  while (ended === undefined) { const next = due.shift()!; at = next.at; next.fn(); }
  return ended;
}

test("only a quit just after an engine came back waits; every other one ends at once", () => {
  expect([mayLoad(0, 5_000), mayLoad(100_000, 100_300), mayLoad(100_000, 110_000), mayLoad(100_000, 110_001)]).toEqual([false, true, true, false]);
});

test("the app ends once no page has loaded for a moment, also when the loading begins only after the first look", () => {
  expect(endsAt(() => false)).toBe(QUIET_MS);
  expect(endsAt((at) => at < 500)).toBe(475 + QUIET_MS);
  expect(endsAt((at) => at >= 200 && at < 700)).toBe(675 + QUIET_MS);
});

test("a page that never comes to its end doesn't keep the app", () => {
  expect(endsAt(() => true)).toBe(LONGEST_MS);
});
