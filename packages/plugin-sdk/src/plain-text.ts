// The one cleaner for text a page may show that a file, a plugin or a model wrote (a tool's display, an avatar's credit
// note, a picked file's name, the core's reason for a refusal): plain, one line, bounded. Control (C0, C1), soft hyphen,
// bidirectional, zero-width, variation selector, tag and line/paragraph separator characters are dropped, at most
// MARKS_MAX combining marks stay on a base character, whitespace runs become one space, and the ends are trimmed.
// Nothing is ever parsed as markup. Its call sites share it (core `tool-display.ts` and `bots/user-layer.ts`, the
// desktop door `tree-calls.ts`, the bot editor): a test holds them to it.

/** How much of a raw string is looked at: well past any cap, so cleaning only shortens what's kept. */
const RAW_MAX = 1_024;

// C0 and DEL and C1 controls and the soft hyphen (U+00AD); bidirectional marks, embeddings, overrides and isolates
// (U+061C, U+200E/F, U+202A–E, U+2066–9); zero-width and invisible format characters (U+200B–D, U+2060–4, U+FEFF,
// U+180E); variation selectors (U+FE00–F, U+E0100–E01EF), tag characters (U+E0000–E007F) and a lone surrogate.
const DROPPED = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufe00-\ufe0f\ufeff\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}\p{Cs}]/gu;
/** At most this many combining marks on one base character; the rest are dropped, so nothing renders as a tall stack. */
export const MARKS_MAX = 3;
const MARK_RUN = new RegExp(`(\\p{M}{${MARKS_MAX}})\\p{M}+`, "gu");
const SPACES = /[\s\u2028\u2029]+/g;

/** A connector added by its address often has the same plugin and server name. Read that name once. */
export function connectorName(namespace: string): string {
  const words = (namespace.replace(/^mcp-+|-+mcp$/g, "") || namespace).replace(/^(.+)-\1$/, "$1").replace(/-+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Older coding steps sometimes hold only the bridge alias. Its short form fills exactly 34 places and ends
 *  in 6, 8, …, 16 hex digits. Only for display, never to look up a tool. */
export function bridgeLabel(name: string): string | undefined {
  const raw = /^mcp__(?:moss_[0-9a-f]{16}__)?([A-Za-z0-9_-]{34})$/.exec(name)?.[1];
  if (!raw || !/_(?:[a-f0-9]{2}){3,8}$/.test(raw)) return undefined;
  return raw.slice(0, raw.lastIndexOf("_")).replace(/^.*?__/, "").replace(/_+/g, " ");
}

/** `raw` as one plain line of at most `max` UTF-16 units; undefined when it isn't a string or nothing is left. */
export function displayText(raw: unknown, max: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const clean = raw.slice(0, RAW_MAX).replace(DROPPED, "").replace(MARK_RUN, "$1").replace(SPACES, " ").trim();
  if (clean === "") return undefined;
  if (clean.length <= max) return clean;
  let cut = clean.slice(0, max);
  // Never half a surrogate pair at the end.
  if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1);
  return cut.trimEnd() || undefined;
}

/** The marks that make another sound of a kana (が from か): letters to a reader, not accents. */
const KANA_MARKED = /[\u3040-\u30ff][\u3099\u309a]/g;
const ACCENTS = /[^\P{M}\u3099\u309a]+/gu;

/** Words as every search compares them: small letters, accents off ("Cafe" finds "café"), wide and narrow letters alike ("２０２６" is "2026"), a
 *  run of spaces or lines as one space. */
export function plainWords(text: string): string {
  // eslint-disable-next-line no-control-regex
  const plain = /^[\x00-\x7f]*$/.test(text) ? text : text.normalize("NFKD").replace(ACCENTS, "").replace(KANA_MARKED, (k) => k.normalize("NFC"));
  return plain.toLowerCase().replace(/\s+/g, " ");
}

/** What a person typed to find something, as the words that all have to be there. What stands between quotes is one word, spaces and all; while it is
 *  typed the closing one may still be missing. A quote inside a word (27") is a sign like any other; the Japanese 「…」 and 『…』 stand without spaces around them. */
export function searchWords(query: string): string[] {
  const words: string[] = [];
  for (const m of plainWords(query).replace(/[“”„]/g, "\"").matchAll(/「([^」]*)」?|『([^』]*)』?|(?<=^|[\s」』])"(.*?)(?:"(?=\s|$)|$)|[^\s「『]+/g)) {
    const word = (m[1] ?? m[2] ?? m[3] ?? m[0]).trim();
    if (word !== "") words.push(word);
  }
  return words;
}

/** Where in `text` the place `at` of `plainWords(text)` is. */
export function placeInText(text: string, at: number): number {
  let plain = 0, i = 0;
  // (A half-width letter's voiced mark, ｶﾞ, is a letter of its own to Unicode.)
  for (const [sign] of text.matchAll(/\s+|\P{M}[\p{M}\uff9e\uff9f]*|\p{M}+/gu)) {
    const next = plain + plainWords(sign).length;
    if (next > at) return i;
    plain = next;
    i += sign.length;
  }
  return i;
}
