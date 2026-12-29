// Switching a session's folder to another branch, for the person's press only (`session.switchBranch`). git does it, as it
// does in their terminal, without any option that throws work away: what isn't committed comes along, and where it can't,
// git changes nothing and the refusal says why in plain words. A file git ignores counts as work too (`--no-overwrite-ignore`).
import { noRepository } from "../../platform/git-program";
import { ContractError } from "../../contracts/common";
import { personGit, readGit } from "./git";
import { branchesOf, repoOf } from "./repo";

const refuse = (why: string) => new ContractError("refused", why);

/** The files git listed (each on a line of its own after a tab), as a short list. */
function filesIn(said: string): string {
  const all = said.split("\n").filter((l) => l.startsWith("\t")).map((l) => l.trim()).filter((l) => l !== "");
  if (all.length === 0) return "";
  return `: ${all.slice(0, 3).join(", ")}${all.length > 3 ? ` and ${all.length - 3} more` : ""}`;
}

/** Why git didn't switch, said to the person. Nothing changed in any of these. */
export function switchRefusal(said: string, branch: string): string {
  if (/untracked working tree files would be (overwritten|removed)/i.test(said)) return `${branch} has files that would replace ones here that git doesn't track${filesIn(said)}. Nothing changed. Move or commit them first.`;
  if (/would be overwritten|commit your changes or stash/i.test(said)) return `Changes you haven't committed don't fit ${branch}${filesIn(said)}. Nothing changed. Commit them first.`;
  if (/already (used by|checked out)/i.test(said)) return `${branch} is open in another folder, and git keeps a branch in one folder at a time.`;
  const doing = /cannot switch branch (?:while|in the middle of an?) ([a-z-]+)|resolve your current index/i.exec(said);
  if (doing) return `${doing[1] === undefined || /merg/i.test(doing[1]) ? "A merge" : "Another git step"} is under way in this folder. Nothing changed. Finish it first.`;
  if (/index\.lock|unable to create .*\.lock/i.test(said)) return "git is busy in this folder. Nothing changed. Try again in a moment.";
  if (/invalid reference|not a commit|did not match/i.test(said)) return `${branch} isn't there any more.`;
  return `git didn't switch to ${branch}. Nothing changed.`;
}

/** Switches `dir` to `branch`, or makes it from where the folder is. Resolves with the branch it is on. */
export async function switchBranch(dir: string, branch: string, create = false): Promise<{ branch: string }> {
  const repo = await repoOf(dir);
  if (repo === undefined) throw refuse(noRepository("This session's folder isn't a git repository."));
  const listed = branchesOf(repo).find((b) => b.name === branch);
  let args: string[];
  if (create) {
    if (listed !== undefined) throw refuse(`There is already a branch called ${branch}.`);
    if (branch.startsWith("-") || (await readGit(dir, ["check-ref-format", "--branch", branch])) === undefined) throw refuse("git doesn't take that as a branch name.");
    args = ["-c", branch];
  } else {
    if (branch === repo.branch) return { branch };
    if (listed === undefined) throw refuse(`${branch} isn't there any more.`);
    if (listed.elsewhere) throw refuse(switchRefusal("already used by", branch));
    const remote = listed.remote ? repo.refs.find((r) => r.remote !== undefined && r.branch === branch) : undefined;
    args = remote === undefined ? ["--no-guess", branch] : ["--track", "-c", branch, remote.name];
  }
  const done = await personGit(dir, ["switch", "--no-progress", "--no-overwrite-ignore", ...args]);
  if (!done.ok) throw refuse(switchRefusal(done.err, branch));
  return { branch };
}
