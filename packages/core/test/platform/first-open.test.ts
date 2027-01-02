// Whether macOS still has to ask the person about a program before its first start (`platform/first-open.ts`): a stand-in reader of the mark, and on
// a Mac the real one over a throwaway text file that is never started. Nothing of the person's is looked at.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FirstOpen, markAsks, QUARANTINE, readMark } from "../../src/platform/first-open";
import { pauseAfter } from "../../src/platform/background-pause";
import { darwinTest } from "../helpers/darwin-only";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "moss-first-open-")));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const file = (name: string, text = "a program"): string => { const p = join(dir, name); writeFileSync(p, text); return p; };

const ASKS = "0181;6956a0f1;Homebrew Cask;", APPROVED = "01c1;6956a0f1;Homebrew Cask;";

describe("macOS still has to ask about a program", () => {
  test("where it is marked as downloaded and nobody has said yes; without a mark, or with one that can't be read, it hasn't", () => {
    expect([ASKS, "0081;6956a0f1;Safari;E1B2", "0083;5991b778;Safari.app;x\n"].map(markAsks)).toEqual([true, true, true]);
    expect([APPROVED, "00c1;6956a0f1;Safari;E1B2", "0040;;;", undefined, "", "not a mark", ";;;"].map(markAsks)).toEqual([false, false, false, false, false, false, false]);
  });

  test("it is the real file behind the links that is looked at, afresh each time: a yes counts at once", async () => {
    const real = file("claude-2"), link = join(dir, "claude");
    symlinkSync(real, link);
    const asked: string[] = [];
    let mark: string | undefined = ASKS;
    const first = new FirstOpen({ platform: "darwin", read: async (p) => { asked.push(p); return mark; } });
    expect(await first.asks(link)).toBe(true);
    mark = APPROVED;
    expect(await first.asks(link)).toBe(false);
    mark = undefined;
    expect(await first.asks(link)).toBe(false);
    expect(new Set(asked)).toEqual(new Set([real]));
  });

  test("a program in an app goes by the person's yes to the app", async () => {
    mkdirSync(join(dir, "Tool.app", "Contents", "MacOS"), { recursive: true });
    const inside = file("Tool.app/Contents/MacOS/tool"), app = join(dir, "Tool.app");
    const marks = new Map([[inside, ASKS], [app, ASKS]]);
    const first = new FirstOpen({ platform: "darwin", read: async (p) => marks.get(p) });
    expect(await first.asks(inside)).toBe(true);
    marks.set(app, APPROVED);
    expect(await first.asks(inside)).toBe(false);
  });

  test("a program that answered the person is open, until another file takes its place", async () => {
    const p = file("agy");
    const first = new FirstOpen({ platform: "darwin", read: async () => ASKS });
    expect(await first.asks(p)).toBe(true);
    await first.answered(p);
    expect(await first.asks(p)).toBe(false);
    writeFileSync(p, "another program of that name");
    expect(await first.asks(p)).toBe(true);
  });

  test("never on Windows and Linux, and never about the system's own programs", async () => {
    const reads: string[] = [];
    const read = async (p: string) => { reads.push(p); return ASKS; };
    expect(await new FirstOpen({ platform: "linux", read }).asks(file("codex"))).toBe(false);
    expect(await new FirstOpen({ platform: "win32", read }).asks(file("codex"))).toBe(false);
    expect(await new FirstOpen({ platform: "darwin", read }).asks("/usr/bin/true")).toBe(false);
    expect(reads).toEqual([]);
  });

  darwinTest("the mark is read from the file, and left as it is", async () => {
    const p = file("only-read.txt");
    expect(await readMark(p)).toBeUndefined();
    expect(Bun.spawnSync(["/usr/bin/xattr", "-w", QUARANTINE, ASKS, p]).exitCode).toBe(0);
    expect((await readMark(p))?.trim()).toBe(ASKS);
    expect(await new FirstOpen().asks(p)).toBe(true);
    expect((await readMark(p))?.trim()).toBe(ASKS);
    expect(await readMark(join(dir, "nothing here"))).toBeUndefined();
  });
});

test("a program that runs out of time again and again waits longer each time, up to an hour", () => {
  const MIN = 60_000;
  expect([1, 2, 3, 4, 5, 6, 7, 40].map((n) => pauseAfter(n, 5 * MIN))).toEqual([undefined, undefined, 10 * MIN, 20 * MIN, 40 * MIN, 60 * MIN, 60 * MIN, 60 * MIN]);
  // Never more often than its own pace.
  expect(pauseAfter(3, 120 * MIN)).toBe(120 * MIN);
});
