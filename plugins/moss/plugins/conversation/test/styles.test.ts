import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cssVariable, TOKENS } from "../client/tokens";
import { COLOR_LITERAL, frameUnsafeRules, parseCss, positionedRules, subjectOf } from "./css";

const css = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");

/** Leaf decorations that never hold a sealed frame: icons, the caret, breathing status text. */
/** Leaf decorations that never hold a sealed frame: icons, the caret (a pseudo-element, which can hold
 *  nothing), breathing status text, a copy button's label. Overlap is the positioned check's business. */
const LEAVES = [
  ".cl-conv-icon", ".cl-conv-chevron", ".cl-conv-thinking__glyph", ".cl-conv-thinking__label", ".cl-conv-working__glyph",
  ".cl-conv-working__text", ".cl-conv-copy__label", "::after",
  // A waiting card's words (its fields, which take no press) fade at an edge that has more behind it (a mask, only under `[data-more]`);
  // its title row and its buttons, the only frames a press goes to, are never inside this box.
  ".cl-conv-approval__body",
];

/** The only out-of-flow elements, each a leaf inside its own box: a copy button's label over its button,
 *  and the screen-reader line (1 by 1 pixels). */
const POSITIONED = [".cl-conv-bot__actions .cl-conv-copy__label", ".cl-conv__announce"];

describe("the conversation stylesheet", () => {
  test("the stock look keeps a run to its one line: the card parts a theme can show are hidden", () => {
    const rule = /\.cl-conv-tools__icon,\s*\.cl-conv-tools__detail,\s*\.cl-conv-tools__meta\s*\{\s*display:\s*none;\s*\}/;
    expect(rule.test(css)).toBe(true);
  });

  test("uses exactly the tokens tokens.ts names", () => {
    const used = new Set([...css.matchAll(/var\((--moss-[a-z0-9-]+)/g)].map((m) => m[1]));
    const listed = new Set(TOKENS.map(cssVariable));
    expect([...used].filter((v) => !listed.has(v!))).toEqual([]);
    expect([...listed].filter((v) => !used.has(v))).toEqual([]);
  });

  test("hovering a link changes only its underline: no colour, size or direction (those belong to the host label alone)", () => {
    const rules = parseCss(css);
    const hover = rules.filter((r) => /:hover/.test(r.prelude) && /\.cl-conv-md/.test(r.prelude));
    expect(hover.length).toBeGreaterThan(0);
    for (const r of hover) {
      for (const d of r.declarations) expect(["color", "font-size", "direction", "unicode-bidi"]).not.toContain(d.property);
    }
    expect(hover.some((r) => /\.cl-conv-md a:hover/.test(r.prelude) && r.declarations.some((d) => d.property === "text-decoration"))).toBe(true);
    const host = rules.find((r) => r.prelude.trim() === ".cl-conv-md__host")!;
    expect(host.declarations.map((d) => d.property)).toEqual(expect.arrayContaining(["unicode-bidi", "direction", "color", "font-size"]));
  });

  test("a link in a reply is the text colour with an underline, not a chip", () => {
    const rule = parseCss(css).find((r) => /^\.cl-conv-md a,/.test(r.prelude.trim()))!;
    const value = (property: string) => rule.declarations.find((d) => d.property === property)?.value;
    expect(value("text-decoration")).toBe("underline");
    expect(value("text-underline-offset")).toBeDefined();
    expect(value("color")).toBe("var(--moss-color-text)");
    expect(value("background")).toBeUndefined();
    expect(value("padding")).toBeUndefined();
    expect(value("border-radius")).toBeUndefined();
  });

  test("holds no colour literals: every colour is a token, but the card palette's ten (one light-dark pair each)", () => {
    // The one named exception: the card palette block names the bots' ten face colours, a pair of values per theme, as the
    // accent and the ink a filled control carries (`.cl-conv-ui[data-accent="<name>"]`). No other rule holds a literal.
    const PALETTE_PAIR = /^light-dark\(#[0-9A-Fa-f]{6}, #[0-9A-Fa-f]{6}\)$/;
    const offenders = parseCss(css).flatMap((rule) =>
      rule.declarations
        .filter((d) => COLOR_LITERAL.test(d.value))
        .filter((d) => !(/^\.cl-conv-ui\[data-accent="[a-z]+"\]/.test(rule.prelude.trim()) && /^--cl-conv-ui-(accent|ink)$/.test(d.property) && PALETTE_PAIR.test(d.value)))
        .map((d) => `${rule.prelude} { ${d.property}: ${d.value} }`),
    );
    expect(offenders).toEqual([]);
  });

  test("never fades, filters or transforms anything that could hold a sealed frame", () => {
    expect(frameUnsafeRules(css, LEAVES)).toEqual([]);
  });

  test("the guard itself catches a fade around a card", () => {
    expect(frameUnsafeRules(".cl-conv-approval { opacity: 0.9; }", LEAVES)).toEqual([".cl-conv-approval"]);
    expect(frameUnsafeRules(".cl-conv__column { transform: scale(0.98); }", LEAVES)).toEqual([".cl-conv__column"]);
    expect(frameUnsafeRules("@keyframes f { to { opacity: 0 } } .cl-conv__unit { animation: f 1s; }", LEAVES)).toEqual([".cl-conv__unit"]);
    expect(frameUnsafeRules(".cl-conv__unit { transform: translateY(4px); opacity: 1; filter: none; }", LEAVES)).toEqual([]);
  });

  test("positions nothing out of the flow but its listed leaves, and nothing reaches outside the part", () => {
    const positioned = positionedRules(css);
    expect(positioned.map((p) => p.selector).sort()).toEqual([...POSITIONED].sort());
    expect(positioned.filter((p) => p.escapes)).toEqual([]);
  });

  test("the overlap guard catches a menu that leaves its part", () => {
    expect(positionedRules(".m { position: absolute; bottom: 100%; }")[0]?.escapes).toBe(true);
    expect(positionedRules(".m { position: fixed; }")[0]?.escapes).toBe(true);
    expect(positionedRules(".m { position: absolute; top: -4px; }")[0]?.escapes).toBe(true);
    expect(positionedRules(".m { position: absolute; top: 2px; right: 0; }")[0]?.escapes).toBe(false);
  });

  test("clip and mask count as hiding too", () => {
    expect(frameUnsafeRules(".cl-conv__unit { clip-path: inset(0 0 4px 0); }", LEAVES)).toEqual([".cl-conv__unit"]);
    expect(frameUnsafeRules(".cl-conv__unit { mask-image: linear-gradient(transparent, black); }", LEAVES)).toEqual([".cl-conv__unit"]);
  });

  test("only a disclosure chevron turns (a status mark never does)", () => {
    const turning = parseCss(css).filter((r) => r.declarations.some((d) => d.property === "transform" && /rotate/.test(d.value)));
    expect(turning.length).toBeGreaterThan(0);
    for (const rule of turning) {
      for (const selector of rule.prelude.split(",")) expect(subjectOf(selector)).toBe(".cl-conv-chevron");
    }
  });

  test("animations stop for reduced motion", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

describe("the window's title bar over the view", () => {
  const rules = parseCss(css);
  const decl = (selector: string, property: string) =>
    rules.find((r) => r.prelude === selector && r.context.length === 0)?.declarations.find((d) => d.property === property)?.value ?? "";

  test("the reading column and the jump button follow the frame's axis shift, inside the scrolling area", () => {
    expect(decl(".cl-conv__viewport", "padding-left")).toBe("var(--cl-axis-shift, 0px)");
    expect(decl(".cl-conv__footer", "padding-left")).toBe("var(--cl-axis-shift, 0px)");
  });

  test("a refused press's notice starts where the messages start (the reading column's width and side space, the axis shift) and reads as the composer's refused send does", () => {
    expect(decl(".cl-conv__notice", "padding-left")).toBe("var(--cl-axis-shift, 0px)");
    expect(decl(".cl-conv__notice > p", "max-width")).toBe(decl(".cl-conv__column", "max-width"));
    expect(decl(".cl-conv__notice > p", "margin")).toBe("0 auto");
    expect(decl(".cl-conv__notice > p", "padding")).toMatch(/ 36px$/);
    expect(decl(".cl-conv__column", "padding")).toMatch(/ 36px /);
    // The composer's own rule (plugins/moss/plugins/composer/client/styles.css `.cl-composer__error`): the same colour and size.
    const composer = parseCss(readFileSync(join(import.meta.dir, "../../composer/client/styles.css"), "utf8"));
    const composerError = (property: string) => composer.find((r) => r.prelude === ".cl-composer__error")?.declarations.find((d) => d.property === property)?.value;
    expect(decl(".cl-conv__notice > p", "color")).toBe(composerError("color")!);
    expect(decl(".cl-conv__notice > p", "font-size")).toBe(composerError("font-size")!);
  });

  test("the content starts below the bar, and anything scrolled into view stops below it", () => {
    expect(decl(".cl-conv__column", "padding")).toMatch(/^calc\(var\(--cl-inset-top, 0px\) \+/);
    expect(decl(".cl-conv__viewport", "scroll-padding-top")).toBe("var(--cl-inset-top, 0px)");
  });

  test("a pending card pins below the bar, never under it, and a jump to it keeps a margin (scroll-margin-top)", () => {
    expect(decl(".cl-conv__unit[data-pending]", "position")).toBe("sticky");
    expect(decl(".cl-conv__unit[data-pending]", "top")).toBe("var(--cl-inset-top, 0px)");
    // The 8px gap under the bar is the unit's own band of the content plane, so nothing of the transcript shows in it.
    expect(decl(".cl-conv__unit[data-pending]", "border-top")).toBe("var(--moss-space-s) solid var(--moss-color-surface)");
    expect(decl(".cl-conv__unit[data-pending]", "background")).toBe("var(--moss-color-surface)");
    expect(decl(".cl-conv__unit[data-pending]", "scroll-margin-top")).toBe("var(--moss-space-s)");
    // Over what scrolls under it, inside the viewport's own stacking context (review round 3, B).
    expect(decl(".cl-conv__unit[data-pending]", "z-index")).toBe("1");
    expect(decl(".cl-conv__viewport", "isolation")).toBe("isolate");
    // The view's own padding is 0, so the pin and the jump both measure from the scrollport's top edge, the
    // bar's top: the inset is on the column, never on the viewport.
    expect(decl(".cl-conv__viewport", "padding-top")).toBe("");
  });
  test("a pinned card's height is its content's up to what the view has room for; past that its words scroll in their own box, the buttons stay at its foot, and its border and corners stay whole", () => {
    expect(decl(".cl-conv__viewport", "container-type")).toBe("size");
    const card = ".cl-conv__unit[data-pending] .cl-conv-approval__card";
    expect(decl(card, "max-height")).toBe("calc(100cqh - var(--cl-inset-top, 0px) - var(--moss-space-s) - var(--moss-space-l) - var(--moss-space-xl) - var(--moss-space-xs) - var(--moss-space-s))");
    expect(decl(".cl-conv-approval__card", "box-sizing")).toBe("border-box");
    expect(decl(".cl-conv__unit[data-pending] .cl-conv-approval__body", "overflow-y")).toBe("auto");
    // The card itself never scrolls or clips: its border and radius are drawn whole.
    expect(decl(card, "overflow-y")).toBe("");
    expect(decl(".cl-conv__unit[data-pending]", "overflow-y")).toBe("");
  });
  test("a pinned card's edge below it is a shadow in the surface token (a band under the box, from solid to nothing), and an edge of its scrolling words that has more behind it fades out (a mask, only while marked)", () => {
    const shadow = decl(".cl-conv__unit[data-pending]", "box-shadow") ?? "";
    expect(shadow).toBe("0 var(--moss-space-l) var(--moss-space-l) var(--moss-space-l) var(--moss-color-surface)");
    const body = ".cl-conv__unit[data-pending] .cl-conv-approval__body";
    // The fade at an edge that has more words behind it is a mask on the words' own box, only while the view marks it; it adds no height.
    expect(decl(`${body}[data-more="below"]`, "mask-image")).toBe("linear-gradient(to bottom, CanvasText calc(100% - var(--moss-space-xl)), transparent)");
    expect(decl(`${body}[data-more="above"]`, "mask-image")).toBe("linear-gradient(to bottom, transparent, CanvasText var(--moss-space-xl))");
    expect(decl(`${body}[data-more="both"]`, "mask-image")).toContain("transparent, CanvasText var(--moss-space-xl), CanvasText calc(100% - var(--moss-space-xl)), transparent");
    expect(decl(body, "mask-image")).toBe("");
    expect(decl(`${body}::after`, "content")).toBe("");
  });
  test("with several cards waiting only the first pins, the later ones stay in the flow, and each takes at most half the room", () => {
    const later = parseCss(css).find((r) => r.prelude.trim() === ".cl-conv__unit[data-pending] ~ .cl-conv__unit[data-pending]");
    expect(later?.declarations.find((d) => d.property === "position")?.value.trim()).toBe("relative");
    const several = parseCss(css).find((r) => r.prelude.includes(":has(.cl-conv__unit[data-pending] ~ .cl-conv__unit[data-pending])"));
    expect(several?.declarations.find((d) => d.property === "max-height")?.value).toMatch(/\/ 2\)$/);
  });
  test("a long transcript costs what shows: every row but an approval row stays out of layout off screen, keeping its last height", () => {
    const rules = parseCss(css).filter((r) => r.declarations.some((d) => d.property === "content-visibility"));
    expect(rules.map((r) => r.prelude.trim())).toEqual(['.cl-conv__unit:not([data-unit="approval"])']);
    const decl = (p: string) => rules[0]!.declarations.find((d) => d.property === p)?.value.trim();
    expect(decl("content-visibility")).toBe("auto");
    // `auto`: a row that was ever drawn keeps its own height off screen, so following the bottom and scrolling back
    // don't jump by an estimate.
    expect(decl("contain-intrinsic-block-size")).toMatch(/^auto \d+px$/);
    // No other rule may skip, contain or clip a row that holds sealed frames.
    const touchesApproval = parseCss(css).filter((r) => /\[data-pending\]|\.cl-conv-approval|\[data-unit="approval"\](?!\))/.test(r.prelude) && r.declarations.some((d) => /^(content-visibility|contain|overflow)$/.test(d.property)));
    expect(touchesApproval.map((r) => r.prelude)).toEqual([]);
  });
  test("the scroller is a layout boundary: its size and layout are contained, never its paint (it clips nothing new)", () => {
    const rule = parseCss(css).find((r) => r.prelude.trim() === ".cl-conv__viewport");
    const decl = (p: string) => rule?.declarations.find((d) => d.property === p)?.value.trim();
    expect(decl("contain")).toBe("size layout");
    expect(decl("contain-intrinsic-block-size")).toBeDefined();
    expect(decl("overflow-y")).toBe("auto");
  });
});
