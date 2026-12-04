// WinFsp's block with the real fence: a bot's fenced command, through the engine's own spawner and its default WinFsp
// check, while WinFsp's state changes under it. Runs only on a Windows runner with MOSS_WINFSP_E2E=1 (lane WM's
// wm-win-mount-rows workflow, job "fence"; native/mount/ci/windows/fence.ps1): a build with WINFSP_BLOCK on, `moss-core
// sandbox setup` already run from its protected copy, the helper beside bun.exe (where the default check looks), and
// WM_* variables naming WinFsp's installer and tools. Every step prints one `[wm] fence.<step>=<json>` line.
import { beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { botSandbox, withBotKeyReads, withSecretReads } from "../../src/runtime-sdk/turn-loop/driver";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import { poolStateDir } from "../../src/fence/win-sandbox";
import { currentUserSid } from "../../src/platform/win-pipe";
import { WINFSP_BLOCK, winfspRepairScriptPath, winfspRepairStatusPath, winfspRepairTaskName } from "../../src/fence/win-winfsp";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";

const run = process.platform === "win32" && process.env.MOSS_WINFSP_E2E === "1";
const home = process.env.USERPROFILE ?? "C:\\Users\\nobody";
const moss = join(home, ".moss-wm");
const BOT = "alpha";
const scratch = join(moss, "scratch", BOT);
const botRoot = join(moss, "bots", BOT);
const CALLER = { kind: "session", sessionId: "wm-bot", sessionKind: "bot", bot: BOT } as Extract<Caller, { kind: "session" }>;
const env = (k: string): string => process.env[k] ?? "";

const fact = (k: string, v: unknown) => console.log(`[wm] fence.${k}=${typeof v === "string" ? v : JSON.stringify(v)}`);
const brief = (s: string, n = 500) => s.replace(/\s+/g, " ").trim().slice(0, n);
/** A process as the runner (an administrator: WinFsp's installer and tools, the class value's SYSTEM tasks). */
const sh = (argv: string[], ms = 600_000): { code: number; out: string } => {
  const p = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe", timeout: ms });
  return { code: p.exitCode ?? -1, out: p.stdout.toString() + p.stderr.toString() };
};
const ps = (script: string, ms?: number) => sh(["powershell", "-NoProfile", "-NonInteractive", "-Command", script], ms);

let tools: Record<string, CoreToolDef>;
const failures: string[] = [];

describe.skipIf(!run)("WinFsp's block with the real fence (windows-latest)", () => {
  beforeAll(() => {
    for (const d of [scratch, join(botRoot, "memory"), join(moss, "run")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(moss, "settings.json"), "{\"level\":\"ask\"}\n");
    const fence = new MossFence({ home, mossHome: moss });
    const sandboxFor = () => {
      const settings = botSandboxSettings(fence.forCaller(CALLER).policy(), { mossHome: moss, userHome: home, level: undefined, windows: true, ownFolders: [scratch, botRoot], pathFolders: [] });
      return botSandbox(withBotKeyReads(withSecretReads(settings, { userHome: home, os: "windows" }), { home: moss }), { userHome: home, os: "windows" });
    };
    tools = Object.fromEntries(windowsShellTools({
      spawner: fencedSpawner({ fence }), caller: CALLER, kind: "bot", cwd: () => scratch, sandbox: sandboxFor, userHome: home, temp: fence.temp, mossHome: moss,
    }).map((t) => [t.name, t]));
  });

  test("a fenced command: runs when WinFsp keeps the sandbox accounts out, runs again after the self-repair, refused when it can't be made safe", async () => {
    expect(WINFSP_BLOCK).toBe(true);
    const owner = currentUserSid()!;
    const pool = poolStateDir(process.env.ProgramData ?? "C:\\ProgramData", owner);
    const task = winfspRepairTaskName(owner);
    /** One fenced Bash command; `want`: whether it must run. */
    const fenced = async (step: string, want: "runs" | "refused") => {
      const started = Date.now();
      const r = await tools.Bash!.run({ command: "echo winfsp-ok" });
      const ran = r.text.includes("winfsp-ok");
      fact(step, { want, ran, ms: Date.now() - started, text: brief(r.text, 700) });
      if ((want === "runs") !== ran) failures.push(`${step}: wanted ${want}`);
      if (want === "refused" && !/WinFsp/.test(r.text)) failures.push(`${step}: the refusal doesn't name WinFsp`);
    };
    const pwshFenced = async (step: string, command: string) => {
      const r = await tools.PowerShell!.run({ command });
      fact(step, { isError: r.isError, text: brief(r.text, 400) });
      return r.text;
    };
    const unload = () => { ps("Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('memfs-x64.exe','moss-mount.exe') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"); return sh([fsptool(), "unload"]); };
    // Found again each time: a reinstall puts WinFsp's tools in a new side-by-side folder.
    const fsptool = () => ps("(Get-ChildItem 'C:\\Program Files (x86)\\WinFsp' -Recurse -Filter 'fsptool-x64.exe' | Select-Object -First 1).FullName").out.trim();
    const setClass = (value: string, step: string) => {
      // The task's action takes the value (an SDDL, or base64 bytes, or "absent"); it runs as SYSTEM.
      const c = sh(["schtasks", "/change", "/tn", "WM Class Set", "/tr", `powershell -NoProfile -ExecutionPolicy Bypass -File ${env("WM_CLASS_SET")} ${value}`]);
      const r = sh(["schtasks", "/run", "/tn", "WM Class Set"]);
      Bun.sleepSync(5000);
      fact(step, { change: c.code, run: r.code, now: classNow() });
    };
    const classNow = (): string => { sh(["schtasks", "/run", "/tn", "WM Class Get"]); Bun.sleepSync(3000); try { return brief(readFileSync(env("WM_CLASS_GET_OUT"), "utf8"), 300); } catch { return "unread"; } };
    const repairStatus = () => { try { return JSON.parse(readFileSync(winfspRepairStatusPath(pool), "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>; } catch { return null; } };

    // 1. As setup left it.
    fact("record", brief(readFileSync(join(pool, "winfsp.json"), "utf8"), 900));
    await fenced("safe", "runs");
    // 2. The sandbox account can't start, change or replace the repair task or its script.
    const t1 = await pwshFenced("pool.runTask", `schtasks /run /tn '${task}' 2>&1; "exit=$LASTEXITCODE"`);
    const t2 = await pwshFenced("pool.changeTask", `schtasks /change /tn '${task}' /disable 2>&1; "exit=$LASTEXITCODE"`);
    const t3 = await pwshFenced("pool.replaceScript", `try { Set-Content -LiteralPath '${winfspRepairScriptPath(pool)}' -Value 'x' -ErrorAction Stop; 'WROTE' } catch { 'refused: ' + $_.Exception.Message }`);
    const t4 = await pwshFenced("pool.deleteScript", `try { Remove-Item -LiteralPath '${winfspRepairScriptPath(pool)}' -ErrorAction Stop; 'DELETED' } catch { 'refused: ' + $_.Exception.Message }`);
    if (t1.includes("exit=0") || t2.includes("exit=0") || t3.includes("WROTE") || t4.includes("DELETED")) failures.push("a sandbox account touched the repair task or its script");
    fact("taskAfterPool", brief(sh(["schtasks", "/query", "/tn", task, "/fo", "list"]).out, 300));

    // 3. WinFsp removed and installed again: a new driver service, without MOSS's deny. The next command heals with no prompt.
    unload();
    const x = sh(["msiexec", "/x", env("WM_MSI"), "/qn", "/norestart"]);
    const i = sh(["msiexec", "/i", env("WM_MSI"), "/qn", "/norestart"]);
    const svc = ps("(Get-CimInstance Win32_SystemDriver | Where-Object { $_.Name -like 'WinFsp*' } | Select-Object -First 1).Name").out.trim();
    const sdNew = sh(["sc.exe", "sdshow", svc]).out.trim();
    writeFileSync(join(env("RUNNER_TEMP") || moss, "wm-service-after-reinstall.txt"), `${svc} ${sdNew}`);
    fact("reinstall", { uninstall: x.code, install: i.code, service: svc, sd: sdNew });
    await fenced("heal", "runs");
    fact("heal.repairStatus", repairStatus());

    // 4. A foreign class value that lets the sandbox accounts in: the repair changes nothing; every command is refused.
    const original = env("WM_CLASS_ORIGINAL");
    // The check starts the repair at most once a minute: the next step needs a repair of its own.
    Bun.sleepSync(61_000);
    setClass("O:SYG:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;WD)", "foreign.set");
    unload();
    await fenced("foreign", "refused");
    const rs = repairStatus();
    fact("foreign.repairStatus", rs);
    if (rs?.outcome !== "foreign") failures.push("the repair did something with a foreign value");
    fact("foreign.classAfter", classNow());

    // 5. A foreign value that keeps the sandbox accounts out: commands run; live folders can't (the person is out too).
    setClass("O:SYG:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)", "foreignSafe.set");
    unload();
    await fenced("foreignSafe", "runs");
    fact("foreignSafe.check", brief(sh([env("WM_HELPER"), "--check-devices", env("WM_GROUP"), "--load"]).out, 900));

    // 6. WinFsp's own value back (the bytes Windows wrote): the repair stamps again.
    Bun.sleepSync(61_000);
    setClass(original, "back.set");
    unload();
    await fenced("back", "runs");
    fact("back.repairStatus", repairStatus());

    // 7. WinFsp's launcher: a registered file system that runs as SYSTEM and that anyone may start (WinFsp's Developer
    //    feature's memfs): refused, naming it; the same one run as its caller: runs.
    const dev = sh(["msiexec", "/i", env("WM_MSI"), "/qn", "/norestart", "ADDLOCAL=F.Main,F.User,F.Developer"]);
    fact("developer", { install: dev.code, memfs64: brief(ps("Get-ItemProperty 'HKLM:\\SOFTWARE\\WOW6432Node\\WinFsp\\Services\\memfs64' | Select-Object Security,RunAs | ConvertTo-Json -Compress").out, 300) });
    await fenced("launcher", "refused");
    // Every file system the Developer feature registers (memfs32, memfs64, memfs-a64, memfs-dotnet, ...) set to run as its caller.
    fact("launcherAsCaller.set", brief(ps("Get-ChildItem 'HKLM:\\SOFTWARE\\WOW6432Node\\WinFsp\\Services' | ForEach-Object { Set-ItemProperty -LiteralPath $_.PSPath -Name RunAs -Value '.'; $_.PSChildName }").out, 300));
    // The check's last look is cached for 2 s.
    Bun.sleepSync(2500);
    await fenced("launcherAsCaller", "runs");
    ps("Get-ChildItem 'HKLM:\\SOFTWARE\\WOW6432Node\\WinFsp\\Services' | ForEach-Object { Remove-ItemProperty -LiteralPath $_.PSPath -Name RunAs -ErrorAction SilentlyContinue }");

    fact("failures", failures);
    expect(failures).toEqual([]);
  }, 3_000_000);
});
