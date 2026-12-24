// The canonical `git rev-parse --show-toplevel` of a folder: asked by `gitRootFor` (run-home-input.ts, cached there)
// and by the project keys' thread (project-keys-worker.ts), which seeds that cache off the loop. No cache here.
import { realpathSync } from "node:fs";
import { gitProgram } from "../platform/git-program";

/** The folder's real path (its spelling when it can't be resolved), the key `gitRootFor` keeps its answer under. */
export function gitTopKey(cwd: string): string {
  try { return realpathSync(cwd); } catch { return cwd; }
}

/** The folder's own git top, canonical, or null outside a repository (or with no git). Read-only. */
export function askGitTop(cwd: string): string | null {
  const key = gitTopKey(cwd);
  try {
    const p = Bun.spawnSync([gitProgram(), "-C", key, "rev-parse", "--show-toplevel"], { stdout: "pipe", stderr: "ignore" });
    const out = p.exitCode === 0 ? p.stdout.toString().trim() : "";
    if (out === "") return null;
    try { return realpathSync(out); } catch { return out; }
  } catch {
    return null;
  }
}
