// Names for MOSS's bot runtime only. The SDK's toolNames changes what it advertises (also inside
// exec), but reports that spelling back on hooks and approval requests. Undo it at that boundary,
// before plugin routing, permission lookup or recording. MCP calls still use the original server.
import type { Options } from "@waifucave/clover-agent-sdk";
import type { BotMcpServer } from "./servers";

export function botModelNames(servers: readonly BotMcpServer[], own: readonly string[]) {
  const group = "cua_repl";
  // Both OpenSky plugins (the Mac computer-use one and the browser-only one elsewhere) present the
  // same js tools under the same group name, so a bot sees the same names on every system.
  const sky = servers.find(s => (s.plugin === "moss/opensky" || s.plugin === "moss/opensky-browser") && s.server === "opensky");
  const aliases = new Map<string, string>();
  const originals = new Map<string, string>();
  const toolNames: Record<string, string> = {};
  // Keep the entire group intact if the host already supplies one. No aliases on an outside harness.
  const taken = own.some(name => name === group || name.startsWith(group + "__") || name.startsWith("mcp__" + group + "__"))
    || servers.some(s => s.server === group);
  if (sky && !taken) {
    for (const { name } of sky.tools) {
      if (name !== "js" && name !== "js_reset") continue;
      const model = group + "__" + name;
      const original = "mcp__" + sky.server + "__" + name;
      toolNames[name] = model;
      aliases.set(original, model);
      originals.set(model, original);
    }
  }
  const host = (name: string) => originals.get(name) ?? name;
  return {
    host,
    model: (name: string) => aliases.get(name) ?? name,
    group: (s: BotMcpServer) => aliases.size > 0 && s.plugin === sky?.plugin && s.server === sky?.server ? group : s.server,
    bind(options: Options) {
      const server = options.mcpServers?.opensky;
      if (!aliases.size || server?.type !== "sdk") return;
      server.toolNames = toolNames;
      // The script provider also needs the group as a top-level namespace, beside functions.exec.
      if (options.execTool) options.topLevelNames = { ...options.topLevelNames, ...Object.fromEntries([...originals.keys()].map(n => [n, n])) };
      const check = options.canUseTool;
      if (check) options.canUseTool = (name, input, opts) => check(host(name), input, opts);
      const callbacks = options.hooks;
      if (!callbacks) return;
      for (const event of ["PreToolUse", "PostToolUse", "PostToolUseFailure"] as const) {
        const hooks = callbacks[event];
        if (!hooks) continue;
        callbacks[event] = hooks.map(matcher => ({
          ...matcher,
          hooks: matcher.hooks.map(fn => (input, id, opts) => {
            const name = (input as { tool_name?: string }).tool_name;
            return fn(name && originals.has(name) ? Object.assign({}, input, { tool_name: host(name) }) : input, id, opts);
          }),
        }));
      }
    },
  };
}
