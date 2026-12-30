// Whether MOSS shows its "<Bot> needs you" notification: the notifier's own needsYou switch (the desktop notifier's
// field, which Settings in MOSS and MOSS Code edits). Off means no notification. With no answer from the engine the
// notification shows, so a card is never left unseen because a read failed.
//
// An arriving card never shows, restores, un-hides, focuses or opens MOSS's window by itself (`OwnChangeNotifier`): when
// the window is not in front (hidden, minimized, behind, closed), MOSS leaves it as it is and shows ONE silent system
// notification instead. Clicking that notification brings the window forward (`bringWindowForward`).
import { randomUUID } from "node:crypto";
import { windowText } from "../shared/window-words";
import type { NotificationSwitches } from "../shared/view";

export async function needsYouShown(read: () => Promise<NotificationSwitches | { waiting: true }>): Promise<boolean> {
  try {
    const r = await read();
    return "waiting" in r ? true : r.needsYou;
  } catch {
    return true;
  }
}

export interface ClickableWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

/** Brings the window forward ONLY after the person's own click (e.g. clicking a notification): restores if minimized,
 *  shows and focuses it, or opens one if none exists. Never called automatically when a card arrives. */
export function bringWindowForward<W extends ClickableWindow>(
  getWindow: () => W | undefined,
  openWindow: () => Promise<W | undefined>,
): void {
  const w = getWindow();
  if (w !== undefined && !w.isDestroyed()) {
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
    return;
  }
  void openWindow().then((opened) => {
    if (opened === undefined || opened.isDestroyed()) return;
    if (opened.isMinimized()) opened.restore();
    opened.show();
    opened.focus();
  });
}

export function joinWords(name: string) {
  return { title: windowText("moss.bots.notice.join", { name }), body: windowText("moss.bots.notice.compare") };
}

export interface OwnChangeNotice {
  title: string;
  body: string;
}

export interface OwnChangeNotification {
  title: string;
  body: string;
  silent: true;
}

export interface OwnChangeDeps {
  headless: boolean;
  notificationsSupported: () => boolean;
  needsYouOn: () => Promise<boolean>;
  isFront: () => boolean;
  /** Whether this program is still the one that tells the card (read again once the person's switch is known). */
  tells?: (card: string) => boolean;
  bringForward: (card: string) => void;
  showNotification: (n: OwnChangeNotification, onClick: () => void, card: string) => void;
  log: (line: string) => void;
  appName?: string;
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

/** Handles an arriving own-change card without ever raising, showing, restoring, focusing or opening a window.
 *  When the window is in front, does nothing (the card draws in the window). Otherwise shows ONE silent notification
 *  per card (unless headless, notifications are unsupported, or the needsYou switch is off). */
export class OwnChangeNotifier {
  private readonly notified = new Set<string>();
  private readonly log: (line: string) => void;

  constructor(private readonly deps: OwnChangeDeps) {
    this.log = deps.log;
  }

  forget(cardId: string): void {
    this.notified.delete(cardId);
  }

  async notify(card: { id: string; notice?: OwnChangeNotice; botName?: string }): Promise<boolean> {
    if (this.deps.isFront()) return false;
    if (this.notified.has(card.id)) return false;
    this.notified.add(card.id);
    if (this.notified.size > 256) {
      const oldest = this.notified.values().next().value;
      if (oldest !== undefined) this.notified.delete(oldest);
    }

    const reason = this.deps.headless ? "headless"
      : !this.deps.notificationsSupported() ? "no notifications"
      : !(await this.deps.needsYouOn()) ? "switched off"
      : undefined;

    if (reason !== undefined) {
      this.log(`card: ${card.id} (a change the person made) left the window as it was; notification not shown (${reason})`);
      return false;
    }
    if (this.deps.isFront() || this.deps.tells?.(card.id) === false) {
      this.notified.delete(card.id);
      return false;
    }

    const appName = this.deps.appName ?? "MOSS";
    const payload: OwnChangeNotification = card.notice !== undefined
      ? { title: card.notice.title, body: card.notice.body, silent: true }
      : { title: windowText("moss.bots.dynamic.needsYou", { name: card.botName ?? appName }), body: windowText("moss.bots.notice.answer", { app: appName }), silent: true };

    try {
      this.deps.showNotification(payload, () => this.deps.bringForward(card.id), card.id);
      this.log(`card: ${card.id} (a change the person made) left the window as it was; notification shown`);
      return true;
    } catch {
      this.log(`card: ${card.id} (a change the person made) left the window as it was; notification not shown (no notifications)`);
      return false;
    }
  }
}
