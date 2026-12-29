// What a watched page says, and whether it says something else now. Pure: text in, text out.
//
// A page is its visible words, line by line, without addresses, pictures, menus and footers; so a new layout or a new link is no change. A part is found by words
// that stand on the page. In a whole page the lines that change by themselves (a counter, an advert) are told apart by where they stand: after which line that stays.

/** The most of a part, and of a page, that is kept and compared. */
export const PART_MAX = 2_000;
export const PAGE_MAX = 60_000;
/** How many lines words that are no heading stand for: their own and the next four. */
export const PART_LINES = 5;
/** In how many looks in a row a place has to change before its changes are noise. */
export const NOISE_LOOKS = 3;

const NOT_THE_PAGE = ["nav", "footer", "aside"] as const;
/** The page without its menus, footers and margins. */
export function withoutMenus(html: string): string {
  let out = html;
  for (const tag of NOT_THE_PAGE) {
    const lower = out.toLowerCase(), open = `<${tag}`, close = `</${tag}`;
    let kept = "", at = 0;
    for (;;) {
      const from = lower.indexOf(open, at);
      if (from < 0 || !/[\s>/]/.test(lower[from + open.length] ?? "")) { if (from < 0) break; kept += out.slice(at, from + open.length); at = from + open.length; continue; }
      const end = lower.indexOf(close, from), after = end < 0 ? -1 : lower.indexOf(">", end);
      if (after < 0) break;
      kept += out.slice(at, from);
      at = after + 1;
    }
    out = kept + out.slice(at);
  }
  return out;
}

/** A page's lines, from its markdown: headings keep their `#`. */
export function linesOf(markdown: string): string[] {
  const lines: string[] = [];
  let size = 0;
  // (The two largest headings come with a line of `=` or `-` under them.)
  for (const raw of markdown.replace(/^(?![#=-])(\S.*)\n(=|-)\2*$/gm, (_all, words: string, under: string) => `${under === "=" ? "#" : "##"} ${words}`).split("\n")) {
    const line = raw.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`|]+/g, " ").replace(/\s+/g, " ").trim();
    if (!/[\p{L}\p{N}]/u.test(line)) continue;
    if (size + line.length > PAGE_MAX) break;
    size += line.length + 1;
    lines.push(line);
  }
  return lines;
}

const level = (line: string): number => /^(#{1,6}) /.exec(line)?.[1]!.length ?? 0;
const flat = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

/** The part these words stand for, or undefined where they aren't on the page. A heading with them comes before any other line. */
export function partOf(lines: readonly string[], words: string): string | undefined {
  const w = flat(words), has = (l: string) => flat(l).includes(w);
  let from = lines.findIndex((l) => level(l) > 0 && has(l));
  if (from < 0) from = lines.findIndex(has);
  if (from < 0) return undefined;
  const h = level(lines[from]!), out: string[] = [];
  for (let i = from; i < lines.length; i++) {
    const n = level(lines[i]!);
    if (i > from && (h > 0 ? n > 0 && n <= h : n > 0 || i - from >= PART_LINES)) break;
    out.push(lines[i]!);
  }
  const text = out.join("\n");
  return excerpt(text, PART_MAX);
}

/** A page change reaches a model as plain text. Keep the count in the same budget. */
export function excerpt(text: string, max: number): string {
  if (text.length <= max) return text;
  const start = text.slice(0, max - ` [${text.length} characters omitted]`.length).replace(/[\uD800-\uDBFF]$/, "");
  return `${start} [${text.length - start.length} characters omitted]`;
}

/** The time of day, and how long ago something was: they move by themselves on any page. */
const moving = (line: string): string => line.replace(/\b\d{1,2}[:.]\d{2}(?::\d{2})?\s?(?:am|pm)?\b/gi, "\u0001").replace(/\b\d+\s?(?:s|sec|secs|seconds?|m|min|mins|minutes?|h|hrs?|hours?|days?)\s+ago\b/gi, "\u0002");

/** Where a line stands, for telling noise: after the last line that was there before. */
export interface Place { after: string; before: string[]; now: string[] }
/** The places where a whole page is different. */
export function placesOf(was: readonly string[], is: readonly string[]): Place[] {
  const a = was.map(moving), b = is.map(moving), inA = new Set(a), inB = new Set(b), places = new Map<string, Place>();
  const at = (after: string): Place => { let p = places.get(after); if (p === undefined) places.set(after, (p = { after, before: [], now: [] })); return p; };
  const walk = (keys: readonly string[], lines: readonly string[], other: ReadonlySet<string>, side: "before" | "now"): void => {
    let after = "";
    keys.forEach((k, i) => { if (other.has(k)) after = k; else at(after)[side].push(lines[i]!); });
  };
  walk(a, was, inB, "before");
  walk(b, is, inA, "now");
  return [...places.values()];
}

/** How often in a row each place changed: one that did at NOISE_LOOKS looks running is noise from then on. */
export type Noise = Record<string, number>;
/** The places that say something, and the counts for the next look. */
export function telling(places: readonly Place[], noise: Noise): { places: Place[]; noise: Noise } {
  const next: Noise = {};
  for (const [k, n] of Object.entries(noise)) if (n >= NOISE_LOOKS) next[k] = n;
  const out: Place[] = [];
  for (const p of places) {
    const n = Math.min((noise[p.after] ?? 0) + 1, NOISE_LOOKS);
    next[p.after] = n;
    if (n < NOISE_LOOKS) out.push(p);
  }
  return { places: out, noise: next };
}
