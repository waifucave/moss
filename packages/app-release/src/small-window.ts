// The window that goes small in a corner while an agent works with the screen the person sits at (the owner's word, 2026-12-26), shared by MOSS and MOSS Code: the
// window itself, not a second one, so what is half written and the place in the conversation stay. The engine says who has the screen (`computers.screenUse`),
// the app which window shows it; this makes that window small, keeps it above the others, and puts it back exactly as it was.
//
// * **Never in the way:** it goes small when the screen is taken and back a moment after it was let go; it takes the focus from nobody.
// * **The person's own:** dragged or drawn larger it stays as they put it; made large again it is left alone for the rest of that turn. A window that is
//   minimized or hidden is left as it is.
// * **Its place while small is no place to remember:** `placeOf` says where the window belongs, for whoever keeps that.
// * **Full screen (macOS):** a window can't be small there, so it leaves full screen first and goes back in at the end.
// * On Windows a small window is left out of pictures of the screen; macOS lets no app ask for that for itself, X11 knows no such thing.
export interface Rect { x: number; y: number; width: number; height: number }
export const SMALL_SIZE = { width: 380, height: 520 } as const;
export const SMALL_MIN = { width: 320, height: 360 } as const;
/** The room between the small window and the edges of the screen's own area (which ends at the Dock, the taskbar and the menu bar). */
export const SMALL_GAP = 16;
/** How long after the screen was let go the window goes back. */
export const BACK_MS = 1_000;
/** How long a window may take to leave full screen before it is made small all the same. */
const FULL_SCREEN_MS = 3_000;

/** One use of the screen, as the engine lists it. */
export interface Use { session: string; bot?: string | undefined; since: number }

/** The use a window shows: its session's, or its bot's. */
export const useShown = <U extends Use>(list: readonly U[], shows: { session?: string | undefined; bot?: string | undefined }): U | undefined =>
  list.find((u) => (shows.session !== undefined && u.session === shows.session) || (shows.bot !== undefined && u.bot === shows.bot));

/** The small window's place: the bottom right of the screen's own area, whole inside it. */
export function smallPlace(area: Rect): Rect {
  const width = Math.min(SMALL_SIZE.width, area.width), height = Math.min(SMALL_SIZE.height, area.height);
  return { x: area.x + Math.max(0, area.width - width - SMALL_GAP), y: area.y + Math.max(0, area.height - height - SMALL_GAP), width, height };
}

interface Point { x: number; y: number }
/** How far from a place an agent presses the small window keeps. */
const CLEAR = 12;
const covers = (b: Rect, p: Point): boolean => p.x >= b.x - CLEAR && p.x < b.x + b.width + CLEAR && p.y >= b.y - CLEAR && p.y < b.y + b.height + CLEAR;

/** Where a window over any of these points goes: the first corner clear of them all, from the one it stands in; undefined when it is in nobody's way, or no corner is clear. */
export function clearPlace(now: Rect, points: readonly Point[], area: Rect): Rect | undefined {
  if (!points.some((p) => covers(now, p))) return undefined;
  const left = area.x + SMALL_GAP, right = area.x + area.width - now.width - SMALL_GAP, top = area.y + SMALL_GAP, bottom = area.y + area.height - now.height - SMALL_GAP;
  return [{ x: right, y: bottom }, { x: left, y: bottom }, { x: right, y: top }, { x: left, y: top }].map((at) => ({ ...now, ...at })).find((b) => !points.some((p) => covers(b, p)));
}

/** What is used of Electron's `BrowserWindow`. */
export interface Win {
  isDestroyed(): boolean; isVisible(): boolean; isMinimized(): boolean; isMaximized(): boolean; isFullScreen(): boolean; isAlwaysOnTop(): boolean;
  getBounds(): Rect; getNormalBounds(): Rect; setBounds(b: Rect): void;
  getMinimumSize(): number[]; setMinimumSize(w: number, h: number): void;
  setAlwaysOnTop(on: boolean, level?: "floating"): void; setFullScreen(on: boolean): void; maximize(): void; unmaximize(): void;
  setContentProtection(on: boolean): void;
}

export interface SmallWindowDeps {
  platform: NodeJS.Platform;
  /** The own area of the screen a rectangle is on. */
  area(b: Rect): Rect;
  /** The window's page hears that it is small, or itself again. */
  tell(small: boolean): void;
  /** Calls back once the window has left full screen. */
  leftFullScreen(then: () => void): void;
  /** Whether the person has it on the screen (a run without a screen says so itself). */
  shown?(): boolean;
  backMs?: number;
}

interface Was { bounds: Rect; maximized: boolean; full: boolean; top: boolean; minimum: number[] }

export class SmallWindow {
  #was: Was | undefined;
  #alone: string | undefined;
  #now: string | undefined;
  #back: ReturnType<typeof setTimeout> | undefined;
  constructor(private readonly win: Win, private readonly o: SmallWindowDeps) {}

  get small(): boolean { return this.#was !== undefined; }

  /** Where the window belongs: its own place, also while it is small. */
  placeOf(): Rect { return this.#was?.bounds ?? this.win.getNormalBounds(); }

  /** The use of the screen this window shows now, or none. Called again whenever either may have changed. */
  follow(use: Use | undefined): void {
    if (this.win.isDestroyed()) return this.closed();
    if (use === undefined) {
      this.#now = undefined;
      if (this.#was !== undefined) this.#back ??= setTimeout(() => this.#large(), this.o.backMs ?? BACK_MS);
      return;
    }
    clearTimeout(this.#back);
    this.#back = undefined;
    this.#now = `${use.session} ${use.since}`;
    if (this.#was !== undefined || this.#now === this.#alone || !(this.o.shown?.() ?? this.win.isVisible()) || this.win.isMinimized()) return;
    this.#small();
  }

  /** The person wants it large: at once, and for the rest of that turn. */
  enlarge(): void {
    this.#alone = this.#now;
    this.#large();
  }

  /** An agent is about to press at these points of the screen: the small window goes to a corner clear of them. Whether it is small at all. */
  stepAside(points: readonly { x: number; y: number }[]): boolean {
    if (this.#was === undefined || this.win.isDestroyed()) return false;
    const now = this.win.getBounds(), to = clearPlace(now, points, this.o.area(now));
    if (to !== undefined) this.win.setBounds(to);
    return true;
  }

  closed(): void {
    clearTimeout(this.#back);
    this.#back = undefined;
    this.#was = undefined;
  }

  #small(): void {
    const { win } = this, mac = this.o.platform === "darwin", full = win.isFullScreen(), maximized = win.isMaximized();
    // (A Mac's zoomed window has no state to go back to but its place.)
    const was = this.#was = { bounds: mac && !full ? win.getBounds() : win.getNormalBounds(), maximized: maximized && !mac, full, top: win.isAlwaysOnTop(), minimum: win.getMinimumSize() };
    const go = (): void => {
      if (win.isDestroyed() || this.#was !== was) return;
      if (was.maximized) win.unmaximize();
      this.o.tell(true);
      win.setMinimumSize(SMALL_MIN.width, SMALL_MIN.height);
      win.setAlwaysOnTop(true, "floating");
      if (this.o.platform === "win32") win.setContentProtection(true);
      win.setBounds(smallPlace(this.o.area(was.bounds)));
    };
    if (!full) return go();
    let gone = false;
    const once = (): void => { if (!gone) { gone = true; clearTimeout(late); go(); } };
    const late = setTimeout(once, FULL_SCREEN_MS);
    this.o.leftFullScreen(once);
    win.setFullScreen(false);
  }

  #large(): void {
    const { win } = this, was = this.#was;
    clearTimeout(this.#back);
    this.#back = undefined;
    this.#was = undefined;
    if (was === undefined || win.isDestroyed()) return;
    win.setAlwaysOnTop(was.top, ...(was.top ? ["floating"] as const : []));
    if (this.o.platform === "win32") win.setContentProtection(false);
    win.setBounds(was.bounds);
    win.setMinimumSize(was.minimum[0] ?? 0, was.minimum[1] ?? 0);
    this.o.tell(false);
    if (was.maximized) win.maximize();
    if (was.full) win.setFullScreen(true);
  }
}

/** The answer to the engine's `app.window.aside`: whether one of this app's windows is small now (off `points` after this), and the number a picture of the
 *  screen leaves it out by, on a Mac. `points` are the desktop's own: Windows and X11 count real pixels, a window's place is in scaled ones. */
export async function answerAside(o: { points: readonly (readonly [number, number])[]; platform: NodeJS.Platform; windows: readonly { small: SmallWindow; sourceId(): string }[]; scaled?(p: { x: number; y: number }): { x: number; y: number }; settleMs?: number }): Promise<{ small: boolean; window?: number }> {
  const points = o.points.map(([x, y]) => (o.platform === "darwin" || o.scaled === undefined ? { x, y } : o.scaled({ x, y })));
  const mine = o.windows.filter((w) => w.small.stepAside(points))[0];
  if (mine === undefined) return { small: false };
  // The system draws the move a moment after it was asked for.
  if (points.length > 0) await new Promise((r) => setTimeout(r, o.settleMs ?? 80));
  // Electron's name for a window on a Mac: `window:<its number>:0`.
  const id = o.platform === "darwin" ? Number(/^window:(\d+):/.exec(mine.sourceId())?.[1] ?? 0) : 0;
  return { small: true, ...(id > 0 ? { window: id } : {}) };
}
