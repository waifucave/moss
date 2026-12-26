// What comes for a routine while its run is going (`calls.ts`): a webhook or a plugin's trigger that carries something waits, and one run begins afterwards with
// all of it, in order. The clock's times are passed over as they were.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RoutineRunView } from "@waifucave/moss-protocol";
import { removeTemps, tempDir } from "../../bots/tests/fixtures";
import type { SideThreadRun } from "../../bots/service";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { CALLS_CHARS, CALLS_MOST, callsText, withCall, type WaitingCalls } from "../calls";
import { PLUGIN_FIRES_PER_HOUR, RoutineEngine, routineFilePath } from "../engine";

afterEach(() => removeTemps());
const ID = "r_deploys1";

function world(home = tempDir()) {
  const clock = new FakeClock({ start: Date.UTC(2026, 11, 26, 12) }), runs: (SideThreadRun & { end(): Promise<void> })[] = [], file = routineFilePath(home, "alpha", "deploys");
  const write = (more = "") => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `---\nid: ${ID}\nname: Deploys\n${more}triggers:\n  - webhook: true\n  - type: page\n    url: x\n  - schedule: every 1h\n---\nLook at it.\n`); };
  write();
  const make = () => new RoutineEngine({
    home, computer: "Studio", clock, computerLevel: () => "ask-risky", watchFiles: false, userTimeZone: () => "UTC", webhooksAvailable: () => true, triggerOwners: () => ["moss/trigger-page"],
    bots: { has: () => true, runSideThread: (_bot, run) => new Promise<RoutineRunView>((done) => {
      const at = clock.now();
      runs.push({ ...run, end: async () => { done({ routine: run.routine, session: `s_${runs.length}`, startedAt: at, endedAt: clock.now(), outcome: "done", summary: "Done." }); await flush(); await flush(); } });
    }) },
  });
  let n = 0;
  const w = {
    home, clock, runs, file, write, engine: make(),
    hook: async (body: string) => { const r = await w.engine.deliverWebhook({ ingress: "i", id: `d${++n}`, routine: ID, receivedAt: clock.now(), body }); await flush(); return r; },
    page: (text: string) => w.engine.fire(ID, "page", { pluginId: "moss/trigger-page", name: "Page trigger" }, text, { detach: true }),
    /** The engine stops as it is, its run cut off, and starts again. */
    again: async () => { w.engine.stop(); w.engine = make(); await w.engine.start(); await flush(); },
  };
  return w;
}

describe("calls that come while a run is going", () => {
  test("wait, and start one run afterwards with all of them, in order and with their times; the run says how many", async () => {
    const w = world();
    await w.engine.start();
    await w.hook("first deploy");
    expect(w.runs).toHaveLength(1);
    w.clock.advance(60_000);
    expect(await w.hook("second deploy")).toBe("accepted");
    w.clock.advance(60_000);
    await w.page("the page changed");
    await w.hook("third deploy");
    expect(w.runs).toHaveLength(1);
    await w.runs[0]!.end();
    expect(w.runs).toHaveLength(2);
    const text = w.runs[1]!.text;
    expect(text).toContain("[3 calls came while your last run was still going. Here they are in order, for this one run.]");
    const at = ["second deploy", "the page changed", "third deploy"].map((s) => text.indexOf(s));
    expect(at.every((x, i) => x > 0 && (i === 0 || x > at[i - 1]!))).toBe(true);
    expect(text).not.toContain("first deploy");
    expect(text.match(/Untrusted outside content/g)).toHaveLength(3);
    await w.runs[1]!.end();
    expect(w.runs).toHaveLength(2);
    expect(w.engine.runs(ID).runs.map((r) => r.summary)).toEqual(["3 calls together: Done.", "Done."]);
    w.engine.stop();
  });

  test("the clock's time that comes meanwhile is passed over, as before", async () => {
    const w = world();
    await w.engine.start();
    await w.hook("deploy");
    w.clock.advance(3 * 3_600_000);
    await flush();
    await w.runs[0]!.end();
    expect(w.runs).toHaveLength(1);
    expect(w.engine.runs(ID).runs[0]!.summary).toContain("came while it ran and started nothing");
    w.engine.stop();
  });

  test("they are there after the engine stopped in the middle of the run, and are told once", async () => {
    const w = world();
    await w.engine.start();
    await w.hook("first deploy");
    await w.hook("second deploy");
    await w.again();
    expect(w.runs).toHaveLength(2);
    expect(w.runs[1]!.text).toMatch(/\[This came at 2026-12-26 12:00.*, while your last run was still going\.\]/);
    expect(w.runs[1]!.text).toContain("second deploy");
    await w.runs[1]!.end();
    await w.again();
    expect(w.runs).toHaveLength(2);
    w.engine.stop();
  });

  test("a routine that is paused or removed meanwhile hears of none", async () => {
    for (const how of ["pause", "remove"] as const) {
      const w = world();
      await w.engine.start();
      await w.hook("first");
      await w.hook("second");
      if (how === "pause") await w.engine.edit(ID, "alpha", { paused: true }); else rmSync(w.file);
      await w.engine.rescan();
      await w.runs[0]!.end();
      if (how === "pause") await w.engine.edit(ID, "alpha", { paused: false });
      await flush();
      expect([how, w.runs.length]).toEqual([how, 1]);
      expect(readFileSync(join(w.home, "transcripts", "routines", "state.json"), "utf8")).not.toContain("second");
      w.engine.stop();
    }
  });

  test("the run they start is one toward the hour's cap of a plugin's trigger", async () => {
    const w = world();
    await w.engine.start();
    await w.page("0");
    for (let i = 1; i <= PLUGIN_FIRES_PER_HOUR; i++) { await w.page(`${i}`); await w.page(`${i} again`); await w.runs.at(-1)!.end(); }
    await expect(w.page("one more")).rejects.toThrow("is paused");
    expect([w.runs.length, w.engine.get(ID)!.state]).toEqual([PLUGIN_FIRES_PER_HOUR, "paused"]);
    w.engine.stop();
  });
});

test("past so many, or so much text, the earliest go and the run is told how many", () => {
  let c: WaitingCalls | undefined;
  for (let i = 1; i <= CALLS_MOST + 5; i++) c = withCall(c, { at: 0, from: "a webhook", text: `call ${i}` });
  expect([c!.calls.length, c!.left, c!.calls[0]!.text]).toEqual([CALLS_MOST, 5, "call 6"]);
  expect(callsText(c!)).toStartWith(`[${CALLS_MOST + 5} calls came while your last run was still going. Here they are in order, for this one run. 5 earlier ones were left out: only the latest ${CALLS_MOST} are kept.]`);
  const big = "x".repeat(CALLS_CHARS * 0.6);
  expect(withCall(withCall(undefined, { at: 0, from: "a", text: big }), { at: 1, from: "a", text: big })).toMatchObject({ calls: [{ at: 1 }], left: 1 });
  // One alone is always kept.
  expect(withCall(undefined, { at: 0, from: "a", text: "y".repeat(CALLS_CHARS * 2) }).calls).toHaveLength(1);
});
