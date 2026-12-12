import { describe, expect, test } from "bun:test";
import { createLoopWatch } from "../src/loop-watch";

const clock = () => {
  const c = { t: 1_000_000, cpu: 0 };
  return { c, now: () => c.t, cpu: () => c.cpu };
};

describe("loop watch", () => {
  test("a gap over a second names the steps that ran in it, with the CPU used", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.tick();
    k.c.t += 250;
    w.tick();
    expect(said).toEqual([]);
    expect(w.blocking("step a", () => { k.c.t += 6_000; k.c.cpu += 500; return 7; })).toBe(7);
    // The step's own line, because it took a second or more.
    expect(said).toEqual(["[loop] step a held this engine's event loop for 6.0 s"]);
    k.c.t += 250;
    w.tick();
    expect(said[1]).toBe("[loop] the event loop was blocked 6.0 s; this process used 0.5 s of CPU in the time; steps that ran in it: step a 6.0 s");
  });

  test("a gap with no named step says so, and a short gap says nothing", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    k.c.t += 700;
    w.tick();
    expect(said).toEqual([]);
    k.c.t += 3_250;
    w.tick();
    expect(said).toEqual(["[loop] the event loop was blocked 3.0 s; this process used 0.0 s of CPU in the time; no named step ran in it"]);
  });

  test("a step that throws is noted and the error goes on; a quick step is not noted", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    expect(() => w.blocking("fails", () => { k.c.t += 1_500; throw new Error("no"); })).toThrow("no");
    expect(said).toEqual(["[loop] fails held this engine's event loop for 1.5 s"]);
    w.blocking("quick", () => { k.c.t += 50; });
    k.c.t += 2_000;
    w.tick();
    expect(said[1]).toContain("steps that ran in it: fails 1.5 s");
    expect(said[1]).not.toContain("quick");
  });
});
