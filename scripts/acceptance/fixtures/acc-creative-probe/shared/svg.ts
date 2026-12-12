// Counting what an SVG holds, for the round-trip fact: the elements by tag, the data-URI images, and what one list lost against another.
// Plain text scanning (no DOM): the same code runs in the panel's frame and in the step's tests.

const strip = (svg: string): string => svg.replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "").replace(/<\?[\s\S]*?\?>/g, "").replace(/<!DOCTYPE[^>]*>/gi, "");

/** The elements of `svg` by local tag name (a `svg:` prefix is dropped), in the order each first appears. */
export function tagCounts(svg: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of strip(svg).matchAll(/<([A-Za-z][\w.:-]*)(?=[\s/>])/g)) {
    const tag = m[1]!.replace(/^svg:/, "");
    out[tag] = (out[tag] ?? 0) + 1;
  }
  return out;
}

/** The images that carry their bytes in the file (an `href` or `xlink:href` of a `data:` URI), with the length of each URI. */
export function dataImages(svg: string): number[] {
  return [...strip(svg).matchAll(/<image\b[^>]*?\b(?:xlink:)?href\s*=\s*(["'])(data:[^"']*)\1/gi)].map((m) => m[2]!.length);
}

export interface TagDiff {
  /** Tags the first has and the second has none of. */
  lost: string[];
  /** Tags only the second has (the editor added them). */
  added: string[];
  /** Tags both have, with a different count: `tag before->after`. */
  changed: string[];
}

export function diffTags(before: Record<string, number>, after: Record<string, number>): TagDiff {
  const lost = Object.keys(before).filter((t) => !(t in after));
  const added = Object.keys(after).filter((t) => !(t in before));
  const changed = Object.keys(before).filter((t) => t in after && before[t] !== after[t]).map((t) => `${t} ${before[t]}->${after[t]}`);
  return { lost, added, changed };
}

export const showCounts = (c: Record<string, number>): string => Object.entries(c).map(([t, n]) => `${t}:${n}`).join(" ") || "none";
