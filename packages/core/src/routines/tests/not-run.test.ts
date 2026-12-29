// Runs that didn't happen (`not-run.ts`): skipped, never made up for, and told to the bot in one notification once it can work again. Over the real bot side with a
// clock the test moves, a computer that sleeps and stops, and reasons the test turns on and off.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { TurnInput } from "../../contracts/session-host";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { boot, removeTemps, tempDir } from "../../bots/tests/fixtures";
import { PLUGIN_FIRES_PER_HOUR, routineFilePath, SCHEDULE_LATE_MS, TELL_MS, TRY_AGAIN_MS } from "../engine";
import { routineToolDefs } from "../tool";
import { notRunText, owe, owedFrom, WHY_NOT, type OwedRuns, type WhyNot } from "../not-run";

afterEach(removeTemps);
const MIN = 60_000, HOUR = 60 * MIN, START = Date.UTC(2026, 11, 28, 7, 30);
type Told = Extract<TurnInput, { from: "routine" }>;

async function world(o: { home?: string; clock?: FakeClock; online?: boolean; usedUp?: boolean; restoring?: string } = {}) {
  const clock = o.clock ?? new FakeClock({ start: START }), home = o.home ?? tempDir(), now = { online: o.online !== false, usedUp: o.usedUp === true };
  let woke: (() => void) | undefined;
  const b = await boot({
    home, clock, plugins: [], botSource: "records", defaultBot: false, acks: true, hasKeyFor: () => true, modelOffer: () => "offered" as never,
    routines: { watchFiles: false, userTimeZone: () => "UTC", watchSleep: (on: () => void) => { woke = on; return () => {}; },
      triggers: { entries: (point: string) => (point === "triggers" ? [{ pluginId: "moss/trigger-page", entryId: "page", state: "active", value: { type: "page" } }] : []) } },
    offline: { mayStart: () => true, routines: { local: () => false, none: async () => !now.online } },
    ownWork: { random: () => 0.5, lightOf: () => undefined, usedUp: () => now.usedUp, plans: async () => [] },
  } as never);
  const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) { await flush(); await new Promise((r) => setImmediate(r)); } };
  const id = o.restoring ?? b.bots.records!.list()[0]?.id ?? (await b.bots.createBot({ name: "Nova", instructions: "You are Nova.", model: "fireworks/kimi-k3" }, { kind: "user" })).id;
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
  test("restoring an archived bot after three days skips its time away, including across restart", async () => {
    for (const restart of [false, true]) {
      const w = await world();
      await w.three();
      const prices = w.engine.list(w.id).find((r) => r.name === "Prices")!;
      const dentist = w.engine.list(w.id).find((r) => r.name === "Dentist")!;
      await w.b.bots.archiveBot(w.id);
      await w.engine.rescan();
      expect(w.engine.list(w.id)).toEqual([]);
      if (restart) await w.b.shutdown();
      w.clock.stall(72 * HOUR + 15 * MIN);
      const back = restart ? await world({ home: w.home, clock: w.clock, restoring: w.id }) : w;
      await back.b.bots.restoreBot(w.id);
      await back.engine.rescan();
      await back.passes(0);
      await back.passes(TELL_MS);
      expect([back.told(), back.other(), back.engine.runs(prices.id).runs]).toEqual([[], 0, []]);
      expect(back.engine.get(prices.id)?.nextRunAt).toBe(START + 73 * HOUR);
      expect(back.engine.get(dentist.id)?.pausedWhy).toContain("while it was paused");
      await back.passes(45 * MIN - TELL_MS);
      expect(back.engine.running(prices.id)).toBe(true);
      await back.b.shutdown();
    }
  });

  test("three routines missed while the computer slept come as one notification, each once, and none is made up for", async () => {
    const w = await world();
    await w.three();
    w.clock.stall(5 * HOUR);
    await w.wakes();
    await w.passes(TELL_MS);
    expect(w.told()).toHaveLength(1);
    const lines = w.told()[0]!.split("\n");
    // Each with when, why and what it was to do.
    expect(lines).toHaveLength(7);
    expect(lines.filter((l) => l.startsWith("- ")).map((l) => [/"(\w+)"/.exec(l)![1], /· (\d+ runs?)/.exec(l)![1], l.includes("its environment was asleep")])).toEqual([["Mail", "1 run", true], ["Dentist", "1 run", true], ["Prices", "5 runs", true]]);
    expect(lines.filter((l) => l.startsWith("  "))).toEqual(["Mail", "Dentist", "Prices"].map((n) => `  It was to do this: "Do ${n}."`));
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

  test("a reminder skipped while the Mac slept, there was no internet or the allowance was used up stays listed as one that didn't run until the bot was told, a restart included, and tells the bot all it needs to do it late", async () => {
    const does = `Remind them: their sister has her birthday today. ${"She likes tulips. ".repeat(200)}`;
    for (const why of ["asleep", "internet", "plan"] as const) {
      const w = await world(), listed = async (x: typeof w) => ((await x.b.side.tools(x.main).find((t) => t.name === "ListRoutines")!.run({})) as { text: string }).text;
      await w.ends("Hi.");
      await w.says("Remind me of my sister's birthday tomorrow.");
      const made = await w.b.side.tools(w.main).find((t) => t.name === "CreateRoutine")!.run({ name: "Birthday", instructions: does, schedule: "at 2026-12-29 09:00", thread: "main" }) as { text: string }, id = /r_[a-z0-9]+/.exec(made.text)![0];
      await w.settle(); await w.ends("I will.");
      // (A Mac that wakes has no Wi-Fi for a moment.)
      if (why === "plan") w.now.usedUp = true; else w.now.online = false;
      if (why === "asleep") { w.clock.stall(30 * HOUR); await w.wakes(); await w.passes(0); } else await w.passes(30 * HOUR);
      // Not told yet, and there: in the bot's list and in the person's.
      expect([why, w.told(), await listed(w)]).toEqual([why, [], expect.stringContaining(`didn't run at 2026-12-29`)]);
      expect(w.engine.get(id)).toMatchObject({ state: "paused", once: true, pausedWhy: expect.stringContaining(WHY_NOT[why]) });
      await w.b.shutdown();
      const again = await world({ home: w.home, clock: w.clock, online: why === "plan", usedUp: why === "plan" });
      expect([why, again.engine.list(w.id).map((r) => r.id), again.told()]).toEqual([why, [id], []]);
      await again.passes(5 * MIN);
      expect([why, again.told(), again.engine.get(id)?.state]).toEqual([why, [], "paused"]);
      again.now.online = true; again.now.usedUp = false;
      await again.passes(2 * MIN);
      expect([why, again.told().length, again.engine.list(w.id), again.engine.done(w.id).map((x) => x.id)]).toEqual([why, 1, [], [id]]);
      for (const words of ['"Birthday"', "1 run, at 2026-12-29", WHY_NOT[why], "Remind them: their sister has her birthday today.", "[cut: "]) expect(again.told()[0]).toContain(words);
      await again.ends("Your sister had her birthday yesterday!");
      await again.b.shutdown();
      const later = await world({ home: w.home, clock: w.clock });
      await later.passes(HOUR);
      expect([why, later.told(), later.other()]).toEqual([why, [], 0]);
      await later.b.shutdown();
    }
  });

  test("one that didn't run and gets a new moment runs then, and nothing is told of the old one", async () => {
    const w = await world();
    await w.three();
    w.now.online = false;
    await w.passes(2 * HOUR);
    const id = w.engine.list(w.id).find((r) => r.name === "Dentist")!.id;
    await w.b.side.tools(w.main).find((t) => t.name === "EditRoutine")!.run({ id, schedule: "in 30m" });
    w.now.online = true;
    await w.passes(2 * MIN);
    expect(w.told()[0]).not.toContain('"Dentist"');
    await w.ends();
    await w.passes(30 * MIN);
    expect(w.d().turns.at(-1)!.input).toMatchObject({ name: "Dentist", wakes: "due" });
    await w.b.shutdown();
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

  test("a skipped run that messages were to start says how many came and where, added up, and never what they say", async () => {
    const w = await world({ online: false });
    const file = routineFilePath(w.home, w.id, "anna"), id = "r_7k2m9q4x1c8w";
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `---\nid: ${id}\nname: Anna\nthread: new\ntriggers:\n  - type: page\n    url: https://example.com/anna\n---\nLook.\n`);
    await w.engine.rescan();
    for (const messages of [3, 1]) { await w.engine.fire(id, "page", { pluginId: "moss/trigger-page" }, "the secret words", { detach: true, came: { messages, in: "Slack, #general" } }); await w.settle(); }
    w.now.online = true;
    await w.passes(TELL_MS);
    if (w.told().length === 0) { await w.ends("Hi."); await w.passes(TELL_MS); }
    expect(w.told()).toHaveLength(1);
    expect(w.told()[0]).toContain(`2 runs`);
    expect(w.told()[0]).toContain(`there was no internet · what came for it: 4 new messages in "Slack, #general"; look there yourself if it matters`);
    expect(w.told()[0]).not.toContain("secret");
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

test("ListRoutines names the bot's routines on other environments, and why each stays there", async () => {
  const list = routineToolDefs({ routines: { triggersOffered: () => [], webhooksAvailable: () => true, list: () => [], done: () => [] }, level: () => "ask",
    elsewhere: async () => [{ id: "r_a", name: "Deploys", computer: "Laptop", webhook: true }, { id: "r_b", name: "News", computer: "Attic", webhook: false }] } as never, { bot: "nova" }).find((t) => t.name === "ListRoutines")!;
  const { text } = await list.run({}) as { text: string };
  expect(text).toContain(`- r_a · "Deploys" · on Laptop · it stays there: the service that calls it has that environment's address and key`);
  expect(text).toContain(`- r_b · "News" · on Attic · the main environment hasn't taken it yet`);
});

test("what is owed adds up by routine, and every reason has its words", () => {
  const owed: OwedRuns = { due: {} };
  for (const [runs, last, why] of [[1, START, "internet"], [2, START + HOUR, "asleep"], [1, START + HOUR / 2, "internet"]] as const) owe(owed, "nova", "r_a", { name: "Prices", runs, last, why, does: "Look." });
  expect(owed.due["nova"]!["r_a"]).toEqual({ name: "Prices", runs: 4, last: START + HOUR, why: ["internet", "asleep"], does: "Look." });
  const text = notRunText(owed.due["nova"]!);
  expect(text.split("\n")).toHaveLength(3);
  expect(text).toContain("4 runs, the last at 2026-12-28");
  expect(text).toContain("there was no internet; its environment was asleep");
  // What messages were to start them goes along to another environment; what doesn't read is left out.
  owe(owed, "nova", "r_a", { name: "Prices", runs: 1, last: START, why: "bots", does: "Look.", came: [{ messages: 1, in: "Gmail" }] });
  expect(owedFrom(JSON.parse(JSON.stringify(owed.due["nova"]!["r_a"])))?.came).toEqual([{ messages: 1, in: "Gmail" }]);
  expect(owedFrom({ ...owed.due["nova"]!["r_a"], came: [{ messages: "many", in: 3 }, { messages: 2, in: "Slack,\n#a" }] })?.came).toEqual([{ messages: 2, in: "Slack, #a" }]);
  for (const [why, words] of Object.entries(WHY_NOT)) expect([why, words.length > 5]).toEqual([why, true]);
});
