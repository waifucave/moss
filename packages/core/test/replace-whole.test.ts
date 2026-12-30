// A save of a file the person may edit (settings.json, the trust list, a project's local settings): at no moment in a file more
// accounts can read than the one it was in, with nothing left behind by a save that was cut, and a save that landed is not called failed.
import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { saveAnswerInProject } from "../src/agent/saved-answers";
import { TrustStore } from "../src/agent/trust";
import { authorityRevision } from "../src/authority-revision";
import { bootstrapMossDir, bootstrapMossDirLater } from "../src/moss-dir";
import { coldResumeRunHomeFor } from "../src/runtime-sdk/session-driver";
import { buildRunHome } from "../src/runtime-sdk/host";
import { CORE_BRAND } from "../src/runtime-sdk/brand";
import { projectDenyRules } from "../src/fence/win-project-rules";
import { pendingProjectRules } from "../src/sessions/recovery-rules";
import { cutSaveNotes, finishCutRulesFirst, finishCutSaves, finishCutSavesLater, saveJsonFile } from "../src/sessions/atomic-file";
import { addLocalDir, loadSettings, saveSettings, setProviderModel } from "../src/settings";
import { settingsSource } from "../src/sync/settings";

const MODEL = "anthropic/claude-sonnet-5" as Parameters<typeof setProviderModel>[1];
/** A process that isn't running: what a save cut short by a stopped engine carries in its name. */
const GONE_PID = 2 ** 22 - 1;
const dir = (): string => realpathSync(mkdtempSync(join(tmpdir(), "replace-whole-")));
function settings(mode = 0o600): { at: string; path: string } {
  const at = dir();
  const path = join(at, "settings.json");
  writeFileSync(path, `${JSON.stringify({ schemaVersion: 3 }, null, 2)}\n`);
  chmodSync(path, mode);
  return { at, path };
}
const change = (path: string): void => saveSettings(path, setProviderModel(loadSettings(path), MODEL));
const mode = (path: string): number => statSync(path).mode & 0o777;

test.skipIf(process.platform === "win32")("while a save is written, its file is read by the owner alone, as the settings are", () => {
  const { path } = settings();
  const real = fs.writeSync;
  const seen: number[] = [];
  const spy = spyOn(fs, "writeSync").mockImplementation(((...args: [number, Uint8Array]) => {
    seen.push(fs.fstatSync(args[0]).mode & 0o777);
    return real(...args);
  }) as typeof fs.writeSync);
  try { change(path); } finally { spy.mockRestore(); }
  expect([...new Set(seen)]).toEqual([0o600]);
  expect(mode(path)).toBe(0o600);
});

test.skipIf(process.platform === "win32")("a settings file made anew is the owner's alone", () => {
  const at = dir();
  const path = join(at, "settings.json");
  saveSettings(path, loadSettings(settings().path));
  expect(mode(path)).toBe(0o600);
});

test("what a cut save left is removed by the next save, and one still being made is left", () => {
  const { at, path } = settings();
  const left = join(at, `settings.json.tmp-${GONE_PID}-0a1b2c3d`);
  const making = join(at, `settings.json.tmp-${process.ppid}-0a1b2c3d`);
  writeFileSync(left, "{}");
  writeFileSync(making, "{}");
  writeFileSync(join(at, "settings.json.bak"), "{}");
  change(path);
  expect([existsSync(left), existsSync(making), existsSync(join(at, "settings.json.bak"))]).toEqual([false, true, true]);
});

test("what a cut save left is removed at the next start", () => {
  const home = dir();
  bootstrapMossDir(home);
  const left = [`settings.json.tmp-${GONE_PID}-0a1b2c3d`, `trust.json.tmp-${GONE_PID}-0a1b2c3d`].map((n) => join(home, n));
  for (const path of left) writeFileSync(path, "{}");
  bootstrapMossDir(home);
  new TrustStore(join(home, "trust.json"));
  expect(left.map((path) => existsSync(path))).toEqual([false, false]);
});

test.skipIf(process.platform === "win32")("a save whose folder can't be flushed afterwards has landed, and says so", () => {
  const { at, path } = settings();
  const real = fs.openSync;
  const spy = spyOn(fs, "openSync").mockImplementation(((file: string, ...rest: [string]) => {
    if (file === at) throw Object.assign(new Error("the folder can't be flushed"), { code: "EIO" });
    return real(file, ...rest);
  }) as typeof fs.openSync);
  // (By the replace path on every system: a file written into itself flushes no folder afterwards.)
  try { saveJsonFile(path, setProviderModel(loadSettings(path), MODEL), { platform: "win32" }); } finally { spy.mockRestore(); }
  expect(loadSettings(path).provider?.model).toBe(MODEL);
  expect(readdirSync(at)).toEqual(["settings.json"]);
  expect(readFileSync(path, "utf8")).toContain(MODEL);
});

test.skipIf(process.platform === "win32")("a list linked to a drive that isn't there stays a link, and nothing is saved over the person's own", () => {
  const at = dir();
  const path = join(at, "trust.json");
  symlinkSync(join(at, "drive", "trust.json"), path);
  expect(() => new TrustStore(path).trust(at)).toThrow("isn't there");
  expect(lstatSync(path).isSymbolicLink()).toBe(true);
  // The drive is back, with the person's own list on it.
  mkdirSync(join(at, "drive"));
  writeFileSync(join(at, "drive", "trust.json"), JSON.stringify({ version: 1, trustedDirs: ["/kept"] }));
  expect(new TrustStore(path).list()).toEqual(["/kept"]);
});

test.skipIf(process.platform === "win32")("a link to a file that isn't made yet is written through, by a relative name too", () => {
  const at = dir();
  mkdirSync(join(at, "dotfiles"));
  const path = join(at, "trust.json");
  symlinkSync(join("dotfiles", "trust.json"), path);
  new TrustStore(path).trust(at);
  expect(lstatSync(path).isSymbolicLink()).toBe(true);
  expect(JSON.parse(readFileSync(join(at, "dotfiles", "trust.json"), "utf8")).trustedDirs).toEqual([at]);
});

/** The modes of the files written to while `save` runs. */
function modesWritten(save: () => void): number[] {
  const real = fs.writeSync;
  const seen: number[] = [];
  const spy = spyOn(fs, "writeSync").mockImplementation(((...args: [number, Uint8Array]) => {
    seen.push(fs.fstatSync(args[0]).mode & 0o777);
    return real(...args);
  }) as typeof fs.writeSync);
  try { save(); } finally { spy.mockRestore(); }
  return seen;
}

/** A disk with room for half of the first write and no more; what is written over its own old text afterwards fits. */
function diskFills(save: () => void): void {
  const real = fs.writeSync;
  let calls = 0;
  const spy = spyOn(fs, "writeSync").mockImplementation(((fd: number, data: Uint8Array, at: number, length: number, position?: number) => {
    if (position === undefined) return real(fd, data, at, length);
    calls++;
    if (calls === 1) return real(fd, data, at, Math.floor(length / 2), position);
    if (calls === 2) throw Object.assign(new Error("no room"), { code: "ENOSPC" });
    return real(fd, data, at, length, position);
  }) as typeof fs.writeSync);
  try { save(); } finally { spy.mockRestore(); }
}

function project(): { at: string; path: string; before: string } {
  const at = dir();
  mkdirSync(join(at, ".moss"));
  const path = join(at, ".moss", "settings.local.json");
  writeFileSync(path, `${JSON.stringify({ permissions: { additionalDirectories: ["/kept"] } }, null, 2)}\n`);
  chmodSync(path, 0o600);
  return { at, path, before: readFileSync(path, "utf8") };
}

test.skipIf(process.platform === "win32")("while the trust list or a project's settings are saved, their text is in a file read by the owner alone", () => {
  const at = dir();
  const list = join(at, "trust.json");
  writeFileSync(list, JSON.stringify({ version: 1, trustedDirs: [] }));
  chmodSync(list, 0o600);
  expect([...new Set(modesWritten(() => new TrustStore(list).trust(at)))]).toEqual([0o600]);
  const p = project();
  expect([...new Set(modesWritten(() => addLocalDir(p.at, "/more", dir())))]).toEqual([0o600]);
  expect([mode(list), mode(p.path)]).toEqual([0o600, 0o600]);
});

test("a project's settings are written into the file itself, with nothing made beside it", () => {
  const p = project();
  const file = statSync(p.path).ino;
  addLocalDir(p.at, "/more", dir());
  expect(statSync(p.path).ino).toBe(file);
  expect(JSON.parse(readFileSync(p.path, "utf8")).permissions.additionalDirectories).toEqual(["/kept", "/more"]);
  expect(readdirSync(join(p.at, ".moss"))).toEqual(["settings.local.json"]);
});

test("on Linux a saved settings file stays the same file", () => {
  const { path } = settings();
  const file = statSync(path).ino;
  saveJsonFile(path, { schemaVersion: 3, more: "x".repeat(200) }, { platform: "linux" });
  expect(statSync(path).ino).toBe(file);
  saveJsonFile(path, { schemaVersion: 3 }, { platform: "linux" });
  expect([statSync(path).ino, JSON.parse(readFileSync(path, "utf8"))]).toEqual([file, { schemaVersion: 3 }]);
});

test("a disk that fills while a file is written into itself leaves the old text", () => {
  const p = project();
  expect(() => diskFills(() => addLocalDir(p.at, "/a-folder-with-a-long-enough-name", dir()))).toThrow("no room");
  expect(readFileSync(p.path, "utf8")).toBe(p.before);
});

test.skipIf(process.getuid?.() === 0)("a file the person made read-only is not saved over", () => {
  const { path } = settings(0o400);
  const before = readFileSync(path, "utf8");
  expect(() => change(path)).toThrow();
  expect([readFileSync(path, "utf8"), readdirSync(dirname(path))]).toEqual([before, ["settings.json"]]);
  const p = project();
  chmodSync(p.path, 0o400);
  expect(() => addLocalDir(p.at, "/more", dir())).toThrow();
  expect(readFileSync(p.path, "utf8")).toBe(p.before);
});

test("where a file is replaced whole, a new file takes the name and the old one is left as it was", () => {
  const { at, path } = settings();
  const before = readFileSync(path, "utf8");
  linkSync(path, join(at, "old.json"));
  saveJsonFile(path, { schemaVersion: 3, more: true }, { platform: "win32" });
  expect(readFileSync(join(at, "old.json"), "utf8")).toBe(before);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ schemaVersion: 3, more: true });
  expect(readdirSync(at).sort()).toEqual(["old.json", "settings.json"]);
});

test.skipIf(process.platform === "win32")("where a file is replaced whole, its new text is in a file of the old one's permissions, and a link to it stays", () => {
  for (const kept of [0o600, 0o644]) {
    const { at, path } = settings(kept);
    const linked = join(at, "linked.json");
    symlinkSync(path, linked);
    expect(modesWritten(() => saveJsonFile(linked, { schemaVersion: 3, more: true }, { platform: "win32" }))).toEqual([kept]);
    expect([lstatSync(linked).isSymbolicLink(), mode(path), JSON.parse(readFileSync(path, "utf8")).more]).toEqual([true, kept, true]);
  }
});

/** The power goes half way through the write into the file itself: nothing after it happens, so the old text isn't put back either. */
function powerCut(save: () => void, message = "the power went"): void {
  const real = fs.writeSync;
  let gone = false;
  const spy = spyOn(fs, "writeSync").mockImplementation(((fd: number, data: Uint8Array, at: number, length: number, position?: number) => {
    if (gone) throw new Error("the power went");
    if (position === undefined) return real(fd, data, at, length);
    gone = true;
    real(fd, data, at, length - 6, position);
    throw new Error("the power went");
  }) as typeof fs.writeSync);
  try { expect(save).toThrow(message); } finally { spy.mockRestore(); }
}
const home = (): string => { const at = dir(); bootstrapMossDir(at); return at; };
/** What the engine's start runs, unwaited, for the notes of projects' files. */
const started = (at: string): Promise<void> => finishCutSavesLater(cutSaveNotes(at), { again: [] });
/** The notes of unfinished saves a home holds. */
const notes = (at: string): string[] => [at, join(at, "run", "cut-saves")].flatMap((f) => (existsSync(f) ? readdirSync(f) : [])).filter((n) => n.includes(".next-"));
const folders = (path: string): string[] => JSON.parse(readFileSync(path, "utf8")).permissions.additionalDirectories as string[];

test("a settings file cut half way through being written into itself is finished at the next start", () => {
  const at = home();
  const path = join(at, "settings.json");
  const next = { schemaVersion: 3, kept: "x".repeat(120) };
  powerCut(() => saveJsonFile(path, next, { platform: "linux" }));
  expect(() => JSON.parse(readFileSync(path, "utf8"))).toThrow();
  bootstrapMossDir(at);
  expect([JSON.parse(readFileSync(path, "utf8")), notes(at)]).toEqual([next, []]);
});

test("a project's settings cut half way are finished at the next start, with what they forbid", async () => {
  const at = home(), p = project();
  writeFileSync(p.path, `${JSON.stringify({ permissions: { deny: ["Bash(rm:*)"], additionalDirectories: ["/kept"] } }, null, 2)}\n`);
  powerCut(() => addLocalDir(p.at, "/more", at));
  await started(at);
  expect([JSON.parse(readFileSync(p.path, "utf8")).permissions.deny, folders(p.path), notes(at)]).toEqual([["Bash(rm:*)"], ["/kept", "/more"], []]);
  expect(readdirSync(join(p.at, ".moss"))).toEqual(["settings.local.json"]);
});

test("the next save finishes a cut one before it reads the file", () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  addLocalDir(p.at, "/third", at);
  expect([folders(p.path), notes(at)]).toEqual([["/kept", "/more", "/third"], []]);
});

test("a file the person has written since a cut save stays as they wrote it", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  const theirs = `${JSON.stringify({ permissions: { additionalDirectories: ["/mine"] } })}\n`;
  writeFileSync(p.path, theirs);
  await started(at);
  expect([readFileSync(p.path, "utf8"), notes(at)]).toEqual([theirs, []]);
});

test("a disk with no room to note the save leaves the file and no note", () => {
  const at = home(), p = project();
  const spy = spyOn(fs, "writeSync").mockImplementation((() => { throw Object.assign(new Error("no room"), { code: "ENOSPC" }); }) as typeof fs.writeSync);
  try { expect(() => addLocalDir(p.at, "/more", at)).toThrow("no room"); } finally { spy.mockRestore(); }
  expect([readFileSync(p.path, "utf8"), notes(at)]).toEqual([p.before, []]);
});

test.skipIf(process.platform === "win32")("\"Allow in this project\" saves into the file itself with the permissions it had, and leaves a read-only one", () => {
  const at = home(), p = project();
  chmodSync(p.path, 0o644);
  const file = statSync(p.path).ino;
  const revision = authorityRevision(p.path);
  saveAnswerInProject({ root: p.at, mossHome: at, trusted: true, engine: true }, "Bash(make:*)");
  expect([statSync(p.path).ino, mode(p.path), authorityRevision(p.path) > revision]).toEqual([file, 0o644, true]);
  expect(JSON.parse(readFileSync(p.path, "utf8")).permissions.allow).toEqual(["Bash(make:*)"]);
  if (process.getuid?.() === 0) return;
  chmodSync(p.path, 0o400);
  expect(() => saveAnswerInProject({ root: p.at, mossHome: at, trusted: true, engine: true }, "Bash(git:*)")).toThrow("read-only");
});

/** The notes as another program's that is running now would have left them: what a number given out again looks like. */
function ofARunningProgram(at: string): void {
  for (const folder of [at, join(at, "run", "cut-saves")]) {
    for (const n of existsSync(folder) ? readdirSync(folder) : []) {
      if (n.includes(".next-")) renameSync(join(folder, n), join(folder, n.replace(`.next-${process.pid}-`, `.next-${process.ppid}-`)));
    }
  }
}

test("a save long over is finished, though its program's number is in use again", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  ofARunningProgram(at);
  age(at, 60_000);
  await started(at);
  expect([folders(p.path), notes(at)]).toEqual([["/kept", "/more"], []]);
});

test("a save another program is making now is left to it", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  ofARunningProgram(at);
  const cut = readFileSync(p.path, "utf8");
  await started(at);
  expect([readFileSync(p.path, "utf8"), notes(at).length]).toEqual([cut, 1]);
});

test("a note whose file's folder isn't there yet is kept, and the save finished once it is", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  // The disk the project is on is not mounted yet.
  renameSync(p.at, `${p.at}.away`);
  await started(at);
  expect(notes(at)).toHaveLength(1);
  renameSync(`${p.at}.away`, p.at);
  await started(at);
  expect([folders(p.path), notes(at)]).toEqual([["/kept", "/more"], []]);
});

test("a file edited by hand since a cut save stays as it is, JSON or not, and the log says so", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  const theirs = '{ "permissions": { /* mine, not finished */\n';
  writeFileSync(p.path, theirs);
  const said = spyOn(console, "error").mockImplementation(() => {});
  try {
    await started(at);
    expect(said.mock.calls.flat().join(" ")).toContain(p.path);
  } finally {
    said.mockRestore();
  }
  expect(readFileSync(p.path, "utf8")).toBe(theirs);
  expect(notes(at)).toHaveLength(1);
  const told: string[] = [];
  const runHome = { inputFor: (f: { cwd: string }) => ({ cwd: f.cwd, trustedProjectRoot: f.cwd, gitRoot: null }), build: async () => ({}) } as unknown as Parameters<typeof coldResumeRunHomeFor>[0]["runHome"];
  const resume = coldResumeRunHomeFor({ home: at, store: { meta: () => ({}), dirs: () => [] } as never, records: undefined, runHome, log: () => {}, say: (_, text) => told.push(text) });
  await resume({ sessionId: "s_hand", leg: "winter", cwd: p.at, mode: "code" });
  expect(told).toEqual([expect.stringContaining(p.path)]);
  expect(readFileSync(p.path, "utf8")).toBe(theirs);
  writeFileSync(p.path, p.before);
  await started(at);
  expect([readFileSync(p.path, "utf8"), notes(at)]).toEqual([p.before, []]);
});

test("a settings save made after a cut one finishes it before it reads, so nothing of it is lost", () => {
  const at = home();
  const path = join(at, "settings.json");
  const now = loadSettings(path);
  powerCut(() => saveJsonFile(path, { schemaVersion: 3, onlyInTheCutSave: "x".repeat(120) }, { platform: "linux" }));
  saveSettings(path, setProviderModel(now, MODEL));
  const after = JSON.parse(readFileSync(path, "utf8"));
  expect([after.onlyInTheCutSave, after.provider.model, notes(at)]).toEqual(["x".repeat(120), MODEL, []]);
});

test("a synced setting applied after a cut save finishes it first, so nothing of it is lost", () => {
  const at = home();
  const path = join(at, "settings.json");
  powerCut(() => saveJsonFile(path, { schemaVersion: 3, onlyInTheCutSave: "x".repeat(120) }, { platform: "linux" }));
  settingsSource({ settingsPath: path }).apply("titles.enabled", false, "Laptop");
  const after = JSON.parse(readFileSync(path, "utf8"));
  expect([after.onlyInTheCutSave, after.titles.enabled, notes(at)]).toEqual(["x".repeat(120), false, []]);
});

test("a file removed since a cut save is not made again, nor written over when one like it is made later", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  rmSync(p.path);
  await started(at);
  expect([existsSync(p.path), notes(at)]).toEqual([false, []]);
  writeFileSync(p.path, p.before);
  await started(at);
  expect(readFileSync(p.path, "utf8")).toBe(p.before);
});

test("a save the power cut with its blocks written out of order is finished, the new end after the old start", () => {
  const at = home();
  const path = join(at, "settings.json");
  const next = { schemaVersion: 3, kept: "n".repeat(3000) };
  writeFileSync(path, `${JSON.stringify({ schemaVersion: 3, kept: "o".repeat(3000) }, null, 2)}\n`);
  const before = readFileSync(path);
  const after = Buffer.from(`${JSON.stringify(next, null, 2)}\n`);
  powerCut(() => saveJsonFile(path, next, { platform: "linux" }));
  // What a drive may hold after a power cut: a later block of the write, and not an earlier one.
  writeFileSync(path, Buffer.concat([before.subarray(0, 1024), after.subarray(1024)]));
  bootstrapMossDir(at);
  expect([JSON.parse(readFileSync(path, "utf8")), notes(at)]).toEqual([next, []]);
});

const real = fs.writeSync;
/** The notes made `ms` old. */
function age(at: string, ms: number): void {
  const then = new Date(Date.now() - ms);
  for (const folder of [at, join(at, "run", "cut-saves")]) {
    for (const n of existsSync(folder) ? readdirSync(folder) : []) if (n.includes(".next-")) utimesSync(join(folder, n), then, then);
  }
}
const MONTH = 31 * 24 * 3_600_000;

test("a rule taken out by hand stays out, though the note of the save that added it is still there", async () => {
  const at = home(), p = project();
  // A stop just after the write, or a note Windows won't let go of.
  const real = fs.rmSync;
  const spy = spyOn(fs, "rmSync").mockImplementation(((path: string, o?: fs.RmOptions) => {
    if (path.includes(".next-") && !path.endsWith(".part")) throw Object.assign(new Error("held"), { code: "EBUSY" });
    return real(path, o);
  }) as typeof fs.rmSync);
  try { addLocalDir(p.at, "/more", at); } finally { spy.mockRestore(); }
  expect(notes(at)).toHaveLength(1);
  writeFileSync(p.path, p.before);
  await started(at);
  expect([readFileSync(p.path, "utf8"), notes(at)]).toEqual([p.before, []]);
});

test("a file left with zeros where the new text never arrived is finished", () => {
  const next = { schemaVersion: 3, kept: "n".repeat(3000) };
  const old = Buffer.from(`${JSON.stringify({ schemaVersion: 3, kept: "o" }, null, 2)}\n`);
  const after = Buffer.from(`${JSON.stringify(next, null, 2)}\n`);
  const zeros = (n: number): Buffer => Buffer.alloc(n);
  for (const left of [Buffer.concat([old, zeros(after.length - old.length)]), zeros(after.length), Buffer.concat([after.subarray(0, 700), zeros(after.length - 700)])]) {
    const at = home(), path = join(at, "settings.json");
    writeFileSync(path, old);
    powerCut(() => saveJsonFile(path, next, { platform: "linux" }));
    writeFileSync(path, left);
    bootstrapMossDir(at);
    expect([readFileSync(path).equals(after), notes(at)]).toEqual([true, []]);
  }
});

test("a month after the first try that failed, a note is forgotten where its file can't be reached", async () => {
  const at = home(), gone = project(), here = project();
  powerCut(() => addLocalDir(gone.at, "/more", at));
  powerCut(() => addLocalDir(here.at, "/more", at));
  renameSync(gone.at, `${gone.at}.away`);
  await started(at);
  expect(notes(at)).toHaveLength(1);
  firstFailed(at, MONTH);
  const said = spyOn(console, "error").mockImplementation(() => {});
  try { await started(at); } finally { said.mockRestore(); }
  expect([folders(here.path), notes(at)]).toEqual([["/kept", "/more"], []]);
});

test("a note long written is not forgotten at its first failed try", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  age(at, MONTH);
  renameSync(p.at, `${p.at}.away`);
  await started(at);
  await started(at);
  expect(notes(at)).toHaveLength(1);
  renameSync(`${p.at}.away`, p.at);
  await started(at);
  expect([folders(p.path), notes(at)]).toEqual([["/kept", "/more"], []]);
});

test("a project on a drive that no longer answers is left for later, and holds nothing up", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  const cut = readFileSync(p.path, "utf8");
  const real = fsp.stat;
  const spy = spyOn(fsp, "stat").mockImplementation(((path: string) => (path === join(realpathSync(p.at), ".moss") ? new Promise(() => {}) : real(path))) as typeof fsp.stat);
  try {
    await finishCutSavesLater(cutSaveNotes(at), { waitMs: 50, again: [] });
    expect([readFileSync(p.path, "utf8"), notes(at).length]).toEqual([cut, 1]);
  } finally {
    spy.mockRestore();
  }
  await started(at);
  expect([folders(p.path), notes(at)]).toEqual([["/kept", "/more"], []]);
});

test("a save looks at the note of its own file alone, never at another project's", () => {
  const at = home(), other = project(), p = project();
  powerCut(() => addLocalDir(other.at, "/more", at));
  const cut = readFileSync(other.path, "utf8");
  addLocalDir(p.at, "/more", at);
  expect([folders(p.path), readFileSync(other.path, "utf8"), notes(at).length]).toEqual([["/kept", "/more"], cut, 1]);
});

test("a note whose file is a folder now is said once and dropped", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  rmSync(p.path);
  mkdirSync(p.path);
  const said = spyOn(console, "error").mockImplementation(() => {});
  try {
    await started(at);
    await started(at);
    expect(said.mock.calls.flat().filter((line) => String(line).includes(p.path))).toHaveLength(1);
  } finally {
    said.mockRestore();
  }
  expect(notes(at)).toEqual([]);
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a note whose file can't be written is kept and said once, and the save finished once it can", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  const cut = readFileSync(p.path, "utf8");
  chmodSync(p.path, 0o400);
  const said = spyOn(console, "error").mockImplementation(() => {});
  try {
    await started(at);
    await started(at);
    expect(said.mock.calls.flat().filter((line) => String(line).includes(p.path))).toHaveLength(1);
  } finally {
    said.mockRestore();
  }
  expect([readFileSync(p.path, "utf8"), notes(at).length]).toEqual([cut, 1]);
  chmodSync(p.path, 0o600);
  await started(at);
  expect([folders(p.path), notes(at)]).toEqual([["/kept", "/more"], []]);
});

test("where a write fails and the old text can't be put back, the person is told it will be finished", () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at), "will be finished when MOSS next starts or saves it");
  expect(notes(at)).toHaveLength(1);
});

test("the engine's start finishes a project's cut save", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  await bootstrapMossDirLater(at);
  for (let i = 0; i < 400 && notes(at).length > 0; i++) await Bun.sleep(5);
  expect([folders(p.path), notes(at)]).toEqual([["/kept", "/more"], []]);
});

test("where nothing of the new text got in and the old can't be written again, no save is promised", () => {
  const at = home(), p = project();
  const spy = spyOn(fs, "writeSync").mockImplementation(((...args: [number, Uint8Array, number, number, number?]) => {
    if (args[4] !== undefined) throw new Error("the drive refuses writes");
    return real(...args);
  }) as typeof fs.writeSync);
  try { expect(() => addLocalDir(p.at, "/more", at)).toThrow(/^the drive refuses writes$/); } finally { spy.mockRestore(); }
  expect([readFileSync(p.path, "utf8"), notes(at)]).toEqual([p.before, []]);
});

/** The notes say their file first couldn't be finished `ms` ago. */
function firstFailed(at: string, ms: number): void {
  const folder = join(at, "run", "cut-saves");
  for (const n of readdirSync(folder)) writeFileSync(join(folder, n), JSON.stringify({ ...JSON.parse(readFileSync(join(folder, n), "utf8")), waitingSince: Date.now() - ms }));
}
const until = async (done: () => boolean): Promise<void> => { for (const end = Date.now() + 4_000; !done() && Date.now() < end;) await Bun.sleep(5); };
/** `stat` of one folder answers as `how` says; everything else as it does. */
function statOf(folder: string, how: (real: () => Promise<unknown>) => Promise<unknown>): { mockRestore(): void } {
  const real = fsp.stat;
  return spyOn(fsp, "stat").mockImplementation(((path: string) => (path === folder ? how(() => real(path)) : real(path))) as typeof fsp.stat);
}

test("a responsive folder never makes the engine thread read its project file", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  const read = fs.readFileSync;
  const spy = spyOn(fs, "readFileSync").mockImplementation(((path: string, ...args: unknown[]) => {
    if (path === p.path) throw new Error("project read on the engine thread");
    return Reflect.apply(read, fs, [path, ...args]);
  }) as typeof fs.readFileSync);
  try {
    expect(await finishCutRulesFirst(cutSaveNotes(at), p.at)).toBeUndefined();
    expect(spy.mock.calls.some(([path]) => path === p.path)).toBe(false);
  } finally { spy.mockRestore(); }
  expect(folders(p.path)).toEqual(["/kept", "/more"]);
});

test("a drive that answers late still has its cut save finished at the start", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  const spy = statOf(join(p.at, ".moss"), async (real) => { await Bun.sleep(150); return real(); });
  try {
    await finishCutSavesLater(cutSaveNotes(at), { waitMs: 20, again: [] });
    await until(() => notes(at).length === 0);
  } finally {
    spy.mockRestore();
  }
  expect([folders(p.path), notes(at)]).toEqual([["/kept", "/more"], []]);
});

test("a folder that isn't there at the start is asked for again", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  renameSync(p.at, `${p.at}.away`);
  await finishCutSavesLater(cutSaveNotes(at), { again: [20] });
  renameSync(`${p.at}.away`, p.at);
  await until(() => notes(at).length === 0);
  expect([folders(p.path), notes(at)]).toEqual([["/kept", "/more"], []]);
});

test("before a session reads a project's rules its cut save is finished, for a session in a folder under it too", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  mkdirSync(join(p.at, "src", "deep"), { recursive: true });
  expect(await finishCutRulesFirst(cutSaveNotes(at), join(p.at, "src", "deep"))).toBeUndefined();
  expect([folders(p.path), notes(at)]).toEqual([["/kept", "/more"], []]);
});

test("where the cut save can't be finished before a session reads the rules, the file is named", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  const spy = statOf(join(p.at, ".moss"), () => new Promise(() => {}));
  try {
    expect(await finishCutRulesFirst(cutSaveNotes(at), p.at, 30)).toBe(p.path);
  } finally {
    spy.mockRestore();
  }
  expect(await finishCutRulesFirst(cutSaveNotes(at), join(dir(), "elsewhere"))).toBeUndefined();
});

test("a silent project costs one wait, keeps its old rules and finishes in the background", async () => {
  const at = home(), p = project(), folder = cutSaveNotes(at);
  const input = {
    home: at, cwd: p.at, trustedProjectRoot: p.at, gitRoot: null, brand: CORE_BRAND,
    mode: "code" as const, leg: "winter" as const, dispatchChild: false, mcpDisabled: [],
    reservedMcpServerNames: [], memoryDir: join(at, "sdk", "memory"),
  };
  writeFileSync(join(p.at, ".moss", "settings.json"), JSON.stringify({ permissions: { deny: ["Read(./private)"] } }));
  writeFileSync(p.path, JSON.stringify({ permissions: { deny: ["Edit(./notes)"], ask: ["Bash(git:*)"], additionalDirectories: ["/kept"] } }));
  const first = await buildRunHome(input);
  await first.dispose();
  powerCut(() => addLocalDir(p.at, "/more", at));
  const wake = Promise.withResolvers<void>();
  let asked = 0, paths = 0;
  const slow = statOf(join(p.at, ".moss"), async (real) => { asked++; await wake.promise; return real(); });
  const realpath = fsp.realpath;
  const path = spyOn(fsp, "realpath").mockImplementation(((name: string) => {
    if (name === p.at) { paths++; return new Promise(() => {}); }
    return realpath(name);
  }) as typeof fsp.realpath);
  try {
    expect(await finishCutRulesFirst(folder, p.at, 30)).toBe(p.path);
    expect(await finishCutRulesFirst(folder, p.at, 30)).toBe(p.path);
    expect(await finishCutRulesFirst(folder, join(p.at, "sub"), 30)).toBe(p.path);
    expect([paths, asked]).toEqual([0, 1]);
    expect(pendingProjectRules(at, p.at)?.slow).toBe(true);
    const next = await buildRunHome(input);
    try {
      expect(next.effectiveSettings.permissions).toMatchObject({ deny: ["Read(./private)", "Edit(./notes)"], ask: ["Bash(git:*)"] });
      expect(projectDenyRules(p.at, { trusted: true, userHome: at, mossHome: at })).toEqual(["Read(./private)", "Edit(./notes)"]);
      expect(projectDenyRules(p.at, { trusted: false, userHome: at, mossHome: at })).toEqual([]);
    } finally { await next.dispose(); }
  } finally { path.mockRestore(); slow.mockRestore(); wake.resolve(); }
  await until(() => notes(at).length === 0);
  expect(await finishCutRulesFirst(folder, p.at)).toBeUndefined();
  expect(pendingProjectRules(at, p.at)).toBeUndefined();
  expect(folders(p.path)).toEqual(["/kept", "/more"]);
});

test("the router's own resume finishes a project's cut save before its run folder is built", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  let read: string[] = [];
  const runHome = {
    inputFor: (f: { cwd: string }) => ({ cwd: f.cwd, trustedProjectRoot: f.cwd, gitRoot: null }),
    build: async () => { read = folders(p.path); return {}; },
  } as unknown as Parameters<typeof coldResumeRunHomeFor>[0]["runHome"];
  const resume = coldResumeRunHomeFor({ home: at, store: { meta: () => ({}), dirs: () => [] } as never, records: undefined, runHome, log: () => {} });
  await resume({ sessionId: "s_one", leg: "winter", cwd: p.at, mode: "code" });
  expect(read).toEqual(["/kept", "/more"]);
});

test("a project's settings that aren't JSON are left, and the folder is refused", () => {
  const at = home(), p = project();
  writeFileSync(p.path, "{ half a file");
  expect(() => addLocalDir(p.at, "/more", at)).toThrow("is not a readable JSON object");
  expect(readFileSync(p.path, "utf8")).toBe("{ half a file");
});

test("a note dropped because its file still holds the old text is said in the log", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  writeFileSync(p.path, p.before);
  const said = spyOn(console, "error").mockImplementation(() => {});
  try {
    await started(at);
    expect(said.mock.calls.flat().join(" ")).toContain(p.path);
  } finally {
    said.mockRestore();
  }
  expect([readFileSync(p.path, "utf8"), notes(at)]).toEqual([p.before, []]);
});

test("a save that spells the path in another case finds its file's note where the disk takes the two for one", () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  const cut = readFileSync(p.path, "utf8");
  finishCutSaves(cutSaveNotes(at), p.path.toUpperCase());
  // On Linux they are two files, and this save is the other one's.
  if (process.platform === "linux") expect([readFileSync(p.path, "utf8"), notes(at).length]).toEqual([cut, 1]);
  else expect([folders(p.path), notes(at)]).toEqual([["/kept", "/more"], []]);
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a session is told once of the file whose rules may be missing, however often its run folder is built", async () => {
  const at = home(), p = project();
  powerCut(() => addLocalDir(p.at, "/more", at));
  chmodSync(p.path, 0o400);
  const told: string[] = [];
  const runHome = { inputFor: (f: { cwd: string }) => ({ cwd: f.cwd, trustedProjectRoot: f.cwd, gitRoot: null }), build: async () => ({}) } as unknown as Parameters<typeof coldResumeRunHomeFor>[0]["runHome"];
  const resume = coldResumeRunHomeFor({ home: at, store: { meta: () => ({}), dirs: () => [] } as never, records: undefined, runHome, log: () => {}, say: (session, text) => told.push(`${session} ${text}`) });
  const said = spyOn(console, "error").mockImplementation(() => {});
  try {
    await resume({ sessionId: "s_told", leg: "winter", cwd: p.at, mode: "code" });
    await resume({ sessionId: "s_told", leg: "winter", cwd: p.at, mode: "code" });
  } finally {
    said.mockRestore();
  }
  expect(told).toEqual([expect.stringContaining(`s_told ${p.path} couldn't be finished`)]);
});
