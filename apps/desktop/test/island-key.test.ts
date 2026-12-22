// The island that shrinks while it holds key with no card pending hands key back (off macOS only; never the pill).
import { expect, test } from "bun:test";
import { ISLAND_KEY_QUIET_MS, giveKeyBack, handBack, shrank } from "../src/main/island-key";

const base = { platform: "win32", isIsland: true, focused: true, pendingHere: false, shrank: true, msSinceKey: 1_000 } as const;

test("island, focused, no card, shrank, non-darwin, last key 1 s ago: act", () => {
  expect(handBack(base)).toBe("act");
  expect(handBack({ ...base, platform: "linux" })).toBe("act");
  expect(handBack({ ...base, msSinceKey: Number.POSITIVE_INFINITY })).toBe("act");
});

test("a card pending: none", () => expect(handBack({ ...base, pendingHere: true })).toBe("none"));
test("the pill (not the island): none", () => expect(handBack({ ...base, isIsland: false })).toBe("none"));
test("darwin: none", () => expect(handBack({ ...base, platform: "darwin" })).toBe("none"));
test("a key 100 ms ago: none", () => expect(handBack({ ...base, msSinceKey: 100 })).toBe("none"));
test("a key just under the quiet time: none; at it: act", () => {
  expect(handBack({ ...base, msSinceKey: ISLAND_KEY_QUIET_MS - 1 })).toBe("none");
  expect(handBack({ ...base, msSinceKey: ISLAND_KEY_QUIET_MS })).toBe("act");
});
test("not focused: none", () => expect(handBack({ ...base, focused: false })).toBe("none"));
test("grew or same size: none", () => {
  expect(handBack({ ...base, shrank: false })).toBe("none");
  expect(shrank({ width: 300, height: 80 }, { width: 300, height: 80 })).toBe(false);
  expect(shrank({ width: 300, height: 80 }, { width: 400, height: 120 })).toBe(false);
});
test("smaller in either dimension is a shrink", () => {
  expect(shrank({ width: 400, height: 200 }, { width: 400, height: 80 })).toBe(true);
  expect(shrank({ width: 400, height: 80 }, { width: 300, height: 80 })).toBe(true);
});

function stub(visible = true) {
  const calls: string[] = [];
  return { calls, w: { isDestroyed: () => false, isVisible: () => visible, focus: () => calls.push("focus"), hide: () => calls.push("hide"), showInactive: () => calls.push("showInactive") } };
}

test("no window of ours to return to: hidden then shown inactive, once, and one log line", () => {
  const island = stub();
  const lines: string[] = [];
  giveKeyBack(island.w, undefined, "mo.island", (l) => lines.push(l));
  expect(island.calls).toEqual(["hide", "showInactive"]);
  expect(lines).toEqual(["focus: mo.island shrank while key with no card: key handed back (to the window under it)"]);
});

test("a window of ours it came from: that window is focused and the island is not hidden", () => {
  const island = stub();
  const ours = stub();
  const lines: string[] = [];
  giveKeyBack(island.w, ours.w, "mo.island", (l) => lines.push(l));
  expect(ours.calls).toEqual(["focus"]);
  expect(island.calls).toEqual([]);
  expect(lines).toEqual(["focus: mo.island shrank while key with no card: key handed back (to our window)"]);
});

test("our window is hidden: the island falls back to hide and show inactive", () => {
  const island = stub();
  const ours = stub(false);
  giveKeyBack(island.w, ours.w, "mo.island", () => {});
  expect(ours.calls).toEqual([]);
  expect(island.calls).toEqual(["hide", "showInactive"]);
});
