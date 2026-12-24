// What MOSS's processes on one Windows computer tell each other during a Repair: the gate between a press and its elevated step (any system, on
// stand-in marks), and the real marks between two processes (Windows).
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { elevatedGate, waitAtGate, windowsMarks, type SandboxMarks } from "../../src/fence/win-marks";
import { currentUserSid } from "../../src/platform/win-pipe";

function standIn(): SandboxMarks {
  const held = new Map<string, number>();
  return {
    hold: (name) => { held.set(name, (held.get(name) ?? 0) + 1); let on = true; return { release: () => { if (on) { on = false; held.set(name, held.get(name)! - 1); } } }; },
    there: (name) => (held.get(name) ?? 0) > 0,
  };
}

describe("the gate between a press and its elevated step", () => {
  test("the step is seen once it has started, and goes on only on a go", async () => {
    for (const go of [true, false]) {
      const marks = standIn();
      const gate = elevatedGate(marks, "t")!;
      expect(gate.here()).toBe(false);
      const step = waitAtGate(marks, "t", { pollMs: 1, sureMs: 10 });
      expect(gate.here()).toBe(true);
      gate.answer(go);
      expect(await step).toBe(go);
      gate.end();
      for (const name of ["here-t", "wait-t", "go-t"] as const) expect(marks.there(name)).toBe(false);
    }
  });
  test("an app that isn't seen at one look is looked for again: the step goes on when it says go", async () => {
    const marks = standIn(), gate = elevatedGate(marks, "t")!;
    let looks = 0;
    const step = waitAtGate({ hold: marks.hold, there: (name) => (name === "wait-t" && ++looks <= 2 ? false : marks.there(name)) }, "t", { pollMs: 1, sureMs: 200 });
    await Bun.sleep(30);
    gate.answer(true);
    expect(await step).toBe(true);
    gate.end();
  });
  test("an app that ended, or never answers, is no go", async () => {
    const marks = standIn();
    const gate = elevatedGate(marks, "t")!;
    expect(await waitAtGate(marks, "t", { pollMs: 1, maxMs: 20 })).toBe(false);
    gate.end();
    expect(await waitAtGate(marks, "t", { pollMs: 1, sureMs: 10 })).toBe(false);
    expect(await waitAtGate(undefined, "t")).toBe(false);
    expect(elevatedGate(undefined, "t")).toBeUndefined();
  });
});

describe.skipIf(process.platform !== "win32")("the marks of two processes (Windows)", () => {
  test("a mark is seen by the other process while its holder holds it, and is gone when the holder lets go or is ended", async () => {
    const marks = windowsMarks(currentUserSid())!;
    const token = crypto.randomUUID();
    const name = `here-${token}` as const;
    expect(marks.there(name)).toBe(false);
    const src = join(import.meta.dir, "..", "..", "src");
    const code = `const { windowsMarks } = await import(${JSON.stringify(join(src, "fence", "win-marks.ts"))}); const { currentUserSid } = await import(${JSON.stringify(join(src, "platform", "win-pipe.ts"))});
      const m = windowsMarks(currentUserSid()); console.log(m.hold(${JSON.stringify(name)}) !== null && m.there(${JSON.stringify(`wait-${token}`)})); await Bun.sleep(60000);`;
    const mine = marks.hold(`wait-${token}`)!;
    const child = Bun.spawn([process.execPath, "-e", code], { stdin: "ignore", stdout: "pipe", stderr: "inherit" });
    try {
      const first = await child.stdout.getReader().read();
      expect(new TextDecoder().decode(first.value).trim()).toBe("true"); // it holds its own and sees ours
      expect(marks.there(name)).toBe(true);
      const second = marks.hold(name)!;
      child.kill();
      await child.exited;
      expect(marks.there(name)).toBe(true); // ours still
      second.release();
      expect(marks.there(name)).toBe(false);
    } finally { child.kill(); mine.release(); }
    expect(marks.there(`wait-${token}`)).toBe(false);
  }, 60_000);
});
