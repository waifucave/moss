// The order a card's answers are drawn in when it has MORE THAN ONE plain approve (a "Just this change" and a "Let its file tools change
// files in …"): one rule, stated once, that every surface draws (the island, the pill, both apps' card pages) or reads from here
// (`orderCardOptions`); the phones list the options in the engine's own order, which puts the primary first (a stack's top).
//
// The card's PRIMARY answer is its first plain approve (an "always" one is not plain). It is the narrow answer, and it takes the primary
// place: the TRAILING end of a row, last, where the eye ends and the reflex press lands, with the ✕ just before it. Every other approve
// (an "always" one, a wider plain one) comes before the ✕, in the engine's order, so the wider grant is never the one at the reflex place.
// A card with one plain approve or none is not reordered here: each surface keeps its own order for it.

/** What the order needs of one option. */
export interface OrderedOption {
  id: string;
  kind: "approve" | "deny";
  remember?: "always";
}

/** The options of a card drawn as: the other approves, the denies, the primary last. Fewer than two plain approves: the options as given. */
export function orderCardOptions<T extends OrderedOption>(options: readonly T[]): T[] {
  const plain = (o: T): boolean => o.kind === "approve" && o.remember !== "always";
  const primary = options.find(plain);
  if (primary === undefined || options.filter(plain).length < 2) return [...options];
  return [
    ...options.filter((o) => o.kind === "approve" && o !== primary),
    ...options.filter((o) => o.kind === "deny"),
    primary,
  ];
}

/** Whether an option is one of a card's other plain approves, the ones that are drawn quiet beside the primary (so no two buttons look the same). */
export function isSecondaryApprove(options: readonly OrderedOption[], id: string): boolean {
  const plain = options.filter((o) => o.kind === "approve" && o.remember !== "always");
  return plain.length > 1 && plain[0]!.id !== id && plain.some((o) => o.id === id);
}
