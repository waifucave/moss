// Whether the person holds something in a document (`src/main/held-press.ts`): what each frame's preload and the browser's view tell the main process.
import { expect, test } from "bun:test";
import { tellHeld } from "../src/main/held-press";

function page() {
  const listeners = new Map<string, (e: { isTrusted: boolean; buttons?: number }) => void>();
  const said: boolean[] = [];
  tellHeld({ addEventListener: (type: string, fn: unknown) => { listeners.set(type, fn as never); } } as never, (held) => { said.push(held); });
  return { said, does: (type: string, buttons?: number, isTrusted = true) => listeners.get(type)?.({ isTrusted, ...(buttons === undefined ? {} : { buttons }) }) };
}

test("a press is held until its release, said once each", () => {
  const p = page();
  p.does("pointerdown", 1);
  p.does("pointermove", 1);
  expect(p.said).toEqual([true]);
  p.does("pointerup", 0);
  p.does("pointermove", 0);
  expect(p.said).toEqual([true, false]);
});

test("a drag of the browser's own is held past its cancelled pointer, to the drag's end", () => {
  const p = page();
  p.does("pointerdown", 1);
  p.does("dragstart");
  p.does("pointercancel", 0);
  expect(p.said).toEqual([true]);
  p.does("dragend");
  expect(p.said).toEqual([true, false]);
  // The next press without a drag ends with its cancel, as a finger's that begins to scroll does.
  p.does("pointerdown", 1);
  p.does("pointercancel", 0);
  expect(p.said).toEqual([true, false, true, false]);
});

test("an end the document never heard of is known by the next move with nothing held, or as it goes", () => {
  const p = page();
  p.does("pointerdown", 1);
  p.does("dragstart");
  p.does("pointermove", 0);
  p.does("pointerdown", 1);
  p.does("pagehide");
  expect(p.said).toEqual([true, false, true, false]);
});

test("a page's made-up events say nothing", () => {
  const p = page();
  p.does("pointerdown", 1, false);
  expect(p.said).toEqual([]);
});
