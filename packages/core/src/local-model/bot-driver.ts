// A bot's session with the local model behind it. Two drivers under one: the bot's own, on the model the person chose,
// and a small one on the model MOSS runs itself (`profile.ts`). Per turn:
//
//   * the bot's model IS the local one (picked, or nothing else is set up): the small driver answers;
//   * there is no connection: what the person decided for that (`offline.ts`: the card, or their setting). Either the small driver answers this turn,
//     and the conversation says so in a few words, or the message waits in line. The person's model stays what it is, on disk and everywhere; once
//     there is a way out it answers again, told what was said meanwhile. A routine's turn asks nobody: the setting holds;
//   * anything else, a wrong key, an empty account, a busy provider: the bot's own driver's answer stands. Another model
//     never steps in for a problem the person should hear of.
//
// "No connection" is found in two ways: before a turn, when this computer is on no network at all or a turn just failed
// for it; and in a turn, when the provider's first try got no answer of any kind and its host can't be reached.
import type { SessionDriver, TurnControl, TurnEnd, TurnInput } from "../contracts/session-host";
import type { BotSessionContext, DriverFactory } from "../bots/service";
import type { SayWarning } from "../bots/warnings";
import { ContractError } from "../contracts/common";
import { isLocalModel, localModelGone, type LocalModelPresence } from "./address";
import { caughtUp, type Meanwhile } from "./meanwhile";
import { WAITING_NOTE, WAITING_TEXT, type Offline } from "./offline";

/** The record that says a turn was answered by the local model, and why (`continuity_warning`'s `warning`). */
export const LOCAL_MODEL_NOTE = "local_model";

export function localModelNoteText(name: string): string {
  return `No internet: answered by ${name} on this environment. Your own model is back when the connection is.`;
}

/** How long a provider may stay silent before its host is asked about: a network that swallows connections gives no error for a long time. */
const SILENT_MS = 6_000;

export interface LocalAwareDeps {
  /** The bot's own driver. */
  own: DriverFactory;
  /** The small one, for a context whose `current()` is on the local model. */
  small: DriverFactory;
  local(): LocalModelPresence | undefined;
  /** Where a model's provider is reached, when MOSS knows. */
  endpointOf(model: string): string | undefined;
  /** What was said on the local model since the bot's own last answered, kept over a restart (`meanwhile.ts`). */
  meanwhile(sessionId: string): Meanwhile;
  offline: Pick<Offline, "likely" | "none" | "decide" | "hold">;
  /** Whether a routine's turns go on the local model then, by the setting. */
  routinesLocally(): boolean;
  /** Puts what is said here behind the bell too (`bots/warnings.ts`). */
  tell?: SayWarning;
  /** A test's: how long the provider may stay silent. */
  silentMs?: number;
  log?(line: string): void;
}

export function withLocalModel(d: LocalAwareDeps): DriverFactory {
  return (ctx) => new LocalAwareDriver(ctx, d);
}

class LocalAwareDriver implements SessionDriver {
  readonly canFold: boolean;
  readonly acksInputs = true as const;
  /** As the bot's own says it: both of a bot's drivers are the same one. */
  readonly tellsSent?: true;
  readonly #own: SessionDriver;
  readonly #ctx: BotSessionContext;
  readonly #d: LocalAwareDeps;
  #small: SessionDriver | undefined;
  #running: SessionDriver | undefined;
  readonly #meanwhile: Meanwhile;

  constructor(ctx: BotSessionContext, d: LocalAwareDeps) {
    this.#ctx = ctx;
    this.#d = d;
    this.#own = d.own(ctx);
    this.canFold = this.#own.canFold;
    if (this.#own.tellsSent === true) this.tellsSent = true;
    this.#meanwhile = d.meanwhile(ctx.sessionId);
  }

  #smallDriver(): SessionDriver {
    const ctx = this.#ctx;
    const d = this.#d;
    // The bot as it is, on the local model: its effort means nothing there.
    const current = () => {
      const { effort: _none, ...bot } = ctx.current();
      return { ...bot, model: d.local()?.model ?? bot.model };
    };
    return (this.#small ??= d.small(Object.create(ctx, { current: { value: current } }) as BotSessionContext));
  }

  #run(driver: SessionDriver, input: TurnInput, ctl: TurnControl): Promise<TurnEnd> {
    this.#running = driver;
    return driver.turn(input, ctl).finally(() => { if (this.#running === driver) this.#running = undefined; });
  }

  async turn(input: TurnInput, ctl: TurnControl): Promise<TurnEnd> {
    const local = this.#d.local();
    const model = this.#ctx.current().model;
    if (isLocalModel(model)) {
      if (local === undefined) {
        const why = localModelGone();
        ctl.record({ type: "agent_error", threadId: this.#ctx.sessionId, message: why, code: "local_model_unavailable" });
        return { reason: "failed", failure: "error", text: why };
      }
      return this.#onLocal(input, ctl);
    }
    if (model.startsWith("winter-test/")) return this.#run(this.#own, this.#caughtUp(input), ctl);
    const endpoint = this.#d.endpointOf(model);
    if (this.#d.offline.likely() && await this.#d.offline.none(endpoint)) return this.#withoutInternet(local, input, ctl);
    if (ctl.signal.aborted) return { reason: "interrupted" };
    return this.#ownTurn(local, endpoint, input, ctl);
  }

  /** A turn on the bot's own model, watched for its first sign of life: the local model takes over only when there was
   *  none (no text, no tool call), the provider gave no answer at all, and its host can't be reached. */
  async #ownTurn(local: LocalModelPresence | undefined, endpoint: string | undefined, input: TurnInput, ctl: TurnControl): Promise<TurnEnd> {
    let answered = false;
    let left = false;
    let looking: Promise<void> | undefined;
    let leave!: () => void;
    const leaving = new Promise<"left">((resolve) => { leave = () => resolve("left"); });
    let heard = false;
    const look = (): void => {
      if (answered || heard || looking !== undefined) return;
      looking = this.#d.offline.none(endpoint).then((none) => {
        if (none && !answered && !heard && !ctl.signal.aborted) { left = true; leave(); }
        else looking = undefined;
      });
    };
    const silent = setTimeout(look, this.#d.silentMs ?? SILENT_MS);
    const seen = (e: { type: string; [k: string]: unknown }): void => {
      if (left) return;
      if (e.type === "assistant_delta" || e.type === "assistant_message" || e.type === "tool_call" || e.type === "thinking" || e.type === "thinking_delta") answered = true;
      // An HTTP status is an answer: the provider is there.
      if (e.type === "provider_retry" && e.status !== null) heard = true;
      if (e.type === "provider_retry" && e.status === null) look();
      // The failure's own row waits until it is known whether the local model answers instead.
      if (e.type === "agent_error" && !answered) { held.push(e); return; }
      ctl.record(e);
    };
    const held: { type: string; [k: string]: unknown }[] = [];
    const watched: TurnControl = Object.create(ctl, { record: { value: seen }, alive: { value: () => { if (!left) answered = true; } } }) as TurnControl;
    const own = this.#run(this.#own, this.#caughtUp(input), watched);
    const first = await Promise.race([own, leaving]).finally(() => clearTimeout(silent));
    if (first === "left") {
      await this.#own.interrupt().catch(() => {});
      await own.catch(() => {});
      if (ctl.signal.aborted) return { reason: "interrupted" };
      return this.#withoutInternet(local, input, ctl);
    }
    if (!answered) await looking;
    if (first.reason === "failed" && !answered && !heard && !ctl.signal.aborted && (left || await this.#failedForConnection(first, endpoint))) return this.#withoutInternet(local, input, ctl);
    left = false;
    for (const e of held) ctl.record(e);
    if (first.reason === "end_turn") this.#meanwhile.clear();
    return first;
  }

  /** A turn that ended failed before any retry was said: the runtime's words for a request that got no answer. */
  async #failedForConnection(end: TurnEnd, endpoint: string | undefined): Promise<boolean> {
    if (!/connect|network|ENOTFOUND|EAI_AGAIN|ECONN|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|fetch failed|unable to resolve|timed? ?out/i.test(end.text ?? "")) return false;
    return this.#d.offline.none(endpoint);
  }

  /** Without the local model there is nothing to ask: the message waits. */
  #withoutInternet(local: LocalModelPresence | undefined, input: TurnInput, ctl: TurnControl): Promise<TurnEnd> | TurnEnd {
    const session = this.#ctx.sessionId;
    const endpoint = () => this.#d.endpointOf(this.#ctx.current().model);
    if (input.from === "routine") {
      if (local !== undefined && this.#d.routinesLocally()) return this.#answerLocally(local, input, ctl);
      // A run that lost its connection goes on once it is back, and what came to the bot's conversation waits there. (One due without a connection never begins.)
      const held = this.#d.offline.hold(session, endpoint);
      if (held === "local" && local !== undefined) return this.#answerLocally(local, input, ctl);
      if (held === "wait") return { reason: "interrupted", held: true };
    } else if (this.#d.offline.decide({ session, endpoint, asks: input.from === "user" }) === "local" && local !== undefined) return this.#answerLocally(local, input, ctl);
    ctl.record({ type: "continuity_warning", threadId: session, warning: WAITING_NOTE, text: WAITING_TEXT });
    this.#d.tell?.({ warning: WAITING_NOTE, title: "No internet", said: "What you write is sent when the connection is back." });
    return { reason: "interrupted", held: true };
  }

  async #answerLocally(local: LocalModelPresence, input: TurnInput, ctl: TurnControl): Promise<TurnEnd> {
    this.#d.log?.(`session ${this.#ctx.sessionId}: no connection to its model's provider; the local model answers this turn`);
    ctl.record({ type: "continuity_warning", threadId: this.#ctx.sessionId, warning: LOCAL_MODEL_NOTE, text: localModelNoteText(local.name) });
    this.#d.tell?.({ warning: LOCAL_MODEL_NOTE, title: "The local model answers", said: `No internet: ${local.name} answers on this environment. Your own model is back when the connection is.` });
    const end = await this.#onLocal(input, ctl);
    const asked = "text" in input && typeof input.text === "string" ? input.text : "";
    if (end.reason === "end_turn" && end.text !== undefined) this.#meanwhile.add({ asked, answered: end.text });
    return end;
  }

  /** One turn on the local model. Only one asked of the bot's own model is remembered for it (`#answerLocally`): what a person
   *  wrote to the local model itself stays on this computer, whatever the bot runs on later. */
  #onLocal(input: TurnInput, ctl: TurnControl): Promise<TurnEnd> {
    return this.#run(this.#smallDriver(), input, ctl);
  }

  /** The turn's input, led by what the local model answered in the bot's own model's place since that last answered. */
  #caughtUp(input: TurnInput): TurnInput {
    const list = this.#meanwhile.list();
    if (list.length === 0 || !("text" in input) || typeof input.text !== "string") return input;
    return { ...input, text: caughtUp(list, input.text) } as TurnInput;
  }

  goesOn(): boolean { return this.#own.goesOn?.() === true || this.#small?.goesOn?.() === true; }

  async interrupt(): Promise<void> {
    await (this.#running ?? this.#own).interrupt();
  }

  async stop(): Promise<void> {
    await Promise.all([this.#own.stop(), this.#small?.stop()]);
  }

  async release(): Promise<void> {
    type Releasable = { release?(): Promise<void> };
    await Promise.all([(this.#own as Releasable).release?.(), (this.#small as Releasable | undefined)?.release?.()]);
  }

  async compact(req: Parameters<NonNullable<SessionDriver["compact"]>>[0]): ReturnType<NonNullable<SessionDriver["compact"]>> {
    // The local model's own short conversation is begun anew instead (`driver.ts`), never summarized by it.
    if (isLocalModel(this.#ctx.current().model)) return { compacted: false };
    if (this.#own.compact === undefined) throw new ContractError("unsupported", "this session can't be compacted");
    return this.#own.compact(req);
  }
}
