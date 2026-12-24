// The GPU guard's flag logic: pure, no Electron, no window.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { watchDrawing, GPU_CLEAN_STARTS_TO_CLEAR, GPU_FLAG_MAX_CHARS, nodeGpuFiles, GPU_CRASHES_TO_FLAG, GpuCrashCount, flagText, installGpuGuard, isGpuCrash, startDecision } from "../src/gpu-guard";

describe("startDecision", () => {
  test("no file: acceleration stays on and nothing is written", () => {
    expect(startDecision(undefined, "1.0.0")).toEqual({ disable: false, write: undefined, log: undefined });
  });
  test("a flag of this version: software, the start counted, one line", () => {
    const d = startDecision(flagText("1.0.0"), "1.0.0");
    expect(d.disable).toBe(true);
    expect(JSON.parse(d.write as string)).toEqual({ version: "1.0.0", starts: 1 });
    expect(d.log).toContain("drawing in software");
  });
  test("it clears itself after the clean starts: the next one tries acceleration and removes the file", () => {
    let text: string | undefined = flagText("1.0.0");
    let softwareStarts = 0;
    for (let i = 0; i < 20; i++) {
      const d = startDecision(text, "1.0.0");
      if (!d.disable) { expect(d.write).toBeNull(); break; }
      softwareStarts++;
      text = d.write as string;
    }
    expect(softwareStarts).toBe(GPU_CLEAN_STARTS_TO_CLEAR);
  });
  test("a changed version clears it at once (a fixed driver or a newer Chromium gets its acceleration back)", () => {
    const d = startDecision(flagText("1.0.0"), "1.1.0");
    expect(d.disable).toBe(false);
    expect(d.write).toBeNull();
    expect(d.log).toContain("version changed");
  });
  test("an unreadable or malformed file is no flag and is removed", () => {
    for (const bad of ["", "not json", "null", "[]", '{"version":1,"starts":0}', '{"version":"1","starts":-1}', '{"version":"1","starts":1.5}']) {
      expect(startDecision(bad, "1")).toEqual({ disable: false, write: null, log: undefined });
    }
  });
});

describe("GpuCrashCount", () => {
  test("it flags on the second unexpected GPU exit of a run, once", () => {
    const c = new GpuCrashCount();
    expect(c.note({ type: "GPU", reason: "crashed", exitCode: -2147483645 })).toBe(false);
    expect(c.note({ type: "GPU", reason: "abnormal-exit", exitCode: 1 })).toBe(GPU_CRASHES_TO_FLAG === 2);
    expect(c.note({ type: "GPU", reason: "crashed" })).toBe(false);
    expect(c.crashes).toBe(3);
  });
  test("a clean exit, a kill and another kind of child are not GPU crashes", () => {
    const c = new GpuCrashCount();
    for (const d of [{ type: "GPU", reason: "clean-exit" }, { type: "GPU", reason: "killed" }, { type: "Utility", reason: "crashed" }, { type: "Tab", reason: "crashed" }]) {
      expect(isGpuCrash(d)).toBe(false);
      expect(c.note(d)).toBe(false);
    }
    expect(c.crashes).toBe(0);
  });
});

test("watchDrawing: a window put together without graphics is told once, and again when graphics are back; nothing is said before Chromium knows", () => {
  let status: { gpu_compositing?: string } = { gpu_compositing: "disabled_software" }, update = () => {};
  const told: boolean[] = [];
  const plain = watchDrawing({ getGPUFeatureStatus: () => status, on: (_e, l) => { update = l; } }, (p) => told.push(p));
  expect(plain()).toBe(false);
  update(); update();
  expect([plain(), told]).toEqual([true, [true]]);
  status = { gpu_compositing: "enabled" };
  update();
  expect([plain(), told]).toEqual([false, [true, false]]);
  for (const [said, is] of [["unavailable_off", true], ["enabled_on", false], [undefined, false]] as const) {
    status = said === undefined ? {} : { gpu_compositing: said };
    update();
    expect([said, plain()]).toEqual([said, is]);
  }
});

describe("installGpuGuard", () => {
  const make = (initial?: string, version = "1.0.0") => {
    const files = new Map<string, string>(initial === undefined ? [] : [["/data/gpu-guard.json", initial]]);
    const lines: string[] = [];
    let disabled = 0;
    let listener: ((e: unknown, d: { type: string; reason?: string }) => void) | undefined;
    const app = { getPath: () => "/data", getVersion: () => version, disableHardwareAcceleration: () => { disabled++; }, on: (_ev: "child-process-gone", l: typeof listener) => { listener = l; } };
    const io = { read: (p: string) => files.get(p), write: (p: string, t: string | null) => { if (t === null) files.delete(p); else files.set(p, t); }, join: (d: string, n: string) => `${d}/${n}` };
    return { app: app as never, io, files, lines, disabled: () => disabled, crash: (d: { type: string; reason?: string }) => listener?.({}, d), log: (l: string) => lines.push(l) };
  };
  test("two GPU crashes in a run write the flag; the next start disables acceleration before ready", () => {
    const a = make();
    installGpuGuard(a.app, a.io, a.log);
    expect(a.disabled()).toBe(0);
    a.crash({ type: "GPU", reason: "crashed" });
    expect(a.files.size).toBe(0);
    a.crash({ type: "GPU", reason: "crashed" });
    expect(a.files.get("/data/gpu-guard.json")).toBe(flagText("1.0.0"));
    const b = make(a.files.get("/data/gpu-guard.json"));
    installGpuGuard(b.app, b.io, b.log).ownStart();
    expect(b.disabled()).toBe(1);
    expect(b.lines.length).toBe(1);
  });
  test("GPU processes that end with the app at a logout flag nothing", () => {
    const a = make();
    const guard = installGpuGuard(a.app, a.io, a.log);
    a.crash({ type: "GPU", reason: "crashed" });
    guard.leaves();
    for (let i = 0; i < 4; i++) a.crash({ type: "GPU", reason: "launch-failed" });
    expect(a.files.size).toBe(0);
    expect(a.lines).toEqual([]);
  });
  /** Two starters of helpers, 31 and 32; `ended` holds those that have ended, `short` one that ended before the app's own start. */
  const starters = (o: { ended?: number[]; short?: number } = {}) => {
    const did: string[] = [];
    let looks = 0;
    return { did, seam: {
      running: () => [31, 32, ...(o.short !== undefined && looks++ === 0 ? [o.short] : [])],
      endSoon(pids: readonly number[]) { return pids.some((p) => (o.ended ?? []).includes(p) || p === o.short); },
      end: () => did.push("end"),
    } };
  };
  test("a GPU process that can't start because its starter ended is the system ending the app: it says its word and ends at the first try, nothing flagged", () => {
    const a = make(), s = starters({ ended: [32] });
    const guard = installGpuGuard(a.app, a.io, a.log, s.seam);
    guard.ownStart();
    guard.beforeSystemEnd(() => { s.did.push("word"); });
    for (let i = 0; i < 3; i++) a.crash({ type: "GPU", reason: "launch-failed" });
    expect(s.did).toEqual(["word", "end"]);
    expect(a.files.size).toBe(0);
  });
  test("it ends too when its word fails, or before it has one", () => {
    for (const say of [undefined, () => { throw new Error("no"); }]) {
      const a = make(), s = starters({ ended: [31] });
      const guard = installGpuGuard(a.app, a.io, a.log, s.seam);
      if (say) guard.beforeSystemEnd(say);
      a.crash({ type: "GPU", reason: "launch-failed" });
      expect(s.did).toEqual(["end"]);
    }
  });
  test("a GPU that doesn't work while its starter runs is counted and flagged as ever, and the app goes on", () => {
    for (const reason of ["launch-failed", "crashed"]) {
      const a = make(), s = starters({ short: 33 });
      const guard = installGpuGuard(a.app, a.io, a.log, s.seam);
      guard.ownStart(); // 33 was gone by then: no starter
      for (let i = 0; i < 2; i++) a.crash({ type: "GPU", reason });
      expect(s.did).toEqual([]);
      expect(a.files.get("/data/gpu-guard.json")).toBe(flagText("1.0.0"));
    }
  });
  test("an app whose data folder can't be read runs as before", () => {
    const a = make();
    (a.app as { getPath: () => string }).getPath = () => { throw new Error("no path"); };
    installGpuGuard(a.app, a.io, a.log);
    expect(a.disabled()).toBe(0);
  });
});

describe("size and the second instance", () => {
  test("a flag file longer than the bound is no flag, and is removed", () => {
    expect(startDecision("x".repeat(GPU_FLAG_MAX_CHARS + 1), "1")).toEqual({ disable: false, write: null, log: undefined });
  });
  test("nodeGpuFiles reads at most one byte past the bound", () => {
    const dir = mkdtempSync(join(tmpdir(), "gpu-guard-"));
    try {
      const f = join(dir, "big");
      writeFileSync(f, "y".repeat(1_000_000));
      expect(nodeGpuFiles.read(f)!.length).toBe(GPU_FLAG_MAX_CHARS + 1);
      expect(nodeGpuFiles.read(join(dir, "none"))).toBeUndefined();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test("nothing is written or counted until ownStart: a second instance that quits on the lock is no software start", () => {
    const files = new Map<string, string>([["/data/gpu-guard.json", flagText("1.0.0")]]);
    const lines: string[] = [];
    let disabled = 0;
    const app = { getPath: () => "/data", getVersion: () => "1.0.0", disableHardwareAcceleration: () => { disabled++; }, on: () => {} };
    const io = { read: (p: string) => files.get(p), write: (p: string, t: string | null) => { if (t === null) files.delete(p); else files.set(p, t); }, join: (d: string, n: string) => `${d}/${n}` };
    const quitting = installGpuGuard(app as never, io, (l) => lines.push(l));
    expect(files.get("/data/gpu-guard.json")).toBe(flagText("1.0.0"));
    expect(lines).toEqual([]);
    void quitting;
    const real = installGpuGuard(app as never, io, (l) => lines.push(l));
    real.ownStart();
    real.ownStart();
    expect(JSON.parse(files.get("/data/gpu-guard.json")!).starts).toBe(1);
    expect(lines.length).toBe(1);
    expect(disabled).toBe(2);
  });
});
