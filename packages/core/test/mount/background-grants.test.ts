// A background job's write grants (src/mount/writes.ts, lane MR2): a command whose result names background task(s) it
// left running keeps its grants past its PostToolUse until the last of those tasks ends (the driver's `tasksNow`),
// renewed with `tree.renew` before the holder's cap while the task is in the live set; a failed renewal is said once
// at the expiry; the session's end drops them. Also the holder's reason for a refused grant, and (macOS) why a
// sandbox-refused write under a live folder had no grant asked.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import type { PlaceState } from "../../src/mount/manager";
import { ContractError } from "../../src/contracts/common";
import { macCommandSandboxFor } from "../../src/mount/command-sandbox";
import {
  backgroundTaskIds, MountWrites, RENEW_BEFORE_MS, RENEW_BUSY_RETRY_MS, type MountWritesDeps, type Timers,
} from "../../src/mount/writes";

const CAP = 15 * 60_000;
const T1 = "11111111-2222-4333-8444-555555555555";
const T2 = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const signal = new AbortController().signal;
const cmd = "(sleep 8; echo hi > home/Beta/project/x) &";
const S = "b_luna";

/** Lets the promises a timer started run out (a renewal's call and its answer). */
const settle = () => new Promise<void>((r) => setTimeout(r, 0));

/** A clock and timers moved by hand. */
function clock() {
  let now = 1_000_000;
  let seq = 0;
  const due = new Map<number, { at: number; fn: () => void }>();
  const timers: Timers = {
    set: (fn, ms) => { const id = ++seq; due.set(id, { at: now + ms, fn }); return id; },
    clear: (h) => { due.delete(h as number); },
  };
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const next = [...due.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (next === undefined) break;
      due.delete(next[0]);
      now = next[1].at;
      next[1].fn();
      await settle();
    }
    now = end;
    await settle();
  };
  return { now: () => now, timers, advance, get pending() { return due.size; } };
}

function make(o: { renew?: MountWritesDeps["renew"]; refuse?: ContractError; folders?: string[] } = {}) {
  const c = clock();
  const ungranted: string[] = [];
  const renewed: string[] = [];
  const told: string[] = [];
  let n = 0;
  const d: MountWritesDeps = {
    os: "macos", on: () => true, folders: () => o.folders ?? ["Beta"], isFolder: async (_s, p) => p === "home/Beta/project",
    grant: async (_s, _c, folders) => {
      if (o.refuse !== undefined) throw o.refuse;
      return { grants: folders.map((folder) => ({ grant: `mg_${++n}`, folder, expiresAt: c.now() + CAP })) };
    },
    ungrant: async (_c, g) => { ungranted.push(g); },
    renew: o.renew ?? (async (_s, _c, g) => { renewed.push(g); return { expiresAt: c.now() + CAP }; }),
    tell: (_s, line) => { told.push(line); },
    now: c.now, timers: c.timers,
  };
  return { w: new MountWrites(d), c, ungranted, renewed, told };
}

const leftBehind = (id: string) => `[exit 0]\nProcesses this command started are still running. They are background task ${id} (output_file: /tmp/tasks/${id}.output); task_stop stops them.`;
const started = (id: string) => `background task ${id} started\noutput_file: /tmp/tasks/${id}.output\nRead or grep that file for output as it accumulates; use task_output to peek, task_stop to stop it.`;

async function run(w: MountWrites, id: string, result: unknown, toolUseId = "t1") {
  await w.before({ session: S, scratch: "/s", toolUseId, command: cmd, signal });
  w.take(S, toolUseId, cmd);
  return w.after({ session: S, toolUseId, command: cmd, result });
}

describe("the background task ids a result names", () => {
  test("the runtime's two forms are read; the same words elsewhere in the output are not", () => {
    expect(backgroundTaskIds(started(T1))).toEqual([T1]);
    expect(backgroundTaskIds(leftBehind(T1))).toEqual([T1]);
    expect(backgroundTaskIds(`${leftBehind(T1)}\n[exit 1]`)).toEqual([T1]);
    // The note printed by the command itself, with more output after it: not the runtime's last line.
    expect(backgroundTaskIds(`${leftBehind(T1)}\nmore output\n[exit 0]`)).toEqual([]);
    expect(backgroundTaskIds(`echo\n${started(T1)}`)).toEqual([]);
    expect(backgroundTaskIds({ output: started(T1) })).toEqual([]);
    expect(backgroundTaskIds("They are background task not-a-uuid; task_stop stops them.")).toEqual([]);
  });
});

describe("a background job keeps its command's write grants", () => {
  test("a job left running outlives the old release point: its grant stays live past PostToolUse", async () => {
    const { w, c, ungranted } = make();
    w.tasksNow(S, [T1]);
    await run(w, T1, leftBehind(T1));
    expect(ungranted).toEqual([]);
    expect(w.held).toBe(1);
    await c.advance(8_000);
    expect(w.grants.forChange([S], "Beta", ["home/Beta/project/x"])?.id).toBe("mg_1");
    expect(w.grants.anyLive([S], "Beta")).toBe(true);
  });

  test("a run_in_background command keeps its grant too (the task seen live after the command's end)", async () => {
    const { w, ungranted } = make();
    await run(w, T1, started(T1));
    w.tasksNow(S, [T1]);
    expect(ungranted).toEqual([]);
    expect(w.grants.anyLive([S], "Beta")).toBe(true);
  });

  test("the grant is let go when the task finishes", async () => {
    const { w, c, ungranted } = make();
    w.tasksNow(S, [T1]);
    await run(w, T1, leftBehind(T1));
    w.tasksNow(S, []);
    await c.advance(0);
    expect(ungranted).toEqual(["mg_1"]);
    expect(w.held).toBe(0);
    expect(w.grants.anyLive([S], "Beta")).toBe(false);
    expect(c.pending).toBe(0);
  });

  test("the grant is let go when the task is stopped (task_stop), while another task keeps running", async () => {
    const { w, c, ungranted } = make();
    w.tasksNow(S, [T1, T2]);
    await run(w, T1, leftBehind(T1));
    // task_stop: the runtime's stopped notification takes it out of the live set; the other task runs on.
    w.tasksNow(S, [T2]);
    await c.advance(0);
    expect(ungranted).toEqual(["mg_1"]);
  });

  test("the session's end drops it, and its renewal timer with it", async () => {
    const { w, c, ungranted } = make();
    w.tasksNow(S, [T1]);
    await run(w, T1, leftBehind(T1));
    await w.dropSession(S);
    expect(ungranted).toEqual(["mg_1"]);
    expect(w.held).toBe(0);
    expect(c.pending).toBe(0);
  });

  test("a task that ended before the command's end was heard: let go at once", async () => {
    const { w, ungranted } = make();
    w.tasksNow(S, [T1]);
    w.tasksNow(S, []);
    await run(w, T1, leftBehind(T1));
    expect(ungranted).toEqual(["mg_1"]);
    expect(w.held).toBe(0);
  });

  test("a result that prints a task line for an id that is not live: no renewal, let go", async () => {
    const { w, c, ungranted, renewed } = make();
    w.tasksNow(S, [T2]);
    await run(w, T1, leftBehind(T1));
    // The first report after the command doesn't have it: let go then.
    w.tasksNow(S, [T2]);
    await c.advance(0);
    expect(ungranted).toEqual(["mg_1"]);
    // And with no report at all, the renewal's time lets it go instead of renewing it.
    const b = make();
    await run(b.w, T1, leftBehind(T1));
    await b.c.advance(CAP);
    expect(b.renewed).toEqual([]);
    expect(b.ungranted).toEqual(["mg_1"]);
    expect(renewed).toEqual([]);
  });

  test("an ordinary command (no background task) lets go at PostToolUse as before", async () => {
    const { w, ungranted } = make();
    await run(w, T1, "[exit 0]");
    expect(ungranted).toEqual(["mg_1"]);
    expect(w.held).toBe(0);
  });
});

describe("renewal before the holder's cap", () => {
  test("renewed before the cap while the task runs, the engine's own expiry moved with it; never once it ended", async () => {
    const { w, c, renewed, ungranted } = make();
    w.tasksNow(S, [T1]);
    await run(w, T1, leftBehind(T1));
    await c.advance(CAP - RENEW_BEFORE_MS);
    expect(renewed).toEqual(["mg_1"]);
    // Past the first cap the grant still covers the job's writes.
    await c.advance(RENEW_BEFORE_MS + 60_000);
    expect(w.grants.forChange([S], "Beta", ["home/Beta/project/x"])?.id).toBe("mg_1");
    await c.advance(CAP);
    expect(renewed.length).toBeGreaterThanOrEqual(2);
    w.tasksNow(S, []);
    await c.advance(0);
    const after = renewed.length;
    await c.advance(2 * CAP);
    expect(renewed.length).toBe(after);
    expect(ungranted).toEqual(["mg_1"]);
  });

  test("an older holder (it serves no tree.renew): one sentence at the cap, never asked again", async () => {
    let asked = 0;
    const { w, c, told } = make({ renew: async () => { asked++; throw new ContractError("not_found", "Beta serves no `tree.renew`"); } });
    w.tasksNow(S, [T1]);
    await run(w, T1, leftBehind(T1));
    await c.advance(CAP - RENEW_BEFORE_MS);
    expect(asked).toBe(1);
    expect(told).toEqual([]);
    await c.advance(RENEW_BEFORE_MS);
    expect(told).toEqual([`Beta's write access to home/Beta/project for background task ${T1} ended after 15 min; Beta runs an older MOSS that can't extend it.`]);
    await c.advance(3 * CAP);
    expect(asked).toBe(1);
    expect(told.length).toBe(1);
  });

  test("a holder that refuses the renewal: its own sentence (told apart by the code, not the text)", async () => {
    const { w, c, told } = make({ renew: async () => { throw new ContractError("refused", "Beta serves no `tree.renew`"); } });
    w.tasksNow(S, [T1]);
    await run(w, T1, leftBehind(T1));
    await c.advance(CAP);
    expect(told).toEqual([`Beta's write access to home/Beta/project for background task ${T1} ended after 15 min; Beta didn't extend it (its level or the link to it changed since).`]);
  });

  test("a holder out of reach: its sentence; one still starting (busy) is asked again soon", async () => {
    const off = make({ renew: async () => { throw new ContractError("computer_offline", "Beta is offline"); } });
    off.w.tasksNow(S, [T1]);
    await run(off.w, T1, leftBehind(T1));
    await off.c.advance(CAP);
    expect(off.told).toEqual([`Beta's write access to home/Beta/project for background task ${T1} ended after 15 min; Beta couldn't be reached to extend it.`]);
    let tries = 0;
    let at = () => 0;
    const busy = make({ renew: async () => { if (++tries === 1) throw new ContractError("busy", "starting"); return { expiresAt: at() + CAP }; } });
    at = busy.c.now;
    busy.w.tasksNow(S, [T1]);
    await run(busy.w, T1, leftBehind(T1));
    await busy.c.advance(CAP - RENEW_BEFORE_MS + RENEW_BUSY_RETRY_MS);
    expect(tries).toBe(2);
    expect(busy.told).toEqual([]);
  });

  test("a task that ended before its failed grant's expiry: nothing said", async () => {
    const { w, c, told } = make({ renew: async () => { throw new ContractError("not_found", "x"); } });
    w.tasksNow(S, [T1]);
    await run(w, T1, leftBehind(T1));
    await c.advance(CAP - RENEW_BEFORE_MS);
    w.tasksNow(S, []);
    await c.advance(CAP);
    expect(told).toEqual([]);
  });
});

describe("what goes with the command's result", () => {
  test("tree.grant refused: the holder's reason in one sentence, whether or not a write reached the mount", async () => {
    const why = "Beta's reviewer couldn't judge this command, so it ran without access to /Users/b/project; at an asking level Beta would ask the person";
    const { w } = make({ refuse: new ContractError("refused", why, { reason: "not_granted" }) });
    const note = await run(w, T1, "touch: home/Beta/project/x: Operation not permitted\n[exit 1]");
    expect(note).toBe(`Beta gave this command no write access to home/Beta/project: ${why}.`);
  });

  test("a read-only command's no (read_only) says nothing", async () => {
    const { w } = make({ refuse: new ContractError("refused", "a read-only command needs no write grant", { reason: "read_only" }) });
    expect(await run(w, T1, "[exit 0]")).toBeUndefined();
  });

  test("no grant asked and the sandbox refused a write under home/Beta/: why, and how", async () => {
    const { w } = make();
    // The folder only behind a variable: nothing named, nothing asked.
    const command = 'touch "$OUT/x"';
    await w.before({ session: S, scratch: "/s", toolUseId: "t9", command, signal });
    const result = "touch: x: Operation not permitted\n[exit 1]\n<sandbox_violations>\ntouch(4242) deny(1) file-write-create /private/var/s/home/Beta/project/x\n</sandbox_violations>";
    const note = await w.after({ session: S, toolUseId: "t9", command, result });
    expect(note).toBe("The sandbox refused a write to home/Beta/project/x: this command didn't name home/Beta/project as a word of its own, so no write access on Beta was asked for; name the folder as an argument (home/Beta/project/…, not behind a variable), or use Write.");
  });

  test("a grant was asked: no such sentence; a refusal elsewhere: none either", async () => {
    const { w } = make();
    const result = "<sandbox_violations>\ntouch(1) deny(1) file-write-create /private/var/s/home/Beta/project/x\n</sandbox_violations>";
    expect(await run(w, T1, result)).toBeUndefined();
    const b = make();
    await b.w.before({ session: S, scratch: "/s", toolUseId: "t2", command: "touch /etc/x", signal });
    expect(await b.w.after({ session: S, toolUseId: "t2", command: "touch /etc/x", result: "<sandbox_violations>\ntouch(1) deny(1) file-write-create /etc/x\n</sandbox_violations>" })).toBeUndefined();
  });
});

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A session's scratch with Beta's live point, its settings, and its macOS answer over `w`'s grants. */
function macPlace(w: MountWrites) {
  const moss = join(realpathSync(mkdtempSync(join(tmpdir(), "bg-grants-"))), ".moss");
  dirs.push(join(moss, ".."));
  const scratch = join(moss, "scratch", "luna");
  const point = join(scratch, "home", "Beta");
  mkdirSync(point, { recursive: true });
  const base = { enabled: true, filesystem: { allowWrite: [scratch], denyWrite: [`${join(moss, "scratch")}/*/home`, `${join(moss, "scratch")}/_/*/home`], denyRead: [] } } as SandboxSettingsConfig;
  const lock: string[] = [];
  const state = new Map<string, PlaceState>([["Beta", { kind: "live", point }]]);
  const m = macCommandSandboxFor({
    mounts: { state: () => state, holdWritable: () => { lock.push("open"); return () => lock.push("close"); }, tell: () => {} },
    writes: { take: (x, id, k) => w.take(x, id, k), whenReleased: (x, id, k, fn) => w.whenReleased(x, id, k, fn) },
  }, { id: S, scratch }, () => structuredClone(base));
  return { scratch, lock, m };
}

describe("the macOS write lock follows the grants", () => {
  test("held past the spawn's end while the background job keeps the grants; closed when the job ends", async () => {
    const { w, c } = make();
    const p = macPlace(w);
    w.tasksNow(S, [T1]);
    await w.before({ session: S, scratch: p.scratch, toolUseId: "t1", command: cmd, signal });
    const answer = await p.m.sandboxFor({ toolUseId: "t1", command: cmd, cwd: p.scratch, background: false, attempt: 0 });
    expect(p.lock).toEqual(["open"]);
    // The shell exits (the spawn's end) before the command's PostToolUse: still open.
    p.m.ended(answer);
    await w.after({ session: S, toolUseId: "t1", command: cmd, result: leftBehind(T1) });
    expect(p.lock).toEqual(["open"]);
    w.tasksNow(S, []);
    await c.advance(0);
    expect(p.lock).toEqual(["open", "close"]);
  });

  test("an ordinary command's lock closes with its grants, whichever of the spawn's end and PostToolUse comes first", async () => {
    for (const order of ["ended-first", "after-first"] as const) {
      const { w } = make();
      const p = macPlace(w);
      await w.before({ session: S, scratch: p.scratch, toolUseId: "t1", command: cmd, signal });
      const answer = await p.m.sandboxFor({ toolUseId: "t1", command: cmd, cwd: p.scratch, background: false, attempt: 0 });
      if (order === "ended-first") p.m.ended(answer);
      expect([order, p.lock]).toEqual([order, ["open"]]);
      await w.after({ session: S, toolUseId: "t1", command: cmd, result: "[exit 0]" });
      if (order === "after-first") p.m.ended(answer);
      expect([order, p.lock]).toEqual([order, ["open", "close"]]);
    }
  });

  test("the session's end closes a lock a background job still held", async () => {
    const { w } = make();
    const p = macPlace(w);
    w.tasksNow(S, [T1]);
    await w.before({ session: S, scratch: p.scratch, toolUseId: "t1", command: cmd, signal });
    const answer = await p.m.sandboxFor({ toolUseId: "t1", command: cmd, cwd: p.scratch, background: true, attempt: 0 });
    await w.after({ session: S, toolUseId: "t1", command: cmd, result: started(T1) });
    p.m.ended(answer);
    await w.dropSession(S);
    expect(p.lock).toEqual(["open", "close"]);
  });
});

// Lane MR4: a Windows background job is the core's own (`fence/win-shell-tools.ts`), not a runtime task: its start and its
// own end are told (`jobStarted`, `jobEnded`), and the command's grants stay live while it lives.
describe("a Windows background job keeps its command's write grants", () => {
  const winResult = (id: string) => `Command running in the background with ID: ${id}. Its output is being written to C:/m/${id}.log (read it with Read). You will be told when it ends; TaskStop with this id stops it.`;
  const J1 = "win_bg_0e50b41b";
  const J2 = "win_bg_1a2b3c4d";
  /** The call as the driver and the shell tool run it: grants settled, the job told, its spawn takes them, then PostToolUse. */
  async function runWin(w: MountWrites, id: string | undefined, o: { endBeforeAfter?: boolean; toolUseId?: string } = {}) {
    const toolUseId = o.toolUseId ?? "t1";
    await w.before({ session: S, scratch: "/s", toolUseId, command: cmd, signal });
    if (id !== undefined) w.jobStarted(S, id, cmd);
    expect(w.takeFor(S, cmd)).toBeDefined();
    if (id !== undefined && o.endBeforeAfter === true) await w.jobEnded(S, id);
    return w.after({ session: S, toolUseId, command: cmd, result: id === undefined ? "ok" : winResult(id) });
  }

  test("held after the call returns while the job runs", async () => {
    const { w, ungranted } = make();
    await runWin(w, J1);
    expect(ungranted).toEqual([]);
    expect(w.held).toBe(1);
    expect(w.grants.forChange([S], "Beta", ["home/Beta/project/x"])?.id).toBe("mg_1");
    // The runtime's own task reports say nothing of a job of the core's: they never let it go.
    w.tasksNow(S, []);
    w.tasksNow(S, [T1]);
    expect(ungranted).toEqual([]);
    expect(w.grants.anyLive([S], "Beta")).toBe(true);
  });

  test("let go at the job's end (exit, TaskStop, an abort or the fence growing all end the job the same way)", async () => {
    const { w, c, ungranted } = make();
    await runWin(w, J1);
    await w.jobEnded(S, J1);
    expect(ungranted).toEqual(["mg_1"]);
    expect(w.held).toBe(0);
    expect(w.grants.anyLive([S], "Beta")).toBe(false);
    expect(c.pending).toBe(0);
  });

  test("another job of the same command keeps them until the last one ends", async () => {
    const { w, ungranted } = make();
    await w.before({ session: S, scratch: "/s", toolUseId: "t1", command: cmd, signal });
    w.jobStarted(S, J1, cmd);
    w.jobStarted(S, J2, cmd);
    w.takeFor(S, cmd);
    await w.after({ session: S, toolUseId: "t1", command: cmd, result: winResult(J1) });
    await w.jobEnded(S, J1);
    expect(ungranted).toEqual([]);
    await w.jobEnded(S, J2);
    expect(ungranted).toEqual(["mg_1"]);
  });

  test("let go at the session's end, its renewal timer with it", async () => {
    const { w, c, ungranted } = make();
    await runWin(w, J1);
    await w.dropSession(S);
    expect(ungranted).toEqual(["mg_1"]);
    expect(w.held).toBe(0);
    expect(c.pending).toBe(0);
    // The job's own end afterwards finds nothing.
    await w.jobEnded(S, J1);
    expect(ungranted).toEqual(["mg_1"]);
  });

  test("renewed while it runs past the holder's cap; never once it ended", async () => {
    const { w, c, renewed, ungranted } = make();
    await runWin(w, J1);
    await c.advance(CAP - RENEW_BEFORE_MS);
    expect(renewed).toEqual(["mg_1"]);
    await c.advance(RENEW_BEFORE_MS + 60_000);
    expect(w.grants.forChange([S], "Beta", ["home/Beta/project/x"])?.id).toBe("mg_1");
    await c.advance(2 * CAP);
    expect(renewed.length).toBeGreaterThanOrEqual(3);
    expect(ungranted).toEqual([]);
    await w.jobEnded(S, J1);
    const n = renewed.length;
    await c.advance(2 * CAP);
    expect(renewed.length).toBe(n);
    expect(ungranted).toEqual(["mg_1"]);
  });

  test("a job that ended before the call's end was heard: let go at the call's end", async () => {
    const { w, ungranted } = make();
    await runWin(w, J1, { endBeforeAfter: true });
    expect(ungranted).toEqual(["mg_1"]);
    expect(w.held).toBe(0);
  });

  test("a foreground Windows command lets go at its end, as before", async () => {
    const { w, ungranted } = make();
    await runWin(w, undefined);
    expect(ungranted).toEqual(["mg_1"]);
    expect(w.held).toBe(0);
  });

  test("a job whose command has no grants holds nothing; a job's end for another session does nothing", async () => {
    const { w, ungranted } = make({ refuse: new ContractError("refused", "no") });
    await w.before({ session: S, scratch: "/s", toolUseId: "t1", command: cmd, signal });
    w.jobStarted(S, J1, cmd);
    await w.after({ session: S, toolUseId: "t1", command: cmd, result: winResult(J1) });
    expect(w.held).toBe(0);
    const b = make();
    await runWin(b.w, J1);
    await b.w.jobEnded("someone_else", J1);
    expect(b.ungranted).toEqual([]);
    expect(b.w.held).toBe(1);
    expect(ungranted).toEqual([]);
  });
});
