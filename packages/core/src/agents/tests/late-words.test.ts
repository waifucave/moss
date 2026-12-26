import { expect, test } from "bun:test";
import type { KeptTask } from "../../sessions/work/tasks";
import { LateTasks, lateWords, tookWords } from "../late-words";

const task = (id: string, o: Partial<KeptTask> = {}): KeptTask => ({ id, title: `Task ${id}`, kind: "command", startedAt: 1_000, endedAt: 13_000, ...o });

test("the line says what ended and how long it took, that it failed, and how many more there are; with nothing known it is the plain line", () => {
  expect([400, 9_000, 125_000, 18_912_000].map(tookWords)).toEqual(["1s", "9s", "2m 05s", "5h 15m"]);
  expect(lateWords([])).toBe("Background work finished");
  expect(lateWords([task("a", { title: "Build  the\napp" })])).toBe("Background work finished: Build the app (12s)");
  expect(lateWords([task("a", { failed: true }), task("b")])).toBe("Background work finished: Task a (failed after 12s), Task b (12s)");
  expect(lateWords(["a", "b", "c", "d", "e"].map((id) => task(id)))).toBe("Background work finished: Task a (12s), Task b (12s), Task c (12s) and 2 more");
  // A long name ends at a word.
  expect(lateWords([task("a", { title: "count the shelves again ".repeat(20) })])).toMatch(/^Background work finished: (count the shelves again )+(count|count the|count the shelves)? ?\(12s\)$/);
});

test("it is about what ended since the last turn, once; what works for another task, or for a connector, is told of there", () => {
  const late = new LateTasks();
  const ids = (tasks: KeptTask[]) => late.take(tasks).map((t) => t.id);
  const during = task("during"), after = task("after"), on = { ...task("on") };
  delete on.endedAt;
  late.turnEnded([during, on]);
  expect(ids([during, on, after, task("of", { of: "many" }), task("connector", { connector: true })])).toEqual(["after"]);
  late.turnEnded([during, on, after]);
  // The next one ends in the very moment the turn does.
  const last = task("last");
  late.turnEnded([during, on, after, last]);
  expect(ids([during, on, after, last])).toEqual(["last"]);
  expect(ids([on])).toEqual([]);
});
