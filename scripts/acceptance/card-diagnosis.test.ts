import { expect, test } from "bun:test";
import { cardLogLines, laterPictures, pressDiagnosisLine, recentCardLines, sealedFrameLine } from "./card-diagnosis";

test("only the card's own lines, newest kept, the id replaced", () => {
  const log = ["card: a tool card abc arrived", "card: abc first ask in the main window 12 ms after it arrived (made)", "sealed: abc button:approve visible in the main window", "sealed: answer accepted for other", "window: abc"].join("\n");
  expect(cardLogLines(log, "abc")).toEqual(["card: a tool card <card> arrived", "card: <card> first ask in the main window 12 ms after it arrived (made)", "sealed: <card> button:approve visible in the main window"]);
  // The kept app.log has no id in its card lines: its timing lines count, the other cards' presses and the rest do not.
  const kept = ["card: first ask in the main window 12 ms after it arrived (made)", "card: both buttons visible in the main window 900 ms after it arrived", "card: something else"].join("\n");
  expect(cardLogLines(kept, "abc")).toEqual(["card: first ask in the main window 12 ms after it arrived (made)", "card: both buttons visible in the main window 900 ms after it arrived"]);
  expect(cardLogLines(log, "abc", 1)).toEqual(["sealed: <card> button:approve visible in the main window"]);
});
test("a sealed document is named by its element, never its token", () => {
  expect(sealedFrameLine("moss-sealed://card/abc/field%3Acode?token=SECRET", "abc", 7)).toBe("field:code (7 chars)");
  expect(sealedFrameLine("not a url", "abc", 0)).toBe("? (0 chars)");
});
test("later pictures read as a phrase", () => {
  expect(laterPictures([{ afterMs: 2000, colours: 1 }, { afterMs: 6100, colours: 5 }])).toBe("2 s later 1 colour(s), 6 s later 5 colour(s)");
  expect(laterPictures([])).toBe("no later picture");
});
test("a press that found no button names what the window held, now and later, and what stayed silent", () => {
  const now = { docs: [], shown: false, silent: { all: 2, card: 1 }, log: ["card: <card> first ask in the main window 4 ms after it arrived (made)"] };
  const later = { docs: ["button:approve (3 chars) plainApprove=true"], shown: true, silent: { all: 0, card: 0 }, log: [] };
  const line = pressDiagnosisLine(now, later, "load 40.0 on 3 cores", "window 400x340");
  expect(line).toContain("now: no sealed document of the card; the window shows the card: false; 2 frame(s) silent (1 of the card)");
  expect(line).toContain("5 s later: button:approve (3 chars) plainApprove=true; the window shows the card: true; 0 frame(s) silent (0 of the card)");
  expect(line).toContain("first ask in the main window");
  expect(pressDiagnosisLine({ ...now, shown: undefined, log: [] }, undefined, "l", "")).toContain("no window listed");
});
test("the host's log lines (tag and clock in front) count as the card's own, and the recent lines name any card", () => {
  const log = ["2026-12-02T16:11:52.877Z [moss-app] sealed: abc button:deny not visible in the main window", "[moss-app] card: abc fallback timer armed (a button stopped showing in the main window)", "[moss-app] card: other fallback timer armed", "unrelated"].join("\n");
  expect(cardLogLines(log, "abc")).toEqual(["sealed: <card> button:deny not visible in the main window", "card: <card> fallback timer armed (a button stopped showing in the main window)"]);
  expect(recentCardLines(log, 2)).toEqual(["card: abc fallback timer armed (a button stopped showing in the main window)", "card: other fallback timer armed"]);
});
