// Lane D's `BotRelay` over the link (D-M2's ask; spec §6.4 "Messages, interrupts and the main computer"): how a
// message reaches a bot's conversation when it runs on another computer.
//
// * **The user's message** goes through the one door (`session.send`, sessions/kept-there.ts; to an older MOSS as
//   `peer.session.send`, relay.ts), as its device sent it, signature and all; the
//   computer running the bot checks the signature and decides whether the turn is the user's.
//   The same door takes the person's message for any other session the receiving computer runs (an agent, a coding session;
//   a side thread answers as it does the person's own message there, that it takes none): only from a paired, unrevoked
//   computer of his, with the same checks (rpc.ts `peerSessionMethods`). The sender tries it through the offline window like
//   any message (outbox.ts `sendUser`: in memory, never written or held, every try the same params) and is told "Not delivered:
//   <computer> is off" past it; a bot's conversation still goes at once and is kept as a draft.
// * **Another session's message** (a bot's `SendMessage`, a routine's result, an agent's report) goes as the link's own
//   `link.session.deliver`. The receiver takes it only from a paired computer, and only as what it says it is (a bot's
//   or a routine's message is never the user's: lane D's host keeps `originOf`):
//   - the request must be the protocol's own `link.session.deliver` (the schema, strict per kind), its `computer` the
//     link's own peer;
//   - its session must be a bot's (`botDeliveryCheck`) — never an agent's, a coding session or anything else of the
//     user's: a bot's main conversation, for a bot installed here, or one of its side threads, but a side thread only
//     from that same bot (a side thread runs a routine, maybe at a raised level the user said yes to: no other bot, no
//     agent, routine or agent's report steers it — those go to the bot's main conversation);
//   - a routine's message names one of the target bot's synced routines, and comes from that routine's computer;
//   - a bot's message (`botSenderCheck`) names a session of its own: from its main conversation (`b_<bot>`), only the
//     computer that runs that bot sends it; from another session of the bot (a side thread, which may run elsewhere),
//     never another bot's main conversation.
// * **Any session's message to any session** (lead L10): a coding session, an agent or a side thread that runs on another
//   computer than the sender's copy of it is reached the same way (`from: "session"` too), and so is its stop
//   (`link.session.stop`). The receiver judges each with its OWN views (`sessionDeliveryCheck`): the session must run
//   here; the sending session's own copy here must say it runs on the sending computer (a bot's main conversation: the
//   computer running that bot); and the protocol's one reach rule (`reachRefusal`) must let the sender reach it, with
//   "a bot messaged it first" read from this computer's own records. A sender whose copy hasn't reached this computer
//   yet is answered `busy`, so its outbox tries again (links/outbox.ts). An agent this computer runs for another
//   computer's bot (agents/remote.ts) has no copy here, since that computer keeps its session: this computer's own record of
//   it (`peerAgents`, made when that computer opened it) vouches for it, to that computer only.
// * Every delivery carries the sender's id for it (`deliveryId`), the same on each try: the receiver's host takes it once.
// * Computers are named by their tree name (`DeviceRecord.computer`), as lane D's main computer names them.
import { missing, type TellsMissing } from "../sessions/missing";
import { windowWords } from "../mcp-apps/window-words";
import { DEVICES_METHODS, LINK_FEATURE_APPROVAL_NOTE, LINK_FEATURE_OUTSIDE, LINK_FEATURE_PING, LINK_FEATURE_SAID, LINK_FEATURE_SUMMARY, LINK_FEATURE_UNASKED, reachRefusal, SESSIONS_METHODS, type RoutineView, type SessionView } from "@waifucave/moss-protocol";
import { mainSessionIdFor, SESSION_ID_PREFIX } from "../sessions/ids";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { Link, LinkTransport } from "../contracts/link-transport";
import { NOT_ASKED, NOT_CARRIED } from "../agents/older-place";
import type { DeliveredInput, Disposition } from "../contracts/session-host";
import type { FileDeviceRegistry } from "../devices/registry";
import { type CallFence, fenceOf } from "./peer-call";
import { failureOf, mayHaveLanded, notDeliveredOff, OUTBOX_USER_ANSWER_MS, senderOfInput, type DeliverySender, type LinkOutbox, type UserRelayParams } from "./outbox";
import type { RelayParams } from "./relay";
import { reportWords } from "../projector/failure-words";

/** The link's own request for another session's message to a session on the receiving computer. */
export const SESSION_DELIVER = "link.session.deliver";
/** The link's own request to stop a session that runs on the receiving computer. */
export const SESSION_STOP = "link.session.stop";

/** What `link.session.deliver` takes (B's #187): a bot's, an agent's, another session's, a routine's message, a task
 *  notification, or the engine's own word (a notice, which starts a turn, or a note, which waits for one). */
const DELIVERED_FROM = new Set(["bot", "agent", "session", "task-notification", "routine", "notice", "note"]);

/** How long one try waits for the receiver's answer before the outbox counts it as not answered (and tries again). */
const DELIVERY_TIMEOUT_MS = 30_000;

/** D's `BotRelay` (bots/service.ts), structurally. */
export interface LinkBotRelay {
  sendUser(computer: string, session: string, p: UserRelayParams): Promise<{ seq: number }>;
  deliver(computer: string, session: string, input: DeliveredInput): Promise<{ disposition: Disposition; seq: number }>;
  /** The person's message to a session other than a bot's conversation that runs on `computer` (an agent, a coding session):
   *  tried through the offline window and then refused "Not delivered: <computer> is off" (outbox.ts `sendUser`); never held. */
  sendUserToSession?(computer: string, session: string, p: UserRelayParams): Promise<{ seq: number }>;
}

/** The device a computer's tree name names, among the paired computers. */
export function deviceOfComputer(registry: Pick<FileDeviceRegistry, "list">, computer: string): string | undefined {
  const lower = computer.toLowerCase();
  return registry.list().find((d) => d.runsCore && d.computer?.toLowerCase() === lower)?.id;
}

/** Whether the environment of this name was one of the person's and isn't any more. */
export function outOfDevices(registry: Pick<FileDeviceRegistry, "list" | "all">, computer: string): boolean {
  const lower = computer.toLowerCase();
  return deviceOfComputer(registry, computer) === undefined && registry.all().some((d) => d.runsCore && d.revokedAt !== undefined && d.computer?.toLowerCase() === lower);
}

/** The link's own legs of a delivery and a stop, for the outbox (links/outbox.ts): one try each, the codes as the link
 *  or the receiver gave them, a computer that isn't paired refused. `self`: this computer's tree name. */
export function linkDeliverySender(o: { transport: Pick<LinkTransport, "connect"> & Partial<Pick<LinkTransport, "links">>; registry: Pick<FileDeviceRegistry, "list">; self: () => string; timeoutMs?: number }): DeliverySender {
  const device = (computer: string): string => {
    const id = deviceOfComputer(o.registry, computer);
    // Removed from the person's computers (revoked, or gone from the registry): final, never held for it.
    if (!id) throw new ContractError("refused", `${computer} was removed from your environments`);
    return id;
  };
  const timeoutMs = o.timeoutMs ?? DELIVERY_TIMEOUT_MS;
  return {
    downSince(computer) {
      const id = deviceOfComputer(o.registry, computer);
      const view = o.transport.links?.().find((v) => v.peer === id);
      return view?.up === false ? view.since : undefined;
    },
    async deliver(computer, session, input, x) {
      const link = await o.transport.connect(device(computer), { fresh: true });
      return link.request<{ disposition: Disposition; seq: number }>(SESSION_DELIVER, { id: session, computer: o.self(), deliveryId: x.deliveryId, input: inputForPeer(wireInput(input), link.view().features), ...(x.fence ? { fence: x.fence } : {}) }, { timeoutMs });
    },
    async sendUser(computer, session, p, x) {
      const id = deviceOfComputer(o.registry, computer);
      if (!id) throw new ContractError("refused", `Not delivered: ${computer} was removed from your environments`);
      // The time the try may take counts from here, the dial included: what the dial used is not given to the request again.
      const began = performance.now();
      const link = await o.transport.connect(id, { fresh: true }).catch((err: unknown) => {
        if (err instanceof ContractError && err.detail?.["revoked"] === true) throw new ContractError("refused", `Not delivered: ${computer} has removed this environment from your environments`);
        throw err;
      });
      const left = x?.timeoutMs === undefined ? timeoutMs : Math.min(timeoutMs, x.timeoutMs - (performance.now() - began));
      // Nothing was sent: the dial took the whole time, so it can't have landed.
      if (left < 1) throw new ContractError("computer_offline", `${computer} couldn't be reached in time`);
      try {
        // Bounded as every try is: a hung answer is a try that may have landed, and the window then decides.
        return await sendOn(link, o.self(), relayParams(session, p), Math.floor(left), p.person);
      } catch (err) {
        // An older MOSS takes this door for a bot's conversation only, and says so.
        if (err instanceof ContractError && err.code === "refused" && err.message.includes("reaches only a bot's main conversation")) {
          throw new ContractError("refused", `Not delivered: ${computer}'s MOSS is older and can't take a message for ${session} from another environment; update MOSS on ${computer}, then send it again`);
        }
        if (!servesNo(err, DEVICES_METHODS.peerSessionDeliver.name)) throw err;
        // No door for the person's message there: an older MOSS (it has the delivery door, not this one), or a computer whose doors are down
        // (starting or stopping: that computer's to come back from). The probe is held to what is left of the try's time, so the answer
        // still comes inside the send's limit.
        const spare = x?.timeoutMs === undefined ? timeoutMs : Math.min(timeoutMs, x.timeoutMs - (performance.now() - began));
        if (spare < 1) throw err;
        const older = await link.request(SESSION_DELIVER, {}, { timeoutMs: Math.floor(spare) }).then(() => true, (probe: unknown) => failureOf(probe) === "final");
        if (older) throw new ContractError("refused", `Not delivered: ${computer}'s MOSS is older and can't take a message for ${session} from another environment; update MOSS on ${computer}, then send it again`);
        throw err;
      }
    },
    async stop(computer, session, reason, x) {
      const link = await o.transport.connect(device(computer), { fresh: true });
      try {
        return await link.request<{ stopped: boolean }>(SESSION_STOP, {
          id: session, computer: o.self(), deliveryId: x.deliveryId, ...(reason === undefined ? {} : { reason: reason.slice(0, 200) }),
          ...(x.seenSeq === undefined ? {} : { seenSeq: x.seenSeq }), ...(x.fence ? { fence: x.fence } : {}),
        }, { timeoutMs });
      } catch (err) {
        if (!servesNo(err, SESSION_STOP)) throw err;
        // No stop door there: its doors are down (it is starting or stopping: that computer's to come back from, as the
        // outbox holds it), or it is an older MOSS, which has the delivery door and not the stop. The delivery door answers a
        // request that is no message as such ("invalid") and does nothing; an older MOSS's stop is final at once, so it
        // holds back nothing else for that computer.
        const older = await link.request(SESSION_DELIVER, {}, { timeoutMs }).then(() => true, (probe: unknown) => failureOf(probe) === "final");
        if (older) throw new ContractError("refused", `${computer}'s MOSS is older and can't take a stop from another environment; update MOSS on ${computer}, then stop ${session} again`);
        throw err;
      }
    },
  };
}

/** The params of one relay of the person's message (the same on every try; checked as `relayUserMessage` checks them). */
function relayParams(session: string, p: UserRelayParams): RelayParams {
  const parsed = DEVICES_METHODS.peerSessionDeliver.params.safeParse({ id: session, message: p.message, device: p.device, sentAt: p.sentAt, ...(p.spoken !== undefined ? { spoken: p.spoken } : {}) });
  if (!parsed.success) throw new ContractError("invalid", "peer.session.send: bad params");
  return parsed.data;
}

/** One try of the person's message on a link: by the one door there (`session.send`, sessions/kept-there.ts), or by an older one's own request. The
 *  answer, a refusal and a lost answer are the same either way, and both together take no longer than `timeoutMs`. */
async function sendOn(link: Pick<Link, "request">, self: string, params: RelayParams, timeoutMs: number, person?: true): Promise<{ seq: number }> {
  const { id, message, ...sent } = params, began = performance.now(), door = DEVICES_METHODS.linkAgentPlace.name;
  try {
    return (await link.request<{ result: { seq: number } }>(door, { computer: self, call: "session.act", params: { method: SESSIONS_METHODS.sessionSend.name, params: { id, message }, sent, ...windowWords.carried(message.clientMessageId), ...(person === undefined ? {} : { person }) } }, { timeoutMs })).result;
  } catch (err) {
    if (!servesNo(err, door) && !(err instanceof ContractError && err.code === "invalid" && (err.message.endsWith(NOT_ASKED) || err.message.endsWith(NOT_CARRIED)))) throw err;
    const left = Math.floor(timeoutMs - (performance.now() - began));
    // (Nothing was taken: that one knows no such call.)
    if (left < 1) throw new ContractError("offline", "the time ran out before the message was sent");
    return link.request<{ seq: number }>(DEVICES_METHODS.peerSessionDeliver.name, params, { timeoutMs: left });
  }
}

/** The receiving transport's own answer that it serves no `method` (links/transport.ts `serve`). */
export function servesNo(err: unknown, method: string): boolean {
  return err instanceof ContractError && err.code === "not_found" && err.message.includes(`serves no \`${method}\``);
}

/** A report without what stays on this computer (`DeliveredInput`): how long it took. */
function untimed(input: DeliveredInput): DeliveredInput {
  if (input.from !== "task-notification") return input;
  const { tookMs: _t, ...rest } = input;
  return rest;
}

/** The input as the protocol carries it: the delivery id travels beside it, never in it (each kind is strict). */
function wireInput(input: DeliveredInput): DeliveredInput {
  const { deliveryId: _id, ...rest } = untimed(input) as DeliveredInput & { deliveryId?: unknown };
  return rest as DeliveredInput;
}

/** `input` as the receiving computer takes it: a field an older MOSS doesn't know, and so refuses, only for one whose hello
 *  names it. A notice's `approval` (`LINK_FEATURE_APPROVAL_NOTE`): without it the notice stands alone. A failure's `said`
 *  (`LINK_FEATURE_SAID`): without it the receiver words the text (`worded`), or, older still, shows it. A session's message's `summary`
 *  (`LINK_FEATURE_SUMMARY`): without it the message arrives as it always did. A message between sessions goes with `depth: 0`: a MOSS from before
 *  2026-12-29 counts how many went without the person, and takes one that says nothing of it as the last it lets through. */
export function inputForPeer(whole: DeliveredInput, peerFeatures: readonly string[] | undefined): DeliveredInput {
  const began = peerFeatures?.includes(LINK_FEATURE_OUTSIDE) === true ? whole : without(whole, "outside");
  const input = began.from === "routine" || peerFeatures?.includes(LINK_FEATURE_UNASKED) === true ? began : without(began, "unasked");
  if (input.from === "notice" && input.approval !== undefined && peerFeatures?.includes(LINK_FEATURE_APPROVAL_NOTE) !== true) {
    const { approval: _a, ...rest } = input;
    return inputForPeer(rest, peerFeatures);
  }
  if (input.from === "notice" && input.ping !== undefined && peerFeatures?.includes(LINK_FEATURE_PING) !== true) {
    const { ping: _p, ...rest } = input;
    return rest;
  }
  if ((input.from === "task-notification" || input.from === "routine") && input.said !== undefined && peerFeatures?.includes(LINK_FEATURE_SAID) !== true) {
    const { said: _s, ...rest } = input;
    return rest;
  }
  // (Its text says by itself what it is. Routines run where the bots do, so only an environment that hasn't taken them over yet sends one.)
  if (input.from === "routine" && input.wakes !== undefined) {
    const { wakes: _w, ...rest } = input;
    return rest;
  }
  if ((input.from === "bot" || input.from === "agent" || input.from === "session") && input.summary !== undefined && peerFeatures?.includes(LINK_FEATURE_SUMMARY) !== true) {
    const { summary: _s, ...rest } = input;
    return counted(rest);
  }
  return counted(input);
}
/** Without who began it (`LINK_FEATURE_UNASKED`, `LINK_FEATURE_OUTSIDE`): an older MOSS takes it as it always did. (A routine's own `unasked` is older.) */
function without(input: DeliveredInput, field: "unasked" | "outside"): DeliveredInput {
  if (!(field in input)) return input;
  const { [field]: _f, ...rest } = input as DeliveredInput & { unasked?: true; outside?: true };
  return rest as DeliveredInput;
}
const counted = (input: DeliveredInput): DeliveredInput => (input.from === "bot" || input.from === "agent" || input.from === "session" ? { ...input, depth: 0 } as unknown as DeliveredInput : input);
/** And the count such a MOSS sends goes nowhere here. */
function uncounted(input: DeliveredInput): DeliveredInput {
  const { depth: _d, ...rest } = input as DeliveredInput & { depth?: unknown };
  return rest as DeliveredInput;
}

/** A failure that came without the person's sentence (from an older MOSS) gets it here; `text` stays what the model reads. */
function worded(input: DeliveredInput): DeliveredInput {
  const failed = input.from === "task-notification" ? input.stopReason === "error" : input.from === "routine" && input.failed === true;
  if (!failed || (input.from !== "task-notification" && input.from !== "routine") || input.said !== undefined) return input;
  const said = reportWords(input.text);
  return said === undefined ? input : { ...input, said };
}

/** `fence`: this computer's lease token (`MainLease.fence()`), stamped on every message it delivers for its bots.
 *  `self`: this computer's tree name, which the receiver checks against the link's peer. */
export function linkBotRelay(o: { transport: Pick<LinkTransport, "connect">; registry: Pick<FileDeviceRegistry, "list">; self: () => string; fence?: () => CallFence; /** How long the person's message is tried at most (`OUTBOX_USER_ANSWER_MS`); tests shorten it. */ userAnswerMs?: number }): LinkBotRelay {
  const device = (computer: string): string => {
    const id = deviceOfComputer(o.registry, computer);
    if (!id) throw new ContractError("bot_asleep", `${computer} isn't a paired environment`);
    return id;
  };
  const asleep = (computer: string, err: unknown): never => {
    // The computer running the bot can't be reached: the draft is kept (§6.4), and the error says so.
    if (err instanceof ContractError && (err.code === "offline" || err.code === "computer_offline")) throw new ContractError("bot_asleep", `can't reach ${computer}, the environment running the bot`);
    throw err;
  };
  return {
    async sendUser(computer, session, p) {
      const peer = device(computer);
      const params = relayParams(session, p);
      // The apps give a send 30 s and then keep the draft, so the answer always comes within the limit counted from the send's start (the
      // dial included), each request given what is left of it: a message that landed late would otherwise be sent again under a new id.
      const began = performance.now();
      const limit = o.userAnswerMs ?? OUTBOX_USER_ANSWER_MS;
      const left = () => Math.floor(limit - (performance.now() - began));
      const link = await o.transport.connect(peer).catch((err: unknown) => asleep(computer, err));
      // Nothing was sent: the dial took the whole time.
      if (left() < 1) return asleep(computer, new ContractError("offline", `${computer} couldn't be reached in time`));
      try {
        return await sendOn(link, o.self(), params, left(), p.person);
      } catch (e) {
        // The request went out and its answer didn't come: it may have landed, so never "asleep" (the draft would be sent again).
        if (mayHaveLanded(e)) throw notDeliveredOff(computer, e, { mayHaveLanded: true });
        if (!servesNo(e, DEVICES_METHODS.peerSessionDeliver.name)) return asleep(computer, e);
        // No door for the person's message there: an older MOSS, which has the delivery door and not this one (it answers a
        // request that is no message as such, "invalid", and does nothing), or a computer whose doors are down (starting or
        // stopping), which is asleep as far as the person is concerned.
        if (left() < 1) return asleep(computer, new ContractError("offline", `${computer} serves no message door`));
        const older = await link.request(SESSION_DELIVER, {}, { timeoutMs: left() }).then(() => true, (probe: unknown) => failureOf(probe) === "final");
        if (older) throw new ContractError("refused", `Not delivered: ${computer}'s MOSS is older and can't take a message from another environment; update MOSS on ${computer}, then send it again`);
        return asleep(computer, new ContractError("offline", `${computer} serves no message door`));
      }
    },
    async deliver(computer, session, input) {
      try {
        const link = await o.transport.connect(device(computer));
        const fence = o.fence?.();
        return await link.request<{ disposition: Disposition; seq: number }>(SESSION_DELIVER, { id: session, computer: o.self(), input: inputForPeer(untimed(input), link.view().features), ...(fence ? { fence } : {}) });
      } catch (e) {
        return asleep(computer, e);
      }
    },
  };
}

/** What the receiving side checks of a delivery beyond its shape: where it goes and who it says it's from. Throws. */
export type DeliveryCheck = (session: string, input: DeliveredInput, peer: { device: string; computer: string }) => void;

/** The receiver's views, as `sessionDeliveryCheck` reads them (lane D's host, its bots, its synced routines). */
export interface DeliveryViews {
  host: { get(id: string): Pick<SessionView, "id" | "kind" | "bot" | "computer" | "startedBy" | "parent"> | undefined; botsThatWrote?(id: string): readonly string[] } & TellsMissing;
  bots: { has(bot: string): boolean; computerFor(bot: string): string | undefined };
  /** The synced routines (the bot side's engine): a routine's message must name one of the target bot's. Without
   *  them, no routine's message is taken. */
  routines?: { get(id: string): Pick<RoutineView, "bot" | "computer"> | undefined };
  /** This computer's tree name. */
  computer: () => string;
  /** The bots whose sessions here delivered a message to a session on another computer (the outbox's own record,
   *  `ForwardedWrites`): read, with the host's own record, as "that bot messaged it first" (§9.5). */
  wroteFrom?: (session: string) => readonly string[];
  /** The agents this computer runs for other computers' bots (agents/manager.ts `peerHosted`): the device that opened
   *  each, and the bot it named then. The sending computer keeps such an agent's session, so there is no copy of it here. */
  peerAgents?: { get(id: string): { device: string; bot?: string } | undefined };
}

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The receiver's judgement of another computer's delivery, with its own views only:
 *  * the session runs here: a bot's main conversation of a bot this computer runs now, or any other session whose view
 *    names this computer (another computer's copy here is refused; the sender's outbox finds the runner);
 *  * a side thread takes only its own bot's message (`from: "bot"`), and a routine's result goes only to its bot's
 *    conversation, from the computer running that routine;
 *  * the sending session (a bot's, an agent's, another session's, an agent's report) runs on the sending computer, as
 *    this computer's own copy of it says (`busy` while it has none yet, so the sender tries again);
 *  * the reach rule (`reachRefusal`) lets that session message this one. */
export function sessionDeliveryCheck(o: DeliveryViews): DeliveryCheck {
  return (session, input, peer) => {
    const view = o.host.get(session);
    const here = o.computer();
    // One that can't be read now is asked again, not given up.
    if (view === undefined && o.host.unsure?.(session) === true) throw missing(o.host, session);
    // The same answer for a session that isn't here and one of a bot that isn't: nothing about what else is here.
    if (view === undefined || ((view.kind === "bot" || view.kind === "side-thread") && (view.bot === undefined || !o.bots.has(view.bot)))) {
      throw new ContractError("refused", `${session} isn't a session here`);
    }
    if (view.kind === "bot") {
      const runner = o.bots.computerFor(view.bot!);
      // Its runner moved: the sender's outbox tries again, and finds it.
      if (runner === undefined || !sameName(runner, here)) throw new ContractError("busy", `${view.bot} doesn't run on ${here} now`);
    } else if (!sameName(view.computer, here)) {
      throw new ContractError("refused", `${session} runs on ${view.computer}, not ${here}`);
    }
    // The engine's own notice (a message the session sent wasn't delivered) or note (the person took its tab over) has no sender
    // to judge: it goes to the session that runs here, never as the person's. The protocol takes no plugin's or hook's note.
    if (input.from === "notice" || input.from === "note") return;
    // A side thread takes only its own bot's message (as SendMessage here refuses another bot's side thread).
    if (view.kind === "side-thread" && !(input.from === "bot" && input.bot === view.bot)) {
      throw new ContractError("refused", `${session} is a side thread of ${view.bot}: only ${view.bot}'s own message reaches it`);
    }
    if (input.from === "routine") {
      if (view.kind !== "bot") throw new ContractError("refused", `a routine's result goes to its bot's conversation, not ${session}`);
      routineSenderCheck(o.routines, input, view.bot!, peer.computer);
      return;
    }
    const from = senderOf(o, input, peer);
    if (from === undefined) return;
    const wrote = new Set([...(o.host.botsThatWrote?.(from.id) ?? []), ...(o.wroteFrom?.(from.id) ?? [])]);
    const refusal = reachRefusal(from, view, (bot) => wrote.has(bot));
    if (refusal !== undefined) throw new ContractError("refused", refusal);
  };
}

/** The agents this computer runs for other computers' bots, as `sessionDeliveryCheck` reads them, from lane K's manager's
 *  own records (`AgentManager.peerHosted`): the device that opened each, and the bot it named then. */
export function peerAgentsOf(manager: { peerHosted(id: string): { peer: { device: string }; bot?: string } | undefined }): NonNullable<DeliveryViews["peerAgents"]> {
  return {
    get: (id) => {
      const e = manager.peerHosted(id);
      return e === undefined ? undefined : { device: e.peer.device, ...(e.bot === undefined ? {} : { bot: e.bot }) };
    },
  };
}

/** The sending session as this computer's own copy of it says, checked to run on the sending computer; or an agent this
 *  computer runs for the sending computer, as its own record of it says. Throws. */
function senderOf(o: DeliveryViews, input: DeliveredInput, peer: { device: string; computer: string }): Pick<SessionView, "id" | "kind" | "bot"> | undefined {
  const computer = peer.computer;
  let id: string;
  switch (input.from) {
    case "bot": {
      // The bot's own main conversation: the computer running that bot (as before). Its other sessions (a side thread)
      // never another bot's main conversation, and run where their copy here says.
      botSenderCheck(o.bots, input, computer);
      if (input.session === mainSessionIdFor(input.bot)) return { id: input.session, kind: "bot", bot: input.bot };
      id = input.session;
      break;
    }
    case "session":
      id = input.session;
      break;
    case "agent":
    case "task-notification":
      id = input.agent;
      break;
    default:
      return undefined;
  }
  const s = o.host.get(id);
  if (s === undefined) {
    // An agent this computer runs for another computer's bot: vouched for by this computer's own record of it, made when
    // the sending computer opened it here, and only to that computer.
    const placed = input.from === "session" || input.from === "agent" || input.from === "task-notification" ? o.peerAgents?.get(id) : undefined;
    if (placed !== undefined) {
      if (placed.device !== peer.device) throw new ContractError("refused", `${id} doesn't run here for ${computer}`);
      return { id, kind: "agent", ...(placed.bot === undefined ? {} : { bot: placed.bot }) };
    }
    throw new ContractError("busy", `${id}'s copy hasn't reached ${o.computer()} yet`);
  }
  if (input.from === "bot" && s.bot !== input.bot) throw new ContractError("refused", `${id} isn't ${input.bot}'s`);
  if ((input.from === "agent" || input.from === "task-notification") && s.kind !== "agent" && s.kind !== "coding") throw new ContractError("refused", `${id} isn't an agent`);
  const runs = s.kind === "bot" ? (s.bot !== undefined && o.bots.has(s.bot) ? o.bots.computerFor(s.bot) : undefined) : s.computer;
  if (runs === undefined || !sameName(runs, computer)) throw new ContractError("refused", `${id} doesn't run on ${computer}`);
  return { id: s.id, kind: s.kind, bot: s.bot };
}

/** A routine's message names one of the target bot's synced routines, and comes from the computer it runs on. Throws;
 *  with no routines to look in, every routine's message is refused. */
export function routineSenderCheck(
  routines: { get(id: string): Pick<RoutineView, "bot" | "computer"> | undefined } | undefined,
  input: { routine: string },
  bot: string,
  computer: string,
): void {
  const routine = routines?.get(input.routine);
  if (routine === undefined || routine.bot !== bot) throw new ContractError("refused", `${input.routine} isn't a routine of ${bot}'s`);
  if (routine.computer.toLowerCase() !== computer.toLowerCase()) throw new ContractError("refused", `${input.routine} runs on ${routine.computer}, not ${computer}`);
}

/** A bot's message from another computer names a session of its own: from its main conversation only when that computer
 *  runs the bot (a bot this computer doesn't know runs nowhere it can tell, so that is refused too), and from one of its
 *  other sessions (a side thread, on whatever computer runs it) never another bot's main conversation. Throws. */
export function botSenderCheck(
  bots: { has(bot: string): boolean; computerFor(bot: string): string | undefined },
  input: { bot: string; session: string },
  computer: string,
): void {
  const own = mainSessionIdFor(input.bot);
  if (input.session === own) {
    const runner = bots.has(input.bot) ? bots.computerFor(input.bot) : undefined;
    if (runner === undefined || runner.toLowerCase() !== computer.toLowerCase()) throw new ContractError("refused", `${input.bot} doesn't run on ${computer}`);
  } else if (input.session.startsWith(SESSION_ID_PREFIX.bot)) {
    throw new ContractError("refused", `${input.session} isn't ${input.bot}'s`);
  }
}

/** The request's own fields, checked as every link request of a session is: from a paired computer running moss-core,
 *  naming the link's own peer as its computer, with no earlier lease's fence. Returns the peer's tree name. */
export function peerComputer(registry: Pick<FileDeviceRegistry, "get">, from: string, named: string, raw: unknown, isStale?: (epoch: number, scope?: string) => boolean): string {
  const d = registry.get(from);
  if (!d || d.revokedAt !== undefined || !d.runsCore) throw new ContractError("refused", "only a paired environment delivers a session's message");
  if (d.computer === undefined || d.computer.toLowerCase() !== named.toLowerCase()) {
    throw new ContractError("refused", "the message names another environment than the one sending it");
  }
  // An old main's message is refused, not taken late (H-M2's review).
  const fence = fenceOf(raw);
  if (fence && isStale?.(fence.epoch, fence.scope)) throw new ContractError("not_main", "the message comes from a main environment that has since lost the lease", { fence });
  return d.computer;
}

/** Takes other computers' session messages for lane D's host (`DurableSessionHost.deliver`), from paired computers only.
 *  `deliver` gets the sender's delivery id when it sent one, for the host to take the delivery once by it. */
export function mountSessionDelivery(
  transport: Pick<LinkTransport, "handle">,
  registry: Pick<FileDeviceRegistry, "get">,
  deliver: (session: string, input: DeliveredInput, from: string, meta: { deliveryId?: string }) => Promise<{ disposition: Disposition; seq: number }>,
  opts: { isStale?(epoch: number, scope?: string): boolean; /** Whether the lease has a say in this one (`ofTheBots`); without it, in each. */ leased?(session: string, input: DeliveredInput): boolean; check?: DeliveryCheck } = {},
): Unsubscribe {
  return transport.handle(SESSION_DELIVER, async (raw, from) => {
    if (!registry.get(from)?.runsCore) throw new ContractError("refused", "only a paired environment delivers a session's message");
    // Never the user's: a user's message comes only as `session.send` through the one door, or as `peer.session.send`. The
    // input is exactly one of the protocol's kinds (strict: no field it doesn't name).
    const p = DEVICES_METHODS.linkSessionDeliver.params.safeParse(raw);
    if (!p.success || !DELIVERED_FROM.has(p.data.input.from)) throw new ContractError("invalid", "not a session's message");
    const input = worded(uncounted(p.data.input as DeliveredInput));
    const computer = peerComputer(registry, from, p.data.computer, raw, opts.leased?.(p.data.id, input) === false ? undefined : opts.isStale);
    opts.check?.(p.data.id, input, { device: from, computer });
    return deliver(p.data.id, input, from, p.data.deliveryId === undefined ? {} : { deliveryId: p.data.deliveryId });
  });
}

/** What the receiving side checks of a stop: the session runs here, and is never a bot's main conversation; asked on a
 *  copy that held `seenSeq` records, the person wrote nothing to it since. Throws. */
export type StopCheck = (session: string, peer: { device: string; computer: string }, o?: { seenSeq?: number }) => void;

/** How many records after the copy's last one a stop's check reads for the person's message. */
const STOP_SCAN_RECORDS = 5_000;

export function sessionStopCheck(o: Pick<DeliveryViews, "host" | "computer"> & { history?(id: string, opts: { afterSeq?: number; limit?: number }): readonly { type: string; input?: { from?: string } }[] }): StopCheck {
  return (session, _peer, x) => {
    const view = o.host.get(session);
    if (view === undefined && o.host.unsure?.(session) === true) throw missing(o.host, session);
    if (view === undefined || view.kind === "bot") throw new ContractError("refused", `${session} isn't a session here that can be stopped`);
    if (!sameName(view.computer, o.computer())) throw new ContractError("refused", `${session} runs on ${view.computer}, not ${o.computer()}`);
    if (x?.seenSeq !== undefined && o.history !== undefined) {
      const since = o.history(session, { afterSeq: x.seenSeq - 1, limit: STOP_SCAN_RECORDS });
      if (since.some((r) => r.type === "input" && r.input?.from === "user")) {
        throw new ContractError("refused", `${session} had the person's own message on ${o.computer()} after the stop was asked, so it goes on`);
      }
    }
  };
}

/** Takes other computers' stops of the sessions this computer runs (`TaskStop` on a copy there), from paired
 *  computers only, as `mountSessionDelivery` takes their messages. */
export function mountSessionStop(
  transport: Pick<LinkTransport, "handle">,
  registry: Pick<FileDeviceRegistry, "get">,
  stop: (session: string, reason: string | undefined, from: string) => Promise<void>,
  opts: { isStale?(epoch: number, scope?: string): boolean; leased?(session: string): boolean; check: StopCheck },
): Unsubscribe {
  return transport.handle(SESSION_STOP, async (raw, from) => {
    if (!registry.get(from)?.runsCore) throw new ContractError("refused", "only a paired environment stops a session here");
    const p = DEVICES_METHODS.linkSessionStop.params.safeParse(raw);
    if (!p.success) throw new ContractError("invalid", "not a session's stop");
    const computer = peerComputer(registry, from, p.data.computer, raw, opts.leased?.(p.data.id) === false ? undefined : opts.isStale);
    opts.check(p.data.id, { device: from, computer }, p.data.seenSeq === undefined ? {} : { seenSeq: p.data.seenSeq });
    await stop(p.data.id, p.data.reason, from);
    return { stopped: true };
  });
}

/** The relay over the outbox (links/outbox.ts): another session's message and a stop are tried in it through the
 *  offline window, and an agent's report or a routine's result is held in it until the computer answers; the user's own
 *  message goes at once (or is kept as a draft, §6.4). Without an outbox, each goes once. */
export function outboxRelay(relay: LinkBotRelay, outbox: LinkOutbox | undefined): LinkBotRelay & { stop?: LinkOutbox["stop"]; attach?: LinkOutbox["attach"]; flush?: () => void } {
  if (outbox === undefined) return relay;
  return {
    sendUser: (computer, session, p) => relay.sendUser(computer, session, p),
    sendUserToSession: (computer, session, p) => outbox.sendUser(computer, session, p),
    deliver: (computer, session, input) => outbox.deliver(computer, session, input),
    stop: (computer, session, reason, o) => outbox.stop(computer, session, reason, o),
    attach: (hooks) => outbox.attach(hooks),
    flush: () => outbox.flush(),
  };
}

/** This computer's doors for the others' deliveries and stops to the sessions it runs, each judged with its own views
 *  (`sessionDeliveryCheck`, `sessionStopCheck`), the delivery id handed to the host with the input. */
export function mountSessionDoors(o: {
  transport: Pick<LinkTransport, "handle">;
  registry: Pick<FileDeviceRegistry, "get">;
  host: DeliveryViews["host"] & {
    deliver(session: string, input: DeliveredInput): Promise<{ disposition: Disposition; seq: number }>;
    stop(session: string, reason?: string): Promise<void>;
    history(id: string, opts: { afterSeq?: number; limit?: number }): readonly { type: string; input?: { from?: string } }[];
  };
  bots: DeliveryViews["bots"];
  routines?: DeliveryViews["routines"];
  computer: () => string;
  outbox?: Pick<LinkOutbox, "wroteFrom">;
  peerAgents?: DeliveryViews["peerAgents"];
  isStale?(epoch: number, scope?: string): boolean;
}): Unsubscribe {
  const stale = o.isStale === undefined ? {} : { isStale: o.isStale };
  // The lease is the bots': a coding session has one keeper whatever the lease does (as sync/session-records.ts has it), so what another coding
  // session or the engine itself says to one, or a stop of one, is never from an earlier lease. Without an account each environment counts a
  // lease of its own, and one that never ran the bots would be behind for good.
  const coding = (id: string | undefined): boolean => id !== undefined && o.host.get(id)?.kind === "coding";
  const ofTheBots = (session: string, input?: DeliveredInput): boolean =>
    !(coding(session) && (input === undefined || input.from === "note" || input.from === "notice" || coding(senderOfInput(input))));
  // The sender's delivery id goes to the host with the input: a repeat answers the first answer and records nothing.
  const offDeliver = mountSessionDelivery(o.transport, o.registry, (session, input, _from, meta) => o.host.deliver(session, meta.deliveryId === undefined ? input : { ...input, deliveryId: meta.deliveryId }), {
    ...stale, leased: ofTheBots,
    check: sessionDeliveryCheck({
      host: o.host, bots: o.bots, computer: o.computer, ...(o.routines ? { routines: o.routines } : {}),
      ...(o.outbox ? { wroteFrom: (id: string) => o.outbox!.wroteFrom(id) } : {}),
      ...(o.peerAgents ? { peerAgents: o.peerAgents } : {}),
    }),
  });
  const offStop = mountSessionStop(o.transport, o.registry, (session, reason) => o.host.stop(session, reason ?? "stopped"), {
    ...stale, leased: (session) => ofTheBots(session), check: sessionStopCheck({ host: o.host, computer: o.computer, history: (id, h) => o.host.history(id, h) }),
  });
  return () => {
    offDeliver();
    offStop();
  };
}
