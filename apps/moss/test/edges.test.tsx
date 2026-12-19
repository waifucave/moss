// The list's and the side panel's edges in MOSS's window (the owner's points 3, 4, 7 and 8): each edge is MOSS Code's handle, a drag or
// an arrow key resizes and is kept, a double click puts the default back; the list starts at 300 px; every dividing line is the one
// line token; a cut name fades, never "…".
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, cleanup, fireEvent, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const E = await import("../src/window/edges");

const css = readFileSync(join(import.meta.dir, "..", "src", "window", "window.css"), "utf8");
const pages = readFileSync(join(import.meta.dir, "..", "src", "window", "pages.css"), "utf8");

function Host({ panel }: { panel: boolean }) {
  const e = E.useEdges();
  return h("div", { className: "window", style: e.style, "data-testid": "win" }, e.handles(panel));
}

afterEach(() => { cleanup(); localStorage.clear(); });

describe("MOSS's edges", () => {
  test("the list starts at 300 px (wider than the shell's 264 already) and the panel at 340 px, the same numbers as the CSS", () => {
    expect(E.LIST_DEFAULT).toBe(300);
    expect(E.PANEL_DEFAULT).toBe(340);
    expect(css).toContain("--list-w: 300px;");
    expect(css).toContain("--panel-w: 340px;");
    expect(css).toContain("grid-template-columns: var(--list-w) minmax(0, 1fr) var(--panel-w)");
    const r = render(h(Host, { panel: false }));
    expect((r.getByTestId("win") as HTMLElement).style.getPropertyValue("--list-w")).toBe("300px");
  });

  test("the list's edge has a handle, the panel's one only while the panel is open", () => {
    const r = render(h(Host, { panel: false }));
    expect(document.querySelectorAll("[data-divider=sidebar]")).toHaveLength(1);
    expect(document.querySelectorAll("[data-divider=panel]")).toHaveLength(0);
    r.rerender(h(Host, { panel: true }));
    expect(document.querySelectorAll("[data-divider=panel]")).toHaveLength(1);
  });

  test("an arrow key on the list's handle widens it and the width is kept; a double click puts the default back", async () => {
    const r = render(h(Host, { panel: false }));
    const handle = document.querySelector("[data-divider=sidebar]") as HTMLElement;
    await act(async () => { fireEvent.keyDown(handle, { key: "ArrowRight" }); fireEvent.keyUp(handle, { key: "ArrowRight" }); });
    expect((r.getByTestId("win") as HTMLElement).style.getPropertyValue("--list-w")).toBe("316px");
    expect(localStorage.getItem(E.LIST_KEY)).toBe("316");
    await act(async () => { fireEvent.doubleClick(handle); });
    expect((r.getByTestId("win") as HTMLElement).style.getPropertyValue("--list-w")).toBe("300px");
    expect(localStorage.getItem(E.LIST_KEY)).toBeNull();
  });

  test("the panel's handle grows the panel leftwards", async () => {
    const r = render(h(Host, { panel: true }));
    const handle = document.querySelector("[data-divider=panel]") as HTMLElement;
    await act(async () => { fireEvent.keyDown(handle, { key: "ArrowLeft" }); fireEvent.keyUp(handle, { key: "ArrowLeft" }); });
    expect((r.getByTestId("win") as HTMLElement).style.getPropertyValue("--panel-w")).toBe("356px");
  });

  test("the conversation keeps its least room: a column is never wider than the window leaves it", () => {
    expect(E.edgeLimits(1280, 340, E.LIST_MIN, E.LIST_MAX)).toEqual({ min: E.LIST_MIN, max: E.LIST_MAX });
    expect(E.edgeLimits(1000, 340, E.LIST_MIN, E.LIST_MAX).max).toBe(1000 - 340 - E.CONVERSATION_MIN);
    expect(E.edgeLimits(700, 340, E.LIST_MIN, E.LIST_MAX).max).toBe(E.LIST_MIN);
  });

  test("the handles are not drawn where the list folds to faces", () => {
    const narrow = css.slice(css.indexOf("@media (max-width: 900px)"));
    expect(narrow).toContain(".cl-divider { display: none; }");
  });
});

describe("one dividing line, faded names", () => {
  test("every 1 px dividing line in the window's styles is the line token (the strip's edge too)", () => {
    const all = (css + pages).replace(/\/\*[\s\S]*?\*\//g, "");
    const lines = [...all.matchAll(/border(?:-(?:top|right|bottom|left))?:\s*1px solid ([^;}]+)/g)].map((m) => m[1]!.trim());
    // A control's own outline (a button, a field: all four sides) is not a dividing line.
    const sided = [...all.matchAll(/border-(?:top|right|bottom|left):\s*1px solid ([^;}]+)/g)].map((m) => m[1]!.trim());
    expect(lines.length).toBeGreaterThan(0);
    expect([...new Set(sided)]).toEqual(["var(--line)"]);
  });

  test("no text in the window ends in an ellipsis: cut text fades", () => {
    expect(css + pages).not.toContain("text-overflow: ellipsis");
    expect(css).toMatch(/\.row__name, \.row__last, \.attachment__name \{ text-overflow: clip; animation: moss-fade-end/);
    expect(css).toContain("@keyframes moss-fade-end");
  });
});

describe("a bot panel's rows with a very long model name", () => {
  // The layout itself is measured in the renders (test-runs.ts, settings-tab-bot-panel-long-model): happy-dom draws no boxes. These are
  // the rules that keep it: the page's one column may shrink below a long menu, a row's label never shrinks, a menu does.
  const rule = (selector: string): string => {
    const at = pages.indexOf(`${selector} {`);
    expect([selector, at >= 0]).toEqual([selector, true]);
    return pages.slice(at, pages.indexOf("}", at));
  };
  test("the page's one column can shrink, so a long menu never pushes Speed, Effort or Save past the panel's edge", () => {
    expect(rule(".ma2-bot")).toContain("grid-template-columns: minmax(0, 1fr)");
  });
  test("\"Runs on\" never shrinks or wraps; the menu beside it shrinks, and its select with it", () => {
    expect(rule(".ma2-row__label")).toContain("flex: none");
    expect(rule(".ma2-row .ma2-pick")).toContain("min-width: 0");
    expect(rule(".ma2-pick select")).toContain("min-width: 0");
    expect(rule(".ma2-pick select")).toContain("max-width: 100%");
  });
});
