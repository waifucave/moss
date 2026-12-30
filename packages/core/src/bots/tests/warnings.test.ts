import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { usedUpNotice } from "../../allowance-wait";
import { EngineNoticeStore } from "../../engine-notices/store";
import { BotWarnings, type BotWarning } from "../warnings";

const homes: string[] = [];
afterAll(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }); });
const newHome = () => { const h = mkdtempSync(join(tmpdir(), "moss-warnings-")); homes.push(h); return h; };

function rig(home = newHome(), at = { now: 1_000, none: true }) {
  const back: (() => void)[] = [];
  const notices = new EngineNoticeStore({ home, now: () => at.now, minIntervalMs: 0 });
  const warnings = new BotWarnings({ notices, whenBack: (fn) => { back.push(fn); }, noInternet: async () => at.none, now: () => at.now });
  return { home, at, notices, warnings, shown: () => notices.list().notices.map((n) => n.text), back: () => { for (const fn of back.splice(0)) fn(); } };
}
const offline: BotWarning = { warning: "waiting_for_internet", title: "No internet", said: "What you write is sent when the connection is back." };
const local: BotWarning = { warning: "local_model", title: "The local model answers", said: "No internet: Small answers on this environment." };
const plan = (of: string, until: number): BotWarning => ({ warning: "plan", title: `95 % of ${of} is used`, said: "Your bots start nothing on their own.", of, until });
const ended = (of: string): BotWarning => ({ warning: "model_ended", title: `${of} has ended`, said: "Another one answers from now on.", of });

describe("what a bot can't say itself, behind the bell", () => {
  test("one for all the bots, with its few words and its sentence; it goes when the connection is back, and is said anew the next time", () => {
    const r = rig();
    r.warnings.say(offline);
    r.warnings.say(offline);
    expect(r.notices.list()).toMatchObject({ unseen: 1, notices: [{ warning: "waiting_for_internet", text: "No internet", said: offline.said, count: 1 }] });
    r.back();
    expect(r.shown()).toEqual([]);
    r.warnings.say(offline);
    expect(r.shown()).toEqual(["No internet"]);
    r.warnings.close();
  });

  test("once the local model answers nothing waits; both are over when the connection is back", () => {
    const r = rig();
    r.warnings.say(offline);
    r.warnings.say(local);
    expect(r.shown()).toEqual(["The local model answers"]);
    r.back();
    expect(r.shown()).toEqual([]);
  });

  test("a dismissed one doesn't come back while the same thing lasts, after a restart either", async () => {
    const r = rig();
    r.warnings.say(offline);
    r.notices.dismiss();
    r.warnings.say(offline);
    expect(r.shown()).toEqual([]);
    const next = rig(r.home, r.at);
    await next.warnings.start();
    next.warnings.say(offline);
    expect(next.shown()).toEqual([]);
    next.back();
    next.warnings.say(offline);
    expect(next.shown()).toEqual(["No internet"]);
  });

  test("a connection that came back while the engine was off, and a time that passed, take theirs away at the start", async () => {
    const r = rig();
    r.warnings.say(offline);
    r.warnings.say(plan("the week", 5_000));
    r.warnings.close();
    r.notices.close();
    const next = rig(r.home, { now: 6_000, none: false });
    await next.warnings.start();
    expect(next.shown()).toEqual([]);
  });

  test("a plan's stays until it is new, another plan's takes its place, and an allowance's goes with its account", () => {
    const r = rig();
    r.warnings.say(plan("the week", 5_000));
    r.at.now = 4_000;
    r.warnings.say(offline);
    expect(r.shown()).toEqual(["No internet", "95 % of the week is used"]);
    r.warnings.say(plan("the month", 9_000));
    expect(r.shown()).toEqual(["95 % of the month is used", "No internet"]);
    r.at.now = 9_000;
    r.warnings.say(offline);
    expect(r.shown()).toEqual(["No internet"]);
    r.warnings.say({ warning: "waiting_for_allowance", ...usedUpNotice({ name: "MOSS Cloud", now: 9_000, until: 20_000, local: true }), of: "moss", until: 20_000 });
    expect(r.shown()[0]).toBe("MOSS Cloud is used up for today");
    r.warnings.forget("another");
    expect(r.shown()).toHaveLength(2);
    r.warnings.forget("moss");
    expect(r.shown()).toEqual(["No internet"]);
    r.warnings.close();
  });

  test("until when it waits is said as it is now: \"tomorrow\" is no more after midnight; dismissed, it stays away", () => {
    const evening = new Date(2026, 0, 1, 22).getTime(), until = new Date(2026, 0, 2, 9).getTime();
    const r = rig(undefined, { now: evening, none: true });
    const words = () => usedUpNotice({ name: "MOSS Cloud", now: r.at.now, until, local: false });
    r.warnings.say({ warning: "waiting_for_allowance", ...words(), of: "moss", until, words });
    expect(r.notices.list().notices[0]!.said).toStartWith("Your messages wait until tomorrow at 09:00,");
    r.notices.seen();
    r.at.now = new Date(2026, 0, 2, 7).getTime();
    r.warnings.look();
    expect(r.notices.list()).toMatchObject({ unseen: 0, notices: [{ count: 1, seen: true, said: expect.stringContaining("wait until 09:00,") }] });
    r.notices.dismiss();
    r.warnings.look();
    expect(r.shown()).toEqual([]);
    r.warnings.close();
  });

  test("a model that has ended stays until it is dismissed, one for each model", () => {
    const r = rig();
    for (const w of [ended("Old"), ended("Older"), ended("Old")]) r.warnings.say(w);
    expect(r.shown()).toEqual(["Older has ended", "Old has ended"]);
    r.notices.dismiss();
    r.warnings.say(ended("Old"));
    expect(r.shown()).toEqual([]);
  });

  test("an allowance's sentence is about the messages that wait", () => {
    expect(usedUpNotice({ name: "MOSS Cloud", now: Date.UTC(2026, 0, 1), until: Date.UTC(2026, 0, 1, 1), local: false }).said).toMatch(/^Your messages wait until .+, or go on now with another model: an API key or a sign-in, in Settings\.$/);
  });
});
