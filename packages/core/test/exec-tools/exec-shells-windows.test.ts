// exec_command's shell on Windows, in real shells: Windows PowerShell by default, Git Bash when `shell: "bash"` asks for it. The command
// goes from `exec_command` through the Windows starter (`fencedLocalStarter`) to a spawner that runs it with the fence's own shell lookup and
// argv (`windowsShells`, `shellArgv`, `runCommand`), with no sandbox account (the fence's own rows have those). Windows only: the windows
// fence unit job runs it.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { createMossExecTools, fencedLocalStarter, GIT_BASH_MISSING } from "../../src/exec-tools";
import { runCommand, type FencedSpawner } from "../../src/fence/spawn";
import { shellArgv, windowsShells } from "../../src/fence/win-fenced";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const dir = (): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), "exec-shells-"))); dirs.push(d); return d; };
const signal = () => new AbortController().signal;

describe.skipIf(process.platform !== "win32")("exec_command's shell on Windows", () => {
  const shells = windowsShells();
  /** The fence's shells and argv, run as this user: only `available` and `run` are what the starter uses. */
  const spawner = {
    available: true,
    run: (r) => {
      const shell = r.shell ?? "bash";
      const exe = shell === "powershell" ? shells.powershell : shells.bash;
      if (exe === null) return Promise.resolve({ kind: "refused" as const, reason: `${shell} isn't installed` });
      return runCommand(r, { shell: shell === "powershell" ? "none" : "git-bash", argv: shellArgv(shell, exe, r.command) });
    },
  } as Pick<FencedSpawner, "available" | "run"> as FencedSpawner;
  const env = (): Record<string, string> => Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
  /** The shell each run was asked for, as the fenced run records it. */
  const ran: Array<string | undefined> = [];
  const recording = { ...spawner, run: (r: Parameters<FencedSpawner["run"]>[0]) => { ran.push(r.shell); return spawner.run(r); } } as FencedSpawner;
  const tools = (gitBash = () => shells.bash !== null) => createMossExecTools({
    local: fencedLocalStarter({ spawner: recording, caller: (session) => ({ kind: "session", sessionId: session, sessionKind: "agent" }) as Extract<Caller, { kind: "session" }>, env }),
    gitBash, patch: { tempDir: () => dir(), home: dir() },
  });

  test("this runner has both shells", () => {
    expect(shells.bash).not.toBeNull();
    expect(shells.powershell).not.toBeNull();
  });

  test("with no shell named the command runs in Windows PowerShell, and the fenced run records it", async () => {
    ran.length = 0;
    const r = await tools().exec_command({ id: "s1", folder: dir() }, { cmd: "Write-Output ('edition=' + $PSVersionTable.PSEdition)", yield_time_ms: 20_000 }, signal());
    console.log(`default shell: ${JSON.stringify(r.text)}`);
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Process exited with code 0");
    expect(r.text).toContain("edition=Desktop");
    expect(ran).toEqual(["powershell"]);
  }, 60_000);

  test('shell "bash" runs it in Git Bash', async () => {
    ran.length = 0;
    const r = await tools().exec_command({ id: "s1", folder: dir() }, { cmd: "echo bash=$BASH_VERSION", shell: "bash", yield_time_ms: 20_000 }, signal());
    console.log(`bash: ${JSON.stringify(r.text)}`);
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/bash=\d+\.\d+/);
    expect(ran).toEqual(["bash"]);
  }, 60_000);

  test('shell "bash" where Git Bash isn\'t installed is answered in one line, and nothing runs', async () => {
    ran.length = 0;
    const r = await tools(() => false).exec_command({ id: "s1", folder: dir() }, { cmd: "echo hi", shell: "bash", yield_time_ms: 20_000 }, signal());
    expect(r).toEqual({ text: GIT_BASH_MISSING, isError: true });
    expect(ran).toEqual([]);
  }, 60_000);

  test('shell "powershell" runs it in Windows PowerShell', async () => {
    const r = await tools().exec_command({ id: "s1", folder: dir() }, { cmd: "Write-Output ('edition=' + $PSVersionTable.PSEdition)", shell: "powershell", yield_time_ms: 20_000 }, signal());
    console.log(`powershell: ${JSON.stringify(r.text)}`);
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Process exited with code 0");
    expect(r.text).toContain("edition=Desktop");
  }, 60_000);

  // Words outside the console's code page (CI's is 437): a Japanese, a Russian and an accented name, as a person's files and commits have them.
  const WORDS = "こんにちは Zoë Юлия Ünal";
  for (const shell of ["powershell", "bash"] as const) {
    test(`${shell}: words in other alphabets come back as written, from the shell and from a program that writes UTF-8, also through a pipe`, async () => {
      const folder = dir();
      writeFileSync(join(folder, "say.js"), `console.log(${JSON.stringify(WORDS)});`);
      const bun = `& '${process.execPath}' say.js`;
      const cmd = shell === "powershell" ? `Write-Output '${WORDS}'; ${bun}; ${bun} | Select-Object -First 1` : `echo '${WORDS}'; echo '${WORDS}' | cat; printf '%s\\n' '${WORDS}'`;
      const r = await tools().exec_command({ id: "s1", folder }, { cmd, shell, yield_time_ms: 20_000 }, signal());
      console.log(`${shell} words: ${JSON.stringify(r.text)}`);
      expect(r.text.split(WORDS).length - 1).toBe(3);
    }, 60_000);
  }

  test("PowerShell: a batch file saved in the console's code page, with a folder's name in its own letters, runs as before", async () => {
    const folder = dir();
    mkdirSync(join(folder, "Café"));
    // As an older editor saves it: "é" is one byte, 0x82, in the code page the runner's console has (437).
    writeFileSync(join(folder, "old.bat"), Buffer.from("@echo off\r\ncd /d \"%~dp0Caf\x82\"\r\necho done> made.txt\r\n", "latin1"));
    const r = await tools().exec_command({ id: "s1", folder }, { cmd: "Write-Output ('page=' + [Console]::OutputEncoding.CodePage); cmd /c chcp; .\\old.bat", yield_time_ms: 20_000 }, signal());
    console.log(`batch file: ${JSON.stringify(r.text)}`);
    expect(r.text).toContain("Process exited with code 0");
    // The console keeps its own page, so cmd reads the file in it; PowerShell's own writing stays UTF-8.
    expect(r.text).toContain("437");
    expect(existsSync(join(folder, "Café", "made.txt"))).toBe(true);
  }, 60_000);

  test("PowerShell reads what is written to it in other alphabets as written", async () => {
    const t = tools();
    const s = { id: "s1", folder: dir() };
    let text = (await t.exec_command(s, { cmd: "Write-Output 'name?'; $n = [Console]::In.ReadLine(); Write-Output \"hello $n $($n.Length)\"", yield_time_ms: 5_000 }, signal())).text;
    const id = Number(/session ID (\d+)/.exec(text)?.[1]);
    text += (await t.write_stdin(s, { session_id: id, chars: `${WORDS}\n`, eof: true, yield_time_ms: 10_000 }, signal())).text;
    console.log(`powershell reads words: ${JSON.stringify(text)}`);
    // The count too: letters read in another code page come back the same bytes but not the same letters.
    expect(text).toContain(`hello ${WORDS} ${WORDS.length}`);
    await t.close("s1");
  }, 60_000);

  // `exec_command` keeps a command's input open for `write_stdin`.
  const READS = {
    powershell: "Write-Output 'Which colour?'; $c = [Console]::In.ReadLine(); Write-Output \"painted it $c\"; $d = [Console]::In.ReadLine(); Write-Output \"then $d\"; Write-Output ('end=' + ($null -eq [Console]::In.ReadLine()))",
    bash: "echo 'Which colour?'; read c; echo \"painted it $c\"; read d; echo \"then $d\"; if read e; then echo end=False; else echo end=True; fi",
  };
  for (const shell of ["powershell", "bash"] as const) {
    test(`${shell}: what is written is what the command reads, the first line first; the input closed, it reads the end`, async () => {
      const t = tools();
      const s = { id: "s1", folder: dir() };
      let text = (await t.exec_command(s, { cmd: READS[shell], shell, yield_time_ms: 5_000 }, signal())).text;
      const id = Number(/session ID (\d+)/.exec(text)?.[1]);
      const more = async (x: { chars?: string; eof?: boolean }) => { text += (await t.write_stdin(s, { session_id: id, yield_time_ms: 5_000, ...x }, signal())).text; };
      await more({ chars: "green\n" });
      await more({ chars: "blue\n", eof: true });
      console.log(`${shell} reads: ${JSON.stringify(text)}`);
      expect(text).toContain("painted it green");
      expect(text).toContain("then blue");
      expect(text).toContain("end=True");
      await t.close("s1");
    }, 60_000);

    test(`${shell}: a command that reads nothing ends while its input is still open`, async () => {
      const r = await tools().exec_command({ id: "s1", folder: dir() }, { cmd: "echo done", shell, yield_time_ms: 20_000 }, signal());
      console.log(`${shell} reads nothing: ${JSON.stringify(r.text)}`);
      expect(r.text).toContain("done");
      expect(r.text).toContain("Process exited with code 0");
    }, 60_000);
  }
});
