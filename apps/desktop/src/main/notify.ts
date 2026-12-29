// Desktop notifications (spec §5.8: a bundled plugin contributing to `notifiers`, lane G's), the app's port: the
// daemon asks the app to show one (`app.notify`), replace it (the same id) or close it (`app.notify.close`). The app
// shows nothing while it is in front showing that session already, and says so (`shown: false`), so the notifier can
// tell. A headless run never shows one: nothing it runs may open a window or play a sound. Pure apart from what it is
// handed, so the rules are unit-tested.

export interface NotifyRequest {
  id: string;
  title: string;
  body?: string;
  session?: string;
  urgent?: boolean;
  /** No sound (the user's notifications setting). */
  silent?: boolean;
}

/** What the app knows of where the user is looking: is a window of its own in front, and which session it shows. */
export interface Front {
  focused: boolean;
  /** The session the focused window shows, as its shell said. */
  session?: string | null;
}

/** Whether to show a notification now: not while the app is in front showing its session (an urgent one too: the
 *  user is looking at it). */
export function shouldShow(req: Pick<NotifyRequest, "session">, front: Front): boolean {
  if (!front.focused) return true;
  return req.session === undefined || front.session === undefined || front.session === null || front.session !== req.session;
}

/** What the click needs of a session, as the engine has it (`session.get`). */
export interface AboutSession { kind?: string; bot?: string }

/** Where a click leads: a bot's own conversation and its side threads are MOSS's, any other session (a coding session, a bot's coding agent) MOSS Code's; a
 *  session that is gone, or a notification that names none, only brings the app forward (`session` absent), where it was. */
export type ClickPlace = { program: "moss" | "code"; bot?: string; session?: string };

/** `now` is the session at the click and `then` as it was when the notification was shown: a deleted one is told apart by the app it was in. */
export function clickPlace(session: string | undefined, now: AboutSession | undefined, then: AboutSession | undefined, own: "moss" | "code"): ClickPlace {
  const about = now ?? then;
  const program = about === undefined ? own : about.bot !== undefined && (about.kind === "bot" || about.kind === "side-thread") ? "moss" : "code";
  if (session === undefined || now === undefined) return { program };
  return { program, session, ...(program === "moss" ? { bot: now.bot! } : {}) };
}

export interface Shown {
  close(): void;
}

/** Notifications kept while they can still be pressed: one nobody holds is collected, and its click with it. A closed one may lie in the system's list and be pressed
 *  there, so they go by number, not by their closing. */
export class KeptNotices<N> {
  readonly #kept: N[] = [];
  keep(n: N): N {
    this.#kept.push(n);
    if (this.#kept.length > 20) this.#kept.shift();
    return n;
  }
}

/** The notifications the app shows, by the daemon's id: a new one with the same id replaces the old. */
export class Notifications {
  private readonly shown = new Map<string, Shown>();

  constructor(
    private readonly show: (req: NotifyRequest, onClick: () => void) => Shown | undefined,
    private readonly open: (session: string | undefined, id: string) => void,
  ) {}

  notify(req: NotifyRequest, front: Front): { shown: boolean } {
    this.close(req.id);
    if (!shouldShow(req, front)) return { shown: false };
    const n = this.show(req, () => {
      if (this.shown.get(req.id) === n) this.shown.delete(req.id);
      this.open(req.session, req.id);
    });
    if (n === undefined) return { shown: false };
    this.shown.set(req.id, n);
    return { shown: true };
  }

  /** One by id, or every one. */
  close(id?: string): void {
    for (const [key, n] of [...this.shown]) {
      if (id !== undefined && key !== id) continue;
      this.shown.delete(key);
      try {
        n.close();
      } catch {
        // Already gone.
      }
    }
  }

  get count(): number {
    return this.shown.size;
  }
}
