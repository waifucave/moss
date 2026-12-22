import { spawnSync } from "node:child_process";

export interface RemoveRunFolder {
  root: string;
  platform: string;
  rm: (path: string, opts: { recursive: true; force: true; maxRetries?: number; retryDelay?: number }) => void;
  processesUnder: (root: string) => string[];
  mountedUnder: (root: string) => string[];
}

/** Removes the run's folder; returns why it was left behind, or undefined. On Windows a file a process has just let go of can stay busy
 *  for a moment, so the removal retries (Node's own retries on EBUSY, EPERM and ENOTEMPTY) and a final failure names the busy file and
 *  the processes (name and pid only) whose program is under the folder. */
export function removeRunFolder(o: RemoveRunFolder): string | undefined {
  const win = o.platform === "win32";
  try {
    o.rm(o.root, win ? { recursive: true, force: true, maxRetries: 20, retryDelay: 250 } : { recursive: true, force: true });
    return undefined;
  } catch (err) {
    const e = err as { code?: string; path?: string };
    const said = e.code ?? String(err).slice(0, 80);
    if (win) {
      const procs = o.processesUnder(o.root);
      return `the run's folder ${o.root} couldn't be removed (${said}${e.path === undefined ? "" : `; busy: ${e.path}`}); processes under it: ${procs.join(" | ") || "none"}`;
    }
    return `the run's folder ${o.root} couldn't be removed (${said}); mounted under it: ${o.mountedUnder(o.root).join(" | ") || "nothing"}`;
  }
}

/** Names and pids of the processes whose program file is under `root` (Windows). The folder goes in through the environment. */
export function windowsProcessesUnder(root: string): string[] {
  const script = "$r = $env:MOSS_ACC_ROOT.TrimEnd('\\') + '\\'; Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($r, [System.StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { \"$($_.Name) $($_.ProcessId)\" }";
  try {
    const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", env: { ...process.env, MOSS_ACC_ROOT: root }, timeout: 20_000 });
    return (r.stdout ?? "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
  } catch { return []; }
}
