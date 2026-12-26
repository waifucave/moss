import { afterEach, expect, test } from "bun:test";
import { ownDay, ownDays, ownTimeZone } from "../src/own-day";

const at = (iso: string): number => Date.parse(iso);
const was = process.env.TZ;
afterEach(() => { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; });

test("a day begins at midnight where the person is: half past midnight in Berlin, and an evening in Los Angeles", () => {
  expect(ownDay(at("2026-12-25T00:30:00+01:00"), "Europe/Berlin")).toBe("2026-12-25");
  expect(ownDay(at("2026-12-24T23:59:59+01:00"), "Europe/Berlin")).toBe("2026-12-24");
  expect(ownDay(at("2026-12-25T20:00:00-08:00"), "America/Los_Angeles")).toBe("2026-12-25");
});

test("without a zone it is the day of the computer it runs on", () => {
  for (const [zone, day] of [["Europe/Berlin", "2026-12-25"], ["America/Los_Angeles", "2026-12-24"], ["UTC", "2026-12-24"]] as const) {
    process.env.TZ = zone;
    expect([ownTimeZone(), ownDay(at("2026-12-24T23:30:00Z"))]).toEqual([zone, day]);
  }
});

test("each date stands once in a span, a day of 23 hours and one of 25 too", () => {
  // Berlin's clocks: forward on 29 March 2026, back on 25 October 2026.
  expect(ownDays(at("2026-03-28T12:00:00+01:00"), at("2026-03-30T00:30:00+02:00"), "Europe/Berlin")).toEqual(["2026-03-28", "2026-03-29", "2026-03-30"]);
  expect(ownDays(at("2026-10-24T00:10:00+02:00"), at("2026-10-26T23:50:00+01:00"), "Europe/Berlin")).toEqual(["2026-10-24", "2026-10-25", "2026-10-26"]);
});

test("a long span is cut to its latest days", () => {
  expect(ownDays(0, at("2027-01-01T12:00:00Z"), "UTC", 3)).toEqual(["2026-12-30", "2026-12-31", "2027-01-01"]);
});

test("a name that is no time zone is refused", () => {
  expect(() => ownDay(0, "Nowhere/Town")).toThrow(RangeError);
});
