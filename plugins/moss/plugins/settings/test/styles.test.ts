import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cssVariable, TOKENS } from "../client/tokens";
import { COLOR_LITERAL, frameUnsafeRules, parseCss, positionedRules } from "./css";

const css = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");

/** Leaves that may move or fade: they never hold a sealed frame. */
const LEAVES: string[] = [".cl-settings-icon"];

/** Two things of MOSS Code's window leave the flow: a list to pick from, over the rows under its own, and the cards of the person's own
 *  change, over the whole window and that list too, so nothing ever sits on a card. */
const POSITIONED: string[] = ["[data-code-settings] .cl-settings__pick", "[data-code-settings] > .cl-settings__cards"];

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

  test("a tool row wraps its controls under the label, and keeps the label a readable width", () => {
    const decl = (selector: string, property: string): string | undefined =>
      parseCss(css).filter((r) => r.prelude.split(",").map((x) => x.trim()).includes(selector)).flatMap((r) => r.declarations).filter((d) => d.property === property).pop()?.value;
    expect(decl(".cl-settings__tool-group .cl-settings__row", "flex-wrap")).toBe("wrap");
    expect(decl(".cl-settings__tool-group .cl-settings__text", "flex")).toMatch(/\b1 1 \d+(\.\d+)?rem$/);
    expect(decl(".cl-settings__tool-group .cl-settings__control", "margin-inline-start")).toBe("auto");
  });

  test("the cards stand over everything else in the window", () => {
    const layer = (selector: string) => Number(parseCss(css).find((r) => r.prelude === selector)?.declarations.find((d) => d.property === "z-index")?.value);
    expect(layer("[data-code-settings] > .cl-settings__cards")).toBeGreaterThan(layer("[data-code-settings] .cl-settings__pick"));
  });

  test("a card that says much stays in the window: its words scroll, its question and its answers stay in sight", () => {
    const of = (part: string, property: string) => parseCss(css).filter((r) => r.prelude.split(",").map((x) => x.trim()).includes(`[data-code-settings] > .cl-settings__cards ${part}`))
      .flatMap((r) => r.declarations).filter((d) => d.property === property).pop()?.value;
    expect([of("[data-moss-card]", "max-height"), of("[data-moss-card]", "grid-template-rows")]).toEqual(["100%", "minmax(0, 1fr)"]);
    expect([of(".cl-settings__card-body", "flex"), of(".cl-settings__card-body", "min-height"), of(".cl-settings__card-body", "overflow-y")]).toEqual(["0 1 auto", "0", "auto"]);
    expect([of(".cl-settings__card-head", "flex"), of(".cl-settings__card-body > *", "flex"), of(".cl-settings__card-buttons", "flex")]).toEqual(["none", "none", "none"]);
  });

  test("MOSS Code's window is his picture's: 1024 by 800 with a head of 44, a list of 220, rows of 53, round chips of 18", () => {
    const of = (selector: string, property: string) => parseCss(css).filter((r) => r.prelude.split(",").map((x) => x.trim()).includes(selector)).flatMap((r) => r.declarations).filter((d) => d.property === property).pop()?.value;
    expect([of(".cl-settings", "width"), of(".cl-settings", "height"), of(".cl-settings__head", "height")]).toEqual(["min(100%, 1024px)", "min(100%, 800px)", "44px"]);
    expect([of("[data-code-settings] .cl-settings__nav", "width"), of("[data-code-settings] .cl-settings__row", "min-height"), of("[data-code-settings] .cl-settings__state", "border-radius"), of("[data-code-settings] .cl-settings__state", "line-height")]).toEqual(["220px", "53px", "var(--moss-radius-round)", "18px"]);
    // A choice fills its track, a button keeps 9 beside its words, a sign of the list is drawn 20.
    expect([of("[data-code-settings] .cl-settings__segmented", "padding"), of("[data-code-settings] .cl-settings__segment", "min-height"), of("[data-code-settings] .cl-settings__button", "padding"), of("[data-code-settings] .cl-settings__section > svg[data-moss-icon]", "width")]).toEqual(["0 1px", "28px", "0 9px", "20px"]);
  });

  test("a language: its own name 14, the other under it 13, in a row of 53", () => {
    const of = (selector: string, property: string) => parseCss(css).filter((r) => r.prelude === selector).flatMap((r) => r.declarations).filter((d) => d.property === property).pop()?.value;
    expect([of(".cl-languages__option", "font-size"), of(".cl-languages__name", "font-size"), of(".cl-languages__option", "min-height"), of(".cl-languages__option", "row-gap")]).toEqual(["var(--moss-font-size-control)", "var(--moss-font-size-label)", "53px", "2px"]);
    expect([of(".cl-languages .cl-over__body", "padding-top"), of(".cl-languages .cl-over__body", "gap")]).toEqual(["37px", "15px"]);
  });

  test("animations stop for reduced motion", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });
});
