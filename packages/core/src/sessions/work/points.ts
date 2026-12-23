// A coding session's files as they were before each message of the person's, so they can go back to one (`/rewind`): a tree of the whole
// checkout per message, read by git into MOSS's own place beside its records. Nothing of the person's repository is written: not its index,
// its objects, its branches or its commits. Their own git reads the files, with their line ends and filters.
//
// * Only a folder under git has them. What git ignores isn't in them, and going back leaves it as it is.
// * Going back changes files alone: the conversation, the branch and what is staged stay. The files as they are now are kept as a point of
//   their own first, so going back can be undone the same way.
// * The files are read again as each turn ends (`settle`): what differs between that and the next message was changed after
//   the agent's turn: by the person, most likely, but a command still running may have written it too. What going back would undo of that is
//   marked (`after`), and nobody is named.
// * What would change is read first (`look`) and named by the state it was read from: going back to it does nothing once a file has changed
//   since (`now`).
import { constants } from "node:fs";
import { copyFile, mkdir, readFile, rm, rmdir } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { SessionPoint, SessionPointLook } from "@waifucave/moss-protocol";
import { ContractError } from "../../contracts/common";
import { writeJsonAtomic } from "../atomic-file";
import { personGit } from "./git";
import { repoOf, type Repo } from "./repo";

const POINTS_MAX = 50;
const FILES_MAX = 500;
/** The person's message waits this long at most for its point; a folder too large for it has none for that message. */
const KEEP_MS = 15_000;
const LOOK_MS = 60_000;

interface Kept { id: string; at: number; text: string; tree: string; top: string; /** The files as the turn it began left them. */ end?: string }
interface Place { top: string; dir: string; env: Record<string, string> }

const refuse = (why: string) => new ContractError("refused", why);
const SAFE = ["-c", "core.fsmonitor=false", "-c", "core.quotepath=false", "-c", "core.hooksPath=/dev/null", "-c", "advice.addEmbeddedRepo=false"];

export function pointsDir(home: string, session: string): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(session)) throw new Error("not a session id");
  return join(home, "run", "points", session);
}

export interface FolderPointsDeps { home: string; userHome: string; now(): number; /** The files of a session went back. */ wentBack?(session: string): void; /** Tests shorten it. */ keepMs?: number; log?(line: string): void }

export class FolderPoints {
  /** One reading or writing of a session's points at a time. */
  readonly #turn = new Map<string, Promise<unknown>>();
  /** Sessions whose folder took too long to read once: no message waits for it again. */
  readonly #slow = new Set<string>();

  readonly #keepMs: number;

  constructor(readonly deps: FolderPointsDeps) { this.#keepMs = deps.keepMs ?? KEEP_MS; }

  /** The files as they are now, before the message `text` is worked on. Never keeps a message from going: without a point where it can't. */
  async keep(session: string, folder: string, text: string): Promise<void> {
    if (this.#slow.has(session)) return;
    await this.#inTurn(session, async () => {
      const place = await this.#place(session, folder);
      if (place === undefined) return;
      const began = performance.now();
      const late = () => performance.now() - began >= this.#keepMs;
      const tree = await this.#tree(place, this.#keepMs).catch((err: unknown) => { if (late()) this.#slow.add(session); throw err; });
      if (late()) { this.#slow.add(session); throw new Error("the folder took too long to read"); }
      await this.#add(session, { text, tree, top: place.top });
    }).catch((err: unknown) => this.deps.log?.(`points: ${session}: none kept: ${err instanceof Error ? err.message : "unknown"}`));
  }

  /** The files as the turn that just ended leaves them. */
  async settle(session: string, folder: string): Promise<void> {
    await this.#inTurn(session, async () => {
      const last = (await this.#read(session)).at(-1);
      const place = last === undefined ? undefined : await this.#place(session, folder);
      if (last === undefined || place === undefined || last.top !== place.top) return;
      const end = await this.#tree(place, LOOK_MS);
      this.#write(session, (await this.#read(session)).map((p) => (p.id === last.id ? { ...p, end } : p)));
    }).catch((err: unknown) => this.deps.log?.(`points: ${session}: a turn's end wasn't read: ${err instanceof Error ? err.message : "unknown"}`));
  }

  /** The points of a session, the newest first; undefined for a folder without git. */
  async list(session: string, folder: string): Promise<SessionPoint[] | undefined> {
    const repo = await this.#repo(folder);
    if (repo === undefined) return undefined;
    return (await this.#read(session)).filter((p) => p.top === repo.top).map(({ id, at, text }) => ({ id, at, text })).reverse();
  }

  /** What going back to a point would do to the files, and the state that was read. */
  async look(session: string, folder: string, point: string): Promise<SessionPointLook> {
    return this.#inTurn(session, async () => {
      const { place, kept } = await this.#find(session, folder, point);
      const now = await this.#tree(place, LOOK_MS);
      const after = await this.#afterTurns(place, session, kept, now);
      const all = (await this.#between(place, now, kept.tree)).map((f) => (after.has(f.path) ? { ...f, after: true as const } : f));
      return { now, after: all.filter((f) => "after" in f).length, files: all.slice(0, FILES_MAX), total: all.length };
    });
  }

  /** The files as they were at a point. `now` is what `look` answered: anything changed since then is refused, and nothing is done. */
  async back(session: string, folder: string, point: string, now: string): Promise<{ files: number }> {
    return this.#inTurn(session, async () => {
      const { place, kept } = await this.#find(session, folder, point);
      if (await this.#tree(place, LOOK_MS) !== now) throw refuse("The files changed since you looked. Nothing was done: look again.");
      const all = await this.#between(place, now, kept.tree);
      if (all.length === 0) return { files: 0 };
      await this.#add(session, { text: BEFORE, tree: now, top: place.top });
      const env = { ...place.env, GIT_INDEX_FILE: join(place.dir, "index-back") };
      await this.#git(place, ["read-tree", kept.tree], LOOK_MS, { env });
      // Away first: a folder may stand now where a file comes back.
      for (const f of all) {
        if (f.what !== "goes") continue;
        const at = join(place.top, f.path);
        await rm(at, { force: true });
        for (let d = dirname(at); d.startsWith(place.top + sep); d = dirname(d)) { try { await rmdir(d); } catch { break; } }
      }
      const write = all.filter((f) => f.what !== "goes").map((f) => f.path);
      if (write.length > 0) await this.#git(place, ["checkout-index", "-f", "-z", "--stdin"], LOOK_MS, { env, input: `${write.join("\0")}\0` });
      await rm(join(place.dir, "index-back"), { force: true });
      this.deps.wentBack?.(session);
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
  async #repo(folder: string): Promise<Repo | undefined> {
    const repo = await repoOf(folder);
    if (repo === undefined) return undefined;
    const [top, home] = [resolve(repo.top), resolve(this.deps.userHome)];
    return top === home || home.startsWith(top + sep) ? undefined : repo;
  }

  async #place(session: string, folder: string): Promise<Place | undefined> {
    const repo = await this.#repo(folder);
    if (repo === undefined) return undefined;
    const common = await personGit(repo.top, [...SAFE, "rev-parse", "--path-format=absolute", "--git-common-dir"], LOOK_MS);
    if (!common.ok) return undefined;
    const dir = pointsDir(this.deps.home, session);
    await mkdir(join(dir, "objects"), { recursive: true, mode: 0o700 });
    const index = join(dir, "index");
    // The person's own index knows which files are as they were: with a copy of it only the others are read.
    await copyFile(join(repo.gitDir, "index"), index, constants.COPYFILE_EXCL).catch(() => { /* there already, or a repository with nothing in it yet */ });
    return { top: repo.top, dir, env: { GIT_DIR: repo.gitDir, GIT_WORK_TREE: repo.top, GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: join(dir, "objects"), GIT_ALTERNATE_OBJECT_DIRECTORIES: join(common.out.trim(), "objects") } };
  }

  async #git(place: Place, args: string[], ms: number, more: { env?: Record<string, string>; input?: string } = {}): Promise<string> {
    const r = await personGit(place.top, [...SAFE, ...args], ms, { env: place.env, maxBytes: 64 * 1024 * 1024, ...more });
    if (!r.ok) throw refuse(/no space left/i.test(r.err) ? "The disk is full." : "The folder's files couldn't be read. Nothing was done.");
    return r.out;
  }

  async #tree(place: Place, ms: number): Promise<string> {
    // One of a reading that was stopped: this index is MOSS's own, and read one at a time.
    await rm(join(place.dir, "index.lock"), { force: true });
    await this.#git(place, ["add", "-A", "--", "."], ms);
    return (await this.#git(place, ["write-tree"], ms)).trim();
  }

  /** What going from one tree to another does, file by file. A repository inside the folder is its own, and left alone. */
  async #between(place: Place, from: string, to: string): Promise<SessionPointLook["files"]> {
    const raw = (await this.#git(place, ["diff-tree", "-r", "-z", "--no-renames", "--raw", from, to], LOOK_MS)).split("\0");
    const counts = new Map<string, { added: number; removed: number }>();
    for (const l of (await this.#git(place, ["diff-tree", "-r", "-z", "--no-renames", "--numstat", from, to], LOOK_MS)).split("\0")) {
      const m = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(l);
      if (m && m[1] !== "-") counts.set(m[3]!, { added: Number(m[1]), removed: Number(m[2]) });
    }
    const out: SessionPointLook["files"] = [];
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const m = /^:(\d+) (\d+) \S+ \S+ ([A-Z])/.exec(raw[i]!);
      const path = raw[i + 1]!;
      if (m === null || m[1] === "160000" || m[2] === "160000") continue;
      out.push({ path, what: m[3] === "A" ? "comes-back" : m[3] === "D" ? "goes" : "changes", ...(counts.get(path) ?? {}) });
    }
    return out;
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

  async #read(session: string): Promise<Kept[]> {
    try {
      const all = JSON.parse(await readFile(this.#file(session), "utf8")) as Kept[];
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
