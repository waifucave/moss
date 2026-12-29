import { Level, levelAbove, type SettingValue, type SettingsEntry } from "@waifucave/moss-protocol";
/** Settings a bot changes only in a turn the person's own message started, because they asked: never from a routine, an agent's report
 *  or a message of anyone else's. */
export const PERSONS_TURN_ONLY: ReadonlySet<string> = new Set(["bots.agentsPerBot", "bots.helperLimit"]);
// The single change policy. 'owner' means the existing RPC owns both the card and the continuation.
export const changePolicy = {
  "computer.level": (e: Pick<SettingsEntry, "value">, v: SettingValue) => levelAbove(Level.parse(v), Level.parse(e.value)),
  /** What a tool may do is changed by an agent only with the person's yes, Ask and Always block too (the owner, 2026-12-25). */
  "tools:": (e: Pick<SettingsEntry, "value">, v: SettingValue) => e.value !== v,
  /** An app allowed for good, the person's browser connected (`opensky:connect`), and apps seen behind the lock (`opensky:locked`): each is the person's own yes. */
  "opensky:": (e: Pick<SettingsEntry, "value">, v: SettingValue) => (v === "always" || v === true) && e.value !== v,
  secret: (_e: Pick<SettingsEntry, "value">, v: SettingValue) => v === null,
  "tool.setPermission": "ask",
  "reads.remove": "ask",
  "secret.remove": "ask",
  "device.pair.begin": "owner",
  "device.revoke": "owner",
  "device.leave": "owner",
  "device.addBack": "owner",
  "plugin.auth.signOut": "owner", // Removes the stored provider key or sign-in credential.
  "plugin.remove": "owner",
  "plugin.update": "owner",
  "plugin.confirmAdult": "owner",
  "plugin.index.remove": "owner",
  "plugin.dev.renew": "owner",
  "account.delete": "owner",
  "bot.delete": "owner",
  "session.delete": "owner",
  "home.erase": "owner",
} as const;

/** Only a routine this bot created belongs to it. Older autonomous routines have the
 *  byItself marker. An edit, or starting the current turn, says nothing about authorship. */
export function needsDeletionCard(level: Level | undefined, caller?: string, owner?: string, file?: { madeBy?: string; byItself?: boolean }): boolean {
  return level !== "automatic" && !botMadeRoutine(caller, owner, file);
}

export function botMadeRoutine(caller?: string, owner?: string, file?: { madeBy?: string; byItself?: boolean }): boolean {
  return caller !== undefined && caller === owner && (file?.madeBy === caller || (file?.madeBy === undefined && file?.byItself === true));
}
