import { expect, test } from "bun:test";
import { recentCode, codeShard, shardMood, shardPixels } from "../src/code-menu";

test("one Code shard shows work and gives a waiting session priority", () => {
  const working = { id: "s1", title: "Check changes", status: "prompting", updatedAt: 2, root: "home/Studio/Project" };
  const waiting = { id: "s2", title: "Build", status: "ready", needsYou: { cards: 1, questions: 0 }, updatedAt: 4 };
  const done = { id: "s3", title: "Review", status: "idle", updatedAt: 6 };
  const rows = recentCode([working, done, waiting, { ...working, archived: true }, { ...working, id: "s5", sideOf: "s1" }, { ...working, id: "s4", status: "stopped" }]);
  expect(rows).toEqual([
    { id: "s2", title: "Build", folder: "", state: "Needs you" },
    { id: "s1", title: "Check changes", folder: "Project", state: "Working" },
    { id: "s3", title: "Review", folder: "", state: "Done" },
    { id: "s4", title: "Check changes", folder: "Project", state: "Stopped" },
  ]);
  expect(shardMood(rows)).toBe("asking");
  expect(shardMood(recentCode([working]))).toBe("working");
  expect(shardMood(recentCode([done]))).toBe("idle");
  expect(codeShard().seed).toBe("session-5");
  expect(codeShard('{"seed":"violet","shape":"tile"}').shape).toBe("tile");
  expect(shardPixels(false, "violet")).not.toEqual(shardPixels(false));
});

test("the tray glyph has opaque pieces and transparent seams in either tint", () => {
  const pixels = shardPixels(false);
  const alpha = pixels.filter((_, n) => n % 4 === 3);
  expect(alpha).toEqual(shardPixels(true).filter((_, n) => n % 4 === 3));
  expect(alpha.includes(255)).toBe(true);
  expect(alpha.includes(0)).toBe(true);
});
