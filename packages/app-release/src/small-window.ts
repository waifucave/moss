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
