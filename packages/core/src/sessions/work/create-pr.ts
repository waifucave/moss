// Making a pull request from a session's branch (`session.createPr`), on the person's press only: the branch is pushed with
// their own git, and the GitHub CLI makes it with their own sign-in. Nothing here is written by MOSS: the title and the text
// are the caller's, or the branch's own commits.
import { noRepository } from "../../platform/git-program";
import { ContractError } from "../../contracts/common";
import type { SessionPullRequest } from "@waifucave/moss-protocol";
import { personGit, readGit } from "./git";
import { type BranchAsk, type GhRunner } from "./github";
import type { PullRequests } from "./pulls";
import { comparisonOf, githubRemotesOf, repoOf, LAST_COMMIT, type Repo } from "./repo";

const refuse = (why: string) => new ContractError("refused", why);

/** What GitHub is asked about one branch: the remotes it could have a pull request in, and whose branch it is. */
export function asksOf(repo: Repo, branch: string): { ask: BranchAsk; sha: string }[] {
  // The trunk's own pull requests are other branches' (a fork's `main` is not this session's work).
  if (branch === repo.trunk?.branch) return [];
  const remotes = githubRemotesOf(repo);
  const pushed = repo.refs.find((r) => r.remote !== undefined && r.branch === branch && remotes.some((g) => g.remote === r.remote));
  if (pushed === undefined) return [];
  // Whose branch it is: the owners of the remotes that have it.
  const heads = [...new Set(remotes.filter((g) => repo.refs.some((r) => r.remote === g.remote && r.branch === branch)).map((g) => g.owner))];
  return remotes.slice(0, 2).map((r) => ({ ask: { owner: r.owner, name: r.name, branch, heads }, sha: pushed.sha }));
}

/** Whether a pull request could be made from where the folder is: a branch of its own, with commits, on GitHub. */
export async function couldCreatePr(dir: string, repo: Repo): Promise<boolean> {
  return repo.branch !== undefined && repo.trunk !== undefined && repo.branch !== repo.trunk.branch && githubRemotesOf(repo).length > 0 && (await commitsOf(dir, repo)).length > 0;
}

/** The branch's own commits, oldest first, by their first lines. */
async function commitsOf(dir: string, repo: Repo, base?: string): Promise<string[]> {
  const c = await comparisonOf(dir, repo, { target: LAST_COMMIT, ...(base === undefined ? (repo.trunk === undefined ? {} : { base: repo.trunk.branch }) : { base }) });
  if (c?.to === undefined || c.from === c.to) return [];
  return (await readGit(dir, ["log", "--reverse", "--max-count=100", "--format=%s", `${c.from}..${c.to}`]))?.out.split("\n").map((l) => l.trim()).filter((l) => l !== "") ?? [];
}

export async function createPr(dir: string, o: { title?: string; body?: string; base?: string; draft?: boolean; sessionTitle?: string }, x: { gh: GhRunner; pulls: PullRequests }): Promise<SessionPullRequest> {
  const repo = await repoOf(dir);
  if (repo === undefined) throw refuse(noRepository("This session's folder isn't a git repository."));
  const remotes = githubRemotesOf(repo);
  const home = remotes[0];
  if (home === undefined) throw refuse("This repository isn't on GitHub.");
  if (repo.branch === undefined) throw refuse("This folder isn't on a branch. Switch to one first.");
  if (repo.trunk === undefined) throw refuse("There is no main branch to ask for the changes to go to.");
  const base = o.base ?? repo.trunk.branch;
  if (repo.branch === base) throw refuse(`The folder is on ${base} itself. Switch to a new branch first.`);
  // A base is a branch the remote has.
  if (!repo.refs.some((r) => r.remote !== undefined && r.branch === base)) throw refuse(`GitHub has no branch called ${base}.`);
  const commits = await commitsOf(dir, repo, o.base);
  if (commits.length === 0) throw refuse(`Nothing is committed on ${repo.branch} yet. Commit the changes first.`);
  if (!await x.pulls.signedIn()) throw refuse("You aren't signed in to GitHub on that environment. Run gh auth login there once.");

  const branch = repo.branch;
  const push = await personGit(dir, ["push", "--no-progress", "-u", home.remote, `refs/heads/${branch}:refs/heads/${branch}`]);
  if (!push.ok) {
    throw refuse(/non-fast-forward|fetch first|\[rejected\]/i.test(push.err) ? `GitHub has newer commits on ${branch}. Pull them first.`
      : /hook declined|pre-push/i.test(push.err) ? `A check of the repository refused ${branch}, so it wasn't published.`
      : `${branch} couldn't be published to GitHub. Try git push in that folder to see why.`);
  }

  // A fork's pull request goes to the repository it came from, where that is set up as `upstream`.
  const to = remotes.find((r) => r.remote === "upstream") ?? home;
  const head = to === home ? branch : `${home.owner}:${branch}`;
  const title = o.title ?? (commits.length === 1 ? commits[0]! : (o.sessionTitle ?? commits[0]!));
  const body = o.body ?? (commits.length === 1 ? "" : commits.map((c) => `- ${c}`).join("\n"));
  const made = await x.gh(["pr", "create", "--repo", `${to.owner}/${to.name}`, "--head", head, "--base", base, "--title", title.slice(0, 300), "--body-file", "-", ...(o.draft === true ? ["--draft"] : [])], { input: body, cwd: dir, timeoutMs: 60_000 });
  const url = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(`${made.out}\n${made.err}`);
  // One that is there already is what the person asked for.
  if (url === null || (!made.ok && !/already exists/i.test(made.err))) {
    throw refuse(/must be a collaborator|permission|HTTP 403|not accessible/i.test(made.err) ? `${branch} is published, but your GitHub sign-in can't make a pull request in ${to.owner}/${to.name}.` : `${branch} is published, but GitHub didn't make the pull request. Try again in a moment.`);
  }
  const number = Number(url[2]);
  const after = await repoOf(dir);
  const asks = after === undefined ? [] : asksOf(after, branch);
  const mine = asks.find((a) => `${a.ask.owner}/${a.ask.name}`.toLowerCase() === url[1]!.toLowerCase());
  const found = mine === undefined ? undefined : (await x.pulls.askNow(mine.ask, mine.sha)).find((p) => p.number === number);
  if (found !== undefined) return publicPr(found);
  return { number, repo: url[1]!, title: title.slice(0, 300), url: url[0], state: o.draft === true ? "draft" : "open" };
}

/** A pull request as a client gets it. */
export function publicPr(p: SessionPullRequest): SessionPullRequest {
  return { number: p.number, repo: p.repo, title: p.title, url: p.url, state: p.state, ...(p.checks === undefined ? {} : { checks: p.checks }), ...(p.counts === undefined ? {} : { counts: p.counts }), ...(p.added === undefined ? {} : { added: p.added }), ...(p.removed === undefined ? {} : { removed: p.removed }) };
}
