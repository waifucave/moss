import { Level, levelAbove, type SettingValue, type SettingsEntry } from "@waifucave/moss-protocol";
export const isProxy = (id: string): boolean => id === "browser.proxy" || id === "browser.proxyAddress";
/** A bot's "Local network" row, whichever bot. */
export const isBotLan = (id: string): boolean => /^bot:[^.]+\.lan$/.test(id);
/** Settings a bot changes only in a turn the person's own message started, because they asked: never from a routine, an agent's report
 *  or a message of anyone else's. */
export const PERSONS_TURN_ONLY: ReadonlySet<string> = new Set(["bots.agentsPerBot", "bots.helperLimit", "browser.proxy", "browser.proxyAddress"]);
// The single change policy. 'owner' means the existing RPC owns both the card and the continuation.
export const isReviewSetting = (id: string) => id === "model.reviewer" || id === "model.reviewer.effort" || id === "model.reviewer.way";

export const changePolicy = {
  "model.reviewer": () => true,
  "computer.level": (e: Pick<SettingsEntry, "value">, v: SettingValue) => levelAbove(Level.parse(v), Level.parse(e.value)),
  /** What a tool may do is changed by an agent only with the person's yes, Ask and Always block too (the owner, 2026-12-25). */
  "tools:": (e: Pick<SettingsEntry, "value">, v: SettingValue) => e.value !== v,
  /** An app allowed for good, the person's browser connected (`opensky:connect`), and apps seen behind the lock (`opensky:locked`): each is the person's own yes. */
  "opensky:": (e: Pick<SettingsEntry, "value">, v: SettingValue) => (v === "always" || v === true) && e.value !== v,
  /** A bot let onto the local network (`bot:<id>.lan`): the person's own yes. */
  "bot.lan": (e: Pick<SettingsEntry, "value">, v: SettingValue) => v === true && e.value !== v,
  /** The proxy every page of the built-in browser goes through, the person's own tabs too: their own yes for any but none. An address turns it on, so
   *  the one that is kept already asks as well. */
  "browser.proxy": (e: Pick<SettingsEntry, "value" | "id">, v: SettingValue) => (e.id === "browser.proxyAddress" ? typeof v === "string" && v.trim() !== "" : v !== "off" && e.value !== v),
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

/** Whether an agent's change of this row waits for the person's own yes, whichever tool makes it: asked where the agent runs, and refused without that
 *  yes on the environment it is changed on (`service.ts`). */
export const needsTheirYes = (e: Pick<SettingsEntry, "value" | "id">, v: SettingValue): boolean =>
  isProxy(e.id) ? changePolicy["browser.proxy"](e, v) : isBotLan(e.id) && changePolicy["bot.lan"](e, v);
