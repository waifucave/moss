// The engine's `SessionMessenger` (spec revision 20, §9.5; contracts/session-reach.ts): the door behind the bridge's
// `SendMessage` and `ListSessions` for every agent session, a bot's agent or one the person drives (an ACP agent, MOSS's
// own coding agent). Owner: lane CM.
//
// * **One rule.** Who may reach whom is the protocol's `reachRefusal` (reach.ts), read here and nowhere else for a bridge
//   send; the bots' `sendMessageRefusal` (bots/tools.ts) is the same function. `mayReach` adds only "not ended".
// * **Both ends carry their bot as `host.callerOf` reads it:** a session's own `bot`, else its parent's, up the chain, so a
//   session with no `bot` on its view but a bot's session as its parent is a bot's session here too (a session a bot created).
//   The listing and the send read the same resolved views, so `ListSessions` is exactly what `SendMessage` delivers to.
// * **The rule reads one more fact: which bots have messaged the sender before** (`world.botsThatWrote`, the host's durable record
//   of a bot's own conversation or side thread delivering to that very session), never anything a model said.
// * **Nothing of a session the sender may not reach leaves here.** A `to` by title is looked for only among the sessions the
//   sender may reach, and a name or an id that no reachable session answers to is refused in ONE sentence whether the id
//   is unknown, ended-and-forbidden or someone else's, so a refusal tells nothing about a session the sender may not reach.
//   Message text is never logged.
// * **The limit counts every send,** refused ones too, per sending session (a guess at ids cannot go on forever), and it is
//   taken before anything else is read.
// * A delivery is `{ from: "session" }` to any coding or agent session and to another bot's conversation, from any session (the
//   receiver's `session_message`; its turn's origin is `agent`, never the person's: `originOf`); `{ from: "agent" }` from a bot's
//   agent to its own bot's conversation or side thread, as today (`deliveredAs`).
import {
  LIST_SESSIONS_MAX, ReachableSession, SESSION_MESSAGE_MAX_CHARS, SESSION_SEND_LIMIT, SESSION_SEND_WINDOW_MS, SendMessageToolInput,
  mayReach, reachRefusal, resolveSessionTo, type SessionView, type WroteFirst,
} from "@waifucave/moss-protocol";
import type { SessionMessenger, SessionMessengerWorld } from "../../contracts/session-reach";
import type { DeliveredInput, Disposition, TurnInput } from "../../contracts/session-host";
import { isNotDeliveredOff } from "../../links/outbox";
import { EXCHANGE_DEPTH_LIMIT, ExchangeDepths, brakeRefusal } from "../../sessions/exchange-depth";

export { EXCHANGE_DEPTH_LIMIT };

/** What counts a session's sends: the bots' `SendLimiter` is one. */
export interface SendSlots {
  /** Takes one send for `session`; false when it is over the limit. */
  take(session: string): boolean;
}

/** The sends of each session over the last `SESSION_SEND_WINDOW_MS`. */
export function sendSlots(now: () => number): SendSlots {
  const sent = new Map<string, number[]>();
  return {
    take(session) {
      const t = now();
      const recent = (sent.get(session) ?? []).filter((at) => t - at < SESSION_SEND_WINDOW_MS);
      const ok = recent.length < SESSION_SEND_LIMIT;
      if (ok) recent.push(t);
      if (recent.length === 0) sent.delete(session);
      else sent.set(session, recent);
      return ok;
    },
  };
}

/** The world the engine's messenger stands on: `SessionMessengerWorld`, with a delivery the host answers later and a link
 *  the session graph may take (the graph, lane CG, hears each delivery through the host). */
export interface EngineMessengerWorld extends Omit<SessionMessengerWorld, "deliver" | "link" | "botsThatWrote"> {
  /** The host's record of the bots that have messaged a session (`DurableSessionHost.botsThatWrote`); absent, none has. */
  botsThatWrote?(session: string): readonly string[];
  deliver(session: string, input: DeliveredInput): void | Promise<unknown>;
  link?(from: string, to: string): void;
  /** Why an ended session takes nothing (`DurableSessionHost.endedWhy`). */
  endedWhy?(session: string): string | undefined;
  /** The outside client a session is driven from (`DurableSessionHost.drivenFrom`): such a session takes no messages from MOSS. */
  drivenFrom?(session: string): string | undefined;
  /** The backend a dormant agent waits for (`AgentManager.waitingForBackend`): its program isn't on this computer now. */
  waitingForBackend?(session: string): string | undefined;
  /** The program of an idle agent whose backend is registered but not installed here (`AgentManager.missingProgram`). */
  missingProgram?(session: string): Promise<string | undefined>;
  /** Why an agent placed on another computer can't be reached ("Laptop is off", or removed; `AgentManager.placedOff`). */
  placedOff?(session: string): Promise<string | undefined>;
  /** A stopped session a message would start again (`DurableSessionHost.canResume`). */
  resumable?(session: string): boolean;
  /** A synced copy of a session another computer keeps (`DurableSessionHost.runsElsewhere`): a message to it goes there, where it is
   *  started again or refused with that computer's reason, even when the copy reads stopped. */
  runsElsewhere?(session: string): boolean;
}

/** The refusal for a message to an agent whose program isn't installed: said at send time, never run and failed. */
export const programMissingRefusal = (agent: string, program: string): string => `Not delivered: ${agent} can't run here: its program ${program} isn't installed on this environment`;

const MAX_CHAIN = 8;

/** What every sender is told of a message to a dormant agent whose backend plugin isn't here: it waits, with no time limit,
 *  until the program is (the same words ListAgents shows). */
export const AGENT_PROGRAM_MISSING = "waits: its agent program isn't available on this environment now";

/** What a sent message's answer tells its sender, the same words for a bot's `SendMessage` and an agent's. `waitingFor`: the
 *  target's computer answers but hasn't taken it yet (a message to a computer that is off is refused instead). */
export function deliveryOutcome(disposition: Disposition | undefined, waitingFor?: string, waitingForBackend?: string): string {
  if (waitingForBackend !== undefined) return AGENT_PROGRAM_MISSING;
  if (waitingFor !== undefined) return `${waitingFor} hasn't taken it yet; it is sent again, and you are told if it can't be delivered`;
  switch (disposition) {
    case "folded":
      return "it joins their running turn after its next tool call";
    case "turn":
      return "it starts their next turn now";
    case "queued":
      return "it waits for their next turn";
    case "interrupted":
      return "it interrupted their turn";
    case "note":
      return "it was added as a note";
    default:
      return "delivered";
  }
}

/** The views as the rule reads them: each carries its bot as `callerOf` gives it (its own, else its parent's). */
function withBots(sessions: readonly SessionView[]): Map<string, SessionView> {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const out = new Map<string, SessionView>();
  for (const s of sessions) {
    let bot = s.bot;
    let at: SessionView | undefined = s;
    for (let i = 0; bot === undefined && i < MAX_CHAIN && at?.parent !== undefined; i++) {
      at = byId.get(at.parent);
      bot = at?.bot;
    }
    out.set(s.id, bot === undefined || bot === s.bot ? s : { ...s, bot });
  }
  return out;
}

/** The form a message takes to its receiver, and so how the receiver's wire and prompt name the sender (never the person): a bot's own
 *  session to anything of a bot's is `bot`; a bot's agent to its own bot's conversation or side thread is `agent`; every other
 *  (a session to a session, a session to another bot's conversation) is that session's own message (`session`). */
export function deliveredAs(me: Pick<SessionView, "id" | "kind" | "bot">, target: Pick<SessionView, "kind" | "bot">, text: string, depth: number): DeliveredInput {
  if (me.bot !== undefined && target.bot !== undefined) {
    if (me.kind === "bot" || me.kind === "side-thread") return { from: "bot", bot: me.bot, session: me.id, text, depth };
    if ((target.kind === "bot" || target.kind === "side-thread") && target.bot === me.bot) return { from: "agent", agent: me.id, text, depth };
  }
  return { from: "session", session: me.id, text, depth };
}

const isEnded = (s: SessionView) => s.status === "stopped" || s.status === "failed";

export class EngineSessionMessenger implements SessionMessenger {
  readonly #world: EngineMessengerWorld;
  readonly #slots: SendSlots;
  /** The depth of each session's current exchange: the host's store when given (its turns feed it), else one of its own. */
  readonly #depths: ExchangeDepths;

  constructor(world: EngineMessengerWorld, slots: SendSlots = sendSlots(() => world.now()), depths: ExchangeDepths = new ExchangeDepths()) {
    this.#world = world;
    this.#slots = slots;
    this.#depths = depths;
  }

  /** A turn of `session` starts on `input` (the driver's hook): its depth is the one the input puts it at. */
  turnStarted(session: string, input: TurnInput): void {
    this.#depths.turnStarted(session, input);
  }

  /** The person answered one of `session`'s cards or questions: it is back at depth 0. */
  personSpoke(session: string): void {
    this.#depths.personSpoke(session);
  }

  /** How far the exchange `session`'s current turn is in has gone without the person. */
  depthOf(session: string): number {
    return this.#depths.depthOf(session);
  }

  /** The bots that have messaged `session` before, as the rule's third input. */
  #wroteTo(session: string): WroteFirst {
    const bots = new Set(this.#world.botsThatWrote?.(session) ?? []);
    return (bot) => bots.has(bot);
  }

  reachable(from: string): ReachableSession[] {
    const views = withBots(this.#world.sessions());
    const me = views.get(from);
    if (me === undefined) return [];
    const wrote = this.#wroteTo(from);
    const out: ReachableSession[] = [];
    for (const s of views.values()) {
      if (out.length >= LIST_SESSIONS_MAX) break;
      if (mayReach(me, s, wrote)) out.push(ReachableSession.parse(s));
    }
    return out;
  }

  /** `approve`: the approval a bot's agent's message waits for after the rule and the brake have judged it (the manager's, over the
   *  bots' approval check): the plain refusal to give the agent, or undefined to go on. Never run for a target the sender may not reach. */
  /** `waitingFor`: the target's computer answers but hasn't taken it yet. */
  async send(from: string, raw: SendMessageToolInput, approve?: (target: SessionView) => Promise<string | undefined>): Promise<{ delivered: string; disposition?: Disposition; waitingFor?: string; waitingForBackend?: string } | { refused: string }> {
    // Every send counts, the refused ones too: first, before anything is read.
    if (!this.#slots.take(from)) return { refused: `Too many messages: at most ${SESSION_SEND_LIMIT} a minute. If you and another session are answering each other, stop.` };
    const text = (raw as { message?: unknown } | null | undefined)?.message;
    if (typeof text === "string" && text.length > SESSION_MESSAGE_MAX_CHARS) return { refused: `The message is ${text.length} characters; SendMessage takes at most ${SESSION_MESSAGE_MAX_CHARS}.` };
    const input = SendMessageToolInput.safeParse(raw);
    if (!input.success) return { refused: "SendMessage takes a message and, to name a session, `to`." };
    const views = withBots(this.#world.sessions());
    const me = views.get(from);
    if (me === undefined) return { refused: "This session isn't known here." };
    const wrote = this.#wroteTo(from);
    const reachable = [...views.values()].filter((s) => mayReach(me, s, wrote));
    let to: string;
    if (input.data.to === undefined) {
      // A bot's agent with no `to` messages the bot that started it; a session the person drives names one.
      if (me.bot === undefined || me.parent === undefined) return { refused: "Name the session with `to`; ListSessions lists the ones you may message." };
      to = me.parent;
    } else {
      if (input.data.to.trim() === me.id) return { refused: reachRefusal(me, me, wrote)! };
      // ProjectMessage already names a member by exact id. A stopped one is absent from title
      // resolution, but still goes through the reach, resume and delivery checks below.
      const member = views.get(input.data.to);
      const hit = me.project?.id === me.id && member?.project?.id === me.id
        ? { session: member.id } : resolveSessionTo(input.data.to, reachable);
      if ("error" in hit) return { refused: hit.error };
      to = hit.session;
    }
    const target = views.get(to);
    // The rule decides, on the views read above: the one place a bridge send is judged. A refusal says the same of a
    // session that does not exist as of one the sender may not reach.
    if (target === undefined || reachRefusal(me, target, wrote) !== undefined) {
      return { refused: input.data.to === undefined ? "The session that started you can't be messaged now." : `No session you may message is "${input.data.to.trim()}"; ListSessions lists the ones you may.` };
    }
    if (isEnded(target) && this.#world.resumable?.(to) !== true && !(target.status === "stopped" && this.#world.runsElsewhere?.(to) === true)) {
      const why = this.#world.endedWhy?.(to);
      return { refused: `${to} has ended${why === undefined ? "" : ` (${why})`}; it takes no messages.` };
    }
    // A session an outside client drives answers MOSS's messages with a refusal: refused here, before "Sent".
    const client = this.#world.drivenFrom?.(to);
    if (client !== undefined) return { refused: `This session is driven from ${client}: message it there.` };
    // The brake, after the rule has judged the target (so what it says tells nothing of a session the sender may not reach):
    // the depth of the sender's own turn, which the engine kept, and never anything the model wrote.
    const depth = this.depthOf(from);
    if (depth + 1 > EXCHANGE_DEPTH_LIMIT) {
      return { refused: brakeRefusal(depth) };
    }
    const at = depth + 1;
    // An agent placed on a computer that is off would take it and then fail its turn: refused now, as the outbox does.
    const off = await this.#world.placedOff?.(to);
    if (off !== undefined) return { refused: `Not delivered: ${off}.` };
    const noProgram = await this.#world.missingProgram?.(to);
    if (noProgram !== undefined) return { refused: programMissingRefusal(to, noProgram) };
    const refusal = await approve?.(target);
    if (refusal !== undefined) return { refused: refusal };
    // A message to a session the person started reaches it as that session's own (`session_message`, with the sender's title
    // and id), whoever sent it, a bot's session too: never the person's. Between bot sessions it stays the bots' own forms.
    const delivered = deliveredAs(me, target, input.data.message, at);
    let answer: unknown;
    try {
      answer = await this.#world.deliver(to, delivered);
    } catch (err) {
      // A computer that is off: "Not delivered: Studio is off", its whole answer.
      return { refused: isNotDeliveredOff(err) ? `${err.message}.` : `The message wasn't sent: ${err instanceof Error ? err.message : String(err)}` };
    }
    this.#world.link?.(from, to);
    const said = answer as { disposition?: unknown; waitingFor?: unknown } | undefined;
    const disposition = typeof said?.disposition === "string" ? (said.disposition as Disposition) : undefined;
    const missing = this.#world.waitingForBackend?.(to);
    return { delivered: to, ...(disposition === undefined ? {} : { disposition }), ...(missing === undefined ? {} : { waitingForBackend: missing }), ...(typeof said?.waitingFor === "string" ? { waitingFor: said.waitingFor } : {}) };
  }
}
