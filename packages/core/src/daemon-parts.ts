// The MOSS parts the daemon runs over this device's links (the daemon integration lane; plan §4 C, H, J and D): lane
// J's computer node and lane D's bot side, started once the links are up and closed in reverse order before them.
//
// * **The computer node** (J, `startComputerNode`) takes its transport, devices, name, `memoryChanged` (H's memory
//   sync) and `lease` from `computerNodeLinks`. Its bots and their placement come from the bot side.
// * **The main computer** is the lease's, never a setting (§6.4): the computer running the bots is the lease's holder
//   while it may act, otherwise the main the user chose (lane D's `LeaseMainComputer`). The computer registry's
//   `isMain` follows it, on this computer and on the others, so whatever runs on the main computer alone (lane J's
//   cloud computers, §9.2) runs on one computer only. A lone computer with no lease is its own main.
// * **The bot side** (D, `createBotSide`) runs over the same main computer, closes its own gate when this computer
//   stops running the bots, and hands them back to a returning main (`MainComputerHandle.setHandBack`). Its methods
//   join the MOSS server's handlers.
// * **The update gate** (lane M's `RunningDaemon.updateGate`): the links renew the lease just before an update's
//   restart (`startDaemonLinks`), and the bot side takes the gate itself (lane D's #246): its running turns are the
//   gate's `bot-turns` source, so an update never restarts the daemon in the middle of one, and no turn starts while
//   an update closes the gate. Each turn is counted once, there.
// * **The agents** (K, `createAgents`) run over the bot side's host, on this computer's node: K's manager, MOSS's own
//   coding agent (`moss-code`) and lane A's in-process subagents on the embedded runtime, held by the bot side's pause
//   switch. Their approvals go through lane C's broker (#267) and their folders through this computer's fence. The
//   MOSS server reaches them through `lateAgentDoors`: `moss-core code-agent` (`codeAgent.*`, K's #291) and the
//   bridge role, both refused until the agents are up and after they stop.
// * **The sessions' records** (H's `SessionRecordSync` into D's host, #279): the sessions this computer runs are
//   copied live to the user's other computers, and theirs land here, so a computer that takes the bots over finds their
//   open turns at once. What comes in goes through `hostForSync`: a grant copied from another computer never grants
//   here (D's reviewer's rule), so a session that moves here asks again on this computer's own card. The lease fences
//   it: a record from an earlier lease is taken as late.
import { PutAway } from "./deletion/put-away";
import { refusedSessionRecords, tombstoneProblem } from "./deletion/tombstones";
import type { HookSource } from "./runtime-sdk/turn-loop/hooks";
import type { CanUseTool, Options, SandboxSettingsConfig, SpawnClaudeCodeProcess } from "@waifucave/clover-agent-sdk";
import { isForkedTask, LEVELS, SESSIONS_METHODS, type AgentDefView, type Caller, type Level, type SessionTask, type TabInputEvent, type TabView, PHONE_FILES_FEATURE } from "@waifucave/moss-protocol";
import { fencedSpawner } from "./fence/fenced-process";
import { heldChangeNotice, putAwayNotice } from "./fence/quarantine-log";
import { peerFence, type PeerWriteFolder } from "./fence/peer-floor";
import { peerFolderSpawnerLinux } from "./fence/peer-folder-linux";
import { windowsPeerFolders } from "./fence/peer-folder-windows-spawner";
import { forgetWindowsRoots, expectStartDuties, forgetWindowsRootsAtStart, stopStandingStamps, windowsDeps } from "./fence/win-fenced";
import { currentUserSid } from "./platform/win-pipe";
import { hostShellHeldFolders } from "./agents/bot-child";
import { personReadDeniedForGrant } from "./fence/person-reads";
import { sweepPeerFolders } from "./computers/fenced-executor";
import type { FarCommands } from "./tree/far-commands";
import { agentShellTools, answerWindowsTask } from "./fence/win-shell-tools";
import { mergePersonReadRules, personReadRulesFromRules } from "./fence/win-read-rules";
import { sdkHomeFor, sdkSettingsPath } from "./agent/paths";
import { sdkDenyRules } from "./settings";
import { browserAppHandlers } from "./browser/app-port";
import { ownerTold, tabHandback } from "./browser/handback";
import type { VisitingSessions } from "./browser/visitors";
import { browserRpcHandlers } from "./browser/rpc-handlers";
import { browserStreamDataHandlers, browserTakeHandlers, browserViewerHandlers } from "./browser/methods";
import { DeviceViews } from "./browser/device-view";
import { RemoteTake } from "./browser/remote-take";
import { ThroughHere } from "./links/through-here";
import { startBrowser, type DaemonBrowser, type StartBrowserOptions } from "./browser/daemon";
import { startBrowserAttach, type BrowserAttachGate } from "./browser/attach";
import type { BrowserPictureBridge } from "./browser/picture-bridge";
import type { SeenFrame } from "./browser/tab-pictures";
import { pluginDataFolder } from "./plugin-host/paths";
import { DEFAULT_PROXY_SETTING, type BrowserProxySetting } from "./browser/proxy";
import type { AppTabPort, BrowserEvent } from "./browser/service";
import { mountScreen, type MountedScreen, type ScreenHelperChoice } from "./screen";
import { createAgents, type AgentPauseGate, type AgentsOptions } from "./agents";
import { pluginAgentDefinitions } from "./agents/rpc";
import { activeCatalog } from "./runtime-sdk/model-plugins/catalog-source";
import { MossApprovalBroker } from "./approvals/broker";
import { beganByOther } from "./approvals/wanted-by";
import { CloudCardDesk } from "./approvals/cloud-cards";
import type { CloudCard } from "./computers/cloud";
import { CloudPairer } from "./computers/cloud-join";
import { cloudInit, imageDownloads, type Download } from "./computers/image";
import { realpathSync } from "node:fs";
import type { CoreToolDef } from "./runtime-sdk/turn-loop/servers";
import { join } from "node:path";
import { botPaths, homeTreePath } from "./bots/paths";
import { sentRootOf } from "./bots/staged-files";
import { heldFolderOfAny, pathsClassOnDisk } from "./approvals/ordinary-paths";
import { personHeldFolders } from "./approvals/held-folders";
import { requestReviewer } from "./approvals/request-reviewer";
import { askedIn } from "./approvals/what-was-asked";
import { hostOs } from "./tree/names";
import { AttachmentBook } from "./tree/computer-tools";
import type { PhoneEnvironment } from "./tree/route";
import { PhoneLink } from "./tree/phone-link";
import { folderDevice, phonesHere } from "./tree/phones-here";
import type { PhonePlace } from "./browser/phone";
import { chatSendFile } from "./agents/chat";
import { agentRouting } from "./agents/moss-code/routing";
import { mossExecToolsFor } from "./exec-tools";
import { mountSupportHere } from "./mount/engine-wiring";
import { fileRuleStore } from "./approvals/rule-store";
import { codingRoutineRun, deviceProofVerifier, type ProgramAnswerVerifier } from "./contracts/approval-broker";
import { ContractError, Listeners } from "./contracts/common";
import type { MethodContext } from "./rpc/handler";
import { MossFence } from "./fence/fence";
import { CardsChanged, CardsEverywhere } from "./approvals/cards-there";
import { approvalCoreEvents, cardReachEvents } from "./approvals/core-events";
import type { CoreEventInput, CoreEventOptions } from "./ipc/core-events";
import { MossRpcError, type BridgeGate, type CodeAgentDoor, type MossConn } from "./ipc/moss";
import { embeddedSessionOptions } from "./runtime-sdk/turn-loop/embedded-session";
import { livePersonReads } from "./fence/person-reads-live";
import { setPluginFenceReadDenies } from "./registry/plugin-fence";
import { withPersonReads } from "./fence/person-fence";
import type { PersonReadRules } from "./fence/person-reads";
import { ERR } from "@waifucave/moss-protocol";
import type { BotSide, BotSideOptions, ComposerSources } from "./bots/wiring";
import { commandViews } from "./commands/views";
import { createBotSide } from "./bots/wiring";
import { environmentNames } from "./tree/environment-names";
import { LeaseMainComputer, soleComputer, type MainComputer } from "./bots/main-computer";
import { plainText, type DriverFactory } from "./bots/service";
import type { MossCodeDeps } from "./agents/moss-code/backend";
import { earlierBlock, earlierMessages } from "./local-model/profile";
import { keptConversation } from "./agents/heard";
import { settleThere, type PlacedDeps } from "./deletion/placed";
import type { Clock } from "./contracts/clock";
import { grantsInForce, type PluginRegistry } from "./contracts/plugin-registry";
import { mayAnswerCards, mayStartSessions } from "./contracts/device-registry";
import { startComputerNode, type ComputerNode, type ComputerNodeOptions } from "./computers/node";
import { computerMethods, computersEvents } from "./computers/rpc";
import { confirmPasteVia, nodeParts, type SafetyReviewer } from "./computers/node-parts";
import type { HolderNoticeAbout } from "./computers/fenced-executor";
import type { EngineNoticeStore } from "./engine-notices/store";
import { appTerminals } from "./computers/app-terminals";
import { AgentTerminals } from "./computers/agent-terminals";
import { watchTranscripts } from "./agents/transcript-retention";
import { SharedTerminals } from "./computers/shared-terminals";
import { TerminalTabs } from "./computers/terminal-tabs";
import type { ApprovalBroker } from "./contracts/approval-broker";
import type { FencedSpawner } from "./fence/spawn";
import { laneMethodHandlers, personMethods, type MossHandler } from "./ipc/moss";
import { MossUsageCounter } from "./usage/counter";
import { sessionToolCount } from "./usage/tool-calls";
import { costsNothing, withAPlan } from "./usage/free";
import { mossUsageDbPath, UsageLedger } from "./usage/ledger";
import { usageMethods } from "./usage/rpc";
import { listedBackendOf, MOSS_BACKEND } from "./runtime-sdk/turn-loop/only-backends";
import type { DurableSessionHost } from "./sessions/durable-host";
import { type LightWriter, NextMessages } from "./sessions/next-messages";
import { WorkLabels } from "./sessions/work-labels";
import { sessionPanelMethods, type SessionPanelDeps } from "./sessions/panel-reads";
import { sessionSearch, type OldSession } from "./sessions/search-rpc";
import type { GhRunner } from "./sessions/work/github";
import { SeenChanges } from "./sessions/work/seen";
import { type SessionWorkDeps, wireSessionWork } from "./sessions/work/rpc";
import { AnyPlace, StartPlaces, worktreesBegun } from "./agents/places";
import { SentFiles } from "./agents/sent-files";
import { HandOver, type StartThere } from "./agents/hand-over";
import { Projects } from "./projects/service";
import { CodeRoutines } from "./code-routines/service";
import { SettingsChangedThere } from "./settings-list/whole";
import { actHere, KeptThere, KeptTold, ListChanged, SessionLists } from "./sessions/kept-there";
import { answerMade, Library } from "./sessions/library";
import { ownFolder } from "./sessions/library/own";
import { libraryMethods } from "./sessions/library/rpc";
import { answerFile, namedFilesDeps, openNamed, type NamedFilesDeps } from "./sessions/named-files";
import { MoveHalves } from "./agents/move-halves";
import { SessionMoves } from "./agents/moves";
import type { SavedSessions } from "./agents/saved-sessions";
import { Besides } from "./agents/beside";
import { forkSaved } from "./agents/saved-fork";
import { mossSessions } from "./runtime-sdk/sessions";
import { awakeWhileWorking, keepAwakeForSessions } from "./lease/awake";
import type { WorkspaceHere } from "./agents/bridge/workspace";
import { openWith, programsHere } from "./sessions/open-with";
import { sessionLogPath } from "./sessions/ids";
import { osOpen, treeToLocal } from "./sessions/reply-file-door";
import { SessionWatches } from "./sessions/session-watches";
import { PullWatches } from "./sessions/work/watches";
import { madeByMoss, SessionWorktrees } from "./sessions/work/worktrees";
import { osPowerKeeper } from "./lease/power";
import { markUnread } from "./sessions/unread";
import { agentMemoryDirs } from "./agents/agent-memory";
import { MOSS_CODE_ID } from "./agents/moss-code/backend";
import { computerNodeLinks, fencingLease, type DeviceLinks } from "./links/node";
import type { OutOf } from "./links/away";
import { deviceOfComputer, linkBotRelay, linkDeliverySender, mountSessionDoors, outboxRelay, outOfDevices, peerAgentsOf } from "./links/bot-relay";
import { LinkOutbox } from "./links/outbox";
import { leaseFence } from "./tree/fencing";
import { asPersonThere } from "./links/as-person";
import { opensAt } from "./fence/open-level";
import { mountPeerUserMessageDoor, peerSessionMethods, sentThere, stagePictureHere } from "./bots/rpc";
import { KeptFiles } from "./sessions/kept-files";
import { answerRoutines, askRoutines, knowsRoutines, RoutineHandOver } from "./routines/hand-over";
import { answerLibrary, askLibrary } from "./sessions/kept-files/link";
import { getFileTool, givenTo } from "./sessions/get-file-tool";
import { smallPreview } from "./sessions/picture-previews";
import { bringUnmade } from "./sessions/kept-files/unmade";
import { replyFilesDepsFor, replyRefusal, type ReplyFilesWiring } from "./sessions/reply-files-deps";
import type { SessionMeta } from "./sessions/durable-host";
import { hostForSync } from "./daemon-session-sync";
import { LiveTurnSync } from "./sync/live-turns";
import { SessionRecordSync } from "./sync/session-records";
import { watchSleep } from "./lease/boot-clock";
import { blocking, during } from "./loop-watch";

/** One turn of the event loop (its timers and I/O run), no wait: the start's long stretches end there. */
const nextTurn = (): Promise<void> => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

/** What the bot side needs that the daemon builds: where the bots come from and what drives their sessions. */
export interface DaemonBotsInput {
  /** The plugin registry the bots come from (`openPluginRegistry` in the daemon). */
  registry: PluginRegistry;
  /** Each session's driver, given the bot side (for its core tools, read at each build) and the computer node. */
  /** The bots' drivers, given the daemon's one approval broker (when the node runs): a bot's calls that ask raise a card
   *  on it (lane C's `botApprovalCheck`). */
  drivers(parts: { side(): BotSide | undefined; node: ComputerNode | undefined; main: MainComputer; broker: MossApprovalBroker | undefined; fence: MossFence; agents(): DaemonAgents | undefined; attachments: AttachmentBook; phones?: () => readonly PhoneEnvironment[] }): DriverFactory;
  /** The tools only other computers have, for an attached agent session (`PluginMcp.remoteOnly`, read at each call): its attach
   *  answer counts those on the environment it attached to (`tree/run-tool.ts`). */
  otherTools?(kind: "agent" | "coding", bot?: string): readonly import("./runtime-sdk/turn-loop/servers").BotMcpServer[];
  /** The bot side is up: what the drivers keep per bot or session hears the bots' removals and the sessions' ends (lane
   *  C's shell grants). Its result is called when the side closes. */
  sideUp?(side: BotSide): () => void;
  defaultModel: BotSideOptions["defaultModel"];
  /** The person's stored `computers.mode`, read live (settings.ts `computersModeFrom`). */
  shellMode?: BotSideOptions["shellMode"];
  /** What an agent here offers to start with (`agents/index.ts` `AgentsOptions.startOptions`). */
  agentStartOptions?: AgentsOptions["startOptions"];
  /** The answer styles there are (`agent/output-styles.ts`). */
  outputStyles?: AgentsOptions["outputStyles"];
  execTool?: (bot?: string) => boolean;
  hasKeyFor?: BotSideOptions["hasKeyFor"];
  /** Whether a model can be set as a bot's (`bot.setUserLayer`; models-list.ts `modelOffer`). */
  modelOffer?: BotSideOptions["modelOffer"];
  /** Where a model that has ended goes (`model-ended.ts`), for the bots and MOSS's coding agent. */
  movedOn?: BotSideOptions["movedOn"];
  /** Asks the local servers again where their answer is out of date (`LocalServers.refresh`). */
  refreshModels?: BotSideOptions["refreshModels"];
  /** The models a session may run, as `models.list {session}` lists them: with it, a phone's `session.composerOffers` is served. */
  composerModels?: ComposerSources["models"];
  /** What MOSS's own bundled plugin chose for a bot, from its verified staged bytes (a loaded tag equal to it asks
   *  nothing). */
  bundledChoice?: BotSideOptions["bundledChoice"];
  /** Lane B's plugin workshop: the bots' `PluginValidate`, `PluginInstall` and `PluginStatus`. */
  workshop?: BotSideOptions["workshop"];
  /** The drop: the folders a bot made in the plugins folder that the registry hasn't recorded yet. */
  drops?: { pending(bot: string): readonly string[] };
  /** The bots' `AppScreenshot`: this computer's app draws a place for them. */
  appScreenshot?: BotSideOptions["appScreenshot"];
  /** Whom a session may write to through its plugins: the bots' tools and the agents' bridge read the same. */
  contacts?: BotSideOptions["contacts"];
  // Lane D's bot-side inputs: what the daemon holds that the bot side's options are built from (`botSideOptions`).
  /** The URL the app loads a plugin's file from (a bot's portrait). */
  assetUrl?: BotSideOptions["assetUrl"];
  /** A bot conversation's compaction numbers (the model's cache life, the settings); the spec's defaults without it. */
  compaction?: BotSideOptions["compaction"];
  /** The routines' secrets (a webhook's key), and the user's time zone their schedules run in. */
  routines?: { secrets?: NonNullable<BotSideOptions["routines"]>["secrets"]; userTimeZone?(): string; webhookBase?: string };
  /** Lane B's plugin host (#277): when given, the bots' voices, the webhook ingress and the plugin triggers run on it. */
  pluginHost?: BotPluginHost;
  /** Lane BT: the plugins' bot-scoped settings for the records (`bot.pluginSettings`), over the plugin host's own. */
  pluginSettings?: BotSideOptions["pluginSettings"];
  /** The one settings list, for `EditBot`. */
  settingsList?: BotSideOptions["settingsList"];
  /** The session panels' reads (`session.context`, `session.connectors`): a model's context window from the catalog, and
   *  the plugin MCP servers a session gets with their plugins' sign-ins (sessions/panel-reads.ts). */
  contextWindowOf?: SessionPanelDeps["contextWindowOf"];
  /** Opens a page a coding agent asked for, once the person said yes (`AgentManagerOptions.openPage`). */
  openAgentPage?: (session: string, url: string) => Promise<void>;
  connectorsOf?: SessionPanelDeps["connectorsOf"];
  signInConnector?: SessionPanelDeps["signInConnector"];
  /** The engine's titles of code sessions (§9.5 "Titles"): the titler and the light model of a session's model's family. */
  titles?: BotSideOptions["titles"];
  connectorTasks?: BotSideOptions["connectorTasks"];
  /** Background commands of a session on another environment (`tree/far-commands.ts`). */
  farCommands?: FarCommands;
  /** The light model that writes titles, for a coding session's suggested next messages; absent, there are none. */
  lightWriter?: LightWriter;
  /** The same on a session's own provider alone, for the labels of its work; absent, there are none. */
  labelWriter?: LightWriter;
  /** The person's session icons: the one store the settings sync reads too. */
  icons?: BotSideOptions["icons"];
  /** What the person says about their projects: the one store its own sync reads too, and the model that suggests what a new one hands over. */
  projects?: BotSideOptions["projects"];
  projectSuggest?: (words: string, model?: string) => Promise<string>;
  /** The plugin host that runs `pill.target` entries' handlers (#323's `user.send`). */
  pillTargets?: BotSideOptions["pillTargets"];
  /** Lane B's plugin triggers' arm and disarm, where the daemon gives no `pluginHost` (whose webhook ingress this
   *  leaves off): a routine file that names a plugin's trigger type is armed through that plugin. */
  pluginTriggers?: NonNullable<NonNullable<BotSideOptions["routines"]>["pluginTriggers"]>;
}

/** Lane B's plugin host, as the bot side's voices, webhooks and triggers use it (#277). */
export type BotPluginHost = NonNullable<NonNullable<BotSideOptions["routines"]>["ingress"]>["host"] & {
  /** The plugin triggers' arm and disarm (lane B's `triggers` point). */
  triggers?: NonNullable<NonNullable<BotSideOptions["routines"]>["pluginTriggers"]>;
};

export interface DaemonPartsInput {
  toolResult?: import("./usage/tool-calls").ToolResultCount;
  /** Whether an agent program on this computer is signed in with a plan, by its backend's id. */
  onPlan?(backend: string): boolean;
  meter?: import("./usage/answer-speed").SessionMeter;
  /** After the logs and pending deletions have been replayed, before agent reattachment. */
  sessionsRestored?(host: BotSide["host"]): void;
  /** The person's read rules (`livePersonReads`), shared with the rest of the daemon; left out, this one makes its own. */
  personReads?: () => PersonReadRules;
  /** The person's GitHub CLI, for the pull requests of coding sessions (`personGh`); left out, there are none. */
  github?: GhRunner;
  /** The previous app's coding sessions its archive finds, for `session.search`. */
  oldSessions?(query: string): Promise<OldSession[]>;
  /** The MOSS home. */
  mossHome: string;
  /** The user's home folder: `home/<this computer>/` in the tree. */
  userHome: string;
  clock: Clock;
  /** This device's links (local-only when there's no sidecar: no other device on them); null only when a test starts
   *  none (`links: false`): no computer node then, and the bot side runs as
   *  the only computer. */
  links: DeviceLinks | null;
  /** The MOSS server's lane handlers: the bot side's methods join them. */
  handlers: Record<string, MossHandler>;
  /** The computer node's options the daemon decides (its tree folder, Bash, the fence…); false for no node. */
  node?: false | Partial<Pick<ComputerNodeOptions, "treeRoot" | "executor" | "fence" | "reviewer" | "askUser" | "terminals" | "answers" | "mcp" | "treeAnswerDelay">>;
  /** The bot side; false for none. */
  bots?: false | DaemonBotsInput;
  /** The daemon's safety reviewer (`BashReviewer`, on the internal-jobs model): the computer node judges another
   *  computer's calls with it at "ask for risky actions", and fails closed without it (lane J's `nodeParts`). */
  reviewer?: SafetyReviewer;
  /** TEST SEAM: an approval broker for the node's cards (a paste of several lines) and its own record of a card a
   *  level raise hands over (`get`, the registry's `cardRecord`). The daemon's own broker is bound here once it
   *  exists (`lateBroker`, INT #353); without either, such a paste is refused with a reason, never dropped silently, and
   *  no card raises a level. The broker's cards go out through `coreEvent` too. */
  approvals?: Pick<ApprovalBroker, "request" | "get">;
  /** Whether any of the person's devices here can sign an answer to another computer's card (lane XC): this computer's
   *  apps' answer keys, or a paired phone's or desktop's. None, such a card is refused at once with a plain reason. */
  canSign?: () => boolean;
  /** The key a file's id is kept under (`FileStat.id`, tree 1.2), from this computer's secret store; undefined while
   *  the store is locked (ids are then left out, and no mount is served). */
  fileIdKey?: () => Promise<Uint8Array | undefined>;
  /** The MOSS server's `core.event` sender: the terminal panel's output (`terminal_output`) goes to the connection
   *  that opened each terminal. Without it, the app's `terminal.*` methods aren't served. */
  coreEvent?: (event: CoreEventInput, opts?: CoreEventOptions) => number;
  /** Another environment says that its settings changed (settings-list/whole.ts). */
  settingsChangedThere?: (computer: string) => void;
  /** Whether a window of MOSS Code is connected now (private chats, `deletion/private-chats.ts`). */
  codeWindowOpen?: () => boolean;
  /** Lane RT: the per-program answer keys, for a proof that names its program (`deviceProofVerifier`). */
  programKeys?: ProgramAnswerVerifier;
  /** Whether the person answers approvals on their phones too (Settings); read at each card. */
  phonesAnswer?: () => boolean;
  /** What a phone's app linked here now named in its hello (`features`); undefined while it isn't linked here. */
  phoneFeatures?: (device: string) => readonly string[] | undefined;
  /** Lane RT: feeds the broker's cards to the router (`surfaces/routing.ts`); its undo. */
  cardRouting?: (broker: Pick<ApprovalBroker, "watch" | "cards" | "answerableBy">) => () => void;
  /** Lane C's fenced process on this computer: the computer node's Bash runs through it (`fencedExecutor`, lane J),
   *  another computer's call there as a peer at the fence's floor. Left out, it is `fencedSpawner({ fence })` over
   *  these parts' one MossFence (lane XC: before, nothing was handed over and every peer's Bash was refused); `false`
   *  for none (Bash on the tree refused). Never unsandboxed: a spawner that can't fence here (no Seatbelt, no
   *  bubblewrap, a Windows fence not set up) refuses each call with the reason. A test's own `node.executor` wins. */
  spawner?: FencedSpawner | false;
  /** Test seam: the fenced process for another computer's command, given its own write root. Default:
   *  `fencedSpawner` over `peerFence(fence, root)`. */
  peerSpawner?: (root: string, folder?: PeerWriteFolder) => FencedSpawner;
  /** The engine's notice door (engine-notices/store.ts): what a peer's command left in a folder MOSS couldn't check is told
   *  to the person here, beside its log line. */
  notices?: Pick<EngineNoticeStore, "add" | "dismiss" | "list">;
  /** The daemon's update gate: the bot side's running turns keep an update waiting. */
  updateGate?: BotSideOptions["updateGate"];
  /** What holds the messages that wait for the internet (`local-model/offline.ts`). */
  offline?: BotSideOptions["offline"];
  /** A new bot's own beginning, and the plans its own routines spend (`bots/own-work.ts`). */
  ownWork?: BotSideOptions["ownWork"];
  /** Lane K's agents over the bot side's host; false for none. They need the node (the folder tree) and the bot side. */
  agents?: false | DaemonAgentsInput;
  /** The MOSS Browser on this computer (its tabs live in the app; the headless shell where no display is); false for none. */
  browser?: false | DaemonBrowserInput;
  /** Watching and driving this computer's screen from another of the person's devices (`screen.*`, `packages/core/src/screen`):
   *  served over the device links, so it needs them. The helper (`moss-screen`, beside the engine) starts only when a call
   *  needs it; `helper` swaps it (tests), false for no screen control at all. */
  screen?: false | { helper?: ScreenHelperChoice; idleMs?: number };
  /** Told when a live screen begins to be watched here, this computer's or another's, and when none is any more. */
  screenLive?(on: boolean): void;
  /** A device's watch of this environment's screen is over (screen/bot-screen.ts). */
  screenWatchEnded?(stream: string): void;
  /** Cloud computers (spec §9.2): the plugin registry's `computer` folders and its `computerProviders` handlers, run on
   *  the lease's holder only. Their cards (create, resize, delete, pair again) go through this daemon's own approval
   *  broker: nothing is created, resized or deleted without the person's answer. Without it no cloud computer runs. */
  cloud?: Pick<NonNullable<ComputerNodeOptions["cloud"]>, "plugins" | "host" | "makeMain"> & {
    /** The Linux downloads the VM's image needs (`imageDownloads`): a test's own; the pinned ones by default. */
    downloads?: () => { daemon: Download; browser: Download };
  };
  log?(line: string): void;
}

/** What the browser needs that the daemon decides. */
export interface DaemonBrowserInput {
  /** This computer's name, as the tabs name it. */
  computer?: string;
  /** The app's port while the app is connected (`appTabPort` over the MOSS server's connections). */
  app?: () => AppTabPort | undefined;
  // lane HS: start
  /** Whether a connection is the one that runs the pages (`pagesOwner`): only it reports and holds tabs. */
  pagesOwnerIs?: (conn: MossConn) => boolean;
  // lane HS: end
  /** Whether a window that doesn't run the pages has a view of this tab it may take input on, so it may give the tab back
   *  (`browser.hold` with `held: false`; the host door's `viewing`). Left out: only the pages' owner holds and releases. */
  windowMayGiveBack?: (conn: MossConn, tab: string) => boolean;
  /** The person's input from another device to the host that runs the pages (`host.tab.input`); false: no host here, and the
   *  input goes as DevTools input (`browser/remote-take.ts`). */
  hostInput?: (tab: string, events: TabInputEvent[]) => Promise<boolean>;
  /** The proxy setting (`browser.proxy`), read live, and its changes. The bots on the local network are the bot side's own. */
  proxy?: { now(): BrowserProxySetting; changed(fn: () => void): () => void };
  /** Told when either changed, for the settings list that shows them. */
  networkChanged?(): void;
  /** No app runs on this computer at all; by default, never (a desktop's tabs live in its app). */
  headless?: boolean;
  /** The browser's events (`tab_changed`, `tab_closed`), for the MOSS server's core events. */
  emit?: (event: BrowserEvent) => void;
  /** For tests: the headless shell's own options. */
  headlessOptions?: StartBrowserOptions["headlessOptions"];
  /** The Browser tool's setting, judged by the daemon for the built-in browser attach (OpenSky's
   *  `builtin` browser): undefined leaves the attach to the browser's own rules alone. */
  attachGate?: BrowserAttachGate;
  /** A tab here is the person's now, on `device` (none: at this environment itself), or nobody's; and one that closed (screen/bot-screen.ts). */
  tabHeld?(tab: string, held: false | { device?: string }): void;
  tabClosed?(tab: string): void;
  /** The live-picture bridge the attach drives its tabs through, as the Browser tool's calls did. */
  browserDrives?: BrowserPictureBridge;
  /** The newest frame there is of a tab that something here shows anyway: what a device that only watches it sees (`browser/tab-pictures.ts`). */
  latestFrame?: (tab: string) => SeenFrame | undefined;
  /** The sessions of other environments that run a tool here now (`browser/visitors.ts`): whose tabs theirs are, and where they are told. */
  visiting?: Pick<VisitingSessions, "get">;
  /** The person's added dangerous domains, read at each attach request. */
  dangerousAdded?: () => readonly string[];
  /** The attach sockets to connect to instead of the plugin data folders' (tests). */
  attachSocketPaths?: readonly string[];
}

export interface DaemonParts {
  node?: ComputerNode;
  /** The MOSS Browser, when it runs here. */
  browser?: DaemonBrowser;
  /** The screen control mounted here (`screen.*`), when it runs: its remote side (`screen.remote.*`) is what the viewer doors attach to. */
  screen?: MountedScreen;
  bots?: BotSide;
  /** Lane K's agents, when they run here. */
  agents?: DaemonAgents;
  /** The files the library keeps (sessions/kept-files/), and a session's `get_file`. */
  keptFiles?: KeptFiles;
  /** Whether an environment was one of the person's and isn't any more. */
  outOf?: OutOf;
  getFile?(session: { sessionId: string; bot?: string; copyOf?: string }): (elsewhere: () => boolean) => CoreToolDef;
  /** Where a session starts, here and on the person's other environments (agents/places.ts). */
  place?: AnyPlace;
  /** Which of the person's environments keeps a session, and what they do with it there. */
  there?: KeptThere;
  /** Sends to a session another environment runs. */
  toOthers?(): Parameters<typeof ownerTold>[0] extends { away: () => infer A } ? A : never;
  /** A session the person starts on another of their computers. */
  startThere?: StartThere;
  /** The person's coding projects (`projects/service.ts`). */
  projects?: Projects;
  /** The person's coding routines (`code-routines/service.ts`). */
  codeRoutines?: CodeRoutines;
  /** Moving a session to another of the person's environments (agents/moves.ts). */
  moves?: SessionMoves;
  /** Side chats, and going on from an answer in a new session (agents/beside.ts). */
  besides?: Besides;
  /** The copy here of a session another environment made beside one it keeps. */
  followed?: (made: unknown, computer: string) => string;
  /** The agent presets the bots' plugins contribute (`agents` point), for `agent.definitions`. */
  agentDefinitions?: () => AgentDefView[];
  /** Lane C's approval broker for the agents (#267). */
  broker?: MossApprovalBroker;
  /** The same with the cards of the sessions on the person's other environments: what this computer's apps are shown and answer. */
  cards?: CardsEverywhere;
  /** Who runs the bots (the lease's holder, or the main), as lane D reads it. */
  main?: MainComputer;
  /** Lane D's usage ledger, with the bot side: the plugin API's `usage.*` reads it. */
  usage?: UsageLedger;
  /** Closes the bot side, then the node: the reverse of their start. The links close after, with their owner. */
  close(): Promise<void>;
}

/** What the agents need that the daemon has. */
export interface DaemonAgentsInput {
  /** The daemon's own endpoint, where the bridge and `moss-core code-agent` say hello. */
  socketPath: string;
  /** The embedded runtime's spawn hook (`createEmbeddedSessionHost().spawn`). */
  spawn: SpawnClaudeCodeProcess;
  /** The user's default model, when a delegation or a client names none, and the effort written with it. */
  defaultModel(): string;
  defaultEffort?(): string | undefined;
  /** "Many agents" of a coding session (`agents/many-agents.ts`). */
  helperLimit?(): number;
  many?: { atOnce(): number; planPercent(model: string): Promise<number | undefined> };
  /** The model MOSS runs itself, for its coding agent (`MossCodeDeps.local`; the session's own messages come from the host). */
  local?: Omit<NonNullable<MossCodeDeps["local"]>, "earlier">;
  /** The default model refused for want of data retention (`MossCodeDeps.retention`). */
  retention?: MossCodeDeps["retention"];
  /** The free allowance of a provider reached with the person's account is used up (`MossCodeDeps.allowance`). */
  allowance?: MossCodeDeps["allowance"];
  /** The daemon's provider fill for a real model (lane A's `fillProvider`). */
  fillProvider?: (model: string, options: Options) => void | Promise<void>;
  /** The MOSS server's doors to the agents (`lateAgentDoors`), set once they're up. */
  doors?: LateAgentDoors;
  /** Tests: the backends in place of the registry's and the core's. */
  backends?: AgentsOptions["backends"];
  /** The plugins' turn hooks (the bots' `pluginHooks`), read at each call: an in-process delegation's tool calls go
   *  through them as a bot's do. */
  hooks?: HookSource;
  /** The bot's own shell write roots for a conversation at a level, its grants among them: a bot's agent in a root they
   *  cover runs its commands with no card; every other command of a bot's agent asks on a card. */
  botWriteRoots?: AgentsOptions["botWriteRoots"];
  /** Each agent or coding session's turn as it starts (what the conversation saw, as a bot's turn reports it). */
  turnStarted?: AgentsOptions["turnStarted"];
  deviceLine?: AgentsOptions["deviceLine"];
  pageContext?: AgentsOptions["pageContext"];
  tellPerson?: AgentsOptions["tellPerson"];
  sessionCalls?: AgentsOptions["sessionCalls"];
  sessionStart?: AgentsOptions["sessionStart"];
  proposals?: AgentsOptions["proposals"];
  settings?: AgentsOptions["settings"];
  /** The site of a page kept closed to an agent's web reading (the manager's `panel.closedSite`). */
  closedSite?: NonNullable<AgentsOptions["panel"]>["closedSite"];
  suggest?: AgentsOptions["suggest"];
  memoryFolder?: AgentsOptions["memoryFolder"];
  transcript?: AgentsOptions["transcript"];
  /** What the branches MOSS names start with (`agents/places.ts`). */
  branchPrefix?: () => string;
  /** How the plugins reach the agents (spec §9.3, agents/plugin-reach.ts): their tools on the bridge, their skills and
   *  agent definitions placed where a backend reads its own, and `Glossary` on the bridge. */
  plugins?: Pick<AgentsOptions, "pluginTools" | "pluginParts" | "glossary" | "judgeHere">;
  /** The tarball fetch for an adapter MOSS provides (agents/adapter): the pinned public fetch by default; a test build's
   *  own outside world through the same pinned fetch, as the plugins' npm downloads reach theirs. */
  adapterDownload?: AgentsOptions["adapterDownload"];
  /** A coding session's trusted project's own Read deny rules (`win-project-rules.ts`) and the root they are anchored at, for a session
   *  at `cwd`: held in its Windows shell beside the user's. */
  projectDenyRules?: (cwd: string) => { root: string; rules: readonly string[] };
}

export type DaemonAgents = ReturnType<typeof createAgents>;

/** The MOSS server's doors to lane K's agents, made before them (the server starts at once; the agents with the
 *  bot side, once the links are up): `codeAgent` (`moss-core code-agent`) and the bridge role's gate and handlers.
 *  Until `set`, and after it is cleared, a code-agent client is told to try again and a bridge hello is refused. */
export interface LateAgentDoors {
  readonly codeAgent: CodeAgentDoor;
  readonly bridge: { gate: BridgeGate; sessionInfo(sessionId: string): { bot?: string } | undefined };
  set(agents: DaemonAgents | undefined): void;
}

export function lateAgentDoors(handlers: Record<string, MossHandler>): LateAgentDoors {
  let agents: DaemonAgents | undefined;
  let mounted: string[] = [];
  let offRevoke: (() => void) | undefined;
  const revoked = new Listeners<{ sessionId: string; connection?: number }>();
  const notUp = () => new MossRpcError(ERR.RETRY, "MOSS's coding agent isn't running on this environment yet: try again in a moment", { code: "not_yet" });
  return {
    codeAgent: {
      open: async (conn, p) => {
        if (!agents) throw notUp();
        return agents.codeAgent.open(conn, p);
      },
      input: (connId, line) => {
        if (!agents) throw notUp();
        agents.codeAgent.input(connId, line);
      },
      close: (connId) => agents?.codeAgent.close(connId),
    },
    bridge: {
      gate: {
        accept: async (token, sessionId, pid) => (agents ? agents.moss.bridge.gate.accept(token, sessionId, pid) : { ok: false, reason: "no agents are running on this environment" }),
        release: (sessionId, connection) => agents?.moss.bridge.gate.release(sessionId, connection),
        onRevoke: (fn) => revoked.add(fn),
      },
      sessionInfo: (id) => agents?.moss.bridge.sessionInfo(id),
    },
    set(next) {
      for (const name of mounted) delete handlers[name];
      mounted = [];
      agents = next;
      // Cleared at the stop, the agents' revocations still reach the server while they close (their tokens are revoked
      // after the doors close): the old listener goes only when new agents take its place.
      if (!next) return;
      offRevoke?.();
      offRevoke = next.moss.bridge.gate.onRevoke?.((e) => revoked.emit(e));
      Object.assign(handlers, next.moss.handlers);
      mounted = Object.keys(next.moss.handlers);
    },
  };
}

/** A bot's tool call that would need the user's answer is refused until lane C's approval broker (C-M3) raises its
 *  card: no call ever runs unasked. */
export const refuseUntilApprovals: CanUseTool = async () => ({
  behavior: "deny",
  message: "This environment can't ask you about this call yet (approval cards aren't wired here), so it was refused.",
});

export async function startDaemonParts(input: DaemonPartsInput): Promise<DaemonParts> {
  const log = input.log ?? (() => {});
  // The read rules the person wrote (fence/person-reads.ts): one reader for this daemon (the one it hands in), read at each use.
  const personReads = input.personReads ?? livePersonReads({ mossHome: input.mossHome, userHome: input.userHome, ...(input.notices === undefined ? {} : { tell: (notice: { kind: string; text: string }) => { input.notices?.add(notice); } }) });
  // The programs plugins start under the Seatbelt fence (macOS) get the person's read denies too (registry/plugin-fence.ts);
  // a daemon started again in the same process (a test) sets its own, and a daemon with no rules clears it.
  setPluginFenceReadDenies(() => { try { return hostOs() === "macos" ? personReads()?.denyRead : undefined; } catch { return undefined; } });
  const links = input.links;
  const closers: Array<() => void | Promise<void>> = [];
  let bashSpawner: FencedSpawner | undefined;
  // The attached computer of each session, shared by the bots' drivers and the agents (a session started from another begins on its parent's).
  const attachments = new AttachmentBook();
  // The person's phones that serve their browser, as environments a session can attach to (browser-only), once the browser is up.
  let phoneBrowsers: () => readonly PhonePlace[] = () => [];
  /** What an agent's `Workspace` reaches: each part is here once what it stands on is up. */
  const workspace: WorkspaceHere = {};
  let sessionWatches: SessionWatches | undefined;
  let openPage: ((session: string, page: { url: string; tab?: string }) => Promise<TabView>) | undefined;
  let nodeNow: () => ComputerNode | undefined = () => undefined;
  const phones = (): readonly PhoneEnvironment[] => {
    if (!links) return [];
    const up = new Set(links.transport.links().filter((v) => v.up).map((v) => v.peer));
    return phonesHere({ devices: links.registry.list(), browsers: phoneBrowsers(), up: (d) => up.has(d), computer: (name) => nodeNow()?.registry.get(name) !== undefined });
  };
  // The way to the MOSS folder on a phone (`tree/phone-link.ts`).
  const phoneFolders = !links ? undefined : new PhoneLink({
    transport: links.transport,
    device: (name) => {
      const at = phones().find((p) => p.name === name);
      return at === undefined ? undefined : folderDevice(at.device, { family: (d) => links.registry.phoneFamily(d), get: (d) => links.registry.get(d) });
    },
    computers: () => (nodeNow()?.registry.list() ?? []).filter((c) => c.device !== links.key.id).map((c) => c.device),
    ...(input.phoneFeatures === undefined ? {} : { serves: (device: string) => { const f = input.phoneFeatures!(device); return f === undefined ? undefined : f.includes(PHONE_FILES_FEATURE); } }),
  });
  if (links && phoneFolders !== undefined) {
    const off = links.registry.watch((change) => { if (change.type === "revoked") phoneFolders.deviceGone(change.id); });
    closers.push(() => { off(); phoneFolders.close(); });
  }
  /** How every tool and message names an environment (`tree/environment-names.ts`). */
  const namesOf = (n: ComputerNode) => environmentNames({ directory: n.peers.directory(), names: () => n.registry.list().map((c) => c.name), phones });
  // What goes to a session another environment runs, once the bot side is made.
  let toOthers: LinkOutbox | undefined;
  closers.push(() => setPluginFenceReadDenies(undefined));
  const close = async () => {
    for (const c of closers.splice(0).reverse()) {
      try {
        await c();
      } catch (err) {
        log(`[parts] closing failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };
  try {
    // Windows (lane PW, the security reviewer's should-fix c on the fully automatic level): the write grants this engine's
    // commands left on the person's folders are taken back at its stop, last (closers run in reverse), whatever parts
    // run (the bots' shells need no computer node); the next start grants each again at its first command that needs it
    // (fence/win-fenced.ts `forgetWindowsRoots`).
    if (input.spawner !== false && hostOs() === "windows") {
      // And at its start, before its first grant: what an earlier engine process of this MOSS home left (a crash, a stop
      // out of time), from its own record; never another MOSS home's roots.
      expectStartDuties(); // no locked srt-win call before the start reap has answered (fence/win-fenced.ts)
      void forgetWindowsRootsAtStart(windowsDeps(input.mossHome, { ownerSid: currentUserSid(), programData: process.env.ProgramData ?? null }), input.mossHome, (line) => log(line));
      closers.push(async () => {
        // The pool accounts' standing stamps come off first (bounded: a stop never hangs on them; what is left is said and the next start lifts it), then the roots are forgotten.
        await stopStandingStamps(20_000);
        await forgetWindowsRoots("stop", { log: (line) => log(line) });
      });
    }
    /** Why a session may not read a file here, by this computer's read rules. */
    let replyRefusalOf: ((sessionId: string, realPath: string) => Promise<string | undefined>) | undefined;
    let moves: SessionMoves | undefined;
    let there: KeptThere | undefined;
    /** A bot's routines on the other environments that can be asked now. */
    const routinesThere = async (bot: string): Promise<{ id: string; name: string; computer: string; webhook: boolean }[]> => {
      const at = there, method = SESSIONS_METHODS.routineList;
      if (at === undefined) return [];
      return (await Promise.all(at.others().filter((c) => at.linked(c)).map(async (computer) => {
        const late = new Promise<undefined>((r) => { (setTimeout(() => r(undefined), 3_000) as { unref?(): void }).unref?.(); });
        const said = await Promise.race([at.carry(computer, method.name, { bot }, async () => undefined).then((r) => method.result.safeParse(r).data).catch(() => undefined), late]);
        return (said?.routines ?? []).filter((r) => r.bot === bot).map((r) => ({ id: r.id, name: r.name, computer, webhook: r.triggers.some((t) => t.type === "webhook") }));
      }))).flat();
    };
    let place: AnyPlace | undefined;
    /** The person's own call on another environment, for what is carried live from there. */
    const personThere = (transport: DeviceLinks["transport"], device: (computer: string) => string | undefined) => asPersonThere({ transport, device, there: () => (place === undefined ? undefined : there), timeoutMs: 60_000 });
    /** The person's message as another of their environments brings it (bots/rpc.ts). */
    let taken: ReturnType<typeof sentThere> | undefined;
    /** Tells the person's other environments that a list of this one's changed; nothing before the links are up. */
    let tellOthers: (event: ListChanged) => void = () => {};
    let records: SessionRecordSync | undefined;
    let putAway: PutAway | undefined;
    let phoneLists: SessionLists | undefined;
    let forgetListing: ((id: string) => void) | undefined;
    let besides: Besides | undefined;
    let followed: DaemonParts["followed"];
    let side: BotSide | undefined;
    /** A coding routine's own text. */
    let codeRoutineText: ((id: string) => string | undefined) | undefined;
    /** What a session's running turn was asked, for the safety reviewer here and on the environment a call goes to. */
    const askedOf = (session: string): string | undefined => askedIn(side?.host, session, (id) => side?.routines?.file(id)?.body ?? codeRoutineText?.(id));
    let usageLedger: UsageLedger | undefined;
    const nodeLinks = links ? computerNodeLinks(links) : undefined;
    const computer = nodeLinks?.self.name;
    // The lease's main computer, as lane D reads it; a lone computer (no links, or no lease here) is its own.
    let main: MainComputer | undefined;
    if (links?.main && computer !== undefined) {
      const m = new LeaseMainComputer({ lease: links.main.lease, self: computer, computerOf: (d) => links.main!.computerOf(d), otherComputers: () => links.main!.otherComputers(), waitingOnPeer: () => links.main!.coordinator.handOverUnconfirmed(), expected: () => links.main!.choice.expected() });
      closers.push(() => m.close());
      // Until the bot side exists (below) this computer can't run the bots, so a peer isn't handed them ("ready" says no).
      links.main.setCanRun(() => false);
      main = m;
    }
    // This computer's name, one for the node's broker, the bot side and the agents.
    const here = main?.self ?? computer ?? "this-computer";

    // The files the library keeps, on the main environment in the end (sessions/kept-files/).
    const linkedTo = (name: string): boolean => links != null && links.transport.links().some((l) => l.up && links.registry.get(l.peer)?.computer?.toLowerCase() === name.toLowerCase());
    const otherEnvironments = (): string[] => (links?.registry.list() ?? []).flatMap((d) => (d.revokedAt === undefined && d.runsCore && d.computer !== undefined && d.computer.toLowerCase() !== here.toLowerCase() ? [d.computer] : []));
    const outOf = (computer: string) => links != null && outOfDevices(links.registry, computer);
    const keptFiles = new KeptFiles({
      home: input.mossHome, self: () => here, now: () => (links ? links.clock.now() : Date.now()), preview: smallPreview, log: (line) => log(line),
      main: () => (main === undefined ? (otherEnvironments().length === 0 ? here : undefined) : main.main()), others: otherEnvironments, up: linkedTo, out: outOf,
      ask: links ? askLibrary({ transport: links.transport, registry: links.registry, self: () => here }) : () => Promise.reject(new ContractError("computer_offline", "This environment is linked with no other.")),
    });
    closers.push(() => keptFiles.close());
    if (links) {
      closers.push(answerLibrary({ transport: links.transport, registry: links.registry, files: keptFiles }));
      // What waits here goes on when the main environment can be reached, and when another becomes it.
      closers.push(links.transport.watch((v) => { if (v.up) keptFiles.handOn(); }));
      if (main !== undefined) closers.push(main.watch(() => keptFiles.handOn()));
      if (links.main) closers.push(links.main.choice.watch(() => keptFiles.handOn()));
    }
    /** `get_file` of a session: into its bot's scratch, or the folder beside MOSS's home where what comes to it lies. */
    const getFileOf = (sess: { sessionId: string; bot?: string; copyOf?: string }) => (elsewhere: () => boolean) => getFileTool({
      kept: () => keptFiles, out: outOf, session: sess.sessionId, given: (id) => { const h = side?.host; return [sess.sessionId, ...(sess.copyOf === undefined ? [] : [sess.copyOf])].some((s) => h?.get(s) !== undefined && givenTo(h.history(s), id)) || (h?.get(sess.sessionId) === undefined && (agents?.manager.wasGiven(sess.sessionId, id) ?? false)); },
      folder: sess.bot === undefined ? join(sentRootOf(input.mossHome, sess.sessionId), sess.sessionId) : join(botPaths(input.mossHome, sess.bot).scratch, "attachments"),
      said: (path) => (elsewhere() ? homeTreePath({ userHome: input.userHome, computer: here, dir: path }) ?? path : path),
    });

    let node: ComputerNode | undefined;
    const terminalTabs = new TerminalTabs();
    let agentTerminals: AgentTerminals | undefined;
    let sharedTerminals: SharedTerminals | undefined;
    /** The host those stand beside, for the replies whose commands the person runs. */
    let replies: Pick<DurableSessionHost, "answerText" | "get"> | undefined;
    // The one MossFence and the one approval broker on this computer: the node (its folder tree, its terminals' paste
    // card), the agents and the bot side all go through these, never a copy of their own.
    const fence = new MossFence({
      home: input.userHome, mossHome: input.mossHome,
      // Lane BT's instructions rule from the records the core holds (never a record re-read from the disk); with plugins
      // as the bots' source, none.
      instructionsOf: (bot) => side?.bots.records?.instructionsReach(bot) ?? [],
    });
    // A bot's workshop (the plugins it built: `provenance {by: "bot", bot}` in the registry's install records), followed
    // on each registry change, so its sessions' file tools and sandbox write inside them (`FenceContext.workshop`).
    if (input.bots) closers.push(fence.followWorkshop(input.bots.registry, input.bots.drops));
    let broker: MossApprovalBroker | undefined;
    let everywhere: CardsEverywhere | undefined;
    const lateApprovals = lateBroker(() => broker);
    const cloudCards = new CloudCardDesk(input.approvals ?? lateApprovals);
    const cloudPairer = input.cloud && links
      ? new CloudPairer({ pairing: links.pairing, door: () => node?.cloud?.door(), log: (line) => log(`[environments] ${line}`) })
      : undefined;
    if (cloudPairer) closers.push(cloudPairer.start());
    if (links && nodeLinks && input.node !== false) blocking("parts: the environment node made", () => {
      // ── The computer node's own parts (lane J, `computers/node-parts.ts`) ──
      // Its terminals' card for a paste of several lines (through the approval broker, once there is one; until then
      // such a paste is refused with a reason), the broker's own record of a card a level raise hands over
      // (`cardRecord: (id) => approvals?.get(id)`; no broker, no card raises), and its safety reviewer for another computer's calls at "ask for risky
      // actions" (the daemon's `BashReviewer`; it fails closed), and its Bash on lane C's fenced process when the daemon
      // hands over its spawner (`input.spawner`; none, no executor). The fence, MCP and askUser/answers are not here: the node options below carry what the daemon passes. A test's own node options win.
      // A stopped daemon's peer folders (fenced-executor.ts), gone before any peer call runs here.
      if (input.spawner !== false) sweepPeerFolders(fence.temp, input.mossHome);
      // A Windows holder's peer folders (lane PW, fence/peer-folder-windows-spawner.ts): the grants a crash left are taken
      // back before any peer call (each call waits for it), the rest at the engine's stop.
      const winPeer = input.spawner !== false && input.peerSpawner === undefined && hostOs() === "windows"
        ? windowsPeerFolders({ fence, userHome: input.userHome, mossHome: input.mossHome, log: (line) => log(line), computerName: (device) => node?.registry.byDevice(device)?.name,
          ...(input.notices === undefined ? {} : { notice: (x: { kind: string; text: string; where: { computer?: string; folder?: string; file?: string } }) => { input.notices?.add(x); } }) }) : undefined;
      if (winPeer !== undefined) { void winPeer.start(); closers.push(() => winPeer.stop()); }
      // Another computer's command here, and a command this computer's own Bash runs through the fence, hold the person's read
      // rules too (fence/person-fence.ts): their files are protected from whoever asks.
      const spawnFence = withPersonReads(fence, personReads, hostOs());
      const own = nodeParts({
        computer: () => node?.registry.self().name ?? nodeLinks.self.name,
        // The broker below, bound late: it needs the node's own registry for each computer's level.
        approvals: input.approvals ?? lateApprovals,
        ...(input.reviewer ? { reviewer: input.reviewer, readRules: () => personReads().held.map((r) => r.rule) } : {}),
        // `temp`: the one fence's temp folder, which the fence lets every runner write: TMPDIR for every Bash run here
        // except a bot's own, which gets its scratch folder instead (`fencedExecutor`, from `mossHome`).
        // Another computer's command runs on a view of the same fence whose one write root is the call's own temp folder
        // (fence/peer-floor.ts): never more than a bot here gets.
        ...(input.spawner === false ? {} : { bash: {
          spawner: bashSpawner = input.spawner ?? fencedSpawner({ fence: spawnFence, ...(input.notices === undefined ? {} : { onPutAway: (e) => input.notices!.add(putAwayNotice(e)), onHeldChange: (e) => input.notices!.add(heldChangeNotice(e)) }) }), home: input.userHome, mossHome: input.mossHome, temp: fence.temp,
          // A Linux holder runs a peer's call that was given its folder under the agent runtime's own sandbox, the one a
          // local bot's Bash gets (fence/peer-folder-linux.ts); a temp-only call, and every call elsewhere, under the fence.
          peerSpawner: input.peerSpawner ?? ((root: string, folder?: PeerWriteFolder) => {
            const peer = peerFence(spawnFence, root, { userHome: input.userHome, mossHome: input.mossHome, os: hostOs() }, folder);
            if (folder !== undefined && winPeer !== undefined) return winPeer.spawner(root, folder);
            return folder !== undefined && hostOs() === "linux" ? peerFolderSpawnerLinux({ fence: peer, root, folder }) : fencedSpawner({ fence: peer, ...(input.notices === undefined ? {} : { onPutAway: (e) => input.notices!.add(putAwayNotice(e)), onHeldChange: (e) => input.notices!.add(heldChangeNotice(e)) }) });
          }),
          // Step 3b: the folder a peer's command runs in, judged as a bot's grant here (its PATH read at each call).
          peerFloor: {
            userHome: input.userHome, mossHome: input.mossHome, os: hostOs(), pathFolders: () => hostShellHeldFolders(hostOs(), input.userHome),
            // A folder outside the ordinary ones is judged as a bot's RequestAccess judges it here: the never-list, the person's read rules, shares and large folders.
            outside: {
              pathClass: (paths) => pathsClassOnDisk(paths, { home: realOrSelf(input.userHome), os: hostOs(), mossHome: realOrSelf(input.mossHome), pathFolders: hostShellHeldFolders(hostOs(), input.userHome) }),
              personRule: (f) => { try { return personReadDeniedForGrant(f, personReads(), { userHome: input.userHome }); } catch { return "its read rules could not be checked"; } },
            },
          },
          // The calling computer's name for the holder's notice (the peer caller carries only its device).
          computerName: (device: string) => node?.registry.byDevice(device)?.name,
        } }),
        answers: { devices: nodeLinks.devices, mossHome: input.mossHome, clock: input.clock },
        ...(input.canSign ? { canSign: input.canSign } : {}),
        ...(input.fileIdKey ? { fileIdKey: input.fileIdKey } : {}),
        log: (line) => log(`[environments] ${line}`),
        ...(input.notices === undefined ? {} : { holderNotice: (text: string, about: HolderNoticeAbout) => {
          input.notices?.add({ kind: about.what === "unchecked" ? "peer-folder-unchecked" : "peer-folder-not-moved", text, where: { computer: about.computer, folder: about.folder, ...(about.file === undefined ? {} : { file: about.file }) } });
        } }),
      });
      const n = startComputerNode({
        ...nodeLinks,
        carry: (...of) => there?.carry(...of),
        fence,
        personReads,
        ...own,
        ...(phoneFolders === undefined ? {} : { phones: { list: phones, link: phoneFolders } }),
        ...(input.node ?? {}),
        asked: askedOf,
        // A test's own shell launcher keeps the paste card.
        terminals: { ...own.terminals, ...(input.node ? input.node.terminals ?? {} : {}) },
        // Cloud computers: every card is the daemon's own broker's, bound late like the node's other cards. A card that
        // ends with no answer (no broker yet, withdrawn, closed) is "unanswered", never a no: the same ask comes again.
        // The VM joins by the ordinary pairing, begun here for it (`cloud-join.ts`): its QR is the VM's join ticket.
        ...(input.cloud && cloudPairer ? {
          cloud: {
            plugins: input.cloud.plugins, host: input.cloud.host,
            ...(input.cloud.makeMain ? { makeMain: input.cloud.makeMain } : {}),
            confirm: (card: CloudCard) => cloudCards.answer(card),
            imageReady: () => void (input.cloud!.downloads ?? imageDownloads)(),
            dropTicket: (name: string) => cloudPairer.drop(name),
            abandonTickets: () => cloudPairer.cancelAll(),
            userData: async (o: { name: string; token: string }) => {
              const downloads = (input.cloud!.downloads ?? imageDownloads)();
              return cloudInit({ name: o.name, join: await cloudPairer.offer(o.name, o.token), ...downloads });
            },
          },
        } : {}),
        clock: input.clock,
        home: input.userHome,
        mossHome: input.mossHome,
        bots: () => side?.bots.botsRunHere() ?? [],
        botPlacement: (bot) => side?.bots.computerFor(bot),
        log: (line) => log(`[environments] ${line}`),
      });
      closers.push(() => n.close());
      // The terminal panel's methods for this computer's app (lane J's `appTerminals`): the node's terminals, the paste
      // card with them, the output to the connection that opened each one.
      if (input.coreEvent) {
        const panel = appTerminals({ terminals: n.terminals, tabs: terminalTabs, agent: () => agentTerminals, coreEvent: input.coreEvent, log: (line) => log(`[environments] ${line}`),
          shared: () => sharedTerminals, computerOf: (device) => links?.registry.get(device)?.computer,
          sessionFolder: (id) => {
            const v = replies?.get(id);
            return v?.root !== undefined && (v.kind === "coding" || v.kind === "agent") ? { computer: v.computer, cwd: v.root } : undefined;
          },
          // (Its folder, where that is on this environment's disk.)
          reply: {
            text: (id, seq) => replies?.answerText(id, seq),
            folder: (id) => { const root = replies?.get(id)?.root; try { return root !== undefined && n.tree.resolve(root).computer === n.registry.self().name ? root : undefined; } catch { return undefined; } },
          },
        });
        Object.assign(input.handlers, panel.handlers);
        closers.push(() => panel.close());
      }
      node = n;
      nodeNow = () => node;
      // Windows (should-fix c): this computer's level lowered, the write grants its commands were given are taken back
      // (every caller's next command draws and grants again what its level gives).
      if (input.spawner !== false && hostOs() === "windows") {
        const rank = (l: Level) => LEVELS.indexOf(l);
        let was = n.registry.self().level;
        closers.push(n.registry.watch(() => {
          const now = n.registry.self().level;
          if (rank(now) < rank(was)) void forgetWindowsRoots("lowered", { log: (line) => log(line) });
          was = now;
        }));
      }
      if (main) closers.push(followMain(n, main, links));
      // Lane J's computers methods for the app (`computer.*`, `hold.list`), over the node's registry.
      Object.assign(input.handlers, laneMethodHandlers(computerMethods({
        registry: n.registry, approvals: input.approvals ?? lateApprovals, fromThere: (raw, from) => n.peers.levelAsked(raw, from),
        ...(winPeer === undefined ? {} : { peerFolders: winPeer.roots }),
        ...(winPeer === undefined || !input.notices ? {} : { review: { notices: input.notices, approvals: input.approvals ?? lateApprovals } }),
      })));
      if (input.coreEvent) { const send = input.coreEvent; closers.push(computersEvents(n.registry, (e) => void send(e as CoreEventInput))); }
      broker = new MossApprovalBroker({
        clock: input.clock,
        // A computer the registry doesn't know is judged at read-only, failing closed as the agents' manager does.
        levels: (c) => n.registry.get(c)?.level ?? "read-only", fence: (c) => (c === here ? fence : undefined),
        localDevice: links.key.id, verify: deviceProofVerifier(links.registry, input.programKeys), deviceKind: (id) => links.registry.get(id)?.kind, ...(input.phonesAnswer === undefined ? {} : { phonesAnswer: input.phonesAnswer }), rules: fileRuleStore(input.mossHome), localComputer: here,
        // §9.1 at ask for risky actions: an edit of the user's ordinary files runs (the owner's ruling), and what is
        // left goes to the daemon's one safety reviewer (the node's), a card when it can't judge.
        // R1: the user's PATH is the login shell's, merged into the daemon's own at start (`login-shell-path.ts`).
        pathClass: (paths) => pathsClassOnDisk(paths, {
          home: realOrSelf(input.userHome), os: hostOs(), mossHome: realOrSelf(input.mossHome),
          // One source (the security reviewer's should-fix 3): the held folders a bot's shell holds.
          pathFolders: hostShellHeldFolders(hostOs(), input.userHome),
        }),
        // A file change in one of the person's PATH folders or tool homes: a card at every level (`heldFolderOfAny`). The
        // PATH as the bot sandbox reads it (`hostPathFolders`: the registry on Windows), the tool homes from the
        // registry on Windows (the engine's own environment until a read answers) and the environment elsewhere.
        heldFolder: (paths) => {
          const os = hostOs();
          // The fixed folders and the home's own PATH folders always, on macOS and Linux (`personHeldFolders`).
          const held = personHeldFolders(os, realOrSelf(input.userHome));
          return heldFolderOfAny(paths, { os, pathFolders: held.pathFolders.map((f) => realOrSelf(f)), toolHomes: held.toolHomes.map((f) => realOrSelf(f)) });
        },
        // A card of a bot's task waits as one of its agents' does: the bot goes on meanwhile.
        routineRun: (session) => { const v = side?.host.get(session); return codingRoutineRun(v) || (v !== undefined && isForkedTask(v)); },
        taskOf: (session) => { const v = side?.host.get(session); return v !== undefined && isForkedTask(v) ? v.title : undefined; },
        reviewer: requestReviewer(input.reviewer, (line) => log(`[approvals] ${line}`), () => personReads().held.map((r) => r.rule), (req) => (req.session === undefined ? undefined : askedOf(req.session))),
        log: (line) => log(`[approvals] ${line}`),
      });
      // With the cards of the person's coding sessions on their other environments beside its own, for this computer's apps.
      const shownCards = everywhere = new CardsEverywhere({ broker });
      closers.push(() => shownCards.close());
      // Its cards as core events (lane C's `approvalCoreEvents`), stamped with the shared clock, from before the bot
      // side starts, so a card raised while it starts is heard too.
      if (input.coreEvent) {
        const send = input.coreEvent;
        closers.push(approvalCoreEvents(shownCards, (e, o) => send(e, o), () => links.clock.now()), cardReachEvents(shownCards, (e, o) => send(e, o), () => links.clock.now()));
      }
      if (input.cardRouting) closers.push(input.cardRouting(shownCards));
      // The node's first pass over the cloud computer folders ran as the node started, before this broker was there, and
      // its cards were unanswered. Ask again now that the person can be asked (a folder written while the daemon was
      // off, a delete card a restart cut off). Later passes follow the registry and the lease on their own.
      if (n.cloud) void n.cloud.sync().catch((err: unknown) => log(`[environments] cloud computers: ${err instanceof Error ? err.message : String(err)}`));
    });
    // The loop turns between the node and the bot side, and again before the browser: each part's making is its own stretch.
    await nextTurn();

    let agents: DaemonAgents | undefined;
    if (input.bots) {
      const b = input.bots;
      const runner = main ?? soleComputer(here);
      // Lane K's agents over the bot side's host: they need the node's folder tree. The pause is the bot side's switch,
      // read through `side` once it exists (closed until then: no agent acts before the side is up).
      const a = input.agents;
      const pauseChanged = new Listeners<void>();
      const pause: AgentPauseGate = { mayAct: () => side?.gate.mayAct({ kind: "agent" }) ?? false, watch: (fn) => pauseChanged.add(fn) };
      let agentsFactory: BotSideOptions["agents"];
      if (a && node && links && broker) {
        const n = node;
        const approvals = broker;
        // The read rules the person wrote bind a bot's agents as they bind the bot (fence/person-reads.ts).
        const readRules = personReads;
        // Agents on the person's other computers (K-M3, agents/remote.ts) over this device's link: only paired computers
        // that run a core call, and every act carries this computer's lease fence, judged there (#237).
        const l = links;
        const agentFence = l.main ? leaseFence(fencingLease(l.main.lease)) : undefined;
        if (agentFence) closers.push(() => agentFence.close());
        const peers = {
          transport: l.transport,
          computer: (name: string) => {
            const c = n.registry.get(name);
            return c === undefined ? undefined : { device: c.device, online: c.state === "online" };
          },
          mayCall: (device: string) => {
            const dev = l.registry.get(device);
            return dev !== undefined && dev.revokedAt === undefined && dev.runsCore;
          },
          ...(agentFence ? { fence: agentFence } : {}),
        };
        agentsFactory = (d) => {
          // Windows (lane WS8, lane W8): MOSS's coding agent's Bash and PowerShell and the `moss` subagent's are MOSS's, under the fence's
          // Windows leg, on the agent's own sandbox and as its own caller, served by one fenced spawner; they run there once the fence is set
          // up (`moss-core sandbox setup`), a bot's child as its bot's (its caller carries the bot, whose Read rules bind it).
          const agentSpawner = process.platform === "win32" ? fencedSpawner({ fence, ...(input.notices === undefined ? {} : { onPutAway: (e) => input.notices!.add(putAwayNotice(e)), onHeldChange: (e) => input.notices!.add(heldChangeNotice(e)) }) }) : undefined;
          const windowsAgent = agentSpawner !== undefined ? (() => {
            const spawner = agentSpawner;
            return {
              sandboxReady: () => spawner.available,
              windowsShell: (s: { sessionId: string; root: string; sandbox: () => SandboxSettingsConfig; served: boolean; bot?: string; open?: boolean }) => agentShellTools({
                ...(s.open === true ? { open: true } : {}),
                // A bot-child agent's commands carry its bot, so "its bot was removed" ends them directly.
                spawner, caller: { kind: "session", sessionId: s.sessionId, sessionKind: "agent", ...(s.bot === undefined ? {} : { bot: s.bot }) } as Extract<Caller, { kind: "session" }>,
                cwd: () => s.root, sandbox: s.sandbox, userHome: input.userHome, temp: fence.temp, mossHome: input.mossHome,
                // A coding session (no bot) holds the person's Read deny rules in its shell, as the runtime's own sandbox does on macOS and
                // Linux (`win-read-rules.ts`); read at each command, told once. A bot's child is a bot's: its source comes with the bots'.
                ...(s.bot !== undefined ? {} : {
                  personReadRules: () => {
                    const user = personReadRulesFromRules(sdkDenyRules(input.mossHome), { cwd: s.root, home: input.userHome, sourceHome: sdkHomeFor(input.mossHome) });
                    // A trusted project's own deny rules hold as they do on macOS and Linux (`win-project-rules.ts`), their paths anchored at the project.
                    const project = a.projectDenyRules?.(s.root);
                    return project === undefined || project.rules.length === 0 ? user : mergePersonReadRules(user, personReadRulesFromRules(project.rules, { cwd: s.root, home: input.userHome, sourceHome: project.root }));
                  },
                  ...(input.notices === undefined ? {} : { onPersonReadRules: (n: { kind: string; text: string }) => { input.notices!.add({ kind: n.kind, text: n.text, where: { file: sdkSettingsPath(input.mossHome) } }); } }),
                }),
                // A background command: its end comes back as a note in the agent's session (it wakes it), and the
                // host's graph hears it start and end as it does the runtime's own tasks (the runtime never sees a
                // host tool's command, so it sends no task frames for it).
                level: () => d.levelOf(here),
                // A served session (the backend's one-off `served-…` query) has no session to wake and no end event: its
                // commands run in the foreground only (no wake: the tool says it can't be told when one ends).
                ...(s.served ? {} : {
                  wake: ({ task, text }: { task: string; text: string }) => d.host.deliver(s.sessionId, { from: "note", label: "Background command", task, text, by: { kind: "core" } }),
                  tasks: {
                    started: (id, label, source) => {
                      d.host.taskStarted(s.sessionId, id, {
                        kind: "command", engine: true, title: label, step: source.step, command: source.command,
                        stop: () => answerWindowsTask(s.sessionId, "TaskStop", { task_id: id }),
                      });
                      d.host.tasks.outputAt(s.sessionId, id, source.log);
                    },
                    ended: (id, failed, killed) => d.host.taskEnded(s.sessionId, id, failed, killed),
                  },
                }),
              }),
            };
          })() : undefined;
          // The door a coding session recorded as attached gets (agents/moss-code/routing.ts): the same one a bot's calls meet, for MOSS's own agent
          // and, with the exec tools, for the harnesses' group.
          const routingInput: Parameters<typeof agentRouting>[0] = {
                tree: {
                  directory: n.peers.directory(), resolve: (p: string, as: Caller) => n.tree.resolve(p, as), names: () => n.registry.list().map((c) => c.name),
                  tools: { run: (tool, input, rc) => n.tools.run(tool, input, rc), transferFiles: (i, c) => n.tools.transferFiles(i, c), checkFolder: (f, c) => n.tools.checkFolder(f, c), input: (session, callId, data, eof) => n.tools.input(session, callId, data, eof), files: (c) => n.tools.files(c) },
                  deviceOf: (name: string) => n.registry.get(name)?.device, nameOfDevice: (device: string) => n.registry.byDevice(device)?.name,
                  toTreePath: (computer: string, real: string) => n.tree.toTreePath(computer, real),
                  toDiskPath: (computer: string, real: string) => n.tree.toDiskPath(computer, real),
                  attachments, phones, ...(b.farCommands === undefined ? {} : { far: () => b.farCommands }),
                },
                home: input.mossHome, os: hostOs(), pluginFolders: () => b.registry.list().map((r) => r.folder),
                ...(b.otherTools === undefined ? {} : { otherTools: (kind: "agent" | "coding", bot?: string) => b.otherTools!(kind, bot) }),
                log: (line) => console.error(`[agents] ${line}`),
                replyFiles: (sess) => replyFilesDepsFor({ tree: n.tree, fence, mossHome: input.mossHome, userHome: input.userHome, self: here, personReads, out: outOf, records: () => d.host.history(sess.sessionId), kept: () => (d.host.get(sess.sessionId)?.private === true ? undefined : keptFiles) }, replyCallerOf(sess.sessionId, sess.kind, sess.bot), sess.bot),
                getFile: (sess, elsewhere) => getFileOf(sess)(elsewhere),
                recordReplyFiles: (id, files, caption) => d.host.recordReplyFiles(id, files, caption),
          };
          const routingFactory = agentRouting(routingInput);
          const countTool = sessionToolCount(id => d.host.get(id), () => usageLedger, input.toolResult);
          // ONE implementation of exec_command, write_stdin and apply_patch (exec-tools/): the harnesses' group calls it; a command here runs under the
          // same sandbox a MOSS Code session in that folder gets (`AgentManager.execSandboxOf`), on another computer through the door.
          const exec = mossExecToolsFor({
            mossHome: input.mossHome, userHome: input.userHome,
            sandboxOf: (sessionId) => agents?.manager.execSandboxOf(sessionId),
            rootsOf: (sessionId) => agents?.manager.execRootsOf(sessionId) ?? [],
            ...(agentSpawner === undefined ? {} : { windows: { spawner: agentSpawner, caller: (session: string) => ({ kind: "session", sessionId: session, sessionKind: "agent" }) as Extract<Caller, { kind: "session" }> } }),
            log: (line) => console.error(`[agents] ${line}`),
          });
          replies = d.host;
          const agentTabs = agentTerminals = new AgentTerminals({
            book: terminalTabs, inside: exec.local, changed: (id, tabs) => { d.host.setTerminals(id, tabs); sharedTerminals?.changed(id, tabs); }, confirmPaste: confirmPasteVia(approvals, () => here),
          });
          closers.push(agentTabs.onOutput((out) => sharedTerminals?.said(out)), () => agentTabs.closeAll());
          const made = createAgents({
            home: input.mossHome, computer: here, environments: namesOf(n), socketPath: a.socketPath, host: d.host, approvals, tree: n.tree, fence, clock: input.clock,
            // The person's read rules: their plain places go to a fenced agent's sandbox, and an agent that starts outside
            // MOSS's sandbox is said not to be held to them (its OK card and a notice; fence/person-reads.ts).
            readRules: personReads,
            ...(input.notices === undefined ? {} : { readRulesGap: (backend: string) => { input.notices?.add({ kind: `read-rule.agent-unheld.${backend.toLowerCase().replace(/[^a-z0-9._-]/g, "-").slice(0, 60)}`, text: `Your read rules don't hold for the ${backend} agent: it runs outside MOSS's sandbox, so it can read a file you ruled out. Only MOSS's own agents are held to them.` }); } }),
            registry: b.registry, levelOf: d.levelOf, codingStart: (computer) => n.peers.codingStart(computer), botLevelOf: (c) => n.peers.directory().get(c)?.botLevel, plans: () => side?.questions, pause, userHome: input.userHome, peers,
            // The harnesses' group (bridge/group.ts): the door for a session recorded as attached, and the one set of exec tools.
            group: { routing: routingFactory, exec },
            // The plugins' tool.before hooks see an agent's permission requests (best effort, the manager's header).
            ...(a.hooks ? { hooks: a.hooks } : {}),
            // A computer's level changing (the user lowers it, or it goes off) reaches every running agent's mode floor.
            watchLevels: (fn) => n.registry.watch(() => fn()),
            // The person's `computers.mode`, and the device a delegating bot is attached to now: a MOSS coding session made now
            // records the mode, and begins on that computer.
            ...(b.shellMode === undefined ? {} : { shellMode: b.shellMode }),
            ...(b.agentStartOptions === undefined ? {} : { startOptions: b.agentStartOptions }),
            ...(b.outputStyles === undefined ? {} : { outputStyles: b.outputStyles }),
            ...(b.contextWindowOf === undefined ? {} : { contextWindowOf: b.contextWindowOf }),
            ...(b.openAgentPage === undefined ? {} : { openPage: b.openAgentPage }),
            // The book keeps the device (a name only where no device was known).
            attachedElsewhere: (session: string) => {
              const at = attachments.get(session);
              if (at === undefined) return undefined;
              const name = phones?.().find((p) => p.device === at)?.name ?? (n.registry.byDevice(at) ?? n.registry.get(at))?.name;
              return name === n.registry.self().name ? undefined : name;
            },
            attachedOf: (session: string) => {
              const at = attachments.get(session);
              return at === undefined ? undefined : phones?.().find((p) => p.device === at)?.device ?? (n.registry.byDevice(at) ?? n.registry.get(at))?.device;
            },
            mossCode: {
              countTool, ...(input.meter === undefined ? {} : { meter: input.meter }), modelOf: (id) => d.host.get(id)?.model,
              execTool: b.execTool,
              // A coding session recorded as attached gets the door (agents/moss-code/routing.ts): the same one a bot's calls meet.
              routing: routingFactory,
              chatFiles: (sess) => {
                const checks = routingInput.replyFiles?.({ sessionId: sess.sessionId, kind: "coding" });
                return checks === undefined ? undefined : chatSendFile({ folder: sess.folder, checks, record: (files, caption) => d.host.recordReplyFiles(sess.sessionId, files, caption) });
              },
              baseOptions: (s) => embeddedSessionOptions({ home: input.mossHome, spawn: a.spawn, readRules }, s),
              readRules: () => readRules(),
              // Its AskUserQuestion is the blocking question, asked through the bots' question bridge (`session.answer` answers it).
              questions: (id, inner) => side?.questions.canUseTool(id, inner),
              ...(a.many ? { many: a.many } : {}),
              ...(a.helperLimit ? { helperLimit: a.helperLimit } : {}),
              defaultModel: a.defaultModel, ...(a.defaultEffort ? { defaultEffort: a.defaultEffort } : {}), ...(a.fillProvider ? { fillProvider: a.fillProvider } : {}),
              ...(a.retention ? { retention: a.retention } : {}),
              ...(a.allowance ? { allowance: a.allowance } : {}),
              ended: { catalog: activeCatalog, history: (id: string) => d.host.history(id) },
              ...(a.local ? { local: { ...a.local, earlier: (id: string) => earlierBlock(earlierMessages(d.host.history(id))), kept: (id: string) => keptConversation(d.host.history(id)) } } : {}),
              // Its background tasks that will wake a session (§9.5 "Waiting"): the host's graph.
              ...(process.platform !== "win32" && b.farCommands === undefined ? {} : {
                windowsTask: async (session: string, tool: string, input: unknown) => {
                  const id = (input as { task_id?: unknown } | null)?.task_id;
                  const far = tool === "TaskStop" && typeof id === "string" ? b.farCommands?.stopFor(session, id) : undefined;
                  return far ?? (process.platform === "win32" ? answerWindowsTask(session, tool, input) : null);
                },
              }),
              tasks: {
                started: (s, t, info) => d.host.taskStarted(s, t, info),
                ended: (s, t, failed, killed) => d.host.taskEnded(s, t, failed, killed),
                output: (s, t, file) => d.host.tasks.outputAt(s, t, file),
                used: (s, t, n) => d.host.tasks.used(s, t, n),
                compacted: (s, preTokens) => {
                  agents?.manager.compacted(s);
                  d.host.compacted(s, preTokens);
                },
                retrying: (s, retry) => d.host.retrying(s, retry),
                warned: (s, text) => d.host.warned(s, text),
                gone: (s) => d.host.tasksGone(s),
                takeCut: (s) => d.host.takeCut(s),
              },
              // Windows: the daemon's one fenced shell for the in-process agents (`windowsAgent`, above).
              ...(windowsAgent ?? {}), openHere: () => opensAt(d.levelOf(here)),
            },
            inProcess: {
              countTool,
              home: input.mossHome, spawn: a.spawn, readRules, defaultModel: a.defaultModel, ...(a.fillProvider ? { provider: a.fillProvider } : {}),
              // The plugins' tool hooks cover a delegation's calls as a bot's: a guard a bot holds covers the agents it starts.
              ...(a.hooks ? { hooks: a.hooks } : {}), computer: () => here,
              // Windows: its Bash and PowerShell are MOSS's, on the fence MOSS's coding agent runs under (the one spawner).
              ...(windowsAgent === undefined ? {} : { ...windowsAgent, windowsTask: answerWindowsTask }), openHere: () => opensAt(d.levelOf(here)),
            },
            ...(a.backends ? { backends: a.backends } : {}),
            ...(a.adapterDownload ? { adapterDownload: a.adapterDownload } : {}),
            ...(a.transcript ? { transcript: a.transcript } : {}),
            ...(a.botWriteRoots ? { botWriteRoots: a.botWriteRoots } : {}),
            ...(a.turnStarted ? { turnStarted: a.turnStarted } : {}),
            ...(a.deviceLine ? { deviceLine: a.deviceLine } : {}),
            ...(a.pageContext ? { pageContext: a.pageContext } : {}),
            ...(a.tellPerson ? { tellPerson: a.tellPerson } : {}), ...(b.contacts ? { contacts: b.contacts } : {}),
            ...(a.sessionCalls ? { sessionCalls: a.sessionCalls } : {}), sessionCopy: (id) => there?.copy(id),
            ...(a.sessionStart ? { sessionStart: a.sessionStart } : {}),
            ...(a.proposals ? { proposals: a.proposals } : {}),
            workspace: () => workspace,
            sessionWatches: () => sessionWatches,
            ...(a.settings ? { settings: a.settings } : {}),
            panel: { show: (id, what) => d.host.setShows(id, what), treePath: (real) => n.tree.toTreePath(here, real) ?? undefined, ...(a.closedSite ? { closedSite: a.closedSite } : {}) },
            terminals: {
              agent: agentTabs, treePath: (real) => n.tree.toTreePath(here, real) ?? undefined,
              tabs: terminalTabs,
              folder: async (path) => { try { const at = n.tree.resolve(path); return at.computer === here ? at.path : undefined; } catch { return undefined; } },
            },
            ...(a.suggest ? { suggest: a.suggest } : {}),
            getFile: (sess) => getFileOf(sess)(() => false),
            ...(a.memoryFolder ? { memoryFolder: a.memoryFolder } : {}),
            ...(a.plugins?.pluginTools ? { pluginTools: a.plugins.pluginTools } : {}),
            // A harness session's transfer from this computer's disk is judged as the same session's own Read of that path (the bots' `botPathsJudge`).
            ...(a.plugins?.judgeHere ? { judgeHere: a.plugins.judgeHere } : {}),
            ...(a.plugins?.pluginParts ? { pluginParts: a.plugins.pluginParts } : {}),
            ...(a.plugins?.glossary ? { glossary: a.plugins.glossary } : {}),
            log: (line) => log(`[agents] ${line}`),
          });
          agents = made;
          closers.push(watchTranscripts(input.mossHome, d.host));
          return { sessionHooks: () => made.manager.sessionHooks(), close: () => made.close() };
        };
      } else if (a) {
        log("[agents] not started: they need this environment's node (its links), and the bot side");
      }
      // What this computer delivers to sessions other computers run waits here until they answer (links/outbox.ts).
      const outbox = links ? deliveryOutbox(links, input.mossHome, runner.self, log) : undefined;
      toOthers = outbox;
      if (outbox) closers.push(() => outbox.close());
      // Reply files: one checks factory for the host (every session's pictures and `send_file` entries), the
      // driver's `send_file` tool and the reply-file door's re-check, all from this computer's tree and fence.
      const replyWiring: ReplyFilesWiring | undefined = node === undefined ? undefined : {
        tree: node.tree, fence, mossHome: input.mossHome, userHome: input.userHome, self: runner.self, personReads, out: outOf, kept: () => keptFiles,
      };
      function replyCallerOf(sessionId: string, kind: SessionMeta["kind"], bot: string | undefined) { return { kind: "session" as const, sessionId, sessionKind: kind, ...(bot === undefined ? {} : { bot }) }; }
      // Windows: whether the sandbox is set up is looked at off the event loop here; the bot side made next asks for it at once. Linux: bubblewrap is
      // asked meanwhile, and the bot side starts when it has answered (below).
      const looked = bashSpawner?.look?.().catch(() => undefined);
      if (hostOs() !== "linux") await looked;
      const s = blocking("parts: the bot side made", () => createBotSide({
        home: input.mossHome, computer: runner.self, clock: input.clock, registry: b.registry, main: runner,
        ...(node === undefined ? {} : { environments: namesOf(node) }),
        drivers: b.drivers({ side: () => side, node, main: runner, broker, fence, agents: () => agents, attachments, phones }),
        // Lane XC: the memory block speaks of the live folder only where this computer can have one (as the driver's
        // devices block, from the same reading).
        // The same reading as the manager's (the switch first; with it on, Linux's launcher pair).
        ...(node ? { canMount: ((support) => () => "scope" in support())(mountSupportHere(hostOs(), { log: (line) => console.error(`[mounts] ${line}`) })) } : {}),
        defaultModel: b.defaultModel,
        ...(b.shellMode ? { shellMode: b.shellMode } : {}),
        // Lane C's broker (#267): the bot side's one SessionGrants asks through it (the browser's person's partition).
        ...(broker ? { approvals: broker } : {}),
        ...(b.hasKeyFor ? { hasKeyFor: b.hasKeyFor } : {}),
        ...(b.modelOffer ? { modelOffer: b.modelOffer } : {}),
        ...(b.movedOn ? { movedOn: b.movedOn } : {}),
        ...(b.refreshModels ? { refreshModels: b.refreshModels } : {}),
        ...(b.bundledChoice ? { bundledChoice: b.bundledChoice } : {}),
        ...(b.workshop ? { workshop: b.workshop } : {}),
        ...(b.appScreenshot ? { appScreenshot: b.appScreenshot } : {}), ...(b.contacts ? { contacts: b.contacts } : {}),
        ...(b.pillTargets ? { pillTargets: b.pillTargets } : {}),
        ...(b.pluginSettings ? { pluginSettings: b.pluginSettings } : {}),
        ...(b.settingsList ? { settingsList: b.settingsList } : {}),
        userHome: input.userHome,
        homeReads: { fence, personReads, userHome: input.userHome },
        keptFiles: () => keptFiles,
        notices: () => sessionWatches,
        ...(input.codeWindowOpen === undefined ? {} : { codeWindowOpen: input.codeWindowOpen }),
        ...(replyWiring === undefined ? {} : {
          replyFiles: (meta: SessionMeta) => replyFilesDepsFor({ ...replyWiring, records: () => side?.host.history(meta.id) ?? [], ...(meta.private === true ? { kept: () => undefined } : {}) }, replyCallerOf(meta.id, meta.kind, meta.bot), meta.bot),
          replyRefusal: replyRefusalOf = async (sessionId: string, realPath: string) => {
            const meta = side?.host.get(sessionId);
            return replyRefusal(replyWiring, replyCallerOf(sessionId, meta?.kind ?? "bot", meta?.bot), meta?.bot, realPath);
          },
        }),
        ...(node ? { levelOf: (c: string) => node!.registry.get(c)?.level, botLevelOf: (c: string) => node!.peers.directory().get(c)?.botLevel, onSessionEnded: (id: string) => { void node!.terminals.closeSession(id); agentTerminals?.closeSession(id); } } : {}),
        // Lane M's gate (lane D's #246): the bot side's turns are its `bot-turns` source, and none starts while it's closed.
        ...(input.updateGate ? { updateGate: input.updateGate } : {}),
        ...(input.offline ? { offline: input.offline } : {}),
        ...(input.ownWork ? { ownWork: input.ownWork } : {}),
        ...(agentsFactory ? { agents: agentsFactory } : {}),
        // Lane D's bot-side options: the relay to the computer running a bot, routines, voices, compaction, assets.
        ...botSideOptions({ b, links, node, computer: runner.self, ...(outbox ? { outbox } : {}), routinesThere }),
        warn: (line) => log(`[bots] ${line}`),
        log: (line) => log(`[bots] ${line}`),
      }));
      side = s;
      closers.push(() => s.close());
      closers.push(markUnread(s.host));
      const power = links?.main?.power ?? osPowerKeeper({ log });
      closers.push(keepAwakeForSessions(s.host, power));
      const awake = workspace.awake = awakeWhileWorking(s.host, power);
      closers.push(() => awake.close());
      // A card's headline that names a bot names it as the user sees it (the user layer's name over its plugin's).
      if (broker) closers.push(broker.setPrivateSessions((id) => s.host.get(id)?.private === true), broker.setNotHis((id) => beganByOther(s.host, id)));
      if (broker) closers.push(broker.setUnasked((id) => s.unasked(id)));
      if (broker) closers.push(broker.setBotNames((id) => (s.bots.has(id) ? s.bots.effective(id).name : undefined)));
      if (b.sideUp !== undefined) closers.push(b.sideUp(s));
      closers.push(s.gate.watch(() => pauseChanged.emit()));
      await nextTurn();
      blocking("parts: the bot side wired", () => {
        // The server's doors open once the agents are up, and close before the bot side (and the agents with it) stop.
        if (agents && a && a.doors) {
          const doors = a.doors;
          doors.set(agents);
          closers.push(() => doors.set(undefined));
        }
        // The bots' own changes as core events (`bot_changed`, `bot_removed`, `bots_paused`: protocol sessions.ts), so a plugin's
        // `bots.watch` and the app hear a model pick or a pause as it happens, not only on the next read.
        if (input.coreEvent) {
          const send = input.coreEvent;
          closers.push(s.bots.onEvent((e) => {
            // `bot_removed` as the protocol has it: the engine's own reason (switched off, or let go of) stays here.
            if (e.type === "bot_removed") send({ type: e.type, ts: e.ts, id: e.id });
            else if (e.type === "bot_changed" || e.type === "bots_paused") send(e);
            // A session's view as it changes (§9.5: who started it, what it waits on, its subagents, its title), heard by
            // each reader of its kind (`sendCoreEvent`'s gate).
            else if (e.type === "session_changed" || e.type === "session_removed") send(e);
            // Lane BT: bots as engine data (protocol bots.ts), with records as the source.
            else if (e.type === "bot_record_changed" || e.type === "bot_record_removed" || e.type === "bot_summary_changed" || e.type === "bot_order_changed" || e.type === "bots_moved") send(e);
          }));
          // A routine made, changed, paused or gone (`routines_changed`: its bot only): an open Routines page reads them again.
          if (s.routines !== undefined) closers.push(s.routines.watch((c) => send({ type: "routines_changed", ts: Date.now(), ...(c.bot === undefined ? {} : { bot: c.bot }) })));
          // A message from one session (or the person) to another (§9.5 `session_link`, no words): sent as the person hears
          // it, each connection gated by both ends' kinds (`sendCoreEvent`).
          closers.push(s.host.graph.watchLinks({ kind: "user" }, (l) => send(l)));
        }
        // The bots' routines live on the main environment: those here go to it when this isn't it (routines/hand-over.ts).
        if (links && s.routines) {
          const engine = s.routines, mainNow = (): string | undefined => (main === undefined ? (otherEnvironments().length === 0 ? here : undefined) : main.main());
          closers.push(answerRoutines({ transport: links.transport, registry: links.registry, engine, isMain: () => keptFiles.isMain() }));
          const hand = new RoutineHandOver({
            engine, clock: links.clock, self: () => here, main: mainNow, knows: knowsRoutines({ transport: links.transport, registry: links.registry }), out: outOf,
            ask: askRoutines({ transport: links.transport, registry: links.registry, self: () => here }), log,
          });
          closers.push(() => hand.close(), links.transport.watch((v) => { if (v.up) hand.soon(); }));
          if (main !== undefined) closers.push(main.watch(() => hand.soon()));
          if (links.main) closers.push(links.main.choice.watch(() => hand.soon()));
        }
        // Lane D's bot-side options, the receiving half: other computers' messages to the bots this computer runs.
        if (links) {
          // Only a session this computer runs takes another computer's message, judged with this computer's own views: the
          // sending session runs on the sending computer (its copy here says so), and the reach rule lets it reach this one
          // (#313's review; lead L10). Its stop the same way, never a bot's main conversation.
          closers.push(mountSessionDoors({
            transport: links.transport, registry: links.registry, host: s.host, bots: s.bots, computer: () => runner.self,
            ...(s.routines ? { routines: s.routines } : {}), ...(outbox ? { outbox } : {}),
            // The agents this computer runs for another computer's bot: its own record of each vouches for it to that computer.
            ...(agents ? { peerAgents: peerAgentsOf(agents.manager) } : {}),
            ...(links.main ? { isStale: (epoch: number, scope?: string) => links.main!.lease.isStale(epoch, scope) } : {}),
          }));
          const peerMethods = peerSessionMethods({
            home: input.mossHome,
            bots: s.bots, host: s.host, clock: input.clock, devices: links.registry,
            ...(input.updateGate ? { updateGate: input.updateGate } : {}),
          });
          Object.assign(input.handlers, laneMethodHandlers(peerMethods));
          taken = sentThere(peerMethods);
          // The person's message to a bot's conversation this computer runs, from the computer they sent it on.
          closers.push(mountPeerUserMessageDoor(links.transport, links.registry, peerMethods));
        }
        if (links?.main) {
          const handle = links.main;
          handle.setHandBack((o) => s.bots.handBack(o));
          closers.push(() => handle.setHandBack(undefined));
          // "Ready": the bot side exists here and can start the bots (a peer asks before it lets them go to this computer).
          handle.setCanRun(() => true);
          closers.push(() => handle.setCanRun(undefined));
          // The person's choice is kept but waits for that computer's bot side: told as an engine notice (its name in `where`), cleared when the bots move.
          // One an engine left when it ended goes first: while it still holds, it is said again.
          const dropWaiting = (): void => { for (const n of input.notices?.list().notices ?? []) if (n.kind === "bots-stay") input.notices?.dismiss(n.id); };
          dropWaiting();
          handle.setWaitingNotice({
            raise: (computer) => { input.notices?.add({ kind: "bots-stay", text: "The environment you chose can't run your bots yet, so they stay where they are. They move when it can.", where: { computer } }); },
            clear: dropWaiting,
          });
          closers.push(() => handle.setWaitingNotice(undefined));
        }
        if (links) {
          const lease = links.main?.lease, l = links;
          let tombstoneWarned = false;
          const away = putAway = new PutAway({
            home: input.mossHome, out: (computer) => outOfDevices(l.registry, computer), remove: (ids) => s.letGoOfCopies(ids), log: (line) => log(line),
            up: () => l.transport.links().flatMap((x) => { const c = x.up ? l.registry.get(x.peer)?.computer : undefined; return c === undefined ? [] : [c]; }),
            tell: async (computer, list) => { await place?.ask(computer, "session.told", { sessions: [], putAway: list }); },
          });
          closers.push(() => away.close());
          const sync = records = new SessionRecordSync({
            self: links.key.id,
            computer: () => runner.self,
            transport: links.transport,
            registry: links.registry,
            host: hostForSync(s.host),
            ...(lease ? { holder: () => lease.state().holder, isStale: (epoch: number, scope?: string) => lease.isStale(epoch, scope), scope: () => lease.scopeId() } : {}),
            // The deletion lane: a session or a bot the person deleted here never comes back from another computer.
            deleted: (id: string, bot?: string, oldestTs?: number) => {
              const problem = tombstoneProblem(input.mossHome);
              if (problem !== undefined && !tombstoneWarned) {
                tombstoneWarned = true;
                log(`[sessions sync] ${problem}`);
              }
              return away.has(id) || refusedSessionRecords(input.mossHome, id, bot, oldestTs);
            },
            log: (line) => log(`[sessions sync] ${line}`),
          });
          closers.push(() => sync.close());
          const live = new LiveTurnSync({ computer: () => runner.self, transport: links.transport, registry: links.registry, host: s.host, ...(lease ? { holder: () => lease.state().holder } : {}) });
          closers.push(() => live.close());
        }
      });
      // The start leaves no check running behind it; a bubblewrap that hangs (its limit is 10 s) isn't waited out: a command waits for the answer itself.
      if (hostOs() === "linux") await Promise.race([looked, Bun.sleep(2_000)]);
      await during("parts: the bot side started", () => s.start(() => input.sessionsRestored?.(s.host)));
      await nextTurn();
      blocking("parts: the bot side's methods and usage", () => {
        const isUp = (computer: string): boolean => links != null && links.transport.links().some((l) => l.up && links!.registry.get(l.peer)?.computer?.toLowerCase() === computer.toLowerCase());
        /** The person's other environments, by name. */
        const otherComputers = () => (links?.registry.list() ?? []).flatMap((d) => (d.revokedAt === undefined && d.runsCore && d.id !== links?.key.id && d.computer !== undefined && d.computer.toLowerCase() !== runner.self.toLowerCase() ? [d.computer] : []));
        const elsewhere = there = new KeptThere({
          botOn: (bot) => s.bots.computerFor(bot),
          host: s.host, log, others: otherComputers, up: isUp, out: (computer) => links != null && outOfDevices(links.registry, computer), seenAt: (computer) => links?.registry.list().find((d) => d.computer?.toLowerCase() === computer.toLowerCase())?.lastSeenAt, send: (computer, id, input, message, person) => s.bots.sendUserToSession(computer, id, input, message, person), settled: async (id) => moves?.settled(id), opened: (id) => moves?.opened(id),
          fetch: async (computer, id) => { const device = links === null || links === undefined ? undefined : deviceOfComputer(links.registry, computer); if (device !== undefined) await records?.fetch(device, id); },
          ask: async (computer, call, params) => {
            if (place === undefined) throw new ContractError("refused", "MOSS is still starting. Try again in a moment.");
            return place.ask(computer, call, params);
          },
        });
        const own = { ...ownFolder(input), self: () => runner.self, pathOf: (name: string) => homeTreePath({ userHome: input.userHome, computer: runner.self, dir: join(ownFolder(input).dir, name) }) };
        const library = new Library({
          own, others: otherComputers,
          home: input.mossHome, self: () => runner.self, host: { list: () => s.host.list(), unsure: (id) => s.host.unsure(id), movedOf: (id) => s.host.movedOf(id), runsElsewhere: (id) => s.host.runsElsewhere(id) }, up: isUp, ask: (computer, q) => elsewhere.made(computer, q), log: (line) => log(line),
          kept: { list: () => keptFiles.list() }, botName: (id) => (s.bots.has(id) ? plainText(s.bots.effective(id).name) : undefined),
        });
        closers.push(() => library.close(), keptFiles.watch(() => library.keptChanged()));
        // Once, when this is the main environment: what the person sent to a bot that the library never took.
        if (replyWiring !== undefined) {
          let looked = false;
          const look = (): void => {
            if (looked || !keptFiles.isMain()) return;
            looked = true;
            const sessions = s.host.list({ kind: "bot" }).map((v) => ({
              id: v.id, ...(v.bot === undefined ? {} : { bot: v.bot }), log: sessionLogPath(input.mossHome, v.bot, v.id),
              refused: (real: string) => replyRefusal(replyWiring, replyCallerOf(v.id, v.kind, v.bot), v.bot, real), local: (path: string) => treeToLocal({ computer: here, userHome: input.userHome, mossHome: input.mossHome }, path),
            }));
            void bringUnmade({ kept: keptFiles, sessions, now: Date.now }).then((n) => { if (n > 0) log(`library files: ${n} the person had sent to a bot came in`); }, (err: unknown) => log(`library files: what was sent before wasn't looked through: ${err instanceof Error ? err.message : String(err)}`));
          };
          look();
          if (main !== undefined) closers.push(main.watch(look));
        }
        const filesOf = (): NamedFilesDeps => namedFilesDeps({
          history: (id) => s.host.history(id), mossHome: input.mossHome, userHome: input.userHome, computer: runner.self, own: own.dir, kept: () => keptFiles, out: (computer) => elsewhere.out(computer), ...(replyRefusalOf === undefined ? {} : { refusal: replyRefusalOf }),
        }, s.host, (computer, q) => elsewhere.askFile(computer, q), true);
        Object.assign(input.handlers, laneMethodHandlers(libraryMethods({
          library, files: filesOf, own, kept: keptFiles, localDevice: links?.key.id ?? "local",
          resultAt: (id, seq) => s.host.get(id)?.kind === "coding" ? s.host.history(id, { afterSeq: seq - 1, limit: 1 })[0] : undefined,
        })));
        // What the runtime keeps of an agent that ran on another environment, once its session is deleted here (deletion/placed.ts).
        const placed: PlacedDeps = {
          self: () => runner.self, up: isUp,
          forget: async (o) => { if (o.kept === true) { await elsewhere.delete(o.computer, o.id); return true; } if (agents?.peers === undefined) throw new ContractError("computer_offline", "no link yet"); return agents.peers.forgetThere(o); },
        };
        let placedAgain: ReturnType<typeof setTimeout> | undefined;
        const settlePlaced = (computer?: string): void => {
          void settleThere(input.mossHome, placed, computer, (line) => log(line)).then((owed) => {
            // One that is there and couldn't do it now is asked again; one that is off, when its link is back.
            if (placedAgain !== undefined) clearTimeout(placedAgain);
            placedAgain = owed.some(isUp) ? setTimeout(() => settlePlaced(), 60_000) : undefined;
            (placedAgain as { unref?: () => void } | undefined)?.unref?.();
          });
        };
        settlePlaced();
        closers.push(() => { if (placedAgain !== undefined) clearTimeout(placedAgain); });
        if (links) closers.push(links.transport.watch((v) => { const c = v.up ? links!.registry.get(v.peer)?.computer : undefined; if (c !== undefined) settlePlaced(c); }));
        forgetListing = (id) => { library.forget(id); s.bots.sessionRemoved(id); };
        const made = s.methods({ localDevice: links?.key.id ?? "local", there: elsewhere, ...(taken === undefined ? {} : { sentThere: taken }),
          deletion: {
            phoneDeleted: (ids) => phoneLists?.withdraw(ids),
            phoneDeleteThere: async (computer, id, by) => {
              const call = SESSIONS_METHODS.sessionDelete;
              const result = await elsewhere.act(computer, { method: call.name, params: { id, confirm: true }, by, phone: true });
              if (!call.result.parse(result).applied) throw new ContractError("refused", "The other environment did not confirm deletion.");
            },
            there: { up: isUp, out: (computer) => elsewhere.out(computer), delete: (computer, id) => elsewhere.delete(computer, id) },
            gone: (ids) => { for (const id of ids) library.forget(id); }, placed, ...(putAway === undefined ? {} : { putAway: (ids: readonly string[], computer: string) => putAway!.put(ids, computer) }),
          },
          ...(links ? { phoneMay: (device: string) => mayStartSessions(links.registry.get(device)) } : {}), ...(b.composerModels === undefined ? {} : { composer: { models: b.composerModels, commands: () => commandViews(b.registry).map((c) => ({ name: c.name, description: c.description })) } }) });
        Object.assign(input.handlers, laneMethodHandlers(made));
        // The session panels' reads: a coding session's or an agent's changes (its folder on this computer, through the
        // tree), its outputs, its context use and its connectors (sessions/panel-reads.ts).
        const treeOf = node?.tree;
        const localFolder: SessionWorkDeps["localFolder"] = (root) => {
          if (treeOf === undefined) return { reason: "This environment has no folder tree, so the session's folder can't be read." };
          let at: { computer: string; path: string };
          try { at = treeOf.resolve(root); } catch (err) { return { reason: `The session's folder can't be read here (${err instanceof Error ? err.message : String(err)}).` }; }
          if (at.computer !== runner.self) return { reason: `The session's folder is on ${at.computer}, so its changes are shown there.` };
          return { path: at.path };
        };
        // What each coding session's row and overview say of its work (sessions/work/): its branch, its counts, its pull
        // requests, read by the computer that runs it and told to the person's others.
        const registry = node?.registry;
        const wired = wireSessionWork({
          host: s.host, self: () => runner.self, localFolder, seen: new SeenChanges(input.mossHome), log: (line) => log(`[sessions] ${line}`),
          act: (computer, method, params, phone) => elsewhere.act(computer, { method, params, ...(phone ? { phone: true as const } : {}) }),
          ...(input.github === undefined ? {} : { github: input.github }),
          more: {
            home: input.mossHome,
            awaiting: (id) => s.bots.awaitingConversation(id),
            points: () => agents?.manager.points,
            ...(treeOf && replyWiring ? { access: {
              tree: treeOf, self: runner.self,
              refused: (v, path) => replyRefusal(replyWiring, replyCallerOf(v.id, v.kind, v.bot), v.bot, path),
            } } : {}),
            grantsOf: (pluginId) => grantsInForce(b.registry.get(pluginId)),
            openPage: async (session, page, device) => {
              if (browser === undefined) throw new ContractError("refused", `${runner.self} has no browser now.`);
              return browser.service.openForPerson(session, page, device);
            },
          },
          ...(links && registry ? { link: {
            transport: links.transport, registry: links.registry, level: () => registry.self().level,
            checkRoot: async (root) => { if (agents === undefined) throw new ContractError("refused", "No agent runs here now."); await agents.manager.checkPeerRoot(root); },
            ...(links.main ? { isStale: (epoch: number, scope?: string) => links.main!.lease.isStale(epoch, scope) } : {}),
          } } : {}),
        });
        const panelDeps: SessionPanelDeps & SessionWorkDeps = {
          localDevice: links?.key.id ?? "local",
          keptAway: {
            is: (v) => elsewhere.acts(v.id) !== undefined, outputs: (v) => library.outputsOf(v),
            open: (id, output, action) => openNamed(filesOf(), id, { output }, action),
          },
          ...wired.deps,
          home: input.mossHome,
          view: (id) => s.host.get(id),
          history: (id, o) => s.host.history(id, o),
          length: (id) => s.host.length(id),
          ...(b.lightWriter === undefined ? {} : { nextMessages: new NextMessages({
            enabled: () => s.host.inputQuestions,
            remember: (id, hint) => s.host.rememberInput(id, hint),
            view: (id) => s.host.get(id), history: (id, o) => s.host.history(id, o), length: (id) => s.host.length(id), now: () => input.clock.now(), light: b.lightWriter, warn: (line) => log(`[sessions] ${line}`),
            modelOf: (v) => (v.backend === undefined || listedBackendOf(v.backend) === MOSS_BACKEND ? v.model : undefined),
          }) }),
          ...(b.labelWriter === undefined ? {} : { labels: new WorkLabels({
            home: input.mossHome, view: (id) => s.host.get(id), history: (id, o) => s.host.history(id, o), length: (id) => s.host.length(id), now: () => input.clock.now(), light: b.labelWriter, warn: (line) => log(`[sessions] ${line}`),
            tasks: async (id) => (await wired.service.handlers[SESSIONS_METHODS.sessionTasks.name]!({ id }, { caller: { kind: "user", client: "app" } } as MethodContext) as { tasks: SessionTask[] }).tasks,
            modelOf: (v) => (v.backend === undefined || listedBackendOf(v.backend) === MOSS_BACKEND ? { model: v.model } : undefined),
          }) }),
          ...(b.contextWindowOf === undefined ? {} : { contextWindowOf: b.contextWindowOf }),
          agentWindowOf: (id) => agents?.manager.windowOf(id),
          compactPlaceOf: (id) => agents?.manager.compactPlace(id), compactingOf: (id) => s.host.compactingOf(id),
          ...(b.connectorsOf === undefined ? {} : { connectorsOf: b.connectorsOf }),
          ...(b.signInConnector === undefined ? {} : { signInConnector: b.signInConnector }),
        };
        const panels = sessionPanelMethods(panelDeps, wired.service);
        Object.assign(input.handlers, laneMethodHandlers(panels));
        // The person's press in the browser panel, of a session wherever it runs (`session.openPage`): here, or asked of that computer.
        openPage = async (session, page) => (await wired.service.handlers[SESSIONS_METHODS.sessionOpenPage.name]!({ id: session, ...page }, { caller: { kind: "user", client: "app" } } as MethodContext) as { tab: TabView }).tab;
        closers.push(() => wired.close());
        const watches = new PullWatches({ host: s.host, feed: wired.feed, log: (line) => log(`[sessions] ${line}`) });
        closers.push(() => watches.close());
        workspace.files = { programs: () => programsHere(), show: (path, itself) => osOpen(path, !itself), openIn: (program, folder) => openWith(program, folder) };
        workspace.pulls = {
          of: async (id) => { await wired.feed.look(id); return s.host.get(id)?.prs ?? []; },
          watched: (id) => watches.of(id), watch: (id, pr) => watches.watch(id, pr), unwatch: (id, url) => watches.unwatch(id, url),
        };
        workspace.worktrees = new SessionWorktrees({
          list: () => s.host.list(), self: () => runner.self, localFolder, madeByMoss, mergedHeads: (v, repo) => wired.feed.mergedHeads(v, repo),
          drop: async (w) => { if (place === undefined) throw new ContractError("refused", "worktrees can't be removed here."); await place.ask(runner.self, "worktree.drop", { ...w }); },
        });
        wired.start();
        const heard = sessionWatches = new SessionWatches({
          host: s.host, clock: input.clock, log: (line) => log(`[sessions] ${line}`),
          off: (v) => {
            const at = v.kind === "bot" && v.bot !== undefined ? s.bots.computerFor(v.bot) ?? v.computer : v.computer;
            return at.toLowerCase() === runner.self.toLowerCase() || linkedTo(at) ? undefined : at;
          },
        });
        closers.push(() => heard.close());
        const search = sessionSearch({ home: input.mossHome, list: () => s.host.list(), log: (line) => log(`[sessions] ${line}`), ...(input.oldSessions === undefined ? {} : { old: (q) => input.oldSessions!(q) }) });
        Object.assign(input.handlers, laneMethodHandlers(search.handlers));
        closers.push(() => search.close());
        // Lane D's usage rows (`usage.rows`, `usage.summary`): its ledger, counting the bot side's sessions as they run.
        const ledger = new UsageLedger({ path: mossUsageDbPath(input.mossHome), computer: runner.self });
        const counter = new MossUsageCounter({ ledger, host: s.host, price: ({ provider }) => (costsNothing(activeCatalog(), provider) ? 0 : undefined),
          inPlan: ({ provider, backend }) => withAPlan(activeCatalog(), provider) || backend !== undefined && input.onPlan?.(backend) === true, warn: (line) => log(`[usage] ${line}`) });
        void counter.start();
        closers.push(() => {
          counter.stop();
          ledger.close();
        });
        Object.assign(input.handlers, laneMethodHandlers(usageMethods({ ledger, computer: () => runner.self })));
        usageLedger = ledger;
      });
    }
    // The MOSS Browser (lane L), started after the bot side and stopped before it. Its tabs live in the app; the app
    // reports back with `browser.report` and `browser.hold` (its own connection only). The bundled tree's Browser tool
    // drives it through the plugin API's `browser.*` (`browserApiHandlers`, served by the plugin host's areas off `parts.browser`): the session whose tool call it serves, its own
    // tabs only, the tool's own nine DevTools methods only. Other computers' browsers are not reached from here. The person's
    // other devices watch a tab of this computer: `browser.watchable` and `browser.stream` for a phone's link and `peer.call`
    // (`browserViewerHandlers`, the viewer's own calls only), streamed on this device's link, and the app's encoded chunks come
    // in on `browser.stream.data`, from the connection that runs the pages.
    await nextTurn();
    let mountedScreen: MountedScreen | undefined;
    let browser: DaemonBrowser | undefined;
    const browserIn = input.browser;
    // The person's phones see a page or a screen of another environment through the one they are linked to, and that one through theirs.
    const live = links ? new ThroughHere({ transport: links.transport, phone: (device) => { const d = links.registry.get(device); return d !== undefined && d.revokedAt === undefined && !d.runsCore; }, log: (line) => log(`[links] ${line}`) }) : undefined;
    const nameNow = () => node?.registry.self().name ?? computer ?? "this-computer";
    if (browserIn !== false && browserIn !== undefined) blocking("parts: the browser made", () => {
      const o = browserIn;
      const here = o.computer ?? computer ?? "this-computer";
      // The person's other computers' browsers, over the link (`browser/peers.ts`): a session attached to another computer opens its
      // tab there, and that computer's browser answers under its own rules and level. Only a paired computer that runs a core calls here.
      const nd = node;
      const browserPeers = links && nd ? {
        transport: live!.transport,
        computer: (name: string) => {
          const c = nd.registry.get(name);
          return c === undefined || c.device === undefined ? undefined : { device: c.device, online: c.state === "online" };
        },
        mayCall: (device: string) => {
          const dev = links.registry.get(device);
          return dev !== undefined && dev.revokedAt === undefined && dev.runsCore && dev.kind !== "phone" && dev.kind !== "browser";
        },
        level: () => nd.registry.self().level,
      } : undefined;
      // What its tabs may reach: the proxy the person set, and the bots they let on the local network.
      const networkNow = () => ({ proxy: o.proxy?.now() ?? DEFAULT_PROXY_SETTING, lanBots: (side as BotSide | undefined)?.bots.lanBots() ?? [] });
      let network = networkNow();
      const br = startBrowser({
        computer: here,
        home: input.mossHome,
        headless: o.headless ?? false,
        ...(o.app ? { app: o.app } : {}),
        ...(browserPeers ? { peers: browserPeers } : {}),
        ...(links ? { devices: links.registry } : {}),
        network,
        ...(o.emit ? { emit: o.emit } : {}),
        ...(o.latestFrame ? { latestFrame: o.latestFrame } : {}),
        ...(o.headlessOptions ? { headlessOptions: o.headlessOptions } : {}),
        log: (line) => log(`[browser] ${line}`),
      });
      closers.push(() => br.shutdown());
      browser = br;
      const networkChanged = (): void => {
        const next = networkNow();
        if (JSON.stringify(next) === JSON.stringify(network)) return;
        network = next;
        o.networkChanged?.();
        // (The service says a failure in the log and tells it again.)
        br.configure(next).catch(() => undefined);
      };
      br.service.pagesProgramChanged(); // it may have been there before the browser's side was up
      const offProxy = o.proxy?.changed(networkChanged);
      const offLan = (side as BotSide | undefined)?.bots.onEvent((e) => { if (e.type === "bot_changed" || e.type === "bot_removed" || e.type === "bot_deleted") networkChanged(); });
      closers.push(() => { offProxy?.(); offLan?.(); });
      // A coding session's browser on another of the person's computers, shown in this one's panel (`browser/elsewhere.ts`).
      if (browserPeers !== undefined) {
        br.service.serveElsewhere({
          transport: browserPeers.transport, computer: browserPeers.computer, log: (line) => log(`[browser] ${line}`),
          call: personThere(links!.transport, (name) => browserPeers.computer(name)?.device),
          open: async (session, page) => {
            if (openPage === undefined) throw new ContractError("refused", "Coding sessions aren't up yet.");
            return openPage(session, page);
          },
        });
      }
      // A session's new tab opens on the environment it is attached to (the sessions' book, by device): a phone's place, another
      // computer, or this one.
      br.service.servePlaces((session) => {
        const at = attachments.get(session);
        if (at === undefined) return undefined;
        const phone = br.service.phonePlaces().find((p) => p.device === at);
        if (phone !== undefined) return phone.name;
        const c = node?.registry.byDevice(at) ?? node?.registry.get(at);
        return c === undefined || c.name === here || c.name === node?.registry.self().name ? undefined : c.name;
      }, (session) => attachments.isAttached(session));
      // The person takes a bot's (or a coding session's) tab over and gives it back: the session that owns it is told in its own
      // conversation, a give-back waking it (`browser/handback.ts`, through the session host's own delivery).
      const botSide = side as BotSide | undefined;
      if (botSide !== undefined) {
        const s = botSide;
        const handback = tabHandback({
          computer: here,
          onPhone: (place) => br.service.phonePlaces().some((p) => p.name === place),
          log: (line) => log(`[browser] ${line}`),
          deliver: ownerTold({
            bots: s.bots, host: s.host, away: () => toOthers,
            keeperOf: (session) => { const v = o.visiting?.get(session); return v === undefined ? undefined : links?.registry.get(v.device)?.computer; },
          }),
        });
        const off = br.service.onEvent((e) => handback.tabEvent(e));
        const offOpened = br.service.onPersonOpened((tab, page) => handback.opened(tab, page));
        closers.push(() => { off(); offOpened(); handback.stop(); });
      }
      // The person's other devices (their phone, their other computers) take a tab over and give it back: the tab held as the person,
      // its input on a `browser.input` link stream (`browser/remote-take.ts`); the session that owns the tab is told by `handback.ts`.
      let takeHandlers: Record<string, (conn: MossConn, params: unknown) => unknown> | undefined;
      let tabHolder: (tab: string) => string | undefined = () => undefined;
      closers.push(br.service.onEvent((e) => {
        if (e.type === "tab_closed") return o.tabClosed?.(e.id);
        const device = e.tab.heldByUser ? tabHolder(e.tab.id) : undefined;
        o.tabHeld?.(e.tab.id, e.tab.heldByUser ? (device === undefined ? {} : { device }) : false);
      }));
      if (links) {
        br.service.serveStreams({ transport: live!.transport, devices: links.registry });
        // Keep the place even when asleep: a new tab must never fall back to this computer.
        br.service.servePhones({ transport: links.transport, devices: links.registry, list: () => links.registry.list()
          .filter((d) => d.kind === "phone" && d.revokedAt === undefined)
          .map((d) => ({ device: d.id, name: d.name, ...(d.os === "ios" || d.os === "android" ? { os: d.os } : {}) })), log: (line) => log(line) });
        phoneBrowsers = () => br.service.phoneEnvironments();
        phoneBrowsers(); // Start the app check for links that came up before the browser service.
        // A tab they watch shown as a phone's or a tablet's page (`browser/device-view.ts`).
        const views: DeviceViews = new DeviceViews(br.service, (tab) => take.holder(tab), (line) => log(line));
        const take: RemoteTake = new RemoteTake({ service: br.service, transport: live!.transport, asDevice: (tab) => views.shows(tab), ...(o.hostInput !== undefined ? { hostInput: o.hostInput } : {}), log: (line) => log(`[browser] ${line}`) });
        closers.push(() => { views.dispose(); take.dispose(); });
        tabHolder = (tab) => take.holder(tab);
        takeHandlers = laneMethodHandlers(browserTakeHandlers({ take, views, service: br.service, self: nameNow }));
      }
      Object.assign(input.handlers, browserAppHandlers(() => br.service, o.pagesOwnerIs, o.windowMayGiveBack), browserRpcHandlers(() => br.service, (id) => grantsInForce((input.bots === false ? undefined : input.bots)?.registry.get(id)).includes("browser"), takeHandlers?.["browser.giveBack"], takeHandlers?.["browser.point"]));
      if (takeHandlers !== undefined) for (const name of ["browser.take", "browser.device"]) input.handlers[name] = takeHandlers[name]!;
      Object.assign(input.handlers, laneMethodHandlers(browserViewerHandlers({ service: br.service, self: nameNow, ...(live === undefined ? {} : { relayed: (viewer, on) => live.relayed(viewer, on) }) })), browserStreamDataHandlers(() => br.service, o.pagesOwnerIs));
      // The built-in browser attach for OpenSky (the owner's one-browser ruling): the broker connects
      // into the plugin process's listener in its data folder and serves this same service's tabs, so
      // the panel, the phone and the hand-back read them exactly as the Browser tool's.
      const attach = startBrowserAttach({
        service: () => br.service,
        botOf: (session) => botSide?.host.get(session)?.bot ?? o.visiting?.get(session)?.bot,
        ...(o.attachGate !== undefined ? { gate: o.attachGate } : {}),
        ...(o.browserDrives !== undefined ? { drives: (session: string, pluginId: string, tabId: string) => o.browserDrives!.drive(session, pluginId, tabId) } : {}),
        socketPlugins: ["moss/opensky", "moss/opensky-browser"],
        ...(o.dangerousAdded !== undefined ? { dangerousAdded: o.dangerousAdded } : {}),
        // The plugins' own `${data}` folders (pluginDataFolder: plugin-data/<top>/<child>), where their
        // manifests put OPENSKY_BUILTIN_SOCKET.
        socketPaths: o.attachSocketPaths ?? [
          join(pluginDataFolder(input.mossHome, "moss/opensky"), "builtin.sock"),
          join(pluginDataFolder(input.mossHome, "moss/opensky-browser"), "builtin.sock"),
        ],
        log: (line) => log(line),
      });
      closers.push(() => attach.close());
    });
    await nextTurn();
    // Remote control of this computer's screen (`screen.displays`, `screen.watch`, `screen.stop`, and the `screen.control`
    // link stream): the person's phones and other computers watch a display and drive it over their link, as they watch a tab.
    // No helper runs until a call needs one, and a computer with none (Windows, Linux, an engine run from source) says so.
    const screenIn = input.screen;
    if (links && screenIn !== false) blocking("parts: the screen's doors made", () => {
      const sc = screenIn;
      const coreEvent = input.coreEvent;
      const screenOf = (name: string) => links.registry.list().find((d) => d.revokedAt === undefined && d.runsCore && d.computer === name)?.id;
      mountedScreen = mountScreen({
        transport: live!.transport, self: nameNow, relayed: (viewer, on) => live!.relayed(viewer, on),
        devices: links.registry,
        ...(sc?.helper !== undefined ? { helper: sc.helper } : {}),
        ...(sc?.idleMs !== undefined ? { tuning: { idleMs: sc.idleMs } } : {}),
        ...(coreEvent ? { emit: (device, event) => void coreEvent(event, { to: (c) => c.caller.kind === "user" && c.caller.device === device }) } : {}),
        ...(input.screenLive !== undefined ? { live: input.screenLive } : {}),
        ...(input.screenWatchEnded !== undefined ? { ended: input.screenWatchEnded } : {}),
        // The person's own app watching another of their computers through this engine: a computer by the name on the device list.
        remote: { deviceOf: screenOf, call: personThere(links.transport, screenOf) },
        log: (line) => log(`[screen] ${line}`),
      });
      const screen = mountedScreen;
      closers.push(() => screen.close());
      Object.assign(input.handlers, laneMethodHandlers(screen.handlers), screen.remoteHandlers ?? {});
    });
    await nextTurn();
    // The broker closes first at the stop (closers run in reverse): its open cards are cancelled and no new one is
    // raised, so nothing the bot side or the agents wait on is left hanging while they stop.
    if (broker) {
      const b = broker;
      closers.push(() => b.close());
    }
    const registry = input.bots ? input.bots.registry : undefined;
    let startThere: StartThere | undefined;
    let projects: Projects | undefined;
    let codeRoutines: CodeRoutines | undefined;
    if (agents && side) {
      const { manager } = agents, bots = input.bots === false ? undefined : input.bots, name = node?.registry;
      const made = projects = new Projects({
        home: input.mossHome, self: () => name?.self().name ?? side!.host.list()[0]?.computer ?? "", host: side.host, now: () => (links ? links.clock.now() : Date.now()), log: (line) => log(line),
        ...(there === undefined ? {} : { open: (computer: string, session: string) => there!.open(computer, session) }), out: (computer) => links != null && outOfDevices(links.registry, computer), putAway: (id) => putAway?.has(id) === true,
        send: (session, m) => {
          const v = side!.host.get(session), now = links ? links.clock.now() : Date.now(), input = { text: m.text, clientMessageId: m.clientMessageId, sentAt: now, device: links?.key.id ?? "local" };
          return v !== undefined && side!.host.runsElsewhere(session) ? side!.bots.sendUserToSession(v.computer, session, input, { text: m.text, clientMessageId: m.clientMessageId, sentAt: now }, true) : side!.host.sendUser(session, input);
        },
        reachable: (computer) => links?.transport.links().some((l) => l.up && links.registry.get(l.peer)?.computer?.toLowerCase() === computer.toLowerCase()) === true,
        folder: (root) => manager.startRoot(root),
        keptBack: (path) => { try { return personReadDeniedForGrant(path, personReads(), { userHome: input.userHome }) !== undefined; } catch { return true; } },
        ...(bots?.projectSuggest === undefined ? {} : { suggest: bots.projectSuggest }),
      });
      made.start();
      // (With the agents up: what they are told may start a turn.)
      sessionWatches?.start();
      if (input.coreEvent) { const send = input.coreEvent; closers.push(made.watch((c) => { send({ type: "projects_changed", ts: Date.now() }); if (c.offers) tellOthers({ type: "projects_changed" }); })); }
      closers.push(() => made.close());
    }
    if (agents && node && links) {
      const { manager, backends } = agents;
      if (everywhere) closers.push(manager.followCards(everywhere));
      const computers = node.registry;
      const self = () => computers.self().name;
      const fileDoor = () => ({
        history: (id: string) => side!.host.history(id), mossHome: input.mossHome, userHome: input.userHome, computer: self(),
        ...(replyRefusalOf === undefined ? {} : { refusal: replyRefusalOf }),
      });
      const arriving = new HandOver({ host: side!.host, manager, self, startable: (backend) => backends().find((b) => b.id === backend)?.userStartable !== false, deleted: (id) => refusedSessionRecords(input.mossHome, id, undefined, Number.POSITIVE_INFINITY), log: (line) => log(line) });
      /** Another program's agent whose conversations MOSS can move. */
      const savedOf = (agent: string): SavedSessions | undefined => (backends().find((b) => b.id === agent) as { saved?: SavedSessions } | undefined)?.saved;
      place = new AnyPlace({
        self, picture: (p) => stagePictureHere({ home: input.mossHome, host: side!.host }, p), moves: new MoveHalves({ self, mossHome: input.mossHome, userHome: input.userHome, os: hostOs(), startRoot: (root) => manager.startRoot(root), reads: personReads, memory: () => agentMemoryDirs(input.mossHome), saved: (agent) => { const b = backends().find((x) => x.id === agent), saved = savedOf(agent); return b === undefined || saved === undefined ? undefined : { saved, installed: async () => (await b.detect({ background: true })).installed }; }, over: arriving }),
        files: new SentFiles({ mossHome: input.mossHome, userHome: input.userHome, self }),
        kept: {
          act: (raw, computer) => actHere({ host: side!.host, method: personMethods(input.handlers), self: () => ({ name: self(), level: computers.self().level }), record: (id) => links.registry.get(id) }, raw, deviceOfComputer(links.registry, computer)),
          told: async (from, raw): Promise<unknown> => { await putAway?.hear(raw, from); return told.hear(from, raw); }, offered: (from, raw): unknown => lists.hear(from, raw), cards: (from, raw) => everywhere?.heard(from, raw) ?? { ok: true }, terminals: (from, raw) => sharedTerminals?.hear(from, raw) ?? { ok: true }, changed: (from, raw) => { if (CardsChanged.safeParse(raw).success) return everywhere?.heard(from, raw) ?? { ok: true }; if (SettingsChangedThere.safeParse(raw).success) { input.settingsChangedThere?.(from); return { ok: true }; } input.coreEvent?.({ ...ListChanged.parse(raw), ts: Date.now() }); return { ok: true }; }, begin: (raw) => arriving.begin(raw), beginAgent: (raw) => arriving.beginAgent(raw),
          file: (raw) => answerFile(namedFilesDeps({ ...fileDoor(), own: ownFolder(input).dir }, side!.host, undefined, true), raw),
          made: (raw) => answerMade({ home: input.mossHome, own: ownFolder(input).dir, keeps: (id) => { const kind = side!.host.get(id)?.kind; return (kind === "coding" || kind === "agent") && !side!.host.runsElsewhere(id); } }, raw),
          remove: (id) => side!.deleteKept(id),
        },
        here: new StartPlaces({ begun: worktreesBegun(input.mossHome), self, userHome: input.userHome, startRoot: (root) => manager.startRoot(root), ...(input.agents && input.agents.branchPrefix ? { branchPrefix: input.agents.branchPrefix } : {}), ...(input.github === undefined ? {} : { github: input.github }) }),
        link: { transport: links.transport, registry: links.registry, level: () => computers.self().level, ...(links.main ? { isStale: (epoch: number, scope?: string) => links.main!.lease.isStale(epoch, scope) } : {}) },
      });
      const p: AnyPlace = place;
      const off = p.mount();
      startThere = arriving.startThere((computer, params) => p.ask(computer, params["projectName"] === undefined ? "session.begin" : "projects.begin", params));
      followed = (made, computer) => arriving.followed(made, computer);
      manager.startsThere(arriving.startAgentThere((computer, params) => p.ask(computer, "agent.begin", params)));
      closers.push(() => manager.startsThere(undefined));
      besides = new Besides({
        host: side!.host, manager, self, backend: (id) => backends().find((b) => b.id === id), fork: (from, at) => forkSaved(input.mossHome, from, at), chatFolder: (...of) => manager.chatBeside(...of), folder: (root) => manager.startRoot(root),
        worktree: { make: (root, start) => p.ask(self(), "worktree.make", { root, ...(start === undefined ? {} : { start }) }), drop: async (w) => { await p.ask(self(), "worktree.drop", { ...w }); } },
      });
      const moving = moves = new SessionMoves({
        host: side!.host, ask: (computer, call, params) => p.ask(computer, call, params), unusedFor: (computer) => { const d = deviceOfComputer(links.registry, computer); return d === undefined ? Infinity : links.transport.unusedFor(d); }, out: (computer) => outOfDevices(links.registry, computer), log: (line) => log(line), switchTo: (id, to) => manager.moveSession(id, to),
        self, record: manager, fork: async (sid) => (await mossSessions(input.mossHome).forkSession(sid)).sessionId,
        agent: (id) => {
          const a = manager.movable(id);
          if (a === undefined) return undefined;
          const store = a.backend === MOSS_CODE_ID ? undefined : savedOf(a.backend);
          return { movable: store !== undefined || a.backend === MOSS_CODE_ID, ...(store ? { saved: a.backend, commands: !!store.commands } : {}), ...(a.held === true ? { held: true as const } : {}), name: a.name, ...(a.folders === undefined ? {} : { folders: a.folders }), ...(a.agentSession === undefined ? {} : { agentSession: a.agentSession }) };
        },
      });
      // What waited for another environment's word, or to tell its agent, when the engine stopped; and whenever one is back.
      const named = (device: string) => links.registry.get(device)?.computer;
      const told: KeptTold = new KeptTold({
        host: side!.host, up: () => links.transport.links().flatMap((l) => (l.up ? [named(l.peer) ?? []].flat() : [])), log: (line) => log(line),
        tell: (computer, sessions) => p.ask(computer, "session.told", { sessions }),
      });
      sharedTerminals = new SharedTerminals({
        keeper: (id) => there?.acts(id), keeps: (id) => side!.host.keptHere(id), act: (computer, act) => there!.act(computer, act),
        up: () => links.transport.links().flatMap((l) => (l.up ? [named(l.peer) ?? []].flat() : [])), tell: (computer, what) => p.ask(computer, "session.terminals", what),
        show: (id, tabs) => side!.host.setTerminals(id, tabs), kept: (id, tab) => terminalTabs.kept(id, tab),
      });
      const lists: SessionLists = phoneLists = new SessionLists({
        removed: (id) => forgetListing?.(id),
        host: side!.host, up: () => links.transport.links().flatMap((l) => (l.up ? [named(l.peer) ?? []].flat() : [])), log: (line) => log(line),
        offer: (computer, p2) => p.ask(computer, "session.offer", p2), again: (computer) => linked(computer),
      });
      everywhere?.join({
        host: side!.host, device: links.key.id, up: () => links.transport.links().flatMap((l) => (l.up ? [named(l.peer) ?? []].flat() : [])), log: (line) => log(line),
        paired: (computer) => deviceOfComputer(links.registry, computer) !== undefined, bot: (id) => side!.bots.has(id), 
        // (`session.cards`: one whose MOSS knows no such change of a list yet.)
        tell: (computer, what) => p.ask(computer, "list.changed", { type: "cards_changed", ...what }).catch((err: unknown) => { if (err instanceof ContractError && err.code === "computer_offline") throw err; return p.ask(computer, "session.cards", what); }),
        phones: () => links.registry.list().filter((d) => d.kind === "phone" && mayAnswerCards(d)).map((d) => d.id), ...(input.phonesAnswer === undefined ? {} : { phonesAnswer: input.phonesAnswer }),
        call: asPersonThere({ transport: links.transport, device: (computer) => deviceOfComputer(links.registry, computer), there: () => there, timeoutMs: 30_000, thing: "card" }),
      });
      const offPaired = links.registry.watch((c) => {
        everywhere?.refresh();
        // What waits for an environment that is out goes on here.
        const gone = c.type === "revoked" ? named(c.id) : undefined;
        if (gone === undefined) return;
        moving.askAgain(gone);
        void putAway?.isOut(gone);
      }), offBots = side!.bots.onEvent((e) => { if (e.type === "bot_changed" || e.type === "bot_removed") everywhere?.refresh(); });
      // Routines aren't copied: each environment is asked for its own (links/one-door.ts), so the others hear when one changes, and what is
      // open here reads the list again when an environment comes or goes.
      const again = (): void => { for (const type of ["routines_changed", "code_routines_changed", "projects_changed"] as const) input.coreEvent?.({ type, ts: Date.now() }); };
      tellOthers = (event) => { for (const l of links.transport.links()) { const at = l.up ? named(l.peer) : undefined; if (at !== undefined) void p.ask(at, "list.changed", event).catch(() => undefined); } };
      const offRoutines = side!.routines?.watch((c) => tellOthers({ type: "routines_changed", ...(c.bot === undefined ? {} : { bot: c.bot }) }));
      const linked = (c: string): void => { again(); moving.up(c); there?.up(c); everywhere?.up(c); void lists.up(c).then(() => { sharedTerminals?.linked(c); return told.up(c); }); putAway?.up(c); };
      const offLinks = links.transport.watch((v) => { const c = named(v.peer); if (c === undefined) return; if (v.up) linked(c); else { everywhere?.down(c); sharedTerminals?.lost(c); again(); } });
      // (A link that was up before this.)
      for (const l of links.transport.links()) { const c = l.up ? named(l.peer) : undefined; if (c !== undefined) linked(c); }
      moving.askAgain();
      arriving.tellAll();
      // Sessions that couldn't be read until now: the others hear of them, and what waited for them goes on. What was put away meanwhile goes.
      const offReturned = side!.host.onReturned((views) => {
        void putAway?.again(views.map((v) => v.id));
        for (const l of links.transport.links()) { const c = l.up ? named(l.peer) : undefined; if (c !== undefined) linked(c); }
        moving.askAgain();
        arriving.tellAll();
      });
      closers.push(offReturned);
      closers.push(() => { offLinks(); offPaired(); offBots(); offRoutines?.(); told.close(); lists.close(); moving.close(); off(); p.close(); });
    }
    if (agents && side && projects) {
      const { manager, backends } = agents, bots = input.bots === false ? undefined : input.bots, computers = node?.registry, clock = links?.clock ?? input.clock;
      const self = () => computers?.self().name ?? computer ?? "this-computer";
      const made = codeRoutines = new CodeRoutines({
        home: input.mossHome, self, host: side.host, manager, level: () => computers?.self().level ?? "ask-risky", clock, log: (line) => log(line),
        startable: (backend) => backends().find((b) => b.id === backend)?.userStartable !== false,
        ...(there === undefined ? {} : { open: (computer: string, session: string) => there!.open(computer, session) }), watchSleep: (onWake) => watchSleep(() => onWake()),
        ...(bots?.routines?.userTimeZone === undefined ? {} : { userTimeZone: bots.routines.userTimeZone }),
        ...(bots?.pluginHost?.triggers === undefined ? {} : { pluginTriggers: bots.pluginHost.triggers }),
      });
      if (input.coreEvent) { const send = input.coreEvent; closers.push(made.watch(() => { send({ type: "code_routines_changed", ts: Date.now() }); tellOthers({ type: "code_routines_changed" }); })); }
      codeRoutineText = (id) => made.textOf(id);
      closers.push(() => made.close());
      void made.start().catch((err: unknown) => log(`code routines: not started: ${err instanceof Error ? err.message : String(err)}`));
    }
    return { toOthers: () => toOthers, keptFiles, outOf, getFile: getFileOf, ...(everywhere ? { cards: everywhere } : {}), ...(place ? { place } : {}), ...(there ? { there } : {}), ...(moves ? { moves } : {}), ...(besides ? { besides } : {}), ...(followed ? { followed } : {}), ...(startThere ? { startThere } : {}), ...(projects ? { projects } : {}), ...(codeRoutines ? { codeRoutines } : {}), ...(node ? { node } : {}), ...(browser ? { browser } : {}), ...(mountedScreen ? { screen: mountedScreen } : {}), ...(side ? { bots: side } : {}), ...(agents ? { agents } : {}), ...(agents && registry ? { agentDefinitions: () => pluginAgentDefinitions(registry) } : {}), ...(broker ? { broker } : {}), ...(main ? { main } : {}), ...(usageLedger ? { usage: usageLedger } : {}), close };
  } catch (err) {
    await close();
    throw err;
  }
}

/** Lane D's bot-side options: what `createBotSide` takes from the daemon beyond the bots themselves.
 *
 * * **The relay** (§6.4): a message for a session another computer runs goes there over the link through the outbox
 *   (links/outbox.ts, stamped with this computer's lease token at each try): an agent's report or a routine's result is
 *   held until that computer answers, however long it is off; another message or a stop is tried through a short
 *   window and then refused, "Not delivered: <computer> is off". Each is taken there once by its id. The user's own message goes at once (`linkBotRelay`), or
 *   is kept as a draft.
 * * **Routines** (§7) run on this computer's engine: their secrets and the user's time zone from the daemon, the
 *   computers a routine may go to and their levels from the computer node, a routine made for another computer written
 *   there through the folder tree, and the plugins' triggers from the registry. The webhook ingress and the plugin
 *   triggers' arming run on the plugin host, once there is one (#277).
 * * **Push-to-talk** (§6.6, the listening half) runs on the plugin host too.
 * * **Compaction** takes the daemon's numbers; **assets**, the app's URL for a plugin's file. */
export function botSideOptions(o: { b: DaemonBotsInput; links: DeviceLinks | null; node: ComputerNode | undefined; computer: string; outbox?: LinkOutbox; routinesThere?(bot: string): Promise<{ id: string; name: string; computer: string; webhook: boolean }[]> }): Partial<BotSideOptions> {
  const { b, links, node } = o;
  const host = b.pluginHost;
  const relay = links === null ? undefined : outboxRelay(linkBotRelay({
    transport: links.transport, registry: links.registry, self: () => o.computer, ...(links.main ? { fence: () => links.main!.lease.fence() } : {}),
  }), o.outbox);
  const routines: NonNullable<BotSideOptions["routines"]> = {
    ...(b.routines?.secrets ? { secrets: b.routines.secrets } : {}),
    ...(b.routines?.userTimeZone ? { userTimeZone: b.routines.userTimeZone } : {}),
    ...(b.routines?.webhookBase !== undefined ? { webhookBase: b.routines.webhookBase } : {}),
    triggers: b.registry, ...(links === null || o.routinesThere === undefined ? {} : { elsewhere: o.routinesThere }),
    watchSleep: (onWake) => watchSleep(() => onWake()),
    ...(host ? { ingress: { registry: b.registry, host }, ...(host.triggers ? { pluginTriggers: host.triggers } : {}) } : {}),
    ...(!host?.triggers && b.pluginTriggers ? { pluginTriggers: b.pluginTriggers } : {}),
  };
  return {
    ...(relay ? { relay } : {}),
    ...(links === null ? {} : { others: () => links.registry.list().flatMap((d) => (d.runsCore && d.revokedAt === undefined && d.computer !== undefined && d.computer !== o.computer ? [d.computer] : [])) }),
    routines,
    ...(b.compaction ? { compaction: b.compaction } : {}),
    ...(b.assetUrl ? { assetUrl: b.assetUrl } : {}),
    ...(b.titles ? { titles: b.titles } : {}),
    ...(b.connectorTasks ? { connectorTasks: b.connectorTasks } : {}),
    ...(b.icons ? { icons: b.icons } : {}),
    ...(b.projects ? { projects: b.projects } : {}),
  };
}

/** This computer's outbox (`<MOSS home>/run/outbox`): it sends over the link, stamps the lease's fence, and tries again
 *  as soon as a computer's link comes up (links/outbox.ts: which deliveries it holds, and which it refuses). */
function deliveryOutbox(links: DeviceLinks, mossHome: string, computer: string, log: (line: string) => void): LinkOutbox {
  return new LinkOutbox({
    dir: join(mossHome, "run", "outbox"),
    send: linkDeliverySender({ transport: links.transport, registry: links.registry, self: () => computer }),
    now: () => links.clock.now(),
    ...(links.main ? { fence: () => links.main!.lease.fence() } : {}),
    watchLinks: (fn) => links.transport.watch((view) => {
      if (!view.up) return;
      const name = links.registry.get(view.peer)?.computer;
      if (name !== undefined) fn(name);
    }),
    log,
  });
}

/** Keeps the computer registry's `isMain` on the lease's main computer: this computer while it runs the bots, and of
 *  the others the one the lease names (its holder, else the chosen main). Returns its removal. */
function followMain(node: ComputerNode, main: MainComputer, links: DeviceLinks): () => void {
  const reg = node.registry;
  const apply = () => {
    const here = main.runsHere();
    if (reg.self().isMain !== here) reg.updateSelf({ isMain: here });
    const runner = here ? undefined : main.runner();
    for (const c of reg.list()) {
      if (c.device === links.key.id) continue;
      const isMain = runner !== undefined && c.name === runner;
      if (c.isMain !== isMain) reg.update(c.name, { isMain });
    }
  };
  apply();
  const offLease = main.watch(apply);
  // A computer that says hello, or is renamed, gets its mark too (`update` changes nothing when it's already right).
  const offReg = reg.watch((change) => {
    if (change.type === "computer" && change.computer.device !== links.key.id) apply();
  });
  return () => {
    offLease();
    offReg();
  };
}

/** The ticks of this computer's MCP servers, as the computer node keeps them (lane J's `mcpTicks`, J-M2). Read off the
 *  node structurally, so the daemon's line works on a node that has them and waits on one that doesn't yet. */
interface OkTickTarget {
  mcpTicks?: { installed(pluginId: string): void };
}

/** Lane J's side of B's `onOkApproved` (#376): the user's yes to a plugin's OK card on this computer ticks the plugin's
 *  local MCP servers here (`mcpTicks.installed`; the controller's ruling: each computer keeps its own ticks, and a copy
 *  that arrives by sync isn't ticked). An OK answered before the computer node is up, or on a node without ticks yet,
 *  waits (each plugin once) and is ticked by `flush` once the node is there; a tick that fails is logged, never thrown
 *  into the OK. */
export function pluginOkTicks(node: () => object | undefined, log: (line: string) => void): { approved(pluginId: string): void; flush(): void; readonly waiting: number } {
  const waiting = new Set<string>();
  const tick = (id: string): boolean => {
    const ticks = (node() as OkTickTarget | undefined)?.mcpTicks;
    if (ticks === undefined) return false;
    try {
      ticks.installed(id);
    } catch (err) {
      log(`[parts] ${id}'s MCP servers couldn't be ticked on this environment: ${err instanceof Error ? err.message : String(err)}`);
    }
    return true;
  };
  return {
    approved(id) {
      if (!tick(id)) waiting.add(id);
    },
    flush() {
      for (const id of [...waiting]) if (tick(id)) waiting.delete(id);
    },
    get waiting() {
      return waiting.size;
    },
  };
}

/** The broker, bound late (the node needs it before it exists: it is made from the node's own registry). Its `request`
 *  refuses until then, and its `get` finds nothing; once bound, both are the broker's own. A level raise's card is
 *  read back through `get` (J's #342, which fails closed without it), so both must always forward. */
export function lateBroker(current: () => MossApprovalBroker | undefined): Pick<MossApprovalBroker, "request" | "get"> {
  return {
    request: async (r, o) => {
      const b = current();
      if (!b) throw new ContractError("refused", "the approval cards aren't up on this environment yet");
      return b.request(r, o);
    },
    get: (id) => current()?.get(id),
  };
}

/** How long a request waits for the parts' broker before its caller is told to try again. */
export const LATE_BROKER_WAIT_MS = 45_000;

/** The daemon's broker for what starts before it (the plugin registry's OK cards, the app's development-folder card):
 *  a request waits until the parts have started and then asks on the broker, or is refused when they started without
 *  one (no links, or the node didn't start). `get` and `watch` see the broker once it's there. */
export function lateApprovalBroker(ready: Promise<MossApprovalBroker | undefined>, opts: { waitMs?: number } = {}): Pick<ApprovalBroker, "request" | "get" | "watch"> {
  let current: MossApprovalBroker | undefined;
  let settled = false;
  void ready.then((b) => { current = b; settled = true; }, () => { settled = true; });
  const waitMs = opts.waitMs ?? LATE_BROKER_WAIT_MS;
  // The wait is bounded and follows the caller's signal (#397's review): the parts can take long, or never end on a
  // hung wire, and an RPC mustn't stay open meanwhile. The caller is told to try again.
  const brokerSoon = (signal: AbortSignal | undefined): Promise<MossApprovalBroker | undefined> => {
    if (current !== undefined || settled) return Promise.resolve(current);
    return new Promise((resolve, reject) => {
      const done = (f: () => void) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", aborted);
        f();
      };
      const timer = setTimeout(() => done(() => reject(new ContractError("busy", "approvals aren't running on this environment yet; try again in a moment"))), waitMs);
      timer.unref?.();
      const aborted = () => done(() => reject(signal?.reason ?? new ContractError("cancelled", "the request was cancelled")));
      if (signal?.aborted) return aborted();
      signal?.addEventListener("abort", aborted, { once: true });
      ready.then((b) => done(() => resolve(b)), () => done(() => resolve(undefined)));
    });
  };
  return {
    request: async (r, o) => {
      const b = await brokerSoon(o?.signal);
      if (!b) throw new ContractError("refused", "the approval cards aren't up on this environment");
      return b.request(r, o);
    },
    get: (id) => current?.get(id),
    // A watcher attaches to the broker once it's there; before, it hears nothing (there are no cards to hear).
    watch: (fn) => {
      let off: (() => void) | undefined;
      let stopped = false;
      void ready.then((b) => { if (b && !stopped) off = b.watch(fn); }, () => undefined);
      return () => {
        stopped = true;
        off?.();
      };
    },
  };
}

/** A folder's real path (the paths the broker judges are real paths), or the folder as given. */
function realOrSelf(folder: string): string {
  try { return realpathSync.native(folder); } catch { return folder; }
}
