// An arriving card about what the person started themselves (a plugin added in a terminal, a device from another computer) never shows,
// restores, un-hides, focuses or opens MOSS Code's window by itself. When the window is not in front (hidden, minimized,
// behind, closed), MOSS Code leaves it as it is and shows ONE silent system notification instead, whose click brings the
// window forward (`bringWindowForward`). Pure: no Electron import, so Bun tests it (test/notify.test.ts).

import { personsCard } from "@waifucave/moss-protocol/card-starter";
import type { StringTable } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { needsWords } from "./native-words";

export interface ClickableWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

/** Whether a card is about what the person started themselves (a plugin, a setting, a device: `personsCard`). It shows in a window of the app that is
 *  open, or waits: never in a window of its own over other apps. */
export function isOwnChangeCard(card: { kind: string; origin?: string; change?: string; session?: string; bot?: string } | undefined): boolean {
  return card !== undefined && personsCard(card);
}

/** Among those, a device's add card: its four words are compared in MOSS or on Settings' Devices page, nowhere else. */
export function isPairingCard(card: { kind: string; origin?: string; change?: string } | undefined): boolean {
  return card !== undefined && card.kind === "change" && card.origin === "user" && card.change === "device-add";
}

/** Whether this program may put its own card for it at the top of its window (docked in it, never by itself): MOSS Code, for one the engine placed in one of its
 *  windows. The background host has no window, so never. */
export function ownChangeMayDock(program: "code" | "host", card: { kind: string; origin?: string; change?: string } | undefined, placed: { kind: string; program?: string } | undefined): boolean {
  return program === "code" && !isPairingCard(card) && (placed?.kind === "strip" || placed?.kind === "conversation") && placed.program === "code";
}

/** The app a press opens: the one meant, or the other where that one isn't on this environment. An older engine doesn't say which are there. */
export function appThere(meant: "moss" | "code", there: readonly ("moss" | "code")[] | undefined): "moss" | "code" {
  return there === undefined || there.length === 0 || there.includes(meant) ? meant : there[0]!;
}

/** The card asked now, of those that wait: the newest. */
export function newestWaiting<C extends { id: string; issuedAt: number }>(cards: readonly (C | undefined)[]): C | undefined {
  return cards.reduce<C | undefined>((top, c) => (c !== undefined && (top === undefined || c.issuedAt >= top.issuedAt) ? c : top), undefined);
}

/** Which app shows a card that waits, and at which session: the one whose window it is in; with no window, a coding session's in MOSS Code and any other
 *  in MOSS. A bot's session is MOSS's to open, any other MOSS Code's. */
export function whereCardShows(card: { session?: string; bot?: string }, place: { kind: string; program?: string } | undefined): { app: "moss" | "code"; session?: string; bot?: string } {
  const own = card.session !== undefined && card.bot === undefined ? "code" as const : "moss" as const;
  const app = (place?.kind === "strip" || place?.kind === "conversation") && (place.program === "moss" || place.program === "code") ? place.program : own;
  return { app, ...(app === own && card.session !== undefined ? { session: card.session } : {}), ...(app === "moss" && card.bot !== undefined ? { bot: card.bot } : {}) };
}

/** Where the person's own card stands in the window it is docked in: in the middle, as over Settings; one more at the same time a little lower. In a window
 *  lower than the card its top stays in view (the page keeps its buttons in view). */
export function ownCardPlace(window: { x: number; y: number; width: number; height: number }, card: { width: number; height: number }, before = 0): { x: number; y: number } {
  return {
    x: Math.round(window.x + Math.max(0, (window.width - card.width) / 2)),
    y: Math.round(window.y + Math.max(12, (window.height - card.height) / 2) + before * 24),
  };
}

/** The person's own cards that stand in one window of MOSS Code: its shell draws them over itself. A device's add card is Settings' alone; one in the
 *  conversation of its own session is drawn there. */
export function ownCardsOf(window: string | undefined, cards: readonly { id: string; card: { kind: string; origin?: string; change?: string } | undefined; place: { kind: string; program?: string; window?: string } | undefined }[]): string[] {
  return cards.filter(({ card, place }) => isOwnChangeCard(card) && !isPairingCard(card) && window !== undefined && place?.kind === "strip" && place.program === "code" && place.window === window).map((c) => c.id);
}

/** Whether this program says with a notification that the person's card waits: the one whose window it is in, and with no window open the one the engine
 *  names (an older engine names none: the background host's then, or this app's without one). */
export function tellsOwnChange(program: string, place: { kind: string; program?: string; tells?: string } | undefined, hostThere: boolean): boolean {
  if (place?.kind === "strip" || place?.kind === "conversation") return place.program === program;
  return place?.kind === "elsewhere" && (place.tells !== undefined ? place.tells === program : program === "host" || !hostThere);
}

/** The person's own cards placed in one of MOSS Code's windows, in its strip or its conversation: the ones its Settings, open there, may ask. */
export function ownCardsIn(window: string | undefined, cards: readonly { id: string; card: { kind: string; origin?: string; change?: string } | undefined; place: { kind: string; program?: string; window?: string } | undefined }[]): string[] {
  return cards.filter(({ card, place }) => isOwnChangeCard(card) && window !== undefined && (place?.kind === "strip" || place?.kind === "conversation") && place.program === "code" && place.window === window).map((c) => c.id);
}

/** Whether the app draws no page of its own for the person's card: MOSS's own shell draws it over its window. Its whole page (the review, the boxes of a
 *  plugin that brings others) is the app's to draw, when the person presses for it. */
export function leftToTheWindow(o: { own: boolean; shellDraws: boolean; pressedFor: boolean }): boolean {
  return o.own && o.shellDraws && !o.pressedFor;
}

/** How long the person's own card waits for a window that starts to draw it. */
export const SHELL_COMES_MS = 15_000;

/** Whether the person's own card waits: its window has just started, and what draws the card in it isn't there yet. It would stand in a small window of its
 *  own for those seconds. In safe mode nothing of the kind comes. */
export function waitsForTheWindow(o: { own: boolean; shellDraws: boolean; pressedFor: boolean; safeMode: boolean; waited: number }): boolean {
  return o.own && !o.shellDraws && !o.pressedFor && !o.safeMode && o.waited < SHELL_COMES_MS;
}

/** Whether a session's card stands behind what MOSS's own shell has over the window it is in (Settings, the search, the person's own card): it is in its place, a
 *  line over that says that it waits, and it is back when that closes. So it gets no window of its own meanwhile. */
export function behindDialog(place: { kind: string; program?: string; window?: string } | undefined, dimmed: readonly (string | undefined)[]): boolean {
  return (place?.kind === "conversation" || place?.kind === "strip") && place.program === "code" && place.window !== undefined && dimmed.includes(place.window);
}

/** Whether the window is dimmed under the person's own card. Not while a session's card stands in one of the windows too: its buttons would count as covered. */
export function dimsUnderOwnCard(shown: boolean, others: readonly (string | undefined)[]): boolean {
  return shown && !others.some((place) => place === "conversation" || place === "window");
}

/** Whether the notifier's `needsYou` switch is on. Off means no notification; with no answer
 *  from the engine the notification shows, so a card is never left unseen because a read failed. */
export async function needsYouSwitch(
  read: () => Promise<{ settings?: { key: string; value?: unknown }[] } | undefined>,
): Promise<boolean> {
  try {
    const r = await read();
    const f = r?.settings?.find((s) => s.key === "needsYou");
    return typeof f?.value === "boolean" ? f.value : true;
  } catch {
    return true;
  }
}

/** Brings the window forward ONLY after the person's own click (e.g. clicking a notification): restores if minimized,
 *  shows and focuses it, or opens one if none exists. Never called automatically when a card arrives. */
export function bringWindowForward<W extends ClickableWindow>(
  getWindow: () => W | undefined,
  showWindow: (w: W) => void,
  openWindow: () => Promise<W | undefined>,
): void {
  const w = getWindow();
  if (w !== undefined && !w.isDestroyed()) {
    if (w.isMinimized()) w.restore();
    showWindow(w);
    w.focus();
    return;
  }
  void openWindow().then((opened) => {
    if (opened === undefined || opened.isDestroyed()) return;
    if (opened.isMinimized()) opened.restore();
    showWindow(opened);
    opened.focus();
  });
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
  bringForward: (card: string, app?: string) => void;
  showNotification: (n: OwnChangeNotification, onClick: () => void, card: string) => void;
  log: (line: string) => void;
  appName?: string;
  strings?(): StringTable;
}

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

  /** `app`: the one its press opens, by its name. */
  async notify(card: { id: string; notice?: OwnChangeNotice; botName?: string; app?: string }): Promise<boolean> {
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
      this.log(`card: ${card.id} left the window as it was; notification not shown (${reason})`);
      return false;
    }
    if (this.deps.isFront() || this.deps.tells?.(card.id) === false) {
      this.notified.delete(card.id);
      return false;
    }

    const appName = card.app ?? this.deps.appName ?? "MOSS Code";
    const payload: OwnChangeNotification = card.notice !== undefined
      ? { title: card.notice.title, body: card.notice.body, silent: true }
      : { ...needsWords(this.deps.strings?.(), card.botName ?? appName, appName), silent: true };

    try {
      this.deps.showNotification(payload, () => this.deps.bringForward(card.id, card.app), card.id);
      this.log(`card: ${card.id} left the window as it was; notification shown`);
      return true;
    } catch {
      this.log(`card: ${card.id} left the window as it was; notification not shown (no notifications)`);
      return false;
    }
  }
}
