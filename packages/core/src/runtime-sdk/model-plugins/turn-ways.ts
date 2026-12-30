// One line in the engine's log each time a conversation changes between its WebSocket and ordinary requests, with the provider and the
// reason: never a message, a key or an address. A conversation's first turn on such a provider says which way it went too, so a log
// shows whether the mode is in use at all. Told by a code plugin's turn before its answer (`overWebSocket`), and by a session's thread for the
// providers it reaches itself (`turn-way-thread.ts`); neither is trusted for more than a word of a closed list.
import { WAY_REASONS, type TurnWay } from "@waifucave/moss-plugin-sdk/model-socket";

const WORDS: Record<(typeof WAY_REASONS)[number], string> = {
  off: "the WebSocket is turned off in this provider's settings",
  refused: "the connection didn't open",
  closed: "the connection closed before the answer began",
  silent: "no answer began on the connection in time",
  error: "the provider answered with an error on the connection",
  "not-taken": "the request was too long for the connection, or found no room",
  "not-tried": "no connection was tried: earlier ones failed, or another turn is on it",
};

/** Conversations whose way is remembered at once. */
const MAX_CONVERSATIONS = 1_024;

/** What was told, when it is a way at all. */
export function turnWayOf(v: unknown): TurnWay | undefined {
  const w = v as Partial<TurnWay> | null | undefined;
  if (typeof w !== "object" || w === null || (w.over !== "websocket" && w.over !== "http")) return undefined;
  if (w.over === "websocket") return { over: w.over };
  return {
    over: w.over, reason: WAY_REASONS.find((r) => r === w.reason) ?? "not-tried",
    ...(Number.isInteger(w.status) && w.status! >= 100 && w.status! <= 599 ? { status: w.status! } : {}),
    ...(typeof w.code === "string" && /^[\w.-]{1,64}$/.test(w.code) ? { code: w.code } : {}),
  };
}

export class TurnWays {
  readonly #last = new Map<string, TurnWay["over"]>();
  constructor(private readonly log: (line: string) => void) {}

  /** A turn of `conversation` (an id of the engine's own) with `provider` went this way. */
  note(provider: string, conversation: string, told: unknown): void {
    const way = turnWayOf(told);
    if (way === undefined) return;
    const key = `${provider}\u0000${conversation}`;
    const before = this.#last.get(key);
    this.#last.delete(key);
    this.#last.set(key, way.over);
    if (this.#last.size > MAX_CONVERSATIONS) this.#last.delete(this.#last.keys().next().value!);
    if (before === way.over) return;
    const id = conversation.replace(/[^\w:.-]/g, "").slice(0, 160);
    const which = `[models] ${provider}: conversation ${id === "" ? "without an id" : id}`;
    if (way.over === "websocket") return this.log(`${which} goes over its WebSocket`);
    const more = way.status !== undefined ? ` (HTTP ${way.status})` : way.code !== undefined ? ` (${way.code})` : "";
    this.log(`${which} goes as ordinary requests: ${WORDS[way.reason!]}${more}`);
  }
}
