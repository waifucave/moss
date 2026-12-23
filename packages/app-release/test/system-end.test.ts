import { describe, expect, test } from "bun:test";
import { childrenByProc, endedByProc, HELPERS_LOOK_MS, leaveAtSignal } from "../src/system-end";

function leave(o: { platform?: NodeJS.Platform; endsAfterMs?: number; helpers?: number[]; children?: number[] }): { how: string; did: string[]; stood: number } {
  const did: string[] = [];
  let stood = 0;
  const how = leaveAtSignal({
    platform: o.platform ?? "linux", helpers: o.helpers ?? [11, 12, 13], children: () => o.children ?? [],
    exit: () => did.push("exit"), end: () => did.push("end"),
    ended: (pid) => pid === 12 && o.endsAfterMs !== undefined && stood >= o.endsAfterMs, still: (ms) => { stood += ms; },
  });
  return { how, did, stood };
}

describe("an app that a signal ends", () => {
  test("a logout on Linux ends the helpers with it: it ends on the spot, also when they go a moment later", () => {
    expect(leave({ endsAfterMs: 0 })).toEqual({ how: "with its helpers", did: ["end"], stood: 0 });
    expect(leave({ endsAfterMs: 40 })).toEqual({ how: "with its helpers", did: ["end"], stood: 40 });
  });
  test("a helper that ended is off Chromium's list already, its successor on it: what started them is seen as ended (canvas-app, run 51336172127)", () => {
    expect(leave({ helpers: [21, 22], children: [12, 23], endsAfterMs: 0 })).toEqual({ how: "with its helpers", did: ["end"], stood: 0 });
  });
  test("the processes it started, by /proc; none where that can't be read", () => {
    expect(childrenByProc((p) => (p === "/proc/7/task/7/children" ? "11 12 " : ""), 7)).toEqual([11, 12]);
    expect(childrenByProc(() => { throw new Error("ENOENT"); }, 7)).toEqual([]);
  });
  test("the app alone was told to end: it leaves the ordinary way after one short look", () => {
    const r = leave({});
    expect(r).toMatchObject({ how: "alone", did: ["exit"] });
    expect(r.stood).toBeLessThanOrEqual(HELPERS_LOOK_MS + 10);
  });
  test("on a Mac and on Windows it leaves the ordinary way at once", () => {
    for (const platform of ["darwin", "win32"] as const) expect(leave({ platform, endsAfterMs: 0 })).toEqual({ how: "alone", did: ["exit"], stood: 0 });
  });
  test("a process has ended when it is gone or a zombie, whatever its name holds", () => {
    const of = (text: string) => endedByProc(7, () => text);
    expect(of("7 (electron) S 1 7 7")).toBe(false);
    expect(of("7 (electron) Z 1 7 7")).toBe(true);
    expect(of("7 (a) Z (b) S 1 7 7")).toBe(false);
    expect(endedByProc(7, () => { throw new Error("ENOENT"); })).toBe(true);
  });
});
