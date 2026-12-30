import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cssVariable, TOKENS } from "../client/tokens";
import { COLOR_LITERAL, frameUnsafeRules, parseCss, positionedRules } from "./css";

const css = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");

describe("the composer stylesheet", () => {
  test("uses exactly the tokens tokens.ts names", () => {
    const used = new Set([...css.matchAll(/var\((--moss-[a-z0-9-]+)/g)].map((m) => m[1]));
    const listed = new Set(TOKENS.map(cssVariable));
    expect([...used].filter((v) => !listed.has(v!))).toEqual([]);
    expect([...listed].filter((v) => !used.has(v))).toEqual([]);
  });

  test("holds no colour literals", () => {
    const offenders = parseCss(css).flatMap((rule) =>
      rule.declarations.filter((d) => COLOR_LITERAL.test(d.value)).map((d) => `${rule.prelude} { ${d.property}: ${d.value} }`),
    );
    expect(offenders).toEqual([]);
  });

  test("the plan's note measures its own room: too narrow for one row, its button stands under the words and its cross beside the first line; the places as signs alone stand closer", () => {
    const narrow = css.slice(css.indexOf("@container (max-width: 640px)"));
    const of = (rule: string) => narrow.slice(narrow.indexOf(rule), narrow.indexOf("}", narrow.indexOf(rule)));
    expect(css).toMatch(/\.cl-composer__plan-room \{\s*container-type: inline-size;/);
    expect([of(".cl-composer__plan-open {"), of(".cl-composer__plan-away {")].map((r) => /grid-area: ([^;]+);/.exec(r)?.[1])).toEqual(["2 / 2", "1 / 3"]);
    expect(of(".cl-composer__plan-words > span {")).toContain("display: block;");
    // With their names (no step, or the effort's word alone gone) they keep their room.
    expect(css).toContain('.cl-composer__under:not([data-drop="0"], [data-drop="1"]) [data-place] {\n  padding-inline: 4px;');
  });

  test("nothing blurs its backdrop and only icons, labels and a menu's soft edges fade", () => {
    expect(parseCss(css).filter(r => r.declarations.some(d => d.property === "backdrop-filter")).map(r => r.prelude.trim())).toEqual([]);
    expect((frameUnsafeRules(css, [".cl-composer-icon", ".cl-talk__words", ".cl-talk__with", ".cl-talk__wave", ".cl-talk__bar", ".cl-composer__pill-label", ".cl-composer__pill-detail", ".cl-composer__next-words", ".cl-composer__slash-result-text", ".cl-composer__context-name", ".cl-menu__label", ".cl-composer__waits-text", ".cl-voice-talk__status", ".cl-voice-talk__note", ".cl-composer__attachment-name", ".cl-composer__part-place"])).filter((r) => !/^\s*\.cl-slash__scroll::before,/.test(r))).toEqual([]);
  });

  test("only an open menu leaves the part; the backdrop and drop hint sit inside the box (review item 1: no menu is open while a card waits, composer.test.tsx)", () => {
    const positioned = positionedRules(css);
    const names = (of: typeof positioned) => of.map((p) => p.selector.replace(/\s+/g, " "));
    // The slash menu is closed while a card waits too (slash.test.tsx); its second menu and note stand within the composer's own height.
    expect(names(positioned)).toEqual([".cl-composer__box::before", ".cl-composer__context-sizes", ".cl-composer__menu-place", ".cl-slash", ".cl-menu.cl-slash__menu", ".cl-slash__scroll::before, .cl-slash__scroll::after", ".cl-slash__note", ".cl-composer__filter", ".cl-composer__hint", ".cl-composer__drop"]);
    expect(names(positioned.filter((p) => p.escapes))).toEqual([".cl-composer__menu-place"]);
    // The box's only shadow is the window's own, which it leaves out beside a waiting card (the shell's styles.test.ts).
    const box = parseCss(css).filter((r) => r.prelude.trim().startsWith(".cl-composer__box"));
    expect(box.flatMap((r) => r.declarations).filter((d) => d.property === "box-shadow").map((d) => d.value)).toEqual(["var(--cl-box-shadow, none)"]);
  });
});

describe("the box, as measured in the look reference (points)", () => {
  const rules = parseCss(css);
  const decl = (selector: string, property: string) =>
    rules.find((r) => r.context.length === 0 && r.prelude.split(",").map((x) => x.trim()).includes(selector))?.declarations.find((d) => d.property === property)?.value;
  const px = (v: string | undefined) => (v ?? "").split(" ").map((x) => Number.parseFloat(x));

  test("the hint stands where what is typed will: 44 in from the box and in the middle of its line", () => {
    const [over, beside] = px(decl(".cl-composer__field", "padding"));
    expect([over, beside]).toEqual([3.5, 4]);
    expect(decl(".cl-composer__hint", "left")).toBe("calc(7px + 28px + var(--moss-space-xs) + 4px)");
    // The row starts 7 over the box's foot and is 28 high: the hint's line lies as high in it as the field's.
    expect(px(decl(".cl-composer__hint", "bottom"))[0]).toBe(7 + over!);
  });

  test("in light the rim lies round the box, in dark on it; what has the focus takes both", () => {
    expect([decl(".cl-composer__box", "border"), decl(".cl-composer__box", "outline")]).toEqual(["1px solid light-dark(var(--moss-composer-background), var(--cl-box-edge))", "1px solid light-dark(var(--cl-box-edge), transparent)"]);
    expect(decl(".cl-composer__box:focus-within", "--cl-box-edge")).toBe("var(--cl-field-edge, var(--moss-composer-rim))");
  });

  test("the row under the box: its middle 20 under the box, its first sign under the +", () => {
    expect(px(decl(".cl-composer__under", "padding"))).toEqual([2, 7, 6, 6]);
  });

  test("the context card: 14 for its name and what is used, 13 under them, its lists 6 apart, a corner of 12", () => {
    expect([decl(".cl-composer__context", "font-size"), decl(".cl-composer__context", "border-radius"), decl(".cl-composer__context-scroll", "gap"), decl(".cl-composer__context-scroll", "padding")]).toEqual(["var(--moss-font-size-label)", "var(--moss-radius-large)", "6px", "9px 16px 4px"]);
    expect([decl(".cl-composer__context-part", "grid-template-columns"), decl(".cl-composer__context-compact", "height"), decl(".cl-composer__context-sizes", "width")]).toEqual(["10px 1fr auto 47px", "24px", "207px"]);
  });

  test("the slash menu: what a row is set to in 12, its second menu as wide as its longest name, 240 to 430", () => {
    expect([decl(".cl-slash__value", "font-size"), decl(".cl-menu.cl-slash__second", "width"), decl(".cl-menu.cl-slash__second", "min-width")]).toEqual(["var(--moss-font-size-caption)", "max-content", "240px"]);
  });

  test("a small button and the level's box have the small corner", () => {
    for (const s of [".cl-composer__level[data-own]", ".cl-composer__context-compact"]) expect([s, decl(s, "border-radius")]).toEqual([s, "var(--cl-small-button-radius, var(--moss-radius-small))"]);
  });
});

describe("the footer row stays on one line", () => {
  const rules = parseCss(css);
  const decl = (selector: string, property: string) =>
    rules.find((r) => r.context.length === 0 && r.prelude.split(",").map((x) => x.trim()).includes(selector))?.declarations.find((d) => d.property === property)?.value;

  test("a pill never wraps and may shrink; its words take the room and fade, never an ellipsis", () => {
    expect(decl(".cl-composer__pill", "white-space")).toBe("nowrap");
    expect(decl(".cl-composer__pill", "min-width")).toBe("0");
    expect(decl(".cl-composer__pill", "flex")).toBe("0 1 auto");
    for (const part of [".cl-composer__pill-label", ".cl-composer__pill-detail"]) {
      expect([part, decl(part, "flex"), decl(part, "min-width"), decl(part, "white-space"), decl(part, "max-width")]).toEqual([part, "0 1 auto", "0", "nowrap", undefined]);
      expect([part, decl(part, "animation")]).toEqual([part, "cl-fade-end linear both"]);
      expect(decl(`${part}[data-overflowing]`, "mask-image")).toContain("linear-gradient(to right");
    }
    expect(rules.filter((r) => r.declarations.some((d) => d.value.includes("ellipsis"))).map((r) => r.prelude)).toEqual([]);
    expect(decl(".cl-composer__spacer", "flex")).toBe("1 1 auto");
  });

  test("the level and the model are one size: no rule on a plain button outranks a pill's own text size", () => {
    expect(decl(".cl-composer__pill", "font-size")).toBe("var(--moss-font-size-label)");
    const onButtons = rules.filter((r) => /\bbutton\b/.test(r.prelude) && r.declarations.some((d) => d.property === "font" || d.property === "font-size")).map((r) => r.prelude.trim());
    expect(onButtons).toEqual([":where(.cl-composer) button"]);
  });

  test("in the slash menu the row whose second menu is open keeps its whole ground", () => {
    expect(decl('.cl-slash__menu .cl-menu__item[aria-expanded="true"]:not(:hover):not(:focus-visible)', "background")).toBe("var(--cl-menu-row)");
  });

  test("the effort word goes first, then the places are icons, then the cross goes, then the level's word, and last the model", () => {
    for (const s of ['.cl-composer__under:not([data-drop="0"]) [data-drop-order="1"]', '.cl-composer__under:is([data-drop="2"], [data-drop="3"], [data-drop="4"], [data-drop="5"]) [data-drop-order="2"]',
      '.cl-composer__under:is([data-drop="3"], [data-drop="4"], [data-drop="5"]) .cl-composer__follow', '.cl-composer__under:is([data-drop="4"], [data-drop="5"]) [data-level] [data-short]', '.cl-composer__under[data-drop="5"] [data-model]'])
      expect([s, rules.find((r) => r.context.length === 0 && r.prelude.includes(s))?.declarations.find((d) => d.property === "display")?.value]).toEqual([s, "none"]);
    expect(rules.find((r) => r.prelude.includes('[data-drop="5"] .cl-composer__pill-icon'))?.declarations.find((d) => d.property === "display")?.value).toBe("inline-flex");
  });
});
