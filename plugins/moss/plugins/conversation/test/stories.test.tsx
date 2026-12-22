import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { stories } from "../gallery/stories";

afterEach(cleanup);

test("story ids are unique and name this part", () => {
  const ids = stories.map((s) => s.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of ids) expect(id).toMatch(/^conversation\/[a-z0-9-]+$/);
});

for (const story of stories) {
  test(`renders: ${story.id}`, () => {
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try {
      const { container } = render(<div style={{ width: story.width ?? 880, height: story.height }}>{story.render()}</div>);
      // Something drew inside the frame.
      expect(container.firstElementChild?.children.length ?? 0).toBeGreaterThan(0);
    } finally {
      console.error = original;
    }
    expect(errors).toEqual([]);
  });
}

// MOSS Voice's speak button (lane NO-BLUE-2's picture of its icon): a plugin's message action draws only on a reply the log names
// (its `seq`), so the story's replies carry one.
test("the basic story draws the speak button on the bot's replies, its picture on the app's /_t/ route", () => {
  const story = stories.find((s) => s.id === "conversation/basic")!;
  const { container } = render(<div style={{ width: story.width ?? 880, height: story.height }}>{story.render()}</div>);
  const buttons = container.querySelectorAll('[data-action="moss/voice#speak"]');
  expect(buttons.length).toBeGreaterThan(0);
  expect(buttons[0]!.querySelector("img")?.getAttribute("src")).toBe("/_t/moss-voice/assets/speak.svg");
});
