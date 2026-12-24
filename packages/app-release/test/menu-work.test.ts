import { expect, test } from "bun:test";
import { WORK_STEPS, WorkSign, workLine, workParts, workPixels } from "../src/menu-work";

const mark = (scale: 1 | 2) => { const p = new Uint8Array(18 * scale * 18 * scale * 4); for (let i = 3; i < p.length; i += 4) p[i] = 255; return p; };

test("the pointer stands at the lower right with a clear line around it, and the rest of the mark stays", () => {
  for (const scale of [1, 2] as const) {
    const p = workPixels(mark(scale), false, scale), at = (x: number, y: number) => p[(18 * scale * y + x) * scale * 4 + 3]!;
    expect(p.length).toBe(18 * 18 * scale * scale * 4);
    expect([at(2, 2), at(14, 2), at(2, 15)]).toEqual([255, 255, 255]);
    expect(at(12, 12)).toBeGreaterThan(200);
    expect(at(17, 17)).toBe(0);
    // The eyes' row of MOSS's bot isn't touched.
    for (let x = 0; x < 18; x++) expect(at(x, 8)).toBe(255);
  }
});

test("one ink, premultiplied, on a dark bar; none but alpha on a light one; and the tap is a smaller pointer", () => {
  const white = workPixels(mark(2), true, 2), black = workPixels(mark(2), false, 2);
  expect(white.every((v, i) => v === white[i - (i % 4) + 3])).toBe(true);
  expect(black.every((v, i) => i % 4 === 3 || v === 0)).toBe(true);
  const ink = (p: Uint8Array) => p.reduce((sum, v, i) => sum + (i % 4 === 3 ? v : 0), 0);
  expect(ink(workPixels(mark(2), false, 2, 1))).toBeLessThan(ink(black));
});

function clock(still = false) {
  let next: { tick: () => void; ms: number } | undefined, painted = 0;
  const sign = new WorkSign(() => { painted++; }, () => still, (tick, ms) => { const mine = next = { tick, ms }; return () => { if (next === mine) next = undefined; }; });
  return { sign, painted: () => painted, waits: () => next?.ms, step() { const n = next!; next = undefined; n.tick(); return n.ms; } };
}

test("the sign moves at ten pictures a second at most, rests in between, and has no timer once the work ends", () => {
  const c = clock();
  expect(c.waits()).toBeUndefined();
  c.sign.show(true);
  const round = WORK_STEPS.map(() => c.step());
  expect(round).toEqual(WORK_STEPS.map((s) => s.ms));
  expect(Math.min(...round)).toBeGreaterThanOrEqual(100);
  expect(1000 * round.length / round.reduce((a, b) => a + b, 0)).toBeLessThan(4);
  c.sign.show(false);
  expect([c.waits(), c.sign.on, c.sign.press]).toEqual([undefined, false, 0]);
});

test("with reduced motion it stands still, and while the screen is locked", () => {
  const still = clock(true);
  still.sign.show(true);
  expect([still.painted(), still.waits()]).toEqual([1, undefined]);
  const c = clock();
  c.sign.show(true);
  c.sign.rest(true);
  expect(c.waits()).toBeUndefined();
  c.sign.rest(false);
  expect(c.waits()).toBe(WORK_STEPS[0]!.ms);
});

test("the line names who and the app, or the screen, and says when a stop couldn't be brought there", () => {
  expect(workLine({ session: "s", name: "Alpha", app: "Notes", looks: false })).toBe("Alpha is using Notes");
  expect(workLine({ session: "s", name: "Alpha", app: "Notes", looks: true })).toBe("Alpha is looking at Notes");
  expect(workLine({ session: "s", name: "Alpha", looks: true })).toBe("Alpha is looking at your screen");
  expect(workLine({ session: "s", name: "Alpha", looks: false })).toBe("Alpha is using your mouse and keyboard");
  expect(workLine({ session: "s", name: "Beta", on: "Studio", app: "Notes", looks: false })).toBe("Beta on Studio is using Notes");
  expect(workLine({ session: "s", name: "Beta", on: "Studio", app: "Notes", looks: false, unreached: true })).toBe("Studio can’t be reached. Beta can’t go on here.");
});

test("in a narrow panel the name and what it does are two parts of the same line", () => {
  expect(workParts({ session: "s", name: "Check the shop page", on: "Studio", app: "Safari", looks: true })).toEqual({ who: "Check the shop page on Studio", does: "is looking at Safari" });
  expect(workParts({ session: "s", name: "Beta", on: "Studio", looks: false, unreached: true })).toEqual({ who: "", does: "Studio can’t be reached. Beta can’t go on here." });
});
