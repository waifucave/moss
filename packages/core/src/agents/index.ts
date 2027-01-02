import { botLevel } from "../bots/level";
// The Agent tool (spec §9.3; plan §4 lane K, M1): bots delegate to ACP agents running as local processes, through
// one bridge MCP server per agent session. Owner: lane K.
//
// | Module              | What                                                                                   |
// | :------------------ | :------------------------------------------------------------------------------------- |
// | `acp/`              | the ACP client: a tolerant JSON-RPC peer, the wire shapes, one agent session, and the  |
// |                     | record of the user's own selections an agent saves (`selections.ts`)                  |
// | `process/`          | launching an agent contained as a group, its environment allow-list, the process table |
// | `quirks.ts`         | the quirks table: how each measured backend bends ACP (spike S5)                        |
// | `backend.ts`        | `AcpAgentBackend`, the spine's `AgentBackend` for a local ACP agent                     |
// | `bridge/`           | the bridge MCP server (its own process), its token, and its parts for C's MOSS server |
// | `driver.ts`         | the session driver: the host runs an agent's turns through it                           |
// | `manager.ts`        | `Agent`, `TaskStop`, lane D's hooks, the bridge's methods, reattaching after a restart |
// | `transcript.ts`     | `bots/<bot>/agents/<session>/`: the wire minus replays, MOSS's own record, stderr    |
// | `records.ts`        | the daemon's own record of each session, in the fenced run folder, for a reattach      |
// | `paths.ts`          | a permission request's paths, resolved and real, for the fence                         |
// | `watchdog.ts`       | the 10-minute stall watchdog                                                            |
// | `sandbox/`          | which agents' own sandboxes hold the fence (S8), their writers, the OK for the rest     |
// | `claude-code/`      | skills, agent definitions and shimmed hooks placed in Claude Code; the hook shim         |
// | `tools.ts`, `rpc.ts`| the bot's tools and the `agent.*` methods, for lane A's runtime and lane C's server     |
// | `testing/`          | the scripted ACP agent and the conformance harness                                       |
//
// The protocol layer (`acp/`) imports nothing from the daemon but the spine's contract types, so it can move into
// clover-sdk's ACP package (plan §4 K) once that package exists; K-M3 adds the agent side there for the inherited
// coding agent.
import { realpathSync } from "node:fs";
import { realHome } from "../real-home";
import { join, relative } from "node:path";
import type { Level } from "@waifucave/moss-protocol";
import type { AgentBackend } from "../contracts/agent-backend";
import type { ApprovalBroker } from "../contracts/approval-broker";
import type { Clock } from "../contracts/clock";
import type { Fence } from "../contracts/fence";
import type { SessionHost } from "../contracts/session-host";
import type { Tree } from "../contracts/tree";
import { UserSelections } from "./acp/selections";
import { AcpAgentBackend, type AcpStartSpec } from "./backend";
import { bridgeMossParts, type BridgeMossParts } from "./bridge/handlers";
import { bridgeCommand } from "./bridge/main";
import { BridgeTokens } from "./bridge/tokens";
import type { BridgeToolSource } from "./bridge/tools";
import { AgentManager, type AgentManagerOptions, type AgentPauseGate } from "./manager";
import { FileAgentOks } from "./sandbox/oks";
import { hookShimCommand } from "./claude-code/hook-shim";
import { placeInClaudeCode } from "./claude-code/placement";
import type { HookSource } from "../runtime-sdk/turn-loop/hooks";
import type { PluginPartsSource } from "./placement";
import { contributedBackends, ContributedBackendCache, type ContributedBackend } from "./plugin-backends";
import { AdapterStore } from "./adapter/store";
import type { IndexFetch } from "../registry/indexes/client";
import { pluginBunForStart } from "../registry/plugin-run";
import { BackendModelLists, reportedModels } from "./model-list";
import { ADMISSIONS } from "./sandbox/admission";
import type { PluginRegistry } from "../contracts/plugin-registry";
import { isBundledMoss } from "../runtime-sdk/model-plugins/load";
import { MossCodeBackend, type MossCodeDeps } from "./moss-code/backend";
import { codeAgentDoor, CodeAgentService } from "./code-agent/service";
import type { CodeAgentDoor } from "../ipc/moss";
import { StallWatchdog } from "./watchdog";
import { deniesAround } from "./memory";
import { LIVE_FOLDERS } from "./work-folder";
import { AgentPeers, type AgentPeersOptions } from "./remote";
import { inProcessAgentBackend, type BotChildSandbox, type InProcessBackendDeps } from "../runtime-sdk/turn-loop/subagent-backend";
import { botChildFor, botChildRunsLater, grantsCover, type BotChildHomes } from "./bot-child";
import { hostOsOf } from "../runtime-sdk/turn-loop/home-deny";
import { sessionScratchDir } from "../bots/paths";
import { homedir } from "node:os";

export { AcpAgentSession, onceOnly, type WireTap } from "./acp/session";
export { RpcPeer, RpcError } from "@waifucave/clover-agent-sdk/acp";
export { AcpAgentBackend, versionSatisfies, type AcpStartSpec, type AgentWire, type BackendCommand } from "./backend";
export { bridgeMossParts, type BridgeMossParts, type BridgeHandlers } from "./bridge/handlers";
export { bridgeCommand, BRIDGE_MAIN_PATH } from "./bridge/main";
export { peerPidOf } from "./bridge/peer";
export { BRIDGE_ENV, runBridge } from "./bridge/server";
export { BridgeTokens } from "./bridge/tokens";
export { BRIDGE_OWN_TOOLS, GLOSSARY, SEND_MESSAGE, bridgeInstructions, type BridgeCallContext, type BridgeToolDef, type BridgeToolSource } from "./bridge/tools";
export { AgentDriver, type AgentLogEvent } from "./driver";
export { AgentManager, BRIDGE_SERVER_PREFIX, effectOf, promptOf, ruleKeyOf, type AgentCaller, type AgentPauseGate, type AgentRequest, type AgentSessionHooks } from "./manager";
export { agentPaths } from "./paths";
export { agentRecordPath, readAgentRecord, type DaemonAgentRecord } from "./records";
export { buildAgentEnv, launchContained } from "./process/launch";
export { AgentQuirksSchema, QuirksFileSchema, bundledAgentPluginId, contributedBackends, quirksWithCommand, readQuirksFile, type ContributedBackend, type FileQuirks, type QuirksFile } from "./plugin-backends";
export { MOSS_CODE_ID, MOSS_CODE_QUIRKS, MOSS_CODE_TOOLS, MossCodeBackend, type MossCodeDeps } from "./moss-code/backend";
export { inProcessBridgeServer } from "./bridge/in-process";
export { codeAgentDoor, CodeAgentService, type CodeAgentServiceOptions } from "./code-agent/service";
export { codeAgentMain, runCodeAgentRelay, type CodeAgentRelayOptions } from "./code-agent/relay";
export { AgentPeers, MAX_STREAM_LINE, MAX_STREAM_TURN, RemoteAgentDriver, peerLevel, type AgentPeersOptions } from "./remote";
export { UserSelections } from "./acp/selections";
export { agentMethods } from "./rpc";
export { agentToolDefs, type CoreToolDef } from "./tools";
export { AgentTranscript, botSegment, redactDeep, TRANSCRIPT_CAPS, transcriptPaths } from "./transcript";
export { NO_PARTS, type HookEvent, type PluginParts, type PluginPartsSource } from "./placement";
export { placeInClaudeCode, matcherOf, shellQuote } from "./claude-code/placement";
export { dropAllow, hookShimCommand, hookShimMain, runHook } from "./claude-code/hook-shim";
export { AGENT_COMMAND_MAX_MS, StallWatchdog } from "./watchdog";
export { ADMISSIONS, admissionFor, type SandboxAdmission, type SandboxSetup, type SandboxWriter } from "./sandbox/admission";
export { WRITERS, codexWriter, claudeCodeWriter } from "./sandbox/writers";
export { FileAgentOks, MemoryAgentOks, agentOksPath, type AgentOks, type AgentOkKey } from "./sandbox/oks";

export interface AgentsOptions {
  /** The manager's `environments`. */
  environments?: AgentManagerOptions["environments"];
  home: string;
  /** The fetch for an agent's adapter tarballs (the pinned https fetch with the plugin downloads' limits by default; tests
   *  pass a fake registry's). */
  adapterDownload?: IndexFetch;
  /** The bot's own shell write roots for a conversation at a level, as its sandbox draws them now, with its
   *  RequestAccess grants (the conversation's and its kept ones): a bot's agent whose root they cover runs its commands
   *  with no card (the manager's `childCommandsHeld`); without it every command of a bot's agent asks on a card. */
  /** What a new coding session shows of its work (the manager's `transcript`). */
  transcript?: () => "short" | "all" | undefined;
  botWriteRoots?: (conversation: string | undefined, bot: string, level: Level | undefined) => readonly string[];
  /** What an agent here offers to start with (`agent.options`), for a bot on another environment that means this one. */
  startOptions?: AgentManagerOptions["startOptions"];
  outputStyles?: AgentManagerOptions["outputStyles"];
  contextWindowOf?: AgentManagerOptions["contextWindowOf"];
  openPage?: AgentManagerOptions["openPage"];
  /** The plugins' turn hooks (the bots' `pluginHooks`), read at each call: an agent's permission requests meet
   *  `tool.before` (the manager), and an in-process delegation's tool calls run them in its runtime. */
  hooks?: HookSource;
  computer: string;
  /** The daemon's own endpoint (`<home>/run/core.sock`, or the Windows pipe), where the bridge says hello. */
  socketPath: string;
  host: SessionHost;
  approvals: ApprovalBroker;
  tree: Pick<Tree, "resolve">;
  fence: Pick<Fence, "checkAgentRoot" | "policy" | "touches">;
  clock: Clock;
  /** The plugins' `agentBackends` entries (the bundled `moss/agent-<id>` plugins and any other), read at each start. */
  registry?: Pick<PluginRegistry, "entries" | "get">;
  /** The backends to offer in place of the registry's (tests). */
  backends?: (wire: AgentManager["wire"]) => AgentBackend[];
  pluginTools?: BridgeToolSource;
  pluginParts?: PluginPartsSource;
  /** `Glossary` on the bridge (plugin-reach.ts `agentGlossary`): the session's skills, agent definitions and tools. */
  glossary?: AgentManagerOptions["glossary"];
  /** A computer's level, for the read-only mode of an agent that acts without asking; read-only when unknown. */
  levelOf?: (computer: string) => Level | undefined;
  codingStart?: (computer: string) => Level | undefined;
  botLevelOf?: (computer: string) => Level | undefined;
  /** Where a session's finished plan is put to the person (`AgentManagerOptions.plans`). */
  plans?: import("./manager").AgentManagerOptions["plans"];
  /** The person's stored `computers.mode`, live (`AgentManagerOptions.shellMode`). */
  shellMode?: () => string | undefined;
  /** This computer's judgement of a harness transfer's reads and writes on this disk (`AgentManagerOptions.judgeHere`). */
  judgeHere?: AgentManagerOptions["judgeHere"];
  /** The group the coding harnesses are fed (`AgentManagerOptions.group`): none until G4's exec tools are injected. */
  group?: AgentManagerOptions["group"];
  /** The device a delegating session is attached to now (`AgentManagerOptions.attachedOf`). */
  attachedOf?: (session: string) => string | undefined;
  /** The current environment by name when a session has moved from its host. */
  attachedElsewhere?: AgentManagerOptions["attachedElsewhere"];
  /** The levels changed (the computer registry's `watch`): running agents follow straight away (`levelsChanged`). */
  watchLevels?: (fn: () => void) => () => void;
  /** The pause switch (lane D's gate): paused, delegated agents are held. */
  pause?: AgentPauseGate;
  /** MOSS's own coding agent (`moss-code`) on the embedded runtime: lane A's embedded-session seam
   *  (`embeddedSessionOptions`, `fillProvider`) and the user's default model. Without it the backend isn't offered. */
  mossCode?: Pick<MossCodeDeps, "countTool" | "meter" | "modelOf" | "helperLimit" | "execTool" | "local" | "ended" | "baseOptions" | "fillProvider" | "defaultModel" | "defaultEffort" | "query" | "tasks" | "windowsShell" | "sandboxReady" | "openHere" | "readRules" | "questions" | "routing" | "chatFiles">;
  /** Agents on other computers (K-M3, remote.ts), over lane J's link: the transport, the computers' devices, who may
   *  call, and this computer's lease fence (#237). Without it, an agent runs only here. */
  peers?: Pick<AgentPeersOptions, "transport" | "computer" | "mayCall" | "fence">;
  /** Lane A's in-process subagents (`moss`, A-M3) on the embedded runtime: its embedded-session seam and the user's
   *  default model. The pause and the folders it may never reach are the core's (`inProcessBackend`). Without it the
   *  backend isn't offered. */
  inProcess?: Omit<InProcessBackendDeps, "pauseGateFor" | "privateFoldersFor">;
  /** The user's home folder, which `home/<Computer>/` names (the OS's by default): where an outside ACP client's folder
   *  is placed in the tree (`moss-core code-agent`). */
  userHome?: string;
  /** The person's read rules, and what is said when an agent starts outside MOSS's sandbox while they hold (the manager's). */
  readRules?: AgentManagerOptions["readRules"];
  readRulesGap?: AgentManagerOptions["readRulesGap"];
  memoryFolder?: AgentManagerOptions["memoryFolder"];
  /** Each agent or coding session's turn as it starts (the manager's `turnStarted`). */
  turnStarted?: AgentManagerOptions["turnStarted"];
  /** The device line due before a user's message (the manager's `deviceLine`). */
  deviceLine?: AgentManagerOptions["deviceLine"];
  /** What a session's pages told its agent (the manager's `pageContext`). */
  pageContext?: AgentManagerOptions["pageContext"];
  /** An agent's own notice to the person (the manager's `tellPerson`). */
  tellPerson?: AgentManagerOptions["tellPerson"];
  /** Whom a session may write to through its plugins (the manager's `contacts`). */
  contacts?: AgentManagerOptions["contacts"];
  /** The terminal tabs beside a session (the manager's `terminals`). */
  terminals?: AgentManagerOptions["terminals"];
  /** What `Panel` reaches the window by (the manager's `panel`). */
  panel?: AgentManagerOptions["panel"];
  /** What `Sessions` asks the engine for (the manager's `sessionCalls`). */
  sessionCalls?: AgentManagerOptions["sessionCalls"];
  /** What `Sessions` is told of a session another environment keeps (the manager's `sessionCopy`). */
  sessionCopy?: AgentManagerOptions["sessionCopy"];
  /** And its start of one (the manager's `sessionStart`). */
  sessionStart?: AgentManagerOptions["sessionStart"];
  proposals?: AgentManagerOptions["proposals"];
  /** And what its `Workspace` reaches here. */
  workspace?: AgentManagerOptions["workspace"];
  settings?: AgentManagerOptions["settings"];
  sessionWatches?: AgentManagerOptions["sessionWatches"];
  /** `Suggest`, for the same sessions. */
  suggest?: AgentManagerOptions["suggest"];
  getFile?: AgentManagerOptions["getFile"];
  log?: (line: string) => void;
}

/** A gate that never holds, for a delegation no pause switch covers. */
export const OPEN_PAUSE_GATE: AgentPauseGate = { mayAct: () => true };

/** The MOSS home as written and as it really is: the folders no agent may read or write (#208's default-deny). */
function realOrSelf(path: string): string {
  try { return realpathSync(path); } catch { return path; }
}

export function homeFoldersOf(home: string): string[] {
  let real = home;
  try {
    real = realHome(home);
  } catch {
    // Not made yet: the written path is all there is.
  }
  return real === home ? [home] : [home, real];
}

/** The same, for an agent whose root is its bot's own work folder: the home's other entries, in both spellings. */
function homeFoldersAround(home: string, own: string | undefined): string[] {
  const folders = homeFoldersOf(home);
  if (own === undefined) return folders;
  const real = folders.at(-1)!;
  return folders.flatMap((f) => {
    const there = join(f, relative(real, own));
    return [...deniesAround([f], there), join(there, LIVE_FOLDERS)];
  });
}

/** Lane A's in-process backend as the core registers it: every delegation gets the pause gate (an open one when there
 *  is no switch, so the required form of lane A's seam is met), and the whole MOSS home is a private folder, which
 *  the backend denies to its file tools by rule and to its Bash sandbox, on top of the manager's fence. */
export function inProcessBackend(deps: Omit<InProcessBackendDeps, "pauseGateFor" | "privateFoldersFor">, o: { home: string; userHome?: string; pause?: AgentPauseGate; sandboxReady?: () => boolean }): AgentBackend {
  const gate = o.pause ?? OPEN_PAUSE_GATE;
  // The session's own pause when the manager hands one (for an agent run for another computer, that computer's
  // forwarded switch too), else this computer's.
  // Its sandbox is the embedded runtime's, which only macOS has for now: the backend's own `detect` says it isn't
  // available elsewhere, with the reason (`sandboxReady`, the check it reads, passed through).
  const b = inProcessAgentBackend({
    ...deps, pauseGateFor: (spec) => (spec as AcpStartSpec).pause ?? gate, privateFoldersFor: (spec) => homeFoldersAround(o.home, spec.fence.ownScratch),
    // A bot's child drawn by the bot's own builder, always: the one given, or this home's.
    botChild: deps.botChild ?? botChildFor({ mossHome: o.home, userHome: o.userHome ?? homedir() }),
    ...(o.sandboxReady !== undefined ? { sandboxReady: o.sandboxReady } : {}),
  });
  return { ...b, start: (spec) => b.start(spec) };
}

/** Wires the Agent tool for one daemon: the tokens, the bridge's parts for lane C's MOSS server (`moss`: pass
 *  them to `createMossServer` as its `bridge`, and its `handlers` among the server's), the watchdog,
 *  the backends and the manager. `close` ends every agent's process (the sessions stay to be reattached), revokes
 *  every token. */
export function createAgents(o: AgentsOptions): { manager: AgentManager; moss: BridgeMossParts; tokens: BridgeTokens; backends: () => AgentBackend[]; lists: BackendModelLists; codeAgent: CodeAgentDoor; computer: string; /** The agents on the person's other computers; none without a link. */ peers?: AgentPeers; close(): Promise<void> } {
  const tokens = new BridgeTokens();
  // A bot's children are drawn by the bot's own builder (agents/bot-child.ts), by construction: both of MOSS's own
  // backends get it here, and refuse a bot's child without it.
  const botChildHomes: BotChildHomes = { mossHome: realOrSelf(o.home), userHome: realOrSelf(o.userHome ?? homedir()), os: hostOsOf() };
  const botChild: BotChildSandbox = botChildFor(botChildHomes);
  // The bridge connects to the daemon's own endpoint, where lane C serves the `bridge` role.
  const socketPath = o.socketPath;
  // Each agent's models: its plugin's declared list, and what a session of it reported (lane MS).
  const lists = new BackendModelLists({ home: o.home, userHome: o.userHome ?? homedir(), ...(o.log ? { log: o.log } : {}) });
  let backends: (forId?: string) => AgentBackend[] = () => [];
  const manager: AgentManager = new AgentManager({
    home: o.home, computer: o.computer, host: o.host, approvals: o.approvals, tree: o.tree, fence: o.fence, clock: o.clock, tokens,
    ...(o.environments === undefined ? {} : { environments: o.environments }),
    ...(o.userHome === undefined ? {} : { userHome: o.userHome }),
    ...(o.readRules ? { readRules: o.readRules } : {}),
    ...(o.readRulesGap ? { readRulesGap: o.readRulesGap } : {}),
    ...(o.memoryFolder ? { memoryFolder: o.memoryFolder } : {}),
    backends: (id) => backends(id),
    bridge: { ...bridgeCommand(), socketPath },
    ...(o.shellMode === undefined ? {} : { shellMode: o.shellMode }),
    ...(o.judgeHere === undefined ? {} : { judgeHere: o.judgeHere }),
    ...(o.group === undefined ? {} : { group: o.group }),
    ...(o.attachedOf === undefined ? {} : { attachedOf: o.attachedOf }),
    ...(o.attachedElsewhere === undefined ? {} : { attachedElsewhere: o.attachedElsewhere }),
    watchdog: new StallWatchdog({ clock: o.clock, ...(o.log ? { log: o.log } : {}) }),
    oks: new FileAgentOks(o.home),
    // Only an agent of the bundled tree has its name in a card's title; by its install record (`approvals/title-name.ts`).
    bundledPlugin: (pluginId) => { const r = o.registry?.get(pluginId); return r !== undefined && isBundledMoss(r); },
    ...(o.pluginTools ? { pluginTools: o.pluginTools } : {}),
    ...(o.pluginParts ? { pluginParts: o.pluginParts } : {}),
    ...(o.glossary ? { glossary: o.glossary } : {}),
    ...(o.startOptions ? { startOptions: o.startOptions } : {}),
    ...(o.outputStyles ? { outputStyles: o.outputStyles } : {}),
    ...(o.contextWindowOf ? { contextWindowOf: o.contextWindowOf } : {}),
    ...(o.openPage ? { openPage: o.openPage } : {}),
    ...(o.hooks ? { hooks: o.hooks } : {}),
    ...(o.levelOf ? { levelOf: o.levelOf } : {}),
    ...(o.codingStart ? { codingStart: o.codingStart } : {}),
    botLevelOf: o.botLevelOf ?? ((computer) => botLevel(o.levelOf?.(computer))),
    ...(o.plans ? { plans: o.plans } : {}),
    ...(o.watchLevels ? { watchLevels: o.watchLevels } : {}),
    ...(o.pause ? { pause: o.pause } : {}),
    ...(o.transcript ? { transcript: o.transcript } : {}),
    ...(o.botWriteRoots ? { childCommandsHeld: (c: { bot: string; parent?: string; rootPath: string; level: Level | undefined }) => grantsCover(o.botWriteRoots!(c.parent, c.bot, c.level), c.rootPath, botChildHomes.os) } : {}),
    childRunsLater: (c, path) => botChildRunsLater(c.fence, { ...botChildHomes, root: c.rootPath, level: c.level }, path),
    ...(o.turnStarted ? { turnStarted: o.turnStarted } : {}),
    ...(o.deviceLine ? { deviceLine: o.deviceLine } : {}),
    ...(o.pageContext ? { pageContext: o.pageContext } : {}),
    ...(o.tellPerson ? { tellPerson: o.tellPerson } : {}), ...(o.contacts ? { contacts: o.contacts } : {}),
    ...(o.sessionCalls ? { sessionCalls: o.sessionCalls } : {}), ...(o.sessionCopy ? { sessionCopy: o.sessionCopy } : {}),
    ...(o.sessionStart ? { sessionStart: o.sessionStart } : {}),
    ...(o.proposals ? { proposals: o.proposals } : {}),
    ...(o.workspace ? { workspace: o.workspace } : {}),
    ...(o.settings ? { settings: o.settings } : {}),
    ...(o.sessionWatches ? { sessionWatches: o.sessionWatches } : {}),
    ...(o.terminals ? { terminals: o.terminals } : {}),
    ...(o.panel ? { panel: o.panel } : {}),
    ...(o.suggest ? { suggest: o.suggest } : {}),
    ...(o.getFile ? { getFile: o.getFile } : {}),
    ...(o.log ? { log: o.log } : {}),
    modelsReported: (b, s) => {
      if (b instanceof AcpAgentBackend) lists.noteSession(b.id, reportedModels(s.configOptions?.(), b.quirks.config), s.ownModel?.());
    },
  });
  const wire = (id: string) => manager.wire(id);
  // Claude Code reads its own skills, agents and hooks folders: the plugins' parts are placed there (§9.3).
  const place = {
    "claude-code": (parts: Parameters<typeof placeInClaudeCode>[0], ctx: { dir: string }) => {
      const r = placeInClaudeCode(parts, { dir: ctx.dir, shim: hookShimCommand() });
      // What was left out (a link inside a skill folder, a name placed already, …), so its author can find out why.
      if (r.placed.skipped.length > 0) o.log?.(`claude-code placement in ${ctx.dir}: left out ${r.placed.skipped.map((x) => `${x.id} (${x.why})`).join(", ")}`);
      return r;
    },
  } as const;
  // One record of the user's own selections for every backend, in the daemon's fenced run folder.
  const selections = new UserSelections(join(o.home, "run", "agents", "selections"));
  // Every ACP backend is a plugin's entry; what the core grants by backend id (an admitted sandbox, Claude Code's
  // placement) applies only to MOSS's own `moss/agent-<id>`.
  // The adapters MOSS provides (agents/adapter): kept under the run folder, fetched behind the card, never in the
  // background. Another version of a package that no active plugin names is removed once a new one is in place.
  const adapters = new AdapterStore({
    home: o.home,
    ...(o.adapterDownload ? { download: o.adapterDownload } : {}),
    keep: () => (o.registry ? contributedBackends(o.registry) : []).flatMap((c) => (c.adapter ? [{ package: c.adapter.package, version: c.adapter.version }] : [])),
    ...(o.log ? { log: o.log } : {}),
  });
  const build = (c: ContributedBackend) => new AcpAgentBackend({
    id: c.id, pluginId: c.pluginId, bundled: c.bundled, name: c.name, quirks: c.quirks, clock: o.clock, wire, selections,
    admissions: c.bundled ? ADMISSIONS : {},
    ...(c.bundled && c.id in place ? { place: place[c.id as keyof typeof place] } : {}),
    ...(c.file.readOnlyMode ? { readOnlyMode: c.file.readOnlyMode } : {}),
    ...(c.file.levelModes ? { levelModes: c.file.levelModes } : {}),
    ...(o.log ? { log: o.log } : {}),
    ...(c.modelList ? { modelList: c.modelList } : {}),
    ...(c.savedSessions ? { savedSessions: c.savedSessions } : {}),
    ...(c.adapter ? { adapter: c.adapter, adapters, runtime: () => pluginBunForStart(o.home) } : {}),
  });
  const cache = new ContributedBackendCache(build);
  // Core backends: MOSS's own coding agent and lane A's in-process subagents.
  const core: AgentBackend[] = [
    ...(o.mossCode ? [new MossCodeBackend({ ...o.mossCode, home: o.home, clock: o.clock, wire, selections, pause: o.pause ?? OPEN_PAUSE_GATE, botChild, socketRoots: (s) => [sessionScratchDir(o.home, { id: s.shellSession, ...(s.bot !== undefined ? { bot: s.bot } : {}) })], ...(o.log ? { log: o.log } : {}) })] : []),
    ...(o.inProcess ? [inProcessBackend({ ...(o.log ? { log: o.log } : {}), ...o.inProcess, botChild }, { home: o.home, ...(o.pause ? { pause: o.pause } : {}) })] : []),
  ];
  if (o.backends) {
    const fixed = o.backends(wire);
    backends = () => fixed;
  } else {
    const registry = o.registry;
    backends = (id) => [...(registry ? cache.backends(registry, o.log, id) : []), ...core];
  }
  const moss = bridgeMossParts(tokens, manager.bridgeHandlers(), o.mossCode?.countTool);
  const peers = o.peers
    ? new AgentPeers(manager, { ...o.peers, home: o.home, clock: o.clock, ...(o.pause ? { pause: o.pause } : {}), ...(o.log ? { log: o.log } : {}) })
    : undefined;
  // `moss-core code-agent` (K-M3b): MOSS's coding agent for an outside ACP client, on the daemon's endpoint
  // (`MossServerDeps.codeAgent`).
  const codeAgents = new CodeAgentService({
    home: o.home, computer: o.computer, host: o.host, tree: o.tree, fence: o.fence, clock: o.clock,
    backend: () => backends().find((b): b is MossCodeBackend => b instanceof MossCodeBackend),
    ...(o.userHome === undefined ? {} : { userHome: o.userHome }),
    ...(o.levelOf ? { levelOf: o.levelOf } : {}),
    ...(o.log ? { log: o.log } : {}),
  });
  const codeAgent: CodeAgentDoor = codeAgentDoor(codeAgents);
  return {
    manager, moss, tokens, backends: () => backends(), lists, codeAgent, computer: o.computer,
    ...(peers === undefined ? {} : { peers }),
    close: async () => {
      peers?.close();
      // The user's coding sessions end with the agents: their relays first, then every agent's process.
      await codeAgents.closeAll();
      await manager.close();
      tokens.revokeAll();
    },
  };
}
