// A bot's session with the local model behind it. Two drivers under one: the bot's own, on the model the person chose,
// and a small one on the model MOSS runs itself (`profile.ts`). Per turn:
//
//   * the bot's model IS the local one (picked, or nothing else is set up): the small driver answers;
//   * there is no connection: the small driver answers this turn, and the conversation says so in a few words. The
//     person's model stays what it is, on disk and everywhere; the next turn asks again, and once there is a way out it
//     runs on their model, told what was said meanwhile;
//   * anything else, a wrong key, an empty account, a busy provider: the bot's own driver's answer stands. Another model
//     never steps in for a problem the person should hear of.
//
// "No connection" is found in two ways: before a turn, when this computer is on no network at all or a turn just failed
// for it; and in a turn, when the provider's first try got no answer of any kind and its host can't be reached.
import type { SessionDriver, TurnControl, TurnEnd, TurnInput } from "../contracts/session-host";
import type { BotSessionContext, DriverFactory } from "../bots/service";
import { ContractError } from "../contracts/common";
import { isLocalModel, LOCAL_MODEL_GONE, type LocalModelPresence } from "./address";
import type { Meanwhile } from "./meanwhile";
import { noConnectionTo, onAnyNetwork, type LinkDeps } from "./link";

/** The record that says a turn was answered by the local model, and why (`continuity_warning`'s `warning`). */
export const LOCAL_MODEL_NOTE = "local_model";

export function localModelNoteText(name: string): string {
  return `No connection: answered by ${name} on this computer. Your own model is back when the connection is.`;
}

/** How long a provider may stay silent before its host is asked about: a network that swallows connections gives no error for a long time. */
const SILENT_MS = 6_000;
/** How long a turn that failed for want of a connection counts for the next ones, before their own model is tried anew. */
const OFFLINE_KNOWN_MS = 60_000;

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
  link?: LinkDeps;
  /** A test's: how long the provider may stay silent. */
  silentMs?: number;
  now?(): number;
  log?(line: string): void;
}

export function withLocalModel(d: LocalAwareDeps): DriverFactory {
  return (ctx) => new LocalAwareDriver(ctx, d);
}

class LocalAwareDriver implements SessionDriver {
  readonly canFold: boolean;
  readonly acksInputs = true as const;
  readonly #own: SessionDriver;
  readonly #ctx: BotSessionContext;
  readonly #d: LocalAwareDeps;
  #small: SessionDriver | undefined;
  #running: SessionDriver | undefined;
  #offlineUntil = 0;
  readonly #meanwhile: Meanwhile;

  constructor(ctx: BotSessionContext, d: LocalAwareDeps) {
    this.#ctx = ctx;
    this.#d = d;
    this.#own = d.own(ctx);
    this.canFold = this.#own.canFold;
    this.#meanwhile = d.meanwhile(ctx.sessionId);
  }

  get #now(): number { return this.#d.now?.() ?? Date.now(); }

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
        ctl.record({ type: "agent_error", threadId: this.#ctx.sessionId, message: LOCAL_MODEL_GONE, code: "local_model_unavailable" });
        return { reason: "failed", failure: "error", text: LOCAL_MODEL_GONE };
      }
      return this.#onLocal(input, ctl);
    }
    if (local === undefined || model.startsWith("winter-test/")) return this.#run(this.#own, this.#caughtUp(input), ctl);
    const endpoint = this.#d.endpointOf(model);
    const knownOffline = !onAnyNetwork(this.#d.link?.interfaces?.()) || this.#now < this.#offlineUntil;
    if (knownOffline && await noConnectionTo(endpoint, this.#d.link)) return this.#answerLocally(local, input, ctl);
    if (ctl.signal.aborted) return { reason: "interrupted" };
    return this.#ownTurn(local, endpoint, input, ctl);
  }

  /** A turn on the bot's own model, watched for its first sign of life: the local model takes over only when there was
   *  none (no text, no tool call), the provider gave no answer at all, and its host can't be reached. */
  async #ownTurn(local: LocalModelPresence, endpoint: string | undefined, input: TurnInput, ctl: TurnControl): Promise<TurnEnd> {
    let answered = false;
    let left = false;
    let looking: Promise<void> | undefined;
    let leave!: () => void;
    const leaving = new Promise<"left">((resolve) => { leave = () => resolve("left"); });
    let heard = false;
    const look = (): void => {
      if (answered || heard || looking !== undefined) return;
      looking = noConnectionTo(endpoint, this.#d.link).then((none) => {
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
    const watched: TurnControl = Object.create(ctl, { record: { value: seen } }) as TurnControl;
    const own = this.#run(this.#own, this.#caughtUp(input), watched);
    const first = await Promise.race([own, leaving]).finally(() => clearTimeout(silent));
    if (first === "left") {
      await this.#own.interrupt().catch(() => {});
      await own.catch(() => {});
      if (ctl.signal.aborted) return { reason: "interrupted" };
      return this.#answerLocally(local, input, ctl);
    }
    if (!answered) await looking;
    if (first.reason === "failed" && !answered && !heard && !ctl.signal.aborted && (left || await this.#failedForConnection(first, endpoint))) return this.#answerLocally(local, input, ctl);
    left = false;
    for (const e of held) ctl.record(e);
    if (first.reason === "end_turn") { this.#offlineUntil = 0; this.#meanwhile.clear(); }
    return first;
  }

  /** A turn that ended failed before any retry was said: the runtime's words for a request that got no answer. */
  async #failedForConnection(end: TurnEnd, endpoint: string | undefined): Promise<boolean> {
    if (!/connect|network|ENOTFOUND|EAI_AGAIN|ECONN|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|fetch failed|unable to resolve|timed? ?out/i.test(end.text ?? "")) return false;
    return noConnectionTo(endpoint, this.#d.link);
  }

  async #answerLocally(local: LocalModelPresence, input: TurnInput, ctl: TurnControl): Promise<TurnEnd> {
    this.#offlineUntil = this.#now + OFFLINE_KNOWN_MS;
    this.#d.log?.(`session ${this.#ctx.sessionId}: no connection to its model's provider; the local model answers this turn`);
    ctl.record({ type: "continuity_warning", threadId: this.#ctx.sessionId, warning: LOCAL_MODEL_NOTE, text: localModelNoteText(local.name) });
    return this.#onLocal(input, ctl);
  }

  /** One turn on the local model, remembered for the bot's own. */
  async #onLocal(input: TurnInput, ctl: TurnControl): Promise<TurnEnd> {
    const end = await this.#run(this.#smallDriver(), input, ctl);
    const asked = "text" in input && typeof input.text === "string" ? input.text : "";
    if (end.reason === "end_turn" && end.text !== undefined) this.#meanwhile.add({ asked, answered: end.text });
    return end;
  }

  /** The turn's input, led by what was said on the local model since the bot's own model last answered. */
  #caughtUp(input: TurnInput): TurnInput {
    const list = this.#meanwhile.list();
    if (list.length === 0 || !("text" in input) || typeof input.text !== "string") return input;
    const said = list.map((m) => `User: ${m.asked}\nAnswer: ${m.answered}`).join("\n");
    return { ...input, text: `[Before this message a small model on this computer answered for you in this conversation:\n${said}\nYou answer again from here.]\n\n${input.text}` } as TurnInput;
  }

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

  async compact(req: Parameters<NonNullable<SessionDriver["compact"]>>[0]): Promise<{ compacted: boolean }> {
    // The local model's own short conversation is begun anew instead (`driver.ts`), never summarized by it.
    if (isLocalModel(this.#ctx.current().model)) return { compacted: false };
    if (this.#own.compact === undefined) throw new ContractError("unsupported", "this session can't be compacted");
    return this.#own.compact(req);
  }
}
