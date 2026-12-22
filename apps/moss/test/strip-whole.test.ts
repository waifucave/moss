// Which waiting cards the MOSS strip draws whole: the keeper always, the cards after it in order while each still fits the room, and from the first that does not,
// every later one folds. "Show everything" pressed inside a card grows its frame (its reported height): the others give way, the keeper stays whole.
import { describe, expect, test } from "bun:test";
import { CARD_DEFAULT_HEIGHT, startHeight, wholeCards } from "../src/window/cards/CardFrame";

const cards = [{ id: "a" }, { id: "b" }, { id: "c" }];
const whole = (heights: Record<string, number>, room = 541, keeper = "a") => [...wholeCards(cards, keeper, heights, room)].sort();

describe("the cards the strip draws whole", () => {
  test("the cards that fit are whole in order, the first that does not and every one after it fold", () => {
    expect(whole({ a: 220, b: 220, c: 220 })).toEqual(["a", "b"]);
    expect(whole({ a: 100, b: 100, c: 100 })).toEqual(["a", "b", "c"]);
    expect(whole({ a: 220, b: 400, c: 60 })).toEqual(["a"]);
  });
  test("a card that has not reported counts at the height it is drawn at", () => {
    expect(whole({})).toEqual(["a", "b"]);
  });
  test("the keeper's frame grows (Show everything pressed inside it): the others fold, the keeper stays whole, even taller than the room", () => {
    expect(whole({ a: 400, b: 220, c: 220 })).toEqual(["a"]);
    expect(whole({ a: 900, b: 220, c: 220 })).toEqual(["a"]);
    expect(whole({ a: 900, b: 220, c: 220 }, 541, "b")).toEqual(["b"]);
  });
  test("an opened card comes first and the others follow in their order", () => {
    expect(whole({ a: 220, b: 220, c: 220 }, 541, "c")).toEqual(["a", "c"]);
  });
});

test("a card about an app starts low, so more of them stay whole; any other card starts as before", () => {
  expect(startHeight({})).toBe(CARD_DEFAULT_HEIGHT);
  expect(startHeight({ small: true })).toBeLessThan(CARD_DEFAULT_HEIGHT / 2);
  const small = ["a", "b", "c"].map((id) => ({ id, small: true as const }));
  expect([...wholeCards(small, "a", {}, 420)]).toEqual(["a", "b", "c"]);
  expect([...wholeCards(small.map(({ id }) => ({ id })), "a", {}, 420)]).toEqual(["a"]);
});
