// A save of settings.json replaces the file whole: one that stops part way (a full disk, the engine killed) leaves the
// settings as they were, never half a file or an empty one. On Linux it writes into the file itself (atomic-file.ts).
import { expect, test } from "bun:test";
import { chmodSync, linkSync, lstatSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSettings, saveSettings, setProviderModel } from "../src/settings";
import { saveJsonFile } from "../src/sessions/atomic-file";
import { SettingsWatcher } from "../src/settings-watcher";

const MODEL = "anthropic/claude-sonnet-5" as Parameters<typeof setProviderModel>[1];

function home(): { path: string; kept: string } {
  const dir = mkdtempSync(join(tmpdir(), "settings-write-"));
  const path = join(dir, "settings.json");
  writeFileSync(path, `${JSON.stringify({ schemaVersion: 3, kept: "yes" }, null, 2)}\n`);
  return { path, kept: dir };
}
const change = (path: string): void => saveSettings(path, setProviderModel(loadSettings(path), MODEL));

/** What a second name of the old file holds after a save: the old text where the save put a new file in its place, the new text
 *  where it wrote into the file itself. */
const secondName = (before: string, now: string): string => (process.platform === "linux" ? readFileSync(now, "utf8") : before);

test("a save writes another file and puts it in the old one's place (on Linux, into the file itself)", () => {
  const { path, kept } = home();
  const before = readFileSync(path, "utf8");
  // A second name of the old file: what a save writes into the old one shows there.
  const old = join(kept, "old.json");
  linkSync(path, old);
  change(path);
  expect(loadSettings(path).provider?.model).toBe(MODEL);
  expect(JSON.parse(readFileSync(path, "utf8")).kept).toBe("yes");
  expect(readFileSync(old, "utf8")).toBe(secondName(before, path));
});

test.skipIf(process.platform === "win32")("a settings file the person linked elsewhere stays a link, with its permissions", () => {
  const { path, kept } = home();
  const real = join(kept, "dotfiles-settings.json");
  const before = readFileSync(path, "utf8");
  writeFileSync(real, before);
  chmodSync(real, 0o600);
  const linked = join(kept, "linked.json");
  symlinkSync(real, linked);
  const old = join(kept, "old.json");
  linkSync(real, old);
  change(linked);
  // The file the link leads to is the one saved, as whole as any other.
  expect(readFileSync(old, "utf8")).toBe(secondName(before, real));
  expect(lstatSync(linked).isSymbolicLink()).toBe(true);
  expect(loadSettings(real).provider?.model).toBe(MODEL);
  expect(statSync(real).mode & 0o777).toBe(0o600);
});

test("the watcher hears every save, not only the first, with no look at the file in between", async () => {
  const { path } = home();
  const seen: string[] = [];
  const watcher = new SettingsWatcher({ path, load: loadSettings, apply: (_prev, next) => { seen.push(next.provider?.model ?? ""); }, debounceMs: 10, pollMs: 0 });
  watcher.start(loadSettings(path));
  try {
    for (const model of [MODEL, "codex-oauth/gpt-5.6-sol", "anthropic/claude-haiku-5"]) {
      // (Replaced, as on macOS and Windows, on every system: that is the save a watch on the file itself stops hearing after.)
      saveJsonFile(path, setProviderModel(loadSettings(path), model as typeof MODEL), { platform: "win32" });
      const by = Date.now() + 4_000;
      while (!seen.includes(model) && Date.now() < by) await Bun.sleep(20);
      expect(seen).toContain(model);
    }
  } finally {
    watcher.stop();
  }
}, 20_000);
