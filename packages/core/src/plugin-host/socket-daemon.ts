// The daemon's end of a plugin's `net.socket` (socket-wire.ts has the messages): one per plugin-host process
// connection, beside `fetchChannel`. The socket is opened through the same router as every plugin-API call (B's gate:
// the plugin is on and running, its OK granted the host) and held here, with every limit: the worker is the plugin's
// code, and is trusted for none.
import { PLUGINS_METHODS, type HostProcess } from "@waifucave/moss-protocol";
import type { HostKeyedSocket } from "@waifucave/clover-provider-runtime";
import { ContractError } from "../contracts/common";
import type { ApiRouter } from "../contracts/plugin-host";
import { handler, type MethodHandler } from "../rpc/handler";
import { fetchFailure } from "./fetch-wire";
import type { InvocationTable } from "./invocations";
import { errorToWire } from "./link";
import { fits, messageCost, messageField, socketLimitsFor, type SocketLimits } from "./socket-wire";
import { endsAnswer } from "@waifucave/moss-plugin-sdk/model-socket";
import { afterRunning, sample, slept } from "../clock/running-time";

export interface SocketChannelOptions {
  process: HostProcess;
  router: ApiRouter;
  invocations: InvocationTable;
  send(method: string, params: unknown): void;
  /** Whether a plugin runs in this connection's process (as `FetchChannelOptions.owns`). */
  owns?: (pluginId: string) => boolean;
  /** Whether a plugin brings models: its sockets then have `MODEL_SOCKET_LIMITS`. */
  models?: (pluginId: string) => boolean;
  /** Tests only: smaller limits. */
  limits?: Partial<SocketLimits>;
  /** Tests only: whether the computer slept since `at` (`slept`). */
  slept?: (at: ReturnType<typeof sample>) => boolean;
}

export interface SocketChannel {
  methods: Record<string, MethodHandler>;
  /** The person replaced or removed the key this plugin's models are reached with, or signed out: a model's connection
   *  keeps the key it opened with, so the idle ones close now and a busy one once its answer is whole. Says how many. */
  keyReplaced(pluginId: string): { closed: number; after: number };
  /** The connection closed: every socket is closed. */
  closeAll(): void;
  readonly open: number;
}

type Closed = Parameters<NonNullable<HostKeyedSocket["onclose"]>>[0];

interface Open {
  pluginId: string;
  /** Its plugin brings models, and what it is held to. */
  models: boolean;
  limits: SocketLimits;
  /** When it last carried a message, either way. */
  heard: ReturnType<typeof sample>;
  /** A model's: a request on it isn't answered whole yet. */
  asked: boolean;
  /** A model's: opened with a key the person has replaced since. It carries no further request. */
  oldKey: boolean;
  /** Ends the opening. */
  abort: AbortController;
  socket?: HostKeyedSocket;
  /** From the plugin, not yet on its way to the server; and what of it the plugin wasn't told of yet. */
  unsent: number;
  owed: number;
  timer?: ReturnType<typeof setInterval>;
  /** To the plugin, not yet taken; and what waits behind it. */
  unread: number;
  queue: (string | Uint8Array)[];
  held: boolean;
  /** The socket ended; told once the plugin has what came before. */
  ended?: Closed;
  leftover?: () => void;
  /** The plugin closed it: it takes nothing more. */
  letGo: boolean;
  done: boolean;
}

export function socketChannel(o: SocketChannelOptions): SocketChannel {
  const limitsOf = (models: boolean): SocketLimits => ({ ...socketLimitsFor(models), ...(o.limits ?? {}) });
  const sleptSince = o.slept ?? slept;
  const M = PLUGINS_METHODS;
  const opens = new Map<string, Open>();

  /** Its slot is free, and nothing more of it is told. */
  const finish = (id: string, s: Open) => {
    s.done = true;
    s.queue = [];
    clearInterval(s.timer);
    s.leftover?.();
    if (opens.get(id) === s) opens.delete(id);
  };

  const tellEnd = (id: string, s: Open, end: Closed) => {
    finish(id, s);
    o.send(M.pluginHostSocketClosed.name, {
      socketId: id, code: end.code, reason: end.reason,
      ...(end.time === true ? { time: true } : {}), ...(end.error !== undefined ? { error: errorToWire(fetchFailure(end.error)) } : {}),
    });
  };

  /** Hands the plugin what fits, and stops reading the server while something waits. */
  const pump = (id: string, s: Open) => {
    while (!s.done && s.queue.length > 0 && fits(s.unread, messageCost(s.queue[0]!), s.limits.window)) {
      const m = s.queue.shift()!;
      s.unread += messageCost(m);
      o.send(M.pluginHostSocketMessage.name, { socketId: id, ...messageField(m) });
    }
    if (s.done) return;
    if (s.ended !== undefined) {
      if (s.queue.length === 0) return tellEnd(id, s, s.ended);
      s.leftover ??= afterRunning(s.limits.leftoverMs, () => {
        if (!s.done) tellEnd(id, s, { ...s.ended!, error: Object.assign(new Error("the socket ended, and the plugin didn't take its last messages"), { code: "idle_timeout" }) as unknown as NonNullable<Closed["error"]> });
      });
      return;
    }
    const hold = s.queue.length > 0;
    if (hold !== s.held) {
      s.held = hold;
      if (hold) s.socket?.pause();
      else s.socket?.resume();
    }
  };

  /** Tells the plugin its messages are on their way, once the connection has room again. */
  const settle = (id: string, s: Open) => {
    if (s.done || s.owed === 0) return;
    if ((s.socket?.waiting ?? 0) >= s.limits.window) {
      s.timer ??= setInterval(() => settle(id, s), 20);
      return;
    }
    clearInterval(s.timer);
    s.timer = undefined;
    const bytes = s.owed;
    s.owed = 0;
    s.unsent -= bytes;
    o.send(M.pluginHostSocketSent.name, { socketId: id, bytes });
  };

  /** Ends a socket whose plugin broke a rule. */
  const cutOff = (id: string, s: Open, why: string) => {
    s.socket?.close(1008, "refused");
    tellEnd(id, s, { code: 1008, reason: why, error: new ContractError("refused", why) as unknown as NonNullable<Closed["error"]> });
  };

  /** Ends a model's connection whose key was replaced, behind what the plugin hasn't taken yet. */
  const letKeyGo = (id: string, s: Open) => {
    if (s.done || s.ended !== undefined) return;
    s.ended = { code: 1001, reason: "the key was replaced" };
    s.socket?.close(1001, "going away");
    pump(id, s);
  };

  const mine = (p: { pluginId: string; socketId: string }): Open | undefined => {
    const s = opens.get(p.socketId);
    return s !== undefined && s.pluginId === p.pluginId && !s.done ? s : undefined;
  };
  const ok = { ok: true as const };

  const methods: Record<string, MethodHandler> = {
    [M.pluginHostSocketOpen.name]: handler(M.pluginHostSocketOpen, async (p) => {
      if (o.owns !== undefined && !o.owns(p.pluginId)) throw new ContractError("refused", `${p.pluginId} doesn't run in this plugin host`);
      if (opens.has(p.socketId)) throw new ContractError("refused", "a socket with this id is open");
      const models = o.models?.(p.pluginId) === true;
      const L = limitsOf(models);
      // A model's adapter takes a refusal for the provider's own and, after two, leaves the provider's WebSocket alone for
      // an hour, for every conversation. This one is MOSS's and over as soon as a socket closes: with the number of a
      // refused sign-in it counts for that one turn alone, which goes as an ordinary request.
      const full = (why: string) => new ContractError("refused", why, models ? { fetch: "refused", status: 403 } : undefined);
      if ([...opens.values()].filter((s) => s.pluginId === p.pluginId).length >= L.perPlugin) throw full(`${p.pluginId} has ${L.perPlugin} sockets open, the most one plugin may`);
      if ([...opens.values()].filter((s) => s.models === models).length >= L.perProcess) throw full(`this plugin host has ${L.perProcess} sockets open, the most one process may`);
      const headerBytes = p.headers.reduce((n, [k, v]) => n + Buffer.byteLength(k) + Buffer.byteLength(v), 0);
      if (headerBytes > L.headerBytes) throw new ContractError("invalid", `a socket's headers are at most ${L.headerBytes} bytes`);
      const caller = o.invocations.callerFor(p.pluginId, p.invocation);
      const s: Open = { pluginId: p.pluginId, models, limits: L, heard: sample(), asked: false, oldKey: false, abort: new AbortController(), unsent: 0, owed: 0, unread: 0, queue: [], held: false, letGo: false, done: false };
      opens.set(p.socketId, s);
      const { auth, bytes, idleTimeoutMs } = p.options ?? {};
      let socket: HostKeyedSocket;
      try {
        socket = (await o.router({
          pluginId: p.pluginId, process: o.process, path: "net.socket", caller,
          args: [
            p.url,
            { headers: Object.fromEntries(p.headers), protocols: p.protocols, signal: s.abort.signal },
            { ...(auth !== undefined ? { auth } : {}), ...(bytes === true ? { bytes } : {}), idleTimeoutMs: Math.min(L.idleMs, idleTimeoutMs ?? L.idleMs) },
          ],
        })) as HostKeyedSocket;
      } catch (err) {
        finish(p.socketId, s);
        throw fetchFailure(err);
      }
      if (s.done || s.letGo) {
        finish(p.socketId, s);
        socket.close();
        throw new ContractError("cancelled", "the plugin let go of the socket");
      }
      s.socket = socket;
      const take = (m: string | Uint8Array) => {
        if (s.done || s.letGo) return;
        s.heard = sample();
        s.queue.push(m);
        pump(p.socketId, s);
        if (!s.asked || typeof m !== "string" || !endsAnswer(m)) return;
        s.asked = false;
        if (s.oldKey) letKeyGo(p.socketId, s);
      };
      socket.onmessage = take;
      socket.onbytes = take;
      // Last: one that spoke and closed before now hands over its words first.
      socket.onclose = (end) => {
        if (s.done) return;
        s.ended ??= end;
        pump(p.socketId, s);
      };
      return { protocol: socket.protocol, ...(models ? { messageBytes: L.messageBytes, heldBytes: L.heldBytes } : {}) };
    }, { link: true }),
    [M.pluginHostSocketSend.name]: handler(M.pluginHostSocketSend, (p) => {
      const s = mine(p);
      const m = p.text ?? p.bytes ?? p.utf8;
      if (s?.socket === undefined || s.letGo || s.ended !== undefined || m === undefined) return ok;
      const L = s.limits;
      const cost = messageCost(m);
      if (cost > L.messageBytes) return cutOff(p.socketId, s, `a message is at most ${L.messageBytes} bytes`), ok;
      if (!fits(s.unsent, cost, L.window)) return cutOff(p.socketId, s, "the plugin sent more at once than its window"), ok;
      if (cost > L.window && [...opens.values()].reduce((n, x) => n + (x.pluginId === s.pluginId ? x.unsent : 0), cost) > L.heldBytes) return cutOff(p.socketId, s, `a plugin's sockets hold at most ${L.heldBytes} bytes at once`), ok;
      // A connection from before the computer slept may be dead without a word: a model's request on it would wait a
      // minute for nothing. It ends here, with nothing sent, and the adapter opens another.
      if (s.models && sleptSince(s.heard)) {
        s.socket.close(1001, "going away");
        tellEnd(p.socketId, s, { code: 1001, reason: "the computer slept" });
        return ok;
      }
      // It was still opening when its key was replaced: as above, nothing is sent with the old one.
      if (s.oldKey && !s.asked) return letKeyGo(p.socketId, s), ok;
      s.heard = sample();
      s.asked = s.models;
      s.unsent += cost;
      s.owed += cost;
      // False: it is closing, which `onclose` tells.
      if (p.utf8 !== undefined) s.socket.send(new TextDecoder().decode(p.utf8));
      else if (typeof m === "string") s.socket.send(m);
      else s.socket.sendBytes(m);
      settle(p.socketId, s);
      return ok;
    }),
    [M.pluginHostSocketRead.name]: handler(M.pluginHostSocketRead, (p) => {
      const s = mine(p);
      if (s === undefined) return ok;
      s.unread = Math.max(0, s.unread - p.bytes);
      pump(p.socketId, s);
      return ok;
    }),
    [M.pluginHostSocketClose.name]: handler(M.pluginHostSocketClose, (p) => {
      const s = mine(p);
      if (s === undefined) return ok;
      s.letGo = true;
      s.queue = [];
      if (s.socket === undefined) s.abort.abort();
      else if (s.ended !== undefined) tellEnd(p.socketId, s, s.ended);
      else s.socket.close(p.code, p.reason);
      return ok;
    }),
  };

  return {
    methods,
    keyReplaced(pluginId) {
      const n = { closed: 0, after: 0 };
      for (const [id, s] of [...opens]) {
        if (s.pluginId !== pluginId || !s.models || s.done || s.oldKey) continue;
        s.oldKey = true;
        if (s.socket === undefined) continue;
        if (s.asked) n.after++;
        else n.closed++, letKeyGo(id, s);
      }
      return n;
    },
    closeAll() {
      for (const [id, s] of [...opens]) {
        s.abort.abort();
        s.socket?.close(1001, "going away");
        finish(id, s);
      }
    },
    get open() {
      return opens.size;
    },
  };
}
