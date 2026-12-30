// A conversation with a model over one WebSocket (the Responses API's mode, which the SDK's adapters run): how each turn went, for the
// engine's log, and the switch that turns the mode off (`websocket` among the plugin's settings; on where nothing is set).
//
// The adapter chooses the way itself, turn by turn, and falls back to ordinary requests whenever the socket fails. It says so in no
// answer, so this looks at what it does: a turn that made a request went the ordinary way, one that made none went over the socket, and
// what the conversation's socket did last is the reason. No message's text is kept, and none is reported.

/** The setting's key, in every plugin whose provider takes the mode. */
export const WEBSOCKET_SETTING = "websocket";

/**
 * Why a turn went as an ordinary request:
 * `off` the switch; `refused` the connection didn't open (`status`: what the server answered); `closed` it ended before the answer began;
 * `silent` no answer began in time; `error` the server answered with an error first (`code`); `not-taken` the message was too long or
 * found no room; `not-tried` none was tried (earlier ones failed, another turn is on it, or the address isn't the maker's own).
 */
export const WAY_REASONS = ["off", "refused", "closed", "silent", "error", "not-taken", "not-tried"] as const;
export type WayReason = (typeof WAY_REASONS)[number];

export interface TurnWay {
  over: "websocket" | "http";
  reason?: WayReason;
  status?: number;
  code?: string;
}

/** In a turn's events, before the answer it is about: how the turn goes. The core takes it out (`model-plugins/host-adapter.ts`); a session
 *  never sees one. At the turn's end it would be too late: a session's reader leaves at `done`. */
export const TURN_WAY_EVENT = "moss.turn_way";
export interface TurnWayEvent { type: typeof TURN_WAY_EVENT; way: TurnWay }

/** What one conversation's sockets did, as far as it says why a turn left them. */
export class SocketTrace {
  #waiting = false;
  #why: Omit<TurnWay, "over"> | undefined;
  /** Called when the answer to a request begins on the socket. */
  onAnswer: (() => void) | undefined;

  refused(status?: number): void {
    this.#why = { reason: "refused", ...(typeof status === "number" ? { status } : {}) };
  }

  sent(taken: boolean): void {
    this.#waiting = taken;
    this.#why = taken ? undefined : { reason: "not-taken" };
  }

  message(text: string): void {
    if (!this.#waiting) return;
    this.#waiting = false;
    const code = errorOf(text);
    if (code === undefined) return this.onAnswer?.();
    this.#why = { reason: "error", ...(code === "" ? {} : { code }) };
  }

  /** The server's side ended. */
  closed(): void {
    if (this.#waiting) this.#why = { reason: "closed" };
    this.#waiting = false;
  }

  /** This side let it go: with a request unanswered, it waited long enough. */
  left(): void {
    if (this.#waiting) this.#why = { reason: "silent" };
    this.#waiting = false;
  }

  /** Why the turn that goes as an ordinary request now does. A reason counts once: later turns of the conversation try no socket. */
  why(): Omit<TurnWay, "over"> {
    const why = this.#why ?? { reason: "not-tried" as const };
    this.#why = undefined;
    return why;
  }
}

/** The code of an `error` message ("" for one without), or undefined for any other message. An error is short; a long message is none. */
function errorOf(text: string): string | undefined {
  if (text.length > 16_384 || !text.includes('"error"')) return undefined;
  try {
    const m = JSON.parse(text) as { type?: unknown; code?: unknown; error?: { code?: unknown } | null };
    if (m.type !== "error") return undefined;
    const code = m.error?.code ?? m.code;
    return typeof code === "string" && /^[\w.-]{1,64}$/.test(code) ? code : "";
  } catch {
    return undefined;
  }
}

const ENDS = new Set(["response.completed", "response.done", "response.failed", "response.incomplete", "response.cancelled", "error"]);

/** Whether a message is the last of an answer. The type stands first as the makers write it; elsewhere the message is read whole. */
export function endsAnswer(text: string): boolean {
  const first = /^\s*\{\s*"type"\s*:\s*"([\w.]{1,64})"/.exec(text)?.[1];
  if (first !== undefined) return ENDS.has(first);
  if (![...ENDS].some((type) => text.includes(`"${type}"`))) return false;
  try {
    return ENDS.has((JSON.parse(text) as { type?: string }).type ?? "");
  } catch {
    return false;
  }
}

/** The part of a keyed socket this reads. */
interface Socket {
  send(text: string): boolean;
  close(code?: number, reason?: string): void;
  onmessage?: ((text: string) => void) | undefined;
  onclose?: ((info: never) => void) | undefined;
}
type Fetch = (url: string, init?: { method?: string }, ...rest: never[]) => Promise<unknown>;
type Open = (...args: never[]) => Promise<Socket>;
interface Ctx {
  readonly signal: AbortSignal;
  readonly api: { readonly net: { readonly fetch: unknown; readonly socket?: unknown }; readonly settings?: { get(key: string): Promise<unknown> } };
}

/** Conversations whose trace is kept at once. */
const MAX_TRACES = 256;

/** `socket`, with what happens on it told to `trace`. */
function traced<S extends Socket>(socket: S, trace: SocketTrace): S {
  let onmessage: Socket["onmessage"];
  let onclose: Socket["onclose"];
  return new Proxy(socket, {
    get(target, key) {
      if (key === "send") return (text: string) => { const taken = target.send(text); trace.sent(taken); return taken; };
      if (key === "close") return (code?: number, reason?: string) => { trace.left(); target.close(code, reason); };
      if (key === "onmessage") return onmessage;
      if (key === "onclose") return onclose;
      const v = Reflect.get(target, key, target) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
    set(target, key, fn) {
      if (key === "onmessage") {
        onmessage = fn;
        target.onmessage = fn === undefined ? undefined : (text: string) => { trace.message(text); (fn as (t: string) => void)(text); };
      } else if (key === "onclose") {
        onclose = fn;
        target.onclose = fn === undefined ? undefined : (info: never) => { trace.closed(); (fn as (i: never) => void)(info); };
      } else Reflect.set(target, key, fn, target);
      return true;
    },
  });
}

/**
 * A model adapter's handlers (`modelAdapterHandlers`) whose turns go over the WebSocket where the adapter can, unless the plugin's
 * `websocket` setting is off, which is read for each turn. A turn's events say how it goes (`TurnWayEvent`) before its answer.
 */
export function overWebSocket<A extends { req: { cacheKey?: string } }, C extends Ctx, E, H extends { streamTurn(args: A, ctx: C): AsyncIterable<E> }>(
  handlers: H & { streamTurn(args: A, ctx: C): AsyncIterable<E> },
): Omit<H, "streamTurn"> & { streamTurn(args: A, ctx: C): AsyncGenerator<E | TurnWayEvent, void, undefined> } {
  const traces = new Map<string, SocketTrace>();
  const traceOf = (conversation: string): SocketTrace => {
    const t = traces.get(conversation) ?? new SocketTrace();
    traces.delete(conversation);
    traces.set(conversation, t);
    if (traces.size > MAX_TRACES) traces.delete(traces.keys().next().value!);
    return t;
  };
  return {
    ...handlers,
    async *streamTurn(args, ctx) {
      // Read as the plugin's other settings are: a read that fails leaves the mode on, which is its default.
      const off = (await ctx.api.settings?.get(WEBSOCKET_SETTING).catch(() => undefined)) === false;
      const net = ctx.api.net;
      const trace = traceOf(args.req.cacheKey ?? "");
      let way: TurnWay | undefined;
      trace.onAnswer = () => { way = { over: "websocket" }; };
      const fetch: Fetch = (url, init, ...rest) => {
        if ((init?.method ?? "GET").toUpperCase() === "POST" && way?.over !== "http") way = { over: "http", ...(off ? { reason: "off" as const } : trace.why()) };
        return (net.fetch as Fetch)(url, init, ...rest);
      };
      const open = net.socket as Open | undefined;
      const socket: Open | undefined = off || typeof open !== "function" ? undefined : async (...a) => {
        try {
          return traced(await open(...a), trace);
        } catch (err) {
          trace.refused((err as { status?: number } | null)?.status);
          throw err;
        }
      };
      const api = {
        net: { fetch, ...(socket !== undefined ? { socket } : {}) },
        ...("secrets" in ctx.api ? { secrets: (ctx.api as { secrets?: unknown }).secrets } : {}),
      };
      let told: TurnWay | undefined;
      for await (const event of handlers.streamTurn(args, { signal: ctx.signal, api } as unknown as C)) {
        if (way !== undefined && way !== told) yield { type: TURN_WAY_EVENT, way: (told = way) };
        yield event;
      }
    },
  };
}
