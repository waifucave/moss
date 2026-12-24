import { expect, test } from "bun:test";
import { nextHint, type HintId } from "../client/hints";

const run = (can: readonly HintId[], times: number): (HintId | undefined)[] => {
  const seen: HintId[] = [];
  return Array.from({ length: times }, () => { const h = nextHint(can, seen); if (h !== undefined) seen.push(h); return h; });
};

test("a session sees each hint in turn, the first of the list first, and none twice in a row", () => {
  expect(run(["commands", "attach", "rewind"], 5)).toEqual(["commands", "attach", "rewind", "commands", "attach"]);
  expect(run(["queue", "stop"], 3)).toEqual(["queue", "stop", "queue"]);
});

test("a context nearly full goes before all, but not twice in a row", () => {
  expect(run(["compact", "commands", "attach"], 4)).toEqual(["compact", "commands", "compact", "attach"]);
});

test("the only one there is stays, and with none the box says nothing", () => {
  expect(run(["queue-only"], 2)).toEqual(["queue-only", "queue-only"]);
  expect(run([], 1)).toEqual([undefined]);
});
