// The script a long PowerShell command is handed as ends by reproducing `-Command`'s exit code: 0 when the last statement
// succeeded, 1 when it failed (an explicit `exit N` before it ends the script as it is). Pure: runs on any OS; the real
// PowerShell's codes are compared in test/parity/windows/powershell-script-exit.test.ts.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PS_UTF8, writeCommandScript } from "../../src/fence/win-fenced";

const dir = mkdtempSync(join(tmpdir(), "win-script-exit-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("a PowerShell script is the UTF-8 line, the command, a new line, then the last statement's success as the exit code", () => {
  const text = readFileSync(writeCommandScript("powershell", "Get-Item C:\\nope # last line, a comment", dir), "utf8");
  expect(text).toBe(`\uFEFF${PS_UTF8}\r\nGet-Item C:\\nope # last line, a comment\r\nif ($?) { exit 0 } else { exit 1 }\r\n`);
});

test("a bash script is the command as it is (bash -c and a script file end with the same code)", () => {
  expect(readFileSync(writeCommandScript("bash", "false", dir), "utf8")).toBe("false");
});
