// The engine's router (spec revision 19, §3.5 "The router and presence"; G2, ruling A, R1, item 119; contract
// `contracts/card-router.ts`). Lane RT. One live place per computer for each pending card, from the presence each window
// program's main process reports (`presence.report`):
//
// * The focused and visible window of the product draws every pending card: in its conversation when it shows the card's
//   session or bot, otherwise in its own strip, drawn by the core. A card with no session goes to that focused window's
//   strip too, whichever window asked for it (the controller's ruling 1 of 2026-11-17).
// * With no window focused it is placed in one that is open: the one it is in already, else the one that shows its session or bot,
//   else the one in front last. Nothing of MOSS's stands over the app the person is in (the owner, 2026-12-30: the island is gone).
// * With none open it waits, `elsewhere`, for a window, a device or the CLI, and every device still shows it (item 91).
// * A report holds `PRESENCE_TTL_MS` or until its connection drops; a connection's new report replaces its last. Two
//   reports that both claim a focused window (one is stale by a beat): the newest report wins.
// * Any change places every pending card again, and `watch` hears each card that moved, with where it was.
// * After an engine restart there are no reports: cards wait until one arrives.
//
// Presence decides only WHERE a card is drawn, never who may answer: a press still needs the sealed frame's own checks
// (§5.5). `mayPress` follows the placement (`pressMatchesPlacement`): a window takes a press only for a card placed
// in it. Its `from` is the server's, from the connection (`ipc/moss.ts`), never
// from what a call says.
import { PRESENCE_TTL_MS, pressMatchesPlacement, type CardPlacement, type PresenceReport, type PressPlace, type RoutedCard, type WindowPresence, type WindowProgram } from "@waifucave/moss-protocol";
import { noticesTell } from "@waifucave/moss-protocol/card-starter";
import type { Clock, TimerHandle } from "../contracts/clock";
import { Listeners, type Unsubscribe } from "../contracts/common";
import type { CardRouter, PlacementChange } from "../contracts/card-router";

/** Who was there to show the engine's own notice about a card as it came. */
type Told = "host" | "code" | "nobody";

interface HeldReport {
  program: WindowProgram;
  report: PresenceReport;
  timer: TimerHandle;
  /** The order reports came in: the newest wins a tie between two focused windows. */
  seq: number;
}

const samePlace = (a: CardPlacement | undefined, b: CardPlacement): boolean => {
  if (a === undefined || a.kind !== b.kind) return false;
  if ((a.kind === "conversation" || a.kind === "strip") && (b.kind === "conversation" || b.kind === "strip")) return a.program === b.program && a.window === b.window && a.tells === b.tells;
  if (a.kind === "elsewhere" && b.kind === "elsewhere") return a.tells === b.tells;
  return true;
};

/** Whether the window shows the card's own session or bot. */
const shows = (w: WindowPresence, card: RoutedCard): boolean => {
  const s = w.showing;
  return s !== null && ((s.kind === "session" && card.session !== undefined && s.id === card.session) || (s.kind === "bot" && card.bot !== undefined && s.id === card.bot));
};

export class EngineCardRouter implements CardRouter {
  readonly #clock: Clock;
  readonly #ttlMs: number;
  readonly #reports = new Map<number, HeldReport>();
  readonly #cards = new Map<string, { card: RoutedCard; place: CardPlacement; told: Told }>();
  readonly #listeners = new Listeners<PlacementChange>();
  #host: boolean;
  #seq = 0;
  // lane HS: start. Whether a window of the product is focused and visible now: what the host draws steps aside for it.
  readonly #fronts = new Listeners<boolean>();
  #front = false;
  // lane HS: end
  /** The program whose window was in front last: where a card waits while none is. */
  #lastFront: WindowProgram | undefined;
  /** What the window in front shows changed (`watchSight`). */
  readonly #sights = new Listeners<void>();
  #sight = "";

  constructor(opts: { clock: Clock; ttlMs?: number; hostLive?: boolean }) {
    this.#clock = opts.clock;
    this.#ttlMs = opts.ttlMs ?? PRESENCE_TTL_MS;
    this.#host = opts.hostLive ?? true;
  }

  report(from: { connId: number; program: WindowProgram }, report: PresenceReport): { ttlMs: number } {
    const old = this.#reports.get(from.connId);
    if (old) this.#clock.clearTimeout(old.timer);
    const timer = this.#clock.setTimeout(() => this.dropped(from.connId), this.#ttlMs);
    this.#reports.set(from.connId, { program: from.program, report: structuredClone(report), timer, seq: ++this.#seq });
    this.#place();
    return { ttlMs: this.#ttlMs };
  }

  dropped(connId: number): void {
    const old = this.#reports.get(connId);
    if (!old) return;
    this.#clock.clearTimeout(old.timer);
    this.#reports.delete(connId);
    this.#place();
  }

  hostLive(live: boolean): void {
    if (this.#host === live) return;
    this.#host = live;
    this.#place();
  }

  /** The windows a connection's own live report names (the server's check that a press came from the window a card is
   *  placed in); empty without one. */
  windowsOf(connId: number): { program: WindowProgram; window: string; focused: boolean }[] {
    const r = this.#reports.get(connId);
    return r === undefined ? [] : r.report.windows.map((w) => ({ program: r.program, window: w.window, focused: w.focused && w.visible }));
  }

  /** The one focused and visible window of the product, if any: the newest report's, then its first such window. */
  #focused(): { program: WindowProgram; w: WindowPresence } | undefined {
    let found: { program: WindowProgram; w: WindowPresence; seq: number } | undefined;
    for (const r of this.#reports.values()) {
      if (found !== undefined && r.seq < found.seq) continue;
      const w = r.report.windows.find((x) => x.focused && x.visible);
      if (w !== undefined) found = { program: r.program, w, seq: r.seq };
    }
    return found;
  }

  #placeOf(card: RoutedCard, was: CardPlacement | undefined, told: Told): CardPlacement {
    // Device confirmations belong to an embedded window. Both programs refresh
    // presence every three seconds. Recency here would unmount the sealed frame
    // on every heartbeat and restart its pointer-entry and settling checks.
    if (card.pairing === true) {
      const open = this.#pairingWindow();
      return open === undefined ? this.#waits(card, told) : { kind: "strip", program: open.program, window: open.w.window };
    }
    const f = this.#focused() ?? this.#openWindow(card, was);
    if (f === undefined) return this.#waits(card, told);
    // (Nobody there showed the engine's own notice about it: MOSS, whose window it is in, says it.)
    const mossTells = f.program === "moss" && !this.#host && noticesTell(card) && !(told === "code" && this.#runs("code"));
    return { kind: shows(f.w, card) ? "conversation" : "strip", program: f.program, window: f.w.window, ...(mossTells ? { tells: "moss" as const } : {}) };
  }

  #runs(program: WindowProgram): boolean { return [...this.#reports.values()].some((r) => r.program === program); }

  /** Who shows the engine's own notice about a card that comes now: the background host, without one MOSS Code while it runs (with its windows closed too). */
  #tells(): Told { return this.#host ? "host" : this.#runs("code") ? "code" : "nobody"; }

  /** With no window open it waits, and one program says so: the background host; without one MOSS Code for a card whose notice it got as the card came; else
   *  MOSS, or MOSS Code where MOSS doesn't run. */
  #waits(card: RoutedCard, told: Told): CardPlacement {
    const code = this.#runs("code");
    const tells = this.#host ? "host" as const : code && told === "code" && noticesTell(card) ? "code" as const : this.#runs("moss") ? "moss" as const : code ? "code" as const : undefined;
    return { kind: "elsewhere", ...(tells === undefined ? {} : { tells }) };
  }

  /** A window that is open and not in front: the one the card is in, else the one that shows its session or bot, else the last one in front, else MOSS's, else MOSS Code's. */
  #openWindow(card: RoutedCard, was: CardPlacement | undefined): { program: WindowProgram; w: WindowPresence } | undefined {
    const open = [...this.#reports.values()].flatMap(({ program, report }) => report.windows.filter((w) => w.visible).map((w) => ({ program, w })));
    const main = (program: WindowProgram | undefined) => open.find((o) => o.program === program && o.w.window === "main");
    return (was !== undefined && "window" in was ? open.find((o) => o.program === was.program && o.w.window === was.window) : undefined) ?? open.find((o) => shows(o.w, card)) ?? main(this.#lastFront) ?? main("moss") ?? main("code");
  }

  /** Prefer MOSS's visible window, then Code's main window (Devices).
   * A focus change alone must not tear down the four-word comparison. */
  #pairingWindow(): { program: WindowProgram; w: WindowPresence } | undefined {
    let code: WindowPresence | undefined;
    for (const { program, report } of this.#reports.values()) {
      const w = report.windows.find(x => x.visible && x.window === "main");
      if (!w) continue;
      if (program === "moss") return { program, w };
      code = w;
    }
    return code && { program: "code", w: code };
  }

  #place(): void {
    this.#lastFront = this.#focused()?.program ?? this.#lastFront;
    for (const [id, held] of this.#cards) {
      const place = this.#placeOf(held.card, held.place, held.told);
      if (samePlace(held.place, place)) continue;
      const before = held.place;
      held.place = place;
      this.#listeners.emit({ card: id, place: { ...place }, before: { ...before } });
    }
    // lane HS: start. After the cards' moves, so a card placed in the window is heard before the host is told the window is in front.
    const front = this.#focused() !== undefined;
    if (front !== this.#front) { this.#front = front; this.#fronts.emit(front); }
    // lane HS: end
    const sight = JSON.stringify(this.#focused()?.w.showing ?? null);
    if (sight !== this.#sight) { this.#sight = sight; this.#sights.emit(); }
  }

  /** Whether the window in front shows this session. */
  inSight(session: string): boolean {
    const showing = this.#focused()?.w.showing;
    return showing?.kind === "session" && showing.id === session;
  }

  /** Whether the window in front shows this bot's conversation. */
  botInSight(bot: string): boolean {
    const showing = this.#focused()?.w.showing;
    return showing?.kind === "bot" && showing.id === bot;
  }

  /** Whether the program has a window at all, in front, behind another or minimized. */
  open(program: WindowProgram): boolean { return [...this.#reports.values()].some((r) => r.program === program && r.report.windows.length > 0); }

  /** Hears each change of what the window in front shows. */
  watchSight(fn: () => void): Unsubscribe { return this.#sights.add(fn); }

  // lane HS: start
  /** Whether a window of the product is focused and visible now (by the same reports that place the cards). */
  front(program?: WindowProgram): boolean {
    return program === undefined ? this.#front : this.#focused()?.program === program;
  }

  /** Hears each change of `front()`. */
  watchFront(fn: (front: boolean) => void): Unsubscribe {
    return this.#fronts.add(fn);
  }
  // lane HS: end

  pending(card: RoutedCard): CardPlacement {
    const known = this.#cards.get(card.id);
    if (known !== undefined) return { ...known.place };
    const told = this.#tells(), place = this.#placeOf(card, undefined, told);
    this.#cards.set(card.id, { card: { ...card }, place, told });
    this.#listeners.emit({ card: card.id, place: { ...place } });
    return { ...place };
  }

  resolved(id: string): void {
    this.#cards.delete(id);
  }

  placementOf(id: string): CardPlacement | undefined {
    const p = this.#cards.get(id)?.place;
    return p === undefined ? undefined : { ...p };
  }

  list(): { card: string; place: CardPlacement }[] {
    return [...this.#cards].map(([card, h]) => ({ card, place: { ...h.place } }));
  }

  mayPress(id: string, from: PressPlace): boolean {
    const place = this.#cards.get(id)?.place;
    return place !== undefined && pressMatchesPlacement(place, from);
  }

  watch(fn: (change: PlacementChange) => void): Unsubscribe {
    return this.#listeners.add(fn);
  }
}
