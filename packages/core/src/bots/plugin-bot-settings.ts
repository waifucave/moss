// A plugin's bot-scoped settings for the records (§5.9 `Setting.scope: "bot"`; the controller's ruling "no voice in the
// bot record"): the store's port (`BotPluginSettingsPort`) over the plugin host's own settings, so a bot holds no
// plugin's data and nothing keeps a second copy. Declarations come from the registry's manifests, values from the
// plugin host's file (`settings/plugins/<id>.json`'s `bot` map), and a change goes through the plugin host's own
// `setByUser` (its checks, its events). General: any plugin's bot-scoped setting. Owner: lane BT.
import type { PluginSettingView, Text } from "@waifucave/moss-protocol";
import type { PluginRegistry } from "../contracts/plugin-registry";
import { perBot, portraitOf, type PluginSettings, type PluginSettingsBackend } from "../plugin-host/api/settings";
import type { BotPluginSettingsPort } from "./records";

type Scope = "account" | "device" | "bot";

/** A plugin's setting that is a bot's picture. */
export const isPortrait = (f: unknown): boolean => { const s = f as { scope?: unknown; about?: unknown; type?: unknown } | undefined; return s?.about === "portrait" && s.scope === "bot" && s.type === "string"; };

export interface PluginBotSettings extends BotPluginSettingsPort {
  /** One bot's values of every plugin's bot-scoped settings with their schema (`bot.pluginSettings`). */
  views(bot: string): Promise<{ pluginId: string; name: Text; settings: PluginSettingView[] }[]>;
}

export function pluginBotSettings(o: {
  registry: Pick<PluginRegistry, "list" | "get">;
  backend: Pick<PluginSettingsBackend, "read">;
  /** The plugin host's settings, once it is up. */
  settings: () => Pick<PluginSettings, "setByUser" | "views"> | undefined;
}): PluginBotSettings {
  const declared = () => o.registry.list().flatMap((r) => {
    const fields = Object.entries(r.manifest?.settings ?? {});
    if (fields.length === 0) return [];
    return [{ pluginId: r.id, settings: fields.map(([key, f]) => ({ key, scope: (perBot(f) ? "bot" : (f as { scope?: Scope }).scope ?? "account") as Scope, ...((f as { default?: unknown }).default === undefined ? {} : { default: (f as { default?: unknown }).default }) })) }];
  });
  return {
    declared,
    value(bot, pluginId, key) {
      const slot = o.backend.read(pluginId).bot[bot];
      return slot !== undefined && Object.hasOwn(slot, key) ? { set: true, value: slot[key] } : { set: false };
    },
    portrait(bot) {
      for (const r of o.registry.list()) {
        if (!r.enabled) continue;
        const fields = r.manifest?.settings ?? {};
        for (const [key, f] of Object.entries(fields)) {
          const of = f.dependsOn !== undefined ? fields[f.dependsOn] : undefined;
          if (!isPortrait(f) || of === undefined) continue;
          const slot = o.backend.read(r.id).bot[bot] ?? {}, kept = portraitOf(slot[key]), now = Object.hasOwn(slot, f.dependsOn!) ? slot[f.dependsOn!] : of.default;
          // Another character by now, or none: its picture is none of the bot's.
          if (kept !== undefined && now !== of.default && kept.of === String(now)) return kept.picture;
        }
      }
      return undefined;
    },
    async set(bot, pluginId, key, value) {
      const s = o.settings();
      if (s === undefined) throw new Error("the plugin host isn't up yet");
      await s.setByUser(pluginId, key, value, bot);
    },
    async views(bot) {
      const s = o.settings();
      if (s === undefined) return [];
      const out: { pluginId: string; name: Text; settings: PluginSettingView[] }[] = [];
      for (const d of declared()) {
        if (!d.settings.some((x) => x.scope === "bot")) continue;
        const views = (await s.views(d.pluginId, bot)).filter((v) => v.scope === "bot" && v.hidden !== true);
        out.push({ pluginId: d.pluginId, name: o.registry.get(d.pluginId)?.manifest?.name ?? d.pluginId, settings: views });
      }
      return out;
    },
  };
}
