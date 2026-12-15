import { expect, test } from "bun:test";
import { parsePs, parseStat, procState, stateLine, type ProcSample } from "./proc-state";

test("a stat line: the state and utime + stime, counted after the name's last parenthesis", () => {
  // pid (comm) state ppid pgrp session tty tpgid flags minflt cminflt majflt cmajflt utime stime ...
  const line = "4242 (bun (moss) x) R 1 4242 4242 0 -1 4194560 100 0 0 0 150 47 0 0 20 0 9 0 1000 0 0";
  expect(parseStat(line, 100)).toEqual({ state: "R", cpu: 1.97 });
  expect(parseStat("no name here", 100)).toBeUndefined();
  expect(parseStat("1 (x) S 1", 100)).toBeUndefined();
});

test("ps's state and time, macOS's and procps's forms", () => {
  expect(parsePs("S      0:01.23")).toEqual({ state: "S", cpu: 1.23 });
  expect(parsePs("R+   1:02:03.50")).toEqual({ state: "R+", cpu: 3723.5 });
  expect(parsePs("S 00:00:07")).toEqual({ state: "S", cpu: 7 });
  expect(parsePs("Ss 2-01:00:00")).toEqual({ state: "Ss", cpu: 2 * 86_400 + 3600 });
  expect(parsePs("")).toBeUndefined();
});

test("the line: synchronous work, a blocked wait, and macOS's form", () => {
  const a: ProcSample = { state: "R", cpu: 10, processCpu: 12, wchan: "0" };
  const b: ProcSample = { state: "R", cpu: 10.97, processCpu: 13.2, wchan: "0" };
  expect(stateLine(a, b, 1_000)).toBe("state R, 0.97 s CPU in 1.0 s (the whole process 1.20 s), waits in no kernel call");
  expect(stateLine({ state: "S", cpu: 3, processCpu: 3, wchan: "do_wait" }, { state: "S", cpu: 3, processCpu: 3, wchan: "do_wait" }, 1_000)).toBe(
    "state S, 0.00 s CPU in 1.0 s (the whole process 0.00 s), waits in do_wait");
  expect(stateLine({ state: "S", cpu: 1.2 }, { state: "S", cpu: 1.25 }, 1_000)).toBe("state S, 0.05 s CPU in 1.0 s");
});

test("two samples 1 s apart; a process gone between them says so; Windows reads nothing", async () => {
  const seq: (ProcSample | string)[] = [{ state: "S", cpu: 5, wchan: "futex_wait_queue" }, { state: "S", cpu: 5.01, wchan: "futex_wait_queue" }];
  let slept = 0;
  const line = await procState(7, { platform: "linux", sample: () => seq.shift()!, sleep: async (ms) => { slept = ms; } });
  expect(line).toBe("state S, 0.01 s CPU in 1.0 s, waits in futex_wait_queue");
  expect(slept).toBe(1_000);
  const gone = [{ state: "R", cpu: 1 }, "the process is gone"];
  expect(await procState(7, { platform: "linux", sample: () => gone.shift()!, sleep: async () => {} })).toBe("state R, then the process is gone");
  expect(await procState(7, { platform: "linux", sample: () => "the process is gone", sleep: async () => {} })).toBe("the process is gone");
  expect(await procState(7, { platform: "win32" })).toBeUndefined();
});

test("this process read for real (Linux or macOS): a state and a CPU time", async () => {
  if (process.platform === "win32") return;
  const line = await procState(process.pid, { ms: 100 });
  expect(line).toMatch(/^state \S+, \d+\.\d\d s CPU in 0\.1 s/);
});
