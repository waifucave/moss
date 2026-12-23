// How a bot's messages move (motion.ts) and what its thinking bubble says (thinkingLine.ts), on a clock of its own. The owner's
// values are not held by a row: they change in one place. The phones hold the same rows.
import { describe, expect, test } from "bun:test";
import { MOTION, damping, near, spring, springAt } from "../src/window/conversation/motion";
import { BLOCK, rowBlocks } from "../src/window/conversation/rowBlocks";
import { THINKING, ThinkingLine } from "../src/window/conversation/thinkingLine";
import { WRITTEN, written } from "../src/window/conversation/writtenStep";

/** How far past its place a bubble swings, as a part of the way it had to go. */
const swing = (between: number): number => { let least = 0; for (let t = 0; t < 2; t += 0.001) least = Math.min(least, springAt(t, near(between))); return -least; };

describe("the bubbles make room", () => {
  test("the swing falls evenly with the distance from the new message, to nothing at the reach", () => {
    const swings = Array.from({ length: MOTION.reach + 3 }, (_, i) => swing(i));
    expect(swings[0]).toBeGreaterThan(0);
    for (let i = 0; i < MOTION.reach; i++) expect(Math.abs(swings[i]! - swings[i + 1]! - swings[0]! / MOTION.reach), String(i)).toBeLessThan(swings[0]! * 0.02);
    for (let i = MOTION.reach; i < swings.length; i++) expect(swings[i]!).toBeLessThan(1e-4);
    expect(damping(1)).toBeCloseTo(1 - MOTION.bounce, 9);
  });
  test("every spring starts where the bubble was, ends in its place and is over soon", () => {
    for (let i = 0; i <= MOTION.reach; i++) {
      expect(springAt(0, near(i))).toBeCloseTo(1, 9);
      const s = spring(near(i));
      expect(Math.abs(springAt(s.duration / 1000, near(i)))).toBeLessThan(0.01);
      expect(s.duration).toBeLessThan(1_000);
      expect(s.easing).toMatch(/^linear\(0\.0000, .*, 1\)$/);
      expect(spring(near(i))).toBe(s);
    }
  });
});

/** Plays what a bot does at its times (no words: a message came) and looks when the line asks to be looked at. */
function play(does: readonly (readonly [number, string | undefined])[], until = 10_000): { at: number; shown: string | undefined }[] {
  const line = new ThinkingLine(), out: { at: number; shown: string | undefined }[] = [], rest = [...does];
  for (let now = 0, next: number | undefined; now <= until; now = Math.min(now + (next ?? Infinity), rest[0]?.[0] ?? Infinity)) {
    next = line.look(now);
    while (rest.length > 0 && rest[0]![0] <= now) { const [, words] = rest.shift()!; next = words === undefined ? line.said(now) : line.step(words, now); }
    if (out.at(-1)?.shown !== line.shown || out.length === 0) out.push({ at: now, shown: line.shown });
  }
  return out;
}

describe("the thinking bubble's words", () => {
  test("a step stands long enough to be read, and of the faster ones only the newest follows", () => {
    const r = play([[0, "Thinking"], [200, "Reading a page"], [400, "Looking for files"], [600, "Starting OpenCode"]]);
    expect(r).toEqual([{ at: 0, shown: "Thinking" }, { at: THINKING.reads, shown: "Starting OpenCode" }]);
    expect(play([[0, "Thinking"], [3_000, "Reading a page"]])[1]).toEqual({ at: 3_000, shown: "Reading a page" });
  });
  test("a message takes the bubble at once, and the next one comes only when nothing does", () => {
    expect(play([[0, "Thinking"], [100, undefined], [110, "Checking the cooking time"]])).toEqual([
      { at: 0, shown: "Thinking" }, { at: 100, shown: undefined }, { at: 100 + THINKING.soon, shown: "Checking the cooking time" }]);
    expect(play([[0, "Thinking"], [1_000, undefined], [1_400, undefined], [1_800, undefined]]).map((x) => x.shown)).toEqual(["Thinking", undefined, "Thinking"]);
  });
  test("nothing is due while it stands, and there is none once the bot answered", () => {
    const line = new ThinkingLine();
    expect(line.step("Thinking", 0)).toBeUndefined();
    expect(line.look(60_000)).toBeUndefined();
    line.step(undefined, 60_001);
    expect(line.shown).toBeUndefined();
    expect(line.look(90_000)).toBeUndefined();
  });
});

describe("the blocks a conversation is drawn in", () => {
  const said = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => ({ id: `m${from + i}`, from: (from + i) % 2 ? "bot" : "user", text: String(from + i) }));
  const all = said(100, 100 + 2 * BLOCK + 3), first = rowBlocks(all, []);

  test("stay the very same while messages come after them", () => {
    expect(first.map((b) => b.rows.length)).toEqual([BLOCK, BLOCK, 3]);
    expect(first.flatMap((b) => [...b.rows])).toEqual(all);
    const more = rowBlocks([...all, ...said(100 + all.length, 100 + all.length + BLOCK)], first);
    expect(more.map((b) => b.rows.length)).toEqual([BLOCK, BLOCK, BLOCK, 3]);
    expect(more[0]).toBe(first[0]!);
    expect(more[1]).toBe(first[1]!);
    expect(more[2]!.key).toBe(first[2]!.key);
    expect(rowBlocks(all, first)).toEqual(first);
  });

  test("keep their place when earlier messages are read, and what the person said next is known across them", () => {
    const earlier = rowBlocks([...said(70, 100), ...all], first);
    expect(earlier.map((b) => b.key)).toEqual(["m70", `m${70 + BLOCK}`, ...first.map((b) => b.key)]);
    expect(first[0]!.said).toBe(all[BLOCK]!.text);
    expect(rowBlocks(all, [], 5).map((b) => b.at)).toEqual([0, 5, 5 + BLOCK]);
    expect(rowBlocks([], first)).toEqual([]);
  });
});

describe("the words of a step while it stands", () => {
  const all = "Comparing two recipes".length;
  test("they stand, go letter by letter, come back letter by letter, and stand again; never empty for more than a moment", () => {
    const seen: { at: number; letters: number }[] = [];
    let t = 0;
    while (t < 12_000) { const w = written(t, all); seen.push({ at: t, letters: w.letters }); expect(w.next).toBeGreaterThan(0); expect(w.cursor).toBeGreaterThan(0); t += w.next; }
    expect(written(WRITTEN.stand - 1, all).letters).toBe(all);
    // One letter at a time while written, two at most while deleted; whole again and again.
    for (let i = 1; i < seen.length; i++) { const by = seen[i]!.letters - seen[i - 1]!.letters; expect(by).toBeLessThanOrEqual(1); expect(by).toBeGreaterThanOrEqual(-2); }
    let empty = 0;
    for (let i = 1; i < seen.length; i++) if (seen[i - 1]!.letters === 0) empty = Math.max(empty, seen[i]!.at - seen[i - 1]!.at);
    expect(empty).toBeLessThan(60);
    expect(seen.filter((s, i) => s.letters === all && seen[i - 1]?.letters === all - 1).length).toBeGreaterThan(3);
  });
  test("while the words stand almost nothing is due", () => {
    let n = 0;
    for (let t = 0; t < WRITTEN.stand; t += written(t, all).next) n++;
    expect(n).toBeLessThan(30);
  });
});
