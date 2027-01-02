// Contract: SessionHost (spec §6.3, §6.4 "Messages, interrupts and the main computer", §7 side threads, §9.3 background
// agents; spike S5 §8). Owners: lane D (sessions and bots) and lane A (the embedded runtime that drives their turns),
// with lane K's sign-off for agents.
//
// A session is any running conversation: a bot's main conversation, a side thread (a routine run), a background
// agent, or a coding session the user started. The host keeps every session's state and log and routes input to it;
// a driver runs its turns: lane A's embedded runtime for bots and side threads, lane K's ACP client for agents.
//
// The routing rules the contract pins (and the fake keeps):
// * The user's message to a bot's main conversation interrupts the current step at once and starts a new step with
//   it (§6.4): the model's answer is cancelled, a running tool call is recorded interrupted, and the step's pending
//   cards are withdrawn. It never touches side threads or background agents.
// * To an agent or a coding session, the user's message is its next prompt, queued while a turn runs, since ACP has no
//   standard mid-turn input (S5 §8); where the agent has its own (`SessionDriver.steer`, Codex's), it joins the running turn.
// * Messages from other bots, agents, routines, plugins and task notifications fold into a running turn after its next
//   tool call where the driver can fold (the embedded runtime), are queued where it can't (ACP agents), and start a
//   turn when the session is idle. A note never starts a turn (§5.4 `conversation.post`, §6.1).
// * When a background agent's turn ends with nothing queued, its bot's main conversation gets a task notification
//   with the final text unchanged, the stop reason, usage when given and the transcript path (§9.3, S5 §8).
// * A session that stops has its pending cards cancelled; one the user interrupts has them withdrawn.
// * The user can message a bot only while connected to the computer running it (§6.4): otherwise `bot_asleep`.
// * Messages keep send order on the shared clock; one whose stamp falls before output the model already produced is
//   placed after that output, keeping its real send time (§6.4 "Late arrivals"). The user's messages waiting together
//   run in `(sentAt, device)` order (`compareStamps`), whatever order they arrived in from their devices. The host
//   clamps every `sentAt` to its receive time plus or minus `SENT_AT_WINDOW_MS` (`clampSentAt`, review N5) before it
//   orders or records the message, so a skewed or hostile stamp can't jump the queue or backdate the transcript.
// * A user's message another computer relays (`peer.session.send`) is the user's turn only with the sending device's
//   good signature (`verifyUserMessage`, review N3): over the session, the message id, the message's hash and its
//   own `sentAt`, by a device that may answer cards, its `sentAt` inside the window. Otherwise it still reaches the
//   session, but its turn's origin is `peer`, never `user`: its cards expire and nothing it asks counts as the user's.
//
// The log records are the host's own vocabulary. Lane D projects them onto the wire: the user's `input` is the
// inherited `user_message` with `UserMessageStamp`, from a bot `bot_message`, from an agent `agent_message`, a task
// notification `agent_finished`, a routine `routine_result`, a plugin's message `plugin_message`, a note `note`; turns
// map to `turn_started` and `turn_completed`; `driver` records are the runtime's own events (tool calls, text,
// thinking). A session's view carries its needs-you counts (`SessionView.needsYou`): its pending cards and its
// unanswered questions.
import type { TurnUsageEvent } from "../usage/counter";
import type { ProjectStore } from "../projects/store";
import type { SessionIcons } from "../sessions/session-icons";
import {
  SENT_AT_WINDOW_MS, type CommandApprovalNote, type MessageReplyOn, type PingWhen, type SessionFailure, type SessionStarter, type SessionKind, type SessionStatus, type SessionView, type SpokenWords, type TurnOrigin, type UserMessageInput,
  userMessageHashInput, userMessageSigningInput,
} from "@waifucave/moss-protocol";
import { fromBase64, type Unsubscribe } from "./common";
import { mayAnswerCards, type DeviceRegistry } from "./device-registry";

export type AgentStopReason = "end_turn" | "refusal" | "cancelled" | "stopped" | "stalled" | "sign-in" | "crashed" | "error";

export type UserInput = {
  from: "user";
  text: string;
  /** The device it came from and its send time on the shared clock (§6.4, §9.1). */
  device: string;
  sentAt: number;
  clientMessageId: string;
  images?: { n: number; path: string; /** The library's copy (`sessions/kept-files/`). */ file?: string; /** How large it is shown (`shownSize`). */ width?: number; height?: number }[];
  /** Other attachments, as folder-tree paths (§8.5). */
  files?: { n: number; path: string; file?: string }[];
  /** The person said it aloud in a talk (`talks/service.ts`): told to the agent beside the message, by the engine (`talks/spoken-line.ts`). */
  spoken?: SpokenWords;
  /** To a bot: the message it answers (`bots/messages/`), with that one's words as they were then, for the bot. */
  replyTo?: { message: string; thread: string; by: "person" | "bot"; at: number; text: string; files?: string[]; /** The bubble of it they held, and what that says. */ on?: MessageReplyOn };
  /** To a bot: what the person reacted to since the bot heard from them last. */
  reactions?: { message: string; piece?: string; emoji: string | null; quoted: string }[];
  /** To a bot, set as it is handed to its driver and never recorded: its id. */
  id?: string;
  /** Set when another computer relayed it (`peer.session.send`): the relaying computer's device, and whether the
   *  sending device's signature held (`verifyUserMessage`). Without one, `person` says that the relaying engine took it from the person
   *  itself, in a window, on the command line or from a phone there (`MethodContext.person`). With neither its turn's origin is `peer`. */
  relayed?: { by: string; signed: boolean; person?: true };
};

/** The most characters a delivery id has (`DeliveredInput.deliveryId`). */
export const DELIVERY_ID_MAX = 128;

/** Every input but the user's. `deliveryId` (1 to `DELIVERY_ID_MAX` characters), when the sender gives one: the same delivery
 *  sent again (a retry after a restart, a crash, or a refusal) with the same id is recorded once, and the host answers the
 *  first answer (`{ disposition, seq }`) without recording anything. Remembered from the session's log across a restart,
 *  newest kept (`DELIVERY_IDS_KEPT` per session in the durable host). A sender that must deliver exactly once (an agent's
 *  report, a retried message) names its delivery so. */
export type DeliveredInput = DeliveredBody & { deliveryId?: string };

type DeliveredBody =
  /** `summary` (a bot's, an agent's and a session's): what it is about, in its sender's few words, for the person's screens alone. Over a link only to an
   *  environment that takes it (`inputForPeer`). `unasked` (the same, and a report): the turn it was sent from goes back to a bot alone (`bots/unasked.ts`),
   *  set by the engine as it leaves the sender. `outside` (the same): that turn goes back to a message from outside, so what it sets going spends nothing. */
  | { from: "bot"; bot: string; session: string; text: string; summary?: string; unasked?: true; outside?: true }
  | { from: "agent"; agent: string; text: string; summary?: string; unasked?: true; outside?: true }
  /** The person's reaction to the bot's latest message, a few seconds after it (`DurableSessionHost.react`): their word in the chat, like a short message, so
   *  the turn it starts is theirs. `emoji: null`: taken back. `quoted`: how the message it is on begins, never
   *  the person's words. */
  | { from: "reaction"; message: string; piece?: string; emoji: string | null; quoted: string; at: number; device: string }
  /** Another session's `SendMessage` to a session the person started (spec revision 20, §9.5, lane CM), from any session, a
   *  bot's too: the sending session is recorded (`session_message`); its turn is never the person's. */
  | { from: "session"; session: string; text: string; summary?: string; unasked?: true; outside?: true }
  | { from: "task-notification"; agent: string; backend: string; stopReason: AgentStopReason; text: string; transcript: string; usage?: { inputTokens: number; outputTokens: number };
      /** How long the turn it reports took. Kept here: it never goes over a link, where an older receiver refuses what it doesn't know. */ tookMs?: number;
      /** The person's sentence for a report of a failed turn, drawn in place of `text`. Over a link only to an environment that takes it (`inputForPeer`). */ said?: string; unasked?: true; outside?: true }
  /** `failed`, on a result posted to the bot's conversation: the run didn't finish well (an error, a timeout, a
   *  refusal, stopped or cut off). `notify`, on a result given to the bot's conversation as a notification the person
   *  does not see: it starts (or folds into) a turn like any other message, and the bot writes it up in its own words;
   *  without it, the result is posted as a note the person is shown (the fallback when the bot could not write it up,
   *  and every result written before the flag). `at`: when the run ended, on a notification. */
  | { from: "routine"; routine: string; name: string; sideThread: string; text: string; failed?: boolean; notify?: boolean; at?: number; note?: string;
      /** With `notify`: no routine's, but the bot's own beginning (`bots/own-work.ts`). `look`: in a log from before 2026-12-29, what one of its looks found to do. */
      own?: "begin" | "look";
      /** With `notify`: how the routine did lately and what else its bot has running, for the bot alone. */
      lately?: string;
      /** With `notify`: no report, but what wakes the bot in its conversation (§7): a routine's instructions when it is time (`thread: main`), or the word that
       *  routines didn't run. It is a turn of its own, after a running one. An environment whose MOSS is older gets it without this, and reads its text. */
      wakes?: "due" | "missed";
      /** What started it, where that brought words of its own (a message, a webhook): where each stands in `text`, in characters, and how many more were left out.
       *  More that come while the entry waits are put into it (`SessionHost.rewordWaiting`). */
      brought?: { calls: { at: number; start: number; end: number }[]; left?: number };
      /** Of a routine its bot made in a turn nobody asked for, which the person hasn't seen yet: its turns are judged as such (`bots/unasked.ts`). */
      unasked?: true;
      /** The person's words for a run that failed, drawn in place of `text`, which its bot reads. Over a link as a report's. */ said?: string }
  /** A plugin's `conversation.send`, or an MCP Apps page's `ui/message` (`app`), which is never the user's (§5.5). */
  /** `sender`: who the plugin says wrote it, one line of its words (a message from outside that it hands in). */
  | { from: "plugin"; pluginId: string; text: string; sender?: string; app?: { callId: string } }
  | { from: "note"; label: string; text: string; by: { kind: "plugin"; pluginId: string } | { kind: "hook"; pluginId: string; hook: string } | { kind: "core" }; /** A host command whose ending carries this note. */ task?: string }
  /** MOSS's own message to a bot that starts a turn, where a note waits for one: a plugin the bot built stopped
   *  (crash-notice.ts). Shown as the core's note (`label`); its turn's origin is `plugin`, at the bot's own level. */
  /** `approval`: a bot's command that waited for the person (bots/deferred-commands.ts), shown on the note as it stands. */
  /** `ping`: a script's or a command's own word (`moss ping`, sessions/ping.ts). `wait`: a turn of its own, after a running one; `now`: it folds in as any
   *  other. Over a link only to an environment that takes it (`inputForPeer`). */
  | { from: "notice"; label: string; text: string; approval?: CommandApprovalNote; ping?: PingWhen }
  /** A background task the session's own runtime ran (a Bash run in the background, a monitor) finished, failed or
   *  was stopped, or (`event`) a running monitor reported an event and goes on running. A driver never starts a turn by itself: it hands this to the host (`BotSessionContext.wake`), which
   *  records it and folds it into the running turn or starts one (through the pause, the lease and the update gate),
   *  so the turn is logged, its usage counted and its end recorded like any other. */
  | { from: "task"; task: string; status: "completed" | "failed" | "stopped" | "event"; text: string;
    /** The note's label in place of "Background task <status>", and its structured outcome: the end of a command the person
     *  allowed, which MOSS ran in the background (bots/deferred-commands.ts). */
    label?: string; approval?: CommandApprovalNote };

export type TurnInput = UserInput | DeliveredInput;

/** What the host did with an input. `interrupted`: it stopped the running step and started a new one. */
export type Disposition = "turn" | "interrupted" | "folded" | "queued" | "note";

/** The origin of the turn an input starts (§5.5: only the user's own message makes its cards wait). */
export function originOf(input: TurnInput): TurnOrigin {
  switch (input.from) {
    case "user":
      return input.relayed && !input.relayed.signed && input.relayed.person !== true ? "peer" : "user";
    case "reaction":
      return "user";
    case "bot":
      return "bot";
    case "agent":
    case "session":
      return "agent";
    case "task-notification":
    case "task":
      return "task-notification";
    case "routine":
      return "routine";
    case "plugin":
    case "note":
    case "notice":
      return "plugin";
  }
}

/** How the computer running a bot checks a relayed user message (review N3): the sending device may answer cards, the
 *  message carries its own `sentAt` within `SENT_AT_WINDOW_MS` of `now`, and the device's answer key signed
 *  `userMessageSigningInput` over this session, the message id, the message's hash and that `sentAt`. */
export async function verifyUserMessage(
  m: { session: string; device: string; message: Pick<UserMessageInput, "text" | "images" | "files" | "clientMessageId" | "sentAt" | "signature"> },
  c: { now: number; sha256(text: string): string; devices: Pick<DeviceRegistry, "get" | "verifyAnswer"> },
): Promise<boolean> {
  const { message } = m;
  if (message.signature === undefined || message.sentAt === undefined) return false;
  if (Math.abs(message.sentAt - c.now) > SENT_AT_WINDOW_MS) return false;
  const device = c.devices.get(m.device);
  if (!device || !mayAnswerCards(device)) return false;
  const signature = fromBase64(message.signature);
  if (!signature) return false;
  const input = userMessageSigningInput({ session: m.session, clientMessageId: message.clientMessageId, hash: c.sha256(userMessageHashInput(message)), sentAt: message.sentAt });
  return c.devices.verifyAnswer(m.device, new TextEncoder().encode(input), signature);
}

export interface SessionSpec {
  project?: SessionView["project"];
  id?: string;
  kind: SessionKind;
  bot?: string;
  /** A side thread's or a background agent's bot's main session, which gets its results. */
  parent?: string;
  /** Who started it (§9.5), when the opener says; otherwise the host reads it from the kind, bot, parent and routine. */
  startedBy?: SessionStarter;
  /** Another session's agent started it for a task (`startedBy`): what comes of it is told to that session. */
  reports?: true;
  /** The computer running it (§6.4). */
  computer: string;
  title?: string;
  backend?: string;
  model?: string;
  effort?: string;
  root?: string;
  routine?: string;
  /** An agent's plugin agent definition, `<plugin>:<id>` (`SessionView.definition`). */
  definition?: string;
  /** How its calls pick their computer (`SessionView.shellMode`): recorded when the session is first made, never changed
   *  by a later open of the same session. */
  shellMode?: string;
  /** The device an attached session starts attached to (`SessionView.attachedComputer`): recorded when the session is first
   *  made (a child's: its parent's current computer), never changed by a later open; `update` moves it. */
  attachedComputer?: string;
  /** The session's own approval level (`SessionView.level`), recorded when an agent or coding session is first made: its computer's
   *  level then, or its parent's. A later open of the same session never changes it; `update` does. */
  level?: string;
  /** A chat (`SessionView.chat`), recorded when the session is first made. */
  chat?: SessionView["chat"];
  /** How much of its work it shows at first (`SessionView.transcript`), recorded when a coding session is first made; `organize` changes it. */
  transcript?: "short" | "all";
  /** A private one (`SessionView.private`). */
  private?: true;
  /** The session whose conversation it begins with (`SessionView.branchOf`), recorded when a coding session is first made. */
  branchOf?: string;
}

export interface TurnEnd {
  reason: "end_turn" | "refusal" | "interrupted" | "cancelled" | "stopped" | "failed";
  /** The final text, unchanged (S5 §8). */
  text?: string;
  /** With `failed`: the sentence the person reads for it. `text` stays what a model that goes on with it reads. */
  said?: string;
  /** `contextTokens` (lane D's ask): the last main-loop request's whole prompt, cache included, never a sum over the
   *  turn's requests: how full the context is (agent SDK 0.0.65's `result.context_tokens`); compaction arms on it. */
  usage?: { inputTokens: number; outputTokens: number; contextTokens?: number };
  failure?: SessionFailure;
  /** With `interrupted`: the turn never ran, for want of a connection (`local-model/offline.ts`). Everything it was given goes back in line, in any
   *  kind of session, and waits for the start gate; nobody is told it was cut off. */
  held?: true;
  /** With `failed` (or `stopped` before it was up): the agent couldn't be started or its saved session not opened, so nobody read what the turn was given. The agent gets it
   *  before the next message (`agents/heard.ts`). */
  unread?: true;
}

export interface TurnControl {
  readonly origin: TurnOrigin;
  /** Aborted when the user interrupts the step or the session stops. */
  readonly signal: AbortSignal;
  /** Input folded into this turn: the driver takes it after its next tool call. What folds while no listener is subscribed
   *  (before the first `onFold`, or after the driver unsubscribed and before the turn ends) is held and handed to the next
   *  listener, or put back in line when the turn ends; it is never dropped. */
  onFold(fn: (input: TurnInput) => void): Unsubscribe;
  /** For a driver that keeps its notes (`SessionDriver.keepsNotes`): those that waited for this turn, asked for as its input goes to the
   *  agent. Those of a turn that never asked wait for the next one. */
  takeNotes?(): TurnInput[];
  /** What a restart, or a new runtime, stopped of the agent's background commands and it hasn't heard of: a line to put ahead of the
   *  prompt made from the input, never into the input. Asked for as the prompt goes to the agent; counted as heard when the turn ends by itself. */
  takeStopped?(): string | undefined;
  /** Adds the driver's own event to the session's log. */
  record(event: { type: string; [key: string]: unknown }): void;
  /** The model answers, in a way that is no event of this turn's: a bot's own words, which stay with it, and its messages (`bots/messages/`). */
  alive?(): void;
  /** For a driver with `acksInputs`: how many of this turn's inputs its model has really taken, counted from the turn's
   *  start: the input that started the turn is #1, then each fold in the order `onFold` handed them. A count never goes
   *  down; one past what was handed is read as all of it. The host records it durably; the inputs not taken when the turn
   *  ends (or when a restart finds it cut off) are put back in line once. The host always supplies it; it is optional here
   *  only so a test's or a remote's own control needn't. */
  inputsTaken?(count: number): void;
  /** For a driver with `tellsSent`: a request that holds these of the turn's inputs has gone out to the model's provider, or to the model on this
   *  computer. By their place in the turn, as `inputsTaken` counts them: the start is 1, then each fold. What the person sees as "Seen", and nothing
   *  more: what goes back in line is `inputsTaken`'s alone. The host records each input once. */
  inputsSent?(which: readonly number[]): void;
  /** The tokens this turn's model has written so far: the session's view shows them while the turn runs; never recorded. */
  written?(tokens: number): void;
}

/** Runs one session's turns. */
export interface SessionDriver {
  /** True where input can join a running turn after its next tool call (the embedded runtime); false for ACP agents. */
  readonly canFold: boolean;
  /** For a driver that can't fold: whether a note waits for the session's next turn and goes to the agent with that turn's input
   *  (`TurnControl.takeNotes`). Without it a note is dropped, recorded so. */
  keepsNotes?(): boolean;
  /** Set when the driver says how many of a turn's inputs its model took (`TurnControl.inputsTaken`). Then the folds a turn
   *  didn't take go back in line however it ends, and its starting input too when the turn was cut off (`interrupted`: a
   *  release, an engine stop, the lease going, the person's new message, a restart that finds the turn cut off), first, each
   *  recorded with `requeues` so no client shows it twice. A turn that ended on its own or failed answered its starting
   *  input: putting it back would run it again at once. A turn the person stopped (`interrupt(id, { by: "user" })`) puts
   *  back none of the person's own messages, and another session's wait for the next turn instead of starting one. Without
   *  it, only the folds no listener was handed go back (with the same rule for a turn the person stopped). */
  readonly acksInputs?: true;
  /** Set when the driver says which of a turn's inputs have gone out to the model (`TurnControl.inputsSent`). Without it a turn's start counts
   *  as that, as clients always read it. */
  readonly tellsSent?: true;
  /** Set for a session an outside ACP client drives (its name): MOSS's own surfaces don't message it; a sender is told to
   *  message it there. */
  readonly drivenFrom?: string;
  turn(input: TurnInput, ctl: TurnControl): Promise<TurnEnd>;
  /** True while the person's message can reach the running turn through the agent's own way (Codex's steering), for a driver
   *  that can't fold. Then the host records it as joining the turn (`folded`) and hands it to `steer`; when the agent took
   *  nothing (`refused`) it goes in line for the next turn (a `message_delivery` `waiting`); when no answer came (`unclear`)
   *  it is never sent again and is marked not delivered, saying it may have reached the agent. */
  canSteer?(): boolean;
  steer?(input: UserInput): Promise<"delivered" | "refused" | "unclear">;
  /** Stops the current step; the turn then ends `interrupted`. */
  interrupt(): Promise<void>;
  /** Between two turns: something the session started still runs, and its end will bring the next turn. */
  goesOn?(): boolean;
  /** Ends the session: for an agent, ACP's cancel, then the end of its process group (§9.3). */
  stop(): Promise<void>;
  /** Switches the model mid-session (item 90's picker, lane K's ask): an agent's or a coding session's. Lane D's
   *  `session.setModel` calls it, refuses a session whose driver has none, and refuses a bot, whose model is its user
   *  layer; the session's view takes the new `model` and `effort`. */
  setModel?(model: string, effort?: string): Promise<{ noEffort: true } | void>;
  /** Compacts the conversation on the host's word (§6.3, lane D's ask; lane A's runtime implements it): summarizes
   *  it, rebuilds the harness blocks (§6.1), and answers `compacted: false` when `signal` aborts first. The host
   *  compacts any driver that offers it, while the session is idle: a forced one (`full`, or the user's
   *  `session.compact`) finishes before what arrives meanwhile, and a cache-timed one (`cache`) gives way to the
   *  user's message or interrupt, which abort it. A driver without it (an ACP agent, which compacts itself) is never
   *  asked. While a turn runs a driver may compact on its own when the context fills, and says so with `compaction`
   *  records (`{ type: "compaction", phase: "started" | "ended", reason: "full" }`). */
  compact?(req: { reason: CompactReason; signal: AbortSignal }): Promise<Compacted>;
}

/** What came of it. `nothing`: there was nothing to summarize yet. `fill`: what fills the context now (`context-kept.ts`), or null for not known.
 *  `spent`: what the summary used, by model, where the runtime says it. */
export interface Compacted { compacted: boolean; nothing?: true; fill?: unknown; spent?: TurnUsageEvent[] }

/** Why a session compacts (§6.3): `cache`, just before the cached prompt expires; `full`, the context window is full;
 *  `user`, the user's `session.compact`. */
export type CompactReason = "cache" | "full" | "user";

export type SessionRecordBody =
  | { type: "input"; input: TurnInput; disposition: Disposition; /** The seq of the first record of this same input, put
     *  back in line (an input the turn's driver never took): not shown again, and placed in line where it first arrived. */ requeues?: number }
  | { type: "turn_started"; origin: TurnOrigin }
  | { type: "turn_ended"; end: TurnEnd }
  | { type: "status"; status: SessionStatus; failure?: SessionFailure }
  | { type: "driver"; event: { type: string; [key: string]: unknown } };

export type SessionRecord = SessionRecordBody & {
  seq: number;
  sessionId: string;
  /** When it was recorded, on the shared clock. */
  ts: number;
  /** The lease epoch it was recorded under (§6.4 "Events carry their lease epoch"). */
  epoch?: number;
};

export interface SessionHost {
  /** The plugins the person turned off for a session. */
  pluginsOff?(id: string): readonly string[];
  importCodingHistory?(id: string, device: string, messages: readonly { role: "user" | "assistant"; text: string }[]): Promise<void>;
  open(spec: SessionSpec, driver: SessionDriver): SessionView;
  /** A freshly minted project member. Prepare its initial files before publishing it. */
  openMember?(spec: SessionSpec, driver: SessionDriver, prepare: (meta: unknown) => Promise<void>): Promise<void>;
  list(filter?: { bot?: string; kind?: SessionKind; parent?: string }): SessionView[];
  get(id: string): SessionView | undefined;
  /** Changes what a session's view says about it (here only its `level`); a host that cannot says nothing. */
  update?(id: string, patch: { level?: string | null; planning?: SessionView["planning"] | null; model?: string; effort?: string | null }): SessionView;
  /** The user's message. Its `sentAt` is clamped to the host's clock plus or minus `SENT_AT_WINDOW_MS` first (N5). */
  sendUser(id: string, input: Omit<UserInput, "from">): Promise<{ disposition: Disposition }>;
  /** Another session's, a routine's or a plugin's input. A `deliveryId` the session has already recorded answers the first
   *  answer and records nothing. A session another computer runs (a synced copy, no driver here) is never written into: the
   *  input goes to that computer, or is refused when it can't be reached. */
  deliver(id: string, input: DeliveredInput): Promise<{ disposition: Disposition; /** Set when an agent's report or a routine's
   *  result is held for that computer, which runs the session and is off now, until it is back (the link's outbox), or when
   *  that computer answers but hasn't taken a message yet. */ waitingFor?: string }>;
  /** Whether an input that `is` one of these waits in the session's line, taken by no turn yet. */
  waitsInLine(id: string, is: (input: TurnInput) => boolean): boolean;
  /** Changes the latest input that `is` one of these and still waits in the session's line: it keeps its place, and the log has the new words before this answers.
   *  False where none waits here. */
  rewordWaiting(id: string, is: (input: DeliveredInput) => boolean, to: (input: DeliveredInput) => DeliveredInput): Promise<boolean>;
  /** `from`, a session here, owes `to` this input: kept on disk with it before it is tried, tried again until `to` takes it, a restart included, and taken once by
   *  its `deliveryId`. (A run's report to its bot.) */
  owe(from: string, to: string, input: DeliveredInput & { deliveryId: string }): void;
  /** The bots whose own conversation or side thread has delivered a message to this session (the engine's own record, made as the
   *  delivery is accepted, never from anything a model wrote), for the session's life: what the reach rule reads as "that bot has
   *  messaged it first" (§9.5). A session that is not known, or has none, answers none. */
  botsThatWrote(id: string): readonly string[];
  /** Whether the person has written into the session themselves, ever: no message of a bot, another session, a plugin or a routine is one. What a
   *  session a bot started may do from then on goes by it. False for a session that is not known. */
  personWrote(id: string): boolean;
  /** The environments an attached session has been attached to (device ids, a name where none is known), kept with its attach
   *  record so a restart keeps what its tool search finds (`tree/run-tool.ts`). Not in the view. A host that keeps none answers none. */
  attachedVisited?(id: string): readonly string[];
  setAttachedVisited?(id: string, visited: readonly string[]): void;
  /** Interrupts this session's current step. `by: "user"`: the person's Stop, which the stopped turn's own messages don't undo. */
  interrupt(id: string, o?: { by?: "user" }): Promise<void>;
  /** `TaskStop`, or the session ending. A session another computer runs (a synced copy, no driver here) is stopped there,
   *  never in the copy; refused when that computer can't be reached. */
  stop(id: string, reason?: string): Promise<void>;
  /** Puts a session kept here into a project, or takes it out. */
  setProject?(id: string, project: { id: string; name: string } | undefined): void;
  /** Whether this environment keeps the session: its log is the one that goes on. */
  keptHere?(id: string): boolean;
  /** Last delivered report, indexed alongside the lead's inputs, never a scan of a member's history. */
  projectReport?(lead: string, member: string): { reason: string; text: string } | undefined;
  finishProject?(lead: string): Promise<void>;
  /** What the person says about their projects (projects/store.ts). */
  readonly projects?: ProjectStore;
  /** The icons the person chose for their sessions. */
  readonly icons?: SessionIcons;
  history(id: string, opts?: { afterSeq?: number; limit?: number }): SessionRecord[];
  subscribe(id: string, fn: (record: SessionRecord) => void): Unsubscribe;
  watch(fn: (view: SessionView) => void): Unsubscribe;
}

/** The stop reasons after which a message starts the agent again: a stop by the person or a bot, its outside client's going, or the end of a
 *  coding routine's run. */
export const RESUMABLE_STOP_REASONS: ReadonlySet<string> = new Set(["stopped", "stopped by the user", "the run ended"]);
