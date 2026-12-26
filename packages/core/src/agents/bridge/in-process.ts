// The bridge for an agent that runs inside the daemon (MOSS's coding agent, `moss-code`): the same tools the stdio
// bridge serves (`SendMessage`, `Glossary`, the plugin tools in the agent's scope), as an in-process MCP server the
// embedded runtime calls directly. There is no bridge process to start, so there is no socket hello and no pid to bind:
// the server is made for one session and calls that session's handlers, and each call checks the session's token is
// still live (revoked at the agent's stop or exit), as the socket's `bridgeMossParts` does.
import { randomUUID } from "node:crypto";
import type { McpSdkServerConfigWithInstance, WinterMcpServerInstance } from "@waifucave/clover-agent-sdk";
import type { BridgeHandlers } from "./handlers";
import { RUNTIME_LOAD_KEY } from "../../runtime-sdk/turn-loop/glossary";
import { CROSS_SESSION_TOOLS } from "@waifucave/moss-protocol";
import { ASK_PERSON, GLOSSARY, glossaryResultText, listedBridgeTool, reachableSessionsText, type BridgeToolDef } from "./tools";

export interface InProcessBridgeOptions {
  /** The server's name: the session's bridge server name (`moss_<id>`), as the stdio bridge's. */
  name: string;
  sessionId: string;
  /** The session's token is still live; once it isn't, every call is refused. */
  live(): boolean;
}

const result = (text: string, isError: boolean) => ({ content: [{ type: "text", text }], isError });

/** The session's bridge as an in-process MCP server. The runtime takes its tool list once, when its query opens, so a list
 *  that changed since reaches it by the manager opening the agent again before its next turn (`toolListChanges: "next-turn"`).
 *  A call is never judged against that list: the handlers run it against the plugins' list as it is now, which refuses a tool
 *  that has gone (off, removed, out of scope) and serves one that came after the start. */
export async function inProcessBridgeServer(h: BridgeHandlers, o: InProcessBridgeOptions): Promise<McpSdkServerConfigWithInstance> {
  const { tools } = await h.tools(o.sessionId);
  const list: BridgeToolDef[] = [...tools];
  const shown = new Map<string, string>();
  const instance: WinterMcpServerInstance = {
    listTools: () => list.map((t) => {
      if (t.preload && t.descriptionDigest) shown.set(t.name, t.descriptionDigest);
      return listedBridgeTool(t);
    }),
    async callTool(name, args) {
      if (!o.live()) return result("Not run: this agent's bridge was closed.", true);
      try {
        if (name === CROSS_SESSION_TOOLS.send) {
          const text = String(args["message"] ?? args["text"] ?? "");
          if (!text) return result("SendMessage needs a message.", true);
          const sent = await h.sendMessage(o.sessionId, { text, ...(typeof args["to"] === "string" && args["to"] ? { to: args["to"] } : {}) });
          return result(sent?.said ?? "Sent.", false);
        }
        if (name === CROSS_SESSION_TOOLS.list) return result(reachableSessionsText((await h.listSessions(o.sessionId)).sessions), false);
        if (name === "Glossary") {
          const r = await h.glossary(o.sessionId, {
            ...(args["query"] === undefined ? {} : { query: args["query"] as string | string[] }),
            // A model loads a tool by the name its own list shows (`mcp__<this server>__<bridge name>`) as readily as by the bridge's: both are this one tool.
            ...(args["load"] === undefined ? {} : { load: ([] as string[]).concat(args["load"] as string | string[]).map((n) => (n.startsWith(`mcp__${o.name}__`) ? n.slice(`mcp__${o.name}__`.length) : n)) }),
          });
          // MOSS's own agent's runtime holds every tool the bridge doesn't flag until it is loaded: the tools this load names go
          // to it under the runtime's names (`mcp__<bridge server>__<bridge name>`), which it loads in this turn.
          // (Its own question to the person is no tool of the bridge: it goes by its plain name.)
          const load = (r.load ?? []).map((n) => (n === ASK_PERSON.name ? n : `mcp__${o.name}__${n}`));
          return { ...result(glossaryResultText(r), false), ...(load.length > 0 ? { _meta: { [RUNTIME_LOAD_KEY]: load } } : {}) };
        }
        const r = await h.call(o.sessionId, { callId: randomUUID(), tool: name, input: args }, shown.get(name));
        return { content: r.content, isError: r.isError };
      } catch (err) {
        return result(err instanceof Error ? err.message : String(err), true);
      }
    },
  };
  // Agent SDK 0.0.120: the per-call concurrency answers the listed tools carry (`BridgeToolDef.concurrentWhen`,
  // `run_tool`'s today), keyed by the server's own tool name. Asked again here at scheduling time and only an
  // exact `true` is concurrent, a throw or any other answer serial, so a predicate that cannot answer never
  // fails the call it was judging (the runtime swallows the same way). Absent on every tool: no declaration,
  // and the runtime schedules as before. This server runs in-process with the runtime, so the functions reach
  // it; the stdio bridge's external agent gets none, as its listing carries none.
  const concurrentCalls: Record<string, (input: unknown) => boolean> = {};
  for (const t of list) {
    if (t.concurrentWhen === undefined) continue;
    concurrentCalls[t.name] = (input) => {
      try {
        return t.concurrentWhen?.(input) === true;
      } catch {
        return false;
      }
    };
  }
  // `Glossary` is the runtime's host tool search (`hostToolSearch`), which it takes by its plain name.
  return { type: "sdk", name: o.name, instance, toolNames: { [GLOSSARY.name]: GLOSSARY.name }, ...(Object.keys(concurrentCalls).length > 0 ? { concurrentCalls } : {}) };
}
