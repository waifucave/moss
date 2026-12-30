// In a session's own thread: which way each turn with a provider it reaches itself went (an OpenAI or xAI key), told to the engine for its
// log (`model-plugins/turn-ways.ts`), and those connections' end with the session's.
//
// The runtime opens its Responses WebSocket with the thread's `WebSocket` and sends an ordinary turn with its `fetch`, both looked up as it
// needs them, so both are looked at here: a `response.create` that is answered, and a POST to a Responses address. Everything else passes
// through as it is. A request is searched for its conversation's key alone, and nothing of it is kept or told.
import { closeResponsesWebSockets } from "@waifucave/clover-provider-runtime";
import { endsAnswer, SocketTrace, type TurnWay } from "@waifucave/moss-plugin-sdk/model-socket";
import { sample, slept } from "../clock/running-time";

/** A turn's way, as the thread tells it: the address without its query, and the conversation's key where the request has one. */
export interface TurnWayMessage {
  kind: "moss-turn-way";
  url: string;
  conversation?: string;
  way: TurnWay;
}

/** Told to a session's thread: the key of the provider at this address was replaced or removed. */
export interface KeyReplacedMessage {
  kind: "moss-key-replaced";
  url: string;
}

/** Told to a session's thread: the person switched the connection of the provider at this address off, or on again. */
export interface ConnectionSwitchedMessage {
  kind: "moss-connection-switched";
  url: string;
  off: boolean;
}

const isTurn = (url: string): boolean => /^(https?|wss?):\/\/[^/?#]+\/[^?#]*\/responses$/.test(url);
const bare = (url: string): string => url.replace(/[?#].*$/, "").replace(/^ws/, "http");

/** The conversation's key in a request (`prompt_cache_key`). In a text of the conversation the same words have their quotes escaped, so they never match. */
export function conversationIn(request: string): string | undefined {
  const mark = '"prompt_cache_key":"';
  const at = request.indexOf(mark);
  if (at < 0) return undefined;
  const from = at + mark.length;
  const to = request.indexOf('"', from);
  return to > from && to - from <= 256 ? request.slice(from, to) : undefined;
}

export function tellTurnWays(tell: (m: TurnWayMessage) => void, scope: { WebSocket: typeof WebSocket; fetch: typeof fetch } = globalThis as never): { keyReplaced(url: string): void; switched(url: string, off: boolean): void } {
  /** The addresses no connection is opened to: switched off since the session began. (One that began later has a catalog without the mode.) */
  const off = new Set<string>();
  /** The connections open now, each by its address and what ends it once its key was replaced or it was switched off. */
  const open = new Map<object, { at: string; letGo(): void }>();
  /** The last socket of each conversation, and of each address for a turn whose conversation never got one open. */
  const traces = new Map<string, SocketTrace>();
  const keep = (key: string, trace: SocketTrace): void => {
    traces.delete(key);
    traces.set(key, trace);
    if (traces.size > 256) traces.delete(traces.keys().next().value!);
  };
  const whyOf = (url: string, conversation: string | undefined) => {
    const own = conversation === undefined ? undefined : traces.get(conversation)?.why();
    return own !== undefined && own.reason !== "not-tried" ? own : traces.get(bare(url))?.why() ?? { reason: "not-tried" as const };
  };
  const say = (url: string, conversation: string | undefined, way: TurnWay): void => tell({ kind: "moss-turn-way", url: bare(url), ...(conversation !== undefined ? { conversation } : {}), way });

  const Plain = scope.WebSocket;
  scope.WebSocket = class extends Plain {
    readonly #trace: SocketTrace | undefined;
    readonly #at: string;
    #heard = sample();
    #opened = false;
    #asked = false;
    #last = false;
    #over = false;

    constructor(url: string | URL, init?: never) {
      // The adapter takes this step to ordinary requests, as for one that doesn't open.
      if (off.has(bare(String(url)))) throw new Error("this provider's connection is switched off");
      super(url, init);
      const at = (this.#at = String(url));
      if (!isTurn(bare(at))) return;
      const trace = (this.#trace = new SocketTrace());
      this.addEventListener("open", () => { this.#opened = true; });
      this.addEventListener("error", () => { if (!this.#opened) { trace.refused(); keep(bare(at), trace); } });
      this.addEventListener("message", (e) => {
        this.#heard = sample();
        if (typeof e.data !== "string") return;
        trace.message(e.data);
        if (!this.#asked || !endsAnswer(e.data)) return;
        this.#asked = false;
        // Behind the adapter's own listener, which takes this message first.
        if (this.#last) setTimeout(() => this.#end(), 0);
      });
      this.addEventListener("close", () => { open.delete(this); trace.closed(); });
      open.set(this, { at: bare(at), letGo: () => {
        this.#last = true;
        // One still opening is let go at its first request.
        if (this.#opened && !this.#asked) this.#end();
      } });
    }

    /** Ends it from this side, and says so at once: the server's word on a close comes a moment later, or never after a sleep, and until
     *  then the adapter would take it for open. */
    #end(): void {
      if (this.#over) return;
      this.#over = true;
      super.close();
      this.dispatchEvent(new CloseEvent("close", { code: 1001, reason: "going away" }));
    }

    override send(data: string | Bun.BufferSource): void {
      const trace = this.#trace;
      if (trace === undefined || typeof data !== "string") return super.send(data as string);
      const at = this.#at;
      const key = conversationIn(data);
      keep(key ?? bare(at), trace);
      // A connection from before the computer slept may be dead without a word, and the request on it would wait a minute for nothing: it is
      // let go with nothing sent, and the adapter opens another for it.
      // One opened with a key the person has replaced since, or switched off, carries no further request either.
      if (slept(this.#heard) || (this.#last && !this.#asked)) {
        this.#end();
        return;
      }
      this.#heard = sample();
      this.#asked = true;
      trace.sent(true);
      trace.onAnswer = () => say(at, key, { over: "websocket" });
      super.send(data);
    }

    override close(code?: number, reason?: string): void {
      this.#trace?.left();
      if (code === undefined) super.close();
      else super.close(code, reason);
    }
  } as typeof WebSocket;

  const plain = scope.fetch;
  const looked = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> => {
    if (init?.method === "POST" && typeof input === "string" && isTurn(bare(input)) && typeof init.body === "string") {
      const conversation = conversationIn(init.body);
      say(input, conversation, { over: "http", ...whyOf(input, conversation) });
    }
    return plain(input, init);
  };
  scope.fetch = Object.assign(looked, plain) as typeof fetch;
  /** The idle ones close now, a busy one after its answer. */
  const letGo = (url: string): void => { for (const s of [...open.values()]) if (s.at === url) s.letGo(); };
  return { keyReplaced: letGo, switched: (url, isOff) => {
    if (!isOff) return void off.delete(url);
    off.add(url);
    letGo(url);
  } };
}

/** The session is ending: its conversations' connections close with a word to their servers, not with the thread. */
export const closeTurnSockets = (): void => closeResponsesWebSockets();
