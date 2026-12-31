// The plan's note over the box, as it is read and pressed: at any width the same words and the same two presses.
import { afterEach, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PlanNote } from "../client/PlanNote";

// (On the day itself the note says the time alone: the row has a day of its own.)
beforeEach(() => { setSystemTime(new Date(2026, 11, 28, 9)); });
afterEach(() => { setSystemTime(); cleanup(); });

test("it says what it is, then when the plan begins anew, then the button to Usage and the cross, each its own press", () => {
  const onOpen = mock(() => undefined), onAway = mock(() => undefined);
  render(<PlanNote note={{ state: "near", window: "weekly", used: 94, resetsAt: new Date(2026, 11, 31, 23).getTime() }} onOpen={onOpen} onAway={onAway} />);
  const note = screen.getByRole("status");
  expect([...note.querySelectorAll(".cl-composer__plan-words > span")].map((e) => e.textContent)).toEqual(["Close to your weekly limit", "Resets Thu, Dec 31, 11:00 PM"]);
  expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["See usage", "Dismiss"]);
  fireEvent.click(screen.getByRole("button", { name: "See usage" }));
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect([onOpen.mock.calls.length, onAway.mock.calls.length]).toEqual([1, 1]);
});
