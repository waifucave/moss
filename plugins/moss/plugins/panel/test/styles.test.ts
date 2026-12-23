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
  ".cl-panel-icon"
];

/** Nothing in the panel leaves the flow. */
const POSITIONED: string[] = [];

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
    expect(positioned.filter((p) => p.escapes)).toEqual([]);
  });

  test("animations stop for reduced motion", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

describe("side cards give a name the room, then wrap, never an ellipsis (docs/brand.md, the fade)", () => {
  const rules = parseCss(css);
  const decl = (selector: string, property: string) =>
    rules.find((r) => r.context.length === 0 && r.prelude.split(",").map((x) => x.trim()).includes(selector))?.declarations.find((d) => d.property === property)?.value;

  test("a name takes the row's room and wraps to two lines before it fades", () => {
    expect([decl(".cl-session__name", "flex"), decl(".cl-session__name", "min-width"), decl(".cl-session__name", "white-space"), decl(".cl-session__name", "max-width")]).toEqual(["1 1 auto", "0", "normal", undefined]);
    expect(decl(".cl-session__name", "max-height")).toBe("calc(2em * var(--moss-font-line-tight))");
    expect(decl(".cl-session__name", "animation")).toBe("cl-fade-bottom linear both");
    expect(rules.filter((r) => r.declarations.some((d) => d.value.includes("ellipsis"))).map((r) => r.prelude)).toEqual([]);
  });

  test("the counts keep their size, and Create PR moves under the name rather than past the card's padding", () => {
    expect(decl(".cl-session__added", "flex")).toBe("none");
    expect(decl(".cl-session__removed", "flex")).toBe("none");
    expect(decl(".cl-session__changes", "flex-wrap")).toBe("wrap");
    expect(decl(".cl-session__diffstat", "flex")).toBe("1 1 160px");
    expect(decl(".cl-session__diffstat", "min-width")).toBe("min(100%, calc(74px + 18ch))");
    expect([decl(".cl-session__button", "flex"), decl(".cl-session__button", "max-width")]).toEqual(["none", "100%"]);
  });
});
