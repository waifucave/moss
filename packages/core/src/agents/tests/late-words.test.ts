import { expect, test } from "bun:test";
import type { KeptTask } from "../../sessions/work/tasks";
import { lateWords, tookWords } from "../late-words";

const task = (id: string, o: Partial<KeptTask> = {}): KeptTask => ({ id, title: `Task ${id}`, kind: "command", startedAt: 1_000, endedAt: 13_000, ...o });
const all = (...tasks: KeptTask[]) => lateWords(tasks, tasks.map((t) => t.id));

test("the line says what ended and how long it took, that it failed, and how many more there are; with nothing known it is the plain line", () => {
  expect([400, 9_000, 125_000, 18_912_000].map(tookWords)).toEqual(["1s", "9s", "2m 05s", "5h 15m"]);
  expect([lateWords([], ["gone"]), lateWords([task("a")], [])]).toEqual(["Background work finished", "Background work finished"]);
  // Of several that ended only the one the turn is about.
  expect(lateWords([task("a"), task("b", { title: "Build  the\napp" })], ["b"])).toBe("Background work finished: Build the app (12s)");
  expect(all(task("a", { failed: true }), task("b"))).toBe("Background work finished: Task a (failed after 12s), Task b (12s)");
  expect(all(...["a", "b", "c", "d", "e"].map((id) => task(id)))).toBe("Background work finished: Task a (12s), Task b (12s), Task c (12s) and 2 more");
  // A long name ends at a word.
  expect(all(task("a", { title: "count the shelves again ".repeat(20) }))).toMatch(/^Background work finished: (count the shelves again )+(count|count the|count the shelves)? ?\(12s\)$/);
});
