// MOSS's own questions to git about where a project's root is (`agent/memory-dir.ts`, `runtime-sdk/git-top.ts`).
import { gitProgram } from "./git-program";
import { programAnswer, type ProgramAnswer } from "./program-answer";

/** Git gave no answer in time. That is not "no repository": nobody makes up a root in its place, and nothing is remembered, so the next question asks again.
 *  A made-up one couldn't widen trust (every root but a registered worktree's contains the folder, and trust goes downward, so the folder had it already), but
 *  under the folder alone a trusted repository's own deny rules wouldn't be read, and its memory would be filed in the wrong place. */
export class GitSlow extends Error {
  constructor(ms: number) {
    super(`git gave no answer in ${ms / 1000} s`);
    this.name = "GitSlow";
  }
}

/** For a caller that takes any other failure for "not a project": this one it passes on. */
export function passOnSlow(err: unknown): void {
  if (err instanceof GitSlow) throw err;
}

/** Under the 60 s after which a start without its keys is refused anyway (`project-keys.ts`), so whatever came in time before still does. */
const LIMIT_MS = 45_000;
interface Seam { command?: readonly string[]; limitMs?: number; asked?: (args: readonly string[]) => void }
let seam: Seam = {};
/** Tests: another program in git's place, a shorter limit, and a word each time git is asked on this thread; none puts them back. */
export function setGitAskForTests(o: Seam = {}): void {
  seam = o;
}

/** One blocking question to git. Throws `GitSlow` past its limit; no git at all is an answer (`code` null), as ever. */
export function askGit(args: readonly string[]): ProgramAnswer {
  seam.asked?.(args);
  const limitMs = seam.limitMs ?? LIMIT_MS;
  const [command, ...first] = seam.command ?? [gitProgram()];
  const r = programAnswer(command!, [...first, ...args], { limitMs });
  if (r.late === true) throw new GitSlow(limitMs);
  return r;
}
