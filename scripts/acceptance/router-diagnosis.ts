// What the router row says when a wait on one card's strip or island fails: ids and places only, no card words. Built from what the row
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
  const moved = mine.findIndex((l) => /router: \S+ placed island from strip/.test(l));
  const later = moved < 0 ? [] : mine.slice(moved + 1).filter((l) => /router: \S+ placed /.test(l)).map((l) => /placed (.*)$/.exec(l.trim())?.[1] ?? "").map(clean);
  const enc = encodeURIComponent(i.cardId);
  const has = (u: string) => u.includes(enc) || u.includes(i.cardId);
  const shown = (u: string) => u.slice(0, 120);
  const docs = i.documents.filter((d) => has(d.url)).slice(0, MAX_URLS).map((d) => shown(d.url));
  const quiet = i.silent.filter((f) => has(f.url)).slice(0, MAX_URLS).map((f) => `${shown(f.url)} (${f.type})`);
  const placedAgain = moved < 0 ? "the island line was not in the log" : later.length === 0 ? "no placement after the island line" : `placed again: ${later.join(" | ")}`;
  return `diagnosis: the card's router/sealed lines (${mine.length}, the last ${last.length}): ${last.join(" | ") || "none"}; the app's card lines for it (${cards.length}, the last ${lastCards.length}): ${lastCards.join(" | ") || "none"}; documents with its id: ${docs.join(", ") || "none"}; frames with its id that did not answer: ${quiet.join(", ") || "none"}; documents listed ${i.documents.length}, silent ${i.silent.length}; ${placedAgain}`;
}

export interface StripReadInput {
  appLog: string;
  cardId: string;
  /** The window's strip as step 1 saw it drawn: its own page's address, with the token the app minted for it. */
  stripUrl: string;
  documents: readonly { url: string }[];
  silent: readonly { url: string }[];
}

/** Where the window's strip is once the router moved its card to the island. The strip and the safety net's card are the same page
 *  (the core's own card page, `…/own?token=`), each drawn with a token of its own, so the strip is told by the token step 1 saw.
 *    up         the strip's page is still listed, or silent (not known to be gone), or a page there cannot be told apart from it
 *    gone       no page of the card's own is up
 *    net        the strip is gone and the safety net's card is up (another token) while each of the card's buttons last reported not
 *               visible on the island, or the island reported none (a note of its own): the net did what it is for, and the person can
 *               still answer
 *    two-cards  the strip is gone and another own page is up while one of the card's buttons last reported visible on the island: two
 *               live cards for one question */
export function stripRead(i: StripReadInput): { state: "up" | "gone" | "net" | "two-cards"; note: string } {
  const own = `moss-sealed://card/${encodeURIComponent(i.cardId)}/own`;
  const tokenOf = (u: string) => /[?&]token=([^&#]+)/.exec(u)?.[1];
  const strip = tokenOf(i.stripUrl);
  const owns = [...i.documents, ...i.silent].map((d) => d.url).filter((u) => u.startsWith(own));
  if (owns.some((u) => strip === undefined || tokenOf(u) === undefined || tokenOf(u) === strip)) return { state: "up", note: "the window's strip (the page step 1 saw drawn) is still up" };
  if (owns.length === 0) return { state: "gone", note: "the window's strip let go" };
  const lines = i.appLog.split("\n").filter((l) => l.includes(i.cardId));
  const island = new RegExp(`sealed: ${i.cardId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} (button:\\S+) (visible|not visible) in moss/island#island`);
  // Each button's own last report (the buttons report in no fixed order): one still visible is a live card on the island.
  const last = new Map<string, string>();
  let notShown = 0;
  for (const l of lines) {
    const m = island.exec(l);
    if (m === null) continue;
    last.set(m[1]!, m[2]!);
    if (m[2] === "not visible") notShown++;
  }
  if ([...last.values()].includes("visible")) return { state: "two-cards", note: "two live cards for one question: the strip let go, and another page of the app's own card is up while the island's last report for one of the card's buttons says it is visible" };
  // The island never reported the card's buttons: a note of its own, counted apart (a count that grows is about the island, not the runner).
  if (last.size === 0) return { state: "net", note: "the safety net's card came up: the island never reported this card's buttons" };
  const hidden = lines.filter((l) => /in moss\/island#island said nothing visible .*hidden and shown/.test(l)).length;
  return {
    state: "net",
    note: `the safety net's card came up after the island's buttons stopped showing: the island's frame hidden and shown again ${hidden} time(s) for this card, its buttons reported not visible ${notShown} time(s)`,
  };
}
