// The settings file as a person can leave it: empty, half written, one wrong value in it, removed. The engine starts, says what is wrong
// with it, and never makes it worse.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSecretStore } from "../src/auth/secret-store";
import { startDaemon, type RunningDaemon } from "../src/daemon";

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
