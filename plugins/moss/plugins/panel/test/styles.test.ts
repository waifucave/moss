import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cssVariable, TOKENS } from "../client/tokens";
import { COLOR_LITERAL, frameUnsafeRules, parseCss, positionedRules } from "./css";

const css = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");

/** Leaves that may move or fade: they never hold a sealed frame. */
const LEAVES: string[] = [
  // The fade (docs/brand.md): a mask over a text's end, on the text itself, which holds nothing.
  ".cl-session__name",
  ".cl-tasks__name",
  ".cl-tasks__note",
  ".cl-members__title",
  ".cl-panel-icon",
  ".cl-library__name",
  ".cl-library__from",
  ".cl-library__beside-name",
  ".cl-library__paper",
];

/** Nothing in the panel leaves the flow. */
/** Create PR's and a pull request's menu and the filter of a project's sessions hang under their buttons, inside the panel. */
const POSITIONED: string[] = [".cl-session__own-menu", ".cl-members__menu", ".cl-members__tile > :last-child"];

describe("the panel stylesheet", () => {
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
    expect(positioned.filter((p) => p.escapes).map((p) => p.selector)).toEqual([".cl-session__own-menu", ".cl-members__menu"]);
  });

  test("animations stop for reduced motion", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

describe("side cards give a name the room, then fade it, never an ellipsis (docs/brand.md, the fade)", () => {
  const rules = parseCss(css);
  const decl = (selector: string, property: string) =>
    rules.find((r) => r.context.length === 0 && r.prelude.split(",").map((x) => x.trim()).includes(selector))?.declarations.find((d) => d.property === property)?.value;

  test("a name takes the row's room on one line and fades at its end", () => {
    expect([decl(".cl-session__name", "flex"), decl(".cl-session__name", "min-width"), decl(".cl-session__name", "white-space"), decl(".cl-session__name", "overflow")]).toEqual(["1 1 0", "0", "nowrap", "hidden"]);
    expect([decl(".cl-session__name", "animation"), decl(".cl-session__name", "animation-timeline")]).toEqual(["cl-fade-end linear both", "scroll(self inline)"]);
    expect(rules.filter((r) => r.declarations.some((d) => d.value.includes("ellipsis"))).map((r) => r.prelude)).toEqual([]);
  });

  test("the counts keep their size and Create PR its place at the row's end: the branch's name gives way", () => {
    for (const s of [".cl-session__added", ".cl-session__removed", ".cl-session__create", ".cl-session__button"]) expect([s, decl(s, "flex")]).toEqual([s, "none"]);
    expect([decl(".cl-session__changes", "flex-wrap"), decl(".cl-session__diffstat", "flex"), decl(".cl-session__diffstat", "min-width"), decl(".cl-session__create", "margin-left")]).toEqual([undefined, "1 1 0", "0", "auto"]);
    // Its end stands under the switches above it, inside the rows' own padding.
    expect([decl(".cl-session__create", "margin-right"), decl(".cl-session__connector > .cl-session__switch", "margin-right"), decl(".cl-session__row", "padding")]).toEqual(["8px", "8px", "4px 8px"]);
  });

  test("the overview's signs are drawn 20, their words 10 after them, and Create PR is a small button of small words", () => {
    expect([decl(".cl-session__pr-icon > .cl-panel-icon", "width"), decl(".cl-session__row", "gap"), decl(".cl-session__tile", "margin")]).toEqual(["20px", "10px", "0 2px"]);
    expect([decl(".cl-session__button", "font-size"), decl(".cl-session__button", "height"), decl(".cl-session__button", "padding")]).toEqual(["var(--moss-font-size-label)", "24px", "0 8px"]);
  });

  test("a file of the library: a picture with a corner of 16, its name and what is under it 14, 8 in", () => {
    expect([decl('.cl-library__file[data-look="grid"] > .cl-library__thumb', "border-radius"), decl('.cl-library__file[data-look="grid"] > .cl-library__under', "font-size")]).toEqual(["16px", "var(--moss-font-size-control)"]);
  });

  test("a task's steps stand 36 apart in small words, its row's end 10 from the card's", () => {
    expect([decl(".cl-tasks .cl-tasks__step", "min-height"), decl(".cl-tasks .cl-tasks__step", "font-size"), decl(".cl-tasks__inside", "padding"), decl(".cl-tasks__row", "padding-right")]).toEqual(["36px", "var(--moss-font-size-label)", "0", "10px"]);
  });

  test("the line between two parts of the overview is fainter than the panel's own", () => {
    expect(decl(".cl-session__section + .cl-session__section", "--cl-between")).toContain("var(--moss-color-text) 6%");
  });

  test("a project's sessions: the search in a row with its line, 12 in, and the empty list's words 14", () => {
    expect([decl(".cl-members__head", "padding"), decl(".cl-members__head", "border-bottom"), decl(".cl-members__find", "padding"), decl(".cl-members__find", "gap")]).toEqual(["4px 8px", "1px solid var(--moss-color-hairline)", "0 12px", "10px"]);
    expect([decl(".cl-members__none > strong", "font-size"), decl(".cl-members__none > strong", "line-height")]).toEqual(["var(--moss-font-size-control)", "20px"]);
  });
});
