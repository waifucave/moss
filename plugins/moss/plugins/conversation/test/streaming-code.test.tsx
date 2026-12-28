import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { StreamingMarkdown } from "../client/Markdown";

afterEach(cleanup);

test("a blank line after an example fence stays inside the longer block as it streams", () => {
  for (const [outer, example] of [["````", "```"], ["~~~", "```"], ["```", "```ts"]] as const) {
    const body = "Here is an example:\n" + example + "\n\n**literal**";
    const text = "Before.\n\n" + outer + "md\n" + body;
    const r = render(<StreamingMarkdown text={text} />);
    expect(r.container.querySelector("pre")?.textContent?.trimEnd()).toBe(body);
    expect(r.container.querySelector("strong")).toBeNull();
    r.rerender(<StreamingMarkdown text={text + "\n" + outer + "\n\n**outside**"} />);
    expect(r.container.querySelector("strong")?.textContent).toBe("outside");
    r.unmount();
  }
});

test("a reader's sideways scroll stays on the same table and code as more words arrive", () => {
  for (const [text, selector] of [["a | b\n---|---\na | b", ".cl-conv-md__table"], ["```js\nlong line", "pre"]] as const) {
    const r = render(<StreamingMarkdown text={text} />);
    const block = r.container.querySelector<HTMLElement>(selector)!;
    block.scrollLeft = 120;
    r.rerender(<StreamingMarkdown text={text + " and more"} />);
    expect(r.container.querySelector<HTMLElement>(selector)?.scrollLeft).toBe(120);
    r.unmount();
  }
});
