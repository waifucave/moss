import { afterEach, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MarkdownText } from "../client/Markdown";
import { drawable, openUIFence, ReplyLibrary } from "../client/openui/Block";
import { codeLibrary, codeRenderers } from "../client/openui/code/library";
import { codeCatalog, codePrompt } from "../client/openui/code/catalog";
import { openuiBlock } from "../gallery/fixtures";

afterEach(cleanup);

function draw(parts: string, onAction = mock((_text: string) => {})) {
  render(<ReplyLibrary.Provider value={codeLibrary}>
    <MarkdownText text={openuiBlock("root = Card([" + parts + "])")} renderFence={openUIFence} onAction={onAction} />
  </ReplyLibrary.Provider>);
  return onAction;
}
function press(el: Element) {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "isTrusted", { value: true });
  act(() => { el.dispatchEvent(event); });
}

test("coding sessions carry the exact rendered catalogue, separate from bot and phone components", () => {
  expect(Object.keys(codeRenderers).sort()).toEqual(Object.keys(codeLibrary.components).sort());
  expect(codeLibrary.toSpec().components).toEqual(codeCatalog.toSpec().components);
  expect(readFileSync(join(import.meta.dir, "../../../../../packages/core/src/agents/code-answers.md"), "utf8").trim()).toBe(codePrompt().trim());
  const program = 'root = Card([Badge("Ready")])';
  expect(drawable(program)).toBe(false);
  expect(drawable(program, codeLibrary)).toBe(true);
});

test("segmented choices, dates, suggestions and switches submit their current values", () => {
  const send = draw('Form("Plan", [FormControl("Day", DatePicker("day", "2026-03-29")), FormControl("City", Suggest("city", ["Porto"], "Porto")), FormControl("Mode", Segments("mode", [Option("a","One"), Option("b","Two")], "a")), FormControl("Notify", Toggle("notify", false))], Buttons([Button("Continue")]))');
  fireEvent.click(screen.getByRole("radio", { name: "Two" }));
  fireEvent.click(screen.getByRole("switch"));
  press(screen.getByText("Continue"));
  expect(send.mock.calls).toEqual([["Day: 2026-03-29\nCity: Porto\nMode: Two\nNotify: Yes"]]);
});

test("a local edit is preserved exactly in an explicit run request", () => {
  const send = draw('Draft("code","Task","pass")');
  fireEvent.change(screen.getByLabelText("Code"), { target: { value: "def f():\n    return 3" } });
  expect(send).not.toHaveBeenCalled();
  press(screen.getByText("Ask to run"));
  expect(send.mock.calls).toEqual([["Run this code:\ndef f():\n    return 3"]]);
});

test("search, filter and details preserve a separate selection and checklist", () => {
  const send = draw('Explorer("Plans", [Item("Basic","Free","Local","Personal"),Item("Team","Shared","Hosted","Business")], "grid"), Checklist(["Build","Test"],["Build"])');
  fireEvent.click(screen.getByText("Team"));
  fireEvent.change(screen.getByLabelText("Search"), { target: { value: " FREE " } });
  expect(screen.queryByText("Team")).toBeNull();
  fireEvent.click(screen.getByText("Details"));
  expect(screen.getByText("Selected · Team")).toBeTruthy();
  fireEvent.click(screen.getByText("Test"));
  expect(screen.getByText("2 of 2")).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
});

test("numeric sorting keeps missing values separate from zero", () => {
  draw('DataTable(["Price"], [[100],[null],[9],[0]])');
  fireEvent.click(screen.getByText("Price"));
  expect(screen.getAllByRole("cell").map(e => e.textContent)).toEqual(["0", "9", "100", "Unavailable"]);
});
