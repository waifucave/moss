// A session's folder carried to another computer whole: its repository's history on this branch, what is staged, what is
// changed and not staged, and new files. The folder it is read from is never written: every object is made in a repository
// of the copy's own, beside MOSS's records, that only borrows the folder's (git's `alternates`).
//
// * What the folder holds is one tree (`work`), read byte for byte: no line-ending change, no filter (a large-file store's
//   files are carried as they are on the disk). The staged state is another (`index`). On the other computer the folder is
//   written from `work` and read again: the same tree is the proof of the copy. Until then it has another name.
// * Then its text files take the line ends git writes there (`takeLineEnds`): from a Windows checkout to a Mac, \r\n becomes \n.
//   Otherwise git there says of every file that it changed, and a script doesn't start.
// * Not carried: ignored files (named in the answer), stashes, other branches. A folder with no repository is carried as it
//   is, everything in it.
// * Refused, with the reason: a merge or a rebase under way, a repository inside the folder (a submodule too), a checkout of
//   only some files. There is no limit on its size: the caller shows it and asks for the room there first.
// * Where the other computer has a clone of the same repository, the copy is a worktree of that clone (`placeWorktree`).
import { randomBytes } from "node:crypto";
import { copyFile, link, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { writeFileInPieces } from "../file-pieces";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { ContractError } from "../contracts/common";
import { lineEndsOf, personGit, readGit } from "../sessions/work/git";
import { repoOf, repositoryName, type Repo } from "../sessions/work/repo";

const LONG_MS = 10 * 60_000;

const Sha = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/);
const RefName = z.string().max(500).regex(/^refs\/(?:heads|remotes)\/(?!.*\.\.)(?!.*\/\/)(?!.*\.lock(?:\/|$))[^\u0000-\u0020~^:?*[\\\u007f]+$/);
const Inside = z.string().max(4096).refine((p) => p === "" || !p.split("/").some((s) => s === "" || s === "." || s === ".." || s.toLowerCase() === ".git" || s.includes("\\")), "a folder inside");
/** What the other computer needs besides the pack. */
export const Carried = z.object({
  /** The folder's name, its repository's own where it has one. */
  name: z.string().min(1).max(100),
  /** The session's folder inside it. */
  inside: Inside,
  pack: z.string().regex(/^pack-[0-9a-f]{40,64}$/),
  format: z.enum(["sha1", "sha256"]),
  work: Sha,
  git: z.object({
    index: Sha, head: Sha.optional(), branch: z.string().min(1).max(256).optional(),
    refs: z.array(z.object({ ref: RefName, sha: Sha })).max(64),
    remotes: z.array(z.object({ name: z.string().regex(/^[A-Za-z0-9][\w.-]{0,99}$/), url: z.string().min(1).max(2000).regex(/^[^\u0000-\u001f]+$/) })).max(32),
    shallow: z.string().max(1024 * 1024).regex(/^[0-9a-f\n]*$/).optional(),
    /** Git had \r\n in this folder where it keeps \n: in any text file, or in those the repository calls text. */
    lineEnds: z.enum(["every", "text"]).optional(),
  }).optional(),
});
export type Carried = z.infer<typeof Carried>;

const refuse = (why: string) => new ContractError("refused", why);
const lastLine = (said: string): string => said.trim().split("\n").at(-1)?.replace(/^(fatal|error): /, "").slice(0, 200) ?? "";
const exists = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false);
/** Every file as its bytes are, whatever the folder's own attributes say. */
const AS_IT_IS = "* -text -eol -filter -ident -working-tree-encoding\n";
const PLAIN = ["-c", "core.bare=false", "-c", "core.fsmonitor=false", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "core.quotepath=false", "-c", "user.name=MOSS", "-c", "user.email=moss@localhost", "-c", "commit.gpgSign=false", "-c", "gc.auto=0", "-c", "core.hooksPath=/dev/null"];

/** git that must work: what it printed, or a refusal with its last words. */
async function must(dir: string, args: string[], o: { env?: Record<string, string>; input?: string; signal?: AbortSignal; what: string }): Promise<string> {
  const r = await personGit(dir, [...PLAIN, ...args], LONG_MS, { ...(o.env ? { env: o.env } : {}), ...(o.input === undefined ? {} : { input: o.input }), ...(o.signal ? { signal: o.signal } : {}), maxBytes: 64 * 1024 * 1024 });
  o.signal?.throwIfAborted();
  if (!r.ok) throw refuse(/no space left/i.test(r.err) ? "The disk is full." : `${o.what} ${lastLine(r.err)}`.trim());
  return r.out;
}

/** The text files of the copy at `top` with the line ends git would have written there, where the other computer's git had \r\n for
 *  them. As git itself judges it: a file that is no text, one the repository keeps with \r\n, and one it wants so everywhere stay. */
async function takeLineEnds(top: string, had: "every" | "text", signal?: AbortSignal): Promise<void> {
  const here = await lineEndsOf(top);
  const listed = await must(top, ["ls-files", "--eol", "-z", "-c", "-o", "--exclude-standard"], { what: "The copy's line ends couldn't be read.", ...(signal ? { signal } : {}) });
  for (const l of listed.split("\0")) {
    const m = /^i\/(\S*) +w\/(crlf|mixed) +attr\/([^\t]*)\t(.+)$/s.exec(l);
    if (m === null) continue;
    const [, kept, , attr, path] = m as unknown as [string, string, string, string, string];
    const named = attr.trim();
    if (/^-text/.test(named) || /eol=crlf/.test(named)) continue;
    // Kept with \r\n already: git leaves it so, unless the repository calls it text outright.
    if ((kept === "crlf" || kept === "mixed") && !/^text(?!=auto)/.test(named)) continue;
    if (named === "" ? had !== "every" || (here.every && here.crlf) : here.crlf && !/eol=lf/.test(named)) continue;
    signal?.throwIfAborted();
    const at = join(top, path);
    await writeFileInPieces(at, Buffer.from((await readFile(at)).toString("latin1").replaceAll("\r\n", "\n"), "latin1"));
  }
}

/** The copy's own repository, borrowing the folder's objects. */
interface Borrowed { top: string; git: string; index: string; repo?: Repo; common?: string }

async function indexTree(b: Borrowed, signal?: AbortSignal): Promise<string> {
  const own = join(b.git, "index-staged");
  await copyFile(join(b.repo!.gitDir, "index"), own).catch(() => {});
  return (await must(b.top, ["write-tree"], { env: { GIT_INDEX_FILE: own, GIT_OBJECT_DIRECTORY: join(b.git, "objects"), GIT_ALTERNATE_OBJECT_DIRECTORIES: join(b.common!, "objects") }, what: "What is staged couldn't be read.", ...(signal ? { signal } : {}) })).trim();
}

async function workTree(b: Borrowed, signal?: AbortSignal): Promise<string> {
  const env = { GIT_DIR: b.git, GIT_WORK_TREE: b.top, GIT_INDEX_FILE: b.index };
  const o = { env, what: "The folder couldn't be read.", ...(signal ? { signal } : {}) };
  await must(b.top, ["add", "-A", ...(b.repo === undefined ? ["-f"] : []), "--", "."], o);
  if ((await must(b.top, ["ls-files", "-s"], o)).split("\n").some((l) => l.startsWith("160000 "))) throw refuse("It holds another repository inside it (a submodule, say), which can't be moved yet.");
  return (await must(b.top, ["write-tree"], o)).trim();
}

/** What git ignores in a session's folder, as it names them (`node_modules/`, `.env`), with the folder they are in. */
export async function ignoredIn(path: string, userHome: string): Promise<{ top: string; names: string[] }> {
  const repo = ownRepo(await repoOf(path), userHome);
  if (repo === undefined) return { top: path, names: [] };
  const got = await personGit(repo.top, [...PLAIN, "ls-files", "-o", "-i", "--exclude-standard", "--directory", "-z"], 60_000, { maxBytes: 16 * 1024 * 1024 });
  return { top: repo.top, names: got.out.split("\0").filter((n) => n !== "").slice(0, 5_000) };
}

/** A repository over the whole home (someone's settings) isn't this folder's. */
const ownRepo = (found: Repo | undefined, userHome: string): Repo | undefined =>
  found !== undefined && resolve(found.top) !== resolve(userHome) && !resolve(userHome).startsWith(resolve(found.top) + sep) ? found : undefined;

/** Reads the folder at `path` into `out` (an empty folder of the caller's): the pack is `<pack>.pack` there. */
export async function packFolder(path: string, out: string, userHome: string, signal?: AbortSignal): Promise<{ carried: Carried; top: string; size: number; same(): Promise<boolean> }> {
  const repo = ownRepo(await repoOf(path), userHome);
  const top = repo?.top ?? path;
  const git = join(out, "git");
  const b: Borrowed = { top, git, index: join(out, "index-work"), ...(repo ? { repo } : {}) };
  const what = "The folder couldn't be read.";
  const format = repo !== undefined && (await readGit(top, ["rev-parse", "--show-object-format"]))?.out.trim() === "sha256" ? "sha256" as const : "sha1" as const;
  await must(out, ["init", "-q", "--bare", `--object-format=${format}`, "--template=", git], { what });
  await mkdir(join(git, "info"), { recursive: true });
  await writeFile(join(git, "info", "attributes"), AS_IT_IS);
  let shallow: string | undefined;
  if (repo !== undefined) {
    // (As seen from the folder, perhaps: a git before 2.31 can't be asked for its whole path.)
    const named = (await readGit(top, ["rev-parse", "--git-common-dir"]))?.out.trim();
    if (!named) throw refuse("Its repository couldn't be read.");
    const common = resolve(top, named);
    b.common = common;
    for (const under of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "BISECT_LOG"]) {
      if (await exists(join(repo.gitDir, under))) throw refuse("A merge or a rebase is under way in its folder. Finish it, or leave it, first.");
    }
    if ((await readGit(top, ["ls-files", "-u"]))?.out !== "") throw refuse("Its folder has files with conflicts. Settle them first.");
    if ((await readGit(top, ["config", "--bool", "core.sparseCheckout"]))?.out.trim() === "true") throw refuse("Only some of its repository's files are checked out, which can't be moved yet.");
    await mkdir(join(git, "objects", "info"), { recursive: true });
    await writeFile(join(git, "objects", "info", "alternates"), `${join(common, "objects")}\n`);
    await copyFile(join(common, "info", "exclude"), join(git, "info", "exclude")).catch(() => {});
    shallow = await readFile(join(common, "shallow"), "utf8").catch(() => undefined);
    if (shallow !== undefined) await writeFile(join(git, "shallow"), shallow);
  }
  const env = { GIT_DIR: git, GIT_WORK_TREE: top, GIT_INDEX_FILE: b.index };
  const o = { env, what, ...(signal ? { signal } : {}) };
  const index = repo === undefined ? undefined : await indexTree(b, signal);
  if (index !== undefined) await must(top, ["read-tree", index], o);
  const tree = await workTree(b, signal);
  const staged = index === undefined ? undefined : (await must(out, ["commit-tree", index, "-m", "staged", ...(repo!.head === undefined ? [] : ["-p", repo!.head])], o)).trim();
  const work = (await must(out, ["commit-tree", tree, "-m", "work", ...(staged === undefined ? [] : ["-p", staged])], o)).trim();
  const ends = repo === undefined ? undefined : await lineEndsOf(top);
  const refs = repo === undefined ? [] : repo.refs.filter((r) => r.branch === repo.branch || r.ref === repo.trunk?.ref || (repo.trunk !== undefined && r.branch === repo.trunk.branch)).slice(0, 64)
    .filter((r) => RefName.safeParse(r.ref).success);
  await must(out, ["pack-objects", "--revs", "-q", "--delta-base-offset", join(out, "pack")], { ...o, input: [...new Set([work, ...(repo?.head === undefined ? [] : [repo.head]), ...refs.map((r) => r.sha)])].join("\n") + "\n" });
  const pack = (await readdir(out)).find((n) => n.endsWith(".pack"));
  if (pack === undefined) throw refuse(what);
  const { size } = await lstat(join(out, pack));
  const name = (repo === undefined ? basename(path) : basename(repositoryName(repo))).replace(/[^A-Za-z0-9._ -]/g, "-").replace(/^[. ]+|[. ]+$/g, "").slice(0, 100) || "folder";
  const carried = Carried.parse({
    name, inside: relative(top, path).split(sep).join("/"), pack: pack.slice(0, -".pack".length), format, work,
    ...(repo === undefined ? {} : { git: {
      index: staged!, ...(repo.head === undefined ? {} : { head: repo.head }), ...(repo.branch === undefined ? {} : { branch: repo.branch }),
      refs: refs.map((r) => ({ ref: r.ref, sha: r.sha })), remotes: repo.remotes.flatMap((r) => { const url = withoutPassword(r.url); return /^[A-Za-z0-9][\w.-]{0,99}$/.test(r.name) ? [{ name: r.name, url }] : []; }),
      ...(shallow === undefined ? {} : { shallow }),
      ...(ends!.every ? { lineEnds: "every" as const } : ends!.crlf ? { lineEnds: "text" as const } : {}),
    } }),
  });
  return {
    carried, top, size,
    /** Whether the folder is still what was read: nothing written since. */
    same: async () => {
      if (await workTree(b) !== tree) return false;
      if (repo === undefined) return true;
      const now = await repoOf(path);
      return now?.head === repo.head && now?.branch === repo.branch && await indexTree(b) === index;
    },
  };
}

/** A remote's address without a password written into it: each computer has its own sign-in. */
function withoutPassword(url: string): string {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return url;
    u.username = ""; u.password = "";
    return u.toString();
  } catch { return url; }
}

/** Writes a carried folder into `under`, whole or not at all, from its pack at `file`; answers the folder made, and the session's in it. */
export async function placeFolder(c: Carried, file: string, under: string, signal?: AbortSignal): Promise<{ top: string; path: string }> {
  await mkdir(under, { recursive: true });
  const beside = join(under, `.${c.name}.${randomBytes(4).toString("hex")}`);
  const what = "The copy couldn't be written there.";
  const env = { GIT_DIR: join(beside, ".git"), GIT_WORK_TREE: beside };
  const o = { env, what, ...(signal ? { signal } : {}) };
  const git = (...args: string[]) => must(beside, args, o);
  try {
    await must(under, ["init", "-q", `--object-format=${c.format}`, "--template=", "-b", "moss-moving", beside], { what });
    const dir = join(beside, ".git");
    await mkdir(join(dir, "info"), { recursive: true });
    await writeFile(join(dir, "info", "attributes"), AS_IT_IS);
    if (c.git?.shallow !== undefined) await writeFile(join(dir, "shallow"), c.git.shallow);
    const pack = join(dir, "objects", "pack", `${c.pack}.pack`);
    await mkdir(dirname(pack), { recursive: true });
    await link(file, pack).catch(() => copyFile(file, pack));
    await git("index-pack", pack);
    await git("read-tree", `${c.work}^{tree}`);
    await git("checkout-index", "-a", "-f", "-q");
    // Read again from the disk: the same tree, or it isn't the folder.
    await git("add", "-A", "-f", "--", ".");
    if ((await git("write-tree")).trim() !== (await git("rev-parse", `${c.work}^{tree}`)).trim()) throw refuse("The copy there doesn't match the folder: a name there can't be the same, perhaps.");
    if (c.git === undefined) await rm(dir, { recursive: true, force: true });
    else {
      const g = c.git;
      for (const r of g.refs) await git("update-ref", r.ref, r.sha);
      for (const r of g.remotes) { await git("config", `remote.${r.name}.url`, r.url); await git("config", `remote.${r.name}.fetch`, `+refs/heads/*:refs/remotes/${r.name}/*`); }
      if (g.branch !== undefined) {
        await git("check-ref-format", "--branch", g.branch);
        await git("symbolic-ref", "HEAD", `refs/heads/${g.branch}`);
        const up = g.remotes.find((r) => g.refs.some((x) => x.ref === `refs/remotes/${r.name}/${g.branch}`));
        if (up !== undefined) { await git("config", `branch.${g.branch}.remote`, up.name); await git("config", `branch.${g.branch}.merge`, `refs/heads/${g.branch}`); }
      } else if (g.head !== undefined) await git("update-ref", "--no-deref", "HEAD", g.head);
      await git("read-tree", `${g.index}^{tree}`);
      await rm(join(dir, "info", "attributes"), { force: true });
      if (g.lineEnds !== undefined) await takeLineEnds(beside, g.lineEnds, signal);
      // Says only which files differ, which is as it should be.
      await personGit(beside, ["update-index", "-q", "--refresh"], LONG_MS);
    }
    if (c.inside !== "") await mkdir(join(beside, c.inside), { recursive: true });
    signal?.throwIfAborted();
    for (let n = 1; ; n++) {
      const top = join(under, n === 1 ? c.name : `${c.name}-${n}`);
      if (await exists(top)) continue;
      await rename(beside, top);
      return { top, path: c.inside === "" ? top : join(top, c.inside) };
    }
  } catch (err) {
    await rm(beside, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

/** The carried folder as a worktree of `clone`, a clone of the same repository there: on its own branch, or on a new one beside it
 *  when the clone has that branch elsewhere or at another commit. The clone's own folder and branches stay as they are. */
export async function placeWorktree(c: Carried, file: string, clone: string, under: string, signal?: AbortSignal): Promise<{ top: string; path: string; branch?: string; undo(): Promise<void> }> {
  const g = c.git;
  const repo = await repoOf(clone);
  if (g?.head === undefined || g.shallow !== undefined || repo === undefined) throw refuse("That clone can't take a worktree.");
  const what = "The copy couldn't be written there.";
  const carrier = join(under, `.${c.name}.${randomBytes(4).toString("hex")}`);
  const objects = resolve(repo.top, (await must(repo.top, ["rev-parse", "--git-path", "objects"], { what })).trim());
  await mkdir(under, { recursive: true });
  let top = "";
  let made: string | undefined;
  const undo = async () => {
    if (top !== "") await personGit(repo.top, ["worktree", "remove", "--force", top]);
    if (made !== undefined) await personGit(repo.top, ["update-ref", "-d", `refs/heads/${made}`, g.head!]);
  };
  try {
    await must(under, ["init", "-q", "--bare", `--object-format=${c.format}`, "--template=", carrier], { what });
    await mkdir(join(carrier, "info"), { recursive: true });
    await writeFile(join(carrier, "info", "attributes"), AS_IT_IS);
    await mkdir(join(carrier, "objects", "info"), { recursive: true });
    await writeFile(join(carrier, "objects", "info", "alternates"), `${objects}\n`);
    const pack = join(objects, "pack", `${c.pack}.pack`);
    if (!await exists(pack)) { await mkdir(dirname(pack), { recursive: true }); await link(file, pack).catch(() => copyFile(file, pack)); await must(repo.top, ["index-pack", pack], { what, ...(signal ? { signal } : {}) }); }
    let branch = g.branch;
    if (branch !== undefined) {
      await must(repo.top, ["check-ref-format", "--branch", branch], { what });
      const has = (b: string) => repo.refs.find((r) => r.remote === undefined && r.branch === b);
      const free = (b: string) => { const r = has(b); return r === undefined || (r.sha === g.head && r.at === undefined); };
      for (let n = 1; !free(branch); n++) branch = `${g.branch}-moved${n === 1 ? "" : `-${n}`}`;
      if (has(branch) === undefined) { await must(repo.top, ["update-ref", `refs/heads/${branch}`, g.head, ""], { what }); made = branch; }
    }
    const name = (branch ?? c.name).replace(/^moss\//, "").replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[.-]+/, "") || "work";
    let dest = join(under, name);
    for (let n = 2; await exists(dest); n++) dest = join(under, `${name}-${n}`);
    await must(repo.top, ["worktree", "add", "--no-checkout", ...(branch === undefined ? ["--detach", dest, g.head] : [dest, branch])], { what });
    top = dest;
    const env = { GIT_DIR: carrier, GIT_WORK_TREE: dest, GIT_INDEX_FILE: join(carrier, "index") };
    const git = (...args: string[]) => must(dest, args, { env, what, ...(signal ? { signal } : {}) });
    await git("read-tree", `${c.work}^{tree}`);
    await git("checkout-index", "-a", "-f", "-q");
    await git("add", "-A", "-f", "--", ".", ":(exclude,top).git");
    if ((await git("write-tree")).trim() !== (await git("rev-parse", `${c.work}^{tree}`)).trim()) throw refuse("The copy there doesn't match the folder: a name there can't be the same, perhaps.");
    await must(dest, ["read-tree", `${g.index}^{tree}`], { what });
    if (g.lineEnds !== undefined) await takeLineEnds(dest, g.lineEnds, signal);
    await personGit(dest, ["update-index", "-q", "--refresh"], LONG_MS);
    if (c.inside !== "") await mkdir(join(dest, c.inside), { recursive: true });
    signal?.throwIfAborted();
    return { top: dest, path: c.inside === "" ? dest : join(dest, c.inside), ...(branch === undefined ? {} : { branch }), undo };
  } catch (err) {
    await undo().catch(() => {});
    throw err;
  } finally { await rm(carrier, { recursive: true, force: true }).catch(() => {}); }
}
