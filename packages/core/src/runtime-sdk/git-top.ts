// The canonical `git rev-parse --show-toplevel` of a folder: asked by `gitRootFor` (run-home-input.ts, cached there)
// and by the project keys' thread (project-keys-worker.ts), which seeds that cache off the loop. No cache here.
import { realpathSync } from "node:fs";
import { gitProgram } from "../platform/git-program";
import { programAnswer } from "../platform/program-answer";

/** The folder's real path (its spelling when it can't be resolved), the key `gitRootFor` keeps its answer under. */
export function gitTopKey(cwd: string): string {
  try { return realpathSync(cwd); } catch { return cwd; }
}

/** As long as the agent runtime gives git for the same question (`projectInstructionRoot`): its start alone took 5.5 s on a Windows runner. */
const GIT_TOP_LIMIT_MS = 20_000;

/** The folder's own git top, canonical, or null outside a repository (or with no git). Read-only. */
export function askGitTop(cwd: string): string | null {
  const key = gitTopKey(cwd);
  try {
    const p = programAnswer(gitProgram(), ["-C", key, "rev-parse", "--show-toplevel"], { limitMs: GIT_TOP_LIMIT_MS });
    const out = p.code === 0 ? p.stdout.trim() : "";
    if (out === "") return null;
    try { return realpathSync(out); } catch { return out; }
  } catch {
    return null;
  }
}
