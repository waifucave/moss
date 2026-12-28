import { afterEach, expect, spyOn, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { onCaughtError } from "../../../../../packages/app-release/src/reply-log";
import { MarkdownText, StreamingMarkdown } from "../client/Markdown";
import * as math from "../client/math";
import * as links from "../client/Link";
import { InlineText } from "../client/openui/inline";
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
      const copied: string[] = [];
      const item = place === "plan card" ? { ...QUESTION_SINGLE, questions: [{ ...QUESTION_SINGLE.questions[0]!, plan: text }] } : bot(2, text);
      const { container } = render(<TestLayer runtime={mockRuntime()}>
        <span>Outside</span>
        {place.startsWith("Library") ? <MarkdownFile props={{ text, small: place === "Library tile" }} /> :
          <ConversationView bot={BOT} session="one" items={[user(1, "Which platform?"), item]} onCopy={words => { copied.push(words); }}
            {...(place === "side chat" ? { onSendOn: async () => {} } : {})} />}
      </TestLayer>, { onCaughtError });
      expect(container.querySelector("[data-moss-stopped]")).toBeNull();
      expect(container.querySelector("[data-reply-plain]")?.textContent).toBe(text);
      expect(container.textContent).toContain("Outside");
      expect(container.querySelector("b")).toBeNull();
      if (!place.startsWith("Library")) expect(container.textContent).toContain("Which platform?");
      if (place === "plan card") expect(container.textContent).toContain("Keep planning");
      if (place === "side chat") expect(container.querySelector(".cl-conv-send-on")).toBeTruthy();
      if (place === "chat") {
        fireEvent.click(container.querySelector(".cl-conv-bot .cl-conv-copy")!);
        expect(copied).toEqual([text]);
      }
    } finally { broken.mockRestore(); }
  });
}

test("the next words retry the same reply, with one diagnostic and no message or stack", () => {
  const part = "**Late train**";
  const broken = breakMarkdown(part, part + " at");
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    const view = (words: string) => <StreamingMarkdown text={words} />;
    const r = render(view(part), { onCaughtError });
    expect(r.container.textContent).toBe(part);
    expect(r.container.querySelector("strong")).toBeNull();
    r.rerender(view(part));
    r.rerender(view(part + " at"));
    expect(r.container.querySelector("[data-reply-plain]")?.textContent).toBe(part + " at");
    expect(warn.mock.calls).toEqual([["reply: Markdown failed (RangeError)"]]);
    expect(error.mock.calls).toEqual([]);
    r.rerender(view(part + " at noon"));
    expect(r.container.querySelector("strong")?.textContent).toBe("Late train");
    expect(r.container.querySelector("[data-reply-plain]")).toBeNull();
  } finally { warn.mockRestore(); error.mockRestore(); broken.mockRestore(); }
});

test("a reply renderer that throws leaves the next row in place", () => {
  const { container } = render(<TestLayer runtime={mockRuntime()}>
    <ConversationView bot={BOT} items={[bot(1, text), user(2, "Thank you")]}
      renderers={{ bot: () => { throw new Error(text); } }} />
  </TestLayer>, { onCaughtError });
  expect(container.querySelector("[data-reply-plain]")?.textContent).toBe(text);
  expect(container.textContent).toContain("Thank you");
});

test("the formula and the table can each fall back alone", () => {
  const table = "| Day |\n|---|\n| [Monday](https://example.org) |";
  const formula = spyOn(math, "Formula").mockImplementation(() => { throw new TypeError(text); });
  const link = spyOn(links, "Link").mockImplementation(() => { throw new Error(text); });
  try {
    const { container } = render(<MarkdownText text={`**Train** $x$\n\n${table}\n\n*End*`} />, { onCaughtError });
    expect([...container.querySelectorAll("[data-reply-plain]")].map(e => e.textContent)).toEqual(["$x$", table]);
    expect(container.querySelector("strong")?.textContent).toBe("Train");
    expect(container.querySelector("em")?.textContent).toBe("End");
  } finally { formula.mockRestore(); link.mockRestore(); }
});

test("a broken inline link in a card leaves the words and the other controls", () => {
  const link = spyOn(links, "Link").mockImplementation(() => { throw new Error(text); });
  try {
    const words = "[Monday](https://example.org)";
    const { container } = render(<section><InlineText text={words} /><button>Keep</button></section>, { onCaughtError });
    expect(container.querySelector("[data-reply-plain]")?.textContent).toBe(words);
    expect(container.querySelector("button")?.textContent).toBe("Keep");
  } finally { link.mockRestore(); }
});

test("a failed picture keeps its name, its reply's format and Copy", () => {
  const copied: string[] = [];
  const item = bot(2, "**Map**", { files: [{ n: 1, name: "Bay.jpg", kind: "picture", state: "ok", get previewUrl(): string { throw new Error(text); } }] });
  const { container } = render(<TestLayer runtime={mockRuntime()}>
    <ConversationView bot={BOT} items={[item]} onCopy={words => { copied.push(words); }} />
  </TestLayer>, { onCaughtError });
  expect(container.querySelector("[data-reply-plain]")?.textContent).toBe("Bay.jpg");
  expect(container.querySelector("strong")?.textContent).toBe("Map");
  fireEvent.click(container.querySelector(".cl-conv-copy")!);
  expect(copied).toEqual(["**Map**"]);
});
