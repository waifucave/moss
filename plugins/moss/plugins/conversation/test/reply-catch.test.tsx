import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { ConversationView } from "../client/ConversationView";
import { MarkdownFile } from "../client/MarkdownFile";
import { BOT, bot, user, QUESTION_SINGLE } from "../gallery/fixtures";
import { mockRuntime } from "../gallery/mock-runtime";
import { breakMarkdown } from "./throw-markdown";

afterEach(cleanup);
const text = "**Late train**\n\nPlatform 3 <b>east</b>";

for (const place of ["chat", "side chat", "plan card", "Library preview", "Library tile"]) {
  test(`a Markdown error keeps the words and their neighbours in the ${place}`, () => {
    const broken = breakMarkdown(text);
    try {
      const item = place === "plan card" ? { ...QUESTION_SINGLE, questions: [{ ...QUESTION_SINGLE.questions[0]!, plan: text }] } : bot(2, text);
      const { container } = render(<TestLayer runtime={mockRuntime()}>
        <span>Outside</span>
        {place.startsWith("Library") ? <MarkdownFile props={{ text, small: place === "Library tile" }} /> :
          <ConversationView bot={BOT} session="one" items={[user(1, "Which platform?"), item]}
            {...(place === "side chat" ? { onSendOn: async () => {} } : {})} />}
      </TestLayer>);
      expect(container.querySelector("[data-moss-stopped]")?.textContent ?? container.querySelector("[data-reply-plain]")?.textContent).toBe(text);
      expect(container.textContent).toContain("Outside");
      expect(container.querySelector("b")).toBeNull();
      if (!place.startsWith("Library")) expect(container.textContent).toContain("Which platform?");
      if (place === "plan card") expect(container.textContent).toContain("Keep planning");
      if (place === "side chat") expect(container.querySelector(".cl-conv-send-on")).toBeTruthy();
    } finally { broken.mockRestore(); }
  });
}
