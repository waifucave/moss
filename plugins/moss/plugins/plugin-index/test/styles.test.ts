import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cssVariable, TOKENS } from "../client/tokens";
import { COLOR_LITERAL, frameUnsafeRules, parseCss, positionedRules } from "./css";

const css = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");

/** Leaves that may move or fade: they never hold a sealed frame. */
const LEAVES: string[] = [
  // The fade (docs/brand.md): a mask over a text's end, on the text itself, which holds nothing.
  ".cl-plugin-index__line",
];

/** A menu under its button, on the page itself. */
const POSITIONED: string[] = [".cl-plugin-index__menu"];

describe("the plugin-index stylesheet", () => {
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
    expect(positioned.filter((p) => p.escapes).map((p) => p.selector).filter((x) => x !== ".cl-plugin-index__menu")).toEqual([]);
  });

  test("the front's rows are 63 and 88 high, its heads 15, its round tags small and quiet", () => {
    const of = (prelude: string, property: string) => parseCss(css).filter((r) => r.prelude === prelude).flatMap((r) => r.declarations).filter((d) => d.property === property).pop()?.value;
    expect([of(".cl-page li.cl-plugin-index__plugin", "min-height"), of(".cl-plugin-index__known", "min-height"), of(".cl-plugin-index__subhead", "font-size")]).toEqual(["63px", "88px", "var(--moss-font-size-body)"]);
    expect([of(".cl-plugin-index__chip", "font-size"), of(".cl-plugin-index__chip", "background"), of(".cl-plugin-index__segment", "padding")]).toEqual(["var(--moss-plugin-moss-size-meta)", "var(--moss-color-raised)", "0 12px"]);
  });

  test("animations stop for reduced motion", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });
});
