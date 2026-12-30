// Apple's continuous corners on what has a message's corner in the conversation. A continuous corner of 24 begins 1.528 times as far along
// the edge as a round one and is as deep at its middle; where a side has no room for that it nears a round one, so a message of one line
// keeps its round ends. The style can't know a bubble's height, so this says for each how far its corner reaches and how square it is.
const WITH = ".bubble, .attachment, .ask, .basic-session, .computer-card, .computer-card__view, .secret-card, .reply-files__img, .basic-photos__open, .basic-map__view";
const RADIUS = 24, REACH = 1.528, DEPTH = 1 - Math.SQRT1_2;

/** How far the corner reaches along the edge, and the exponent CSS's `superellipse()` takes (1 is round). */
export function corner(width: number, height: number, radius = RADIUS): { reach: number; square: number } {
  const reach = Math.max(1, Math.min(radius * REACH, width / 2, height / 2));
  const depth = Math.min(DEPTH, (DEPTH * radius) / reach);
  return { reach, square: Math.max(1, Math.log2(Math.LN2 / -Math.log(1 - depth))) };
}

/** One side of Apple's corner: how far it reaches, and its two handles, for the room that side has (half the bubble's). */
export function side(room: number, r: number): [reach: number, far: number, near: number] {
  const t = Math.min(1, Math.max(0, (room / r - 1) / 0.528665));
  return [Math.min(room, 1.528665 * r), (0.96 + 0.12849 * t) * r, (0.82 + 0.048407 * t) * r];
}
/** A message's outline just as the iPad and the iPhone draw it (SwiftUI's continuous rounded rectangle, read from its own path): on a message
 *  of one line a pill whose ends run smoothly into its straight sides. For `border-shape`; measures from each corner. */
export function outline(width: number, height: number, radius = RADIUS): string {
  const r = Math.min(radius, width / 2, height / 2), [ax, bx, cx] = side(width / 2, r), [ay, by, cy] = side(height / 2, r);
  const p = 0.07491 * r, q = 0.631494 * r, m = 0.16906 * r, n = 0.372824 * r;
  const at = (x: number, y: number, right: boolean, low: boolean): string => {
    const one = (d: number, end: boolean): string => (end ? `calc(100% - ${d.toFixed(2)}px)` : `${d.toFixed(2)}px`);
    return `${one(x, right)} ${one(y, low)}`;
  };
  // From a corner's vertical side to its horizontal one, and the other way round.
  const over = (R: boolean, L: boolean): string => `curve to ${at(p, q, R, L)} with ${at(0, by, R, L)} / ${at(0, cy, R, L)}, curve to ${at(q, p, R, L)} with ${at(m, n, R, L)} / ${at(n, m, R, L)}, curve to ${at(ax, 0, R, L)} with ${at(cx, 0, R, L)} / ${at(bx, 0, R, L)}`;
  const down = (R: boolean, L: boolean): string => `curve to ${at(q, p, R, L)} with ${at(bx, 0, R, L)} / ${at(cx, 0, R, L)}, curve to ${at(p, q, R, L)} with ${at(n, m, R, L)} / ${at(m, n, R, L)}, curve to ${at(0, ay, R, L)} with ${at(0, cy, R, L)} / ${at(0, by, R, L)}`;
  return `shape(from ${at(0, ay, false, false)}, ${over(false, false)}, line to ${at(ax, 0, true, false)}, ${down(true, false)}, line to ${at(0, ay, true, true)}, ${over(true, true)}, line to ${at(ax, 0, false, true)}, ${down(false, true)}, close)`;
}

/** Follows every such piece in `root` as it comes and grows. Returns what stops it. */
export function followCorners(root: HTMLElement): () => void {
  if (typeof ResizeObserver !== "function" || typeof CSS === "undefined" || !CSS.supports("corner-shape", "superellipse(1.5)")) return () => undefined;
  const draws = CSS.supports("border-shape", "shape(from 0px 0px, line to 1px 1px, close)");
  const sizes = new ResizeObserver((all) => {
    for (const { target, borderBoxSize } of all) {
      const box = borderBoxSize[0];
      if (!(target instanceof HTMLElement) || box === undefined || box.blockSize === 0) continue;
      const { reach, square } = corner(box.inlineSize, box.blockSize), far = `${reach.toFixed(1)}px`, how = square.toFixed(2);
      if (target.style.getPropertyValue("--corner") !== far) target.style.setProperty("--corner", far);
      if (target.style.getPropertyValue("--square") !== how) target.style.setProperty("--square", how);
      if (!draws || !target.matches(".bubble")) continue;
      const shape = outline(box.inlineSize, box.blockSize);
      if (target.style.getPropertyValue("--outline") !== shape) target.style.setProperty("--outline", shape);
    }
  });
  const each = (node: Node, act: (el: Element) => void): void => {
    if (!(node instanceof HTMLElement)) return;
    if (node.matches(WITH)) act(node);
    node.querySelectorAll(WITH).forEach(act);
  };
  const seen = new MutationObserver((all) => {
    for (const { addedNodes, removedNodes } of all) {
      removedNodes.forEach((n) => each(n, (el) => { if (!el.isConnected) sizes.unobserve(el); }));
      addedNodes.forEach((n) => each(n, (el) => sizes.observe(el, { box: "border-box" })));
    }
  });
  each(root, (el) => sizes.observe(el, { box: "border-box" }));
  seen.observe(root, { childList: true, subtree: true });
  return () => { seen.disconnect(); sizes.disconnect(); };
}
