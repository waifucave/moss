// The bot driver (plan §4 A, M3 "the turn loop"; spec §6.1, §6.3, §6.4, §6.7): lane D's `SessionDriver` for a bot's
// conversation and its side threads, over the embedded agent runtime (one Bun Worker per session, `embedded.ts`).
// Owner: lane A. Lane D's `BotService` gets one per session from `botDriverFactory` (its `DriverFactory`).
//
// * **One runtime per session.** A bot's chat lets it go after 15 idle minutes, keeping its instructions while the
//   cache lives. The session's input is a host prompt queue: each turn pushes the
//   message that starts it, and what folds in is pushed while the turn runs, so the runtime takes it after its next
//   tool call (agent SDK 0.0.44's fold, `fold.ts`). A push the runtime didn't fold before its turn ended runs as the
//   runtime's next turn, which the same host turn covers: the host turn ends once every push has been answered.
// * **The transcript is the runtime's own,** under the MOSS home, keyed by a backend id this driver keeps in
//   `<home>/sessions-runtime/<session>.json`; a new runtime (a restart, a rebuild) resumes it.
// * **The harness owns the system prompt** (prompt.ts): rebuilt at the first turn, after every compaction, and when the
//   cached prompt has expired (`cacheCold()`), each time by resuming the transcript under the new prompt. MCP servers
//   that change in between reach the conversation as a note at the next turn.
// * **The user's interrupt** stops the step at once: the runtime's turn is interrupted (its model call cancelled, a
//   running tool call cancelled and recorded interrupted), and what was pushed to fold but not yet taken is cleared
//   and carried into the next turn, ahead of the user's message.
// * **Before each tool call** the driver asks `mayAct()` (§6.4 fencing, §9.2 pause): while the pause switch holds the
//   session the call waits (`whenMayAct`), and once this computer stops running the bots it is refused. Then the
//   plugins' `tool.before` hooks run, then the approval check (`canUseTool`), then the call; `tool.after` after it.
// * **After each tool call** the next request waits while the pause holds (`PostToolUse`): the call is never cut off.
// * **Before each model turn** too (the runtime's `UserPromptSubmit`): a turn the runtime starts on its own, when a
//   background task finishes or is stopped and its notification comes in, waits while the pause holds the session, as
//   does an input about to fold in; the turn starts once the user resumes, and never on a computer that stopped
//   running the bot.
// * **The pause stops background work** (the owner's rule: the pause stops everything): once the switch says no, the
//   session's background shells and monitors are stopped through the runtime (`Query.stopTask`, by the host). Resuming
//   doesn't restart them; the runtime's own notification of each stop reaches the model once the user resumes.
// * **At each turn's end** the session lets go of its holds on every computer's screen (J's `releaseSession`); at the
//   session's end its terminals close (J's `TerminalRouter.closeSession`).
// * **Compaction:** `compact()` on the host's word (lane D's cache-timed or forced compaction), and the runtime's own
//   when the context fills mid-turn, recorded as `compaction` records; either way the harness blocks rebuild next.
// * **Usage:** each turn's `usage` sums its requests; `contextTokens` is the runtime's `context_tokens`, the last
//   main-loop request's whole prompt, cache included (lane D's ask).
// * **Records** are the inherited session events, projected from the runtime's frames by the core's projector: tool
//   calls and results, the reply, thinking and the streaming deltas (which the host never logs).
import { toolPreview } from "../../tool-preview";
import { addsToolsAtEnd } from "../search-loads";
import { junctionHint } from "./junction-hint";
import { runtimeStderrSink } from "./runtime-stderr";
import { constants as fsConstants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { open, unlink, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { reservedMcpServerNames } from "../../capabilities/names";
import { query as sdkQuery, requireBrand, type CanUseTool, type HookCallbackMatcher, type McpServerConfig, type Options, type Query, type SpawnClaudeCodeProcess } from "@waifucave/clover-agent-sdk";
import { runtimeGit } from "../../platform/git-program";
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import type { ToolWords } from "@waifucave/clover-agent-sdk";
import type { NetworkLease, SessionNetworkFacts } from "../../fence/session-network";
import type { EmbeddedPerCommand } from "../embedded";
import type { Caller, Level, Os, ReplyFile, TurnOrigin } from "@waifucave/moss-protocol";
import type { ReplyFilesDeps } from "../../sessions/reply-files";
import { remoteReadsFolder, withOwnRemoteReads } from "../../fence/sandbox-settings";
import { HOME_HELD_LINE, touchesScratchHome, type SessionMounts } from "../../mount/manager";
import { liveFolderOf } from "../../fence/live-mounts";
import { backgroundTaskIds, leftRunning, type MountWrites } from "../../mount/writes";
import { namedPaths, touchesLiveFolders } from "../../mount/grant-folders";
import { strictestLevel } from "../../contracts/approval-broker";
import { ContractError, type Unsubscribe } from "../../contracts/common";
import type { Compacted, SessionDriver, TurnControl, TurnEnd, TurnInput } from "../../contracts/session-host";
import type { BotSessionContext } from "../../bots/service";
import type { Clock } from "../../contracts/clock";
import { SystemClock } from "../../clock/system-clock";
import { writeJsonAtomic } from "../../sessions/atomic-file";
import { botChatCacheLife } from "../../sessions/cache-life";
import { createProjector, type Projector } from "../../projector";
import { ToolDisplays } from "../tool-display";
import { ToolApps, type AppSite, type McpAppsService } from "../../mcp-apps/service";
import type { PageCall } from "../../mcp-apps/again";
import type { UiResourceContent } from "../../mcp-apps/resource";
import { windowWords } from "../../mcp-apps/window-words";
import { clearQueuedInput, hostInputFoldedCount } from "../fold";
import { createHostPromptQueue, type HostPromptQueue } from "../prompt-queue";
import { rowForTag, testProviderNameFor, toolsRefusedFor } from "../provider-selection";
import { modelProviderKey } from "../model-plugins";
import { sessionKept } from "../session-kept";
import { MEMORY_GONE } from "../../agents/heard";
import { RUNTIME_NOTICE, RuntimeWarnings, runtimeWarningOf } from "../../agents/runtime-warnings";
import type { ResultFrame } from "../../projector/conversation";
import { classifyResult, earlyReason, RuntimeNeverUp } from "../../projector/errors";
import { failureWords } from "../../projector/failure-words";
import { NO_HOOKS, turnOutcomeOf, type HookSession, type TurnHooks } from "./hooks";
import { harnessPrompt, mcpChangesSince, mcpFingerprint, type PromptComputer, type PromptMcpServer } from "./prompt";
import { toolsLoadingNote, toolsNotAnsweredNote } from "./plugin-mcp";
import { botModelNames } from "./model-tool-names";
import type { AnswerMeter, SessionMeter } from "../../usage/answer-speed";
import type { TurnUsageEvent } from "../../usage/counter";
import { TurnCost } from "../../usage/turn-cost";
import { ToolCalls, type SessionToolCount } from "../../usage/tool-calls";
import { loadAgainMessage, type LoadsForgotten } from "../../approvals/tool-settings";
import { SUGGEST_NAME } from "../../registry/suggest";
import { closedPlaceLine, closedPlaceOf, privatePageLine, privatePageOf, type WayDeps } from "./closed-sign-ins";
import { RESOURCES_NAME } from "./mcp-resources";
import { withCardWaits } from "../../approvals/card-waits";
import { scriptWords } from "../script-words";
import { coreToolsServer, routedMcpServer, toolUseIdOf, type BotMcpServer, type CoreToolDef, type McpRunner } from "./servers";
import { actsOnScreen, endedByPause } from "./held-acts";
import { BackgroundChildren } from "./background";
import { withBackgroundStart } from "../../plugin-host/background";
import { aloneWords, copyWords, FORK_NAME, FROM_THE_CHAT, inACopy, NO_CHAT_HERE, notInACopy, TASK_WITHOUT_CHAT, taskWords, type CopiedChat, type CopyPoint } from "./copied-chat";
import { forkSaved } from "../../agents/saved-fork";
import { mossSessions } from "../sessions";
import { formatPageContext, formatTurnInput, ROUTINE_REPORT_FRAME, TASK_NOTIFICATION_FRAME, type AgentAbout } from "./input";
import { besideMessage, BOT_TURN_LINE } from "../../bots/basic-replies";
import { loadFailure } from "../../local-model/load-status";
import { onLocalSent } from "../../local-model/sent";
import { cutOffLine, INTO_YOUR_THREAD, NEW_WAY, ONLY_SENT, personLine, reactionInput } from "../../bots/messages/lines";
import { MESSAGE_TOOL, messageTools, pageLine, replyIdOf, TALKING_NAMES, TALKING_TOOLS, type PersonMessages } from "../../bots/messages/tools";
import { inOwnThread, ROUTINE_REPORT_OWN } from "../../bots/messages/ways";
import { WordsOfCall } from "../../bots/messages/writing";
import { botPageCalls, type PageCallDoors } from "./page-calls";
import { embeddedSessionOptions, fillProvider } from "./embedded-session";
import { mergedHooks } from "./hook-merge";
import { NAMESPACE_RE } from "@waifucave/moss-plugin-sdk";
import { GLOSSARY_TOOL_NAME, glossaryTool, type GlossaryDeps } from "./glossary";
import { GONE_BOT_TOOLS, GONE_OWN_THREAD, GONE_BUILTINS, GONE_TWINS, goneToolsHook, notInACopyHook } from "./gone-tools";
import { pluginLine, textInPrompt, textsWithLoad } from "./plugin-texts";
import { withFileIds } from "../../sessions/file-by-id";
import { GET_FILE_TOOL } from "../../sessions/get-file-tool";
import { APP_SCREENSHOT_TOOL } from "../../bots/app-screenshot";
import { FileFormStream, filesInWords, takeFileForms } from "../../bots/file-forms";
import { RUN_TOOL_NAME, isRunTool, hasOtherEngine, innerOfRunTool, namedEnvironment, otherToolItems, otherToolsOf, runToolDef, withInnerArguments, type OtherTool } from "../../tree/run-tool";
import { partsServe } from "./only-backends";
import { MISPLACED_SANDBOX_FLAG_REFUSAL, misplacedSandboxFlag, outsideSandboxFlagOf, windowsFileToolInput } from "../../approvals/bot-check";
import { openEnv } from "../../fence/open-env";
import { isOpenSandbox, openSandbox } from "../../fence/open-level";
import { BOT_KEY_PATHS, RUNTIME_STATE_STORES, RUNTIME_STATE_SUFFIXES, fenceSearchOutput, fileToolFenceRefusal, type FileFence } from "./file-fence";
import { secretReadPlaces, type Fence } from "../../contracts/fence";
import { runtimeDenyForms } from "../../fence/runtime-deny-forms";
import { personReadDenied, personReadFileRefusal, type PersonReadRules } from "../../fence/person-reads";
import { windowsDriveHint } from "../../fence/win-network-drive";
import { noNetworkHint } from "./network-hint";
import { TreeRouter, bashFailed, elsewhereHint, pluginPlace, shellModeOf, treeBashFailed, type ShellMode, type PluginRunsAt, type TreeRoute, type TreeRouteDeps } from "../../tree/route";
import { AttachmentBook } from "../../tree/computer-tools";
import { insideEnginePlace } from "../../tree/engine-places";
import { TreeDoor, treeResultText, type DoorTreeDeps, type RoutedCall, type RoutedOutcome, type TreeHandOffTools } from "../../tree/door";
import type { TreeToolResult, TreeTools } from "../../tree/tools";
import { mintHereJudge, type HereJudge, type HereJudgeOp } from "../../tree/here-judge";
import type { ShellGrantWatch } from "../../approvals/shell-grant-watch";
import { REQUEST_ACCESS_TOOL } from "../../approvals/request-access";
import { stoppedWritesOf, type StoppedCall, type StoppedWrites } from "../../approvals/stopped-writes";
import { blocking, count, during, point } from "../../loop-watch";

/** The runtime's built-in tools a bot's session is offered (spec §6.7). The runtime's own `SendMessage`, `ListAgents`,
 *  `TaskStop` and `Agent` are not: the core's take those names. Nor are `Skill` and `ToolSearch` (retired for
 *  `Glossary`), `NotebookEdit`, the task list, worktrees and plan mode (the coding agents'), `TaskOutput` (Read reads the output), or the web tools (the
 *  web plugin's), or the two for MCP resources (`McpResources` finds what our servers have). A tool a bot had before is answered with what to use instead (`gone-tools.ts`). */
export const BOT_BUILTIN_TOOLS: readonly string[] = [
  // On Windows the core serves Bash and PowerShell itself (`fence/win-shell-tools.ts`, the daemon's core tools): the
  // runtime has no Windows sandbox, so its own are left out here and the core's plain names take theirs.
  ...(process.platform === "win32" ? [] : ["Bash"]), "Read", "Write", "Edit", "Glob", "Grep", "AskUserQuestion",
  "Monitor",
];

/** What the runtime was given of the plugins' servers: each server's name and each of its tools with how it loads. A tool turned
 *  off, preloaded or put behind `Glossary` by the user's tool setting (§6.7) changes it, so the next turn opens the runtime
 *  again with the list as it is now (the agent SDK takes `mcpServers` only when a runtime opens). A tool's description is not in it,
 *  so a change of the session's level (a plugin's `moss/descriptionByLevel`) never reopens a runtime by itself. */
export function serversSignature(servers: readonly BotMcpServer[]): string {
  return ["moss_core", ...servers.filter((s) => s.server !== "moss_core").map((s) => `${s.server}\u0001${s.tools.map((t) => `${t.name}:${t.load ?? "on-demand"}`).sort().join("\u0002")}`)].sort().join("\u0000");
}

/** The built-ins that start on-demand (§6.7 [D]), with what `Glossary` says of them. */
export const ON_DEMAND_BUILTINS: readonly { name: string; description: string }[] = [
  { name: "Glob", description: "Find files by name pattern (\"**/*.ts\"), anywhere in the folder tree; the search runs in the environment that holds the files." },
  { name: "Grep", description: "Search file contents with a regular expression, anywhere in the folder tree; the search runs in the environment that holds the files." },
  { name: "Monitor", description: "Watch a command that keeps running (a log, a server, a build) and be told of each line it prints, as it happens." },
];

/** The core tools that start on-demand: what a bot doesn't need in an ordinary chat. Building a plugin, a picture of an app it built, making and changing
 *  bots, proposing a connector, and running a tool only another environment has. The rest are loaded: talking to others, asking, settings, routines, environments. */
export const ON_DEMAND_CORE_TOOLS: ReadonlySet<string> = new Set(["PluginInstall", "PluginStatus", "PluginValidate", "AppScreenshot", "MakeBot", "EditBot", SUGGEST_NAME, RESOURCES_NAME, REQUEST_ACCESS_TOOL, RUN_TOOL_NAME, GET_FILE_TOOL]);

/** The fields every hook and tool hook sees of a tool call. */
interface ToolUseInput { tool_name?: string; tool_input?: unknown; tool_use_id?: string; tool_response?: unknown }

/** What every bot's and agent's sandbox is, whatever the host gives: on, no unsandboxed command (a call's
 *  `dangerouslyDisableSandbox` is refused), and the paths to launchd closed (F8). Side threads, subagents and
 *  in-process agents never run a command unsandboxed (the owner's ruling). */
export const BOT_SANDBOX = { enabled: true, allowUnsandboxedCommands: false, denyLaunchServices: true } as const;

/** A bot-side session's sandbox (a bot, its side threads and routines, an in-process agent, MOSS's coding agent as a
 *  bot's child): the host's, with `BOT_SANDBOX` set last, and the runtime's file tools held to the same write roots as
 *  the shell (agent SDK 0.0.77's `filesystem.enforceWriteRootsInFileTools`: a Write, Edit or NotebookEdit outside them
 *  runs only on a `canUseTool` allow of that exact, link-free path; a hard-linked file is refused). Hard-link writes
 *  are never allowed here, whatever the host's settings say. Its deny lists go to the runtime spelled so that none can
 *  make its file-tool check refuse every path (`runtimeDenyForms`: a secret place macOS keeps MOSS out of, or a name
 *  under a file), each still denying the same place; `userHome` names the user's secret places. */
export function botSandbox(sandbox: SandboxSettingsConfig, o: { userHome?: string; os?: Os } = {}): SandboxSettingsConfig {
  const { allowHardLinkWrites: _never, ...filesystem } = sandbox.filesystem ?? {};
  const os: Os = o.os ?? (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");
  const forms = (paths: readonly string[] | undefined) => blocking("bot runtime: its sandbox's denied places", () => runtimeDenyForms(paths ?? [], { os, ...(o.userHome === undefined ? {} : { userHome: o.userHome }) }));
  return {
    ...sandbox,
    filesystem: {
      ...filesystem,
      ...(filesystem.denyRead === undefined ? {} : { denyRead: forms(filesystem.denyRead) }),
      ...(filesystem.denyWrite === undefined ? {} : { denyWrite: forms(filesystem.denyWrite) }),
      enforceWriteRootsInFileTools: true,
    },
    ...BOT_SANDBOX,
  };
}

/** A bot's own conversation with the user present: the same sandbox, except one command may leave it when the person
 *  approves it on its own card (lane C's outside-sandbox approval): the settings let the runtime honor a call's
 *  `dangerouslyDisableSandbox: true`, and the driver's PreToolUse hook plus the approval check card every such call
 *  before any allow rule or permission mode is consulted. Anything else keeps `BOT_SANDBOX`. */
export const BOT_CONVERSATION_SANDBOX = { ...BOT_SANDBOX, allowUnsandboxedCommands: true } as const;

/** What the driver's own PreToolUse hook answers a call carrying the run-outside-the-sandbox flag: `ask` for
 *  exactly `true` on a shell tool (the runtime handles a hook's ask before its own allow rules and permission mode,
 *  so the call always reaches the approval check and its card), `deny` for any other value present on one (never
 *  passed through unflagged), `deny` for the flag on any other tool but a plugin's or MCP server's (`mcp__…`: the
 *  field means nothing there), and nothing for a call that stays in the sandbox. */
export function outsideSandboxHookDecision(tool: string, input: unknown, o: { agentId?: string } = {}): { decision: "ask" | "deny"; reason: string } | undefined {
  if (misplacedSandboxFlag(tool, input)) {
    return { decision: "deny", reason: `${tool} was refused: ${MISPLACED_SANDBOX_FLAG_REFUSAL}.` };
  }
  const flag = outsideSandboxFlagOf(tool, input);
  if (flag === "off") return undefined;
  // A call made inside a subagent (the hook input's `agent_id`): its commands never leave the sandbox (spec: a subagent's
  // such call is refused with no card), whatever tool carries the flag.
  if (typeof o.agentId === "string" && o.agentId.length > 0) {
    return { decision: "deny", reason: `${tool} was refused: a subagent's commands always run in the sandbox; a command can't run outside it here. Run the command in the sandbox instead.` };
  }
  if (flag === "escape") {
    return { decision: "ask", reason: "This command asks to run outside the sandbox: the user approves each such command on its own card." };
  }
  return { decision: "deny", reason: "`dangerouslyDisableSandbox` must be either left out (to stay in the sandbox) or exactly true (to ask to leave it on a card); anything else is refused." };
}

/** The host's sandbox with the user's secret places (`SECRET_READ_PLACES`) in its `denyRead`, when the session's file
 *  fence knows the user's home: the runtime then refuses them to Read, leaves them out of Grep's and Glob's scans
 *  (index-q1vv1628.js: read.ts asserts the session sandbox's `denyRead`; grep.ts and glob.ts filter by it), and the
 *  sandboxed shell can't read them (Seatbelt `(deny file-read* …)`). */
export function withSecretReads(sandbox: SandboxSettingsConfig | undefined, fence: Pick<FileFence, "userHome" | "os"> | undefined): SandboxSettingsConfig {
  const base = sandbox ?? {};
  if (fence?.userHome === undefined) return base;
  const os = fence.os ?? (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");
  const places = secretReadPlaces(os, fence.userHome).map((p) => p.path);
  return { ...base, filesystem: { ...(base.filesystem ?? {}), denyRead: [...new Set([...(base.filesystem?.denyRead ?? []), ...places])] } };
}

/** The host's sandbox with the MOSS home's key places (`BOT_KEY_PATHS`: credentials, the runtimes, the runtime's
 *  checkpoint store and image copies, …) in its `denyRead` too, when the session's file fence knows the home: the
 *  sandboxed shell can't read them either, as the file tools can't (`botReadDenied`). */
export function withBotKeyReads(sandbox: SandboxSettingsConfig, fence: Pick<FileFence, "home"> | undefined): SandboxSettingsConfig {
  if (fence?.home === undefined) return sandbox;
  // The key places, and the runtime's per-session state files beside its transcripts (`RUNTIME_STATE_SUFFIXES`), by glob.
  const keys = [...BOT_KEY_PATHS.map((rel) => join(fence.home, ...rel)),
    ...RUNTIME_STATE_STORES.flatMap((rel) => RUNTIME_STATE_SUFFIXES.map((suffix) => join(fence.home, ...rel, "**", `*${suffix}`)))];
  return { ...sandbox, filesystem: { ...(sandbox.filesystem ?? {}), denyRead: [...new Set([...(sandbox.filesystem?.denyRead ?? []), ...keys])] } };
}

/** The daemon's fence for a bot's own Read, Glob and Grep: lane C's fence as the session meets it (`forCaller`), so
 *  inside the MOSS home only its own folders are readable (`fileToolFenceRefusal`). */
/** Lane XC: what another computer's tree call gave back, as the model reads a tool's result: the runtime's own shapes
 *  where there is one (Bash's output, Glob's paths one per line, Grep's `path:line:text`), the reason for an error. */
/** The agent runtime's own line (0.0.89 and later, Linux) for the write roots its walk couldn't finish this command. */
const RUNTIME_DROPPED = /\[sandbox\] not writable this run, too large to check for protected paths[^\n]*?\):\s*([^\n]+)/;

/** A Bash result the runtime marked with the roots it dropped this command (on a big home, the largest folders): the
 *  same in plain words after it (the owner's ruling, 2026-11-27: the bot is told), so the bot knows to use Write or Edit
 *  there rather than retry. Undefined when the result has no such line. */
export function droppedRootsNote(response: unknown): unknown {
  const text = typeof response === "string" ? response : response !== null && typeof response === "object" ? String((response as Record<string, unknown>).stderr ?? "") : "";
  const note = droppedRootsLine(text);
  if (note === undefined) return undefined;
  if (typeof response === "string") return `${response}\n${note}`;
  const r = response as Record<string, unknown>;
  return { ...r, stderr: `${String(r.stderr ?? "").replace(/\n+$/, "")}\n${note}` };
}

/** The plain-words line alone (`droppedRootsNote` appends it to a result; a failed command's text is the runtime's own, so
 *  there the line goes to the model as the call's added context). Undefined when the text has no such line. */
export function droppedRootsLine(text: string): string | undefined {
  const m = RUNTIME_DROPPED.exec(text);
  if (m === null) return undefined;
  const roots = m[1]!.split(",").map((s) => s.trim()).filter((s) => s !== "").slice(0, 20);
  const shown = roots.map((r) => r.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?").slice(0, 200)).join(", ");
  return `[MOSS] This environment's sandbox couldn't finish checking ${shown}${roots.length === 20 ? " (and more)" : ""} in time, so shell commands can't write there this time; Write and Edit still can.`;
}

/** The write roots the runtime left out of one command's sandbox and ran the command anyway (agent runtime 0.0.106's
 *  `RunCommandResult.writeRootsLeftOut`, in Bash's note: `[sandbox: left out of this command's writable folders (read-only
 *  to it): <path> (<why>), ...]`). The host gets only the tool's text, so the note is what is read. */
const RUNTIME_LEFT_OUT = /\[sandbox: left out of this command's writable folders \(read-only to it\): ([^\n]+)\]/;
const LEFT_OUT_REASONS: Record<string, "missing" | "appeared" | "not-a-folder" | "too-many-mounts"> = {
  "not there, and it could not be made": "missing",
  "it appeared from elsewhere while the sandbox was drawn": "appeared",
  "not a folder": "not-a-folder",
  // 0.0.111: roots left out so the command's sandbox fits its limit (bubblewrap's arguments, Seatbelt's path filters).
  "too many protected paths for one command's sandbox": "too-many-mounts",
};

/** The roots a Bash result says were left out of its command's sandbox, with the runtime's reason; none when it says nothing. */
export function writeRootsLeftOut(response: unknown): { path: string; reason: "missing" | "appeared" | "not-a-folder" | "too-many-mounts" }[] {
  const text = typeof response === "string" ? response : response !== null && typeof response === "object" ? [(response as Record<string, unknown>).stdout, (response as Record<string, unknown>).stderr].map((x) => (typeof x === "string" ? x : "")).join("\n") : "";
  const m = RUNTIME_LEFT_OUT.exec(text);
  if (m === null) return [];
  const out: { path: string; reason: "missing" | "appeared" | "not-a-folder" | "too-many-mounts" }[] = [];
  for (const item of m[1]!.matchAll(/(.+?) \((not there, and it could not be made|it appeared from elsewhere while the sandbox was drawn|not a folder|too many protected paths for one command's sandbox)\)(?:, |$)/g)) {
    out.push({ path: item[1]!.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?").slice(0, 300), reason: LEFT_OUT_REASONS[item[2]!]! });
    if (out.length === 20) break;
  }
  return out;
}

/** The write roots Bash's note says `allowWriteWithin` did not re-open (`[sandbox: allowWriteWithin did not re-open: <path> (<why>), …; they stay read-only]`): a root
 *  under a write deny of the runtime's own (its home floor) that stays read-only to the command, which still ran. The list as the note gives it, cleaned and capped; empty when the result has no such note. */
export function writeRootsNotReopened(response: unknown): string {
  const text = typeof response === "string" ? response : response !== null && typeof response === "object" ? [(response as Record<string, unknown>).stdout, (response as Record<string, unknown>).stderr].map((x) => (typeof x === "string" ? x : "")).join("\n") : "";
  const m = /\[sandbox: allowWriteWithin did not re-open: ([^\n]+?); they stay read-only\]/.exec(text);
  return m === null ? "" : m[1]!.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?").slice(0, 600);
}

/** The write roots Bash's note says a write deny keeps read-only to the command (agent runtime 0.0.107, `RunCommandResult.writeRootsReadOnly`:
 *  `[sandbox: named writable but read-only to this command (a write deny covers it): <path> (<why>), …]`). The list as the note gives it, cleaned and capped; empty when the result has no such note. */
export function writeRootsReadOnly(response: unknown): string {
  const text = typeof response === "string" ? response : response !== null && typeof response === "object" ? [(response as Record<string, unknown>).stdout, (response as Record<string, unknown>).stderr].map((x) => (typeof x === "string" ? x : "")).join("\n") : "";
  const m = /\[sandbox: named writable but read-only to this command \(a write deny covers it\): ([^\n]+)\]/.exec(text);
  return m === null ? "" : m[1]!.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?").slice(0, 600);
}

export function botFileFence(fence: Pick<Fence, "forCaller">, home: string, os?: Os, userHome?: string): (ctx: BotSessionContext) => FileFence {
  return (ctx) => {
    const own = fence.forCaller(ctx.caller);
    // The roots the session was granted (its policy's writes, a person's grants among them): on Windows a share is read
    // only inside one of these (`windowsPathRefused`, lane WS8).
    const roots = () => { try { return own.policy().allowWrite; } catch { return []; } };
    return { check: (op) => own.check(op), home, roots, ...(os === undefined ? {} : { os }), ...(userHome === undefined ? {} : { userHome }) };
  };
}

/** A session on the model MOSS runs itself (`local-model/`): a short prompt and a few tools in place of the harness's. Its
 *  transcript is never kept on disk: each runtime it opens starts from the last few messages of the conversation. */
export interface SmallSession {
  /** Asked for at each runtime it opens: what the conversation said before is in it. */
  prompt(ctx: BotSessionContext): string;
  /** The runtime's own tools it has, and their words. */
  tools: readonly string[];
  toolWords: Readonly<Record<string, ToolWords>>;
  coreTools: ReadonlySet<string>;
  /** One of those as it is told of it. */
  coreWords(tool: CoreToolDef): CoreToolDef;
  /** What stands in its message for a picture the person attached: the `n`th of it, the file at `path`. */
  picture(n: number, path: string): string;
  /** How full its context may get before the next turn starts it anew, in tokens. */
  renewAt: number;
  /** A tool's result cut to what it can take; undefined: it fits. */
  fitted(text: unknown): string | undefined;
}

export interface BotDriverDeps {
  countTool?: SessionToolCount;
  /** Times the model's answers (usage/answer-speed.ts). */
  meter?: SessionMeter;
  /** Set for the local model's driver alone. */
  small?: SmallSession;
  execTool?(bot: string): boolean;
  /** Whether the bot sets routines by itself (its own switch; on where nobody says): its instructions say so, and it is opened anew when that changes. */
  setsRoutines?(bot: string): boolean;
  /** The MOSS home: this driver's state; the runtime's own home (`MOSS_HOME`) and its transcripts are its store home under it (`storeHomeFor`). */
  home: string;
  profile?: string;
  /** The embedded runtime's spawn hook (`createEmbeddedSessionHost().spawn`), with the session's per-command sandbox
   *  when it has one. */
  spawn: (options: Parameters<SpawnClaudeCodeProcess>[0], perCommand?: EmbeddedPerCommand) => ReturnType<SpawnClaudeCodeProcess>;
  /** Lane XC: the per-command sandbox of a bot's own session's shell (`mount/command-sandbox.ts`), or undefined when
   *  this computer hands no command a mount (macOS until the runtime can re-open a write inside a plain deny; any OS
   *  with no per-command mount support). `base` is the session's settings as its runtime has them; the answer is drawn
   *  after this call's PreToolUse (`mounts.before`). */
  commandSandbox?: (session: { id: string; scratch: string; bot?: string; stop?: () => void }, base: () => SandboxSettingsConfig, network?: SessionNetworkFacts) => {
    sandboxFor: NonNullable<EmbeddedPerCommand["sandboxFor"]>;
    /** The runtime's `sandboxForEnded`: once per answer, with that very answer, when its spawn is over. */
    ended?: (settings: object) => void;
    end(reason: string): void;
  } | undefined;
  /** Linux: the session's ONE private network namespace for its commands' loopback (`fence/session-network.ts`, the owner's decision of
   *  2 December 2026): a command's server is reached by the next command of the session. Its launcher goes into the runtime's sandbox
   *  for every session this driver runs (a bot's conversation and its side threads). Undefined (no bubblewrap or `nsenter`, another
   *  system, an older runtime): each command keeps a network namespace of its own, as before. */
  localNetwork?: { open(session: string, owner?: unknown): Promise<{ readonly launcher: unknown; readonly identities?: SessionNetworkFacts["identities"] } | undefined>; close(session: string, owner?: unknown): void };
  /** macOS: the process holder (`EmbeddedSessionDeps.processHolder`); default, the one beside the daemon. */
  processHolder?: string;
  /** The read rules the person wrote (`fence/person-reads.ts`), as they bind this session now: read at each turn's
   *  start, like the sandbox. They reach the runtime as the person's own (its managed tier), so a rule of theirs is
   *  never one MOSS can re-open, and a change reopens the runtime. A reader that throws fails the turn; `livePersonReads` never does: a settings file that
   *  can't be read keeps the last good rules, and with none says so (`PersonReadRules.unreadable`: the person is told and
   *  the prompt says the rules are not followed), never "no rules" in silence. */
  readRules?(): PersonReadRules | undefined;
  /** Test seam: the agent SDK's `query`. */
  query?: typeof sdkQuery;
  /** The drop (the owner's ask on 14c): the plugins folder, and who made a new folder there. A bot's own session's shell
   *  call is compared before and after: each top-level name that appeared in between is that bot's
   *  (`PluginFolders.dropped`), so the registry's read names it as the builder. A name made after the call returned
   *  (a background command) isn't attributed: it is an ordinary found plugin. */
  pluginDrops?: { folder: string; dropped(name: string, bot: string): void };
  /** The approval check for a session's tool calls (lanes B and C's broker, through the approval bridge). */
  canUseTool(ctx: BotSessionContext, origin: () => TurnOrigin | undefined): CanUseTool;
  /** The device line due before a user's message (`sessions/device-line.ts`); undefined when none is due. */
  deviceLine?(ctx: BotSessionContext, input: TurnInput): string | undefined;
  /** What is known of an agent whose message or report comes in: its title and environment. */
  aboutAgent?(session: string): AgentAbout | undefined;
  /** The session's conversation as MOSS keeps it (`agents/heard.ts`), for a runtime that begins without a record of its own. Undefined: nothing
   *  was said in it yet. */
  kept?(ctx: BotSessionContext): string | undefined;
  /** The bots' own conversations open here, by session: what a run that begins as a copy of one asks (`BotSessionContext.copyOf`). `botDriverFactory` keeps it. */
  chats?: Map<string, { copyBase(): Promise<CopiedChat | undefined>; copyOver(): void }>;
  /** The doors of a page a bot's tool drew before MOSS started again (`McpAppsDeps.again`), by session: its session's own, as for a page drawn now. `botDriverFactory` keeps it. */
  pagesAgain?: Map<string, (callId: string, call: PageCall) => Promise<AppSite | undefined>>;
  /** A session's reply-file checks for its `send_file` tool (`sessions/reply-files.ts`); without it the tool is not offered. */
  replyFiles?(ctx: BotSessionContext): ReplyFilesDeps | undefined;
  /** `get_file` for a session (`sessions/get-file-tool.ts`). */
  getFile?(ctx: BotSessionContext, elsewhere: () => boolean): CoreToolDef | undefined;
  /** Records the files one `send_file` call showed, in that session's conversation. */
  recordReplyFiles?(sessionId: string, files: readonly ReplyFile[], caption?: string, sent?: { of?: string; replyTo?: string }): boolean | Promise<boolean>;
  /** A bot's own conversation: what the bot writes stays its own, and it messages the person with a tool (`bots/messages/`). Left out, with the local model,
   *  and with a model that takes no tools: what it writes is what the person reads, as it was. */
  messages?: PersonMessages;
  /** What the conversation saw, for the approvals (lane C's `SeenUrls`: a page whose address came from the user or a
   *  search hit runs without asking, a few a user's turn): each new turn's start (never a fold) with the origin the
   *  host gave it, each input as it arrived (folds too), and each tool's result as the tool returned it, before any
   *  plugin's hook changed it. */
  observe?: {
    turn?(ctx: BotSessionContext, origin: TurnOrigin): void;
    input?(ctx: BotSessionContext, input: TurnInput): void;
    toolResult?(ctx: BotSessionContext, tool: string, response: unknown, input?: unknown): void;
    /** How many background commands and monitors the session's runtime runs now, at each change (0 when it closes):
     *  lane C's link-race interim (a file tool's write inside the shell's folders isn't contained while one runs). */
    tasks?(ctx: BotSessionContext, live: number): void;
  };
  /** The core tools the session gets: lane D's `SendMessage` and `ListAgents` (`BotSide.tools`), lane K's `Agent` and
   *  `TaskStop` (`agentToolDefs`), and `Glossary`. Read at each build. */
  settingsGranted?(ctx: BotSessionContext): boolean;
  personZone?(): string;
  coreTools?(ctx: BotSessionContext, origin: () => TurnOrigin | undefined, started?: () => TurnInput | undefined): readonly CoreToolDef[];
  /** The plugins' MCP servers for this session (lanes B and D's host, J's placement), and lane J's router
   *  (`ComputerNode.mcp`), which runs each call where its server is. */
  /** `settled`: waits (briefly) for the first listing of a server just installed or enabled, so the turn that starts
   *  right after sees its tools (`PluginMcp.settled`). Answers the names of the plugins the turn goes on without an answer from. */
  mcp?: { servers(ctx: BotSessionContext, o?: { oneHome?: boolean }): readonly BotMcpServer[]; runner: McpRunner;
    /** The tools only other computers have (`PluginMcp.remoteOnly`), for an attached session's `Glossary` and `run_tool`. */
    remoteOnly?(ctx: BotSessionContext): readonly BotMcpServer[];
    /** The session's approval level now (a routine's, else its computer's): told to a plugin's server in each call's
     *  `_meta` (`moss/level`). Left out: calls carry none. */
    level?(ctx: BotSessionContext): Level | undefined; settled?(signal: AbortSignal | undefined, ctx: BotSessionContext): Promise<readonly string[] | void>;
    /** What a plugin that is on still waits for, in words (`registry/waits.ts`), for `Glossary`; `ask` shows the person its sign-in here. */
    waiting?(ctx: BotSessionContext, pluginId: string, ask: boolean): string | undefined;
    /** The plugins whose tools aren't listed yet, after a short wait (`stillAfterWait`), for `Glossary`. */
    starting?(ctx: BotSessionContext): Promise<readonly { id: string; name: string }[]>;
    /** The tools turned off since a session loaded them (`LoadsForgotten`): the bot loads them again before it calls them. */
    loads?: Pick<LoadsForgotten, "loaded" | "mustLoad">;
    /** The bundled plugins the first turn went ahead without, still unlisted, handed out once (`PluginMcp.takeFirstTurnLeft`). */
    takeFirstTurnLeft?(): readonly string[];
    /** MCP Apps: every tool of a server with the page it names (even an app-only one), and `resources/read` of a page on the
     *  connection that serves the tool (`PluginMcp.uiTools`, `readUi`). */
    ui?: { tools(server: string, tool: string): { name: string; ui?: { resourceUri?: string; visibility: readonly ("model" | "app")[] } }[]; read(server: string, tool: string, uri: string, as: Caller, o?: { signal?: AbortSignal }): Promise<UiResourceContent[]> } };
  /** MCP Apps (`mcp-apps/`): a plugin tool that names a page gets it bound here, under the session and the call. */
  mcpApps?: McpAppsService;
  /** What the model plugins give a session on `provider` now (`modelProviderKey`: its catalog rows and how its adapter
   *  is served, or `absent`). The runtime takes them only when it opens, so a change for the bot's own provider reopens
   *  it at the next turn; another provider's change never does. Default: `modelProviderKey`. */
  modelCatalogKey?(provider: string): string;
  /** Lane J's holds (`ComputerNode.holds`): the session lets go of them at each turn's end. */
  holds?: { releaseSession(session: string): Promise<number> | number };
  /** Lane J's terminals (`ComputerNode.terminals`): the session's close at its end. */
  terminals?: { closeSession(session: string): Promise<number> | number };
  /** The other computers' live folders in the session's shell (lane XC's engine slice 1, `mount/manager.ts`): made
   *  before each Bash command that runs here, the once-told line for a computer whose folder can't be had added to its
   *  result, and let go when the session stops. Without it no live folder, as before. */
  mounts?: SessionMounts;
  /** Writes through those live folders (lane XC's slice 3, `mount/writes.ts`): grants asked before a command that runs
   *  here, let go after it with the note on refused changes. Off until the runtime's per-command callback exists. */
  mountWrites?: Pick<MountWrites, "before" | "after" | "dropSession"> & Partial<Pick<MountWrites, "tasksNow">>;
  /** The folder tree (lane XC, `tree/route.ts`): a call on a tree path this computer holds runs on its real path; one
   *  on another computer's goes there. Without it every call is the runtime's own, as before. */
  tree?: DoorTreeDeps & {
    /** How this session's calls pick their computer (`tree/route.ts` `ShellMode`), held in memory. Left out, the session's
     *  recorded mode (`BotSessionContext.shellMode`: absent or unknown is `by-folder`). */
    shell?: ShellMode;
    /** This computer's own bot check for what a call through the tree reads or writes on THIS computer's disk (a cp or
     *  mv with one end here): the session's file tools' judgement of each path (approvals/bot-check.ts
     *  `botPathsJudge`). Without it, nothing of such a call touches this disk (the holder refuses an unjudged session). */
    judgeHere?: (ctx: BotSessionContext, origin: () => TurnOrigin | undefined, signal?: AbortSignal) => (op: HereJudgeOp) => Promise<void>;
  };
  /** The plugin registry, for `Glossary`'s skills, agent definitions, plugins and points. */
  registry?: GlossaryDeps["registry"];
  /** The plugins' hooks (`pluginHooks`); none without it. */
  hooks?: TurnHooks;
  /** The computers for the devices block (lane J's registry). */
  computers?(): readonly PromptComputer[];
  /** The lease epoch the calls are made under (§6.4); 0 outside a lease. */
  epoch?(): number;
  /** Fills what a real model needs (the provider, the credential broker, the model plugins' adapters) into a
   *  session's options; the daemon's. A `winter-test/*` model needs nothing. */
  provider?(model: string, options: Options, ctx: BotSessionContext): void | Promise<void>;
  /** The Bash sandbox, read at each turn start (a change reopens the runtime); the runtime's default floor when left
   *  out. Given, it must answer: undefined or a throw fails the turn, never "floor only". Whatever it says, a bot's
   *  commands run sandboxed (`BOT_SANDBOX`). */
  sandbox?(ctx: BotSessionContext): SandboxSettingsConfig | undefined;
  /** Whether the session works with no sandbox at its level now (`fence/open-level.ts`), asked at each call: then `sandbox` answers `openSandbox()` too. */
  open?(ctx: BotSessionContext): boolean;
  /** Whether that level judges risk (`judgesAt`): each command, and a file tool on a place kept for keys or run later, then goes through the check. */
  judges?(ctx: BotSessionContext): boolean;
  /** Made ready for `sandbox` off the event loop (its look for repositories), awaited at each turn start before it is
   *  read, so the read walks nothing on the loop. It never fails the turn: a draw with nothing ready looks itself. */
  sandboxReady?(ctx: BotSessionContext): Promise<void>;
  /** The folders a bot's shell was given with no card at fully automatic (`approvals/shell-grant-watch.ts`): told when the sandbox
   *  is drawn and when a turn ends, and asked before each shell command whether one of them stopped counting (the level went
   *  down mid-turn): that command doesn't run, and the runtime's turn ends so the next one opens under the narrower sandbox. */
  shellGrants?: ShellGrantWatch;
  /** A shell command the sandbox stopped at a folder: asked for by MOSS itself, the turn going on once it is open (`approvals/stopped-writes.ts`). One per session. */
  stoppedWrites?: (ctx: BotSessionContext, origin: () => TurnOrigin | undefined) => StoppedWrites;
  /** The fence for the session's own Read, Glob and Grep (`fileToolFenceRefusal`): the MOSS home's default-deny, as
   *  its Bash meets it in `sandbox`. None without it. */
  fileFence?(ctx: BotSessionContext): FileFence | undefined;
  /** Extra environment for the runtime (never secrets). */
  env?: Record<string, string>;
  /** How long `stop` waits for the runtime to end. */
  stopGraceMs?: number;
  /** A test can move just the clock for a chat's rest, or shorten it. */
  rest?: { clock: Pick<Clock, "setTimeout" | "clearTimeout">; ms?: number };
  /** How often a session with background tasks looks at the pause (`PAUSE_POLL_MS`); a test's seam. */
  pausePollMs?: number;
  /** How long a tool call waits for the pause to lift before it's refused (`TOOL_HOLD_MS`); a test's seam. */
  toolHoldMs?: number;
  log?(line: string): void;
}

/** A background task of the runtime's as the state file keeps it: its id, and what it runs (the model's own words for it,
 *  bounded). */
interface KeptTask { id: string; what: string }

/** At most this many tasks are kept in the state file, running or cut off (the newest). */
const KEPT_TASKS_MAX = 32;

/** Whether a frame of the runtime's (the session's own thread) shows that the push its current turn started from is in
 *  its conversation. The runtime writes a turn's user entry before the turn's first request (agent runtime 0.0.107,
 *  `engine.ts`: `recordUser`, then the round loop) and sends nothing between the two, so the first model frame (a stream
 *  event, an assistant message, a tool result) comes after it; so does the turn's `result`, unless a `UserPromptSubmit`
 *  hook stopped the prompt (`hook_stopped`), which never enters the history. A built-in command (`/compact`) runs with
 *  no user entry and still ends in a plain `result`: it was taken, it ran. */
export function takesTurnInput(msg: Record<string, unknown>): boolean {
  if (msg.type === "assistant" || msg.type === "stream_event" || msg.type === "user") return true;
  return msg.type === "result" && msg.terminal_reason !== "hook_stopped";
}

/** Whether a frame of the session's own thread says that its provider has the request of this generation: the runtime's word for it (`request_sent`,
 *  agent SDK 0.0.172), which comes as a good answer begins; else, with an older runtime too, the first of the answer. A refusal with a status is an
 *  answer as well (`statuses`), whether the request is then sent again or the turn ends. A request that got no answer of any kind says nothing here.
 *  The frames of a compaction's or the reviewer's request never come. */
export function saysSent(msg: Record<string, unknown>, statuses = true): boolean {
  if (msg.type === "stream_event") return true;
  if (msg.type === "assistant") return msg.error === undefined || msg.error === null;
  if (msg.type === "system") return msg.subtype === "request_sent" || msg.subtype === "model_refusal_no_fallback" || (statuses && msg.subtype === "api_retry" && typeof msg.error_status === "number");
  return statuses && msg.type === "result" && typeof msg.api_error_status === "number";
}

/** The persisted half of a session's runtime: the transcript's id; the background tasks its runtime runs (written as each
 *  starts and ends, so an engine that stops or crashes leaves them on disk); and those a runtime that went away took with
 *  it, which the bot is told of at its next turn (`cutTasksNote`), once. */
interface DriverState { backendSessionId: string; /** The conversation knows that what the bot writes is its own thread (`NEW_WAY`). */ ownThread?: true; tasks?: KeptTask[]; cut?: KeptTask[]; /** The plugin texts the conversation has had (`textKeyOf`). */ texts?: string[] }

function keptTasks(v: unknown): KeptTask[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((t): t is KeptTask => typeof t === "object" && t !== null && typeof (t as KeptTask).id === "string" && typeof (t as KeptTask).what === "string")
    .slice(-KEPT_TASKS_MAX).map((t) => ({ id: t.id.slice(0, 200), what: t.what.slice(0, 300) }));
  return out.length === 0 ? undefined : out;
}

/** What the bot is told of the background tasks its runtime took with it when it went away (MOSS stopped, or the runtime
 *  ended or restarted): they no longer run, and nothing restarts them. */
export function cutTasksNote(cut: readonly KeptTask[]): string {
  const lines = cut.map((t) => `- ${t.id}: ${t.what.replace(/[\r\n]+/g, " ")}`);
  return `${cut.length === 1 ? "This background task of yours was" : "These background tasks of yours were"} cut off when your runtime stopped (MOSS stopped or restarted, or the runtime ended), and no longer ${cut.length === 1 ? "runs" : "run"}. MOSS also starts your runtime anew when what your commands may use changes: a folder or a plugin added or removed, or a setting. Nothing restarts ${cut.length === 1 ? "it" : "them"}: start ${cut.length === 1 ? "it" : "them"} again if you still need ${cut.length === 1 ? "it" : "them"}.\n${lines.join("\n")}`;
}

/** What the driver pushes to its runtime: the text, and which of the host turn's inputs it is (`TurnControl.inputsTaken`:
 *  1 the turn's own, then each fold in the order `onFold` gave them); none for the driver's own (a core tool's note). */
interface Push {
  text: string;
  index?: number;
  /** Called once, when the runtime has it in its conversation. */
  onTaken?: () => void;
}

/** One host turn's inputs (`TurnControl.inputsTaken`): how many `onFold` gave, which the runtime has taken, and how many
 *  of them, from the first on, the host has been told of. What the host is never told was taken it puts back in line at
 *  the turn's end (and at a restart), in order: so nothing the driver gave up on lives only in its memory. */
interface InputBook {
  ctl: TurnControl;
  /** Inputs given so far: the turn's own is 1. */
  given: number;
  taken: Set<number>;
  /** The first `told` inputs are taken, and the host was told so. */
  told: number;
  /** Those the host was told went out to the model (`TurnControl.inputsSent`). */
  sent: Set<number>;
  /** The host turn is over (its `turn` returned): what comes now is the host's to put back in line. */
  closed: boolean;
  /** Folds through their hooks while no runtime turn of this host turn ran (between two of them): pushed after the next
   *  one's start, or, when none comes, left to the host. */
  waiting: Push[];
}

/** One running runtime turn of a host turn. */
interface RunningTurn {
  ctl: TurnControl;
  book: InputBook;
  inc: Incarnation;
  /** Pushes not yet answered: the first, and each one folded in that the runtime hasn't taken. */
  owed: number;
  /** What was pushed to fold in and not yet taken, oldest first. */
  unfolded: Push[];
  usage: { inputTokens: number; outputTokens: number; contextTokens?: number };
  text?: string;
  interrupted: boolean;
  /** The push the runtime's current turn started from (the first, then each one it ran as a turn of its own). */
  start: Push;
  /** Why the pause hold blocked the turn's start (the session ended, or the lease went): it ends `stopped`. */
  heldOff?: string;
  offAbort: () => void;
  /** The last record a `message.out` hook holds back; the turn ends after it. */
  pending?: Promise<void>;
  /** Whether `start` is in the runtime's conversation yet (`takesTurnInput`). */
  startTaken: boolean;
  /** `start` came from `unfolded` (a push the runtime runs as a turn of its own): until it is taken, a clear may still
   *  drop it, and then no turn of it comes. */
  startQueued: boolean;
  /** Turns of the runtime's own (a background task's notification) that started while this one waited to: their frames
   *  take nothing of this turn's and their results end nothing of it (`#promptHold`). */
  foreign: number;
  /** The runtime makes the conversation shorter: the request that is out is its own, not this turn's. */
  compacting?: boolean;
  finish(end: TurnEnd): void;
  ended: boolean;
}

/** One runtime's lifetime as its hooks see it: `closing` from the moment its close begins, never cleared: "reopen" when
 *  a new runtime takes over the same session, "end" when the session stops or its runtime is let go. */
export interface IncarnationLife {
  closing: false | "reopen" | "end";
}

interface Incarnation {
  toolCalls?: ToolCalls;
  meter?: AnswerMeter;
  /** What its turns use and cost. */
  cost?: TurnCost;
  names: ReturnType<typeof botModelNames>;
  query: Query;
  life: IncarnationLife;
  /** What this incarnation's plugin tool results showed, waiting for their `tool_result` (`ToolDisplays`). */
  displays: ToolDisplays;
  /** The pages their calls named, waiting for the same (`ToolApps`). */
  apps: ToolApps;
  queue: HostPromptQueue;
  abort: AbortController;
  projector: Projector;
  pump: Promise<void>;
  closed: boolean;
  /** It was opened to go on with the session's saved conversation. */
  resumed: boolean;
  /** The runtime's background tasks (shells, monitors) still running, by task id. */
  tasks: Set<string>;
  /** Tasks that ended, in the runtime's order, not yet handed to the host (`#promptHold`, `ctx.wake`). */
  ended: TaskWake[];
  /** Wakes for the runtime's own turns `#promptHold` ended: each goes to the host once that turn's result is in, so
   *  the turn the host starts never takes the ended one's result for its own. */
  wakes: TaskWake[];
  /** Task ids a stop is under way for. */
  stopping: Set<string>;
  /** What each task the runtime started runs (its `task_started` description), by task id. */
  taskWhat: Map<string, string>;
  /** Looks at the pause while `tasks` isn't empty. */
  taskWatch?: ReturnType<typeof setInterval>;
}

/** A background task of the session's runtime that ended (lane D's `BotSessionContext.wake`). */
export interface TaskWake {
  task: string;
  /** How it ended; `event` for a monitor's event, the task still running. */
  status: "completed" | "failed" | "stopped" | "event";
  text: string;
}

/** The wake for the runtime's own turn: the ended task its notification names (by `<task-id>`), else read from the
 *  notification itself (a monitor's event has no ending of its own). Never another task's. */
function wakeFor(prompt: string, ended: TaskWake[]): TaskWake {
  const field = (tag: string) => new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(prompt)?.[1];
  const id = field("task-id");
  if (id !== undefined) {
    const i = ended.findIndex((e) => e.task === id);
    if (i >= 0) return ended.splice(i, 1)[0]!;
  }
  const raw = field("status");
  const status: TaskWake["status"] = raw === "failed" ? "failed" : raw === "stopped" || raw === "killed" ? "stopped" : raw === "completed" ? "completed" : "event";
  const event = /<event>([\s\S]*?)<\/event>/.exec(prompt)?.[1];
  const text = [field("summary"), event].filter((x): x is string => x !== undefined && x !== "").join("\n");
  return { task: id ?? "unknown", status, text: text !== "" ? text : prompt };
}

/** The session's context, with lane D's `wake` where the host has it: the runtime's own notification turn is handed to
 *  the host as input instead of running unseen. */
type WakeContext = BotSessionContext & { wake?(w: TaskWake): unknown };

/** How long the tool hook may run (seconds): a call the pause holds waits inside it (`TOOL_HOLD_MS`). */
const TOOL_HOOK_TIMEOUT_S = 3600;
/** The test-build define (scripts/build-daemon.ts): `false` in a release build, a label in a test build, undeclared from
 *  source. */
declare const __MOSS_TEST_BUILD__: string | false | undefined;
/** The longest answer the hand-off gives (agent SDK 0.0.87's `toolOutputReplacement` bound). */
const TREE_ANSWER_MAX = 100_000;
/** The most calls marked for the hand-off at once (lane XC): far above a turn's concurrent calls. */
const REMOTE_MARKS_MAX = 256;
/** The largest picture or PDF a Read brings from another computer: the largest source the runtime's own Read still
 *  shrinks to what a model takes (agent runtime tools/read.ts and image-prep, `IMAGE_MAX_INPUT_BYTES`, 64 MiB; past it the
 *  runtime refuses the picture anyway). */
export const REMOTE_READ_MAX = 64 * 1024 * 1024;

/** A Read's copy of another computer's file, on the call's mark: the rewritten input it was made for, once. */
export interface RemoteCopy { path: string; original: string; input: string; used?: true }

export type { RoutedCall, RoutedOutcome } from "../../tree/door";
export { treeResultText } from "../../tree/door";

/** A value as JSON with its object keys sorted: the same input however its keys are ordered. */
function canonicalJson(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) => (x !== null && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));
}

/** A Read result's text with the copy's path (and its real path) said as the file the model asked for. */
function withOriginalPath(response: unknown, copy: { path: string; original: string }): unknown {
  if (typeof response !== "string") return response;
  let real = copy.path;
  try { real = realpathSync(dirname(copy.path)) + copy.path.slice(dirname(copy.path).length); } catch { /* removed already */ }
  return [copy.path, real].reduce((t, p) => t.split(p).join(copy.original), response);
}
/** How long a tool call waits for the pause to lift before it's refused, saying why (a minute inside the hook's hour). */
const TOOL_HOLD_MS = (TOOL_HOOK_TIMEOUT_S - 60) * 1000;

/** Whether `stopTask` failed because the runtime has no such task (it ended, or isn't this session's). */
export function isUnknownTask(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "unknown_task" || (err instanceof Error && /unknown_task/.test(err.message));
}

/** How often a session with background tasks looks at the pause switch (it has no event for it). */
const PAUSE_POLL_MS = 1_000;
const CHAT_REST_MS = 15 * 60_000;

/** `sudo`'s own words where a program may not gain privileges. */
const NO_NEW_PRIVILEGES = /no new privileges/i;

/** The events the host projects itself; the runtime's echoes of them are dropped. */
const HOST_OWNED = new Set(["user_message", "turn_started", "turn_completed"]);
/** The file tools whose path can be in a live folder's place (`#liveFoldersBefore`). */
const LIVE_FOLDER_FILE_TOOLS: ReadonlySet<string> = new Set(["Read", "Write", "Edit", "MultiEdit", "NotebookEdit", "Glob", "Grep"]);

/** How long the runtime lets the model-turn hold run (seconds): the longest a timer can wait, about 24.8 days. A pause
 *  that outlasts it ends the held turn blocked, never started. */
const PROMPT_HOLD_TIMEOUT_S = Math.floor(2_147_483_647 / 1000);
/** The most times one host turn goes on after a core tool ended the runtime's turn (`CoreToolResult.endTurn`). */
export const MAX_CONTINUATIONS = 4;
const SANDBOX_CHANGED = "MOSS continues this turn under a changed sandbox.";
/** The most times one host turn tells the bot of files it named that were not shown. */
const MAX_FILE_NOTES = 3;

/** How long the driver waits for the runtime to clear what was pushed and not taken (`clearQueuedInput`). */
const CLEAR_GRACE_MS = 2_000;

/** A plugin id's top-level tree (`moss` for `moss/web`). */
const top = (id: string) => (id.includes("/") ? id.slice(0, id.indexOf("/")) : id);

/** Server names the agent runtime keeps for itself: its standing server's (the brand's `mcpServerName`, `moss`, which
 *  the runtime refuses for any configured server and then exits before init) and the daemon's capability servers'
 *  (`moss__<key>`). A plugin server under one is left out of the session, never handed to the runtime. */
export function runtimeReservedServerNames(): ReadonlySet<string> {
  return new Set([requireBrand().mcpServerName, ...reservedMcpServerNames()]);
}

/** Names no tree but their own may take, installed or not: the bundled tree's. */
export const RESERVED_SERVER_NAMES: readonly string[] = ["moss"];

/** Servers that share a name prefix (the bundled tree's children all read `mcp__moss__…`: the browser's, the web
 *  plugin's) are one server to the runtime, with every tool; a tool name two of them give keeps the first, by plugin
 *  id, as the registry keeps a name (§6.7 "Tool names are unique"). Only one plugin tree may hold a name (§6.7: one
 *  enabled plugin per namespace): the name belongs to the plugin tree whose top-level id it is (`moss` for
 *  `mcp__moss__…`), else to the first tree by plugin id; a server of any other tree under it is left out, never merged
 *  in (`onRefused`), so no plugin can slip its tools under another's name. */
export function mergedServers(servers: readonly BotMcpServer[], onRefused?: (s: BotMcpServer, holder: string) => void, reserved: Iterable<string> | ReadonlyMap<string, string> = RESERVED_SERVER_NAMES): BotMcpServer[] {
  const sorted = [...servers].sort((a, b) => (a.plugin < b.plugin ? -1 : a.plugin > b.plugin ? 1 : 0));
  // Who holds each name, compared without case: an installed tree's namespace is its own even when it gives no server
  // (`reserved`: name → the tree's top-level id; a plain name is its own tree's), else the tree whose top-level id is
  // the name (`moss` holds `mcp__moss__…`), else the first by plugin id.
  const holder = new Map<string, string>();
  for (const entry of reserved) {
    const [name, tree] = typeof entry === "string" ? [entry, entry] : entry;
    // The first claim holds: `moss` stays the bundled tree's whatever another tree's id or namespace spells.
    if (!holder.has(name.toLowerCase())) holder.set(name.toLowerCase(), tree);
  }
  const fixed = new Set(holder.keys());
  for (const s of sorted) {
    const key = s.server.toLowerCase();
    if (fixed.has(key)) continue;
    const h = holder.get(key);
    if (h === undefined || (top(s.plugin).toLowerCase() === key && h.toLowerCase() !== key)) holder.set(key, top(s.plugin));
  }
  const out = new Map<string, BotMcpServer>();
  for (const s of sorted) {
    // A server name is a namespace (lane B's wire name): lower-case letters and digits, joined by single hyphens.
    if (!NAMESPACE_RE.test(s.server)) {
      onRefused?.(s, "no one (the name isn't a namespace)");
      continue;
    }
    const h = holder.get(s.server.toLowerCase())!;
    if (top(s.plugin) !== h) {
      onRefused?.(s, h);
      continue;
    }
    const had = out.get(s.server);
    if (had === undefined) {
      out.set(s.server, { ...s, tools: [...s.tools] });
      continue;
    }
    const names = new Set(had.tools.map((t) => t.name));
    out.set(s.server, { ...had, tools: [...had.tools, ...s.tools.filter((t) => !names.has(t.name))] });
  }
  return [...out.values()];
}

/** The servers `mergedServers` keeps, each as its plugin gave it (for the prompt, which lists every server's text). */
export function keptServers(servers: readonly BotMcpServer[], reserved: Iterable<string> | ReadonlyMap<string, string> = RESERVED_SERVER_NAMES): BotMcpServer[] {
  const refused = new Set<BotMcpServer>();
  mergedServers(servers, (r) => refused.add(r), reserved);
  return servers.filter((s) => !refused.has(s));
}

/** A uuid from a session id: the runtime keys its transcript by a uuid. */
function backendIdFor(): string {
  return crypto.randomUUID();
}

export class BotSessionDriver implements SessionDriver {
  readonly #children = new BackgroundChildren();
  readonly canFold = true;
  /** Tells the host which of a turn's inputs the model took (`TurnControl.inputsTaken`); the host keeps the rest. */
  readonly acksInputs = true;
  readonly tellsSent = true;
  readonly #ctx: BotSessionContext;
  readonly #fileFence: FileFence | undefined;
  /** The session's tree router (lane XC), with Bash's folder on another computer. */
  readonly #router: TreeRouter | undefined;
  /** Calls `#preTool` found on another computer's path, by call id: `#treeHandOff` answers them; their results are the
   *  holder's, fenced there, so `#postTool` leaves them unfiltered. */
  /** The session's Bash line (agent SDK 0.0.93): each Bash call's turn, by call id, in the order their hooks started
   *  (call order); a call waits for every earlier one's turn to end before it is routed (`#bashTurn`). */
  readonly #bashTurns = new Map<string, () => void>();
  /** The Bash calls of this turn that have taken a place in the line (cleared at the turn's end). */
  readonly #bashTurned = new Set<string>();
  #bashTail: Promise<void> = Promise.resolve();

  /** A Bash call's place in the line, taken at once (no await before it): resolves when every earlier Bash call's turn
   *  has ended. Any other call, or a session with no folder tree, waits for nothing. The turn ends at
   *  `#bashTurnDone`: when the call is routed here, refused, handed off, stopped (its hook's signal), or ends. */
  #bashTurn(name: string, callId: string, signal: AbortSignal): Promise<void> {
    if (name !== "Bash" || this.#router === undefined || callId === "" || this.#bashTurns.has(callId)) return Promise.resolve();
    // Attached, no Bash call changes where the next one runs (only `attach_environment` does), so no call waits for another's
    // hand-off: a slow command on one computer never holds up a call to another.
    if (this.#router.shell === "attached") return Promise.resolve();
    // The runtime's second pass of a call whose first pass already had its turn (a policy changed in between): its
    // place was where the call is, so it isn't queued again behind later calls; a marked call's kept answer comes back.
    if (this.#bashTurned.has(callId)) return Promise.resolve();
    this.#bashTurned.add(callId);
    const before = this.#bashTail;
    let done!: () => void;
    const mine = new Promise<void>((r) => { done = r; });
    this.#bashTail = before.then(() => mine);
    this.#bashTurns.set(callId, done);
    // A call the round drops (its prefetched hook aborted) gives its place up at once.
    if (signal.aborted) this.#bashTurnDone(callId);
    else signal.addEventListener("abort", () => this.#bashTurnDone(callId), { once: true });
    return before;
  }

  /** A Bash call's turn in the line ends (idempotent; any other id is nothing). */
  #bashTurnDone(callId: string): void {
    const done = this.#bashTurns.get(callId);
    if (done === undefined) return;
    this.#bashTurns.delete(callId);
    done();
  }

  /** Every turn still in the line ends (the runtime's turn is over: no call of it is still to come). */
  #bashLineClear(): void {
    for (const id of [...this.#bashTurns.keys()]) this.#bashTurnDone(id);
    this.#bashTurned.clear();
  }

  /** Bash calls run outside the sandbox that name a live folder's path, by call id: the computers (lane XC). */
  readonly #outsideNamed = new Map<string, string[]>();
  /** The `home/` line was said in this session (lane XC: once). */
  #homeHeldTold = false;
  readonly #remoteCalls = new Map<string, { ask?: string; askBy?: string; answered?: true; result?: Record<string, unknown>; copy?: RemoteCopy }>();
  /** The copies `#copyForRead` made, by call id, until the call ends (its PostToolUse or PostToolUseFailure), the
   *  turn ends, or the session does: never left behind, whatever ends first. */
  readonly #copies = new Map<string, { path: string; original: string }>();

  /** This session's folder of copies (`remoteReadsFolder`): `<MOSS home>/remote-reads/<session>`, outside `run/`, which
   *  no bot command or file tool of any session writes (`remote-reads/` is write-denied whole at every level) and only
   *  this session reads (`withOwnRemoteReads`, `#hostSandbox`). */
  #remoteReadsDir(): string {
    return remoteReadsFolder(this.#d.home, this.#ctx.sessionId, this.#hostOs());
  }

  #hostOs(): Os {
    return this.#fileFence?.os ?? (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");
  }

  /** A picture or a PDF on another computer, fetched into a fresh copy here: in the session's folder of copies
   *  (`#remoteReadsDir`, made and checked by `ownedFolderChain`), named by the engine alone (a random name and the
   *  file's extension), created exclusively and never through a link, mode 0600. Undefined when the Read isn't of such
   *  a file. A fetch that fails or is cancelled removes what it had written. */
  async #copyForRead(fetch: NonNullable<TreeHandOffTools["fetchShownLocally"]>, input: unknown, ctx: Parameters<TreeTools["run"]>[2], callId: string): Promise<{ path: string; original: string } | undefined> {
    const dir = this.#remoteReadsDir();
    let file: { path: string; fh: FileHandle } | undefined;
    try {
      const got = await fetch(input, ctx, REMOTE_READ_MAX, {
        begin: async (ext) => {
          // Every part from the MOSS home down a real folder of this user's, made 0700 one level at a time; anything
          // else (a link, a file, another owner) refuses the fetch.
          ownedFolderChain(this.#d.home, dir);
          const path = join(dir, `${crypto.randomUUID()}${ext}`);
          file = { path, fh: await open(path, EXCLUSIVE_NEW_FILE, 0o600) };
          this.#copies.set(callId, { path, original: "" });
        },
        part: async (bytes) => { await file!.fh.write(bytes); },
      });
      if (got === undefined) return undefined;
      await file!.fh.close();
      this.#copies.set(callId, { path: file!.path, original: got.path });
      return { path: file!.path, original: got.path };
    } catch (e) {
      if (file !== undefined) {
        await file.fh.close().catch(() => {});
        await this.#dropCopy(callId);
      }
      throw e;
    }
  }

  /** Whether to say, once per session, why the scratch folder's `home/` refused this call (it is held: only MOSS
   *  makes entries there). */
  #homeHeldOnce(tool: string, input: unknown): boolean {
    if (this.#homeHeldTold || this.#router?.shell === "attached" || this.#d.mounts === undefined || !this.#d.mounts.homeHeld() || !touchesScratchHome(tool, input, this.#ctx.paths.scratch, this.#d.mounts.folders(this.#ctx.sessionId))) return false;
    this.#homeHeldTold = true;
    return true;
  }

  /** The line for a command that ran outside the sandbox and named a live folder's path (once, then forgotten). */
  #outsideNote(callId: string): string | undefined {
    const computers = this.#outsideNamed.get(callId);
    if (computers === undefined) return undefined;
    this.#outsideNamed.delete(callId);
    const c = computers[0]!;
    return `This command ran outside the sandbox, where the live folder for ${computers.join(", ")} isn't there for it (it may see an empty folder, and it can't change files through it). Run it in the sandbox to use the live folder, or \`cd home/${c}/…\` to run it on ${c}.`;
  }

  /** The line for a failed command that names another computer's path (`tree/route.ts` `elsewhereHint`). */
  #elsewhereHint(toolInput: unknown, ranOn: string): string | undefined {
    const command = (toolInput as { command?: unknown } | null)?.command;
    if (typeof command !== "string" || this.#d.tree === undefined) return undefined;
    let names: readonly string[];
    try { names = this.#d.tree.names?.() ?? []; } catch { return undefined; }
    // A computer whose live folder this command had (lane XC's mount): its path may have been read through it, so
    // "it is on another computer" isn't what went wrong; quiet for it.
    if (ranOn === this.#ctx.computer && this.#d.mounts !== undefined) {
      const live = new Set(this.#d.mounts.folders(this.#ctx.sessionId).map((n) => n.toLowerCase()));
      names = names.filter((n) => !live.has(n.toLowerCase()));
    }
    return elsewhereHint(command, ranOn, names, this.#router?.shell ?? "by-folder");
  }

  /** On Windows, a git or bun command that ran here against a live folder and failed on its junction: the command to run instead. */
  #junctionHint(toolInput: unknown, output: unknown): string | undefined {
    const command = (toolInput as { command?: unknown } | null)?.command;
    if (typeof command !== "string" || typeof output !== "string" || this.#d.mounts === undefined) return undefined;
    try { return junctionHint(command, output, { windows: process.platform === "win32", computers: this.#d.mounts.folders(this.#ctx.sessionId) }); } catch { return undefined; }
  }

  /** Removes a call's copy, if it made one: that one file by its exact path (never a folder, never recursively). */
  async #dropCopy(callId: string): Promise<void> {
    const c = this.#copies.get(callId);
    if (c === undefined) return;
    this.#copies.delete(callId);
    await unlink(c.path).catch((err: unknown) => {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      this.#log(`bot driver ${this.#ctx.sessionId}: a Read's copy couldn't be removed: ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  /** Every copy still here (a turn's end); at the session's end also what a crash left in the session's folder, file by
   *  file by its exact path, and then the folder with a plain rmdir (one that isn't empty stays, and is logged). */
  async #sweepCopies(folderToo: boolean): Promise<void> {
    for (const id of [...this.#copies.keys()]) await this.#dropCopy(id);
    if (!folderToo) return;
    const dir = this.#remoteReadsDir();
    let names: string[];
    try {
      // Only a real folder of ours is emptied (a link there is never followed).
      if (!lstatSync(dir).isDirectory()) return;
      names = readdirSync(dir);
    } catch { return; }
    for (const n of names) {
      const p = join(dir, n);
      try {
        // A file or a link is removed as itself (unlink never follows one); anything else is left and logged.
        const st = lstatSync(p);
        if (st.isFile() || st.isSymbolicLink()) unlinkSync(p);
      } catch (err) {
        this.#log(`bot driver ${this.#ctx.sessionId}: a Read's copy couldn't be removed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    try { rmdirSync(dir); } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") this.#log(`bot driver ${this.#ctx.sessionId}: the folder of copies stays: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Marks a call for the hand-off, with a plugin's ask. Bounded: the oldest mark goes past `REMOTE_MARKS_MAX` (a call
   *  whose turn ended with no PostToolUse of any kind, the review's should-fix 5). */
  #markRemote(callId: string, ask: string | undefined, askBy?: string): void {
    // A second pass of the call's hooks keeps the answer already given (`#treeHandOff`).
    if (this.#remoteCalls.get(callId)?.result !== undefined) return;
    this.#remoteCalls.delete(callId);
    this.#remoteCalls.set(callId, { ...(ask === undefined ? {} : { ask }), ...(askBy === undefined ? {} : { askBy }) });
    while (this.#remoteCalls.size > REMOTE_MARKS_MAX) this.#remoteCalls.delete(this.#remoteCalls.keys().next().value!);
  }
  readonly #d: BotDriverDeps;
  readonly #log: (line: string) => void;
  readonly #statePath: string;
  #state: DriverState | undefined;
  #inc: Incarnation | undefined;
  #generation = 0;
  #rebuild = true;
  #repairHistory = false;
  /** The sandbox the open runtime was given (canonical JSON): the agent SDK takes `sandbox` only when a runtime opens,
   *  so each turn start compares the host's sandbox now with it and reopens on a difference (`#ensureOpen`). The bound
   *  is one turn: what a turn runs, a message folded into it mid-turn included, runs under the sandbox read at the
   *  turn's start; a change made during a turn reaches the next. */
  #builtSandbox: string | undefined;
  /** The same, less the scratch entries' `home/` literals (`sandboxLessEntryHomes`), and the change a reopen was held back for. */
  #builtSandboxLoose: string | undefined;
  #sandboxHeldSaid: string | undefined;
  /** The open runtime was given no sandbox (`fence/open-level.ts`). */
  #builtOpen = false;
  #builtSandboxJson: string | undefined;
  /** The person's read rules the open runtime was given (their signature): the runtime takes its managed tier only when it
   *  opens, so a rule added or taken away reopens it at the next turn start (`#ensureOpen`). */
  #builtPerson: string | undefined;
  /** Whether it was told to set routines by itself when it was built. */
  #builtRoutines = true;
  /** The open runtime's per-command sandbox (lane XC), ended with it. */
  #commandSandbox: { end(reason: string): void } | undefined;

  #endCommandSandbox(reason: string): void {
    const c = this.#commandSandbox;
    this.#commandSandbox = undefined;
    c?.end(reason);
  }
  /** The MCP servers the open runtime was given, by name: the agent SDK takes `mcpServers` only when a runtime opens,
   *  so a server a plugin adds (an install, an enable) or takes away since reopens it at the next turn start
   *  (`#serversChanged`). A server whose tools change keeps the runtime and is told in the turn (`mcpChangesSince`). */
  #settingsGranted = false;
  #builtServers: string | undefined;
  /** The model and effort the open runtime was given: the runtime takes both, and the provider fill computes the bot's
   *  credential allowlist from the model (#350's ruling), only when it opens, so a switch reopens it (`#ensureOpen`). */
  #builtModel: string | undefined;
  #builtExec = false;
  /** The runs that copy this conversation now, and whether it was opened for them alone: no turn came since (`copyOver`). */
  #chatCopies = 0;
  #onlyForCopies = false;
  /** The whole host turn (including its open, hooks and continuations), and compactions, also while opening. */
  #working = 0;
  #cancelRest: (() => void) | undefined;
  readonly #restClock: Pick<Clock, "setTimeout" | "clearTimeout">;
  /** The conversation this run is a copy of. */
  #copiedFrom: string | undefined;
  #builtAhead = false;
  /** The bot's provider and what the model plugins gave the open runtime for it (`modelCatalogKey`): a change for that
   *  provider since (the model plugins coming up after this runtime opened, its plugin installed, updated, turned on
   *  or off) reopens it at the next turn, so a provider the plugins bring is never missing from a runtime that opened
   *  before it was there; another plugin's change leaves it alone. */
  #builtCatalog: { provider: string; key: string } | undefined;
  /** The provider key a reopen was held back for (background work running), said once. */
  #catalogHeldSaid: string | undefined;
  /** The bot's instructions the open runtime's prompt carries: the runtime takes the prompt only when it opens, so an
   *  edit (its plugin's file, or the user layer's) reopens it at the next turn start, resuming the transcript under the
   *  new prompt, however long or short the conversation (one cache miss per edit). */
  #builtInstructions: string | undefined;
  /** The instructions a reopen was held back for (background work running), said once. */
  #instructionsHeldSaid: string | undefined;
  #builtMcp: Map<string, string> = new Map();
  /** Plugin servers already logged as left out for a runtime-reserved name. */
  readonly #runtimeReservedSaid = new Set<string>();
  #turn: RunningTurn | undefined;
  #origin: TurnOrigin | undefined;
  /** The input that started the turn. */
  #started: TurnInput | undefined;
  /** The turn's own input came from a window or phone that can show a tool's page, and nothing else has joined it since: a plugin's server is
   *  told so, live, at each of this turn's calls (`mcp-apps/window-words.ts`, `route`'s `pages`). In doubt it isn't said. */
  #showsPages = false;
  /** What the runtime was given that is no input of the host's (its own task notification, a core tool's note) and that a
   *  reopen or an interrupt kept from the model: it leads the next turn. The host's own inputs are never carried: one
   *  not taken goes back to the host's line (`InputBook`). */
  #carry: string[] = [];
  #stopped = false;
  /** A core tool asked for the runtime's turn to end and the host turn to go on (`CoreToolResult.endTurn`): its note. */
  #continueWith: string | undefined;
  /** How many times this host turn went on already (`MAX_CONTINUATIONS` at most). */
  #continued = 0;
  #stoppedWrites: StoppedWrites | undefined;
  /** The commands of background calls, by call id, until they end: what a stopped write of theirs is remembered under. */
  readonly #backgroundCommands = new Map<string, string>();
  /** Model turns the pause holds at their start (`#promptHold`), and what let each go other than the resume. */
  readonly #promptHolds = new Set<{ release: AbortController; why?: "interrupt" | "closing" }>();
  /** The records a `message.out` hook holds back, in order. */
  #recordChain: Promise<void> = Promise.resolve();
  /** How many records wait in `#recordChain`: while any does, the next waits behind it. */
  #recordsWaiting = 0;
  /** The bot's message as it is being written, its files blocks left out. */
  readonly #writing = new FileFormStream();
  /** What the bot writes is its own thread now, and it messages the person with a tool (`BotDriverDeps.messages`): as the runtime was opened. */
  #ownThread = false;
  /** The message being written now, by its call: followed until it is sent or refused. One at a time: another one of the same round comes whole. */
  #draft: { call: string; index: number; words: WordsOfCall; begun?: boolean } | undefined;
  /** What was sent to the person in this host turn. */
  #sent: string[] = [];
  /** The message the bot was cut off in that it has been told of. */
  #cutOffTold: string | undefined;
  /** What the bot is to be told of files that were not shown and no runtime turn has taken, and how many times it was told in this host turn. */
  #fileNotes: string[] = [];
  #fileNotesSaid = 0;
  /** The session's inputs on their way through the `message.in` hooks, one at a time in the order they arrived (a
   *  turn's first input, then each fold): a slow or failing hook never lets a later input reach the model first. */
  #inChain: Promise<void> = Promise.resolve();
  /** THE DOOR (`tree/door.ts`): where a call that goes to another computer is checked and run. */
  readonly #door: TreeDoor | undefined;
  /** The device recorded as this session's attached computer that no computer here has: said once in the prompt. */
  #attachedLost: string | undefined;
  /** What a runtime begun without a record of the conversation is given ahead of its next input; `told`: the person hears that its own is gone. */
  #keptOwed: { text: string; told: boolean } | undefined;
  /** This driver ran the conversation here before: its state was on the disk. */
  #ranBefore = false;
  /** The local model's driver: its context is nearly full. */
  #smallFull = false;

  /** A run that is a copy of its bot's conversation: the conversation it began with, once its runtime opened; null: there was none to copy here. */
  #copied: CopiedChat | null | undefined;
  /** What this conversation's runtime was opened with, for a copy or for the chat itself after a rest. */
  #builtPrompt: Omit<CopiedChat, "from"> | undefined;
  /** The calls of the step this conversation is at, as the runtime names them, and who waits for that step to be saved (`#copyPoint`). */
  #stepCalls: readonly string[] = [];
  #stepWaits: ((on: boolean) => void)[] = [];
  /** A copy's task as it was given, and whether it is to be said again: the runtime made the conversation it stood in shorter. */
  #task: string | undefined;
  /** With `copyAlone`: what its run is told, as it was given. */
  #alone: string | undefined;
  #taskAgain = false;
  /** An open for a copy and a turn's own open never go at once. */
  #opening: Promise<unknown> = Promise.resolve();

  constructor(ctx: BotSessionContext, deps: BotDriverDeps) {
    this.#ctx = ctx;
    this.#d = deps;
    this.#restClock = deps.rest?.clock ?? new SystemClock();
    if (ctx.kind === "bot" && deps.small === undefined) {
      deps.chats?.set(ctx.sessionId, this);
      deps.pagesAgain?.set(ctx.sessionId, (callId, call) => this.#pageAgain(callId, call));
    }
    this.#fileFence = deps.fileFence?.(ctx);
    this.#stoppedWrites = this.#openNow() ? undefined : deps.stoppedWrites?.(ctx, () => this.#origin);
    const shell = deps.tree === undefined ? undefined : (deps.tree.shell ?? shellModeOf(ctx.shellMode));
    // Where an attached session starts: the computer recorded for it (its device is looked up again, so a rename of the
    // computer changes nothing); else its parent's current one (a side thread from its bot's conversation, but for a run that knows nothing of it); else its own. A
    // recorded device no computer here has (it was unpaired) is not followed: the session starts on its own computer, and
    // the prompt says so. A paired computer that is off is followed all the same: its calls fail, they never move.
    // The live side is by device id too (`TreeRouter`): a rename between turns keeps the session where it is. A record of an
    // older build that holds a NAME is resolved by that name once.
    let attached: string | undefined;
    let attachedDevice: string | undefined;
    // A phone the session was attached to (its device recorded): it starts there again, in the files of its MOSS folder.
    let phone: { device: string; name: string } | undefined;
    if (deps.tree !== undefined && shell === "attached") {
      const recorded = ctx.attachedComputer ?? (ctx.parentSession === undefined || ctx.copyAlone === true ? undefined : deps.tree.attachments?.get(ctx.parentSession));
      const onPhone = recorded === undefined ? undefined : deps.tree.phones?.().find((p) => p.device === recorded);
      if (onPhone !== undefined) phone = { device: onPhone.device, name: onPhone.name };
      else if (recorded !== undefined) {
        const byDevice = deps.tree.nameOfDevice?.(recorded) ?? deps.tree.directory.byDevice?.(recorded)?.name;
        if (byDevice !== undefined) { attached = byDevice; attachedDevice = recorded; }
        else {
          const byName = deps.tree.directory.get(recorded);
          if (byName !== undefined) {
            attached = byName.name;
            attachedDevice = byName.device ?? deps.tree.deviceOf?.(byName.name);
            // The record says it by device from now on (the same field, as an attach writes it).
            const device = attachedDevice;
            if (ctx.attachedComputer !== undefined && device !== undefined && ctx.attachedChanged !== undefined) queueMicrotask(() => { try { ctx.attachedChanged!(device); } catch { /* recorded at the next attach */ } });
          }
          else if (ctx.attachedComputer !== undefined && deps.tree.nameOfDevice !== undefined) this.#attachedLost = ctx.attachedComputer;
        }
      }
    }
    // The places this computer's engine named to the session open HERE whichever computer it is attached to (`tree/engine-places.ts`).
    const places = {
      home: deps.home, os: this.#hostOs(), sessionId: ctx.sessionId, scratch: ctx.paths.scratch, memory: ctx.paths.memory, agents: ctx.paths.agents,
      pluginFolders: () => deps.registry?.list().map((r) => r.folder) ?? [],
    };
    this.#router = deps.tree === undefined ? undefined : new TreeRouter({ ...deps.tree, here: (p: string) => deps.tree!.here?.(p) === true || insideEnginePlace(p, places) }, ctx.caller, { ...(shell === undefined ? {} : { shell }), ...(attached === undefined ? {} : { attached }), ...(attachedDevice === undefined ? {} : { attachedDevice }), ...(phone === undefined ? {} : { phone }), ...(ctx.attachedVisited === undefined ? {} : { visited: ctx.attachedVisited }) });
    // The book says where the session is from its start (the built-in browser opens its tabs there), not only after its first attach.
    const startsOn = phone?.device ?? attachedDevice ?? attached;
    if (startsOn !== undefined) deps.tree?.attachments?.set(ctx.sessionId, startsOn);
    else if (shell === "attached") deps.tree?.attachments?.markAttached(ctx.sessionId);
    this.#door = deps.tree === undefined || this.#router === undefined ? undefined : new TreeDoor({
      sessionId: ctx.sessionId, sessionKind: ctx.caller.sessionKind, ...(ctx.caller.bot === undefined ? {} : { bot: ctx.caller.bot }), computer: ctx.computer,
      // Read at each call: a turn the bot began by itself is judged lower than its level (`bots/unasked.ts`).
      get level() { return deps.mcp?.level?.(ctx) ?? ctx.level; },
      gate: (signal) => this.#gate(signal),
      here: (command, signal) => this.#hereFor(ctx, () => this.#origin, command, signal),
      origin: () => this.#origin,
      ...(deps.epoch === undefined ? {} : { epoch: () => deps.epoch!() }),
      log: (line) => this.#log(line),
      hooks: this.#hooks, hookSession: this.#hookSession,
      askContext: () => ctx,
      copyForRead: (fetch, input, treeCtx, callId) => this.#copyForRead(fetch, input, treeCtx, callId),
      elsewhereHint: (input, ranOn) => this.#elsewhereHint(input, ranOn),
      hereHint: (path) => this.#hereHint(path),
      ...(ctx.attachedChanged === undefined ? {} : { attachedChanged: (device) => ctx.attachedChanged!(device) }),
      folder: ctx.paths.root,
      replyFiles: () => this.#d.replyFiles?.(ctx),
      getFile: (elsewhere) => this.#d.getFile?.(ctx, elsewhere),
      recordReplyFiles: (entries, caption, sent) => this.#d.recordReplyFiles?.(ctx.sessionId, entries, caption, sent) ?? false,
      ...(ctx.visitedChanged === undefined ? {} : { visitedChanged: (visited) => ctx.visitedChanged!(visited) }),
    }, this.#router, deps.tree);
    this.#log = deps.log ?? (() => {});
    this.#statePath = join(deps.home, "sessions-runtime", `${ctx.sessionId.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
  }

  get #hookSession(): HookSession {
    return { id: this.#ctx.sessionId, kind: this.#ctx.kind, caller: this.#ctx.caller, bot: this.#ctx.botId, computer: this.#ctx.computer };
  }

  get #hooks(): TurnHooks {
    return this.#d.hooks ?? NO_HOOKS;
  }

  #readState(): DriverState {
    if (this.#state !== undefined) return this.#state;
    if (this.#d.small !== undefined) return (this.#state = { backendSessionId: backendIdFor() });
    try {
      const raw = JSON.parse(readFileSync(this.#statePath, "utf8")) as Partial<DriverState>;
      if (typeof raw.backendSessionId === "string" && /^[0-9a-f-]{36}$/.test(raw.backendSessionId)) {
        this.#ranBefore = true;
        const tasks = keptTasks(raw.tasks);
        const cut = keptTasks(raw.cut);
        return (this.#state = { backendSessionId: raw.backendSessionId, ...(raw.ownThread === true ? { ownThread: true as const } : {}), ...(tasks === undefined ? {} : { tasks }), ...(cut === undefined ? {} : { cut }), ...(Array.isArray(raw.texts) ? { texts: raw.texts.filter((t): t is string => typeof t === "string").slice(0, 500) } : {}) });
      }
    } catch (err) {
      // None yet, or nothing in it that can be read as one. A file that can't be read just now (too many open files) is not "none": a new
      // conversation written over its id would leave the bot remembering nothing.
      const code = (err as { code?: unknown } | null)?.code;
      if (typeof code === "string" && code !== "ENOENT") throw err;
    }
    const state = { backendSessionId: backendIdFor() };
    mkdirSync(join(this.#d.home, "sessions-runtime"), { recursive: true, mode: 0o700 });
    writeJsonAtomic(this.#statePath, state);
    return (this.#state = state);
  }

  /** The state as it is now, written (a write that fails is logged: the transcript's id is already on disk). */
  #writeState(state: DriverState): void {
    this.#state = state;
    if (this.#d.small !== undefined) return;
    try {
      writeJsonAtomic(this.#statePath, state);
    } catch (err) {
      this.#log(`bot driver ${this.#ctx.sessionId}: writing its runtime state failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** A background task of the open runtime started (or moved to the background): kept on disk while it runs. */
  #keepTask(inc: Incarnation, id: string): void {
    if (this.#inc !== inc) return;
    const state = this.#readState();
    const what = inc.taskWhat.get(id) ?? "a background task";
    const tasks = [...(state.tasks ?? []).filter((t) => t.id !== id), { id: id.slice(0, 200), what: what.slice(0, 300) }].slice(-KEPT_TASKS_MAX);
    this.#writeState({ ...state, tasks });
  }

  /** A background task ended while its runtime runs: no longer kept. One stopped because its runtime is closing is kept,
   *  so the next runtime's first turn says it was cut off; one that completed meanwhile finished on its own. */
  #dropTask(inc: Incarnation, id: string, status?: string): void {
    if ((inc.life.closing && status !== "completed") || (this.#inc !== undefined && this.#inc !== inc)) return;
    const state = this.#readState();
    if (state.tasks?.some((t) => t.id === id) !== true) return;
    const tasks = state.tasks.filter((t) => t.id !== id);
    const { tasks: _gone, ...rest } = state;
    this.#writeState(tasks.length === 0 ? rest : { ...rest, tasks });
  }

  /** A new runtime opens: every task the state still says runs belonged to one that has gone, and went with it. */
  #tasksCutOff(): void {
    const state = this.#readState();
    if (state.tasks === undefined || state.tasks.length === 0) return;
    const { tasks, ...rest } = state;
    this.#log(`bot driver ${this.#ctx.sessionId}: ${tasks.length} background task(s) of its last runtime no longer run; the bot is told at its next turn`);
    this.#writeState({ ...rest, cut: [...(state.cut ?? []), ...tasks].slice(-KEPT_TASKS_MAX) });
  }

  /** The bot was told of these cut-off tasks (the turn input that said so was taken): not told again. */
  #cutToldOf(told: readonly KeptTask[]): void {
    const state = this.#readState();
    if (state.cut === undefined) return;
    const ids = new Set(told.map((t) => t.id));
    const cut = state.cut.filter((t) => !ids.has(t.id));
    const { cut: _gone, ...rest } = state;
    this.#writeState(cut.length === 0 ? rest : { ...rest, cut });
  }

  #hasTranscript(id: string): Promise<boolean> {
    return sessionKept(this.#d.home, id);
  }

  #mcpServers(): readonly BotMcpServer[] {
    try {
      const reserved = runtimeReservedServerNames();
      // An attached session's list is one home's (`oneHome`): loaded once, the same whatever it attaches to.
      return (this.#d.mcp?.servers(this.#ctx, this.#router?.shell === "attached" ? { oneHome: true } : undefined) ?? []).filter((s) => {
        if (!reserved.has(s.server)) return true;
        const said = `${s.plugin}\u0000${s.server}`;
        if (!this.#runtimeReservedSaid.has(said)) {
          this.#runtimeReservedSaid.add(said);
          this.#log(`bot driver ${this.#ctx.sessionId}: ${s.plugin}'s MCP server ${s.server} is left out: the agent runtime keeps that name for its own server`);
        }
        return false;
      });
    } catch (err) {
      this.#log(`bot driver ${this.#ctx.sessionId}: listing MCP servers failed: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  /** Every installed tree's namespace (the registry's, lane B's wire name), and the bundled tree's: names only that
   *  tree's servers may take, by name → the tree's top-level id. */
  #reservedNames(): Map<string, string> {
    const names = new Map<string, string>(RESERVED_SERVER_NAMES.map((n) => [n, n]));
    try {
      for (const p of this.#d.registry?.list() ?? []) {
        const ns = typeof p.namespace === "string" && p.namespace !== "" ? p.namespace.toLowerCase() : top(p.id).toLowerCase();
        if (!names.has(ns)) names.set(ns, top(p.id));
      }
    } catch {
      // a registry that can't list: the bundled tree's name still holds
    }
    return names;
  }

  /** A plugin's description, as its manifest gives it. */
  #aboutPlugin(id: string): unknown {
    try { return (this.#d.registry?.get(id)?.manifest as { description?: unknown } | undefined)?.description; } catch { return undefined; }
  }

  /** The plugin texts this conversation has had (`plugin-texts.ts`), kept on disk with it; a compaction empties it. */
  #textsTold<T>(change: (told: Set<string>) => T): T {
    const state = this.#readState();
    const told = new Set(state.texts ?? []);
    const before = told.size;
    const out = change(told);
    if (told.size !== before) this.#writeState({ ...this.#readState(), texts: [...told] });
    return out;
  }
  #textsForgotten(): void {
    const { texts, ...rest } = this.#readState();
    if (texts !== undefined) this.#writeState(rest);
  }

  /** The text of a plugin whose tool was just used and whose text the conversation doesn't have (after a compaction, or a tool loaded before). */
  #textAtUse(name: string): string | undefined {
    const inc = this.#inc;
    if (inc === undefined || this.#d.small !== undefined) return undefined;
    const servers = mergedServers(this.#mcpServers(), undefined, this.#reservedNames());
    const texts = this.#textsTold((told) => textsWithLoad(servers, (server, tool) => { const full = `mcp__${server}__${tool}`; return name === full || name === inc.names.model(full); }, told));
    return texts.length === 0 ? undefined : texts.join("\n\n");
  }

  #promptServers(servers: readonly BotMcpServer[], names: ReturnType<typeof botModelNames>): PromptMcpServer[] {
    return servers.map((s) => ({
      plugin: s.plugin, server: names.group(s), ...(textInPrompt(s) ? {} : { unloaded: true as const, about: pluginLine(this.#aboutPlugin(s.plugin)) }),
      ...(s.instructions === undefined ? {} : { instructions: s.instructions }),
      ...(s.computers === undefined ? {} : { computers: s.computers }),
      ...(s.reachable === undefined ? {} : { reachable: s.reachable }),
    }));
  }

  /** The pause and the lease (§6.4, §9.2): undefined when the session may act now, after waiting while the pause
   *  switch holds it; otherwise why the call is refused (the lease went elsewhere, or the turn ended). */
  async #gate(signal: AbortSignal): Promise<string | undefined> {
    if (!this.#ctx.mayAct()) {
      // Held at most `TOOL_HOLD_MS`, inside the tool hook's own hour: past it the call is refused, saying why.
      const limit = new AbortController();
      const timer = setTimeout(() => limit.abort(), this.#d.toolHoldMs ?? TOOL_HOLD_MS);
      try {
        await this.#ctx.whenMayAct(AbortSignal.any([signal, limit.signal, ...(this.#turn ? [this.#turn.ctl.signal] : [])]));
      } catch {
        if (limit.signal.aborted && !signal.aborted) {
          return "Not run: the user paused the bots and the pause outlasted how long a call can wait (an hour). Nothing was done; try the call again once the bots are resumed.";
        }
        return "Stopped: this environment may not act for the bot now (the user paused bots, or another environment runs them).";
      } finally {
        clearTimeout(timer);
      }
    }
    return this.#ctx.mayAct() ? undefined : "Stopped: this environment no longer runs the bot.";
  }

  /** The pause, for a computer use call that runs (`held-acts.ts`): it ends there, and is answered once the session may act again. */
  #pauseEnds(): Pick<Parameters<typeof routedMcpServer>[0], "pause"> {
    const gate = this.#ctx.pause;
    if (gate === undefined) return {};
    return { pause: { gate, lifted: async (signal) => (await this.#gate(signal ?? new AbortController().signal)) === undefined } };
  }

  /** Resolve the current host at invocation without changing the registered tools. */
  #placeFor(server: BotMcpServer, tool: string): PluginRunsAt | undefined {
    const router = this.#router;
    if (router === undefined || router.shell !== "attached") return undefined;
    if (server.computers === undefined) return { at: router.attachedTo };
    const self = this.#d.tree?.directory.self() ?? this.#ctx.computer;
    const t = server.tools.find((x) => x.name === tool);
    return pluginPlace({ self, phone: router.attachedPhone?.name, attached: router.attachedTo, computers: server.computers, directory: this.#d.tree?.directory }, t?.followsAttach === true, server.atHome === true);
  }

  /** The approval check, then the pause and the lease again (review B1): the switch may have come on, or the lease
   *  gone, while the card was open, and an allow given then must not run the call. */
  #gatedCanUseTool(inner: CanUseTool): CanUseTool {
    return async (name, input, opts) => {
      // A call the hand-off answered (lane XC) ran on its holder, judged there: this computer's check never judges it (it
      // would read another computer's path as one in this session's folder). Reached only when a hook asks after an
      // answer, which none of this driver's does for such a call (#preTool sends a plugin's ask to the holder, and the
      // session loads no settings' hooks); denying now would only misreport a call already run.
      const mark = opts.toolUseID === undefined ? undefined : this.#remoteCalls.get(opts.toolUseID);
      // A Read the hand-off rewrote onto its own copy of another computer's picture or PDF: exactly that one Read of that
      // one file, once. Anything else under the mark (another input, a second check) is refused, and the copy goes.
      if (mark?.copy !== undefined) {
        // The copy as made: a plain file (no link, one name) directly in this session's folder of copies.
        if (name === "Read" && mark.copy.used !== true && canonicalJson(input) === mark.copy.input && isOwnCopy(mark.copy.path, this.#remoteReadsDir())) {
          mark.copy.used = true;
          return { behavior: "allow", updatedInput: input };
        }
        this.#remoteCalls.delete(opts.toolUseID!);
        await this.#dropCopy(opts.toolUseID!);
        return { behavior: "deny", message: `This Read of ${mark.copy.original} can't run again as it was set up; Read it again.` };
      }
      if (mark?.answered === true) return { behavior: "allow", updatedInput: input };
      // Marked for another computer but not answered there (a path the hand-off didn't reach): never judged here as a
      // local path, never run on this disk.
      if (mark !== undefined) {
        this.#remoteCalls.delete(opts.toolUseID!);
        return { behavior: "deny", message: "This call names another environment's path and wasn't run there; try it again." };
      }
      point("bot driver: permission check asked");
      // `run_tool`: judged as the INNER tool with its own arguments (its card, the Tools tab's rule, the read-only class), and
      // what the check allows is put back into the call.
      const wrapped = isRunTool(name) ? innerOfRunTool(input) : undefined;
      const cwd = opts.toolUseID === undefined ? undefined : this.#commandCwd.get(opts.toolUseID);
      if (cwd !== undefined) this.#commandCwd.delete(opts.toolUseID!);
      const grants = opts.toolUseID === undefined ? undefined : this.#grantsAfter.get(opts.toolUseID);
      if (grants !== undefined) this.#grantsAfter.delete(opts.toolUseID!);
      const asked = cwd === undefined ? opts : { ...opts, cwd } as typeof opts;
      const judged = wrapped === undefined ? await inner(name, input, asked) : await inner(wrapped.tool, wrapped.arguments, asked);
      const r = wrapped === undefined || judged === null || judged.behavior !== "allow" ? judged
        : { ...judged, updatedInput: withInnerArguments(input, (judged.updatedInput ?? wrapped.arguments) as Record<string, unknown>) };
      point("bot driver: permission check answered");
      // A call refused at or under the scratch folder's held `home/`: the refusal says why, once per session.
      if (r !== null && r.behavior === "deny" && this.#homeHeldOnce(name, input)) return { ...r, message: `${r.message}\n${HOME_HELD_LINE}` };
      if (r === null || r.behavior !== "allow") return r;
      await grants?.(opts.signal);
      const stop = await this.#gate(opts.signal);
      if (stop === undefined) return r;
      return { behavior: "deny", message: stop };
    };
  }

  /** Tests: the pause at a turn's start for a runtime whose `life` the test sets (`#promptHold`). */
  promptHoldForTest(life: IncarnationLife): HookCallbackMatcher {
    return this.#promptHold(life);
  }

  /** Tests: what `#closeIncarnation` does to the holds first (`life` marked, every hold let go), and what is carried to
   *  lead the next turn. */
  closeHoldsForTest(life: IncarnationLife, kind: "reopen" | "end"): void {
    life.closing = kind;
    this.#releasePromptHolds("closing");
  }

  carriedForTest(): string[] {
    return [...this.#carry];
  }

  #releasePromptHolds(why: "interrupt" | "closing"): void {
    for (const h of this.#promptHolds) {
      h.why ??= why;
      h.release.abort();
    }
  }

  /** The pause at a model turn's start (§9.2: a paused bot starts no model turn). The runtime runs `UserPromptSubmit`
   *  before every turn's first request, its own included (a background task's notification starts one when the task
   *  finishes or is stopped, with no host turn asking), and before an input folds in. While the pause holds the
   *  session it waits; resumed, the turn goes on. The user's interrupt, the session's end and a lease that went
   *  elsewhere let it go blocked instead, so no request goes out; an interrupted turn's text leads the next turn.
   *  `life` is the runtime's own: once its close has begun, a turn's start it reaches (it was still starting when the
   *  close began, or a late one) is blocked at once, never held, so the model is never asked and the close never waits
   *  out its grace for a hold made after it released them all. */
  #promptHold(life: IncarnationLife): HookCallbackMatcher {
    return {
      timeout: PROMPT_HOLD_TIMEOUT_S,
      hooks: [async (raw, _id, { signal }) => {
        // A turn no host turn covers (the runtime's own) asks what a host turn asked before it started: `mayStart`,
        // no while paused, or while this computer isn't the runner or hands its bots back. One the host started, and
        // an input folding into it, ask `mayAct`: a hand-back lets the running turn finish.
        // A prompt that is none of the running host turn's pushes is the runtime's own turn too (a background task's
        // notification it started just before the host turn's first push): it is handed over, or run as its own, never
        // taken for the host turn's input.
        const live = this.#turn !== undefined && !this.#turn.ended ? this.#turn : undefined;
        const asked = (raw as { prompt?: unknown }).prompt;
        const ours = live !== undefined && typeof asked === "string" && (asked === live.start.text || live.unfolded.some((p) => p.text === asked));
        const own = live === undefined || !ours;
        const ctx = this.#ctx as WakeContext;
        // A turn of the runtime's own, where the host takes wakes (lane D): it ends here before any request, and the
        // notification goes to the host, which folds it into a running turn or starts one (through its `mayStart`) that
        // reaches this driver as any turn does, logged, its usage counted.
        if (own && typeof ctx.wake === "function") {
          const inc = this.#inc;
          const prompt = (raw as { prompt?: unknown }).prompt;
          // Matched by the task id its notification names: a notification taken inside a host turn leaves an entry
          // behind (bounded), which no later wake takes for its own.
          const w = wakeFor(typeof prompt === "string" ? prompt : "", inc?.ended ?? []);
          inc?.wakes.push(w);
          return { decision: "block" as const, reason: "Handed to the host as a background task's input." };
        }
        // Run as the runtime's own inside the host turn (no host taking wakes): its frames and its result are not the
        // host turn's input's.
        if (own && live !== undefined) live.foreign += 1;
        const may = own && ctx.mayStart !== undefined && ctx.whenMayStart !== undefined
          ? { now: () => ctx.mayStart!(), when: (sig: AbortSignal) => ctx.whenMayStart!(sig) }
          : { now: () => ctx.mayAct(), when: (sig: AbortSignal) => ctx.whenMayAct(sig) };
        if (may.now()) return {};
        const hold: { release: AbortController; why?: "interrupt" | "closing" } = { release: new AbortController() };
        // A close already under way let go of every hold it found: one made after it is let go at once too.
        if (life.closing) hold.why = "closing";
        this.#promptHolds.add(hold);
        try {
          if (hold.why === undefined) await may.when(AbortSignal.any([signal, hold.release.signal]));
        } catch {
          // let go, timed out, or the lease went elsewhere: decided below
        } finally {
          this.#promptHolds.delete(hold);
        }
        if (hold.why === undefined && !signal.aborted && !this.#stopped && may.now()) return {};
        const t = this.#turn;
        const prompt = (raw as { prompt?: unknown }).prompt;
        // A runtime closed to REOPEN (a model or effort change, its settings changed, a resume) while the session goes
        // on: the prompt is refused here (paused: nothing runs) and carried, to lead the session's next turn, never lost.
        // A reopen happens only between runtime turns (`#ensureOpen`, at a host turn's start or after one's runtime turn
        // ended; the host runs one turn at a time and folds the rest), so what reaches here is the runtime's own turn (a
        // background task's notification where the host takes no wakes) or a late fold.
        const reopening = hold.why === "closing" && life.closing === "reopen" && !this.#stopped;
        const reason = hold.why === "interrupt" ? "Interrupted while the bots were paused."
          : reopening ? "The bot's runtime restarted while the bots were paused; this is kept for the next turn."
            : hold.why === "closing" || this.#stopped ? "The session ended while the bots were paused."
              : signal.aborted ? "The bots stayed paused too long." : "Stopped: this environment no longer runs the bot.";
        // One of the host's inputs is never carried: not taken, it goes back to the host's line.
        const hostInput = t !== undefined && typeof prompt === "string" && [t.start, ...t.unfolded].some((p) => p.index !== undefined && p.text === prompt);
        if (reopening && typeof prompt === "string" && !hostInput) this.#carry.push(prompt);
        else if (t !== undefined && typeof prompt === "string" && prompt === t.start.text) {
          if (hold.why === "interrupt") {
            if (!hostInput) this.#carry.push(prompt);
          } else t.heldOff = reason;
        }
        return { decision: "block" as const, reason };
      }],
    };
  }

  /** Why the fence refuses one of the session's own file tool calls (`fileToolFenceRefusal`), or undefined. */
  /** The user's home and OS for the sandbox's deny spellings (`botSandbox`), as the session's file fence knows them. */
  #denyFormsHome(): { userHome?: string; os?: Os } {
    const f = this.#fileFence;
    return { ...(f?.userHome === undefined ? {} : { userHome: f.userHome }), ...(f?.os === undefined ? {} : { os: f.os }) };
  }

  /** Where a call runs (`TreeRouter`): local without a tree. A Bash call that runs on this computer clears its folder
   *  on another one. A router that throws never lets the call through untouched: it is refused. */
  #route(name: string, toolInput: unknown): TreeRoute {
    if (this.#router === undefined) return { kind: "local" };
    try {
      const route = blocking("bot driver: tree route", () => this.#router!.route(name, toolInput));
      if (name === "Bash" && route.kind !== "other" && route.kind !== "refused") {
        this.#router.settled(route, undefined, typeof (toolInput as { command?: unknown } | null)?.command === "string" ? (toolInput as { command: string }).command : undefined);
      }
      return route;
    } catch (e) {
      return { kind: "refused", reason: `MOSS couldn't tell which environment this call runs on: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  /** A search's hits the person's read rules rule out are dropped by MOSS itself (not only by the runtime's matcher). A rules reader
   *  that throws hides every hit (a read that can't be checked is not shown). */
  #personHidden(): ((path: string) => boolean) | undefined {
    const userHome = this.#fileFence?.userHome;
    if (userHome === undefined || this.#d.readRules === undefined) return undefined;
    const os = this.#fileFence?.os;
    return (path) => {
      try {
        const person = this.#d.readRules?.();
        return person !== undefined && personReadDenied(path, person, { userHome, ...(os === undefined ? {} : { os }) }) !== undefined;
      } catch { return true; }
    };
  }

  /** Whether this session works with no sandbox now. One that can't be told is not. */
  #openNow(): boolean { try { return this.#d.open?.(this.#ctx) === true; } catch { return false; } }
  /** Whether what it does with no sandbox is judged first; unknown is yes. */
  #judgesNow(): boolean { try { return this.#d.judges?.(this.#ctx) !== false; } catch { return true; } }
  /** The folder each command starts in (the runtime's `tool_cwd`: where an earlier `cd` left the shell), by its call, for the check that follows. */
  readonly #commandCwd = new Map<string, string>();
  /** What asks the other environments for a call's write access to their folders, for a command this one's own check looks at first. */
  readonly #grantsAfter = new Map<string, (signal: AbortSignal) => Promise<void>>();

  #fileFenceRefusal(input: ToolUseInput): string | undefined {
    if (this.#fileFence === undefined) return undefined;
    const fenced = this.#openNow() ? undefined : fileToolFenceRefusal(input.tool_name ?? "", input.tool_input, this.#fileFence, this.#ctx.paths.scratch);
    if (fenced !== undefined || this.#fileFence.userHome === undefined) return fenced;
    // The person's own read rules, in plain words for a plain path (the runtime's rule check refuses the rest, and every
    // rule again behind this one). Read now, as the sandbox is: ones that can't be read refuse the call.
    const person = this.#d.readRules?.();
    if (person === undefined) return undefined;
    return personReadFileRefusal(input.tool_name ?? "", input.tool_input, person, { cwd: this.#ctx.paths.scratch, userHome: this.#fileFence.userHome, ...(this.#fileFence.os === undefined ? {} : { os: this.#fileFence.os }) });
  }

  /** Lane XC, the very last `PreToolUse` hook: a call `#preTool` found on another computer's path runs there through
   *  the tree (`TreeTools.run`), and this hook ANSWERS it (agent SDK 0.0.87's `toolResult`): the runtime's own tool
   *  never runs, and the result carries a true error flag. Last, so every other hook (the pause, the plugins, the fence,
   *  the trailing gate) has had its say and a deny from any of them wins before anything runs elsewhere. The holder
   *  judges the call by its own level, saved rules and fence (`service.ts`, `judgePeer`); a card it needs comes back
   *  through this computer's broker (`askUser`). Bash on another computer moves the session's tree folder, shown on
   *  the result's first line when it changes.
   *
   *  The limit (agent SDK 0.0.87): the answer is made INSIDE PreToolUse, so the other computer acts before this
   *  computer's runtime reaches its own final decision for the call. So this computer's checks are made here first:
   *  the pause and the lease (#preTool, the trailing gate, again here, and after any card there); the plugins'
   *  tool.before (a deny refuses, a rewrite is what runs, an ask raises this computer's card before anything goes); the
   *  tree router's refusals; the run-later floor for a file tool's write (`remoteFloor`); and the level, never wider
   *  than the session's own, the bot's on this computer or the holder's. A later deny can't come in this driver's
   *  session: every PreToolUse hook is this driver's (no base hooks, `settingSources: []`, so no settings' hooks or
   *  rules), this hook is the last, the session runs in permission mode "default" (never plan), none of this computer's
   *  saved rules or Tools-tab settings applies to a built-in tool (the rules only allow; the settings are plugin
   *  tools'), and `#gatedCanUseTool` lets through a call this hook answered (keyed on the answer it recorded) without
   *  judging it again. */
  #treeHandOff(): HookCallbackMatcher {
    return {
      failClosed: true,
      timeout: TOOL_HOOK_TIMEOUT_S,
      hooks: [async (raw, toolUseId, opts) => {
        // A Bash call's turn in the session's line (`#bashTurn`) ends with its hand-off, however it ends.
        try {
          return await this.#handOff(raw, toolUseId, opts.signal);
        } finally {
          this.#bashTurnDone((raw as ToolUseInput).tool_use_id ?? toolUseId ?? "");
        }
      }],
    };
  }

  /** The hand-off itself (`#treeHandOff`): the hook's side of the door. It finds the call's mark and route, runs the call
   *  through `#runOnOther` (the one body every call to another computer goes through) and answers the runtime with what
   *  came back. */
  async #handOff(raw: unknown, toolUseId: string | undefined, signal: AbortSignal): Promise<Record<string, unknown>> {
    const input = raw as ToolUseInput;
    const callId = input.tool_use_id ?? toolUseId ?? "";
    const name = input.tool_name ?? "";
    const deny = (why: string) => {
      this.#remoteCalls.delete(callId);
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } };
    };
    const mark = this.#remoteCalls.get(callId);
    // On the input as every earlier hook left it (the runtime hands each hook the one before's rewrite), routed
    // again: what runs there is what was judged here.
    const route = this.#router?.route(name, input.tool_input) ?? { kind: "local" as const };
    if (mark === undefined) {
      // Not marked, yet on another computer's path (a mark taken by the bound, or a path a later hook made): never
      // left to the runtime's own tool, which would write it into the session's folder past the file fence.
      return route.kind === "other" ? deny(`${route.computer} holds that path, and this call wasn't set to run there; try it again`) : {};
    }
    // The runtime may evaluate a call's hooks again (a policy change mid-evaluation, `evaluateWithFreshPolicy`): the
    // answer given once is given again, and the call never runs a second time there.
    if (mark.result !== undefined) return mark.result;
    // The one way out with a result: recorded on the mark as it answers (`#gatedCanUseTool` lets through only a call
    // answered here, never one merely marked), and kept for a second pass.
    const answer = (text: string, isError: boolean) => {
      // Clamped to what the runtime takes as a tool's answer (agent SDK 0.0.87, 100,000 characters) before it is kept.
      // The kept answer stays bound to this first pass's input: a second pass (the runtime's re-evaluation) gets this
      // answer whatever input it carries, and nothing runs again on the holder.
      const content = toolPreview(text, TREE_ANSWER_MAX);
      const out = { hookSpecificOutput: { hookEventName: "PreToolUse", toolResult: { content, isError } } };
      mark.answered = true;
      mark.result = out;
      return out;
    };
    if (route.kind === "refused") return deny(route.reason);
    if (route.kind !== "other" || this.#d.tree?.tools === undefined) return deny("this call no longer names another environment's path; run it again");
    const out = await this.#door!.runOnOther({ name, input: input.tool_input, callId }, route, { ...(mark.ask === undefined ? {} : { ask: mark.ask }), ...(mark.askBy === undefined ? {} : { askBy: mark.askBy }) }, signal, true);
    switch (out.kind) {
      case "answered":
        return answer(out.text, out.isError);
      case "copied": {
        // The mark stays until the answer's PostToolUse (which then leaves the holder's result unrefiltered); a call
        // denied after this hook gets none, and the bound takes its mark.
        mark.copy = { path: out.path, original: out.original, input: canonicalJson(out.updatedInput) };
        const o = { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: out.updatedInput } };
        mark.result = o;
        return o;
      }
      case "denied": {
        // The holder refused the call (the person's no on its card included): a deny in the holder's own words, here at
        // the hooks, so the call ends with them and nothing of it is checked further on this computer (its paths are the
        // other computer's; read here they would end it with a different reason). Kept on the mark like an answer, so a
        // second pass of the hooks says the same.
        if (out.held !== true) return deny(out.reason);
        const o = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: out.reason } };
        mark.result = o;
        return o;
      }
      case "local":
        return deny("this call no longer names another environment's path; run it again");
    }
  }

  /** THE DOOR for a call that is not the runtime's own hook (`tree/door.ts`): one entry for a direct call and for a nested one
   *  (a script tool's). See `TreeDoor.dispatchRoutedCall`. */
  async dispatchRoutedCall(call: RoutedCall, signal: AbortSignal): Promise<RoutedOutcome> {
    return this.#door === undefined ? { kind: "local" } : this.#door.dispatchRoutedCall(call, signal);
  }

  /** THE LOCK KEY: the device id of the computer a call runs on; pure. See `TreeDoor.computerFor`. */
  computerFor(call: { name: string; input: unknown; environment_id?: string }): string {
    return this.#door === undefined ? this.#ctx.computer : this.#door.computerFor(call);
  }

  /** An attached session's own tools (`list_environments`, `attach_environment`, `transfer_files`), and `run_tool` when another
   *  environment runs the engine (`tree/run-tool.ts`): none in a by-folder one. */
  #computerTools(): readonly CoreToolDef[] {
    if (this.#door === undefined) return [];
    const run = this.#runTool();
    // An attach answer says, in one line, how many tools that environment has that this one lacks.
    const own = this.#door.computerTools({ sendFile: false, otherToolsOn: (computer) => this.#otherTools().filter((t) => t.home !== true && t.computers.includes(computer)).length });
    return run === undefined ? own : [...own, run];
  }

  /** The tools only other environments have, for this attached session (`PluginMcp.remoteOnly`), read now. */
  #otherTools(): readonly OtherTool[] {
    if (this.#router?.shell !== "attached" || this.#d.mcp?.remoteOnly === undefined) return [];
    try { return otherToolsOf(this.#d.mcp.remoteOnly(this.#ctx)); } catch { return []; }
  }

  /** What `Glossary` finds of them: all environments, with their schemas. */
  #otherToolItems(): ReturnType<typeof otherToolItems> {
    const router = this.#router;
    const tree = this.#d.tree;
    if (router === undefined || tree === undefined || router.shell !== "attached") return [];
    return otherToolItems(this.#otherTools(), tree.directory.self(), (name) => tree.directory.get(name)?.online === true);
  }

  /** `run_tool`: offered to an attached session when another environment runs the engine; its schema is constant. */
  #runTool(): CoreToolDef | undefined {
    const router = this.#router;
    const tree = this.#d.tree;
    const mcp = this.#d.mcp;
    const door = this.#door;
    if (router === undefined || tree === undefined || mcp === undefined || door === undefined || router.shell !== "attached" || mcp.remoteOnly === undefined) return undefined;
    let names: readonly string[] = [];
    try { names = tree.names?.() ?? []; } catch { names = []; }
    if (!hasOtherEngine(names, tree.directory.self())) return undefined;
    const ctx = this.#ctx;
    return runToolDef({
      attached: () => router.attachedTo,
      self: () => tree.directory.self(),
      home: () => new Set(mergedServers(this.#mcpServers(), undefined, this.#reservedNames()).flatMap((s) => s.tools.map((t) => `mcp__${s.server}__${t.name}`))),
      others: () => this.#otherTools(),
      environment: (named) => namedEnvironment({ nameOf: (id) => door.environmentNameOf(id), ...(tree.phones === undefined ? {} : { phones: () => tree.phones!() }), directory: tree.directory }, named),
      run: async (c) => {
        const epoch = this.#d.epoch?.();
        const sessionLevel = mcp.level?.(ctx);
        const call = (signal: AbortSignal | undefined) => mcp.runner.run(c.server, c.tool, c.input, {
          session: ctx.sessionId, as: ctx.caller, callId: c.callId ?? `run-tool-${crypto.randomUUID()}`, at: c.at, inlineImages: true,
          ...(epoch === undefined ? {} : { epoch }), ...(signal === undefined ? {} : { signal }), ...(sessionLevel === undefined ? {} : { sessionLevel }),
        });
        const { pause } = this.#pauseEnds();
        const plugin = this.#otherTools().find((t) => t.server === c.server && t.tool === c.tool)?.plugin;
        if (pause === undefined || plugin === undefined || !actsOnScreen({ plugin })) return (await call(c.signal)).result;
        const ended = await endedByPause(pause.gate, c.signal, call, () => pause.lifted(c.signal));
        return "paused" in ended ? { content: [{ type: "text", text: ended.paused }], isError: true } : ended.result.result;
      },
    });
  }

  /** Translate a spelling only. A miss never looks up a file on another disk. */
  async #hereHint(path: string): Promise<string | undefined> {
    const tree = this.#d.tree;
    if (tree?.toTreePath === undefined) return undefined;
    let real = path;
    if (path === "~" || path.startsWith("~/")) {
      const userHome = this.#fileFence?.userHome;
      if (userHome === undefined) return undefined;
      real = path === "~" ? userHome : join(userHome, path.slice(2));
    }
    if (!isAbsolute(real)) return undefined;
    if (this.#fileFenceRefusal({ tool_name: "Read", tool_input: { file_path: real } }) !== undefined) return undefined;
    return tree.toTreePath(tree.directory.self(), real) ?? undefined;
  }

  /** The registry knows which environment is main. The door also knows phones. */
  #promptComputers(): readonly PromptComputer[] | undefined {
    const known = this.#d.computers?.();
    if (this.#router?.shell !== "attached" || !this.#door) return known;
    const all = this.#door.openingEnvironments();
    return known?.length ? [...known, ...all.filter(c => c.phone && !known.some(k => k.name === c.name))] : all;
  }

  /** The prompt's one line when the recorded attached computer is no longer paired. */
  #attachedNoteLine(): string | undefined {
    return this.#attachedLost === undefined ? undefined : "Your previous environment is no longer paired.";
  }

  /** Test seam (lane XC): what a call on another computer meets, as the runtime calls it: this driver's PreToolUse
   *  (`#preTool`), the hand-off (`#treeHandOff`), and the approval check's gate over `inner`. Nothing else uses it. Never
   *  in a release build: there `__MOSS_TEST_BUILD__` is defined `false` (scripts/build-daemon.ts), the check below folds
   *  to a throw and the rest is dead code the bundler drops; from source (`bun test`) and in a test build it works. */
  treeHooksForTest(): {
    preTool: (raw: unknown, toolUseId: string | undefined, signal: AbortSignal) => Promise<Record<string, unknown>>;
    handOff: (raw: unknown, toolUseId: string | undefined, signal: AbortSignal) => Promise<unknown>;
    canUse: (inner: CanUseTool) => CanUseTool;
    postTool: (raw: unknown, toolUseId: string | undefined, signal: AbortSignal) => Promise<Record<string, unknown>>;
    postToolFailure: (raw: unknown, toolUseId: string | undefined, signal: AbortSignal) => Promise<Record<string, unknown>>;
    /** The session's own computer tools (`list_environments`, `attach_environment`, `transfer_files`): none in a by-folder session. */
    computerTools: () => readonly CoreToolDef[];
    /** The one plain line the prompt gives when the computer recorded as attached is no longer paired. */
    attachedNote: () => string | undefined;
    /** The session's tools as a runtime opened now would get them, serialized (the core tools with the computer tools, then
     *  the plugin servers' tools, each with its name, description and input schema): the same before and after an attach. */
    toolList: () => string;
    /** What `Glossary` finds and loads, as the model calls it. */
    glossary: (input: { query?: string | string[]; load?: string | string[] }) => Promise<{ text: string; isError: boolean }>;
    /** A plugin server as a runtime opened now would get it (`routedMcpServer`, with the session's say on where each call runs). */
    pluginServer: (server: BotMcpServer) => ReturnType<typeof routedMcpServer>;
  } {
    if (typeof __MOSS_TEST_BUILD__ !== "undefined" && __MOSS_TEST_BUILD__ === false) throw new Error("treeHooksForTest isn't in a release build");
    const hook = this.#treeHandOff().hooks[0]!;
    return {
      postTool: (raw, id, signal) => this.#postTool(raw, id, signal),
      postToolFailure: (raw, id, signal) => this.#postToolFailure(raw, id, signal),
      computerTools: () => this.#computerTools(),
      attachedNote: () => this.#attachedNoteLine(),
      toolList: () => JSON.stringify([
        ...[...(this.#d.coreTools?.(this.#ctx, () => this.#origin, () => this.#started) ?? []), ...this.#computerTools()].map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
        ...mergedServers(this.#mcpServers(), undefined, this.#reservedNames()).flatMap((sv) => sv.tools.map((t) => ({ name: `mcp__${sv.server}__${t.name}`, description: t.description, inputSchema: t.inputSchema }))),
      ]),
      pluginServer: (server) => routedMcpServer({
        server, runner: this.#d.mcp!.runner, session: this.#ctx.sessionId, as: this.#ctx.caller,
        place: (tool) => this.#placeFor(server, tool),
        ...this.#pauseEnds(),
      }),
      glossary: async (input) => {
        const g = glossaryTool({
          tools: () => mergedServers(this.#mcpServers(), undefined, this.#reservedNames()).flatMap((sv) => sv.tools.map((t) => ({ name: `mcp__${sv.server}__${t.name}`, ...(t.description === undefined ? {} : { description: t.description }), inputSchema: t.inputSchema }))),
          servers: () => mergedServers(this.#mcpServers(), undefined, this.#reservedNames()),
          others: () => this.#otherToolItems(),
        });
        const r = await g.run(input);
        return { text: r.text, isError: r.isError === true };
      },
      preTool: (raw, id, signal) => this.#preTool(raw, id, signal),
      handOff: (raw, id, signal) => Promise.resolve(hook(raw as never, id, { signal } as never)),
      canUse: (inner) => this.#gatedCanUseTool(inner),
    };
  }

  /** Whether a call's input, as the hooks left it, still names another computer's path (the router, as the hand-off asks it). */
  #goesElsewhere(input: ToolUseInput): boolean {
    try { return this.#router?.route(input.tool_name ?? "", input.tool_input).kind === "other"; } catch { return false; }
  }

  /** The pause and the lease once more, after every other `PreToolUse` hook (`mergedHooks`' trailing check). */
  #trailingGate(): HookCallbackMatcher {
    return {
      failClosed: true,
      timeout: TOOL_HOOK_TIMEOUT_S,
      hooks: [async (raw, id, { signal }) => {
        // A deny here ends the call before the hand-off: its turn in the session's Bash line ends too.
        const refuse = (why: string) => {
          this.#bashTurnDone((raw as ToolUseInput).tool_use_id ?? id ?? "");
          return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } };
        };
        const stop = await this.#gate(signal);
        if (stop !== undefined) return refuse(stop);
        // A call marked for another computer that still names that computer's path runs there, judged by its holder (the
        // holder's fence, its read-denied items, the person's read rules there: tree/holder.ts), and the next hook hands it
        // off (`#treeHandOff`, which routes the input again and refuses one that no longer goes there). This computer's
        // file fence would look at the path on THIS disk, where it is a live folder: a look from the engine's own thread
        // that waits on the other computer (CI: every request unanswered while the folder answered slowly).
        const input = raw as ToolUseInput;
        const callId = input.tool_use_id ?? id ?? "";
        if (callId !== "" && this.#remoteCalls.has(callId) && this.#goesElsewhere(input)) return {};
        // The fence again, on the input as the earlier hooks left it.
        const fenced = this.#fileFenceRefusal(input);
        return fenced === undefined ? {} : refuse(fenced);
      }],
    };
  }

  /** A tool call's PreToolUse, in one place: a MODEL's call reaches it as the runtime's hook, and a PAGE's call (MCP Apps) is
   *  made to meet this very function (`#appsFor`), so the page gets all the model's call gets: the pause and the lease, the
   *  plugins' `tool.before` (deny, ask, a rewritten input), the file fence and the sandbox-escape rule. */
  async #preTool(raw: unknown, toolUseId: string | undefined, signal: AbortSignal): Promise<Record<string, unknown>> {
    const input = raw as ToolUseInput;
    const name = input.tool_name ?? "";
    const callId = input.tool_use_id ?? toolUseId ?? "";
    // Agent SDK 0.0.93 starts a round's concurrent calls' hooks together, in call order; a Bash call takes its place in
    // the session's line now, before anything here waits, so its routing (and its hand-off to another computer) comes
    // after every earlier Bash call's (`cd home/Beta/p` then `ls` in one round: `ls` runs in the new folder).
    const turn = this.#bashTurn(name, callId, signal);
    // A call the round drops while this hook still runs (agent SDK 0.0.93: a sibling's `continue: false`, an
    // interrupt; its prefetched hook is aborted) leaves nothing behind: its mark, its plugins-folder listing, a picture
    // copy, its place in the Bash line. Once this hook has answered, a late abort leaves the state alone (the runtime
    // may run the call's hooks again on a changed policy, and the mark keeps that second pass from running it twice
    // elsewhere); what a dropped call left then goes at the turn's end (`#settleTurn`).
    const abandon = () => { void this.#abandonCall(callId); };
    if (callId !== "") signal.addEventListener("abort", abandon, { once: true });
    try {
      return await this.#preToolInLine(raw, input, name, callId, signal, turn);
    } finally {
      signal.removeEventListener("abort", abandon);
      // Every way out but a call marked for the hand-off ends its turn in the line here, a throw included (the hook
      // fails closed and no PostToolUse of any kind comes for it: kept, the place would hold every later Bash call of
      // the round until the hook timeout). The hand-off ends a marked call's.
      if (!this.#remoteCalls.has(callId)) this.#bashTurnDone(callId);
    }
  }

  /** An on-demand plugin tool the person turned off since this conversation loaded it. */
  #mustLoad(name: string): boolean {
    if (this.#d.mcp?.loads?.mustLoad(this.#ctx.sessionId, name) !== true) return false;
    return mergedServers(this.#mcpServers(), undefined, this.#reservedNames()).some((s) => s.tools.some((t) => t.load !== "preload" && `mcp__${s.server}__${t.name}` === name));
  }

  /** What a call dropped before its hook answered leaves: none of it. */
  async #abandonCall(callId: string): Promise<void> {
    this.#bashTurnDone(callId);
    this.#remoteCalls.delete(callId);
    this.#outsideNamed.delete(callId);
    this.#pluginNamesBefore.delete(callId);
    await this.#dropCopy(callId);
  }

  /** A call on another computer's path (the route says so): answered by the last hook (`#treeHandOff`), once every other
   *  hook has had its say, and never without the tree's tools, nor for a call with no id to know it by (it would fall
   *  through to the runtime's own tool, on a path in this computer's scratch folder: refused, never misfiled). */
  #toOtherComputer(route: Extract<TreeRoute, { kind: "other" }>, r: { ask?: string; askBy?: string; input: unknown }, input: ToolUseInput, callId: string): Record<string, unknown> {
    if (this.#d.tree?.tools === undefined || callId === "") {
      const why = callId === "" ? `${route.computer} holds that path, and this call has no id to run it there by; try it again`
        : route.online ? `${route.computer} holds that path, and this environment can't reach another's tree` : `environment offline: ${route.computer} is offline`;
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } };
    }
    // The plugins' say goes with the call (the review's blocker 1): their ask makes the holder ask the user for it
    // (`#treeHandOff`, level "ask"), and their rewritten input is what the later hooks see and what runs there.
    this.#markRemote(callId, r.ask, r.askBy);
    const rewritten = r.input !== input.tool_input && r.input !== null && typeof r.input === "object" && !Array.isArray(r.input);
    return rewritten ? { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: r.input as Record<string, unknown> } } : {};
  }

  /** The ONE rule for when a call needs this session's live folders made, or waited for while they are made or ended, and
   *  the one place `mounts.before` is called for it:
   *   * a command that runs here (Bash, PowerShell): always, as before; one that names a path of a computer that is off fails at once and says so, never an
   *     empty folder;
   *   * a file tool whose path is in a paired computer's live folder place (`<scratch>/home/<Computer>/…` by its text,
   *     whatever the mount's state): only then, so an ordinary file tool does no mount work. A computer that is off is
   *     never waited for: the call fails at once as any call on an off computer does.
   *  `ran`: `before` was called (a file tool's route is then read again: the mount is listed once made). */
  async #liveFoldersBefore(name: string, toolInput: unknown): Promise<{ offline: string } | { ran: boolean }> {
    const mounts = this.#d.mounts;
    if (mounts === undefined) return { ran: false };
    // An attached session (its RECORDED shell mode, never the live setting) has no live folder: nothing is mounted, started or waited
    // for on its account, whatever its commands name. Only a by-folder session makes one.
    if (this.#router?.shell === "attached") return { ran: false };
    const { sessionId, paths } = this.#ctx;
    if (name === "Bash" || name === "PowerShell") {
      const off = mounts.canMount() ? this.#offlineIn((toolInput as { command?: unknown } | null)?.command) : undefined;
      if (off !== undefined) return { offline: `environment offline: ${off} is offline, so nothing in home/${off} can be read or written until it is back. The command was not run.` };
      await mounts.before(sessionId, paths.scratch);
      return { ran: true };
    }
    // An ordinary file tool does no file system or mount work: a plain string test first, and only a path that could be
    // in a live folder's place goes on to the mounts' support, the computers' names and the scratch folder's real path.
    const candidates = this.#couldBeLiveFolder(name, toolInput);
    if (candidates.length === 0 || !mounts.canMount()) return { ran: false };
    const computer = this.#liveFolderNamed(candidates);
    if (computer === undefined) return { ran: false };
    if (this.#d.tree?.directory.get(computer)?.online !== true) return { offline: `environment offline: ${computer} is offline` };
    await mounts.before(sessionId, paths.scratch, { forFileTool: true });
    return { ran: true };
  }

  /** The first paired computer that is off and whose folder the command names by a path. */
  #offlineIn(command: unknown): string | undefined {
    return this.#environmentsIn(command).find((c) => this.#d.tree!.directory.get(c)?.online === false);
  }

  /** The other environments whose live folder place a command names. */
  #environmentsIn(command: unknown): string[] {
    const tree = this.#d.tree;
    if (typeof command !== "string" || tree === undefined) return [];
    let names: readonly string[];
    try { names = tree.names?.() ?? []; } catch { return []; }
    return [...namedPaths(command, { computers: names, scratch: this.#ctx.paths.scratch, os: this.#hostOs() }).keys()].filter((c) => c !== this.#ctx.computer);
  }

  /** What a command with no sandbox that had to do with a live folder is told beside its result: why the folder isn't there on an environment that has no
   *  live folders now, and, on Linux, that `sudo` can't work in it (the stage that brings the folder ends in a bubblewrap, which never lets a program gain
   *  privileges; no other command has one). */
  #openFolderLines(name: string, toolInput: unknown, output: unknown): string[] {
    const mounts = this.#d.mounts, command = (toolInput as { command?: unknown } | null)?.command;
    if (!this.#builtOpen || mounts === undefined || typeof command !== "string" || (name !== "Bash" && name !== "PowerShell") || this.#router?.shell === "attached") return [];
    const named = this.#environmentsIn(command), why = mounts.canMount() ? undefined : mounts.whyNone?.(), c = named[0];
    if (c !== undefined && why !== undefined) return [`home/${c} isn't there for a command here: ${why}. \`cd home/${c}/…\` runs a command on ${c}, and your file tools reach home/${c}/….`];
    const { scratch } = this.#ctx.paths;
    if (why !== undefined || typeof output !== "string" || !touchesLiveFolders(command, scratch, [scratch])) return [];
    return [
      ...(NO_NEW_PRIVILEGES.test(output) ? ["sudo doesn't work in a command that uses another environment's folder (home/<Environment>). Run the sudo part as a command of its own, with nothing of home/ in it."] : []),
      // Linux: the folder is mounted for the one command, so it goes with it.
      ...(this.#hostOs() === "linux" && leftRunning(output) ? ["What this command left running can't reach home/<Environment> any more: that folder is there only until the command ends. Start such a job with run_in_background instead."] : []),
    ];
  }

  /** The paths of a file tool's call (its path fields, and a search pattern's fixed folder) that could be in a live folder's
   *  place: the ones that start at the scratch folder's `home` (a plain string test, never the disk). None for any other call. */
  #couldBeLiveFolder(name: string, toolInput: unknown): string[] {
    if (!LIVE_FOLDER_FILE_TOOLS.has(name) || this.#d.tree === undefined) return [];
    const args = (toolInput ?? {}) as Record<string, unknown>;
    const paths: string[] = [];
    for (const key of ["file_path", "notebook_path", "path"]) if (typeof args[key] === "string" && args[key].trim() !== "") paths.push((args[key] as string).trim());
    // A pattern starts in a fixed folder (the part before its first wildcard), judged as a path is.
    for (const g of [name === "Glob" ? args["pattern"] : undefined, name === "Grep" ? args["glob"] : undefined]) {
      if (typeof g !== "string") continue;
      const fixed: string[] = [];
      for (const part of g.split(/[\\/]/)) { if (/[*?[{]/.test(part)) break; fixed.push(part); }
      if (fixed.length > 0 && fixed.join("/") !== "") paths.push(fixed.join("/"));
    }
    // Only a path that starts at this session's scratch folder's `home` can be in a live folder's place: a relative
    // `home/…` (or `home\\…`), or an absolute one with `<the scratch folder's name>/home/` in it. Any other path, however
    // many `home` folders it has, is ordinary.
    const plain = (x: string) => x.replace(/\\/g, "/").toLowerCase();
    const base = plain(this.#ctx.paths.scratch).replace(/\/+$/, "").split("/").pop() ?? "";
    return paths.filter((p) => { const q = plain(p); return /^(\.\/)?home\//.test(q) || (base !== "" && q.includes(`/${base}/home/`)); });
  }

  /** The paired computer whose live folder place one of `paths` is in, by text. */
  #liveFolderNamed(paths: readonly string[]): string | undefined {
    if (this.#d.tree === undefined) return undefined;
    let names: readonly string[];
    try { names = this.#d.tree.names?.() ?? []; } catch { return undefined; }
    const self = this.#d.tree.directory.self().toLowerCase();
    const others = names.filter((n) => n.toLowerCase() !== self && n.toLowerCase() !== "memory");
    const scratch = this.#ctx.paths.scratch;
    let real = scratch;
    blocking("bot driver: scratch real path", () => { try { real = realpathSync.native(scratch); } catch { /* as the session names it */ } });
    for (const p of paths) {
      const found = liveFolderOf(p, real === scratch ? [scratch] : [scratch, real], this.#hostOs(), others);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  async #preToolInLine(raw: unknown, input: ToolUseInput, name: string, callId: string, signal: AbortSignal, turn: Promise<void>): Promise<Record<string, unknown>> {
    point("bot driver: tool call hooks start");
    this.#dropsBefore(name, callId);
    const stop = await this.#gate(signal);
    if (stop !== undefined) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: stop } };
    if (this.#mustLoad(name)) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: loadAgainMessage(name) } };
    // `run_tool`: the plugins' hooks meet the INNER tool and its arguments; a rewrite of them goes back into the call.
    const wrapped = isRunTool(name) ? innerOfRunTool(input.tool_input) : undefined;
    let r = wrapped === undefined
      ? await this.#hooks.toolBefore(this.#hookSession, { name, callId }, input.tool_input, signal)
      : await this.#hooks.toolBefore(this.#hookSession, { name: wrapped.tool, callId }, wrapped.arguments, signal);
    if (wrapped !== undefined && r.input !== wrapped.arguments && r.input !== null && typeof r.input === "object" && !Array.isArray(r.input)) r = { ...r, input: withInnerArguments(input.tool_input, r.input as Record<string, unknown>) };
    else if (wrapped !== undefined) r = { ...r, input: input.tool_input };
    if (r.deny !== undefined) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: r.deny } };
    // Every earlier Bash call of the session routed and, when it went to another computer, handed off; or this call
    // dropped meanwhile (its hook's signal), which stops waiting at once.
    if (!signal.aborted) {
      let stopWaiting!: () => void;
      const aborted = new Promise<void>((r) => { stopWaiting = r; });
      signal.addEventListener("abort", stopWaiting, { once: true });
      try { await Promise.race([turn, aborted]); } finally { signal.removeEventListener("abort", stopWaiting); }
    }
    if (signal.aborted) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "The call was stopped before it ran." } };
    // The plugins' hooks take time: the pause may have come on, or the lease gone, meanwhile. A call that asks no
    // one (a read-only tool) has no later check (`#gatedCanUseTool`), so the gate is asked again here.
    const after = await this.#gate(signal);
    if (after !== undefined) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: after } };
    // A folder the shell was given with no card (fully automatic) that stopped counting since the sandbox was drawn (the level
    // went down in this turn): the runtime keeps one sandbox for the turn, so this command is not run, the runtime's turn ends
    // after this round, and the next opens under the narrower one. Read here, before every shell command, never at the turn's start.
    if (name === "Bash" || name === "Monitor") {
      // The level went down in this turn from one with no sandbox: the open runtime has none, so nothing more runs in it.
      if (this.#builtOpen && !this.#openNow()) {
        const said = "This command was not run: the level went down, so shell commands run in the sandbox again. MOSS goes on under it now; run the command again.";
        if (this.#turn !== undefined && !this.#turn.ended) this.#continueWith = said;
        return { continue: false, stopReason: said, hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: said } };
      }
    }
    if (name === "Bash") {
      let lapsed: string[] = [];
      try { lapsed = this.#d.shellGrants?.lapsed(this.#ctx) ?? []; } catch { /* the watch never fails a call */ }
      if (lapsed.length > 0) {
        const said = `This command was not run: the level went down, so shell commands no longer write to ${lapsed.slice(0, 3).join(", ")}${lapsed.length > 3 ? " and more" : ""} (given with no card at fully automatic). MOSS goes on under the narrower sandbox: run the command again if it is still needed.`;
        if (this.#turn !== undefined && !this.#turn.ended) this.#continueWith = said;
        return { continue: false, stopReason: said, hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: said } };
      }
      // What its last run was stopped at, though it ended well or ran in the background: asked for now, before it runs.
      const call = this.#stoppedCall(r.input, signal);
      const first = call === undefined ? undefined : await this.#stoppedWrites?.before(call);
      if (first !== undefined) {
        this.#goOnWith(first.goOn);
        return { ...(first.goOn === undefined ? {} : { continue: false, stopReason: SANDBOX_CHANGED }), hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `This command was not run. ${first.say}` } };
      }
    }
    // The folder tree (lane XC): a tree path this computer holds becomes its real path, judged below as any local path;
    // one on another computer doesn't run here. A call that names no tree path is untouched.
    const routedInput = r.input !== input.tool_input && r.input !== null && typeof r.input === "object" && !Array.isArray(r.input) ? r.input : input.tool_input;
    let route = this.#route(name, routedInput);
    if (route.kind === "refused") return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: route.reason } };
    if (route.kind === "other") return this.#toOtherComputer(route, r, input, callId);
    if (route.kind === "here") r = { ...r, input: route.input };
    // The MOSS home's default-deny for the session's own file tools, on the input a plugin's hook may have changed.
    const changedInput = r.input !== input.tool_input && r.input !== null && typeof r.input === "object" && !Array.isArray(r.input);
    // Windows (lane WS9): judged in the very spelling the tool will be given (`windowsFileToolInput`, below), so the fence
    // decides on the path that is opened, never on another spelling of it.
    // Both spellings are judged, the one written and the one opened: either refused is refused.
    const writtenInput = changedInput ? r.input : input.tool_input;
    const openedInput = blocking("bot driver: Windows file tool input", () => windowsFileToolInput(name, writtenInput, this.#ctx.paths.scratch));
    const shell = name === "Bash" || name === "PowerShell";
    // A file tool on a live folder's own path: the folder made (or waited for) BEFORE the fence looks at the path, so the
    // fence meets it as it meets a live mount's (listed: it is the other computer's, which its holder judges) and the engine
    // never looks into the folder on this disk; a computer that is off is refused at once. One rule with the shell's
    // (`#liveFoldersBefore`), whose own call comes after the fence below, as it always did.
    if (!shell) {
      const live = await this.#liveFoldersBefore(name, writtenInput);
      if ("offline" in live) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: live.offline } };
      if (live.ran) {
        // The folder's mount is listed again now: the same path goes to its computer through the tree, as with a live mount.
        route = this.#route(name, routedInput);
        if (route.kind === "refused") return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: route.reason } };
        if (route.kind === "other") return this.#toOtherComputer(route, r, input, callId);
      }
    }
    point("bot driver: before the file fence");
    const fenced = blocking("bot driver: file fence", () => this.#fileFenceRefusal({ tool_name: name, tool_input: writtenInput })
      ?? (openedInput === undefined ? undefined : this.#fileFenceRefusal({ tool_name: name, tool_input: openedInput })));
    if (fenced !== undefined) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: fenced } };
    // A command that runs here: the other computers' live folders in the scratch folder made first (lane XC's mount; never
    // throws: what can't be had is told once after the command), or waited for while they are made or ended.
    if (shell) {
      point("bot driver: live folders before a command");
      const live = await this.#liveFoldersBefore(name, writtenInput);
      if ("offline" in live) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: live.offline } };
      point("bot driver: live folders ready");
    }
    if (name === "Bash" || name === "PowerShell") {
      // Its write grants on the other computers, asked now, where a card may wait for the person (never in the
      // runtime's per-command callback); for exactly this call's command text.
      const command = (writtenInput as { command?: unknown } | null)?.command;
      // The holder's card for them carries the turn's origin, and the pause and the lease are asked again after the
      // person's answer (as any tree call's card).
      if (typeof command === "string" && callId !== "") {
        const ask = async (signal: AbortSignal): Promise<void> => {
          point("bot driver: write grants asked");
          await this.#d.mountWrites?.before({
            session: this.#ctx.sessionId, scratch: this.#ctx.paths.scratch, toolUseId: callId, command, signal,
            ...(this.#origin === undefined ? {} : { origin: this.#origin }),
            afterAnswer: async () => { const stop = await this.#gate(signal); if (stop !== undefined) throw new Error(stop); },
          });
        };
        // A command this environment's own check looks at first (below) asks the others once that let it run: one that waits for the person here, or is
        // refused, isn't asked about there too.
        if (name === "Bash" && this.#openNow() && this.#judgesNow()) { if (this.#grantsAfter.size > 500) this.#grantsAfter.clear(); this.#grantsAfter.set(callId, ask); }
        else await ask(signal);
      }
      // A command that asks to run OUTSIDE the sandbox and names a live folder's path: no mount launcher reaches it (on
      // Linux it sees the empty folder; on macOS it can't write there without a grant): its result says so.
      point("bot driver: write grants settled");
      if (typeof command === "string" && callId !== "" && this.#d.mounts !== undefined && !this.#builtOpen && (writtenInput as { dangerouslyDisableSandbox?: unknown } | null)?.dangerouslyDisableSandbox === true) {
        const named = [...namedPaths(command, { computers: this.#d.mounts.folders(this.#ctx.sessionId), scratch: this.#ctx.paths.scratch, os: this.#hostOs() }).keys()];
        if (named.length > 0) this.#outsideNamed.set(callId, named);
      }
    }
    // A command asking to leave the sandbox always reaches the approval check: the runtime handles a hook's ask
    // before its own allow rules and permission mode, and the check cards every such call. Seen on the input as
    // the plugins left it (a hook that strips the flag leaves a sandboxed call, which needs no card; one that
    // adds it is caught here). Anything but exactly `true` is refused outright, never passed through unflagged.
    // With no sandbox, at a level that judges risk: never let through by the runtime's own rule for what only reads, which knows nothing of keys. The check
    // answers a harmless command at once and has the reviewer read any other.
    if (r.ask === undefined && this.#openNow() && this.#judgesNow()) {
      const at = (raw as { tool_cwd?: unknown }).tool_cwd;
      if (name === "Bash" || name === "PowerShell" || name === "Monitor") {
        if (callId !== "" && typeof at === "string") { if (this.#commandCwd.size > 500) this.#commandCwd.clear(); this.#commandCwd.set(callId, at); }
        r = { ...r, ask: "MOSS looks at a command before it runs." };
      } else if (this.#fileFence !== undefined && fileToolFenceRefusal(name, writtenInput, this.#fileFence, this.#ctx.paths.scratch) !== undefined) {
        r = { ...r, ask: "MOSS looks at this place before it is opened." };
      }
    }
    const escape = this.#openNow() ? undefined : outsideSandboxHookDecision(name, changedInput ? r.input : input.tool_input, typeof (raw as { agent_id?: unknown }).agent_id === "string" ? { agentId: (raw as { agent_id: string }).agent_id } : {});
    if (escape !== undefined) {
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: escape.decision,
          permissionDecisionReason: escape.reason,
          ...(changedInput ? { updatedInput: r.input as Record<string, unknown> } : {}),
        },
      };
    }
    const changed = r.input !== input.tool_input && r.input !== null && typeof r.input === "object" && !Array.isArray(r.input);
    // Windows (lane WS9): a file tool's path in the disk's one spelling (`windowsFileToolInput`), so the runtime's
    // read-before-edit check keys a Read and the Edit of the same file alike, whatever spellings the model used. The very
    // input the fence judged above (`openedInput`), never one resolved a second time (the reviewer's nit).
    const updated = openedInput ?? (changed ? (r.input as Record<string, unknown>) : undefined);
    if (r.ask !== undefined || updated !== undefined) {
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          ...(r.ask !== undefined ? { permissionDecision: "ask" as const, permissionDecisionReason: r.ask } : {}),
          ...(updated !== undefined ? { updatedInput: updated } : {}),
        },
      };
    }
    return {};
  }

  /** A tool call's PostToolUse, in one place (the model's and a page's, as `#preTool`): the plugins' `tool.after` and the observer. */
  async #postTool(raw: unknown, toolUseId: string | undefined, signal: AbortSignal): Promise<Record<string, unknown>> {
    point("bot driver: tool call after hooks start");
    const input = raw as ToolUseInput;
    const name = input.tool_name ?? "";
    this.#stoppedNoted(raw, input.tool_use_id ?? toolUseId ?? "");
    this.#bashTurnDone(input.tool_use_id ?? toolUseId ?? "");
    this.#dropsAfter(input.tool_use_id ?? toolUseId ?? "");
    // A Read of another computer's picture or PDF, run on this computer's copy: the copy goes now, and the result names
    // the file the model asked for, never the copy (a picture's result is its image alone; the text is the PDF note).
    const copy = this.#copies.get(input.tool_use_id ?? toolUseId ?? "");
    if (copy !== undefined) await this.#dropCopy(input.tool_use_id ?? toolUseId ?? "");
    const response = copy === undefined ? input.tool_response : withOriginalPath(input.tool_response, copy);
    // A call another computer answered was fenced there (its holder's fence, on its own disk): this computer's search
    // fence has no say over its paths.
    const remote = this.#remoteCalls.delete(input.tool_use_id ?? toolUseId ?? "");
    // A search's hits through a link out of the session's folders are dropped before anyone sees them, plugins too.
    const fenced = this.#fileFence === undefined || remote ? undefined : blocking("bot driver: search output fence", () => fenceSearchOutput(name, input.tool_response, this.#fileFence!, this.#ctx.paths.scratch, input.tool_input, this.#personHidden(), this.#openNow()));
    // Linux (0.0.90): the roots the runtime's own walk dropped this command, said in plain words too.
    const noted = remote || name !== "Bash" ? undefined : droppedRootsNote(fenced ?? input.tool_response);
    // 0.0.106: a write root left out of the command's sandbox (the command still ran): one log line, the paths and the reasons.
    if (!remote && name === "Bash") this.#logWriteRootNotes(input.tool_response);
    point("bot driver: plugins' tool.after");
    // `run_tool`: the plugins' `tool.after` and the observer see the INNER tool and its arguments.
    const wrapped = isRunTool(name) ? innerOfRunTool(input.tool_input) : undefined;
    const seenName = wrapped?.tool ?? name;
    const seenInput = wrapped !== undefined ? wrapped.arguments : copy === undefined ? input.tool_input : { ...(input.tool_input as Record<string, unknown>), file_path: copy.original };
    const result = await this.#hooks.toolAfter(this.#hookSession, { name: seenName, callId: input.tool_use_id ?? toolUseId ?? "" }, seenInput, noted ?? fenced ?? response, signal);
    try { this.#d.observe?.toolResult?.(this.#ctx, seenName, response, seenInput); } catch { /* an observer never fails the call */ }
    // A core tool asked for the turn to end here (`#continueWith`): the runtime stops after this round, and `turn`
    // goes on in a new runtime turn.
    const stop = this.#continueWith !== undefined ? { continue: false, stopReason: SANDBOX_CHANGED } : {};
    // A command that ran here, failed, and names another computer's path: told where that path is, beside its result.
    const failedHere = !remote && name === "Bash" && typeof input.tool_response === "string" && bashFailed(input.tool_response);
    // And a command that ran in the sandbox and failed for want of a network: the one line saying it can be asked to run outside.
    const lines = [failedHere ? this.#elsewhereHint(input.tool_input, this.#ctx.computer) : undefined, failedHere ? noNetworkHint(input.tool_input, input.tool_response as string, true, this.#ctx.kind === "bot", remote || this.#builtOpen) : undefined].filter((l): l is string => l !== undefined);
    if (failedHere) { const j = this.#junctionHint(input.tool_input, input.tool_response); if (j !== undefined) lines.push(j); }
    if (!remote && name === "Bash" && typeof input.tool_response === "string") { const c = this.#closedLine(input.tool_input, input.tool_response, failedHere); if (c !== undefined) lines.push(c); }
    const hidden = this.#privateLine(name, input.tool_response);
    if (hidden !== undefined) lines.push(hidden);
    // The live folders' lines (lane XC), each said ONCE and consumed here, so carried whatever happens to the result.
    const once: string[] = [];
    // A computer whose live folder can't be had: said once per session, after the first command that ran here since.
    point("bot driver: live folder notes");
    if (!remote && (name === "Bash" || name === "PowerShell") && this.#d.mounts !== undefined) once.push(...this.#d.mounts.notes(this.#ctx.sessionId));
    // Its write grants let go, and the changes through a live folder that were refused, said once.
    if (!remote && (name === "Bash" || name === "PowerShell") && this.#d.mountWrites !== undefined) {
      const command = (input.tool_input as { command?: unknown } | null)?.command;
      const refused = typeof command === "string" ? await this.#d.mountWrites.after({ session: this.#ctx.sessionId, toolUseId: input.tool_use_id ?? toolUseId ?? "", command, result: input.tool_response }) : undefined;
      if (refused !== undefined) once.push(refused);
    }
    point("bot driver: write grants let go");
    const outside = this.#outsideNote(input.tool_use_id ?? toolUseId ?? "");
    if (outside !== undefined) once.push(outside);
    if (!remote) once.push(...this.#openFolderLines(name, input.tool_input, input.tool_response));
    if (!remote && failedHere && blocking("bot driver: scratch home look", () => this.#homeHeldOnce(name, input.tool_input))) once.push(HOME_HELD_LINE);
    lines.push(...once);
    const hint = lines.length > 0 ? lines.join("\n") : undefined;
    if (hint !== undefined && result === input.tool_response) return { ...stop, hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: hint } };
    const onceText = once.length > 0 ? once.join("\n") : undefined;
    if (result === input.tool_response) return stop;
    // A picture's result is its image block alone (the runtime's Read hands the model no text with it): replacing the
    // text would drop the picture, so only a plugin's own change replaces it.
    if (copy !== undefined && result === response && typeof response === "string" && response.startsWith("[image: ")) return stop;
    // A changed result (the dropped-roots note, a plugin's tool.after) still carries the live folders' once-said lines:
    // never lost because the text changed.
    const carried = onceText !== undefined && typeof result === "string" ? `${result}\n${onceText}` : result;
    return { ...stop, hookSpecificOutput: { hookEventName: "PostToolUse", ...(name.startsWith("mcp__") ? { updatedMCPToolOutput: carried } : { updatedToolOutput: carried }), ...(onceText !== undefined && typeof result !== "string" ? { additionalContext: onceText } : {}) } };
  }

  /** What stands behind a way to a service through MOSS (`closed-sign-ins.ts`). */
  #ways(): WayDeps {
    const small = this.#d.small;
    return { plugins: this.#d.registry?.list() ?? [], proposes: this.#ctx.kind === "bot" && (small === undefined || small.coreTools.has(SUGGEST_NAME)) };
  }

  /** The line beside a command that was stopped at a closed sign-in place; one that ran outside the sandbox was stopped at none. */
  #closedLine(toolInput: unknown, output: string, failed: boolean): string | undefined {
    const { command, dangerouslyDisableSandbox } = (toolInput ?? {}) as { command?: unknown; dangerouslyDisableSandbox?: unknown };
    const { userHome, os = this.#hostOs() } = this.#denyFormsHome();
    if (this.#builtOpen || userHome === undefined || typeof command !== "string" || dangerouslyDisableSandbox === true) return undefined;
    const at = blocking("bot driver: closed place look", () => closedPlaceOf({ command, output, userHome, os, failed }));
    return at === undefined ? undefined : closedPlaceLine(at, { ...this.#ways(), outside: this.#ctx.kind === "bot" });
  }

  /** The services whose private pages were spoken of already: once each in a session. */
  readonly #privateSaid = new Set<string>();
  /** The line beside a WebFetch that a service's page answered as a private one does. */
  #privateLine(name: string, response: unknown): string | undefined {
    if (!/(?:^|__)WebFetch$/.test(name)) return undefined;
    const text = typeof response === "string" ? response : Array.isArray(response) ? response.map((b) => (b as { text?: unknown } | null)?.text).filter((t) => typeof t === "string").join("\n") : "";
    const service = privatePageOf(text);
    if (service === undefined || this.#privateSaid.has(service)) return undefined;
    this.#privateSaid.add(service);
    return privatePageLine(service, this.#ways());
  }

  /** A shell call as `approvals/stopped-writes.ts` takes it; undefined for one that runs outside the sandbox. */
  #stoppedCall(input: unknown, signal: AbortSignal): StoppedCall | undefined {
    const i = input as { command?: unknown; description?: unknown; dangerouslyDisableSandbox?: unknown } | null;
    if (this.#stoppedWrites === undefined || this.#builtOpen || typeof i?.command !== "string" || i.dangerouslyDisableSandbox === true) return undefined;
    return { command: i.command, ...(typeof i.description === "string" ? { description: i.description } : {}), signal, canGoOn: this.#turn !== undefined && !this.#turn.ended && this.#continued < MAX_CONTINUATIONS };
  }

  #goOnWith(note: string | undefined): void {
    if (note !== undefined && this.#turn !== undefined && !this.#turn.ended) this.#continueWith = note;
  }

  /** A command that failed: the folders the sandbox stopped it at, asked for (a card can wait for a person, so this is a hook of its own with the long bound). */
  async #stoppedFailure(raw: unknown, signal: AbortSignal): Promise<Record<string, unknown>> {
    const input = raw as ToolUseInput;
    const call = input.tool_name === "Bash" ? this.#stoppedCall(input.tool_input, signal) : undefined;
    const writes = call === undefined ? [] : stoppedWritesOf(raw);
    if (call === undefined || writes.length === 0) return {};
    const r = await this.#stoppedWrites!.failed(call, writes);
    if (r === undefined) return {};
    this.#goOnWith(r.goOn);
    return { ...(r.goOn === undefined ? {} : { continue: false, stopReason: SANDBOX_CHANGED }), hookSpecificOutput: { hookEventName: "PostToolUseFailure", additionalContext: r.say } };
  }

  /** A command that ended well, or went to the background: remembered for its next try. */
  #stoppedNoted(raw: unknown, callId: string): void {
    const input = raw as ToolUseInput;
    const command = (input.tool_input as { command?: unknown } | null)?.command;
    if (this.#stoppedWrites === undefined || input.tool_name !== "Bash" || typeof command !== "string") return;
    if (backgroundTaskIds(input.tool_response).length > 0) {
      this.#backgroundCommands.set(callId, command);
      while (this.#backgroundCommands.size > 64) this.#backgroundCommands.delete(this.#backgroundCommands.keys().next().value!);
    }
    const writes = stoppedWritesOf(raw);
    if (writes.length > 0) this.#stoppedWrites.noted(command, writes);
  }

  /** A command's Bash note about its write roots (left out, not re-opened, read-only to it), as log lines. */
  #logWriteRootNotes(response: unknown): void {
    const leftOut = writeRootsLeftOut(response);
    if (leftOut.length > 0) this.#log(`bot driver ${this.#ctx.sessionId}: a command ran with write roots left out of its sandbox: ${leftOut.map((r) => `${r.path} (${r.reason})`).join(", ")}`);
    const notReopened = writeRootsNotReopened(response);
    if (notReopened !== "") this.#log(`bot driver ${this.#ctx.sessionId}: a command ran with write roots not re-opened, read-only to it: ${notReopened}`);
    const readOnly = writeRootsReadOnly(response);
    if (readOnly !== "") this.#log(`bot driver ${this.#ctx.sessionId}: a command ran with write roots named writable but read-only to it (a write deny covers them): ${readOnly}`);
  }

  /** A failed tool call's PostToolUseFailure, in one place (as `#postTool`): what is told the model beside the failure, and for a failed
   *  command the plugins' `tool.after` and the observers. */
  async #postToolFailure(raw: unknown, toolUseId: string | undefined, signal: AbortSignal): Promise<Record<string, unknown>> {
    const input = raw as ToolUseInput;
    this.#bashTurnDone(input.tool_use_id ?? toolUseId ?? "");
    this.#dropsAfter(input.tool_use_id ?? toolUseId ?? "");
    const remote = this.#remoteCalls.delete(input.tool_use_id ?? toolUseId ?? "");
    // A failed Read of a copy: the runtime keeps its own error text, so the
    // model is told which file the copy stood for.
    const copy = this.#copies.get(input.tool_use_id ?? toolUseId ?? "");
    if (copy === undefined) {
      const said = (raw as { error?: unknown }).error;
      // A command that exits nonzero comes back as a failure (agent runtime 0.0.115, its text still ending `[exit N]`): it
      // gets all a command that exits 0 gets. Its text is read for the write-root notes, the model told the dropped roots in
      // the call's added context (beside the text, which stays the runtime's), the plugins' `tool.after` hooks and the observers
      // see it as the text the model reads. A hook's replacement of the text goes back as the failure hook's `updatedToolOutput`,
      // as the success path returns it for PostToolUse; the runtime applies it to a failed Bash RESULT, not to a thrown error,
      // whose text is the exception's (the hook still runs there, and its replacement is dropped). Only Bash: another tool's
      // failure goes to none of them, as before (an observer reads a result as that tool's own).
      let replaced: unknown;
      const bashFailure = input.tool_name === "Bash" && typeof said === "string" ? said : undefined;
      const droppedLine = bashFailure === undefined || remote ? undefined : droppedRootsLine(bashFailure);
      if (bashFailure !== undefined) {
        if (!remote) this.#logWriteRootNotes(bashFailure);
        const call = { name: "Bash", callId: input.tool_use_id ?? toolUseId ?? "" };
        const shown = droppedLine === undefined ? bashFailure : `${bashFailure}\n${droppedLine}`;
        try {
          const changed = await this.#hooks.toolAfter(this.#hookSession, call, input.tool_input, shown, signal);
          if (changed !== shown) replaced = changed;
        } catch { /* a hook never fails the call */ }
        try { this.#d.observe?.toolResult?.(this.#ctx, "Bash", bashFailure, input.tool_input); } catch { /* an observer never fails the call */ }
      }
      // The dropped-roots line reaches the model once: in the added context, unless a plugin's replacement already holds it.
      const lineInContext = droppedLine !== undefined && !(typeof replaced === "string" && replaced.includes(droppedLine)) ? droppedLine : undefined;
      // A command another computer ran says where it ran once, in its own result (`#handOff`): never "ran on <this computer>" too.
      const lines = input.tool_name === "Bash" ? [lineInContext, remote ? undefined : this.#elsewhereHint(input.tool_input, this.#ctx.computer), typeof said === "string" ? noNetworkHint(input.tool_input, said, true, this.#ctx.kind === "bot", remote || this.#builtOpen) : undefined].filter((l): l is string => l !== undefined) : [];
      if (!remote && input.tool_name === "Bash") { const j = this.#junctionHint(input.tool_input, said); if (j !== undefined) lines.push(j); }
      if (!remote && input.tool_name === "Bash" && typeof said === "string") { const c = this.#closedLine(input.tool_input, said, true); if (c !== undefined) lines.push(c); }
      if (!remote && this.#builtOpen && this.#hostOs() === "windows" && typeof said === "string" && LIVE_FOLDER_FILE_TOOLS.has(input.tool_name ?? "")) {
        const args = (input.tool_input ?? {}) as Record<string, unknown>;
        const path = args.file_path ?? args.notebook_path ?? args.path ?? args.pattern;
        const hint = typeof path === "string" ? windowsDriveHint(path, said) : undefined;
        if (hint) lines.push(hint);
      }
      const hidden = this.#privateLine(input.tool_name ?? "", said);
      if (hidden !== undefined) lines.push(hidden);
      if (!remote && (input.tool_name === "Bash" || input.tool_name === "PowerShell") && this.#d.mounts !== undefined) lines.push(...this.#d.mounts.notes(this.#ctx.sessionId));
      if (!remote && (input.tool_name === "Bash" || input.tool_name === "PowerShell") && this.#d.mountWrites !== undefined) {
        const command = (input.tool_input as { command?: unknown } | null)?.command;
        const refused = typeof command === "string" ? await this.#d.mountWrites.after({ session: this.#ctx.sessionId, toolUseId: input.tool_use_id ?? toolUseId ?? "", command, result: said }) : undefined;
        if (refused !== undefined) lines.push(refused);
      }
      const outside = this.#outsideNote(input.tool_use_id ?? toolUseId ?? "");
      if (outside !== undefined) lines.push(outside);
      if (!remote) lines.push(...this.#openFolderLines(input.tool_name ?? "", input.tool_input, said));
      if (!remote && this.#homeHeldOnce(input.tool_name ?? "", input.tool_input)) lines.push(HOME_HELD_LINE);
      const hint = lines.length > 0 ? lines.join("\n") : undefined;
      if (hint === undefined && replaced === undefined) return {};
      return { hookSpecificOutput: { hookEventName: "PostToolUseFailure", ...(hint === undefined ? {} : { additionalContext: hint }), ...(replaced === undefined ? {} : { updatedToolOutput: replaced }) } };
    }
    await this.#dropCopy(input.tool_use_id ?? toolUseId ?? "");
    return { hookSpecificOutput: { hookEventName: "PostToolUseFailure", additionalContext: `${copy.path} was this environment's copy of ${copy.original}, made for this Read and removed now.` } };
  }

  /** The tool hooks: the pause and the lease first, then the plugins' `tool.before`; `tool.after` after the call. */
  /** A tool's result as the local model is given it: cut to what its small context takes (`SmallSession.fitted`). */
  #fitted(raw: unknown, answer: Record<string, unknown>): Record<string, unknown> {
    const small = this.#d.small;
    if (small === undefined) return answer;
    const out = (answer.hookSpecificOutput ?? {}) as Record<string, unknown>;
    const mcp = ((raw as ToolUseInput).tool_name ?? "").startsWith("mcp__");
    const key = mcp ? "updatedMCPToolOutput" : "updatedToolOutput";
    const text = small.fitted(out[key] ?? (raw as ToolUseInput).tool_response);
    return text === undefined ? answer : { ...answer, hookSpecificOutput: { hookEventName: "PostToolUse", ...out, [key]: text } };
  }

  #toolHooks(life: IncarnationLife): Partial<Record<"PreToolUse" | "PostToolUse" | "PostToolUseFailure" | "UserPromptSubmit", HookCallbackMatcher[]>> {
    const pre: HookCallbackMatcher = {
      // A hook that breaks must never wave the call through.
      failClosed: true,
      timeout: TOOL_HOOK_TIMEOUT_S,
      hooks: [(raw, toolUseId, { signal }) => this.#preTool(raw, toolUseId, signal)],
    };
    const post: HookCallbackMatcher = {
      timeout: 600,
      hooks: [async (raw, toolUseId, { signal }) => this.#fitted(raw, await this.#postTool(raw, toolUseId, signal))],
    };
    const failed: HookCallbackMatcher = {
      timeout: 600,
      hooks: [(raw, toolUseId, { signal }) => this.#postToolFailure(raw, toolUseId, signal)],
    };
    const stopped: HookCallbackMatcher = { timeout: TOOL_HOOK_TIMEOUT_S, hooks: [(raw, _id, { signal }) => this.#stoppedFailure(raw, signal)] };
    // After a call (done or failed), the next request waits while the pause holds: the call itself is never cut off,
    // and no model request goes out until the user resumes (the owner's rule: the pause stops everything).
    const after: HookCallbackMatcher = {
      timeout: TOOL_HOOK_TIMEOUT_S,
      hooks: [async (_raw, _id, { signal }) => {
        if (!this.#ctx.mayAct()) await this.#gate(signal);
        return {};
      }],
    };
    const text: HookCallbackMatcher = {
      hooks: [async (raw) => {
        const said = this.#textAtUse((raw as ToolUseInput).tool_name ?? "");
        return said === undefined ? {} : { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: said } };
      }],
    };
    // A copy that shortened itself hears again what it is at, with its next call, whether that one works or fails: what began it went with the conversation before it.
    const task = (hookEventName: "PostToolUse" | "PostToolUseFailure"): HookCallbackMatcher[] => (this.#ctx.task === undefined ? [] : [{ hooks: [async () => {
      if (!this.#taskAgain || this.#task === undefined || this.#ctx.task === undefined) return {};
      this.#taskAgain = false;
      return { hookSpecificOutput: { hookEventName, additionalContext: `${taskWords(this.#ctx.task.title)}\n\n${this.#task}` } };
    }] }]);
    return { PreToolUse: [pre], PostToolUse: [post, text, ...task("PostToolUse"), after], PostToolUseFailure: [failed, ...task("PostToolUseFailure"), ...(this.#stoppedWrites === undefined ? [] : [stopped]), after], UserPromptSubmit: [this.#promptHold(life)] };
  }

  /** The plugins folder's names before each of this bot session's shell calls (the drop), by call. */
  readonly #pluginNamesBefore = new Map<string, Set<string>>();

  #pluginNames(): Set<string> | undefined {
    const d = this.#d.pluginDrops;
    if (d === undefined) return undefined;
    return blocking("bot driver: plugins folder look", () => { try { return new Set(readdirSync(d.folder).filter((n) => !n.startsWith("."))); } catch { return undefined; } });
  }

  /** A bot's own session (its conversation or a side thread) about to run a shell call: the plugins folder as it is. */
  #dropsBefore(tool: string, callId: string): void {
    const caller = this.#ctx.caller;
    if (this.#d.pluginDrops === undefined || callId === "" || (tool !== "Bash" && tool !== "PowerShell")) return;
    if (caller.kind !== "session" || (caller.sessionKind !== "bot" && caller.sessionKind !== "side-thread")) return;
    const names = this.#pluginNames();
    if (names !== undefined) this.#pluginNamesBefore.set(callId, names);
  }

  /** The call returned: each name that appeared in the plugins folder meanwhile is this bot's drop. */
  #dropsAfter(callId: string): void {
    const before = this.#pluginNamesBefore.get(callId);
    if (before === undefined) return;
    this.#pluginNamesBefore.delete(callId);
    const now = this.#pluginNames();
    for (const name of now ?? []) if (!before.has(name)) this.#d.pluginDrops!.dropped(name, this.#ctx.botId);
  }

  async #open(hostSandbox?: { settings: SandboxSettingsConfig | undefined; person?: PersonReadRules | undefined }, lease?: NetworkLease, kept?: Omit<CopiedChat, "from">): Promise<Incarnation> {
    const ctx = this.#ctx;
    const bot = ctx.current();
    const small = this.#d.small;
    if (small !== undefined) { this.#state = { ...this.#readState(), backendSessionId: backendIdFor() }; this.#smallFull = false; }
    if (ctx.copyOf !== undefined && this.#copied === undefined) this.#copied = await this.#copyChat(ctx.copyOf);
    const copied = this.#copied ?? undefined;
    // The tasks the state says run were the last runtime's: they went with it (an engine that stopped or crashed, a reopen).
    this.#tasksCutOff();
    const state = this.#readState();
    const resume = small === undefined && await during("bot runtime: transcript check", () => this.#hasTranscript(state.backendSessionId));
    if (small === undefined && !resume) {
      // Its own record is gone, or it never had one here (the conversation came from another computer, or was the local model's so far).
      let text: string | undefined;
      try { text = this.#d.kept?.(ctx.copyOf === undefined || ctx.copyAlone === true ? ctx : Object.create(ctx, { sessionId: { value: ctx.copyOf, enumerable: true } }) as BotSessionContext); } catch { /* the host says nothing of it */ }
      this.#keptOwed = text === undefined ? undefined : { text, told: this.#ranBefore && (ctx.copyOf === undefined || ctx.copyAlone === true) };
      if (text !== undefined) this.#log(`bot driver ${ctx.sessionId}: its runtime has no record of this conversation; it goes on from the one MOSS keeps`);
    }
    const all = this.#mcpServers();
    const refused = new Set<string>();
    const merged = mergedServers(all, (r, holder) => {
      refused.add(`${r.plugin}\u0000${r.server}`);
      this.#log(`bot driver ${ctx.sessionId}: ${r.plugin}'s MCP server ${r.server} is left out: ${holder} holds that name`);
    }, this.#reservedNames());
    const servers = all.filter((s) => !refused.has(`${s.plugin}\u0000${s.server}`));
    const origin = () => this.#origin;
    const mcpServers: Record<string, McpServerConfig> = {};
    // A copy has its conversation's tools and words, and none of its ways: its text is a report.
    this.#ownThread = this.#takesMessages();
    const ownThread = copied?.ownThread ?? this.#ownThread, asBot = ctx.kind === "bot" || copied !== undefined;
    // The core tools, and `Glossary` over everything the session has (spec §6.8): it loads the on-demand tools.
    const others = (): readonly CoreToolDef[] => [...(this.#d.coreTools?.(ctx, origin, () => this.#started) ?? []), ...this.#computerTools()].filter((t) => t.name !== GLOSSARY_TOOL_NAME && (small === undefined || small.coreTools.has(t.name))).map((t) => small?.coreWords(t) ?? t).concat(ownThread ? this.#messageTools() : []).map((t) => (copied === undefined ? t : inACopy(ctx.task === undefined ? "run" : "task")(t))).map((t) => this.#endTurnAware(t));
    const ownTools = others();
    const names = botModelNames(merged, [...BOT_BUILTIN_TOOLS, ...ownTools.map(t => t.name)]);
    const promptServers = this.#promptServers(servers, names);
    // The person's read rules this runtime holds (read with the sandbox at the turn's start, or now for a direct open).
    const person = hostSandbox !== undefined ? hostSandbox.person : this.#d.readRules?.();
    this.#builtPerson = person?.signature;
    this.#builtRoutines = this.#setsRoutines();
    // A resumed chat keeps exactly its cached beginning, including the memory and environments as they stood.
    // Only an actual copy gets the routine's behaviour and shares another session's cache key.
    const previous = copied ?? (resume ? kept : undefined);
    const open = this.#openNow();
    const reuse = previous !== undefined && previous.open === open;
    const systemPrompt = small !== undefined ? small.prompt(ctx) : reuse ? previous.prompt : harnessPrompt({
      bot: { id: bot.id, name: typeof bot.name === "string" ? bot.name : (bot.name as { en: string }).en, instructions: ownThread ? inOwnThread(bot.instructions) : bot.instructions },
      ...(ownThread && others().some((t) => t.name === "CreateRoutine") ? { routines: this.#builtRoutines ? "itself" as const : "asked" as const } : {}),
      kind: asBot ? "bot" : ctx.kind, computer: ctx.computer, memory: ctx.memoryBlock(this.#router === undefined ? undefined : { shell: this.#router.shell }),
      ...(this.#router?.shell === "attached" ? { attached: true, attachedTo: this.#router.attachedTo } : {}),
      ...(this.#attachedNoteLine() === undefined ? {} : { attachedNote: this.#attachedNoteLine()! }),
      computers: this.#promptComputers(),
      ...(this.#d.mounts?.canMount() && this.#router?.shell !== "attached" ? { mounted: true } : {}),
      ...(person === undefined ? {} : person.unreadable !== undefined ? { readRulesUnreadable: true } : person.held.length === 0 ? {} : { readRulesHeld: true }),
      mcpServers: promptServers,
      ...(others().some((t) => t.name === SUGGEST_NAME) && asBot ? { proposes: true as const } : {}),
      ...(asBot && others().some((t) => t.name === FORK_NAME) ? { forks: true as const } : {}),
      folders: this.#stoppedWrites === undefined ? "tool" : "moss",
      ...(open ? { open: true } : {}),
    });
    // Keep track of notices already given in the chat. A server's new words still come at the end, once.
    if (copied !== undefined) this.#builtMcp = new Map(copied.mcp);
    else if (!reuse) this.#builtMcp = mcpFingerprint(promptServers);
    const glossary = glossaryTool({
      searchLoads: () => addsToolsAtEnd(this.#builtModel === undefined ? bot.model : modelOf(this.#builtModel)),
      modelName: names.model,
      tools: () => [...ON_DEMAND_BUILTINS.map((t) => ({ ...t, held: true })), ...others().map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, held: ON_DEMAND_CORE_TOOLS.has(t.name) })), ...mergedServers(this.#mcpServers(), undefined, this.#reservedNames()).flatMap((s) => s.tools.map((t) => ({ name: names.model(`mcp__${s.server}__${t.name}`), ...(t.description === undefined ? {} : { description: t.description }), inputSchema: t.inputSchema, held: t.load === "on-demand" })))],
      ...(this.#d.registry === undefined ? {} : { registry: this.#d.registry }),
      // A plugin's skills and agent definitions reach the session its `scope` serves (`servesScope`: an `agents` plugin's
      // no bot's, an `own-bot` one's only its own bot's) and, for an agent's or a coding session, only from plugins whose
      // `onlyBackends` name MOSS's own backend, which runs it (only-backends.ts).
      ...(this.#d.registry === undefined ? {} : { serves: (pluginId: string, entryScope?: unknown) => partsServe(this.#d.registry!, pluginId, { kind: asBot ? "bot" : ctx.kind, bot: bot.id }, entryScope) }),
      // What each plugin offers (its servers' tools and instructions), and its builder's own stopped plugins.
      servers: () => mergedServers(this.#mcpServers(), undefined, this.#reservedNames()),
      told: (change) => this.#textsTold(change),
      loaded: (tools) => this.#d.mcp?.loads?.loaded(ctx.sessionId, tools.map((n) => names.host(n))),
      ...(this.#d.mcp?.starting === undefined ? {} : { starting: () => this.#d.mcp!.starting!(ctx) }),
      ...(this.#d.mcp?.waiting === undefined ? {} : { waiting: (pluginId: string, ask: boolean) => this.#d.mcp!.waiting!(ctx, pluginId, ask) }),
      gone: { ...GONE_TWINS, ...(ownThread ? GONE_OWN_THREAD : GONE_BOT_TOOLS) },
      bot: bot.id,
      // The tools only another environment has, on the ones this session attached to: found with their schemas, run with run_tool.
      others: () => this.#otherToolItems(),
    });
    if (small === undefined) mcpServers.moss_core = coreToolsServer(() => [...others().map((t) => (ON_DEMAND_CORE_TOOLS.has(t.name) ? { ...t, load: "on-demand" as const } : t)), glossary]);
    else if (others().length > 0) mcpServers.moss_core = coreToolsServer(others);
    // What the conversation shows of a plugin tool beside its real name (`runtime-sdk/tool-display.ts`): its title, by
    // the runtime's name, and what its successful result showed, by call id. Display only: the cards, the rules and
    // the reviewer read the served name, never these.
    const titles = new Map<string, string>();
    const displays = new ToolDisplays();
    const apps = new ToolApps();
    if (this.#d.mcp !== undefined) {
      const runner = this.#d.mcp.runner;
      const route = (server: BotMcpServer, run: McpRunner, from: typeof origin, background = false) => routedMcpServer({
        server, runner: run, session: ctx.sessionId, as: ctx.caller,
        ...(background ? {} : { displays, apps: this.#appsFor(ctx, from, server, apps) }),
        place: (tool) => this.#placeFor(server, tool),
        here: (command, signal) => this.#hereFor(ctx, from, command, signal),
        says: (line) => (this.#namesFiles ? withFileIds(line) : line),
        ...this.#pauseEnds(),
        ...(this.#d.epoch === undefined ? {} : { epoch: () => this.#d.epoch!() }),
        ...(this.#d.mcp?.level === undefined ? {} : { level: () => this.#d.mcp?.level?.(ctx) }),
        // A bot's own conversation alone: a background child's calls are its parent's, asked for on its behalf and never a page's own.
        ...(background ? {} : { pages: () => this.#showsPages }),
      });
      // Only a parent call has a start function. Child calls go through the same
      // routed server with the original runner and cannot delegate again.
      const parent: McpRunner = {
        run: (server, name, input, call) => {
          const from = origin();
          const as = withBackgroundStart(call.as, (request) => {
            if (!ctx.wake || this.#stopped || life.closing || call.signal?.aborted || this.#turn?.interrupted) {
              throw new ContractError("refused", "The calling session cannot start a background child now.");
            }
            return this.#children.start(request, {
              offered: merged, current: () => mergedServers(this.#mcpServers(), undefined, this.#reservedNames()),
              namedModel: input.model, query: this.#d.query ?? sdkQuery,
              server: (s, beforeRun) => route(s, {
                run: (server, tool, args, c) => {
                  beforeRun(server, tool);
                  return runner.run(server, tool, args, c);
                },
              }, () => from, true),
              options: async (chosen, signal) => {
                if (chosen && chosen !== bot.model) {
                  const row = rowForTag(chosen);
                  if (!row || toolsRefusedFor(row)) throw new ContractError("refused", "That model cannot run these tools.");
                  const consent = await ctx.providerCheck?.(chosen, from);
                  if (!consent?.ok) throw new ContractError("refused", "That model is unavailable to this session.");
                }
                if (await this.#gate(signal) || signal.aborted) throw new ContractError("cancelled", "The session stopped.");
                await this.#hostSandboxReady();
                const child = embeddedSessionOptions(this.#d, { model: chosen ?? bot.model, effort: bot.effort, cwd });
                const hooks = this.#toolHooks(life);
                // A child's prompt is not a notification from the parent's runtime.
                delete hooks.UserPromptSubmit;
                child.hooks = mergedHooks(child.hooks, hooks, { last: { PreToolUse: [this.#trailingGate(), this.#treeHandOff()] } });
                child.canUseTool = this.#gatedCanUseTool(this.#d.canUseTool(ctx, () => from));
                child.permissionMode = "default";
                child.sandbox = this.#runtimeSandbox(this.#hostSandbox());
                child.sandboxFromHost = true;
                if (this.#d.provider) await fillProvider({ provider: (m, o) => this.#d.provider!(m, o, ctx) }, child);
                return child;
              },
              save: (task, markdown) => saveBackgroundReport(this.#d.home, cwd, task, markdown),
              wake: (w) => { this.#restWhenIdle(); return ctx.wake!(w); },
            });
          });
          return runner.run(server, name, input, { ...call, as });
        },
      };
      for (const server of merged) {
        if (server.server === "moss_core" || mcpServers[server.server] !== undefined) continue;
        for (const t of server.tools) if (t.title !== undefined) titles.set(`mcp__${server.server}__${t.name}`, t.title);
        mcpServers[server.server] = route(server, parent, origin);
      }
    }
    this.#settingsGranted = this.#d.settingsGranted?.(ctx) ?? false;
    this.#builtServers = serversSignature(this.#d.mcp === undefined ? [] : merged);
    const cwd = ctx.paths.scratch;
    mkdirSync(cwd, { recursive: true });
    const queue = createHostPromptQueue();
    const abort = new AbortController();
    const testProvider = testProviderNameFor(bot.model);
    if (hostSandbox === undefined && this.#d.sandboxReady !== undefined) await this.#hostSandboxReady();
    const sandbox = hostSandbox !== undefined ? hostSandbox.settings : this.#hostSandbox();
    this.#builtSandbox = canonicalSandbox(sandbox);
    this.#builtSandboxLoose = sandboxLessEntryHomes(sandbox);
    this.#builtSandboxJson = JSON.stringify(sandbox ?? null);
    this.#sandboxHeldSaid = undefined;
    // The level's own word opens it, never a host's settings that happen to be off.
    this.#builtOpen = isOpenSandbox(sandbox) && this.#openNow();
    try { this.#d.shellGrants?.drawn(ctx); } catch { /* the watch never fails an open */ }
    this.#stoppedWrites?.opened();
    this.#builtModel = modelKey(bot);
    this.#builtExec = small === undefined && this.#d.execTool?.(ctx.botId) === true;
    this.#builtCatalog = { provider: providerOfModel(bot.model), key: this.#catalogKey(providerOfModel(bot.model)) };
    this.#catalogHeldSaid = undefined;
    this.#builtInstructions = bot.instructions;
    this.#instructionsHeldSaid = undefined;
    // `base` carries the person's own read rules (`managedSettings`, the runtime's managed tier, from the snapshot this open
    // read): refused to its file tools by its rule check, denied to the shell by its sandbox, and kept as the session's
    // floor, so nothing MOSS draws (an allow, a mount point, a scratch folder) and no per-command answer re-opens a place
    // inside one (`fence/person-reads.ts`).
    const base = embeddedSessionOptions({ ...this.#d, readRules: () => person }, { model: bot.model, ...(bot.effort === undefined ? {} : { effort: bot.effort }), cwd });
    if (this.#builtOpen) base.env = { ...openEnv(), ...base.env };
    // This runtime's life as its hooks see it (`#promptHold`): marked closing when its close begins.
    const life: IncarnationLife = { closing: false };
    // The host's sandbox, or the runtime's default floor, with the bot's own floor over it (`botSandbox`: `BOT_SANDBOX`
    // last, the file tools held to the write roots): nothing a host asks for turns it off. A command of a bot's own
    // conversation with the user present may leave it when the person approves it on its own card
    // (`BOT_CONVERSATION_SANDBOX`, set after `botSandbox()`): the runtime then honors the call's flag, and every such
    // call was already forced to the check by the PreToolUse hook above. Anything else (a side thread, a subagent,
    // the coding agent) keeps `BOT_SANDBOX`: its commands never leave it, and a call asking to is refused by its
    // approval check. Their commands never get launchd to start what the pause can't stop (F8). The user's secret
    // places and the MOSS home's key places are read-denied in it whatever the host gives (`withSecretReads`,
    // `withBotKeyReads`): Read, Grep, Glob and the shell all meet them.
    // A session that is open at its level (`fence/open-level.ts`) has no sandbox at all, whatever kind it is.
    const drawnSandbox = this.#runtimeSandbox(sandbox);
    // (A copy's Bash is worded as its conversation's; a call of its that asks to leave the sandbox is refused by its check.)
    const runtimeSandbox = asBot && !this.#builtOpen ? { ...drawnSandbox, ...BOT_CONVERSATION_SANDBOX } : drawnSandbox;
    // Linux: THIS session's one private network namespace (keyed by its own session id: a bot's conversation, each side thread and each
    // routine have their own ids, `sessions/ids.ts`), joined by an outer stage before each command's bubblewrap. `lease` is this open's hold on
    // it (taken now: the numbers go into the options now): it goes to the runtime this open starts (below), whose process exit gives it back, or is
    // given back by `#ensureOpen` when this open settles with no runtime process. None made leaves the settings as they are.
    const joined = lease === undefined || this.#builtOpen ? undefined : await during("bot runtime: network namespace", async () => this.#d.localNetwork?.open(ctx.sessionId, lease));
    // `stop()` may have run while the namespace was being made (it finds no runtime yet): no runtime opens after the stop. This releases nothing: the
    // lease is given back by `#ensureOpen` when this open settles.
    if (this.#stopped) throw new Error("the session was stopped while its runtime was starting");
    const sandboxWithPorts = joined === undefined ? runtimeSandbox : { ...runtimeSandbox, launcher: joined.launcher as NonNullable<SandboxSettingsConfig["launcher"]> };
    // Lane XC: the shell's per-command sandbox, where this computer hands a command its mounts (dormant until then: the
    // daemon gives none). Each answer starts from a fresh copy of these settings (the runtime ends each by its object).
    this.#endCommandSandbox("the runtime reopened");
    const perCommand = this.#d.commandSandbox?.({ id: ctx.sessionId, scratch: ctx.paths.scratch, bot: ctx.botId, stop: () => void this.interrupt() }, () => structuredClone(sandboxWithPorts) as SandboxSettingsConfig, joined === undefined || joined.identities === undefined ? undefined : { identities: joined.identities });
    this.#commandSandbox = perCommand;
    const options: Options = {
      ...base,
      ...runtimeGit(),
      // With its end hook, so each command's links end with its spawn (`sandboxForEnded`), not only with the runtime.
      ...(perCommand !== undefined ? { spawnClaudeCodeProcess: (o: Parameters<SpawnClaudeCodeProcess>[0]) => this.#d.spawn(o, { sandboxFor: perCommand.sandboxFor, ...(perCommand.ended === undefined ? {} : { sandboxForEnded: perCommand.ended }) }) } : {}),
      systemPrompt,
      tools: small !== undefined ? [...small.tools] : this.#builtExec ? [...BOT_BUILTIN_TOOLS, "exec"] : [...BOT_BUILTIN_TOOLS],
      // Said to be off, not only left out: a call to one then reaches the hooks, which say what to use instead.
      disallowedTools: [...(base.disallowedTools ?? []), ...(small !== undefined ? [] : GONE_BUILTINS)],
      // `Glossary` finds and loads what isn't loaded (the agent SDK's `hostToolSearch`); `Glob` and `Grep` start
      // on-demand (§6.7 [D]), as do plugin tools their manifest doesn't preload.
      ...(small !== undefined ? { toolSearchEnabled: false, toolDescriptions: { ...small.toolWords }, persistSession: false, autoMemory: { enabled: false } } : this.#builtExec ? { execTool: true, toolSearchEnabled: false, execManualNote: scriptWords(this.#router?.shell, ctx.computer), ...(ownThread ? { topLevelNames: { ...TALKING_NAMES } } : {}) } : {
        hostToolSearch: GLOSSARY_TOOL_NAME,
        toolSearchEnabled: true,
        deferTools: ON_DEMAND_BUILTINS.map((t) => t.name),
      }),
      mcpServers,
      canUseTool: this.#gatedCanUseTool(this.#d.canUseTool(ctx, origin)),
      // The driver's hooks first, the base's kept but never allowing, and the pause and the lease again last, behind any
      // hook the runtime ranks first (hook-merge.ts).
      hooks: mergedHooks({ ...base.hooks, PreToolUse: [...(copied === undefined ? [] : [notInACopyHook(notInACopy(ctx.task === undefined ? "run" : "task"))]), goneToolsHook(ownThread ? GONE_OWN_THREAD : GONE_BOT_TOOLS, (name) => others().some((t) => t.name === name)), ...(base.hooks?.PreToolUse ?? [])] }, this.#toolHooks(life), { last: { PreToolUse: [this.#trailingGate(), this.#treeHandOff()] } }),
      permissionMode: "default",
      abortController: abort,
      includePartialMessages: true,
      // The runtime's stderr is the session's content (an error echoing a request, a tool's output): kept with the session's
      // runtime state and deleted with it, never copied into the engine log (the deletion lane, item 6).
      stderr: runtimeStderrSink({ home: this.#d.home, sessionId: ctx.sessionId, log: this.#log }),
      additionalDirectories: [ctx.paths.root],
      // The session's sandbox (`runtimeSandbox` above, with the session's network namespace where it has one).
      sandbox: sandboxWithPorts,
      // Agent runtime 0.0.95: the host's own sandbox (its `allowRead`, the session's folder of copies, counts).
      sandboxFromHost: true,
      // Every notification the runtime delivers, a completion or a Monitor event folded into a running turn included,
      // opens with the same "data, not instructions" frame as the core's own (agent SDK 0.0.71).
      notificationPreamble: TASK_NOTIFICATION_FRAME,
      ...(resume ? { resume: state.backendSessionId } : { sessionId: state.backendSessionId }),
    };
    // The hold goes to the runtime this open starts: the SDK calls the spawn hook synchronously inside `query()` (`sdk/src/query.ts` 1239), and the
    // process it returns has `exited`, which settles when the Worker has CLOSED (`runtime/src/embedded-host.ts` 190-208), never earlier; the SDK's
    // iterator may end first (it throws `AbortError` without waiting for it, `query.ts` 1820). That exit is the only way the hold comes back.
    if (joined !== undefined) {
      const inner = options.spawnClaudeCodeProcess;
      if (inner === undefined || lease === undefined) throw new Error("the session's runtime has no spawn hook to hold its network namespace for");
      const session = ctx.sessionId;
      options.spawnClaudeCodeProcess = (o) => {
        const proc = inner(o);
        lease.claimed = true;
        const give = (): void => this.#d.localNetwork?.close(session, lease);
        void proc.exited.then(give, give);
        return proc;
      };
    }
    // A bot's own chat pauses: on Claude its cache is asked to live for an hour (`sessions/cache-life.ts`). What runs as that chat asks for the same.
    const cacheLife = asBot ? botChatCacheLife(options.model) : undefined;
    if (cacheLife !== undefined) options.promptCacheLife = cacheLife;
    // A copy reads its conversation's cache: on GPT, a cache is looked up by the session's id.
    if (copied !== undefined) options.promptCacheSharedWith = copied.from;
    // Through the guarded fill (`fillProvider`): the provider sets the model's own keys and nothing else.
    if (testProvider === undefined && this.#d.provider !== undefined) await during("bot runtime: provider fill", () => fillProvider({ provider: (m, o) => this.#d.provider!(m, o, ctx) }, options));
    // `stop()` may have run during the wait above (it finds no runtime yet): no runtime starts after it. The namespace is still held (it is let
    // go only after this open has settled), and nothing was started on it.
    if (this.#stopped) throw new Error("the session was stopped while its runtime was starting");
    // The runtime's lock key follows the session's computers from its first call (and again for a runtime opened anew).
    await this.#door?.applyRuntimeHints();
    names.bind(options);
    // A script's clock stands still while a card for one of its calls waits, whoever raised it.
    const forScript = this.#builtExec ? withCardWaits(options, toolUseIdOf, (callId, waits) => { void q.setExecCard?.(callId, waits).catch(() => { /* the runtime ended */ }); }) : options;
    const q: ReturnType<typeof sdkQuery> = blocking("bot runtime: query start", () => (this.#d.query ?? sdkQuery)({ prompt: queue, options: forScript }));
    this.#generation += 1;
    let claimed = 0;
    const projector = createProjector({
      sessionId: ctx.sessionId, mode: "chat", generation: this.#generation, winterSessionId: ctx.sessionId, runtimeKind: "winter-agent",
      nextSeq: () => ++claimed,
      checkpoint: { begin: () => "begun", complete: () => undefined },
      now: () => new Date().toISOString(),
      log: { warn: (message, fields) => this.#log(`bot driver ${ctx.sessionId}: ${message} ${fields === undefined ? "" : JSON.stringify(fields)}`.trim()) },
      toolDisplayTitle: (name) => titles.get(names.host(name)),
      takeToolDisplay: (callId) => displays.take(callId),
      takeToolApp: (callId) => apps.take(callId),
    });
    this.#builtPrompt = { prompt: systemPrompt, mcp: reuse ? previous.mcp : this.#builtMcp, ownThread, exec: this.#builtExec, open };
    const inc: Incarnation = { names, query: q, life, queue, abort, projector, displays, apps, pump: Promise.resolve(), closed: false, resumed: resume, tasks: new Set(), stopping: new Set(), taskWhat: new Map(), ended: [], wakes: [] };
    const countTool = this.#d.countTool;
    if (countTool) {
      const schemas = new Map(ownTools.map(t => [t.name, t.inputSchema]));
      for (const server of merged) for (const t of server.tools) schemas.set(`mcp__${server.server}__${t.name}`, t.inputSchema);
      inc.toolCalls = new ToolCalls((name, field) => countTool(ctx.sessionId, name, field), schemas,
        (name, failed) => countTool.result?.(ctx.sessionId, name, failed));
    }
    inc.meter = this.#d.meter?.(ctx.sessionId, () => this.#ctx.current().model);
    inc.pump = this.#pump(inc);
    this.#rebuild = false;
    this.#repairHistory = false;
    if (reuse && kept !== undefined) count("bot runtime resumed with its cached prompt");
    return inc;
  }

  /** This computer's judgement for what one call does on its disk (lane XC's C), for a call of `ctx`'s: the ONE place a
   *  `HereJudge` is made (a test pins it). Undefined without a judge: then nothing of the call touches this disk. */
  #hereFor(ctx: BotSessionContext, origin: () => TurnOrigin | undefined, command: string, signal?: AbortSignal): HereJudge | undefined {
    const judge = this.#d.tree?.judgeHere;
    return judge === undefined ? undefined : mintHereJudge(command, judge(ctx, origin, signal));
  }

  /** The doors of a page drawn before MOSS started again. Undefined: the tool names no such page here any more, or its connector is gone. */
  async #pageAgain(callId: string, call: PageCall): Promise<AppSite | undefined> {
    // Its connector may still be starting, as MOSS is.
    await this.#d.mcp?.settled?.(AbortSignal.timeout(8_000), this.#ctx).catch(() => undefined);
    const server = this.#mcpServers().find((s) => s.server === call.server), tool = server?.tools.find((t) => t.name === call.tool);
    if (server === undefined || tool?.ui?.resourceUri !== call.resourceUri) return undefined;
    return this.#siteOf(this.#ctx, () => this.#origin ?? "user", server, call.resourceUri, call);
  }

  /** MCP Apps: for one plugin server of this session, what happens when a call of its succeeds: a tool that names a page is
   *  bound (the site: this server's doors only, a page's call asking this session's own gate, hooks and approval). */
  #appsFor(ctx: BotSessionContext, origin: () => TurnOrigin | undefined, server: BotMcpServer, apps: ToolApps): { put: (callId: string, call: { tool: string; input: Record<string, unknown>; result: { content: unknown[]; isError?: boolean } }) => string | undefined; drop: (callId: string) => void } | undefined {
    const svc = this.#d.mcpApps;
    if (svc === undefined) return undefined;
    return {
      drop: (callId) => apps.drop(callId),
      put: (callId, call) => {
        const resourceUri = server.tools.find((t) => t.name === call.tool)?.ui?.resourceUri, site = resourceUri === undefined ? undefined : this.#siteOf(ctx, origin, server, resourceUri, call);
        if (site === undefined) return undefined;
        apps.put(callId, svc.bind(ctx.sessionId, callId, site));
        // The model knows no call's id by itself: said here, or it could never name the page.
        return this.#ownThread ? pageLine(callId) : undefined;
      },
    };
  }

  /** The doors of one page: this server's tools and pages alone, and for its own calls the very functions a model's call goes through (`page-calls.ts`). */
  #siteOf(ctx: BotSessionContext, origin: () => TurnOrigin | undefined, server: BotMcpServer, resourceUri: string, call: Pick<PageCall, "tool" | "input" | "result">): AppSite | undefined {
    const ui = this.#d.mcp?.ui, runner = this.#d.mcp?.runner;
    if (ui === undefined || runner === undefined) return undefined;
    const doors: PageCallDoors = {
      preTool: (raw, id, signal) => this.#preTool(raw, id, signal),
      postTool: (raw, id, signal) => this.#postTool(raw, id, signal),
      canUse: (pageCtx) => this.#gatedCanUseTool(this.#d.canUseTool(pageCtx, origin)),
      here: (command, signal) => this.#hereFor(ctx, origin, command, signal),
    };
    return {
      pluginId: server.plugin, server: server.server, tool: call.tool, resourceUri, input: call.input, result: call.result, hears: true,
      listTools: async () => ui.tools(server.server, call.tool).map((t) => ({ name: t.name, ...(t.ui === undefined ? {} : { _meta: { ui: t.ui } }) })),
      readResource: (uri) => ui.read(server.server, call.tool, uri, ctx.caller),
      ...botPageCalls({ ctx, server, runner, doors, place: (tool) => this.#placeFor(server, tool), ...(this.#d.mcp?.level === undefined ? {} : { level: () => this.#d.mcp?.level?.(ctx) }) }),
    };
  }

  async #pump(inc: Incarnation): Promise<void> {
    let up = false;
    try {
      for await (const msg of inc.query) {
        up = true;
        this.#accept(inc, msg as Record<string, unknown>);
      }
    } catch (thrown) {
      this.#log(`bot driver ${this.#ctx.sessionId}: the runtime ended: ${thrown instanceof Error ? thrown.message : String(thrown)}${up ? "" : earlyReason(thrown)}`);
      const err = !up && (thrown as Error | null)?.name === "CLIConnectionError" ? new RuntimeNeverUp(inc.resumed) : thrown;
      const t = this.#turn;
      if (t !== undefined && this.#inc === inc) {
        for (const e of inc.projector.acceptError(err).persist) this.#emit(e);
        t.finish({ reason: t.interrupted ? "interrupted" : "failed", failure: "crashed", text: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      inc.closed = true;
      this.#warnings.over();
      // A copy that waited for what it had started (`goesOn`) would wait for good: it hears that it is gone, and goes on.
      const lost = this.#inc === inc && !this.#stopped && !inc.life.closing && this.#ctx.task !== undefined && (this.#turn === undefined || this.#turn.ended) ? [...inc.tasks][0] : undefined;
      if (this.#inc === inc) {
        this.#cancelRest?.();
        this.#inc = undefined;
      }
      if (lost !== undefined) {
        const ctx = this.#ctx as WakeContext;
        void Promise.resolve().then(() => ctx.wake?.({ task: lost, status: "stopped", text: "What you had left running ended with the program that ran it." })).catch((err: unknown) => this.#log(`bot driver ${ctx.sessionId}: the host refused the wake for what was lost: ${err instanceof Error ? err.message : String(err)}`));
      }
      const t = this.#turn;
      if (t?.inc === inc && !t.ended) t.finish({ reason: t.interrupted ? "interrupted" : this.#stopped ? "stopped" : "failed", failure: "crashed", text: "the runtime ended during the turn" });
    }
  }

  /** Whether this driver's runtime gets the messaging tools: a bot's own conversation, on a model that can call them. */
  #setsRoutines(): boolean { return this.#d.setsRoutines?.(this.#ctx.botId) !== false; }
  #takesMessages(): boolean {
    if (this.#d.messages === undefined || this.#d.small !== undefined || this.#ctx.kind !== "bot") return false;
    const row = rowForTag(this.#ctx.current().model);
    return row === undefined || !toolsRefusedFor(row);
  }

  readonly #talking = new Set<string>();
  readonly #warnings = new RuntimeWarnings();

  /** This conversation as a copy of it begins (`copied-chat.ts`): its runtime open and as its next turn would have it. None where it has no saved one here. */
  async copyBase(): Promise<CopiedChat | undefined> {
    if (this.#stopped || this.#d.small !== undefined || !(await this.#hasTranscript(this.#readState().backendSessionId))) return undefined;
    this.#chatCopies++;
    this.#cancelRest?.();
    try {
      // A turn that runs has it open; between turns it is brought up to what the next one would do first. (That asks the model nothing.)
      if (this.#turn === undefined || this.#turn.ended) await this.#openAlone(true);
      if (this.#builtPrompt !== undefined && !this.#stopped) return { ...this.#builtPrompt, from: this.#readState().backendSessionId };
    } catch (err) { this.copyOver(); throw err; }
    this.copyOver();
    return undefined;
  }

  /** A run that began as a copy is over. Where the conversation was asleep before and had no turn since, it goes back to sleep: a quiet routine leaves no runtime open. */
  copyOver(): void {
    this.#chatCopies = Math.max(0, this.#chatCopies - 1);
    this.#restWhenIdle();
  }

  async #whileWorking<T>(work: () => Promise<T>): Promise<T> {
    this.#working++;
    this.#cancelRest?.();
    try { return await work(); }
    finally {
      this.#working--;
      this.#restWhenIdle();
    }
  }

  /** A copy alone gives the runtime back at once. Otherwise the last thing to finish starts a full rest.
   *  Even a timer that fired can be cancelled until the close starts. From then on an open waits behind it. */
  #restWhenIdle(): void {
    this.#cancelRest?.();
    const inc = this.#inc;
    if (this.#ctx.kind !== "bot" || this.#d.small !== undefined || this.#stopped || inc === undefined || inc.closed || inc.life.closing ||
        this.#working || this.#chatCopies || inc.tasks.size || this.#children.running) return;
    const close = () => {
      this.#opening = this.#opening.then(async () => {
        if (this.#cancelRest !== cancel || this.#inc !== inc) return;
        this.#cancelRest = undefined;
        this.#onlyForCopies = false;
        await this.#closeIncarnation(inc, "end");
      }).catch((err: unknown) => this.#log(`bot driver ${this.#ctx.sessionId}: its idle runtime didn't close: ${err instanceof Error ? err.message : String(err)}`));
    };
    const timer = this.#onlyForCopies ? undefined : this.#restClock.setTimeout(close, this.#d.rest?.ms ?? CHAT_REST_MS);
    const cancel = () => {
      this.#cancelRest = undefined;
      if (timer !== undefined) this.#restClock.clearTimeout(timer);
    };
    this.#cancelRest = cancel;
    if (timer === undefined) close();
  }

  #openAlone(forCopy = false): Promise<Incarnation> {
    const open = this.#opening.then(() => {
      if (forCopy && this.#inc === undefined && !this.#working) this.#onlyForCopies = true;
      return this.#ensureOpen();
    });
    this.#opening = open.catch(() => {});
    return open;
  }

  /** The step this conversation is at, for a copy that is to begin right after it: its calls are answered, and saved, only once the next step begins. */
  #copyPoint(call: string | undefined): CopyPoint {
    return {
      calls: [...new Set([...(call === undefined ? [] : [call]), ...this.#stepCalls])],
      next: () => (this.#turn === undefined || this.#turn.ended ? Promise.resolve(false) : new Promise<boolean>((r) => { this.#stepWaits.push(r); })),
    };
  }

  /** What tells the steps of this conversation apart: the calls the model makes, and that it is asked again, which it is once their results are saved. */
  #steps(msg: Record<string, unknown>): void {
    const next = msg.type === "stream_event" && (msg.event as { type?: unknown } | undefined)?.type === "message_start";
    if (msg.type !== "assistant" && msg.type !== "result" && !next) return;
    const content = msg.type === "assistant" ? (msg.message as { content?: unknown } | undefined)?.content : undefined;
    const calls = (Array.isArray(content) ? content : []).flatMap((b: { type?: unknown; id?: unknown }) => (b?.type === "tool_use" && typeof b.id === "string" ? [b.id] : []));
    // (A message comes in pieces: one for each of its calls.)
    if (next) this.#stepCalls = [];
    else if (calls.length > 0) this.#stepCalls = [...new Set([...this.#stepCalls, ...calls])];
    this.#stepOver(msg.type !== "result");
  }
  #stepOver(on: boolean): void { for (const told of this.#stepWaits.splice(0)) told(on); }

  /** The copy this run begins with, saved under this session (`copyAlone`: only how its conversation was opened, and nothing said in it); null where there is none (its words then stand on what MOSS keeps). */
  async #copyChat(chat: string): Promise<CopiedChat | null> {
    if (this.#ctx.copyInWords === true) return null;
    const point = this.#ctx.task?.point;
    if (this.#ctx.copyAlone === true) {
      try {
        const base = await this.#d.chats?.get(chat)?.copyBase();
        if (base !== undefined) this.#copiedFrom = chat;
        return base ?? null;
      } catch (err) {
        this.#log(`bot driver ${this.#ctx.sessionId}: ${chat}'s instructions couldn't be read for it: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      }
    }
    try {
      // A copy made in the middle of a turn waits for the step that made it: until then the conversation holds a call without its answer.
      let on = point === undefined ? false : await point.next();
      const base = await this.#d.chats?.get(chat)?.copyBase();
      if (base === undefined) return null;
      this.#copiedFrom = chat;
      let saved: string | undefined;
      while (point !== undefined && saved === undefined) {
        saved = await forkSaved(this.#d.home, base.from, { calls: point.calls });
        if (saved !== undefined || !on) break;
        on = await point.next();
      }
      this.#writeState({ ...this.#readState(), backendSessionId: saved ?? await forkSaved(this.#d.home, base.from) });
      return base;
    } catch (err) {
      this.#log(`bot driver ${this.#ctx.sessionId}: ${chat} couldn't be copied for it: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** The runtime's copy goes with the run: what the run did is in MOSS's own record of it, and a conversation copied at each run would fill the disk. */
  async #dropChatCopy(): Promise<void> {
    if (this.#copiedFrom !== undefined) this.#d.chats?.get(this.#copiedFrom)?.copyOver();
    this.#copiedFrom = undefined;
    if (this.#copied === undefined || this.#copied === null) return;
    await mossSessions(this.#d.home).deleteSession(this.#readState().backendSessionId).catch((err: unknown) => this.#log(`bot driver ${this.#ctx.sessionId}: its copy of the conversation stayed: ${err instanceof Error ? err.message : String(err)}`));
  }

  /** What a tool saved is told with an id beside its path: the bot attaches files by their ids, and the library keeps this one. */
  get #namesFiles(): boolean { return (this.#ownThread || this.#copied?.ownThread === true) && this.#door?.keeps === true; }

  #messageTools(): CoreToolDef[] {
    const messages = this.#d.messages!, session = this.#ctx.copyOf ?? this.#ctx.sessionId;
    return messageTools({
      messages, session, personZone: this.#d.personZone,
      page: async (callId) => this.#d.mcpApps?.sent(session, callId),
      answers: (given) => this.#answers(given),
      out: (text) => this.#hooks.messageOut(this.#hookSession, text),
      ready: () => this.#recordChain.catch(() => {}),
      files: async (given, { title, ...sent }) => await this.#door?.showFiles(given, title, { ...sent, first: () => messages.latest(session)?.id })
        ?? { shown: [], notShown: given.map((f) => `${f.given}: files can't be shown in this conversation.`), ids: new Map(), names: new Map(), notKept: [] },
      upload: async (paths) => this.#door?.uploadFiles(paths),
      sent: (text, files) => {
        this.#draft = undefined;
        this.#writing.end();
        this.#sent.push([text, ...(files.length === 0 ? [] : [`Files: ${files.join(", ")}`])].filter((p) => p !== "").join("\n\n"));
        if (text !== "") this.#heard(text);
      },
    });
  }

  /** A message as the model writes its call: each bubble is shown when it is whole (`WordsOfCall`). While a hook may change what is sent, it comes whole. */
  #follow(t: RunningTurn, frame: unknown): void {
    const f = frame as { type?: string; index?: number; content_block?: { type?: string; id?: string; name?: string }; delta?: { type?: string; partial_json?: string } } | null;
    if (f?.type === "message_start") {
      // The model is asked again: what was begun before was never sent.
      if (this.#draft !== undefined) this.#dropDraft();
    } else if (f?.type === "content_block_start" && f.content_block?.type === "tool_use" && f.content_block.name === MESSAGE_TOOL && typeof f.content_block.id === "string") {
      if (this.#draft === undefined && !this.#hooks.rewritesReplies()) this.#draft = { call: f.content_block.id, index: f.index ?? 0, words: new WordsOfCall() };
    } else if (f?.type === "content_block_delta" && f.delta?.type === "input_json_delta" && typeof f.delta.partial_json === "string" && this.#draft?.index === (f.index ?? 0)) {
      const { words: reads, begun } = this.#draft, words = reads.push(f.delta.partial_json);
      this.#draft.begun = true;
      // A provider that gives a call in one piece: the message comes whole, and the host lets its bubbles go at a person's pace (`say`).
      if (begun !== true && reads.whole) { this.#draft = undefined; return; }
      const shown = words === "" ? "" : this.#writing.next(words);
      const to = this.#answers(reads.replyTo);
      if (shown !== "" && !t.interrupted) t.ctl.record({ type: "assistant_delta", threadId: "main", delta: shown, ...(to === undefined ? {} : { replyTo: to }) });
    }
  }

  /** The person's message the bot was given last, when they wrote it as a reply: what the bot then sends stays in that thread. */
  #thread: string | undefined;
  #heardOf(input: TurnInput, begins: boolean): void {
    if (input.from === "user") this.#thread = input.replyTo === undefined ? undefined : input.id;
    // A reaction to a message in a thread is their word there: what follows from it stays with that message.
    else if (input.from === "reaction") this.#thread = this.#d.messages?.message(this.#ctx.sessionId, input.message)?.replyTo === undefined ? undefined : input.message;
    else if (begins) this.#thread = undefined;
  }
  /** Which message one that the bot writes answers: the one it names, else the person's in their thread. */
  #answers(given: string | undefined): string | undefined { return given === undefined || given.trim() === "" ? this.#thread : replyIdOf(given); }

  /** What was shown of a message that isn't sent after all goes. */
  #dropDraft(): void {
    this.#draft = undefined;
    this.#writing.end();
    try { this.#d.messages?.unsaid(this.#ctx.sessionId); } catch { /* the session went meanwhile */ }
  }

  #emit(event: { type: string; [k: string]: unknown }): void {
    if (HOST_OWNED.has(event.type)) return;
    const t = this.#turn;
    // A turn the runtime runs on its own (a background task's notification) has no host turn: where the host takes
    // wakes (lane D's `ctx.wake`), `#promptHold` hands it over before it runs, and nothing reaches here; where it
    // doesn't, that turn's records are dropped (it was held while paused, and ran after).
    if (t === undefined || t.ended) return;
    if (this.#ownThread) {
      // Its own words stay with it, and what these tools did is in the conversation itself.
      if (event.type === "assistant_delta" || event.type === "assistant_message") { t.ctl.alive?.(); return; }
      const call = typeof event["callId"] === "string" ? event["callId"] : undefined;
      if (event.type === "tool_call" && call !== undefined && TALKING_TOOLS.has(String(event["name"]))) { this.#talking.add(call); t.ctl.alive?.(); return; }
      if (event.type === "tool_result" && call !== undefined && this.#talking.delete(call)) { if (this.#draft?.call === call) this.#dropDraft(); return; }
    }
    const message = event.type === "assistant_message" && typeof event.text === "string" ? event.text : undefined;
    // While a `message.out` hook is on, the bot's text shows only after it ran (§5.3): no streaming deltas, and each
    // record waits its turn behind the reply before it, so the log keeps the runtime's order. The same for a message whose files are being checked.
    const rewrites = this.#hooks.rewritesReplies();
    if (event.type === "assistant_delta") {
      if (rewrites) return;
      const shown = this.#writing.next(typeof event.delta === "string" ? event.delta : "");
      if (shown === "") return;
      event = { ...event, delta: shown };
    } else if (message !== undefined) this.#writing.end();
    if (rewrites || this.#recordsWaiting > 0 || (message !== undefined && takeFileForms(message) !== undefined)) {
      const said = event;
      this.#recordsWaiting += 1;
      this.#recordChain = this.#recordChain.then(async () => {
        try {
          if (message === undefined) t.ctl.record(said);
          else await this.#say(t, said, rewrites ? await this.#hooks.messageOut(this.#hookSession, message).catch(() => message) : message);
        } finally { this.#recordsWaiting -= 1; }
      });
      t.pending = this.#recordChain;
      return;
    }
    t.ctl.record(event);
    if (message !== undefined) this.#heard(message);
  }

  /** A finished message of the bot: its words, then the files it names (`bots/file-forms.ts`), as attachments under them. */
  async #say(t: RunningTurn, event: { type: string; [k: string]: unknown }, text: string): Promise<void> {
    const taken = takeFileForms(text);
    if (taken === undefined || taken.text !== "") {
      t.ctl.record({ ...event, text: taken?.text ?? text });
      this.#heard(taken?.text ?? text);
    }
    if (taken === undefined) return;
    const missed: string[] = [], notKept: string[] = [];
    for (const form of taken.forms) {
      if (form.files.length === 0) missed.push('a files block that names no file: write {"type":"files","items":["/full/path/report.pdf"]}');
      else if (this.#door === undefined) missed.push(...form.files.map((f) => `${f}: files can't be shown in this conversation.`));
      else {
        const r = await this.#door.showFiles(form.files, form.title);
        missed.push(...r.notShown);
        notKept.push(...r.notKept);
      }
    }
    if (missed.length > 0 || notKept.length > 0) this.#tellNotShown(t, missed, notKept);
  }

  /** The bot hears of the files that were not shown: after its next tool call while its runtime works, else in one more runtime turn (`#hostTurn`). */
  #tellNotShown(t: RunningTurn, missed: readonly string[], notKept: readonly string[] = []): void {
    if (this.#fileNotesSaid >= MAX_FILE_NOTES) return;
    this.#fileNotesSaid += 1;
    const text = formatTurnInput({ from: "note", label: "MOSS", text: [...(missed.length === 0 ? [] : [`Not shown to the person: ${missed.join("; ")}\nCorrect it, or tell the person.`]), ...notKept].join("\n"), by: { kind: "core" } }, this.#ctx.kind);
    if (this.#turn === t && !t.ended && !t.interrupted) this.#foldIn(t.book, { text });
    else this.#fileNotes.push(text);
  }

  /** A reply stored: the `message.out` hooks that only observe hear it (with the bot and the session), never awaited. */
  #heard(text: string): void {
    try {
      this.#hooks.hearReply?.(this.#hookSession, text);
    } catch { /* an observer never fails the turn */ }
  }

  #accept(inc: Incarnation, msg: Record<string, unknown>): void {
    inc.meter?.frame(msg);
    const batch = inc.projector.accept(msg as never);
    const t = this.#turn;
    const main = !(typeof msg.parent_tool_use_id === "string" && msg.parent_tool_use_id.length > 0);
    if (msg.type === "system" && typeof msg.task_id === "string") {
      // Every task but a foreground command the runtime tracks (`is_backgrounded: false`), which is a running tool call
      // the pause never cuts off; one moved to the background later counts from then. A task whose start doesn't say
      // (a WebSocket monitor) counts.
      const patch = msg.subtype === "task_updated" ? (msg.patch as { is_backgrounded?: unknown } | undefined) : undefined;
      if (msg.subtype === "task_started" && typeof msg.description === "string") inc.taskWhat.set(msg.task_id, msg.description);
      if ((msg.subtype === "task_started" && msg.is_backgrounded !== false) || patch?.is_backgrounded === true) {
        inc.tasks.add(msg.task_id);
        this.#keepTask(inc, msg.task_id);
        this.#tasksChanged(inc);
        this.#watchTasks(inc);
      } else if (msg.subtype === "task_notification") {
        inc.tasks.delete(msg.task_id);
        inc.taskWhat.delete(msg.task_id);
        this.#dropTask(inc, msg.task_id, typeof msg.status === "string" ? msg.status : undefined);
        this.#tasksChanged(inc);
        const ranAs = typeof msg.tool_use_id === "string" ? this.#backgroundCommands.get(msg.tool_use_id) : undefined;
        if (ranAs !== undefined) {
          this.#backgroundCommands.delete(msg.tool_use_id as string);
          this.#stoppedWrites?.noted(ranAs, stoppedWritesOf(msg));
        }
        // Its notification reaches the model inside a running turn (after a tool round), or as a turn of the runtime's
        // own, which `#promptHold` hands to the host. Kept for that.
        const status = msg.status === "failed" || msg.status === "stopped" ? msg.status : "completed";
        const summary = typeof msg.summary === "string" ? msg.summary : `Background task ${msg.task_id} ${status}.`;
        const out = typeof msg.output_file === "string" ? `\nIts output: ${msg.output_file}` : "";
        inc.ended.push({ task: msg.task_id, status, text: `${summary}${out}` });
        if (inc.ended.length > 64) inc.ended.splice(0, inc.ended.length - 64);
      }
    }
    if (main) this.#steps(msg);
    if (this.#ownThread && main && t !== undefined && !t.ended) {
      if (msg.type === "stream_event") this.#follow(t, msg.event);
      // The provider refused, and no message of the bot's says so: the person reads the refusal, as before.
      else if (msg.type === "system" && msg.subtype === "model_refusal_no_fallback" && typeof msg.content === "string" && msg.content.trim() !== "") t.ctl.record({ type: "assistant_message", threadId: "main", text: msg.content });
    }
    // In-turn compaction: the runtime's own, when the context fills (§6.3).
    if (main && msg.type === "system" && msg.subtype === "status" && msg.status === "compacting") {
      if (t !== undefined) t.compacting = true;
      this.#emit({ type: "compaction", phase: "started", reason: "full" });
      void this.#hooks.compactBefore(this.#hookSession).catch(() => {});
    }
    if (main && msg.type === "system" && msg.subtype === "compact_boundary") {
      if (t !== undefined) t.compacting = false;
      this.#emit({ type: "compaction", phase: "ended", reason: "full" });
      this.#rebuild = true;
      this.#taskAgain = this.#task !== undefined;
      this.#textsForgotten();
      void this.#hooks.compactAfter(this.#hookSession).catch(() => {});
    }
    // The projector has already dropped history replays. Use the model's names, as MOSS Code does.
    if (msg.type === "result" || batch.persist.some(e => e.type === "tool_call" || e.type === "tool_result")) inc.toolCalls?.frame(msg, inc.names.host);
    for (const events of [batch.broadcast, batch.persist]) {
      for (const e of events) this.#emit(e.type === "tool_call" ? { ...e, name: inc.names.host(e.name) } : e as never);
    }
    const warning = runtimeWarningOf(msg);
    if (warning !== undefined && this.#warnings.says(warning)) this.#emit({ type: "continuity_warning", threadId: "main", warning: RUNTIME_NOTICE, text: warning });
    // The runtime's own turn `#promptHold` ended for the host: its wake goes now, and its result is no host turn's.
    if (main && msg.type === "result" && msg.terminal_reason === "hook_stopped" && inc.wakes.length > 0) {
      const w = inc.wakes.shift()!;
      const ctx = this.#ctx as WakeContext;
      void Promise.resolve().then(() => ctx.wake?.(w)).catch((err: unknown) => this.#log(`bot driver ${ctx.sessionId}: the host refused a background task's wake: ${err instanceof Error ? err.message : String(err)}`));
      return;
    }
    // A turn the runtime ran on its own (a background task's notification), with no host turn: its holds on the
    // computers' screens go at its end too.
    if (main && msg.type === "result" && (t === undefined || t.ended)) {
      void Promise.resolve().then(() => this.#d.holds?.releaseSession(this.#ctx.sessionId)).catch((err: unknown) => this.#log(`bot driver ${this.#ctx.sessionId}: releasing holds failed: ${err instanceof Error ? err.message : String(err)}`));
    }
    if (t === undefined || t.ended) return;
    if (main && t.foreign === 0 && !t.startTaken && takesTurnInput(msg)) {
      t.startTaken = true;
      this.#taken(t.book, t.start);
    }
    if (main && saysSent(msg, this.#d.small === undefined)) this.#wentOut(t);
    const folded = hostInputFoldedCount(msg);
    if (folded !== undefined) {
      const n = Math.min(folded, t.unfolded.length);
      for (const p of t.unfolded.splice(0, n)) this.#taken(t.book, p);
      t.owed -= n;
      return;
    }
    if (main && msg.type === "result" && t.foreign > 0) {
      t.foreign -= 1;
      return;
    }
    if (main && msg.type === "result") {
      // The runtime's turn is over: every result it reported has been projected, so a display still waiting belongs to
      // a call that was cancelled, timed out or never reported; it goes now, never onto a later call.
      inc.displays.clear();
      inc.apps.clear();
      for (const row of (inc.cost ??= new TurnCost()).of(msg)) t.ctl.record({ ...row });
      const usage = msg.usage as { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } | undefined;
      t.usage.inputTokens += (usage?.input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0);
      t.usage.outputTokens += usage?.output_tokens ?? 0;
      const ctxTokens = msg.context_tokens;
      if (typeof ctxTokens === "number" && Number.isInteger(ctxTokens) && ctxTokens > 0) t.usage.contextTokens = ctxTokens;
      if (typeof msg.result === "string") t.text = msg.result;
      t.owed -= 1;
      const interrupted = msg.interrupted === true || t.interrupted;
      // A push the runtime didn't fold runs as its next turn, which this host turn covers.
      // The turn's own input a hook stopped (the pause let go of it): never in the conversation. What was pushed behind
      // it is cleared from the runtime, so nothing after an input the host gets back is taken (the host is told how
      // many, from the first on), and the host turn ends here.
      const blocked = !t.startTaken && msg.terminal_reason === "hook_stopped" && t.start.index !== undefined;
      if (blocked && t.unfolded.length > 0) {
        void this.#clearPushes(inc, t).finally(() => t.finish(t.heldOff !== undefined ? { reason: "stopped", text: t.heldOff } : { reason: interrupted ? "interrupted" : "stopped" }));
        return;
      }
      // What is still pushed after any clear is the runtime's to run, each as a turn of its own (an interrupt keeps it):
      // this host turn waits for it, so it is taken (and told so) or cleared, never run unseen after the turn's end. After
      // the person's interrupt, it is interrupted too.
      if (t.owed > 0 && t.unfolded.length > 0) {
        t.start = t.unfolded.shift()!;
        t.startTaken = false;
        t.startQueued = true;
        if (interrupted) void inc.query.interrupt().catch(() => {});
        return;
      }
      if (interrupted) {
        t.finish({ reason: "interrupted", usage: { ...t.usage }, ...(t.text === undefined ? {} : { text: t.text }) });
        return;
      }
      const terminal = msg.terminal_reason;
      if (terminal === "hook_stopped" && t.heldOff !== undefined) {
        t.finish({ reason: "stopped", text: t.heldOff });
        return;
      }
      const isError = msg.is_error === true || (typeof msg.subtype === "string" && msg.subtype.startsWith("error_"));
      if (terminal === "refusal") t.finish({ reason: "refusal", usage: { ...t.usage }, ...(t.text === undefined ? {} : { text: t.text }) });
      else if (isError) {
        const local = loadFailure(msg.provider_error_code);
        if (local) {
          t.finish({ reason: "failed", failure: "error", usage: { ...t.usage }, text: local, said: local });
          return;
        }
        const failed = classifyResult(msg as unknown as ResultFrame);
        // A fresh incarnation repairs damaged tool rounds on opening. Never
        // repeat the failed input, or close a runtime with work still running.
        if (failed.code === "malformed_request") this.#repairHistory = true;
        // What didn't fit stays in the local model's own conversation, and nothing shortens that: the next turn begins a new one, or it would fail too.
        if (failed.code === "context_overflow" && this.#d.small !== undefined) this.#smallFull = true;
        t.finish({
          reason: "failed", failure: "error", usage: { ...t.usage }, text: failed.code === "malformed_request" ? failed.message : typeof msg.result === "string" && msg.result !== "" ? msg.result : `the turn failed (${String(msg.subtype)})`,
          said: failureWords(failed.code, msg.result, providerOfModel(this.#ctx.current().model)),
        });
      }
      else t.finish({ reason: "end_turn", usage: { ...t.usage }, ...(t.text === undefined ? {} : { text: t.text }) });
    }
  }

  async #ensureOpen(): Promise<Incarnation> {
    // A provider's cache that has run out makes a reopen free. The local model has none: what it read is kept (`local-model/reading.ts`), and a reopen would begin the
    // conversation anew.
    const coldCache = this.#d.small === undefined && (() => {
      try {
        return this.#ctx.cacheCold();
      } catch {
        return false;
      }
    })();
    // The host's sandbox now. One that can't be read (it throws, or the host has a sandbox and gives none) fails the
    // turn, and the runtime open under the old one is closed first: nothing runs on a stale sandbox.
    let settings: SandboxSettingsConfig | undefined;
    // The person's read rules now, read as the sandbox is: ones that can't be read fail the turn too.
    let person: PersonReadRules | undefined;
    if (this.#d.sandboxReady !== undefined) await this.#hostSandboxReady();
    try {
      settings = this.#hostSandbox();
      person = this.#d.readRules?.();
    } catch (err) {
      this.#log(`bot driver ${this.#ctx.sessionId}: the sandbox or the person's read rules could not be read: ${err instanceof Error ? err.message : String(err)}`);
      if (this.#inc !== undefined) {
        await this.#closeIncarnation(this.#inc, "reopen");
        this.#inc = undefined;
      }
      throw err;
    }
    const open = this.#inc !== undefined && !this.#inc.closed;
    // A warm chat that let its runtime go gets the very same checks as a live one. Only the live one
    // can defer a change for running tasks or take a change of effort in place.
    const kept = !open && this.#ctx.kind === "bot" && this.#d.small === undefined && !coldCache && !this.#rebuild ? this.#builtPrompt : undefined;
    const check = open || kept !== undefined;
    let sandboxChanged = check && canonicalSandbox(settings) !== this.#builtSandbox;
    // Only the scratch entries' `home/` literals moved (drawn from the engine's records where live folders are on: another session of
    // this MOSS came or went): held back while the runtime runs background work, which a reopen would end (a server a command started).
    // Each command's own sandbox is drawn fresh with them (the per-command sandbox); the runtime takes the new list once that work ends.
    if (sandboxChanged && this.#inc?.tasks.size && sandboxLessEntryHomes(settings) === this.#builtSandboxLoose) {
      const now = canonicalSandbox(settings);
      if (this.#sandboxHeldSaid !== now) this.#log(`bot driver ${this.#ctx.sessionId}: only the scratch entries' home/ denies changed; it reopens once its background work ends`);
      this.#sandboxHeldSaid = now;
      sandboxChanged = false;
    }
    const personChanged = check && (person?.signature ?? "") !== (this.#builtPerson ?? "");
    // The bot's model now (a model switch, its manifest's or the user's): a new model reopens the runtime, resuming
    // the transcript, with its own provider and credential allowlist. One that can't be read is taken as changed.
    // An effort change alone goes to the open runtime live (`setEffort`, applied at its next quiescent boundary,
    // which a turn start is): the model, its provider and its allowlist are unchanged, so nothing reopens. A runtime
    // without it, or one that refuses the level, reopens with it.
    let modelChanged = false;
    if (check) {
      try {
        const bot = this.#ctx.current();
        const now = modelKey(bot);
        if (now !== this.#builtModel) {
          modelChanged = !(this.#builtModel !== undefined && modelOf(this.#builtModel) === bot.model && (!open || await this.#setEffortLive(this.#inc!, bot.effort)));
          if (!modelChanged) this.#builtModel = now;
        }
      } catch { modelChanged = true; }
    }
    // The session's MCP servers now, as the sandbox: a set that can't be read fails the turn, and the runtime open under
    // the old set is closed first, so no tool of a server that went keeps answering.
    let serversChanged = false;
    try {
      serversChanged = check && this.#serversChanged();
    } catch (err) {
      this.#log(`bot driver ${this.#ctx.sessionId}: its MCP servers could not be read: ${err instanceof Error ? err.message : String(err)}`);
      if (this.#inc !== undefined) {
        await this.#closeIncarnation(this.#inc, "reopen");
        this.#inc = undefined;
      }
      throw err;
    }
    // Its own provider's key moved. Held back while the runtime runs background work (a shell, a monitor, an agent),
    // which a reopen would end, unless the provider became unusable (`absent`): its next turn's error then says why.
    let catalogChanged = false;
    if (check && this.#builtCatalog !== undefined) {
      const now = this.#catalogKey(this.#builtCatalog.provider);
      if (now !== this.#builtCatalog.key) {
        if (this.#inc?.tasks.size && now !== "absent") {
          if (this.#catalogHeldSaid !== now) this.#log(`bot driver ${this.#ctx.sessionId}: its provider ${this.#builtCatalog.provider} changed; it reopens once its background work ends`);
          this.#catalogHeldSaid = now;
        } else {
          catalogChanged = true;
        }
      }
    }
    // Its instructions now: an edit reaches the next turn, not only the next compaction (which refuses a conversation
    // inside its retention window). Held back while background work runs, which a reopen would end.
    let instructionsChanged = false;
    if (check && this.#builtInstructions !== undefined) {
      let now: string | undefined;
      try {
        now = this.#ctx.current().instructions;
      } catch { now = undefined; }
      if (now !== undefined && now !== this.#builtInstructions) {
        if (this.#inc?.tasks.size) {
          if (this.#instructionsHeldSaid !== now) this.#log(`bot driver ${this.#ctx.sessionId}: its instructions changed; it reopens once its background work ends`);
          this.#instructionsHeldSaid = now;
        } else {
          instructionsChanged = true;
        }
      }
    }
    const toolsChanged = check && this.#d.small === undefined && (this.#builtExec !== (this.#d.execTool?.(this.#ctx.botId) === true) || this.#ownThread !== this.#takesMessages() || (this.#ownThread && this.#builtRoutines !== this.#setsRoutines()));
    // The local model's small context is nearly full: its next turn starts a new, short conversation.
    const smallFull = open && this.#smallFull;
    const repair = this.#repairHistory && !this.goesOn() && !this.#chatCopies;
    const rebuild = repair || this.#rebuild || coldCache || sandboxChanged || personChanged || modelChanged || serversChanged || catalogChanged || instructionsChanged || toolsChanged || smallFull;
    if (open && !rebuild) return this.#inc!;
    // How many reopens a turn pays for, and why (the engine's totals line): one count each, fixed names, never a path or a key.
    const first = !open && this.#generation === 0;
    count(first ? "bot runtime opened" : "bot runtime reopened");
    if (!open) {
      // A first open is no reopen; a runtime that was open before and is not now (stopped, released, ended) says so.
      if (first) this.#log(`bot driver ${this.#ctx.sessionId}: opening`);
      else { count("bot runtime reopen: it was not running"); this.#log(`bot driver ${this.#ctx.sessionId}: reopening: its runtime was not running`); }
    } else {
      if (this.#rebuild) { count("bot runtime reopen: rebuilt after a compaction"); this.#log(`bot driver ${this.#ctx.sessionId}: reopening: rebuilt after a compaction`); }
      if (coldCache) { count("bot runtime reopen: the cache is cold"); this.#log(`bot driver ${this.#ctx.sessionId}: reopening: the cache is cold`); }
    }
    if (sandboxChanged) { count("bot runtime reopen: sandbox changed"); this.#log(`bot driver ${this.#ctx.sessionId}: reopening: sandbox changed (${sandboxChangeSummary(this.#builtSandboxJson, settings)})`); }
    if (personChanged) { count("bot runtime reopen: read rules changed"); this.#log(`bot driver ${this.#ctx.sessionId}: reopening: the person's read rules changed`); }
    if (modelChanged) { count("bot runtime reopen: model changed"); this.#log(`bot driver ${this.#ctx.sessionId}: reopening: model changed`); }
    if (serversChanged) count("bot runtime reopen: MCP servers changed");
    if (catalogChanged) { count("bot runtime reopen: provider changed"); this.#log(`bot driver ${this.#ctx.sessionId}: reopening: its provider ${this.#builtCatalog?.provider} changed in the model plugins`); }
    if (instructionsChanged) { count("bot runtime reopen: instructions changed"); this.#log(`bot driver ${this.#ctx.sessionId}: reopening: its instructions changed`); }
    // A rebuild resumes the transcript under the new prompt; the old runtime ends first (one engine per transcript).
    if (this.#inc !== undefined) await this.#closeIncarnation(this.#inc, "reopen");
    // The hold on the session's network namespace is taken when the namespace is opened, and given back by the runtime it was made for, when its
    // process has exited (`#open` claims it when the spawn hook runs), or here when the open settles with no runtime process ever created. Nothing
    // else (`stop()`, `release()`, a reopen) gives it back.
    const lease: NetworkLease | undefined = this.#d.localNetwork === undefined ? undefined : { claimed: false };
    try {
      // An unsuccessful open can leave its comparisons half updated. Only a successful one saves a prompt.
      this.#builtPrompt = undefined;
      this.#inc = await during("bot runtime: open", () => this.#open({ settings, person }, lease, rebuild ? undefined : kept));
    } finally {
      if (lease !== undefined && !lease.claimed) this.#d.localNetwork?.close(this.#ctx.sessionId, lease);
    }
    return this.#inc;
  }

  /** What the model plugins give a session on `provider` now (`BotDriverDeps.modelCatalogKey`). */
  #catalogKey(provider: string): string {
    return this.#d.modelCatalogKey?.(provider) ?? modelProviderKey(provider);
  }

  /** Whether the session's MCP servers differ from the set the open runtime got (an install, an enable, a removal):
   *  the agent SDK takes `mcpServers` only when a runtime opens, so it then reopens before the turn. A set that can't be
   *  read throws (`#ensureOpen` fails the turn), never "unchanged". */
  #serversChanged(): boolean {
    if (this.#settingsGranted !== (this.#d.settingsGranted?.(this.#ctx) ?? false)) return true;
    if (this.#d.mcp === undefined || this.#builtServers === undefined) return false;
    const now = serversSignature(mergedServers(this.#mcpServers(), undefined, this.#reservedNames()));
    if (now === this.#builtServers) return false;
    this.#log(`bot driver ${this.#ctx.sessionId}: reopening: its MCP servers changed`);
    return true;
  }

  /** The host's sandbox for this session now; undefined only when the host gives none at all (the runtime's floor and
   *  `BOT_SANDBOX`). A host that has a sandbox and answers undefined fails closed: it throws, never "floor only". */
  /** The host's sandbox made ready off the loop (`sandboxReady`), before `#hostSandbox` reads it; never a failure. */
  async #hostSandboxReady(): Promise<void> {
    if (this.#d.sandbox === undefined || this.#d.sandboxReady === undefined) return;
    try { await this.#d.sandboxReady(this.#ctx); } catch { /* the read looks itself */ }
  }

  /** The session's sandbox as its runtime gets it: the host's with the bot's floor and the read denies, or none at all where the level opens it. */
  #runtimeSandbox(sandbox: SandboxSettingsConfig | undefined): SandboxSettingsConfig {
    if (isOpenSandbox(sandbox) && this.#openNow()) return openSandbox();
    return botSandbox(withBotKeyReads(withSecretReads(sandbox, this.#fileFence), this.#fileFence), this.#denyFormsHome());
  }

  #hostSandbox(): SandboxSettingsConfig | undefined {
    if (this.#d.sandbox === undefined) return undefined;
    const settings = blocking("bot sandbox settings", () => this.#d.sandbox!(this.#ctx));
    if (settings === undefined) throw new Error("the host gave no sandbox for this session");
    // This session's own folder of copies allowed inside the whole `remote-reads/` deny (lane XC's pictures): the
    // runtime's Read of a copy, and its shell, are checked against these settings. Writes stay denied there.
    const denyRead = settings.filesystem?.denyRead;
    if (denyRead === undefined) return settings;
    const copies = withOwnRemoteReads(denyRead, this.#d.home, this.#remoteReadsDir(), this.#hostOs(), settings.filesystem?.allowRead ?? []);
    // Its own live folders (lane XC, macOS; condition 24) need nothing here: its own scratch's `home/` is left out of the
    // read denies when they are drawn (`botSandboxSettings`), statically, live or not; writes there stay denied.
    return { ...settings, filesystem: { ...settings.filesystem, denyRead: copies.denyRead, ...(copies.allowRead.length > 0 ? { allowRead: copies.allowRead } : {}) } };
  }

  /** The bot's new effort, on the open runtime: true when it took it; false (logged) when it has no `setEffort` or
   *  refused the level, and the runtime then reopens with it. */
  async #setEffortLive(inc: Incarnation, effort: string | undefined): Promise<boolean> {
    const set = (inc.query as { setEffort?: (e?: string | null) => Promise<void> }).setEffort;
    if (typeof set !== "function") {
      this.#log(`bot driver ${this.#ctx.sessionId}: reopening: effort changed, and this runtime can't change it live`);
      return false;
    }
    try {
      await set.call(inc.query, effort ?? null);
      this.#log(`bot driver ${this.#ctx.sessionId}: effort changed live (${effort ?? "default"})`);
      return true;
    } catch (err) {
      this.#log(`bot driver ${this.#ctx.sessionId}: reopening: the runtime refused the effort live (${err instanceof Error ? err.name : "Error"})`);
      return false;
    }
  }

  async #closeIncarnation(inc: Incarnation, kind: "reopen" | "end"): Promise<void> {
    // First: from now on this runtime's turn starts are blocked at once (`#promptHold`), then every hold is let go.
    inc.life.closing = kind;
    this.#releasePromptHolds("closing");
    if (inc.taskWatch !== undefined) clearInterval(inc.taskWatch);
    inc.taskWatch = undefined;
    // What was pushed and not taken is cleared first: a closed queue's waiting pushes would still run, after the host had
    // them back.
    const t = this.#turn;
    if (t !== undefined && t.inc === inc) await during("bot runtime: close, clear pushes", () => this.#clearPushes(inc, t));
    if (!inc.queue.closed) inc.queue.close();
    const grace = this.#d.stopGraceMs ?? 10_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await during("bot runtime: close, wait for its loop", () => Promise.race([inc.pump, new Promise<void>((r) => { timer = setTimeout(r, grace); })]));
    if (timer !== undefined) clearTimeout(timer);
    if (!inc.closed) {
      inc.abort.abort();
      await during("bot runtime: close, abort leg", () => Promise.race([inc.pump, new Promise<void>((r) => setTimeout(r, 1_000))]));
    }
    if (this.#inc === inc) this.#inc = undefined;
    // Its runtime is gone, and its background tasks with it.
    inc.tasks.clear();
    this.#tasksChanged(inc);
  }

  /** Tells the observer how many background tasks the session runs now. */
  #tasksChanged(inc: Incarnation): void {
    if (this.#inc !== undefined && this.#inc !== inc) return;
    this.#restWhenIdle();
    try { this.#d.observe?.tasks?.(this.#ctx, inc.tasks.size); } catch { /* an observer never fails the session */ }
    this.#d.mountWrites?.tasksNow?.(this.#ctx.sessionId, [...inc.tasks]);
  }

  /** While background tasks run, looks at the pause; once it says no, they are stopped (`#stopTasks`). */
  #watchTasks(inc: Incarnation): void {
    if (inc.taskWatch !== undefined) return;
    const look = () => {
      if (inc.closed || inc.tasks.size === 0 || this.#inc !== inc) {
        if (inc.taskWatch !== undefined) clearInterval(inc.taskWatch);
        inc.taskWatch = undefined;
        return;
      }
      if (this.#ctx.mayAct()) return;
      this.#log(`bot driver ${this.#ctx.sessionId}: the pause holds (this environment may not act for its bots now): stopping ${inc.tasks.size} background task(s)`);
      // Kept looking while tasks remain and the pause holds: a stop that failed is tried again at the next look.
      void this.#stopTasks(inc);
    };
    inc.taskWatch = setInterval(look, this.#d.pausePollMs ?? PAUSE_POLL_MS);
    (inc.taskWatch as { unref?: () => void }).unref?.();
    look();
  }

  /** The pause stops the session's background shells and monitors (the owner's rule), as the host (the model is told
   *  "stopped by the host" when its turn may start again). Resuming doesn't restart them. */
  async #stopTasks(inc: Incarnation): Promise<void> {
    for (const id of [...inc.tasks]) {
      if (inc.stopping.has(id)) continue;
      inc.stopping.add(id);
      try {
        if (typeof inc.query.stopTask !== "function") throw new Error("this runtime can't stop a task (agent SDK 0.0.69's stopTask)");
        await inc.query.stopTask(id, { by: "host" });
        inc.tasks.delete(id);
        this.#dropTask(inc, id);
        this.#tasksChanged(inc);
      } catch (err) {
        // A task the runtime no longer has (it ended meanwhile) is done with; any other failure is tried again.
        if (isUnknownTask(err)) {
          inc.tasks.delete(id);
          this.#dropTask(inc, id);
          this.#tasksChanged(inc);
        }
        else this.#log(`bot driver ${this.#ctx.sessionId}: stopping background task ${id} failed (tried again while paused): ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        inc.stopping.delete(id);
      }
    }
  }

  #push(inc: Incarnation, text: string): void {
    for (const e of inc.projector.beginTurn({ text }).persist) this.#emit(e as never);
    inc.queue.push(text);
  }

  async turn(input: TurnInput, ctl: TurnControl): Promise<TurnEnd> {
    if (this.#stopped) return { reason: "stopped" };
    this.#onlyForCopies = false;
    return this.#whileWorking(() => this.#runTurn(input, ctl));
  }

  async #runTurn(input: TurnInput, ctl: TurnControl): Promise<TurnEnd> {
    count("bot turn started");
    this.#origin = ctl.origin;
    this.#started = input;
    this.#showsPages = windowWords.from(input, this.#ctx.kind === "bot");
    const hs = this.#hookSession;
    let inc: Incarnation;
    // A server just installed or enabled is listed first (briefly), so the open below gives the runtime its tools.
    const silent = await this.#d.mcp?.settled?.(ctl.signal, this.#ctx).catch(() => undefined) ?? [];
    const loading = this.#d.mcp?.takeFirstTurnLeft?.() ?? [];
    try {
      inc = await this.#openAlone();
    } catch (err) {
      if (this.#stopped) return { reason: "stopped" };
      return { reason: "failed", failure: "error", text: `the runtime could not start: ${err instanceof Error ? err.message : String(err)}` };
    }
    // Stopped meanwhile: nothing is pushed to the runtime that just opened (it is closed below by the stop's own path, and its exit gives its hold back).
    if (this.#stopped) return { reason: "stopped" };
    // The person's Stop while it opened (a reopen after an install, a sandbox or an instructions change): the turn ends
    // there, before its observers and hooks run and before anything is pushed.
    if (ctl.signal.aborted) return { reason: "interrupted" };
    try {
      this.#d.observe?.turn?.(this.#ctx, ctl.origin);
      this.#d.observe?.input?.(this.#ctx, input);
    } catch { /* an observer never fails the turn */ }
    const notes = await this.#hooks.turnStart(hs, ctl.signal).catch(() => []);
    const book: InputBook = { ctl, given: 1, taken: new Set(), told: 0, sent: new Set(), closed: false, waiting: [] };
    // The turn's own input first through the hooks, then each fold behind it (`#inChain`). Subscribed for the whole host
    // turn, its runtime turns and the gaps between and after them: a fold that comes while no runtime turn runs is never
    // lost to an empty channel; it waits for the next runtime turn, or goes back to the host's line when none comes.
    const firstIn = this.#messageIn(this.#inputText(input), ctl.signal);
    this.#heardOf(input, true);
    const offFold = ctl.onFold((folded) => {
      this.#heardOf(folded, false);
      try { this.#d.observe?.input?.(this.#ctx, folded); } catch { /* an observer never fails the turn */ }
      const index = ++book.given;
      this.#messageIn(this.#inputText(folded), ctl.signal, (text) => this.#foldIn(book, { text: this.#beside(folded, text), index }), () => book.closed);
    });
    try {
      return await this.#hostTurn(ctl, inc, book, notes, this.#beside(input, await firstIn), loading, silent);
    } finally {
      book.closed = true;
      offFold();
    }
  }

  /** A host turn once its input went through the hooks: its runtime turns, then its end. */
  async #hostTurn(ctl: TurnControl, inc: Incarnation, book: InputBook, notes: readonly { label: string; text: string; pluginId: string; hook: string }[], first: string, loading: readonly string[] = [], silent: readonly string[] = []): Promise<TurnEnd> {
    const hs = this.#hookSession;
    // Interrupted while its input went through the hooks: nothing is pushed, and what a reopen carried waits for the next turn.
    if (ctl.signal.aborted) return { reason: "interrupted" };
    const nowServers = this.#promptServers(keptServers(this.#mcpServers(), this.#reservedNames()), inc.names);
    const mcpNote = mcpChangesSince(this.#builtMcp, nowServers);
    const carried = this.#carry.splice(0);
    // Background tasks a runtime that went away took with it (`#tasksCutOff`): said once, cleared when this turn's input
    // is in the conversation (an input the runtime never took leaves them to be said at the next turn).
    const cut = this.#readState().cut ?? [];
    const kept = this.#keptOwed;
    if (kept?.told === true) {
      kept.told = false;
      ctl.record({ type: "continuity_warning", threadId: this.#ctx.sessionId, warning: "memory_gone", text: MEMORY_GONE });
    }
    const lead = [
      ...(cut.length === 0 ? [] : [formatTurnInput({ from: "notice", label: "Background tasks cut off", text: cutTasksNote(cut) }, this.#ctx.kind)]),
      ...(mcpNote === undefined ? [] : [mcpNote]),
      ...(loading.length === 0 ? [] : [formatTurnInput({ from: "notice", label: "Tools loading", text: toolsLoadingNote(loading) }, this.#ctx.kind)]),
      ...(silent.length === 0 ? [] : [formatTurnInput({ from: "notice", label: "Tools not read again", text: toolsNotAnsweredNote(silent) }, this.#ctx.kind)]),
      ...notes.map((n) => formatTurnInput({ from: "note", label: n.label, text: n.text, by: { kind: "hook", pluginId: n.pluginId, hook: n.hook } }, this.#ctx.kind)),
      ...carried,
      // What a page of this conversation told the bot since it was last told, once each (MCP Apps, `mcp-apps/`).
      ...(this.#d.mcpApps?.takeContext(this.#ctx.sessionId) ?? []).map(formatPageContext),
      ...(kept === undefined ? [] : [kept.text]),
    ];
    const own = this.#ownThread, before = own && this.#readState().ownThread !== true && this.#d.messages!.wayBefore(this.#ctx.sessionId);
    if (before) lead.push(NEW_WAY);
    this.#sent = [];
    const text = lead.length === 0 ? first : `${lead.join("\n\n")}\n\n${first}`;
    this.#continueWith = undefined;
    this.#continued = 0;
    this.#stoppedWrites?.turnStarted();
    this.#fileNotes = [];
    this.#fileNotesSaid = 0;
    // What the lead says is said when the runtime takes it; not taken, the next turn says it again.
    const onTaken = () => {
      if (mcpNote !== undefined) this.#builtMcp = mcpFingerprint(nowServers);
      if (cut.length > 0) this.#cutToldOf(cut);
      if (this.#keptOwed === kept) this.#keptOwed = undefined;
      const state = this.#readState();
      if (own && state.ownThread !== true) this.#writeState({ ...state, ownThread: true });
    };
    let end = await this.#runtimeTurn(inc, { text, index: 1, onTaken }, book);
    // A core tool ended the runtime's turn to go on (`CoreToolResult.endTurn`): the runtime opens again if the host's
    // sandbox changed (`#ensureOpen`), and a new runtime turn led by the tool's note runs inside this host turn. No new
    // turn for the observers (a fetch budget never starts again here) nor for the plugins' turn hooks.
    for (let n = 0; n < MAX_CONTINUATIONS + MAX_FILE_NOTES; n++) {
      await this.#recordChain.catch(() => {});
      const notes = this.#fileNotes.splice(0);
      if (this.#continueWith !== undefined && this.#continued < MAX_CONTINUATIONS) notes.unshift(formatTurnInput({ from: "note", label: "MOSS", text: this.#continueWith, by: { kind: "core" } }, this.#ctx.kind));
      if (this.#continueWith !== undefined) this.#continued++;
      this.#continueWith = undefined;
      if (notes.length === 0) break;
      if (end.reason !== "end_turn" || ctl.signal.aborted || this.#stopped) break;
      try {
        inc = await this.#openAlone();
      } catch (err) {
        end = { reason: "failed", failure: "error", text: `the runtime could not open again: ${err instanceof Error ? err.message : String(err)}` };
        break;
      }
      const before = end.usage;
      end = await this.#runtimeTurn(inc, { text: notes.join("\n\n") }, book);
      if (before !== undefined) {
        end = { ...end, usage: { inputTokens: before.inputTokens + (end.usage?.inputTokens ?? 0), outputTokens: before.outputTokens + (end.usage?.outputTokens ?? 0), ...(end.usage?.contextTokens === undefined ? {} : { contextTokens: end.usage.contextTokens }) } };
      }
    }
    this.#continueWith = undefined;
    if (this.#d.small !== undefined && (end.usage?.contextTokens ?? 0) > this.#d.small.renewAt) this.#smallFull = true;
    // What a `message.out` hook held back is recorded before the turn ends.
    await this.#recordChain.catch(() => {});
    this.#draft = undefined;
    this.#writing.end();
    // What the bot said in this turn is what it sent; a turn that broke off keeps what it says of that.
    if (own && (end.reason === "end_turn" || end.reason === "interrupted")) {
      const { text: _own, ...rest } = end;
      end = this.#sent.length === 0 ? rest : { ...rest, text: this.#sent.join("\n\n") };
    }
    await this.#settleTurn(end);
    try { this.#d.shellGrants?.turnEnded(this.#ctx); } catch { /* the watch never fails a turn */ }
    // A copy's report names files by their ids, and the conversation it goes to is to have them.
    if (!own && this.#copied != null && end.text !== undefined) await this.#door?.keepNamed(end.text);
    return end.text === undefined || own ? end : { ...end, text: filesInWords(await this.#hooks.messageOut(hs, end.text).catch(() => end.text!), (path) => this.#door?.keptAs(path)) };
  }

  /** A core tool whose result asks the turn to go on (`endTurn`) noted for `turn`, while a host turn runs. */
  #endTurnAware(t: CoreToolDef): CoreToolDef {
    return {
      ...t,
      run: async (input, extra) => {
        if (t.name === FORK_NAME) return t.run(input, { ...extra, point: this.#copyPoint(extra?.callId) });
        if (t.name === "TaskStop") {
          const args = input as { id?: unknown; task_id?: unknown } | null;
          const id = args?.id ?? args?.task_id;
          if (typeof id === "string" && this.#children.stop(id)) return { text: `Stopped ${id}.`, isError: false };
        }
        // A file a tool saved and named an id beside goes into the library with the first call that uses the id.
        if (this.#namesFiles) await this.#door?.keepNamed(JSON.stringify(input ?? null));
        const r = await t.run(input, extra);
        if (t.name === APP_SCREENSHOT_TOOL && this.#namesFiles) return { ...r, text: withFileIds(r.text) };
        if (r.endTurn !== undefined && this.#turn !== undefined && !this.#turn.ended) this.#continueWith = r.endTurn.note;
        return r;
      },
    };
  }

  /** One runtime turn of a host turn: `text` pushed, inputs folded into it, until its result. */
  #runtimeTurn(inc: Incarnation, start: Push, book: InputBook): Promise<TurnEnd> {
    const ctl = book.ctl;
    return new Promise<TurnEnd>((resolve) => {
      const t: RunningTurn = {
        ctl, book, inc, owed: 1, unfolded: [], usage: { inputTokens: 0, outputTokens: 0 }, interrupted: false, ended: false, start,
        offAbort: () => {}, startTaken: false, startQueued: false, foreign: 0,
        finish: (e) => {
          if (t.ended) return;
          t.ended = true;
          t.offAbort();
          if (this.#turn === t) this.#turn = undefined;
          this.#stepOver(false);
          resolve(e);
        },
      };
      this.#turn = t;
      const onAbort = () => void this.interrupt();
      ctl.signal.addEventListener("abort", onAbort, { once: true });
      // The model on this computer may read for a minute before its answer begins: its door says when it has the request.
      const offSent = this.#d.small === undefined ? undefined : onLocalSent(this.#ctx.sessionId, () => { if (!t.ended && t.compacting !== true) this.#wentOut(t); });
      t.offAbort = () => { ctl.signal.removeEventListener("abort", onAbort); offSent?.(); };
      try {
        this.#push(inc, start.text);
        // Folds that came between two runtime turns of this host turn follow its start, in order.
        for (const p of book.waiting.splice(0)) this.#foldIn(book, p);
      } catch (err) {
        t.finish({ reason: "failed", failure: "crashed", text: err instanceof Error ? err.message : String(err) });
      }
    });
  }

  /** A fold through its hooks: pushed to the running runtime turn of its host turn (the runtime folds it in after its next
   *  tool round, or runs it as a turn of its own), kept for the next runtime turn while none runs, and dropped once the
   *  host turn is over or interrupted: never taken, it is the host's to put back in line. */
  #foldIn(book: InputBook, p: Push): void {
    if (book.closed) return;
    const t = this.#turn;
    const inc = this.#inc;
    if (t === undefined || t.book !== book || t.ended) {
      book.waiting.push(p);
      return;
    }
    if (t.interrupted || inc === undefined || t.inc !== inc || inc.queue.closed) return;
    t.owed += 1;
    t.unfolded.push(p);
    // Whatever joins may not be the person's window or phone, or may not be known to be: no longer told that a page can be shown.
    this.#showsPages = false;
    this.#push(inc, p.text);
  }

  /** `p` is in the runtime's conversation: what it says is said, and the host is told how many of its turn's inputs are
   *  taken, from the first on. */
  #taken(book: InputBook, p: Push): void {
    const done = p.onTaken;
    p.onTaken = undefined;
    try { done?.(); } catch (err) { this.#log(`bot driver ${this.#ctx.sessionId}: a taken turn input's follow-up failed: ${err instanceof Error ? err.message : String(err)}`); }
    if (p.index === undefined) return;
    book.taken.add(p.index);
    const before = book.told;
    while (book.taken.has(book.told + 1)) book.told += 1;
    if (book.told === before) return;
    try {
      book.ctl.inputsTaken?.(book.told);
    } catch (err) {
      this.#log(`bot driver ${this.#ctx.sessionId}: telling the host its inputs were taken failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** A request of `t`'s has gone out to the model. It holds what the conversation held: every input taken so far, and the one the runtime's current turn
   *  started from, whose entry it writes before the turn's first request. A fold counts from the request after its own frame. */
  #wentOut(t: RunningTurn): void {
    const { book } = t;
    const now = [...book.taken, ...(t.foreign === 0 && t.start.index !== undefined ? [t.start.index] : [])].filter((n) => !book.sent.has(n));
    if (now.length === 0) return;
    for (const n of now) book.sent.add(n);
    try {
      book.ctl.inputsSent?.([...new Set(now)].sort((a, b) => a - b));
    } catch (err) {
      this.#log(`bot driver ${this.#ctx.sessionId}: telling the host its inputs went out failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Clears what was pushed to `t`'s runtime and not yet taken (agent SDK 0.0.44's `clearQueuedInput`): those the
   *  runtime cleared (the newest) are dropped, never carried: the host puts them back in line. Bounded: a runtime that
   *  doesn't answer leaves them, and they are taken or not as it goes on. */
  async #clearPushes(inc: Incarnation, t: RunningTurn): Promise<void> {
    if ((t.unfolded.length === 0 && !(t.startQueued && !t.startTaken)) || inc.closed) return;
    // The runtime's answer, applied once, when it comes: within the grace (the caller then goes on knowing it), or later
    // (the caller went on without it), so a push the runtime did drop is never waited for.
    let applied = false;
    const apply = (cleared: number): void => {
      if (applied || t.ended) return;
      applied = true;
      // The runtime cleared its newest waiting pushes: the newest of ours first, then a start of a turn it hadn't begun.
      const n = Math.min(cleared, t.unfolded.length);
      if (n > 0) {
        t.unfolded.splice(t.unfolded.length - n, n);
        t.owed -= n;
      }
      if (t.startQueued && !t.startTaken && cleared > n) {
        t.owed -= 1;
        t.finish(t.interrupted ? { reason: "interrupted", usage: { ...t.usage }, ...(t.text === undefined ? {} : { text: t.text }) } : { reason: "stopped" });
      }
    };
    const answer = clearQueuedInput(inc.query, (line) => this.#log(`bot driver ${this.#ctx.sessionId}: ${line}`));
    void answer.then(apply);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([answer, new Promise<void>((r) => { timer = setTimeout(r, CLEAR_GRACE_MS); })]);
    if (timer !== undefined) clearTimeout(timer);
  }

  /** An input through the `message.in` hooks, behind every input that arrived before it (`#inChain`): what the hooks
   *  made of it, or the input as it was when a hook fails. */
  /** An input as the model reads it. The local model is given a person's picture itself (`SmallSession.picture`), not its path. */
  #inputText(input: TurnInput): string {
    const small = this.#d.small;
    const line = this.#deviceLine(input);
    const about = (id: string): AgentAbout | undefined => { try { return this.#d.aboutAgent?.(id); } catch { return undefined; } };
    if (this.#ownThread && input.from === "reaction") return reactionInput(input);
    if (this.#ctx.copyAlone === true && this.#copied != null && input.from === "routine" && input.notify !== true) {
      // (Its first input, which comes again as it was when it goes back in line; what it is asked later needs no words of its own.)
      this.#alone ??= input.text;
      if (input.text === this.#alone) return `${aloneWords(input.name, this.#ctx.computer)}\n\n${formatTurnInput(input, this.#ctx.kind, line, about)}`;
    }
    if (this.#ctx.copyOf !== undefined && this.#ctx.copyAlone !== true && input.from === "routine" && input.notify !== true) return `${this.#copied != null ? copyWords(input.name) : this.#keptOwed === undefined ? NO_CHAT_HERE : copyWords(input.name)}\n\n${formatTurnInput(input, this.#ctx.kind, line, about)}`;
    // A copy's task, and what its conversation adds to it. (One that goes back in line comes again as it was.)
    if (this.#ctx.task !== undefined && input.from === "bot" && input.session === this.#ctx.copyOf) {
      this.#task ??= input.text;
      if (input.text !== this.#task) return `${FROM_THE_CHAT}\n${input.text}`;
      return `${this.#copied != null || this.#keptOwed !== undefined ? taskWords(this.#ctx.task.title) : TASK_WITHOUT_CHAT}\n\n${input.text}`;
    }
    // What it does by itself is the engine's own text, whole (`bots/own-work.ts`).
    if (input.from === "routine" && input.own !== undefined) return input.text;
    if (this.#ownThread && input.from === "routine" && input.notify === true) return formatTurnInput(input, this.#ctx.kind, line, about).replace(ROUTINE_REPORT_FRAME, () => ROUTINE_REPORT_OWN);
    if (small === undefined || input.from !== "user" || input.images === undefined || input.images.length === 0) return formatTurnInput(input, this.#ctx.kind, line, about, this.#ownThread);
    const { images, ...rest } = input;
    return [formatTurnInput(rest, this.#ctx.kind, line), ...images.map((img) => small.picture(img.n, img.path))].join("\n");
  }

  /** What the engine itself says beside a person's message to a bot: after the hooks, which see the person's words alone. The local model isn't told. */
  #beside(input: TurnInput, text: string): string {
    if (this.#ownThread) {
      if (input.from === "reaction") return text;
      if (input.from === "routine" && input.own !== undefined) return `${text}\n[${ONLY_SENT}]`;
      if (input.from !== "user") return `${INTO_YOUR_THREAD}\n${text}`;
      if (input.text.trimStart().startsWith("/")) return text;
      const cut = this.#d.messages!.latest(this.#ctx.sessionId), told = cut?.cutOff !== true || cut.id === this.#cutOffTold;
      this.#cutOffTold = cut?.id;
      return [...(told ? [] : [cutOffLine(cut)]), personLine(input, this.#d.personZone?.()), `${BOT_TURN_LINE.slice(0, -1)} ${ONLY_SENT}]`, text].filter((l) => l !== "").join("\n");
    }
    if (input.from !== "user" || this.#ctx.kind !== "bot") return text;
    const read = this.#d.small === undefined ? besideMessage(input.text, text) : text;
    // Which message it answers and what they reacted to is said to every model.
    const about = input.text.trimStart().startsWith("/") ? "" : personLine({ ...input, id: undefined }, this.#d.personZone?.());
    return about === "" ? read : `${about}\n${read}`;
  }

  /** The device line due before this input, or none; a failing lookup says nothing. */
  #deviceLine(input: TurnInput): string | undefined {
    try { return this.#d.deviceLine?.(this.#ctx, input); } catch { return undefined; }
  }

  #messageIn(raw: string, signal: AbortSignal, use?: (text: string) => void, skip?: () => boolean): Promise<string> {
    const hs = this.#hookSession;
    // An input whose host turn ended before its hooks' turn came (`skip`) isn't run through them: the host has it back.
    const out = this.#inChain.then(() => (skip?.() === true ? raw : this.#hooks.messageIn(hs, raw, signal))).catch(() => raw).then((text) => {
      if (skip?.() === true) return text;
      // Used inside the chain's link, so the next input's hooks start only after this one is where it goes.
      try { use?.(text); } catch (err) { this.#log(`bot driver ${this.#ctx.sessionId}: an input after its hooks failed: ${err instanceof Error ? err.message : String(err)}`); }
      return text;
    });
    this.#inChain = out.then(() => {}, () => {});
    return out;
  }

  async #settleTurn(end: TurnEnd): Promise<void> {
    const session = this.#ctx.sessionId;
    this.#bashLineClear();
    // A call whose hook ran but which the round then dropped (agent SDK 0.0.93: no PostToolUse comes for it): its mark
    // and its plugins-folder listing go with the turn (its copy goes with the sweep below).
    this.#remoteCalls.clear();
    this.#outsideNamed.clear();
    this.#pluginNamesBefore.clear();
    await this.#sweepCopies(false);
    try {
      await this.#d.holds?.releaseSession(session);
    } catch (err) {
      this.#log(`bot driver ${session}: releasing holds failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    await this.#hooks.turnEnd(this.#hookSession, end.text, turnOutcomeOf(end.reason)).catch(() => {});
  }

  async interrupt(): Promise<void> {
    this.#children.stopAll();
    const t = this.#turn;
    const inc = this.#inc;
    if (t === undefined || t.ended || inc === undefined) return;
    if (t.interrupted) return;
    t.interrupted = true;
    // What was pushed to fold and not yet taken is cleared from the runtime and leads the next turn (§6.4: other
    // bots' messages are never lost to the user's interrupt).
    // Cleared, they are never taken, and the host puts them back in line, behind the person's message where its rule says
    // so (§6.4); what the runtime already folded in is told taken by its fold frame, which comes before the turn's result.
    await this.#clearPushes(inc, t);
    try {
      await inc.query.interrupt();
    } catch (err) {
      this.#log(`bot driver ${this.#ctx.sessionId}: interrupt failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    // A turn the pause holds at its start ends without a request (`#promptHold`).
    this.#releasePromptHolds("interrupt");
  }

  async compact(req: { reason: "cache" | "full" | "user"; signal: AbortSignal }): Promise<Compacted> {
    if (this.#stopped || req.signal.aborted) return { compacted: false };
    // A compaction is a model request: none while the pause holds or this computer doesn't run the bot (lane D's host
    // asks `mayStart` first too).
    if (!this.#ctx.mayAct()) return { compacted: false };
    return this.#whileWorking(() => this.#compact(req.signal));
  }

  async #compact(signal: AbortSignal): Promise<Compacted> {
    const state = this.#readState();
    if (this.#inc === undefined && !(await this.#hasTranscript(state.backendSessionId))) return { compacted: false, nothing: true };
    const inc = await this.#openAlone();
    if (this.#stopped || signal.aborted) return { compacted: false };
    const shorten = inc.query.compact?.bind(inc.query);
    if (shorten === undefined) return { compacted: false };
    await this.#hooks.compactBefore(this.#hookSession).catch(() => {});
    if (signal.aborted) return { compacted: false };
    let off: (() => void) | undefined;
    let spent: TurnUsageEvent[] = [];
    const aborted = new Promise<"aborted">((resolve) => {
      const on = () => resolve("aborted");
      signal.addEventListener("abort", on, { once: true });
      off = () => signal.removeEventListener("abort", on);
    });
    try {
      // The host can move on before the runtime's own compaction settles.
      const compact = this.#whileWorking(() => during("bot runtime: compaction", shorten));
      const r = await Promise.race([compact, aborted]);
      if (r === "aborted") return { compacted: false };
      // The next turn begins a new runtime, which adds up from nothing: what the summary cost is told now, where the runtime says it.
      spent = (inc.cost ??= new TurnCost()).of(r as { modelUsage?: unknown });
    } catch (err) {
      // The runtime keeps the last exchanges as they are: a conversation of no more than those has nothing to shorten.
      if ((err as { code?: unknown } | null)?.code === "nothing_to_compact") return { compacted: false, nothing: true };
      this.#log("bot driver: compaction failed");
      return { compacted: false };
    } finally {
      off?.();
    }
    // The harness blocks (the MCP block, the devices, the memory index, the instructions) rebuild at the next turn.
    this.#rebuild = true;
    this.#textsForgotten();
    await this.#hooks.compactAfter(this.#hookSession).catch(() => {});
    return { compacted: true, ...(spent.length === 0 ? {} : { spent }) };
  }

  goesOn(): boolean { return (this.#inc?.tasks.size ?? 0) > 0 || this.#children.running; }

  async stop(): Promise<void> {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#cancelRest?.();
    if (this.#d.chats?.get(this.#ctx.sessionId) === this) { this.#d.chats.delete(this.#ctx.sessionId); this.#d.pagesAgain?.delete(this.#ctx.sessionId); }
    await this.interrupt();
    const inc = this.#inc;
    if (inc !== undefined) await this.#closeIncarnation(inc, "end");
    await this.#sweepCopies(true);
    await this.#dropChatCopy();
    const session = this.#ctx.sessionId;
    for (const step of [() => this.#d.terminals?.closeSession(session), () => this.#d.holds?.releaseSession(session), () => this.#endCommandSandbox("the session ended"), () => this.#d.mounts?.close(session), () => this.#d.mountWrites?.dropSession(session)]) {
      try {
        await step();
      } catch (err) {
        this.#log(`bot driver ${session}: ending failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** Lets the runtime go without ending the session (a shutdown): it resumes with the next daemon. */
  async release(): Promise<void> {
    this.#cancelRest?.();
    this.#children.stopAll();
    if (this.#d.chats?.get(this.#ctx.sessionId) === this) { this.#d.chats.delete(this.#ctx.sessionId); this.#d.pagesAgain?.delete(this.#ctx.sessionId); }
    const inc = this.#inc;
    if (inc !== undefined) await this.#closeIncarnation(inc, "end");
    await this.#sweepCopies(true);
    // Its live folders end with the runtime (nothing of them outlives the engine); the next one makes them again.
    try {
      this.#endCommandSandbox("the runtime was let go");
      await this.#d.mounts?.close(this.#ctx.sessionId);
    } catch (err) {
      this.#log(`bot driver ${this.#ctx.sessionId}: ending its live folders failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/** Lane D's `DriverFactory` for bots and side threads. */
export function botDriverFactory(deps: BotDriverDeps): (ctx: BotSessionContext) => BotSessionDriver {
  const kept: BotDriverDeps = { ...deps, chats: deps.chats ?? new Map(), pagesAgain: deps.pagesAgain ?? new Map() };
  return (ctx) => new BotSessionDriver(ctx, kept);
}

/** Whether the driver's state for a session exists (a test's check). */
export function botDriverStateExists(home: string, sessionId: string): boolean {
  return existsSync(join(home, "sessions-runtime", `${sessionId.replace(/[^A-Za-z0-9._-]/g, "_")}.json`));
}

/** A list whose order means nothing: the paths, hosts, sockets and commands a sandbox allows or denies. Any other
 *  list (`ripgrep.args`, say) keeps its order. */
const UNORDERED_SANDBOX_LIST = /^(allow|deny|excluded)/i;

/** A sandbox as canonical JSON: keys sorted, the unordered lists sorted, every other list in its order, and an
 *  undefined list entry as null, so the same settings compare equal however they were built. */
export function canonicalSandbox(sandbox: unknown): string {
  const norm = (v: unknown, key?: string): unknown => {
    if (Array.isArray(v)) {
      const items = v.map((x) => (x === undefined ? null : norm(x)));
      return key !== undefined && UNORDERED_SANDBOX_LIST.test(key) ? items.map((x) => JSON.stringify(x)).sort().map((x) => JSON.parse(x) as unknown) : items;
    }
    if (v !== null && typeof v === "object") return Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().map((k) => [k, norm((v as Record<string, unknown>)[k], k)]));
    return v;
  };
  return JSON.stringify(norm(sandbox ?? null));
}

/** A scratch entry's `home/` as a literal deny (`<home>/scratch/<bot>/home`, `<home>/scratch/_/<id>/home`; never a pattern). */
const ENTRY_HOME_LITERAL = /\/scratch\/(?:_\/)?[^/*?[\]]+\/home$/;

/** `canonicalSandbox` of `sandbox` without the scratch entries' `home/` literals in its denies: the part of a sandbox that
 *  changes when another session of this MOSS comes or goes (mount/entry-records.ts). */
export function sandboxLessEntryHomes(sandbox: unknown): string {
  if (sandbox === null || typeof sandbox !== "object") return canonicalSandbox(sandbox);
  const s = sandbox as { filesystem?: Record<string, unknown> };
  const fs = s.filesystem;
  if (fs === undefined || fs === null || typeof fs !== "object") return canonicalSandbox(sandbox);
  const keep = (v: unknown) => (Array.isArray(v) ? v.filter((p) => typeof p !== "string" || !ENTRY_HOME_LITERAL.test(p)) : v);
  return canonicalSandbox({ ...s, filesystem: { ...fs, ...("denyWrite" in fs ? { denyWrite: keep(fs.denyWrite) } : {}), ...("denyRead" in fs ? { denyRead: keep(fs.denyRead) } : {}) } });
}

/** What changed between two sandboxes, for the log: the paths each deny or allow list gained and lost, else the keys that differ. */
export function sandboxChangeSummary(builtJson: string | undefined, now: unknown): string {
  let was: Record<string, unknown> = {};
  try { was = (JSON.parse(builtJson ?? "null") ?? {}) as Record<string, unknown>; } catch { was = {}; }
  const n = (now ?? {}) as Record<string, unknown>;
  const fsOf = (v: Record<string, unknown>) => ((v.filesystem ?? {}) as Record<string, unknown>);
  const parts: string[] = [];
  for (const k of ["allowWrite", "denyWrite", "denyRead", "allowRead"]) {
    const a = new Set((fsOf(was)[k] as unknown[] | undefined ?? []).map(String));
    const b = new Set((fsOf(n)[k] as unknown[] | undefined ?? []).map(String));
    const plus = [...b].filter((x) => !a.has(x));
    const minus = [...a].filter((x) => !b.has(x));
    if (plus.length + minus.length > 0) parts.push(`${k} +${plus.slice(0, 4).join(",")}${plus.length > 4 ? ",…" : ""} -${minus.slice(0, 4).join(",")}${minus.length > 4 ? ",…" : ""}`);
  }
  if (parts.length > 0) return parts.join("; ");
  const keys = [...new Set([...Object.keys(was), ...Object.keys(n)])].filter((k) => canonicalSandbox(was[k]) !== canonicalSandbox(n[k]));
  return keys.length > 0 ? `keys ${keys.join(",")}` : "no difference seen";
}

/** A bot's model and effort as the runtime was opened with them. */
function modelKey(bot: { model: string; effort?: string }): string {
  return `${bot.model}\u0000${bot.effort ?? ""}`;
}

/** The model part of a `modelKey`. */
/** The provider of a model tag (`<provider>/<model>`); the whole tag when it has none. */
function providerOfModel(model: string): string {
  const slash = model.indexOf("/");
  return slash > 0 ? model.slice(0, slash) : model;
}

function modelOf(key: string): string {
  return key.slice(0, key.indexOf("\u0000"));
}

/** `open`'s flags for a copy: a new file only (never one that's there), never through a link. */
const EXCLUSIVE_NEW_FILE = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0);

/** Both session drivers use their own scratch path and an engine-issued task id. */
export async function saveBackgroundReport(home: string, scratch: string, task: string, markdown: string): Promise<string> {
  ownedFolderChain(home, scratch);
  const path = join(scratch, `${task}.md`);
  const file = await open(path, EXCLUSIVE_NEW_FILE, 0o600);
  try { await file.writeFile(markdown); } finally { await file.close(); }
  return path;
}

/** Makes `dir` under `root`, one level at a time (mode 0700, never recursively), and checks every part from `root`
 *  down by lstat: a real folder (never a link), owned by this process's user where the OS says. Throws on anything
 *  else, naming the part. */
export function ownedFolderChain(root: string, dir: string): void {
  const rel = relative(root, dir);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) throw new Error("the folder for a copy isn't under the MOSS home");
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  const check = (p: string) => {
    const st = lstatSync(p);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`a copy can't be made here: ${p} isn't a plain folder`);
    if (uid !== undefined && st.uid !== uid) throw new Error(`a copy can't be made here: ${p} isn't this user's`);
  };
  check(root);
  let at = root;
  for (const part of rel.split(sep)) {
    at = join(at, part);
    try {
      mkdirSync(at, { mode: 0o700 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    check(at);
  }
}

/** Whether `path` is a plain file (no link, one name) directly in `dir`. */
export function isOwnCopy(path: string, dir: string): boolean {
  if (dirname(path) !== dir) return false;
  try {
    const st = lstatSync(path);
    return st.isFile() && st.nlink === 1;
  } catch {
    return false;
  }
}
