// The phone browser's row on the real engine: a web program the test Mac gave no time is told apart from a page that doesn't load.
import { describe, expect, test } from "bun:test";
import { lateStartWords, stoodStill, webPrograms } from "../../apps/ios/EngineTests/harness/web-start";

const look = (stepS: number, ps: string) => ({ stepS, programs: webPrograms(ps) });

describe("a late start of the phone's web program", () => {
  test("ps is read: the web engine's programs only, their age and processor time in seconds", () => {
    expect(webPrograms("  5693    00:22   0:00.02 com.apple.WebKit\n 5041 02:14 0:31.80 MOSS\n 7 1-02:03:04 1:02.50 com.apple.WebKit\n")).toEqual([
      { pid: 5693, age: 22, cpu: 0.02 }, { pid: 7, age: 93_784, cpu: 62.5 },
    ]);
  });

  test("one that stood 22 s with 0.02 s of processor is late, and stays said once it has started after all (run 52565472261)", () => {
    const late = stoodStill([
      look(23, "5693 00:22 0:00.02 com.apple.WebKit"),
      look(31, "5693 00:30 0:01.17 com.apple.WebKit\n5925 00:10 0:01.14 com.apple.WebKit\n5980 00:07 0:01.20 com.apple.WebKit"),
    ]);
    expect(late && lateStartWords(late)).toBe("the test Mac did not give the web program time: 22 s with 0.02 s of processor");
  });

  test("a page that doesn't load is not: its programs had their second, whatever they waited for afterwards", () => {
    expect(stoodStill([look(5, "10 00:04 0:00.91 com.apple.WebKit"), look(30, "10 00:29 0:00.97 com.apple.WebKit\n11 00:27 0:00.86 com.apple.WebKit")])).toBeUndefined();
  });

  test("nor is one that has only just started, one from before the step, or none at all", () => {
    expect(stoodStill([look(30, "10 00:03 0:00.01 com.apple.WebKit")])).toBeUndefined();
    expect(stoodStill([look(12, "10 05:00 0:00.10 com.apple.WebKit")])).toBeUndefined();
    expect(stoodStill([look(30, "5041 00:29 0:00.01 MOSS")])).toBeUndefined();
  });
});
