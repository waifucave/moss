// A page a bot's tool drew, made again after a start of MOSS (`McpAppsDeps.again`): from what was kept of it when the bot sent it (`kept.ts`), else from the
// conversation's log, which has the call's input and its result's text alone. A page drawn from more than that text comes up without it.
import { ToolApp } from "@waifucave/moss-protocol";
import type { SessionRecord } from "../contracts/session-host";
import { pageResult, type PageResult } from "./bridge";

export interface PageCall { server: string; tool: string; resourceUri: string; input: Record<string, unknown>; result: PageResult }

/** Records read at a time, from the newest back: a bot's conversation never ends. */
const STEP = 500;

export async function botCall(log: { length(): number; read(from: number, to: number): readonly SessionRecord[] }, callId: string): Promise<PageCall | undefined> {
  let resourceUri: string | undefined, text = "";
  for (let to = log.length(); to > 0; to -= STEP) {
    const records = log.read(Math.max(0, to - STEP), to);
    for (let i = records.length - 1; i >= 0; i--) {
      const r = records[i]!;
      if (r.type !== "driver" || r.event["callId"] !== callId) continue;
      if (r.event.type === "tool_result") {
        const app = ToolApp.safeParse(r.event["app"]);
        if (!app.success) return undefined;
        resourceUri = app.data.resourceUri;
        text = typeof r.event["output"] === "string" ? r.event["output"] : "";
      } else if (r.event.type === "tool_call" && resourceUri !== undefined) {
        const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(String(r.event["name"])) ?? [];
        if (server === undefined || tool === undefined) return undefined;
        let input: unknown;
        try { input = JSON.parse(String(r.event["argsJson"] ?? "{}")); } catch { /* cut short in the log */ }
        return { server, tool, resourceUri, input: typeof input === "object" && input !== null && !Array.isArray(input) ? input as Record<string, unknown> : {}, result: pageResult(text === "" ? [] : [{ type: "text", text }], false) };
      }
    }
    // Between two pieces of a long log whatever else there is to do goes first.
    await new Promise((r) => setImmediate(r));
  }
  return undefined;
}
