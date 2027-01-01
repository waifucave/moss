// DurableSessionHost: the core's `SessionHost` (contracts/session-host.ts), with every session's log on disk so a
// bot's one conversation survives restarts (spec §6.3, §6.4, §7, §8.5). Owner: lane D, with lane A, whose embedded
// runtime is the driver that runs bots' and side threads' turns (lane K's ACP client runs agents').
//
// It keeps the contract's routing rules exactly as the fake does (an interrupt from the user, folds, queues, task
// notifications, cards withdrawn or cancelled, `bot_asleep`, send order), and adds what a real host needs:
//
// * **The log is the truth.** Each session is two files under `<home>/transcripts/<bot>/` (ids.ts): its meta (who it
//   is) and its event log (event-log.ts). On start the host reads every meta and replays the log of every session that
//   hasn't ended, rebuilding its status, its queue of inputs still waiting for a turn, its pending notes, its open
//   questions and the client ids it has seen; an ended session's log is read only when asked for (a year of routine
//   runs is tens of thousands of side threads). A session it restores is dormant: it has no driver until `open` is
//   called again with the same id, which reattaches it and starts what waits. A meta written by a newer MOSS stops
//   the start rather than be skipped; a log whose meta was lost is picked up again by `open`, never written over.
// * **A record is written before the state it changes.** If the disk refuses a record, the session is as it was: an
//   input that couldn't be recorded is an error to its sender, and a turn that couldn't be recorded as started stays
//   queued and is tried again shortly. An input too large for the log is refused to its sender; any other record
//   too large has its long fields cut (`shrinkRecord`).
// * **A restart interrupts.** A turn that was running when the daemon stopped is recorded `interrupted` (§3.1 "A
//   daemon restart … records running calls as interrupted"); what was queued behind it runs once the session's driver
//   is back.
// * **A bot's conversation never fails.** The contract ends a session whose turn fails, which is right for an agent's
//   backend; a bot's one conversation (§6.3) records the failed turn, with why, and goes on to the next input.
// * **Notes reach the model.** A note never starts a turn (§5.4 `conversation.post`), but the bot should still see it:
//   one that arrives while a turn runs folds into that turn after its next tool call, and one that arrives while the
//   session is idle waits and is folded into the next turn as it starts, before the driver's first model call.
// * **A routine's result posts** (§7 "posts a short result into the bot's main conversation"). Delivered to a bot's
//   main conversation, it folds into a running turn like any message, but when the bot is idle it waits like a note
//   instead of starting a turn, so a routine every 15 minutes doesn't run the main conversation every 15 minutes
//   (§6.4 "Background work never runs in the main conversation"). In a side thread, the routine's input starts the run.
// * **A resend is not a second message.** The user's `clientMessageId` is remembered (`session.send`), and so is a
//   delivery's `deliveryId`: the same delivery sent again answers the first answer and records nothing.
// * **What a turn didn't take goes back in line.** A fold that lands while no listener is subscribed is held for the next
//   one, or put back when the turn ends. A driver that says what its model took (`acksInputs`) has every input of the turn
//   it didn't take put back as the turn ends, and at the next start for a turn a crash cut off: once, recorded before the
//   turn's end, so a crash between the two never loses one or puts one back twice.
// * **Another computer's session is never written here.** A message or a stop to a synced copy (its meta names another
//   computer, and no driver runs it here) goes to that computer (`forward`, `forwardStop`), or is refused.
// * **Needs-you counts.** Each view carries its pending cards (from the approval broker) and its unanswered
//   `AskUserQuestion`s (from the driver's `question_asked` and `question_resolved` events).
// * **Folds wait for the driver.** What folds into a turn (and the notes waiting for it) is held until the driver first
//   subscribes with `onFold`, so a driver that builds its prompt before subscribing misses nothing; what it never took
//   by the turn's end waits for the next turn.
// * **A hung driver can't hold anyone up.** Each call into a driver to interrupt or stop it has `INTERRUPT_GRACE_MS`;
//   past that the host goes on without it. After the user's interrupt, a driver that says it stopped but never ends
//   its turn has the turn ended for it after the same grace.
// * **Streaming never reaches the log.** A runtime event of one of the inherited transient types (`assistant_delta`,
//   `thinking_delta` …, `TRANSIENT_EVENT_TYPES`) is handed to `onTransient` listeners and never recorded, as today.
// * **A gate decides when turns start** (`mayStart`): the bot service closes it for a bot's conversation while this
//   computer doesn't run its bots (§6.4, the lease) and for bots and side threads while the pause switch is on (§9.2).
//   What arrives meanwhile is recorded and waits; `resume` starts it once the gate opens.
// * **Compaction** (§6.3): `compact` asks a driver that can (`CompactingDriver`) to compact while the session is idle.
//   A cache-timed one (`cache`, compaction.ts decides when) is dropped by the user's message or interrupt and tried
//   again later, since the cache is still warm; a forced one (`full`, or the user's `session.compact`) finishes first,
//   and what arrives meanwhile waits. A compaction the runtime forces inside a turn when the context fills (its
//   `compaction` events, `full`) finishes first too: the user's message waits for its end before it interrupts.
// * **Calls that never ended are recorded so.** Each turn's start names the computer running it (`on`). A restart
//   records each tool call of a turn this computer was running with an interrupted result, and ends the turn. A turn
//   another computer started and never ended (a log synced from the computer that ran the bot before) is left as it is
//   until this computer may start that session's turns itself (a takeover): then each such call gets a result saying it
//   may have run on that computer, and the turn ends (`catchUp`, §6.4 "Fencing the old main"). Neither runs a call
//   again.
// * **Every session's caller names its bot** (`callerOf`): a side thread and a background agent carry their bot,
//   from their own meta or their parent's.
import { randomUUID } from "node:crypto";
import { archivedMessage } from "./send-message";
import { HEARD_MAX, isIdleNotice, type IdleNotice } from "./session-watches";
import { isWatched, WATCHED_MAX, type WatchedPr } from "./work/watches";
import { MOVES_KEPT, type Moved } from "./named-files";
import { SUBAGENT_ENDED_EVENT } from "./subagent-ended";
import { EARLIER_SHOWN_BASE, EARLIER_SHOWN_SPAN, onlyOpening } from "./earlier-shown";
export { EARLIER_SHOWN_BASE, isShownEarlierSeq } from "./earlier-shown";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  clampSentAt, pluginIdToSegment, SessionChat, SessionPlanning, SessionView as SessionViewSchema, STOPPED_BEFORE_RUN_WHY, TRANSIENT_EVENT_TYPES,
  FILE_EDIT_PATH_MAX, FILE_EDITS_MAX, PICTURE_PREVIEW_B64_MAX_LENGTH,
  type Caller, type ReplyFile, type SessionFailure, type SessionKind, type SessionLinkKind, type SessionStarter, type SessionStatus, type SessionView, type SessionWork, type TurnOrigin, SESSION_LABEL_MAX, standsUnder,
  type MessageReply,
  type MessageReplyOn, isForkedTask,
} from "@waifucave/moss-protocol";
import type { TitleSource } from "../contracts/session-titles";
import type { ApprovalBroker } from "../contracts/approval-broker";
import { compareStamps, type Clock, type TimerHandle } from "../contracts/clock";
import { ContractError, Listeners, type Unsubscribe } from "../contracts/common";
import { awayError } from "../links/away";
import { CUT_QUESTION_TAIL, engineCutQuestion } from "./cut-questions";
import {
  originOf,
  DELIVERY_ID_MAX, RESUMABLE_STOP_REASONS,
  type AgentStopReason, type DeliveredInput, type Disposition, type SessionDriver, type SessionHost, type SessionRecord,
  type SessionRecordBody, type SessionSpec, type TurnControl, type TurnEnd, type TurnInput, type UserInput,
  type Compacted,
} from "../contracts/session-host";
import { EARLIER_ON, letters, saidOf } from "./wire";
import type { InputHint } from "./input-question";
import { CLOSING_CARD_AWAY_EVENT, CLOSING_CARD_EVENT, closingAfter, type ClosingCard, type HeldClosing } from "./closing-card";
import { blocking } from "../loop-watch";
import { readJson, readJsonOrWhy, writeJsonAtomic } from "./atomic-file";
import { type FlushError, MAX_RECORD_BYTES, RecordTooLargeError, SessionLogFile, shrinkRecord } from "./event-log";
import { ReplyBubbles } from "../bots/reply-bubbles";
import { TurnTimes } from "../bots/turn-times";
import { goesBackOutside, goesBackToABot, spendsNothing, unaskedTurn } from "../bots/unasked";
import { sentOffNow } from "../approvals/sent-off";
import { MESSAGE_CHANGED_EVENT, MESSAGE_REACTION_EVENT, MESSAGE_TAKEN_BACK_EVENT, messageIdOf, MessageLedger, messageOf, type BotMessage, type Party, type Untold } from "../bots/messages/ledger";
import { endsAnswer, MODEL_LOADS_EVENT, type LiveEvent } from "../sync/live-turns";
import { CONTEXT_EVENT, keepContext } from "./context-kept";
import { afterFailedTurn } from "./failed-turn";
import { copyEditLines, EDIT_LINES_EVENT, keepEditLines } from "../diffs/edit-lines";
import { fileNameOf, pictureReadBy, shownSize, smallPreview } from "./picture-previews";
import { finalReplyText, hasLocalFileTargets, isPictureName, replyFilesOf, type ReplyFilesDeps } from "./reply-files";
import { thereIn } from "../agents/transcript";
import { RUNTIME_NOTICE, RuntimeWarnings } from "../agents/runtime-warnings";
import { deletedUnread, type DeletedUnread } from "../deletion/journal";
import { wasDeleted } from "../deletion/tombstones";
import { missing } from "./missing";
import { mainSessionIdFor, mintSessionId, SESSION_ID_PREFIX, sessionFileStem, sessionFolder, sessionLogPath, sessionMetaPath, transcriptsDir } from "./ids";
import { copiedFields } from "./copied-fields";
import { COMMANDS_MAX, cutCommandsNote, isKeptCommand, type KeptCommand } from "./cut-commands";
import { EngineSessionGraph, derivedStarter } from "./session-graph";
import { SessionIcons, sessionIconsPath } from "./session-icons";
import { projectsPath, ProjectStore } from "../projects/store";
import { SessionTasks, type TaskInfo } from "./work/tasks";
import { EngineSessionTitles, titleText, type TitleStore, type Titler } from "./session-titles";
import { isNotDeliveredOff, wireDeliveryId } from "../links/outbox";

/** The person's message as the host is given it. */
export type PersonsInput = Omit<UserInput, "from" | "replyTo" | "reactions" | "id"> & {
  /** It waits for the running turn's end, whatever the agent could take now. */
  wait?: true;
  /** To a bot: the message this one answers, by its id. */
  answers?: string;
  /** The bubble of it they held. */
  answersOn?: MessageReplyOn;
};
/** How long a reaction of the person's stands before the bot hears of it by itself: one changed or taken back at once isn't acted on. */
export const REACTION_SETTLES_MS = 5_000;
/** How much of the message a reply answers, or a reaction is on, goes to the bot with it. */
const QUOTED_MAX = 1_000, REACTED_MAX = 200;
/** Between two bubbles of a message that came whole: a person's pace, by the length of the next one. */
const bubbleWait = (chars: number): number => Math.min(1_800, 350 + 9 * chars);

/** After the user's interrupt, how long a driver that said it stopped has to end its turn before the host ends it. */
export const INTERRUPT_GRACE_MS = 5_000;
/** How many of the user's client message ids a session remembers, newest kept: a resend comes within minutes. */
export const CLIENT_IDS_KEPT = 1_000;
/** How many delivery ids (`DeliveredInput.deliveryId`) a session remembers, newest kept: a retry comes within hours, and a
 *  session takes far fewer deliveries than that between a send and its retry. */
export const DELIVERY_IDS_KEPT = 1_000;
/** The core's record of how many of a turn's inputs the driver's model took (`TurnControl.inputsTaken`), as a driver
 *  event the core alone writes (`CORE_ONLY_EVENT_TYPES`): never sent to clients, never written by a driver. */
export const INPUTS_TAKEN_EVENT = "inputs_taken";
/** The core's record of messages that a request which has gone out to the model holds (`TurnControl.inputsSent`), by the seq each was first recorded
 *  at: clients read it as a `message_delivery` `taken`. A replay never reads it, and it moves nothing in line. */
export const INPUTS_SENT_EVENT = "inputs_sent";
/** The core's record of inputs taken back out of line: an ack that came after its turn's end had put them back. */
export const INPUTS_WITHDRAWN_EVENT = "inputs_withdrawn";
/** The core's record of inputs dropped from a session's line (its turn failed, it was stopped), so a replay never brings
 *  them back. */
export const INPUTS_DROPPED_EVENT = "inputs_dropped";
/** Why a waiting message is gone when the person took it back; a client that knows `takenBack` shows no message at all. */
const TAKEN_BACK_WHY = "you took it back";
/** The core's record of a delivery this session owes another (an agent's report, a sender's "not delivered"), written
 *  before it is tried, and of its end (`OWED_DONE_EVENT`): a restart or a failed try delivers what is still owed, once. */
export const OWED_EVENT = "delivery_owed";
export const OWED_DONE_EVENT = "delivery_done";
/** The first wait before an owed delivery is tried again, doubling to `OWED_RETRY_MAX_MS`. */
export const OWED_RETRY_MS = 5_000;
export const OWED_RETRY_MAX_MS = 600_000;
/** Why a note was not delivered to a session whose driver can't fold (an ACP agent): it takes notes only at a turn's start. */
const UNFOLDED_NOTE_WHY = "this agent takes no notes while it works";
/** The label of the message a sender gets when its message was not delivered. */
export const NOT_DELIVERED_LABEL = "Not delivered";
/** Why a message steered into a running turn is marked not delivered when the agent never answered the steer. */
export const STEER_UNCLEAR_WHY = "The agent didn't answer whether it took this message into its turn, so MOSS didn't send it again; ask it if it saw it.";

/** The start of every delivery id the engine makes (reports, "not delivered" messages): no other sender may use it. */
export const ENGINE_DELIVERY_PREFIX = "engine:";
/** The refusals of an owed delivery that won't pass by trying again: it is given up, logged. Any other is tried again. */
const FINAL_REFUSALS: ReadonlySet<string> = new Set(["invalid", "refused", "not_found", "closed"]);

/** What a sender is told when a message it sent was dropped: one wording for every cause. */
export function notDeliveredText(target: string, why: string): string {
  return `Your message to ${target} was not delivered: ${why}.`;
}
/** How many of a session's last records `resendFailedTurn` reads to find the failed turn and its start. */
const RESEND_SCAN_RECORDS = 2_000;
/** After the disk refused a turn's start, when it is tried again. */
export const PUMP_RETRY_MS = 5_000;
/** How long the user's message waits for a compaction the runtime started inside a turn before it interrupts anyway:
 *  a runtime that said "started" and never "ended" can't hold the user back. */
export const COMPACTION_HOLD_MAX_MS = 120_000;
/** The meta format this host writes. Other formats stay on disk, unopened. */
export const SESSION_META_VERSION = 1;
/** How far back from a log's end `catchUp` looks for the turn the computer before it never ended. */
export const CATCH_UP_SCAN_MAX = 20_000;

/** Why a session compacts (§6.3): `cache`, just before the cached prompt expires (compaction.ts); `full`, because the
 *  context window is full; `user`, the user's `session.compact`. */
export type CompactReason = "cache" | "full" | "user";
/** What a compaction came to. `dropped`: a cache-timed one the user's message or interrupt stopped; `skipped`: one not
 *  run, since a turn ran or something waited; `nothing`: there was nothing to summarize yet; `unsupported`: the driver can't compact (an ACP agent compacts itself). */
export type CompactOutcome = "compacted" | "nothing" | "dropped" | "failed" | "skipped" | "unsupported";

/** A driver that compacts its conversation on the host's word (lane A's embedded runtime). It summarizes the
 *  conversation so far, rebuilds the system prompt's harness blocks (§6.1: the MCP block and the bot's instructions
 *  change only at a compaction), and stops early when `signal` aborts, answering `compacted: false`. While a turn runs it
 *  may compact on its own when the context fills; it says so with `compaction` events (`{ type: "compaction", phase:
 *  "started" | "ended", reason: "full" }`) through `TurnControl.record`. */
export interface CompactingDriver extends SessionDriver {
  compact(req: { reason: CompactReason; signal: AbortSignal }): Promise<Compacted>;
}

export function canCompact(driver: SessionDriver): driver is CompactingDriver {
  return typeof (driver as Partial<CompactingDriver>).compact === "function";
}

/** What is said of a task that was cut off. */
const FORK_NOT_RESUMED = "It isn't resumed: start it again with Fork if it is still needed.";

/** What `deliver` takes: every input but the user's. */
/** The longest agent's report a bot is handed (`task-notification`); the rest is in the agent's transcript. */
export const AGENT_REPORT_MAX = 20_000;
export function agentReportText(text: string): string {
  return text.length <= AGENT_REPORT_MAX ? text : `${text.slice(0, AGENT_REPORT_MAX)}\n(${text.length - AGENT_REPORT_MAX} more characters are in the agent's transcript)`;
}

export const DELIVERED_FROM: ReadonlySet<string> = new Set(["bot", "agent", "session", "task-notification", "task", "routine", "plugin", "note", "notice"]);

/** Records only the core writes (`recordCore`): a driver's event of one of these types is dropped, so a runtime or
 *  an agent can't grant its own session anything (grants.ts). The `command_approval_*` types are a bot's commands that
 *  wait for the person (bots/deferred-commands.ts, whose constants name them; written here as text, that module reads
 *  this one). */
export const CORE_ONLY_EVENT_TYPES: ReadonlySet<string> = new Set(["session_grant", "session_grant_copied", "session_grant_declined", "session_grant_lifted", INPUTS_TAKEN_EVENT, INPUTS_SENT_EVENT, INPUTS_WITHDRAWN_EVENT, INPUTS_DROPPED_EVENT, OWED_EVENT, OWED_DONE_EVENT,
  "secret_saved", "outbound_delivery", "command_approval_asked", "command_approval_answered", "command_approval_used", "command_approval_lapsed", "command_approval_withdrawn",
  "command_approval_started", "command_approval_finished", "command_approval_not_run", CLOSING_CARD_EVENT, CLOSING_CARD_AWAY_EVENT]);

/** What a copied `session_grant` becomes in this computer's log (review N7, H-M3): a record of another computer's grant,
 *  which grants nothing here (`SessionGrants` reads only `session_grant`) and, core-only, is never sent to clients. */
export const COPIED_GRANT_EVENT_TYPE = "session_grant_copied";

/** The result a tool call gets when a restart or a takeover finds it with none (§3.1, §6.4). */
export function interruptedCallOutput(ranOn?: string): string {
  return ranOn === undefined
    ? "Interrupted: MOSS stopped while this call ran. It was not run again; check its effects before you retry it."
    : `Interrupted: this call may have run on ${ranOn}, which stopped answering while it ran. It was not run again here; its real outcome is posted once ${ranOn} is reachable.`;
}

/** Who a session is, kept beside its log. */
/** A run of this computer's records set aside when its copy of a session forked from the computer running it (the
 *  controller's ruling: the main's log wins, nothing is deleted, and the set-aside records go to the main marked late). */
export interface EarlierLog {
  /** `e<at>` (with a suffix when two land in one millisecond); its file is `<log stem>.earlier-<id>.json` beside the log. */
  id: string;
  at: number;
  /** Where the fork began: the records were `fromSeq` up to `fromSeq + records` in this computer's log. */
  fromSeq: number;
  records: number;
  /** The device whose records replaced them. */
  from: string;
  /** When the computer running the session took them (`ackEarlier`). */
  delivered?: number;
}

/** A proposal of `Suggest`: what a no is kept by, and the plugin that waits for the person's OK. */
export interface Suggestion { key: string; plugin: string }
/** The most refused proposals a session keeps, and the longest. */
const REFUSED_MAX = 200, REFUSED_CHARS = 2_000;

export interface SessionMeta {
  meta: 1;
  /** Opaque fields of a copied view, for transcript sync alone. */
  copiedFields?: Record<string, unknown>;
  project?: SessionView["project"];
  id: string;
  kind: SessionKind;
  bot?: string;
  parent?: string;
  computer: string;
  title?: string;
  backend?: string;
  model?: string;
  effort?: string;
  root?: string;
  routine?: string;
  definition?: string;
  /** `SessionView.shellMode`: how its calls pick their computer, recorded at its first open. Absent: by-folder. A value this
   *  version doesn't know is kept as it is when the meta is saved again. */
  shellMode?: string;
  /** `SessionView.attachedComputer`: the device an attached session acts on. Absent: its own computer. Kept as it is when
   *  the meta is saved again, an unknown id included. */
  attachedComputer?: string;
  /** The environments an attached session has been attached to, kept with `attachedComputer` (device ids; a name where none was
   *  known), so after a restart the tool search still finds the tools only those environments have (`tree/run-tool.ts`). This
   *  computer's own: never in the view, never copied. At most `ATTACHED_VISITED_MAX`. */
  attachedVisited?: string[];
  /** The branches its folder was on as its turns ended, the latest last: whose pull requests are its own (work/feed.ts). */
  workBranches?: string[];
  /** The pull requests its agent made with its own commands, by their address, the latest last (work/feed.ts). */
  linkedPrs?: string[];
  /** A coding session's background commands that run now, and those cut off that its agent hasn't been told of (`cut-commands.ts`). */
  commands?: KeptCommand[];
  /** The pull requests its agent asked to hear of (`work/watches.ts`). */
  watchedPrs?: WatchedPr[];
  /** The sessions its agent asked to hear of, once each (`session-watches.ts`). */
  watchedSessions?: string[];
  /** Which of them it asked for with `SendMessage` (`notifyWhenIdle`), and since when: beside the ids, so that an older MOSS still tells it of each. */
  idleNotices?: IdleNotice[];
  /** The connectors and plugins `Suggest` proposed in it and the person said no to (registry/suggest.ts), the latest last: not proposed in it again. */
  refusedSuggestions?: string[];
  /** Its proposal the person hasn't answered: the plugin waits on this environment, so it doesn't go along in a move. */
  suggestion?: Suggestion;
  /** When the person last cleared its finished tasks (`session.clearTasks`): what ended before isn't listed. */
  tasksClearedAt?: number;
  /** `SessionView.sideOf`: the coding session this side chat stands beside. */
  sideOf?: string;
  /** `SessionView.branchOf`: the session it goes on from. */
  branchOf?: string;
  /** `SessionView.level`: an agent's or coding session's own approval level, written when the person picks it. A plain string, kept
   *  as it is when the meta is saved again (a value a later release wrote stays). Absent: it follows its computer's level. */
  level?: string;
  /** `SessionView.planning`: written and taken off together with `level`. */
  planning?: SessionPlanning;
  /** `SessionView.chat`: it is a chat, for its whole life. */
  chat?: SessionView["chat"];
  /** `SessionView.private`: `list`, `watch` and `tap` leave it out unless asked for it, and a start of the engine doesn't open it again. */
  private?: true;
  startedAt: number;
  /** Who started it (§9.5), set at the start and never changed; a meta from before revision 20 has none, and reads as
   *  its kind, bot, parent and routine say (`derivedStarter`). */
  startedBy?: SessionStarter;
  /** What comes of its turns that the person didn't start is told to the session that started it (`SessionSpec.reports`). */
  reports?: true;
  /** The bots whose own conversation or side thread has delivered a message to this session, in the order they first did (§9.5
   *  "Who may reach whom": a session reaches a bot only after that bot has messaged it first). Set by the host as such a delivery
   *  is accepted, for the session's life: it outlasts the bot's side thread that wrote and a restart, and goes with the session (an
   *  ended session takes nothing). At most `WROTE_BOTS_MAX`; a bot past it is not remembered (the reply stays closed). */
  wroteBy?: string[];
  /** The person has written into it themselves (`personWrote`). Kept for a session a bot started; any other's records say it. */
  personWrote?: true;
  /** Who gave its title: the person, a spawn, or the engine's titler. A title with none (from before revision 20) is
   *  never replaced by the engine. */
  titleBy?: TitleSource;
  pinned?: boolean;
  /** The person's own word for it. */
  label?: string;
  /** Where the person put it in their list (`SessionView.under`). */
  under?: string | null;
  /** How much its conversation shows (`SessionView.transcript`); absent: the usual. */
  transcript?: "short" | "all";
  /** The answers the person pinned, by their records' numbers, the oldest pin first. */
  pins?: number[];
  /** Not read since its last turn ended (`unread.ts`); this environment stays awake for it; the plugins turned off for it. */
  unread?: true;
  /** `SessionView.seen`: the last of its records the person has seen. */
  seen?: number;
  /** A question in a reply, or the last one put away. No copy of the person's conversation here. */
  inputHint?: InputHint;
  awake?: true;
  pluginsOff?: string[];
  archived?: boolean;
  /** Why MOSS put it in the archive itself, for the person. */
  archivedWhy?: string;
  /** When its name, pin, label, place, archive and view were last changed: of a session on two computers, the last change wins (`hearTold`). */
  organizedAt?: { title?: number; pinned?: number; archived?: number; transcript?: number; pins?: number; label?: number; under?: number };
  /** This computer's records set aside when its copy forked from the computer running the session (`setAside`). */
  earlier?: EarlierLog[];
  /** Set when the session ends, so a start needn't read its log. */
  ended?: { status: "stopped" | "failed"; at: number; failure?: SessionFailure; /** Why it was stopped (`stop`'s reason). */ reason?: string };
  /** It owes deliveries (an ended session's log is read at the start to deliver them). */
  owes?: true;
  /** Which computer keeps a session that was handed over (agents/moves.ts), by the move that brought it there. Its log says where
   *  it began, never who keeps it now, so this decides here whether the session is a copy. `heard`: its agent waits to be told. */
  kept?: { by: string; move: string; heard?: { label: string; text: string; later?: true; rests?: true }; /** This environment's own, which the others list (`toList`): its conversation goes only where it was opened. */ own?: true; /** A copy without its conversation, as its environment lists it (`listAs`). */ listed?: { status: SessionStatus; at: number; needsYou: SessionView["needsYou"] } };
  /** Where it was before and where what went along lies now, oldest first (`named-files.ts`). */
  moved?: Moved[];
  /** It is being handed to another computer, which hasn't said yet that it has it: nothing runs or is written here meanwhile.
   *  `copy`: the session the person made of it here, not waiting any longer. */
  handing?: SessionHanding;
  /** Its records are still coming in: not a session yet, and gone if the engine stops in between. */
  arriving?: true;
}

/** The most answers of one session pinned at once, and how much of each its overview shows. */
export const PINS_MAX = 50;
const PIN_TEXT = 160;

export interface SessionHanding { to: string; move: string; /** Notes that waited for its next turn (`letGo`). */ notes?: DeliveredInput[]; copy?: string; /** It had ended already: if it stays, it isn't opened again. */ ended?: true; /** Not the person's move: its agent runs there already (`SessionMoves.settleIn`). */ quiet?: true; /** What this move adds to `SessionMeta.moved`. */ moved?: Moved }
/** What of a session's settings goes with it when it is handed over; the rest is its computer's own. */
export const HANDED_META = ["project", "title", "titleBy", "pinned", "label", "under", "transcript", "pins", "seen", "inputHint", "archived", "archivedWhy", "organizedAt", "backend", "model", "effort", "definition", "shellMode", "attachedComputer", "level", "planning", "chat", "pluginsOff", "workBranches", "linkedPrs", "watchedPrs", "watchedSessions", "idleNotices", "refusedSuggestions", "tasksClearedAt", "startedBy", "reports", "branchOf", "wroteBy", "moved"] as const;
export type HandedMeta = Partial<Pick<SessionMeta, (typeof HANDED_META)[number]>>;
/** What the computers that have a handed-over session tell each other of it (`kept-there.ts`); `settings` only from its keeper. */
export interface ToldSession {
  inputHint?: InputHint;
  id: string; title?: string; titleBy?: TitleSource; pinned?: boolean; label?: string; under?: string | null; transcript?: "short" | "all"; pins?: number[]; seen?: number; archived?: boolean; archivedWhy?: string;
  at: NonNullable<SessionMeta["organizedAt"]>;
  settings?: { model?: string; effort?: string; level?: string; planning?: SessionPlanning; awake?: true; /** The project it is in; null: none. */ project?: { id: string; name: string } | null };
}

/** The fields `update` and a reattaching `open` may change; who the session is (kind, bot, parent) never changes.
 *  `undefined` leaves a field as it is, and `null` clears it (the session's `computer` can't be cleared). */
export type SessionSpecPatch = { computer?: string; attachedComputer?: string; level?: string | null; planning?: SessionPlanning | null } & {
  [K in "title" | "backend" | "model" | "effort" | "root" | "routine" | "definition"]?: string | null;
};

/** The most bots a session remembers having written to it (`SessionMeta.wroteBy`). */
export const WROTE_BOTS_MAX = 64;

/** The most environments a session remembers having been attached to (`SessionMeta.attachedVisited`): the latest kept. */
export const ATTACHED_VISITED_MAX = 32;

/** A list of environments as `attachedVisited` keeps it: plain, short strings, each once, the latest `ATTACHED_VISITED_MAX`. */
export function attachedVisitedList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out = [...new Set(v.filter((x): x is string => typeof x === "string" && x !== "" && x.length <= 200))];
  return out.slice(Math.max(0, out.length - ATTACHED_VISITED_MAX));
}

export interface DurableSessionHostOptions {
  /** The MOSS home: `~/.moss`, `~/.moss-dev`, or a test's temp home. */
  home: string;
  clock: Clock;
  /** Withdraws and cancels a session's cards; with `pending` and `watch`, also counts them for the needs-you marks. */
  approvals?: Pick<ApprovalBroker, "withdrawSession" | "cancelSession"> & Partial<Pick<ApprovalBroker, "pending" | "watch">>;
  /** The lease epoch every record carries once lane H's lease exists (§6.4). */
  epoch?: () => number | undefined;
  /** Whether a session may start a turn or a compaction now; inputs wait while it says no, until `resume` (the lease
   *  and the pause switch, through the bot service). Open when left out. */
  mayStart?: (view: SessionView) => boolean;
  /** What a bot's conversation says of a further message of the person's that has to wait too while the gate is shut (no internet, an allowance used
   *  up). It said so before, but any message takes that card away (the owner, 2026-12-27), and it still holds. */
  waits?: (view: SessionView) => { warning: string; text: string } | undefined;
  /** The person presses Send now on a message the gate holds, or writes another: looked at again at once. */
  tryNow?: (view: SessionView) => Promise<void>;
  /** This computer's name: each turn's start names it, so a turn another computer left open is told from one a
   *  restart here cut off. */
  computer?: string;
  /** The names of the person's other environments paired now: a session one of them holds too gets damaged records back from there
   *  (`LogLoadOptions.heldElsewhere`). Left out, only a copy counts as held elsewhere. */
  others?: () => readonly string[];
  /** Whether this computer runs a bot's main conversation now (the lease). An input for one it doesn't run never lands
   *  in the local copy: `deliver` hands it to `forward` (the computer running it), and `sendUser` refuses it
   *  (review S1). Every session is run here when left out. */
  runsHere?: (view: SessionView) => boolean;
  /** Delivers to the computer running a bot's main conversation (lane H's link, `link.session.deliver`); without it,
   *  such an input is refused `bot_asleep`. */
  /** `opts.deliveryId`: the delivery's id, beside the input (never inside it), for the computer running it to remember;
   *  `opts.engine`: the engine's own delivery, whose id that computer takes as the engine's. */
  forward?: (view: SessionView, input: DeliveredInput, opts: { deliveryId?: string; engine?: boolean }) => Promise<Delivered>;
  /** Stops a session another computer runs (`view.computer`), there: `stop` on a synced copy of it calls this and never
   *  writes into the copy. Without it, such a stop is refused `computer_offline`. */
  forwardStop?: (view: SessionView, reason: string) => Promise<void>;
  /** Whether a bot let go of its conversation for good (archived or removed), as the bot side's own records say: a bot that
   *  is only switched off (its plugin disabled, or not loading) keeps what its sessions owe it, delivered when it is back.
   *  Left out, a bot whose conversation is held here with no driver counts as let go. */
  botLetGo?: (bot: string) => boolean;
  /** The report in the last words of a copy that did a task (`isForkedTask`), or undefined while the task goes on: `goesOn`, something it started still runs or a word
   *  to it waits. Without it, its last words. */
  forkReport?: (id: string, text: string, goesOn: boolean) => string | undefined;
  warn?: (message: string) => void;
  /** A line for the engine's log that warns of nothing. */
  log?: (message: string) => void;
  /** The person's session icons (the daemon makes one store and shares it with the settings sync); a host made without one keeps its own, in `<home>/settings/session-icons.json`. */
  icons?: SessionIcons;
  /** What the person says about their projects (the daemon's one store, which its sync shares); a host made without one keeps its own, in `<home>/settings/projects.json`. */
  projects?: ProjectStore;
  /** Titles a code session after a turn of it ends (§9.5 "Titles"): the titler, on a model tag, and the light model of a
   *  session's model's family. Without it no session is titled by the engine. */
  titles?: { titler: Titler; lightModelFor: (model: string | undefined) => string };
  /** A session's reply-file checks (`sessions/reply-files.ts`), made per session from its meta; without it a reply's
   *  Markdown pictures are recorded without entries (the text stands as written). */
  replyFiles?: (meta: SessionMeta) => ReplyFilesDeps | undefined;
}

/** What `deliver` answers: the disposition and the record's seq, and, when the delivery waits for another computer to come
 *  back before it lands (`forward`'s outbox), that computer. */
export type Delivered = { disposition: Disposition; seq: number; waitingFor?: string };

/** A delivery a session owes: to `to` (else its bot's main conversation, when `to` has ended or is gone), `input` with its
 *  `deliveryId`. */
interface Owed {
  to: string;
  bot?: string;
  input: DeliveredInput & { deliveryId: string };
}

/** An input waiting for a turn, or to be folded into one, with the seq of the record that brought it. */
interface QueueItem {
  seq: number;
  input: TurnInput;
  /** When it first arrived: the seq of its first record, for an input put back in line (`requeues`); else `seq`. */
  order?: number;
  /** The user's interrupting message, which stays ahead of what waits. */
  ahead?: true;
}

const orderOf = (item: QueueItem) => item.order ?? item.seq;

/** Puts an input back in line where its first arrival puts it: behind the user's interrupting messages, before what
 *  arrived after it. The same live and on replay, so a restart keeps the order. */
function putBack(list: QueueItem[], item: QueueItem): void {
  const order = orderOf(item);
  const at = list.findIndex((q) => q.ahead !== true && orderOf(q) > order);
  list.splice(at < 0 ? list.length : at, 0, { seq: item.seq, input: item.input, order });
}

/** What folds into a running turn. Held while no listener is subscribed (before the driver first subscribes, or after it
 *  unsubscribed), and handed to the next one; what is still held when the turn ends goes back in line. Closed when the
 *  host ends the turn, so a driver that subscribes late is handed none of it. */
class FoldChannel {
  readonly #listeners = new Listeners<TurnInput>();
  #held: QueueItem[] = [];
  /** Recorded, and not on the drive yet: no listener is handed one. */
  #waiting: QueueItem[] = [];
  /** What a listener was handed, in the order it was: a driver's `inputsTaken` counts these after the starting input. */
  readonly #handed: QueueItem[] = [];
  #closed = false;

  close(): void {
    this.#closed = true;
    this.#held = [];
    this.#waiting = [];
  }

  /** Takes an item whose record waits for the drive; `release` hands it over. Until then it counts as handed to nobody. */
  hold(item: QueueItem): void {
    if (!this.#closed) this.#waiting.push(structuredClone(item));
  }

  release(seq: number): void {
    const at = this.#waiting.findIndex((i) => i.seq === seq);
    if (at >= 0) this.emit(this.#waiting.splice(at, 1)[0]!);
  }

  /** The drive refused the records from `seq` on. */
  dropFrom(seq: number): void {
    this.#waiting = this.#waiting.filter((i) => i.seq < seq);
  }

  subscribe(fn: (input: TurnInput) => void): Unsubscribe {
    if (this.#closed) return () => {};
    const off = this.#listeners.add(fn);
    const held = this.#held;
    this.#held = [];
    for (const item of held) {
      this.#handed.push(item);
      try {
        fn(structuredClone(item.input));
      } catch {
        // The listener's own failure is its own, as with `Listeners`.
      }
    }
    return off;
  }

  emit(item: QueueItem): void {
    if (this.#closed) return;
    const copy = structuredClone(item);
    if (this.#listeners.size === 0) {
      this.#held.push(copy);
      return;
    }
    this.#handed.push(copy);
    this.#listeners.emit(structuredClone(item.input));
  }

  /** What listeners were handed, in order. */
  handed(): QueueItem[] {
    return [...this.#handed];
  }

  /** What no listener was handed. */
  unclaimed(): QueueItem[] {
    return [...this.#held, ...this.#waiting];
  }
}

/** What an agent's model said or did itself: words, a thought, a call; never that the agent started. */
const FIRST_SIGN = /^(?:agent_(?:text|thought|tool_call)|assistant_|thinking_|tool_)/;

interface Running {
  /** Its agent has given a first sign in this turn. */
  answers?: true;
  /** One line per outage, even if it takes several retries before the agent answers again. */
  connectionLost?: true;
  /** What its model has written so far, in tokens. */
  written?: number;
  /** A member whose driver answered while another completion was being committed. */
  completed?: TurnEnd;
  origin: TurnOrigin;
  abort: AbortController;
  folds: FoldChannel;
  /** The notes its driver keeps and hasn't taken yet (`TurnControl.takeNotes`). */
  notes?: QueueItem[];
  /** The turn's tool calls with no result yet, by call id: a release ends them interrupted before it ends the turn. */
  openCalls: Map<string, string>;
  /** The picture each open call reads, by call id: its preview is made when the call ends well. */
  pictures?: Map<string, string>;
  /** The input that started the turn. */
  start: QueueItem;
  /** Its driver says what its model took (`SessionDriver.acksInputs`). */
  acks: boolean;
  /** How many of the turn's inputs (the start, then what `folds` handed) the model took, as the driver said. */
  taken: number;
  /** The seqs of those a request that has gone out holds, as the driver said (`inputsSent`). */
  sent: Set<number>;
  /** The cut-off commands its agent hears of with this turn. */
  toldCut?: string[];
  /** Its agent has it: before that the drive didn't hold its start yet. */
  begun?: true;
  /** The seq of the turn's `turn_started` record: what names its report. */
  startedSeq: number;
  /** The person pressed Stop on it (`interrupt(id, { by: "user" })`): at its end none of their own messages go back in
   *  line, and another session's wait for the next turn instead of starting one. */
  stoppedByUser?: true;
  /** When a bot said something in it, for the log. */
  times?: TurnTimes;
}

// ProjectList reads a projection of notifications already delivered to this lead. Maintain it
// at append and in the host's normal replay pass, never by reopening a conversation on a tool call.
function indexReport(s: Hosted, r: SessionRecord): void {
  if (s.meta.project?.id !== s.meta.id || r.type !== "input" || r.requeues !== undefined || r.input.from !== "task-notification") return;
  (s.projectReports ??= new Map()).set(r.input.agent, { reason: r.input.stopReason, text: r.input.text });
}

interface Hosted {
  /** What waits to leave the engine, in order: each once the drive holds the log's first `after` records (`#out`). */
  out: { after: number; run: () => void; fail?: (err: unknown) => void }[];
  projectReports?: Map<string, { reason: string; text: string }>;
  /** A copy's task (`isForkedTask`): its end is owed to its conversation. */
  forkTold?: true;
  warnings?: RuntimeWarnings;
  meta: SessionMeta;
  view: SessionView;
  /** Undefined for an ended session restored without reading its log: `#logOf` reads it when asked. */
  log: SessionLogFile | undefined;
  driver?: SessionDriver;
  subscribers: Listeners<SessionRecord>;
  transient: Listeners<{ type: string; [key: string]: unknown }>;
  /** How many clients that are shown an answer as it is written follow it now. */
  followers: number;
  /** A bot's answer while it is written, let go bubble by bubble (`reply-bubbles.ts`). */
  reply?: ReplyBubbles;
  /** What became of the messages between the person and a bot (`bots/messages/`), read off the log up to its `upTo`; `cut`: how often the log was cut back. */
  ledger?: { of: MessageLedger; cut: number };
  /** The person's reaction to the bot's latest message, which it hears of when this ends. */
  reacted?: ReturnType<Clock["setTimeout"]>;
  /** The words of the answer a code session is writing now, all of them; none once the answer is in the log or its turn ended. */
  written?: string;
  /** A suggestion for the row only. Never written to the session's meta or its log. */
  statusLabel?: string;
  /** The same of a bot that runs on another computer, as that one says it; none once its answer or its turn's end is here. */
  mirrored?: string;
  /** The message that the answer being written (here, or `mirrored`) is a reply to. */
  answering?: MessageReply;
  /** Inputs waiting for a turn of their own, in the order they will run. */
  queue: QueueItem[];
  /** Notes and posted routine results that arrived while no turn ran: folded into the next turn as it starts. */
  pending: QueueItem[];
  running?: Running;
  /** What the turn had been asked as each agent still at work was sent off, by the call that did. */
  sentOff?: Map<string, TurnInput[]>;
  /** `stop` has begun: nothing starts, and the turn it ends is recorded without anything else following. */
  stopping: boolean;
  /** `release` is detaching the driver: nothing starts. */
  releasing: boolean;
  /** The release under way, which a second `release` of the same session waits for. */
  released?: Promise<void>;
  asleep: boolean;
  clientIds: Map<string, { seq: number; disposition: Disposition }>;
  /** The deliveries' ids it has recorded, with the first answer each got (`DeliveredInput.deliveryId`). */
  deliveryIds: Map<string, { seq: number; disposition: Disposition }>;
  /** The deliveries it owes, by id, and the retry waiting for them. */
  owed: Map<string, Owed>;
  /** An ended session's delivery ids, read from its log when an owed delivery asks (`#tookFromLog`). */
  loggedIds?: Set<string>;
  owedRetry?: { handle: ReturnType<Clock["setTimeout"]>; wait: number };
  owedBusy?: boolean;
  /** Something was owed while a pass ran. */
  owedAgain?: boolean;
  /** A synced copy: its log came from another computer (its first record is a copy). */
  copy: boolean;
  /** Why it was stopped, once `stop` began. */
  stopReason?: string;
  /** The turn a release or an engine stop just ended, whose late acks may still take its put-back inputs out of line. */
  lastEnded?: Running;
  questions: Map<string, OpenQuestion>;
  /** The card its agent left as it ended its turn (`closing-card.ts`). */
  closing?: HeldClosing;
  cards: number;
  /** A turn's start the disk refused, to be tried again. */
  retry?: ReturnType<Clock["setTimeout"]>;
  /** A compaction `compact` started while the session was idle. */
  compacting?: { reason: CompactReason; abort: AbortController; done: Promise<CompactOutcome>; drop(): void; preTokens?: number };
  /** Compactions asked for while a turn ran (`full`, `user`): they run when it ends, before what waits. */
  deferredCompact: { reason: CompactReason; resolve: (outcome: CompactOutcome) => void }[];
  /** The runtime is compacting inside the running turn because the context filled (its `compaction` events). */
  turnCompaction: boolean;
  /** The user's message arrived during that compaction: the step is interrupted when it ends. */
  interruptAfterCompaction: boolean;
  /** A turn another computer started and the log never ended: caught up before this computer starts one. */
  foreignTurn?: { on: string };
  /** The calls the core closed as interrupted (a release, a stop, a turn that ended with them open, a restart): what a
   *  driver says of one later (an agent resumed after a restart reporting it ended) is dropped, so it never reads as
   *  run, or run again. */
  closedCalls: Set<string>;
  /** Which other computers' late records (and runs' notes) `appendLate` has appended, by where they first came from
   *  (read from the log once). */
  late?: LateHeld;
  /** What `shownEarlier` read from the set-aside files, kept while the log and the list of runs stay as they were. */
  shown?: { key: string; records: SessionRecord[]; seqOf: Map<string, number> };
  /** Each set-aside run's records a person could be shown, read from its file once: the file never changes after
   *  `setAside` wrote it. */
  earlierFiles?: Map<string, SessionRecord[]>;
  /** A finished reply naming Markdown pictures, held while its files are checked (`reply-files.ts`): records after
   *  it wait in `replyQueued`, in order, until it lands. */
  replyPending?: Promise<void>;
  /** The finished text itself, in case the turn has to close before its pictures are ready. */
  replyHeld?: { running: Running; event: { type: string; [key: string]: unknown } };
  replyQueued: ({ event: { type: string; [key: string]: unknown }; running: Running } | { replyFiles: () => void })[];
}

/** The late records a log holds: by where they first came from, as `appendLate` keeps them once (`seen`), and by their
 *  place and time where they were first written (`origins`, a run's note by its run), whichever computer sent them:
 *  what lets the computer that set records aside find their late copies when they come back to it. */
interface LateHeld {
  seen: Set<string>;
  origins: Set<string>;
}

/** Where a late record first came from (`appendLate`): the device and computer, its place and time there; a note
 *  that opens a run of them names the run instead (`note`, its place -1). */
interface LateFrom {
  device: string;
  computer: string;
  seq: number;
  ts: number;
  epoch?: number;
  note?: string;
}

type LateRecord = SessionRecord & { late: true; copiedFrom?: string; lateFrom: LateFrom };

const lateKey = (from: LateFrom) => (from.note !== undefined ? `${from.device}\u0000note\u0000${from.note}` : `${from.device}\u0000${from.seq}`);
/** A late record's first place and time, whichever device sent it (a run's note by its run). */
const originKey = (from: { seq: number; ts: number; note?: string }) => (from.note !== undefined ? `note\u0000${from.note}` : `${from.seq}\u0000${from.ts}`);
/** Where a record was first written: its own `lateFrom` when it is late already, else its place and time here. */
const firstPlaceOf = (r: SessionRecord): { seq: number; ts: number } => {
  const own = (r as { lateFrom?: Partial<LateFrom> }).lateFrom;
  return own !== undefined && typeof own.seq === "number" && typeof own.ts === "number" ? { seq: own.seq, ts: own.ts } : { seq: r.seq, ts: r.ts };
};

/** Adds a record of the log to what it holds late, if it is a late one. */
function holdLate(late: LateHeld, r: SessionRecord): void {
  const lf = (r as { lateFrom?: Partial<LateFrom> }).lateFrom;
  if (typeof lf?.seq !== "number") return;
  if (typeof lf.device === "string") late.seen.add(lateKey(lf as LateFrom));
  if (typeof lf.ts === "number" || typeof lf.note === "string") late.origins.add(originKey(lf as LateFrom));
}


/** The core note that goes before a run of another computer's records, there and where they wait to be copied. */
function earlierNote(computer: string): { from: "note"; by: { kind: "core" }; label: string; text: string } {
  return {
    from: "note", by: { kind: "core" }, label: `${EARLIER_ON}${computer}`.slice(0, 120),
    text: `What follows happened on ${computer} before it followed this conversation here. It is kept after the rest, marked late.`,
  };
}

/** How many records a full read of a log takes at a time. */
const RESTATE_PAGE = 1_000;
/** A long conversation comes in while the engine answers others: this many records at a time. */
const ARRIVE_PAGE = 200;

const isEnded = (status: SessionStatus) => status === "stopped" || status === "failed";

/** Puts an input in line. The user's waiting messages keep send order on the shared clock, ties by device (§6.4,
 *  `compareStamps`), whatever order they arrived in; one that interrupted goes ahead of everything else waiting. */
function enqueue(queue: QueueItem[], item: QueueItem, aheadOfOthers: boolean): void {
  const input = item.input;
  if (input.from !== "user") {
    queue.push(item);
    return;
  }
  const stamp = { t: input.sentAt, device: input.device };
  const at = queue.findIndex((q) => (q.input.from === "user" ? compareStamps(stamp, { t: q.input.sentAt, device: q.input.device }) < 0 : aheadOfOthers));
  queue.splice(at < 0 ? queue.length : at, 0, item);
}

/** The `turn_started` record names the input it started by its seq, so a replay takes that one out of line, even when
 *  a record before it was lost. (Lane D's addition to the contract's record; a request to lane B.) */
type TurnStartedBody = Extract<SessionRecordBody, { type: "turn_started" }> & { inputSeq: number; on?: string; /** Its driver
 *  says what its model took (`acksInputs`): a restart puts back what the turn's `inputs_taken` records don't count. */ acks?: true;
  /** The messages it takes, by the seq each was first recorded at (a message put back in line keeps its first one): the input it
   *  starts with, then the notes that waited for it. For clients only (the wire's `turn_started.messages`); a replay never reads it. */ takes?: number[];
  /** Its driver says when a request that holds a message has gone out (`tellsSent`): the turn's `inputs_sent` records name them, and the start alone says
   *  nothing of it. Without it (an older log, another driver) a start counts as that. For clients only. */ tellsSent?: true };

/** An input record of a note that joined the running turn (`joined`): its disposition stays `note`, as a replay reads it; clients
 *  are shown it as joined (the wire's `folded`). */
type InputBody = Extract<SessionRecordBody, { type: "input" }> & { joined?: true; /** A note given while a turn ran that waits for the next one. */ waits?: true };

function rememberClientId(map: Hosted["clientIds"], id: string, entry: { seq: number; disposition: Disposition }): void {
  map.delete(id);
  map.set(id, entry);
  while (map.size > CLIENT_IDS_KEPT) map.delete(map.keys().next().value as string);
}

/** Keeps a delivery's first answer; a second record of the same id (an input put back in line) changes nothing. Kept
 *  under the id the link carries for it too (`wireDeliveryId`, the same id unless the protocol can't carry it): the engine's
 *  own `engine:…` id travels as an `h_…` one, and the outbox may deliver it here under that one (its bot's runner moved
 *  here) while the host sends it again under its own after a crash, or the other way round. Either way it lands once. */
function rememberDeliveryId(map: Hosted["deliveryIds"], id: string, entry: { seq: number; disposition: Disposition }): void {
  for (const key of new Set([id, wireDeliveryId(id)])) if (!map.has(key)) map.set(key, entry);
  while (map.size > 2 * DELIVERY_IDS_KEPT) map.delete(map.keys().next().value as string);
}

/** The first answer a delivery got here, under its own id or the id the link carries for it. */
function seenDelivery(map: Hosted["deliveryIds"], id: string): { seq: number; disposition: Disposition } | undefined {
  return map.get(id) ?? map.get(wireDeliveryId(id));
}

/** The id a delivered input names, when it is a usable one. */
function deliveryIdOf(input: TurnInput): string | undefined {
  const id = (input as { deliveryId?: unknown }).deliveryId;
  return typeof id === "string" && id.length > 0 && id.length <= DELIVERY_ID_MAX ? id : undefined;
}

/** Rebuild the same bounded retry index whether the whole session is replayed or only its stopped log is opened. */
function rememberSend(ids: Pick<Hosted, "clientIds" | "deliveryIds">, r: SessionRecord): void {
  if (r.type !== "input" || r.requeues !== undefined) return;
  const entry = { seq: r.seq, disposition: r.disposition };
  if (r.input.from === "user" && !ids.clientIds.has(r.input.clientMessageId)) rememberClientId(ids.clientIds, r.input.clientMessageId, entry);
  const deliveryId = deliveryIdOf(r.input);
  if (deliveryId !== undefined) rememberDeliveryId(ids.deliveryIds, deliveryId, entry);
}

/** An owed delivery as its record holds it. */
function owedOf(event: { type: string; [key: string]: unknown }): Owed | undefined {
  const input = event["input"] as (DeliveredInput & { deliveryId?: unknown }) | undefined;
  if (typeof event["to"] !== "string" || typeof input !== "object" || input === null || typeof input.deliveryId !== "string") return undefined;
  return { to: event["to"], ...(typeof event["bot"] === "string" ? { bot: event["bot"] } : {}), input: input as Owed["input"] };
}

/** The session a delivered input came from, when it is one that can be told its message was dropped. */
function senderOf(input: TurnInput): string | undefined {
  switch (input.from) {
    case "bot":
    case "session":
      return input.session;
    case "agent":
      return input.agent;
    default:
      return undefined;
  }
}

/** A routine's report to its bot, or its instructions that wake it. */
const isReport = (i: QueueItem | undefined): boolean => i?.input.from === "routine" && i.input.notify === true && i.input.own === undefined;

/** Whether a cut-off turn's starting input goes back in line: a bot's conversation's or a side thread's, never an agent's
 *  or a coding session's, which are never resumed by themselves. */
function startGoesBack(kind: SessionKind): boolean {
  return kind === "bot" || kind === "side-thread";
}

/** The inputs a note or a posted routine result is: they wait for the next turn instead of starting one. A routine
 *  result given as a notification (`notify`) is not one of them: untaken, it waits in line for a turn of its own. */
function waitsForTurn(input: TurnInput, kind: SessionKind): boolean {
  return input.from === "note" || (input.from === "routine" && kind === "bot" && input.notify !== true);
}

/** An `AskUserQuestion` asked and not yet answered: its call, the record that asked it, when, and the questions as the log holds them
 *  (what a client draws). */
export interface OpenQuestion {
  callId: string;
  seq: number;
  askedAt: number;
  questions: unknown[];
}

/** The plan a question asks about (`Question.plan`); undefined: it is no plan's. */
export function planOf(q: Pick<OpenQuestion, "questions">): string | undefined {
  const first = q.questions[0] as { plan?: unknown } | undefined;
  return typeof first?.plan === "string" ? first.plan : undefined;
}

/** Tracks the open `AskUserQuestion`s a driver's events show; true when the set changed. */
function trackQuestion(questions: Map<string, OpenQuestion>, event: { type: string; [key: string]: unknown }, at: { seq: number; ts: number }): boolean {
  const callId = typeof event.callId === "string" ? event.callId : undefined;
  if (callId === undefined) return false;
  if (event.type === "question_asked") {
    if (questions.has(callId)) return false;
    questions.set(callId, { callId, seq: at.seq, askedAt: at.ts, questions: Array.isArray(event.questions) ? structuredClone(event.questions) : [] });
    return true;
  }
  if (event.type === "question_resolved") return questions.delete(callId);
  return false;
}

/** What replaying a log rebuilds. */
class Replay {
  running = false;
  /** The computer running the running turn, as its start says. */
  runningOn: string | undefined;
  /** The running turn's tool calls with no result yet. */
  readonly openCalls = new Map<string, string>();
  queue: QueueItem[] = [];
  pending: QueueItem[] = [];
  status: SessionStatus = "ready";
  failure: SessionFailure | undefined;
  updatedAt: number | undefined;
  readonly clientIds: Hosted["clientIds"] = new Map();
  readonly deliveryIds: Hosted["deliveryIds"] = new Map();
  readonly owed = new Map<string, Owed>();
  /** The running turn's `turn_started` seq. */
  runningSeq = -1;
  /** What started it. */
  runningOrigin: TurnOrigin | undefined;
  /** Whether the log's first record is a copy from another computer. */
  copy: boolean | undefined;
  readonly questions = new Map<string, OpenQuestion>();
  closing: HeldClosing | undefined;
  /** The running turn's own inputs when its driver says what it took (`acks`): its start, what folded into it in the order
   *  it was handed, how many were taken, and which were put back already (by their first record's seq). */
  turn: { start: QueueItem | undefined; folds: QueueItem[]; taken: number; back: Set<number>; stoppedByUser?: true } | undefined;
  /** What the running turn ran on, whatever its driver: its start and what folded into it (for the senders a restart cuts off). */
  ranStart: QueueItem | undefined;
  ranFolds: QueueItem[] = [];
  /** The calls the core closed as interrupted (`closedCalls`). */
  readonly closedCalls = new Set<string>();
  /** The driver events that start or end a subagent row, in order, with their times (§9.5 "Subagents"). */
  readonly subagentEvents: Replayed[] = [];
  readonly subagentIds = new Set<string>();

  apply(r: SessionRecord): void {
    // A late record (another lease's, or another computer's set aside) is history only: it never moves the status,
    // the line of inputs or a turn.
    this.copy ??= isCopiedRecord(r);
    if ((r as { late?: unknown }).late === true) {
      // The sender can still retry a message taken there. Remember its receipt without ever running it here.
      rememberSend(this, r);
      return;
    }
    this.closing = closingAfter(this.closing, r);
    switch (r.type) {
      case "input": {
        // An input put back in line: where the host put it, and never a second answer to its sender's id.
        if (r.requeues !== undefined) {
          this.turn?.back.add(r.requeues);
          // One already in line moves (the person's Stop sets another session's waiting message to wait for the next turn).
          const order = r.requeues;
          this.queue = this.queue.filter((q) => orderOf(q) !== order);
          this.pending = this.pending.filter((q) => orderOf(q) !== order);
          putBack(r.disposition === "note" ? this.pending : this.queue, { seq: r.seq, input: r.input, order });
          break;
        }
        rememberSend(this, r);
        switch (r.disposition) {
          case "turn":
          case "queued":
            enqueue(this.queue, { seq: r.seq, input: r.input }, false);
            break;
          case "interrupted":
            enqueue(this.queue, { seq: r.seq, input: r.input, ahead: true }, true);
            break;
          case "note":
            // While a turn ran, a note folded into it (or, for a driver that can't fold, was only recorded).
            if (!this.running || (r as { waits?: unknown }).waits === true) this.pending.push({ seq: r.seq, input: r.input });
            else {
              this.turn?.folds.push({ seq: r.seq, input: r.input });
              this.ranFolds.push({ seq: r.seq, input: r.input });
            }
            break;
          case "folded":
            this.turn?.folds.push({ seq: r.seq, input: r.input });
            if (this.running) this.ranFolds.push({ seq: r.seq, input: r.input });
            break;
        }
        break;
      }
      case "turn_started": {
        // By the seq it names: an input whose record was lost is no longer in line, and nothing else is taken for it.
        const inputSeq = (r as Partial<TurnStartedBody>).inputSeq;
        let start: QueueItem | undefined;
        if (typeof inputSeq !== "number") start = this.queue.shift();
        else {
          const at = this.queue.findIndex((q) => q.seq === inputSeq);
          if (at >= 0) start = this.queue.splice(at, 1)[0];
        }
        // The notes waiting for it were the first folds handed to it.
        this.turn = (r as Partial<TurnStartedBody>).acks === true ? { start, folds: [...this.pending], taken: 0, back: new Set() } : undefined;
        this.ranStart = start;
        this.ranFolds = [...this.pending];
        this.pending = [];
        this.running = true;
        this.runningSeq = r.seq;
        this.runningOrigin = (r as Partial<TurnStartedBody>).origin;
        this.runningOn = typeof (r as Partial<TurnStartedBody>).on === "string" ? (r as Partial<TurnStartedBody>).on : undefined;
        this.openCalls.clear();
        break;
      }
      case "turn_ended":
        this.running = false;
        this.openCalls.clear();
        this.turn = undefined;
        this.ranStart = undefined;
        this.ranFolds = [];
        break;
      case "status":
        if (!SessionViewSchema.shape.status.safeParse(r.status).success) break;
        this.status = r.status;
        // A status that carries no failure clears one (a turn that ended well after a failed one); an ended one keeps its own.
        if (r.failure !== undefined) this.failure = r.failure;
        else if (!isEnded(r.status) && r.status === "idle") this.failure = undefined;
        this.updatedAt = r.ts;
        if (isEnded(r.status)) {
          this.queue = [];
          this.pending = [];
        }
        break;
      case "driver":
        if (r.event.type === INPUTS_TAKEN_EVENT && this.running && this.turn !== undefined && typeof r.event["count"] === "number") {
          this.turn.taken = Math.max(this.turn.taken, r.event["count"]);
        }
        if (r.event.type === INPUTS_WITHDRAWN_EVENT || r.event.type === INPUTS_DROPPED_EVENT) {
          const gone = new Set(Array.isArray(r.event["orders"]) ? (r.event["orders"] as unknown[]).filter((n): n is number => typeof n === "number") : []);
          this.queue = this.queue.filter((q) => !gone.has(orderOf(q)));
          this.pending = this.pending.filter((q) => !gone.has(orderOf(q)));
          // Dropped from the running turn too (the person's Stop): a restart that finds it cut off doesn't put them back.
          if (r.event.type === INPUTS_DROPPED_EVENT) for (const order of gone) this.turn?.back.add(order);
          if (this.turn && r.event.type === INPUTS_DROPPED_EVENT && r.event["why"] === STOPPED_BEFORE_RUN_WHY) this.turn.stoppedByUser = true;
          if (Array.isArray(r.event["owed"])) {
            for (const e of r.event["owed"] as { [key: string]: unknown }[]) {
              const owed = typeof e === "object" && e !== null ? owedOf({ type: OWED_EVENT, ...e }) : undefined;
              if (owed !== undefined) this.owed.set(owed.input.deliveryId, owed);
            }
          }
        }
        if (r.event.type === OWED_EVENT) {
          const owed = owedOf(r.event);
          if (owed !== undefined) this.owed.set(owed.input.deliveryId, owed);
        }
        if (r.event.type === OWED_DONE_EVENT && typeof r.event["id"] === "string") this.owed.delete(r.event["id"]);
        trackQuestion(this.questions, r.event, { seq: r.seq, ts: r.ts });
        if (this.running) trackCall(this.openCalls, r.event);
        if (isInterruptedClose(r.event)) this.closedCalls.add(callIdOf(r.event)!);
        {
          const started = subagentOfEvent(r.event, r.ts);
          const end = started === undefined ? subagentEndOf(r.event) : undefined;
          if (started !== undefined) this.subagentIds.add(started.id);
          if (started !== undefined || sentAway(r.event) !== undefined || (end !== undefined && this.subagentIds.has(end.id))) {
            this.subagentEvents.push({ event: r.event, ts: r.ts });
            // The newest only: a long session's rows are at most `SUBAGENTS_MAX` anyway.
            if (this.subagentEvents.length > SUBAGENT_EVENTS_KEPT) this.subagentEvents.splice(0, this.subagentEvents.length - SUBAGENT_EVENTS_KEPT);
          }
        }
        break;
    }
  }

  /** The running turn's inputs its driver never said it took and that weren't put back yet, in order (`acks` turns only). */
  untaken(withStart: boolean): QueueItem[] {
    const t = this.turn;
    if (!this.running || t === undefined) return [];
    return [withStart ? t.start : undefined, ...t.folds].slice(t.taken).filter((i): i is QueueItem => i !== undefined && !t.back.has(orderOf(i)));
  }
}

/** The key of an open reply in a turn's open calls, and the most text kept for it (the driver ends a reply at 200,000). */
const REPLY_KEY = "reply:";
const REPLY_KEPT_MAX = 400_000;

/** The end of a reply a stop, a restart or a takeover left open: what was said of it. */
function openReplyEnd(key: string, said: string): { type: string; [key: string]: unknown } {
  return { type: "agent_text_end", reply: key.slice(REPLY_KEY.length), text: said };
}

/** Keeps a turn's tool calls that have no result yet (the runtime's `tool_call` and `tool_result` events). */
function trackCall(open: Map<string, string>, event: { type: string; [key: string]: unknown }): void {
  // An agent's reply said in pieces is open until its end, the text so far kept (at most `REPLY_KEPT_MAX`) so a stop or a crash
  // closes it with what was said (`#closeOpenCalls`).
  if (event.type === "agent_text" && typeof event["reply"] === "string" && event["reply"] !== "" && typeof event["text"] === "string") {
    const key = REPLY_KEY + event["reply"];
    const so = open.get(key) ?? "";
    if (so.length < REPLY_KEPT_MAX) open.set(key, so + event["text"]);
    return;
  }
  if (event.type === "agent_text_end" && typeof event["reply"] === "string") {
    open.delete(REPLY_KEY + event["reply"]);
    return;
  }
  const callId = callIdOf(event);
  if (callId === undefined) return;
  if (event.type === "tool_call" || event.type === "agent_tool_call") {
    // Keep the relationship through a stop, transfer or replay even when the
    // runtime never got to send this action's result.
    const parent = event["parentCallId"];
    open.set(callId, typeof parent === "string" && parent !== callId && parent.length <= 256 ? parent : "");
  }
  else if (event.type === "tool_result" || (event.type === "agent_tool_call_update" && (event["status"] === "completed" || event["status"] === "failed"))) open.delete(callId);
}

/** The tool call a driver event is about: a runtime's `tool_call` / `tool_result` (`callId`), or an ACP agent's
 *  `agent_tool_call` / `agent_tool_call_update` (`id`, lane K's driver records). */
function callIdOf(event: { type: string; [key: string]: unknown }): string | undefined {
  const key = event.type === "agent_tool_call" || event.type === "agent_tool_call_update" ? "id" : event.type === "tool_call" || event.type === "tool_result" ? "callId" : undefined;
  const id = key === undefined ? undefined : event[key];
  return typeof id === "string" && id !== "" ? id : undefined;
}

/** Whether a driver event is the core's own interrupted result for a call (a release's, a stop's, a restart's). */
function isInterruptedClose(event: { type: string; [key: string]: unknown }): boolean {
  return event.type === "tool_result" && event["interrupted"] === true;
}

/** The session graph's record of links between sessions, in the transcripts folder (a file, which the restore's scan of
 *  bots' folders passes over). */
export const SESSION_LINKS_FILE = "links.json";
/** How many of a log's first records `#titleFromFirst` reads for the session's first message. */
const FIRST_MESSAGE_SCAN = 200;
/** How many subagent events a replay keeps (the newest). */
const SUBAGENT_EVENTS_KEPT = 1_024;

/** A driver event and when it was recorded. */
interface Replayed {
  event: { type: string; [key: string]: unknown };
  ts: number;
}

/** The subagent row a driver event starts, or names again: an agent driver's `agent_subagent` (the backend's
 *  `subagents` quirk, agents/subagents.ts), keyed by the id of the call that started it. */
export function subagentOfEvent(event: { type: string; [key: string]: unknown }, at: number): { id: string; name: string; model?: string; state: "running"; startedAt: number } | undefined {
  if (event.type !== "agent_subagent") return undefined;
  const id = typeof event["id"] === "string" && event["id"] !== "" ? event["id"] : undefined;
  if (id === undefined) return undefined;
  const name = typeof event["name"] === "string" ? event["name"].slice(0, 200) : "";
  const model = typeof event["model"] === "string" && event["model"] !== "" ? event["model"].slice(0, 200) : undefined;
  return { id: id.slice(0, 128), name, ...(model === undefined ? {} : { model }), state: "running", startedAt: at };
}

/** Whether a call's end only sent its agent into the background: that agent's own end comes apart (`SUBAGENT_ENDED_EVENT`). */
const sentAway = (event: { type: string; [key: string]: unknown }): string | undefined => (event.type === "agent_tool_call_update" && event["background"] === true ? callIdOf(event)?.slice(0, 128) : undefined);

/** The end a driver event gives a subagent row: its call ended (or the core closed it). */
function subagentEndOf(event: { type: string; [key: string]: unknown }): { id: string; state: "done" | "failed" } | undefined {
  if (event.type === SUBAGENT_ENDED_EVENT && typeof event["id"] === "string") return { id: event["id"].slice(0, 128), state: event["failed"] === true ? "failed" : "done" };
  if (sentAway(event) !== undefined) return undefined;
  const id = callIdOf(event);
  if (id === undefined) return undefined;
  if (event.type === "agent_tool_call_update" && (event["status"] === "completed" || event["status"] === "failed")) {
    return { id: id.slice(0, 128), state: event["status"] === "completed" && event["refused"] !== true ? "done" : "failed" };
  }
  if (isInterruptedClose(event)) return { id: id.slice(0, 128), state: "failed" };
  return undefined;
}

/** A record as this computer keeps a copy of it: a grant renamed so it grants nothing here, marked late if so. */
function copied(r: SessionRecord, late: boolean, from: string): SessionRecord {
  let copy = structuredClone(r) as SessionRecord & { late?: true; copiedFrom?: string };
  if (copy.type === "driver" && copy.event.type === "session_grant") copy = { ...copy, event: { ...copy.event, type: COPIED_GRANT_EVENT_TYPE } };
  if (late) copy.late = true;
  // The record's first copy names where it came from; a copy of a copy keeps that (the usage counter skips both).
  copy.copiedFrom ??= from;
  return copy;
}

/** Only rekey session references. The person's words, the answer and tool data can themselves be the old id. */
function renamed(r: SessionRecord, id: string, as: string): SessionRecord {
  r.sessionId = as;
  if (r.type === "driver") {
    for (const key of ["sessionId", "threadId", "session"] as const) if (r.event[key] === id) r.event[key] = as;
  }
  return r;
}

const withMoved = (meta: SessionMeta, moved: Moved | undefined): Pick<SessionMeta, "moved"> => (moved === undefined ? {} : { moved: [...(meta.moved ?? []), moved].slice(-MOVES_KEPT) });

function refuseArchived(s: Hosted, person = false): void {
  if (s.meta.archived) throw new ContractError("closed", person ? "This session is archived. Restore it first." : archivedMessage(), { archived: true });
}

/** Why a session being handed over takes nothing here, with what the person can do. */
function handingRefusal(h: SessionHanding): ContractError {
  if (h.quiet === true) return awayError(h.to, { out: undefined, there: "this session is there" }); // (Out, it is here again: `SessionMoves.settle`.)
  return new ContractError("refused", h.copy === undefined
    ? `This session is being moved to ${h.to}. It goes on when ${h.to} has answered; you can make a copy here instead.`
    : `This session was moved to ${h.to}. Its copy here goes on.`);
}

/** Whether a record is a copy from another computer (`ingest`, `appendLate`): its usage is counted where it ran. */
export function isCopiedRecord(r: SessionRecord): boolean {
  return typeof (r as { copiedFrom?: unknown }).copiedFrom === "string";
}

/** Whether a held record is the one copied again: alike but for the late mark and the copy's source (a resend can
 *  carry another of either). A grant and its copy are the same record when their place (seq, time, epoch) and the
 *  grant's key are: the copy is renamed and says where it came from, and carries no card (lane H's sync compares them
 *  the same way, `sync/session-records.ts`). */
function sameRecord(held: SessionRecord, incoming: SessionRecord): boolean {
  const { late: _a, copiedFrom: _c, ...a } = held as SessionRecord & { late?: true; copiedFrom?: string };
  const { late: _b, copiedFrom: _d, ...b } = incoming as SessionRecord & { late?: true; copiedFrom?: string };
  const ga = isGrantRecord(a);
  const gb = isGrantRecord(b);
  if (ga || gb) {
    if (!ga || !gb) return false;
    const { event: ea, ...ra } = a as Extract<SessionRecord, { type: "driver" }>;
    const { event: eb, ...rb } = b as Extract<SessionRecord, { type: "driver" }>;
    const grant = (e: { [key: string]: unknown }) => {
      const { type: _t, from: _f, cardId: _card, ...rest } = e;
      return rest;
    };
    return Bun.deepEquals(ra, rb) && Bun.deepEquals(grant(ea), grant(eb));
  }
  return Bun.deepEquals(a, b);
}

/** A grant's record, as recorded here (`session_grant`) or copied (`session_grant_copied`). */
function isGrantRecord(r: Partial<SessionRecord>): boolean {
  return r.type === "driver" && (r.event?.type === "session_grant" || r.event?.type === COPIED_GRANT_EVENT_TYPE);
}

function metaOf(read: unknown): SessionMeta | "newer" | undefined {
  const v = read as Partial<SessionMeta> | undefined;
  if (typeof v?.meta === "number" && v.meta > SESSION_META_VERSION) return "newer";
  if (v?.meta !== SESSION_META_VERSION || typeof v.id !== "string" || typeof v.kind !== "string" || typeof v.computer !== "string" || typeof v.startedAt !== "number") return undefined;
  if (!Object.hasOwn(SESSION_ID_PREFIX, v.kind)) return "newer";
  const meta = v as SessionMeta;
  // How its calls pick their computer: a short plain string, kept as it is (a value a later release wrote stays); anything
  // else is dropped, which reads as by-folder (a view never carries what it can't parse).
  if (meta.shellMode !== undefined && (typeof meta.shellMode !== "string" || meta.shellMode.length === 0 || meta.shellMode.length > 32)) delete meta.shellMode;
  if (meta.attachedComputer !== undefined && (typeof meta.attachedComputer !== "string" || meta.attachedComputer.length === 0 || meta.attachedComputer.length > 200)) delete meta.attachedComputer;
  if (meta.level !== undefined && (typeof meta.level !== "string" || meta.level.length === 0 || meta.level.length > 32)) delete meta.level;
  // (One that can't be read plans no more: its level, read-only, holds.)
  if (meta.planning !== undefined && !SessionPlanning.safeParse(meta.planning).success) delete meta.planning;
  // (A mark that can't be read is a chat still: never more than its own folder.)
  if (meta.chat !== undefined && !SessionChat.safeParse(meta.chat).success) meta.chat = {};
  if (meta.workBranches !== undefined && !(Array.isArray(meta.workBranches) && meta.workBranches.length <= 50 && meta.workBranches.every((b) => typeof b === "string" && b.length > 0 && b.length <= 256))) delete meta.workBranches;
  if (meta.linkedPrs !== undefined && !(Array.isArray(meta.linkedPrs) && meta.linkedPrs.length <= 50 && meta.linkedPrs.every((u) => typeof u === "string" && u.length > 0 && u.length <= 500))) delete meta.linkedPrs;
  if (meta.commands !== undefined && !(Array.isArray(meta.commands) && meta.commands.length <= COMMANDS_MAX && meta.commands.every(isKeptCommand))) delete meta.commands;
  if (meta.watchedPrs !== undefined && !(Array.isArray(meta.watchedPrs) && meta.watchedPrs.length <= WATCHED_MAX && meta.watchedPrs.every(isWatched))) delete meta.watchedPrs;
  if (meta.watchedSessions !== undefined && !(Array.isArray(meta.watchedSessions) && meta.watchedSessions.length <= 50 && meta.watchedSessions.every((x) => typeof x === "string" && x.length > 0 && x.length <= 200))) delete meta.watchedSessions;
  if (meta.idleNotices !== undefined && !(Array.isArray(meta.idleNotices) && meta.idleNotices.length <= HEARD_MAX && meta.idleNotices.every(isIdleNotice))) delete meta.idleNotices;
  const short = (t: unknown): boolean => typeof t === "string" && t.length > 0 && t.length <= REFUSED_CHARS;
  if (meta.refusedSuggestions !== undefined && !(Array.isArray(meta.refusedSuggestions) && meta.refusedSuggestions.length <= REFUSED_MAX && meta.refusedSuggestions.every(short))) delete meta.refusedSuggestions;
  if (meta.suggestion !== undefined && !(short(meta.suggestion?.key) && short(meta.suggestion?.plugin))) delete meta.suggestion;
  if (meta.tasksClearedAt !== undefined && !Number.isFinite(meta.tasksClearedAt)) delete meta.tasksClearedAt;
  if (meta.attachedVisited !== undefined) {
    const visited = attachedVisitedList(meta.attachedVisited);
    if (visited.length === 0) delete meta.attachedVisited;
    else meta.attachedVisited = visited;
  }
  // A damaged or edited record never widens who may reach a bot: only plain bot ids are kept, at most `WROTE_BOTS_MAX`.
  if (meta.wroteBy !== undefined) {
    const ids = Array.isArray(meta.wroteBy) ? [...new Set(meta.wroteBy.filter((b): b is string => typeof b === "string" && b !== "" && b.length <= 200))].slice(0, WROTE_BOTS_MAX) : [];
    if (ids.length === 0) delete meta.wroteBy;
    else meta.wroteBy = ids;
  }
  if (meta.personWrote !== undefined && meta.personWrote !== true) delete meta.personWrote;
  return meta;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The names in a folder of sessions, and one's record, so a test can fail one. */
export const sessionsDisk = { names: (dir: string): string[] => readdirSync(dir), record: (path: string): string => readFileSync(path, "utf8") };
/** How long until the folders the drive couldn't list are looked at again. */
const LIST_AGAIN_MS = 30_000;
const UNREAD_AGAIN_MAX_MS = 10 * 60_000;

export class DurableSessionHost implements SessionHost {
  readonly #home: string;
  readonly #clock: Clock;
  readonly #approvals: DurableSessionHostOptions["approvals"];
  readonly #epoch: (() => number | undefined) | undefined;
  readonly #mayStart: ((view: SessionView) => boolean) | undefined;
  readonly #waits: DurableSessionHostOptions["waits"];
  readonly #tryNow: DurableSessionHostOptions["tryNow"];
  readonly #computer: string | undefined;
  readonly #others: (() => readonly string[]) | undefined;
  readonly #runsHere: ((view: SessionView) => boolean) | undefined;
  readonly #forward: DurableSessionHostOptions["forward"];
  readonly #forwardStop: DurableSessionHostOptions["forwardStop"];
  readonly #botLetGoOf: DurableSessionHostOptions["botLetGo"];
  readonly #forkReport: DurableSessionHostOptions["forkReport"];
  readonly #warn: (message: string) => void;
  readonly #log: (message: string) => void;
  readonly #sessions = new Map<string, Hosted>();
  // Reserve the filename, even if a future format no longer has an id field. Neither a
  // local reattach nor a copy from another environment may replace the files in its place.
  readonly #newer = new Set<string>();

  /** The sessions whose record or log couldn't be read (the drive refused it), by their files' name: their files are left as they are, and nothing takes
   *  their place. Read again every `LIST_AGAIN_MS`, then ever less often (`UNREAD_AGAIN_MAX_MS`): a long log is read whole each time. */
  readonly #unread = new Map<string, { at: string; file: string }>();
  #unreadWait = LIST_AGAIN_MS;
  /** When they are read again. */
  #unreadDue: number | undefined;
  /** What another environment said it keeps no longer while the copy here couldn't be read, by session: it goes once it can be. */
  readonly #withdrawnUnread = new Map<string, string>();
  /** Those the person deleted while they couldn't be read (`takeLeftDeleted`). */
  readonly #leftDeleted: { id: string; bot?: string; kind: SessionKind }[] = [];
  /** Of those, the ones whose record isn't removed yet: nothing opens in their place before. */
  readonly #clearing = new Set<string>();
  readonly #returned = new Listeners<SessionView[]>();

  /** The folders of sessions that couldn't be listed yet: which sessions are in them isn't known, so none is opened or copied into them before they are.
   *  Listed again when one is asked for, and every `LIST_AGAIN_MS`. */
  readonly #unlisted = new Set<string>();
  #listAgain: TimerHandle | undefined;

  /** Whether a session that isn't in the list may be here all the same: its record or log can't be read now, it needs a newer MOSS, or a folder it may lie in
   *  can't be listed. False for one that is in the list, and for one the person deleted. The one question before a missing session counts as gone
   *  (missing.ts). `of`: whose it would be, where that is known: then only that folder counts. */
  unsure(id: string, of?: { bot: string | undefined }): boolean {
    if (this.#sessions.has(id) || this.wholeList() || wasDeleted(this.#home, id)) return false;
    const stem = sessionFileStem(id);
    if (this.#unread.has(stem) || this.#newer.has(stem)) return true;
    if (of !== undefined) return this.#unlisted.has(sessionFolder(this.#home, of.bot));
    // (Which folder it lies in isn't known, but for a bot's own conversation.)
    if (id.startsWith("b_")) return this.#unlisted.has(join(transcriptsDir(this.#home), id.slice(2)));
    return this.#unlisted.size > 0;
  }

  /** Whether every session this environment has is in the list: none is unread now. */
  wholeList(): boolean { return this.#unlisted.size === 0 && this.#unread.size === 0 && this.#newer.size === 0; }

  /** Hears each time sessions that couldn't be read were looked at again and some are in the list now, or a folder could be listed. */
  onReturned(fn: (views: SessionView[]) => void): Unsubscribe { return this.#returned.add(fn); }

  /** Runs `then` once it is known whether `id` is here: now, unless it is unread. */
  whenRead(id: string, then: () => void): void {
    if (!this.unsure(id)) return then();
    const off = this.#returned.add(() => { if (!this.unsure(id)) { off(); then(); } });
  }

  /** `bot`: the session's, whose folder its files are in. */
  #checkFormat(id: string, bot: string | undefined): void {
    const folder = sessionFolder(this.#home, bot);
    if (!this.#sessions.has(id) && this.#unlisted.has(folder)) {
      this.#restoreUnread();
      if (this.#unlisted.has(folder)) throw new ContractError("conflict", `the folder of session ${id} can't be read now; its files are left as they are`);
    }
    if (this.#unread.has(sessionFileStem(id))) throw new ContractError("conflict", `session ${id} couldn't be read when this MOSS started; its files are left as they are`);
    if (this.#clearing.has(id)) throw new ContractError("conflict", `session ${id} was deleted, and its record is being removed`);
    if (this.#newer.has(sessionFileStem(id))) throw new ContractError("conflict", `session ${id} needs a newer MOSS`);
  }
  #projectEnds: Promise<void> = Promise.resolve();
  /** `close` ran: nothing owed is delivered after it. */
  #closed = false;
  readonly #watchers = new Listeners<SessionView>();
  readonly #leftPrivate: { id: string; bot?: string; kind: SessionKind }[] = [];
  readonly #taps = new Listeners<{ record: SessionRecord; view: SessionView }>();
  readonly #liveEvents = new Listeners<{ id: string; event: { type: string; [key: string]: unknown } }>();
  readonly #offApprovals: Unsubscribe | undefined;
  readonly #offIcons: Unsubscribe;
  /** The icons the person chose (`session.setIcon`): every view carries its session's, whatever the session's own log holds
   *  (only the computer running a session writes its log; any device may pick an icon, so it lives beside the settings). */
  readonly icons: SessionIcons;
  /** The person's projects (`projects/store.ts`): a project's name and pin on every view are its record's, whichever environment wrote them last. */
  readonly projects: ProjectStore;
  readonly #offProjects: Unsubscribe;
  /** How the sessions hang together (§9.5): who started each, what each waits on, its agent's subagents, the links. */
  readonly graph: EngineSessionGraph;
  /** What runs beside each session's conversation: its background commands and its agent's own agents. */
  readonly tasks: SessionTasks;
  readonly #work = new Map<string, SessionWork>();
  /** What each session's agent asked to have shown beside it (`setShows`), in memory alone. */
  readonly #shows = new Map<string, NonNullable<SessionView["shows"]>>();
  /** The terminal tabs its agent opened (`computers/agent-terminals.ts`), in memory alone. */
  readonly #terminals = new Map<string, NonNullable<SessionView["terminals"]>>();
  /** The engine's titles of code sessions, when a titler is given. */
  readonly titles: EngineSessionTitles | undefined;
  /** A session's reply-file checks, when wired (`sessions/reply-files.ts`). */
  readonly #replyFiles: DurableSessionHostOptions["replyFiles"];

  constructor(opts: DurableSessionHostOptions) {
    this.#home = opts.home;
    this.#clock = opts.clock;
    this.#approvals = opts.approvals;
    this.#epoch = opts.epoch;
    this.#mayStart = opts.mayStart;
    this.#waits = opts.waits;
    this.#tryNow = opts.tryNow;
    this.#computer = opts.computer;
    this.#others = opts.others;
    this.#runsHere = opts.runsHere;
    this.#forward = opts.forward;
    this.#forwardStop = opts.forwardStop;
    this.#botLetGoOf = opts.botLetGo;
    this.#forkReport = opts.forkReport;
    this.#warn = opts.warn ?? (() => {});
    this.#log = opts.log ?? (() => {});
    this.#replyFiles = opts.replyFiles;
    // Its record of links between sessions beside the transcripts, so a restart keeps it (§9.5).
    const linksFile = join(transcriptsDir(this.#home), SESSION_LINKS_FILE);
    this.graph = new EngineSessionGraph(() => this.#clock.now(), {
      load: () => (existsSync(linksFile) ? readJson(linksFile) : undefined),
      save: (kept) => writeJsonAtomic(linksFile, kept),
    });
    // A change of a session's graph fields (a child started or ended, a task, a subagent row) is a change of its view.
    this.graph.watch((c) => {
      const s = this.#sessions.get(c.session);
      if (s !== undefined) this.#emitView(s);
    });
    this.tasks = new SessionTasks(() => this.#clock.now());
    this.icons = opts.icons ?? new SessionIcons(sessionIconsPath(this.#home));
    // An icon set here or taken from another computer is a change of that session's view, when this host holds it.
    this.#offIcons = this.icons.watch((id) => {
      const s = this.#sessions.get(id);
      if (s !== undefined) this.#emitView(s);
    });
    this.projects = opts.projects ?? new ProjectStore(projectsPath(this.#home));
    this.#offProjects = this.projects.watch((id) => {
      // Finished or deleted on another environment: the sessions this one keeps go on by themselves from then on.
      const over = this.#projectOver(id);
      for (const s of this.#sessions.values()) if (s.meta.project?.id === id) { if (over && !s.copy && s.meta.id !== id) this.#detachMember(s); else this.#emitView(s); }
    });
    this.titles = opts.titles === undefined ? undefined : new EngineSessionTitles({ ...opts.titles, store: this.#titleStore(), warn: this.#warn });
    this.#restore();
    this.#offApprovals = opts.approvals?.watch?.(() => this.#recountCards());
    this.#recountCards();
  }

  // -----------------------------------------------------------------------------------------------
  // The contract
  // -----------------------------------------------------------------------------------------------

  /** Opens a new session, or reattaches a restored one (the same id, kind, bot and parent) with this driver. */
  open(spec: SessionSpec, driver: SessionDriver): SessionView {
    const id = spec.id ?? mintSessionId(spec.kind, { home: this.#home });
    this.#checkFormat(id, spec.bot);
    let existing = this.#sessions.get(id);
    if (!existing && existsSync(sessionLogPath(this.#home, spec.bot, id))) {
      // A log whose meta was lost or unreadable: it is this session's, so it is picked up, never written over.
      this.#warn(`session ${id}: its log had no readable meta; it is picked up again with a new one`);
      const meta: SessionMeta = { meta: SESSION_META_VERSION, id, kind: spec.kind, startedAt: this.#clock.now(), ...specPatchOf(spec) };
      if (spec.project) meta.project = { ...spec.project };
      if (spec.bot !== undefined) meta.bot = spec.bot;
      if (spec.parent !== undefined) meta.parent = spec.parent;
      meta.startedBy = spec.startedBy ?? derivedStarter(meta);
      if (meta.title !== undefined) meta.titleBy = "spawn";
      writeJsonAtomic(sessionMetaPath(this.#home, meta.bot, id), meta);
      this.#load(meta);
      existing = this.#sessions.get(id);
    }
    if (existing) {
      if (existing.driver) throw new ContractError("conflict", `session ${id} is already open`);
      if (isEnded(existing.view.status)) throw new ContractError("conflict", `session ${id} has ended`);
      if (existing.meta.kind !== spec.kind || existing.meta.bot !== spec.bot || existing.meta.parent !== spec.parent) {
        throw new ContractError("conflict", `session ${id} is another ${existing.meta.kind} session`);
      }
      existing.driver = driver;
      // A driver that can't fold takes no notes: what waited for one is dropped, recorded so, its senders told.
      if (!driver.canFold && driver.keepsNotes?.() !== true && existing.pending.length > 0) {
        const notes = existing.pending;
        existing.pending = [];
        this.#dropItems(existing, notes, UNFOLDED_NOTE_WHY);
      }
      const patch = specPatchOf(spec);
      if (existing.meta.titleBy === "user") delete patch.title;
      this.#patchMeta(existing, patch);
      this.#emitView(existing);
      this.#pump(existing);
      return this.#viewOf(existing);
    }
    const meta = this.#newMeta(spec, id);
    writeJsonAtomic(sessionMetaPath(this.#home, meta.bot, id), meta);
    return this.#openFresh(meta, driver);
  }

  async openMember(spec: SessionSpec, driver: SessionDriver, prepare: (meta: unknown) => Promise<void>): Promise<void> {
    const id = spec.id;
    if (!id || !spec.project || spec.project.id === id || spec.kind !== "coding" || spec.bot || this.#sessions.has(id)) {
      throw new ContractError("invalid", "Expected a new coding member.");
    }
    const meta = this.#newMeta(spec, id);
    await prepare(meta);
    if (this.#closed || this.#sessions.has(id)) throw new ContractError("conflict", "Session is no longer available.");
    this.#openFresh(meta, driver);
  }

  #newMeta(spec: SessionSpec, id: string): SessionMeta {
    this.#checkFormat(id, spec.bot);
    const now = this.#clock.now();
    const meta: SessionMeta = { meta: SESSION_META_VERSION, id, kind: spec.kind, startedAt: now, ...specPatchOf(spec) };
    if (spec.bot !== undefined) meta.bot = spec.bot;
    if (spec.parent !== undefined) meta.parent = spec.parent;
    if (spec.project) meta.project = { ...spec.project };
    // Who started it is the engine's, set once here: the opener's word, or what its kind, bot and parent say.
    meta.startedBy = spec.startedBy ?? derivedStarter(meta);
    if (spec.reports === true) meta.reports = true;
    // How its calls pick their computer is recorded here, at its first open, and only here: a later open of the same session
    // (a restart, a takeover) never changes it, so a session from before the field stays by-folder.
    if (spec.shellMode !== undefined) meta.shellMode = spec.shellMode;
    if (spec.attachedComputer !== undefined) meta.attachedComputer = spec.attachedComputer;
    // A coding session's own approval level is recorded here too, once; `update` is what changes it. A bot, its side threads and its agents have none.
    if (spec.level !== undefined && spec.kind === "coding") meta.level = spec.level;
    if (spec.chat !== undefined && spec.kind === "coding") meta.chat = { ...spec.chat };
    if (spec.branchOf !== undefined && spec.kind === "coding") meta.branchOf = spec.branchOf;
    if (spec.transcript !== undefined && spec.kind === "coding") meta.transcript = spec.transcript;
    // What a private chat starts is as private as it is.
    const by = spec.parent ?? (spec.startedBy?.kind === "session" ? spec.startedBy.session : undefined);
    if (spec.private === true || (by !== undefined && this.#sessions.get(by)?.meta.private === true)) meta.private = true;
    // A title it opens with is its starter's (a spawn's, a definition's: often a model's words): plain, one line, or none;
    // the engine never replaces it.
    if (meta.title !== undefined) {
      const plain = titleText(meta.title, 200);
      if (plain === "") delete meta.title;
      else {
        meta.title = plain;
        meta.titleBy = "spawn";
      }
    }
    return meta;
  }

  #openFresh(meta: SessionMeta, driver: SessionDriver): SessionView {
    const id = meta.id;
    const log = new SessionLogFile(sessionLogPath(this.#home, meta.bot, id), id, this.#warn);
    log.load();
    const s = this.#hosted(meta, log);
    s.driver = driver;
    this.#sessions.set(id, s);
    this.#graphAdd(s);
    try { this.#record(s, { type: "status", status: "ready" }); }
    catch (err) {
      // The opener owns its driver again. Leave no empty row for this process or the next one.
      delete s.driver;
      this.forget(id);
      if (log.length === 0) this.#removeFiles(meta);
      throw err;
    }
    this.#emitView(s);
    return this.#viewOf(s);
  }

  /** The ids of the sessions with no bot that the engine's records of scratch entries read (`mount/entry-records.ts`): EVERY session with a
   *  driver attached (a live Worker, so one a command can run in and a mount can be made for; at most `liveMax`, the newest by last
   *  activity if more), then the rest by LAST ACTIVITY (`updatedAt`, which a resumed or working session moves), the most recent
   *  filling up to `max` more. No views are built (a restored host holds every session ever made, tens of thousands of side threads). */
  botlessIds(max: number, liveMax = 2048): string[] {
    const live: { id: string; at: number }[] = [], rest: { id: string; at: number }[] = [];
    for (const s of this.#sessions.values()) {
      if (s.meta.bot !== undefined) continue;
      (s.driver === undefined ? rest : live).push({ id: s.meta.id, at: s.view.updatedAt });
    }
    if (live.length > liveMax) live.sort((a, b) => b.at - a.at).length = liveMax;
    if (rest.length > max) rest.sort((a, b) => b.at - a.at).length = max;
    return [...live, ...rest].map((x) => x.id);
  }

  /** A private chat is in it only when asked for (`private`): whoever lists sessions to show, search, copy or count them has none. */
  list(filter: { bot?: string; kind?: SessionKind; parent?: string; private?: true } = {}): SessionView[] {
    return [...this.#sessions.values()]
      .filter((s) => s.meta.arriving === undefined && (s.meta.private === undefined || filter.private === true) && (filter.bot === undefined || s.meta.bot === filter.bot) && (filter.kind === undefined || s.meta.kind === filter.kind) && (filter.parent === undefined || s.meta.parent === filter.parent))
      .map((s) => this.#viewOf(s));
  }

  /** The `AskUserQuestion`s this session has asked and not had answered, in the order they were asked, as the log holds them: what
   *  `needsYou.questions` counts. Empty for a session this host doesn't hold. */
  openQuestions(id: string): OpenQuestion[] {
    const s = this.#sessions.get(id);
    return s === undefined ? [] : structuredClone([...s.questions.values()]).sort((x, y) => x.seq - y.seq);
  }

  get(id: string): SessionView | undefined {
    const s = this.#sessions.get(id);
    return s ? this.#viewOf(s) : undefined;
  }

  /** The person's own label always wins. Only the displayed row takes the suggestion. */
  statusLabel(id: string, label: string | undefined): void {
    const s = this.#sessions.get(id);
    if (!s || s.statusLabel === label || (label && (s.meta.label || s.meta.archived || s.view.status !== "idle"))) return;
    if (label) s.statusLabel = label;
    else delete s.statusLabel;
    this.#emitView(s);
  }

  clearStatusLabels(): void {
    for (const s of this.#sessions.values()) if (!s.copy && s.statusLabel) this.statusLabel(s.meta.id, undefined);
  }

  viewForSync(view: SessionView): SessionView {
    const fields = this.#sessions.get(view.id)?.meta.copiedFields;
    return fields ? { ...copiedFields(fields), ...view } : view;
  }

  #inputQuestions = true;
  get inputQuestions(): boolean { return this.#inputQuestions; }

  /** A switch hides the reminders everywhere at once, without changing any waiting cards. */
  showInputQuestions(on: boolean): void {
    if (this.#inputQuestions === on) return;
    this.#inputQuestions = on;
    for (const s of this.#sessions.values()) if (s.meta.inputHint && !("closed" in s.meta.inputHint)) this.#emitView(s);
  }

  rememberInput(id: string, hint: InputHint): void {
    const s = this.#must(id);
    if (s.meta.kind !== "coding" || !newerHint(s, hint)) return;
    this.#writeMeta(s, { inputHint: hint });
    this.#emitView(s);
  }

  /** The record a user message with this `clientMessageId` became in this session, when this computer's host has it:
   *  a resend of it would return that `seq` and record nothing. `user.send` asks before staging a resend's pictures
   *  again (they would only be left over). Undefined for a session or an id this host doesn't know. */
  sentAs(id: string, clientMessageId: string): { seq: number } | undefined {
    const s = this.#sessions.get(id);
    if (s === undefined) return undefined;
    const log = this.#logOf(s);
    const seen = s.clientIds.get(clientMessageId);
    return seen === undefined || seen.seq >= log.told ? undefined : { seq: seen.seq };
  }

  /** The user's message. Also returns the record's `seq` (`session.send`'s result); a resend with a `clientMessageId`
   *  already seen returns the first one's disposition and seq, and records nothing. */
  async sendUser(id: string, { wait, answers, answersOn, ...input }: PersonsInput): Promise<{ disposition: Disposition; seq: number }> {
    // A message after a stop starts the agent's next turn in its saved conversation, the person's as another session's.
    const stopped = this.#sessions.get(id);
    if (stopped?.meta.handing !== undefined) throw handingRefusal(stopped.meta.handing);
    if (stopped !== undefined && (stopped.meta.archived || this.#resumable(stopped))) {
      // A resend the log already holds is answered by it, never by a second start.
      this.#logOf(stopped);
      const seen = stopped.clientIds.get(input.clientMessageId);
      if (seen) return this.#answered(stopped, seen);
      refuseArchived(stopped, true);
      await this.#resume(stopped);
      refuseArchived(stopped, true);
    }
    // A synced copy of a session another computer runs takes no message from the person: it would sit in the copy and never reach
    // the session. Said where it runs, so it is sent there; nothing is written.
    if (stopped !== undefined && this.#elsewhere(stopped)) {
      throw new ContractError("not_main", `Not delivered: ${stopped.meta.title ?? id} runs on ${stopped.meta.computer}; send it there.`);
    }
    const s = this.#live(id);
    if (s.asleep) throw new ContractError("bot_asleep", "can't reach the environment running this bot; the draft is kept");
    if (s.meta.kind === "side-thread") throw new ContractError("refused", "a side thread takes no messages from the user");
    const seen = s.clientIds.get(input.clientMessageId);
    if (seen) return this.#answered(s, seen);
    if (!this.#runHere(s)) throw new ContractError("not_main", `this environment doesn't run ${s.meta.bot ?? id}'s conversation now; the message goes to the environment that does`);
    // The stamp is held to this computer's clock plus or minus the window before it orders or records anything, so a
    // skewed or hostile one can't jump the queue or backdate the transcript (review N5).
    const full: UserInput = this.#withTalk(s, { from: "user", ...structuredClone(input), sentAt: clampSentAt(input.sentAt, this.#clock.now()) }, answers, answersOn);
    // The library keeps what the person attached; what a client says of it doesn't count.
    const attach = (full.images ?? full.files) === undefined ? undefined : this.#replyFiles?.(s.meta)?.attach;
    for (const ref of [...(full.images ?? []), ...(full.files ?? [])]) { delete ref.file; const file = attach?.(ref.path); if (file !== undefined) ref.file = file; }
    for (const ref of full.images ?? []) { delete ref.width; delete ref.height; Object.assign(ref, shownSize(ref.path)); }
    // A turn its agent doesn't have yet (the drive is still taking its start) is not cut off: what is said meanwhile waits behind it.
    if (s.running?.begun === true && s.meta.kind === "bot") {
      const during = s.running;
      const record = this.#record(s, { type: "input", input: full, disposition: "interrupted" });
      rememberClientId(s.clientIds, full.clientMessageId, { seq: record.seq, disposition: "interrupted" });
      enqueue(s.queue, { seq: record.seq, input: full, ahead: true }, true);
      await this.#kept(s);
      if (s.running !== during) {
        // That turn ended by itself meanwhile, and the message was next.
        this.#pump(s);
        this.#link(undefined, id, "message");
        return { disposition: "interrupted", seq: record.seq };
      }
      // A compaction the context forced finishes first (§6.3); the step is interrupted as it ends, or after
      // `COMPACTION_HOLD_MAX_MS` at most.
      if (s.turnCompaction) {
        if (!s.interruptAfterCompaction) {
          s.interruptAfterCompaction = true;
          const running = s.running;
          this.#clock.setTimeout(() => {
            if (s.running !== running || !s.interruptAfterCompaction) return;
            this.#warn(`session ${s.meta.id}: its driver's compaction didn't end within ${COMPACTION_HOLD_MAX_MS} ms; the user's message interrupts it`);
            s.interruptAfterCompaction = false;
            s.turnCompaction = false;
            void this.#interruptStep(s);
          }, COMPACTION_HOLD_MAX_MS);
        }
      } else await this.#interruptStep(s);
      this.#pump(s);
      this.#link(undefined, id, "message");
      return { disposition: "interrupted", seq: record.seq };
    }
    // The user's message drops a cache-timed compaction, which is tried again later (§6.3).
    if (s.compacting?.reason === "cache") s.compacting.abort.abort("the user's message");
    // To an agent that takes a message mid-turn (Codex's steering), it joins the running turn; never one the person just stopped: it is the next one's.
    if (wait !== true && s.running && s.running.stoppedByUser !== true && (s.meta.kind === "coding" || s.meta.kind === "agent") && s.driver?.steer !== undefined && s.driver.canSteer?.() === true) {
      const steered = this.#steer(s, s.driver, full);
      await this.#kept(s);
      this.#previewSent(s, full, steered.seq);
      this.#wrote(s, steered.seq);
      this.#link(undefined, id, "message");
      return steered;
    }
    const accepted = this.#accept(s, full);
    await this.#kept(s);
    this.#previewSent(s, full, accepted.seq);
    this.#wrote(s, accepted.seq);
    if (accepted.disposition === "queued") this.#emitView(s);
    this.#link(undefined, id, "message");
    return accepted;
  }

  /** Who writes in a coding session has seen it up to their words, on whichever device they wrote. */
  #wrote(s: Hosted, seq: number): void {
    if (this.#sessions.get(s.meta.id) !== s) return;
    if (s.meta.kind === "coding" || s.meta.kind === "agent") {
      // The message is already durable and may be running. A separate read marker cannot undo that send.
      try { this.setOwn(s.meta.id, { seen: seq }); }
      catch (err) { this.#warn(`session ${s.meta.id}: its read marker wasn't saved: ${errorText(err)}`); }
    }
    this.#notePersonWrote(s);
  }

  /** Remembers, in the meta of a session a bot started, that the person wrote into it, once: an ended session's records aren't read at a start. */
  #notePersonWrote(s: Hosted): void {
    if (s.meta.kind !== "agent" || s.meta.personWrote === true || s.clientIds.size === 0) return;
    const next: SessionMeta = { ...s.meta, personWrote: true };
    try {
      writeJsonAtomic(sessionMetaPath(this.#home, next.bot, next.id), next);
      s.meta = next;
    } catch (err) {
      // Its records say it still, while it runs; never the message's failure.
      this.#warn(`session ${s.meta.id}: that the person wrote into it wasn't written: ${errorText(err)}`);
    }
  }

  /** The person's own messages waiting for the session's next turn, in the order they go. */
  waitingMessages(id: string): { seq: number; text: string; images: number; files: number }[] {
    const s = this.#sessions.get(id);
    const told = s?.log?.told ?? Number.POSITIVE_INFINITY;
    return (s?.queue ?? []).flatMap((q) => (q.input.from === "user" && orderOf(q) < told ? [{ seq: orderOf(q), text: q.input.text, images: q.input.images?.length ?? 0, files: q.input.files?.length ?? 0 }] : []));
  }

  #waitingItem(s: Hosted, seq: number): QueueItem & { input: UserInput } {
    const item = s.queue.find((q) => orderOf(q) === seq && q.input.from === "user");
    if (item === undefined) throw new ContractError("not_found", "that message isn't waiting any more");
    return item as QueueItem & { input: UserInput };
  }

  /** The person takes back a message of theirs that still waits: it leaves the line and the conversation, and its words are theirs again. */
  async takeBack(id: string, seq: number): Promise<{ text: string }> {
    const s = this.#live(id);
    const item = this.#waitingItem(s, seq);
    // Recorded first: a restart never runs what the person was told is back.
    this.#record(s, { type: "driver", event: { type: INPUTS_DROPPED_EVENT, orders: [seq], why: TAKEN_BACK_WHY, takenBack: true, owed: [] } }, true);
    s.queue = s.queue.filter((q) => q !== item);
    this.#emitView(s);
    // Not kept: it waits on, and the person hears why.
    await this.#kept(s, () => enqueue(s.queue, item, item.ahead === true));
    return { text: item.input.text };
  }

  /** The person sends a waiting message of theirs now: into the running turn where its agent takes one, otherwise the running step stops
   *  and the next turn starts with it. */
  async sendWaiting(id: string, seq: number): Promise<void> {
    const s = this.#live(id);
    const item = this.#waitingItem(s, seq);
    if (!s.running) {
      await this.#tryNow?.(this.#viewOf(s));
      return this.#pump(s);
    }
    if (!s.running.stoppedByUser && s.meta.kind !== "bot" && s.driver?.steer !== undefined && s.driver.canSteer?.() === true) {
      // A restart must know that the agent may already have this message before we hand it over.
      this.#record(s, { type: "driver", event: { type: INPUTS_WITHDRAWN_EVENT, orders: [seq] } }, true);
      s.queue = s.queue.filter((q) => q !== item);
      this.#handOver(s, s.driver, item);
      this.#emitView(s);
      return this.#kept(s, () => enqueue(s.queue, item, item.ahead === true));
    }
    s.queue = s.queue.filter((q) => q !== item);
    s.queue.unshift({ ...item, ahead: true });
    await this.#interruptStep(s);
  }

  /** Try again: the latest turn of a bot's main conversation ended in an error, and the message that began it was the
   *  USER's (the turn's recorded origin, `originOf`: an unsigned relay is `peer`, a task notification, a routine, a plugin,
   *  a bot or an agent are not `user`; a relay the user's own device signed is). Sends the stored input again as a new
   *  message from `by`, text exactly as stored, its images as stored (`check` may refuse them: it sees the
   *  stored input before anything is recorded); a message that carried files is refused. Everything is read and the message accepted in this one synchronous
   *  step, so it is atomic with sends and turn starts: no turn runs, nothing waits, and no turn started or message was
   *  sent since the failed one. Once per failed turn: the new message's id is derived from that turn's end record, and a
   *  second call finds that message in the log. The caller chooses no id. */
  async resendFailedTurn(id: string, by: { device: string }, check?: (input: UserInput) => void): Promise<{ disposition: Disposition; seq: number }> {
    const s = this.#live(id);
    const refuse = (why: string): never => { throw new ContractError("refused", why); };
    const fromComposer = "send it again from the composer";
    if (s.meta.kind !== "bot" && s.meta.kind !== "coding") return refuse("only a bot's own conversation or a coding session is tried again");
    if (!this.#runHere(s)) return refuse(`this environment doesn't run ${s.meta.bot ?? id}'s conversation now; ${fromComposer}`);
    if (s.running || s.queue.length > 0) return refuse("a turn is running, or a message is waiting for one");
    const log = this.#logOf(s);
    const tail = log.read(Math.max(0, log.length - RESEND_SCAN_RECORDS), log.length);
    let end = -1;
    for (let i = tail.length - 1; i >= 0; i--) if (tail[i]!.type === "turn_ended") { end = i; break; }
    const ended = tail[end];
    if (ended === undefined || ended.type !== "turn_ended") return refuse("no turn has ended here yet");
    if (ended.end.reason !== "failed") return refuse("the last turn did not fail");
    const cid = `resend:${ended.seq}`;
    for (let i = end + 1; i < tail.length; i++) {
      const r = tail[i]!;
      if (r.type === "input" && r.input.from === "user" && r.input.clientMessageId === cid) return refuse("that turn was tried again already");
      if (r.type === "turn_started" || (r.type === "input" && r.disposition !== "note")) return refuse("something has happened since that turn failed");
    }
    let start = -1;
    for (let i = end - 1; i >= 0; i--) {
      if (tail[i]!.type === "turn_ended") return refuse("that turn's start is not in the log");
      if (tail[i]!.type === "turn_started") { start = i; break; }
    }
    const started = tail[start];
    if (started === undefined || started.type !== "turn_started") return refuse(`that turn is too long to read here; ${fromComposer}`);
    if (started.origin !== "user") return refuse("that turn was not begun by a message you sent");
    const inputSeq = (started as Partial<TurnStartedBody>).inputSeq;
    if (typeof inputSeq !== "number") return refuse(`the log doesn't say which message began that turn; ${fromComposer}`);
    const opener = log.read(inputSeq, inputSeq + 1)[0];
    if (opener === undefined || opener.seq !== inputSeq || opener.type !== "input" || opener.input.from !== "user" || originOf(opener.input) !== "user") {
      return refuse("that turn was not begun by a message you sent");
    }
    const stored = opener.input;
    if (stored.text.trim() === "") return refuse("that message has no words");
    // Files name folder-tree paths this step can't check the way the composer does: only words (and pictures, which the
    // caller's `check` holds to the composer's own rules) are sent again.
    if (stored.files !== undefined && stored.files.length > 0) return refuse(`that message had files; ${fromComposer}`);
    check?.(stored);
    return this.sendUser(id, {
      text: stored.text,
      device: by.device,
      sentAt: this.#clock.now(),
      clientMessageId: cid,
      ...(stored.images === undefined || stored.images.length === 0 ? {} : { images: structuredClone(stored.images) }),
    });
  }

  /** Another bot's, an agent's, a routine's or a plugin's message, a task notification, or a note. Also returns the
   *  record's `seq`. A `deliveryId` this session has recorded answers that record's disposition and seq and records
   *  nothing (asked before the session's end is: a retry of what landed before it ended gets its first answer). A synced
   *  copy of a session another computer runs is never written into: the input goes there (`forward`), or is refused
   *  `computer_offline`. */
  /** `opts.engine`: the engine's own delivery (an owed report or "not delivered" message, here or relayed from a paired
   *  computer's engine), whose id may carry `ENGINE_DELIVERY_PREFIX`; any other sender's may not. */
  async deliver(id: string, sent: DeliveredInput, opts: { engine?: boolean } = {}): Promise<Delivered> {
    const input = this.#begunAlone(sent), known = this.#sessions.get(id);
    if (!known) throw missing(this, id);
    // Never the user's: their messages come only through `sendUser` (review S2).
    if (!DELIVERED_FROM.has((input as { from?: unknown }).from as string)) {
      throw new ContractError("invalid", `deliver takes another session's, a routine's or a plugin's input, not "${String((input as { from?: unknown }).from).slice(0, 40)}"`);
    }
    const deliveryId = (input as { deliveryId?: unknown }).deliveryId;
    if (deliveryId !== undefined) {
      if (typeof deliveryId !== "string" || deliveryId.length === 0 || deliveryId.length > DELIVERY_ID_MAX) {
        throw new ContractError("invalid", `a delivery id is 1 to ${DELIVERY_ID_MAX} characters`);
      }
      if (deliveryId.startsWith(ENGINE_DELIVERY_PREFIX) && opts.engine !== true) throw new ContractError("invalid", `a delivery id starting "${ENGINE_DELIVERY_PREFIX}" is the engine's own`);
      this.#logOf(known);
      const seen = seenDelivery(known.deliveryIds, deliveryId);
      if (seen !== undefined) return this.#answered(known, seen);
    }
    if (known.meta.handing !== undefined) throw handingRefusal(known.meta.handing);
    // A child keeps its own report owed. Completions coming directly from a driver or
    // another environment have no such local sender, so keep them on the receiving log.
    if (known.meta.archived && !known.copy && !this.#elsewhere(known) &&
        (input.from === "task" || input.from === "notice" || input.from === "task-notification")) {
      const key = input.deliveryId ?? `${ENGINE_DELIVERY_PREFIX}held:${this.#logOf(known).length}`;
      if (!known.owed.has(key)) {
        const held = { ...structuredClone(input), deliveryId: key };
        this.#record(known, { type: "driver", event: { type: OWED_EVENT, to: id, input: held } }, true);
        known.owed.set(key, { to: id, input: held });
        if (isEnded(known.view.status)) this.#markEnded(known);
      }
      await this.#kept(known);
      return { disposition: "queued", seq: 0 };
    }
    refuseArchived(known);
    // A message after a stop starts the agent's next turn in its saved conversation (the stop means "stop now", not "ended for good").
    if (this.#resumable(known)) {
      await this.#resume(known);
      refuseArchived(known);
      // The resume may have taken a while: a delivery with this id that landed meanwhile is answered by its record, never recorded again.
      if (typeof deliveryId === "string") {
        const seen = seenDelivery(known.deliveryIds, deliveryId);
        if (seen !== undefined) return this.#answered(known, seen);
      }
    }
    // A stopped synced copy of a session another computer keeps is that computer's to answer (resume it, or refuse with its reason).
    const s = known.view.status === "stopped" && this.#elsewhere(known) ? known : this.#live(id);
    // Sent on as it was sent (no id inside the input, which the link's own form doesn't carry); the id rides beside it.
    const sendOn = () => {
      const { deliveryId: _id, ...bare } = structuredClone(input) as DeliveredInput & { deliveryId?: string };
      return this.#forward!(this.#viewOf(s), bare as DeliveredInput, typeof deliveryId === "string" ? { deliveryId, ...(opts.engine === true ? { engine: true } : {}) } : {});
    };
    if (this.#elsewhere(s)) {
      if (!this.#forward) throw new ContractError("computer_offline", `can't reach ${s.meta.computer}, which runs this session`);
      return sendOn();
    }
    if (!this.#runHere(s)) {
      if (!this.#forward) throw new ContractError("bot_asleep", `can't reach the environment running ${s.meta.bot ?? id}'s conversation`);
      return sendOn();
    }
    const copy = structuredClone(input);
    // A routine's report (`notify`) is accepted like any other message: it starts the bot's turn, or folds into the running one. One without the flag (an
    // environment whose MOSS is older posts it, where its bot could not write it up) waits for a turn.
    const posts = copy.from === "note" || (copy.from === "routine" && s.meta.kind === "bot" && copy.notify !== true);
    const accepted = posts ? this.#post(s, copy) : this.#accept(s, copy);
    if (deliveryId !== undefined) rememberDeliveryId(s.deliveryIds, deliveryId, accepted);
    await this.#kept(s);
    if (posts) return accepted;
    // A bot's own conversation or side thread has written to this session: remembered, from the sender's own record here (never
    // from the input's words), so the session may answer that bot.
    if (copy.from === "session" || copy.from === "bot") this.#noteBotWrote(s, copy.session);
    // A message from one session to another crossed (§9.5): the link, with no words, once it is recorded here.
    switch (copy.from) {
      case "bot":
        this.#link(copy.session, id, this.#deliveryKind(copy.session, id));
        break;
      case "session":
        this.#link(copy.session, id, this.#deliveryKind(copy.session, id));
        break;
      case "agent":
        this.#link(copy.agent, id, "message");
        break;
      case "task-notification":
        this.#link(copy.agent, id, "report");
        break;
    }
    return accepted;
  }

  /** Remembers, in `s`'s meta, the bot whose own conversation or side thread `sender` is (a session this host holds), once. */
  #noteBotWrote(s: Hosted, sender: string): void {
    const from = this.#sessions.get(sender)?.meta;
    if (from?.bot === undefined || (from.kind !== "bot" && from.kind !== "side-thread")) return;
    const have = s.meta.wroteBy ?? [];
    if (have.includes(from.bot) || have.length >= WROTE_BOTS_MAX) return;
    const next: SessionMeta = { ...s.meta, wroteBy: [...have, from.bot] };
    try {
      writeJsonAtomic(sessionMetaPath(this.#home, next.bot, next.id), next);
      s.meta = next;
    } catch (err) {
      // Not kept: the reply stays closed until the bot writes again; never the delivery's failure.
      this.#warn(`session ${s.meta.id}: the record of a bot's message to it wasn't written: ${errorText(err)}`);
    }
  }

  /** The bots whose conversation or side thread has delivered a message to the session (see `SessionMeta.wroteBy`). */
  botsThatWrote(id: string): readonly string[] {
    return [...(this.#sessions.get(id)?.meta.wroteBy ?? [])];
  }

  /** Whether the session's turn goes back to its bot alone (`bots/unasked.ts`). */
  unasked(id: string): boolean { return unaskedTurn(this, id, sentOffNow(id)); }
  /** Whether it goes back to a message from outside (the same), and whether it may spend nothing of the person's. */
  fromOutside(id: string): boolean { return goesBackOutside(this, id, sentOffNow(id)); }
  spendsNothing(id: string): boolean { return spendsNothing(this, id, sentOffNow(id)); }

  /** A message of a session that runs here leaves with who began the turn it comes from (`bots/unasked.ts`). One that came over a link has it from there. */
  #begunAlone(input: DeliveredInput): DeliveredInput {
    const from = input.from === "bot" || input.from === "session" ? input.session : input.from === "agent" || input.from === "task-notification" ? input.agent : undefined;
    const sender = from === undefined ? undefined : this.#sessions.get(from);
    if (sender === undefined || this.#elsewhere(sender)) return input;
    const { unasked: _u, outside: _o, ...rest } = input as DeliveredInput & { unasked?: true; outside?: true };
    return { ...rest, ...(goesBackToABot(this, from!, sentOffNow(from!)) ? { unasked: true } : {}), ...(goesBackOutside(this, from!, sentOffNow(from!)) ? { outside: true } : {}) } as DeliveredInput;
  }

  /** Whether the person has written into the session themselves (their window, phone or command line), ever: no message of a bot, another session, a
   *  plugin or a routine is one. It holds after a restart and wherever the session goes. A session a bot started begins sessions and asks the person
   *  from then on (`agents/manager.ts`). */
  personWrote(id: string): boolean {
    const s = this.#sessions.get(id);
    return s !== undefined && (s.meta.personWrote === true || s.clientIds.size > 0);
  }

  /** The environments an attached session has been attached to, as its record keeps them (`SessionMeta.attachedVisited`). */
  attachedVisited(id: string): readonly string[] {
    return [...(this.#sessions.get(id)?.meta.attachedVisited ?? [])];
  }

  /** Records them (the session's attach state, beside `attachedComputer`); the view doesn't change. A session not known records nothing. */
  setAttachedVisited(id: string, visited: readonly string[]): void {
    const s = this.#sessions.get(id);
    if (s === undefined) return;
    const list = attachedVisitedList(visited);
    const was = s.meta.attachedVisited ?? [];
    if (list.length === was.length && list.every((v, i) => was[i] === v)) return;
    const next: SessionMeta = { ...s.meta };
    if (list.length === 0) delete next.attachedVisited;
    else next.attachedVisited = list;
    writeJsonAtomic(sessionMetaPath(this.#home, next.bot, next.id), next);
    s.meta = next;
  }

  /** The link of a delivery that was recorded here; one this host can't name (an end it doesn't know, a session to
   *  itself) is no link, never the delivery's failure. */
  #link(from: string | undefined, to: string, kind: SessionLinkKind): void {
    if (from === to || !this.graph.has(to) || (from !== undefined && !this.graph.has(from))) return;
    try {
      this.graph.link(from, to, kind);
    } catch (err) {
      this.#warn(`session ${to}: its link from ${from ?? "the person"} wasn't sent: ${errorText(err)}`);
    }
  }

  #deliveryKind(from: string, to: string): SessionLinkKind {
    return this.graph.has(to) ? this.graph.deliveryKind(from, to) : "message";
  }

  /** One of the session's background tasks that will wake it began (a backend's task frames, §9.5 "Waiting"); `info`: what it
   *  runs and how to stop it, for the session's list of tasks. */
  taskStarted(id: string, task: string, info?: TaskInfo): void {
    // An agent run here for another computer has no session of its own here: its tasks are kept for that computer to ask about.
    this.tasks.started(id, task, info);
    const s = this.#sessions.get(id);
    if (s !== undefined && info?.kind === "agent") this.#keepSentOff(s, task, info.of ?? info.call?.slice(0, 128));
    if (s?.meta.kind === "coding" && info?.kind === "command" && info.connector !== true && info.far !== true) this.#keepCommand(s, task, info);
    if (this.tasks.ofMany(id, task)) return this.#manyMoved(id);
    if (this.graph.has(id)) this.graph.taskStarted(id, task);
  }

  #keepCommand(s: Hosted, task: string, info: TaskInfo): void {
    const id = task.slice(0, 256), title = info.title.split(/[\r\n]/, 1)[0]?.trim().slice(0, 300);
    if (!title) return;
    const others = (s.meta.commands ?? []).filter((c) => c.id !== id);
    this.#keepCommands(s, [...others, { id, title, ...(info.engine === true ? { engine: true as const } : {}) }].slice(-COMMANDS_MAX));
  }

  #keepCommands(s: Hosted, commands: KeptCommand[]): void {
    const { commands: _were, ...meta } = s.meta;
    try {
      this.#keepMeta(s, commands.length === 0 ? meta : { ...meta, commands });
    } catch (err) {
      this.#warn(`session ${s.meta.id}: its background commands weren't kept: ${errorText(err)}`);
    }
  }

  /** Says stopped what ran in the background and no longer does: everything at the engine's start, else what went with the agent's runtime. */
  #cutCommands(s: Hosted, engineStarted: boolean): void {
    const commands = s.meta.commands;
    const cut = commands?.filter((c) => c.cut !== true && (engineStarted || c.engine !== true)) ?? [];
    if (commands === undefined || cut.length === 0) return;
    // One whose line couldn't be written is kept as running, and said at the next look.
    const said = cut.filter((c) => this.#tryRecord(s, { type: "driver", event: { type: "bg_task_exited", taskId: c.id, title: c.title, exitCode: null, failed: false, killed: true } }, true));
    if (said.length > 0) this.#keepCommands(s, commands.map((c) => (said.includes(c) ? { ...c, cut: true as const } : c)));
  }

  /** `TurnControl.takeStopped` for the running turn of `id`: for an agent that starts its runtime again inside the turn. */
  takeCut(id: string): string | undefined {
    const s = this.#sessions.get(id);
    return s?.running === undefined ? undefined : this.#takeCut(s, s.running);
  }

  /** What was cut off and this turn hasn't been given yet, as the line its agent reads. */
  #takeCut(s: Hosted, running: Running): string | undefined {
    const told = running.toldCut ?? [];
    const cut = s.running === running ? (s.meta.commands?.filter((c) => c.cut === true && !told.includes(c.id)) ?? []) : [];
    if (cut.length === 0) return undefined;
    running.toldCut = [...told, ...cut.map((c) => c.id)];
    return cutCommandsNote(cut);
  }

  /** A boundary inside a turn is the runtime's own. For a host request the outcome below owns the single ending. */
  compacted(id: string, preTokens?: number): void {
    const s = this.#sessions.get(id);
    if (s?.meta.kind !== "coding") return;
    const measured = preTokens !== undefined && Number.isSafeInteger(preTokens) && preTokens > 0;
    if (s.compacting !== undefined) {
      if (measured) s.compacting.preTokens = preTokens;
    } else if (s.running !== undefined) {
      this.#tryRecord(s, { type: "driver", event: { type: "compaction", phase: "ended", reason: "full", outcome: "compacted", ...(measured ? { preTokens } : {}) } }, true);
    }
  }

  /** Retry timing is live only. Keep the interruption in Code without saving any provider text. */
  retrying(id: string, retry: { attempt: number; maxRetries: number; retryDelayMs: number; status: number | null; message: string }): void {
    const s = this.#sessions.get(id);
    if (s?.running === undefined) return;
    if (s.meta.kind === "coding" && retry.status === null && !s.running.connectionLost) {
      s.running.connectionLost = true;
      this.#tryRecord(s, { type: "driver", event: { type: "continuity_warning", warning: "connection_problem", text: "The provider did not respond. MOSS tried the request again." } }, true);
    }
    this.#emitLive(s, { type: "provider_retry", threadId: "main", ...retry });
  }

  /** The price of a call is asked for before its card, which can take a moment: said live beside the call, never kept. */
  pricing(id: string, callId: string, on: boolean): void {
    const s = this.#sessions.get(id);
    if (s?.running !== undefined) this.#emitLive(s, { type: "tool_pricing", threadId: "main", callId, on });
  }

  /** The model MOSS runs itself is being loaded for a session's turn (`local-model/loading.ts`), or it is there: live only, nothing is recorded. */
  modelLoads(is: (id: string) => boolean, on: boolean): void {
    for (const [id, s] of this.#sessions) if (s.running !== undefined && is(id)) this.#emitLive(s, { type: MODEL_LOADS_EVENT, threadId: "main", on });
  }

  /** The runtime's own warning, in a coding session's conversation. */
  warned(id: string, text: string): void {
    const s = this.#sessions.get(id);
    if (s?.meta.kind !== "coding" || !(s.warnings ??= new RuntimeWarnings()).says(text)) return;
    this.#tryRecord(s, { type: "driver", event: { type: "continuity_warning", warning: RUNTIME_NOTICE, text } }, true);
  }

  taskEnded(id: string, task: string, failed = false, killed = false): void {
    // Both a final update and a notification can arrive. Only a task that was running in the background gets a line.
    const s = this.#sessions.get(id);
    if (s?.meta.kind === "coding" && this.graph.has(id)) {
      const active = this.tasks.list(id).find((t) => t.id === task && t.endedAt === undefined);
      const title = active?.title.split(/[\r\n]/, 1)[0]?.trim().slice(0, 300);
      if (active && !active.of && task && title) {
        this.#tryRecord(s, { type: "driver", event: {
          type: "bg_task_exited", taskId: task.slice(0, 256), title, exitCode: null, failed, killed,
        } }, true);
      }
    }
    this.#agentEnded(id, task, failed);
    this.tasks.ended(id, task, failed);
    if (s?.meta.commands?.some((c) => c.id === task.slice(0, 256) && c.cut !== true) === true) this.#keepCommands(s, s.meta.commands.filter((c) => c.id !== task.slice(0, 256)));
    if (this.tasks.ofMany(id, task)) return this.#manyMoved(id);
    if (this.graph.has(id)) this.graph.taskEnded(id, task);
  }

  /** One of many agents began or ended: the count its session's view shows. */
  #manyMoved(id: string): void {
    const s = this.#sessions.get(id);
    if (s !== undefined && this.graph.has(id)) this.#emitView(s);
  }

  /** The task was an agent in the background: its row ends with it. */
  #agentEnded(id: string, task: string, failed: boolean): void {
    const call = this.tasks.list(id).find((t) => t.id === task && t.endedAt === undefined)?.call;
    const s = this.#sessions.get(id);
    if (call !== undefined && s !== undefined && this.graph.has(id)) this.#subagentGone(s, call.slice(0, 128), failed);
  }

  #subagentGone(s: Hosted, id: string, failed: boolean): void {
    const event = { type: SUBAGENT_ENDED_EVENT, id, ...(failed ? { failed: true } : {}) };
    this.#tryRecord(s, { type: "driver", event });
    this.#trackSubagent(s, event, this.#clock.now());
  }

  /** The session waits for the person to stop using this app (`locked`: to unlock this environment), or no longer. */
  waitsForApp(id: string, app: string | undefined, locked = false): void {
    if (this.graph.has(id)) this.graph.waitsForApp(id, app, locked);
  }

  /** The session's agent went away with its tasks (its process ended): none of them will wake it. */
  tasksGone(id: string): void {
    const s = this.#sessions.get(id);
    s?.warnings?.over();
    // (An ordinary engine stop closes the agents before the host, so theirs are said right then; what only the host's own closing lets go
    // is left to the next start, which says it.)
    if (s !== undefined && !this.#closed) this.#cutCommands(s, false);
    for (const t of this.tasks.list(id)) if (t.endedAt === undefined) this.#agentEnded(id, t.id, true);
    const on = this.tasks.gone(id);
    if (!this.graph.has(id)) return;
    this.graph.tasksGone(id);
    for (const task of on) this.graph.taskStarted(id, task);
  }

  /** What the session's folder says of its work, for its view: read here for a session that runs here (work/feed.ts), told by
   *  the computer that runs it for a copy. Never on disk: it is read again. */
  setWork(id: string, work: SessionWork | undefined): void {
    const s = this.#sessions.get(id);
    const text = work === undefined ? undefined : JSON.stringify(work);
    if (s === undefined || JSON.stringify(this.#work.get(id)) === text) return;
    if (work === undefined) this.#work.delete(id);
    else this.#work.set(id, structuredClone(work));
    this.#emitView(s);
  }

  workBranches(id: string): readonly string[] {
    return this.#sessions.get(id)?.meta.workBranches ?? [];
  }

  setWorkBranches(id: string, branches: readonly string[]): void {
    const s = this.#sessions.get(id);
    if (s === undefined) return;
    this.#keepMeta(s, { ...s.meta, workBranches: branches.map((b) => b.slice(0, 256)) });
  }

  linkedPrs(id: string): readonly string[] {
    return this.#sessions.get(id)?.meta.linkedPrs ?? [];
  }

  setLinkedPrs(id: string, urls: readonly string[]): void {
    const s = this.#sessions.get(id);
    if (s === undefined) return;
    const { linkedPrs: _were, ...meta } = s.meta;
    this.#keepMeta(s, { ...meta, ...(urls.length === 0 ? {} : { linkedPrs: [...urls] }) });
    this.#emitView(s);
  }

  watchedPrs(id: string): readonly WatchedPr[] {
    return this.#sessions.get(id)?.meta.watchedPrs ?? [];
  }

  watchedSessions(id: string): readonly string[] {
    return this.#sessions.get(id)?.meta.watchedSessions ?? [];
  }

  /** Those of them it asked for with `SendMessage`. */
  idleNotices(id: string): readonly IdleNotice[] {
    const { watchedSessions: ids = [], idleNotices: notices = [] } = this.#sessions.get(id)?.meta ?? {};
    // (An older MOSS that had the session told it of one and took only its id away.)
    return notices.filter((n) => ids.includes(n.session));
  }

  setWatchedSessions(id: string, sessions: readonly string[], notices: readonly IdleNotice[] = this.idleNotices(id)): void {
    const s = this.#sessions.get(id);
    if (s === undefined) return;
    const { watchedSessions: _were, idleNotices: _asked, ...meta } = s.meta, asked = notices.filter((n) => sessions.includes(n.session));
    this.#keepMeta(s, { ...meta, ...(sessions.length === 0 ? {} : { watchedSessions: [...sessions] }), ...(asked.length === 0 ? {} : { idleNotices: asked.map((n) => ({ ...n, depth: 0 })) }) });
  }

  /** How the session's last turn ended, as the end of its log here says; undefined where that says nothing of it. */
  lastEnd(id: string): TurnEnd | undefined {
    const s = this.#sessions.get(id);
    if (s === undefined) return undefined;
    const log = this.#logOf(s), last = log.read(Math.max(0, log.length - 200), log.length).findLast((r) => r.type === "turn_ended");
    return last?.type === "turn_ended" ? last.end : undefined;
  }

  /** Whether what comes of a session's work is told to `by` as its report, without being asked: of the turn it runs now, or, with the `disposition` a
   *  message of `by`'s got there, of the turn that took it. A turn the person began in a session `by` started is between the two of them. */
  reportsTo(id: string, by: string, disposition?: Disposition): boolean {
    const s = this.#sessions.get(id);
    if (s === undefined || !reports(s.meta) || this.#reportsAt(s.meta) !== by) return false;
    if (disposition !== undefined && disposition !== "folded") return true;
    // (What a turn on another environment began with isn't known here. Between two turns, only the person's own word would begin one of theirs.)
    return this.#elsewhere(s) ? s.meta.kind !== "coding" : s.running === undefined || reportsTurns(s.meta, s.running.origin);
  }

  /** The session a report of this one's is for. */
  #reportsAt(meta: SessionMeta): string {
    const bot = meta.bot ?? (meta.parent === undefined ? undefined : this.#sessions.get(meta.parent)?.meta.bot);
    return meta.project?.id ?? meta.parent ?? (bot !== undefined ? mainSessionIdFor(bot) : meta.startedBy?.kind === "session" ? meta.startedBy.session : "");
  }

  setWatchedPrs(id: string, prs: readonly WatchedPr[]): void {
    const s = this.#sessions.get(id);
    if (s === undefined) return;
    const { watchedPrs: _were, ...meta } = s.meta;
    this.#keepMeta(s, { ...meta, ...(prs.length === 0 ? {} : { watchedPrs: [...prs] }) });
  }

  refusedSuggestions(id: string): readonly string[] {
    return this.#sessions.get(id)?.meta.refusedSuggestions ?? [];
  }

  refuseSuggestion(id: string, key: string): void {
    const s = this.#sessions.get(id);
    if (s === undefined || key.length > REFUSED_CHARS) return;
    this.#keepMeta(s, { ...s.meta, refusedSuggestions: [...(s.meta.refusedSuggestions ?? []).filter((k) => k !== key), key].slice(-REFUSED_MAX) });
  }

  suggestion(id: string): Suggestion | undefined {
    return this.#sessions.get(id)?.meta.suggestion;
  }

  setSuggestion(id: string, suggestion: Suggestion | undefined): void {
    const s = this.#sessions.get(id);
    if (s === undefined) return;
    const { suggestion: _was, ...meta } = s.meta;
    this.#keepMeta(s, { ...meta, ...(suggestion === undefined ? {} : { suggestion }) });
  }

  /** The sessions whose proposal this plugin is. */
  suggestedBy(plugin: string): string[] {
    return [...this.#sessions.values()].flatMap((s) => (s.meta.suggestion?.plugin === plugin ? [s.meta.id] : []));
  }

  tasksClearedAt(id: string): number {
    return this.#sessions.get(id)?.meta.tasksClearedAt ?? 0;
  }

  /** The person cleared the session's finished tasks: those of its own go, and the ended sessions it started aren't listed. */
  clearTasks(id: string): void {
    this.tasks.clear(id);
    const s = this.#sessions.get(id);
    if (s === undefined) return;
    this.#keepMeta(s, { ...s.meta, tasksClearedAt: this.#clock.now() });
    this.#emitView(s);
  }

  #keepMeta(s: Hosted, next: SessionMeta): void {
    writeJsonAtomic(sessionMetaPath(this.#home, next.bot, next.id), next);
    s.meta = next;
  }

  /** Interrupts the session's current step. `by: "user"`: the person's Stop (`session.interrupt`), which nothing they sent
   *  undoes: their messages still waiting in line are taken out of it, and the stopped turn's start and untaken folds that
   *  were theirs are not put back (`#ended`); each is recorded not run (`STOPPED_BEFORE_RUN_WHY`), so a restart doesn't run
   *  it either. Another session's messages, waiting or of the stopped turn, wait for the next turn instead of starting one.
   *  Without it (the lease going, the person's new message) a cut-off turn's inputs go back in line as before. */
  async interrupt(id: string, o: { by?: "user" } = {}): Promise<void> {
    const s = this.#live(id);
    const stopping = s.running !== undefined || s.compacting !== undefined;
    // The user's interrupt stops any compaction between turns, forced ones too (their message alone doesn't).
    this.#cancelDeferred(s);
    s.compacting?.abort.abort("interrupted");
    if (o.by === "user" && stopping) this.#holdLine(s);
    if (s.running) {
      if (o.by === "user") s.running.stoppedByUser = true;
      await this.#interruptStep(s);
    }
    await this.settled(id);
  }

  /** The person's Stop on what waits in line: their own messages come out of it, recorded not run; another session's wait
   *  for the next turn (recorded put back as notes, so a restart agrees) where the driver takes what waits as folds. One that
   *  can't fold (an ACP agent) never takes them: there they stay in line and run as their own turns, as before the Stop. */
  #holdLine(s: Hosted): void {
    const mine = s.queue.filter((i) => i.input.from === "user");
    if (mine.length === 0 && s.driver?.canFold !== true) return;
    const others = s.queue.filter((i) => i.input.from !== "user");
    const wait = s.driver?.canFold === true;
    s.queue = wait ? [] : others;
    // Even an empty line needs the Stop on disk when the running turn can put its inputs back.
    // The driver can still acknowledge them until it ends, so don't mark those inputs as dropped yet.
    if (mine.length === 0 && s.running?.acks && startGoesBack(s.meta.kind)) {
      this.#tryRecord(s, { type: "driver", event: { type: INPUTS_DROPPED_EVENT, orders: [], why: STOPPED_BEFORE_RUN_WHY, owed: [] } }, true);
    } else this.#dropItems(s, mine, STOPPED_BEFORE_RUN_WHY);
    if (wait) this.#putBack(s, others, { wait: true });
  }

  /** `TaskStop`, or the session ending. A synced copy of a session another computer runs is stopped there
   *  (`forwardStop`), never in the copy; without a way there, refused `computer_offline`. */
  async stop(id: string, reason = "stopped"): Promise<void> {
    const s = this.#sessions.get(id);
    if (!s || isEnded(s.view.status) || s.stopping) return;
    if (this.#elsewhere(s)) {
      if (!this.#forwardStop) throw new ContractError("computer_offline", `can't reach ${s.meta.computer}, which runs this session`);
      return this.#forwardStop(this.#viewOf(s), reason);
    }
    await this.#stopHere(s, reason);
  }

  /** A resting session's agent ends because the session goes to another computer: nobody is told that it stopped. Answers the notes that
   *  waited for its next turn, which are the mover's to bring on. */
  async letGo(id: string): Promise<DeliveredInput[]> {
    const s = this.#must(id);
    const notes = s.pending.flatMap((q) => (q.input.from === "user" ? [] : [structuredClone(q.input) as DeliveredInput]));
    await this.#stopHere(s, "stopped", false, true);
    return notes;
  }

  /** Whether the session is a synced copy of one another computer runs: not a bot's main conversation (the lease decides
   *  where that one runs), its log came from another computer, its meta names that computer, and no driver runs it here.
   *  (An agent this computer's bot placed on another computer is this computer's own session, run here through a remote
   *  driver.) */
  #elsewhere(s: Hosted): boolean {
    return s.meta.kind !== "bot" && s.copy && s.driver === undefined && this.#computer !== undefined && s.meta.computer !== this.#computer;
  }

  /** Whether this computer runs the session now: what the engine itself writes into its log belongs here. */
  runsNowHere(id: string): boolean {
    const s = this.#sessions.get(id);
    return s !== undefined && !this.#elsewhere(s) && this.#runHere(s);
  }

  /** Whether `deliver` and `stop` send this session's input and stops to the computer that runs it. */
  runsElsewhere(id: string): boolean {
    const s = this.#sessions.get(id);
    return s !== undefined && this.#elsewhere(s);
  }

  /** `deleting`: the person's delete, whose files go right after: nothing is owed from a log about to be removed. `moving`: see `letGo`. */
  async #stopHere(s: Hosted, reason: string, deleting = false, moving = false): Promise<void> {
    if (isEnded(s.view.status) || s.stopping) return;
    const id = s.meta.id;
    s.stopping = true;
    s.stopReason = reason;
    this.#cancelDeferred(s);
    s.compacting?.abort.abort(reason);
    s.compacting?.drop();
    if (s.running?.completed) this.#ended(s, s.running, s.running.completed);
    const running = s.running;
    running?.abort.abort(reason);
    this.#approvals?.cancelSession(id);
    if (s.driver) await this.#bounded(s, s.driver, (d) => d.stop(), "stop");
    if (running && s.running === running) {
      this.#finishReplies(s);
      // What the turn held and never handed (or, for an acking driver, never took) goes in line first, so the drop
      // below answers its senders too.
      this.#putBack(s, this.#untaken(s, running, { reason: "stopped" }, { start: true }));
      this.#putBack(s, running.notes?.splice(0) ?? [], { wait: true });
      running.folds.close();
      this.#closeOpenCalls(s, running.openCalls);
      this.#closeOpenQuestions(s);
      this.#tryRecord(s, { type: "turn_ended", end: { reason: "stopped" } });
      delete s.running;
    }
    delete s.driver;
    // What waited is dropped, recorded so, and each sender told; the agent's bot hears it stopped. Owed before the end.
    if (deleting) {
      s.queue = [];
      s.pending = [];
      s.owed.clear();
    } else if (moving) {
      // (Its notes go with the move, so none is said not to have been delivered; all else is.)
      s.pending = s.pending.filter((q) => q.input.from === "user");
      this.#dropWaiting(s, `${s.meta.title ?? id} was moved to another environment`);
    } else this.#dropWaiting(s, `${s.meta.title ?? id} was stopped (${reason})`);
    // A bot that let go of its conversation (archived or removed: its sessions are stopped after) is told nothing: nothing may
    // start a turn in a conversation that is leaving.
    if (isForkedTask(s.meta)) { if (!deleting && !moving && !this.#botLetGo(this.#botOf(s))) this.#oweFork(s, "stopped", { text: reason === "stopped" ? "Stopped." : `Stopped: ${reason}.` }); }
    else if (reportsTurns(s.meta, running?.origin) && !deleting && !moving && !this.#botLetGo(this.#botOf(s))) this.#owe(s, this.#report(s, "stopped", { text: reason === "stopped" ? "Stopped." : `Stopped: ${reason}.` }, `${ENGINE_DELIVERY_PREFIX}report:${id}:stop${(s.meta as { resumed?: boolean }).resumed === true ? `:${this.#logOf(s).length}` : ""}`));
    this.#setStatus(s, "stopped");
    this.#settleOwed(s);
    await this.settled(id);
  }

  /** Reopens a stopped agent or coding session (`setResumer`): the driver given takes up its saved conversation, and the session is idle again. */
  reopenStopped(id: string, driver: SessionDriver): void {
    const s = this.#sessions.get(id);
    if (!s || s.view.status !== "stopped") throw new ContractError("conflict", `session ${id} isn't stopped`);
    this.#logOf(s);
    delete s.loggedIds;
    s.stopping = false;
    delete s.stopReason;
    delete s.driver;
    s.driver = driver;
    const { ended: _ended, owes: _owes, ...rest } = s.meta;
    // Marked, so a later stop's report has an id of its own (the first one's is already taken by its bot).
    s.meta = { ...rest, resumed: true } as SessionMeta;
    try {
      writeJsonAtomic(sessionMetaPath(this.#home, s.meta.bot, id), s.meta);
    } catch (err) {
      this.#warn(`session ${id}: its meta wasn't marked running again: ${errorText(err)}`);
    }
    this.#setStatus(s, "idle");
    // The graph let it go when it ended: it joins again, so its starter waits for it as for any child.
    this.graph.forget(id);
    this.#graphAdd(s);
    this.#settleTo(id);
  }

  /** A session is open again, here or where it is kept: what waited for it goes to it. */
  #settleTo(id: string): void {
    for (const s of this.#sessions.values()) if ([...s.owed.values()].some((o) => o.to === id)) this.#settleOwed(s);
  }

  /** Whether a message to this stopped session would start it again (ListAgents says "resumable"). */
  canResume(id: string): boolean {
    const s = this.#sessions.get(id);
    return s !== undefined && this.#resumable(s);
  }

  /** The hook that reopens a stopped agent's driver on its saved conversation (the agent manager's): true once the session is open again. */
  setResumer(fn: (view: SessionView) => Promise<boolean>): void {
    this.#resumer = fn;
  }
  #resumer: ((view: SessionView) => Promise<boolean>) | undefined;
  #resuming = new Map<string, Promise<{ ok: boolean; err?: unknown }>>();
  #stoppedBefore: ((view: SessionView) => "missing" | "malformed" | undefined) | undefined;

  /** The hook that says a stopped agent was stopped before a stop kept what a resume needs (the agent manager's: no record of
   *  its saved conversation): its refusal says so (`endedWhy`). */
  setStoppedBefore(fn: (view: SessionView) => "missing" | "malformed" | undefined): void {
    this.#stoppedBefore = fn;
  }

  /** The session's stop reason, while it is stopping or once stopped. */
  stopReasonOf(id: string): string | undefined {
    const s = this.#sessions.get(id);
    return s?.stopReason ?? s?.meta.ended?.reason;
  }

  /** Whether a message may start a stopped agent again: stopped by a person's or a bot's stop (never deleted, archived, removed, failed to start), its bot still holding it. */
  #resumable(s: Hosted): boolean {
    if (s.meta.archived || this.#resumer === undefined || s.view.status !== "stopped" || (s.meta.kind !== "agent" && s.meta.kind !== "coding")) return false;
    if (s.meta.handing !== undefined || !RESUMABLE_STOP_REASONS.has(s.stopReason ?? s.meta.ended?.reason ?? "")) return false;
    if (s.meta.kind === "agent" && this.#botLetGo(this.#botOf(s))) return false;
    return !this.#elsewhere(s);
  }

  async #resume(s: Hosted): Promise<void> {
    let p = this.#resuming.get(s.meta.id);
    if (p === undefined) {
      p = this.#resumer!(this.#viewOf(s)).then((ok) => ({ ok }), (err: unknown) => ({ ok: false, err })).finally(() => this.#resuming.delete(s.meta.id));
      this.#resuming.set(s.meta.id, p);
    }
    const r = await p;
    if (r.ok) return;
    if (r.err !== undefined) this.#warn(`session ${s.meta.id}: it wasn't started again: ${errorText(r.err)}`);
    // A refusal that says why (its computer is off, its program is gone) is the sender's answer; the session stays stopped.
    if (r.err instanceof ContractError) throw r.err;
  }

  /** Why an ended session takes nothing: its stop's reason, when it was stopped. */
  endedWhy(id: string): string | undefined {
    const s = this.#sessions.get(id);
    if (s === undefined || !isEnded(s.view.status)) return undefined;
    const reason = s.stopReason ?? s.meta.ended?.reason;
    if (s.view.status === "stopped" && (s.meta.kind === "agent" || s.meta.kind === "coding") && RESUMABLE_STOP_REASONS.has(reason ?? "") && !this.#elsewhere(s)) {
      const fault = this.#stoppedBefore?.(this.#viewOf(s));
      if (fault !== undefined) return fault === "malformed" ? "its saved record can't be read: start a new agent" : "it was stopped before this version: start a new agent";
    }
    return s.view.status === "stopped" ? `it was stopped${reason === undefined ? "" : ` (${reason})`}` : "it failed";
  }

  /** The client an outside ACP client's session is driven from (`SessionDriver.drivenFrom`): such a session takes no
   *  messages from MOSS. */
  drivenFrom(id: string): string | undefined {
    return this.#sessions.get(id)?.driver?.drivenFrom;
  }

  /** One durable decision, on the lead. Membership is effective only while that lead
   *  still owns the project. The members' drivers, levels, cards and logs stay intact. */
  async finishProject(id: string): Promise<void> {
    const lead = this.#sessions.get(id);
    if (!lead || lead.meta.kind !== "coding" || lead.meta.project?.id !== id || this.#elsewhere(lead)) {
      throw new ContractError("invalid", "Choose a project on this environment.");
    }
    if (lead.running || lead.compacting || lead.cards || lead.queue.length || lead.releasing || this.#resuming.has(id)) {
      throw new ContractError("conflict", "Wait for the main agent to finish or stop it first.");
    }
    // Discard the live coordinating tool list. An explicit message later opens an ordinary coding session.
    await this.stop(id, "stopped");
    if (this.#sessions.get(id) !== lead || !isEnded(lead.view.status)) throw new ContractError("conflict", "The main agent is still running.");
    const { project: _project, ...meta } = lead.meta;
    const about = this.projects.get(id);
    if (about !== undefined) Object.assign(meta, { title: about.name, titleBy: "user", pinned: about.pinned === true });
    writeJsonAtomic(sessionMetaPath(this.#home, meta.bot, id), meta);
    lead.meta = meta;
    lead.view = viewOfMeta(meta, lead.view.status, lead.view.updatedAt, lead.view.failure);
    delete lead.projectReports;
    this.#emitView(lead);
    for (const s of this.#sessions.values()) if (s.meta.project?.id === id) this.#detachMember(s);
    this.#aboutProject(() => this.projects.edit(id, { finishedAt: this.#clock.now() }, this.#clock.now()));
  }

  /** A change of what is said about a project that follows from what the person did to a session. That stands whatever state the
   *  projects' file is in: one that can't be read is left as it is, and said once. */
  #aboutProject(change: () => unknown): void {
    try { change(); } catch (err) {
      if (this.#projectsTold) return;
      this.#projectsTold = true;
      this.#warn(`sessions: the projects' file (settings/projects.json) can't be read or written (${(err as { code?: string }).code ?? (err instanceof Error ? err.name : "error")}); what was done to a session holds, the file is left as it is`);
    }
  }
  #projectsTold = false;

  /** Whether a project has ended. Its main conversation says so where it is kept; on another environment the project's record does. */
  #projectOver(id: string): boolean {
    const lead = this.#sessions.get(id), about = this.projects.get(id);
    return lead === undefined || lead.copy ? about === undefined || about.finishedAt !== undefined : lead.meta.project?.id !== id;
  }

  /** Puts a session this environment keeps into a project of the person's, or takes it out (`undefined`). Its folder, level, model and
   *  conversation stay; from now on its turns are told to that project's main agent, and what it still owed the last one goes. */
  setProject(id: string, project: { id: string; name: string } | undefined): void {
    const s = this.#must(id);
    if (!this.keptHere(id) || s.meta.kind !== "coding" || s.meta.project?.id === id) throw new ContractError("conflict", `session ${id} isn't one that joins or leaves a project here`);
    if (s.meta.project?.id === project?.id) return;
    if (s.meta.project !== undefined) this.#detachMember(s, false);
    this.#writeMeta(s, { project: project === undefined ? undefined : { ...project } });
    this.#emitView(s);
  }

  #detachMember(s: Hosted, told = true): void {
    const lead = s.meta.project?.id;
    delete s.meta.project;
    delete s.view.project;
    for (const [id, owed] of s.owed) {
      if (owed.to === lead && (owed.input.from === "task-notification" || owed.input.from === "notice")) this.#owedDone(s, id, "no longer in that project");
    }
    if (told) this.#emitView(s);
  }

  projectReport(lead: string, member: string) {
    const report = this.#sessions.get(lead)?.projectReports?.get(member);
    return report && { ...report };
  }

  /** The session's records, as far as they may be told of (`SessionLogFile.told`). `written`: all that are in the log, for the engine's own
   *  look at what it wrote; nothing of it may go out before `settled`. */
  history(id: string, opts: { afterSeq?: number; limit?: number; written?: true } = {}): SessionRecord[] {
    const s = this.#sessions.get(id);
    if (!s) throw missing(this, id);
    const log = this.#logOf(s);
    const from = opts.afterSeq === undefined ? 0 : opts.afterSeq + 1;
    const end = opts.written === true ? log.length : log.told;
    return log.read(from, opts.limit === undefined ? end : Math.min(end, from + opts.limit));
  }

  subscribe(id: string, fn: (record: SessionRecord) => void): Unsubscribe {
    const s = this.#sessions.get(id);
    if (!s) throw missing(this, id);
    return s.subscribers.add(fn);
  }

  /** `private`: hears of private chats too; for what ends with a session, and for the window that shows it. */
  watch(fn: (view: SessionView) => void, o: { private?: true } = {}): Unsubscribe {
    return this.#watchers.add(o.private === true ? fn : (view) => { if (view.private === undefined) fn(view); });
  }

  // -----------------------------------------------------------------------------------------------
  // Beyond the contract: what the bot service, the usage counter and the methods need
  // -----------------------------------------------------------------------------------------------

  /** Detaches a session's driver and leaves the session dormant (a removed bot's conversation, a shutdown): a running
   *  turn is recorded `interrupted`, what waits stays queued, and `open` with the same id picks it all up again.
   *  The turn's end is recorded FIRST, before the driver is asked to interrupt (which may take up to
   *  `INTERRUPT_GRACE_MS`): a daemon whose stop is cut off at its bound (`STOP_BUDGET_MS`) still leaves the turn ended,
   *  and the driver's own end, when it comes, is dropped (`#ended` takes only the running turn's). A second call while
   *  one is under way waits for it. */
  release(id: string): Promise<void> {
    const s = this.#sessions.get(id);
    if (s?.released !== undefined) return s.released;
    if (!s?.driver || s.stopping) return Promise.resolve();
    const done = this.#release(s).finally(() => { delete s.released; });
    s.released = done;
    return done;
  }

  /** The daemon's stop, before anything else in its bounded tail: every bot conversation and side thread lets its
   *  driver go, and each running turn's end is recorded at once (synchronously, as each release starts). Resolves when
   *  every driver has stopped; the bot side's own close waits for the same releases. An agent's or a code session's
   *  running turn is ended the same way at once, each call still open in it closed interrupted before its agent is
   *  stopped (an agent cut off reports its own end for such a call, which must not read as done), while its driver is
   *  left to the agents' manager, which detaches it so the session reattaches after the restart. */
  endTurnsForStop(): Promise<void> {
    const attached = [...this.#sessions.values()].filter((s) => s.driver !== undefined);
    for (const s of attached) {
      if (s.meta.kind === "bot" || s.meta.kind === "side-thread") continue;
      const running = s.running;
      if (running === undefined || s.stopping) continue;
      // Nothing starts after this (the daemon is going): the turn's end, then what waits stays queued for the next daemon.
      s.releasing = true;
      this.#cancelDeferred(s);
      running.abort.abort("released");
      this.#approvals?.withdrawSession(s.meta.id);
      this.#finishReplies(s);
      this.#closeOpenCalls(s, running.openCalls);
      this.#closeOpenQuestions(s);
      this.#ended(s, running, { reason: "interrupted" });
    }
    const ids = attached.filter((s) => s.meta.kind === "bot" || s.meta.kind === "side-thread").map((s) => s.meta.id);
    return Promise.all(ids.map((id) => this.release(id))).then(() => this.#allSettled());
  }

  async #release(s: Hosted): Promise<void> {
    const id = s.meta.id;
    s.releasing = true;
    this.#cancelDeferred(s);
    s.compacting?.abort.abort("released");
    s.compacting?.drop();
    try {
      const running = s.running;
      if (running) {
        this.#setStatus(s, "cancelling");
        running.abort.abort("released");
        this.#approvals?.withdrawSession(id);
        this.#finishReplies(s);
        // Recorded before the driver's interrupt is awaited (see `release`), with what it hadn't taken put back in line.
        // Each call still open gets its interrupted result first, as a restart's would (`#load`): the turn has ended,
        // so no boot repair closes it later, and a result the driver sends late is dropped (`ctl.record`).
        this.#closeOpenCalls(s, running.openCalls);
        this.#closeOpenQuestions(s);
        this.#ended(s, running, { reason: "interrupted" });
        if (s.driver) await this.#bounded(s, s.driver, (d) => d.interrupt(), "interrupt");
      }
      if (s.driver) await this.#bounded(s, s.driver, (d) => d.stop(), "stop");
    } catch (err) {
      this.#warn(`session ${id}: its driver failed to stop: ${errorText(err)}`);
    } finally {
      delete s.driver;
      s.releasing = false;
    }
    if (!isEnded(s.view.status) && s.view.status !== "ready" && !s.foreignTurn && this.#runHere(s)) this.#setStatus(s, "idle");
    await this.settled(id);
  }

  /** Lane BT's archive: a released session whose files are about to leave `transcripts/` (its bot archived) is let go of
   *  here too, so nothing is written back to where its files were. Refused while a driver holds it. */
  forget(id: string): void {
    const s = this.#sessions.get(id);
    if (s === undefined) return;
    if (s.driver !== undefined) throw new ContractError("conflict", `session ${id} is still open; release it first`);
    this.#stopOwedRetry(s);
    // What it owed goes with it: a settle pass still waiting on a delivery writes nothing into its log after this.
    s.owed.clear();
    this.#sessions.delete(id);
    if (s.meta.project?.id === id) for (const m of this.#sessions.values()) if (m.meta.project?.id === id) this.#detachMember(m);
    this.graph.forget(id);
    this.tasks.forget(id);
    this.#work.delete(id);
  }

  /**
   * The person deletes a session (the deletion lane, item 3; called only through `session.delete`, whose gate is the
   * person's): the session, its side chats, a chat's other versions and every session it started (its side threads and agents, deepest first) stop, let go of
   * their drivers and are forgotten, and each one's log is deleted before its meta, so a start never restores it (a log
   * with no meta would be picked up again by `open`). Returns each one deleted, with its bot and kind, for the caller
   * to remove what is kept beside the transcript (`deletion/session-files.ts`).
   */
  /** The private chats the last engine left behind (it crashed, or was started again): never opened, and deleted by the start (`PrivateChats`). */
  takeLeftPrivate(): { id: string; bot?: string; kind: SessionKind }[] {
    const left = this.#leftPrivate.splice(0);
    return left;
  }

  /** The sessions the person deleted while they couldn't be read here, now that they can be: never opened, and removed by whoever asks (`clearDeleted`). */
  takeLeftDeleted(): { id: string; bot?: string; kind: SessionKind }[] { return this.#leftDeleted.splice(0); }

  /** The record of a session that isn't open here, once what it names was read. */
  removeRecord(s: { id: string; bot?: string }): void {
    if (this.#sessions.has(s.id)) return;
    rmSync(sessionLogPath(this.#home, s.bot, s.id), { force: true });
    rmSync(sessionMetaPath(this.#home, s.bot, s.id), { force: true });
    this.#clearing.delete(s.id);
  }

  async remove(id: string): Promise<{ id: string; bot?: string; kind: SessionKind }[]> {
    if (!this.#sessions.has(id)) throw missing(this, id);
    const order = this.#goesWith(id);
    const out: { id: string; bot?: string; kind: SessionKind }[] = [];
    for (const s of order) {
      const sid = s.meta.id;
      // The person's delete is of this computer's copy too: stopped here, never sent on.
      await this.#stopHere(s, "deleted", true);
      s.owed.clear();
      if (s.owedRetry !== undefined) this.#clock.clearTimeout(s.owedRetry.handle);
      await this.release(sid);
      if (s.driver !== undefined) await this.#bounded(s, s.driver, (d) => d.stop(), "stop");
      delete s.driver;
      this.#approvals?.cancelSession(sid);
      await this.settled(sid);
      this.forget(sid);
      // A project goes with its main session; a copy deleted here is only this environment's.
      if (!s.copy) this.#aboutProject(() => this.projects.put(sid, undefined));
      rmSync(sessionLogPath(this.#home, s.meta.bot, sid), { force: true });
      rmSync(sessionMetaPath(this.#home, s.meta.bot, sid), { force: true });
      out.push({ id: sid, ...(s.meta.bot === undefined ? {} : { bot: s.meta.bot }), kind: s.meta.kind });
    }
    return out;
  }

  /** A session and all that is deleted with it, the ones it started first: its side chats, its agents and threads, a chat's versions.
   *  Of a private chat also the sessions it started: they show nowhere, so nobody could close them once it is gone. */
  goesWith(id: string): SessionView[] { return this.#goesWith(id).map((s) => ({ ...s.view })); }

  #goesWith(id: string): Hosted[] {
    const order: Hosted[] = [];
    const startedPrivately = ({ meta }: Hosted, by: string): boolean => meta.private === true && meta.startedBy?.kind === "session" && meta.startedBy.session === by;
    const walk = (sid: string): void => {
      for (const child of [...this.#sessions.values()]) if ((child.meta.parent === sid || child.meta.sideOf === sid || startedPrivately(child, sid)) && !order.includes(child)) walk(child.meta.id);
      const s = this.#sessions.get(sid);
      if (s && !order.includes(s)) order.push(s);
    };
    for (const v of [...this.versionsOf(id), id]) walk(v);
    return order;
  }

  /** Lane BT's restore: picks up the sessions whose files came back into `transcripts/` (a bot brought back from the
   *  archive), as a start does; one already known is left as it is. */
  rescan(): void {
    this.#restore();
    this.#recountCards();
  }

  /** Releases every attached session (a daemon shutdown) and stops counting cards. */
  async close(): Promise<void> {
    this.#offApprovals?.();
    this.#offIcons();
    this.#offProjects();
    this.#closed = true;
    if (this.#listAgain !== undefined) this.#clock.clearTimeout(this.#listAgain);
    for (const s of this.#sessions.values()) { this.#stopOwedRetry(s); this.#unreact(s); }
    // The record of links waiting for its write is written now: nothing kept is lost across a clean stop.
    this.graph.flush();
    for (const s of [...this.#sessions.values()]) if (s.driver) await this.release(s.meta.id);
    await this.#allSettled();
  }

  /** Every record of every session as it is written, with the session's view: the usage counter and the wire. */
  tap(fn: (entry: { record: SessionRecord; view: SessionView }) => void, o: { private?: true } = {}): Unsubscribe {
    return this.#taps.add(o.private === true ? fn : (entry) => { if (entry.view.private === undefined) fn(entry); });
  }

  /** A session's streaming events (deltas), which are never recorded: the wire sends them to attached clients. */
  onTransient(id: string, fn: (event: { type: string; [key: string]: unknown }) => void): Unsubscribe {
    const s = this.#sessions.get(id);
    if (!s) throw missing(this, id);
    return s.transient.add(fn);
  }

  /** A client that is shown an answer as it is written follows the session, until the returned is called. */
  follows(id: string): Unsubscribe {
    const s = this.#sessions.get(id);
    if (s === undefined) return () => undefined;
    s.followers++;
    let on = true;
    return () => { if (on) { on = false; s.followers--; } };
  }

  /** The answer a code session is writing now, from its first word; empty when it writes none. */
  writtenSoFar(id: string): string { return this.#sessions.get(id)?.written ?? ""; }

  /** The whole bubbles of the answer a bot is writing now; empty when there are none. */
  replySoFar(id: string): string {
    const s = this.#sessions.get(id);
    return s === undefined ? "" : (this.#runsLive(s) ? undefined : s.mirrored) ?? s.reply?.shown ?? "";
  }

  /** Which message that answer is a reply to, when it is one. */
  replyingTo(id: string): MessageReply | undefined { return this.#sessions.get(id)?.answering; }

  /** Every live event of a bot's own conversation that runs here, for the person's other computers (`sync/live-turns.ts`). */
  tapLive(fn: (e: { id: string; event: { type: string; [key: string]: unknown } }) => void): Unsubscribe { return this.#liveEvents.add((e) => { if (this.#sessions.get(e.id)?.meta.private === undefined) fn(e); }); }

  /** A live event of a bot that runs on another computer, for whoever follows it here. Never recorded; what runs here is its own. */
  mirrorLive(id: string, event: LiveEvent): void {
    const s = this.#sessions.get(id);
    if (s === undefined || s.meta.kind !== "bot" || this.#runsLive(s)) return;
    if (event.type === "reply_bubble") {
      // A bubble whose beginning isn't here can't be shown as an answer.
      if (!event.first && s.mirrored === undefined) return;
      s.mirrored = event.first ? event.text : `${s.mirrored}${event.text}`;
      if (event.first) { if (event.replyTo === undefined) delete s.answering; else s.answering = event.replyTo; }
    }
    this.#out(s, () => s.transient.emit(structuredClone({ ...event, threadId: "main" })));
  }

  /** Imported speech is history, never queued input or authority to run a tool.
   *  Folded input outside a turn remains out of the queue on restart too. */
  async importCodingHistory(id: string, device: string, messages: readonly { role: "user" | "assistant"; text: string }[]): Promise<void> {
    const s = this.#sessions.get(id);
    if (!s || s.meta.kind !== "coding" || this.#logOf(s).length !== 1) throw new ContractError("conflict", "This session already has history.");
    for (const [index, m] of messages.entries()) {
      if (m.role === "user") {
        this.#record(s, { type: "input", disposition: "folded", input: {
          from: "user", text: m.text, device, sentAt: this.#clock.now(), clientMessageId: `outside-${id}-${index}`,
        } });
      } else this.#record(s, { type: "driver", event: { type: "agent_text", text: m.text } }, true);
    }
    await this.#kept(s);
  }

  /** Records an event the core itself makes in a session's log, in the runtime's vocabulary (a bot's greeting as its
   *  first `assistant_message`). */
  recordCore(id: string, event: { type: string; [key: string]: unknown }): SessionRecord {
    const s = this.#sessions.get(id);
    if (!s) throw missing(this, id);
    const kept = this.#record(s, { type: "driver", event: structuredClone(event) });
    this.#trackSubagent(s, event, this.#clock.now());
    return kept;
  }

  /** Its agent leaves a card as it ends its turn. False: this turn has left one already. */
  leaveClosing(id: string, card: Omit<ClosingCard, "id">): boolean {
    const s = this.#must(id);
    if (s.closing !== undefined && !s.closing.shows) return false;
    this.recordCore(id, { type: CLOSING_CARD_EVENT, id: randomUUID(), ...card });
    return true;
  }

  /** The person puts that card away; one that is gone already stays gone. The words it was said with bring no reminder of the same question. */
  putAwayClosing(id: string, card: string): void {
    const s = this.#must(id);
    if (s.closing?.shows !== true || s.closing.card.id !== card) return;
    const asked = s.closing.card.ask !== undefined;
    const { seq } = this.recordCore(id, { type: CLOSING_CARD_AWAY_EVENT, id: card });
    if (asked) this.rememberInput(id, { seq, closed: true });
  }

  /** Changes what a session's view says about it: its computer, title, model or effort (a bot's main conversation
   *  follows its bot's settings). */
  update(id: string, patch: SessionSpecPatch): SessionView {
    const s = this.#sessions.get(id);
    if (!s) throw missing(this, id);
    if (this.#patchMeta(s, patch)) this.#emitView(s);
    return this.#viewOf(s);
  }

  /** List changes never stop a driver or discard a conversation. Publish only after the write succeeds. */
  organize(id: string, edit: { title: string } | { pinned: boolean } | { label: string | null } | { under: string | null } | { transcript: "short" | "standard" | "all" } | { archived: boolean; why?: string } | { unread: true }): void {
    this.#organize(id, edit);
    // A chat's versions are one chat to the person.
    if (!("unread" in edit)) for (const v of this.versionsOf(id)) this.#organize(v, edit);
  }

  /** The other versions of a chat that this computer has (`SessionView.chat.version`). */
  versionsOf(id: string): string[] {
    const chat = this.#sessions.get(id)?.meta.chat;
    if (chat === undefined) return [];
    const root = chat.version?.root ?? id;
    return [...this.#sessions.values()].filter((s) => s.meta.id !== id && s.meta.arriving === undefined && (s.meta.id === root || s.meta.chat?.version?.root === root)).map((s) => s.meta.id);
  }

  #organize(id: string, edit: { title: string } | { pinned: boolean } | { label: string | null } | { under: string | null } | { transcript: "short" | "standard" | "all" } | { archived: boolean; why?: string } | { unread: true }): void {
    const s = this.#sessions.get(id);
    if (!s) throw new ContractError("not_found", "No such session");
    if (s.meta.kind !== "coding" && s.meta.kind !== "agent") throw new ContractError("refused", "Choose a coding session");
    if ("unread" in edit) return this.setOwn(id, { unread: edit.unread });
    const next = { ...s.meta };
    if ("title" in edit) {
      const title = titleText(edit.title, s.meta.project?.id === id ? 120 : 200);
      if (!title) throw new ContractError("refused", "Enter a title");
      next.title = title;
      next.titleBy = "user";
    } else if ("pinned" in edit) next.pinned = edit.pinned;
    else if ("label" in edit) {
      const label = edit.label === null ? "" : titleText(edit.label, SESSION_LABEL_MAX);
      if (edit.label !== null && !label) throw new ContractError("refused", "Enter a label");
      delete s.statusLabel;
      if (label) next.label = label; else delete next.label;
    }
    else if ("under" in edit) {
      if (edit.under !== null) this.#mayStandUnder(this.get(id)!, edit.under);
      next.under = edit.under;
      // A pinned one stands by itself: put under another, it isn't pinned any more.
      if (edit.under !== null && next.pinned) { next.pinned = false; next.organizedAt = { ...next.organizedAt, pinned: this.#clock.now() }; }
    }
    else if ("transcript" in edit) {
      if (edit.transcript === "standard") delete next.transcript;
      else next.transcript = edit.transcript;
    } else {
      next.archived = edit.archived;
      delete next.archivedWhy;
      if (edit.archived && edit.why !== undefined) next.archivedWhy = edit.why.slice(0, 300);
    }
    next.organizedAt = { ...next.organizedAt, ["title" in edit ? "title" : "pinned" in edit ? "pinned" : "label" in edit ? "label" : "under" in edit ? "under" : "transcript" in edit ? "transcript" : "archived"]: this.#clock.now() };
    writeJsonAtomic(sessionMetaPath(this.#home, next.bot, id), next);
    s.meta = next;
    s.view = viewOfMeta(next, s.view.status, s.view.updatedAt, s.view.failure);
    // A project is called and pinned as its main session is.
    const said = "title" in edit ? { name: next.title! } : "pinned" in edit ? { pinned: edit.pinned } : undefined;
    if (next.project?.id === id && said !== undefined) this.#aboutProject(() => this.projects.edit(id, said, this.#clock.now()));
    this.#emitView(s);
    if ("archived" in edit && !edit.archived) this.#settleTo(id);
    // Its side chats go into the archive and come back with it.
    if ("archived" in edit) for (const side of this.sideChats(id)) if ((side.archived ?? false) !== edit.archived) this.organize(side.id, edit);
  }

  /** Whether the person can put one session under another in their list: another one of the same kind and project, and none that stands below it. */
  #mayStandUnder(own: SessionView, under: string): void {
    const over = this.get(under);
    if (over === undefined) throw new ContractError("not_found", "No such session");
    if ((over.kind !== "coding" && over.kind !== "agent") || own.sideOf !== undefined || over.sideOf !== undefined || (own.chat === undefined) !== (over.chat === undefined) || own.project?.id !== over.project?.id) throw new ContractError("refused", "It can't stand under that one");
    const seen = new Set<string>();
    for (let at: string | undefined = under; at !== undefined && !seen.has(at); at = standsUnder(this.get(at))) {
      if (at === own.id) throw new ContractError("refused", at === under ? "It can't stand under itself" : "That one stands under it");
      seen.add(at);
    }
  }

  /** Pins an answer of a coding session, or takes it off: found again in the session's overview. Past `PINS_MAX` a press is refused; no pin goes by itself. */
  pin(id: string, seq: number, on: boolean): void {
    const s = this.#must(id);
    if (s.meta.kind !== "coding") throw new ContractError("refused", "Choose a coding session");
    if (s.meta.sideOf !== undefined) throw new ContractError("refused", "A side chat has no pins.");
    const pins = s.meta.pins ?? [];
    if (pins.includes(seq) === on) return;
    if (on && this.#answerAt(s, seq) === undefined) throw new ContractError("refused", "Only an answer of this session can be pinned.");
    if (on && pins.length >= PINS_MAX) throw new ContractError("refused", `This session has ${PINS_MAX} pinned answers already. Take one off first.`);
    const next = on ? [...pins, seq] : pins.filter((p) => p !== seq);
    this.#writeMeta(s, { pins: next.length === 0 ? undefined : next, organizedAt: { ...s.meta.organizedAt, pins: this.#clock.now() } });
    this.#emitView(s);
  }

  /** The pinned answers, the oldest pin first, each with its first line. One whose record isn't here (a copy still on its way) is left out. */
  pins(id: string): { seq: number; at: number; text: string }[] {
    const s = this.#must(id);
    return (s.meta.pins ?? []).flatMap((seq) => { const a = this.#answerAt(s, seq); return a === undefined ? [] : [{ seq, ...a }]; });
  }

  /** A coding session's answer as it is kept, whole; undefined where none stands at `seq`. */
  answerText(id: string, seq: number): string | undefined {
    const s = this.#must(id);
    return s.meta.kind === "coding" ? this.#answerOf(s, seq)?.text : undefined;
  }

  #answerOf(s: Hosted, seq: number): { at: number; text: string } | undefined {
    const r = seq < this.#logOf(s).length ? this.#logOf(s).read(seq, seq + 1)[0] : undefined;
    // What shows as an answer (`wire.ts`): a piece of one still being said doesn't.
    const e = r?.type === "driver" && (r.event.type === "assistant_message" || r.event.type === "agent_text_end" || (r.event.type === "agent_text" && !r.event["reply"])) ? r.event["text"] : undefined;
    return r === undefined || typeof e !== "string" ? undefined : { at: r.ts, text: e };
  }

  #answerAt(s: Hosted, seq: number): { at: number; text: string } | undefined {
    const r = this.#answerOf(s, seq), e = r?.text;
    if (r === undefined || e === undefined) return undefined;
    // Its first line with words, without the marks of a heading, a list or bold.
    const line = e.split("\n").map((l) => titleText(l.replace(/^[\s#>*+-]+|\*\*|`/g, ""), PIN_TEXT)).find((l) => l !== "");
    return line === undefined ? undefined : { at: r.at, text: line };
  }

  /** The side chats of a session here, the oldest first. */
  sideChats(id: string): SessionView[] {
    return [...this.#sessions.values()].filter((s) => s.meta.sideOf === id && s.meta.arriving === undefined).map((s) => this.#viewOf(s)).sort((a, b) => a.startedAt - b.startedAt);
  }

  /** What the person set of one session on this environment alone. */
  setOwn(id: string, o: { unread?: boolean; seen?: number; dismissQuestion?: number; awake?: boolean; plugin?: { id: string; on: boolean } }): void {
    const s = this.#must(id);
    if (s.meta.kind !== "coding" && s.meta.kind !== "agent") throw new ContractError("refused", "Choose a coding session");
    const next: SessionMeta = { ...s.meta };
    for (const k of ["unread", "awake"] as const) { if (o[k] === true) next[k] = true; else if (o[k] === false) delete next[k]; }
    // Never past its last record, and never back: of two devices the one that read further says it.
    if (o.seen !== undefined) { const seen = Math.min(o.seen, this.#logOf(s).length - 1); if (seen > (next.seen ?? -1)) next.seen = seen; }
    if (o.dismissQuestion !== undefined && next.inputHint?.seq === o.dismissQuestion) next.inputHint = { seq: o.dismissQuestion, closed: true };
    if (o.plugin !== undefined) {
      const { id: plugin, on } = o.plugin;
      const off = (next.pluginsOff ?? []).filter((p) => p !== plugin);
      if (!on) off.push(plugin);
      if (off.length === 0) delete next.pluginsOff; else next.pluginsOff = off;
    }
    if (JSON.stringify(next) === JSON.stringify(s.meta)) return;
    writeJsonAtomic(sessionMetaPath(this.#home, next.bot, id), next);
    s.meta = next;
    s.view = viewOfMeta(next, s.view.status, s.view.updatedAt, s.view.failure);
    this.#emitView(s);
  }

  /** The session's agent asks the window to show something beside the conversation (`Panel`). */
  setShows(id: string, o: { what: string; path?: string; url?: string; tab?: string }): void {
    const s = this.#must(id);
    this.#shows.set(id, { ...o, n: Math.max(this.#clock.now(), (this.#shows.get(id)?.n ?? 0) + 1) });
    this.#emitView(s);
  }

  /** The terminal tabs that hold a command beside the session now: its agent's, and the person's from its replies. */
  setTerminals(id: string, tabs: NonNullable<SessionView["terminals"]>): void {
    const s = this.#sessions.get(id);
    if (tabs.length === 0) this.#terminals.delete(id);
    else this.#terminals.set(id, tabs.map((t) => ({ ...t })));
    if (s !== undefined) this.#emitView(s);
  }

  /** The plugins turned off for a session. */
  pluginsOff(id: string): readonly string[] { return this.#sessions.get(id)?.meta.pluginsOff ?? []; }

  readonly #asleepListeners = new Set<() => void>();

  /** Fires whenever any session's asleep flag changes (without emitting a synthetic session_changed event). */
  watchAsleep(fn: () => void): () => void {
    this.#asleepListeners.add(fn);
    return () => {
      this.#asleepListeners.delete(fn);
    };
  }

  /** The device lost (or regained) its connection to the computer running this session (§6.4). */
  setAsleep(id: string, asleep: boolean): void {
    const s = this.#sessions.get(id);
    if (s && s.asleep !== asleep) {
      s.asleep = asleep;
      for (const fn of this.#asleepListeners) fn();
    }
  }

  isAsleep(id: string): boolean {
    return this.#sessions.get(id)?.asleep ?? false;
  }

  /** Whether a driver is attached (an open session) rather than dormant. */
  isAttached(id: string): boolean {
    return this.#sessions.get(id)?.driver !== undefined;
  }

  /** A copied session's view is checked as a client's would be, and must be what its id says: a `b_` id is its bot's
   *  main conversation and nothing else, and a minted id carries its kind's prefix. A view naming this computer as the
   *  one running it is refused, unless it is a bot's main conversation whose lease is elsewhere (review S1). */
  /** `handed`: a coding session handed over, or an agent another environment keeps: it has the id its agent was started under. */
  #checkCopiedView(view: SessionView, handed = false): void {
    // The active view must name a valid state. Historical status records
    // remain in the log even when replay does not understand them.
    const parsed = SessionViewSchema.safeParse(view);
    if (!parsed.success) throw new ContractError("invalid", `a copied session's view doesn't parse: ${parsed.error.issues[0]?.message ?? "invalid"}`);
    if (!view.id.startsWith(SESSION_ID_PREFIX[view.kind]) && !(handed && (view.kind === "coding" || view.kind === "agent") && view.id.startsWith("agent_"))) throw new ContractError("invalid", `session ${view.id} isn't a ${view.kind}'s id`);
    if (view.kind === "bot" && (view.bot === undefined || view.id !== mainSessionIdFor(view.bot))) {
      throw new ContractError("invalid", `session ${view.id} isn't ${view.bot === undefined ? "a bot" : view.bot}'s main conversation`);
    }
    if (this.#computer !== undefined && view.computer === this.#computer) {
      const leaseElsewhere = view.kind === "bot" && this.#runsHere !== undefined && !this.#runsHere(view);
      if (!leaseElsewhere) throw new ContractError("refused", `session ${view.id} names this environment as the one running it; its records aren't copied here`);
    }
  }

  /** Whether this computer runs the session now, so its log is the one others follow: it holds the driver, and the
   *  lease is here (a bot's main conversation) or a turn or a compaction of its runs here. */
  #runsLive(s: Hosted): boolean {
    return s.driver !== undefined && (s.running !== undefined || s.compacting !== undefined || this.#runHere(s));
  }

  /** On a computer that doesn't run the session, whose copy forked from the runner's at `fromSeq` (lane H's sync finds
   *  where): this computer's records from `fromSeq` on are kept aside in a file beside the log, never deleted, and
   *  listed by `earlier`; the log is cut back to `fromSeq`, so the runner's records go on from there; and what the
   *  session holds (status, the line of inputs, questions, a turn left open) is read again from what remains. The view
   *  says `rebasedAt`, so a client reads the history again. The set-aside records, which it returns, go to the
   *  computer running the session (`appendLate` there), which puts them after its own, marked late. */
  setAside(id: string, fromSeq: number, opts: { from: string }): SessionRecord[] {
    const s = this.#sessions.get(id);
    if (!s) throw missing(this, id);
    // Refused while this computer runs the session, a turn of its included: a turn still running here (the old main's,
    // as the lease leaves) would go on writing past the cut. Losing the lease interrupts that turn (the bot side), and
    // the sync tries again on its next exchange, when it has ended.
    if (this.#runsLive(s)) throw new ContractError("refused", `this environment runs session ${id}; its log is the one the others follow`);
    const log = this.#logOf(s);
    if (!Number.isInteger(fromSeq) || fromSeq < 0 || fromSeq > log.length) {
      throw new ContractError("invalid", `session ${id}: can't set aside from seq ${fromSeq} (this environment holds ${log.length} records)`);
    }
    if (fromSeq === log.length) return [];
    const records = log.read(fromSeq, log.length);
    const at = this.#clock.now();
    const taken = new Set((s.meta.earlier ?? []).map((e) => e.id));
    let earlierId = `e${at}`;
    for (let n = 2; taken.has(earlierId); n++) earlierId = `e${at}-${n}`;
    const entry: EarlierLog = { id: earlierId, at, fromSeq, records: records.length, from: opts.from };
    // The file first, then the meta that lists it, then the cut: a crash between them leaves the records in the log
    // (set aside again, which the runner's `appendLate` takes once) or in a kept file.
    writeJsonAtomic(this.#earlierPath(s, earlierId), { session: id, ...entry, list: records }, { mode: 0o600 });
    const meta: SessionMeta = { ...s.meta, earlier: [...(s.meta.earlier ?? []), entry] };
    if (meta.inputHint !== undefined && meta.inputHint.seq >= fromSeq) delete meta.inputHint;
    writeJsonAtomic(sessionMetaPath(this.#home, meta.bot, meta.id), meta);
    s.meta = meta;
    log.cut(fromSeq);
    this.#restate(s, at);
    return records;
  }

  /** The runs of this computer's records `setAside` kept for the session, oldest first. */
  earlier(id: string): EarlierLog[] {
    const s = this.#sessions.get(id);
    if (!s) throw missing(this, id);
    return structuredClone(s.meta.earlier ?? []);
  }

  /** The records of one set-aside run, as they were in this computer's log ([] if its file is gone). */
  readEarlier(id: string, earlierId: string): SessionRecord[] {
    const s = this.#sessions.get(id);
    if (!s) throw missing(this, id);
    if (!(s.meta.earlier ?? []).some((e) => e.id === earlierId)) throw new ContractError("not_found", `session ${id} has no earlier records ${earlierId}`);
    const file = readJson(this.#earlierPath(s, earlierId)) as { list?: unknown } | undefined;
    return Array.isArray(file?.list) ? (file.list as SessionRecord[]) : [];
  }

  /** The computer running the session took a set-aside run (its `appendLate` answered): it isn't sent again. */
  ackEarlier(id: string, earlierId: string): void {
    const s = this.#sessions.get(id);
    if (!s) throw missing(this, id);
    const list = s.meta.earlier ?? [];
    const at = list.findIndex((e) => e.id === earlierId);
    if (at < 0) throw new ContractError("not_found", `session ${id} has no earlier records ${earlierId}`);
    if (list[at]!.delivered !== undefined) return;
    const meta: SessionMeta = { ...s.meta, earlier: list.map((e, i) => (i === at ? { ...e, delivered: this.#clock.now() } : e)) };
    writeJsonAtomic(sessionMetaPath(this.#home, meta.bot, meta.id), meta);
    s.meta = meta;
  }

  /** On the computer running the session: another computer's set-aside records (`setAside` there), put after this
   *  log's own with new seqs. Each keeps its time and epoch, is marked `late`, `copiedFrom` and `lateFrom` (its device,
   *  computer and place there; a record already late from a third computer keeps its own), and is history only:
   *  nothing runs, and the status, the line of inputs and the turn don't move. A grant is kept as a copied grant (it
   *  grants nothing here), and a status record is left out. A core note, "Earlier on <computer>", goes before each
   *  run a device sends, so every copy of the transcript shows where they came from: a run is named by `earlierId`
   *  (the sender's `EarlierLog` id) when given, else by the place of its first record (the first of `records`, so a
   *  run sent in pages needs `earlierId`). Taken once
   *  per original device and seq, so a resend adds nothing. Refused `busy` while one of this session's own turns or
   *  compactions runs (late records inside a running turn would end it early for a reader of the log): the sender
   *  tries again. How many records it appended (the notes not counted). */
  appendLate(id: string, records: SessionRecord[], opts: { from: string; computer: string; earlierId?: string }): number {
    const s = this.#sessions.get(id);
    if (!s) throw missing(this, id);
    // Only the computer running the session puts them in its log, so the others copy them from there. Its driver needn't be
    // open: they are history, and nothing runs for them (a bot side that hasn't opened the conversation yet takes them).
    if (!this.#runHere(s)) {
      throw new ContractError("refused", `this environment doesn't run session ${id} now (${s.meta.computer === this.#computer ? "its lease is elsewhere" : `it names ${s.meta.computer} as running it`}); another environment's earlier records go to the one that does`);
    }
    if (s.running !== undefined || s.compacting !== undefined) {
      throw new ContractError("busy", `session ${id} is running a turn here; its earlier records from ${opts.computer} go in once it ends`);
    }
    for (const r of records) {
      if (r.sessionId !== id) throw new ContractError("invalid", `a record of ${r.sessionId} was sent as ${id}'s`);
      if (!Number.isInteger(r.seq) || r.seq < 0) throw new ContractError("invalid", `session ${id}: a late record with no place (seq ${String(r.seq)})`);
    }
    const late = this.#lateOf(s);
    const run = opts.earlierId !== undefined ? `e:${opts.earlierId}` : `s:${records[0]?.seq ?? 0}`;
    // Where each came from: its own first place when it is late already, else the sender's.
    const origin = (r: SessionRecord): LateFrom => {
      const own = (r as { lateFrom?: Partial<LateFrom> }).lateFrom;
      if (own !== undefined && typeof own.device === "string" && typeof own.seq === "number" && typeof own.computer === "string" && typeof own.ts === "number") {
        return { device: own.device, computer: own.computer, seq: own.seq, ts: own.ts, ...(typeof own.epoch === "number" ? { epoch: own.epoch } : {}), ...(typeof own.note === "string" ? { note: own.note } : {}) };
      }
      return { device: opts.from, computer: opts.computer, seq: r.seq, ts: r.ts, ...(r.epoch === undefined ? {} : { epoch: r.epoch }) };
    };
    // A delivery this session took already (the outbox delivered it here after the conversation followed the lease) is
    // the same message, by its id: never kept twice.
    const took = (r: SessionRecord): boolean => {
      if (r.type === "input" && r.input.from === "user") return s.clientIds.has(r.input.clientMessageId);
      const d = r.type === "input" ? deliveryIdOf(r.input) : undefined;
      return d !== undefined && seenDelivery(s.deliveryIds, d) !== undefined;
    };
    const fresh = records.filter((r) => r.type !== "status" && !late.seen.has(lateKey(origin(r))) && !took(r));
    // A run of only a new bot's own greeting (an older computer sends one) is no conversation: dropped, with no note.
    if (fresh.length === 0 || onlyOpening(fresh)) return 0;
    const log = this.#logOf(s);
    const write = (record: LateRecord) => {
      log.append(record, { durable: true });
      rememberSend(s, record);
      late.seen.add(lateKey(record.lateFrom));
      late.origins.add(originKey(record.lateFrom));
      this.#tell(s, record);
    };
    const note = (run: string) => {
      const from: LateFrom = { device: opts.from, computer: opts.computer, seq: -1, ts: this.#clock.now(), note: run };
      if (late.seen.has(lateKey(from))) return;
      const epoch = this.#epoch?.();
      write({
        type: "input", disposition: "note",
        input: earlierNote(opts.computer),
        seq: log.length, sessionId: id, ts: from.ts, ...(epoch === undefined ? {} : { epoch }), late: true, lateFrom: from,
      } as LateRecord);
    };
    for (const r of fresh) {
      const from = origin(r);
      // A record already late from elsewhere goes in as it is (its own note came with it); the sender's own open a run.
      if (from.device === opts.from && from.note === undefined) note(run);
      const { seq: _seq, sessionId: _id, ts: _ts, epoch: _epoch, late: _l, copiedFrom, lateFrom: _f, ...body } = structuredClone(r) as SessionRecord & {
        late?: true; copiedFrom?: string; lateFrom?: unknown;
      };
      let kept = body as SessionRecordBody;
      if (kept.type === "driver" && kept.event.type === "session_grant") kept = { ...kept, event: { ...kept.event, type: COPIED_GRANT_EVENT_TYPE } };
      const seq = log.length;
      write({
        ...kept, seq, sessionId: id, ts: r.ts, ...(r.epoch === undefined ? {} : { epoch: r.epoch }),
        late: true, copiedFrom: typeof copiedFrom === "string" ? copiedFrom : opts.from, lateFrom: from,
      } as unknown as LateRecord);
    }
    s.view = { ...s.view, updatedAt: this.#clock.now() };
    this.#emitView(s);
    return fresh.length;
  }

  /** The late records the session holds, by where they first came from (a run's note by its run); read from its log
   *  once. */
  #lateOf(s: Hosted): LateHeld {
    if (s.late !== undefined) return s.late;
    const late: LateHeld = { seen: new Set<string>(), origins: new Set<string>() };
    const log = this.#logOf(s);
    for (let from = 0; from < log.length; from += RESTATE_PAGE) {
      for (const r of log.read(from, from + RESTATE_PAGE)) holdLate(late, r);
    }
    s.late = late;
    return late;
  }

  #earlierReads = 0;

  /** How many times a set-aside run's file was read to show it (`shownEarlier`): each file once per session's life
   *  here. For tests and diagnostics. */
  get earlierFileReads(): number {
    return this.#earlierReads;
  }

  /** On a computer that set records aside (`setAside`): those a person would see, shown where the conversation is read
   *  until their late copies are in this log, so nothing leaves the person's view while it waits to be copied. Each is
   *  as the computer running the session will keep it (marked `late`, with where it came from), after an "Earlier on
   *  <this computer>" note, under a seq of its own (`EARLIER_SHOWN_BASE`); a run that holds only a new bot's greeting
   *  isn't shown. Never in `history`: the sync and every count read the log as it is. Newest last, runs oldest first. */
  shownEarlier(id: string): SessionRecord[] {
    const s = this.#sessions.get(id);
    if (!s) throw missing(this, id);
    return this.#shown(s).records;
  }

  /** A record of this log as a reader of the conversation is shown it live: the late copy of a record this computer set
   *  aside (it came back from the computer running the session) keeps the seq it was shown under while it waited, so a
   *  client that showed it then doesn't show it twice. Every other record is as it is. */
  shownAs(id: string, record: SessionRecord): SessionRecord {
    const s = this.#sessions.get(id);
    const lf = (record as { lateFrom?: Partial<LateFrom> }).lateFrom;
    if (!s || (s.meta.earlier ?? []).length === 0 || typeof lf?.seq !== "number" || typeof lf.ts !== "number") return record;
    const seq = this.#shown(s).seqOf.get(originKey(lf as LateFrom));
    return seq === undefined ? record : { ...record, seq };
  }

  /** What `shownEarlier` reads, kept while the log's length and the runs set aside stay as they were, and the seqs of
   *  every set-aside record, shown now or not (what `shownAs` names a late copy by). */
  #shown(s: Hosted): { records: SessionRecord[]; seqOf: Map<string, number> } {
    const list = s.meta.earlier ?? [];
    if (list.length === 0) return { records: [], seqOf: new Map() };
    // What is shown changes only with the runs, the late copies here and the deliveries this log has taken: not with each
    // record the log gains (a streamed reply's), so a live read costs a key, never the files again.
    const late = this.#lateOf(s);
    // What came in and isn't on the drive yet can't be shown: until it can, its message is shown as it waited.
    const log = this.#logOf(s), told = log.told;
    const coming: LateHeld = { seen: new Set(), origins: new Set() };
    if (told < log.length) for (const r of log.read(told, log.length)) holdLate(coming, r);
    const here = (origin: string): boolean => late.origins.has(origin) && !coming.origins.has(origin);
    const taken = (d: string): boolean => { const at = seenDelivery(s.deliveryIds, d); return at !== undefined && at.seq < told; };
    const key = `${list.map((e) => e.id).join(",")}\u0000${late.origins.size}\u0000${s.deliveryIds.size}\u0000${s.clientIds.size}\u0000${told < log.length ? `${told}-${log.length}` : ""}`;
    if (s.shown !== undefined && s.shown.key === key) return s.shown;
    const files = (s.earlierFiles ??= new Map());
    const computer = this.#computer ?? "this environment";
    const records: SessionRecord[] = [];
    const seqOf = new Map<string, number>();
    list.forEach((e, i) => {
      let kept = files.get(e.id);
      if (kept === undefined) {
        this.#earlierReads++;
        const file = readJson(this.#earlierPath(s, e.id)) as { list?: unknown } | undefined;
        kept = (Array.isArray(file?.list) ? (file.list as SessionRecord[]) : []).filter((r) => r?.type !== "status" && typeof r?.seq === "number");
        files.set(e.id, kept);
      }
      if (kept.length === 0 || onlyOpening(kept)) return;
      const base = EARLIER_SHOWN_BASE + i * EARLIER_SHOWN_SPAN;
      seqOf.set(originKey({ seq: -1, ts: 0, note: `e:${e.id}` }), base);
      const run: SessionRecord[] = [];
      for (const r of kept) {
        const first = firstPlaceOf(r);
        const seq = base + 1 + Math.min(EARLIER_SHOWN_SPAN - 2, Math.max(0, r.seq - e.fromSeq));
        seqOf.set(originKey(first), seq);
        // Its late copy is here, or the computer running it had this very message already: shown as that.
        if (here(originKey(first))) continue;
        if (r.type === "input" && r.input.from === "user" && (s.clientIds.get(r.input.clientMessageId)?.seq ?? Infinity) < told) continue;
        const d = r.type === "input" ? deliveryIdOf(r.input) : undefined;
        if (d !== undefined && taken(d)) continue;
        const own = (r as { lateFrom?: unknown }).lateFrom;
        run.push({ ...structuredClone(r), seq, sessionId: s.meta.id, late: true, lateFrom: own ?? { computer, seq: r.seq, ts: r.ts } } as unknown as SessionRecord);
      }
      if (run.length === 0 || onlyOpening(run)) return;
      if (!here(originKey({ seq: -1, ts: 0, note: `e:${e.id}` }))) {
        records.push({ type: "input", disposition: "note", input: earlierNote(computer), seq: base, sessionId: s.meta.id, ts: e.at, late: true } as unknown as SessionRecord);
      }
      records.push(...run);
    });
    s.shown = { key, records, seqOf };
    return s.shown;
  }

  #earlierPath(s: Hosted, earlierId: string): string {
    return sessionLogPath(this.#home, s.meta.bot, s.meta.id).replace(/\.ndjson$/, `.earlier-${earlierId}.json`);
  }

  /** What the session holds, read again from its whole log (after `setAside` cut it back). */
  #restate(s: Hosted, at: number): void {
    const replay = new Replay();
    const log = this.#logOf(s);
    s.projectReports?.clear();
    for (let from = 0; from < log.length; from += RESTATE_PAGE) for (const r of log.read(from, from + RESTATE_PAGE)) {
      replay.apply(r);
      indexReport(s, r);
    }
    s.queue = replay.queue;
    s.pending = replay.pending;
    s.clientIds.clear();
    for (const [k, v] of replay.clientIds) s.clientIds.set(k, v);
    s.deliveryIds.clear();
    for (const [k, v] of replay.deliveryIds) s.deliveryIds.set(k, v);
    s.questions.clear();
    for (const [k, q] of replay.questions) s.questions.set(k, q);
    holdClosing(s, replay.closing);
    if (replay.running && replay.runningOn !== undefined && replay.runningOn !== this.#computer) s.foreignTurn = { on: replay.runningOn };
    else delete s.foreignTurn;
    s.late = undefined;
    s.view = { ...viewOfMeta(s.meta, replay.status, at, replay.failure) };
    this.#emitView(s);
  }

  /** The next seq the session's log expects (its length; 0 for a session this computer doesn't know): lane H's
   *  `SessionRecordSink.head`, where records copied from the computer running it go on. */
  head(id: string): number {
    const s = this.#sessions.get(id);
    return s === undefined ? 0 : this.#logOf(s).length;
  }

  /** Records copied from the computer running the session (lane H's `SessionRecordSync`), appended to this computer's
   *  log in seq order (`SessionRecordSink.ingest`):
   *  * a session not known here is opened dormant from `view`, with no driver and no record of its own;
   *  * a record already held (its seq below the head) is skipped when it is the same record, so a repeat is harmless;
   *    a different record at a held seq is a fork (two computers wrote that place) and refuses the batch `conflict`;
   *    one past the head is a gap and nothing is taken (the sync asks for the history first);
   *  * a copied `session_grant` is kept as `session_grant_copied`, which grants nothing here and never reaches clients;
   *  * `late` (from an earlier lease) marks each record it appends, and each is marked `copiedFrom` the sender (so
   *    the usage counter, which counts a turn where it ran, skips it);
   *  * no driver ever runs, and nothing is sent on (taps aren't told: the copy isn't this computer's to sync).
   *  A session this computer runs takes no copies: any session but a bot's main conversation, and that one while the
   *  lease is here or a turn of its still runs here. A bot's main conversation keeps its driver on every computer (the
   *  bot side opens it so) and takes copies while the lease is elsewhere; what they queue and a turn they leave open
   *  are kept as a restart would read them, so a takeover runs what waits and catches the open turn up. A known
   *  session's runner follows `view`. */
  ingest(view: SessionView, records: SessionRecord[], opts: { from: string; late: boolean; arriving?: true }): void {
    this.#checkFormat(view.id, view.bot);
    let s = this.#sessions.get(view.id);
    this.#checkCopiedView(view, opts.arriving === true || s?.meta.kept !== undefined);
    if (s !== undefined && (s.meta.kind !== view.kind || s.meta.bot !== view.bot || s.meta.parent !== view.parent)) {
      throw new ContractError("invalid", `session ${view.id} is a ${s.meta.kind} here; ${opts.from} sent it as a ${view.kind}`);
    }
    if (s !== undefined && this.#runsLive(s)) {
      throw new ContractError("refused", `this environment runs session ${view.id}; its records aren't copied here from ${opts.from}`);
    }
    const log = s === undefined ? undefined : this.#logOf(s);
    let next = log?.length ?? 0;
    // Checked whole before anything is written: a gap, a fork or another session's record takes nothing.
    for (const r of records) {
      if (r.sessionId !== view.id) throw new ContractError("invalid", `a record of ${r.sessionId} was copied as ${view.id}'s`);
      if (r.seq < next) {
        const held = log!.read(r.seq, r.seq + 1)[0];
        if (held === undefined || !sameRecord(held, copied(r, false, opts.from))) {
          throw new ContractError("conflict", `session ${view.id}: this environment holds another record at seq ${r.seq} than ${opts.from} sent; the two logs forked there`);
        }
        continue;
      }
      if (r.seq > next) throw new ContractError("invalid", `session ${view.id}: a gap before seq ${r.seq} (this environment holds up to ${next - 1}); the history comes first`);
      next++;
    }
    const fields = copiedFields(view);
    if (s === undefined) {
      const meta: SessionMeta = {
        meta: SESSION_META_VERSION, id: view.id, kind: view.kind, startedAt: view.startedAt, computer: view.computer,
        ...(Object.keys(fields).length ? { copiedFields: fields } : {}),
        ...(view.project ? { project: { ...view.project } } : {}),
        ...(view.bot === undefined ? {} : { bot: view.bot }), ...(view.parent === undefined ? {} : { parent: view.parent }),
        ...(view.sideOf === undefined ? {} : { sideOf: view.sideOf }), ...(view.branchOf === undefined ? {} : { branchOf: view.branchOf }),
        ...(opts.arriving === undefined ? {} : { arriving: opts.arriving }),
      };
      for (const k of ["backend", "model", "effort", "root", "routine", "definition", "shellMode", "attachedComputer"] as const) if (view[k] !== undefined) meta[k] = view[k];
      if (view.kind === "coding" && view.level !== undefined) meta.level = view.level;
      if (view.kind === "coding" && view.planning !== undefined) meta.planning = { ...view.planning };
      // A run of a routine there stands under its routine here too, and one a session's agent started under that session.
      if (view.kind === "coding" && (view.startedBy?.kind === "routine" || view.startedBy?.kind === "session")) meta.startedBy = { ...view.startedBy };
      if (view.kind === "coding" && view.chat !== undefined) meta.chat = view.chat;
      // Another computer's title is words it sent: one plain line, or none, as every title here.
      const title = view.title === undefined ? "" : titleText(view.title, 200);
      if (title !== "") meta.title = title;
      writeJsonAtomic(sessionMetaPath(this.#home, meta.bot, meta.id), meta);
      const file = new SessionLogFile(sessionLogPath(this.#home, meta.bot, meta.id), meta.id, this.#warn);
      file.load(undefined, { heldElsewhere: true });
      s = this.#hosted(meta, file);
      s.copy = true;
      this.#sessions.set(meta.id, s);
      this.#graphAdd(s);
    } else {
      if (Object.keys(fields).length && !Bun.deepEquals(fields, s.meta.copiedFields)) {
        this.#writeMeta(s, { copiedFields: { ...s.meta.copiedFields, ...fields } });
      }
      if (view.computer !== s.meta.computer) {
        this.#patchMeta(s, { computer: view.computer });
        s.view = { ...s.view, computer: view.computer };
      }
    }
    // The computer the session acts on, as the computer running it last said (a copy only: where it runs here, its own
    // attach is the truth).
    if (s.driver === undefined && view.attachedComputer !== undefined && view.attachedComputer !== s.meta.attachedComputer) this.#patchMeta(s, { attachedComputer: view.attachedComputer });
    // Its own approval level too, as the computer running it last said: none there is none here.
    if (s.driver === undefined && view.kind === "coding" && (view.level !== s.meta.level || !Bun.deepEquals(view.planning, s.meta.planning))) this.#patchMeta(s, { level: view.level ?? null, planning: view.planning ?? null });
    const hosted = s;
    const target = this.#logOf(hosted);
    // The copies replayed onto what the session holds now, as a restart would read the whole log.
    const replay = new Replay();
    replay.running = hosted.foreignTurn !== undefined;
    replay.runningOn = hosted.foreignTurn?.on;
    replay.queue = [...hosted.queue];
    replay.pending = [...hosted.pending];
    replay.status = hosted.view.status;
    replay.failure = hosted.view.failure;
    for (const [k, v] of hosted.clientIds) replay.clientIds.set(k, v);
    for (const [k, v] of hosted.deliveryIds) replay.deliveryIds.set(k, v);
    for (const [k, q] of hosted.questions) replay.questions.set(k, q);
    replay.closing = hosted.closing;
    let appended = 0;
    /** The drive took only the first of them (it is full): the log holds those, so the session does too, and the sync asks for the rest again. */
    let refused: { why: unknown } | undefined;
    for (const r of records) {
      if (r.seq < target.length) continue;
      const copy = copied(r, opts.late, opts.from);
      try { target.append(copy, { durable: copy.type !== "driver" }); } catch (why) { refused = { why }; break; }
      // A late record the runner appended (this computer's own set aside, come back): known as held, once read.
      if (hosted.late !== undefined) holdLate(hosted.late, copy);
      indexReport(hosted, copy);
      if (copy.type === "turn_started" || copy.type === "turn_ended" || copy.type === "driver" && endsAnswer(copy.event, hosted.meta.id)) delete hosted.mirrored;
      this.#out(hosted, () => hosted.subscribers.emit(structuredClone(copy)));
      replay.apply(copy);
      if (copy.type === "input" && copy.input.from === "user") this.#answeredInput(hosted, copy.seq);
      hosted.view = { ...hosted.view, updatedAt: copy.ts };
      appended++;
    }
    if (appended === 0) {
      if (refused !== undefined) throw refused.why;
      return;
    }
    hosted.queue = replay.queue;
    hosted.pending = replay.pending;
    for (const [k, v] of replay.clientIds) hosted.clientIds.set(k, v);
    this.#notePersonWrote(hosted);
    for (const [k, v] of replay.deliveryIds) hosted.deliveryIds.set(k, v);
    hosted.questions.clear();
    for (const [k, q] of replay.questions) hosted.questions.set(k, q);
    holdClosing(hosted, replay.closing);
    // A turn the runner has open is caught up only if this computer takes the session over.
    if (replay.running && replay.runningOn !== undefined && replay.runningOn !== this.#computer) hosted.foreignTurn = { on: replay.runningOn };
    else delete hosted.foreignTurn;
    const { failure: _was, ...kept } = hosted.view;
    hosted.view = { ...kept, status: replay.status, ...(replay.failure === undefined ? {} : { failure: replay.failure }) };
    if (isEnded(hosted.view.status) && hosted.meta.ended === undefined) this.#markEnded(hosted);
    // A session handed over goes on there: its copy here isn't an ended one any more, after a restart either.
    else if (!isEnded(hosted.view.status) && hosted.meta.kept !== undefined && hosted.meta.ended !== undefined) this.#writeMeta(hosted, { ended: undefined });
    if (isEnded(hosted.view.status) && this.graph.has(hosted.meta.id)) this.graph.ended(hosted.meta.id);
    this.#emitView(hosted);
    // It works on over there: what sessions here owe it can go.
    if (!isEnded(hosted.view.status)) this.#settleTo(hosted.meta.id);
    if (refused !== undefined) throw refused.why;
  }

  // -- a session handed to another computer (agents/moves.ts) ------------------------------------------------------------

  /** Who keeps a session that was handed over, and what its agent still has to hear; undefined for one that never was. */
  handed(id: string): SessionMeta["kept"] { return this.#sessions.get(id)?.meta.kept; }

  /** Whether this computer keeps it: its log is the one that goes on. */
  keptHere(id: string): boolean { const s = this.#sessions.get(id); return s !== undefined && !s.copy && s.meta.arriving === undefined; }

  /** Whether this environment has the session from another one's list alone, its conversation not here. */
  listedOnly(id: string): boolean { return this.#sessions.get(id)?.meta.kept?.listed !== undefined; }

  /** What the person's other environments list a coding session kept here by. From the first time on, what is changed of it anywhere is
   *  told to the others (`told`). */
  toList(id: string): { view: SessionView; meta: HandedMeta } {
    const s = this.#must(id);
    if (s.meta.kept === undefined && this.#computer !== undefined) this.#writeMeta(s, { kept: { by: this.#computer, move: id, own: true } });
    return { view: this.#viewOf(s), meta: this.handedMeta(id) };
  }

  /** A session of an agent `from` keeps, as it lists it: shown here under it. One whose conversation is here follows by its records. */
  listAs(view: SessionView, meta: HandedMeta, from: string): void {
    this.#withdrawnUnread.delete(view.id);
    let s = this.#sessions.get(view.id);
    // A row can have a temporary label with no label in the person's own settings. The keeper
    // supplies it to the other environments. A copy never spends a second model call on it.
    const suggested = meta.label === undefined ? view.label : undefined;
    if (s !== undefined && (!s.copy || s.meta.kept?.listed === undefined)) {
      if (s.copy && s.meta.kept?.by === from) this.statusLabel(view.id, suggested);
      return;
    }
    const listed = { status: view.status, at: view.updatedAt, needsYou: view.needsYou };
    if (s === undefined) {
      this.ingest(view, [], { from, late: false, arriving: true });
      s = this.#must(view.id);
      this.#writeMeta(s, { ...Object.fromEntries(HANDED_META.map((k) => [k, meta[k]])), arriving: undefined, kept: { by: from, move: view.id, listed }, computer: from });
    } else {
      // Its name, pin and archive come with what is told of it, where the last change wins.
      const { root, backend, model, effort, level, planning, awake, project } = view;
      this.#writeMeta(s, { root, backend, model, effort, level, planning, awake, project, kept: { by: from, move: view.id, listed }, computer: from });
    }
    if (suggested) s.statusLabel = suggested;
    else delete s.statusLabel;
    this.#emitView(s);
    if (!isEnded(view.status)) this.#settleTo(view.id);
  }

  /** The whole conversation of a listed one has come: a copy like any other from now on. */
  hasWhole(id: string): void {
    const s = this.#must(id);
    if (s.meta.kept?.listed === undefined) return;
    const { listed: _until, ...kept } = s.meta.kept;
    this.#writeMeta(s, { kept });
    this.#emitView(s);
  }

  /** `from` keeps none but these any more: what was only listed of its others goes. */
  listNoMore(from: string, but: ReadonlySet<string>): string[] {
    const gone = [...this.#sessions.values()].filter((s) => s.copy && s.meta.kept?.listed !== undefined && s.meta.kept.by.toLowerCase() === from.toLowerCase() && !but.has(s.meta.id));
    for (const s of gone) { this.forget(s.meta.id); this.#removeFiles(s.meta); }
    return gone.map((s) => s.meta.id);
  }

  /** An explicit withdrawal from the keeper also retires a copy whose history was opened here.
   * Never infer deletion of a downloaded copy merely from an incomplete list. */
  withdrawCopies(from: string, ids: readonly string[]): string[] {
    const gone: string[] = [];
    for (const id of ids) {
      const s = this.#sessions.get(id);
      if (s === undefined && this.unsure(id)) { this.#withdrawnUnread.set(id, from); continue; }
      if (!s?.copy || s.meta.kept?.by.toLowerCase() !== from.toLowerCase() || s.meta.arriving !== undefined ||
          (s.meta.kind !== "coding" && s.meta.kind !== "agent")) continue;
      this.forget(id);
      this.#removeFiles(s.meta);
      gone.push(id);
    }
    return gone;
  }

  told(id: string): ToldSession {
    const { meta } = this.#must(id);
    const { title, titleBy, pinned, label, under, transcript, pins, seen, archived, archivedWhy, model, effort, level, planning, awake } = meta;
    const plain = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
    return { id, ...plain({ title, titleBy, pinned, label, under, transcript, pins, seen, inputHint: meta.inputHint, archived, archivedWhy }), at: { ...meta.organizedAt }, ...(this.keptHere(id) ? { settings: { ...plain({ model, effort, level, planning, awake }), project: meta.project === undefined ? null : { ...meta.project } } } : {}) };
  }

  /** What `from` told of a session both have: the keeper's settings on its copy, and each of name, pin and archive that was changed
   *  later there (at the same time, or never by the person, the keeper's). */
  hearTold(t: ToldSession, from: string): void {
    const s = this.#sessions.get(t.id);
    const by = s?.meta.kept?.by;
    if (s === undefined || by === undefined) return;
    const keeper = s.copy && by.toLowerCase() === from.toLowerCase();
    if (!keeper && !this.keptHere(t.id)) return;
    const now = s.meta.organizedAt ?? {};
    const later = (k: "title" | "pinned" | "label" | "under" | "transcript" | "pins" | "archived"): boolean => { const a = t.at[k] ?? 0, b = now[k] ?? 0; return keeper ? a >= b : a > b; };
    const patch: Partial<SessionMeta> = {};
    const at = { ...now };
    const take = (k: "title" | "pinned" | "label" | "under" | "transcript" | "pins" | "archived", p: Partial<SessionMeta>) => { if (!later(k)) return; Object.assign(patch, p); if (t.at[k] !== undefined) at[k] = t.at[k]; };
    const title = t.title === undefined ? undefined : titleText(t.title, 200) || undefined;
    if (title !== undefined) take("title", { title, titleBy: t.titleBy });
    take("pinned", { pinned: t.pinned });
    // Only from a computer that says when it was chosen: one of an older version knows no such choice.
    if (t.at.transcript !== undefined) take("transcript", { transcript: t.transcript });
    const label = t.label === undefined ? undefined : titleText(t.label, SESSION_LABEL_MAX) || undefined;
    // Never set or taken off there, and nothing here: nothing to take.
    if (label !== undefined || t.at.label !== undefined) take("label", { label });
    if (t.at.under !== undefined) take("under", { under: t.under });
    if (t.at.pins !== undefined) take("pins", { pins: t.pins });
    take("archived", { archived: t.archived, archivedWhy: t.archivedWhy });
    if (Object.keys(at).length > 0) patch.organizedAt = at;
    if (t.seen !== undefined && t.seen > (s.meta.seen ?? -1)) patch.seen = t.seen;
    if (t.inputHint && newerHint(s, t.inputHint)) patch.inputHint = t.inputHint;
    if (keeper && t.settings !== undefined) Object.assign(patch, { model: t.settings.model, effort: t.settings.effort, level: t.settings.level, planning: t.settings.planning, awake: t.settings.awake, ...(t.settings.project === undefined ? {} : { project: t.settings.project ?? undefined }) });
    if (Object.entries(patch).every(([k, v]) => Bun.deepEquals(s.meta[k as keyof SessionMeta], v))) return;
    const restored = s.meta.archived && "archived" in patch && !patch.archived;
    this.#writeMeta(s, patch);
    this.#emitView(s);
    if (restored) this.#settleTo(t.id);
  }

  handing(id: string): SessionHanding | undefined { return this.#sessions.get(id)?.meta.handing; }

  /** What goes with it besides its records. */
  handedMeta(id: string): HandedMeta {
    const { meta } = this.#must(id);
    const all = { ...meta, ...withMoved(meta, meta.handing?.moved) };
    return Object.fromEntries(HANDED_META.flatMap((k) => (all[k] === undefined ? [] : [[k, structuredClone(all[k])]])));
  }

  /** From now until `handOver`, or `undefined` here again, the stopped session does nothing on this computer. */
  setHanding(id: string, handing: SessionHanding | undefined): void {
    const s = this.#must(id);
    if (handing !== undefined && (s.copy || s.driver !== undefined || s.view.status !== "stopped")) throw new ContractError("conflict", `session ${id} isn't stopped here`);
    this.#writeMeta(s, { handing });
    this.#emitView(s);
  }

  /** A session the person started here from another of their computers: this one keeps it, and that one has its copy. */
  keepHere(id: string, start: string): void {
    const s = this.#must(id);
    if (this.#computer === undefined || s.copy) throw new ContractError("conflict", `session ${id} isn't this environment's`);
    this.#writeMeta(s, { kept: { by: this.#computer, move: start } });
    this.#emitView(s);
  }

  /** The other side of that start: the copy here of a session just begun on `o.by`, which keeps it. */
  follow(view: SessionView, meta: HandedMeta, records: SessionRecord[], o: { from: string; by: string; start: string }): void {
    const was = this.#sessions.get(view.id);
    if (was !== undefined && !was.copy) throw new ContractError("conflict", `session ${view.id} is there already`);
    try {
      // (The other computer may have sent it by itself before its answer came.)
      if (was === undefined) this.ingest(view, records, { from: o.from, late: false, arriving: true });
      this.#writeMeta(this.#must(view.id), { ...Object.fromEntries(HANDED_META.map((k) => [k, meta[k]])), arriving: undefined, kept: { by: o.by, move: o.start }, computer: o.by });
      this.#emitView(this.#must(view.id));
    } catch (err) {
      const s = this.#sessions.get(view.id);
      if (s?.meta.arriving !== undefined) { this.forget(view.id); this.#removeFiles(s.meta); }
      throw err;
    }
  }

  /** The other computer has it: here it is that one's copy from now on. */
  handOver(id: string, root: string): void {
    const s = this.#must(id);
    const { handing } = s.meta;
    if (handing === undefined) throw new ContractError("conflict", `session ${id} isn't being handed over`);
    this.#writeMeta(s, { ...withMoved(s.meta, handing.moved), handing: undefined, kept: { by: handing.to, move: handing.move }, computer: handing.to, root });
    s.copy = true;
    s.stopping = false;
    delete s.stopReason;
    this.#emitView(s);
  }

  /** A session kept here whose agent moved: where what it had lies now. */
  addMoved(id: string, moved: Moved): void { const s = this.#must(id); this.#writeMeta(s, withMoved(s.meta, moved)); }
  movedOf(id: string): readonly Moved[] | undefined { return this.#sessions.get(id)?.meta.moved; }

  /** A session handed over to this computer: its records first, as a copy, and only when all are here is it this computer's.
   *  Stopped, as it was let go: what its agent hears, or a message, starts it on its saved conversation. */
  async arrive(view: SessionView, meta: HandedMeta, records: SessionRecord[], o: { from: string; move: string; root: string; heard?: { label: string; text: string; later?: true; rests?: true } }): Promise<void> {
    if (this.#computer === undefined) throw new ContractError("refused", "This environment has no name yet.");
    const was = this.#sessions.get(view.id);
    if (was !== undefined && !was.copy) throw new ContractError("refused", `This session is on ${this.#computer} already.`);
    if (view.kind !== "coding" || view.bot !== undefined || view.parent !== undefined) throw new ContractError("invalid", "only a coding session of the person's own is handed over");
    try {
      for (let at = 0; at < records.length; at += ARRIVE_PAGE) {
        this.ingest(view, records.slice(at, at + ARRIVE_PAGE), { from: o.from, late: false, ...(was === undefined ? { arriving: true as const } : {}) });
        await new Promise<void>((r) => setTimeout(r, 0));
      }
      const s = this.#must(view.id);
      await this.#kept(s);
      if (this.#logOf(s).length !== records.length) throw new ContractError("refused", "The session's conversation didn't arrive whole.");
      const at = this.#clock.now();
      this.#writeMeta(s, {
        ...Object.fromEntries(HANDED_META.map((k) => [k, meta[k]])), arriving: undefined, handing: undefined, earlier: undefined,
        kept: { by: this.#computer, move: o.move, ...(o.heard === undefined ? {} : { heard: o.heard }) }, computer: this.#computer, root: o.root, ended: { status: "stopped", at, reason: "stopped" },
      }, "stopped");
      // A project is where its main session is.
      const about = s.meta.project?.id === view.id ? this.projects.get(view.id) : undefined;
      if (about !== undefined) this.#aboutProject(() => this.projects.put(view.id, { ...about, computer: this.#computer!, root: o.root, updatedAt: at }));
      s.copy = false;
      delete s.foreignTurn;
      this.#emitView(s);
      if (reports(s.meta)) this.#oweFromLog(s);
    } catch (err) {
      const s = this.#sessions.get(view.id);
      if (was === undefined && s?.meta.arriving !== undefined) { this.forget(view.id); this.#removeFiles(s.meta); }
      throw err;
    }
  }

  /** What a session's log says it still owes: this computer's to deliver from now on. */
  #oweFromLog(s: Hosted): void {
    const replay = new Replay(), log = this.#logOf(s);
    for (let from = 0; from < log.length; from += RESTATE_PAGE) for (const r of log.read(from, from + RESTATE_PAGE)) replay.apply(r);
    s.owed.clear();
    for (const [id, owed] of replay.owed) s.owed.set(id, owed);
    this.#settleOwed(s);
  }

  /** Its agent has been told. */
  heard(id: string): void {
    const s = this.#must(id);
    if (s.meta.kept?.heard !== undefined) this.#writeMeta(s, { kept: { by: s.meta.kept.by, move: s.meta.kept.move } });
  }

  /** A session of its own, under `as`, from everything this computer holds of `id`. What it was granted isn't granted to the new
   *  one, and its use was counted already: its records are copies.
   *
   *  `upTo` (agents/beside.ts): only its first records, to the end of a turn; what waited in line then isn't the new one's. `root`:
   *  it works in another folder. `side`: a side chat of `id`, which begins with a log of its own and changes nothing. `version`: another
   *  version of the chat `id` is (`SessionView.chat.version`), so its name and its pin are the same. */
  duplicate(id: string, as: string, title: string | undefined, o: { upTo?: number; root?: string; side?: true; version?: NonNullable<SessionView["chat"]>["version"] } = {}): void {
    const s = this.#must(id);
    if (s.meta.private === true) throw new ContractError("refused", "A private chat has no side chats, copies or other versions.");
    this.#checkFormat(as, s.meta.bot);
    if (this.#computer === undefined || this.#sessions.has(as)) throw new ContractError("conflict", `session ${as} is there already`);
    const { kept: _k, handing: _h, arriving: _a, earlier: _e, owes: _o, ended: _n, pinned: _p, label: _l, under: _r, title: _t, titleBy: _b, awake: _w, unread: _u, seen: _s, suggestion: _g, commands: _c, ...rest } = structuredClone(s.meta);
    const at = this.#clock.now();
    const apart = o.upTo !== undefined || o.side === true;
    if (apart) {
      // A new session of the person's own: not its project's member, and nothing of what was done with the first one since.
      for (const k of ["project", "reports", "archived", "archivedWhy", "organizedAt", "tasksClearedAt", "wroteBy", "linkedPrs", "watchedPrs", "watchedSessions", "idleNotices"] as const) delete rest[k];
      Object.assign(rest, { startedAt: at, startedBy: { kind: "user" } });
    }
    if (o.root !== undefined) { rest.root = o.root; delete rest.workBranches; }
    // A copy of a project's main session leads nothing, and isn't its own member.
    if (rest.project?.id === id) delete rest.project;
    if (rest.chat !== undefined) rest.chat = o.version === undefined ? {} : { version: o.version };
    const same = o.version === undefined ? {} : { ...(s.meta.title === undefined ? {} : { title: s.meta.title, titleBy: s.meta.titleBy }), ...(s.meta.pinned === true ? { pinned: true } : {}), ...(s.meta.label === undefined ? {} : { label: s.meta.label }) };
    if (o.side === true) Object.assign(rest, { sideOf: id, level: "read-only", branchOf: undefined });
    else if (o.upTo !== undefined) rest.branchOf = id;
    const meta: SessionMeta = { ...rest, computer: this.#computer, id: as, ...same, ...(title === undefined ? {} : { title, titleBy: "user" as const }), kept: { by: this.#computer, move: as }, ended: { status: "stopped", at, reason: "stopped" } };
    const file = new SessionLogFile(sessionLogPath(this.#home, meta.bot, as), as, this.#warn);
    file.load();
    const from = this.#logOf(s);
    const end = o.side === true ? 0 : Math.min(o.upTo ?? from.length, from.length);
    const pins = meta.pins?.filter((p) => p < end);
    if (pins === undefined || pins.length === 0) delete meta.pins; else meta.pins = pins;
    const read = function* () { for (let n = 0; n < end; n += RESTATE_PAGE) yield* from.read(n, Math.min(n + RESTATE_PAGE, end)); };
    const waited = new Set<number>();
    const replay = new Replay();
    if (apart) {
      for (const r of read()) replay.apply(r);
      for (const q of [...replay.queue, ...replay.pending]) waited.add(q.seq);
    }
    const nothing = (r: SessionRecord): SessionRecord => ({ type: "driver", event: { type: INPUTS_DROPPED_EVENT, orders: [] }, seq: r.seq, sessionId: r.sessionId, ts: r.ts });
    for (const r of read()) file.append(renamed(copied(waited.has(r.seq) ? nothing(r) : r, false, this.#computer), id, as), { durable: false });
    if (apart) {
      const add = (body: SessionRecordBody) => file.append({ ...body, seq: file.length, sessionId: as, ts: at } as SessionRecord, { durable: false });
      const orders = [...replay.queue, ...replay.pending].map(orderOf);
      if (orders.length > 0) add({ type: "driver", event: { type: INPUTS_DROPPED_EVENT, orders } });
      for (const owed of replay.owed.keys()) add({ type: "driver", event: { type: OWED_DONE_EVENT, id: owed } });
      add({ type: "status", status: "stopped" });
    }
    // The lines of what its records' steps changed; without them they still say which files. A side chat has none of those records.
    if (o.side !== true) void copyEditLines(this.#home, id, as).catch(() => {});
    writeJsonAtomic(sessionMetaPath(this.#home, meta.bot, as), meta);
    const made = this.#hosted(meta, file);
    made.view = viewOfMeta(meta, "stopped", at);
    this.#sessions.set(as, made);
    this.#graphAdd(made);
    this.#restate(made, at);
  }

  #must(id: string): Hosted {
    const s = this.#sessions.get(id);
    if (s === undefined) throw missing(this, id);
    return s;
  }

  #writeMeta(s: Hosted, patch: Partial<SessionMeta>, status = s.view.status): void {
    const next = Object.fromEntries(Object.entries({ ...s.meta, ...patch }).filter(([, v]) => v !== undefined)) as unknown as SessionMeta;
    writeJsonAtomic(sessionMetaPath(this.#home, next.bot, next.id), next);
    s.meta = next;
    s.view = viewOfMeta(next, status, s.view.updatedAt, status === s.view.status ? s.view.failure : undefined);
  }

  #removeFiles(meta: SessionMeta): void {
    rmSync(sessionLogPath(this.#home, meta.bot, meta.id), { force: true });
    rmSync(sessionMetaPath(this.#home, meta.bot, meta.id), { force: true });
  }

  /** How many records of the session's log may be told of (`history`). */
  length(id: string): number {
    const s = this.#sessions.get(id);
    if (!s) throw missing(this, id);
    return this.#logOf(s).told;
  }

  /** Starts what waits in every session the gate (`mayStart`) now lets through: call it when the gate opens. */
  resume(): void {
    for (const s of this.#sessions.values()) this.#pump(s);
  }

  /** Who a session is when it calls something (§5.4 "The caller"): a side thread and a background agent carry their
   *  bot, from their own meta or else their parent's. */
  callerOf(id: string): Extract<Caller, { kind: "session" }> {
    const s = this.#sessions.get(id);
    if (!s) throw missing(this, id);
    const bot = s.meta.bot ?? (s.meta.parent === undefined ? undefined : this.#sessions.get(s.meta.parent)?.meta.bot);
    return { kind: "session", sessionId: id, sessionKind: s.meta.kind, ...(bot === undefined ? {} : { bot }) };
  }

  /** What started the session's running turn, if one runs. */
  turnOrigin(id: string): TurnOrigin | undefined {
    return this.#sessions.get(id)?.running?.origin;
  }

  /** What started the turn it runs now, or undefined between turns. */
  turnInput(id: string): TurnInput | undefined {
    return this.#sessions.get(id)?.running?.start.input;
  }

  /** What the turn it runs now began with and what came into it since, in order; none between turns. `sentOffBy`: what the turn had been asked when that
   *  call sent an agent off, which may work on long after it, beside turns about something else. */
  turnInputs(id: string, sentOffBy?: string): TurnInput[] {
    const s = this.#sessions.get(id), kept = sentOffBy === undefined ? undefined : s?.sentOff?.get(sentOffBy.slice(0, 128));
    return kept ?? (s?.running === undefined ? [] : [s.running.start, ...s.running.folds.handed()].map((i) => i.input));
  }

  /** How many inputs wait for the session's next turn (held by the pause, the lease, the update gate, or a turn). */
  waiting(id: string): number {
    return this.#sessions.get(id)?.queue.length ?? 0;
  }

  /** Whether a message of the person's waits here to be answered: in line, or handed to a turn that runs and wasn't begun by it. */
  userWaits(id: string): boolean {
    const s = this.#sessions.get(id);
    return s !== undefined && [...s.queue, ...(s.running === undefined ? [] : [...s.running.folds.handed(), ...s.running.folds.unclaimed()])].some((i) => i.input.from === "user");
  }

  /** Whether the session is compacting now: between turns (`compact`) or inside one (the runtime's own). */
  isCompacting(id: string): boolean {
    const s = this.#sessions.get(id);
    return s !== undefined && (s.compacting !== undefined || s.turnCompaction);
  }

  /** Whether the session is being compacted at the person's word or by itself, or will be as its turn ends. */
  compactingOf(id: string): "now" | "waits" | undefined {
    return this.isCompacting(id) ? "now" : (this.#sessions.get(id)?.deferredCompact.length ?? 0) > 0 ? "waits" : undefined;
  }

  /** Compacts the session (§6.3). While it is idle, the driver compacts now and what arrives meanwhile waits; a
   *  cache-timed one gives way to the user's message or interrupt (`dropped`). While a turn runs, a cache-timed one is
   *  `skipped` (the turn refreshes the cache), and a forced one runs as the turn ends, before what waits. */
  async compact(id: string, reason: CompactReason): Promise<CompactOutcome> {
    // The person's word to a stopped agent takes it up again, as a message of theirs does.
    const stopped = this.#sessions.get(id);
    if (reason === "user" && stopped !== undefined && stopped.meta.handing === undefined && this.#resumable(stopped)) await this.#resume(stopped);
    const s = this.#live(id);
    const driver = s.driver;
    if (!driver || !canCompact(driver)) return "unsupported";
    if (s.compacting) return s.compacting.done;
    // Paused, or not this computer's to run: nothing compacts until it may start turns again.
    if (!this.#gateOpen(s)) return "skipped";
    if (s.releasing || s.running?.stoppedByUser) return "skipped";
    if (s.running) {
      if (reason === "cache") return "skipped";
      return new Promise((resolve) => s.deferredCompact.push({ reason, resolve }));
    }
    // Something already waits for a turn: it runs first, and refreshes the cache as it does.
    if (reason === "cache" && s.queue.length > 0) return "skipped";
    return this.#runCompaction(s, driver, reason);
  }

  /** After this computer took a session over (§6.4 "Fencing the old main"): the turn another computer started and its
   *  log never ended is ended `interrupted`, and each of its tool calls with no result gets one saying the call may
   *  have run on that computer. Nothing is run again. The host does this itself before it starts the session's next
   *  turn here; the bot service calls it as the lease arrives, so clients see it at once. How many calls it marked. */
  catchUp(id: string): number {
    const s = this.#sessions.get(id);
    if (!s) throw missing(this, id);
    return this.#catchUp(s);
  }

  // -----------------------------------------------------------------------------------------------
  // Routing
  // -----------------------------------------------------------------------------------------------

  /** Whether this computer runs the session: always, but for a bot's main conversation the lease puts elsewhere. */
  #runHere(s: Hosted): boolean {
    return s.meta.kind !== "bot" || this.#runsHere === undefined || this.#runsHere(this.#viewOf(s));
  }

  #gateOpen(s: Hosted): boolean {
    return this.#mayStart === undefined || this.#mayStart(this.#viewOf(s));
  }

  #catchUp(s: Hosted): number {
    const foreign = s.foreignTurn;
    if (foreign === undefined || s.running || isEnded(s.view.status)) return 0;
    const log = this.#logOf(s);
    const tail = log.read(Math.max(0, log.length - CATCH_UP_SCAN_MAX), log.length);
    let start = -1;
    for (let i = tail.length - 1; i >= 0; i--) {
      if (tail[i]!.type === "turn_ended") break;
      if (tail[i]!.type === "turn_started") {
        start = i;
        break;
      }
    }
    const open = new Map<string, string>();
    if (start >= 0) for (const r of tail.slice(start + 1)) if (r.type === "driver") trackCall(open, r.event);
    for (const [callId, said] of open) {
      if (callId.startsWith(REPLY_KEY)) {
        if (!this.#tryRecord(s, { type: "driver", event: openReplyEnd(callId, said) })) return 0;
        continue;
      }
      if (!this.#tryRecord(s, { type: "driver", event: { type: "tool_result", callId, ...(said ? { parentCallId: said } : {}), output: interruptedCallOutput(foreign.on), isError: true, interrupted: true } })) return 0;
      s.closedCalls.add(callId);
    }
    if (!this.#tryRecord(s, { type: "turn_ended", end: { reason: "interrupted" } })) return 0;
    delete s.foreignTurn;
    // The status the other computer's turn left (copied with it) ends with that turn, as a restart's would.
    if (s.view.status === "prompting" || s.view.status === "cancelling" || s.view.status === "starting") this.#setStatus(s, "idle");
    return open.size;
  }

  /** Whether what arrives now waits behind a compaction: always behind a forced one, and behind a cache-timed one
   *  unless the user's message is dropping it. */
  #compactionHolds(s: Hosted): boolean {
    return s.compacting !== undefined && !(s.compacting.reason === "cache" && s.compacting.abort.signal.aborted);
  }

  #cancelDeferred(s: Hosted, outcome: "dropped" | "failed" = "dropped"): void {
    for (const request of s.deferredCompact.splice(0)) request.resolve(outcome);
  }

  #runCompaction(s: Hosted, driver: CompactingDriver, reason: CompactReason): Promise<CompactOutcome> {
    const abort = new AbortController();
    let settle!: (outcome: CompactOutcome) => void;
    const done = new Promise<CompactOutcome>((resolve) => {
      settle = resolve;
    });
    // Let a cooperative driver wind down first. A driver going away, or one that never answers Stop,
    // cannot keep the session busy or write into a later turn.
    let grace: ReturnType<Clock["setTimeout"]> | undefined;
    const finish = (outcome: CompactOutcome) => {
      if (s.compacting?.abort !== abort) return;
      if (grace !== undefined) this.#clock.clearTimeout(grace);
      const preTokens = s.compacting.preTokens;
      delete s.compacting;
      this.#tryRecord(s, { type: "driver", event: { type: "compaction", phase: "ended", reason, outcome, ...(outcome === "compacted" && preTokens !== undefined ? { preTokens } : {}) } });
      if (!s.stopping && !s.releasing && !isEnded(s.view.status)) {
        this.#setStatus(s, "idle");
        this.#pump(s);
      }
      this.#out(s, () => settle(outcome), () => settle(outcome));
    };
    const drop = () => finish("dropped");
    abort.signal.addEventListener("abort", () => { grace = this.#clock.setTimeout(drop, INTERRUPT_GRACE_MS); }, { once: true });
    s.compacting = { reason, abort, done, drop };
    this.#tryRecord(s, { type: "driver", event: { type: "compaction", phase: "started", reason } });
    this.#setStatus(s, "prompting");
    void Promise.resolve()
      .then((): Promise<Compacted> | Compacted => abort.signal.aborted ? { compacted: false } : driver.compact({ reason, signal: abort.signal }))
      .then(
        (r): CompactOutcome => {
          if (s.compacting?.abort === abort) for (const row of r.spent ?? []) this.#tryRecord(s, { type: "driver", event: { ...row } });
          if (s.compacting?.abort === abort && r.compacted && r.fill !== undefined) this.#keepContext(s, r.fill);
          return r.compacted ? "compacted" : abort.signal.aborted ? "dropped" : r.nothing === true ? "nothing" : "failed";
        },
        (err: unknown): CompactOutcome => {
          if (abort.signal.aborted) return "dropped";
          this.#warn(`session ${s.meta.id}: compacting failed: ${errorText(err)}`);
          return "failed";
        },
      )
      .then(finish)
      .catch((err: unknown) => this.#warn(`session ${s.meta.id}: ending a compaction failed: ${errorText(err)}`));
    return done;
  }

  /** The runtime's own compaction inside a turn (§6.3): while it runs, the user's message waits to interrupt. */
  #trackTurnCompaction(s: Hosted, event: { type: string; [key: string]: unknown }): void {
    if (event.type !== "compaction") return;
    if (event["phase"] === "started" && event["reason"] === "full") s.turnCompaction = true;
    else if (event["phase"] === "ended" && s.turnCompaction) {
      s.turnCompaction = false;
      if (s.interruptAfterCompaction) {
        s.interruptAfterCompaction = false;
        void this.#interruptStep(s);
      }
    }
  }

  #live(id: string): Hosted {
    const s = this.#sessions.get(id);
    if (!s) throw missing(this, id);
    if (isEnded(s.view.status) || s.stopping) {
      const why = isEnded(s.view.status) ? this.endedWhy(id) : `it is stopping (${s.stopReason ?? "stopped"})`;
      throw new ContractError("closed", `session ${id} has ended${why === undefined ? "" : `: ${why}`}`);
    }
    return s;
  }

  #accept(s: Hosted, input: TurnInput): { disposition: Disposition; seq: number } {
    if (!s.running) {
      const startsNow = s.driver !== undefined && !s.releasing && s.queue.length === 0 && this.#gateOpen(s) && !this.#compactionHolds(s);
      const disposition: Disposition = startsNow ? "turn" : "queued";
      const record = this.#record(s, { type: "input", input, disposition });
      if (input.from === "user") rememberClientId(s.clientIds, input.clientMessageId, { seq: record.seq, disposition });
      enqueue(s.queue, { seq: record.seq, input }, false);
      const waits = startsNow || input.from !== "user" || s.meta.kind !== "bot" ? undefined : this.#waits?.(this.#viewOf(s));
      if (waits !== undefined) this.#tryRecord(s, { type: "driver", event: { type: "continuity_warning", threadId: s.meta.id, ...waits } });
      this.#pump(s);
      if (!startsNow && input.from === "user") void this.#tryNow?.(this.#viewOf(s)).catch(() => {});
      return { disposition, seq: record.seq };
    }
    if (input.from !== "user" && s.driver?.canFold && !(input.from === "routine" && input.wakes !== undefined) && !(input.from === "notice" && input.ping === "wait")) {
      const record = this.#record(s, { type: "input", input, disposition: "folded" });
      this.#fold(s, s.running, { seq: record.seq, input });
      return { disposition: "folded", seq: record.seq };
    }
    const record = this.#record(s, { type: "input", input, disposition: "queued" });
    if (input.from === "user") rememberClientId(s.clientIds, input.clientMessageId, { seq: record.seq, disposition: "queued" });
    enqueue(s.queue, { seq: record.seq, input }, false);
    return { disposition: "queued", seq: record.seq };
  }

  /** The person's message steered into an agent's running turn (`SessionDriver.steer`): recorded as joining it (`folded`; it is
   *  never handed to the turn's folds, which the driver doesn't read, so nothing puts it back at the turn's end). What the agent
   *  answers decides the rest, once: taken, nothing more; refused (it took nothing), put in line for the next turn, which
   *  the conversation shows as waiting; no answer, never sent again, and marked not delivered with why. */
  #steer(s: Hosted, driver: SessionDriver, input: UserInput): { disposition: Disposition; seq: number } {
    const record = this.#record(s, { type: "input", input, disposition: "folded" });
    rememberClientId(s.clientIds, input.clientMessageId, { seq: record.seq, disposition: "folded" });
    this.#handOver(s, driver, { seq: record.seq, input });
    return { disposition: "folded", seq: record.seq };
  }

  /** The message to the agent, and what its answer means for it. */
  #handOver(s: Hosted, driver: SessionDriver, item: QueueItem & { input: UserInput }): void {
    const during = s.running;
    /** Not sent when the turn it was for ended before the drive had it: it took nothing. */
    let sent = false;
    void new Promise<"delivered" | "refused" | "unclear">((done) => this.#out(s, () => {
      if (s.running !== during || s.driver !== driver) return done("refused");
      sent = true;
      driver.steer!(item.input).then(done, () => done("unclear"));
    }))
      .then((outcome) => {
        if (outcome === "delivered" || (sent && s.driver !== driver) || s.stopping || isEnded(s.view.status)) return;
        if (outcome === "refused") {
          // The person stopped that turn: what they said into it isn't begun by itself either.
          if (during?.stoppedByUser === true) return this.#dropItems(s, [item], STOPPED_BEFORE_RUN_WHY);
          this.#putBack(s, [item]);
          this.#emitView(s);
          if (!s.running) this.#pump(s);
          return;
        }
        this.#dropItems(s, [item], STEER_UNCLEAR_WHY);
      })
      .catch((err: unknown) => this.#warn(`session ${s.meta.id}: a message steered into its turn wasn't settled: ${errorText(err)}`));
  }

  /** A note, or a posted routine result in a bot's main conversation (no `notify`): it never starts a turn. */
  #post(s: Hosted, input: DeliveredInput): { disposition: Disposition; seq: number } {
    const running = s.running;
    if (running && s.driver?.canFold) {
      const disposition: Disposition = input.from === "note" ? "note" : "folded";
      const body: InputBody = { type: "input", input, disposition, ...(disposition === "note" ? { joined: true as const } : {}) };
      const record = this.#record(s, body);
      this.#fold(s, running, { seq: record.seq, input });
      return { disposition, seq: record.seq };
    }
    const waits = running !== undefined && s.driver?.keepsNotes?.() === true;
    const record = this.#record(s, { type: "input", input, disposition: "note", ...(waits ? { waits: true as const } : {}) });
    if (!running || waits) s.pending.push({ seq: record.seq, input });
    // A driver that can't fold never gets a note given while it works: recorded as not delivered (clients show it so).
    else this.#tryRecord(s, { type: "driver", event: { type: INPUTS_DROPPED_EVENT, orders: [record.seq], why: UNFOLDED_NOTE_WHY, owed: [] } }, true);
    return { disposition: "note", seq: record.seq };
  }

  async #interruptStep(s: Hosted): Promise<void> {
    const running = s.running;
    if (!running) return;
    this.#setStatus(s, "cancelling");
    running.abort.abort("interrupted");
    this.#approvals?.withdrawSession(s.meta.id);
    // One that waits for the drive hasn't reached its agent: it ends instead of beginning (`#run`).
    if (s.driver && running.begun === true) await this.#bounded(s, s.driver, (d) => d.interrupt(), "interrupt");
    // A driver ends its turn when it stops; one that never does is cut loose, and its late end is ignored.
    if (s.running === running) {
      this.#clock.setTimeout(() => {
        if (s.running !== running) return;
        this.#warn(`session ${s.meta.id}: its driver didn't end the interrupted turn; ending it`);
        this.#ended(s, running, { reason: "interrupted" });
      }, INTERRUPT_GRACE_MS);
    }
  }

  /** Starts the next queued turn when none runs and a driver is attached. */
  #pump(s: Hosted): void {
    const driver = s.driver;
    if (s.running || !driver || s.releasing || s.stopping || isEnded(s.view.status) || s.compacting !== undefined) return;
    if (!this.#gateOpen(s)) return;
    // A turn another computer left open is ended before this computer starts one (a takeover).
    if (s.foreignTurn !== undefined) {
      this.#catchUp(s);
      if (s.foreignTurn !== undefined) return;
    }
    // A compaction asked for while the last turn ran goes before what waits (a driver reattached since that can't
    // compact answers `unsupported`).
    for (let deferred = s.deferredCompact.shift(); deferred !== undefined; deferred = s.deferredCompact.shift()) {
      if (!canCompact(driver)) {
        deferred.resolve("unsupported");
        continue;
      }
      void this.#runCompaction(s, driver, deferred.reason).then(deferred.resolve);
      return;
    }
    if (s.queue.length === 0) return;
    const first = s.queue[0]!;
    const { seq: inputSeq, input } = first;
    const origin = originOf(input);
    // The turn's start is recorded before anything changes: if the disk refuses it, the input stays first in line.
    const acks = driver.acksInputs === true;
    // The notes waiting for it are handed to it at its start (below) by a driver that folds.
    // One that keeps them takes them as it sends the turn's input to its agent; those it didn't take wait on (`#ended`).
    const keeps = !driver.canFold && driver.keepsNotes?.() === true;
    const takes = [orderOf(first), ...(driver.canFold || keeps ? s.pending.map(orderOf) : [])];
    const started: TurnStartedBody = { type: "turn_started", origin, inputSeq, ...(this.#computer === undefined ? {} : { on: this.#computer }), ...(acks ? { acks: true as const } : {}), takes, ...(driver.tellsSent === true ? { tellsSent: true as const } : {}) };
    let startedSeq = -1;
    try {
      startedSeq = this.#record(s, started).seq;
    } catch (err) {
      this.#warn(`session ${s.meta.id}: a turn_started record wasn't written: ${errorText(err)}`);
    }
    if (startedSeq < 0) {
      if (s.retry === undefined && s.log?.broken === undefined) {
        s.retry = this.#clock.setTimeout(() => {
          delete s.retry;
          this.#pump(s);
        }, PUMP_RETRY_MS);
      }
      return;
    }
    s.queue.shift();
    delete s.lastEnded;
    s.turnCompaction = false;
    s.interruptAfterCompaction = false;
    const running: Running = { origin, abort: new AbortController(), folds: new FoldChannel(), openCalls: new Map(), start: { ...first }, acks, taken: 0, sent: new Set(), startedSeq, ...(s.reply !== undefined ? { times: new TurnTimes(() => this.#clock.now()) } : {}) };
    s.running = running;
    delete s.mirrored;
    const pending = driver.canFold ? s.pending : [];
    if (keeps) running.notes = s.pending;
    // A driver that can't fold is never handed the notes that waited: dropped, recorded so (clients show them not delivered),
    // their senders told.
    if (!driver.canFold && !keeps && s.pending.length > 0) this.#dropItems(s, s.pending, UNFOLDED_NOTE_WHY);
    s.pending = [];
    for (const note of pending) running.folds.emit(note);
    this.#setStatus(s, "prompting");
    const ctl: TurnControl = {
      origin,
      signal: running.abort.signal,
      onFold: (fn) => running.folds.subscribe(fn),
      ...(keeps ? { takeNotes: () => (running.notes?.splice(0) ?? []).map((n) => structuredClone(n.input)) } : {}),
      takeStopped: () => this.#takeCut(s, running),
      record: (event) => this.#recordDriver(s, running, event),
      written: (tokens) => {
        if (s.running !== running || !Number.isInteger(tokens) || tokens <= 0 || tokens === running.written) return;
        running.written = tokens;
        this.#emitView(s);
      },
      inputsTaken: (count) => {
        if (!running.acks || typeof count !== "number" || !Number.isFinite(count)) return;
        // After a release or an engine stop recorded the turn's end: what the model took meanwhile comes back out of line.
        if (s.running !== running) return this.#lateTaken(s, running, count);
        // Never more than it was handed (the start and the folds), and never down.
        const n = Math.min(Math.floor(count), 1 + running.folds.handed().length);
        if (n <= running.taken) return;
        running.taken = n;
        // Durable: a restart puts back only what this doesn't count.
        this.#tryRecord(s, { type: "driver", event: { type: INPUTS_TAKEN_EVENT, count: n } }, true);
      },
      inputsSent: (which) => {
        if (driver.tellsSent !== true || s.running !== running) return;
        const given = [running.start, ...running.folds.handed()];
        const orders = which.flatMap((n) => given[n - 1] ?? []).map(orderOf).filter((order) => !running.sent.has(order));
        if (orders.length === 0) return;
        for (const order of orders) running.sent.add(order);
        // (Not waited for on the disk: nothing but the mark hangs on it.)
        this.#tryRecord(s, { type: "driver", event: { type: INPUTS_SENT_EVENT, orders } });
      },
    };
    const begin = (): void => void Promise.resolve()
      .then(() => driver.turn(this.#named(s, running.start), ctl))
      .then(
        (end) => this.#completed(s, running, end),
        (err: unknown) => this.#completed(s, running, { reason: "failed", failure: "error", text: errorText(err) }),
      )
      .catch((err: unknown) => this.#warn(`session ${s.meta.id}: ending a turn failed: ${errorText(err)}`));
    // The agent begins once the drive holds the message and the turn's start.
    this.#out(s, () => {
      if (s.running !== running || s.stopping || s.releasing) return;
      if (running.abort.signal.aborted) void this.#completed(s, running, { reason: "interrupted" });
      else {
        running.begun = true;
        begin();
      }
    });
  }

  /** An input as its driver gets it: the person's to a bot with its message's id. */
  #named(s: Hosted, item: QueueItem): TurnInput {
    const input = structuredClone(item.input);
    if (s.meta.kind !== "bot" || input.from !== "user") return input;
    const r = this.#logOf(s).read(orderOf(item), orderOf(item) + 1)[0];
    return r === undefined ? input : { ...input, id: messageIdOf(r) };
  }

  /** Records each still-open call as interrupted (the core's own result) and remembers it closed. A subagent its call
   *  started ends failed with it. */
  #closeOpenCalls(s: Hosted, open: Map<string, string>): void {
    for (const [callId, said] of open) {
      if (callId.startsWith(REPLY_KEY)) {
        this.#tryRecord(s, { type: "driver", event: openReplyEnd(callId, said) });
        continue;
      }
      this.#tryRecord(s, { type: "driver", event: { type: "tool_result", callId, ...(said ? { parentCallId: said } : {}), output: interruptedCallOutput(), isError: true, interrupted: true } });
      s.closedCalls.add(callId);
      if (this.graph.has(s.meta.id)) this.graph.subagentEnded(s.meta.id, callId, "failed");
    }
    open.clear();
  }

  /** The blocking questions a stop, a release or a restart left open (nothing is parked on them any more): each is resolved
   *  "aborted" with its cause, so "Needs you" stops counting what nobody can answer. A bot's questions are not blocking (they
   *  stay open as cards until the person answers or skips them), so a bot's are left. */
  #closeOpenQuestions(s: Hosted): void {
    if (s.meta.kind === "bot") return;
    for (const [callId, asked] of [...s.questions]) {
      // A finished plan waits for the person as long as the session plans: started after a restart, it reaches the agent as their message.
      if (s.meta.planning !== undefined && planOf(asked) !== undefined) continue;
      this.#tryRecord(s, { type: "driver", event: { type: "question_resolved", callId, answers: {}, by: "aborted", cause: "engine-stopped" } });
    }
  }

  /** A subagent the session's agent reported (§9.5 "Subagents"): the driver marks the call that started it
   *  (`subagentOfEvent`); its end is that call's end. */
  #trackSubagent(s: Hosted, event: { type: string; [key: string]: unknown }, at: number): void {
    if (!this.graph.has(s.meta.id)) return;
    const row = subagentOfEvent(event, at);
    if (row !== undefined) {
      this.#keepSentOff(s, row.id);
      try {
        this.graph.subagent(s.meta.id, row);
      } catch (err) {
        this.#warn(`session ${s.meta.id}: a subagent row wasn't kept: ${errorText(err)}`);
      }
      return;
    }
    const end = subagentEndOf(event);
    if (end !== undefined) this.graph.subagentEnded(s.meta.id, end.id, end.state, at);
  }

  /** What the turn had been asked as the agent `by` was sent off (once: a later word on it changes nothing). `of`: what it goes back to, whose request is its own.
   *  Those of a session whose agents have all ended are let go as the next is sent off: one that ended may have sent off another that goes on. */
  #keepSentOff(s: Hosted, by: string, of?: string): void {
    if (s.sentOff?.has(by) === true) return;
    const on = this.graph.has(s.meta.id) && this.graph.fields(s.meta.id).subagents?.some((a) => a.state === "running") === true;
    if (!on && of === undefined && !this.tasks.list(s.meta.id).some((t) => t.id !== by && t.kind === "agent" && t.endedAt === undefined)) delete s.sentOff;
    (s.sentOff ??= new Map()).set(by, (of === undefined ? undefined : s.sentOff.get(of)) ?? this.turnInputs(s.meta.id));
  }

  /** A session joins the graph: who started it, as its meta says, and whether it has ended. Once per session. */
  #graphAdd(s: Hosted, rows?: readonly Replayed[]): void {
    const meta = s.meta;
    if (this.graph.has(meta.id)) return;
    // A child that was idle before the restart (its turn ended, nothing queued) is still idle: not waited for until its next turn.
    const idle = s.view.status === "idle" && s.queue.length === 0 && !s.running && !s.compacting;
    this.graph.started(meta.id, meta.kind, meta.startedBy ?? derivedStarter(meta), meta.bot, { ended: isEnded(s.view.status), quiet: true, idle });
    const away = new Set<string>();
    for (const r of rows ?? []) {
      this.#trackSubagent(s, r.event, r.ts);
      const sent = sentAway(r.event), end = subagentEndOf(r.event);
      if (sent !== undefined) away.add(sent);
      if (end !== undefined) away.delete(end.id);
    }
    // An agent in the background went with the engine that ran it.
    if (this.keptHere(meta.id)) for (const id of away) this.#subagentGone(s, id, true);
  }

  /** Titles kept in each session's meta, with who gave them. */
  #titleStore(): TitleStore {
    return {
      get: (id) => {
        const meta = this.#sessions.get(id)?.meta;
        return meta?.title === undefined ? undefined : { title: meta.title, by: meta.titleBy ?? "spawn" };
      },
      put: (id, title, by) => {
        const s = this.#sessions.get(id);
        if (s === undefined) return;
        try {
          s.meta = { ...s.meta, titleBy: by };
          if (!this.#patchMeta(s, { title })) writeJsonAtomic(sessionMetaPath(this.#home, s.meta.bot, s.meta.id), s.meta);
          this.#emitView(s);
        } catch (err) {
          this.#warn(`session ${id}: its title wasn't kept: ${errorText(err)}`);
        }
      },
    };
  }

  /** A code session's agent gave its first sign in a turn, or the turn ended with no title made meanwhile: one with no title is titled from its first
   *  message (fire and forget). While its first turn works, so a session has its name however long that is or whatever it waits for; never before the
   *  agent answers, or the title's own request would stand in the way of the answer the person waits for. */
  #titleFromFirst(s: Hosted): void {
    const titles = this.titles;
    if (titles === undefined || (s.meta.kind !== "coding" && s.meta.kind !== "agent") || s.meta.title !== undefined) return;
    let first: string | undefined;
    try {
      const log = this.#logOf(s);
      for (const r of log.read(0, Math.min(log.length, FIRST_MESSAGE_SCAN))) {
        if (r.type !== "input") continue;
        const input = r.input;
        if (input.from === "user" || input.from === "bot" || input.from === "session" || input.from === "agent") {
          first = input.text;
          break;
        }
      }
    } catch (err) {
      this.#warn(`session ${s.meta.id}: its first message wasn't read for a title: ${errorText(err)}`);
      return;
    }
    if (first === undefined) return;
    void titles.wanted({ session: s.meta.id, kind: s.meta.kind, ...(s.meta.model === undefined ? {} : { model: s.meta.model }), ...(s.meta.backend === undefined ? {} : { backend: s.meta.backend }), firstMessage: first }).catch(() => {});
  }

  /** The inputs of a turn that ends now that go back in line, in order: what no listener was handed, and, for a driver that
   *  says what its model took, every input past its count. The starting input goes back only when the turn was cut off
   *  (`interrupted`): a turn that ended on its own (or failed) answered it, and putting it back would run it again at once. */
  /** `o.start`: the turn's starting input too, when the model never took it (a stop: it is dropped with the rest, and its
   *  sender told it was not delivered). */
  #untaken(s: Hosted, running: Running, end: TurnEnd, o: { start?: boolean } = {}): QueueItem[] {
    const held = running.folds.unclaimed();
    if (end.held === true) return [running.start, ...running.folds.handed(), ...held].filter((i): i is QueueItem => i !== undefined);
    // (Without that word, one its agent was handed counts as taken; one whose turn still waited for the drive was never handed to anyone.)
    if (!running.acks && running.begun === true) return held;
    // Never an agent's or a coding session's: one cut off is never resumed by itself (its report says so).
    // A routine's report goes back however the turn ended that didn't take it: it waits for the bot's next one (`#ended`).
    const start = o.start === true || (end.reason === "interrupted" && startGoesBack(s.meta.kind)) || isReport(running.start) ? running.start : undefined;
    const all = [start, ...running.folds.handed(), ...held];
    return all.slice(running.taken).filter((i): i is QueueItem => i !== undefined);
  }

  /** Puts inputs back in line, each recorded so (`requeues`: the record repeats an earlier one, so no client is shown it
   *  twice, and a restart keeps it): notes and posted routine results wait for the next turn, the rest get turns.
   *  `o.wait`: every one waits for the next turn (a turn the person stopped). */
  #putBack(s: Hosted, items: QueueItem[], o: { wait?: boolean } = {}): void {
    for (const item of items) {
      const waits = o.wait === true || waitsForTurn(item.input, s.meta.kind);
      let seq = item.seq;
      try {
        seq = this.#record(s, { type: "input", input: item.input, disposition: waits ? "note" : "queued", requeues: orderOf(item) }).seq;
      } catch (err) {
        this.#warn(`session ${s.meta.id}: recording a message put back in line failed: ${errorText(err)}`);
      }
      putBack(waits ? s.pending : s.queue, { seq, input: item.input, order: orderOf(item) });
    }
  }

  // A burst of completed members used to flush all reports in one microtask drain. Yield
  // between completions, without moving a single record past its durability boundary.
  #completed(s: Hosted, running: Running, end: TurnEnd): void | Promise<void> {
    if (!s.meta.project || s.releasing || s.stopping || this.#closed) return this.#ended(s, running, end);
    running.completed = end;
    const commit = this.#projectEnds.then(() => {
      if (s.running === running) blocking("project: finish turn and deliver report", () => this.#ended(s, running, end));
    });
    const pause = () => new Promise<void>((done) => setTimeout(done, 0));
    this.#projectEnds = commit.then(pause, pause);
    return commit;
  }

  #ended(s: Hosted, running: Running, end: TurnEnd): void {
    if (s.running !== running) return;
    // A release can arrive before the queued completion. Keep the actual answer.
    end = running.completed ?? end;
    // Its agent has heard of what was cut off once a turn that told it finished; one cut off, held or failed may never have reached it.
    if (running.toldCut !== undefined && (end.reason === "end_turn" || end.reason === "refusal")) {
      const told = running.toldCut;
      delete running.toldCut;
      this.#keepCommands(s, (s.meta.commands ?? []).filter((c) => c.cut !== true || !told.includes(c.id)));
    }
    // A reply held for its file checks lands first, with everything queued behind it: the turn's end after them.
    if (s.replyPending !== undefined) {
      const held = s.replyPending;
      void held.then(() => this.#ended(s, running, end));
      return;
    }
    // A turn the person stopped puts none of their own messages back (they stay in the conversation as sent, not run
    // again: the Stop holds), and what other sessions sent waits for the next turn instead of starting one.
    const stopped = running.stoppedByUser === true;
    const untaken = this.#untaken(s, running, end);
    const back = untaken.filter((i) => !stopped || i.input.from !== "user");
    running.folds.close();
    // A call still open when the turn ended (its agent stopped, or failed, without saying the call ended) ended with it:
    // recorded interrupted, so it never reads as running or as done.
    this.#closeOpenCalls(s, running.openCalls);
    // What the turn didn't take goes back in line before its end is recorded: a crash between the two leaves the turn
    // running in the log, and the next start puts back only what isn't back yet.
    const waits = (i: QueueItem): boolean => stopped && s.driver?.canFold === true || end.reason !== "interrupted" && isReport(i) && i === running.start;
    this.#putBack(s, back.filter((i) => !waits(i)));
    this.#putBack(s, back.filter(waits), { wait: true });
    this.#putBack(s, running.notes?.splice(0) ?? [], { wait: true });
    // The person's own messages of it the model never took: recorded not run, so the conversation says so.
    if (stopped) this.#dropItems(s, untaken.filter((i) => i.input.from === "user"), STOPPED_BEFORE_RUN_WHY);
    // An agent's report of this turn, owed before the turn's end is recorded (a crash between the two delivers it at the
    // next start): one per turn end, named by the turn's start, so a retry is taken once. A stop reports on its own.
    // A turn that ended by itself while a stop was on its way (it finished first) still reports, before the stop's own.
    const finishedFirst = s.stopping === true && (end.reason === "end_turn" || end.reason === "refusal");
    const fork = isForkedTask(s.meta), forkSays = fork ? this.#forkSays(s, end) : undefined, goesOn = fork && forkSays === undefined;
    if (end.held !== true && !goesOn && reportsTurns(s.meta, running.origin) && (!s.stopping || finishedFirst) && !isEnded(s.view.status)) {
      if (fork) this.#oweFork(s, stopReasonOf(end), { ...end, text: forkSays! });
      else this.#owe(s, this.#report(s, stopReasonOf(end), { ...end, text: this.#reportText(s, end) }, `${ENGINE_DELIVERY_PREFIX}report:${s.meta.id}:${running.startedSeq}`, this.#logOf(s).read(running.startedSeq, running.startedSeq + 1)[0]?.ts));
    }
    // An answer cut off (the person's Stop or next message, a failure): the bubbles there were stay in the conversation. Where
    // the engine goes away instead, the turn may run again and answer anew.
    if (s.reply !== undefined) {
      const said = s.reply.shown.trim();
      s.reply.reset();
      if (said !== "" && !s.releasing) this.#tryRecord(s, { type: "driver", event: { type: "assistant_message", threadId: "main", text: said, ...(s.meta.kind === "bot" ? { cutOff: true } : {}) } });
    }
    if (running.times !== undefined) this.#log(`session ${s.meta.id}: ${running.times.line(s.followers)}`);
    // If the disk refuses it, the turn has still ended, and a restart records it interrupted.
    this.#tryRecord(s, { type: "turn_ended", end });
    delete s.running;
    delete s.written;
    // A release's or an engine stop's late acks may still take what went back out of line.
    s.lastEnded = running.acks && s.releasing ? running : undefined;
    if (!s.stopping && !isEnded(s.view.status)) this.#titleFromFirst(s);
    s.turnCompaction = false;
    s.interruptAfterCompaction = false;
    if (s.stopping || isEnded(s.view.status)) return;
    if (s.releasing) {
      this.#setStatus(s, "idle");
      this.#settleOwed(s);
      return;
    }
    // A failed turn's cards have no turn left to answer (the broker's rule 7): they resolve cancelled.
    if (end.reason === "failed") this.#approvals?.cancelSession(s.meta.id);
    if (end.reason === "failed" && s.meta.kind === "bot") {
      // A bot's one conversation never ends (§6.3): the failed turn is recorded with why, and what waits runs next.
      this.#setStatus(s, "idle");
      this.#pump(s);
      return;
    }
    if (end.reason === "failed") {
      this.#cancelDeferred(s, "failed");
      // What waited is dropped, recorded so (a replay never brings it back), and each sender is told why.
      this.#dropWaiting(s, `its turn failed (${end.failure ?? "error"}${end.text === undefined || end.text === "" ? "" : `: ${end.text.slice(0, 300)}`})`);
      if (s.meta.kind === "coding" || s.meta.kind === "agent") {
        // A coding session stays open when its turn fails (a key missing, a provider's refusal, a dropped connection): its
        // error row shows, it is idle, and the next message starts a new turn. The failure stays on its view, so a feed reads
        // it stuck, until a turn ends well.
        this.#setStatus(s, "idle", end.failure ?? "error");
        this.#idleChild(s);
        this.#settleOwed(s);
        return;
      }
      const driver = s.driver;
      this.#setStatus(s, "failed", end.failure ?? "error");
      this.#settleOwed(s);
      // A run or a task that failed is over: what ran it goes, and the copy of the conversation it began with.
      if (s.meta.kind === "side-thread" && driver !== undefined) void this.#bounded(s, driver, (d) => d.stop(), "stop").catch((err: unknown) => this.#warn(`session ${s.meta.id}: its driver didn't end: ${errorText(err)}`));
      return;
    }
    this.#setStatus(s, "idle", s.view.failure === undefined ? undefined : null);
    this.#settleOwed(s);
    // A copy whose task is done has nothing more to do: what it left running ends with it.
    if (s.forkTold === true) { void this.stop(s.meta.id, "its task is done").catch((err: unknown) => this.#warn(`session ${s.meta.id}: it didn't end: ${errorText(err)}`)); return; }
    if (s.queue.length > 0 || s.deferredCompact.length > 0) {
      this.#pump(s);
      if (s.queue.length > 0 || s.running || s.compacting) return;
    }
    this.#idleChild(s);
  }

  /** The end of a copy's task, for its conversation: said once, however it ended, by one id for all of them. */
  #oweFork(s: Hosted, reason: AgentStopReason, end: Partial<TurnEnd>): void {
    if (s.forkTold === true) return;
    s.forkTold = true;
    let usage: TurnEnd["usage"];
    for (const u of [...this.history(s.meta.id, { written: true }).map((r) => (r.type === "turn_ended" ? r.end.usage : undefined)), end.usage]) if (u !== undefined) usage = { inputTokens: (usage?.inputTokens ?? 0) + u.inputTokens, outputTokens: (usage?.outputTokens ?? 0) + u.outputTokens };
    const { usage: _last, ...rest } = end;
    this.#owe(s, this.#report(s, reason, { ...rest, ...(usage === undefined ? {} : { usage }) }, `${ENGINE_DELIVERY_PREFIX}report:${s.meta.id}`, s.meta.startedAt));
  }

  /** What a copy's turn brings its conversation, undefined where its task goes on after it. */
  #forkSays(s: Hosted, end: TurnEnd): string | undefined {
    if (end.held === true) return undefined;
    if (end.reason === "interrupted") return `Cut off: ${s.releasing ? "MOSS stopped while it worked (a restart or a shutdown)" : "it was interrupted"}. ${FORK_NOT_RESUMED}${end.text ? `\n\n${end.text}` : ""}`;
    if (end.reason !== "end_turn") return end.text ?? "";
    const goesOn = s.queue.length > 0 || s.driver?.goesOn?.() === true;
    return this.#forkReport === undefined ? (goesOn ? undefined : end.text ?? "") : this.#forkReport(s.meta.id, end.text ?? "", goesOn);
  }

  /** The words of an agent's report: its final text, after a line saying it was cut off and why when it was. */
  #reportText(s: Hosted, end: Partial<TurnEnd>): string {
    if (end.reason !== "interrupted") return end.text ?? "";
    const why = s.releasing ? "MOSS stopped while it worked (a restart or a shutdown)" : "the person interrupted it";
    // Only what waits in line starts a turn: notes, and what a Stop set to wait, join the next one.
    const waiting = s.queue.length > 0;
    return `Cut off: ${why}. ${waiting ? "The cut turn was not resumed; a message waiting for it starts its next turn." : "It was not resumed; message it to go on."}${end.text === undefined || end.text === "" ? "" : `\n\n${end.text}`}`;
  }

  /** The files it showed since its last report, with their ids: whoever gets the report sends them on by those. */
  #filesShown(s: Hosted, text: string): string {
    const files = new Map<string, string>();
    for (const r of this.history(s.meta.id).toReversed()) {
      if (r.type !== "driver") continue;
      if (r.event.type === OWED_EVENT) break;
      if (r.event.type !== "reply_files" || !Array.isArray(r.event["files"])) continue;
      for (const f of (r.event["files"] as ReplyFile[]).toReversed()) if (typeof f.file === "string" && !text.includes(f.file)) files.set(f.file, f.name);
    }
    return files.size === 0 ? "" : `\n\nFiles it showed: ${[...files].reverse().slice(0, 40).map(([id, name]) => `${name} (${id})`).join(", ")}`;
  }

  /** A background agent's report to its bot (§9.3, S5 §8): to the session that started it, or its bot's main conversation
   *  when that one has ended. */
  #report(s: Hosted, stopReason: AgentStopReason, end: Partial<TurnEnd>, deliveryId: string, began?: number): Owed {
    const parent = s.meta.parent === undefined ? undefined : this.#sessions.get(s.meta.parent);
    const bot = s.meta.bot ?? parent?.meta.bot;
    // (Whoever hears it may run on another environment: it reads the transcript here.)
    const by = s.meta.project?.id ?? (s.meta.startedBy?.kind === "session" ? s.meta.startedBy.session : undefined);
    const main = bot !== undefined ? this.#sessions.get(mainSessionIdFor(bot)) ?? parent : by === undefined ? undefined : this.#sessions.get(by);
    const away = this.#computer !== undefined && main !== undefined && (this.#elsewhere(main) || !this.#runHere(main));
    return {
      to: this.#reportsAt(s.meta),
      ...(bot === undefined ? {} : { bot }),
      input: {
        from: "task-notification",
        agent: s.meta.id,
        backend: s.meta.backend ?? "unknown",
        stopReason: stopReason === "end_turn" && end.reason === "interrupted" ? "cancelled" : stopReason,
        // Capped: an agent's report is data its bot reads, never a way to fill its context; the whole is in its transcript.
        text: `${agentReportText(end.text ?? "")}${this.#filesShown(s, end.text ?? "")}`,
        ...(end.said === undefined ? {} : { said: agentReportText(end.said) }),
        // (A copy's work is in no file its bot reads: its report names what it left.)
        transcript: isForkedTask(s.meta) ? "" : ((path) => (away ? thereIn(this.#computer!, path) : path))(s.meta.kind === "coding" ? `agents/${s.meta.id}/acp.ndjson` : `bots/${pluginIdToSegment(bot ?? "bot")}/agents/${s.meta.id}/acp.ndjson`),
        ...(end.usage === undefined ? {} : { usage: { inputTokens: end.usage.inputTokens, outputTokens: end.usage.outputTokens } }),
        ...(began === undefined ? {} : { tookMs: Math.max(0, Math.round(this.#clock.now() - began)) }),
        deliveryId: deliveryId.slice(0, DELIVERY_ID_MAX),
      },
    };
  }

  waitsInLine(id: string, is: (input: TurnInput) => boolean): boolean {
    const s = this.#sessions.get(id);
    return s !== undefined && [...s.queue, ...s.pending].some((i) => is(i.input));
  }

  async rewordWaiting(id: string, is: (input: DeliveredInput) => boolean, to: (input: DeliveredInput) => DeliveredInput): Promise<boolean> {
    const s = this.#sessions.get(id);
    if (s === undefined || s.meta.handing !== undefined || this.#elsewhere(s) || !this.#runHere(s)) return false;
    for (const line of [s.queue, s.pending]) {
      const at = line.findLastIndex((q) => q.input.from !== "user" && is(q.input)), was = line[at];
      if (was === undefined) continue;
      const input = to(was.input as DeliveredInput), order = orderOf(was);
      // One record, the one of an input put back in line: a restart finds the new words in the old one's place.
      const { seq } = this.#record(s, { type: "input", input, disposition: line === s.pending ? "note" : "queued", requeues: order });
      line[at] = { ...was, seq, input, order };
      await this.#kept(s);
      return true;
    }
    return false;
  }

  owe(from: string, to: string, input: DeliveredInput & { deliveryId: string }): void {
    const s = this.#sessions.get(from);
    if (s === undefined) throw missing(this, from);
    this.#owe(s, { to, ...(s.meta.bot === undefined ? {} : { bot: s.meta.bot }), input });
    this.#settleOwed(s);
  }

  /** Records a delivery the session owes (durably, before it is tried); `#settleOwed` tries it. One already owed is kept. */
  #owe(s: Hosted, owed: Owed): void {
    if (owed.to === "" || s.owed.has(owed.input.deliveryId)) return;
    s.owed.set(owed.input.deliveryId, owed);
    this.#tryRecord(s, { type: "driver", event: { type: OWED_EVENT, to: owed.to, ...(owed.bot === undefined ? {} : { bot: owed.bot }), input: owed.input } }, true);
  }

  /** Tries every delivery the session owes, in the order owed. A refused one (the target can't be reached now, the disk)
   *  stays owed and is tried again after a wait that doubles up to `OWED_RETRY_MAX_MS`, and at the next start; one whose
   *  target and its bot's conversation are both gone is given up, logged. */
  #settleOwed(s: Hosted): void {
    // Only the computer that runs a session delivers what it owes: a synced copy's are the other computer's, and nothing is
    // ever written into a copy. A host that closed, or a session it let go of, delivers nothing more.
    if (s.owed.size === 0 || s.copy || this.#closed || !this.#sessions.has(s.meta.id)) return;
    if (s.owedBusy === true) {
      // Owed while a pass runs: that pass runs once more at its end.
      s.owedAgain = true;
      return;
    }
    s.owedBusy = true;
    s.owedAgain = false;
    void (async () => {
      let failed = false;
      const due = [...s.owed];
      // Nobody hears of a delivery before the drive holds that it is owed (a log the drive refused holds it no more: it goes out all the same).
      await this.#kept(s).catch(() => undefined);
      for (const [id, owed] of due) {
        if (!s.owed.has(id)) continue;
        if (this.#closed) break;
        // A stopped lead waits for an explicit message, as does a session that started this one. Its members stay live and keep
        // their original delivery ids on disk, including across restart, until it resumes.
        const lead = this.#sessions.get(owed.to);
        // Restoration, including one received from another environment, wakes these
        // deliveries. A stopped session still waits for an explicit resume.
        if (lead?.meta.archived || (lead === s && (s.stopping || isEnded(s.view.status)))) continue;
        if (lead !== undefined && (s.meta.project !== undefined ? s.meta.project.id === owed.to && lead.meta.project?.id === owed.to : s.meta.reports === true) &&
          (lead.stopping || this.#viewOf(lead).status === "stopped")) continue;
        if (owed.input.from === "notice" && id.startsWith(`${ENGINE_DELIVERY_PREFIX}approval:`) &&
            !this.#approvals?.pending?.().some((c) => c.session === s.meta.id)) {
          this.#owedDone(s, id, "approval no longer pending");
          continue;
        }
        // One that can't be read now may take it once it can be: it stays owed (and goes at once then, `#restored`).
        if (this.unsure(owed.to)) { failed = true; continue; }
        const target = this.#owedTarget(owed);
        if (target === undefined && this.#owedBot(owed) !== undefined && this.unsure(mainSessionIdFor(this.#owedBot(owed)!))) { failed = true; continue; }
        if (target === undefined) {
          this.#warn(`session ${s.meta.id}: its delivery ${id} has nowhere to go (${owed.to} and its bot's conversation are gone); given up`);
          this.#owedDone(s, id, "nowhere to go");
          continue;
        }
        // Taken already by a session that has ended since (its log says so, after a restart): done, never sent again.
        const ended = this.#sessions.get(target);
        if (ended !== undefined && this.#tookFromLog(ended, owed.input.deliveryId)) {
          this.#owedDone(s, id);
          continue;
        }
        try {
          await this.deliver(target, structuredClone(owed.input), { engine: true });
          this.#owedDone(s, id);
        } catch (err) {
          // A refusal that won't pass by trying again is final: given up, logged. So is the outbox's "Not delivered: <computer>
          // is off", which only a delivery it doesn't hold gets (the engine's notice to a sender there, never a report): it
          // never waits for that computer. Anything else (asleep, busy, the disk, no way to that computer yet) is tried again.
          const code = err instanceof ContractError ? err.code : undefined;
          if ((code !== undefined && FINAL_REFUSALS.has(code)) || isNotDeliveredOff(err)) {
            this.#warn(`session ${s.meta.id}: its delivery ${id} to ${target} was refused (${errorText(err)}); given up`);
            this.#owedDone(s, id, `refused: ${errorText(err).slice(0, 300)}`);
            continue;
          }
          failed = true;
          this.#warn(`session ${s.meta.id}: its delivery ${id} to ${target} wasn't taken yet: ${errorText(err)}`);
        }
      }
      s.owedBusy = false;
      // Something owed during this pass goes now, whatever else failed (that one waits its turn again).
      if (s.owedAgain === true) this.#settleOwed(s);
      else if (failed && s.owed.size > 0) this.#retryOwed(s);
      else if (s.owedRetry !== undefined) {
        this.#clock.clearTimeout(s.owedRetry.handle);
        delete s.owedRetry;
      }
    })().catch((err: unknown) => {
      s.owedBusy = false;
      this.#warn(`session ${s.meta.id}: delivering what it owes failed: ${errorText(err)}`);
    });
  }

  #stopOwedRetry(s: Hosted): void {
    if (s.owedRetry === undefined) return;
    this.#clock.clearTimeout(s.owedRetry.handle);
    delete s.owedRetry;
  }

  #retryOwed(s: Hosted): void {
    const wait = Math.min(OWED_RETRY_MAX_MS, s.owedRetry === undefined ? OWED_RETRY_MS : s.owedRetry.wait * 2);
    if (s.owedRetry !== undefined) this.#clock.clearTimeout(s.owedRetry.handle);
    const handle = this.#clock.setTimeout(() => {
      if (s.owedRetry?.handle === handle) s.owedRetry = { handle, wait };
      this.#settleOwed(s);
    }, wait);
    s.owedRetry = { handle, wait };
  }

  /** Where an owed delivery goes now: its session while it takes messages, else its bot's main conversation. */
  #owedTarget(owed: Owed): string | undefined {
    const to = this.#sessions.get(owed.to);
    if (to !== undefined && !to.stopping && !isEnded(to.view.status)) return owed.to;
    if (to !== undefined && (seenDelivery(to.deliveryIds, owed.input.deliveryId) !== undefined || this.#tookFromLog(to, owed.input.deliveryId))) return owed.to;
    const bot = this.#owedBot(owed);
    const main = bot === undefined ? undefined : this.#sessions.get(mainSessionIdFor(bot));
    return main === undefined ? undefined : main.meta.id;
  }
  #owedBot(owed: Owed): string | undefined {
    const to = this.#sessions.get(owed.to);
    return owed.bot ?? to?.meta.bot ?? (to?.meta.parent === undefined ? undefined : this.#sessions.get(to.meta.parent)?.meta.bot);
  }

  /** Whether an ended session's log holds a delivery (its own id or the link's): an ended session is restored without its
   *  log, so a delivery it took before a restart isn't in its remembered ids. Read once per session (`loggedIds`). */
  #tookFromLog(s: Hosted, id: string): boolean {
    if (!isEnded(s.view.status)) return false;
    if (s.loggedIds === undefined) {
      const ids = new Set<string>();
      try {
        for (const r of this.history(s.meta.id, { written: true })) {
          const d = r.type === "input" ? deliveryIdOf(r.input) : undefined;
          if (d !== undefined) { ids.add(d); ids.add(wireDeliveryId(d)); }
        }
      } catch (err) {
        this.#warn(`session ${s.meta.id}: its log wasn't read for what it took: ${errorText(err)}`);
      }
      s.loggedIds = ids;
    }
    return s.loggedIds.has(id) || s.loggedIds.has(wireDeliveryId(id));
  }

  /** `undeliverable`: why it was given up instead of delivered. */
  #owedDone(s: Hosted, id: string, undeliverable?: string): void {
    // A session the host let go of (`forget`) has nothing written after it.
    if (this.#sessions.get(s.meta.id) !== s) return;
    if (!s.owed.delete(id)) return;
    this.#tryRecord(s, { type: "driver", event: { type: OWED_DONE_EVENT, id, ...(undeliverable === undefined ? {} : { undeliverable }) } }, true);
    if (s.owed.size === 0 && s.meta.owes === true) {
      const { owes: _o, ...rest } = s.meta;
      try {
        writeJsonAtomic(sessionMetaPath(this.#home, rest.bot, rest.id), rest);
        s.meta = rest;
      } catch (err) {
        this.#warn(`session ${s.meta.id}: its meta wasn't updated: ${errorText(err)}`);
      }
    }
  }

  /** Drops what waits in the session's line (its turn failed, it is stopping): recorded, so a replay never brings it back,
   *  and each sender (another session, a bot's, an agent) is owed a message saying it was not delivered and why. The
   *  person's own messages and notes need none. */
  #dropWaiting(s: Hosted, why: string): void {
    const dropped = [...s.queue, ...s.pending];
    s.queue = [];
    s.pending = [];
    this.#dropItems(s, dropped, why);
  }

  /** Drops `dropped` from the session (already out of its line), recorded so. Another session's message owes its sender
   *  "Not delivered"; an agent's report and the engine's own notice, which have no sender to tell, go to the session's bot's
   *  main conversation (never dropped while that conversation can take them; the drop alone is recorded otherwise). */
  #dropItems(s: Hosted, dropped: readonly QueueItem[], why: string): void {
    if (dropped.length === 0) return;
    const name = s.meta.title === undefined ? s.meta.id : `${s.meta.title} (${s.meta.id})`;
    const owed: Owed[] = [];
    const sessionBot = this.#botOf(s);
    // (A copy's task that never began: its report says so, and it is no message that wasn't delivered.)
    const task = isForkedTask(s.meta) ? this.#logOf(s).read(0, 16).find((r) => r.type === "input")?.seq : undefined;
    for (const item of dropped) {
      if (task !== undefined && orderOf(item) === task) continue;
      if (item.input.from === "task-notification" || item.input.from === "notice") {
        const bot = sessionBot ?? (item.input.from === "task-notification" ? this.#sessions.get(item.input.agent)?.meta.bot : undefined);
        const main = bot === undefined ? undefined : mainSessionIdFor(bot);
        if (bot === undefined || main === undefined || main === s.meta.id || this.#botLetGo(bot)) continue;
        const { deliveryId: _id, ...input } = item.input as DeliveredInput & { deliveryId?: string };
        const o: Owed = { to: main, bot, input: { ...input, deliveryId: `${ENGINE_DELIVERY_PREFIX}redirect:${s.meta.id}:${orderOf(item)}`.slice(0, DELIVERY_ID_MAX) } as Owed["input"] };
        if (s.owed.has(o.input.deliveryId)) continue;
        owed.push(o);
        s.owed.set(o.input.deliveryId, o);
        continue;
      }
      const sender = senderOf(item.input);
      if (sender === undefined || sender === s.meta.id) continue;
      const from = this.#sessions.get(sender);
      const bot = from?.meta.bot ?? (from?.meta.parent === undefined ? undefined : this.#sessions.get(from.meta.parent)?.meta.bot) ?? (item.input.from === "bot" ? item.input.bot : undefined);
      // A bot that let go of its conversation (archived, removed) is told nothing.
      if (this.#botLetGo(bot)) continue;
      const o: Owed = {
        to: sender, ...(bot === undefined ? {} : { bot }),
        input: { from: "notice", label: NOT_DELIVERED_LABEL, text: notDeliveredText(name, why), deliveryId: `${ENGINE_DELIVERY_PREFIX}undelivered:${s.meta.id}:${orderOf(item)}`.slice(0, DELIVERY_ID_MAX) },
      };
      if (s.owed.has(o.input.deliveryId)) continue;
      owed.push(o);
      s.owed.set(o.input.deliveryId, o);
    }
    // One record: the drop and the messages it owes its senders, so a crash never keeps one without the other.
    this.#tryRecord(s, { type: "driver", event: { type: INPUTS_DROPPED_EVENT, orders: dropped.map(orderOf), why: why.slice(0, 500), owed: owed.map((o) => ({ to: o.to, ...(o.bot === undefined ? {} : { bot: o.bot }), input: o.input })) } }, true);
  }

  /** The bot a session belongs to: its own, or the session that started it's. */
  #botOf(s: Hosted): string | undefined {
    return s.meta.bot ?? (s.meta.parent === undefined ? undefined : this.#sessions.get(s.meta.parent)?.meta.bot);
  }

  /** Whether the bot let go of its conversation (it was archived or removed): its main conversation is held here with no
   *  driver while the engine runs (a live bot keeps its conversation's driver on every computer), and the bot side's own
   *  records say it is gone for good (`botLetGo`), not only switched off: a switched-off bot's conversation takes what it is
   *  owed and waits, and the bot hears it when it is back. Read from those records at each use, so a restart agrees. */
  #botLetGo(bot: string | undefined): boolean {
    if (bot === undefined) return false;
    const main = this.#sessions.get(mainSessionIdFor(bot));
    if (main === undefined || main.driver !== undefined || isEnded(main.view.status)) return false;
    return this.#botLetGoOf === undefined || this.#botLetGoOf(bot);
  }

  /** An ack that came after a release or an engine stop recorded its turn's end: what the model took meanwhile is taken back
   *  out of line (recorded, so a restart agrees), if it hasn't started another turn yet. */
  #lateTaken(s: Hosted, running: Running, count: number): void {
    if (s.lastEnded !== running || s.running !== undefined) return;
    const n = Math.min(Math.floor(count), 1 + running.folds.handed().length);
    if (n <= running.taken) return;
    const took = [running.start, ...running.folds.handed()].slice(running.taken, n).map(orderOf);
    running.taken = n;
    const orders = new Set(took);
    const before = s.queue.length + s.pending.length;
    s.queue = s.queue.filter((q) => !orders.has(orderOf(q)));
    s.pending = s.pending.filter((q) => !orders.has(orderOf(q)));
    if (s.queue.length + s.pending.length === before) return;
    this.#tryRecord(s, { type: "driver", event: { type: INPUTS_WITHDRAWN_EVENT, orders: took } }, true);
  }

  /** A session's turn ended and nothing waits for it to run: the session that started it no longer waits for it (§9.5
   *  "Waiting"; backlog 522). Its next turn makes it a child to wait for again (`#setStatus`). */
  #idleChild(s: Hosted): void {
    if (this.graph.has(s.meta.id)) this.graph.idled(s.meta.id);
  }

  // -----------------------------------------------------------------------------------------------
  // State, records and views
  // -----------------------------------------------------------------------------------------------

  #hosted(meta: SessionMeta, log: SessionLogFile | undefined): Hosted {
    const s: Hosted = {
      out: [],
      meta,
      view: viewOfMeta(meta, "ready", meta.startedAt),
      log,
      subscribers: new Listeners(),
      transient: new Listeners(),
      followers: 0,
      ...(meta.kind === "bot" ? { reply: new ReplyBubbles({ now: () => this.#clock.now() }) } : {}),
      queue: [],
      pending: [],
      stopping: false,
      releasing: false,
      asleep: false,
      clientIds: new Map(),
      deliveryIds: new Map(),
      owed: new Map(),
      copy: false,
      questions: new Map(),
      closedCalls: new Set(),
      cards: 0,
      deferredCompact: [],
      replyQueued: [],
      turnCompaction: false,
      interruptAfterCompaction: false,
    };
    if (log !== undefined) this.#hear(s, log);
    return s;
  }

  // ---- what leaves the engine ----

  /** The session's flushes let out what waited for them. */
  #hear(s: Hosted, log: SessionLogFile): void {
    log.flushed = (err) => {
      if (err !== undefined) return this.#refused(s, log, err);
      while (s.out.length > 0 && s.out[0]!.after <= log.told) this.#letOut(s, s.out.shift()!.run);
    };
  }

  #letOut(s: Hosted, run: () => void): void {
    try { run(); } catch (err) { this.#warn(`session ${s.meta.id}: telling of its records failed: ${errorText(err)}`); }
  }

  /** Everything that tells anyone of the session goes through here: a record or a view to a client, a message or a turn to its agent, a report
   *  to another session, an answer to who asked. It goes at once while the drive holds all that must survive, else after the flush that carries
   *  what is written now, in the order asked. `fail`: the drive refused, and it is never told. */
  #out(s: Hosted, run: () => void, fail?: (err: unknown) => void): void {
    const log = s.log;
    if (s.out.length === 0 && (log === undefined || log.told === log.length)) return run();
    s.out.push({ after: log?.length ?? 0, run, ...(fail === undefined ? {} : { fail }) });
  }

  /** Resolves once the drive holds all the session's log says now; rejects when it refused. `undo`: what the engine had made of it goes back. */
  #kept(s: Hosted, undo?: () => void): Promise<void> {
    return new Promise<void>((ok, fail) => this.#out(s, ok, (err) => { undo?.(); fail(err); }));
  }

  /** An answer given before, told again: once what it says is on the drive. */
  async #answered<T extends object>(s: Hosted, seen: T): Promise<T> {
    await this.#kept(s);
    return { ...seen };
  }

  /** Resolves once the drive holds all of the session's log, or has refused (said in the engine's log): for whoever answers another of what
   *  it wrote with a call that doesn't wait. True when it is held. */
  async settled(id: string): Promise<boolean> {
    const s = this.#sessions.get(id);
    if (s === undefined) return true;
    return this.#kept(s).then(() => s.log?.broken === undefined, () => false);
  }

  async #allSettled(): Promise<void> {
    await Promise.all([...this.#sessions.keys()].map((id) => this.settled(id)));
  }

  /** The drive didn't confirm the session's last records. Nobody was told of them, and nobody is: who waited for an answer hears why, a turn
   *  whose start was among them never began (its message is first in line again), and what they put in line is out of it. The log takes no
   *  more records until the next start, which reads what the file holds. */
  #refused(s: Hosted, log: SessionLogFile, err: FlushError): void {
    this.#warn(`session ${s.meta.id}: its last records weren't kept: ${err.message}`);
    const told = log.told;
    const waited = s.out;
    s.out = [];
    const running = s.running;
    if (running !== undefined && running.startedSeq >= told) {
      delete s.running;
      s.queue.unshift(running.start);
      s.pending.unshift(...running.folds.unclaimed(), ...(running.notes ?? []));
      running.folds.close();
      if (!isEnded(s.view.status)) s.view = { ...s.view, status: "idle" };
    } else running?.folds.dropFrom(told);
    const held = (q: QueueItem): boolean => orderOf(q) < told;
    s.queue = s.queue.filter(held);
    s.pending = s.pending.filter(held);
    for (const ids of [s.clientIds, s.deliveryIds]) for (const [id, at] of [...ids]) if (at.seq >= told) ids.delete(id);
    for (const [id, q] of [...s.questions]) if (q.seq >= told) s.questions.delete(id);
    if (s.closing !== undefined && s.closing.seq >= told) delete s.closing;
    delete s.late;
    for (const w of waited) if (w.fail !== undefined) this.#letOut(s, () => w.fail!(err));
    this.#emitView(s);
  }

  /** A record to whoever follows the session here, and to the person's other environments. */
  #tell(s: Hosted, record: SessionRecord): void {
    const view = this.#taps.size > 0 ? this.#viewOf(s) : undefined;
    this.#out(s, () => {
      s.subscribers.emit(structuredClone(record));
      if (view !== undefined) this.#taps.emit({ record: structuredClone(record), view });
    });
  }

  /** A message that joins the running turn: its agent gets it once it is on the drive. */
  #fold(s: Hosted, running: Running, item: QueueItem): void {
    running.folds.hold(item);
    this.#out(s, () => running.folds.release(item.seq));
  }

  /** The sessions of the folders that couldn't be listed, where they can be now; `all`: those whose own files couldn't be read too. */
  #restoreUnread(all = false): void {
    const had = new Set(this.#sessions.keys()), folders = this.#unlisted.size, files = this.#unread.size;
    try {
      this.#restore(new Set(this.#unlisted), all);
    } catch (err) { this.#warn(`the sessions' folders can't be listed now: ${errorText(err)}`); }
    this.#listLater();
    this.#recountCards();
    const back = [...this.#sessions.values()].filter((s) => !had.has(s.meta.id));
    for (const s of back) this.#emitView(s);
    if (back.length > 0 || this.#unlisted.size < folders || this.#unread.size < files) this.#returned.emit(back.filter((s) => this.#sessions.has(s.meta.id)).map((s) => this.#viewOf(s)));
  }

  #listLater(): void {
    if (this.#unread.size === 0) { this.#unreadDue = undefined; this.#unreadWait = LIST_AGAIN_MS; }
    else this.#unreadDue ??= this.#clock.now() + this.#unreadWait;
    if ((this.#unlisted.size === 0 && this.#unread.size === 0) || this.#listAgain !== undefined || this.#closed) return;
    const due = this.#unreadDue === undefined ? Infinity : Math.max(0, this.#unreadDue - this.#clock.now());
    this.#listAgain = this.#clock.setTimeout(() => {
      this.#listAgain = undefined;
      if (this.#closed) return;
      const files = this.#unreadDue !== undefined && this.#clock.now() >= this.#unreadDue;
      if (files) {
        this.#unreadWait = Math.min(this.#unreadWait * 2, UNREAD_AGAIN_MAX_MS);
        this.#unreadDue = this.#clock.now() + this.#unreadWait;
      }
      this.#restoreUnread(files);
    }, Math.min(due, this.#unlisted.size > 0 ? LIST_AGAIN_MS : Infinity));
  }

  /** `only`: these folders alone, none of the others read again. `unread`: with them, the sessions whose own files couldn't be read. */
  #restore(only?: ReadonlySet<string>, unread = false): void {
    const root = transcriptsDir(this.#home);
    if (!existsSync(root)) return;
    const folders = readdirSync(root, { withFileTypes: true }), gone = deletedUnread(this.#home);
    // (One that went meanwhile, with its bot, holds nothing.)
    for (const at of this.#unlisted) if (!folders.some((f) => f.isDirectory() && join(root, f.name) === at)) this.#unlisted.delete(at);
    for (const folder of folders) {
      if (!folder.isDirectory()) continue;
      const at = join(root, folder.name);
      if (only?.has(at) === false) continue;
      let files: string[];
      try { files = sessionsDisk.names(at); }
      catch (err) {
        if (!this.#unlisted.has(at)) this.#warn(`${at} can't be listed now: ${errorText(err)}; its sessions are left as they are, and read once it can be`);
        this.#unlisted.add(at);
        continue;
      }
      this.#unlisted.delete(at);
      for (const file of files) if (file.endsWith(".meta.json")) this.#restoreFile(at, file, gone);
    }
    if (unread) for (const { at, file } of [...this.#unread.values()]) if (only?.has(at) !== true) this.#restoreFile(at, file, gone);
    this.#listLater();
    // A finish writes only the lead's meta. Reconcile after all folders are loaded,
    // before delivering any reports a restart found in an old member's log.
    for (const s of this.#sessions.values()) {
      const id = s.meta.project?.id;
      if (!id || id === s.meta.id || s.copy) continue;
      if (this.#projectOver(id)) this.#detachMember(s);
    }
    // What was owed when the engine stopped (or crashed) is delivered now, once (each names its delivery); so is what waited for one that is read again.
    for (const s of this.#sessions.values()) if (s.owed.size > 0) this.#settleOwed(s);
  }

  /** One session, by its record in the folder `at`. `gone`: what the person deleted while it, or what goes with it, couldn't be read here (journal.ts). */
  #restoreFile(at: string, file: string, gone: DeletedUnread): void {
    const path = join(at, file), stem = file.slice(0, -".meta.json".length);
    const { value, refused: why } = readJsonOrWhy(path, sessionsDisk.record);
    const meta = metaOf(value);
    if (meta === "newer") {
      if (!this.#newer.has(stem)) this.#warn(`skipped ${path}: this session needs a newer MOSS`);
      this.#newer.add(stem);
      this.#unread.delete(stem);
      return;
    }
    if (!meta) {
      // (One the drive can't read now may be a session's all the same: nothing takes its place.)
      if (!this.#unread.has(stem) || why === undefined) this.#warn(`skipped ${path}: ${why ?? "not a session's meta"}`);
      if (why !== undefined) this.#unread.set(stem, { at, file }); else this.#unread.delete(stem);
      return;
    }
    if (sessionMetaPath(this.#home, meta.bot, meta.id) !== path) {
      this.#unread.delete(stem);
      this.#warn(`skipped ${path}: it names session ${meta.id}, whose files live elsewhere`);
      return;
    }
    if (this.#sessions.has(meta.id)) { this.#unread.delete(stem); return; }
    if (meta.arriving !== undefined) {
      this.#unread.delete(stem);
      try { this.#removeFiles(meta); } catch (err) { this.#warn(`session ${meta.id}: what had come of it before the stop wasn't removed: ${errorText(err)}`); }
      return;
    }
    const left = { id: meta.id, ...(meta.bot === undefined ? {} : { bot: meta.bot }), kind: meta.kind };
    if (meta.private === true) { this.#unread.delete(stem); this.#leftPrivate.push(left); return; }
    // (A bot's conversation opens again under its id: `before` tells what went with the one that was deleted.)
    const wentWith = (id: string | undefined): boolean => id !== undefined && gone.has(id) && meta.startedAt <= (gone.get(id) ?? Infinity);
    if ((gone.has(meta.id) && gone.get(meta.id) === undefined) || [meta.parent, meta.sideOf, meta.chat?.version?.root].some(wentWith)) { this.#unread.delete(stem); this.#leftDeleted.push(left); this.#clearing.add(meta.id); return; }
    // One conversation that can't be read never keeps the others, or the engine, from starting.
    try {
      this.#restoreOne(meta);
      this.#unread.delete(stem);
    } catch (err) {
      if (!this.#unread.has(stem)) this.#warn(`session ${meta.id}: its conversation couldn't be read: ${errorText(err)}; it is left as it is`);
      if (!this.#sessions.has(meta.id)) this.#unread.set(stem, { at, file });
      return;
    }
    const by = this.#withdrawnUnread.get(meta.id);
    if (by !== undefined) { this.#withdrawnUnread.delete(meta.id); this.withdrawCopies(by, [meta.id]); }
  }

  #restoreOne(meta: SessionMeta): void {
    if (meta.ended !== undefined) {
      // Its log is read when someone asks for it, or now when it still owes deliveries.
      const s = this.#hosted(meta, undefined);
      s.view = viewOfMeta(meta, meta.ended.status, meta.ended.at, meta.ended.failure);
      s.copy = this.#isCopy(meta, false);
      this.#sessions.set(meta.id, s);
      this.#graphAdd(s);
      if (meta.owes === true) {
        const replay = new Replay();
        const log = new SessionLogFile(sessionLogPath(this.#home, meta.bot, meta.id), meta.id, this.#warn);
        log.load((r) => { replay.apply(r); indexReport(s, r); }, { heldElsewhere: this.#heldElsewhere(meta) });
        s.log = log;
        s.clientIds = replay.clientIds;
        s.deliveryIds = replay.deliveryIds;
        this.#hear(s, log);
        s.copy = this.#isCopy(meta, replay.copy === true);
        // A copy's owed deliveries are the computer running it's to deliver.
        if (!s.copy) for (const [k, v] of replay.owed) s.owed.set(k, v);
      }
    } else this.#load(meta);
  }

  /** The session's log, read now if it wasn't at the start (an ended session). */
  #logOf(s: Hosted): SessionLogFile {
    if (s.log === undefined) {
      const log = new SessionLogFile(sessionLogPath(this.#home, s.meta.bot, s.meta.id), s.meta.id, this.#warn);
      log.load((r) => { indexReport(s, r); rememberSend(s, r); }, { heldElsewhere: this.#heldElsewhere(s.meta) });
      s.log = log;
      this.#hear(s, log);
    }
    return s.log;
  }

  /** Whether another computer keeps the session: where it was handed over, that is said; otherwise its log says where it began. */
  #isCopy(meta: SessionMeta, began: boolean): boolean { return meta.kept === undefined ? began : meta.kept.by !== this.#computer; }

  /** Whether another of the person's environments, paired now, holds the session's records too, so what damage took here can come back from there: for
   *  a copy the one running it, for a session of this one any other, as each keeps a copy. A private chat, an agent's own session and one that others
   *  only list have none. */
  #heldElsewhere(meta: SessionMeta): boolean {
    const runner = meta.kept?.by ?? meta.computer, others = this.#others?.().map((n) => n.toLowerCase());
    if (runner !== undefined && this.#computer !== undefined && runner.toLowerCase() !== this.#computer.toLowerCase()) return others?.includes(runner.toLowerCase()) ?? true;
    if (meta.private === true || (meta.id.startsWith("agent_") && (meta.kept === undefined || meta.kept.own === true))) return false;
    return (others?.length ?? 0) > 0;
  }

  #load(meta: SessionMeta): void {
    const log = new SessionLogFile(sessionLogPath(this.#home, meta.bot, meta.id), meta.id, this.#warn);
    const replay = new Replay();
    const s = this.#hosted(meta, log);
    const ledger = meta.kind === "bot" ? new MessageLedger() : undefined;
    log.load((r) => { replay.apply(r); indexReport(s, r); ledger?.apply(r); }, { heldElsewhere: this.#heldElsewhere(meta) });
    if (ledger !== undefined) { ledger.upTo = log.length; s.ledger = { of: ledger, cut: (meta.earlier ?? []).length }; }
    s.view = viewOfMeta(meta, replay.status, replay.updatedAt ?? meta.startedAt, replay.failure);
    s.queue = replay.queue;
    s.pending = replay.pending;
    for (const [k, v] of replay.clientIds) s.clientIds.set(k, v);
    this.#notePersonWrote(s);
    for (const [k, v] of replay.deliveryIds) s.deliveryIds.set(k, v);
    s.copy = this.#isCopy(meta, replay.copy === true);
    // A copy's owed deliveries are the computer running it's to deliver.
    if (!s.copy) for (const [k, v] of replay.owed) s.owed.set(k, v);
    for (const [k, q] of replay.questions) s.questions.set(k, q);
    holdClosing(s, replay.closing);
    for (const c of replay.closedCalls) s.closedCalls.add(c);
    this.#sessions.set(meta.id, s);
    // A reaction the engine stopped before the bot heard of it.
    if (ledger?.untold().some((x) => x.latest && x.emoji !== null) === true) this.#settleReactions(s);
    // Its subagent rows as its log holds them, before a restart's closing of its open calls ends the running ones.
    this.#graphAdd(s, replay.subagentEvents);
    // Restarting a reader doesn't stop the writer. Closing a question or writing "idle" here would take the
    // next seq from the keeper. A bot can have a local driver too, but only a takeover ends its foreign turn.
    if (this.#elsewhere(s)) return;
    // A turn the daemon was running when it stopped is recorded interrupted, with each of its calls that has no
    // result (§3.1).
    if (replay.running && replay.runningOn !== undefined && this.#computer !== undefined && replay.runningOn !== this.#computer) {
      // Another computer's turn, synced here: it may still be running there, and is caught up only on a takeover.
      s.foreignTurn = { on: replay.runningOn };
      if (isCopiedRecord(log.read(replay.runningSeq, replay.runningSeq + 1)[0]!)) return;
    } else if (replay.running) {
      this.#closeOpenCalls(s, replay.openCalls);
      // What its driver never said it took goes back in line, before the end is recorded (what an earlier start put back
      // already is not put back again).
      const wentBack = replay.untaken(startGoesBack(meta.kind));
      if (replay.turn?.stoppedByUser && startGoesBack(meta.kind)) {
        this.#dropItems(s, wentBack.filter((q) => q.input.from === "user"), STOPPED_BEFORE_RUN_WHY);
        this.#putBack(s, wentBack.filter((q) => q.input.from !== "user"), { wait: true });
      } else this.#putBack(s, wentBack);
      if (meta.kind === "agent" || meta.kind === "coding") this.#oweCutOff(s, replay, wentBack);
      // An agent cut off by a crash: its bot is told, once (the same report a clean stop would have owed is not owed twice).
      if (isForkedTask(meta)) this.#oweFork(s, "cancelled", { text: `Cut off: MOSS stopped unexpectedly while it worked (a crash). ${FORK_NOT_RESUMED}` });
      else if (reportsTurns(meta, replay.runningOrigin) && replay.runningSeq >= 0) {
        this.#owe(s, this.#report(s, "cancelled", { reason: "interrupted", text: `Cut off: MOSS stopped unexpectedly while it worked (a crash). ${s.queue.length > 0 || s.pending.length > 0 ? "The cut turn was not resumed; a message waiting for it starts its next turn." : "It was not resumed; message it to go on."}` }, `${ENGINE_DELIVERY_PREFIX}report:${meta.id}:${replay.runningSeq}`));
      }
      this.#tryRecord(s, { type: "turn_ended", end: { reason: "interrupted" } });
    }
    if (s.meta.kind === "bot" && !replay.running && !this.#runHere(s)) return;
    this.#cutCommands(s, true);
    // Nothing waits on a question after a restart: a blocking one is withdrawn (its cause is the engine's going away), so "Needs you"
    // counts only what can still be answered. A bot's questions are open cards and stay; one an engine stop withdrew before they
    // were (and nothing followed) is asked again, once.
    this.#closeOpenQuestions(s);
    if (meta.kind === "bot" && !isEnded(s.view.status)) this.#reopenCutQuestion(s, log);
    if (s.view.status === "prompting" || s.view.status === "cancelling" || s.view.status === "starting") this.#setStatus(s, "idle");
    // Ended before its meta said so (a crash between the two writes, or an older home): the next start skips its log.
    if (isEnded(s.view.status) && meta.ended === undefined) this.#markEnded(s);
  }

  /** A restart cut off the turn that held these messages and it isn't started again: each sender (another session or bot) is told
   *  so, as the "Not delivered" notices are (owed, delivered once). Messages put back in line run in a later turn and aren't told. */
  #oweCutOff(s: Hosted, replay: Replay, wentBack: readonly QueueItem[]): void {
    const back = new Set([...wentBack.map(orderOf), ...(replay.turn?.back ?? [])]);
    const name = s.meta.title === undefined ? s.meta.id : `${s.meta.title} (${s.meta.id})`;
    for (const item of [replay.ranStart, ...replay.ranFolds]) {
      if (item === undefined || back.has(orderOf(item))) continue;
      const sender = senderOf(item.input);
      if (sender === undefined || sender === s.meta.id) continue;
      const from = this.#sessions.get(sender);
      const bot = from?.meta.bot ?? (from?.meta.parent === undefined ? undefined : this.#sessions.get(from.meta.parent)?.meta.bot) ?? (item.input.from === "bot" ? item.input.bot : undefined);
      if (this.#botLetGo(bot)) continue;
      const id = `${ENGINE_DELIVERY_PREFIX}cutoff:${s.meta.id}:${orderOf(item)}`.slice(0, DELIVERY_ID_MAX);
      if (s.owed.has(id)) continue;
      this.#owe(s, { to: sender, ...(bot === undefined ? {} : { bot }), input: { from: "notice", label: NOT_DELIVERED_LABEL, text: `Your message to ${name} was cut off by a restart; it was not resumed.`, deliveryId: id } });
    }
  }

  /** A bot's question an engine stop withdrew before bot questions became open cards, with nothing after it: asked again (the same
   *  call and the same questions), so it is an open card. The tail of the log is read; once asked again it is no longer withdrawn. */
  #reopenCutQuestion(s: Hosted, log: SessionLogFile): void {
    try {
      const from = Math.max(0, log.length - CUT_QUESTION_TAIL);
      const cut = engineCutQuestion(log.read(from, log.length));
      if (cut === undefined) return;
      this.#tryRecord(s, { type: "driver", event: { type: "question_asked", callId: cut.callId, questions: cut.questions } });
    } catch (err) {
      this.#warn(`session ${s.meta.id}: its last question wasn't read for asking again: ${errorText(err)}`);
    }
  }

  /** A driver's event to the log (`TurnControl.record`). A finished reply naming Markdown pictures is held while
   *  its files are checked (`reply-files.ts`, bounded, off the main loop): records after it wait in the session's
   *  queue, in order, and the turn's end waits too (`#ended`), so the log keeps the order the driver said. */
  #recordDriver(s: Hosted, running: Running, event: { type: string; [key: string]: unknown }): void {
    if (s.running !== running) return;
    if (s.replyPending !== undefined) {
      s.replyQueued.push({ event: structuredClone(event), running });
      return;
    }
    const text = finalReplyText(event);
    const deps = text === undefined || !hasLocalFileTargets(text) ? undefined : this.#replyFiles?.(s.meta);
    if (deps === undefined || text === undefined) {
      this.#recordDriverNow(s, running, event);
      return;
    }
    const held = structuredClone(event);
    s.replyHeld = { running, event: held };
    s.replyPending = (async () => {
      let enriched = held;
      try {
        const files = await replyFilesOf(text, deps);
        if (files !== undefined && files.length > 0) enriched = { ...held, files };
      } catch { /* stands as written */ }
      if (s.replyHeld?.event !== held) return;
      delete s.replyHeld;
      s.replyPending = undefined;
      this.#recordDriverNow(s, running, enriched);
      this.#drainReplyQueue(s);
    })();
  }

  /** A forced end cannot wait for previews. Keep the driver's words in order without attaching any unchecked file.
   *  A check finishing later sees that its reply is no longer held. */
  #finishReplies(s: Hosted): void {
    const held = s.replyHeld;
    if (!held) return;
    delete s.replyHeld;
    delete s.replyPending;
    this.#recordDriverNow(s, held.running, held.event);
    for (const q of s.replyQueued.splice(0)) {
      if ("replyFiles" in q) q.replyFiles();
      else this.#recordDriverNow(s, q.running, q.event);
    }
  }

  /** What waits behind a held reply, oldest first; a queued picture reply may hold the rest behind its own check. */
  #drainReplyQueue(s: Hosted): void {
    while (s.replyQueued.length > 0 && s.replyPending === undefined) {
      const q = s.replyQueued.shift()!;
      if ("replyFiles" in q) q.replyFiles();
      else this.#recordDriver(s, q.running, q.event);
    }
  }

  /** To whoever follows the session here, and a bot's own to the person's other computers. */
  #emitLive(s: Hosted, event: { type: string; [key: string]: unknown }): void {
    this.#out(s, () => {
      s.transient.emit(event);
      if (s.reply !== undefined && (event["threadId"] === undefined || event["threadId"] === "main" || event["threadId"] === s.meta.id)) this.#liveEvents.emit({ id: s.meta.id, event });
    });
  }

  /** Records one driver event now: the checks and tracking `ctl.record` always did. */
  #recordDriverNow(s: Hosted, running: Running, event: { type: string; [key: string]: unknown }): void {
    // A turn the host has already ended (a release records its end before the driver's interrupt) says nothing
    // more: a late call or delta after its end would read as a turn still running.
    if (s.running !== running) return;
    if (event.type === EDIT_LINES_EVENT) return this.#keepLines(s, event);
    if (event.type === CONTEXT_EVENT) return this.#keepContext(s, event["fill"]);
    // A call the core already closed as interrupted (before a restart, most often: an agent resumed reporting the
    // call it was cut off in) stays closed: what the driver says of it later is dropped.
    const callId = callIdOf(event);
    if (callId !== undefined && s.closedCalls.has(callId)) {
      this.#warn(`session ${s.meta.id}: its driver's ${event.type} for call ${callId}, which MOSS had closed as interrupted, was dropped`);
      return;
    }
    // The session's own words, not a helper's of its.
    const own = event.threadId === undefined || event.threadId === "main" || event.threadId === s.meta.id;
    if (own && event.type === "agent_error") {
      // The preceding turn in THIS conversation, including after a restart.
      // The failure is one of its last events. Never scan an entire transcript.
      const before = running.startedSeq;
      event = afterFailedTurn(event, this.#logOf(s).read(Math.max(0, before - 64), before));
    }
    if (s.reply === undefined && own) {
      // (A coding agent's reply comes in recorded pieces, `agent_text` with the reply's id, and its end; a page of history leaves the pieces out.)
      const piece = event.type === "assistant_delta" ? event["delta"] : event.type === "agent_text" && typeof event["reply"] === "string" && event["reply"] !== "" ? event["text"] : undefined;
      if (typeof piece === "string") s.written = (s.written ?? "") + piece;
      else if (event.type === "assistant_message" || event.type === "agent_text" || event.type === "agent_text_end") delete s.written;
    }
    if (s.reply !== undefined && own) {
      if (event.type === "tool_result") running.times?.toolDone();
      if (event.type === "assistant_message" && typeof event.text === "string") {
        running.times?.answered();
        event = { ...event, text: s.reply.logged(event.text) };
      } else if (event.type === "assistant_delta" && typeof event.delta === "string") {
        const first = s.reply.shown === "";
        const text = s.reply.push(event.delta);
        if (first) this.#answering(s, event["replyTo"]);
        running.times?.wrote(event.delta.length);
        if (text !== undefined) running.times?.bubble(s.followers);
        const { replyTo: _to, ...delta } = event;
        this.#emitLive(s, structuredClone(delta));
        if (text !== undefined) this.#emitLive(s, { type: "reply_bubble", text, first, ...(first && s.answering !== undefined ? { replyTo: s.answering } : {}) });
        return;
      }
    }
    if (running.connectionLost && own && /^(agent_text|agent_thought|agent_tool_call|assistant_message|thinking_block|tool_call)$/.test(event.type)) delete running.connectionLost;
    if (running.answers !== true && own && FIRST_SIGN.test(event.type)) {
      running.answers = true;
      this.#titleFromFirst(s);
    }
    if (TRANSIENT_EVENT_TYPES.has(event.type as never)) this.#emitLive(s, structuredClone(event));
    else if (CORE_ONLY_EVENT_TYPES.has(event.type)) this.#warn(`session ${s.meta.id}: its driver's ${event.type} event was dropped; only the core records those`);
    else {
      this.#tryRecord(s, { type: "driver", event: structuredClone(event) });
      trackCall(running.openCalls, event);
      this.#previewRead(s, running, event);
      this.#trackSubagent(s, event, this.#clock.now());
      if (s.running === running) this.#trackTurnCompaction(s, event);
    }
  }

  /** What fills the session's context, beside the log (`context-kept.ts`). */
  #keepContext(s: Hosted, fill: unknown): void {
    try { keepContext(this.#home, s.meta.id, fill, this.#clock.now()); }
    catch (err) { this.#warn(`session ${s.meta.id}: what fills its context wasn't kept: ${errorText(err)}`); }
  }

  /** The lines one edit changed, beside the log (`diffs/edit-lines.ts`): what can't be kept is only not shown. */
  #keepLines(s: Hosted, event: { type: string; [key: string]: unknown }): void {
    const { call, n, path, patch } = event;
    if (typeof call !== "string" || typeof n !== "number" || !Number.isInteger(n) || n < 0 || n >= FILE_EDITS_MAX || typeof path !== "string" || path.length > FILE_EDIT_PATH_MAX) return;
    if (s.closedCalls.has(call)) return;
    try {
      keepEditLines(this.#home, s.meta.id, call, n, { path, ...(typeof patch === "string" ? { patch } : {}) }, this.#clock.now());
    } catch (err) {
      this.#warn(`session ${s.meta.id}: the lines an edit changed weren't kept: ${errorText(err)}`);
    }
  }

  /** The small previews of the pictures a person's message carries, each recorded once it is made
   *  (`picture-previews.ts`). They are the person's own, checked when the message was sent. */
  #previewSent(s: Hosted, input: UserInput, seq: number): void {
    for (const image of input.images ?? []) this.#preview(s, image.path, { message: seq, n: image.n });
  }

  /** The small preview of a picture a code session's agent read, once its call ended well. */
  #previewRead(s: Hosted, running: Running, event: { type: string; [key: string]: unknown }): void {
    const callId = callIdOf(event);
    if (callId === undefined) return;
    const read = pictureReadBy(event);
    if (read !== undefined) {
      (running.pictures ??= new Map()).set(callId, read);
      return;
    }
    const path = running.pictures?.get(callId);
    if (path === undefined || running.openCalls.has(callId)) return;
    running.pictures!.delete(callId);
    if (event["isError"] === true || event["status"] === "failed") return;
    this.#preview(s, path, { callId, n: 1 }, true);
  }

  /** Makes one preview off the main loop and records it. `asSession`: the file is read as this session's own Read would (its read
   *  rules asked again), for a path that came from the agent. With no seam (a test host, a phone's engine) none are made. */
  #preview(s: Hosted, path: string, of: { message?: number; callId?: string; n: number }, asSession = false): void {
    // Of a bot's conversation only what the person sent: what a bot looks at isn't shown there.
    if (s.meta.kind !== "coding" && s.meta.kind !== "agent" && (s.meta.kind !== "bot" || of.message === undefined)) return;
    const deps = this.#replyFiles?.(s.meta);
    if (deps === undefined || !isPictureName(fileNameOf(path))) return;
    void (async () => {
      if (asSession && (await deps.refusal(path)) !== undefined) return;
      const preview = await (deps.preview ?? smallPreview)(path);
      if (preview === undefined || preview === "" || preview.length > PICTURE_PREVIEW_B64_MAX_LENGTH) return;
      // The session may have been deleted, or have moved to another computer, meanwhile.
      if (this.#sessions.get(s.meta.id) !== s || this.#elsewhere(s)) return;
      this.#tryRecord(s, { type: "driver", event: { type: "picture_preview", threadId: "main", ...of, name: fileNameOf(path), preview } });
    })().catch(() => undefined);
  }

  /** A session's checks of the files it names (`reply-files.ts`), for a door outside its turn. */
  fileChecks(id: string): ReplyFilesDeps | undefined { const s = this.#sessions.get(id); return s === undefined ? undefined : this.#replyFiles?.(s.meta); }

  /** Records the files one `send_file` call showed, at the call's place in the conversation (`reply_files`), durable
   *  like an input. Behind a held reply it waits its turn, so the log keeps its order. False when the session is
   *  unknown or no file went. */
  async recordReplyFiles(id: string, files: readonly ReplyFile[], caption?: string, sent?: { of?: string; replyTo?: string }): Promise<boolean> {
    if (files.length === 0) return false;
    const s = this.#sessions.get(id);
    if (s === undefined) return false;
    const event: { type: string; [key: string]: unknown } = { type: "reply_files", threadId: id, files: structuredClone(files), ...(caption === undefined || caption === "" ? {} : { caption }), ...(sent === undefined ? {} : { sent: true }), ...(sent?.of === undefined ? {} : { of: sent.of }) };
    const reply = sent?.replyTo === undefined || s.meta.kind !== "bot" ? undefined : this.#replyTo(s, sent.replyTo);
    if (reply !== undefined) event["replyTo"] = { message: reply.message, thread: reply.thread, ...(reply.on === undefined ? {} : { on: reply.on }) };
    // The tool may say "shown" only after this entry has its place in the log and the drive confirms it.
    return new Promise<boolean>((resolve) => {
      const write = () => {
        if (this.#sessions.get(id) !== s || !this.#tryRecord(s, { type: "driver", event }, true)) return resolve(false);
        resolve(this.settled(id));
      };
      if (s.replyPending !== undefined) s.replyQueued.push({ replyFiles: write });
      else write();
    });
  }

  // ---- the messages between the person and a bot (bots/messages/, spec §6.4 "A bot's own thread") ----

  #ledger(s: Hosted): MessageLedger {
    const log = this.#logOf(s), cut = (s.meta.earlier ?? []).length;
    if (s.ledger === undefined || s.ledger.cut !== cut || s.ledger.of.upTo > log.length) s.ledger = { of: new MessageLedger(), cut };
    const { of } = s.ledger;
    while (of.upTo < log.length) {
      const to = Math.min(of.upTo + RESTATE_PAGE, log.length);
      for (const r of log.read(of.upTo, to)) of.apply(r);
      of.upTo = to;
    }
    return of;
  }

  #botTalk(id: string): Hosted {
    const s = this.#must(id);
    if (s.meta.kind !== "bot") throw new ContractError("refused", "Only a bot's conversation has messages of this kind.");
    return s;
  }

  #messageAt(s: Hosted, message: string): BotMessage | undefined {
    const log = this.#logOf(s), of = this.#ledger(s), read = (seq: number) => (seq < log.length ? log.read(seq, seq + 1)[0] : undefined);
    const seq = of.seqOf(message, read), r = seq === undefined ? undefined : read(seq), said = r === undefined ? undefined : messageOf(r);
    return said === undefined ? undefined : of.asItStands(said);
  }

  /** A message between the person and a bot, by its id, as it stands now. */
  message(id: string, message: string): BotMessage | undefined { return this.#messageAt(this.#botTalk(id), message); }
  /** The bot's newest message to the person. */
  latestMessage(id: string): BotMessage | undefined { const s = this.#botTalk(id), latest = this.#ledger(s).latest; return latest === undefined ? undefined : this.#messageAt(s, latest); }
  /** When the person last wrote or reacted in a bot's conversation; -1: never. */
  personAt(id: string): number { return this.#ledger(this.#botTalk(id)).personAt; }
  /** Whether all the bot said there was shown as it wrote it (its greeting aside), and nothing sent with its tool. */
  wayBefore(id: string): boolean { const { talked, sent } = this.#ledger(this.#botTalk(id)); return talked && !sent; }
  /** How each message of a session stands now, for the events its readers get (`ProjectOptions.stands`); undefined for a session that isn't a bot's. */
  standing(id: string): ((m: BotMessage) => BotMessage) | undefined {
    const s = this.#sessions.get(id);
    return s?.meta.kind === "bot" ? (m) => this.#ledger(s).asItStands(m) : undefined;
  }
  /** A thread of replies by any message in it: the first message, and the records of its replies, oldest first. */
  threadOf(id: string, message: string): { thread: string; seqs: number[] } | undefined {
    const s = this.#botTalk(id), said = this.#messageAt(s, message);
    if (said === undefined) return undefined;
    const thread = said.replyTo?.thread ?? said.id, first = this.#messageAt(s, thread);
    return { thread, seqs: [...(first === undefined ? [] : [first.seq]), ...this.#ledger(s).repliesIn(thread)].flatMap((seq) => [seq, ...this.#filesOf(s, seq)]) };
  }
  /** The records of the files sent with the message at `seq`: right after it. */
  #filesOf(s: Hosted, seq: number): number[] {
    const log = this.#logOf(s), [said, ...next] = log.read(seq, Math.min(log.length, seq + 20));
    const id = said === undefined ? "" : messageIdOf(said);
    return next.flatMap((r) => (r.type === "driver" && r.event.type === "reply_files" && r.event["of"] === id ? [r.seq] : []));
  }
  /** What the person said and did since the bot last heard from them, for a bot at work: their messages that wait for its next step, and their reactions. */
  meanwhile(id: string): { messages: BotMessage[]; reactions: Untold[] } {
    const s = this.#botTalk(id), log = this.#logOf(s);
    const waiting = s.queue.flatMap((q) => (q.input.from === "user" ? log.read(orderOf(q), orderOf(q) + 1) : []));
    return { messages: waiting.flatMap((r) => { const m = messageOf(r); return m === undefined ? [] : [m]; }), reactions: this.#ledger(s).untold().map((x) => ({ ...x, words: this.#quoted(s, x) })) };
  }

  /** `answers`: the message's id, and after a space the words of it a bot answers (`replyIdOf`): a part of the person's message, which stands as one bubble. Words
   *  that aren't in it, or are all of it, name no part. */
  #replyTo(s: Hosted, answers: string): { message: string; thread: string; on?: MessageReplyOn; to: BotMessage } | undefined {
    const [id = "", ...rest] = answers.split(" "), words = rest.join(" ").trim(), to = this.#messageAt(s, id);
    if (to === undefined || to.takenBack === true) return undefined;
    const part = letters(words), all = letters(to.text);
    return { message: to.id, thread: to.replyTo?.thread ?? to.id, ...(part !== "" && to.by === "person" && part !== all && all.includes(part) ? { on: { piece: "0", words: words.slice(0, 300).toWellFormed() } } : {}), to };
  }

  /** What the person's message to a bot takes with it: the message it answers, in its words, and the reactions the bot hasn't heard of. */
  #withTalk(s: Hosted, input: UserInput, answers: string | undefined, on: MessageReplyOn | undefined): UserInput {
    if (s.meta.kind !== "bot") return input;
    const reply = answers === undefined ? undefined : this.#replyTo(s, answers);
    if (answers !== undefined && reply === undefined) this.#warn(`session ${s.meta.id}: a message answers one that isn't in the conversation; it goes on as a message of its own`);
    const reactions = this.#ledger(s).untold().slice(-20).map((x) => ({ message: x.message, ...(x.piece === undefined ? {} : { piece: x.piece }), emoji: x.emoji, quoted: this.#quoted(s, x) }));
    this.#unreact(s);
    return {
      ...input,
      ...(reply === undefined ? {} : { replyTo: { message: reply.message, thread: reply.thread, by: reply.to.by, at: reply.to.at, text: reply.to.text.slice(0, QUOTED_MAX).toWellFormed(), ...(reply.to.files.length === 0 ? {} : { files: reply.to.files.slice(0, 10) }), ...(on === undefined ? {} : { on }) } }),
      ...(reactions.length === 0 ? {} : { reactions }),
    };
  }
  /** What a reaction is on, in a few words: the piece as the person saw it, else how the message begins. */
  #quoted(s: Hosted, x: Untold): string {
    if (x.words !== undefined) return x.words;
    const m = this.#messageAt(s, x.message), n = x.piece?.startsWith("f") === true ? Number(x.piece.slice(1)) - 1 : undefined;
    return (m === undefined ? "" : n !== undefined ? m.files[n] ?? m.files.join(", ") : m.text.trim() === "" ? m.files.join(", ") : m.text).slice(0, REACTED_MAX).toWellFormed();
  }

  /** A bot's message to the person, sent with its tool: in the conversation at once and durable, after the pictures its words show were looked at. A long one
   *  of several bubbles comes bubble by bubble, unless it was followed as it was written. `why`: not sent, the turn is over or the person wrote. */
  async say(id: string, m: { text: string; replyTo?: string; page?: { callId: string; from: string } }): Promise<{ message: BotMessage; noSuch?: true } | { why: string }> {
    const s = this.#botTalk(id), running = s.running;
    const over = (): { why: string } | undefined => (running === undefined || s.running !== running || running.abort.signal.aborted ? { why: "the person wrote meanwhile, or your turn is over" } : undefined);
    if (running === undefined) return over()!;
    const reply = m.replyTo === undefined ? undefined : this.#replyTo(s, m.replyTo);
    const deps = hasLocalFileTargets(m.text) ? this.#replyFiles?.(s.meta) : undefined;
    const files = deps === undefined ? undefined : await replyFilesOf(m.text, deps).catch(() => undefined);
    if (s.replyPending !== undefined) await s.replyPending;
    if (s.reply?.shown === "") this.#answering(s, m.replyTo);
    if (s.reply !== undefined && s.reply.shown === "" && s.followers > 0) await this.#bubbles(s, running, m.text);
    const late = over();
    if (late !== undefined) return late;
    const text = s.reply?.logged(m.text) ?? m.text;
    running!.times?.answered();
    const record = this.#record(s, { type: "driver", event: {
      type: "assistant_message", threadId: "main", text, sent: true, ...(files === undefined || files.length === 0 ? {} : { files }), ...(m.page === undefined ? {} : { page: m.page }),
      ...(reply === undefined ? {} : { replyTo: { message: reply.message, thread: reply.thread, ...(reply.on === undefined ? {} : { on: reply.on }) } }),
    } }, true);
    if (!(await this.settled(id))) return { why: "it couldn't be saved on this environment" };
    return { message: messageOf(record)!, ...(m.replyTo !== undefined && reply === undefined ? { noSuch: true as const } : {}) };
  }

  /** Which message the one being written answers, by its id: said with its first bubble, so a client puts it into that thread from the start. */
  #answering(s: Hosted, message: unknown): void {
    const to = typeof message === "string" ? this.#replyTo(s, message) : undefined;
    if (to === undefined) delete s.answering; else s.answering = { message: to.message, thread: to.thread, ...saidOf(to.to), ...(to.on === undefined ? {} : { on: to.on }) };
  }

  /** A message that came whole, let go bubble by bubble; the last one is there with the message itself. */
  async #bubbles(s: Hosted, running: Running, text: string): Promise<void> {
    const reply = s.reply!, gone = (): boolean => s.running !== running || running.abort.signal.aborted;
    const wait = (chars: number): Promise<void> => new Promise((done) => {
      const stop = (): void => { this.#clock.clearTimeout(timer); running.abort.signal.removeEventListener("abort", stop); done(); };
      const timer = this.#clock.setTimeout(stop, bubbleWait(chars));
      running.abort.signal.addEventListener("abort", stop, { once: true });
    });
    // Nothing was shown yet. A partially streamed call may already have buffered a
    // prefix of this same text. Feed the complete call once, in small pieces so the
    // sentence splitter also gets a chance to part a single long line.
    reply.reset();
    let shown = 0;
    for (const [chunk] of text.trimStart().matchAll(/[^\n]{1,128}\n?|\n/gu)) {
      const first = reply.shown === "", piece = reply.push(chunk!, true);
      if (piece === undefined) continue;
      if (!first) await wait(piece.length);
      if (gone()) return;
      reply.release();
      running.times?.bubble(s.followers);
      this.#emitLive(s, { type: "reply_bubble", text: piece, first, ...(first && s.answering !== undefined ? { replyTo: s.answering } : {}) });
      shown += piece.length;
    }
    if (shown > 0) await wait(text.length - shown);
  }

  /** What a bot began to write to the person and didn't send after all: nothing of it goes into the conversation. */
  unsaid(id: string): void { this.#sessions.get(id)?.reply?.reset(); }

  /** A bot corrects a message of its own, or takes it back (`text: null`). */
  async changeSaid(id: string, message: string, text: string | null): Promise<BotMessage> {
    const s = this.#botTalk(id), said = this.#messageAt(s, message);
    if (said === undefined || said.takenBack === true) throw new ContractError("not_found", `There is no message ${message} in this conversation.`);
    if (said.by !== "bot") throw new ContractError("refused", "That is the person's message; only your own can be changed.");
    const at = { threadId: "main", message, of: said.seq }, [r] = this.#logOf(s).read(said.seq, said.seq + 1);
    // Only files: the words are the line over them, as long as a page has it.
    if (text !== null) this.#record(s, { type: "driver", event: { type: MESSAGE_CHANGED_EVENT, ...at, text: r?.type === "driver" && r.event.type === "reply_files" ? text.slice(0, 500).toWellFormed() : text } }, true);
    else {
      this.#record(s, { type: "driver", event: { type: MESSAGE_TAKEN_BACK_EVENT, ...at, orders: [said.seq, ...this.#filesOf(s, said.seq)] } }, true);
    }
    await this.#held(s);
    return this.#messageAt(s, message)!;
  }

  /** What was just written of the talk is on the drive, so its answer may say so. */
  async #held(s: Hosted): Promise<void> {
    if (!(await this.settled(s.meta.id))) throw new ContractError("failed", "It couldn't be saved on this environment. Check that its disk has room.");
  }

  /** A reaction to a message, or one taken back (`emoji: null`). The person's to the bot's latest message reaches it by itself once it has stood a moment;
   *  one to an older message goes with the person's next message, unless the bot is at work: then it hears of it as of anything they send meanwhile. */
  async react(id: string, r: { message: string; emoji: string | null; by: Party; device?: string; piece?: string; words?: string }): Promise<{ seq: number }> {
    const s = this.#live(id);
    if (s.meta.kind !== "bot") throw new ContractError("refused", "Only messages of a bot's conversation have reactions.");
    if (s.asleep) throw new ContractError("bot_asleep", "can't reach the environment running this bot");
    if (!this.#runHere(s)) throw new ContractError("not_main", `this environment doesn't run ${s.meta.bot ?? id}'s conversation now`);
    const said = this.#messageAt(s, r.message);
    if (said === undefined || said.takenBack === true) throw new ContractError("not_found", "That message isn't in this conversation any more.");
    const piece = r.by === "person" ? r.piece ?? "0" : "0", ledger = this.#ledger(s);
    // A reaction to a file stands with the files, which have a place of their own under the words.
    const at = piece.startsWith("f") && said.by === "bot" && this.#logOf(s).read(said.seq, said.seq + 1).every((x) => x.type !== "driver" || x.event.type !== "reply_files") ? this.#filesOf(s, said.seq)[0] : said.seq;
    if (at === undefined) throw new ContractError("not_found", "That message has no files of its own.");
    if ((r.by === "person" ? ledger.on(said.id, piece) : said.reactions.bot) === (r.emoji ?? undefined)) return { seq: this.#logOf(s).length - 1 };
    const { seq } = this.#record(s, { type: "driver", event: { type: MESSAGE_REACTION_EVENT, threadId: "main", message: said.id, of: at, by: r.by, ...(piece === "0" ? {} : { piece }), ...(r.words === undefined || r.words.trim() === "" ? {} : { words: r.words.slice(0, REACTED_MAX).toWellFormed() }), emoji: r.emoji } }, true);
    if (r.by === "person") this.#settleReactions(s, r.device);
    await this.#held(s);
    return { seq };
  }

  #unreact(s: Hosted): void { if (s.reacted !== undefined) this.#clock.clearTimeout(s.reacted); delete s.reacted; }

  #settleReactions(s: Hosted, device?: string): void {
    this.#unreact(s);
    if (this.#ledger(s).untold().length === 0) return;
    s.reacted = this.#clock.setTimeout(() => {
      delete s.reacted;
      if (this.#closed || this.#sessions.get(s.meta.id) !== s || s.stopping || s.releasing || isEnded(s.view.status) || !this.#runHere(s)) return;
      for (const x of this.#ledger(s).untold()) {
        // Idle, only what is on its latest message starts a turn, and never one that was only taken back.
        if (s.running === undefined && (!x.latest || x.emoji === null)) continue;
        try { this.#accept(s, { from: "reaction", message: x.message, ...(x.piece === undefined ? {} : { piece: x.piece }), emoji: x.emoji, quoted: this.#quoted(s, x), at: x.at, device: device ?? "" }); }
        catch (err) { this.#warn(`session ${s.meta.id}: a reaction wasn't given to the bot: ${errorText(err)}`); }
      }
    }, REACTION_SETTLES_MS);
  }

  /** A sent message counts even if queued or steered. A reminder write must never fail that send. */
  #answeredInput(s: Hosted, seq: number): void {
    const hint = s.meta.inputHint;
    if (!hint || "closed" in hint || hint.seq >= seq) return;
    s.meta.inputHint = { seq, closed: true };
    try { this.#keepMeta(s, s.meta); }
    catch { this.#warn(`session ${s.meta.id}: couldn't save the reminder change`); }
  }

  #record(s: Hosted, body: SessionRecordBody, durableDriver = false): SessionRecord {
    // A blocking question the engine's going away withdrew says so (`cause`), whoever wrote the withdrawal: the person's Stop and a turn
    // that failed do not set `stopping` or `releasing`.
    if (body.type === "driver" && body.event.type === "question_resolved" && body.event["by"] === "aborted" && body.event["cause"] === undefined && (s.stopping === true || s.releasing === true)) {
      body = { ...body, event: { ...body.event, cause: "engine-stopped" } };
    }
    const log = this.#logOf(s);
    const epoch = this.#epoch?.();
    let record = {
      ...structuredClone(body),
      seq: log.length,
      sessionId: s.meta.id,
      ts: this.#clock.now(),
      ...(epoch === undefined ? {} : { epoch }),
    } as SessionRecord;
    const durable = { durable: body.type !== "driver" || durableDriver || answersQuestion(body.event) };
    try {
      log.append(record, durable);
    } catch (err) {
      if (!(err instanceof RecordTooLargeError)) throw err;
      // A message is refused back to its sender: cut in the log, its turn would run on text the log doesn't hold.
      if (body.type === "input") throw new ContractError("invalid", `the message is ${err.bytes} bytes as recorded, over the ${MAX_RECORD_BYTES} a conversation's log holds`);
      record = shrinkRecord(record, err.bytes) ?? record;
      this.#warn(`session ${s.meta.id}: a ${body.type} record of ${err.bytes} bytes had its long fields cut to fit the log`);
      log.append(record, durable);
    }
    indexReport(s, record);
    if (body.type === "input" && body.input.from === "user") this.#answeredInput(s, record.seq);
    const moved = body.type === "driver" && trackQuestion(s.questions, body.event, { seq: record.seq, ts: record.ts });
    const closed = s.closing?.shows === true;
    holdClosing(s, closingAfter(s.closing, record));
    this.#tell(s, record);
    // (One that begins to show is told with the status that follows its turn's end: a turn that begins at once leaves none.)
    if (moved || (closed && s.closing === undefined)) this.#emitView(s);
    return record;
  }

  /** Writes a record, or says why it couldn't; true when it was written. */
  #tryRecord(s: Hosted, body: SessionRecordBody, durableDriver = false): boolean {
    try {
      this.#record(s, body, durableDriver);
      return true;
    } catch (err) {
      this.#warn(`session ${s.meta.id}: a ${body.type} record wasn't written: ${errorText(err)}`);
      return false;
    }
  }

  /** The status is recorded first; the view follows the session's real state even when the disk refused the record. */
  #setStatus(s: Hosted, status: SessionStatus, failure?: SessionFailure | null): void {
    if (s.view.status === status && failure === undefined) return;
    this.#tryRecord(s, { type: "status", status, ...(failure === undefined || failure === null ? {} : { failure }) });
    const { failure: _was, ...rest } = s.view;
    s.view = { ...(failure === null ? rest : s.view), status, updatedAt: this.#clock.now(), ...(failure === undefined || failure === null ? {} : { failure }) };
    if (isEnded(status)) {
      this.#markEnded(s);
      if (this.graph.has(s.meta.id)) this.graph.ended(s.meta.id);
    }
    // A turn (or a compaction) began: its starter waits for it again (`waiting.children`, §9.5).
    if (status === "prompting" && this.graph.has(s.meta.id)) this.graph.busy(s.meta.id);
    this.#emitView(s);
  }

  /** Notes in the meta that the session ended, so a start needn't read its log. */
  #markEnded(s: Hosted): void {
    const status = s.view.status;
    if (status !== "stopped" && status !== "failed") return;
    const next: SessionMeta = {
      ...s.meta,
      ended: { status, at: s.view.updatedAt, ...(s.view.failure === undefined ? {} : { failure: s.view.failure }), ...(s.stopReason === undefined ? {} : { reason: s.stopReason.slice(0, 500) }) },
      ...(s.owed.size > 0 ? { owes: true as const } : {}),
    };
    try {
      writeJsonAtomic(sessionMetaPath(this.#home, next.bot, next.id), next);
      s.meta = next;
    } catch (err) {
      this.#warn(`session ${s.meta.id}: its meta wasn't marked ended: ${errorText(err)}`);
    }
  }

  /** A call into a driver to interrupt or stop it, given `INTERRUPT_GRACE_MS` before the host goes on without it. */
  async #bounded(s: Hosted, driver: SessionDriver, call: (d: SessionDriver) => Promise<void>, what: string): Promise<void> {
    let handle: ReturnType<Clock["setTimeout"]> | undefined;
    const late = new Promise<"late">((resolve) => {
      handle = this.#clock.setTimeout(() => resolve("late"), INTERRUPT_GRACE_MS);
    });
    try {
      const done = Promise.resolve().then(() => call(driver)).then(() => "done" as const);
      if ((await Promise.race([done, late])) === "late") {
        this.#warn(`session ${s.meta.id}: its driver didn't ${what} within ${INTERRUPT_GRACE_MS} ms; going on without it`);
      }
    } catch (err) {
      this.#warn(`session ${s.meta.id}: its driver failed to ${what}: ${errorText(err)}`);
    } finally {
      if (handle !== undefined) this.#clock.clearTimeout(handle);
    }
  }

  #patchMeta(s: Hosted, { planning, ...patch }: SessionSpecPatch): boolean {
    let changed = false;
    const next: SessionMeta = { ...s.meta };
    if (planning !== undefined && !Bun.deepEquals(planning ?? undefined, next.planning)) {
      if (planning === null) delete next.planning;
      else next.planning = { ...planning };
      changed = true;
    }
    for (const [k, v] of Object.entries(patch) as [Exclude<keyof SessionSpecPatch, "planning">, string | null | undefined][]) {
      if (v === undefined || next[k] === v) continue;
      if (v === null) {
        if (k === "computer" || next[k] === undefined) continue;
        delete next[k];
      } else next[k] = v;
      changed = true;
    }
    if (!changed) return false;
    writeJsonAtomic(sessionMetaPath(this.#home, next.bot, next.id), next);
    s.meta = next;
    s.view = { ...viewOfMeta(next, s.view.status, s.view.updatedAt, s.view.failure) };
    return true;
  }

  /** Cards shown here but owned by another environment. Keep these out of the
   *  local broker and its decisions. A list-only session already has its keeper's count. */
  #remoteCards = new Map<string, number>();

  /** A view can wait for a disk write before its listeners hear it. Keep the
   *  notifier's count with that snapshot, without adding a field to the wire. */
  readonly #localCounts = new WeakMap<SessionView, number>();
  localCardCount(view: SessionView): number {
    return this.#localCounts.get(view) ?? view.needsYou?.cards ?? 0;
  }

  setRemoteCards(sessions: readonly string[]): void {
    const before = this.#remoteCards, counts = new Map<string, number>();
    for (const id of sessions) counts.set(id, (counts.get(id) ?? 0) + 1);
    this.#remoteCards = counts;
    for (const id of new Set([...before.keys(), ...counts.keys()])) {
      if (before.get(id) === counts.get(id)) continue;
      const s = this.#sessions.get(id);
      if (s !== undefined && s.meta.kept?.listed === undefined) this.#emitView(s);
    }
  }

  #recountCards(): void {
    const pending = this.#approvals?.pending?.();
    if (pending === undefined) return;
    const counts = new Map<string, number>();
    for (const card of pending) if (card.session !== undefined) counts.set(card.session, (counts.get(card.session) ?? 0) + 1);
    for (const s of this.#sessions.values()) {
      const n = counts.get(s.meta.id) ?? 0;
      if (n === s.cards) continue;
      const first = s.cards === 0 && n > 0;
      s.cards = n;
      this.#emitView(s);
      // The member alone owns the card. Only the fact that the person is needed
      // reaches the lead, via the same durable notice queue as other engine notices.
      const lead = s.meta.project?.id;
      if (first && lead && lead !== s.meta.id && !s.copy && this.#sessions.get(lead)?.meta.project?.id === lead) {
        this.#owe(s, { to: lead, input: {
          from: "notice", label: "Approval needed",
          text: `${s.meta.title ?? "A member"} (${s.meta.id}) is waiting for approval. Open the member to review the card.`,
          deliveryId: `${ENGINE_DELIVERY_PREFIX}approval:${s.meta.id}:${this.#logOf(s).length}`,
        } });
        this.#settleOwed(s);
      }
    }
  }

  #viewOf(s: Hosted): SessionView {
    const graph = this.graph.has(s.meta.id) ? this.graph.fields(s.meta.id) : {};
    // The icon is the store's, never what a copied view carried: the one place every list, get and `session_changed` is built.
    const { icon: _copied, turnTokens: _then, manyAgents: _many, inputQuestion: _old, closing: _shown, ...was } = structuredClone(s.view);
    const listed = s.meta.kept?.listed;
    const view = listed === undefined ? was : { ...was, status: listed.status, updatedAt: listed.at, listed: true as const };
    if (s.statusLabel && !view.label && view.status === "idle") view.label = s.statusLabel;
    const hint = s.meta.inputHint;
    const closing = listed === undefined && s.closing?.shows === true ? s.closing.card : undefined;
    // (The card holds the question already: no reminder of the same words beside it.)
    if (this.#inputQuestions && hint && !("closed" in hint) && closing?.ask === undefined) Object.assign(view, { inputQuestion: { ...hint } });
    // So are a project's name and its main session's pin; a finished one's sessions stand alone, their copies here too.
    const about = view.project === undefined ? undefined : this.projects.get(view.project.id);
    if (about?.finishedAt !== undefined) delete view.project;
    else if (about !== undefined) {
      view.project = { id: view.project!.id, name: about.name };
      if (view.project.id === s.meta.id) Object.assign(view, { title: about.name, pinned: about.pinned === true });
    }
    const icon = this.icons.get(s.meta.id);
    const waits = s.meta.kind === "coding" ? s.queue.filter((q) => q.input.from === "user").length : 0;
    const shows = this.#shows.get(s.meta.id);
    const terminals = this.#terminals.get(s.meta.id);
    const remote = this.#remoteCards.get(s.meta.id) ?? 0;
    const result: SessionView = { ...view, ...(shows === undefined ? {} : { shows }), ...(terminals === undefined ? {} : { terminals }), ...(waits === 0 ? {} : { queued: waits }), ...structuredClone(this.#work.get(s.meta.id)), needsYou: listed?.needsYou ?? { cards: s.cards + remote, questions: s.questions.size + (closing?.ask === undefined ? 0 : 1) }, ...(closing === undefined ? {} : { closing: { ...closing } }), ...(s.running?.written === undefined ? {} : { turnTokens: s.running.written }), ...((many) => (many === undefined ? {} : { manyAgents: many }))(this.tasks.manyOf(s.meta.id)), ...graph, ...(icon === undefined ? {} : { icon }) };
    if (remote > 0 && listed === undefined) this.#localCounts.set(result, s.cards);
    return result;
  }

  #emitView(s: Hosted): void {
    if (s.meta.arriving !== undefined) return;
    const view = this.#viewOf(s);
    this.#out(s, () => this.#watchers.emit(view));
  }
}

/** Whether the event is an answer someone gave a question: kept as a message is, before the agent has it. */
const answersQuestion = (event: { type: string; [key: string]: unknown }): boolean =>
  event.type === "question_resolved" && !["aborted", "superseded", "timeout", "emit-failure"].includes(String(event["by"]));

function holdClosing(s: Hosted, closing: HeldClosing | undefined): void {
  if (closing === undefined) delete s.closing;
  else s.closing = closing;
}

/** Later messages win across environments. At the same message an explicit dismissal wins. */
function newerHint(s: Hosted, next: InputHint): boolean {
  const old = s.meta.inputHint;
  if (!("closed" in next)) for (const input of s.clientIds.values()) if (input.seq > next.seq) return false;
  return !old || next.seq > old.seq || (next.seq === old.seq && "closed" in next && !("closed" in old));
}

function specPatchOf(spec: SessionSpec): Pick<SessionMeta, "computer"> & Partial<Pick<SessionMeta, "title" | "backend" | "model" | "effort" | "root" | "routine" | "definition">> {
  const out: Pick<SessionMeta, "computer"> & Partial<Pick<SessionMeta, "title" | "backend" | "model" | "effort" | "root" | "routine" | "definition">> = { computer: spec.computer };
  for (const k of ["title", "backend", "model", "effort", "root", "routine", "definition"] as const) if (spec[k] !== undefined) out[k] = spec[k];
  return out;
}

// Project membership never makes a coding session a disposable child. Only the report destination changes.
/** Whether what comes of a session's turns is told to another: an agent's, a project member's, and one another session's agent started. */
function reports(meta: SessionMeta): boolean {
  if (meta.kind !== "coding") return meta.kind === "agent" || isForkedTask(meta);
  return meta.project === undefined ? meta.reports === true : meta.project.id !== meta.id;
}

/** Whether a turn's end is told. `origin`: what started that turn (none: no turn ran). A coding session that another's agent started tells that one
 *  what came of the turns nobody typed: one the person started there is between them. */
function reportsTurns(meta: SessionMeta, origin: TurnOrigin | undefined): boolean {
  return reports(meta) && (meta.kind !== "coding" || meta.project !== undefined || (origin !== undefined && origin !== "user"));
}

function viewOfMeta(meta: SessionMeta, status: SessionStatus, updatedAt: number, failure?: SessionFailure): SessionView {
  return {
    id: meta.id,
    kind: meta.kind,
    computer: meta.computer,
    status,
    startedAt: meta.startedAt,
    updatedAt,
    ...(failure === undefined ? {} : { failure }),
    ...(meta.bot === undefined ? {} : { bot: meta.bot }),
    ...(meta.parent === undefined ? {} : { parent: meta.parent }),
    ...(meta.title === undefined ? {} : { title: meta.title }),
    ...(meta.pinned === undefined ? {} : { pinned: meta.pinned }),
    ...(meta.label === undefined ? {} : { label: meta.label }),
    ...(meta.under === undefined ? {} : { under: meta.under }),
    ...(meta.transcript === "short" || meta.transcript === "all" ? { transcript: meta.transcript } : {}),
    ...(meta.pins === undefined ? {} : { pins: meta.organizedAt?.pins ?? 0 }),
    ...(meta.unread === undefined ? {} : { unread: meta.unread }),
    ...(meta.seen === undefined ? {} : { seen: meta.seen }),
    ...(meta.awake === undefined ? {} : { awake: meta.awake }),
    ...(meta.archived === undefined ? {} : { archived: meta.archived }),
    ...(meta.archivedWhy === undefined ? {} : { archivedWhy: meta.archivedWhy }),
    ...(meta.backend === undefined ? {} : { backend: meta.backend }),
    ...(meta.model === undefined ? {} : { model: meta.model }),
    ...(meta.effort === undefined ? {} : { effort: meta.effort }),
    ...(meta.shellMode === undefined ? {} : { shellMode: meta.shellMode }),
    ...(meta.attachedComputer === undefined ? {} : { attachedComputer: meta.attachedComputer }),
    ...(meta.level === undefined ? {} : { level: meta.level }),
    ...(meta.planning === undefined ? {} : { planning: { ...meta.planning } }),
    ...(meta.chat === undefined ? {} : { chat: meta.chat }),
    ...(meta.private === undefined ? {} : { private: true as const }),
    ...(meta.sideOf === undefined ? {} : { sideOf: meta.sideOf }),
    ...(meta.branchOf === undefined ? {} : { branchOf: meta.branchOf }),
    ...(meta.root === undefined ? {} : { root: meta.root }),
    ...(meta.routine === undefined ? {} : { routine: meta.routine }),
    ...(meta.project ? { project: { ...meta.project } } : {}),
    ...(meta.definition === undefined ? {} : { definition: meta.definition }),
    ...(meta.earlier === undefined || meta.earlier.length === 0 ? {} : { rebasedAt: meta.earlier[meta.earlier.length - 1]!.at }),
  };
}

function stopReasonOf(end: Partial<TurnEnd>): AgentStopReason {
  if (end.reason === "failed") return end.failure === "sign-in" ? "sign-in" : end.failure === "crashed" ? "crashed" : end.failure === "stalled" ? "stalled" : "error";
  if (end.reason === "refusal" || end.reason === "cancelled" || end.reason === "stopped") return end.reason;
  return "end_turn";
}
