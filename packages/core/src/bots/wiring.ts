// The daemon's bot side, put together (plan §4 D): the gate over the main computer and the pause switch, the durable
// session host asking that gate before each turn and stamping each record with the lease epoch, cache-timed compaction
// over the host, the bot service, and lane K's agents over the same host. Owner: lane D. Lane C's daemon builds it
// once; the tests build one per home.
//
// Lane K's agents (`createAgents`) come in as a factory that gets the host and each computer's level (`levelOf`; an
// agent that acts without asking starts read-only when its computer's level is unknown). Their hooks (K's
// `AgentManager.sessionHooks()`) feed `ListAgents`' agent rows, `session.setModel` for agents and coding sessions,
// and the reattaching of a restart's dormant sessions; `close` ends their processes when the daemon shuts down.
import { pricingAt } from "@waifucave/clover-provider-catalog";
import type { ConnectorTasks } from "../runtime-sdk/turn-loop/connector-tasks";
import type { AgentOffers } from "../agents/manager";
import { homedir } from "node:os";
import { composerOffersMethods, type ComposerOffersDeps } from "../sessions/composer-offers";
import { stageTargetOf } from "./staged-files";
import { BOTS_METHODS, BUNDLED_ROOT_PLUGIN, isForkedTask, topPluginIdOf, type Level, type SessionView } from "@waifucave/moss-protocol";
import type { ApprovalBroker } from "../contracts/approval-broker";
import type { Clock } from "../contracts/clock";
import { ContractError } from "../contracts/common";
import { DELIVERY_ID_MAX, type DeliveredInput } from "../contracts/session-host";
import { grantsInForce, type PluginRegistry } from "../contracts/plugin-registry";
import type { PluginHost } from "../contracts/plugin-host";
import { userSendMethods } from "../pill/rpc";
import { cacheLifeMs, CacheTimedCompaction, type CompactionPolicy } from "../sessions/compaction";
import { COPY_FULL, copyCostLine } from "../routines/copy-cost";
import { RoutinesMade } from "../routines/made";
import type { WhenSpec } from "../routines/once";
import { DurableSessionHost, ENGINE_DELIVERY_PREFIX, NOT_DELIVERED_LABEL, notDeliveredText, type DurableSessionHostOptions } from "../sessions/durable-host";
import { mainSessionIdFor } from "../sessions/ids";
import { SessionGrants } from "../sessions/grants";
import { BotProviderConsent } from "./provider-consent";
import { botQuestions, type BotQuestions } from "./questions";
import { BotGate } from "./gate";
import { soleComputer, type MainComputer } from "./main-computer";
import { OWN_OFF, OwnWork, setsOwnRoutines, type OwnWorkDeps } from "./own-work";
import { isLocalModel } from "../local-model/address";
import { rowForTag, toolsRefusedFor } from "../runtime-sdk/provider-selection";
import { handler, requireUser, sessionsMethods, type MethodHandler, type SessionsMethodsDeps } from "./rpc";
import { BotService, type BotRelay, type BotServiceOptions, type DriverFactory } from "./service";
import { AGENT_REPORT_LABEL, senderOfInput, type OutboxHooks } from "../links/outbox";
import { botToolDefs, type AgentRows, type CoreToolDef } from "./tools";
import { turnMayStart, type UpdateGateLike } from "./update-gate";
import { RoutineEngine, type RoutineEngineOptions } from "../routines/engine";
import type { Offline } from "../local-model/offline";
import { routineMethods } from "../routines/rpc";
import { routineToolDefs, type RoutineToolDeps } from "../routines/tool";
import { forkToolDef } from "./fork-tool";
import { WebhookIngress, type WebhookIngressOptions } from "../routines/webhooks";
import { readUiSettings } from "../plugin-host/ui-settings";
import { workshopToolDefs, type PluginWorkshop } from "../registry/workshop";
import type { PluginContacts } from "../sessions/plugin-contacts";
import { refuseWithoutPlugin, servedSession } from "../sessions/plugin-serves";
import { appScreenshotToolDef, type AppScreenshotDeps } from "./app-screenshot";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MAKE_BOT_TOOL } from "@waifucave/moss-protocol";
import { OLD_PLUGIN_MANIFEST } from "../old-names";
import { pendingPluginBots } from "./move";
import type { PluginBotSettings } from "./plugin-bot-settings";
import { BotRecordStore, type BotPluginSettingsPort } from "./records";
import { BotFigures } from "./figures";
import { botRecordMethods } from "./records-rpc";
import { botLevel } from "./level";
import { recordToolDefs, type RecordToolsDeps } from "./records-tools";
import { botSource, type BotSource } from "./source";
import { DEFAULT_BOT_ID } from "./default-bot";
import { registerBotOwnership } from "../runtime-sdk/turn-loop/only-backends";
import { formatTurnInput, TASK_NOTIFICATION_FRAME } from "../runtime-sdk/turn-loop/input";
import type { EnvironmentNames } from "../tree/environment-names";
import type { IdleNotices, SessionWatches } from "../sessions/session-watches";
import { brokerCardOpener, type CardOpener } from "../devices/rpc";
import { clearDeleted, deleteKeptHere, deleteSession, letGoOfCopies, sessionDeletionMethods, type SessionDeletionMethodsDeps } from "../deletion/session-rpc";
import { botDeletionMethods } from "../deletion/bot-rpc";
import type { HeldSteps } from "../platform/rename-retry";
import { PrivateChats } from "../deletion/private-chats";
import { clearLeftBehind, finishSessionDeletions } from "../deletion/session-files";
import { removeSavedSession } from "../deletion/agent-sessions";
import { activeCatalog } from "../runtime-sdk/model-plugins/catalog-source";
import { localModelOffer, notRunningReason } from "../runtime-sdk/model-plugins/local-servers";

/** How long until a bots' folder that couldn't be listed is looked at again. */
const BOTS_AGAIN_MS = 30_000;

/** The engine's cards for the person's deletions; without a broker that raises cards, an app's ask is refused (the
 *  person's own terminal still works). */
function deletionCards(approvals: { request?: ApprovalBroker["request"]; watch?: ApprovalBroker["watch"] } | undefined): CardOpener {
  if (approvals?.request !== undefined && approvals.watch !== undefined) return brokerCardOpener({ request: approvals.request.bind(approvals), watch: approvals.watch.bind(approvals) });
  return async () => ({ allowed: Promise.resolve(false) });
}

/** What a deleted session's files need beyond the home: the runtime's own files of it, by the saved session's id. */
function deletionFiles(home: string) {
  return { deleteRuntimeTranscript: (id: string, held?: HeldSteps) => removeSavedSession(home, id, held) };
}

/** Lane K's side of the bot side's hooks (`AgentManager.sessionHooks()`). */
export interface AgentHooks {
  /** The agents `ListAgents` lists. */
  agents: AgentRows;
  /** `session.setModel` on an agent or coding session. */
  setAgentModel(id: string, model: string, effort?: string): Promise<{ noEffort: true } | void>;
  /** `session.setConfig` on an agent or coding session. */
  setAgentOption?(id: string, option: string, value: string): Promise<void>;
  agentOffers?(id: string): Promise<AgentOffers>;
  /** `session.addFolder` and `session.removeFolder`. */
  setAgentFolder?(id: string, folder: string, on: boolean): Promise<void>;
  /** `session.changeFolder`. */
  changeAgentFolder?(id: string, folder: string): Promise<void>;
  /** `session.setStyle`. */
  setAgentStyle?(id: string, style: string): Promise<void>;
  /** `session.setManyAgents`. */
  setAgentMany?(id: string, on: boolean): Promise<void>;
  /** `session.setCompactAt`. */
  setAgentCompactAt?(id: string, size: number | null): Promise<void>;
  /** `session.setLevel` on an agent or coding session: says when the new level applies. */
  setAgentLevel?(id: string, level: Level | null, planning?: { then?: Level }): Promise<"now" | "at-turn-end">;
  startAgentPlan?(id: string): Promise<void>;
  /** A session's own plugins changed. */
  pluginsSwitched?(id: string): Promise<void>;
  /** The level a coding session follows with none of its own: its environment's. */
  followedLevel?(id: string): Level | undefined;
  /** A restart's dormant agent and coding sessions, reattached. */
  reattach(views: readonly SessionView[]): void | Promise<void>;
}

/** Lane K's agents, as `createAgents` makes them. */
export interface AgentsHandle {
  sessionHooks(): AgentHooks;
  /** Ends every agent's process and revokes its token; the sessions stay, to be reattached by the next daemon. */
  close(): Promise<void>;
}

export interface BotSideOptions {
  home: string;
  /** Where the bots come from (lane BT, `bots/source.ts`): THE switch's value, `MOSS_BOT_SOURCE` or `plugins`. */
  botSource?: BotSource;
  /** Whether the move offers the default bot (Alpha, default-bot.ts); true unless a test of something else says no. */
  defaultBot?: boolean;
  /** The plugins' bot-scoped settings, for the records' `bot.pluginSettings` (lane BT). */
  pluginSettings?: BotPluginSettingsPort & Partial<Pick<PluginBotSettings, "views">>;
  /** The one settings list, for what `EditBot` changes of a bot's settings page beside its record. */
  settingsList?: RecordToolsDeps["settings"];
  /** This computer's name in the folder tree. */
  computer: string;
  environments?: EnvironmentNames;
  /** Whether a bot's shell here has the other computers' files as a live folder (lane XC's mount). */
  canMount?: () => boolean;
  /** The person's stored `computers.mode`, live (`BotServiceOptions.shellMode`). */
  shellMode?: () => string | undefined;
  clock: Clock;
  registry: PluginRegistry;
  drivers: DriverFactory;
  /** Lane H's lease, as main-computer.ts reads it; without it this computer always runs its bots. */
  main?: MainComputer;
  relay?: BotRelay;
  /** The names of the person's other environments paired now (`DurableSessionHostOptions.others`). */
  others?: () => readonly string[];
  /** What sessions and bots asked to hear of with `SendMessage` (`notifyWhenIdle`), once the engine keeps it. */
  notices?: () => (IdleNotices & Pick<SessionWatches, "undelivered">) | undefined;
  reattach?: BotServiceOptions["reattach"];
  /** Lane K's agents over this side's host (the daemon passes `(d) => createAgents({ ...its options, host: d.host,
   *  levelOf: d.levelOf })` with its `manager.sessionHooks()`). Their hooks win over `reattach`. */
  agents?: (deps: { host: DurableSessionHost; levelOf: (computer: string) => Level | undefined }) => AgentsHandle;
  /** Each computer's approval level (lane J's computer registry), for lane K's agents and the routines. */
  levelOf?: (computer: string) => Level | undefined;
  /** The environment can distinguish an unknown stored value from the former Read only choice. */
  botLevelOf?: (computer: string) => Level | undefined;
  /** Lane B's plugin workshop (§5.6): `PluginValidate`, `PluginInstall` and `PluginStatus` in a bot's own sessions. */
  workshop?: PluginWorkshop;
  /** `AppScreenshot` in a bot's own sessions: a look at a place in this computer's app (bots/app-screenshot.ts). */
  appScreenshot?: AppScreenshotDeps;
  /** Whom a session may write to through its plugins (sessions/plugin-contacts.ts). */
  contacts?: PluginContacts;
  /** A new bot's own beginning, and the plans its own routines spend (own-work.ts), where the routines run; absent: every new bot opens with its written greeting. */
  ownWork?: Pick<OwnWorkDeps, "plans" | "onAccount" | "usedUp" | "tell">;
  /** This computer's routines (§7): the engine runs when given. */
  routines?: Pick<RoutineEngineOptions, "userTimeZone" | "secrets" | "webhookBase" | "pluginTriggers" | "watchFiles" | "watchSleep"> & Pick<RoutineToolDeps, "elsewhere"> & {
    /** The `webhook.ingress` entries and the plugin host that runs them (lane I's forwarder): webhooks.ts. */
    ingress?: Pick<WebhookIngressOptions, "registry" | "host"> & { poll?: boolean };
    /** The plugin registry's `triggers` entries: which plugin may fire which trigger type (`RoutineEngine.fire`). */
    triggers?: Pick<PluginRegistry, "entries">;
  };
  /** The plugin host that runs `pill.target` entries' handlers (lane G's `user.send`); absent, a send to an entry is
   *  refused as not installed, and sends to bots and sessions still work. */
  pillTargets?: Pick<PluginHost, "invoke">;
  /** A session ended (stopped or failed): lane J's `TerminalRouter.closeSession` closes its shells. */
  onSessionEnded?: (id: string) => void;
  /** Lane M's update gate (`RunningDaemon.updateGate`, #198): its turns are a busy source, and none starts while an
   *  update closes it (update-gate.ts). */
  updateGate?: UpdateGateLike;
  /** What holds a session's messages while there is no internet (`local-model/offline.ts`). `routines`: whether they run on the local model then, and whether a
   *  bot's own model can't be reached now. */
  offline?: Pick<Offline, "mayStart"> & { waits?: Offline["waits"]; tryNow?: Offline["tryNow"]; routines: { local(): boolean; none(bot: string): Promise<boolean> } };
  userHome?: string;
  approvals?: DurableSessionHostOptions["approvals"] & Partial<Pick<ApprovalBroker, "request">>;
  /** The engine's titles of code sessions (§9.5 "Titles"): the session host titles one after a turn of it ends. */
  titles?: DurableSessionHostOptions["titles"];
  /** The connectors' long work (`runtime-sdk/turn-loop/connector-tasks.ts`): its questions' answers, and its go-ahead once the sessions are up. */
  connectorTasks?: Pick<ConnectorTasks, "answer" | "restore">;
  /** A session's reply-file checks (`sessions/reply-files.ts`), for its pictures and `send_file` entries. */
  replyFiles?: DurableSessionHostOptions["replyFiles"];
  /** The app window can list a local bot folder only with its session fence and personal read rules. */
  homeReads?: SessionsMethodsDeps["homeReads"];
  /** The reply-file door's re-check (`session.replyFile`): why THIS session may not read a listed file now. */
  replyRefusal?: (sessionId: string, realPath: string) => Promise<string | undefined>;
  /** Whether a window of MOSS Code is connected now: without one a private chat is deleted after a minute (`deletion/private-chats.ts`). */
  codeWindowOpen?: () => boolean;
  /** The library's kept files (`sessions/kept-files/`). */
  keptFiles?: SessionsMethodsDeps["keptFiles"];
  /** The person's session icons, the one store the daemon also gives the settings sync. */
  icons?: DurableSessionHostOptions["icons"];
  /** What the person says about their projects, the one store the daemon also gives its sync. */
  projects?: DurableSessionHostOptions["projects"];
  /** The provider check for bots' plugin-chosen models (provider-consent.ts); by default one over this side's grants,
   *  which refuses a plugin's provider when there's no broker to ask. A test's seam. */
  providerConsent?: BotProviderConsent;
  /** The compaction numbers for a session on its bot's model (undefined before the bots are up); the spec's defaults otherwise. */
  compaction?: (view: SessionView, model: string | undefined) => CompactionPolicy | undefined;
  defaultModel: BotServiceOptions["defaultModel"];
  hasKeyFor?: BotServiceOptions["hasKeyFor"];
  modelOffer?: BotServiceOptions["modelOffer"];
  movedOn?: BotServiceOptions["movedOn"];
  refreshModels?: BotServiceOptions["refreshModels"];
  bundledChoice?: BotServiceOptions["bundledChoice"];
  assetUrl?: BotServiceOptions["assetUrl"];
  warn?: (message: string) => void;
  /** A line for the engine's log that warns of nothing: a bot's turn in numbers. */
  log?: (message: string) => void;
}

/** What the daemon gives the composer's offers beyond the bot side's own: the model list of a session and the plugins' commands. */
export type ComposerSources = Pick<ComposerOffersDeps, "models" | "commands">;

export interface BotSide {
  gate: BotGate;
  host: DurableSessionHost;
  compaction: CacheTimedCompaction;
  bots: BotService;
  privateChats: PrivateChats;
  /** Lane K's agents, when the daemon gave them. */
  agents?: AgentsHandle;
  /** This computer's routine engine, when routines were given. */
  routines?: RoutineEngine;
  /** Its webhooks' way in, when an ingress was given. */
  ingress?: WebhookIngress;
  /** The one `SessionGrants` of this computer (R10: what the user allowed one session, such as driving their own
   *  browser partition), over this side's host and the approval broker; present when `approvals` can `request`.
   *  The daemon hands this same instance to the browser (`personsBrowserGrants(side.grants)`), so a grant the user
   *  gave is the one every reader sees. */
  grants?: SessionGrants;
  /** The bots' `AskUserQuestion`s (questions.ts): the daemon wraps each session's `canUseTool` with
   *  `questions.canUseTool`, and `session.answer` resolves them. */
  questions: BotQuestions;
  /** Whether a session's running turn is one the bot began by itself (unasked.ts). */
  unasked(sessionId: string): boolean;
  /** Whether it may spend nothing of the person's (the same). */
  spendsNothing(sessionId: string): boolean;
  /** `SendMessage` and `ListAgents` for one bot's session (or an agent's, through the bridge), with K's agent rows. */
  tools(sessionId: string): CoreToolDef[];
  /** Lane D's sessions methods, with K's `setAgentModel`. */
  methods(deps: Pick<SessionsMethodsDeps, "localDevice"> & Partial<Pick<SessionsMethodsDeps, "clock" | "phoneMay" | "stageLimits" | "there" | "sentThere">> & { composer?: ComposerSources; deletion?: Pick<SessionDeletionMethodsDeps, "there" | "gone" | "placed" | "putAway" | "phoneDeleteThere" | "phoneDeleted"> }): Record<string, MethodHandler>;
  /** The person deleted a session this computer keeps, on another of theirs (`deleteKeptHere`). */
  deleteKept(id: string): Promise<{ ok: true }>;
  /** Lets go of this environment's copies of sessions another one keeps (`PutAway`). */
  letGoOfCopies(ids: readonly string[]): Promise<void>;
  /** A key or a sign-in changed (own-work.ts: a bot still to begin asks for its model again). */
  modelsChanged(): void;
  /** Starts the bots (`BotService.start`). */
  start(restored?: () => void): Promise<void>;
  /** Detaches everything, leaving it dormant on disk (a shutdown). */
  close(): Promise<void>;
}

/** `PluginInstall` with records as the bots' source: a folder whose manifest brings a bot (`contributes.bot`, in it or in
 *  a child) is refused, and the bot is told to use `MakeBot`. Anything it can't read goes to the tool as it is. */
export function refuseBotPlugins(tool: CoreToolDef, workshop: Pick<PluginWorkshop, "resolveFolder">, caller: { bot: string; sessionId: string }): CoreToolDef {
  return {
    ...tool,
    run: async (input) => {
      const folder = (input as { folder?: unknown } | null)?.folder;
      if (typeof folder === "string") {
        let real: string | undefined;
        try { real = workshop.resolveFolder(caller, folder); } catch { real = undefined; }
        if (real !== undefined && bringsBot(real)) {
          return { text: `PluginInstall was refused: that plugin brings a bot, and bots aren't plugins any more. Make a bot with ${MAKE_BOT_TOOL} instead (its name, instructions and face), behind the person's card.`, isError: true };
        }
      }
      return tool.run(input);
    },
  };
}

/** Whether a plugin folder's manifest (or a child's, one level of `plugins/`) contributes a bot. */
function bringsBot(folder: string): boolean {
  const has = (dir: string) => {
    for (const name of ["moss.json", OLD_PLUGIN_MANIFEST]) {
      try {
        const m = JSON.parse(readFileSync(join(dir, name), "utf8")) as { contributes?: { bot?: unknown } };
        if (m?.contributes?.bot !== undefined) return true;
      } catch { /* not this one */ }
    }
    return false;
  };
  if (has(folder)) return true;
  try {
    return readdirSync(join(folder, "plugins"), { withFileTypes: true }).some((d) => d.isDirectory() && has(join(folder, "plugins", d.name)));
  } catch {
    return false;
  }
}

/** The plugins with an active `triggers` entry of a type (an entry is keyed by its `type`). */
export function triggerOwnersFrom(registry: Pick<PluginRegistry, "entries">): (type: string) => string[] {
  return (type) => registry.entries("triggers")
    .filter((c) => c.state === "active" && (c.entryId === type || (c.value as { type?: unknown }).type === type))
    .map((c) => c.pluginId);
}

/** The core record in a sending session's own log of a message it sent that waits for another computer (the outbox's
 *  `onState`): `{ state: "waiting", computer, toSession, delivery }`, then `taken` or `not_delivered` with `why`. Core-only: never sent to clients
 *  (the person's signal is the "Not delivered" notice and the SendMessage result). */
export const OUTBOUND_DELIVERY_EVENT = "outbound_delivery";

/** The label of an agent's report carried as the engine's notice (`placedAgentReport`): the outbox holds it as a report. */
export { AGENT_REPORT_LABEL };

/** An agent's report (the engine's own delivery) for its bot's conversation on another computer, when this computer keeps the
 *  agent's session but another computer runs the agent (agents/remote.ts): no computer but this one holds a record of that
 *  agent, so the one running the bot now can't judge it as the agent's, and would never take it. It goes as this engine's
 *  notice instead (a notice is never the person's, and is taken by the computer running the session), the report's words
 *  framed as data, with the same delivery id, so it still lands once. Undefined for any other delivery. */
export function placedAgentReport(host: Pick<DurableSessionHost, "get" | "runsElsewhere">, computer: string, input: DeliveredInput, meta: { deliveryId?: string; engine?: boolean } | undefined): DeliveredInput | undefined {
  if (meta?.engine !== true || input.from !== "task-notification") return undefined;
  const agent = host.get(input.agent);
  // A copy's task that ended after its bot had moved: the environment that runs the bot now knows that session as no agent's.
  if (agent !== undefined && isForkedTask(agent) && !host.runsElsewhere(agent.id)) {
    const text = formatTurnInput(input, "bot", undefined, () => ({ title: agent.title, environment: computer }));
    return { from: "notice", label: AGENT_REPORT_LABEL, text, ...(meta.deliveryId === undefined ? {} : { deliveryId: meta.deliveryId }) } as DeliveredInput;
  }
  if (agent === undefined || agent.kind === "bot" || agent.computer.toLowerCase() === computer.toLowerCase() || host.runsElsewhere(agent.id)) return undefined;
  const tokens = input.usage === undefined ? "" : `, ${input.usage.inputTokens} tokens in, ${input.usage.outputTokens} out`;
  const text = `${TASK_NOTIFICATION_FRAME}\nThe report of your agent ${agent.title === undefined ? agent.id : `${agent.title} (${agent.id})`}, which ran on ${agent.computer} (${input.backend}): ${input.stopReason}${tokens}. Its transcript is kept on ${computer}, at ${input.transcript}.\n\n${input.text}`;
  return { from: "notice", label: AGENT_REPORT_LABEL, text, ...(meta.deliveryId === undefined ? {} : { deliveryId: meta.deliveryId }) } as DeliveredInput;
}

/** The label of a placed agent's own message carried as the engine's notice (`placedAgentMessage`). */
export const AGENT_MESSAGE_LABEL = "Message from your agent";

/** An agent's `SendMessage` to its own bot, when this computer keeps the agent's session but another computer runs the agent and the
 *  bot's conversation runs on a third: that third computer has no record of the agent and couldn't confirm the sender, so it goes
 *  as this engine's notice (as `placedAgentReport` does), the words framed as data, the delivery id kept so it lands once.
 *  Undefined for any other delivery (a session this computer runs sends unchanged). */
export function placedAgentMessage(host: Pick<DurableSessionHost, "get" | "runsElsewhere">, computer: string, input: DeliveredInput, meta: { deliveryId?: string } | undefined): DeliveredInput | undefined {
  if (input.from !== "agent") return undefined;
  const agent = host.get(input.agent);
  if (agent === undefined || agent.kind === "bot" || agent.computer.toLowerCase() === computer.toLowerCase() || host.runsElsewhere(agent.id)) return undefined;
  const id = meta?.deliveryId ?? (input as { deliveryId?: string }).deliveryId;
  const text = `${TASK_NOTIFICATION_FRAME}\nA message from your agent ${agent.title === undefined ? agent.id : `${agent.title} (${agent.id})`}, which runs on ${agent.computer}:\n\n${input.text}`;
  return { from: "notice", label: AGENT_MESSAGE_LABEL, text, ...(id === undefined ? {} : { deliveryId: id }) } as DeliveredInput;
}

/** The outbox's hooks into this side's host (links/outbox.ts): where a waiting delivery's session runs now (a bot's
 *  conversation follows the lease, here included), this host for one that runs here now, which bot's session sent a
 *  delivery (for "that bot messaged it first"), and a note in the sending session when what it was told waits won't
 *  arrive. */
export function outboxHooks(host: DurableSessionHost, main: MainComputer, computer: string, warn?: (line: string) => void, undelivered?: (sender: string, session: string) => void): OutboxHooks {
  return {
    route: (session) => {
      const v = host.get(session);
      if (v === undefined) return undefined;
      if (v.kind === "bot") {
        if (main.runsHere()) return { here: true };
        const runner = main.runner();
        // This computer holds the lease but can't act on it yet (right after a wake): never a call to itself. Its own host
        // answers `bot_asleep` until then (`forward`'s guard), and the entry waits.
        if (runner !== undefined && runner.toLowerCase() === computer.toLowerCase()) return { here: true };
        return runner === undefined ? undefined : { computer: runner };
      }
      return v.computer === computer ? { here: true } : { computer: v.computer };
    },
    local: { deliver: (session, input) => host.deliver(session, input), stop: (session, reason) => host.stop(session, reason) },
    writerOf: (input) => {
      if (input.from !== "bot" && input.from !== "session") return undefined;
      const v = host.get(input.session);
      return v?.bot !== undefined && (v.kind === "bot" || v.kind === "side-thread") ? v.bot : undefined;
    },
    onState: (entry, state) => {
      if (entry.kind !== "deliver") return;
      const sender = senderOfInput(entry.input);
      const v = sender === undefined ? undefined : host.get(sender);
      // Only in a sending session this computer runs, never in a copy of one another computer runs.
      if (sender === undefined || v === undefined || v.status === "stopped" || v.status === "failed") return;
      if (v.kind === "bot" ? !main.runsHere() : host.runsElsewhere(sender)) return;
      host.recordCore(sender, { type: OUTBOUND_DELIVERY_EVENT, ...state, toSession: entry.session, delivery: entry.id });
    },
    onUndeliverable: function undeliverable(entry, reason): void {
      if (entry.kind !== "deliver") return;
      const i = entry.input;
      // Whoever sent it can't be read now: it hears of it once it can be.
      const from = senderOfInput(i), of = i.from === "task-notification" ? host.get(i.agent)?.bot : undefined;
      const unread = [...(from === undefined ? [] : [from]), ...(of === undefined ? [] : [mainSessionIdFor(of)])].find((id) => host.unsure(id));
      if (unread !== undefined) return host.whenRead(unread, () => undeliverable(entry, reason));
      // An agent's report that won't reach the session it was for goes to its bot's main conversation, as the host's owed
      // report does when that session has ended (the host counted it delivered once the outbox held it). Never dropped
      // while the bot's conversation can take it.
      if (i.from === "task-notification") {
        const bot = host.get(i.agent)?.bot;
        const to = bot === undefined ? undefined : mainSessionIdFor(bot);
        if (to === undefined || to === entry.session || host.get(to) === undefined) {
          warn?.(`the report of ${i.agent} didn't reach ${entry.session} on ${entry.computer} (${reason}), and has nowhere else to go`);
          return;
        }
        host.deliver(to, { ...i, deliveryId: `${ENGINE_DELIVERY_PREFIX}redirect:${entry.id}`.slice(0, DELIVERY_ID_MAX) } as DeliveredInput, { engine: true })
          .catch((err: unknown) => warn?.(`the report of ${i.agent} didn't reach ${to} either: ${err instanceof Error ? err.message : String(err)}`));
        return;
      }
      const sender = i.from === "bot" || i.from === "session" ? i.session : i.from === "agent" ? i.agent : undefined;
      const v = sender === undefined ? undefined : host.get(sender);
      if (sender === undefined || v === undefined || v.status === "stopped" || v.status === "failed") return;
      undelivered?.(sender, entry.session);
      // The host's own words for a message that wasn't delivered (one wording for every cause), as a notice: the sender
      // hears it at once. Taken once by its id.
      host.deliver(sender, {
        from: "notice", label: NOT_DELIVERED_LABEL,
        text: notDeliveredText(`${entry.session} on ${entry.computer}`, reason.replace(/[.\s]+$/, "").slice(0, 2_000)),
        deliveryId: `undelivered-${entry.id}`.slice(0, DELIVERY_ID_MAX),
      }).catch((err: unknown) => warn?.(`the note that a message to ${entry.session} wasn't delivered didn't reach ${sender}: ${err instanceof Error ? err.message : String(err)}`));
    },
  };
}

export function createBotSide(o: BotSideOptions): BotSide {
  const main = o.main ?? soleComputer(o.computer);
  /** What the sessions' methods ask to be stopped when the bot side closes (the file door's sweep timer). */
  const closers: (() => void)[] = [];
  const gate = new BotGate({ home: o.home, main, ...(o.warn === undefined ? {} : { warn: o.warn }) });
  const relay = o.relay;
  const updates = o.updateGate;
  // The bot service, once it exists (it is made over this host): whether a bot let go of its conversation for good.
  let letGo: ((bot: string) => boolean) | undefined;
  const host: DurableSessionHost = new DurableSessionHost({
    home: o.home, clock: o.clock, computer: o.computer, epoch: () => main.epoch(), ...(o.others === undefined ? {} : { others: o.others }),
    // Archived or removed, not only switched off (bots/service.ts `letGo`): before the service exists, as before it.
    botLetGo: (bot) => letGo === undefined || letGo(bot),
    forkReport: (id, text, goesOn) => (botsUp === undefined ? (goesOn ? undefined : text) : botsUp.forkReport(id, text, goesOn)),
    ...(o.titles === undefined ? {} : { titles: o.titles }),
    ...(o.replyFiles === undefined ? {} : { replyFiles: o.replyFiles }),
    ...(o.icons === undefined ? {} : { icons: o.icons }),
    ...(o.projects === undefined ? {} : { projects: o.projects }),
    ...(o.log === undefined ? {} : { log: o.log }),
    // An update's restart holds every turn (lane M's gate); what waits starts on its reopen, below.
    // No internet: what waits for the connection isn't started again before it is back, or the local model may answer.
    mayStart: (view) => gate.mayStart(view) && turnMayStart(updates) && o.offline?.mayStart(view.id) !== false,
    ...(o.offline?.waits === undefined ? {} : { waits: (view) => o.offline!.waits!(view.id) }),
    ...(o.offline?.tryNow === undefined ? {} : { tryNow: (view) => o.offline!.tryNow!(view.id) }),
    // A bot's conversation lives on the runner: what arrives here for it goes there (review S1).
    runsHere: () => main.runsHere(),
    ...(relay === undefined ? {} : {
      // What arrives here for a session another computer runs goes there, through the outbox (links/outbox.ts): a bot's
      // main conversation to the computer running the bots (the lease), any other session to the computer its view
      // names (it never moves).
      // The host's delivery id (in the input, or beside it) goes with it: the outbox keeps it on every try and the
      // receiving host takes the delivery once by it.
      forward: (view: SessionView, input: DeliveredInput, meta?: { deliveryId?: string; engine?: boolean }) => {
        const sent: DeliveredInput = meta?.deliveryId === undefined ? input : { ...input, deliveryId: meta.deliveryId };
        if (view.kind === "bot") {
          // A ping waits in the outbox for the environment that ran it last, while none is known to run the bots now; `outboxHooks`' route follows them.
          const runner = main.runner() ?? (input.from === "notice" && input.ping !== undefined ? view.computer : undefined);
          if (runner === undefined || runner === o.computer) throw new ContractError("bot_asleep", `no environment runs ${view.bot ?? view.id}'s conversation now`);
          // The report of an agent this computer keeps but another runs goes as the engine's notice (`placedAgentReport`).
          return relay.deliver(runner, view.id, placedAgentReport(host, o.computer, input, meta) ?? placedAgentMessage(host, o.computer, input, meta) ?? sent);
        }
        if (view.computer === o.computer) throw new ContractError("closed", `session ${view.id} isn't running on this environment`);
        // An agent this computer keeps for one of its bots, run on another computer (its view names that computer), has no
        // copy anywhere else: the computer running it vouches for it from its own record (links/bot-relay.ts `peerAgents`),
        // but a third computer can't confirm it sent the message: said at once, holding nothing back.
        const sender = senderOfInput(input);
        const from = sender === undefined ? undefined : host.get(sender);
        if (from !== undefined && from.computer !== o.computer && !host.runsElsewhere(from.id) && from.kind !== "bot" && from.computer.toLowerCase() !== view.computer.toLowerCase()) {
          throw new ContractError("refused", `${view.computer} can't confirm the session that sent it (${from.id} runs its agent on ${from.computer} for this environment)`);
        }
        return relay.deliver(view.computer, view.id, sent);
      },
      // `TaskStop` (or a session's end) on a copy here: the computer running it stops it. Until that computer answers,
      // nothing is stopped; one that stays out of reach through the outbox's window is refused, saying the session may
      // still be running there (links/outbox.ts `notDeliveredOff`). Nothing waits for it.
      ...(relay.stop === undefined ? {} : {
        // The copy's length goes with it: the other computer refuses the stop if the person wrote to the session since.
        forwardStop: async (view: SessionView, reason: string) => {
          const r = await relay.stop!(view.computer, view.id, reason, { seenSeq: host.length(view.id) });
          if (!r.stopped) {
            // Its answer didn't come in time (the receiver asked for it again): not stopped yet, and said so.
            throw new ContractError("timeout", `Not confirmed: ${r.waitingFor ?? view.computer} hasn't taken the stop yet, so ${view.id} may still be running there`, { computer: r.waitingFor ?? view.computer, notDelivered: true });
          }
        },
      }),
    }),
    ...(o.approvals === undefined ? {} : { approvals: o.approvals }), ...(o.warn === undefined ? {} : { warn: o.warn }),
  });
  relay?.attach?.(outboxHooks(host, main, o.computer, o.warn, (sender, session) => o.notices?.()?.undelivered(sender, session)));
  // The lease moved (here, or away): what waits for a bot's conversation goes now, before a sender's later message can
  // land first, never only at the next backoff.
  const offRunnerKick = relay?.flush === undefined ? undefined : main.watch(() => relay.flush!());
  const levelOf = o.levelOf ?? (() => undefined);
  const botAt = (computer: string, routine?: Level): Level => {
    if (!o.botLevelOf) return botLevel(levelOf(computer), routine);
    const current = o.botLevelOf(computer);
    return current === "automatic" || current === "ask-risky" ? botLevel(current, routine) : "read-only";
  };
  const agents = o.agents?.({ host, levelOf });
  const hooks = agents?.sessionHooks();
  let botsUp: BotService | undefined;
  const modelOf = (view: SessionView): string | undefined => (view.bot !== undefined && botsUp?.has(view.bot) === true ? botsUp.effective(view.bot).model : undefined);
  const compaction = new CacheTimedCompaction({
    host, clock: o.clock, ...(o.compaction === undefined ? {} : { policy: (view: SessionView) => o.compaction!(view, modelOf(view)) }), ...(o.warn === undefined ? {} : { warn: o.warn }),
  });
  // The computer's one SessionGrants, over this host and the broker; also what a bot's plugin-chosen provider asks with.
  const grants = o.approvals?.request === undefined ? undefined : new SessionGrants({ host, approvals: { request: o.approvals.request.bind(o.approvals) } });
  // Bots as engine data (lane BT), with records as the source: the store, holding back the ids of plugin bots the move
  // hasn't moved yet.
  const source = o.botSource ?? botSource();
  let records: BotRecordStore | undefined;
  // The bots' characters, for the person's phones.
  const figures = o.pillTargets === undefined ? undefined
    : new BotFigures({ registry: o.registry, host: o.pillTargets, home: o.home, changed: (id) => records?.looksAnew(id), ...(o.warn ? { log: o.warn } : {}) });
  if (source === "records") {
    const store: BotRecordStore = new BotRecordStore({
      home: o.home, clock: o.clock,
      // Held: the pre-split bots the move hasn't moved yet (move.ts), and every installed plugin's top-level id (lane MC: a plugin's
      // `own-bot` parts serve the bot of its own id, so a new bot never takes an installed plugin's id).
      reserved: () => [...pendingPluginBots(o.registry, o.home, (id) => store.has(id), store.journal()), ...o.registry.list().map((r) => topPluginIdOf(r.id))],
      ...(o.pluginSettings === undefined ? {} : { pluginSettings: o.pluginSettings }),
      ...(o.warn === undefined ? {} : { warn: o.warn }),
      looksMayHaveChanged: () => figures?.mayHaveChanged(),
    });
    records = store;
    // A bots' folder the drive couldn't list is looked at again until it can be.
    let again: ReturnType<typeof o.clock.setTimeout> | undefined;
    const look = (): void => { again = store.unlisted ? o.clock.setTimeout(() => { store.lookAgain(); look(); }, BOTS_AGAIN_MS) : undefined; };
    look();
    closers.push(() => { if (again !== undefined) o.clock.clearTimeout(again); });
  }
  // `own-bot` with bots as records: a plugin's own-bot parts reach only a bot its record says was moved from it. The
  // default bot (Alpha) keeps her old plugin's stage until lane MC2 makes her figure a pack (the controller's ruling).
  const offOwnership = records === undefined ? undefined : registerBotOwnership((bot) => {
    const rec = records!.record(bot);
    if (rec === undefined) return { known: false };
    if (rec.madeBy.kind === "move") return { known: true, plugin: rec.madeBy.plugin };
    // Hers while the plugin serving her room tools is MOSS's own bundled `alpha`: another plugin that takes the id after
    // hers is gone is not her plugin and gets nothing of her.
    if (rec.madeBy.kind === "default" && rec.id === DEFAULT_BOT_ID) return o.registry.get(DEFAULT_BOT_ID)?.source === "bundled" ? { known: true, plugin: DEFAULT_BOT_ID } : { known: true };
    return { known: true };
  });
  const bots = new BotService({
    source, ...(records === undefined ? {} : { records }), ...(o.defaultBot === undefined ? {} : { defaultBot: o.defaultBot }),
    home: o.home, computer: o.computer, registry: o.registry, host, gate, drivers: o.drivers, clock: o.clock,
    botLevel: botAt,
    ...(o.canMount === undefined ? {} : { canMount: o.canMount }),
    ...(o.shellMode === undefined ? {} : { shellMode: o.shellMode }),
    providerConsent: o.providerConsent ?? new BotProviderConsent(grants === undefined ? {} : { grants }),
    defaultModel: o.defaultModel, cacheCold: (id) => compaction.cacheCold(id), copyReads: (id) => compaction.reading(id),
    nearlyFull: (id, model) => { const w = rowForTag(model)?.contextWindow?.value; return w !== undefined && compaction.contextOf(id) > COPY_FULL * w; },
    ...(o.relay === undefined ? {} : { relay: o.relay }),
    ...(hooks !== undefined ? { reattach: (views: SessionView[]) => hooks.reattach(views) } : o.reattach === undefined ? {} : { reattach: o.reattach }),
    ...(o.userHome === undefined ? {} : { userHome: o.userHome }),
    ...(o.hasKeyFor === undefined ? {} : { hasKeyFor: o.hasKeyFor }),
    ...(o.modelOffer === undefined ? {} : { modelOffer: o.modelOffer }),
    ...(o.movedOn === undefined ? {} : { movedOn: o.movedOn }),
    ...(o.refreshModels === undefined ? {} : { refreshModels: o.refreshModels }),
    ...(o.bundledChoice === undefined ? {} : { bundledChoice: o.bundledChoice }),
    ...(o.assetUrl === undefined ? {} : { assetUrl: o.assetUrl }),
    ...(o.warn === undefined ? {} : { warn: o.warn }),
    ...(o.ownWork === undefined || o.routines === undefined ? {} : { opened: async (id: string) => (await ownWork?.opened(id)) ?? "no" as const }),
  });
  letGo = (bot) => bots.letGo(bot);
  botsUp = bots;
  const computerLevel = (): Level => botAt(o.computer);
  let ingress: WebhookIngress | undefined;
  const made = new RoutinesMade(host);
  const routines: RoutineEngine | undefined = o.routines === undefined ? undefined : new RoutineEngine({
    home: o.home, computer: o.computer, clock: o.clock, computerLevel, botLevelKnown: () => computerLevel() !== "read-only",
    bots: {
      archived: () => records?.archived().map((bot) => bot.id) ?? [],
      has: (id) => bots.has(id), runSideThread: (id, run) => bots.runSideThread(id, run), wake: (id, w) => bots.wake(id, w), onEvent: (fn) => bots.onEvent(fn),
    },
    // Every reason that holds for all of a bot's routines alike; a new one goes here, and has its words in `routines/not-run.ts`.
    cannot: async (id) => {
      if (gate.paused) return "bots";
      const { model } = bots.effective(id), net = o.offline?.routines;
      if (o.ownWork?.usedUp?.(model) === true || await ownWork?.planUsedUp(model) === true) return "plan";
      return net !== undefined && !net.local() && await net.none(id) ? "internet" : undefined;
    },
    mayRunOwn: async (id) => (await ownWork?.mayRunOwn(id)) ?? true,
    madeAt: (bot, id) => { let main: string; try { main = bots.mainSession(bot); } catch { return undefined; } return made.at(main, id); },
    ownOff: (id) => (setsOwnRoutines(records?.get(id)) ? undefined : OWN_OFF()),
    ...(o.routines.userTimeZone === undefined ? {} : { userTimeZone: o.routines.userTimeZone }),
    ...(o.routines.secrets === undefined ? {} : { secrets: o.routines.secrets }),
    ...(o.routines.webhookBase === undefined ? {} : { webhookBase: o.routines.webhookBase }),
    ...(o.routines.pluginTriggers === undefined ? {} : { pluginTriggers: o.routines.pluginTriggers }),
    ...(o.routines.triggers === undefined ? {} : { triggerOwners: triggerOwnersFrom(o.routines.triggers) }),
    ...(o.routines.watchFiles === undefined ? {} : { watchFiles: o.routines.watchFiles }),
    ...(o.routines.watchSleep === undefined ? {} : { watchSleep: o.routines.watchSleep }),
    ...(o.routines.ingress === undefined ? {} : { registerWebhook: (id: string, key: string, name?: string): Promise<string> => ingress!.register(id, key, name) }),
    // Read from the registry at each use: an active `webhook` trigger type (moss/trigger-webhook's) and, where the
    // ingress runs, an active `webhook.ingress` entry. Neither is hardcoded: a plugin listed as not available has none.
    webhooksAvailable: () => {
      // Only the bundled tree's trigger counts (validation refuses a `webhook` trigger anywhere else; this holds for a
      // record from before that rule too).
      if (o.routines?.triggers !== undefined && !triggerOwnersFrom(o.routines.triggers)("webhook").some((id) => topPluginIdOf(id) === BUNDLED_ROOT_PLUGIN)) return false;
      return ingress === undefined || ingress.available();
    },
    ...(o.warn === undefined ? {} : { warn: o.warn }),
  });
  ingress = routines === undefined || o.routines?.ingress === undefined ? undefined : new WebhookIngress({
    registry: o.routines.ingress.registry, host: o.routines.ingress.host, engine: routines, clock: o.clock, ...(o.warn === undefined ? {} : { warn: o.warn }),
  });
  let ownWork: OwnWork | undefined;
  if (o.ownWork !== undefined && routines !== undefined && records !== undefined) {
    ownWork = new OwnWork({
      home: o.home, clock: o.clock, times: routines, host, ...o.ownWork, ...(o.warn === undefined ? {} : { warn: o.warn }), ...(o.routines?.userTimeZone ? { timeZone: o.routines.userTimeZone } : {}),
      bots: {
        list: () => records.list(), modelOf: (id) => bots.effective(id).model, mainSession: (id) => bots.mainSession(id),
      },
      mayRun: () => gate.runsBots() && !gate.paused,
      canReach: async (id) => {
        const { model } = bots.effective(id), offer = o.modelOffer?.(model);
        // A day that is used up is no refusal there, the turn would wait for midnight: no first words begin like that.
        if (o.ownWork?.usedUp?.(model) === true) return false;
        if (model === "" || isLocalModel(model) || offer === "absent" || offer === "not-running" || o.hasKeyFor?.(model) === false) return false;
        const row = rowForTag(model);
        if (row !== undefined && toolsRefusedFor(row)) return false;
        return (await o.offline?.routines?.none(id)) !== true;
      },
    });
    bots.onEvent((e) => { if (e.type === "bot_removed") ownWork!.gone(e.id); else if (e.type === "bot_changed" || e.type === "bot_record_changed") ownWork!.bot(e.bot.id); });
  }
  const questions = botQuestions({ host, ...(o.warn === undefined ? {} : { warn: o.warn }) });
  // Held by an update's restart: started again as the gate reopens.
  const offReopen = updates?.onReopen(() => host.resume());
  // The turns running here keep an update waiting (lane M's busy registry).
  // Counted apart, so an app can say who it waits for: the bots in their conversations, and the coding agents (a bot's own among them).
  const running = (bots: boolean): number => host.list({ private: true }).filter((v) => (v.kind === "bot" || v.kind === "side-thread") === bots && host.turnOrigin(v.id) !== undefined).length;
  const offBusy = updates?.register({ name: "bot-turns", count: () => running(true) });
  const offAgentsBusy = updates?.register({ name: "agent-turns", count: () => running(false) });
  // So do the bots' questions still waiting for an answer: a restart would drop them.
  const offQuestions = updates?.register({ name: "bot-questions", count: () => questions.broker.pendingCount() });
  const routineTool = routines === undefined || o.routines === undefined ? undefined : {
    routines, ...(o.routines.userTimeZone ? { timeZone: o.routines.userTimeZone } : {}), level: computerLevel, ...(o.routines?.elsewhere === undefined ? {} : { elsewhere: o.routines.elsewhere }),
    copyCost: (bot: string, spec: WhenSpec) => {
      const mine = bots.effective(bot).model, stated = rowForTag(mine)?.pricing?.value, p = stated && pricingAt(stated);
      return copyCostLine({
        chat: compaction.contextOf(bots.mainSession(bot)), spec, lifeMs: cacheLifeMs(mine),
        ...(p?.inputPerMTokUsd === undefined || p.cacheReadPerMTokUsd === undefined ? {} : { prices: { input: p.inputPerMTokUsd, output: p.outputPerMTokUsd ?? 0, cacheRead: p.cacheReadPerMTokUsd, ...(p.cacheWritePerMTokUsd === undefined ? {} : { cacheWrite: p.cacheWritePerMTokUsd }) } }),
      });
    },
    mayOwn: (bot: string) => setsOwnRoutines(records?.get(bot)),
  };
  // Lane J's terminals close with their session.
  const ended = new Set<string>();
  const offEnded = o.onSessionEnded === undefined ? undefined : host.watch((view) => {
    if ((view.status !== "stopped" && view.status !== "failed") || ended.has(view.id)) return;
    ended.add(view.id);
    try {
      o.onSessionEnded!(view.id);
    } catch (err) {
      o.warn?.(`closing ${view.id}'s terminals failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, { private: true });
  let deletion: SessionDeletionMethodsDeps | undefined;
  const clearUnwanted = async (): Promise<void> => {
    await privateChats.clearLeft();
    await clearDeleted({ home: o.home, host, bots, now: () => o.clock.now(), openCard: deletionCards(o.approvals), files: deletionFiles(o.home), ...(o.warn ? { log: o.warn } : {}) });
  };
  const privateChats = new PrivateChats({ home: o.home, host, bots, clock: o.clock, windowOpen: o.codeWindowOpen ?? (() => false), files: deletionFiles(o.home), ...(o.warn ? { log: o.warn } : {}) });
  return {
    gate, host, compaction, bots, privateChats,
    ...(agents === undefined ? {} : { agents }),
    ...(routines === undefined ? {} : { routines }),
    ...(ingress === undefined ? {} : { ingress }),
    ...(grants === undefined ? {} : { grants }),
    questions,
    tools: (sessionId) => {
      const defs = botToolDefs({ host, bots, ...(o.environments === undefined ? {} : { environments: o.environments }), ...(hooks === undefined ? {} : { agents: hooks.agents }), ...(o.notices === undefined ? {} : { notices: o.notices }), ...(o.contacts === undefined ? {} : { contacts: o.contacts }) }, sessionId);
      const bot = host.callerOf(sessionId).bot;
      if (routineTool !== undefined && bot !== undefined && host.get(sessionId)?.kind !== "agent") defs.push(...routineToolDefs(routineTool, { bot, level: () => bots.runLevel(sessionId), unasked: () => host.spendsNothing(sessionId) }));
      // A copy of the conversation has it too, as it has all of its tools; a run that knows nothing of the conversation has no use for one.
      if (bot !== undefined && (host.get(sessionId)?.kind === "bot" || bots.isCopy(sessionId))) defs.push(forkToolDef(bots, sessionId));
      // The plugin workshop's tools: a bot's own sessions (its conversation and side threads), never an agent's.
      if (o.workshop !== undefined && bot !== undefined && host.get(sessionId)?.kind !== "agent") {
        const shop = workshopToolDefs(o.workshop, { bot, sessionId });
        // Bots as engine data (lane BT, R5): a bot builds a bot with MakeBot, never as a plugin; a plugin folder that
        // brings a bot isn't installed.
        defs.push(...(records === undefined ? shop : shop.map((t) => (t.name !== "PluginInstall" ? t : refuseBotPlugins(t, o.workshop!, { bot, sessionId })))));
      }
      // A look at this computer's app, for the same sessions (the bot builds and fixes what the user sees).
      if (o.appScreenshot !== undefined && bot !== undefined && host.get(sessionId)?.kind !== "agent") defs.push(appScreenshotToolDef(o.appScreenshot, { bot }));
      // Bots as engine data (lane BT): `MakeBot` and `EditBot` in a record bot's own sessions.
      if (records !== undefined && bot !== undefined && records.has(bot) && host.get(sessionId)?.kind !== "agent") {
        defs.push(...recordToolDefs({
          bots, host, ...(o.approvals?.request === undefined ? {} : { approvals: { request: o.approvals.request.bind(o.approvals) } }),
          // A local server's model takes no key: set up while its server isn't known silent (2026-11-24).
          setUp: (model) => {
            const offer = o.modelOffer?.(model);
            if (offer === "absent" || offer === "not-running") return false;
            return localModelOffer(activeCatalog(), model) === "offered" || (o.hasKeyFor?.(model) ?? true);
          },
          ...(o.refreshModels === undefined ? {} : { refreshModels: o.refreshModels }),
          ...(o.settingsList === undefined ? {} : { settings: o.settingsList }),
          nameOf: (kind, id) => {
            const n = kind === "bot" ? records.get(id)?.name : kind === "plugin" ? o.registry.get(id)?.name : host.get(id)?.title;
            return (typeof n === "string" ? n.trim() : n?.en) || undefined;
          },
          unavailable: (model) => (o.modelOffer?.(model) === "not-running" ? notRunningReason(model) : undefined),
        }, sessionId));
      }
      return defs;
    },
    letGoOfCopies: async (ids) => { if (deletion !== undefined) await letGoOfCopies(deletion, ids); },
    deleteKept: async (id) => { if (deletion === undefined) throw new ContractError("refused", "This environment isn't ready yet. Try again in a moment."); return deleteKeptHere(deletion, id); },
    methods: (deps) => {
      const sessions = sessionsMethods({
        ...(deps.composer ? { composerModels: deps.composer.models } : {}),
        home: o.home, computer: o.computer, bots, host, clock: deps.clock ?? o.clock, localDevice: deps.localDevice,
        ...(updates === undefined ? {} : { updateGate: updates }),
        ...(hooks?.pluginsSwitched === undefined ? {} : { pluginsSwitched: (id: string) => hooks.pluginsSwitched!(id) }),
        ...(hooks === undefined ? {} : { setAgentModel: (id: string, model: string, effort?: string) => hooks.setAgentModel(id, model, effort), ...(hooks.agentOffers === undefined ? {} : { agentOffers: (id: string) => hooks.agentOffers!(id) }), ...(hooks.setAgentFolder === undefined ? {} : { setAgentFolder: (id: string, folder: string, on: boolean) => hooks.setAgentFolder!(id, folder, on) }), ...(hooks.changeAgentFolder === undefined ? {} : { changeAgentFolder: (id: string, folder: string) => hooks.changeAgentFolder!(id, folder) }), ...(hooks.setAgentStyle === undefined ? {} : { setAgentStyle: (id: string, style: string) => hooks.setAgentStyle!(id, style) }), ...(hooks.setAgentMany === undefined ? {} : { setAgentMany: (id: string, on: boolean) => hooks.setAgentMany!(id, on) }), ...(hooks.setAgentCompactAt === undefined ? {} : { setAgentCompactAt: (id: string, at: number | null) => hooks.setAgentCompactAt!(id, at) }), ...(hooks.setAgentOption === undefined ? {} : { setAgentOption: (id: string, option: string, value: string) => hooks.setAgentOption!(id, option, value) }), ...(hooks.setAgentLevel === undefined ? {} : { setAgentLevel: (id: string, level: Level | null) => hooks.setAgentLevel!(id, level) }), ...(hooks.followedLevel === undefined ? {} : { followedLevel: (id: string) => hooks.followedLevel!(id) }) }),
        questions,
        ...(o.connectorTasks === undefined ? {} : { connectorQuestion: (session: string, callId: string, given: { answers: Record<string, string>; skipped: boolean }) => o.connectorTasks!.answer(session, callId, given) }),
        capabilitiesOf: (pluginId: string) => grantsInForce(o.registry.get(pluginId)),
        mayPost: (pluginId: string, session: string) => refuseWithoutPlugin(o.registry, pluginId, servedSession(host, session), session),
        ...(deps.phoneMay === undefined ? {} : { phoneMay: deps.phoneMay }),
        ...(deps.stageLimits === undefined ? {} : { stageLimits: deps.stageLimits }),
        ...(deps.there === undefined ? {} : { there: deps.there }), ...(deps.sentThere === undefined ? {} : { sentThere: deps.sentThere }),
        // Only what the folder tree calls `home/<Computer>/` (to name a file). Nothing is written there: the folder a phone's files for a
        // coding session go in is beside MOSS's own home (`receivedRootOf`), so a throwaway home never writes the person's real one.
        userHome: o.userHome ?? homedir(),
        ...(o.homeReads ? { homeReads: o.homeReads } : {}),
        ...(o.replyRefusal === undefined ? {} : { replyRefusal: o.replyRefusal }),
        ...(o.keptFiles === undefined ? {} : { keptFiles: o.keptFiles }),
        onClose: (stop) => void closers.push(stop),
      });
      return {
      ...sessions,
      // What a phone's composer offers in one conversation (`session.composerOffers`), from the doors above and the daemon's model list and commands.
      ...(deps.composer === undefined ? {} : composerOffersMethods({
        view: (id) => host.get(id),
        heldHere: (v) => "target" in stageTargetOf(v, bots, o.computer),
        botModel: (bot) => bots.get(bot)?.model,
        models: deps.composer.models, commands: deps.composer.commands,
        ...(hooks?.agentOffers === undefined ? {} : { levels: async (id: string) => { const { plans, levelNotes } = await hooks.agentOffers!(id); return { ...(plans ? { plans } : {}), ...(levelNotes ? { levelNotes } : {}) }; } }),
        filesOpen: true, ...(deps.phoneMay === undefined ? {} : { phoneMay: deps.phoneMay }),
      })),
      // Lane G's `user.send`: the Dispatch pill's words go through the same session.send as the composer's, and to a
      // `pill.target` entry's handler through the plugin host, when there is one.
      ...userSendMethods({ bots, sessions, sentAs: (id, clientMessageId) => host.sentAs(id, clientMessageId), files: { home: o.home, userHome: o.userHome ?? homedir(), computer: o.computer }, ...(o.pillTargets === undefined ? {} : { targets: { registry: o.registry, host: o.pillTargets } }) }),
      ...(routines === undefined ? {} : routineMethods({ routines, ...(deps.phoneMay === undefined ? {} : { phoneMay: deps.phoneMay }) })),
      // Bots as engine data (lane BT): `bot.move.status` always; the record methods with records as the source.
      ...botRecordMethods({ bots, host, ...(figures === undefined ? {} : { figures }), capHome: { home: o.home, now: () => o.clock.now() }, ...(deps.phoneMay === undefined ? {} : { phoneMay: deps.phoneMay }), ...(o.pluginSettings?.views === undefined ? {} : { pluginSettingViews: o.pluginSettings.views.bind(o.pluginSettings) }) }),
      // The deletion lane: the person deletes a session or a bot's conversation (`session.delete`).
      ...sessionDeletionMethods(deletion = { home: o.home, host, bots, computer: () => o.computer, now: () => o.clock.now(), openCard: deletionCards(o.approvals), files: deletionFiles(o.home), ...(o.warn ? { log: o.warn } : {}), ...(deps.phoneMay ? { phoneMay: deps.phoneMay } : {}), ...(deps.deletion ?? {}) }),
      ...privateChats.methods(),
      // And a bot, listed or archived (`bot.delete`), beside the archive.
      ...botDeletionMethods({
        home: o.home, now: () => o.clock.now(), openCard: deletionCards(o.approvals), files: deletionFiles(o.home), ...(o.warn ? { log: o.warn } : {}),
        bots: { nameOf: (id) => bots.deletableName(id), deleteBot: (id, before) => bots.deleteBot(id, before), sessionRemoved: (id) => bots.sessionRemoved(id), sessionsOf: (id) => bots.sessionIdsOf(id) },
        ...(deps.deletion?.placed === undefined ? {} : { placed: deps.deletion.placed }),
      }),
      };
    },
    modelsChanged: () => ownWork?.modelsChanged(),
    unasked: (id) => host.unasked(id),
    spendsNothing: (id) => host.spendsNothing(id),
    start: async (restored) => {
      // Private chats never outlive the engine they were written in, and what the person deleted stays deleted.
      await clearUnwanted();
      // The same for sessions that couldn't be read until now; the others among them go on as at a start.
      closers.push(host.onReturned((views) => { void clearUnwanted().then(() => bots.returned(views)).catch((err: unknown) => o.warn?.(`sessions that can be read again: ${err instanceof Error ? err.message : String(err)}`)); }));
      // A session deletion a stop cut short is finished before anything opens (the deletion lane).
      await finishSessionDeletions({ home: o.home, ...deletionFiles(o.home), ...(o.warn ? { log: o.warn } : {}) });
      await clearLeftBehind({ home: o.home, ...deletionFiles(o.home), ...(o.warn ? { log: o.warn } : {}) });
      // The local session views are ready. Reattaching every agent can take much longer.
      restored?.();
      await bots.start();
      compaction.rearm();
      // An answer the person gave that was recorded but not yet sent when the engine stopped is sent now, once.
      for (const id of bots.botsRunHere()) await questions.replayUnsent(bots.mainSession(id)).catch((err: unknown) => o.warn?.(`${id}: replaying an unsent answer failed: ${err instanceof Error ? err.message : String(err)}`));
      o.connectorTasks?.restore();
      await routines?.start();
      ownWork?.start();
      if (o.routines?.ingress?.poll !== false) ingress?.start();
    },
    close: async () => {
      // The file door's sweep timers end first: nothing of them is left to run once the daemon is closing.
      privateChats.stop();
      for (const stop of closers.splice(0)) stop();
      offOwnership?.();
      offBusy?.();
      offAgentsBusy?.();
      offQuestions?.();
      offReopen?.();
      offRunnerKick?.();
      ingress?.stop();
      ownWork?.stop();
      routines?.stop();
      offEnded?.();
      await bots.stop();
      // The agents' processes end before the host lets go of their sessions, which stay for the next daemon.
      if (agents !== undefined) {
        try {
          await agents.close();
        } catch (err) {
          o.warn?.(`closing the agents failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      compaction.close();
      await host.close();
      gate.close();
    },
  };
}
