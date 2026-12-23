// The Electron binary for a run: electron's own install.js fetches it from GitHub's release host, or takes it from electron's cache. That host answers 503, or 403 for a
// moment, now and then on a shared runner (run 51323301951: refused three times within half a second, before any row ran). So a try that failed is made again after a
// pause, twice at most. What is still refused then is an error, with the host's words.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** The pauses before the second and the third try. */
export const ELECTRON_PAUSES_MS: readonly number[] = [20_000, 60_000];

export interface InstallTry { ok: boolean; said: string }

/** Tries until one goes through, with a pause before each further one; throws the last refusal's words. */
export function withPauses(once: () => InstallTry, say: (line: string) => void, pause: (ms: number) => void = Bun.sleepSync): void {
  let got = once();
  for (const ms of ELECTRON_PAUSES_MS) {
    if (got.ok) return;
    say(`the Electron binary was not fetched (${got.said.split("\n")[0]!.slice(0, 200)}); once more in ${ms / 1000} s`);
    pause(ms);
    got = once();
  }
  if (!got.ok) throw new Error(`electron's install.js failed: ${got.said.slice(0, 300)}`);
}

/** Runs the package's install.js (`pkgDir`: electron's folder) until its binary is there. */
export function installElectron(pkgDir: string, say: (line: string) => void): void {
  withPauses(() => {
    const r = spawnSync(process.execPath, [join(pkgDir, "install.js")], { cwd: pkgDir, encoding: "utf8", timeout: 600_000 });
    return { ok: r.status === 0 && existsSync(join(pkgDir, "path.txt")), said: (r.stderr ?? "").trim() };
  }, say);
}
