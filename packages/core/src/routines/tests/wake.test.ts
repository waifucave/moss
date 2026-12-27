// A routine's schedule after the computer sleeps (the late-timer check and `wake()`, one grace: SCHEDULE_LATE_MS), on
// fake bots and a fake clock in temp homes. `clock.stall` is the sleep: time passes and nothing fires.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RoutineRunView } from "@waifucave/moss-protocol";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import type { SideThreadRun } from "../../bots/service";
import { RoutineEngine, routineFilePath, SCHEDULE_LATE_MS, WEBHOOK_LATE_MS } from "../engine";

const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

const HOUR = 3_600_000;
const MIN = 60_000;

function setup(frontmatter: string, extra: { watchSleep?: (onWake: () => void) => () => void; secrets?: MemorySecretStore } = {}) {
  const home = mkdtempSync(join(tmpdir(), "moss-routines-wake-"));
  homes.push(home);
  const clock = new FakeClock({ start: Date.parse("2026-11-06T07:00:00Z") });
  const path = routineFilePath(home, "alpha", "r");
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `---\n${frontmatter}\n---\nDo the thing.\n`);
  const runs: SideThreadRun[] = [];
  const engine = new RoutineEngine({
    home, computer: "Studio", clock, computerLevel: () => "ask-risky", watchFiles: false, userTimeZone: () => "UTC",
    bots: {
      has: () => true,
      runSideThread: async (_b: string, run: SideThreadRun): Promise<RoutineRunView> => {
        runs.push(run);
        return { routine: run.routine, session: "s_1", startedAt: 1, endedAt: 2, outcome: "done", summary: "Done." };
      },
    },
    ...(extra.watchSleep ? { watchSleep: extra.watchSleep } : {}), ...(extra.secrets ? { secrets: extra.secrets } : {}),
  });
  const outcomes = (id: string) => engine.runs(id).runs.map((r) => r.outcome).reverse();
  return { engine, clock, runs, outcomes };
}

const ID = "r_wakewake";
const hourly = (missed: "skip" | "run-once") => `id: ${ID}\n${missed === "run-once" ? "agent: moss-code\nfolder: home/Studio/shop\n" : ""}missed: ${missed}\ntriggers:\n  - schedule: every 1h`;

describe("a routine's schedule after the environment sleeps", () => {
  test("wake: a skip routine whose time passed during the sleep does not run and is recorded missed", async () => {
    const t = setup(hourly("skip"));
    await t.engine.start();
    t.clock.stall(3 * HOUR);
    await t.engine.wake();
    await flush();
    expect(t.runs).toHaveLength(0);
    expect(t.outcomes(ID)).toEqual(["missed"]);
    t.clock.advance(0);
    await flush();
    expect(t.runs).toHaveLength(0);
    t.engine.stop();
  });

  test("wake: a run-once routine runs once after a sleep that spanned several slots, then keeps its schedule", async () => {
    const t = setup(hourly("run-once"));
    await t.engine.start();
    t.clock.stall(5 * HOUR);
    await t.engine.wake();
    await flush();
    t.clock.advance(0);
    await flush();
    expect(t.runs).toHaveLength(1);
    t.clock.advance(HOUR);
    await flush();
    expect(t.runs).toHaveLength(2);
    t.engine.stop();
  });

  test("a cron routine that slept through several slots runs once", async () => {
    const t = setup(`id: ${ID}\nagent: moss-code\nfolder: home/Studio/shop\ntriggers:\n  - schedule: "*/10 * * * *"`);
    await t.engine.start();
    t.clock.stall(2 * HOUR);
    t.clock.advance(0);
    await flush();
    expect(t.runs).toHaveLength(1);
    t.clock.advance(10 * MIN);
    await flush();
    expect(t.runs).toHaveLength(2);
    t.engine.stop();
  });

  test("timer then wake: one result for a skip routine, one run for a run-once routine", async () => {
    for (const [rule, runs, outcomes] of [["skip", 0, ["missed"]], ["run-once", 1, ["done"]]] as const) {
      const t = setup(hourly(rule));
      await t.engine.start();
      t.clock.stall(3 * HOUR);
      t.clock.advance(0);
      await flush();
      await t.engine.wake();
      await flush();
      t.clock.advance(0);
      await flush();
      expect(t.runs).toHaveLength(runs);
      expect(t.outcomes(ID)).toEqual([...outcomes]);
      t.engine.stop();
    }
  });

  test("wake then timer: one result for a skip routine, one run for a run-once routine", async () => {
    for (const [rule, runs, outcomes] of [["skip", 0, ["missed"]], ["run-once", 1, ["done"]]] as const) {
      const t = setup(hourly(rule));
      await t.engine.start();
      t.clock.stall(3 * HOUR);
      await t.engine.wake();
      await flush();
      t.clock.advance(0);
      await flush();
      expect(t.runs).toHaveLength(runs);
      expect(t.outcomes(ID)).toEqual([...outcomes]);
      t.engine.stop();
    }
  });

  test("a timer late by less than the grace runs normally, even for a skip routine", async () => {
    const t = setup(hourly("skip"));
    await t.engine.start();
    t.clock.advance(HOUR - 1);
    t.clock.stall(SCHEDULE_LATE_MS - 1);
    t.clock.advance(0);
    await flush();
    expect(t.runs).toHaveLength(1);
    expect(t.outcomes(ID)).toEqual(["done"]);
    t.engine.stop();
  });

  test("a timer late by exactly the grace runs as on time, even for a skip routine", async () => {
    const t = setup(hourly("skip"));
    await t.engine.start();
    t.clock.advance(HOUR - 1);
    t.clock.stall(SCHEDULE_LATE_MS);
    t.clock.advance(0);
    await flush();
    expect(t.runs).toHaveLength(1);
    expect(t.outcomes(ID)).toEqual(["done"]);
    t.engine.stop();
  });

  test("a timer late by more than the grace follows the missed rule: skip records missed, run-once runs once, neither repeats", async () => {
    const skip = setup(hourly("skip"));
    await skip.engine.start();
    skip.clock.advance(HOUR - 1);
    skip.clock.stall(SCHEDULE_LATE_MS + 2);
    skip.clock.advance(0);
    await flush();
    expect(skip.runs).toHaveLength(0);
    expect(skip.outcomes(ID)).toEqual(["missed"]);
    skip.engine.stop();

    const once = setup(hourly("run-once"));
    await once.engine.start();
    once.clock.advance(HOUR - 1);
    once.clock.stall(SCHEDULE_LATE_MS + 2);
    once.clock.advance(0);
    await flush();
    expect(once.runs).toHaveLength(1);
    once.engine.stop();
  });

  test("a wake under the grace after a slot runs it as on time, even for a skip routine", async () => {
    const t = setup(hourly("skip"));
    await t.engine.start();
    t.clock.advance(HOUR - 1);
    t.clock.stall(SCHEDULE_LATE_MS - 1);
    await t.engine.wake();
    await flush();
    t.clock.advance(0);
    await flush();
    expect(t.runs).toHaveLength(1);
    expect(t.outcomes(ID)).toEqual(["done"]);
    t.engine.stop();
  });

  test("wake: a routine whose file did not change is armed again from now", async () => {
    const t = setup(hourly("skip"));
    await t.engine.start();
    const before = t.engine.get(ID)!.nextRunAt!;
    t.clock.stall(3 * HOUR);
    await t.engine.wake();
    const after = t.engine.get(ID)!.nextRunAt!;
    expect(after).toBe(t.clock.now() + HOUR);
    expect(after).toBeGreaterThan(before);
    t.engine.stop();
  });

  test("the sleep source the engine is given calls wake, and stop lets it go", async () => {
    let wake: (() => void) | undefined;
    let released = false;
    const t = setup(hourly("skip"), { watchSleep: (fn) => { wake = fn; return () => { released = true; }; } });
    await t.engine.start();
    t.clock.stall(3 * HOUR);
    wake!();
    await flush();
    expect(t.outcomes(ID)).toEqual(["missed"]);
    t.engine.stop();
    expect(released).toBe(true);
  });

  test("a late webhook still follows the missed rule, by the same five minutes", async () => {
    expect(SCHEDULE_LATE_MS).toBe(WEBHOOK_LATE_MS);
    const secrets = new MemorySecretStore();
    const t = setup(`id: ${ID}\nmissed: skip\ntriggers:\n  - webhook: true`, { secrets });
    await t.engine.start();
    const key = await t.engine.webhook(ID);
    expect(await t.engine.receiveWebhook({ routine: ID, key: key.key, body: "{}", receivedAt: t.clock.now() - SCHEDULE_LATE_MS - 1 })).toBe("missed");
    expect(await t.engine.receiveWebhook({ routine: ID, key: key.key, body: "{}", receivedAt: t.clock.now() - MIN })).toBe("accepted");
    t.engine.stop();
  });
});
