// An agent backend's bare command on Windows (#233's review: one check on the Windows CI job). The manifest names the
// same bare program on every OS (`cursor-agent`, `gemini`), and the PATH lookup finds its `.exe` or, for an npm bin,
// its `.cmd`, never the extensionless shell script or the `.ps1` npm writes beside it; a `.cmd` then runs through
// `cmd.exe`. Measured on a Windows VM with Bun 1.3.14 and 1.4.4, PATHEXT set or not; this keeps it measured in CI.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { resolveProgram } from "../backend";
import { spawnPlan } from "../process/launch";
import { runBounded } from "../model-list";
import { SavedSessions } from "../saved-sessions";

const onWindows = process.platform === "win32";
const temps: string[] = [];
afterAll(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

test.if(onWindows)("a session import passes the whole file and folder to a Windows command with spaces", async () => {
  const dir = mkdtempSync(join(tmpdir(), "moss move "));
  temps.push(dir);
  const program = join(dir, "stand in.cmd");
  const sid = "ses_windows", file = join(dir, "export file.json"), root = join(dir, "new folder");
  const body = JSON.stringify({ info: { id: sid, location: { directory: root } }, messages: [{ id: "msg_windows", type: "user", text: "hello" }] });
  writeFileSync(file, body);
  writeFileSync(program, [
    "@echo off",
    'if "%~2"=="export" goto read',
    'if not "%~3"=="%TRANSFER_FILE%" exit /b 1',
    'if not "%~4"=="--directory" exit /b 1',
    'if not "%~5"=="%TRANSFER_ROOT%" exit /b 1',
    'type "%~3" > "%~dp0arrived.json"',
    "exit /b 0",
    ":read",
    'if not exist "%~dp0arrived.json" exit /b 1',
    'type "%~dp0arrived.json"',
  ].join("\r\n"));
  const store = new SavedSessions({
    name: "stand-in", env: () => ({}),
    decl: { export: ["session", "export", "{id}", "--standalone"], import: ["session", "import", "{file}", "--directory", "{root}", "--standalone"] },
    command: (args, max) => runBounded(program, args, { SystemRoot: process.env["SystemRoot"] ?? "C:\\Windows", TRANSFER_FILE: file, TRANSFER_ROOT: root }, 5_000, max),
  });
  expect(await store.commands!.importSession([{ rel: `${sid}.json`, from: file, size: Buffer.byteLength(body) }], sid, root)).toBe(sid);
});

test.if(onWindows)("a bare command finds its .exe or its .cmd on PATH, never npm's sh script or .ps1, and a .cmd runs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "moss-k-win-"));
  temps.push(dir);
  // A real program as `exeagent.exe`, and an npm-style bin: `cmdagent.cmd` with its sh script and .ps1 beside it.
  copyFileSync(process.execPath, join(dir, "exeagent.exe"));
  // `%~1`: the argument as the program gets it, without the quotes `cmd.exe /s /c` keeps around it (npm's shims pass
  // `%*` on to node, which reads them the same way).
  writeFileSync(join(dir, "cmdagent.cmd"), "@echo off\r\necho cmdagent %~1\r\n");
  writeFileSync(join(dir, "cmdagent"), "#!/bin/sh\necho sh\n");
  writeFileSync(join(dir, "cmdagent.ps1"), "echo ps1\n");
  for (const pathext of [process.env["PATHEXT"], undefined]) {
    const saved = process.env["PATHEXT"];
    if (pathext === undefined) delete process.env["PATHEXT"];
    try {
      expect(basename((await resolveProgram("exeagent", dir)) ?? "").toLowerCase()).toBe("exeagent.exe");
      expect(basename((await resolveProgram("cmdagent", dir)) ?? "").toLowerCase()).toBe("cmdagent.cmd");
    } finally {
      if (saved !== undefined) process.env["PATHEXT"] = saved;
    }
  }
  const found = (await resolveProgram("cmdagent", dir))!;
  const plan = spawnPlan(found, ["acp"]);
  expect(plan.verbatim).toBe(true);
  const out = spawnSync(plan.file, plan.args, { windowsVerbatimArguments: true, encoding: "utf8" });
  expect(out.stdout.trim()).toBe("cmdagent acp");
});

test.if(!onWindows)("off Windows, a .cmd is spawned as given (the Windows CI job runs the check above)", () => {
  expect(spawnPlan("/x/agent.cmd", ["acp"], "linux")).toEqual({ file: "/x/agent.cmd", args: ["acp"], verbatim: false });
});
