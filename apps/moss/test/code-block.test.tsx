// Code in a bot's answer (replyPieces.ts, CodeBlock.tsx): a bubble of its own with the rim, its language, a copy button and its colours;
// and a heading in a bubble. The cases are the ones the phones are read against (bubble-cases.json).
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { MarkdownText } = await import("../../../plugins/moss/plugins/conversation/client/Markdown");
const { replyPieces } = await import("../src/window/conversation/replyPieces");
const { CodeBlock, codePieces, languageName, OWN } = await import("../src/window/conversation/CodeBlock");
type Fence = import("../../../plugins/moss/plugins/conversation/client/Markdown").FenceBlock;

const cases = (JSON.parse(readFileSync(join(import.meta.dir, "../../../plugins/moss/plugins/conversation/bubble-cases.json"), "utf8")) as { code: { language: string; name: string; code: string; pieces: [string, string][] }[] }).code;
const PIECES = [replyPieces], fence = (f: Fence) => f.language?.startsWith(OWN) ? h(CodeBlock, { fence: f }) : undefined;
const draw = (text: string) => render(h(MarkdownText, { text, rehypePlugins: PIECES, renderFence: fence }));
const css = readFileSync(join(import.meta.dir, "../src/window/parts.css"), "utf8"), window_ = readFileSync(join(import.meta.dir, "../src/window/window.css"), "utf8");

describe("code in a bot's answer", () => {
  for (const c of cases) test(`its colours and its name: ${c.name}`, () => {
    const cut = codePieces(c.code, c.language);
    expect(cut.flatMap((p) => p.is === undefined ? [] : [[p.is, p.text]])).toEqual(c.pieces);
    expect(cut.map((p) => p.text).join("")).toBe(c.code);
    expect(languageName(c.language)).toBe(c.name);
  });

  test("it is a bubble with the language, a copy button, the rim and the code as it was written", () => {
    const r = draw("Run this:\n\n```sh\ncd site\n\n  bun run dev\n```\n\nThen look.");
    const bubbles = [...r.container.querySelectorAll(".bubble")];
    expect(bubbles.map((b) => b.classList.contains("bubble--code"))).toEqual([false, true, false]);
    const code = bubbles[1]!;
    expect(code.querySelector(".code-block__bar bdi")!.textContent).toBe("Shell");
    expect(code.querySelector("button")!.getAttribute("aria-label")).toBe("Copy code");
    expect(code.querySelector("pre")!.textContent).toBe("cd site\n\n  bun run dev\n");
    expect(code.querySelectorAll(".bubble__rim[aria-hidden=true]")).toHaveLength(1);
    expect(r.container.querySelector(".bubble .cl-conv-code")).toBeNull();
    r.unmount();
  });

  test("a list goes on with its numbers below the code in it", () => {
    const r = draw("3. One\n   ```\n   a\n   ```\n4. Two\n5. Three");
    expect([...r.container.querySelectorAll("ol")].map((ol) => [ol.getAttribute("start"), ol.children.length])).toEqual([["3", 1], ["4", 2]]);
    r.unmount();
    const whole = draw("1. ```\n   a\n   ```\n2. Two");
    expect(whole.container.querySelectorAll(".bubble")).toHaveLength(1);
    whole.unmount();
  });

  test("a table wears the same rim, and a session's block takes it from the same line of style", () => {
    const r = draw("| a | b |\n|---|---|\n| 1 | 2 |");
    expect(r.container.querySelectorAll(".bubble--table > .bubble__rim")).toHaveLength(1);
    r.unmount();
    expect(css).toContain(".basic-session, .bubble__rim { border: 1px solid ");
  });

  test("a heading stays a heading, as large as the words", () => {
    const r = draw("### Extra usage\n\nFifty a minute.");
    expect(r.container.querySelector(".bubble h3")!.textContent).toBe("Extra usage");
    r.unmount();
    expect(css).toMatch(/\.bubble--bot\.cl-conv-md :is\(h1, h2, h3, h4, h5, h6\) \{[^}]*font: inherit;/);
  });

  test("every colour is read on the bubble's ground, on light and on dark", () => {
    const light = (hex: string): number => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
    };
    const colours = [...css.matchAll(/--code-\w+: (#[0-9A-F]{6})/g)].map((m) => m[1]!), [day, night] = [...window_.matchAll(/--bot-bg: (#[0-9A-F]{6})/g)].map((m) => m[1]!) as [string, string];
    expect(colours).toHaveLength(10);
    colours.forEach((c, i) => { const a = light(c), b = light(i < 5 ? day : night); expect(Math.max(a, b) / Math.min(a, b)).toBeGreaterThanOrEqual(4.5); });
  });
});
