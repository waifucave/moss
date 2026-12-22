import { Level, levelAbove, type SettingValue, type SettingsEntry } from "@waifucave/moss-protocol";
type Params = Record<string, unknown>;
// The single change policy. 'owner' means the existing RPC owns both the card and the continuation.
export const changePolicy = {
  "computer.level": (e: Pick<SettingsEntry, "value">, v: SettingValue) => levelAbove(Level.parse(v), Level.parse(e.value)),
  "tools:": (e: Pick<SettingsEntry, "value">, v: SettingValue) => v === "allow" && e.value !== v,
  secret: (_e: Pick<SettingsEntry, "value">, v: SettingValue) => v === null,
  "tool.setPermission": (p: Params) => p.permission === "allow",
  "reads.remove": "ask",
  "secret.remove": "ask",
  "device.pair.begin": "owner",
  "device.revoke": "owner",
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
