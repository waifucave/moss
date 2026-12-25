// A connector with many tools, as `tool.permissions` answers for it: for the pictures of its page in both apps (the settings and plugin index
// galleries, and MOSS's own window against its fake engine).
import type { ToolsAnswer } from "../client/door";

const READS = ["Search", "Fetch a page", "List pages", "Read comments", "List databases", "Read a database", "List people", "Read a person", "List teams", "List views", "Read page history"];
const CHANGES = ["Create a page", "Update a page", "Move a page", "Duplicate a page", "Delete a page", "Restore a page", "Create a database", "Update a database", "Add a row", "Update a row", "Comment on a page", "Resolve a comment", "Share a page", "Create a view"];
const name = (title: string) => title.toLowerCase().replace(/\b(a|on)\b/g, "").trim().replace(/\s+/g, "_");

/** `set`: the person has changed some: a reading tool asks, two are blocked, one is new, and a card kept an Always allow. */
export function connectorAnswer(o: { pluginId?: string; title?: string; server?: string; set?: boolean } = {}): ToolsAnswer {
  const tool = (title: string, readOnly: boolean) => ({
    name: name(title), title, readOnly, availability: "on-demand" as const, declared: "on-demand" as const,
    permission: o.set === true && title === "Read a person" ? "ask" as const : o.set === true && (title === "Delete a page" || title === "Share a page") ? "deny" as const : readOnly ? "allow" as const : "ask" as const,
    ...(o.set === true && title === "Create a view" ? { isNew: true } : {}),
    cardRules: o.set !== true ? [] : title === "Create a page" ? [{ bot: "juniper", computers: ["Studio"] }] : title === "Add a row" ? [{ computers: ["Studio"] }] : [],
  });
  return {
    plugins: [{ pluginId: o.pluginId ?? "mcp-notes", name: o.title ?? "Notes", server: o.server ?? "notes", connector: true, tools: [...READS.map((t) => tool(t, true)), ...CHANGES.map((t) => tool(t, false))] }],
    unconnected: [{ pluginId: "moss/slack", name: "Slack" }],
  };
}
