import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLoopWatch, pathKind, setSyncPathKinds } from "../src/loop-watch";
import { clockFunction, inFlight } from "../src/sync-clock";

const clock = () => {
  const c = { t: 1_000_000, cpu: 0 };
  return { c, now: () => c.t, cpu: () => c.cpu };
};

/** A watch on a test clock with the sync-call clock on, and an owner whose `readFileSync` takes `ms` on that clock. */
function watched(ms: number) {
  const k = clock();
  const said: string[] = [];
  const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
  w.syncClockOn(true);
  const owner: Record<string, unknown> = { readFileSync: (_p: unknown) => { k.c.t += ms; return "x"; } };
  clockFunction(owner, "readFileSync", "readFileSync", { sink: (t, n, a, d) => w.syncCall(t, n, a, d), now: k.now });
  return { k, said, w, read: owner.readFileSync as (p: unknown) => string };
}

afterEach(() => setSyncPathKinds({}));

describe("the sync-call clock", () => {
  test("a slow sync read names itself on the block line, by the kind of its path, and adds to the totals as sync <call>", () => {
    setSyncPathKinds({ mossHome: "/m", home: "/u", temp: "/t", program: "/p", os: "linux" });
    const { k, said, w, read } = watched(3_000);
    w.tick();
    expect(read("/m/scratch/bot/home/Studio/a.txt")).toBe("x");
    expect(inFlight.name).toBeUndefined();
    k.c.t += 250;
    w.tick();
    const block = said.find((l) => l.includes("the event loop was blocked"))!;
    expect(block).toContain("no named step ran in it; a sync call was under way in it: readFileSync live folder 3.0 s");
    expect(block).not.toContain("Studio");
    w.stopSummary();
    expect(said.find((l) => l.includes("named step totals"))).toContain("sync readFileSync ×1 (3.00 s");
  });

  test("a block with nothing in flight says no sync call", () => {
    const { k, said, w, read } = watched(50);
    w.tick();
    read("/anything");
    k.c.t += 3_250;
    w.tick();
    expect(said.find((l) => l.includes("the event loop was blocked"))).toEndWith("no named step ran in it; no sync call");
  });

  test("a clock installed after the modules loaded names a call it saw, and says nothing when it saw none", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.syncClockOn(false);
    w.tick();
    k.c.t += 3_250;
    w.tick();
    expect(said.find((l) => l.includes("the event loop was blocked"))).toEndWith("no named step ran in it");
    said.length = 0;
    k.c.t += 2_000;
    w.syncCall("sync statSync", "statSync", "/x", 2_000);
    k.c.t += 250;
    w.tick();
    expect(said.find((l) => l.includes("the event loop was blocked"))).toEndWith("no named step ran in it; a sync call was under way in it: statSync other 2.0 s");
  });

  test("with the clock off the block line says nothing of sync calls", () => {
    const k = clock();
    const said: string[] = [];
    const w = createLoopWatch({ now: k.now, cpu: k.cpu, say: (l) => said.push(l) });
    w.tick();
    k.c.t += 3_250;
    w.tick();
    expect(said.find((l) => l.includes("the event loop was blocked"))).toEndWith("no named step ran in it");
  });

  test("the timed call keeps the result, the error, this and the function's own properties", () => {
    const owner: Record<string, unknown> = {
      f: Object.assign(function (this: unknown, a: number) { if (a < 0) throw new Error("negative"); return [this, a]; }, { native: (x: number) => x * 2 }),
    };
    const got: string[] = [];
    clockFunction(owner, "f", "f", { sink: (t) => got.push(t) });
    const f = owner.f as ((a: number) => unknown) & { native: (x: number) => number };
    expect(f.call(owner, 2)).toEqual([owner, 2]);
    expect(() => f(-1)).toThrow("negative");
    expect(f.native(4)).toBe(8);
    expect(got).toEqual(["sync f", "sync f", "sync f.native"]);
    clockFunction(owner, "f", "f", { sink: (t) => got.push(t) });
    f(1);
    expect(got.length).toBe(4);
  });
});

describe("the path kind a block line names", () => {
  const roots = () => setSyncPathKinds({ mossHome: "/Users/a/.moss", home: "/Users/a", temp: "/var/tmp", program: "/Applications/MOSS.app/Contents/MacOS", os: "darwin" });
  test("live folder: another computer's folder in a bot's home, in either scratch form, case folded", () => {
    roots();
    expect(pathKind("/Users/a/.moss/scratch/bot/home/Studio/x")).toBe("live folder");
    expect(pathKind("/users/A/.MOSS/scratch/_/id/home/Studio")).toBe("live folder");
    expect(pathKind(["/Users/a/.moss/scratch/bot/home/Studio/run", "-x"])).toBe("live folder");
  });
  test("MOSS home: under MOSS's home, the bots' memory and their home folder itself included", () => {
    roots();
    expect(pathKind("/Users/a/.moss/run/core.sock")).toBe("MOSS home");
    expect(pathKind("/Users/a/.moss/scratch/bot/home/memory/a.md")).toBe("MOSS home");
    expect(pathKind("/Users/a/.moss/scratch/bot/home")).toBe("MOSS home");
  });
  test("home: under the person's home, outside MOSS's", () => {
    roots();
    expect(pathKind("/Users/a/Documents/x")).toBe("home");
    expect(pathKind(new URL("file:///Users/a/x%20y"))).toBe("home");
  });
  test("temp: under the temp folder", () => {
    roots();
    expect(pathKind("/var/tmp/moss-1/a")).toBe("temp");
  });
  test("program: the program's own folder, or a command named bare", () => {
    roots();
    expect(pathKind("/Applications/MOSS.app/Contents/MacOS/moss-core")).toBe("program");
    expect(pathKind("git")).toBe("program");
    expect(pathKind(["ps", "-o", "pid"])).toBe("program");
    expect(pathKind({ cmd: ["/Applications/MOSS.app/Contents/MacOS/moss-core", "x"] })).toBe("program");
  });
  test("other: anywhere else, a handle, nothing", () => {
    roots();
    expect(pathKind("/etc/hosts")).toBe("other");
    expect(pathKind(7)).toBe("other");
    expect(pathKind(undefined)).toBe("other");
    expect(pathKind("/Users/ab/x")).toBe("other");
  });
  test("Windows paths by either slash, case folded", () => {
    setSyncPathKinds({ mossHome: "C:\\Users\\a\\.moss", home: "C:\\Users\\a", os: "win32" });
    expect(pathKind("c:\\users\\a\\.moss\\scratch\\bot\\home\\Studio\\x")).toBe("live folder");
    expect(pathKind("C:/Users/a/Desktop")).toBe("home");
  });
});

describe("installed in a process", () => {
  // From source; a compiled core's own bundle links its imports up front, so there the clock is installed by a preload.
  test("installed first, it times named, namespace, default and require imports alike of modules loaded after it (from source)", () => {
    const dir = mkdtempSync(join(tmpdir(), "sync-clock-"));
    try {
      const src = join(import.meta.dir, "..", "src");
      writeFileSync(join(dir, "user.ts"), [
        `import { existsSync } from "node:fs";`, `import * as ns from "node:fs";`, `import dflt from "node:fs";`,
        `export const each = (): [string, () => void][] => [["named", () => existsSync("/")], ["namespace", () => ns.existsSync("/")], ["default", () => dflt.existsSync("/")], ["require", () => require("node:fs").existsSync("/")]];`,
      ].join("\n"));
      writeFileSync(join(dir, "entry.ts"), [
        `import { startLoopWatch } from ${JSON.stringify(join(src, "loop-watch.ts"))};`,
        `import { installSyncClock } from ${JSON.stringify(join(src, "sync-clock.ts"))};`,
        `const stop = startLoopWatch();`,
        `installSyncClock({ beforeTheProgram: true });`,
        `const { each } = await import("./user.ts");`,
        `for (const [, f] of each()) f();`,
        `stop();`,
      ].join("\n"));
      const r = Bun.spawnSync([process.execPath, join(dir, "entry.ts")], { cwd: dir, env: { PATH: process.env.PATH ?? "", HOME: dir }, stdout: "pipe", stderr: "pipe" });
      const totals = r.stderr.toString().split("\n").find((l) => l.includes("named step totals")) ?? r.stderr.toString();
      // Four calls, one by each form of import: all four went through the clock.
      expect(totals).toContain("sync existsSync ×4 (");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
