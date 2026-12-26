import { expect, test } from "bun:test";
import { accentsJoined } from "./types-on";

test("an accent cut from its letter is counted and put right, the cursor with it; anything else stands as it is", () => {
  expect(accentsJoined(JSON.stringify(["a 1é2´é3 b", 8, 8, true]))).toEqual({ has: JSON.stringify(["a 1é2é3 b", 7, 7, true]), cut: 1 });
  for (const has of [JSON.stringify(["a 1é2é3 b", 7, 7, true]), JSON.stringify(["a 1´", 4, 4, true]), ""]) expect(accentsJoined(has)).toEqual({ has, cut: 0 });
});
