// The floating picture's window (Electron): ours on every system, frameless in the shape of the menus, above the other apps and on every
// Space, out of the taskbar, and never the one with the keyboard: it is shown without being activated and can't be focused. Moving it and
// drawing it larger follow the pointer the main process reads itself; the page only says that a hand went down, moved or let go.
import { BrowserWindow, ipcMain, screen, type IpcMainEvent } from "electron";
import { firstPlace, FIRST_AREA, Hand, resizedAt, sizeFor, within, type Floating, type Rect } from "./model";
import { cleanFromPage } from "./clean";
import type { FloatHooks, FloatWindow } from "./controller";

export const FLOAT_CHANNEL = "moss:float";
export const FLOAT_URL = "moss-core://app/float.html";

export interface FloatWindowDeps {
  webPreferences: Electron.BrowserWindowConstructorOptions["webPreferences"];
  /** What the app does with each of its windows (the pause of the hidden, the hang watch). */
  watch(win: BrowserWindow): void;
  /** Whether anything may show on this screen (a tests' run shows nothing). */
  headless: boolean;
  /** The display MOSS Code is on. */
  near(): Rect;
  icon?: string;
}

/** The area the person last gave it, for as long as the app runs. */
let area = FIRST_AREA;

export function electronFloatWindow(_f: Floating, name: string, hooks: FloatHooks, deps: FloatWindowDeps): FloatWindow {
  const mac = process.platform === "darwin", windows = process.platform === "win32";
  let aspect = 16 / 10;
  let shown = false;
  const win = new BrowserWindow({
    ...firstPlace(sizeFor(aspect, area, deps.near()), deps.near()),
    title: name,
    show: false, paintWhenInitiallyHidden: true, frame: false, focusable: false, alwaysOnTop: true, skipTaskbar: true,
    minimizable: false, maximizable: false, fullscreenable: false, resizable: false, roundedCorners: true, hasShadow: true, acceptFirstMouse: true,
    ...(mac ? { type: "panel" as const } : {}),
    // The page draws the menus' corner and rim, and the Mac makes its shadow from that shape. Windows gives a window its own corner and
    // shadow only while it isn't transparent; X11 has no shadow for it.
    ...(windows ? {} : { transparent: true, backgroundColor: "#00000000" }),
    webPreferences: deps.webPreferences,
  });
  deps.watch(win);
  win.setAlwaysOnTop(true, "floating");
  if (mac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  win.setMenuBarVisibility(false);
  win.on("page-title-updated", (e) => e.preventDefault());
  win.webContents.setAudioMuted(true);
  const work = (): Rect => screen.getDisplayMatching(win.getBounds()).workArea;
  const hand = new Hand();
  const onMessage = (e: IpcMainEvent, raw: unknown): void => {
    if (win.isDestroyed() || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) return;
    const m = cleanFromPage(raw);
    if (m === undefined) return;
    if (m.op !== "hand") return hooks.said(m);
    const cursor = screen.getCursorScreenPoint();
    if (m.phase === "down") return hand.down(m.how ?? "move", cursor, win.getBounds());
    if (m.phase === "move") {
      const to = hand.move(cursor, { aspect, work: work() });
      if (to !== undefined) { const was = win.getBounds(); win.setBounds(to); if (mac && was.width !== to.width) win.invalidateShadow(); }
      return;
    }
    const end = hand.up();
    if (end === "press") return hooks.pressed();
    if (end === "moved") {
      const b = win.getBounds();
      area = b.width * b.height;
      win.setBounds(within(b, work()));
    }
  };
  ipcMain.on(FLOAT_CHANNEL, onMessage);
  win.on("closed", () => { ipcMain.removeListener(FLOAT_CHANNEL, onMessage); hooks.closed(); });
  win.webContents.on("render-process-gone", () => hooks.closed());
  void win.loadURL(FLOAT_URL).catch(() => hooks.closed());
  return {
    send(m) { if (!win.isDestroyed()) win.webContents.send(FLOAT_CHANNEL, m); },
    show(size) {
      if (win.isDestroyed()) return;
      aspect = size.width / size.height;
      const w = work();
      const to = sizeFor(aspect, area, w);
      win.setBounds(shown ? resizedAt(win.getBounds(), to, w) : within(firstPlace(to, w), w));
      if (!shown) { shown = true; if (!deps.headless) win.showInactive(); }
      if (mac) win.invalidateShadow();
    },
    destroy() { if (!win.isDestroyed()) win.destroy(); },
  };
}
