// The routines a bot makes by itself, and what comes of a run (tool.ts, engine.ts): over the real bot side with a clock the test moves and drivers it answers for.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { TurnInput } from "../../contracts/session-host";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { boot, removeTemps, tempDir } from "../../bots/tests/fixtures";
import { routineFilePath } from "../engine";
import { copyCostLine, quietCopyCost, warmReportCost } from "../copy-cost";
import { ENDING_QUESTION, endingOf } from "../ending";
import { parseWhen } from "../once";
import { routineMethods } from "../rpc";

afterEach(removeTemps);
const MIN = 60_000, HOUR = 60 * MIN, NOON = Date.UTC(2026, 11, 26, 12);
type Told = Extract<TurnInput, { from: "routine" }>;

async function world(o: { plan?: () => number } = {}) {
  const clock = new FakeClock({ start: NOON }), home = tempDir();
  const b = await boot({
    home, clock, plugins: [], botSource: "records", defaultBot: false, routines: { watchFiles: false, userTimeZone: () => "UTC" }, hasKeyFor: () => true, modelOffer: () => "offered" as never,
    ownWork: { random: () => 0.5, lightOf: () => ({ model: "fireworks/kimi-light" }), plans: async () => [{ source: "fireworks", plan: "pro", window: "5h", usedPercent: o.plan?.() ?? 10 }] },
  } as never);
  const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) { await flush(); await new Promise((r) => setImmediate(r)); } };
  const v = await b.bots.createBot({ name: "Nova", instructions: "You are Nova.", model: "fireworks/kimi-k3" }, { kind: "user" });
  await settle();
  const main = `b_${v.id}`, engine = b.side.routines!;
  const tool = (session = main) => async (input: Record<string, unknown>) => { const r = await b.side.tools(session).find((t) => t.name === "Routine")!.run(input) as { text: string; isError?: boolean }; await settle(); return r; };
  const tells = async (text: string) => { await b.host.sendUser(main, { text, device: "d_1", sentAt: clock.now(), clientMessageId: crypto.randomUUID() }); await settle(); };
  const ends = async (text = "") => { b.drivers.for(main).end({ text }); await settle(); };
  /** The runs of a routine, by its name. (Its looks run beside the conversation too.) */
  const sides = (name: string) => b.host.list({ bot: v.id, kind: "side-thread" }).filter((s) => s.title === name);
  /** Until a run of it is over; what it was told. */
  const run = async (id: string, text: string): Promise<string> => {
    const view = engine.get(id)!, from = sides(view.name).length;
    clock.advance(Math.max(0, view.nextRunAt! - clock.now())); await settle();
    const side = sides(view.name).at(-1)!;
    expect(sides(view.name).length).toBe(from + 1);
    const d = b.drivers.for(side.id), given = (d.turns.at(-1)!.input as Told).text;
    d.end({ text }); await settle();
    return given;
  };
  const reports = () => b.host.history(main).flatMap((r) => (r.type === "input" && r.input.from === "routine" && r.input.notify === true && r.input.own === undefined ? [r.input] : []));
  const mine = () => engine.list(v.id);
  return { b, clock, home, id: v.id, main, engine, tool: tool(), toolIn: tool, tells, ends, run, sides, reports, mine, settle };
}
const WATCH = { do: "create", name: "Parcel", instructions: "Look where the parcel is.", schedule: "every 6h", own: "You are waiting for a parcel" };

describe("a routine a bot makes by itself", () => {
  test("says why in the list, knows the chat unless told not to, and what the person asked for has no such line", async () => {
    const w = await world();
    await w.tells("Remind me of the pizza in 20 minutes, and I'm waiting for a parcel.");
    expect((await w.tool(WATCH)).isError).toBe(false);
    expect((await w.tool({ do: "create", name: "Pizza", instructions: "Remind them of the pizza.", schedule: "in 20m", chat: false })).text).toContain("It runs next at");
    const [parcel, pizza] = ["Parcel", "Pizza"].map((n) => w.mine().find((r) => r.name === n)!);
    expect(parcel).toMatchObject({ own: "You are waiting for a parcel", chat: true, state: "active" });
    expect(parcel!.once).toBeUndefined();
    expect(pizza).toMatchObject({ once: true, nextRunAt: NOON + 20 * MIN });
    expect([pizza!.own, pizza!.chat]).toEqual([undefined, undefined]);
    const list = (await w.tool({ do: "list" })).text;
    expect(list).toContain('you made it by yourself: "You are waiting for a parcel"');
    await w.b.shutdown();
  });

  test("five at most, a quarter of an hour apart at the closest, and none where the person turned it off", async () => {
    const w = await world();
    await w.tells("hello");
    expect((await w.tool({ ...WATCH, schedule: "every 5m" })).text).toContain("every 15 minutes at most");
    expect((await w.tool({ ...WATCH, schedule: "*/5 * * * *" })).text).toContain("every 15 minutes at most");
    for (let n = 1; n <= 5; n++) expect((await w.tool({ ...WATCH, name: `Parcel ${n}` })).isError).toBe(false);
    expect((await w.tool({ ...WATCH, name: "Parcel 6" })).text).toContain("Remove one nobody needs");
    // One the person asked for is no matter of that.
    expect((await w.tool({ ...WATCH, name: "Asked", own: undefined, schedule: "every 5m" })).isError).toBe(false);
    await w.b.bots.records!.edit(w.id, { ownWork: false });
    expect(w.mine().filter((r) => r.own !== undefined).map((r) => [r.state, r.nextRunAt])).toEqual(Array(5).fill(["paused", undefined]));
    expect(w.mine().find((r) => r.name === "Asked")!.state).toBe("active");
    expect((await w.tool({ ...WATCH, name: "Another" })).text).toContain("turned off");
    await w.b.shutdown();
  });

  test("made in a turn nobody asked for, its runs are judged as such until the person saw it", async () => {
    const w = await world();
    // (Its first words: nobody asked for that turn.)
    expect((await w.tool({ ...WATCH, own: undefined })).isError).toBe(false);
    const r = w.mine()[0]!, file = () => readFileSync(routineFilePath(w.home, w.id, "parcel"), "utf8");
    expect(r.own).toContain("Its own idea");
    expect(file()).toContain("unasked: true");
    await w.ends("Hi.");
    w.clock.advance(6 * HOUR); await w.settle();
    const side = w.sides("Parcel").at(-1)!;
    expect(w.b.side.unasked(side.id)).toBe(true);
    w.b.drivers.for(side.id).end({ text: "REPORT: It is there." }); await w.settle();
    expect([w.reports()[0]!.unasked, w.b.side.unasked(w.main)]).toEqual([true, true]);
    await w.ends();
    await routineMethods({ routines: w.engine })["routine.get"]!({ bot: w.id, id: r.id }, { caller: { kind: "user", client: "app" } } as never);
    expect(file()).not.toContain("unasked");
    w.clock.advance(6 * HOUR); await w.settle();
    expect(w.b.side.unasked(w.sides("Parcel").at(-1)!.id)).toBe(false);
    await w.b.shutdown();
  });

  test("what the person set stays theirs outside their own turn; its own it may take away in a run", async () => {
    const w = await world();
    await w.tells("Look at the weather each day.");
    await w.tool({ do: "create", name: "Weather", instructions: "The weather.", schedule: "every 1d" });
    await w.tool(WATCH);
    await w.ends("Done.");
    const id = (n: string) => w.mine().find((r) => r.name === n)!.id;
    w.clock.advance(6 * HOUR); await w.settle();
    const side = w.sides("Parcel").at(-1)!.id;
    for (const doing of ["remove", "change"]) expect((await w.toolIn(side)({ do: doing, id: id("Weather"), schedule: "every 2d" })).text).toContain("The person set");
    // Pausing one whose purpose is gone it may, never silently: the person reads why in the conversation and in the list.
    expect(await w.toolIn(side)({ do: "pause", id: id("Weather") })).toMatchObject({ isError: true });
    expect(w.engine.get(id("Weather"))!.state).toBe("active");
    expect((await w.toolIn(side)({ do: "pause", id: id("Weather"), why: "the trip it was for is over." })).text).toStartWith("Paused. The person reads in your conversation that you did, and why");
    expect(w.engine.get(id("Weather"))).toMatchObject({ state: "paused", pausedWhy: "the trip it was for is over." });
    expect(w.b.host.history(w.main).flatMap((r) => (r.type === "input" && r.input.from === "note" ? [r.input.text] : []))).toEqual(['Paused the routine "Weather": the trip it was for is over.']);
    expect((await w.toolIn(side)({ do: "remove", id: id("Parcel") })).isError).toBe(false);
    expect(w.mine().map((r) => r.name)).toEqual(["Weather"]);
    await w.b.shutdown();
  });

  test("from 90 % of the plan its runs are passed over, and one the person set runs", async () => {
    let used = 95;
    const w = await world({ plan: () => used });
    await w.tells("hello");
    await w.tool(WATCH);
    await w.tool({ ...WATCH, name: "Asked", own: undefined });
    await w.ends();
    w.clock.advance(6 * HOUR); await w.settle();
    expect([w.sides("Asked").length, w.sides("Parcel").length]).toEqual([1, 0]);
    used = 10;
    w.b.drivers.for(w.sides("Asked")[0]!.id).end({ text: "NOTHING" }); await w.settle();
    w.clock.advance(6 * HOUR); await w.settle();
    expect(w.sides("Parcel")).toHaveLength(1);
    await w.b.shutdown();
  });
});

describe("what comes of a run", () => {
  test("NOTHING is reported to nobody and counted; a report says how the routine did and what else there is", async () => {
    const w = await world();
    await w.tells("hello");
    await w.tool(WATCH);
    await w.tool({ ...WATCH, name: "Price", schedule: "every 30d" });
    await w.ends();
    const id = w.mine().find((r) => r.name === "Parcel")!.id;
    for (const said of ["NOTHING", "**Nothing.**", ""]) await w.run(id, said);
    expect(w.reports()).toEqual([]);
    expect(w.engine.get(id)!.lately).toEqual({ runs: 3, brought: 0 });
    await w.run(id, "REPORT: It comes tomorrow.");
    expect(w.reports()).toHaveLength(1);
    expect(w.reports()[0]!.text).toBe("It comes tomorrow.");
    expect(w.reports()[0]!.lately).toContain("it ran 4 times and 1 brought something");
    expect(w.reports()[0]!.lately).toContain('"Price" (every 30d)');
    expect(w.engine.get(id)!.lately).toEqual({ runs: 4, brought: 1 });
    await w.b.shutdown();
  });

  test("a run that ends with a sentence instead of the word is asked once, and only a clear \"nothing\" keeps it from the conversation", async () => {
    // (Word for word what a run said on 26 December whose instructions were to send no message when all is well; it cost the conversation a turn.)
    const well = "The auto clicker looks healthy. It is still running with an uptime of about 41 minutes, so I sent no message.";
    const w = await world();
    await w.tells("hello");
    await w.tool(WATCH);
    await w.ends();
    const id = w.mine()[0]!.id, answered = async (said: string, answer: string) => { await w.run(id, said); const d = w.b.drivers.for(w.sides("Parcel").at(-1)!.id), asked = (d.turns.at(-1)!.input as Told).text; d.end({ text: answer }); await w.settle(); return asked; };
    expect(await answered(well, "NOTHING")).toBe(ENDING_QUESTION);
    expect([w.reports(), w.engine.runs(id).runs[0]!.nothing, w.engine.get(id)!.lately]).toEqual([[], true, { runs: 1, brought: 0 }]);
    // It is a report when the run says so, and when its answer is anything else.
    await answered("I stopped it: its window is gone.", "REPORT");
    await answered("The price fell to 340.", "Yes, they wait for that.");
    expect(w.reports().map((r) => r.text)).toEqual(["I stopped it: its window is gone.", "The price fell to 340."]);
    await w.b.shutdown();
  });

  test("how a last message is read", () => {
    for (const none of ["NOTHING", "**Nothing.**", "", "The clicker looks healthy.\n\nNOTHING"]) expect([none, endingOf(none)]).toEqual([none, { nothing: true }]);
    for (const [said, report] of [["REPORT: It came.", "It came."], ["**REPORT:** It came.\nTwo parcels.", "It came.\nTwo parcels."], ["REPORT\nIt came.", "It came."], ["REPORT: The shop said:\nnothing", "The shop said:\nnothing"]] as const) expect(endingOf(said)).toEqual({ report });
    for (const neither of ["All looks well.", "Nothing new since yesterday, but the price fell.", "Report on the parcel: it came.", "REPORTED it."]) expect([neither, endingOf(neither)]).toEqual([neither, undefined]);
  });

  test("after five in a row that brought nothing its run is asked: keep, change or remove; for the person's own, only to ask them", async () => {
    const w = await world();
    await w.tells("hello");
    await w.tool(WATCH);
    await w.tool({ ...WATCH, name: "Asked", own: undefined, schedule: "every 30d" });
    await w.ends();
    const id = w.mine().find((r) => r.name === "Parcel")!.id;
    for (let n = 0; n < 5; n++) expect(await w.run(id, "NOTHING")).not.toContain("Decide now");
    expect(await w.run(id, "NOTHING")).toContain("Its last 5 runs brought nothing. Decide now, with Routine: keep it, change it");
    await w.b.shutdown();
  });

  test("a reminder the person asked for is told whatever its run says", async () => {
    const w = await world();
    await w.tells("Remind me of the pizza in 20 minutes.");
    await w.tool({ do: "create", name: "Pizza", instructions: "Remind them of the pizza.", schedule: "in 20m" });
    await w.ends();
    const id = w.mine()[0]!.id;
    expect(await w.run(id, "NOTHING")).not.toContain("the single word NOTHING");
    expect(w.reports()).toHaveLength(1);
    expect(w.mine()).toEqual([]);
    expect((await w.tool({ do: "list" })).text).toContain('Ran once, and gone:');
    expect((await w.tool({ do: "read", id })).text).toContain("ran once and is gone");
    await w.b.shutdown();
  });
});

test("the line on what a run that knows the conversation costs: only for one that comes back after the cache has gone, in a long conversation", () => {
  const prices = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }, line = (chat: number, spec: string, more = {}) => copyCostLine({ chat, prices, lifeMs: 5 * MIN, spec: parseWhen(spec), ownModel: true, ...more });
  expect(quietCopyCost(100_000, prices)).toBeCloseTo(4.4, 1);
  expect(line(100_000, "every 6h")).toContain("a run that brings nothing costs about 4.4 times one without it, one with a report about the same");
  expect([line(100_000, "every 3m"), line(20_000, "every 6h"), line(100_000, "at 2026-12-27T08:00:00Z"), line(100_000, "every 30m", { lifeMs: HOUR }), line(100_000, "every 6h", { prices: undefined })]).toEqual(Array(5).fill(undefined));
  // Kept for an hour the conversation costs more to write, and a run without it does not: 6.7, never the smaller number.
  expect(line(100_000, "every 6h", { lifeMs: HOUR })).toContain("about 6.7 times");
  // A long one is dearer even while the cache lives and with a report, and that is said with its size.
  expect(warmReportCost(100_000, prices)).toBeLessThan(1);
  expect(line(200_000, "every 3m")).toContain("This conversation is long (about 200,000 tokens now), and every step of a run reads it again: even with a report a run costs about 1.4 times");
  expect(line(140_000, "every 3m")).toBeUndefined();
  // On another model nothing of the conversation is read already, however often it runs.
  expect(line(100_000, "every 3m", { ownModel: false })).toContain("one with a report is dearer too");
});
