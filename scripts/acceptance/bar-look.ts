// How a bar over the page must be drawn, by the app's own word. The app says when its windows are put together without graphics (`watchDrawing`,
// packages/app-release/src/gpu-guard.ts): there a wide blur lets a share of the sharp page through, so its bars are opaque meanwhile. MOSS's page carries that
// word as `data-opaque` on its root, MOSS Code's window on `.cl-window`. Each of the two has ONE right look, never either.

/** A bar as the page computes it, with the app's word, read in the same moment. */
export interface BarLook { /** the app says it draws without graphics */ plain: boolean; /** `backdrop-filter` */ filter: string; /** `background-color` */ ground: string }

/** Whether a computed colour covers what is under it: every notation but one with an alpha below 1 (`transparent` computes to `rgba(0, 0, 0, 0)`). */
export function covers(colour: string): boolean {
  const c = colour.trim();
  if (/^rgb\([^/]*\)$/.test(c)) return true;
  const alpha = /^rgba\(.*,\s*([\d.]+)\s*\)$/.exec(c)?.[1] ?? /^[a-z]+\(.*\/\s*([\d.]+)\s*\)$/.exec(c)?.[1];
  if (alpha !== undefined) return Number(alpha) >= 1;
  return /^(color|oklab|oklch|lab|lch)\([^/]+\)$/.test(c);
}

/** What is wrong with a soft edge (MOSS's conversation, at the window's top and foot), or undefined: with graphics it blurs, without them it has no filter.
 *  Whether letters can be read through it is measured on the picture, by the same limit both ways: it has no ground of its own to judge. */
export function edgeProblem(name: string, edge: Pick<BarLook, "plain" | "filter">): string | undefined {
  if (edge.plain) return edge.filter === "none" ? undefined : `${name} still has a filter, and the app says it draws without graphics (backdrop-filter: ${edge.filter})`;
  return /\bblur\(/.test(edge.filter) ? undefined : `${name} doesn't go soft, and the app says it draws with graphics (backdrop-filter: ${edge.filter})`;
}

/** What is wrong with a bar, or undefined: with graphics it must blur; without them it must have an opaque ground and no blur. */
export function barProblem(name: string, bar: BarLook): string | undefined {
  if (!bar.plain) return /\bblur\(/.test(bar.filter) ? undefined : `${name} isn't frosted, and the app says it draws with graphics (backdrop-filter: ${bar.filter})`;
  if (bar.filter !== "none") return `${name} still has a filter, and the app says it draws without graphics (backdrop-filter: ${bar.filter})`;
  return covers(bar.ground) ? undefined : `${name} lets the page through, and the app says it draws without graphics (ground: ${bar.ground})`;
}
