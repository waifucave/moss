import { expect, test } from "bun:test";
import { reviewAnswer } from "../src/card-review";

const said = { none: "This card can't be reviewed here.", failed: () => "The review couldn't start." };

test("a review that couldn't be asked for is said after a press, and is no answer while the card only looks ahead", async () => {
  const down = () => Promise.reject(new Error("the engine is away"));
  expect(await reviewAnswer(false, down, said)).toEqual({ state: "failed", why: "The review couldn't start." });
  expect(await reviewAnswer(false, undefined, said)).toEqual({ state: "failed", why: "This card can't be reviewed here." });
  expect(reviewAnswer(true, down, said)).rejects.toThrow("the engine is away");
  expect(reviewAnswer(true, undefined, said)).rejects.toThrow("can't be reviewed");
  expect(await reviewAnswer(true, async () => ({ state: "idle", model: "a/b" }), said)).toEqual({ state: "idle", model: "a/b" });
});
