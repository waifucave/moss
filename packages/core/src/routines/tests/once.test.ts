// A routine that runs once, on fake bots and a fake clock in temp homes: at its moment, never twice (a restart, a copy on another environment), missed when this
// environment was away, and out of the list when it is done, with its run still readable.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RoutineRunView } from "@waifucave/moss-protocol";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import type { SideThreadRun } from "../../bots/service";
import { RoutineEngine, routineFilePath } from "../engine";
import { nextRunInZone, parseSpec } from "../zone";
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
function engineOn(home: string, clock: FakeClock, o: { refuses?: () => boolean; holds?: boolean; } = {}) {
  const runs: SideThreadRun[] = [];
  let end: (() => void) | undefined;
  const engine = new RoutineEngine({
    home, computer: "Studio", clock, computerLevel: () => "ask-risky", watchFiles: false, userTimeZone: () => "Europe/Berlin",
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

test("a written offset doesn't move an impossible day into the next month", () => {
  expect(fixedSchedule("at 2028-02-29T23:30:00-03:00", START, "UTC")).toBe("at 2028-03-01T02:30:00Z");
  for (const date of ["2027-02-29T09:00:00Z", "2027-04-31T23:30:00-03:00", "2027-02-29 09:00"]) {
    expect(() => fixedSchedule(`at ${date}`, START, "UTC")).toThrow("isn't a moment");
  }
});

test("cron skips a missing hour, uses the first repeated hour and waits for a real 31st", () => {
  const next = (spec: string, from: string) => new Date(nextRunInZone(parseSpec(spec), Date.parse(from), "Europe/Berlin")).toISOString();
  expect(next("30 2 * * *", "2027-03-27T01:30:00Z")).toBe("2027-03-29T00:30:00.000Z");
  const first = next("30 2 * * *", "2027-10-30T00:30:00Z");
  expect(first).toBe("2027-10-31T00:30:00.000Z");
  expect(next("30 2 * * *", first)).toBe("2027-11-01T01:30:00.000Z");
  expect(next("0 9 31 * *", "2027-01-31T08:00:00Z")).toBe("2027-03-31T07:00:00.000Z");
});

describe("a routine that runs once", () => {
  test("a short pause, a zone edit and a change to another trigger keep the next interval", async () => {
    const home = newHome(), clock = new FakeClock({ start: START }), w = engineOn(home, clock);
    write(home, "every 24h");
    await w.engine.start();
    clock.advance(24 * HOUR); await settle();
    expect(w.runs).toHaveLength(1);
    clock.advance(23 * HOUR + 30 * MIN); await settle();
    await w.engine.edit(ID, "alpha", { paused: true });
    clock.advance(15 * MIN); await settle();
    const due = START + 48 * HOUR;
    expect((await w.engine.edit(ID, "alpha", { paused: false })).nextRunAt).toBe(due);
    write(home, "every 24h", "timezone: Asia/Tokyo\n");
    await w.engine.rescan();
    expect(w.engine.get(ID)?.nextRunAt).toBe(due);
    const daily = readFileSync(file(home), "utf8");
    writeFileSync(file(home), daily.replace("triggers:\n", "triggers:\n  - schedule: every 7d\n"));
    await w.engine.rescan();
    expect(w.engine.get(ID)?.nextRunAt).toBe(due);
    w.engine.stop();
    const again = engineOn(home, clock);
    await again.engine.start();
    expect(again.engine.get(ID)?.nextRunAt).toBe(due);
    clock.advance(15 * MIN); await settle();
    expect(again.runs).toHaveLength(1);
    again.engine.stop();
  });

  test("a restart keeps missed slots from a pause once and none from before a schedule change", async () => {
    for (const change of ["resume", "edit"]) {
      const home = newHome(), clock = new FakeClock({ start: START }), w = engineOn(home, clock);
      write(home, change === "resume" ? "every 1h" : "every 6h");
      await w.engine.start();
      if (change === "resume") await w.engine.edit(ID, "alpha", { paused: true });
      clock.advance(2 * HOUR);
      await settle();
      const next = await w.engine.edit(ID, "alpha", change === "resume" ? { paused: false } : { schedule: "every 1h" });
      expect(next.nextRunAt).toBe(clock.now() + HOUR);
      w.engine.stop();
      const again = engineOn(home, clock);
      await again.engine.start();
      await settle();
      const missed = again.engine.runs(ID).runs;
      expect(missed.map((r) => r.outcome)).toEqual(change === "resume" ? ["missed"] : []);
      if (change === "resume") expect(missed[0]?.summary).toContain("2 runs didn't happen");
      clock.advance(HOUR);
      await settle();
      expect(again.runs).toHaveLength(1);
      again.engine.stop();
    }
  });

  test("changing a moved routine to a local time reads it in the person's current zone", async () => {
    const home = newHome(), clock = new FakeClock({ start: START }), w = engineOn(home, clock);
    write(home, "0 9 * * *", "timezone: America/New_York\n");
    await w.engine.start();
    expect(w.engine.get(ID)?.zone).toBe("America/New_York");
    const changed = await w.engine.edit(ID, "alpha", { schedule: "at 2026-12-27 09:00" });
    expect(changed.zone).toBeUndefined();
    expect(changed.nextRunAt).toBe(START + HOUR);
    clock.advance(HOUR);
    await settle();
    expect(w.runs).toHaveLength(1);
    w.engine.stop();
  });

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

  test("one missed while this environment was off or asleep never runs: it is written down as missed and gone from the list; a coding one runs as it is back, late, and is told to say so", async () => {
    for (const how of ["off", "asleep"] as const) for (const coding of [false, true]) {
      const home = newHome(), clock = new FakeClock({ start: START }), w = engineOn(home, clock);
      write(home, undefined, coding ? "agent: moss-code\nfolder: home/Studio/shop\n" : "");
      if (how === "asleep") { await w.engine.start(); clock.stall(4 * HOUR); await w.engine.wake(); } else { clock.stall(4 * HOUR); await w.engine.start(); }
      clock.advance(0); await settle();
      expect([how, coding, w.runs.length, w.engine.runs(ID).runs.map((r) => r.outcome), w.engine.list("alpha")]).toEqual([how, coding, coding ? 1 : 0, [coding ? "done" : "missed"], []]);
      if (coding) for (const words of ["3 h 0 min late", "Say so"]) expect(w.runs[0]!.text).toContain(words);
      clock.advance(HOUR); await settle();
      expect(w.runs).toHaveLength(coding ? 1 : 0);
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

  test("one that couldn't begin is tried again for five minutes, and is missed then; a coding one stays due", async () => {
    for (const [coding, minutes, runs] of [[false, 3, 1], [false, 10, 0], [true, 10, 1]] as const) {
      let paused = true;
      const home = newHome(), clock = new FakeClock({ start: START }), w = engineOn(home, clock, { refuses: () => paused });
      write(home, undefined, coding ? "agent: moss-code\nfolder: home/Studio/shop\n" : "");
      await w.engine.start();
      clock.advance(HOUR); await settle();
      for (let i = 0; i < 2 * minutes; i++) { clock.advance(MIN / 2); await settle(); }
      paused = false;
      clock.advance(MIN); await settle();
      expect([coding, minutes, w.runs.length, w.engine.runs(ID).runs.map((r) => r.outcome)]).toEqual([coding, minutes, runs, [runs === 1 ? "done" : "missed"]]);
      w.engine.stop();
    }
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
