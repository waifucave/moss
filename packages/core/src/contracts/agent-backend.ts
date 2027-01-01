// Contract: AgentBackend (spec §5.3 `agentBackends`, §9.3 "The Agent tool and its placement"; spike S5 §7 and §8).
// Owner: lane K.
//
// One AgentBackend per `agentBackends` entry: an ACP agent started on the computer the agent is placed on, or a vendor
// cloud agent. Agents bend the protocol in different ways, so each backend carries a quirks descriptor with one field
// per row of S5 §8, and the client reads the descriptor instead of branching on the backend's name. Lane K's real
// client lives in clover-sdk's ACP package and `packages/core/src/agents/`; this contract is what the rest of the core
// (the SessionHost, the ApprovalBroker, the bridge, Settings) relies on.
//
// What the contract promises:
// * `detect` resolves the binary to its real path and checks it is that vendor's before anything starts it: MOSS
//   never trusts a command name on PATH (`agent` is both Cursor's and Grok's; S5 edit 1).
// * `start` launches one agent process for one delegation, contained as a group, in the translated root, with the
//   environment from an allow-list, the bridge MCP server, and the fence as the backend's own deny rules (§9.3).
//   A signed-out agent fails `sign_in`: the user signs in to that agent themselves; MOSS never runs a browser login.
// * Permission requests go to the handler the host sets (the ApprovalBroker); the session answers the agent with
//   `allow_once` or `reject_once`, never an "always" (S5 edit 5), and answers pending requests `cancelled` on cancel.
// * Replays (updates between a `load` or `resume` request and its response) are dropped, never shown again (S5 edit 8).
// * When a cancel leaves tool calls open, the session closes them itself; refused calls are recorded as refused
//   whatever the agent reports (S5 edit 5).
import type { TurnUsageEvent } from "../usage/counter";
import type { BackendMark, FileEdit, Os, SessionContextFill } from "@waifucave/moss-protocol";
import type { AgentPermissionOption } from "./approval-broker";
import type { Unsubscribe } from "./common";
import type { SandboxPolicy } from "./fence";

/** What a backend does, per S5 §8. Each fake can play every row. */
export interface AgentQuirks {
  launch: {
    /** Command and args per OS (`gemini --acp`, `grok agent stdio`, `cursor-agent acp`, `agy acp`). */
    command: Partial<Record<Os, readonly string[]>>;
    /** How to check the binary is the vendor's: its version output, and the signer where the OS has one. */
    identity: { versionArgs: readonly string[]; versionPattern: string; signer?: string };
    /** Environment variables passed through, and ones the backend needs (`AGY_CLI_DISABLE_AUTO_UPDATE`, `CODEX_PATH`,
     *  `NO_BROWSER`). */
    envAllow: readonly string[];
    envSet: Readonly<Record<string, string>>;
    /** The tested version range. */
    versions: string;
  };
  capabilities: {
    /** snake_case duplicates (`load_session`) read as their camelCase twins. */
    snakeCaseDuplicates: boolean;
    /** HTTP MCP works though `mcpCapabilities` doesn't say so. */
    httpMcpUnadvertised: boolean;
  };
  mcp: {
    transports: readonly ("stdio" | "http" | "sse")[];
    /** It writes what it is given (env, headers, prompts) to disk in plain text (Antigravity). */
    storesPlainText: boolean;
    /** It hands its whole environment to the servers it starts. */
    passesEnvironment: boolean;
    /** Whether MCP server instructions reach the model's prompt (Cursor and Antigravity file them as documents). */
    instructionsReachPrompt: boolean | "unknown";
    /** Where a client adds to the system prompt (S5 edit 3), or null: the essentials go in the first prompt. */
    systemPromptChannel: "_meta.antigravity.systemPrompt.append" | "acp.systemPrompt" | "_meta.systemPrompt" | null;
    /** It tells MCP servers its conversation id (Antigravity's `_meta`). */
    tellsConversationId: boolean;
    /** What it does when MOSS says the bridge's tool list changed in a running session: `live` (it asks the server for
     *  the list again, as MCP's `tools/list_changed` says), `next-turn` (it can't, but MOSS opens it again before the
     *  next turn with the list as it is now, on a `session/resume`), `next-session` (neither: the change reaches its
     *  next session, and the person is told). Left out: `next-session`, since nothing says it does better. */
    toolListChanges?: "live" | "next-turn" | "next-session";
    /** Whether the agent has a search for tools of its own, which holds back the tools MOSS's list leaves unflagged and loads
     *  one when the model asks: `own` (Claude Code's Tool Search, which keeps a tool carrying `anthropic/alwaysLoad` up front),
     *  `host` (MOSS's own agent: its runtime defers every tool but the flagged ones and the bridge's `Glossary` loads them,
     *  `hostToolSearch`). Left out: none, so on demand is the bridge's `Glossary` only where the list can change in a session
     *  (`toolListChanges`), and nothing holds a tool back otherwise (`agents/exposure.ts`). */
    toolSearch?: "own" | "host";
  };
  sessions: {
    load: { supported: boolean; replays: boolean };
    /** Antigravity's `resume` replays, so it counts as a `load`. */
    resume: { supported: boolean; replays: boolean };
    /** Cursor renames replayed tool calls `replay-0-N`; Antigravity keeps the live ids. */
    replayKeepsToolCallIds: boolean;
    /** Cursor lists only the caller's session; Antigravity ignores the folder filter. MOSS keeps its own record. */
    listFiltersHonestly: boolean;
    /** Opt into discovery and first-load history import over ACP. */
    list?: boolean;
    /** It copies a saved conversation into a new session (ACP's `session/fork`). `point`: from any answer, named the way both
     *  Claude Code's and Codex's adapters take it (`_meta.jetbrains.air.fork`); left out: only as it stands. Absent: it can't. */
    fork?: { point?: "air" };
    close: boolean;
  };
  turns: {
    /** How a refused card ends: the turn ends with no reply (Antigravity), or the call is reported completed (Cursor). */
    refusal: "ends-turn" | "reported-completed" | "reported-failed" | "unknown";
    cancelLeavesToolCallsOpen: boolean;
    reportsUsage: boolean;
    /** Plan and quota refusals arrive as ordinary text with `end_turn` (Cursor). */
    quotaErrorsAsText: boolean;
    /** The person's message reaches a running turn through this request (Codex's adapter: `_session/steering`, answered
     *  `injected`, `startedNewTurn`, `failed` or `promptRequired`). Left out: none, so a message sent during a turn waits
     *  for the next one. */
    steering?: "_session/steering";
  };
  permissions: {
    optionKinds: readonly AgentPermissionOption["kind"][];
    /** What it never asks about (Cursor: edits inside the root and commands on the user's own allowlist). */
    neverAsks: readonly string[];
    /** Where an MCP request names its server and tool, in the tool call's structured input. */
    mcpNames: { server: string; tool: string } | null;
    /** How it marks a permission request that is really a question of its own (`agents/agent-questions.ts`): its answers' ids match
     *  `optionIds`, or the call's `_meta` holds `meta` (with `value`, where given). Left out: it never sends one. */
    questions?: { optionIds?: string; meta?: string; value?: string };
  };
  config: {
    /** `session/set_config_option` ids for model and effort (categories `model` and `thought_level`). */
    modelOption: string | null;
    effortOption: string | null;
    /** Cursor folds effort into its model values. */
    effortInModel: boolean;
    /** A delegation's choice becomes the user's own selection (Cursor), so MOSS restores it after. */
    choicePersists: boolean;
  };
  auth: {
    methods: readonly { id: string; headless: boolean }[];
    /** How a signed-out agent answers `session/new`: `-32000` (Antigravity's docs), or an error naming its login. */
    requiredError: { code?: number; messagePattern?: string };
  };
  progress: {
    /** The stall watchdog may count new processes in the agent's group while an `execute` call runs (S5 §7). */
    countsChildProcesses: boolean;
  };
  placement: "local" | "cloud";
  /** What Settings marks for this backend (§9.3). */
  marks: readonly BackendMark[];
  /** How the agent reports a subagent of its own through its tool calls (spec revision 20, §9.5 "Subagents"), so its
   *  session's view lists it as a row; `null` or left out: none known. */
  subagents?: SubagentQuirk | null;
}

/** Which of an agent's tool calls starts a subagent of its own, and where its name and model are. The call's own end is
 *  the subagent's end (its report back). Read from what the agent sends, never from its name. */
export interface SubagentQuirk {
  /** Where the call's tool name is: a dotted path in the update's `_meta` (Claude Code's adapter: `claudeCode.toolName`),
   *  or `title` (the call's title's first word) or `kind`. */
  toolNameAt: string;
  /** The tool names that start a subagent (Claude Code: `Task`, `Agent`). */
  tools: readonly string[];
  /** Keys of the call's input tried in order for the row's name (its description, its type); the call's title, then
   *  the tool's name, when none is there. */
  name: readonly string[];
  /** The key of the call's input that names its model, when it has one. */
  model?: string;
}

export interface AgentDetection {
  installed: boolean;
  /** The resolved real path. */
  path?: string;
  version?: string;
  /** The digest MOSS recorded when it placed the program itself (an adapter it provides): the user's OK names this in
   *  place of the hash of `path`'s file alone, so a change to any file of the copy asks again. */
  sha256?: string;
  /** The binary is the vendor's (version output, signer). */
  identityOk: boolean;
  /** The version is in the tested range. */
  versionOk: boolean;
  /** Its own sandbox works on this computer; without it, it starts only after the user's OK (§9.3). */
  sandboxed: boolean;
  reason?: string;
}

/** A program macOS asks about at its first start. `open` starts it for the person and waits for their answer: whether it ran. `waiting`:
 *  called once it has said nothing for a moment, so the question is likely up. */
export interface UnopenedProgram {
  program: string;
  open(signal?: AbortSignal, waiting?: () => void): Promise<boolean>;
}

/** The bridge MCP server handed to the agent at `session/new` (§9.3, S5 edit 4): its token is the only secret
 *  handed over, only in this entry's `env`. */
export interface BridgeServer {
  name: string;
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  /** The bridge's own tools, for the ApprovalBroker's exact-match rule (S5 edit 7). */
  tools: readonly string[];
}

export interface AgentStartSpec {
  /** MOSS's session id for this delegation. */
  sessionId: string;
  /** The bot whose delegation this is (a nested one carries the bot that started the first), for the plugins' hooks'
   *  scope: a hook scoped to bots covers its delegations too. None for a coding session the user drives. */
  bot?: string;
  /** The root folder's real path on this computer; `Agent` already refused one holding the MOSS home. */
  root: string;
  /** The folders the person gave the session beside its root, their real paths: where the agent takes such a list, it gets them. */
  folders?: readonly string[];
  /** Where it makes the conversation short by itself, for a backend with `compactsAt`; none: its own. */
  compactAt?: number;
  /** It splits a big task among many agents at once, for a backend with `manyAgents`. */
  manyAgents?: true;
  /** The tool that asks the person, in a session a bot started: `none` until they have written into it themselves (`SessionHost.personWrote`), then
   *  `on-demand`, held back until `Glossary` loads it. Absent (a session of the person's): there from the start. */
  personQuestions?: "none" | "on-demand";
  model?: string;
  effort?: string;
  /** The bridge's essentials, for `systemPromptChannel` or the first prompt (S5 edit 3). */
  instructions?: string;
  bridge: BridgeServer;
  /** The fence, which lane K writes in the backend's own format. */
  fence: SandboxPolicy;
  /** Reattach after a daemon restart: an honest `resume`, otherwise `load` with the replay dropped. */
  reattach?: { agentSessionId: string };
  /** Start on a copy of another of this agent's saved sessions (`quirks.sessions.fork`). */
  fork?: SessionFork;
}

/** A new session's beginning in another: the agent's own session it copies, and the answer it stops at (absent: all of it). */
export interface SessionFork { from: string; at?: AnswerPoint }
/** An answer, by its words (SHA-256, hex) and its place among the answers with the same words, from 1. */
export interface AnswerPoint { sha256: string; nth: number }

export type AgentSessionState = "starting" | "ready" | "prompting" | "cancelling" | "idle" | "stopped" | "failed";

/** A permission request, as the session hands it to the host (which asks the ApprovalBroker). */
export interface AgentPermissionAsk {
  toolCallId: string;
  toolKind: string;
  title: string;
  rawInput?: unknown;
  mcp?: { server: string; tool: string };
  options: readonly AgentPermissionOption[];
  paths: readonly string[];
}

/** The tool kind a backend hands for a built-in tool it can't classify: the manager cards it every time, at every
 *  level (in-process backends: `inProcessToolKind`). */
export const UNCLASSIFIED_TOOL_KIND = "unclassified";

export type AgentPermissionAnswer = { outcome: "selected"; optionId: string } | { outcome: "cancelled" };

export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "thought"; text: string }
  | { type: "tool_call"; id: string; parentCallId?: string; /** The call that started the subagent this one is a step of. */ subagent?: string; /** Of an agent in the background: said beside the turns, whether one runs or not. */ away?: true; kind: string; title: string; status: "pending" | "in_progress" | "completed" | "failed"; rawInput?: unknown }
  | { type: "tool_call_update"; id: string; parentCallId?: string; away?: true; /** The call only sent an agent into the background: that goes on, and its end is told apart. */ background?: true; status: "pending" | "in_progress" | "completed" | "failed"; refused?: boolean; closedByMoss?: boolean; /** The call's text output, once it has ended (its `content`'s text, cut at `AGENT_TOOL_OUTPUT_MAX`). */ output?: string; /** The files it changed (`agents/edits.ts`). */ edits?: FileEdit[]; /** Said again after its end, only for its `edits`: it ends nothing. */ late?: true }
  /** The lines the edits of the call `id` changed, after the update that names its files; said again when they become known better.
   *  `file`: the file itself; `patch` absent: too large to keep. They never go into the session's record. */
  | { type: "edit_lines"; id: string; lines: { path: string; file: string; patch?: string }[] }
  | { type: "usage"; inputTokens: number; outputTokens: number }
  /** The tokens the running turn's model has written so far; shown while it runs, never kept. */
  | { type: "written"; tokens: number }
  /** What the turn used and cost, by model: for the usage counter, never said to the person. */
  | { type: "cost"; rows: TurnUsageEvent[] }
  /** The call `id` started a subagent of the agent's own (its `subagents` quirk); said again when its name or model
   *  becomes known. Its end is the call's end. */
  | { type: "subagent"; away?: true; id: string; name: string; model?: string }
  /** MOSS's own word on this turn: the model MOSS runs itself answers it (`local-model/`), or its message waits for a
   *  free allowance (`allowance-wait.ts`), or its model has ended and another takes its place (`model-ended.ts`; `moved`: the session is set to that one from
   *  now on). */
  | { type: "notice"; warning: "local_model" | "waiting_for_internet" | "waiting_for_allowance" | "model_ended"; text: string; moved?: { model: string; effort?: string } }
  | { type: "progress" };

export interface AgentTurnEnd {
  /** A local SDK failure. The driver records the same agent_error as a bot. */
  failureCode?: string;
  failureDetail?: string;
  stopReason: "end_turn" | "refusal" | "cancelled" | "max_tokens" | "error";
  /** The turn's final text, unchanged. */
  text: string;
  /** With `error`: what the person reads in its place (`projector/failure-words.ts`). `text` stays what the agent said, for whoever goes on with it. */
  said?: string;
  /** With `error`, where `text` is what the agent had written before it: the failure as it came. */
  error?: string;
  usage?: { inputTokens: number; outputTokens: number };
  /** How much of its context window the agent says it uses after the turn, in tokens (ACP's `usage_update` `used`, its
   *  last in the turn): what the session's context reads. Absent when the agent reports none. */
  contextTokens?: number;
  /** With `cancelled`: nothing was sent, for want of a connection or of a free allowance; the message waits in line (`TurnEnd.held`). */
  held?: true;
}

/** A command an agent takes as `/name`, in its own words. */
export interface AgentCommand { name: string; description: string; hint?: string }
/** The most of an agent's commands MOSS keeps. */
export const AGENT_COMMANDS_MAX = 400;

export interface AgentSession {
  readonly agentSessionId: string;
  state(): AgentSessionState;
  /** `byUser`: the person's own message in this session, not an agent's or a bot's; `late`: only for what the agent began on its own after
   *  its last turn. */
  prompt(input: { text: string; images?: { mimeType: string; data: string }[]; byUser?: boolean; late?: boolean }): Promise<AgentTurnEnd>;
  /** ACP's `session/cancel`: waits up to 5 seconds for the turn to end `cancelled`. */
  cancel(): Promise<void>;
  setConfig(option: "model" | "effort", value: string): Promise<void>;
  /** The config options the agent reported (ACP `configOptions`): its models and efforts, for a picker. Not every session has them. */
  configOptions?(): readonly { id: string; category?: string; currentValue?: string; values: readonly string[] }[];
  /** The model a new session came up on before MOSS set any: the agent's own default. Absent: not known (a session taken up again). */
  ownModel?(): string | undefined;
  /** Whether an effort can be set on the model in use. Absent: it doesn't say. */
  takesEffort?(): boolean;
  /** The agent's own names for those options and their values, where it gives them. */
  optionLabels?(): ReadonlyMap<string, { name?: string; values: ReadonlyMap<string, string> }>;
  /** The person's pick of one of those options (not the model, the effort or the approval level's mode, which have their
   *  own controls): refused for an option the agent doesn't report or a value it doesn't list. */
  setOption?(id: string, value: string): Promise<void>;
  /** Cancel, then end the process group (§9.3 "Stopping"). */
  stop(): Promise<void>;
  /** The host's permission handler; until one is set, requests are answered `cancelled`. */
  onPermission(fn: (ask: AgentPermissionAsk) => Promise<AgentPermissionAnswer>): void;
  onEvent(fn: (event: AgentEvent) => void): Unsubscribe;
  /** When the agent last made progress, for the stall watchdog (S5 §7). */
  lastProgressAt(): number;
  /** Whether a message can be steered into the running turn now: the agent's quirks name a way (`turns.steering`) and a
   *  turn runs. Absent or false: a message sent during a turn waits for the next one. */
  canSteer?(): boolean;
  /** Whether the agent takes a message while it works at all, a turn running or not. */
  takesMidTurn?(): boolean;
  /** The agent's own commands, as it last said them. */
  commands?(): readonly AgentCommand[];
  /** Compacts the idle conversation (a backend with `compacts`). */
  compact?(signal: AbortSignal): Promise<{ compacted: boolean; nothing?: true }>;
  /** What fills its context now, part by part; null where nothing is known yet. Absent: it never says. */
  contextUsage?(): Promise<SessionContextFill | null>;
  /** The person's message into the running turn (`canSteer`). */
  steer?(input: { text: string; images?: { mimeType: string; data: string }[] }): Promise<SteerOutcome>;
}

export interface OutsideSession {
  sessionId: string;
  cwd: string;
  title: string;
  updatedAt?: number;
}

export interface AgentBackend {
  /** Its `agentBackends` entry's id. */
  readonly id: string;
  readonly pluginId: string;
  /** False for a backend only a turn or a bot uses (its own subagents): `agent.backends` says so, a person's `agent.start` is refused, and the New session list leaves it out. Absent means true. */
  readonly userStartable?: boolean;
  readonly quirks: AgentQuirks;
  /** Its sessions can be compacted on the person's word (`AgentSession.compact`): MOSS's own agent. Any other compacts itself. */
  readonly compacts?: true;
  /** Where in the context's window it makes the conversation short by itself; it takes another place for a session (`AgentStartSpec.compactAt`). */
  readonly compactsAt?: number;
  /** It can split a big task among many agents at once (`AgentStartSpec.manyAgents`), on the model a session runs on: how many work at the same time; `helpers`: with its ordinary helpers. Undefined: not on that model. */
  manyAgents?(model: string | undefined): { atOnce: number; helpers?: true } | undefined;
  /** The model a session with none of its own runs on now. */
  defaultModel?(): string;
  /** `background`: nobody asked for this look (a list, a page). A program macOS still has to ask the person about isn't started for it then, nor one
   *  that ran out of time again and again: it counts as there, its version unknown. */
  detect(o?: { background?: boolean }): Promise<AgentDetection>;
  /** The person's programs its start runs that macOS still has to ask them about (`platform/first-open.ts`). None: nothing to wait for. */
  unopened?(): Promise<UnopenedProgram[]>;
  /** A discovery process gets neither a session bridge nor a prompt. */
  listExternal?(spec: Pick<AgentStartSpec, "sessionId" | "root" | "fence"> & {
    admitted: { path: string; version?: string; sha256?: string };
    detected?: AgentDetection;
    level: import("@waifucave/moss-protocol").Level;
  }, setupDir: string): Promise<OutsideSession[]>;
  start(spec: AgentStartSpec): Promise<AgentSession>;
}

/** The stall watchdog's limit (§9.3 "Stalled agents"): at the low and middle efforts, and when none is set. */
export const AGENT_STALL_MS = 10 * 60_000;
/** The limit at `xhigh`: a model thinking at its second-highest level may go quiet for longer. */
export const AGENT_STALL_XHIGH_MS = 30 * 60_000;
/** The limit at the highest levels (`max`, `ultra`). */
export const AGENT_STALL_MAX_MS = 60 * 60_000;

/** How long a turn at this effort may be silent before the watchdog stops it, or null for no limit of its own. The effort
 *  is the session's, as the person picked it from the agent's own list (its model list's levels, or the ACP effort option's
 *  values), so the names are the agents' own: `minimal`, `low`, `medium`, `high`, `default` and any name not known here keep
 *  10 minutes; `xhigh` 30; `max` and `ultra` 60. `persistent` (Codex's: a turn may wait hours on its own clock) has none:
 *  the person's Stop still ends it at once, and a process that dies ends it by its exit, not by its silence. */
export function stallLimitFor(effort: string | undefined): number | null {
  switch (effort?.trim().toLowerCase()) {
    case "persistent":
      return null;
    case "max":
    case "ultra":
      return AGENT_STALL_MAX_MS;
    case "xhigh":
      return AGENT_STALL_XHIGH_MS;
    default:
      return AGENT_STALL_MS;
  }
}

/** What a steer came to (`AgentSession.steer`): `delivered`, the running turn took it (or the agent began a turn with it);
 *  `refused`, the agent took nothing (it can't steer now, or said it failed), so it waits for the next turn; `unclear`, no
 *  answer came (the call timed out, the link dropped): it may have reached the agent, so it is never sent again. */
export type SteerOutcome = "delivered" | "refused" | "unclear";
/** How long a cancel waits for the agent's `cancelled` before ending its group (S5 §7). */
export const AGENT_CANCEL_WAIT_MS = 5_000;
