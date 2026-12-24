// When GitHub is asked about pull requests, and what it said last. One place for every session, so many of them cost what
// one does: every branch that is due goes into one question (`askGithub`, up to 40 branches, about one point of the
// person's 5,000 an hour), and there is never more than one question in `ASK_GAP_MS`: 120 an hour at the very most, however
// many sessions there are.
//
// A branch is due only when something says so:
// * it was pushed (its remote copy names another commit than the one last asked about);
// * a turn of its session ended, or the person opened its overview, and it was last asked over `AGAIN_MS` ago;
// * it has an open pull request: every minute while its checks run (for two hours, then as any), else every ten minutes.
// A branch that was never pushed is never asked about, and one whose pull requests are all merged or closed only again when
// it is pushed again. With no open pull request there is no timer at all.
//
// A pull request asked about by its number (one the session's agent made elsewhere) is due as a branch is, in the same question; the
// commit it is told with never changes, so only a turn's end or its being open brings it up again.
//
// No sign-in, no connection and GitHub's limit each hold every question back for a while; near the limit (`KEEP_FREE` left,
// which the person's own tools share) nothing is asked until it starts over.
import { ASK_MAX, askGithub, askKey, type BranchAsk, type FoundPr, type GhRunner, type PullAsk } from "./github";

export const ASK_GAP_MS = 30_000;
export const AGAIN_MS = 60_000;
export const CHECKS_EVERY_MS = 60_000;
export const OPEN_EVERY_MS = 10 * 60_000;
export const KEEP_FREE = 1_000;
const CHECKS_SLOW_AFTER_MS = 2 * 60 * 60_000;
const HOLD_MS = { "signed-out": 15 * 60_000, limited: 30 * 60_000, failed: 2 * 60_000 } as const;
const HOLD_FAILED_MAX_MS = 30 * 60_000;
const SIGNED_IN_FOR_MS = 60 * 60_000;
const SIGNED_OUT_FOR_MS = 10 * 60_000;

export interface PullsTimer { set(fn: () => void, ms: number): unknown; clear(handle: unknown): void }
const TIMER: PullsTimer = {
  set: (fn, ms) => { const h = setTimeout(fn, ms); (h as { unref?: () => void }).unref?.(); return h; },
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

interface Entry {
  ask: PullAsk;
  /** The commit the remote had when it was last asked about. */
  sha?: string;
  askedSha?: string;
  askedAt?: number;
  due: boolean;
  found: FoundPr[];
  /** Since when its checks have been running. */
  runningSince?: number;
}

export class PullRequests {
  readonly #gh: GhRunner;
  readonly #now: () => number;
  readonly #timer: PullsTimer;
  readonly #changed: () => void;
  readonly #entries = new Map<string, Entry>();
  #lastAsk = -Infinity;
  #holdUntil = 0;
  #failures = 0;
  #wake: { at: number; handle: unknown } | undefined;
  #asking: Promise<void> | undefined;
  #signIn: { until: number; yes: Promise<boolean> } | undefined;
  #closed = false;

  constructor(o: { gh: GhRunner; changed: () => void; now?: () => number; timer?: PullsTimer }) {
    this.#gh = o.gh;
    this.#changed = o.changed;
    this.#now = o.now ?? Date.now;
    this.#timer = o.timer ?? TIMER;
  }

  /** A branch the remote has, at `sha`: asked about when that is new. `again`: a turn ended or the person looks. */
  note(ask: PullAsk, sha: string, again = false): void {
    const key = askKey(ask);
    let e = this.#entries.get(key);
    if (e === undefined) this.#entries.set(key, (e = { ask, due: true, found: [] }));
    e.ask = ask;
    e.sha = sha;
    if (e.askedSha !== sha) e.due = true;
    else if (again && !this.#settled(e) && this.#now() - (e.askedAt ?? 0) >= AGAIN_MS) e.due = true;
    this.#plan();
  }

  /** Only what sessions still in the lists have is kept. */
  keep(keys: ReadonlySet<string>): void {
    for (const k of this.#entries.keys()) if (!keys.has(k)) this.#entries.delete(k);
    this.#plan();
  }

  of(key: string): readonly FoundPr[] {
    return this.#entries.get(key)?.found ?? [];
  }

  /** Whether the person is signed in to GitHub here, as the GitHub CLI says (one small call an hour at most, only when a
   *  pull request could be made). What it prints is dropped. */
  signedIn(): Promise<boolean> {
    const now = this.#now();
    if (this.#signIn === undefined || now >= this.#signIn.until) {
      const look = { until: now + SIGNED_IN_FOR_MS, yes: Promise.resolve(false) };
      look.yes = this.#gh(["auth", "status", "--hostname", "github.com"], { timeoutMs: 15_000 }).then((r) => r.ok, () => false)
        .then((ok) => { if (!ok) look.until = now + SIGNED_OUT_FOR_MS; return ok; });
      this.#signIn = look;
    }
    return this.#signIn.yes;
  }

  /** Asks about one branch now, past the gap: the person just made its pull request. */
  async askNow(ask: BranchAsk, sha: string): Promise<readonly FoundPr[]> {
    this.note(ask, sha);
    await this.#asking;
    await this.#ask([this.#entries.get(askKey(ask)) ?? { ask, sha, due: true, found: [] }]);
    return this.of(askKey(ask));
  }

  close(): void {
    this.#closed = true;
    if (this.#wake !== undefined) this.#timer.clear(this.#wake.handle);
    this.#wake = undefined;
    this.#entries.clear();
  }

  /** Every pull request of it is over: only another push says more. */
  #settled(e: Entry): boolean {
    return e.found.length > 0 && e.found.every((p) => p.state === "merged" || p.state === "closed");
  }

  /** When an entry is to be asked about, or never. */
  #dueAt(e: Entry): number | undefined {
    if (e.due) return 0;
    if (!e.found.some((p) => p.state === "open" || p.state === "draft")) return undefined;
    const fast = e.runningSince !== undefined && this.#now() - e.runningSince < CHECKS_SLOW_AFTER_MS;
    return (e.askedAt ?? 0) + (fast ? CHECKS_EVERY_MS : OPEN_EVERY_MS);
  }

  /** One timer, for the next question; none while nothing is due. */
  #plan(): void {
    if (this.#closed || this.#asking !== undefined) return;
    let at: number | undefined;
    for (const e of this.#entries.values()) {
      const d = this.#dueAt(e);
      if (d !== undefined && (at === undefined || d < at)) at = d;
    }
    if (at !== undefined) at = Math.max(at, this.#lastAsk + ASK_GAP_MS, this.#holdUntil, this.#now());
    if (this.#wake !== undefined) {
      if (at !== undefined && this.#wake.at <= at) return;
      this.#timer.clear(this.#wake.handle);
      this.#wake = undefined;
    }
    if (at === undefined) return;
    this.#wake = { at, handle: this.#timer.set(() => { this.#wake = undefined; this.#fire(); }, Math.max(0, at - this.#now())) };
  }

  #fire(): void {
    if (this.#closed) return;
    const now = this.#now();
    if (now < this.#holdUntil || now < this.#lastAsk + ASK_GAP_MS) return this.#plan();
    const due = [...this.#entries.values()].filter((e) => { const d = this.#dueAt(e); return d !== undefined && d <= now; })
      .sort((a, b) => (a.askedAt ?? 0) - (b.askedAt ?? 0)).slice(0, ASK_MAX);
    if (due.length === 0) return this.#plan();
    this.#asking = this.#ask(due).finally(() => { this.#asking = undefined; this.#plan(); });
  }

  async #ask(due: Entry[]): Promise<void> {
    this.#lastAsk = this.#now();
    const shas = due.map((e) => e.sha);
    const r = await askGithub(this.#gh, due.map((e) => e.ask)).catch(() => ({ ok: false as const, why: "failed" as const }));
    const now = this.#now();
    if (!r.ok) {
      this.#failures++;
      this.#holdUntil = now + (r.why === "failed" ? Math.min(HOLD_MS.failed * 2 ** (this.#failures - 1), HOLD_FAILED_MAX_MS) : HOLD_MS[r.why]);
      return;
    }
    this.#failures = 0;
    this.#holdUntil = r.remaining !== undefined && r.remaining < KEEP_FREE ? Math.max(r.resetAt ?? 0, now + ASK_GAP_MS) : 0;
    due.forEach((e, i) => {
      e.found = r.found.get(askKey(e.ask)) ?? [];
      e.askedAt = now;
      e.askedSha = shas[i];
      e.due = e.sha !== shas[i];
      if (e.found.some((p) => p.checks === "running")) e.runningSince ??= now;
      else e.runningSince = undefined;
    });
    if (!this.#closed) this.#changed();
  }
}
