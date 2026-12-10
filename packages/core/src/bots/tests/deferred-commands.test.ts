// A bot's command that needs the person's approval doesn't hold its turn (lane M4, bots/deferred-commands.ts): the card is
// raised and the call answered at once; the card stays open across turns and restarts; the person's answer is recorded
// and reaches the bot once as a message; an allowed command runs once when the bot runs exactly it again. Everything
// else keeps the blocking card. Through the real broker and the real durable host, on a throwaway home with fake drivers.
import type { CanUseTool } from "@waifucave/clover-agent-sdk";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, renameSync } from "node:fs";
import type { Card, Level, TurnOrigin } from "@waifucave/moss-protocol";
import { botApprovalCheck } from "../../approvals/bot-check";
import { MossApprovalBroker } from "../../approvals/broker";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import type { BotSessionContext } from "../service";
import {
  ALREADY_WAITING_REPLY, ANSWERED_EVENT, ASKED_EVENT, CARD_SENTENCE, GRANT_TTL_MS, USED_EVENT, WAITING_MAX, WAITING_REPLY, WITHDRAWN_EVENT,
  LAPSED_EVENT, answerMessage, deferredCommands, deliveryIdOf, lapsedDeliveryIdOf, lapsedMessage, tooManyWaitingReply,
} from "../deferred-commands";
import { CORE_ONLY_EVENT_TYPES } from "../../sessions/durable-host";
import { ALPHA_FOLDER, boot, pluginFromFolder, removeTemps, tempDir } from "./fixtures";

afterEach(() => removeTemps());

const PHONE = "phone0000000000000";
type Result = { behavior: string; message?: string; updatedInput?: Record<string, unknown> };

/** A bot side on `home` with the real broker, the deferred commands and the approval check over them. */
async function world(o: { home?: string; level?: Level; clock?: FakeClock; failAnswerOnce?: boolean } = {}) {
  const home = o.home ?? tempDir();
  const clock = o.clock ?? new FakeClock();
  const levels = { now: o.level ?? ("ask-risky" as Level) };
  const broker = new MossApprovalBroker({ clock, levels: () => levels.now, localComputer: "Studio", verify: () => true });
  const plugins = (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs;
  const b = await boot({ home, plugins, clock, approvals: broker });
  // The bot side's host, as the module sees it; `failAnswerOnce`: the first answer's record fails (a full disk).
  let failAnswer = o.failAnswerOnce === true;
  const host = {
    get: (id: string) => b.host.get(id),
    history: (id: string, x?: { afterSeq?: number; limit?: number }) => b.host.history(id, x),
    length: (id: string) => b.host.length(id),
    deliver: (id: string, input: Parameters<typeof b.host.deliver>[1]) => b.host.deliver(id, input),
    recordCore: (id: string, event: { type: string; [key: string]: unknown }) => {
      if (failAnswer && event.type === ANSWERED_EVENT) { failAnswer = false; throw new Error("no space left on the disk"); }
      return b.host.recordCore(id, event);
    },
  };
  const deferred = deferredCommands({ host, broker, clock });
  const check = botApprovalCheck(broker, { deferred, levelOf: () => levels.now, localComputer: "Studio" });
  const ctx = b.drivers.made.find((m) => m.ctx.sessionId === "b_alpha")!.ctx;
  mkdirSync(ctx.paths.scratch, { recursive: true });
  const origin = { now: "user" as TurnOrigin };
  const canUseTool: CanUseTool = check(ctx, () => origin.now);
  let n = 0;
  const call = (tool: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}, c: CanUseTool = canUseTool) =>
    c(tool, input, { signal: new AbortController().signal, toolUseID: `call_${++n}`, requestId: "r", ...extra } as never) as Promise<Result>;
  const cards = (): Card[] => broker.cards().filter((c) => c.session === "b_alpha");
  const answer = (card: Card, optionId: "approve" | "deny", by: "app" | "phone" = "app") =>
    by === "app"
      ? broker.answer(card.id, { optionId, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: 1 } }, { role: "app" })
      : broker.answer(card.id, { optionId, hash: card.hash, proof: { via: "device", device: PHONE, at: clock.now(), signature: "AAAA" } }, { role: "remote", device: PHONE });
  const events = (type: string) => b.host.history("b_alpha").flatMap((r) => (r.type === "driver" && r.event.type === type ? [r.event as Record<string, unknown>] : []));
  const notices = () => b.host.history("b_alpha").flatMap((r) => (r.type === "input" && r.input.from === "notice" ? [r.input as { text: string; deliveryId?: string }] : []));
  return { b, broker, clock, deferred, ctx, check: (c: BotSessionContext) => check(c, () => origin.now), origin, levels, call, cards, answer, events, notices, home, shutdown: () => b.shutdown() };
}

const cmd = (command: string, extra: Record<string, unknown> = {}) => ({ command, ...extra });

describe("a bot's command that needs the person doesn't hold its turn", () => {
  test("the call returns at once with fixed words; the card is open and recorded with the exact input, folder, computer and level; the card says the bot carried on", async () => {
    const w = await world();
    const r = await w.call("Bash", cmd("rm -rf build"));
    expect(r).toEqual({ behavior: "deny", message: WAITING_REPLY });
    expect(w.cards()).toHaveLength(1);
    expect(w.cards()[0]!.expiresAt).toBeNull();
    expect(JSON.stringify(w.cards()[0]!.fields.reason)).toContain(CARD_SENTENCE);
    const asked = w.events(ASKED_EVENT);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ tool: "Bash", input: '{"command":"rm -rf build"}', computer: "Studio", level: "ask-risky", cardId: w.cards()[0]!.id });
    expect(typeof asked[0]!.cwd).toBe("string");
    await w.shutdown();
  });

  test("the card outlives its turn: the turn's end, the person's interrupt and a failed turn leave it open", async () => {
    const w = await world();
    await w.call("Bash", cmd("make deploy"));
    expect(w.broker.withdrawSession("b_alpha")).toBe(0);
    expect(w.broker.cancelSession("b_alpha")).toBe(0);
    await w.b.host.interrupt("b_alpha");
    expect(w.cards()).toHaveLength(1);
    await w.shutdown();
  });

  test("D7 declined: recorded first, then one message that it didn't run; nothing ran and no grant is left", async () => {
    const w = await world();
    await w.call("Bash", cmd("rm -rf build"));
    expect(await w.answer(w.cards()[0]!, "deny")).toBe("accepted");
    await flush();
    expect(w.events(ANSWERED_EVENT)).toMatchObject([{ allowed: false, by: "person", optionId: "deny" }]);
    expect(w.notices().map((n) => n.text)).toEqual([answerMessage("Bash", "rm -rf build", false)]);
    expect(w.notices()[0]!.deliveryId).toBe(deliveryIdOf(w.events(ASKED_EVENT)[0]!.callId as string));
    // Recorded before it was sent.
    const log = w.b.host.history("b_alpha");
    expect(log.findIndex((r) => r.type === "driver" && r.event.type === ANSWERED_EVENT)).toBeLessThan(log.findIndex((r) => r.type === "input" && r.input.from === "notice"));
    // The same command again asks on a new card: a no grants nothing.
    expect((await w.call("Bash", cmd("rm -rf build"))).message).toBe(WAITING_REPLY);
    expect(w.cards()).toHaveLength(1);
    await w.shutdown();
  });

  test("D5 allowed: one message; the same command run again runs once without a card, recorded as used; a second identical run asks again", async () => {
    const w = await world();
    await w.call("Bash", cmd("make deploy"));
    await w.answer(w.cards()[0]!, "approve");
    await flush();
    expect(w.notices().map((n) => n.text)).toEqual([answerMessage("Bash", "make deploy", true)]);
    w.origin.now = "plugin"; // the turn the answer's message started
    expect(await w.call("Bash", cmd("make deploy"))).toEqual({ behavior: "allow", updatedInput: { command: "make deploy" } });
    expect(w.cards()).toHaveLength(0);
    expect(w.events(USED_EVENT)).toHaveLength(1);
    expect(w.events(USED_EVENT)[0]!.refused).toBeUndefined();
    expect((await w.call("Bash", cmd("make deploy"))).message).toBe(WAITING_REPLY);
    expect(w.cards()).toHaveLength(1);
    await w.shutdown();
  });

  test("a changed command gets its own card; the grant holds only for the exact input, and only within its day", async () => {
    const w = await world();
    await w.call("Bash", cmd("make deploy"));
    await w.answer(w.cards()[0]!, "approve");
    await flush();
    expect((await w.call("Bash", cmd("make deploy "))).message).toBe(WAITING_REPLY);
    expect((await w.call("Bash", cmd("make deploy", { timeout: 5000 }))).message).toBe(WAITING_REPLY);
    expect(w.cards()).toHaveLength(2);
    w.clock.advance(GRANT_TTL_MS + 1);
    expect((await w.call("Bash", cmd("make deploy"))).message).toBe(WAITING_REPLY);
    await w.shutdown();
  });

  test("the words leave no doubt: approved says run it now, exactly this command in this folder, once; declined says it did not run", () => {
    expect(answerMessage("Bash", "make deploy", true)).toStartWith("Approved: run it now; this approval is for exactly this command in this folder, once.");
    expect(answerMessage("Bash", "make deploy", true)).toEndWith("```sh\nmake deploy\n```");
    expect(answerMessage("Bash", "make deploy", false)).toStartWith("The person declined your Bash command; it did not run");
    expect(lapsedMessage("PowerShell", "Get-Item x")).toContain("lapsed unused; it did not run. Ask again if you still need it");
    expect(lapsedMessage("PowerShell", "Get-Item x")).toEndWith("```powershell\nGet-Item x\n```");
    // A command holding backticks is still one block of code.
    expect(answerMessage("Bash", "echo ```x```", false)).toContain("````sh\necho ```x```\n````");
  });

  test("an allowed command not run again within its day lapses: recorded, the bot told once, and the grant gone; after a restart it isn't told twice", async () => {
    const home = tempDir();
    const clock = new FakeClock();
    const w = await world({ home, clock });
    await w.call("Bash", cmd("make deploy"));
    const callId = w.events(ASKED_EVENT)[0]!.callId as string;
    await w.answer(w.cards()[0]!, "approve");
    await flush();
    clock.advance(GRANT_TTL_MS + 2);
    await flush();
    expect(w.events(LAPSED_EVENT)).toHaveLength(1);
    expect(w.notices().map((n) => n.deliveryId)).toEqual([deliveryIdOf(callId), lapsedDeliveryIdOf(callId)]);
    expect(w.notices()[1]!.text).toBe(lapsedMessage("Bash", "make deploy"));
    await w.shutdown();
    const again = await world({ home, clock });
    await again.deferred.restore("b_alpha");
    await flush();
    expect(again.notices()).toHaveLength(2);
    expect(again.events(LAPSED_EVENT)).toHaveLength(1);
    await again.shutdown();
  });

  test("a lapse that fell while the engine was stopped is recorded and told at the next start", async () => {
    const home = tempDir();
    const clock = new FakeClock();
    const first = await world({ home, clock });
    await first.call("Bash", cmd("make deploy"));
    await first.answer(first.cards()[0]!, "approve");
    await flush();
    await first.shutdown();
    const later = new FakeClock({ start: clock.now() + GRANT_TTL_MS + 5 });
    const again = await world({ home, clock: later });
    await again.deferred.restore("b_alpha");
    await flush();
    expect(again.events(LAPSED_EVENT)).toHaveLength(1);
    expect(again.notices().map((n) => n.text)).toContain(lapsedMessage("Bash", "make deploy"));
    await again.shutdown();
  });

  test("an approval reaches an idle bot and starts its turn", async () => {
    const w = await world();
    await w.call("Bash", cmd("make deploy"));
    const driver = w.b.drivers.for("b_alpha");
    expect(driver.turns).toHaveLength(0);
    await w.answer(w.cards()[0]!, "approve");
    await flush();
    expect(driver.turns).toHaveLength(1);
    expect(driver.turns[0]!.input).toMatchObject({ from: "notice", text: answerMessage("Bash", "make deploy", true) });
    await w.shutdown();
  });

  test("an outside-the-sandbox command: asked in the person's turn, allowed, then run again in the turn their answer started (a plugin-origin turn): it runs", async () => {
    const w = await world();
    const input = { command: "brew upgrade", dangerouslyDisableSandbox: true };
    expect((await w.call("Bash", input)).message).toBe(WAITING_REPLY);
    await w.answer(w.cards()[0]!, "approve");
    await flush();
    w.origin.now = "plugin";
    expect(await w.call("Bash", input)).toEqual({ behavior: "allow", updatedInput: input });
    // Without a grant such a turn still can't ask for one.
    expect((await w.call("Bash", input)).message).toContain("needs the user to be in the conversation");
    await w.shutdown();
  });

  test("D4 the same command asked twice while it waits: one card; a double answer resolves once and sends one message", async () => {
    const w = await world();
    await w.call("Bash", cmd("make deploy"));
    expect((await w.call("Bash", cmd("make deploy"))).message).toBe(ALREADY_WAITING_REPLY);
    expect(w.cards()).toHaveLength(1);
    const card = w.cards()[0]!;
    expect(await w.answer(card, "approve")).toBe("accepted");
    expect(await w.answer(card, "deny", "phone")).toBe("already-answered");
    await flush();
    expect(w.events(ANSWERED_EVENT)).toHaveLength(1);
    expect(w.notices()).toHaveLength(1);
    await w.shutdown();
  });

  test(`at most ${WAITING_MAX} commands wait at once: the next is refused with the plain reason and no card; one answered frees a place`, async () => {
    const w = await world();
    for (let i = 0; i < WAITING_MAX; i++) expect((await w.call("Bash", cmd(`job ${i}`))).message).toBe(WAITING_REPLY);
    expect((await w.call("Bash", cmd("job x"))).message).toBe(tooManyWaitingReply(WAITING_MAX));
    expect(w.cards()).toHaveLength(WAITING_MAX);
    await w.answer(w.cards()[0]!, "deny");
    await flush();
    expect((await w.call("Bash", cmd("job x"))).message).toBe(WAITING_REPLY);
    await w.shutdown();
  });

  test("D8 answered from another device (a phone's signed answer): the same record, the device named, one message", async () => {
    const w = await world();
    await w.call("Bash", cmd("make deploy"));
    expect(await w.answer(w.cards()[0]!, "approve", "phone")).toBe("accepted");
    await flush();
    expect(w.events(ANSWERED_EVENT)).toMatchObject([{ allowed: true, by: "person", device: PHONE }]);
    expect(w.notices()).toHaveLength(1);
    w.origin.now = "plugin";
    expect((await w.call("Bash", cmd("make deploy"))).behavior).toBe("allow");
    await w.shutdown();
  });

  test("D2 the bot mid-turn when the answer lands: the message folds into the running turn; idle, it starts one", async () => {
    const w = await world();
    await w.b.host.sendUser("b_alpha", { text: "deploy it", device: "studio", sentAt: w.clock.now(), clientMessageId: "m1" });
    await flush();
    const driver = w.b.drivers.for("b_alpha");
    expect(driver.turns).toHaveLength(1);
    await w.call("Bash", cmd("make deploy"));
    await w.answer(w.cards()[0]!, "approve");
    await flush();
    expect(driver.turns).toHaveLength(1);
    expect(driver.turns[0]!.folded.map((i) => i.from)).toEqual(["notice"]);
    driver.end();
    await flush();
    // Idle now: the next answer starts a turn of its own.
    await w.call("Bash", cmd("make clean"));
    await w.answer(w.cards()[0]!, "deny");
    await flush();
    expect(driver.turns).toHaveLength(2);
    expect(driver.turns[1]!.input.from).toBe("notice");
    await w.shutdown();
  });
});

describe("restarts", () => {
  test("D1 an approval answered after a restart: the card was still open, raised again at the start; the bot gets the message once, and the re-run runs", async () => {
    const home = tempDir();
    const first = await world({ home });
    await first.call("Bash", cmd("make deploy"));
    const before = first.cards()[0]!.id;
    await first.shutdown();
    const again = await world({ home });
    expect(await again.deferred.restore("b_alpha")).toEqual({ raised: 1, delivered: 0 });
    expect(again.cards()).toHaveLength(1);
    expect(again.cards()[0]!.id).not.toBe(before);
    // A second start in the same run raises nothing twice.
    expect(await again.deferred.restore("b_alpha")).toEqual({ raised: 0, delivered: 0 });
    expect(again.cards()).toHaveLength(1);
    await again.answer(again.cards()[0]!, "approve");
    await flush();
    expect(again.notices()).toHaveLength(1);
    again.origin.now = "plugin";
    expect((await again.call("Bash", cmd("make deploy"))).behavior).toBe("allow");
    await again.shutdown();
  });

  test("D6 an answer recorded but not delivered before a crash is delivered once at the start; again, nothing more", async () => {
    const home = tempDir();
    const first = await world({ home });
    await first.call("Bash", cmd("make deploy"));
    const callId = first.events(ASKED_EVENT)[0]!.callId as string;
    // The engine stopped between the two steps: the answer is in the log, its message isn't.
    first.b.host.recordCore("b_alpha", { type: ANSWERED_EVENT, callId, allowed: true, by: "person", at: first.clock.now() });
    await first.shutdown();
    const again = await world({ home });
    expect(await again.deferred.restore("b_alpha")).toEqual({ raised: 0, delivered: 1 });
    await flush();
    expect(again.notices().map((n) => n.deliveryId)).toEqual([deliveryIdOf(callId)]);
    expect(await again.deferred.restore("b_alpha")).toEqual({ raised: 0, delivered: 0 });
    await again.shutdown();
    const third = await world({ home });
    expect(await third.deferred.restore("b_alpha")).toEqual({ raised: 0, delivered: 0 });
    expect(third.notices()).toHaveLength(1);
    // The grant survived from the log.
    third.origin.now = "plugin";
    expect((await third.call("Bash", cmd("make deploy"))).behavior).toBe("allow");
    await third.shutdown();
  });

  test("the engine's stop cancels the card in memory only: nothing is recorded as an answer, and no message goes", async () => {
    const home = tempDir();
    const first = await world({ home });
    await first.call("Bash", cmd("make deploy"));
    first.broker.close();
    await flush();
    expect(first.events(ANSWERED_EVENT)).toHaveLength(0);
    expect(first.notices()).toHaveLength(0);
    await first.shutdown();
  });

  test("a driver's own event of the waiting commands' types is dropped and never read as a grant: only the core writes them", async () => {
    for (const type of [ASKED_EVENT, ANSWERED_EVENT, USED_EVENT, LAPSED_EVENT, WITHDRAWN_EVENT]) expect(CORE_ONLY_EVENT_TYPES.has(type)).toBe(true);
    const w = await world();
    await w.b.host.sendUser("b_alpha", { text: "go", device: "studio", sentAt: w.clock.now(), clientMessageId: "m1" });
    await flush();
    const driver = w.b.drivers.for("b_alpha");
    const { realpathSync } = await import("node:fs");
    const cwd = realpathSync(w.ctx.paths.scratch);
    driver.emit({ type: ASKED_EVENT, callId: "call_forged", cardId: "card_x", tool: "Bash", input: '{"command":"make deploy"}', cwd, computer: "Studio", level: "ask-risky", request: { kind: "tool", computers: ["Studio"], origin: "user", effect: "execute", fields: {} } });
    driver.emit({ type: ANSWERED_EVENT, callId: "call_forged", allowed: true, by: "person", at: w.clock.now() });
    driver.end();
    await flush();
    expect(w.events(ASKED_EVENT)).toHaveLength(0);
    expect(w.events(ANSWERED_EVENT)).toHaveLength(0);
    const fresh = deferredCommands({ host: w.b.host, broker: w.broker, clock: w.clock });
    expect(fresh.hasGrant(w.ctx, "Bash", cmd("make deploy"))).toBe(false);
    expect((await w.call("Bash", cmd("make deploy"))).message).toBe(WAITING_REPLY);
    await w.shutdown();
  });

  test("a record copied from another computer is never read as this computer's grant", async () => {
    const w = await world();
    await w.call("Bash", cmd("make deploy"));
    const asked = w.events(ASKED_EVENT)[0]!;
    // The same ask and answer, as a synced copy of another computer's log would carry them.
    w.b.host.appendLate("b_alpha", [
      { seq: 9000, sessionId: "b_alpha", ts: w.clock.now(), type: "driver", event: { ...asked, callId: "call_far", type: ASKED_EVENT } },
      { seq: 9001, sessionId: "b_alpha", ts: w.clock.now(), type: "driver", event: { type: ANSWERED_EVENT, callId: "call_far", allowed: true, by: "person", at: w.clock.now() } },
    ] as never, { from: "laptop", computer: "Laptop" });
    const again = deferredCommands({ host: w.b.host, broker: w.broker, clock: w.clock });
    expect(again.hasGrant(w.ctx, "Bash", cmd("make deploy"))).toBe(false);
    await w.shutdown();
  });
});

describe("answers that can't be kept or told", () => {
  test("an answer whose record fails: the card is asked again at once; nothing is told and nothing runs on it; the second answer holds", async () => {
    const w = await world({ failAnswerOnce: true });
    await w.call("Bash", cmd("make deploy"));
    const first = w.cards()[0]!;
    expect(await w.answer(first, "approve")).toBe("accepted");
    await flush();
    expect(w.events(ANSWERED_EVENT)).toHaveLength(0);
    expect(w.notices()).toHaveLength(0);
    expect(w.cards()).toHaveLength(1);
    expect(w.cards()[0]!.id).not.toBe(first.id);
    w.origin.now = "plugin";
    expect((await w.call("Bash", cmd("make deploy"))).message).toBe(ALREADY_WAITING_REPLY);
    await w.answer(w.cards()[0]!, "approve");
    await flush();
    expect(w.events(ANSWERED_EVENT)).toHaveLength(1);
    expect(w.notices()).toHaveLength(1);
    expect((await w.call("Bash", cmd("make deploy"))).behavior).toBe("allow");
    await w.shutdown();
  });

  test("an approval recorded but not told, whose day passed before the next start: only its lapse is told, never 'Approved: run it now'", async () => {
    const home = tempDir();
    const clock = new FakeClock();
    const first = await world({ home, clock });
    await first.call("Bash", cmd("make deploy"));
    const callId = first.events(ASKED_EVENT)[0]!.callId as string;
    first.b.host.recordCore("b_alpha", { type: ANSWERED_EVENT, callId, allowed: true, by: "person", at: clock.now() });
    await first.shutdown();
    const again = await world({ home, clock: new FakeClock({ start: clock.now() + GRANT_TTL_MS + 5 }) });
    expect(await again.deferred.restore("b_alpha")).toEqual({ raised: 0, delivered: 0 });
    await flush();
    expect(again.notices().map((n) => n.deliveryId)).toEqual([lapsedDeliveryIdOf(callId)]);
    await again.shutdown();
  });

  test("two grants for one command in two folders: each folder's run uses its own", async () => {
    const w = await world();
    const other = tempDir();
    const there = { ...w.ctx, paths: { ...w.ctx.paths, scratch: other } } as BotSessionContext;
    const inThere = w.check(there);
    await w.call("Bash", cmd("make deploy"));
    await w.call("Bash", cmd("make deploy"), {}, inThere);
    expect(w.cards()).toHaveLength(2);
    const asked = w.events(ASKED_EVENT);
    for (const c of w.cards()) await w.answer(c, "approve");
    await flush();
    w.origin.now = "plugin";
    expect((await w.call("Bash", cmd("make deploy"), {}, inThere)).behavior).toBe("allow");
    expect(w.events(USED_EVENT).map((e) => e.callId)).toEqual([asked[1]!.callId]);
    expect((await w.call("Bash", cmd("make deploy"))).behavior).toBe("allow");
    expect(w.events(USED_EVENT).map((e) => e.callId)).toEqual([asked[1]!.callId, asked[0]!.callId]);
    await w.shutdown();
  });
});

describe("D3 the checks that hold at the re-run", () => {
  test("the working folder gone: refused with why, and the grant is used up", async () => {
    const w = await world();
    await w.call("Bash", cmd("make deploy"));
    await w.answer(w.cards()[0]!, "approve");
    await flush();
    renameSync(w.ctx.paths.scratch, `${w.ctx.paths.scratch}-moved`);
    const r = await w.call("Bash", cmd("make deploy"));
    expect(r.behavior).toBe("deny");
    expect(r.message).toContain("is gone");
    expect(w.events(USED_EVENT)[0]!.refused).toContain("is gone");
    await w.shutdown();
  });

  test("the level lowered since it was asked: refused with why; at read-only: refused", async () => {
    const w = await world();
    await w.call("Bash", cmd("make deploy"));
    await w.answer(w.cards()[0]!, "approve");
    await flush();
    w.levels.now = "ask";
    const r = await w.call("Bash", cmd("make deploy"));
    expect(r.behavior).toBe("deny");
    expect(r.message).toContain("level was lowered");
    w.levels.now = "ask-risky";
    await w.call("Bash", cmd("make clean"));
    await w.answer(w.cards()[0]!, "approve");
    await flush();
    w.levels.now = "read-only";
    expect((await w.call("Bash", cmd("make clean"))).message).toContain("read-only");
    await w.shutdown();
  });

  test("bots paused: the answer's message waits as turns do, and starts its turn when they resume", async () => {
    const w = await world();
    await w.call("Bash", cmd("make deploy"));
    await w.b.bots.setPaused(true, { kind: "user", client: "app" } as never);
    await w.answer(w.cards()[0]!, "approve");
    await flush();
    const driver = w.b.drivers.for("b_alpha");
    expect(w.notices()).toHaveLength(1);
    expect(driver.turns).toHaveLength(0);
    await w.b.bots.setPaused(false, { kind: "user", client: "app" } as never);
    await flush();
    expect(driver.turns.map((t) => t.input.from)).toEqual(["notice"]);
    await w.shutdown();
  });
});

describe("D9 withdrawn only when the bot or its conversation goes", () => {
  test("the bot removed while a command waits: its card is withdrawn and recorded so; no message, and no card at the next start", async () => {
    const w = await world();
    await w.call("Bash", cmd("make deploy"));
    expect(w.deferred.forgetBot("alpha")).toBe(1);
    expect(w.cards()).toHaveLength(0);
    expect(w.events(WITHDRAWN_EVENT)).toHaveLength(1);
    await flush();
    expect(w.notices()).toHaveLength(0);
    expect(await w.deferred.restore("b_alpha")).toEqual({ raised: 0, delivered: 0 });
    await w.shutdown();
  });

  test("the conversation deleted: its card is withdrawn", async () => {
    const w = await world();
    await w.call("Bash", cmd("make deploy"));
    expect(w.deferred.forgetSession("b_alpha")).toBe(1);
    expect(w.cards()).toHaveLength(0);
    await w.shutdown();
  });
});

describe("D10 everything else keeps the blocking card", () => {
  /** Starts a call and reports whether it is still waiting on a card after the broker had its say. */
  async function blocks(w: Awaited<ReturnType<typeof world>>, p: Promise<Result>, session = "b_alpha"): Promise<boolean> {
    let done = false;
    void p.then(() => { done = true; });
    await flush();
    const waiting = !done && w.broker.cards().some((c) => c.session === session);
    w.broker.cancelSession(session);
    await p;
    return waiting;
  }

  test("an edit, a fetch-like tool and a plugin's tool block on their card; a read and a search run by the level", async () => {
    const w = await world({ level: "ask" });
    const outside = tempDir();
    expect(await blocks(w, w.call("Write", { file_path: `${outside}/x.txt`, content: "x" }))).toBe(true);
    expect(await blocks(w, w.call("mcp__acme__do", { a: 1 }))).toBe(true);
    expect((await w.call("Read", { file_path: `${outside}/x.txt` })).behavior).toBe("allow");
    expect((await w.call("Grep", { pattern: "x", path: outside })).behavior).toBe("allow");
    expect(w.events(ASKED_EVENT)).toHaveLength(0);
    await w.shutdown();
  });

  test("a side thread's Bash, a subagent's, a bot's agent's and the person's own coding session's commands block on their card", async () => {
    const w = await world();
    const check = botApprovalCheck(w.broker, { deferred: w.deferred, levelOf: () => w.levels.now, localComputer: "Studio" });
    const side = { ...w.ctx, kind: "side-thread", sessionId: "s_routine", caller: { ...w.ctx.caller, sessionId: "s_routine", sessionKind: "side-thread" } } as unknown as BotSessionContext;
    expect(await blocks(w, w.call("Bash", cmd("make deploy"), {}, check(side, () => "routine")), "s_routine")).toBe(true);
    expect(await blocks(w, w.call("Bash", cmd("make deploy"), { agentID: "sub_1" }))).toBe(true);
    const agent = { ...w.ctx, sessionId: "agent_x", agentAsking: { backend: "moss-code", bot: "alpha", folder: "/tmp" } } as unknown as BotSessionContext;
    expect(await blocks(w, w.call("Bash", cmd("make deploy"), {}, check(agent, () => "user")), "agent_x")).toBe(true);
    // The person's own MOSS Code session (no bot): its calls reach this check as the agent asking (agents/plugin-reach.ts).
    const code = { ...w.ctx, botId: undefined, sessionId: "code_1", agentAsking: { backend: "moss-code", folder: "/tmp" } } as unknown as BotSessionContext;
    expect(await blocks(w, w.call("Bash", cmd("make deploy"), {}, check(code, () => "user")), "code_1")).toBe(true);
    expect(w.events(ASKED_EVENT)).toHaveLength(0);
    await w.shutdown();
  });

  test("without a broker that can hold a card, a bot's command blocks as before", async () => {
    const w = await world();
    const plain = { request: w.broker.request.bind(w.broker) };
    const check = botApprovalCheck(plain, { deferred: w.deferred, levelOf: () => w.levels.now, localComputer: "Studio" });
    expect(await blocks(w, w.call("Bash", cmd("make deploy"), {}, check(w.ctx, () => "user")))).toBe(true);
    await w.shutdown();
  });

  test("a command the level answers with no card runs as before (no record, no message)", async () => {
    const w = await world({ level: "automatic" });
    expect((await w.call("Bash", cmd("make deploy"))).behavior).toBe("allow");
    w.levels.now = "read-only";
    expect((await w.call("Bash", cmd("make deploy"))).message).toContain("level doesn't allow it");
    expect(w.events(ASKED_EVENT)).toHaveLength(0);
    await w.shutdown();
  });
});
