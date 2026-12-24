import { expect, test } from "bun:test";
import { isAway, planNote, type PlanReading } from "../client/plan-note";
import { resetsWhen } from "../client/PlanNote";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 23, 18);
/** A week's window with `left` days to go, read just now. */
const week = (usedPercent: number, left: number, more: Partial<PlanReading> = {}): PlanReading => ({ source: "claude-code", computer: "Studio", plan: "max", window: "weekly", usedPercent, resetsAt: NOW + left * DAY, readAt: NOW, ...more });
const of = (...r: PlanReading[]) => planNote(r, { source: "claude-code", computer: "Studio", now: NOW });

test("on pace to run out before the reset, close to it, or at it", () => {
  expect(of(week(25, 6))).toEqual({ state: "pace", window: "weekly", used: 25, resetsAt: NOW + 6 * DAY });
  expect(of(week(92, 1))?.state).toBe("near");
  expect(of(week(100, 1))?.state).toBe("out");
  expect(of(week(25, 6), week(95, 0.1, { window: "five_hour" }))).toMatchObject({ state: "near", window: "five_hour" });
});

test("no note where the plan lasts, where too little is known, or where the figures aren't this plan's", () => {
  expect(of(week(50, 3))).toBeUndefined();
  expect(of(week(12, 6.5))).toBeUndefined();
  expect(of(week(30, 6.8))).toBeUndefined();
  expect(of()).toBeUndefined();
  expect(of(week(95, 1, { source: "codex" }), week(95, 1, { computer: "Laptop" }), week(95, 1, { window: "weekly:opus" }), week(95, -1))).toBeUndefined();
  const { resetsAt: _none, ...unknown } = week(95, 1);
  expect(of(unknown)).toBeUndefined();
});

test("put away, it stays away for its period unless it gets worse", () => {
  const n = of(week(25, 6))!;
  const away = [{ source: "claude-code", window: "weekly", resetsAt: n.resetsAt + 60_000, state: "pace" as const }];
  expect(isAway(n, "claude-code", away)).toBe(true);
  expect(isAway({ ...n, state: "near" }, "claude-code", away)).toBe(false);
  expect(isAway({ ...n, resetsAt: n.resetsAt + 7 * DAY }, "claude-code", away)).toBe(false);
  expect(isAway(n, "codex", away)).toBe(false);
});

test("it says the hour when the plan begins anew today, and the day with it otherwise", () => {
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();
  expect(resetsWhen(at(24, 23), at(24, 9)).replace(/\s/g, " ")).toBe("at 11:00 PM");
  expect(resetsWhen(at(29, 18), at(24, 9)).replace(/\s/g, " ")).toBe("Tue, Dec 29, 6:00 PM");
});
