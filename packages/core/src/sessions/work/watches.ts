// The pull requests an agent asked to hear of (`Workspace`, watch): its session is told once when the checks have passed or failed, again after
// they ran anew, and when the pull request is merged or closed, which ends it. What GitHub says is the feed's (`feed.ts`), which asks for every
// session's row anyway: nothing is asked for this, and no clock runs. Kept with the session, so a restart and a move lose none.
//
// The message comes as a background command's does (`from: "task"`), in the running turn or as a turn of its own.
import type { SessionPullRequest, SessionView, SessionWork } from "@waifucave/moss-protocol";
import type { Unsubscribe } from "../../contracts/common";
import type { DeliveredInput } from "../../contracts/session-host";

export const WATCHED_MAX = 20;
/** `told`: what its session knows of it. `n`: how many times it was told, which names each message once. */
export interface WatchedPr { url: string; told?: "passed" | "failed"; n: number }

export function isWatched(w: unknown): w is WatchedPr {
  const x = w as Partial<WatchedPr> | null;
  return typeof x === "object" && x !== null && typeof x.url === "string" && x.url.length <= 500 && Number.isSafeInteger(x.n) && (x.told === undefined || x.told === "passed" || x.told === "failed");
}

export interface WatchesHost {
  get(id: string): Pick<SessionView, "archived"> | undefined;
  keptHere(id: string): boolean;
  watchedPrs(id: string): readonly WatchedPr[];
  setWatchedPrs(id: string, prs: readonly WatchedPr[]): void;
  deliver(id: string, input: DeliveredInput): Promise<unknown>;
}

const outcomeOf = (pr: SessionPullRequest) => (pr.state === "merged" || pr.state === "closed" ? pr.state : pr.checks === "passed" || pr.checks === "failed" ? pr.checks : undefined);
const SAID = { merged: "was merged", closed: "was closed without being merged", passed: "has passed its checks", failed: "has failed checks" } as const;

export class PullWatches {
  readonly #off: Unsubscribe;
  /** A pull request whose message is on its way: the next change waits for how that went. */
  readonly #telling = new Set<string>();

  constructor(private readonly o: { host: WatchesHost; feed: { watch(fn: (c: { id: string; work: SessionWork }) => void): Unsubscribe; all(): { id: string; work: SessionWork }[] }; log?(line: string): void }) {
    this.#off = o.feed.watch(({ id, work }) => this.#heard(id, work));
  }

  close(): void { this.#off(); }

  of(id: string): readonly string[] { return this.o.host.watchedPrs(id).map((w) => w.url); }

  /** From what it shows now on: that much the agent was just told. */
  watch(id: string, pr: SessionPullRequest): void {
    const now = outcomeOf(pr), rest = this.o.host.watchedPrs(id).filter((w) => w.url !== pr.url), had = this.o.host.watchedPrs(id).find((w) => w.url === pr.url);
    this.o.host.setWatchedPrs(id, [...rest, { url: pr.url, n: had?.n ?? 0, ...(now === "passed" || now === "failed" ? { told: now } : {}) }].slice(-WATCHED_MAX));
  }

  unwatch(id: string, url: string): boolean {
    const had = this.o.host.watchedPrs(id), rest = had.filter((w) => w.url !== url);
    if (rest.length === had.length) return false;
    this.o.host.setWatchedPrs(id, rest);
    return true;
  }

  #heard(id: string, work: SessionWork): void {
    if (!this.o.host.keptHere(id) || this.o.host.get(id)?.archived === true) return;
    for (const w of this.o.host.watchedPrs(id)) {
      const pr = work.prs?.find((p) => p.url === w.url);
      if (pr === undefined) continue;
      const now = outcomeOf(pr);
      // They run again: how they end is news again.
      if (now === undefined) { if (w.told !== undefined && pr.checks === "running") this.#put(id, w.url, { url: w.url, n: w.n }); continue; }
      if (now !== w.told) void this.#tell(id, w, pr, now);
    }
  }

  async #tell(id: string, w: WatchedPr, pr: SessionPullRequest, now: keyof typeof SAID): Promise<void> {
    const key = `${id} ${w.url}`;
    if (this.#telling.has(key)) return;
    this.#telling.add(key);
    const over = now === "merged" || now === "closed", name = `${pr.repo}#${pr.number}`;
    const text = `Pull request ${name} ${SAID[now]}${now === "failed" && pr.counts !== undefined ? ` (${pr.counts.failed} of ${pr.counts.total})` : ""}: ${pr.url}${over ? " You don't watch it any more." : ""}`;
    try {
      await this.o.host.deliver(id, { from: "task", task: `pull:${name}`, status: "event", label: `Pull request ${name}`, text, deliveryId: `pull:${w.url}:${w.n + 1}` });
      this.#put(id, w.url, over ? undefined : { url: w.url, n: w.n + 1, told: now as "passed" | "failed" });
    } catch (err) {
      // Said again at the next change of its row.
      this.o.log?.(`${id}: ${name} wasn't told: ${err instanceof Error ? err.message : String(err)}`);
    } finally { this.#telling.delete(key); }
    // What came meanwhile.
    const work = this.o.feed.all().find((x) => x.id === id)?.work, left = this.o.host.watchedPrs(id).find((x) => x.url === w.url);
    if (work !== undefined && left !== undefined && left.n !== w.n) this.#heard(id, work);
  }

  /** (One no longer watched stays so.) */
  #put(id: string, url: string, next: WatchedPr | undefined): void {
    const all = this.o.host.watchedPrs(id);
    if (all.some((w) => w.url === url)) this.o.host.setWatchedPrs(id, all.flatMap((w) => (w.url !== url ? [w] : next === undefined ? [] : [next])));
  }
}
