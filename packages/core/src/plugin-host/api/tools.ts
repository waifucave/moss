// `tools.currentCaller` (the plugin API, no capability): whose tool call a host half is serving. A `host` MCP server gets no
// context with a `tools/call`, but the API calls it makes while serving one are bound to that call (ruling R7:
// `InvocationTable`), so the core already knows the session, its kind and its bot; this hands them to the tool, which keys
// what it keeps by them. Nothing the plugin or the model wrote names the caller. Refused from a component and outside a
// tool call (a timer, a `start` task, a handler that is not a tool).
import type { Text } from "@waifucave/moss-protocol";
import { ContractError } from "../../contracts/common";
import type { ApiHandlers } from "./router";

export function toolsApi(nameOf?: (id: string) => Text | undefined): ApiHandlers {
  return {
    "tools.currentCaller": (ctx) => {
      if (ctx.process === "ui") throw new ContractError("refused", "tools.currentCaller is a host half's: a component serves no tool call");
      const c = ctx.caller;
      if (c.kind !== "session" || ctx.invocation?.server === undefined) throw new ContractError("refused", "not serving a tool call");
      const session = { sessionId: c.sessionId, sessionKind: c.sessionKind };
      if (c.bot === undefined) return session;
      // Look up the current display name for each call. The id stays the key across renames.
      const name = nameOf?.(c.bot);
      const botName = (typeof name === "string" ? name : name?.en)?.trim();
      return { ...session, bot: c.bot, ...(botName ? { botName } : {}) };
    },
  };
}
