// A routine that runs before an appointment, against calendars of the test's own: made-up people and appointments. No calendar of anybody's is read, and macOS is asked
// for nothing.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { OwnToolAnswer } from "@waifucave/moss-plugin-sdk";
import type { KeptWatch } from "@waifucave/moss-plugin-sdk/message-watch";
import { PART as CALENDAR } from "../../mac-calendar/server";
import { calendarNotices, CalendarWatch, type CalendarMark } from "../src/calendar-watch";
import { answer, OTHERS } from "../src/serve";

const MINUTE = 60_000, HOUR = 60 * MINUTE, NINE = Date.parse("2026-12-21T09:00:00Z");
interface Made { id: string; title: string; start: number; mins?: number; allDay?: boolean; calendar?: string; declined?: boolean; cancelled?: boolean; notes?: string; people?: string[]; where?: string }
const NOT_ALLOWED = "macOS doesn't let MOSS Connect do this yet. The person allows it by connecting this app in MOSS, or in System Settings › Privacy & Security › Calendars.";

function world() {
  let now = NINE, disk = "{}", timers: { at: number; fn: () => void }[] = [], changed: (() => void) | undefined;
  const made: Made[] = [], runs: { routine: string; text: string; at: number }[] = [], asked: { tool: string; input: Record<string, unknown>; at: number }[] = [];
  const o = { answer: undefined as OwnToolAnswer | undefined, live: true, fire: undefined as (() => void) | undefined };
  const json = (v: unknown): OwnToolAnswer => ({ ok: true, text: JSON.stringify(v) });
  const read = async (tool: string, input: Record<string, unknown>): Promise<OwnToolAnswer> => {
    asked.push({ tool, input, at: now });
    if (o.answer !== undefined) return o.answer;
    if (tool === "calendars") return json({ calendars: [{ id: "C-1", name: "Work", account: "iCloud" }, { id: "C-2", name: "Home", account: "iCloud" }, { id: "C-3", name: "Home", account: "Example" }] });
    const from = Date.parse(String(input["from"])), to = Date.parse(String(input["to"])), words = String(input["words"] ?? "").toLowerCase();
    const hit = made.filter((e) => e.start < to && e.start + (e.mins ?? 60) * MINUTE > from && e.title.toLowerCase().includes(words) && (input["calendar"] === undefined || [e.calendar, "C-1"].includes(String(input["calendar"])))).sort((a, b) => a.start - b.start);
    return { ok: true, text: `${OTHERS}\n${JSON.stringify({ more: 0, events: hit.map(({ mins, start, allDay, ...e }) => ({ ...e, allDay: allDay === true, start: allDay ? new Date(start).toISOString().slice(0, 10) : new Date(start).toISOString(), end: new Date(start + (mins ?? 60) * MINUTE).toISOString() })) })}` };
  };
  let watch: CalendarWatch;
  const start = (): void => {
    timers = [];
    watch = new CalendarWatch({
      read, now: () => now, notices: (fn) => { changed = fn; return { live: () => o.live, close: () => { changed = undefined; } }; },
      after: (ms, fn) => { const t = { at: now + ms, fn }; timers.push(t); return () => { timers = timers.filter((x) => x !== t); }; },
      fire: async (routine, text) => { o.fire?.(); runs.push({ routine, text, at: now }); },
      kept: { read: () => JSON.parse(disk) as Record<string, KeptWatch<CalendarMark>>, write: (all) => { disk = JSON.stringify(all); } },
    });
  };
  start();
  const settle = async (): Promise<void> => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
  const pass = async (ms: number): Promise<void> => {
    const end = now + ms;
    for (;;) {
      await settle();
      const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      timers = timers.filter((t) => t !== next);
      now = Math.max(now, next.at);
      next.fn();
    }
    now = end;
  };
  /** The Mac sleeps: time goes on, and no timer runs. */
  const sleep = (ms: number): void => { for (const t of timers) t.at += ms; now += ms; };
  let n = 0;
  const add = (title: string, start: number, more: Partial<Made> = {}): Made => { const e = { id: `E${++n}`, title, start, calendar: "Work", ...more }; made.push(e); return e; };
  return { get watch() { return watch; }, made, runs, asked, o, start, pass, sleep, add, change: () => changed?.(), waits: () => changed !== undefined, disk: () => disk, at: (r: { at: number }) => (r.at - NINE) / MINUTE };
}

describe("a routine that runs before an appointment", () => {
  test("each starts one run ten minutes before, with what it says; the disk has none of its words", async () => {
    const w = world();
    expect((await w.watch.check({})).summary).toBe("10 minutes before each appointment in Calendar");
    w.watch.arm("r_1", {});
    w.add("Board meeting", NINE + HOUR, { people: ["Anna Example", "Ben Sample"], where: "Room 4", notes: "Bring the figures." });
    w.add("Dentist", NINE + 3 * HOUR);
    w.change();
    await w.pass(49 * MINUTE);
    expect(w.runs).toEqual([]);
    await w.pass(12 * HOUR);
    expect(w.runs.map((r) => [r.routine, w.at(r)])).toEqual([["r_1", 50], ["r_1", 170]]);
    expect(w.runs[0]!.text).toStartWith("An appointment in Calendar.\n\nBoard meeting\n");
    for (const part of ["(in 10 minutes)", "With: Anna Example, Ben Sample", "Where: Room 4", "Bring the figures."]) expect(w.runs[0]!.text).toContain(part);
    expect(w.disk()).not.toMatch(/Board|Anna|Room|figures/);
  });

  test("while macOS says what changes it is read then and at the next one alone; without that, every ten minutes", async () => {
    const w = world();
    w.watch.arm("r_1", {});
    await w.pass(5 * HOUR);
    expect(w.asked).toHaveLength(1);
    for (let i = 0; i < 40; i++) w.change();
    await w.pass(MINUTE);
    expect(w.asked).toHaveLength(2);
    // It can't be said any more: from then on it is read every ten minutes.
    w.o.live = false;
    w.change();
    await w.pass(HOUR);
    expect(w.asked).toHaveLength(8);
    const b = world();
    b.o.live = false;
    b.watch.arm("r_1", {});
    b.add("Late guest", NINE + 2 * HOUR);
    await b.pass(HOUR);
    expect(b.asked).toHaveLength(7);
    await b.pass(HOUR);
    expect(b.runs.map((r) => b.at(r))).toEqual([110]);
  });

  test("one that is moved is told for its new time, and one that is taken out isn't", async () => {
    const w = world(), a = w.add("Review", NINE + HOUR);
    const gone = w.add("Lunch", NINE + 2 * HOUR);
    w.watch.arm("r_1", {});
    await w.pass(30 * MINUTE);
    a.start = NINE + 90 * MINUTE;
    w.change();
    await w.pass(MINUTE);
    // (No word of this one comes: it is read again right before.)
    w.made.splice(w.made.indexOf(gone), 1);
    await w.pass(5 * HOUR);
    expect(w.runs.map((r) => w.at(r))).toEqual([80]);
    a.start = NINE + 10 * HOUR;
    w.change();
    await w.pass(10 * HOUR);
    expect(w.runs.map((r) => w.at(r))).toEqual([80, 590]);
  });

  test("what had passed when it was made, whole days, and what is cancelled or declined start nothing; those at one time start one run", async () => {
    const w = world();
    w.add("In five minutes", NINE + 5 * MINUTE);
    w.add("Anna's birthday", NINE + HOUR, { allDay: true });
    w.add("Cancelled", NINE + HOUR, { cancelled: true });
    w.add("Declined", NINE + HOUR, { declined: true });
    w.add("One", NINE + 2 * HOUR);
    w.add("Two", NINE + 2 * HOUR);
    w.watch.arm("r_1", {});
    await w.pass(20 * HOUR);
    expect(w.runs.map((r) => w.at(r))).toEqual([110]);
    expect(w.runs[0]!.text).toStartWith("2 appointments in Calendar, the earliest first.\n\nOne\n");
  });

  test("a Mac that slept tells what still comes once it wakes, and nothing that began while it slept", async () => {
    const w = world();
    w.add("Slept through", NINE + HOUR);
    w.add("Still to come", NINE + 125 * MINUTE);
    w.watch.arm("r_1", {});
    await w.pass(MINUTE);
    w.sleep(2 * HOUR);
    w.change();
    await w.pass(MINUTE);
    expect(w.runs).toHaveLength(1);
    expect(w.runs[0]!.text).toContain("Still to come");
    expect(w.runs[0]!.text).toContain("(in 4 minutes)");
  });

  test("a restart and a pause tell nothing twice; a run that wasn't taken is tried again", async () => {
    const w = world();
    w.add("Review", NINE + HOUR);
    w.watch.arm("r_1", {});
    let refuse = 1;
    w.o.fire = () => { if (refuse-- > 0) throw new Error("not now"); };
    await w.pass(52 * MINUTE);
    expect(w.runs.map((r) => w.at(r))).toEqual([51]);
    w.start();
    w.watch.arm("r_1", {});
    await w.pass(MINUTE);
    w.watch.disarm("r_1");
    expect(w.waits()).toBe(false);
    w.watch.arm("r_1", {});
    await w.pass(HOUR);
    expect(w.runs).toHaveLength(1);
  });

  test("words, how long before and one calendar; a calendar by its id keeps what it is called", async () => {
    const w = world();
    expect(await w.watch.check({ before: "1h", words: "review", calendar: "work" })).toMatchObject({ summary: "1 hour before each appointment with “review” in it in the calendar Work", fields: { before: "1h", words: "review", calendar: "Work" } });
    expect(await w.watch.check({ before: "0m", calendar: "C-3" })).toMatchObject({ summary: "As each appointment in the calendar Home (Example) begins", fields: { calendar: "C-3", names: { "C-3": "Home (Example)" } } });
    expect(w.watch.arm("r_1", { calendar: "C-3", names: { "C-3": "Home (Example)" } }).summary).toBe("10 minutes before each appointment in the calendar Home (Example)");
    await expect(w.watch.check({ calendar: "Home" })).rejects.toThrow('several calendars are called "Home": Home (iCloud), id C-2; Home (Example), id C-3');
    await expect(w.watch.check({ calendar: "Club" })).rejects.toThrow('there is no calendar "Club" on this Mac. There are: Work (iCloud), Home (iCloud)');
    for (const before of ["soon", "8d", 10]) await expect(w.watch.check({ before })).rejects.toThrow("`before` is how long before it begins");
    w.add("Review", NINE + 2 * HOUR); w.add("Lunch", NINE + 2 * HOUR);
    w.watch.arm("r_2", { before: "1h", words: "review", calendar: "Work" });
    await w.pass(3 * HOUR);
    expect(w.runs.filter((r) => r.routine === "r_2").map((r) => [w.at(r), r.text.includes("Lunch")])).toEqual([[60, false]]);
  });

  test("where macOS doesn't allow it the refusal says where to; later the bot hears it once, and it goes on when it is allowed", async () => {
    const w = world(), no: OwnToolAnswer = { ok: true, failed: true, text: NOT_ALLOWED, structured: { why: "not-allowed" } };
    w.o.answer = no;
    await expect(w.watch.check({})).rejects.toThrow("Calendar can't be watched: macOS doesn't let MOSS Connect do this yet. The person allows it by connecting this app in MOSS, or in System Settings › Privacy & Security › Calendars.");
    w.o.answer = undefined;
    w.add("Review", NINE + 5 * HOUR);
    w.watch.arm("r_1", {});
    await w.pass(MINUTE);
    w.o.answer = no;
    w.change();
    await w.pass(3 * HOUR);
    expect(w.runs).toHaveLength(1);
    expect(w.runs[0]!.text).toContain("System Settings › Privacy & Security › Calendars");
    w.o.answer = undefined;
    await w.pass(3 * HOUR);
    expect(w.runs.map((r) => r.text.includes("Review"))).toEqual([false, true]);
    // The person's own setting for the tool counts too, and an answer that doesn't read is said by its shape.
    w.o.answer = { ok: false, why: "setting", says: "Calendar's tool find_events isn't at \"Always allow\" in Settings, Tools, and nobody can be asked each time MOSS looks" };
    await expect(w.watch.check({})).rejects.toThrow("isn't at \"Always allow\"");
    w.o.answer = { ok: true, text: '{"events":[{"title":"Private lunch"}]}' };
    const said = await w.watch.check({}).then(() => "", (err: Error) => err.message);
    expect([said.includes("a form MOSS doesn't know"), said.includes("Private")]).toEqual([true, false]);
  });
});

test("MOSS Connect's word that something changed: one call that waits after another; refused, it is tried again later; one that doesn't wait isn't asked in a circle", async () => {
  let now = NINE, changes = 0, timers: { at: number; fn: () => void }[] = [], waits: ((a: OwnToolAnswer) => void)[] = [];
  const asked: unknown[] = [], at = (n: string): OwnToolAnswer => ({ ok: true, text: JSON.stringify({ at: n, changed: true }) });
  const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const pass = async (ms: number): Promise<void> => { now += ms; const due = timers.filter((t) => t.at <= now); timers = timers.filter((t) => t.at > now); for (const t of due) t.fn(); await settle(); };
  const answer = async (a: OwnToolAnswer): Promise<void> => { waits.shift()!(a); await settle(); };
  const n = calendarNotices({ now: () => now, after: (ms, fn) => { const t = { at: now + ms, fn }; timers.push(t); return () => { timers = timers.filter((x) => x !== t); }; }, read: (tool, input) => { asked.push([tool, input]); return new Promise((r) => waits.push(r)); } }, () => { changes++; });
  expect(n.live()).toBe(false);
  await answer(at("a:0"));
  expect([n.live(), changes]).toEqual([true, 1]);
  await pass(2_000);
  await pass(40_000);
  await answer(at("a:0"));
  expect([n.live(), changes]).toEqual([true, 1]);
  await pass(2_000);
  await answer(at("a:1"));
  // MOSS Connect began anew: what it didn't see counts as a change.
  await pass(2_000);
  await answer(at("b:0"));
  expect(changes).toBe(3);
  await pass(2_000);
  await answer({ ok: true, failed: true, text: NOT_ALLOWED, structured: { why: "not-allowed" } });
  // (Said once, so that whoever counted on it looks by themselves.)
  expect([n.live(), changes, waits.length]).toEqual([false, 4, 0]);
  await pass(5_000);
  await answer(at("b:0"));
  expect([n.live(), changes]).toEqual([true, 4]);
  await pass(MINUTE);
  expect(waits).toHaveLength(0);
  await pass(10 * MINUTE);
  expect(waits).toHaveLength(1);
  n.close();
  await answer(at("b:9"));
  expect([n.live(), changes, timers.length]).toEqual([false, 4, 0]);
  expect(asked.slice(0, 3)).toEqual([["watch_calendar", {}], ["watch_calendar", { since: "a:0" }], ["watch_calendar", { since: "a:0" }]]);
});

test("a call that waits sees no more than that something changed, and the refusals the trigger goes by are the app's own", async () => {
  const swift = (f: string) => readFileSync(join(import.meta.dir, "../mac", f), "utf8");
  for (const part of [".EKEventStoreChanged", "didWakeNotification", '["at": at, "changed": at != since]']) expect(swift("Changes.swift")).toContain(part);
  expect(swift("Events.swift")).toContain('why: "no-calendar"');
  expect(swift("Service.swift")).toContain('why: "not-allowed"');
  const said = await answer(CALENDAR, { id: 1, method: "tools/call", params: { name: "find_events" } }, async () => ({ ok: false, error: NOT_ALLOWED, why: "not-allowed" })) as { result: Record<string, unknown> };
  expect(said.result).toMatchObject({ isError: true, structuredContent: { why: "not-allowed" } });
});
