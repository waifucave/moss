// Settings' Tools tab: what the user says about each tool a plugin gives bots, always allow, ask or always block, for every
// bot on this computer. It is one store with the connector permissions (`agent/mcp/connector-permissions.ts`): a plugin's
// server is keyed in a tool's name exactly as a connector is (`mcp__<server>__<tool>`), so `settings.mcp.toolPermissions` is
// read live by the same floor (the PreToolUse hook and the approval bridge), with no restart, and `ask` of a plugin's own tool is the
// ABSENCE of a stored value, what happens without one (the approval level decides; a read-only tool may run with no card).
// A CONNECTOR's tools have a rule of their own (`connector-tools.ts`): with nothing stored one that only reads is Always allow and any
// other Ask; the person's Ask is stored (`"ask"`, which every MOSS reads as Ask); and Ask is a card at every level below fully automatic.
// The card's own "Always allow" (one bot, on the computers it was given on) stays in the broker's saved rules and is
// shown on the tool's row, where the user takes it back; nothing else is invented.
//
//   * Only the user sets or takes back a value (`userOnly`; the app's own Settings part, through a gesture). A plugin's
//     layer, its host half, a bot or an agent is refused (`requireUser`).
//   * A row's "all tools" writes each tool the plugin lists NOW (never `"*"`), and remembers that list in
//     `settings.mcp.toolsSeen`: a tool that appears later starts by the rule and is marked new, never inheriting the row's value. For a
//     connector nobody set anything on, what it listed first here is kept in `settings.mcp.toolsListed` (this environment's own, never
//     synced), so a tool it adds is marked new there too; that first listing marks none (`noteFirstListing`).
//   * A stored value (and the "seen" mark) for a tool its plugin stops listing is dropped when the listing drops it
//     (`pruneDroppedTools`), so the tool, listed again, starts at Ask and is new; a plugin's whole server goes when the plugin
//     is uninstalled (`dropPluginServers`; a stop or a switch-off keeps the user's choices).
//   * The Always allow / Always block a tool takes is a per-tool value only: a tool literally named `*` is refused.
//   * The same rows carry the tool setting (spec §6.7, lane TS): `availability` (off, on demand, always on) and `declared`
//     (what the plugin's manifest says, which is the default). It is a different thing from the permission: availability
//     decides whether a model is OFFERED the tool at all, the permission decides whether a CALL raises a card or is refused.
//     "Off" hides the tool and refuses its calls ("the user turned it off in Settings"); "Always block" leaves it offered and
//     refuses with a card-less "the user blocked it". The store and the one reader are `approvals/tool-settings.ts`.
import { PLUGINS_METHODS, type ToolAvailability } from "@waifucave/moss-protocol";
import { handler, requireUser, type MethodHandler } from "../rpc/handler";
import { connectorPermissionTable, type Settings } from "../settings";
import { setConnectorToolPermission } from "../settings";
import { connectorDenialMessage, connectorFactsFor, type ConnectorPermission, type ConnectorPermissionSource } from "../agent/mcp/connector-permissions";
import { OTHER_TOOL_KEY } from "./bot-check";
import { ruleKeyHash } from "./strings";
import { clearToolAvailability, toolOffMessage, type EngineToolSettings } from "./tool-settings";
import { permissionOf, serverHeading } from "./connector-tools";

export interface ToolPermissionDeps {
  /** Every server listed here with its tools (`PluginMcp.toolListing`). */
  /** `unmarked`: a connector that says of none of its tools whether it only reads. */
  listing(): { server: string; plugin: string; name: string; connector?: boolean; unmarked?: boolean; tools: { name: string; title?: string; declared?: "preload" | "on-demand"; readOnly?: boolean }[] }[];
  /** The connectors here that list no tools yet, for their own pages. */
  unconnected?(): { pluginId: string; name: string }[];
  /** A plugin's own name, for its heading. */
  pluginName(pluginId: string): string | undefined;
  loadSettings(): Settings;
  /** Saves the settings and tells the live table (the connector source's `noteWritten`). */
  saveSettings(next: Settings): void;
  savedFor(keyHash: string): { bot?: string; computers: string[] }[];
  /** No bot: the rule of the person's own coding sessions. */
  forgetSaved(keyHash: string, bot: string | undefined): number;
  /** The tool setting's store: the rows' `availability` and `declared`, and every write (`tool.setAvailability`, `tool.setPermission`). */
  toolSettings: EngineToolSettings;
}

/** The name a bot calls a plugin's tool by. */
export const pluginToolName = (server: string, tool: string): string => `mcp__${server}__${tool}`;

/** What a server listed when the person last set a value of it, else (a connector's) what it listed first here. */
const seenOf = (settings: Settings, server: string): readonly string[] | undefined => {
  const mcp = settings.mcp as { toolsSeen?: Record<string, unknown>; toolsListed?: Record<string, unknown> } | undefined;
  return [mcp?.toolsSeen?.[server], mcp?.toolsListed?.[server]].find((seen): seen is string[] => Array.isArray(seen) && seen.every((n) => typeof n === "string"));
};

/** What the check applies: `ask` is a connector's only, a card at every level below fully automatic (`readOnly`: it changes nothing, so it can
 *  be asked at read only too). */
export type ToolSettingAnswer = { setting: "allow" } | { setting: "ask"; readOnly: boolean } | { setting: "deny"; message: string };

/** What a bot's approval check applies for one call: only a value set on this very tool (never a server-wide `*` row, which is
 *  an older connector's all-actions value) and only for a server a plugin lists. Ask is `undefined`, but for a connector's tool, whose value
 *  (stored or its start value) is always said; a tool the connector doesn't list now counts as one that can change things.
 *
 *  A tool the user turned OFF (the tool setting, `off`) is refused first, before any permission, so a stored Always allow can
 *  not run it: this is what stops a call a running session makes by a name it cached before the setting changed. The message
 *  says "turned off", never "blocked": they are two different settings. */
export function toolSettingFor(source: ConnectorPermissionSource, listing: readonly { server: string; connector?: boolean; tools?: readonly { name: string; readOnly?: boolean }[] }[], tool: string, availability?: (server: string, tool: string) => ToolAvailability | undefined): ToolSettingAnswer | undefined {
  const connector = listing.find((l) => l.connector === true && tool.startsWith(pluginToolName(l.server, "")));
  if (connector !== undefined) {
    const name = tool.slice(pluginToolName(connector.server, "").length);
    if (availability?.(connector.server, name) === "off") return { setting: "deny", message: toolOffMessage(tool) };
    const readOnly = connector.tools?.find((t) => t.name === name)?.readOnly === true;
    const row = source.table()[connector.server] ?? {};
    const value = permissionOf(Object.hasOwn(row, name) ? row[name] : undefined, true, readOnly);
    if (value === "allow") return { setting: "allow" };
    return value === "ask" ? { setting: "ask", readOnly } : { setting: "deny", message: connectorDenialMessage(connector.server, name, { setting: "deny", policy: "ask" }) };
  }
  const facts = connectorFactsFor(source, tool);
  if (facts === undefined || !listing.some((l) => l.server === facts.server)) return undefined;
  if (availability?.(facts.server, facts.tool) === "off") return { setting: "deny", message: toolOffMessage(tool) };
  if (facts.settingSource !== "tool") return undefined;
  if (facts.setting === "allow") return { setting: "allow" };
  return facts.setting === "deny" ? { setting: "deny", message: connectorDenialMessage(facts.server, facts.tool, { setting: "deny", policy: "ask" }) } : undefined;
}

type McpExtra = { toolsSeen?: Record<string, string[]>; toolsListed?: Record<string, string[]>; toolsOwner?: Record<string, string> };

/** The settings with what each connector lists the first time recorded, or `undefined` when there is nothing new to record: a connector that was
 *  connected before MOSS kept this included, so no tool is marked new by it. The owner stands beside it, so it goes with the plugin. */
export function noteFirstListing(settings: Settings, listing: readonly { server: string; plugin?: string; connector?: boolean; tools: readonly { name: string }[] }[]): Settings | undefined {
  const mcp = settings.mcp as McpExtra | undefined;
  const first = listing.filter((l) => l.connector === true && l.plugin !== undefined && l.tools.length > 0 && !Array.isArray(mcp?.toolsListed?.[l.server]));
  if (first.length === 0) return undefined;
  const toolsListed = { ...(mcp?.toolsListed ?? {}) }, toolsOwner = { ...(mcp?.toolsOwner ?? {}) };
  for (const l of first) { toolsListed[l.server] = l.tools.map((t) => t.name); toolsOwner[l.server] = l.plugin!; }
  return { ...settings, mcp: { ...(settings.mcp ?? {}), toolsListed, toolsOwner } } as Settings;
}

/** The settings with every stored value and "seen" mark for a tool its server's listing no longer names removed, or
 *  `undefined` when nothing changed. A server with no listed tools (stopped, switched off, not up yet) is left alone,
 *  and a server-wide `*` row (a connector's, not this tab's) is never touched. */
export function pruneDroppedTools(settings: Settings, listing: readonly { server: string; tools: readonly { name: string }[] }[]): Settings | undefined {
  let next = settings;
  let changed = false;
  for (const l of listing) {
    if (l.tools.length === 0) continue;
    const names = new Set(l.tools.map((t) => t.name));
    for (const tool of Object.keys(connectorPermissionTable(next)[l.server] ?? {})) {
      if (tool === "*" || names.has(tool)) continue;
      next = setConnectorToolPermission(next, l.server, tool, undefined);
      changed = true;
    }
    const mcp = next.mcp as McpExtra | undefined;
    const seen = mcp?.toolsSeen?.[l.server];
    if (seen !== undefined && seen.some((n) => !names.has(n))) {
      next = { ...next, mcp: { ...(next.mcp ?? {}), toolsSeen: { ...mcp!.toolsSeen, [l.server]: seen.filter((n) => names.has(n)) } } } as Settings;
      changed = true;
    }
    const first = (next.mcp as McpExtra | undefined)?.toolsListed?.[l.server];
    if (Array.isArray(first) && first.some((n) => !names.has(n))) {
      next = { ...next, mcp: { ...(next.mcp ?? {}), toolsListed: { ...(next.mcp as McpExtra).toolsListed, [l.server]: first.filter((n) => names.has(n)) } } } as Settings;
      changed = true;
    }
    // A stored availability for a tool the plugin no longer lists goes the same way (a value the plugin's update left
    // behind never returns when a tool of that name comes back).
    const cleared = clearToolAvailability(next, l.server, (tool) => !names.has(tool));
    if (cleared !== undefined) { next = cleared; changed = true; }
  }
  return changed ? next : undefined;
}

/** The Browser tool's permission, carried onto OpenSky's js tool (the owner's one-browser ruling: the
 *  Browser tool is gone, its choices keep their meaning now shown under OpenSky). Only a stored
 *  allow/block moves, and only where OpenSky's js has none of its own; the old rows stay (the attach
 *  gate still reads the old availability directly, and pruning never walks an unlisted server). */
export function migrateBrowserPermission(settings: Settings): Settings | undefined {
  const table = connectorPermissionTable(settings);
  const legacy = table["browser"]?.["Browser"];
  if (legacy !== "allow" && legacy !== "deny") return undefined;
  if (table["opensky"]?.["js"] !== undefined) return undefined;
  return setConnectorToolPermission(settings, "opensky", "js", legacy);
}

/** The settings with everything this tab holds for the servers `pluginId` gave removed (its uninstall), or `undefined`. */
export function dropPluginServers(settings: Settings, pluginId: string): Settings | undefined {
  const mcp = settings.mcp as McpExtra | undefined;
  const servers = Object.entries(mcp?.toolsOwner ?? {}).filter(([, owner]) => owner === pluginId).map(([server]) => server);
  if (servers.length === 0) return undefined;
  let next = settings;
  for (const server of servers) next = clearToolAvailability(next, server, () => true) ?? next;
  for (const server of servers) for (const tool of Object.keys(connectorPermissionTable(next)[server] ?? {})) next = setConnectorToolPermission(next, server, tool, undefined);
  const seen = { ...(((next.mcp as McpExtra | undefined)?.toolsSeen) ?? {}) };
  const owner = { ...(((next.mcp as McpExtra | undefined)?.toolsOwner) ?? {}) };
  const first = { ...(((next.mcp as McpExtra | undefined)?.toolsListed) ?? {}) };
  const listed = Object.keys(first).length > 0;
  for (const server of servers) { delete seen[server]; delete owner[server]; delete first[server]; }
  return { ...next, mcp: { ...(next.mcp ?? {}), toolsSeen: seen, toolsOwner: owner, ...(listed ? { toolsListed: first } : {}) } } as Settings;
}

export function toolPermissionMethods(deps: ToolPermissionDeps): Record<string, MethodHandler> {
  const M = PLUGINS_METHODS;
  return {
    [M.toolPermissions.name]: handler(M.toolPermissions, async (_p, ctx) => {
      requireUser(ctx, "read the tool permissions");
      const settings = deps.loadSettings();
      const table = connectorPermissionTable(settings);
      const listing = deps.listing().filter((l) => l.tools.length > 0);
      const plugins = listing
        .map((l) => {
          const row = table[l.server] ?? {};
          const seen = seenOf(settings, l.server);
          return {
            pluginId: l.plugin,
            // A plugin with several services (Google's three) heads each with the service's own name.
            name: listing.some((o) => o !== l && o.plugin === l.plugin) ? serverHeading(l.name) : deps.pluginName(l.plugin) ?? l.plugin,
            server: l.server,
            ...(l.connector === true ? { connector: true as const, ...(l.unmarked === true ? { unmarked: true as const } : {}) } : {}),
            tools: l.tools.map((t) => {
              const stored: ConnectorPermission | undefined = row[t.name];
              return {
                name: t.name,
                ...(t.title === undefined ? {} : { title: t.title }),
                permission: permissionOf(stored, l.connector, t.readOnly),
                readOnly: t.readOnly === true,
                declared: t.declared ?? "on-demand",
                availability: deps.toolSettings.effective(l.server, t.name, t.declared ?? "on-demand"),
                ...(seen !== undefined && !seen.includes(t.name) ? { isNew: true as const } : {}),
                cardRules: deps.savedFor(ruleKeyHash(`${OTHER_TOOL_KEY}${pluginToolName(l.server, t.name)}`)).map((r) => ({ ...(r.bot === undefined ? {} : { bot: r.bot }), computers: r.computers })),
              };
            }),
          };
        });
      return { plugins, unconnected: (deps.unconnected?.() ?? []).slice(0, 512) };
    }),

    [M.toolSetPermission.name]: handler(M.toolSetPermission, async (p, ctx) => {
      requireUser(ctx, "set a tool's permission");
      const listed = deps.listing().find((l) => l.server === p.server);
      if (listed === undefined) throw new Error("that plugin gives no tools here");
      const names = listed.tools.map((t) => t.name);
      if (p.tool === "*") throw new Error("a tool can't be named *");
      if (p.tool !== undefined && !names.includes(p.tool)) throw new Error("the plugin doesn't give that tool");
      if (p.tools !== undefined && p.tool !== undefined) throw new Error("name one tool or several, not both");
      if (p.tools?.some((t) => t === "*" || !names.includes(t))) throw new Error("the plugin doesn't give one of those tools");
      deps.toolSettings.setPermission(p.server, p.tools ?? p.tool, p.permission);
      return { ok: true as const };
    }),

    [M.toolSetAvailability.name]: handler(M.toolSetAvailability, async (p, ctx) => {
      // The user's own press only: a plugin's layer, a bot or an agent never sets what a model is offered, least of all
      // its own tool (`userOnly` also stops the call before it gets here).
      requireUser(ctx, "set a tool's availability");
      const listed = deps.listing().find((l) => l.server === p.server);
      if (listed === undefined) throw new Error("that plugin gives no tools here");
      if (p.tool === "*") throw new Error("a tool can't be named *");
      if (p.tool !== undefined && !listed.tools.some((t) => t.name === p.tool)) throw new Error("the plugin doesn't give that tool");
      deps.toolSettings.setAvailability(p.server, p.tool, p.availability);
      return { ok: true as const };
    }),

    [M.toolTakeBackRule.name]: handler(M.toolTakeBackRule, async (p, ctx) => {
      requireUser(ctx, "take back a saved Always allow");
      return { removed: deps.forgetSaved(ruleKeyHash(`${OTHER_TOOL_KEY}${pluginToolName(p.server, p.tool)}`), p.bot) };
    }),
  };
}
