// THE FREE ALLOWANCE IS USED UP: what a turn does on a provider reached with the person's MOSS account (`runtime-sdk/account-use.ts`; MOSS Cloud) once the
// service says no more today. The provider's own refusal says when it goes on, so nothing is lost and nothing is asked in vain:
//
//   * the turn ends `held` and its message goes back in line, as with no internet (`local-model/offline.ts`): what the turn did before stays in the
//     conversation, and it goes on from there, told so. The start gate (`mayStart`) stays shut until the service goes on, or the session is on another model;
//   * the conversation says it: when it goes on, and the other ways. No amount, no percentage. A coding session has it once, a bot's conversation for each
//     message of the person's that waits, since the next message takes the card away;
//   * another session's turn on that provider isn't sent at all meanwhile. A restart asks once more and hears the same.
//
// A routine that is to be skipped with no internet is skipped here too. No other provider waits like this: a plan or a key of the person's own that is used
// up is theirs to hear of at once.
import type { DriverFactory } from "./bots/service";
import type { SayWarning } from "./bots/warnings";
import type { SessionRecord, TurnControl, TurnEnd, TurnInput } from "./contracts/session-host";
import { providerOfTag } from "./default-model";
import { accountProviders } from "./runtime-sdk/account-use";

/** The record that says a message waits for it (`continuity_warning`'s `warning`). */
export const ALLOWANCE_NOTE = "waiting_for_allowance";
/** Before a message whose turn was cut off by it, in the model's input alone. */
export const GOES_ON = "[You were cut off in the middle of this and go on now. What you did before is above: go on from there, and don't do again what is done. The message you were working on:]";

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
/** The runtime's words for a limit that ends at a set time (provider-runtime's `normalizeHttpError`); its minutes are rounded up. */
const LIMIT = /usage limit reached[^\n]*?resets in (\d{1,6}) min/i;

/** When the service goes on, from a failure's words. It starts anew on a full minute, which the rounding leaves only one of. */
export function limitEnds(text: string | undefined, now: number): number | undefined {
  const minutes = LIMIT.exec(text ?? "")?.[1];
  return minutes === undefined ? undefined : Math.floor((now + Number(minutes) * MINUTE) / MINUTE) * MINUTE;
}

/** "01:00", "tomorrow at 01:00", "1 January". */
export function whenWords(until: number, now: number): string {
  const at = new Date(until), today = new Date(now), tomorrow = new Date(now);
  tomorrow.setDate(today.getDate() + 1);
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  if (at.toDateString() === today.toDateString()) return time;
  if (at.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`;
  return `${at.getDate()} ${at.toLocaleString("en-GB", { month: "long" })}`;
}

/** `run`: a routine's that doesn't wait, never begun or cut off. */
export function usedUpText(o: { name: string; until: number; now: number; local: boolean; run?: "skipped" | "stopped" }): string {
  // A person's own share is new each day; only everybody's month ends later than that.
  const which = o.until - o.now > DAY ? "for this month, by everybody together" : "for today";
  if (o.run !== undefined) return `${o.name} is used up ${which}. This run ${o.run === "skipped" ? "was skipped" : "stopped before it was finished"}; the routine runs again at its next time.`;
  return `${o.name} is used up ${which}. This waits until ${whenWords(o.until, o.now)}, or goes on now with another model: ${o.local ? "the local model, " : ""}an API key or a sign-in, in Settings.`;
}

/** The same behind the bell. */
export function usedUpNotice(o: { name: string; until: number; now: number; local: boolean }): { title: string; said: string } {
  const text = usedUpText(o), at = text.indexOf(". This waits ");
  return { title: text.slice(0, at), said: `Your messages wait ${text.slice(at + ". This waits ".length).replace(", or goes on now ", ", or go on now ")}` };
}

export interface AllowanceWaitDeps {
  /** A provider's name, as the person knows it. */
  name(provider: string): string;
  /** Whether the model MOSS runs itself can answer here. */
  local(): boolean;
  /** Starts what waits in every session whose gate is open now. */
  resume(): void;
  /** Whether a held session still has something to run. */
  stillWaits(session: string): boolean;
  /** A session's records so far: a line that stands in them isn't said again. */
  history(session: string): readonly SessionRecord[];
  now?(): number;
  /** Puts it behind the bell too (`bots/warnings.ts`). */
  tell?: SayWarning;
  /** A test's: how often a change of model is looked for. */
  lookMs?: number;
}

export class AllowanceWait {
  readonly #d: AllowanceWaitDeps;
  readonly #until = new Map<string, number>();
  /** The sessions whose message waits: the model each is on now (the person may pick another meanwhile), and whether its turn had begun. */
  readonly #held = new Map<string, { model: () => string; begun: boolean }>();
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(d: AllowanceWaitDeps) { this.#d = d; }

  #now(): number { return this.#d.now?.() ?? Date.now(); }
  #ends(model: string): number | undefined {
    const until = this.#until.get(providerOfTag(model) ?? "");
    return until !== undefined && until > this.#now() ? until : undefined;
  }

  /** Whether a turn on this model waits like this at all. */
  applies(model: string): boolean { return accountProviders().has(providerOfTag(model) ?? ""); }

  /** Whether nothing more is answered there now, as heard before. */
  usedUp(model: string): boolean { return this.#ends(model) !== undefined; }

  /** A turn failed: whether for this, in which case it is known from now on when the service goes on. */
  heard(model: string, text: string | undefined): boolean {
    const until = limitEnds(text, this.#now());
    if (until === undefined || !this.applies(model)) return false;
    this.#until.set(providerOfTag(model)!, until);
    return true;
  }

  /** A session's message waits. The line to say about it, unless the conversation has it; `each`: unless it was said since the person's last message (a
   *  bot's conversation, where a message takes the card away). */
  hold(session: string, model: () => string, begun: boolean, each = false): string | undefined {
    this.#held.set(session, { model, begun: begun || this.#held.get(session)?.begun === true });
    this.#timer ??= setInterval(() => this.look(), this.#d.lookMs ?? 5_000);
    this.#timer.unref?.();
    const text = this.line(model()), all = this.#d.history(session);
    return (each ? all.slice(all.findLastIndex((r) => r.type === "input" && r.input.from === "user" && r.requeues === undefined) + 1) : all).some((r) => r.type === "driver" && r.event["warning"] === ALLOWANCE_NOTE && r.event["text"] === text) ? undefined : text;
  }

  line(model: string, run?: "skipped" | "stopped"): string {
    const provider = providerOfTag(model) ?? "", now = this.#now();
    return usedUpText({ name: this.#d.name(provider), until: this.#until.get(provider) ?? now, now, local: this.#d.local(), ...(run === undefined ? {} : { run }) });
  }

  /** A bot's message waits: said behind the bell too. */
  tell(model: string): void {
    const provider = providerOfTag(model) ?? "", now = this.#now(), until = this.#until.get(provider) ?? now;
    this.#d.tell?.({ warning: ALLOWANCE_NOTE, ...usedUpNotice({ name: this.#d.name(provider), until, now, local: this.#d.local() }), of: provider, until });
  }

  /** What leads the message of a session that was cut off, once. */
  goesOn(session: string): string | undefined {
    const at = this.#held.get(session);
    this.#held.delete(session);
    return at?.begun === true ? GOES_ON : undefined;
  }

  /** What a further message of a session whose message waits is told: that it waits too. */
  waits(session: string): { warning: string; text: string } | undefined {
    const at = this.#held.get(session);
    return at === undefined || this.#ends(at.model()) === undefined ? undefined : { warning: ALLOWANCE_NOTE, text: this.line(at.model()) };
  }

  /** The host's start gate. */
  mayStart(session: string): boolean {
    const at = this.#held.get(session);
    return at === undefined || this.#ends(at.model()) === undefined;
  }

  /** The account changed, or the provider was turned on or off: what was heard was another's. */
  forget(provider: string): void { if (this.#until.delete(provider)) this.look(); }

  look(): void {
    let open = false, waits = false;
    for (const [session, at] of [...this.#held]) {
      if (!this.#d.stillWaits(session)) this.#held.delete(session);
      else if (this.#ends(at.model()) === undefined) open = true;
      else waits = true;
    }
    if (!waits) this.close();
    if (open) this.#d.resume();
  }

  close(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }
}

/** Leads an input's words with a line for the model alone. */
export const ledBy = <T extends object>(input: T, line: string | undefined): T =>
  line === undefined || !("text" in input) || typeof input.text !== "string" ? input : { ...input, text: `${line}\n\n${input.text}` };

/** A bot's driver whose message waits while its provider's allowance is used up. `skip`: a routine's turn that doesn't wait. */
export function withAllowanceWait(own: DriverFactory, wait: AllowanceWait, skip: (routine: string) => boolean): DriverFactory {
  return (ctx) => {
    const driver = own(ctx);
    const turn = driver.turn.bind(driver);
    const model = () => ctx.current().model;
    const held = (input: TurnInput, ctl: TurnControl, begun: boolean): TurnEnd => {
      if (input.from === "routine" && skip(input.routine)) {
        const text = wait.line(model(), begun ? "stopped" : "skipped");
        return { reason: "failed", failure: "error", text, said: text };
      }
      const text = wait.hold(ctx.sessionId, model, begun, ctx.kind === "bot");
      if (text !== undefined) ctl.record({ type: "continuity_warning", threadId: ctx.sessionId, warning: ALLOWANCE_NOTE, text });
      wait.tell(model());
      return { reason: "interrupted", held: true };
    };
    driver.turn = async (input: TurnInput, ctl: TurnControl): Promise<TurnEnd> => {
      if (wait.applies(model()) && wait.usedUp(model())) return held(input, ctl, false);
      const led = ledBy(input, wait.goesOn(ctx.sessionId));
      if (!wait.applies(model())) return turn(led, ctl);
      const on = model();
      let begun = led !== input;
      const errors: Parameters<TurnControl["record"]>[0][] = [];
      const record: TurnControl["record"] = (e) => {
        if (e.type === "assistant_message" || e.type === "tool_call") begun = true;
        if (e.type === "agent_error" && e["code"] === "rate_limit") errors.push(e); else ctl.record(e);
      };
      const end = await turn(led, Object.create(ctl, { record: { value: record } }) as TurnControl);
      const said = [end.text, ...errors.map((e) => e["detail"] ?? e["message"])].find((t): t is string => typeof t === "string" && LIMIT.test(t));
      if (end.reason === "failed" && !ctl.signal.aborted && wait.heard(on, said)) return held(input, ctl, begun);
      for (const e of errors) ctl.record(e);
      return end;
    };
    return driver;
  };
}
