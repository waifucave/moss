// A file the person may edit (settings.json, the trust list) is replaced whole: at no moment in a file more accounts can read
// than the one it replaces, with nothing left behind by a save that was cut, and a save that landed is not called failed.
import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TrustStore } from "../src/agent/trust";
import { bootstrapMossDir } from "../src/moss-dir";
import { loadSettings, saveSettings, setProviderModel } from "../src/settings";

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
  const spy = spyOn(fs, "writeSync").mockImplementation(((fd: number, data: Uint8Array, at?: number, length?: number) => {
    seen.push(fs.fstatSync(fd).mode & 0o777);
    return real(fd, data, at, length);
  }) as typeof fs.writeSync);
  try { change(path); } finally { spy.mockRestore(); }
  expect(seen).toEqual([0o600]);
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
  try { change(path); } finally { spy.mockRestore(); }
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
