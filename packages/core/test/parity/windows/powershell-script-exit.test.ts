// Windows parity: a bot's long PowerShell command (handed to PowerShell as a script file) ends with the same exit code as the same
// command given short with `-Command`: the code of the command's last statement (0 when it succeeded, 1 when it failed), an
// explicit `exit N` as it is. Real Windows PowerShell; Windows only (the parity job runs it on windows-latest).
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shellArgv, shellScriptArgv, writeCommandScript } from "../../../src/fence/win-fenced";

const win = process.platform === "win32";
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const exe = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const code = (argv: string[]): number => Bun.spawnSync([...argv], { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true }).exitCode ?? -1;

test.skipIf(!win)("a long PowerShell command (a script file) ends with the exit code the same command gives with -Command", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "parity-ps-exit-")));
  temps.push(dir);
  const commands = [
    "'fine'",
    "Get-Item C:\\moss-no-such-folder-xyz",
    "Get-Item C:\\moss-no-such-folder-xyz; 'after'",
    "cmd /c exit 5",
    "cmd /c exit 0",
    "exit 7",
    "Write-Error 'x'",
    "$x = 1; # a last line that is a comment",
  ];
  const rows = commands.map((c) => ({ c, command: code(shellArgv("powershell", exe, c)), script: code(shellScriptArgv("powershell", exe, writeCommandScript("powershell", c, dir))) }));
  console.log(`[parity] powershell exit codes (-Command vs script file): ${rows.map((r) => `${JSON.stringify(r.c)} ${r.command}/${r.script}`).join("; ")}`);
  for (const r of rows) expect(r.script, r.c).toBe(r.command);
}, 120_000);
