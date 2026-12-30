// A plugin's settings and store files are on the drive before they take the old ones' place, so a power cut leaves one of the two whole.
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fsWriteIo } from "../../file-writes";
import { filePluginSettings } from "../api/settings";
import { fileSyncedStores, SyncedStores } from "../api/storage";
import { flushing } from "../paths";

const temps: string[] = [];
const real = { ...flushing }, flush = fsWriteIo.flush!;
afterEach(() => { Object.assign(flushing, real); fsWriteIo.flush = flush; });
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const home = () => { const d = mkdtempSync(join(tmpdir(), "moss-written-whole-")); temps.push(d); return d; };
const values = (greeting: string) => ({ account: { greeting }, device: {}, bot: {} });

test("a plugin's settings are flushed before they take the old file's place, and the folder after", () => {
  const h = home(), kept = filePluginSettings(h), folder = join(h, "settings", "plugins"), now = () => kept.read("luna").account["greeting"];
  kept.write("luna", values("one"));
  const seen: unknown[] = [];
  flushing.file = (fd) => { seen.push(["file", now()]); real.file(fd); };
  flushing.folder = (at) => { seen.push([at, now()]); real.folder(at); };
  kept.write("luna", values("two"));
  expect(seen).toEqual([["file", "one"], [folder, "two"]]);
  expect(statSync(join(folder, "luna.json")).mode & 0o777).toBe(process.platform === "win32" ? 0o666 : 0o600);
});

test("settings that can't be flushed leave the old ones, and no file beside them; a folder that can't be is no failed write", () => {
  const h = home(), kept = filePluginSettings(h);
  kept.write("luna", values("one"));
  flushing.file = () => { throw new Error("EIO: i/o error, fsync"); };
  expect(() => kept.write("luna", values("two"))).toThrow("EIO");
  expect(kept.read("luna").account).toEqual({ greeting: "one" });
  expect(readdirSync(join(h, "settings", "plugins"))).toEqual(["luna.json"]);
  Object.assign(flushing, real, { folder: () => { throw new Error("EIO: i/o error, fsync"); } });
  kept.write("luna", values("three"));
  expect(kept.read("luna").account).toEqual({ greeting: "three" });
});

test("a plugin's store is flushed before it takes the old file's place, and the folder after", async () => {
  const h = home(), stores = new SyncedStores(fileSyncedStores(h)), folder = join(h, "settings", "plugin-stores"), file = join(folder, "luna.json");
  stores.set("luna", "score", 1);
  await stores.written("luna");
  const seen: unknown[] = [];
  fsWriteIo.flush = async (at, kind) => { seen.push([kind, at === folder, JSON.parse(readFileSync(file, "utf8"))]); await flush(at, kind); };
  stores.set("luna", "score", 2);
  await stores.written("luna");
  expect(seen).toEqual([["file", false, { score: 1 }], ["folder", true, { score: 2 }]]);
});
