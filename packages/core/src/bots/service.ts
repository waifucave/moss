// The bots on this computer (spec §6): every plugin's `bot` entry, the user layer over it, and each bot's one
// conversation and its side threads, hosted by the durable session host. Owner: lane D.
//
// * **A bot is a plugin's `bot` entry** (plugin-bot.ts), read from the plugin registry (lane B; its fake until B-M1)
//   and followed live: a bot whose plugin appears, changes, goes off or goes away is added, updated or removed.
// * **One continuous conversation per bot** (§6.3): the bot's main session, `b_<bot>` (sessions/ids.ts), opened when
//   the bot appears and released, never stopped, when it goes, so it continues where it was when the bot returns,
//   after a restart too. A new conversation opens with the bot's greeting, once.
// * **Side threads** (§6.4, §7): a routine's run gets a session of its own under the bot, with the same instructions
//   and memory, on the computer that holds the routine; its short result is given to the bot's main conversation as
//   a notification the person does not see (`notify`, contracts/session-host.ts), the bot takes a turn on it and
//   writes it up in its own words, and the side thread ends. Only when the bot cannot write it up — the conversation
//   stopped or failed, or its turn on the notification failed — is the raw result posted as it was (`routine_result`),
//   once. A run a crash cut off says it was interrupted when its bot loads again, and ends. The routine
//   engine that decides when runs happen is M3's; `runSideThread` is its door.
// * **Tasks** (§6.4): `Fork` gives a copy of the bot, which knows the conversation, one task beside it (`fork`), in a side thread that names no routine. Its report comes
//   as an agent's does.
// * **A bot that breaks its own files** (§6.1 lets it edit its plugin folder) keeps running on its last good version,
//   so it can still fix them; the reason is logged.
// * **The user layer** (user-layer.ts) wins field by field over the plugin; model, effort and instructions apply at
//   the next turn (§5.6, §6.3), since drivers read the bot through `current()` at each turn start.
// * **The model**: the user layer's, else the plugin's default when the user has a key for it, else the user's
//   default model (§6.1).
// * **State** (`BotView.state`): `paused` while the pause switch is on, `thinking` while the main conversation runs a
//   turn, `asleep` with no connection to the computer running it (§6.4), otherwise `idle`.
// * **The computer running the bots** (§6.4, main-computer.ts): every bot's main conversation runs on the runner, the
//   lease's holder. The gate (gate.ts) starts its turns only there; elsewhere what the user and other sessions send it
//   is relayed to the runner (`deliverTo`, `sendUserTo`; lane H's link). This computer:
//   * **taking the bots over** catches each conversation up: a turn the old runner never ended is ended interrupted,
//     its unfinished calls recorded as maybe having run there, never run again (`DurableSessionHost.catchUp`);
//   * **losing them** (its lease lapsed or went to another computer) interrupts what runs, since it may no longer act;
//   * **handing them back** to a returning main (`handBack`) starts no new turn, waits for each bot's running turn to
//     end, then gives the lease up: a bot moves between turns, never in the middle of one;
//   * **writes memory** only while it runs the bots (the starter memories, §6.5): the others get copies (lane H).
// * **The pause switch** (§9.2, `bots.pause`; the owner's decision of November 6, it pauses everything): the user's
//   alone. On, no new turn starts for a bot, a side thread or a background agent (messages wait), routines don't start
//   (`runSideThread` refuses), and what runs is held at its next tool call (`mayAct`, `whenMayAct`), delegated agents
//   included. Off, the held work goes on and what waited runs. The user's own coding sessions aren't paused.
// * **J's placement** (`botsRunHere`, `placement`, `computerFor`): which bots this computer runs and where each runs,
//   for the folder tree; and a session's scratch folder as a tree path (`scratchFor`), for J's MCP router.
//
// The driver of each session comes from `DriverFactory`: lane A's embedded runtime once A-M1 merges; tests use the
// contracts' FakeSessionDriver.
import { notRunningReason } from "../runtime-sdk/model-plugins/local-servers";
import { NO_DEFAULT_MODEL_CODE, noDefaultModelReason } from "../default-model";
import {
  MOSS_ERR, type BotView, type Caller, type ChangeResult, type Level, type RoutineRunView, type SessionView, type SpokenWords, type Text, type TurnOrigin, type UserMessageInput,
} from "@waifucave/moss-protocol";
import type { Clock } from "../contracts/clock";
import { ContractError, Listeners, type Unsubscribe } from "../contracts/common";
import type { PluginRegistry } from "../contracts/plugin-registry";
import { DELIVERY_ID_MAX, type DeliveredInput, type Disposition, type SessionDriver, type TurnEnd, type UserInput } from "../contracts/session-host";
import type { DurableSessionHost, PersonsInput } from "../sessions/durable-host";
import type { BotGate } from "./gate";
import { memoryBlock } from "./prompt";
import { isOwnWork } from "./own-work";
import type { CopyPoint } from "../runtime-sdk/turn-loop/copied-chat";
import { EXCHANGE_DEPTH_LIMIT } from "../sessions/exchange-depth";
import { visualAnswersOn } from "./visual-answers";
import { withBotReplies } from "./basic-replies";
import { botSegment, mainSessionIdFor, mintSessionId } from "../sessions/ids";
import { newSessionShellMode, type ShellMode } from "../tree/route";
import { readJson, writeJsonAtomic } from "../sessions/atomic-file";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { seedMemory } from "./memory";
import { sweepOwnTempFiles } from "../fence/own-files";
import { livePlaceOf } from "../fence/live-mounts";
import { ensureEntryHome } from "../mount/scratch-entry";
import { botPaths, botStateFile, homeTreePath, peerFilesDir, sessionScratchDir, type BotPaths } from "./paths";
import { ensurePeerFolder, writePeerFile } from "./peer-files";
import { outdirPath } from "../sessions/outdir";
import { botEntries, loadPluginBot, type PluginBot } from "./plugin-bot";
import { parseUserLayerPatch, userLayerFields, UserLayerStore, type UserLayer, type UserLayerField } from "./user-layer";
import type { BotProviderConsent, ProviderConsent } from "./provider-consent";
import { BotOrder, FORK_BACKEND, isForkedTask } from "@waifucave/moss-protocol";
import type { ArchivedBot, BotFace, BotMaker, BotMoveJournal, BotPatch, BotRecordView, BotSummary } from "@waifucave/moss-protocol";
import { projectRecords } from "../sessions/wire";
import { readJson as readJsonFile } from "../sessions/atomic-file";
import { defaultBotForMove } from "./default-bot";
import { markDefaultBotTouched, refreshDefaultBot } from "./default-bot-refresh";
import { moveInputs, pendingPluginBots } from "./move";
import { botOrderFile, readMarkFile, type BotRecordStore, type SyncedBotFields } from "./records";
import type { BotSource } from "./source";
import { hostOs } from "../tree/names";
import { ENDING_QUESTION, endingOf, wantedToSay } from "../routines/ending";
import type { OutboxHooks } from "../links/outbox";

/** A bot as it stands now: its plugin's entry under the user layer. */
export interface EffectiveBot {
  id: string;
  name: Text;
  /** The `<bot-instructions>` text (§6.1). */
  instructions: string;
  model: string;
  /** Who chose the model: the user (the bot's user layer), the user's default model (the plugin named none, or one the
   *  user has no key for), or the bot's plugin, whose provider the user approves once (provider-consent.ts). */
  modelFrom: "user" | "default" | "plugin";
  /** The plugin's model tag comes from MOSS's own bundled plugin, as staged (`BotServiceOptions.bundledChoice`, once per load): it
   *  asks nothing, like the user's own choice. Only with `modelFrom: "plugin"`. */
  modelBundled?: true;
  effort?: string;
  /** The model it is set to, when that one has ended: `model` is then the one that takes its place (`model-ended.ts`). */
  movedFrom?: string;
  theme?: string;
  layout?: string;
  greeting?: string;
  /** The bot's browser tabs may reach the LAN: the person's setting, from the user layer only (never the plugin's). */
  lan?: boolean;
  /** The fields the user layer sets. */
  userLayer: UserLayerField[];
}

/** What a session's driver knows about the bot it runs. */
export interface BotSessionContext {
  readonly botId: string;
  readonly sessionId: string;
  readonly kind: "bot" | "side-thread";
  /** The computer running the session (§6.4). */
  readonly computer: string;
  /** The bot's memory, agents' transcripts and scratch, which the system prompt names (§6.5). */
  readonly paths: BotPaths;
  /** A side thread's level (its routine's, once its card was answered, §7); undefined: the computer's. */
  readonly level?: Level;
  /** How this session's calls pick their computer, as recorded for it (`shellMode` of its meta): `attached` or `by-folder`.
   *  Absent, or any value this version doesn't know, is `by-folder`. */
  readonly shellMode?: string;
  /** The session this one was started from (a side thread's bot conversation): an attached session starts on its parent's
   *  current computer. */
  readonly parentSession?: string;
  /** The bot's conversation this session begins as a copy of (a routine's run that is to know it, `runtime-sdk/turn-loop/copied-chat.ts`). */
  readonly copyOf?: string;
  /** With `copyOf`: the task it does (`BotService.fork`), and the step of the conversation that gave it. Without it, it is a routine's run. */
  readonly task?: { title: string; point?: CopyPoint };
  /** That copy is of what MOSS keeps of the conversation, in words, not of what the model has read. */
  readonly copyInWords?: true;
  /** The device an attached session acts on, as recorded for it (`attachedComputer` of its meta); absent: its own computer. */
  readonly attachedComputer?: string;
  /** The session attached to another computer (a device id): the host records it, so a restart and a takeover keep it. */
  attachedChanged?(device: string): void;
  /** Every environment it has been attached to, as its attach record keeps them (`TreeRouter.visitedRecord`). */
  readonly attachedVisited?: readonly string[];
  visitedChanged?(visited: readonly string[]): void;
  /** Who the session is when it calls anything, its bot named (§5.4; the controller's L-M1 answer): the runtime binds
   *  each tool call's caller from this, never from what a plugin says (R7). */
  readonly caller: Extract<Caller, { kind: "session" }>;
  /** The bot now: a driver reads the model, effort and instructions at each turn start (an instructions edit reopens
   *  its runtime under the new prompt). While a turn or a compaction runs it is the bot as checked when it started
   *  (its provider the user allowed): a plugin that changes its model then reaches the next turn, which checks it
   *  again (#311 B1). */
  current(): EffectiveBot;
  /** Whether an agent this session starts may run on `model` (#311 S1): the bot's own user-chosen provider, one granted
   *  for the bot, or the user's yes on the card now. Absent: no check. */
  providerCheck?(model: string, origin?: TurnOrigin): Promise<ProviderConsent>;
  /** The memory block of the system prompt (§6.5), read fresh each time the driver builds or rebuilds its prompt. `shell`:
   *  how the session's calls pick their computer, for what the block teaches of the other computers (by-folder when left out). */
  memoryBlock(o?: { shell?: "attached" | "by-folder" }): string;
  /** Whether the session may start a tool call or a memory write now (§6.4 "Fencing the old main", §9.2): false once
   *  this computer stops running the bots or the pause switch goes on. The driver checks it before each call. */
  mayAct(): boolean;
  /** Resolves once `mayAct` says yes: a turn the pause switch holds waits here at its next tool call, and goes on
   *  when the user resumes (the owner's decision of November 6). Rejects when `signal` aborts. */
  whenMayAct(signal?: AbortSignal): Promise<void>;
  /** The pause switch alone: a running computer use call ends with it (`turn-loop/held-acts.ts`). */
  readonly pause?: { mayAct(): boolean; watch(fn: () => void): () => void };
  /** Whether a turn may start now (the durable host's `mayStart`): no while paused, and for a bot's conversation while
   *  this computer isn't the runner or is handing its bots back. A driver asks it of a turn its runtime starts on its
   *  own (a background task's notification), which no host turn covers; without it, `mayAct` stands in. */
  mayStart?(): boolean;
  /** Resolves once `mayStart` says yes; rejects when `signal` aborts. */
  whenMayStart?(signal?: AbortSignal): Promise<void>;
  /** Whether the cached prompt has expired: the turn starting now rebuilds the harness blocks (the MCP block, the
   *  devices block, the `computer` lists) without compacting (§6.1). */
  cacheCold(): boolean;
  /** A background task of the session's runtime finished, failed or was stopped (lane A's ask): the driver hands its
   *  notification here instead of starting a turn itself. The host records it and folds it into the running turn, or
   *  starts a turn for it (`origin: "task-notification"`) once the pause, the lease and the update gate let one start;
   *  the driver then runs that turn through `turn()` like any other. Optional (lane A's ask): a driver whose context
   *  has none keeps holding such a turn until the session may start one. One wake per notification.
   *  A storm of `event` wakes (a monitor that keeps reporting) never piles up: while a turn runs or one is queued for
   *  the session (behind the pause, the lease or the update gate too), further events merge into one pending wake per
   *  task, with that task's latest text and how many came, delivered as that turn ends (the first starts a turn, the
   *  rest fold into it); it answers `queued` meanwhile. */
  wake?(input: Omit<Extract<DeliveredInput, { from: "task" }>, "from">): Promise<{ disposition: Disposition; seq: number }>;
}

/** How a message reaches a bot's conversation on another computer (lane H's link: `peer.session.send`, and a bot's
 *  or a routine's message to the session there). */
export interface BotRelay {
  /** `peer.session.send`: the message as its device sent it (its signature too, which the runner checks), the device,
   *  and this computer's stamp. */
  sendUser(computer: string, session: string, p: { message: UserMessageInput; device: string; sentAt: number; spoken?: SpokenWords; person?: true }): Promise<{ seq: number }>;
  /** The person's message to a session other than a bot's conversation (an agent, a coding session) that runs on `computer`:
   *  tried through the outbox's window, then refused "Not delivered: <computer> is off"; never held, never kept as a draft. */
  sendUserToSession?(computer: string, session: string, p: { message: UserMessageInput; device: string; sentAt: number; spoken?: SpokenWords; person?: true }): Promise<{ seq: number }>;
  /** Another session's message. `waitingFor` (`seq` is then 0: recorded nowhere yet): an agent's report or a routine's
   *  result held in the outbox for that computer, which arrives once when it is back, or a message that computer answers
   *  but hasn't taken yet. A message for a computer that stays off through the outbox's window is refused, "Not
   *  delivered: <computer> is off". */
  deliver(computer: string, session: string, input: DeliveredInput): Promise<{ disposition: Disposition; seq: number; waitingFor?: string }>;
  /** Stops a session that runs on `computer` (`TaskStop` on a copy here): `stopped` once it did; refused when that
   *  computer stays off through the outbox's window (the session may still be running there). */
  stop?(computer: string, session: string, reason?: string, o?: { seenSeq?: number }): Promise<{ stopped: boolean; waitingFor?: string }>;
  /** The outbox's hooks into this side's host (links/outbox.ts `LinkOutbox.attach`), set once the host exists. */
  attach?(hooks: OutboxHooks): void;
  /** Tries what waits in the outbox now (the lease moved). */
  flush?(): void;
}

/** The person's message as it goes to the environment that runs the session: as its device sent it, with what a talk says beside it. `person`: they
 *  wrote it here themselves (`KeptAct.person`). */
const relayed = (input: PersonsInput, message: UserMessageInput, person?: true) => ({ message: { ...message, sentAt: input.sentAt }, device: input.device, sentAt: input.sentAt, ...(input.spoken !== undefined ? { spoken: input.spoken } : {}), ...(person === undefined ? {} : { person }) });

export type DriverFactory = (ctx: BotSessionContext) => SessionDriver;

/** The delivery id of a side thread's result in its bot's conversation: the same for the run's real result and for the
 *  "interrupted" a restart posts for it, so the conversation takes one of them. */
export function routineResultId(sideThread: string): string {
  return `routine-result:${sideThread}`.slice(0, DELIVERY_ID_MAX);
}

/** The delivery id of the posted (shown) fallback for a side thread's result, when its bot could not write the
 *  notification up: its own id, so the fallback lands once beside the notification, never instead of it. */
export function routineShownId(sideThread: string): string {
  return `routine-shown:${sideThread}`.slice(0, DELIVERY_ID_MAX);
}

/** A side thread's finished result, as its bot's conversation is told it (`#postRoutineResult`). `note` is one plain
 *  line the notification carries beside the report (a routine model that fell back to the bot's own). */
interface RoutineResultNotice {
  routine: string;
  name: string;
  sideThread: string;
  text: string;
  /** The person's words for a run that failed; its bot reads `text`. */
  said?: string;
  failed: boolean;
  at?: number;
  note?: string;
  lately?: string;
  unasked?: true;
}

/** Why a bot stopped running here: switched off, or let go of for good (archived, or its plugin removed). */
export type BotRemovedReason = "off" | "archived" | "removed";

export type BotServiceEvent =
  | { type: "bot_changed"; ts: number; bot: BotView }
  /** `reason`: `off`, the bot is only switched off (its plugin disabled, or not loading): it keeps what it is owed and comes back
   *  as it was; `archived` or `removed`, it let go of its conversation for good (`BotService.letGo`). The engine's own: the
   *  protocol's event carries no reason (daemon-parts.ts sends it without). */
  | { type: "bot_removed"; ts: number; id: string; reason: BotRemovedReason }
  | { type: "session_changed"; ts: number; session: SessionView }
  /** The person deleted a session (`session.delete`). */
  | { type: "session_removed"; ts: number; id: string }
  /** The person deleted a bot (`bot.delete`): what is kept by its id elsewhere (saved rules, shell grants) goes too. */
  | { type: "bot_deleted"; ts: number; id: string }
  | { type: "bots_paused"; ts: number; paused: boolean }
  // Bots as engine data (lane BT; protocol bots.ts), with records as the source.
  | { type: "bot_record_changed"; ts: number; bot: BotRecordView }
  | { type: "bot_record_removed"; ts: number; id: string }
  | { type: "bot_summary_changed"; ts: number; summary: BotSummary }
  | { type: "bot_order_changed"; ts: number; order: BotOrder }
  | { type: "bots_moved"; ts: number; journal: BotMoveJournal };

export interface BotServiceOptions {
  home: string;
  /** This computer's name in the folder tree (§9.1). */
  computer: string;
  /** Whether this computer gives a bot's shell the other computers' files as a live folder (lane XC's mount,
   *  `MountManager.canMount`): the memory block then says where. */
  canMount?: () => boolean;
  /** The person's `computers.mode` as stored, read live (`settings.ts` `computersModeFrom`): a session that starts now records
   *  the mode it names (not set: the product's default, `DEFAULT_SHELL_MODE`; a value this version doesn't know: `by-folder`). A session already
   *  recorded keeps its own whatever this says. */
  shellMode?: () => string | undefined;
  registry: PluginRegistry;
  /** Where the bots come from (`bots/source.ts`, THE switch): `plugins` (today's) unless `records` is given. */
  source?: BotSource;
  /** The bots as engine data, with `source: "records"` (required then). */
  records?: BotRecordStore;
  /** Whether the move offers the default bot (Alpha, default-bot.ts); true unless a test of something else says no. */
  defaultBot?: boolean;
  /** A bot's empty conversation opened: whether the bot begins by itself, so its greeting isn't written (`own-work.ts`). */
  opened?(id: string): Promise<"began" | "owed" | "no">;
  /** Built with this gate's `mayStart` and its main computer's `epoch` (wiring.ts does both). */
  host: DurableSessionHost;
  /** When bots may think here: the runner (lane H's lease) and the pause switch. */
  gate: BotGate;
  /** Reaches a bot's conversation on the computer running it, when that isn't this one; without it, such a message is
   *  refused `bot_asleep`. */
  relay?: BotRelay;
  /** Whether a session's cached prompt has expired (compaction.ts); without it, always. */
  cacheCold?(sessionId: string): boolean;
  /** A copy of a bot's conversation begins to run on its model; the answer says it is over (`CacheTimedCompaction.reading`). */
  copyReads?(mainSession: string): (used: boolean) => void;
  /** Whether a conversation is so long that a copy of it would soon have to shorten itself (`routines/copy-cost.ts` `COPY_FULL`). */
  nearlyFull?(mainSession: string, model: string): boolean;
  /** The user's home folder, which the folder tree names `home/<this computer>/` (§9.1); the OS's by default. */
  userHome?: string;
  /** Background agents and coding sessions a restart left dormant, handed over at start to be reattached (lane K's
   *  `AgentManager.reattach`, which gives each its driver again). */
  reattach?(sessions: SessionView[]): Promise<void> | void;
  drivers: DriverFactory;
  /** Asks before a bot spends a provider its plugin chose (provider-consent.ts); without it, no turn asks. */
  providerConsent?: BotProviderConsent;
  clock: Clock;
  /** The user's default model and effort (§6.1). */
  defaultModel(): { model: string; effort?: string };
  /** Whether the user has a key for a model; default: for every model. */
  hasKeyFor?(model: string): boolean;
  /** Whether a model can be set as a bot's (`models-list.ts` `modelOffer`): `absent` refuses `bot.setUserLayer` with
   *  words the picker shows; `starting` is accepted (the session reopens on the plugins' catalog once it lands).
   *  Default: every model is offered. */
  modelOffer?(model: string): "offered" | "starting" | "absent" | "not-running";
  /** Where a model that has ended goes, and the sentence that says so (`model-ended.ts`); undefined for one that is still served. */
  movedOn?(model: string, effort?: string): { model: string; effort?: string; from: string; text: string } | undefined;
  /** The name of a model that has ended, for the line that says so; undefined for one that is still served. */
  endedName?(model: string): string | undefined;
  /** Asks the local servers again where their answer is out of date (`LocalServers.refresh`, at most 1.5 s), before a
   *  decision that needs a fresh fact: a bot made or edited on a local model. Default: nothing to ask. */
  refreshModels?(): Promise<void>;
  /** What MOSS's own bundled plugin chose for a bot, read from its manifest's bytes as staging verified them (the
   *  daemon's: `source` `bundled`, its folder in the staged copy, the manifest's digest the staged one), or undefined
   *  for any other plugin. Asked once per bot load: a loaded model tag equal to the verified bytes' asks
   *  nothing, so the exemption holds for the tag the bot runs, whatever was on disk when the registry read it.
   *  Without it, nothing is exempt (every plugin's choice asks). */
  bundledChoice?(plugin: { id: string; folder: string; source: PluginBot["source"] }): BundledChoice | undefined;
  /** The URL the app loads a plugin's file from (a bot's portrait); none until the core serves plugin assets. */
  assetUrl?(pluginId: string, path: string): string | undefined;
  warn?(message: string): void;
}

/** The model the verified bytes of a bundled plugin's manifest choose for its bot (its `contributes.bot`). */
export interface BundledChoice {
  model?: string;
}

/** A routine's run, as the routine engine (M3) hands it over. */
export interface SideThreadRun {
  /** The routine's id (its file's `id`, §7). */
  routine: string;
  name: string;
  /** The routine's instructions, which start the run. */
  text: string;
  /** The computer that holds the routine; default this one. */
  computer?: string;
  /** The level the run gets: the routine's own, once its card was answered, else its computer's (§7). */
  level?: Level;
  /** The model (and effort) the routine's file names for its runs; without them, the bot's own. An unavailable
   *  model falls back to the bot's own, said in one plain line in the result notification. */
  model?: string;
  effort?: string;
  /** Told the side thread's id as the run starts (`routine.runNow` answers with it). */
  onSession?(id: string): void;
  /** Its result stays with whoever ran it: nothing of it is posted (a look, `own-work.ts`). */
  quiet?: true;
  /** Of a routine its bot made in a turn nobody asked for (`TurnInput` `unasked`). */
  unasked?: true;
  /** The run begins as a copy of the bot's conversation as it is then. */
  chat?: boolean;
  /** Its report comes whatever it says: a reminder the person asked for. Otherwise one that has nothing to say is reported to nobody (`routines/ending.ts`). */
  always?: boolean;
  /** What its bot reads with the report, for it alone. */
  lately?(): string;
}

/** How long a hand-back waits for the bots' running turns to end before it gives up (they stay here). */
export const HAND_BACK_MAX_MS = 10 * 60_000;

/** The longest result a side thread posts into the main conversation (`RoutineRunView.summary`'s cap). */
export const SIDE_THREAD_RESULT_MAX_CHARS = 4_000;

/** How many of a bot's tasks run at once (`BotService.fork`): each of its steps reads the whole conversation again, out of the cache. */
export const FORKS_MOST = 3;
/** The longest report of a task its conversation is handed; a longer one is kept whole in a file it names. */
export const FORK_REPORT_MAX = 8_000;

/** How far back a record bot's conversation is read for its last line (`bot.summaries`), and how much at a time. */
const SUMMARY_SCAN = 2_000;
const SUMMARY_PAGE = 200;
/** The events that make a bot's last line, and who it is from. */
const SUMMARY_FROM: Readonly<Record<string, "user" | "bot" | "note">> = {
  user_message: "user", assistant_message: "bot",
  routine_result: "note", note: "note", plugin_message: "note",
};

/** A message as one line for MOSS's list: line breaks and hiding characters as spaces, at most 200 characters. */
function summaryLine(text: string): string {
  const one = text.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, " ").trim();
  return (one.length <= 200 ? one : `${one.slice(0, 199)}…`).toWellFormed();
}

/** The person's answer to a bot's question as one line: what they answered, or that they skipped it, from the question's own record. The
 *  message itself is written for the bot. */
function answerLine(before: readonly unknown[], callId: string): string {
  const e = before.findLast((x) => (x as { type?: unknown }).type === "question_resolved" && (x as { callId?: unknown }).callId === callId) as { answers?: Record<string, string>; skipped?: boolean } | undefined;
  if (e?.skipped === true) return "Skipped a question";
  return Object.values(e?.answers ?? {}).join(" · ") || "Answered a question";
}

/** How many times a turn checks its bot's provider again when the plugin changes it while the user is asked. */
const SETTLE_ROUNDS = 5;
/** How long the person's message to a record bot waits for the runner's copy of its conversation (`awaitConversation`),
 *  under the app's own 30 s wait for its send, so the app hears the answer (`bot_asleep`). */
export const CONVERSATION_COPY_WAIT_MS = 20_000;

type WakeInput = Omit<Extract<DeliveredInput, { from: "task" }>, "from">;

/** A session's merged `event` wakes, one per task, waiting for its turn to end. */
interface PendingWakes {
  tasks: Map<string, { text: string; count: number }>;
  off: () => void;
}

interface Live {
  /** The bot's id. */
  id: string;
  /** Its plugin's entry, with the plugins as the source; absent for a record (`BotSource` `records`). */
  plugin?: PluginBot;
  mainSession: string;
  /** A record bot's summary as last sent (`bot_summary_changed`), and its follow of the conversation. */
  lastSummary?: string;
  offSummary?: Unsubscribe;
  /** The last view `bot_changed` carried, to tell a real change. */
  lastView?: string;
}

interface BotState {
  bot: string;
  firstSeen: number;
  seededMemory: boolean;
}

export function plainText(text: Text): string {
  return typeof text === "string" ? text : text.en;
}

export class BotService {
  readonly #o: BotServiceOptions;
  readonly #layers: UserLayerStore;
  readonly #bots = new Map<string, Live>();
  /** By session, the model as checked for the turn or compaction running now (`ctx.current()`, #311 B1). */
  readonly #pins = new Map<string, Pick<EffectiveBot, "model" | "modelFrom" | "modelBundled">>();
  /** By side thread, the model its routine's file named (checked at the run's start): `ctx.current()` runs on it
   *  instead of the bot's own for that run alone. */
  readonly #sideModels = new Map<string, { model: string; effort?: string }>();
  /** The sessions that began as a copy of their bot's conversation (`isCopy`). */
  readonly #copies = new Set<string>();
  /** The level each running routine works at (`runLevel`). */
  readonly #sideLevels = new Map<string, Level>();
  /** The routine results whose notification a turn has yet to answer (by side thread): watched until that turn ends,
   *  so a failed write-up still shows the raw result once (`#armRoutineWatcher`). `seqs`: the notification's record
   *  seqs (its first record, its put-backs), which a `turn_started` names when its turn takes it. */
  readonly #routineWatchers = new Map<string, { off: () => void; seqs: Set<number> }>();
  /** Each session's merged `event` wakes, waiting for its turn to end. */
  readonly #wakes = new Map<string, PendingWakes>();
  readonly #events = new Listeners<BotServiceEvent>();
  /** Bots being archived now: let go of before their record leaves the store. */
  readonly #lettingGo = new Set<string>();
  /** Record bots whose conversation another computer runs and this one doesn't hold yet: opened when the runner's copy
   *  of it arrives (`#add`). */
  readonly #awaitingCopy = new Set<string>();
  /** The messages waiting for such a copy (`awaitConversation`): each settles when it comes, or at `stop`. */
  readonly #copyWaits = new Set<(err?: ContractError) => void>();
  readonly #warn: (message: string) => void;
  #offs: Unsubscribe[] = [];
  #sync: Promise<void> = Promise.resolve();
  #started = false;
  /** What this computer last knew: whether it ran the bots, and which computer did. */
  #ranHere = false;
  #lastRunner: string | undefined;

  constructor(opts: BotServiceOptions) {
    this.#o = opts;
    this.#layers = new UserLayerStore(opts.home);
    this.#warn = opts.warn ?? (() => {});
    if (opts.source === "records" && opts.records === undefined) throw new ContractError("invalid", "records as the bots' source needs the records store");
    this.#records = opts.source === "records" ? opts.records : undefined;
  }

  /** The records store, with records as the source (`BotSource`); undefined with plugins as the source. */
  readonly #records: BotRecordStore | undefined;

  get records(): BotRecordStore | undefined {
    return this.#records;
  }

  /** Loads every bot, opens (or reattaches) each one's conversation, and follows the registry from then on. */
  async start(): Promise<void> {
    if (this.#started) return;
    this.#started = true;
    this.#ranHere = this.#o.gate.main.runsHere();
    this.#lastRunner = this.#runner();
    this.#offs.push(this.#o.host.watch((view) => this.#onSession(view), { private: true }));
    const records = this.#records;
    if (records !== undefined) {
      // Bots as engine data: the records are the bots; the one-time move runs first, once.
      this.#offs.push(records.watch((change) => this.#onRecord(change)));
      await this.#runMove();
    } else {
      this.#offs.push(this.#o.registry.watch(() => void this.#queueSync()));
      // A plugin's tree edited in place with nothing else changed (a bot's instructions file, the builder's edit): `watch`
      // doesn't report it, and the bot would keep the instructions it was loaded with.
      const offTrees = this.#o.registry.watchTrees?.(() => void this.#queueSync());
      if (offTrees !== undefined) this.#offs.push(offTrees);
    }
    this.#offs.push(this.#o.gate.main.watch(() => void this.#queueSync(() => this.#onRunnerChanged())));
    await this.#queueSync();
    // Runs a crash cut off whose bot is no longer installed: ended too, with the result posted for when it returns.
    const host = this.#o.host;
    const orphans = new Set(host.list({ kind: "side-thread" }).filter((s) => s.bot !== undefined && !this.#bots.has(s.bot)).map((s) => s.bot!));
    for (const bot of orphans) await this.#endCutOffRuns(bot, mainSessionIdFor(bot));
    const dormant = [...host.list({ kind: "agent" }), ...host.list({ kind: "coding" })]
      .filter((v) => !host.isAttached(v.id) && v.status !== "stopped" && v.status !== "failed");
    if (dormant.length > 0 && this.#o.reattach) {
      try {
        await this.#o.reattach(dormant);
      } catch (err) {
        this.#warn(`reattaching ${dormant.length} agent session(s) failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** Detaches every bot's sessions, leaving them dormant on disk (a shutdown). */
  async stop(): Promise<void> {
    for (const off of this.#offs.splice(0)) off();
    this.#awaitingCopy.clear();
    for (const finish of [...this.#copyWaits]) finish(new ContractError("bot_asleep", "the engine is stopping; the draft is kept"));
    for (const w of this.#wakes.values()) w.off();
    this.#wakes.clear();
    for (const w of this.#routineWatchers.values()) w.off();
    this.#routineWatchers.clear();
    this.#sideModels.clear();
    this.#sideLevels.clear();
    this.#copies.clear();
    await this.#sync;
    for (const live of this.#bots.values()) live.offSummary?.();
    for (const live of this.#bots.values()) {
      await this.#o.host.release(live.mainSession);
      for (const s of this.#o.host.list({ bot: live.id, kind: "side-thread" })) await this.#o.host.release(s.id);
    }
    this.#bots.clear();
    this.#started = false;
  }

  /** Waits for the registry's changes so far to be applied. */
  async settled(): Promise<void> {
    await this.#sync;
  }

  /** Every bot here: those whose conversation is open, and a record bot whose conversation waits for the runner's copy
   *  (`#add`), shown from its record at once. */
  list(): BotView[] {
    const waiting = [...this.#awaitingCopy].filter((id) => !this.#bots.has(id) && this.#records?.has(id) === true);
    return [...[...this.#bots.values()].map((live) => this.#view(live)), ...waiting.map((id) => this.#view(this.#waitingLive(id)))];
  }

  get(id: string): BotView | undefined {
    const live = this.#bots.get(id);
    if (live) return this.#view(live);
    return this.#awaitingCopy.has(id) && this.#records?.has(id) === true ? this.#view(this.#waitingLive(id)) : undefined;
  }

  /** A record bot whose conversation isn't open here yet, as `#view` reads one (nothing of it is opened). */
  #waitingLive(id: string): Live {
    return { id, mainSession: mainSessionIdFor(id) };
  }

  /** Whether `session` is the conversation of a record bot listed here from its record alone, its copy not here yet. */
  awaitingConversation(session: string): boolean {
    return [...this.#awaitingCopy].some((id) => mainSessionIdFor(id) === session && !this.#bots.has(id) && this.#records?.has(id) === true);
  }

  /**
   * The conversation of a record bot listed from its record alone (`awaitingConversation`), as `session.get` shows it
   * while the runner's copy is on the way: what this computer knows already, as `#add` opens it. Idle: nothing runs here,
   * and the copy brings the real status. Opens and writes nothing; undefined for any other session.
   */
  awaitingView(session: string): SessionView | undefined {
    const id = [...this.#awaitingCopy].find((b) => mainSessionIdFor(b) === session && !this.#bots.has(b) && this.#records?.has(b) === true);
    const runner = this.#remoteRunner();
    if (id === undefined || runner === undefined) return undefined;
    const eff = this.#effective(this.#waitingLive(id));
    const at = this.#records?.get(id)?.createdAt ?? this.#o.clock.now();
    const icon = this.#o.host.icons.get(session);
    return {
      id: session, kind: "bot", bot: id, computer: runner, title: plainText(eff.name).slice(0, 200), status: "idle", startedAt: at, updatedAt: at,
      model: eff.model, ...(eff.effort === undefined ? {} : { effort: eff.effort }),
      ...(icon === undefined ? {} : { icon }),
    };
  }

  /**
   * The person's message to a record bot whose conversation waits for the runner's copy here (`#add`): waits for it, up to
   * `ms`, so the message then goes as any other; resolves at once for any other session. Still not here by then: the
   * computer running the bots can't be reached, answered as an off runner is (`bot_asleep`).
   */
  async awaitConversation(session: string, ms = CONVERSATION_COPY_WAIT_MS): Promise<void> {
    const bot = [...this.#awaitingCopy].find((id) => mainSessionIdFor(id) === session);
    if (bot === undefined) return;
    // Done once its conversation is open here, or its record is gone (the send then finds no such conversation). `stop`
    // ends the waits itself.
    const done = () => this.#bots.has(bot) || this.#records?.has(bot) !== true;
    if (done()) return;
    await new Promise<void>((resolve, reject) => {
      const finish = (err?: ContractError) => {
        clearTimeout(timer);
        off();
        this.#copyWaits.delete(finish);
        if (err === undefined) resolve();
        else reject(err);
      };
      const off = this.#events.add(() => {
        if (done()) finish();
      });
      const timer = setTimeout(() => {
        if (done()) return finish();
        const runner = this.#remoteRunner() ?? "the environment running the bots";
        finish(new ContractError("bot_asleep", `can't reach ${runner}, the environment running ${bot}; the draft is kept`));
      }, ms);
      this.#copyWaits.add(finish);
    });
  }

  /** Whether `id` is a record bot listed here from its record alone (`list`), its conversation's copy not here yet. */
  awaitingBot(id: string): boolean {
    return this.#awaitingCopy.has(id) && !this.#bots.has(id) && this.#records?.has(id) === true;
  }

  has(id: string): boolean {
    return this.#bots.has(id);
  }

  /** Whether `id` let go of its conversation for good: it is being archived, or this computer's own records say it is gone
   *  (a record bot no longer listed: archived or deleted; a plugin bot whose plugin is no longer installed). A bot that is
   *  only switched off (its plugin disabled or not loading) hasn't: it keeps its owed reports and its cards. Read from the
   *  records, never from what runs now, so it is the same after a restart. */
  letGo(id: string): boolean {
    if (this.#lettingGo.has(id)) return true;
    if (this.#records !== undefined) return !this.#records.has(id);
    return this.#o.registry.get(id) === undefined;
  }

  effective(id: string): EffectiveBot {
    return this.#effective(this.#must(id));
  }

  /** The bot's one conversation. */
  mainSession(id: string): string {
    return this.#must(id).mainSession;
  }

  /** The person deleted this bot's conversation (`session.delete`, the deletion lane): its read mark goes, and the
   *  conversation opens again, empty, with the bot's greeting. The bot, its memory and its files stay. */
  async conversationDeleted(id: string): Promise<void> {
    const live = this.#bots.get(id);
    if (live === undefined) return;
    live.offSummary?.();
    this.#bots.delete(id);
    rmSync(readMarkFile(this.#o.home, id), { force: true });
    await this.#add(id, live.plugin, true);
  }

  paths(id: string): BotPaths {
    this.#must(id);
    return botPaths(this.#o.home, id);
  }

  /** Tells every reader a session the person deleted is gone (`session_removed`). */
  sessionRemoved(id: string): void {
    this.#events.emit({ type: "session_removed", ts: this.#o.clock.now(), id });
  }

  onEvent(fn: (event: BotServiceEvent) => void): Unsubscribe {
    return this.#events.add(fn);
  }

  /** The bots whose conversations this computer runs now (lane J's `bots()` for the folder tree). */
  botsRunHere(): string[] {
    return this.#o.gate.main.runsHere() ? [...this.#bots.keys()] : [];
  }

  /** Each bot and the computer running its conversation (§6.4). */
  placement(): { bot: string; computer: string }[] {
    const computer = this.#runner();
    return [...this.#bots.keys()].map((bot) => ({ bot, computer }));
  }

  /** The computer running a bot's conversation, or undefined for a bot that isn't installed (lane J's `botPlacement`). */
  computerFor(bot: string): string | undefined {
    return this.#bots.has(bot) ? this.#runner() : undefined;
  }

  /** A session's scratch folder here, made if missing, as a folder-tree path (§6.5; lane J's MCP router saves a
   *  call's files there when it names no `saveTo`). Refused for a MOSS home outside the user's home. A coding session
   *  the user drives saves into its own outputs folder (`<home>/outputs/<session>`), the one place in the home its
   *  agent's fence lets it write (`homeAllows`, rule 1): a screenshot its Browser call took, a plugin tool's image. */
  scratchFor(sessionId: string): string {
    const view = this.#o.host.get(sessionId);
    if (!view) throw new ContractError("not_found", `no session ${sessionId}`);
    const bot = this.#o.host.callerOf(sessionId).bot;
    const dir = view.kind === "coding" ? outdirPath(this.#o.home, sessionId) : sessionScratchDir(this.#o.home, { id: sessionId, ...(bot === undefined ? {} : { bot }) });
    const tree = homeTreePath({ userHome: this.#o.userHome ?? homedir(), computer: this.#o.computer, dir });
    if (tree === undefined) throw new ContractError("invalid", `the scratch folder ${dir} isn't inside the user's home, so the folder tree can't name it`);
    mkdirSync(dir, { recursive: true });
    if (view.kind !== "coding") ensureEntryHome(dir); // a scratch entry, not a coding session's outputs folder
    return tree;
  }

  /** Where another computer's MCP results are saved here: its folder in `<MOSS home>/peer-files/` (made if missing, written
   *  only by the engine, never a session's scratch), as a folder-tree path, with the way to write a file into it. */
  peerFilesFor(device: string): { folder: string; write: (name: string, file: { base64: boolean; data: string }) => void } {
    const dir = peerFilesDir(this.#o.home, device);
    const tree = homeTreePath({ userHome: this.#o.userHome ?? homedir(), computer: this.#o.computer, dir });
    if (tree === undefined) throw new ContractError("invalid", "this environment can't save another environment's files here");
    const real = ensurePeerFolder(this.#o.home, device);
    return { folder: tree, write: (name, file) => writePeerFile(real, name, file) };
  }

  get paused(): boolean {
    return this.#o.gate.paused;
  }

  /** `bots.pause`: the user's switch for every bot and routine at once (§9.2). */
  async setPaused(paused: boolean, caller: Caller): Promise<void> {
    if (caller.kind !== "user") throw new ContractError("refused", "only the user pauses or resumes the bots", { rpc: MOSS_ERR.NOT_THE_USER });
    this.pauseMoved(paused);
  }

  /** The switch moved: by the person here, or on another of their environments (sync/settings.ts). */
  pauseMoved(paused: boolean): void {
    if (!this.#o.gate.setPaused(paused, this.#o.clock.now())) return;
    this.#events.emit({ type: "bots_paused", ts: this.#o.clock.now(), paused });
    // Paused, what runs is held at its next tool call (the drivers read `mayAct`); resumed, it goes on, and what
    // waited starts.
    if (!paused) this.#o.host.resume();
    for (const live of this.#bots.values()) this.#emitBot(live);
  }

  /** The user's message to a bot's conversation, wherever it runs (§6.4): here, or relayed to the runner with the
   *  message as its device sent it (`message`, signature and all). `person`: they wrote it here themselves (`KeptAct.person`). */
  async sendUserTo(id: string, input: PersonsInput, message: UserMessageInput, person?: true): Promise<{ seq: number }> {
    const live = this.#must(id);
    const runner = this.#remoteRunner();
    // No computer runs the bots at this moment (this one is the main but has not started them yet, or the main is not known): said in words
    // that tell the person what to do, never a refusal naming a code.
    // Where the lease has a record but its service can't be reached from here and no computer is known to run the bots (the main stopped
    // past its window, its peer off): refused at once in plain words, the message not taken, so the person's draft stays in the composer.
    if (this.#botsWaitOnReach()) throw new ContractError("not_main", this.#pausedSentence());
    if (runner === undefined && !this.#o.gate.main.runsHere() && this.#o.gate.main.noHandshake?.() === true) {
      const next = this.#o.gate.main.expectedRunner?.();
      const press = `open Settings > Devices and press "Make main" on ${this.#o.computer} to run ${id} here`;
      const what = next === undefined ? `no environment is set to start it; ${press}` : next === this.#o.computer ? "this environment is starting it now; send the message again in a moment" : `waiting for ${next} to start it; send the message again in a moment, or if ${next} is off, ${press}`;
      // `detail.runHere` marks the refusal for an app that offers the same takeover as a button, so it never reads the words.
      throw new ContractError("not_main", `No environment is running ${id} right now: ${what}.`, next === this.#o.computer ? undefined : { runHere: true });
    }
    // Never the host's own refusal ("the message goes to the computer that does"): where no computer is known to run the bots and this one doesn't,
    // the person is told so in plain words and the message is not taken.
    if (runner === undefined && !this.#o.gate.main.runsHere()) {
      throw new ContractError("not_main", `${plainText(this.#effective(live).name)} isn't running on any of your environments this moment: they're settling which one runs your bots. Send it again in a few seconds.`);
    }
    if (runner === undefined) return this.#o.host.sendUser(live.mainSession, input);
    if (!this.#o.relay) throw new ContractError("bot_asleep", `can't reach ${runner}, the environment running ${id}; the draft is kept`);
    return this.#o.relay.sendUser(runner, live.mainSession, relayed(input, message, person));
  }

  /** The person's message to a session that isn't a bot's conversation and runs on `computer`, another computer (an agent, a
   *  coding session): relayed there as it was sent (§6.4). Refused plainly where this computer has no way to it. */
  async sendUserToSession(computer: string, id: string, input: Omit<UserInput, "from">, message: UserMessageInput, person?: true): Promise<{ seq: number }> {
    if (!this.#o.relay?.sendUserToSession) throw new ContractError("refused", `Not delivered: ${this.#o.host.get(id)?.title ?? id} runs on ${computer}, and this environment has no way to send it there`);
    return this.#o.relay.sendUserToSession(computer, id, relayed(input, message, person));
  }

  /** Another session's message to a bot's conversation, wherever it runs: the host forwards it to the runner when that
   *  is another computer (`DurableSessionHostOptions.forward`). */
  async deliverTo(id: string, input: DeliveredInput): Promise<{ disposition: Disposition; seq: number }> {
    return this.#o.host.deliver(this.#must(id).mainSession, input);
  }

  /** Hands the bots back to the main, which is back (§6.4 "When the main returns"): no new turn starts here, each
   *  bot's running turn ends where it is, and then the lease goes, so the main takes each bot between its turns. */
  async handBack(o: { to?: string } = {}): Promise<void> {
    const gate = this.#o.gate;
    // `to`: a computer that keeps the bots by an earlier automatic start (lease/coordinator.ts `link.lease.runner`), named by the lease.
    const main = o.to ?? gate.main.main();
    if (!gate.main.runsHere() || main === undefined || (o.to === undefined && main === gate.main.self) || gate.handingBack) return;
    gate.setHandingBack(true);
    try {
      const idle = await Promise.race([
        this.#allIdle().then(() => true),
        new Promise<false>((resolve) => this.#o.clock.setTimeout(() => resolve(false), HAND_BACK_MAX_MS)),
      ]);
      if (!idle) {
        // A turn still runs: the bots stay here rather than move mid-turn, and the next hand-back tries again.
        this.#warn(`handing the bots back to ${main} gave up after ${HAND_BACK_MAX_MS / 60_000} minutes: a turn still runs here`);
        return;
      }
      await gate.main.release();
    } catch (err) {
      this.#warn(`handing the bots back to ${main} failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      gate.setHandingBack(false);
      await this.#queueSync(() => this.#onRunnerChanged());
    }
  }

  /** `bot.setUserLayer`: only the user changes a bot's user layer (§6.1, §9.1). A change from a plugin's layer reaches
   *  this as the user only once the user approved its sealed card (lane C's `change: "core"` routing, §5.5). */
  async setUserLayer(id: string, patch: unknown, caller: Caller): Promise<ChangeResult> {
    if (caller.kind === "session") throw new ContractError("refused", "a bot or an agent can't change a bot's user layer: it edits its plugin folder instead", { rpc: MOSS_ERR.NOT_THE_USER });
    if (caller.kind === "plugin") throw new ContractError("refused", "only the user changes a bot's user layer; a plugin's change goes to the user as a sealed card", { rpc: MOSS_ERR.NOT_THE_USER });
    if (caller.kind !== "user") throw new ContractError("refused", "only the user changes a bot's user layer", { rpc: MOSS_ERR.NOT_THE_USER });
    const live = this.#must(id);
    const parsed = parseUserLayerPatch(patch);
    const model = (patch as { model?: unknown } | null)?.model;
    if (typeof model === "string") await this.#freshModels();
    if (this.#records !== undefined) return this.#setRecordLayer(id, parsed, model);
    if (typeof model === "string") this.#refuseModel(model, `${model} isn't offered by any plugin that is on: turn on its plugin in Settings › Plugins, or pick another model`);
    this.#layers.set(id, parsed);
    this.#syncMainSession(live);
    this.#emitBot(live);
    return { applied: true };
  }

  /** The bots whose LAN setting is on (lane L's `lanBots`, the core's `BrowserNetworkConfig`): the person's alone. */
  lanBots(): string[] {
    return [...this.#bots.values()].filter((live) => this.#layers.get(live.id).lan === true).map((live) => live.id);
  }

  userLayer(id: string): UserLayer {
    this.#must(id);
    return this.#layers.get(id);
  }

  /** Whether a session began as a copy of its bot's conversation: it has its tools, each of them. */
  isCopy(sessionId: string): boolean { return this.#copies.has(sessionId); }

  /** The tasks of a bot that run now, by the copies of it that do them. */
  forks(id: string): SessionView[] {
    return this.#o.host.list({ bot: id, kind: "side-thread" }).filter((v) => isForkedTask(v) && v.status !== "stopped" && v.status !== "failed" && !this.#o.host.runsElsewhere(v.id));
  }

  /** `Fork`: a copy of the bot, which knows its conversation up to the step that calls it, does one task beside it, on the model and effort of that turn. Answers as
   *  soon as the copy has its task. Its end comes to the conversation as an agent's does (`DurableSessionHost`, which owes it, a stop's, a restart's and a crash's too). */
  async fork(caller: string, task: { title: string; text: string; point?: CopyPoint }): Promise<{ session: string }> {
    const host = this.#o.host, view = host.get(caller), live = view?.bot === undefined ? undefined : this.#bots.get(view.bot);
    if (live === undefined || live.mainSession !== caller) throw new ContractError("refused", "only a bot's own conversation starts a copy of itself");
    if (this.#remoteRunner() !== undefined) throw new ContractError("refused", `${live.id} runs on another environment now`);
    if (this.forks(live.id).length >= FORKS_MOST) throw new ContractError("refused", `${FORKS_MOST} of your tasks run already, which is the most at once: wait for one, or stop one with TaskStop`);
    const { model, effort } = this.#current(live, caller);
    const session = mintSessionId("side-thread", { home: this.#o.home }), shellMode = this.#newShellMode(), computer = this.#o.computer;
    // What it runs on stays what it began with, whatever the bot is set to meanwhile.
    this.#sideModels.set(session, { model, ...(effort === undefined ? {} : { effort }) });
    this.#copies.add(session);
    const readOver = this.#o.copyReads?.(caller);
    let off: Unsubscribe = () => {};
    const over = (used: boolean): void => { off(); readOver?.(used); this.#sideModels.delete(session); this.#copies.delete(session); };
    try {
      host.open({
        id: session, kind: "side-thread", bot: live.id, parent: caller, computer, backend: FORK_BACKEND, title: task.title, model, ...(effort === undefined ? {} : { effort }), shellMode,
      }, this.#driver(live, this.#context(live, session, "side-thread", computer, undefined, shellMode, undefined, "copy", { title: task.title, ...(task.point === undefined ? {} : { point: task.point }) })));
      off = host.subscribe(session, (r) => { if (r.type === "status" && (r.status === "stopped" || r.status === "failed")) over(true); });
      await host.deliver(session, { from: "bot", bot: live.id, session: caller, text: task.text, depth: Math.min(host.depths.depthOf(caller) + 1, EXCHANGE_DEPTH_LIMIT) });
    } catch (err) {
      over(false);
      if (host.get(session) !== undefined) await host.stop(session, "it couldn't begin").catch(() => {});
      throw err;
    }
    host.recordCore(caller, { type: "agent_opened", agent: session, backend: FORK_BACKEND, computer, title: task.title });
    return { session };
  }

  /** `TaskStop` on a task of the bot whose conversation asks; false when `id` is none of its. */
  async stopFork(caller: string, id: string): Promise<boolean> {
    const v = this.#o.host.get(id);
    if (v === undefined || !isForkedTask(v) || v.parent !== caller) return false;
    await this.#o.host.stop(id, "stopped");
    return true;
  }

  /** What a copy's last words are to its conversation (`DurableSessionHostOptions.forkReport`). Undefined: its task goes on, as something it started still runs. */
  forkReport(id: string, text: string, goesOn: boolean): string | undefined {
    const ending = endingOf(text), said = ending !== undefined && "report" in ending ? ending.report : text.trim();
    if (goesOn && !(ending !== undefined && "report" in ending)) return undefined;
    // What it wanted to send the person and couldn't is never lost.
    const wanted = ending !== undefined ? "" : wantedToSay(this.#o.host.history(id));
    const whole = [said, wanted].filter((p) => p !== "").join("\n\n");
    if (whole.length <= FORK_REPORT_MAX) return whole === "" ? "It ended without a report." : whole;
    const bot = this.#o.host.get(id)?.bot, name = `report-${id}.md`;
    let rest = "the rest was too long to keep";
    if (bot !== undefined) {
      const path = join(botPaths(this.#o.home, bot).scratch, name);
      try { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, `${whole}\n`, { mode: 0o600 }); rest = `the whole report is in ${path}`; }
      catch (err) { this.#warn(`the report of ${id} wasn't kept whole: ${err instanceof Error ? err.message : String(err)}`); }
    }
    return `${whole.slice(0, FORK_REPORT_MAX).toWellFormed()}\n\n[Cut after ${FORK_REPORT_MAX} of ${whole.length} characters: ${rest}.]`;
  }

  /** The level a routine's run works at, while it runs; undefined for a bot's own conversation, which follows its environment. */
  runLevel(sessionId: string): Level | undefined { return this.#sideLevels.get(sessionId); }

  /** Runs a routine in a side thread of its bot (§6.4, §7) and posts its short result into the bot's conversation.
   *  Resolves when the run has ended and its result is posted. */
  async runSideThread(id: string, run: SideThreadRun): Promise<RoutineRunView> {
    const live = this.#must(id);
    if (this.#o.gate.paused) throw new ContractError("refused", "the bots are paused; routines don't run until the user resumes them");
    const host = this.#o.host;
    const session = mintSessionId("side-thread", { home: this.#o.home });
    const computer = run.computer ?? this.#o.computer;
    const eff = this.#effective(live);
    // The model the routine's file names, when it is available (offered, keyed, its provider allowed as for an
    // agent the bot starts); else the bot's own, said in one plain line in the result notification.
    const chosen = await this.#routineModel(live, eff, session, run);
    if (chosen.model !== eff.model || chosen.effort !== eff.effort) this.#sideModels.set(session, { model: chosen.model, ...(chosen.effort === undefined ? {} : { effort: chosen.effort }) });
    if (run.level !== undefined) this.#sideLevels.set(session, run.level);
    if (run.chat === true) this.#copies.add(session);
    const startedAt = this.#o.clock.now();
    const shellMode = this.#newShellMode();
    // A copy of a conversation that is nearly full would shorten itself, at every run anew: the conversation is shortened first, once, for itself too. Where that
    // can't be now (a turn runs), the run gets it as MOSS keeps it in words.
    // (On another environment than the one that runs the bot only those words are there.)
    let inWords = run.chat === true && computer !== this.#runner();
    if (run.chat === true && !inWords && this.#o.nearlyFull?.(live.mainSession, chosen.model) === true) {
      inWords = host.turnOrigin(live.mainSession) !== undefined || await host.compact(live.mainSession, "full").then((r) => r !== "compacted", () => true);
    }
    // (Another model or effort reads the conversation for itself.)
    const readOver = run.chat === true && !inWords && chosen.model === eff.model && chosen.effort === eff.effort ? this.#o.copyReads?.(live.mainSession) : undefined;
    host.open({
      id: session, kind: "side-thread", bot: id, parent: live.mainSession, computer, title: run.name, routine: run.routine,
      model: chosen.model, ...(chosen.effort === undefined ? {} : { effort: chosen.effort }), shellMode,
    }, this.#driver(live, this.#context(live, session, "side-thread", computer, run.level, shellMode, undefined, run.chat !== true ? undefined : inWords ? "words" : "copy")));
    run.onSession?.(session);
    const turnOver = (): Promise<TurnEnd> => new Promise<TurnEnd>((resolve) => {
      const off = host.subscribe(session, (r) => {
        // Lost its connection and waits for it (`local-model/offline.ts`): the run isn't over, it goes on when the connection is back.
        if (r.type === "turn_ended" && r.end.held === true) return;
        if (r.type === "turn_ended") {
          off();
          resolve(r.end);
        } else if (r.type === "status" && (r.status === "stopped" || r.status === "failed")) {
          off();
          resolve({ reason: r.status === "stopped" ? "stopped" : "failed", ...(r.failure === undefined ? {} : { failure: r.failure }) });
        }
      });
    });
    const turn = async (text: string): Promise<TurnEnd> => {
      const ended = turnOver();
      await host.deliver(session, { from: "routine", routine: run.routine, name: run.name, sideThread: session, text, ...(run.unasked === true ? { unasked: true as const } : {}) });
      return ended;
    };
    let end = await turn(run.text), nothing = false;
    // A routine that comes back says with its last message whether there is something for the conversation; one that says neither is asked, once.
    if (end.reason === "end_turn" && run.always !== true && run.lately !== undefined) {
      // What it tried to send the person and couldn't is its report, where its last message holds none: "I've told them" would lose it.
      const wanted = endingOf(end.text) === undefined ? wantedToSay(host.history(session)) : "";
      const ending = endingOf(end.text) ?? (wanted === "" ? undefined : { report: wanted }) ?? await turn(ENDING_QUESTION).then((r) => (r.reason === "end_turn" && (r.text ?? "").trim() !== "" ? endingOf(r.text) : undefined), () => undefined);
      if (ending !== undefined && "nothing" in ending) nothing = true;
      else if (ending !== undefined && ending.report !== "") end = { ...end, text: ending.report };
    }
    readOver?.(end.reason === "end_turn");
    const text = sideThreadResult(end), said = sideThreadSaid(end);
    // Only a turn that ended on its own went well; a refusal, a failure (a timeout among them), a stop or a cut-off
    // didn't (lane G's routineFailed).
    const failed = end.reason !== "end_turn";
    const endedAt = this.#o.clock.now();
    // The report goes to the bot's conversation as a notification it writes up itself (to the computer running the
    // bot, wherever that is: the host forwards it, review S1); one id per side thread's result, so the restart
    // sweep's "interrupted" for the same run is the same delivery and never lands beside the real one.
    if (run.quiet !== true && !nothing) await this.#postRoutineResult(live.mainSession, {
      routine: run.routine, name: run.name, sideThread: session, text, ...(said === undefined ? {} : { said }), failed, at: endedAt,
      ...(chosen.note === undefined ? {} : { note: chosen.note }), ...(run.lately === undefined || failed ? {} : { lately: run.lately() }), ...(run.unasked === true ? { unasked: true as const } : {}),
    });
    await host.stop(session, "the run ended");
    this.#sideModels.delete(session);
    this.#sideLevels.delete(session);
    this.#copies.delete(session);
    return {
      routine: run.routine, session, startedAt, endedAt: this.#o.clock.now(),
      outcome: failed ? "failed" : "done", summary: nothing ? "Nothing to report." : said ?? text, ...(nothing ? { nothing: true as const } : {}),
    };
  }

  /** The model a routine's run goes on: its file's, when offered, keyed and its provider allowed as for a model an
   *  agent the bot starts runs on (`checkAgentModel`); else the bot's own, with the one plain line the result
   *  notification carries saying so. Its effort: its file's, else the bot's own one's when the model is the bot's. */
  async #routineModel(live: Live, eff: EffectiveBot, session: string, run: SideThreadRun): Promise<{ model: string; effort?: string; note?: string }> {
    const named = run.model?.trim();
    if (named === undefined || named === "") {
      const effort = run.effort ?? eff.effort;
      return { model: eff.model, ...(effort === undefined ? {} : { effort }) };
    }
    // The model the routine names has ended: the one that takes its place, said once in the bot's conversation.
    const to = this.#o.movedOn?.(named, run.effort);
    const wanted = to?.model ?? named;
    const said = to !== undefined && this.#o.host.history(live.mainSession).some((r) => r.type === "input" && r.input.from === "routine" && (r.input as { note?: string }).note === to.text);
    const fallback = (): { model: string; effort?: string; note: string } => ({
      model: eff.model, ...(eff.effort === undefined ? {} : { effort: eff.effort }),
      note: ((ended) => (ended === undefined ? `The routine's model ${wanted} isn't available, so this run used the bot's own model (${eff.model}).`
        : `${ended} has ended, so this run used the bot's own model (${eff.model}). Another can be picked in the routine.`))(this.#o.endedName?.(named)),
    });
    const offer = this.#o.modelOffer?.(wanted);
    if (offer === "absent" || offer === "not-running") return fallback();
    if (this.#o.hasKeyFor?.(wanted) === false) return fallback();
    const consent = this.#o.providerConsent;
    if (consent !== undefined) {
      const verdict = await consent.checkAgentModel(eff, wanted, live.mainSession, { asker: session, origin: "routine" });
      if (!verdict.ok) return fallback();
    }
    const effort = to !== undefined && run.effort !== undefined ? to.effort : run.effort ?? (wanted === eff.model ? eff.effort : undefined);
    return { model: wanted, ...(effort === undefined ? {} : { effort }), ...(to === undefined || said ? {} : { note: to.text }) };
  }

  /** Gives a finished run's report to its bot's conversation: as a notification (`notify`) the bot takes a turn on
   *  and writes up, watched until that turn ends; when the conversation is already stopped or failed, or the
   *  delivery itself is refused (it ended meanwhile), the raw result is posted as it was instead, once. */
  async #postRoutineResult(mainSession: string, n: RoutineResultNotice): Promise<void> {
    const host = this.#o.host;
    const main = host.get(mainSession);
    if (main === undefined || main.status === "stopped" || main.status === "failed") {
      await this.#showRoutineResult(mainSession, n);
      return;
    }
    const watcher = this.#armRoutineWatcher(mainSession, n);
    try {
      const { seq } = await host.deliver(mainSession, {
        from: "routine", routine: n.routine, name: n.name, sideThread: n.sideThread, text: n.text, ...(n.said === undefined ? {} : { said: n.said }), failed: n.failed,
        notify: true, ...(n.at === undefined ? {} : { at: n.at }), ...(n.note === undefined ? {} : { note: n.note }), ...(n.lately === undefined ? {} : { lately: n.lately }), ...(n.unasked === true ? { unasked: true as const } : {}),
        deliveryId: routineResultId(n.sideThread),
      } as DeliveredInput);
      // A deduped retry records nothing new: seed the watch with the first record's seq, which its turn names.
      watcher?.seed(seq);
    } catch (err) {
      watcher?.cancel();
      this.#warn(`the side thread ${n.sideThread}'s result didn't reach ${mainSession} as a notification: ${err instanceof Error ? err.message : String(err)}`);
      await this.#showRoutineResult(mainSession, n);
    }
  }

  /** Posts a run's raw result into its bot's conversation, titled with the routine's name, as it was always shown:
   *  the fallback when the bot could not write the notification up. Its own delivery id, so it lands once. */
  async #showRoutineResult(mainSession: string, n: RoutineResultNotice): Promise<void> {
    try {
      await this.#o.host.deliver(mainSession, {
        from: "routine", routine: n.routine, name: n.name, sideThread: n.sideThread, text: n.text, ...(n.said === undefined ? {} : { said: n.said }), failed: n.failed,
        deliveryId: routineShownId(n.sideThread),
      } as DeliveredInput);
    } catch (err) {
      this.#warn(`the side thread ${n.sideThread}'s result wasn't shown in ${mainSession}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Watches one notification (`notify` for `n.sideThread`) until the turn that took it ends: written up
   *  (`end_turn`) and it is done; failed, refused or stopped and the raw result is shown instead. Cut off
   *  (`interrupted`/`cancelled`): if the host put the notification back in line it waits for its next turn
   *  (noted, kept watching); if it never went back, the bot never got it, and the raw result is shown.
   *  Returns its cancel (unsubscribe only) and `seed` (a deduped delivery's first seq); absent when the session
   *  can't be watched here (it loads later: `#rearmRoutineResults` arms it then). Already armed: the seeds join
   *  the existing watch and nothing is returned. */
  #armRoutineWatcher(mainSession: string, n: RoutineResultNotice, seedSeqs: Iterable<number> = []): { cancel: () => void; seed: (seq: number) => void } | undefined {
    const existing = this.#routineWatchers.get(n.sideThread);
    if (existing !== undefined) {
      for (const s of seedSeqs) existing.seqs.add(s);
      return undefined;
    }
    const host = this.#o.host;
    const seqs = new Set<number>(seedSeqs);
    let took = false;
    let settled = false;
    let off: () => void = () => {};
    const settle = (show: boolean): void => {
      if (settled) return;
      settled = true;
      off();
      this.#routineWatchers.delete(n.sideThread);
      if (show) void this.#showRoutineResult(mainSession, n);
    };
    try {
      off = host.subscribe(mainSession, (r) => {
        if (settled) return;
        if (r.type === "input" && r.input.from === "routine" && r.input.sideThread === n.sideThread && r.input.notify === true) {
          seqs.add(r.seq);
          if (r.requeues !== undefined) seqs.add(r.requeues);
          if (r.disposition === "folded") took = true;
          return;
        }
        if (r.type === "turn_started") {
          const body = r as { takes?: unknown; inputSeq?: unknown };
          const takes = Array.isArray(body.takes) ? body.takes.filter((x): x is number => typeof x === "number") : typeof body.inputSeq === "number" ? [body.inputSeq] : [];
          if (takes.some((s) => seqs.has(s))) took = true;
          return;
        }
        if (r.type === "status" && (r.status === "stopped" || r.status === "failed") && !took) {
          settle(true);
          return;
        }
        if (r.type !== "turn_ended" || !took) return;
        took = false;
        switch (r.end.reason) {
          case "end_turn":
            settle(false);
            return;
          case "failed":
          case "refusal":
          case "stopped":
            settle(true);
            return;
          default: {
            // Interrupted or cancelled: shown only when the notification never went back in line for another turn.
            const back = host.history(mainSession).some((x) => x.type === "input" && x.requeues !== undefined && seqs.has(x.requeues));
            if (!back) settle(true);
          }
        }
      });
    } catch {
      return undefined;
    }
    this.#routineWatchers.set(n.sideThread, { off, seqs });
    return {
      cancel: () => {
        if (settled) return;
        settled = true;
        off();
        this.#routineWatchers.delete(n.sideThread);
      },
      seed: (seq: number) => { seqs.add(seq); },
    };
  }

  /** Re-arms the watch on notifications a restart left unanswered in a bot's conversation (its write-up turn cut
   *  off, or failed while no engine watched): a turn that already failed taking one shows its raw result now;
   *  one still waiting (in line, or put back) is watched again; one written up is left alone. */
  #rearmRoutineResults(live: Live): void {
    const host = this.#o.host;
    const pending = new Map<string, RoutineResultNotice>();
    const seqsOf = new Map<string, Set<number>>();
    const lastEnd = new Map<string, TurnEnd["reason"]>();
    const requeued = new Set<number>();
    let takes: Set<number> | undefined;
    const addSeq = (side: string, seq: number): void => {
      const set = seqsOf.get(side) ?? new Set<number>();
      set.add(seq);
      seqsOf.set(side, set);
    };
    for (const r of host.history(live.mainSession)) {
      if (r.type === "input") {
        if (r.requeues !== undefined) requeued.add(r.requeues);
        const input = r.input;
        if (input.from !== "routine" || input.own !== undefined) continue;
        if (input.notify === true) {
          if (r.requeues === undefined) pending.set(input.sideThread, {
            routine: input.routine, name: input.name, sideThread: input.sideThread, text: input.text,
            failed: input.failed ?? false, ...(input.at === undefined ? {} : { at: input.at }), ...(input.note === undefined ? {} : { note: input.note }),
          });
          else if (!pending.has(input.sideThread)) pending.set(input.sideThread, {
            routine: input.routine, name: input.name, sideThread: input.sideThread, text: input.text,
            failed: input.failed ?? false, ...(input.at === undefined ? {} : { at: input.at }), ...(input.note === undefined ? {} : { note: input.note }),
          });
          addSeq(input.sideThread, r.seq);
          if (r.disposition === "folded") takes?.add(r.seq);
        } else pending.delete(input.sideThread);
        continue;
      }
      if (r.type === "turn_started") {
        const body = r as { takes?: unknown; inputSeq?: unknown };
        const list = Array.isArray(body.takes) ? body.takes.filter((x): x is number => typeof x === "number") : typeof body.inputSeq === "number" ? [body.inputSeq] : [];
        takes = new Set(list);
        continue;
      }
      if (r.type === "turn_ended" && takes !== undefined) {
        for (const seq of takes) {
          for (const [side, set] of seqsOf) if (set.has(seq) && pending.has(side)) lastEnd.set(side, r.end.reason);
        }
        takes = undefined;
      }
    }
    for (const [side, notice] of pending) {
      const end = lastEnd.get(side);
      const back = [...(seqsOf.get(side) ?? [])].some((seq) => requeued.has(seq));
      if (end === "failed" || end === "refusal" || end === "stopped" || ((end === "interrupted" || end === "cancelled") && !back)) {
        this.#routineWatchers.get(side)?.off();
        this.#routineWatchers.delete(side);
        void this.#showRoutineResult(live.mainSession, notice);
      } else if (end === undefined || ((end === "interrupted" || end === "cancelled") && back)) {
        this.#armRoutineWatcher(live.mainSession, notice, seqsOf.get(side) ?? []);
      }
      // Answered (`end_turn`): nothing owed.
    }
  }


  // ── Bots as engine data (lane BT): with records as the source ────────────────────────────────────

  #need(): BotRecordStore {
    if (this.#records === undefined) throw new ContractError("refused", "bots aren't engine data on this environment yet: its bots still come from plugins");
    return this.#records;
  }

  /** A model that can't be set: `absent` with the caller's words, a local server's model whose server isn't running with
   *  its own (2026-11-24). */
  #refuseModel(model: string, absent: string): void {
    const offer = this.#o.modelOffer?.(model);
    if (offer === "absent") throw new ContractError("invalid", absent);
    if (offer === "not-running") throw new ContractError("invalid", notRunningReason(model));
  }

  /** The local servers asked again where their answer is out of date, never failing the change it comes before. */
  async #freshModels(): Promise<void> {
    await this.#o.refreshModels?.().catch(() => undefined);
  }

  /** Runs `job` after whatever sync is under way, one at a time, and hands back its result or its error. */
  #serial<T>(job: () => Promise<T>): Promise<T> {
    const run = this.#sync.then(job);
    this.#sync = run.then(() => undefined, (err: unknown) => this.#warn(`updating bots failed: ${err instanceof Error ? err.message : String(err)}`));
    return run;
  }

  /** `bot.create` (the person's), and a bot's yes'd `MakeBot` (`by` its maker): on the computer running the bots, its
   *  conversation is open when this resolves; on another, it opens when the runner's copy of it arrives (`#add`). */
  async createBot(input: { name: Text; instructions?: string; model?: string; effort?: string; face?: BotFace }, by: BotMaker): Promise<BotRecordView> {
    if (input.model !== undefined) {
      await this.#freshModels();
      this.#refuseModel(input.model, `${input.model} isn't offered by any plugin that is on: pick another model`);
    }
    const made = await this.#need().create(input, by);
    await this.settled();
    return this.#need().get(made.id) ?? made;
  }

  /** `bot.edit`, the person's. */
  async editBot(id: string, patch: BotPatch): Promise<BotRecordView> {
    if (typeof patch.model === "string") {
      await this.#freshModels();
      this.#refuseModel(patch.model, `${patch.model} isn't offered by any plugin that is on: pick another model`);
    }
    // A default bot the person changes is theirs from now on, whatever the values (the bots' sync then offers it).
    if (this.#need().record(id)?.madeBy.kind === "default") markDefaultBotTouched(this.#o.home, id);
    const v = await this.#need().edit(id, patch);
    await this.settled();
    return v;
  }

  /** `bot.remove`: the bot's sessions let go (its side threads and background agents stopped), then its folders archived. */
  async archiveBot(id: string): Promise<void> {
    const store = this.#need();
    if (!store.has(id)) throw new ContractError("not_found", `no bot ${id}`);
    await this.#serial(async () => {
      // Let go of from here on: its sessions stopped below owe it nothing.
      this.#lettingGo.add(id);
      try {
        const live = this.#bots.get(id);
        if (live !== undefined) await this.#remove(id, live, "archived");
        const host = this.#o.host;
        for (const s of host.list({ bot: id })) {
          // A synced copy of a session another computer runs is that computer's: never stopped from here.
          if (s.status !== "stopped" && s.status !== "failed" && s.kind !== "bot" && !host.runsElsewhere(s.id)) await host.stop(s.id, "its bot was archived");
          if (host.isAttached(s.id)) await host.release(s.id);
        }
        for (const s of host.list({ bot: id })) {
          try { host.forget(s.id); } catch (err) { this.#warn(`${s.id} wasn't let go: ${err instanceof Error ? err.message : String(err)}`); }
        }
        await store.remove(id);
      } finally {
        this.#lettingGo.delete(id);
      }
    });
    await this.settled();
  }

  /**
   * `bot.delete` (the deletion lane, item 4; the person's alone): a live bot is archived first (its sessions let go, as
   * `bot.remove` does), then the archive's copy and everything kept by its id go for good (`deleteArchived`). Returns
   * every session of it, for what is kept beside each (driver state, runtime transcripts, staged images).
   */
  async deleteBot(id: string, before?: (sessions: string[]) => void | Promise<void>): Promise<string[]> {
    const store = this.#need();
    const live = store.has(id) ? this.#o.host.list({ bot: id }).map((s) => s.id) : [];
    if (store.has(id)) await this.archiveBot(id);
    if (!store.archived().some((a) => a.id === id)) throw new ContractError("not_found", `no bot ${id}`);
    const archived = await this.#serial(() => store.deleteArchived(id, (s) => before?.([...new Set([...live, ...s])])));
    await this.settled();
    this.#events.emit({ type: "bot_deleted", ts: this.#o.clock.now(), id });
    // A later bot of the same name is a new one: it doesn't take this one's place.
    const { pinned, others } = this.order();
    this.setOrder({ pinned: pinned.filter((x) => x !== id), ...(others === undefined ? {} : { others: others.filter((x) => x !== id) }) });
    return [...new Set([...live, ...archived])];
  }

  /** The ids of a bot's sessions here, listed or archived. */
  sessionIdsOf(id: string): string[] {
    const store = this.#records;
    return [...new Set([...this.#o.host.list({ bot: id }).map((s) => s.id), ...(store?.archived().some((a) => a.id === id) ? store.archivedSessionIds(id) : [])])];
  }

  /** The name of a bot `deleteBot` can delete (a record, listed or archived), as the person sees it; undefined if none. */
  deletableName(id: string): string | undefined {
    const store = this.#records;
    if (store === undefined) return undefined;
    const rec = store.get(id);
    if (rec !== undefined) return plainText(rec.name);
    const archived = store.archived().find((a) => a.id === id);
    return archived === undefined ? undefined : plainText(archived.name);
  }

  /** `bot.restore`: the bot back from the archive, its conversation picked up where it was. */
  async restoreBot(id: string): Promise<BotRecordView> {
    const store = this.#need();
    const v = await this.#serial(async () => {
      const back = await store.restore(id);
      this.#o.host.rescan();
      return back;
    });
    await this.settled();
    return store.get(id) ?? v;
  }

  archivedBots(): ArchivedBot[] {
    return this.#need().archived();
  }

  /**
   * A bot's definition from another of the person's computers (`sync/bots.ts`), one at a time with every other change to
   * the bots: a bot new here is adopted under its own id, one archived here comes back first (a later version of it was
   * written there), and one held here takes the new fields and instructions. A model this computer doesn't offer is
   * kept (the record's turn falls back, `#recordEffective`). Returns the instructions it replaced, when they differed.
   */
  /** A later version of a bot from another of the person's computers (sync/bots.ts). `keep`: a first meeting's copy of the
   *  instructions it would replace, made before they are (throwing refuses the version, nothing replaced). */
  async applySyncedBot(id: string, value: SyncedBotFields, keep?: (replaced: string) => void): Promise<{ replaced?: string; aside?: string; tell?: boolean }> {
    const store = this.#need();
    return this.#serial(async () => {
      let back: { aside?: string; tell: boolean } | undefined;
      if (!store.has(id) && store.archived().some((a) => a.id === id)) {
        // What the syncs made again of it while it was archived here is kept as it is (`restoreSynced`).
        const r = await store.restoreSynced(id);
        back = { ...(r.aside === undefined ? {} : { aside: r.aside }), tell: r.tell };
        this.#o.host.rescan();
      }
      const aside = back?.aside === undefined ? {} : { aside: back.aside, tell: back.tell };
      if (!store.has(id)) {
        // New here, or its folder was in the way of the restore (then kept as it is, the archive's copy aside).
        store.adopt(id, value);
        return aside;
      }
      const { replaced } = store.takeSynced(id, value, keep);
      return { ...(replaced === undefined ? {} : { replaced }), ...aside };
    });
  }

  /** A bot removed on another of the person's computers: archived here, as `bot.remove` archives (its sessions let go
   *  first), and never deleted, so the person can bring it back. A bot not held here is nothing to do. */
  async archiveSyncedBot(id: string): Promise<void> {
    if (!this.#need().has(id)) return;
    await this.archiveBot(id);
  }

  /** `bot.move.status`: the journal, and the plugin bots that have no record. */
  moveStatus(): { journal?: BotMoveJournal; pending: string[]; held?: { reason: string } } {
    const store = this.#records;
    const journal = store?.journal();
    // Pending: a pre-split bot (move.ts) with no record, live or archived, that the journal doesn't settle.
    const settled = (id: string) => store !== undefined && (store.has(id) || store.archived().some((a) => a.id === id));
    const pending = pendingPluginBots(this.#o.registry, this.#o.home, settled, journal);
    const held = store?.journalUnreadable === true
      ? { reason: "The record of moving your bots out of their plugins can't be read, so MOSS hasn't moved them again; your bots' files are untouched. Look at user-layers/moved/bots.json in MOSS's folder, or remove it to move them now." }
      : undefined;
    return { ...(journal === undefined ? {} : { journal }), pending, ...(held === undefined ? {} : { held }) };
  }

  /** Each record bot's line in MOSS's list (`bot.summaries`). */
  summaries(): BotSummary[] {
    return [...this.#bots.values()].filter((l) => l.plugin === undefined).map((l) => this.#summaryOf(l));
  }

  /** `bot.order`: the person's own order of their bots; nothing kept (or nothing readable), nobody pinned and nobody moved. */
  order(): BotOrder {
    const kept = BotOrder.safeParse((readJsonFile(botOrderFile(this.#o.home)) as { order?: unknown } | undefined)?.order);
    return kept.success ? kept.data : { pinned: [] };
  }

  /** `bot.setOrder`: each bot once, a pinned one among the pinned. Bots that aren't listed now keep their place for when they are. */
  setOrder(order: BotOrder): BotOrder {
    const pinned = [...new Set(order.pinned)];
    const next: BotOrder = { pinned, ...(order.others === undefined ? {} : { others: [...new Set(order.others)].filter((id) => !pinned.includes(id)) }) };
    if (JSON.stringify(next) === JSON.stringify(this.order())) return next;
    writeJsonAtomic(botOrderFile(this.#o.home), { v: 1, order: next }, { mode: 0o600 });
    this.#events.emit({ type: "bot_order_changed", ts: this.#o.clock.now(), order: next });
    return next;
  }

  /** `bot.markRead`: the user has read the bot's conversation up to `at`. */
  markRead(id: string, at: number): void {
    // A bot listed before its conversation's copy is here: its mark is kept all the same.
    const live = this.awaitingBot(id) ? this.#waitingLive(id) : this.#must(id);
    if (live.plugin !== undefined) throw new ContractError("refused", `${id} is a plugin's bot`);
    const file = readMarkFile(this.#o.home, id);
    const before = (readJsonFile(file) as { at?: unknown } | undefined)?.at;
    const next = Math.max(typeof before === "number" ? before : 0, at);
    if (next !== before) writeJsonAtomic(file, { read: 1, at: next }, { mode: 0o600 });
    this.#emitSummary(live);
  }

  /** Up to when the person has read the bot's conversation, as far as this environment knows; undefined: never opened here. */
  readUpTo(id: string): number | undefined {
    const at = (readJsonFile(readMarkFile(this.#o.home, id)) as { at?: unknown } | undefined)?.at;
    return typeof at === "number" ? at : undefined;
  }

  #movedJson: string | undefined;

  /** The move, at each start: what the journal doesn't settle yet (records.ts `move`). */
  async #runMove(): Promise<void> {
    this.#movedJson = JSON.stringify(this.#records?.journal());
    const store = this.#records!;
    if (store.journalUnreadable) {
      this.#warn("the bots' move journal is there but unreadable: the move doesn't run until it is looked at");
      return;
    }
    let journal: BotMoveJournal;
    try {
      // The plugin bots first, then the default bot MOSS offers (Alpha, default-bot.ts): a plugin that still brings a
      // bot of her id (a home's own development folder) is moved as that plugin's, and she isn't offered over it.
      // Then the bots the home holds the plugin era's record of that no listed plugin brings (their plugin gone): last, so
      // neither a plugin's bot nor the default bot is taken from there too. Which bots are pre-split is move.ts's.
      const offered = this.#o.defaultBot === false ? [] : [defaultBotForMove(this.#o.home)];
      journal = await store.move(moveInputs(this.#o.registry, this.#o.home, store.journal(), offered));
    } catch (err) {
      this.#warn(`moving the plugin bots into records failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    for (const b of journal.bots) if (b.outcome === "failed") this.#warn(`the plugin bot ${b.id} wasn't moved: ${b.why}`);
    // The default bot's rename, once, for a home that already held her under her earlier name (default-bot-refresh.ts).
    if (this.#o.defaultBot !== false) await refreshDefaultBot({ home: this.#o.home, store, layers: this.#layers, now: () => this.#o.clock.now(), warn: (m) => this.#warn(m) });
    // A bot the move put straight into the archive (its plugin was off): its sessions, which the host picked up at its
    // start, are let go of with their files.
    const host = this.#o.host;
    for (const a of store.archived()) {
      for (const s of host.list({ bot: a.id })) {
        if (host.isAttached(s.id)) continue;
        try { host.forget(s.id); } catch { /* attached meanwhile: left */ }
      }
    }
    if (JSON.stringify(journal) !== this.#movedJson) {
      this.#movedJson = JSON.stringify(journal);
      this.#events.emit({ type: "bots_moved", ts: this.#o.clock.now(), journal });
    }
  }

  #onRecord(change: { bot: BotRecordView } | { removed: string }): void {
    const ts = this.#o.clock.now();
    if ("removed" in change) this.#events.emit({ type: "bot_record_removed", ts, id: change.removed });
    else this.#events.emit({ type: "bot_record_changed", ts, bot: change.bot });
    void this.#queueSync();
  }

  async #syncRecords(store: BotRecordStore): Promise<void> {
    const found = new Set(store.list().map((v) => v.id));
    // A bot listed from its record alone (`list`) whose record went: gone from the list as any archived bot.
    for (const id of [...this.#awaitingCopy]) {
      if (found.has(id)) continue;
      this.#awaitingCopy.delete(id);
      if (!this.#bots.has(id)) this.#events.emit({ type: "bot_removed", ts: this.#o.clock.now(), id, reason: "archived" });
    }
    for (const [id, live] of [...this.#bots]) if (!found.has(id)) await this.#remove(id, live, "archived");
    for (const id of found) {
      const live = this.#bots.get(id);
      if (live === undefined) await this.#add(id);
      else {
        this.#syncMainSession(live);
        this.#emitBot(live);
      }
    }
  }

  /** A record bot as it stands now: its record, its instructions file read fresh, and the person's model (item 124: a
   *  bot's model is the person's choice, so it never asks), else the user's default when there's no key for it. */
  #recordEffective(live: Live): EffectiveBot {
    const rec = this.#records?.record(live.id);
    const layer = this.#layers.get(live.id);
    const hasKey = this.#o.hasKeyFor ?? (() => true);
    const fallback = () => this.#o.defaultModel();
    let model: string;
    let modelFrom: EffectiveBot["modelFrom"];
    let effort = rec?.effort;
    if (rec?.model !== undefined && hasKey(rec.model)) {
      model = rec.model;
      modelFrom = "user";
    } else {
      const f = fallback();
      model = f.model;
      modelFrom = "default";
      effort = effort ?? f.effort;
    }
    return this.#onward({
      id: live.id,
      name: rec?.name ?? live.id,
      instructions: rec === undefined ? "" : this.#records!.instructions(live.id),
      model, modelFrom,
      ...(effort === undefined ? {} : { effort }),
      ...(rec?.greeting === undefined ? {} : { greeting: rec.greeting }),
      ...(layer.lan === true ? { lan: true } : {}),
      userLayer: [],
    });
  }

  /** A bot whose model has ended goes on with the one that takes its place; what it is set to stays written as it is. */
  #onward(bot: EffectiveBot): EffectiveBot {
    const to = bot.model === "" ? undefined : this.#o.movedOn?.(bot.model, bot.effort);
    if (to === undefined) return bot;
    const { effort: _was, ...rest } = bot;
    return { ...rest, model: to.model, ...(to.effort === undefined ? {} : { effort: to.effort }), movedFrom: to.from };
  }

  /** Today's Edit page on a record bot (`bot.setUserLayer`): its name, instructions, model and effort change the record;
   *  the LAN switch stays the user layer's; the plugin bot's look (theme, layout) has no place on a record. */
  async #setRecordLayer(id: string, parsed: ReturnType<typeof parseUserLayerPatch>, model: unknown): Promise<ChangeResult> {
    if (parsed.theme !== undefined || parsed.layout !== undefined) {
      throw new ContractError("invalid", "a bot that is engine data has no theme or layout of its own");
    }
    if (typeof model === "string") this.#refuseModel(model, `${model} isn't offered by any plugin that is on: pick another model`);
    const patch: BotPatch = {
      ...(parsed.name === undefined || parsed.name === null ? {} : { name: parsed.name }),
      ...(parsed.instructions === undefined ? {} : { instructions: parsed.instructions ?? "" }),
      ...(parsed.model === undefined ? {} : { model: parsed.model }),
      ...(parsed.effort === undefined ? {} : { effort: parsed.effort }),
    };
    if (Object.keys(patch).length > 0) await this.editBot(id, patch);
    if (parsed.lan !== undefined) {
      this.#layers.set(id, { lan: parsed.lan });
      const live = this.#bots.get(id);
      if (live !== undefined) this.#emitBot(live);
    }
    return { applied: true };
  }

  /** Follows a record bot's conversation for its line in MOSS's list. */
  #followSummary(live: Live): void {
    live.offSummary?.();
    live.offSummary = this.#o.host.subscribe(live.mainSession, () => this.#emitSummary(live));
  }

  #emitSummary(live: Live): void {
    if (!this.#bots.has(live.id)) return;
    const summary = this.#summaryOf(live);
    const json = JSON.stringify(summary);
    if (json === live.lastSummary) return;
    live.lastSummary = json;
    this.#events.emit({ type: "bot_summary_changed", ts: this.#o.clock.now(), summary });
  }

  #summaryOf(live: Live): BotSummary {
    const host = this.#o.host;
    const id = live.mainSession;
    let last: BotSummary["last"];
    const length = host.length(id), stands = host.standing(id);
    for (let end = length, scanned = 0; end > 0 && last === undefined && scanned < SUMMARY_SCAN; end -= SUMMARY_PAGE, scanned += SUMMARY_PAGE) {
      const start = Math.max(0, end - SUMMARY_PAGE);
      const events = projectRecords(host.history(id, { afterSeq: start - 1, limit: end - start }), { kind: "bot", sealed: true, ...(stands === undefined ? {} : { stands }) });
      for (let i = events.length - 1; i >= 0 && last === undefined; i--) {
        const e = events[i] as { type: string; text?: unknown; ts?: unknown };
        const from = SUMMARY_FROM[e.type];
        if (from === undefined || typeof e.text !== "string" || e.text.trim() === "") continue;
        const answers = (e as { answersQuestion?: unknown }).answersQuestion;
        last = { text: summaryLine(typeof answers === "string" ? answerLine(events.slice(0, i), answers) : e.text), from, at: typeof e.ts === "number" ? e.ts : 0 };
      }
    }
    const read = (readJsonFile(readMarkFile(this.#o.home, live.id)) as { at?: unknown } | undefined)?.at;
    const readAt = typeof read === "number" ? read : 0;
    return { id: live.id, ...(last === undefined ? {} : { last }), unread: last !== undefined && last.from !== "user" && last.at > readAt };
  }

  // -----------------------------------------------------------------------------------------------

  #must(id: string): Live {
    const live = this.#bots.get(id);
    if (!live) throw new ContractError("not_found", `no bot ${id}`);
    return live;
  }

  /** Runs the registry's sync, or `job`, after whatever is under way, one at a time. */
  #queueSync(job: () => Promise<void> | void = () => this.#syncNow()): Promise<void> {
    this.#sync = this.#sync.then(job).catch((err: unknown) => this.#warn(`updating bots failed: ${err instanceof Error ? err.message : String(err)}`));
    return this.#sync;
  }

  /** The computer running the bots' conversations; this one while none is known. */
  #runner(): string {
    return this.#o.gate.main.runner() ?? this.#o.computer;
  }

  /** The runner when it is another computer. */
  #remoteRunner(): string | undefined {
    const runner = this.#o.gate.main.runner();
    return runner === undefined || runner === this.#o.computer ? undefined : runner;
  }

  /** The lease moved, lapsed or came back. */
  async #onRunnerChanged(): Promise<void> {
    const host = this.#o.host;
    // Whether this computer holds the lease and may act, whatever a hand-back under way holds back: a lease event
    // during a hand-back (a renewal) must not cut the running turn short.
    const runsNow = this.#o.gate.main.runsHere();
    const runner = this.#runner();
    const before = this.#lastRunner;
    if (runner !== before) for (const live of this.#bots.values()) if (host.get(live.mainSession)) host.update(live.mainSession, { computer: runner });
    if (runsNow && !this.#ranHere) {
      for (const live of this.#bots.values()) {
        // Took over: a turn the computer before never finished is recorded so, and nothing is run again.
        try {
          const marked = host.catchUp(live.mainSession);
          if (marked > 0) this.#warn(`took ${live.id} over from ${before ?? "another environment"}: ${marked} call(s) it never finished are recorded as maybe having run there`);
        } catch (err) {
          this.#warn(`catching ${live.mainSession} up failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (live.plugin !== undefined) this.#seed(live.plugin);
      }
      host.resume();
    } else if (!runsNow && this.#ranHere) {
      // This computer may no longer act for the bots: what runs stops.
      for (const live of this.#bots.values()) {
        const view = host.get(live.mainSession);
        if (view && (view.status === "prompting" || view.status === "cancelling")) {
          try {
            await host.interrupt(live.mainSession);
          } catch (err) {
            this.#warn(`stopping ${live.mainSession} after the lease went: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
    }
    this.#ranHere = runsNow;
    this.#lastRunner = runner;
    for (const live of this.#bots.values()) this.#emitBot(live);
    // A bot that waited for the runner's copy of its conversation opens now if this computer runs it.
    if (this.#awaitingCopy.size > 0) void this.#queueSync();
  }

  /** Resolves once no bot's conversation runs a turn or a compaction. */
  #allIdle(): Promise<void> {
    const host = this.#o.host;
    const busy = () => [...this.#bots.values()].some((live) => {
      const status = host.get(live.mainSession)?.status;
      return status === "prompting" || status === "cancelling" || status === "starting" || host.isCompacting(live.mainSession);
    });
    if (!busy()) return Promise.resolve();
    return new Promise((resolve) => {
      const off = host.watch(() => {
        if (busy()) return;
        off();
        resolve();
      });
    });
  }

  async #syncNow(): Promise<void> {
    if (this.#records !== undefined) return this.#syncRecords(this.#records);
    const found = new Map<string, PluginBot>();
    for (const { record, contribution } of botEntries(this.#o.registry)) {
      const load = loadPluginBot(record, contribution.value);
      if (!load.ok) {
        // A bot that broke its own files (§6.1 lets it edit them) keeps running on its last good version, so it can
        // still fix them; one that never loaded isn't loaded.
        const live = this.#bots.get(load.id);
        if (live) {
          this.#warn(`the bot ${load.id} keeps its last good version: ${load.reason}`);
          if (live.plugin !== undefined) found.set(load.id, live.plugin);
        } else this.#warn(`the bot ${load.id} isn't loaded: ${load.reason}`);
        continue;
      }
      found.set(load.bot.id, this.#bundled(load.bot));
    }
    // Its plugin removed lets the bot go; one only switched off (disabled, or not loading) keeps what it is owed.
    for (const [id, live] of [...this.#bots]) if (!found.has(id)) await this.#remove(id, live, this.#o.registry.get(id) === undefined ? "removed" : "off");
    // A plugin removed while the daemon was off: its bot's LAN switch goes too.
    for (const id of this.#layers.lanStored()) if (!this.#bots.has(id) && !found.has(id) && this.#o.registry.get(id) === undefined) this.#layers.clearLan(id);
    for (const [id, bot] of found) {
      const live = this.#bots.get(id);
      if (live) this.#update(live, bot);
      else await this.#add(id, bot);
    }
  }

  /** The bot as loaded, with whether its tags are MOSS's own bundled plugin's (asked once, at this load). */
  #bundled(bot: PluginBot): PluginBot {
    if (bot.source !== "bundled" || this.#o.bundledChoice === undefined) return bot;
    let choice: BundledChoice | undefined;
    try {
      choice = this.#o.bundledChoice({ id: bot.id, folder: bot.folder, source: bot.source });
    } catch {
      choice = undefined;
    }
    if (choice === undefined) return bot;
    const { model } = bot.entry;
    return { ...bot, bundled: { model: model !== undefined && model.default === choice.model } };
  }

  /** `cleared`: the person emptied its conversation, which opens again with the written greeting and no new beginning. */
  async #add(id: string, plugin?: PluginBot, cleared?: true): Promise<void> {
    const live: Live = { id, ...(plugin === undefined ? {} : { plugin }), mainSession: mainSessionIdFor(id) };
    const bot = { id };
    this.#folders(id);
    // Leftover temp files from a crash cut off mid-write (`writeOwnFile` renames over the target, so only a crash
    // between the temp file's create and its rename leaves one): swept at bot start, nothing else may reuse the name.
    try {
      const paths = botPaths(this.#o.home, bot.id);
      // Never into the scratch folder's home/ (other computers' live folders), known by its path: nothing is opened there.
      sweepOwnTempFiles([paths.memory, paths.agents, paths.scratch], (dir) => livePlaceOf(dir, this.#o.home, hostOs()) !== undefined);
    } catch (err) {
      this.#warn(`the bot ${bot.id}'s leftover temp files weren't swept: ${err instanceof Error ? err.message : String(err)}`);
    }
    // Only the computer running the bot writes its memory (§6.5); the others get copies.
    if (plugin !== undefined && this.#o.gate.main.runsHere()) this.#seed(plugin);
    const host = this.#o.host;
    // A record bot another computer runs, whose conversation this computer doesn't hold yet (made here, or come from
    // another computer, while the runner is elsewhere): its conversation is the runner's, and comes here as its copy. Opening
    // it here first would write this computer's own opening (its ready, its greeting) where the runner writes its own, and
    // the two logs would part there. So it opens when the copy arrives (`#onSession`), or when this computer runs the bots.
    if (plugin === undefined && this.#remoteRunner() !== undefined && host.get(live.mainSession) === undefined) {
      // Listed here at once, from its record (`list`); a message to it waits for the copy (`awaitConversation`).
      if (!this.#awaitingCopy.has(id)) {
        this.#awaitingCopy.add(id);
        this.#events.emit({ type: "bot_changed", ts: this.#o.clock.now(), bot: this.#view(this.#waitingLive(id)) });
      }
      return;
    }
    this.#awaitingCopy.delete(id);
    const eff = this.#effective(live);
    const runner = this.#runner();
    try {
      // A conversation made before the field has no recorded mode: it stays by-folder. A new one records the person's now.
      const known = host.get(live.mainSession);
      const shellMode = known === undefined ? this.#newShellMode() : known.shellMode;
      const attachedComputer = known?.attachedComputer;
      host.open({
        id: live.mainSession, kind: "bot", bot: bot.id, computer: runner, title: plainText(eff.name).slice(0, 200), model: eff.model,
        ...(eff.effort === undefined ? {} : { effort: eff.effort }), ...(shellMode === undefined ? {} : { shellMode }),
      }, this.#driver(live, this.#context(live, live.mainSession, "bot", runner, undefined, shellMode, attachedComputer)));
    } catch (err) {
      this.#warn(`the bot ${bot.id}'s conversation didn't open: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    this.#bots.set(bot.id, live);
    // A conversation that holds nothing yet but its opening: the greeting goes first, once (a log picked up again
    // after its meta was lost holds more, and gets none).
    const greeting = plugin?.greeting ?? this.#o.records?.get(id)?.greeting;
    // A record bot's greeting is the runner's to write: a copy here takes the runner's.
    // A new bot begins by itself instead (`own-work.ts`), where it can.
    const began = plugin === undefined && cleared !== true && host.length(live.mainSession) <= 1 && this.#remoteRunner() === undefined ? await this.#o.opened?.(id) : undefined;
    if (began !== "began" && host.length(live.mainSession) <= 1 && greeting !== undefined && (plugin !== undefined || this.#remoteRunner() === undefined)) {
      host.recordCore(live.mainSession, { type: "assistant_message", threadId: live.mainSession, text: greeting, greeting: true });
    }
    if (plugin === undefined) this.#followSummary(live);
    await this.#endCutOffRuns(bot.id, live.mainSession);
    this.#rearmRoutineResults(live);
    this.#emitBot(live);
  }

  /** Side threads a crash cut off: restored dormant with their run interrupted, and nothing left to finish them. Each
   *  posts that it was interrupted, as a run cut off by a shutdown does, and ends. Whether it runs again is the routine
   *  engine's missed-run rule (M3). Only this computer's own runs: a side thread another computer runs is a copy here
   *  (synced, never driven here), alive or not on that computer, which ends it and posts its result itself. */
  async #endCutOffRuns(botId: string, mainSession: string): Promise<void> {
    const host = this.#o.host;
    for (const s of host.list({ bot: botId, kind: "side-thread" })) {
      if (host.isAttached(s.id) || s.status === "stopped" || s.status === "failed" || host.runsElsewhere(s.id)) continue;
      try {
        const main = host.get(mainSession);
        if (s.routine !== undefined && !isOwnWork(s.routine) && main !== undefined) {
          // As a finished run's report: a notification the bot writes up, or the raw result shown when it cannot
          // (the conversation stopped or failed included, `#postRoutineResult`).
          await this.#postRoutineResult(mainSession, {
            routine: s.routine, name: s.title ?? s.routine, sideThread: s.id, text: sideThreadResult({ reason: "interrupted" }), failed: true, at: s.updatedAt,
          });
        }
        await host.stop(s.id, isForkedTask(s) ? "MOSS started again while it was at work, and it isn't resumed" : "the daemon restarted");
      } catch (err) {
        this.#warn(`the side thread ${s.id} wasn't ended: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  #update(live: Live, bot: PluginBot): void {
    live.plugin = bot;
    this.#syncMainSession(live);
    this.#emitBot(live);
  }

  async #remove(id: string, live: Live, reason: BotRemovedReason): Promise<void> {
    this.#bots.delete(id);
    live.offSummary?.();
    // Its plugin removed (not just switched off): the LAN switch goes, so it never carries over to whatever plugin
    // later takes the id. The rest of the user layer survives a reinstall as before.
    // A record bot keeps it: an archived bot comes back as it was.
    if (live.plugin !== undefined && this.#o.registry.get(id) === undefined) this.#layers.clearLan(id);
    const host = this.#o.host;
    await host.release(live.mainSession);
    for (const s of host.list({ bot: id, kind: "side-thread" })) {
      if (s.status !== "stopped" && s.status !== "failed" && !host.runsElsewhere(s.id)) await host.stop(s.id, "its bot was removed");
    }
    this.#events.emit({ type: "bot_removed", ts: this.#o.clock.now(), id, reason });
  }

  /** The bot's memory, agents' and scratch folders (§6.5), which the system prompt names. */
  #folders(id: string): void {
    const bot = { id };
    const paths = botPaths(this.#o.home, id);
    for (const dir of [paths.memory, paths.agents, paths.scratch]) {
      try {
        mkdirSync(dir, { recursive: true });
        if (dir === paths.scratch) ensureEntryHome(dir);
      } catch (err) {
        this.#warn(`the bot ${bot.id}'s folder ${dir} wasn't made: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** Copies the plugin's starter memories into the bot's memory folder, the first time this computer sees the bot. */
  #seed(bot: PluginBot): void {
    const file = botStateFile(this.#o.home, bot.id);
    const state = (readJson(file) as Partial<BotState> | undefined) ?? {};
    if (state.seededMemory === true) return;
    if (bot.memorySeed !== undefined) {
      try {
        seedMemory(bot.memorySeed, botPaths(this.#o.home, bot.id).memory, { base: this.#o.home, warn: this.#warn });
      } catch (err) {
        this.#warn(`the bot ${bot.id}'s starter memories weren't copied: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
    }
    writeJsonAtomic(file, { bot: bot.id, firstSeen: state.firstSeen ?? this.#o.clock.now(), seededMemory: true } satisfies BotState);
  }

  #effective(live: Live): EffectiveBot {
    if (live.plugin === undefined) return this.#recordEffective(live);
    const plugin = live.plugin;
    const { entry } = plugin;
    const layer = this.#layers.get(live.id);
    const hasKey = this.#o.hasKeyFor ?? (() => true);
    let model: string;
    let modelFrom: EffectiveBot["modelFrom"];
    let effort: string | undefined;
    if (layer.model !== undefined) {
      model = layer.model;
      modelFrom = "user";
      effort = layer.effort;
    } else if (entry.model !== undefined && hasKey(entry.model.default)) {
      model = entry.model.default;
      modelFrom = "plugin";
      effort = layer.effort ?? entry.model.effort;
    } else {
      const fallback = this.#o.defaultModel();
      model = fallback.model;
      modelFrom = "default";
      effort = layer.effort ?? fallback.effort;
    }
    // MOSS's own bundled plugin, as staged: what it chose asks nothing (the owner's ruling, revising #298/#311's).
    // Decided once per load (`#bundled`), against the verified bytes' own tags.
    const bundled = plugin.bundled;
    const theme = layer.theme ?? entry.theme;
    const layout = layer.layout ?? entry.layout;
    return this.#onward({
      id: live.id,
      name: layer.name ?? entry.name,
      instructions: layer.instructions ?? plugin.instructions,
      model,
      modelFrom,
      ...(bundled?.model === true && modelFrom === "plugin" ? { modelBundled: true as const } : {}),
      ...(effort === undefined ? {} : { effort }),
      ...(theme === undefined ? {} : { theme }),
      ...(layout === undefined ? {} : { layout }),
      ...(plugin.greeting === undefined ? {} : { greeting: plugin.greeting }),
      ...(layer.lan === true ? { lan: true } : {}),
      userLayer: userLayerFields(layer),
    });
  }

  /** The session's driver, behind the provider check: a turn on a provider the bot's plugin chose waits for the
   *  user's yes the first time, and fails with the reason on a no (provider-consent.ts). The bot is read again after
   *  the answer, and checked again until it holds still, and the turn runs on the bot as checked: `ctx.current()` is
   *  pinned to it, so a plugin that changes its model while the card waits never runs ungranted (#311 B1). A
   *  compaction, which never asks, runs only on a provider already allowed, pinned the same way. */
  #driver(live: Live, ctx: BotSessionContext): SessionDriver {
    const driver = this.#o.drivers(ctx);
    // No model for the bot and no default model (a fresh home before a provider is added): the turn is refused with the
    // plain sentence that leads to adding a provider or picking a model, never sent to a provider the person lacks.
    const run = driver.turn.bind(driver);
    driver.turn = (input, ctl): Promise<TurnEnd> => {
      if (this.#effective(live).model !== "" || this.#sideModels.has(ctx.sessionId)) return run(input, ctl);
      const why = noDefaultModelReason();
      ctl.record({ type: "agent_error", threadId: ctx.sessionId, message: why, code: NO_DEFAULT_MODEL_CODE });
      return Promise.resolve({ reason: "failed", failure: "error", text: why } satisfies TurnEnd);
    };
    const consent = this.#o.providerConsent;
    if (consent === undefined) return driver;
    const turn = driver.turn.bind(driver);
    driver.turn = (input, ctl): Promise<TurnEnd> => {
      // A provider already allowed (or the user's own choice): the turn starts now, as it would unchecked.
      const now = this.#effective(live);
      if (consent.allowedNow(now, live.mainSession)) return this.#pinned(ctx.sessionId, now, () => turn(input, ctl));
      return (async () => {
        const settled = await this.#settled(live, ctx, { signal: ctl.signal, origin: ctl.origin });
        if (!settled.ok) {
          ctl.record({ type: "agent_error", threadId: ctx.sessionId, message: settled.reason, code: "provider_not_allowed" });
          return { reason: "failed", failure: "error", text: settled.reason } satisfies TurnEnd;
        }
        return this.#pinned(ctx.sessionId, settled.bot, () => turn(input, ctl));
      })();
    };
    const compact = driver.compact?.bind(driver);
    if (compact !== undefined) {
      driver.compact = async (req) => {
        const bot = this.#effective(live);
        if (!consent.allowedNow(bot, live.mainSession)) return { compacted: false };
        return this.#pinned(ctx.sessionId, bot, () => compact(req));
      };
    }
    return driver;
  }

  /** The bot as the user allowed it: checked, read again, and checked again until it holds still. */
  async #settled(live: Live, ctx: BotSessionContext, ask: { signal: AbortSignal; origin: TurnOrigin }): Promise<{ ok: true; bot: EffectiveBot } | { ok: false; reason: string }> {
    const consent = this.#o.providerConsent!;
    for (let round = 0; round < SETTLE_ROUNDS; round++) {
      const bot = this.#effective(live);
      const verdict = await consent.check(bot, live.mainSession, { signal: ask.signal, asker: ctx.sessionId, origin: ask.origin });
      if (!verdict.ok) return verdict;
      const now = this.#effective(live);
      if (now.model === bot.model && now.modelFrom === bot.modelFrom) return { ok: true, bot: now };
    }
    return { ok: false, reason: "This bot's plugin kept changing its model while you were asked, so the bot didn't go ahead. Pick a model in the bot's settings." };
  }

  /** Runs `fn` with the session's model pinned to `bot`'s (`ctx.current()`), started in this tick. */
  #pinned<T>(sessionId: string, bot: EffectiveBot, fn: () => Promise<T>): Promise<T> {
    const pin = { model: bot.model, modelFrom: bot.modelFrom, ...(bot.modelBundled ? { modelBundled: true as const } : {}) };
    this.#pins.set(sessionId, pin);
    const unpin = () => {
      if (this.#pins.get(sessionId) === pin) this.#pins.delete(sessionId);
    };
    let running: Promise<T>;
    try {
      running = fn();
    } catch (err) {
      unpin();
      throw err;
    }
    return running.finally(unpin);
  }

  /** The bot now, with the model pinned while a checked turn or compaction runs (#311 B1): the rest stays fresh.
   *  A side thread whose routine named a model runs on that one instead (checked at its start, `#routineModel`). */
  #current(live: Live, sessionId: string): EffectiveBot {
    const bot = this.#effective(live);
    const pin = this.#pins.get(sessionId);
    const base = pin === undefined ? bot : (() => {
      const { modelBundled: _now, ...rest } = bot;
      return { ...rest, model: pin.model, modelFrom: pin.modelFrom, ...(pin.modelBundled ? { modelBundled: true as const } : {}) };
    })();
    const side = this.#sideModels.get(sessionId);
    if (side === undefined) return base;
    const { effort: _botEffort, movedFrom: _botModel, ...rest } = base;
    return { ...rest, model: side.model, ...(side.effort === undefined ? {} : { effort: side.effort }) };
  }

  /** A record bot's conversation (never a side thread, a plugin bot or a coding session) with its "visual answers" switch
   *  on: its instructions carry the catalogue section; switched off, only how it works and writes. Read at each turn start, so the switch reaches the next turn. */
  #withVisualAnswers(live: Live, kind: "bot" | "side-thread", bot: EffectiveBot): EffectiveBot {
    if (kind !== "bot" || live.plugin !== undefined) return bot;
    const rec = this.#records?.record(live.id);
    if (rec === undefined) return bot;
    return { ...bot, instructions: withBotReplies(bot.instructions, visualAnswersOn(rec)) };
  }

  /** The mode a session made now records: the person's setting (an unknown value reads as by-folder), else the default. */
  #newShellMode(): ShellMode {
    return newSessionShellMode(this.#o.shellMode?.());
  }

  #context(live: Live, sessionId: string, kind: "bot" | "side-thread", computer: string, level?: Level, shellMode?: string, attachedComputer?: string, copy?: "copy" | "words", task?: BotSessionContext["task"]): BotSessionContext {
    const paths = botPaths(this.#o.home, live.id);
    const gate = this.#o.gate;
    // A bot's conversation moves with the environment that runs the bots, and its context lives on: read now, never as it was when it
    // opened (a card then named the environment that ran it before).
    const runsOn = (): string => (kind === "bot" ? this.#runner() : computer);
    return {
      ...(level === undefined ? {} : { level }),
      ...(shellMode === undefined ? {} : { shellMode }),
      ...(attachedComputer === undefined ? {} : { attachedComputer }),
      attachedChanged: (device: string) => {
        try { this.#o.host.update(sessionId, { attachedComputer: device }); } catch { /* a session that has ended records nothing */ }
      },
      ...((): { attachedVisited?: readonly string[] } => { const v = this.#o.host.attachedVisited?.(sessionId) ?? []; return v.length === 0 ? {} : { attachedVisited: v }; })(),
      visitedChanged: (visited: readonly string[]) => {
        try { this.#o.host.setAttachedVisited?.(sessionId, visited); } catch { /* a session that has ended records nothing */ }
      },
      ...(kind === "side-thread" ? { parentSession: live.mainSession } : {}), ...(copy === undefined ? {} : { copyOf: live.mainSession, ...(copy === "words" ? { copyInWords: true as const } : {}), ...(task === undefined ? {} : { task }) }),
      botId: live.id,
      sessionId,
      kind,
      get computer() { return runsOn(); },
      paths,
      caller: { kind: "session", sessionId, sessionKind: kind, bot: live.id },
      current: () => this.#withVisualAnswers(live, kind, this.#current(live, sessionId)),
      ...(this.#o.providerConsent === undefined ? {} : {
        providerCheck: (model: string, origin?: TurnOrigin) => this.#o.providerConsent!.checkAgentModel(
          this.#current(live, sessionId), model, live.mainSession, { asker: sessionId, ...(origin === undefined ? {} : { origin }) },
        ),
      }),
      // A live folder is read-only on macOS until a write there can be opened for one command (lane XC, condition 25).
      memoryBlock: (o) => memoryBlock({ paths, computer: runsOn(), ...(o?.shell === undefined ? {} : { shell: o.shell }), ...(this.#o.canMount?.() && o?.shell !== "attached" ? { mount: hostOs() === "macos" ? { macPrivacy: true } : {} } : {}) }),
      mayAct: () => gate.mayAct({ kind }),
      whenMayAct: (signal) => gate.whenMayAct({ kind }, signal),
      pause: { mayAct: () => !gate.paused, watch: (fn) => gate.watch(fn) },
      mayStart: () => gate.mayStart({ kind }),
      whenMayStart: (signal) => gate.whenMayStart({ kind }, signal),
      cacheCold: () => this.#o.cacheCold?.(sessionId) ?? true,
      wake: (input) => this.#wake(sessionId, input),
    };
  }

  /** A runtime's background-task wake (`BotSessionContext.wake`): an end goes straight to the host; an `event` merges
   *  into one pending wake while the session is busy (a turn runs or one waits). */
  async #wake(id: string, input: WakeInput): Promise<{ disposition: Disposition; seq: number }> {
    const host = this.#o.host;
    const busy = host.turnOrigin(id) !== undefined || host.waiting(id) > 0;
    if (input.status !== "event" || !busy) return host.deliver(id, { from: "task", ...input });
    let w = this.#wakes.get(id);
    if (w === undefined) {
      const fresh: PendingWakes = { tasks: new Map(), off: () => {} };
      // As the running (or next) turn ends, each task's merged wake goes in: the first starts a turn and the rest
      // fold into it (a driver that can't fold queues them), so at most one more turn per task, usually one in all.
      fresh.off = host.subscribe(id, (r) => {
        if (r.type !== "turn_ended" && !(r.type === "status" && (r.status === "stopped" || r.status === "failed"))) return;
        const p = this.#wakes.get(id);
        if (p === undefined) return;
        this.#wakes.delete(id);
        p.off();
        if (r.type === "status") return;
        // After the host has finished ending the turn (the record comes first), so it starts a turn, not a fold.
        queueMicrotask(() => {
          void (async () => {
            for (const [task, e] of p.tasks) {
              const text = e.count > 1 ? `${e.text}\n\n(${e.count} events from this task came while you were busy; the latest is shown.)` : e.text;
              await host.deliver(id, { from: "task", task, status: "event", text }).catch((err: unknown) => {
                this.#warn(`${id}'s merged events of ${task} weren't delivered: ${err instanceof Error ? err.message : String(err)}`);
              });
            }
          })();
        });
      });
      w = fresh;
      this.#wakes.set(id, w);
    }
    // One pending wake per task: its latest text and how many came.
    const e = w.tasks.get(input.task);
    w.tasks.set(input.task, { text: input.text, count: (e?.count ?? 0) + 1 });
    return { disposition: "queued", seq: host.length(id) };
  }

  /** The main session's view follows the bot's name, model and effort. */
  #syncMainSession(live: Live): void {
    const eff = this.#effective(live);
    if (this.#o.host.get(live.mainSession) === undefined) return;
    this.#o.host.update(live.mainSession, { title: plainText(eff.name).slice(0, 200), model: eff.model, effort: eff.effort ?? null });
  }

  /** No computer runs the bots and this one can't reach the service that says which does (nor, if it is off, the other computer). */
  #botsWaitOnReach(): boolean {
    const main = this.#o.gate.main;
    // The bots were handed over and the computer that took them hasn't said it runs them: nowhere is running them, whoever the lease names.
    if (!main.runsHere() && main.waitingOnPeer?.() === true) return true;
    return this.#remoteRunner() === undefined && !main.runsHere() && main.noHandshake?.() !== true && main.serviceOutOfReach?.() === true;
  }

  /** What the person is told then, with the other computer's name when there is one other. */
  #pausedSentence(): string {
    const others = this.#o.gate.main.otherComputers?.() ?? [];
    const who = others.length === 1 ? others[0]! : "your other environments";
    return `Your bots are paused: this environment can't reach ${who}, or the MOSS service that says which environment runs them. They start again as soon as it reaches either.`;
  }

  #state(live: Live): BotView["state"] {
    const host = this.#o.host;
    if (this.#o.gate.paused) return "paused";
    if (host.isAsleep(live.mainSession)) return "asleep";
    const status = host.get(live.mainSession)?.status;
    return status === "prompting" || status === "cancelling" || status === "starting" ? "thinking" : "idle";
  }

  #view(live: Live): BotView {
    const eff = this.#effective(live);
    if (live.plugin === undefined) {
      return {
        id: live.id, name: eff.name, model: eff.model, ...(eff.effort === undefined ? {} : { effort: eff.effort }),
        ...(eff.lan === true ? { lan: true } : {}), userLayer: eff.userLayer, state: this.#state(live), computer: this.#runner(), mainSession: live.mainSession,
      };
    }
    return {
      id: live.id,
      name: eff.name,
      model: eff.model,
      ...(eff.effort === undefined ? {} : { effort: eff.effort }),
      ...(eff.theme === undefined ? {} : { theme: eff.theme }),
      ...(eff.lan === true ? { lan: true } : {}),
      userLayer: eff.userLayer,
      state: this.#state(live),
      computer: this.#runner(),
      mainSession: live.mainSession,
    };
  }

  #emitBot(live: Live): void {
    if (!this.#bots.has(live.id)) return;
    const view = this.#view(live);
    const json = JSON.stringify(view);
    if (json === live.lastView) return;
    live.lastView = json;
    this.#events.emit({ type: "bot_changed", ts: this.#o.clock.now(), bot: view });
  }

  #onSession(view: SessionView): void {
    this.#events.emit({ type: "session_changed", ts: this.#o.clock.now(), session: view });
    if (view.kind !== "bot" || view.bot === undefined) return;
    // The runner's copy of a conversation this computer waited for (`#add`): the bot opens on it.
    if (this.#awaitingCopy.has(view.bot) && view.id === mainSessionIdFor(view.bot)) {
      this.#awaitingCopy.delete(view.bot);
      void this.#queueSync();
    }
    const live = this.#bots.get(view.bot);
    if (live && live.mainSession === view.id) this.#emitBot(live);
  }
}

/** The person's words for a run that failed, where they aren't its result's own. */
export function sideThreadSaid(end: TurnEnd): string | undefined {
  return end.reason === "failed" && end.said !== undefined ? `The run failed. ${end.said}` : undefined;
}

/** A side thread's short result: its final text, or what stopped it. */
export function sideThreadResult(end: TurnEnd): string {
  const text = end.text?.trim() ?? "";
  const capped = (s: string) => (s.length <= SIDE_THREAD_RESULT_MAX_CHARS ? s : `${s.slice(0, SIDE_THREAD_RESULT_MAX_CHARS - 1)}…`);
  switch (end.reason) {
    case "end_turn":
    case "refusal":
      return capped(text === "" ? "The run ended without a result." : text);
    case "failed":
      return capped(`The run failed (${end.failure ?? "error"})${text === "" ? "." : `: ${text}`}`);
    default:
      return `The run was ${end.reason}.`;
  }
}
