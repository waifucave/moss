// A connector with many tools, as `tool.permissions` answers for it: for the tests and pictures of its page (`ui/testing`), in both apps.
import type { GroupedTool, ToolPermission } from "./ToolGroups";

interface SampleTool extends Omit<GroupedTool, "cardRules"> { permission: ToolPermission; availability: "on-demand"; declared: "on-demand"; cardRules: { bot?: string; computers: string[] }[] }
export interface ConnectorAnswer {
  plugins: { pluginId: string; name: string; server: string; connector: true; unmarked?: true; tools: SampleTool[] }[];
  unconnected: { pluginId: string; name: string }[];
}

const READS = ["Search", "Fetch a page", "List pages", "Read comments", "List databases", "Read a database", "List people", "Read a person", "List teams", "List views", "Read page history"];
const CHANGES = ["Create a page", "Update a page", "Move a page", "Duplicate a page", "Delete a page", "Restore a page", "Create a database", "Update a database", "Add a row", "Update a row", "Comment on a page", "Resolve a comment", "Share a page", "Create a view"];
const name = (title: string) => title.toLowerCase().replace(/\b(a|on)\b/g, "").trim().replace(/\s+/g, "_");

/** `unmarked`: its server says of none of its tools whether it only reads, so all start at Ask in one group.
 *  `set`: the person has changed some: a reading tool asks, two are blocked, one is new, and a card kept an Always allow. */
export function connectorAnswer(o: { pluginId?: string; title?: string; server?: string; set?: boolean; unmarked?: boolean } = {}): ConnectorAnswer {
  const tool = (title: string, readOnly: boolean): SampleTool => ({
    name: name(title), title, readOnly, availability: "on-demand" as const, declared: "on-demand" as const,
    permission: o.set === true && title === "Read a person" ? "ask" as const : o.set === true && (title === "Delete a page" || title === "Share a page") ? "deny" as const : readOnly ? "allow" as const : "ask" as const,
    ...(o.set === true && title === "Create a view" ? { isNew: true } : {}),
    cardRules: o.set !== true ? [] : title === "Create a page" ? [{ bot: "juniper", computers: ["Studio"] }] : title === "Add a row" ? [{ computers: ["Studio"] }] : [],
  });
  return {
    plugins: [{ pluginId: o.pluginId ?? "mcp-notes", name: o.title ?? "Notes", server: o.server ?? "notes", connector: true, ...(o.unmarked === true ? { unmarked: true as const } : {}), tools: [...READS.map((t) => tool(t, o.unmarked !== true)), ...CHANGES.map((t) => tool(t, false))] }],
    unconnected: [{ pluginId: "moss/slack", name: "Slack" }],
  };
}
