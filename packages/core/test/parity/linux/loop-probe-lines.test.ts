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

  test("the named steps' time is taken off; what they leave under 1 s is not counted", () => {
    const line = `[loop] the event loop was blocked 1.6 s from ${at}; this process used 1.4 s of CPU in the time; steps that ran in it: parts: the main computer told to the plugin host 0.9 s (0.8 s CPU), plugin MCP: refresh 0.2 s (0.2 s CPU); under way in it: registry: open 0.9 s (1.3 s CPU); no sync call`;
    expect(unnamedPartOf(line)).toBeCloseTo(0.5, 5);
  });

  test("named steps that leave 1 s or more still count", () => {
    const line = `[loop] the event loop was blocked 2.4 s from ${at}; this process used 2.0 s of CPU in the time; steps that ran in it: plugin MCP: refresh 0.3 s (0.3 s CPU); no sync call`;
    expect(unnamedPartOf(line)).toBeCloseTo(2.1, 5);
  });

  test("a line that is not a block line says nothing", () => {
    expect(unnamedPartOf("[loop] points passed in it: parts: the start's last piece asked +0.2 s")).toBeUndefined();
  });
});
