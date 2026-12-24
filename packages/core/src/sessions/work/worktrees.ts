// The git worktrees MOSS made for sessions of this environment (`~/MOSS/worktrees/<repository>/<name>`), and which are done: all its
// commits are pushed or in a merged pull request, no session works in it, and nothing in it would be lost. A folder that isn't done says why it stays.
// Removing one asks everything again, and is git's own `worktree remove`, which keeps a folder that holds changes; its branch goes with
// `branch -d`, which keeps one with commits that are nowhere else.
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { sessionMotion, type SessionView } from "@waifucave/moss-protocol";
import { readGit } from "./git";
import { type Repo, repoOf } from "./repo";

export interface DoneWorktree { path: string; branch: string; title?: string; /** Why it stays, as a sentence; absent: it is done. */ keep?: string }

export interface WorktreesDeps {
  list(): readonly SessionView[];
  self(): string;
  /** A tree path as a folder of this environment's. */
  localFolder(root: string): { path: string } | { reason: string };
  madeByMoss(root: string): string | undefined;
  /** The last commit each merged pull request of a session's own holds. */
  mergedHeads(session: SessionView, repo: Repo): readonly string[];
  /** Removes it, and its branch where git lets it go. */
  drop(w: { root: string; branch: string }): Promise<void>;
}

/** The worktree MOSS made (`agents/places.ts`) that a session's folder is in, as a tree path; undefined for any other folder. */
export const madeByMoss = (root: string): string | undefined => /^home\/[^/]+\/MOSS\/worktrees\/[^/]+\/[a-z0-9-]+(?=\/|$)/.exec(root)?.[0];

const SMALL = 1024 * 1024;

/** Folders an install, a build or a test run makes again, by the name their tool gives them. A name that people give folders of their own isn't here. */
const MADE_AGAIN = new Set([
  "node_modules", "bower_components", ".next", ".nuxt", ".svelte-kit", ".angular", ".turbo", ".parcel-cache", ".vite", ".nyc_output",
  "__pycache__", ".venv", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", ".gradle", ".dart_tool", "Pods", "DerivedData",
]);
/** Folders whose name says it only beside the file of the build that fills them. */
const BUILT_BY: Record<string, readonly string[]> = {
  dist: ["package.json", "pyproject.toml", "setup.py"],
  build: ["package.json", "pyproject.toml", "setup.py", "build.gradle", "build.gradle.kts", "CMakeLists.txt", "pubspec.yaml"],
  target: ["Cargo.toml", "pom.xml"],
  ".build": ["Package.swift"],
  coverage: ["package.json"],
};
async function madeAgain(at: string): Promise<boolean> {
  const name = basename(at);
  if (MADE_AGAIN.has(name)) return true;
  const by = Object.hasOwn(BUILT_BY, name) ? BUILT_BY[name]! : [];
  return (await Promise.all(by.map((f) => stat(join(dirname(at), f)).then((s) => s.isFile(), () => false)))).includes(true);
}

/** What git shows of a folder that is in no commit; `ignored`: what git leaves out that may be nowhere else: a folder
 *  not known to be made again, and a file the repository's own folder doesn't have the same. */
async function loose(dir: string, main: string): Promise<{ changed: boolean; ignored: string[] } | undefined> {
  const r = await readGit(dir, ["status", "--porcelain=v1", "-z", "--ignored=matching", "--untracked-files=normal"]);
  if (r === undefined || r.cut) return undefined;
  const ignored: string[] = [];
  for (const e of r.out.split("\0")) {
    if (e === "") continue;
    if (!e.startsWith("!! ")) return { changed: true, ignored };
    const path = e.slice(3);
    if (path.endsWith("/")) {
      if (!await madeAgain(join(dir, path))) ignored.push(path);
      continue;
    }
    const same = await Promise.all([dir, main].map(async (d) => { const at = join(d, path); return (await stat(at)).size > SMALL ? undefined : readFile(at); })).then(([a, b]) => a !== undefined && b !== undefined && a.equals(b), () => false);
    if (!same) ignored.push(path);
  }
  return { changed: false, ignored };
}

export class SessionWorktrees {
  constructor(private readonly o: WorktreesDeps) {}

  async list(): Promise<DoneWorktree[]> {
    return Promise.all([...this.#sessions()].map(async ([root, sessions]) => (await this.#look(root, sessions)).shown)).then((all) => all.filter((w) => w !== undefined));
  }

  /** Why it stays; undefined: it is gone. */
  async remove(path: string): Promise<string | undefined> {
    for (const [root, sessions] of this.#sessions()) {
      const { shown } = await this.#look(root, sessions);
      if (shown?.path !== path) continue;
      if (shown.keep !== undefined) return shown.keep;
      try { await this.o.drop({ root, branch: shown.branch }); } catch (err) { return err instanceof Error ? err.message : "it couldn't be removed."; }
      return await stat(path).then(() => "git wouldn't remove it.", () => undefined);
    }
    return "it isn't one of the worktrees MOSS made here.";
  }

  /** The sessions of each worktree MOSS made here. */
  #sessions(): Map<string, SessionView[]> {
    const by = new Map<string, SessionView[]>();
    for (const v of this.o.list()) {
      if (v.root === undefined || v.computer.toLowerCase() !== this.o.self().toLowerCase()) continue;
      const root = this.o.madeByMoss(v.root);
      if (root !== undefined) by.set(root, [...(by.get(root) ?? []), v]);
    }
    return by;
  }

  async #look(root: string, sessions: readonly SessionView[]): Promise<{ shown?: DoneWorktree }> {
    const at = this.o.localFolder(root);
    if (!("path" in at)) return {};
    const repo = await repoOf(at.path);
    if (repo?.worktree !== true) return {};
    const title = sessions.find((s) => s.title !== undefined)?.title;
    const w = { path: at.path, branch: repo.branch ?? "none", ...(title === undefined ? {} : { title }) };
    const stays = (keep: string) => ({ shown: { ...w, keep } });
    if (sessions.some((s) => { const m = sessionMotion(s); return m === "running" || m === "waiting"; })) return stays("a session works in it.");
    if (repo.branch === undefined) return stays("it is on no branch.");
    // (After a merge the remote's branch is often gone, and its commits stand in the trunk as another one: what the pull request held is what was merged.
    // One made on GitHub's side since isn't known in this folder: git passes over it, and the worktree stays.)
    const heads = sessions.flatMap((s) => this.o.mergedHeads(s, repo));
    if ((await readGit(at.path, ["rev-list", "--max-count=1", "--ignore-missing", "HEAD", "--not", "--remotes", ...heads]))?.out.trim() !== "") {
      return stays(heads.length === 0 ? "it has commits that are neither merged nor pushed." : "it has commits that aren't pushed, and that this folder doesn't know to be in its merged pull request.");
    }
    const main = dirname(dirname(dirname(repo.gitDir)));
    const l = await loose(at.path, main);
    if (l === undefined) return stays("git couldn't say what is in it.");
    if (l.changed) return stays("it holds changes that aren't committed.");
    if (l.ignored.length > 0) return stays(`it holds what git leaves out and may be nowhere else: ${l.ignored.slice(0, 5).join(", ")}${l.ignored.length > 5 ? ` and ${l.ignored.length - 5} more` : ""}.`);
    return { shown: w };
  }
}
