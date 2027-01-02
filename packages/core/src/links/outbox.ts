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
// * **Held, or failed fast.** A message for a computer that is off fails; it never waits for it to come back. Only a ping
//   (`moss ping`, sessions/ping.ts: whoever sent it has gone on, a script or a build) and what a session owes a bot are held for a computer that is off: an agent's report (its turn's end or its final one) and a
//   routine's result for its bot's conversation (`heldDelivery`). It waits however long that computer is off while it is
//   paired. Everything else (a bot's, a session's or an agent's message, the engine's other notices, every stop) gets a
//   short window for a computer that is waking or reconnecting (`OUTBOX_OFFLINE_WINDOW_MS`), counted from when this
//   computer first found it out of reach since it last answered: tried on the backoff and when its link comes up, and
//   past the window refused, "Not delivered: <computer> is off" (`notDeliveredOff`), with nothing left behind. A failed dial counts the time the link already knew it was down, even before
//   the first message. A successful dial always wins. A try that may have landed (its answer lost, the link cut while it was out) is never said
//   "not delivered": past the window it is "Not confirmed: <computer> went off while it was sent; it may or may not have
//   arrived". A stop's refusal says the session may still be running there. A stop is tried once however long it took to be
//   written or to have its turn; only one from before a start, asked too long ago, is refused untried. Such a message found on
//   the drive at a start goes on as any other (one that may have landed then), refused only if its computer is off past the window, its
//   sender told once the bot side is in; one held on a busy or lease lane for a computer that is on stays queued.
//   The person's own message to such a session (`sendUser`) uses the same window and answers but is never an entry: nothing of it is
//   written, held or sent again after a restart.
// * **Retried.** An entry that couldn't go (the computer is off or still starting, the link dropped, the answer never
//   came, the receiver doesn't have the sending session's copy yet) is tried again when that computer's link comes back,
//   and on a backoff (1 s doubling to a minute) while anything waits. No timer runs while the outbox is empty. The
//   receiver's `busy` is given up on after `OUTBOX_BUSY_TRIES` in a row; an ended or unknown session (`closed`,
//   `not_found`) and every other answer is final at once (`failureOf`), but for a computer whose doors aren't up (its
//   transport "serves no" the method, as while it starts or stops), which is that computer's to come back from. A stop to
//   an older MOSS, which has the delivery door and not the stop's, is refused at once (bot-relay.ts `linkDeliverySender`),
//   so it holds nothing back.
// * **The truth to the sender.** A send waits for its answer: taken, the receiver's own answer; refused, the refusal; a
//   message the window ran out on, "Not delivered: <computer> is off". A held report that couldn't go at once, and a
//   message the receiver asks to send again (`busy`), is told "waiting for <computer>" (`waitingFor`), never "not sent"
//   for what may have landed. What is refused or given up on after the sender was told it waits is said to the sending
//   session (`onUndeliverable`).
// * **Bounded.** At most `OUTBOX_MAX_ENTRIES` entries and `OUTBOX_MAX_BYTES` bytes wait; past that a new send is refused
//   at once, said so (nothing is written). A report for a computer that is off but still paired waits for it however
//   long that takes; one for a computer the person removed is refused at its next try ("was removed", bot-relay.ts), and
//   the sender told. The receiver refuses a stop if the person wrote to the session after the copy the stop was asked on
//   (`seenSeq`).
// * **The fence** (H-M2's review: an old main's message is refused, not taken late): each try carries this computer's
//   lease fence as it is at that try, never the one an entry was written under (the epoch rises on an ordinary lapse, and
//   a message written before it is still this computer's to send). A receiver that has seen a newer lease refuses it
//   (`not_main`): this computer's view is behind, so the entry waits and goes again once it catches up, to wherever its
//   session runs then.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { DeliveredInput, Disposition } from "../contracts/session-host";
import { removeFileDurably, writeJsonAtomic } from "../sessions/atomic-file";
import type { CallFence } from "./peer-call";
import type { RelayParams } from "./relay";
import { SESSION_ID_PREFIX } from "../sessions/ids";

/** A delivery id as the protocol carries it (`DeliveryId`). */
const DELIVERY_ID = /^[A-Za-z0-9_-]{8,128}$/;

/** The most entries that wait at once, and their size together on the drive. */
export const OUTBOX_MAX_ENTRIES = 2_000;
export const OUTBOX_MAX_BYTES = 64 * 1024 * 1024;
/** How long a message or a stop is tried for a computer found out of reach (waking, reconnecting) before it is refused
 *  "Not delivered: <computer> is off". Counted from when that computer was first found out of reach, so a message to
 *  one that has been off a while is refused at its first try. Held reports never run out. */
export const OUTBOX_OFFLINE_WINDOW_MS = 30_000;
/** How long the person's own message to a session on another computer is tried at most, from the send's start: the apps give a send 30 s,
 *  so the answer (taken, refused, "Not delivered: <computer> is off", "Not confirmed") always comes first. */
export const OUTBOX_USER_ANSWER_MS = 25_000;
/** The label of an agent's report carried as the engine's notice (bots/wiring.ts `placedAgentReport`): held as a report. */
export const AGENT_REPORT_LABEL = "Agent report";
/** How long a send waits for its answer before the sender is told it waits for the computer. */
export const OUTBOX_ANSWER_WAIT_MS = 15_000;
/** The backoff between tries while something waits: from the first delay, doubling, to the last. */
export const OUTBOX_RETRY_FIRST_MS = 1_000;
export const OUTBOX_RETRY_MAX_MS = 60_000;
/** How long, and over how many tries, an entry goes again on the receiver's `busy` (or another trouble of its) in a
 *  row before it is given up on: both must have passed. Only those answers count, never a time the computer was off or
 *  still starting: a burst of passes (each send and each link coming up starts one) can't use the tries up in minutes. */
export const OUTBOX_BUSY_TRIES = 30;
export const OUTBOX_BUSY_MAX_MS = 30 * 60_000;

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
    case "refused":
    case "invalid":
    case "invalid_args":
    case "closed":
    case "unsupported":
      return "final";
    case "offline":
    case "computer_offline":
    case "timeout":
    case "cancelled":
      return "computer";
    case "busy":
      // The receiving transport's own "still starting" is the computer's, not this lane's.
      return err.detail?.["reason"] === "starting" ? "computer" : "lane";
    case "bot_asleep":
    case "not_main":
    case "fenced":
      // The bot's runner moved on, or this computer's view of the lease is behind: tried again, the route and the fence read
      // afresh.
      return "lane";
    case "not_found":
      // The receiving transport's own "serves no `link.session.deliver`": its doors aren't up (it is starting or stopping,
      // an update's restart among them), so the computer's; the host's own "no session" is final.
      return /\bserves no `/.test(err.message) ? "computer" : "final";
    default:
      // Anything else the receiver hit (`failed`: its disk, a handler's plain error; `conflict`, …) may pass on a later try:
      // tried again, for a bounded time (`OUTBOX_BUSY_MAX_MS`).
      return "lane";
  }
}

/** The session that sent a delivered input, when one did. */
export function senderOfInput(input: DeliveredInput): string | undefined {
  switch (input.from) {
    case "bot":
    case "session":
      return input.session;
    case "agent":
    case "task-notification":
      return input.agent;
    default:
      return undefined;
  }
}

/** Whether the outbox holds `input` for a computer that is off, however long that takes: what a session owes a bot, an
 *  agent's report (as itself, or as the engine's notice, `AGENT_REPORT_LABEL`) and a routine's result; and a ping. Anything else is
 *  refused once the offline window runs out. */
export function heldDelivery(input: DeliveredInput, session: string): boolean {
  // A routine's result goes to its bot's main conversation (`b_…`); the run's own input to its side thread never waits.
  if (input.from === "routine") return session.startsWith(SESSION_ID_PREFIX.bot);
  return input.from === "task-notification" || (input.from === "notice" && (input.ping !== undefined || input.label === AGENT_REPORT_LABEL));
}

/** Whether a failed try may still have landed: its answer never came (`timeout`, `cancelled`), the link was cut while it
 *  was out (`lostInFlight`), or something other than the link's own answer broke it. */
export function mayHaveLanded(err: unknown): boolean {
  if (!(err instanceof ContractError)) return true;
  if (err.code === "timeout" || err.code === "cancelled") return true;
  return (err.code === "offline" || err.code === "computer_offline") && err.detail?.["lostInFlight"] === true;
}

/** The refusal of a message or a stop whose computer stayed out of reach through the window: code `computer_offline`,
 *  `detail.notDelivered`, and the sender's words ("Not delivered: Studio is off"). A stop's says the session may still be
 *  running there. One whose try may have landed (`mayHaveLanded`, on this try or an earlier one) is "Not confirmed". */
export function notDeliveredOff(computer: string, err: unknown, o: { stop?: { session: string }; mayHaveLanded?: boolean } = {}): ContractError {
  if (o.mayHaveLanded === true || mayHaveLanded(err)) {
    const why = o.stop === undefined ? `${computer} went off while it was sent; it may or may not have arrived` : `${computer} went off while the stop was sent`;
    const text = o.stop === undefined ? `Not confirmed: ${why}` : `Not confirmed: ${why}; ${o.stop.session} may or may not have been stopped and may still be running there`;
    return new ContractError("computer_offline", text, { computer, why, notDelivered: true, mayHaveLanded: true });
  }
  const why = offReason(computer, err);
  const text = o.stop === undefined ? `Not delivered: ${why}` : `Not delivered: ${why}, so ${o.stop.session} wasn't stopped and may still be running there`;
  return new ContractError("computer_offline", text, { computer, why, notDelivered: true });
}

/** A refusal `notDeliveredOff` made (its text is the sender's whole answer). */
export function isNotDeliveredOff(err: unknown): err is ContractError {
  return err instanceof ContractError && err.detail?.["notDelivered"] === true;
}

/** Why a computer couldn't be reached, as its last try said (one that can't have landed): off, or its doors not up yet. */
function offReason(computer: string, err: unknown): string {
  if (err instanceof ContractError) {
    if (err.code === "offline" || err.code === "computer_offline") return `${computer} is off`;
    if (err.code === "busy" || err.code === "not_found") return `${computer} is starting or stopping`;
  }
  return `${computer} couldn't be reached`;
}

/** Whether the same delivery may still land after `err` (the sender is then told it waits). */
export function retryable(err: unknown): boolean {
  return failureOf(err) !== "final";
}

/** A lane answer that counts toward giving up: the receiver's own `busy`, or a trouble of its (`failed`, …). The lease's
 *  (`not_main`, `fenced`) and the bot's runner (`bot_asleep`) never do: those always go once the lease settles. */
const countsTowardGivingUp = (err: unknown): boolean =>
  failureOf(err) === "lane" && !(err instanceof ContractError && (err.code === "bot_asleep" || err.code === "not_main" || err.code === "fenced"));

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
  if (isNotDeliveredOff(err)) return String(err.detail?.["why"]);
  if (err instanceof ContractError && err.code === "closed" && err.detail?.["archived"] === true) return err.message;
  if (err instanceof ContractError && (err.code === "closed" || err.code === "not_found")) return `${session} has ended`;
  return err instanceof Error ? err.message : String(err);
}

/** The link's own legs, which this outbox drives (links/bot-relay.ts `linkDeliverySender`). */
export interface DeliverySender {
  /** Time of the last disconnect, only while the link is still down. */
  downSince?(computer: string): number | undefined;
  deliver(computer: string, session: string, input: DeliveredInput, o: { deliveryId: string; fence?: CallFence }): Promise<{ disposition: Disposition; seq: number }>;
  stop(computer: string, session: string, reason: string | undefined, o: { deliveryId: string; fence?: CallFence; seenSeq?: number }): Promise<{ stopped: boolean }>;
  /** One try of the person's own message to a session that runs on `computer` (`peer.session.send`, links/bot-relay.ts). */
  sendUser?(computer: string, session: string, p: UserRelayParams, o?: { timeoutMs?: number }): Promise<{ seq: number }>;
}

/** What one relay of the person's message carries beside the session: the message as its device sent it (its id, its signature), the device, and the stamp. The same on every try.
 *  `person`: they wrote it here themselves (`KeptAct.person`). */
export type UserRelayParams = Pick<RelayParams, "message" | "device" | "sentAt" | "spoken"> & { person?: true };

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

/** `busy`: the receiver's `busy` answers in a row. `told`: its sender was told it waits (`onState`), kept on the drive so
 *  a restart records its end, and only then. */
/** `fence`: on an entry written by an earlier build, the fence it was written under, never sent again. `busySince`: when
 *  its run of counted answers began. */
/** `hold`: a report held for a computer that is off however long that takes (`heldDelivery`); without it, the entry is
 *  refused once the offline window runs out. */
/** `maybe`: a try of it may have landed (`mayHaveLanded`), so it is never said "not delivered". */
type Entry = OutboxEntryView & { v: 1; seq: number; fence?: CallFence; tries: number; busy?: number; busySince?: number; told?: true; hold?: true; maybe?: true };

type Answer = { ok: { disposition: Disposition; seq: number } | { stopped: boolean } } | { refused: unknown } | { waiting: string };

export interface LinkOutboxOptions {
  /** The folder it keeps its entries in (`<MOSS home>/run/outbox`). */
  dir: string;
  send: DeliverySender;
  now(): number;
  /** This computer's lease fence now, carried by each try. */
  fence?(): CallFence | undefined;
  /** Tells it when a computer's link came up (by tree name). */
  watchLinks?(fn: (computer: string) => void): Unsubscribe;
  answerWaitMs?: number;
  retryFirstMs?: number;
  retryMaxMs?: number;
  maxEntries?: number;
  maxBytes?: number;
  /** How long a message or a stop is tried for a computer out of reach (`OUTBOX_OFFLINE_WINDOW_MS`); tests shorten it. */
  offlineWindowMs?: number;
  /** How long the person's own message is tried at most (`OUTBOX_USER_ANSWER_MS`); tests shorten it. */
  userAnswerMs?: number;
  busyTries?: number;
  busyMaxMs?: number;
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
  /** Entries on the drive a start couldn't read yet. */
  #unread: string[] = [];
  /** When each computer (its route key) was first found out of reach, since it last answered or its link came up: the
   *  start of the window its messages and stops are tried in. */
  readonly #offSince = new Map<string, number>();
  /** Messages and stops found on the drive at the start: one refused (its computer off past the window) waits until
   *  its sender can be told (`#attached`). */
  readonly #fromBefore = new Set<Entry>();
  /** The bot side's hooks are in: a refusal from before the start can be said to its sender. */
  #attached = false;
  /** Each entry's last failed try's error (it says why that entry is refused), and the entries with a try out now. */
  readonly #lastErr = new Map<Entry, unknown>();
  readonly #trying = new Set<Entry>();
  /** Stops whose answer wait is over: answered as soon as it is known that their computer is out of reach. */
  readonly #overdue = new Set<Entry>();
  /** When the backoff's timer fires. */
  #timerAt = 0;
  /** The person's messages waiting out a computer's window (`sendUser`): woken when that computer's link comes up. */
  readonly #userWakes = new Set<{ key: string; wake(): void }>();

  constructor(o: LinkOutboxOptions) {
    this.#o = o;
    mkdirSync(o.dir, { recursive: true, mode: 0o700 });
    try { chmodSync(o.dir, 0o700); } catch { /* a folder this process can't chmod is still its own */ }
    this.#writes = new ForwardedWrites({ path: join(o.dir, "wrote.json"), ...(o.log === undefined ? {} : { log: o.log }) });
    this.#load();
    if (o.watchLinks) {
      this.#offs.push(o.watchLinks((computer) => {
        // It is back: a later failure starts a new window.
        this.#offSince.delete(computer.toLowerCase());
        for (const w of [...this.#userWakes]) if (w.key === computer.toLowerCase()) w.wake();
        this.#kick(computer);
      }));
    }
  }

  /** The bot side's hooks (wiring.ts), once its host exists. Starts what waits from before a restart. */
  attach(hooks: OutboxHooks): void {
    this.#hooks = hooks;
    this.#attached = true;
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

  /** A message to `session`, which runs on `computer`. Resolves with the receiver's answer, or `waitingFor` when a held
   *  report waits for that computer (or the receiver asked for a message again); rejects with the receiver's refusal,
   *  "Not delivered: <computer> is off" once a message's offline window runs out, or at once when the outbox is full. */
  async deliver(computer: string, session: string, input: DeliveredInput): Promise<{ disposition: Disposition; seq: number; waitingFor?: string }> {
    const { deliveryId, ...rest } = input as DeliveredInput & { deliveryId?: string };
    // The host's own id when it gave one (made one the link can carry, the same each time), else a new one.
    const id = typeof deliveryId === "string" && deliveryId.length > 0 ? wireDeliveryId(deliveryId) : mintDeliveryId();
    const answer = await this.#enqueue({ kind: "deliver", id, computer, session, input: rest as DeliveredInput });
    if ("refused" in answer) throw answer.refused;
    if ("waiting" in answer) return { disposition: "queued", seq: 0, waitingFor: answer.waiting };
    return answer.ok as { disposition: Disposition; seq: number };
  }

  /** A stop of `session`, which runs on `computer`: `stopped` once that computer stopped it; refused once the offline
   *  window runs out (it may still be running there); `waitingFor` only when the receiver asked for it again meanwhile. */
  async stop(computer: string, session: string, reason?: string, o: { seenSeq?: number } = {}): Promise<{ stopped: boolean; waitingFor?: string }> {
    const answer = await this.#enqueue({ kind: "stop", id: mintDeliveryId(), computer, session, ...(reason === undefined ? {} : { reason }), ...(o.seenSeq === undefined ? {} : { seenSeq: o.seenSeq }) });
    if ("refused" in answer) throw answer.refused;
    if ("waiting" in answer) return { stopped: false, waitingFor: answer.waiting };
    return answer.ok as { stopped: boolean };
  }


  /** The person's own message to `session`, which runs on `computer` (a coding session, an agent; never a bot's
   *  conversation, which goes at once and is kept as a draft). Tried for a computer out of reach through the same window as a
   *  message, then refused "Not delivered: <computer> is off". Kept in memory only: nothing of it is written here, held
   *  or sent again after a restart, since the person is told the answer. Every try carries the same params (the message's own
   *  id), which the receiver takes once. A try that may have landed is "Not confirmed", never "Not delivered". The receiver's
   *  own refusal is the answer as it gave it. */
  async sendUser(computer: string, session: string, p: UserRelayParams): Promise<{ seq: number }> {
    const send = this.#o.send.sendUser;
    if (send === undefined) throw new ContractError("refused", `Not delivered: this environment can't send a message to ${computer}`);
    const key = computer.toLowerCase();
    const first = this.#o.now();
    // Never past the answer limit, counted from the start of the send; each try is held to what is left of it.
    const limit = first + (this.#o.userAnswerMs ?? OUTBOX_USER_ANSWER_MS);
    let maybe = false;
    let delay = this.#o.retryFirstMs ?? OUTBOX_RETRY_FIRST_MS;
    /** Where the last failed try left it: when its answer is due, and what that answer is. */
    let due: { at: number; answer: () => unknown } | undefined;
    for (;;) {
      if (this.#closed) throw new ContractError("closed", `${maybe ? "Not confirmed" : "Not delivered"}: MOSS stopped before ${computer} answered`, { computer, notDelivered: true });
      // The wait ended at or past the answer's time: it is given now, with no further try.
      if (due !== undefined && this.#o.now() >= due.at) throw due.answer();
      try {
        const r = await send.call(this.#o.send, computer, session, p, { timeoutMs: Math.max(1, limit - this.#o.now()) });
        this.#offSince.delete(key);
        return r;
      } catch (err) {
        const kind = failureOf(err);
        if (kind === "final") {
          // The receiver has no such session (its own answer, not the link's): said as what it means for the person.
          if (err instanceof ContractError && err.code === "not_found" && !/\bserves no `/.test(err.message)) throw new ContractError("not_found", `Not delivered: ${computer} doesn't have that session`, { computer, notDelivered: true });
          throw err;
        }
        if (mayHaveLanded(err)) maybe = true;
        const now = this.#o.now();
        if (kind === "computer") this.#noteOffline(key, computer, err, now);
        else this.#offSince.delete(key);
        const deadline = Math.min((kind === "computer" ? this.#offSince.get(key)! : first) + this.#window(), limit);
        const answer = () => (kind === "computer" ? notDeliveredOff(computer, err, { mayHaveLanded: maybe }) : err);
        if (now >= deadline) throw answer();
        due = { at: deadline, answer };
        await new Promise<void>((resolve) => {
          const wake = { key, wake: () => done() };
          const timer = setTimeout(() => done(), Math.min(delay, Math.max(1, deadline - now)));
          const done = () => {
            clearTimeout(timer);
            this.#userWakes.delete(wake);
            resolve();
          };
          this.#userWakes.add(wake);
        });
        delay = Math.min(delay * 2, this.#o.retryMaxMs ?? OUTBOX_RETRY_MAX_MS);
      }
    }
  }

  /** Tries everything waiting now (a link came up, or a test). */
  flush(): void {
    this.#kickAll();
  }

  close(): void {
    this.#closed = true;
    for (const w of [...this.#userWakes]) w.wake();
    for (const off of this.#offs.splice(0)) off();
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    for (const [id, w] of this.#waiters) {
      const e = this.#queue.find((q) => q.id === id);
      // A message or a stop whose sender waits on a computer out of reach is refused, never left for the next start; a held
      // report, and one the computer is on for (a try out, a busy lane), waits on the drive.
      if (e !== undefined && e.hold !== true && this.#offSince.has(this.#routeKey(e))) {
        // A try out now, or one before that may have landed: never "not delivered".
        const maybe = e.maybe === true || this.#trying.has(e);
        this.#drop(e);
        const why = maybe ? `MOSS stopped while it was being sent to ${e.computer}; it may or may not have arrived` : `MOSS stopped before ${e.computer} answered`;
        w({ refused: new ContractError("closed", `${maybe ? "Not confirmed" : "Not delivered"}: ${why}`, { computer: e.computer, why, notDelivered: true }) });
      } else w({ waiting: e?.computer ?? "the other environment" });
    }
    this.#waiters.clear();
  }

  // -----------------------------------------------------------------------------------------------

  async #enqueue(e: Unstamped): Promise<Answer> {
    if (this.#closed) throw new ContractError("closed", "MOSS is stopping; the message wasn't sent");
    // The same delivery again (its id): it is the one already waiting, never a second copy.
    const held = this.#queue.find((q) => q.id === e.id);
    if (held !== undefined) return this.#wait(held);
    const entry = { ...e, v: 1, seq: this.#nextSeq++, at: this.#o.now(), tries: 0, ...(e.kind === "deliver" && heldDelivery(e.input, e.session) ? { hold: true } : {}) } as Entry;
    const size = Buffer.byteLength(JSON.stringify(entry, null, 2)) + 1;
    const maxEntries = this.#o.maxEntries ?? OUTBOX_MAX_ENTRIES;
    const maxBytes = this.#o.maxBytes ?? OUTBOX_MAX_BYTES;
    if (this.#queue.length >= maxEntries || this.#total() + size > maxBytes) {
      // `busy`: a sender that holds what it sends (the engine's owed reports) tries again later; it is never final.
      throw new ContractError("busy", `not sent: ${this.#queue.length} deliveries already wait for environments that are off, as many as MOSS keeps; try again once they are back`);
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
      // A message or a stop waits for its answer through the offline window (and a try still out at its end): its sender
      // hears the answer or the refusal. This is only the bound.
      const answerWait = this.#o.answerWaitMs ?? OUTBOX_ANSWER_WAIT_MS;
      const timer = setTimeout(() => {
        // A stop for a computer out of reach is refused as that, now. One not tried yet, or out just now, hears what comes of that try.
        if (e.kind === "stop" && this.#queue.includes(e) && !("here" in this.#route(e))) {
          const key = this.#routeKey(e);
          const out = this.#trying.has(e);
          if (out || e.tries === 0 || this.#offSince.has(key)) {
            this.#overdue.add(e);
            // (One not tried itself: its computer was found out of reach by another's try.)
            if (!out) this.#expire(key, this.#lastErr.get(e) ?? new ContractError("offline", `${e.computer} is out of reach`), this.#o.now(), e);
            return;
          }
        }
        finish({ waiting: e.computer });
      }, e.hold === true ? answerWait : answerWait + 2 * this.#window());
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
    const files = names.filter((n) => ENTRY_FILE.test(n));
    this.#queue = [];
    // Never a seq an entry on the drive holds, read or not.
    this.#nextSeq = files.reduce((n, f) => Math.max(n, Number(ENTRY_FILE.exec(f)![1]) + 1), 0);
    this.#readEntries(files);
    if (this.#queue.length > 0) this.#o.log?.(`[outbox] ${this.#queue.length} deliveries wait from before the restart`);
  }

  /** Reads entries from the drive into the queue, in seq order. One that isn't an entry (never this computer's own whole
   *  entry: a write is renamed into place whole) is removed; one that can't be read now (too many open files, a file
   *  another program holds) stays, and is read again at the next try (`#unread`). */
  #readEntries(files: readonly string[]): void {
    this.#unread = [];
    for (const name of files) {
      const m = ENTRY_FILE.exec(name)!;
      const path = join(this.#o.dir, name);
      let raw: string;
      let size: number;
      try {
        raw = readFileSync(path, "utf8");
        size = statSync(path).size;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
        this.#o.log?.(`[outbox] ${name} can't be read now (${err instanceof Error ? err.message : String(err)}); it is read again later`);
        this.#unread.push(name);
        continue;
      }
      try {
        const e = JSON.parse(raw) as Entry;
        if (e.v !== 1 || e.id !== m[2] || e.seq !== Number(m[1]) || (e.kind !== "deliver" && e.kind !== "stop") || typeof e.computer !== "string" || typeof e.session !== "string" || typeof e.at !== "number") {
          throw new Error("not an outbox entry");
        }
        if (this.#queue.some((q) => q.id === e.id)) continue;
        // A report an earlier build wrote is held as one now; anything else goes on as a message (`#fromBefore`).
        const hold = e.hold === true || (e.kind === "deliver" && heldDelivery(e.input, e.session));
        // One from before the start may have been out when its engine stopped: never said "not delivered".
        const entry: Entry = { ...e, tries: typeof e.tries === "number" ? e.tries : 0, ...(hold ? { hold: true } : { maybe: true }) };
        if (!hold) delete entry.hold;
        this.#queue.push(entry);
        if (!hold) this.#fromBefore.add(entry);
        this.#bytes.set(e.id, size);
      } catch (err) {
        this.#o.log?.(`[outbox] ${name} isn't a delivery it can read (${err instanceof Error ? err.message : String(err)}); removed`);
        try { removeFileDurably(path); } catch { /* left for the next start */ }
      }
    }
    this.#queue.sort((a, b) => a.seq - b.seq);
  }

  /** The entries a start couldn't read, tried again (each pass of the backoff). */
  #readUnread(): void {
    if (this.#unread.length > 0) this.#readEntries(this.#unread);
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
    this.#readUnread();
    for (const key of new Set(this.#queue.map((e) => this.#routeKey(e)))) this.#kick(key);
    // What a start couldn't read is read again on the backoff.
    if (this.#unread.length > 0) this.#schedule();
  }

  /** A try of `e` may have landed: kept with it on the drive, so a restart says so too. */
  #markMaybe(e: Entry): void {
    if (e.maybe === true) return;
    e.maybe = true;
    if (!this.#queue.includes(e)) return;
    try {
      writeJsonAtomic(this.#path(e), e, { mode: 0o600 });
      this.#bytes.set(e.id, Buffer.byteLength(JSON.stringify(e, null, 2)) + 1);
    } catch (err) {
      this.#o.log?.(`[outbox] that ${e.id} may have landed wasn't kept: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  #noteOffline(key: string, computer: string | undefined, err: unknown, now: number): void {
    // An absent link alone proves nothing. Only a failed connection can use its history.
    // Keep the full retry window for a starting peer or a request that may have landed.
    const since = computer !== undefined && err instanceof ContractError &&
      (err.code === "offline" || err.code === "computer_offline") && !mayHaveLanded(err)
      ? this.#o.send.downSince?.(computer) : undefined;
    // A wake or network change can start a newer outage than the outbox remembers.
    this.#offSince.set(key, Math.min(now, since ?? this.#offSince.get(key) ?? now));
  }

  #window(): number {
    return this.#o.offlineWindowMs ?? OUTBOX_OFFLINE_WINDOW_MS;
  }

  /** When a message or a stop for `key` is refused: the end of that computer's window, once it was found out of reach. */
  #deadline(key: string): number | undefined {
    const since = this.#offSince.get(key);
    return since === undefined ? undefined : since + this.#window();
  }

  /** Takes an entry out of the queue and off the drive, telling no one (the caller answers its sender). */
  #drop(e: Entry): void {
    const i = this.#queue.indexOf(e);
    if (i >= 0) this.#queue.splice(i, 1);
    this.#bytes.delete(e.id);
    this.#fromBefore.delete(e);
    this.#lastErr.delete(e);
    this.#overdue.delete(e);
    try {
      removeFileDurably(this.#path(e));
    } catch (err) {
      this.#o.log?.(`[outbox] ${e.id} wasn't removed: ${err instanceof Error ? err.message : String(err)}`);
    }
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
    /** The computer was out of reach at this pass's end: its messages and stops hear at their window's end, not now. */
    let off: unknown;
    const held = new Set<string>();
    const tried = new Set<Entry>();
    for (;;) {
      if (this.#closed) return;
      const e = this.#queue.find((q) => !tried.has(q) && !held.has(laneOf(q)) && this.#routeKey(q) === key);
      if (e === undefined) break;
      tried.add(e);
      const route = this.#route(e);
      // A stop is never left to go later, whatever held it (a stop long after it was asked could end a session the person
      // went on using): one not taken within the window is refused, but never untried: a slow drive or a long turn before it
      // may have used the window up. (The receiver refuses one the person wrote after, `seenSeq`.) One from before the start
      // isn't tried so late. One whose computer is out of reach is refused as that, at its try (`#expire`).
      if (e.kind === "stop" && !this.#offSince.has(key) && (e.tries > 0 || this.#fromBefore.has(e)) && this.#o.now() - e.at > this.#window()) {
        const computer = "here" in route ? e.computer : route.computer;
        const why = `${computer} didn't take the stop in time`;
        this.#settle(e, { refused: new ContractError("timeout", `Not confirmed: ${why}, so ${e.session} may still be running there`, { computer, why, notDelivered: true }) });
        continue;
      }
      let answer: Answer;
      try {
        this.#trying.add(e);
        answer = { ok: await this.#try(e, route) };
        this.#offSince.delete(key);
      } catch (err) {
        e.tries++;
        this.#lastErr.set(e, err);
        if (mayHaveLanded(err)) this.#markMaybe(e);
        const kind = failureOf(err);
        const now = this.#o.now();
        if (kind === "computer") {
          this.#noteOffline(key, "here" in route ? undefined : route.computer, err, now);
        } else this.#offSince.delete(key);
        if (countsTowardGivingUp(err)) {
          e.busySince ??= now;
          e.busy = (e.busy ?? 0) + 1;
        } else if (kind === "computer") {
          // Off, or still starting: the run starts again when it is back.
          delete e.busySince;
          e.busy = 0;
        }
        // A receiver that keeps answering `busy` (it never gets the sender's copy), or keeps failing, is given up on after a
        // bounded run: long enough and often enough both.
        const busyTooLong = (e.busy ?? 0) >= (this.#o.busyTries ?? OUTBOX_BUSY_TRIES) && now - (e.busySince ?? now) >= (this.#o.busyMaxMs ?? OUTBOX_BUSY_MAX_MS);
        if (kind !== "final" && !busyTooLong) {
          blocked = true;
          this.#o.log?.(`[outbox] ${e.kind === "stop" ? "a stop" : e.hold === true ? "a report" : "a message"} for ${e.session} on ${"here" in route ? "this environment" : route.computer} waits (try ${e.tries}): ${err instanceof Error ? err.message : String(err)}`);
          if (kind === "computer") {
            off = err;
            // Its messages and stops whose window ran out are refused now, those behind a held report too.
            this.#expire(key, err, now);
            break;
          }
          held.add(laneOf(e));
          continue;
        }
        answer = { refused: err };
      } finally {
        this.#trying.delete(e);
      }
      this.#settle(e, answer);
    }
    if (blocked) this.#failedPasses++;
    else this.#failedPasses = 0;
    // What this pass didn't deliver waits: its senders are told so now, not at their answer wait's end. A message or a
    // stop for a computer out of reach isn't: it hears at its window's end, delivered or refused.
    for (const e of this.#queue) {
      if (this.#routeKey(e) !== key) continue;
      if (off !== undefined && e.hold !== true) continue;
      const route = this.#route(e);
      this.#waiters.get(e.id)?.({ waiting: "here" in route ? e.computer : route.computer });
    }
  }

  /** Refuses each message and stop for `key` whose window has run out (that computer has been out of reach since before
   *  it) or whose answer is overdue, "Not delivered: <computer> is off"; held reports stay. `only`: that one alone. */
  #expire(key: string, err: unknown, now: number, only?: Entry): void {
    const deadline = this.#deadline(key);
    if (deadline === undefined) return;
    for (const e of only === undefined ? [...this.#queue] : [only]) {
      if (now < deadline && !this.#overdue.has(e)) continue;
      // One from before the start is refused only once its sender can be told.
      if (e.hold === true || (this.#fromBefore.has(e) && !this.#attached) || this.#routeKey(e) !== key) continue;
      const route = this.#route(e);
      const computer = "here" in route ? e.computer : route.computer;
      // Each with its own last try's error (one never tried, the one this pass just got), and whether a try may have landed.
      this.#settle(e, { refused: notDeliveredOff(computer, this.#lastErr.get(e) ?? err, { ...(e.kind === "stop" ? { stop: { session: e.session } } : {}), mayHaveLanded: e.maybe === true }) });
    }
  }

  async #try(e: Entry, route: OutboxRoute): Promise<{ disposition: Disposition; seq: number } | { stopped: boolean }> {
    // This computer's fence now, never the one the entry was written under.
    const fence = this.#fenceNow();
    if ("here" in route) {
      const local = this.#hooks.local;
      if (local === undefined) throw new ContractError("bot_asleep", "this environment's sessions aren't up yet");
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
    // Left on the drive (it couldn't be removed), it goes again after a restart: the receiver takes it once by its id.
    this.#drop(e);
    const w = this.#waiters.get(e.id);
    // A message its sender was told waits (before a restart too, or sent again since): how it ended, in the sender's own record.
    if (e.told === true && !("waiting" in answer)) this.#tell(e, "ok" in answer ? { state: "taken" } : { state: "not_delivered", why: finalReason(answer.refused, e.session) });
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
      if (e.told === true || !this.#queue.includes(e)) return;
      e.told = true;
      // Kept with the entry: after a restart its end is recorded, and only for a message whose sender was told it waits.
      try {
        writeJsonAtomic(this.#path(e), e, { mode: 0o600 });
        this.#bytes.set(e.id, Buffer.byteLength(JSON.stringify(e, null, 2)) + 1);
      } catch (err) {
        this.#o.log?.(`[outbox] that ${e.id} waits wasn't kept: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    try { this.#hooks.onState(viewOf(e), state); } catch (err) { this.#o.log?.(`[outbox] the state of ${e.id} wasn't recorded: ${err instanceof Error ? err.message : String(err)}`); }
  }

  /** While anything waits: the next try after the backoff, or at the first window that ends sooner. */
  #schedule(): void {
    // (A computer whose pass is going is skipped when the timer fires; the others' windows still end on time.)
    if (this.#closed || (this.#queue.length === 0 && this.#unread.length === 0)) return;
    const first = this.#o.retryFirstMs ?? OUTBOX_RETRY_FIRST_MS;
    const max = this.#o.retryMaxMs ?? OUTBOX_RETRY_MAX_MS;
    let delay = Math.min(max, first * 2 ** Math.min(16, Math.max(0, this.#failedPasses - 1)));
    // A message or a stop is refused at its window's end, never only at the next backoff (a report held for days has
    // pushed that to a minute).
    const now = this.#o.now();
    for (const e of this.#queue) {
      if (e.hold === true) continue;
      for (const deadline of [this.#deadline(this.#routeKey(e)), e.kind === "stop" ? e.at + this.#window() : undefined]) {
        if (deadline !== undefined && deadline > now) delay = Math.min(delay, deadline - now + 5);
      }
    }
    // A timer already set goes on, unless this one is due sooner (a new message's window ends before the backoff).
    if (this.#timer !== undefined) {
      if (now + delay >= this.#timerAt) return;
      clearTimeout(this.#timer);
    }
    this.#timerAt = now + delay;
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
    from = i.from === "bot" || i.from === "session" ? i.session : i.from === "agent" || i.from === "task-notification" ? i.agent : i.from === "routine" ? `routine:${i.routine}` : i.from === "notice" && i.ping !== undefined ? "ping" : `engine:${i.from}`;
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
