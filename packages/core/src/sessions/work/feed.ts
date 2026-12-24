// Keeps what every coding session's row says of its work up to date (`SessionWork` on its view): the branch its folder is
// on, what it changed, and its pull requests. One reading serves every session in a folder.
//
// A folder is read when something says it may have changed, never on a clock: once after the start (the lately used ones),
// after the tool calls of a turn (spaced by how long a reading takes), at a turn's end, when git writes `HEAD` or its index
// there (the person switched or committed in a terminal), and when the person opens the session's overview. What a person looks
// to the row for, a turn's end and another commit or branch in `HEAD`, doesn't wait out the spacing of the tool calls.
//
// Which pull requests are a session's: those of the branches its folder was on as its turns ended (kept with the session),
// or of the branch the folder is on now while it has none. One that was over before the session began is an older branch's
// of the same name. And those its agent made with a command of its own, in any repository (`linked`), until the person takes the link away.
import { watch as watchFiles, type FSWatcher } from "node:fs";
import { SESSION_PRS_MAX, SESSION_WORK_BRANCHES_MAX, type SessionPullRequest, type SessionView, type SessionWork } from "@waifucave/moss-protocol";
import { Listeners, type Unsubscribe } from "../../contracts/common";
import type { SessionRecord } from "../../contracts/session-host";
import { folderCounts } from "../diff";
import { asksOf, publicPr } from "./create-pr";
import { askKey, askOfUrl, type FoundPr, madePrs, makesPr } from "./github";
import type { PullRequests } from "./pulls";
import { githubRemotesOf, repoOf, repositoryName, type Repo } from "./repo";

const FIRST_LOOK_MS = 3_000;
const SETTLE_MS = 500;
const GAP_MIN_MS = 3_000;
const FOLDERS_MAX = 64;
const BRANCHES_MAX = SESSION_WORK_BRANCHES_MAX;
const LINKED_MAX = 50;
const MAKING_MAX = 200;

export interface WorkHost {
  list(): SessionView[];
  get(id: string): SessionView | undefined;
  watch(fn: (view: SessionView) => void): Unsubscribe;
  tap(fn: (entry: { record: SessionRecord; view: SessionView }) => void): Unsubscribe;
  setWork(id: string, work: SessionWork | undefined): void;
  workBranches(id: string): readonly string[];
  setWorkBranches(id: string, branches: readonly string[]): void;
  /** The addresses of the pull requests its agent made itself, the latest last. */
  linkedPrs(id: string): readonly string[];
  setLinkedPrs(id: string, urls: readonly string[]): void;
}

export interface FolderState {
  repo: Repo;
  counts?: { base: string; added: number; removed: number; files: number; uncommitted: number };
}

interface Folder {
  state?: FolderState;
  read: boolean;
  reading?: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
  /** When `timer` is up. */
  due: number;
  again: boolean;
  ended: Set<string>;
  lastAt: number;
  lastMs: number;
  watcher?: FSWatcher;
}

const RUNNING = new Set(["starting", "prompting", "cancelling"]);

export class WorkFeed {
  readonly #folders = new Map<string, Folder>();
  readonly #offs: Unsubscribe[] = [];
  readonly #running = new Set<string>();
  readonly #sent = new Map<string, string>();
  /** The calls under way that make a pull request, as `<session> <call>`. */
  readonly #making = new Set<string>();
  /** How many linked pull requests each session had when it was last seen. */
  readonly #linked = new Map<string, number>();
  readonly #changes = new Listeners<{ id: string; work: SessionWork }>();
  #first: ReturnType<typeof setTimeout> | undefined;
  #closed = false;

  constructor(private readonly o: {
    host: WorkHost;
    /** The folder of a session this computer runs, or undefined (another computer's, none, not a coding session). */
    folderOf(view: SessionView): string | undefined;
    pulls: PullRequests;
    firstLookMs?: number;
    /** The gap between two readings of a folder at least (tests shorten it). */
    gapMs?: number;
    settleMs?: number;
    log?(line: string): void;
  }) {}

  start(): void {
    this.#offs.push(this.o.host.watch((v) => this.#seen(v)));
    this.#offs.push(this.o.host.tap(({ record, view }) => {
      if (record.type === "driver") this.#links(view, record.event);
      if (record.type !== "driver" || !(record.event.type === "tool_result" || (record.event.type === "agent_tool_call_update" && (record.event["status"] === "completed" || record.event["status"] === "failed")))) return;
      const dir = this.#dirOf(view);
      if (dir !== undefined) this.#soon(dir);
    }));
    this.#first = setTimeout(() => void this.#firstLook(), this.o.firstLookMs ?? FIRST_LOOK_MS);
    (this.#first as { unref?: () => void }).unref?.();
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#first);
    for (const off of this.#offs.splice(0)) off();
    for (const f of this.#folders.values()) { clearTimeout(f.timer); f.watcher?.close(); }
    this.#folders.clear();
    this.o.pulls.close();
  }

  /** The work of each session this computer runs, as it was last said. */
  all(): { id: string; work: SessionWork }[] {
    return [...this.#sent].map(([id, text]) => ({ id, work: JSON.parse(text) as SessionWork }));
  }

  watch(fn: (change: { id: string; work: SessionWork }) => void): Unsubscribe {
    return this.#changes.add(fn);
  }

  /** Reads a session's folder now (the person looks at it) and answers what it says; undefined for a folder with no git. */
  async look(id: string): Promise<FolderState | undefined> {
    const view = this.o.host.get(id);
    const dir = view === undefined ? undefined : this.o.folderOf(view);
    if (dir === undefined) return undefined;
    const f = this.#folder(dir);
    f.again = true;
    // One under way may have begun before what the person just did: a new one after it.
    await f.reading;
    await this.#read(dir, f);
    return f.state;
  }

  /** The branch is this session's from now on (it made a pull request from it). */
  own(id: string, branch: string): void {
    const had = this.o.host.workBranches(id);
    if (had.at(-1) === branch) return;
    this.o.host.setWorkBranches(id, [...had.filter((b) => b !== branch), branch].slice(-BRANCHES_MAX));
  }

  /** A pull request the agent's own command made is the session's. */
  #links(view: SessionView, e: { type: string; [key: string]: unknown }): void {
    // (Found where the session is kept, wherever its agent runs.)
    if (view.kind !== "coding" && view.kind !== "agent") return;
    if (e.type === "agent_tool_call" || e.type === "tool_call") {
      const input = e["rawInput"] as { command?: unknown } | null | undefined;
      const command = e.type === "tool_call" ? e["argsJson"] : input?.command;
      if (typeof command !== "string" || !makesPr(command)) return;
      this.#making.add(`${view.id} ${String(e["id"] ?? e["callId"])}`);
      if (this.#making.size > MAKING_MAX) this.#making.delete(this.#making.values().next().value!);
      return;
    }
    const over = e.type === "tool_result" || (e.type === "agent_tool_call_update" && (e["status"] === "completed" || e["status"] === "failed"));
    if (!over || !this.#making.delete(`${view.id} ${String(e["id"] ?? e["callId"])}`) || typeof e["output"] !== "string") return;
    const made = madePrs(e["output"]);
    if (made.length === 0) return;
    this.o.host.setLinkedPrs(view.id, [...this.o.host.linkedPrs(view.id).filter((u) => !made.includes(u)), ...made].slice(-LINKED_MAX));
  }

  /** The session's pull requests as GitHub last said, the newest first. */
  prsOf(view: SessionView, repo: Repo): SessionPullRequest[] {
    return this.#foundOf(view, repo).map(({ pr, ...how }) => ({ ...publicPr(pr), ...how }));
  }

  /** The last commit each merged pull request from the session's own branches holds: what was merged, also where the trunk has it as another commit. */
  mergedHeads(view: SessionView, repo: Repo): string[] {
    return this.#foundOf(view, repo).flatMap(({ pr, linked }) => (linked !== true && pr.state === "merged" && pr.head !== undefined ? [pr.head] : []));
  }

  #foundOf(view: SessionView, repo: Repo): { pr: FoundPr; linked?: true }[] {
    const seen = new Set<string>();
    const all = this.#keysOf(view, repo).flatMap((k) => this.o.pulls.of(k)).filter((p) => {
      const key = `${p.repo}#${p.number}`;
      if (seen.has(key) || (p.closedAt !== undefined && p.closedAt < view.startedAt)) return false;
      seen.add(key);
      return true;
    });
    // (One from its own branch is that one, linked or not.)
    const linked = this.#linkedOf(view).flatMap((a) => this.o.pulls.of(askKey(a))).filter((p) => !seen.has(`${p.repo}#${p.number}`));
    return [...all.map((pr) => ({ pr })), ...linked.map((pr) => ({ pr, linked: true as const }))]
      .sort((a, b) => b.pr.createdAt - a.pr.createdAt).slice(0, SESSION_PRS_MAX);
  }

  /** GitHub said something new: every row's pull requests again, with no reading of any folder. */
  pullsChanged(): void {
    for (const v of this.o.host.list()) {
      const dir = this.#dirOf(v);
      const f = dir === undefined ? undefined : this.#folders.get(dir);
      if (f?.state !== undefined) this.#say(v, f.state);
    }
  }

  #dirOf(v: SessionView): string | undefined {
    return v.archived === true || (v.kind !== "coding" && v.kind !== "agent") ? undefined : this.o.folderOf(v);
  }

  #branchesOf(view: SessionView, repo: Repo): readonly string[] {
    const own = this.o.host.workBranches(view.id);
    return own.length > 0 ? own : repo.branch !== undefined && repo.branch !== repo.trunk?.branch ? [repo.branch] : [];
  }

  #linkedOf(view: SessionView) {
    return this.o.host.linkedPrs(view.id).flatMap((u) => askOfUrl(u) ?? []);
  }

  /** Every branch of a session's, in every GitHub remote, whether the remote still has it or not (a merged one is often deleted). */
  #keysOf(view: SessionView, repo: Repo): string[] {
    const remotes = githubRemotesOf(repo).slice(0, 2);
    return this.#branchesOf(view, repo).flatMap((branch) => remotes.map((r) => askKey({ owner: r.owner, name: r.name, branch })));
  }

  #folder(dir: string): Folder {
    let f = this.#folders.get(dir);
    if (f === undefined) this.#folders.set(dir, (f = { read: false, due: 0, again: false, ended: new Set(), lastAt: 0, lastMs: 0 }));
    return f;
  }

  #seen(v: SessionView): void {
    const dir = this.#dirOf(v);
    if (dir === undefined) return;
    const was = this.#running.has(v.id);
    const runs = RUNNING.has(v.status);
    const linked = this.o.host.linkedPrs(v.id).length, links = linked !== (this.#linked.get(v.id) ?? linked);
    this.#linked.set(v.id, linked);
    if (runs) this.#running.add(v.id);
    else this.#running.delete(v.id);
    if (was && !runs) {
      const f = this.#folder(dir);
      f.again = true;
      f.ended.add(v.id);
      this.#soon(dir, true);
    } else if (!this.#folders.has(dir)) this.#soon(dir);
    // A session new to a folder that was read already says what the folder does, and one whose links changed what they are now.
    else if (links || !this.#sent.has(v.id)) {
      const state = this.#folders.get(dir)!.state;
      if (state !== undefined) this.#say(v, state);
    }
  }

  async #firstLook(): Promise<void> {
    const dirs = new Set<string>();
    for (const v of this.o.host.list().sort((a, b) => b.updatedAt - a.updatedAt)) {
      if (dirs.size >= FOLDERS_MAX) break;
      const dir = this.#dirOf(v);
      if (dir !== undefined) dirs.add(dir);
    }
    for (const dir of dirs) {
      if (this.#closed) return;
      const f = this.#folder(dir);
      if (!f.read) await (f.reading ?? this.#read(dir, f));
    }
  }

  /** Reads the folder again, spaced: what comes many times a turn takes a tenth of the time at most. `waited`: a person waits to see this
   *  one, so it comes before a reading set for later, and only as long after the last one as that took (a rebase moves `HEAD` in a row). */
  #soon(dir: string, waited = false): void {
    if (this.#closed) return;
    const f = this.#folder(dir);
    const now = Date.now();
    const gap = waited ? f.lastMs : Math.max(this.o.gapMs ?? GAP_MIN_MS, f.lastMs * 10);
    const due = Math.max(now + (this.o.settleMs ?? SETTLE_MS), f.lastAt === 0 ? 0 : f.lastAt + gap);
    if (f.timer !== undefined) {
      if (due >= f.due) return;
      clearTimeout(f.timer);
    }
    f.due = due;
    f.timer = setTimeout(() => {
      f.timer = undefined;
      void (f.reading ?? Promise.resolve()).then(() => this.#read(dir, f));
    }, due - now);
    (f.timer as { unref?: () => void }).unref?.();
  }

  #read(dir: string, f: Folder): Promise<void> {
    if (this.#closed) return Promise.resolve();
    f.reading ??= this.#readNow(dir, f).catch((err: unknown) => {
      this.o.log?.(`a folder's git state wasn't read: ${err instanceof Error ? err.message : String(err)}`);
    }).finally(() => { f.reading = undefined; });
    return f.reading;
  }

  async #readNow(dir: string, f: Folder): Promise<void> {
    const began = Date.now();
    const again = f.again;
    const ended = [...f.ended];
    f.again = false;
    f.ended.clear();
    const repo = await repoOf(dir);
    const counts = repo === undefined ? undefined : await folderCounts(dir, repo);
    if (this.#closed) return;
    f.read = true;
    f.lastAt = Date.now();
    f.lastMs = f.lastAt - began;
    if (repo === undefined) delete f.state;
    else f.state = { repo, ...(counts === undefined ? {} : { counts }) };
    this.#watchGit(dir, f);
    const here = this.o.host.list().filter((v) => this.#dirOf(v) === dir);
    if (repo?.branch !== undefined && repo.branch !== repo.trunk?.branch) for (const id of ended) this.own(id, repo.branch);
    for (const v of here) {
      if (repo !== undefined) for (const b of this.#branchesOf(v, repo)) for (const a of asksOf(repo, b)) this.o.pulls.note(a.ask, a.sha, again);
      if (repo !== undefined) for (const a of this.#linkedOf(v)) this.o.pulls.note(a, "", again);
      this.#say(v, f.state);
    }
    this.o.pulls.keep(new Set(this.o.host.list().flatMap((v) => {
      const d = this.#dirOf(v);
      const r = d === undefined ? undefined : this.#folders.get(d)?.state?.repo;
      return r === undefined ? [] : [...this.#keysOf(v, r), ...this.#linkedOf(v).map(askKey)];
    })));
  }

  #say(v: SessionView, state: FolderState | undefined): void {
    const prs = state === undefined ? [] : this.prsOf(v, state.repo);
    const work: SessionWork = state === undefined ? {} : {
      ...(state.repo.branch === undefined ? {} : { branch: state.repo.branch.slice(0, 256) }),
      repository: repositoryName(state.repo),
      ...(state.repo.worktree === true ? { worktree: true } : {}),
      ...(state.counts === undefined ? {} : { changes: state.counts.files, added: state.counts.added, removed: state.counts.removed }),
      // A row says how the checks stand; their numbers move by the minute and are only in `session.changes`.
      ...(prs.length === 0 ? {} : { prs: prs.map(({ counts: _counts, added: _added, removed: _removed, ...pr }) => pr) }),
    };
    const text = JSON.stringify(work);
    if ((this.#sent.get(v.id) ?? "{}") === text) return;
    this.#sent.set(v.id, text);
    this.o.host.setWork(v.id, work);
    this.#changes.emit({ id: v.id, work });
  }

  /** git's own folder, for a switch or a commit made outside MOSS: `HEAD` and the index are written there. */
  #watchGit(dir: string, f: Folder): void {
    const gitDir = f.state?.repo.gitDir;
    if (gitDir === undefined || f.watcher !== undefined) return;
    if ([...this.#folders.values()].filter((x) => x.watcher !== undefined).length >= FOLDERS_MAX) return;
    try {
      f.watcher = watchFiles(gitDir, { persistent: false }, (_e, name) => {
        if (name === null || name === "HEAD" || name === "index") this.#soon(dir, name === "HEAD");
      });
      f.watcher.on("error", () => { f.watcher?.close(); f.watcher = undefined; });
    } catch { /* read at the other moments all the same */ }
  }
}
