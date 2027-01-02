// What a coding session or a background agent pushes to the phones (core-updates.ts, `CoreNotices`), tested through the wiring:
// a real session host (a durable one on a temp home, with a fake driver and the fake approval broker that counts cards), the
// real `CoreNotices`, the real `NotifyService` over the paired phones, and a notifier that keeps what it is handed. Nothing calls
// `NotifyService.core` by hand: the card, the question and the turn's end happen in the host, and the notifier hears them
// with the phones of the app they are for.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NotifierUpdate } from "@waifucave/moss-plugin-sdk";
import type { PairedPhone } from "@waifucave/moss-protocol";
import { codingRoutineRun } from "../../contracts/approval-broker";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { InvokeRequest } from "../../contracts/plugin-host";
import type { SessionSpec } from "../../contracts/session-host";
import { DurableSessionHost } from "../../sessions/durable-host";
import { CoreNotices, FINISH_MIN_MS, mayTellPerson, noteTitle } from "../core-updates";
import { NOTE_MAX, NOTES_PER_HOUR, type PhoneStanding } from "../note";
import { NotifyService } from "../service";

const MOSS = "m".repeat(20);
const CODE = "c".repeat(20);
const PHONES: PairedPhone[] = [{ id: MOSS, app: "moss" }, { id: CODE, app: "code" }];

const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0)) c(); });

function world(phones: PairedPhone[] = PHONES) {
  const home = mkdtempSync(join(tmpdir(), "moss-notify-sessions-"));
  const clock = new FakeClock();
  const approvals: FakeApprovalBroker = new FakeApprovalBroker({ clock, routineRun: (id): boolean => codingRoutineRun(host.get(id)) });
  const heard: NotifierUpdate[] = [];
  const cleared: number[] = [];
  const service = new NotifyService({
    home, computer: "Studio", clock,
    registry: {
      get: () => undefined,
      entries: (point: string) => (point === "notifiers" ? [{ point, pluginId: "pinger", ref: "notifiers/0", value: { id: "ping", handler: "notifier" }, state: "active" }] : []) as never,
    },
    host: () => ({
      invoke: (async (req: InvokeRequest) => {
        if (req.method === "clear") cleared.push(1);
        else heard.push(req.args as NotifierUpdate);
        return undefined;
      }) as never,
    }),
    phones: () => phones,
    grants: () => ["devices.read"],
  });
  const host = new DurableSessionHost({ home, clock, approvals, warn: () => {} });
  const previews: { kind: string; text?: string; title?: string; failed?: true }[] = [];
  const phone: { standing: PhoneStanding } = { standing: "ready" };
  const notices = new CoreNotices({ host, sink: service, phone: (update, text, { title }) => previews.push({ kind: update.kind, text, ...(title === undefined ? {} : { title }), ...(update.failed === true ? { failed: true } : {}) }), standing: () => phone.standing, now: () => clock.now() });
  cleanups.push(() => { notices.close(); service.close(); rmSync(home, { recursive: true, force: true }); });
  const open = (spec: SessionSpec) => { const driver = new FakeSessionDriver(); host.open(spec, driver); return driver; };
  const user = (id: string, text = "go") => host.sendUser(id, { text, device: "phone0000000000000", sentAt: clock.now(), clientMessageId: `m-${text}-${clock.now()}` });
  const settle = async () => { await flush(); await new Promise((r) => setTimeout(r, 5)); };
  return { host, clock, approvals, heard, cleared, open, user, settle, previews, notices, phone };
}

test("a reply to the person's own message reaches the private preview path only", async () => {
  const w = world();
  const driver = w.open({ id: "b_luna", kind: "bot", bot: "luna", computer: "Studio" });
  await w.user("b_luna");
  await w.settle();
  driver.end({ text: "Ready to read" });
  await w.settle();
  expect(w.heard).toEqual([]);
  expect(w.previews).toEqual([{ kind: "message", text: "Ready to read" }]);
});

const CODING: SessionSpec = { id: "s_code", kind: "coding", computer: "Studio", root: "home/Studio/project1" };
const QUESTION = { type: "question_asked", callId: "q1", questions: [{ question: "Which folder?", header: "Folder", options: [{ label: "a" }, { label: "b" }], multiSelect: false }] };

describe("a coding session's pushes go to the MOSS Code phones", () => {
  test("cards of two bots and a session keep their order and separate counts when stopped or answered", async () => {
    const w = world();
    w.open(CODING);
    for (const bot of ["luna", "nova"]) w.open({ id: `b_${bot}`, kind: "bot", bot, computer: "Studio" });
    const ids = ["b_luna", "s_code", "b_nova", "b_luna", "s_code", "b_nova"];
    const results = ids.map((session) => w.approvals.request({
      session, kind: "tool", origin: "user", computers: ["Studio"], effect: "delete", fields: {},
      ...(session.startsWith("b_") ? { bot: session.slice(2) } : {}),
    }));
    await w.settle();
    const counts = () => ids.slice(0, 3).map((id) => w.host.get(id)?.needsYou?.cards);
    const cards = w.approvals.cards();
    expect(cards.map((c) => c.session)).toEqual(ids);
    expect(counts()).toEqual([2, 2, 2]);
    const card = cards[3]!;
    const answer = { optionId: card.options.find((o) => o.kind === "deny")!.id, hash: card.hash,
      proof: { via: "sealed-frame" as const, frame: w.approvals.frameChannel(card.id)!, input: "click" as const, at: w.clock.now() } };
    expect(await w.approvals.answer(card.id, answer, { role: "app" })).toBe("accepted");
    expect(await w.approvals.answer(card.id, answer, { role: "app" })).toBe("already-answered");
    await w.settle();
    expect(counts()).toEqual([1, 2, 2]);
    await w.host.stop("s_code");
    await w.settle();
    expect(counts()).toEqual([1, 0, 2]);
    for (const id of ["b_luna", "b_nova"]) w.approvals.withdrawSession(id);
    await w.settle();
    expect(counts()).toEqual([0, 0, 0]);
    expect((await Promise.all(results)).map((r) => r.by)).toEqual(["withdrawn", "cancelled", "withdrawn", "card", "cancelled", "withdrawn"]);
  });

  test("a card raised for it, and then a question", async () => {
    const w = world();
    const d = w.open(CODING);
    await w.user("s_code");
    await w.settle();
    void w.approvals.request({ kind: "tool", session: "s_code", origin: "user", computers: ["Studio"], effect: "delete", fields: {} });
    await w.settle();
    d.emit(QUESTION);
    await w.settle();
    expect(w.heard.map((u) => [u.kind, u.sessionKind, u.session, u.bot, u.phones])).toEqual([
      ["card", "coding", "s_code", undefined, [CODE]],
      ["question", "coding", "s_code", undefined, [CODE]],
    ]);
    // The words and the session's own count only: its own `unseen`, no bot.
    expect(w.heard.map((u) => u.unseen)).toEqual([1, 2]);
  });

  test("with no MOSS Code phone paired, the person's other phones get it; a phone with no recorded app counts for MOSS Code", async () => {
    const OLD = "o".repeat(20);
    const onlyMoss = world([{ id: MOSS, app: "moss" }]);
    onlyMoss.open(CODING);
    await onlyMoss.user("s_code");
    await onlyMoss.settle();
    void onlyMoss.approvals.request({ kind: "tool", session: "s_code", origin: "user", computers: ["Studio"], effect: "delete", fields: {} });
    await onlyMoss.settle();
    expect(onlyMoss.heard.map((u) => u.phones)).toEqual([[MOSS]]);
    const mixed = world([{ id: MOSS, app: "moss" }, { id: OLD }]);
    mixed.open(CODING);
    await mixed.user("s_code");
    await mixed.settle();
    void mixed.approvals.request({ kind: "tool", session: "s_code", origin: "user", computers: ["Studio"], effect: "delete", fields: {} });
    await mixed.settle();
    expect(mixed.heard.map((u) => u.phones)).toEqual([[OLD]]);
  });

  test("a bot's card still goes to the MOSS phones, beside it", async () => {
    const w = world();
    w.open({ id: "b_luna", kind: "bot", bot: "luna", computer: "Studio" });
    w.open(CODING);
    await w.user("b_luna");
    await w.user("s_code");
    await w.settle();
    void w.approvals.request({ kind: "tool", session: "b_luna", origin: "user", computers: ["Studio"], effect: "delete", fields: {} });
    void w.approvals.request({ kind: "tool", session: "s_code", origin: "user", computers: ["Studio"], effect: "delete", fields: {} });
    await w.settle();
    expect(w.heard.map((u) => [u.sessionKind, u.bot, u.phones])).toEqual([["bot", "luna", [MOSS]], ["coding", undefined, [CODE]]]);
  });

  test("a turn that ends after running a minute is announced, once; a short one, an interrupted one and a stopped one are not", async () => {
    const w = world();
    const d = w.open(CODING);
    // A short turn: the person was waiting for it.
    await w.user("s_code", "quick");
    await w.settle();
    w.clock.advance(FINISH_MIN_MS - 1);
    d.end({ text: "done" });
    await w.settle();
    expect(w.heard).toEqual([]);
    // A long one: announced, to the MOSS Code phones.
    await w.user("s_code", "long");
    await w.settle();
    w.clock.advance(FINISH_MIN_MS);
    d.end({ text: "done" });
    await w.settle();
    expect(w.heard.map((u) => [u.kind, u.sessionKind, u.phones])).toEqual([["agent-finished", "coding", [CODE]]]);
    // A long one the person interrupted, and one that was stopped: nothing more.
    await w.user("s_code", "again");
    await w.settle();
    w.clock.advance(FINISH_MIN_MS * 2);
    d.end({ reason: "interrupted" });
    await w.settle();
    await w.user("s_code", "once more");
    await w.settle();
    w.clock.advance(FINISH_MIN_MS * 2);
    d.end({ reason: "stopped" });
    await w.settle();
    expect(w.heard).toHaveLength(1);
  });

  test("a long turn that failed or was refused is announced too: the session needs the person", async () => {
    const w = world();
    const d = w.open(CODING);
    for (const reason of ["failed", "refusal"] as const) {
      await w.user("s_code", reason);
      await w.settle();
      w.clock.advance(FINISH_MIN_MS);
      d.end({ reason });
      await w.settle();
    }
    expect(w.heard.map((u) => u.kind)).toEqual(["agent-finished", "agent-finished"]);
  });

  test("one that fails is told however soon, with that it failed and which session; a bot that can't answer the person says so to their phone alone", async () => {
    const w = world(), code = w.open({ ...CODING, title: "Panel host split" }), luna = w.open({ id: "b_luna", kind: "bot", bot: "luna", computer: "Studio" });
    await w.user("s_code");
    await w.settle();
    code.end({ reason: "failed", failure: "error", text: "no key" });
    await w.settle();
    expect(w.heard.map((u) => [u.kind, u.failed])).toEqual([["agent-finished", true]]);
    await w.user("b_luna");
    await w.settle();
    luna.end({ reason: "failed", failure: "error", text: "no key" });
    await w.settle();
    expect(w.heard).toHaveLength(1);
    expect(w.previews).toEqual([{ kind: "agent-finished", text: undefined, title: "Panel host split", failed: true }, { kind: "message", text: undefined, failed: true }]);
  });

  test("nothing for progress: tool calls, text, a status change or a note", async () => {
    const w = world();
    const d = w.open(CODING);
    await w.user("s_code");
    await w.settle();
    d.emit({ type: "tool_call", name: "Bash" });
    d.emit({ type: "text", text: "working" });
    w.clock.advance(FINISH_MIN_MS * 5);
    await w.host.deliver("s_code", { from: "note", label: "n", text: "a note", by: { kind: "core" } });
    await w.settle();
    expect(w.heard).toEqual([]);
  });

  test("the person answering in it starts its count again and clears the banners", async () => {
    const w = world();
    const d = w.open(CODING);
    await w.user("s_code");
    await w.settle();
    d.emit(QUESTION);
    d.emit({ ...QUESTION, callId: "q2" });
    await w.settle();
    expect(w.heard.map((u) => u.unseen)).toEqual([1, 2]);
    await w.user("s_code", "the answer");
    await w.settle();
    expect(w.cleared).toHaveLength(1);
    d.emit({ ...QUESTION, callId: "q3" });
    await w.settle();
    expect(w.heard.at(-1)?.unseen).toBe(1);
  });
});

describe("a question an agent leaves as its turn ends (`WrapUp`)", () => {
  const leave = async (w: ReturnType<typeof world>, d: ReturnType<ReturnType<typeof world>["open"]>, card: { recap: string; ask?: string }, ran = FINISH_MIN_MS, end?: Parameters<typeof d.end>[0]) => {
    await w.user("s_code", `turn ${w.clock.now()}`);
    await w.settle();
    w.clock.advance(ran);
    w.host.leaveClosing("s_code", card);
    d.end(end ?? { text: "done" });
    await w.settle();
  };

  test("it is told once, as a question, and the end of that turn isn't told beside it; without a question the end is, as ever", async () => {
    const w = world();
    const d = w.open(CODING);
    await leave(w, d, { recap: "Done.", ask: "Publish it?" });
    expect(w.heard.map((u) => u.kind)).toEqual(["question"]);
    expect(w.notices.waiting()).toEqual([{ kind: "question", session: "s_code", sessionKind: "coding" }]);
    await leave(w, d, { recap: "Done." });
    expect(w.heard.map((u) => u.kind)).toEqual(["question", "agent-finished"]);
  });

  test("the person's answer clears it; a turn that failed is told as failed; what the agent just notified of isn't told again", async () => {
    const w = world();
    const d = w.open(CODING);
    await leave(w, d, { recap: "Done.", ask: "Publish it?" }, 1_000);
    expect(w.heard.map((u) => u.kind)).toEqual(["question"]);
    await leave(w, d, { recap: "Done.", ask: "And now?" }, 1_000, { reason: "failed" });
    expect(w.cleared.length).toBeGreaterThan(0);
    expect(w.heard.map((u) => u.kind)).toEqual(["question", "agent-finished"]);
    await w.user("s_code", "again");
    await w.settle();
    w.notices.say("s_code", "It is ready for you to look at.");
    w.host.leaveClosing("s_code", { recap: "Ready.", ask: "Publish it?" });
    d.end({ text: "done" });
    await w.settle();
    expect(w.heard.map((u) => u.kind)).toEqual(["question", "agent-finished", "message"]);
  });
});

describe("an agent tells the person something itself (`NotifyPerson`)", () => {
  const SENT = "Sent to the user's phone.";
  const turn = async (w: ReturnType<typeof world>, text: string) => { await w.user("s_code", text); await w.settle(); };

  test("its words reach the MOSS Code phones as the session's agent's; a notifier plugin hears that there is something, never the words", async () => {
    const w = world();
    w.open({ ...CODING, title: "Panel host split" });
    await turn(w, "go");
    expect(w.notices.say("s_code", "The build is green.\nReady to merge.")).toBe(SENT);
    await w.settle();
    expect(w.previews).toEqual([{ kind: "message", text: "The build is green. Ready to merge.", title: "Agent · Panel host split" }]);
    expect(w.heard.map((u) => [u.kind, u.sessionKind, u.session, u.phones])).toEqual([["message", "coding", "s_code", [CODE]]]);
    expect(JSON.stringify(w.heard)).not.toContain("green");
  });

  test("once in a turn, and only so many an hour; the next hour there is room again", async () => {
    const w = world();
    const d = w.open(CODING);
    for (let i = 0; i < NOTES_PER_HOUR; i++) {
      await turn(w, `turn ${i}`);
      expect(w.notices.say("s_code", `news ${i}`)).toBe(SENT);
      expect(w.notices.say("s_code", "again")).toContain("in this turn already");
      d.end({ text: "done" });
      await w.settle();
    }
    await turn(w, "one more");
    expect(w.notices.say("s_code", "too many")).toContain("an hour");
    w.clock.advance(3_600_000);
    expect(w.notices.say("s_code", "later")).toBe(SENT);
    expect(w.previews).toHaveLength(NOTES_PER_HOUR + 1);
  });

  test("a long turn that ends right after it is not announced a second time; one that goes on, or fails, is", async () => {
    const w = world();
    const d = w.open(CODING);
    const long = async (text: string, after: number, end: Parameters<typeof d.end>[0]) => {
      await turn(w, text);
      w.clock.advance(FINISH_MIN_MS);
      w.notices.say("s_code", text);
      w.clock.advance(after);
      d.end(end);
      await w.settle();
    };
    await long("done", 1_000, { text: "done" });
    expect(w.heard.map((u) => u.kind)).toEqual(["message"]);
    await long("halfway", FINISH_MIN_MS, { text: "done" });
    await long("nearly", 1_000, { reason: "failed" });
    expect(w.heard.map((u) => u.kind)).toEqual(["message", "message", "agent-finished", "message", "agent-finished"]);
  });

  test("with the app in front, or the switch off, nothing goes and the agent is told; it does not count", async () => {
    const w = world();
    w.open(CODING);
    await turn(w, "go");
    w.phone.standing = "front";
    expect(w.notices.say("s_code", "hello")).toContain("in front");
    w.phone.standing = "off";
    expect(w.notices.say("s_code", "hello")).toContain("turned these notifications off");
    expect(w.previews).toEqual([]);
    w.phone.standing = "ready";
    expect(w.notices.say("s_code", "hello")).toBe(SENT);
    w.phone.standing = "none";
    await turn(w, "next");
    expect(w.notices.say("s_code", "  ")).toContain("no words");
  });

  test("only a session the person started may; a side chat, a bot and a bot's agent may not", async () => {
    const w = world();
    w.open({ id: "b_luna", kind: "bot", bot: "luna", computer: "Studio" });
    w.open({ id: "a_bots", kind: "agent", bot: "luna", parent: "b_luna", computer: "Studio", startedBy: { kind: "bot", bot: "luna" } });
    w.open(CODING);
    await w.settle();
    expect(["b_luna", "a_bots", "s_code"].map((id) => mayTellPerson(w.host.get(id)!))).toEqual([false, false, true]);
    expect(mayTellPerson({ ...w.host.get("s_code")!, sideOf: "s_other" })).toBe(false);
    for (const id of ["b_luna", "a_bots", "nobody"]) expect(w.notices.say(id, "hi")).toContain("can't notify");
    expect(w.previews).toEqual([]);
  });

  test("a long message is cut; a session with no title is named as an agent", async () => {
    const w = world();
    w.open(CODING);
    await turn(w, "go");
    w.notices.say("s_code", "x".repeat(1_000));
    expect(w.previews[0]!.text).toHaveLength(NOTE_MAX);
    expect(noteTitle("")).toBe("Agent");
  });
});

describe("a background agent", () => {
  test("its card or question is the MOSS Code phones' even when a bot started it; its finish is announced only when the person started it", async () => {
    const w = world();
    w.open({ id: "b_luna", kind: "bot", bot: "luna", computer: "Studio" });
    const botsAgent = w.open({ id: "a_bots", kind: "agent", bot: "luna", parent: "b_luna", computer: "Studio", startedBy: { kind: "bot", bot: "luna" } });
    const mine = w.open({ id: "a_mine", kind: "agent", computer: "Studio", startedBy: { kind: "user" } });
    await w.user("a_bots");
    await w.user("a_mine");
    await w.settle();
    botsAgent.emit(QUESTION);
    await w.settle();
    w.clock.advance(FINISH_MIN_MS);
    botsAgent.end({ text: "done" });
    await w.settle();
    mine.end({ text: "done" });
    await w.settle();
    expect(w.heard.map((u) => [u.kind, u.sessionKind, u.session, u.bot, u.phones])).toEqual([
      ["question", "agent", "a_bots", undefined, [CODE]],
      // The bot's agent finishing is the bot's to know: what it says of it is pushed as its message.
      ["agent-finished", "agent", "a_mine", undefined, [CODE]],
    ]);
  });

  test("a run of a coding routine that waits hours for one card is announced once", async () => {
    const w = world();
    const d = w.open({ ...CODING, startedBy: { kind: "routine", routine: "r_shop0001" } });
    void w.approvals.request({ kind: "tool", session: "s_code", origin: "routine", computers: ["Studio"], effect: "execute", fields: {} });
    await w.settle();
    for (let h = 0; h < 5; h++) { w.clock.advance(60 * 60_000); d.emit({ type: "text", text: `still here ${h}` }); await w.settle(); }
    expect(w.heard.map((u) => u.kind)).toEqual(["card"]);
  });

  test("a side thread (a routine's run) pushes nothing of its own", async () => {
    const w = world();
    w.open({ id: "b_luna", kind: "bot", bot: "luna", computer: "Studio" });
    const side = w.open({ id: "t_run", kind: "side-thread", bot: "luna", parent: "b_luna", computer: "Studio", routine: "daily" });
    await w.settle();
    side.emit(QUESTION);
    void w.approvals.request({ kind: "tool", session: "t_run", origin: "routine", computers: ["Studio"], effect: "delete", fields: {} });
    await w.settle();
    expect(w.heard).toEqual([]);
  });

  test("a session that has ended is let go of: nothing from it afterwards", async () => {
    const w = world();
    const d = w.open(CODING);
    await w.user("s_code");
    await w.settle();
    await w.host.stop("s_code");
    await w.settle();
    d.emit(QUESTION);
    w.clock.advance(FINISH_MIN_MS);
    await w.settle();
    expect(w.heard).toEqual([]);
  });
});
