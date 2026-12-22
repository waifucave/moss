// The parity rows' reading of the loop watch's block lines: what of a block its named steps don't account for.
import { describe, expect, test } from "bun:test";
import { heldByItsOwnWork, unnamedPartOf } from "./loop-probe";

const at = "2026-12-16T15:41:29.312Z";

describe("a block line's unnamed part", () => {
  test("a block no named step ran in is unnamed whole", () => {
    const line = `[loop] the event loop was blocked 1.7 s from ${at}; this process used 1.2 s of CPU in the time; no named step ran in it; under way in it: registry: open 0.9 s (1.3 s CPU); no sync call`;
    expect(unnamedPartOf(line)).toBeCloseTo(1.7, 5);
    expect(heldByItsOwnWork([line])).toEqual([line]);
  });

  test("the watch's own unnamed figure is what counts; under 1 s it passes", () => {
    const line = `[loop] the event loop was blocked 1.6 s from ${at}; this process used 1.4 s of CPU in the time; steps that ran in it: parts: the main environment told to the plugin host 0.9 s (0.8 s CPU), plugin MCP: refresh 0.2 s (0.2 s CPU); under way in it: registry: open 0.9 s (1.3 s CPU); no sync call; unnamed in it: 0.5 s`;
    expect(unnamedPartOf(line)!).toBeLessThan(1);
  });

  test("an outer step and the step inside it: their sum would pass, the merged time fails", () => {
    // 2.4 s blocked; the outer step 1.3 s holds the inner 1.0 s: summed 2.3 s (0.1 s left), merged 1.3 s (1.1 s unnamed).
    const line = `[loop] the event loop was blocked 2.4 s from ${at}; this process used 2.0 s of CPU in the time; steps that ran in it: parts: the environment node made 1.3 s (1.2 s CPU), file flush to disk 1.0 s (0.1 s CPU); no sync call; unnamed in it: 1.1 s`;
    expect(unnamedPartOf(line)).toBeCloseTo(1.1, 5);
    expect(unnamedPartOf(line)!).toBeGreaterThanOrEqual(1); // the gate's measure fails it
  });

  test("a line that lists steps without the watch's figure counts whole", () => {
    const line = `[loop] the event loop was blocked 2.4 s from ${at}; this process used 2.0 s of CPU in the time; steps that ran in it: plugin MCP: refresh 0.3 s (0.3 s CPU); no sync call`;
    expect(unnamedPartOf(line)).toBeCloseTo(2.4, 5);
  });

  test("a line that is not a block line says nothing", () => {
    expect(unnamedPartOf("[loop] points passed in it: parts: the start's last piece asked +0.2 s")).toBeUndefined();
  });
});
