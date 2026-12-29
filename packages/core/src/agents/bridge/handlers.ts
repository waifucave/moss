// The bridge on the daemon's main socket (spec §9.3; lane C's `bridge` role, C-M1 #180): the bridge process says
// `protocol.hello` with role `bridge`, its token and its agent session on the same endpoint every client uses, and
// lane C's MOSS server checks it with lane K's `BridgeTokens` and the kernel's pid for the caller (`LOCAL_PEERPID`,
// `SO_PEERCRED`, or the pipe's client pid on Windows, where the agent's job object is the check). After the hello the
// role may call only `bridge.tools`, `bridge.call`, `bridge.sendMessage`, `bridge.listSessions` and `glossary.query`, bound to its session;
// the server validates their params, and a revoked token's connection is closed (`onRevoke`).
//
// `bridgeMossParts` is what the daemon passes to `createMossServer`: the gate and the session's bot for the hello,
// and the five methods, each refused unless the connection is still its session token's live one (review 5: the
// revoke's close may not have reached the connection yet; a re-mint leaves the session a token, but not this one).
import { CROSS_SESSION_TOOLS, MOSS_ERR, type ReachableSession } from "@waifucave/moss-protocol";
import { invalidCall, type SessionToolCount } from "../../usage/tool-calls";
import { bridgeMethodHandlers, MossRpcError, type BridgeGate, type MossConn, type MossHandler } from "../../ipc/moss";
import type { BridgeMessage } from "../../sessions/send-message";
import { isMossBridgeTool } from "./own-tools";
import type { BridgeTokens } from "./tokens";
import type { BridgeToolDef, GlossaryAnswer } from "./tools";

/** What the bridge's methods do, for one session; the agent manager provides it. */
export interface BridgeHandlers {
  /** The session's bot, for the hello's caller. */
  sessionInfo(sessionId: string): { bot?: string } | undefined;
  tools(sessionId: string): Promise<{ tools: BridgeToolDef[]; instructions: string }>;
  call(sessionId: string, call: { callId: string; tool: string; input: unknown }, descriptionShown?: string): Promise<{ content: unknown[]; isError: boolean }>;
  /** `said`: what the agent's `SendMessage` answers (where it went and what became of it); without it, "Sent.". */
  sendMessage(sessionId: string, m: BridgeMessage): Promise<void | { said: string }>;
  /** `ListSessions`: the sessions this session's `SendMessage` would deliver to (spec §9.5), and no others. */
  listSessions(sessionId: string): Promise<{ sessions: ReachableSession[] }>;
  glossary(sessionId: string, q: { query?: string | string[]; load?: string | string[] }): Promise<GlossaryAnswer>;
  /** The session's live bridge connection, given on each request it makes (the first is its `bridge.tools`): where the
   *  manager sends `bridge.toolsChanged`. Only a connection that passed the live-token check is ever given. */
  linked?(sessionId: string, link: { connId: number; notify(method: string, params: unknown): void }): void;
}

/** The parts of `createMossServer`'s deps the bridge needs: `bridge` and the role's `handlers`. */
export interface BridgeMossParts {
  bridge: { gate: BridgeGate; sessionInfo(sessionId: string): { bot?: string } | undefined };
  handlers: Record<string, MossHandler>;
}

export function bridgeMossParts(tokens: BridgeTokens, h: BridgeHandlers, count?: SessionToolCount): BridgeMossParts {
  async function observed<T>(session: string, name: string, run: () => Promise<T>, failed: (answer: T) => boolean = () => false): Promise<T> {
    try {
      const answer = await run();
      count?.result?.(session, name, failed(answer));
      return answer;
    } catch (error) {
      count?.result?.(session, name, true);
      throw error;
    }
  }
  const methods: Record<string, MossHandler> = {
    ...bridgeMethodHandlers({
      tools: (id) => h.tools(id),
      call: async (id, c) => {
        count?.(id, c.tool, "calls");
        // A connector's or a plugin's tool is never told by its name.
        const answer = await observed(id, isMossBridgeTool(c.tool) ? c.tool : "other", () => h.call(id, c), r => r.isError);
        if (count && answer.isError && invalidCall(answer.content)) count(id, c.tool, "invalid");
        return answer;
      },
      sendMessage: async (id, m) => {
        await h.sendMessage(id, m);
      },
      glossary: (id, q) => { count?.(id, "Glossary", "calls"); return observed(id, "Glossary", () => h.glossary(id, q)); },
    }),
    // Answers what the send said beside `ok` (`said`), so an agent's bridge process tells the agent what became of it.
    "bridge.sendMessage": async (conn, p) => {
      if (conn.caller.kind !== "session") throw new MossRpcError(MOSS_ERR.ROLE_REFUSED, "not a bridge connection");
      const m = p as BridgeMessage;
      count?.(conn.caller.sessionId, CROSS_SESSION_TOOLS.send, "calls");
      const session = conn.caller.sessionId;
      const sent = await observed(session, CROSS_SESSION_TOOLS.send, () => h.sendMessage(session, {
        ...(m.text === undefined ? {} : { text: m.text }), ...(m.to === undefined ? {} : { to: m.to }), ...(m.summary === undefined ? {} : { summary: m.summary }), ...(m.notifyWhenIdle === true ? { notifyWhenIdle: true } : {}),
      }));
      return { ok: true, ...(sent === undefined ? {} : { said: sent.said }) };
    },
    // Mounted here, inside the live-token check below, as the other four are.
    "bridge.listSessions": (conn) => {
      if (conn.caller.kind !== "session") throw new MossRpcError(MOSS_ERR.ROLE_REFUSED, "not a bridge connection");
      count?.(conn.caller.sessionId, CROSS_SESSION_TOOLS.list, "calls");
      const session = conn.caller.sessionId;
      return observed(session, CROSS_SESSION_TOOLS.list, () => h.listSessions(session));
    },
  };
  // Each request checks that its connection is the one `accept` let in for the session's live token (K-M2 review 6):
  // a re-mint revokes the old token, and its connection is refused here even before the revoke's close reaches it.
  // A connection without both (a `peer.call` dispatch under the bridge role, say) is refused too.
  const handlers = Object.fromEntries(Object.entries(methods).map(([name, fn]) => [name, (conn: MossConn, params: unknown) => {
    const sessionId = conn.caller.kind === "session" ? conn.caller.sessionId : undefined;
    if (sessionId === undefined || conn.bridgeConnection === undefined || !tokens.isLive(sessionId, conn.bridgeConnection)) {
      throw new MossRpcError(MOSS_ERR.ROLE_REFUSED, "this bridge's connection isn't its token's live one");
    }
    h.linked?.(sessionId, { connId: conn.connId, notify: (method, params) => conn.notify(method, params) });
    return fn(conn, params);
  }]));
  return { bridge: { gate: tokens, sessionInfo: (id) => h.sessionInfo(id) }, handlers };
}
