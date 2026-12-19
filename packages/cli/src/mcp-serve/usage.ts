// `moss mcp serve --help`: how to add the server to the apps that can use one.
export function mcpServeUsage(command: string): string {
  const json = (indent: string) => JSON.stringify({ command, args: ["mcp", "serve"] }, null, 2).split("\n").join(`\n${indent}`);
  return `moss mcp serve
  Serves MOSS to other apps over MCP (stdio): they can ask a bot, hand a coding task to a coding agent, and read back the
  result. MOSS must be running on this environment. Nothing is printed on stdout except MCP messages.

Tools: list_bots, list_agents, ask_bot, start_coding_task, task_status, task_result, send_followup, cancel_task.
A task that needs a card answered waits until you answer it in MOSS or on your phone: the other app cannot answer one.

Add it to an app (the command is ${command}):
  Claude Desktop   ~/Library/Application Support/Claude/claude_desktop_config.json
                   "mcpServers": { "moss": ${json("                   ")} }
  Claude Code      claude mcp add --transport stdio moss -- ${command} mcp serve
  Cursor           ~/.cursor/mcp.json, the same "mcpServers" entry as Claude Desktop's
  Codex            ~/.codex/config.toml
                   [mcp_servers.moss]
                   command = ${JSON.stringify(command)}
                   args = ["mcp", "serve"]
  VS Code          its mcp.json: "servers": { "moss": { "type": "stdio", "command": ${JSON.stringify(command)}, "args": ["mcp", "serve"] } }
                   (older builds read "mcpServers")`;
}
