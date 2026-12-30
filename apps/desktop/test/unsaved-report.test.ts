// The app's side of the unsaved-work hold (src/main/unsaved-report.ts): what the main process tells the engine (a count, never a
// name), when, and what an update that would lose the work asks first. Nothing here touches a real engine or a window.
import { describe, expect, test } from "bun:test";
import { UNSAVED_HOLD_FEATURE } from "@waifucave/moss-protocol";
import { UnsavedReporter, UpdateConsent, withLocalUnsaved, type UnsavedReportClient } from "../src/main/unsaved-report";
import { CATCH_UP_RETRY_MS, ReleaseCatchUp, type ReleaseNotice, type UpdateOutcome } from "../src/main/release";
import { InstallGate, NO_ANSWER_PRESSED_POLLS } from "@waifucave/moss-app-release/updater";
import { mayLeave, unsavedQuitQuestion } from "../src/main/pair/quit";
import { CLIENT_ERR } from "../src/main/protocol/client";
import { MOSS_ERR } from "@waifucave/moss-protocol";

const settle = () => new Promise((r) => setTimeout(r, 5));

function world(features: readonly string[] | undefined = [UNSAVED_HOLD_FEATURE], opts: { fail?: (n: number) => unknown } = {}) {
  let panels = 0;
  const sent: unknown[] = [];
  const timers: Array<{ ms: number; fn: () => void; live: boolean }> = [];
  const logs: string[] = [];
  let calls = 0;
  const client: UnsavedReportClient = {
    request: (async (method: string, params?: unknown) => {
      calls++;
      const e = opts.fail?.(calls);
      if (e !== undefined) throw e;
      sent.push({ method, params });
      return { renewEveryMs: 10_000 };
    }) as UnsavedReportClient["request"],
  };
  const r = new UnsavedReporter({
    count: () => panels,
    after: (ms, fn) => { const t = { ms, fn, live: true }; timers.push(t); return () => { t.live = false; }; },
    log: (l) => logs.push(l),
  });
  return {
    r, client, sent, logs, features,
    set panels(n: number) { panels = n; },
    /** The next renewal timer that is still live, run. */
    fire: async () => { const t = timers.filter((x) => x.live).at(-1); if (t === undefined) return false; t.live = false; t.fn(); await settle(); return true; },
    live: () => timers.filter((x) => x.live).length,
    lastMs: () => timers.filter((x) => x.live).at(-1)?.ms,
  };
}

describe("the app reports unsaved work to the engine", () => {
  test("on a connection it says the current count at once, and only a count goes (no name, no file)", async () => {
    const w = world();
    w.panels = 2;
    w.r.connected(w.client, w.features);
    await settle();
    expect(w.sent).toEqual([{ method: "app.unsavedHold", params: { held: 2 } }]);
    expect(Object.keys((w.sent[0] as { params: object }).params)).toEqual(["held"]);
  });

  test("on every change of the count; the same count is not sent again", async () => {
    const w = world();
    w.r.connected(w.client, w.features);
    await settle();
    w.panels = 1; w.r.changed(); await settle();
    w.r.changed(); await settle();
    w.panels = 3; w.r.changed(); await settle();
    w.panels = 0; w.r.changed(); await settle();
    expect(w.sent.map((s) => (s as { params: { held: number } }).params.held)).toEqual([0, 1, 3, 0]);
  });

  test("it renews every renewEveryMs the engine named, from the main process, while something is held; nothing held: no timer", async () => {
    const w = world();
    w.r.connected(w.client, w.features);
    await settle();
    expect(w.live()).toBe(0); // nothing held: nothing to keep alive
    w.panels = 1; w.r.changed(); await settle();
    expect(w.lastMs()).toBe(10_000);
    await w.fire();
    await w.fire();
    expect(w.sent.map((s) => (s as { params: { held: number } }).params.held)).toEqual([0, 1, 1, 1]);
    w.panels = 0; w.r.changed(); await settle();
    expect(w.live()).toBe(0);
  });

  test("a reconnect says the current state again at once; a lost connection says nothing more", async () => {
    const w = world();
    w.panels = 1;
    w.r.connected(w.client, w.features);
    await settle();
    w.r.disconnected();
    w.panels = 2; w.r.changed(); await settle();
    expect(w.sent).toHaveLength(1);
    w.r.connected(w.client, w.features);
    await settle();
    expect(w.sent.map((s) => (s as { params: { held: number } }).params.held)).toEqual([1, 2]);
  });

  test("an engine whose hello did not list the feature is never sent the call; an older app sends nothing at all", async () => {
    for (const features of [[], ["app.quit"], undefined]) {
      const w = world(features);
      w.panels = 1;
      w.r.connected(w.client, features);
      w.r.changed();
      await settle();
      expect(w.sent).toEqual([]);
      expect(w.live()).toBe(0);
    }
  });

  test("the background host (no panels) is never sent anything", async () => {
    const sent: unknown[] = [];
    const r = new UnsavedReporter({ enabled: false, count: () => 1, after: () => () => {}, log: () => {} });
    r.connected({ request: (async (m: string, p: unknown) => { sent.push([m, p]); return { renewEveryMs: 10_000 }; }) as UnsavedReportClient["request"] }, [UNSAVED_HOLD_FEATURE]);
    r.changed();
    await settle();
    expect(sent).toEqual([]);
  });

  test("an engine that answers the call with an error (it has no such method, or this connection may not make it) is ignored: no retry storm, nothing thrown", async () => {
    for (const code of [-32601, MOSS_ERR.NOT_THE_USER]) {
      const w = world([UNSAVED_HOLD_FEATURE], { fail: () => Object.assign(new Error("refused"), { code }) });
      w.panels = 1;
      w.r.connected(w.client, w.features);
      await settle();
      w.panels = 2; w.r.changed(); await settle();
      expect(w.sent).toEqual([]);
      expect(w.live()).toBe(0);
    }
  });

  test("a report that did not arrive is tried again at the next renewal", async () => {
    const w = world([UNSAVED_HOLD_FEATURE], { fail: (n) => (n === 1 ? Object.assign(new Error("timeout"), { code: CLIENT_ERR.TIMEOUT }) : undefined) });
    w.panels = 1;
    w.r.connected(w.client, w.features);
    await settle();
    expect(w.sent).toEqual([]);
    await w.fire();
    expect(w.sent).toEqual([{ method: "app.unsavedHold", params: { held: 1 } }]);
  });

  test("yes to an update that loses the work: the engine is told nothing is held, and nothing is reported again", async () => {
    const w = world();
    w.panels = 2;
    w.r.connected(w.client, w.features);
    await settle();
    await w.r.release();
    expect(w.sent.map((s) => (s as { params: { held: number } }).params.held)).toEqual([2, 0]);
    w.panels = 3; w.r.changed(); await settle();
    expect(w.live()).toBe(0);
    expect(w.sent).toHaveLength(2);
  });

  test("an update that failed or did not start: the panels are held again at once, for the other planned restarts", async () => {
    const w = world();
    w.panels = 2;
    w.r.connected(w.client, w.features);
    await settle();
    await w.r.release();
    expect(w.live()).toBe(0);
    w.r.resume();
    await settle();
    expect(w.sent.map((s) => (s as { params: { held: number } }).params.held)).toEqual([2, 0, 2]);
    expect(w.lastMs()).toBe(10_000); // renewing again
    w.panels = 3; w.r.changed(); await settle();
    expect(w.sent.at(-1)).toEqual({ method: "app.unsavedHold", params: { held: 3 } });
    // Nothing was released: nothing to take back.
    const n = w.sent.length;
    w.r.resume();
    await settle();
    expect(w.sent).toHaveLength(n);
  });

  test("a failed send with nothing held leaves no renewal running", async () => {
    const w = world([UNSAVED_HOLD_FEATURE], { fail: () => Object.assign(new Error("timeout"), { code: CLIENT_ERR.TIMEOUT }) });
    w.r.connected(w.client, w.features); // nothing held
    await settle();
    expect(w.sent).toEqual([]);
    expect(w.live()).toBe(0);
  });

  test("the engine still holding a count that could not be taken back is told again; once told, no timer", async () => {
    let failNext = false;
    const w = world([UNSAVED_HOLD_FEATURE], { fail: () => (failNext ? Object.assign(new Error("timeout"), { code: CLIENT_ERR.TIMEOUT }) : undefined) });
    w.panels = 1;
    w.r.connected(w.client, w.features);
    await settle();
    failNext = true;
    w.panels = 0; w.r.changed(); await settle(); // the 0 did not arrive: the engine still holds 1
    expect(w.live()).toBe(1);
    failNext = false;
    await w.fire();
    expect(w.sent.map((s) => (s as { params: { held: number } }).params.held)).toEqual([1, 0]);
    expect(w.live()).toBe(0);
  });

  test("the idle install never asks: a held panel makes this app's status busy, with a count", () => {
    expect(withLocalUnsaved({ idle: true, busy: [] }, 0)).toEqual({ idle: true, busy: [] });
    expect(withLocalUnsaved({ idle: true, busy: [] }, 2)).toEqual({ idle: false, busy: ["unsaved:2"] });
    expect(withLocalUnsaved({ idle: false, busy: ["turns:1", "unsaved:2"] }, 2)).toEqual({ idle: false, busy: ["turns:1", "unsaved:2"] });
  });
});

describe("update now with unsaved work", () => {
  test("the one question names the update and the choices; a no leaves the app open and waits, a yes goes on", async () => {
    const q = unsavedQuitQuestion(["Sheets"], "update");
    expect(q).toMatchObject({ ask: true, message: "Update MOSS now?", detail: "Sheets has changes that aren't saved. Updating restarts MOSS and loses them." });
    expect(q.buttons.map((b) => b.label)).toEqual(["Keep open", "Update anyway"]);
    const asked: string[] = [];
    const run = (answer: "quit" | "cancel", titles = ["Sheets"]) => mayLeave({ shuttingDown: false, source: "update", titles, ask: async (x) => { asked.push(x.message); return answer; } });
    expect(await run("cancel", [])).toBe(true);
    expect(asked).toEqual([]);
    expect(await run("cancel")).toBe(false);
    expect(await run("quit")).toBe(true);
  });

  test("one question for one update: a yes stands through an install that fails and goes round again, until nothing is held or the connection changes; a no is not asked again", async () => {
    let panels = ["a", "b"], asks = 0, released = 0;
    let answer = true;
    const c = new UpdateConsent({ panels: () => panels, ask: async () => { asks++; return answer; }, release: async () => { released++; } });
    expect(await c.mayGo()).toBe(true);
    expect(await c.mayGo()).toBe(true); // the install failed, the catch-up went round again
    expect(asks).toBe(1);
    expect(released).toBe(1);
    c.reset(); // the connection changed
    expect(await c.mayGo()).toBe(true);
    expect(asks).toBe(2);
    panels = []; // nothing held: no question, and the answers are forgotten
    expect(await c.mayGo()).toBe(true);
    expect(asks).toBe(2);
    panels = ["a"]; answer = false;
    expect(await c.mayGo()).toBe(false);
    expect(await c.mayGo()).toBe(false); // waits, with no second question
    expect(asks).toBe(3);
    c.fresh(); // a fresh press of "Switch now"
    answer = true;
    expect(await c.mayGo()).toBe(true);
    expect(asks).toBe(4);
  });

  test("a yes is for the panels the question named: another one that holds something since is asked about, with the same connection and after a new one", async () => {
    let asks = 0, released = 0, panels = ["a"];
    const c = new UpdateConsent({ panels: () => panels, ask: async () => { asks++; return true; }, release: async () => { released++; } });
    expect(c.uncovered()).toBe(1);
    await c.mayGo();
    expect([c.uncovered(), asks, released]).toEqual([0, 1, 1]);
    // The connection changed: the same panel needs no second yes.
    c.reset();
    expect([await c.again(), c.uncovered(), asks, released]).toEqual([true, 0, 1, 2]);
    // One saved and another begun is still one panel, but not the one they said yes to.
    panels = ["b"];
    expect(c.uncovered()).toBe(1);
    expect([await c.mayGo(), asks]).toEqual([true, 2]);
    c.reset();
    panels = ["a"];
    expect([await c.again(), asks]).toEqual([true, 3]);
    // Saved, and begun again later: that work is new.
    panels = [];
    expect([await c.again(), asks]).toEqual([true, 3]);
    panels = ["a"];
    expect(c.uncovered()).toBe(1);
    expect([await c.again(), asks]).toEqual([true, 4]);
  });

  test("an engine that keeps crashing: between the looks another panel comes to hold something, and the person is asked about it before the install", async () => {
    let panels = ["a"], asks = 0, answers = false;
    const did: string[] = [], c = new UpdateConsent({ panels: () => panels, ask: async () => { asks++; return true; }, release: async () => {} });
    let tick: () => void = () => {};
    const gate = new InstallGate({
      // Alive for one look after the first yes, with no answer; the connection's state doesn't change.
      status: async () => undefined, engineDown: async () => !answers, unsavedHere: () => c.uncovered() > 0,
      unsavedMayGo: async (saidYes) => { c.fresh(); const go = await (saidYes ? c.again() : c.mayGo()); if (asks === 1) answers = true; return go; }, unsavedHeldAgain: () => { c.reset(); },
      apply: async () => undefined, exiting: async () => true, stopApp: () => {}, daemonGone: async () => true, install: () => { did.push(`install after ${asks}`); return true; }, recover: () => {}, after: () => {}, log: () => {},
      every: (_ms, fn) => { tick = fn; return () => {}; },
    });
    await gate.downloaded("1.1.0");
    await gate.press();
    for (let i = 0; i < NO_ANSWER_PRESSED_POLLS; i++) { tick(); await settle(); }
    expect([asks, did]).toEqual([1, []]);
    panels = ["a", "b"];
    answers = false;
    tick();
    await settle();
    expect([asks, did]).toEqual([2, ["install after 2"]]);
  });

  test("a panel that came to hold something while the question stood isn't covered by its answer", async () => {
    let panels = ["a"], asks = 0;
    const c = new UpdateConsent({ panels: () => panels, ask: async () => { asks++; panels = ["a", "b"]; return true; }, release: async () => {} });
    await c.mayGo();
    expect([asks, c.uncovered()]).toEqual([1, 1]);
  });

  test("an install that did not start tells the app (what a yes released is held again), and the catch-up goes round without asking afresh", async () => {
    let installs = 0, failed = 0, asks = 0;
    const waits: Array<() => void> = [];
    const consent = new UpdateConsent({ panels: () => ["a"], ask: async () => { asks++; return true; }, release: async () => {} });
    const c = new ReleaseCatchUp({
      check: async () => ({ kind: "ready", version: "2.0.0" }),
      install: () => { installs++; return installs > 1; },
      mayInstall: () => consent.mayGo(),
      installFailed: () => { failed++; },
      notice: () => {},
      after: (_ms, fn) => { waits.push(fn); },
      log: () => {},
    });
    c.start("2.0.0");
    await settle();
    expect(installs).toBe(1);
    expect(failed).toBe(1);
    waits.shift()!();
    await settle();
    expect(installs).toBe(2);
    expect(asks).toBe(1);
  });

  test("an app behind its engine asks before its install quits it; a no waits and asks again later, never twice in a row", async () => {
    const notices: (ReleaseNotice | undefined)[] = [];
    let installs = 0, asks = 0;
    const answers = [false, true];
    const waits: Array<{ ms: number; fn: () => void }> = [];
    const outcome: UpdateOutcome = { kind: "ready", version: "2.0.0" };
    const c = new ReleaseCatchUp({
      check: async () => outcome,
      install: () => { installs++; return true; },
      mayInstall: async () => { asks++; return answers.shift() ?? true; },
      notice: (n) => notices.push(n),
      after: (ms, fn) => { waits.push({ ms, fn }); },
      log: () => {},
    });
    c.start("2.0.0");
    await settle();
    expect(asks).toBe(1);
    expect(installs).toBe(0);
    expect(waits).toHaveLength(1);
    expect(waits[0]!.ms).toBe(CATCH_UP_RETRY_MS);
    waits.shift()!.fn();
    await settle();
    expect(asks).toBe(2);
    expect(installs).toBe(1);
    expect(notices.at(-1)).toMatchObject({ kind: "updating", phase: "installing" });
  });
});
