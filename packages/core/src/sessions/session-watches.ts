// The sessions an agent asked to hear of (`Sessions`, watch): when one of the person's other sessions has done what it is at, whoever began it,
// the asking session gets one message, and that ends it. The session's view says it (`sessionMotion`), here or on the environment that keeps it,
// so nothing is asked and nothing polls. Kept with the asking session, so a restart and a move lose none: what ended meanwhile is said then.
//
// (A session an agent started tells its starter by itself, `reportsTurns`: this is for the others.)
import { sessionMotion, type SessionView } from "@waifucave/moss-protocol";
import type { Unsubscribe } from "../contracts/common";
import type { DeliveredInput } from "../contracts/session-host";

export const HEARD_MAX = 20;

export interface SessionWatchesHost {
  list(): readonly SessionView[];
  get(id: string): SessionView | undefined;
  watch(fn: (view: SessionView) => void): Unsubscribe;
  keptHere(id: string): boolean;
  watchedSessions(id: string): readonly string[];
  setWatchedSessions(id: string, sessions: readonly string[]): void;
  deliver(id: string, input: DeliveredInput): Promise<unknown>;
}

/** It is at something: a turn, or what will wake it. */
export const atWork = (v: SessionView): boolean => { const m = sessionMotion(v); return m === "running" || m === "waiting" || (v.queued ?? 0) > 0; };

export class SessionWatches {
  /** Who asked, by the session asked about: a view changes far more often than one is asked for. */
  readonly #by = new Map<string, Set<string>>();
  readonly #telling = new Set<string>();
  readonly #off: Unsubscribe;

  constructor(private readonly o: { host: SessionWatchesHost; log?(line: string): void }) {
    for (const v of o.host.list()) this.#index(v.id);
    this.#off = o.host.watch((v) => {
      // (One that came from another environment brings its own.)
      this.#index(v.id);
      if (this.#by.has(v.id)) this.#look(v);
    });
  }

  close(): void { this.#off(); }

  /** What ended while the engine was down. */
  start(): void { for (const id of [...this.#by.keys()]) { const v = this.o.host.get(id); if (v !== undefined) this.#look(v); } }

  /** False: that session is at rest already. */
  watch(asking: string, session: string): boolean {
    const v = this.o.host.get(session);
    if (v === undefined || !atWork(v)) return false;
    this.o.host.setWatchedSessions(asking, [...this.o.host.watchedSessions(asking).filter((s) => s !== session), session].slice(-HEARD_MAX));
    this.#index(asking);
    return true;
  }

  unwatch(asking: string, session: string): boolean {
    const had = this.o.host.watchedSessions(asking), rest = had.filter((s) => s !== session);
    if (rest.length === had.length) return false;
    this.o.host.setWatchedSessions(asking, rest);
    return true;
  }

  #index(asking: string): void {
    for (const s of this.o.host.watchedSessions(asking)) this.#by.set(s, (this.#by.get(s) ?? new Set()).add(asking));
  }

  #look(v: SessionView): void {
    if (atWork(v)) return;
    for (const asking of this.#by.get(v.id) ?? []) {
      if (!this.o.host.watchedSessions(asking).includes(v.id)) { this.#gone(v.id, asking); continue; }
      if (this.o.host.keptHere(asking) && this.o.host.get(asking)?.archived !== true) void this.#tell(asking, v);
    }
  }

  async #tell(asking: string, v: SessionView): Promise<void> {
    const key = `${asking} ${v.id}`;
    if (this.#telling.has(key)) return;
    this.#telling.add(key);
    const name = v.title === undefined ? v.id : `${JSON.stringify(v.title.slice(0, 120))} (${v.id})`;
    const how = v.status === "failed" ? "has failed" : v.status === "stopped" ? "was stopped" : "is done with what it was at";
    try {
      await this.o.host.deliver(asking, { from: "task", task: `session:${v.id}`, status: "event", label: "A session you watched", text: `The session ${name} ${how}. Read what it said with Sessions. You don't watch it any more.`, deliveryId: `watched:${v.id}:${v.updatedAt}` });
      this.unwatch(asking, v.id);
      this.#gone(v.id, asking);
    } catch (err) {
      // Said again at the next change of its view.
      this.o.log?.(`${asking}: that ${v.id} is done wasn't told: ${err instanceof Error ? err.message : String(err)}`);
    } finally { this.#telling.delete(key); }
  }

  #gone(session: string, asking: string): void {
    const set = this.#by.get(session);
    set?.delete(asking);
    if (set?.size === 0) this.#by.delete(session);
  }
}
