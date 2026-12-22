import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cssVariable, TOKENS } from "../client/tokens";
import { COLOR_LITERAL, frameUnsafeRules, parseCss, positionedRules } from "./css";

const css = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");

/** Leaves that may move or fade: they never hold a sealed frame. */
const LEAVES: string[] = [".cl-settings-icon"];

/** Nothing leaves the flow: a switch's knob and a language's check are laid out in their buttons. */
const POSITIONED: string[] = [];

describe("the settings stylesheet", () => {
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

  test("a tool row wraps its controls under the label, keeps the label a readable width, and puts a card rule on its own line", () => {
    const decl = (selector: string, property: string): string | undefined =>
      parseCss(css).filter((r) => r.prelude.split(",").map((x) => x.trim()).includes(selector)).flatMap((r) => r.declarations).filter((d) => d.property === property).pop()?.value;
    expect(decl(".cl-settings__tool-group .cl-settings__row", "flex-wrap")).toBe("wrap");
    expect(decl(".cl-settings__tool-group .cl-settings__text", "flex")).toMatch(/\b1 1 \d+(\.\d+)?rem$/);
    expect(decl(".cl-settings__tool-group .cl-settings__control", "margin-inline-start")).toBe("auto");
    expect(decl(".cl-settings__tool-group .cl-settings__tool-rule", "flex-basis")).toBe("100%");
  });

  test("animations stop for reduced motion", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });
});
