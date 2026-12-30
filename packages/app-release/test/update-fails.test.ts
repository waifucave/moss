// An update that doesn't work: the server that takes the connection and says nothing, the download that stops, the disk that is full, the install that
// comes to nothing. The app says so, stays as it is, and never restarts itself again and again for it. Stand-ins only: no feed is asked.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unnoted } from "../src/install-attempts";
import { BRING_AGAIN_MOST_MS, BRING_AGAIN_MS, BringWatch, CATCH_UP_HELD_MS, createRelease, ReleaseCatchUp, type ReleaseNotice, type UpdateOutcome } from "../src/release";
import { checkAndDownload, InstallAttempts, IDLE_POLL_MS, InstallGate, INSTALL_QUIT_MS, PRESSED_POLL_MS, isOfflineError, runsFromImage, StallWatch, updateNotice, verifyingExecutor, WentBack } from "../src/updater";

const homes: string[] = [];
const home = (): string => { const h = mkdtempSync(join(tmpdir(), "update-fails-")); homes.push(h); return h; };
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
const settle = () => Bun.sleep(5);

describe("an install that came to nothing", () => {
  const HOUR = 60 * 60_000;
  test("is known to the app that starts next, which waits an hour, then a day; the version it wanted has none", () => {
    const h = home();
    let now = 1_000;
    const start = (v: string) => new InstallAttempts(h, "moss", v, () => {}, () => now);
    expect(start("1.0.0").mayTry("1.1.0")).toBe(true);
    start("1.0.0").began("1.1.0");
    const again = start("1.0.0");
    expect([again.failed("1.1.0"), again.mayTry("1.1.0"), again.mayTry("1.1.0", 2), again.mayTry("1.2.0")]).toEqual([1, false, true, true]);
    now += HOUR;
    expect(again.mayTry("1.1.0")).toBe(true);
    again.began("1.1.0");
    now += HOUR;
    expect(start("1.0.0").mayTry("1.1.0")).toBe(false);
    now += 23 * HOUR;
    expect(start("1.0.0").mayTry("1.1.0")).toBe(true);
    // The other app's are its own, and the new version starts with none.
    expect(new InstallAttempts(h, "code", "1.0.0").failed("1.1.0")).toBe(0);
    expect(start("1.1.0").failed("1.1.0")).toBe(0);
    expect(start("1.0.0").failed("1.1.0")).toBe(0);
  });

  test("an engine that was slow to stop isn't told as a failed install, and still isn't tried again at once", async () => {
    const attempts = new InstallAttempts(home(), "moss", "1.0.0");
    const g = new InstallGate({
      status: async () => ({ idle: true, busy: [] }), apply: async () => "now", exiting: async () => true, stopApp: () => {}, daemonGone: async () => false,
      install: () => true, recover: () => {}, after: () => {}, every: () => () => {}, log: () => {},
      began: (v) => attempts.began(v), notBegun: (v) => attempts.notBegun(v),
    });
    await g.downloaded("1.1.0");
    expect([attempts.cameToNothing("1.1.0"), attempts.mayTry("1.1.0")]).toEqual([false, false]);
    attempts.began("1.1.0");
    expect(attempts.cameToNothing("1.1.0")).toBe(true);
  });
  test("that can't be noted (a disk too full for one line) isn't started by the app itself, and the engine isn't asked; a press still is", async () => {
    const h = home();
    const full = join(h, "full");
    writeFileSync(full, "a file where the home should be");
    const attempts = new InstallAttempts(full, "moss", "1.0.0"), did: string[] = [];
    const g = new InstallGate({
      status: async () => ({ idle: true, busy: [] }), apply: async () => { did.push("apply"); return "now"; }, exiting: async () => true, stopApp: () => {}, daemonGone: async () => true,
      install: () => { did.push("install"); return true; }, recover: () => {}, after: () => {}, every: () => () => {}, log: () => {}, began: (v) => attempts.began(v), withdrawn: () => attempts.withdrawn(),
    });
    await g.downloaded("1.1.0");
    expect(did).toEqual([]);
    await g.press();
    expect(did).toEqual(["apply", "install"]);
    // An app behind its engine says why, asks nothing about unsaved work for an install that can't begin, and looks again after ten minutes.
    const notices: (ReleaseNotice | undefined)[] = [], waits: number[] = [];
    let asked = 0;
    new ReleaseCatchUp({
      check: async () => ({ kind: "ready", version: "1.1.0" }), install: () => { did.push("catch-up"); return true; }, began: (v) => attempts.began(v), whyNot: () => attempts.whyNot,
      mayInstall: async () => { asked++; return true; }, notice: (n) => notices.push(n), after: (ms) => { waits.push(ms); }, log: () => {},
    }).start("1.1.0");
    await settle();
    expect(did).not.toContain("catch-up");
    expect([asked, waits]).toEqual([0, [CATCH_UP_HELD_MS]]);
    expect(notices.at(-1)).toMatchObject({ kind: "cannot", needs: "1.1.0", way: "notes", folder: full, why: expect.stringMatching(/^E[A-Z]+: [^,]+$/) });
  });
  test("only a full disk is called one", () => {
    expect(unnoted(Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }), "/h")).toEqual({ room: true });
    expect(unnoted(Object.assign(new Error("EACCES: permission denied, open '/h/update-attempt-moss.tmp'"), { code: "EACCES" }), "/h")).toEqual({ room: false, folder: "/h", why: "EACCES: permission denied" });
  });
  test("a no to the question about unsaved work leaves no try behind", async () => {
    const attempts = new InstallAttempts(home(), "code", "1.0.0");
    const c = new ReleaseCatchUp({ check: async () => ({ kind: "ready", version: "1.1.0" }), install: () => { throw new Error("must not run"); }, began: (v) => attempts.began(v), withdrawn: () => attempts.withdrawn(), mayInstall: async () => false, notice: () => {}, after: () => {}, log: () => {} });
    c.start("1.1.0");
    await settle();
    expect(attempts.failed("1.1.0")).toBe(0);
  });
  test("called off before anything stopped isn't counted; a record that makes no sense is none", async () => {
    const h = home(), attempts = new InstallAttempts(h, "moss", "1.0.0");
    let at: "now" | "when-idle" = "when-idle";
    const g = new InstallGate({
      status: async () => ({ idle: true, busy: [] }), apply: async () => at, exiting: async () => false, stopApp: () => {}, daemonGone: async () => true,
      install: () => true, recover: () => {}, after: () => {}, every: () => () => {}, log: () => {}, began: (v) => attempts.began(v), withdrawn: () => attempts.withdrawn(),
    });
    await g.downloaded("1.1.0");
    expect(attempts.failed("1.1.0")).toBe(0);
    at = "now";
    await g.check();
    expect(attempts.failed("1.1.0")).toBe(0);
    attempts.began("1.1.0");
    await g.check();
    expect(attempts.failed("1.1.0")).toBe(1);
    for (const tries of [0, -3, 1.5]) {
      writeFileSync(join(h, "update-attempt-moss"), JSON.stringify({ from: "1.0.0", to: "1.1.0", tries, at: 1 }));
      expect(attempts.failed("1.1.0")).toBe(0);
    }
  });
  test("restarts the app once, not for ever: each start finds the same download and an idle engine", async () => {
    const h = home();
    let installs = 0, starts = 0;
    const start = async (): Promise<void> => {
      if (++starts > 5) return;
      const attempts = new InstallAttempts(h, "moss", "1.0.0");
      const again: Promise<void>[] = [];
      const gate = new InstallGate({
        status: async () => ({ idle: true, busy: [] }), apply: async () => "now", exiting: async () => true, stopApp: () => {}, daemonGone: async () => true,
        install: () => { installs++; return false; }, recover: () => { again.push(start()); },
        after: () => {}, every: () => () => {}, log: () => {}, mayTry: (v) => attempts.mayTry(v), began: (v) => attempts.began(v),
      });
      await gate.downloaded("1.1.0");
      await Promise.all(again);
    };
    await start();
    expect([starts, installs]).toEqual([2, 1]);
  });

  test("an app behind its engine tries twice, then says where to get it, instead of staying at Installing", async () => {
    const h = home(), attempts = new InstallAttempts(h, "code", "1.0.0"), notices: (ReleaseNotice | undefined)[] = [], waits: { ms: number; fn: () => void }[] = [];
    let installs = 0;
    new ReleaseCatchUp({
      check: async () => ({ kind: "ready", version: "1.1.0" }), install: () => { installs++; return true; },
      mayTry: (v) => attempts.mayTry(v, 2), began: (v) => attempts.began(v),
      notice: (n) => notices.push(n), after: (ms, fn) => { waits.push({ ms, fn }); }, log: () => {},
    }).start("1.1.0");
    for (let i = 0; i < 4; i++) { await settle(); expect(waits).toHaveLength(1); if (i === 0) expect(waits[0]!.ms).toBe(INSTALL_QUIT_MS); waits.shift()!.fn(); }
    await settle();
    expect(installs).toBe(2);
    expect(notices.at(-1)).toEqual({ kind: "cannot", needs: "1.1.0", way: "download" });
  });
});

describe("going back to an earlier copy", () => {
  /** An app of version `v` started on `h`, with its gate and what it did. */
  function start(h: string, program: "moss" | "code", v: string) {
    const back = new WentBack(h, program, v), did: string[] = [];
    back.runs();
    const gate = new InstallGate({
      status: async () => ({ idle: true, busy: [] }), apply: async () => "now", exiting: async () => true, stopApp: () => {}, daemonGone: async () => true,
      install: () => { did.push(`install ${gate.ready}`); return true; }, recover: () => {}, after: () => {}, every: () => () => {}, log: () => {}, heldBack: (x) => back.holds(x),
    });
    return { back, gate, did };
  }
  for (const program of ["moss", "code"] as const) test(`${program}: the version they went back from stays offered, for a press only; the next newer one installs as usual`, async () => {
    const h = home();
    const usual = start(h, program, "1.0.0");
    await usual.gate.downloaded("1.2.0");
    expect([usual.back.from, usual.did]).toEqual([undefined, ["install 1.2.0"]]);
    start(h, program, "1.2.0");
    // The earlier copy is put in its place; it remembers at every later start too.
    for (const again of [1, 2]) {
      const old = start(h, program, "1.0.0");
      for (const v of ["1.1.0", "1.2.0"]) await old.gate.downloaded(v);
      expect([again, old.back.from, old.did, old.gate.stand]).toEqual([again, "1.2.0", [], { kind: "ready", back: true }]);
      expect(await old.gate.quitting()).toBe(false);
    }
    const newer = start(h, program, "1.0.0");
    await newer.gate.downloaded("1.2.1");
    expect(newer.did).toEqual(["install 1.2.1"]);
    const pressed = start(h, program, "1.0.0");
    await pressed.gate.downloaded("1.2.0");
    await pressed.gate.press();
    expect(pressed.did).toEqual(["install 1.2.0"]);
    // On the newer one again, nothing is held back.
    expect(start(h, program, "1.2.0").back.from).toBeUndefined();
    expect(start(h, program, "1.2.0").back.holds("1.2.0")).toBe(false);
  });
  test("a second copy that meets the one that runs, and leaves, says nothing of what ran: nobody went back", () => {
    const h = home();
    start(h, "moss", "1.1.0");
    // A freshly downloaded 1.2.0 is opened while 1.1.0 runs: it never comes to `runs`.
    new WentBack(h, "moss", "1.2.0");
    expect(start(h, "moss", "1.1.0").back.from).toBeUndefined();
  });
  test("an install of it that came to nothing is told; that it is ready isn't, at each start", () => {
    expect([updateNotice(true, true), updateNotice(false, true), updateNotice(true, false), updateNotice(false, false)]).toEqual(["failed", undefined, "failed", "ready"]);
  });
  test("one app's going back says nothing of the other's", () => {
    const h = home();
    start(h, "moss", "1.2.0");
    expect(start(h, "code", "1.0.0").back.from).toBeUndefined();
  });
  test("while it is behind its engine it says so and installs at the press", async () => {
    const h = home(), notices: (ReleaseNotice | undefined)[] = [];
    start(h, "code", "1.2.0");
    const { back } = start(h, "code", "1.0.0");
    let installs = 0;
    const c = new ReleaseCatchUp({ check: async () => ({ kind: "ready", version: "1.2.0" }), install: () => { installs++; return true; }, heldBack: (v) => back.holds(v) ? back.from : undefined, notice: (n) => notices.push(n), after: () => {}, resetCommand: () => "R", log: () => {} });
    c.start("1.2.0");
    await settle();
    expect(installs).toBe(0);
    expect(notices.at(-1)).toEqual({ kind: "cannot", needs: "1.2.0", way: "back", from: "1.2.0", command: "R" });
    c.press();
    await settle();
    expect(installs).toBe(1);
  });
  test("a press while the app looks again installs as that look ends; until then the button stays", async () => {
    const notices: (ReleaseNotice | undefined)[] = [], waits: (() => void)[] = [];
    let looks = 0, installs = 0, answer: (r: UpdateOutcome) => void = () => {};
    const c = new ReleaseCatchUp({
      check: () => ++looks === 1 ? Promise.resolve({ kind: "ready", version: "1.2.0" }) : new Promise((resolve) => { answer = resolve; }),
      install: () => { installs++; return true; }, heldBack: () => "1.2.0", notice: (n) => notices.push(n), after: (_ms, fn) => { waits.push(fn); }, log: () => {},
    });
    c.press();
    c.start("1.2.0");
    await settle();
    waits.shift()!();
    await settle();
    expect([looks, notices.at(-1)]).toMatchObject([2, { kind: "cannot", way: "back" }]);
    c.press();
    expect(notices.at(-1)).toMatchObject({ kind: "updating", phase: "checking" });
    expect(installs).toBe(0);
    answer({ kind: "ready", version: "1.2.0" });
    await settle();
    expect([installs, notices.at(-1)]).toMatchObject([1, { kind: "updating", phase: "installing" }]);
  });
});

test("a refused bring is asked again, later each time, until the engine takes it; then it says it waits", async () => {
  const timers: { ms: number; fn: () => void; live: boolean }[] = [], notices: (ReleaseNotice | undefined)[] = [];
  let refuse = true, asks = 0;
  const w = new BringWatch({
    bring: async () => { asks++; if (refuse) throw new Error("no room"); return { state: "waiting" }; }, notice: (n) => notices.push(n), log: () => {},
    after: (ms, fn) => { const t = { ms, fn, live: true }; timers.push(t); return () => { t.live = false; }; },
  });
  const live = () => timers.filter((t) => t.live), fire = async () => { const [t] = live(); t!.live = false; t!.fn(); await settle(); };
  await w.start("2.0.0", "/x");
  expect(live().map((t) => t.ms)).toEqual([BRING_AGAIN_MS]);
  for (let i = 0; i < 5; i++) await fire();
  expect([asks, live().map((t) => t.ms)]).toEqual([6, [BRING_AGAIN_MOST_MS]]);
  expect(notices.at(-1)).toMatchObject({ kind: "cannot", needs: "2.0.0" });
  refuse = false;
  await fire();
  expect(notices.at(-1)).toEqual({ kind: "waiting", incoming: "2.0.0", turns: 0, agents: 0 });
  expect(live()).toEqual([]);
  // A new connection, or the app's release in place: an earlier wait is over.
  refuse = true;
  await w.start("2.0.0", "/x");
  w.done();
  expect(live()).toEqual([]);
});

test("a switch that failed is asked again, later each time, where the engine says nothing was stopped; else the person is told what to do", async () => {
  const timers: { ms: number; fn: () => void; live: boolean }[] = [], notices: (ReleaseNotice | undefined)[] = [];
  let asks = 0;
  const w = new BringWatch({
    bring: async () => { asks++; return { state: "waiting" }; }, notice: (n) => notices.push(n), log: () => {}, resetCommand: () => "R",
    after: (ms, fn) => { const t = { ms, fn, live: true }; timers.push(t); return () => { t.live = false; }; },
  });
  const live = () => timers.filter((t) => t.live);
  await w.start("2.0.0", "/x");
  for (const ms of [BRING_AGAIN_MS, 2 * BRING_AGAIN_MS]) {
    w.event({ state: "switching" });
    w.event({ state: "current", nothingStopped: true });
    expect(notices.at(-1)).toEqual({ kind: "cannot", needs: "2.0.0", way: "engine", command: "R" });
    expect(live().map((t) => t.ms)).toEqual([ms]);
    const [t] = live();
    t!.live = false;
    t!.fn();
    await settle();
  }
  expect([asks, notices.at(-1)?.kind]).toEqual([3, "waiting"]);
  // An engine that had stopped something for it, or an older one that doesn't say.
  w.event({ state: "switching" });
  w.event({ state: "current" });
  expect(notices.at(-1)).toEqual({ kind: "cannot", needs: "2.0.0", way: "engine-stuck", command: "R" });
  expect(live()).toEqual([]);
});

describe("an engine that doesn't start", () => {
  function gate(down: () => boolean, unsaved?: { yes: boolean }) {
    const did: string[] = [], ticks = new Map<number, () => void>();
    const g = new InstallGate({
      status: async () => undefined, apply: async () => { did.push("apply"); return undefined; }, exiting: async () => { did.push("exiting"); return false; },
      stopApp: () => {}, daemonGone: async () => true, install: (relaunch) => { did.push(relaunch ? "install, then start" : "install"); return true; }, recover: () => {},
      after: () => {}, every: (ms, fn) => { ticks.set(ms, fn); return () => { ticks.delete(ms); }; }, log: () => {}, engineDown: async () => down(),
      ...(unsaved ? { unsavedHere: () => true, unsavedMayGo: async () => { did.push("asks"); return unsaved.yes; } } : {}),
    });
    const poll = async (ms: number, times: number) => { for (let i = 0; i < times; i++) { ticks.get(ms)?.(); await settle(); } };
    return { g, did, poll };
  }
  test("gets the update that mends it, once it has been gone for a while; a press doesn't wait that long", async () => {
    const alone = gate(() => true);
    await alone.g.downloaded("1.1.0");
    await alone.poll(IDLE_POLL_MS, 8);
    expect(alone.did).toEqual([]);
    await alone.poll(IDLE_POLL_MS, 1);
    expect(alone.did).toEqual(["install, then start"]);
    const pressed = gate(() => true);
    await pressed.g.downloaded("1.1.0");
    await pressed.g.press();
    await pressed.poll(PRESSED_POLL_MS, 4);
    expect(pressed.did).toEqual(["install, then start"]);
  });
  test("with unsaved work in the app a press asks the one question, and by itself it never goes over it", async () => {
    const alone = gate(() => true, { yes: true });
    await alone.g.downloaded("1.1.0");
    await alone.poll(IDLE_POLL_MS, 12);
    expect(alone.did).toEqual([]);
    const no = gate(() => true, { yes: false });
    await no.g.downloaded("1.1.0");
    await no.g.press();
    await no.poll(PRESSED_POLL_MS, 6);
    expect([no.did, no.g.stand.kind]).toEqual([["asks"], "ready"]);
    const yes = gate(() => true, { yes: true });
    await yes.g.downloaded("1.1.0");
    await yes.g.press();
    await yes.poll(PRESSED_POLL_MS, 6);
    expect(yes.did).toEqual(["asks", "install, then start"]);
  });
  test("that comes up while the person thinks about the question is asked again before anything stops for it", async () => {
    let up = false;
    const did: string[] = [], ticks = new Map<number, () => void>();
    const g = new InstallGate({
      status: async () => up ? { idle: false, busy: ["turns:1"] } : undefined, apply: async () => { did.push("apply"); return "now"; }, exiting: async () => true,
      stopApp: () => { did.push("stop"); }, daemonGone: async () => true, install: () => { did.push("install"); return true; }, recover: () => {}, after: () => {}, log: () => {},
      every: (ms, fn) => { ticks.set(ms, fn); return () => { ticks.delete(ms); }; },
      engineDown: async () => !up, unsavedHere: () => true, unsavedMayGo: async () => { up = true; return true; }, unsavedHeldAgain: () => { did.push("held again"); },
    });
    await g.downloaded("1.1.0");
    await g.press();
    for (let i = 0; i < 5; i++) { ticks.get(PRESSED_POLL_MS)?.(); await settle(); }
    expect(did).toEqual(["held again"]);
    expect(g.stand).toEqual({ kind: "waiting", busy: ["turns:1"] });
  });
  test("that crashes at every start and is just alive after the yes: the yes stands, and it isn't asked again", async () => {
    // Up for one look with the app's own count of unsaved work, as a new connection reports it; then gone again.
    let looks = 0, asks = 0;
    const did: string[] = [], ticks = new Map<number, () => void>(), alive = () => asks > 0 && looks === 1;
    const g = new InstallGate({
      status: async () => { if (asks > 0) looks++; return alive() ? { idle: false, busy: ["unsaved:1"] } : undefined; }, apply: async () => { did.push("apply"); return undefined; }, exiting: async () => true,
      stopApp: () => {}, daemonGone: async () => true, install: () => { did.push("install"); return true; }, recover: () => {}, after: () => {}, log: () => {},
      every: (ms, fn) => { ticks.set(ms, fn); return () => { ticks.delete(ms); }; },
      engineDown: async () => !alive(), unsavedHere: () => true, unsavedMayGo: async (saidYes) => { if (!saidYes) asks++; return true; }, unsavedHeldAgain: () => { did.push("held again"); },
    });
    await g.downloaded("1.1.0");
    await g.press();
    for (let i = 0; i < 14; i++) { ticks.get(PRESSED_POLL_MS)?.(); await settle(); }
    expect([asks, did]).toEqual([1, ["install"]]);
  });
  test("one that runs and only doesn't answer is never installed over", async () => {
    const h = gate(() => false);
    await h.g.downloaded("1.1.0");
    await h.g.press();
    await h.poll(PRESSED_POLL_MS, 20);
    expect(h.did).toEqual([]);
    expect(h.g.stand).toEqual({ kind: "waiting", busy: [] });
  });
});

describe("a newer release found while one waits: the older download is gone", () => {
  function gate() {
    const now = { busy: true }, did: string[] = [], ticks = new Map<number, () => void>();
    const g = new InstallGate({
      status: async () => ({ idle: !now.busy, busy: now.busy ? ["turns:1"] : [] }), apply: async () => "now", exiting: async () => true, stopApp: () => {}, daemonGone: async () => true,
      install: () => { did.push(`install ${g.ready}`); return true; }, recover: () => {}, after: () => {}, log: () => {}, away: () => false,
      every: (ms, fn) => { ticks.set(ms, fn); return () => { ticks.delete(ms); }; },
    });
    const poll = async () => { for (const fn of [...ticks.values()]) fn(); await settle(); };
    return { g, now, did, poll };
  }
  test("nothing is offered until the newer one is here, and an old press never installs it", async () => {
    const h = gate();
    await h.g.downloaded("1.1.0");
    h.g.newer("1.1.0");
    expect(h.g.ready).toBe("1.1.0");
    await h.g.press();
    expect(h.g.stand.kind).toBe("waiting");
    h.g.newer("1.2.0");
    expect(h.g.stand.kind).toBe("none");
    h.now.busy = false;
    await h.poll();
    await h.g.press();
    await h.g.downloaded("1.2.0");
    await h.poll();
    expect([h.did, h.g.stand.kind]).toEqual([[], "ready"]);
    await h.g.press();
    expect(h.did).toEqual(["install 1.2.0"]);
  });
  test("its download fails and the person goes back to stable: nothing waits, and a later release is offered, not installed", async () => {
    const h = gate();
    await h.g.downloaded("1.1.0");
    await h.g.press();
    h.g.newer("1.2.0");
    h.g.gone();
    expect(h.g.stand.kind).toBe("none");
    h.now.busy = false;
    await h.g.downloaded("1.3.0");
    await h.poll();
    expect([h.did, h.g.stand.kind]).toEqual([[], "ready"]);
  });
});

describe("the update server", () => {
  test("one that takes the connection and never answers: the check ends, and says it can't be reached", async () => {
    let cancelled = false;
    const executor = verifyingExecutor({ request: (_options: unknown, _token: unknown) => new Promise<string>(() => {}) }, undefined, "", 20);
    const err = await executor.request({ path: "/waifucave/moss/releases.atom" }, { cancel: () => { cancelled = true; } }).then(() => undefined, (e: unknown) => e);
    expect(isOfflineError(err)).toBe(true);
    expect(cancelled).toBe(true);
  });
  test("one that hangs on the signature alone can't be reached either; the update file isn't handed on", async () => {
    const executor = verifyingExecutor({ request: (o: { path?: string | null }, _token: unknown) => o.path!.endsWith(".sig") ? new Promise<string>(() => {}) : Promise.resolve("version: 9.9.9\n") }, undefined, "", 20);
    const got = await executor.request({ path: "/waifucave/moss/releases/download/v9.9.9/latest-mac.yml" }, {}).then((text) => ({ text }), (err: unknown) => ({ err }));
    expect("err" in got && isOfflineError(got.err)).toBe(true);
  });
  test("one that is down, or a download cut short, is the server's fault, not a missing update", () => {
    for (const m of ["Unable to find latest version on GitHub: HttpError: 503 Service Unavailable", "HttpError: 429", "net::ERR_CONNECTION_CLOSED", "net::ERR_CONTENT_LENGTH_MISMATCH"]) expect(isOfflineError(new Error(m))).toBe(true);
    expect(isOfflineError(new Error("HttpError: 404 Not Found"))).toBe(false);
  });
  test("a download that stops moving is given up; one that moves goes on", async () => {
    const stalls = new StallWatch(3);
    let fail: (e: Error) => void = () => {}, cancels = 0;
    const download = new Promise<void>((_, reject) => { fail = reject; });
    const asked = checkAndDownload({ checkForUpdates: async () => ({ isUpdateAvailable: true, updateInfo: { version: "1.1.0" }, downloadPromise: download, cancellationToken: { cancel: () => { cancels++; fail(new Error("cancelled")); } } }) }, stalls);
    await settle();
    for (let i = 0; i < 10; i++) { stalls.tick(); stalls.moved(); }
    expect(cancels).toBe(0);
    for (let i = 0; i < 3; i++) stalls.tick();
    expect(await asked).toEqual({ kind: "offline" });
    expect(cancels).toBe(1);
  });
  test("a full disk is said as one", async () => {
    const r = await checkAndDownload({ checkForUpdates: async () => ({ isUpdateAvailable: true, updateInfo: { version: "1.1.0" }, downloadPromise: Promise.reject(Object.assign(new Error("write"), { code: "ENOSPC" })) }) });
    expect(r).toEqual({ kind: "room" });
  });
});

test("a hello refused before the updater has loaded waits for it, and doesn't say there is no update", async () => {
  let updater: { checkNow(): Promise<UpdateOutcome>; install(): boolean } | undefined;
  const notices: (ReleaseNotice | undefined)[] = [];
  const loads = Bun.sleep(20).then(() => { updater = { checkNow: async () => ({ kind: "ready", version: "1.1.0" }), install: () => true }; });
  const { catchUp } = createRelease({ updater: () => updater, updaterReady: () => loads, bring: async () => ({ state: "waiting" }), changed: (n) => notices.push(n), log: () => {} });
  catchUp.start("1.1.0");
  await Bun.sleep(40);
  expect(notices.map((n) => n?.kind)).toEqual(["updating", "updating"]);
});

test("a copy opened from its disk image, or macOS' read-only copy of a download, can't be replaced", () => {
  const no = () => false, yes = () => true;
  expect(runsFromImage("/Volumes/MOSS 1.0.0/MOSS.app", "darwin", no)).toBe(true);
  expect(runsFromImage("/private/var/folders/x/T/AppTranslocation/1/d/MOSS.app", "darwin", yes)).toBe(true);
  expect(runsFromImage("/Volumes/Work/Applications/MOSS.app", "darwin", yes)).toBe(false);
  expect(runsFromImage("/Applications/MOSS.app", "darwin", no)).toBe(false);
  expect(runsFromImage("/Volumes/x", "linux", no)).toBe(false);
});
