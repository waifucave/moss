// How a bot's messages move (motion.ts) and what its thinking bubble says (thinkingLine.ts), on a clock of its own. The owner's
// values are not held by a row: they change in one place. The phones hold the same rows.
import { describe, expect, test } from "bun:test";
import { MOTION, damping, near, spring, springAt } from "../src/window/conversation/motion";
import { BLOCK, rowBlocks } from "../src/window/conversation/rowBlocks";
import { THINKING, ThinkingLine } from "../src/window/conversation/thinkingLine";
import { BubblePace, PACE } from "../src/window/conversation/bubblePace";
import { SHINE, shine, WRITTEN, writing, written, writtenWidth } from "../src/window/conversation/writtenStep";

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
    // Once it is written.
    expect(r).toEqual([{ at: 0, shown: "Thinking" }, { at: writing(0, 8) + THINKING.reads, shown: "Starting OpenCode" }]);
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

describe("the words of a step", () => {
  const FRAME = 1000 / 60, wide = (n: number) => Array.from({ length: n + 1 }, (_, i) => i * 7 + (i % 3));
  const had = "Thinking".length, all = "Comparing two recipes".length, frames = (over: number) => Array.from({ length: Math.ceil(over / FRAME) + 20 }, (_, i) => i * FRAME);
  test("the old ones are deleted letter by letter, the new ones written once, and then they stand for good", () => {
    const over = writing(had, all), seen = frames(over).map((t) => written(t, had, all));
    expect(seen[0]).toEqual({ old: true, letters: had });
    const turn = seen.findIndex((s) => !s.old);
    for (const [i, s] of seen.entries()) {
      expect(s.old).toBe(i < turn);
      if (i === 0 || i === turn) continue;
      const by = s.letters - seen[i - 1]!.letters;
      if (s.old) { expect(by).toBeLessThanOrEqual(0); expect(by).toBeGreaterThanOrEqual(-2); } else { expect(by).toBeGreaterThanOrEqual(0); expect(by).toBeLessThanOrEqual(1); }
    }
    expect(seen[turn - 1]!.letters).toBeLessThanOrEqual(2);
    for (const t of [over, over + 5_000, over + 60_000]) expect(written(t, had, all)).toEqual({ old: false, letters: all });
    // The first words of a turn are only written.
    expect(frames(writing(0, all)).every((t) => written(t, 0, all).letters === (written(t, 0, all).old ? 0 : written(t, 0, all).letters))).toBe(true);
    expect(written(writing(0, all), 0, all)).toEqual({ old: false, letters: all });
  });
  test("the bubble goes with them in one soft movement from the width it had: no jump, and the edge never touches the last letter", () => {
    for (const [from, to, start] of [[had, all, wide(had)[had]!], [all, had, wide(all)[all]!], [5, all, wide(5)[5]! + 9], [0, all, 0]] as const) {
      const over = writing(from, to), at = frames(over).map((t) => writtenWidth(t, wide(from), wide(to), start)), by = at.slice(1).map((w, i) => w - at[i]!);
      expect(at[0]!).toBeCloseTo(start, 6);
      const fastest = (WRITTEN.erase / 60) * 7;
      for (const [i, d] of by.entries()) { expect(Math.abs(d)).toBeLessThan(fastest * 1.3); if (i > 0) expect(Math.abs(d - by[i - 1]!)).toBeLessThan(fastest * 0.55); }
      for (const [i, w] of at.entries()) { const s = written(i * FRAME, from, to); expect((s.old ? wide(from) : wide(to))[s.letters]! - w).toBeLessThan(11); }
      expect(writtenWidth(over, wide(from), wide(to), start)).toBeCloseTo(wide(to)[to]!, 6);
    }
  });
  test("the light goes through them once and is away for a moment, again and again", () => {
    expect(shine(0)).toEqual({ rest: SHINE.rest });
    const cycle = SHINE.sweep + SHINE.rest;
    for (const round of [0, 3]) {
      expect(shine(round * cycle + SHINE.rest / 2).at).toBeUndefined();
      const at = [0, 0.25, 0.5, 0.99].map((p) => shine(round * cycle + SHINE.rest + p * SHINE.sweep).at!);
      for (const [i, p] of [0, 0.25, 0.5, 0.99].entries()) expect(at[i]).toBeCloseTo(p, 6);
    }
  });
});

describe("a bot's bubbles", () => {
  /** When each bubble is shown: `come`: when they come, and how long they are. */
  const shown = (come: [at: number, letters: number][]): number[] => {
    const pace = new BubblePace<number>(), out: number[] = [], rest = come.map((c, i) => [...c, i] as const);
    let now = 0;
    while (out.length < come.length) {
      while (rest[0] !== undefined && rest[0][0] <= now) { const [, letters, i] = rest.shift()!; pace.come(i, letters, now); }
      const { show, next } = pace.look(now);
      for (const i of show) { expect(i).toBe(out.length); out.push(now); }
      now = Math.min(next === undefined ? Infinity : now + next, rest[0]?.[0] ?? Infinity);
    }
    return out;
  };
  test("the first is shown at once, the others one after the other, a little later after a long one", () => {
    expect(shown([[0, 20]])).toEqual([0]);
    const four = shown([[0, 14], [30, 14], [60, 2_000], [90, 14]]), gaps = four.slice(1).map((t, i) => t - four[i]!);
    expect(four[0]).toBe(0);
    for (const g of gaps) { expect(g).toBeGreaterThanOrEqual(PACE.pause); expect(g).toBeLessThanOrEqual(PACE.pause * PACE.long); }
    expect(gaps[2]!).toBeGreaterThan(gaps[0]!);
    // One that comes later by itself waits for nothing.
    expect(shown([[0, 20], [5_000, 20]])).toEqual([0, 5_000]);
  });
  test("many are shown with shorter pauses: the last one is not far behind the answer", () => {
    const at = shown(Array.from({ length: 14 }, (_, i) => [i * 10, 200] as [number, number])), gaps = at.slice(1).map((t, i) => t - at[i]!);
    expect(at.at(-1)! - 130).toBeLessThanOrEqual(PACE.most);
    for (const g of gaps) { expect(g).toBeGreaterThan(100); expect(g).toBeLessThan(PACE.pause); }
  });
  test("what waits is handed over at once, in order, and then nothing waits", () => {
    const pace = new BubblePace<string>();
    for (const m of ["a", "b", "c"]) pace.come(m, 10, 0);
    pace.come("the mark under it", 0, 0);
    expect(pace.look(0).show).toEqual(["a"]);
    expect(pace.all()).toEqual(["b", "c", "the mark under it"]);
    expect(pace.look(1)).toEqual({ show: [] });
    pace.come("d", 10, 2);
    expect(pace.look(2).show).toEqual(["d"]);
  });
});
