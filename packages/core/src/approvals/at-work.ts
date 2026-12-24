// Who uses this environment's apps or screen now: the bots, the coding sessions and the agents of the person's other
// environments, one row each (`computers.atWork`, `computers_at_work_changed`). It is what the menu bar's sign and its line show.
//
// * **One source.** OpenSky asks before every act that reaches an app (app-access.ts), naming the app, the act and the session: a
//   yes is work. Nothing else says so, so a session that waits for a card, or was refused, isn't at work.
// * **It ends** with the session's turn, with the session, and with OpenSky's process, at once. Between two calls of one turn the
//   row stays for `BETWEEN_MS`, so the sign doesn't blink while the model thinks.
// * **Stop** is the ordinary `session.interrupt`. The one door sends it to where the turn runs (`where`); when that environment
//   can't be asked, the row says so and OpenSky is told no here for as long as the row stands (`refusal`).
// * In memory alone, and of this environment alone: nothing is kept, synced or told to a phone or a plugin.
import { APP_ACCESS_FOREGROUND, APP_ACCESS_OWN_BROWSER, COMPUTERS_METHODS as M, type AtWork } from "@waifucave/moss-protocol";
import { handler, requireUser, type MethodHandler } from "../rpc/handler";
import { ACCESS_READ_ACTIONS } from "./app-access";

/** How long a row stays after its session's last call, while the turn goes on. */
export const BETWEEN_MS = 10_000;

/** What OpenSky's next act hears once the person pressed Stop and the turn itself couldn't be reached. */
export const STOPPED_LINE = "The person pressed Stop for your work on this environment. Nothing was done. Don't try again: end your turn.";

/** One act that was let through. `session`: the conversation as app-access.ts keys it; `id`: its own id, on whichever environment. */
export interface Act {
  session: string;
  id: string;
  kind: AtWork["kind"];
  name: string;
  /** The environment its turn runs on, when that is another one. */
  on?: string;
  action: string;
  /** What OpenSky asked about: an app, or the mouse and keyboard with the app in front, when it knows one. */
  about: { id: string; name: string; app?: { name: string } | null | undefined };
}

interface Row { view: AtWork; about: string; timer?: ReturnType<typeof setTimeout> }

export class AtWorkList {
  readonly #rows = new Map<string, Row>();
  constructor(private readonly o: { now(): number; changed(list: AtWork[]): void; betweenMs?: number }) {}

  list(): AtWork[] { return [...this.#rows.values()].map((r) => ({ ...r.view })); }

  acted(a: Act): void {
    const app = a.about.id === APP_ACCESS_FOREGROUND ? a.about.app?.name : a.about.id === APP_ACCESS_OWN_BROWSER ? "your browser" : a.about.name || a.about.id;
    const about = `${a.about.id} ${app ?? ""}`, had = this.#rows.get(a.session);
    // Once it has acted in an app, a look at it in between is part of that.
    const looks = ACCESS_READ_ACTIONS.includes(a.action) && !(had?.about === about && !had.view.looks);
    const view: AtWork = {
      session: a.id, kind: a.kind, name: a.name, ...(a.on === undefined ? {} : { on: a.on }), ...(app === undefined ? {} : { app: app.slice(0, 80) }), looks,
      ...(had?.view.unreached === true ? { unreached: true as const } : {}), since: had?.view.since ?? this.o.now(),
    };
    clearTimeout(had?.timer);
    this.#rows.set(a.session, { view, about });
    if (had === undefined || !Bun.deepEquals(had.view, view)) this.#tell();
  }

  /** The session's last call that ran is over; its turn may go on. */
  callOver(session: string): void {
    const row = this.#rows.get(session);
    if (row === undefined) return;
    clearTimeout(row.timer);
    row.timer = setTimeout(() => { if (this.#rows.get(session) === row) this.ended(session); }, this.o.betweenMs ?? BETWEEN_MS);
    (row.timer as { unref?: () => void }).unref?.();
  }

  /** Its turn, or the session itself, is over. */
  ended(session: string): void {
    const row = this.#rows.get(session);
    if (row === undefined) return;
    clearTimeout(row.timer);
    this.#rows.delete(session);
    this.#tell();
  }

  /** OpenSky's process is gone, and what it did for everyone with it. */
  gone(): void {
    if (this.#rows.size === 0) return;
    for (const row of this.#rows.values()) clearTimeout(row.timer);
    this.#rows.clear();
    this.#tell();
  }

  /** The other environment the turn of this conversation runs on, by the conversation's own id: where its Stop goes. */
  where(id: string): string | undefined { return this.#of(id)?.[1].view.on; }

  /** The person's Stop reached that environment, or didn't. */
  stopped(id: string, reached: boolean): void {
    const found = this.#of(id);
    if (found === undefined) return;
    const [session, row] = found;
    if (reached) { this.ended(session); return; }
    if (row.view.unreached === true) return;
    row.view = { ...row.view, unreached: true };
    this.#tell();
  }

  /** What an act of this conversation is refused with, while its Stop couldn't be brought to it. */
  refusal(session: string): string | undefined { return this.#rows.get(session)?.view.unreached === true ? STOPPED_LINE : undefined; }

  /** The row of another environment's conversation. */
  #of(id: string): [string, Row] | undefined { return [...this.#rows].find(([, r]) => r.view.session === id && r.view.on !== undefined); }

  #tell(): void { this.o.changed(this.list()); }
}

export function atWorkMethods(work: Pick<AtWorkList, "list">): Record<string, MethodHandler> {
  return {
    [M.computersAtWork.name]: handler(M.computersAtWork, (_p, ctx) => {
      requireUser(ctx, "read who is at work");
      return { list: work.list() };
    }),
  };
}
