// A `network:` entry that takes a label of its host from a setting (`network:${setting:resource}.services.ai.azure.com`), for MOSS's own
// model plugins: the person types that label in the provider's settings, and the entry then names that one host. Read at each call, so
// another value counts from the next request and the old host no longer does. An empty value, or one that can't be a label (the rule
// `tenantProfile` has), names none. Another plugin's entry of this kind is never filled: its OK named no host.
import type { PluginRecord } from "../../contracts/plugin-registry";
import { bundledModelProviderOf } from "./keychain-tokens";
import { hostLabel } from "./tenant";

const FIELD = /\$\{setting:([^}]+)\}/g;

export interface HostsOfSettings {
  /** The record, its entries filled; those that can't be are left out. */
  record: PluginRecord;
  /** The setting an entry waits for, as its page names it. */
  missing?: string;
}

/** `record` as its settings make it. `values` is read only for a plugin that has such an entry. */
export function withSettingHosts(record: PluginRecord, values: (pluginId: string) => Record<string, unknown> | undefined): HostsOfSettings {
  if (!record.capabilities.some((c) => c.startsWith("network:") && c.includes("${setting:")) || bundledModelProviderOf(record) === undefined) return { record };
  const typed = values(record.id) ?? {};
  let missing: string | undefined;
  const fill = (capabilities: readonly string[]): string[] => capabilities.flatMap((c) => {
    if (!c.startsWith("network:")) return [c];
    let whole = true;
    const filled = c.replace(FIELD, (_all, key: string) => {
      const label = hostLabel(typed[key]);
      if (label !== undefined) return label;
      whole = false;
      const title = record.manifest?.settings?.[key]?.title;
      missing ??= (typeof title === "object" ? title.en : title) ?? key;
      return "";
    });
    return whole ? [filled] : [];
  });
  const filled = { ...record, capabilities: fill(record.capabilities), granted: fill(record.granted) };
  return { record: filled, ...(missing !== undefined ? { missing } : {}) };
}
