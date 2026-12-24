// The sessions that wait for the person (a question or a card nobody has answered), for the top of the bell's list: one row each, the longest
// waiting first. A side chat's stands under its session, since it has no place of its own; the session's own question comes before it.
// Kept from the engine's list and its `session_changed` events. Pure.
import type { WaitingSession } from "@waifucave/moss-plugin-sdk/ui/bridge";
import type { SessionView } from "@waifucave/moss-protocol";

type Seen = Pick<SessionView, "id" | "kind" | "title" | "updatedAt" | "archived" | "needsYou" | "sideOf" | "routine" | "startedBy">;

/** One row. */
export type WaitingRow = WaitingSession;

const asks = (s: Seen): boolean => (s.needsYou?.cards ?? 0) + (s.needsYou?.questions ?? 0) > 0;
/** What this app's window can show: a coding session, a bot's coding task. */
const shown = (s: Seen): boolean => (s.kind === "coding" || s.kind === "agent") && s.archived !== true;

export class WaitingSessions {
  readonly #views = new Map<string, Seen>();
  /** When each one that waits began to, as its session last moved. */
  readonly #since = new Map<string, number>();

  /** `turned`: a session began to wait, or waits no more. */
  constructor(private readonly turned: (id: string) => void = () => {}) {}

  /** Whether this very session has a card or a question nobody has answered. */
  waits(id: string): boolean { return this.#since.has(id); }

  /** The engine's whole list, on a new connection: what it doesn't hold is gone. True when the rows changed. */
  list(views: readonly Seen[]): boolean {
    return this.#change(() => {
      const listed = new Set(views.map((v) => v.id));
      for (const id of [...this.#views.keys()]) if (!listed.has(id)) this.#drop(id);
      for (const v of views) this.#take(v);
    });
  }
  hear(view: Seen): boolean { return this.#change(() => this.#take(view)); }
  gone(id: string): boolean { return this.#change(() => this.#drop(id)); }

  rows(): WaitingRow[] {
    const rows = new Map<string, WaitingRow>();
    for (const v of this.#views.values()) {
      if (!this.#since.has(v.id)) continue;
      const home = v.sideOf === undefined ? v : this.#views.get(v.sideOf);
      if (home === undefined || !shown(home)) continue;
      const side = v.sideOf !== undefined;
      const had = rows.get(home.id);
      if (had !== undefined && (side && had.side !== true || side && had.since <= this.#since.get(v.id)!)) continue;
      rows.set(home.id, { id: home.id, open: v.id, title: home.title?.trim() ?? "", since: this.#since.get(v.id)!, ...(side ? { side: true as const } : {}), ...(home.routine !== undefined || home.startedBy?.kind === "routine" ? { routine: true as const } : {}) });
    }
    return [...rows.values()].sort((a, b) => a.since - b.since || a.id.localeCompare(b.id));
  }

  #take(v: Seen): void {
    const { id, kind, title, updatedAt, archived, needsYou, sideOf, routine, startedBy } = v;
    this.#views.set(id, { id, kind, title, updatedAt, archived, needsYou, sideOf, routine, startedBy });
    const waited = this.#since.has(id);
    if (!asks(v)) this.#since.delete(id);
    else if (!waited) this.#since.set(id, updatedAt);
    if (waited !== asks(v)) this.turned(id);
  }
  #drop(id: string): void {
    this.#views.delete(id);
    if (this.#since.delete(id)) this.turned(id);
  }
  #change(act: () => void): boolean {
    const was = JSON.stringify(this.rows());
    act();
    return JSON.stringify(this.rows()) !== was;
  }
}
