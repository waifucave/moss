// A small world for the Agent tool's end-to-end tests: one computer ("Studio") with a temp home, lane B's fakes for
// everything that isn't lane K's (the session host, the approval broker, the tree, the fence, the clock), and lane
// K's real parts: the manager, the ACP backend launching the scripted agent, the bridge's tokens, lane C's MOSS server
// serving the bridge role (testing/moss-endpoint.ts), the
// real bridge process, the watchdog. A bot "alpha" has its main session `s_alpha` to delegate from.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentBackend, AgentEvent, AgentQuirks } from "../../contracts/agent-backend";
import type { Level } from "@waifucave/moss-protocol";
import { codingRoutineRun } from "../../contracts/approval-broker";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { FakeFence } from "../../contracts/fakes/fence";
import { SessionWatches } from "../../sessions/session-watches";
import { DurableSessionHost, type DurableSessionHostOptions } from "../../sessions/durable-host";
import { FakeSessionDriver, FakeSessionHost } from "../../contracts/fakes/session-host";
import { FakeTree } from "../../contracts/fakes/tree";
import { WELL_BEHAVED_QUIRKS } from "../../contracts/fakes/agent-backend";
import type { SessionRecord } from "../../contracts/session-host";
import { UserSelections } from "../acp/selections";
import { AcpAgentBackend, type AcpBackendOptions } from "../backend";
import type { PluginPartsSource } from "../placement";
import { bridgeMossParts } from "../bridge/handlers";
import { serveMoss, type TestMossEndpoint } from "../testing/moss-endpoint";
import { bridgeCommand } from "../bridge/main";
import { BridgeTokens } from "../bridge/tokens";
import { NO_PLUGIN_TOOLS, type BridgeToolSource } from "../bridge/tools";
import { AgentManager, type AgentPauseGate , type AgentManagerOptions } from "../manager";
import type { ProcessTableReader } from "../process/table";
import { FAKE_AGENT_PATH, fakeLaunch, readReport, writeFakeAgent, type FakeAgentRun } from "../testing/harness";
import type { FakeAcpStep } from "../testing/fake-acp-agent";
import { StallWatchdog } from "../watchdog";
import type { SandboxAdmission, SandboxWriter } from "../sandbox/admission";
import type { ModeFloor } from "../acp/session";
import type { LevelModes } from "../level-modes";
import type { AgentOks } from "../sandbox/oks";

/** The scripted agent's "own sandbox", admitted for the tests: the fenced set written as a file its env names. */
export const FAKE_PROTECTED: SandboxAdmission = {
  status: "protected", versions: ">=1.0.0", evidence: "the scripted agent's sandbox (tests)",
  writer: (policy, ctx) => ({
    files: [{ name: "policy.json", content: JSON.stringify(policy) }],
    env: { FAKE_SANDBOX_POLICY: join(ctx.dir, "policy.json") },
    args: ["--sandboxed"],
    meta: { fakeSandbox: { policy: join(ctx.dir, "policy.json") } },
  }),
};

/** The scripted agent's admission on every OS. */
export function fakeAdmissions(sandbox: "protected" | "none", modeFloor?: (level: Level | undefined) => ModeFloor) {
  const writer: SandboxWriter = (policy, ctx) => ({ ...(FAKE_PROTECTED as { writer: SandboxWriter }).writer(policy, ctx), modeFloor: modeFloor! });
  const row: SandboxAdmission = sandbox === "none" ? { status: "unsupported", reason: "the test's agent has none" } : modeFloor ? { ...FAKE_PROTECTED, writer } as SandboxAdmission : FAKE_PROTECTED;
  return { fake: { macos: row, linux: row, windows: row } };
}

export interface WorldOptions {
  /** Its sessions are held to their drawn folders whatever the level, as on a system whose levels open nothing (`fence/open-level.ts`). */
  held?: boolean;
  /** What the safety reviewer says of a request a level leaves to it. Default: it can't judge. */
  reviewer?: () => Promise<"safe" | "risky" | "unavailable">;
  /** With `durableHost`: the bots' conversations run on another environment. */
  botsElsewhere?: true;
  /** The scripted agent under another id (MOSS's own, for a chat). */
  backendId?: string;
  /** `AgentManagerOptions.readRules` and `readRulesGap`: the person's read rules, and the notice for an agent outside the sandbox. */
  readRules?: AgentManagerOptions["readRules"];
  readRulesGap?: AgentManagerOptions["readRulesGap"];
  outputStyles?: AgentManagerOptions["outputStyles"];
  contextWindowOf?: AgentManagerOptions["contextWindowOf"];
  memoryFolder?: (home: string, root: string) => string | undefined;
  /** `AgentManagerOptions.plans`: where a session's finished plan is put to the person. */
  plans?: AgentManagerOptions["plans"];
  /** The manager's log lines. */
  log?: (line: string) => void;
  /** `AgentManagerOptions.shellMode` and `attachedOf`: how a MOSS coding session made now picks its computer, and where it starts. */
  shellMode?: AgentManagerOptions["shellMode"];
  attachedOf?: AgentManagerOptions["attachedOf"];
  /** `AgentManagerOptions.group`: the tool group the coding harnesses are fed (`bridge/group.ts`). */
  group?: AgentManagerOptions["group"];
  /** `AgentManagerOptions.judgeHere`: this computer's judgement of a harness transfer's reads and writes on this disk. */
  judgeHere?: AgentManagerOptions["judgeHere"];
  /** `AgentManagerOptions.attachedElsewhere`: the computer a harness session is attached to when it is not this one. */
  attachedElsewhere?: AgentManagerOptions["attachedElsewhere"];
  /** `AgentManagerOptions.bundledPlugin`: which plugin ids are of the bundled tree (default none, so every card title is the fixed one). */
  bundledPlugin?: (pluginId: string) => boolean;
  /** The manager's `warmStart` (default on). */
  warmStart?: boolean;
  /** The manager's `transcript`. */
  transcript?: () => "short" | "all" | undefined;
  /** Each session's turn as it starts (`AgentManagerOptions.turnStarted`). */
  turnStarted?: AgentManagerOptions["turnStarted"];
  trash?: AgentManagerOptions["trash"];
  /** `NotifyPerson` (`AgentManagerOptions.tellPerson`). */
  tellPerson?: AgentManagerOptions["tellPerson"];
  /** `Terminal` (`AgentManagerOptions.terminals`). */
  terminals?: AgentManagerOptions["terminals"];
  panel?: AgentManagerOptions["panel"];
  sessionCalls?: AgentManagerOptions["sessionCalls"];
  sessionCopy?: AgentManagerOptions["sessionCopy"];
  proposals?: AgentManagerOptions["proposals"];
  sessionStart?: AgentManagerOptions["sessionStart"];
  workspace?: AgentManagerOptions["workspace"];
  /** `SendMessage`'s `notifyWhenIdle` and `Sessions`' watch (`AgentManagerOptions.sessionWatches`), over a durable host: made on first use. */
  notices?: true;
  settings?: AgentManagerOptions["settings"];
  /** `Suggest`. */
  suggest?: AgentManagerOptions["suggest"];
  /** `get_file` for an agent of another make. */
  getFile?: AgentManagerOptions["getFile"];
  /** The plugins' turn hooks, as the manager reads them (`AgentManagerOptions.hooks`). */
  hooks?: AgentManagerOptions["hooks"];
  /** What the pages of a session's tools told its agent (`AgentManagerOptions.pageContext`). */
  pageContext?: AgentManagerOptions["pageContext"];
  quirks?: AgentQuirks;
  /** The bridge's `Glossary` (the daemon's `lateAgentPlugins` one), for a world that tests loads. */
  glossary?: ConstructorParameters<typeof AgentManager>[0]["glossary"];
  script?: FakeAcpStep[][];
  history?: AgentEvent[];
  level?: Level;
  codingStart?: () => Level;
  botLevelOf?: AgentManagerOptions["botLevelOf"];
  pluginTools?: BridgeToolSource;
  /** No approvals wired at all (the daemon without a plugin registry): no bridge tool source, so a bot's agent's `SendMessage` is refused.
   *  Otherwise a world answers every bot's agent's `SendMessage` with "allowed" (the judge's own cases are in agent-message-approval.test.ts). */
  noApprovals?: boolean;
  /** Tells the manager the plugins' tools may have changed (the daemon's registry, tool-setting and listing watches). */
  watchTools?: AgentManagerOptions["watchTools"];
  /** The watchdog's wall clock, to age a running command past its limit. */
  wallNow?: () => number;
  table?: ProcessTableReader;
  /** The scripted agent's sandbox: admitted by default, or one MOSS can't count on (so it needs the OK). */
  sandbox?: "protected" | "none";
  oks?: AgentOks;
  /** How the broker checks a device's signed answer (a phone's), as `deviceProofVerifier` over a registry. None: no signed answer passes. */
  verify?: ConstructorParameters<typeof FakeApprovalBroker>[0]["verify"];
  /** The plugins' parts for every session, and the backend's placement of them (Claude Code's). */
  pluginParts?: PluginPartsSource;
  place?: AcpBackendOptions["place"];
  /** The scripted agent's `mode` option values (the first is current at the start), and the backend's read-only mode. */
  modes?: string[];
  /** One more option the scripted agent reports (`FakeAcpConfig.extraOption`). */
  extraOption?: { id: string; name: string; values: string[] };
  /** `FakeAcpConfig.ownIds`. */
  ownIds?: true;
  /** The scripted agent's writer's mode floor, by level. */
  modeFloor?: (level: Level | undefined) => ModeFloor;
  /** The scripted agent's ACP session modes, whether its `session/set_mode` stays unconfirmed, whether its edits ask
   *  by mode (as Claude Code's), and how long the session waits for a mode's confirmation. */
  acpModes?: string[];
  silentSetMode?: boolean;
  editsFollowMode?: boolean;
  modeConfirmMs?: number;
  readOnlyMode?: { option: string; values: readonly string[] };
  /** Whether macOS still has to ask about the agent's program, and how long a start waits for the person's answer. */
  firstOpen?: AcpBackendOptions["firstOpen"];
  firstOpenWaitMs?: number;
  firstOpenSayMs?: number;
  /** The backend's table of its own modes by level (`agents/level-modes.ts`). */
  levelModes?: LevelModes;
  askDuringReplay?: boolean;
  /** How the scripted agent answers a steer (`FakeAcpConfig.steer`). */
  steer?: "injected" | "startedNewTurn" | "failed" | "hang";
  /** What the scripted agent says of itself (`FakeAcpConfig.saysSteering`, `commands`). */
  says?: { steering?: true; folders?: true; commands?: { name: string; description: string; input?: { hint: string } | null }[] };
  noPictures?: true;
  selections?: UserSelections;
  pause?: AgentPauseGate;
  /** The bridge tokens' life, on the world's clock. */
  tokenTtlMs?: number;
  /** More backends beside the scripted one (MOSS's coding agent), given the manager's wire. */
  /** Whether the bot holds its agent's root (a grant covering it): the manager's `childCommandsHeld`. */
  childCommandsHeld?: (child: { bot: string; parent?: string; rootPath: string; level: Level | undefined }) => boolean;
  /** The manager's `pathFolders`: the PATH folders a bot's agent's exec sandbox holds by name. */
  pathFolders?: () => readonly string[];
  /** The real session host (on disk) in place of the fake one, for rows about stopping and resuming. */
  durableHost?: boolean;
  /** The durable host is told this computer's name, as the daemon tells it: it then knows a session another one keeps. */
  namedHost?: boolean;
  /** What goes to a session another environment runs (`durableHost`), as the bots' relay takes it there. */
  forward?: ConstructorParameters<typeof DurableSessionHost>[0]["forward"];
  /** `DurableSessionHostOptions.forwardStop`. */
  forwardStop?: DurableSessionHostOptions["forwardStop"];
  /** `DurableSessionHostOptions.mayStart` (`durableHost`): without it, what a held turn puts back in line starts again at once. */
  mayStart?: DurableSessionHostOptions["mayStart"];
  extraBackends?: (wire: (sessionId: string) => ReturnType<AgentManager["wire"]>, world: World) => AgentBackend[];
  /** A fixed bridge server name, for an agent whose script names the bridge's tools. */
  bridgeServerName?: string;
  /** This computer's name ("Studio" by default), and the other computers' homes its tree knows (agents placed there). */
  computer?: string;
  otherComputers?: Record<string, string>;
}

/** A Unix socket path short enough for macOS's 104-byte limit. */
function socketPath(root: string): string {
  const p = join(root, "b.sock");
  return p.length < 100 ? p : join("/tmp", `ck-${process.pid}-${Math.random().toString(36).slice(2, 8)}.sock`);
}

export async function waitFor<T>(fn: () => T | undefined | false | Promise<T | undefined | false>, what: string, timeoutMs = 20_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** The bridge's tool source of a world that wires approvals and gives no plugin tools: every judged call is allowed. */
export const ALLOWS_SENDS: BridgeToolSource = { ...NO_PLUGIN_TOOLS, judge: async () => ({ allowed: true }) };

export class World {
  watches: SessionWatches | undefined;
  readonly root: string;
  readonly userHome: string;
  readonly mossHome: string;
  readonly project: string;
  readonly clock = new FakeClock();
  readonly fence: FakeFence;
  readonly tree: FakeTree;
  readonly approvals: FakeApprovalBroker;
  readonly host: FakeSessionHost;
  readonly parentDriver = new FakeSessionDriver();
  readonly tokens: BridgeTokens;
  readonly watchdog: StallWatchdog;
  readonly manager: AgentManager;
  readonly endpoint: TestMossEndpoint;
  readonly backend: AcpAgentBackend;
  readonly agent: FakeAgentRun;
  level: Level;
  readonly computer: string;
  readonly #levelWatchers = new Set<() => void>();

  /** Changes the computer's level and tells the manager, as the registry's watch does. */
  changeLevel(level: Level): void {
    this.level = level;
    for (const fn of [...this.#levelWatchers]) fn();
  }

  constructor(o: WorldOptions = {}) {
    this.computer = o.computer ?? "Studio";
    this.root = realpathSync(mkdtempSync(join(tmpdir(), "moss-k-")));
    this.userHome = join(this.root, "home");
    this.mossHome = join(this.userHome, ".moss");
    this.project = join(this.userHome, "project1");
    mkdirSync(this.project, { recursive: true });
    mkdirSync(this.mossHome, { recursive: true });
    this.level = o.level ?? "automatic";
    // The fence's temp folder is the world's own: the default, /tmp, holds the world's folders when the machine's temp is /tmp (Linux), and a
    // bot's agent's sandbox takes out every write root that holds its folder, leaving it no temp to write.
    const fenceTemp = join(this.root, "fence-temp");
    mkdirSync(fenceTemp, { recursive: true });
    this.fence = new FakeFence({ home: this.userHome, mossHome: this.mossHome, temp: fenceTemp });
    const others = Object.fromEntries(Object.entries(o.otherComputers ?? {}).map(([name, home]) => [name, { home }]));
    this.tree = new FakeTree({ clock: this.clock, computers: { ...others, [this.computer]: { home: this.userHome } }, botComputer: () => "Studio" });
    this.approvals = new FakeApprovalBroker({ clock: this.clock, localComputer: this.computer, ...(o.reviewer === undefined ? {} : { reviewer: o.reviewer }), ...(o.held === true ? { opensOn: () => "none" as const } : {}), levels: () => this.level, fence: () => this.fence, routineRun: (id) => codingRoutineRun(this.host.get(id)), ...(o.verify ? { verify: o.verify } : {}) });
    this.host = (o.durableHost ? new DurableSessionHost({ home: this.mossHome, clock: this.clock, approvals: this.approvals, ...(o.namedHost ? { computer: this.computer } : {}), ...(o.forward ? { forward: o.forward } : {}), ...(o.forwardStop ? { forwardStop: o.forwardStop } : {}), ...(o.mayStart ? { mayStart: o.mayStart } : {}), ...(o.botsElsewhere ? { runsHere: (v: { kind: string }) => v.kind !== "bot" } : {}) }) : new FakeSessionHost({ clock: this.clock, approvals: this.approvals })) as unknown as FakeSessionHost;
    this.host.open({ id: "s_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, this.parentDriver);
    this.tokens = new BridgeTokens({ ...(o.table ? { table: o.table } : {}), ...(o.tokenTtlMs ? { ttlMs: o.tokenTtlMs, now: () => this.clock.now() } : {}) });
    this.watchdog = new StallWatchdog({ clock: this.clock, ...(o.wallNow ? { wallNow: o.wallNow } : {}), ...(o.table ? { table: o.table } : {}) });
    const quirks = fakeLaunch(o.quirks ?? WELL_BEHAVED_QUIRKS);
    this.agent = writeFakeAgent(join(this.root, "agent"), {
      quirks, script: o.script ?? [], ...(o.history ? { history: o.history } : {}), version: "fake-agent 1.0.0",
      ...(o.modes ? { modes: o.modes } : {}), ...(o.extraOption ? { extraOption: o.extraOption } : {}), ...(o.ownIds ? { ownIds: true as const } : {}), ...(o.askDuringReplay ? { askDuringReplay: true } : {}), ...(o.steer ? { steer: o.steer } : {}), ...(o.says?.steering ? { saysSteering: true as const } : {}), ...(o.says?.folders ? { takesFolders: true as const } : {}), ...(o.says?.commands ? { commands: o.says.commands } : {}), ...(o.noPictures ? { noPictures: true as const } : {}),
      ...(o.acpModes ? { acpModes: o.acpModes } : {}), ...(o.silentSetMode ? { silentSetMode: true } : {}), ...(o.editsFollowMode ? { editsFollowMode: true } : {}),
    });
    const sock = socketPath(this.root);
    let manager!: AgentManager;
    this.backend = new AcpAgentBackend({
      id: o.backendId ?? "fake", pluginId: "moss/agent-fake", quirks, clock: this.clock,
      command: { program: process.execPath, prefixArgs: [FAKE_AGENT_PATH, this.agent.config], acpArgs: ["acp"] },
      wire: (id) => manager.wire(id),
      admissions: { [o.backendId ?? "fake"]: fakeAdmissions(o.sandbox ?? "protected", o.modeFloor).fake },
      ...(o.held === true ? { opensOn: () => "none" as const } : {}),
      ...(o.firstOpen ? { firstOpen: o.firstOpen } : {}), ...(o.firstOpenWaitMs === undefined ? {} : { firstOpenWaitMs: o.firstOpenWaitMs }), ...(o.firstOpenSayMs === undefined ? {} : { firstOpenSayMs: o.firstOpenSayMs }),
      ...(o.modeConfirmMs === undefined ? {} : { modeConfirmMs: o.modeConfirmMs }),
      ...(o.place ? { place: o.place } : {}),
      ...(o.levelModes ? { levelModes: o.levelModes } : {}), ...(o.log ? { log: o.log } : {}),
      ...(o.readOnlyMode ? { readOnlyMode: o.readOnlyMode } : {}), ...(o.selections ? { selections: o.selections } : {}),
    });
    const extra = o.extraBackends?.((id) => manager.wire(id), this) ?? [];
    manager = new AgentManager({
      ...(o.held === true ? { opensOn: () => "none" as const } : {}),
      home: this.mossHome, userHome: this.userHome, computer: this.computer, host: this.host, approvals: this.approvals, tree: this.tree, fence: this.fence,
      backends: () => [this.backend, ...extra], tokens: this.tokens, bridge: { ...bridgeCommand(), socketPath: sock, ...(o.bridgeServerName ? { serverName: o.bridgeServerName } : {}) }, watchdog: this.watchdog, clock: this.clock,
      ...(o.readRules ? { readRules: o.readRules } : {}),
      ...(o.outputStyles ? { outputStyles: o.outputStyles } : {}),
      ...(o.contextWindowOf ? { contextWindowOf: o.contextWindowOf } : {}),
      ...(o.shellMode ? { shellMode: o.shellMode } : {}),
      ...(o.attachedOf ? { attachedOf: o.attachedOf } : {}),
      ...(o.attachedElsewhere ? { attachedElsewhere: o.attachedElsewhere } : {}),
      ...(o.group ? { group: o.group } : {}),
      ...(o.judgeHere ? { judgeHere: o.judgeHere } : {}),
      ...(o.readRulesGap ? { readRulesGap: o.readRulesGap } : {}),
      ...(o.memoryFolder ? { memoryFolder: (root: string) => o.memoryFolder!(this.mossHome, root) } : {}),
      ...(o.bundledPlugin ? { bundledPlugin: o.bundledPlugin } : {}),
      ...(o.noApprovals ? {} : { pluginTools: o.pluginTools ?? ALLOWS_SENDS }),
      ...(o.pageContext ? { pageContext: o.pageContext } : {}),
      ...(o.watchTools ? { watchTools: o.watchTools } : {}),
      ...(o.oks ? { oks: o.oks } : {}),
      ...(o.pluginParts ? { pluginParts: o.pluginParts } : {}),
      ...(o.glossary ? { glossary: o.glossary } : {}),
      ...(o.log ? { log: o.log } : {}),
      ...(o.plans ? { plans: o.plans } : {}),
      ...(o.warmStart === undefined ? {} : { warmStart: o.warmStart }),
      ...(o.transcript === undefined ? {} : { transcript: o.transcript }),
      ...(o.turnStarted ? { turnStarted: o.turnStarted } : {}),
      ...(o.trash ? { trash: o.trash } : {}),
      ...(o.hooks ? { hooks: o.hooks } : {}),
      ...(o.tellPerson ? { tellPerson: o.tellPerson } : {}),
      ...(o.terminals ? { terminals: o.terminals } : {}),
      ...(o.panel ? { panel: o.panel } : {}),
      ...(o.sessionCalls === undefined ? {} : { sessionCalls: o.sessionCalls }), ...(o.sessionCopy === undefined ? {} : { sessionCopy: o.sessionCopy }),
      ...(o.proposals === undefined ? {} : { proposals: o.proposals }),
      ...(o.sessionStart === undefined ? {} : { sessionStart: o.sessionStart }),
      ...(o.workspace === undefined ? {} : { workspace: o.workspace }),
      ...(o.notices === undefined ? {} : { sessionWatches: () => (this.watches ??= new SessionWatches({ host: this.host as unknown as DurableSessionHost, clock: this.clock })) }),
      ...(o.settings === undefined ? {} : { settings: o.settings }),
      ...(o.suggest ? { suggest: o.suggest } : {}),
      ...(o.getFile ? { getFile: o.getFile } : {}),
      ...(o.childCommandsHeld === undefined ? {} : { childCommandsHeld: o.childCommandsHeld }),
      ...(o.pathFolders === undefined ? {} : { pathFolders: o.pathFolders }),
      levelOf: () => this.level,
      ...(o.codingStart ? { codingStart: o.codingStart } : {}),
      ...(o.botLevelOf ? { botLevelOf: o.botLevelOf } : {}),
      watchLevels: (fn) => {
        this.#levelWatchers.add(fn);
        return () => void this.#levelWatchers.delete(fn);
      },
      ...(o.pause ? { pause: o.pause } : {}),
    });
    this.manager = manager;
    this.endpoint = serveMoss(sock, bridgeMossParts(this.tokens, manager.bridgeHandlers()));
  }

  /** What the scripted agent process reported. */
  report(type?: string) {
    return readReport(this.agent.report).filter((r) => type === undefined || r.type === type);
  }

  /** The parent's inputs, by where they came from. */
  parentInputs(from?: string) {
    return this.host.history("s_alpha").filter((r): r is SessionRecord & { type: "input" } => r.type === "input" && (from === undefined || r.input.from === from));
  }

  async delegate(prompt = "Fix the tests.", extra: { root?: string; backend?: string; computer?: string; model?: string; definition?: { pluginId: string; id: string } } = {}) {
    return this.manager.start({
      caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" },
      backend: extra.backend ?? "fake", prompt, root: extra.root ?? "home/Studio/project1", title: "Fix the tests",
      ...(extra.computer ? { computer: extra.computer } : {}), ...(extra.model ? { model: extra.model } : {}),
      ...(extra.definition ? { definition: extra.definition } : {}),
    });
  }

  async close(): Promise<void> {
    // A project member reports even on stop. Release the project as on shutdown before
    // cleanup so that a report cannot start its stopped lead again during teardown.
    if (this.host instanceof DurableSessionHost && this.host.list().some((v) => v.project)) await this.host.close();
    for (const v of this.host.list()) if (v.kind === "agent" || v.kind === "coding") await this.host.stop(v.id).catch(() => {});
    this.endpoint.close();
    rmSync(this.root, { recursive: true, force: true });
  }
}
