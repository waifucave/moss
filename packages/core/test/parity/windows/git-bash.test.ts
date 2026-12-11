// Windows parity: Git Bash is found where the registry's GitForWindows InstallPath names it, and where the one setting
// (`gitBashPath` in settings.json) names it, when the two standard folders hold none. The runner has Git for Windows at
// `C:\Program Files\Git`. The shell is the one MOSS's hooks and its fence's Bash use (`windowsShells`, `windowsHookShell`);
// the run through it is the hook door (no sandbox: the fence's own setup is the windows-fence job's).
// Windows only (the parity job runs it on windows-latest).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { windowsShells } from "../../../src/fence/win-fenced";
import { RUN_AS_USER, windowsHookShell } from "../../../src/fence/spawn";

const win = process.platform === "win32";
const temps: string[] = [];
afterAll(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
};

/** Runs `fn` with the two standard Git folders' variables pointing at folders that hold no Git, and MOSS's home at a temp one. */
async function withoutStandardGit<T>(settings: Record<string, unknown> | undefined, fn: () => T | Promise<T>): Promise<T> {
  const empty = temp("parity-nogit-");
  const home = temp("parity-gitbash-home-");
  if (settings !== undefined) writeFileSync(join(home, "settings.json"), JSON.stringify({ schemaVersion: 3, ...settings }));
  const names = ["ProgramFiles", "LOCALAPPDATA", "MOSS_HOME"] as const;
  const saved = names.map((n) => process.env[n]);
  process.env.ProgramFiles = empty;
  process.env.LOCALAPPDATA = empty;
  process.env.MOSS_HOME = home;
  try {
    return await fn();
  } finally {
    names.forEach((n, i) => { if (saved[i] === undefined) delete process.env[n]; else process.env[n] = saved[i]!; });
  }
}

test.skipIf(!win)("Git Bash is found where the registry's GitForWindows InstallPath names it", async () => {
  await withoutStandardGit(undefined, async () => {
    const bash = windowsShells().bash;
    const hook = windowsHookShell();
    console.log(`[parity] git bash by registry: windowsShells=${bash} hookShell=${hook.shell}`);
    expect(bash?.toLowerCase()).toEndWith("\\git\\bin\\bash.exe");
    expect(hook.shell).toBe("git-bash");
    // And it is a working bash: the hook door runs a line through it.
    const out = await RUN_AS_USER.run({
      command: "echo parity-bash-ok", cwd: tmpdir(), timeoutMs: 20_000,
      env: { SystemRoot: process.env.SystemRoot ?? "C:\\Windows", PATH: process.env.Path ?? process.env.PATH ?? "" },
      who: { caller: { kind: "plugin", pluginId: "p" }, hook: "h" },
    });
    console.log(`[parity] git bash by registry ran: ${out.kind} ${out.kind === "exited" ? JSON.stringify(out.stdout.trim()) : ""}`);
    expect(out).toMatchObject({ kind: "exited", code: 0, shell: "git-bash" });
    expect(out.kind === "exited" && out.stdout.trim()).toBe("parity-bash-ok");
  });
}, 60_000);

test.skipIf(!win)("Git Bash is found where the setting names it", async () => {
  const mine = temp("parity-mygit-");
  mkdirSync(join(mine, "bin"), { recursive: true });
  writeFileSync(join(mine, "bin", "bash.exe"), "not a program: only its place is looked up");
  await withoutStandardGit({ gitBashPath: join(mine, "bin", "bash.exe") }, () => {
    const bash = windowsShells().bash;
    console.log(`[parity] git bash by setting: windowsShells=${bash}`);
    expect(bash?.toLowerCase()).toBe(join(mine, "bin", "bash.exe").toLowerCase());
  });
  // The folder of the install names it too.
  await withoutStandardGit({ gitBashPath: mine }, () => {
    const bash = windowsShells().bash;
    console.log(`[parity] git bash by setting (the folder): windowsShells=${bash}`);
    expect(bash?.toLowerCase()).toBe(join(mine, "bin", "bash.exe").toLowerCase());
  });
});
