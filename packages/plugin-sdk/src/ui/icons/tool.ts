import type { MossIconName } from "./art";
import names from "./tool-icons.json" with { type: "json" };

export type ToolIconName = keyof typeof names.calls | keyof typeof names.servers | "tools" | "plugin";

function lookup(groups: Partial<Record<MossIconName, string[]>>) {
  const table = new Map<string, ToolIconName>();
  for (const [icon, aliases] of Object.entries(groups)) {
    for (const alias of aliases) table.set(alias, icon as ToolIconName);
  }
  return table;
}
const servers = lookup(names.servers);
const calls = lookup(names.calls);
export const toolIconNames = [...new Set<ToolIconName>(["tools", "plugin", ...servers.values(), ...calls.values()])];
const key = (part = "") => part.toLowerCase().replace(/[-_ ]/g, "");

/** Only the tool's name participates. A server may call its own tool Read, so don't strip arbitrary namespaces. */
export function toolIcon(wire: string): ToolIconName {
  const parts = wire.toLowerCase().split("__");
  if (parts[0] === "mcp" || parts[0] === "plugin") parts.shift();
  if (names.local.includes(parts[0] ?? "")) parts.shift();
  const leaf = parts.pop() ?? "";
  const server = key(parts[0]);
  const family = servers.get(server);
  if (family) return family;
  if (server && !names.passthrough.includes(server)) return "plugin";
  // A coding agent may supply a display name like "Read notes.md" instead of the bare tool.
  return calls.get(key(leaf)) ?? calls.get(key(leaf.split(" ", 1)[0])) ?? (server ? "plugin" : "tools");
}
