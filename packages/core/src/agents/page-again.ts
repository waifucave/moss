// A page (MCP Apps) of a call made before MOSS started again, where nothing was kept of it (`mcp-apps/kept.ts`): the call as the session's own log
// has it. The log keeps a result's text alone, so a page drawn from anything else of it comes up without that.
import { ToolApp } from "@waifucave/moss-protocol";
import type { SessionRecord } from "../contracts/session-host";
import { argumentsOf } from "./tool-shows";

export interface LoggedCall { title: string; input: Record<string, unknown>; text: string; resourceUri: string }

export function loggedCall(records: readonly SessionRecord[], callId: string): LoggedCall | undefined {
  let app: string | undefined, text = "";
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i]!;
    if (r.type !== "driver" || r.event["id"] !== callId) continue;
    const e = r.event;
    if (e.type === "agent_tool_call_update" && e["status"] === "completed") {
      const said = ToolApp.safeParse(e["app"]);
      if (!said.success) return undefined;
      app = said.data.resourceUri;
      text = typeof e["output"] === "string" ? e["output"] : "";
    } else if (e.type === "agent_tool_call" && app !== undefined) {
      const input = argumentsOf(e["rawInput"]);
      return typeof e["title"] !== "string" ? undefined
        : { title: e["title"], input: typeof input === "object" && input !== null && !Array.isArray(input) ? input as Record<string, unknown> : {}, text, resourceUri: app };
    }
  }
  return undefined;
}
