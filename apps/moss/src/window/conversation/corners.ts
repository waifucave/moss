// Apple's continuous corners on what has a message's corner in the conversation. A continuous corner of 24 begins 1.528 times as far along
// the edge as a round one and is as deep at its middle; where a side has no room for that it nears a round one, so a message of one line
// keeps its round ends. The style can't know a bubble's height, so this says for each how far its corner reaches and how square it is.
const WITH = ".bubble, .attachment, .ask, .basic-session, .basic-reply[data-part=choices], .reply-files__img, .basic-photos__open, .basic-map__view";
const RADIUS = 24, REACH = 1.528, DEPTH = 1 - Math.SQRT1_2;

/** How far the corner reaches along the edge, and the exponent CSS's `superellipse()` takes (1 is round). */
export function corner(width: number, height: number, radius = RADIUS): { reach: number; square: number } {
  const reach = Math.max(1, Math.min(radius * REACH, width / 2, height / 2));
  const depth = Math.min(DEPTH, (DEPTH * radius) / reach);
  return { reach, square: Math.max(1, Math.log2(Math.LN2 / -Math.log(1 - depth))) };
}

/** Follows every such piece in `root` as it comes and grows. Returns what stops it. */
export function followCorners(root: HTMLElement): () => void {
  if (typeof ResizeObserver !== "function" || typeof CSS === "undefined" || !CSS.supports("corner-shape", "superellipse(1.5)")) return () => undefined;
  const sizes = new ResizeObserver((all) => {
    for (const { target, borderBoxSize } of all) {
      const box = borderBoxSize[0];
      if (!(target instanceof HTMLElement) || box === undefined || box.blockSize === 0) continue;
      const { reach, square } = corner(box.inlineSize, box.blockSize), far = `${reach.toFixed(1)}px`, how = square.toFixed(2);
      if (target.style.getPropertyValue("--corner") !== far) target.style.setProperty("--corner", far);
      if (target.style.getPropertyValue("--square") !== how) target.style.setProperty("--square", how);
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
