import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { MarkdownText } from "../client/Markdown";

afterEach(cleanup);

test("TeX survives Markdown inside lists, quotes and tables", () => {
  const { container } = render(<MarkdownText text={String.raw`- $x_i^2$ and \(a*b*c\)

> \[\sqrt{2}\]

| Area |
|---|
| $$\frac{a}{b}$$ |`} />);
  expect(container.querySelectorAll("li math")).toHaveLength(2);
  expect(container.querySelector("blockquote msqrt")).toBeTruthy();
  expect(container.querySelector("td mfrac")).toBeTruthy();
  expect(container.querySelectorAll(".cl-conv-formula-block")).toHaveLength(2);
});

test("a formula over several lines is drawn, also in a quote and in a list", () => {
  for (const text of ["It is\n$$\na+b\n$$\nin short.", "> $$\n> a+b\n> $$", "- $$\n  a+b\n  $$", "\\[\na \\\\\nb\n\\]"]) {
    const { container, unmount } = render(<MarkdownText text={text} />);
    expect({ text, drawn: container.querySelectorAll("math").length }).toEqual({ text, drawn: 1 });
    unmount();
  }
});

// The phones find formulas by the same rules (`Formulas`): bubble-cases.json is the table all three are read against.
test("every surface finds the same formulas", async () => {
  const { formulas } = await Bun.file(new URL("../bubble-cases.json", import.meta.url)).json() as { formulas: { name: string; text: string; formulas: string[] }[] };
  expect(formulas.length).toBeGreaterThan(10);
  for (const c of formulas) {
    const { container, unmount } = render(<MarkdownText text={c.text} />);
    const written = [...container.querySelectorAll("math")].map(math => {
      const event = new Event("copy", { bubbles: true, cancelable: true });
      let copied = "";
      Object.defineProperty(event, "clipboardData", { value: { setData(_: string, value: string) { copied = value; } } });
      math.dispatchEvent(event);
      return copied;
    });
    expect({ name: c.name, formulas: written }).toEqual({ name: c.name, formulas: c.formulas });
    unmount();
  }
});

test("money, invalid formulas and code stay literal", () => {
  const { container } = render(<MarkdownText text={"it costs $5 and $10\n\n$\\badcommand$\n\n`$x$`\n\n```\n\\(x\\)\n```"} />);
  expect(container.querySelector("math")).toBeNull();
  expect(container.textContent).toContain("it costs $5 and $10");
  expect(container.textContent).toContain("$\\badcommand$");
  expect(container.querySelector("code")?.textContent).toBe("$x$");
  expect(container.querySelector("pre")?.textContent).toContain("\\(x\\)");
});

test("copying math gives the original delimiters and TeX", () => {
  const text = "\\[\\frac{1}{2}\\]";
  const { container } = render(<MarkdownText text={text} />);
  const event = new Event("copy", { bubbles: true, cancelable: true });
  let copied = "";
  Object.defineProperty(event, "clipboardData", { value: { setData(_: string, value: string) { copied = value; } } });
  container.querySelector("math")!.dispatchEvent(event);
  expect(copied).toBe(text);
});

test("typeset replies beside a sealed frame leave it visible", async () => {
  const { sealedProblems } = await import("@waifucave/moss-plugin-sdk/ui/testing");
  const css = await Bun.file(new URL("../client/styles.css", import.meta.url)).text();
  const { container } = render(<div className="cl-conv">
    <MarkdownText text={"$x^2$"} />
    <div data-sealed-card=""><div data-sealed="approval" /></div>
    <MarkdownText text={"$$\\frac{x}{y}$$"} />
  </div>);
  expect(container.querySelectorAll("math")).toHaveLength(2);
  expect(sealedProblems(container, css)).toEqual([]);
});
