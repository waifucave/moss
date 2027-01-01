// MOSS's own coding agent as an ACP backend (spec §9.3 "[D] the inherited coding mode becomes an ACP agent that bots
// can delegate to like any other"; the controller's option A for K-M3): `moss-code`.
//
// * **ACP, in the daemon.** Each delegation gets its own ACP agent, clover-sdk's `serveAcpAgent` over the SDK's
//   `query()` on the embedded runtime (lane A's embedded spawn and the daemon's provider fill), and MOSS's own
//   `AcpAgentSession` talks to it through an in-memory pipe: the same client, quirks row, permission cards and
//   transcript as every ACP agent, with no child process and no new door for credentials.
// * **The coding mode:** the runtime's coding prompt (the preset `serveAcpAgent` appends the bridge's essentials to),
//   its coding tools, and plan mode as its read-only mode. No settings files load, and only MOSS's answer to a
//   request allows a tool call (`serveAcpAgent`'s rule).
// * **The fence** is the runtime's own Bash and file sandbox, from the session's `SandboxPolicy` (writes only where it
//   allows, the fenced set denied for reads and writes), as for every in-process session.
// * **The bridge** is an in-process MCP server for the session (bridge/in-process.ts), in place of the stdio one the
//   manager names in the spec: there is no process to bind a token to. A call to a plugin's tool on it is judged where
//   the bridge runs it (plugin-reach.ts: the tool card under its real name, Settings' Tools, the saved rules), so its
//   ACP request names its server and tool from the runtime's own tool name (`mcpCallOf`): the broker lets a bridge
//   call through (rule 2) and the user sees one card, the judge's. The bridge's own tools ask as before.
// * **The pause** (lane A's rule, #238): while the gate says no, every model turn holds at its start
//   (`UserPromptSubmit`, the runtime's own included: a background task's notification starts one), every tool call
//   holds at a fail-closed `PreToolUse` (read-only ones too, which never ask), an allow given while it came on waits for
//   the resume, and the agent's background commands are stopped, as the host.
// * **The hooks** join the base options' with lane A's `mergedHooks`: the pause and the fence's check first, the
//   base's (never allowing), then the pause and the fence's check again, last. The provider fill is lane A's
//   `fillProvider`, which may set only the model's own keys.
import { judgedAsk } from "../../approvals/command-start";
import { openEnv } from "../../fence/open-env";
import { judgesAt, opensAt, openSandbox } from "../../fence/open-level";
import { noDefaultModelReason } from "../../default-model";
import { fillOf } from "../../sessions/context-kept";
import { cutSaveNotes, finishCutRulesFirst } from "../../sessions/atomic-file";
import { pendingProjectRules } from "../../sessions/recovery-rules";
import { anchorRule } from "../../runtime-sdk/host/run-home/settings";
import { WAITING_NOTE, WAITING_TEXT } from "../../local-model/offline";
import { isLocalModel, localAddress, localModelGone, LOCAL_PROVIDER_ID, localModel, type LocalModelPresence } from "../../local-model/address";
import { ALLOWANCE_NOTE, ledBy, type AllowanceWait } from "../../allowance-wait";
import { DATA_RETENTION_TEXT, DATA_SHARING_TEXT, isDataRetentionRefusal, isDataSharingRefusal, type RetentionOffer } from "../../model-retention";
import { loadFailure } from "../../local-model/load-status";
import { alreadySaid, endedRefusalText, isModelRefusal, MODEL_ENDED_NOTE, movedOn, movedText, saidEnded, type EndedModelDeps } from "../../model-ended";
import { LOCAL_MODEL_NOTE, localModelNoteText } from "../../local-model/bot-driver";
import { caughtUp, type Meanwhile } from "../../local-model/meanwhile";
import { fittedResult, RENEW_AT_TOKENS, SMALL_TOOL_WORDS, SMALL_TOOLS, smallPrompt, smallShell } from "../../local-model/profile";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { DEFAULT_COMPACTION_THRESHOLD, query as sdkQuery, SDK_VERSION, type CanUseTool, type HookCallbackMatcher, type McpSdkServerConfigWithInstance, type Options } from "@waifucave/clover-agent-sdk";
import { RUNTIME_VERSION } from "@waifucave/clover-agent-runtime/version";
import { runtimeGit } from "../../platform/git-program";
import { FORK_AGENTS_RUNTIME_MIN, runtimeAtLeast, runtimeVersionForGate } from "../../runtime-sdk/versions";
import { scriptWorkerAvailable } from "../../runtime-sdk/script-worker";
import { serveAcpAgent, toolKindOf, type AcpAgentServer, type AcpQuery, type AcpQueryFn } from "@waifucave/clover-agent-sdk/acp";
import type { AnswerMeter, SessionMeter } from "../../usage/answer-speed";
import type { TurnUsageEvent } from "../../usage/counter";
import { TurnCost } from "../../usage/turn-cost";
import { ToolCalls, type SessionToolCount } from "../../usage/tool-calls";
import type { AgentBackend, AgentDetection, AgentQuirks } from "../../contracts/agent-backend";
import type { Clock } from "../../contracts/clock";
import { MidTurn } from "./mid-turn";
import { ContractError } from "../../contracts/common";
import { UserSelections } from "../acp/selections";
import { AcpAgentSession, type AgentProcess } from "../acp/session";
import { NOT_OPENED_AGAIN } from "../heard";
import type { AcpStartSpec, AgentWire } from "../backend";
import type { AgentPauseGate } from "../manager";
import { COMMAND_MAX, type TaskInfo } from "../../sessions/work/tasks";
import type { Os } from "@waifucave/moss-protocol";
import { FirstTurn } from "../start-timing";
import { agentPolicyOf, deniesAround, fileToolDenials, holdsMemory, realPathOf, withMemoryOpen } from "../memory";
import { fileToolRefusal } from "../file-tool-fence";
import { chatDeleteTool, chatEnv, chatFileRefusal, chatHasCommands, chatRoots, chatSandbox, type ChatPlaces } from "../chat";
import { runtimeDenyForms } from "../../fence/runtime-deny-forms";
import { inProcessSandboxReady, notAvailableHere, sandboxMissing } from "../sandbox/in-process";
import { NOT_FOR_A_HELPER, SESSIONS, beginsSession } from "../bridge/sessions";
import { isMossBridgeTool } from "../bridge/own-tools";
import { GLOSSARY, WRAP_UP, WRAP_UP_NOT_A_HELPERS } from "../bridge/tools";
import { chatTooLong, failureWords } from "../../projector/failure-words";
import { mayHave } from "../held-tools";
import { helpersOf } from "./helpers";
import { runtimeWarningOf } from "../runtime-warnings";
import { HelperLimit } from "./helper-limit";
import { ScriptCalls } from "../../projector/script-calls";
import { botSandbox, isUnknownTask } from "../../runtime-sdk/turn-loop/driver";
import { ownSocketSandbox, runtimeSessionTemp } from "../../fence/runtime-sockets";
import { hostOsOf } from "../../runtime-sdk/turn-loop/home-deny";
import { MISPLACED_SANDBOX_FLAG_REFUSAL, fencedReadOnlyCommand, misplacedSandboxFlag, outsideSandboxFlagOf, realFileWriteInput, windowsFileToolInput } from "../../approvals/bot-check";
import type { Level } from "@waifucave/moss-protocol";
import { botChildSandboxOf, botChildWriteRefusal, inProcessToolKind, LEVEL_DROPPED, type BotChildSandbox } from "../../runtime-sdk/turn-loop/subagent-backend";
import { fillProvider } from "../../runtime-sdk/turn-loop/embedded-session";
import { EditWatch } from "../edits";
import { mergedHooks } from "../../runtime-sdk/turn-loop/hook-merge";
import { personReadHook, personSearchHook } from "../../fence/person-hook";
import { personReadFileRefusal, type PersonReadRules } from "../../fence/person-reads";
import { withCardWaits } from "../../approvals/card-waits";
import { environmentFieldRefusal } from "../../tree/attach-first";
import { scriptWords } from "../../runtime-sdk/script-words";
import { coreToolsServer, toolUseIdOf, type CoreToolDef } from "../../runtime-sdk/turn-loop/servers";
import { sentOffServer, underSentOff } from "../../approvals/sent-off";
import { ASK_USER_QUESTION_TOOL } from "../../runtime-sdk/question-bridge";
import { GO_ON, ManyAgents, manyQuestion, manyWords, type ManyAgentStart } from "../many-agents";
import { projectRootsOffLoop } from "../../runtime-sdk/project-keys";
import { instructionFilesText } from "./instruction-files";
import type { AgentRouting, AgentRoutingFactory } from "./routing";

export const MOSS_CODE_ID = "moss-code";

/** A plugin's tool on the session's bridge being asked about: its bridge name, and the runtime's tool name for it. */
interface BridgeCall { tool: string; name: string }

/** What `serve` needs: the session's root (a folder that exists), its model and effort, and its fence. */
export type CodeAgentServeSpec = Pick<AcpStartSpec, "root" | "model" | "effort" | "fence">;


/** The coding agent served to an outside client: the client's lines go in with `feed`; `close` ends it. */
export interface CodeAgentServed {
  feed(line: string): void;
  /** Settles when the agent has ended (closed, or its server failed). */
  readonly ended: Promise<void>;
  close(): Promise<void>;
}

/** The coding agent's tools: the runtime's coding set, with plan mode; the bot's own tools never. Messages to other sessions
 *  (`SendMessage`, `ListSessions`: spec revision 20, §9.5) are the bridge's own tools, MCP tools of its in-process server, for
 *  every session of this agent, a bot's or not: they are no built-in tool and are not listed here. `TaskStop` here is the
 *  runtime's own, for the agent's background commands. */
/** `AskUserQuestion`, the blocking question (the owner's ruling of 2026-11-25: a coding agent's question waits for the
 *  person's answer), is added to these for a session MOSS runs when the core hands the question bridge (`questions`): never for
 *  the one-off served query, which has no session to show a card in. */
export const MOSS_CODE_TOOLS: readonly string[] = [
  "Bash", "Read", "Write", "Edit", "Glob", "Grep", "NotebookEdit", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet", "TaskOutput", "TaskStop",
  "Monitor", "EnterPlanMode", "ExitPlanMode",
  ...(process.platform === "win32" ? ["PowerShell"] : []),
];

const EXIT_PLAN_MODE_TOOL = "ExitPlanMode";
/** What the agent hears when the person doesn't start its plan. */
const PLAN_READS = "This session only reads, so there is nothing to start. Give the plan in your reply.";
const PLAN_OF_A_HELPER = "Give the plan in your reply: it goes to the agent that sent you.";
const planKept = (words: string | undefined): string => words === undefined
  ? "The person didn't start the plan. You are still planning: nothing may be changed yet. End your turn and wait for what they write."
  : `The person didn't start the plan and wrote: ${JSON.stringify(words)}\nYou are still planning: revise the plan with that and present it again with ExitPlanMode.`;

/** A chat's (`agents/chat.ts`): the same without plan mode, and without the shells and their tasks where it has no commands. */
const NOT_IN_A_CHAT: ReadonlySet<string> = new Set(["EnterPlanMode", "ExitPlanMode"]);
const COMMAND_TOOLS: ReadonlySet<string> = new Set(["Bash", "PowerShell", "Monitor", "TaskOutput", "TaskStop"]);
export const chatTools = (os: Os): string[] => MOSS_CODE_TOOLS.filter((t) => !NOT_IN_A_CHAT.has(t) && (chatHasCommands(os) || !COMMAND_TOOLS.has(t)));

/** What MOSS's ACP client reads for this agent (S5 §8's rows), from its own code in clover-sdk's `acp/agent.ts`. */
export const MOSS_CODE_QUIRKS: AgentQuirks = {
  launch: { command: {}, identity: { versionArgs: [], versionPattern: "" }, envAllow: [], envSet: {}, versions: "*" },
  capabilities: { snakeCaseDuplicates: false, httpMcpUnadvertised: false },
  mcp: { transports: ["stdio", "http", "sse"], storesPlainText: false, passesEnvironment: false, instructionsReachPrompt: true, systemPromptChannel: "_meta.systemPrompt", tellsConversationId: false,
    // The runtime takes an in-process server's tools once, when its query opens (agent SDK 0.0.80/0.0.81: `toWireMcpServers`,
    // nothing re-reads `listTools()`), so a changed list reaches it by opening it again, which the manager does before
    // the next turn (a `session/resume`, no replay), as the bot driver does for its own servers (`#serversChanged`).
    toolListChanges: "next-turn",
    // Its runtime defers every MCP tool the bridge does not flag, and the bridge's Glossary loads them in place of ToolSearch.
    toolSearch: "host" },
  // `session/resume` opens the transcript with no replay; there is no `load`.
  sessions: { load: { supported: false, replays: false }, resume: { supported: true, replays: false }, replayKeepsToolCallIds: true, listFiltersHonestly: false, close: true },
  // A refused call's result is an error (`failed`); a cancel interrupts the turn, which may leave calls open.
  turns: { refusal: "reported-failed", cancelLeavesToolCallsOpen: true, reportsUsage: true, quotaErrorsAsText: false },
  permissions: { optionKinds: ["allow_once", "allow_always", "reject_once"], neverAsks: [], mcpNames: null },
  config: { modelOption: "model", effortOption: "thought_level", effortInModel: false, choicePersists: false },
  auth: { methods: [], requiredError: {} },
  progress: { countsChildProcesses: false },
  placement: "local",
  marks: [],
  // The runtime's `Agent` tool, titled by its name (`toolTitleOf`) on the ACP wire: it is offered per session, so it is
  // not in `MOSS_CODE_TOOLS` (§9.5 "Subagents").
  subagents: { toolNameAt: "title", tools: ["Agent", "Task"], name: ["description", "subagent_type"], model: "model" },
};

/** Plan mode is the read-only one (it asks before any change). */
export const MOSS_CODE_READ_ONLY_MODE = { option: "mode", values: ["plan"] } as const;

export interface MossCodeDeps {
  countTool?: SessionToolCount;
  /** Times the answers of an agent that a bot sent off, on the frames read here anyway; a person's coding session isn't timed. */
  meter?: SessionMeter;
  /** The model a session is on now, where it changed since its start. */
  modelOf?(session: string): string | undefined;
  helperLimit?(): number;
  execTool?(bot?: string): boolean;
  clock: Clock;
  /** The base options of a session on the embedded runtime (lane A's `embeddedSessionOptions`): the brand on the MOSS
   *  home, an allow-listed environment, the embedded spawn hook, no settings files. */
  baseOptions(o: { model: string; effort?: string; cwd: string }): Options;
  /** The person's read rules as they bind a session now (`fence/person-reads.ts`): the runtime holds the rules it started
   *  with, so a session whose signature changed starts again (resuming) before its next turn. */
  readRules?(): ({ signature: string } & Partial<PersonReadRules>) | undefined;
  /** The MOSS home (the search filter's own never-read places). */
  home?: string;
  /** The daemon's provider fill for a real model (lane A's `fillProvider`); a test model needs none. */
  fillProvider?(model: string, options: Options): void | Promise<void>;
  /** The model when the delegation names none (the user's default). */
  defaultModel(): string;
  /** The effort written with the user's default model, for a session that names neither a model nor an effort. */
  defaultEffort?(): string | undefined;
  /** The default model refused for want of data retention: whether the message waits for the person's answer to the card (`model-retention.ts`). */
  retention?: Pick<RetentionOffer, "waits">;
  /** The free allowance of a provider reached with the person's account is used up: the message waits (`allowance-wait.ts`). */
  allowance?: AllowanceWait;
  /** A model that has ended: the session goes on with the one that takes its place (`model-ended.ts`). */
  ended?: EndedModelDeps;
  /** The model MOSS runs itself (`local-model/`): what answers a session on it, and one whose own provider can't be reached. */
  local?: {
    now(): LocalModelPresence | undefined;
    /** With no way to the model's provider now: whether the local model answers this message or it waits (`local-model/offline.ts`). */
    withoutInternet(model: string, o: { session: string; asks: boolean }): Promise<"local" | "wait" | undefined>;
    /** The last messages of the session, for the prompt of a runtime of the local model that starts. */
    earlier(sessionId: string): string | undefined;
    /** The whole conversation as MOSS keeps it, for the session's own model when it first answers one the local model began. */
    kept?(sessionId: string): string | undefined;
    meanwhile(sessionId: string): Meanwhile;
  };
  /** The delegating bot's pause switch (lane D's gate), the one the manager holds ACP agents with. */
  pause?: AgentPauseGate;
  /** The session's in-process bridge, given by the manager for an in-process backend. */
  wire?: (sessionId: string) => AgentWire;
  /** The blocking question bridge (bots/questions.ts's `canUseTool`, whose broker `session.answer` resolves): the session's
   *  `AskUserQuestion` is asked of the person through it, as a card in the session that waits for their answer, and the answer
   *  goes back to the model. Without it the tool isn't offered. Read at each question: undefined while the bridge isn't up yet
   *  (the bots start after the agents), and the question is then refused with a plain reason, never asked as a permission. */
  questions?: (sessionId: string, inner: CanUseTool) => CanUseTool | undefined;
  /** "Many agents" (many-agents.ts): how many work at the same time, and how full the plan a model runs on is (undefined: none is read). */
  many?: { atOnce(): number; planPercent(model: string): Promise<number | undefined> };
  selections?: UserSelections;
  /** Test seam. */
  query?: typeof sdkQuery;
  /** Whether the embedded runtime's sandbox can run here (`inProcessSandboxReady`); on Windows, whether MOSS's fence is
   *  set up (the daemon's); a test seam. */
  sandboxReady?: () => boolean;
  /** Whether this environment's level has no sandbox (`fence/open-level.ts`): then this agent is available here with none set up. A session whose own level needs
   *  one still doesn't start without it (`sandboxMissing`). */
  openHere?: () => boolean;
  /** Lane WS8, Windows: MOSS's fenced Bash and PowerShell for a session (`agentShellTools`), served under their plain
   *  names in place of the runtime's own, which has no Windows sandbox. Given, the runtime's `Bash` and `PowerShell` are
   *  left out of the session's tools. */
  windowsShell?: (o: { sessionId: string; root: string; sandbox: () => NonNullable<Options["sandbox"]>; served: boolean; bot?: string; /** No sandbox at the session's level (`fence/open-level.ts`). */ open?: boolean }) => readonly CoreToolDef[];
  /** Lane WS: a Windows background command of the session is the core's, not the runtime's, so the runtime's `TaskStop` and
   *  `TaskOutput` don't know its id: this answers the call (the host's own PreToolUse hook answers it, agent SDK 0.0.87)
   *  when the id is one of THIS session's commands, and is null for anything else, which goes on to the runtime
   *  untouched (`answerWindowsTask`). */
  windowsTask?: (session: string, tool: string, input: unknown) => Promise<{ text: string; isError: boolean } | null>;
  log?(line: string): void;
  /** A bot's child: its command sandbox by the bot's own builder and its run-later check (agents/bot-child.ts).
   *  Required for a spec that names a bot: without it the child doesn't start. */
  botChild?: BotChildSandbox;
  /** The folders a session's own commands may keep Unix sockets in (its scratch folder); given none, the runtime keeps its blanket refusal of Unix sockets. */
  socketRoots?: (session: { shellSession: string; bot?: string }) => readonly string[];
  /** The session's background tasks that will wake it, as the runtime's task frames say (§9.5 "Waiting"): the session
   *  host's graph. */
  tasks?: SessionTaskReporter;
  /** A session recorded as attached to a computer gets the door and its tools (`routing.ts`); every other session is what
   *  it was. Never for the one-off served query. */
  routing?: AgentRoutingFactory;
  /** `send_file` for a chat, which gets no routing (`agents/chat.ts`). */
  chatFiles?(s: { sessionId: string; folder: string }): CoreToolDef | undefined;
}

/** Where a session's background tasks are told (the session host: `taskStarted`, `taskEnded`, `tasksGone`). */
export interface SessionTaskReporter {
  started(session: string, task: string, info?: TaskInfo): void;
  ended(session: string, task: string, failed?: boolean, killed?: boolean): void;
  /** The file the runtime keeps a command's output in. */
  output?(session: string, task: string, file: string): void;
  used?(session: string, task: string, tokens: number): void;
  /** The session's conversation was compacted. */
  compacted?(session: string, preTokens?: number): void;
  /** The provider didn't answer the session's own request, or refused it for now: it is asked again after a while. */
  retrying?(session: string, retry: ProviderRetry): void;
  /** The runtime's own word to the person. */
  warned?(session: string, text: string): void;
  /** The agent's runtime ended: none of its tasks will wake the session. */
  gone(session: string): void;
  /** For the running turn: what was stopped since its agent last heard (`TurnControl.takeStopped`). */
  takeCut?(session: string): string | undefined;
}


/** The ACP agent on one end of an in-memory pipe, as the process `AcpAgentSession` drives: lines cross on a microtask,
 *  so neither side re-enters the other. It has no pid: there is no process to bind a bridge token to. */
function inMemoryAgent(serve: (write: (line: string) => void) => AcpAgentServer, heard?: (line: string) => void): AgentProcess {
  const encoder = new TextEncoder();
  let onData: ((chunk: Uint8Array) => void) | undefined;
  const early: Uint8Array[] = [];
  let ended!: () => void;
  const exited = new Promise<void>((r) => (ended = r));
  const server = serve((line) => {
    const bytes = encoder.encode(line);
    queueMicrotask(() => (onData ? onData(bytes) : early.push(bytes)));
  });
  void server.ended.then(() => ended());
  return {
    pid: 0,
    exited,
    write: (line) => queueMicrotask(() => {
      heard?.(line);
      server.feed(line);
    }),
    onData: (fn) => {
      onData = fn;
      for (const b of early.splice(0)) fn(b);
    },
    stop: async () => {
      await server.close();
      ended();
    },
  };
}

/** How long a session that is ended lets the runtime finish by itself (its record written, its commands stopped). */
const ENDS_WITHIN_MS = 1_500;

const PAUSED = "Stopped: the user paused bots and their agents.";

/** What a session with no pause gate gets: held, never open (lane A's `CLOSED_GATE`). */
const CLOSED_GATE: AgentPauseGate = { mayAct: () => false };

/** How often a paused session whose runtime can't stop a task says so. */
const NO_STOP_LOG_MS = 60_000;

export { fileToolRefusal } from "../file-tool-fence";

/** The command sandbox of the person's coding session, for its Bash (below) and for what else runs for it (`AgentManager.execSandboxOf`:
 *  a terminal tab its agent opened): drawn here alone, so the two are the same. An empty allow list is the runtime's "anywhere": the root then. */
export function codeSessionSandbox(fence: { allowWrite: readonly string[]; denyWrite: readonly string[]; denyRead: readonly string[] }, root: string, memory?: string): NonNullable<Options["sandbox"]> {
  const drawn = botSandbox({ filesystem: { allowWrite: fence.allowWrite.length > 0 ? [...fence.allowWrite] : [root], denyWrite: [...fence.denyWrite], denyRead: [...fence.denyRead] } });
  return memory === undefined ? drawn : withMemoryOpen(drawn, memory);
}

/** Why a shell call asking to run outside the sandbox may not run, or undefined: the coding agent's commands always
 *  run in the sandbox (`BOT_SANDBOX`: `allowUnsandboxedCommands: false`), so a flagged call of either shell tool is
 *  refused, whatever value the flag carries — never passed through unflagged. The flag on any other tool but a
 *  plugin's or MCP server's (`mcp__…`: the field means nothing there) is refused too. The PreToolUse hook answers it,
 *  ahead of every allow rule, the permission stage and the approval check, so there is no card. */
export function outsideSandboxRefusal(input: { tool_name?: unknown; tool_input?: unknown }): string | undefined {
  const name = typeof input.tool_name === "string" ? input.tool_name : "";
  if (misplacedSandboxFlag(name, input.tool_input ?? {})) return `${name} was refused: ${MISPLACED_SANDBOX_FLAG_REFUSAL}.`;
  const flag = outsideSandboxFlagOf(name, input.tool_input ?? {});
  if (flag === "off") return undefined;
  if (flag === "escape") return `${name} was refused: the coding agent's commands always run in the sandbox; a command can't run outside it here. Run the command in the sandbox instead.`;
  return `${name} was refused: \`dangerouslyDisableSandbox\` must be either left out (to stay in the sandbox) or exactly true.`;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
const PAUSE_POLL_MS = 1_000;

/** The runtime's tools that run or change something by themselves (a read, a search and the session's own lists do not). */
const acts = (tool: unknown): boolean => typeof tool === "string" && ["execute", "edit"].includes(inProcessToolKind(tool, undefined));

/** Waits while the gate says no; false when the call should not go on (the turn was cancelled or the agent stopped). */
async function holdWhilePaused(gate: AgentPauseGate | undefined, signal: AbortSignal): Promise<boolean> {
  // A stop can arrive while a tool waits for the pre-turn snapshot.
  if (signal.aborted) return false;
  if (gate === undefined || gate.mayAct()) return true;
  await new Promise<void>((resolve) => {
    let off: (() => void) | undefined;
    const done = () => {
      clearInterval(timer);
      off?.();
      signal.removeEventListener("abort", done);
      resolve();
    };
    const check = () => {
      if (gate.mayAct()) done();
    };
    signal.addEventListener("abort", done, { once: true });
    off = gate.watch?.(check);
    const timer = setInterval(check, PAUSE_POLL_MS);
    check();
  });
  return !signal.aborted && gate.mayAct();
}

export class MossCodeBackend implements AgentBackend {
  readonly id = MOSS_CODE_ID;
  readonly pluginId = "moss/agent-moss-code";
  readonly name = "MOSS's coding agent";
  readonly quirks = MOSS_CODE_QUIRKS;
  readonly compacts = true as const;
  readonly compactsAt = DEFAULT_COMPACTION_THRESHOLD;
  /** Ordinary helpers remain available where Windows can't launch the workflow worker. */
  manyAgents(model: string | undefined): { atOnce: number; helpers?: true } | undefined {
    const many = this.#deps.many;
    return many === undefined || isLocalModel(model ?? this.#deps.defaultModel()) ? undefined : { atOnce: many.atOnce(), ...(scriptWorkerAvailable() ? {} : { helpers: true as const }) };
  }
  defaultModel(): string { return this.#deps.defaultModel(); }
  /** Tells the manager to hand this backend the session's in-process bridge (`inProcessBridge`). */
  readonly inProcess = true;
  /** It draws a bot's child by the bot's own builder (`botChild`), so the manager may let the child's commands run
   *  without a card while the bot holds the root. */
  readonly drawsBotChildSandbox = true;
  readonly #deps: MossCodeDeps;
  readonly #helpers: HelperLimit;
  readonly #selections: UserSelections;

  constructor(deps: MossCodeDeps) {
    this.#helpers = new HelperLimit(deps.helperLimit);
    // The person's read rules need the MOSS home (the search filter's own never-read places): never an empty one.
    if (deps.readRules !== undefined && (deps.home === undefined || deps.home === "")) throw new Error("MossCodeBackend: readRules needs the MOSS home (`home`)");
    this.#deps = deps;
    this.#selections = deps.selections ?? new UserSelections();
  }

  async #sandboxReady(): Promise<boolean> { return (this.#deps.sandboxReady ?? inProcessSandboxReady)(); }

  async detect(): Promise<AgentDetection> {
    // Part of the daemon, at the SDK's version; its sandbox is the embedded runtime's, which every in-process session
    // runs in, and which only macOS has for now.
    if (this.#deps.openHere?.() !== true && !(await this.#sandboxReady())) return notAvailableHere(MOSS_CODE_ID, SDK_VERSION);
    return { installed: true, version: SDK_VERSION, identityOk: true, versionOk: true, sandboxed: true };
  }

  async start({ opening, ...spec }: AcpStartSpec): Promise<AcpAgentSession> {
    const readRules = this.#deps.readRules;
    const own = this.#deps.local;
    // The person's model for this session (none: the default), and what answers now: that model, or the one MOSS runs
    // itself, which has a short prompt and few tools and so is another runtime with a conversation of its own.
    let model = spec.model;
    /** Where the session's model goes when it has ended: read at each turn, as its day can come while the session runs. */
    const moved = () => this.#moved(model, spec.effort);
    const goesTo = (picked: string): string => this.#moved(picked, undefined)?.model ?? picked;
    // The signature before the start: rules that change between the two make one restart too many, never one too few.
    // The instruction files' text too: one the person or the agent changed counts from the next message.
    let level = spec.level;
    /** Whether the runtime that is on was started with no sandbox. */
    let openThen = spec.chat === undefined && opensAt(level);
    /** The spec with the level as it is now: whether there is a sandbox goes by it (`fence/open-level.ts`). */
    const nowSpec = (): AcpStartSpec => ({ ...spec, ...(level === undefined ? {} : { level }), levelNow: () => level } as AcpStartSpec);
    const home = this.#deps.home;
    if (home && !spec.bot && !spec.chat) await finishCutRulesFirst(cutSaveNotes(home), spec.root);
    const currentSignature = async () => {
      const prior = home && !spec.bot && !spec.chat ? pendingProjectRules(home, spec.root) : undefined;
      return JSON.stringify([opensAt(level), readRules?.()?.signature, this.#deps.execTool?.(spec.bot) === true, moved()?.model, prior?.restrictions, await this.#instructionFiles(spec)]);
    };
    let signature = await currentSignature();
    const isLocal = () => own !== undefined && isLocalModel(model ?? this.#deps.defaultModel());
    let on: "own" | "local" = isLocal() ? "local" : "own";
    /** The transcript of the person's own model, which its next runtime resumes. */
    let ownId = spec.reattach?.agentSessionId;
    let full = false;
    /** The session's own model has just begun one that the local model answered until now. */
    let begun = false;
    /** The default was refused and another may be by now: the next turn starts on what the default is then. */
    let refused = false;
    /** The person's stop while a turn isn't at the runtime yet (its files read, the runtime started again): the turn ends there. */
    let stopped = false;
    const { instructions: _first, reattach: _again, model: _model, effort: _effort, ...plain } = spec;
    const startLocal = () => this.#startOnce({ ...plain, ...(level === undefined ? {} : { level }), levelNow: () => level, model: own!.now()?.model ?? LOCAL_PROVIDER_ID } as AcpStartSpec);
    // Only the manager's initial resume is eligible, never a switch or restart inside prompt().
    let current = on === "local" ? await startLocal() : await this.#startOnce(nowSpec(), opening);
    const reportedId = ownId ?? current.agentSessionId;
    if (on === "own") ownId = current.agentSessionId;
    // What the host did to the session since it started (the level, the read-only switch, an option), kept so a restart
    // gives the new runtime the same.
    const applied = new Map<string, () => Promise<void>>();
    let permission: Parameters<AcpAgentSession["onPermission"]>[0] | undefined;
    const listeners = new Set<Parameters<AcpAgentSession["onEvent"]>[0]>();
    const off = new Map<Parameters<AcpAgentSession["onEvent"]>[0], () => void>();
    const attach = (to: AcpAgentSession) => {
      if (permission !== undefined) to.onPermission(permission);
      for (const fn of listeners) off.set(fn, to.onEvent(fn));
    };
    const restart = async (to: "own" | "local", why: string): Promise<void> => {
      const id = current.agentSessionId;
      await current.stop();
      // Its tasks went with it: said before the new runtime gets anything (the old one's own word of it may come later).
      this.#deps.tasks?.gone(spec.sessionId);
      // Resuming: the transcript is the runtime's own; the system prompt, with the instructions, is given again.
      const next = to === "local" ? await startLocal()
        : ownId !== undefined ? await this.#startOnce({ ...nowSpec(), ...(model === undefined ? {} : { model }), reattach: { agentSessionId: ownId } })
          : await this.#startOnce({ ...nowSpec(), ...(model === undefined ? {} : { model }) });
      current = next;
      openThen = spec.chat === undefined && opensAt(level);
      on = to;
      full = false;
      if (to === "own") {
        begun ||= ownId === undefined;
        ownId = next.agentSessionId;
      }
      attach(next);
      for (const [key, redo] of applied) {
        // A model, an effort or an option is the person's own model's: the local one takes none.
        if (to === "local" && (key.startsWith("config:") || key.startsWith("option:"))) continue;
        await redo().catch(() => { /* a switch the new runtime refuses is the host's to see next time */ });
      }
      this.#deps.log?.(`moss-code ${id}: started again ${why}`);
    };
    // In the order they were last set: an older "not read-only" given again after "it plans" would take it out of its plan mode.
    const remember = (key: string, redo: () => Promise<void>) => { applied.delete(key); applied.set(key, redo); };
    const prompt = async (input: Parameters<AcpAgentSession["prompt"]>[0] & { byUser?: boolean }): ReturnType<AcpAgentSession["prompt"]> => {
      stopped = false;
      const now = await currentSignature();
      const state = current.state();
      // Only between turns: a turn that is running is the session's own to refuse (a conflict), and goes on.
      const idle = state !== "prompting" && state !== "cancelling" && state !== "stopped";
      // Lowered since to a level that needs the sandbox, with none here: said, and nothing is started again, so the session goes on once either is put right.
      const missing = idle && openThen ? sandboxMissing(MOSS_CODE_ID, { open: opensAt(level), ready: opensAt(level) || await this.#sandboxReady() }) : undefined;
      if (missing !== undefined) return { stopReason: "error", text: missing, said: missing };
      const unavailable = this.#deps.ended && !moved()
        ? endedRefusalText(this.#deps.ended.catalog(), model ?? this.#deps.defaultModel(), undefined, "session") : undefined;
      if (idle && unavailable) return { stopReason: "error", text: unavailable, said: unavailable };
      let away = false;
      if (idle && own !== undefined && !isLocal()) {
        const without = await own.withoutInternet(model ?? this.#deps.defaultModel(), { session: spec.sessionId, asks: input.byUser === true });
        if (without === "wait") {
          for (const fn of listeners) fn({ type: "notice", warning: WAITING_NOTE, text: WAITING_TEXT });
          return { stopReason: "cancelled", text: "", held: true };
        }
        away = without === "local";
      }
      const to = own !== undefined && (away || isLocal()) ? "local" : "own";
      if (idle && (to !== on || (to === "local" && full))) await restart(to, to === "own" ? "on its own model" : full ? "on the local model, its small context being full" : "on the local model");
      else if (idle && refused && on === "own") await restart("own", "on the default model as it is now");
      else if (idle && now !== signature) await restart(on, "for changed read rules, level, tool type or instruction files");
      if (idle) signature = now;
      refused = false;
      // What the runtime started again for this very message stopped goes with it (never with a command of the agent's own, "/…").
      const stoppedNow = input.late === true || input.text.trimStart().startsWith("/") ? undefined : this.#deps.tasks?.takeCut?.(spec.sessionId);
      const asked = stoppedNow === undefined ? input : { ...input, text: `${stoppedNow}\n\n${input.text}` };
      /** A turn on its own model, with a refusal for want of data retention said in plain words, or offered another model when it only runs on the default. */
      const onOwn = async (turn: Parameters<AcpAgentSession["prompt"]>[0]): ReturnType<AcpAgentSession["prompt"]> => {
        if (stopped) return { stopReason: "cancelled", text: "" };
        const ended = this.#deps.ended, to = moved();
        if (ended !== undefined && to !== undefined) {
          const text = movedText(ended.catalog(), to.from, to.model);
          // A session set to it is set to the other from now on; one on the default follows the default.
          if (!alreadySaid(ended.history(spec.sessionId), text)) for (const fn of listeners) fn({ type: "notice", warning: MODEL_ENDED_NOTE, text, ...(model === undefined ? {} : { moved: { model: to.model, ...(to.effort === undefined ? {} : { effort: to.effort }) } }) });
        }
        const wait = this.#deps.allowance, asks = to?.model ?? model ?? this.#deps.defaultModel(), free = wait?.applies(asks) === true;
        /** The provider's free allowance is used up: the message waits, and the conversation says so once. */
        const waits = (worked: boolean): Awaited<ReturnType<AcpAgentSession["prompt"]>> => {
          const text = wait!.hold(spec.sessionId, () => model ?? this.#deps.defaultModel(), worked);
          if (text !== undefined) for (const fn of listeners) fn({ type: "notice", warning: ALLOWANCE_NOTE, text });
          return { stopReason: "cancelled", text: "", held: true };
        };
        if (free && wait!.usedUp(asks)) return waits(false);
        const led = ledBy(turn, wait?.goesOn(spec.sessionId));
        let worked = led !== turn;
        const heard = free ? current.onEvent((e) => { if (e.type === "text" || e.type === "tool_call") worked = true; }) : undefined;
        const end = await current.prompt(led).finally(() => heard?.());
        if (free && end.stopReason === "error" && wait!.heard(asks, end.error ?? end.text)) return waits(worked);
        if (ended !== undefined && end.stopReason === "error" && isModelRefusal(end.text)) {
          const asked = to?.model ?? model ?? this.#deps.defaultModel();
          const why = endedRefusalText(ended.catalog(), asked, to?.from ?? saidEnded(ended, spec.sessionId, asked), "session");
          if (why !== undefined) {
            const { failureDetail: _detail, ...rest } = end;
            return { ...rest, text: why, said: why, failureCode: "model_not_found" };
          }
        }
        if (end.stopReason !== "error" || !isDataRetentionRefusal(end.text)) return end;
        if (model !== undefined || this.#deps.retention?.waits({ session: spec.sessionId, model: () => model ?? this.#deps.defaultModel(), asks: input.byUser === true }) !== true) return { ...end, text: isDataSharingRefusal(end.text) ? DATA_SHARING_TEXT : DATA_RETENTION_TEXT, said: failureWords("data_retention", end.text) };
        refused = true;
        return { stopReason: "cancelled", text: "", held: true };
      };
      if (own === undefined) return onOwn(asked);
      const kept = own.meanwhile(spec.sessionId);
      if (on === "own") {
        const whole = begun ? own.kept?.(spec.sessionId) : undefined;
        const end = await onOwn({ ...asked, text: whole === undefined ? caughtUp(kept.list(), asked.text) : `${whole}\n\n${asked.text}` });
        // Until it has answered, the saved session is the local model's, which holds more.
        if (begun && end.stopReason === "end_turn") {
          begun = false;
          spec.goesOnWith?.(ownId!);
        }
        if (end.stopReason === "end_turn") kept.clear();
        return end;
      }
      if (away) for (const fn of listeners) fn({ type: "notice", warning: LOCAL_MODEL_NOTE, text: localModelNoteText(own.now()!.name) });
      const end = await current.prompt(asked);
      full = (end.contextTokens ?? 0) > RENEW_AT_TOKENS || (end.stopReason === "error" && chatTooLong(end.error ?? end.text));
      // Only what was asked of the session's own model is told to it later: what was written to the local model itself stays here.
      if (away && end.stopReason === "end_turn") kept.add({ asked: input.text, answered: end.text });
      return end;
    };
    const setLevel = (to: Level): void => { level = to; };
    return new Proxy(current, {
      get(_target, prop) {
        if (prop === "prompt") return prompt;
        if (prop === "cancel") return () => { stopped = true; return current.cancel(); };
        // The one id the session is known by, whichever runtime answers now.
        if (prop === "agentSessionId") return ownId ?? reportedId;
        if (prop === "onPermission") return (fn: Parameters<AcpAgentSession["onPermission"]>[0]) => { permission = fn; current.onPermission(fn); };
        if (prop === "onEvent") {
          return (fn: Parameters<AcpAgentSession["onEvent"]>[0]) => {
            listeners.add(fn);
            off.set(fn, current.onEvent(fn));
            return () => { listeners.delete(fn); off.get(fn)?.(); off.delete(fn); };
          };
        }
        if (prop === "setLevel") return (level: Parameters<AcpAgentSession["setLevel"]>[0]) => { setLevel(level); remember("level", () => current.setLevel(level)); return current.setLevel(level); };
        if (prop === "setReadOnly") return (on: boolean) => { remember("readOnly", () => current.setReadOnly(on)); return current.setReadOnly(on); };
        if (prop === "setPlanning") return (on: boolean) => { remember("planning", () => current.setPlanning(on)); return current.setPlanning(on); };
        if (prop === "setOption") return (id: string, value: string) => { remember(`option:${id}`, () => current.setOption(id, value)); return current.setOption(id, value); };
        if (prop === "setConfig") {
          return async (option: "model" | "effort", value: string): Promise<void> => {
            if (option === "model") model = value;
            // To or from the local model, or an effort while it answers: the next turn starts the runtime that takes it.
            if (own !== undefined && (on === "local" || isLocal())) {
              if (option === "effort" || !isLocalModel(value)) remember(`config:${option}`, () => current.setConfig(option, value));
              return;
            }
            const takes = option === "model" ? goesTo(value) : value;
            remember(`config:${option}`, () => current.setConfig(option, takes));
            return current.setConfig(option, takes);
          };
        }
        const v = Reflect.get(current, prop, current) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(current) : v;
      },
    });
  }

  /** The text of the instruction files (`instruction-files.ts`). A bot's agent gets the project's, not the person's own, and none in its
   *  bot's own work folder, which is no project. */
  async #instructionFiles(spec: Pick<AcpStartSpec, "root" | "fence" | "chat"> & { bot?: string }): Promise<string | undefined> {
    const home = this.#deps.home;
    if (home === undefined || spec.fence.ownScratch !== undefined || pendingProjectRules(home, spec.root)?.slow) return undefined;
    await projectRootsOffLoop(spec.root);
    const rules = this.#deps.readRules?.() as PersonReadRules | undefined;
    return instructionFilesText({ ...(spec.bot === undefined ? { home } : {}), root: spec.root, refused: (path) => {
      const input = { file_path: path };
      return fileToolRefusal({ tool_name: "Read", tool_input: input }, spec.fence, spec.root) !== undefined
        || (spec.chat !== undefined && chatFileRefusal({ tool_name: "Read", tool_input: input }, [spec.chat.folder], spec.root) !== undefined)
        || (rules?.held !== undefined && personReadFileRefusal("Read", input, rules, { cwd: spec.root, userHome: homedir() }) !== undefined);
    } });
  }

  /** Where a session's model (none: the default) goes when it has ended. */
  #moved(model: string | undefined, effort: string | undefined): ReturnType<typeof movedOn> {
    const catalog = this.#deps.ended?.catalog();
    return catalog === undefined ? undefined : movedOn(catalog, model ?? this.#deps.defaultModel(), effort ?? (model === undefined ? this.#deps.defaultEffort?.() : undefined));
  }

  async #startOnce(asked: AcpStartSpec, opening?: AcpStartSpec["opening"]): Promise<AcpAgentSession> {
    const deps = this.#deps;
    const to = this.#moved(asked.model, asked.effort);
    const { effort: _was, ...others } = asked;
    const spec: AcpStartSpec = to === undefined ? asked : { ...others, model: to.model, ...(to.effort === undefined ? {} : { effort: to.effort }) };
    const open = spec.chat === undefined && opensAt(spec.level);
    const missing = sandboxMissing(MOSS_CODE_ID, { open, ready: open || await this.#sandboxReady(), always: spec.chat !== undefined });
    if (missing !== undefined) throw new ContractError("not_installed", missing);
    const bridge = spec.inProcessBridge;
    if (!bridge) throw new ContractError("refused", "MOSS's coding agent needs its in-process bridge");
    // The session's own pause (the manager's, with another computer's forwarded switch for an agent run for it). With
    // no gate at all it fails closed, as lane A's backend does (`CLOSED_GATE`): the core always hands one.
    // Its context, as a bot's turn reports it: the runtime's own count of the last request's whole prompt, told to MOSS's
    // ACP client as ACP's `usage_update` (`used`) before the turn's end, as any agent that reports it does.
    const usage = contextUpdates();
    const tasks = deps.tasks;
    // ACP forwards the calls and their results, but drops parent_tool_use_id.
    // Read it before conversion, then join by the same toolCallId, never by order.
    const scripts = new ScriptCalls();
    // Nor does it carry what an edit did: the files are read here, just before and just after.
    const edits = new EditWatch(spec.root);
    let activeSession: AcpAgentSession | undefined;
    /** The agents it sent into the background, by their task: the call that sent each. */
    const away = new Map<string, string>();
    const midTurn = new MidTurn(deps.log);
    const firstTurn = new FirstTurn((line) => deps.log?.(`${spec.sessionId}: ${line}`));
    const worked = () => { if (opening) opening.unsafeToRepeat = true; };
    const begunAnew = () => {
      // The record may have disappeared while the first worker was closing. Never substitute an empty session.
      if (opening?.replacing) throw new ContractError("failed", NOT_OPENED_AGAIN, { method: "session/resume" });
      worked();
      spec.begunAnew?.();
    };
    const { query, options, abort, bridgeCalls, asking, routing } = await this.#agentParts({ ...spec, begunAnew, shellSession: spec.sessionId, session: () => activeSession, worked, ownTurn: (words, signal) => {
      worked();
      firstTurn.once("its turn began");
      return midTurn.ownTurn(words, signal);
    } }, bridge, spec.pause ?? deps.pause ?? CLOSED_GATE, usage.report, {
      started: (task, info) => {
        // (One of many agents is known by its task: its steps name that as what they belong to.)
        const by = info?.of === undefined ? info?.call : task;
        if (by !== undefined) { away.set(task, by); activeSession?.agentAway(by, true); }
        tasks?.started(spec.sessionId, task, info);
      },
      ended: (task, failed, killed) => {
        const call = away.get(task);
        if (call !== undefined) { away.delete(task); activeSession?.agentAway(call, false); }
        tasks?.ended(spec.sessionId, task, failed, killed);
      },
      output: (task, file) => tasks?.output?.(spec.sessionId, task, file),
      used: (task, tokens) => tasks?.used?.(spec.sessionId, task, tokens),
      compacted: (preTokens) => tasks?.compacted?.(spec.sessionId, preTokens),
      retrying: (retry) => tasks?.retrying?.(spec.sessionId, retry),
      warned: (text) => tasks?.warned?.(spec.sessionId, text),
      gone: () => tasks?.gone(spec.sessionId),
    }, scripts, edits, usage.spent, usage.cost);
    const files = await this.#instructionFiles(spec);
    const wire = deps.wire?.(spec.sessionId) ?? {};
    // ACP carries the message but drops the provider code. Keep only the known
    // local failure sentence until this prompt settles.
    let localFailure: string | undefined;
    const agent = inMemoryAgent((write) => serveAcpAgent({
      query: (args) => {
        firstTurn.once("the runtime asked for");
        return midTurn.watch(query({ ...args, prompt: firstTurn.prompts(midTurn.prompts(args.prompt) as AsyncIterable<unknown>) } as typeof args), (m) => {
          const frame = m as { type?: string; subtype?: string };
          if (opening && !(frame?.type === "system" && frame.subtype === "init")) worked();
          if (frame?.type === "result") {
            const result = m as { provider_error_code?: string; parent_tool_use_id?: string };
            if (!result.parent_tool_use_id) localFailure = loadFailure(result.provider_error_code);
          }
          firstTurn.frame(m);
        });
      },
      options: options as unknown as Record<string, unknown>,
      agentInfo: { name: MOSS_CODE_ID, title: "MOSS's coding agent", version: SDK_VERSION },
      write: usage.writer(write),
      newId: () => randomUUID(),
      ...(deps.log ? { log: deps.log } : {}),
    }), usage.heard);
    // At its end the runtime waits for the agents it sent off, for minutes: a session that is ended has nobody waiting for them.
    const proc: AgentProcess = { ...agent, stop: async () => {
      midTurn.end();
      if (opening) {
        // No prompt to finish. Abort the worker immediately and drain the ACP server before another open.
        abort.abort();
        return agent.stop();
      }
      const cut = setTimeout(() => abort.abort(), ENDS_WITHIN_MS);
      try { await agent.stop(); } finally { clearTimeout(cut); }
    } };
    void proc.exited.then(() => abort.abort());
    const readOnly = spec.readOnly === true;
    const session = await AcpAgentSession.open({
      ...(opening ? { opening } : {}),
      quirks: this.quirks,
      clock: deps.clock,
      process: proc,
      cwd: spec.root,
      // No stdio bridge on the wire: the agent's query serves the in-process one under the session's bridge name.
      mcpServers: [],
      scripts,
      editsOf: (id, call) => edits.take(id, call),
      linesOf: (id) => edits.takeLines(id),
      // The bridge's essentials, and for an attached session how its computers work (and where it starts, when that isn't where it was).
      ...((instructions) => (instructions === "" || isLocalModel(spec.model ?? deps.defaultModel()) ? {} : { instructions }))([spec.instructions, routing?.instructions, ((many) => (many === undefined ? undefined : manyWords(many.atOnce, many.helpers === true)))(this.#manyOf(spec, spec.model)), files].filter((x): x is string => x !== undefined && x !== "").join("\n\n")),
      ...(spec.reattach === undefined ? {} : { reattach: spec.reattach }),
      // The local model is in the runtime's options already, and it is switched to and from by a new runtime only.
      ...(spec.model === undefined || isLocalModel(spec.model) ? {} : { model: spec.model }),
      ...(spec.effort === undefined || isLocalModel(spec.model ?? deps.defaultModel()) ? {} : { effort: spec.effort }),
      ...(wire.tap ? { tap: wire.tap } : {}),
      selections: { keeper: this.#selections, backend: this.id },
      readOnlyMode: MOSS_CODE_READ_ONLY_MODE,
      ...(readOnly ? { readOnly: true } : {}),
      // A plugin's tool on the session's bridge, by the call the runtime is asking about (its real tool name). The record
      // is consumed on its first lookup, and answers only a request for the runtime tool it was made for: an MCP tool is
      // ACP kind `other`, titled by its name (then a path, pattern, address or query from its input), so a Bash, a Write or
      // another tool given the same tool call id never takes it.
      mcpCallOf: (id, asked) => {
        const call = bridgeCalls.get(id);
        if (call === undefined) return undefined;
        bridgeCalls.delete(id);
        if (asked.kind !== "other" || asked.title === undefined || (asked.title !== call.name && !asked.title.startsWith(`${call.name} `))) return undefined;
        return { server: bridge.name, tool: call.tool };
      },
    });
    // A question waiting on the person is the session waiting on them, as a permission card is (the stall watchdog's
    // `waitingOnUser`): never a stall. Its question goes to the bridge, not over ACP, so the client's own count misses it.
    opening = undefined;
    activeSession = session;
    const prompt = session.prompt.bind(session);
    session.prompt = async (...args) => {
      localFailure = undefined;
      const end = await prompt(...args);
      if (!localFailure || end.stopReason !== "error") return end;
      const { failureCode: _code, failureDetail: _detail, ...rest } = end;
      return { ...rest, text: localFailure, said: localFailure };
    };
    spec.began?.(session.agentSessionId);
    const own = session.waitingOnUser.bind(session);
    Object.defineProperty(session, "waitingOnUser", { value: () => own() || asking(), configurable: true });
    session.serveInProcess({ model: spec.model ?? deps.defaultModel(), onLate: (fn) => midTurn.onLate(fn), hasLate: () => midTurn.hasLate(), lateTasks: () => midTurn.lateTasks(), takeLate: () => midTurn.takeOwn(), canSteer: () => midTurn.can, steer: (text, images) => midTurn.steer(text, images), compact: (signal) => midTurn.compact(signal), contextUsage: async () => { const usage = await midTurn.contextUsage(); return usage === null ? null : fillOf(usage); } });
    return session;
  }

  /** The coding agent for an outside ACP client (`moss-core code-agent`, K-M3b): the same agent, options, fence and
   *  sandbox as `start`, served to the relay's lines in place of MOSS's own ACP client. It has no bridge (the user's
   *  own session has no bot to message) and no MCP server the client names. The relay feeds it the client's lines and
   *  gets its own back, one at a time and never re-entrantly. */
  async serve(spec: CodeAgentServeSpec, out: (line: string) => void): Promise<CodeAgentServed> {
    const deps = this.#deps;
    // The user's own session: the bots' pause doesn't hold it (an open gate, never none: with none a session fails closed).
    const usage = contextUpdates();
    const { query, options, abort } = await this.#agentParts({ ...spec, shellSession: `served-${randomUUID()}`, served: true }, undefined, { mayAct: () => true }, usage.report, undefined, undefined, undefined, undefined, usage.cost);
    const files = isLocalModel(spec.model ?? deps.defaultModel()) ? undefined : await this.#instructionFiles(spec);
    if (files !== undefined) options.systemPrompt = { type: "preset", preset: "claude_code", append: files };
    const server = serveAcpAgent({
      query,
      options: options as unknown as Record<string, unknown>,
      agentInfo: { name: MOSS_CODE_ID, title: "MOSS's coding agent", version: SDK_VERSION },
      write: usage.writer((line) => queueMicrotask(() => out(line.endsWith("\n") ? line.slice(0, -1) : line))),
      newId: () => randomUUID(),
      ...(deps.log ? { log: deps.log } : {}),
    });
    const ended = server.ended.then(() => abort.abort());
    return {
      // The server reads a stream: each line goes with its newline.
      feed: (line) => queueMicrotask(() => {
        usage.heard(line);
        server.feed(`${line}\n`);
      }),
      ended,
      close: async () => {
        await server.close();
        abort.abort();
      },
    };
  }

  /** The same for a session with it on, as far as the tools it is held to let it: none, and it isn't told of it either. */
  #manyOf(spec: Pick<AcpStartSpec, "manyAgents" | "held">, model: string | undefined): { atOnce: number; helpers?: true } | undefined {
    const many = spec.manyAgents === true && mayHave(spec.held, "Agent", true) ? this.manyAgents(model) : undefined;
    return many?.helpers === true || mayHave(spec.held, "Workflow", true) ? many : undefined;
  }

  /** What `start` and `serve` share: the session's query on the embedded runtime and its options (the coding tools,
   *  the fence's sandbox and deny rules, the pause and the fence's hooks), checked and filled. */
  async #agentParts(spec: Pick<AcpStartSpec, "root" | "model" | "effort" | "fence"> & Partial<Pick<AcpStartSpec, "begunAnew" | "readingPoint" | "cacheOf" | "folders" | "compactAt" | "bot" | "chat" | "memory" | "level" | "sessionRouting" | "background" | "manyAgents" | "personQuestions" | "coordinating" | "planAsked" | "held" | "helpers" | "bridgeFull" | "bridgeSchemas" | "bridge">> & { shellSession: string; served?: boolean; session?: () => AcpAgentSession | undefined; worked?: () => void; ownTurn?: (words: unknown, signal: AbortSignal) => Promise<"go" | "over"> }, bridge: AcpStartSpec["inProcessBridge"], gate: AgentPauseGate, onContext?: (tokens: number) => void, onTasks?: TaskFrames, scripts?: ScriptCalls, edits?: EditWatch, onSpent?: (tokens: number) => void, onCost?: (rows: TurnUsageEvent[]) => void): Promise<{ query: AcpQueryFn; options: Options; abort: AbortController; bridgeCalls: Map<string, BridgeCall>; asking: () => boolean; routing: AgentRouting | undefined }> {
    const deps = this.#deps;
    // The session's own question card (`questions`): a session MOSS runs, never the served query.
    const questions = spec.served === true ? undefined : deps.questions;
    // Its folder's project roots, off the loop, before anything here reads them (a trusted project's deny rules in its shell).
    await projectRootsOffLoop(spec.root);
    // How many of its questions wait on the person now: the stall watchdog doesn't count that wait (as a permission card's).
    let asked = 0;
    // The root is a folder that exists: the manager resolved it; one that went away isn't made again here.
    if (!isDirectory(spec.root)) throw new ContractError("not_found", `the agent's root folder ${spec.root} isn't there`);
    const named = spec.model ?? deps.defaultModel();
    // The model MOSS runs itself: whichever one this build carries.
    const small = isLocalModel(named);
    const here = small ? (deps.local?.now() ?? localModel()) : undefined;
    if (small && here === undefined) throw new ContractError("refused", localModelGone());
    const model = here?.model ?? named;
    // No model asked for and no default model (a fresh home before a provider is added): refused with the plain sentence.
    if (model === "") throw new ContractError("refused", noDefaultModelReason());
    const abort = new AbortController();
    // Never a bot's own memory (`ownMemory`): an agent's policy denies all of `<home>/bots`.
    const fence = agentPolicyOf(spec.fence);
    const pauseHook: HookCallbackMatcher[] = [{
        failClosed: true,
        timeout: 86_400,
        hooks: [async (_input, _id, { signal }) => {
          spec.worked?.();
          const point = spec.readingPoint?.();
          if (point) await point;
          return await holdWhilePaused(gate, AbortSignal.any([signal, abort.signal]))
            ? {}
            : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: PAUSED } };
        }],
    }];
    // A session on the user's default model starts at the default's effort (the family's, written with it).
    const effort = small ? undefined : spec.effort ?? (spec.model === undefined ? deps.defaultEffort?.() : undefined);
    const base = deps.baseOptions({ model, ...(effort === undefined ? {} : { effort }), cwd: spec.root });
    // The runtime's own TaskStop and SendMessage would reach the host's other sessions through host messaging, outside the
    // protocol's one reach rule; an agent reaches another session through the bridge's SendMessage alone (§9.5), which that
    // rule judges, so host messaging stays refused.
    if ((base as { hostMessaging?: unknown }).hostMessaging !== undefined) throw new ContractError("refused", "MOSS's coding agent wasn't started: its options carry host messaging");
    const { chat } = spec;
    /** A chat's own temp folder, once its session has an id: its commands' output lies there. */
    let chatTemp: string | undefined;
    // Each file tool's path as it really is: the deny rules match a path as written, so a link from the root into a
    // denied folder (the MOSS home) would pass them. A chat's may lead to its own places alone.
    // At a level that opens this environment the person's session is as their own terminal (`fence/open-level.ts`); a chat stays in its folder.
    const open = chat === undefined && opensAt(spec.level);
    const levelNow = (spec as { levelNow?: () => Level | undefined }).levelNow;
    const refusalOf = (call: { tool_name?: unknown; tool_input?: unknown }): string | undefined => (open ? undefined : fileToolRefusal(call, fence, spec.root, spec.memory))
      ?? (chat === undefined ? undefined : chatFileRefusal(call, [...chatRoots(chat), ...(chatTemp === undefined ? [] : [chatTemp])], spec.root));
    const fenceHook: HookCallbackMatcher[] = [{
      failClosed: true,
      hooks: [async (input) => {
        const call = input as { tool_name?: unknown; tool_input?: unknown };
        // Windows (lane WS9): the path in the disk's one spelling, so a Read and the Edit of one file are one key in the
        // runtime's read-before-edit check (`windowsFileToolInput`); judged in that very spelling, the one opened.
        const respelled = typeof call.tool_name === "string" ? windowsFileToolInput(call.tool_name, call.tool_input, spec.root) : undefined;
        // Both spellings judged: the one written and the one opened; either refused is refused.
        if (open && levelNow !== undefined && !opensAt(levelNow()) && acts(call.tool_name)) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: LEVEL_DROPPED } };
        const why = refusalOf(call) ?? (respelled === undefined ? undefined : refusalOf({ tool_name: call.tool_name, tool_input: respelled }));
        if (why !== undefined) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } };
        // With no sandbox, where the level judges risk: through the check, never by the runtime's own rule for what only reads.
        const asked = open && judgesAt(levelNow?.() ?? spec.level) ? judgedAsk(input, spec.shellSession, spec.root) : undefined;
        if (asked !== undefined) return asked;
        return respelled === undefined ? {} : { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: respelled } };
      }],
    }];
    // Every model turn holds at its start while paused (the runtime's own turns too); this event doesn't fail closed,
    // so the hold outlasts any timer (about 24.8 days), and a hold that ends without the resume blocks the turn.
    const turnHook: HookCallbackMatcher[] = [{
      timeout: Math.floor(2_147_483_647 / 1000),
      hooks: [async (input, _id, { signal }) => {
        const over = AbortSignal.any([signal, abort.signal]);
        if ((await spec.ownTurn?.((input as { prompt?: unknown }).prompt, over)) === "over") return { decision: "block" as const, reason: "The session has ended." };
        return (await holdWhilePaused(gate, over)) ? {} : { decision: "block" as const, reason: PAUSED };
      }],
    }];
    // The base's hooks stay, never allowing; the pause and the fence's check go first, and again last (hooks from
    // sources the runtime ranks higher run before these lists).
    // After a call (done or failed), the model's next request waits while the pause holds: the call itself is never cut
    // off, and its result reaches no model until the user resumes (lane A's `#afterCall`).
    const afterCall: HookCallbackMatcher[] = [{
      timeout: 86_400,
      hooks: [async (_input, _id, { signal }) => {
        await holdWhilePaused(gate, AbortSignal.any([signal, abort.signal]));
        return {};
      }],
    }];
    // Agents of its own, in a session a bot started as in the person's: held to the session's level, folders and sandbox, and to the runtime's own
    // limits (how many at once and how deep), never counted as the bot's. A lead sends its work to its members, and the small model has none.
    // Sending an agent off does nothing yet, so it is never asked about: each step of that agent is judged as the session's own are. It works in
    // the background unless the call says otherwise, so the person writes on meanwhile. A chat has no repository, so its agents work in its folder.
    const sendsAgents = spec.served !== true && spec.coordinating !== true && !small && mayHave(spec.held, "Agent", true);
    const places = this.#helpers.session(abort.signal);
    const agentHook: HookCallbackMatcher[] = !sendsAgents ? [] : [{
      matcher: "Agent",
      failClosed: true,
      hooks: [async (input, id) => {
        const why = places.reserve((input as { tool_use_id?: string }).tool_use_id ?? id ?? randomUUID());
        if (why) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } };
        const { isolation, ...rest } = (input as { tool_input?: Record<string, unknown> }).tool_input ?? {};
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", ...(chat === undefined || isolation === undefined ? {} : { updatedInput: rest }) } };
      }],
    }];
    // An agent it sent off starts no session and proposes none: that is the session's own to do. (Its other uses of the tool are its own.)
    if (bridge !== undefined) agentHook.push({ failClosed: true, hooks: [async (input) => {
      const call = input as { tool_name?: unknown; tool_input?: unknown; agent_id?: unknown };
      return typeof call.agent_id === "string" && call.agent_id !== "" && call.tool_name === `mcp__${bridge.name}__${SESSIONS.name}` && beginsSession(call.tool_input)
        ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: NOT_FOR_A_HELPER } } : {};
    }] });
    // Nor does it leave the card at the end of the session's turn.
    if (bridge !== undefined) agentHook.push({ matcher: `mcp__${bridge.name}__${WRAP_UP.name}`, failClosed: true, hooks: [async (input) => {
      const by = (input as { agent_id?: unknown }).agent_id;
      return typeof by === "string" && by !== "" ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: WRAP_UP_NOT_A_HELPERS } } : {};
    }] });
    // Many agents at once (many-agents.ts): the runtime's workflow, asked about before each of them starts. The person turned it on, so beginning one
    // isn't asked about; what its agents do is judged as the session's own acts are.
    const many = sendsAgents ? this.#manyOf(spec, named) : undefined;
    const workflows = many !== undefined && many.helpers !== true;
    if (workflows) agentHook.push({ matcher: "Workflow", failClosed: true, hooks: [async () => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } })] });
    const gateOfMany = !workflows ? undefined : new ManyAgents({
      planPercent: () => deps.many!.planPercent(named),
      ask: async (about, signal) => {
        const input = manyQuestion(about);
        const question = questions?.(spec.shellSession, async () => ({ behavior: "deny", message: "" }));
        if (question === undefined) return false;
        asked++;
        try {
          const said = await question(ASK_USER_QUESTION_TOOL, input as unknown as Record<string, unknown>, { signal: AbortSignal.any([signal, abort.signal]), toolUseID: `many_${randomUUID()}` } as Parameters<CanUseTool>[2]);
          return said?.behavior === "allow" && (said.updatedInput as { answers?: Record<string, unknown> } | undefined)?.answers?.[input.questions[0]!.question] === GO_ON;
        } finally { asked--; }
      },
    });
    // The coding agent's commands always run in the sandbox (`BOT_SANDBOX` above): a call asking to leave it is
    // refused by this hook, ahead of every allow rule and the approval check, so there is no card. Fail-closed, like
    // the pause hook: a hook that breaks must never wave the call through.
    const escapeHook: HookCallbackMatcher[] = [{
      failClosed: true,
      hooks: [async (input) => {
        const call = input as { tool_name?: unknown; tool_input?: unknown };
        // (An attached session's calls hear it from the router, with the environment to attach to.)
        const why = environmentFieldRefusal(String(call.tool_name), call.tool_input) ?? (open ? undefined : outsideSandboxRefusal(call));
        return why === undefined ? {} : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } };
      }],
    }];
    // A session recorded as attached to a computer: the door's hooks and tools (`routing.ts`); none otherwise, and none for the
    // served query.
    const sr = spec.served === true ? undefined : spec.sessionRouting;
    const routing: AgentRouting | undefined = sr === undefined ? undefined : deps.routing?.({
      sessionId: spec.shellSession, kind: sr.kind, ...(spec.bot === undefined ? {} : { bot: spec.bot }), computer: sr.computer,
      ...(sr.shellMode === undefined ? {} : { shellMode: sr.shellMode }), ...(sr.attachedComputer === undefined ? {} : { attachedComputer: sr.attachedComputer }),
      ...(spec.level === undefined ? {} : { level: spec.level }), gate, hold: (signal) => holdWhilePaused(gate, AbortSignal.any([signal, abort.signal])),
      ...(sr.attachedChanged === undefined ? {} : { attachedChanged: sr.attachedChanged }),
      ...(sr.attachedVisited === undefined ? {} : { attachedVisited: sr.attachedVisited }),
      ...(sr.visitedChanged === undefined ? {} : { visitedChanged: sr.visitedChanged }),
    });
    const ownCalls = [...pauseHook, ...(routing?.hooks.route ?? []), ...fenceHook, ...personReadHook(deps.readRules === undefined ? undefined : () => deps.readRules?.() as PersonReadRules | undefined, spec.root), ...escapeHook];
    // Windows: the core's background commands answer the runtime's task tools (only the first list: it runs once).
    const windowsTask = deps.windowsTask;
    const taskCalls: HookCallbackMatcher[] = windowsTask === undefined && !spec.background ? [] : [{
      matcher: "TaskStop|TaskOutput",
      hooks: [async (input) => {
        const call = input as { tool_name?: unknown; tool_input?: unknown };
        if (typeof call.tool_name !== "string") return {};
        const args = call.tool_input as { task_id?: unknown; id?: unknown } | undefined;
        const task = args?.task_id ?? args?.id;
        if (call.tool_name === "TaskStop" && typeof task === "string" && spec.background?.children.stop(task)) {
          return { hookSpecificOutput: { hookEventName: "PreToolUse", toolResult: { content: `Stopped ${task}.` } } };
        }
        if (!windowsTask) return {};
        let answer: { text: string; isError: boolean } | null = null;
        try { answer = await windowsTask(spec.shellSession, call.tool_name, call.tool_input); } catch { answer = null; }
        return answer === null ? {} : { hookSpecificOutput: { hookEventName: "PreToolUse", toolResult: { content: answer.text, ...(answer.isError ? { isError: true } : {}) } } };
      }],
    }];
    let earlier: string | undefined;
    try { earlier = small ? deps.local?.earlier(spec.shellSession) : undefined; } catch { /* a session that has no conversation yet */ }
    // The local model's context is small: a long result reaches it cut (`local-model/profile.ts`).
    const fitted: HookCallbackMatcher[] = small ? [{ timeout: 600, hooks: [async (input) => {
      const text = fittedResult((input as { tool_response?: unknown }).tool_response);
      return text === undefined ? {} : { hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: text } };
    }] }] : [];
    const hooks = mergedHooks(base.hooks, { PreToolUse: [...ownCalls, ...taskCalls, ...agentHook, ...(routing?.hooks.handOff ?? [])], UserPromptSubmit: turnHook, PostToolUse: [...personSearchHook(deps.readRules === undefined ? undefined : () => deps.readRules?.() as PersonReadRules | undefined, deps.home!, spec.root), ...fitted, ...afterCall], PostToolUseFailure: afterCall }, { last: { PreToolUse: [...ownCalls, ...(edits === undefined ? [] : [edits.before])], ...(edits === undefined ? {} : { PostToolUse: [edits.after] }) } });
    // Spelled as the runtime can check them (`runtimeDenyForms`): a rule's place is also a sandbox deny inside it.
    const denyOs = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
    // A rule can't have a hole: the home, which holds the session's memory folder, is then kept closed by the sandbox (the runtime's file
    // tools obey it too, `withMemoryOpen`) and by the fence's check above.
    const memory = small ? undefined : spec.memory;
    const ruled = (list: readonly string[]) => runtimeDenyForms(deniesAround(list, fence.ownScratch).filter((d) => memory === undefined || !holdsMemory(d, memory)), { os: denyOs });
    const prior = deps.home && !spec.bot && !spec.chat ? pendingProjectRules(deps.home, spec.root) : undefined;
    const known = (list: "ask" | "deny") => prior ? [...(prior.committed?.[list] ?? []), ...prior.restrictions[list]].map((rule) => anchorRule(rule, prior.root)) : [];
    const asks = known("ask");
    const denials = [...(base.permissions?.deny ?? []), ...known("deny"), ...(open ? [] : fileToolDenials(ruled(fence.denyRead), ruled(fence.denyWrite)))];
    // Windows (lane WS8): the core's fenced Bash and PowerShell in place of the runtime's (`windowsShell`), on the
    // session's sandbox as drawn below; served by an in-process server under their plain names.
    let sessionSandbox: NonNullable<Options["sandbox"]> | undefined;
    const shellTools = chat !== undefined ? undefined : deps.windowsShell?.({ sessionId: spec.shellSession, root: spec.root, sandbox: () => sessionSandbox!, ...(open ? { open: true } : {}), served: spec.served === true, ...(spec.bot === undefined ? {} : { bot: spec.bot }) });
    const sendFile = chat === undefined || small ? undefined : deps.chatFiles?.({ sessionId: spec.shellSession, folder: chat.folder });
    const deleteFile = chat === undefined || small ? undefined : chatDeleteTool(chat);
    const servedTools = [...(small ? smallShell(shellTools ?? []) : shellTools ?? []), ...(small ? [] : routing?.tools ?? []), ...(sendFile === undefined ? [] : [sendFile]), ...(deleteFile === undefined ? [] : [deleteFile])].filter((t) =>
      mayHave(spec.held, t.name, true) && (!spec.coordinating || ["Bash", "PowerShell", "exec_command", "write_stdin"].includes(t.name)));
    const nativeTools = (spec.coordinating ? MOSS_CODE_TOOLS.filter((t) => ["Bash", "PowerShell", "TaskOutput", "TaskStop"].includes(t)) : [...(chat !== undefined ? chatTools(denyOs) : MOSS_CODE_TOOLS), ...(sendsAgents ? ["Agent"] : []), ...(workflows ? ["Workflow"] : [])]).filter((t) => mayHave(spec.held, t, true));
    const shellServer = servedTools.length === 0 ? undefined : coreToolsServer(() => servedTools);
    // A session a bot started asks its bot; the person only once they have written into it (`personQuestions`).
    const asksPerson = questions !== undefined && spec.personQuestions !== "none" && mayHave(spec.held, ASK_USER_QUESTION_TOOL, true);
    // The runtime's capability switch and its explicit built-in list must both offer exec.
    const script = !small && chat === undefined && spec.held === undefined && spec.served !== true && deps.execTool?.(spec.bot) === true;
    const helpers = !sendsAgents || !spec.helpers?.length ? undefined : helpersOf(spec.helpers, {
      own: [...new Set([...nativeTools, ...servedTools.map((t) => t.name)])], ...(bridge === undefined ? {} : { server: bridge.name }),
      bridge: (spec.bridge?.tools ?? []).map((name) => ({ name, ...(spec.bridgeFull?.[name] === undefined ? {} : { full: spec.bridgeFull[name] }) })), ...(deps.log ? { log: deps.log } : {}),
    });
    const options: Options = {
      ...base,
      ...(helpers === undefined ? {} : { agents: helpers }),
      // An agent may be a copy of the session that knows the whole conversation (`subagent_type: "fork"`): always in the background, held as any other
      // agent, and never copied again. The person's own agent of that name stays what it is.
      ...(sendsAgents && chat === undefined && helpers?.["fork"] === undefined && runtimeAtLeast(runtimeVersionForGate(RUNTIME_VERSION), FORK_AGENTS_RUNTIME_MIN) ? { forkSubagent: true } : {}),
      ...(small || spec.cacheOf === undefined ? {} : { promptCacheSharedWith: spec.cacheOf }),
      ...runtimeGit(),
      ...(spec.folders?.length ? { additionalDirectories: [...spec.folders] } : {}),
      ...(spec.compactAt === undefined ? {} : { compactionThreshold: spec.compactAt }),
      ...(gateOfMany === undefined ? {} : { workflowAgents: { atOnce: many!.atOnce, onStart: async (agent: ManyAgentStart, { signal }: { signal: AbortSignal }): Promise<"start" | "stop"> => {
        if (await gateOfMany.may(agent, signal) === "stop" || signal.aborted || abort.signal.aborted) return "stop";
        return places.workflow(agent.taskId, agent.agentId, agent.label, signal);
      } } }),
      tools: small ? SMALL_TOOLS.filter((t) => nativeTools.includes(t)) : [...(shellTools === undefined ? nativeTools : nativeTools.filter((t) => t !== "Bash" && t !== "PowerShell")), ...(asksPerson ? [ASK_USER_QUESTION_TOOL] : []), ...(script ? ["exec"] : [])],
      // Every MCP tool the bridge doesn't flag starts deferred (a plugin tool set "on demand"), and the bridge's `Glossary` loads
      // it in the turn (the runtime's load key in its result), as a bot's does; the flagged ones (always on, `anthropic/alwaysLoad`) are up front.
      ...(small ? {
        toolSearchEnabled: false, toolDescriptions: { ...SMALL_TOOL_WORDS }, autoMemory: { enabled: false },
        systemPrompt: smallPrompt({ name: "MOSS", userHome: homedir(), cwd: spec.root, os: denyOs, coding: true, ...(earlier === undefined ? {} : { earlier }) }),
      } : script
        ? { execTool: true, toolSearchEnabled: false, execManualNote: scriptWords(routing === undefined ? undefined : "attached", sr?.computer ?? "") }
        : { toolSearchEnabled: true, hostToolSearch: GLOSSARY.name, ...(asksPerson && spec.personQuestions === "on-demand" ? { deferTools: [ASK_USER_QUESTION_TOOL] } : {}) }),
      // With no folder it can reach, the runtime isn't told to keep a memory. A bot's agent is as it was.
      ...(small || deps.home === undefined || spec.bot !== undefined ? {} : { autoMemory: memory === undefined ? { enabled: false } : { enabled: true, directory: memory } }),
      abortController: abort,
      hooks,
      // An empty allow list is the runtime's "anywhere": the fence always names at least the root.
      // On, no unsandboxed command (`dangerouslyDisableSandbox` is refused), and launchd's paths closed (F8): lane A's
      // floor for bots and in-process agents, set last so nothing here overrides it; and the runtime's file tools held to
      // these write roots (`botSandbox`, agent SDK 0.0.77).
      // A bot's child: the bot's own builder (`botChildSandboxOf`), never wider than its bot.
      ...(open ? { sandboxFromHost: true } : {}),
      sandbox: open ? openSandbox() : spec.bot !== undefined ? botSandbox(botChildSandboxOf(spec as unknown as AcpStartSpec, deps.botChild, [])) : codeSessionSandbox(fence, spec.root),
      // The sandbox holds Bash; the file tools get the same denials as deny rules (the fenced set and bots' memory).
      ...(denials.length === 0 && !asks.length && base.permissions === undefined ? {} : { permissions: {
        ...base.permissions, deny: denials, ...(asks.length ? { ask: [...(base.permissions?.ask ?? []), ...asks] } : {}),
      } }),
    };
    // MOSS's own shells on Windows keep the whole home closed: notes go through the file tools there.
    sessionSandbox = options.sandbox;
    if (memory !== undefined && !open) Object.assign(options, { sandbox: withMemoryOpen(options.sandbox!, memory), sandboxFromHost: true });
    if (open) options.env = { ...openEnv(), ...options.env };
    const drawn = options.sandbox!;
    if (chat !== undefined) Object.assign(options, { sandboxFromHost: true, env: chatEnv(options.env ?? {}, chat) });
    await fillProvider(deps.fillProvider ? { provider: (m, o) => deps.fillProvider!(m, o) } : {}, options);
    // The session's own address, so what the local model has read of it is kept while its engine is let go.
    if (small) options.provider = { ...options.provider!, connection: { ...options.provider?.connection, baseUrl: localAddress(spec.shellSession)! } };
    const run = deps.query ?? sdkQuery;
    // The calls being asked about now that are a plugin's tool on the session's bridge (tool call id → its bridge name and
    // the runtime's tool name), for the ACP request's server and tool: a plugin's tool, and the bridge's own.
    const bridgeCalls = new Map<string, BridgeCall>();
    const bridgePrefix = bridge === undefined ? undefined : `mcp__${bridge.name}__`;
    // The ACP agent's query, with the session's in-process bridge in place of the stdio entry it was handed (served to
    // an outside client, no MCP server at all), and an allow that came while the pause came on waiting for the resume.
    const query: AcpQueryFn = (args) => {
      const o = args.options as unknown as Options & { canUseTool: CanUseTool; mcpServers?: Record<string, unknown> };
      const servers = {
        ...(bridge && !small ? { ...(o.mcpServers ?? {}), [bridge.name]: sentOffServer(bridge as McpSdkServerConfigWithInstance, spec.shellSession, (extra) => spec.session?.()?.sentOffBy(toolUseIdOf(extra))) } : {}),
        ...(shellServer === undefined ? {} : { [shellServer.name]: shellServer }),
      };
      const checked = (ask: CanUseTool): CanUseTool => async (name, given, opts) => {
        // The question goes to the person through the blocking bridge, never as an ACP permission request (a card asking to
        // allow the question); every other call asks as before.
        if (name === ASK_USER_QUESTION_TOOL) {
          const question = questions?.(spec.shellSession, ask);
          if (question === undefined) return { behavior: "deny", message: "The person can't be asked a question from here right now; carry on without the answer, or say what you need in your reply." };
          asked++;
          let answer: Awaited<ReturnType<CanUseTool>>;
          try {
            answer = await question(name, given, opts);
          } finally {
            asked--;
          }
          if (answer?.behavior === "allow" && !(await holdWhilePaused(gate, AbortSignal.any([opts.signal, abort.signal])))) return { behavior: "deny", message: PAUSED };
          return answer;
        }
        // An agent it sent off has nobody to start its plan: that goes back to the one that sent it.
        if (name === EXIT_PLAN_MODE_TOOL && spec.planAsked !== undefined && opts.agentID !== undefined) return { behavior: "deny", message: PLAN_OF_A_HELPER };
        // The plan it has finished goes to the person as a card of its own, and what they say to it back as the tool's result.
        if (name === EXIT_PLAN_MODE_TOOL && spec.planAsked !== undefined && opts.agentID === undefined) {
          asked++;
          let said: Awaited<ReturnType<NonNullable<AcpStartSpec["planAsked"]>>>;
          try {
            said = await spec.planAsked(opts.toolUseID, given, AbortSignal.any([opts.signal, abort.signal]));
          } finally {
            asked--;
          }
          if (said !== undefined) {
            if (!said.start) return { behavior: "deny", message: said.reads === true ? PLAN_READS : planKept(said.words) };
            if (!(await holdWhilePaused(gate, AbortSignal.any([opts.signal, abort.signal])))) return { behavior: "deny", message: PAUSED };
            return { behavior: "allow", updatedInput: given as Record<string, unknown> };
          }
        }
        // A call the door answered on another computer (it already ran there, judged by that computer) and the session's own
        // computer tools (nothing of them runs here): let through once, after the pause.
        // (`delete_file` asks by itself, for what needs it: `agents/chat.ts`.)
        if (routing?.answered(opts.toolUseID) === true || routing?.ownTool(name) === true || (sendFile !== undefined && name === sendFile.name) || (deleteFile !== undefined && name === deleteFile.name)) {
          if (!(await holdWhilePaused(gate, AbortSignal.any([opts.signal, abort.signal])))) return { behavior: "deny", message: PAUSED };
          return { behavior: "allow", updatedInput: given as Record<string, unknown> };
        }
        // A file write is asked about, and runs, with its real path (agent SDK 0.0.77's write roots: `realFileWriteInput`).
        const input = realFileWriteInput(name, given as Record<string, unknown>, spec.root);
        // A bot's child never writes a run-later place: refused before any card, with the bot's own message.
        const runLater = open ? undefined : botChildWriteRefusal(spec as unknown as AcpStartSpec, deps.botChild, name, input as Record<string, unknown>);
        if (runLater !== undefined) return { behavior: "deny", message: runLater };
        // Windows (lane WS9): a read-only command of MOSS's fenced Bash or PowerShell runs with no ACP request and no card,
        // as the runtime's own Bash does on macOS and Linux (its default-mode pre-approval, which a host tool of that name no
        // longer gets from agent SDK 0.0.86) — only while the fence is set up (`sandboxReady`, asked now), and judged by the
        // rule of the shell it runs in (`fencedReadOnlyCommand`: the runtime's for Bash, its equal for PowerShell). This is
        // the one place that tells the two apart: ACP's request gives both as kind `execute`, titled by the command.
        if (!open && shellTools !== undefined && deps.sandboxReady?.() === true && fencedReadOnlyCommand(name, input)) {
          if (!(await holdWhilePaused(gate, AbortSignal.any([opts.signal, abort.signal])))) return { behavior: "deny", message: PAUSED };
          return { behavior: "allow", updatedInput: input as Record<string, unknown> };
        }
        // The bridge's `Glossary` is the runtime's host tool search, which it names plainly (`hostToolSearch`); the rest are
        // `mcp__<bridge server>__<name>`.
        const onBridge = bridgePrefix !== undefined && name.startsWith(bridgePrefix) ? name.slice(bridgePrefix.length) : bridge !== undefined && name === GLOSSARY.name ? GLOSSARY.name : undefined;
        // Every tool of the session's bridge names its server and tool in the ACP request: a plugin's (judged where the
        // bridge runs it) and the bridge's own (Glossary, SendMessage), which the broker lets through (rule 2) as the
        // engine's cardless tools are for a bot.
        const bridgeTool = onBridge !== undefined && onBridge !== "" && opts.toolUseID ? onBridge : undefined;
        const call: BridgeCall | undefined = bridgeTool === undefined ? undefined : { tool: bridgeTool, name };
        if (call !== undefined) bridgeCalls.set(opts.toolUseID, call);
        let answer: Awaited<ReturnType<CanUseTool>>;
        try {
          answer = await ask(name, input, opts);
        } finally {
          // Never one another call put under the same id since.
          if (call !== undefined && bridgeCalls.get(opts.toolUseID) === call) bridgeCalls.delete(opts.toolUseID);
        }
        if (answer?.behavior === "allow" && !(await holdWhilePaused(gate, AbortSignal.any([opts.signal, abort.signal])))) return { behavior: "deny", message: PAUSED };
        return answer;
      };
      // A step of an agent in the background is asked about for itself: the turn that sent it off may be over.
      const canUseTool = checked(async (name, input, opts) => {
        spec.worked?.();
        const session = spec.session?.();
        if (session?.ofAgentAway(opts.toolUseID) !== true) return o.canUseTool!(name, input, opts);
        const ok = await underSentOff(spec.shellSession, session.sentOffBy(opts.toolUseID), () =>
          session.agentPermission({ id: opts.toolUseID, name, kind: toolKindOf(name), input }, AbortSignal.any([opts.signal, abort.signal])));
        return ok ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "The user refused this." };
      });
      // The session's own temp folder is a socket root too (tools keep their sockets under TMPDIR): the runtime always grants it to the command as a write root, and its path is
      // the runtime's own `sessionTempDir` of this session's id (the ACP layer's `sessionId`, or the `resume` id) and START folder, so the host names exactly that folder.
      // Where the core serves the shell itself (`windowsShell`: the runtime's own Bash is not offered) the session's sandbox stays as drawn: that shell has its own fence.
      if (chat !== undefined) {
        const temp = runtimeSessionTemp({ cwd: o.cwd ?? spec.root, sessionId: o.sessionId ?? o.resume, ...(o.brand === undefined ? {} : { brand: o.brand }) });
        chatTemp = temp === undefined ? undefined : realPathOf(temp, spec.root);
        options.sandbox = o.sandbox = chatSandbox(drawn, { ...chat, os: denyOs, ...(chatTemp === undefined ? {} : { temp: chatTemp }) });
      }
      const own = shellTools !== undefined ? undefined : ownSocketSandbox(o, spec.root, deps.socketRoots?.({ shellSession: spec.shellSession, ...(spec.bot !== undefined ? { bot: spec.bot } : {}) }) ?? []);
      if (spec.background && bridge) {
        // The foreground ACP turn can already be over. Keep the same checks
        // and broker, with an independent call id and the child's lifetime.
        const checkChild = checked(async (name, input, opts) => {
          const ok = await spec.session?.()?.backgroundPermission(opts.toolUseID, name, input, opts.signal);
          return ok ? { behavior: "allow", updatedInput: input as Record<string, unknown> }
            : { behavior: "deny", message: "The background tool call was refused." };
        });
        spec.background.bind({
          model, query: run, signal: abort.signal,
          check: (name, input, opts) => checkChild(`mcp__${bridge.name}__${name}`, input, { ...opts, toolUseID: randomUUID() }),
          options: async (current) => {
            const child = deps.baseOptions({ model: current, cwd: spec.root, effort });
            await fillProvider(deps.fillProvider ? { provider: (m, o) => deps.fillProvider!(m, o) } : {}, child);
            return { ...child, hooks, sandbox: options.sandbox, permissions: options.permissions };
          },
        });
      }
      const given: Options = { ...opened(o, spec.begunAnew), ...(own !== undefined ? { sandbox: own.sandbox } : {}), ...(own?.env !== undefined ? { env: own.env as Options["env"] } : {}), mcpServers: servers as Options["mcpServers"], canUseTool };
      // A script's clock stands still while a card for one of its calls waits, whoever raised it.
      const started: ReturnType<typeof run> = run({ prompt: args.prompt, options: script ? withCardWaits(given, toolUseIdOf, (callId, waits) => { void started.setExecCard?.(callId, waits).catch(() => { /* the runtime ended */ }); }) : given });
      const q = started as unknown as AcpQuery;
      const watched = stoppingTasksWhilePaused(q, gate, abort.signal, deps.log);
      const told = onTasks === undefined ? watched : reportingTasks(watched, onTasks, deps.log, undefined, places);
      const count = deps.countTool;
      const calls = count && !spec.served ? new ToolCalls((name, field) => count(spec.shellSession, name, field), spec.bridgeSchemas,
        (name, failed) => count.result?.(spec.shellSession, spec.bridgeFull?.[name] ? "other" : name, failed), isMossBridgeTool) : undefined;
      return onContext === undefined ? told : reportingContext(told, onContext, scripts, onSpent, calls,
        spec.bot === undefined || spec.served ? undefined : deps.meter?.(spec.shellSession, () => deps.modelOf?.(spec.shellSession) ?? spec.model ?? deps.defaultModel()), onCost);
    };
    return { query, options, abort, bridgeCalls, asking: () => asked > 0, routing };
  }
}

/** A session opened ahead of a first message that never came has an id and nothing written, which the runtime can't open again
 *  ("no session …"): it is begun under that id instead. One that was written, if only the person's words, is gone on from. */
function opened(o: Options, begunAnew?: () => void): Options {
  const home = o.env?.["MOSS_HOME"];
  if (o.resume === undefined || home === undefined) return o;
  const projects = join(home, "projects");
  let kept: string[] = [];
  // None written yet. A folder that can't be read just now says nothing: the start fails and is made again.
  try { kept = readdirSync(projects); } catch (err) { if ((err as { code?: unknown }).code !== "ENOENT") throw err; }
  if (kept.some((key) => existsSync(join(projects, key, `${o.resume}.jsonl`)))) return o;
  begunAnew?.();
  const { resume, ...fresh } = o;
  return { ...fresh, sessionId: resume };
}

/** The query, with the agent's background tasks stopped while the pause holds (lane A's rule, #238): through the
 *  runtime's `stopTask`, as the host, tried again while tasks remain and the pause holds; a task the runtime no longer
 *  has is done with (`isUnknownTask`). A task whose start doesn't say it runs in the foreground counts. */
function stoppingTasksWhilePaused(q: AcpQuery, gate: AgentPauseGate | undefined, done: AbortSignal, log?: (line: string) => void): AcpQuery {
  if (!gate) return q;
  const stopTask = (q as { stopTask?: (id: string, o?: { by?: "host" }) => Promise<unknown> }).stopTask;
  const tasks = new Set<string>();
  const stopping = new Set<string>();
  let off: (() => void) | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  let saidAt = -Infinity;
  const unwatch = () => {
    off?.();
    off = undefined;
    if (poll !== undefined) clearInterval(poll);
    poll = undefined;
  };
  const look = () => {
    if (tasks.size === 0 || done.aborted) return unwatch();
    if (gate.mayAct()) return;
    if (typeof stopTask !== "function") {
      // Said again while it lasts (throttled), and still watched: the tasks may end on their own, or the pause lift.
      const now = Date.now();
      if (now - saidAt >= NO_STOP_LOG_MS) {
        saidAt = now;
        log?.(`moss-code: paused with ${tasks.size} background task(s), and this runtime can't stop a task`);
      }
      return;
    }
    for (const id of [...tasks]) {
      if (stopping.has(id)) continue;
      stopping.add(id);
      void stopTask.call(q, id, { by: "host" }).then(
        () => tasks.delete(id),
        (err: unknown) => {
          if (isUnknownTask(err)) tasks.delete(id);
          else log?.(`moss-code: stopping background task ${id} failed (tried again while paused): ${err instanceof Error ? err.message : String(err)}`);
        },
      ).finally(() => stopping.delete(id));
    }
  };
  const watch = () => {
    if (off !== undefined || poll !== undefined) return;
    off = gate.watch?.(look);
    poll = setInterval(look, 1_000);
    (poll as { unref?: () => void }).unref?.();
    look();
  };
  const observe = (raw: unknown) => {
    const msg = raw as { type?: unknown; subtype?: unknown; task_id?: unknown; is_backgrounded?: unknown; patch?: { is_backgrounded?: unknown } };
    if (msg?.type !== "system" || typeof msg.task_id !== "string") return;
    const patch = msg.subtype === "task_updated" ? msg.patch : undefined;
    if ((msg.subtype === "task_started" && msg.is_backgrounded !== false) || patch?.is_backgrounded === true) {
      tasks.add(msg.task_id);
      watch();
    } else if (msg.subtype === "task_notification") tasks.delete(msg.task_id);
  };
  return new Proxy(q, {
    get(target, prop, recv) {
      if (prop === Symbol.asyncIterator) {
        return () => (async function* () {
          try {
            for await (const m of target) {
              observe(m);
              yield m;
            }
          } finally {
            unwatch();
          }
        })();
      }
      const v = Reflect.get(target, prop, recv) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

/** The runtime's word that it asks the provider again (`api_retry`), of the session's own requests: numbers and the kind of failure, never a text of
 *  the provider's. `status` is null when no answer came at all (no connection). */
export interface ProviderRetry { attempt: number; maxRetries: number; retryDelayMs: number; status: number | null; message: string }
export function providerRetryOf(raw: unknown): ProviderRetry | undefined {
  const m = raw as { type?: unknown; subtype?: unknown; parent_tool_use_id?: unknown; attempt?: unknown; max_retries?: unknown; retry_delay_ms?: unknown; error_status?: unknown; error?: unknown };
  if (m?.type !== "system" || m.subtype !== "api_retry" || (typeof m.parent_tool_use_id === "string" && m.parent_tool_use_id !== "")) return undefined;
  const whole = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : undefined);
  const attempt = whole(m.attempt), maxRetries = whole(m.max_retries);
  if (attempt === undefined || maxRetries === undefined) return undefined;
  return { attempt: Math.max(1, attempt), maxRetries, retryDelayMs: whole(m.retry_delay_ms) ?? 0, status: whole(m.error_status) ?? null, message: typeof m.error === "string" ? m.error.slice(0, 200) : "" };
}

/** One session's background tasks, as `reportingTasks` tells them. */
export interface TaskFrames {
  started(task: string, info?: TaskInfo): void;
  ended(task: string, failed?: boolean, killed?: boolean): void;
  output?(task: string, file: string): void;
  /** The tokens the agents of a task of many used so far. */
  used?(task: string, tokens: number): void;
  /** The runtime compacted the session's own conversation. */
  compacted?(preTokens?: number): void;
  retrying?(retry: ProviderRetry): void;
  warned?(text: string): void;
  gone(): void;
}

/** The query, with the runtime's task frames told (§9.5 "Waiting"): a task that will wake the session begins at its
 *  start (every one but a foreground command, `is_backgrounded: false`, by the pause's own rule; a later
 *  `task_updated` that backgrounds one too), and ends at its notification or an update to a final status; when the query
 *  ends, every task it had ends with it. The subagents' own frames (`parent_tool_use_id`) are theirs, not the session's. */
/** Names and flags only, never an input or a result's text: each Bash/PowerShell call's name and whether it asked to run in the background, and
 *  whether its result says it did ("background" in the text) and was an error (the result's `is_error`), to see what a runtime that sends no task
 *  frame did with the call. */
export function noteToolFrames(m: unknown, names: Map<string, string>, log: (line: string) => void): void {
  const msg = m as { type?: unknown; message?: { content?: unknown } };
  const content = msg?.message?.content;
  if (!Array.isArray(content)) return;
  for (const b of content as { type?: unknown; id?: unknown; name?: unknown; input?: { run_in_background?: unknown }; tool_use_id?: unknown; content?: unknown; is_error?: unknown }[]) {
    if (msg.type === "assistant" && b?.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string" && /^(Bash|PowerShell)$/.test(b.name)) {
      names.set(b.id, b.name);
      log(`moss-code: tool call ${b.name} run_in_background=${typeof b.input?.run_in_background === "boolean" ? String(b.input.run_in_background) : "unset"}`);
    } else if (msg.type === "user" && b?.type === "tool_result" && typeof b.tool_use_id === "string" && names.has(b.tool_use_id)) {
      const text = typeof b.content === "string" ? b.content : JSON.stringify(b.content ?? "");
      log(`moss-code: tool result of ${names.get(b.tool_use_id)} says background=${/background/i.test(text)} error=${b.is_error === true}`);
      names.delete(b.tool_use_id);
    }
  }
}

/** What a `task_started` frame says the task is, for the session's list of tasks. */
function taskInfoOf(raw: unknown, stop: (() => Promise<unknown>) | undefined, inside = false, command?: string): TaskInfo {
  const m = raw as { description?: unknown; task_type?: unknown; subagent_type?: unknown; tool_use_id?: unknown };
  const agent = (typeof m.subagent_type === "string" && m.subagent_type !== "") || (typeof m.task_type === "string" && /agent/i.test(m.task_type));
  const title = typeof m.description === "string" && m.description.trim() !== "" ? m.description.trim() : agent ? "Agent" : "Background command";
  // A task of many agents, and each of those: the first stands for them all, the others name it.
  const of = (raw as { workflow_task_id?: unknown }).workflow_task_id;
  if (m.task_type === "local_workflow" && typeof m.tool_use_id === "string") return { kind: "agent", title: title.slice(0, 2_000), many: m.tool_use_id, ...(stop === undefined ? {} : { stop }) };
  if (typeof of === "string" && of !== "") return { kind: "agent", title: title.slice(0, 2_000), of, ...(stop === undefined ? {} : { stop }) };
  return { kind: agent ? "agent" : "command", title: title.slice(0, 2_000), ...(stop === undefined ? {} : { stop }), ...(inside && !agent ? { inside: true } : {}), ...(typeof m.tool_use_id === "string" && m.tool_use_id !== "" ? (agent ? { call: m.tool_use_id } : { step: m.tool_use_id }) : {}), ...(agent || command === undefined ? {} : { command }) };
}

/** The runtime's own answer to a call it put in the background names the task and the file its output goes to. Only its
 *  first line counts: what a command prints never passes for it. */
export function backgroundOutputOf(raw: unknown): { call: string; task: string; path: string } | undefined {
  const m = raw as { type?: unknown; message?: { content?: unknown } };
  if (m?.type !== "user" || !Array.isArray(m.message?.content)) return undefined;
  for (const b of m.message.content as { type?: unknown; tool_use_id?: unknown; content?: unknown }[]) {
    if (b?.type !== "tool_result" || typeof b.tool_use_id !== "string") continue;
    const text = typeof b.content === "string" ? b.content : Array.isArray(b.content) ? (b.content as { text?: unknown }[]).map((c) => (typeof c?.text === "string" ? c.text : "")).join("") : "";
    const at = /^background task ([\w-]{1,128}) started\noutput_file: ([^\n]+)/.exec(text);
    if (at) return { call: b.tool_use_id, task: at[1]!, path: at[2]!.trim() };
  }
  return undefined;
}

/** The calls of a message that asked to run outside the sandbox. */
function outsideCalls(raw: unknown): string[] {
  const m = raw as { type?: unknown; message?: { content?: unknown } };
  if (m?.type !== "assistant" || !Array.isArray(m.message?.content)) return [];
  return (m.message.content as { type?: unknown; id?: unknown; input?: { dangerouslyDisableSandbox?: unknown } }[]).flatMap((b) => (b?.type === "tool_use" && typeof b.id === "string" && b.input?.dangerouslyDisableSandbox === true ? [b.id] : []));
}

/** Keeps what the shell calls of a message run, by call, until each call is answered. */
function keepCommands(raw: unknown, kept: Map<string, string>): void {
  const m = raw as { type?: unknown; message?: { content?: unknown } };
  if (!Array.isArray(m?.message?.content)) return;
  for (const b of m.message.content as { type?: unknown; id?: unknown; tool_use_id?: unknown; name?: unknown; input?: { command?: unknown } }[]) {
    if (m.type === "assistant" && b?.type === "tool_use" && typeof b.id === "string" && (b.name === "Bash" || b.name === "PowerShell") && typeof b.input?.command === "string") kept.set(b.id, b.input.command.slice(0, COMMAND_MAX));
    else if (m.type === "user" && b?.type === "tool_result" && typeof b.tool_use_id === "string") kept.delete(b.tool_use_id);
  }
}

/** `ownNetwork`: a sandboxed command's localhost is its session's own here (docs/local-ports.md, Linux). */
export function reportingTasks(q: AcpQuery, tell: TaskFrames, log?: (line: string) => void, ownNetwork = process.platform === "linux", places?: ReturnType<HelperLimit["session"]>): AcpQuery {
  const outside = new Set<string>();
  const names = new Map<string, string>(), commands = new Map<string, string>();
  /** What a task that began in the foreground runs, for when a later frame sends it to the background. */
  const what = new Map<string, TaskInfo>();
  const calls = new Map<string, string>();
  const answers = new Map<string, { task: string; path: string }>();
  const outputs = () => {
    for (const [call, a] of answers) {
      const task = calls.get(call);
      if (task === undefined) continue;
      answers.delete(call);
      calls.delete(call);
      if (task === a.task) say(() => tell.output?.(task, a.path));
    }
  };
  const stopTask = (q as { stopTask?: (id: string, o?: { by?: "host" }) => Promise<unknown> }).stopTask;
  const say = (fn: () => void) => {
    try { fn(); } catch { /* a report never stops the agent */ }
  };
  return new Proxy(q, {
    get(target, prop, recv) {
      if (prop === Symbol.asyncIterator) {
        return () => (async function* () {
          try {
            for await (const m of target) {
              places?.frame(m);
              const msg = m as { type?: unknown; subtype?: unknown; task_id?: unknown; is_backgrounded?: unknown; parent_tool_use_id?: unknown; patch?: { is_backgrounded?: unknown; status?: unknown } };
              if (log !== undefined) say(() => noteToolFrames(m, names, log));
              const retry = providerRetryOf(m);
              if (retry !== undefined) say(() => tell.retrying?.(retry));
              const warning = runtimeWarningOf(m);
              if (warning !== undefined) say(() => tell.warned?.(warning));
              if (msg?.type === "system" && msg.subtype === "compact_boundary" && !(typeof msg.parent_tool_use_id === "string" && msg.parent_tool_use_id !== "")) {
                const n = (m as { compact_metadata?: { pre_tokens?: unknown } }).compact_metadata?.pre_tokens;
                say(() => tell.compacted?.(typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : undefined));
              }
              if (msg?.type === "system" && typeof msg.task_id === "string") {
                // Kinds and ids only (never a command or its output): what the runtime told, for a session that reads as not waiting.
                say(() => log?.(`moss-code: task frame ${typeof msg.subtype === "string" ? msg.subtype : "?"} ${msg.task_id as string} backgrounded=${typeof msg.is_backgrounded === "boolean" ? String(msg.is_backgrounded) : "unset"}${typeof msg.parent_tool_use_id === "string" && msg.parent_tool_use_id !== "" ? " (a subagent's)" : ""}`));
              }
              for (const call of outsideCalls(m)) outside.add(call);
              keepCommands(m, commands);
              // The answer to the very call that started the task (either may come first).
              const file = backgroundOutputOf(m);
              if (file !== undefined) answers.set(file.call, file);
              if (msg?.type === "system" && msg.subtype === "task_started" && typeof msg.task_id === "string" && typeof (m as { tool_use_id?: unknown }).tool_use_id === "string") calls.set((m as { tool_use_id: string }).tool_use_id, msg.task_id);
              if (msg?.type === "system" && typeof msg.task_id === "string" && !(typeof msg.parent_tool_use_id === "string" && msg.parent_tool_use_id !== "")) {
                const id = msg.task_id;
                const patch = msg.subtype === "task_updated" ? msg.patch : undefined;
                const used = msg.subtype === "task_progress" && what.get(id)?.many !== undefined ? (m as { usage?: { total_tokens?: unknown } }).usage?.total_tokens : undefined;
                if (typeof used === "number" && Number.isFinite(used) && used >= 0) say(() => tell.used?.(id, Math.floor(used)));
                if (msg.subtype === "task_started") what.set(id, taskInfoOf(m, typeof stopTask === "function" ? () => stopTask.call(q, id, { by: "host" }) : undefined, ownNetwork && !outside.has(String((m as { tool_use_id?: unknown }).tool_use_id)), commands.get(String((m as { tool_use_id?: unknown }).tool_use_id))));
                if (msg.subtype === "task_notification" || (patch !== undefined && (patch.status === "completed" || patch.status === "failed" || patch.status === "killed"))) {
                  const status = patch?.status ?? (m as { status?: unknown }).status;
                  // (An agent that was stopped isn't done, as a call that was cut off isn't.)
                  const failed = status === "failed" || (what.get(id)?.kind === "agent" && what.get(id)?.many === undefined && status !== undefined && status !== "completed");
                  what.delete(id);
                  say(() => tell.ended(id, failed, status === "killed"));
                } else if ((msg.subtype === "task_started" && msg.is_backgrounded !== false) || patch?.is_backgrounded === true) {
                  const info = what.get(id);
                  if (info?.many && places) info.waiting = () => places.waiting(id);
                  say(() => tell.started(id, info));
                }
              }
              outputs();
              yield m;
            }
          } finally {
            places?.close();
            say(() => tell.gone());
          }
        })();
      }
      const v = Reflect.get(target, prop, recv) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

/** The ACP `usage_update` lines of one served agent: `report` (the runtime's context count at a turn's `result`) writes
 *  one through the server's own writer, so it reaches the client before the prompt's answer (the server's pump answers
 *  only after the result is handed on); `heard` and the writer learn the ACP session's id from the lines either side
 *  sends. Nothing is said before the session is known, or for a count that isn't a whole positive number. */
export function contextUpdates(): { report: (tokens: number) => void; /** What the running turn's model has written so far, for MOSS's own client alone (`_meta`; no `used`). */ spent: (tokens: number) => void; /** What the turn used by model, the same way. */ cost: (rows: TurnUsageEvent[]) => void; writer: (write: (line: string) => void) => (line: string) => void; heard: (line: string) => void } {
  let sessionId: string | undefined;
  let send: ((line: string) => void) | undefined;
  const learn = (line: string) => {
    if (sessionId !== undefined || !line.includes('"sessionId"')) return;
    try {
      const m = JSON.parse(line) as { params?: { sessionId?: unknown }; result?: { sessionId?: unknown } };
      const id = m.params?.sessionId ?? m.result?.sessionId;
      if (typeof id === "string" && id !== "") sessionId = id;
    } catch {
      // Not a line to learn from.
    }
  };
  return {
    report: (tokens) => {
      if (send === undefined || sessionId === undefined || !Number.isInteger(tokens) || tokens <= 0) return;
      send(`${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "usage_update", used: tokens } } })}\n`);
    },
    cost: (rows) => {
      if (send === undefined || sessionId === undefined) return;
      send(`${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "usage_update", _meta: { moss: { cost: rows } } } } })}\n`);
    },
    spent: (tokens) => {
      if (send === undefined || sessionId === undefined) return;
      send(`${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "usage_update", _meta: { moss: { written: tokens } } } } })}\n`);
    },
    writer: (write) => {
      send = write;
      return (line) => {
        learn(line);
        write(line);
      };
    },
    heard: learn,
  };
}

/** The query, with each `result`'s `context_tokens` (the runtime's count of the last main-loop request's whole prompt,
 *  cache included: what a bot's turn reports as its context) handed to `report` before the result goes on. */
export function reportingContext(q: AcpQuery, report: (tokens: number) => void, scripts?: ScriptCalls, spent?: (tokens: number) => void, calls?: ToolCalls, meter?: AnswerMeter, cost?: (rows: TurnUsageEvent[]) => void): AcpQuery {
  const reported = cost === undefined ? undefined : new TurnCost();
  // The main loop's requests of this turn: those that ended, and the one that runs (its count only grows).
  let ended = 0, now = 0;
  return new Proxy(q, {
    get(target, prop, recv) {
      if (prop === Symbol.asyncIterator) {
        return () => (async function* () {
          let streamed = 0;
          for await (const m of target) {
            scripts?.observe(m);
            calls?.frame(m);
            meter?.frame(m);
            const msg = m as { type?: unknown; context_tokens?: unknown; parent_tool_use_id?: unknown; event?: { type?: unknown; usage?: { output_tokens?: unknown } } };
            if (spent !== undefined && msg?.type === "stream_event" && msg.parent_tool_use_id == null) {
              if (msg.event?.type === "message_start") { ended += now; now = 0; }
              const n = msg.event?.type === "message_delta" ? msg.event.usage?.output_tokens : undefined;
              if (typeof n === "number" && Number.isInteger(n) && n > now) { now = n; try { spent(ended + now); } catch { /* a report never stops the agent */ } }
            }
            if (msg?.type === "result") ended = now = 0;
            if (msg?.type === "result" && msg.parent_tool_use_id == null) {
              const rows = reported?.of(m as Record<string, unknown>) ?? [];
              if (rows.length > 0) try { cost!(rows); } catch { /* a report never stops the agent */ }
            }
            if (msg?.type === "result" && typeof msg.context_tokens === "number") {
              try { report(msg.context_tokens); } catch { /* a report never stops the agent */ }
            }
            yield m;
            // A worker can have a long queue of deltas after other sessions started
            // together. Give input, transcript closes and other sessions a turn too.
            if (msg?.type === "stream_event" && ++streamed % 8 === 0) await new Promise<void>(done => { setImmediate(done); });
          }
        })();
      }
      const v = Reflect.get(target, prop, recv) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}
