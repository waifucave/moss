// Runs that didn't happen (`not-run.ts`): skipped, never made up for, and told to the bot in one notification once it can work again. Over the real bot side with a
// clock the test moves, a computer that sleeps and stops, and reasons the test turns on and off.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { TurnInput } from "../../contracts/session-host";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { boot, removeTemps, tempDir } from "../../bots/tests/fixtures";
import { PLUGIN_FIRES_PER_HOUR, routineFilePath, SCHEDULE_LATE_MS, TELL_MS, TRY_AGAIN_MS } from "../engine";
import { notRunText, owe, WHY_NOT, type OwedRuns, type WhyNot } from "../not-run";

afterEach(removeTemps);
const MIN = 60_000, HOUR = 60 * MIN, START = Date.UTC(2026, 11, 28, 7, 30);
type Told = Extract<TurnInput, { from: "routine" }>;

async function world(o: { home?: string; clock?: FakeClock } = {}) {
  const clock = o.clock ?? new FakeClock({ start: START }), home = o.home ?? tempDir(), now = { online: true, usedUp: false };
  let woke: (() => void) | undefined;
  const b = await boot({
    home, clock, plugins: [], botSource: "records", defaultBot: false, acks: true, hasKeyFor: () => true, modelOffer: () => "offered" as never,
    routines: { watchFiles: false, userTimeZone: () => "UTC", watchSleep: (on) => { woke = on; return () => {}; },
      triggers: { entries: (point: string) => (point === "triggers" ? [{ pluginId: "moss/trigger-page", entryId: "page", state: "active", value: { type: "page" } }] : []) } },
    offline: { mayStart: () => true, routines: { local: () => false, none: async () => !now.online } },
    ownWork: { random: () => 0.5, lightOf: () => undefined, usedUp: () => now.usedUp, plans: async () => [] },
  } as never);
  const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) { await flush(); await new Promise((r) => setImmediate(r)); } };
  const id = b.bots.records!.list()[0]?.id ?? (await b.bots.createBot({ name: "Nova", instructions: "You are Nova.", model: "fireworks/kimi-k3" }, { kind: "user" })).id;
  await settle();
  const main = `b_${id}`, d = () => b.drivers.for(main);
  const ends = async (text = "") => { d().took(1 + d().turns.at(-1)!.folded.length); d().end({ text }); await settle(); };
  const passes = async (ms: number) => { clock.advance(ms); await settle(); };
  const says = async (text: string) => { await b.host.sendUser(main, { text, device: "d_1", sentAt: clock.now(), clientMessageId: crypto.randomUUID() }); await settle(); };
  /** Three the person asked for: at eight, each hour, and once at nine. */
  const three = async () => {
    // (A new bot's own first words.)
    if (d().running) await ends("Hi.");
    await says("Do these.");
    const create = b.side.tools(main).find((t) => t.name === "CreateRoutine")!;
    for (const [name, schedule, thread] of [["Mail", "0 8 * * *", "main"], ["Prices", "every 1h", "new"], ["Dentist", "at 2026-12-28 09:00", "main"]]) expect((await create.run({ name, instructions: `Do ${name}.`, schedule, thread }) as { isError: boolean }).isError).toBe(false);
    await settle(); await ends("Done.");
  };
  const told = () => d().turns.flatMap((t) => [t.input, ...t.folded]).filter((i): i is Told => i.from === "routine" && i.wakes === "missed").map((i) => i.text);
  const other = () => d().turns.filter((t) => t.input.from === "routine" && t.input.wakes === "due").length + b.host.list({ kind: "side-thread" }).filter((s) => s.routine?.startsWith("r_")).length;
  return { b, clock, home, now, main, id, d, ends, passes, settle, says, three, told, other, wakes: async () => { woke!(); await settle(); }, engine: b.side.routines! };
}

describe("runs that didn't happen", () => {
  test("three routines missed while the computer slept come as one notification, each once, and none is made up for", async () => {
    const w = await world();
    await w.three();
    w.clock.stall(5 * HOUR);
    await w.wakes();
    await w.passes(TELL_MS);
    expect(w.told()).toHaveLength(1);
    const lines = w.told()[0]!.split("\n");
    expect(lines).toHaveLength(4);
    expect(lines.slice(1).map((l) => [/"(\w+)"/.exec(l)![1], /· (\d+ runs?)/.exec(l)![1], l.includes("its environment was asleep")])).toEqual([["Mail", "1 run", true], ["Dentist", "1 run", true], ["Prices", "5 runs", true]]);
    expect(lines[2]).toContain('it was to do this: "Do Dentist."');
    expect([w.other(), w.d().turns.at(-1)!.origin]).toEqual([0, "routine"]);
    await w.ends("You missed the dentist at nine.");
    // Each goes on at its next time; the one-time one is gone from the list, and its record stays.
    await w.passes(HOUR);
    expect([w.told().length, w.other(), w.engine.list(w.id).map((r) => r.name).sort()]).toEqual([1, 1, ["Mail", "Prices"]]);
    expect(w.engine.done(w.id).map((x) => [x.name, w.engine.runs(x.id).runs.map((r) => r.outcome)])).toEqual([["Dentist", ["missed"]]]);
    await w.b.shutdown();
  });

  test("the same after the engine was off, and what is owed outlives a restart before the bot could be told; it is told once", async () => {
    const w = await world();
    await w.three();
    await w.b.shutdown();
    w.clock.stall(5 * HOUR);
    const off = await world({ home: w.home, clock: w.clock });
    // It stops again before the moment in which the reasons gather is over.
    expect(off.told()).toEqual([]);
    await off.b.shutdown();
    const on = await world({ home: w.home, clock: w.clock });
    await on.passes(TELL_MS);
    expect(on.told()).toHaveLength(1);
    for (const words of ['"Mail"', '"Prices"', '"Dentist"', WHY_NOT.off]) expect(on.told()[0]).toContain(words);
    await on.ends("I see.");
    await on.b.shutdown();
    const later = await world({ home: w.home, clock: w.clock });
    await later.passes(TELL_MS);
    expect(later.told()).toEqual([]);
    await later.b.shutdown();
  });

  test("a reminder missed while its moment passed isn't lost before the bot was told, though its file is gone", async () => {
    const w = await world();
    await w.three();
    w.now.online = false;
    await w.passes(3 * HOUR);
    expect([w.told(), w.engine.list(w.id).map((r) => r.name).includes("Dentist")]).toEqual([[], false]);
    await w.b.shutdown();
    const again = await world({ home: w.home, clock: w.clock });
    await again.passes(TELL_MS);
    expect(again.told()[0]).toContain('"Do Dentist."');
    await again.b.shutdown();
  });

  test("each reason that holds a bot back is told only once it is over: no internet, all bots paused, the plan used up", async () => {
    const reasons: { why: WhyNot; set(w: Awaited<ReturnType<typeof world>>, on: boolean): Promise<void> | void }[] = [
      { why: "internet", set: (w, on) => { w.now.online = !on; } }, { why: "plan", set: (w, on) => { w.now.usedUp = on; } },
      { why: "bots", set: async (w, on) => { await w.b.bots.setPaused(on, { kind: "user", client: "app" }); } },
    ];
    for (const { why, set } of reasons) {
      const w = await world();
      await w.three();
      await set(w, true);
      await w.passes(4 * HOUR);
      expect([why, w.told(), w.other()]).toEqual([why, [], 0]);
      await set(w, false);
      await w.passes(2 * MIN);
      expect([why, w.told().length, w.told()[0]!.includes(WHY_NOT[why]), w.told()[0]!.includes("4 runs, the last at")]).toEqual([why, 1, true, true]);
      await w.b.shutdown();
    }
  });

  test("a hindrance of a few minutes costs no run: it runs as soon as it can, and nothing is told", async () => {
    const w = await world();
    await w.three();
    w.now.online = false;
    await w.passes(30 * MIN);
    w.now.online = true;
    await w.passes(TRY_AGAIN_MS);
    expect([w.other(), w.d().turns.at(-1)!.input]).toMatchObject([1, { name: "Mail", wakes: "due" }]);
    await w.ends();
    await w.passes(SCHEDULE_LATE_MS + 2 * MIN);
    expect(w.told()).toEqual([]);
    await w.b.shutdown();
  });

  test("a time that comes while the run before is still going is told after it, once a day at most", async () => {
    const w = await world();
    await w.three();
    for (const day of [0, 1]) {
      await w.passes(30 * MIN + 1);
      await w.passes(2 * HOUR);
      const side = w.b.host.list({ kind: "side-thread" }).find((s) => s.title === "Prices" && s.status !== "stopped")!;
      w.b.drivers.for(side.id).end({ text: "NOTHING" });
      await w.settle();
      // (What the other routines began in the conversation meanwhile.)
      while (w.d().running) await w.ends();
      await w.passes(TELL_MS);
      expect([day, w.told().length]).toEqual([day, 1]);
      while (w.d().running) await w.ends();
    }
    expect(w.told()[0]).toContain(`"Prices"`);
    expect(w.told()[0]).toContain(WHY_NOT.going);
    await w.b.shutdown();
  });

  test("nothing is told of one that is paused, was taken away, or whose bot starts nothing by itself", async () => {
    const w = await world();
    await w.three();
    const call = (tool: string, input: Record<string, unknown>) => w.b.side.tools(w.main).find((t) => t.name === tool)!.run(input), id = (name: string) => w.engine.list(w.id).find((r) => r.name === name)!.id;
    const own = routineFilePath(w.home, w.id, "parcel");
    mkdirSync(dirname(own), { recursive: true });
    writeFileSync(own, "---\nid: r_7k2m9q4x1c8v\nname: Parcel\nbyItself: true\ntriggers:\n  - schedule: every 1h\n---\nLook.\n");
    await w.engine.rescan();
    w.now.online = false;
    await w.passes(3 * HOUR);
    await call("EditRoutine", { id: id("Mail"), paused: true });
    await call("DeleteRoutine", { id: id("Prices") });
    await w.b.bots.records!.edit(w.id, { ownWork: false });
    w.now.online = true;
    await w.passes(2 * MIN);
    expect(w.told()).toHaveLength(1);
    expect(["Mail", "Prices", "Parcel", "Dentist"].filter((n) => w.told()[0]!.includes(`"${n}"`))).toEqual(["Dentist"]);
    await w.b.shutdown();
  });

  test("one MOSS paused, because its trigger started it too often, is told with why, and no note about it is written into the conversation", async () => {
    const w = await world();
    await w.ends("Hi.");
    const file = routineFilePath(w.home, w.id, "tickets"), id = "r_7k2m9q4x1c8v";
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `---\nid: ${id}\nname: Tickets\nthread: new\ntriggers:\n  - type: page\n    url: https://example.com/tickets\n---\nLook.\n`);
    await w.engine.rescan();
    for (let n = 0; n < PLUGIN_FIRES_PER_HOUR; n++) {
      await w.engine.fire(id, "page", { pluginId: "moss/trigger-page", name: "Page" }, undefined, { detach: true });
      await w.settle();
      w.b.drivers.for(w.b.host.list({ kind: "side-thread" }).find((s) => s.routine === id && s.status !== "stopped")!.id).end({ text: "NOTHING" });
      await w.settle();
    }
    await expect(w.engine.fire(id, "page", { pluginId: "moss/trigger-page", name: "Page" })).rejects.toThrow("is paused");
    expect(w.engine.get(id)).toMatchObject({ state: "paused" });
    await w.passes(TELL_MS);
    expect(w.told()).toHaveLength(1);
    expect(w.told()[0]).toContain(`- "Tickets" (${id}) · MOSS paused it (Page started it ${PLUGIN_FIRES_PER_HOUR} times in an hour) · it runs again once you or the person start it (EditRoutine)`);
    expect(w.b.host.history(w.main).filter((r) => r.type === "input" && r.input.from === "note")).toEqual([]);
    await w.b.shutdown();
  });
});

test("what is owed adds up by routine, and every reason has its words", () => {
  const owed: OwedRuns = { due: {} };
  for (const [runs, last, why] of [[1, START, "internet"], [2, START + HOUR, "asleep"], [1, START + HOUR / 2, "internet"]] as const) owe(owed, "nova", "r_a", { name: "Prices", runs, last, why });
  expect(owed.due["nova"]!["r_a"]).toEqual({ name: "Prices", runs: 4, last: START + HOUR, why: ["internet", "asleep"] });
  const text = notRunText(owed.due["nova"]!);
  expect(text.split("\n")).toHaveLength(2);
  expect(text).toContain("4 runs, the last at 2026-12-28");
  expect(text).toContain("there was no internet; its environment was asleep");
  for (const [why, words] of Object.entries(WHY_NOT)) expect([why, words.length > 5]).toEqual([why, true]);
});
