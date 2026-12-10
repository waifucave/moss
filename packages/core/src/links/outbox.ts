// The outbox for what one computer delivers to a session another computer runs (lead L10: "the agent and messaging tools
// never fail a delivery"): a bot's or a session's message, an agent's report, a routine's result, and a stop. Owner: lane
// H's link (links/bot-relay.ts sends; this keeps what is sent until it is answered).
//
// * **Written before it is sent.** Each delivery gets an id once (`deliveryId`, kept on every try and across a restart;
//   the host's own id when it gave one, made into one the link carries, `wireDeliveryId`) and is written, flushed to the drive, in the engine's run folder (`<MOSS home>/run/outbox/`, owner-only) before the
//   first try. It leaves the folder only when the receiver answered: taken (the answer goes to the sender) or refused
//   (the refusal goes to the sender).
// * **Exactly once.** A try whose answer was lost may have landed: the next try carries the same id, and the receiver
//   takes a delivery once by its id and answers a repeat with the first answer.
// * **In order, per sender and session.** The entries for one computer go one at a time, oldest first. One that can't
//   go now because the computer is out of reach holds back everything for that computer; one the receiver asks to send
//   again (`busy`) holds back only its lane, that sender's later messages to that session (`laneOf`).
// * **Retried.** An entry that couldn't go (the computer is off or still starting, the link dropped, the answer never
//   came, the receiver doesn't have the sending session's copy yet) is tried again when that computer's link comes back,
//   and on a backoff (1 s doubling to a minute) while anything waits. No timer runs while the outbox is empty. The
//   receiver's `busy` is given up on after `OUTBOX_BUSY_TRIES` in a row; an ended or unknown session (`closed`,
//   `not_found`) and every other answer is final at once (`failureOf`), but for a computer whose doors aren't up (its
//   transport "serves no" the method, as while it starts or stops), which is that computer's to come back from. A stop to
//   an older MOSS, which has the delivery door and not the stop's, is refused at once (bot-relay.ts `linkDeliverySender`),
//   so it holds nothing back.
// * **The truth to the sender.** A send waits a moment for its answer: taken, the receiver's own answer; refused, the
//   refusal; otherwise "waiting for <computer> to come back" (`waitingFor`), never "not sent" for what may have landed.
//   What is refused or given up on after the sender was told it waits is said to the sending session (`onUndeliverable`).
// * **Bounded.** At most `OUTBOX_MAX_ENTRIES` entries and `OUTBOX_MAX_BYTES` bytes wait; past that a new send is refused
//   at once, said so (nothing is written). A message still waiting after `OUTBOX_MAX_AGE_MS` is given up on, said so; a
//   stop after `OUTBOX_STOP_MAX_AGE_MS` (15 minutes), and the receiver refuses a stop if the person wrote to the
//   session after the copy the stop was asked on (`seenSeq`).
// * **The fence** (H-M2's review: an old main's message is refused, not taken late): each entry carries the lease fence
//   it was written under, on every try; a receiver that has since seen a newer lease refuses it (`not_main`), and that
//   refusal is final.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { DeliveredInput, Disposition } from "../contracts/session-host";
import { removeFileDurably, writeJsonAtomic } from "../sessions/atomic-file";
import type { CallFence } from "./peer-call";

/** A delivery id as the protocol carries it (`DeliveryId`). */
const DELIVERY_ID = /^[A-Za-z0-9_-]{8,128}$/;

/** The most entries that wait at once, and their size together on the drive. */
export const OUTBOX_MAX_ENTRIES = 2_000;
export const OUTBOX_MAX_BYTES = 64 * 1024 * 1024;
/** How long a message may wait for its computer before it is given up on (and the sender told). */
export const OUTBOX_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** How long a stop may wait: a stop asked long ago must not end a session the person has gone on using since. Past
 *  it, the stop is dropped and the session goes on there. */
export const OUTBOX_STOP_MAX_AGE_MS = 15 * 60_000;
/** How long a send waits for its answer before the sender is told it waits for the computer. */
export const OUTBOX_ANSWER_WAIT_MS = 15_000;
/** The backoff between tries while something waits: from the first delay, doubling, to the last. */
export const OUTBOX_RETRY_FIRST_MS = 1_000;
export const OUTBOX_RETRY_MAX_MS = 60_000;
/** How many `busy` answers in a row an entry goes again on (about half an hour at the backoff's top): only the
 *  receiver's own `busy` counts, never a time the computer was off or still starting. */
export const OUTBOX_BUSY_TRIES = 30;

/** Why a try didn't land, and what that holds back:
 *  * `computer`: the computer, or its answer, couldn't be reached (it is off, still starting, or the link dropped): may
 *    have landed; everything for that computer waits;
 *  * `lane`: the receiver asks to be tried again (`busy`: it lacks the sending session's copy yet; `bot_asleep`: the
 *    bot's runner moved on): only that sender's messages to that session wait;
 *  * `final`: anything else the receiver answered (a refusal, an ended or unknown session: `closed`, `not_found`) is
 *    its answer. */
export function failureOf(err: unknown): "computer" | "lane" | "final" {
  if (!(err instanceof ContractError)) return "computer";
  switch (err.code) {
    case "offline":
    case "computer_offline":
    case "timeout":
    case "cancelled":
      return "computer";
    case "busy":
      // The receiving transport's own "still starting" is the computer's, not this lane's.
      return err.detail?.["reason"] === "starting" ? "computer" : "lane";
    case "bot_asleep":
      return "lane";
    case "not_found":
      // The receiving transport's own "serves no `link.session.deliver`": its doors aren't up (it is starting or stopping,
      // an update's restart among them), so the computer's; the host's own "no session" is final.
      return /\bserves no `/.test(err.message) ? "computer" : "final";
    default:
      return "final";
  }
}

/** Whether the same delivery may still land after `err` (the sender is then told it waits). */
export function retryable(err: unknown): boolean {
  return failureOf(err) !== "final";
}

const isLaneBusy = (err: unknown): boolean => err instanceof ContractError && err.code === "busy" && failureOf(err) === "lane";

/** A new delivery id: `d_` and 22 base64url characters (128 bits). */
export function mintDeliveryId(): string {
  return `d_${randomBytes(16).toString("base64url")}`;
}

/** The delivery id the link carries for the host's own id: the same id when the protocol can carry it, else one derived
 *  from it (`h_` and a SHA-256's base64url), so a host that sends the same delivery again sends the same id. */
export function wireDeliveryId(hostId: string): string {
  return DELIVERY_ID.test(hostId) ? hostId : `h_${createHash("sha256").update(hostId).digest("base64url")}`;
}

/** Words for a final answer the sender reads: an ended or unknown session plainly, anything else as the receiver said. */
function finalReason(err: unknown, session: string): string {
  if (err instanceof ContractError && (err.code === "closed" || err.code === "not_found")) return `${session} has ended`;
  return err instanceof Error ? err.message : String(err);
}

/** The link's own legs, which this outbox drives (links/bot-relay.ts `linkDeliverySender`). */
export interface DeliverySender {
  deliver(computer: string, session: string, input: DeliveredInput, o: { deliveryId: string; fence?: CallFence }): Promise<{ disposition: Disposition; seq: number }>;
  stop(computer: string, session: string, reason: string | undefined, o: { deliveryId: string; fence?: CallFence; seenSeq?: number }): Promise<{ stopped: boolean }>;
}

/** Where an entry goes now: another computer, or this one (a bot's conversation whose runner moved here meanwhile). */
export type OutboxRoute = { computer: string } | { here: true };

/** What the bot side adds once its host exists (wiring.ts): where a session runs now, this computer's own door, and
 *  the sending session's word when something it was told waits can't be delivered. */
export interface OutboxHooks {
  /** Where `session` runs now; undefined keeps the computer the entry was written for. */
  route?(session: string): OutboxRoute | undefined;
  /** This computer's own host, for an entry whose session runs here now. */
  local?: { deliver(session: string, input: DeliveredInput): Promise<{ disposition: Disposition; seq: number }>; stop(session: string, reason?: string): Promise<void> };
  /** The bot whose own conversation or side thread sent `input`, if one did: once it is taken, `wroteFrom` says that
   *  bot wrote to the session it went to. */
  writerOf?(input: DeliveredInput): string | undefined;
  /** A delivery that won't arrive, after its sender was told it waits: refused by the receiver, or given up on. */
  onUndeliverable?(entry: OutboxEntryView, reason: string): void;
  /** How a message its sender was told waits stands: `waiting` for `computer` (once, as the sender is told), then `taken`
   *  or `not_delivered` (and why) when that computer answers or it is given up on. Stops aren't told here. */
  onState?(entry: OutboxEntryView, state: OutboxState): void;
}

/** A waiting message's state, for the sending session's own record (wiring.ts `OUTBOUND_DELIVERY_EVENT`). */
export type OutboxState = { state: "waiting"; computer: string } | { state: "taken" } | { state: "not_delivered"; why: string };

export type OutboxEntryView =
  | { kind: "deliver"; id: string; computer: string; session: string; input: DeliveredInput; at: number }
  /** `seenSeq`: how many of the session's records this computer's copy held when the stop was asked; the receiver
   *  refuses the stop if the person wrote to the session after that. */
  | { kind: "stop"; id: string; computer: string; session: string; reason?: string; seenSeq?: number; at: number };

/** An entry before it is stamped with its time (each kind of the union). */
type Unstamped = OutboxEntryView extends infer V ? (V extends OutboxEntryView ? Omit<V, "at"> : never) : never;

/** `busy`: the receiver's `busy` answers in a row. */
type Entry = OutboxEntryView & { v: 1; seq: number; fence?: CallFence; tries: number; busy?: number };

type Answer = { ok: { disposition: Disposition; seq: number } | { stopped: boolean } } | { refused: unknown } | { waiting: string };

export interface LinkOutboxOptions {
  /** The folder it keeps its entries in (`<MOSS home>/run/outbox`). */
  dir: string;
  send: DeliverySender;
  now(): number;
  /** This computer's lease fence now, stamped on each entry as it is written. */
  fence?(): CallFence | undefined;
  /** Tells it when a computer's link came up (by tree name). */
  watchLinks?(fn: (computer: string) => void): Unsubscribe;
  answerWaitMs?: number;
  retryFirstMs?: number;
  retryMaxMs?: number;
  maxEntries?: number;
  maxBytes?: number;
  maxAgeMs?: number;
  stopMaxAgeMs?: number;
  busyTries?: number;
  log?(line: string): void;
}


const ENTRY_FILE = /^(\d{16})-([A-Za-z0-9_-]{8,128})\.json$/;

/** The sender's outbox for one computer's deliveries to sessions other computers run. */
export class LinkOutbox {
  readonly #o: LinkOutboxOptions;
  #hooks: OutboxHooks = {};
  /** Every waiting entry, oldest first. */
  #queue: Entry[] = [];
  #bytes = new Map<string, number>();
  #nextSeq = 0;
  /** The send waiting on each entry's first answer. */
  readonly #waiters = new Map<string, (a: Answer) => void>();
  /** The computers (lower case) whose entries are going now. */
  readonly #pumping = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #failedPasses = 0;
  #closed = false;
  readonly #offs: Unsubscribe[] = [];
  readonly #writes: ForwardedWrites;
  /** The messages whose senders were told they wait (`onState`), and those waiting from before a restart. */
  readonly #told = new Set<string>();

  constructor(o: LinkOutboxOptions) {
    this.#o = o;
    mkdirSync(o.dir, { recursive: true, mode: 0o700 });
    try { chmodSync(o.dir, 0o700); } catch { /* a folder this process can't chmod is still its own */ }
    this.#writes = new ForwardedWrites({ path: join(o.dir, "wrote.json"), ...(o.log === undefined ? {} : { log: o.log }) });
    this.#load();
    if (o.watchLinks) this.#offs.push(o.watchLinks((computer) => this.#kick(computer)));
  }

  /** The bot side's hooks (wiring.ts), once its host exists. Starts what waits from before a restart. */
  attach(hooks: OutboxHooks): void {
    this.#hooks = hooks;
    this.#kickAll();
  }

  /** The bots whose sessions here wrote to `session` on another computer, as it took them (`ForwardedWrites`). */
  wroteFrom(session: string): readonly string[] {
    return this.#writes.of(session);
  }

  /** How many entries wait now. */
  get waiting(): number {
    return this.#queue.length;
  }

  /** The entries waiting now, oldest first. */
  list(): OutboxEntryView[] {
    return this.#queue.map((e) => viewOf(e));
  }

  /** A message to `session`, which runs on `computer`. Resolves with the receiver's answer, or `waitingFor` when it
   *  waits for that computer; rejects with the receiver's refusal, or at once when the outbox is full. */
  async deliver(computer: string, session: string, input: DeliveredInput): Promise<{ disposition: Disposition; seq: number; waitingFor?: string }> {
    const { deliveryId, ...rest } = input as DeliveredInput & { deliveryId?: string };
    // The host's own id when it gave one (made one the link can carry, the same each time), else a new one.
    const id = typeof deliveryId === "string" && deliveryId.length > 0 ? wireDeliveryId(deliveryId) : mintDeliveryId();
    const answer = await this.#enqueue({ kind: "deliver", id, computer, session, input: rest as DeliveredInput });
    if ("refused" in answer) throw answer.refused;
    if ("waiting" in answer) return { disposition: "queued", seq: 0, waitingFor: answer.waiting };
    return answer.ok as { disposition: Disposition; seq: number };
  }

  /** A stop of `session`, which runs on `computer`: `stopped` once that computer stopped it, else `waitingFor`. */
  async stop(computer: string, session: string, reason?: string, o: { seenSeq?: number } = {}): Promise<{ stopped: boolean; waitingFor?: string }> {
    const answer = await this.#enqueue({ kind: "stop", id: mintDeliveryId(), computer, session, ...(reason === undefined ? {} : { reason }), ...(o.seenSeq === undefined ? {} : { seenSeq: o.seenSeq }) });
    if ("refused" in answer) throw answer.refused;
    if ("waiting" in answer) return { stopped: false, waitingFor: answer.waiting };
    return answer.ok as { stopped: boolean };
  }

  /** Tries everything waiting now (a link came up, or a test). */
  flush(): void {
    this.#kickAll();
  }

  close(): void {
    this.#closed = true;
    for (const off of this.#offs.splice(0)) off();
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    for (const [id, w] of this.#waiters) {
      const e = this.#queue.find((q) => q.id === id);
      w({ waiting: e?.computer ?? "the other computer" });
    }
    this.#waiters.clear();
  }

  // -----------------------------------------------------------------------------------------------

  async #enqueue(e: Unstamped): Promise<Answer> {
    if (this.#closed) throw new ContractError("closed", "MOSS is stopping; the message wasn't sent");
    // The same delivery again (its id): it is the one already waiting, never a second copy.
    const held = this.#queue.find((q) => q.id === e.id);
    if (held !== undefined) return this.#wait(held);
    const entry = { ...e, v: 1, seq: this.#nextSeq++, at: this.#o.now(), tries: 0, ...this.#fenceNow() } as Entry;
    const size = Buffer.byteLength(JSON.stringify(entry, null, 2)) + 1;
    const maxEntries = this.#o.maxEntries ?? OUTBOX_MAX_ENTRIES;
    const maxBytes = this.#o.maxBytes ?? OUTBOX_MAX_BYTES;
    if (this.#queue.length >= maxEntries || this.#total() + size > maxBytes) {
      throw new ContractError("refused", `not sent: ${this.#queue.length} deliveries already wait for computers that are off, as many as MOSS keeps; try again once they are back`);
    }
    writeJsonAtomic(this.#path(entry), entry, { mode: 0o600 });
    this.#queue.push(entry);
    this.#bytes.set(entry.id, size);
    const answer = this.#wait(entry);
    this.#kick(this.#routeKey(entry));
    return answer;
  }

  #fenceNow(): { fence?: CallFence } {
    const f = this.#o.fence?.();
    return f === undefined ? {} : { fence: { scope: f.scope, epoch: f.epoch } };
  }

  /** The first answer for `e`, or `waiting` after the answer wait (or when its computer's pass ends without it). */
  #wait(e: Entry): Promise<Answer> {
    return new Promise<Answer>((resolve) => {
      const earlier = this.#waiters.get(e.id);
      let done = false;
      const timer = setTimeout(() => finish({ waiting: e.computer }), this.#o.answerWaitMs ?? OUTBOX_ANSWER_WAIT_MS);
      const finish = (a: Answer) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if ("waiting" in a) this.#tell(e, { state: "waiting", computer: a.waiting });
        if (this.#waiters.get(e.id) === finish) this.#waiters.delete(e.id);
        earlier?.(a);
        resolve(a);
      };
      this.#waiters.set(e.id, finish);
    });
  }

  #total(): number {
    let n = 0;
    for (const b of this.#bytes.values()) n += b;
    return n;
  }

  #path(e: Pick<Entry, "seq" | "id">): string {
    return join(this.#o.dir, `${String(e.seq).padStart(16, "0")}-${e.id}.json`);
  }

  #load(): void {
    let names: string[];
    try {
      names = readdirSync(this.#o.dir);
    } catch {
      return;
    }
    const loaded: Entry[] = [];
    for (const name of names) {
      const m = ENTRY_FILE.exec(name);
      if (m === null) continue;
      const path = join(this.#o.dir, name);
      try {
        const e = JSON.parse(readFileSync(path, "utf8")) as Entry;
        if (e.v !== 1 || e.id !== m[2] || e.seq !== Number(m[1]) || (e.kind !== "deliver" && e.kind !== "stop") || typeof e.computer !== "string" || typeof e.session !== "string" || typeof e.at !== "number") {
          throw new Error("not an outbox entry");
        }
        loaded.push({ ...e, tries: typeof e.tries === "number" ? e.tries : 0 });
        this.#bytes.set(e.id, statSync(path).size);
      } catch (err) {
        // Never this computer's own whole entry (a write is renamed into place whole): not one, so it is set aside.
        this.#o.log?.(`[outbox] ${name} isn't a delivery it can read (${err instanceof Error ? err.message : String(err)}); removed`);
        try { removeFileDurably(path); } catch { /* left for the next start */ }
      }
    }
    loaded.sort((a, b) => a.seq - b.seq);
    // Their senders were told they wait before the restart.
    for (const e of loaded) this.#told.add(e.id);
    this.#queue = loaded;
    this.#nextSeq = loaded.length === 0 ? 0 : loaded[loaded.length - 1]!.seq + 1;
    if (loaded.length > 0) this.#o.log?.(`[outbox] ${loaded.length} deliveries wait from before the restart`);
  }

  #route(e: Entry): OutboxRoute {
    try {
      return this.#hooks.route?.(e.session) ?? { computer: e.computer };
    } catch {
      return { computer: e.computer };
    }
  }

  #routeKey(e: Entry): string {
    const r = this.#route(e);
    return "here" in r ? "\u0000here" : r.computer.toLowerCase();
  }

  #kickAll(): void {
    for (const key of new Set(this.#queue.map((e) => this.#routeKey(e)))) this.#kick(key);
  }

  /** Starts sending what waits for one computer (its tree name, any case), unless that is going already. */
  #kick(computer: string): void {
    if (this.#closed) return;
    const key = computer === "\u0000here" ? computer : computer.toLowerCase();
    if (this.#pumping.has(key)) return;
    if (!this.#queue.some((e) => this.#routeKey(e) === key)) return;
    this.#pumping.add(key);
    void this.#pump(key).finally(() => {
      this.#pumping.delete(key);
      this.#schedule();
    });
  }

  /** Sends one computer's entries, oldest first. One that can't go now holds back everything for that computer when the
   *  computer is out of reach, else only its own lane (that sender's messages to that session), so one session's trouble
   *  never holds back another's messages. */
  async #pump(key: string): Promise<void> {
    let blocked = false;
    const held = new Set<string>();
    const tried = new Set<Entry>();
    for (;;) {
      if (this.#closed) return;
      const e = this.#queue.find((q) => !tried.has(q) && !held.has(laneOf(q)) && this.#routeKey(q) === key);
      if (e === undefined) break;
      tried.add(e);
      const age = this.#o.now() - e.at;
      if (e.kind === "stop" && age > (this.#o.stopMaxAgeMs ?? OUTBOX_STOP_MAX_AGE_MS)) {
        this.#settle(e, { refused: new ContractError("offline", `${e.computer} wasn't back within ${Math.round((this.#o.stopMaxAgeMs ?? OUTBOX_STOP_MAX_AGE_MS) / 60_000)} minutes of the stop, so ${e.session} wasn't stopped and goes on there`) });
        continue;
      }
      if (age > (this.#o.maxAgeMs ?? OUTBOX_MAX_AGE_MS)) {
        this.#settle(e, { refused: new ContractError("offline", `${e.computer} hasn't been back for ${Math.round(age / 86_400_000)} days`) });
        continue;
      }
      const route = this.#route(e);
      let answer: Answer;
      try {
        answer = { ok: await this.#try(e, route) };
      } catch (err) {
        e.tries++;
        const kind = failureOf(err);
        e.busy = isLaneBusy(err) ? (e.busy ?? 0) + 1 : 0;
        // A receiver that keeps answering `busy` (it never gets the sender's copy) is given up on after a bounded run.
        const busyTooLong = (e.busy ?? 0) >= (this.#o.busyTries ?? OUTBOX_BUSY_TRIES);
        if (kind !== "final" && !busyTooLong) {
          blocked = true;
          this.#o.log?.(`[outbox] ${e.kind === "stop" ? "a stop" : "a message"} for ${e.session} on ${"here" in route ? "this computer" : route.computer} waits (try ${e.tries}): ${err instanceof Error ? err.message : String(err)}`);
          if (kind === "computer") break;
          held.add(laneOf(e));
          continue;
        }
        answer = { refused: err };
      }
      this.#settle(e, answer);
    }
    if (blocked) this.#failedPasses++;
    else this.#failedPasses = 0;
    // What this pass didn't deliver waits: its senders are told so now, not at their answer wait's end.
    for (const e of this.#queue) {
      if (this.#routeKey(e) !== key) continue;
      const route = this.#route(e);
      this.#waiters.get(e.id)?.({ waiting: "here" in route ? e.computer : route.computer });
    }
  }

  async #try(e: Entry, route: OutboxRoute): Promise<{ disposition: Disposition; seq: number } | { stopped: boolean }> {
    const fence = e.fence === undefined ? {} : { fence: e.fence };
    if ("here" in route) {
      const local = this.#hooks.local;
      if (local === undefined) throw new ContractError("bot_asleep", "this computer's sessions aren't up yet");
      if (e.kind === "stop") {
        await local.stop(e.session, e.reason);
        return { stopped: true };
      }
      return local.deliver(e.session, { ...e.input, deliveryId: e.id });
    }
    if (e.kind === "stop") return this.#o.send.stop(route.computer, e.session, e.reason, { deliveryId: e.id, ...fence, ...(e.seenSeq === undefined ? {} : { seenSeq: e.seenSeq }) });
    return this.#o.send.deliver(route.computer, e.session, e.input, { deliveryId: e.id, ...fence });
  }

  /** The receiver answered (or the entry is given up on): it leaves the folder, and its sender hears it. */
  #settle(e: Entry, answer: Answer): void {
    const i = this.#queue.indexOf(e);
    if (i >= 0) this.#queue.splice(i, 1);
    this.#bytes.delete(e.id);
    try {
      removeFileDurably(this.#path(e));
    } catch (err) {
      // Left on the drive, it goes again after a restart: the receiver takes it once by its id.
      this.#o.log?.(`[outbox] ${e.id} wasn't removed: ${err instanceof Error ? err.message : String(err)}`);
    }
    const w = this.#waiters.get(e.id);
    // A message its sender was told waits: how it ended, in the sender's own record.
    if (w === undefined && this.#told.has(e.id)) this.#tell(e, "ok" in answer ? { state: "taken" } : "refused" in answer ? { state: "not_delivered", why: finalReason(answer.refused, e.session) } : { state: "waiting", computer: e.computer });
    this.#told.delete(e.id);
    if ("ok" in answer && e.kind === "deliver") {
      let bot: string | undefined;
      try { bot = this.#hooks.writerOf?.(e.input); } catch { /* none */ }
      if (bot !== undefined) this.#writes.note(e.session, bot);
    }
    if (w !== undefined) {
      w(answer);
      return;
    }
    if ("refused" in answer) {
      const reason = finalReason(answer.refused, e.session);
      this.#o.log?.(`[outbox] ${e.kind === "stop" ? "a stop" : "a message"} for ${e.session} on ${e.computer} won't arrive: ${reason}`);
      try { this.#hooks.onUndeliverable?.(viewOf(e), reason); } catch { /* said in the log */ }
    }
  }

  /** Says how a message stands (`onState`): `waiting` once per message; an end only after its `waiting`. */
  #tell(e: Entry, state: OutboxState): void {
    if (e.kind !== "deliver" || this.#hooks.onState === undefined) return;
    if (state.state === "waiting") {
      if (this.#told.has(e.id) || !this.#queue.includes(e)) return;
      this.#told.add(e.id);
    }
    try { this.#hooks.onState(viewOf(e), state); } catch (err) { this.#o.log?.(`[outbox] the state of ${e.id} wasn't recorded: ${err instanceof Error ? err.message : String(err)}`); }
  }

  /** While anything waits and nothing is going: the next try after the backoff. */
  #schedule(): void {
    if (this.#closed || this.#timer !== undefined || this.#queue.length === 0 || this.#pumping.size > 0) return;
    const first = this.#o.retryFirstMs ?? OUTBOX_RETRY_FIRST_MS;
    const max = this.#o.retryMaxMs ?? OUTBOX_RETRY_MAX_MS;
    const delay = Math.min(max, first * 2 ** Math.min(16, Math.max(0, this.#failedPasses - 1)));
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#kickAll();
    }, delay);
    (this.#timer as { unref?: () => void }).unref?.();
  }
}

/** The lane an entry keeps its order in: its sender (a session, a routine, the engine, a stop) and its session. */
function laneOf(e: Entry): string {
  let from = "stop";
  if (e.kind === "deliver") {
    const i = e.input;
    from = i.from === "bot" || i.from === "session" ? i.session : i.from === "agent" || i.from === "task-notification" ? i.agent : i.from === "routine" ? `routine:${i.routine}` : `engine:${i.from}`;
  }
  return `${from}\u0000${e.session}`;
}

function viewOf(e: Entry): OutboxEntryView {
  return e.kind === "deliver"
    ? { kind: "deliver", id: e.id, computer: e.computer, session: e.session, input: structuredClone(e.input), at: e.at }
    : { kind: "stop", id: e.id, computer: e.computer, session: e.session, ...(e.reason === undefined ? {} : { reason: e.reason }), ...(e.seenSeq === undefined ? {} : { seenSeq: e.seenSeq }), at: e.at };
}


/** How many sessions on other computers `ForwardedWrites` remembers, and bots per session. */
const WROTE_SESSIONS_MAX = 4_096;
const WROTE_BOTS_MAX = 16;

/** The bots whose own conversation or side thread here delivered a message to a session another computer runs (the
 *  outbox's record, made when that computer took it): the half of "that bot messaged it first" (§9.5) this computer
 *  holds, read when that session messages the bot back here (`sessionDeliveryCheck`'s `wroteFrom`). The host's own
 *  record (`botsThatWrote`) is made where a delivery lands, which is the other computer for these. */
export class ForwardedWrites {
  readonly #path: string;
  readonly #log: ((line: string) => void) | undefined;
  #wrote = new Map<string, string[]>();

  constructor(o: { path: string; log?: (line: string) => void }) {
    this.#path = o.path;
    this.#log = o.log;
    try {
      const raw = JSON.parse(readFileSync(o.path, "utf8")) as { v?: unknown; wrote?: unknown };
      if (raw.v === 1 && raw.wrote !== null && typeof raw.wrote === "object") {
        for (const [session, bots] of Object.entries(raw.wrote as Record<string, unknown>)) {
          if (Array.isArray(bots)) this.#wrote.set(session, bots.filter((b): b is string => typeof b === "string").slice(0, WROTE_BOTS_MAX));
        }
      }
    } catch {
      // None yet.
    }
  }

  /** The bots whose sessions here wrote to `session`. */
  of(session: string): readonly string[] {
    return [...(this.#wrote.get(session) ?? [])];
  }

  /** `bot`'s session here wrote to `session` (on another computer), and it was taken there. */
  note(session: string, bot: string): void {
    const have = this.#wrote.get(session) ?? [];
    if (have.includes(bot) || have.length >= WROTE_BOTS_MAX) return;
    this.#wrote.delete(session);
    this.#wrote.set(session, [...have, bot]);
    // The oldest go first past the bound: the reply stays closed until that bot writes again.
    while (this.#wrote.size > WROTE_SESSIONS_MAX) this.#wrote.delete(this.#wrote.keys().next().value!);
    try {
      writeJsonAtomic(this.#path, { v: 1, wrote: Object.fromEntries(this.#wrote) }, { mode: 0o600 });
    } catch (err) {
      this.#log?.(`[outbox] the record of ${bot}'s message to ${session} wasn't written: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
