import { afterEach, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { settle } from "@waifucave/moss-plugin-sdk/ui/testing";
import { settingsStories as stories } from "../gallery/stories";

afterEach(cleanup);

test("story ids are unique and name this part", () => {
  const ids = stories.map((s) => s.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of ids) expect(id).toMatch(/^settings\/[a-z0-9-]+$/);
});

// The gallery draws every story in one page: each card still shows its own fields there, those that say which device or plugin it is about first.
test("the cards over Settings keep their own fields with the other stories beside them", async () => {
  const cards = stories.filter((s) => /^settings\/(card-|pairing-card-)/.test(s.id));
  const { container } = render(<>{cards.map((s) => <div key={s.id} data-story={s.id}>{s.render()}</div>)}</>);
  await act(() => settle(10));
  const fields = (id: string) => [...container.querySelectorAll(`[data-story="${id}"] iframe[data-moss-sealed^="field:"]`)].map((f) => f.getAttribute("data-moss-sealed")!.slice(6));
  expect(Object.fromEntries(cards.map((s) => [s.id, fields(s.id)]))).toEqual({
    "settings/pairing-card-short": ["title", "what"], "settings/pairing-card-long": ["title", "what"],
    "settings/card-main": ["title", "detail"], "settings/card-leave": ["title", "detail"], "settings/card-plugin": ["title", "source", "detail"], "settings/card-long": ["title", "source", "detail"],
  });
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
