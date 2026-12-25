import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cssVariable, TOKENS } from "../client/tokens";
import { COLOR_LITERAL, frameUnsafeRules, parseCss, positionedRules } from "./css";

const css = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");

/** Leaves that may move or fade: they never hold a sealed frame. */
const LEAVES: string[] = [
  // The fade (docs/brand.md): a mask over a text's end, on the text itself, which holds nothing.
  ".cl-browser-tabs__title",
  ".cl-browser-icon"
];

/** Nothing leaves the flow: the annotate tools are a strip below the page, never over it. */
const POSITIONED: string[] = [
  // The picture the person points in, which fills the frame while the live view has no place there, and the marks on it.
  ".cl-browser__point", ".cl-browser__point-box", ".cl-browser__point-name", ".cl-browser__point-hint", ".cl-browser__point-said",
];

describe("the browser view's stylesheet", () => {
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
    expect(positioned.filter((p) => p.escapes)).toEqual([]);
  });

  test("the empty page says its name in 14 and what to do in 13, under a sign of 31", () => {
    const of = (selector: string, property: string) => parseCss(css).filter((r) => r.prelude === selector).flatMap((r) => r.declarations).filter((d) => d.property === property).pop()?.value;
    expect([of(".cl-browser__placeholder > svg[data-moss-icon]", "width"), of(".cl-browser__placeholder-title", "font-size"), of(".cl-browser__placeholder-text", "font-size"), of(".cl-browser__address", "height")]).toEqual(["31px", "var(--moss-font-size-control)", "var(--moss-font-size-label)", "30px"]);
  });

  test("animations stop for reduced motion", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });
});
