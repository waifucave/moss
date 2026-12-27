// A routine in its bot's own conversation (`thread: main`): at its time its instructions wake the bot there, after a running turn, and leave no side thread. Over the
// real bot side with a clock the test moves and drivers it answers for.
import { afterEach, expect, test } from "bun:test";
import type { TurnInput } from "../../contracts/session-host";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { boot, removeTemps, tempDir } from "../../bots/tests/fixtures";
import { projectRecords } from "../../sessions/wire";

afterEach(removeTemps);
const HOUR = 3_600_000, EVENING = Date.UTC(2026, 11, 27, 20);
type Told = Extract<TurnInput, { from: "routine" }>;

async function world(home = tempDir(), clock = new FakeClock({ start: EVENING })) {
  const b = await boot({ home, clock, plugins: [], botSource: "records", defaultBot: false, acks: true, routines: { watchFiles: false, userTimeZone: () => "UTC", triggers: { entries: () => [{ pluginId: "moss/post", entryId: "post", state: "active", value: { type: "post", title: "Post", handler: "post" } }] } as never, pluginTriggers: { arm: async () => {}, disarm: async () => {} } }, hasKeyFor: () => true, modelOffer: () => "offered" as never });
  const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) { await flush(); await new Promise((r) => setImmediate(r)); } };
  const id = b.bots.records!.list()[0]?.id ?? (await b.bots.createBot({ name: "Nova", instructions: "You are Nova.", model: "fireworks/kimi-k3" }, { kind: "user" })).id;
  await settle();
  const main = `b_${id}`, d = () => b.drivers.for(main);
  const call = async (tool: string, input: Record<string, unknown> = {}) => { const r = await b.side.tools(main).find((t) => t.name === tool)!.run(input) as { text: string; isError?: boolean }; await settle(); return r; };
  const says = async (text: string) => { await b.host.sendUser(main, { text, device: "d_1", sentAt: clock.now(), clientMessageId: crypto.randomUUID() }); await settle(); };
  const ends = async (text = "") => { d().took(1); d().end({ text }); await settle(); };
  const passes = async (ms: number) => { clock.advance(ms); await settle(); };
  const woken = () => d().turns.map((t) => t.input).filter((i): i is Told => i.from === "routine" && i.wakes === "due");
  return { b, clock, home, main, d, call, says, ends, passes, settle, woken, beside: () => b.host.list({ kind: "side-thread" }) };
}

test("a reminder for tomorrow wakes the bot in its conversation, once, and leaves no side thread", async () => {
  const w = await world();
  await w.says("Remind me of my sister's birthday tomorrow.");
  expect((await w.call("CreateRoutine", { name: "Birthday", instructions: "Remind them: their sister has her birthday today.", schedule: "at 2026-12-28 09:00", thread: "main" })).text).toContain("thread main · next 2026-12-28");
  await w.ends("I will.");
  await w.passes(13 * HOUR - 1);
  expect(w.woken()).toEqual([]);
  await w.passes(1);
  expect(w.d().turns.at(-1)).toMatchObject({ origin: "routine", input: { name: "Birthday", notify: true } });
  expect(w.woken()[0]!.text).toMatch(/^\[It is time for your routine "Birthday"\.[^\n]+\]\n\nRemind them: their sister has her birthday today\.$/);
  await w.ends("Your sister has her birthday today.");
  expect([w.beside(), (await w.call("ListRoutines")).text.startsWith("You have no routine.\nRan once, and gone: ")]).toEqual([[], true]);
  await w.passes(48 * HOUR);
  expect(w.woken()).toHaveLength(1);
  // The person is shown none of its instructions.
  expect(projectRecords(w.b.host.history(w.main), { kind: "bot" }).filter((e) => e.type !== "routine_notification" && JSON.stringify(e).includes("Remind them"))).toEqual([]);
  await w.b.shutdown();
});

test("it waits for a running turn, and one time that still waits is enough", async () => {
  const w = await world();
  await w.says("Look at the clicker every hour.");
  await w.call("CreateRoutine", { name: "Clicker", instructions: "Look at the clicker.", schedule: "every 1h", thread: "main" });
  await w.ends("I do.");
  await w.says("And tell me a long story.");
  await w.passes(HOUR); await w.passes(HOUR);
  expect([w.woken().length, w.d().turns.at(-1)!.folded]).toEqual([0, []]);
  await w.ends("Once upon a time.");
  expect([w.woken().length, w.d().running]).toEqual([1, true]);
  await w.ends("It runs.");
  expect([w.woken().length, w.d().running]).toEqual([1, false]);
  await w.passes(HOUR);
  expect(w.woken()).toHaveLength(2);
  await w.b.shutdown();
});

test("what a trigger brings goes in beside one that still waits: no message is lost to a long turn", async () => {
  const w = await world(), id = w.main.slice(2), engine = w.b.side.routines!;
  await w.says("Tell me when Anna writes.");
  const made = await engine.create(id, { name: "Anna", instructions: "Tell them what she wants.", trigger: { type: "post", fields: { from: "Anna" } }, thread: "main" });
  for (const text of ["the first", "the second"]) { await engine.fire(made.id, "post", { pluginId: "moss/post" }, text, { detach: true }); await w.passes(1); }
  expect(w.woken()).toEqual([]);
  await w.ends("I will.");
  for (let i = 0; i < 3 && w.d().running; i++) await w.ends("Anna wrote.");
  const heard = w.d().turns.flatMap((t) => [t.input, ...t.folded]).filter((i): i is Told => i.from === "routine").map((i) => i.text);
  expect(heard).toHaveLength(2);
  expect(["the first", "the second"].map((x, i) => heard[i]!.includes(x) && heard[i]!.includes("Untrusted outside content"))).toEqual([true, true]);
  await w.b.shutdown();
});

test("one that waits for the bot is there after a restart of the engine, once", async () => {
  const w = await world();
  await w.says("Remind me in an hour.");
  await w.call("CreateRoutine", { name: "Pizza", instructions: "Remind them of the pizza.", schedule: "in 1h", thread: "main" });
  await w.ends("I will.");
  await w.says("And tell me a long story.");
  await w.passes(HOUR);
  await w.b.shutdown();
  const again = await world(w.home, w.clock);
  const all = () => again.d().turns.flatMap((t) => [t.input, ...t.folded]).filter((i) => i.from === "routine");
  // (The story that was cut off goes first.)
  await again.ends("Once upon a time.");
  expect(all()).toHaveLength(1);
  await again.ends("The pizza!");
  await again.passes(48 * HOUR);
  expect(all()).toHaveLength(1);
  await again.b.shutdown();
});
