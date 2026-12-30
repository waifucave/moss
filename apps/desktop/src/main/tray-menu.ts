// The tray's menu, as data (tray.ts shows it). Pure, so the tests read it. Its words are the core's own strings
// (`moss.core.tray.…`), in the app's language.
import type { MenuItemConstructorOptions } from "electron";
import { translate, type StringTable } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { CORE_STRINGS_EN } from "./ui/core-strings";
import type { PairState } from "./pair/pair";
import { workLine, type AtWorkRow } from "../../../../packages/app-release/src/menu-work";

export interface TrayActions {
  open(): void;
  quit(): void;
  restart(safeMode: boolean): void;
  /** The core's plugin manager (§5.8: reachable from the tray in safe mode). */
  managePlugins(): void;
  /** A plugin's tray line (`app.tray`): hides the surface it names when it shows, shows it when it is put away; or runs its command. */
  line?(ref: string): void;
  /** Turns the four-finger tap (which hides and shows the surfaces that ask for it) on or off. */
  toggleFourFingerTap?(): void;
  /** Turns the app's one mute over all plugin sound on or off. */
  toggleSoundMute?(): void;
  /** Stops one that uses this computer now. */
  stopWork?(session: string): void;
}

export interface TrayLine {
  ref: string;
  title: string;
  hidden?: boolean;
}

/** The plugins' lines that have something to do: one that puts a window away or calls it back is there only while that window is open. */
export const linesHere = <T extends { surface?: string }>(entries: readonly T[], open: { has(ref: string): boolean }): T[] => entries.filter((t) => t.surface === undefined || open.has(t.surface));

export interface TrayState {
  safeMode: boolean;
  /** The lines plugins add (`app.tray` entries): `hidden` says whether the surface a toggle names is put away (its line then says
   *  Show); a line with no `hidden` runs a command. */
  lines?: readonly TrayLine[];
  /** Whether the four-finger tap is on; left out where this Mac has no add-on for it (the menu then has no item). */
  fourFingerTap?: boolean;
  /** Whether all plugin sound is muted (the menu's checkbox); left out, the menu has no such item. */
  soundMuted?: boolean;
  /** The titles of the surfaces the tap hides and shows; none, and the menu has no tap item. */
  tapTitles?: readonly string[];
  /** Who uses this computer now: one line each on top, with its Stop. */
  atWork?: readonly AtWorkRow[];
  /** One line about the pair, when the daemon isn't connected ("Reconnecting…"). */
  status?: string;
  /** The core's strings in the app's language (English until the runtime has them). */
  strings?: StringTable;
}

const ENGLISH: StringTable = { lang: "en", strings: CORE_STRINGS_EN };

/** Both menus' lines about who uses this computer. */
export function workItems(rows: readonly AtWorkRow[] | undefined, stop: ((session: string) => void) | undefined, t: (key: string, vars?: Record<string, string>) => string): MenuItemConstructorOptions[] {
  if (rows === undefined || rows.length === 0) return [];
  const line = (r: AtWorkRow) => workLine(r, (key, vars) => t(`work.${key}`, vars));
  return [
    ...rows.map((r): MenuItemConstructorOptions => (r.unreached === true || stop === undefined ? { label: line(r), enabled: false } : { label: line(r), submenu: [{ label: t("work.stop"), click: () => stop(r.session) }] })),
    { type: "separator" },
  ];
}

export function trayMenu(state: TrayState, actions: TrayActions, strings: StringTable = state.strings ?? ENGLISH): MenuItemConstructorOptions[] {
  const t = (key: string, vars?: Record<string, string>) => translate(strings, `moss.core.${key}`, vars);
  return [
    ...(state.status !== undefined ? [{ label: state.status, enabled: false }, { type: "separator" as const }] : []),
    ...workItems(state.atWork, actions.stopWork?.bind(actions), t),
    { label: t("tray.open"), click: () => actions.open() },
    ...(actions.line !== undefined ? (state.lines ?? []).map((l) => ({ label: l.hidden === undefined ? l.title : t(l.hidden ? "tray.show-item" : "tray.hide-item", { title: l.title }), click: () => actions.line?.(l.ref) })) : []),
    ...(state.fourFingerTap !== undefined && (state.tapTitles?.length ?? 0) > 0 && actions.toggleFourFingerTap !== undefined ? [{ label: t("tray.four-finger-tap", { titles: state.tapTitles!.join(", ") }), type: "checkbox" as const, checked: state.fourFingerTap, click: () => actions.toggleFourFingerTap?.() }] : []),
    ...(state.soundMuted !== undefined && actions.toggleSoundMute !== undefined ? [{ label: t("tray.mute-sound"), type: "checkbox" as const, checked: state.soundMuted, click: () => actions.toggleSoundMute?.() }] : []),
    ...(state.safeMode ? [{ label: t("tray.manage-plugins"), click: () => actions.managePlugins() }] : []),
    state.safeMode
      ? { label: t("tray.restart-normally"), click: () => actions.restart(false) }
      : { label: t("tray.safe-mode"), click: () => actions.restart(true) },
    { type: "separator" },
    { label: t("tray.quit"), click: () => actions.quit() },
  ];
}

/** The tray's line about the pair. A dial that fails while the app is still trying (a first hello that times out on a busy
 *  computer, say) says "Starting MOSS…", as the window does; only once the pair is `stuck` (no daemon for a long time, when the
 *  window says MOSS can't start) does it say MOSS Code isn't running. */
export function pairStatusLine(s: PairState, stuck: boolean, strings: StringTable = ENGLISH): string | undefined {
  const t = (key: string) => translate(strings, `moss.core.tray.${key}`);
  switch (s.kind) {
    case "behind": return t("updating");
    case "ahead": return t("waiting");
    case "reconnecting": return t("reconnecting");
    case "unavailable": return t(stuck ? "stopped" : "starting");
    case "starting-daemon": return t("starting");
    case "unverified": return t("unverified");
    default: return undefined;
  }
}
