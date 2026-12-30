import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cssVariable, TOKENS } from "../client/tokens";
import { COLOR_LITERAL, frameUnsafeRules, parseCss, positionedRules, subjectOf } from "./css";

const base = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");
/** MOSS Code's measures over it: every guard below holds for both. */
const look = readFileSync(join(import.meta.dir, "../client/code-look.css"), "utf8");
const css = `${base}\n${look}`;

/** Leaf decorations that never hold a sealed frame: icons, the caret, breathing status text. */
/** Leaf decorations that never hold a sealed frame: icons, the caret (a pseudo-element, which can hold
 *  nothing), breathing status text, a copy button's label. Overlap is the positioned check's business. */
const LEAVES = [
  ".cl-turns__prompt", ".cl-turns__answer",
  // The fade (docs/brand.md): a mask over a text's end, on the text itself, which holds nothing.
  ".cl-conv-thinking__label", ".cl-conv-tools__sentence", ".cl-conv-page__name", ".cl-conv-call__detail", ".cl-conv-call__path",
  ".cl-conv-left-note__words", // The person's own words of a note that didn't go: text alone, in a card of the window's own that has no sealed frame.

  ".cl-code-direction", // An arrow drawing on its own, turned round in a right-to-left reply.
  ".cl-conv-file[data-small]", // A Markdown file's small picture on its card in the library: a file's text, outside any conversation, never a frame.
  ".cl-conv__jump", // A button with only an arrow and text, never a frame.
  ".cl-conv__jump-words", // Its words.
  ".cl-conv-new__wave", // A drawn line beside the word "New".
  ".cl-conv-icon", ".cl-conv-chevron", ".cl-conv-thinking__label",
  ".cl-conv-working__text", ".cl-conv-copy__label", "::after",
  ".cl-conv-shell__turn", // The ring that turns while a command of a reply runs, in its button: a line, holding nothing.
  ".cl-conv-dots__dot", // One of the three running dots: a round fill, holding nothing.
  ".cl-conv-edits__title", // That box's words ("Edited 10 files"), giving way to its counts and its button.
  ".cl-conv-edits__head", // The start of a long file's name in the box of changed files, fading where its end begins.
  ".cl-conv-call__file", // A file's name in a step's row, fading at its end.
  ".cl-conv-event-line__name", ".cl-conv-preview", // Plain task name and the final letters of a bounded preview.
  ".cl-conv-folded__name", // Whose folded message it is, fading at its end.
  ".cl-conv-folded__after", // What that message is about, plain text, fading at its end.
  ".cl-conv-tools__detail", // What a sent message is about, on its folded step: plain text, fading at its end.
];

/** Out-of-flow elements inside the view: the turn strip and its preview, a copy button's label over its button,
 *  and the screen-reader line (1 by 1 pixels). */
const POSITIONED = [".cl-turns", ".cl-turns__preview", ".cl-conv-bot__actions .cl-conv-copy__label", ".cl-conv__announce", ".cl-conv-marked", ".cl-conv-started__row::before",
  // A folded row's own press, under its words and inside the row.
  ".cl-conv-folded__toggle",
  // A card on its way, unseen in the room kept for it (card-whole.tsx): at its place again before it is seen.
  ".cl-conv-approval[data-arriving] > [data-moss-card]",
  // A connector's page in its larger place: over what is read, ending above the waiting cards (AppPage.tsx).
  ".cl-conv-page"];

describe("the conversation stylesheet", () => {
  test("a private chat's line stands below the window's bar, and the conversation below the line", () => {
    const of = (selector: string) => parseCss(css).filter((r) => r.prelude === selector).flatMap((r) => r.declarations.map((d) => `${d.property}: ${d.value}`));
    expect(of(".cl-conv__private")).toContain("padding-top: var(--cl-inset-top, 0px)");
    expect(of(".cl-conv__private + *")).toContain("--cl-inset-top: 0px");
  });

  test("visual answers use the transcript surface and align tables to the prose", () => {
    const rules = parseCss(css).filter(r => r.context.some(c => c.startsWith("@scope (.cl-conv-ui")));
    const props = (selector: string) => Object.fromEntries(rules.find(r => r.prelude === selector)!.declarations.map(d => [d.property, d.value]));
    expect(props(":scope .cl-conv-ui__card")).toMatchObject({ padding: "0", border: "0", background: "none", font: "inherit" });
    expect(props(":scope .cl-conv-ui__list, .cl-conv-ui__table").border).toBe("0");
    expect(props(":scope .cl-conv-ui__table th").background).toBe("none");
    expect(props(":scope .cl-conv-ui__table :is(th, td):first-child")["padding-inline-start"]).toBe("0");
    expect(rules.some(r => r.prelude.includes("__stat") && r.declarations.some(d => d.property === "background"))).toBe(false);
  });

  test("inline choices distinguish focus, a checked value and a control waiting on the turn", () => {
    const rules = parseCss(css);
    const has = (selector: string, key: string, value: string) => rules.some(r =>
      r.prelude.includes(selector) && r.declarations.some(d => d.property === key && d.value === value));
    expect(has(".cl-conv-ui__choice:has(input:focus-visible)", "outline-style", "solid")).toBe(true);
    expect(has(".cl-conv-ui__choice:has(:checked)", "background", "var(--cl-conv-ui-wash)")).toBe(true);
    expect(has(".cl-conv-ui__button:disabled", "cursor", "default")).toBe(true);
  });

  test("a code block is as wide as its longest line and at most as wide as the words, and scrolls a longer one inside", () => {
    const props = (selector: string) => Object.fromEntries(parseCss(css).filter((r) => r.prelude === selector).flatMap((r) => r.declarations.map((d) => [d.property, d.value])));
    expect(props(".cl-conv-code")).toMatchObject({ width: "fit-content", "max-width": "100%", "box-sizing": "border-box" });
    expect(props(".cl-conv-code__pre")["overflow-x"]).toBe("auto");
  });

  test("a measured overflow beside the tool chevron keeps its mask without an animation", () => {
    const sentence = parseCss(css).find(r => r.prelude.trim() === ".cl-conv-tools__sentence[data-overflowing]");
    expect(sentence?.declarations.find(d => d.property === "mask-image")?.value).toContain("linear-gradient(to right");
  });

  test("the one-line summary shows the tool set and leaves the extra hint and result to themes", () => {
    const mark = parseCss(css).find(r => r.prelude.trim() === ".cl-conv-tools__icon");
    expect(mark?.declarations.find(d => d.property === "display")?.value).toBe("inline-flex");
    const rule = /\.cl-conv-tools__detail,\s*\.cl-conv-tools__meta\s*\{\s*display:\s*none;\s*\}/;
    expect(rule.test(css)).toBe(true);
  });

  test("uses exactly the tokens tokens.ts names", () => {
    const used = new Set([...css.matchAll(/var\((--moss-[a-z0-9-]+)/g)].map((m) => m[1]));
    const listed = new Set(TOKENS.map(cssVariable));
    expect([...used].filter((v) => !listed.has(v!))).toEqual([]);
    expect([...listed].filter((v) => !used.has(v))).toEqual([]);
  });

  test("hovering a link changes only its underline: no colour, size or direction", () => {
    const rules = parseCss(css);
    const hover = rules.filter((r) => /:hover/.test(r.prelude) && /\.cl-conv-md/.test(r.prelude));
    expect(hover.length).toBeGreaterThan(0);
    for (const r of hover) {
      for (const d of r.declarations) expect(["color", "font-size", "direction", "unicode-bidi"]).not.toContain(d.property);
    }
    expect(hover.some((r) => /\.cl-conv-md a:hover/.test(r.prelude) && r.declarations.some((d) => d.property === "text-decoration"))).toBe(true);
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

  test("only a disclosure chevron turns, and the ring of a command that runs (a status mark never does)", () => {
    const turning = parseCss(css).filter((r) => r.declarations.some((d) => d.property === "transform" && /rotate/.test(d.value)));
    expect(turning.length).toBeGreaterThan(0);
    for (const rule of turning) {
      if (rule.prelude.trim() !== "to") for (const selector of rule.prelude.split(",")) expect(subjectOf(selector)).toBe(".cl-conv-chevron");
    }
    expect(css.match(/@keyframes [\w-]+ \{\s*to \{ transform: rotate/g)).toEqual(["@keyframes cl-conv-turn {\n  to { transform: rotate"]);
    expect(parseCss(css).filter((r) => r.declarations.some((d) => /cl-conv-turn\b/.test(d.value))).map((r) => r.prelude.trim())).toEqual([".cl-conv-shell__turn"]);
  });

  test("MOSS Code's measures stay out of MOSS: every rule over a shared part is under the transcript's own column or footer", () => {
    // MOSS's window takes styles.css alone, and draws these parts in its bubbles.
    const shared = /\.cl-conv-(md|code|ui|question|event|delivery)(?![\w-]*__)/;
    for (const rule of parseCss(look)) {
      for (const selector of rule.prelude.split(/,(?![^(]*\))/)) if (shared.test(selector) && !/data-code|__fade/.test(selector)) expect(selector).toMatch(/\.cl-conv__(column|footer)|\.cl-conv-folded/);
    }
  });

  test("small buttons under a message have no colour at rest but stay in reach of the keyboard: never taken out of the page", () => {
    const rest = parseCss(look).filter((r) => /:not\(:hover, :focus-within\)/.test(r.prelude) && /cl-conv-copy|cl-conv-action\b/.test(r.prelude));
    expect(rest.length).toBeGreaterThan(0);
    // A pinned answer's pin, the one that shows at rest, only changes its place in the row.
    const pin = (prelude: string) => /\.cl-conv-action\[data-pin\]\[aria-pressed="true"\]$/.test(prelude.trim());
    for (const r of rest) for (const d of r.declarations) if (!/__icon/.test(r.prelude)) expect(d.property).toBe(pin(r.prelude) ? "order" : "color");
  });

  test("animations stop for reduced motion", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });

  test("a slider uses the neutral track with a bot-coloured fill and a ring on its thumb", () => {
    const rules = parseCss(css);
    const decl = (selector: string, property: string) =>
      rules.filter((r) => r.prelude.split(",").map((s) => s.trim()).includes(selector)).flatMap((r) => r.declarations).find((d) => d.property === property)?.value ?? "";
    // No accent-coloured native range left: the control itself carries no accent-color.
    expect(decl(".cl-conv-ui__range", "accent-color")).toBe("");
    expect(decl(".cl-conv-ui__range", "appearance")).toBe("none");
    expect(decl(".cl-conv-ui__range::-webkit-slider-runnable-track", "background")).toBe("var(--moss-color-hairline-raised)");
    expect(decl(".cl-conv-ui__range::-webkit-slider-thumb", "background")).toBe("var(--moss-color-surface)");
    expect(decl(".cl-conv-ui__range::-webkit-slider-thumb", "border-radius")).toBe("var(--moss-radius-round)");
    expect(decl(".cl-conv-ui__range::-moz-range-track", "background")).toBe("var(--moss-color-hairline-raised)");
    expect(decl(".cl-conv-ui__range::-moz-range-thumb", "background")).toBe("var(--moss-color-surface)");
    expect(decl(".cl-conv-ui__range:enabled::-webkit-slider-runnable-track", "background")).toBe("var(--cl-conv-ui-track)");
    expect(decl(".cl-conv-ui__range:enabled::-webkit-slider-thumb", "border-color")).toBe("var(--cl-conv-ui-accent)");
    // The base style is neutral. The live reply scope supplies the face accent.
    const choice = rules.filter(r => r.prelude === ".cl-conv-ui__choice input").at(-1)!;
    expect(choice.declarations.find(d => d.property === "accent-color")?.value).toBe("var(--cl-conv-ui-accent)");
    expect(decl(".cl-conv-ui__choice input", "accent-color")).toBe("var(--moss-color-text)");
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
    expect(decl(".cl-conv__notice > p", "padding")).toMatch(/ var\(--cl-conv-edge, 36px\)$/);
    expect(decl(".cl-conv__column", "padding")).toMatch(/ var\(--cl-conv-edge, 36px\) /);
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

  test("the waiting cards are one stack at the conversation's end that never leaves the view: read back, it stays at the lower edge, over what scrolls under it", () => {
    expect(decl(".cl-conv__stack", "position")).toBe("sticky");
    expect(decl(".cl-conv__stack", "bottom")).toBe("0");
    expect(decl(".cl-conv__stack", "top")).toBe("");
    // At the end the waiting step's line stands clear of the band over the stack (its 8px and the fade's 3 past them).
    expect(decl(".cl-conv__stack", "margin")).toBe("14px auto 0");
    expect(decl(".cl-conv__stack", "z-index")).toBe("1");
    expect(decl(".cl-conv__viewport", "isolation")).toBe("isolate");
    // The view's own padding is 0, so the stack measures from the scrollport's lower edge.
    expect(decl(".cl-conv__viewport", "padding-top")).toBe("");
    // The 8px over the first card are the stack's own band of the content plane, so nothing of the transcript touches its border.
    expect(decl(".cl-conv__stack", "border-top")).toBe("var(--moss-space-s) solid var(--moss-color-surface)");
    expect(decl(".cl-conv__stack", "background")).toBe("var(--moss-color-surface)");
  });
  test("the stack is as tall as its cards up to the room under the bar; past that each card shrinks to its share and only its words scroll (the title, the buttons, the border and the corners stay)", () => {
    expect(decl(".cl-conv__viewport", "container-type")).toBe("size");
    expect(decl(".cl-conv__stack", "max-height")).toBe("calc(100cqh - var(--cl-inset-top, 0px) - 120px)");
    expect(decl(".cl-conv__stack", "display")).toBe("flex");
        // Every card in the chain may shrink (its words give way first), so all the cards stay inside the room, but never below its title row,
    // two lines of words and its buttons (the floor; a card that cannot have it folds, below).
    expect(decl(".cl-conv__stack > .cl-conv__unit", "min-height")).toBe("calc-size(fit-content, min(size, 2lh + 176px))");
    // A card has one width, whatever the column's: about two thirds of the text's, and the column's where that is narrower.
    expect(decl(".cl-conv__stack > .cl-conv__unit", "max-width")).toBe("480px");
    expect(decl(".cl-conv__stack > .cl-conv__unit", "width")).toBe("100%");
    expect(decl(".cl-conv__stack > .cl-conv__unit[data-keeps]", "flex-shrink")).toBe("1");
    expect(decl(".cl-conv__stack > .cl-conv__unit", "flex")).toBe("0 10 auto");
    expect(decl(".cl-conv-approval__card", "min-height")).toBe("0");
    expect(decl(".cl-conv-approval__card", "box-sizing")).toBe("border-box");
    expect(decl(".cl-conv-approval__body", "min-height")).toBe("0");
    expect(decl(".cl-conv__unit[data-pending] .cl-conv-approval__body", "overflow-y")).toBe("auto");
    // Nothing scrolls or clips the card itself or the stack: their borders and corners are drawn whole.
    expect(decl(".cl-conv-approval__card", "overflow-y")).toBe("");
    expect(decl(".cl-conv__stack", "overflow-y")).toBe("");
    // A card about an app is as tall as its line and its button: it isn't held to the floor, nor squeezed.
    expect(decl(".cl-conv__stack > .cl-conv__unit[data-small]", "min-height")).toBe("0");
    expect(decl(".cl-conv__stack > .cl-conv__unit[data-small]", "flex-shrink")).toBe("0");
    // A hairline between one card and the next.
    expect(decl(".cl-conv__stack > .cl-conv__unit + .cl-conv__unit", "border-top")).toBe("1px solid var(--moss-color-hairline)");
  });
  test("when the room cannot hold every card at its floor the later ones fold to their question, one line of what it is about and their buttons, with a press that opens them; the oldest (or the opened) one keeps its words", () => {
    const rules = parseCss(css);
    // Whole cards need 936px (two), 1306, 1676, 2046: the room for each at a card's one width, the bar and the conversation's 120px floor.
    for (const [count, room] of [[2, 935], [3, 1305], [4, 1675], [5, 2045]] as const) {
      const ctx = rules.filter((r) => r.prelude.includes(`.cl-conv__stack[data-count="${count}"] > .cl-conv__unit:not([data-keeps]) .cl-conv-approval__body`) && r.context.some((c) => c.startsWith("@container"))).map((r) => r.context.join(" "));
      expect(ctx.some((c) => c.includes(`(max-height: ${room}px)`))).toBe(true);
    }
    // When even a folded card and the keeper's floor do not fit, every card but the keeper is one line: its title and the press that opens it.
    const oneLine = rules.filter((r) => r.prelude.includes('.cl-conv__stack[data-count="3"] > .cl-conv__unit:not([data-keeps]) .cl-conv-approval__buttons > :not(.cl-conv-approval__open)'));
    expect(oneLine.some((r) => r.context.join(" ").includes("(max-height: 790px)") && r.declarations.some((d) => d.property === "display" && d.value === "none"))).toBe(true);
    const body = rules.find((r) => r.prelude.includes('.cl-conv__stack:not([data-count="1"]') && r.prelude.includes(".cl-conv-approval__body"));
    expect(body?.declarations.find((d) => d.property === "display")?.value).toBe("none");
    // Six or more fold at any size; the press that opens one is drawn only while it is folded.
    expect(decl(".cl-conv-approval__buttons .cl-conv-approval__open", "display")).toBe("none");
    expect(rules.some((r) => r.prelude.includes(".cl-conv-approval__open") && r.prelude.includes(":not([data-keeps])") && r.declarations.some((d) => d.property === "display" && d.value === "inline-flex"))).toBe(true);
    // The press is the button's own, never a card's frame: the stack reads it by `data-open-card`.
    expect(readFileSync(join(import.meta.dir, "../client/messages/ApprovalMessage.tsx"), "utf8")).toContain("data-open-card");
  });
  test("where not everything has room the command stands first and then the warning; a folded card that warns offers no answer until it is opened", () => {
    expect(decl('.cl-conv-approval__body[data-tight] > [data-slot="preview"]', "order")).toBe("-2");
    expect(decl('.cl-conv-approval__body[data-tight] > [data-slot="risk"]', "order")).toBe("-1");
    const warned = parseCss(css).find((r) => r.prelude.includes('[data-slot="risk"]:not(:empty)') && r.prelude.includes(".cl-conv-approval__answers"));
    expect(warned?.declarations.find((d) => d.property === "display")?.value).toBe("none");
  });
  test("the stack's edge over it is a shadow in the surface token (a band over the box, from solid to nothing); an edge of a card's scrolling words that has more behind it is a hairline (only while marked)", () => {
    expect(decl(".cl-conv__stack", "box-shadow")).toBe("0 -8px 6px 0 var(--moss-color-surface)");
    const body = ".cl-conv__unit[data-pending] .cl-conv-approval__body";
    // The words' box always has a transparent 1px border (its height never changes); the edge that has more behind it takes the hairline colour, only while the view marks it.
    expect(decl(body, "border-block")).toBe("1px solid transparent");
    expect(decl(body, "margin-block")).toBe("-1px");
    for (const rule of parseCss(css).filter((r) => r.prelude.includes(`${body}[data-more=`))) {
      expect(rule.declarations.map((d) => d.property)).toEqual([rule.prelude.includes("above") ? "border-top-color" : "border-bottom-color"]);
      expect(rule.declarations[0]!.value).toBe("var(--moss-color-hairline)");
    }
    expect(parseCss(css).some((r) => r.prelude.includes(`${body}[data-more="both"]`))).toBe(true);
    expect(decl(body, "mask-image")).toBe("");
    expect(decl(`${body}::after`, "content")).toBe("");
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

test("a question's rows count their inner room in the card's width: the person's own answer, which is no button, stays inside the card", () => {
  const look = readFileSync(join(import.meta.dir, "../client/code-look.css"), "utf8");
  const rows = parseCss(look).filter((r) => r.prelude === ".cl-conv__column .cl-conv-ask__option").flatMap((r) => r.declarations);
  expect(rows.find((d) => d.property === "width")?.value).toBe("100%");
  expect(rows.find((d) => d.property === "box-sizing")?.value).toBe("border-box");
});

test("a permission card that asks no question has no strip over its words", () => {
  const rule = parseCss(readFileSync(join(import.meta.dir, "../client/code-look.css"), "utf8")).find((r) => r.prelude.endsWith(".cl-conv-approval__head:not(:has(iframe))"));
  expect(rule?.declarations).toEqual([{ property: "display", value: "none" }] as never);
});

/** What MOSS Code's own sheet says under this selector alone, the last word for each property. */
const said = (prelude: string) => Object.fromEntries(parseCss(look).filter((r) => r.prelude.trim() === prelude).flatMap((r) => r.declarations).map((d) => [d.property, d.value.trim()]));

test("the transcript has the look reference's measures: 11 between passages, an arrow of 4 by 7 as strong as its words, signs 24 apart from the words' edge", () => {
  expect(said(".cl-conv__column .cl-conv-md > :is(p, blockquote):not(:last-child)")).toEqual({ "margin-bottom": "11px" });
  expect(said(".cl-conv__column .cl-conv-chevron > svg")).toEqual({ width: "12px", height: "12px" });
  expect(said(".cl-conv__column .cl-conv-chevron > svg[data-moss-icon][width] path")).toEqual({ "stroke-width": "2.4" });
  const signs = said(".cl-conv__column .cl-conv-bot__actions");
  expect([signs.gap, signs.margin]).toEqual(["0", "8px 0 0 -2px"]);
});

test("another agent's message, opened: over the whole width in lines of 22.5, its marks 34 and 4 before their words, Show more in the text's colour", () => {
  expect(said(".cl-conv__column .cl-conv-folded__body .cl-conv-md")["line-height"]).toBe("1.5");
  expect(said(".cl-conv__column .cl-conv-folded__body .cl-conv-md > :is(p, ul, ol, blockquote, h1, h2, h3, h4)")["max-width"]).toBe("none");
  expect([said(".cl-conv__column .cl-conv-folded__body .cl-conv-md :is(ul, ol)")["padding-left"], said(".cl-conv__column .cl-conv-folded__body .cl-conv-md li")["padding-left"]]).toEqual(["34px", "4px"]);
  expect(said(".cl-conv__column .cl-conv-folded__body .cl-conv-cut__foot .cl-conv-link-button")).toEqual({ color: "var(--moss-color-text)", "font-size": "var(--moss-font-size-caption)" });
});

test("the line that waits for the person: a ringed dot, small medium words in a tag of 22, the count well apart", () => {
  const tag = said(".cl-conv-needs");
  expect([tag.padding, tag["font-size"], tag["font-weight"], tag["line-height"], tag.margin]).toEqual(["3px 8px", "var(--moss-font-size-caption)", "var(--moss-font-weight-medium)", "16px", "0 6px 0 -3px"]);
  expect(said(".cl-conv-needs__dot").margin).toBe("0 4px 0 2.5px");
});

test("a question's rows are 51 high and 2 apart, their letters in boxes of 28 with a button's corner, its quiet words let the card through", () => {
  const row = said(".cl-conv__column .cl-conv-ask__option"), own = said(".cl-conv__column .cl-conv-ask__own"), letter = said(".cl-conv-ask__letter"), tag = said(".cl-conv-ask__tag");
  expect([row.padding, own.padding, said(".cl-conv-ask__choices").gap]).toEqual(["6px 10px", "11.5px 11.5px 11.5px 10px", "2px"]);
  // The arrow stands in the words' own line while there is room for it.
  expect([said(".cl-conv-ask__write")["flex-wrap"], said(".cl-conv-ask__input").flex, said(".cl-conv-ask__tools")["margin-left"]]).toEqual(["wrap", "1 1 auto", "auto"]);
  expect([letter.width, letter.height, letter["border-radius"]]).toEqual(["28px", "28px", "var(--moss-radius-medium)"]);
  expect([tag.padding, tag["line-height"], tag["font-size"]]).toEqual(["0 7px", "18px", "var(--moss-plugin-moss-size-meta)"]);
  expect(said(".cl-conv__column .cl-conv-ask")["--moss-color-text-muted"]).toStartWith("var(--cl-quiet-lifted,");
});

test("a permission card's rim lies around its 480, with 16 under its answers", () => {
  const whole = '.cl-conv__unit:is([data-keeps], :only-child) .cl-conv-approval[data-state="pending"]:not([data-access])';
  expect(said(`${whole} .cl-conv-approval__card`)).toEqual({ "margin-inline": "-1px", "padding-bottom": "16px" });
  expect(said(`${whole} .cl-conv-approval__body`)).toEqual({ gap: "11px", "margin-top": "1px" });
});

test("a table in an answer keeps its words whole and scrolls when it needs more; a path or an address in it may break", () => {
  const decl = (selector: string, name: string) => parseCss(base).filter((r) => r.prelude === selector).flatMap((r) => r.declarations).find((d) => d.property === name)?.value;
  expect(decl(".cl-conv-md table", "overflow-wrap")).toBe("break-word");
  expect(decl(".cl-conv-md table :is(code, a)", "overflow-wrap")).toBe("anywhere");
  expect(decl(".cl-conv-md__table", "overflow-x")).toBe("auto");
});
