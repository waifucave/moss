// A settings file saved by Windows PowerShell 5's `Set-Content -Encoding UTF8` (which writes a byte-order mark) loads.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSettings } from "../../../src/settings";

const dir = mkdtempSync(join(tmpdir(), "moss-parity-ps-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe.skipIf(process.platform !== "win32")("settings saved by PowerShell 5", () => {
  test("settings saved by PowerShell 5's Set-Content -Encoding UTF8 load", () => {
    const file = join(dir, "settings.json");
    const r = Bun.spawnSync(
      ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", `Set-Content -Path '${file}' -Value '{ "schemaVersion": 3 }' -Encoding UTF8`],
      { stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    expect(r.exitCode).toBe(0);
    const first = readFileSync(file)[0];
    const settings = loadSettings(file);
    console.log(`parity: PowerShell wrote first byte 0x${first!.toString(16)} (0xef = BOM); loadSettings read schemaVersion ${settings.schemaVersion}`);
    expect(settings.schemaVersion).toBe(3);
  });
});
