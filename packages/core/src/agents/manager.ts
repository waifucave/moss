import { missing, type TellsMissing } from "../sessions/missing";
import { botLevel } from "../bots/level";
import { attachFirst } from "../tree/attach-first";
// The agent manager: what the `Agent` and `TaskStop` tools, lane D's session hooks, the bridge and the `agent.*` methods do
// (spec §9.3, plan §4 K-M1). It owns no session state of its own beyond each agent's wiring; the session host keeps
// the sessions (a background agent is a session like any other), and its task notifications.
//
// `start` (the `Agent` tool, and `agent.start` for a coding session the user drives):
// 1. The computer is this one, or another of the user's (K-M3, remote.ts): there the other computer's manager runs the
//    agent, and this one keeps its session, transcript and task notification. The root folder must be on the computer
//    that runs it. Vendor clouds are listed but not started yet.
// 2. The root is a folder-tree path, resolved to a real path here; the fence refuses a root that holds the MOSS home
//    or a development folder (`checkAgentRoot`, §9.3).
// 3. A new bridge token, the transcript folder, the daemon's own record (records.ts), and a session opened in the
//    host with an `AgentDriver`. The task is delivered as the session's first input, so `start` returns at once and
//    the agent starts in its first turn.
// 4. In that first turn, before anything launches: an agent that isn't sandboxed, or is outside its tested versions,
//    needs the user's OK, which comes with K-M2's card; until then it isn't started (review 2, §9.3 [D] "MOSS never
//    quietly runs an unsandboxed agent"). At read-only, an agent that acts without asking starts in its read-only
//    mode or not at all (§9.3 [P], item 78).
// 5. The agent's permission requests go to the ApprovalBroker (level, then card), answered `allow_once` or
//    `reject_once`; a request naming the session's bridge server and one of the bridge's own tools exactly is
//    answered at once (S5 edit 7), and one touching a fenced path is always a card (the broker's rules 2 and 3). Its
//    paths are resolved against the root, with their real paths, before the broker sees them (review 8).
//    Before the broker, the plugins' `tool.before` hooks see each request (`hooks`, the bots' own; best effort): a deny
//    is the request's `reject_once`. The request is shown under MOSS's tool names (`acp-hook-call.ts`: execute →
//    Bash, edit → Edit or Write, …), its ACP kind kept as `acpKind`. A plugin's hooks do not govern what an external coding agent does inside its own
//    session: they see only the calls it asks MOSS about, never the ones it runs without asking, and they can't
//    change its input (an agent's own call isn't MOSS's to rewrite). They can refuse starting one: the bot's
//    `Agent` call, with the backend named, meets `tool.before` like any of the bot's calls. In-process delegations
//    (`moss`) run the hooks in their own runtime (subagent-backend.ts), so they aren't run twice here.
// 6. A reattach after a restart trusts the host's view and the daemon's own record, never the bot's folder, and
//    checks the root again (review 1).
//
// The bridge's server name is `moss_` and a random suffix, new for each session (review 14), so no MCP server of
// the user's own can share it. The bridge's methods land here too: `SendMessage` from an agent folds into its bot's
// conversation (§9.3), and only into another session of the same bot.
import { taskPictures } from "./task-pictures";
import { takeCommandStart } from "../approvals/command-start";
import { harmlessHere } from "../approvals/harmless-command";
import { opensAt, openSandbox, type OpensOn } from "../fence/open-level";
import { stageSessionImage, type StageImageMediaType } from "../agent/stage-image";
import type { BotQuestions, PlanAnswer } from "../bots/questions";
import { chatFolderOf, sentRootOf } from "../bots/staged-files";
import type { PromptPicture } from "./acp/session";
import type { DurableSessionHost } from "../sessions/durable-host";
import { keptContext, windowOf } from "../sessions/context-kept";
import { HarnessGroup } from "./bridge/group";
import { PANEL, panelCall, type PanelShow } from "./bridge/panel";
import { isRoutinesTool, ROUTINES, routinesCall, type RoutinesCall } from "./bridge/routines";
import { SETTINGS, ATTACHED_SETTINGS, settingsCall } from "./bridge/settings";
import type { IdleNotices, SessionWatches } from "../sessions/session-watches";
import type { CoreToolDef } from "../runtime-sdk/turn-loop/servers";
import { WORKSPACE, workspaceCall, type WorkspaceHere } from "./bridge/workspace";
import { REPORTS, SESSIONS, STARTED_AT_ONCE, sessionsCall, type SessionBegin, type SessionStart, type SessionsCall } from "./bridge/sessions";
import { TERMINAL, terminalCall } from "./bridge/terminal";
import type { AgentTerminals } from "../computers/agent-terminals";
import type { TerminalTabs } from "../computers/terminal-tabs";
import type { MossExecTools } from "../contracts/exec-tools";
import type { AgentRoutingFactory } from "./moss-code/routing";
import { attachedInstruction, instructionDoorOf, needsGroupDescription, withInstructionInDescriptions } from "./bridge/attached";
import { codeSessionSandbox, MOSS_CODE_ID, MossCodeBackend } from "./moss-code/backend";
import { isLocalModel } from "../local-model/address";
import { newSessionShellMode, shellModeOf } from "../tree/route";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, realpathSync, rmSync } from "node:fs";
import { mkdir, realpath, readFile, rm, stat, mkdtemp } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import { botSandbox, ownedFolderChain, saveBackgroundReport } from "../runtime-sdk/turn-loop/driver";
import { MANY_REFUSED } from "./many-agents";
import { chosenPlace, compactPlaces, sizeOfShare, thresholdOf, usualPlace, type CompactPlace } from "./compact-size";
import { AgentBackground } from "./background";
import { botChildSandboxSettings } from "./bot-child";
import { fileToolRefusal } from "./file-tool-fence";
import { toTrash } from "./trash";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import { isUserTurn, BRIDGE_TOOLS_CHANGED_NOTIFICATION, LEVELS, levelAbove, type AgentBackendOptions, type Level, type Os, type ProjectDetails, type SealedValue, type SessionContextFill, type SessionView, type TurnOrigin, type ToolDisplay } from "@waifucave/moss-protocol";
import type { AgentBackend, AgentDetection, AgentPermissionAnswer, AgentPermissionAsk, AgentSession, SessionFork } from "../contracts/agent-backend";
import { type ActionEffect, type ApprovalBroker, type ApprovalRequest, WRITE_EFFECTS, acpOutcomeFor, writesRunLater } from "../contracts/approval-broker";
import type { Clock } from "../contracts/clock";
import { isNotDeliveredOff } from "../links/outbox";
import { ContractError, isContractError, type Unsubscribe } from "../contracts/common";
import { secretReadPlaces, type Fence, type SandboxPolicy } from "../contracts/fence";
import { prepareMemberFiles, ProjectKeysRefusal, projectRootsOffLoop } from "../runtime-sdk/project-keys";
import { RESUMABLE_STOP_REASONS, type SessionSpec, type SessionDriver, type SessionHost, type TurnInput } from "../contracts/session-host";
import type { Tree } from "../contracts/tree";
import type { AcpStartSpec, AgentWire } from "./backend";
import { AcpAgentBackend } from "./backend";
import { levelNotesOf } from "./level-modes";
import { besideOf } from "./beside";
import { cacheOf, cantKnow, knowingRecord, knowingWords, OR_THE_TASK, type KnowingStart } from "./begins-knowing";
import { forkSaved } from "./saved-fork";
import type { HookSession, HookSource } from "../runtime-sdk/turn-loop/hooks";
import { acpHookCall } from "./acp-hook-call";
import { BridgeTokens } from "./bridge/tokens";
import type { BridgeHandlers } from "./bridge/handlers";
import { BRIDGE_ENV } from "./bridge/server";
import { exposureOf, listChangeModeOf } from "./exposure";
import { withCodeAnswers } from "./code-answers";
import { canOrchestrate, checkTools, projectCall, projectInstructions, projectLead, projectTools } from "./projects";
import type { Told } from "../notify/core-updates";
import { windowWords } from "../mcp-apps/window-words";
import { NO_PLUGIN_TOOLS, GLOSSARY, BRIDGE_OWN_TOOLS, NOTIFY_PERSON, WRAP_UP, WRAPPED_UP, WRAPPED_UP_ALREADY, WRAPPED_UP_ASKING, SUGGEST, ASK_PERSON, bridgeInstructions, isBridgeOwnTool, worksAlone, waitsToLoad, type AgentSessionFacts, type BridgeCallContext, type GlossaryAnswer, type BridgeToolDef, type BridgeToolSource } from "./bridge/tools";
import { AgentDriver, lateResultsOf, LATE_RESULT_NOTE, LATE_RESULT_TASK, LATE_RESULT_TEXT } from "./driver";
import { lateWords } from "./late-words";
import { AgentToolDisplays, noticeTools } from "./tool-shows";
import { MemoryAgentOks, programHash, type AgentOks } from "./sandbox/oks";
import { ADAPTER_DECLINED, adapterDeclinedLine, adapterFailedLine, isAdapterBackend, type AdapterBackend, type AdapterOffer, type AdapterPlaced, type AdapterStartFacts } from "./adapter/types";
import { NO_PARTS, type PluginParts, type PluginPartsSource } from "./placement";
import { inProcessBridgeServer } from "./bridge/in-process";
import { EngineSessionMessenger } from "./bridge/messenger";
import { NO_NOTICE_OF_CONTACTS, type PluginContacts } from "../sessions/plugin-contacts";
import { startRefusal, STARTS_IN_A_ROW, startsBehind } from "./start-chain";
import { filesNamedLine, GET_FILE_TOOL, givenTo } from "../sessions/get-file-tool";
import { deliveryOutcome, sentWords, type BridgeMessage } from "../sessions/send-message";
import type { MakesRoutine, StartsSession } from "../approvals/bot-check";
import { readClosing } from "../sessions/closing-card";
import type { SessionProposals } from "../sessions/proposals";
import type { ReadCopy } from "../sessions/kept-there";
import { formatPageContext, formatSessionMessage, formatTurnInput, PAGE_MESSAGE_FRAME, PLUGIN_MESSAGE_FRAME, type AboutAgent } from "../runtime-sdk/turn-loop/input";
import { agentPaths, MAX_CHECKED_PATHS, namesUnlistedPaths } from "./paths";
import { answeredWith, cardQuestions, formContent, type AgentForm, type AgentPage, type FormAnswer } from "./agent-questions";
import { SilentConfig, type AcpAgentSession, type SavedOpening } from "./acp/session";
import { chatChangedSince, chatCopyWords, chatDeletes, chatFoldersLine, chatInstructions, chatPolicy, chatVersionWords, copyChatFolder, freeInChat, makeChatFolder, programPlaces, type ChatPlaces } from "./chat";
import { agentPolicyOf, allInMemory, homeReach, reachesInside, realPathOf, withHomeDenied, withSecretsDenied } from "./memory";
import { inLiveFolders, inWorkFolder, treeRootOf, workFolderOf } from "./work-folder";
import type { StartLook, StartPlace } from "./start-check";
import { withPersonLiterals } from "../fence/person-fence";
import { personReadDenied, type PersonReadRules } from "../fence/person-reads";
import { OutsideHistory, type OutsideSession } from "./acp/outside";
import { FolderPoints } from "../sessions/work/points";
import { agentRecordPath, type DaemonAgentRecord, readAgentRecord, readAgentRecordFully, noteAgentSession, noteOpener, removeAgentRecord, removeBegan, writeAgentRecord, markMoving, settleMoving, unmarkMoving, type HandedRecord } from "./records";
import { aboutSession, PLAIN_ENVIRONMENTS, type EnvironmentNames } from "../tree/environment-names";
import { checkHeldStart, forClaudeCode, mayHave, type HeldTools } from "./held-tools";
import { redactDeep, AgentTranscript, thereIn, type AgentRecordFile } from "./transcript";
import type { StartAgentThere } from "./hand-over";
import { peerLevel, peerPromptOf, type AgentPeers, type PeerOpen } from "./remote";
import type { StallWatchdog } from "./watchdog";
import { StepTimer } from "./start-timing";
import { sessionKept } from "../runtime-sdk/session-kept";
import { askedByMacos, notAnsweredYet, notOpenedYet } from "../platform/first-open";
import { failedToOpen, heardInLog, keptConversation, MEMORY_BACK, MEMORY_GONE, MEMORY_GONE_EMPTY, NOT_OPENED_AGAIN, NOT_STARTED, goesAlone, placeTaken, unreadInputs } from "./heard";
import { RESERVED_BACKEND_IDS } from "./plugin-backends";
import { secretPlaceOf } from "../fence/secret-reads";
import { homeTreePath, sessionScratchDir } from "../bots/paths";
import type { BotSessionContext } from "../bots/service";
import { hereJudgeForHarness, type HereJudgeOp } from "../tree/here-judge";
import { agentCheckContext } from "./plugin-reach";
import { remoteReadsFolder, rootCovered, runLaterByName } from "../fence/sandbox-settings";
import { writable } from "./sandbox/writers";
import { UNCLASSIFIED_TOOL_KIND, stallLimitFor } from "../contracts/agent-backend";
import { nameInLine, titleWithName } from "../approvals/title-name";
import { AGENT_TITLES } from "../approvals/card-words";
import { spokenLine } from "../talks/spoken-line";
import { cutRulesText, cutSaveNotes, finishCutRulesFirst } from "../sessions/atomic-file";
import { verbs } from "../approvals/verbs";

const realOf = (read: () => string): string | undefined => { try { return read(); } catch { return undefined; } };
const hostOsOf = (): "macos" | "windows" | "linux" => (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");


/** The in-process backend's id (`IN_PROCESS_BACKEND_ID`, subagent-backend.ts): its delegations run the plugins' hooks
 *  in their own runtime. Named here, not imported, so the manager doesn't load the embedded runtime's modules. */
export const HOOKED_IN_RUNTIME_BACKEND = "moss";

/** The page reader on a session's bridge (the web plugin's): under its own server's name, and MOSS's own once the runtime lets it be. */
const WEB_FETCH = ["web__WebFetch", "moss__WebFetch"];

export interface AgentManagerOptions {
  /** The MOSS home: transcripts go under `<home>/bots/<bot>/agents/`. */
  home: string;
  /** Reads a daemon record file (`readAgentRecordFully`); a test gives one that fails as the disk may. Default: the file. */
  readRecord?: (path: string) => string;
  /** A model's context window, when the catalog knows it: the sizes a session's conversation may be made short at. */
  contextWindowOf?: (model: string) => number | undefined;
  /** What an agent here offers to start with (`agent.options`): a bot on another environment asks for it over the link. */
  startOptions?: (backend: string) => Promise<AgentBackendOptions>;
  /** The answer styles there are for a folder (`agent/output-styles.ts`); without it none can be chosen. */
  outputStyles?: { list(cwd: string): { name: string; description: string }[]; resolve(name: string, cwd: string): { body: string } | null };
  /** A project folder's memory folder in the MOSS home, for MOSS's coding agent; undefined while memory is off. */
  memoryFolder?: (root: string) => string | undefined;
  /** The plugins' turn hooks (the bots' `pluginHooks`), read at each request (`HookSource`): an agent's permission
   *  requests meet `tool.before` before the broker; refused while the hooks are expected and not up; straight to the
   *  broker when there are none to wait for. */
  hooks?: HookSource;
  /** The user's home: an agent's read or search of one of its secret places (`SECRET_READ_PLACES`) is refused with no
   *  card. None without it. */
  userHome?: string;
  /** The read rules the person wrote (`fence/person-reads.ts`): their plain places go to a fenced agent's sandbox writer,
   *  and an agent MOSS has not admitted a sandbox for is said not to be held to them (a notice, `readRulesGap`, at each of its starts; a person's own start's OK card says it too). */
  readRules?: () => PersonReadRules | undefined;
  /** Called once per agent backend that starts without a sandbox MOSS admitted while the person has read rules. */
  readRulesGap?: (backend: string) => void;
  /** This computer's name in the folder tree. */
  computer: string;
  /** How the environments are named to an agent, and by one. */
  environments?: EnvironmentNames;
  host: SessionHost;
  approvals: ApprovalBroker;
  tree: Pick<Tree, "resolve">;
  fence: Pick<Fence, "checkAgentRoot" | "policy" | "touches">;
  /** Read live. When looking up a single id, the source can leave out impossible matches. */
  backends: (forId?: string) => readonly AgentBackend[];
  tokens: BridgeTokens;
  /** How an agent starts the bridge (`bridgeCommand()`), and where it finds the daemon. */
  bridge: { command: string; args: readonly string[]; socketPath: string; serverName?: string };
  watchdog: StallWatchdog;
  clock: Clock;
  pluginTools?: BridgeToolSource;
  /** What the pages of a session's tools told its agent since it was last told (`McpAppsService.takeContext`). */
  pageContext?: (sessionId: string) => { pluginId: string; tool: string; text: string }[];
  /** `Glossary` on the bridge: the plugins' skills, agent definitions and tools in the session's scope. */
  glossary?: (sessionId: string, q: { query?: string | string[]; load?: string | string[] }, session?: AgentSessionFacts, own?: readonly BridgeToolDef[]) => Promise<GlossaryAnswer>;
  /** `NotifyPerson`: which sessions may tell the person something, and the way it goes (`notify/core-updates.ts`). Without it none is offered it. */
  tellPerson?: { may(view: Told): boolean; say(sessionId: string, text: string): string };
  /** `Terminal`: the terminal tabs beside a session, and a tab's folder as a path of this disk (undefined: not here, or not to be named). Without it none is offered it. */
  /** `Panel`: what a session's agent asks to have shown beside its conversation, and a path of this disk as the window names it. Without it none is offered it. */
  panel?: {
    show(session: string, what: PanelShow): void; treePath(real: string): string | undefined;
    /** The site of a page that MOSS or the person keeps closed to web reading (`WebFetch` refuses it too), for a session in `root`. */
    closedSite?(url: string, root: string): string | undefined;
  };
  /** `Sessions` and `Routines`: one of their calls, done as the person's own (through the one door between their environments). Without it neither is offered. */
  sessionCalls?(call: SessionsCall | RoutinesCall, params: Record<string, unknown>): Promise<unknown>;
  /** `Sessions`, read: how what is here of a session another environment keeps stands (`KeptThere.copy`). */
  sessionCopy?(session: string): ReadCopy | undefined;
  /** `Sessions` starting one: the person's own `agent.start`, for that session (`by`), without its first message. */
  sessionStart?(params: SessionStart, by: StartedFor): Promise<{ session: string }>;
  /** The sessions agents propose to the person (`sessions/proposals.ts`). */
  proposals?(): Pick<SessionProposals, "of" | "propose"> | undefined;
  /** `Workspace`: what this environment gives it of what stands around the code. Without it none is offered it. */
  workspace?(): WorkspaceHere;
  /** `Sessions`, watch: once those the engine keeps them with are up (`sessions/session-watches.ts`). */
  /** Whom a session may write to through its plugins: rows of `ListSessions`, and `SendMessage` to their addresses (sessions/plugin-contacts.ts). */
  contacts?: PluginContacts;
  sessionWatches?(): Pick<SessionWatches, "watch" | "unwatch"> & IdleNotices | undefined;
  /** `Settings`: the default bot's own tools for them, for this session and what started its turn. Without it none is offered it. */
  settings?(session: string, turn: SessionTurn): readonly CoreToolDef[];
  terminals?: {
    tabs: Pick<TerminalTabs, "list" | "read">; folder(treePath: string): Promise<string | undefined>;
    /** The tabs an agent opens itself (`computers/agent-terminals.ts`), and a folder of this disk as the tree names it. */
    agent?: Pick<AgentTerminals, "open" | "stop" | "close">; treePath?(real: string): string | undefined;
  };
  /** `Suggest` (`registry/suggest.ts`), for the sessions `tellPerson.may` names. Without it none is offered it. */
  /** `get_file` for an agent that hasn't got it with its own tools (`#getFileOf`): a message to it names a file by its library id
   *  (`sessions/get-file-tool.ts`). */
  getFile?: (session: { sessionId: string; bot?: string }) => CoreToolDef;
  suggest?: (sessionId: string, input: unknown) => Promise<{ text: string; isError: boolean }>;
  /** The user's OKs for agents with no admitted sandbox (sandbox/oks.ts): `FileAgentOks` in the daemon. */
  oks?: AgentOks;
  /** The plugins' skills, agent definitions and hooks per session (B-M2's registry); none until then. */
  pluginParts?: PluginPartsSource;
  /** Tells the manager the set of tools a session may see could have changed (an install, an update, a removal, an
   *  enable or disable, the user's tool setting): `refreshBridgeTools` then runs, once the changes settle. Defaults to
   *  `pluginParts.watch`. */
  watchTools?: (fn: () => void) => () => void;
  /** Moves a file to the person's trash, for a chat (`trash.ts` `toTrash` by default; a test keeps its own). */
  trash?: typeof toTrash;
  /** A computer's level (§9.1), for an agent that acts without asking; read-only when it isn't known. */
  levelOf?: (computer: string) => Level | undefined;
  codingStart?: (computer: string) => Level | undefined;
  botLevelOf?: (computer: string) => Level | undefined;
  /** Where a session's finished plan is put to the person (`bots/questions.ts`); absent: no session plans. */
  plans?: () => (Pick<BotQuestions, "askPlan" | "endPlans"> & Partial<Pick<BotQuestions, "canUseTool">>) | undefined;
  /** Opens a page the person said yes to (an agent's sign-in), where they are. */
  openPage?: (session: string, url: string) => Promise<void>;
  /** THE GROUP for the coding harnesses (`bridge/group.ts`): the door for a session recorded as attached (`routing`, the one MOSS Code
   *  and the bots have) and G4's exec tools. Given, a harness session recorded as attached is fed list_environments, attach_environment,
   *  exec_command, write_stdin, apply_patch, view_image and transfer_files beside SendMessage, ListSessions and Glossary, and
   *  `attachedElsewhere` is read from the door's own state. Without it a harness is fed what it always was. */
  group?: { routing: AgentRoutingFactory; exec?: MossExecTools };
  /** This computer's judgement of what a harness session's transfer reads or writes on this disk: the daemon's `botPathsJudge` (the bots' approval check
   *  over the agent's own context). Without it a transfer that touches this disk is refused. */
  judgeHere?: (ctx: BotSessionContext, origin: () => TurnOrigin | undefined, signal?: AbortSignal) => (op: HereJudgeOp) => Promise<void>;
  /** The computer a harness session is attached to when that is not this one (its name), or undefined: the guard shows its own tools'
   *  calls as `ran on this computer` only while this answers. */
  attachedElsewhere?: (session: string) => string | undefined;
  /** The person's stored `computers.mode`, live: a MOSS coding session made now records the mode it names (an unknown or
   *  missing value: the product's default). A session already made keeps its own. */
  shellMode?: () => string | undefined;
  /** The device the session `session` (a delegating bot's) is attached to now: a session it starts begins there. */
  attachedOf?: (session: string) => string | undefined;
  /** Tells the manager the levels changed (the computer registry's `watch`), so running sessions follow straight away
   *  (`levelsChanged`); without it they follow at their next turn. */
  watchLevels?: (fn: () => void) => () => void;
  /** Whether a plugin is of the bundled `moss` tree, by its install record (never by what its manifest says): only an agent of ours has its
   *  name in a card's title (`approvals/title-name.ts`); without it every title is the fixed one. */
  bundledPlugin?: (pluginId: string) => boolean;
  /** The pause switch (lane D's gate, `mayAct()`): while it says no, a delegated agent is held (`#hold`). */
  pause?: AgentPauseGate;
  /** Tests only: start an agent that isn't sandboxed, or is outside its tested versions, without the user's OK. */
  startUnsandboxedForTests?: boolean;
  /** Start a coding session's agent when the person opens it, before their first message (`AgentDriver.warm`). Default on. */
  warmStart?: boolean;
  /** How much of its work a coding session shows from its start, as the person set it; none: the usual. A chat is always short. */
  transcript?(): "short" | "all" | undefined;
  /** Whether the bot holds its child's root (a RequestAccess grant covering it, the conversation's or a kept one, or
   *  inside the bot's own shell write roots as drawn now at the child's level; agents/bot-child.ts): then the child's
   *  commands run in its bot-built sandbox with no card, as the bot's own.
   *  Otherwise, and without this, every command a bot's agent asks to run at ask is a card (from ask for risky actions up
   *  the reviewer reads it, as the bot's own). Asked at each command. */
  childCommandsHeld?: (child: { bot: string; parent?: string; rootPath: string; level: Level | undefined }) => boolean;
  /** Test seam: the system whose levels open it (`fence/open-level.ts`). Default: this one. */
  opensOn?: () => OpensOn;
  /** Test seam: the PATH folders a bot's agent's exec sandbox holds by name (`execSandboxOf`). Default: this machine's, read at each draw
   *  (agents/bot-child.ts `hostShellHeldFolders`). */
  pathFolders?: () => readonly string[];
  /** Whether a bot's agent's file change to `path` is a run-later place (agents/bot-child.ts `botChildRunsLater`):
   *  refused before any card, as the bot's own. Without it the run-later names alone are refused. */
  childRunsLater?: (child: { bot: string; rootPath: string; level: Level | undefined; fence: SandboxPolicy }, path: string) => boolean;
  /** An agent session started: what it reported of its models (lane MS's per-agent memory, `agents/model-list.ts`). */
  modelsReported?: (backend: AgentBackend, session: AgentSession) => void;
  /** A turn of an agent or coding session starts from `input` (what the conversation saw, as a bot's turn reports it:
   *  the addresses the user's own message gave, a turn of the user's resetting the fetch budget). */
  turnStarted?: (sessionId: string, input: TurnInput, origin: TurnOrigin | undefined) => void;
  /** The device line due before a user's message to this session (`sessions/device-line.ts`), or none. */
  deviceLine?: (sessionId: string, input: TurnInput) => string | undefined;
  log?: (line: string) => void;
}

/** The pause switch as lane K reads it (the owner's ruling: it pauses everything, background agents included). `watch`
 *  says when it may have moved; without it, a held agent looks again every second. */
export interface AgentPauseGate {
  mayAct(): boolean;
  watch?(fn: () => void): () => void;
}

/** The ACP call kinds a harness's own tools make that act on a computer. */
const OWN_TOOL_KINDS: ReadonlySet<string> = new Set(["execute", "edit", "delete", "move"]);
/** The guard's word (`AgentDriverOptions.ownCallNote`), verbatim. */
export const OWN_CALL_NOTE = "ran on this environment";

/** A bridge token this close to its expiry is renewed at the next turn. */
const TOKEN_RENEW_MARGIN_MS = 60 * 60_000;

/** The agent's own way of answering. */
const DEFAULT_STYLE = "default";

/** How many folders a session takes beside its own. */
const FOLDERS_MAX = 20;

/** What an agent takes from the person, as `session.offers` tells it. */
export interface AgentOffers { joins: boolean; compacts: boolean; plans?: true; levelNotes?: Partial<Record<Level, string>>; sideChats?: true; folders?: string[]; changesFolder?: true; style?: { now: string; list: { name: string; description: string }[] }; manyAgents?: { on: boolean; atOnce: number; helpers?: true }; compactAt?: { size: number | null; auto: CompactPlace; sizes: CompactPlace[] }; commands: { name: string; description: string; hint?: string; kind: "command" | "skill" }[] }

/** How often a held agent looks at the switch when the gate can't say it moved. */
const PAUSE_POLL_MS = 1_000;

/** Lane K's side of lane D's hooks, in #176's shapes: `BotToolsDeps.agents`, `SessionsMethodsDeps.setAgentModel` and
 *  `BotServiceOptions.reattach`. */
export interface AgentSessionHooks {
  agents: { list(): SessionView[]; waitingForBackend?(id: string): string | undefined; missingProgram?(id: string): Promise<string | undefined>; placedOff?(id: string): Promise<string | undefined>; resumable?(id: string): boolean };
  /** `noEffort`: the agent has no efforts for that model, so none is kept. */
  setAgentModel(id: string, model: string, effort?: string): Promise<{ noEffort: true } | void>;
  setAgentOption(id: string, option: string, value: string): Promise<void>;
  /** What its agent takes: for `session.offers`. */
  agentOffers(id: string): Promise<AgentOffers>;
  /** `session.addFolder` and `session.removeFolder`. */
  setAgentFolder(id: string, folder: string, on: boolean): Promise<void>;
  /** `session.changeFolder`. */
  changeAgentFolder(id: string, folder: string): Promise<void>;
  /** `session.setStyle`. */
  setAgentStyle(id: string, style: string): Promise<void>;
  /** `session.setManyAgents`. */
  setAgentMany?(id: string, on: boolean): Promise<void>;
  /** `session.setCompactAt`. */
  setAgentCompactAt(id: string, size: number | null): Promise<void>;
  /** `session.setLevel`: the session's own approval level; says when it applies. */
  setAgentLevel?(id: string, level: Level | null, planning?: { then?: Level }): Promise<"now" | "at-turn-end">;
  /** The person started a plan no turn waits on (`session.answer`). */
  startAgentPlan?(id: string): Promise<void>;
  pluginsSwitched?(id: string): Promise<void>;
  /** The level a coding session follows with none of its own: its environment's. */
  followedLevel?(id: string): Level | undefined;
  reattach(views: SessionView[]): void | Promise<void>;
}

/** Who asks for an agent: a bot from one of its sessions, or the user (a coding session, `moss code`). */
export type AgentCaller =
  /** `there`: its main session runs on another of the person's environments, and is this project's. */
  | { kind: "project"; session: string; there?: { id: string; name: string } }
  | { kind: "bot"; bot: string; session: string; origin: TurnOrigin; level?: Level }
  | { kind: "user"; device: string; sentAt?: number; clientMessageId: string }
  /** A run of the person's own coding routine (`code-routines/`): the folder is the one the person chose. */
  | { kind: "routine"; routine: string; name: string };

/** The session whose agent starts one (`Sessions`), and the level it works at: the new one is never above it. */
export interface StartedFor { session: string; atMost: Level }

/** Whether a bot's new agent came up. `theirs`: it didn't by the person's own act (stopped, a download they declined). */
export type AgentCameUp = { up: true } | { up: false; why: string; theirs: boolean };
export interface StartedAgent { sessionId: string; transcript: string; /** A bot's start only. */ up?: Promise<AgentCameUp> }

export interface AgentRequest {
  /** Started from another environment, in a turn that goes back to its bot alone, or to a message from outside (`BeginAgent`). */
  unasked?: true; outside?: true;
  caller: AgentCaller;
  /** A coding routine's run: the level it never works above (`CodeRoutineView.level`). */
  atMost?: Level;
  projectName?: string;
  /** What the person says about that project, and its icon. */
  project?: ProjectDetails & { icon?: string };
  backend: string;
  /** The task: the agent's first prompt. A coding session may start without one. */
  prompt: string;
  /** The person accepted the whole task in a Sessions proposal. */
  proposed?: true;
  /** A short title for the tab and `ListAgents`. */
  title?: string;
  model?: string;
  effort?: string;
  /** The computer to run on; this one by default. */
  computer?: string;
  /** The root folder, as a folder-tree path (`home/<Computer>/…`); a chat's is made at its start. */
  root: string;
  /** A chat (`agents/chat.ts`), by `startChat` alone. */
  chat?: true;
  /** A private one (`SessionView.private`). */
  private?: true;
  /** The plugin agent definition it starts from, as the core read it from the registry (never the bot's words): its
   *  start record and its session row name it (`SessionView.definition`, `<plugin>:<id>`). */
  definition?: { pluginId: string; id: string };
  /** The tools that definition holds its agent to (held-tools.ts). */
  held?: HeldTools;
  /** Another session's agent starts it, by the person's own call: it counts as that one's (`startedBy`). */
  by?: StartedFor;
  /** A person started a coding session from a desktop or phone that draws OpenUI Lang.
   *  Bot agents and terminal starts omit this section. */
  visual?: boolean;
  /** Its id, from the start's own (started-id.ts): a session here that has it is the one this start made before. */
  id?: string;
  /** The session whose whole conversation it begins with (begins-knowing.ts), and whether its folder is a worktree made for it. */
  copyOf?: string;
  inWorktree?: true;
}

/** What one adapter ask came to: `stop` set, the start ends there with that line (a combined card's no). */
interface AdapterAsk {
  stop?: string;
}

interface ListedSession extends OutsideSession { backend: string; pluginId: string; root: string; at: number }
type ListingStart = Pick<Entry, "backend" | "root" | "computer" | "sandboxHeld"> & { bot?: never; id?: never; driver?: never };

/** What a session's context is counted by, of one that runs or was stopped. */
type AtRest = Pick<Entry, "id" | "backend" | "daemon" | "bot" | "model" | "said" | "peer">;

/** The turn a session is in: who started it, and with what. */
export interface SessionTurn { origin(): TurnOrigin; started?: TurnInput }

interface Entry extends ReadState, Waits {
  pictureTask?: "user" | "bot" | "session" | "routine";
  /** Aborted once nobody waits for the start that runs (`AgentDriverOptions.start`). */
  startOver?: AbortSignal;
  /** What started its turn. */
  began?: TurnInput;
  /** The running turn is the person's own from a window of MOSS Code, and nothing else joined it (`mcp-apps/window-words.ts`). */
  inWindow?: boolean;
  /** What fills its context, as its agent last said it. */
  said?: SessionContextFill;
  importHistory?: OutsideHistory;
  /** Routing and level during the first load, before the tab is published. */
  opening?: SessionSpec;
  background?: AgentBackground;
  id: string;
  /** Its memory folder in the MOSS home (`#memoryOf`), from its start on. */
  memory?: string;
  /** It is a chat (`agents/chat.ts`): it sees its own folder alone, and those the person adds. */
  chat?: true;
  /** The added folders of a chat in which the person said yes to deleting for good. */
  deletesIn?: Set<string>;
  /** Admitted with a sandbox MOSS counts on, at a tested version (`#admit`): its commands are held by that sandbox
   *  (no unsandboxed command, its writes to the agent's root), so at ask for risky actions one runs without asking (R5). */
  sandboxHeld?: boolean;
  backend: AgentBackend;
  /** The on-demand tools this session has loaded through the bridge's Glossary (their bridge names; `exposure: "list"`). */
  loaded?: Set<string>;
  /** The plugin texts this session has had (`plugin-texts.ts`). */
  told?: Set<string>;
  /** Its title (the bot's description, or its definition's name): how its cards name it. */
  title?: string;
  bot?: string;
  parent?: string;
  /** How its agent was given the question to the person at its last start (`AgentStartSpec.personQuestions`). */
  personQuestions?: AcpStartSpec["personQuestions"];
  computer: string;
  root: string;
  rootPath: string;
  model?: string;
  effort?: string;
  level?: Level;
  transcript: AgentTranscript;
  driver: AgentDriver;
  token: string;
  serverName: string;
  bridgeTools: string[];
  /** What its plugin tools' calls show in the conversation (their titles, their results' displays). */
  shows: AgentToolDisplays;
  /** What the agent holds of the bridge's tools (`toolsSignature`): the list it started with, or was last told of. */
  toolsSig?: string;
  /** Tool labels by full name, for saying what changed. The agent's actual names stay in bridgeTools. */
  toolNames?: Map<string, string>;
  /** The session's live bridge connection (stdio bridge only), where `bridge.toolsChanged` goes. */
  bridgeLink?: { connId: number; notify(method: string, params: unknown): void };
  /** The list changed and this agent takes it only by being opened again before its next turn. */
  toolsRestart?: boolean;
  /** This turn already waited for the plugins while opening its agent. */
  settledFor?: AbortSignal;
  /** The list changed and this agent takes it at its next session only: the names it had when the person was last told. */
  toolsUntold?: Map<string, string> | undefined;
  /** The agent has produced something in this session (text, a thought, a tool call, usage): its history exists, so a new
   *  process can resume it. Before that there is nothing to resume, and a `session/resume` of it dies before init. */
  heard?: boolean;
  /** What the person is told at the next turn of the agent's memory: it goes on without its own, or has it back (`#owe`). */
  tell?: string | undefined;
  effortCleared?: true;
  /** The file of the project's rules already said to be unfinished (`finishCutRulesFirst`). */
  saidRules?: string;
  pendingRules?: string;
  /** For an agent run for another computer: what of the conversation that one keeps the agent is to be given before its next prompt. */
  owed?: { after?: string } | undefined;
  /** The older saved session it goes back to, as the computer that keeps the session says. */
  back?: string;
  /** Its saved session couldn't be opened in this turn, and in the one before it: the person was told then. */
  notOpened?: boolean;
  toldNotOpened?: boolean;
  unwatch?: () => void;
  /** The bot's copy (`agent.json`) and the daemon's own (records.ts). */
  record: AgentRecordFile;
  parts?: PluginParts;
  daemon: DaemonAgentRecord;
  session?: AgentSession;
  /** The level last held against the running session (at its turn, or at a change): `levelsChanged` acts only when
   *  the level really moved from it (#292 check 2: the registry's watch fires on every computer change). */
  appliedLevel?: Level;
  /** An agent run here for another computer: the approval level the person chose for it (`session.setLevel`), which that computer's
   *  view of the session holds; a session this computer keeps reads its own view. */
  chosen?: Level;
  /** What waits to be said to the agent with its next message: why something was refused, where it takes nothing mid-turn (`#tellAgent`). */
  untold?: string[];
  /** Said to it in this turn already. */
  toldNow?: Set<string>;
  /** What was said of those beside each message (`#newsFor`). */
  news?: WeakMap<TurnInput, readonly string[]>;
  /** It was told that the person is there now. */
  toldHere?: true;
  /** What its running process was started by for its level (`#startKey`). */
  startedAt?: string;
  /** A raise of the chosen level waits for the running turn's end: the level in force until then. */
  heldBack?: Level;
  /** Holds waiting for the pause switch. */
  held: number;
  /** Aborted when the session ends or the daemon closes: a held call never runs after that. */
  gone: AbortController;
  resumedAt?: number;
  /** An agent this computer runs for another computer's bot (remote.ts): that computer's device. It keeps the session,
   *  so this one opens none in its host and writes no transcript of its own. */
  peer?: { device: string };
}

/** An agent this computer runs for another computer (B's side of remote.ts). */
export interface PeerHostedAgent {
  id: string;
  driver: AgentDriver;
  peer: { device: string };
  /** The bot it works for, as the computer that opened it named it at `agent.open`. */
  bot?: string;
}

/** An agent this computer's bot placed on another computer (A's side of remote.ts): its session is in this host. */
/** Whether an agent has read all that was sent to its session (`#withUnread`); not known until the session's record was looked through once. */
interface ReadState { allRead?: boolean }
/** An agent's permission requests that wait for the person, and whether its bot was told that it waits. */
interface Waits { waits?: number; waitTold?: true }

export interface RemoteAgentEntry extends ReadState, Waits {
  id: string;
  computer: string;
  device: string;
  backend: string;
  root: string;
  bot?: string;
  parent?: string;
  level?: Level;
  model?: string;
  effort?: string;
  transcript: AgentTranscript;
  record: AgentRecordFile;
  daemon: DaemonAgentRecord;
  driver: SessionDriver & {
    open(): Promise<void>;
    detach(): void;
    offers(): Promise<AgentOffers>;
    /** Answers all the folders it has now. */
    setFolder(folder: string, on: boolean): Promise<string[]>;
    setStyle(style: string): Promise<void>;
    setManyAgents(on: boolean): Promise<void>;
    setCompactAt(at: number | null): Promise<void>;
  };
  promptOf(input: TurnInput): Promise<{ text: string; images?: PromptPicture[] }>;
  /** The agent's own session id, once it started there. */
  started(agentSessionId: string, noEffort?: boolean): void;
  /** Whether the agent has said anything on the saved session the record names. */
  heard(): boolean | undefined;
  /** The older saved session it should go back to (`placeTaken`). */
  back(): string | undefined;
  /** The plugin whose backend runs it there, as that computer said at its first open. */
  pinned(pluginId: string): void;
  /** The session ended: its records go. */
  gone(): void;
}

/** What an agent holds of the bridge: its tools (name, words, input, loading) and the instructions, as one string. Two
 *  views with the same signature are the same list to the agent; the order of the tools is not part of it. */
export function toolsSignature(v: { tools: readonly BridgeToolDef[]; instructions: string }): string {
  const tools = [...v.tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map((t) => [t.name, t.description, t.inputSchema, t.preload === true]);
  return JSON.stringify([tools, v.instructions]);
}

/** How long the plugins' changes settle before the running sessions' parts are placed again. */
const PARTS_SETTLE_MS = 250;
/** How long sessions are given their agents again before the engine does something else. */
const REATTACH_SLICE_MS = 40;
/** How often a session whose backend or root wasn't there at the reattach is tried again. */
export const REATTACH_RETRY_MS = 60_000;
/** How long a send waits to learn whether an idle agent's program is installed. */
export const MISSING_PROGRAM_CHECK_MS = 3_000;
/** How long a turn waits at its start for a plugin server just installed or enabled to list its tools (the bots' wait, `MCP_FIRST_LISTING_WAIT_MS`). */
const MCP_SETTLE_WAIT_MS = 5_000;

/** A start made before the first message (`AgentDriver.warm`) that would have to ask the person something ends here: the
 *  card is raised only when they write (`conflict`, so a turn that joined this start tries again on its own). */
const warmNeedsCard = (e: { backend: { id: string } }): ContractError => new ContractError("conflict", `${e.backend.id} isn't started before the first message: its start needs the person's OK`);

/** The bridge's server name starts with this; a random suffix follows, new for each session. */
export const BRIDGE_SERVER_PREFIX = "moss_";
const MAX_CARD_CODE = 60_000;

export class AgentManager {
  readonly #o: AgentManagerOptions;
  /** The files of the person's own sessions before each of their messages; none without a user's home. */
  readonly points: FolderPoints | undefined;
  readonly #entries = new Map<string, Entry>();
  /** What each backend's last running session said it takes, for one that hasn't run yet. */
  readonly #offered = new Map<string, Pick<AgentOffers, "joins" | "commands">>();
  /** Whether a backend's agent had a plan mode, as the last one that ran said. */
  readonly #planners = new Map<string, boolean>();
  /** The group each attached harness session is fed (`bridge/group.ts`), made when its tools are first listed. */
  readonly #groups = new Map<string, HarnessGroup>();
  /** Agents this computer's bots placed on other computers. */
  readonly #remote = new Map<string, RemoteAgentEntry>();
  readonly #oks: AgentOks;
  /** One card and one fetch per adapter package and version, however many sessions start while it is open. */
  readonly #adapterFlights = new Map<string, Promise<AdapterAsk>>();
  /** The one door behind `SendMessage` and `ListSessions` for every session (messenger.ts): the protocol's `reachRefusal` decides. */
  readonly #messenger: EngineSessionMessenger;
  #peers: AgentPeers | undefined;
  #offPeerPause: (() => void) | undefined;

  readonly #unpause: (() => void) | undefined;
  readonly #unwatchLevels: (() => void) | undefined;
  readonly #unwatchParts: (() => void) | undefined;
  #partsTimer: ReturnType<typeof setTimeout> | undefined;
  #refreshing: Promise<void> = Promise.resolve();

  constructor(opts: AgentManagerOptions) {
    this.#o = opts;
    this.points = opts.userHome === undefined ? undefined : new FolderPoints({ home: opts.home, userHome: opts.userHome, now: () => opts.clock.now(), wentBack: (id) => this.#wentBack(id), ...(opts.log ? { log: opts.log } : {}) });
    this.#oks = opts.oks ?? new MemoryAgentOks();
    this.#messenger = new EngineSessionMessenger({
      sessions: () => opts.host.list(),
      deliver: (to, input) => opts.host.deliver(to, input),
      botsThatWrote: (session) => opts.host.botsThatWrote(session),
      endedWhy: (session) => (opts.host as { endedWhy?(id: string): string | undefined }).endedWhy?.(session),
      drivenFrom: (session) => (opts.host as { drivenFrom?(id: string): string | undefined }).drivenFrom?.(session),
      waitingForBackend: (session) => this.waitingForBackend(session),
      missingProgram: (session) => this.missingProgram(session),
      placedOff: (session) => this.placedOff(session),
      resumable: (session) => this.canResume(session),
      notices: () => opts.sessionWatches?.(),
      reportsTo: (session, by, disposition) => (opts.host as Partial<Pick<DurableSessionHost, "reportsTo">>).reportsTo?.(session, by, disposition) ?? false,
      runsElsewhere: (session) => (opts.host as { runsElsewhere?(id: string): boolean }).runsElsewhere?.(session) === true,
      // The session graph hears a delivery through the host (lane CG's `session_link`); nothing to tell it here.
    });
    // The ruling (K-M2 review 4): the moment the switch says paused, a busy agent that acts without asking is cancelled,
    // since MOSS can't hold what it isn't asked about. Without `watch`, it is cancelled at its next tool call.
    this.#unpause = opts.pause?.watch?.(() => {
      if (opts.pause!.mayAct()) return;
      for (const e of this.#entries.values()) this.#cancelForPause(e);
    });
    this.#unwatchLevels = opts.watchLevels?.(() => this.levelsChanged());
    // A message to an agent stopped by the person or a bot starts its next turn on its saved session (the host asks here to reopen it).
    // An agent placed on another computer opens there again first (its refusal, or that computer being off, is the sender's answer).
    (opts.host as unknown as { setResumer?(fn: (view: SessionView) => Promise<boolean>): void }).setResumer?.(async (view) => (view.computer !== opts.computer ? this.#resumeRemote(view) : this.reattach(view, true)));
    (opts.host as unknown as { setStoppedBefore?(fn: (view: SessionView) => "missing" | "malformed" | undefined): void }).setStoppedBefore?.((view) => this.savedRecordFault(view));
    // A plugin turned on, off, removed or updated: the running sessions' placed skills and agent definitions follow,
    // once the changes settle (a tree's OK switches several plugins at once).
    // The tools each running session may see follow the same changes (`refreshBridgeTools`), in the same settle: one
    // install is one notification.
    this.#unwatchParts = (opts.watchTools ?? opts.pluginParts?.watch)?.(() => {
      // Trailing: each change waits for the ones right behind it (an install is several), so it is one refresh.
      if (this.#partsTimer !== undefined) clearTimeout(this.#partsTimer);
      this.#partsTimer = setTimeout(() => {
        this.#partsTimer = undefined;
        void this.placePartsAgain();
        this.backendsChanged();
        void this.refreshBridgeTools().catch((err) => this.#o.log?.(`[agents] bridge tools weren't refreshed: ${err instanceof Error ? err.message : String(err)}`));
      }, PARTS_SETTLE_MS);
    });
  }

  /** A session's runtime compacted its conversation: a plugin's text comes again with the next use of its tools. */
  compacted(id: string): void {
    this.#entries.get(id)?.told?.clear();
  }

  /** What a page of a coding session's tool is judged as, whether its agent runs now or not (`agentPageAgain`). */
  pageFacts(id: string): AgentSessionFacts | undefined {
    const e = this.#entries.get(id);
    if (e !== undefined) return e.peer === undefined && e.bot === undefined ? this.#facts(e) : undefined;
    const v = this.#o.host.get(id), r = v?.kind === "coding" ? readAgentRecord(this.#o.home, id) : undefined;
    if (r === undefined || r.bot !== undefined || r.computer !== this.#o.computer) return undefined;
    const off = this.#o.host.pluginsOff?.(id) ?? [];
    return { id, kind: "coding", backend: r.backend, computer: r.computer, root: this.#hostPathOf(r.root), ...(off.length === 0 ? {} : { off }), ...(r.held === undefined ? {} : { held: r.held }) };
  }

  /** What decides which plugins reach the session, and where its calls are judged. */
  #facts(e: Entry): AgentSessionFacts {
    const off = this.#o.host.pluginsOff?.(e.id) ?? [], model = this.#modelOf(e);
    return {
      ...(e.backend.id === MOSS_CODE_ID ? { descriptionLevel: this.#levelOf(e) } : {}),
      ...(model === undefined ? {} : { model }),
      ...(off.length === 0 ? {} : { off }), ...(e.daemon.held === undefined ? {} : { held: e.daemon.held }),
      id: e.id, kind: e.bot === undefined ? "coding" : "agent", backend: e.backend.id, ...(e.bot === undefined ? {} : { bot: e.bot }), computer: e.computer, root: e.rootPath,
      exposure: exposureOf(e.backend.quirks), loaded: e.loaded ?? new Set<string>(), told: (e.told ??= new Set<string>()), onDemand: this.#onDemand(e),
      ...(e.personQuestions === "on-demand" ? { runtimeTools: [ASK_PERSON] } : {}),
    };
  }

  /** The person turned a plugin on or off for a session: its tools and skills follow as after any change of the plugins. */
  async pluginsSwitched(): Promise<void> {
    await this.placePartsAgain();
    await this.refreshBridgeTools();
  }

  /** The plugins' parts as this session's agent is given them: no hook, and each agent definition with what its list means on the session's bridge. */
  #partsFor(e: Entry, parts: PluginParts): PluginParts {
    return { ...parts, hooks: [], agents: e.backend.id === MOSS_CODE_ID ? parts.agents : parts.agents.map((a) => ({ ...a, markdown: forClaudeCode(a.markdown, e.serverName) })) };
  }

  /** The plugins' skills and agent definitions for each running session, read again and placed again where its backend
   *  reads its own (Claude Code's session plugin folder): a plugin turned off or removed leaves none behind. A command
   *  hook is never placed (#startAgent). */
  async placePartsAgain(): Promise<void> {
    const source = this.#o.pluginParts;
    if (source === undefined) return;
    for (const e of [...this.#entries.values()]) {
      if (e.peer || e.session === undefined || e.gone.signal.aborted) continue;
      const parts = await source.parts(e.id, this.#facts(e)).catch(() => undefined);
      if (parts === undefined || e.gone.signal.aborted) continue;
      // MOSS's own agent has them as helpers from its start: other ones, and it is opened again before its next turn.
      if (e.backend.id === MOSS_CODE_ID && e.bot === undefined && JSON.stringify(parts.agents) !== JSON.stringify(e.parts?.agents ?? [])) e.toolsRestart = true;
      e.parts = this.#partsFor(e, parts);
      try {
        (e.backend as { placeAgain?: (sessionId: string, parts: PluginParts, dir: string) => void }).placeAgain?.(e.id, e.parts, this.setupDir(e.id));
      } catch (err) {
        this.#o.log?.(`[agents] ${e.id}: the plugins' parts weren't placed again (${err instanceof Error ? err.message : String(err)})`);
      }
    }
  }

  /** Agents on other computers (remote.ts), once the daemon has a link: this computer places agents there and runs the
   *  ones they place here. */
  attachPeers(peers: AgentPeers): void {
    this.#peers = peers;
    this.#offPeerPause?.();
    // A computer whose agents run here paused its bots: a busy one that acts without asking is cancelled, as for ours.
    this.#offPeerPause = peers.watchPeerPause((device) => {
      if (!peers.peerPaused(device)) return;
      for (const e of this.#entries.values()) if (e.peer?.device === device) this.#cancelForPause(e);
    });
  }

  /** The pause an agent answers to: this computer's switch, and for an agent run for another computer, that
   *  computer's too (the controller's ruling: either one paused holds it; a dropped link counts as paused). */
  #gateFor(e: Entry): AgentPauseGate | undefined {
    const own = this.#o.pause;
    const peers = this.#peers;
    if (!e.peer || !peers) return own;
    // The opener is read at each look, not once: a takeover moves the agent to another device, and the gate handed to
    // a running in-process session (`spec.pause`) must follow it.
    return {
      mayAct: () => (own ? own.mayAct() : true) && !(e.peer !== undefined && peers.peerPaused(e.peer.device)),
      watch: (fn) => {
        const a = own?.watch?.(fn);
        const b = peers.watchPeerPause((d) => { if (d === e.peer?.device) fn(); });
        return () => { a?.(); b(); };
      },
    };
  }

  #cancelForPause(e: Entry, toolCallId?: string): void {
    if (!e.backend.quirks.marks.includes("unasked-actions") || !e.session || !e.driver.busy()) return;
    e.transcript.call({ ts: this.#o.clock.now(), type: "paused", cancelled: true, ...(toolCallId ? { toolCallId } : {}) });
    void e.session.cancel();
  }

  /** A session's sandbox setup folder, inside the fenced run folder. */
  setupDir(sessionId: string): string {
    return join(this.#o.home, "run", "agents", sessionId);
  }

  /** The name of a session's bridge server: the host's own when it fixes one, else the name the session already has (its
   *  record: the agent's history holds the tools it was offered under it, so a session reattached after a restart must go
   *  on under it), else a new random one, so no MCP server of the user's own can share it (review 14). */
  #serverNameFor(daemon?: Pick<DaemonAgentRecord, "bridge">): string {
    return this.#o.bridge.serverName ?? daemon?.bridge ?? `${BRIDGE_SERVER_PREFIX}${randomBytes(8).toString("hex")}`;
  }

  /** A root's real path: a folder in this computer's home that holds none of MOSS's own folders, resolved ONCE here
   *  (every link followed) and used everywhere after: the backend's working folder, the folders its sandbox's denies are
   *  drawn under, the bot's root checks and whether the bot holds it (the review's blocker on cb5bac9a6: the tree's
   *  join is lexical, and a link inside a granted folder would otherwise stand for a folder outside it). A root whose
   *  real path can't be read isn't started. `bot`: the bot the agent works for, whose own work folder it may be given. */
  #rootPath(root: string, bot?: string): string {
    const asked = this.#rootAsAsked(root);
    const real = realOf(() => realpathSync.native(asked));
    if (real !== undefined && this.#ownRoot(real, bot) !== undefined) return real;
    return this.#outsideHome(root, asked, real, bot);
  }

  /** Async version of `#rootPath` for `start()`, avoiding synchronous `realpathSync` on the main loop. */
  async #rootPathAsync(root: string, bot?: string): Promise<string> {
    const asked = this.#rootAsAsked(root);
    const real = await realpath(asked).catch(() => undefined);
    if (real !== undefined && this.#ownRoot(real, bot) !== undefined) return real;
    return this.#outsideHome(root, asked, real, bot);
  }

  /** `real` when it is the bot's own work folder or a folder in it (`work-folder.ts`), the one part of the MOSS home an agent of
   *  that bot may have as its root; else undefined. */
  #ownRoot(real: string, bot: string | undefined): string | undefined {
    if (bot === undefined) return undefined;
    const home = realOf(() => realpathSync.native(this.#o.home));
    return home !== undefined && inWorkFolder(real, home, bot, hostOsOf()) ? real : undefined;
  }

  /** A bot is told what it can do instead; the person's own session, or a look at one from another environment, only what is wrong. */
  #outsideHome(root: string, asked: string, real: string | undefined, bot: string | undefined): string {
    for (const path of new Set([asked, real ?? asked])) {
      const verdict = this.#o.fence.checkAgentRoot(path);
      if (!verdict.allowed) throw new ContractError("fenced", `an agent's root may not hold MOSS's own folders (${verdict.reason})${bot === undefined ? "" : "; leave root out for a bot's own work folder, or name another folder"}`, { path: verdict.path });
    }
    if (real === undefined && bot === undefined) throw new ContractError("not_found", `the agent's root folder ${root.slice(0, 200)} isn't there`);
    if (real === undefined) throw new ContractError("not_found", `there is no folder ${root.slice(0, 200)}. Leave root out for your own work folder on ${this.#o.computer}, or name one that exists as home/${this.#o.computer}/<its path under the home folder>`);
    return real;
  }

  /** Refuses a root a bot (or a project's main agent) named that no agent of its may have (`botRootRefusal`): the folder as named
   *  against the home as written, and where it really is against the home as it really is. */
  async #checkNamedRoot(root: string, rootPath: string, caller: "bot" | "project" | "session", bot: string | undefined): Promise<void> {
    if (this.#ownRoot(rootPath, bot) !== undefined) return;
    const why = await botRootRefusalOnDiskAsync(this.#rootAsAsked(root), this.#o.userHome, hostOsOf());
    if (why !== undefined) throw new ContractError("refused", `${caller === "bot" ? "an agent a bot starts" : caller === "session" ? "a session an agent starts" : "a project member"} works in a folder of your own inside your home; ${root.slice(0, 200)} ${why}`);
  }

  /** What an agent may reach, from this computer's fence: the MOSS home (but its root, when that is its bot's own work folder),
   *  the user's secret places and the person's read rules denied; a bot's agent's commands write no more than its bot's. */
  /** `open`: at its level nothing is held to this (`fence/open-level.ts`). */
  #fenceOf(e: { bot?: string; chat?: true; rootPath: string }, open = false): SandboxPolicy {
    const base = agentPolicyOf(this.#o.fence.policy());
    return withPersonLiterals(withSecretsDenied(withHomeDenied(e.chat === true ? chatPolicy(base, e.rootPath) : e.bot === undefined ? base : botChildPolicy(base, e.rootPath, this.#o.userHome, open), this.#o.home, this.#ownRoot(e.rootPath, e.bot)), this.#o.userHome, hostOsOf()), this.#o.readRules);
  }

  async #chatPlaces(e: Entry): Promise<ChatPlaces> {
    const userHome = await realpath(this.#o.userHome ?? homedir());
    // A side chat reads the folder of the chat it stands beside, and what it is sent itself.
    const sent = await realpath(chatFolderOf(this.#o.home, e.id)).catch(() => undefined);
    const added = this.#foldersOf(e);
    return {
      folder: e.rootPath, userHome, programs: await programPlaces(userHome), ...(sent === undefined || sent === e.rootPath ? {} : { sent }), ...(added.length === 0 ? {} : { added }),
      remove: (paths, forGood) => this.#chatDelete(e, paths, forGood),
    };
  }

  /** A chat's `delete_file` (`agents/chat.ts`). */
  async #chatDelete(e: Entry, paths: readonly string[], forGood: boolean): Promise<{ text: string; isError: boolean }> {
    if (this.#levelOf(e) === "read-only") return { text: "Nothing was removed: this chat is set to read-only.", isError: true };
    const fence = this.#fenceOf(e);
    return chatDeletes(paths, forGood, {
      folder: e.rootPath, added: this.#foldersOf(e),
      trash: (path) => (this.#o.trash ?? toTrash)(path, hostOsOf()),
      refused: (path) => (["Read", "Edit"].some((tool_name) => fileToolRefusal({ tool_name, tool_input: { file_path: path } }, fence, e.rootPath) !== undefined) ? "it is a place agents may not change" : undefined),
      forGood: async (folder, of) => {
        if (e.deletesIn?.has(folder)) return true;
        const answer = await this.#permission(e, {
          toolCallId: `delete-${randomUUID()}`, toolKind: "delete", title: "Delete for good", paths: of,
          options: [{ optionId: "yes", name: "Delete", kind: "allow_once" }, { optionId: "no", name: "Keep", kind: "reject_once" }],
        });
        if (answer.outcome !== "selected" || answer.optionId !== "yes") return false;
        // The yes counts for this folder until the chat ends.
        (e.deletesIn ??= new Set()).add(folder);
        return true;
      },
    });
  }

  /** Whether nothing keeps a file closed to this session, as written and as it really is: the person's read rules, their secret places and
   *  what its fence denies. Rules that can't be read keep every file closed. */
  #mayRead(e: { bot?: string; rootPath: string }, file: string): boolean {
    try {
      const rules = this.#o.readRules?.();
      if (rules?.unreadable !== undefined || rules?.held.some((r) => r.rule === "Read")) return false;
      const userHome = this.#o.userHome ?? homedir();
      const fence = this.#fenceOf(e);
      return [...new Set([file, realPathOf(file, e.rootPath)])].every((p) =>
        personReadDenied(p, rules, { userHome }) === undefined && secretPlaceOf(p, { userHome, os: hostOsOf(), cwd: e.rootPath }) === undefined
        && fileToolRefusal({ tool_name: "Read", tool_input: { file_path: p } }, fence, e.rootPath) === undefined);
    } catch {
      return false;
    }
  }

  /** The memory folder of a session of MOSS's coding agent the person opened, made when it isn't there; undefined for any other session
   *  (a bot's agent is held as before), while memory is off, and when it can't be made (the session starts without one). */
  async #memoryOf(e: Entry): Promise<string | undefined> {
    if (e.bot !== undefined || e.chat === true || e.backend.id !== MOSS_CODE_ID || this.#o.memoryFolder === undefined) return undefined;
    try {
      await projectRootsOffLoop(e.rootPath);
      const folder = this.#o.memoryFolder(e.rootPath);
      if (folder === undefined) return undefined;
      if (reachesInside(folder, this.#o.home)) ownedFolderChain(this.#o.home, folder);
      else await mkdir(folder, { recursive: true, mode: 0o700 });
      return await realpath(folder);
    } catch (err) {
      if (err instanceof ProjectKeysRefusal) throw err; // The start would only wait for the same again.
      this.#o.log?.(`[agents] ${e.id}: no memory folder: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  }

  /** Everything this environment knows of a bot's start before it is asked for (`start-check.ts`): the agent is here and
   *  installed, and its folder is one it may work in, the bot's own work folder when none is named. Starts nothing. */
  async #lookHere(q: StartLook): Promise<StartPlace> {
    const here = this.#o.computer;
    const backend = this.#backend(q.backend);
    if (backend === undefined) throw new ContractError("not_installed", `${here} has no agent ${q.backend}; use one of ${this.#o.backends().map((b) => b.id).join(", ") || "another environment's"}`);
    if (backend.quirks.placement !== "local") throw new ContractError("refused", `${q.backend} runs in its vendor's cloud, which MOSS doesn't start yet; use another agent`);
    const d = await backend.detect({ background: true }).catch(() => undefined);
    // An adapter MOSS provides is fetched at the start, behind its own card.
    if (d !== undefined && !d.installed && !isAdapterBackend(backend)) throw new ContractError("not_installed", `${q.backend} isn't installed on ${here}; use another agent, or ask the person to install it there`);
    if (d?.installed === true && !d.identityOk) throw new ContractError("refused", d.reason ?? `${q.backend}'s program on ${here} isn't its publisher's; use another agent`);
    const userHome = this.#o.userHome ?? homedir();
    const work = workFolderOf(this.#o.home, q.bot);
    const workTree = homeTreePath({ userHome, computer: here, dir: work });
    let root = q.root ?? workTree;
    if (root === undefined) throw new ContractError("not_found", `your work folder on ${here} isn't inside its home folder; name one in root, as home/${here}/<its path under the home folder>`);
    if (q.root !== undefined && !(await this.#isFolder(root))) root = treeRootOf(root, { computer: here, userHome });
    // The bot's own work folder is there from its first use on.
    if (root === workTree) ownedFolderChain(this.#o.home, work);
    const rootPath = await this.#rootPathAsync(root, q.bot);
    await this.#checkNamedRoot(root, rootPath, "bot", q.bot);
    if (!(await stat(rootPath)).isDirectory()) throw new ContractError("invalid", `${root.slice(0, 200)} is a file; name the folder it is in`);
    return { computer: here, root, ...(this.#ownRoot(rootPath, q.bot) !== undefined && rootPath === realOf(() => realpathSync.native(work)) ? { own: true as const } : {}) };
  }

  async #isFolder(root: string): Promise<boolean> {
    try { return (await stat(this.#rootAsAsked(root))).isDirectory(); } catch { return false; }
  }

  /** The environment a bot's start means and the folder it gets there, checked where it will run (`#lookHere`, over the link for
   *  another environment). Throws with what the bot can do instead. */
  async lookAtStart(q: StartLook & { computer?: string }): Promise<StartPlace> {
    const named = /^home\/([^/]+)(?:\/|$)/.exec(q.root?.trim() ?? "")?.[1];
    const computer = this.#environment(q.computer) ?? this.#environment(named) ?? this.#o.computer;
    if (named !== undefined && this.#environment(named) !== computer) throw new ContractError("invalid", `the folder ${q.root!.slice(0, 200)} is on ${named}, not on ${computer}; leave environment_id out, or name a folder of ${computer}`);
    const { computer: _computer, ...given } = q;
    // (A folder may name its environment by its id.)
    const look = named === undefined ? given : { ...given, root: `home/${computer}${q.root!.trim().slice(5 + named.length)}` };
    if (computer === this.#o.computer) return this.#lookHere(look);
    const peers = this.#peers;
    if (peers === undefined) throw new ContractError("refused", `${this.#o.computer} has no link to ${computer}; start the agent on ${this.#o.computer}`);
    const place = await peers.lookAtStart(computer, look);
    if (place !== undefined) return place;
    // An environment on an earlier version can't be asked: what is known here is checked, and its own start checks the rest.
    if (q.root === undefined) throw new ContractError("invalid", `${computer} runs an earlier version of MOSS; name a folder of it in root, as home/${computer}/<its path under the home folder>`);
    return { computer, root: look.root! };
  }

  /** The name of an environment given by its id or name. */
  #environment(given: string | undefined): string | undefined {
    if (given === undefined) return undefined;
    const at = (this.#o.environments ?? PLAIN_ENVIRONMENTS).nameOf(given);
    if ("refused" in at) throw new ContractError("invalid", at.refused);
    return at.name;
  }

  /** `agent.look` from another environment: `lookAtStart` for a bot of its, here. */
  lookForPeer(q: StartLook): Promise<StartPlace> {
    return this.#lookHere(q);
  }

  /** What an agent offers to start with on `computer` (this one, or another over the link); undefined: it can't be told. */
  async startOptions(backend: string, on?: string): Promise<AgentBackendOptions | undefined> {
    const computer = this.#environment(on) ?? this.#o.computer;
    if (computer === this.#o.computer) return this.#o.startOptions?.(backend);
    if (this.#peers === undefined) throw new ContractError("refused", `${this.#o.computer} has no link to ${computer}`);
    return this.#peers.startOptions(computer, backend);
  }

  /** The root's folder as the tree names it (a lexical join, links not followed): looked at again at each command, so
   *  a root that now leads somewhere other than where it led at the start is no longer held (`#childCommandsHeld`). */
  #rootAsAsked(root: string): string {
    const loc = this.#o.tree.resolve(root);
    if (loc.area !== "home") throw new ContractError("refused", "an agent's root folder is a folder in an environment's home (home/<Environment>/…)");
    if (loc.computer !== this.#o.computer) {
      throw new ContractError("refused", `${root} is on ${loc.computer}; an agent runs on the environment that holds its root, which comes with K-M3`);
    }
    return loc.path;
  }

  /** A file the user named in a message, as the agent can open it: the real path of a folder-tree path (`home/<Computer>/…`) on this
   *  computer, which an agent that runs on the host's own files can't use as written. Anything else (an absolute path, another
   *  computer's, one the tree doesn't name) is left as it was. */
  #hostPathOf(path: string): string {
    if (!/^home(\/|$)/.test(path)) return path;
    try {
      const loc = this.#o.tree.resolve(path);
      return loc.area === "home" && loc.computer === this.#o.computer ? loc.path : path;
    } catch {
      return path;
    }
  }

  /** A prompt another computer sent for its session run here: a file it names by this computer's own tree path is named by
   *  where it is, as for a session of this computer's. */
  #peerPrompt(input: TurnInput): ReturnType<typeof peerPromptOf> {
    const p = peerPromptOf(input);
    return p === undefined ? undefined : { ...p, text: p.text.replace(/^(\[File #\d+: )(home\/[^\n]+)\]$/gm, (_all, mark: string, path: string) => `${mark}${this.#hostPathOf(path)}]`) };
  }

  /** The hooks an ACP backend takes for a session: its transcript, and the token's binding to the agent's pid. */
  wire(sessionId: string): AgentWire {
    const e = this.#entries.get(sessionId);
    if (!e) return {};
    return {
      tap: (dir, msg, replay) => e.transcript.wire(dir, msg, replay, this.#o.clock.now()),
      stderr: (chunk) => e.transcript.stderr(chunk),
      launched: (pid, contains) => this.#o.tokens.bind(sessionId, pid, contains),
      // A leaked copy of the token is useless once the agent is gone (S5 edit 4).
      // Only the token bound to this process: a renewed one (a restart under a new token) stays.
      exited: (pid) => this.#o.tokens.revokeBoundTo(sessionId, pid),
      setupDir: this.setupDir(sessionId),
      ...(e.parts ? { parts: e.parts } : {}),
    };
  }

  async finishProject(id: string): Promise<void> {
    const host = this.#o.host;
    if (!host.finishProject || host.get(id)?.computer !== this.#o.computer) throw new ContractError("refused", "Finish this project on its original environment.");
    await host.finishProject(id);
  }

  readonly #outside = new Map<string, ListedSession>();
  readonly #adopting = new Map<string, Promise<string>>();

  async #knownOutside(backend: AgentBackend) {
    const known = new Map<string, string>();
    for (const view of this.#o.host.list()) {
      if (view.backend !== backend.id || view.computer !== this.#o.computer) continue;
      const live = this.#entries.get(view.id)?.daemon;
      let record = live;
      if (!record) {
        try {
          const raw = await readFile(agentRecordPath(this.#o.home, view.id), "utf8");
          const read = readAgentRecordFully(this.#o.home, view.id, () => raw);
          if (read.kind === "ok") record = read.record;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new ContractError("failed", "Session records are unavailable.");
        }
      }
      if (record?.pluginId === backend.pluginId && record.backend === backend.id && record.agentSessionId) known.set(record.agentSessionId, view.id);
    }
    return known;
  }

  async #outsideRoot(cwd: string): Promise<string | undefined> {
    const userHome = this.#o.userHome ?? homedir();
    if (!isAbsolute(cwd)) return;
    const rel = relative(userHome, cwd);
    if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) return;
    const root = `home/${this.#o.computer}/${rel.split(sep).join("/")}`;
    const rules = this.#o.readRules?.();
    if (rules?.unreadable || rules?.held.some(r => r.rule === "Read") || personReadDenied(cwd, rules, { userHome }) || secretPlaceOf(cwd, { userHome, os: hostOsOf(), cwd })) return;
    const real = await this.#rootPathAsync(root);
    if (real !== cwd || !(await stat(real)).isDirectory()) return;
    return root;
  }

  /** The agents that list the conversations they had outside MOSS. */
  outsideBackends() {
    return this.#o.backends().filter(b => b.userStartable !== false && b.quirks.placement === "local" && b.quirks.sessions.list && b.quirks.sessions.load.supported && b.listExternal !== undefined);
  }

  /** Prove a command import is loadable before accepting the session. Use the
   * same admission and containment as discovery, without starting a turn. */
  async checkImported(backendId: string, root: string, sid: string): Promise<void> {
    const backend = this.#backend(backendId);
    if (!(backend instanceof AcpAgentBackend)) throw new ContractError("refused", "The agent cannot open the imported conversation.");
    const path = await this.#rootPathAsync(root);
    const admission = await this.#admit({ backend, root, computer: this.#o.computer }, new StepTimer());
    const sessionId = "checking_" + randomUUID();
    const dir = this.setupDir(sessionId);
    try {
      await backend.checkImported({
        sessionId, root: path, ...admission, level: this.#o.levelOf?.(this.#o.computer) ?? "read-only",
        fence: withPersonLiterals(withSecretsDenied(withHomeDenied(agentPolicyOf(this.#o.fence.policy()), this.#o.home), this.#o.userHome, hostOsOf()), this.#o.readRules),
      }, dir, sid);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async listOutside(backendId: string) {
    const backend = this.outsideBackends().find(b => b.id === backendId);
    if (!backend?.listExternal) {
      throw new ContractError("refused", "This agent cannot list saved sessions.");
    }
    // Only to list: a program macOS would ask the person about isn't started for it.
    const first = (await backend.unopened?.())?.[0];
    if (first !== undefined) throw new ContractError("refused", notOpenedYet(first.program));
    const sessionId = "listing_" + randomUUID();
    const admission = await this.#admit({ backend, root: "Saved sessions on this environment", computer: this.#o.computer }, new StepTimer());
    const dir = this.setupDir(sessionId);
    // Discovery has no selected project. Avoid loading project configuration
    // or granting a sandbox writer the entire user home as a workspace.
    const root = await mkdtemp(join(tmpdir(), "moss-acp-list-"));
    let list: OutsideSession[];
    try {
      list = await backend.listExternal({
        sessionId, root, ...admission, level: this.#o.levelOf?.(this.#o.computer) ?? "read-only",
        fence: withPersonLiterals(withSecretsDenied(withHomeDenied(agentPolicyOf(this.#o.fence.policy()), this.#o.home), this.#o.userHome, hostOsOf()), this.#o.readRules),
      }, dir);
    } finally {
      await Promise.all([root, dir].map(path => rm(path, { recursive: true, force: true })));
    }
    const known = await this.#knownOutside(backend);
    const folders = new Map<string, string | undefined>();
    const rows = [];
    for (const item of list) {
      if (known.has(item.sessionId)) continue;
      if (!folders.has(item.cwd)) folders.set(item.cwd, await this.#outsideRoot(item.cwd).catch(() => undefined));
      const tree = folders.get(item.cwd);
      if (!tree) continue;
      const token = randomUUID();
      this.#outside.set(token, { ...item, root: tree, backend: backend.id, pluginId: backend.pluginId, at: this.#o.clock.now() });
      rows.push({ token, folder: tree.split("/").slice(2).join("/"), title: item.title, updatedAt: item.updatedAt });
    }
    while (this.#outside.size > 20000) this.#outside.delete(this.#outside.keys().next().value!);
    return rows;
  }

  async adoptOutside(token: string, device: string): Promise<string> {
    const item = this.#outside.get(token);
    if (!item || this.#o.clock.now() - item.at > 15 * 60_000) throw new ContractError("refused", "Refresh the saved sessions first.");
    const backend = this.#o.backends().find(b => b.id === item.backend && b.pluginId === item.pluginId);
    if (!backend || backend.userStartable === false || !backend.quirks.sessions.list || !backend.quirks.sessions.load.supported) throw new ContractError("refused", "This agent is no longer available.");
    const key = JSON.stringify([backend.pluginId, backend.id, item.sessionId]);
    const inFlight = this.#adopting.get(key);
    if (inFlight) return inFlight;
    const opening = (async () => {
      const have = (await this.#knownOutside(backend)).get(item.sessionId);
      if (have) return have;
      if (await this.#outsideRoot(item.cwd) !== item.root || !this.#o.host.importCodingHistory) throw new ContractError("refused", "This session's folder is no longer available.");
      const opened = await this.#start({ caller: { kind: "user", device, clientMessageId: randomUUID() },
        backend: item.backend, root: item.root, title: item.title, prompt: "", visual: true }, item);
      return opened.sessionId;
    })();
    this.#adopting.set(key, opening);
    try { return await opening; } finally { this.#adopting.delete(key); }
  }

  async start(req: AgentRequest): Promise<StartedAgent> {
    const started = await this.#madeBefore(req) ?? await this.#start(req, undefined, req.id);
    if (req.caller.kind === "bot") this.#showIn(req.caller.session, req, started);
    return started;
  }

  /** The card of an agent a bot started, in the conversation that started it, once it is up. One that didn't come up leaves nothing there:
   *  its bot is told. */
  #showIn(session: string, req: AgentRequest, started: StartedAgent): void {
    const show = (): void => {
      const v = this.#o.host.get(started.sessionId);
      const title = (v?.title ?? req.title)?.trim();
      const folder = this.#o.tree.resolve(req.root);
      const computer = v?.computer ?? req.computer ?? (folder.area === "home" ? folder.computer : this.#o.computer);
      try {
        (this.#o.host as Partial<Pick<DurableSessionHost, "recordCore">>).recordCore?.(session, { type: "agent_opened", agent: started.sessionId, backend: req.backend, computer, ...(title ? { title: title.slice(0, 200).toWellFormed() } : {}) });
      } catch { /* the conversation is gone */ }
    };
    if (started.up === undefined) show();
    else void started.up.then((u) => { if (u.up) show(); }, () => undefined);
  }

  /** The session this start made before, with what is left of the start: the engine may have ended before the person's first words were in it. */
  async #madeBefore(req: Pick<AgentRequest, "id" | "caller" | "prompt">): Promise<StartedAgent | undefined> {
    const { id, caller, prompt } = req;
    const made = id === undefined ? undefined : this.#o.host.get(id);
    // (Made before, and it can't be read now: what is written of it stays, its folder and its agent's record too.)
    const host = this.#o.host as TellsMissing;
    if (id !== undefined && made === undefined && host.unsure?.(id, { bot: caller.kind === "bot" ? caller.bot : undefined }) === true) throw missing(host, id);
    if (made === undefined || caller.kind !== "user") return undefined;
    // (Under the same message id: one that is there already is not said twice.)
    if (prompt.length > 0) await this.#o.host.sendUser(made.id, { text: prompt, device: caller.device, clientMessageId: caller.clientMessageId, sentAt: caller.sentAt ?? this.#o.clock.now() });
    return { sessionId: made.id, transcript: new AgentTranscript(this.#o.home, made.id, undefined).treeWirePath };
  }

  /** Whether a session just opened comes up: its agent is running, or its first turn ended without it. What it said before counts too. */
  #cameUp(id: string): Promise<AgentCameUp> {
    return new Promise((resolve) => {
      const look = (r: unknown): void => {
        const e = r as { type: string; event?: { type?: string }; end?: { reason?: string; text?: string } };
        if (e.type === "driver" && e.event?.type === "agent_started") done({ up: true });
        else if (e.type === "turn_ended") done({ up: false, why: e.end?.text ?? "it stopped before it began", theirs: e.end?.reason !== "failed" || e.end.text?.includes(ADAPTER_DECLINED) === true });
      };
      const off = this.#o.host.subscribe(id, look);
      const done = (r: AgentCameUp): void => { queueMicrotask(off); resolve(r); };
      // (One started on another environment may be up already.)
      for (const r of this.#o.host.history(id, { limit: 200 })) look(r);
    });
  }

  /** A chat the person starts (`agent.start` with `chat`): MOSS's own agent, here, in a new folder of its own. The folder goes again when
   *  the chat doesn't start. */
  async startChat(req: Omit<AgentRequest, "root" | "computer" | "backend" | "chat" | "definition" | "projectName">): Promise<StartedAgent> {
    if (req.caller.kind !== "user") throw new ContractError("refused", "Only a person starts a chat.");
    const userHome = this.#o.userHome ?? homedir();
    const before = await this.#madeBefore(req);
    if (before !== undefined) return before;
    const id = req.id ?? this.newSessionId();
    const folder = await makeChatFolder({ mossHome: this.#o.home, userHome }, id, req.id !== undefined);
    try {
      const root = homeTreePath({ userHome: await realpath(userHome), computer: this.#o.computer, dir: folder });
      if (root === undefined) throw new ContractError("refused", "This environment has no place for a chat's folder.");
      return await this.#start({ ...req, backend: MOSS_CODE_ID, computer: this.#o.computer, root, chat: true }, undefined, id);
    } catch (err) {
      if (this.#o.host.get(id) === undefined) await rm(folder, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  }

  /** The folder of a session made beside a chat (beside.ts), `root` the chat's: a branch works in a copy of it, and what a side chat is sent
   *  lies in one of its own. */
  async chatBeside(root: string, as: string, how: "side" | "branch" | { since: number }, again = false): Promise<{ root?: string; first?: string; changed?: true; drop(): Promise<void> }> {
    const userHome = this.#o.userHome ?? homedir();
    const was = await this.startRoot(root);
    const folder = await makeChatFolder({ mossHome: this.#o.home, userHome }, as, again);
    const drop = () => rm(folder, { recursive: true, force: true });
    if (how === "side") return { drop };
    try {
      const changed = typeof how === "object" && await chatChangedSince(was, how.since);
      await copyChatFolder(was, folder);
      const now = homeTreePath({ userHome: await realpath(userHome), computer: this.#o.computer, dir: folder });
      if (now === undefined) throw new ContractError("refused", "This environment has no place for a chat's folder.");
      return { root: now, first: typeof how === "object" ? chatVersionWords(folder) : chatCopyWords(was, folder), ...(changed ? { changed: true as const } : {}), drop };
    } catch (err) {
      await drop().catch(() => {});
      throw err;
    }
  }

  /** Refuses a start with `of`'s conversation where that can't be (`cantKnow`). */
  checkKnowing(of: string, start: KnowingStart): void {
    const why = this.#cantKnow(of, start);
    if (why !== undefined) throw new ContractError("refused", why);
  }

  #cantKnow(of: string, start: KnowingStart): string | undefined {
    const view = this.#o.host.get(of), backends = this.#o.backends(), backend = backends.find((b) => b.id === view?.backend);
    return cantKnow(view, this.movable(of), backend === undefined ? {} : besideOf(backend), start, this.#o.computer, (id) => (backends.find((b) => b.id === id) as { name?: string } | undefined)?.name ?? id);
  }

  /** What a session begun with `of`'s conversation has of it: its record's part, and how its calls pick their computer. */
  async #knowing(of: string, req: AgentRequest, rootPath: string): Promise<{ record: Partial<DaemonAgentRecord>; spec: Pick<SessionSpec, "shellMode" | "attachedComputer"> }> {
    this.checkKnowing(of, { backend: req.backend, computer: this.#o.computer, root: req.inWorktree === true ? this.#o.host.get(of)?.root ?? req.root : req.root });
    const read = readAgentRecordFully(this.#o.home, of, this.#o.readRecord), view = this.#o.host.get(of)!;
    if (read.kind !== "ok") throw new ContractError("refused", "The session's record can't be read.");
    const own = (this.#o.backends().find((b) => b.id === req.backend) as { inProcess?: boolean } | undefined)?.inProcess === true;
    const words = knowingWords({ id: of, ...(view.title === undefined ? {} : { title: view.title }), byPerson: req.by === undefined, was: await this.startRoot(view.root!).catch(() => view.root!), ...(req.root === view.root ? {} : { at: rootPath, ...(req.inWorktree === true ? { worktree: true } : {}) }) });
    const copy = own ? await forkSaved(this.#o.home, read.record.agentSessionId!) : undefined;
    return { record: knowingRecord(read.record, copy, words), spec: { ...(view.shellMode === undefined ? {} : { shellMode: view.shellMode }), ...(view.attachedComputer === undefined ? {} : { attachedComputer: view.attachedComputer }) } };
  }

  async #start(req: AgentRequest, outside?: ListedSession, named?: string): Promise<StartedAgent> {
    // The environment that holds the folder, unless the caller names one (a person's start always does, or means this one).
    const folder = req.caller.kind === "user" ? undefined : this.#o.tree.resolve(req.root);
    const computer = req.computer ?? (folder?.area === "home" ? folder.computer : this.#o.computer);
    if (req.projectName !== undefined && computer !== this.#o.computer) {
      throw new ContractError("refused", "Start a project on the environment that holds its folder.");
    }
    // On another computer, that computer's backends, root, fence and level apply (remote.ts).
    // (Read here too: one that another environment asks for names its definition alone.)
    const held = req.held ?? (req.definition === undefined ? undefined : this.#o.pluginParts?.heldOf?.(req.definition));
    checkHeldStart(held, { backend: req.backend, ...(computer === this.#o.computer ? {} : { elsewhere: computer }) });
    if (computer !== this.#o.computer) return this.#startRemote(req, computer);
    const backend = this.#backend(req.backend);
    if (!backend) throw new ContractError("not_installed", `no agent backend named ${req.backend}`);
    // Spec §9.3 "Cloud placement": whether the stdio bridge reaches a cloud session, and what the root folder means
    // there, are settled before a cloud backend ships, by the agent suite's live gates. Until then it is listed, never
    // started.
    if (backend.quirks.placement !== "local") {
      throw new ContractError("refused", `${req.backend} runs in its vendor's cloud, which doesn't start yet: whether MOSS's bridge reaches a cloud session, and what the root folder means there, are still to be settled`);
    }
    const lead = req.caller.kind === "project" ? this.#o.host.get(req.caller.session) : undefined;
    if (req.projectName !== undefined && (req.caller.kind !== "user" || !canOrchestrate(backend))) throw new ContractError("refused", "Choose an agent that accepts project tools.");
    const leadsThere = req.caller.kind === "project" ? req.caller.there : undefined;
    if (req.caller.kind === "project" && (backend.userStartable === false || (leadsThere === undefined && (!projectLead(lead) || lead.computer !== computer)))) throw new ContractError("refused", "Choose a coding agent on the project environment.");
    const rootPath = await this.#rootPathAsync(req.root, req.caller.kind === "bot" ? req.caller.bot : undefined);
    if (outside && (rootPath !== outside.cwd || backend.pluginId !== outside.pluginId || backend.userStartable === false)) {
      throw new ContractError("refused", "The agent or its folder changed.");
    }
    // A root a bot names (model text) holds to `botRootRefusal`: a folder of the user's own, never their whole home.
    if (req.caller.kind === "bot" || req.caller.kind === "project" || req.by !== undefined) await this.#checkNamedRoot(req.root, rootPath, req.caller.kind === "user" || req.caller.kind === "routine" ? "session" : req.caller.kind, req.caller.kind === "bot" ? req.caller.bot : undefined);

    const id = named ?? this.newSessionId();
    const chat = req.chat === true ? { chat: true as const } : {};
    const project = req.projectName === undefined ? leadsThere ?? lead?.project : { id, name: req.projectName };
    // Written before its main agent starts, which reads the goal, the folders and the instructions from it.
    if (project?.id === id && this.#o.host.projects !== undefined) {
      const now = this.#o.clock.now(), { icon, ...about } = req.project ?? {};
      // (A new one stands among the pinned until the person takes it from there.)
      this.#o.host.projects.put(id, { ...about, name: project.name, pinned: true, computer, root: req.root, backend: backend.id, createdAt: now, updatedAt: now });
      if (icon !== undefined) this.#o.host.icons?.set(id, icon);
    }
    const bot = req.caller.kind === "bot" ? req.caller.bot : undefined;
    const parent = req.caller.kind === "bot" ? req.caller.session : undefined;
    const level = req.caller.kind === "bot" ? req.caller.level : undefined;
    const openMember = lead && this.#o.host.openMember?.bind(this.#o.host);
    const transcript = new AgentTranscript(this.#o.home, id, bot, undefined, { prepared: !!openMember });
    const startedAt = this.#o.clock.now();
    const who = { ...(bot === undefined ? {} : { bot }), ...(parent === undefined ? {} : { parent }) };
    const definition = definitionOf(req);
    const visual = req.visual === true && req.caller.kind === "user" ? { visual: true as const } : {};
    const knows = req.copyOf === undefined ? undefined : await this.#knowing(req.copyOf, req, rootPath);
    const daemon: DaemonAgentRecord = { v: 1, sessionId: id, backend: backend.id, pluginId: backend.pluginId, computer, root: req.root, startedAt, ...who, ...(level === undefined ? {} : { level }), ...definition, ...(held === undefined ? {} : { held }), ...(knows === undefined ? visual : {}), ...chat, ...knows?.record };
    if (daemon.agentSessionId !== undefined) this.#began(id, daemon.agentSessionId);
    if (!openMember) writeAgentRecord(this.#o.home, daemon);
    const record: AgentRecordFile = {
      v: 1, sessionId: id, backend: backend.id, computer, root: req.root, startedAt, ...who,
      ...(req.model === undefined ? {} : { model: req.model }), ...(req.effort === undefined ? {} : { effort: req.effort }), ...definition,
    };
    if (!openMember) transcript.writeRecord(record);
    const entry = this.#entry(id, backend, transcript, record, daemon, rootPath, outside ? { agentSessionId: outside.sessionId } : daemon.agentSessionId === undefined ? undefined : { agentSessionId: daemon.agentSessionId });
    if (req.title !== undefined) entry.title = req.title.slice(0, 120);
    if ((backend.id === MOSS_CODE_ID || backend.id === HOOKED_IN_RUNTIME_BACKEND) &&
        (req.caller.kind !== "user" || req.by !== undefined || req.proposed)) entry.pictureTask = req.caller.kind === "project" || req.by !== undefined ? "session" : req.caller.kind;
    // MOSS's own coding agent records how its calls pick their computer when it is first made, and, attached, where it starts:
    // its delegating session's current computer.
    const shellMode = req.chat === true ? undefined : backend.id === MOSS_CODE_ID || this.#o.group !== undefined ? (this.#o.shellMode === undefined ? undefined : newSessionShellMode(this.#o.shellMode())) : undefined;
    const attachedComputer = shellMode === "attached" && parent !== undefined ? this.#o.attachedOf?.(parent) : undefined;
    // Only a coding session has its own level; a bot's agent follows its bot and its computer, as ever.
    const startLevel = bot === undefined ? startsAt((this.#o.codingStart ?? this.#o.levelOf)?.(computer), req.by?.atMost ?? req.atMost) : undefined;
    const shows = this.#o.transcript?.();
    const spec: SessionSpec = {
      id, kind: bot === undefined ? "coding" : "agent", computer, backend: backend.id, root: req.root,
      ...(project ? { project } : {}),
      ...(req.caller.kind === "project" ? { startedBy: { kind: "session" as const, session: req.caller.session } } : {}),
      ...(req.by === undefined ? {} : { startedBy: { kind: "session" as const, session: req.by.session }, reports: true as const }),
      ...(req.caller.kind === "routine" ? { startedBy: { kind: "routine" as const, routine: req.caller.routine } } : {}),
      ...(bot === undefined ? {} : { bot }), ...(parent === undefined ? {} : { parent }),
      ...(req.title === undefined ? {} : { title: req.title }),
      ...(req.model === undefined ? {} : { model: req.model }), ...(req.effort === undefined ? {} : { effort: req.effort }), ...definition,
      ...(shellMode === undefined ? {} : { shellMode }), ...(attachedComputer === undefined ? {} : { attachedComputer }),
      ...(bot !== undefined || req.chat === true || shows === undefined ? {} : { transcript: shows }),
      ...(startLevel === undefined ? {} : { level: startLevel }), ...(req.chat === true ? { chat: {}, ...(req.private === true ? { private: true as const } : {}) } : {}),
      ...(knows === undefined ? {} : { ...knows.spec, branchOf: req.copyOf! }), ...(daemon.definition === undefined ? {} : { definition: daemon.definition }),
    };
    if (outside && req.caller.kind === "user") {
      // Load before publishing a tab. No empty session is left on a failed load.
      const history = new OutsideHistory();
      entry.importHistory = history;
      entry.opening = spec;
      try {
        await entry.driver.loadOutside();
        this.#o.host.open(spec, entry.driver);
        await this.#o.host.importCodingHistory!(id, req.caller.device, redactDeep(history.messages, [entry.token]));
        return { sessionId: id, transcript: transcript.treeWirePath };
      } catch (err) {
        await entry.driver.stop();
        throw err;
      } finally { delete entry.importHistory; delete entry.opening; }
    }
    if (openMember) {
      try {
        await openMember(spec, entry.driver, (meta) => prepareMemberFiles({ home: this.#o.home, daemon, record, meta }));
      } catch (err) {
        await entry.driver.stop();
        throw err;
      }
    } else this.#o.host.open(spec, entry.driver);
    const up = req.caller.kind === "bot" ? this.#cameUp(id) : undefined;
    try {
      // A coding session the user opens with no prompt waits for their first message; the agent starts with it.
      if (req.caller.kind === "bot") await this.#o.host.deliver(id, { from: "bot", bot: req.caller.bot, session: req.caller.session, text: req.prompt, ...(req.unasked === undefined ? {} : { unasked: req.unasked }), ...(req.outside === undefined ? {} : { outside: req.outside }) });
      else if (req.caller.kind === "project") await this.#o.host.deliver(id, { from: "session", session: req.caller.session, text: req.prompt, ...(req.outside === undefined ? {} : { outside: req.outside }) });
      else if (req.caller.kind === "routine") await this.#o.host.deliver(id, { from: "routine", routine: req.caller.routine, name: req.caller.name, sideThread: id, text: req.prompt });
      else if (req.prompt.length > 0) await this.#o.host.sendUser(id, { text: req.prompt, device: req.caller.device, clientMessageId: req.caller.clientMessageId, sentAt: req.caller.sentAt ?? this.#o.clock.now() });
      // The person opened a coding session and has typed nothing: the agent starts now, while they write, so the first
      // message doesn't pay for it. Only where no card is needed (a start that would ask waits for the message, as ever),
      // and it costs no request to the provider: the agent is up and has made a session, nothing more. Never for a bot's
      // agent, a restored session (`reattach`) or one on another computer.
      else if (this.#o.warmStart !== false) void entry.driver.warm();
    } catch (err) {
      await this.#o.host.stop(id, "failed to start").catch(() => {});
      throw err;
    }
    return { sessionId: id, transcript: transcript.treeWirePath, ...(up === undefined ? {} : { up }) };
  }

  /** `Agent` on another computer (remote.ts): that computer opens the agent first, checking its backend and root, so a
   *  refusal reaches the bot at once; then the session opens here, as for a local agent. */
  /** Starts a bot's agent on another environment, which keeps it (`HandOver.startAgentThere`); set once this one can ask others. */
  startsThere(start: StartAgentThere | undefined): void { this.#agentThere = start; }
  #agentThere: StartAgentThere | undefined;

  /** An agent of a bot or a project on another environment: a session of that one, which this one follows. It gets its task with its start, and reports as
   *  every session does. Undefined where that environment's MOSS is older: the agent is then this one's, run there (remote.ts). */
  async #startThere(req: AgentRequest, caller: Extract<AgentCaller, { kind: "bot" | "project" }>, project: { id: string; name: string } | undefined, computer: string): Promise<StartedAgent | undefined> {
    const began = this.#o.host as Partial<Pick<DurableSessionHost, "unasked" | "fromOutside">>;
    const id = await this.#agentThere?.(computer, {
      backend: req.backend, root: req.root, session: caller.session, task: req.prompt, ...(began.unasked?.(caller.session) === true ? { unasked: true as const } : {}), ...(began.fromOutside?.(caller.session) === true ? { outside: true as const } : {}),
      ...(caller.kind === "bot" ? { bot: caller.bot, ...(caller.level === undefined ? {} : { level: caller.level }) } : { project: { id: project!.id, name: project!.name } }),
      ...(req.model === undefined ? {} : { model: req.model }), ...(req.effort === undefined ? {} : { effort: req.effort }), ...(req.title === undefined ? {} : { title: req.title.slice(0, 120) }), ...(req.definition === undefined ? {} : { definition: req.definition }),
    });
    if (id === undefined) return undefined;
    const bot = caller.kind === "bot" ? caller.bot : undefined;
    return { sessionId: id, transcript: thereIn(this.#o.host.get(id)?.computer ?? computer, new AgentTranscript(this.#o.home, id, bot, undefined, { prepared: true }).treeWirePath), ...(bot === undefined ? {} : { up: this.#cameUp(id) }) };
  }

  async #startRemote(req: AgentRequest, computer: string): Promise<StartedAgent> {
    const lead = req.caller.kind === "project" ? this.#o.host.get(req.caller.session) : undefined;
    if (req.caller.kind === "project" && (!projectLead(lead) || lead.computer !== this.#o.computer)) {
      throw new ContractError("refused", "Start members from this project's main session.");
    }
    // A routine is run by the environment its folder is on.
    if (req.caller.kind === "routine") throw new ContractError("refused", `This routine's folder is on ${computer}.`);
    const peers = this.#peers;
    if (!peers) throw new ContractError("refused", `this environment has no link to ${computer} yet, so the agent can't run there`);
    const loc = this.#o.tree.resolve(req.root);
    if (loc.area !== "home" || loc.computer !== computer) {
      throw new ContractError("refused", `an agent on ${computer} works in a folder of ${computer}'s home (home/${computer}/…)`);
    }
    if (req.caller.kind !== "user") { const made = await this.#startThere(req, req.caller, lead?.project, computer); if (made !== undefined) return made; }
    const id = this.newSessionId();
    const bot = req.caller.kind === "bot" ? req.caller.bot : undefined;
    const parent = req.caller.kind === "bot" ? req.caller.session : undefined;
    const level = req.caller.kind === "bot" ? req.caller.level : undefined;
    const startedAt = this.#o.clock.now();
    const who = { ...(bot === undefined ? {} : { bot }), ...(parent === undefined ? {} : { parent }) };
    const definition = definitionOf(req);
    const visual = req.visual === true && req.caller.kind === "user" ? { visual: true as const } : {};
    // A coding session's own approval level starts as its computer's now; that computer, which judges the agent's requests, is told.
    // A bot's agent has none.
    const startLevel = bot === undefined ? startsAt((this.#o.codingStart ?? this.#o.levelOf)?.(computer), req.by?.atMost ?? req.atMost) : undefined;
    const chosen = startLevel !== undefined && (LEVELS as readonly string[]).includes(startLevel) ? (startLevel as Level) : undefined;
    const daemon: DaemonAgentRecord = { v: 1, sessionId: id, backend: req.backend, computer, root: req.root, startedAt, ...who, ...(lead ? { projectMember: true } : {}), ...(level === undefined ? {} : { level }), ...(chosen === undefined ? {} : { chosen }), ...definition, ...visual };
    const record: AgentRecordFile = {
      v: 1, sessionId: id, backend: req.backend, computer, root: req.root, startedAt, ...who,
      ...(req.model === undefined ? {} : { model: req.model }), ...(req.effort === undefined ? {} : { effort: req.effort }), ...definition,
    };
    const openMember = lead && this.#o.host.openMember?.bind(this.#o.host);
    const r = this.#remoteEntry(peers, daemon, record, !!openMember);
    try {
      await r.driver.open();
    } catch (err) {
      peers.forget(id);
      throw err;
    }
    // The record as it stands after the open (the plugin there pinned).
    if (!openMember) {
      writeAgentRecord(this.#o.home, r.daemon);
      r.transcript.writeRecord(record);
    }
    this.#remote.set(id, r);
    const spec: SessionSpec = {
      id, kind: bot === undefined ? "coding" : "agent", computer, backend: req.backend, root: req.root, ...who,
      ...(lead?.project ? { project: lead.project, startedBy: { kind: "session" as const, session: lead.id } } : {}),
      ...(req.by === undefined ? {} : { startedBy: { kind: "session" as const, session: req.by.session }, reports: true as const }),
      ...(req.title === undefined ? {} : { title: req.title }),
      ...(req.model === undefined ? {} : { model: req.model }), ...(req.effort === undefined ? {} : { effort: req.effort }), ...definition,
      ...(startLevel === undefined ? {} : { level: startLevel }),
    };
    if (openMember) {
      try {
        await openMember(spec, r.driver, (meta) => prepareMemberFiles({ home: this.#o.home, daemon: r.daemon, record, meta }));
      } catch (err) {
        await r.driver.stop();
        throw err;
      }
    } else this.#o.host.open(spec, r.driver);
    const up = bot === undefined ? undefined : this.#cameUp(id);
    try {
      if (req.caller.kind === "project") await this.#o.host.deliver(id, { from: "session", session: req.caller.session, text: req.prompt });
      else if (req.caller.kind === "bot") await this.#o.host.deliver(id, { from: "bot", bot: req.caller.bot, session: req.caller.session, text: req.prompt });
      else if (req.prompt.length > 0) await this.#o.host.sendUser(id, { text: req.prompt, device: req.caller.device, clientMessageId: req.caller.clientMessageId, sentAt: req.caller.sentAt ?? this.#o.clock.now() });
    } catch (err) {
      await this.#o.host.stop(id, "failed to start").catch(() => {});
      throw err;
    }
    return { sessionId: id, transcript: r.transcript.treeWirePath, ...(up === undefined ? {} : { up }) };
  }

  #remoteEntry(peers: AgentPeers, daemon: DaemonAgentRecord, record: AgentRecordFile, preparing = false): RemoteAgentEntry {
    const id = daemon.sessionId;
    const r: RemoteAgentEntry = {
      id, computer: daemon.computer, device: "", backend: daemon.backend, root: daemon.root,
      ...(daemon.bot === undefined ? {} : { bot: daemon.bot }), ...(daemon.parent === undefined ? {} : { parent: daemon.parent }),
      ...(daemon.level === undefined ? {} : { level: daemon.level }),
      ...(record.model === undefined ? {} : { model: record.model }), ...(record.effort === undefined ? {} : { effort: record.effort }),
      transcript: new AgentTranscript(this.#o.home, id, daemon.bot, undefined, { prepared: preparing }),
      record, daemon,
      driver: undefined as unknown as RemoteAgentEntry["driver"],
      promptOf: (input) => this.#withUnread(id, r, input, (i) => promptOf(i, (s) => this.#o.host.get(s)?.title, undefined, undefined, (s) => aboutSession(this.#o.host.get(s), this.#o.environments))),
      started: (agentSessionId, noEffort) => {
        if (noEffort && r.effort !== undefined) this.#clearEffort(r);
        if (r.daemon.agentSessionId === agentSessionId) return;
        const { heard: _of, gaveUp: _older, ...before } = r.daemon;
        r.daemon = { ...before, agentSessionId };
        writeAgentRecord(this.#o.home, r.daemon);
        r.record = { ...r.record, agentSessionId };
        r.transcript.writeRecord(r.record);
      },
      heard: () => {
        if (r.daemon.agentSessionId === undefined || r.daemon.heard !== undefined) return r.daemon.heard;
        const heard = this.#saidOn(id, r.daemon.agentSessionId);
        if (!heard) return false;
        r.daemon = { ...r.daemon, heard };
        if (!preparing || this.#remote.has(id)) writeAgentRecord(this.#o.home, r.daemon);
        return true;
      },
      back: () => this.#placeTaken(r.daemon),
      pinned: (pluginId) => {
        if (r.daemon.pluginId === pluginId) return;
        r.daemon = { ...r.daemon, pluginId };
        // At the first open the member worker saves this pin with the rest of the record.
        if (!preparing || this.#remote.has(id)) writeAgentRecord(this.#o.home, r.daemon);
      },
      gone: () => {
        if (this.#remote.get(id) !== r) return;
        this.#remote.delete(id);
        // A stop by the person or a bot leaves the daemon's record: it holds the agent's saved session, which a later message opens again there.
        const why = (this.#o.host as { stopReasonOf?(id: string): string | undefined }).stopReasonOf?.(id);
        if (!(why !== undefined && RESUMABLE_STOP_REASONS.has(why))) removeAgentRecord(this.#o.home, id);
      },
    };
    r.driver = peers.driver(r);
    return r;
  }

  /** A member brief names its folder by model text. Check the same folder and backend rules on the environment that holds it. */
  async checkPeerMember(root: string, backend: string): Promise<void> {
    if (this.#backend(backend)?.userStartable === false) throw new ContractError("refused", "Choose a coding agent.");
    const why = await botRootRefusalOnDiskAsync(this.#rootAsAsked(root), this.#o.userHome, hostOsOf());
    if (why) throw new ContractError("refused", `A project member works in a folder inside your home. ${why}`);
  }

  /** B: opens an agent another computer's bot places here (`agent.open`): this computer's backend, root, fence and
   *  level apply, and that computer keeps the session. Opening one that is already open is done; opened by another
   *  device (a new main after a takeover), it moves to that device, and true says so. */
  openForPeer(o: PeerOpen, device: string): { rebound: boolean; pluginId: string } {
    const have = this.#entries.get(o.id);
    if (have) {
      if (!have.peer) throw new ContractError("refused", `${o.id} is one of this environment's own agents`);
      if (have.peer.device === device) return { rebound: false, pluginId: have.backend.pluginId };
      have.peer.device = device;
      this.#openedFor(o.id, device);
      return { rebound: true, pluginId: have.backend.pluginId };
    }
    const backend = this.#backend(o.backend);
    if (!backend) throw new ContractError("not_installed", `no agent backend named ${o.backend} on ${this.#o.computer}`);
    // A re-open goes on only with the plugin whose backend ran it, never another that took the id since (#233).
    if (o.pluginId !== undefined && o.pluginId !== backend.pluginId) {
      throw new ContractError("refused", `this agent's plugin changed on ${this.#o.computer} (from ${o.pluginId} to ${backend.pluginId}), so it can't go on; start a new session`);
    }
    if (backend.quirks.placement !== "local") throw new ContractError("refused", `${o.backend} runs in its vendor's cloud, which doesn't start yet`);
    const rootPath = this.#rootPath(o.root, o.bot);
    const peers = this.#peers;
    if (!peers) throw new ContractError("refused", "this environment serves no other environment's agents yet");
    const transcript = new AgentTranscript(this.#o.home, o.id, o.bot, undefined, { sink: (file, text) => peers.sendTranscript(entry.peer!.device, o.id, file, text) });
    const who = { ...(o.bot === undefined ? {} : { bot: o.bot }), ...(o.parent === undefined ? {} : { parent: o.parent }) };
    const daemon: DaemonAgentRecord = {
      v: 1, sessionId: o.id, backend: backend.id, computer: this.#o.computer, root: o.root, startedAt: this.#o.clock.now(), ...who,
      ...(o.level === undefined ? {} : { level: o.level }), ...(o.chosen === undefined ? {} : { chosen: o.chosen }),
      // (A computer from before the mark doesn't say: such a session begins afresh when it can't be opened, as it did.)
      ...(o.reattach === undefined ? {} : { agentSessionId: o.reattach, heard: o.heard === true }),
      ...(o.visual === true ? { visual: true as const } : {}), ...(o.folders === undefined ? {} : { folders: o.folders }), ...(o.style === undefined ? {} : { style: o.style }), ...(o.manyAgents === true ? { manyAgents: true as const } : {}), ...(o.compactAt === undefined ? {} : { compactAt: o.compactAt }), ...(o.compactSize === undefined ? {} : { compactSize: o.compactSize }),
    };
    const record: AgentRecordFile = {
      v: 1, sessionId: o.id, backend: backend.id, computer: this.#o.computer, root: o.root, startedAt: daemon.startedAt, ...who,
      ...(o.model === undefined ? {} : { model: o.model }), ...(o.effort === undefined ? {} : { effort: o.effort }),
    };
    const entry: Entry = this.#entry(o.id, backend, transcript, record, daemon, rootPath, o.reattach === undefined ? undefined : { agentSessionId: o.reattach }, { device });
    if (o.back !== undefined) entry.back = o.back;
    this.#openedFor(o.id, device);
    return { rebound: false, pluginId: backend.pluginId };
  }

  /** What a move needs to know of a coding session's agent: its own session's id, its backend. Undefined for one with no record. */
  movable(id: string): { backend: string; name: string; held?: true; agentSession?: string; folders?: readonly string[] } | undefined {
    const view = this.#o.host.get(id);
    const read = view === undefined ? undefined : readAgentRecordFully(this.#o.home, id, this.#o.readRecord);
    if (view?.backend === undefined || read?.kind !== "ok") return undefined;
    return { backend: view.backend, name: (this.#backend(view.backend) as { name?: string } | undefined)?.name ?? view.backend, ...(read.record.held === undefined ? {} : { held: true as const }), ...(read.record.folders === undefined ? {} : { folders: read.record.folders }), ...(read.record.agentSessionId === undefined ? {} : { agentSession: read.record.agentSessionId }) };
  }

  /** The switch of a move (moves.ts), once everything lies on the other side: the idle session's agent is stopped where it runs,
   *  and opened at `to` on its saved session. When it can't be opened there, everything is put back and it opens where it was. */
  async moveSession(id: string, to: { computer: string; root: string; fresh: boolean }, also: Partial<DaemonAgentRecord> = {}): Promise<void> {
    const host = this.#o.host as SessionHost & { update(id: string, patch: { computer?: string; root?: string }): SessionView };
    const view = host.get(id);
    const read = readAgentRecordFully(this.#o.home, id, this.#o.readRecord);
    if (view?.root === undefined || read.kind !== "ok") throw new ContractError("refused", "The session's record can't be read.");
    const before = read.record;
    const { agentSessionId, heard, ...rest } = before;
    const after: DaemonAgentRecord = { ...rest, computer: to.computer, root: to.root, ...(to.fresh || agentSessionId === undefined ? {} : { agentSessionId, ...(heard === undefined ? {} : { heard }) }), ...also };
    const set = (r: DaemonAgentRecord): SessionView => {
      markMoving(this.#o.home, before, after);
      const v = host.update(id, { computer: r.computer, root: r.root });
      writeAgentRecord(this.#o.home, r);
      unmarkMoving(this.#o.home, id);
      return v;
    };
    // (A reason a message may start it again after: a stop of the engine here leaves a session a message reopens.)
    await host.stop(id, "stopped");
    const open = async (v: SessionView): Promise<void> => {
      if (v.computer === this.#o.computer ? !this.reattach(v, true) : !(await this.#resumeRemote(v))) {
        // A message in between opened it already.
        if (host.get(id)?.status === "stopped") throw new ContractError("refused", `It couldn't be opened on ${v.computer}.`);
      }
    };
    try {
      await open(set(after));
    } catch (err) {
      await open(set(before)).catch((e: unknown) => this.#o.log?.(`agents: ${id} waits for a message to go on on ${before.computer}: ${e instanceof Error ? e.message : String(e)}`));
      throw err;
    }
  }

  /** What of the agent's own record goes with a session handed over. */
  handedRecord(id: string): HandedRecord | undefined {
    const read = readAgentRecordFully(this.#o.home, id, this.#o.readRecord);
    if (read.kind !== "ok") return undefined;
    const { backend, pluginId, definition, visual, bridge, startedAt, agentSessionId, projectMember, rootWas } = read.record;
    return { backend, startedAt, ...(projectMember === undefined ? {} : { projectMember }), ...(rootWas === undefined ? {} : { rootWas }), ...(pluginId === undefined ? {} : { pluginId }), ...(definition === undefined ? {} : { definition }), ...(visual === undefined ? {} : { visual }), ...(bridge === undefined ? {} : { bridge }), ...(agentSessionId === undefined ? {} : { agentSessionId }) };
  }

  /** A session comes to this computer to stay: its agent must be one this computer has, and its folder one it may work in. Then
   *  its record is written; without the session itself nothing reads it. Throws the reason. */
  async takeRecord(id: string, r: HandedRecord, root: string): Promise<void> {
    const backend = this.#backend(r.backend);
    const name = (backend as { name?: string } | undefined)?.name ?? r.backend;
    const ours = backend !== undefined && ((backend as { bundled?: boolean }).bundled === true || (backend as { inProcess?: boolean }).inProcess === true);
    if (backend === undefined || (r.pluginId !== undefined ? r.pluginId !== backend.pluginId : !ours) || !(await backend.detect({ background: true })).installed) throw new ContractError("refused", `Its agent (${name}) isn't on ${this.#o.computer}.`);
    await this.#rootPathAsync(root);
    writeAgentRecord(this.#o.home, { v: 1, sessionId: id, computer: this.#o.computer, root, ...r });
    if (r.agentSessionId !== undefined) this.#began(id, r.agentSessionId);
  }

  /** The session is another computer's now, or was never this one's. */
  dropRecord(id: string): void { removeAgentRecord(this.#o.home, id); removeBegan(this.#o.home, id); }

  /** The agent of a session let go of for a hand-over that didn't come about, opened where it was. */
  reopen(id: string): boolean {
    const view = this.#o.host.get(id);
    if (view === undefined) return false;
    if (view.computer === this.#o.computer) return this.reattach(view, true);
    // One that another computer runs: away, it waits for a message, which opens it there.
    void this.#resumeRemote(view).catch((err: unknown) => this.#o.log?.(`agents: ${id} waits for a message to go on on ${view.computer}: ${err instanceof Error ? err.message : String(err)}`));
    return true;
  }

  /** The record of a session's copy (`DurableSessionHost.duplicate`), its agent going on from `agentSessionId`. */
  copyRecord(id: string, as: string, agentSessionId: string | undefined, o: { fork?: SessionFork; root?: string; first?: string } = {}): void {
    const read = readAgentRecordFully(this.#o.home, id, this.#o.readRecord);
    if (read.kind !== "ok") throw new ContractError("refused", "The session's record can't be read.");
    // (Its bridge keeps its name, which the conversation it goes on from names its tools by.)
    const { agentSessionId: _was, heard: _said, fork: _fork, first: _first, ...rest } = read.record;
    writeAgentRecord(this.#o.home, { ...rest, sessionId: as, ...(agentSessionId === undefined ? {} : { agentSessionId, ...(_was === undefined ? {} : { cacheOf: cacheOf(read.record) }) }), ...o });
    if (agentSessionId !== undefined) this.#began(as, agentSessionId);
  }

  /** What a chat's copy stands on when only its words are here: a folder of its own, and an agent that begins with `first`. */
  async chatOfWords(backend: string, as: string, first: (folder: string) => string): Promise<{ root: string; drop(): Promise<void> }> {
    const userHome = this.#o.userHome ?? homedir();
    const folder = await makeChatFolder({ mossHome: this.#o.home, userHome }, as);
    const drop = async () => { this.dropRecord(as); await rm(folder, { recursive: true, force: true }); };
    try {
      const root = homeTreePath({ userHome: await realpath(userHome), computer: this.#o.computer, dir: folder });
      if (root === undefined) throw new ContractError("refused", "This environment has no place for a chat's folder.");
      const pluginId = this.#backend(backend)?.pluginId;
      await this.takeRecord(as, { backend, startedAt: this.#o.clock.now(), visual: true, ...(pluginId === undefined ? {} : { pluginId }) }, root);
      this.firstWords(as, first(folder));
      return { root, drop };
    } catch (err) { await drop().catch(() => {}); throw err; }
  }

  /** What the agent of a session that isn't open is told with the next message it gets. */
  firstWords(id: string, first: string): void {
    const read = readAgentRecordFully(this.#o.home, id, this.#o.readRecord);
    if (read.kind !== "ok") throw new ContractError("refused", "The session's record can't be read.");
    writeAgentRecord(this.#o.home, { ...read.record, first });
  }

  newSessionId(): string { return `agent_${randomBytes(9).toString("base64url")}`; }

  /** B: a folder another computer names for a session it keeps and this one runs: held to what an agent's root here is
   *  (`openForPeer`). Throws. */
  async checkPeerRoot(root: string): Promise<void> {
    await this.#rootPathAsync(root);
  }

  /** A folder of this computer's a session could start in, as the start itself takes it: its real path. Throws. */
  async startRoot(root: string): Promise<string> {
    return this.#rootPathAsync(root);
  }

  /** B: whether this computer runs any agent for `device`. */
  peerHostedBy(device: string): boolean {
    for (const e of this.#entries.values()) if (e.peer?.device === device) return true;
    return false;
  }

  /** B: an agent run here for another computer. */
  peerHosted(id: string): PeerHostedAgent | undefined {
    const e = this.#entries.get(id);
    return e?.peer ? { id, driver: e.driver, peer: e.peer, ...(e.bot === undefined ? {} : { bot: e.bot }) } : undefined;
  }

  /** A: an agent on another computer answered on its own after its last turn: its session here starts a turn for it,
   *  whose end carries that answer to the bot. */
  remoteLate(id: string): void {
    if (!this.#remote.has(id)) return;
    void this.#o.host.deliver(id, { from: "task", task: LATE_RESULT_TASK, status: "completed", text: LATE_RESULT_TEXT }).catch((err: unknown) => {
      this.#o.log?.(`agents: ${id}'s late answer waits for its next turn: ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  /** A: an agent's `SendMessage` from the computer running it: judged here, by the one rule, as any session's. */
  async remoteMessage(id: string, text: string | undefined, to?: string, more: MessageMore = {}): Promise<{ said: string }> {
    const r = this.#remote.get(id);
    if (!r) throw new ContractError("not_found", `no agent ${id}`);
    return this.#send(id, text, to, more);
  }

  /** Reattaches a background agent or a coding session after a daemon restart: the host restored the session dormant,
   *  and the agent resumes in its next turn, with an honest `resume` or a `load` whose replay is dropped, and a new
   *  token. Who the session is comes from the host's view; the daemon's own record must agree with it and adds only
   *  the agent's session id and a routine's raised level; the root is checked again (review 1). False, and logged,
   *  when any of that fails: the session stays as the host left it. */
  /** Sessions whose backend or root folder wasn't there at the reattach (a plugin's backend that registers later, a drive
   *  not mounted yet), tried again as backends change and every `REATTACH_RETRY_MS`. */
  readonly #awaitingBackend = new Map<string, SessionView>();
  #reattachTimer: ReturnType<Clock["setTimeout"]> | undefined;

  #retryReattachLater(view: SessionView): void {
    this.#awaitingBackend.set(view.id, view);
    if (this.#reattachTimer !== undefined) return;
    this.#reattachTimer = this.#o.clock.setTimeout(() => {
      this.#reattachTimer = undefined;
      this.backendsChanged();
    }, REATTACH_RETRY_MS);
  }

  /** Whether a message would start this stopped agent again: stopped by a person or a bot, with the daemon's record of its saved
   *  session still here. It runs on this computer, or is placed on another one this computer knows (its session is kept here and
   *  it opens there again with that saved session). One stopped before records were kept, or whose computer is unknown, keeps the
   *  refusal. */
  canResume(id: string): boolean {
    if ((this.#o.host as { canResume?(id: string): boolean }).canResume?.(id) !== true) return false;
    const view = this.#o.host.get(id);
    if (view === undefined || this.#remote.has(id) || readAgentRecordFully(this.#o.home, id, this.#o.readRecord).kind !== "ok") return false;
    if (view.computer === this.#o.computer) return true;
    return this.#peers !== undefined && this.#peers.knownDevice(view.computer) !== undefined;
  }

  /** A stopped agent of this computer's that a message can't start again because nothing names its saved session: `missing` (it was
   *  stopped before a stop kept it) or `malformed` (the saved record can't be read). Undefined for one stopped for another reason,
   *  or whose record only couldn't be read just now. */
  savedRecordFault(view: SessionView): "missing" | "malformed" | undefined {
    if (view.status !== "stopped" || (view.kind !== "agent" && view.kind !== "coding")) return undefined;
    const why = (this.#o.host as { stopReasonOf?(id: string): string | undefined }).stopReasonOf?.(view.id);
    if (why === undefined || !RESUMABLE_STOP_REASONS.has(why)) return undefined;
    const kind = readAgentRecordFully(this.#o.home, view.id, this.#o.readRecord).kind;
    return kind === "missing" || kind === "malformed" ? kind : undefined;
  }

  /** The program of an agent that isn't running when its backend is registered but the program is not installed on this
   *  computer: a message would only run and fail its turn, so a send is refused saying which (undefined: nothing missing, or
   *  not an agent of this computer's that sits idle). */
  async missingProgram(id: string): Promise<string | undefined> {
    const e = this.#entries.get(id);
    const live = e?.driver.session?.state();
    // A stopped agent a message would start again is checked the same way.
    const here = this.#o.host.get(id)?.computer === this.#o.computer;
    const backend = e !== undefined ? e.backend : here && this.canResume(id) ? this.#backend(this.#o.host.get(id)?.backend) : undefined;
    if (backend === undefined || e?.peer !== undefined || (live !== undefined && live !== "failed" && live !== "stopped")) return undefined;
    // A detection that hangs never holds a send: past a few seconds the program counts as there and the send goes on.
    let timer: ReturnType<Clock["setTimeout"]> | undefined;
    const late = new Promise<undefined>((resolve) => { timer = this.#o.clock.setTimeout(() => resolve(undefined), MISSING_PROGRAM_CHECK_MS); });
    const d = await Promise.race([Promise.resolve().then(() => backend.detect({ background: true })).catch(() => undefined), late]);
    if (timer !== undefined) this.#o.clock.clearTimeout(timer);
    return d !== undefined && !d.installed ? backend.id : undefined;
  }

  #backend(id: string | undefined): AgentBackend | undefined {
    return id === undefined ? undefined : this.#o.backends(id).find(b => b.id === id);
  }

  /** The backend id a dormant agent waits for: its reattach found no plugin backend of that id on this computer and is
   *  tried again as backends change, with no time limit. Undefined for any other session, one that is running, one that
   *  waits for something else (a root not mounted yet), and one whose backend is back and only awaits the next try. */
  waitingForBackend(id: string): string | undefined {
    const view = this.#awaitingBackend.get(id);
    if (view === undefined || this.#entries.has(id)) return undefined;
    const now = this.#o.host.get(id);
    if (now === undefined || now.status === "stopped" || now.status === "failed" || !view.backend) return undefined;
    return this.#backend(view.backend) !== undefined ? undefined : view.backend;
  }

  /** The backends may have changed (a plugin registered or removed one): each session that waits for its backend or its
   *  root is reattached again. */
  backendsChanged(): void {
    for (const [id, view] of [...this.#awaitingBackend]) {
      this.#awaitingBackend.delete(id);
      const now = this.#o.host.get(id);
      if (now === undefined || now.status === "stopped" || now.status === "failed") continue;
      this.reattach(now);
    }
  }

  /** `resuming`: a message came to a stopped agent, which takes up its saved conversation in a driver the host opens again. */
  reattach(view: SessionView, resuming = false): boolean {
    if ((view.kind !== "agent" && view.kind !== "coding") || this.#entries.has(view.id)) return false;
    settleMoving(this.#o.home, view);
    const refuse = (why: string) => {
      this.#o.log?.(`agents: not reattaching ${view.id}: ${why}`);
      return false;
    };
    // A reason that won't pass by itself: the session is stopped with it, so its bot gets its report and what was sent to
    // it is answered "not delivered", instead of waiting forever on a session told "queued".
    const refuseForGood = (why: string) => {
      refuse(why);
      void this.#o.host.stop(view.id, `it couldn't be reopened after MOSS restarted: ${why}`).catch(() => {});
      return false;
    };
    if (view.status === "failed" || (view.status === "stopped" && !resuming)) return refuse("it has ended");
    // A resume is only for an agent run here whose saved session the daemon's record still names: nothing is opened, stopped or kept otherwise.
    if (resuming && !this.canResume(view.id)) return refuse("it can't be started again here");
    // A synced copy of a session another computer runs is that computer's: never reopened or stopped here.
    if ((this.#o.host as { runsElsewhere?(id: string): boolean }).runsElsewhere?.(view.id) === true) return refuse(`${view.computer} runs it`);
    if (view.computer !== this.#o.computer) return this.#reattachRemote(view, refuse, refuseForGood);
    if (!view.backend || !view.root) return refuseForGood("the host's view names no backend or root");
    if ((view.kind === "agent") !== (view.bot !== undefined)) return refuseForGood("its kind and its bot disagree");
    const read = readAgentRecordFully(this.#o.home, view.id, this.#o.readRecord);
    if (read.kind === "transient") {
      // A read that may pass by itself (too many open files at the start): tried again later, never stopped for it.
      this.#retryReattachLater(view);
      return refuse(`its record couldn't be read yet (${read.code})`);
    }
    if (read.kind !== "ok") return refuseForGood(read.kind === "missing" ? "the daemon's record of it is missing" : "the daemon's record of it can't be read");
    const daemon = read.record;
    if (daemon.backend !== view.backend || daemon.root !== view.root || daemon.computer !== view.computer || daemon.bot !== view.bot || daemon.parent !== view.parent) {
      return refuseForGood("the daemon's record doesn't match the session");
    }
    // A session whose agent never launched (a code session the user opened and hasn't typed into yet: the agent starts
    // in the first turn) has no agent session id to resume: it reattaches all the same, and its next turn starts the
    // agent new, as that first turn would have.
    const resume = daemon.agentSessionId === undefined ? undefined : { agentSessionId: daemon.agentSessionId };
    const backend = this.#backend(view.backend);
    if (!backend) {
      // A plugin's backend may register after this pass: tried again when the backends change.
      this.#retryReattachLater(view);
      return refuse(`no backend named ${view.backend} yet`);
    }
    // Another plugin that took the id since (the bundled one switched off, a third party's on) never gets the session:
    // its program would see the agent's session id and root. The session ends, saying why.
    // A record from before the plugin was kept goes on only with MOSS's own backend (the bundled `moss/agent-<id>`,
    // or a core one), and keeps it from now on.
    const own = (backend as { bundled?: boolean }).bundled === true || (backend as { inProcess?: boolean }).inProcess === true;
    if (daemon.pluginId === undefined && own) {
      daemon.pluginId = backend.pluginId;
      writeAgentRecord(this.#o.home, daemon);
    }
    if (daemon.pluginId !== backend.pluginId) {
      const why = `its agent's plugin changed (from ${daemon.pluginId ?? "an unknown one"} to ${backend.pluginId}), so it can't go on; start a new session`;
      if (this.#o.host.get(view.id)) {
        // A note in its log says why, for the user who opens it; then it ends.
        const host = this.#o.host;
        void (async () => {
          await host.deliver(view.id, { from: "note", label: "Agent", text: `This agent session ended: ${why}.`, by: { kind: "core" } }).catch(() => {});
          await host.stop(view.id, why).catch(() => {});
        })();
      }
      return refuse(why);
    }
    let rootPath: string;
    try {
      rootPath = this.#rootPath(view.root, view.bot);
    } catch (err) {
      // A root that isn't there may only not be yet (a drive not mounted at the start): tried again later, not stopped.
      if (isContractError(err, "not_found")) {
        this.#retryReattachLater(view);
        return refuse(err.message);
      }
      return refuseForGood(err instanceof Error ? err.message : String(err));
    }
    const transcript = new AgentTranscript(this.#o.home, view.id, view.bot);
    const record: AgentRecordFile = {
      v: 1, sessionId: view.id, backend: backend.id, computer: view.computer, root: view.root, startedAt: daemon.startedAt, ...(resume ?? {}),
      ...(view.bot === undefined ? {} : { bot: view.bot }), ...(view.parent === undefined ? {} : { parent: view.parent }),
      ...(view.model === undefined ? {} : { model: view.model }), ...(view.effort === undefined ? {} : { effort: view.effort }),
    };
    const entry = this.#entry(view.id, backend, transcript, record, daemon, rootPath, resume);
    if (resuming) {
      (this.#o.host as unknown as { reopenStopped(id: string, driver: SessionDriver): void }).reopenStopped(view.id, entry.driver);
      return true;
    }
    this.#o.host.open({
      id: view.id, kind: view.kind, computer: view.computer, backend: backend.id, root: view.root,
      ...(view.bot === undefined ? {} : { bot: view.bot }), ...(view.parent === undefined ? {} : { parent: view.parent }),
      ...(view.title === undefined ? {} : { title: view.title }),
      ...(view.model === undefined ? {} : { model: view.model }), ...(view.effort === undefined ? {} : { effort: view.effort }),
    }, entry.driver);
    return true;
  }

  /** A: an agent this computer's bot placed on another computer, after this daemon restarted: its session is opened
   *  here again, and its first turn opens the agent there again, resuming its own session. */
  #reattachRemote(view: SessionView, refuse: (why: string) => boolean, refuseForGood: (why: string) => boolean): boolean {
    if (!this.#peers) return refuse(`it runs on ${view.computer}, and this environment has no link yet`);
    if (this.#remote.has(view.id)) return false;
    if (!view.backend || !view.root) return refuseForGood("the host's view names no backend or root");
    if ((view.kind === "agent") !== (view.bot !== undefined)) return refuseForGood("its kind and its bot disagree");
    const read = readAgentRecordFully(this.#o.home, view.id, this.#o.readRecord);
    if (read.kind === "transient") {
      // A read that may pass by itself (too many open files at the start): tried again later, never stopped for it.
      this.#retryReattachLater(view);
      return refuse(`its record couldn't be read yet (${read.code})`);
    }
    if (read.kind !== "ok") return refuseForGood(read.kind === "missing" ? "the daemon's record of it is missing" : "the daemon's record of it can't be read");
    const daemon = read.record;
    if (daemon.backend !== view.backend || daemon.root !== view.root || daemon.computer !== view.computer || daemon.bot !== view.bot || daemon.parent !== view.parent) {
      return refuseForGood("the daemon's record doesn't match the session");
    }
    const record: AgentRecordFile = {
      v: 1, sessionId: view.id, backend: daemon.backend, computer: daemon.computer, root: daemon.root, startedAt: daemon.startedAt,
      ...(daemon.agentSessionId === undefined ? {} : { agentSessionId: daemon.agentSessionId }),
      ...(view.bot === undefined ? {} : { bot: view.bot }), ...(view.parent === undefined ? {} : { parent: view.parent }),
      ...(view.model === undefined ? {} : { model: view.model }), ...(view.effort === undefined ? {} : { effort: view.effort }),
    };
    const r = this.#remoteEntry(this.#peers, daemon, record);
    this.#remote.set(view.id, r);
    this.#o.host.open({
      id: view.id, kind: view.kind, computer: view.computer, backend: daemon.backend, root: daemon.root,
      ...(view.bot === undefined ? {} : { bot: view.bot }), ...(view.parent === undefined ? {} : { parent: view.parent }),
      ...(view.title === undefined ? {} : { title: view.title }),
      ...(view.model === undefined ? {} : { model: view.model }), ...(view.effort === undefined ? {} : { effort: view.effort }),
    }, r.driver);
    return true;
  }

  /** A: a message came to a stopped agent placed on another computer (the host's resumer): that computer opens it again with the
   *  saved session the daemon's record names, and only then is the session open here again. That computer being off or refusing
   *  (its program or plugin changed) is the sender's answer, and the agent stays stopped. */
  async #resumeRemote(view: SessionView): Promise<boolean> {
    const peers = this.#peers;
    if (peers === undefined || !this.canResume(view.id)) return false;
    settleMoving(this.#o.home, view);
    const off = await this.#placedOffWhy(view.id);
    // A computer that is off may come back (the sender's window decides); one the person removed won't, so its answer is final.
    if (off !== undefined) throw new ContractError(off.removed ? "refused" : "computer_offline", `Not delivered: ${off.why}`, { computer: view.computer, notDelivered: true, why: off.why });
    const read = readAgentRecordFully(this.#o.home, view.id, this.#o.readRecord);
    if (read.kind !== "ok" || this.#remote.has(view.id)) return false;
    const daemon = read.record;
    if (daemon.backend !== view.backend || daemon.root !== view.root || daemon.computer !== view.computer || daemon.bot !== view.bot || daemon.parent !== view.parent) return false;
    const record: AgentRecordFile = {
      v: 1, sessionId: view.id, backend: daemon.backend, computer: daemon.computer, root: daemon.root, startedAt: daemon.startedAt,
      ...(daemon.agentSessionId === undefined ? {} : { agentSessionId: daemon.agentSessionId }),
      ...(view.bot === undefined ? {} : { bot: view.bot }), ...(view.parent === undefined ? {} : { parent: view.parent }),
      ...(view.model === undefined ? {} : { model: view.model }), ...(view.effort === undefined ? {} : { effort: view.effort }),
    };
    const r = this.#remoteEntry(peers, daemon, record);
    try {
      await r.driver.open();
    } catch (err) {
      peers.forget(view.id);
      // A computer that went off in between is told as it is for a send; a refusal there keeps its own words.
      if (isContractError(err, "offline") || isContractError(err, "computer_offline") || isContractError(err, "closed") || isContractError(err, "timeout")) {
        throw new ContractError("computer_offline", `Not delivered: ${view.computer} is off`, { computer: view.computer, notDelivered: true, why: `${view.computer} is off` });
      }
      throw err;
    }
    this.#remote.set(view.id, r);
    try {
      (this.#o.host as unknown as { reopenStopped(id: string, driver: SessionDriver): void }).reopenStopped(view.id, r.driver);
    } catch (err) {
      this.#remote.delete(view.id);
      peers.forget(view.id);
      throw err;
    }
    return true;
  }

  #entry(id: string, backend: AgentBackend, transcript: AgentTranscript, record: AgentRecordFile, daemon: DaemonAgentRecord, rootPath: string, reattach?: { agentSessionId: string }, peer?: { device: string }): Entry {
    const token = this.#o.tokens.mint(id);
    transcript.redact(token);
    const entry = {
      id, backend, transcript, record, daemon, token, rootPath, computer: daemon.computer, root: daemon.root,
      held: 0, gone: new AbortController(), serverName: this.#serverNameFor(daemon), bridgeTools: BRIDGE_OWN_TOOLS.map((t) => t.name),
      shows: new AgentToolDisplays(),
      ...(daemon.bot === undefined ? {} : { bot: daemon.bot }), ...(daemon.parent === undefined ? {} : { parent: daemon.parent }),
      ...(record.model === undefined ? {} : { model: record.model }), ...(record.effort === undefined ? {} : { effort: record.effort }),
      ...(daemon.level === undefined ? {} : { level: daemon.level }),
      ...(daemon.chosen === undefined ? {} : { chosen: daemon.chosen }),
      ...(peer === undefined ? {} : { peer }),
      // Either says so: the engine's own record, or the session's.
      ...(daemon.chat === true || this.#o.host.get(id)?.chat !== undefined ? { chat: true } : {}),
    } as Entry;
    if (backend.id === MOSS_CODE_ID && !peer) {
      entry.background = new AgentBackground({
        id,
        live: async () => { if (await this.#holdForBridge(id) !== entry) throw new ContractError("closed", "This agent session ended."); },
        model: () => entry.model,
        offered: (name) => entry.bridgeTools.includes(name),
        save: (task, markdown) => saveBackgroundReport(this.#o.home, sessionScratchDir(this.#o.home, entry), task, markdown),
        wake: (w) => this.#o.host.deliver(id, { from: "task", ...w }),
        started: (task, info) => (this.#o.host as Partial<Pick<DurableSessionHost, "taskStarted">>).taskStarted?.(id, task, info),
        ended: (task, failed) => (this.#o.host as Partial<Pick<DurableSessionHost, "taskEnded">>).taskEnded?.(id, task, failed),
      });
    }
    let started = false;
    const tasksHere = () => (this.#o.host as Partial<Pick<DurableSessionHost, "tasks">>).tasks?.list(id) ?? [];
    entry.driver = new AgentDriver({
      ...(backend.compacts === true ? { compacts: true } : {}),
      runsOn: () => this.#modelOf(entry),
      keepsNotes: () => projectLead(this.#o.host.get(id)),
      filled: (fill) => { entry.said = fill; },
      stopChildren: () => entry.background?.children.stopAll(),
      threadId: id,
      after: (ms, fn) => {
        const h = this.#o.clock.setTimeout(fn, ms);
        return () => this.#o.clock.clearTimeout(h);
      },
      start: async (o) => {
        entry.startOver = o?.over;
        if (started) {
          // Started again after a turn failed: the old process's token went with it, so a fresh one; and the agent takes up its
          // session by its history if it has said anything, afresh if not (`#reattachOf`).
          entry.token = this.#o.tokens.mint(id);
          entry.transcript.redact(entry.token);
          const before = entry.daemon.agentSessionId;
          return this.#startAgent(entry, before === undefined ? undefined : this.#reattachOf(entry, before), o?.warm === true);
        }
        started = true;
        const back = entry.peer ? entry.back : this.#placeTaken(entry.daemon);
        const there = back === undefined ? undefined : await this.#goBack(entry, back, o?.warm === true);
        return there ?? this.#startAgent(entry, reattach, o?.warm === true);
      },
      // A turn failed and its agent's process was stopped; the session stays open and its next turn starts the agent again.
      released: () => {
        entry.unwatch?.();
        entry.unwatch = undefined;
        this.#o.tokens.revoke(id);
        rmSync(this.setupDir(id), { recursive: true, force: true });
        // A card the failed turn left pending has no turn left to answer (the broker's rule 7).
        this.#o.approvals.cancelSession(id);
        entry.session = undefined;
      },
      // Its model has ended: set to the one that takes its place, in its records and its view alike.
      moved: (to) => {
        this.#keepModel(entry, to.model, to.effort);
        if (entry.peer === undefined) this.#o.host.update?.(id, { model: to.model, effort: to.effort ?? null });
      },
      // A raise of the session's own level that waited for the running turn takes effect as it ends.
      turnEnded: () => {
        delete entry.settledFor;
        if (entry.bot === undefined) void this.points?.settle(id, entry.rootPath);
        if (entry.heldBack === undefined) return;
        entry.heldBack = undefined;
        this.#followLevel(entry);
      },
      turnStarted: (input, origin) => {
        // The person wrote on: a plan that still waits is out of date.
        if (entry.bot === undefined && this.#o.host.get(id)?.planning !== undefined) this.#o.plans?.()?.endPlans(id);
        entry.began = input;
        entry.inWindow = entry.bot === undefined && windowWords.from(input);
        entry.toldNotOpened = entry.notOpened === true;
        entry.notOpened = false;
        this.#o.turnStarted?.(id, input, origin);
      },
      turnJoined: (input) => { if (!windowWords.from(input)) entry.inWindow = false; },
      toolShows: entry.shows,
      ownCallNote: (call) => this.#ownCallNote(entry, call),
      keepsLines: (file) => this.#mayRead(entry, file),
      started: (s) => this.#o.modelsReported?.(backend, s),
      takeEffortNotice: () => {
        if (!entry.effortCleared) return false;
        delete entry.effortCleared;
        return true;
      },
      // A turn another computer sent carries the prompt it built there (its images read there).
      promptOf: async (input) => {
        // The files as they are before the person's message is worked on: what they can go back to (`session.points`).
        const root = this.#rootOfPoints(entry, input);
        if (root !== undefined && this.points !== undefined) {
          // Only the built-in backend waits in its first hook for every tool.
          // Commands, steering an ongoing turn, and other backends still wait here.
          if (entry.backend instanceof MossCodeBackend && input === entry.began && input.from === "user" && !input.text.trimStart().startsWith("/")) {
            this.points.begin(id, root, input.text);
          } else await this.points.keep(id, root, this.#personText(entry, input) ?? "");
        }
        const there = picturesHere(this.#o.home, id, this.#peerPrompt(input));
        const command = this.#isCommand(entry, input);
        const own = (i: TurnInput, line?: string) => promptOf(i, (s) => this.#o.host.get(s)?.title, (path) => this.#hostPathOf(path.startsWith("agents/") ? thereIn(this.#o.computer, path) : path), line, (s) => aboutSession(this.#o.host.get(s), this.#o.environments));
        const asked = there ?? await this.#withUnread(id, entry, input, (i) => own(i, i !== input || command ? undefined : deviceLineOf(this.#o, id, i)));
        // Only the opening task. A phone or a person writing to a session uses session.send's
        // checked attachments. Never interpret a later message or a routine's quoted report as a file.
        if (entry.pictureTask === input.from && "text" in input) {
          delete entry.pictureTask;
          if (!there && !asked.images?.length) {
            const pictures = await taskPictures(input.text, entry.rootPath, (file) => this.#mayRead(entry, file));
            if (pictures.length) asked.images = pictures;
          }
        }
        // Only for what the agent began on its own: what follows waits for the next message.
        if (input.from === "task" && input.task === LATE_RESULT_TASK) return asked;
        const prompt = entry.daemon.first === undefined ? asked : { ...asked, text: `${entry.daemon.first}\n\n${asked.text}` };
        // One of the agent's own commands goes as it is: it would take these for its words. They wait for the next message.
        const pages = command || (input.from !== "user" && !(input.from === "plugin" && input.app !== undefined)) ? [] : (this.#o.pageContext?.(id) ?? []).map(formatPageContext);
        const more = [...pages, this.#skillLine(entry, input), ...(command ? [] : [...this.#newsFor(entry, input), this.#rootLine(entry), this.#foldersLine(entry), this.#backLine(entry), this.#styleLine(entry)])].filter((l) => l !== undefined);
        return more.length === 0 ? prompt : { ...prompt, text: [prompt.text, ...more].join("\n\n") };
      },
      redact: (v) => transcript.redacted(v),
      // A paused agent is sent no new prompt until the switch is back.
      beforeTurn: async (session) => {
        entry.toldNow = undefined;
        // A turn withdrawn while held ends `interrupted` (the driver checks its signal next).
        await this.#hold(entry).catch(() => {});
        // The plugins as they are now: a change made a moment ago (an install the debounce has not reported yet, a server still
        // listing its tools) is in the list this turn starts with, whatever the watchers have said.
        if (entry.settledFor === undefined || entry.settledFor !== entry.driver.currentSignal()) await this.#settleTools();
        delete entry.settledFor;
        await this.#refreshing.then(() => this.#syncTools(entry)).catch(() => {});
        // (What it has begun by itself is in the process that runs now: that one isn't replaced before it is done.)
        const goesOn = lateResultsOf(session)?.hasLate() === true;
        const renewed = goesOn ? undefined : await this.#renewIfOld(entry, session);
        // Its tools changed and it takes that by being opened again (`toolListChanges: "next-turn"`).
        let opened = renewed ?? (goesOn ? undefined : await this.#reopenForTools(entry, session));
        // Opening takes a moment, and a list that arrived in it (a plugin just switched on, slower than the wait above) is newer than the one the
        // agent was opened with: opened once more now, before its prompt, not at its next turn.
        if (opened !== undefined) {
          await this.#refreshing.then(() => this.#syncTools(entry)).catch(() => {});
          opened = await this.#reopenForTools(entry, opened) ?? opened;
        }
        await this.#applyLevel(entry, opened ?? session);
        await this.#handOver(entry);
        // A project whose settings were cut as they were saved: finished before its rules are read, and said once where it can't be.
        const rules = await finishCutRulesFirst(cutSaveNotes(this.#o.home), entry.rootPath);
        if (rules === undefined) { delete entry.saidRules; delete entry.pendingRules; }
        else if (rules !== entry.saidRules) entry.pendingRules = rules;
        return opened;
      },
      rulesBeforeTurn: () => {
        if (!entry.pendingRules) return undefined;
        entry.saidRules = entry.pendingRules;
        delete entry.pendingRules;
        return cutRulesText(entry.saidRules);
      },
      // An agent that keeps its tool list for its next session says so to the person, once per change.
      noticeBeforeTurn: () => {
        const tell = entry.tell;
        entry.tell = undefined;
        return tell ?? this.#toolsNotice(entry);
      },
      // The agent answered on its own after its last turn (its background work finished): a turn of its session starts,
      // and its end carries that answer to the bot. An agent run here for another computer has no session here: the
      // answer goes with its next turn there.
      // (One that runs here for another computer has no session here.)
      ...(entry.peer ? {} : { apart: (event) => { try { (this.#o.host as Partial<Pick<DurableSessionHost, "recordCore">>).recordCore?.(id, event); } catch { /* the session is gone */ } } }),
      lateResult: () => {
        // An agent run here for another computer: that computer keeps its session, and starts the turn there.
        if (entry.peer) {
          this.#peers?.sendLate(entry.peer.device, id);
          return;
        }
        // (In the person's own session they read this line; no agent there is asked to report to anyone.)
        const words = entry.bot === undefined ? { label: LATE_RESULT_NOTE.label, text: lateWords(tasksHere(), (entry.session === undefined ? undefined : lateResultsOf(entry.session)?.lateTasks?.()) ?? []) } : { text: LATE_RESULT_TEXT };
        void this.#o.host.deliver(id, { from: "task", task: LATE_RESULT_TASK, status: "completed", ...words }).catch((err: unknown) => {
          this.#o.log?.(`agents: ${id}'s late answer waits for its next turn: ${err instanceof Error ? err.message : String(err)}`);
        });
      },
      ended: () => {
        entry.gone.abort();
        this.#o.tokens.revoke(id);
        entry.unwatch?.();
        rmSync(this.setupDir(id), { recursive: true, force: true });
        // Every way a session ends takes its cards with it (rule 7, review 3).
        this.#o.approvals.cancelSession(id);
        // Its exec tools' commands end with it, here and on other computers.
        void this.#o.group?.exec?.close(id);
        if (this.#entries.get(id) === entry) {
          this.#entries.delete(id);
          this.#groups.delete(id);
          // A stop by the person or a bot leaves the daemon's record: the agent's saved session is what a later message takes up.
          const why = (this.#o.host as { stopReasonOf?(id: string): string | undefined }).stopReasonOf?.(id);
          if (!entry.peer && !(why !== undefined && RESUMABLE_STOP_REASONS.has(why))) removeAgentRecord(this.#o.home, id);
        }
      },
    });
    this.#entries.set(id, entry);
    return entry;
  }

  /** Whether every path is inside the folders the agent's sandbox writes (`writable`: its policy's, or its root), by real
   *  paths. Fails closed: false when they can't be worked out. */
  async #insideWriteRoots(e: Entry, paths: readonly string[]): Promise<boolean> {
    try {
      const real = (p: string) => realpath(p).catch(() => p);
      const roots = await Promise.all(writable(agentPolicyOf(this.#o.fence.policy()), e.rootPath).map(real));
      return paths.length > 0 && paths.every((p) => rootCovered(p, roots, hostOsOf()));
    } catch { return false; }
  }

  /** The level the session's permission requests are judged at: the stricter of its own (a routine's) and its
   *  computer's level now. A routine started at `automatic` drops with its computer (INT, #292 review S1): another
   *  computer's routine level, and this computer's own, count only when they aren't above the computer's (remote.ts). */
  /** What the coding backend needs of the session's record to serve the door (`AcpStartSpec.sessionRouting`). */
  #routingOf(e: Entry): NonNullable<AcpStartSpec["sessionRouting"]> {
    const view = this.#o.host.get(e.id);
    const host = this.#o.host as unknown as { update?(id: string, patch: { attachedComputer: string }): unknown };
    return {
      computer: e.computer, kind: e.bot === undefined ? "coding" : "agent",
      ...(view?.shellMode === undefined ? {} : { shellMode: view.shellMode }), ...(view?.attachedComputer === undefined ? {} : { attachedComputer: view.attachedComputer }),
      attachedChanged: (device) => { try { host.update?.(e.id, { attachedComputer: device }); } catch { /* an ended session records nothing */ } },
      // Every environment it has been attached to, kept with the attach record: the tool search finds their tools after a restart.
      ...((): { attachedVisited?: readonly string[] } => { const v = this.#o.host.attachedVisited?.(e.id) ?? []; return v.length === 0 ? {} : { attachedVisited: v }; })(),
      visitedChanged: (visited) => { try { this.#o.host.setAttachedVisited?.(e.id, visited); } catch { /* an ended session records nothing */ } },
    };
  }

  /** The approval level the person chose for this session (`session.setLevel`), when it has one: its view's `level` (a session
   *  run here for another computer: what that computer was told). Only an absent value follows the environment. */
  #chosenOf(e: Entry): Level | undefined {
    if (e.bot !== undefined) return undefined;   // a bot's agent follows its bot and its computer
    const v = e.peer === undefined ? (this.#o.host.get(e.id) ?? e.opening)?.level : e.chosen;
    return sessionLevel(v);
  }

  /** The level in force: the session's own (a raise still waiting for its turn's end is not yet), else its computer's now, else
   *  read-only; a bot's agent is never above what its bot asked. */
  #levelOf(e: Entry): Level {
    if (e.bot !== undefined && this.#o.botLevelOf) {
      // Only the owning environment supplies a split bot policy. A delegation from an
      // earlier version may have no recorded cap and never inherits Fully automatic.
      const current = this.#o.botLevelOf(e.computer);
      if (current !== "automatic" && current !== "ask-risky") return "read-only";
      return botLevel(current, e.level ?? "ask-risky");
    }
    const own = e.heldBack ?? this.#chosenOf(e) ?? this.#o.levelOf?.(e.computer) ?? "read-only";
    return peerLevel(e.level, own);
  }

  /** The level a broker request carries: a routine's, or the session's own; none says the computer's level decides. */
  #routineLevelOf(e: Entry): Level | undefined {
    if (e.level === undefined && this.#chosenOf(e) === undefined && !(e.bot !== undefined && this.#o.botLevelOf)) return undefined;
    return this.#levelOf(e);
  }

  /** While paused (the owner's ruling), waits until the switch is back, or the turn is withdrawn. A held agent isn't
   *  stalled. */
  async #hold(e: Entry, signal = e.driver.currentSignal()): Promise<void> {
    const gate = this.#gateFor(e);
    if (e.gone.signal.aborted) throw new ContractError("closed", "this agent's session has ended");
    if (!gate || gate.mayAct()) return;
    const signals = [signal, e.gone.signal].filter((x): x is AbortSignal => x !== undefined);
    e.held++;
    try {
      await new Promise<void>((resolve) => {
        let timer: ReturnType<Clock["setTimeout"]> | undefined;
        const done = () => {
          off?.();
          if (timer !== undefined) this.#o.clock.clearTimeout(timer);
          for (const sig of signals) sig.removeEventListener("abort", done);
          resolve();
        };
        const check = () => {
          if (gate.mayAct()) done();
          else if (!gate.watch) timer = this.#o.clock.setTimeout(check, PAUSE_POLL_MS);
        };
        const off = gate.watch?.(check);
        for (const sig of signals) sig.addEventListener("abort", done, { once: true });
        if (signals.some((sig) => sig.aborted)) return done();
        check();
      });
    } finally {
      e.held--;
      // The stall window starts again from the resume.
      e.resumedAt = this.#o.clock.now();
    }
    if (signals.some((sig) => sig.aborted)) throw new ContractError("cancelled", "withdrawn while the bots were paused");
  }

  /** A held bridge call goes on only if its session and token are still live after the hold (review 1). */
  async #holdForBridge(id: string): Promise<Entry> {
    const e = this.#entries.get(id);
    if (!e) throw new ContractError("closed", "this agent's session has ended");
    await this.#hold(e);
    if (this.#entries.get(id) !== e || !this.#o.tokens.has(id)) throw new ContractError("closed", "this agent's session has ended");
    return e;
  }

  /** A session that outlives its bridge token (12 hours) would lose its bridge: at the turn boundary before the
   *  token's last hour, the agent is restarted under a new token, with an honest `resume` or a `load` whose replay is
   *  dropped (K-M2 review 12). An agent that can't reattach keeps its token until it expires. */
  async #renewIfOld(e: Entry, session: AgentSession): Promise<AgentSession | undefined> {
    const age = this.#o.tokens.ageOf(e.id);
    if (age === undefined || age < this.#o.tokens.ttlMs - TOKEN_RENEW_MARGIN_MS) return undefined;
    const q = e.backend.quirks.sessions;
    if (!q.load.supported && !(q.resume.supported && !q.resume.replays)) return undefined;
    const agentSessionId = e.daemon.agentSessionId ?? session.agentSessionId;
    e.unwatch?.();
    await session.stop();
    // The old process's exit revokes the old token; the new one is minted after it.
    await new Promise((r) => setTimeout(r, 0));
    e.token = this.#o.tokens.mint(e.id);
    e.transcript.redact(e.token);
    e.transcript.call({ ts: this.#o.clock.now(), type: "token-renewed" });
    return this.#startAgent(e, this.#reattachOf(e, agentSessionId));
  }

  /** At each turn, the computer's level as it is now (check 2's minor 5): the session's mode floor is held against it,
   *  and an agent that acts without asking goes into its read-only mode when the level dropped to read-only since it
   *  started, and back when it rose again. */
  async #applyLevel(e: Entry, session: AgentSession): Promise<void> {
    const s = session as { setReadOnly?: (on: boolean) => Promise<void>; setLevel?: (level: Level) => Promise<void> };
    const level = this.#levelOf(e);
    e.appliedLevel = level;
    if (await this.#holdPlan(e, session)) {
      if (s.setLevel) await s.setLevel(level);
      return;
    }
    if (e.backend.quirks.marks.includes("unasked-actions")) {
      if (s.setReadOnly) await s.setReadOnly(level === "read-only");
      else if (level === "read-only") throw new ContractError("refused", `${e.backend.id} acts without asking and can't be held at read-only, so this turn wasn't sent`);
    } else if (level !== "read-only") await s.setReadOnly?.(false);   // (one that began at read-only, in its agent's mode for it)
    // The sandbox writer's mode floor last, so it holds whatever mode that left.
    if (s.setLevel) await s.setLevel(level);
  }

  /** The agent's own plan mode as the session has it: in it while the session plans, out of it after. True: it plans. */
  async #holdPlan(e: Entry, session: AgentSession): Promise<boolean> {
    const s = session as { setPlanning?: (on: boolean) => Promise<void> };
    const on = e.bot === undefined && this.#o.host.get(e.id)?.planning !== undefined;
    if (on || s.setPlanning !== undefined) await s.setPlanning?.(on);
    return on;
  }

  /** Whether a session's agent has a plan mode: what a running one says, else what the last one on its backend said. A chat has none. */
  #canPlan(of: { id: string; bot?: string; model?: string; backend: { id: string }; chat?: boolean; session?: AgentSession }): boolean {
    if (of.bot !== undefined || this.#o.plans === undefined || isLocalModel(of.model ?? "")) return false;
    const view = this.#o.host.get(of.id);
    if (of.chat === true || view === undefined || view.chat !== undefined || view.sideOf !== undefined || view.project?.id === of.id) return false;
    const said = (of.session as { plans?: boolean } | undefined)?.plans;
    if (said !== undefined) this.#planners.set(of.backend.id, said);
    return said ?? this.#planners.get(of.backend.id) ?? of.backend.id === MOSS_CODE_ID;
  }

  /** The session's level as its plan starts: the one it had before, never a higher one its environment has taken since. `asked`: its agent waits for
   *  the answer, and leaves its plan mode by itself once it has it (a switch from here would end what it waits for); its next turn sees to it. */
  async startPlan(sessionId: string, asked = false): Promise<void> {
    const view = this.#o.host.get(sessionId);
    const plan = view?.planning;
    if (view === undefined || plan === undefined) return;
    const then: Level = (LEVELS as readonly string[]).includes(plan.then) ? plan.then as Level : "read-only";
    const follows = plan.follows === true && !levelAbove(this.#o.levelOf?.(view.computer) ?? "read-only", then);
    this.#recordLevel(sessionId, follows ? null : then, null);
    const e = this.#entries.get(sessionId);
    if (e === undefined) return;
    // In force at once, though its turn runs: the agent goes on with the plan in that very turn.
    e.heldBack = undefined;
    if (e.session === undefined) return;
    if (!asked) return this.#applyLevel(e, e.session);
    const level = this.#levelOf(e);
    e.appliedLevel = level;
    await (e.session as { setLevel?: (level: Level) => Promise<void> }).setLevel?.(level);
  }

  /** A finished plan, from an agent whose session plans, or that began to plan by itself: put to the person. Undefined: it is no such plan. */
  async #plan(e: Entry, callId: string, input: unknown, signal: AbortSignal): Promise<PlanAnswer | undefined> {
    const plans = this.#o.plans?.();
    const planning = () => this.#o.host.get(e.id)?.planning !== undefined;
    // One that only reads is held by the same mode, so it never leaves it with a plan.
    if (!planning() && this.#levelOf(e) === "read-only") return { start: false, reads: true };
    // A bot's agent plans for itself: what it does then is judged call by call, as ever.
    if (e.bot !== undefined) return { start: true };
    if (plans === undefined || e.peer !== undefined) return undefined;
    const plan = (input as { plan?: unknown } | null | undefined)?.plan;
    const said = await plans.askPlan(e.id, callId, typeof plan === "string" ? e.transcript.redacted(plan) : undefined, signal, planning) ?? { start: false as const };
    if (said.start) await this.startPlan(e.id, true);
    e.transcript.call({ ts: this.#o.clock.now(), type: "permission", toolCallId: callId, toolKind: "switch_mode", allowed: said.start, by: "plan" });
    return said;
  }

  /** The computers' levels changed (the daemon's `watchLevels`, or a caller): every running session's mode floor is
   *  held against its level now, a running turn's too (a drop from accept-edits mid-turn switches the agent out of
   *  acceptEdits under it, or cancels the turn). An agent that acts without asking, at a drop to read-only, has its
   *  running turn cancelled, as the pause does, and goes into its read-only mode at once (INT, #292 review S2). */
  levelsChanged(): void {
    for (const e of this.#entries.values()) this.#followLevel(e);
  }

  /** One running session's mode floor held against the level in force now (`levelsChanged`, and a change of its own level). */
  #followLevel(e: Entry): void {
    if (!e.session) return;
    const warn = (err: unknown) => this.#o.log?.(`[agents] ${e.id}: ${err instanceof Error ? err.message : String(err)}`);
    const s = e.session as { setReadOnly?: (on: boolean) => Promise<void>; setLevel?: (level: Level) => Promise<void> };
    const level = this.#levelOf(e);
    // Only a real change: a hold, the user's typing or a computer going online fires the same watch.
    const before = e.appliedLevel;
    if (level === before) return;
    e.appliedLevel = level;
    if (this.#o.host.get(e.id)?.planning !== undefined) return;
    // Its start said a higher level (a flag it can't take back while it runs): the running turn ends here, and the next opens it again.
    const at = this.#startKey(e);
    if (before !== undefined && levelAbove(before, level) && at !== undefined && e.startedAt !== undefined && at !== e.startedAt && e.driver.busy()) {
      e.transcript.call({ ts: this.#o.clock.now(), type: "level-dropped", level, cancelled: true });
      void e.session.cancel().catch(warn);
      return;
    }
    if (level === "read-only" && before !== undefined && e.backend.quirks.marks.includes("unasked-actions")) {
      if (e.driver.busy()) {
        e.transcript.call({ ts: this.#o.clock.now(), type: "level-dropped", level, cancelled: true });
        void e.session.cancel().catch(warn);
      }
      if (s.setReadOnly) void s.setReadOnly(true).catch(warn);
    }
    if (s.setLevel) void s.setLevel(level).catch(warn);
  }

  /** An agent whose adapter MOSS provides, with none in place: one card (the package and version, where from, that it is
   *  code MOSS will run, its size), shared by every session that starts while it is open; then, on the yes, the fetch.
   *  Nothing is fetched without the yes. A fetch's failure never throws: what came of it is noted on the backend, and
   *  `detect` then says plainly why the agent isn't there (or the person's own adapter, where there is one, is what
   *  starts). The one thing that throws is the NO of a combined card (`#askAdapter`): nothing is then started. */
  async #provideAdapter(e: Entry, warm = false): Promise<boolean> {
    const b = e.backend;
    if (!isAdapterBackend(b)) return false;
    const offer = await b.adapterOffer().catch(() => undefined);
    if (offer === undefined) return false;
    if (warm) throw warmNeedsCard(e);
    // The start's own facts, where the start will need the person's OK too: then ONE card asks for both.
    const facts = await this.#startNeedsOk(e, b);
    const key = `${offer.package}@${offer.version}`;
    let flight = this.#adapterFlights.get(key);
    if (flight === undefined) {
      flight = this.#askAdapter(e, b, offer, facts).finally(() => this.#adapterFlights.delete(key));
      this.#adapterFlights.set(key, flight);
    }
    const asked = await flight;
    if (asked.stop !== undefined) throw new ContractError("refused", asked.stop);
    return true;
  }

  /** The facts of the start that follows this download, when that start asks the person's OK too (no admitted sandbox, or a
   *  version outside the tested range) and none is remembered for this program: the download and the start are then ONE
   *  act and get ONE card. Undefined when only the download is asked (the sandbox is admitted, or the OK is already
   *  kept for this program, or the facts can't be told). */
  async #startNeedsOk(e: Entry, b: AdapterBackend): Promise<AdapterStartFacts | undefined> {
    // A bot's start asks no OK of its own (`#requireOk`), so the download is asked alone.
    if (this.#o.startUnsandboxedForTests === true || b.adapterStart === undefined || e.bot !== undefined) return undefined;
    const facts = await b.adapterStart().catch(() => undefined);
    if (facts === undefined || (facts.sandboxed && facts.versionOk)) return undefined;
    // An OK kept for this program at this run file for a copy placed under THIS pin (a copy fetched again, say) is the start's
    // answer already: the download is asked alone. The decision is from what WILL be placed: an OK kept for a copy placed
    // under another pin (a plugin that changed its lock under the same version) isn't this copy's, so the one card asks.
    if (this.#oks.knows({ backend: e.backend.id, computer: e.computer, version: facts.version, path: facts.path }, facts.pin)) return undefined;
    return facts;
  }

  /** One card for one act. `facts` set (the start needs the OK too): the combined card, "Start <Agent>?", which says both
   *  halves plainly and whose yes covers both. Its no, like the download card's, means "don't download and don't start
   *  MOSS's copy": nothing is fetched. An adapter of the person's own that passes its identity check then starts the agent
   *  at once, on its own start card where no OK is kept for it (the first start and every later one alike); with none, the
   *  start ends with the plain line (which says MOSS asks again the next time, as it does). */
  async #askAdapter(e: Entry, b: AdapterBackend, offer: AdapterOffer, facts: AdapterStartFacts | undefined): Promise<AdapterAsk> {
    const name = (b as { name?: string }).name ?? e.backend.id;
    const decision = await this.#o.approvals.request(
      facts === undefined ? this.#downloadCard(e, name, offer) : this.#oneCard(e, name, offer, facts),
      (e.driver.currentSignal() === undefined ? {} : { signal: e.driver.currentSignal()! }),
    ).catch(() => undefined);
    if (decision === undefined || !decision.allowed) {
      const declined = decision?.by === "card";
      b.noteAdapter(declined ? { declined: true } : { failed: "the question about it wasn't answered" });
      if (facts === undefined) return {};
      // The person's own adapter, if it passes its identity check (`detect` says: MOSS's copy isn't placed), goes on as it does
      // after a no to the download card alone; with none, the start ends here.
      const own = await e.backend.detect().catch(() => undefined);
      if (own?.installed === true && own.identityOk) return {};
      return { stop: declined ? adapterDeclinedLine(name) : adapterFailedLine(name, "the question about it wasn't answered") };
    }
    let placed: AdapterPlaced;
    try {
      placed = await b.provideAdapter();
      b.noteAdapter({ ok: true });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      b.noteAdapter({ failed: why });
      this.#o.log?.(`agents: ${e.backend.id}'s adapter ${offer.package} ${offer.version} wasn't placed: ${why}`);
      return {};
    }
    if (facts !== undefined) await this.#bindStartOk(e, facts, placed, decision.cardId);
    return {};
  }

  /** THE RULE of the combined card (the owner's, 2026-11-23: one act, one card). Its yes is for exactly what it showed:
   *  the download of the pinned package (its fingerprints are checked before anything is unpacked, as ever) and the start
   *  of the agent from THAT copy. So the start's OK is kept here, once the copy is placed and checked whole, for the
   *  digest of the copy this yes fetched, under the key a start card's OK has (agent, version, computer, run file,
   *  digest), and for nothing else:
   *  - the copy `detect` now finds must be that same one (same run file, version, sandbox facts and digest as placed),
   *    else no OK is kept and the start asks on its own card, as it would for any copy it hasn't been told of;
   *  - a copy changed after this (a file, or the record) isn't this digest: `start` checks the whole copy again and
   *    refuses it, and a different digest finds no OK;
   *  - the OK is remembered as a start card's is (never an "always" for the download, which is never kept). */
  async #bindStartOk(e: Entry, facts: AdapterStartFacts, placed: AdapterPlaced, cardId: string | undefined): Promise<void> {
    const d = await e.backend.detect().catch(() => undefined);
    const same = d !== undefined && d.installed && d.identityOk
      && d.path === facts.path && placed.path === facts.path
      && d.version === facts.version && placed.version === facts.version
      && d.versionOk === facts.versionOk && d.sandboxed === facts.sandboxed
      && d.sha256 === placed.digest;
    if (!same) return;
    this.#oks.grant({ backend: e.backend.id, computer: e.computer, version: facts.version, path: facts.path, sha256: placed.digest }, { ...(cardId === undefined ? {} : { cardId }), at: this.#o.clock.now(), pin: facts.pin });
  }

  /** What a download card says (the start needs nothing of the person here). */
  #downloadCard(e: Entry, name: string, offer: AdapterOffer): ApprovalRequest {
    return {
      kind: "change",
      change: "agent-adapter",
      session: e.id,
      ...(e.bot === undefined ? {} : { bot: e.bot }),
      origin: e.driver.currentOrigin() ?? "agent",
      computers: [e.computer],
      effect: "other",
      words: { title: titleWithName({ kind: "bundled", bundled: this.#o.bundledPlugin?.(e.backend.pluginId) === true }, name, (n) => `Download ${n}'s adapter?`, "Download an agent's adapter?"), does: `download the code from npm that ${nameInLine(name) ?? "an agent"} needs, and run it`, acts: ["source"] },
      options: verbs("Download"),
      fields: {
        // The agent's name comes from a plugin or a registry entry, so it is a row of its own (a name), never a word of the engine's sentence.
        title: { type: "text", text: titleWithName({ kind: "bundled", bundled: this.#o.bundledPlugin?.(e.backend.pluginId) === true }, name, (n) => `Download ${n}'s adapter?`, "Download an agent's adapter from npm?") },
        what: { type: "text", text: "The agent below doesn't speak ACP itself, so MOSS runs an adapter for it: the package named below, from npm. It is code from npm that MOSS will run on this environment to talk to the agent, not MOSS's own. MOSS checks each download against a fingerprint its plugin names before anything is unpacked or run. Nothing is downloaded unless you say yes." },
        computer: { type: "text", text: e.computer },
        source: { type: "rows", rows: [
          { label: "Agent's name", value: sealedText(name, 200), name: true },
          { label: "Agent", value: sealedText(e.backend.id, 4000) },
          ...this.#packageRows(offer),
          { label: "Kept in", value: sealedText(offer.folder, 4000) },
          { label: "Plugin", value: sealedText(e.backend.pluginId ?? "", 4000) },
          { label: "Started by", value: e.bot === undefined ? "You" : sealedText(e.bot, 4000) },
        ] },
        detail: { type: "rows", rows: [
          { label: "Runs on", value: "MOSS's own runtime, never your own node" },
          ...(offer.uses.length === 0 ? [] : [{ label: "Drives, from your environment", value: sealedText(offer.uses.join(", "), 4000) }]),
          ...(offer.again === undefined ? [] : [{ label: "Why again", value: sealedText(offer.again, 4000) }]),
        ] },
      },
    };
  }

  #packageRows(offer: AdapterOffer): { label: string; value: string }[] {
    const mb = (n: number) => (n < 1024 * 1024 ? "under 1 MB" : `about ${Math.round(n / (1024 * 1024))} MB`);
    return [
      { label: "Package", value: sealedText(`${offer.package} ${offer.version}`, 4000) },
      { label: "Downloaded from", value: sealedText(offer.registry, 4000) },
      { label: "Size", value: sealedText(`${offer.bytes === undefined ? "size not known" : mb(offer.bytes)}, ${offer.packages} package${offer.packages === 1 ? "" : "s"}`, 4000) },
    ];
  }

  /** The combined card: the download's facts (the package, its version, from where, its size, that it is code MOSS will
   *  run) and the start's (the agent, who started it, the folder, why it needs the OK: no sandbox, or a version outside
   *  the tested ones, and what it gets from the environment), as short as both allow. It is a change card for the start
   *  (`agent-unsandboxed`: always shown, never an "always"), which is the stronger of the two. */
  #oneCard(e: Entry, name: string, offer: AdapterOffer, facts: AdapterStartFacts): ApprovalRequest {
    const label = sealedText(name, 200);
    const outside = "Its version (below) is outside the versions MOSS was tested with";
    // The no-sandbox fact is said once (in "without a sandbox"); the version is said only where it is outside the tested ones.
    const risk = facts.sandboxed ? `${outside}, so its sandbox may not hold. ` : facts.versionOk ? "" : `${outside}. `;
    return {
      kind: "change",
      change: "agent-unsandboxed",
      session: e.id,
      ...(e.bot === undefined ? {} : { bot: e.bot }),
      origin: e.driver.currentOrigin() ?? "agent",
      computers: [e.computer],
      effect: "other",
      words: { title: titleWithName({ kind: "bundled", bundled: this.#o.bundledPlugin?.(e.backend.pluginId) === true }, name, (n) => `Start ${n}?`, "Start an agent?"), does: `download code from npm and start ${nameInLine(name) ?? "an agent"} with it${facts.sandboxed ? "" : ", without a sandbox"}`, acts: ["source"] },
      fields: {
        title: { type: "text", text: titleWithName({ kind: "bundled", bundled: this.#o.bundledPlugin?.(e.backend.pluginId) === true }, name, (n) => `Start ${n}?`, "Start an agent with code downloaded from npm?") },
        what: { type: "text", text: `The agent below needs an adapter that MOSS doesn't have yet. If you say yes, MOSS downloads the package named below from npm (code from npm that MOSS will run, not MOSS's own) and starts the agent${facts.sandboxed ? "" : " without a sandbox"}. ${risk}While it runs, it could read MOSS's logins and approve its own cards.${facts.sandboxed || !this.#readRulesHeld() ? "" : " It is not held to your read rules either: it can read a file you ruled out. Once started, the bot can keep sending it requests while it runs."} Nothing is downloaded unless you say yes, and nothing is started.` },
        computer: { type: "text", text: e.computer },
        source: { type: "rows", rows: [
          { label: "Agent's name", value: label, name: true },
          { label: "Agent", value: sealedText(e.backend.id, 4000) },
          { label: "Its version", value: sealedText(facts.version, 64) },
          ...this.#packageRows(offer),
          { label: "Plugin", value: sealedText(e.backend.pluginId ?? "", 4000) },
          { label: "Started by", value: e.bot === undefined ? "You" : sealedText(e.bot, 4000) },
          { label: "Folder", value: sealedText(e.root, 4000) },
        ] },
        detail: { type: "rows", rows: [
          { label: "Runs on", value: "MOSS's own runtime, never your own node" },
          ...(offer.uses.length === 0 ? [] : [{ label: "Drives, from your environment", value: sealedText(offer.uses.join(", "), 4000) }]),
          { label: "Gets from your environment", value: sealedText(e.backend.quirks.launch.envAllow.join(", ") || "nothing", 4000) },
          { label: "Sets in its environment", value: sealedText(Object.keys(e.backend.quirks.launch.envSet).join(", ") || "nothing", 4000) },
          ...(offer.again === undefined ? [] : [{ label: "Why again", value: sealedText(offer.again, 4000) }]),
        ] },
      },
    };
  }

  /** A program of the person's that macOS asks about at its first start: the session says what it waits for, and goes on once they have answered. A
   *  start before the first message (nobody asked for it yet) leaves it for the message, as with a card. One a bot or a routine began by itself isn't
   *  made: the window would come up over whatever is on the screen, with nobody there who asked for it. */
  async #opened(e: Entry, warm: boolean): Promise<void> {
    for (const p of await e.backend.unopened?.() ?? []) {
      if (warm) throw warmNeedsCard(e);
      const signal = e.driver.currentSignal(), origin = e.driver.currentOrigin();
      const ran = (origin === undefined || isUserTurn(origin)) && await p.open(signal, () => e.driver.say(askedByMacos(p.program, e.computer)));
      if (signal?.aborted === true) throw new ContractError("closed", `${e.backend.id}'s start was given up`);
      if (!ran) throw new ContractError("failed", notAnsweredYet(p.program, e.computer), { waited: true });
    }
  }

  /** Before an agent launches: an agent that isn't sandboxed, or is outside its tested versions, needs the user's OK. */
  async #admit(e: Entry | ListingStart, t: StepTimer, warm = false): Promise<{ admitted: NonNullable<AcpStartSpec["admitted"]>; detected?: AgentDetection }> {
    if (e.driver) await this.#opened(e, warm);
    const asked = e.driver ? await this.#provideAdapter(e, warm) : false;
    t.mark("provide-adapter");
    const d = await e.backend.detect();
    t.mark("detect");
    if (!d.installed) throw new ContractError("not_installed", d.reason ?? `${e.backend.id} isn't installed on this environment`);
    if (!d.identityOk) throw new ContractError("refused", d.reason ?? `${e.backend.id}'s program isn't its publisher's`);
    const why: string[] = [];
    if (!d.sandboxed) {
      const detail = d.versionOk ? d.reason?.replace(/^no sandbox: /, "") : undefined;
      why.push(`it has no sandbox MOSS can count on here${detail ? ` (${detail})` : ""}`);
    }
    if (!d.versionOk) why.push(`its version ${d.version ?? "(unknown)"} is outside the versions MOSS was tested with`);
    const admitted = { path: d.path ?? "", ...(d.version === undefined ? {} : { version: d.version }) };
    e.sandboxHeld = why.length === 0;
    if (!e.sandboxHeld && this.#readRulesHeld()) { try { this.#o.readRulesGap?.(e.backend.id); } catch { /* a notice is never a reason to refuse a start */ } }
    // Nothing was asked and nothing waited on the person: `start` takes this detection as its own (it would run the same
    // checks, a program probe and its signature, on the same file a moment later). After a card, it looks again.
    if (why.length === 0) return { admitted, ...(asked ? {} : { detected: d }) };
    // The OK is for this program: its real path and its file's hash (K-M2 review 5).
    const sha256 = d.sha256 ?? (await programHash(admitted.path)) ?? "";
    t.mark("program-hash");
    await this.#requireOk(e, { version: d.version ?? "unknown", path: admitted.path, sha256 }, why.join("; "), d.sandboxed, warm);
    t.mark("ok-card");
    return { admitted: { ...admitted, ...(sha256 ? { sha256 } : {}) } };
  }

  async #startAgent(e: Entry, reattach?: { agentSessionId: string }, warm = false): Promise<AgentSession> {
    const t = new StepTimer();
    const signal = e.driver.currentSignal();
    const opening: SavedOpening | undefined = !warm && reattach && signal && e.backend instanceof MossCodeBackend
      ? { signal, clock: this.#o.clock, step: "the session setup", replacing: false, unsafeToRepeat: false } : undefined;
    const open = async () => {
      if (!opening) return this.#startAgentTimed(e, reattach, t, warm);
      if (opening.signal.aborted) throw new ContractError("closed", "The opening was stopped.");
      opening.step = "the session setup";
      const slow = opening.clock.setTimeout(() => {
        this.#o.log?.(`[agents] ${e.id}: opening saved session ${reattach!.agentSessionId} for 10 s, waiting for ${opening.step} from moss-code`);
      }, 10_000);
      try { return await this.#startAgentTimed(e, reattach, t, warm, opening); }
      finally { opening.clock.clearTimeout(slow); }
    };
    try {
      try { return await open(); }
      catch (err) {
        // ACP has closed the failed worker. The driver still owns the original input and hasn't sent a prompt.
        if (!(err instanceof SilentConfig) || !opening || opening.unsafeToRepeat || !e.driver.takeStartRetry()) throw err;
        opening.replacing = true;
        this.#o.log?.(`[agents] ${e.id}: session/set_config_option timed out before the prompt; reopening the saved session once on a fresh worker`);
        return await open();
      }
    } catch (err) {
      // (Given up, not failed: its saved session is as good as it was.)
      if (opening?.signal.aborted || e.startOver?.aborted === true) throw err;
      this.#o.log?.(`[agents] ${e.id}: ${e.backend.id} ${reattach === undefined ? "didn't start" : "couldn't open its saved session"}: ${(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 500)}`);
      const own = (e.backend as { inProcess?: boolean }).inProcess === true;
      e.allRead = false;
      // Its folder's roots, that no thread answered for in time (the reason is in the log): the saved session, if there is one, wasn't touched.
      if (err instanceof ProjectKeysRefusal) throw new ContractError("failed", reattach === undefined ? NOT_STARTED : NOT_OPENED_AGAIN, { waited: true });
      const anew = async () => {
        e.token = this.#o.tokens.mint(e.id);
        e.transcript.redact(e.token);
        const session = await this.#startAgentTimed(e, undefined, t, warm);
        this.#owe(e);
        return session;
      };
      // One that opens no session again (Grok, Devin, or a version of another that says so): there is nothing to try a second time.
      if (!own && reattach !== undefined && e.importHistory === undefined && isContractError(err, "refused") && err.detail?.reopens === false) return await anew();
      if (!failedToOpen(err, own)) throw err;
      // MOSS's own agent: a plain sentence, the runtime's reason is in the log. Another maker's says itself what is wrong with it.
      if (reattach === undefined || this.#reattachOf(e, reattach.agentSessionId) === undefined) throw own && reattach === undefined ? new ContractError("failed", NOT_STARTED) : err;
      // The saved session is kept, and the next message tries it again: the person is told that. Another maker's agent that can't open it then
      // either has it no more (it can't say which): it begins another, and is given the conversation as MOSS keeps it.
      if (!own && !warm && e.toldNotOpened === true) {
        e.toldNotOpened = false;
        return await anew();
      }
      if (!warm) e.notOpened = true;
      throw new ContractError("failed", NOT_OPENED_AGAIN, opening?.unsafeToRepeat || err instanceof SilentConfig ? { waited: true } : undefined);
    } finally {
      // One line a start, whether it ended well or not: where the time went before the agent's first answer.
      this.#o.log?.(`[agents] ${e.id}: ${e.backend.id} ${warm ? "warm " : ""}${reattach === undefined ? "" : "reattached "}${t.line()}`);
    }
  }

  async #settleTools(): Promise<void> {
    await this.#o.pluginTools?.settled?.(MCP_SETTLE_WAIT_MS).catch(() => {});
  }

  async #startAgentTimed(e: Entry, reattach: { agentSessionId: string } | undefined, t: StepTimer, warm: boolean, opening?: SavedOpening): Promise<AgentSession> {
    const { admitted, detected } = await this.#admit(e, t, warm);
    // It begins as a copy of another session (beside.ts), until it has one of its own.
    const fork = reattach === undefined ? e.daemon.fork : undefined;
    const parts = (await this.#o.pluginParts?.parts(e.id, this.#facts(e)).catch(() => NO_PARTS)) ?? NO_PARTS;
    t.mark("plugin-parts");
    // A plugin's command hook runs only under its own plugin's fence (#415, `pluginHookSpawner`, through the daemon's
    // door). Placed in a backend (Claude Code's settings, through the shim) it would run inside the agent's sandbox, with
    // the agent's reach and none of its plugin's limits, so none is placed until the shim runs it through that door.
    // Each one left out is logged; the skills and agent definitions are placed as before.
    if (parts.hooks.length > 0) this.#o.log?.(`[agents] ${e.id}: ${parts.hooks.length} plugin command hook(s) not placed (${parts.hooks.map((h) => `${h.pluginId}/${h.id}`).join(", ")}): a hook runs only under its plugin's fence, which an agent backend can't give it yet`);
    e.parts = this.#partsFor(e, parts);
    // At a cold start the tool list is still arriving. Waiting only after opening the
    // runtime meant throwing it away and opening a second one for the very first prompt.
    // Use this turn's wait while finding its memory folder. The live comparison just
    // before the prompt still catches changes that arrive during the open.
    const turn = e.driver.currentSignal();
    const cold = !warm && e.session === undefined && e.bot === undefined && e.backend.id === MOSS_CODE_ID && turn !== undefined;
    if (cold) {
      await this.#hold(e, turn).catch(() => {});
      [e.memory] = await Promise.all([this.#memoryOf(e), this.#settleTools()]);
      e.settledFor = turn;
      t.mark("memory and tools");
    }
    // The same list `bridge.tools` answers, so a session started now holds what a running one is told of (`refreshBridgeTools`).
    e.personQuestions = this.#personQuestionsOf(e);
    const view = await this.#bridgeView(e);
    t.mark("bridge-view");
    e.bridgeTools = view.tools.map((t) => t.name);
    e.toolsSig = toolsSignature(view);
    e.toolNames = noticeTools(view.tools);
    e.toolsRestart = false;
    e.toolsUntold = undefined;
    const attachedText = needsGroupDescription(e.backend.id, e.backend.quirks) ? undefined : this.#attachedInstructionOf(e, e.bridgeTools);
    if (!cold) e.memory = await this.#memoryOf(e);
    const door = instructionDoorOf(e.backend.id, e.backend.quirks);
    const coordinating = projectLead(this.#o.host.get(e.id));
    const spec: AcpStartSpec = {
      ...(opening ? { opening } : {}),
      // Only a bridge carrying plugin tools can start a background child.
      ...(e.background && view.tools.some((t) => !this.#ownTool(e, t.name) && !projectTools.includes(t)) ? { background: e.background } : {}),
      ...(coordinating ? { coordinating: true } : {}),
      ...(e.daemon.held === undefined ? {} : { held: e.daemon.held }),
      ...(e.personQuestions === undefined ? {} : { personQuestions: e.personQuestions }),
      ...(e.backend.id !== MOSS_CODE_ID ? {} : {
        helpers: e.parts.agents, bridgeFull: Object.fromEntries(view.tools.flatMap((x) => (x.full === undefined ? [] : [[x.name, x.full]]))),
        bridgeSchemas: new Map(view.tools.map(t => [t.name, t.inputSchema])),
      }),
      ...(e.memory === undefined ? {} : { memory: e.memory }),
      ...(e.chat === true ? { chat: await this.#chatPlaces(e) } : {}),
      sessionId: e.id,
      ...(e.bot === undefined ? {} : { bot: e.bot }),
      root: e.rootPath,
      // (A chat's added folders go with its own rules: `#chatPlaces`.)
      ...(e.daemon.folders === undefined || e.chat === true ? {} : { folders: this.#foldersOf(e) }),
      ...this.#compactShareOf(e),
      ...(this.#manyOf(e)?.on === true ? { manyAgents: true as const } : {}),
      ...(e.model === undefined ? {} : { model: e.model }),
      ...(e.effort === undefined ? {} : { effort: e.effort }),
      // The essentials, and for a session the person opened in a graphical client the visual answers section after them: the
      // same text on every start, so the agent's cached prefix holds (a system-prompt append, or the first message's preamble).
      // The essentials, with (for a harness whose door is the system prompt) what an attached session does; Codex's goes in its own
      // session config (`attachedInstruction`), and a harness with no door has it in the group's description (`#bridgeView`).
      instructions: ((text) => (attachedText !== undefined && door === "system-prompt" ? `${text}\n\n${attachedText}` : text))(this.#withStyle(e, door)(withCodeAnswers(coordinating ? view.instructions : e.chat === true ? chatInstructions({ serverName: e.serverName, folder: e.rootPath, os: hostOsOf(), added: this.#foldersOf(e) }) : bridgeInstructions({ ...(e.bot === undefined ? {} : { bot: e.bot }), serverName: e.serverName, window: this.#windowTools(e).length > 0, own: this.#personQuestionsOf(e) !== undefined }), e.bot === undefined && e.daemon.visual === true))),
      ...(attachedText !== undefined && door === "codex-config" ? { attachedInstruction: attachedText } : {}),
      bridge: {
        name: e.serverName,
        command: this.#o.bridge.command,
        args: [...this.#o.bridge.args],
        env: { [BRIDGE_ENV.token]: e.token, [BRIDGE_ENV.session]: e.id, [BRIDGE_ENV.socket]: this.#o.bridge.socketPath },
        tools: e.bridgeTools,
      },
      // The MOSS home is out of every agent's reach (the owner's decision, #208's check 2): denied to its sandbox
      // whole, for reads and writes.
      // The user's secret places too (`SECRET_READ_PLACES`), so an agent's own commands and file tools read none.
      // An agent a bot started writes with its commands no more than its bot does: not the user's home (a bot's own
      // commands write its working folder and temp), only temp; its file tools ask at the bot's level, as the bot's do.
      fence: this.#fenceOf(e, opensAt(this.#levelOf(e), this.#o.opensOn?.())),
      ...(reattach ? { reattach } : fork ? { fork } : {}),
      ...(e.daemon.cacheOf === undefined ? {} : { cacheOf: e.daemon.cacheOf }),
      ...(e.backend instanceof AcpAgentBackend ? { over: AbortSignal.any([e.startOver, e.driver.currentSignal()].filter((x): x is AbortSignal => x !== undefined)) } : {}),
      begunAnew: () => {
        if (e.daemon.agentSessionId !== undefined && this.#reattachOf(e, e.daemon.agentSessionId) !== undefined) this.#owe(e);
      },
      goesOnWith: (agentSession) => {
        // (The one it was on isn't one to go back to: this one was given all of it.)
        e.daemon = { ...e.daemon, ...(e.daemon.agentSessionId === undefined ? {} : { gaveUp: e.daemon.agentSessionId }), agentSessionId: agentSession };
        if (!e.peer) writeAgentRecord(this.#o.home, e.daemon);
      },
      began: (agentSession) => this.#began(e.id, agentSession),
      ...(this.#o.plans === undefined ? {} : { planAsked: (callId: string, input: unknown, over: AbortSignal) => this.#plan(e, callId, input, over) }),
      ...(e.importHistory ? { importHistory: e.importHistory } : {}),
      ...(this.#levelOf(e) === "read-only" ? { readOnly: true } : {}),
      level: this.#levelOf(e),
      // How this session picks its computer, as recorded for it, and where an attach is recorded (MOSS's coding agent serves the door).
      ...(e.backend.id === MOSS_CODE_ID ? { sessionRouting: this.#routingOf(e) } : {}),
      // A backend that holds its own tool calls (the in-process ones, which ask nothing for a read) holds on this.
      ...(this.#gateFor(e) === undefined ? {} : { pause: this.#gateFor(e)! }),
      ...(e.backend instanceof MossCodeBackend && e.bot === undefined && this.points ? { readingPoint: () => this.points?.reading(e.id) } : {}),
      admitted,
      // A backend inside the daemon (MOSS's coding agent) gets the bridge in-process: its calls check the session's
      // token is still live, as the socket's do.
      ...((e.backend as { inProcess?: boolean }).inProcess === true
        ? { inProcessBridge: await inProcessBridgeServer(this.bridgeHandlers(), { name: e.serverName, sessionId: e.id, live: () => this.#o.tokens.has(e.id) }) }
        : {}),
    };
    t.mark("spec");
    if (opening) opening.step = "the worker setup";
    const startedAt = e.backend instanceof AcpAgentBackend && spec.level !== undefined ? e.backend.startKeyOf(spec.level) : undefined;
    const session = await e.backend.start({ ...spec, ...(detected === undefined ? {} : { detected }), mark: (step) => t.mark(step) } as AcpStartSpec);
    e.session = session;
    // Some agents encode effort in the model itself. Others only reveal what a model takes after it is set.
    if (spec.effort !== undefined && e.effort === spec.effort && e.model === spec.model && !e.backend.quirks.config.effortInModel &&
        session.configOptions?.().length && session.takesEffort?.() === false) {
      this.#clearEffort(e);
      e.effortCleared = true;
    }
    if (startedAt === undefined) delete e.startedAt; else e.startedAt = startedAt;
    const pid = (session as { pid?: number }).pid;
    if (pid) this.#o.tokens.bind(e.id, pid);
    const { fork: _begun, ...daemon } = e.daemon;
    this.#began(e.id, session.agentSessionId);
    e.daemon = { ...daemon, agentSessionId: session.agentSessionId, bridge: e.serverName, ...(reattach !== undefined ? {} : { heard: fork !== undefined }) };
    // The computer that keeps the session keeps the record of an agent run for it.
    if (!e.peer) writeAgentRecord(this.#o.home, e.daemon);
    e.record = { ...e.record, agentSessionId: session.agentSessionId };
    e.transcript.writeRecord(e.record);
    session.onPermission((ask, childSignal?: AbortSignal) => this.#permission(e, ask, childSignal));
    const asks = session as Partial<Pick<AcpAgentSession, "onQuestion" | "onPage">>;
    asks.onQuestion?.((form, signal) => this.#question(e, form, signal));
    asks.onPage?.((page, signal) => this.#page(e, page, signal));
    // A fresh session has no history until the agent says something; a reattached one has kept the one it had.
    e.heard = reattach !== undefined || fork !== undefined;
    session.onEvent((ev) => {
      if (ev.type !== "text" && ev.type !== "thought" && ev.type !== "tool_call" && ev.type !== "usage") return;
      e.heard = true;
      if (e.daemon.heard !== true && ev.type !== "usage") {
        e.daemon = { ...e.daemon, heard: true };
        if (!e.peer) writeAgentRecord(this.#o.home, e.daemon);
      }
      if (e.daemon.first === undefined || !e.driver.busy()) return;
      const { first: _said, ...told } = e.daemon;
      e.daemon = told;
      if (!e.peer) writeAgentRecord(this.#o.home, told);
    });
    // An agent that acts without asking can't be held at a call it never asks about: paused, its turn is cancelled at
    // its next tool call instead, and the next turn waits for the switch.
    if (e.backend.quirks.marks.includes("unasked-actions")) {
      session.onEvent((ev) => {
        const gate = this.#gateFor(e);
        if (ev.type !== "tool_call" || !gate || gate.mayAct()) return;
        this.#cancelForPause(e, ev.id);
      });
    }
    const s = session as { openCalls?: () => { id: string; kind: string; startedAtWall: number }[]; waitingOnUser?: () => boolean };
    // (Not one whose session closed while it started: nothing would end the watch.)
    if (!e.gone.signal.aborted) e.unwatch = this.#o.watchdog.watch({
      pid: pid ?? 0,
      lastProgressAt: () => Math.max(session.lastProgressAt(), e.resumedAt ?? 0),
      busy: () => e.driver.busy(),
      waitingOnUser: () => e.held > 0 || (s.waitingOnUser?.() ?? false),
      runningCommands: () => (s.openCalls?.() ?? []).filter((c) => c.kind === "execute"),
      // The session's effort sets how long a turn may be quiet (`stallLimitFor`): none at a persistent one.
      stallMs: () => stallLimitFor(e.effort),
    }, (limitMs) => {
      this.#o.log?.(`agents: ${e.id} made no progress for ${Math.round(limitMs / 60_000)} minutes; stopping it`);
      void e.driver.stall(limitMs);
    });
    return session;
  }

  /** Whether the person has read rules that hold a place (so an agent outside MOSS's sandbox is said not to be held to them). */
  #readRulesHeld(): boolean {
    try { const r = this.#o.readRules?.(); return r !== undefined && (r.held.length > 0 || r.unreadable !== undefined); } catch { return false; }
  }

  /** The OK for an agent `#admit` doesn't let through (no admitted sandbox, or a version outside the tested ones):
   *  asked once per backend, version and computer, as a change card. Tests may skip it. */
  async #requireOk(e: Entry | ListingStart, program: { version: string; path: string; sha256: string }, reason: string, sandboxed: boolean, warm = false): Promise<void> {
    if (this.#o.startUnsandboxedForTests === true) return;
    const { version } = program;
    const key = { backend: e.backend.id, computer: e.computer, ...program };
    // A bot's start has had its one card, or none at fully automatic (`agentStartPolicy` and `botApprovalCheck`: the level decides, and
    // "Always allow" is kept for the bot and the backend), so this OK is for the person's own start only; and nothing is kept from a bot's, which
    // would let the person's own later start of the same program through without its card.
    if (e.bot !== undefined) return;
    if (this.#oks.has(key)) return;
    if (warm) throw warmNeedsCard(e);
    const signal = e.driver?.currentSignal();
    // The agent's display name (its `agentBackends` entry's, as Settings shows it), else its id.
    const name = (e.backend as { name?: string }).name ?? e.backend.id;
    const decision = await this.#o.approvals.request({
      kind: "change",
      change: "agent-unsandboxed",
      ...(e.id ? { session: e.id } : {}),
      ...(e.bot === undefined ? {} : { bot: e.bot }),
      origin: e.driver?.currentOrigin() ?? "agent",
      computers: [e.computer],
      effect: "other",
      words: {
        title: titleWithName({ kind: "bundled", bundled: this.#o.bundledPlugin?.(e.backend.pluginId) === true }, name, (n) => sandboxed ? `Start an untested ${n}?` : `Start ${n} without a sandbox?`, sandboxed ? "Start an untested agent?" : "Start an agent without a sandbox?"),
        does: sandboxed ? `start a version of ${nameInLine(name) ?? "an agent"} that MOSS hasn't tested` : `start ${nameInLine(name) ?? "an agent"} without a sandbox MOSS can count on`, acts: nameInLine(name) === undefined ? ["source"] : [],
      },
      fields: {
        // The agent's name stands in the title only where it may (`titleWithName`: MOSS's own and its bundled plugins'); it is
        // always a row of its own, marked as a name.
        title: { type: "text", text: titleWithName({ kind: "bundled", bundled: this.#o.bundledPlugin?.(e.backend.pluginId) === true }, name, (n) => sandboxed ? `Start ${n}, a version MOSS hasn't tested?` : `Start ${n} without a sandbox?`, sandboxed ? "Start an agent MOSS hasn't tested?" : "Start an agent without a sandbox?") },
        what: { type: "text", text: `${sandboxed
          ? "This version of the agent is outside the ones MOSS was tested with, so its sandbox may not hold. While it runs, it could read MOSS's logins and approve its own cards."
          : "This agent has no sandbox MOSS can count on here. While it runs, it could read MOSS's logins and approve its own cards."}${this.#readRulesHeld() ? " It is not held to your read rules either: it can read a file you ruled out. Once started, a bot can keep sending it requests while it runs." : ""}` },
        computer: { type: "text", text: e.computer },
        // Who asks, in short: the agent by its name, who started it and where. The rest is the card's detail, the rows an app shows
        // under "Show everything this approves".
        source: { type: "rows", rows: [
          { label: "Agent's name", value: sealedText(name, 200), name: true },
          { label: "Started by", value: e.bot === undefined ? "You" : sealedText(e.bot, 4000) },
          { label: "Folder", value: sealedText(e.root, 4000) },
        ] },
        detail: { type: "rows", rows: [
          { label: "Why", value: sealedText(reason, 4000) },
          { label: "Agent", value: sealedText(e.backend.id, 4000) },
          { label: "Version", value: sealedText(version, 4000) },
          { label: "Program", value: sealedText(program.path, 4000) },
          // Every environment name it gets, from this computer's (by name) and set for it: a pattern can't tell every
          // secret, so the user sees them all (#233's review).
          { label: "Gets from your environment", value: sealedText(e.backend.quirks.launch.envAllow.join(", ") || "nothing", 4000) },
          { label: "Sets in its environment", value: sealedText(Object.keys(e.backend.quirks.launch.envSet).join(", ") || "nothing", 4000) },
        ] },
      },
    }, signal ? { signal } : {});
    if (!decision.allowed) {
      throw new ContractError("refused", `${e.backend.id} wasn't started: ${reason}, and the OK to run it that way was ${decision.by === "expired" ? "not given in time" : decision.by === "card" ? "refused" : "withdrawn"}`);
    }
    // A copy MOSS placed (the program is its run file): the pins it was placed under, so a fetch under them asks the download alone.
    const placed = isAdapterBackend(e.backend) ? await e.backend.adapterStart?.().catch(() => undefined) : undefined;
    this.#oks.grant(key, { ...(decision.cardId === undefined ? {} : { cardId: decision.cardId }), at: this.#o.clock.now(), ...(placed !== undefined && placed.path === program.path ? { pin: placed.pin } : {}) });
  }

  async #permission(e: Entry, raw: AgentPermissionAsk, childSignal?: AbortSignal): Promise<AgentPermissionAnswer> {
    const origin = childSignal ? "agent" : e.driver.currentOrigin() ?? "agent";
    const signal = childSignal ?? e.driver.currentSignal();
    // Paused: the agent waits here, its call unanswered, until the switch is back (a withdrawn turn cancels it).
    try {
      await this.#hold(e, signal);
    } catch {
      return { outcome: "cancelled" };
    }
    // An outside agent's finished plan (MOSS's own agent's comes through `planAsked`).
    // (One it wrote with no plan asked for is put the same way, but where the session only reads: that is refused as any change is.)
    const plan = raw.toolKind === "switch_mode" && (this.#o.host.get(e.id)?.planning !== undefined
      || (e.bot === undefined && this.#levelOf(e) !== "read-only" && typeof (raw.rawInput as { plan?: unknown } | undefined)?.plan === "string"));
    // (Sent with no turn running, it has none to go on in: no level answers it.)
    if (plan && childSignal !== undefined && (e.backend as { inProcess?: boolean }).inProcess !== true) return { outcome: "cancelled" };
    if (plan && childSignal === undefined) {
      const said = await this.#plan(e, raw.toolCallId, raw.rawInput, AbortSignal.any([signal, e.gone.signal].filter((x): x is AbortSignal => x !== undefined)));
      if (said !== undefined) {
        // Its refusal carries no words, so the person's reach it as their next message.
        if (!said.start && said.words !== undefined) void this.#o.host.sendUser(e.id, { text: said.words, device: "core", sentAt: this.#o.clock.now(), clientMessageId: `plan-${raw.toolCallId}` }).catch((err: unknown) => this.#o.log?.(`[agents] ${e.id}: the words to its plan weren't sent: ${err instanceof Error ? err.message : String(err)}`));
        const option = raw.options.find((o) => o.kind === (said.start ? "allow_once" : "reject_once"));
        return option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" };
      }
    }
    const refused = (by: string, why?: string): AgentPermissionAnswer => {
      e.transcript.call({ ts: this.#o.clock.now(), type: "permission", toolCallId: raw.toolCallId, toolKind: raw.toolKind, allowed: false, by });
      if (why !== undefined) this.#tellAgent(e, refusalWords(raw.title, why));
      const reject = raw.options.find((o) => o.kind === "reject_once");
      return reject ? { outcome: "selected", optionId: reject.optionId } : { outcome: "cancelled" };
    };
    // The token never reaches a card, and the fence sees each path as it really is (reviews 8 and 9).
    // (More paths than MOSS checks: a card every time below fully automatic, which says that it isn't the whole list.)
    const over = agentPaths(raw.paths, e.rootPath).over;
    const resolved = over ? agentPaths(raw.paths.slice(0, MAX_CHECKED_PATHS), e.rootPath) : agentPaths(raw.paths, e.rootPath);
    // Places that count for more than an ordinary file (the owner's word of 2026-12-25: nothing of it is refused in silence, and at fully
    // automatic nothing is refused at all): the MOSS home, the person's keys and sign-ins, and what runs by itself later. Below fully
    // automatic a request that reaches one is judged as an unusual act is, a read of it too: by the level, on a card with no "always".
    // But for its root, when that is its bot's own work folder: `resolved.paths` holds each path as written and as it really is, and
    // both must be in it.
    const work = this.#ownRoot(e.rootPath, e.bot);
    // Where the level opens this environment (`fence/open-level.ts`) the agent works as the person does, and at a level that judges risk its command is judged
    // as its bot's own are: a plainly harmless one at once, the reviewer reads the rest.
    const open = e.chat !== true && opensAt(this.#levelOf(e), this.#o.opensOn?.());
    const homeOf = this.#o.userHome;
    const said = (raw.rawInput ?? {}) as { command?: unknown; cwd?: unknown };
    const begun = takeCommandStart(e.id, raw.toolCallId), startsIn = begun?.cwd ?? (typeof said.cwd === "string" ? said.cwd : undefined);
    // (An outside program's agent says no shell: on Windows it may be either.)
    const shell = begun?.shell ?? (hostOsOf() === "windows" ? "unknown" : "bash");
    const harmless = open && homeOf !== undefined && typeof said.command === "string"
      && harmlessHere(said.command, { shell, cwd: startsIn, roots: [e.rootPath, ...this.#foldersOf(e)], userHome: homeOf, mossHome: this.#o.home, os: hostOsOf(), reads: this.#o.readRules });
    // What holds at every level: the folders where other environments' appear in its bot's work folder, which only MOSS makes.
    const realHome = e.bot === undefined ? undefined : realOf(() => realpathSync.native(this.#o.home));
    if (realHome !== undefined && WRITE_EFFECTS.includes(effectOf(raw.toolKind)) && resolved.paths.some((p) => inLiveFolders(p, realHome, e.bot!, hostOsOf()))) {
      return refused("live-folders", "that is where the folders of other environments appear, and only MOSS makes entries there");
    }
    const askEffect = effectOf(raw.toolKind);
    const writes = WRITE_EFFECTS.includes(askEffect);
    const special = resolved.paths.some((p) => homeReach(this.#o.home, p, e.rootPath) === "inside" && !allInMemory([p], e.memory) && !(work !== undefined && reachesInside(p, work) && this.#ownRoot(p, e.bot) !== undefined))
      || ((askEffect === "read" || askEffect === "search" || writes) && this.#o.userHome !== undefined && resolved.paths.some((p) => secretPlaceOf(p, { userHome: this.#o.userHome!, os: hostOsOf(), cwd: e.rootPath }) !== undefined))
      || (writes && ((e.bot !== undefined && resolved.paths.some((p) => this.#childRunsLater(e, p))) || writesRunLater({ effect: askEffect, paths: resolved.paths, computers: [e.computer] }, () => this.#o.fence)));
    // Where nothing is sandboxed such a place is the reviewer's to read, and what it doesn't pass is a card (`careful`).
    const careful = open && (special || (writes && homeOf !== undefined && resolved.paths.some((p) => runLaterByName(p, { os: hostOsOf(), userHome: homeOf, mossHome: this.#o.home }))));
    // The plugins' tool.before hooks, before the broker (best effort: see the header). A plugin's tool on the bridge
    // meets them where it runs (plugin-reach.ts), under its own name, so not here a second time.
    const pluginOnBridge = raw.mcp !== undefined && raw.mcp.server === e.serverName && e.bridgeTools.includes(raw.mcp.tool)
      && !this.#ownTool(e, raw.mcp.tool);
    if (this.#o.hooks !== undefined && e.backend.id !== HOOKED_IN_RUNTIME_BACKEND && !pluginOnBridge) {
      const hooks = this.#o.hooks();
      if (hooks === undefined) return refused("hooks-not-up", "MOSS is still starting its plugins, so try it again in a moment");
      // `"none"`: no hooks to wait for (plugins off, the registry gave up): on to the broker, as with no hooks at all.
      if (hooks !== "none") {
        const bot = e.bot;
        const session: HookSession = {
          id: e.id, kind: bot === undefined ? "coding" : "agent", computer: e.computer, ...(bot === undefined ? {} : { bot }), backend: e.backend.id,
          caller: { kind: "session", sessionId: e.id, sessionKind: bot === undefined ? "coding" : "agent", ...(bot === undefined ? {} : { bot }) } as HookSession["caller"],
        };
        // Under MOSS's tool names (execute → Bash, edit → Edit or Write, …), ACP's own kind kept as `acpKind`.
        const call = acpHookCall(raw);
        const verdict = await hooks.toolBefore(session, { name: call.name, callId: raw.toolCallId }, call.input, signal);
        if (verdict.deny !== undefined) {
          return refused("plugin-hook", "a plugin the person uses doesn't allow it");
        }
      }
    }
    // Fully automatic answers yes, at once and without a card, whatever mode the agent is in and whatever it asks about. (A program that
    // asks in its own mode that asks nothing does it for a rule of its maker's or of the person's own settings there.)
    // (A chat's deletion for good is MOSS's own question, which stays at every level.)
    if (this.#levelOf(e) === "automatic" && !(e.chat === true && askEffect === "delete")) {
      const yes = raw.options.find((o) => o.kind === "allow_once");
      if (yes !== undefined) {
        e.transcript.call({ ts: this.#o.clock.now(), type: "permission", toolCallId: raw.toolCallId, toolKind: raw.toolKind, allowed: true, by: "level" });
        return { outcome: "selected", optionId: yes.optionId };
      }
    }
    // Its own memory: free at every level but read-only, as a bot's own is.
    if (allInMemory(resolved.paths, e.memory) && (askEffect === "read" || askEffect === "search" || askEffect === "edit")) {
      const allowed = askEffect !== "edit" || this.#levelOf(e) !== "read-only";
      e.transcript.call({ ts: this.#o.clock.now(), type: "permission", toolCallId: raw.toolCallId, toolKind: raw.toolKind, allowed, by: "own-memory" });
      const option = raw.options.find((o) => o.kind === (allowed ? "allow_once" : "reject_once"));
      return option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" };
    }
    // A chat's command, held by its sandbox, and a change in its own folder (`agents/chat.ts`). A plugin's tool is none of these.
    if (e.chat === true && raw.mcp === undefined && (askEffect !== "execute" || e.sandboxHeld === true) && this.#levelOf(e) !== "read-only" && freeInChat(askEffect, resolved.paths, e.rootPath, this.#foldersOf(e))) {
      const allow = raw.options.find((o) => o.kind === "allow_once");
      if (allow !== undefined) {
        e.transcript.call({ ts: this.#o.clock.now(), type: "permission", toolCallId: raw.toolCallId, toolKind: raw.toolKind, allowed: true, by: "own-folder" });
        return { outcome: "selected", optionId: allow.optionId };
      }
    }
    // Every path goes to the broker; the card lists the fenced ones first.
    const fenced = resolved.paths.filter((p) => this.#o.fence.touches([p]) !== null);
    const paths = fenced.length === 0 ? resolved.paths : [...fenced, ...resolved.paths.filter((p) => !fenced.includes(p))];
    const ask: AgentPermissionAsk = { ...e.transcript.redacted(raw), options: raw.options, paths };
    // A move or a delete whose input names a file the listing didn't read: what was listed is known to be incomplete,
    // so the request is unresolved (a card every time, ahead of rule 3 and the level), and the card says why.
    const own = effectOf(ask.toolKind);
    // (A deletion stays one: it asks at every level below fully automatic as it is.)
    // (Where the reviewer reads it, `careful`, it stays what it is, so that it is told what is done to which file.)
    const effect: ActionEffect = special && !careful && own !== "delete" ? "other" : own;
    const unlisted = over || ((effect === "move" || effect === "delete") && namesUnlistedPaths(raw.rawInput));
    // At ask a bot's agent's command is a card every time unless its backend draws the child by the bot's builder and the
    // bot holds the child's root (a grant covering it), asked now: a grant withdrawn mid-run cards again. Fails closed.
    // From ask for risky actions up it is judged as the bot's own commands are: the harmless at once, the reviewer reads the rest.
    // A built-in tool the in-process backend can't classify: a card every time, for every agent (never "other").
    const heldCommand = e.bot === undefined || effect !== "execute" || await this.#childCommandsHeld(e);
    const alwaysCard = ask.toolKind === UNCLASSIFIED_TOOL_KIND || (e.chat === true && effect === "delete") || (!heldCommand && !REVIEWED.has(this.#levelOf(e)));
    // At accept edits a coding session's file edit is free only where its sandbox writes (the owner's ruling, 2026-12-01):
    // a path outside those folders asks on a card (the broker, `outsideWriteRoots`). A bot's OWN coding agent is judged the same way,
    // against its sandbox's write folders (`writable`: its policy's, or its root), as the owner's "tie them" ruling reaches it too.
    const outsideRoots = !open && effect === "edit" && !unlisted && ask.paths.length > 0 && this.#levelOf(e) === "accept-edits" && !(await this.#insideWriteRoots(e, ask.paths));
    const req: ApprovalRequest & { pathsUnresolved?: boolean; pathsUnlisted?: boolean; cardAlways?: boolean; outsideWriteRoots?: boolean } = {
      ...(unlisted ? { pathsUnresolved: true, pathsUnlisted: true } : {}),
      ...(outsideRoots ? { outsideWriteRoots: true } : {}),
      ...(alwaysCard ? { cardAlways: true } : {}),
      kind: "agent-permission",
      session: e.id,
      ...(e.bot === undefined ? {} : { bot: e.bot }),
      origin,
      computers: [e.computer],
      ...(this.#routineLevelOf(e) === undefined ? {} : { level: this.#routineLevelOf(e)! }),
      effect,
      // R5: a command of an agent whose sandbox MOSS admitted runs inside it (never unsandboxed), so it is contained;
      // a bot's agent's in a folder its bot doesn't hold isn't: the reviewer reads it.
      // One with no sandbox is contained only where its command is plainly harmless (`approvals/harmless-command.ts`).
      ...(effect === "execute" && (open ? harmless : e.sandboxHeld === true && heldCommand) ? { contained: true } : {}),
      ...(careful ? { careful: true } : {}),
      ...(open && effect === "execute" && startsIn !== undefined ? { cwd: startsIn } : {}),
      paths: ask.paths,
      // No rule from a bot's agent's card (the adversarial review): its request carries its bot's id, so an "always" saved
      // there would answer the bot's own calls too. Without a rule key the card offers no "always".
      ...(e.bot !== undefined || special || ruleKeyOf(e.backend.id, ask) === undefined ? {} : { ruleKey: ruleKeyOf(e.backend.id, ask)! }),
      fields: cardFields(e, ask),
      // What the agent says its command is for: the card's sentence, which says whose word it is.
      ...(effect === "execute" ? { words: { described: { text: (ask.rawInput as { description?: unknown } | undefined)?.description } } } : {}),
      agent: {
        backend: e.backend.id,
        toolCallId: ask.toolCallId,
        toolKind: ask.toolKind,
        title: ask.title,
        ...(ask.rawInput === undefined ? {} : { rawInput: ask.rawInput }),
        ...(ask.mcp === undefined ? {} : { mcp: ask.mcp }),
        bridge: { server: e.serverName, tools: e.bridgeTools },
        options: ask.options,
      },
    };
    const waited = this.#waitsForPerson(e, cardTitleOf(ask));
    let decision: Awaited<ReturnType<ApprovalBroker["request"]>>;
    try { decision = await this.#o.approvals.request(req, signal ? { signal } : {}); } finally { waited(); }
    // The turn or the session ended while the card was out: an allow that was already on its way doesn't count, for
    // every backend, whatever it checks itself.
    if (decision.allowed && (signal?.aborted === true || e.gone.signal.aborted)) {
      e.transcript.call({ ts: this.#o.clock.now(), type: "permission", toolCallId: ask.toolCallId, toolKind: ask.toolKind, allowed: false, by: "cancelled", ...(decision.cardId ? { cardId: decision.cardId } : {}) });
      return { outcome: "cancelled" };
    }
    e.transcript.call({
      ts: this.#o.clock.now(), type: "permission", toolCallId: ask.toolCallId, toolKind: ask.toolKind,
      allowed: decision.allowed, by: decision.by, ...(decision.cardId ? { cardId: decision.cardId } : {}), ...(decision.remembered ? { remembered: true } : {}),
    });
    if (!decision.allowed) {
      const why = decision.by === "card" ? "the person said no" : decision.by === "level" ? (this.#levelOf(e) === "read-only" ? "this session only reads" : "this session's level doesn't allow it") : decision.by === "expired" ? "nobody answered in time"
        : decision.by === "held" || decision.by === "fence" ? "it would change what runs by itself later, and nobody is here to allow it"
        : decision.by === "unasked" ? "it needs the person's yes, and nobody asked for this work: say in your report what is still open" : undefined;
      if (why !== undefined) this.#tellAgent(e, refusalWords(ask.title, why));
    }
    return acpOutcomeFor(decision, ask.options);
  }

  /** Says something to the agent from MOSS: into the running turn where it takes messages there, else with its next message. ACP has no place
   *  for a reason in a permission's answer. MOSS's own agent gets its reasons in the answer itself. */
  #tellAgent(e: Entry, text: string): void {
    if ((e.backend as { inProcess?: boolean }).inProcess === true || (e.toldNow ??= new Set()).has(text)) return;
    e.toldNow.add(text);
    const later = () => { if ((e.untold ??= []).length < 8) e.untold.push(text); };
    // It waits for the next message from now on: that one may be put together before the moment below comes.
    later();
    // After the answer it belongs to is on its way.
    setTimeout(() => {
      const session = e.session, at = e.untold?.indexOf(text) ?? -1;
      if (at < 0 || session?.steer === undefined || session.canSteer?.() !== true) return;
      e.untold!.splice(at, 1);
      void session.steer({ text }).then((took) => { if (took === "refused") later(); }, later);
    }, 0);
  }

  /** A permission request that nobody has answered for a minute: its bot is told, once until none waits any more, so that it can go on with
   *  something else or say so to the person. It can't answer for them. Returns what to call when the answer is there. */
  #waitsForPerson(e: Entry, what: string): () => void {
    const parent = this.#o.host.get(e.id)?.parent;
    // (One run here for another environment: that one shows the card too, and tells its bot, `followCards`.)
    if (e.bot === undefined || e.peer !== undefined || parent === undefined) return () => {};
    return this.#botHearsIt(e, () => !e.gone.signal.aborted, parent, `Your agent "${lineOf(e.title ?? e.backend.id, 120)}" (${e.id}) waits for the person's answer: it asked to ${what}.`);
  }

  /** The same for an agent run for this environment on another one (remote.ts): what it waits on is that one's card, which this one shows too
   *  (approvals/cards-there.ts). Its own word there comes to its bot no other way. */
  followCards(cards: Pick<ApprovalBroker, "watch">): Unsubscribe {
    const waiting = new Map<string, () => void>();
    const off = cards.watch((ev) => {
      if (ev.type === "resolved") { waiting.get(ev.cardId)?.(); waiting.delete(ev.cardId); return; }
      const { id, kind, session } = ev.card;
      const r = session === undefined ? undefined : this.#remote.get(session);
      if (kind !== "agent-permission" || r?.bot === undefined || r.parent === undefined || waiting.has(id)) return;
      waiting.set(id, this.#botHearsIt(r, () => this.#remote.get(r.id) === r, r.parent, `Your agent "${lineOf(this.#o.host.get(r.id)?.title ?? r.backend, 120)}" (${r.id}) on ${r.computer} waits for the person's answer to a card.`));
    });
    return () => { off(); for (const end of waiting.values()) end(); waiting.clear(); };
  }

  #botHearsIt(e: Waits & { id: string }, there: () => boolean, parent: string, says: string): () => void {
    e.waits = (e.waits ?? 0) + 1;
    const timer = this.#o.clock.setTimeout(() => {
      if (e.waitTold === true || !there()) return;
      e.waitTold = true;
      void this.#o.host.deliver(parent, { from: "notice", label: "Its agent waits", text: `${says} It goes on by itself once they have answered; you can't answer for them. Go on with something else meanwhile, or tell them.` })
        .catch((err: unknown) => this.#o.log?.(`[agents] ${e.id}: its bot wasn't told that it waits: ${err instanceof Error ? err.message : String(err)}`));
    }, BOT_TOLD_AFTER_MS);
    return () => {
      this.#o.clock.clearTimeout(timer);
      e.waits = Math.max(0, (e.waits ?? 1) - 1);
      if (e.waits === 0) delete e.waitTold;
    };
  }

  /** Whether the person is there to be asked: it is their own session, or they have written in this one a bot started. */
  #personThere(e: Entry): boolean {
    return e.peer === undefined && (e.bot === undefined || (this.#o.host as Partial<Pick<SessionHost, "personWrote">>).personWrote?.(e.id) === true);
  }

  /** What MOSS has to say to the agent beside this message, once: kept with it, for a message the running turn didn't take goes again. */
  #newsFor(e: Entry, input: TurnInput): readonly string[] {
    const had = (e.news ??= new WeakMap()).get(input);
    if (had !== undefined) return had;
    const here = this.#hereLine(e);
    const news = [...(here === undefined ? [] : [here]), ...(e.untold?.splice(0) ?? [])];
    e.news.set(input, news);
    return news;
  }

  /** Said once to an agent a bot started, with the first message after the person wrote in its session themselves. */
  #hereLine(e: Entry): string | undefined {
    if (e.bot === undefined || e.toldHere === true || !this.#personThere(e) || (e.backend as { inProcess?: boolean }).inProcess === true) return undefined;
    e.toldHere = true;
    return "[The person has written in this session themselves: they are here now, and you may ask them.]";
  }

  /** A question of the agent's: the question card where the person is there. In a session a bot started and the person hasn't written in, it is
   *  answered at once with what its instructions say of questions, so it never hangs and never gets a bare no. */
  async #question(e: Entry, form: AgentForm, turnSignal: AbortSignal | undefined): Promise<FormAnswer> {
    const signal = AbortSignal.any([e.gone.signal, ...(turnSignal === undefined ? [] : [turnSignal])]);
    const bridge = this.#personThere(e) ? this.#o.plans?.()?.canUseTool?.(e.id, async () => ({ behavior: "deny", message: "" })) : undefined;
    if (bridge === undefined) {
      const words = e.bot === undefined ? "Nobody can be asked here: decide yourself, or put the question in your reply." : worksAlone(`the bot "${e.bot}"`);
      const content = answeredWith(form, words);
      if (content !== undefined) return { action: "accept", content };
      this.#tellAgent(e, `[MOSS, on your question: ${words}]`);
      return { action: "decline" };
    }
    const answers: Record<string, string> = {};
    for (const questions of cardQuestions(form)) {
      const said = await bridge("AskUserQuestion", { questions }, { signal, toolUseID: `ask-${randomBytes(8).toString("hex")}` } as Parameters<typeof bridge>[2]);
      const input = said?.behavior === "allow" ? said.updatedInput as { answers?: Record<string, unknown>; annotations?: Record<string, { notes?: unknown }> } | undefined : undefined;
      const given = input?.answers;
      if (signal.aborted) return { action: "decline" };
      if (given === undefined) {
        this.#tellAgent(e, "[MOSS, on your question: the person didn't answer it. Go on without an answer.]");
        return { action: "decline" };
      }
      for (const [q, a] of Object.entries(given)) if (typeof a === "string") answers[q] = a;
      // ACP form values have no field for the person's notes. Keep the selected
      // value intact and pass their words along the same way as other free text.
      const notes = questions.flatMap(({ question }) => {
        const note = input?.annotations?.[question]?.notes;
        return typeof note === "string" && note.trim() ? [`${JSON.stringify(question)}: ${JSON.stringify(note)}`] : [];
      });
      if (notes.length > 0) this.#tellAgent(e, `[The person's notes on your questions:\n${notes.join("\n")}]`);
    }
    const { answer, unsaid } = formContent(form, answers);
    if (unsaid.length > 0) this.#tellAgent(e, `[The person's own answer, which your form has no place for:\n${unsaid.join("\n")}]`);
    return answer;
  }

  /** A page the agent wants opened (a sign-in): always the person's, on a card that names its site; only their yes opens it. */
  async #page(e: Entry, page: AgentPage, turnSignal: AbortSignal | undefined): Promise<boolean> {
    const open = this.#o.openPage;
    const url = URL.canParse(page.url) ? new URL(page.url) : undefined;
    if (open === undefined || e.peer !== undefined || url === undefined || url.protocol !== "https:" || url.username !== "" || url.password !== "" || page.url.length > 4_096) return false;
    const signal = AbortSignal.any([e.gone.signal, ...(turnSignal === undefined ? [] : [turnSignal])]);
    const waited = this.#waitsForPerson(e, `open a page of ${url.host}`);
    try {
      const said = await this.#o.approvals.request({
        kind: "elicitation", session: e.id, ...(e.bot === undefined ? {} : { bot: e.bot }), origin: "user", computers: [], effect: "other",
        fields: {
          title: { type: "text", text: "Open this page?" },
          what: { type: "text", text: "A coding agent asks you to go on in your browser." },
          host: { type: "text", text: url.host },
          source: { type: "rows", rows: [{ label: "Agent", value: sealedText(e.backend.id, 4000) }, ...(page.message === "" ? [] : [{ label: "It says", value: lineOf(e.transcript.redacted(page.message), 300) }])] },
        },
        words: { title: "Open a page?", does: "open a page in your browser" },
        options: [{ id: "decline", kind: "deny", label: "Not now" }, { id: "open", kind: "approve", label: "Open" }],
      } as ApprovalRequest, { signal });
      if (!said.allowed || signal.aborted) return false;
      await open(e.id, url.toString());
      return true;
    } catch {
      return false;
    } finally { waited(); }
  }

  // ---------------------------------------------------------------------------------------------
  // The bot's tools
  // ---------------------------------------------------------------------------------------------

  /** Why an agent this computer placed elsewhere can't be reached: its computer is off (its link down through the offline
   *  window, waiting out what is left of it, as the outbox does), or was removed from the person's computers. Undefined
   *  for any other session, or one whose computer can be reached. A message to it is then refused at once, "Not
   *  delivered: <why>". */
  async placedOff(sessionId: string): Promise<string | undefined> {
    return (await this.#placedOffWhy(sessionId))?.why;
  }

  /** `placedOff`, with whether the computer was removed from the person's computers (final: it is never waited for). */
  async #placedOffWhy(sessionId: string): Promise<{ why: string; removed: boolean } | undefined> {
    const placed = this.#remote.get(sessionId);
    // A stopped agent a message would open there again is the same: its computer is asked first, and it stays stopped if that is off.
    const stopped = placed === undefined && this.#peers !== undefined && this.canResume(sessionId) ? this.#o.host.get(sessionId) : undefined;
    const computer = placed?.computer ?? (stopped !== undefined && stopped.computer !== this.#o.computer ? stopped.computer : undefined);
    if (computer === undefined || this.#peers === undefined) return undefined;
    const device = placed?.device || this.#peers.knownDevice(computer);
    if (device === undefined) return undefined;
    try {
      return (await this.#peers.reachable(device, computer)) ? undefined : { why: `${computer} is off`, removed: false };
    } catch (err) {
      if (isNotDeliveredOff(err)) return { why: String(err.detail?.["why"]), removed: err.detail?.["removed"] === true };
      throw err;
    }
  }

  /** `TaskStop`: a bot stops one of its own agents (the user may stop any). */
  /** `hadEnded`: it was over before this call, and the call sent nothing anywhere. */
  async stop(sessionId: string, by: { bot?: string } = {}): Promise<{ hadEnded: boolean }> {
    const view = this.#o.host.get(sessionId);
    if (!view || (view.kind !== "agent" && view.kind !== "coding")) throw new ContractError("not_found", `no agent ${sessionId}`);
    if (by.bot !== undefined && view.bot !== by.bot) throw new ContractError("refused", "a bot may stop only its own agents");
    // An agent on a computer that is off (its link down through the offline window): refused, and it isn't stopped here
    // either; nothing waits to stop it later, and a later TaskStop tries again.
    const placed = this.#remote.get(sessionId);
    const device = placed === undefined ? undefined : placed.device || this.#peers?.knownDevice(placed.computer);
    if (placed !== undefined && device !== undefined && this.#peers !== undefined && !(await this.#peers.reachable(device, placed.computer))) {
      throw new ContractError("computer_offline", `Not delivered: ${placed.computer} is off, so ${sessionId} wasn't stopped and may still be running there`, { computer: placed.computer, notDelivered: true });
    }
    const ended = view.status === "stopped" || view.status === "failed";
    // (A stop that computer never took is sent again below: it reads as ended here, and this call is the one that stops it.)
    const owed = this.#peers?.stopOwed(sessionId) === true;
    await this.#o.host.stop(sessionId, "stopped");
    // The stop that computer didn't take within the window (its link dropped meanwhile) is given up, never kept: the bot
    // is never told "Stopped" before it is. A TaskStop of the ended session tries it again.
    const failed = await this.#peers?.stopSettled(sessionId, { again: ended });
    if (failed?.why === "unreachable") throw new ContractError("computer_offline", `Not delivered: ${failed.computer} is off, so the stop didn't reach it; ${sessionId} may still be running there`, { computer: failed.computer, notDelivered: true });
    if (failed !== undefined) throw new ContractError("timeout", `Not confirmed: ${failed.computer} didn't confirm the stop, so ${sessionId} may still be running there`, { computer: failed.computer, notDelivered: true });
    return { hadEnded: ended && !owed };
  }

  /** Whether a bot's agent's commands run without a card (`childCommandsHeld`): only a backend that draws the child by
   *  the bot's builder (`drawsBotChildSandbox`), and only while the bot holds its root. False on any doubt. */
  async #childCommandsHeld(e: Entry): Promise<boolean> {
    if (e.bot === undefined) return false;
    if (opensAt(this.#levelOf(e), this.#o.opensOn?.())) return true;
    if ((e.backend as { drawsBotChildSandbox?: boolean }).drawsBotChildSandbox !== true) return false;
    try {
      // The root still leads where it led at the start: its real path recorded then is still a real path, and the
      // folder the bot named still resolves to it. Re-pointed or swapped: not held (its working folder stays the one
      // fixed at the start).
      if ((await realpath(e.rootPath)) !== e.rootPath || (await realpath(this.#rootAsAsked(e.root))) !== e.rootPath) return false;
      return this.#o.childCommandsHeld?.({ bot: e.bot, ...(e.parent === undefined ? {} : { parent: e.parent }), rootPath: e.rootPath, level: this.#levelOf(e) }) === true;
    } catch {
      return false;
    }
  }

  /** Whether a bot's agent's change of `path` is a run-later place: the names always (`runLaterByName`), and the
   *  child's drawn denies and the path classes when `childRunsLater` is given. True on any doubt. */
  #childRunsLater(e: Entry, path: string): boolean {
    if (opensAt(this.#levelOf(e), this.#o.opensOn?.())) return false;
    try {
      if (this.#o.userHome !== undefined && runLaterByName(path, { os: hostOsOf(), userHome: this.#o.userHome, mossHome: this.#o.home })) return true;
      if (this.#o.childRunsLater === undefined || e.bot === undefined) return false;
      const fence = this.#fenceOf(e);
      return this.#o.childRunsLater({ bot: e.bot, rootPath: e.rootPath, level: this.#levelOf(e), fence }, path);
    } catch {
      return true;
    }
  }

  /** Whether `backend` is one of MOSS's own sandboxed coding agents (`moss`, `moss-code`) here: the id is a
   *  reserved one (no plugin's backend may take it), it resolves to that backend, and the backend says it is installed,
   *  its own, at a tested version and sandboxed. A bot starts one with no card (the controller's ruling); any other
   *  backend follows the level (`agentStartPolicy`). */
  async isContainedBackend(backend: string): Promise<boolean> {
    if (!RESERVED_BACKEND_IDS.has(backend)) return false;
    const b = this.#backend(backend);
    if (b === undefined || b.quirks.placement !== "local") return false;
    const d = await b.detect().catch(() => undefined);
    return d !== undefined && d.installed && d.identityOk && d.versionOk && d.sandboxed;
  }

  /** The titles of `bot`'s agents that run now: started and not yet finished, stopped or failed (a finished one waits idle). */
  running(bot: string): string[] {
    return this.#o.host.list({ kind: "agent", bot }).filter((v) => v.status !== "idle" && v.status !== "stopped" && v.status !== "failed").map((v) => v.title ?? v.backend ?? v.id);
  }

  /** The background agents, as lane D's `ListAgents` lists them (in place of the host's own `agent` rows). The user's
   *  coding sessions stay the host's rows. Views carry no content. */
  list(): SessionView[] {
    return this.#o.host.list().filter((v) => v.kind === "agent");
  }

  /** Reattaches every agent and coding session a restart left dormant (lane D's `reattach` hook). */
  async reattachAll(views: readonly SessionView[]): Promise<void> {
    // Each takes some milliseconds: with many, the engine answers in between.
    let until = performance.now() + REATTACH_SLICE_MS;
    let later = false;
    for (const was of views) {
      if (performance.now() > until) {
        await new Promise<void>((r) => setTimeout(r, 0));
        if (this.#closed) return;
        until = performance.now() + REATTACH_SLICE_MS;
        later = true;
      }
      try {
        // (What was done with it in between holds.)
        this.reattach(later ? this.#o.host.get(was.id) ?? was : was);
      } catch (err) {
        this.#o.log?.(`agents: reattaching ${was.id} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** Lane K's side of lane D's hooks (#176): `agents` for `botToolDefs`' `ListAgents`, `setAgentModel` for
   *  `sessionsMethods`' `session.setModel`, and `reattach` for `BotService`'s dormant agent sessions. */
  sessionHooks(): AgentSessionHooks {
    return {
      agents: { list: () => this.list(), waitingForBackend: (id) => this.waitingForBackend(id), missingProgram: (id) => this.missingProgram(id), placedOff: (id) => this.placedOff(id), resumable: (id) => this.canResume(id) },
      setAgentModel: (id, model, effort) => this.setModel(id, model, effort),
      setAgentOption: (id, option, value) => this.setOption(id, option, value),
      agentOffers: (id) => this.offers(id),
      setAgentFolder: (id, folder, on) => this.setFolder(id, folder, on),
      changeAgentFolder: (id, folder) => this.changeFolder(id, folder),
      setAgentStyle: (id, style) => this.setStyle(id, style),
      setAgentMany: (id, on) => this.setManyAgents(id, on),
      setAgentCompactAt: (id, size) => this.setCompactAt(id, size),
      setAgentLevel: (id, level, planning) => this.setLevel(id, level, planning),
      startAgentPlan: (id) => this.startPlan(id),
      pluginsSwitched: () => this.pluginsSwitched(),
      followedLevel: (id) => { const of = this.#o.host.get(id)?.computer; return of === undefined ? undefined : this.#o.levelOf?.(of); },
      reattach: (views) => this.reattachAll(views),
    };
  }

  /** The backend of an agent or coding session on this computer and the config options its running agent reported (none
   *  before its first turn starts it), for `models.list {session}`; undefined: not such a session here. */
  sessionOptions(sessionId: string): { backend: AgentBackend; options: ReturnType<NonNullable<AgentSession["configOptions"]>> | undefined; session: AgentSession | undefined } | undefined {
    const e = this.#entries.get(sessionId);
    return e === undefined ? undefined : { backend: e.backend, options: e.driver.session?.configOptions?.(), session: e.driver.session };
  }

  /** `session.setConfig`: the person's pick of one of the running agent's other options (never the model, effort or the
   *  approval level's mode). The agent may refuse it; a session that hasn't started has none to set. */
  async setOption(sessionId: string, option: string, value: string): Promise<void> {
    const e = this.#entries.get(sessionId);
    if (!e) throw new ContractError("not_found", `no agent ${sessionId} on this environment`);
    const s = e.driver.session;
    if (s?.setOption === undefined) throw new ContractError("refused", "this agent has no option to set yet");
    await s.setOption(option, value);
  }

  #levelNotes(backend: Pick<AgentBackend, "id">, session?: AgentSession): { levelNotes?: Partial<Record<Level, string>> } {
    if (!(backend instanceof AcpAgentBackend)) return {};
    const notes = levelNotesOf(backend.levelModes, (backend.name ?? backend.id).slice(0, 60), (session as Partial<Pick<AcpAgentSession, "offeredModes">> | undefined)?.offeredModes?.());
    return notes === undefined ? {} : { levelNotes: notes };
  }

  /** What a session's agent takes from the person: whether a message joins its running turn, whether MOSS can compact it, its own
   *  commands and the plugins' skills in its reach. One that hasn't run yet: as its backend's last session said. An agent that is given
   *  the plugins' skills as its own (Claude Code) says them itself. */
  async offers(sessionId: string): Promise<AgentOffers> {
    const e = this.#entries.get(sessionId);
    if (!e) {
      // Its agent runs on another environment, which says it. A message to it always waits for the turn's end, and only it compacts.
      const there = await this.#remote.get(sessionId)?.driver.offers().catch(() => undefined);
      const rest = this.#sized(sessionId);
      if (rest !== undefined) {
        const last = this.#offered.get(rest.backend.id);
        return { commands: [...(last?.commands ?? [])], joins: last?.joins ?? rest.backend.compacts === true, compacts: rest.backend.compacts === true, ...(this.#canPlan({ ...rest, id: sessionId }) ? { plans: true as const } : {}), ...this.#levelNotes(rest.backend), ...((many) => (many === undefined ? {} : { manyAgents: many }))(this.#manyOf(rest)), ...this.#placesOf(rest) };
      }
      return { ...(there ?? { commands: [] }), joins: false, compacts: false };
    }
    const own = e.driver.commands();
    const joins = e.driver.takesMidTurn();
    const last = this.#offered.get(e.backend.id);
    const said = { commands: own !== undefined && own.length > 0 ? own : last?.commands ?? [], joins: joins ?? last?.joins ?? (e.backend.quirks.turns.steering !== undefined || e.backend.compacts === true) };
    const placed = new Set((e.parts?.skills ?? []).map((s) => s.name));
    const isSkill = (name: string) => placed.has(name.slice(name.lastIndexOf(":") + 1));
    const reported = said.commands.map((c) => ({ ...c, kind: isSkill(c.name) ? "skill" as const : "command" as const }));
    if (own !== undefined || joins !== undefined) this.#offered.set(e.backend.id, { joins: said.joins, commands: reported });
    const skills = reported.some((c) => c.kind === "skill") ? [] : (await this.#skillsOf(e)).map((s) => ({ name: s.name, description: s.description.replace(/\s+/g, " ").trim().slice(0, 500), kind: "skill" as const }));
    return { joins: said.joins, compacts: e.backend.compacts === true, ...(this.#canPlan(e) ? { plans: true as const } : {}), ...this.#levelNotes(e.backend, e.session), ...(this.#takesFolders(e) && besideOf(e.backend).sideChats === true ? { sideChats: true as const } : {}), ...(this.#takesFolders(e) ? { folders: [...(e.daemon.folders ?? [])] } : {}), ...(this.#changesFolder(e) ? { changesFolder: true as const } : {}), ...this.#stylesOf(e), ...((many) => (many === undefined ? {} : { manyAgents: many }))(this.#manyOf(e)), ...this.#placesOf(e), commands: [...skills, ...reported].slice(0, 1_000) };
  }

  /** The person's own session, run here: the one kind that is given more folders and an answer style. */
  #takesFolders(e: Pick<Entry, "bot">): boolean { return e.bot === undefined; }

  /** The session's further folders as they really are now; one that is gone, or that it may not have any more, is left out. */
  #foldersOf(e: Entry): string[] {
    return (e.daemon.folders ?? []).flatMap((f) => { try { return [this.#rootPath(f)]; } catch { return []; } });
  }

  /** `session.addFolder` and `session.removeFolder`: a folder of this environment's home the session works in beside its own, held to
   *  what its own folder is. In force from its next turn: the agent is opened again with the list, and told of it. */
  async setFolder(sessionId: string, folder: string, on: boolean): Promise<void> {
    const r = this.#remote.get(sessionId);
    if (r) {
      const folders = await r.driver.setFolder(folder, on);
      const { folders: _were, ...rest } = r.daemon;
      return this.#keepOf(r, { ...rest, ...(folders.length === 0 ? {} : { folders }) });
    }
    const e = this.#entries.get(sessionId);
    if (!e) throw new ContractError("not_found", `no session ${sessionId} runs on this environment`);
    if (!this.#takesFolders(e)) throw new ContractError("refused", "Only your own sessions take more folders.");
    const now = e.daemon.folders ?? [];
    let next: string[];
    if (on) {
      const real = await this.#rootPathAsync(folder);
      if (!(await stat(real)).isDirectory()) throw new ContractError("invalid", "That is a file. Choose the folder it is in.");
      if ([e.rootPath, ...this.#foldersOf(e)].some((f) => reachesInside(real, f))) throw new ContractError("refused", "The session works in that folder already.");
      if (now.length >= FOLDERS_MAX) throw new ContractError("refused", `A session takes ${FOLDERS_MAX} more folders at most.`);
      next = [...now, folder];
    } else {
      next = now.filter((f) => f !== folder);
      if (next.length === now.length) throw new ContractError("not_found", "The session doesn't have that folder.");
    }
    const { folders: _was, ...rest } = e.daemon;
    this.#keep(e, { ...rest, ...(next.length === 0 ? {} : { folders: next }), foldersUntold: true });
    if (e.session !== undefined) e.toolsRestart = true;
  }

  /** Whether the session can go on in another folder: MOSS's own agent opens its saved conversation from any; another's lies in its own
   *  program's folders. A side chat stays where its session is, a project's in the project's folder, and a chat has none of its own. */
  #changesFolder(e: Entry): boolean {
    const v = this.#o.host.get(e.id);
    return e.backend.id === MOSS_CODE_ID && e.bot === undefined && e.chat !== true && v?.kind === "coding" && v.sideOf === undefined && v.project === undefined;
  }

  /** `session.changeFolder`: from its next turn on the session works in another folder of this environment's home, held to what a new
   *  session's is. Its agent is opened there on its saved conversation and told of it; if that can't be, it stays where it was. */
  async changeFolder(sessionId: string, folder: string): Promise<void> {
    const e = this.#entries.get(sessionId);
    const refuse = (why: string) => new ContractError("refused", why);
    if (!e) throw this.#remote.has(sessionId) ? refuse("Its agent runs on another environment. Change the folder there.") : new ContractError("not_found", `no session ${sessionId} runs on this environment`);
    if (!this.#changesFolder(e)) throw refuse("Only a session of MOSS's own agent can go on in another folder.");
    const v = this.#o.host.get(sessionId)!;
    if ((this.#o.host as { handing?(id: string): unknown }).handing?.(sessionId) !== undefined) throw refuse("This session is being moved to another environment.");
    if (v.status !== "idle") throw refuse("This session is working. Change its folder when it is done, or stop it first.");
    if ((v.waiting?.tasks ?? 0) + (v.waiting?.children ?? 0) > 0) throw refuse("Something still runs in this session. Stop it first, then change its folder.");
    const real = await this.#rootPathAsync(folder);
    if (!(await stat(real)).isDirectory()) throw new ContractError("invalid", "That is a file. Choose the folder it is in.");
    if (real === e.rootPath) throw refuse("The session works in that folder already.");
    // What it was given beside the old folder stays, but for what lies in the new one.
    const beside = (e.daemon.folders ?? []).filter((f) => { try { return !reachesInside(this.#rootPath(f), real); } catch { return false; } });
    await this.moveSession(sessionId, { computer: e.computer, root: folder, fresh: false }, { folders: beside.length === 0 ? undefined : beside, rootWas: e.rootPath });
    // The branches its turns ended on were the old folder's.
    (this.#o.host as { setWorkBranches?(id: string, branches: readonly string[]): void }).setWorkBranches?.(sessionId, []);
  }

  #stylesOf(e: Entry): Pick<AgentOffers, "style"> {
    const styles = this.#o.outputStyles;
    return styles === undefined || !this.#takesFolders(e) ? {} : { style: { now: e.daemon.style ?? DEFAULT_STYLE, list: styles.list(e.rootPath).slice(0, 100).map((s) => ({ name: s.name, description: s.description.slice(0, 500) })) } };
  }

  /** The chosen style's own words; none for the agent's own way, or for one that is gone. */
  #styleText(e: Entry): string | undefined {
    const name = e.daemon.style;
    const body = name === undefined ? undefined : this.#o.outputStyles?.resolve(name, e.rootPath)?.body.trim();
    return body === "" ? undefined : body;
  }

  /** `session.setStyle`: how the session's agent answers from its next turn on. One that takes words in its system prompt is opened again
   *  with them there; any other is told in its next prompt. */
  async setStyle(sessionId: string, name: string): Promise<void> {
    const r = this.#remote.get(sessionId);
    if (r) {
      await r.driver.setStyle(name);
      const { style: _was, ...rest } = r.daemon;
      return this.#keepOf(r, { ...rest, ...(name === DEFAULT_STYLE ? {} : { style: name }) });
    }
    const e = this.#entries.get(sessionId);
    if (!e) throw new ContractError("not_found", `no session ${sessionId} runs on this environment`);
    if (!this.#takesFolders(e) || this.#o.outputStyles === undefined) throw new ContractError("refused", "Only your own sessions have an answer style.");
    if (name !== DEFAULT_STYLE && this.#o.outputStyles.resolve(name, e.rootPath) === null) throw new ContractError("not_found", "There is no such answer style.");
    if (name === (e.daemon.style ?? DEFAULT_STYLE)) return;
    const { style: _was, ...rest } = e.daemon;
    this.#keep(e, { ...rest, ...(name === DEFAULT_STYLE ? {} : { style: name }), styleUntold: true });
    if (e.session !== undefined && instructionDoorOf(e.backend.id, e.backend.quirks) === "system-prompt") e.toolsRestart = true;
  }

  #modelOf(e: AtRest): string | undefined { return e.model ?? this.#o.host.get(e.id)?.model ?? e.backend.defaultModel?.(); }

  /** The window of the model a session's agent runs on (`context-kept.ts`). One started for another environment has its default there. */
  windowOf(sessionId: string): number | undefined {
    const e = this.#sized(sessionId);
    const model = e === undefined ? this.#remote.get(sessionId)?.record.model ?? this.#o.host.get(sessionId)?.model : this.#modelOf(e);
    return windowOf(e?.said ?? keptContext(this.#o.home, sessionId)?.fill, model, this.#o.contextWindowOf);
  }

  /** The session's agent, or the record of one that was stopped here and that the person's next word takes up again. */
  #sized(sessionId: string): AtRest | undefined {
    const e = this.#entries.get(sessionId);
    if (e !== undefined) return e;
    const host = this.#o.host as SessionHost & Partial<Pick<DurableSessionHost, "canResume">>;
    const view = this.#remote.has(sessionId) ? undefined : host.get(sessionId);
    if (view === undefined || host.canResume?.(sessionId) !== true) return undefined;
    const backend = this.#backend(view.backend);
    const read = readAgentRecordFully(this.#o.home, sessionId, this.#o.readRecord);
    if (backend === undefined || read.kind !== "ok" || read.record.computer !== this.#o.computer) return undefined;
    return { id: sessionId, backend, daemon: read.record, ...(view.model === undefined ? {} : { model: view.model }), ...(view.bot === undefined ? {} : { bot: view.bot }) };
  }

  /** The same window, for an agent that takes another place to make its conversation short. */
  #compactWindow(e: AtRest): number | undefined {
    return !this.#takesFolders(e) || e.backend.compactsAt === undefined ? undefined : this.windowOf(e.id);
  }

  /** The size the person chose, in tokens. One kept as a share of the window, before sizes were, becomes the size it meant. */
  #compactSizeOf(e: AtRest, window: number): number | undefined {
    const { compactAt: share, ...rest } = e.daemon;
    if (share !== undefined) this.#keep(e, { ...rest, compactSize: rest.compactSize ?? sizeOfShare(window, share) });
    return e.daemon.compactSize;
  }

  /** What the agent is started with: a share of its model's window, or nothing for its own. */
  #compactShareOf(e: AtRest): { compactAt?: number } {
    const window = this.#compactWindow(e);
    if (window === undefined) return e.daemon.compactAt === undefined ? {} : { compactAt: e.daemon.compactAt };
    const size = this.#compactSizeOf(e, window);
    return size === undefined ? {} : { compactAt: thresholdOf(window, size) };
  }

  #placesOf(e: AtRest): Pick<AgentOffers, "compactAt"> {
    const window = this.#compactWindow(e);
    if (window === undefined) return {};
    const size = this.#compactSizeOf(e, window);
    return { compactAt: { size: size === undefined ? null : Math.min(window, size), auto: usualPlace(window, e.backend.compactsAt!), sizes: compactPlaces(window, size) } };
  }

  /** Where a session's conversation is made short, against which its context is counted; undefined where its agent decides that itself. */
  compactPlace(sessionId: string): CompactPlace | undefined {
    const e = this.#sized(sessionId);
    if (e !== undefined) {
      const at = this.#placesOf(e).compactAt;
      return at === undefined ? undefined : at.size === null ? at.auto : at.sizes.find((p) => p.limit === at.size);
    }
    const r = this.#remote.get(sessionId);
    // The same agent here has the same usual place.
    const usual = r === undefined || r.bot !== undefined ? undefined : this.#backend(r.backend)?.compactsAt;
    const window = usual === undefined ? undefined : this.windowOf(sessionId);
    if (r === undefined || usual === undefined || window === undefined) return undefined;
    const size = r.daemon.compactSize ?? (r.daemon.compactAt === undefined ? undefined : sizeOfShare(window, r.daemon.compactAt));
    return size === undefined ? usualPlace(window, usual) : chosenPlace(window, size);
  }

  /** Whether it may split a big task among many agents: the person's own session, never a chat or a side chat. */
  #manyOf(e: AtRest): AgentOffers["manyAgents"] {
    if (!this.#takesFolders(e) || e.daemon.chat === true || this.#o.host.get(e.id)?.sideOf !== undefined) return undefined;
    const can = e.backend.manyAgents?.(this.#modelOf(e));
    return can === undefined ? undefined : { on: e.daemon.manyAgents === true, ...can };
  }

  /** `session.setManyAgents`: the agent is opened again with it, or without, at its next turn. */
  async setManyAgents(sessionId: string, on: boolean): Promise<void> {
    const kept = (d: AtRest["daemon"]) => { const { manyAgents: _was, ...rest } = d; return { ...rest, ...(on ? { manyAgents: true as const } : {}) }; };
    const r = this.#remote.get(sessionId);
    if (r) {
      await r.driver.setManyAgents(on);
      return this.#keepOf(r, kept(r.daemon));
    }
    const e = this.#sized(sessionId);
    if (!e) throw new ContractError("not_found", `no session ${sessionId} runs on this environment`);
    const now = this.#manyOf(e);
    if (now === undefined && on) throw new ContractError("refused", MANY_REFUSED);
    if (on === (e.daemon.manyAgents === true)) return;
    this.#keep(e, kept(e.daemon));
    const running = this.#entries.get(sessionId);
    if (running?.session !== undefined) running.toolsRestart = true;
  }

  /** `session.setCompactAt`: the agent is opened again with it at its next turn. */
  async setCompactAt(sessionId: string, size: number | null): Promise<void> {
    const r = this.#remote.get(sessionId);
    if (r) {
      await r.driver.setCompactAt(size);
      const { compactAt: _share, compactSize: _was, ...rest } = r.daemon;
      return this.#keepOf(r, { ...rest, ...(size === null ? {} : { compactSize: size }) });
    }
    const e = this.#sized(sessionId);
    if (!e) throw new ContractError("not_found", `no session ${sessionId} runs on this environment`);
    const window = this.#compactWindow(e);
    if (window === undefined) throw new ContractError("refused", "This session's agent decides that itself.");
    const now = this.#compactSizeOf(e, window);
    if (size === (now ?? null)) return;
    if (size !== null && !compactPlaces(window, now).some((p) => p.limit === size)) throw new ContractError("refused", "Its model has no room for that size.");
    const { compactSize: _was, ...rest } = e.daemon;
    this.#keep(e, { ...rest, ...(size === null ? {} : { compactSize: size }) });
    const running = this.#entries.get(sessionId);
    if (running?.session !== undefined) running.toolsRestart = true;
  }

  #withStyle(e: Entry, door: ReturnType<typeof instructionDoorOf>): (text: string) => string {
    const style = door === "system-prompt" ? this.#styleText(e) : undefined;
    return (text) => (style === undefined ? text : `${text}\n\n${style}`);
  }

  /** Said once after the person changed it: the answers before it, in the old way, are still in the conversation. */
  #styleLine(e: Entry): string | undefined {
    if (e.daemon.styleUntold !== true) return undefined;
    const { styleUntold: _told, ...rest } = e.daemon;
    this.#keep(e, rest);
    const style = this.#styleText(e);
    return style === undefined ? "[The person set the answer style back: answer in your usual way from now on.]"
      : instructionDoorOf(e.backend.id, e.backend.quirks) === "system-prompt" ? `[The person chose the answer style "${rest.style}": follow it from now on.]`
      : `[The person chose how you answer from now on, in the whole session:\n${style}]`;
  }

  /** What an agent running on another environment was given: kept here with the session, and said again when it is opened anew. */
  #keepOf(r: RemoteAgentEntry, daemon: DaemonAgentRecord): void {
    r.daemon = daemon;
    writeAgentRecord(this.#o.home, daemon);
  }

  /** The record of an agent run here; one run for another environment is kept there. */
  #keep(e: AtRest, daemon: DaemonAgentRecord): void {
    e.daemon = daemon;
    if (e.peer === undefined) writeAgentRecord(this.#o.home, daemon);
  }

  #rootOfPoints(e: Entry, input: TurnInput): string | undefined { return e.bot === undefined && (input.from === "user" || peerPromptOf(input) !== undefined) ? e.rootPath : undefined; }

  /** The person took the files back: what the agent knows of them is no longer so. */
  #wentBack(id: string): void {
    const e = this.#entries.get(id);
    if (e === undefined) return;
    this.#keep(e, { ...e.daemon, wentBack: true });
  }

  #backLine(e: Entry): string | undefined {
    if (e.daemon.wentBack !== true) return undefined;
    const { wentBack: _told, ...rest } = e.daemon;
    this.#keep(e, rest);
    return "[The person took the files in this folder back to how they were before an earlier message. What you changed since may be gone: read a file again before you change it.]";
  }

  /** Said once to the agent after the person changed the session's further folders, whether or not it takes a list of them. Never beside
   *  one of its own commands, which would take it for its words. */
  #foldersLine(e: Entry): string | undefined {
    if (e.daemon.foldersUntold !== true) return undefined;
    const { foldersUntold: _told, ...rest } = e.daemon;
    this.#keep(e, rest);
    const folders = this.#foldersOf(e);
    if (e.chat === true) return chatFoldersLine(folders, hostOsOf());
    return folders.length === 0 ? "[The person took back the folders this session had beside its own: work in its own folder only.]"
      : `[The person gave this session these folders to work in beside its own:\n${folders.map((f) => `- ${f}`).join("\n")}]`;
  }

  /** Said once to the agent after the person changed the session's folder. */
  #rootLine(e: Entry): string | undefined {
    const was = e.daemon.rootWas;
    if (was === undefined) return undefined;
    const { rootWas: _told, ...rest } = e.daemon;
    this.#keep(e, rest);
    return `[The person changed the folder this session works in: it is ${e.rootPath} now, and no longer ${was}. Paths from before are the old folder's; look at this one before you change anything.]`;
  }

  async #skillsOf(e: Entry): Promise<readonly { name: string; description: string }[]> {
    if (e.parts?.skillNames !== undefined) return e.parts.skillNames;
    return (await this.#o.pluginParts?.parts(e.id, this.#facts(e)).catch(() => undefined))?.skillNames ?? [];
  }

  /** The person's own words in a turn, here or sent by the environment that keeps the session. */
  #personText(e: Entry, input: TurnInput): string | undefined { return input.from === "user" ? input.text : e.bot === undefined ? peerPromptOf(input)?.text : undefined; }

  /** The person's message is one of the agent's own commands: it knows one only by its first character. */
  #isCommand(e: Entry, input: TurnInput): boolean {
    const name = /^\/(\S+)/.exec(this.#personText(e, input) ?? "")?.[1];
    return name !== undefined && e.driver.commands()?.some((c) => c.name === name) === true;
  }

  /** The person began their message with a plugin skill's name after a `/`, to an agent that doesn't know skills by it: the agent is told
   *  what that is, after their words. */
  #skillLine(e: Entry, input: TurnInput): string | undefined {
    const name = /^\/(\S+)/.exec(this.#personText(e, input) ?? "")?.[1];
    if (name === undefined || e.parts?.skillNames?.some((s) => s.name === name) !== true) return undefined;
    return `[The person picked the skill "${name}" from MOSS's menu: load it with Glossary and follow it.]`;
  }

  /** `session.setLevel` on an agent or coding session: the level the person chose for it, recorded at once; `null` takes its own level
   *  away, and it follows its computer's from then on, whatever that becomes. Lowering is in force
   *  at once (`now`); raising when the running turn ends (`at-turn-end`), or at once when it is idle. A session run on another
   *  computer is told there, which judges its requests and says when it applies. */
  async setLevel(sessionId: string, level: Level | null, planning?: { then?: Level }): Promise<"now" | "at-turn-end"> {
    if (planning !== undefined) return this.#beginPlan(sessionId, planning);
    if (this.#o.host.get(sessionId)?.planning !== undefined) this.#o.plans?.()?.endPlans(sessionId);
    const r = this.#remote.get(sessionId);
    if (r) {
      const driver = r.driver as { setLevel?(level: Level | null): Promise<"now" | "at-turn-end"> };
      if (driver.setLevel === undefined) throw new ContractError("refused", `the environment running ${sessionId} can't be told its level`);
      const applies = await driver.setLevel(level);
      r.daemon.chosen = level ?? undefined;
      writeAgentRecord(this.#o.home, r.daemon);
      this.#recordLevel(sessionId, level);
      return applies;
    }
    const e = this.#entries.get(sessionId);
    if (!e) {
      // A saved coding session of this computer that isn't running (not reopened yet): the level goes in its record and holds when it opens.
      const saved = this.#o.host.get(sessionId);
      if (saved === undefined || saved.computer !== this.#o.computer) throw new ContractError("not_found", `no session ${sessionId} on this environment`);
      if (saved.kind !== "coding") throw new ContractError("refused", "a bot uses its environment's level, set in Settings");
      this.#recordLevel(sessionId, level);
      return "now";
    }
    if (e.bot !== undefined) throw new ContractError("refused", "a bot uses its environment's level, set in Settings");
    const before = this.#levelOf(e);
    const raises = levelAbove(peerLevel(e.level, level ?? this.#o.levelOf?.(e.computer) ?? "read-only"), before);
    if (e.peer === undefined) {
      this.#recordLevel(sessionId, level);
    } else {
      e.chosen = level ?? undefined;
      e.daemon.chosen = level ?? undefined;
      writeAgentRecord(this.#o.home, e.daemon);
    }
    if (raises && e.driver.busy()) {
      e.heldBack = before;
      return "at-turn-end";
    }
    e.heldBack = undefined;
    this.#followLevel(e);
    // Out of a plan the agent leaves its plan mode too; its next turn sees to it when this doesn't get through.
    if (e.session !== undefined) await this.#holdPlan(e, e.session).catch((err: unknown) => this.#o.log?.(`[agents] ${e.id}: ${err instanceof Error ? err.message : String(err)}`));
    return "now";
  }

  /** `session.setLevel` with `planning`: the session is at read-only and its agent in its plan mode, at once. Said again while it plans, only the
   *  level it goes on with changes. */
  async #beginPlan(sessionId: string, planning: { then?: Level }): Promise<"now"> {
    const view = this.#o.host.get(sessionId), e = this.#entries.get(sessionId);
    if (view === undefined) throw new ContractError("not_found", `no session ${sessionId}`);
    const was = view.planning;
    const rest = e ?? this.#sized(sessionId);
    if (was === undefined && (this.#remote.has(sessionId) || rest === undefined || !this.#canPlan({ ...rest, id: sessionId }))) throw new ContractError("refused", "this session's agent has no plan mode");
    const own = sessionLevel(view.level);
    const now = e === undefined ? own ?? this.#o.levelOf?.(view.computer) ?? "read-only" : this.#levelOf(e);
    const follows = planning.then === undefined && (was === undefined ? own === undefined : was.follows === true);
    this.#recordLevel(sessionId, "read-only", { then: planning.then ?? was?.then ?? now, ...(follows ? { follows: true as const } : {}) });
    if (e === undefined || was !== undefined) return "now";
    e.heldBack = undefined;
    // A turn that runs goes on, and may only read and think from here.
    if (e.session !== undefined) await this.#applyLevel(e, e.session);
    return "now";
  }

  /** The session's own level in its record (the host's), which its view and the other computers' copies show; `null` takes it out. A level
   *  chosen without a plan ends the plan. */
  #recordLevel(sessionId: string, level: Level | null, planning: SessionView["planning"] | null = null): void {
    if (this.#o.host.update === undefined) throw new ContractError("refused", "this environment can't record a session's level");
    this.#o.host.update(sessionId, { level, planning });
  }

  /** `session.setModel` on an agent or coding session (item 90's model picker). */
  async setModel(sessionId: string, model: string, effort?: string): Promise<{ noEffort: true } | void> {
    const r = this.#remote.get(sessionId);
    if (r) {
      const set = await r.driver.setModel?.(model, effort);
      this.#keepModel(r, model, set?.noEffort ? undefined : effort ?? r.effort);
      return set;
    }
    const e = this.#entries.get(sessionId);
    if (!e) throw new ContractError("not_found", `no agent ${sessionId} on this environment`);
    const before = this.#compactShareOf(e).compactAt;
    const none = (await e.driver.setModel(model, effort))?.noEffort === true;
    delete e.effortCleared;
    this.#keepModel(e, model, none ? undefined : effort ?? e.effort);
    // A chosen size is another share of another window: the agent is opened again with that one.
    if (e.session !== undefined && this.#compactShareOf(e).compactAt !== before) e.toolsRestart = true;
    if (none) return { noEffort: true };
  }

  #clearEffort(e: Entry | RemoteAgentEntry): void {
    this.#keepModel(e, e.model, undefined);
    if (!("peer" in e && e.peer)) this.#o.host.update?.(e.id, { effort: null });
  }

  /** A restart or a new connection opens the agent with the same choice its transcript shows. */
  #keepModel(e: Entry | RemoteAgentEntry, model: string | undefined, effort: string | undefined): void {
    if (model !== undefined) e.model = model;
    if (effort === undefined) delete e.effort;
    else e.effort = effort;
    const { effort: _was, ...record } = e.record;
    e.record = { ...record, ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) };
    e.transcript.writeRecord(e.record);
  }

  #closed = false;

  /** The daemon is closing: every agent's process ends and its token goes, and the daemon's records stay, so the
   *  next daemon reattaches the sessions the host restores. */
  async close(): Promise<void> {
    this.#closed = true;
    this.#unpause?.();
    this.#unwatchLevels?.();
    this.#unwatchParts?.();
    if (this.#partsTimer !== undefined) clearTimeout(this.#partsTimer);
    if (this.#reattachTimer !== undefined) this.#o.clock.clearTimeout(this.#reattachTimer);
    this.#reattachTimer = undefined;
    this.#awaitingBackend.clear();
    this.#offPeerPause?.();
    // Agents on other computers stay there for the next daemon, which opens them again.
    for (const r of this.#remote.values()) r.driver.detach();
    this.#remote.clear();
    const entries = [...this.#entries.values()];
    this.#entries.clear();
    await Promise.all(entries.map(async (e) => {
      e.gone.abort();
      e.unwatch?.();
      this.#o.tokens.revoke(e.id);
      this.#o.approvals.cancelSession(e.id);
      // The exec tools' commands end with the engine, here and on other computers.
      await this.#o.group?.exec?.close(e.id);
      await e.driver.detach();
    }));
    await this.points?.finishReadings();
  }

  // ---------------------------------------------------------------------------------------------
  // The bridge
  // ---------------------------------------------------------------------------------------------

  /** The bridge's methods, for the endpoint. */
  bridgeHandlers(): BridgeHandlers {
    const source = this.#o.pluginTools ?? NO_PLUGIN_TOOLS;
    return {
      sessionInfo: (id) => {
        const e = this.#entries.get(id);
        return e ? { ...(e.bot === undefined ? {} : { bot: e.bot }) } : undefined;
      },
      tools: (id) => this.#bridgeView(this.#entries.get(id), id),
      linked: (id, link) => {
        const e = this.#entries.get(id);
        if (e !== undefined) e.bridgeLink = link;
      },
      call: async (id, c, descriptionShown) => {
        let e: Entry;
        try {
          e = await this.#holdForBridge(id);
        } catch (err) {
          const why = err instanceof Error ? err.message : String(err);
          return { content: [{ type: "text", text: `Not run: ${why}.` }], isError: true };
        }
        if (isBridgeOwnTool(c.tool) && !mayHave(e.daemon.held, c.tool, true)) return { content: [{ type: "text", text: `Not run: this agent isn't given ${c.tool}.` }], isError: true };
        if (c.tool === NOTIFY_PERSON.name && this.#mayTell(e)) {
          const message = (c.input as { message?: unknown } | null | undefined)?.message;
          if (typeof message !== "string" || message.trim() === "") return { content: [{ type: "text", text: "NotifyPerson needs a message." }], isError: true };
          return { content: [{ type: "text", text: this.#o.tellPerson!.say(id, message) }], isError: false };
        }
        if (c.tool === WRAP_UP.name && this.#mayTell(e)) {
          const card = readClosing(c.input), leave = this.#o.host as Partial<Pick<DurableSessionHost, "leaveClosing">>;
          if ("refused" in card) return { content: [{ type: "text", text: `Not recorded: ${card.refused}` }], isError: true };
          if (leave.leaveClosing?.(id, card) !== true) return { content: [{ type: "text", text: WRAPPED_UP_ALREADY }], isError: true };
          return { content: [{ type: "text", text: card.ask === undefined ? WRAPPED_UP : WRAPPED_UP_ASKING }], isError: false };
        }
        if (c.tool === SUGGEST.name && this.#mayTell(e) && this.#o.suggest !== undefined) {
          const r = await this.#o.suggest(id, c.input);
          return { content: [{ type: "text", text: r.text }], isError: r.isError };
        }
        const getFile = c.tool === GET_FILE_TOOL ? this.#getFileOf(e) : undefined;
        if (getFile !== undefined) {
          const r = await getFile.run(c.input, { signal: e.driver.currentSignal() ?? e.gone.signal });
          return { content: [{ type: "text", text: r.text }], isError: r.isError };
        }
        const lead = this.#o.host.get(id);
        if (projectLead(lead) && !checkTools.has(c.tool)) {
          // A MOSS lead keeps its listed plugin tools on their normal judged path, including
          // their background children. Project calls always stay on the member-only path.
          if (!e.background || !e.bridgeTools.includes(c.tool) || projectTools.some((t) => t.name === c.tool)) {
            return projectCall(this.#o.host, this, lead, c.tool, c.input);
          }
        }
        const signal = e.driver.currentSignal();
        if (this.#windowTools(e).some((t) => t.name === c.tool)) {
          // A workspace and its terminal live on the session host. An open command keeps its handle.
          const local = c.tool === WORKSPACE.name || c.tool === PANEL.name || (c.tool === TERMINAL.name && (c.input as { do?: unknown })?.do === "open");
          if (local && (this.#o.attachedElsewhere?.(e.id) ?? this.#groups.get(e.id)?.attachedElsewhere()) !== undefined) {
            return { content: [{ type: "text", text: attachFirst(e.computer) }], isError: true };
          }
          const judged = async (call: { served: string; input: Record<string, unknown>; cwd?: string; outsideTab?: { cwd: string }; startsSession?: StartsSession; removesWorktrees?: readonly string[]; makesRoutine?: MakesRoutine }) => {
            const level = this.#routineLevelOf(e);
            return source.judge?.(this.#facts(e), {
              computer: e.computer, origin: e.driver.currentOrigin() ?? "agent", ...(e.bot === undefined ? {} : { bot: e.bot }), ...(level === undefined ? {} : { level }), ...(signal ? { signal } : {}), session: this.#facts(e),
            }, { ...call, callId: c.callId, as: c.tool });
          };
          // As the session's own Read of that place: the same check, the same rules.
          const mayRead = async (at: string) => (await judged({ served: "Read", input: { file_path: at } })) ?? { allowed: true as const };
          const agentTabs = this.#o.terminals?.agent;
          const folder = this.#o.terminals?.treePath?.(e.rootPath);
          const r: { text: string; isError: boolean; display?: ToolDisplay } = c.tool === SESSIONS.name
            ? await sessionsCall(c.input, {
              environments: this.#o.environments ?? PLAIN_ENVIRONMENTS,
              self: e.id, readOnly: (this.#routineLevelOf(e) ?? this.#levelOf(e)) === "read-only", ask: (call, params) => this.#o.sessionCalls!(call, params), opens: opensAt(this.#levelOf(e), this.#o.opensOn?.()), copy: (session) => this.#o.sessionCopy?.(session),
              ...(e.bot !== undefined && !this.#o.host.personWrote(e.id) ? { looksOnly: true } : {}),
              proposed: () => this.#o.proposals?.()?.of(e.id) ?? [],
              ...((w) => (w === undefined ? {} : { watch: (session: string, off?: true) => (off === true ? w.unwatch(e.id, session) : w.watch(e.id, session)) }))(this.#o.sessionWatches?.()),
              propose: async (p, task) => {
                const start = this.#startOf(e, p), at = this.#o.proposals?.();
                if ("refused" in start) return start;
                return at === undefined ? { refused: "Sessions can't be proposed here." } : at.propose(e.id, { ...start, title: p.title! }, task);
              },
              ...(this.#o.sessionStart === undefined ? {} : {
                begin: async (p, task) => {
                  if (startsBehind(this.#o.host, e.id) >= STARTS_IN_A_ROW) return { refused: startRefusal };
                  if ((this.#o.host.get(e.id)?.waiting?.children ?? 0) >= STARTED_AT_ONCE) return { refused: `${STARTED_AT_ONCE} sessions you started are still at work. Start another once one is done.` };
                  const start = this.#startOf(e, p);
                  if ("refused" in start) return start;
                  // By the level, as its own acts; with nothing to judge it, none begins.
                  const v = (await judged({ served: `mcp__moss__${SESSIONS.name}`, input: { task }, startsSession: { folder: start.root, agent: start.backend, ...(p.model === undefined ? {} : { model: p.model }), ...(start.copyOf === undefined ? {} : { knows: true as const }) } }))
                    ?? { allowed: false as const, message: "The start was refused: this environment has no approvals to judge it." };
                  if (!v.allowed) return { refused: v.message };
                  const { session } = await this.#o.sessionStart!(start, { session: e.id, atMost: this.#levelOf(e) });
                  // The task is this session's own message, never the person's. (The start's yes was for this very task.)
                  const said = await this.#send(e.id, `${task}\n\n${REPORTS}`, session, {}, true).then(() => undefined, (err: unknown) => (err instanceof Error ? err.message : String(err)));
                  // (A MOSS there from before this starts it as the person's, and tells nobody.)
                  const silent = this.#o.host.get(session)?.startedBy?.kind !== "session";
                  return { session, ...(silent ? { silent: true as const } : {}), ...(said === undefined ? {} : { unsaid: said }) };
                },
              }),
            })
            : c.tool === WORKSPACE.name
            ? await workspaceCall(c.input, {
              self: e.id, root: e.rootPath, readOnly: (this.#routineLevelOf(e) ?? this.#levelOf(e)) === "read-only", here: this.#o.workspace!(), mayRead,
              // By the level, as its own acts; with nothing to judge it, none goes.
              mayRemove: async (paths) => (await judged({ served: `mcp__moss__${WORKSPACE.name}`, input: { remove: [...paths] }, removesWorktrees: paths }))
                ?? { allowed: false, message: "Nothing was removed: this environment has no approvals to judge it." },
            })
            : isRoutinesTool(c.tool)
            ? await routinesCall(c.tool, c.input, {
              environments: this.#o.environments ?? PLAIN_ENVIRONMENTS,
              readOnly: (this.#routineLevelOf(e) ?? this.#levelOf(e)) === "read-only", backend: e.backend.id, root: this.#o.host.get(e.id)?.root ?? `home/${e.computer}`,
              ask: (call, params) => this.#o.sessionCalls!(call, params), by: { session: e.id, atMost: this.#routineLevelOf(e) ?? this.#levelOf(e) },
              // By the level, as its own acts; with nothing to judge it, none is made, changed or deleted.
              may: async (instructions, makesRoutine) => (await judged({ served: `mcp__moss__${c.tool}`, input: { instructions }, makesRoutine }))
                ?? { allowed: false, message: "The routine was refused: this environment has no approvals to judge it." },
            })
            : c.tool === SETTINGS.name
            ? await settingsCall(c.input, {
              readOnly: (this.#routineLevelOf(e) ?? this.#levelOf(e)) === "read-only", ...(signal ? { signal } : {}),
              tools: this.#o.settings!(e.id, this.#turnOf(e)),
            })
            : c.tool === PANEL.name
            ? await panelCall(c.input, {
              root: e.rootPath, mayRead, show: (what) => this.#o.panel!.show(e.id, what), treePath: (real) => this.#o.panel!.treePath(real),
              look: async (real) => { try { return (await stat(real)).isFile() ? "file" : "folder"; } catch { return "gone"; } },
              // As the session's own WebFetch of that address: with no such tool here, or nothing to judge it, none is opened.
              mayOpen: async (url) => {
                const fetches = (await source.tools(id, this.#facts(e))).find((t) => WEB_FETCH.includes(t.name))?.name;
                if (fetches === undefined) return { allowed: false, message: "This session has no access to web pages, so none was opened." };
                const site = this.#o.panel!.closedSite?.(url, e.rootPath);
                if (site !== undefined) return { allowed: false, message: `${site} is on the list of domains MOSS never opens for an agent.` };
                return (await judged({ served: `mcp__${fetches}`, input: { url } })) ?? { allowed: false, message: "The page was refused: this environment has no approvals to judge it." };
              },
            })
            : await terminalCall(this.#o.terminals!.tabs, e.id, c.input, {
              ...(agentTabs === undefined ? {} : {
                own: {
                  terminals: agentTabs, cwd: e.rootPath, ...(folder === undefined ? {} : { folder }),
                  // Its own shell command, judged as one; outside its sandbox, as one in the person's shell. With nothing to judge it, none runs.
                  mayRun: async (command, outside) => (await judged({ served: hostOsOf() === "windows" ? "PowerShell" : "Bash", input: { command }, cwd: e.rootPath, ...(outside ? { outsideTab: { cwd: e.rootPath } } : {}) }))
                    ?? { allowed: false as const, message: "The terminal was refused: this environment has no approvals to judge it." },
                  opened: (tab) => this.#o.panel?.show(e.id, { what: "terminal", tab }),
                },
              }),
              signal: signal ?? e.gone.signal,
              mayRead: async (folder) => {
                const at = folder === undefined ? e.rootPath : await this.#o.terminals!.folder(folder);
                return at === undefined ? { allowed: false, message: "That tab was opened in another environment's folder; its rules can't be checked here, so it wasn't read." } : mayRead(at);
              },
            });
          if (r.display !== undefined) e.shows.put(c.tool, c.input, r.display);
          return { content: [{ type: "text", text: r.text }], isError: r.isError };
        }
        const group = this.#groupFor(e);
        if (group !== undefined && group.has(c.tool)) {
          const input = (typeof c.input === "object" && c.input !== null ? c.input : {}) as Record<string, unknown>;
          const r = await group.call(c.tool, input, { callId: c.callId, signal: signal ?? e.gone.signal });
          // What the conversation shows beside the call (the computer, the command or the file): kept for the agent's own record of it.
          // Even a failed call is shown with its computer (the chip names where it was meant to act).
          if (r.display !== undefined) e.shows.put(c.tool, c.input, r.display);
          return { content: r.content, isError: r.isError };
        }
        const r = await source.call(id, c, {
          ...(descriptionShown === undefined ? {} : { descriptionShown }),
          ...(e.background ? { background: e.background } : {}),
          computer: e.computer, origin: e.driver.currentOrigin() ?? "agent",
          ...(e.bot === undefined ? {} : { bot: e.bot }), ...(this.#routineLevelOf(e) === undefined ? {} : { level: this.#routineLevelOf(e)! }), ...(signal ? { signal } : {}),
          session: this.#facts(e),
          ...(e.inWindow === true ? { inWindow: true } : {}),
          ...(e.bot === undefined || this.#gateFor(e)?.watch === undefined ? {} : { pause: { gate: { mayAct: () => this.#gateFor(e)!.mayAct(), watch: (fn: () => void) => this.#gateFor(e)!.watch!(fn) }, lifted: async () => { await this.#holdForBridge(id); return true; } } }),
        });
        // What its result shows stays in MOSS, for the conversation; the agent gets the content.
        if (r.display !== undefined && !r.isError) e.shows.put(c.tool, c.input, r.display);
        if (r.app !== undefined && !r.isError) e.shows.putApp(c.tool, c.input, r.app);
        return { content: r.content, isError: r.isError };
      },
      sendMessage: async (id, m) => {
        await this.#holdForBridge(id);
        if (projectLead(this.#o.host.get(id))) throw new ContractError("refused", "Use ProjectMessage.");
        if (this.#entries.get(id)?.chat === true) throw new ContractError("refused", "A chat doesn't message other sessions.");
        return this.agentMessage(id, m.text, m.to, m);
      },
      // What `SendMessage` would deliver to, from this session: the same messenger, the same rule. An agent run here for another
      // computer's bot has none of this computer's sessions to list (its sends go to that computer, which checks where they may go).
      listSessions: async (id) => {
        const e = this.#entries.get(id);
        if (e === undefined || e.peer !== undefined || e.chat === true || projectLead(this.#o.host.get(id))) return { sessions: [] };
        const others = await this.#o.contacts?.list(id);
        return {
          sessions: this.#messenger.reachable(id),
          ...(others === undefined || others.rows.length === 0 ? {} : { contacts: others.rows }), ...(others === undefined || others.silent.length === 0 ? {} : { silent: others.silent }),
        };
      },
      glossary: async (id, q) => {
        const e = this.#entries.get(id);
        if (!this.#o.glossary || e === undefined || (!e.background && projectLead(this.#o.host.get(id)))) return { results: [], loaded: [] };
        const r = await this.#o.glossary(id, q, this.#facts(e));
        // An agent whose list can change holds an on-demand tool back until it is loaded: the load puts it on the list, which
        // the agent then takes (live, or at its next turn). Every other agent's loads are the runtime's (`load`) or nothing.
        if (exposureOf(e.backend.quirks) === "list" && r.load !== undefined && r.load.length > 0) {
          e.loaded ??= new Set<string>();
          for (const n of r.load) e.loaded.add(n);
          await this.#syncTools(e).catch(() => {});
          return { ...r, note: [...(r.note === undefined ? [] : [r.note]), `The tools you loaded are on your tool list now${this.#listChangeMode(e) === "next-turn" ? ": you have them from your next message" : ""}.`].join("\n") };
        }
        return r;
      },
    };
  }

  /** Whether this session is offered `NotifyPerson` and `WrapUp`: one the person started, here, that no bot stands behind. */
  #mayTell(e: Entry): boolean {
    const view = this.#o.host.get(e.id) ?? e.opening;
    return this.#o.tellPerson !== undefined && e.bot === undefined && e.peer === undefined && view !== undefined && this.#o.tellPerson.may(view);
  }

  /** The tools for the window beside the conversation and for the person's list of sessions, each loaded when it is needed: for one of the person's coding sessions, here, with its
   *  folder. (A bot has no such window: a session it started has `Sessions` alone, to look into the others, and to start one once the person has written there.) */
  #turnOf(e: Entry): SessionTurn { return { origin: () => e.driver.currentOrigin() ?? "agent", ...(e.began === undefined ? {} : { started: e.began }) }; }

  #windowTools(e: Entry): readonly BridgeToolDef[] {
    // (A held agent has none of these: each does what one of the tools it may not have would.)
    if (e.peer !== undefined || e.chat === true || e.daemon.held !== undefined || projectLead(this.#o.host.get(e.id))) return [];
    if (e.bot !== undefined) return this.#o.sessionCalls === undefined ? [] : [SESSIONS];
    const settings = shellModeOf((this.#o.host.get(e.id) ?? e.opening)?.shellMode) === "attached"
      ? ATTACHED_SETTINGS
      : SETTINGS;
    return [...(this.#o.terminals === undefined ? [] : [TERMINAL]), ...(this.#o.panel === undefined ? [] : [PANEL]), ...(this.#o.sessionCalls === undefined ? [] : [SESSIONS]), ...(this.#o.workspace === undefined ? [] : [WORKSPACE]), ...(this.#o.settings === undefined ? [] : [settings]), ...(this.#o.sessionCalls === undefined ? [] : ROUTINES)];
  }

  /** Whether the bridge serves this tool itself for the session, always there or on demand: never a plugin's. */
  #ownTool(e: Entry, name: string): boolean { return isBridgeOwnTool(name) || this.#onDemand(e).some((t) => t.name === name); }

  /** The bridge's own tools this session has on demand: `Suggest` and the window's. The one list of them: the session's facts carry it, so the
   *  bridge's list, its `Glossary` and the runtime's loading all go by it. */
  #onDemand(e: Entry): readonly BridgeToolDef[] {
    return [...(this.#o.suggest !== undefined && this.#mayTell(e) && e.daemon.held === undefined && !projectLead(this.#o.host.get(e.id)) ? [SUGGEST] : []), ...((f) => (f === undefined ? [] : [{ name: f.name, description: f.description, inputSchema: f.inputSchema }]))(this.#getFileOf(e)), ...this.#windowTools(e)];
  }

  /** `get_file` for a session whose agent hasn't got it with its own tools: MOSS's own has where it is attached to an environment
   *  (`moss-code/routing.ts`), one placed here for another environment's bot never. A chat has a list of its own, without it. */
  #getFileOf(e: Entry): CoreToolDef | undefined {
    if ((e.backend.id === MOSS_CODE_ID && shellModeOf((this.#o.host.get(e.id) ?? e.opening)?.shellMode) === "attached") || e.chat === true || !mayHave(e.daemon.held, GET_FILE_TOOL, true) || projectLead(this.#o.host.get(e.id))) return undefined;
    return this.#o.getFile?.({ sessionId: e.id, ...(e.bot === undefined ? {} : { bot: e.bot }) });
  }

  /** Whether a file of the library was given to the session: its conversation names it. That of an agent placed here is on its bot's environment. */
  async wasGiven(id: string, file: string): Promise<boolean> {
    const peer = this.#entries.get(id)?.peer;
    if (peer === undefined) return this.#o.host.get(id) !== undefined && givenTo(this.#o.host.history(id), file);
    if (this.#peers === undefined) throw new ContractError("closed", "this environment has no link to the bot's environment");
    return this.#peers.given(peer.device, id, file);
  }

  /** What the bridge offers a session now: its own tools, the plugins' tools in its scope as they are this moment, and
   *  the instructions. The one place that list is made: `bridge.tools` and a session's start both read it. */
  async #bridgeView(e: Entry | undefined, id = e?.id ?? ""): Promise<{ tools: BridgeToolDef[]; instructions: string }> {
    const source = this.#o.pluginTools ?? NO_PLUGIN_TOOLS;
    if (e && projectLead(this.#o.host.get(id))) {
      const checks = this.#groupFor(e)?.defs().filter((t) => checkTools.has(t.name)) ?? [];
      const plugin = e.background ? (await source.tools(id, this.#facts(e)).catch(() => []))
        .filter((t) => t.name !== "run_tool" && !projectTools.some((p) => p.name === t.name)) : [];
      e.shows.listed(plugin);
      return {
        tools: [...projectTools, ...checks, ...(this.#mayTell(e) ? [NOTIFY_PERSON, WRAP_UP] : []), ...(e.background ? [GLOSSARY, ...plugin] : [])],
        instructions: projectInstructions(this.#o.backends(), e.root, this.#o.host.projects?.get(id)),
      };
    }
    const facts = e === undefined ? undefined : this.#facts(e);
    const plugin = await source.tools(id, facts).catch(() => []);
    e?.shows.listed(plugin);
    const own = await source.instructions?.(id, facts).catch(() => "");
    const essentials = bridgeInstructions({ ...(e?.bot === undefined ? {} : { bot: e.bot }), serverName: e?.serverName ?? BRIDGE_SERVER_PREFIX, window: e !== undefined && this.#windowTools(e).length > 0, own: e !== undefined && this.#personQuestionsOf(e) !== undefined, ...(e === undefined ? {} : { session: id }) });
    // A harness session recorded as attached is fed the one group beside the bridge's own tools (`bridge/group.ts`).
    const group = e === undefined ? undefined : this.#groupFor(e);
    let tools = [...(e?.chat === true ? [GLOSSARY] : BRIDGE_OWN_TOOLS), ...(e !== undefined && this.#mayTell(e) ? [NOTIFY_PERSON, WRAP_UP] : []), ...(facts?.onDemand ?? []).filter((t) => !waitsToLoad(t, facts)), ...(group?.defs() ?? []), ...plugin].filter((t) => mayHave(e?.daemon.held, t.full ?? t.name, true));
    const instructions = own ? `${essentials}\n\n${own}` : essentials;
    // Put the fallback on a single preloaded tool, including when the system channel is optional.
    const attached = e === undefined ? undefined : this.#attachedInstructionOf(e, tools.map((t) => t.name));
    if (e !== undefined && attached !== undefined && needsGroupDescription(e.backend.id, e.backend.quirks)) {
      tools = withInstructionInDescriptions(tools, attached);
    }
    return { tools, instructions };
  }

  /** THE ONE HONEST GUARD: a call the harness made with its own tool (an ACP call of kind execute, edit, delete or move that is not
   *  one of our group's: `mcp__<our server>__…`) while its session is attached to another computer is shown as
   *  `ran on this computer`, as information (no warning): it names the computer the call ran on. Display only. MOSS's own coding agent routes its own tools, so it needs none. */
  #ownCallNote(e: Entry, call: { kind: string; title: string }): string | undefined {
    if (e.backend.id === MOSS_CODE_ID || (this.#o.attachedElsewhere?.(e.id) ?? this.#groups.get(e.id)?.attachedElsewhere()) === undefined) return undefined;
    if (!OWN_TOOL_KINDS.has(call.kind)) return undefined;
    // Our group's calls, as each adapter titles them: `mcp__<server>__<tool>` (Claude Code and MOSS's own agent), `mcp.<server>.<tool>` (codex-acp).
    if (call.title.includes(`mcp__${e.serverName}__`) || call.title.includes(`mcp.${e.serverName}.`) || /mcp(__|\.)moss_[0-9a-f]{16}(__|\.)/.test(call.title)) return undefined;
    return OWN_CALL_NOTE;
  }

  /** The group a harness session is fed, made once its record says attached (`undefined` for MOSS's own coding agent, which serves the door
   *  itself, for a session on another computer, and where no group is given). The ONE attachment: the door's state is what
   *  `attached` shows, the person's choice (`setAttached`) and the model's `attach_environment` both set it, and the host's record keeps it. */
  #groupFor(e: Entry): HarnessGroup | undefined {
    const o = this.#o.group;
    if (o === undefined || e.backend.id === MOSS_CODE_ID || e.peer !== undefined) return undefined;
    const have = this.#groups.get(e.id);
    if (have !== undefined) return have;
    const view = this.#o.host.get(e.id) ?? e.opening;
    if (shellModeOf(view?.shellMode) !== "attached") return undefined;
    const kind = e.bot === undefined ? "coding" as const : "agent" as const;
    const host = this.#o.host as unknown as { update?(id: string, patch: { attachedComputer: string }): unknown };
    const level = this.#routineLevelOf(e);
    const routing = o.routing({
      sessionId: e.id, kind, ...(e.bot === undefined ? {} : { bot: e.bot }), computer: e.computer, folder: e.rootPath,
      shellMode: view!.shellMode!, ...(view?.attachedComputer === undefined ? {} : { attachedComputer: view.attachedComputer }),
      ...(level === undefined ? {} : { level }), gate: this.#gateFor(e) ?? { mayAct: () => true },
      hold: async () => { try { await this.#hold(e); return true; } catch { return false; } },
      attachedChanged: (device) => { try { host.update?.(e.id, { attachedComputer: device }); } catch { /* an ended session records nothing */ } },
      harness: true,
      ...(this.#o.judgeHere === undefined ? {} : {
        here: (command: string, signal?: AbortSignal) => hereJudgeForHarness(command, this.#o.judgeHere!(agentCheckContext(this.#facts(e), level), () => e.driver.currentOrigin(), signal)),
      }),
    });
    if (routing === undefined) return undefined;
    const group = new HarnessGroup({
      session: e.id, folder: e.rootPath, routing, ...(o.exec === undefined ? {} : { exec: o.exec }), self: e.computer,
      copiesDir: remoteReadsFolder(this.#o.home, e.id, hostOsOf()),
      spillDir: join(sessionScratchDir(this.#o.home, { id: e.id, ...(e.bot === undefined ? {} : { bot: e.bot }) }), "tool-output"),
      judge: async (call) => {
        const verdict = await (this.#o.pluginTools ?? NO_PLUGIN_TOOLS).judge?.(this.#facts(e), {
          computer: e.computer, origin: e.driver.currentOrigin() ?? "agent", ...(e.bot === undefined ? {} : { bot: e.bot }),
          ...(level === undefined ? {} : { level }), session: this.#facts(e),
        }, call);
        return verdict ?? { allowed: true as const };
      },
    });
    this.#groups.set(e.id, group);
    return group;
  }

  /** The command sandbox a harness session's exec tools run under on THIS computer: the settings a MOSS Code session in the same folder gets
   *  (`moss-code/backend.ts`'s `#agentParts`): the session's fence policy (the home and the secret places denied, the person's read rules in), its
   *  write roots or its folder alone, `botSandbox`'s floor on top; a bot's agent gets its bot's own builder's at the session's own level (the stricter of its own and its computer's, as `#levelOf` gives it), never wider. Undefined for a session
   *  that is not here (an ended one, one that runs on another computer). */
  execSandboxOf(sessionId: string): SandboxSettingsConfig | undefined {
    const e = this.#entries.get(sessionId);
    // (A chat's commands are its own runtime's: `agents/chat.ts`.)
    if (e === undefined || e.peer !== undefined || e.chat === true) return undefined;
    if (opensAt(this.#levelOf(e), this.#o.opensOn?.())) return openSandbox();
    const fence = this.#fenceOf(e);
    if (e.bot === undefined) {
      // Its notes' folder is open to it as to its Bash (which on Windows keeps the whole home closed, and never opens it to the local model).
      return codeSessionSandbox(fence, e.rootPath, e.backend.id === MOSS_CODE_ID && hostOsOf() !== "windows" && !isLocalModel(e.model ?? "") ? e.memory : undefined);
    }
    const real = (p: string): string => { try { return realpathSync.native(p); } catch { return p; } };
    return botSandbox(botChildSandboxSettings(fence, { mossHome: real(this.#o.home), userHome: real(this.#o.userHome ?? homedir()), os: hostOsOf(), root: e.rootPath, level: this.#levelOf(e), ...(this.#o.pathFolders === undefined ? {} : { pathFolders: this.#o.pathFolders }) }));
  }

  /** The folders a session works in, its own and the ones added to it: write roots of their own for its commands, as its Bash has them. On Linux
   *  what the sandbox's look for denied files doesn't reach is hidden, but never such a root: without them, a session in a full `/tmp` has no folder. */
  execRootsOf(sessionId: string): string[] {
    const e = this.#entries.get(sessionId);
    return e === undefined || e.peer !== undefined || e.chat === true ? [] : [e.rootPath, ...this.#foldersOf(e)];
  }

  /** The person picks a computer for a harness session (MOSS Code's computer choice): the same state the model's `attach_environment` sets. */
  setAttached(sessionId: string, computer: string): void {
    const e = this.#entries.get(sessionId);
    const group = e === undefined ? undefined : this.#groupFor(e);
    if (group === undefined) throw new ContractError("not_found", "this session isn't attached to an environment by name");
    group.attach(computer);
  }

  /** What a harness is told about an attached session, with the names the group really exposes (`bridge/attached.ts`): none for MOSS's
   *  own coding agent (it serves the door itself) and none when the group has no shell or edit tool to name. */
  #attachedInstructionOf(e: Entry, tools: readonly string[]): string | undefined {
    if (e.backend.id === MOSS_CODE_ID) return undefined;
    return attachedInstruction({ server: e.serverName, tools, opening: this.#groups.get(e.id)?.openingEnvironments });
  }

  /** How a running session takes a changed tool list (`listChangeModeOf`). */
  #listChangeMode(e: Entry): "live" | "next-turn" | "next-session" {
    return listChangeModeOf(e.backend.quirks);
  }

  /** The plugins' tools changed for some sessions (an install, an update, a removal, an enable or disable, the tool
   *  setting): each running session's list is made again and compared with what its agent holds. Only a real difference
   *  does anything, so one install is one notification and a change that touches no session's tools is none:
   *  * the stdio bridge is told (`bridge.toolsChanged`) and sends its agent `notifications/tools/list_changed`;
   *  * an agent that can't take it live but can be opened again (`next-turn`) is, before its next turn;
   *  * any other keeps the list it has and the person is told at its next turn (`#toolsNotice`).
   *  A call is judged against the plugins' list at the call, whichever of these the agent did, so a name it still holds
   *  of a tool that has gone is refused there. */
  refreshBridgeTools(): Promise<void> {
    // One at a time: two refreshes reading the list together would each see the change and tell the agent twice.
    const run = this.#refreshing.then(() => this.#refreshBridgeToolsNow());
    this.#refreshing = run.catch(() => {});
    return run;
  }

  async #refreshBridgeToolsNow(): Promise<void> {
    for (const e of [...this.#entries.values()]) await this.#syncTools(e);
  }

  /** The question to the person in a session of MOSS's own agent that a bot started: none until the person has written into it, then held back for
   *  `Glossary` (its agent is opened again before the turn, as for a changed tool list). */
  #personQuestionsOf(e: Entry): AcpStartSpec["personQuestions"] {
    return e.bot === undefined || e.backend.id !== MOSS_CODE_ID ? undefined : this.#o.host.personWrote(e.id) ? "on-demand" : "none";
  }

  /** One session's tool list made again and compared with what its agent holds; what a difference does is above. */
  async #syncTools(e: Entry): Promise<void> {
    if (e.peer || e.session === undefined || e.gone.signal.aborted) return;
    const view = await this.#bridgeView(e).catch(() => undefined);
    if (view === undefined || e.gone.signal.aborted || this.#entries.get(e.id) !== e || e.session === undefined) return;
    const sig = toolsSignature(view);
    if (sig === e.toolsSig) return;
    const before = e.toolNames ?? new Map<string, string>();
    e.toolsSig = sig;
    e.toolNames = noticeTools(view.tools);
    e.bridgeTools = view.tools.map((t) => t.name);
    const mode = this.#listChangeMode(e);
    this.#o.log?.(`[agents] ${e.id}: the plugins' tools changed (${before.size} before, ${e.toolNames.size} now); ${mode === "live" ? "its agent is told" : mode === "next-turn" ? "it is opened again before its next turn" : "it keeps its list until its next session"}`);
    if (mode === "next-turn") e.toolsRestart = true;
    else if (mode === "next-session" && e.toolsUntold === undefined) e.toolsUntold = before;
    try { e.bridgeLink?.notify(BRIDGE_TOOLS_CHANGED_NOTIFICATION, {}); } catch { /* the bridge has gone; the agent's own exit ends the session */ }
  }

  /** At a turn's start: an agent opened again for a changed tool list (`next-turn`), by the way a token near its expiry is
   *  renewed: stopped, and started on a `session/resume` of its own history, which builds its list now. */
  async #reopenForTools(e: Entry, session: AgentSession): Promise<AgentSession | undefined> {
    // (The same for a level only its start can say: Grok's flag, Devin's variable.)
    const at = this.#startKey(e);
    const level = at !== undefined && e.startedAt !== undefined && at !== e.startedAt;
    if (e.toolsRestart !== true && !level && e.personQuestions === this.#personQuestionsOf(e)) return undefined;
    const agentSessionId = e.daemon.agentSessionId ?? session.agentSessionId;
    e.toolsRestart = false;
    e.unwatch?.();
    await session.stop();
    await new Promise((r) => setTimeout(r, 0));
    e.token = this.#o.tokens.mint(e.id);
    e.transcript.redact(e.token);
    e.transcript.call({ ts: this.#o.clock.now(), type: level ? "level-reopened" : "tools-reopened" });
    return this.#startAgent(e, this.#reattachOf(e, agentSessionId));
  }

  /** What its backend starts it by at its level now, where a level is said at the start (`AcpAgentBackend.startKeyOf`). */
  #startKey(e: Entry): string | undefined {
    return e.backend instanceof AcpAgentBackend ? e.backend.startKeyOf(this.#levelOf(e)) : undefined;
  }

  /** How an agent opened again takes up its session: by its history when it has one, and afresh when it has said nothing yet
   *  (a session whose first turn is only beginning has no history, and resuming one fails before the new process starts). An agent not
   *  running here yet has its history from before: its record says so (`heard`), or the session's own. */
  #reattachOf(e: Entry, agentSessionId: string): { agentSessionId: string } | undefined {
    return (e.heard ?? e.daemon.heard ?? this.#saidOn(e.id, agentSessionId)) ? { agentSessionId } : undefined;
  }

  /** Written down beside its agent sessions: who may have them deleted. */
  #openedFor(id: string, device: string): void {
    try { noteOpener(this.#o.home, id, device); } catch (err) { this.#o.log?.(`[agents] ${id}: who opened it wasn't written down (${err instanceof Error ? err.message : String(err)})`); }
  }

  /** Written down at once: an agent session nothing names any more could never be deleted with its conversation. */
  #began(id: string, agentSession: string): void {
    try { noteAgentSession(this.#o.home, id, agentSession); } catch (err) { this.#o.log?.(`[agents] ${id}: its agent session wasn't written down (${err instanceof Error ? err.message : String(err)})`); }
  }

  /** The older saved session that `placeTaken` finds in the session's record, unless its agent said it can't open it. */
  #placeTaken(d: DaemonAgentRecord): string | undefined {
    if (d.agentSessionId === undefined) return undefined;
    try {
      const older = placeTaken(this.#o.host.history(d.sessionId), d.agentSessionId);
      return older === d.gaveUp ? undefined : older;
    } catch { return undefined; }
  }

  /** The conversation goes back to its older saved session, which an empty one took the place of: opened again, and given what was said since.
   *  Undefined when it can't be opened: it goes on with the one it has. */
  async #goBack(e: Entry, older: string, warm: boolean): Promise<AgentSession | undefined> {
    const own = (e.backend as { inProcess?: boolean }).inProcess === true;
    const was = e.daemon;
    try {
      if (own && !(await sessionKept(this.#o.home, older))) return undefined;
      const session = await this.#startAgentTimed(e, { agentSessionId: older }, new StepTimer(), warm);
      e.daemon = { ...e.daemon, heard: true };
      if (!e.peer) writeAgentRecord(this.#o.home, e.daemon);
      this.#owe(e, older);
      this.#o.log?.(`[agents] ${e.id}: gone back to its older saved session, which an empty one had taken the place of`);
      return session;
    } catch (err) {
      this.#o.log?.(`[agents] ${e.id}: its older saved session couldn't be opened: ${(err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 500)}`);
      // MOSS's own is tried at the next start (another program may hold it now); another maker's agent has answered.
      e.daemon = own || isContractError(err, "closed") || warm ? was : { ...was, gaveUp: older };
      if (!e.peer) writeAgentRecord(this.#o.home, e.daemon);
      e.token = this.#o.tokens.mint(e.id);
      e.transcript.redact(e.token);
      return undefined;
    }
  }

  /** The agent goes on without its own record of the conversation, or (`after`) with one that ends at that saved session: the person is told at
   *  the next turn, and it is given what MOSS keeps ahead of their message. */
  #owe(e: Entry, after?: string): void {
    if (e.peer) { e.owed = after === undefined ? {} : { after }; return; }
    this.#give(e, this.keptOf(e.id, after), after);
  }

  #give(e: Entry, kept: string | undefined, after: string | undefined): void {
    this.#o.log?.(`[agents] ${e.id}: ${after === undefined ? "its saved session isn't there" : "its saved session ends before the conversation does"}; ${kept === undefined ? "nothing of it is kept here" : "it is given what is kept here"}`);
    e.tell = after !== undefined ? MEMORY_BACK : kept === undefined ? MEMORY_GONE_EMPTY : MEMORY_GONE;
    if (kept === undefined) return;
    e.daemon = { ...e.daemon, first: e.daemon.first === undefined ? kept : `${e.daemon.first}\n\n${kept}` };
    if (!e.peer) writeAgentRecord(this.#o.home, e.daemon);
  }

  /** The conversation as this computer keeps it (`keptConversation`), without what no agent has read: that goes with the next prompt. */
  keptOf(id: string, after?: string): string | undefined {
    try {
      const records = this.#o.host.history(id), unread = new Set<unknown>(unreadInputs(records));
      return keptConversation(unread.size === 0 ? records : records.filter((r) => r.type !== "input" || !unread.has(r.input)), after);
    } catch { return undefined; }
  }

  /** The prompt of `input`, and before it what was sent while the agent couldn't be started, with its pictures. The environment that keeps the
   *  session makes the prompt, wherever the agent runs, so an agent on another one gets the same. */
  async #withUnread(id: string, e: ReadState, input: TurnInput, promptFor: (input: TurnInput) => Promise<{ text: string; images?: PromptPicture[] }>): Promise<{ text: string; images?: PromptPicture[] }> {
    const asked = await promptFor(input);
    if (e.allRead === true || goesAlone(input)) return asked;
    let missed: ReturnType<typeof unreadInputs>;
    try { missed = unreadInputs(this.#o.host.history(id), input); } catch { return asked; }
    // (Looked at again at the next prompt otherwise: this one may not reach the agent either.)
    if (missed.length === 0) e.allRead = true;
    return missed.length === 0 ? asked : withEarlier(asked, await Promise.all(missed.map(promptFor)));
  }

  /** What an agent run here for another computer is owed of the conversation, asked of that one before the next prompt. */
  async #handOver(e: Entry): Promise<void> {
    const { owed, peer } = e;
    if (owed === undefined || peer === undefined) return;
    e.owed = undefined;
    this.#give(e, await this.#peers?.kept(peer.device, e.id, owed.after), owed.after);
  }

  /** The session's own record: its agent said something on the saved session. One that can't be read counts as said: nothing is given up for it. */
  #saidOn(id: string, agentSessionId: string): boolean {
    try { return heardInLog(this.#o.host.history(id), agentSessionId); } catch { return true; }
  }

  /** What the person is told at a turn's start when their agent keeps the tool list it started with (`next-session`):
   *  which tools came and went, and that the agent gets them in its next session. Undefined when nothing it holds differs. */
  #toolsNotice(e: Entry): string | undefined {
    const was = e.toolsUntold;
    if (was === undefined) return undefined;
    e.toolsUntold = undefined;
    const now = e.toolNames ?? new Map<string, string>();
    const added = [...now].flatMap(([name, label]) => was.has(name) ? [] : [label]);
    const removed = [...was].flatMap(([name, label]) => now.has(name) ? [] : [label]);
    // A tool set to another loading, or its words changed, is no name added or removed: the person hears it as a change all the same.
    const named = (names: string[]) => names.slice(0, 5).join(", ") + (names.length > 5 ? `, and ${names.length - 5} more` : "");
    const what = [...(added.length > 0 ? [`new: ${named(added)}`] : []), ...(removed.length > 0 ? [`gone: ${named(removed)}`] : [])].join("; ");
    return `MOSS's plugin tools changed${what ? ` (${what})` : ""}. This agent doesn't take a change of tools in a running session, so it keeps the list it started with until its next session. A tool that has gone is refused if it calls it.`;
  }

  /** What a session's agent named for one it starts or proposes: its own folder, agent, model and effort where it named none. */
  #startOf(e: Entry, p: SessionBegin): SessionStart | { refused: string } {
    const root = p.folder === undefined ? e.root : p.folder.startsWith("home/") ? p.folder : isAbsolute(p.folder) ? this.#o.panel?.treePath(p.folder) : undefined;
    const computer = /^home\/([^/]+)(?:\/|$)/.exec(root ?? "")?.[1];
    if (root === undefined || computer === undefined) return { refused: "Name the folder by its whole path, or as home/<environment>/… for one of another environment." };
    const mine = p.agent === undefined || p.agent === e.backend.id ? this.#o.host.get(e.id) : undefined;
    const model = p.model ?? mine?.model, effort = p.effort ?? (p.model === undefined ? mine?.effort : undefined);
    if (p.knows === true) {
      const why = this.#cantKnow(e.id, { backend: p.agent ?? e.backend.id, computer, root, ...(p.worktree ? { worktree: {} } : {}) });
      if (why !== undefined) return { refused: `${why} ${OR_THE_TASK}` };
    }
    return {
      ...(p.knows === true ? { copyOf: e.id } : {}), backend: p.agent ?? e.backend.id, computer, root, ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }), ...(p.worktree ? { worktree: {} } : {}), ...(p.title === undefined ? {} : { title: p.title }),
    };
  }

  /** The approval a bot's agent's `SendMessage` waits for (spec §9.2: "messaging the bot's own sessions or a session whose level is no wider
   *  than its own" runs without asking at ask for risky actions; read only is absolute, ask asks, a wider target's a card every time):
   *  the same call as in its bot's own session, judged by the bots' approval check (`BridgeToolSource.judge`), at the target the rule
   *  resolved (never the model's `to`, which may be a title). A session the person drives (no bot) is not asked here: the spec gives
   *  nothing for it. A bot's agent with no judge wired (no approvals here) is refused, as the late-bound source refuses: never sent
   *  without the ask. */
  #messageApproval(sessionId: string, text: string): ((target: SessionView) => Promise<string | undefined>) | undefined {
    return this.#senderFacts(sessionId)?.bot === undefined ? undefined : (target) => this.#judgeMessage(sessionId, target.id, text);
  }

  /** The session that sends, as the approvals read it. */
  #senderFacts(sessionId: string): AgentSessionFacts | undefined {
    const e = this.#entries.get(sessionId), r = this.#remote.get(sessionId);
    return e !== undefined && e.peer === undefined ? this.#facts(e)
      : r !== undefined ? { id: r.id, kind: r.bot === undefined ? "coding" : "agent", backend: r.backend, ...(r.bot === undefined ? {} : { bot: r.bot }), computer: r.computer, root: r.root }
      : undefined;
  }

  /** One message judged as the bots' approval check judges a `SendMessage` to `to`: why it isn't sent, or undefined. */
  async #judgeMessage(sessionId: string, to: string, text: string): Promise<string | undefined> {
    const judge = this.#o.pluginTools?.judge, facts = this.#senderFacts(sessionId), e = this.#entries.get(sessionId), r = this.#remote.get(sessionId);
    if (judge === undefined || facts === undefined) return "SendMessage was refused: this environment's approvals aren't running for agents here, so the message isn't sent.";
    const level = e === undefined ? r?.level : this.#routineLevelOf(e);
    const signal = e?.driver.currentSignal();
    const ctx: BridgeCallContext = {
      computer: facts.computer, origin: e?.driver.currentOrigin() ?? "agent", ...(facts.bot === undefined ? {} : { bot: facts.bot }), ...(level === undefined ? {} : { level }), ...(signal ? { signal } : {}), session: facts,
    };
    const v = await judge(facts, ctx, { served: "SendMessage", input: { to, message: text }, callId: randomUUID() });
    return v.allowed ? undefined : v.message;
  }

  /** An agent's `SendMessage` (§9.3, §9.5): a message to another session it may reach, under the protocol's one rule. */
  /** What the agent's `SendMessage` answers: where it went and what became of it (`said`), in that computer's words for an agent run here for
   *  another computer's bot. `text` left out: only the notice is asked for (`more.notifyWhenIdle`). */
  async agentMessage(sessionId: string, text: string | undefined, to?: string, more: MessageMore = {}): Promise<void | { said: string }> {
    const e = this.#entries.get(sessionId);
    if (!e) throw new ContractError("not_found", `no agent ${sessionId}`);
    // An agent run here for another computer's bot: that computer checks where it may go and delivers it.
    if (e.peer) {
      if (!this.#peers) throw new ContractError("closed", "this environment has no link to the bot's environment");
      return this.#peers.sendMessage(e.peer.device, sessionId, text, to, more);
    }
    return this.#send(sessionId, text, to, more);
  }

  async #send(sessionId: string, text: string | undefined, to?: string, more: MessageMore = {}, approved?: true): Promise<{ said: string }> {
    const contact = to === undefined ? undefined : this.#o.contacts?.named(sessionId, to);
    if (contact !== undefined) {
      if (text === undefined || more.notifyWhenIdle === true) throw new ContractError("refused", NO_NOTICE_OF_CONTACTS);
      // It leaves through the plugin: judged as that plugin's tool is, in every kind of session.
      const refusal = approved === true ? undefined : await this.#judgeMessage(sessionId, contact.to, text);
      if (refusal !== undefined) throw new ContractError("refused", refusal);
      const r = await this.#o.contacts!.send(sessionId, contact.to, text, more.summary);
      if ("refused" in r) throw new ContractError("refused", r.refused);
      return r;
    }
    const r = await this.#messenger.send(sessionId, {
      ...(text === undefined ? {} : { message: text }), ...(to === undefined ? {} : { to }), ...(more.summary === undefined ? {} : { summary: more.summary }), ...(more.notifyWhenIdle === true ? { notifyWhenIdle: true } : {}),
    }, approved === true || text === undefined ? undefined : this.#messageApproval(sessionId, text));
    if ("refused" in r) throw new ContractError("refused", r.refused);
    if ("about" in r) return { said: sentWords(r.about, undefined, r.notice) };
    return { said: sentWords(r.delivered, deliveryOutcome(r.disposition, r.waitingFor, r.waitingForBackend), r.notice) };
  }
}

/** What a `SendMessage` says beside its words and where they go. */
export type MessageMore = Pick<BridgeMessage, "summary" | "notifyWhenIdle">;

/** Keep an unfamiliar choice recorded, without taking it for permission to follow a higher level. */
function sessionLevel(value: string | undefined): Level | undefined {
  return value === undefined ? undefined : LEVELS.find((level) => level === value) ?? "read-only";
}

/** The level a coding session begins at: its environment's, and never above that of the session whose agent starts it, or made the routine it is a run of. */
function startsAt(own: Level | undefined, atMost: Level | undefined): Level | undefined {
  return atMost === undefined ? own : peerLevel(atMost, own ?? "read-only");
}

const EFFECTS: Record<string, ActionEffect> = {
  read: "read", edit: "edit", delete: "delete", move: "move", search: "search", execute: "execute", think: "think", fetch: "fetch",
};

/** ACP's tool kind as the level table's effect; anything else is `other` (the reviewer judges it at ask-risky). */
export function effectOf(toolKind: string): ActionEffect {
  return EFFECTS[toolKind] ?? "other";
}

/** The key a card's "always" saves as MOSS's own rule (S5 edit 5): a command exactly, or an MCP tool, each under the
 *  agent's backend, so an agent's rule never covers a bot's own tool of the same name, or the reverse (review 4), and
 *  each written so no two calls share a key (check 2's minor 2). */
export function ruleKeyOf(backend: string, ask: AgentPermissionAsk): string | undefined {
  // The server and tool as a JSON pair: `mcp__a__b__c` could be server `a__b` and tool `c`, or `a` and `b__c`.
  if (ask.mcp) return `Agent(${backend}):mcp(${JSON.stringify([ask.mcp.server, ask.mcp.tool])})`;
  const command = (ask.rawInput as { command?: unknown } | undefined)?.command;
  if (ask.toolKind === "execute" && typeof command === "string" && command.length > 0 && command.length <= 2000) return `Agent(${backend}):Bash(${command})`;
  // An edit of one file the core resolved: that file, for that agent, as a bot's edit rule is its file (lane MC: a code
  // session's agent's card offers what a bot's does, "Always allow" included).
  if (effectOf(ask.toolKind) === "edit" && ask.paths.length === 1) return `Agent(${backend}):${acpHookCall(ask).name}(${ask.paths[0]})`;
  return undefined;
}

const TITLES = AGENT_TITLES;

function sealedText(s: string, max: number): string {
  const w = s.toWellFormed();
  return w.length > max ? w.slice(0, max) : w;
}

/** The levels at which the reviewer reads what isn't known to be harmless, and only what is really risky comes to a card. */
const REVIEWED: ReadonlySet<Level | undefined> = new Set<Level>(["ask-risky", "accept-edits"]);

/** The card's sealed fields, in the shape a bot's tool card has (approvals/bot-check.ts `botToolRequest`), so it reads like
 *  any other tool card (the app's card-summary.ts): the tool in MOSS's names (`what`: a built-in's as text, a server's
 *  tool as code), a command as code, any other input as its JSON in `detail` (the app shows it as text, never as JSON),
 *  the resolved paths as a list. Headings from this table; the agent's own words only as code or row values. */
/** How long an agent a bot started waits for the person before its bot hears of it. */
export const BOT_TOLD_AFTER_MS = 60_000;

/** One line of someone's words, cut. */
function lineOf(s: string, max: number): string {
  return s.replace(/[\s\p{C}]+/gu, " ").trim().toWellFormed().slice(0, max);
}

/** What a request asks to do, as an "asked to …" goes on: the kind of act alone, never the agent's own words. */
function cardTitleOf(ask: AgentPermissionAsk): string {
  switch (effectOf(ask.toolKind)) {
    case "execute": return "run a command";
    case "edit": return "change a file";
    case "move": return "move a file";
    case "delete": return "delete a file";
    case "read": case "search": return "read something of yours";
    case "fetch": return "open a page on the web";
    default: return "use one of its tools";
  }
}

/** A refusal's one sentence for the agent. */
function refusalWords(title: string, why: string): string {
  const what = lineOf(title, 120);
  return `[MOSS refused ${what === "" ? "that" : JSON.stringify(what)}: ${why}.]`;
}

function cardFields(e: Entry, ask: AgentPermissionAsk): ApprovalRequest["fields"] {
  const effect = effectOf(ask.toolKind);
  const call = acpHookCall(ask);
  const { acpKind: _kind, ...input } = call.input;
  const command = typeof input.command === "string" ? input.command : undefined;
  const fields: Partial<Record<string, SealedValue>> = {
    title: { type: "text", text: TITLES[effect] },
    what: ask.mcp === undefined ? { type: "text", text: call.name } : { type: "code", code: sealedText(call.name, 4000) },
    ...(command !== undefined
      ? { command: { type: "code", code: sealedText(command, MAX_CARD_CODE) } }
      : { detail: { type: "code", code: sealedText(JSON.stringify(input, null, 2) ?? "", MAX_CARD_CODE), language: "json" } }),
    computer: { type: "text", text: e.computer },
    source: { type: "rows", rows: [
      { label: "Agent", value: sealedText(e.backend.id, 4000) },
      { label: "Started by", value: e.bot === undefined ? "You" : sealedText(e.bot, 4000) },
      { label: "Folder", value: sealedText(e.root, 4000) },
      { label: "The agent's title", value: sealedText(ask.title, 4000) },
      ...(e.bot === undefined ? [] : [{ label: "Its session's title", value: sealedText(e.title ?? e.backend.id, 4000), name: true as const }]),
    ] },
    // A bot's agent asks as itself, never as its bot: "<bot>'s agent <title> is asking, not <bot> itself".
    // The bot's and the agent's own words are rows (the "Started by" row and the agent's title), never words of the engine's sentence.
    ...(e.bot === undefined ? {} : { reason: { type: "text", text: "This agent was started by a bot (named below); the agent is asking, not the bot itself." } }),
  };
  if (ask.paths.length > 0) {
    const shown = ask.paths.slice(0, 200).map((p) => sealedText(p, 4000));
    if (ask.paths.length > shown.length) shown.push(`… and ${ask.paths.length - shown.length} more`);
    fields["paths"] = { type: "list", items: shown };
  }
  return fields as ApprovalRequest["fields"];
}

/** A prompt another computer sent for an agent it keeps here: its pictures are put where this session's lie, so an agent that
 *  takes none in its prompt can open them. */
function picturesHere(home: string, id: string, prompt: { text: string; images?: PromptPicture[] } | undefined): { text: string; images?: PromptPicture[] } | undefined {
  if (prompt?.images === undefined) return prompt;
  return { ...prompt, images: prompt.images.map((i) => {
    try {
      return { ...i, path: stageSessionImage({ sessionId: id, mediaType: i.mimeType as StageImageMediaType, dataBase64: i.data }, { folder: join(sentRootOf(home, id), id) }) };
    } catch { return i; }
  }) };
}

const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".heic": "image/heic", ".heif": "image/heic", ".tif": "image/tiff", ".tiff": "image/tiff", ".bmp": "image/bmp" };

/** What a session input says to the agent: a message from its bot is its next prompt as written (§9.3); another session's is
 *  framed as that session's (`titleOf` gives its title), never as the user's words (§9.5). */
/** What goes along of messages the agent hasn't read, the newest first to have room: pictures and words. */
const EARLIER_PICTURES = 20, EARLIER_PICTURE_CHARS = 16 * 1024 * 1024, EARLIER_CHARS = 60_000;

/** `asked` with the messages before it that no agent read. Each message counts its pictures from 1, so the earlier ones' get numbers after this one's. */
export function withEarlier(asked: { text: string; images?: PromptPicture[] }, earlier: readonly { text: string; images?: PromptPicture[] }[]): { text: string; images?: PromptPicture[] } {
  let next = Math.max(0, ...(asked.images ?? []).map((i) => i.n ?? 0), ...[...asked.text.matchAll(/\[Image #(\d+)/g)].map((m) => Number(m[1])));
  let room = EARLIER_CHARS, pictureRoom = EARLIER_PICTURE_CHARS, left = 0;
  const said: string[] = [], pictures: PromptPicture[] = [];
  for (const m of [...earlier].reverse()) {
    if (left > 0 || (room -= m.text.length) < 0) { left++; continue; }
    const as = new Map<string, number>();
    const numbered = (n: string): number => as.get(n) ?? (as.set(n, ++next), next);
    let text = m.text.replace(/\[Image #(\d+)/g, (_, n: string) => `[Image #${numbered(n)}`);
    for (const picture of m.images ?? []) {
      const n = numbered(String(picture.n ?? `at ${pictures.length}`));
      if (pictures.length === EARLIER_PICTURES || picture.data.length > pictureRoom) text += `\n[Image #${n} is too much to send again with this message; ask for it if you need it.]`;
      else {
        pictureRoom -= picture.data.length;
        pictures.push({ ...picture, n });
      }
    }
    said.unshift(text);
  }
  const head = `You couldn't be started when ${earlier.length === 1 ? "this message came, so nobody has read it" : "these messages came, so nobody has read them"} yet:${left === 0 ? "" : ` (${left} before ${earlier.length - left === 1 ? "it" : "them"} left out for length; ask the person what ${left === 1 ? "it" : "they"} said if you need it)`}`;
  const images = [...pictures, ...(asked.images ?? [])];
  return { ...asked, text: [head, ...said, "And now:", asked.text].join("\n\n"), ...(images.length === 0 ? {} : { images }) };
}

export async function promptOf(input: TurnInput, titleOf?: (session: string) => string | undefined, filePath: (path: string) => string = (p) => p, deviceLine?: string, about?: AboutAgent): Promise<{ text: string; images?: PromptPicture[] }> {
  switch (input.from) {
    case "user": {
      const missing: string[] = [];
      const images = (input.images ?? []).flatMap((img) => {
        try {
          return [{ mimeType: IMAGE_TYPES[extname(img.path).toLowerCase()] ?? "application/octet-stream", data: readFileSync(img.path).toString("base64"), n: img.n, path: img.path }];
        } catch {
          // Said, so the agent doesn't answer as if it had seen it.
          missing.push(`[Image #${img.n} couldn't be read, so it isn't with this message.]`);
          return [];
        }
      });
      // The agent is told where each file really is (a message names it by its folder-tree path).
      const files = [...missing, ...(input.files ?? []).map((f) => `[File #${f.n}: ${filePath(f.path)}]`)].join("\n");
      const text = files ? `${input.text}\n\n${files}` : input.text;
      return { text: [deviceLine, spokenLine(input.spoken), text].filter((l) => l !== undefined).join("\n"), ...(images.length ? { images } : {}) };
    }
    case "bot":
      return { text: `${input.text}${filesNamedLine(input.text)}` };
    case "agent":
      return { text: formatTurnInput(input, "bot", undefined, about) };
    case "session":
      return { text: formatSessionMessage(input, titleOf?.(input.session)) };
    case "task-notification":
      return { text: formatTurnInput({ ...input, transcript: filePath(input.transcript) }, "bot", undefined, about) };
    case "routine":
      return { text: `From the routine "${input.name}":\n\n${input.text}` };
    case "plugin":
      return { text: input.app === undefined ? `Message from the plugin ${input.pluginId}${input.sender === undefined ? "" : `, sent by ${input.sender}`}:\n\n${input.sender === undefined ? "" : `${PLUGIN_MESSAGE_FRAME}\n`}${input.text}` : `Message from a page the plugin ${input.pluginId} drew:\n\n${PAGE_MESSAGE_FRAME}\n${input.text}` };
    case "reaction":
      // (A bot's conversation alone has reactions.)
      return { text: `The user reacted ${input.emoji ?? "with nothing"} to: ${input.quoted}` };
    case "note":
    case "notice":
      return { text: `[${input.label}] ${input.text}` };
    case "task":
      // MOSS's own word to go on (an answer the agent finished between turns), not what a task printed.
      return { text: input.task === LATE_RESULT_TASK ? input.text : formatTurnInput(input, "bot") };
  }
}

/** The device line due before this input, or none; a failing lookup says nothing. */
function deviceLineOf(o: { deviceLine?: (sessionId: string, input: TurnInput) => string | undefined }, id: string, input: TurnInput): string | undefined {
  try { return o.deviceLine?.(id, input); } catch { return undefined; }
}

/** The record and session fields naming a request's plugin agent definition (`<plugin>:<id>`), or none. */
function definitionOf(req: AgentRequest): { definition?: string } {
  return req.definition === undefined ? {} : { definition: `${req.definition.pluginId}:${req.definition.id}`.slice(0, 200) };
}

/** The sandbox of an agent a bot started: the agents' policy with every write root that holds its folder taken out
 *  (the user's home), so its commands write temp alone, as a bot's commands write no more than their own folders and
 *  temp. Its file tools still ask at the bot's level. A level with no sandbox (`open`) starts it in any folder, one inside the temp folder too. */
export function botChildPolicy(policy: SandboxPolicy, rootPath: string, userHome: string | undefined, open = false): SandboxPolicy {
  const holds = (w: string) => {
    const rel = relative(w, rootPath);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  };
  const allowWrite = policy.allowWrite.filter((w) => w !== userHome && !holds(w));
  if (allowWrite.length === 0 && !open) throw new ContractError("refused", "an agent a bot starts needs a temp folder to write, and this environment's fence names none");
  return { ...policy, allowWrite };
}

/** `botRootRefusal` for the path as resolved and for where it really is on disk (a link `~/Projects/x → ~/.ssh`
 *  passes the first and not the second), each against the home as written and as it really is. A root that isn't
 *  there is refused. */
export function botRootRefusalOnDisk(rootPath: string, userHome: string | undefined, os: Os): string | undefined {
  const first = botRootRefusal(rootPath, userHome, os);
  if (first !== undefined || userHome === undefined) return first;
  let real: string;
  try {
    real = realpathSync.native(rootPath);
  } catch {
    return "isn't there";
  }
  let realHome = userHome;
  try { realHome = realpathSync.native(userHome); } catch { /* the home as written */ }
  const onDisk = botRootRefusal(real, realHome, os);
  return onDisk === undefined ? undefined : `leads to ${real}, which ${onDisk}`;
}

async function botRootRefusalOnDiskAsync(rootPath: string, userHome: string | undefined, os: Os): Promise<string | undefined> {
  const first = botRootRefusal(rootPath, userHome, os);
  if (first !== undefined || userHome === undefined) return first;
  let real: string;
  try {
    real = await realpath(rootPath);
  } catch {
    return "isn't there";
  }
  const realHome = await realpath(userHome).catch(() => userHome);
  const onDisk = botRootRefusal(real, realHome, os);
  return onDisk === undefined ? undefined : `leads to ${real}, which ${onDisk}`;
}

/** Why a root a bot named can't be an agent's (undefined when it can): it must be a folder strictly inside the user's
 *  home (never the home itself, `/`, or anything outside it), not a hidden folder or one inside one (`~/.ssh`,
 *  `~/.config`), not `~/Library` (macOS) or inside it, and neither inside nor holding any of the user's secret places.
 *  The fence's `checkAgentRoot` has already refused the MOSS home (every bot's folder is in it), a development folder
 *  and every fenced item. With no user home known, a bot starts no agent. */
export function botRootRefusal(rootPath: string, userHome: string | undefined, os: Os): string | undefined {
  if (userHome === undefined) return "can't be checked: this environment's home isn't known";
  const rel = relative(userHome, rootPath);
  if (rel === "" ) return "is your whole home";
  if (rel.startsWith("..") || isAbsolute(rel)) return "isn't inside your home";
  const parts = rel.split(/[\\/]/).filter((x) => x !== "");
  if (parts.some((x) => x.startsWith("."))) return "is a hidden folder, or inside one";
  if (os === "macos" && parts[0]?.toLowerCase() === "library") return "is in your Library";
  const within = (a: string, b: string) => { const r = relative(a, b); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };
  for (const place of secretReadPlaces(os, userHome)) {
    if (within(place.path, rootPath) || within(rootPath, place.path)) return "holds, or is inside, a place your keys or sign-ins are kept";
  }
  return undefined;
}
