// The settings file as a person can leave it: empty, half written, one wrong value in it, removed. The engine starts, says what is wrong
// with it, and never makes it worse.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, linkSync, lstatSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSecretStore } from "../src/auth/secret-store";
import { startDaemon, type RunningDaemon } from "../src/daemon";
import { mossCall } from "../src/ipc/moss-client";
import { addLocalDir, loadSettings, loadSettingsToChange, saveSettings } from "../src/settings";
import { SettingsWatcher, watchWhereItIs } from "../src/settings-watcher";

setDefaultTimeout(60_000);

const home = (text?: string): { dir: string; file: string } => {
  const dir = mkdtempSync(join(tmpdir(), "moss-settings-file-")), file = join(dir, "settings.json");
  if (text !== undefined) writeFileSync(file, text);
  return { dir, file };
};

describe("an engine starts on a settings file that can't be read", () => {
  let daemon: RunningDaemon | undefined;
  afterEach(async () => { await daemon?.stop(); daemon = undefined; });
  for (const [what, text] of [["empty", ""], ["half written", '{"schemaVersion":3,"botAg'], ["one value of the wrong kind", '{"schemaVersion":3,"talks":{"enabled":"yes"}}']] as const) {
    test(`${what}: it runs, and the file is left as it was`, async () => {
      const { dir, file } = home(text);
      daemon = await startDaemon({ home: dir, secrets: new FileSecretStore(join(dir, "test-secrets.json")), agentProvider: null, appPeer: "none" });
      expect(daemon.socketPath).toBeTruthy();
      expect(readFileSync(file, "utf8")).toBe(text);
    });
  }
});

describe("a change is written whole or not at all", () => {
  const GOOD = '{"schemaVersion":3,"talks":{"enabled":true}}';

  test("the file from before is never cut or half written: it stays whole under another name of it, and nothing else is left in the folder", () => {
    const { dir, file } = home(GOOD);
    linkSync(file, join(dir, "before"));
    saveSettings(file, { ...loadSettings(file), smallWindow: false });
    expect(readFileSync(join(dir, "before"), "utf8")).toBe(GOOD);
    expect(loadSettings(file)).toMatchObject({ talks: { enabled: true }, smallWindow: false });
    expect(readdirSync(dir).sort()).toEqual(["before", "settings.json"]);
  });

  test("a project's own settings file too", () => {
    const { dir } = home();
    addLocalDir(dir, "/one");
    const file = join(dir, ".moss", "settings.local.json"), was = readFileSync(file, "utf8");
    linkSync(file, join(dir, "before"));
    addLocalDir(dir, "/two");
    expect(readFileSync(join(dir, "before"), "utf8")).toBe(was);
    expect(JSON.parse(readFileSync(file, "utf8")).permissions.additionalDirectories).toEqual(["/one", "/two"]);
  });

  test.skipIf(process.platform === "win32")("a file kept elsewhere and linked here stays a link, and its permissions stay", () => {
    const kept = home(GOOD), { file } = home();
    chmodSync(kept.file, 0o640);
    symlinkSync(kept.file, file);
    saveSettings(file, { ...loadSettings(file), smallWindow: false });
    expect(lstatSync(file).isSymbolicLink()).toBe(true);
    expect(loadSettings(kept.file).smallWindow).toBe(false);
    expect(statSync(kept.file).mode & 0o777).toBe(0o640);
  });

  test("an edit by hand is heard after a file was put over the name, without waiting for the look by the clock", async () => {
    const { file } = home(GOOD);
    let heard: unknown;
    const watcher = new SettingsWatcher({ path: file, load: (p) => loadSettings(p), apply: (_was, now) => { heard = now.smallWindow; }, watch: watchWhereItIs, debounceMs: 5, pollMs: 0 });
    const until = async (v: boolean) => { for (let i = 0; i < 400 && heard !== v; i++) await Bun.sleep(10); expect(heard).toBe(v); };
    watcher.start(loadSettings(file));
    try {
      writeFileSync(`${file}.new`, '{"schemaVersion":3,"smallWindow":false}');
      renameSync(`${file}.new`, file);
      await until(false);
      writeFileSync(file, '{"schemaVersion":3,"smallWindow":true}');
      await until(true);
    } finally { watcher.stop(); }
  });
});

describe("a settings file that can't be read says so in words a person can act on, and is left as it was", () => {
  for (const [what, text, why] of [
    ["empty", "", "it is empty or not complete JSON"], ["half written", '{"schemaVersion":3,"botAg', "it is empty or not complete JSON"], ["null", "null", "it holds no settings"],
    ["a wrong value", '{"schemaVersion":3,"talks":{"enabled":"yes"}}', "talks.enabled"], ["a wrong value in one from an older version", '{"talks":{"enabled":"yes"}}', "talks.enabled"],
  ] as const) {
    test(what, () => {
      const { file } = home(text);
      expect(() => loadSettings(file, { persistMigration: true })).toThrow(`settings.json is invalid: ${why} — fix or delete ${file}`);
      expect(readFileSync(file, "utf8")).toBe(text);
    });
  }
});

describe("a settings file removed while the engine runs", () => {
  test("the next change brings it back as it was, with a newer version's own fields, and the change in it", () => {
    const { file } = home('{"schemaVersion":3,"talks":{"enabled":true},"later":{"a":1}}');
    loadSettings(file);
    rmSync(file);
    saveSettings(file, { ...loadSettingsToChange(file), smallWindow: false });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ schemaVersion: 3, talks: { enabled: true }, later: { a: 1 }, smallWindow: false });
  });

  test("one never read here starts fresh; in a home that is gone, nothing is made", () => {
    const { dir, file } = home();
    expect(loadSettingsToChange(file)).toEqual({ schemaVersion: 3 });
    rmSync(dir, { recursive: true });
    expect(() => loadSettingsToChange(file)).toThrow("settings file not found");
    expect(existsSync(dir)).toBe(false);
  });

  test("one that can't be read is left alone, and the change is refused", () => {
    const { file } = home("{");
    expect(() => loadSettingsToChange(file)).toThrow("fix or delete");
    expect(readFileSync(file, "utf8")).toBe("{");
  });

  test("a running engine takes a change", async () => {
    const { dir, file } = home('{"schemaVersion":3,"talks":{"enabled":true}}');
    const daemon = await startDaemon({ home: dir, secrets: new FileSecretStore(join(dir, "test-secrets.json")), agentProvider: null, appPeer: "none" });
    try {
      rmSync(file);
      await mossCall(daemon.socketPath, { role: "cli", token: daemon.tokens.harness, clientName: "test" }, "setup.dismiss", { dismissed: true });
      expect(loadSettings(file)).toMatchObject({ talks: { enabled: true }, setup: { dismissed: true } });
    } finally { await daemon.stop(); }
  });
});

test("a project's own settings file that is half written, or holds something else, is never written over", () => {
  for (const text of ['{"permissions":{"allow":["Bash(ls)"],', "[]", "null", '{"permissions":"all"}', '{"permissions":{"additionalDirectories":"/one"}}']) {
    const { dir } = home(), file = join(dir, ".moss", "settings.local.json");
    addLocalDir(dir, "/one");
    writeFileSync(file, text);
    expect(() => addLocalDir(dir, "/two")).toThrow(`fix or delete ${file}`);
    expect(readFileSync(file, "utf8")).toBe(text);
  }
});
