// The engine's router (spec revision 19, §3.5 "The router and presence"; G2, ruling A, R1, item 119; contract
// `contracts/card-router.ts`). Lane RT. One live place per computer for each pending card, from the presence each window
// program's main process reports (`presence.report`):
//
// * The focused and visible window of the product draws every pending card: in its conversation when it shows the card's
//   session or bot, otherwise in its own strip, drawn by the core. A card with no session goes to that focused window's
//   strip too, whichever window asked for it (the controller's ruling 1 of 2026-11-17).
// * What the person started themselves (`own`) is never the island's (the owner, 2026-12-29): with no window focused it is placed in
//   one that is open, the one that shows it already or was in front last, and with none open it waits, `elsewhere`.
// * With no window focused, the island draws any other while something draws the island (the background host; until lane HS
//   builds it, today's `code` window, which mounts the screen itself). With nothing, it is `elsewhere`: it waits for a
//   device or the CLI, and every device still shows it (item 91).
// * A report holds `PRESENCE_TTL_MS` or until its connection drops; a connection's new report replaces its last. Two
//   reports that both claim a focused window (one is stale by a beat): the newest report wins.
// * Any change places every pending card again, and `watch` hears each card that moved, with where it was.
// * After an engine restart there are no reports: cards go to the island until one arrives.
//
// Presence decides only WHERE a card is drawn, never who may answer: a press still needs the sealed frame's own checks
// (§5.5). `mayPress` follows the placement (`pressMatchesPlacement`): the island takes a press only for a card placed
// there, a window only for one placed in it. Its `from` is the server's, from the connection (`ipc/moss.ts`), never
// from what a call says.
import { PRESENCE_TTL_MS, pressMatchesPlacement, type CardPlacement, type PresenceReport, type PressPlace, type RoutedCard, type WindowPresence, type WindowProgram } from "@waifucave/moss-protocol";
import type { Clock, TimerHandle } from "../contracts/clock";
import { Listeners, type Unsubscribe } from "../contracts/common";
import type { CardRouter, PlacementChange } from "../contracts/card-router";

interface HeldReport {
  program: WindowProgram;
  report: PresenceReport;
  timer: TimerHandle;
  /** The order reports came in: the newest wins a tie between two focused windows. */
  seq: number;
}

const samePlace = (a: CardPlacement | undefined, b: CardPlacement): boolean => {
  if (a === undefined || a.kind !== b.kind) return false;
  if ((a.kind === "conversation" || a.kind === "strip") && (b.kind === "conversation" || b.kind === "strip")) return a.program === b.program && a.window === b.window;
  if (a.kind === "elsewhere" && b.kind === "elsewhere") return a.tells === b.tells;
  return true;
};

export class EngineCardRouter implements CardRouter {
  readonly #clock: Clock;
  readonly #ttlMs: number;
  readonly #reports = new Map<number, HeldReport>();
  readonly #cards = new Map<string, { card: RoutedCard; place: CardPlacement; code: boolean }>();
  readonly #listeners = new Listeners<PlacementChange>();
  #host: boolean;
  #seq = 0;
  // lane HS: start. Whether a window of the product is focused and visible now: the host's island hides its strip line
  // then, as a window's own island does (the owner's ruling: the island only when MOSS isn't in front).
  readonly #fronts = new Listeners<boolean>();
  #front = false;
  // lane HS: end
  /** The program whose window was in front last: where the person's own card waits while none is. */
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

  #placeOf(card: RoutedCard, was?: CardPlacement, code = this.#codeTells()): CardPlacement {
    // Device confirmations belong to an embedded window. Both programs refresh
    // presence every three seconds. Recency here would unmount the sealed frame
    // on every heartbeat and restart its pointer-entry and settling checks.
    if (card.pairing === true) {
      const open = this.#pairingWindow();
      return open === undefined ? this.#waits() : { kind: "strip", program: open.program, window: open.w.window };
    }
    const f = this.#focused() ?? (card.own === true ? this.#openWindow(was) : undefined);
    if (f) {
      const s = f.w.showing;
      const shows = s !== null && ((s.kind === "session" && card.session !== undefined && s.id === card.session) || (s.kind === "bot" && card.bot !== undefined && s.id === card.bot));
      return { kind: shows ? "conversation" : "strip", program: f.program, window: f.w.window };
    }
    return card.own === true ? this.#waits() : this.#host ? { kind: "island" } : this.#asks(code);
  }

  /** Whether the program runs, with its windows closed too. */
  #runs(program: WindowProgram): boolean { return [...this.#reports.values()].some((r) => r.program === program); }

  /** Whether the engine's own notification about a card that comes now is MOSS Code's to show: it runs, and no background host is there to. */
  #codeTells(): boolean { return !this.#host && this.#runs("code"); }

  /** What a session or a bot asks, with no window in front and nothing that draws it over other apps: one program says that it waits. MOSS Code, when it got the
   *  engine's own notification as the card came (`code`) and still runs; else MOSS. */
  #asks(code: boolean): CardPlacement {
    const tells = code && this.#runs("code") ? "code" as const : this.#runs("moss") ? "moss" as const : this.#runs("code") ? "code" as const : undefined;
    return { kind: "elsewhere", ...(tells === undefined ? {} : { tells }) };
  }

  /** What the person started, with no window open: it waits, and one program says so (a program reports while it runs, with its windows closed too). */
  #waits(): CardPlacement {
    const runs = new Set([...this.#reports.values()].map((r) => r.program));
    const tells = this.#host ? "host" as const : runs.has("moss") ? "moss" as const : runs.has("code") ? "code" as const : undefined;
    return { kind: "elsewhere", ...(tells === undefined ? {} : { tells }) };
  }

  /** A window that is open and not in front, for a card the person started: the one it is in, else the last one in front, else MOSS's, else MOSS Code's. */
  #openWindow(was: CardPlacement | undefined): { program: WindowProgram; w: WindowPresence } | undefined {
    const open = [...this.#reports.values()].flatMap(({ program, report }) => report.windows.filter((w) => w.visible).map((w) => ({ program, w })));
    const main = (program: WindowProgram | undefined) => open.find((o) => o.program === program && o.w.window === "main");
    return (was !== undefined && "window" in was ? open.find((o) => o.program === was.program && o.w.window === was.window) : undefined) ?? main(this.#lastFront) ?? main("moss") ?? main("code");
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
      const place = this.#placeOf(held.card, held.place, held.code);
      if (samePlace(held.place, place)) continue;
      const before = held.place;
      held.place = place;
      this.#listeners.emit({ card: id, place: { ...place }, before: { ...before } });
    }
    // lane HS: start. After the cards' moves, so a card placed in the window is heard before the island is told the window is in front.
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
    const code = this.#codeTells(), place = this.#placeOf(card, undefined, code);
    this.#cards.set(card.id, { card: { ...card }, place, code });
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
    if (place === undefined) return false;
    // lane HS (the reviewer's B2, never nowhere): a card placed `elsewhere` (nothing draws the island: no host, or one the
    // engine gave up on) is shown on MOSS Code's window's own fallback card, the one place left on this computer, so a press
    // from that window is taken. MOSS draws no such card (it waits for MOSS to come forward), and the sealed frame's own
    // press checks still judge the press.
    if (place.kind === "elsewhere" && from.kind === "window" && from.program === "code") return true;
    return pressMatchesPlacement(place, from);
  }

  watch(fn: (change: PlacementChange) => void): Unsubscribe {
    return this.#listeners.add(fn);
  }
}
