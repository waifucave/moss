// The macOS loop rows' readers on text as `ps -M` and `sample` print it: a main thread's state and CPU, and the heaviest main-thread stack of a call graph.
import { describe, expect, test } from "bun:test";
import { heaviestMainStack, parsePsThreads, psSeconds, topOfStack } from "./loop-probe-mac";

const PS = `USER   PID   TT   %CPU STAT PRI     STIME     UTIME COMMAND
runner 4242 s000    0.4 S    31T   0:00.31   0:01.52 bun daemon.ts
       4242         0.0 U    31T   0:00.00   0:00.00
       4242         0.0 S    46T   0:00.02   0:00.01
`;

const SAMPLE = `Analysis of sampling bun (pid 4242) every 1 millisecond
Call graph:
    1000 Thread_9001   DispatchQueue_1: com.apple.main-thread  (serial)
    + 1000 start  (in dyld) + 6992  [0x19c2a3f54]
    +   1000 main  (in bun) + 100  [0x100a01234]
    +     900 uv_run  (in bun) + 12  [0x100b00000]
    +     ! 880 fsync  (in libsystem_kernel.dylib) + 8  [0x19c2a0000]
    +     ! 20 other  (in bun) + 1  [0x100b00100]
    +     100 kevent  (in libsystem_kernel.dylib) + 8  [0x19c2a1111]
    1000 Thread_9002
    + 1000 __psynch_cvwait  (in libsystem_kernel.dylib) + 8  [0x19c2a2222]

Total number in stack (recursive counted multiple, when >=5):
    1 main

Sort by top of stack, same collapsed (when >= 5):
        fsync  (in libsystem_kernel.dylib)        880
        kevent  (in libsystem_kernel.dylib)        100
        __psynch_cvwait  (in libsystem_kernel.dylib)        1000

Binary Images:
`;

describe("the macOS readers", () => {
  test("ps -M's first row is the main thread: its state letter and CPU seconds", () => {
    const t = parsePsThreads(PS);
    expect(t.length).toBe(3);
    expect(t[0]).toEqual({ state: "S", cpu: 1.83, pcpu: 0.4 });
    expect(t[1]?.state).toBe("U");
  });
  test("a CPU time reads as seconds", () => {
    expect(psSeconds("0:01.52")).toBeCloseTo(1.52);
    expect(psSeconds("75:12.34")).toBeCloseTo(4512.34);
  });
  test("sample's heaviest main-thread stack names the call at its top", () => {
    const top = heaviestMainStack(SAMPLE);
    expect(top?.threads).toBe(2);
    expect(top?.frames.map((f) => f.text.split(" ")[0])).toEqual(["start", "main", "uv_run", "fsync"]);
    expect(top?.frames.at(-1)?.count).toBe(880);
  });
  test("the functions on top of a stack are named with their counts", () => {
    expect(topOfStack(SAMPLE)).toEqual(["880 fsync (in libsystem_kernel.dylib)", "100 kevent (in libsystem_kernel.dylib)", "1000 __psynch_cvwait (in libsystem_kernel.dylib)"]);
  });
  test("no call graph, no stack", () => {
    expect(heaviestMainStack("sample cannot examine process")).toBeUndefined();
  });
});
