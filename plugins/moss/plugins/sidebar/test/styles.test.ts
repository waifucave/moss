import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cssVariable, TOKENS } from "../client/tokens";
import { COLOR_LITERAL, frameUnsafeRules, parseCss, positionedRules } from "./css";

const css = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");

/** Leaves that may move or fade: they never hold a sealed frame. */
// A name's fade (a mask over its end) is on text, which holds nothing.
const LEAVES: string[] = [".cl-sidebar-icon", ".cl-sidebar__title", ".cl-sidebar__project-name", ".cl-sidebar__account-detail",
  // The list fades into the account row while there is more below: it holds session rows, never a sealed frame.
  ".cl-sidebar__scroll",
  // A session's state mark: an empty span (Sidebar.tsx, role img), so its turning ring can hold nothing.
  ".cl-sidebar__state"];

/** Nothing in the sidebar leaves the flow. */
/** A row's menu floats over the list it hangs in, inside the sidebar's width. */
// The page that moves a session lies over the whole window, in its own box, and is not drawn while a request waits there (entry.tsx).
const POSITIONED: string[] = [".cl-sidebar__menu", ".cl-move"];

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

describe("the account row keeps the gear in view", () => {
  test("this environment's name takes the room left, gives way first and fades; the gear keeps its size", () => {
    const rules = parseCss(css);
    const decl = (selector: string, property: string) =>
      rules.find((r) => r.context.length === 0 && r.prelude.split(",").map((x) => x.trim()).includes(selector))?.declarations.find((d) => d.property === property)?.value;
    expect([decl(".cl-sidebar__account-detail", "flex"), decl(".cl-sidebar__account-detail", "min-width"), decl(".cl-sidebar__account-detail", "overflow")]).toEqual(["0 100 auto", "0", "hidden"]);
    expect(decl(".cl-sidebar__account", "min-width")).toBe("0");
    expect(decl(".cl-sidebar__icon-button", "flex")).toBe("none");
    expect(rules.some((r) => r.prelude.split(",").map((x) => x.trim()).includes(".cl-sidebar__account-detail[data-cut]"))).toBe(true);
  });
});
