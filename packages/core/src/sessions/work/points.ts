// A coding session's files as they were before each message of the person's, so they can go back to one (`/rewind`): a tree of the whole
// checkout per message, read by git into MOSS's own place beside its records. Nothing of the person's repository is written: not its index,
// its objects, its branches or its commits. Their own git reads the files, with their line ends and filters.
//
// * Only a folder under git has them. What git ignores isn't in them, and going back leaves it as it is: what it ignores now, and what it
//   ignored at the point, by the `.gitignore` files of then. Neither is counted.
// * Going back changes files alone: the conversation, the branch and what is staged stay. The files as they are now are kept as a point of
//   their own first, so going back can be undone the same way.
// * The files are read again as each turn ends (`settle`): what differs between that and the next message was changed after
//   the agent's turn: by the person, most likely, but a command still running may have written it too. What going back would undo of that is
//   marked (`after`), and nobody is named.
// * What they take stays bounded, and nobody has to think of it. Only what the person's repository doesn't hold already is written, and of that no
//   file over `LARGE` and no more than `AT_ONCE` in one reading: the others, and a file that can't be read, are named with the point (`left`), stay as they are when the files go
//   back, and the look says which. What no kept point needs is cleared away once the session has been quiet (`QUIET_MS`), at the latest every
//   `TURNS`th turn, and past `TOTAL` for the session its oldest points go.
// * What would change is read first (`look`) and named by the state it was read from: going back to it does nothing once a file has changed
//   since (`now`).
import { constants } from "node:fs";
import { access, chmod, copyFile, lstat, mkdir, readdir, readFile, rename, rm, rmdir, utimes, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { SessionPoint, SessionPointLook } from "@waifucave/moss-protocol";
import { ContractError } from "../../contracts/common";
import { writeJsonAtomic } from "../atomic-file";
import { personGit, readGit } from "./git";

const POINTS_MAX = 50;
const FILES_MAX = 500;
/** The person's message waits this long at most for its point; a folder too large for it has none for that message. */
const KEEP_MS = 15_000;
const LOOK_MS = 60_000;
const MB = 1024 * 1024;
const WHOLE_BYTES = 256 * MB;
const WHOLE_SAFE_BYTES = WHOLE_BYTES - 4 * MB;
/** The room a session's points take, as the notes above say it. */
export interface PointsRoom { large: number; atOnce: number; total: number }
export const POINTS_ROOM: PointsRoom = { large: 20 * MB, atOnce: 100 * MB, total: 500 * MB };
/** With more files than this left out, a point would say little: none is kept for that message. */
const LEFT_MAX = 1_000;
const QUIET_MS = 30_000;
const TURNS = 10;
/** With more files than this only the ones known to be the person's alone are looked at again, not every file. */
const ALONE_MAX = 50_000;
/** The large files a look names. */
const LARGE_SHOWN = 20;

/** A file too large to be kept, as it was then. */
interface Left { path: string; size: number; at: number }
interface Read { tree: string; left: Left[]; /** The files only the person may open: all of them, or in a folder of very many (`ALONE_MAX`) those that are known (`some`). */ alone: string[]; some?: true }
interface Kept { id: string; at: number; text: string; tree: string; top: string; /** The files as the turn it began left them. */ end?: string; left?: Left[]; /** The files only the person could open: all, or those that were known. */ alone?: string[]; own?: string[] }
interface Place { top: string; dir: string; /** The person's own index, only ever read. */ own: string; env: Record<string, string> }

const refuse = (why: string) => new ContractError("refused", why);
const FULL = "The disk is full.";
const SAFE = ["-c", "core.fsmonitor=false", "-c", "core.quotepath=false", "-c", "core.safecrlf=false", "-c", "core.sparseCheckout=false", "-c", "core.hooksPath=/dev/null", "-c", "advice.addEmbeddedRepo=false"];

export function pointsDir(home: string, session: string): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(session)) throw new Error("not a session id");
  return join(home, "run", "points", session);
}

export interface FolderPointsDeps { home: string; userHome: string; now(): number; /** The files of a session went back. */ wentBack?(session: string): void; /** Tests shorten these. */ keepMs?: number; quietMs?: number; parallelIndexBytes?: number; aloneMax?: number; room?: PointsRoom; log?(line: string): void }

export class FolderPoints {
  /** One reading or writing of a session's points at a time. */
  readonly #turn = new Map<string, Promise<unknown>>();
  /** The pre-turn reading only. A tool needn't wait for a later look or tidy. */
  readonly #reading = new Map<string, Promise<void>>();
  /** Sessions whose folder took too long to read once: no message waits for it again. */
  readonly #slow = new Set<string>();

  /** The clearing that waits for a session to be quiet, and the turns since its last. */
  readonly #quiet = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #turns = new Map<string, number>();

  readonly #keepMs: number;
  readonly #room: PointsRoom;

  constructor(readonly deps: FolderPointsDeps) { this.#keepMs = deps.keepMs ?? KEEP_MS; this.#room = deps.room ?? POINTS_ROOM; }

  /** A backend that waits at every tool can let the model answer in parallel.
   *  keep, settle, look and back still run in order on the same private index. */
  begin(session: string, folder: string, text: string): void {
    const reading = this.keep(session, folder, text);
    this.#reading.set(session, reading);
    const done = () => { if (this.#reading.get(session) === reading) this.#reading.delete(session); };
    void reading.then(done, done);
  }

  reading(session: string): Promise<void> | undefined { return this.#reading.get(session); }
  async finishReadings(): Promise<void> { await Promise.all(this.#reading.values()); }

  /** The files as they are now, before the message `text` is worked on. Never keeps a message from going: without a point where it can't. */
  async keep(session: string, folder: string, text: string): Promise<void> {
    clearTimeout(this.#quiet.get(session));
    if (this.#slow.has(session)) return;
    const requested = performance.now();
    await this.#inTurn(session, async () => {
      const place = await this.#place(session, folder);
      if (place === undefined) return;
      const began = performance.now();
      const late = () => performance.now() - began >= this.#keepMs;
      const read = await this.#files(place, this.#keepMs).catch((err: unknown) => { if (late()) this.#slow.add(session); throw err; });
      if (late()) { this.#slow.add(session); throw new Error("the folder took too long to read"); }
      await this.#add(session, { text, top: place.top, ...stay(read) });
      if (performance.now() - requested > 500) this.deps.log?.(`rewind: prepare ${Math.round(began - requested)} ms, snapshot ${Math.round(performance.now() - began)} ms`);
    }).catch((err: unknown) => this.deps.log?.(`points: ${session}: none kept: ${err instanceof Error ? err.message : "unknown"}`));
  }

  /** The files as the turn that just ended leaves them. */
  async settle(session: string, folder: string): Promise<void> {
    await this.#inTurn(session, async () => {
      const last = (await this.#read(session)).at(-1);
      const place = last === undefined ? undefined : await this.#place(session, folder);
      if (last === undefined || place === undefined || last.top !== place.top) return;
      const read = await this.#files(place, LOOK_MS);
      this.#write(session, (await this.#read(session)).map((p) => (p.id === last.id ? { ...p, end: read.tree } : p)));
      await this.#know(session, place, read);
    }).catch((err: unknown) => this.deps.log?.(`points: ${session}: a turn's end wasn't read: ${err instanceof Error ? err.message : "unknown"}`));
    const turns = (this.#turns.get(session) ?? 0) + 1;
    this.#turns.set(session, turns);
    if (turns >= TURNS) return this.tidy(session, folder);
    clearTimeout(this.#quiet.get(session));
    const timer = setTimeout(() => void this.tidy(session, folder), this.deps.quietMs ?? QUIET_MS);
    timer.unref?.();
    this.#quiet.set(session, timer);
  }

  /** Clears away what no kept point needs, and the oldest points while the rest takes too much. */
  async tidy(session: string, folder: string): Promise<void> {
    clearTimeout(this.#quiet.get(session));
    this.#quiet.delete(session);
    this.#turns.delete(session);
    await this.#inTurn(session, async () => {
      const place = await this.#place(session, folder);
      if (place === undefined) return;
      const all = await this.#read(session);
      let keep = all.filter((p) => p.top === place.top);
      for (;;) {
        if (keep.length !== all.length) this.#write(session, keep);
        const took = await this.#sweep(place, keep);
        if (took <= this.#room.total || keep.length <= 1) return;
        keep = keep.slice(Math.ceil(keep.length / 4));
      }
    }).catch((err: unknown) => this.deps.log?.(`points: ${session}: nothing cleared: ${err instanceof Error ? err.message : "unknown"}`));
  }

  /** Removes the objects neither these points nor the index need, from MOSS's own place alone; the bytes that stay. */
  async #sweep(place: Place, points: readonly Kept[]): Promise<number> {
    const need = new Set<string>();
    const names = (out: string, at: number) => { for (const l of out.split("\n")) { const id = l.split(" ")[at]; if (id !== undefined && /^[0-9a-f]{40,64}$/.test(id)) need.add(id); } };
    const trees = [...new Set(points.flatMap((p) => [p.tree, ...(p.end === undefined ? [] : [p.end])]))];
    // Every name read, or nothing is removed.
    if (trees.length > 0) names(await this.#git(place, ["rev-list", "--objects", "--missing=allow-any", "--stdin"], LOOK_MS, { input: `${trees.join("\n")}\n`, whole: true }), 0);
    names(await this.#git(place, ["ls-files", "-s"], LOOK_MS, { whole: true }), 1);
    const root = join(place.dir, "objects");
    let took = 0;
    for (const d of await readdir(root)) {
      if (!/^[0-9a-f]{2}$/.test(d)) continue;
      for (const f of await readdir(join(root, d))) {
        const at = join(root, d, f);
        if (need.has(d + f)) took += (await lstat(at)).size;
        else await rm(at, { force: true });
      }
    }
    return took;
  }

  /** The points of a session, the newest first; undefined for a folder without git. */
  async list(session: string, folder: string): Promise<SessionPoint[] | undefined> {
    await this.reading(session);
    const repo = await this.#repo(folder);
    if (repo === undefined) return undefined;
    return (await this.#read(session)).filter((p) => p.top === repo.top).map(({ id, at, text }) => ({ id, at, text })).reverse();
  }

  /** What going back to a point would do to the files, and the state that was read. */
  async look(session: string, folder: string, point: string): Promise<SessionPointLook> {
    return this.#inTurn(session, async () => {
      const { place, kept } = await this.#find(session, folder, point);
      const read = await this.#files(place, LOOK_MS);
      const now = read.tree;
      await this.#know(session, place, read);
      const after = await this.#afterTurns(place, session, kept, now);
      const { files, stays } = await this.#between(place, read, kept);
      const all = files.map((f) => (after.has(f.path) ? { ...f, after: true as const } : f));
      const large = (await changedLeft(place.top, kept.left ?? [], read.left)).filter((f) => !stays.has(f));
      return { now, after: all.filter((f) => "after" in f).length, files: all.slice(0, FILES_MAX), total: all.length, large: large.slice(0, LARGE_SHOWN), largeTotal: large.length };
    });
  }

  /** The files as they were at a point. `now` is what `look` answered: anything changed since then is refused, and nothing is done. */
  async back(session: string, folder: string, point: string, now: string): Promise<{ files: number }> {
    return this.#inTurn(session, async () => {
      const { place, kept } = await this.#find(session, folder, point);
      const read = await this.#files(place, LOOK_MS);
      if (read.tree !== now) throw refuse("The files changed since you looked. Nothing was done: look again.");
      const { files: all, stays } = await this.#between(place, read, kept);
      if (all.length === 0) return { files: 0 };
      // Where a file comes back a folder may stand now: with something in it that no point has, it stays.
      const goes = new Set(all.filter((f) => f.what === "goes").map((f) => f.path));
      for (const f of all) if (f.what !== "goes") await onlyThese(place.top, f.path, goes);
      await this.#add(session, { text: BEFORE, top: place.top, ...stay(read) });
      const env = { ...place.env, GIT_INDEX_FILE: join(place.dir, "index-back") };
      await this.#git(place, ["read-tree", kept.tree], LOOK_MS, { env });
      let stuck: unknown;
      // Away first: a folder may stand now where a file comes back.
      for (const f of all) {
        if (f.what !== "goes") continue;
        const at = join(place.top, f.path);
        await rm(at, { force: true }).catch((err: unknown) => { stuck ??= err; });
        for (let d = dirname(at); d.startsWith(resolve(place.top) + sep); d = dirname(d)) { try { await rmdir(d); } catch { break; } }
      }
      const write = all.filter((f) => f.what !== "goes").map((f) => f.path);
      // git writes every file for anyone to read: one that is the person's alone stays so.
      const own = await this.#aloneOf(place, session, kept, write);
      // (git writes every file it can before it says that one didn't go.)
      if (write.length > 0) await this.#git(place, ["checkout-index", "-f", "-z", "--stdin"], LOOK_MS, { env, input: `${write.join("\0")}\0` }).catch((err: unknown) => { stuck ??= err; });
      for (const p of write) if (own.has(p)) await makeOwn(join(place.top, p)).catch((err: unknown) => { stuck ??= err; });
      await rm(join(place.dir, "index-back"), { force: true });
      // Out of the points: what is ignored again, now that the rules of then are back; and what went, or a disk that ignores case would find it
      // in the file that came back under the same letters.
      const out = [...stays, ...goes];
      if (out.length > 0) await this.#git(place, ["update-index", "--force-remove", "-z", "--stdin"], LOOK_MS, { input: `${out.join("\0")}\0` }).catch((err: unknown) => { stuck ??= err; });
      this.deps.wentBack?.(session);
      if (stuck !== undefined) throw refuse(`${stuck instanceof ContractError && stuck.message === FULL ? "The disk is full, so not" : "Not"} every file could be put back. The files as they were are kept: choose "${BEFORE}" to have them again.`);
      return { files: all.length };
    });
  }

  #inTurn<T>(session: string, run: () => Promise<T>): Promise<T> {
    const mine = (this.#turn.get(session) ?? Promise.resolve()).catch(() => {}).then(run);
    this.#turn.set(session, mine);
    void mine.catch(() => {}).finally(() => { if (this.#turn.get(session) === mine) this.#turn.delete(session); });
    return mine;
  }

  /** The folder's repository; one over the whole home (someone's settings) isn't this folder's. */
  async #repo(folder: string): Promise<{ top: string; gitDir: string; common: string } | undefined> {
    // A snapshot needs the work tree, its index and the common object store, never
    // the branches and remotes. One Git invocation also handles linked worktrees.
    // (The common store may be named as seen from the folder: a git before 2.31 can't be asked for its whole path.)
    const where = await readGit(folder, ["rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"]);
    if (!where || where.cut) return undefined;
    const [top, gitDir, common, extra] = where.out.trimEnd().split(/\r?\n/);
    if (!top || !gitDir || !common || extra !== undefined) return undefined;
    const home = resolve(this.deps.userHome), at = resolve(top);
    return at === home || home.startsWith(at + sep) ? undefined : { top, gitDir, common: resolve(folder, common) };
  }

  async #place(session: string, folder: string): Promise<Place | undefined> {
    const repo = await this.#repo(folder);
    if (repo === undefined) return undefined;
    const dir = pointsDir(this.deps.home, session);
    await mkdir(join(dir, "objects"), { recursive: true, mode: 0o700 });
    // (Under a name of its own: a session begun before the copy kept the index's time has one called `index`, which may take an edit for none.)
    const index = join(dir, "index-timed");
    // The person's own index knows which files are as they were: with a copy of it only the others are read.
    if (!await lstat(index).then(() => true, () => false)) {
      await copyIndex(join(repo.gitDir, "index"), index).catch(() => { /* a repository with nothing in it yet */ });
      await rm(join(dir, "index"), { force: true });
    }
    return { top: repo.top, dir, own: join(repo.gitDir, "index"), env: { GIT_DIR: repo.gitDir, GIT_WORK_TREE: repo.top, GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: join(dir, "objects"), GIT_ALTERNATE_OBJECT_DIRECTORIES: alternate(join(repo.common, "objects")) } };
  }

  async #git(place: Place, args: string[], ms: number, more: { env?: Record<string, string>; input?: string; /** All it says is needed: refused where it says more than is read. */ whole?: true } = {}): Promise<string> {
    const { whole, ...rest } = more, maxBytes = whole ? WHOLE_BYTES : 64 * MB;
    const began = performance.now();
    const r = await personGit(place.top, [...SAFE, ...args], ms, { env: place.env, maxBytes, ...rest });
    if (performance.now() - began > 200) this.deps.log?.(`rewind: git ${args[0]} ${Math.round(performance.now() - began)} ms`);
    if (whole && r.ok && r.out.length > WHOLE_SAFE_BYTES) throw refuse("The folder has too many files.");
    if (!r.ok) throw refuse(/no space left|out of disk ?space|disk quota exceeded/i.test(r.err) ? FULL : "The folder's files couldn't be read. Nothing was done.");
    return r.out;
  }

  /** The files as they are now, but for the ones too large to keep. */
  async #files(place: Place, ms: number): Promise<Read> {
    const by = performance.now() + ms;
    const rest = () => Math.max(1, by - performance.now());
    // One of a reading that was stopped: this index is MOSS's own, and read one at a time.
    await rm(`${place.env.GIT_INDEX_FILE}.lock`, { force: true });
    // On a large index, let Git preload the tracked paths in parallel while its
    // directory walk finds the others. Both read the very same index, including
    // staged files and deletions. Small checkouts keep a single invocation.
    const parallel = await lstat(place.env.GIT_INDEX_FILE!).then(s => s.size >= (this.deps.parallelIndexBytes ?? MB), () => false);
    const changed = async (env: Record<string, string>) => {
      const read = (args: string[]) => this.#git(place, args, rest(), { env, whole: true });
      let paths: string;
      if (parallel) {
        const [others, tracked] = await Promise.allSettled([
          read(["ls-files", "-o", "--exclude-standard", "-z"]),
          read(["diff-files", "--name-only", "--no-ext-diff", "--no-textconv", "--no-renames", "--ignore-submodules=none", "-z"]),
        ]);
        if (others.status === "rejected") throw others.reason;
        if (tracked.status === "rejected") throw tracked.reason;
        if (others.value.length + tracked.value.length > WHOLE_SAFE_BYTES) throw refuse("The folder has too many files.");
        paths = others.value + tracked.value;
      } else paths = await read(["ls-files", "-o", "-m", "--exclude-standard", "-z"]);
      return [...new Set(paths.split("\0"))].filter(p => p !== "");
    };
    // Read beside git's own look at the folder, which waits for the same files.
    const listed = this.#git(place, ["ls-files", "-z"], rest(), { whole: true }).then(async (out) => {
      const files = out.split("\0").filter((p) => p !== ""), some = files.length > (this.deps.aloneMax ?? ALONE_MAX);
      return { some, alone: some ? [] : await aloneIn(place.top, files) };
    });
    listed.catch(() => { /* said where it is waited for */ });
    const all = await changed(place.env);
    // A repository inside is its own; one with no commit yet can't even be named in a tree.
    const bare = (await Promise.all(all.map(async (p) => (p.endsWith("/") && (await readGit(join(place.top, p), ["rev-parse", "--verify", "-q", "HEAD"])) === undefined ? [p.slice(0, -1)] : [])))).flat();
    const now = bare.length === 0 ? all : all.filter((p) => !bare.includes(p.slice(0, -1)) || !p.endsWith("/"));
    let left: Left[] = [];
    if (now.length > 0) {
      left = await tooLarge(place.top, now, this.#room, async () => new Set(await changed({ ...place.env, GIT_INDEX_FILE: place.own })));
      if (left.length > LEFT_MAX) throw refuse("Too much in the folder is new to be kept.");
      // Git has already checked the whole index, including deletions. For a small
      // change, give add those literal names instead of walking the entire tree again.
      // Keep the whole-tree form for exclusions, nested repositories and non-UTF8 names.
      const without = [...left.map((f) => f.path), ...bare];
      const named = without.length === 0 && now.length <= 64 && now.every(p => !p.endsWith("/") && !p.includes("\ufffd"));
      // (A name behind a folder that is a link now can't be given to git: the whole tree says it.)
      const byName = named && await this.#git(place, ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"], rest(), { input: now.map(p => `:(literal)${p}`).join("\0") }).then(() => true, () => false);
      if (!byName) {
        await this.#git(place, ["add", "-A", ...(without.length === 0 ? ["--", "."] : ["--pathspec-from-file=-", "--pathspec-file-nul"])], rest(), without.length === 0 ? {} : { input: [".", ...without.map((p) => `:(exclude,literal)${p}`)].join("\0") });
      }
    }
    return { tree: (await this.#git(place, ["write-tree"], rest())).trim(), left, ...await this.#alone(place, listed, now) };
  }

  /** In a folder of very many files the next reading looks only at what is known: what this one found goes with the newest point, beside what
   *  that one has of files that are gone now. */
  async #know(session: string, place: Place, read: Read): Promise<void> {
    if (read.some !== true) return;
    const all = await this.#read(session), last = all.filter((p) => p.top === place.top).at(-1);
    if (last === undefined || last.alone !== undefined) return;
    const gone = (await Promise.all((last.own ?? []).map(async (p) => (await lstat(join(place.top, p)).then(() => [], () => [p]))))).flat();
    this.#write(session, all.map((p) => (p === last ? { ...p, own: [...new Set([...gone, ...read.alone])].sort() } : p)));
  }

  async #alone(place: Place, listed: Promise<{ some: boolean; alone: string[] }>, now: readonly string[]): Promise<Pick<Read, "alone" | "some">> {
    const { some, alone } = await listed;
    const known = !some ? [] : ((p) => p?.alone ?? p?.own ?? [])((await this.#readAt(place.dir)).filter((p) => p.top === place.top).at(-1));
    return { alone: [...new Set([...alone, ...await aloneIn(place.top, [...known, ...now])])].sort(), ...(some ? { some: true } : {}) };
  }

  /** Those of `write` that only the person may open once they are back: a file that is there keeps what it is now, and one that is gone is
   *  as it last was in a point, from the newest down to the one gone back to. */
  async #aloneOf(place: Place, session: string, kept: Kept, write: readonly string[]): Promise<ReadonlySet<string>> {
    const own = new Set<string>();
    if (process.platform === "win32") return own;
    const all = (await this.#read(session)).filter((p) => p.top === place.top), since = all.slice(all.findIndex((p) => p.id === kept.id)).reverse();
    const marked = new Set(since.flatMap((p) => p.alone ?? p.own ?? []));
    let gone: string[] = [];
    for (const p of write) {
      const s = await lstat(join(place.top, p)).catch(() => undefined);
      if (s?.isFile() === true) { if ((s.mode & 0o077) === 0) own.add(p); } else if (marked.has(p)) gone.push(p);
    }
    for (const point of since) {
      if (gone.length === 0) break;
      const alone = new Set(point.alone ?? point.own ?? []);
      for (const p of gone) if (alone.has(p)) own.add(p);
      gone = gone.filter((p) => !alone.has(p));
      // Not among them though the point has the file, and all of them are known: it was open to others then.
      if (gone.length === 0 || point.alone === undefined) continue;
      const had = new Set((await this.#git(place, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", point.tree], LOOK_MS, { whole: true })).split("\0"));
      gone = gone.filter((p) => !had.has(p));
    }
    return own;
  }

  /** What going from the files as they are to a point does, file by file. A repository inside the folder is its own, and left alone; so is
   *  a file that was too large to keep at either, and one git ignores now or ignored then. `stays`: those ignored then alone. */
  async #between(place: Place, { tree: from, left }: Read, { tree: to, left: then }: Kept): Promise<{ files: SessionPointLook["files"]; stays: ReadonlySet<string> }> {
    const large = new Set([...left, ...(then ?? [])].map((f) => f.path));
    const raw = (await this.#git(place, ["diff-tree", "-r", "-z", "--no-renames", "--raw", from, to], LOOK_MS)).split("\0");
    const counts = new Map<string, { added: number; removed: number }>();
    for (const l of (await this.#git(place, ["diff-tree", "-r", "-z", "--no-renames", "--numstat", from, to], LOOK_MS)).split("\0")) {
      const m = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(l);
      if (m && m[1] !== "-") counts.set(m[3]!, { added: Number(m[1]), removed: Number(m[2]) });
    }
    let out: SessionPointLook["files"] = [];
    let rules = false;
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const m = /^:(\d+) (\d+) \S+ \S+ ([A-Z])/.exec(raw[i]!);
      const path = raw[i + 1]!;
      if (path === ".gitignore" || path.endsWith("/.gitignore")) rules = true;
      if (m === null || m[1] === "160000" || m[2] === "160000" || large.has(path)) continue;
      out.push({ path, what: m[3] === "A" ? "comes-back" : m[3] === "D" ? "goes" : "changes", ...(counts.get(path) ?? {}) });
    }
    const goes = () => out.filter((f) => f.what === "goes").map((f) => f.path);
    const stays = !rules ? new Set<string>() : await this.#ignoredThen(place, to, [...goes(), ...left.filter((f) => !(then ?? []).some((t) => t.path === f.path)).map((f) => f.path)]);
    out = out.filter((f) => !stays.has(f.path));
    // There now and in no reading: ignored now. It isn't written over. On a disk that ignores case a file that goes away answers to its name
    // of then as well: that one makes room.
    const making = new Map(goes().map((p) => [folded(p), p]));
    const makesRoom = async (path: string): Promise<boolean> => {
      const other = making.get(folded(path));
      if (other === undefined) return false;
      const [a, b] = await Promise.all([path, other].map((p) => lstat(join(place.top, p), { bigint: true }).catch(() => undefined)));
      return a !== undefined && b !== undefined && a.ino === b.ino && a.dev === b.dev;
    };
    const there = new Set((await Promise.all(out.filter((f) => f.what === "comes-back").map(async (f) => {
      // Behind a link or a file where its folder was: that one makes room, or it is none of the points' and stays.
      const instead = await notFolder(place.top, f.path);
      if (instead !== undefined) return await makesRoom(instead) ? [] : [f.path];
      const now = await lstat(join(place.top, f.path)).catch(() => undefined);
      return now === undefined || now.isDirectory() || await makesRoom(f.path) ? [] : [f.path];
    }))).flat());
    return { files: out.filter((f) => !there.has(f.path)), stays };
  }

  /** Those of `paths`, none of them in a point, that git ignored then: read from the point's own `.gitignore` files, set out alone in MOSS's place. */
  async #ignoredThen(place: Place, tree: string, paths: readonly string[]): Promise<ReadonlySet<string>> {
    if (paths.length === 0) return new Set();
    const at = join(place.dir, "rules");
    const index = join(place.dir, "index-rules");
    const clear = () => Promise.all([rm(at, { recursive: true, force: true }), rm(index, { force: true }), rm(`${index}.lock`, { force: true })]);
    await clear();
    try {
      const env = { ...place.env, GIT_INDEX_FILE: index };
      await this.#git(place, ["read-tree", tree], LOOK_MS, { env });
      const files = (await this.#git(place, ["ls-files", "-z"], LOOK_MS, { env, whole: true })).split("\0").filter((f) => f === ".gitignore" || f.endsWith("/.gitignore"));
      // One path that is always ignored: git ends well only when some are.
      const asked = ".moss-asked";
      await mkdir(join(at, asked), { recursive: true, mode: 0o700 });
      await writeFile(join(at, asked, ".gitignore"), "*\n");
      if (files.length > 0) await this.#git(place, ["checkout-index", "-f", "-z", "--stdin", `--prefix=${at}/`], LOOK_MS, { env, input: `${files.join("\0")}\0` });
      const said = await this.#git(place, ["-C", at, "check-ignore", "--no-index", "-z", "--stdin"], LOOK_MS, { env: { ...env, GIT_WORK_TREE: at }, input: `${[...paths, `${asked}/x`].join("\0")}\0`, whole: true });
      return new Set(said.split("\0").filter((f) => f !== "" && f !== `${asked}/x`));
    } finally { await clear(); }
  }

  /** What changed since a point after the agent's turns: between each turn's end and the next message, and since the last. */
  async #afterTurns(place: Place, session: string, from: Kept, now: string): Promise<Set<string>> {
    const since = (await this.#read(session)).filter((p) => p.top === place.top);
    const out = new Set<string>();
    for (let i = since.findIndex((p) => p.id === from.id); i >= 0 && i < since.length; i++) {
      const end = since[i]!.end, next = since[i + 1]?.tree ?? now;
      if (end === undefined || end === next) continue;
      for (const path of (await this.#git(place, ["diff-tree", "-r", "-z", "--no-renames", "--name-only", end, next], LOOK_MS)).split("\0")) if (path !== "") out.add(path);
    }
    return out;
  }

  async #find(session: string, folder: string, point: string): Promise<{ place: Place; kept: Kept }> {
    const place = await this.#place(session, folder);
    const kept = place === undefined ? undefined : (await this.#read(session)).find((p) => p.id === point && p.top === place.top);
    if (place === undefined || kept === undefined) throw new ContractError("not_found", "The files of that message aren't kept any more.");
    return { place, kept };
  }

  #file(session: string): string { return join(pointsDir(this.deps.home, session), "points.json"); }

  #read(session: string): Promise<Kept[]> { return this.#readAt(pointsDir(this.deps.home, session)); }
  async #readAt(dir: string): Promise<Kept[]> {
    try {
      const all = JSON.parse(await readFile(join(dir, "points.json"), "utf8")) as Kept[];
      return Array.isArray(all) ? all.filter((p) => typeof p?.tree === "string" && /^[0-9a-f]{40,64}$/.test(p.tree)) : [];
    } catch { return []; }
  }

  async #add(session: string, p: Omit<Kept, "id" | "at">): Promise<void> {
    const all = await this.#read(session);
    const at = this.deps.now();
    const id = `p${Math.max(0, ...all.map((x) => Number(x.id.slice(1)) || 0)) + 1}`;
    this.#write(session, [...all, { ...p, text: firstLine(p.text), id, at }].slice(-POINTS_MAX));
  }

  #write(session: string, all: readonly Kept[]): void { writeJsonAtomic(this.#file(session), all, { mode: 0o600 }); }
}

/** What the state a going back leaves is called in the list. */
export const BEFORE = "Before you went back";

const firstLine = (text: string): string => (text.split("\n").find((l) => l.trim() !== "") ?? "").trim().slice(0, 200);

/** (`own` alone: only those that were known then, as every point had them before all were read.) */
const stay = ({ tree, left, alone, some }: Read): Pick<Kept, "tree" | "left" | "alone" | "own"> => ({ tree, ...(left.length === 0 ? {} : { left }), ...(some ? { own: alone } : { alone }) });

/** A file nobody but the person may open. (Windows has no such mark.) */
const isOwn = (at: string): Promise<boolean> => lstat(at).then((s) => s.isFile() && (s.mode & 0o077) === 0, () => false);
/** Those of `paths` that only the person may open. */
async function aloneIn(top: string, paths: readonly string[]): Promise<string[]> {
  if (process.platform === "win32") return [];
  const out: string[] = [];
  for (let i = 0; i < paths.length; i += 256) for (const p of await Promise.all(paths.slice(i, i + 256).map(async (p) => (await isOwn(join(top, p)) ? p : undefined)))) if (p !== undefined) out.push(p);
  return out;
}
const makeOwn = async (at: string): Promise<void> => { const s = await lstat(at).catch(() => undefined); if (s?.isFile() === true) await chmod(at, s.mode & 0o700); };

/** A copy of git's index with its time: a file written in the second the index was is read again because of that time, and one with a
 *  later time would take the file for unchanged. Whole seconds, as git compares them. */
async function copyIndex(from: string, to: string): Promise<void> {
  const second = Math.floor((await lstat(from)).mtimeMs / 1000), beside = `${to}.new`;
  await copyFile(from, beside);
  await utimes(beside, second, second);
  await rename(beside, to);
}

/** A folder of objects as git reads a list of them: there a colon parts two, unless the name stands in quotes. */
const alternate = (path: string): string => (process.platform === "win32" || !/^"|:/.test(path) ? path : `"${path.replace(/[\\"]/g, "\\$&")}"`);

/** The first of the folders `path` lies in that is there and is no folder. */
async function notFolder(top: string, path: string): Promise<string | undefined> {
  const parts = path.split("/");
  for (let n = 1; n < parts.length; n++) {
    const at = parts.slice(0, n).join("/"), now = await lstat(join(top, at)).catch(() => undefined);
    if (now === undefined) return undefined;
    if (!now.isDirectory()) return at;
  }
  return undefined;
}

/** A path as a disk that ignores case compares it. */
const folded = (path: string): string => path.normalize("NFC").toLowerCase();

const statOf = (top: string, path: string) => lstat(join(top, path)).then((s) => (s.isFile() ? { path, size: s.size, at: Math.trunc(s.mtimeMs) } : undefined), () => undefined);

/** The files of `changed` that can't be read, and those that would take too much room: each over the bound, and the largest while all of them are too many for one reading.
 *  `dirty`: what the person's repository doesn't hold as it is; the rest costs nothing. Asked only when there is much. */
async function tooLarge(top: string, changed: readonly string[], room: PointsRoom, dirty: () => Promise<ReadonlySet<string>>): Promise<Left[]> {
  const files: Left[] = [], closed: Left[] = [];
  for (let i = 0; i < changed.length; i += 256) for (const f of await Promise.all(changed.slice(i, i + 256).map((p) => statOf(top, p)))) {
    if (f !== undefined) (await access(join(top, f.path), constants.R_OK).then(() => files, () => closed)).push(f);
  }
  let sum = files.reduce((n, f) => n + f.size, 0);
  if (sum <= room.atOnce && files.every((f) => f.size <= room.large)) return closed;
  const costs = await dirty();
  const own = files.filter((f) => costs.has(f.path)).sort((a, b) => b.size - a.size);
  sum = own.reduce((n, f) => n + f.size, 0);
  const left: Left[] = closed;
  for (const f of own) {
    if (f.size <= room.large && sum <= room.atOnce) break;
    left.push(f);
    sum -= f.size;
  }
  return left;
}

/** The large files that aren't now as they were at the point: going back leaves them as they are. */
async function changedLeft(top: string, then: readonly Left[], now: readonly Left[]): Promise<string[]> {
  const out = new Set(now.filter((f) => !then.some((t) => t.path === f.path)).map((f) => f.path));
  for (const t of then) {
    const f = await statOf(top, t.path);
    if (f === undefined || f.size !== t.size || f.at !== t.at) out.add(t.path);
  }
  return [...out].sort();
}

/** Refuses where `path` is a folder now that holds more than files going away. */
async function onlyThese(top: string, path: string, goes: ReadonlySet<string>): Promise<void> {
  if ((await lstat(join(top, path)).catch(() => undefined))?.isDirectory() !== true) return;
  for (const e of await readdir(join(top, path), { withFileTypes: true })) {
    const inner = `${path}/${e.name}`;
    if (e.isDirectory()) await onlyThese(top, inner, goes);
    else if (!goes.has(inner)) throw refuse(`${path} is a folder now, with ${inner} in it, which isn't kept. Move that away first. Nothing was done.`);
  }
}
