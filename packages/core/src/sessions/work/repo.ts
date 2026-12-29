// A coding session's repository as its folder says it, and what its changes are compared with. Read only (`readGit`): the
// names a client may pick (a base, a target, a branch) are always looked up in this list, so a word a client sends never
// reaches git as a revision or an option.
import { lstat, readFile, stat } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import type { SessionBranch } from "@waifucave/moss-protocol";
import { personGit, readGit } from "./git";

/** git's empty tree: the base of a repository with no commits yet. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
export const WORKING_TREE = "working tree";
export const LAST_COMMIT = "last commit";
export const TARGETS = [WORKING_TREE, LAST_COMMIT] as const;
export const BASES_MAX = 64;

interface Ref {
  /** `main` for a local branch, `origin/main` for a remote's. */
  name: string;
  ref: string;
  sha: string;
  remote?: string;
  /** The branch name without its remote. */
  branch: string;
  /** The folder that has it checked out, when one does. */
  at?: string;
  /** When its last commit was made, seconds. */
  when: number;
}

export interface Repo {
  /** The repository's own folder. */
  top: string;
  gitDir: string;
  /** The folder is a linked worktree of the repository. */
  worktree?: boolean;
  /** The commit the folder is on; none before the first. */
  head?: string;
  /** The branch it is on; none on a detached commit. */
  branch?: string;
  refs: readonly Ref[];
  /** git couldn't list them (a broken one, say): `refs` holds none, which says nothing of what is there. */
  unread?: true;
  remotes: readonly { name: string; url: string }[];
  /** The branch the others leave from (`main`), the remote's copy where there is one. */
  trunk?: Ref;
}

const line = async (dir: string, args: string[]): Promise<string | undefined> => (await readGit(dir, args))?.out.trim() || undefined;

/** `HEAD` as git wrote it: the branch it is on, or the commit itself. Undefined where only git can say (another store of refs, a link, no file). */
async function headOf(gitDir: string): Promise<{ branch: string } | { commit: string } | undefined> {
  const file = join(gitDir, "HEAD");
  const text = await lstat(file).then((st) => (st.isFile() ? readFile(file, "utf8") : undefined)).catch(() => undefined);
  const branch = /^ref: refs\/heads\/([^\s].*?)\s*$/.exec(text ?? "")?.[1];
  if (branch !== undefined) return branch === ".invalid" ? undefined : { branch };
  const commit = /^([0-9a-f]{40}|[0-9a-f]{64})\s*$/.exec(text ?? "")?.[1];
  return commit === undefined ? undefined : { commit };
}

/** The readings under way, by folder, and the one that follows for whoever asked meanwhile. */
const readings = new Map<string, { now: Promise<Repo | undefined>; next?: Promise<Repo | undefined> }>();

/** The repository `dir` is in, or undefined for a folder with none. Several that ask at the same time share a reading, and always one that began after they
 *  asked, so it holds what was done just before: each is a handful of programs, and on Windows each program takes its time to start. */
export function repoOf(dir: string): Promise<Repo | undefined> {
  const r = readings.get(dir);
  if (r === undefined) {
    const now = readRepo(dir);
    const entry: { now: Promise<Repo | undefined>; next?: Promise<Repo | undefined> } = { now };
    readings.set(dir, entry);
    const over = () => { if (entry.next === undefined && readings.get(dir) === entry) readings.delete(dir); };
    now.then(over, over);
    return now;
  }
  return r.next ??= r.now.catch(() => undefined).then(() => { readings.delete(dir); return repoOf(dir); });
}

/** Why `repoOf` found no repository in a folder, where that is another reason than there being none: then undefined. */
export async function whyNoRepo(dir: string): Promise<string | undefined> {
  if (!await stat(dir).then((s) => s.isDirectory(), () => false)) return "This folder isn't there any more.";
  const said = await personGit(dir, ["rev-parse", "--git-dir"], 15_000);
  if (said.missing === true) return "git isn't installed on this environment. Install it there first.";
  return /dubious ownership|unsafe repository/i.test(said.err) ? "git doesn't read this folder: it belongs to another user of this environment." : undefined;
}

async function readRepo(dir: string): Promise<Repo | undefined> {
  const where = (await readGit(dir, ["rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"]))?.out.split("\n");
  if (where === undefined || !where[0] || !where[1]) return undefined;
  const at = await headOf(where[1]);
  const [listed, urls] = await Promise.all([
    readGit(dir, ["for-each-ref", "--sort=-committerdate", "--count=2000", "--format=%(refname)%00%(objectname)%00%(symref)%00%(worktreepath)%00%(committerdate:unix)", "refs/heads", "refs/remotes"]),
    readGit(dir, ["config", "--local", "--get-regexp", "^remote\\..*\\.url$"]),
  ]);
  const branch = at === undefined ? await line(dir, ["symbolic-ref", "-q", "--short", "HEAD"]) : "branch" in at ? at.branch : undefined;
  // The commit of the branch it is on stands in the list; git is asked for one that isn't there (a branch with no commit yet, or past the list's end).
  const ofBranch = branch === undefined ? undefined : listed?.out.split("\n").find((l) => l.startsWith(`refs/heads/${branch}\0`))?.split("\0")[1];
  const head = at !== undefined && "commit" in at ? at.commit : ofBranch || await line(dir, ["rev-parse", "--verify", "-q", "HEAD"]);
  const remotes: { name: string; url: string }[] = [];
  for (const l of urls?.out.split("\n") ?? []) {
    const m = /^remote\.(.+)\.url (.+)$/.exec(l);
    if (m && !remotes.some((r) => r.name === m[1])) remotes.push({ name: m[1]!, url: m[2]! });
  }
  const refs: Ref[] = [];
  let trunkRef: string | undefined;
  for (const l of listed?.out.split("\n") ?? []) {
    const [ref, sha, symref, at, when] = l.split("\0");
    if (!ref || !sha) continue;
    if (ref.startsWith("refs/heads/")) {
      const name = ref.slice("refs/heads/".length);
      refs.push({ name, ref, sha, branch: name, when: Number(when) || 0, ...(at ? { at } : {}) });
      continue;
    }
    const name = ref.slice("refs/remotes/".length);
    // The remote's own name may hold a slash: the longest configured one that fits.
    const remote = remotes.map((r) => r.name).filter((r) => name.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0] ?? name.split("/")[0]!;
    if (symref) {
      if (name.endsWith("/HEAD") && (trunkRef === undefined || remote === "origin")) trunkRef = symref;
      continue;
    }
    refs.push({ name, ref, sha, remote, branch: name.slice(remote.length + 1), when: Number(when) || 0 });
  }
  const trunk = refs.find((r) => r.ref === trunkRef)
    ?? ["origin/main", "origin/master", "main", "master"].map((n) => refs.find((r) => r.name === n)).find((r) => r !== undefined);
  // git names a linked worktree's repository by its whole path, and a folder's own `.git` as seen from the folder.
  return { top: where[0], gitDir: where[1], ...(where[2] && isAbsolute(where[2]) && resolve(where[2]) !== resolve(where[1]) ? { worktree: true } : {}), ...(head === undefined ? {} : { head }), ...(branch === undefined ? {} : { branch }), refs, remotes, ...(listed === undefined ? { unread: true as const } : {}), ...(trunk === undefined ? {} : { trunk }) };
}

export interface Comparison {
  /** The base's name as it is shown, and the ones a client may ask for (the default first). */
  base: string;
  bases: string[];
  target: string;
  /** What git compares: from a commit, to one, or to the folder as it is. */
  from: string;
  to?: string;
}

/** What `asked` compares, or the default: the branch against the one it left; the trunk itself against what the remote
 *  has when it is ahead; else what isn't committed. An asked name the repository doesn't have is no comparison. */
export async function comparisonOf(dir: string, repo: Repo, asked: { base?: string; target?: string } = {}): Promise<Comparison | undefined> {
  const target = asked.target ?? WORKING_TREE;
  if (!(TARGETS as readonly string[]).includes(target)) return undefined;
  if (repo.head === undefined) {
    return asked.base === undefined || asked.base === "no commits yet" ? { base: "no commits yet", bases: [], target: WORKING_TREE, from: EMPTY_TREE } : undefined;
  }
  const own = repo.branch ?? "HEAD";
  const names = new Map<string, string>([[own, "HEAD"]]);
  const trunk = repo.trunk;
  let first = own;
  if (trunk !== undefined && trunk.branch !== own) {
    names.set(trunk.branch, trunk.ref);
    first = trunk.branch;
  } else if (trunk?.remote !== undefined) {
    names.set(trunk.name, trunk.ref);
    const ahead = await readGit(dir, ["rev-list", "--max-count=1", "HEAD", `^${trunk.sha}`]);
    if (ahead !== undefined && ahead.out.trim() !== "") first = trunk.name;
  }
  for (const r of repo.refs) {
    if (names.size >= BASES_MAX) break;
    // A remote's copy only where there is no branch of that name here.
    if (names.has(r.name) || (r.remote !== undefined && (names.has(r.branch) || repo.refs.some((o) => o.remote === undefined && o.branch === r.branch)))) continue;
    if (r.name.length <= 256) names.set(r.name, r.ref);
  }
  const base = asked.base ?? first;
  const ref = names.get(base);
  if (ref === undefined) return undefined;
  const bases = [first, ...[...names.keys()].filter((n) => n !== first)];
  const to = target === LAST_COMMIT ? repo.head : undefined;
  if (ref === "HEAD") {
    const from = to === undefined ? repo.head : ((await line(dir, ["rev-parse", "--verify", "-q", "HEAD^"])) ?? EMPTY_TREE);
    return { base, bases, target, from, ...(to === undefined ? {} : { to }) };
  }
  // From where the branch left the base, so what the base gained since isn't shown as removed here.
  const left = await line(dir, ["merge-base", ref, "HEAD"]);
  return { base, bases, target, from: left ?? ref, ...(to === undefined ? {} : { to }) };
}

/** The branches a client may switch to: the local ones, then a remote's that has none here; the lately used first. */
export function branchesOf(repo: Repo): SessionBranch[] {
  const out: SessionBranch[] = [];
  const local = repo.refs.filter((r) => r.remote === undefined);
  for (const r of local) out.push({ name: r.name, ...(r.at !== undefined && r.name !== repo.branch ? { elsewhere: true } : {}) });
  const seen = new Set(local.map((r) => r.branch));
  for (const r of repo.refs) {
    if (r.remote === undefined || seen.has(r.branch)) continue;
    seen.add(r.branch);
    out.push({ name: r.branch, remote: true });
  }
  return out.filter((b) => b.name.length <= 256).slice(0, 500);
}

/** `owner/name` for a GitHub address (https, ssh, or an ssh host set up for one of several accounts), else undefined. */
export function githubRepoOf(url: string): { owner: string; name: string } | undefined {
  const m = /^(?:https?:\/\/(?:[^@/]*@)?github\.com\/|ssh:\/\/(?:[^@/]+@)?github\.com(?:-[\w.-]+)?(?::\d+)?\/|(?:[^@/\s]+@)?github\.com(?:-[\w.-]+)?:)([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/i.exec(url.trim());
  return m === null || m[2] === "." || m[2] === ".." ? undefined : { owner: m[1]!, name: m[2]! };
}

/** The repository's GitHub remotes, `origin` first. */
export function githubRemotesOf(repo: Repo): { remote: string; owner: string; name: string }[] {
  return [...repo.remotes].sort((a, b) => Number(b.name === "origin") - Number(a.name === "origin"))
    .flatMap((r) => { const g = githubRepoOf(r.url); return g === undefined ? [] : [{ remote: r.name, ...g }]; });
}

/** What the repository is called: `owner/name` on GitHub, else its folder's name. */
export function repositoryName(repo: Repo): string {
  const g = githubRemotesOf(repo)[0];
  return (g === undefined ? basename(repo.top) : `${g.owner}/${g.name}`).slice(0, 200) || "repository";
}
