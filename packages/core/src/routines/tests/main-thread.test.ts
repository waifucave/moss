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

test("what a trigger brings while an earlier one still waits becomes one entry with it, a restart of the engine included", async () => {
  const w = await world(), id = w.main.slice(2);
  await w.says("Tell me when Anna writes.");
  const made = await w.b.side.routines!.create(id, { name: "Anna", instructions: "Tell them what she wants.", trigger: { type: "post", fields: { from: "Anna" } }, thread: "main" });
  const comes = async (x: typeof w, text: string) => { await x.b.side.routines!.fire(made.id, "post", { pluginId: "moss/post" }, text, { detach: true }); await x.passes(1_000); };
  await comes(w, "the first");
  await comes(w, "the second");
  expect(w.woken()).toEqual([]);
  await w.b.shutdown();
  const again = await world(w.home, w.clock);
  await comes(again, "the third");
  const heard = () => again.d().turns.flatMap((t) => [t.input, ...t.folded]).filter((i): i is Told => i.from === "routine").map((i) => i.text);
  for (let i = 0; i < 3 && again.d().running; i++) await again.ends("Anna wrote.");
  expect(heard()).toHaveLength(1);
  expect(heard()[0]!.split("Tell them what she wants.")).toHaveLength(2);
  expect(heard()[0]).toContain("[This came 3 times while it waited for you. Here is all of it in order, to be looked at together.]");
  expect(["the first", "the second", "the third"].map((x) => heard()[0]!.split(x).length - 1)).toEqual([1, 1, 1]);
  expect(heard()[0]!.indexOf("the first")).toBeLessThan(heard()[0]!.indexOf("the third"));
  // Taken by the bot: what comes now is an entry of its own, with nothing from before.
  await again.says("And a long story.");
  await comes(again, "the fourth");
  await again.ends("Once upon a time.");
  expect([heard().length, heard()[1]!.includes("the fourth"), heard()[1]!.includes("the first")]).toEqual([2, true, false]);
  await again.b.shutdown();
});

test("two messages at the same clock reading both reach a routine when the first is already taken", async () => {
  const w = await world(), engine = w.b.side.routines!;
  await w.says("Tell me when Anna writes.");
  const made = await engine.create(w.main.slice(2), { name: "Anna", instructions: "Read the news.", trigger: { type: "post", fields: { from: "Anna" } }, thread: "main" });
  await w.ends("I will.");
  for (const text of ["First train", "Second train"]) {
    await engine.fire(made.id, "post", { pluginId: "moss/post" }, text);
    await w.settle();
  }
  await w.ends();
  expect(w.woken().map((i) => i.text)).toEqual([expect.stringContaining("First train"), expect.stringContaining("Second train")]);
  await w.b.shutdown();
});

test("two reminders due together each arrive once after a bot rename", async () => {
  const w = await world();
  await w.says("Remind me of both.");
  for (const name of ["Mail", "Train"]) await w.call("CreateRoutine", { name, instructions: name, schedule: "in 1h", thread: "main" });
  await w.ends("I will.");
  const { session } = await w.b.bots.fork(w.main, { title: "Check times", text: "Check train times." });
  await w.b.bots.editBot(w.main.slice(2), { name: "Nova Two" });
  await w.passes(HOUR);
  await w.ends();
  expect(w.woken().map((i) => i.name).sort()).toEqual(["Mail", "Train"]);
  w.b.drivers.for(session).end({ text: "REPORT: At eight." });
  await w.settle();
  const reports = w.b.host.history(w.main).flatMap((r) => r.type === "input" && r.input.from === "task-notification" ? [r.input] : []);
  expect(reports).toMatchObject([{ agent: session, text: "At eight." }]);
  await w.b.shutdown();
});

test("the one entry has a ceiling: the latest stay, and it says how many earlier ones were left out", async () => {
  const w = await world(), engine = w.b.side.routines!;
  await w.says("Tell me when Anna writes.");
  const made = await engine.create(w.main.slice(2), { name: "Anna", instructions: "Tell them what she wants.", trigger: { type: "post", fields: { from: "Anna" } }, thread: "main" });
  for (let i = 1; i <= 25; i++) { await engine.fire(made.id, "post", { pluginId: "moss/post" }, `word ${i}.`, { detach: true }); await w.passes(HOUR); }
  await w.ends("I will.");
  expect(w.woken()).toHaveLength(1);
  const { text } = w.woken()[0]!;
  expect(text).toContain("[This came 25 times while it waited for you. Here is all of it in order, to be looked at together. 5 earlier ones were left out: only the latest 20 are kept.]");
  expect([5, 6, 25].map((n) => text.includes(`word ${n}.`))).toEqual([false, true, true]);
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
