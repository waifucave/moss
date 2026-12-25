// What a tool of a CONNECTOR may do before the person said anything, and which servers are connectors (the owner, 2026-12-25): one that only
// reads starts at Always allow, one that can change things at Ask, and Ask is a card at every level below fully automatic, with no reviewer.
// A plugin's own tools (an editor's, OpenSky's, Preview's) keep what they had: Ask there is what the approval level decides.
//
// Both answers are worked out at each read and never written: the start value follows the server's own mark (`readOnlyHint: true`), so a tool
// whose mark goes is asked about again by itself. What the person set is stored, their Ask of a connector's tool too, and stands over the mark.
import type { PluginRecord } from "../contracts/plugin-registry";
import type { ToolPermission } from "../contracts/tool-settings";
import { macPart } from "../registry/connector-list";

/** Whether a plugin's server is a connector: a service on the web (whoever made the plugin, MOSS's own for Google or Slack too), a server the
 *  person brought themselves (a pasted config, an address, another program's plugin), or one of their own apps on a Mac, which the list of
 *  connectors offers beside them. Every other server is a program of its plugin's own. */
export function isConnectorServer(record: Pick<PluginRecord, "id" | "provenance"> | undefined, entry: unknown): boolean {
  if (record === undefined) return false;
  return (entry as { type?: unknown } | undefined)?.type === "http" || record.provenance?.wrapped !== undefined || macPart(record.id) !== undefined;
}

/** What a tool's value depends on beside what is stored. */
export interface MarkedTool { name: string; readOnly?: boolean }

export const startPermission = (connector: boolean | undefined, readOnly: boolean | undefined): ToolPermission => (connector === true && readOnly === true ? "allow" : "ask");

/** The value that holds for a tool: the person's, else its start value. */
export const permissionOf = (stored: ToolPermission | undefined, connector: boolean | undefined, readOnly: boolean | undefined): ToolPermission => stored ?? startPermission(connector, readOnly);

/** A server's own name as a heading, for a plugin that has several ("google-calendar" reads "Google Calendar"). */
export const serverHeading = (name: string): string => name.split(/[-_\s]+/).filter((w) => w !== "").map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");

/** The connectors among `records` with a server that lists no tools here (off, not signed in, not reached yet). */
export function connectorsWithoutTools(records: readonly Pick<PluginRecord, "id" | "name" | "manifest" | "provenance">[], listed: readonly { plugin: string; name: string; tools: readonly unknown[] }[]): { pluginId: string; name: string }[] {
  return records.flatMap((r) => {
    const servers = Object.entries((r.manifest?.contributes as { mcpServers?: Record<string, unknown> } | undefined)?.mcpServers ?? {}).filter(([, entry]) => isConnectorServer(r, entry));
    const without = servers.filter(([name]) => !listed.some((l) => l.plugin === r.id && l.name === name && l.tools.length > 0));
    const said = typeof r.name === "string" ? r.name : r.name?.en ?? r.id;
    return without.map(([name]) => ({ pluginId: r.id, name: servers.length > 1 ? serverHeading(name) : said }));
  });
}
