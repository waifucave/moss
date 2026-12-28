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
