import { expect, test } from "bun:test";
import { foldNote } from "./fold-note";

test("shown then folded, shown and still up, and never shown read apart", () => {
  const folded = ["2026-12-02T16:51:12Z [moss-app] card: a plugin-ok card card_a arrived", "card: card_a both buttons visible in mirror-island#island 1434 ms after it arrived", "card: card_a fallback timer armed (a button stopped showing in mirror-island#island)"].join("\n");
  expect(foldNote(folded, "card_a")).toContain("folded it into the strip before this step looked");
  expect(foldNote(folded, "card_a")).toContain("1434 ms after it arrived");
  const up = ["card: card_a both buttons visible in mirror-island#island 900 ms after it arrived"].join("\n");
  expect(foldNote(up, "card_a")).toContain("still showing at the cut");
  expect(foldNote("card: card_a first ask in island 4 ms after it arrived (made)", "card_a")).toContain("never says the island showed the card");
  // another card's lines do not count
  expect(foldNote("card: card_b both buttons visible in x 5 ms after it arrived", "card_a")).toContain("never says");
});
