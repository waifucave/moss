// The stall watchdog's reading of a running command: a process table that could not be read says nothing, so the session is not called stalled on it (it was: `ps` failing once on a loaded runner read as "no process under the agent").
import { describe, expect, test } from "bun:test";
import { FakeClock, advanceAndSettle, flush } from "../../contracts/fakes/clock";
import { StallWatchdog, type Watched } from "../watchdog";

const STALL = 10 * 60_000;
function session(over: Partial<Watched> = {}): Watched {
  return { lastProgressAt: () => 0, busy: () => true, pid: 4242, runningCommands: () => [{ id: "c1", startedAtWall: 1_000_000 }], ...over };
}
const make = (table: () => Promise<{ pid: number; ppid: number; startedAt: number }[]>) => {
  const clock = new FakeClock();
  clock.advance(STALL + 1);
  return new StallWatchdog({ clock, stallMs: STALL, commandMaxMs: 10 * 60_000, table, wallNow: () => 1_000_500 });
};

describe("a running command and the process table", () => {
  for (const gap of ["sleep", "engine stall"] as const) test(`a busy session gets a new quiet window after ${gap === "sleep" ? "sleep" : "an engine stall"}`, async () => {
    const clock = new FakeClock(), wd = new StallWatchdog({ clock });
    let progress = clock.now(), stopped = 0;
    wd.watch(session({ lastProgressAt: () => progress, pid: 0 }), () => { stopped++; });
    await advanceAndSettle(clock, STALL - 60_000, 60_000);
    if (gap === "sleep") clock.correct(clock.now() + 5 * 3_600_000);
    else clock.stall(5 * 3_600_000);
    clock.advance(gap === "sleep" ? 60_000 : 0);
    await flush();
    expect(stopped).toBe(0);
    await advanceAndSettle(clock, 60_000);
    progress = clock.now();
    await advanceAndSettle(clock, STALL - 60_000, 60_000);
    expect(stopped).toBe(0);
    await advanceAndSettle(clock, 60_000);
    expect(stopped).toBe(1);
    expect(clock.pending()).toBe(0);
  });

  test("a delayed process-table answer cannot stop a session on wake", async () => {
    const clock = new FakeClock(), table = Promise.withResolvers<never[]>();
    const watchdog = new StallWatchdog({ clock, table: () => table.promise, wallNow: () => 1_000_500 });
    let stopped = false;
    const off = watchdog.watch(session(), () => { stopped = true; });
    clock.advance(60_000);
    clock.stall(5 * 3_600_000);
    table.resolve([]);
    await flush();
    expect(stopped).toBe(false);
    off();
    expect(clock.pending()).toBe(0);
  });
  test("a table that cannot be read does not make the session stalled; one that is read and shows no process under the agent does", async () => {
    let fail = true;
    const wd = make(async () => { if (fail) throw new Error("spawn ps EAGAIN"); return []; });
    expect(await wd.stalled(session())).toBe(false); // unreadable: unknown, asked again next time
    fail = false;
    expect(await wd.stalled(session())).toBe(true); // read, and nothing of the command's under the agent
  });

  test("a ps read that fails doesn't make a running command stalled: it is said once, and the next read that works decides", async () => {
    const lines: string[] = [];
    let mode: "fail" | "ok" = "fail";
    const clock = new FakeClock();
    clock.advance(STALL + 1);
    const wd = new StallWatchdog({ clock, stallMs: STALL, commandMaxMs: 10 * 60_000, wallNow: () => 1_000_500, log: (l) => lines.push(l), table: async () => { if (mode === "fail") throw new Error("/bin/ps ended with exit 1"); return [{ pid: 9001, ppid: 4242, startedAt: 1_000_200 }]; } });
    expect(await wd.stalled(session())).toBe(false);
    expect(await wd.stalled(session())).toBe(false);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("could not be read");
    mode = "ok";
    expect(await wd.stalled(session())).toBe(false);
  });

  test("a readable table with the command's process under the agent is progress", async () => {
    const wd = make(async () => [{ pid: 9001, ppid: 4242, startedAt: 1_000_200 }]);
    expect(await wd.stalled(session())).toBe(false);
  });

  test("a command past its own limit is stalled whatever the table says (an unreadable table cannot hold a session for ever)", async () => {
    const clock = new FakeClock();
    clock.advance(STALL + 1);
    const wd = new StallWatchdog({ clock, stallMs: STALL, commandMaxMs: 10 * 60_000, table: async () => { throw new Error("EAGAIN"); }, wallNow: () => 1_000_000 + 11 * 60_000 });
    expect(await wd.stalled(session())).toBe(true);
  });
});
