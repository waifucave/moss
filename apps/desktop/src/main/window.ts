// The app's windows (spec §3.1, decision 86): the main window with an inset title bar over the window's material —
// the sidebar material (`vibrancy`) on macOS, acrylic (`backgroundMaterial`) on Windows 11, a solid colour on Linux —
// and the surface windows (the island, the pill: `app.surface` entries with `window`). Pure: the options are data,
// unit-tested; index.ts creates the windows.
import type { BrowserWindowConstructorOptions } from "electron";
import { windowBackdrops } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { leastSize, trafficLights } from "./text-size";
import type { Material } from "./ui/runtime";

export interface WindowPlan {
  material: Material;
  options: BrowserWindowConstructorOptions;
}

/** The title bar's height, the catalog's `titlebar.height` (45px). */
export const TITLE_BAR_HEIGHT = 45;

/** Every window's page: sandboxed and isolated, no Node, no `<webview>`, and the preload in every frame (S9: with
 *  `nodeIntegrationInSubFrames`, a sandboxed preload reaches out-of-process frames; it exposes only the layer bridge,
 *  and only to the core's and the layers' own origins). */
export function webPreferences(input: { preload: string; partition: string; headless: boolean; offscreen: boolean; /** A part kept in the background (`app.background`): never slowed while hidden. */ background?: boolean; /** Sound with no press from the user (a background part of a plugin holding `audio`); every other window still wants one. */ autoplay?: boolean }): NonNullable<BrowserWindowConstructorOptions["webPreferences"]> {
  return {
    preload: input.preload,
    partition: input.partition,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    spellcheck: false,
    navigateOnDragDrop: false,
    safeDialogs: true,
    enableWebSQL: false,
    autoplayPolicy: input.autoplay === true ? "no-user-gesture-required" : "user-gesture-required",
    // Headless runs (the tests, the smoke run) paint without a window on screen.
    backgroundThrottling: !input.headless && input.background !== true,
    ...(input.offscreen ? { offscreen: true } : {}),
  };
}

/** Whether a surface's window (the island, the pill, a drawer, a plugin's on-screen part) draws offscreen: in a headless run
 *  that captures (`--moss-capture`, as before) and in the background host's headless run, never in a measuring one
 *  (`MOSS_TEST_INVISIBLE`, whose windows are shown at opacity 0 and composited as a person's are). The host's headless
 *  surfaces are never shown, and a never-shown window is not a sure place to draw: on every GitHub macOS runner (and on a
 *  loaded Mac) the host's never-shown island stopped producing frames for 10 s and more after it was resized while holding a
 *  plugin's frames, while two never-shown windows of the same process (one made with the island's own options) drew at 60 fps
 *  throughout (lane HV, run 44377956545); a press on its card then read nothing in time. An offscreen window paints from its
 *  own frame clock, whatever the window server says of it: what every window a headless run presses in already was (a capture
 *  run's main window and surfaces, the fallback card drawn for a test's press). MOSS Code's other headless runs (the UI tests)
 *  keep real windows: their surfaces take a dropped file and play media, which an offscreen window does not do the same way.
 *  A real build, never headless, is not changed. */
export function surfaceDrawsOffscreen(input: { headless: boolean; measuring: boolean; capture: boolean; host: boolean }): boolean {
  return input.headless && !input.measuring && (input.capture || input.host);
}

/** The main window's least size, at the text size Default. */
export const MAIN_WINDOW_MIN = { width: 640, height: 420 };

/** The main window: hidden until its page is ready, never shown in a headless run. */
/** A window's own ground and the colour its buttons are drawn in, by the look it is shown in. */
export const windowColours = (dark: boolean): { solid: string; symbol: string } => (dark ? { solid: "#262626", symbol: "#F2F2F2" } : { solid: "#ECECEC", symbol: "#1F1F1F" });

/** The window's own buttons, where the system draws them over the page (Windows, Linux with a frame of ours): given when the window is made, and
 *  again when the look changes, because the system keeps the colours it was told. Undefined where there are none to colour. */
export function windowButtons(at: { platform: NodeJS.Platform; acrylic: boolean; wayland?: boolean; solid: string; symbol: string; /** The text size's factor (text-size.ts): the title bar they stand in is as much higher. */ textFactor?: number }): { color: string; symbolColor: string; height: number } | undefined {
  if (at.platform === "darwin" || (at.platform === "linux" && at.wayland === true)) return undefined;
  return { color: at.platform === "win32" && at.acrylic ? "#00000000" : at.solid, symbolColor: at.symbol, height: Math.round(TITLE_BAR_HEIGHT * (at.textFactor ?? 1)) };
}

export function mainWindowPlan(input: {
  platform: NodeJS.Platform;
  /** Windows 11 22H2 or later, where acrylic exists. */
  acrylic: boolean;
  title: string;
  dark: boolean;
  solid: string;
  symbol: string;
  webPreferences: BrowserWindowConstructorOptions["webPreferences"];
  /** Linux on Wayland (`linuxSession`): no window there may place itself, so the main process cannot move a frameless window. */
  wayland?: boolean;
  /** The text size's factor (text-size.ts). */
  textFactor?: number;
}): WindowPlan {
  const least = leastSize(MAIN_WINDOW_MIN, input.textFactor ?? 1);
  const base: BrowserWindowConstructorOptions = {
    width: 1280,
    height: 820,
    minWidth: least.width,
    minHeight: least.height,
    title: input.title,
    show: false,
    paintWhenInitiallyHidden: true,
    webPreferences: input.webPreferences,
  };
  if (input.platform === "darwin") {
    return {
      material: "vibrancy",
      options: {
        ...base,
        titleBarStyle: "hiddenInset",
        trafficLightPosition: trafficLights(TITLE_BAR_HEIGHT, input.textFactor ?? 1),
        ...windowBackdrops.vibrancy,
      },
    };
  }
  const titleBarOverlay = windowButtons(input);
  if (input.platform === "win32") {
    return {
      material: input.acrylic ? "acrylic" : "none",
      options: {
        ...base,
        titleBarStyle: "hidden",
        titleBarOverlay,
        ...(input.acrylic ? windowBackdrops.acrylic : { backgroundColor: input.solid }),
      },
    };
  }
  // Wayland ignores `setPosition`, so a window with no frame of its own could not be dragged: it keeps the system frame, whose
  // title bar the compositor moves (as a surface window's does, `surfaceWindowPlan`). No overlay: the shell reserves nothing
  // at the end for window buttons (index.ts sets its frame metrics).
  if (input.platform === "linux" && input.wayland === true) {
    return { material: "none", options: { ...base, frame: true, backgroundColor: input.solid } };
  }
  return {
    material: "none",
    options: { ...base, titleBarStyle: "hidden", titleBarOverlay, backgroundColor: input.solid },
  };
}

/** Whether this Windows has acrylic (`backgroundMaterial`): Windows 11 22H2 is build 22621. */
export function windowsHasAcrylic(release: string): boolean {
  const build = Number(release.split(".")[2]);
  return Number.isFinite(build) && build >= 22621;
}

export interface SurfaceWindow {
  type: "overlay" | "window";
  alwaysOnTop?: boolean;
  transparent?: boolean;
  /** `never`: it never takes the keyboard. */
  focus?: "never";
}

/** A surface window (`app.surface` with `window`): an overlay floats over everything without taking the focus. */
/** A surface's window: the overlay its entry asks for (frameless, never focused, out of the task switcher), or a normal
 *  window. On Wayland it is always a normal framed window the user places: no window there may place itself, float
 *  above the others or pass clicks through. */
export function surfaceWindowPlan(input: { surface: SurfaceWindow; webPreferences: BrowserWindowConstructorOptions["webPreferences"]; title: string; wayland?: boolean; platform?: NodeJS.Platform }): BrowserWindowConstructorOptions {
  if (input.wayland === true) {
    return {
      width: 480,
      height: 320,
      title: input.title,
      show: false,
      paintWhenInitiallyHidden: true,
      frame: true,
      transparent: false,
      alwaysOnTop: false,
      focusable: true,
      skipTaskbar: false,
      resizable: true,
      fullscreenable: false,
      webPreferences: input.webPreferences,
    };
  }
  const overlay = input.surface.type === "overlay";
  const panel = overlay && input.surface.alwaysOnTop === true && (input.platform ?? process.platform) === "darwin";
  return {
    width: 480,
    height: 320,
    title: input.title,
    show: false,
    paintWhenInitiallyHidden: true,
    frame: !overlay,
    transparent: input.surface.transparent === true,
    backgroundColor: input.surface.transparent === true ? "#00000000" : undefined,
    alwaysOnTop: input.surface.alwaysOnTop === true,
    // On macOS a floating overlay is a non-activating panel: a click on the island or the pill never activates MOSS or brings
    // its main window forward, and (with the all-Spaces setting the app gives it) it stands over another app's full-screen
    // Space, which an ordinary window of an app with a Dock icon can't. The main window is never one.
    ...(panel ? { type: "panel" as const } : {}),
    // macOS pushes every window's frame down below the menu bar (and the notch) whatever its level, so the island, which
    // hangs from the very top edge of the screen, came up 33 px low with a gap above it. This option turns that frame
    // constraint off; only a floating overlay (the `moss` tree's surfaces) asks for it, and the app keeps its bounds on its display.
    ...(overlay && input.surface.alwaysOnTop === true && (input.platform ?? process.platform) === "darwin" ? { enableLargerThanScreen: true } : {}),
    // A click on the pill's field or an island question's field types into the window. On a Mac the panel may become the key
    // window without making MOSS the active app. On Windows and Linux an always-on-top overlay takes the keyboard when it is
    // clicked (it is still shown without focus, so only a click brings MOSS forward). Any other overlay never takes the keyboard.
    // One that says `focus: "never"` takes it nowhere: its clicks still reach it.
    focusable: input.surface.focus === "never" ? false : !overlay || panel || (overlay && input.surface.alwaysOnTop === true && (input.platform ?? process.platform) !== "darwin"),
    // The click that finds the panel not yet key (the app is not the active one) is the click on its button: it reaches the page
    // as the press it is, not only as the click that makes the panel key (a card's Approve pressed once, not twice).
    ...(panel ? { acceptFirstMouse: true } : {}),
    skipTaskbar: overlay,
    hasShadow: !overlay,
    resizable: !overlay,
    fullscreenable: false,
    webPreferences: input.webPreferences,
  };
}

/** Linux's display server, as Electron runs on it (Ozone picks Wayland when the session offers it). */
export function linuxSession(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): "wayland" | "x11" | undefined {
  if (platform !== "linux") return undefined;
  return (env.WAYLAND_DISPLAY ?? "") !== "" || env.XDG_SESSION_TYPE === "wayland" ? "wayland" : "x11";
}
