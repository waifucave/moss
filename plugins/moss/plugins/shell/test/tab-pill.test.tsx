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

  test("a pointer that comes to rest where the mark will be, before it is drawn, starts no copy either", async () => {
    const pill = mount();
    pill.querySelector(".cl-tab__close")!.getBoundingClientRect = () => new DOMRect(60, 4, 20, 20);
    const main = pill.querySelector(".cl-tab__main")!;
    fireEvent.pointerOver(main, { clientX: 70, clientY: 14 });
    fireEvent.pointerMove(main, { clientX: 70, clientY: 14 });
    await wait(TAB_FLOAT_DELAY_MS + 50);
    expect(floating()).toBe(false);
    fireEvent.pointerOut(main, { relatedTarget: document.body });
    fireEvent.pointerOver(main, { clientX: 20, clientY: 14 });
    await wait(TAB_FLOAT_DELAY_MS + 50);
    expect(floating()).toBe(true);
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

describe("a middle press on a tab", () => {
  const middle = (el: Element) => fireEvent(el, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));

  for (const row of ["session", "panel"] as const) {
    test(`closes it in the ${row} row, in front or not, and does not select it`, () => {
      const did: string[] = [];
      render(<>{[true, false].map((on) => <TabPill key={String(on)} row={row} title={on ? "One" : "Two"} others={[]} selected={on} closeLabel="Close" onSelect={() => did.push("select")} onClose={() => did.push(on ? "One" : "Two")} />)}</>);
      for (const pill of document.querySelectorAll("[data-pill]")) middle(pill.querySelector(".cl-tab__main")!);
      expect(did).toEqual(["One", "Two"]);
    });
  }

  test("a tab that has no close mark stays, and the other extra buttons close nothing", () => {
    let closed = 0;
    render(<><TabPill row="session" title="Alone" others={[]} selected closeLabel="Close" onSelect={() => {}} /><TabPill row="panel" title="Files" others={[]} selected closeLabel="Close" onSelect={() => {}} onClose={() => closed++} /></>);
    const [alone, files] = [...document.querySelectorAll("[data-pill]")];
    middle(alone!);
    fireEvent(files!, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 2 }));
    expect([closed, document.querySelectorAll("[data-pill]").length]).toEqual([0, 2]);
  });
});

describe("a tab's name", () => {
  test("a long file name is cut in the middle: its start fades, its whole extension stays, the whole name on hover and for a screen reader", () => {
    render(<TabPill row="panel" title="Quarterly budget forecast 2026.xlsx" others={[]} selected={false} closeLabel="Close" onSelect={() => {}} />);
    const main = document.querySelector<HTMLElement>(".cl-tab__main")!;
    expect(document.querySelector(".cl-tab__stem")?.textContent).toBe("Quarterly budget forecast 2026");
    expect(document.querySelector(".cl-tab__tail")?.textContent).toBe(".xlsx");
    // The extension is never cut: its part has no width cap.
    expect(document.querySelector(".cl-tab__tail")?.classList.contains("cl-tab__tail--ext")).toBe(true);
    expect(main.getAttribute("title")).toBe("Quarterly budget forecast 2026.xlsx");
    expect(main.getAttribute("aria-label")).toBe("Quarterly budget forecast 2026.xlsx");
    expect(main.textContent).not.toContain("…");
  });

  test("two tabs of one editor with different files are told apart by their names", () => {
    const titles = ["Budget.xlsx", "Payroll.xlsx"];
    render(
      <div role="tablist">
        {titles.map((t) => <TabPill key={t} row="panel" title={t} others={titles} selected={false} closeLabel={`Close ${t}`} onSelect={() => {}} />)}
      </div>,
    );
    const names = [...document.querySelectorAll<HTMLElement>("[role=tab]")].map((el) => el.getAttribute("aria-label"));
    expect(names).toEqual(["Budget.xlsx", "Payroll.xlsx"]);
  });

  test("a title with markup in it is shown as plain text", () => {
    const title = '<img src=x onerror="alert(1)"><b>Report</b>.pdf';
    render(<TabPill row="panel" title={title} others={[]} selected={false} closeLabel="Close" onSelect={() => {}} />);
    const main = document.querySelector<HTMLElement>(".cl-tab__main")!;
    expect(main.querySelector("img, b")).toBeNull();
    expect(main.textContent).toBe(title);
  });

  test("a session tab's status dot keeps its own label: the name is read from the text", () => {
    render(<TabPill row="session" title="Fix the build" others={[]} selected={false} closeLabel="Close" onSelect={() => {}} lead={<span role="img" aria-label="Working" />} />);
    expect(document.querySelector(".cl-tab__main")!.hasAttribute("aria-label")).toBe(false);
  });
});
