// The free allowance of a provider reached with the person's MOSS account is used up (`src/allowance-wait.ts`): what waits, what the conversation says and
// what goes on, over the real session host with scripted drivers. Through MOSS Cloud itself: test/runtime-sdk/moss-cloud.e2e.test.ts.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { ALLOWANCE_NOTE, AllowanceWait, GOES_ON, limitEnds, usedUpText, whenWords, withAllowanceWait } from "../src/allowance-wait";
import type { BotSessionContext } from "../src/bots/service";
import { FakeClock } from "../src/contracts/fakes/clock";
import type { SessionDriver, TurnControl } from "../src/contracts/session-host";
import type { BotWarning } from "../src/bots/warnings";
import { setAccountProvidersSource } from "../src/runtime-sdk/account-use";
import { DurableSessionHost } from "../src/sessions/durable-host";
import { cleanUp, cleanUpWith, temp } from "./local-model/helpers";

beforeAll(() => setAccountProvidersSource(() => new Set(["free"])));
afterAll(() => setAccountProvidersSource(undefined));
afterEach(cleanUp);
const until = async (what: () => boolean, why: string): Promise<void> => { for (let i = 0; i < 400 && !what(); i++) await Bun.sleep(5); expect([why, what()]).toEqual([why, true]); };
const HOUR = 3_600_000;
const NOW = new Date(2026, 11, 24, 21, 30, 20).getTime();
/** What the person would read of it where nothing waits (`projector/failure-words.ts`). */
const SENTENCE = "MOSS Cloud is used up for now. Try again later, or choose another model.";
/** The runtime's words for the service's refusal, 1 hour 29 minutes and 40 seconds before 23:00. */
const SPENT = "your plan's usage limit is reached: HTTP 429 — usage limit reached — resets in 90 min";

function computer(o: { skip?: boolean; /** The turn's end names no reason: the record alone does. */ silent?: boolean } = {}) {
  const s = { now: NOW, spent: true, models: { luna: "free/ember", wren: "free/ember" } as Record<string, string>, works: false };
  const asked: { bot: string; text: string }[] = [];
  const bell: BotWarning[] = [];
  const wait: AllowanceWait = new AllowanceWait({ tell: (w) => bell.push(w), name: () => "MOSS Cloud", local: () => true, resume: () => host.resume(), stillWaits: (id) => host.waiting(id) > 0 || host.turnOrigin(id) !== undefined, history: (id) => host.history(id), now: () => s.now, lookMs: 10 });
  const host = new DurableSessionHost({ home: temp(), clock: new FakeClock(), mayStart: (v) => wait.mayStart(v.id), waits: (v) => wait.waits(v.id) });
  const scripted = (ctx: BotSessionContext): SessionDriver => ({
    canFold: true, acksInputs: true, interrupt: async () => {}, stop: async () => {},
    turn: async (input, ctl) => {
      ctl.inputsTaken?.(1);
      asked.push({ bot: ctx.botId, text: (input as { text: string }).text });
      if (!s.spent) return { reason: "end_turn", text: "done" };
      if (s.works) ctl.record({ type: "tool_call", threadId: "main", callId: "c", name: "Bash", argsJson: "{}" });
      ctl.record({ type: "agent_error", threadId: "main", code: "rate_limit", message: SENTENCE, detail: SPENT });
      return { reason: "failed", failure: "error", ...(o.silent === true ? {} : { text: SPENT }), said: SENTENCE };
    },
  });
  const driver = withAllowanceWait(scripted, wait, () => o.skip === true);
  const contexts = Object.fromEntries(["luna", "wren"].map((bot) => [bot, { sessionId: `b_${bot}`, botId: bot, kind: "bot", current: () => ({ id: bot, model: s.models[bot] }) } as unknown as BotSessionContext]));
  for (const bot of ["luna", "wren"]) host.open({ id: `b_${bot}`, kind: "bot", bot, computer: "Studio" }, driver(contexts[bot]!));
  cleanUpWith(() => { wait.close(); return host.close?.(); });
  const say = (bot: string, text: string) => host.sendUser(`b_${bot}`, { text, device: "d_user", sentAt: 1, clientMessageId: crypto.randomUUID() });
  const records = (bot: string, type: string) => host.history(`b_${bot}`).flatMap((r) => (r.type === "driver" && r.event.type === type ? [r.event] : []));
  const ends = (bot: string) => host.history(`b_${bot}`).flatMap((r) => (r.type === "turn_ended" ? [r.end] : []));
  return { s, asked, bell, wait, host, say, records, ends, driver: driver(contexts.luna!) };
}

describe("the allowance is used up", () => {
  test("the message waits, the conversation says of each when it goes on and what else there is, and no other bot asks in vain", async () => {
    const c = computer();
    await c.say("luna", "one");
    await until(() => c.ends("luna").length === 1, "the held turn");
    expect(c.ends("luna")).toEqual([{ reason: "interrupted", held: true }]);
    expect(c.records("luna", "agent_error")).toEqual([]);
    expect(c.records("luna", "continuity_warning").map((n) => [n.warning, n.text])).toEqual([[ALLOWANCE_NOTE, "MOSS Cloud is used up for today. This waits until 23:00, or goes on now with another model: the local model, an API key or a sign-in, in Settings."]]);
    // The same behind the bell, until it is new.
    expect(c.bell).toEqual([{ warning: ALLOWANCE_NOTE, title: "MOSS Cloud is used up for today", said: "Your messages wait until 23:00, or go on now with another model: the local model, an API key or a sign-in, in Settings.", of: "free", until: new Date(2026, 11, 24, 23).getTime() }]);
    await c.say("wren", "two");
    await until(() => c.ends("wren").length === 1, "held unasked");
    await c.say("luna", "three");
    await Bun.sleep(40);
    expect([c.asked.length, c.host.waiting("b_luna"), c.host.waiting("b_wren")]).toEqual([1, 2, 1]);
    // "three" waits too, and its message took the card of the first away: said again, after it.
    const said = c.host.history("b_luna").flatMap((r) => (r.type === "input" && r.input.from === "user" && r.requeues === undefined ? [r.input.text] : r.type === "driver" && r.event.type === "continuity_warning" ? [r.event["warning"]] : []));
    expect(said).toEqual(["one", ALLOWANCE_NOTE, "three", ALLOWANCE_NOTE]);
    c.s.now += 2 * HOUR;
    c.s.spent = false;
    await until(() => c.asked.length === 4, "all sent");
    expect(c.asked.slice(1).map((a) => a.text).sort()).toEqual(["one", "three", "two"]);
    expect(c.records("luna", "continuity_warning")).toHaveLength(2);
  });

  test("where only the record of the failure names the limit, it waits just the same", async () => {
    const c = computer({ silent: true });
    await c.say("luna", "one");
    await until(() => c.ends("luna").length === 1, "the held turn");
    expect([c.ends("luna"), c.records("luna", "agent_error")]).toEqual([[{ reason: "interrupted", held: true }], []]);
    expect(c.records("luna", "continuity_warning")[0]!.text).toStartWith("MOSS Cloud is used up for today.");
  });

  test("in the middle of a turn: what was done stays, and it goes on from there with the same message", async () => {
    const c = computer();
    c.s.works = true;
    await c.say("luna", "build it");
    await until(() => c.ends("luna").length === 1, "the held turn");
    expect(c.records("luna", "tool_call")).toHaveLength(1);
    c.s.now += 2 * HOUR;
    c.s.spent = false;
    await until(() => c.ends("luna").length === 2, "goes on");
    expect(c.asked[1]!.text).toBe(`${GOES_ON}\n\nbuild it`);
    expect(c.ends("luna")[1]!.reason).toBe("end_turn");
    await c.say("luna", "thanks");
    await until(() => c.asked.length === 3, "the next one");
    expect(c.asked[2]!.text).toBe("thanks");
  });

  test("another model picked meanwhile: it goes on at once", async () => {
    const c = computer();
    await c.say("luna", "one");
    await until(() => c.ends("luna").length === 1, "the held turn");
    c.s.spent = false;
    c.s.models.luna = "openai/other";
    await until(() => c.asked.length === 2, "answered");
    expect(c.wait.usedUp("free/ember")).toBe(true);
  });

  test("another account: what was heard of the last one's no longer holds", async () => {
    const c = computer();
    await c.say("luna", "one");
    await until(() => c.ends("luna").length === 1, "the held turn");
    c.s.spent = false;
    c.wait.forget("free");
    await until(() => c.asked.length === 2, "answered");
  });

  test("a plan of the person's own that is used up is an error, as before", async () => {
    const c = computer();
    c.s.models.luna = "codex-oauth/x";
    await c.say("luna", "one");
    await until(() => c.ends("luna").length === 1, "the failed turn");
    expect([c.ends("luna")[0]!.reason, c.records("luna", "agent_error").length]).toEqual(["failed", 1]);
  });

  test("a routine that doesn't wait says its run was skipped, or stopped where it had begun, and that it runs again", async () => {
    for (const works of [false, true]) {
      const c = computer({ skip: true });
      c.s.works = works;
      const said = `MOSS Cloud is used up for today. This run ${works ? "stopped before it was finished" : "was skipped"}; the routine runs again at its next time.`;
      const end = await c.driver.turn({ from: "routine", routine: "r", name: "Morning", sideThread: "s", text: "go" } as never, { signal: new AbortController().signal, record: () => {} } as unknown as TurnControl);
      expect(end).toMatchObject({ reason: "failed", text: said, said });
    }
    expect(usedUpText({ name: "MOSS Cloud", until: new Date(2027, 0, 1).getTime(), now: NOW, local: false, run: "skipped" })).toBe("MOSS Cloud is used up for this month, by everybody together. This run was skipped; the routine runs again at its next time.");
  });
});

test("when it goes on: the full minute the words leave, said as a person would", () => {
  expect(new Date(limitEnds(SPENT, NOW)!)).toEqual(new Date(2026, 11, 24, 23, 0));
  expect(limitEnds("HTTP 429 — rate limited", NOW)).toBeUndefined();
  expect([whenWords(NOW + HOUR, NOW), whenWords(NOW + 4 * HOUR, NOW), whenWords(new Date(2027, 0, 1).getTime(), NOW)]).toEqual(["22:30", "tomorrow at 01:30", "1 January"]);
  expect(usedUpText({ name: "MOSS Cloud", until: new Date(2027, 0, 1).getTime(), now: NOW, local: false })).toBe("MOSS Cloud is used up for this month, by everybody together. This waits until 1 January, or goes on now with another model: an API key or a sign-in, in Settings.");
});
