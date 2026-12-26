import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cssVariable, TOKENS } from "../client/tokens";
import { COLOR_LITERAL, frameUnsafeRules, parseCss, positionedRules } from "./css";

const css = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");

/** Leaves that may move or fade: they never hold a sealed frame. */
// A name's fade (a mask over its end) is on text, which holds nothing.
const LEAVES: string[] = [".cl-sidebar-icon", ".cl-sidebar__title", ".cl-sidebar__tree-name", ".cl-sidebar__project-name", ".cl-sidebar__account-detail",
  // The list fades into the account row while there is more below: it holds session rows, never a sealed frame.
  ".cl-sidebar__scroll",
  // A session's state mark: an empty span (Sidebar.tsx, role img), so its turning ring can hold nothing.
  ".cl-sidebar__state"];

/** Nothing in the sidebar leaves the flow. */
/** A row's menu floats over the list it hangs in, inside the sidebar's width. */
// The arrow over a row stands on its place after the name, inside that row.
const POSITIONED: string[] = [".cl-sidebar__fold", ".cl-sidebar__menu", ".cl-sidebar__talk"];

describe("the sidebar stylesheet", () => {
  test("uses exactly the tokens tokens.ts names", () => {
    const used = new Set([...css.matchAll(/var\((--moss-[a-z0-9_-]+)/g)].map((m) => m[1]));
    const listed = new Set(TOKENS.map(cssVariable));
    expect([...used].filter((v) => !listed.has(v!))).toEqual([]);
    expect([...listed].filter((v) => !used.has(v))).toEqual([]);
  });

  test("holds no colour literals: every colour is a token", () => {
    const offenders = parseCss(css).flatMap((rule) =>
      rule.declarations.filter((d) => COLOR_LITERAL.test(d.value)).map((d) => `${rule.prelude} { ${d.property}: ${d.value} }`),
    );
    expect(offenders).toEqual([]);
  });

  test("never fades, filters, clips or transforms anything that could hold a sealed frame", () => {
    expect(frameUnsafeRules(css, LEAVES)).toEqual([]);
  });

  test("positions only its listed elements out of the flow, and none reaches outside the part", () => {
    const positioned = positionedRules(css);
    expect(positioned.map((p) => p.selector).sort()).toEqual([...POSITIONED].sort());
    expect(positioned.filter((p) => p.escapes).map((p) => p.selector).filter((x) => x !== ".cl-sidebar__menu")).toEqual([]);
  });

  test("animations stop for reduced motion", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

describe("names fade, never an ellipsis (docs/brand.md, the fade)", () => {
  test("a session's, a project's and a row's name clip and fade over --cl-fade when they do not fit", () => {
    const rules = parseCss(css);
    expect(rules.filter((r) => r.declarations.some((d) => d.value.includes("ellipsis"))).map((r) => r.prelude)).toEqual([]);
    const fade = rules.find((r) => r.prelude.includes(".cl-sidebar__title[data-cut]"));
    expect(fade?.declarations.find((d) => d.property === "mask-image")?.value).toBe("linear-gradient(to right, var(--moss-color-text) calc(100% - var(--cl-fade, 24px)), transparent)");
  });
});

describe("as in the owner's pictures", () => {
  const rules = parseCss(css);
  const decl = (selector: string, property: string) =>
    rules.find((r) => r.context.length === 0 && r.prelude.split(",").map((x) => x.trim()).includes(selector))?.declarations.find((d) => d.property === property)?.value;

  test("a folder's heading is 12 medium: nothing that speaks of every button outranks a button's own class", () => {
    expect(rules.filter((r) => r.prelude.split(",").some((x) => /^\.cl-sidebar button$/.test(x.trim()))).map((r) => r.prelude)).toEqual([]);
    // Said with the sidebar's class: the window's own `.cl-window button { font: inherit }` outranks a single class.
    expect([decl(".cl-sidebar .cl-sidebar__project-toggle", "font-size"), decl(".cl-sidebar .cl-sidebar__project-toggle", "font-weight")]).toEqual(["var(--moss-font-size-caption)", "var(--moss-font-weight-medium)"]);
  });

  test("the selected row's dots and the button beside the window's own are as bright as the words; the foot's circle has the person's colour", () => {
    expect(decl('.cl-sidebar__agent:has(> [aria-current="page"]) > .cl-sidebar__close', "color")).toBe("var(--moss-color-text)");
    expect(decl(".cl-sidebar__top > .cl-sidebar__icon-button", "color")).toBe("var(--moss-color-text)");
    expect([decl(".cl-sidebar__avatar", "background"), decl(".cl-sidebar__avatar", "color")]).toEqual(["var(--cl-person, var(--moss-color-control))", "var(--cl-person-ink, var(--moss-color-text-secondary))"]);
  });
});

describe("the sidebar's places, as measured in the look reference (points)", () => {
  const rules = parseCss(css);
  const decl = (selector: string, property: string) => rules.find((r) => r.context.length === 0 && r.prelude.split(",").map((x) => x.trim()).includes(selector))?.declarations.find((d) => d.property === property)?.value;

  test("a row's words stand in its middle: its line is a whole number of points", () => {
    const line = Number.parseFloat(decl(".cl-sidebar__row", "line-height")!), row = Number.parseFloat(decl(".cl-sidebar__row", "min-height")!);
    expect([line, row, Number.isInteger((row - line) / 2)]).toEqual([18, 32, true]);
  });

  test("an action's sign stands a point further out, its words where they were; a row's dots end 16 from the sidebar's edge", () => {
    expect(decl(".cl-sidebar__action > svg", "margin")).toBe("0 1px 0 -1px");
    expect([decl(".cl-sidebar__agent > .cl-sidebar__close", "margin-right"), decl(".cl-sidebar__close", "width")]).toEqual(["4px", "24px"]);
  });

  test("a row's mark is 6 across, and its dots keep a ground while their menu is open", () => {
    expect([decl(".cl-sidebar__state", "width"), decl(".cl-sidebar__state", "height")]).toEqual(["6px", "6px"]);
    expect(decl(".cl-sidebar__agent[data-menu] > .cl-sidebar__close:last-child", "background")).toContain("6%");
  });

  test("both halves of the switch are drawn in the words' colour, and an arrow with nowhere to go at half of it", () => {
    expect(decl(".cl-sidebar__switch-option", "color")).toBe("var(--moss-color-text)");
    expect(decl(".cl-sidebar__places > .cl-sidebar__icon-button:disabled", "color")).toBe("color-mix(in srgb, var(--moss-color-text) 50%, transparent)");
  });

  test("the foot is 44 under its line, and the plan's ring is 14 across", () => {
    expect([decl(".cl-sidebar__footer", "height"), decl(".cl-sidebar__footer", "border-top")]).toEqual(["45px", "1px solid color-mix(in srgb, var(--moss-color-text) 13%, transparent)"]);
    const ring = readFileSync(join(import.meta.dir, "../client/AccountMenu.tsx"), "utf8");
    const r = [...ring.matchAll(/<circle [^>]* r="([\d.]+)"/g)].map((m) => Number(m[1]));
    expect(r.map((x) => 2 * x + Number.parseFloat(decl(".cl-sidebar__plan circle", "stroke-width")!))).toEqual([14, 14]);
  });
});

describe("the account row keeps the gear in view", () => {
  test("this environment's name takes the room left, gives way first and fades; the gear keeps its size", () => {
    const rules = parseCss(css);
    const decl = (selector: string, property: string) =>
      rules.find((r) => r.context.length === 0 && r.prelude.split(",").map((x) => x.trim()).includes(selector))?.declarations.find((d) => d.property === property)?.value;
    expect([decl(".cl-sidebar__account-detail", "flex"), decl(".cl-sidebar__account-detail", "min-width"), decl(".cl-sidebar__account-detail", "overflow")]).toEqual(["0 100 auto", "0", "hidden"]);
    expect(decl(".cl-sidebar__account", "min-width")).toBe("0");
    // The chevron's line is within the window's, 1 to 1.36 points as drawn (the gallery's inspectIconControls).
    const size = Number(/IconAccountChevron = iconComponent\("chevron-down", ([\d.]+)/.exec(readFileSync(join(import.meta.dir, "../client/icons.tsx"), "utf8"))![1]);
    const line = (Number(decl(".cl-sidebar__account-names > .cl-sidebar-icon path", "stroke-width")) * size) / 24;
    expect([line >= 1, line <= 1.36]).toEqual([true, true]);
    // A plan's word keeps its width, and the name gives way.
    expect([decl(".cl-sidebar__account-plan", "flex"), decl(".cl-sidebar__account-names > .cl-sidebar__title", "flex")]).toEqual(["none", "0 1 auto"]);
    expect(css.indexOf(".cl-sidebar__account-plan {")).toBeGreaterThan(css.indexOf(".cl-sidebar__account-detail {"));
    expect(decl(".cl-sidebar__icon-button", "flex")).toBe("none");
    expect(rules.some((r) => r.prelude.split(",").map((x) => x.trim()).includes(".cl-sidebar__account-detail[data-cut]"))).toBe(true);
  });
});
