import { expect, test } from "bun:test";
import { activeCode, codeShard, shardMood, shardPixels } from "../src/code-menu";

test("one Code shard shows work and gives a waiting session priority", () => {
  const working = { id: "s1", backend: "codex", title: "Check changes", status: "prompting" };
  const waiting = { id: "s2", backend: "moss-code", title: "Build", status: "ready", needsYou: { cards: 1, questions: 0 } };
  const rows = activeCode([working, waiting, { ...working, archived: true }, { ...working, status: "stopped" }]);
  expect(rows).toEqual([
    { id: "s2", title: "Build", backend: "moss-code", state: "Waiting" },
    { id: "s1", title: "Check changes", backend: "codex", state: "Working" },
  ]);
  expect(shardMood(rows)).toBe("asking");
  expect(shardMood(activeCode([working]))).toBe("working");
  expect(shardMood([])).toBe("idle");
  expect(codeShard().seed).toBe("MOSS Code");
});

test("the tray glyph has opaque pieces and transparent seams in either tint", () => {
  const pixels = shardPixels(false);
  const alpha = pixels.filter((_, n) => n % 4 === 3);
  expect(alpha).toEqual(shardPixels(true).filter((_, n) => n % 4 === 3));
  expect(alpha.includes(255)).toBe(true);
  expect(alpha.includes(0)).toBe(true);
});
