// What the router row says when a wait on one card's strip fails: ids and places only, no card words. Built from what the row
// already reads: the app's log, and the documents the DevTools listing holds (and the frames that did not answer it).

const ROUTER_OR_SEALED = /^(?:\[[^\]\n]*\]\s*)?(?:router|sealed):/;
const CARD_LINE = /^(?:\[[^\]\n]*\]\s*)?card:/;
const MAX_LINES = 8;
const MAX_CARD_LINES = 4;
const MAX_LINE = 160;
const MAX_URLS = 6;

const clean = (s: string): string => s.replace(/"[^"]*"/g, '"…"').replace(/\s+/g, " ").trim().slice(0, MAX_LINE);

export interface RouterDiagnosisInput {
  appLog: string;
  cardId: string;
  /** The documents the listing holds (their addresses only are read). */
  documents: readonly { url: string }[];
  /** The frames that did not answer the listing. */
  silent: readonly { url: string; type: string }[];
}

/** The card's own `router:` and `sealed:` lines (the last 8) and the app's `card:` lines for it (the last 4: where the app drew it, the
 *  window's strip or the safety net's card, and the net's timer), the documents and silent frames carrying its id, the counts of all,
 *  and whether the router placed it again after the line that moved it. */
export function routerDiagnosis(i: RouterDiagnosisInput): string {
  const mine = i.appLog.split("\n").filter((l) => l.includes(i.cardId) && ROUTER_OR_SEALED.test(l.trim()));
  const last = mine.slice(-MAX_LINES).map(clean);
  const cards = i.appLog.split("\n").filter((l) => l.includes(i.cardId) && CARD_LINE.test(l.trim()));
  const lastCards = cards.slice(-MAX_CARD_LINES).map(clean);
  const moved = mine.findIndex((l) => /router: \S+ placed .*from strip/.test(l));
  const later = moved < 0 ? [] : mine.slice(moved + 1).filter((l) => /router: \S+ placed /.test(l)).map((l) => /placed (.*)$/.exec(l.trim())?.[1] ?? "").map(clean);
  const enc = encodeURIComponent(i.cardId);
  const has = (u: string) => u.includes(enc) || u.includes(i.cardId);
  const shown = (u: string) => u.slice(0, 120);
  const docs = i.documents.filter((d) => has(d.url)).slice(0, MAX_URLS).map((d) => shown(d.url));
  const quiet = i.silent.filter((f) => has(f.url)).slice(0, MAX_URLS).map((f) => `${shown(f.url)} (${f.type})`);
  const placedAgain = moved < 0 ? "it never left the strip in the log" : later.length === 0 ? "no placement after it left the strip" : `placed again: ${later.join(" | ")}`;
  return `diagnosis: the card's router/sealed lines (${mine.length}, the last ${last.length}): ${last.join(" | ") || "none"}; the app's card lines for it (${cards.length}, the last ${lastCards.length}): ${lastCards.join(" | ") || "none"}; documents with its id: ${docs.join(", ") || "none"}; frames with its id that did not answer: ${quiet.join(", ") || "none"}; documents listed ${i.documents.length}, silent ${i.silent.length}; ${placedAgain}`;
}
