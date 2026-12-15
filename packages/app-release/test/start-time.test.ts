import { describe, expect, test } from "bun:test";
import { MAX_PER_STEP, StartClock } from "../src/start-time";

describe("the start's timing lines", () => {
  test("a moment says its milliseconds since the process started", () => {
    const lines: string[] = [];
    let now = 1_000;
    const clock = new StartClock((l) => lines.push(l), 400, () => now);
    clock.at("ready");
    now = 2_250;
    clock.at("window loaded");
    expect(lines).toEqual(["start-time: ready at 600 ms", "start-time: window loaded at 1850 ms"]);
  });

  test("a timed step says how long it took and when it ended, whether it resolved or threw", async () => {
    const lines: string[] = [];
    let now = 0;
    const clock = new StartClock((l) => lines.push(l), 0, () => now);
    expect(await clock.time("engine install", async () => { now += 1_234; return 7; })).toBe(7);
    await expect(clock.time("autostart start", async () => { now += 40; throw new Error("no"); })).rejects.toThrow("no");
    clock.took("answer key read and signed", 12.4);
    expect(lines).toEqual([
      "start-time: engine install took 1234 ms (done at 1234 ms)",
      "start-time: autostart start took 40 ms (done at 1274 ms)",
      "start-time: answer key read and signed took 12 ms (done at 1274 ms)",
    ]);
  });

  test("a launcher's three commands are timed and answer as before", async () => {
    const lines: string[] = [];
    let now = 0;
    const clock = new StartClock((l) => lines.push(l), 0, () => now);
    const l = clock.launcher({
      status: async () => { now += 5; return { registered: true }; },
      enable: async () => { now += 6; return { ok: true, code: 0, out: "" }; },
      start: async () => { now += 7; return { ok: false, code: 1, out: "x" }; },
    });
    expect(await l.status()).toEqual({ registered: true });
    expect(await l.enable()).toEqual({ ok: true, code: 0, out: "" });
    expect(await l.start()).toEqual({ ok: false, code: 1, out: "x" });
    expect(lines).toEqual([
      "start-time: autostart status took 5 ms (done at 5 ms)",
      "start-time: autostart enable took 6 ms (done at 11 ms)",
      "start-time: autostart start took 7 ms (done at 18 ms)",
    ]);
  });

  test("each step is said at most a few times in a run (an engine down for an hour adds a handful of lines)", () => {
    const lines: string[] = [];
    const clock = new StartClock((l) => lines.push(l), 0, () => 0);
    for (let i = 0; i < 50; i++) clock.at("pair reconnecting");
    clock.at("pair connected");
    expect(lines.filter((l) => l.startsWith("start-time: pair reconnecting")).length).toBe(MAX_PER_STEP);
    expect(lines.at(-1)).toBe("start-time: pair connected at 0 ms");
  });
});
