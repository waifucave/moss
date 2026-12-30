// The worker's end of a plugin's `net.socket` (socket-wire.ts has the messages): what the plugin holds is a plain object
// that behaves as the SDK's `KeyedSocket` does, over messages to the core, which has the socket itself. Messages the
// plugin sends faster than the server takes them wait here, in its own memory; `waiting` says how much.
//
// Nothing here is a limit the daemon relies on: it holds every one itself (socket-daemon.ts).
import type { KeyedSocket, KeyedSocketInit, KeyedSocketOptions } from "@waifucave/moss-plugin-sdk";
import { ContractError } from "../contracts/common";
import { fetchErrorFrom, headOverLimit, headerPairs } from "./fetch-wire";
import type { RpcPeer } from "./link";
import { fits, messageCost, sentField, SOCKET_LIMITS } from "./socket-wire";

type Message = string | Uint8Array;
type Closed = Parameters<NonNullable<KeyedSocket["onclose"]>>[0];

/** The most a plugin may leave waiting to be sent: past it `send` answers false, as for a closed socket. */
const MAX_WAITING_BYTES = 16 * 1024 * 1024;

interface State {
  message(m: Message): void;
  sent(bytes: number): void;
  closed(end: Closed): void;
}

export class WorkerSockets {
  readonly #peer: RpcPeer;
  readonly #open = new Map<string, State>();
  /** What every socket here holds that isn't with the server yet. */
  #held = 0;

  constructor(peer: RpcPeer) {
    this.#peer = peer;
    peer.handle("pluginHost.socketMessage", (x: { socketId: string; text?: string; bytes?: Uint8Array }) => {
      const m = x.text ?? x.bytes;
      if (m !== undefined) this.#open.get(x.socketId)?.message(m);
    });
    peer.handle("pluginHost.socketSent", (x: { socketId: string; bytes: number }) => this.#open.get(x.socketId)?.sent(x.bytes));
    peer.handle("pluginHost.socketClosed", (x: { socketId: string; code: number; reason: string; time?: true; error?: { code?: unknown; message?: unknown; detail?: unknown } }) => {
      const s = this.#open.get(x.socketId);
      this.#open.delete(x.socketId);
      s?.closed({ code: x.code, reason: x.reason, ...(x.time === true ? { time: true } : {}), ...(x.error !== undefined ? { error: fetchErrorFrom(x.error) } : {}) });
    });
  }

  /** Sockets open now (tests). */
  get open(): number {
    return this.#open.size;
  }

  async socket(pluginId: string, invocation: string | undefined, args: readonly unknown[]): Promise<KeyedSocket> {
    const [rawUrl, init = {}, options = {}] = args as [unknown, KeyedSocketInit | undefined, KeyedSocketOptions | undefined];
    const signal = init.signal;
    const aborted = () => fetchErrorFrom({ message: "the socket was aborted before it was open", detail: { fetch: "aborted" } });
    if (signal?.aborted === true) throw aborted();
    const url = rawUrl instanceof URL ? rawUrl.href : String(rawUrl);
    const headers = headerPairs(new Headers(init.headers));
    const over = headOverLimit({ url, headers }, "socket");
    if (over !== undefined) throw new ContractError("invalid", over);
    const peer = this.#peer;
    const socketId = `socket_${crypto.randomUUID()}`;
    const say = (m: string, x: Record<string, unknown>) => peer.notify(`pluginHost.${m}`, { pluginId, socketId, ...x });

    let onmessage: ((text: string) => void) | undefined;
    let onbytes: ((bytes: Uint8Array) => void) | undefined;
    let onclose: ((info: Closed) => void) | undefined;
    const arrived: Message[] = [];
    const toSend: Message[] = [];
    /** Bytes in `toSend`, and window taken by what went. */
    let queued = 0;
    let onTheWay = 0;
    /** What the core lets this plugin's sockets carry (`MODEL_SOCKET_LIMITS` for a model's). */
    let messageBytes: number = SOCKET_LIMITS.messageBytes;
    let heldBytes: number = SOCKET_LIMITS.heldBytes;
    let closing: { code?: number; reason?: string } | undefined;
    let closeSaid = false;
    let end: Closed | undefined;
    let endTold = false;

    /** Hands over what came, in order, as far as there is a handler for it. */
    const drain = () => {
      while (arrived.length > 0 && closing === undefined) {
        const next = arrived[0]!;
        if (typeof next === "string" ? onmessage === undefined : onbytes === undefined) return;
        arrived.shift();
        if (end === undefined) say("socketRead", { bytes: messageCost(next) });
        if (typeof next === "string") onmessage!(next);
        else onbytes!(next);
      }
    };
    const tellEnd = () => {
      if (end === undefined || endTold || onclose === undefined) return;
      endTold = true;
      onclose(end);
    };
    /** Sends what the window has room for; a close waits for what was sent before it. */
    const flush = () => {
      while (end === undefined && toSend.length > 0 && fits(onTheWay, messageCost(toSend[0]!))) {
        const m = toSend.shift()!;
        const cost = messageCost(m);
        queued -= cost;
        onTheWay += cost;
        say("socketSend", sentField(m, cost));
      }
      if (closing !== undefined && !closeSaid && end === undefined && toSend.length === 0) {
        closeSaid = true;
        say("socketClose", closing);
      }
    };
    const send = (m: Message): boolean => {
      const cost = messageCost(m);
      if (end !== undefined || closing !== undefined || cost > messageBytes || queued + cost > MAX_WAITING_BYTES || (cost > SOCKET_LIMITS.window && this.#held + cost > heldBytes)) return false;
      // Bytes are copied: the plugin may fill its buffer again at once.
      toSend.push(typeof m === "string" ? m : m.slice());
      queued += cost;
      this.#held += cost;
      flush();
      return true;
    };

    this.#open.set(socketId, {
      message(m) {
        arrived.push(m);
        drain();
      },
      sent: (bytes) => {
        const gone = Math.min(onTheWay, bytes);
        onTheWay -= gone;
        this.#held -= gone;
        flush();
      },
      closed: (info) => {
        end = info;
        this.#held -= queued + onTheWay;
        toSend.length = 0;
        queued = onTheWay = 0;
        tellEnd();
      },
    });
    const onAbort = () => say("socketClose", {});
    signal?.addEventListener("abort", onAbort, { once: true });
    let protocol: string;
    try {
      const opened = (await peer.request("pluginHost.socketOpen", {
        pluginId, socketId, url, headers, protocols: [...(init.protocols ?? [])],
        options: {
          ...(options.auth !== undefined ? { auth: options.auth } : {}),
          ...(options.idleTimeoutMs !== undefined ? { idleTimeoutMs: options.idleTimeoutMs } : {}),
          ...(options.bytes === true ? { bytes: true } : {}),
        },
        ...(invocation !== undefined ? { invocation } : {}),
      })) as { protocol: string; messageBytes?: number; heldBytes?: number };
      protocol = opened.protocol;
      messageBytes = opened.messageBytes ?? messageBytes;
      heldBytes = opened.heldBytes ?? heldBytes;
    } catch (err) {
      this.#open.delete(socketId);
      // The abort may have come while it was opening.
      if ((signal as AbortSignal | undefined)?.aborted === true) throw aborted();
      throw fetchErrorFrom(err as { code?: unknown; message?: unknown; detail?: unknown });
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }

    return {
      protocol,
      send: (text) => send(String(text)),
      ...(options.bytes === true ? { sendBytes: (bytes: Uint8Array) => send(bytes) } : {}),
      get waiting() {
        return queued + onTheWay;
      },
      close(code, reason) {
        if (closing !== undefined || end !== undefined) return;
        closing = { ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) };
        arrived.length = 0;
        flush();
      },
      get onmessage() {
        return onmessage;
      },
      set onmessage(fn) {
        onmessage = fn;
        drain();
      },
      get onbytes() {
        return onbytes;
      },
      set onbytes(fn) {
        onbytes = fn;
        drain();
      },
      get onclose() {
        return onclose;
      },
      set onclose(fn) {
        onclose = fn;
        tellEnd();
      },
    };
  }
}
