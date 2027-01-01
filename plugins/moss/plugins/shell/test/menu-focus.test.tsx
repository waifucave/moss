// The kit's menu (MOSS Code's) and the keyboard: it takes it as it opens, and being drawn again (the sidebar and the box read the plans every five
// minutes) is no new opening. A person who has moved on keeps the keyboard where they are.
import { ChoiceMenu } from "@waifucave/moss-plugin-sdk/choice-menu";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";

afterEach(() => { cleanup(); document.body.replaceChildren(); });

const opener = { current: null as HTMLButtonElement | null };
const closeAlways = () => {};
const menu = (rows: readonly string[], onClose: () => void) => (
  <ChoiceMenu label="Menu" side="start" opener={opener} onClose={onClose} sections={[{ items: rows.map((id) => ({ id, label: id, action: true })) }]} />
);
const ROWS = ["one", "two", "three"];
const row = (name: string) => screen.getByRole("menuitem", { name });
/** Where the keyboard is, in words. */
const keyboard = () => document.activeElement === null || document.activeElement === document.body ? "nowhere" : document.activeElement.textContent || document.activeElement.tagName;

test("a menu let go of doesn't take the keyboard when it is drawn again", () => {
  const drawn = render(menu(ROWS, closeAlways));
  expect(keyboard()).toBe("one");
  row("one").blur();
  drawn.rerender(menu(ROWS, closeAlways));
  expect(keyboard()).toBe("nowhere");
  // Nor when the row that had it goes away only now.
  drawn.rerender(menu(["two", "three"], closeAlways));
  expect(keyboard()).toBe("nowhere");
});

test("drawn again with a new onClose, the keyboard stays on the row the person is on", () => {
  const drawn = render(menu(ROWS, () => {}));
  row("three").focus();
  drawn.rerender(menu(ROWS, () => {}));
  expect(keyboard()).toBe("three");
});

test("drawn again with a new onClose, a field outside the menu keeps the keyboard", () => {
  const drawn = render(menu(ROWS, () => {}));
  const field = document.body.appendChild(document.createElement("input"));
  field.focus();
  drawn.rerender(menu(ROWS, () => {}));
  expect(keyboard()).toBe("INPUT");
});

test("a row that goes away with the keyboard hands it to the first row, also where the new rows come a draw later", () => {
  const drawn = render(menu(ROWS, closeAlways));
  row("two").focus();
  drawn.rerender(menu(["four", "five"], closeAlways));
  expect(keyboard()).toBe("four");
  drawn.rerender(menu([], closeAlways));
  expect(keyboard()).toBe("nowhere");
  drawn.rerender(menu(["six", "seven"], closeAlways));
  expect(keyboard()).toBe("six");
});
