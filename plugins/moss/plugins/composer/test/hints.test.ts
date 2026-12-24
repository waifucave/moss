import { expect, test } from "bun:test";
import { nextHint, type HintId } from "../client/hints";

const run = (can: readonly HintId[], times: number): (HintId | undefined)[] => {
  const seen: HintId[] = [];
  return Array.from({ length: times }, () => { const h = nextHint(can, seen); if (h !== undefined) seen.push(h); return h; });
};

test("the way to the commands comes every other time, the others in turn between, and none twice in a row", () => {
  expect(run(["commands", "attach", "rewind"], 7)).toEqual(["commands", "attach", "commands", "rewind", "commands", "attach", "commands"]);
  expect(run(["queue", "stop"], 3)).toEqual(["queue", "stop", "queue"]);
});

test("a context nearly full goes before all, but not twice in a row", () => {
  expect(run(["compact", "commands", "attach"], 4)).toEqual(["compact", "commands", "compact", "attach"]);
});

test("the only one there is stays, and with none the box says nothing", () => {
  expect(run(["queue-only"], 2)).toEqual(["queue-only", "queue-only"]);
  expect(run([], 1)).toEqual([undefined]);
});
