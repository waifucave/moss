import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { useEffect, useRef } from "react";
import { markKeyMoves } from "../client/key-moves";

function Win() {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => markKeyMoves(box.current!), []);
  return <div ref={box} data-win><textarea aria-label="box" /><input type="search" aria-label="search" /><input aria-label="address" /><button type="button">Send</button><div role="tabpanel" tabIndex={0}>panel</div></div>;
}
const mount = () => {
  const { container } = render(<Win />);
  const win = container.querySelector<HTMLElement>("[data-win]")!;
  const parts = [...win.querySelectorAll<HTMLElement>("textarea, input, [role=tabpanel]")];
  return { win, parts, button: win.querySelector("button")!, shown: () => win.hasAttribute("data-keys") };
};
afterEach(cleanup);

describe("where the focus is shows only while the person moves with keys", () => {
  test("Shift, Command, Option or Control alone brings up nothing, in the box, a search field, the address line or a panel", () => {
    const { parts, shown } = mount();
    expect(parts.length).toBe(4);
    for (const part of parts) for (const key of ["Shift", "Meta", "Alt", "Control"]) {
      part.focus();
      fireEvent.keyDown(part, { key });
      expect([part.getAttribute("aria-label"), key, shown()]).toEqual([part.getAttribute("aria-label"), key, false]);
    }
  });

  test("the system's shortcut for a picture of the screen brings up nothing", () => {
    const { parts, shown } = mount();
    for (const part of parts) for (const key of ["Meta", "Shift", "4"]) fireEvent.keyDown(part, { key, metaKey: true, shiftKey: true });
    expect(shown()).toBe(false);
  });

  test("Tab and the arrow keys show it; a press takes it away", () => {
    const { win, button, shown } = mount();
    for (const key of ["Tab", "ArrowDown", "ArrowLeft"]) {
      fireEvent.keyDown(button, { key });
      expect([key, shown()]).toEqual([key, true]);
      fireEvent.pointerDown(win);
      expect([key, shown()]).toEqual([key, false]);
    }
  });

  test("typing in a field takes it away, and an arrow that moves the caret does not show it", () => {
    const { parts, shown } = mount();
    const box = parts[0]!;
    fireEvent.keyDown(box, { key: "Tab" });
    expect(shown()).toBe(true);
    fireEvent.keyDown(box, { key: "a" });
    expect(shown()).toBe(false);
    fireEvent.keyDown(box, { key: "ArrowLeft" });
    expect(shown()).toBe(false);
  });
});
