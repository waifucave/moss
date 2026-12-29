// Which git MOSS runs for itself. On a Mac `/usr/bin/git` is a stand-in of Apple's: when it has forgotten where the real one lies (a new Xcode, an emptied
// temp folder) it starts `xcodebuild` twice to ask, which takes seconds, and with no developer tools it opens their installer. The real one lies in the
// developer folder the person chose, so it is run from there. Any other git the person has first in their PATH is theirs and is run as it is.
import { accessSync, constants, readlinkSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const APPLES = "/usr/bin/git", TOOLS = "/Library/Developer/CommandLineTools", ASKED_AGAIN_MS = 60_000;
export interface GitWorld { platform: string; /** The first git of the PATH. */ first: string | undefined; developer: string | undefined; runs(file: string): boolean; link(file: string): string | undefined }

// (The PATH in force now, said by name: the engine takes the person's own over as it starts, and `Bun.which` alone looks in the one before it.)
const here = (): GitWorld => ({
  platform: process.platform, first: Bun.which("git", { PATH: process.env.PATH ?? "" }) ?? undefined, developer: process.env.DEVELOPER_DIR,
  runs: (file) => { try { accessSync(file, constants.X_OK); return true; } catch { return false; } },
  link: (file) => { try { return readlinkSync(file); } catch { return undefined; } },
});

export function findGit(w: GitWorld): string {
  if (w.platform !== "darwin") return "git";
  // (By its whole path: a program started with no environment of its own is looked for in the PATH the engine began with, not in this one.)
  if (w.first !== undefined && w.first !== APPLES) return w.first;
  // (As Apple's own does: the variable, the person's choice, then where the tools lie by default.)
  const folders = [w.developer, w.link("/var/db/xcode_select_link"), "/Applications/Xcode.app/Contents/Developer", TOOLS];
  return folders.filter((d) => d !== undefined && d !== "").map((d) => join(d!, "usr", "bin", "git")).find((f) => w.runs(f))
    // Only the stand-in is there: run, it opens Apple's installer over whatever the person is doing. The tools' own place instead: nothing is there until they
    // are installed, which every caller takes for "no git", and the real one is found there afterwards.
    ?? (w.first === APPLES ? join(TOOLS, "usr", "bin", "git") : "git");
}

let found: { at: number; path: string | undefined; program: string } | undefined;
/** The program of MOSS's own git commands. */
export function gitProgram(): string {
  const now = Date.now();
  if (found === undefined || found.path !== process.env.PATH || now - found.at > ASKED_AGAIN_MS) found = { at: now, path: process.env.PATH, program: findGit(here()) };
  return found.program;
}

/** Whether there is a git to run at all. */
export function gitIsHere(program: string = gitProgram()): boolean {
  return isAbsolute(program) ? here().runs(program) : Bun.which(program, { PATH: process.env.PATH ?? "" }) !== null;
}

/** What to say where a folder has no repository MOSS could read: `said`, unless it is git that isn't here (then nothing is known of the folder). */
export function noRepository(said: string, there: boolean = gitIsHere()): string {
  return there ? said : "Git isn't installed on this environment. Install it from git-scm.com, then try again.";
}

/** The same git for the questions the agent runtime asks git itself (where a session's instruction files end, its git status, worktrees), as its option.
 *  Empty where none was found by its place: the runtime then runs the PATH's, as ever. An agent's own `git` in a command is the PATH's either way. */
export function runtimeGit(program: string = gitProgram()): { gitProgram?: string } {
  return isAbsolute(program) ? { gitProgram: program } : {};
}
