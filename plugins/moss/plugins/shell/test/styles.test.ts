import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cssVariable, TOKENS } from "../client/tokens";
import { COLOR_LITERAL, frameUnsafeRules, parseCss, positionedRules } from "./css";

const css = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");

/** Leaves that may move or fade: they never hold a sealed frame. The title bar blurs what scrolls under
 *  it, and holds only the title and the panel toggles. */
const LEAVES: string[] = [".cl-window-icon", ".cl-window__bar", ".cl-skin-paint__layer", ".cl-skin-paint__layer[data-out]"];

/** Out of the flow, inside the window:
 *  - the title bar, over the conversation's top: a pending card always scrolls fully below it (the
 *    conversation's `scroll-margin-top`, and its sticky pending cards);
 *  - the dialog layer, which the frame never shows while any card it will draw waits. */
const POSITIONED: string[] = [
  ".cl-window__bar", ".cl-window__dialog", ".cl-skin-paint", ".cl-skin-paint__layer",
  // A bot's shape (SHELL_SHAPE): the shell's own panel lifted over the page (shell over frames, never a frame over the shell),
  // and the no-bar fallback (a place to drag, the sidebar's button), all inside the window.
  ".cl-window[data-panel-over] .cl-window__panel", ".cl-chrome-drag--fallback", ".cl-chrome-fallback",
  // The menus of the panels plugins add (`OwnPanelToggles`): a plugin's own, and "Other panels" for the plugins past the bar's room; each opens under its button.
  ".cl-panel-toggles__menu",
  // A session tab's top corner (the `session.corner` spot, spec revision 20): small controls over the tab's own top right, inside the tab.
  ".cl-agent-tab__corner",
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

  test("animations stop for reduced motion", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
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
    expect(decl(".cl-window[data-translucent] .cl-window__sidebar", "background")).toBe("var(--moss-plugin-moss-sidebar-tint)");
  });

  test("a page that fills the bar (page.bar) runs up under it, unless it stopped: the shell's own page then starts below the bar", () => {
    expect(decl(".cl-window[data-under-bar] .cl-window__content", "padding-top")).toBe("0");
    expect(decl(".cl-window[data-under-bar] .cl-window__content:has([data-start-stopped])", "padding-top")).toBe("var(--moss-plugin-moss-bar-height)");
    expect(decl(".cl-window__page-bar + .cl-window__note", "flex")).toBe("0 1 auto");
  });

  test("the bar is translucent and blurs what passes under it; the bot tab tells the conversation its height", () => {
    expect(decl(".cl-window__bar", "background")).toBe("var(--moss-plugin-moss-bar-tint)");
    expect(decl(".cl-window__bar", "backdrop-filter")).toContain("var(--moss-plugin-moss-bar-blur)");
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
    expect(decl('.cl-window[data-side="open"] .cl-window__content', "--cl-axis-shift")).toBe("clamp(0px, 100cqi - 293px - 768px - 2 * var(--moss-space-xl), 293px)");
    expect(decl(".cl-window__side", "width")).toBe("293px");
    expect(decl(".cl-bot-tab__composer", "padding-left")).toBe("var(--cl-axis-shift, 0px)");
    // Where the column gives way, so does the shift.
    const narrow = parseCss(css).find((r) => r.prelude === '.cl-window[data-side="open"] .cl-window__content' && r.context.some((c) => c.includes("max-width: 720px")));
    expect(narrow?.declarations).toEqual([{ property: "--cl-axis-shift", value: "0px" }]);
  });
});

describe("the title bar's title keeps its place", () => {
  const rules = parseCss(css);
  const decl = (selector: string, property: string) =>
    rules.find((r) => r.context.length === 0 && r.prelude.split(",").map((p) => p.trim()).includes(selector))?.declarations.find((d) => d.property === property)?.value;
  const inBar = ".cl-window__toggles:has(> .cl-agent-tab__status)";

  test("the title may shrink and is cut with an ellipsis; the state line shrinks far faster, so the agent and computer part goes first", () => {
    expect(decl(".cl-window__title", "flex")).toBe("0 1 auto");
    expect(decl(".cl-window__title-text", "text-overflow")).toBe("ellipsis");
    expect(decl(`${inBar} > .cl-agent-tab__status`, "flex")).toBe("0 100 auto");
    expect(decl(".cl-agent-tab__where", "text-overflow")).toBe("ellipsis");
    expect(decl(".cl-agent-tab__where", "white-space")).toBe("nowrap");
  });

  test("in a narrow bar (a side panel open) the title keeps about 12 characters and the state drops its agent and computer line", () => {
    const narrow = (selector: string, property: string) =>
      rules.find((r) => r.context.some((c) => c.startsWith("@container") && c.includes("max-width: 640px")) && r.prelude.split(",").map((x) => x.trim()).includes(selector))?.declarations.find((d) => d.property === property)?.value;
    expect(narrow(".cl-window__bar .cl-window__title", "min-width")).toBe("calc(12ch + 14px)");
    // The state keeps a floor (about 6em), so the title's 12 characters never take all of it.
    expect(narrow(`${inBar} > .cl-agent-tab__status:has(.cl-agent-tab__where)`, "min-width")).toBe("6em");
    expect(narrow(".cl-window__toggles > .cl-agent-tab__status .cl-agent-tab__where", "display")).toBe("none");
    expect(narrow(".cl-window__toggles > .cl-agent-tab__status .cl-agent-tab__state", "text-overflow")).toBe("ellipsis");
  });

  test("the state and its dot keep their size, and the panel toggles never shrink", () => {
    expect(decl(".cl-agent-tab__state", "flex")).toBe("none");
    expect(decl(".cl-agent-tab__state", "white-space")).toBe("nowrap");
    expect(decl(".cl-agent-tab__dot", "flex")).toBe("none");
    expect(decl(`${inBar} > .cl-panel-toggles`, "flex")).toBe("none");
    expect(decl(inBar, "display")).toBe("contents");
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
