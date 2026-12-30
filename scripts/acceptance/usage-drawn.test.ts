import { expect, test } from "bun:test";
import { settingsDrawnProblem } from "./usage-drawn";

test("the Settings section's drawn text passes with a MOSS row and a token count", () => {
  expect(settingsDrawnProblem("Period 7 days\n900 in · 300 out\nGroup by Source\nMOSS 900 300")).toBeUndefined();
  expect(settingsDrawnProblem("No usage yet")).toContain("no usage");
  expect(settingsDrawnProblem("Period 7 days Group by Source 900 in · 300 out")).toContain("no MOSS");
  expect(settingsDrawnProblem("MOSS Period")).toContain("no ");
});
