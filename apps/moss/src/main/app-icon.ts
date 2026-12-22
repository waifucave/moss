// MOSS's app icon family (assets/brand/moss/family, drawn by scripts/make-app-icons.py): six gold balls.
// The choice is one ordinary setting kept by main in the app's userData (`app-icon.json`): "auto" (the
// default on legacy systems) changes the running icon at launch and every few hours, never the same twice in
// a row; a number stays on that one. Pure, so the tests drive the picking rule and the setting without Electron.
import { join } from "node:path";

/** The six faces, numbered as in assets/brand/moss/family (1 is the installed bundle's icon). */
export const APP_ICON_COUNT = 6;

/** How often the automatic icon changes while MOSS runs: every few hours, never more often than hourly. */
export const APP_ICON_ROTATE_MS = 3 * 60 * 60 * 1000;

export type AppIconChoice = "auto" | "1" | "2" | "3" | "4" | "5" | "6";

export const APP_ICON_CHOICES: readonly AppIconChoice[] = ["auto", "1", "2", "3", "4", "5", "6"];

/** The setting as stored: anything unreadable or absent is the automatic change. */
export function parseAppIconChoice(value: unknown): AppIconChoice {
  if (typeof value === "string" && (APP_ICON_CHOICES as readonly string[]).includes(value)) return value as AppIconChoice;
  return "auto";
}

/** The setting file's text (`app-icon.json` in userData), read back by `parseAppIconChoice`. */
export function parseAppIconSetting(text: string | undefined): AppIconChoice {
  if (text === undefined) return "auto";
  try {
    return parseAppIconChoice((JSON.parse(text) as { appIcon?: unknown }).appIcon);
  } catch {
    return "auto";
  }
}

export function serializeAppIconSetting(choice: AppIconChoice): string {
  return `${JSON.stringify({ appIcon: choice }, null, 2)}\n`;
}

/** The next face for the automatic change: one of the six, never the one already showing. */
export function nextAppIcon(current: number | undefined, random: () => number): number {
  const pool: number[] = [];
  for (let n = 1; n <= APP_ICON_COUNT; n++) if (n !== current) pool.push(n);
  const at = Math.min(pool.length - 1, Math.max(0, Math.floor(random() * pool.length)));
  return pool[at]!;
}

/** Which face shows: the chosen one, or (auto) the current pick, drawing one when there is none yet. */
export function shownAppIcon(choice: AppIconChoice, current: number | undefined, random: () => number): number {
  return choice === "auto" ? (current ?? nextAppIcon(undefined, random)) : Number(choice);
}

/** A face's runtime file: white eyes in the light appearance, ink eyes in the dark one. */
export function appIconFile(icon: number, dark: boolean): string {
  return `icon-${icon}-${dark ? "dark" : "light"}.png`;
}

/** Where the shipped faces live beside the built main process, then in the source tree's build folder (dev runs). */
export function appIconDirs(appPath: string): string[] {
  return [join(appPath, "out", "main", "app-icons"), join(appPath, "build", "family")];
}

/** On modern macOS an unmodified application icon can follow clear and tinted
 * styles too. A person who chose a face or rotation gets that live override. */
export function systemAppIcon(packaged: boolean, version: string, chosen: boolean): boolean {
  return packaged && !chosen && Number.parseInt(version, 10) >= 26;
}
