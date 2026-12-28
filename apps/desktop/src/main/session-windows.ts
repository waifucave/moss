// A session in a window of its own (the owner's word, 2026-12-15: "dragging a tab out makes it its own window"). MOSS Code's
// main window holds the session tabs; any one session can live in a window of its own instead, with the same conversation,
// composer and side panel (the same shell, given that one session: `app.root`'s `session` prop). One place at a time: a
// session in its own window has no tab in the main window, the session list marks it, and going to it brings its window
// forward. Ways in: its tab dragged out of the bar and dropped outside the window, a shift-click on its tab or its row in the
// list, or "Open in its own window" in the tab's or the row's menu. Ways back: its window's tab dragged onto the main window's
// tab bar, or "Move back to the main window" in that tab's menu. Closing the window gives nothing back to the tab bar.
//
// Pure: the book of session windows, the asks a shell may make, the drop decision, the place a window opens at and the
// windows that open again after a restart. index.ts creates the windows. These are our own windows on every system (no
// native tabs), so nothing here is macOS's.

import { cleanFloatOf, type FloatOf } from "./float/model";
import type { SessionView } from "@waifucave/moss-protocol";

/** A rectangle on the screen, in screen points (Electron's `Rectangle`). */
export interface Rect { x: number; y: number; width: number; height: number }

/** What the app keeps of one session window across a restart (`prefs.json`'s `sessionWindows`). */
export interface KeptSessionWindow { session: string; bounds: Rect }

/** The most session windows open at once: a presence report names at most 16 windows (the main one among them). */
export const MAX_SESSION_WINDOWS = 12;

/** A session window's smallest size (the main window's minimum: one conversation, its composer and a panel fit). */
export const SESSION_WINDOW_MIN = { width: 640, height: 420 } as const;
/** A new session window's size, when nothing was kept: a little smaller than the main window's first size. */
export const SESSION_WINDOW_SIZE = { width: 1040, height: 760 } as const;

/** A session id as a shell may name it: the engine's ids are short words of letters, digits and `._:-`. */
const SESSION = /^[A-Za-z0-9._:-]{1,128}$/;
export const isSessionId = (v: unknown): v is string => typeof v === "string" && SESSION.test(v);

/** What a window's shell asks of the main process (the `sessionWindow` transport, only from the shell part of that window):
 *  - `open`: the session goes to a window of its own (a shift-click, the menu's item); its tab leaves the main window;
 *  - `drop`: its tab was dragged and let go; `outside` is the page's own word that the drop ended outside its window (the
 *    one sign on a system that gives no pointer point, Wayland); the main process decides (`dropDecision`);
 *  - `focus`: bring the session's own window forward (its row in the list, a card's or a notification's open);
 *  - `back`: the session leaves its own window and comes back as a tab of the main window (the window's tab menu);
 *  - `main`: the main window comes forward, at a session or at the start page (a session window's way to anything else);
 *  - `float`: what the session's panel shows live goes into a small window above the other apps (float/); `unfloat`: that window goes;
 *  - `enlarge`: this window is small while an agent works with the screen, and the person wants it large again (small-window.ts);
 *  - `title`: a session window's shell says its session's name, for the window's title. */
export type SessionWindowAsk =
  | { op: "open"; session: string }
  | { op: "drop"; session: string; outside?: boolean }
  | { op: "focus"; session: string }
  | { op: "back"; session: string }
  | { op: "main"; session?: string }
  | { op: "float"; session: string; of: FloatOf }
  | { op: "unfloat" }
  | { op: "enlarge" }
  | { op: "title"; title: string };

/** An ask as it came over the transport: checked field by field, anything else is no ask. */
export function cleanAsk(v: unknown): SessionWindowAsk | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const a = v as Record<string, unknown>;
  if (a.op === "title") return typeof a.title === "string" ? { op: "title", title: a.title.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 200) } : undefined;
  if (a.op === "main") return a.session === undefined ? { op: "main" } : isSessionId(a.session) ? { op: "main", session: a.session } : undefined;
  if (a.op === "unfloat") return { op: "unfloat" };
  if (a.op === "enlarge") return { op: "enlarge" };
  if (!isSessionId(a.session)) return undefined;
  if (a.op === "float") { const of = cleanFloatOf(a.of); return of === undefined ? undefined : { op: "float", session: a.session, of }; }
  if (a.op === "open" || a.op === "focus" || a.op === "back") return { op: a.op, session: a.session };
  if (a.op === "drop") return { op: "drop", session: a.session, ...(a.outside === true ? { outside: true } : {}) };
  return undefined;
}

const inside = (p: { x: number; y: number }, r: Rect): boolean => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

/** Where a dragged tab's drop leads: a window of its own, back to the main window, or nowhere.
 *  - From the main window's bar: let go outside the main window, the session opens in a window of its own there. Let go
 *    inside it, nothing (the bar's own drops reorder, or the drag was a slip).
 *  - From a session window's own tab: let go over the main window's tab bar (its top `barHeight` points), it moves back.
 *    Anywhere else, nothing: the window itself is where the session is.
 *  `point` is the pointer where the drag ended, as the system says it (none where it cannot, on Wayland): then the page's
 *  own `outside` decides a drag out of the main window, and a move back goes by the menu. */
export function dropDecision(i: { from: "main" | "session"; point: { x: number; y: number } | undefined; source: Rect; main?: Rect; barHeight: number; outside?: boolean }): "open" | "back" | "none" {
  if (i.from === "main") {
    if (i.point === undefined) return i.outside === true ? "open" : "none";
    return inside(i.point, i.source) ? "none" : "open";
  }
  if (i.point === undefined || i.main === undefined) return "none";
  return inside(i.point, { x: i.main.x, y: i.main.y, width: i.main.width, height: i.barHeight }) ? "back" : "none";
}

/** Where a new session window opens: centred on the drop point when there is one (the tab lands under the pointer), else a step
 *  down and right of the main window; always whole on the display it lands on, inside its work area. */
export function newWindowBounds(i: { point?: { x: number; y: number }; main?: Rect; workArea: Rect; size?: { width: number; height: number } }): Rect {
  const size = i.size ?? SESSION_WINDOW_SIZE;
  const width = Math.min(size.width, i.workArea.width);
  const height = Math.min(size.height, i.workArea.height);
  const at = i.point !== undefined
    ? { x: i.point.x - Math.round(width / 2), y: i.point.y - 20 }
    : i.main !== undefined
      ? { x: i.main.x + 40, y: i.main.y + 40 }
      : { x: i.workArea.x + Math.round((i.workArea.width - width) / 2), y: i.workArea.y + Math.round((i.workArea.height - height) / 2) };
  return clampTo({ ...at, width, height }, i.workArea);
}

/** A rectangle moved (and, when larger, shrunk) to lie whole inside an area. */
export function clampTo(b: Rect, area: Rect): Rect {
  const width = Math.max(Math.min(b.width, area.width), Math.min(SESSION_WINDOW_MIN.width, area.width));
  const height = Math.max(Math.min(b.height, area.height), Math.min(SESSION_WINDOW_MIN.height, area.height));
  const x = Math.min(Math.max(b.x, area.x), area.x + area.width - width);
  const y = Math.min(Math.max(b.y, area.y), area.y + area.height - height);
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

const overlap = (a: Rect, b: Rect): number => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

/** A kept window's place on the displays there are now: where it was when its display is still there (the work area it
 *  overlaps most, which must hold its title bar: at least 100 × 40 points of it), else the same size on the first display
 *  (the primary), inside its work area. */
export function placeOnDisplays(b: Rect, workAreas: readonly Rect[]): Rect {
  let best: Rect | undefined;
  let most = 0;
  for (const a of workAreas) {
    const o = overlap(b, a);
    if (o > most) { most = o; best = a; }
  }
  const bar = { x: b.x, y: b.y, width: b.width, height: Math.min(40, b.height) };
  if (best !== undefined && workAreas.some((a) => overlap(bar, a) >= Math.min(100, b.width) * Math.min(40, b.height))) return clampTo(b, best);
  const first = workAreas[0];
  return first === undefined ? b : clampTo({ ...b, x: first.x + Math.round((first.width - b.width) / 2), y: first.y + Math.round((first.height - b.height) / 2) }, first);
}

/** Only a readable session.list can tell us to forget a window. An empty list is a valid answer. */
export function listedSessions(r: { sessions?: Partial<Pick<SessionView, "id">>[] }): Set<string> | undefined {
  if (!Array.isArray(r?.sessions) || !r.sessions.every((s): s is Pick<SessionView, "id"> => typeof s?.id === "string")) return undefined;
  return new Set(r.sessions.map((s) => s.id));
}

/** The session windows to open again after a restart, from what was kept: each session the engine still has, once, on a
 *  display that still exists. `sessions` undefined: the list could not be read, and a list that could not be read is not a
 *  session that is gone, so nothing opens yet and everything stays kept (`keep`) for the next try. */
export function restorePlan(kept: readonly KeptSessionWindow[], sessions: ReadonlySet<string> | undefined, workAreas: readonly Rect[]): { open: KeptSessionWindow[]; keep: KeptSessionWindow[] } {
  const clean = readKept(kept);
  if (sessions === undefined) return { open: [], keep: clean };
  const open = clean.filter((k) => sessions.has(k.session)).map((k) => ({ session: k.session, bounds: placeOnDisplays(k.bounds, workAreas) }));
  return { open, keep: open };
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 100_000;

/** The kept list as read from the file: well-formed entries only, each session once, at most `MAX_SESSION_WINDOWS`. */
export function readKept(v: unknown): KeptSessionWindow[] {
  if (!Array.isArray(v)) return [];
  const out: KeptSessionWindow[] = [];
  for (const e of v) {
    const r = typeof e === "object" && e !== null ? (e as Record<string, unknown>) : {};
    const b = typeof r.bounds === "object" && r.bounds !== null ? (r.bounds as Record<string, unknown>) : {};
    if (!isSessionId(r.session) || out.some((k) => k.session === r.session)) continue;
    if (!num(b.x) || !num(b.y) || !num(b.width) || !num(b.height) || b.width <= 0 || b.height <= 0) continue;
    out.push({ session: r.session, bounds: { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) } });
    if (out.length >= MAX_SESSION_WINDOWS) break;
  }
  return out;
}

/** The session windows open now, by session: each with the name it reports its presence under (`session.<n>`, a counter of
 *  this run: a window id is at most 64 characters of `A-Za-z0-9._:-`), and its place to keep. */
export class SessionWindowBook<W> {
  readonly #by = new Map<string, { win: W; name: string; bounds: Rect }>();
  #n = 0;

  /** A window was opened for a session; its presence name. */
  add(session: string, win: W, bounds: Rect): string {
    const name = `session.${++this.#n}`;
    this.#by.set(session, { win, name, bounds });
    return name;
  }

  /** The window closed (by the person, or for a move back): it leaves the book. */
  remove(session: string): void {
    this.#by.delete(session);
  }

  /** The window was moved or resized. */
  moved(session: string, bounds: Rect): void {
    const e = this.#by.get(session);
    if (e !== undefined) e.bounds = bounds;
  }

  windowOf(session: string): W | undefined {
    return this.#by.get(session)?.win;
  }

  sessionOf(win: W): string | undefined {
    for (const [s, e] of this.#by) if (e.win === win) return s;
    return undefined;
  }

  nameOf(win: W): string | undefined {
    for (const e of this.#by.values()) if (e.win === win) return e.name;
    return undefined;
  }

  has(session: string): boolean {
    return this.#by.has(session);
  }

  get size(): number {
    return this.#by.size;
  }

  /** The sessions in windows of their own, in the order they were opened. */
  sessions(): string[] {
    return [...this.#by.keys()];
  }

  entries(): { session: string; win: W; name: string }[] {
    return [...this.#by].map(([session, e]) => ({ session, win: e.win, name: e.name }));
  }

  /** What is kept for the next start: each window's session and place. */
  kept(): KeptSessionWindow[] {
    return [...this.#by].map(([session, e]) => ({ session, bounds: { ...e.bounds } }));
  }
}

/** What a session window's title says: the session's name and the app's ("Fix the login page — MOSS Code"). */
export function sessionWindowTitle(sessionTitle: string | undefined, product: string): string {
  const t = (sessionTitle ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  return t === "" ? product : `${t} — ${product}`;
}
