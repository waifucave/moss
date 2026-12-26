// A routine that runs once, on fake bots and a fake clock in temp homes: at its moment, never twice (a restart, a copy on another environment), late when this
// environment was away, and out of the list when it is done, with its run still readable.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RoutineRunView } from "@waifucave/moss-protocol";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import type { SideThreadRun } from "../../bots/service";
import { RoutineEngine, routineFilePath, type RoutineEngineOptions } from "../engine";
import { fixedSchedule, onceAt, parseWhen } from "../once";

const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
const MIN = 60_000, HOUR = 60 * MIN, START = Date.parse("2026-12-27T07:00:00Z"), ID = "r_onceonce";
const newHome = () => { const h = mkdtempSync(join(tmpdir(), "moss-routines-once-")); homes.push(h); return h; };
const file = (home: string) => routineFilePath(home, "alpha", "r");
function write(home: string, when = "at 2026-12-27T08:00:00Z", more = ""): void {
  mkdirSync(join(file(home), ".."), { recursive: true });
  writeFileSync(file(home), `---\nid: ${ID}\nname: Pizza\nmissed: skip\n${more}triggers:\n  - schedule: "${when}"\n---\nRemind them of the pizza.\n`);
}
function engineOn(home: string, clock: FakeClock, o: { refuses?: () => boolean; holds?: boolean; internet?: RoutineEngineOptions["internet"] } = {}) {
  const runs: SideThreadRun[] = [];
  let end: (() => void) | undefined;
  const engine = new RoutineEngine({
    home, computer: "Studio", clock, computerLevel: () => "ask-risky", watchFiles: false, userTimeZone: () => "Europe/Berlin", ...(o.internet === undefined ? {} : { internet: o.internet }),
    bots: { has: () => true, runSideThread: async (_b: string, run: SideThreadRun): Promise<RoutineRunView> => {
      if (o.refuses?.() === true) throw new Error("the bots are paused");
      runs.push(run);
      run.onSession?.("s_1");
      if (o.holds === true) await new Promise<void>((r) => { end = r; });
      return { routine: run.routine, session: "s_1", startedAt: clock.now(), endedAt: clock.now(), outcome: "done", summary: "Told them." };
    } },
  });
  return { engine, runs, end: () => end!() };
}
const settle = async () => { for (let i = 0; i < 4; i++) { await flush(); await new Promise((r) => setImmediate(r)); } };

test("a moment as it is given, kept as the moment itself", () => {
  expect(fixedSchedule("in 20m", START, "Europe/Berlin")).toBe("at 2026-12-27T07:20:00Z");
  expect(fixedSchedule("at 2026-12-27 09:00", START, "Europe/Berlin")).toBe("at 2026-12-27T08:00:00Z");
  expect(fixedSchedule("at 2026-12-27T09:00:00+01:00", START, "UTC")).toBe("at 2026-12-27T08:00:00Z");
  expect(fixedSchedule("every 15m", START, "UTC")).toBe("every 15m");
  // The hour the zone skips in spring is the one after it.
  expect(new Date(onceAt(parseWhen("at 2027-03-28 02:30") as never, "Europe/Berlin")).toISOString()).toBe("2027-03-28T01:30:00.000Z");
  for (const [text, why] of [["at 2026-12-26 09:00", "passed"], ["at 2026-02-30 09:00", "isn't a moment"], ["in a while", "in 20m"], ["at noon", "isn't a moment"], ["in 9000d", "five years"]] as const) expect(() => fixedSchedule(text, START, "UTC")).toThrow(why);
});

describe("a routine that runs once", () => {
  test("runs at its moment, goes from the list with its file, and its run stays readable", async () => {
    const home = newHome(), clock = new FakeClock({ start: START }), w = engineOn(home, clock);
    write(home);
    await w.engine.start();
    expect(w.engine.list("alpha")[0]).toMatchObject({ id: ID, state: "active", nextRunAt: START + HOUR });
    clock.advance(HOUR - 1); await settle();
    expect(w.runs).toHaveLength(0);
    clock.advance(1); await settle();
    expect(w.runs.map((r) => r.text)).toEqual(["Remind them of the pizza.\n"]);
    expect([w.engine.list("alpha"), existsSync(file(home))]).toEqual([[], false]);
    expect(w.engine.done("alpha")).toEqual([{ id: ID, name: "Pizza", at: START + HOUR }]);
    expect(w.engine.runs(ID).runs).toMatchObject([{ session: "s_1", outcome: "done", summary: "Told them." }]);
    clock.advance(48 * HOUR); await settle();
    expect(w.runs).toHaveLength(1);
    w.engine.stop();
  });

  test("one missed while this environment was off or asleep runs as it is back, late, and is told to say so", async () => {
    for (const how of ["off", "asleep"] as const) {
      const home = newHome(), clock = new FakeClock({ start: START }), w = engineOn(home, clock);
      write(home);
      if (how === "asleep") { await w.engine.start(); clock.stall(4 * HOUR); await w.engine.wake(); } else { clock.stall(4 * HOUR); await w.engine.start(); }
      clock.advance(0); await settle();
      expect([how, w.runs.length]).toEqual([how, 1]);
      expect(w.runs[0]!.text).toContain("3 h 0 min late");
      expect(w.runs[0]!.text).toContain("Say so");
      clock.advance(HOUR); await settle();
      expect(w.runs).toHaveLength(1);
      w.engine.stop();
    }
  });

  test("a restart while it runs doesn't run it again, and neither does an environment its file came to", async () => {
    const home = newHome(), clock = new FakeClock({ start: START }), w = engineOn(home, clock, { holds: true });
    write(home);
    await w.engine.start();
    clock.advance(HOUR); await settle();
    expect(w.runs).toHaveLength(1);
    const kept = readFileSync(file(home), "utf8");
    expect(kept).toContain('ran: "2026-12-27T08:00:00.000Z"');
    w.engine.stop();
    const again = engineOn(home, clock);
    await again.engine.start(); clock.advance(HOUR); await settle();
    expect([again.runs, again.engine.list("alpha")]).toEqual([[], []]);
    expect(again.engine.runs(ID).runs).toMatchObject([{ outcome: "failed", summary: "This environment stopped while it ran." }]);
    again.engine.stop();
    const other = newHome(), there = engineOn(other, clock);
    mkdirSync(join(file(other), ".."), { recursive: true });
    writeFileSync(file(other), kept);
    await there.engine.start(); clock.advance(HOUR); await settle();
    expect([there.runs, there.engine.runs(ID).runs]).toEqual([[], []]);
    there.engine.stop();
  });

  test("one that couldn't begin stays due and begins as soon as it can; nothing is written down of the tries", async () => {
    let paused = true;
    const home = newHome(), clock = new FakeClock({ start: START }), w = engineOn(home, clock, { refuses: () => paused });
    write(home);
    await w.engine.start();
    for (let i = 0; i < 70; i++) { clock.advance(MIN); await settle(); }
    expect([w.engine.runs(ID).runs, w.engine.list("alpha").length]).toEqual([[], 1]);
    paused = false;
    clock.advance(MIN); await settle();
    expect(w.runs).toHaveLength(1);
    expect(w.runs[0]!.text).toContain("late");
    w.engine.stop();
  });

  test("with no internet it waits, also where the person's setting skips a run then", async () => {
    let none = true, back: (() => void) | undefined;
    const home = newHome(), clock = new FakeClock({ start: START }), w = engineOn(home, clock, { internet: { rule: () => "skip", local: () => false, none: async () => none, whenBack: (_b, _m, fn) => { back = fn; } } });
    write(home);
    await w.engine.start();
    clock.advance(HOUR); await settle();
    expect([w.runs.length, w.engine.list("alpha")[0]!.waitsForInternet]).toEqual([0, true]);
    none = false; back!(); await settle();
    clock.advance(5 * MIN); await settle();
    expect([w.runs.length, w.engine.list("alpha")]).toEqual([1, []]);
    w.engine.stop();
  });

  test("another moment for it is kept as the moment itself; one with a webhook too stays for that", async () => {
    const home = newHome(), clock = new FakeClock({ start: START }), w = engineOn(home, clock);
    write(home);
    await w.engine.start();
    expect((await w.engine.edit(ID, "alpha", { schedule: "in 30m" })).nextRunAt).toBe(START + 30 * MIN);
    expect(readFileSync(file(home), "utf8")).toContain("at 2026-12-27T07:30:00Z");
    await expect(w.engine.edit(ID, "alpha", { schedule: "at 2026-12-01 09:00" })).rejects.toThrow("passed");
    writeFileSync(file(home), readFileSync(file(home), "utf8").replace("triggers:\n", "triggers:\n  - webhook: true\n"));
    await w.engine.rescan();
    clock.advance(30 * MIN); await settle();
    expect([w.runs.length, w.engine.list("alpha").map((r) => r.nextRunAt)]).toEqual([1, [undefined]]);
    clock.advance(HOUR); await settle();
    expect(w.runs).toHaveLength(1);
    w.engine.stop();
  });
});
