// A coding session's answer as it is said aloud: its sentences, without what only makes sense to the eye. Code, tables, pictures and addresses are left out;
// they stand in the session. What is left keeps its order and its words.

/** The most that is read out, about four minutes; it ends with a whole paragraph. */
export const SPOKEN_MAX = 4_000;
/** A name in backticks is said when it is this short; a longer one is code. */
const NAME_MAX = 40;

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const TABLE = /^\s*\|.*\|\s*$/;
const RULE = /^\s*([-*_]\s*){3,}$/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/;

function line(raw: string): string {
  return raw
    .replace(/^\s*(#{1,6}|>+)\s*/, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<?https?:\/\/[^\s)>]+>?/g, "")
    .replace(/(`+)(.+?)\1/g, (_, _t: string, code: string) => (code.trim().length <= NAME_MAX ? code.trim() : ""))
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])\*([^*\s][^*]*)\*(?!\w)/g, "$1$2")
    .replace(/~~(.+?)~~/g, "$1")
    .replace(/\s+/g, " ")
    .replace(/ ([.,;:!?])/g, "$1")
    .trim();
}

/** The words of `markdown` to say, or "" when it holds none. */
export function spokenAnswer(markdown: string): string {
  const out: string[] = [];
  let fence: string | undefined;
  let table = false;
  for (const raw of markdown.split(/\r?\n/)) {
    const mark = FENCE.exec(raw)?.[1];
    if (fence !== undefined) {
      if (mark !== undefined && mark[0] === fence[0] && mark.length >= fence.length && raw.trim() === mark) fence = undefined;
      continue;
    }
    if (mark !== undefined) { fence = mark; continue; }
    if (DIVIDER.test(raw)) {
      // The row above it is the table's head, whether or not it is drawn with bars at its ends.
      if (out.at(-1)?.includes("|")) out.pop();
      table = true;
      continue;
    }
    table &&= raw.includes("|");
    if (table || TABLE.test(raw) || RULE.test(raw)) continue;
    const said = line(raw);
    // A heading or a list's item is a sentence of its own.
    out.push(said !== "" && /^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s)/.test(raw) && !/[.,;:!?…]$/.test(said) ? `${said}.` : said);
  }
  const whole = out.join("\n").replace(/\n{2,}/g, "\n\n").trim();
  if (whole.length <= SPOKEN_MAX) return whole;
  const cut = whole.slice(0, SPOKEN_MAX);
  const end = Math.max(cut.lastIndexOf("\n"), ...[". ", "! ", "? ", "。"].map((s) => cut.lastIndexOf(s) + 1));
  return cut.slice(0, end > 0 ? end : SPOKEN_MAX).trim();
}
