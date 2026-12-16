import { describe, expect, test } from "bun:test";
import { MEDIA_PANEL_ID, isMediaPanel, pressLines, wrongLanding } from "./press-landing";

// The lines of run 49521529344's kept app.log around the failing press.
const landedOnScreen = [
  "2026-12-15T10:44:48.408Z press: a mouse down was recorded in window 1 at 1098,22",
  "2026-12-15T10:44:48.417Z shell: w1 press on the bar: moss/screen-view#screen -> open",
];

describe("where the one press landed", () => {
  test("a press that opened another panel names it, both centres and the line", () => {
    const said = wrongLanding(landedOnScreen, { first: { x: 1098.4, y: 22 }, last: { x: 1010, y: 22 } });
    expect(said).toContain("the one press landed on moss/screen-view#screen, not on acceptance-media#acceptance-media-panel (the bar moved under the aimed point)");
    expect(said).toContain("first 1098,22, before the press 1010,22");
    expect(said).toContain("shell: w1 press on the bar: moss/screen-view#screen -> open");
  });
  test("a press on the media panel's own button says nothing", () => {
    expect(wrongLanding([`2026-12-15T10:44:48.417Z shell: w1 press on the bar: ${MEDIA_PANEL_ID} -> open`])).toBeUndefined();
  });
  test("no press line says nothing", () => {
    expect(wrongLanding(["2026-12-15T10:44:48.408Z press: a mouse down was recorded in window 1 at 1098,22"])).toBeUndefined();
    expect(pressLines([])).toEqual([]);
  });
  test("a centre never read is said so", () => {
    expect(wrongLanding(landedOnScreen)).toContain("first not read, before the press not read");
  });
  test("the media plugin's panels count as its own", () => {
    expect(isMediaPanel("acceptance-media#other")).toBe(true);
    expect(isMediaPanel("acceptance-media-x#panel")).toBe(false);
  });

  test("the panel button's own press is not a landing elsewhere: it only shows the panel", () => {
    expect(wrongLanding(["2026-12-15T10:44:48.417Z shell: w1 press on the bar: panel -> open", `2026-12-15T10:44:49.000Z shell: w1 press on the bar: ${MEDIA_PANEL_ID} -> open`])).toBeUndefined();
  });
});
