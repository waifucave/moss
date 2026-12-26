import { expect, test } from "bun:test";
import { lookAtToday, settingsDrawnProblem, usageDrawnProblem } from "./usage-drawn";

test("a drawn usage view passes with a Today group, a MOSS row and a token count, and each lack is said", () => {
  expect(usageDrawnProblem("Plans\nNo plans read yet\nToday  480 tokens\nMOSS  480 tokens")).toBeUndefined();
  expect(usageDrawnProblem("Today 1.2k tokens\nMOSS 1.2k tokens")).toBeUndefined();
  expect(usageDrawnProblem("Today\nNothing used today")).toContain("no usage");
  expect(usageDrawnProblem("No usage yet")).toContain("no usage");
  expect(usageDrawnProblem("MOSS 480 tokens")).toContain("no Today");
  expect(usageDrawnProblem("Today 480 tokens")).toContain("no MOSS");
  expect(usageDrawnProblem("Today MOSS")).toContain("no ");
});

test("the Settings section's drawn text passes with a MOSS row and a token count", () => {
  expect(settingsDrawnProblem("Period 7 days\n900 in · 300 out\nGroup by Source\nMOSS 900 300")).toBeUndefined();
  expect(settingsDrawnProblem("No usage yet")).toContain("no usage");
  expect(settingsDrawnProblem("Period 7 days Group by Source 900 in · 300 out")).toContain("no MOSS");
  expect(settingsDrawnProblem("MOSS Period")).toContain("no ");
});

/** A look whose answers are given one by one, with the hour at which each one ends. */
function looks(...ends: { at: Date; text: string }[]) {
  let at = new Date(2026, 11, 24, 23, 59, 20).getTime(), done = 0;
  return {
    run: () => lookAtToday(async () => { const e = ends[done++]!; at = e.at.getTime(); return e.text; }, (text) => usageDrawnProblem(text) !== undefined, () => at),
    count: () => done,
  };
}
const USED = "Today 480 tokens\nMOSS 480 tokens", EMPTY = "Usage\nNo usage yet";
const LATE = new Date(2026, 11, 24, 23, 59, 50), PAST = new Date(2026, 11, 25, 0, 1, 6), LATER = new Date(2026, 11, 25, 0, 2, 0);

test("a use made before midnight and looked at after it: one more use and one more look, which decides", async () => {
  const good = looks({ at: PAST, text: EMPTY }, { at: LATER, text: USED });
  expect(await good.run()).toEqual({ seen: USED, again: true });
  const bad = looks({ at: PAST, text: EMPTY }, { at: LATER, text: EMPTY });
  expect(await bad.run()).toEqual({ seen: EMPTY, again: true });
  expect([good.count(), bad.count()]).toEqual([2, 2]);
});

test("an empty Today on the same day is wrong at once: nothing is looked at again", async () => {
  const same = looks({ at: LATE, text: EMPTY });
  expect(await same.run()).toEqual({ seen: EMPTY, again: false });
  expect(same.count()).toBe(1);
});

test("a tab that shows the use is right whether or not the day changed", async () => {
  for (const at of [LATE, PAST]) expect(await looks({ at, text: USED }).run()).toEqual({ seen: USED, again: false });
});
