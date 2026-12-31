// From where a plugin's MCP server is used while a session is attached to another environment: the one rule, for a plugin, a connector
// the person added and MOSS's own alike.
//
// * `attached` (the default): the copy on the environment in use. Each environment runs its own; one that has none is said, with where to
//   attach first (`tree/route.ts` `pluginPlace`).
// * `home`: always the copy on the environment the session or bot lives on, also while it is attached elsewhere. For a tool that holds an
//   identity or a memory: on another environment it would be another one. Another environment's copy is never offered, listed or called
//   (`mcp-listing.ts`, `McpRouter.serveHere`), so a session whose home doesn't have the plugin doesn't have its tools.
//
// Who says it, the first that does: the person (`plugin.setPlace`, for the plugin or the one it is part of), the server's own `place`, its
// plugin's, the plugin's it is part of, then what is known of the program it runs (`KNOWN_HOME`).
import { topPluginIdOf, type PluginPlace } from "@waifucave/moss-protocol";
import type { PluginRecord, PluginRegistry } from "../contracts/plugin-registry";

/** Local servers people add themselves whose maker's own page says they keep one identity or one memory on the computer they run on, so a
 *  second computer's copy is another one. Kept short: what isn't here the person sets in the connector's settings, and a plugin says itself.
 *  `docs` is the page that was read, `read` the day. Matched by the package the command runs, or by the name of the folder a program is
 *  started from where its maker has people clone it. No plugin is named here: a plugin says it in its manifest. */
export const KNOWN_HOME: readonly { kind: "memory" | "chat" | "agents"; packages?: readonly string[]; folders?: readonly string[]; docs: string; read: string }[] = [
  // One knowledge graph in one file beside it.
  { kind: "memory", packages: ["@modelcontextprotocol/server-memory"], docs: "https://www.npmjs.com/package/@modelcontextprotocol/server-memory", read: "2026-12-31" },
  // One folder of notes, `~/basic-memory`.
  { kind: "memory", packages: ["basic-memory"], docs: "https://docs.basicmemory.com/integrations/claude-desktop", read: "2026-12-31" },
  // Signed in by a code scanned on that computer; the messages stand in a database beside it.
  { kind: "chat", folders: ["whatsapp-mcp-server", "whatsapp-mcp"], docs: "https://github.com/lharries/whatsapp-mcp", read: "2026-12-31" },
  // A session of the person's own Telegram account, made and kept there.
  { kind: "chat", folders: ["telegram-mcp"], docs: "https://github.com/chigwell/telegram-mcp", read: "2026-12-31" },
  // Messages between coding agents on one computer, by a program that runs there.
  { kind: "agents", packages: ["claude-peers"], folders: ["claude-peers-mcp"], docs: "https://github.com/louislva/claude-peers-mcp", read: "2026-12-31" },
];

interface ServerEntry { type?: unknown; perComputer?: unknown; place?: unknown; command?: unknown; args?: unknown }

const isPlace = (v: unknown): v is PluginPlace => v === "attached" || v === "home";

/** A package as a command line names it, without its version: `@scope/name@1.2.0`, `name==1.2`, `name[extra]`. */
const bare = (word: string): string => word.replace(/(?<=.)@[^/@]*$/, "").replace(/(?:\[[^\]]*\])?(?:[=~<>!]=?.*)?$/, "");

/** What is known of the program a `stdio` server runs (`KNOWN_HOME`). */
export function knownPlace(entry: ServerEntry): PluginPlace | undefined {
  if (entry.type !== "stdio" || typeof entry.command !== "string") return undefined;
  const words = [entry.command, ...(Array.isArray(entry.args) ? entry.args : [])].filter((w): w is string => typeof w === "string" && w.length <= 4096);
  // (An installed command by its path: `/usr/local/bin/basic-memory`.)
  const packages = new Set([...words.map(bare), entry.command.split(/[\\/]/).pop()!.replace(/\.(?:exe|cmd)$/i, "")]), folders = new Set(words.filter((w) => /[\\/]/.test(w)).flatMap((w) => w.split(/[\\/]+/)));
  return KNOWN_HOME.some((k) => k.packages?.some((p) => packages.has(p)) === true || k.folders?.some((f) => folders.has(f)) === true) ? "home" : undefined;
}

type Registry = Pick<PluginRegistry, "get">;
const manifestPlace = (r: PluginRecord | undefined): PluginPlace | undefined => {
  const v = (r?.manifest as { place?: unknown } | undefined)?.place;
  return isPlace(v) ? v : undefined;
};

/** From where `pluginId`'s server `entry` is used, in effect now. */
export function placeOf(registry: Registry, pluginId: string, entry: ServerEntry): PluginPlace {
  const own = registry.get(pluginId), topId = topPluginIdOf(pluginId), top = topId === pluginId ? undefined : registry.get(topId);
  return own?.placeChoice ?? top?.placeChoice ?? (isPlace(entry.place) ? entry.place : undefined) ?? manifestPlace(own) ?? manifestPlace(top) ?? knownPlace(entry) ?? "attached";
}

/** A server that runs on the person's devices, one copy on each: a `stdio` one, or a `host` one marked `perComputer`. */
export const runsOnDevice = (entry: ServerEntry): boolean => entry.type === "stdio" || entry.perComputer === true;

/** What a plugin's page shows and changes: from where its servers are used, its parts' included. `home` where all of them say so.
 *  Undefined for a plugin with no server on a device: there is nothing to choose. */
export function placeShown(registry: Registry, r: PluginRecord): PluginPlace | undefined {
  const places = [r, ...r.children.map((id) => registry.get(id)).filter((c): c is PluginRecord => c !== undefined)].flatMap((x) =>
    Object.values((x.manifest as { contributes?: { mcpServers?: Record<string, ServerEntry> } } | undefined)?.contributes?.mcpServers ?? {})
      .filter(runsOnDevice).map((entry) => placeOf(registry, x.id, entry)));
  return places.length === 0 ? undefined : places.every((p) => p === "home") ? "home" : "attached";
}
