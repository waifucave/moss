import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cssVariable, TOKENS } from "../client/tokens";
import { COLOR_LITERAL, frameUnsafeRules, parseCss, positionedRules } from "./css";

const css = ["styles.css", "new-session.css", "projects.css", "routines.css"].map((f) => readFileSync(join(import.meta.dir, "../client", f), "utf8")).join("\n");
const rules = parseCss(css);

/** What may move, fade, blur or transform. The canvas holds no sealed frame anywhere (no card, no `Card*` element:
 *  approvals stay in the session's tab), so these are listed to say what each one is, not to fence a frame. */
const LEAVES = [
  // The fade (docs/brand.md): a mask over a text's end, on the text itself, which holds nothing.
  ".cv-summary", ".cv-title", ".cv-meta", ".cv-status__text", ".cv-last", ".cv-step__value",
  ".cv-ring::before", // the light round a running block (rotates)
  ".cl-voice-talk__status", ".cl-voice-talk__note", // the microphone's short line on the new session page, a text's end too
  ".cv-dot", // the status dot (breathes while waiting)
  ".cv-card", // an ended block, dimmed
  ".cv-ring[data-handover]::before", // the running light taking over from an arriving message (appears at its point)
  ".cv-mlight--glow", // a message's light's blurred glow
  ".cv-msg__timer", // the unseen timer that ends a message
  ".cv-react__from", ".cv-react__to", // a block's ring swelling as a message leaves or lands (fades)
  ".cv-dotflash", // a point the light passes through
  ".cv-part", // reduced motion: the line highlighted
  ".cv-port", // a point showing as the cursor comes near
  ".cv-send", // disabled
  ".cv-start__word", // a choice's name on the new session page (the fade)
  ".cv-routine__said", // what a run said at its end, on its row
  ".cv-projects__name", ".cv-projects__goal", // a project's name and goal on its card (the fade)
  ".cv-chip", // an agent this computer lacks
  ".cv-create", // disabled
];

/** Everything out of the flow, each named. Those that reach outside a block (its points, its ring, the 30px "near"
 *  area) are all inside `.cv-world`, which `.cv-viewport` clips: nothing reaches outside the part. */
const POSITIONED = [
  ".cv-viewport", ".cv-world", ".cv-lines,\n.cv-over", ".cv-node", ".cv-node::before", ".cv-ring", ".cv-ring::before", ".cv-march", ".cv-react", ".cv-react__from,\n.cv-react__to",
  ".cv-port", ".cv-panel", ".cv-empty",
  // A menu of the new session page: over that page only, which holds no sealed frame and scrolls what doesn't fit.
  ".cv-start__menu",
];
const INSIDE_THE_WORLD = new Set([".cv-node::before", ".cv-ring", ".cv-ring::before", ".cv-react", ".cv-react__from,\n.cv-react__to"]);

describe("the canvas stylesheet", () => {
  test("uses exactly the tokens tokens.ts names", () => {
    const used = new Set([...css.matchAll(/var\((--moss-[a-z0-9_-]+)/g)].map((m) => m[1]));
    const listed = new Set(TOKENS.map(cssVariable));
    expect([...used].filter((v) => !listed.has(v!))).toEqual([]);
    expect([...listed].filter((v) => !used.has(v))).toEqual([]);
  });

  test("holds no colour literals: every colour is a token, or the agent's own (`--brand`, data)", () => {
    const offenders = rules.flatMap((rule) => rule.declarations.filter((d) => COLOR_LITERAL.test(d.value)).map((d) => `${rule.prelude} { ${d.property}: ${d.value} }`));
    expect(offenders).toEqual([]);
  });

  test("only the listed leaves move, fade, blur or transform", () => {
    expect(frameUnsafeRules(css, LEAVES)).toEqual([]);
  });

  test("positions only its listed elements; what reaches past a block stays inside the clipped viewport", () => {
    const positioned = positionedRules(css);
    expect(positioned.map((p) => p.selector).sort()).toEqual([...POSITIONED].sort());
    expect(positioned.filter((p) => p.escapes && !INSIDE_THE_WORLD.has(p.selector) && p.selector !== ".cv-start__menu").map((p) => p.selector)).toEqual([]);
    const viewport = rules.find((r) => r.prelude === ".cv-viewport")!;
    // `clip`: a `hidden` box the browser still scrolls to what gets the focus, behind the canvas's back.
    expect(viewport.declarations).toContainEqual({ property: "overflow", value: "clip" });
    // The points sit at -6px through calc(), which the escape check doesn't read: they are inside the world too.
    expect(rules.filter((r) => r.prelude.startsWith(".cv-port[data-port")).length).toBe(4);
  });

  test("the new session page: buttons 8 in from the box's edge, words 16, a choice's arrow of 16 quiet, and a project's state in small words", () => {
    const of = (prelude: string, property: string) => rules.find((r) => r.context.length === 0 && r.prelude === prelude && r.declarations.some((d) => d.property === property))?.declarations.find((d) => d.property === property)?.value;
    expect([of(".cv-start__box", "padding"), of(".cv-start__field", "padding"), of(".cv-start__field", "min-height"), of(".cv-start__under", "margin-top")]).toEqual(["7px", "3px 8px 0", "53px", "8px"]);
    expect([of('.cv-start__pill > svg[data-moss-icon^="chevron"]', "width"), of('.cv-start__pill > svg[data-moss-icon^="chevron"]', "color")]).toEqual(["16px", "var(--moss-color-text-muted)"]);
    expect([of(".cv-projects__open", "font-size"), of(".cv-projects__state", "font-size")]).toEqual(["var(--moss-font-size-control)", "var(--moss-font-size-label)"]);
  });

  test("a new project's window: its labels 14, what is optional 13, its box's names 15, its buttons 10 beside their words", () => {
    const of = (prelude: string, property: string) => rules.filter((r) => r.context.length === 0 && r.prelude === prelude).flatMap((r) => r.declarations).filter((d) => d.property === property).pop()?.value;
    expect([of(".cv-project__label", "font-size"), of(".cv-project__label small,\n.cv-project__suggested", "font-size"), of(".cv-project__context :is(.cv-start__pill, .cv-project__offer, .cv-project__folder)", "font-size")]).toEqual(["var(--moss-font-size-control)", "var(--moss-font-size-label)", "var(--moss-font-size-body)"]);
    expect([of(".cv-project__button", "padding"), of(".cv-project__button", "height"), of(".cv-project__context", "border-radius")]).toEqual(["0 10px", "28px", "11px"]);
  });

  test("the room a block feels the cursor in lies under every block's card, so a press on a block close to another is that block's own", () => {
    const of = (prelude: string, property: string) => rules.find((r) => r.context.length === 0 && r.prelude === prelude)?.declarations.find((d) => d.property === property)?.value;
    // A block is no layer of its own: its card is one, above the "near" area of any other.
    for (const node of [".cv-node", ".cv-node[data-open]", ".cv-node[data-dragging]"]) expect([node, of(node, "z-index")]).toEqual([node, undefined]);
    expect(of(".cv-node::before", "z-index")).toBe("0");
    expect(of(".cv-card", "z-index")).toBe("var(--cv-z)");
    for (const node of [".cv-node", ".cv-node[data-open]", ".cv-node[data-dragging]"]) expect(Number(of(node, "--cv-z"))).toBeGreaterThan(0);
  });

  test("a text that does not fit fades, never an ellipsis", () => {
    expect(rules.filter((r) => r.declarations.some((d) => d.value.includes("ellipsis"))).map((r) => r.prelude)).toEqual([]);
    for (const sel of [".cv-summary", ".cv-title", ".cv-meta", ".cv-status__text", ".cv-last", ".cv-step__value"]) {
      const r = rules.find((x) => x.context.length === 0 && x.prelude.split(",").map((p) => p.trim()).includes(sel))!;
      expect([sel, r.declarations.find((d) => d.property === "animation-timeline")?.value]).toEqual([sel, "scroll(self inline)"]);
    }
  });

  test("animations run only on a running or waiting block and on a wave: a still canvas animates nothing", () => {
    // The fade (docs/brand.md) is not motion: it follows a text's own overflow (its scroll timeline), so it is left out here.
    const animated = rules.filter((r) => r.context.length === 0 && r.declarations.some((d) => d.property === "animation" && d.value !== "none" && d.value !== "cl-fade-end linear both")).map((r) => r.prelude);
    expect(animated.sort()).toEqual([
      ".cv-dotflash", ".cv-march__rect", ".cv-node[data-motion=\"running\"] .cv-dot", ".cv-node[data-motion=\"waiting\"] .cv-dot", ".cv-ring::before", ".cv-ring[data-handover]::before",
      // A message, only while one crosses (Canvas.tsx draws it then): its light, the timer, the blocks' reactions.
      ".cv-mlight", ".cv-msg__timer", ".cv-react__from,\n.cv-react__to",
      // What crossed while the canvas was away: one quiet highlight as it opens, then still.
      ".cv-line[data-away]",
    ].sort());
    // The ring and the dashes exist only while their block runs or waits (Block.tsx draws them then), and a wave or a
    // hit only while a message crosses: so nothing here can run on a still canvas.
  });

  test("the running light turns with a transform (the compositor's), never by repainting a gradient's angle", () => {
    const spin = rules.filter((r) => r.context.some((c) => c.startsWith("@keyframes cv-spin")));
    expect(spin.flatMap((r) => r.declarations.map((d) => d.property))).toEqual(["transform", "transform"]);
    expect(css).not.toContain("@property");
  });

  test("reduced motion: the ring's light stands on its side, never the whole frame of a block that needs the person, the dashes and dots still, a wave a brief highlight", () => {
    const reduced = rules.filter((r) => r.context.includes("@media (prefers-reduced-motion: reduce)"));
    const decl = (prelude: string) => reduced.find((r) => r.prelude === prelude)?.declarations ?? [];
    expect(decl(".cv-ring::before")).toContainEqual({ property: "animation", value: "none" });
    expect(decl(".cv-ring::before").map((d) => d.property)).toEqual(["animation"]);
    expect(decl(".cv-node[data-motion=\"running\"] .cv-dot,\n  .cv-node[data-motion=\"waiting\"] .cv-dot,\n  .cv-march__rect")).toContainEqual({ property: "animation", value: "none" });
    // A message: each stretch in turn (its own delay), a brief highlight, no travel.
    expect(decl(".cv-mlight")).toContainEqual({ property: "display", value: "none" });
    expect(decl(".cv-part")).toContainEqual({ property: "animation", value: "cv-flash calc(0.6s * var(--cv-slow, 1)) ease-out calc(var(--delay) * var(--cv-slow, 1)) both" });
    expect(decl(".cv-dotflash")).toContainEqual({ property: "animation", value: "cv-flash calc(0.6s * var(--cv-slow, 1)) ease-out calc(var(--delay) * var(--cv-slow, 1)) both" });
  });

  test("never toward grey: every colour mix is toward transparent (clearer), none toward a neutral", () => {
    const all = css.match(/color-mix\(/g)?.length ?? 0;
    const clear = css.match(/color-mix\(in srgb, var\(--[a-z0-9-]+\) \d+%, transparent\)/g)?.length ?? 0;
    expect(all).toBeGreaterThan(0);
    expect(clear).toBe(all);
  });

  test("in a small window the choices under a new session's box stand closer, so their words stay whole", () => {
    const small = parseCss(css).filter((r) => r.context.some((c) => c.startsWith("@container") && c.includes("max-width: 580px")));
    const of = (prelude: string) => small.find((r) => r.prelude === prelude)?.declarations.map((d) => `${d.property}: ${d.value}`);
    expect(of(".cv-start__under .cv-start__pill")).toEqual(["gap: 4px", "padding: 0 6px"]);
    expect(of('.cv-start__under .cv-start__pill > svg[data-moss-icon^="chevron"][width]')).toEqual(["margin-left: 0"]);
  });

  test("a hidden window pauses every animation", () => {
    const paused = rules.find((r) => r.declarations.some((d) => d.property === "animation-play-state" && d.value === "paused"))!;
    const selectors = paused.prelude.split(",").map((s) => s.trim());
    for (const animated of [".cv-ring::before", ".cv-dot", ".cv-march__rect", ".cv-mlight", ".cv-dotflash", ".cv-part", ".cv-msg__timer", ".cv-react__from", ".cv-react__to"]) expect(selectors).toContain(`.cv[data-hidden] ${animated}`);
  });
});
