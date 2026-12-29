import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cssVariable, TOKENS } from "../client/tokens";
import { contrastRatio } from "@waifucave/moss-plugin-sdk";
import { TAB_READABLE, TAB_WIDEST } from "../client/PanelTabRow";
import { COLOR_LITERAL, frameUnsafeRules, parseCss, positionedRules } from "./css";

const css = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");

/** Leaves that may move or fade: they never hold a sealed frame. The title bar blurs what scrolls under
 *  it, and holds only the title and the panel toggles. */
const LEAVES: string[] = [
  // The fade (docs/brand.md): a mask over a text's end, on the text itself, which holds nothing.
  ".cl-window__title-text", ".cl-agent-tab__where", ".cl-panel__title",
  ".cl-window-icon", ".cl-window__bar", ".cl-tabs__scroll", ".cl-skin-paint__layer", ".cl-skin-paint__layer[data-out]", ".cl-panel-toggle__image", // a bar button's picture, drawn as a mask: it holds nothing
  // A name's fade (a mask over its end) and a divider's circle (its transform puts it on the line): text and a picture, they hold nothing.
  ".cl-tab__title", ".cl-tab__stem", ".cl-tab__tail", ".cl-divider__knob",
  // The bell's own drawing, cut out round its dot.
  ".cl-bell__icon"];

/** Out of the flow, inside the window:
 *  - the title bar, over the conversation's top: a pending card always scrolls fully below it (the
 *    conversation's `scroll-margin-top`, and its sticky pending cards);
 *  - the dialog layer, which the frame never shows while any card it will draw waits. */
const POSITIONED: string[] = [
  // The show button of a hidden sidebar, and its dot: in the bar's first place, over the bar's own content (which starts after it).
  ".cl-window__reveal", ".cl-window__reveal-mark",
  // The two buttons to the place before and after, beside it there.
  ".cl-window__places",
  // The bell while a card waits, in the window's first row beside that button, its dot, and its list, which keeps to the sidebar's width: no card there.
  ".cl-bell__button", ".cl-bell__button[data-new]::after", ".cl-bell__panel",
  ".cl-window__bar", ".cl-window__dialog", ".cl-skin-paint", ".cl-skin-paint__layer",
  // A bot's shape (SHELL_SHAPE): the shell's own panel lifted over the page (shell over frames, never a frame over the shell),
  // and the no-bar fallback (a place to drag, the sidebar's button), all inside the window.
  ".cl-window[data-panel-over] .cl-window__panel", ".cl-chrome-drag--fallback", ".cl-chrome-fallback",
  // The menus of the panels plugins add (`OwnPanelToggles`): a plugin's own, and "Other panels" for the plugins past the bar's room; each opens under its button.
  ".cl-panel-toggles__menu",
  // The menu of a project, under its button in the bar and inside the window.
  ".cl-project-lead__menu",
  // A session tab's top corner (the `session.corner` spot, spec revision 20): small controls over the tab's own top right, inside the tab.
  ".cl-agent-tab__corner",
  // A divider's handle (the panel's and the sidebar's edges): a strip inside the area it resizes, its highlight and its circle.
  ".cl-divider", ".cl-divider::before", ".cl-divider__knob", ".cl-panel-toggle__news",
  // The line between two tab pills, at the pill's own left edge; and a hovered pill's copy over its neighbours (placed by the pill, inside the window).
  ".cl-tab + .cl-tab::before", ".cl-tab-float",
];
// (`.cl-skin-paint` and its layers are empty paint under the bar, which holds no card: the bot's shell skin.)

describe("the shell stylesheet", () => {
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

  test("a page's box in the body takes no part in the layout, and nothing else in the window wears its name", () => {
    const own = parseCss(css).filter((r) => r.prelude.includes("cl-window__page-box"));
    expect(own.map((r) => [r.prelude, r.declarations.map((d) => `${d.property}: ${d.value}`)])).toEqual([[".cl-window__page-box", ["display: contents"]], [".cl-window__page-box[hidden]", ["display: none"]]]);
    const client = join(import.meta.dir, "../client");
    const wearing = readdirSync(client).filter((f) => f.endsWith(".tsx")).map((f) => [f, readFileSync(join(client, f), "utf8").split("cl-window__page-box").length - 1]).filter(([, n]) => n !== 0);
    expect(wearing).toEqual([["Shell.tsx", 1]]);
  });

  test("animations stop for reduced motion", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

describe("the search window's stylesheet", () => {
  const search = readFileSync(join(import.meta.dir, "../client/search.css"), "utf8");
  test("wears tokens this part names, and no colour of its own", () => {
    const listed = new Set(TOKENS.map(cssVariable));
    expect([...search.matchAll(/var\((--moss-[a-z0-9_-]+)/g)].map((m) => m[1]!).filter((v) => !listed.has(v))).toEqual([]);
    expect(parseCss(search).flatMap((r) => r.declarations.filter((d) => COLOR_LITERAL.test(d.value)).map((d) => `${r.prelude} { ${d.property}: ${d.value} }`))).toEqual([]);
  });
  test("only its layer lies over the window, inside it; what fades is its list and a row's own words, which hold no frame", () => {
    // Its layer, the picture beside the window, and a row's menu inside it.
    expect(positionedRules(search)).toEqual([".cl-window__search", ".cl-search__beside", ".cl-search__menu"].map((selector) => ({ selector, escapes: false })));
    expect(frameUnsafeRules(`${css}\n${search}`, [...LEAVES, ".cl-search__list", ".cl-search__line", ".cl-search__said"])).toEqual([]);
  });
  test("its words are 14 with 12 around them, its corner 20, a sign drawn 20 with its name 8 after it", () => {
    const of = (selector: string, property: string) => parseCss(search).filter((r) => r.prelude === selector).flatMap((r) => r.declarations).filter((d) => d.property === property).pop()?.value;
    expect([of(".cl-search", "font-size"), of(".cl-search", "border-radius"), of(".cl-search__heading", "font-size"), of(".cl-search__side", "font-size"), of(".cl-search__keys", "font-size")]).toEqual(["var(--moss-font-size-control)", "20px", ...Array(3).fill("var(--moss-font-size-caption)")]);
    expect([of(".cl-search__icon > svg[data-moss-icon]", "width"), of(".cl-search__row", "gap"), of(".cl-search__row", "min-height"), of(".cl-search__keys kbd", "height")]).toEqual(["20px", "8px", "36px", "18px"]);
  });
  test("while a card waits in view it wears no scrim and is only as large as the search", () => {
    const room = parseCss(search).find((r) => r.prelude === ".cl-window__search[data-room]")!;
    expect(Object.fromEntries(room.declarations.map((d) => [d.property, d.value]))).toMatchObject({ background: "none", padding: "0" });
  });
});

describe("the bell while a card waits", () => {
  const rules = parseCss(css);
  const of = (selector: string, property: string) => rules.find((r) => r.prelude.trim() === selector)?.declarations.find((d) => d.property === property)?.value.trim();
  const root = readFileSync(join(import.meta.dir, "../../../../../apps/desktop/src/core/root.css"), "utf8");

  test("it stands where the app's own does, at its size, with its dot at the same point", () => {
    const app = /#moss-notices\[data-floating\] \{[^}]*top: calc\(var\(--moss-stage-top, 0px\) \+ ([0-9.]+px)\); left: calc\(var\(--moss-frame-window-controls, 80px\) \+ ([0-9.]+px)\)/.exec(root)!;
    expect([of(".cl-bell__button", "top"), of(".cl-bell__button", "left")]).toEqual([app[1], `calc(var(--cl-safe-left, 0px) + ${app[2]})`]);
    // A session's own window has no back and forward before it, in both drawings.
    const own = /:root\[data-one-session\] #moss-notices\[data-floating\] \{ left: calc\(var\(--moss-frame-window-controls, 80px\) \+ ([0-9.]+px)\)/.exec(root)!;
    expect(of(".cl-window:not([data-places]) .cl-bell__button", "left")).toBe(`calc(var(--cl-safe-left, 0px) + ${own[1]})`);
    for (const property of ["left", "top", "width"]) expect(root).toContain(`${property}: ${of(".cl-bell__button[data-new]::after", property)}`);
    expect(root).toContain(of(".cl-bell__button[data-new] .cl-bell__icon", "mask-image")!.split(",")[0]!);
  });

  test("its list never reaches past the sidebar, and the tabs of a window without one keep the bell's place free, there or not", () => {
    expect([of(".cl-bell__panel", "left"), of(".cl-bell__panel", "width")]).toEqual(["8px", "calc(var(--cl-sidebar-w) - 16px)"]);
    const room = (with_: string) => of(`.cl-window[data-sidebar="hidden"][${with_}] .cl-window__bar`, "padding-left");
    expect(room("data-reveal")).toBe(room("data-notices")!);
    expect(room("data-reveal")).toContain("60px");
    expect(room("data-reveal][data-places")).toBe(room("data-notices][data-places")!);
    expect(room("data-reveal][data-places")).toContain("118px");
  });
});

describe("the frame's material and its bar", () => {
  const rules = parseCss(css);
  /** A declaration for a selector, alone or in a selector list. */
  const decl = (selector: string, property: string) =>
    rules
      .find((r) => r.context.length === 0 && r.prelude.split(",").map((p) => p.trim().replace(/\s+/g, " ")).includes(selector))
      ?.declarations.find((d) => d.property === property)?.value;

  test("the window root paints nothing; the main column and the panel paint the surface", () => {
    expect(decl(".cl-window", "background")).toBe("transparent");
    expect(decl(".cl-window__main", "background")).toBe("var(--moss-color-surface)");
    expect(decl(".cl-window__panel", "background")).toBe("var(--moss-color-surface)");
  });

  test("the sidebar is a tint over the window's material, and a solid colour without one", () => {
    expect(decl(".cl-window__sidebar", "background")).toBe("var(--moss-plugin-moss-sidebar-solid)");
    const side = ".cl-window[data-translucent] .cl-window__sidebar";
    expect(decl(side, "--cl-tint")).toBe("var(--moss-plugin-moss-sidebar-tint)");
    expect(decl(side, "--cl-solid")).toBe("var(--moss-plugin-moss-sidebar-solid)");
    expect(decl(side, "background")).toBe("var(--cl-material-fill)");
  });

  test("a page that fills the bar (page.bar) runs up under it, unless it stopped: the shell's own page then starts below the bar", () => {
    expect(decl(".cl-window[data-under-bar] .cl-window__content", "padding-top")).toBe("0");
    expect(decl(".cl-window[data-under-bar] .cl-window__content:has([data-start-stopped])", "padding-top")).toBe("var(--moss-plugin-moss-bar-height)");
    expect(decl(".cl-window__page-bar + .cl-window__room", "flex")).toBe("0 1 auto");
  });

  test("the bar is translucent and blurs what passes under it; the bot tab tells the conversation its height", () => {
    expect(decl(".cl-window__bar", "--cl-tint")).toBe("var(--moss-plugin-moss-bar-tint)");
    expect(decl(".cl-window__bar", "--cl-bar-softness")).toBe("var(--moss-plugin-moss-bar-blur)");
    // One blur under one tint: no second layer takes away what comes through.
    expect(css).not.toContain("--cl-title-tone-display");
    expect(decl(".cl-window__bar", "background")).toBe("var(--cl-material-fill)");
    expect(decl(".cl-window__bar", "backdrop-filter")).toBe("var(--cl-material-filter)");
    expect(decl(".cl-window__bar", "height")).toBe("var(--moss-plugin-moss-bar-height)");
    // Only in main: a bot tab in the panel (an agent opened from a bot's column) has no bar over it.
    expect(decl(".cl-window__content > .cl-bot-tab > .cl-bot-tab__conversation", "--cl-inset-top")).toBe("var(--moss-plugin-moss-bar-height)");
    // An agent's live tab in main runs up under the bar the same way.
    expect(decl(".cl-window__content .cl-agent-tab[data-place=\"main\"] > .cl-bot-tab > .cl-bot-tab__conversation", "--cl-inset-top")).toBe("var(--moss-plugin-moss-bar-height)");
    expect(decl(".cl-bot-tab__conversation", "--cl-inset-top")).toBeUndefined();
    // Anything else in main starts below the bar.
    expect(decl(".cl-window__content", "padding-top")).toBe("var(--moss-plugin-moss-bar-height)");
    expect(decl(".cl-window__content:has(> .cl-bot-tab)", "padding-top")).toBe("0");
    // Nothing the bar holds paints below its rule (review round 3).
    expect(decl(".cl-window__bar", "overflow")).toBe("hidden");
  });

  test("the bar, with any of its menus open, stacks above the session tab's corner and under the dialog layer; nothing between makes a context that undoes it", () => {
    const open = '.cl-window__bar:has([data-own-menu][aria-expanded="true"])';
    const bar = Number(decl(open, "z-index"));
    expect(bar).toBeGreaterThan(Number(decl(".cl-agent-tab__corner", "z-index")));
    expect(bar).toBeGreaterThan(Number(decl(".cl-window__bar", "z-index")));
    expect(bar).toBeLessThan(Number(decl(".cl-window__dialog", "z-index")));
    // The corner and the bar share the window's main column as their context: the tab, and the content it sits in, form none of their own.
    for (const selector of [".cl-agent-tab", ".cl-window__content"]) {
      for (const property of ["z-index", "isolation", "transform", "filter", "opacity", "contain", "container-type", "will-change"]) expect([selector, property, decl(selector, property)]).toEqual([selector, property, undefined]);
    }
  });

  test("the dialog layer never drags the window, and its dialog starts below the bar (review round 3)", () => {
    expect(decl(".cl-window__dialog", "-webkit-app-region")).toBe("no-drag");
    expect(decl(".cl-window__dialog", "padding")).toMatch(/^calc\(var\(--moss-plugin-moss-bar-height\) \+ /);
  });

  test("with the session column showing, the bot tab's column and composer move toward main's middle, as far as it leaves room", () => {
    expect(decl('.cl-window[data-side="open"] .cl-window__content', "--cl-axis-shift")).toBe("clamp(0px, 100cqi - 320px - 768px - 2 * var(--moss-space-xl), 320px)");
    expect(decl(".cl-window__side", "width")).toBe("320px");
    expect(decl(".cl-bot-tab__composer", "padding-left")).toBe("var(--cl-axis-shift, 0px)");
    // Where the column gives way, so does the shift.
    const narrow = parseCss(css).find((r) => r.prelude === '.cl-window[data-side="open"] .cl-window__content' && r.context.some((c) => c.includes("max-width: 720px")));
    expect(narrow?.declarations).toEqual([{ property: "--cl-axis-shift", value: "0px" }]);
  });
});

describe("the session tabs in the title bar keep their place", () => {
  const rules = parseCss(css);
  const decl = (selector: string, property: string) =>
    rules.find((r) => r.context.length === 0 && r.prelude.split(",").map((p) => p.trim()).includes(selector))?.declarations.find((d) => d.property === property)?.value;

  test("the strip shrinks before anything else in the bar; its tabs narrow to a floor of 120px, then it scrolls sideways", () => {
    expect(decl(".cl-tabs", "flex")).toBe("0 100 auto");
    expect(decl(".cl-tabs", "min-width")).toBe("0");
    // The strip is as tall as the bar's room above its line and centres its tabs in it: equal gaps above and below a tab's shaded shape.
    expect(decl(".cl-tabs", "align-self")).toBe("stretch");
    expect(decl(".cl-tabs", "align-items")).toBe("center");
    expect(decl(".cl-tab", "flex")).toBe("0 1 180px");
    expect([decl(".cl-window .cl-tab", "flex"), decl(".cl-window .cl-tab", "max-width")]).toEqual(["0 1 auto", "360px"]);
    expect(decl(".cl-tab", "min-width")).toBe("120px");
    expect(decl(".cl-tab", "max-width")).toBe("180px");
    expect(decl(".cl-tabs__scroll", "overflow-x")).toBe("auto");
    expect(decl(".cl-tabs__scroll", "min-width")).toBe("0");
  });

  test("a split name's box clips only sideways, so its parts' descenders (g, p, y) are never cut", () => {
    expect(decl(".cl-tab__title--split", "overflow-x")).toBe("clip");
    expect(decl(".cl-tab__title--split", "overflow-y")).toBe("visible");
    expect(decl(".cl-tab__stem", "padding-block")).toBe("0.6em");
    // A fade laid over the whole of it (under a tab's cross) is as high as its parts: it takes nothing back from a whole name's reach.
    const own = rules.filter((r) => r.prelude === ".cl-tab__title--split").flatMap((r) => r.declarations.map((d) => d.property));
    expect(own.filter((p) => /^(padding|margin|height|max-height)/.test(p))).toEqual([]);
    // The part that is kept is never cut, so it has no fade of its own.
    const kept = rules.filter((r) => /\.cl-tab__tail\b/.test(r.prelude)).flatMap((r) => r.declarations).filter((d) => ["flex", "max-width"].includes(d.property)).map((d) => `${d.property}: ${d.value}`);
    expect(kept).toEqual(["flex: none"]);
    expect(rules.some((r) => r.prelude.includes(".cl-tab__tail[data-cut]"))).toBe(false);
  });

  test("a tab's title takes the pill's room and fades when it does not fit, never an ellipsis; its status mark and close mark keep their size", () => {
    expect(decl(".cl-tab__title", "text-overflow")).toBe("clip");
    expect(decl(".cl-tab__title", "flex")).toBe("1 1 auto");
    expect(rules.filter((r) => r.declarations.some((d) => d.value.includes("ellipsis")) && /cl-tab|cl-panel-tabs/.test(r.prelude)).map((r) => r.prelude)).toEqual([]);
    expect(decl(".cl-tab__title[data-cut]", "mask-image")).toBe("linear-gradient(to right, var(--moss-color-text) calc(100% - var(--cl-fade)), transparent)");
    expect(decl(".cl-tab__title", "white-space")).toBe("nowrap");
    // Centred by its capital letters; the descenders stay inside the clip (padding given back by an equal negative margin).
    expect(decl(".cl-tab__title", "text-box")).toBe("trim-both cap alphabetic");
    expect(decl(".cl-tab__title", "padding-block")).toBe("0.6em");
    expect(decl(".cl-tab__title", "margin-block")).toBe("-0.6em");
    expect(decl(".cl-tab__shard", "flex")).toBe("none");
    expect([decl(".cl-tab__agent", "flex"), decl(".cl-tab__agent", "width"), decl(".cl-tab__agent", "height")]).toEqual(["none", "16px", "16px"]);
    expect(decl(".cl-tab__agent > *", "grid-area")).toBe("1 / 1");
    expect(decl(".cl-tab__close", "flex")).toBe("none");
    // The close mark keeps its room when it is not shown, so the title does not move on hover.
    expect(decl(".cl-tab__close", "visibility")).toBe("hidden");
    expect(rules.some((r) => r.prelude.includes(".cl-tab[data-selected] .cl-tab__close") && r.declarations.some((d) => d.property === "visibility" && d.value === "visible"))).toBe(true);
  });

  test("a working agent stays distinct from a red failure even with a red shard seam", () => {
    expect(decl('.cl-window .cl-tab__agent > .cl-tab__dot[data-status="running"]', "background")).toBe("var(--moss-color-text)");
    expect(decl('.cl-tab__agent > .cl-tab__dot[data-status="done"]', "border")).toBe("1.5px solid currentColor");
  });

  test("the side panel's + is a tab's height, square, with a tab's corner", () => {
    const panel = parseCss(readFileSync(join(import.meta.dir, "../client/panel-tabs.css"), "utf8"));
    const of = (property: string) => panel.find((r) => r.prelude === ".cl-panel-tabs__new")?.declarations.find((d) => d.property === property)?.value;
    expect([of("width"), of("height"), of("border-radius")]).toEqual([decl(".cl-tab", "height"), decl(".cl-tab", "height"), decl(".cl-tab", "border-radius")]);
  });

  test("the strip is not part of the window's drag area; the bar around it still is", () => {
    expect(decl(".cl-tabs", "-webkit-app-region")).toBe("no-drag");
    expect(decl(".cl-window__bar", "-webkit-app-region")).toBe("drag");
  });

  test("the status line keeps its dot and state word whole, and fades the agent's name", () => {
    expect(decl(".cl-agent-tab__state", "flex")).toBe("none");
    expect(decl(".cl-agent-tab__state", "white-space")).toBe("nowrap");
    expect(decl(".cl-agent-tab__dot", "flex")).toBe("none");
    expect(decl(".cl-agent-tab__where", "animation")).toBe("cl-fade-end linear both");
    expect(decl(".cl-agent-tab__where", "white-space")).toBe("nowrap");
    // It is no longer an item of the title bar.
    expect(css).not.toContain(".cl-window__toggles:has(> .cl-agent-tab__status)");
  });
});

describe("the skin's accent leaves MOSS's own marks alone", () => {
  test("accent-text is never overridden", () => {
    expect(css).not.toMatch(/--moss-color-accent-text:\s*var\(--cl-skin/);
  });
});

describe("a bot's shell skin dresses only what Bots offers: the bar and the right panels", () => {
  test("every rule keyed on [data-skin] dresses only the bar or the right panels (and the bar's paint); never the sidebar, the dialog layer or the pages", () => {
    const rules = parseCss(css).filter((r) => r.prelude.includes("[data-skin"));
    expect(rules.length).toBeGreaterThan(0);
    for (const r of rules) {
      for (const sel of r.prelude.split(",").map((x) => x.trim())) {
        expect(/\.cl-window__(bar|title|note|panel)\b|\.cl-chrome-panels\b|\.cl-panel-toggle/.test(sel), sel).toBe(true);
        expect(/sidebar|\.cl-window__dialog|\.cl-window__main/.test(sel), sel).toBe(false);
      }
    }
  });

  test("the accent is set on the bar and the right panels", () => {
    const accent = parseCss(css).filter((r) => r.declarations.some((d) => d.property === "--moss-color-accent" && d.value === "var(--cl-skin-accent)"));
    expect(accent.flatMap((r) => r.prelude.split(",").map((x) => x.trim())).sort()).toEqual([
      '.cl-window[data-skin~="accent"] .cl-chrome-panels', '.cl-window[data-skin~="accent"] .cl-window__bar', '.cl-window[data-skin~="accent"] .cl-window__panel',
    ]);
  });
});

describe("the line and the handle (docs/brand.md)", () => {
  const rules = parseCss(css);
  const tabsCss = parseCss(readFileSync(join(import.meta.dir, "../client/panel-tabs.css"), "utf8"));
  const decl = (all: typeof rules, selector: string, property: string) =>
    all.find((r) => r.context.length === 0 && r.prelude.split(",").map((p) => p.trim()).includes(selector))?.declarations.find((d) => d.property === property)?.value;

  test("a hovered tab's name and close mark show once: the pill under its floating copy draws nothing, and keeps its box", () => {
    expect(decl(rules, ".cl-tab[data-floating] > *", "visibility")).toBe("hidden");
  });

  test("selected text wears the selected state's tokens, never the system's blue", () => {
    expect([decl(rules, ".cl-window ::selection", "background"), decl(rules, ".cl-window ::selection", "color")]).toEqual(["var(--moss-state-selected-background)", "var(--moss-state-selected-text)"]);
  });
  const LINE = "var(--moss-line-width) solid var(--moss-color-hairline)";

  test("every separator is one colour token at one width token: sidebar | conversation, conversation | panel, the bar's rule, the panel row's rule; between tabs there is none", () => {
    expect(decl(rules, ".cl-window__sidebar", "border-right")).toBe(LINE);
    expect(decl(rules, ".cl-window__panel", "border-left")).toBe(LINE);
    expect(decl(rules, ".cl-window__bar", "border-bottom")).toBe(LINE);
    expect(decl(tabsCss, ".cl-panel-tabs", "border-bottom")).toBe(LINE);
    expect(decl(rules, ".cl-window .cl-tab + .cl-tab::before", "content")).toBe("none");
    // The open tab alone has a ground, a rim and, at rest, its close mark.
    const of = (prelude: string, property: string) => rules.find((r) => r.prelude === prelude)?.declarations.find((d) => d.property === property)?.value;
    const OPEN = ".cl-window .cl-tab:is([data-selected], [data-active], [data-on])";
    expect([of(OPEN, "background"), of(OPEN, "box-shadow"), of(".cl-window .cl-tab", "background")]).toEqual(["var(--cl-tab-ground)", "var(--cl-tab-edge)", undefined]);
    expect(of(".cl-window .cl-tab:not([data-selected], [data-active], .cl-tab-float, :hover, :has(:focus-visible)) .cl-tab__close", "visibility")).toBe("hidden");
  });

  test("the window's tabs, the sessions' and the panel's: in light a white one in front with a fine rim and a soft shadow and the others in the quiet grey; in dark a raised one with a rim of one line and all in the text's colour", () => {
    const root = Object.fromEntries(rules.filter((r) => r.prelude === ".cl-window" && r.context.length === 0).flatMap((r) => r.declarations).map((d) => [d.property, d.value.replace(/\s+/g, " ")]));
    const mix = (n: number, on: string) => `color-mix(in srgb, var(--moss-color-text) ${n}%, ${on})`;
    expect([root["--cl-tab-ground"], root["--cl-tab-quiet"]]).toEqual(["light-dark(var(--moss-color-surface), var(--moss-color-control))", "light-dark(var(--moss-color-text-muted), var(--moss-color-text))"]);
    expect(root["--cl-tab-edge"]).toBe([
      `inset 0 0 0 var(--moss-line-width) light-dark(transparent, ${mix(12, "var(--moss-color-control)")})`,
      `0 0 0 0.5px light-dark(${mix(11, "transparent")}, transparent)`,
      `0 1px 3px light-dark(${mix(11, "transparent")}, transparent)`,
    ].join(", "));
    expect(decl(rules, ".cl-window .cl-tab", "color")).toBe("var(--cl-tab-quiet)");
    // The one in front, a hovered one and its copy are the text's colour; the panel's sheet gives a tab no ground, rim or colour of its own.
    expect(rules.find((r) => r.prelude === ".cl-window .cl-tab:is([data-selected], [data-active], .cl-tab-float, :hover)")?.declarations).toContainEqual(expect.objectContaining({ property: "color", value: "var(--moss-color-text)" }));
    expect(rules.find((r) => r.prelude === ".cl-window .cl-tab:is([data-selected], [data-active], .cl-tab-float, :hover)")?.declarations.length).toBe(1);
    expect(tabsCss.filter((r) => /\.cl-tab\b/.test(r.prelude)).flatMap((r) => r.declarations.map((d) => d.property)).filter((p) => ["background", "box-shadow", "color"].includes(p))).toEqual([]);
    // The strip clips what stands outside its tabs: room for the shadow, given back.
    expect([decl(rules, ".cl-window .cl-tabs__scroll", "padding"), decl(rules, ".cl-window .cl-tabs__scroll", "margin")]).toEqual(["5px 2px", "-5px -2px"]);
  });

  test("a tab behind reads at 4.5:1 or more in light and dark, at rest and under the pointer", () => {
    const resolved = JSON.parse(readFileSync(join(import.meta.dir, "../../base-theme/tokens.resolved.json"), "utf8")) as Record<"light" | "dark", Record<string, string>>;
    const low = (["light", "dark"] as const).flatMap((s) => {
      const t = resolved[s], ink = s === "light" ? t["plugin.moss.quiet"]! : t["color.text"]!;
      return [[ink, t["color.surface"]!], [t["color.text"]!, t["state.hover.background"]!], [t["color.text"]!, s === "light" ? t["color.surface"]! : t["color.control"]!]]
        .filter(([a, b]) => (contrastRatio(a!, b!) ?? 0) < 4.5).map((p) => `${s} ${p.join(" on ")}`);
    });
    expect(low).toEqual([]);
  });

  test("another tab's close mark comes under the pointer and with the keyboard's focus, never for a finger; a narrow tab's comes over its name, which fades before it, and moves nothing", () => {
    const of = (prelude: string, property: string, context: string[] = []) => rules.find((r) => r.prelude === prelude && JSON.stringify(r.context) === JSON.stringify(context))?.declarations.find((d) => d.property === property)?.value;
    // On touch the pointer's part is gone from the exception: only the keyboard's focus is left.
    expect(of(".cl-window .cl-tab:not([data-selected], [data-active], .cl-tab-float, :has(:focus-visible)) .cl-tab__close", "visibility", ["@media (hover: none)"])).toBe("hidden");
    // A narrow row: the mark's own width (20) and right margin (4) are given back by its left margin, whether it shows or not.
    const TIGHT = ".cl-tabs__scroll[data-tight] > .cl-tab";
    expect([of(".cl-tab__close", "width"), of(".cl-tab__close", "margin"), of(`${TIGHT} .cl-tab__close`, "margin-left")]).toEqual(["20px", "0 4px 0 2px", "-24px"]);
    expect(of(`${TIGHT} .cl-tab__close`, "z-index")).toBe("1"); // over the name, whose fade makes it a layer of its own
    expect(of(`${TIGHT} .cl-tab__main`, "padding-right")).toBe("6px");
    expect(of(`${TIGHT}:not(:hover, :focus-within) .cl-tab__close`, "visibility")).toBe("hidden");
    expect(rules.filter((r) => r.prelude.startsWith(TIGHT) && /:hover|:focus/.test(r.prelude)).flatMap((r) => r.declarations.map((d) => d.property)).sort()).toEqual(["-webkit-mask-image", "mask-image", "visibility"]);
  });

  test("MOSS's window draws its tabs and its Settings from these sheets: this window's look hangs on .cl-window, and the shared rules keep their numbers", () => {
    expect(["flex", "max-width", "color"].map((p) => decl(rules, ".cl-tab", p))).toEqual(["0 1 180px", "180px", "var(--moss-color-text-secondary)"]);
    expect(decl(rules, ".cl-tab[data-selected]", "background")).toBe("var(--moss-state-selected-background)");
    expect(decl(rules, ".cl-tab + .cl-tab::before", "width")).toBe("var(--moss-line-width)");
    const settings = readFileSync(join(import.meta.dir, "../../settings/client/styles.css"), "utf8");
    for (const rest of ["var(--cl-over-radius, var(--moss-radius-large))", "var(--cl-button-radius, var(--moss-radius-small))", "var(--cl-person-line, var(--moss-color-accent-fill))"]) expect(settings).toContain(rest);
  });

  test("the shift beside the session's column is a length worked out where it is set, so the text and the box move by the same", () => {
    expect(readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8")).toMatch(/@property --cl-axis-shift \{\s*syntax: "<length>";\s*inherits: true;\s*initial-value: 0px;\s*\}/);
  });

  test("at the box the text runs sharp and is cut by the box's edge: no blur there, and the box is opaque", () => {
    const of = (prelude: string) => Object.fromEntries((rules.find((r) => r.context.length === 0 && r.prelude.trim() === prelude)?.declarations ?? []).map((d) => [d.property, d.value]));
    expect(of(".cl-window .cl-conversation-edge::before").display).toBe("none");
    expect(of(".cl-window .cl-conversation-edge::after")).toMatchObject({ background: "var(--moss-color-surface)", "backdrop-filter": "none", "mask-image": "none" });
    expect(of('.cl-window .cl-composer__box[data-moss-material="composer"]')).toEqual({ "--cl-material-filter": "none", "--cl-material-fill": "var(--moss-composer-background)" });
  });

  test("the box has its shadow only where no card waits: a shadow never falls on one", () => {
    const set = rules.filter((r) => r.declarations.some((d) => d.property === "--cl-box-shadow"));
    expect(set.map((r) => r.declarations.find((d) => d.property === "--cl-box-shadow")!.value)).toEqual(["var(--cl-soft-shadow)"]);
    expect(set[0]!.prelude).toContain(":not(:has(.cl-conv__stack, iframe[data-moss-sealed]");
    const menus = rules.filter((r) => r.declarations.some((d) => d.property === "--cl-menu-shadow"));
    expect(menus.map((r) => [r.prelude.trim(), r.declarations[0]!.value])).toEqual([[".cl-window:has(iframe[data-moss-sealed])", "none"]]);
  });

  test("the first row has one middle line: the bar's content, the panel's row, the sidebar's half, the bell and the buttons of a hidden sidebar", () => {
    const sidebar = parseCss(readFileSync(join(import.meta.dir, "../../sidebar/client/styles.css"), "utf8"));
    const tabs = parseCss(readFileSync(join(import.meta.dir, "../client/panel-tabs.css"), "utf8"));
    const px = (v: string | undefined) => Number.parseFloat(v ?? "NaN");
    // 45 with the line: the middle of what is over it is 22 from the window's top.
    expect(decl(rules, ".cl-window__bar", "padding")).toBe("0 var(--moss-space-s) 0 14px");
    expect(decl(tabs, ".cl-window .cl-panel-tabs", "padding-bottom")).toBe("0");
    expect([decl(sidebar, ".cl-sidebar__top", "box-sizing"), decl(sidebar, ".cl-sidebar__top", "padding-bottom")]).toEqual(["border-box", "1px"]);
    expect(px(decl(rules, ".cl-bell__button", "top")) + px(decl(rules, ".cl-bell__button", "height")) / 2).toBe(22);
    for (const s of [".cl-window__places", ".cl-window__reveal"]) expect(decl(rules, s, "top")).toBe("calc((var(--moss-plugin-moss-bar-height) - 1px - 28px) / 2)");
    expect(rules.flatMap((r) => (r.prelude.trim() === ".cl-window" ? r.declarations : [])).find((d) => d.property === "--moss-control-tab-height")?.value).toBe("32px");
    // The sidebar's button and the two after it are 28 apart, and stand where they stood when the sidebar goes.
    expect(decl(sidebar, ".cl-sidebar__places", "margin-left")).toBeUndefined();
    expect(decl(rules, ".cl-window__reveal", "left")).toBe("max(var(--moss-space-s), var(--cl-safe-left, 0px) + 4px)");
    expect(decl(rules, ".cl-window__places", "left")).toBe("calc(max(var(--moss-space-s), var(--cl-safe-left, 0px) + 4px) + 28px)");
  });

  test("the signs at the end of the first row are as strong as the words, in this window alone", () => {
    const signs = rules.find((r) => r.prelude.includes(".cl-window .cl-panel-toggle,"));
    expect(signs?.prelude.split(",").map((s) => s.trim())).toEqual([".cl-window .cl-panel-toggle", ".cl-window .cl-panel-tabs__new", ".cl-window .cl-panel-tabs__expand:not(:disabled)"]);
    expect(signs?.declarations.map((d) => [d.property, d.value])).toEqual([["color", "var(--moss-color-text)"]]);
    expect(decl(rules, ".cl-panel-toggle", "color")).toBe("var(--moss-color-text-secondary)"); // MOSS's own panel keeps its own
  });

  test("the corners are his: the box, a menu and a card 14, a marked answer 11, a button 8, a small one 6, a row and a tab 8", () => {
    const of = (name: string) => rules.flatMap((r) => (r.prelude.trim() === ".cl-window" ? r.declarations : [])).find((d) => d.property === name)?.value;
    expect([of("--moss-composer-radius"), of("--cl-menu-radius"), of("--cl-option-radius"), of("--cl-button-radius"), of("--cl-small-button-radius"), of("--moss-control-tab-radius")]).toEqual([
      "calc(var(--moss-radius-large) + 2px)", "calc(var(--moss-radius-large) + 2px)", "calc(var(--moss-radius-large) - 1px)", "var(--moss-radius-medium)", "var(--moss-radius-small)", "var(--moss-radius-medium)"]);
  });

  test("the ring of a tab goes round the whole tab, its name and its cross", () => {
    expect(decl(rules, ".cl-window .cl-tab:has(> .cl-tab__main:focus-visible)", "outline")).toBe("var(--cl-ring-width) solid var(--cl-ring-color, transparent)");
    expect(decl(rules, ".cl-window .cl-tab__main:focus-visible", "outline")).toBe("none");
  });

  test("while nobody moves with keys nothing is drawn round what has the focus: no ring, no line in a field, and a box keeps its own edge", () => {
    const rest = (name: string) => rules.filter((r) => r.prelude === ".cl-window").flatMap((r) => r.declarations).find((d) => d.property === name)?.value;
    expect([rest("--moss-focus-ring-width"), rest("--cl-ring-width"), rest("--cl-field-line"), rest("--cl-field-edge")]).toEqual(["0px", "0px", "transparent", "initial"]);
    expect([decl(rules, ".cl-window[data-keys]", "--moss-focus-ring-width"), decl(rules, ".cl-window[data-keys]", "--moss-focus-ring-color")]).toEqual(["1.5px", "var(--cl-person-line, var(--moss-color-focus))"]);
  });

  test("a divider's handle is never part of the window's drag area, and its highlight and circle share one colour", () => {
    expect(decl(rules, ".cl-divider", "-webkit-app-region")).toBe("no-drag");
    expect(decl(rules, ".cl-divider", "cursor")).toBe("col-resize");
    expect(decl(rules, ".cl-divider:hover::before", "background")).toBe("var(--moss-state-selected-background)");
    expect(decl(rules, ".cl-divider__knob", "background")).toBe("var(--moss-state-selected-background)");
    // A hovered tab's copy floats over the bar: it takes presses, not the window's drag.
    expect(decl(rules, ".cl-tab-float", "-webkit-app-region")).toBe("no-drag");
  });

  test("the stock sidebar is as wide as the window says (the kept width or the default), and names fade over one constant", () => {
    expect(decl(rules, ".cl-window__sidebar .cl-sidebar", "width")).toBe("var(--cl-sidebar-w)");
    expect(decl(rules, ".cl-window", "--cl-fade")).toBe("24px");
    expect(decl(rules, ".cl-window", "--cl-tab-hover-max")).toBe("320px");
  });
});

describe("the panel filling the area", () => {
  const rules = parseCss(css);
  const tabsCss = parseCss(readFileSync(join(import.meta.dir, "../client/panel-tabs.css"), "utf8"));
  const decl = (all: typeof rules, selector: string, property: string) => all.find((r) => r.prelude === selector)?.declarations.find((d) => d.property === property)?.value;

  test("the panel spans the conversation's track and its own, and the conversation keeps its box and is only not drawn", () => {
    expect(decl(rules, ".cl-window[data-panel-full] .cl-window__panel", "grid-column")).toBe("2 / -1");
    expect(decl(rules, ".cl-window[data-panel-full] .cl-window__main", "grid-column")).toBe("2");
    const hide = rules.find((r) => r.prelude.includes(".cl-window[data-panel-full] .cl-window__main *"));
    expect(hide?.declarations.find((d) => d.property === "visibility")?.value).toBe("hidden !important");
    // Never `display: none`, which would let go of its scroll place.
    expect(rules.filter((r) => r.prelude.includes("[data-panel-full]")).flatMap((r) => r.declarations).map((d) => `${d.property}:${d.value}`)).not.toContain("display:none");
  });

  const BEHIND = ".cl-panel-tabs .cl-tab:not([data-compact], [data-active])";
  test("a tab behind the sticky controls is covered across its full height, including the raised close button", () => {
    expect(decl(tabsCss, ".cl-panel-tabs__end", "min-height")).toBe(decl(rules, ".cl-tab", "height"));
    for (const part of [".cl-panel-tabs__end", ".cl-panel-tabs__new-wrap"]) {
      expect(Number(decl(tabsCss, part, "z-index"))).toBeGreaterThan(Number(decl(tabsCss, `${BEHIND} .cl-tab__close`, "z-index")));
    }
  });
  test("a tab without a cross keeps its name as far from its end as its picture is from its start", () => {
    expect(decl(rules, ".cl-tab__main", "padding")).toBe("0 0 0 var(--moss-control-tab-padding)");
    expect(decl(rules, ".cl-tab__main:last-child", "padding-right")).toBe("var(--moss-control-tab-padding)");
  });
  test("a tab scrolled out at the row's start is covered over the row's side padding and no further, and takes no room for it", () => {
    const edge = (name: string) => decl(tabsCss, ".cl-panel-tabs::before", name);
    expect([edge("position"), edge("left"), edge("width"), edge("height")]).toEqual(["sticky", "calc(-1 * var(--moss-space-s))", "var(--moss-space-s)", "var(--moss-control-tab-height)"]);
    expect(decl(tabsCss, ".cl-panel-tabs", "padding")).toBe("0 var(--moss-space-s) 2px");
    expect(edge("margin")).toBe(`0 -${decl(tabsCss, ".cl-panel-tabs", "gap")} 0 calc(-1 * var(--moss-space-s))`);
    expect(Number(edge("z-index"))).toBeGreaterThan(Number(decl(tabsCss, `${BEHIND} .cl-tab__close`, "z-index")));
    expect(edge("pointer-events")).toBe("none");
  });
  test("a tab that goes on under + fades before it while the row can be scrolled on, and the last one beside + is whole", () => {
    const more = (name: string) => decl(tabsCss, ".cl-panel-tabs__new-wrap::before", name);
    expect([more("right"), more("opacity"), more("animation-timeline"), more("pointer-events")]).toEqual(["100%", "0", "scroll(nearest inline)", "none"]);
  });
  test("a panel tab is as wide as its name from 120 px: the one in front whole up to a hovered tab's width, another 134 at most; the session strip's are unchanged", () => {
    expect(decl(tabsCss, ".cl-panel-tabs .cl-tab:not([data-compact])", "flex")).toBe("0 1 auto");
    expect(decl(tabsCss, ".cl-panel-tabs .cl-tab:not([data-compact])", "max-width")).toBeUndefined();
    expect(decl(tabsCss, BEHIND, "max-width")).toBe("134px");
    // What stays over the row's end leaves no gap a passing tab shows through: + with the row's own gap after it, then the signs.
    expect([decl(tabsCss, ".cl-panel-tabs", "gap"), decl(tabsCss, ".cl-panel-tabs__new-wrap", "box-shadow"), decl(tabsCss, ".cl-panel-tabs__new-wrap", "border-radius")]).toEqual(["2px", "2px 0 0 var(--moss-color-surface)", undefined]);
    // The one in front never gives way: past its limit, or what the row can show beside the arrow, + and the signs, its name fades.
    const FRONT = ".cl-panel-tabs .cl-tab[data-active]:not([data-compact])";
    expect([decl(tabsCss, FRONT, "flex-shrink"), decl(tabsCss, FRONT, "max-width")]).toEqual(["0", "min(var(--cl-tab-hover-max), 100% - var(--cl-row-end, 0px) - var(--cl-row-list, 0px) - 36px)"]);
    expect([decl(rules, ".cl-tab", "min-width"), decl(rules, ".cl-window", "--cl-tab-hover-max")]).toEqual([`${TAB_READABLE}px`, `${TAB_WIDEST}px`]);
  });

  test("a panel tab behind gives a long name the hidden cross's room and a short one keeps it: the cross takes no width, comes over the name's end, and moves nothing", () => {
    // 20 wide and 6 after it, as the window's tabs have it: given back by the margin before it.
    expect([decl(rules, ".cl-tab__close", "width"), decl(rules, ".cl-window .cl-tab__close", "margin")]).toEqual(["20px", "0 6px 0 3px"]);
    expect([decl(tabsCss, `${BEHIND} .cl-tab__close`, "margin-left"), decl(tabsCss, `${BEHIND} .cl-tab__close`, "z-index")]).toEqual(["-26px", "1"]);
    // The room itself (10 + 19 = 3 + 20 + 6) is the first to give way.
    expect([decl(tabsCss, `${BEHIND} .cl-tab__main::after`, "flex"), decl(tabsCss, `${BEHIND} .cl-tab__main::after`, "margin-left"), decl(rules, ".cl-tab__main", "gap")]).toEqual(["0 1000 19px", "-6px", "6px"]);
    // The pointer and the keyboard change only what is painted.
    expect([...new Set(tabsCss.filter((r) => r.prelude.startsWith(BEHIND) && /:hover|:focus/.test(r.prelude)).flatMap((r) => r.declarations.map((d) => d.property)))].sort()).toEqual(["-webkit-mask-image", "mask-image"]);
    expect(tabsCss.filter((r) => r.prelude.startsWith(BEHIND) && r.prelude.includes(":hover")).map((r) => r.context.join())).toEqual(["@media (hover: hover)", "@media (hover: hover)"]);
  });

  test("the button sticks to the row's right end, so it is reachable however many tabs there are, and only the column has it", () => {
    expect(["position", "right", "margin-left"].map((p) => decl(tabsCss, ".cl-panel-tabs__end", p))).toEqual(["sticky", "0", "auto"]);
    // Its signs are as large and as far apart as the bar's, and both rows end alike: the panel's sign has one place in the window.
    expect(["width", "height"].map((p) => decl(tabsCss, ".cl-panel-tabs__expand", p))).toEqual(["width", "height"].map((p) => decl(rules, ".cl-panel-toggle", p)));
    expect(decl(tabsCss, ".cl-panel-tabs__end", "gap")).toBe(decl(rules, ".cl-panel-toggles", "gap"));
    expect(decl(tabsCss, ".cl-window__panel .cl-panel-tabs", "padding-right")).toBe(decl(rules, ".cl-window:not([data-panel]) .cl-window__bar", "padding-right"));
    expect(decl(tabsCss, '.cl-window:not([data-panel-mode="column"]) .cl-panel-tabs__expand', "display")).toBe("none");
  });
});

test("the window itself never scrolls: a focus past its edge can't push it up", () => {
  expect(parseCss(css).find((r) => r.prelude === ".cl-window")?.declarations.find((d) => d.property === "overflow")?.value).toBe("clip");
});

describe("the sidebar hidden", () => {
  const rules = parseCss(css);
  const decl = (selector: string, property: string) => rules.find((r) => r.prelude === selector)?.declarations.find((d) => d.property === property)?.value;

  test("the grid has no sidebar track, in the column and with a drawer, and the content takes the whole width", () => {
    expect(decl('.cl-window[data-sidebar="hidden"]', "grid-template-columns")).toBe("minmax(0, 1fr)");
    expect(decl('.cl-window[data-sidebar="hidden"][data-panel="open"][data-panel-mode="column"]', "grid-template-columns")).toBe("minmax(360px, 1fr) minmax(0, 1fr)");
    expect(decl('.cl-window[data-sidebar="hidden"][data-panel="open"]:not([data-panel-mode="column"])', "grid-template-columns")).toBe("minmax(0, 1fr)");
    expect(decl('.cl-window[data-sidebar="hidden"][data-panel-full] .cl-window__panel', "grid-column")).toBe("1 / -1");
  });

  test("a button's own class says its size: the window's rule for buttons has no weight", () => {
    expect(rules.filter((r) => /\.cl-window(\)|) button$/.test(r.prelude)).map((r) => r.prelude)).toEqual([":where(.cl-window) button"]);
  });

  test("a project's box stands 26 from the edges, its words 14 inside it, its day small between two waves", () => {
    const tab = '.cl-window__content .cl-agent-tab[data-place="main"] > .cl-bot-tab:has(.cl-project)';
    expect([decl(tab, "--cl-composer-edge"), decl(tab, "--cl-prose-edge")]).toEqual(["26px", "10px"]);
    expect([decl(".cl-opening .cl-opening__day", "font-size"), decl(".cl-opening__day > svg", "color")]).toEqual(["var(--moss-font-size-label)", "var(--moss-color-hairline)"]);
    // The waves take what room is left and ask for none: in a small window the welcome stays beside the panel.
    expect([decl(".cl-opening", "grid-template-columns"), decl(".cl-opening__day > svg", "width")]).toEqual(["minmax(0, 1fr)", "0"]);
  });

  test("a small sign keeps a line of 1.2 points whatever its size", () => {
    for (const [size, pen] of [["12", "2.4"], ["13", "2.2"], ["14", "2"]] as const) expect(decl(`.cl-window svg[data-moss-icon][width="${size}"] path`, "stroke-width")).toBe(pen);
  });

  test("a tab's cross, drawn 16, has a line of 1.2", () => {
    expect([decl(".cl-window .cl-tab__close > svg.cl-tab__icon", "width"), decl(".cl-window .cl-tab__close > svg.cl-tab__icon[width] path", "stroke-width")]).toEqual(["16px", "1.5"]);
  });

  test("the show button starts after the window's own controls, and the bar's content after it", () => {
    expect(decl(".cl-window__reveal", "left")).toBe("max(var(--moss-space-s), var(--cl-safe-left, 0px) + 4px)");
    expect(decl(".cl-window__reveal", "-webkit-app-region")).toBe("no-drag");
    expect(decl('.cl-window[data-sidebar="hidden"][data-reveal] .cl-window__bar', "padding-left")).toContain("var(--cl-safe-left, 0px)");
  });

  test("the mark is the text colour: a neutral dot, never a hue", () => {
    expect(decl(".cl-window__reveal-mark", "background")).toBe("var(--moss-color-text)");
  });
});

test("the side chat's stylesheet: every colour a token, nothing out of the flow, no name ends in three dots", () => {
  const beside = parseCss(readFileSync(join(import.meta.dir, "../client/beside.css"), "utf8"));
  const all = beside.flatMap((r) => r.declarations.map((d) => ({ on: r.prelude, ...d })));
  expect(all.filter((d) => COLOR_LITERAL.test(d.value.replace(/#7A7A7A|#000\b/g, ""))).map((d) => `${d.on}: ${d.value}`)).toEqual([]);
  expect(all.filter((d) => d.property === "position" || (d.property === "text-overflow" && d.value !== "clip"))).toEqual([]);
});

describe("what dims the whole window", () => {
  // The app's bell stands over the window's frame, where no ground in it reaches: whatever dims the window has to say so (`useDims`), or the bell stays bright.
  const root = join(import.meta.dir, "../../../../..");
  const read = (pattern: string) => [...new Bun.Glob(pattern).scanSync({ cwd: root })].filter((f) => !f.includes("node_modules")).map((f) => ({ f, text: readFileSync(join(root, f), "utf8") }));
  const sheets = [...read("plugins/moss/plugins/*/client/*.css"), ...read("packages/plugin-sdk/src/ui/**/*.css")];
  const parts = [...read("plugins/moss/plugins/*/client/*.tsx"), ...read("packages/plugin-sdk/src/ui/**/*.tsx")];
  const grounds = sheets.flatMap(({ text }) => [...text.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, , body]) => /background:\s*var\(--moss-plugin-moss-scrim\)/.test(body!) && /inset:\s*0\s*;/.test(body!)).map(([, selector]) => selector!.trim()));

  test("every such ground is known, and each part that draws one says so", () => {
    // Settings' own question lies in Settings, which dims the window already.
    const inSettings = "[data-code-settings] > .cl-settings__cards";
    expect(grounds.sort()).toEqual([".cl-confirm", ".cl-move", ".cl-over-ground", ".cl-window__dialog", ".cl-window__search", inSettings].sort());
    for (const ground of grounds.filter((g) => g !== inSettings)) {
      const draws = parts.filter(({ text }) => text.includes(`className="${ground.slice(1)}"`));
      expect([ground, draws.length > 0, draws.filter(({ text }) => !text.includes("useDims(")).map(({ f }) => f)]).toEqual([ground, true, []]);
    }
  });
});
