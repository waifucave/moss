import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MOSS_ERR, MOSS_PROTOCOL_VERSION, PRESENCE_TTL_MS, SESSIONS_METHODS, ConnWriter, encodeLine, ERR, LineDecoder, METHODS, PROTOCOL_VERSION, type PluginState, type WritableSocket } from "@waifucave/moss-protocol";
import { startIpcServer } from "../../src/ipc/server";
import { bridgeMethodHandlers, canonicalCallHash, createMossServer, laneMethodHandlers, type BridgeGate, type BridgeVerdict } from "../../src/ipc/moss";
import { checkDaemonProof } from "../../src/platform/pair/run-files";
import { appCaptureHandler, appOpenHandlers } from "../../src/ipc/app-capture";
import { handler, MethodError } from "../../src/bots/rpc";
import { MossTokens } from "../../src/auth/moss-tokens";
import { SessionProcesses } from "../../src/auth/moss-caller";
import { SessionStore } from "../../src/sessions/store";
import { FileSecretStore } from "../../src/auth/secret-store";
import { TokenAuthority } from "../../src/auth/tokens";
import { DaemonPair } from "../../src/platform/pair/policy";
import type { PeerFacts } from "../../src/platform/caller-probe";
import type { PeerHandle } from "../../src/platform/peer-handle";
import { appPeerByRequirement, auditTokenSatisfies, type AppPeerCheck } from "../../src/platform/peer-signature";
import { spawnSync } from "node:child_process";
import { resolveEndpoint } from "../../src/platform/transport";
import { commandMethods } from "../../src/registry/commands";
import { grantsInForce } from "../../src/contracts/plugin-registry";
import { EngineSessionGraph } from "../../src/sessions/session-graph";
import { darwinTest, onDarwin } from "../helpers/darwin-only";

// C-M1: MOSS's roles, tokens, caller check and the pair's methods over the daemon's real endpoint,
// beside the inherited protocol on the same server.

class Client {
  private decoder = new LineDecoder();
  private nextId = 1;
  private pending = new Map<number, (msg: any) => void>();
  readonly fromDaemon: any[] = [];
  /** Answer the daemon's app.ping, as the app's main process does. */
  answerPings = true;
  /** Answers to the daemon's other requests, by method: a result, or `{ error }` for an error answer. */
  answers: Record<string, (params: any) => unknown> = {};
  private socket!: Awaited<ReturnType<typeof Bun.connect>>;
  private writer!: ConnWriter;
  closed = false;

  static async connect(path: string): Promise<Client> {
    const c = new Client();
    c.socket = await Bun.connect({ unix: path, socket: {
      data(_s, chunk) {
        for (const line of c.decoder.push(chunk)) {
          const msg = JSON.parse(line);
          if (typeof msg.id === "number" && c.pending.has(msg.id)) { c.pending.get(msg.id)!(msg); c.pending.delete(msg.id); }
          else if (msg.method) {
            c.fromDaemon.push(msg);
            if (msg.method === "app.ping" && c.answerPings) c.writer.enqueue(encodeLine({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }));
            const answer = c.answers[msg.method];
            if (answer !== undefined) {
              const r = answer(msg.params) as { error?: unknown } | undefined;
              c.writer.enqueue(encodeLine(r !== undefined && r !== null && typeof r === "object" && "error" in r ? { jsonrpc: "2.0", id: msg.id, error: r.error } : { jsonrpc: "2.0", id: msg.id, result: r }));
            }
          }
        }
      },
      drain() { c.writer.onDrain(); },
      close() { c.closed = true; },
    } });
    c.writer = new ConnWriter(c.socket as unknown as WritableSocket);
    return c;
  }
  request(method: string, params?: unknown): Promise<any> {
    const id = this.nextId++;
    this.writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
    return new Promise((r) => this.pending.set(id, r));
  }
  hello(role: string, token: string, extra: Record<string, unknown> = {}): Promise<any> {
    return this.request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role, token, clientName: `test-${role}`, ...extra });
  }
  close(): void { this.socket.end(); }
}

// The stand-in peer's pid: never this test process's own (a constant was, once, on a CI shard), so a proof bound to it can't pass for ours.
const PEER_PID = process.pid + 100_000; // far from ours and from the children this process starts
const outside: PeerFacts = { pid: PEER_PID, ancestors: [1], probe: { sandboxedMac: false, inHostNamespacesLinux: true, tokenRestrictedWin: false, appContainerWin: false }, floor: "outside-floor" };
const fenced: PeerFacts = { pid: 5151, ancestors: [5150, 1], probe: { sandboxedMac: true }, floor: "fenced" };

/** K's `BridgeTokens` as the server sees them: one token for one session, accepted only from the agent's tree,
 *  one live connection, given back on close; `revoke` tells the server to close it. */
class FakeBridgeTokens implements BridgeGate {
  readonly seen: Array<number | null> = [];
  readonly released: number[] = [];
  private live: number | undefined;
  private seq = 0;
  private readonly listeners = new Set<(e: { sessionId: string; connection?: number }) => void>();
  constructor(readonly token: string, readonly session: string, readonly tree: (pid: number) => boolean, readonly waitMs = 0) {}
  async accept(token: string, sessionId: string, pid: number | null): Promise<BridgeVerdict> {
    this.seen.push(pid);
    if (token !== this.token) return { ok: false, reason: "unknown-token" };
    if (sessionId !== this.session) return { ok: false, reason: "wrong-session" };
    if (pid === null) return { ok: false, reason: "unverified-caller" };
    if (this.waitMs) await Bun.sleep(this.waitMs); // the agent's pid not bound yet
    if (!this.tree(pid)) return { ok: false, reason: "not-the-agent" };
    if (this.live !== undefined) return { ok: false, reason: "in-use" };
    this.live = ++this.seq;
    return { ok: true, sessionId, connection: this.live };
  }
  release(_sessionId: string, connection: number): void { this.released.push(connection); if (this.live === connection) this.live = undefined; }
  onRevoke(fn: (e: { sessionId: string; connection?: number }) => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  revoke(): void { const c = this.live; this.live = undefined; for (const fn of this.listeners) fn({ sessionId: this.session, ...(c === undefined ? {} : { connection: c }) }); }
}


/** Waits until `check` holds, looking again each tick, for at most `ms` (what the server does on its own turn: a closed
 *  connection let go of, an event sent on another connection). Never a fixed sleep. */
async function settled(check: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("not settled in time");
    await new Promise((r) => setImmediate(r));
  }
}
describe("MOSS connections (C-M1)", () => {
  let stop: (() => void) | undefined;
  afterEach(() => { stop?.(); stop = undefined; });

  async function boot(opts: { earlyList?: boolean; peer?: PeerFacts; realPeer?: boolean; bridge?: FakeBridgeTokens; heartbeat?: { intervalMs: number; timeoutMs?: number; now?: () => number }; acceptUpdateExit?: () => boolean; pagesProgramChanged?: () => void; appPeer?: AppPeerCheck | "default"; grants?: Record<string, string[]>; records?: Record<string, { enabled: boolean; state: PluginState; granted: string[] }> } = {}) {
    // A plugin's record as the registry holds it (on and running unless a test says otherwise), read on every call.
    const records = opts.records ?? Object.fromEntries(Object.entries(opts.grants ?? {}).map(([id, granted]) => [id, { enabled: true, state: "running" as PluginState, granted }]));
    const home = mkdtempSync(join(tmpdir(), "moss-conns-"));
    const store = new SessionStore(home);
    const socketPath = resolveEndpoint(join(home, "run")).path;
    mkdirSync(join(home, "run"), { recursive: true });
    const authority = new TokenAuthority(new FileSecretStore(join(home, "secrets.json")));
    const legacy = await authority.ensureTokens();
    const appToken = "a".repeat(43);
    const tokens = new MossTokens({ appToken, verifyCli: (t) => authority.verify("harness", t) });
    const processes = new SessionProcesses();
    let peer = opts.peer ?? outside;
    const stops: string[] = [];
    const quits: Array<{ reason: string; to: readonly string[] }> = [];
    let moss!: ReturnType<typeof createMossServer>;
    const pair = new DaemonPair({
      now: () => Date.now(), after: (ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
      startApp: async () => "started", stopDaemon: (why) => { stops.push(why); },
      tellAppQuit: (reason, to) => { quits.push({ reason, to }); moss.tellAppQuit(reason, to); },
    }, { desktop: true, graceMs: 60_000 });
    const killed: number[] = [];
    const killedVia: Array<PeerHandle | undefined> = [];
    const calls: Array<{ method: string; sessionId: string; params?: unknown }> = [];
    const bridge = opts.bridge ? {
      gate: opts.bridge,
      sessionInfo: (id: string) => (id === "s-agent" ? { bot: "alpha" } : undefined),
    } : undefined;
    const bridgeHandlers = bridgeMethodHandlers({
      tools: async (sessionId) => { calls.push({ method: "bridge.tools", sessionId }); return { tools: [], instructions: "hi" }; },
      call: async (sessionId, c) => { calls.push({ method: "bridge.call", sessionId, params: c }); return { content: [], isError: false }; },
      sendMessage: async (sessionId, m) => { calls.push({ method: "bridge.sendMessage", sessionId, params: m }); },
      glossary: async (sessionId, q) => { calls.push({ method: "glossary.query", sessionId, params: q }); return { results: [], loaded: [] }; },
    });
    // A lane's handlers in D's shape (bots/rpc.ts): session.attach streams, session.detach stops, and
    // session.list refuses with a MethodError.
    const unfollowed: string[] = [];
    // Two code sessions and a bot's conversation with its agent, each pair having talked.
    const linkGraph = new EngineSessionGraph(() => 1);
    linkGraph.started("s_a", "coding", { kind: "user" });
    linkGraph.started("s_b", "coding", { kind: "user" });
    linkGraph.started("b_moss", "bot", { kind: "user" }, "moss");
    linkGraph.started("agent_1", "agent", { kind: "bot", bot: "moss", session: "b_moss" }, "moss");
    linkGraph.link("s_a", "s_b", "message");
    linkGraph.link("b_moss", "agent_1", "spawn");
    linkGraph.link("agent_1", "b_moss", "report");
    const laneHandlers = laneMethodHandlers({
      "session.attach": handler(SESSIONS_METHODS.sessionAttach, (p, ctx) => {
        calls.push({ method: "session.attach", sessionId: p.id, params: ctx.caller });
        ctx.stream!.follows.set(p.id, () => { unfollowed.push(p.id); });
        ctx.stream!.send({ type: "text_delta", seq: 3, sessionId: p.id, ts: 1, delta: "hi" });
        return { lastSeq: 3 };
      }),
      "session.list": handler(SESSIONS_METHODS.sessionList, () => { throw new MethodError(MOSS_ERR.NOT_THE_USER, "only the user can list", { why: "test" }); }),
      // The session graph's record of links (§9.5), read as the real handler reads it (bots/rpc.ts): the caller's grants.
      "session.links": handler(SESSIONS_METHODS.sessionLinks, (p, ctx) => linkGraph.links(
        ctx.caller.kind === "user" ? { kind: "user" } : { kind: "plugin", capabilities: ctx.caller.kind === "plugin" ? grantsInForce(records[ctx.caller.pluginId]) : [] }, p.since)),
      "session.interrupt": handler(SESSIONS_METHODS.sessionInterrupt, (p, ctx) => { calls.push({ method: "session.interrupt", sessionId: p.id, params: ctx.caller }); return { ok: true as const }; }),
      "routine.get": handler(SESSIONS_METHODS.routineGet, (p, ctx) => { calls.push({ method: "routine.get", sessionId: p.id, params: ctx.caller }); throw new MethodError(ERR.NOT_FOUND, "no such routine (the handler was reached)"); }),
      // B: `command.run`, its args checked against the command's schema before the handler runs.
      ...commandMethods({
        registry: { get: ((id: string) => records[id]) as never, entries: ((point: string) => point !== "commands" ? [] : [{
          point: "commands", pluginId: "tarot", ref: "commands/0", entryId: "tarot.draw", state: "active",
          value: { name: "draw", description: "Draw", handler: "draw", args: { type: "object", required: ["cards"], properties: { cards: { type: "integer", minimum: 1, maximum: 3 } } } },
        }]) as never },
        host: { invoke: async <R>(req: { handler: string; args: unknown; caller: unknown }) => { calls.push({ method: "command.run", sessionId: req.handler, params: { args: req.args, caller: req.caller } }); return { drawn: req.args } as R; } },
      }),
    });
    // The test process says hello as the app: no peer-image check unless a test asks for one (`opts.appPeer`).
    const logs: string[] = [];
    const appPeer = opts.appPeer === "default" ? {} : { appPeer: opts.appPeer ?? ("none" as const) };
    if (opts.earlyList) delete laneHandlers["session.list"];
    moss = createMossServer({ tokens, processes, serverVersion: "test", deviceId: "d".repeat(32), pair, appToken, ...appPeer,
      ...(opts.earlyList ? { lateDoors: async () => { await Bun.sleep(10); }, restoredList: { ready: Promise.resolve(), current: () => () => ({ sessions: [] }) } } : {}),
      ...(opts.grants || opts.records ? { pluginCapabilities: (id: string) => grantsInForce(records[id]) } : {}),
      hostPidOf: (hp) => (hp === "shared" ? PEER_PID : undefined), linkPid: () => PEER_PID,
      ...(opts.realPeer ? {} : { probe: () => peer }), ...(bridge ? { bridge } : {}), handlers: { ...bridgeHandlers, ...laneHandlers, "app.capture": appCaptureHandler({ connections: () => moss.connections(), ask: (conn, method, params, ms) => moss.ask(conn, method, params, ms) }), ...appOpenHandlers({ connections: () => moss.connections(), ask: (conn, method, params, ms) => moss.ask(conn, method, params, ms) }) },
      ...(opts.heartbeat ? { heartbeat: opts.heartbeat } : {}), ...(opts.acceptUpdateExit ? { acceptUpdateExit: opts.acceptUpdateExit } : {}), ...(opts.pagesProgramChanged ? { pagesProgramChanged: opts.pagesProgramChanged } : {}), killApp: (pid, handle) => { killed.push(pid); killedVia.push(handle); }, log: (l) => logs.push(l) });
    const server = startIpcServer({ socketPath, serverVersion: "test", tokens: authority, store, mossConnections: moss });
    stop = () => { moss.dispose(); pair.dispose(); server.stop(); store.close(); };
    return { logs, socketPath, appToken, legacy, tokens, processes, pair, stops, quits, killed, killedVia, calls, unfollowed, moss, setPeer: (p: PeerFacts) => { peer = p; } };
  }

  test("the restored list answers the app's coding list while a mixed list waits for the full service", async () => {
    const b = await boot({ earlyList: true });
    const c = await Client.connect(b.socketPath);
    await c.hello("app", b.appToken, { features: ["app.show", "app.quit", "layers"] });
    expect((await c.request("session.list", { kinds: ["coding", "agent"] })).result).toEqual({ sessions: [] });
    expect((await c.request("session.list", { kinds: ["coding", "bot"] })).error.code).toBe(ERR.METHOD_NOT_FOUND);
    expect((await c.request("session.list", {})).error.code).toBe(ERR.METHOD_NOT_FOUND);
    c.close();
  });

  test("command.run over the socket: args that fit reach the handler; args that don't answer invalid_args with the path", async () => {
    const b = await boot();
    const c = await Client.connect(b.socketPath);
    await c.hello("app", b.appToken, { features: ["app.show", "app.quit", "layers"] });
    const ok = await c.request("command.run", { name: "tarot.draw", args: { cards: 2 } });
    expect(ok.result).toEqual({ result: { drawn: { cards: 2 } } });
    expect(b.calls.filter((x) => x.method === "command.run")).toEqual([{ method: "command.run", sessionId: "draw", params: { args: { cards: 2 }, caller: { kind: "user", client: "app" } } }]);
    for (const [args, path, keyword] of [[{ cards: 9 }, "/cards", "maximum"], [{}, "/cards", "required"], [{ cards: 1, note: "private words" }, "/note", "additionalProperties"]] as const) {
      const bad = await c.request("command.run", { name: "tarot.draw", args });
      expect(bad.error).toMatchObject({ code: ERR.INVALID_PARAMS, data: { code: "invalid_args", path, keyword } });
      expect(JSON.stringify(bad.error)).not.toContain("private words");
    }
    expect(b.calls.filter((x) => x.method === "command.run").length).toBe(1);
    const missing = await c.request("command.run", { name: "tarot.nope" });
    expect(missing.error.data).toMatchObject({ code: "not_installed" });
    c.close();
  });

  test("command.run on a plugin's layer connection: another plugin's command only with call:<it>; its own with none", async () => {
    const b = await boot({ grants: { "vn-composer": ["conversation.read"], friend: ["call:tarot"], tarot: [] } });
    const app = await Client.connect(b.socketPath);
    await app.hello("app", b.appToken);
    const layerOf = async (pluginId: string) => {
      const { token } = (await app.request("layer.token", { pluginId })).result;
      const c = await Client.connect(b.socketPath);
      await c.hello("layer", token, { pluginId });
      return c;
    };
    const runs = () => b.calls.filter((x) => x.method === "command.run").map((x) => (x.params as { caller: { pluginId?: string } }).caller.pluginId);
    const vn = await layerOf("vn-composer");
    const refused = await vn.request("command.run", { name: "tarot.draw", args: { cards: 9 } });
    expect(refused.error.data).toMatchObject({ code: "refused" });
    expect(refused.error.message).toContain("call:tarot");
    // Refused before its args are looked at: the args were out of range, and the answer isn't invalid_args.
    expect(runs()).toEqual([]);
    const friend = await layerOf("friend");
    expect((await friend.request("command.run", { name: "tarot.draw", args: { cards: 1 } })).error).toBeUndefined();
    const tarot = await layerOf("tarot");
    expect((await tarot.request("command.run", { name: "tarot.draw", args: { cards: 2 } })).error).toBeUndefined();
    expect(runs()).toEqual(["friend", "tarot"]);
    // The user's own door (the app's connection, the composer's slash menu) is unchanged.
    expect((await app.request("command.run", { name: "tarot.draw", args: { cards: 3 } })).error).toBeUndefined();
    app.close(); vn.close(); friend.close(); tarot.close();
  });

  test("session.links over a layer: a plugin with both reads gets every pair, one with sessions.read only the code sessions' pairs, one with neither is refused", async () => {
    const b = await boot({ grants: { both: ["sessions.read", "conversation.read"], code: ["sessions.read"], bots: ["conversation.read"], neither: ["notify"] } });
    const app = await Client.connect(b.socketPath);
    await app.hello("app", b.appToken);
    const layerOf = async (pluginId: string) => {
      const { token } = (await app.request("layer.token", { pluginId })).result;
      const c = await Client.connect(b.socketPath);
      await c.hello("layer", token, { pluginId });
      return c;
    };
    const pairsOf = (r: { result?: { pairs: { from: { session?: string }; to: { session: string } }[] } }) => (r.result?.pairs ?? []).map((p) => `${p.from.session}>${p.to.session}`).sort();
    const both = await layerOf("both");
    const code = await layerOf("code");
    const bots = await layerOf("bots");
    const neither = await layerOf("neither");
    expect(pairsOf(await both.request("session.links", {}))).toEqual(["agent_1>b_moss", "b_moss>agent_1", "s_a>s_b"]);
    // A bot's agent is a code session, its conversation is not: sessions.read alone hears only the code sessions' pair.
    expect(pairsOf(await code.request("session.links", {}))).toEqual(["s_a>s_b"]);
    expect(pairsOf(await bots.request("session.links", {}))).toEqual([]);
    expect((await neither.request("session.links", {})).error.code).toBe(MOSS_ERR.CAPABILITY_REFUSED);
    expect(pairsOf(await app.request("session.links", {}))).toEqual(["agent_1>b_moss", "b_moss>agent_1", "s_a>s_b"]);
    app.close(); both.close(); code.close(); bots.close(); neither.close();
  });

  test("a layer's method that names a capability is refused, before its handler, for a plugin whose OK doesn't grant it", async () => {
    const b = await boot({ grants: { "vn-composer": ["conversation.read"], bare: [] } });
    const app = await Client.connect(b.socketPath);
    await app.hello("app", b.appToken);
    const layerOf = async (pluginId: string) => {
      const { token } = (await app.request("layer.token", { pluginId })).result;
      const c = await Client.connect(b.socketPath);
      await c.hello("layer", token, { pluginId });
      return c;
    };
    const bare = await layerOf("bare");
    const r = await bare.request("session.interrupt", { id: "s_1" });
    // session.interrupt is the user's: refused at the role gate, as before.
    expect(r.error.code).toBe(MOSS_ERR.ROLE_REFUSED);
    const read = await bare.request("session.list", {});
    expect(read.error.code).toBe(MOSS_ERR.CAPABILITY_REFUSED);
    expect(read.error.message).toContain("conversation.read or sessions.read");
    // With the capability the call passes the gate and reaches its handler (here a stand-in that refuses on its own).
    const vn = await layerOf("vn-composer");
    expect((await vn.request("session.list", {})).error.code).toBe(MOSS_ERR.NOT_THE_USER);
    // An unknown plugin (no record) is granted nothing.
    const ghost = await layerOf("ghost");
    expect((await ghost.request("session.list", {})).error.code).toBe(MOSS_ERR.CAPABILITY_REFUSED);
    app.close(); bare.close(); vn.close(); ghost.close();
  });

  test("a plugin that may not run gets nothing on its open layer connection: turned off, stopped, blocked, or waiting for its OK", async () => {
    const records: Record<string, { enabled: boolean; state: PluginState; granted: string[] }> = {
      tarot: { enabled: true, state: "running", granted: ["conversation.read"] },
      friend: { enabled: true, state: "running", granted: ["conversation.read", "call:tarot"] },
    };
    const b = await boot({ records });
    const app = await Client.connect(b.socketPath);
    await app.hello("app", b.appToken);
    const layerOf = async (pluginId: string) => {
      const { token } = (await app.request("layer.token", { pluginId })).result;
      const c = await Client.connect(b.socketPath);
      await c.hello("layer", token, { pluginId });
      return c;
    };
    const tarot = await layerOf("tarot");
    const friend = await layerOf("friend");
    // Running and OK'd: past the gate (the stand-in handler refuses on its own), and friend runs tarot's command.
    expect((await tarot.request("session.list", {})).error.code).toBe(MOSS_ERR.NOT_THE_USER);
    expect((await friend.request("command.run", { name: "tarot.draw", args: { cards: 1 } })).error).toBeUndefined();
    // Each state in which its host half wouldn't run: the frame's connection is still open, and gets nothing.
    for (const [enabled, state] of [[false, "off"], [true, "stopped"], [true, "invalid"], [true, "refused"]] as const) {
      records.tarot = { ...records.tarot!, enabled, state };
      records.friend = { ...records.friend!, enabled, state };
      expect([state, (await tarot.request("session.list", {})).error.code]).toEqual([state, MOSS_ERR.CAPABILITY_REFUSED]);
      expect([state, (await friend.request("command.run", { name: "tarot.draw", args: { cards: 1 } })).error.data]).toEqual([state, expect.objectContaining({ code: "refused" })]);
    }
    // A change waiting for its new OK: what the registry says for its process. Held until the OK (found, nothing granted):
    // nothing. The old version still running on the old OK (an update waiting for its OK): the old grant.
    records.tarot = { enabled: true, state: "found", granted: [] };
    expect((await tarot.request("session.list", {})).error.code).toBe(MOSS_ERR.CAPABILITY_REFUSED);
    records.tarot = { enabled: true, state: "running", granted: ["conversation.read"] };
    expect((await tarot.request("session.list", {})).error.code).toBe(MOSS_ERR.NOT_THE_USER);
    app.close(); tarot.close(); friend.close();
  });

  test("the app says hello with this run's token and counts as the user", async () => {
    const b = await boot();
    const c = await Client.connect(b.socketPath);
    const r = await c.hello("app", b.appToken, { features: ["app.show", "app.quit", "layers"] });
    expect(r.error).toBeUndefined();
    expect(r.result).toMatchObject({ ok: true, protocolVersion: 1, caller: { kind: "user", client: "app" }, device: "d".repeat(32) });
    expect(b.pair.status().appConnected).toBe(true);
    const s = await c.request("pair.status", {});
    expect(s.result).toEqual({ bots: [], routines: 0, agents: 0, canHandOver: false, safeMode: false });
    c.close();
  });

  test("a window-only method (routine.get, routine.edit) is refused to the host, which is also an app and the user, and reaches the handler from a window", async () => {
    const b = await boot();
    const host = await Client.connect(b.socketPath);
    expect((await host.hello("app", b.appToken, { surface: "host" })).result?.surface).toBe("host");
    const before = b.calls.filter((c) => c.method === "routine.get").length;
    for (const method of ["routine.get", "routine.create", "routine.edit", "routine.remove"]) {
      const r = await host.request(method, method === "routine.create" ? { bot: "alpha", name: "Brief", schedule: "every 1d", instructions: "Do it." } : method === "routine.get" ? { bot: "alpha", id: "r_abcdefgh" } : { bot: "alpha", id: "r_abcdefgh", patch: { paused: true } });
      expect(r.error).toMatchObject({ code: MOSS_ERR.NOT_THE_USER });
      expect(String(r.error?.message)).toContain("the host draws only on the screen");
    }
    expect(b.calls.filter((c) => c.method === "routine.get").length).toBe(before);
    for (const surface of ["moss", "code"] as const) {
      const w = await Client.connect(b.socketPath);
      expect((await w.hello("app", b.appToken, { surface })).result?.surface).toBe(surface);
      const r = await w.request("routine.get", { bot: "alpha", id: "r_abcdefgh" });
      expect(r.error).toMatchObject({ code: ERR.NOT_FOUND });
      w.close();
    }
    expect(b.calls.filter((c) => c.method === "routine.get").length).toBe(before + 2);
    host.close();
  });

  test("an app hello's surface (spec revision 19, G1): absent is code, with today's mounts; one live host; app role only", async () => {
    const b = await boot();
    const code = await Client.connect(b.socketPath);
    const r = await code.hello("app", b.appToken);
    expect(r.result).toMatchObject({ surface: "code", mount: { surface: "code", browserPages: true } });
    expect(r.result.mount.points).toContain("app.surface");
    const host = await Client.connect(b.socketPath);
    expect((await host.hello("app", b.appToken, { surface: "host" })).result).toMatchObject({ surface: "host", mount: { surface: "host", points: ["themes", "locales", "app.surface", "app.background", "app.tray"] } });
    const second = await Client.connect(b.socketPath);
    const refused = await second.hello("app", b.appToken, { surface: "host" });
    expect(refused.error).toMatchObject({ code: MOSS_ERR.SURFACE_REFUSED, data: { reason: "second-host", surface: "host" } });
    const moss = await Client.connect(b.socketPath);
    expect((await moss.hello("app", b.appToken, { surface: "moss" })).result).toMatchObject({ surface: "moss", mount: { points: [], places: [] } });
    const cli = await Client.connect(b.socketPath);
    expect((await cli.hello("cli", b.legacy.harness, { surface: "code" })).error).toMatchObject({ code: MOSS_ERR.SURFACE_REFUSED, data: { reason: "not-app" } });
    // The host's connection closes: a new host may say hello.
    host.close();
    await Bun.sleep(50);
    const again = await Client.connect(b.socketPath);
    expect((await again.hello("app", b.appToken, { surface: "host" })).result?.surface).toBe("host");
    for (const c of [code, second, moss, cli, again]) c.close();
  });

  test("lane RT: the signed program wins over the hello's word; presence from a window program places a card; the pair is MOSS Code's alone", async () => {
    // A peer check that names MOSS (macOS's signed identity), for this test's own process.
    let signedAs: "moss" | "code" | "host" | false = "moss";
    const b = await boot({ appPeer: () => signedAs });
    const asCode = await Client.connect(b.socketPath);
    // Signed as MOSS, saying it is MOSS Code's window (or the host): refused.
    expect((await asCode.hello("app", b.appToken)).error).toMatchObject({ code: MOSS_ERR.SURFACE_REFUSED, data: { reason: "program-mismatch", surface: "code" } });
    const asHost = await Client.connect(b.socketPath);
    expect((await asHost.hello("app", b.appToken, { surface: "host" })).error).toMatchObject({ data: { reason: "program-mismatch" } });
    const moss = await Client.connect(b.socketPath);
    expect((await moss.hello("app", b.appToken, { surface: "moss" })).result).toMatchObject({ surface: "moss" });
    // MOSS's window is not the pair's app: no beat, no `pair.appConnected`, never killed as a hung app.
    expect(b.pair.status().appConnected).toBe(false);
    // Its single answer key is MOSS Code's: refused before any handler.
    expect((await moss.request("device.answerKey.set", { publicKey: "AAAA", held: "app-keychain", signature: "AAAA" })).error.code).toBe(MOSS_ERR.NOT_THE_USER);
    // No window and no island drawer yet: a card would be elsewhere; MOSS's window reports, focused on bot A.
    await moss.request("events.subscribe", { areas: ["surfaces"] });
    const report = await moss.request("presence.report", { windows: [{ window: "moss", focused: true, visible: true, showing: { kind: "bot", id: "bot-a" } }] });
    expect(report.result).toEqual({ ttlMs: PRESENCE_TTL_MS });
    b.moss.surfaces.router.pending({ id: "card_aaaaaa", bot: "bot-b" });
    b.moss.surfaces.router.pending({ id: "card_bbbbbb", bot: "bot-a" });
    expect((await moss.request("card.placement", {})).result.placements).toEqual([
      { card: "card_aaaaaa", place: { kind: "strip", program: "moss", window: "moss" } },
      { card: "card_bbbbbb", place: { kind: "conversation", program: "moss", window: "moss" } },
    ]);
    expect((await moss.request("card.placement", { ids: ["card_bbbbbb"] })).result.placements.length).toBe(1);
    // Signed as MOSS Code, today's app: the pair's, and it draws the island; the host has no windows to report.
    signedAs = "code";
    const code = await Client.connect(b.socketPath);
    expect((await code.hello("app", b.appToken)).result).toMatchObject({ surface: "code" });
    expect(b.pair.status().appConnected).toBe(true);
    signedAs = "host";
    const host = await Client.connect(b.socketPath);
    expect((await host.hello("app", b.appToken, { surface: "host" })).result).toMatchObject({ surface: "host" });
    expect((await host.request("presence.report", { windows: [] })).error.code).toBe(MOSS_ERR.SURFACE_REFUSED);
    // MOSS's window goes: its report with it; the cards move to the island (drawn by MOSS Code's window today), heard.
    moss.close();
    // The server lets go of the closed connection on its own turn: wait for that, not for a time.
    await settled(() => b.moss.surfaces.router.placementOf("card_aaaaaa")?.kind === "island");
    expect(b.moss.surfaces.router.placementOf("card_aaaaaa")).toEqual({ kind: "island" });
    await code.request("events.subscribe", { areas: ["surfaces"] });
    await code.request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: { kind: "session", id: "s_1" } }] });
    // The moves were written before the report's answer: nothing to wait for.
    const placed = code.fromDaemon.filter((m) => m.method === "core.event" && m.params?.type === "card_placed").map((m) => [m.params.card, m.params.place.kind, m.params.before?.kind]);
    // First what was there when it subscribed (each card's place, told to it alone), then the moves its report made.
    expect(placed).toEqual([["card_aaaaaa", "island", undefined], ["card_bbbbbb", "island", undefined], ["card_aaaaaa", "strip", "island"], ["card_bbbbbb", "strip", "island"]]);
    for (const c of [asCode, asHost, code, host]) c.close();
  });

  test("lane RT: a presence report's own card_placed reaches the window before the report's answer (a press made then reads it)", async () => {
    const b = await boot();
    const code = await Client.connect(b.socketPath);
    await code.hello("app", b.appToken);
    await code.request("events.subscribe", { areas: ["surfaces"] });
    b.moss.surfaces.router.pending({ id: "card_aaaaaa", bot: "alpha" });
    // The pending card's own `card_placed` is written at once; a round trip on the same connection comes back after it.
    await code.request("card.placement", {});
    const before = code.fromDaemon.length;
    const r = await code.request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: { kind: "bot", id: "alpha" } }] });
    expect(r.result).toEqual({ ttlMs: PRESENCE_TTL_MS });
    // No wait: the move was written on the connection before the answer.
    const moved = code.fromDaemon.slice(before).filter((m) => m.method === "core.event" && m.params?.type === "card_placed").map((m) => m.params.place);
    expect(moved).toEqual([{ kind: "conversation", program: "code", window: "main" }]);
    code.close();
  });

  test("lane RT: a connection that subscribes after a card was raised and placed is told both, before the subscription's answer", async () => {
    const b = await boot();
    const card = { id: "card_bbbbbb", hash: "b".repeat(64), kind: "tool", computer: "Studio", origin: "user", issuedAt: 1, expiresAt: null, fields: { title: { type: "text", text: "Run a command?" } }, options: [{ id: "allow_once", kind: "approve", label: "Allow" }, { id: "deny", kind: "deny", label: "Deny" }] };
    b.moss.pendingCards = () => [card as never];
    b.moss.surfaces.router.pending({ id: "card_bbbbbb" });
    const code = await Client.connect(b.socketPath);
    await code.hello("app", b.appToken);
    const before = code.fromDaemon.length;
    const r = await code.request("events.subscribe", { areas: ["approvals", "surfaces"] });
    expect(r.result).toEqual({ ok: true });
    // No wait: both were written on this connection before the answer.
    const told = code.fromDaemon.slice(before).filter((m) => m.method === "core.event").map((m) => [m.params?.type, m.params?.card?.id ?? m.params?.card]);
    expect(told).toEqual([["card_requested", "card_bbbbbb"], ["card_placed", "card_bbbbbb"]]);
    // Subscribing again to an area it follows tells nothing again.
    const again = code.fromDaemon.length;
    await code.request("events.subscribe", { areas: ["approvals", "surfaces"] });
    expect(code.fromDaemon.slice(again).filter((m) => m.method === "core.event")).toEqual([]);
    code.close();
  });

  test("lane RT: an older second copy of a window program is told to go; an older newcomer is refused", async () => {
    const b = await boot();
    const a = await Client.connect(b.socketPath);
    expect((await a.hello("app", b.appToken, { surface: "moss", release: "1.111.1" })).result).toMatchObject({ surface: "moss" });
    const older = await Client.connect(b.socketPath);
    expect((await older.hello("app", b.appToken, { surface: "moss", release: "1.111.0" })).error).toMatchObject({ code: MOSS_ERR.SURFACE_REFUSED, data: { reason: "older-copy" } });
    const newer = await Client.connect(b.socketPath);
    expect((await newer.hello("app", b.appToken, { surface: "moss", release: "1.111.2" })).result).toMatchObject({ surface: "moss" });
    // Told on another connection: wait until it has come, not for a time.
    await settled(() => a.fromDaemon.some((m) => m.method === "app.quit"));
    expect(a.fromDaemon.filter((m) => m.method === "app.quit").map((m) => m.params)).toEqual([{ reason: "update" }]);
    for (const c of [a, older, newer]) c.close();
  });

  test("a place the engine leads to opens in the newest window that says it opens places, not in an older copy still leaving or a connection with no window", async () => {
    const b = await boot();
    const shown: string[] = [];
    const windowOf = async (name: string, extra: Record<string, unknown>) => {
      const c = await Client.connect(b.socketPath);
      c.answers["app.show"] = (p) => { shown.push(`${name} ${p.what.section}`); return { ok: true }; };
      expect((await c.hello("app", b.appToken, { surface: "moss", ...extra })).error).toBeUndefined();
      return c;
    };
    const plain = await windowOf("no window", { features: ["app.quit"] });
    const older = await windowOf("older", { features: ["app.quit", "app.show"], release: "1.111.1" });
    const newer = await windowOf("newer", { features: ["app.quit", "app.show"], release: "1.111.2" });
    const later = await windowOf("no window, later", { features: ["app.quit"] });
    await b.moss.openPlace("moss", { kind: "settings", section: "plugins", item: "plugin:moss/google." });
    expect(shown).toEqual(["newer plugins"]);
    for (const c of [plain, older, newer, later]) c.close();
  });

  // The peer-image check over a real socket (macOS): the server's default checks the connection's audit token against
  // the profile's MOSS app, and this test's own process (bun) isn't it. A check against bun's own signature (the
  // requirement alone: bun's entitlements open it, so the hardened check refuses it too) lets the same hello in, so
  // the refusal is the check's, not a token that couldn't be read.
  const bunSigner = onDarwin ? /^TeamIdentifier=(\w+)$/m.exec(spawnSync("codesign", ["-dv", process.execPath], { encoding: "utf8" }).stderr ?? "")?.[1] : undefined;
  darwinTest("macOS: the default app check refuses a peer that isn't the signed MOSS app; its own signature's requirement lets it in", async () => {
    const def = await boot({ realPeer: true, appPeer: "default" });
    const c = await Client.connect(def.socketPath);
    const r = await c.hello("app", def.appToken, { features: ["app.show", "app.quit"] });
    expect(r.error?.code).toBe(MOSS_ERR.PROCESS_REFUSED);
    expect(def.pair.status().appConnected).toBe(false);
    c.close();
    stop?.();
    if (bunSigner === undefined || bunSigner === "not set") return; // a Bun built locally carries no team to check
    const req = `identifier "bun" and anchor apple generic and certificate leaf[subject.OU] = "${bunSigner}"`;
    const hardened = await boot({ realPeer: true, appPeer: appPeerByRequirement(req) });
    const h = await Client.connect(hardened.socketPath);
    expect((await h.hello("app", hardened.appToken, { features: ["app.show"] })).error?.code).toBe(MOSS_ERR.PROCESS_REFUSED);
    h.close();
    stop?.();
    const own = await boot({ realPeer: true, appPeer: (peer) => auditTokenSatisfies(peer.handle?.auditToken, req, { hardened: false }) });
    const ok = await Client.connect(own.socketPath);
    const r2 = await ok.hello("app", own.appToken, { features: ["app.show", "app.quit"] });
    expect(r2.error).toBeUndefined();
    expect(r2.result).toMatchObject({ ok: true, caller: { kind: "user", client: "app" } });
    ok.close();
  });

  test("a wrong token, a sandboxed app, and a v0 hello on the same server", async () => {
    const b = await boot();
    const bad = await Client.connect(b.socketPath);
    expect((await bad.hello("app", "x".repeat(43))).error.code).toBe(ERR.UNAUTHORIZED);
    b.setPeer(fenced);
    const sandboxed = await Client.connect(b.socketPath);
    expect((await sandboxed.hello("app", b.appToken)).error.code).toBe(MOSS_ERR.NOT_THE_USER);
    const legacy = await Client.connect(b.socketPath);
    const r = await legacy.request(METHODS.hello, { protocolVersion: PROTOCOL_VERSION, role: "harness", token: b.legacy.harness, clientName: "old-cli" });
    expect(r.result.ok).toBe(true); // the inherited protocol is untouched
    bad.close(); sandboxed.close(); legacy.close();
  });

  test("the CLI: the user from the terminal; a session's command from inside one; refused when fenced and no one's", async () => {
    const b = await boot();
    const cli = await Client.connect(b.socketPath);
    expect((await cli.hello("cli", b.legacy.harness)).result.caller).toEqual({ kind: "user", client: "cli" });
    b.setPeer(fenced);
    const lost = await Client.connect(b.socketPath);
    expect((await lost.hello("cli", b.legacy.harness)).error.code).toBe(MOSS_ERR.NOT_THE_USER);
    b.processes.add(5150, { sessionId: "s-1", sessionKind: "bot", bot: "alpha" });
    const bots = await Client.connect(b.socketPath);
    const r = await bots.hello("cli", b.legacy.harness);
    expect(r.result.caller).toEqual({ kind: "session", sessionId: "s-1", sessionKind: "bot", bot: "alpha" });
    expect((await bots.request("pair.quit", { handOver: false })).error.code).toBe(MOSS_ERR.NOT_THE_USER); // userOnly
    expect(b.stops).toHaveLength(0);
    cli.close(); lost.close(); bots.close();
  });

  test("app.capture: the user's CLI gets the app's own picture; a bot's session, the app's role, a layer and an app that left are refused", async () => {
    const b = await boot();
    const app = await Client.connect(b.socketPath);
    const asked: unknown[] = [];
    const shot = { windows: [{ name: "main", bounds: { x: 0, y: 0, width: 4, height: 2 }, scale: 2, visible: true, drawn: true, png: "iVBORw0KGgo=", pixels: { width: 8, height: 4 }, views: [] }] };
    app.answers["app.window.capture"] = (p) => { asked.push(p); return shot; };
    await app.hello("app", b.appToken, { features: ["app.show", "app.quit", "layers", "app.capture"] });
    const cli = await Client.connect(b.socketPath);
    await cli.hello("cli", b.legacy.harness);
    const ok = await cli.request("app.capture", { window: "main", frames: true });
    expect(ok.result).toEqual(shot);
    expect(asked).toEqual([{ window: "main", frames: true }]);
    // The app's own role may not ask it (the method is the CLI's), nor a layer.
    expect((await app.request("app.capture", { window: "main" })).error.code).toBe(MOSS_ERR.ROLE_REFUSED);
    const { token } = (await app.request("layer.token", { pluginId: "vn-composer" })).result;
    const layer = await Client.connect(b.socketPath);
    await layer.hello("layer", token, { pluginId: "vn-composer" });
    expect((await layer.request("app.capture", { window: "main" })).error.code).toBe(MOSS_ERR.ROLE_REFUSED);
    // A bot's session's CLI (a command run inside the session) is not the user.
    b.setPeer(fenced);
    b.processes.add(5150, { sessionId: "s-1", sessionKind: "bot", bot: "alpha" });
    const bots = await Client.connect(b.socketPath);
    expect((await bots.hello("cli", b.legacy.harness)).result.caller.kind).toBe("session");
    expect((await bots.request("app.capture", { window: "main" })).error.code).toBe(MOSS_ERR.NOT_THE_USER);
    expect(asked).toHaveLength(1);
    // The app's error answer comes back as one; an app that leaves while asked, as a retry.
    app.answers["app.window.capture"] = () => ({ error: { code: ERR.NOT_FOUND, message: "no window named nope" } });
    const nope = await cli.request("app.capture", { window: "nope" });
    expect(nope.error).toMatchObject({ code: ERR.NOT_FOUND, message: "no window named nope" });
    delete app.answers["app.window.capture"];
    const waiting = cli.request("app.capture", { window: "main" });
    await Bun.sleep(100);
    app.close();
    expect((await waiting).error.code).toBe(ERR.RETRY);
    expect((await cli.request("app.capture", { window: "main" })).error).toMatchObject({ code: ERR.NOT_FOUND, message: "the app isn't running on this environment" });
    cli.close(); layer.close(); bots.close();
  });

  test("app.open and app.where: the user's CLI moves the app's window and reads where it is; a bot's session and a layer are refused", async () => {
    const b = await boot();
    const app = await Client.connect(b.socketPath);
    const asked: unknown[] = [];
    app.answers["app.window.open"] = (p) => { asked.push(p); return { ...(p.target !== undefined ? { target: p.target } : {}), shown: true, drawn: true, where: { tab: { kind: p.target === "settings" ? "settings" : "bot", id: "alpha" }, side: "bots" }, frames: [] }; };
    await app.hello("app", b.appToken, { features: ["app.show", "app.quit", "layers", "app.capture", "app.open"] });
    const cli = await Client.connect(b.socketPath);
    await cli.hello("cli", b.legacy.harness);
    expect((await cli.request("app.open", { target: "settings", frames: true })).result).toMatchObject({ target: "settings", shown: true, where: { tab: { kind: "settings" } } });
    expect((await cli.request("app.where", {})).result).toMatchObject({ shown: true, where: { tab: { kind: "bot", id: "alpha" } } });
    expect(asked).toEqual([{ target: "settings", frames: true }, {}]);
    const { token } = (await app.request("layer.token", { pluginId: "vn-composer" })).result;
    const layer = await Client.connect(b.socketPath);
    await layer.hello("layer", token, { pluginId: "vn-composer" });
    expect((await layer.request("app.open", { target: "settings" })).error.code).toBe(MOSS_ERR.ROLE_REFUSED);
    b.setPeer(fenced);
    b.processes.add(5150, { sessionId: "s-1", sessionKind: "bot", bot: "alpha" });
    const bots = await Client.connect(b.socketPath);
    await bots.hello("cli", b.legacy.harness);
    expect((await bots.request("app.open", { target: "settings" })).error.code).toBe(MOSS_ERR.NOT_THE_USER);
    expect(asked).toHaveLength(2);
    app.close(); cli.close(); layer.close(); bots.close();
  });

  test("app.capture: an app whose hello doesn't list app.capture is said to be older", async () => {
    const b = await boot();
    const app = await Client.connect(b.socketPath);
    await app.hello("app", b.appToken, { features: ["app.show", "app.quit", "layers"] });
    const cli = await Client.connect(b.socketPath);
    await cli.hello("cli", b.legacy.harness);
    expect((await cli.request("app.capture", { window: "main" })).error.message).toContain("older than app.capture");
    app.close(); cli.close();
  });

  test("roles reach only their own list", async () => {
    const b = await boot();
    const cli = await Client.connect(b.socketPath);
    await cli.hello("cli", b.legacy.harness);
    expect((await cli.request("pair.exiting", { reason: "quit" })).error.code).toBe(MOSS_ERR.ROLE_REFUSED); // the app's
    expect((await cli.request("layer.token", { pluginId: "x" })).error.code).toBe(MOSS_ERR.ROLE_REFUSED);
    expect((await cli.request(METHODS.hello, { protocolVersion: 1, role: "app", token: b.appToken, clientName: "again" })).error.code).toBe(ERR.INVALID_REQUEST);
    cli.close();
  });

  test("layer tokens: minted for the app, bound to one plugin", async () => {
    const b = await boot();
    const app = await Client.connect(b.socketPath);
    await app.hello("app", b.appToken);
    const { token } = (await app.request("layer.token", { pluginId: "vn-composer" })).result;
    const layer = await Client.connect(b.socketPath);
    const other = await Client.connect(b.socketPath);
    expect((await other.hello("layer", token, { pluginId: "someone-else" })).error.code).toBe(ERR.UNAUTHORIZED);
    expect((await layer.hello("layer", token, { pluginId: "vn-composer" })).result.caller).toEqual({ kind: "plugin", pluginId: "vn-composer" });
    app.close(); layer.close(); other.close();
  });

  test("plugin-host: the token is its process's, and the peer must be the process the daemon started (both pids)", async () => {
    const b = await boot();
    const shared = b.tokens.mint({ role: "plugin-host", hostProcess: "shared" });
    const c = await Client.connect(b.socketPath);
    expect((await c.hello("plugin-host", shared, { hostProcess: "moss" })).error.code).toBe(MOSS_ERR.PROCESS_REFUSED);
    const d = await Client.connect(b.socketPath);
    expect((await d.hello("plugin-host", shared, { hostProcess: "shared" })).result.caller.kind).toBe("plugin");
    expect(b.moss.connections().find((x) => x.role === "plugin-host")?.hostProcess).toEqual({ hostProcess: "shared" });
    b.setPeer({ ...outside, pid: null, floor: "fenced" }); // the peer's pid unknown
    const e = await Client.connect(b.socketPath);
    expect((await e.hello("plugin-host", shared, { hostProcess: "shared" })).error.code).toBe(MOSS_ERR.PROCESS_REFUSED);
    b.setPeer(outside);
    const own = b.tokens.mint({ role: "plugin-host", hostProcess: "own", pluginId: "luna" }); // no pid recorded for it
    const f = await Client.connect(b.socketPath);
    expect((await f.hello("plugin-host", own, { hostProcess: "own", pluginId: "luna" })).error.code).toBe(MOSS_ERR.PROCESS_REFUSED);
    c.close(); d.close(); e.close(); f.close();
  });

  test("peer: another environment is always fenced, and comes only from the link sidecar's process", async () => {
    const b = await boot();
    const t = b.tokens.mint({ role: "peer", device: "e".repeat(32) });
    const c = await Client.connect(b.socketPath);
    expect((await c.hello("peer", t, { device: "e".repeat(32) })).result.caller).toEqual({ kind: "peer", device: "e".repeat(32) });
    b.setPeer({ ...outside, pid: 6161 }); // not the sidecar
    const r = b.tokens.mint({ role: "remote", device: "f".repeat(32) });
    const d = await Client.connect(b.socketPath);
    expect((await d.hello("remote", r, { device: "f".repeat(32) })).error.code).toBe(MOSS_ERR.PROCESS_REFUSED);
    c.close(); d.close();
  });

  test("B1: a process the daemon started is never the user or the app, by its parents or the probe's verdict", async () => {
    const b = await boot();
    b.setPeer({ ...outside, pid: 777, ancestors: [process.pid, 1] }); // the reviewer's probe: the daemon among its parents
    const c = await Client.connect(b.socketPath);
    expect((await c.hello("app", b.appToken)).error.code).toBe(MOSS_ERR.NOT_THE_USER);
    b.setPeer({ ...outside, spawnedByDaemon: true }); // a double fork the OS still ties to the daemon
    const d = await Client.connect(b.socketPath);
    expect((await d.hello("cli", b.legacy.harness)).error.code).toBe(MOSS_ERR.NOT_THE_USER);
    c.close(); d.close();
  });

  test("B1 for real: a child of this process that says hello as the app is refused", async () => {
    const b = await boot({ realPeer: true });
    const script = `const s = await Bun.connect({ unix: ${JSON.stringify(b.socketPath)}, socket: { data(_s, d) { console.log(new TextDecoder().decode(d).trim()); process.exit(0); } } });
      s.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "protocol.hello", params: { protocolVersion: ${MOSS_PROTOCOL_VERSION}, role: "app", token: ${JSON.stringify(b.appToken)}, clientName: "child" } }) + "\\n");`;
    const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
    const out = await new Response(child.stdout).text();
    await child.exited;
    expect(JSON.parse(out.trim().split("\n")[0]!).error.code).toBe(MOSS_ERR.NOT_THE_USER);
  });

  test("S3: protocol.prove before the hello, bound to this connection's pid", async () => {
    const b = await boot();
    const c = await Client.connect(b.socketPath);
    const nonce = "n".repeat(32);
    const r = (await c.request("protocol.prove", { nonce })).result;
    expect(r.pid).toBe(PEER_PID);
    expect(checkDaemonProof(b.appToken, nonce, r.proof, PEER_PID)).toBe(true);
    expect(checkDaemonProof(b.appToken, nonce, r.proof, process.pid)).toBe(false);
    expect((await c.request("protocol.prove", { nonce: "short" })).error.code).toBe(ERR.INVALID_PARAMS);
    expect((await c.hello("app", b.appToken)).result.ok).toBe(true); // then the hello, on the same connection
    expect((await c.request("protocol.prove", { nonce })).error).toBeDefined(); // only before it
    c.close();
  });

  test("the pair: the app's pair.quit stops the daemon once it has gone, with no app.quit back; the CLI's tells the app", async () => {
    const b = await boot();
    const app = await Client.connect(b.socketPath);
    await app.hello("app", b.appToken, { features: ["app.quit"] });
    expect((await app.request("pair.quit", { handOver: false })).result).toEqual({ ok: true });
    expect(b.quits).toHaveLength(0);
    app.close();
    for (let i = 0; i < 100 && b.stops.length === 0; i++) await Bun.sleep(10);
    expect(b.stops).toEqual(["the app went (quit)"]);
  });

  test("the pair: a CLI's pair.quit sends app.quit to the app", async () => {
    const b = await boot();
    const app = await Client.connect(b.socketPath);
    await app.hello("app", b.appToken, { features: ["app.quit"] });
    const cli = await Client.connect(b.socketPath);
    await cli.hello("cli", b.legacy.harness);
    await cli.request("pair.quit", { handOver: false });
    for (let i = 0; i < 100 && app.fromDaemon.length === 0; i++) await Bun.sleep(10);
    expect(app.fromDaemon[0]).toMatchObject({ jsonrpc: "2.0", method: "app.quit", params: { reason: "quit" } });
    app.close(); cli.close();
  });

  test("M-M2: an update's exit only once the update gate is closed and idle; a refused one leaves the pair as it was", async () => {
    let allowed = false;
    const b = await boot({ acceptUpdateExit: () => allowed });
    const app = await Client.connect(b.socketPath);
    await app.hello("app", b.appToken);
    const refused = await app.request("pair.exiting", { reason: "update" });
    expect(refused.error).toMatchObject({ code: ERR.RETRY, data: { code: "update_not_ready" } });
    expect(b.pair.status().stopping).toBeNull();
    allowed = true;
    expect((await app.request("pair.exiting", { reason: "update" })).result).toEqual({ ok: true });
    expect(b.pair.status().stopping).toBe("update");
    app.close();
  });

  for (const surface of ["moss", "code"] as const) test(`an accepted update from ${surface} stops the engine even while the host owns the screen`, async () => {
    let allowed = false;
    const b = await boot({ acceptUpdateExit: () => allowed });
    const app = await Client.connect(b.socketPath);
    await app.hello("app", b.appToken, { surface });
    b.moss.hostScreen(true);
    expect(b.pair.status().appConnected).toBe(false);
    expect((await app.request("pair.exiting", { reason: "update" })).error.code).toBe(ERR.RETRY);
    expect(b.stops).toEqual([]);
    allowed = true;
    expect((await app.request("pair.exiting", { reason: "update" })).result).toEqual({ ok: true });
    app.close();
    expect(b.stops).toEqual(["update, no app connected"]);
    expect(b.quits).toEqual([]);
  });

  test("the pair: an app gone without pair.exiting is a crash, restarted", async () => {
    const b = await boot();
    const app = await Client.connect(b.socketPath);
    await app.hello("app", b.appToken);
    app.close();
    for (let i = 0; i < 100 && b.pair.status().startPending === null; i++) await Bun.sleep(10);
    expect(b.pair.status()).toMatchObject({ appConnected: false, crashesInWindow: 1, startPending: "crash" });
  });

  // lane HS (the reviewer's part one): a window the pair took leaves it when a background host takes the screen, so its
  // quitting alone is no crash and is never restarted; when no host owns the screen again it is the pair's app again.
  test("the pair: a window released when a host takes the screen goes with no crash; it rejoins when the host is gone", async () => {
    const b = await boot();
    const app = await Client.connect(b.socketPath);
    await app.hello("app", b.appToken);
    expect(b.pair.status().appConnected).toBe(true);
    b.moss.hostScreen(true);
    expect(b.pair.status().appConnected).toBe(false);
    b.moss.hostScreen(false);
    expect(b.pair.status().appConnected).toBe(true);
    b.moss.hostScreen(true);
    app.close();
    await Bun.sleep(100);
    expect(b.pair.status()).toMatchObject({ appConnected: false, crashesInWindow: 0, startPending: null });
  });

  test("the browser's side hears whenever the program that runs the pages may be another one: an app's hello, and the background part taking or leaving the screen", async () => {
    let heard = 0;
    const b = await boot({ pagesProgramChanged: () => { heard++; } });
    const app = await Client.connect(b.socketPath);
    await app.hello("app", b.appToken);
    expect(heard).toBe(1);
    b.moss.hostScreen(true);
    b.moss.hostScreen(false);
    expect(heard).toBe(3);
    app.close();
  });

  // lane HS: the engine's lifetime with more than one program (the coordinator's four cases).
  describe("the engine's lifetime with MOSS, MOSS Code and the host", () => {
    const settle = () => Bun.sleep(100);
    test("(1) MOSS and MOSS Code both up, no host: MOSS Code's Quit leaves alone; MOSS's close stops nothing; nothing restarts", async () => {
      const b = await boot();
      const code = await Client.connect(b.socketPath);
      await code.hello("app", b.appToken, { surface: "code" });
      const moss = await Client.connect(b.socketPath);
      await moss.hello("app", b.appToken, { surface: "moss" });
      expect((await code.request("pair.quit", { handOver: false })).result).toEqual({ ok: true });
      code.close();
      await settle();
      expect(b.pair.status()).toMatchObject({ stopping: null, startPending: null, crashesInWindow: 0 });
      expect(b.stops).toEqual([]);
      moss.close();
      await settle();
      expect(b.pair.status()).toMatchObject({ stopping: null, startPending: null, crashesInWindow: 0 });
    });
    test("(1) with a host owning the screen: either window going stops nothing and restarts nothing", async () => {
      const b = await boot();
      const code = await Client.connect(b.socketPath);
      await code.hello("app", b.appToken, { surface: "code" });
      const moss = await Client.connect(b.socketPath);
      await moss.hello("app", b.appToken, { surface: "moss" });
      b.moss.hostScreen(true);
      moss.close();
      await settle();
      code.close();
      await settle();
      expect(b.pair.status()).toMatchObject({ appConnected: false, stopping: null, startPending: null, crashesInWindow: 0 });
    });
    test("(2) the last window closes while a host runs: the engine stays (the host's menu stops everything)", async () => {
      const b = await boot();
      const code = await Client.connect(b.socketPath);
      await code.hello("app", b.appToken, { surface: "code" });
      // The host takes the screen (the supervisor's state, as the daemon tells the server): the window leaves the pair.
      b.moss.hostScreen(true);
      code.close();
      await settle();
      expect(b.pair.status()).toMatchObject({ stopping: null, startPending: null });
      expect(b.stops).toEqual([]);
    });
    test("(2) MOSS Code's Quit while a host runs: it says so and goes alone; the engine stays", async () => {
      const b = await boot();
      const code = await Client.connect(b.socketPath);
      await code.hello("app", b.appToken, { surface: "code" });
      b.moss.hostScreen(true);
      expect((await code.request("pair.quit", { handOver: false })).result).toEqual({ ok: true });
      code.close();
      await settle();
      expect(b.pair.status()).toMatchObject({ stopping: null, startPending: null });
      expect(b.stops).toEqual([]);
    });
    test("(3) no host and MOSS Code is the last window: its Quit stops the engine, as today's single app's does", async () => {
      const b = await boot();
      const code = await Client.connect(b.socketPath);
      await code.hello("app", b.appToken, { surface: "code" });
      await code.request("pair.quit", { handOver: false });
      expect(b.pair.status().stopping).toBe("quit");
      code.close();
    });
    test("(3) S8: no host and MOSS is the last window: its Quit stops the engine exactly as MOSS Code's does", async () => {
      const b = await boot();
      const moss = await Client.connect(b.socketPath);
      await moss.hello("app", b.appToken, { surface: "moss" });
      expect((await moss.request("pair.quit", { handOver: false })).result).toEqual({ ok: true });
      expect(b.pair.status().stopping).toBe("quit");
      moss.close();
    });
    test("(3) MOSS's Quit with another window of ours up, or a host owning the screen, stops nothing", async () => {
      const b = await boot();
      const moss = await Client.connect(b.socketPath);
      await moss.hello("app", b.appToken, { surface: "moss" });
      const code = await Client.connect(b.socketPath);
      await code.hello("app", b.appToken, { surface: "code" });
      await moss.request("pair.quit", { handOver: false });
      expect(b.pair.status().stopping).toBeNull();
      code.close();
      await settle();
      b.moss.hostScreen(true);
      await moss.request("pair.quit", { handOver: false });
      expect(b.pair.status().stopping).toBeNull();
      expect(b.stops).toEqual([]);
      moss.close();
    });
    test("S8: MOSS hears the engine gave up on the host (host_changed in the host area, its gaveUp), as MOSS Code does", async () => {
      const b = await boot();
      const moss = await Client.connect(b.socketPath);
      await moss.hello("app", b.appToken, { surface: "moss" });
      await moss.request("events.subscribe", { areas: ["host"] });
      b.moss.coreEvent({ type: "host_changed", state: "absent", crashes: 0, since: 1, gaveUp: true } as Parameters<typeof b.moss.coreEvent>[0]);
      await settle();
      expect(moss.fromDaemon.filter((m) => m.method === "core.event" && m.params?.type === "host_changed").map((m) => [m.params.state, m.params.gaveUp])).toEqual([["absent", true]]);
      moss.close();
    });
    test("(4) an extra app connection that is no window of ours opening and closing never stops the engine", async () => {
      const b = await boot();
      const code = await Client.connect(b.socketPath);
      await code.hello("app", b.appToken, { surface: "code" });
      for (let i = 0; i < 3; i++) {
        const extra = await Client.connect(b.socketPath);
        await extra.hello("app", b.appToken);
        extra.close();
        await settle();
      }
      expect(b.pair.status()).toMatchObject({ appConnected: true, stopping: null, startPending: null, crashesInWindow: 0 });
      code.close();
    });
  });

  // The limit in the two tests that expect an answering app to STAY is above the gap that counts as a sleep (2.02 s at a
  // 20 ms beat), as the real limit (15 s) is above the real gap (10 s): with a shorter one, a stall of this test's own
  // process (a busy runner held it for more than 150 ms twice on 2026-12-06) ended an app that answered every ping.
  test("the heartbeat (R9): an app that answers app.ping stays; one that stops is ended and restarts in safe mode", async () => {
    const b = await boot({ heartbeat: { intervalMs: 20, timeoutMs: 2_500 } });
    const alive = await Client.connect(b.socketPath);
    await alive.hello("app", b.appToken);
    await Bun.sleep(300);
    expect(alive.fromDaemon.filter((m) => m.method === "app.ping").length).toBeGreaterThan(5);
    expect(b.killed).toEqual([]);
    alive.close();
    for (let i = 0; i < 100 && b.pair.status().appConnected; i++) await Bun.sleep(5);

    const hung = await Client.connect(b.socketPath);
    hung.answerPings = false;
    await hung.hello("app", b.appToken);
    for (let i = 0; i < 600 && b.killed.length === 0; i++) await Bun.sleep(10);
    expect(b.killed).toEqual([PEER_PID]); // the peer's pid, from the caller check
    hung.close(); // what the kill does
    for (let i = 0; i < 100 && b.pair.status().appConnected; i++) await Bun.sleep(5);
    expect(b.pair.status().safeMode).toBe(true);
    // One line while the app can still be looked at (half of the way to the end), and one at the end; never twice for one silence.
    expect(b.logs.filter((l) => /has not answered app\.ping for \d+ ms/.test(l))).toHaveLength(1);
    expect(b.logs.filter((l) => /didn't answer app\.ping for 2500 ms/.test(l))).toHaveLength(1);
  }, 20_000);

  test("the heartbeat's own limit is 15 s: an app silent for 14 s stays, and past 15 s it is ended and restarts in safe mode", async () => {
    // No limit given, so the one a real engine has. The clock is this row's alone: a slow runner moves nothing.
    let clock = 1_000_000;
    const b = await boot({ heartbeat: { intervalMs: 20, now: () => clock } });
    const hung = await Client.connect(b.socketPath);
    hung.answerPings = false;
    await hung.hello("app", b.appToken);
    const second = async () => { clock += 1_000; await Bun.sleep(60); };
    for (let i = 0; i < 14; i++) await second();
    expect(b.killed).toEqual([]);
    // (A runner that held the ticks up for three seconds of this clock counts as a sleep, and the count begins again.)
    for (let i = 0; i < 100 && b.killed.length === 0; i++) await second();
    expect(b.killed).toEqual([PEER_PID]);
    expect(b.logs.filter((l) => l.includes("didn't answer app.ping for 15000 ms"))).toHaveLength(1);
    hung.close();
    for (let i = 0; i < 100 && b.pair.status().appConnected; i++) await Bun.sleep(5);
    expect(b.pair.status().safeMode).toBe(true);
  }, 20_000);

  test("the heartbeat: a stall of this process after the half-way line restarts the count but never writes the line again for the same silence", async () => {
    let slept = 0;
    const b = await boot({ heartbeat: { intervalMs: 20, timeoutMs: 1_000, now: () => Date.now() + slept } });
    const hung = await Client.connect(b.socketPath);
    hung.answerPings = false;
    await hung.hello("app", b.appToken);
    const said = () => b.logs.filter((l) => /has not answered app\.ping for \d+ ms/.test(l)).length;
    for (let i = 0; i < 300 && said() === 0; i++) await Bun.sleep(10);
    expect(said()).toBe(1);
    slept += 60_000; // the process was held up: the next tick reads it as a sleep, and the count starts again
    for (let i = 0; i < 300 && b.killed.length === 0; i++) await Bun.sleep(10);
    expect(b.killed).toEqual([PEER_PID]);
    expect(said()).toBe(1);
    hung.close();
    for (let i = 0; i < 100 && b.pair.status().appConnected; i++) await Bun.sleep(5);
  }, 20_000);

  test.if(process.platform === "darwin")("a 1 MB burst to the app goes out in a few turns of the engine's loop, not 8 KiB a turn (macOS)", async () => {
    const b = await boot();
    const app = await Client.connect(b.socketPath);
    await app.hello("app", b.appToken);
    const conn = b.moss.connections().find((c) => c.role === "app")!;
    conn.notify("acceptance.burst", { big: "x".repeat(1_000_000) });
    for (let i = 0; i < 500 && !app.fromDaemon.some((m) => m.method === "acceptance.burst"); i++) await Bun.sleep(5);
    expect(app.fromDaemon.some((m) => m.method === "acceptance.burst")).toBe(true);
    // With macOS's 8 KiB local send buffer this took about 120 drains; each is one turn of the engine's loop.
    expect(conn.outbound!().drains).toBeLessThanOrEqual(8);
    app.close();
  });

  test("the heartbeat: a tick of the engine's that comes late, with every ping answered, writes no silence line for the app", async () => {
    // The engine's own timer held up for less than a sleep (an engine that a busy machine or the OS's timer coalescing ran late): the
    // tick finds the last answer older than half the limit, though the app answered every ping it was sent.
    let late = 0;
    const b = await boot({ heartbeat: { intervalMs: 20, timeoutMs: 3_000, now: () => Date.now() + late } });
    const app = await Client.connect(b.socketPath);
    await app.hello("app", b.appToken);
    // Pings flowing, waited on as the event it is: on a loaded runner the first ticks land well after 100 ms.
    for (let i = 0; i < 300 && app.fromDaemon.filter((m) => m.method === "app.ping").length <= 1; i++) await Bun.sleep(10);
    expect(app.fromDaemon.filter((m) => m.method === "app.ping").length).toBeGreaterThan(1);
    const said = () => b.logs.filter((l) => /has not answered app\.ping for \d+ ms/.test(l));
    // 1.8 s late: past half the limit (1.5 s), short of what counts as a sleep (2.02 s here, 10 s at the real 5 s beat).
    late += 1_800;
    await Bun.sleep(200);
    expect(said()).toEqual([]);
    // An app that really stops answering is still said, and still ended.
    app.answerPings = false;
    for (let i = 0; i < 400 && said().length === 0; i++) await Bun.sleep(10);
    expect(said()).toHaveLength(1);
    expect(said()[0]).toContain("pings unanswered");
    for (let i = 0; i < 400 && b.killed.length === 0; i++) await Bun.sleep(10);
    expect(b.killed).toEqual([PEER_PID]);
    app.close();
    for (let i = 0; i < 100 && b.pair.status().appConnected; i++) await Bun.sleep(5);
  }, 20_000);

  test("the heartbeat after a sleep: the time the environment slept is not the app's silence; a real hang after the wake still ends it", async () => {
    // The daemon's clock, which a sleep moves on while no timer runs.
    let slept = 0;
    const b = await boot({ heartbeat: { intervalMs: 20, timeoutMs: 2_500, now: () => Date.now() + slept } });
    const app = await Client.connect(b.socketPath);
    await app.hello("app", b.appToken);
    // Pings flowing, waited on as the event it is (the same loaded-runner lag as the row above).
    for (let i = 0; i < 300 && app.fromDaemon.filter((m) => m.method === "app.ping").length <= 1; i++) await Bun.sleep(10);
    const before = app.fromDaemon.filter((m) => m.method === "app.ping").length;
    expect(before).toBeGreaterThan(1);
    // A night's sleep: the next tick comes a minute "later", far past the timeout, with no ping sent in between.
    slept += 60_000;
    await Bun.sleep(200);
    expect(b.killed).toEqual([]);
    expect(b.pair.status().safeMode).toBe(false);
    expect(app.fromDaemon.filter((m) => m.method === "app.ping").length).toBeGreaterThan(before); // pinged again after the wake
    // And twice in a row (a Mac wakes every few minutes through a night).
    slept += 60_000;
    await Bun.sleep(100);
    slept += 60_000;
    await Bun.sleep(100);
    expect(b.killed).toEqual([]);
    // An app that really stops answering after the wake is still ended.
    app.answerPings = false;
    for (let i = 0; i < 600 && b.killed.length === 0; i++) await Bun.sleep(10);
    expect(b.killed).toEqual([PEER_PID]);
    app.close();
    for (let i = 0; i < 100 && b.pair.status().appConnected; i++) await Bun.sleep(5);
    expect(b.pair.status().safeMode).toBe(true);
  }, 20_000);

  test("the heartbeat ends the app through its connection's handle, never a pid alone (review S5)", async () => {
    const b = await boot({ heartbeat: { intervalMs: 20, timeoutMs: 100 }, realPeer: true });
    const hung = await Client.connect(b.socketPath);
    hung.answerPings = false;
    await hung.hello("app", b.appToken);
    for (let i = 0; i < 100 && b.killed.length === 0; i++) await Bun.sleep(10);
    expect(b.killed).toEqual([process.pid]); // this test is the app's process here, so the kill is a spy
    const handle = b.killedVia[0];
    expect(handle?.pid).toBe(process.pid);
    if (process.platform === "darwin") expect(handle?.via).toBe("token");
    if (process.platform === "linux") expect(["pidfd", "pid"]).toContain(handle!.via);
    expect(handle?.alive()).toBe(true);
    hung.close();
    for (let i = 0; i < 100 && b.pair.status().appConnected; i++) await Bun.sleep(5);
    if (handle?.via === "pidfd") expect(handle.alive()).toBe(false); // closed with its connection
  });

  test("bridge (K): K's tokens check it with the peer's pid; its four methods only, bound to its session; one live connection", async () => {
    const gate = new FakeBridgeTokens("t".repeat(43), "s-agent", (pid) => pid === PEER_PID);
    const b = await boot({ bridge: gate });
    const c = await Client.connect(b.socketPath);
    const r = await c.hello("bridge", gate.token, { agentSessionId: "s-agent" });
    expect(r.result.caller).toEqual({ kind: "session", sessionId: "s-agent", sessionKind: "agent", bot: "alpha" });
    expect(gate.seen).toEqual([PEER_PID]);
    expect(b.moss.connections().find((x) => x.role === "bridge")?.bridgeConnection).toBe(1); // K's accept's number
    expect((await c.request("bridge.tools", {})).result).toEqual({ tools: [], instructions: "hi" });
    expect((await c.request("bridge.sendMessage", { text: "done" })).result).toEqual({ ok: true });
    expect((await c.request("glossary.query", { query: "x" })).result).toEqual({ results: [], loaded: [] });
    expect(b.calls.map((x) => [x.method, x.sessionId])).toEqual([["bridge.tools", "s-agent"], ["bridge.sendMessage", "s-agent"], ["glossary.query", "s-agent"]]);
    expect((await c.request("pair.status", {})).error.code).toBe(MOSS_ERR.ROLE_REFUSED);

    const second = await Client.connect(b.socketPath);
    expect((await second.hello("bridge", gate.token, { agentSessionId: "s-agent" })).error.code).toBe(MOSS_ERR.ROLE_REFUSED); // in use
    for (let i = 0; i < 100 && !second.closed; i++) await Bun.sleep(5);
    expect(second.closed).toBe(true); // a refused bridge is answered and closed

    c.close();
    for (let i = 0; i < 100 && gate.released.length === 0; i++) await Bun.sleep(5);
    expect(gate.released).toEqual([1]);
    const again = await Client.connect(b.socketPath);
    expect((await again.hello("bridge", gate.token, { agentSessionId: "s-agent" })).result.ok).toBe(true);
    again.close();
  });

  test("bridge (K): a wrong token, another session, a process outside the agent, and a revoked token", async () => {
    const gate = new FakeBridgeTokens("t".repeat(43), "s-agent", (pid) => pid === PEER_PID);
    const b = await boot({ bridge: gate });
    const bad = await Client.connect(b.socketPath);
    expect((await bad.hello("bridge", "x".repeat(43), { agentSessionId: "s-agent" })).error.code).toBe(ERR.UNAUTHORIZED);
    const other = await Client.connect(b.socketPath);
    expect((await other.hello("bridge", gate.token, { agentSessionId: "s-other" })).error.code).toBe(ERR.UNAUTHORIZED);
    b.setPeer(fenced);
    const stranger = await Client.connect(b.socketPath);
    const refused = await stranger.hello("bridge", gate.token, { agentSessionId: "s-agent" });
    expect(refused.error.code).toBe(MOSS_ERR.PROCESS_REFUSED);
    expect(JSON.stringify(refused)).not.toContain(gate.token); // the token never shows
    b.setPeer(outside);
    const live = await Client.connect(b.socketPath);
    expect((await live.hello("bridge", gate.token, { agentSessionId: "s-agent" })).result.ok).toBe(true);
    gate.revoke();
    for (let i = 0; i < 100 && !live.closed; i++) await Bun.sleep(5);
    expect(live.closed).toBe(true);
    bad.close(); other.close(); stranger.close();
  });

  test("bridge (K): a bridge that goes while its check waits gives its connection back", async () => {
    const gate = new FakeBridgeTokens("t".repeat(43), "s-agent", () => true, 150);
    const b = await boot({ bridge: gate });
    const c = await Client.connect(b.socketPath);
    void c.hello("bridge", gate.token, { agentSessionId: "s-agent" });
    await Bun.sleep(30);
    c.close();
    for (let i = 0; i < 100 && gate.released.length === 0; i++) await Bun.sleep(10);
    expect(gate.released).toEqual([1]);
    expect(b.calls).toEqual([]);
  });

  test("bridge (K): the gate gets the kernel's pid for the caller (LOCAL_PEERPID, SO_PEERCRED, the pipe's client pid)", async () => {
    const gate = new FakeBridgeTokens("t".repeat(43), "s-agent", (pid) => pid === process.pid);
    const b = await boot({ bridge: gate, realPeer: true });
    const c = await Client.connect(b.socketPath);
    expect((await c.hello("bridge", gate.token, { agentSessionId: "s-agent" })).result.ok).toBe(true);
    expect(gate.seen).toEqual([process.pid]); // this test process is the client
    c.close();
  });

  test("lane handlers in D's shape: the caller, a session's events as `event`, MethodError's code and data, follows ended at close", async () => {
    const b = await boot();
    const c = await Client.connect(b.socketPath);
    await c.hello("cli", b.legacy.harness);
    expect((await c.request("session.attach", { id: "s-1" })).result).toEqual({ lastSeq: 3 });
    expect(b.calls).toEqual([{ method: "session.attach", sessionId: "s-1", params: { kind: "user", client: "cli" } }]);
    for (let i = 0; i < 100 && c.fromDaemon.length === 0; i++) await Bun.sleep(5);
    expect(c.fromDaemon[0]).toEqual({ jsonrpc: "2.0", method: "event", params: { type: "text_delta", seq: 3, sessionId: "s-1", ts: 1, delta: "hi" } });
    const refused = await c.request("session.list", {});
    expect(refused.error).toEqual({ code: MOSS_ERR.NOT_THE_USER, message: "only the user can list", data: { why: "test" } });
    expect((await c.request("session.attach", { id: 7 })).error.code).toBe(ERR.INVALID_PARAMS);
    c.close();
    for (let i = 0; i < 100 && b.unfollowed.length === 0; i++) await Bun.sleep(5);
    expect(b.unfollowed).toEqual(["s-1"]);
  });

  test("dispatch, for H's peer.call door: the role's list, the peer as the caller, userOnly only with the door's checked answer", async () => {
    const b = await boot();
    const peer = { kind: "peer" as const, device: "e".repeat(32) };
    expect(await b.moss.dispatch("session.attach", { id: "s-2" }, { caller: peer, role: "remote" })).toEqual({ lastSeq: 3 });
    expect(b.calls.at(-1)).toEqual({ method: "session.attach", sessionId: "s-2", params: peer }); // runs as the peer
    expect(b.unfollowed).toEqual(["s-2"]); // nothing to stream to: let go at once
    await expect(b.moss.dispatch("pair.quit", { handOver: false }, { caller: peer, role: "remote" })).rejects.toMatchObject({ code: MOSS_ERR.ROLE_REFUSED });
    await expect(b.moss.dispatch("session.interrupt", { id: "s-2" }, { caller: peer, role: "remote" })).rejects.toMatchObject({ code: MOSS_ERR.NOT_THE_USER });
    const other = { cardId: "card-0", callHash: canonicalCallHash("session.interrupt", { id: "s-3" }) }; // an answer for another call
    await expect(b.moss.dispatch("session.interrupt", { id: "s-2" }, { caller: peer, role: "remote", answer: other })).rejects.toMatchObject({ code: MOSS_ERR.NOT_THE_USER });
    const answer = { cardId: "card-1", callHash: canonicalCallHash("session.interrupt", { id: "s-2" }) };
    expect(await b.moss.dispatch("session.interrupt", { id: "s-2" }, { caller: peer, role: "remote", answer })).toEqual({ ok: true });
    await expect(b.moss.dispatch("session.interrupt", { id: "s-2" }, { caller: peer, role: "remote", answer })).rejects.toMatchObject({ code: MOSS_ERR.NOT_THE_USER }); // once
    expect(b.calls.at(-1)).toEqual({ method: "session.interrupt", sessionId: "s-2", params: peer }); // still the peer, not the user
    expect(b.stops).toEqual([]);
  });
});
