import type { KeptTimes } from "../tree/kept-commands";
import { actorField, type SessionActor } from "../tree/session-level";
// One computer's part of the folder tree, put together (plan §4 J, M1): the computer registry, the hello over the link,
// this computer's holder and the service that serves it to the others, the tree that routes every call to the
// computer holding its files, and the tool layer the runtime calls. The daemon builds one of these once it has a
// link (lane H's `LinkTransport`); tests build several on the fake link, each on its own temp home.
import type { OpensOn } from "../fence/open-level";
import { READ_RULES_NOTICE } from "../mount/invalidators";
import type { Unsubscribe } from "../contracts/common";
import type { Level } from "@waifucave/moss-protocol";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import type { AnswerDevices, AnswerLedger, CallCardRenderer, CardRecord } from "../contracts/approval-broker";
import type { Clock } from "../contracts/clock";
import { ContractError } from "../contracts/common";
import type { DeviceRegistry } from "../contracts/device-registry";
import type { Fence } from "../contracts/fence";
import type { Link, LinkTransport } from "../contracts/link-transport";
import { LocalHolder, type Holder, type HolderCall, type LocalHolderOptions } from "../tree/holder";
import { PhoneHolder, sourceThere } from "../tree/phone-holder";
import type { PhoneLink } from "../tree/phone-link";
import { hostOs } from "../tree/names";
import { askedParam, type AskedOf, RemoteHolder } from "../tree/remote";
import { ensureTreeRoot } from "../tree/root";
import { serveTransfer, sourceHere, transferAsking, transferChange, type ReceiveParams, type TransferResult } from "../tree/transfer";
import { BulkSlots, TreeService, type ToolExecutor } from "../tree/service";
import { TreeTools } from "../tree/tools";
import { reviewerFor, type AnswerAsker, type PeerReviewer } from "../tree/judge";
import { LocalTerminals, serveTerminals, TerminalRouter, type ShellLauncher } from "../tree/terminals";
import { CoreTree, type TreePhone } from "../tree/tree";
import { FolderWatches } from "../tree/watch";
import type { Lease } from "../contracts/lease";
import { leaseFence } from "../tree/fencing";
import type { PluginHost } from "../contracts/plugin-host";
import type { PluginRegistry } from "../contracts/plugin-registry";
import { CloudComputers, FileCloudStateStore, type CloudAnswer, type CloudCard } from "./cloud";
import { CloudPoint, leaseAuthority, pluginProviders, providerIds } from "./cloud-point";
import { HoldRouter, serveHolds } from "./holds";
import { McpRouter, mirror, placementFields, serveMirror, type McpCaller, type McpFields, type McpInstaller, type McpRouterOptions, type McpServerPlacement, type ToolUi } from "./mcp";
import { botServer, kindServed, RemoteMcpListings, servedKinds, serveMcpList, type KnownMcpPlugin, type McpListing, type McpScope } from "./mcp-listing";
import { FileMcpTicks, mcpTicksPath, type McpTicks } from "./mcp-ticks";
import type { BotMcpServer } from "../runtime-sdk/turn-loop/servers";
import type { ToolSettingAnswer } from "../approvals/tool-permissions";
import { ComputerPeers, type ComputerPeersOptions } from "./peers";
import { type ComputerKind, installedAppsKind } from "./environment-kind";
import { CoreComputerRegistry, type SelfStateStore } from "./registry";
import { FileAnswerLedger, FileSelfStateStore, selfStatePath, usedCardsPath } from "./store";

export interface ComputerNodeOptions {
  /** Tests only: how long a background command and its caller wait for each other over a lost link (`tree/kept-commands.ts`). */
  keptTimes?: KeptTimes & { followAwayMs?: number };
  /** Tests only: how long this computer waits before answering each tree call, read per call (`slowFileDelay`). */
  treeAnswerDelay?: () => number;
  /** The read rules the person wrote on this computer (`fence/person-reads.ts`): they protect its files through the tree
   *  from every caller but the user and the core (a local bot, another computer's bot). */
  personReads?: () => import("../fence/person-reads").PersonReadRules | undefined;
  clock: Pick<Clock, "now">;
  transport: LinkTransport;
  /** This computer: its name in the tree and its device id (the link's). */
  self: { name: string; device: string; os?: Os; hasDisplay?: boolean; agents?: string[]; kind?: ComputerKind };
  /** The user's home folder: `home/<this computer>/`. */
  home: string;
  /** The MOSS home: the bots' folders (`bots/`) and this computer's own entry (`levels/computer.json`). */
  mossHome: string;
  fence?: Pick<Fence, "check" | "fencedSet"> & Partial<Pick<Fence, "oneFencedSet">>;
  /** The paired devices (lane H): the computers in the tree and the only devices served (review minor 1). */
  devices: DeviceRegistry;
  /** What checks a signed answer here: the paired devices, the ledger of card ids used, this computer's own cards. */
  answers?: { devices: AnswerDevices; ledger: AnswerLedger; render: CallCardRenderer };
  /** The bots this computer runs (lane D). */
  bots?: () => string[];
  /** The holder's file-id key (`LocalHolderOptions.fileIdKey`), from the secret store. */
  fileIdKey?: () => Promise<Uint8Array | undefined>;
  /** Which computer runs a bot, from lane D's registry (review S2). Left out, the computers' hellos say, and a bot
   *  two computers claim is refused. */
  botPlacement?: (bot: string) => string | undefined;
  /** Bash here, for this computer's own calls and the others' `tool.run` (lanes A and C). */
  executor?: ToolExecutor;
  store?: SelfStateStore;
  /** This computer's tree folder (`defaultTreeRoot()`), made and kept: `home/<this computer>` links to the home
   *  folder, `bots/` to the bots' folder. Left out, no folder is made (tests). */
  treeRoot?: string;
  /** The approval broker's own record of a card, by id (`broker.get`): a level raise with a card counts only when it
   *  hands over that very record (the registry's `cardRecord`). */
  cardRecord?: (id: string) => CardRecord | undefined;
  /** The calling computer's side of R1: shows the user another computer's card and gives back their signed answer
   *  (lanes B and C's broker). Without it, a call another computer's level asks about is refused. */
  /** `KeptThere.carry`, once the sessions are up. */
  carry?: ComputerPeersOptions["carry"];
  askUser?: AnswerAsker;
  /** What a session's running turn was asked (`approvals/what-was-asked.ts`), for the reviewer of the environment its call goes to. */
  asked?: AskedOf;
  /** This computer's reviewer for another computer's calls at `ask-risky` (R1; lane C's). */
  reviewer?: PeerReviewer;
  /** The write roots a bot's shell has here at a level with no card (`levelShellRoots`): the holder lets another computer's file write through at accept edits only inside them. */
  peerEditRoots?: (level: Level) => readonly string[];
  /** Tests only: `LocalHolderOptions`. */
  patchStep?: LocalHolderOptions["patchStep"];
  patchJournal?: LocalHolderOptions["patchJournal"];
  /** Test seam: the system whose levels open it (`fence/open-level.ts`). */
  opensOn?: () => OpensOn;
  /** MCP across computers (lanes B and D's host): where each server runs, the fields the session's prompt gave its
   *  tools, this computer's host, a session's scratch folder, and how a mirrored server installs here. */
  mcp?: {
    /** Asked per tool; with no tool, whether the host places the server at all. */
    placement: (server: string, tool?: string) => McpServerPlacement | undefined;
    fields: (server: string, session: string, tool: string) => McpFields;
    call: McpCaller;
    scratch: (session: string) => string;
    /** Where another computer's MCP results are saved here (`McpRouterOptions.peerFiles`). */
    peerFiles?: McpRouterOptions["peerFiles"];
    /** How a mirrored server installs here. Left out, Mirror ticks the server on this computer (`mcp-ticks.ts`),
     *  when its plugin is here. */
    install?: McpInstaller;
    /** The local servers here (a plugin's `perComputer` servers, lane A's listing), each with its plugin: the ones
     *  ticked here run here, and the hello names them. */
    localServers?: () => readonly { server: string; plugin: string; bundled?: boolean }[];
    /** The person's choice for a tool here (Settings, Tools), for another computer's call of it (`TreeService`'s `mcpSetting`). */
    setting?: (tool: string) => ToolSettingAnswer | undefined;
    /** Whether a tool here asks the person itself, app by app, on the computer that calls it (`TreeService`'s `mcpPerApp`). */
    perApp?: (call: { tool: string; device: string; session: string; level: Level }) => boolean;
    /** The host's listing of its local servers, tools as they are (lane A's `PluginMcp.listing`): the ones ticked
     *  here are what another computer's bots see of them (`mcp.list`, `mcp-listing.ts`). */
    listing?: () => readonly McpListing[];
    /** This computer's record of a plugin's server (lane A, from the plugin registry: `pluginMcpServerKey` and the
     *  scope here): another computer's server is listed only when this gives its plugin and name the same key, and its
     *  scope is cut to this record's. Left out, nothing from another computer is listed. */
    known?: KnownMcpPlugin;
    /** This computer's ticks (default: `levels/mcp-servers.json` under the MOSS home). */
    ticks?: McpTicks;
    /** Told after any change to this computer's ticks (an install, Mirror, the user's tick or untick): the host lists
     *  its servers again, so a server unticked here stops at once and one ticked here starts. */
    onTicksChanged?: () => void;
  };
  /** Lane H's sync for the bots' memories (`home/memory/`, kept on every computer that runs the core): told of each
   *  change here once it is on disk, so it reaches the other computers now, or when they are back. */
  memoryChanged?: (bot: string, rel: string) => void;
  /** The person's phones that serve their MOSS folder, and the way to them. Read at each call. */
  phones?: { list(): readonly TreePhone[]; link: Pick<PhoneLink, "ask"> };
  /** The terminal panel's shells here (R4): how a shell starts, and the card for a paste of several lines. */
  terminals?: { launch?: ShellLauncher; confirmPaste?: (text: string, terminalId: string, signal?: AbortSignal) => Promise<boolean> };
  /** This computer's lease (lane H): its fencing token goes on every act this computer asks of another, and every act
   *  asked of it is judged against it (`fencing.ts`). Required: `null` says, explicitly, that there is no group yet,
   *  and then nothing is carried or judged (logged once at start). */
  lease: Lease | null;
  /** Cloud computers (§9.2): the plugin registry's `computer` folders and `computerProviders` handlers, run by the
   *  lease's holder only (none without a lease). `confirm` shows the user a card (lane C's broker); `userData` is the official image's
   *  cloud-init (`image.ts`, with lane H's join ticket and lane M's release pins); `makeMain` is lane H's election. */
  cloud?: {
    plugins: PluginRegistry;
    host: PluginHost;
    confirm: (card: CloudCard) => Promise<CloudAnswer>;
    userData: (o: { name: string; token: string }) => string | Promise<string>;
    /** Throws a plain reason when no VM can be made in this build, before any card (`CloudComputersOptions.imageReady`). */
    imageReady?: () => void;
    /** Gives up a VM's join ticket (`CloudComputersOptions.dropTicket`), and every ticket when this computer stops being
     *  the main (`abandonTickets`). */
    dropTicket?: (name: string) => void;
    abandonTickets?: () => void;
    makeMain?: (name: string) => Promise<void>;
  };
  log?: (line: string) => void;
}

export interface ComputerNode {
  registry: CoreComputerRegistry;
  peers: ComputerPeers;
  holder: LocalHolder;
  service: TreeService;
  tree: CoreTree;
  tools: TreeTools;
  terminals: TerminalRouter;
  /** The per-computer bulk slots for other computers' file calls and transfers here (check 2's N3). */
  bulk: BulkSlots;
  /** Holds on any computer's screen, kept by that computer (review minor 4). */
  holds: HoldRouter;
  /** How many terminals run on this computer, its own and the others'. */
  terminalCount(): number;
  /** Where each MCP call runs (with `mcp`). */
  mcp: McpRouter | undefined;
  /** Which computers run a local MCP server: this one when it is ticked here, and each paired computer whose hello
   *  names it, in the registry's order (the `computer` field's list). Empty for a server that runs nowhere. */
  mcpComputers(server: string): string[];
  /** This computer's ticks: the plugin install flow's (`installed`, lane B's install path after the OK card's yes),
   *  and one server's tick or untick (`set`: the user's, here). Each change goes to the other computers at once. */
  mcpTicks: Pick<McpTicks, "installed" | "set">;
  /** What this environment lists to the others of its servers changed (the person's choice of where one is used): they ask for it again. */
  mcpListedAnew(): void;
  /** The local servers other computers run and this one doesn't, as a session of `kind` lists them (lane A's
   *  `PluginMcp` `remoteServers`): each from a computer that runs it, on the computers that do. A server this
   *  computer's host places is never here. */
  /** Whether that computer lists the tool as one that asks the person itself, app by app (approvals/app-access.ts). */
  mcpAsksPerApp(computer: string, server: string, tool: string): boolean;
  mcpRemoteServers(kind: "bot" | "side-thread" | "agent" | "coding", bot?: string, o?: { raw?: boolean }): BotMcpServer[];
  /** The tools of a server that `computer` runs, with the pages they name (MCP Apps), whoever may call them. */
  mcpUiTools(computer: string, server: string): { name: string; ui?: ToolUi }[];
  /** Mirror: installs a local server on other computers, with the user's answer for each. */
  mirror(server: string, config: unknown, computers: readonly string[], session?: string): ReturnType<typeof mirror>;
  /** Settles once the tree folder is made (at once without `treeRoot`). */
  treeRootReady(): Promise<void>;
  /** The person's read rules changed HERE: every paired computer that runs the core is told (`tree.readRules`), so each drops what its
   *  mounts of this computer kept (`mount/invalidators.ts`). Settles once the notices are sent (not acknowledged). */
  readRulesChanged(): Promise<void>;
  /** Called with the name of a computer whose read rules changed (it sent `tree.readRules`). */
  onReadRules(fn: (computer: string) => void): Unsubscribe;
  /** A MOSS or MOSS Code window connected to this engine: this computer is a desktop (`environment-kind.ts`), whatever its home's
   *  app records say (a desktop whose record is missing), and its hello says so to the others. In memory only. */
  appConnected(): void;
  /** Cloud computers (with `cloud` and a lease): kept in line with their folders while this computer holds the lease;
   *  `cloud.door()` is what lane H's pairing door calls with a VM's token. */
  cloud: CloudPoint | undefined;
  close(): void;
}

/** The fenced items that are folders, by kind (lane C's layout names files and folders alike). Two folder kinds also
 *  name files, listed by their place in the MOSS home (`fence/layout.ts`): those are never made as folders, only the
 *  folder that holds them (INT, for lane J: the daemon's fence reaches the node with #292, and a home's
 *  `settings.json` made as a folder broke the settings, or crashed the start where the file was there). */
const FENCED_FOLDER_KINDS = new Set(["settings", "levels", "saved-rules", "connector-permissions", "trust", "user-layers", "plugin-oks", "plugin-data", "run-folder"]);
const FENCED_FILES_OF_FOLDER_KINDS: Readonly<Record<string, readonly string[]>> = {
  settings: ["settings.json", "sdk/settings.json"],
  trust: ["trust.json"],
};

/** Makes MOSS's fenced folders under its home if they aren't there yet, and the folders that hold its fenced files,
 *  so a name in another case finds them on disk (review B1: the folded fence is the guard; this is the second). */
export function makeFencedFolders(mossHome: string, fence: Pick<Fence, "fencedSet">): void {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const home = norm(mossHome);
  for (const item of fence.fencedSet()) {
    const p = norm(item.path);
    if (!p.startsWith(`${home}/`)) continue;
    const relative = p.slice(home.length + 1);
    const rest = relative.split("/");
    const isFolder = FENCED_FOLDER_KINDS.has(item.kind) && !(FENCED_FILES_OF_FOLDER_KINDS[item.kind] ?? []).includes(relative);
    const folder = isFolder ? rest : rest.slice(0, -1);
    if (folder.length === 0) continue;
    mkdirSync(join(mossHome, ...folder), { recursive: true, mode: 0o700 });
  }
}

declare const __MOSS_TEST_BUILD__: string | false | undefined;

/** Tests only: the acceptance's slow-holder row ("the engine answers while the other computer answers a file request
 *  slowly") names a file (`MOSS_TEST_TREE_SLOW_FILE`; a test build reads it, never a release build; a source engine is
 *  given it as `treeAnswerDelay`) whose number, while it is there, is how many ms this computer waits before answering
 *  each tree call. */
export function slowFileDelay(file: string | undefined = process.env.MOSS_TEST_TREE_SLOW_FILE): number {
  if (file === undefined || file === "") return 0;
  try {
    const ms = Number(readFileSync(file, "utf8").trim());
    return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 30_000) : 0;
  } catch {
    return 0;
  }
}

export function startComputerNode(o: ComputerNodeOptions): ComputerNode {
  const os = o.self.os ?? hostOs();
  if (o.fence) makeFencedFolders(o.mossHome, o.fence);
  const registry = new CoreComputerRegistry({
    clock: o.clock,
    // Its kind for agents: what it was given, else its home's record of the installed apps (`environment-kind.ts`), read once here.
    self: { name: o.self.name, device: o.self.device, os, hasDisplay: o.self.hasDisplay ?? true, kind: o.self.kind ?? installedAppsKind(o.mossHome), agents: o.self.agents ?? [] },
    store: o.store ?? new FileSelfStateStore(selfStatePath(o.mossHome)),
    ...(o.answers ? { devices: o.answers.devices, ledger: o.answers.ledger, render: o.answers.render } : {}),
    // A card raises a level only through the broker's own record (`cardRecord`; without it, none does), once: the
    // ids used are kept on disk under the home, so a restart doesn't make a card new again.
    ...(o.cardRecord ? { cardRecord: o.cardRecord } : {}),
    cardLedger: new FileAnswerLedger(usedCardsPath(o.mossHome), o.clock),
  });
  const botsRoot = join(o.mossHome, "bots");
  const bots = o.bots ?? (() => []);
  const fence = o.lease ? leaseFence(o.lease) : undefined;
  if (!o.lease) o.log?.("computers: no lease yet (no group): acts between environments carry no fencing token, and none is judged");
  // J-M2: the local MCP servers ticked here, and which computers run each (spec §9.1).
  const ticks: McpTicks = o.mcp?.ticks ?? new FileMcpTicks(mcpTicksPath(o.mossHome), () => {}, (line) => o.log?.(`computers: ${line}`));
  const localServers = () => o.mcp?.localServers?.() ?? [];
  // The one-time migration's snapshot: what this run lists at the node's start, once, whether or not it is empty
  // (`adopt` does nothing once there's a record). Never a bundled plugin's server, which runs by rule. What it ticks
  // goes to the other computers and the host (which starts them) at once, after the call that saw the listing.
  let adopted = false;
  const tickedHere = (): string[] => {
    const list = localServers();
    if (!adopted) {
      adopted = true;
      if (ticks.adopt?.(list.filter((s) => s.bundled !== true)) === true) queueMicrotask(() => ticksChanged());
    }
    // A bundled plugin's per-computer server runs here by rule unless the user unticked it here; any other only when
    // ticked (its plugin's OK here, Mirror, or the one-time migration), fail closed.
    return list.filter((s) => (s.bundled === true ? !ticks.unticked(s.server) : ticks.ticked(s.server, s.plugin))).map((s) => s.server);
  };
  const peers = new ComputerPeers({
    ...(fence ? { fence } : {}),
    mcpServers: tickedHere,
    registry, transport: o.transport, roots: () => ({ home: o.home, botsRoot, os, bots: bots() }), devices: o.devices,
    ...(o.botPlacement ? { placement: o.botPlacement } : {}), ...(o.log ? { log: o.log } : {}),
    ...(o.answers ? { render: o.answers.render } : {}), ...(o.askUser ? { ask: o.askUser } : {}), ...(o.carry ? { carry: o.carry } : {}),
  });
  // A computer's old name still finds it here, so a computer paired or renamed onto one is suffixed rather than refused.
  o.devices.setOldNames?.(() => registry.list().flatMap((c) => c.aliases.map((name) => ({ device: c.device, name }))));
  // Each tick change goes to the other computers at once, in the hello.
  const ticksChanged = (): void => {
    peers.announce();
    try { o.mcp?.onTicksChanged?.(); } catch (err) { o.log?.(`computers: the MCP host couldn't take a tick change: ${err instanceof Error ? err.message : String(err)}`); }
  };
  const mcpTicks: Pick<McpTicks, "installed" | "set"> = {
    installed: (plugin) => { ticks.installed(plugin); ticksChanged(); },
    set: (server, on) => { ticks.set(server, on); ticksChanged(); },
  };
  const mcpComputers = (server: string): string[] => {
    const self = registry.self().name;
    const out: string[] = [];
    for (const c of registry.list()) {
      if (c.name === self) {
        if (tickedHere().includes(server)) out.push(c.name);
      } else if (peers.mcpServers(c.device).includes(server)) {
        out.push(c.name);
      }
    }
    return out;
  };
  // Another computer's local servers, listed here from the computer running each (`mcp-listing.ts`).
  const known = o.mcp?.known;
  const remoteMcp = o.mcp && known
    ? new RemoteMcpListings({
      transport: o.transport, devices: o.devices, named: (d) => peers.mcpServers(d), onHello: (fn) => peers.onHello(fn), known,
      ...(o.log ? { log: o.log } : {}),
    })
    : undefined;
  const offMcpList = o.mcp
    ? serveMcpList({
      transport: o.transport,
      mayCall: (device) => { const d = o.devices.get(device); return d !== undefined && d.revokedAt === undefined && d.runsCore; },
      listing: () => {
        const here = new Set(tickedHere());
        return (o.mcp!.listing?.() ?? []).filter((l) => here.has(l.server));
      },
    })
    : () => {};
  /** `server` as another computer lists it, when this computer's host doesn't place it (asked per tool, as lane A's
   *  placement is), this computer's record still gives its plugin's server that key (asked again each time: the
   *  record may have changed since the fetch), and no local server here gives the key to a different plugin. */
  const remoteListing = (server: string, tool?: string): (McpListing & { here: { scope?: McpScope } }) | undefined => {
    if (!remoteMcp || !known || o.mcp!.placement(server, tool) !== undefined) return undefined;
    const devices = mcpComputers(server).map((n) => registry.get(n)?.device).filter((d): d is string => d !== undefined);
    const l = remoteMcp.listing(server, devices);
    if (l === undefined) return undefined;
    const here = known(l.plugin, l.name);
    if (here?.server !== server || here.home === true) return undefined;
    if (localServers().some((s) => s.server === server && s.plugin !== l.plugin)) return undefined;
    return { ...l, here };
  };
  const remotePlacement = (server: string): McpServerPlacement => ({ name: server, kind: "local", computers: mcpComputers(server) });
  const mcpRemoteServers = (kind: "bot" | "side-thread" | "agent" | "coding", bot?: string, ro?: { raw?: boolean }): BotMcpServer[] => {
    if (!remoteMcp) return [];
    const out: BotMcpServer[] = [];
    for (const server of remoteMcp.servers()) {
      const l = remoteListing(server);
      if (l === undefined || !kindServed(servedKinds(l.scope, l.here), kind, bot)) continue;
      const computers = mcpComputers(server);
      if (computers.length > 0) out.push(botServer(l, computers, ro?.raw === true));
    }
    // Raw (an attached session's tool search and `run_tool`, never a session's tools): also the servers of plugins installed only
    // on another of the person's computers, which this computer's registry doesn't know. Nothing of them is loaded, registered
    // or run here; a call runs on the computer that lists it, under its own rules.
    if (ro?.raw === true) {
      const byServer = new Map<string, McpListing[]>();
      for (const { listing } of remoteMcp.foreign()) byServer.set(listing.server, [...(byServer.get(listing.server) ?? []), listing]);
      for (const [server, ls] of byServer) {
        const l = ls[0]!;
        // Two computers giving one key to different plugins, a key this computer gives a server of its own, or one listed already: none.
        if (ls.some((x) => x.plugin !== l.plugin) || out.some((s) => s.server === server) || localServers().some((s) => s.server === server)) continue;
        if (o.mcp!.placement(server) !== undefined) continue;
        if (!kindServed(servedKinds(l.scope, undefined), kind, bot)) continue;
        const computers = mcpComputers(server);
        if (computers.length > 0) out.push(botServer(l, computers, true));
      }
    }
    return out;
  };
  /** A server only another computer runs, of a plugin this computer doesn't know: placed on the computers that run it, for
   *  `run_tool`'s call there (the router's `at`). */
  const foreignListed = (server: string): boolean =>
    remoteMcp !== undefined && o.mcp!.placement(server) === undefined && !localServers().some((s) => s.server === server)
    && remoteMcp.foreign().some((f) => f.listing.server === server);
  /** Mirror's install here: the server ticked on this computer, when its plugin has synced here. */
  const tickInstall: McpInstaller = async (server) => {
    if (!localServers().some((s) => s.server === server)) throw new ContractError("not_installed", `${server} isn't on ${registry.self().name} yet (its plugin hasn't synced here)`);
    mcpTicks.set(server, true);
  };
  // Only the owning engine can distinguish a saved legacy choice from an unrecognized one.
  const levelForPeer = (actor?: SessionActor) =>
    actor === "bot" && registry.effectiveBotLevel() === "read-only" ? undefined : registry.self().level;
  const holder = new LocalHolder({
    clock: o.clock,
    name: () => registry.self().name,
    aliases: () => registry.self().aliases,
    home: o.home,
    botsRoot,
    mossHome: o.mossHome,
    runsBot: (bot) => bots().includes(bot),
    os,
    level: levelForPeer,
    ...(o.peerEditRoots ? { peerEditRoots: o.peerEditRoots } : {}),
    ...(o.opensOn ? { opensOn: o.opensOn } : {}),
    watches: new FolderWatches(),
    ...(o.reviewer ? { reviewer: o.reviewer } : {}),
    ...(o.memoryChanged ? { memoryChanged: o.memoryChanged } : {}),
    ...(o.fence ? { fence: o.fence } : {}),
    ...(o.answers ? { answers: o.answers } : {}),
    ...(o.fileIdKey ? { fileIdKey: o.fileIdKey } : {}),
    ...(o.personReads ? { personReads: o.personReads } : {}),
    ...(o.patchStep ? { patchStep: o.patchStep } : {}), ...(o.patchJournal ? { patchJournal: o.patchJournal } : {}),
  });
  holder.settlePatches(o.log ?? ((line) => console.error(line)));
  const mayCall = (device: string) => {
    const d = o.devices.get(device);
    return d !== undefined && d.revokedAt === undefined && d.runsCore;
  };
  // One set of per-computer bulk slots for the tree service and the direct path (check 2's N3).
  const bulk = new BulkSlots();
  const service = new TreeService({
    ...(o.keptTimes ? { keptTimes: o.keptTimes } : {}),
    ...(fence ? { fence } : {}),
    bulk,
    transport: o.transport, holder, clock: o.clock, level: levelForPeer, mayCall,
    ...(o.answers ? { answers: o.answers } : {}), ...(o.executor ? { tools: o.executor } : {}),
    ...(o.reviewer ? { reviewer: o.reviewer } : {}), ...(o.personReads ? { personReads: o.personReads } : {}),
    ...(o.mcp ? { mcp: (call: Parameters<McpRouter["serveHere"]>[0]) => mcpRouter!.serveHere(call) } : {}),
    ...(o.mcp?.setting ? { mcpSetting: o.mcp.setting } : {}),
    ...(o.mcp?.perApp ? { mcpPerApp: o.mcp.perApp } : {}),
    ...(o.treeAnswerDelay !== undefined ? { answerDelay: o.treeAnswerDelay } : typeof __MOSS_TEST_BUILD__ === "string" ? { answerDelay: () => slowFileDelay() } : {}),
  });
  const offHolds = serveHolds({ transport: o.transport, registry, mayCall, ...(fence ? { fence } : {}) });
  const holds = new HoldRouter({ registry, transport: o.transport, ...(fence ? { fence } : {}) });
  const offMirror = serveMirror({
    transport: o.transport, self: () => registry.self().name, mayCall, clock: o.clock, ...(fence ? { fence } : {}),
    ...(o.mcp ? { install: o.mcp.install ?? tickInstall } : {}), ...(o.answers ? { answers: o.answers } : {}),
  });
  const localTerminals = new LocalTerminals(o.terminals ?? {});
  const offTerminals = serveTerminals({
    transport: o.transport, holder, terminals: localTerminals, level: () => registry.self().level, clock: o.clock, mayCall,
    ...(o.answers ? { answers: o.answers } : {}), ...(fence ? { fence } : {}),
  });
  const remotes = new Map<string, RemoteHolder>();
  // The person's phones that serve their MOSS folder (`tree/phone-holder.ts`).
  const phoneNamed = (name: string): TreePhone | undefined => {
    const low = name.toLowerCase();
    return o.phones?.list().find((p) => p.name.toLowerCase() === low || p.alias?.toLowerCase() === low);
  };
  const phoneHolders = new Map<string, PhoneHolder>();
  const phoneHolder = (name: string): PhoneHolder | undefined => {
    const phone = registry.get(name) === undefined ? phoneNamed(name) : undefined;
    if (phone === undefined || o.phones === undefined) return undefined;
    let h = phoneHolders.get(phone.device);
    if (h === undefined) {
      const { device, name: first } = phone;
      phoneHolders.set(device, (h = new PhoneHolder({
        link: o.phones.link, name: () => o.phones!.list().find((p) => p.device === device)?.name ?? first, level: () => registry.self().level,
        now: () => o.clock.now(), userHome: o.home, ...(o.personReads ? { personReads: o.personReads } : {}), ...(o.answers ? { answers: o.answers } : {}),
        ...(o.reviewer ? { reviewer: (c) => reviewerFor(o.reviewer!, askedParam(o.asked, c.as))(c) } : {}), ...(o.askUser ? { ask: o.askUser } : {}),
      })));
    }
    return h;
  };
  const holderFor = (name: string): Holder => {
    const c = registry.get(name);
    const phone = c === undefined ? phoneHolder(name) : undefined;
    if (phone !== undefined) return phone;
    if (!c) throw new ContractError("not_found", `no environment ${name}`);
    if (c.name === registry.self().name) return holder;
    let r = remotes.get(c.device);
    if (!r) {
      const device = c.device;
      r = new RemoteHolder({ transport: o.transport, device, computer: () => registry.byDevice(device)?.name ?? device, ...(o.askUser ? { ask: o.askUser } : {}), ...(o.asked ? { asked: o.asked } : {}), ...(fence ? { fence } : {}) });
      remotes.set(device, r);
    }
    return r;
  };
  const directory = peers.directory();
  const where = (name: string) => {
    const c = registry.get(name);
    const phone = c === undefined ? phoneNamed(name) : undefined;
    if (phone !== undefined) return { computer: phone.name, device: phone.device };
    if (!c) throw new ContractError("not_found", `no environment ${name}`);
    return { computer: c.name, device: c.name === registry.self().name ? null : c.device };
  };
  // The direct path (edit J8, review S1): this computer as the destination or the source of a move or copy.
  // A copy or a move from a phone, by its own params while it is under way: what stands for the link to it.
  const sending = new WeakMap<ReceiveParams, Pick<Link, "openStream" | "request">>();
  const xfer = serveTransfer({ transport: o.transport, holder, mayCall, bulk, sourceOf: (p) => sending.get(p), deviceFor: (path) => where(tree.computersFor([path])[0]!), ...(fence ? { fence } : {}) });
  /** A copy or a move with a phone at one end. This computer's end is judged as any session's call here (`TreeTools`' transfer, and each
   *  file as it lands); the phone's end here too, once for the whole, with one card. */
  const phoneTransfer = async (t: { from: string; to: string; move: boolean; source: string; destination: string; call: HolderCall; fromPhone: PhoneHolder | undefined; toPhone: PhoneHolder | undefined; session: string | undefined }): Promise<TransferResult> => {
    const self = registry.self().name, other = t.fromPhone === undefined ? t.source : t.toPhone === undefined ? t.destination : self;
    if (other !== self && (t.toPhone === undefined || t.move)) {
      throw new ContractError("refused", `${t.toPhone === undefined ? `${t.from} goes to ${other}` : `${t.from} moves to ${t.destination}`} in two steps: ${t.toPhone === undefined ? "copy" : "move"} it to home/${self}/… first, then on from there`);
    }
    const judge = t.toPhone ?? t.fromPhone!;
    const run = async (): Promise<TransferResult> => {
      if (t.toPhone !== undefined) {
        const source = t.fromPhone !== undefined ? await t.fromPhone.source(t.from, t.call) : other === self ? await sourceHere(holder, t.call, t.from, t.move) : await sourceThere(holderFor(other), t.from, t.call);
        return t.toPhone.receive(source, t.to, t.from, t.move, t.call);
      }
      const p: ReceiveParams = { from: t.from, to: t.to, move: t.move, ...actorField(t.call.as), level: t.call.level ?? registry.self().level, ...(t.session === undefined ? {} : { session: t.session }) };
      sending.set(p, t.fromPhone!.sendingLink(t.call));
      return xfer.receiveHere(p, t.call.as, t.call.here);
    };
    // Taking a copy from the phone only reads there.
    if (t.toPhone === undefined && !t.move) return run();
    return judge.judged(t.call, transferChange(t.move, t.from, t.to, t.source, t.destination), t.move ? "move" : "edit", run);
  };
  const tree: CoreTree = new CoreTree({
    directory, holder: holderFor, botComputer: (bot) => peers.botComputer(bot), phone: phoneNamed,
    transfer: async ({ from, to, move, source, destination, call }) => {
      const session = call.as.kind === "session" || call.as.kind === "peer" ? call.as.sessionId : undefined;
      const fromPhone = phoneHolder(source), toPhone = phoneHolder(destination);
      if (fromPhone !== undefined || toPhone !== undefined) {
        return phoneTransfer({ from, to, move, source, destination, call, fromPhone, toPhone, session });
      }
      // R1: asks the user up front for each holder whose level needs their answer, then sends the call once.
      return transferAsking({
        ...(fence ? { fence } : {}),
        transport: o.transport, holder, receiveHere: xfer.receiveHere, as: call.as, ...(call.origin === undefined ? {} : { origin: call.origin }), ...(call.afterAnswer === undefined ? {} : { afterAnswer: call.afterAnswer }), ...(call.cardNotice === undefined ? {} : { cardNotice: call.cardNotice }),
        source: where(source), destination: where(destination),
        params: {
          from, to, move, ...actorField(call.as), level: call.level ?? registry.self().level,
          ...(session === undefined ? {} : { session }),
          ...(call.answer ? { answer: call.answer } : {}),
        },
        ...(o.askUser ? { ask: o.askUser } : {}), ...(o.asked ? { asked: o.asked } : {}),
        ...(call.here === undefined ? {} : { here: call.here }),
        expectSource: xfer.expectSource,
      });
    },
  });
  const tools = new TreeTools({
    ...(o.keptTimes?.followAwayMs === undefined ? {} : { followAwayMs: o.keptTimes.followAwayMs }),
    ...(fence ? { fence } : {}),
    tree, directory, transport: o.transport,
    deviceOf: (name) => registry.get(name)?.device,
    ...(o.executor ? { local: { holder, executor: o.executor } } : {}),
    ...(o.askUser ? { ask: o.askUser } : {}), ...(o.asked ? { asked: o.asked } : {}),
  });
  const mcpRouter: McpRouter | undefined = o.mcp
    ? new McpRouter({
      ...(fence ? { fence } : {}),
      tree, holder, directory, transport: o.transport, deviceOf: (name) => registry.get(name)?.device,
      // A local server runs on the computers ticked for it, wherever they are, once the host lists its local servers
      // (`localServers`): then the host's placement says only its kind. A host that doesn't list them places its own.
      // Asked per tool (lane A: servers can share a name); the ticks are per server, so every tool of a local server
      // runs on the same computers. A server the host doesn't place but another computer lists runs on the computers
      // that run it.
      placement: (server, tool) => {
        const p = o.mcp!.placement(server, tool);
        if (p === undefined) return remoteListing(server, tool) === undefined && !foreignListed(server) ? undefined : remotePlacement(server);
        // (One used at home only is on this computer alone, as the host says.)
        return p.kind === "local" && p.home !== true && o.mcp!.localServers !== undefined ? { ...p, computers: mcpComputers(server) } : p;
      },
      fields: (server, session, tool) => {
        const l = remoteListing(server, tool);
        return l === undefined ? o.mcp!.fields(server, session, tool) : placementFields(remotePlacement(server), l.tools).fields;
      },
      call: o.mcp.call, scratch: o.mcp.scratch, ...(o.mcp.peerFiles ? { peerFiles: o.mcp.peerFiles } : {}),
      ...(o.askUser ? { ask: o.askUser } : {}), ...(o.asked ? { asked: o.asked } : {}),
    })
    : undefined;
  const terminals = new TerminalRouter({
    transport: o.transport,
    ...(fence ? { fence } : {}),
    self: () => registry.self().name,
    local: { holder, terminals: localTerminals, level: () => registry.self().level },
    computer: (name) => {
      const c = registry.get(name);
      return c ? { computer: c.name, device: c.device, online: c.state === "online", level: c.level } : undefined;
    },
    ...(o.askUser ? { ask: o.askUser } : {}),
  });

  let rootReady: Promise<void> = Promise.resolve();
  let offRoot = () => {};
  if (o.treeRoot !== undefined) {
    const root = o.treeRoot;
    const make = () => {
      rootReady = rootReady.then(() => ensureTreeRoot({ root, self: registry.self().name, home: o.home, botsRoot, os }))
        .catch((e) => o.log?.(`tree: the tree folder at ${root} can't be made: ${(e as Error).message}`));
    };
    make();
    let name = registry.self().name;
    // A rename moves this computer's own link in the tree folder.
    offRoot = registry.watch((change) => {
      if (change.type !== "computer" || change.computer.device !== o.self.device || change.computer.name === name) return;
      name = change.computer.name;
      make();
    });
  }
  // Cloud computers: only the lease's holder makes, resizes and deletes VMs, so two computers never act on one folder
  // (#254's review, B1). Without a lease (no group yet) there is no main computer, and the cloud never runs.
  let cloud: CloudPoint | undefined;
  let offCloud: (() => void) | undefined;
  let offMain = () => {};
  if (o.cloud && !o.lease) o.log?.("computers: no lease yet (no group): cloud environments wait for a main environment");
  if (o.cloud && o.lease) {
    const c = o.cloud;
    const authority = leaseAuthority(o.lease);
    const vms = new CloudComputers({
      clock: o.clock, store: new FileCloudStateStore(o.mossHome), provider: pluginProviders(c.plugins, c.host), providerIds: () => providerIds(c.plugins),
      authority, confirm: c.confirm, userData: c.userData, ...(c.imageReady ? { imageReady: c.imageReady } : {}), ...(c.dropTicket ? { dropTicket: c.dropTicket } : {}), isPaired: (name) => registry.get(name) !== undefined,
      ...(c.makeMain ? { makeMain: c.makeMain } : {}), ...(o.log ? { log: o.log } : {}),
    });
    const active = () => authority.canAct() && authority.tenure() !== undefined;
    const point = new CloudPoint({ registry: c.plugins, cloud: vms, active, ...(o.log ? { log: o.log } : {}) });
    cloud = point;
    const follow = () => {
      if (active() && !offCloud) offCloud = point.start();
      else if (!active() && offCloud) {
        offCloud();
        offCloud = undefined;
        // No longer the main: the join tickets this computer opened are no longer its to confirm.
        c.abandonTickets?.();
      }
    };
    follow();
    offMain = o.lease.watch(follow);
  }
  return {
    registry, peers, holder, service, tree, tools, terminals, holds, bulk, mcp: mcpRouter, cloud,
    terminalCount: () => localTerminals.count,
    appConnected: () => {
      if (registry.self().kind !== "desktop") registry.updateSelf({ kind: "desktop" });
    },
    mcpComputers,
    mcpTicks, mcpListedAnew: () => peers.announce(),
    mcpRemoteServers,
    mcpUiTools: (computer, server) => {
      const device = registry.get(computer)?.device;
      return device === undefined ? [] : (remoteMcp?.toolsOn(device, server) ?? []).map((t) => ({ name: t.name, ...(t.ui === undefined ? {} : { ui: t.ui }) }));
    },
    mcpAsksPerApp: (computer, server, tool) => {
      const device = registry.get(computer)?.device;
      return device !== undefined && remoteMcp?.asksPerApp(device, server, tool) === true;
    },
    mirror: (server, config, computers, session) => mirror({
      transport: o.transport, directory, deviceOf: (name) => registry.get(name)?.device, server, config, computers,
      ...(session ? { session } : {}), ...(o.askUser ? { ask: o.askUser } : {}), ...(fence ? { fence } : {}),
    }),
    treeRootReady: () => rootReady,
    readRulesChanged: async () => {
      const self = registry.self().device;
      const sent: Promise<unknown>[] = [];
      for (const d of o.devices.list()) {
        if (d.id === self || d.revokedAt !== undefined || !d.runsCore) continue;
        sent.push(o.transport.connect(d.id).then((link) => link.notify(READ_RULES_NOTICE, { at: o.clock.now() }, { priority: "control" }), () => {}));
      }
      await Promise.all(sent);
    },
    onReadRules: (fn) => o.transport.onNotify(READ_RULES_NOTICE, (_params, from) => {
      const d = o.devices.get(from);
      if (d === undefined || d.revokedAt !== undefined || !d.runsCore || d.computer === undefined) return;
      fn(d.computer);
    }),
    close: () => {
      o.devices.setOldNames?.(undefined);
      fence?.close();
      offMain();
      offCloud?.();
      offRoot();
      terminals.dispose();
      offMirror();
      offMcpList();
      remoteMcp?.close();
      offHolds();
      offTerminals();
      localTerminals.closeAll();
      tools.close();
      xfer.close();
      service.close();
      for (const r of remotes.values()) r.close();
      holder.watches.close();
      peers.close();
    },
  };
}
