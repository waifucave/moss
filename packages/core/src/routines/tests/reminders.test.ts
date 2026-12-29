// The bot's clock and its conversation, without a model or a network.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
