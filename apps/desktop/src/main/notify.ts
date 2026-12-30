// Desktop notifications (spec §5.8: a bundled plugin contributing to `notifiers`, lane G's), the app's port: the
// daemon asks the app to show one (`app.notify`), replace it (the same id) or close it (`app.notify.close`). The app
// shows nothing while it is in front showing that session already, and says so (`shown: false`), so the notifier can
// tell. A headless run never shows one: nothing it runs may open a window or play a sound. Pure apart from what it is
// handed, so the rules are unit-tested.

import { randomUUID } from "node:crypto";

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

/** The notifications about cards that wait, one for each card: said again, it takes the older one's place, and it goes once its card is over (answered here,
 *  on another device, or withdrawn). Each is held until then: one nobody holds is collected, and its click with it. */
export class CardNotices<N extends { close(): void }> {
  readonly #shown = new Map<string, N>();
  show(card: string, n: N): void {
    this.#close(card);
    this.#shown.set(card, n);
  }
  /** Takes away those whose card doesn't wait any more. */
  settle(waits: (card: string) => boolean): void {
    for (const card of [...this.#shown.keys()]) if (!waits(card)) this.#close(card);
  }
  /** Another program tells this card now: its notification here goes. */
  withdraw(card: string): void { this.#close(card); }
  #close(card: string): void {
    const n = this.#shown.get(card);
    this.#shown.delete(card);
    try { n?.close(); } catch { /* already gone */ }
  }
}

const RUN = randomUUID();
let shownSoFar = 0;
/** The system's id of a notification (macOS): what it is about, and which run of the app showed it, so that one an earlier run left can be taken away. No two are
 *  the same: one that takes another's place never goes with it. */
export const systemId = (about: string): string => `${about}#${RUN}.${++shownSoFar}`;

/** Takes away what an earlier run of the app left of `over`: the system still lists it (macOS alone does). */
export async function takeLeft(system: { getHistory(): Promise<readonly { id: string }[]>; remove(ids: string[]): void }, over: (about: string) => boolean): Promise<void> {
  const left = (await system.getHistory().catch(() => [])).map((n) => n.id).filter((id) => {
    const at = id.lastIndexOf("#");
    return at > 0 && !id.startsWith(`${RUN}.`, at + 1) && over(id.slice(0, at));
  });
  if (left.length > 0) system.remove(left);
}

/** A card's notification, by its card. */
export const cardNotice = (card: string): string => `card:${card}`;
export const cardOver = (waits: (card: string) => boolean) => (about: string): boolean => about.startsWith("card:") && !waits(about.slice(5));

/** The notifications the app shows, by the daemon's id: a new one with the same id replaces the old. */
export class Notifications {
  private readonly shown = new Map<string, Shown>();

  constructor(
    private readonly show: (req: NotifyRequest, onClick: () => void) => Shown | undefined,
    private readonly open: (session: string | undefined, id: string) => void,
    /** Takes away one that isn't this run's, by its id. */
    private readonly remove: (id: string) => void = () => {},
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
    if (id !== undefined && !this.shown.has(id)) this.remove(id);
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
