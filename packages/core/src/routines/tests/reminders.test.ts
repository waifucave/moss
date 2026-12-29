// The bot's clock and its conversation, without a model or a network.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { routineToolDefs } from "../tool";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { RoutineEngine, routineFilePath, SCHEDULE_LATE_MS, TELL_MS, TRY_AGAIN_MS, type RoutineEngineOptions } from "../engine";

const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });
const MIN = 60_000, HOUR = 60 * MIN, START = Date.UTC(2026, 11, 28, 7);
const BOT = "alpha", ID = "r_reminder";

function setup() {
  const home = mkdtempSync(join(tmpdir(), "moss-reminders-"));
  homes.push(home);
  const clock = new FakeClock({ start: START });
  const state = { online: true, zone: "UTC" };
  const told: string[] = [], ran: string[] = [];
  const bots: RoutineEngineOptions["bots"] = {
    has: () => true,
    wake: async (_, w) => { (w.missed ? told : ran).push(w.text); return "b_alpha"; },
    runSideThread: async (_, r) => {
      ran.push(r.text);
      r.onSession?.("s_test");
      return { routine: r.routine, session: "s_test", startedAt: clock.now(), outcome: "done" };
    },
  };
  const boot = () => new RoutineEngine({
    home, clock, computer: "Studio", bots, watchFiles: false, computerLevel: () => "ask-risky",
    cannot: async () => state.online ? undefined : "internet", userTimeZone: () => state.zone,
  });
  function write(schedule: string, id = ID, extra = "") {
    const path = routineFilePath(home, BOT, id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `---\nid: ${id}\n${extra}triggers:\n  - schedule: "${schedule}"\n---\nRemember ${id}.\n`);
  }
  const pass = async (ms: number) => { clock.advance(ms); await flush(); };
  return { engine: boot(), boot, clock, state, bots, told, ran, write, pass };
}

test("an existing morning routine moves to the new eight o’clock, with no run at the old hour", async () => {
  const { engine, state, write, pass, ran } = setup();
  write("0 8 * * *");
  await engine.start();
  try {
    expect(engine.get(ID)?.nextRunAt).toBe(START + HOUR);
    state.zone = "America/New_York";
    await engine.rescan();
    expect(engine.get(ID)).toMatchObject({ zone: state.zone, nextRunAt: START + 6 * HOUR });
    await pass(HOUR);
    expect(ran).toHaveLength(0);
    await pass(5 * HOUR);
    expect(ran).toHaveLength(1);
  } finally { engine.stop(); }
});

for (const schedule of ["at 2026-12-28 08:00", "0 8 * * *"]) {
  for (const wake of [true, false]) {
    test(`${schedule}: offline at eight, asleep through the retry, told once after the grace (wake callback: ${wake})`, async () => {
      const { engine, clock, state, told, ran, write, pass } = setup();
      write(schedule);
      await engine.start();
      state.online = false;
      await pass(HOUR);
      clock.stall(SCHEDULE_LATE_MS + MIN);
      state.online = true;
      if (wake) await engine.wake();
      await pass(0);
      await pass(TELL_MS);
      await pass(2 * MIN);
      expect(ran).toEqual([]);
      expect(told).toHaveLength(1);
      expect(told[0]).toContain("there was no internet");
      expect(engine.runs(ID).runs.map((r) => r.outcome)).toEqual(["missed"]);
      engine.stop();
    });
  }
}

test("a wake while retrying a daily reminder keeps the retry within the grace", async () => {
  const { engine, clock, state, told, ran, write, pass } = setup();
  write("0 8 * * *");
  await engine.start();
  state.online = false;
  await pass(HOUR);
  clock.stall(MIN);
  state.online = true;
  await engine.wake();
  await pass(TRY_AGAIN_MS);
  await pass(SCHEDULE_LATE_MS);
  expect(ran).toHaveLength(1);
  expect(told).toEqual([]);
  engine.stop();
});

test("after a missed reminder's notice the list and its detail still say that it didn't run", async () => {
  const { engine, clock, told, ran, write, pass } = setup();
  write("at 2026-12-28 08:00");
  clock.stall(2 * HOUR);
  await engine.start();
  await pass(0);
  await pass(TELL_MS);
  expect([told.length, ran.length, engine.list(BOT).length]).toEqual([1, 0, 0]);
  const list = routineToolDefs({ routines: engine, level: () => "ask" }, { bot: BOT }).find((t) => t.name === "ListRoutines")!;
  for (const input of [{}, { id: ID }]) {
    const { text } = await list.run(input) as { text: string };
    expect(text).toContain(ID);
    expect(text).not.toMatch(/ran once/i);
    expect(text).toMatch(/missed/i);
  }
  engine.stop();
});

test("a slot that passed during a deliberate pause is skipped silently even within the grace", async () => {
  const { engine, clock, told, ran, write, pass } = setup();
  write("every 1h");
  await engine.start();
  await engine.edit(ID, BOT, { paused: true });
  clock.stall(HOUR + MIN);
  await engine.edit(ID, BOT, { paused: false });
  await pass(TELL_MS);
  expect(ran).toEqual([]);
  expect(told).toEqual([]);
  expect(engine.runs(ID).runs).toEqual([]);
  await engine.wake();
  await pass(TELL_MS);
  expect([ran.length, told.length]).toEqual([0, 0]);
  expect(engine.get(ID)?.nextRunAt).toBe(START + 2 * HOUR);
  engine.stop();
});

test("a one-time reminder resumed before its time runs then, one resumed after stays silent until rescheduled", async () => {
  for (const delay of [-MIN, 3 * MIN, HOUR]) {
    const { engine, boot, clock, told, ran, write, pass } = setup();
    write("at 2026-12-28 08:00");
    await engine.start();
    await engine.edit(ID, BOT, { paused: true });
    clock.stall(HOUR + delay);
    await engine.edit(ID, BOT, { paused: false });
    await pass(0);
    await pass(TELL_MS);
    expect([ran, told, engine.runs(ID).runs]).toEqual([[], [], []]);
    if (delay < 0) {
      expect(engine.get(ID)?.nextRunAt).toBe(START + HOUR);
      await pass(MIN - TELL_MS);
      expect(ran).toHaveLength(1);
      engine.stop();
      continue;
    }
    expect(engine.get(ID)).toMatchObject({ state: "paused", pausedWhy: expect.stringContaining("while it was paused") });
    expect(engine.get(ID)?.nextRunAt).toBeUndefined();
    engine.stop();
    const again = boot();
    await again.start();
    await pass(TELL_MS);
    const list = routineToolDefs({ routines: again, level: () => "ask" }, { bot: BOT }).find((t) => t.name === "ListRoutines")!;
    expect((await list.run({})).text).toContain("while it was paused");
    expect([ran, told, again.runs(ID).runs]).toEqual([[], [], []]);
    await again.edit(ID, BOT, { schedule: "in 10m" });
    await pass(10 * MIN);
    expect([ran.length, told.length]).toEqual([1, 0]);
    again.stop();
  }
});

test("a resumed coding routine never catches up a deliberate pause at wake or restart", async () => {
  for (const how of ["wake", "restart"]) {
    const { engine, boot, clock, ran, write, pass } = setup();
    write("every 1h", ID, "agent: moss-code\nfolder: home/Studio/shop\n");
    await engine.start();
    await engine.edit(ID, BOT, { paused: true });
    clock.stall(3 * HOUR + 15 * MIN);
    await engine.edit(ID, BOT, { paused: false });
    const after = how === "restart" ? boot() : engine;
    if (after === engine) await engine.wake();
    else { engine.stop(); await after.start(); }
    await pass(0);
    expect([how, ran, after.runs(ID).runs]).toEqual([how, [], []]);
    expect(after.get(ID)?.nextRunAt).toBe(START + 4 * HOUR);
    await pass(45 * MIN);
    expect(ran).toHaveLength(1);
    after.stop();
  }
});

test("a bot switched off and back on keeps its hourly schedule without reporting the gap", async () => {
  const { engine, bots, clock, told, ran, write, pass } = setup();
  write("every 1h");
  await engine.start();
  bots.has = () => false;
  await engine.rescan();
  clock.stall(3 * HOUR + 15 * MIN);
  bots.has = () => true;
  await engine.rescan();
  await pass(TELL_MS);
  expect([ran, told, engine.runs(ID).runs]).toEqual([[], [], []]);
  expect(engine.get(ID)?.nextRunAt).toBe(START + 4 * HOUR);
  await pass(45 * MIN - TELL_MS);
  expect(ran).toHaveLength(1);
  engine.stop();
});

test("one-time reminders beyond the first notice stay due across restart, each told once", async () => {
  const { engine, boot, clock, told, write, pass } = setup();
  const ids = Array.from({ length: 31 }, (_, i) => `r_reminder${i}`);
  for (const id of ids) write("at 2026-12-28 08:00", id);
  clock.stall(2 * HOUR);
  await engine.start();
  await pass(0);
  await pass(TELL_MS);
  await flush(200);
  expect(told).toHaveLength(1);
  expect(told[0]!.match(/Remember r_reminder/g)).toHaveLength(30);
  expect(engine.list(BOT)).toHaveLength(1);
  engine.stop();
  const again = boot();
  await again.start();
  await pass(TELL_MS);
  await pass(2 * MIN);
  expect(told).toHaveLength(2);
  const mentioned = Array.from(told.join("\n").matchAll(/Remember (r_reminder\d+)/g), (m) => m[1]!);
  expect(mentioned.sort()).toEqual(ids.sort());
  expect(again.list(BOT)).toEqual([]);
  expect(again.done(BOT)).toHaveLength(ids.length);
  again.stop();
});

test("a westward move does not repeat the same eight o’clock, even after restart", async () => {
  const { engine, boot, state, write, pass, ran } = setup();
  write("0 8 * * *");
  await engine.start();
  await pass(HOUR);
  expect(ran).toHaveLength(1);
  state.zone = "America/New_York";
  await engine.rescan();
  expect(engine.get(ID)?.nextRunAt).toBe(START + 30 * HOUR);
  engine.stop();
  const next = boot();
  await next.start();
  await pass(5 * HOUR);
  expect(ran).toHaveLength(1);
  await pass(24 * HOUR);
  expect(ran).toHaveLength(2);
  next.stop();
});

test("an eastward move over Monday’s hour tells the bot once, and leaves the next Monday armed", async () => {
  const { engine, state, write, pass, ran, told } = setup();
  write("0 8 * * 1");
  await engine.start();
  state.zone = "Europe/Athens";
  await engine.rescan();
  await pass(TELL_MS);
  expect(told).toHaveLength(1);
  expect(told[0]).toContain("time zone");
  expect(engine.get(ID)?.nextRunAt).toBe(START + 167 * HOUR);
  state.zone = "UTC";
  await engine.rescan();
  await pass(HOUR);
  expect(ran).toHaveLength(0);
  expect(told).toHaveLength(1);
  engine.stop();
});
