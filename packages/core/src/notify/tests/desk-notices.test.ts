// The desktop's notices of coding sessions (desk-notices.ts), over the real session host with a scripted driver and a clock that moves when told: which
// session and what is said, when nothing is, and what of it the phones are told.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { SessionSpec } from "../../contracts/session-host";
import { DurableSessionHost } from "../../sessions/durable-host";
import { CoreNotices, FINISH_MIN_MS } from "../core-updates";
import { DeskNotices, GATHER_MS, HOLD_MS, HOLDS, SETTLE_MS, type DeskLevel } from "../desk-notices";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0)) c(); });

const QUESTION = { type: "question_asked", callId: "q1", questions: [{ question: "Is the secret walnut?", header: "Folder", options: [{ label: "a" }, { label: "b" }], multiSelect: false }] };

function world() {
  const home = mkdtempSync(join(tmpdir(), "moss-desk-")), clock = new FakeClock(), approvals = new FakeApprovalBroker({ clock });
  const host = new DurableSessionHost({ home, clock, approvals, warn: () => {} });
  const now = { level: "all" as DeskLevel, sight: undefined as string | undefined, here: true, open: true, elsewhere: undefined as DeskLevel | undefined, silent: false };
  const shown: { id: string; title: string; body?: string; session?: string; urgent?: boolean; silent?: boolean }[] = [], closed: (string | undefined)[] = [], pushed: string[] = [];
  let looks = () => {};
  const desk = new DeskNotices({
    host, clock, desktop: { notify: (n) => { shown.push(n); return true; }, close: (id) => closed.push(id) }, level: () => now.level, silent: async () => now.silent,
    inSight: (id) => now.sight === id, watchSight: (fn) => { looks = fn; return () => {}; }, atDesk: async () => now.here, open: () => now.open, elsewhere: () => now.elsewhere,
    bots: { told: async () => now.here && now.open, stands: (u) => notices.stands(u) },
  });
  const notices: CoreNotices = new CoreNotices({ host, sink: { core: () => {}, answered: () => {} }, phone: (u, _text, how) => void desk.phone(u, () => pushed.push(`${u.kind} ${u.session}`), how) });
  cleanups.push(() => { notices.close(); desk.close(); rmSync(home, { recursive: true, force: true }); });
  const settle = async () => { await flush(); await new Promise((r) => setTimeout(r, 5)); };
  const pass = async (ms: number) => { clock.advance(ms); await settle(); };
  const open = (id: string, more: Partial<SessionSpec> = {}) => { const d = new FakeSessionDriver(); host.open({ id, kind: "coding", computer: "Studio", root: "home/Studio/shop", title: `Title of ${id}`, ...more }, d); return d; };
  const say = async (id: string) => { await host.sendUser(id, { text: "walnut", device: "d".repeat(16), sentAt: clock.now(), clientMessageId: crypto.randomUUID() }); await settle(); };
  /** Long enough for a notice to come. */
  const due = async () => { await settle(); await pass(SETTLE_MS); await pass(GATHER_MS); };
  const card = (session: string) => approvals.request({ kind: "tool", session, origin: "user", computers: ["Studio"], effect: "delete", fields: {} });
  const look = async (id: string | undefined) => { now.sight = id; looks(); await settle(); };
  return { desk, notices, host, clock, approvals, now, shown, closed, pushed, settle, pass, open, say, due, card, look };
}

test("done, failed, a question and a permission: which session and what, with a press that leads to it, and nothing of what was said", async () => {
  const w = world(), a = w.open("s_a");
  await w.say("s_a");
  a.end({ text: "The secret is walnut." });
  await w.due();
  expect(w.shown.splice(0)).toEqual([{ id: "code:s_a", session: "s_a", title: "Title of s_a", body: "Is done" }]);
  await w.say("s_a");
  a.end({ reason: "failed", text: "walnut", failure: "error" });
  await w.due();
  expect(w.shown.splice(0).map((n) => n.body)).toEqual(["Failed"]);
  await w.say("s_a");
  a.emit(QUESTION);
  await w.due();
  void w.card("s_a");
  await w.due();
  expect(w.shown.map((n) => n.body)).toEqual(["Has a question for you", "Has a question for you"]);
  expect(JSON.stringify(w.shown)).not.toContain("walnut");
  expect(w.shown.some((n) => n.urgent !== undefined)).toBe(false);
});

test("a permission alone needs an OK; with sounds off it is silent", async () => {
  const w = world();
  w.now.silent = true;
  w.open("s_a");
  await w.say("s_a");
  void w.card("s_a");
  await w.due();
  expect(w.shown).toEqual([{ id: "code:s_a", session: "s_a", title: "Title of s_a", body: "Needs your OK", silent: true }]);
});

test("the switch: needs me only, and never", async () => {
  for (const [level, said] of [["needs", ["Has a question for you"]], ["none", []]] as const) {
    const w = world(), a = w.open("s_a"), b = w.open("s_b");
    w.now.level = level;
    await w.say("s_a");
    await w.say("s_b");
    a.end({ text: "x" });
    b.emit(QUESTION);
    await w.due();
    expect(w.shown.map((n) => n.body)).toEqual([...said]);
  }
});

test("not one that is in front; another session in front, it is told", async () => {
  const w = world(), a = w.open("s_a");
  await w.look("s_a");
  await w.say("s_a");
  a.end({ text: "x" });
  await w.due();
  expect(w.shown).toEqual([]);
  await w.look("s_b");
  await w.due();
  expect(w.shown).toEqual([]);
  await w.say("s_a");
  a.end({ text: "x" });
  await w.due();
  expect(w.shown).toHaveLength(1);
});

test("one that goes on by itself at once says nothing, nor one the person stopped, nor what was so before the engine started", async () => {
  const w = world(), a = w.open("s_a");
  await w.say("s_a");
  a.end({ text: "x" });
  await w.pass(SETTLE_MS - 1_000);
  await w.say("s_a");
  await w.due();
  expect(w.shown).toEqual([]);
  await w.host.interrupt("s_a", { by: "user" });
  await w.due();
  expect(w.shown).toEqual([]);
  // A card that is answered at once.
  await w.say("s_a");
  a.emit(QUESTION);
  await w.pass(1_000);
  a.emit({ type: "question_resolved", callId: "q1", answers: { "Is the secret walnut?": "a" }, by: "user" });
  a.end({ reason: "interrupted" });
  await w.due();
  expect(w.shown.map((n) => n.body)).not.toContain("Has a question for you");
});

test("several at once are one, those that need the person first; it goes once each was looked at", async () => {
  const w = world(), ds = ["s_a", "s_b", "s_c", "s_d"].map((id) => [id, w.open(id)] as const);
  for (const [id] of ds) await w.say(id);
  for (const [id, d] of ds) if (id === "s_c") d.emit(QUESTION); else d.end({ text: "x" });
  await w.settle();
  await w.due();
  expect(w.shown).toHaveLength(1);
  const [n] = w.shown;
  expect([n!.title, n!.session, n!.body!.split("\n")]).toEqual(["4 coding sessions", "s_c", ["Title of s_c: has a question for you", expect.stringMatching(/^Title of s_[abd]: is done$/), expect.stringMatching(/^Title of s_[abd]: is done$/), "and 1 more"]]);
  for (const id of ["s_a", "s_b", "s_d"]) await w.look(id);
  expect(w.closed).toEqual([]);
  await w.look("s_c");
  // (It still waits for an answer; the person has seen it.)
  expect(w.closed).toEqual([n!.id]);
});

test("its notice goes when the person looks, or when it works on", async () => {
  const w = world(), a = w.open("s_a");
  for (const over of [() => w.look("s_a"), async () => { await w.look(undefined); await w.say("s_a"); }]) {
    if (w.host.get("s_a")!.status !== "prompting") await w.say("s_a");
    await w.look(undefined);
    a.end({ text: "x" });
    await w.due();
    expect(w.closed.splice(0)).toEqual([]);
    await over();
    expect(w.closed.splice(0)).toEqual(["code:s_a"]);
  }
});

test("a nested session's end is its parent's; that it needs the person is theirs. A routine's run is the same", async () => {
  const w = world();
  for (const [id, startedBy] of [["s_n", { kind: "session", session: "s_a" }], ["s_r", { kind: "routine", routine: "r1" }]] as const) {
    const d = w.open(id, { startedBy });
    await w.say(id);
    d.end({ text: "x" });
    await w.due();
    expect(w.shown).toEqual([]);
    await w.say(id);
    d.emit(QUESTION);
    await w.due();
    expect(w.shown.splice(0).map((n) => [n.session, n.body])).toEqual([[id, "Has a question for you"]]);
  }
});

test("while the person is at this computer their phone stays quiet; it is told once they left without looking, and not when they looked", async () => {
  const w = world(), a = w.open("s_a");
  const long = async () => { await w.say("s_a"); await w.pass(FINISH_MIN_MS); a.end({ text: "x" }); await w.due(); };
  await long();
  expect([w.shown.length, w.pushed]).toEqual([1, []]);
  await w.pass(HOLD_MS);
  expect(w.pushed).toEqual([]);
  w.now.here = false;
  await w.pass(HOLD_MS);
  expect(w.pushed).toEqual(["agent-finished s_a"]);
  // Looked at.
  w.now.here = true;
  await long();
  await w.look("s_a");
  await w.look(undefined);
  w.now.here = false;
  await w.pass(HOLD_MS);
  expect(w.pushed).toHaveLength(1);
  // Nobody there, or nothing told here: at once, as ever.
  await long();
  expect(w.pushed).toHaveLength(2);
  w.now.here = true;
  w.now.level = "needs";
  await long();
  expect(w.pushed).toHaveLength(3);
});

test("somebody at this computer with MOSS Code closed: their phone is told at once, that a session is done and that it has a question", async () => {
  const w = world(), a = w.open("s_a");
  w.now.open = false;
  await w.say("s_a");
  await w.pass(FINISH_MIN_MS);
  a.end({ text: "x" });
  await w.settle();
  expect(w.pushed).toEqual(["agent-finished s_a"]);
  await w.say("s_a");
  a.emit(QUESTION);
  await w.settle();
  expect(w.pushed).toEqual(["agent-finished s_a", "question s_a"]);
  // For the other environments it is no desk that tells them either.
  expect(await w.desk.telling()).toBeUndefined();
});

test("a question answered while its push waits is never pushed; MOSS Code closed meanwhile, it goes", async () => {
  const w = world(), a = w.open("s_a");
  await w.say("s_a");
  a.emit(QUESTION);
  await w.due();
  a.emit({ type: "question_resolved", callId: "q1", answers: { "Is the secret walnut?": "a" }, by: "user" });
  await w.settle();
  w.now.here = false;
  await w.pass(HOLD_MS);
  expect(w.pushed).toEqual([]);
  w.now.here = true;
  a.emit({ ...QUESTION, callId: "q2" });
  await w.due();
  expect(w.pushed).toEqual([]);
  w.now.open = false;
  await w.pass(HOLD_MS);
  expect(w.pushed).toEqual(["question s_a"]);
});

test("answering a question leaves the desktop notice pointing at the approval still waiting", async () => {
  const w = world(), driver = w.open("s_a");
  await w.say("s_a");
  const waiting = w.card("s_a");
  driver.emit(QUESTION);
  await w.due();
  expect(w.shown.map((n) => n.body)).toEqual(["Has a question for you"]);
  driver.emit({ type: "question_resolved", callId: "q1", answers: {}, by: "user", skipped: true });
  await w.due();
  expect(w.shown.at(-1)?.body).toBe("Needs your OK");
  w.approvals.withdrawSession("s_a");
  await waiting;
  await w.due();
  expect(w.closed.at(-1)).toBe("code:s_a");
});

test("an archived session still working sends its question and approval to the phone", async () => {
  const w = world(), driver = w.open("s_archive");
  await w.say("s_archive");
  w.host.organize("s_archive", { archived: true });
  w.now.here = false;
  await w.settle();
  expect(driver.running).toBe(true);
  driver.emit(QUESTION);
  await w.settle();
  const waiting = w.card("s_archive");
  await w.due();
  expect(w.pushed).toEqual(["question s_archive", "card s_archive"]);
  expect(w.shown).toEqual([]);
  w.approvals.withdrawSession("s_archive");
  await waiting;
});

test("a held phone push is only for what still waits when the person leaves", async () => {
  const w = world(), a = w.open("s_a"), b = w.open("s_b");
  await w.say("s_a");
  await w.say("s_b");
  a.emit(QUESTION);
  b.emit(QUESTION);
  await w.due();
  const waiting = w.card("s_a");
  b.emit({ ...QUESTION, callId: "q2" });
  await w.due();
  for (const driver of [a, b]) driver.emit({ type: "question_resolved", callId: "q1", answers: {}, by: "user", skipped: true });
  await w.settle();
  expect(w.host.get("s_a")?.needsYou).toEqual({ cards: 1, questions: 0 });
  expect(w.host.get("s_b")?.needsYou).toEqual({ cards: 0, questions: 1 });
  w.now.here = false;
  await w.pass(HOLD_MS);
  expect(w.pushed.sort()).toEqual(["card s_a", "question s_b"]);
  w.approvals.withdrawSession("s_a");
  await waiting;
});

test("a question that nobody answers is told to the phone whenever they leave; that a session is done is old news after half an hour", async () => {
  const w = world(), a = w.open("s_a"), b = w.open("s_b");
  await w.say("s_a");
  await w.say("s_b");
  await w.pass(FINISH_MIN_MS);
  a.emit(QUESTION);
  b.end({ text: "x" });
  for (let n = 0; n <= HOLDS; n++) await w.pass(HOLD_MS);
  w.now.here = false;
  await w.pass(HOLD_MS);
  expect(w.pushed).toEqual(["question s_a"]);
});

test("where nobody is while the person is at another environment that tells them, nothing is shown; with nobody at either, it is", async () => {
  const w = world(), a = w.open("s_a");
  w.now.here = false;
  w.now.elsewhere = "needs";
  await w.say("s_a");
  a.emit(QUESTION);
  await w.due();
  expect([w.shown, w.pushed]).toEqual([[], []]);
  // That one tells them of no session that is done.
  const b = w.open("s_b");
  await w.say("s_b");
  b.end({ text: "x" });
  await w.due();
  expect(w.shown.splice(0).map((n) => n.session)).toEqual(["s_b"]);
  w.now.elsewhere = undefined;
  await w.say("s_b");
  b.end({ text: "x" });
  await w.due();
  expect(w.shown).toHaveLength(1);
});

test("a bot's message and question at the desktop the person is at: the phone hears the newest of each once they left without looking, not what they read; an answer to their own message goes at once", async () => {
  const w = world(), luna = w.open("b_luna", { kind: "bot", bot: "luna" });
  const writes = async () => { await w.host.deliver("b_luna", { from: "plugin", pluginId: "somebody", text: "walnut" }); await w.settle(); w.notices.summary("luna", true); luna.end({ text: "Rain at five." }); await w.settle(); };
  await writes();
  await writes();
  expect(w.pushed).toEqual([]);
  // Read there.
  w.notices.summary("luna", false);
  w.now.here = false;
  await w.pass(HOLD_MS);
  expect(w.pushed).toEqual([]);
  w.now.here = true;
  await writes();
  await writes();
  await w.pass(HOLD_MS);
  expect(w.pushed).toEqual([]);
  w.now.here = false;
  await w.pass(HOLD_MS);
  expect(w.pushed).toEqual(["message b_luna"]);
  // Nobody there: at once.
  await writes();
  expect(w.pushed).toHaveLength(2);
  // The desktop says nothing of an answer to the person's own message, so their phone does.
  w.now.here = true;
  await w.say("b_luna");
  luna.end({ text: "Yes." });
  await w.settle();
  expect(w.pushed).toHaveLength(3);
  await w.say("b_luna");
  luna.emit(QUESTION);
  await w.settle();
  expect(w.pushed).toHaveLength(3);
  w.now.open = false;
  await w.pass(HOLD_MS);
  expect(w.pushed.at(-1)).toBe("question b_luna");
});
