import { expect, test } from "bun:test";
import { backgroundTimer, whileWindowClosed } from "./background-timer";

const before = { "data-started": "123", "data-ticks": "45" };
// Earlier callbacks and the gap crossing the first reading belong to neither sample.
const sample = (gaps: number[], earlier = [101, 98, 102, 99]) => ({
  ...before, "data-ticks": String(46 + gaps.length), "data-gaps": [...earlier, ...gaps].join(","),
});

test("a 100 ms timer keeps its cadence even if one stretch cost the runner over a second", () => {
  const steady = [99, 101, 100, 103, 97, 98, 101, 102, 99, 99, 101, 100];
  const starved = [100, 104, 96, 99, 100, 1361, 39, 101, 100, 99, 100, 101];
  expect(backgroundTimer(before, sample(steady, [1001, 998, 1002])).ok).toBe(true);
  const reading = backgroundTimer(before, sample(starved));
  expect(reading.ok).toBe(true);
  expect(reading.detail).toContain("13 ticks, 10/12 gaps");
  expect(reading.detail).toContain(starved.join(", "));
});

test("the busy Mac's recorded gaps stay around one or two timer periods (window-3, run 52206625219)", () => {
  const recorded = [153, 157, 183, 194, 157, 30, 178, 248, 181, 160, 54, 153, 240, 187, 188, 228, 149];
  const reading = backgroundTimer(before, sample(recorded));
  expect(reading.ok).toBe(true);
  expect(reading.detail).toContain("18 ticks, 13/17 gaps");
});

test("both readings on the Mac that counted 13 ticks while closed (window-3, run 52211108420)", () => {
  const hidden = [240, 194, 208, 112, 109, 126, 244, 203, 198, 192, 163, 247, 137, 123, 242, 135];
  const closed = [201, 178, 204, 208, 206, 205, 146, 258, 172, 172, 252, 70];
  expect(backgroundTimer(before, sample(hidden)).ok).toBe(true);
  const reading = backgroundTimer(before, sample(closed));
  expect(reading.ok).toBe(true);
  expect(reading.detail).toContain("12/12 nearer 100 than 1000 ms");
  // Two quick intervals cannot outweigh a majority closer to the throttled period.
  expect(backgroundTimer(before, sample([100, 103, 400, 900, 1000])).ok).toBe(false);
});

test("a slowed timer stays red even with a fast history or an occasional short gap", () => {
  for (const gaps of [[1002, 998], [996, 1004, 1001, 999], [101, 1001, 100, 999], [225, 209, 250, 240]]) {
    const reading = backgroundTimer(before, sample(gaps));
    expect(reading.ok).toBe(false);
    expect(reading.detail).toContain(gaps.join(", "));
  }
});

test("missing, stale, truncated or restarted readings cannot establish the rate", () => {
  const after = sample([100, 101, 99]);
  for (const r of [before, sample([]), sample([100]), { ...after, "data-started": "456" },
    { ...after, "data-gaps": "101,99" }, { ...after, "data-gaps": "100,?,99" }]) {
    expect(backgroundTimer(before, r).ok).toBe(false);
  }
});

test("a failed reading still awaits the main window's return before the next row", async () => {
  const events: string[] = [];
  const step = whileWindowClosed(async () => {
    events.push("closed");
    const result = backgroundTimer(before, sample([1001, 999]));
    if (!result.ok) throw new Error(result.detail);
  }, async () => {
    events.push("opening");
    await Promise.resolve();
    events.push("drawn");
  });
  await expect(step).rejects.toThrow("1001, 999");
  expect(events).toEqual(["closed", "opening", "drawn"]);
});
