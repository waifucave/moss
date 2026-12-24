// Which git MOSS runs for itself. On a Mac `/usr/bin/git` is a stand-in of Apple's: when it has forgotten where the real one lies (a new Xcode, an emptied
// temp folder) it starts `xcodebuild` twice to ask, which takes seconds, and with no developer tools it opens their installer. The real one lies in the
// developer folder the person chose, so it is run from there. Any other git the person has first in their PATH is theirs and is run as it is.
import { accessSync, constants, readlinkSync } from "node:fs";
import { join } from "node:path";

const APPLES = "/usr/bin/git", ASKED_AGAIN_MS = 60_000;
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
  const folders = [w.developer, w.link("/var/db/xcode_select_link"), "/Applications/Xcode.app/Contents/Developer", "/Library/Developer/CommandLineTools"];
  return folders.filter((d) => d !== undefined && d !== "").map((d) => join(d!, "usr", "bin", "git")).find((f) => w.runs(f)) ?? "git";
}

let found: { at: number; path: string | undefined; program: string } | undefined;
/** The program of MOSS's own git commands. */
export function gitProgram(): string {
  const now = Date.now();
  if (found === undefined || found.path !== process.env.PATH || now - found.at > ASKED_AGAIN_MS) found = { at: now, path: process.env.PATH, program: findGit(here()) };
  return found.program;
}
