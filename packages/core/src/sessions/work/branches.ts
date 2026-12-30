// Switching a session's folder to another branch, for the person's press only (`session.switchBranch`). git does it, as it
// does in their terminal, without any option that throws work away: what isn't committed comes along, and where it can't,
// git changes nothing and the refusal says why in plain words. A file git ignores counts as work too (`--no-overwrite-ignore`), and so
// do commits made on no branch: git would switch and leave them behind, so they are given a branch first.
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { ContractError } from "../../contracts/common";
import { personGit, readGit } from "./git";
import { branchesOf, repoOf, whyNoRepo } from "./repo";

const refuse = (why: string) => new ContractError("refused", why);

/** The files git listed (each on a line of its own after a tab), as a short list. */
function filesIn(said: string): string {
  const all = said.split("\n").filter((l) => l.startsWith("\t")).map((l) => l.trim()).filter((l) => l !== "");
  if (all.length === 0) return "";
  return `: ${all.slice(0, 3).join(", ")}${all.length > 3 ? ` and ${all.length - 3} more` : ""}`;
}

const unknown = (branch: string): string => `git didn't switch to ${branch}. Nothing changed.`;

/** Why git didn't switch, said to the person. Nothing changed in any of these. */
export function switchRefusal(said: string, branch: string): string {
  if (/untracked working tree files would be (overwritten|removed)/i.test(said)) return `${branch} has files that would replace ones here that git doesn't track${filesIn(said)}. Nothing changed. Move or commit them first.`;
  if (/would be overwritten|commit your changes or stash/i.test(said)) return `Changes you haven't committed don't fit ${branch}${filesIn(said)}. Nothing changed. Commit them first.`;
  if (/already (used by|checked out)/i.test(said)) return `${branch} is open in another folder, and git keeps a branch in one folder at a time.`;
  const doing = /cannot switch branch (?:while|in the middle of an?) ([a-z-]+)|resolve your current index/i.exec(said);
  if (doing) return `${doing[1] === undefined || /merg/i.test(doing[1]) ? "A merge" : "Another git step"} is under way in this folder. Nothing changed. Finish it first.`;
  if (/index\.lock|unable to create .*\.lock/i.test(said)) return "git is busy in this folder. Nothing changed. Try again in a moment.";
  if (/invalid reference|not a commit|did not match/i.test(said)) return `${branch} isn't there any more.`;
  if (/already exists|cannot lock ref .* exists/i.test(said)) return `${branch} can't be made: there is a branch of that name already, or one it can't stand beside.`;
  return unknown(branch);
}

/** What git shows of the folder that no commit has: whether a switch that failed left it as it was. */
const stateOf = async (dir: string): Promise<string | undefined> => {
  const r = await readGit(dir, ["status", "--porcelain=v1", "-z", "--untracked-files=normal"]);
  return r === undefined || r.cut ? undefined : r.out;
};

/** What a repository keeps while a step of more than one commit is under way: git switches to nothing then, not to a new branch either. (While bisecting it does.) */
const UNDER_WAY = ["rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD", "MERGE_HEAD"];

/** Switches `dir` to `branch`, or makes it from where the folder is. Resolves with the branch it is on. */
export async function switchBranch(dir: string, branch: string, create = false): Promise<{ branch: string }> {
  const repo = await repoOf(dir);
  if (repo === undefined) throw refuse(await whyNoRepo(dir) ?? "This session's folder isn't a git repository.");
  if (!create && branch === repo.branch) return { branch };
  for (const step of UNDER_WAY) if (await lstat(join(repo.gitDir, step)).then(() => true, () => false)) throw refuse(switchRefusal(`cannot switch branch while ${step === "MERGE_HEAD" ? "merging" : "rebasing"}`, branch));
  const listed = branchesOf(repo).find((b) => b.name === branch);
  const local = repo.refs.filter((r) => r.remote === undefined).map((r) => r.branch);
  // git keeps a branch as a file, and its name up to a slash as a folder.
  const beside = local.find((b) => branch.startsWith(`${b}/`) || b.startsWith(`${branch}/`));
  let args: string[];
  if (create) {
    if (listed !== undefined || local.includes(branch)) throw refuse(`There is already a branch called ${branch}.`);
    if (beside !== undefined) throw refuse(`There is a branch called ${beside}, and git can't keep ${branch} beside it. Choose another name.`);
    if (branch.startsWith("-") || (await readGit(dir, ["check-ref-format", "--branch", branch])) === undefined) throw refuse("git doesn't take that as a branch name.");
    args = ["-c", branch];
  } else {
    if (repo.branch === undefined && repo.head !== undefined) {
      // (Not a stash: it is let go once its changes are taken out, and its commits with it.)
      const alone = await readGit(dir, ["rev-list", "--max-count=1", repo.head, "--not", "--exclude=HEAD", "--exclude=refs/stash", "--all"]);
      if (alone === undefined) throw refuse("git couldn't say whether a branch holds the commits made here, so the folder stays where it is. Make a new branch here first, then switch.");
      if (alone.out.trim() !== "") throw refuse("The commits made here are on no branch: to keep them, make a new branch here first, then switch.");
    }
    if (listed === undefined) throw refuse(repo.unread ? "git couldn't read this repository's branches: one of them is broken, perhaps. Nothing changed. git fsck there says which." : `${branch} isn't there any more.`);
    if (listed.elsewhere) throw refuse(switchRefusal("already used by", branch));
    // git writes the files first and finds only then that it can't make the branch.
    if (listed.remote && beside !== undefined) throw refuse(`There is a branch called ${beside} here, and git can't keep ${branch} beside it. Nothing changed. Rename or remove ${beside} first.`);
    const remote = listed.remote ? repo.refs.find((r) => r.remote !== undefined && r.branch === branch) : undefined;
    args = remote === undefined ? ["--no-guess", branch] : ["--track", "-c", branch, remote.name];
  }
  const before = await stateOf(dir);
  const done = await personGit(dir, ["switch", "--no-progress", "--no-overwrite-ignore", ...args]);
  if (!done.ok) {
    // A program the repository runs after a switch may fail or never end: git has switched by then.
    if ((await repoOf(dir))?.branch === branch) return { branch };
    const why = switchRefusal(done.err, branch);
    // What it was before isn't known: then neither is whether it is still so.
    if (before === undefined) throw refuse(`${why.replace(" Nothing changed.", "")} The folder couldn't be read before, so look at its changes before you go on.`);
    if (await stateOf(dir) !== before) {
      throw refuse(`git stopped on the way to ${branch}: the folder is still ${repo.branch === undefined ? "where it was" : `on ${repo.branch}`}, and files of ${branch} may be among its changes. git stash -u there puts all changes aside, where nothing is lost.`);
    }
    throw refuse(why);
  }
  return { branch };
}
