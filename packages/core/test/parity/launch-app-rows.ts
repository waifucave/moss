// Shared by the launchApp rows of the Windows and Linux parity folders: a record under a throwaway home, and a spawn that
// notes what it was asked to start (and starts it for real when `real` is given).
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { launchApp } from "../../src/host/world";

export function homeWithRecord(program: "moss" | "code", bundlePath: string): string {
  const home = mkdtempSync(join(tmpdir(), "moss-l13-launch-"));
  mkdirSync(join(home, "apps"), { recursive: true });
  writeFileSync(join(home, "apps", `${program}.json`), JSON.stringify({ record: 1, program, bundlePath, release: "1.0.0", carries: { engine: true, host: true }, seenAt: Date.now() }));
  return home;
}

export async function launch(os: "win32" | "linux", home: string, program: "moss" | "code", real = false): Promise<{ started: string[]; lines: string[]; child?: ChildProcess }> {
  const started: string[] = [], lines: string[] = [];
  let child: ChildProcess | undefined;
  // `spawn` is the launcher's start seam; the cast keeps this file compiling against a launcher that has none yet.
  const spawn = (cmd: string, args: readonly string[], opts: object): ChildProcess => {
    started.push(cmd);
    if (real) { child = nodeSpawn(cmd, args as string[], opts); return child; }
    return nodeSpawn(process.execPath, ["--version"], { stdio: "ignore" });
  };
  await launchApp({ home, os, run: async () => ({ ok: true, code: 0, out: "" }), log: (l: string) => lines.push(l), spawn } as unknown as Parameters<typeof launchApp>[0], program);
  return { started, lines, ...(child !== undefined ? { child } : {}) };
}
