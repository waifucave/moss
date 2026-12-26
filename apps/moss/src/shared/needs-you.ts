import type { MossView } from "./view";

/** The bots that wait for the person: one that asks something, one with a card open, one that needs a private entry. */
export function needsYou(view: Pick<MossView, "bots" | "cards" | "secretPrompts">): ReadonlySet<string> {
  return new Set([
    ...view.bots.filter((b) => b.mood === "asking").map((b) => b.id),
    ...view.cards.flatMap((c) => (c.bot === undefined || c.own === true ? [] : [c.bot])),
    ...(view.secretPrompts ?? []).map((p) => p.bot),
  ]);
}
