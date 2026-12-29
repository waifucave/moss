// The `moss` command as a person starts it, from source, on a temporary home with no engine in it.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface CliRunResult { code: number; out: string; err: string; home: string; cwd: string }

const MAIN = join(import.meta.dir, "..", "..", "src", "main.ts");

/** Runs one command to its end; `home` and `cwd` are fresh folders unless given. */
export async function runCli(args: readonly string[], o: { home?: string; cwd?: string; stdin?: string; env?: Record<string, string> } = {}): Promise<CliRunResult> {
  const home = o.home ?? mkdtempSync(join(tmpdir(), "moss-cli-home-"));
  const cwd = o.cwd ?? mkdtempSync(join(tmpdir(), "moss-cli-cwd-"));
  const proc = Bun.spawn([process.execPath, MAIN, ...args], {
    cwd, env: { ...process.env, MOSS_HOME: home, MOSS_NO_AUTOLAUNCH: "1", ...o.env },
    stdin: new Blob([o.stdin ?? ""]), stdout: "pipe", stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  // The line every test process prints about its own keychain service is not the command's.
  return { code, out, err: err.split("\n").filter((l) => !l.startsWith("[keychain]")).join("\n"), home, cwd };
}
