// Who this MOSS instance is (spec §2, item 120): the bots app, `com.waifucave.moss` (dev: `com.waifucave.moss.dev`),
// named "MOSS" (dev: "MOSS Dev"), a program of its own on the shared engine, never MOSS Code's identity. Pure (no
// Electron import), so the tests drive it under Bun.
import { homedir } from "node:os";
import { join } from "node:path";
import { PROGRAM_IDENTIFIERS } from "@waifucave/moss-protocol";
import { iconAsk, MOSS_ICON_FLAGS, type IconAsk } from "@waifucave/moss-app-release/icon-menu";

export type AppProfile = "dist" | "dev";

export interface MossIdentity {
  profile: AppProfile;
  /** The bundle id / AppUserModelID, the `moss` program's (protocol `PROGRAM_IDENTIFIERS`). */
  appId: string;
  /** The app's name; it also names its own user-data folder, so dev and dist never share one. */
  productName: string;
}

/** `MOSS_PROFILE=dev` is the dev app; anything else is the dist app (the engine's own rule). */
export function resolveProfile(env: Record<string, string | undefined>): AppProfile {
  return env.MOSS_PROFILE === "dev" ? "dev" : "dist";
}

export function mossIdentity(profile: AppProfile): MossIdentity {
  return { profile, appId: PROGRAM_IDENTIFIERS.moss[profile], productName: profile === "dev" ? "MOSS Dev" : "MOSS" };
}

/** MOSS Dev's own icon (build/icon-dev.svg: the bot on the kit's paper tile), so an unpackaged dev run never looks like the release
 *  app or wears Electron's: the Dock's on macOS, the window's elsewhere, as a file in the app's build/ folder. None packaged or dist. */
export function devAppIcon(input: { profile: AppProfile; packaged: boolean; platform: NodeJS.Platform }): { dock?: string; window?: string } {
  if (input.profile !== "dev" || input.packaged) return {};
  return input.platform === "darwin" ? { dock: "build/dev-dock.png" } : { window: "build/dev-window.png" };
}

/** The engine's home: `MOSS_HOME`, else `~/.moss` (the engine's own rule). Both apps share it (spec §3.1). */
export function engineHome(env: Record<string, string | undefined>, home: string = homedir()): string {
  return env.MOSS_HOME !== undefined && env.MOSS_HOME !== "" ? env.MOSS_HOME : join(home, ".moss");
}

export interface LaunchArgs {
  /** `--moss-headless`: no window is ever shown, no Dock icon, no focus taken (the tests; nothing on the screen). */
  headless: boolean;
  /** `--moss-smoke=<file>`: a headless run that writes what it drew to the file and quits (the UI test). Test builds. */
  smoke?: string;
  /** `--moss-idle-measure=<file>`: a headless run that measures face draw rates (idle, hidden, working) and 20 s idle CPU. Test builds. */
  idleMeasure?: string;
  /** `--moss-render=<dir>`: a headless run that draws the window offscreen, scene by scene, into PNGs. Test builds. */
  render?: string;
  /** `--moss-render-scale=2`: with `--moss-render`, the offscreen window draws at twice the pixels (sharp pictures). Absent: 1. */
  renderScale?: 2;
  /** `--quit`: the Linux launcher's "Quit MOSS" and a second launch on Windows: a running MOSS quits; a first launch with it
   *  starts nothing. Other flags (Chromium's own) may ride with it. */
  quit: boolean;
  /** `--open-bot=<id>`, `--new-bot`: a line of the menu on MOSS's icon (Windows' tasks, the Linux launcher's "New bot"). */
  ask?: IconAsk;
}

export function parseLaunchArgs(argv: readonly string[]): LaunchArgs {
  const value = (flag: string): string | undefined => {
    const v = argv.find((a) => a.startsWith(`${flag}=`))?.slice(flag.length + 1);
    return v === undefined || v === "" ? undefined : v;
  };
  const smoke = value("--moss-smoke");
  const idleMeasure = value("--moss-idle-measure");
  const render = value("--moss-render");
  // Only 2 is a scale; anything else is the default (1).
  const ask = iconAsk(argv, MOSS_ICON_FLAGS);
  const scale = render !== undefined && value("--moss-render-scale") === "2" ? (2 as const) : undefined;
  return {
    headless: smoke !== undefined || idleMeasure !== undefined || render !== undefined || argv.includes("--moss-headless"),
    quit: argv.includes("--quit"),
    ...(ask !== undefined ? { ask } : {}),
    ...(smoke !== undefined ? { smoke } : {}),
    ...(idleMeasure !== undefined ? { idleMeasure } : {}),
    ...(render !== undefined ? { render } : {}),
    ...(scale !== undefined ? { renderScale: scale } : {}),
  };
}

/** The window's one stable id in presence reports and placements (`WindowId`): MOSS has one window. */
export const MAIN_WINDOW_ID = "main";

/** The window's in-memory session: nothing kept between runs (the engine holds every state). */
export const WINDOW_PARTITION = "moss-window";
