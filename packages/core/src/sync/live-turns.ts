// What a bot is doing while its turn runs, on the person's other computers (live, never kept): the bubbles of the answer it is
// writing, the titles of its thoughts, and that it writes at all. A phone or a window may follow a bot through any of the person's
// computers; the records reach every one (`session-records.ts`), and with them alone a bot that runs elsewhere would seem to stand
// at its last tool and then answer all at once.
//
// * Only the computer that runs the bot's conversation sends, and only to paired computers whose link is up: `sync.push` on the
//   stream `live:<session>`. A computer whose engine is older refuses the stream and gets the records as before.
// * In order, one push at a time per computer; what comes meanwhile goes together in the next one. Nothing is sent again: after a
//   failure the next bubble brings the whole answer so far.
// * Each event says how long the log was when it happened (`at`). The receiver waits for records it doesn't have yet, and drops what
//   an answer or a turn's end it already has made old.
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { LinkTransport } from "../contracts/link-transport";
import type { SessionRecord } from "../contracts/session-host";
import type { FileDeviceRegistry } from "../devices/registry";
import { MessageReply, type SessionView } from "@waifucave/moss-protocol";
import { mountSyncStreams } from "./streams";

const PREFIX = "live:";
/** That the bot writes, or thinks without a title, is said this often at most (ms). */
const EVERY_MS = 500;
/** Events waiting for one computer, or for records on their way; and how long a receiver waits for those. */
const MOST = 200, WAIT_MS = 5_000, TEXT_MAX = 200_000;

export type LiveEvent = { type: "reply_bubble"; text: string; first: boolean; replyTo?: MessageReply } | { type: "thinking_delta"; title?: string } | { type: "assistant_delta" } | { type: typeof MODEL_LOADS_EVENT; on: boolean };
/** Inside the engines alone: a client hears it as the turn's step (`turn_step`). */
export const MODEL_LOADS_EVENT = "model_loads";
type Sent = LiveEvent & { at: number };
const inReplyTo = (to: unknown): { replyTo?: MessageReply } => { const r = MessageReply.safeParse(to); return r.success ? { replyTo: r.data } : {}; };

export interface LiveTurnHost {
  /** Every live event of a bot's own conversation that runs here. */
  tapLive(fn: (e: { id: string; event: { type: string; [key: string]: unknown } }) => void): Unsubscribe;
  /** Shows a live event of a conversation that runs on another computer to whoever follows it here. */
  mirrorLive(id: string, event: LiveEvent): void;
  replySoFar(id: string): string;
  replyingTo(id: string): MessageReply | undefined;
  get(id: string): SessionView | undefined;
  head(id: string): number;
  history(id: string, opts?: { afterSeq?: number; limit?: number }): SessionRecord[];
  subscribe(id: string, fn: (record: SessionRecord) => void): Unsubscribe;
}

export interface LiveTurnSyncOptions {
  computer(): string;
  transport: Pick<LinkTransport, "connect" | "handle" | "links">;
  registry: Pick<FileDeviceRegistry, "get">;
  host: LiveTurnHost;
  /** The device that runs the bots now, by the lease. */
  holder?(): string | null;
  now?(): number;
}

export class LiveTurnSync {
  readonly #o: LiveTurnSyncOptions;
  readonly #offs: Unsubscribe[] = [];
  readonly #now: () => number;
  /** Per computer: what waits to go, by session, and whether a push is on its way. */
  readonly #out = new Map<string, { going: boolean; waiting: Map<string, Sent[]> }>();
  /** The answers a computer has the beginning of: `<peer> <session>`. */
  readonly #begun = new Set<string>();
  readonly #quiet = new Map<string, { at: number; title?: string }>();
  /** Events that came before the records they follow. */
  readonly #early = new Map<string, { events: Sent[]; off: Unsubscribe; timer: ReturnType<typeof setTimeout> }>();

  constructor(o: LiveTurnSyncOptions) {
    this.#o = o;
    this.#now = o.now ?? Date.now;
    this.#offs.push(o.host.tapLive(({ id, event }) => this.#said(id, event)));
    this.#offs.push(mountSyncStreams(o.transport, PREFIX, {
      heads: () => ({}),
      pull: () => ({ entries: [], more: false }),
      push: (raw, from) => this.#take(raw, from),
    }));
  }

  close(): void {
    for (const off of this.#offs.splice(0)) off();
    for (const id of [...this.#early.keys()]) this.#letGo(id);
    this.#out.clear();
  }

  // ---- where the bot runs ----

  #said(id: string, e: { type: string; [key: string]: unknown }): void {
    if (this.#o.host.get(id)?.computer !== this.#o.computer()) return;
    const event = this.#worth(id, e);
    if (event === undefined) return;
    const at = this.#o.host.head(id);
    // A new answer: nobody has its beginning yet, whose link is down now least of all.
    if (event.type === "reply_bubble" && event.first) for (const key of [...this.#begun]) if (key.endsWith(` ${id}`)) this.#begun.delete(key);
    for (const link of this.#o.transport.links()) {
      if (!link.up || !this.#isComputer(link.peer)) continue;
      let sent: Sent = { ...event, at };
      if (event.type === "reply_bubble") {
        // One whose link came up meanwhile has no beginning: it gets the answer so far.
        const key = `${link.peer} ${id}`;
        if (!event.first && !this.#begun.has(key)) sent = { type: "reply_bubble", text: this.#o.host.replySoFar(id), first: true, ...inReplyTo(this.#o.host.replyingTo(id)), at };
        this.#begun.add(key);
      }
      const box = this.#out.get(link.peer) ?? { going: false, waiting: new Map<string, Sent[]>() };
      this.#out.set(link.peer, box);
      const waiting = box.waiting.get(id) ?? [];
      box.waiting.set(id, waiting);
      if (waiting.length < MOST) waiting.push(sent); else this.#begun.delete(`${link.peer} ${id}`);
      if (!box.going) { box.going = true; void this.#send(link.peer, box); }
    }
  }

  /** What another computer needs of an event: never the thought's or the unfinished words themselves. */
  #worth(id: string, e: { type: string; [key: string]: unknown }): LiveEvent | undefined {
    if (e.type === "reply_bubble" && typeof e["text"] === "string") return { type: "reply_bubble", text: e["text"], first: e["first"] === true, ...inReplyTo(e["replyTo"]) };
    if (e.type === MODEL_LOADS_EVENT) return { type: MODEL_LOADS_EVENT, on: e["on"] === true };
    if (e.type !== "assistant_delta" && e.type !== "thinking_delta") return undefined;
    const title = e.type === "thinking_delta" && typeof e["title"] === "string" && e["title"] !== "" ? e["title"].slice(0, 400) : undefined;
    const key = `${id} ${e.type}`, last = this.#quiet.get(key), now = this.#now();
    if (last !== undefined && now - last.at < EVERY_MS && (title === undefined || title === last.title)) return undefined;
    this.#quiet.set(key, { at: now, ...(title !== undefined ? { title } : {}) });
    return e.type === "assistant_delta" ? { type: "assistant_delta" } : { type: "thinking_delta", ...(title !== undefined ? { title } : {}) };
  }

  async #send(peer: string, box: { going: boolean; waiting: Map<string, Sent[]> }): Promise<void> {
    while (box.waiting.size > 0) {
      const [id, events] = box.waiting.entries().next().value!;
      box.waiting.delete(id);
      try {
        const link = await this.#o.transport.connect(peer);
        await link.request("sync.push", { stream: `${PREFIX}${id}`, events });
      } catch {
        // Offline, or an engine that doesn't know the stream: the next bubble brings the whole answer so far.
        this.#begun.delete(`${peer} ${id}`);
      }
    }
    box.going = false;
  }

  // ---- where it is followed ----

  #take(raw: Record<string, unknown>, from: string): { ok: boolean } {
    if (!this.#isComputer(from)) throw new ContractError("refused", "only a paired environment sends what a bot is doing");
    const stream = raw["stream"], events = raw["events"];
    const id = typeof stream === "string" ? stream.slice(PREFIX.length) : "";
    if (id === "" || !Array.isArray(events) || events.length > MOST) throw new ContractError("invalid", "sync.push: bad params");
    const view = this.#o.host.get(id), sender = this.#o.registry.get(from)?.computer;
    // Only the computer that runs the conversation, by this computer's own view of it or by the lease.
    if (view === undefined || view.kind !== "bot" || view.computer === this.#o.computer() || view.computer !== sender && this.#o.holder?.() !== from) return { ok: false };
    for (const e of events) { const event = checked(e); if (event !== undefined) this.#show(id, event); }
    return { ok: true };
  }

  #show(id: string, e: Sent): void {
    const early = this.#early.get(id);
    if (early !== undefined || this.#o.host.head(id) < e.at) {
      if (early !== undefined) { if (early.events.length < MOST) early.events.push(e); return; }
      this.#early.set(id, { events: [e], off: this.#o.host.subscribe(id, () => queueMicrotask(() => this.#ripe(id))), timer: setTimeout(() => this.#letGo(id), WAIT_MS) });
      return;
    }
    const { at, ...event } = e;
    if (!this.#over(id, at)) this.#o.host.mirrorLive(id, event);
  }

  /** The records are here now: what waited for them is shown, in order. */
  #ripe(id: string): void {
    const early = this.#early.get(id);
    if (early === undefined || this.#o.host.head(id) < early.events[0]!.at) return;
    this.#letGo(id);
    for (const e of early.events) this.#show(id, e);
  }
  #letGo(id: string): void {
    const early = this.#early.get(id);
    if (early === undefined) return;
    this.#early.delete(id);
    clearTimeout(early.timer);
    early.off();
  }

  /** Whether the log says since `at` that the answer is complete or the turn over. */
  #over(id: string, at: number): boolean {
    return this.#o.host.history(id, { afterSeq: at - 1, limit: MOST }).some((r) => r.type === "turn_ended" || r.type === "turn_started" || r.type === "driver" && endsAnswer(r.event, id));
  }

  #isComputer(id: string): boolean {
    const d = this.#o.registry.get(id);
    return d !== undefined && d.runsCore === true && d.revokedAt === undefined;
  }
}

/** The bot's own answer, not a helper's. */
export function endsAnswer(e: { type: string; [key: string]: unknown }, id: string): boolean {
  const thread = e["threadId"];
  return e.type === "assistant_message" && (thread === undefined || thread === "main" || thread === id);
}

function checked(raw: unknown): Sent | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const e = raw as Record<string, unknown>, at = e["at"];
  if (typeof at !== "number" || !Number.isInteger(at) || at < 0) return undefined;
  if (e["type"] === "reply_bubble") return typeof e["text"] === "string" && e["text"].length <= TEXT_MAX ? { type: "reply_bubble", text: e["text"], first: e["first"] === true, ...inReplyTo(e["replyTo"]), at } : undefined;
  if (e["type"] === "assistant_delta") return { type: "assistant_delta", at };
  if (e["type"] === MODEL_LOADS_EVENT) return typeof e["on"] === "boolean" ? { type: MODEL_LOADS_EVENT, on: e["on"], at } : undefined;
  if (e["type"] === "thinking_delta") return { type: "thinking_delta", ...(typeof e["title"] === "string" ? { title: e["title"].slice(0, 400) } : {}), at };
  return undefined;
}
