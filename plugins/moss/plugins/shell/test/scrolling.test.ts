import { describe, expect, test } from "bun:test";
import { BAR_STAYS_MS, markScrolling } from "../client/scrolling";

describe("which box scrolls now", () => {
  test("a box is marked while it moves and cleared when it rests; the transcript never is", async () => {
    const root = document.createElement("div");
    root.innerHTML = '<pre id="code"></pre><div id="log" data-moss-transcript=""></div>';
    document.body.append(root);
    const stop = markScrolling(root);
    const [code, log] = [root.querySelector<HTMLElement>("#code")!, root.querySelector<HTMLElement>("#log")!];
    code.dispatchEvent(new Event("scroll"));
    log.dispatchEvent(new Event("scroll"));
    expect([code.hasAttribute("data-scrolling"), log.hasAttribute("data-scrolling")]).toEqual([true, false]);
    await new Promise((r) => setTimeout(r, BAR_STAYS_MS - 400));
    code.dispatchEvent(new Event("scroll"));
    await new Promise((r) => setTimeout(r, 600));
    expect(code.hasAttribute("data-scrolling")).toBe(true);
    await new Promise((r) => setTimeout(r, 500));
    expect(code.hasAttribute("data-scrolling")).toBe(false);
    code.dispatchEvent(new Event("scroll"));
    stop();
    expect(code.hasAttribute("data-scrolling")).toBe(false);
    root.remove();
  });
});
