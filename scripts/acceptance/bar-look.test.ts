// The one right look of a bar for each word of the app (bar-look.ts); the glass rows of the MOSS unit and the canvas unit hold their bars to it.
import { expect, test } from "bun:test";
import { barProblem, covers, edgeProblem } from "./bar-look";

const BLUR = "blur(38px) saturate(9)", TINT = "rgba(255, 255, 255, 0.9)", SOLID = "rgb(255, 255, 255)";

test("with graphics a frosted bar is right", () => {
  expect(barProblem("the bar", { plain: false, filter: BLUR, ground: TINT })).toBeUndefined();
});

test("with graphics a bar with no blur is wrong, an opaque one too", () => {
  expect(barProblem("the bar", { plain: false, filter: "none", ground: TINT })).toContain("isn't frosted");
  expect(barProblem("the bar", { plain: false, filter: "none", ground: SOLID })).toContain("draws with graphics");
});

test("without graphics an opaque bar with no blur is right", () => {
  expect(barProblem("the bar", { plain: true, filter: "none", ground: SOLID })).toBeUndefined();
});

test("without graphics a bar that lets the page through is wrong", () => {
  expect(barProblem("the bar", { plain: true, filter: "none", ground: TINT })).toContain("lets the page through");
  expect(barProblem("the bar", { plain: true, filter: "none", ground: "rgba(0, 0, 0, 0)" })).toContain("lets the page through");
});

test("without graphics a bar that still blurs is wrong, on an opaque ground too", () => {
  expect(barProblem("the bar", { plain: true, filter: BLUR, ground: TINT })).toContain("still has a filter");
  expect(barProblem("the bar", { plain: true, filter: BLUR, ground: SOLID })).toContain("still has a filter");
});

test("a soft edge blurs with graphics and has no filter without them, never the other way round", () => {
  expect([edgeProblem("the edge", { plain: false, filter: BLUR }), edgeProblem("the edge", { plain: true, filter: "none" })]).toEqual([undefined, undefined]);
  expect(edgeProblem("the edge", { plain: false, filter: "none" })).toContain("doesn't go soft");
  expect(edgeProblem("the edge", { plain: true, filter: BLUR })).toContain("still has a filter");
});

test("a colour covers when nothing of it is see-through, in each notation a page computes", () => {
  for (const c of [SOLID, "rgba(1, 2, 3, 1)", "color(srgb 1 1 1)", "oklab(0.9 0 0)", "color(srgb 1 1 1 / 1)"]) expect([c, covers(c)]).toEqual([c, true]);
  for (const c of [TINT, "rgba(0, 0, 0, 0)", "color(srgb 1 1 1 / 0.9)", "oklab(0.9 0 0 / 0.5)", "rgb(1 2 3 / 0.5)", "transparent", ""]) expect([c, covers(c)]).toEqual([c, false]);
});
