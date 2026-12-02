// Says, from the app's log, whether the island SHOWED a card and then folded it into the strip before a step looked: both of its buttons reported visible, and later a button stopped showing (the app arms
// its fallback card at that moment). A step that finds no frames of such a card read too late (a slow listing); one whose card never showed its buttons is a card the island did not draw.
const bare = (l: string): string => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s+/, "").replace(/^\[moss-app\]\s+/, "");

/** The card's life on the island as the log tells it, in one phrase for a failure line. `log` is the app's log (a line may carry the host's tag and clock); with no card id in the lines (the kept log
 *  drops it) every card line counts, so `cardId` narrows only when the lines name it. */
export function foldNote(log: string, cardId?: string): string {
  const lines = log.split("\n").map(bare).filter((l) => /^(?:card|sealed):/.test(l) && (cardId === undefined || !l.includes("card_") || l.includes(cardId)));
  const shown = lines.findIndex((l) => /^card: \S+ both buttons visible in /.test(l) || /^card: both buttons visible in /.test(l));
  const armed = lines.findIndex((l, i) => i > shown && /fallback timer armed \(a button stopped showing/.test(l));
  if (shown < 0) return "the log never says the island showed the card (no 'both buttons visible' line): the card was not drawn there";
  const ms = /(\d+) ms after it arrived/.exec(lines[shown]!)?.[1];
  if (armed < 0) return `the island showed the card (both buttons visible${ms === undefined ? "" : ` ${ms} ms after it arrived`}) and it was still showing at the cut`;
  return `the island showed the card (both buttons visible${ms === undefined ? "" : ` ${ms} ms after it arrived`}) and then folded it into the strip before this step looked (a button stopped showing; the app drew its fallback card): a late read, not a card the island never drew`;
}
