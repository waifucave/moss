// The routines a bot makes by itself, and what comes of a run (tool.ts, engine.ts): over the real bot side with a clock the test moves and drivers it answers for.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TurnInput } from "../../contracts/session-host";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { boot, removeTemps, tempDir } from "../../bots/tests/fixtures";
import { routineFilePath } from "../engine";
import { copyCostLine, quietCopyCost, warmReportCost } from "../copy-cost";
import { ENDING_QUESTION, endingOf, SMALL_ENDING } from "../ending";
import { parseWhen } from "../once";
import { routineMethods } from "../rpc";

afterEach(removeTemps);
const MIN = 60_000, HOUR = 60 * MIN, NOON = Date.UTC(2026, 11, 26, 12);
type Told = Extract<TurnInput, { from: "routine" }>;

async function world(o: { plan?: () => number } = {}) {
  const clock = new FakeClock({ start: NOON }), home = tempDir();
  const b = await boot({
    home, clock, plugins: [], botSource: "records", defaultBot: false, routines: { watchFiles: false, userTimeZone: () => "UTC" }, hasKeyFor: () => true, modelOffer: () => "offered" as never,
    ownWork: { plans: async () => [{ source: "fireworks", plan: "pro", window: "5h", usedPercent: o.plan?.() ?? 10 }] },
  } as never);
  const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) { await flush(); await new Promise((r) => setImmediate(r)); } };
  const v = await b.bots.createBot({ name: "Nova", instructions: "You are Nova.", model: "fireworks/kimi-k3" }, { kind: "user" });
  await settle();
  const main = `b_${v.id}`, engine = b.side.routines!;
  const as = (session = main) => async (tool: "CreateRoutine" | "EditRoutine" | "ListRoutines" | "DeleteRoutine", input: Record<string, unknown> = {}) => { const r = await b.side.tools(session).find((t) => t.name === tool)!.run(input) as { text: string; isError?: boolean }; await settle(); return r; };
  const tells = async (text: string) => { await b.host.sendUser(main, { text, device: "d_1", sentAt: clock.now(), clientMessageId: crypto.randomUUID() }); await settle(); };
  const ends = async (text = "") => { b.drivers.for(main).end({ text }); await settle(); };
  /** The runs of a routine, by its name. */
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
  return { b, clock, home, id: v.id, main, engine, call: as(), as, tells, ends, run, sides, reports, mine, settle };
}
const WATCH = { name: "Parcel", instructions: "Look where the parcel is.", schedule: "every 6h", thread: "fork" };

describe("the switch \"Sets routines by itself\"", () => {
  test("off: those the bot made by itself stand paused and say why, and it makes none unasked; what the person asks for goes; on again they go on", async () => {
    const w = await world(), state = () => w.mine().map((r) => [r.name, r.state, r.pausedWhy, r.nextRunAt !== undefined]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))), WHY = "Its bot made it on its own time, and \"Sets routines by itself\" is off";
    // (Its first turn, which nobody asked for.)
    await w.call("CreateRoutine", WATCH);
    await w.b.bots.records!.edit(w.id, { ownWork: false });
    expect(await w.call("CreateRoutine", { ...WATCH, name: "Unasked" })).toMatchObject({ isError: true, text: expect.stringContaining("only if they ask for it") });
    await w.ends("Hi.");
    await w.tells("Look every three hours.");
    await w.call("CreateRoutine", { ...WATCH, name: "Asked", schedule: "every 3h" });
    await w.ends();
    expect(state()).toEqual([["Asked", "active", undefined, true], ["Parcel", "paused", WHY, false]]);
    w.clock.advance(7 * HOUR); await w.settle();
    expect(w.sides("Parcel")).toEqual([]);
    expect(w.sides("Asked").length).toBeGreaterThan(0);
    await w.tells("And one for the post, please.");
    expect((await w.call("CreateRoutine", { ...WATCH, name: "Post" })).isError).toBe(false);
    await w.ends();
    await w.b.bots.records!.edit(w.id, { ownWork: true });
    expect(state().filter(([name]) => name === "Parcel")).toEqual([["Parcel", "active", undefined, true]]);
    w.clock.advance(7 * HOUR); await w.settle();
    expect(w.sides("Parcel")).toHaveLength(1);
    await w.b.shutdown();
  });

  test("a no saved when the switch was \"Starts things by itself\" still holds after the update; a bot nobody touched has it on", async () => {
    for (const ownWork of [false, undefined]) {
      const w = await world();
      await w.call("CreateRoutine", WATCH);
      await w.ends("Hi.");
      await w.b.shutdown();
      const file = join(w.home, "bots", w.id, "bot.json"), saved = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      expect(saved["ownWork"]).toBeUndefined();
      writeFileSync(file, JSON.stringify({ ...saved, ...(ownWork === undefined ? {} : { ownWork }) }));
      const back = await boot({ home: w.home, clock: w.clock, plugins: [], botSource: "records", defaultBot: false, routines: { watchFiles: false, userTimeZone: () => "UTC" }, hasKeyFor: () => true, modelOffer: () => "offered" as never, ownWork: { plans: async () => [] } } as never);
      await w.settle();
      expect(back.side.routines!.list(w.id).map((r) => r.state)).toEqual([ownWork === undefined ? "active" : "paused"]);
      await back.shutdown();
    }
  });

  test("the person's word in the chat takes a waiting one on, as their press does; the bot by itself is told why it can't", async () => {
    const w = await world();
    await w.call("CreateRoutine", WATCH);
    await w.b.bots.records!.edit(w.id, { ownWork: false });
    const id = w.mine()[0]!.id;
    expect(await w.call("EditRoutine", { id, paused: false })).toMatchObject({ isError: true, text: expect.stringContaining("the person turned off that you set routines on your own") });
    expect((await w.call("ListRoutines")).text).toContain("paused · Its bot made it on its own time");
    expect([w.mine()[0]!.state, w.engine.file(id)!.byItself]).toEqual(["paused", true]);
    await w.ends("Hi.");
    await w.tells("Turn the parcel one back on.");
    expect((await w.call("EditRoutine", { id, paused: false })).text).toContain(" · active · ");
    expect([w.mine()[0]!.state, w.engine.file(id)!.byItself]).toEqual(["active", undefined]);
    await w.b.shutdown();
  });

  test("one that was to run once and whose time passed while it was off: listed as waiting, never as due; on again the bot hears that it was missed, and why", async () => {
    for (const asleep of [false, true]) {
      const w = await world();
      await w.call("CreateRoutine", { name: "Pizza", instructions: "Remind them of the pizza.", schedule: "in 20m", thread: "main" });
      await w.ends("Hi.");
      await w.b.bots.records!.edit(w.id, { ownWork: false });
      if (asleep) w.clock.stall(3 * HOUR); else w.clock.advance(HOUR);
      await w.settle();
      await w.engine.rescan();
      w.clock.advance(10 * MIN); await w.settle();
      const told = () => w.b.host.history(w.main).flatMap((r) => (r.type === "input" && r.input.from === "routine" && r.input.wakes === "missed" ? [r.input.text] : []));
      expect([told(), w.mine().map((r) => [r.state, r.nextRunAt])]).toEqual([[], [["paused", undefined]]]);
      await w.b.bots.records!.edit(w.id, { ownWork: true });
      expect(w.mine().map((r) => [r.state, r.nextRunAt])).toEqual([["paused", undefined]]);
      expect(w.mine()[0]!.pausedWhy).toContain("the person had turned off that you set routines on your own");
      w.clock.advance(5 * MIN); await w.settle();
      expect([told().length, told()[0]!.includes('"Pizza"'), told()[0]!.includes("the person had turned off that you set routines on your own"), told()[0]!.includes("asleep")]).toEqual([1, true, true, false]);
      expect(w.mine()).toEqual([]);
      await w.b.shutdown();
    }
  });

  test("one the person resumes while it is off is theirs from then on, and runs", async () => {
    const w = await world();
    await w.call("CreateRoutine", WATCH);
    await w.ends("Hi.");
    await w.b.bots.records!.edit(w.id, { ownWork: false });
    const id = w.mine()[0]!.id, edit = routineMethods({ routines: w.engine })["routine.edit"]!;
    await edit({ bot: w.id, id, patch: { paused: false } }, { caller: { kind: "user", client: "app" } } as never);
    expect([w.mine()[0]!.state, w.engine.file(id)!.byItself]).toEqual(["active", undefined]);
    await w.b.shutdown();
  });
});

describe("who made a routine, and when", () => {
  test("its bot on its own time, or while the person talked, by its conversation; of one the person made in a window nothing is said", async () => {
    const w = await world();
    await w.call("CreateRoutine", WATCH);
    const said = async (name: string, output: string) => { for (const event of [{ type: "tool_call", callId: name, name: "CreateRoutine", argsJson: "{}" }, { type: "tool_result", callId: name, output, isError: false }]) w.b.drivers.for(w.main).emit({ threadId: w.main, ...event } as never); await w.settle(); };
    const first = w.clock.now();
    await said("one", `Created.\n- ${w.mine()[0]!.id} · "Parcel" · every 6h`);
    await w.ends("Hi.");
    w.clock.advance(HOUR); await w.settle();
    await w.tells("I'm off to Lisbon in March.");
    const prices = /- (r_\w+)/.exec((await w.call("CreateRoutine", { ...WATCH, name: "Prices" })).text)![1]!, then = w.clock.now();
    expect(w.engine.get(prices)!.made).toBeUndefined();
    await said("two", `Created.\n- ${prices} · "Prices" · every 6h`);
    await w.engine.create(w.id, { name: "Window", instructions: "Look.", schedule: "every 1d" });
    expect(Object.fromEntries(w.mine().map((r) => [r.name, r.made]))).toEqual({ Parcel: { by: "itself", at: first }, Prices: { by: "conversation", at: then }, Window: undefined });
    await w.b.shutdown();
  });
});

describe("who began a turn goes with each message", () => {
  test("two bots write each other from an unasked run, ten messages on: each turn is unasked; one the person began stays asked, however far it goes", async () => {
    const w = await world(), other = await w.b.bots.createBot({ name: "Luna", instructions: "You are Luna.", model: "fireworks/kimi-k3" }, { kind: "user" });
    await w.settle();
    const luna = `b_${other.id}`, turn = async (to: string, from: string, bot: string) => { await w.b.host.deliver(to, { from: "bot", bot, session: from, text: "And then?" }); await w.settle(); };
    w.b.drivers.for(luna).end({ text: "Hi." }); await w.settle();
    for (const asked of [false, true]) {
      if (asked) { await w.tells("Ask Luna."); }
      expect(w.b.side.unasked(w.main)).toBe(!asked);
      let [from, to] = [w.main, luna];
      for (let n = 0; n < 10; n++) {
        await turn(to, from, from === w.main ? w.id : other.id);
        w.b.drivers.for(from).end({ text: "" }); await w.settle();
        expect([asked, n, w.b.side.unasked(to)]).toEqual([asked, n, !asked]);
        [from, to] = [to, from];
      }
      w.b.drivers.for(from).end({ text: "" }); await w.settle();
    }
    await w.b.shutdown();
  });

  test("a coding session that passes the word on passes on who began it too", async () => {
    const w = await world(), other = await w.b.bots.createBot({ name: "Luna", instructions: "You are Luna.", model: "fireworks/kimi-k3" }, { kind: "user" });
    await w.settle();
    const luna = `b_${other.id}`, code = new FakeSessionDriver({ canFold: false });
    w.b.host.open({ id: "s_code", kind: "coding", computer: "Studio", backend: "codex", startedBy: { kind: "user" } }, code);
    w.b.drivers.for(luna).end({ text: "Hi." }); await w.settle();
    for (const asked of [false, true]) {
      if (asked) await w.tells("Ask the coding session.");
      await w.b.host.deliver("s_code", { from: "session", session: w.main, text: "Tell Luna." }); await w.settle();
      w.b.drivers.for(w.main).end({ text: "" }); await w.settle();
      await w.b.host.deliver(luna, { from: "session", session: "s_code", text: "From the other bot." }); await w.settle();
      expect([asked, w.b.side.unasked(luna)]).toEqual([asked, !asked]);
      code.end({ text: "" }); w.b.drivers.for(luna).end({ text: "" }); await w.settle();
    }
    await w.b.shutdown();
  });
});

describe("a routine a bot makes by itself", () => {
  test("the engine knows by the turn which those are, and the list says so; one the person asked for has no such word", async () => {
    const w = await world();
    // (A new bot's first words: nobody asked for that turn.)
    expect((await w.call("CreateRoutine", WATCH)).text).toContain("you made it by yourself");
    await w.ends("Hi.");
    await w.tells("Remind me of the pizza in 20 minutes.");
    const pizza = (await w.call("CreateRoutine", { name: "Pizza", instructions: "Remind them of the pizza.", schedule: "in 20m", thread: "main" })).text;
    expect([pizza.includes("next 2026-12-26"), pizza.includes("by yourself")]).toEqual([true, false]);
    expect(w.mine().map((r) => [r.name, r.thread, r.once])).toEqual([["Parcel", "fork", undefined], ["Pizza", "main", true]]);
    await w.b.shutdown();
  });

  test("twenty at most, a quarter of an hour apart at the closest; one the person asked for is no matter of that", async () => {
    const w = await world();
    for (const schedule of ["every 5m", "*/5 * * * *"]) expect((await w.call("CreateRoutine", { ...WATCH, schedule })).text).toContain("every 15 minutes at most");
    for (let n = 1; n <= 20; n++) expect((await w.call("CreateRoutine", { ...WATCH, name: `Parcel ${n}` })).isError).toBe(false);
    expect((await w.call("CreateRoutine", { ...WATCH, name: "Parcel 21" })).text).toContain("Delete one nobody needs");
    await w.ends("Hi.");
    // One the person asked for is no matter of that.
    await w.tells("Look every five minutes.");
    expect((await w.call("CreateRoutine", { ...WATCH, name: "Asked", schedule: "every 5m" })).isError).toBe(false);
    await w.b.shutdown();
  });

  test("made in a turn nobody asked for, its runs are judged as such until the person saw it", async () => {
    const w = await world();
    expect((await w.call("CreateRoutine", WATCH)).isError).toBe(false);
    const r = w.mine()[0]!, file = () => readFileSync(routineFilePath(w.home, w.id, "parcel"), "utf8");
    expect(file()).toContain("byItself: true\nunasked: true");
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

  test("a file from before with the bot's own reason in it is one it made by itself", async () => {
    const w = await world();
    await w.ends("Hi.");
    const file = routineFilePath(w.home, w.id, "parcel");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "---\nid: r_7k2m9q4x1c8v\nname: Parcel\nchat: true\nown: You are waiting for a parcel\ntriggers:\n  - schedule: every 6h\n---\nLook where the parcel is.\n");
    await w.engine.rescan();
    expect(w.mine()[0]).toMatchObject({ state: "active", thread: "fork" });
    expect(w.engine.file("r_7k2m9q4x1c8v")!.byItself).toBe(true);
    await w.b.shutdown();
  });

  test("from 90 % of the plan its runs are passed over, and one the person asked for runs", async () => {
    let used = 95;
    const w = await world({ plan: () => used });
    await w.call("CreateRoutine", WATCH);
    await w.ends("Hi.");
    await w.tells("hello");
    await w.call("CreateRoutine", { ...WATCH, name: "Asked" });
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
    await w.call("CreateRoutine", WATCH);
    await w.call("CreateRoutine", { ...WATCH, name: "Price", schedule: "every 30d" });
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
    expect(w.reports()[0]!.lately).toContain("Remove with DeleteRoutine what you made yourself");
    expect(w.engine.get(id)!.lately).toEqual({ runs: 4, brought: 1 });
    await w.b.shutdown();
  });

  test("a run that ends with a sentence instead of the word is asked once, and only a clear \"nothing\" keeps it from the conversation", async () => {
    // (Word for word what a run said on 26 December whose instructions were to send no message when all is well; it cost the conversation a turn.)
    const well = "The auto clicker looks healthy. It is still running with an uptime of about 41 minutes, so I sent no message.";
    const w = await world();
    await w.tells("hello");
    await w.call("CreateRoutine", WATCH);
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

  test("on the model MOSS runs itself, an answer to that question that doesn't come, or doesn't stop, leaves the run's own words as its report", async () => {
    const w = await world();
    await w.tells("hello");
    await w.call("CreateRoutine", WATCH);
    await w.ends();
    const id = w.mine()[0]!.id;
    const asked = async (said: string) => {
      const from = w.sides("Parcel").length;
      w.clock.advance(Math.max(0, w.engine.get(id)!.nextRunAt! - w.clock.now())); await w.settle();
      expect(w.sides("Parcel").length).toBe(from + 1);
      const d = w.b.drivers.for(w.sides("Parcel").at(-1)!.id);
      d.emit({ type: "continuity_warning", threadId: "main", warning: "local_model", text: "No internet: the local model answers." });
      d.end({ text: said }); await w.settle();
      expect((d.turns.at(-1)!.input as Told).text).toBe(ENDING_QUESTION);
      return d;
    };
    await asked("The parcel is in Porto.");
    w.clock.advance(SMALL_ENDING.ms - 1); await w.settle();
    expect(w.reports()).toEqual([]);
    w.clock.advance(1); await w.settle();
    expect(w.reports().map((r) => r.text)).toEqual(["The parcel is in Porto."]);
    const long = await asked("The parcel is in Faro.");
    long.emit({ type: "assistant_delta", threadId: "main", delta: "and ".repeat(SMALL_ENDING.characters / 4 + 1) }); await w.settle();
    expect(w.reports().map((r) => r.text)).toEqual(["The parcel is in Porto.", "The parcel is in Faro."]);
    // Each run is over, its turn with it, and the log says why it was cut.
    expect(w.sides("Parcel").map((s) => s.status)).toEqual(["stopped", "stopped"]);
    expect(w.engine.runs(id).runs.map((r) => r.outcome)).toEqual(["done", "done"]);
    expect(w.b.warnings.filter((x) => x.includes("short question")).map((x) => [x.includes("time limit after 60.0 s: 0 characters written, nothing more was coming"), x.includes("length limit"), x.includes("more was still coming")])).toEqual([[true, false, false], [false, true, true]]);
    await w.b.shutdown();
  });

  test("how a last message is read", () => {
    for (const none of ["NOTHING", "**Nothing.**", "", "The clicker looks healthy.\n\nNOTHING"]) expect([none, endingOf(none)]).toEqual([none, { nothing: true }]);
    for (const [said, report] of [["REPORT: It came.", "It came."], ["**REPORT:** It came.\nTwo parcels.", "It came.\nTwo parcels."], ["REPORT\nIt came.", "It came."], ["REPORT: The shop said:\nnothing", "The shop said:\nnothing"]] as const) expect(endingOf(said)).toEqual({ report });
    for (const neither of ["All looks well.", "Nothing new since yesterday, but the price fell.", "Report on the parcel: it came.", "REPORTED it."]) expect([neither, endingOf(neither)]).toEqual([neither, undefined]);
  });

  test("after five in a row that brought nothing its run is asked: keep, change or delete", async () => {
    const w = await world();
    await w.tells("hello");
    await w.call("CreateRoutine", WATCH);
    await w.ends();
    const id = w.mine()[0]!.id;
    for (let n = 0; n < 5; n++) expect(await w.run(id, "NOTHING")).not.toContain("Decide now");
    expect(await w.run(id, "NOTHING")).toContain("Its last 5 runs brought nothing. Decide now: keep it, change");
    await w.b.shutdown();
  });

  test("a reminder the person asked for is told whatever its run says", async () => {
    const w = await world();
    await w.tells("Remind me of the pizza in 20 minutes.");
    await w.call("CreateRoutine", { name: "Pizza", instructions: "Remind them of the pizza.", schedule: "in 20m", thread: "new" });
    await w.ends();
    const id = w.mine()[0]!.id;
    expect(await w.run(id, "NOTHING")).not.toContain("the single word NOTHING");
    expect(w.reports()).toHaveLength(1);
    expect(w.mine()).toEqual([]);
    expect((await w.call("ListRoutines")).text).toContain('Ran once, and gone:');
    expect((await w.call("ListRoutines", { id })).text).toContain("ran once and is gone");
    await w.b.shutdown();
  });
});

test("the line on what a run that knows the conversation costs: only for one that comes back after the cache has gone, in a long conversation", () => {
  const prices = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }, line = (chat: number, spec: string, more = {}) => copyCostLine({ chat, prices, lifeMs: 5 * MIN, spec: parseWhen(spec), ...more });
  expect(quietCopyCost(100_000, prices)).toBeCloseTo(4.4, 1);
  expect(line(100_000, "every 6h")).toContain("a run that brings nothing costs about 4.4 times one without it, one with a report about the same");
  expect([line(100_000, "every 3m"), line(20_000, "every 6h"), line(100_000, "at 2026-12-27T08:00:00Z"), line(100_000, "every 30m", { lifeMs: HOUR }), line(100_000, "every 6h", { prices: undefined })]).toEqual(Array(5).fill(undefined));
  // Kept for an hour the conversation costs more to write, and a run without it does not: 6.7, never the smaller number.
  expect(line(100_000, "every 6h", { lifeMs: HOUR })).toContain("about 6.7 times");
  // A long one is dearer even while the cache lives and with a report, and that is said with its size.
  expect(warmReportCost(100_000, prices)).toBeLessThan(1);
  expect(line(200_000, "every 3m")).toContain("This conversation is long (about 200,000 tokens now), and every step of a run reads it again: even with a report a run costs about 1.4 times");
  expect(line(140_000, "every 3m")).toBeUndefined();
});
