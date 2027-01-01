// How messages move in a bot's conversation. A new one takes its place at the end and the bubbles above make room, each on a light
// spring: the nearest swings a little past its place, each one further away evenly less, and from `reach` on they only glide. No
// bubble is ever bent or stretched: it only moves. The thinking bubble becomes the message: the same bubble grows to its size while
// its words change. The phones hold the same rules (`MessageMotion.swift`, `MessageMotion.kt`).
//
// The page is laid out as it ends up, and each bubble is drawn on its way there by the browser's own animations: nothing of ours runs
// while they play, and nothing at all once they are done.

/** The owner's values, here only. */
export const MOTION = { strength: 0.7, bounce: 0.3, reach: 20, speed: 1.1 } as const;

/** How fully a bubble swings, by how many stand between it and the new message: 1 for the nearest, nothing from `reach` on. */
export const near = (between: number): number => Math.max(0, 1 - between / MOTION.reach);

/** The damping that makes a bubble swing past its place `near` times as far as the nearest one does. */
export function damping(near: number): number {
  const z = 1 - MOTION.bounce;
  const full = z >= 1 ? 0 : Math.exp((-Math.PI * z) / Math.sqrt(1 - z * z)) * near;
  return full <= 1e-4 ? 1 : -Math.log(full) / Math.hypot(Math.PI, Math.log(full));
}

/** A spring from 1 to its place, `t` seconds after it was let go. */
export function springAt(t: number, near: number): number {
  const w = 19 * MOTION.speed * (1 - 0.3 * MOTION.strength * near), z = damping(near);
  if (z >= 1) return Math.exp(-w * t) * (1 + w * t);
  const wd = w * Math.sqrt(1 - z * z);
  return Math.exp(-z * w * t) * (Math.cos(wd * t) + ((z * w) / wd) * Math.sin(wd * t));
}

const FRAME = 1 / 60;
const springs = new Map<number, { duration: number; easing: string }>();
/** The same spring as an animation's timing. */
export function spring(near: number): { duration: number; easing: string } {
  let s = springs.get(near);
  if (s === undefined) {
    let end = 0;
    for (let t = 0; t < 2; t += FRAME) if (Math.abs(springAt(t, near)) > 0.002) end = t;
    const steps = Math.ceil(end / FRAME) + 1, at: string[] = [];
    for (let i = 0; i < steps; i++) at.push((1 - springAt(i * FRAME, near)).toFixed(4));
    s = { duration: steps * FRAME * 1000, easing: `linear(${at.join(", ")}, 1)` };
    springs.set(near, s);
  }
  return s;
}

const SMALLER = 1 - 0.2 * MOTION.strength, LOWER = 10, SHOWS = 140, LEAVES = 90;
const CHANGE = 340 / MOTION.speed, OLD_WORDS = 110 / MOTION.speed, NEW_WORDS = 300 / MOTION.speed;
const CHANGES = `cubic-bezier(.3, ${1 + MOTION.bounce * 0.5}, .45, 1)`;
/** Only what is on the screen moves, and this much over it (px). */
const MARGIN = 80;

interface Size { w: number; h: number }
/** The conversation as it was drawn before a change. */
export interface Shot {
  /** What stood last: the thinking bubble, or the bot's sign while it waits. */
  last: Element | null;
  tops: Map<Element, Map<number, number>>;
  line?: { bubble: HTMLElement; step: string; words: string; size: Size; bottom: number };
}

/** A line of the conversation, or one bubble or component of a bot's message; what only goes with the one before it (a time) counts for none. */
interface Unit { el: HTMLElement; counts: boolean; row: Element; n: number }
/** Where it stood before. By its row and its place in it: a component is built anew when its message grows, and is still the same one. */
const topBefore = (before: Shot | undefined, u: Unit): number | undefined => before?.tops.get(u.row)?.get(u.n);

/** The rows from the end up; those of a block stand in it. */
function* rowsUp(scroller: HTMLElement): Generator<Element> {
  for (let el = scroller.lastElementChild; el !== null; el = el.previousElementSibling) {
    if (!el.hasAttribute("data-rows")) yield el;
    else for (let row = el.lastElementChild; row !== null; row = row.previousElementSibling) yield row;
  }
}

/** From the end up, as far as something is in sight, or was in `before`. */
function units(scroller: HTMLElement, before?: Shot): Unit[] {
  const out: Unit[] = [];
  let bottom = Infinity;
  for (const row of rowsUp(scroller)) {
    if (bottom < -MARGIN) break;
    const parts = (row.classList.contains("bubble-row--bot") ? [...row.children] : [row]) as HTMLElement[];
    const isTime = (el: Element): boolean => el.classList.contains("bubble__time");
    let n = parts.filter((el) => !isTime(el)).length;
    for (const el of parts.reverse()) {
      const counts = !isTime(el);
      if (counts) n--;
      if (el.offsetHeight === 0) continue;
      const u = { el, counts, row, n: counts ? n : -1 };
      out.push(u);
      bottom = Math.max(topOf(el, scroller), topBefore(before, u) ?? -Infinity) + el.offsetHeight;
    }
  }
  return out;
}

const fromTop = (el: HTMLElement): number => { let y = 0; for (let e: HTMLElement | null = el; e; e = e.offsetParent as HTMLElement | null) y += e.offsetTop; return y; };
/** Where an element stands on the screen, whatever it is drawn as on its way there. */
const topOf = (el: HTMLElement, scroller: HTMLElement): number => fromTop(el) - fromTop(scroller) - scroller.scrollTop;

/** How large a bubble is drawn: mid-way when its size is changing, or as wide as the letters written in it. */
function sizeOf(el: HTMLElement): Size {
  const [top, right] = el.hasAttribute("data-becomes") || el.hasAttribute("data-written") ? (/inset\(([^)]*?)(?: round|\))/.exec(getComputedStyle(el).clipPath)?.[1] ?? "0px 0px").split(/\s+/).map(parseFloat) : [0, 0];
  return { w: el.offsetWidth - (right ?? top ?? 0), h: el.offsetHeight - (top ?? 0) };
}

/** The thinking bubble that becomes the next message: not one that stays, with a screen in it. */
const lineOf = (scroller: HTMLElement): HTMLElement | null => scroller.querySelector<HTMLElement>(":scope > [data-status-line]:not([data-stays]) > .bubble");

/** What stands last in the chat of what the bot does: its thinking bubble, or its sign while it waits for an answer. */
const lastOf = (scroller: HTMLElement): Element | null => scroller.querySelector(":scope > [data-status-line]")?.firstElementChild ?? null;

/** The step a thinking bubble says. */
const stepOf = (line: HTMLElement): string => line.querySelector("[data-step]")?.textContent ?? "";

export function shoot(scroller: HTMLElement): Shot {
  const line = lineOf(scroller), tops: Shot["tops"] = new Map();
  for (const { el, row, n } of units(scroller)) {
    if (!tops.has(row)) tops.set(row, new Map());
    tops.get(row)!.set(n, topOf(el, scroller));
  }
  return {
    tops, last: lastOf(scroller),
    ...(line !== null ? { line: { bubble: line, step: stepOf(line), words: stepOf(line), size: sizeOf(line), bottom: topOf(line, scroller) + line.offsetHeight } } : {}),
  };
}

/** Whether what the thinking bubble says, or whether it is there, changed since. */
export const lineChanged = (scroller: HTMLElement, before: Shot): boolean => {
  const line = lineOf(scroller);
  return lastOf(scroller) !== before.last || line !== (before.line?.bubble ?? null) || line !== null && stepOf(line) !== before.line!.step;
};

const push = (el: HTMLElement, x: number, y: number, near: number): void => {
  if (Math.abs(x) + Math.abs(y) >= 1) el.animate([{ translate: `${x}px ${y}px` }, { translate: "0px 0px" }], { ...spring(near), composite: "add" });
};

/** A bubble that comes by itself, with the same light push. */
function arrive(el: HTMLElement, side: "left" | "right"): void {
  el.style.transformOrigin = `bottom ${side}`;
  el.animate([{ scale: SMALLER }, { scale: 1 }], spring(1));
  push(el, 0, LOWER, 1);
  el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: SHOWS, easing: "ease-out" });
}

/** The person's message comes out of the text field into its place. */
function leave(row: HTMLElement, field: DOMRect): void {
  const at = (row.querySelector(".bubble") ?? row).getBoundingClientRect();
  push(row, field.left - at.left, field.top - at.top, 1);
  row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: LEAVES, easing: "ease-out" });
}

/** The same bubble goes from the size it had to the one it has now: the old words fade in it, the new ones come in, always inside it. */
function become(el: HTMLElement, from: Size, was: string): void {
  const w = el.offsetWidth, h = el.offsetHeight, round = getComputedStyle(el).borderRadius || "18px";
  for (const a of el.getAnimations({ subtree: true })) if (a.id === "becomes") a.cancel();
  // The ground is as large as it gets on the way; what is seen of it is the clip's.
  el.style.setProperty("--ground-w", `${Math.max(w, from.w) + 12}px`);
  el.style.setProperty("--ground-h", `${Math.max(h, from.h) + 12}px`);
  el.dataset.was = was;
  el.dataset.becomes = "";
  const id = "becomes";
  const grow = el.animate([{ clipPath: `inset(${h - from.h}px ${w - from.w}px 0px 0px round ${round})` }, { clipPath: `inset(0px 0px 0px 0px round ${round})` }], { duration: CHANGE, easing: CHANGES, id });
  el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: OLD_WORDS, fill: "forwards", pseudoElement: "::after", id });
  for (const child of el.children) child.animate([{ opacity: 0 }, { opacity: 0, offset: 0.3 }, { opacity: 1 }], { duration: NEW_WORDS, id });
  void grow.finished.then(() => settle(el), () => undefined);
}

/** A component follows the thinking bubble: the bubble goes where it stood while the component comes. */
function giveWay(el: HTMLElement, from: Size, was: string): void {
  el.style.setProperty("--ground-w", `${from.w}px`);
  el.style.setProperty("--ground-h", `${from.h}px`);
  el.dataset.was = was;
  el.dataset.gives = "";
  const o = { duration: OLD_WORDS, fill: "forwards" } as const;
  el.animate([{ opacity: 1 }, { opacity: 0 }], { ...o, pseudoElement: "::before" });
  void el.animate([{ opacity: 1 }, { opacity: 0 }], { ...o, pseudoElement: "::after" }).finished.then(() => settle(el), () => undefined);
}

function settle(el: HTMLElement): void {
  for (const a of el.getAnimations({ subtree: true })) if (a.effect instanceof KeyframeEffect && a.effect.pseudoElement !== null) a.cancel();
  delete el.dataset.becomes; delete el.dataset.gives; delete el.dataset.was;
}

/** The conversation stands as it ends up: each bubble is drawn from where it was. `field`: where the text field is, for a message sent from it. */
export function play(scroller: HTMLElement, before: Shot, field?: DOMRect): void {
  const now = units(scroller, before), line = lineOf(scroller);
  const isNew = (u: Unit): boolean => topBefore(before, u) === undefined;
  // The thinking bubble that was there is the first message that came after it. (The line over a message that says what it answers isn't the message.)
  const taken = before.line !== undefined && line === null ? now.findLast((u) => isNew(u) && u.counts && !u.el.classList.contains("said-quote") && u.el.closest("[data-live]")?.classList.contains("bubble-row--bot")) : undefined;
  // Everything is read before anything moves: a read after a write lays the whole conversation out again.
  const tops = new Map(now.map((u) => [u, topOf(u.el, scroller)])), high = taken?.el.offsetHeight ?? 0;
  let between = 0;
  for (const u of now) {
    const { el, counts } = u, was = topBefore(before, u);
    if (was !== undefined) {
      push(el, 0, was - tops.get(u)!, near(Math.max(0, counts ? between++ : between - 1)));
      continue;
    }
    if (!counts) continue;
    const row = el.closest<HTMLElement>("[data-live]");
    if (u === taken) {
      const from = before.line!;
      push(el, 0, from.bottom - tops.get(u)! - high, 1);
      if (el.matches('.bubble')) become(el, from.size, from.words);
      else { arrive(el, "left"); giveWay(el, from.size, from.words); }
    } else if (taken !== undefined && u.row === taken.row && el.classList.contains("said-quote")) {
      // It comes up from behind the bubble, with what stands over it.
      push(el, 0, before.line!.bottom - before.line!.size.h - tops.get(u)!, 1);
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: NEW_WORDS, easing: "ease-out" });
    } else if (row?.hasAttribute("data-sent") && field !== undefined) leave(el, field);
    else if (row !== null) arrive(el, row.classList.contains("bubble-row--user") ? "right" : "left");
    else if (line !== null && el.contains(line)) arrive(el, "left");
  }
}
