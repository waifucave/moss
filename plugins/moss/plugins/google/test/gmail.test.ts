// A routine that waits for a mail, against a Gmail of the test's own: made-up people and mails, in the form of Google's reference. Nothing is asked of Google.
import { describe, expect, test } from "bun:test";
import type { OwnToolAnswer } from "@waifucave/moss-plugin-sdk";
import { HOUR, MINUTE, watchWorld } from "@waifucave/moss-plugin-sdk/message-watch/testing";
import { labelsIn, threadsPage } from "../src/answer";
import { gmailSource, queryOf } from "../src/source";

interface Made { id: string; thread: string; sender: string; name?: string; date: number; labels: string[]; subject: string; body: string }

function gmail() {
  const mails: Made[] = [], state = { answer: undefined as OwnToolAnswer | undefined };
  const shown = (m: Made, body = false) => ({ id: m.id, threadId: m.thread, sender: m.sender, date: new Date(m.date).toISOString().replace(/\.\d+Z$/, "Z"), labelIds: m.labels, subject: m.subject, snippet: m.body.slice(0, 10), ...(m.name === undefined ? {} : { addressDisplayNames: [{ address: m.sender, displayName: m.name }] }), ...(body ? { plaintextBody: m.body } : {}) });
  const json = (v: unknown): OwnToolAnswer => ({ ok: true, text: JSON.stringify(v) });
  const w = watchWorld(gmailSource, (tool, input) => {
    if (state.answer !== undefined) return state.answer;
    if (tool === "list_labels") return json({ labels: [{ labelId: "INBOX", name: "INBOX" }, { labelId: "Label_7", name: "Board Prep" }] });
    if (tool === "get_message") return json(shown(mails.find((m) => m.id === input["messageId"])!, true));
    if (tool === "get_thread") { const of = mails.filter((m) => m.thread === input["threadId"]); return json({ id: input["threadId"], messageCount: of.length, messages: of.map((m) => shown(m)) }); }
    const q = String(input["query"]), from = /from:\(([^)]+)\)/.exec(q)?.[1]?.toLowerCase(), subject = /subject:\(([^)]+)\)/.exec(q)?.[1]?.toLowerCase(), label = /label:"([^"]+)"/.exec(q)?.[1];
    const hit = mails.filter((m) => !m.labels.includes("SENT") && (from === undefined || `${m.name} ${m.sender}`.toLowerCase().includes(from)) && (subject === undefined || m.subject.toLowerCase().includes(subject)) && (label === undefined || m.labels.includes("Label_7")));
    const threads = [...new Set(hit.map((m) => m.thread))].reverse();
    return json(threads.length === 0 ? {} : { threads: threads.map((id) => { const of = mails.filter((m) => m.thread === id); return { id, messageCount: of.length, messages: of.slice(0, 5).map((m) => shown(m)) }; }) });
  });
  let n = 0;
  const mail = (o: Partial<Made> = {}): string => { const id = `m${++n}`; mails.push({ id, thread: o.thread ?? `t${n}`, sender: o.sender ?? "anna@example.com", name: o.name ?? "Anna Example", date: o.date ?? w.now(), labels: o.labels ?? ["INBOX", "UNREAD"], subject: o.subject ?? "Hello", body: o.body ?? `text of ${id}` }); return id; };
  return { ...w, get watch() { return w.watch; }, mail, mails, state };
}

describe("a routine that waits for a mail", () => {
  test("nothing old starts it; the new mails of one look start one run with their whole texts", async () => {
    const g = gmail();
    g.mail({ body: "an old mail" });
    expect((await g.watch.check({ from: "Anna" })).summary).toBe("When Anna writes in Gmail, looked at every 15 minutes");
    g.watch.arm("r_1", { from: "Anna" });
    await g.pass(HOUR);
    expect(g.runs).toEqual([]);
    expect(g.looks("get_message")).toEqual([]);
    g.mail({ subject: "The parcel", body: "It came this morning." });
    g.mail({ body: "And a second one." });
    g.mail({ sender: "ben@example.com", name: "Ben Sample", body: "not asked for" });
    await g.pass(15 * MINUTE);
    expect(g.runs).toHaveLength(1);
    expect(g.runs[0]!.text).toStartWith("2 new messages, the earliest first, in Gmail.");
    for (const part of ["From: Anna Example <anna@example.com>", "Subject: The parcel", "It came this morning.", "And a second one."]) expect(g.runs[0]!.text).toContain(part);
    expect(g.runs[0]!.text).not.toContain("not asked for");
    await g.pass(3 * HOUR);
    expect(g.runs).toHaveLength(1);
    expect(g.disk()).not.toMatch(/parcel|morning|anna@/);
  });

  test("the person's own answer in a thread doesn't start it, the next one's does", async () => {
    const g = gmail();
    g.mail({ thread: "talk", subject: "Lunch" });
    g.watch.arm("r_1", { from: "anna@example.com" });
    await g.pass(MINUTE);
    g.mail({ thread: "talk", subject: "Re: Lunch", sender: "me@example.com", name: "Me", labels: ["SENT"], body: "my own answer" });
    g.mail({ thread: "talk", subject: "Re: Lunch", sender: "ben@example.com", name: "Ben Sample", body: "Ben joins in" });
    await g.pass(HOUR);
    expect(g.runs).toEqual([]);
    g.mail({ thread: "talk", subject: "Re: Lunch", body: "Anna again" });
    await g.pass(15 * MINUTE);
    expect(g.runs).toHaveLength(1);
    expect(g.runs[0]!.text).toContain("Anna again");
    expect(g.runs[0]!.text).not.toMatch(/my own answer|Ben joins in/);
  });

  test("a new mail in a thread longer than Google shows is found, and the thread's old ones aren't told", async () => {
    const g = gmail();
    for (let i = 0; i < 8; i++) g.mail({ thread: "long", body: `old ${i}`, date: g.now() - (10 - i) * HOUR });
    g.watch.arm("r_1", { from: "Anna" });
    await g.pass(MINUTE);
    g.mail({ thread: "long", body: "the ninth" });
    await g.pass(15 * MINUTE);
    expect(g.runs).toHaveLength(1);
    expect(g.runs[0]!.text).toStartWith("A new message in Gmail.");
    expect(g.runs[0]!.text).toContain("the ninth");
    await g.pass(HOUR);
    expect([g.runs.length, g.looks("get_thread").length]).toEqual([1, 1]);
  });

  test("a label is looked up as it is made, and one that isn't there is refused with those that are", async () => {
    const g = gmail();
    await expect(g.watch.check({ label: "Boards" })).rejects.toThrow('there is no label "Boards" in it. Its labels: Board Prep');
    expect((await g.watch.check({ label: "board prep", subject: "agenda" })).summary).toBe("When a mail comes about “agenda” under the label board prep in Gmail, looked at every 15 minutes");
    g.watch.arm("r_1", { label: "Board Prep" });
    await g.pass(MINUTE);
    g.mail({ body: "elsewhere" });
    g.mail({ labels: ["Label_7"], body: "for the board" });
    await g.pass(15 * MINUTE);
    expect(g.runs.map((r) => [r.text.includes("for the board"), r.text.includes("elsewhere")])).toEqual([[true, false]]);
  });

  test("the more routines wait for mail, the less often each looks: 200 searches a day at most", async () => {
    const g = gmail();
    for (let i = 0; i < 5; i++) g.watch.arm(`r_${i}`, { from: `person ${i}` });
    await g.pass(MINUTE);
    const before = g.looks("search_threads").length;
    await g.pass(24 * HOUR);
    expect(g.looks("search_threads").length - before).toBeLessThanOrEqual(200);
    expect(g.looks("search_threads").length - before).toBeGreaterThan(150);
  });

  test("the fields: one at least, plain words, ten minutes at the closest", async () => {
    const g = gmail();
    await expect(g.watch.check({})).rejects.toThrow("one at least");
    await expect(g.watch.check({ from: "" })).rejects.toThrow("one at least");
    await expect(g.watch.check({ subject: 'a" OR b' })).rejects.toThrow("without quotes or brackets");
    await expect(g.watch.check({ from: "Anna", every: "5m" })).rejects.toThrow("every 10 minutes at the closest");
    expect(g.asked).toEqual([]);
    expect(queryOf({ from: "anna@example.com", subject: "the plan", label: "Board Prep", everyMs: 0 }, Date.parse("2026-12-20T09:00:00Z"))).toBe('from:(anna@example.com) subject:(the plan) label:"Board Prep" -in:sent -from:me after:2026/12/18');
  });

  test("signed out is said once; a mail from meanwhile is told after the sign-in, days later too", async () => {
    const g = gmail();
    g.watch.arm("r_1", { from: "Anna" });
    await g.pass(MINUTE);
    g.state.answer = { ok: false, why: "sign-in", says: "the person isn't signed in to Google in MOSS, or their sign-in has ended" };
    await g.pass(HOUR);
    g.mail({ body: "in between" });
    await g.pass(72 * HOUR);
    expect(g.runs).toHaveLength(1);
    expect(g.runs[0]!.text).toContain("isn't signed in to Google");
    g.state.answer = undefined;
    await g.pass(15 * MINUTE);
    expect(g.runs).toHaveLength(2);
    expect(g.runs[1]!.text).toContain("in between");
  });

  test("a full day's allowance gives rest, not a run; an answer nobody knows is said by its shape alone", async () => {
    const g = gmail();
    g.watch.arm("r_1", { from: "Anna" });
    await g.pass(MINUTE);
    const before = g.asked.length;
    g.state.answer = { ok: true, failed: true, text: "RESOURCE_EXHAUSTED: Quota exceeded for quota metric" };
    await g.pass(5 * HOUR);
    expect([g.asked.length - before, g.runs.length]).toEqual([5, 0]);
    g.state.answer = { ok: true, text: "Anna wrote to you about the secret plan" };
    await expect(g.watch.check({ from: "Anna" })).rejects.toThrow(/text of \d+ characters in 1 lines/);
    await g.pass(24 * HOUR);
    expect(g.runs).toHaveLength(1);
    expect(g.runs[0]!.text).not.toMatch(/secret|wrote/);
  });
});

describe("Google's answers", () => {
  test("an empty object is none; another form isn't read", () => {
    expect(threadsPage("{}")).toEqual({ threads: [] });
    expect(threadsPage("", { threads: [], nextPageToken: "n" })).toEqual({ threads: [], next: "n" });
    for (const text of ["", "no", "[]", '{"items":[]}', '{"threads":[{"id":"t1"}]}', '{"threads":"three"}']) expect([text, threadsPage(text)]).toEqual([text, undefined]);
    expect(labelsIn('{"labels":[{"labelId":"L1","name":"Wins"}]}')).toEqual([{ id: "L1", name: "Wins" }]);
  });
});
