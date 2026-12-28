// The side panel's width: its edge is a drag handle (a vertical separator) with keys, a double click for the default and limits;
// the width kept is ONE value, told once on release. Geometry is a stub (the test document lays nothing out).
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { clampPanelWidth, CONVERSATION_MIN, conversationMin, keptWidthOf, panelLimits, PANEL_MIN } from "../client/PanelResize";
import { BotTab, Window, type WindowProps } from "../client/Window";

const proto = HTMLElement.prototype as unknown as { getBoundingClientRect: () => DOMRect };
const was = proto.getBoundingClientRect;
/** The drawn widths the stub answers: the window, its sidebar, and the panel (which the stub reads from the panel's own `--cl-panel-w`
 *  once the window set it, else the default drawn width `panel`). */
let box = { win: 1440, side: 247, panel: 600 };
beforeEach(() => {
  box = { win: 1440, side: 247, panel: 600 };
  proto.getBoundingClientRect = function (this: HTMLElement) {
    let width = 0;
    if (this.classList.contains("cl-window")) width = box.win;
    else if (this.classList.contains("cl-window__sidebar")) width = box.side;
    else if (this.classList.contains("cl-window__panel")) {
      const set = this.closest<HTMLElement>(".cl-window")?.style.getPropertyValue("--cl-panel-w");
      width = set ? Number.parseInt(set, 10) : box.panel;
    }
    return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
});
afterEach(() => {
  cleanup();
  proto.getBoundingClientRect = was;
});

function frame(props: Partial<WindowProps> = {}) {
  return (
    <Window sidebar={<div>sidebar</div>} title="T" panel={<div>panel</div>} {...props}>
      <BotTab conversation={<div>conversation</div>} composer={<div>composer</div>} />
    </Window>
  );
}
const win = () => document.querySelector(".cl-window") as HTMLElement;
const handle = () => document.querySelector<HTMLElement>('[role="separator"]')!;
const now = () => Number(handle().getAttribute("aria-valuenow"));
const pointer = (el: Element, type: "pointerdown" | "pointermove" | "pointerup", clientX: number) => fireEvent(el, new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 }));

describe("the limits", () => {
  test("at least 320 px; in the column at most 60% of the area right of the sidebar, and the conversation keeps 360 px", () => {
    // 1440 wide, sidebar 247: the area is 1193; 60% is 715 and the conversation would keep 833.
    expect(panelLimits(1440, 247, false)).toEqual({ min: 320, max: 715 });
    // 1024 wide: the area is 777; 60% is 466 but the conversation's 360 leaves 417.
    expect(panelLimits(1024, 247, false)).toEqual({ min: 320, max: 417 });
    // A drawer covers the conversation: up to 92% of the window.
    expect(panelLimits(600, 247, true)).toEqual({ min: 320, max: 552 });
    expect(clampPanelWidth(100, { min: 320, max: 715 })).toBe(320);
    expect(clampPanelWidth(900, { min: 320, max: 715 })).toBe(715);
  });

  test("with larger text the conversation keeps as much of the window as ever: in a window 1024 wide the panel still stands beside it", () => {
    expect([conversationMin(), conversationMin(1), conversationMin(0.9), conversationMin(1.125)]).toEqual([CONVERSATION_MIN, CONVERSATION_MIN, CONVERSATION_MIN, 320]);
    // 1024 points at Large are 910 of the page's own pixels, the sidebar 265 of them.
    expect(910 - 265).toBeGreaterThanOrEqual(conversationMin(1.125) + PANEL_MIN);
    expect(panelLimits(910, 265, false, 1.125)).toEqual({ min: 320, max: 325 });
  });

  test("a stored value counts only as a width in range", () => {
    expect([keptWidthOf(520), keptWidthOf(PANEL_MIN - 1), keptWidthOf("520"), keptWidthOf(Number.NaN), keptWidthOf(undefined), keptWidthOf(520.4)]).toEqual([520, undefined, undefined, undefined, undefined, 520]);
  });
});

describe("the handle", () => {
  test("is a focusable vertical separator with its value, least and most in px", () => {
    render(frame());
    const h = handle();
    expect(h.getAttribute("aria-orientation")).toBe("vertical");
    expect(h.getAttribute("tabindex")).toBe("0");
    expect(h.getAttribute("aria-label")).toBe("Resize the panel");
    expect([h.getAttribute("aria-valuenow"), h.getAttribute("aria-valuemin"), h.getAttribute("aria-valuemax")]).toEqual(["600", "320", "715"]);
    // With no kept width the window leaves the panel as the stylesheet draws it.
    expect(win().hasAttribute("data-panel-sized")).toBe(false);
    expect(win().style.getPropertyValue("--cl-panel-w")).toBe("");
  });

  test("has none where there is no panel, or the panel is a sheet", () => {
    render(frame({ panel: undefined }));
    expect(handle()).toBeNull();
    cleanup();
    render(frame({ shape: { bar: "standard", panel: "sheet", vars: {} } }));
    expect(handle()).toBeNull();
  });

  test("dragging sets the width within the limits, and tells it once, on release", () => {
    const keep = mock((_px: number | undefined) => undefined);
    render(frame({ onPanelWidth: keep }));
    pointer(handle(), "pointerdown", 1000);
    expect(win().hasAttribute("data-resizing")).toBe(true);
    pointer(handle(), "pointermove", 900); // the edge moved left 100: 700
    expect(win().style.getPropertyValue("--cl-panel-w")).toBe("700px");
    expect(now()).toBe(700);
    pointer(handle(), "pointermove", 500); // 1100: held to the most
    expect(now()).toBe(715);
    pointer(handle(), "pointermove", 1900); // 200: held to the least
    expect(win().style.getPropertyValue("--cl-panel-w")).toBe("320px");
    expect(keep).not.toHaveBeenCalled();
    pointer(handle(), "pointerup", 1900);
    expect(keep.mock.calls).toEqual([[320]]);
    expect(win().hasAttribute("data-resizing")).toBe(false);
    expect(win().hasAttribute("data-panel-sized")).toBe(true);
  });

  test("a press that never moves keeps nothing", () => {
    const keep = mock((_px: number | undefined) => undefined);
    render(frame({ onPanelWidth: keep }));
    pointer(handle(), "pointerdown", 1000);
    pointer(handle(), "pointerup", 1000);
    expect(keep).not.toHaveBeenCalled();
    expect(win().hasAttribute("data-panel-sized")).toBe(false);
  });

  test("the arrow keys move the edge 16 px, and with Shift 64 px; the width is told when the key is released", () => {
    const keep = mock((_px: number | undefined) => undefined);
    render(frame({ onPanelWidth: keep }));
    fireEvent.keyDown(handle(), { key: "ArrowLeft" }); // the edge moves left: wider
    expect(now()).toBe(616);
    fireEvent.keyDown(handle(), { key: "ArrowLeft", shiftKey: true });
    expect(now()).toBe(680);
    fireEvent.keyDown(handle(), { key: "ArrowRight" });
    expect(now()).toBe(664);
    fireEvent.keyDown(handle(), { key: "ArrowRight", shiftKey: true });
    expect(now()).toBe(600);
    expect(keep).not.toHaveBeenCalled();
    fireEvent.keyUp(handle(), { key: "ArrowRight" });
    expect(keep.mock.calls).toEqual([[600]]);
    // The keys stop at the limits.
    for (let i = 0; i < 30; i++) fireEvent.keyDown(handle(), { key: "ArrowLeft", shiftKey: true });
    expect(now()).toBe(715);
    fireEvent.keyDown(handle(), { key: "Tab" });
    expect(now()).toBe(715);
  });

  test("a double click puts the default back", () => {
    const keep = mock((_px: number | undefined) => undefined);
    const { rerender } = render(frame({ panelWidth: 500, onPanelWidth: keep }));
    expect(win().style.getPropertyValue("--cl-panel-w")).toBe("500px");
    fireEvent.doubleClick(handle());
    expect(keep.mock.calls).toEqual([[undefined]]);
    expect(win().hasAttribute("data-panel-sized")).toBe(false);
    expect(win().style.getPropertyValue("--cl-panel-w")).toBe("");
    rerender(frame({ panelWidth: undefined, onPanelWidth: keep }));
    expect(now()).toBe(600);
  });

  test("a kept width is held to the room the window leaves, and returns when the window grows again", () => {
    const watchers: (() => void)[] = [];
    const had = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class { constructor(cb: () => void) { watchers.push(cb); } observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
    try {
      render(frame({ panelWidth: 700 }));
      expect(win().style.getPropertyValue("--cl-panel-w")).toBe("700px");
      box = { win: 1024, side: 247, panel: 600 };
      act(() => watchers.forEach((w) => w()));
      expect(win().style.getPropertyValue("--cl-panel-w")).toBe("417px");
      box = { win: 1440, side: 247, panel: 600 };
      act(() => watchers.forEach((w) => w()));
      expect(win().style.getPropertyValue("--cl-panel-w")).toBe("700px");
    } finally {
      globalThis.ResizeObserver = had;
    }
  });

  test("the conversation keeps at least 360 px: the width never passes the room", () => {
    box = { win: 1024, side: 247, panel: 400 };
    render(frame({ panelWidth: 700 }));
    expect(win().style.getPropertyValue("--cl-panel-w")).toBe("417px");
    expect(handle().getAttribute("aria-valuemax")).toBe("417");
  });

  test("under 720 px the column is an overlay drawer: the handle stays within the drawer's own limits", () => {
    box = { win: 600, side: 247, panel: 460 };
    render(frame({ panelWidth: 700 }));
    expect(win().getAttribute("data-panel-mode")).toBe("drawer");
    expect(win().hasAttribute("data-panel-over")).toBe(true);
    expect([handle().getAttribute("aria-valuemin"), handle().getAttribute("aria-valuemax")]).toEqual(["320", "552"]);
    expect(win().style.getPropertyValue("--cl-panel-w")).toBe("552px");
  });

  test("a window whose room beside the sidebar can't hold both draws the drawer too, never a strip of a panel; without the sidebar both fit", () => {
    box = { win: 760, side: 264, panel: 134 };
    render(frame());
    expect(win().getAttribute("data-panel-mode")).toBe("drawer");
    cleanup();
    box = { win: 760, side: 0, panel: 320 };
    render(frame());
    expect(win().getAttribute("data-panel-mode")).toBe("column");
  });

  test("where the sidebar leaves no room for both, the panel lies over the conversation at a width it can be used at; with the sidebar away they stand side by side", () => {
    box = { win: 800, side: 264, panel: 460 };
    render(frame({ panelWidth: 320 }));
    expect(win().getAttribute("data-panel-mode")).toBe("drawer");
    expect(win().style.getPropertyValue("--cl-panel-w")).toBe("320px");
    cleanup();
    box = { win: 944, side: 264, panel: 320 };
    render(frame());
    expect(win().getAttribute("data-panel-mode")).toBe("column");
    cleanup();
    box = { win: 800, side: 0, panel: 400 };
    render(frame());
    expect(win().getAttribute("data-panel-mode")).toBe("column");
  });

  test("a window too narrow to move the drawer in has no handle", () => {
    box = { win: 340, side: 0, panel: 300 };
    render(frame());
    expect(win().getAttribute("data-panel-mode")).toBe("drawer");
    expect(handle()).toBeNull();
  });

  test("a layout's own drawer takes the same width, and a wide window is no drawer", () => {
    box = { win: 1440, side: 247, panel: 460 };
    render(frame({ shape: { bar: "standard", panel: "drawer", vars: { "--cl-shape-panel-width": "460px" } }, panelWidth: 520 }));
    expect(win().getAttribute("data-panel-mode")).toBe("drawer");
    expect(win().style.getPropertyValue("--cl-panel-w")).toBe("520px");
    cleanup();
    render(frame());
    expect(win().getAttribute("data-panel-mode")).toBe("column");
  });
});

describe("the panel filling the area", () => {
  test("in the column it draws no edge handle, and the kept width is not touched; the split brings the handle back", () => {
    const { rerender } = render(frame({ panelFull: true, panelWidth: 500 }));
    expect(win().hasAttribute("data-panel-full")).toBe(true);
    expect(document.querySelector('[role="separator"]')).toBeNull();
    rerender(frame({ panelWidth: 500 }));
    expect(win().hasAttribute("data-panel-full")).toBe(false);
    expect(now()).toBe(500);
  });

  test("a narrow window shows the panel as a drawer, which already covers the conversation: no full-area state is drawn", () => {
    box = { win: 600, side: 247, panel: 460 };
    render(frame({ panelFull: true }));
    expect(win().getAttribute("data-panel-mode")).toBe("drawer");
    expect(win().hasAttribute("data-panel-full")).toBe(false);
  });
});
