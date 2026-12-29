// A disk nearly full may take only a part of one `writeSync`, with no error. A save or a copy goes on until all of it is out:
// a file replaced whole must never be renamed over the good one with a part of its text.
import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeOwnerOnly } from "../src/approvals/app-access";
import { fileRuleStore } from "../src/approvals/rule-store";
import { APPROVED_RUN_MAX_MS, approvedRunner } from "../src/bots/approved-run";
import { checkUploadFiles, stageUploads } from "../src/computer-use/browser/upload-paths";
import type { FencedSpawner } from "../src/fence/spawn";
import { moveRoutineFile } from "../src/routines/engine";
import { writeTextAtomic } from "../src/sdk-files";

/** Runs `write` while every `writeSync` takes five bytes at most, as a disk nearly full does. */
async function short<T>(write: () => T | Promise<T>): Promise<T> {
  const real = fs.writeSync;
  const spy = spyOn(fs, "writeSync").mockImplementation(((fd: number, data: string | Uint8Array, at?: number, length?: number) => {
    const bytes = typeof data === "string" ? Buffer.from(data) : data;
    const from = typeof data === "string" ? 0 : at ?? 0;
    return real(fd, bytes, from, Math.min(5, typeof data === "string" ? bytes.length : length ?? bytes.length - from));
  }) as typeof fs.writeSync);
  try {
    const done = await write();
    expect(spy.mock.calls.length).toBeGreaterThan(1);
    return done;
  } finally {
    spy.mockRestore();
  }
}
const dir = (): string => realpathSync(mkdtempSync(join(tmpdir(), "short-writes-")));
const LONG = Array.from({ length: 40 }, (_, i) => `line ${i}\n`).join("");

test("the runtime's settings are written whole", async () => {
  const path = join(dir(), "settings.json");
  await short(() => writeTextAtomic(path, LONG));
  expect(readFileSync(path, "utf8")).toBe(LONG);
});

test("the answers for apps are written whole", async () => {
  const at = dir();
  await short(() => writeOwnerOnly(at, join(at, "app-access.json"), LONG));
  expect(readFileSync(join(at, "app-access.json"), "utf8")).toBe(LONG);
});

test("the saved rules are written whole", async () => {
  const at = dir();
  const store = fileRuleStore(at);
  store.load();
  await short(() => store.save([{ keyHash: "a".repeat(64), display: "Run the tests", computers: ["Studio"], cardId: "card_one", savedAt: 1 }]));
  expect(fileRuleStore(at).load().map((r) => r.display)).toEqual(["Run the tests"]);
});

test("a routine's file is written whole", async () => {
  const at = dir();
  writeFileSync(join(at, "old.md"), "old\n");
  await short(() => moveRoutineFile(join(at, "old.md"), join(at, "new.md"), LONG));
  expect(readFileSync(join(at, "new.md"), "utf8")).toBe(LONG);
});

test("a file staged for an upload is copied whole", async () => {
  const home = dir(), project = dir();
  writeFileSync(join(project, "report.txt"), LONG);
  const checked = checkUploadFiles(join(project, "report.txt"), { home, cwd: project, denyRead: [] });
  const [staged] = await short(() => stageUploads(checked, home, "s"));
  expect(readFileSync(staged!, "utf8")).toBe(LONG);
});

test("an allowed command's long output is copied whole into its bot's folder", async () => {
  const home = dir(), cwd = dir();
  const big = `${"h".repeat(40_000)}${"t".repeat(40_000)}`;
  const spawner: FencedSpawner = { available: true, run: async (r) => { r.onOutput?.(big, "stdout"); return { kind: "exited", code: 0, stdout: "", stderr: "", shell: "sh" as never }; } };
  const runner = approvedRunner({
    spawner: () => spawner, mossHome: home, userHome: dir(), os: "macos",
    caller: (job) => ({ kind: "session", sessionId: job.sessionId, sessionKind: "bot", bot: job.bot! }) as never,
    windows: () => undefined as never,
  });
  const realWrite = fs.writeSync;
  // Five bytes at a time would take this long output past the test's time: a part of each piece is enough.
  const spy = spyOn(fs, "writeSync").mockImplementation(((fd: number, data: Uint8Array, at?: number, length?: number) =>
    realWrite(fd, data, at ?? 0, Math.min(4096, length ?? data.length - (at ?? 0)))) as typeof fs.writeSync);
  try {
    const end = await runner.run({ sessionId: "b_alpha", bot: "alpha", taskId: "apr_0123456789ab", callId: "call_1", tool: "Bash", command: "make", cwd, timeoutMs: APPROVED_RUN_MAX_MS, signal: new AbortController().signal });
    expect(spy.mock.calls.length).toBeGreaterThan(1);
    expect(readFileSync(end.file!, "utf8")).toBe(big);
  } finally {
    spy.mockRestore();
  }
});

/** Runs `write` against a disk with no room: every `writeSync` of the file takes nothing, then (were it asked for ever) throws. */
function full(write: () => unknown): { thrown: unknown; asked: number } {
  let asked = 0;
  const spy = spyOn(fs, "writeSync").mockImplementation((() => {
    if (++asked > 3) throw new Error("asked again and again");
    return 0;
  }) as typeof fs.writeSync);
  try { write(); return { thrown: undefined, asked }; } catch (thrown) { return { thrown, asked }; } finally { spy.mockRestore(); }
}

/** The four files the engine replaces by a temporary file of its own, each in a folder of its own. */
function saves(): { name: string; at: string; save: () => void }[] {
  const routine = dir(), rules = dir(), apps = dir(), sdk = dir();
  writeFileSync(join(routine, "old.md"), "old\n");
  const store = fileRuleStore(rules);
  store.load();
  return [
    { name: "a routine", at: routine, save: () => moveRoutineFile(join(routine, "old.md"), join(routine, "new.md"), LONG) },
    { name: "the saved rules", at: rules, save: () => store.save([{ keyHash: "a".repeat(64), display: "Run the tests", computers: ["Studio"], cardId: "card_one", savedAt: 1 }]) },
    { name: "the answers for apps", at: apps, save: () => writeOwnerOnly(apps, join(apps, "app-access.json"), LONG) },
    { name: "the runtime's settings", at: sdk, save: () => writeTextAtomic(join(sdk, "settings.json"), LONG) },
  ];
}

test("a write that takes nothing ends the save with an error", () => {
  for (const { name, save } of saves()) {
    const { thrown, asked } = full(save);
    expect([name, (thrown as NodeJS.ErrnoException | undefined)?.code, asked]).toEqual([name, "ENOSPC", 1]);
  }
});

test("a save that fails leaves nothing of its own beside the file", () => {
  for (const { name, at, save } of saves()) {
    const spy = spyOn(fs, "writeSync").mockImplementation((() => { throw Object.assign(new Error("no room"), { code: "ENOSPC" }); }) as typeof fs.writeSync);
    try { expect(save).toThrow("no room"); } finally { spy.mockRestore(); }
    expect([name, fs.readdirSync(at, { recursive: true }).filter((n) => String(n).includes(".tmp"))]).toEqual([name, []]);
  }
});

test("a routine's run history that can't be written leaves nothing beside it, however often it is tried", () => {
  const at = dir();
  writeFileSync(join(at, "old.md"), "old\n");
  const spy = spyOn(fs, "writeSync").mockImplementation((() => { throw Object.assign(new Error("no room"), { code: "ENOSPC" }); }) as typeof fs.writeSync);
  try {
    for (let i = 0; i < 3; i++) expect(() => moveRoutineFile(join(at, "old.md"), join(at, "new.md"), LONG)).toThrow("no room");
  } finally {
    spy.mockRestore();
  }
  expect(fs.readdirSync(at)).toEqual(["old.md"]);
});
