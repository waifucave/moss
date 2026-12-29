// Where a session starts, on this computer (`agent.folders`, `agent.repositories`, `agent.clone`, a worktree of its own for
// `agent.start`), and the same asked of another of the person's computers over the link (`link.agent.place`).
//
// * Folders are the home's own, listed as the person looks (a folder's names, never a file's); hidden ones are left out, and
//   a link is not followed. Whether a session may start in one is the start's to say (`AgentManager.startRoot`).
// * GitHub is asked with the person's own GitHub CLI: MOSS never sees the key, stores none and asks for none.
// * A clone is a job: begun at once, asked about while it runs, stopped by the person (`agent.cloneStatus`, `agent.cloneStop`).
// * A clone goes to `<home>/MOSS/<name>`, a worktree to `<home>/MOSS/worktrees/<repository>/<name>` on a branch `moss/<name>`.
//   A clone is made beside its place and moved there whole, so one that broke off leaves nothing that looks finished.
// * Nothing here deletes the person's work: a worktree is dropped only when its session never started, by git, which
//   refuses one with changes in it.
import { randomBytes, randomInt } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import {
  AGENTS_METHODS, DEVICES_METHODS, RECENT_FOLDERS_MAX, SESSIONS_METHODS, START_FOLDERS_MAX, type AgentBackendOptions, type AgentBackendView, type AgentPlaceCall, type CloneState, type StartAbout, type StartFolder, type StartFolders, type StartRepository,
} from "@waifucave/moss-protocol";
import type { StageImageMediaType } from "../agent/stage-image";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { LinkTransport } from "../contracts/link-transport";
import { readJsonFile, writeJsonFile } from "../devices/json-file";
import type { FileDeviceRegistry } from "../devices/registry";
import { NOT_ASKED, NOT_CARRIED, OlderPlace } from "./older-place";
import { deviceOfComputer, peerComputer, servesNo } from "../links/bot-relay";
import { during } from "../loop-watch";
import { personGit } from "../sessions/work/git";
import type { GhRunner } from "../sessions/work/github";
import type { SentFiles } from "./sent-files";
import type { MoveHalves } from "./move-halves";
import { branchesOf, githubRemotesOf, repoOf, repositoryName, whyNoRepo, type Repo } from "../sessions/work/repo";

const CLONE_TIMEOUT_MS = 30 * 60_000;
const LISTED_FOR_MS = 5 * 60_000;
/** Asked again at most this often, however often the person presses refresh. */
const REFRESH_MS = 10_000;
/** The folder of the person's home where MOSS puts clones and worktrees. */
export const MOSS_FOLDER = "MOSS";
const WORKTREES = "worktrees";

/** A refusal with what it is about, so a page says it at the right place. */
const refuse = (about: StartAbout, why: string) => new ContractError("refused", why, { about });
/** How long an ended clone can still be asked about, and how many are kept. */
const CLONE_KEPT_MS = 60 * 60_000;
const CLONES_MAX = 50;

const FIRST = ["amber", "autumn", "bright", "calm", "clear", "copper", "coral", "crisp", "dusky", "early", "gentle", "golden", "hazel", "ivory", "jade", "lively", "lunar", "mellow", "misty", "mossy", "olive", "pearl", "plum", "quiet", "rosy", "silver", "soft", "sunny", "swift", "tidal", "velvet", "warm"];
const SECOND = ["badger", "basin", "birch", "brook", "cedar", "cloud", "comet", "cove", "crane", "delta", "ember", "falcon", "fern", "field", "finch", "grove", "harbor", "heron", "island", "lantern", "maple", "meadow", "otter", "pebble", "pine", "pond", "reef", "ridge", "river", "stone", "willow", "wren"];
const wordsOf = (): string => `${FIRST[randomInt(FIRST.length)]}-${SECOND[randomInt(SECOND.length)]}`;

export interface Worktree { root: string; branch: string }

export interface StartPlacesOptions {
  /** This computer's tree name and the person's home folder on it. */
  self(): string;
  userHome: string;
  /** A tree path as a folder an agent may start in here, as `agent.start` takes it: its real path. Throws. */
  startRoot(root: string): Promise<string>;
  /** The person's GitHub CLI; absent, no list, and a clone goes through plain git. */
  github?: GhRunner;
  git?: typeof personGit;
  /** What a new branch's name starts with, the person's setting (none: `moss/`). */
  branchPrefix?(): string;
  now?(): number;
  /** The worktree of each start, by the start's own id, written before git makes it: one that is asked for again, also after the engine ended in the middle
   *  of it, has the same one. */
  begun?: { read(): unknown; write(all: Record<string, Begun>): Promise<void> };
}

/** A worktree's name, and the git that makes it. */
const Begun = z.object({ name: z.string().regex(/^[a-z0-9-]+$/), git: z.number().int().positive().optional() });
type Begun = z.infer<typeof Begun>;
/** How many are kept: a start is asked for again within minutes. */
const BEGUN_KEPT = 200;
/** Where they are kept. */
export function worktreesBegun(mossHome: string): NonNullable<StartPlacesOptions["begun"]> {
  const file = join(mossHome, "devices", "worktrees-begun.json");
  return { read: () => { try { return readJsonFile(file); } catch { return undefined; } }, write: (all) => writeJsonFile(file, all) };
}
const runs = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

export const BRANCH_PREFIX = "moss/";

/** What a branch name may start with, as the person types it; a refusal says what doesn't work. */
export function branchPrefixOf(typed: string): string {
  const prefix = typed.trim();
  if (prefix.length > 60 || !/^(?:[A-Za-z0-9_][A-Za-z0-9._/-]*)?$/.test(prefix) || /\.\.|\/\/|\/\.|\.lock(?:\/|$)/.test(prefix)) throw new ContractError("invalid", "Use letters, numbers, dots, dashes and slashes, like feature/");
  return prefix;
}

export class StartPlaces {
  readonly #git: typeof personGit;
  readonly #now: () => number;
  #listed: { at: number; answer: Promise<{ signedIn: boolean; repositories: Omit<StartRepository, "root">[]; more: boolean }> } | undefined;
  readonly #clones = new Map<string, { repo: string; stop: AbortController; state: CloneState; endedAt?: number }>();

  constructor(private readonly o: StartPlacesOptions) {
    this.#git = o.git ?? personGit;
    this.#now = o.now ?? Date.now;
  }

  /** `recent`: the tree paths the person started in last here, for the home's listing. */
  async folders(root?: string, recent: readonly string[] = []): Promise<StartFolders> {
    const home = await realpath(this.o.userHome);
    const parts = root === undefined ? [] : this.#within(root);
    const path = join(home, ...parts);
    let real: string;
    let entries: { name: string; isDirectory(): boolean }[];
    try {
      real = await realpath(path);
      if (real !== home && !real.startsWith(home + sep)) throw new Error("outside");
      entries = await readdir(real, { withFileTypes: true });
    } catch (err) {
      throw (err as { code?: string }).code === "EPERM" || (err as { code?: string }).code === "EACCES"
        ? refuse("folder", `${this.o.self()} doesn't let MOSS look into that folder.`) : new ContractError("not_found", "That folder isn't there any more.", { about: "folder" });
    }
    const at = [`home/${this.o.self()}`, ...parts].join("/");
    const names = entries.filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name.length <= 255 && !/[\u0000-\u001f\\/]/.test(e.name)).map((e) => e.name)
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));
    // Looking inside the home's own folders is the person's to do: on a Mac each of them may ask its own question.
    const look = parts.length > 0;
    const folders = await Promise.all(names.slice(0, START_FOLDERS_MAX).map(async (name): Promise<StartFolder> => ({
      root: `${at}/${name}`, name, ...(look ? await headOf(join(real, name)) : {}),
    })));
    const lately = await Promise.all((look ? [] : recent.slice(0, RECENT_FOLDERS_MAX)).map(async (r): Promise<StartFolder[]> => {
      try {
        const within = this.#within(r);
        const path = join(home, ...within);
        return within.length > 0 && (await lstat(path)).isDirectory() ? [{ root: this.#tree(...within), name: within.at(-1)!.slice(0, 255), ...await headOf(path) }] : [];
      } catch { return []; }
    }));
    const repo = look ? await repoOf(real) : undefined;
    return {
      root: at, name: parts.at(-1) ?? "", ...(parts.length === 0 ? {} : { parent: [`home/${this.o.self()}`, ...parts.slice(0, -1)].join("/") }),
      folders, more: names.length > START_FOLDERS_MAX, ...(look ? {} : { recent: lately.flat() }),
      ...(repo?.head === undefined ? {} : { git: { repository: repositoryName(repo), ...(repo.branch === undefined ? {} : { branch: repo.branch.slice(0, 256) }), branches: branchesOf(repo) } }),
    };
  }

  async repositories(refresh = false): Promise<{ signedIn: boolean; repositories: StartRepository[]; more: boolean }> {
    const now = this.#now();
    const age = this.#listed === undefined ? Infinity : now - this.#listed.at;
    if (age >= (refresh ? REFRESH_MS : LISTED_FOR_MS)) {
      const listed = { at: now, answer: this.#ask() };
      this.#listed = listed;
      // An answer that didn't come, or none because nobody is signed in, isn't kept: the next look asks again.
      listed.answer.then((a) => a.signedIn, () => false).then((ok) => { if (!ok && this.#listed === listed) this.#listed = undefined; });
    }
    const got = await this.#listed!.answer;
    return { ...got, repositories: await Promise.all(got.repositories.map(async (r) => {
      const name = r.repo.split("/")[1]!;
      return await exists(join(this.o.userHome, MOSS_FOLDER, name, ".git")) && await this.#isCloneOf(join(this.o.userHome, MOSS_FOLDER, name), r.repo) ? { ...r, root: this.#tree(MOSS_FOLDER, name) } : r;
    })) };
  }

  /** Begins a clone; two presses for one repository are one clone. */
  clone(repo: string): { clone: string } {
    const now = this.#now();
    for (const [id, c] of this.#clones) if (c.endedAt !== undefined && (now - c.endedAt > CLONE_KEPT_MS || this.#clones.size >= CLONES_MAX)) this.#clones.delete(id);
    for (const [id, c] of this.#clones) if (c.state.state === "running" && c.repo.toLowerCase() === repo.toLowerCase()) return { clone: id };
    if (this.#clones.size >= CLONES_MAX) throw refuse("clone", "Too many repositories are being cloned at once. Wait for one to finish.");
    const id = randomBytes(12).toString("hex");
    const c: { repo: string; stop: AbortController; state: CloneState; endedAt?: number } = { repo, stop: new AbortController(), state: { state: "running", step: "connecting" } };
    this.#clones.set(id, c);
    void this.#clone(repo, c.stop.signal, (step, percent) => { if (c.state.state === "running") c.state = { state: "running", step, ...(percent === undefined ? {} : { percent }) }; }).then(
      (state) => { c.state = state; },
      (err: unknown) => { c.state = c.stop.signal.aborted ? { state: "stopped" } : { state: "failed", why: (err instanceof ContractError ? err.message : `${repo} couldn't be cloned.`).slice(0, 500) }; },
    ).finally(() => { c.endedAt = this.#now(); });
    return { clone: id };
  }

  cloneStatus(id: string): CloneState {
    const c = this.#clones.get(id);
    if (c === undefined) throw new ContractError("not_found", "That clone isn't known any more.", { about: "clone" });
    return c.state;
  }

  cloneStop(id: string): void { this.#clones.get(id)?.stop.abort(); }

  /** The clones on their way end, and nothing of them is left. */
  close(): void { for (const c of this.#clones.values()) c.stop.abort(); }

  /** A worktree of `root`'s repository on a new branch; the same folder inside it where `root` is one of the repository's. `start`: the start it is for,
   *  which has one worktree however often it is asked for. */
  async makeWorktree(root: string, base?: string, start?: string): Promise<Worktree> {
    const path = await this.o.startRoot(root);
    const repo = await repoOf(path);
    if (repo === undefined) throw refuse("worktree", await whyNoRepo(path) ?? "That folder isn't a git repository, so it can't have a worktree. Work in the folder itself.");
    if (repo.head === undefined) throw refuse("worktree", "That repository has no commits yet, so it can't have a worktree. Work in the folder itself.");
    let from = repo.head;
    if (base !== undefined) {
      const ref = repo.refs.find((r) => r.remote === undefined && r.branch === base) ?? repo.refs.find((r) => r.remote !== undefined && r.branch === base);
      if (ref === undefined) throw refuse("worktree", `${base} isn't there any more.`);
      from = ref.sha;
    }
    const place = join(await realpath(this.o.userHome), MOSS_FOLDER, WORKTREES, folderName(repositoryName(repo)));
    await mkdir(place, { recursive: true });
    const inside = relative(repo.top, path);
    const as = async (name: string, branch: string): Promise<Worktree> => {
      const dest = join(place, name);
      const work = inside !== "" && !inside.startsWith("..") && await exists(join(dest, inside)) ? join(dest, inside) : dest;
      return { root: this.#treeOf(work, await realpath(this.o.userHome)), branch };
    };
    const add = async (name: string, branch: string): Promise<Worktree> => {
      const note = async (git?: number): Promise<void> => { if (start !== undefined) await this.#note(start, { name, ...(git === undefined ? {} : { git }) }); };
      await note();
      const made = await this.#git(repo.top, ["worktree", "add", "--no-track", "-b", branch, join(place, name), from], undefined, start === undefined ? {} : { spawned: (git: number) => void note(git).catch(() => undefined) });
      if (!made.ok) {
        // A program the repository runs after a checkout may fail or never end: the worktree is whole by then.
        const had = await exists(join(place, name)) ? await repoOf(join(place, name)) : undefined;
        if (had?.worktree !== true || had.branch !== branch || !await exists(join(had.gitDir, "index")) || await exists(join(had.gitDir, "locked"))) {
          // git takes the folder away itself, and leaves the branch: with no commit of its own it goes too.
          if (had === undefined) await this.#git(repo.top, ["update-ref", "-d", `refs/heads/${branch}`, from]);
          throw refuse("worktree", worktreeRefusal(made.err));
        }
      }
      return as(name, branch);
    };
    const before = start === undefined ? undefined : this.#begun()[start];
    if (before !== undefined) {
      const { name, git } = before, branch = this.#branch(repo, name), dest = join(place, name);
      // git holds one it is still making with this file, and leaves it when it is ended in between. It may outlive the engine that started it: then it is
      // waited for, as that engine waited.
      const making = async (): Promise<boolean> => { const at = await exists(dest) ? await repoOf(dest) : undefined; return at === undefined || await exists(join(at.gitDir, "locked")); };
      for (const until = this.#now() + WORKTREE_WAIT_MS; git !== undefined && runs(git) && this.#now() < until && await making();) await Bun.sleep(200);
      const had = await exists(dest) ? await repoOf(dest) : undefined;
      if (had?.worktree === true && had.branch === branch && !await exists(join(had.gitDir, "locked"))) return as(name, branch);
      // Half made, and nobody has worked in it: it goes, and is made again under its name.
      await this.#git(repo.top, ["worktree", "remove", "--force", "--force", dest]);
      await rm(dest, { recursive: true, force: true });
      await this.#git(repo.top, ["worktree", "prune"]);
      await this.#git(repo.top, ["branch", "-D", branch]);
      return add(name, branch);
    }
    for (let n = 0; ; n++) {
      const name = n < 20 ? wordsOf() : `${wordsOf()}-${randomBytes(3).toString("hex")}`;
      const branch = this.#branch(repo, name);
      const dest = join(place, name);
      if (n < 40 && (repo.refs.some((r) => r.branch === branch) || await exists(dest))) continue;
      return add(name, branch);
    }
  }

  /** A new branch's name. Beside a branch called `moss` git can't keep `moss/<name>`: it is `moss-<name>` there. */
  #branch(repo: Repo, name: string): string {
    const prefix = this.o.branchPrefix?.() ?? BRANCH_PREFIX;
    return `${repo.refs.some((r) => r.remote === undefined && prefix.startsWith(`${r.branch}/`)) ? prefix.replaceAll("/", "-") : prefix}${name}`;
  }

  #begun(): Record<string, Begun> { return z.record(z.string(), Begun).safeParse(this.o.begun?.read()).data ?? {}; }
  #note(start: string, as: Begun): Promise<void> | undefined {
    const { [start]: _was, ...others } = this.#begun();
    return this.o.begun?.write({ ...Object.fromEntries(Object.entries(others).slice(1 - BEGUN_KEPT)), [start]: as });
  }

  /** The session of a worktree just made didn't start: it goes again, with its branch. git keeps one that holds changes. */
  async dropWorktree(w: Worktree): Promise<void> {
    const parts = this.#within(w.root);
    if (parts[0] !== MOSS_FOLDER || parts[1] !== WORKTREES || parts.length < 4 || !/^[a-z0-9-]+$/.test(parts[3]!) || !w.branch.endsWith(parts[3]!)) throw refuse("worktree", "That isn't a worktree MOSS made.");
    const dest = join(this.o.userHome, ...parts.slice(0, 4));
    const repo = await repoOf(dest);
    if (repo?.worktree !== true || repo.branch !== w.branch) return;
    // The repository's own git folder, wherever it lies (a submodule's is inside another repository's).
    const main = dirname(dirname(repo.gitDir));
    const removed = await this.#git(main, ["worktree", "remove", dest]);
    // `-d` keeps a branch with commits of its own.
    if (removed.ok) await this.#git(main, ["branch", "-d", w.branch]);
  }

  async #clone(repo: string, signal: AbortSignal, tell: (step: "downloading" | "unpacking", percent?: number) => void): Promise<CloneState> {
    const name = repo.split("/")[1]!;
    const home = await realpath(this.o.userHome);
    const dest = join(home, MOSS_FOLDER, name);
    const answer = async (existed: boolean): Promise<CloneState> => ({ state: "done", existed, folder: { root: this.#tree(MOSS_FOLDER, name), name, ...await headOf(dest) } });
    if (await exists(dest)) {
      if (await this.#isCloneOf(dest, repo)) return answer(true);
      throw refuse("clone", `There is another folder called ${name} in ${MOSS_FOLDER} already, so ${repo} isn't cloned there. Rename that folder first.`);
    }
    await mkdir(join(home, MOSS_FOLDER), { recursive: true });
    const beside = join(home, MOSS_FOLDER, `.${name}.${randomBytes(4).toString("hex")}`);
    try {
      const url = `https://github.com/${repo}.git`;
      const gh = this.o.github;
      const signedIn = gh !== undefined && (await gh(["auth", "status", "--hostname", "github.com"], { timeoutMs: 15_000 }).catch(() => ({ ok: false }))).ok;
      const said = (text: string) => { const at = cloneStep(text); if (at !== undefined) tell(at.step, at.percent); };
      signal.throwIfAborted();
      const done = signedIn ? await gh!(["repo", "clone", repo, beside, "--", "--progress"], { timeoutMs: CLONE_TIMEOUT_MS, signal, said }) : await this.#git(home, ["clone", "--progress", url, beside], CLONE_TIMEOUT_MS, { signal, said });
      signal.throwIfAborted();
      if (!done.ok) throw refuse("clone", cloneRefusal(done.err, repo, signedIn));
      await rename(beside, dest);
      return answer(false);
    } finally {
      await rm(beside, { recursive: true, force: true }).catch(() => {});
    }
  }

  async #isCloneOf(path: string, repo: string): Promise<boolean> {
    const r = await repoOf(path);
    return r !== undefined && githubRemotesOf(r).some((g) => `${g.owner}/${g.name}`.toLowerCase() === repo.toLowerCase());
  }

  async #ask(): Promise<{ signedIn: boolean; repositories: Omit<StartRepository, "root">[]; more: boolean }> {
    const none = { signedIn: false, repositories: [], more: false };
    const gh = this.o.github;
    if (gh === undefined) return none;
    const query = "query{viewer{repositories(first:100,affiliations:[OWNER,COLLABORATOR,ORGANIZATION_MEMBER],ownerAffiliations:[OWNER,COLLABORATOR,ORGANIZATION_MEMBER],orderBy:{field:PUSHED_AT,direction:DESC}){pageInfo{hasNextPage} nodes{nameWithOwner isPrivate pushedAt}}}}";
    const r = await gh(["api", "graphql", "--input", "-"], { input: JSON.stringify({ query }), timeoutMs: 30_000 });
    if (r.missing) return none;
    let list: { pageInfo?: { hasNextPage?: unknown }; nodes?: unknown[] } | undefined;
    try { list = (JSON.parse(r.out) as { data?: { viewer?: { repositories?: typeof list } } }).data?.viewer?.repositories; } catch { /* no answer to read */ }
    if (list === undefined || !Array.isArray(list.nodes)) {
      const said = `${r.err}\n${r.out}`;
      if (/rate limit/i.test(said)) throw refuse("github", "GitHub takes no more questions this hour. Type the repository's name instead, or try again later.");
      if (/gh auth login|not logged in|authentication|HTTP 401|bad credentials|GH_TOKEN/i.test(said)) return none;
      throw refuse("github", "GitHub couldn't be reached.");
    }
    const repo = AGENTS_METHODS.agentClone.params.shape.repo;
    const repositories = list.nodes.flatMap((raw) => {
      const n = raw as { nameWithOwner?: unknown; isPrivate?: unknown; pushedAt?: unknown } | null;
      if (!repo.safeParse(n?.nameWithOwner).success) return [];
      const at = typeof n!.pushedAt === "string" ? Date.parse(n!.pushedAt) : NaN;
      return [{ repo: n!.nameWithOwner as string, private: n!.isPrivate === true, ...(Number.isFinite(at) ? { pushedAt: at } : {}) }];
    });
    return { signedIn: true, repositories, more: list.pageInfo?.hasNextPage === true };
  }

  /** The folders of a tree path of this computer's home. Throws for any other, and for a hidden one. */
  #within(root: string): string[] {
    const [area, computer, ...parts] = root.replace(/\/+$/, "").split("/");
    if (area !== "home" || computer?.toLowerCase() !== this.o.self().toLowerCase()) throw refuse("folder", `A session works in a folder of ${this.o.self()}'s home.`);
    if (parts.some((p) => p === "" || p.startsWith(".") || /[\u0000-\u001f\\]/.test(p) || (process.platform === "win32" && p.includes(":")))) throw refuse("folder", "That folder can't be chosen here.");
    return parts;
  }

  #tree(...parts: string[]): string { return ["home", this.o.self(), ...parts].join("/"); }
  #treeOf(path: string, home: string): string { return this.#tree(...relative(home, path).split(sep)); }
}

/** Whether a folder is a repository's own, and the branch it is on, from the files git keeps there. */
async function headOf(path: string): Promise<{ repository?: true; branch?: string }> {
  try {
    const at = join(path, ".git");
    const st = await lstat(at);
    let dir = at;
    if (st.isFile()) {
      const named = /^gitdir:\s*(.+?)\s*$/m.exec((await readFile(at, "utf8")).slice(0, 4096))?.[1];
      if (named === undefined) return {};
      dir = resolve(path, named);
    } else if (!st.isDirectory()) return {};
    const branch = /^ref: refs\/heads\/(.{1,256})$/m.exec((await readFile(join(dir, "HEAD"), "utf8").catch(() => "")).slice(0, 4096))?.[1]?.trim();
    return { repository: true, ...(branch === undefined || branch === "" ? {} : { branch }) };
  } catch {
    return {};
  }
}

/** What git says of a clone's progress, the last of it. */
export function cloneStep(said: string): { step: "downloading" | "unpacking"; percent?: number } | undefined {
  const all = [...said.matchAll(/(Receiving objects|Resolving deltas|Updating files|Counting objects|Compressing objects):\s+(\d{1,3})%/g)];
  const last = all.at(-1);
  if (last === undefined) return undefined;
  const percent = Math.min(100, Number(last[2]));
  if (last[1] === "Receiving objects") return { step: "downloading", percent };
  return last[1] === "Resolving deltas" || last[1] === "Updating files" ? { step: "unpacking", percent } : { step: "downloading" };
}

const exists = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false);
const folderName = (repository: string): string => basename(repository).replace(/[^A-Za-z0-9._-]/g, "-").replace(/^\.+/, "") || "repository";
const lastLine = (said: string): string => said.trim().split("\n").at(-1)?.replace(/^(fatal|error): /, "").slice(0, 200) ?? "";

/** Why a worktree wasn't made, said to the person. */
function worktreeRefusal(said: string): string {
  if (/no space left/i.test(said)) return "The disk is full, so the worktree wasn't made.";
  if (/(smudge|external) filter/i.test(said)) return "The worktree wasn't made: a program this repository's files go through, like Git LFS, isn't there or failed. Work in the folder itself.";
  return "git couldn't make the worktree. Work in the folder itself, or try git worktree add there to see why.";
}

/** Why a clone didn't come, said to the person. Nothing is left of it. */
export function cloneRefusal(said: string, repo: string, signedIn: boolean): string {
  if (/not found|could not resolve to a repository|could not read username|terminal prompts disabled|authentication failed|permission denied|HTTP 40[134]/i.test(said)) {
    return signedIn ? `GitHub shows no ${repo} to your sign-in there.` : `${repo} isn't there, or it is private: sign in to the GitHub CLI there first (gh auth login).`;
  }
  if (/could not resolve host|unable to access|network|timed out|connection/i.test(said)) return "GitHub couldn't be reached. Nothing was cloned.";
  if (/no space left/i.test(said)) return "The disk is full. Nothing was cloned.";
  return `${repo} couldn't be cloned. ${lastLine(said)}`.trim();
}

// -------------------------------------------------------------------------------------------------
// This computer or another of the person's
// -------------------------------------------------------------------------------------------------

const PLACE = DEVICES_METHODS.linkAgentPlace;
/** What changes something on the computer asked. */
const CHANGES: ReadonlySet<AgentPlaceCall> = new Set(["agent.clone", "worktree.make", "worktree.drop", "file.put", "picture.put", "move.begin", "move.write", "move.place", "move.session", "move.take", "session.delete"]);

/** A large repository's worktree takes a while to write: longer than git is given there (`personGit`), so the answer comes
 *  before the wait ends and a refused start's `worktree.drop` never meets one still being written. */
const WORKTREE_WAIT_MS = 4 * 60_000;
/** What reads or writes a whole folder. */
const LONG_CALLS: ReadonlySet<AgentPlaceCall> = new Set(["picture.put", "move.look", "move.pack", "move.same", "move.place", "move.take", "move.settle", "session.act", "session.begin", "projects.begin", "agent.begin"]);

/** An environment that has just come up answers its link before its sessions are up (`busy`, "starting"). Nothing ran there, so it is asked again this
 *  often, as long as a short call waits at most. */
const STARTING_AGAIN_MS = 250, STARTING_WAIT_MS = 60_000;
/** What an environment tells of itself is as things stand at that moment: held back and told later it would undo what was told since. It isn't asked
 *  again here; whoever tells it tells it anew (`SessionLists`, `KeptTold`, the cards). */
const TOLD: ReadonlySet<AgentPlaceCall> = new Set(["session.told", "session.offer", "session.cards", "list.changed", "session.terminals"]);
const isStarting = (err: unknown): boolean => err instanceof ContractError && err.detail?.["reason"] === "starting";

export interface AnyPlaceOptions {
  /** Stages a picture of the person's next message to a session this computer keeps; answers its path here. */
  picture?(p: { id: string; mediaType: StageImageMediaType; dataBase64: string }): string;
  /** A session this computer keeps, from another that has its copy (sessions/kept-there.ts): the person's act on it, and what is told. */
  kept?: { act(raw: unknown, from: string): Promise<unknown>; told(from: string, raw: unknown): unknown; /** The coding sessions that computer keeps, as it lists them. */ offered(from: string, raw: unknown): unknown; /** A list of that computer's changed, and what is open here reads it again. */ changed(from: string, raw: unknown): unknown; /** The terminals of a session that computer keeps (computers/shared-terminals.ts). */ terminals(from: string, raw: unknown): unknown; /** That computer's cards changed (approvals/cards-there.ts). */ cards(from: string, raw: unknown): unknown; /** A session the person starts here from there. */ begin(raw: unknown): Promise<unknown>; /** An agent of a bot that runs on that computer. */ beginAgent(raw: unknown): Promise<unknown>; /** What lies here of a file its conversation names (sessions/named-files.ts). */ file(raw: unknown): Promise<unknown>; /** The outputs here of sessions this computer keeps (sessions/library/). */ made(raw: unknown): Promise<unknown>; /** The person deletes a session this computer keeps, from another. */ remove(id: string): Promise<unknown> };
  here: StartPlaces;
  self(): string;
  files: SentFiles;
  moves: MoveHalves;
  link?: {
    transport: Pick<LinkTransport, "handle" | "connect">;
    registry: Pick<FileDeviceRegistry, "get" | "list">;
    level(): string;
    isStale?(epoch: number, scope?: string): boolean;
  };
}

export interface PlaceAgents {
  backends(): Promise<{ backends: AgentBackendView[] }>;
  options(backend: string): Promise<AgentBackendOptions>;
}

/** Each question answered by the environment it is about. */
export class AnyPlace {
  #agents: PlaceAgents | undefined;
  constructor(private readonly o: AnyPlaceOptions) {}

  /** This computer's agents and what they offer (`agent.backends`, `agent.options`), for another one that asks. */
  answersFor(agents: PlaceAgents): void { this.#agents = agents; }

  elsewhere(computer: string | undefined): computer is string {
    return computer !== undefined && computer.toLowerCase() !== this.o.self().toLowerCase();
  }

  async ask<T>(computer: string | undefined, call: AgentPlaceCall, params: Record<string, unknown>): Promise<T> {
    if (!this.elsewhere(computer)) return this.#answer(call, params) as Promise<T>;
    const link = this.o.link;
    const device = link === undefined ? undefined : deviceOfComputer(link.registry, computer);
    if (link === undefined || device === undefined) throw new ContractError("computer_offline", `${computer} isn't one of your environments now.`, { about: "environment" });
    try {
      for (const till = Date.now() + STARTING_WAIT_MS; ;) {
        try {
          const peer = await link.transport.connect(device);
          const r = await peer.request<{ result: unknown }>(PLACE.name, { computer: this.o.self(), call, params }, { timeoutMs: call === "worktree.make" ? WORKTREE_WAIT_MS : LONG_CALLS.has(call) ? 30 * 60_000 : 60_000 });
          return r?.result as T;
        } catch (err) {
          if (TOLD.has(call) || !isStarting(err) || Date.now() >= till) throw err;
          await new Promise((again) => setTimeout(again, STARTING_AGAIN_MS));
        }
      }
    } catch (err) {
      if (servesNo(err, PLACE.name)) throw new OlderPlace("refused", `${computer}'s MOSS is older, so a session can't be set up on it from here. Update MOSS there.`, { about: "environment" });
      if (err instanceof ContractError && err.code === "invalid" && (err.message.endsWith(NOT_ASKED) || err.message.endsWith(NOT_CARRIED))) throw new OlderPlace("refused", `${computer}'s MOSS is older, so this can't be done on it from here. Update MOSS there.`, { about: "environment" });
      // (One that had gone out when it failed keeps that mark: what it asked for may be done there.)
      if (err instanceof ContractError && ["offline", "timeout", "closed"].includes(err.code)) throw new ContractError("computer_offline", `${computer} can't be reached now.`, { about: "environment", ...(err.detail?.["lostInFlight"] === true ? { lostInFlight: true } : {}) });
      throw err;
    }
  }

  /** Something is about to be made here for another of the person's environments. */
  makes(): void { if (this.o.link?.level() === "read-only") throw refuse("environment", `${this.o.self()} is set to read only, so nothing is made there from another environment.`); }

  close(): void {
    this.o.here.close();
    void this.o.files.close();
    void this.o.moves.close();
  }

  /** This computer's door for the person's others. */
  mount(): Unsubscribe {
    const link = this.o.link;
    if (link === undefined) return () => {};
    return link.transport.handle(PLACE.name, async (raw, from) => {
      const p = PLACE.params.safeParse(raw);
      if (!p.success) throw new ContractError("invalid", NOT_ASKED);
      peerComputer(link.registry, from, p.data.computer, raw, link.isStale);
      if (CHANGES.has(p.data.call)) this.makes();
      return { result: await this.#answer(p.data.call, p.data.params, p.data.computer) };
    });
  }

  async #answer(call: AgentPlaceCall, params: Record<string, unknown>, from = this.o.self()): Promise<unknown> {
    const { here } = this.o;
    const text = (k: string): string => { const v = params[k]; if (typeof v !== "string" || v === "" || v.length > 4096) throw new ContractError("invalid", `${call}: ${k}?`); return v; };
    const maybe = (k: string): string | undefined => (params[k] === undefined ? undefined : text(k));
    switch (call) {
      case "agent.backends":
      case "agent.options":
        if (this.#agents === undefined) throw new ContractError("refused", "The agents aren't up here yet. Try again in a moment.", { about: "agent" });
        return call === "agent.backends" ? this.#agents.backends() : this.#agents.options(text("backend"));
      case "agent.folders": return here.folders(maybe("root"), Array.isArray(params["recent"]) ? params["recent"].filter((r): r is string => typeof r === "string" && r.length <= 4096) : []);
      case "agent.repositories": return here.repositories(params["refresh"] === true);
      case "agent.clone": return here.clone(AGENTS_METHODS.agentClone.params.shape.repo.parse(params["repo"]));
      case "agent.cloneStatus": return here.cloneStatus(text("clone"));
      case "agent.cloneStop": here.cloneStop(text("clone")); return { ok: true };
      case "file.put": return this.o.files.put(SESSIONS_METHODS.sessionPutFile.params.parse(params));
      case "picture.put": {
        if (this.o.picture === undefined) throw new ContractError("refused", "This environment isn't ready to take a picture yet. Try again in a moment.");
        const p = SESSIONS_METHODS.sessionStageImage.params.parse(params);
        return { path: this.o.picture(p) };
      }
      case "projects.begin":
      case "agent.begin":
      case "session.begin":
      case "session.file":
      case "session.made":
      case "session.delete":
      case "session.act":
      case "session.offer":
      case "session.cards":
      case "list.changed":
      case "session.terminals":
      case "session.told":
        if (this.o.kept === undefined) throw new ContractError("refused", "This environment isn't ready yet. Try again in a moment.");
        return call === "session.act" ? this.o.kept.act(params, from) : call === "agent.begin" ? this.o.kept.beginAgent(params) : call === "session.begin" || call === "projects.begin" ? this.o.kept.begin(params) : call === "session.file" ? this.o.kept.file(params) : call === "session.made" ? this.o.kept.made(params) : call === "session.delete" ? this.o.kept.remove(text("id")) : call === "session.offer" ? this.o.kept.offered(from, params) : call === "session.cards" ? this.o.kept.cards(from, params) : call === "list.changed" ? this.o.kept.changed(from, params) : call === "session.terminals" ? this.o.kept.terminals(from, params) : this.o.kept.told(from, params);
      case "move.look": return during("session move: look at what goes", () => this.o.moves.look(params));
      case "move.pack": return during("session move: pack", () => this.o.moves.pack(params));
      case "move.read": return this.o.moves.read(params);
      case "move.same": return during("session move: compare", () => this.o.moves.same(params));
      case "move.plan": return this.o.moves.plan(params);
      case "move.begin": return this.o.moves.begin(params);
      case "move.write": return this.o.moves.write(params);
      case "move.place": return during("session move: put it in its place", () => this.o.moves.place(params));
      case "move.keep": return this.o.moves.keep(params);
      case "move.drop": return this.o.moves.drop(params);
      case "move.session": return this.o.moves.session(params);
      case "move.take": return during("session move: take it over", () => this.o.moves.take(params));
      case "move.settle": return during("session move: settle", () => this.o.moves.settle(params));
      case "worktree.make": return here.makeWorktree(text("root"), maybe("base"), maybe("start"));
      case "worktree.drop": await here.dropWorktree({ root: text("root"), branch: text("branch") }); return { ok: true };
    }
  }
}
