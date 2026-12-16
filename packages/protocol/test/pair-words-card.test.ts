import { describe, expect, test } from "bun:test";
import { ADD_CARD_ROW_LABELS, ADD_CARD_WORDS_LEAD, addCardWordsOf, pairCardOf } from "../src";

describe("the add card's words", () => {
  test("four words after the engine's sentence are read, anything else is not", () => {
    expect(addCardWordsOf(`${ADD_CARD_WORDS_LEAD}apple river lantern cobalt`)).toEqual(["apple", "river", "lantern", "cobalt"]);
    expect(addCardWordsOf(`${ADD_CARD_WORDS_LEAD}drop-down river lantern cobalt`)?.[0]).toBe("drop-down");
    for (const bad of ["", `${ADD_CARD_WORDS_LEAD}apple river lantern`, `${ADD_CARD_WORDS_LEAD}apple river lantern cobalt extra`, `${ADD_CARD_WORDS_LEAD}Apple river lantern cobalt`, `${ADD_CARD_WORDS_LEAD}apple  river lantern cobalt`, "Edit"]) expect(addCardWordsOf(bad)).toBeUndefined();
    expect(addCardWordsOf(undefined)).toBeUndefined();
  });
  test("a card is a pairing card only with the sentence and the name and kind rows", () => {
    const rows = { type: "rows", rows: [{ label: ADD_CARD_ROW_LABELS.name, value: "n" }, { label: ADD_CARD_ROW_LABELS.kind, value: "phone" }] };
    const what = { type: "text", text: `${ADD_CARD_WORDS_LEAD}apple river lantern cobalt` };
    expect(pairCardOf({ what, detail: rows })?.device).toEqual({ name: "n", kind: "phone" });
    expect(pairCardOf({ what })).toBeUndefined();
    expect(pairCardOf({ detail: rows })).toBeUndefined();
  });
});
