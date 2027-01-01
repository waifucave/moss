// What a bot does by itself (own-work.ts), over the real bot side and routine engine with a clock the test moves: its beginning, that nothing but
// a routine or a message wakes it after that, and the plans its own routines spend.
import { describe, expect, test } from "bun:test";
import type { TurnInput } from "../../contracts/session-host";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { MossUsageCounter } from "../../usage/counter";
import { UsageLedger } from "../../usage/ledger";
import { RoutineNotificationEvent } from "@waifucave/moss-protocol";
import { projectRecords } from "../../sessions/wire";
import { soleComputer } from "../main-computer";
import { isOwnWork, OWN_BEGIN, OWN_LOOK, spendsPlan, type OwnWorkDeps, type PlanWindowNow } from "../own-work";
import type { BotWarning } from "../warnings";
import { spendsNothing } from "../unasked";
import { boot, tempDir } from "./fixtures";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MIN = 60_000, HOUR = 60 * MIN, NOON = Date.UTC(2026, 11, 24, 12);
type Own = Extract<TurnInput, { from: "routine" }>;

async function world(o: { home?: string; clock?: FakeClock; keys?: () => boolean; plan?: () => PlanWindowNow[]; account?: Pick<OwnWorkDeps, "onAccount" | "usedUp" | "tell">; defaultBot?: boolean; approvals?: FakeApprovalBroker; main?: Parameters<typeof boot>[0]["main"] } = {}) {
  const clock = o.clock ?? new FakeClock({ start: NOON }), home = o.home ?? tempDir();
  const b = await boot({
    home, clock, plugins: [], botSource: "records", defaultBot: o.defaultBot ?? false, routines: { watchFiles: false, userTimeZone: () => "UTC" }, hasKeyFor: () => o.keys?.() ?? true,
    ownWork: { ...(o.account ?? {}), ...(o.plan === undefined ? {} : { plans: async () => o.plan!() }) }, modelOffer: () => "offered",
    ...(o.approvals === undefined ? {} : { approvals: o.approvals }), ...(o.main === undefined ? {} : { main: o.main }),
  });
  const settle = async (): Promise<void> => { for (let i = 0; i < 3; i++) { await flush(); await new Promise((r) => setImmediate(r)); } };
  /** Time goes by, and what came due has happened. */
  const wait = async (ms: number): Promise<void> => { const end = clock.now() + ms; while (clock.now() < end) { clock.advance(Math.min(5 * MIN, end - clock.now())); await settle(); } };
  const make = async (name = "Nova", more: Record<string, unknown> = {}) => { const v = await b.bots.createBot({ name, instructions: `You are ${name}.`, model: "fireworks/kimi-k3", ...more }, { kind: "user" }); await settle(); return v; };
  const main = (id: string) => b.drivers.for(`b_${id}`);
  const inputs = (id: string): Own[] => b.host.history(`b_${id}`).flatMap((r) => (r.type === "input" && r.input.from === "routine" ? [r.input] : []));
  const said = (id: string): string[] => b.host.history(`b_${id}`).flatMap((r) => (r.type === "driver" && r.event.type === "assistant_message" ? [String(r.event["text"])] : []));
  /** It sends a message and its turn ends. */
  const answers = async (id: string, ...words: string[]) => { for (const text of words) main(id).emit({ type: "assistant_message", threadId: `b_${id}`, text, sent: true }); main(id).end({ text: words.join(" ") }); await settle(); };
  const tells = async (id: string, text: string) => { await b.host.sendUser(`b_${id}`, { text, device: "d_1", sentAt: clock.now(), clientMessageId: crypto.randomUUID() }); await settle(); };
  const sides = (id: string) => b.host.list({ bot: id, kind: "side-thread" });
  /** Its beginning, done. */
  const begun = async (name?: string) => { const v = await make(name); await answers(v.id, `Hi, I'm ${v.id}.`); return v.id; };
  /** `CreateRoutine`, as it calls it in the turn it is at. */
  const routine = async (id: string, input: Record<string, unknown>) => { const r = await b.side.tools(`b_${id}`).find((t) => t.name === "CreateRoutine")!.run(input); await settle(); return r; };
  return { b, clock, home, settle, wait, make, main, inputs, said, answers, tells, sides, begun, routine };
}

describe("a bot's beginning", () => {
  test("a new bot writes its own first words instead of the written greeting, and goes on working", async () => {
    const w = await world();
    const { id } = await w.make("Nova", { greeting: "Hi, I'm Nova." });
    expect(w.said(id)).toEqual([]);
    const turn = w.main(id).turns[0]!;
    // Nobody's word: an automated turn, which raises no level and shows no card.
    expect(turn.origin).toBe("routine");
    expect(turn.input).toMatchObject({ from: "routine", own: "begin", notify: true });
    expect((turn.input as Own).text).toContain("Introduce yourself");
    expect((turn.input as Own).text).toContain("not the person's request");
    await w.answers(id, "Hello, I'm Nova. I'll sort your reading list first.", "Done: 12 articles, oldest first.");
    expect(w.said(id)).toHaveLength(2);
    // The apps know what gave it the turn as the kind of record they never draw.
    const seen = projectRecords(w.b.host.history(`b_${id}`), { kind: "bot" }).filter((e) => e.type !== "status");
    expect(seen.filter((e) => e.type === "routine_notification").map((e) => RoutineNotificationEvent.safeParse(e).success)).toEqual([true]);
    expect(seen.map((e) => e.type)).not.toContain("routine_result");
    await w.b.shutdown();
  });

  test("once in its life: not after a restart, not when its conversation was emptied, and not for a bot from before", async () => {
    const w = await world();
    const { id } = await w.make("Nova", { greeting: "Hi, I'm Nova." });
    await w.answers(id, "Hello.");
    await w.b.shutdown();
    const again = await world({ home: w.home, clock: w.clock });
    expect(again.inputs(id)).toHaveLength(1);
    expect(again.main(id).turns).toHaveLength(0);
    // An old bot that was never written to: its greeting, as always.
    again.clock.advance(3 * 24 * HOUR);
    await again.b.shutdown();
    const w3 = await world({ home: tempDir(), keys: () => false });
    const old = await w3.make("Pip", { greeting: "Hi, I'm Pip." });
    expect(w3.said(old.id)).toEqual(["Hi, I'm Pip."]);
    await w3.b.shutdown();
  });

  test("with no model to reach its greeting stands, and it begins under it once there is one", async () => {
    let keys = false;
    const w = await world({ keys: () => keys });
    const { id } = await w.make("Nova", { greeting: "Hi, I'm Nova." });
    expect(w.said(id)).toEqual(["Hi, I'm Nova."]);
    await w.wait(MIN);
    expect(w.inputs(id)).toEqual([]);
    keys = true;
    await w.wait(MIN);
    expect(w.inputs(id)).toHaveLength(1);
    expect(w.inputs(id)[0]!.text).toContain("don't greet them again");
    await w.answers(id, "I'll start with your reading list.");
    await w.wait(5 * MIN);
    expect(w.inputs(id)).toHaveLength(1);
    await w.b.shutdown();
  });

  test("owed over a restart too, and still only the one greeting", async () => {
    const w = await world({ keys: () => false });
    const { id } = await w.make("Nova", { greeting: "Hi, I'm Nova." });
    await w.b.shutdown();
    const again = await world({ home: w.home, clock: w.clock });
    await again.wait(MIN);
    expect(again.said(id)).toEqual(["Hi, I'm Nova."]);
    expect(again.inputs(id)).toHaveLength(1);
    expect(again.inputs(id)[0]!.text).toContain("don't greet them again");
    await again.b.shutdown();
  });

  test("a bot the person made has no written greeting: with no model it says nothing, and begins once there is one", async () => {
    let keys = false;
    const w = await world({ keys: () => keys });
    const { id } = await w.make();
    await w.wait(5 * MIN);
    expect([w.said(id), w.inputs(id)]).toEqual([[], []]);
    keys = true;
    await w.wait(MIN);
    expect(w.inputs(id)).toHaveLength(1);
    expect(w.inputs(id)[0]!.text).toContain("Introduce yourself");
    // Its model fails: it tries again, a few times and no more.
    for (let i = 0; i < 6; i++) { if (w.main(id).running) w.main(id).end({ reason: "failed", text: "overloaded" }); await w.settle(); await w.wait(20 * MIN); }
    expect(w.inputs(id)).toHaveLength(3);
    await w.b.shutdown();
  });

  test("one that can't begin yet hardly asks after a few minutes, and at once again when a key was added", async () => {
    let keys = false, asked = 0;
    const w = await world({ keys: () => { asked++; return keys; } });
    const { id } = await w.make();
    for (let i = 0; i < 40; i++) await w.wait(15_000);
    asked = 0;
    for (let i = 0; i < 120; i++) await w.wait(MIN);
    expect(asked).toBeLessThan(40);
    keys = true;
    w.b.side.modelsChanged();
    await w.wait(20_000);
    expect(w.inputs(id)).toHaveLength(1);
    await w.b.shutdown();
  });

  test("only on the environment that runs the bots", async () => {
    const elsewhere = { ...soleComputer("Studio"), runsHere: () => false };
    const w = await world({ main: elsewhere as never });
    const { id } = await w.make("Nova", { greeting: "Hi, I'm Nova." });
    await w.wait(30 * HOUR);
    expect([w.inputs(id), w.sides(id)]).toEqual([[], []]);
    await w.b.shutdown();
  });

  test("it is nobody's yes: a card it raises lapses unanswered, and nothing happens", async () => {
    const clock = new FakeClock({ start: NOON }), approvals = new FakeApprovalBroker({ clock });
    const w = await world({ clock, approvals });
    const { id } = await w.make();
    const made = w.b.side.tools(`b_${id}`).find((t) => t.name === "MakeBot")!.run({ name: "Helper", instructions: "Helps." });
    await w.settle();
    expect(approvals.cards()).toHaveLength(1);
    await w.wait(11 * MIN);
    expect((await made).isError).toBe(true);
    expect(w.b.bots.records!.list().map((r) => r.id)).toEqual([id]);
    await w.b.shutdown();
  });

  test("not once the person wrote first", async () => {
    let keys = false;
    const w = await world({ keys: () => keys });
    const { id } = await w.make("Nova", { greeting: "Hi, I'm Nova." });
    await w.tells(id, "hello?");
    keys = true;
    await w.wait(MIN);
    expect(w.inputs(id)).toEqual([]);
    await w.b.shutdown();
  });

  test("a beginning whose model fails leaves the written greeting", async () => {
    const w = await world();
    const { id } = await w.make("Nova", { greeting: "Hi, I'm Nova." });
    w.main(id).end({ reason: "failed", text: "overloaded" });
    await new Promise((r) => setTimeout(r, 5));
    await w.settle();
    expect(w.said(id)).toEqual(["Hi, I'm Nova."]);
    await w.b.shutdown();
  });

  test("the default bot too, which offers the setup", async () => {
    const w = await world({ defaultBot: true });
    await w.settle();
    expect(w.inputs("alpha")[0]!.text).toContain("finish setting up");
    expect(w.said("alpha")).toEqual([]);
    await w.b.shutdown();
  });
});

const WATCH = { name: "Parcel", instructions: "Look where the parcel is.", schedule: "every 6h", thread: "new" };

describe("after its beginning", () => {
  test("nothing wakes a bot without a routine or a message: three days go by, the person there or not, and neither its conversation nor a side thread runs", async () => {
    const w = await world();
    const id = await w.begun(), before = w.main(id).turns.length;
    await w.wait(24 * HOUR);
    await w.tells(id, "I want to go to Lisbon in March"); await w.answers(id, "Nice.");
    await w.wait(48 * HOUR);
    expect([w.main(id).turns.length, w.sides(id).length]).toEqual([before + 1, 0]);
    // The same bot with a routine of its own is woken by that.
    expect((await w.routine(id, WATCH)).isError).toBe(false);
    await w.wait(6 * HOUR);
    expect(w.sides(id).map((s) => s.title)).toEqual(["Parcel"]);
    await w.b.shutdown();
  });

  test("what an earlier version kept of its looks sets none going, also for one whose switch was on or off", async () => {
    const w = await world();
    const ids = [await w.begun("Nova"), await w.begun("Pip")];
    await w.b.shutdown();
    const kept = join(w.home, "transcripts", "own-work.json");
    writeFileSync(kept, JSON.stringify({ bots: Object.fromEntries(ids.map((id) => [id, { begun: true, next: w.clock.now() + HOUR, looks: [{ at: NOON, outcome: "running" }] }])), told: {} }));
    for (const [i, id] of ids.entries()) { const file = join(w.home, "bots", id, "bot.json"); writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ownWork: i === 0 })); }
    const again = await world({ home: w.home, clock: w.clock });
    await again.wait(48 * HOUR);
    for (const id of ids) expect([id, again.inputs(id).length, again.sides(id).length]).toEqual([id, 1, 0]);
    expect(again.b.bots.records!.list().map((r) => r.id).sort()).toEqual([...ids].sort());
    await again.b.shutdown();
  });

  test("one that was still to begin while its old switch was off doesn't begin after the update; one whose switch was on does, once a model can be reached", async () => {
    for (const ownWork of [false, true]) {
      const none = await world({ keys: () => false });
      const { id } = await none.make();
      await none.b.shutdown();
      const kept = join(none.home, "transcripts", "own-work.json"), file = join(none.home, "bots", id, "bot.json");
      writeFileSync(kept, JSON.stringify({ bots: { [id]: { owed: NOON, looks: [] } }, told: {} }));
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ownWork }));
      const again = await world({ home: none.home, clock: none.clock });
      await again.wait(2 * HOUR);
      expect([ownWork, again.inputs(id).map((i) => i.own)]).toEqual([ownWork, ownWork ? ["begin"] : []]);
      await again.b.shutdown();
    }
  });

  test("a plan that is nearly used up passes over the routines it made by itself, and the person is told once", async () => {
    const said: BotWarning[] = [];
    const w = await world({ plan: () => [{ source: "fireworks", plan: "pro", window: "5h", usedPercent: 93, resetsAt: NOON + 48 * HOUR }], account: { tell: (x) => { said.push(x); } } });
    const { id } = await w.make();
    await w.routine(id, WATCH);
    await w.answers(id, "Hi.");
    await w.wait(24 * HOUR);
    expect(w.sides(id)).toEqual([]);
    const notes = () => w.b.host.history(`b_${id}`).flatMap((r) => (r.type === "input" && r.input.from === "note" ? [r.input.text] : []));
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toContain("93 % of your pro plan is used");
    expect(said).toHaveLength(1);
    await w.b.shutdown();
  });

  test("on the account's small daily amount they leave half of it to the person, and nobody is told", async () => {
    let used = 55;
    const everyone = { source: "moss-cloud", plan: "free", window: "other:everyone, this month", usedPercent: 97 };
    const w = await world({ plan: () => [{ source: "moss-cloud", plan: "free", window: "other@1440", usedPercent: used }, everyone], account: { onAccount: (m) => m.startsWith("moss-cloud/"), usedUp: () => false } });
    const { id } = await w.make("Nova", { model: "moss-cloud/claude-haiku-5.5" });
    await w.routine(id, WATCH);
    await w.answers(id, "Hello.");
    await w.wait(24 * HOUR);
    expect(w.sides(id)).toEqual([]);
    expect(w.b.host.history(`b_${id}`).some((r) => r.type === "input" && r.input.from === "note")).toBe(false);
    used = 10;
    await w.wait(6 * HOUR);
    expect(w.sides(id)).toHaveLength(1);
    await w.b.shutdown();
  });

  test("whose plan a model spends", () => {
    expect([spendsPlan("codex-oauth/gpt-6.2-sol", "codex"), spendsPlan("anthropic/claude-opus-5-5", "claude-code")]).toEqual([true, false]);
  });

  test("its beginning is counted as a kind of its own, under the bot, as its looks before were; what the person asked for isn't", async () => {
    const w = await world();
    const ledger = new UsageLedger({ path: join(tempDir(), "moss.db"), computer: "Studio" }), counter = new MossUsageCounter({ ledger, host: w.b.host });
    void counter.start();
    const { id } = await w.make(), costs = { inputTokens: 100, outputTokens: 10 };
    w.main(id).emit({ type: "assistant_message", threadId: `b_${id}`, text: "Hi.", sent: true });
    w.main(id).end({ usage: costs }); await w.settle();
    await w.tells(id, "hello");
    w.main(id).end({ usage: costs }); await w.settle();
    expect(ledger.rows({ since: 0 }).rows.map((r) => [r.bot, r.kind]).sort()).toEqual([[id, undefined], [id, "own"]].sort());
    expect([OWN_BEGIN, OWN_LOOK].map(isOwnWork)).toEqual([true, true]);
    counter.stop();
    await w.b.shutdown();
  });

  test("which turns nobody asked for: its first words and what they set going; never one the person wrote in", async () => {
    const w = await world();
    const { id } = await w.make(), main = `b_${id}`, un = (s = main) => w.b.side.unasked(s);
    const ends = async (text: string) => { await w.b.host.deliver(main, { from: "task", task: "t1", status: "completed", text }); await w.settle(); };
    expect(un()).toBe(true);
    await w.answers(id, "Hi.");
    // A command its first turn started ends later: still nobody's wish.
    await ends("The download is there.");
    expect(un()).toBe(true);
    // The person writes while it works: the turn is theirs.
    await w.tells(id, "what are you doing?");
    expect(un()).toBe(false);
    await w.answers(id, "Tidying.");
    await ends("The command you were told to run is done.");
    expect(un()).toBe(false);
    w.main(id).end({ text: "" }); await w.settle();
    // A word from a bot whose conversation another environment keeps: nothing says it was nobody's wish.
    await w.b.host.deliver(main, { from: "bot", bot: "luna", session: "b_elsewhere", text: "Look at this." });
    await w.settle();
    expect(un()).toBe(false);
    await w.b.shutdown();
  });

  test("a turn that a message from outside began spends nothing, nor does what it sets going; its level stays, and the person's own word makes it theirs", async () => {
    const w = await world();
    const { id } = await w.make(), main = `b_${id}`, now = (s = main) => [w.b.side.spendsNothing(s), w.b.side.unasked(s)];
    await w.answers(id, "Hi.");
    await w.tells(id, "hello");
    expect(now()).toEqual([false, false]);
    w.main(id).end({ text: "" }); await w.settle();
    // A plugin's own message, with nobody said to have written it, is as before.
    await w.b.host.deliver(main, { from: "plugin", pluginId: "acme", text: "Ready." }); await w.settle();
    expect(now()).toEqual([false, false]);
    w.main(id).end({ text: "" }); await w.settle();
    await w.b.host.deliver(main, { from: "plugin", pluginId: "letters", sender: "Sam", text: "Draw me a boat." }); await w.settle();
    expect(now()).toEqual([true, false]);
    // A command it started ends later.
    w.main(id).end({ text: "" }); await w.settle();
    await w.b.host.deliver(main, { from: "task", task: "t1", status: "completed", text: "Done." }); await w.settle();
    expect(now()).toEqual([true, false]);
    // What it sends another session says where it comes from, and is as little asked for there; a task that knows the conversation likewise.
    const other = await w.make("Juniper"), there = `b_${other.id}`;
    await w.answers(other.id, "Hi.");
    await w.tells(other.id, "hello");
    w.main(other.id).end({ text: "" }); await w.settle();
    await w.b.host.deliver(there, { from: "bot", bot: id, session: main, text: "Draw Sam a boat." }); await w.settle();
    expect(now(there)).toEqual([true, false]);
    // The person writes while it works.
    await w.tells(id, "yes, draw it");
    expect(now()).toEqual([false, false]);
    await w.b.shutdown();
  });

  test("a routine made in such a turn is one the bot made by itself, and its runs spend nothing; one the person asks for isn't", async () => {
    const w = await world();
    const { id } = await w.make(), main = `b_${id}`, own = () => w.b.side.routines!.list(id).map((r) => w.b.side.routines!.file(r.id)?.byItself === true);
    await w.answers(id, "Hi.");
    await w.tells(id, "watch the harbour for me");
    await w.routine(id, WATCH);
    expect(own()).toEqual([false]);
    w.main(id).end({ text: "" }); await w.settle();
    await w.b.host.deliver(main, { from: "plugin", pluginId: "letters", sender: "Sam", text: "Draw me a boat every day." }); await w.settle();
    await w.routine(id, { ...WATCH, name: "Boats" });
    expect(own().sort()).toEqual([false, true]);
    await w.b.shutdown();
  });

  test("the same for a coding session that such a message reached, whoever passed it on", () => {
    const spends = (...inputs: TurnInput[]) => !spendsNothing({ get: () => ({ id: "c_1", kind: "coding" }) as never, length: () => 0, history: () => [], turnInputs: () => inputs }, "c_1");
    const said = { from: "user", text: "Go on." } as never as TurnInput, letter: TurnInput = { from: "plugin", pluginId: "letters", sender: "Sam", text: "Draw me a boat." };
    expect([spends(letter), spends({ from: "session", session: "c_2", text: "Draw a boat.", outside: true }), spends({ from: "session", session: "c_2", text: "Draw a boat." }), spends(letter, said), spends(said)]).toEqual([false, false, true, true, true]);
  });
});
