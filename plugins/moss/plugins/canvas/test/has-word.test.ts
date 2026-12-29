// What is typed to pick a folder or a session, against its name.
import { expect, test } from "bun:test";
import { has } from "../client/has-word";

test("a name is found whatever its case, its accents and the way a Mac spells it", () => {
  expect([has("がくふ".normalize("NFD"), "がくふ"), has("Café plans", "cafe"), has("Garden", " GARD "), has("Garden", ""), has("Garden", "harbour")]).toEqual([true, true, true, true, false]);
});
