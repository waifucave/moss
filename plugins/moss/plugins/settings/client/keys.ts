// The settings this part reads and writes through the plugin API, each one declared in this plugin's manifest
// (`settings` in moss.json): the daemon refuses a key a manifest doesn't declare. A test keeps the two together.
import type { SettingsValues } from "./types";

type Appearance = SettingsValues["appearance"];
type Notifications = SettingsValues["notifications"];

export const APPEARANCE_KEYS = ["textSize"] as const satisfies readonly (keyof Appearance)[];
export const NOTIFICATION_KEYS = ["needsYou", "agentDone", "routineFailed", "sounds"] as const satisfies readonly (keyof Notifications)[];

export const settingKey = (group: "appearance" | "notifications", field: string): string => `${group}.${field}`;

/** A secret's saved name as a row's own words ("google-maps-key" -> "Google maps key"): how a plugin
 *  with several sign-ins tells its rows apart. The name itself is the manifest's, never a key. */
export const secretName = (secret: string): string =>
  secret.replaceAll("-", " ").replace(/^./, (c) => c.toUpperCase());

/** This manifest retains hidden notification keys for upgrades from older desktops. */
export const OWN_SETTING_KEYS: readonly string[] = [
  ...APPEARANCE_KEYS.map((k) => settingKey("appearance", k)),
  ...NOTIFICATION_KEYS.map((k) => settingKey("notifications", k)),
];
