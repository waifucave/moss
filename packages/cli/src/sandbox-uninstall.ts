// `moss-core sandbox uninstall`: what the last app's uninstaller runs (fence/win-uninstall.ts has the logic; this is the machine's side of it), as the
// person; with `--owner <SID>` its elevated half, which it starts itself through Windows' one prompt.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export async function runSandboxUninstallCommand(rest: readonly string[]): Promise<number> {
  const core = await import("@waifucave/moss-core");
  const programFiles = process.env.ProgramFiles ?? "C:\\Program Files", programData = process.env.ProgramData ?? "C:\\ProgramData";
  /** A program's lines handed on as they are, and its exit code. */
  const lines = async (argv: readonly string[], say: (line: string) => void): Promise<number> => {
    const proc = Bun.spawn([...argv], { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, env: process.env });
    const pump = async (s: ReadableStream<Uint8Array>): Promise<void> => { for (const line of (await new Response(s).text()).split(/\r?\n/)) if (line !== "") say(line); };
    await Promise.all([pump(proc.stdout), pump(proc.stderr)]);
    return proc.exited;
  };
  const say = (line: string): void => console.log(line);
  if (rest.includes("--owner")) {
    const arch = core.srtWinArch();
    return core.runSandboxUninstall(rest, {
      elevated: async () => (await lines(core.NET_SESSION_PROBE, () => {}).catch(() => 1)) === 0,
      selfPath: process.execPath, programFiles, programData,
      problemOf: (p) => core.launcherProblem(p, arch),
      runRemove: (engine, to) => lines([engine, "sandbox", "remove"], to),
      say,
    });
  }
  const { existsSync } = await import("node:fs");
  const ownerSid = core.currentUserSid();
  const homes = join(homedir(), ".moss", "bin", "daemon", "moss-core.exe");
  const folder = mkdtempSync(join(tmpdir(), "moss-sandbox-uninstall-"));
  const logFile = join(folder, "elevated.log");
  try {
    return await core.uninstallSandbox({
      ownerSid, programFiles, programData, execPath: process.execPath, logFile,
      finishWith: existsSync(homes) || ownerSid === null ? homes : join(core.sandboxPlaces(programFiles, programData, ownerSid).copy, "moss-core.exe"),
      exists: existsSync,
      forget: () => lines([process.execPath, "sandbox", "forget"], say),
      startElevated: core.startElevatedForReal,
      readLog: () => { try { return readFileSync(logFile, "utf8"); } catch { return ""; } },
      say,
    });
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
