// The sizes a person chooses for "Auto-compact at", and what the runtime is told for each.
import { expect, test } from "bun:test";
import { chosenPlace, compactPlaces, sizeOfShare, thresholdOf, usualPlace } from "../compact-size";

const limits = (window: number, chosen?: number) => compactPlaces(window, chosen).map((p) => p.limit);

test("the sizes start with the model's whole window and go down; a smaller model has steps of its own", () => {
  expect(limits(1_000_000)).toEqual([1_000_000, 700_000, 500_000, 400_000, 300_000]);
  expect(limits(400_000)).toEqual([400_000, 300_000, 250_000, 200_000, 150_000]);
  expect(limits(200_000)).toEqual([200_000, 150_000, 120_000, 100_000, 80_000]);
  for (const window of [32_000, 64_000, 128_000, 272_000, 2_000_000]) {
    const all = limits(window);
    expect([all[0], all.length >= 4, all.every((n) => n <= window), new Set(all).size]).toEqual([window, true, true, all.length]);
  }
  // One chosen before stays among them.
  expect(limits(1_000_000, 600_000)).toEqual([1_000_000, 700_000, 600_000, 500_000, 400_000, 300_000]);
});

test("each size is really meant: the conversation is made short under it by the room the summary needs", () => {
  expect(chosenPlace(1_000_000, 700_000)).toEqual({ limit: 700_000, room: 33_000 });
  expect(thresholdOf(1_000_000, 700_000)).toBeCloseTo(0.667, 6);
  expect(thresholdOf(1_000_000, 1_000_000)).toBeCloseTo(0.967, 6);
  for (const window of [32_000, 200_000, 1_000_000]) for (const { limit } of compactPlaces(window, undefined)) {
    const at = thresholdOf(window, limit);
    expect([at > 0, at < 1, at * window < limit]).toEqual([true, true, true]);
  }
  expect(usualPlace(1_000_000, 0.92)).toEqual({ limit: 1_000_000, room: 80_000 });
});

test("with a smaller model a size is that one's whole window, and is there again with a larger one", () => {
  expect(chosenPlace(200_000, 700_000)).toEqual({ limit: 200_000, room: 33_000 });
  expect(chosenPlace(1_000_000, 700_000).limit).toBe(700_000);
  expect(sizeOfShare(1_000_000, 0.7)).toBe(700_000);
});
