// The shared row of answers (the SDK's ui/answers), as a question's page draws it.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PAGE_CSS } from "@waifucave/moss-plugin-sdk/sealed-look";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Answer, AnswerChoice, Answers, AnswerSplit, FRESH_MS } from "@waifucave/moss-plugin-sdk/answers";

const mac = /mac/i.test(navigator.platform);
const real = HTMLElement.prototype.getClientRects;
beforeEach(() => { HTMLElement.prototype.getClientRects = () => [new DOMRect(0, 0, 10, 10)] as unknown as DOMRectList; });
afterEach(() => { cleanup(); HTMLElement.prototype.getClientRects = real; });

/** Command or Ctrl with Return, as a person's press: the row takes no event a page made. */
function press(from: Element = document.body, trusted = true): void {
  const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...(mac ? { metaKey: true } : { ctrlKey: true }) });
  if (trusted) Object.defineProperty(e, "isTrusted", { value: true });
  from.dispatchEvent(e);
}
const stood = () => new Promise((r) => setTimeout(r, FRESH_MS + 20));

test("the page's row and the app's sealed buttons have the same measures", () => {
  const css = readFileSync(resolve(import.meta.dir, "../../../../../packages/plugin-sdk/src/ui/answers/answers.css"), "utf8");
  const button = /button\[type="button"\]\.cl-answer \{([^}]*)\}/.exec(css)![1]!, cap = /\.cl-answer__caps kbd \{([^}]*)\}/.exec(css)![1]!;
  const of = (rule: string, p: string) => new RegExp(`(?:^|[;{\\s])${p}: ([^;}]+)`).exec(rule)?.[1]?.trim();
  const sealed = /\.seal-button\.compact \{([^}]*)\}/.exec(PAGE_CSS)![1]!, sealedCap = /\.seal-button kbd \{([^}]*)\}/.exec(PAGE_CSS)![1]!;
  for (const p of ["height", "padding", "gap", "font-weight"]) expect([p, of(button, p)]).toEqual([p, of(sealed, p)!]);
  for (const p of ["min-width", "height", "padding", "border-radius", "font-size"]) expect([p, of(cap, p)]).toEqual([p, of(sealedCap, p)!]);
});

describe("the row of answers", () => {
  test("the main answer says its key and takes it once the question has stood for half a second, from the person alone", async () => {
    const said: string[] = [];
    render(<Answers><Answer onPress={() => said.push("leave")}>Leave as it is</Answer><Answer main keyed onPress={() => said.push("back")}>Take back</Answer></Answers>);
    const main = screen.getByRole("button", { name: /Take back/ });
    expect(main.getAttribute("aria-keyshortcuts")).toBe(mac ? "Meta+Enter" : "Control+Enter");
    expect(main.querySelectorAll("kbd").length).toBe(2);
    press();
    expect(said).toEqual([]);
    await stood();
    press(document.body, false);
    expect(said).toEqual([]);
    press();
    expect(said).toEqual(["back"]);
    fireEvent.click(screen.getByRole("button", { name: "Leave as it is" }));
    expect(said).toEqual(["back", "leave"]);
  });

  test("an answer without the key shows none and hears none; nor does one that can't be pressed yet", async () => {
    const said: string[] = [];
    render(<><Answers><Answer main onPress={() => said.push("delete")}>Delete</Answer></Answers><Answers><Answer main keyed disabled onPress={() => said.push("send")}>Send</Answer></Answers></>);
    await stood();
    press();
    expect(said).toEqual([]);
    expect(document.querySelectorAll("kbd").length).toBe(0);
  });

  test("one press answers one question: the one over the window, else the first", async () => {
    const said: string[] = [];
    const two = (over: boolean) => <><Answers><Answer main keyed onPress={() => said.push("first")}>First</Answer></Answers><Answers><Answer main keyed onPress={() => said.push("second")}>Second</Answer></Answers>
      {over && <div role="dialog" aria-modal="true"><Answers><Answer main keyed onPress={() => said.push("over")}>Over</Answer></Answers></div>}</>;
    const r = render(two(false));
    await stood();
    press();
    r.rerender(two(true));
    await stood();
    press();
    expect(said).toEqual(["first", "over"]);
  });

  test("the arrow opens the other ways; a pick closes them, and so does Escape", () => {
    const said: string[] = [];
    render(<Answers><AnswerSplit label="Other ways" menu={(close) => <AnswerChoice says="It keeps the files." onPress={() => { close(); said.push("words"); }}>Take back the words only</AnswerChoice>}><Answer main onPress={() => said.push("back")}>Take back</Answer></AnswerSplit></Answers>);
    const arrow = screen.getByRole("button", { name: "Other ways" });
    fireEvent.click(arrow);
    expect(arrow.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Take back the words only/ }));
    expect(said).toEqual(["words"]);
    expect(document.querySelector(".cl-answers__menu")).toBeNull();
    fireEvent.click(arrow);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.querySelector(".cl-answers__menu")).toBeNull();
  });
});
