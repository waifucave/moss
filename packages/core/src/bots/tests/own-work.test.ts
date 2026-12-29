// What a bot does by itself (own-work.ts), over the real bot side and routine engine with a clock the test moves: its first words, its looks, what they cost
// and what they may never do.
import { describe, expect, test } from "bun:test";
import type { TurnInput } from "../../contracts/session-host";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { MossUsageCounter } from "../../usage/counter";
import { UsageLedger } from "../../usage/ledger";
import { RoutineNotificationEvent } from "@waifucave/moss-protocol";
import { projectRecords } from "../../sessions/wire";
import { soleComputer } from "../main-computer";
import { activeCatalog } from "../../runtime-sdk/model-plugins/catalog-source";
import { LOOK_LIMIT, lightForLook, spendsPlan, type OwnWorkDeps, type PlanWindowNow } from "../own-work";
import type { BotWarning } from "../warnings";
import { boot, tempDir } from "./fixtures";
import { join } from "node:path";

const MIN = 60_000, HOUR = 60 * MIN, NOON = Date.UTC(2026, 11, 24, 12);
const BIG = "anthropic/claude-opus-5-5";
type Own = Extract<TurnInput, { from: "routine" }>;

async function world(o: { home?: string; clock?: FakeClock; keys?: () => boolean; plan?: () => PlanWindowNow[]; /** Left out: a light model there is; `real`: as the catalog has it. */ light?: OwnWorkDeps["lightOf"] | "real"; account?: Pick<OwnWorkDeps, "onAccount" | "usedUp" | "tell">; random?: () => number; defaultBot?: boolean; approvals?: FakeApprovalBroker; main?: Parameters<typeof boot>[0]["main"] } = {}) {
  const clock = o.clock ?? new FakeClock({ start: NOON }), home = o.home ?? tempDir();
  const b = await boot({
    home, clock, plugins: [], botSource: "records", defaultBot: o.defaultBot ?? false, routines: { watchFiles: false, userTimeZone: () => "UTC" }, hasKeyFor: () => o.keys?.() ?? true,
    ownWork: { ...(o.account ?? {}), random: o.random ?? (() => 0.5), ...(o.light === "real" ? {} : { lightOf: o.light ?? (() => ({ model: "fireworks/kimi-light" })) }), ...(o.plan === undefined ? {} : { plans: async () => o.plan!() }) }, modelOffer: () => "offered",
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
  const side = (id: string) => b.drivers.for(sides(id).at(-1)!.id);
  /** Its beginning, done. */
  const begun = async (name?: string) => { const v = await make(name); await answers(v.id, `Hi, I'm ${v.id}.`); return v.id; };
  /** Until a look of the bot runs. */
  const look = async (id: string, from = sides(id).length) => { for (let i = 0; i < 400 && sides(id).length === from; i++) await wait(5 * MIN); expect(sides(id).length).toBe(from + 1); return side(id); };
  const looks = async (id: string) => (await b.side.methods({ localDevice: "d_1" })["bot.looks"]!({ id: `b_${id}` }, { caller: { kind: "user", client: "app" } } as never)) as { looks: { outcome: string; found?: string; said?: string }[]; next?: number };
  return { b, clock, home, settle, wait, make, main, inputs, said, answers, tells, sides, side, begun, look, looks };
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
    expect((turn.input as Own).text).toContain("who you are");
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
    expect(w.inputs(id)[0]!.text).toContain("who you are");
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

  test("a bot whose switch is off opens with its written greeting", async () => {
    const w = await world();
    const { id } = await w.make("Nova", { greeting: "Hi, I'm Nova.", ownWork: false });
    expect(w.said(id)).toEqual(["Hi, I'm Nova."]);
    await w.wait(30 * HOUR);
    expect(w.sides(id)).toEqual([]);
    await w.b.shutdown();
  });
});

describe("a bot's looks", () => {
  test("a look that finds nothing ends without a word, and is in the list", async () => {
    const w = await world();
    const id = await w.begun();
    await w.tells(id, "remind me about the dentist some day");
    await w.answers(id, "Sure.");
    const s = await w.look(id);
    const asked = s.turns[0]!;
    expect(asked.origin).toBe("routine");
    expect((asked.input as Own).text).toContain("remind me about the dentist some day");
    expect((asked.input as Own).text).toContain("NOTHING");
    s.end({ text: "NOTHING" });
    await w.settle();
    expect(w.said(id)).toHaveLength(2);
    expect(w.inputs(id)).toHaveLength(1);
    expect((await w.looks(id)).looks.map((l) => l.outcome)).toEqual(["nothing"]);
    await w.b.shutdown();
  });

  test("an empty look leaves the conversation asleep", async () => {
    const w = await world();
    const id = await w.begun();
    (await w.look(id)).end({ text: "" });
    await w.settle();
    expect(w.inputs(id).map((i) => i.own)).toEqual(["begin"]);
    expect((await w.looks(id)).looks.map((l) => l.outcome)).toEqual(["nothing"]);
    await w.b.shutdown();
  });

  test("one that finds something hands it to the bot in its conversation, once, and the next look knows of it", async () => {
    const w = await world();
    const id = await w.begun();
    await w.tells(id, "I want to go to Lisbon in March");
    await w.answers(id, "Nice.");
    (await w.look(id)).end({ text: "Prepare three routes to Lisbon for March. They said they want to go." });
    await w.settle();
    const given = w.main(id).turns.at(-1)!;
    expect(given.origin).toBe("routine");
    expect(given.input).toMatchObject({ own: "look", notify: true });
    expect((given.input as Own).text).toContain("three routes to Lisbon");
    await w.answers(id, "I looked at March: three ways to Lisbon.");
    expect((await w.looks(id)).looks[0]).toMatchObject({ outcome: "did", found: expect.stringContaining("three routes"), said: "I looked at March: three ways to Lisbon." });
    await w.wait(5 * MIN);
    await w.tells(id, "great");
    await w.answers(id, "!");
    const next = await w.look(id);
    expect((next.turns[0]!.input as Own).text).toContain("three ways to Lisbon. They answered.");
    next.end({ text: "NOTHING" });
    await w.b.shutdown();
  });

  test("two or three a day, at times that vary, in the hours the person is there", async () => {
    let n = 0;
    const w = await world({ random: () => [0.1, 0.9, 0.4, 0.7][n++ % 4]! });
    const id = await w.begun();
    const at: number[] = [];
    for (let i = 0; i < 6; i++) {
      await w.wait(5 * MIN);
      await w.tells(id, `note ${i}`);
      await w.answers(id, "ok");
      const s = await w.look(id);
      at.push(w.clock.now());
      s.end({ text: "NOTHING" });
      await w.settle();
    }
    const hours = at.map((t) => new Date(t).getUTCHours());
    for (const h of hours) { expect(h).toBeGreaterThanOrEqual(8); expect(h).toBeLessThan(23); }
    expect(new Set(at.slice(1).map((t, i) => Math.round((t - at[i]!) / (10 * MIN)))).size).toBeGreaterThan(2);
    expect((at.at(-1)! - at[0]!) / 24 / HOUR).toBeGreaterThan(1.2);
    await w.b.shutdown();
  });

  test("not while it works, not while the person writes with it, and never two bots at once: a little later instead", async () => {
    const w = await world();
    const a = await w.begun("Nova"), b = await w.begun("Pip");
    for (const id of [a, b]) { await w.tells(id, "hello"); await w.answers(id, "hi"); }
    // Both come due at the same time (one random number for both): one looks, the other is put off, also while the first one's work goes on.
    for (let i = 0; i < 2_000 && w.sides(a).length + w.sides(b).length === 0; i++) await w.wait(MIN);
    const busy = w.sides(a).length === 1 ? a : b, other = busy === a ? b : a;
    w.side(busy).end({ text: "Tidy the notes." });
    await w.settle();
    await w.wait(50 * MIN);
    expect([w.sides(busy).length, w.sides(other).length]).toEqual([1, 0]);
    await w.answers(busy, "Tidied.");
    // At work: nothing begins in it.
    await w.tells(other, "do the long thing");
    const before = w.sides(other).length;
    await w.wait(9 * HOUR);
    expect(w.sides(other).length).toBe(before);
    await w.b.shutdown();
  });

  test("a question of its nobody answered keeps looks away for some hours, not for good", async () => {
    const w = await world();
    const id = await w.begun();
    await w.tells(id, "hello");
    w.main(id).emit({ type: "question_asked", threadId: `b_${id}`, callId: "q1", questions: [{ question: "Which one?", header: "Pick", options: [{ label: "A" }, { label: "B" }] }] });
    await w.answers(id, "Which one?");
    expect(w.b.host.openQuestions(`b_${id}`)).toHaveLength(1);
    await w.wait(5.5 * HOUR);
    expect(w.sides(id)).toEqual([]);
    await w.look(id);
    await w.b.shutdown();
  });

  test("none while the bots are paused, and those missed while the environment was off are not made up", async () => {
    const w = await world();
    const id = await w.begun();
    await w.tells(id, "hello"); await w.answers(id, "hi");
    await w.b.bots.setPaused(true, { kind: "user", client: "app" } as never);
    await w.wait(24 * HOUR);
    expect(w.sides(id)).toEqual([]);
    await w.b.bots.setPaused(false, { kind: "user", client: "app" } as never);
    await w.b.shutdown();
    w.clock.advance(3 * 24 * HOUR);
    const later = await world({ home: w.home, clock: w.clock });
    await later.wait(10 * MIN);
    expect(later.sides(id)).toEqual([]);
    // One, within the hour, for all that passed: an environment that is only ever on for an hour looks too.
    await later.wait(55 * MIN);
    expect(later.sides(id)).toHaveLength(1);
    if (later.side(id).running) later.side(id).end({ text: "NOTHING" });
    await later.wait(3 * HOUR);
    expect(later.sides(id)).toHaveLength(1);
    await later.b.shutdown();
  });

  test("with nothing new since the last look, or nobody answering, it looks once a day at most, and stops in the end", async () => {
    const w = await world();
    const id = await w.begun();
    await w.tells(id, "hello"); await w.answers(id, "hi");
    (await w.look(id)).end({ text: "NOTHING" });
    await w.settle();
    await w.wait(20 * HOUR);
    expect(w.sides(id)).toHaveLength(1);
    let looks = 1;
    for (let day = 0; day < 14; day++) {
      for (let i = 0; i < 288 && w.sides(id).length === looks; i++) await w.wait(5 * MIN);
      if (w.sides(id).length === looks) continue;
      looks = w.sides(id).length;
      w.side(id).end({ text: `Write tip ${day}.` });
      await w.settle();
      await w.answers(id, `Tip ${day}.`);
    }
    expect(looks).toBeLessThanOrEqual(9);
    await w.b.shutdown();
  }, 60_000);

  test("after 30 days a look goes from the page, and the session of one that found nothing with it; one that did something stays", async () => {
    const w = await world();
    const id = await w.begun();
    const looked: string[] = [];
    for (const [tool, text] of [["Read", "NOTHING"], ["Write", "NOTHING"], ["Read", "Tidy the notes."]] as const) {
      await w.wait(5 * MIN); await w.tells(id, "hello"); await w.answers(id, "hi");
      const s = await w.look(id), session = w.sides(id).at(-1)!.id;
      looked.push(session);
      s.emit({ type: "tool_call", threadId: session, callId: "c1", name: tool, argsJson: "{}" });
      s.end({ text });
      await w.settle();
      if (text !== "NOTHING") await w.answers(id, "Tidied.");
    }
    await w.looks(id);
    await w.wait(28 * 24 * HOUR);
    expect(w.sides(id).map((s) => s.id).filter((s) => looked.includes(s))).toEqual(looked);
    await w.wait(5 * MIN); await w.tells(id, "hello"); await w.answers(id, "hi");
    await w.wait(4 * 24 * HOUR);
    expect(w.sides(id).map((s) => s.id).filter((s) => looked.includes(s))).toEqual(looked.slice(1));
    expect((await w.looks(id)).looks.some((l) => l.found === "Tidy the notes.")).toBe(false);
    expect(w.said(id)).toContain("Tidied.");
    await w.b.shutdown();
  }, 120_000);

  test("a look runs on the light model of its bot's family, what it finds on the bot's own", async () => {
    const w = await world({ light: "real" });
    const { id } = await w.make("Nova", { model: BIG });
    await w.answers(id, "Hello.");
    await w.wait(5 * MIN); await w.tells(id, "hello"); await w.answers(id, "hi");
    await w.look(id);
    const light = lightForLook(activeCatalog(), BIG)!.model;
    expect(light).not.toBe(BIG);
    expect(w.sides(id)[0]!.model).toBe(light);
    expect(w.b.host.get(`b_${id}`)!.model).toBe(BIG);
    await w.b.shutdown();
  });

  test("what came of a look never holds the other bots up for good: an hour at most, and not at all once its bot is gone", async () => {
    const w = await world();
    const a = await w.begun("Nova"), b = await w.begun("Pip");
    for (const id of [a, b]) { await w.tells(id, "hello"); await w.answers(id, "hi"); }
    for (let i = 0; i < 2_000 && w.sides(a).length + w.sides(b).length === 0; i++) await w.wait(MIN);
    const busy = w.sides(a).length === 1 ? a : b, other = busy === a ? b : a;
    w.side(busy).end({ text: "Tidy the notes." });
    await w.settle();
    await w.wait(2 * HOUR);
    expect(w.sides(other)).toHaveLength(1);
    // The look stopped waiting at its limit. The conversation itself wasn't stopped.
    expect((await w.looks(busy)).looks[0]!.outcome).toBe("stopped");
    expect((await w.looks(busy)).next).toBeGreaterThan(w.clock.now());
    expect(w.main(busy).running).toBe(true);
    w.main(busy).end({ reason: "failed", failure: "error" });
    await w.settle();
    expect((await w.looks(busy)).looks[0]!.outcome).toBe("stopped");
    await w.b.shutdown();
  });

  test("a failed turn within the hour ends its look as failed", async () => {
    const w = await world(), id = await w.begun();
    (await w.look(id)).end({ text: "Tidy the notes." });
    await w.settle();
    w.main(id).end({ reason: "failed", failure: "error" });
    await w.settle();
    expect((await w.looks(id)).looks[0]!.outcome).toBe("failed");
    await w.b.shutdown();
  });

  test("Stop during compaction ends a queued look without another message from the person", async () => {
    const w = await world(), id = await w.begun(), main = `b_${id}`;
    const side = await w.look(id);
    Object.assign(w.main(id), {
      compact: ({ signal }: { signal: AbortSignal }) => new Promise<{ compacted: boolean }>((resolve) => {
        signal.addEventListener("abort", () => resolve({ compacted: false }), { once: true });
      }),
    });
    const compact = w.b.host.compact(main, "user");
    await w.settle();
    expect(w.b.host.isCompacting(main)).toBe(true);
    side.end({ text: "Tidy the notes." });
    await w.settle();
    expect(w.b.host.waiting(main)).toBe(1);
    await w.b.host.interrupt(main, { by: "user" });
    expect(await compact).toBe("dropped");
    await w.settle();
    expect(w.main(id).running).toBe(false);
    expect((await w.looks(id)).looks[0]!.outcome).toBe("failed");
    expect((await w.looks(id)).next).toBeGreaterThan(w.clock.now());
    await w.b.shutdown();
  });

  test("a look a stop cut off isn't running any more after the restart", async () => {
    const w = await world();
    const id = await w.begun();
    await w.tells(id, "hello"); await w.answers(id, "hi");
    for (let i = 0; i < 2_000 && w.sides(id).length === 0; i++) await w.wait(MIN);
    expect((await w.looks(id)).looks[0]!.outcome).toBe("running");
    await w.b.shutdown();
    const again = await world({ home: w.home, clock: w.clock });
    expect((await again.looks(id)).looks[0]!.outcome).not.toBe("running");
    expect(again.said(id)).toHaveLength(2);
    await again.b.shutdown();
  });

  test("a look has a limit of its own", async () => {
    const w = await world();
    const id = await w.begun();
    await w.tells(id, "hello"); await w.answers(id, "hi");
    const s = await w.look(id);
    for (let i = 0; i <= LOOK_LIMIT.calls; i++) s.emit({ type: "tool_call", threadId: w.sides(id).at(-1)!.id, callId: `c${i}`, name: "Read", argsJson: "{}" });
    await w.settle();
    expect(s.stopped).toBe(true);
    expect((await w.looks(id)).looks[0]!.outcome).toBe("stopped");
    expect(w.said(id)).toHaveLength(2);
    await w.b.shutdown();
  });

  test("a plan that is nearly used up stops the looks, and the person is told once", async () => {
    let used = 93;
    const resetsAt = NOON + 60 * HOUR;
    const bell: BotWarning[] = [];
    const w = await world({ account: { tell: (b) => bell.push(b) }, plan: () => [{ source: "codex", plan: "pro", window: "week", usedPercent: used, resetsAt }, { source: "claude-code", plan: "max", window: "5h", usedPercent: 99 }] });
    const { id } = await w.make("Nova", { model: "codex-oauth/gpt-6.2-sol" });
    await w.answers(id, "Hello.");
    await w.tells(id, "hello"); await w.answers(id, "hi");
    await w.wait(48 * HOUR);
    // Behind the bell too, until it is new.
    expect(bell).toEqual([{ warning: "plan", title: "93 % of your pro plan is used", said: expect.stringMatching(/^Your bots start nothing on their own until it is new \(.+\)\. They answer you as always\.$/), of: "pro week", until: resetsAt }]);
    expect(w.sides(id)).toEqual([]);
    const notes = w.b.host.history(`b_${id}`).flatMap((r) => (r.type === "input" && r.input.from === "note" ? [r.input.text] : []));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("93 % of your pro plan");
    // Said to the person; the bot takes no turn for it.
    expect(w.main(id).running).toBe(false);
    used = 4;
    await w.tells(id, "hello again"); await w.answers(id, "hi");
    (await w.look(id)).end({ text: "NOTHING" });
    await w.b.shutdown();
  });

  test("a plan its own model doesn't spend stops no look; the bot is told to start no agent on it", async () => {
    const w = await world({ plan: () => [{ source: "claude-code", plan: "max", window: "5h", usedPercent: 96 }, { source: "antigravity", plan: "pro", window: "week", usedPercent: 40 }] });
    const id = await w.begun();
    await w.tells(id, "hello"); await w.answers(id, "hi");
    (await w.look(id)).end({ text: "Tidy the notes." });
    await w.settle();
    const given = (w.main(id).turns.at(-1)!.input as Own).text;
    expect(given).toContain("nearly used up for: claude-code. Start no agent on it");
    // What needs the person is asked in words, never by a card nobody may see.
    expect(given).toContain("nothing in this moment shows them a card");
    expect(spendsPlan("codex-oauth/gpt-6.2-sol", "codex")).toBe(true);
    expect(spendsPlan("anthropic/claude-opus-5-5", "claude-code")).toBe(false);
    await w.answers(id, "Tidied.");
    await w.b.shutdown();
  });

  test("where the provider has no light model, a look runs on the bot's own, once a day at most", async () => {
    const none = await world({ light: () => undefined });
    const nova = await none.begun();
    let last = 0;
    for (let i = 0; i < 3; i++) {
      await none.wait(5 * MIN); await none.tells(nova, "hello"); await none.answers(nova, "hi");
      const s = await none.look(nova);
      if (last > 0) expect(none.clock.now() - last).toBeGreaterThanOrEqual(22 * HOUR);
      last = none.clock.now();
      expect(none.sides(nova).at(-1)!.model).toBe("fireworks/kimi-k3");
      s.end({ text: "NOTHING" });
      await none.settle();
    }
    await none.b.shutdown();
  });

  test("on the account's small daily amount: one look a day, none past half of it, none that would wait for midnight, and nobody is told", async () => {
    let used = 10, up = false;
    const everyone = { source: "moss-cloud", plan: "free", window: "other:everyone, this month", usedPercent: 97 };
    const w = await world({ plan: () => [{ source: "moss-cloud", plan: "free", window: "other@1440", usedPercent: used }, everyone], account: { onAccount: (m) => m.startsWith("moss-cloud/"), usedUp: () => up } });
    const { id } = await w.make("Nova", { model: "moss-cloud/claude-haiku-5.5" });
    await w.answers(id, "Hello.");
    let last = 0;
    const talked = async () => { await w.wait(5 * MIN); await w.tells(id, "hello"); await w.answers(id, "hi"); };
    for (let i = 0; i < 2; i++) {
      await talked();
      const s = await w.look(id);
      if (last > 0) expect(w.clock.now() - last).toBeGreaterThanOrEqual(22 * HOUR);
      last = w.clock.now();
      s.end({ text: "NOTHING" });
      await w.settle();
    }
    used = 55;
    await talked(); await w.wait(48 * HOUR);
    expect(w.sides(id)).toHaveLength(2);
    // The reading is missing, or old: the day itself says so.
    used = 0; up = true;
    await talked(); await w.wait(48 * HOUR);
    expect(w.sides(id)).toHaveLength(2);
    expect(w.b.host.history(`b_${id}`).some((r) => r.type === "input" && r.input.from === "note")).toBe(false);
    up = false;
    await talked();
    await w.look(id);
    await w.b.shutdown();
  });

  test("its usage is its own kind, under the bot; what the person asked for isn't", async () => {
    const w = await world();
    const ledger = new UsageLedger({ path: join(tempDir(), "moss.db"), computer: "Studio" }), counter = new MossUsageCounter({ ledger, host: w.b.host });
    void counter.start();
    const id = await w.begun();
    const costs = { inputTokens: 100, outputTokens: 10 };
    await w.tells(id, "hello");
    w.main(id).end({ usage: costs }); await w.settle();
    w.main(id); (await w.look(id)).end({ text: "Tidy the notes.", usage: costs });
    await w.settle();
    w.main(id).end({ usage: costs }); await w.settle();
    const rows = ledger.rows({ since: 0 }).rows.map((r) => [r.bot, r.kind]);
    expect(rows).toEqual([[id, undefined], [id, "own"], [id, "own"]]);
    expect(ledger.summary({ from: 0, to: Number.MAX_SAFE_INTEGER, groupBy: "kind", bot: id }).map((g) => [g.key, g.inputTokens])).toEqual([["-", 100], ["own", 200]]);
    counter.stop();
    await w.b.shutdown();
  });

  test("which turns nobody asked for: its first words, a look, what the look found and what those set going; never one the person wrote in", async () => {
    const w = await world();
    const { id } = await w.make(), main = `b_${id}`, un = (s = main) => w.b.side.unasked(s);
    const ends = async (text: string) => { await w.b.host.deliver(main, { from: "task", task: "t1", status: "completed", text }); await w.settle(); };
    expect(un()).toBe(true);
    await w.answers(id, "Hi.");
    // A command its first turn started ends later: still nobody's wish.
    await ends("The download is there.");
    expect(un()).toBe(true);
    w.main(id).end({ text: "" }); await w.settle();
    await w.tells(id, "hello");
    expect(un()).toBe(false);
    await w.answers(id, "hi");
    await ends("The command you were told to run is done.");
    expect(un()).toBe(false);
    w.main(id).end({ text: "" }); await w.settle();
    const look = await w.look(id);
    expect(un(w.sides(id).at(-1)!.id)).toBe(true);
    look.end({ text: "Tidy the notes." });
    await w.settle();
    expect(un()).toBe(true);
    // The person writes while it works: the turn is theirs.
    await w.tells(id, "what are you doing?");
    expect(un()).toBe(false);
    await w.answers(id, "Tidying.");
    // A word from a bot whose conversation another environment keeps: nothing says it was nobody's wish.
    await w.b.host.deliver(main, { from: "bot", bot: "luna", session: "b_elsewhere", text: "Look at this." });
    await w.settle();
    expect(un()).toBe(false);
    await w.b.shutdown();
  });

  test("turning off a bot's initiative during a look prevents its next turn", async () => {
    const w = await world();
    const id = await w.begun();
    const side = await w.look(id);
    await w.b.bots.records!.edit(id, { ownWork: false });
    await w.settle();
    side.end({ text: "Prepare a list for tomorrow." });
    await w.settle();
    expect(w.inputs(id).map((i) => i.own)).toEqual(["begin"]);
    expect((await w.looks(id)).looks[0]!.outcome).toBe("stopped");
    await w.b.shutdown();
  });

  test("the switch: off stops the looks, on again starts them", async () => {
    const w = await world();
    const id = await w.begun();
    await w.tells(id, "hello"); await w.answers(id, "hi");
    await w.b.bots.records!.edit(id, { ownWork: false });
    await w.wait(30 * HOUR);
    expect(w.sides(id)).toEqual([]);
    expect((await w.looks(id)).next).toBeUndefined();
    await w.b.bots.records!.edit(id, { ownWork: null });
    (await w.look(id)).end({ text: "NOTHING" });
    await w.b.shutdown();
  });
});
