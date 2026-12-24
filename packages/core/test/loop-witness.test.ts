import { expect, test } from "bun:test";
import { createLoopWatch } from "../src/loop-watch";
import { lostIn, startLoopWitness } from "../src/loop-witness";

const wall = () => performance.timeOrigin + performance.now();

test("a late wake counts for the part of it that lies in the block", () => {
  expect(lostIn(1_000, 6_000, [[500, 900], [900, 1_500], [2_000, 3_000], [5_500, 9_000]])).toBe(500 + 1_000 + 500);
});

test("the main thread held by work of its own: the witness goes on waking", async () => {
  const w = startLoopWitness()!;
  try {
    for (let i = 0; i < 200 && w.lost(0, 0) === undefined; i++) await new Promise((r) => setTimeout(r, 10));
    const from = wall();
    while (wall() - from < 1_500) { /* held */ }
    const lost = w.lost(from, wall());
    expect(lost).toBeDefined();
    // A machine with other work may keep it waiting too, but never for the whole of it here.
    expect(lost!).toBeLessThan(1_500);
  } finally { w.stop(); }
});

test("a block with a second or more unnamed says what the witness lost of it; without a witness nothing is said of one", () => {
  for (const [witness, want] of [[() => 5_100, ["[loop] the witness of a block of 5.6 s with 5.6 s unnamed: it lost 5.1 s"]], [undefined, []]] as const) {
    let t = 1_000;
    const said: string[] = [];
    const watch = createLoopWatch({ now: () => t, cpu: () => 0, say: (l) => said.push(l), ...(witness === undefined ? {} : { witness }) });
    watch.reset();
    t += 250 + 5_600;
    watch.tick();
    expect(said.filter((l) => l.includes("witness"))).toEqual([...want]);
  }
});
