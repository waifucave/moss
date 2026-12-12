// The setup text for each app that can use an MCP server, for the "Other apps" section of Settings. The CLI's `moss mcp serve --help`
// (packages/cli/src/mcp-serve/usage.ts) is the source of the shapes; this plugin keeps its own small builder (a plugin never imports
// the CLI package) and test/configs.test.ts compares the two for a sample command.

/** What the section says when the engine reported no command: plain `moss`, which must be on the PATH. */
export const PLAIN_COMMAND = "moss";

export interface AppConfig {
  id: "claude-desktop" | "claude-code" | "cursor" | "codex" | "vscode";
  app: string;
  /** Where it goes (a file, or the command to run); absent when the text is the whole answer. */
  where?: string;
  /** The text to copy. */
  text: string;
}

const ARGS = ["mcp", "serve"] as const;

const mcpServers = (command: string): string => JSON.stringify({ mcpServers: { moss: { command, args: [...ARGS] } } }, null, 2);

/** A path with a space, or a Windows one, is quoted for a shell line. */
export const shellWord = (s: string): string => (/^[A-Za-z0-9_@%+=:,./\\-]+$/.test(s) && !/\s/.test(s) ? s : `"${s.replace(/(["\\$`])/g, "\\$1")}"`);

export function appConfigs(command: string): AppConfig[] {
  return [
    { id: "claude-desktop", app: "Claude Desktop", where: "~/Library/Application Support/Claude/claude_desktop_config.json", text: mcpServers(command) },
    { id: "claude-code", app: "Claude Code", text: `claude mcp add --transport stdio moss -- ${shellWord(command)} mcp serve` },
    { id: "cursor", app: "Cursor", where: "~/.cursor/mcp.json", text: mcpServers(command) },
    { id: "codex", app: "Codex", where: "~/.codex/config.toml", text: `[mcp_servers.moss]\ncommand = ${JSON.stringify(command)}\nargs = ["mcp", "serve"]` },
    { id: "vscode", app: "VS Code", where: "its mcp.json (older builds read \"mcpServers\")", text: JSON.stringify({ servers: { moss: { type: "stdio", command, args: [...ARGS] } } }, null, 2) },
  ];
}

/** The `moss task` example, with the command that reaches it. */
export const taskExample = (command: string): string => `${shellWord(command)} task start --bot <name> "Summarise today's notes"`;

/** The tools another app gets, in the words the section shows. */
export const TOOLS: readonly { name: string; does: string }[] = [
  { name: "list_bots", does: "List your bots" },
  { name: "list_agents", does: "List your coding agents" },
  { name: "ask_bot", does: "Ask a bot something" },
  { name: "start_coding_task", does: "Start a coding task" },
  { name: "task_status", does: "Follow a task" },
  { name: "task_result", does: "Get a task's result" },
  { name: "send_followup", does: "Send a follow-up" },
  { name: "cancel_task", does: "Cancel a task" },
];
