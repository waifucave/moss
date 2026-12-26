// The strip's width and the side panel's edge in MOSS's window (the owner's points 3, 4 and 7): the strip is as wide as the iPhone's;
// the panel's edge is MOSS Code's handle, a drag or an arrow key resizes and is kept, a double click puts the default back; every
// dividing line is the one line token; a cut name fades, never "…".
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
  test("the strip is the iPhone's 76 points wide and the panel starts at 340 px, the same numbers as the CSS", () => {
    const rail = readFileSync(join(import.meta.dir, "../../ios/Packages/MossPhoneKit/Sources/MossPhoneKit/Views/HostRail.swift"), "utf8");
    expect(rail).toContain(`static let width: CGFloat = ${E.LIST_WIDTH}`);
    expect(E.PANEL_DEFAULT).toBe(340);
    expect(css).toContain(`--list-w: ${E.LIST_WIDTH}px;`);
    expect(css).toContain("--panel-w: 340px;");
    expect(css).toContain("grid-template-columns: var(--list-w) minmax(0, 1fr) var(--panel-w)");
  });

  test("only the open panel's edge has a handle: the strip has one width", () => {
    const r = render(h(Host, { panel: false }));
    expect(document.querySelectorAll("[data-divider]")).toHaveLength(0);
    r.rerender(h(Host, { panel: true }));
    expect([...document.querySelectorAll("[data-divider]")].map((e) => e.getAttribute("data-divider"))).toEqual(["panel"]);
  });

  test("the panel's handle grows the panel leftwards", async () => {
    const r = render(h(Host, { panel: true }));
    const handle = document.querySelector("[data-divider=panel]") as HTMLElement;
    await act(async () => { fireEvent.keyDown(handle, { key: "ArrowLeft" }); fireEvent.keyUp(handle, { key: "ArrowLeft" }); });
    const width = () => (r.getByTestId("win") as HTMLElement).style.getPropertyValue("--panel-w");
    expect(width()).toBe("356px");
    expect(localStorage.getItem(E.PANEL_KEY)).toBe("356");
    await act(async () => { fireEvent.doubleClick(handle); });
    expect(width()).toBe("340px");
    expect(localStorage.getItem(E.PANEL_KEY)).toBeNull();
  });

  test("the conversation keeps its least room: a column is never wider than the window leaves it", () => {
    expect(E.edgeLimits(1280, E.LIST_WIDTH, E.PANEL_MIN, E.PANEL_MAX)).toEqual({ min: E.PANEL_MIN, max: E.PANEL_MAX });
    expect(E.edgeLimits(1000, E.LIST_WIDTH, E.PANEL_MIN, E.PANEL_MAX).max).toBe(1000 - E.LIST_WIDTH - E.CONVERSATION_MIN);
    expect(E.edgeLimits(640, E.LIST_WIDTH, E.PANEL_MIN, E.PANEL_MAX).max).toBe(E.PANEL_MIN);
  });

  test("the handle is not drawn where the panel lies over the conversation", () => {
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
    // (Between the rows of a card with a rim the line is the rim's, which it runs into: DESIGN.md, 2026-12-25.)
    expect([...new Set(sided)].sort()).toEqual(["var(--card-rim)", "var(--line)"]);
    expect([...all.matchAll(/([^{}]+)\{[^{}]*border-(?:top|right|bottom|left):\s*1px solid var\(--card-rim\)/g)].map((m) => m[1]!.trim())).toEqual([".agents li + li::before"]);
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
