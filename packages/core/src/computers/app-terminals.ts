// The terminal panel's own methods on this computer (lane J; K's audit): `terminal.open`, `terminal.write`,
// `terminal.resize` and `terminal.close` for the app (and the bundled tree's layer, which holds `terminal`), served by
// the computer node's terminals: this computer's shells, and another computer's through the link (judged there, R1).
//
// * A terminal belongs to the connection that opened it: only that connection writes to it, resizes or closes it, and
//   its output (`terminal_output`, owner-scoped) goes to that connection alone. When the connection closes, its
//   terminals close with it.
// * A paste of several lines goes through the node's paste card (`nodeParts`'s `confirmPaste`); without a card path it
//   is refused with the reason, which the method's error carries to the panel: never dropped silently.
import { COMPUTERS_METHODS, shellLineAt, type Caller } from "@waifucave/moss-protocol";
import type { MossConn, MossHandler } from "../ipc/moss";
import type { CoreEventInput, CoreEventOptions } from "../ipc/core-events";
import { MethodError, toMethodError } from "../rpc/handler";
import { ERR } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { hostOs } from "../tree/names";
import type { TerminalRouter } from "../tree/terminals";
import type { AgentTerminals } from "./agent-terminals";
import type { SharedTerminals } from "./shared-terminals";
import type { TerminalTabs } from "./terminal-tabs";

const M = COMPUTERS_METHODS;

export interface AppTerminalsOptions {
  terminals: Pick<TerminalRouter, "open" | "write" | "resize" | "close" | "onOutput" | "folderHere">;
  /** The MOSS server's `core.event` sender (`MossServer.coreEvent`), which routes each event by its rules. */
  coreEvent: (event: CoreEventInput, opts?: CoreEventOptions) => number;
  /** What stands in each tab, for the agent of its session (`terminal-tabs.ts`): told of a tab from its opening until the window closes it, its shell's end between. */
  tabs?: Pick<TerminalTabs, "opened" | "output" | "closed" | "kept">;
  /** The tabs the sessions' agents opened, which any window of the person may join; undefined until the agents are up. */
  agent?: () => AgentTerminals | undefined;
  /** For a command of a reply the person runs: the reply's text, and the folder its session works in, as the tree names it. */
  /** The terminals of the person's sessions on their other environments; undefined until those are up. */
  shared?: () => SharedTerminals | undefined;
  /** The environment a device is. */
  computerOf?: (device: string) => string | undefined;
  /** Folder of this coding session, on the environment that runs it. */
  sessionFolder?: (session: string) => { computer: string; cwd: string } | undefined;
  reply?: { text(session: string, seq: number): string | undefined; folder(session: string): string | undefined };
  log?: (line: string) => void;
}

/** The handlers, and their teardown (every terminal they opened closes). */
export function appTerminals(o: AppTerminalsOptions): { handlers: Record<string, MossHandler>; close(): Promise<void> } {
  /** Each open terminal's owner: the connection that opened it. */
  const owners = new Map<string, MossConn>();
  const hidden = new Set<string>();
  const phoneSessions = new WeakMap<MossConn, Map<string, string>>();
  function remember(conn: MossConn, id: string, session?: string): void {
    if (conn.role !== "remote" || !session) return;
    const tabs = phoneSessions.get(conn) ?? new Map<string, string>();
    tabs.set(id, session);
    phoneSessions.set(conn, tabs);
  }
  function checkSession(conn: MossConn, p: { session?: string; terminalId: string }): void {
    if (conn.role === "remote" && (!p.session || phoneSessions.get(conn)?.get(p.terminalId) !== p.session)) {
      throw new MethodError(ERR.NOT_FOUND, "No such terminal in this session.");
    }
  }
  function joinedHere<T extends { data: string }>(conn: MossConn, p: { session: string; terminalId: string }, kept: T): T {
    remember(conn, p.terminalId, p.session);
    // Even six bytes per control character fit the link frame.
    return conn.role === "remote" ? { ...kept, data: kept.data.slice(-128_000) } : kept;
  }
  const offOutput = o.terminals.onOutput((out) => {
    const conn = owners.get(out.terminalId);
    if (!conn) return;
    o.tabs?.output(out);
    if (!hidden.has(out.terminalId)) o.coreEvent({ type: "terminal_output", terminalId: out.terminalId, data: out.data, ...(out.exited ? { exited: out.exited } : {}), ...(out.pipes ? { pipes: true as const } : {}) }, { to: (c) => c === conn });
    if (out.exited) {
      hidden.delete(out.terminalId);
      owners.delete(out.terminalId);
      // The owner can still read and close the tab after its shell ends.
      conn.follows.delete(followKey(out.terminalId));
    }
  });
  /** An agent's tab and the windows that show it: each hears it, and types into it. */
  const joined = new Map<string, Set<MossConn>>();
  let offAgent: (() => void) | undefined;
  const joinKey = (id: string) => `terminal-join:${id}`;
  /** The session of a terminal on another environment that a window here looks at. */
  const far = new Map<string, string>();
  let offFar: (() => void) | undefined;
  const leave = (id: string, conn: MossConn) => {
    const set = joined.get(id);
    set?.delete(conn);
    if (set?.size !== 0) return;
    joined.delete(id);
    if (far.delete(id)) o.shared?.()?.leave(id);
  };
  const look = (id: string, conn: MossConn) => {
    joined.set(id, (joined.get(id) ?? new Set()).add(conn));
    conn.follows.set(joinKey(id), () => leave(id, conn));
  };
  const tellJoined = (out: { terminalId: string }) => {
    const to = joined.get(out.terminalId);
    if (to !== undefined) o.coreEvent({ type: "terminal_output", ...out } as CoreEventInput, { to: (c) => to.has(c) });
  };
  /** The terminal of a session here that the person works in from another environment (`conn` is none of a window's then). */
  const fromThere = (conn: MossConn, p: { session?: string; terminalId: string }): AgentTerminals | undefined => (conn.connId < 0 && p.session !== undefined && o.tabs?.kept(p.session, p.terminalId) !== undefined ? o.agent?.() : undefined);
  const agentTab = (conn: MossConn, id: string): AgentTerminals | undefined => (joined.get(id)?.has(conn) === true ? o.agent?.() : undefined);
  const followKey = (id: string) => `terminal:${id}`;
  const tabKey = (id: string) => `terminal-tab:${id}`;
  const parse = <T>(spec: { name: string; params: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } } }, raw: unknown): T => {
    const r = spec.params.safeParse(raw);
    if (!r.success) throw new MethodError(ERR.INVALID_PARAMS, `${spec.name}: ${r.error.issues.map((i) => `${i.path.join(".") || "params"}: ${i.message}`).join("; ")}`);
    return r.data;
  };
  /** The terminal, when this connection opened it; not found otherwise (another connection's terminal isn't there). */
  const mine = (conn: MossConn, id: string): void => {
    if (owners.get(id) !== conn) throw new MethodError(ERR.NOT_FOUND, `no terminal ${id}`);
  };
  const wrap = (fn: (conn: MossConn, params: unknown) => Promise<unknown>): MossHandler => async (conn, params) => {
    try {
      return await fn(conn, params);
    } catch (err) {
      throw toMethodError(err);
    }
  };
  const closeOne = async (id: string): Promise<void> => {
    const conn = owners.get(id);
    owners.delete(id);
    hidden.delete(id);
    if (conn) phoneSessions.get(conn)?.delete(id);
    conn?.follows.delete(followKey(id));
    await o.terminals.close(id).catch((e: Error) => o.log?.(`terminal ${id} didn't close: ${e.message}`));
  };

  const handlers: Record<string, MossHandler> = {
    [M.terminalOpen.name]: wrap(async (conn, raw) => {
      const p = parse(M.terminalOpen, raw);
      // The app's shape names a computer; the other one is a peer's, which comes over the link, never here.
      if (!("computer" in p)) throw new MethodError(ERR.INVALID_PARAMS, "terminal.open: name the environment to open it on");
      if (conn.role === "remote") {
        const place = p.session === undefined ? undefined : o.sessionFolder?.(p.session);
        if (place === undefined || place.computer !== p.computer) throw new MethodError(ERR.INVALID_PARAMS, "Open a terminal in the session’s folder.");
        p.cwd = place.cwd;
      }
      const as: Caller = conn.caller;
      const { terminalId } = await o.terminals.open({ computer: p.computer, cols: p.cols, rows: p.rows, ...(p.cwd ? { cwd: p.cwd } : {}), ...(p.session ? { session: p.session } : {}) }, as);
      owners.set(terminalId, conn);
      remember(conn, terminalId, p.session);
      o.tabs?.opened(terminalId, p.session, p.cwd ?? `home/${p.computer}`);
      // The tab outlives its shell: it is there until the window closes it, or goes itself.
      if (o.tabs !== undefined) conn.follows.set(tabKey(terminalId), () => o.tabs!.closed(terminalId));
      // The connection's close ends its terminals.
      conn.follows.set(followKey(terminalId), () => void closeOne(terminalId));
      return { terminalId };
    }),
    [M.terminalJoin.name]: wrap(async (conn, raw) => {
      const p = parse(M.terminalJoin, raw);
      if (conn.role === "remote") {
        if (p.watch === false) {
          checkSession(conn, p);
          if (owners.get(p.terminalId) === conn) hidden.add(p.terminalId);
          else if (!conn.follows.has(tabKey(p.terminalId))) {
            leave(p.terminalId, conn);
            conn.follows.delete(joinKey(p.terminalId));
            phoneSessions.get(conn)?.delete(p.terminalId);
          }
          return { data: "" };
        }
        if (conn.follows.has(tabKey(p.terminalId))) {
          checkSession(conn, p);
          const own = o.tabs?.kept(p.session, p.terminalId);
          if (!own) throw new MethodError(ERR.NOT_FOUND, "No such terminal in this session.");
          hidden.delete(p.terminalId);
          return joinedHere(conn, p, own);
        }
      }
      const shared = o.shared?.();
      if (conn.connId >= 0 && shared?.elsewhere(p.session) === true) {
        offFar ??= shared.onOutput(tellJoined);
        // (Before it is asked for: what it says meanwhile reaches the window.)
        look(p.terminalId, conn);
        far.set(p.terminalId, p.session);
        try { return joinedHere(conn, p, await shared.join(p.session, p.terminalId)); } catch (err) { leave(p.terminalId, conn); conn.follows.delete(joinKey(p.terminalId)); throw err; }
      }
      const agent = o.agent?.();
      const kept = agent?.has(p.terminalId) === true ? o.tabs?.kept(p.session, p.terminalId) : undefined;
      if (agent === undefined || kept === undefined) throw new MethodError(ERR.NOT_FOUND, `no terminal ${p.terminalId}`);
      // Asked from another environment (sessions/kept-there.ts): there is its window, and what comes is told there.
      if (conn.connId < 0) {
        const device = (conn as { from?: { device: string } }).from?.device, computer = device === undefined ? undefined : o.computerOf?.(device);
        if (computer !== undefined) shared?.looked(computer, p.session, p.terminalId);
        return kept;
      }
      offAgent ??= agent.onOutput(tellJoined);
      look(p.terminalId, conn);
      return joinedHere(conn, p, kept);
    }),
    // The person's own press on a command an agent wrote (the app proves the press, as for all of theirs). It runs as what they type in a terminal does.
    [M.terminalRunLine.name]: wrap(async (conn, raw) => {
      const p = parse(M.terminalRunLine, raw);
      if (conn.caller.kind !== "user") throw new ContractError("refused", "a command in a reply is run by the person's own press alone");
      const agent = o.agent?.(), text = o.reply?.text(p.session, p.seq), folder = o.reply?.folder(p.session);
      if (agent === undefined || folder === undefined) throw new ContractError("refused", "No terminal can be opened for this session here.");
      if (text === undefined || shellLineAt(text, p.at, hostOs() === "windows") !== p.line) throw new ContractError("refused", "That command doesn't stand in the reply as one line that can be run. Copy it instead.");
      const cwd = await o.terminals.folderHere(folder, conn.caller);
      return { terminalId: await agent.run({ session: p.session, command: p.line, cwd, folder, line: { seq: p.seq, at: p.at } }) };
    }),
    [M.terminalWrite.name]: wrap(async (conn, raw) => {
      const p = parse(M.terminalWrite, raw);
      checkSession(conn, p);
      const there = joined.get(p.terminalId)?.has(conn) === true ? far.get(p.terminalId) : undefined;
      if (there !== undefined) { await o.shared!()!.write(there, p.terminalId, p.data, p.paste === true); return { ok: true }; }
      const agent = agentTab(conn, p.terminalId) ?? fromThere(conn, p);
      if (agent !== undefined) {
        // The person's own keys: a session writes into no terminal, its own included.
        if (conn.caller.kind === "session") throw new ContractError("refused", "a session writes into no terminal; it takes the person's own key presses and pastes");
        await agent.write(p.terminalId, p.data, p.paste === true);
        return { ok: true };
      }
      mine(conn, p.terminalId);
      await o.terminals.write(p.terminalId, p.data, { ...(p.paste ? { paste: true } : {}), as: conn.caller });
      return { ok: true };
    }),
    [M.terminalResize.name]: wrap(async (conn, raw) => {
      const p = parse(M.terminalResize, raw);
      checkSession(conn, p);
      if (agentTab(conn, p.terminalId) !== undefined) return { ok: true };
      mine(conn, p.terminalId);
      await o.terminals.resize(p.terminalId, p.cols, p.rows);
      return { ok: true };
    }),
    [M.terminalClose.name]: wrap(async (conn, raw) => {
      const p = parse(M.terminalClose, raw);
      checkSession(conn, p);
      const there = joined.get(p.terminalId)?.has(conn) === true ? far.get(p.terminalId) : undefined;
      if (there !== undefined) { await o.shared!()!.close(there, p.terminalId); joined.delete(p.terminalId); far.delete(p.terminalId); return { ok: true }; }
      const agent = agentTab(conn, p.terminalId) ?? fromThere(conn, p);
      if (agent !== undefined) { agent.close(p.terminalId); joined.delete(p.terminalId); return { ok: true }; }
      const hadTab = conn.follows.has(tabKey(p.terminalId));
      conn.follows.get(tabKey(p.terminalId))?.();
      conn.follows.delete(tabKey(p.terminalId));
      if (conn.role === "remote" && hadTab && !owners.has(p.terminalId)) {
        phoneSessions.get(conn)?.delete(p.terminalId);
        return { ok: true };
      }
      mine(conn, p.terminalId);
      await closeOne(p.terminalId);
      return { ok: true };
    }),
  };
  return {
    handlers,
    close: async () => {
      offOutput();
      offAgent?.();
      offFar?.();
      await Promise.all([...owners.keys()].map(closeOne));
    },
  };
}
