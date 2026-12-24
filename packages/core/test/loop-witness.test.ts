import { expect, test } from "bun:test";
import { createLoopWatch } from "../src/loop-watch";
import { seenIn, startLoopWitness, type Wake } from "../src/loop-witness";

const wall = () => performance.timeOrigin + performance.now();

const wake = (due: number, came: number, state = -1, busy = 0, whole = 0, own = 0): Wake => [due, came, state, busy, whole, own];

test("a late wake counts for the part of it that lies in the block, one still owed too", () => {
  expect(seenIn(1_000, 6_000, [wake(500, 900), wake(900, 1_500), wake(2_000, 3_000), wake(5_500, 9_000)]).lost).toBe(500 + 1_000 + 500);
  expect(seenIn(1_000, 6_000, [wake(1_000, 1_010)], 2_000).lost).toBe(4_000);
});

test("how long the main thread was ready is told by each look for the time before it, and not at all where too little was seen", () => {
  const looks = [wake(900, 900, 0, 0, 0, 0), wake(1_500, 2_000, 1, 2_850, 3_000, 60), wake(2_100, 4_000, 1, 8_700, 9_000, 200), wake(4_100, 5_000, 0, 11_640, 12_000, 300)];
  const seen = seenIn(1_000, 5_000, looks);
  expect(seen.ready).toBe(3_000);
  expect(seen.busy).toBeCloseTo(0.97, 2);
  expect(seen.own).toBeCloseTo(0.026, 2);
  expect(seenIn(1_000, 5_000, looks.map((w) => wake(w[0], w[1]))).ready).toBeUndefined();
});

test("the main thread at work, and the main thread waiting: the witness goes on waking and tells one from the other", async () => {
  const w = startLoopWitness()!;
  try {
    for (let i = 0; i < 500 && w.saw(0, 1) === undefined; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 250));
    let from = wall();
    while (wall() - from < 1_500) { /* works */ }
    const works = w.saw(from, wall())!;
    // A machine with other work may keep the witness waiting too, but never for the whole of it here.
    expect(works.lost).toBeLessThan(1_500);
    from = wall();
    Bun.sleepSync(1_500);
    const waits = w.saw(from, wall())!;
    if (process.platform === "win32") { expect([works.ready, waits.ready]).toEqual([undefined, undefined]); return; }
    expect(works.ready).toBeGreaterThan(1_200);
    expect(waits.ready).toBeLessThan(300);
  } finally { w.stop(); }
});

test("a block with a second or more unnamed says what the witness lost of it; without a witness nothing is said of one", () => {
  for (const [witness, want] of [[() => ({ lost: 5_100 }), ["[loop] the witness of a block of 5.6 s with 5.6 s unnamed: it lost 5.1 s"]],
    [() => ({ lost: 3_400, ready: 5_500, busy: 0.99, own: 0.04 }), ["[loop] the witness of a block of 5.6 s with 5.6 s unnamed: it lost 3.4 s; the main thread was ready to run for 5.5 s of it and had a processor for 0.5 s; the processors were 99% busy, 4% of that this process"]], [undefined, []]] as const) {
    let t = 1_000, main = 0;
    const said: string[] = [];
    const watch = createLoopWatch({ now: () => t, cpu: () => 0, main: () => main, say: (l) => said.push(l), ...(witness === undefined ? {} : { witness }) });
    watch.reset();
    t += 250 + 5_600; main += 500;
    watch.tick();
    expect(said.filter((l) => l.includes("witness"))).toEqual([...want]);
  }
});
