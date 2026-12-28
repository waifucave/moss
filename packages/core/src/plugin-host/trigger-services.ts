// The triggers for the person's form (`routine.starts`): what the plugins that are on add, and what a service adds that the person can connect here and hasn't
// yet. That is known without asking anybody: from the plugins' own records, and from which servers wait for the person's sign-in.
import type { PluginRecord, PluginRegistry } from "../contracts/plugin-registry";
import { partList, setUpList } from "../registry/connector-list";

export interface TriggerEntry { type: string; title: unknown; fields?: Record<string, unknown> }
export interface TriggerToStart extends TriggerEntry { /** Its service has to be connected first; `card`: by its card, as one of the Mac's own apps is. */ connect?: { plugin: string; name: string; card?: true } }

/** The core's own two, whose plugins only name them. */
const OWN: ReadonlySet<string> = new Set(["schedule", "webhook"]);
const nameOf = (r: Pick<PluginRecord, "id" | "name">): string => (typeof r.name === "string" ? r.name : r.name?.en ?? r.id);

/** The servers a trigger needs a sign-in at: the one that is named as the trigger is (Gmail's, of Google's three), else all of its plugin's. */
function serversOf(r: PluginRecord | undefined, type: string): string[] {
  const all = Object.entries((r?.manifest?.contributes as { mcpServers?: Record<string, { type?: unknown }> } | undefined)?.mcpServers ?? {}).filter(([, s]) => s.type === "http").map(([name]) => name);
  return all.includes(type) ? [type] : all;
}

/** `waits`: whether a plugin's server waits for the person's sign-in now. */
export function triggersToStart(registry: Pick<PluginRegistry, "list" | "get" | "entries">, waits: (plugin: string, server: string) => boolean, os: string = process.platform): TriggerToStart[] {
  const on = registry.entries("triggers").filter((c) => c.state === "active").map((c) => ({ plugin: c.pluginId, entry: c.value as TriggerEntry })).filter(({ entry }) => !OWN.has(entry.type));
  const out: TriggerToStart[] = on.map(({ plugin, entry }) => {
    const r = registry.get(plugin), servers = serversOf(r, entry.type);
    return servers.length > 0 && servers.every((s) => waits(plugin, s)) ? { ...entry, connect: { plugin, name: r === undefined ? plugin : nameOf(r) } } : entry;
  });
  const plugins = registry.list();
  for (const { plugin, name, on: isOn, setUp } of [...setUpList(plugins), ...partList(plugins, os)]) {
    const r = plugins.find((p) => p.id === plugin);
    if (isOn || r?.state !== "off") continue;
    for (const entry of (r.manifest?.contributes?.triggers ?? []) as TriggerEntry[]) if (!OWN.has(entry.type) && !out.some((t) => t.type === entry.type)) out.push({ ...entry, connect: { plugin, name, ...(setUp === true ? {} : { card: true as const }) } });
  }
  return out;
}
