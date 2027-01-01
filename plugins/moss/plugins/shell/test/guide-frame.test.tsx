import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { guideStories } from "../gallery/daybreak";

test("the shooter owns the only loading gate for every setup guide", () => {
  const before = location.search;
  try {
    location.search = "?shoot=1";
    expect(guideStories.some(s => s.id === "daybreak/bot-welcome")).toBe(true);
    for (const story of guideStories) {
      const frame = renderToStaticMarkup(<>{story.render()}</>);
      expect(frame).toContain('loading="eager"');
      expect(frame).toContain('data-source="guide-');
      expect(frame).not.toContain(" src=");
    }
  } finally { location.search = before; }
});
