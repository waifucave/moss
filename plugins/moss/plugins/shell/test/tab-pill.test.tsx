// A tab pill's floating copy (a cut or compact name shown whole over its neighbours) never stands between the pointer and the pill's own
// close mark: none starts from the close mark, and none after a press until the pointer has left the pill.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { TAB_FLOAT_DELAY_MS, TabPill } from "../client/TabPill";

afterEach(cleanup);

const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const floating = () => document.querySelector("[data-pill-float]") !== null;

function mount(onClose: () => void = () => {}, onSelect: () => void = () => {}) {
  render(
    <div className="cl-window">
      <TabPill row="panel" title="Sheets" others={[]} selected compact closeLabel="Close Sheets" onSelect={onSelect} onClose={onClose} />
    </div>,
  );
  return document.querySelector<HTMLElement>("[data-pill]")!;
}

describe("a tab's floating copy and its close mark", () => {
  test("a compact tab rested on floats its whole name", async () => {
    const pill = mount();
    fireEvent.pointerOver(pill.querySelector(".cl-tab__main")!);
    await wait(TAB_FLOAT_DELAY_MS + 50);
    expect(floating()).toBe(true);
  });

  test("a pointer that comes onto the close mark starts no copy, and the close mark closes", async () => {
    let closed = 0;
    const pill = mount(() => closed++);
    const close = pill.querySelector<HTMLElement>(".cl-tab__close")!;
    fireEvent.pointerOver(close);
    fireEvent.pointerMove(close);
    await wait(TAB_FLOAT_DELAY_MS + 50);
    expect(floating()).toBe(false);
    fireEvent.click(close);
    expect(closed).toBe(1);
  });

  test("after a press the tab does not float until the pointer has left it, then floats again", async () => {
    let selected = 0;
    const pill = mount(() => {}, () => selected++);
    const main = pill.querySelector<HTMLElement>(".cl-tab__main")!;
    fireEvent.pointerDown(main);
    fireEvent.click(main);
    fireEvent.pointerOver(main);
    await wait(TAB_FLOAT_DELAY_MS + 50);
    expect([selected, floating()]).toEqual([1, false]);
    fireEvent.pointerOut(main, { relatedTarget: document.body });
    fireEvent.pointerOver(main);
    await wait(TAB_FLOAT_DELAY_MS + 50);
    expect(floating()).toBe(true);
  });
});
