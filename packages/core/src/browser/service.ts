import { attachFirst } from "../tree/attach-first";
// The MOSS Browser's API in the core (spec §12.1; plan §4 L, M1). Plugins with `browser`, and the browser view, call
// these through lane B's `browser.*` methods; on a desktop the tabs themselves live in the app's Electron, which this
// service drives with `app.tab.open`, `app.tab.command` and `app.tab.list`, and which reports back with
// `browser.report`. The transport between the two is lane E's (the always-on pair); this file only needs the
// `AppTabPort` it hands over.
//
// What the core decides, before anything reaches the app:
// * who may touch a tab: a bot's session only its bot's tabs, a session without a bot only its own, the person's
//   only with their OK for that session (ruling R10: a card per session, never the default), a plugin acting as
//   itself only its own partition's (B-M1's contract review S1), the person (a layer acting for them) any tab;
// * while the person holds a tab in the view, every command on it but theirs is refused (the control lease, §12.1),
//   except looking at it (`tabs`, `screenshot`, DevTools events);
// * the DevTools allow list, the URL rule, and a point from a picture taken at another size;
// * a tab that stopped drawing gives an error, never an old picture.
import { createHash, randomBytes } from "node:crypto";
import {
  AGENT_VIEWPORT, isBrowserUrlAllowed, type AppTabCommand, type AppTabEvent, type BrowserNetworkConfig, type Screenshot,
  type ScreenshotFormat, type TabOwner, type TabPlace, type TabView, type Viewport,
} from "./contract";
import { checkProxySetting, DEFAULT_PROXY_SETTING } from "./proxy";
import { PublicPages } from "./public-page";
import type { ApprovalRequest } from "../contracts/approval-broker";
import type { DeviceRegistry } from "../contracts/device-registry";
import { BrowserError, checkCdpMethod, checkPoint, checkViewport, partitionFor, sameOwner } from "./policy";
import { RemoteBrowsers, type BrowserPeers } from "./peers";
import { type ElsewhereOptions, TabsElsewhere } from "./elsewhere";
import { PhoneBrowsers, type PhoneBrowsersOptions, type PhonePlace } from "./phone";
import { TabStreams, type TabStreamsOptions } from "./stream";
import { type SeenFrame, TabPictures, type TabPicturesOptions } from "./tab-pictures";
import type { StreamChunk, StreamCodec } from "./contract";
import { DEVICE_RESETS, deviceCalls, majorOf } from "./device-calls";

/** Who is calling. The transport decides it (lane B's caller check): a layer acting for the person is `user`, a
 *  session's call is `agent`, and so is a plugin's call made while it serves a session's tool call (ruling R7: the core
 *  binds that session from the tool call's own context, never from anything the plugin says), and a plugin's own
 *  code is `plugin`. */
export type BrowserCaller =
  | { kind: "user" }
  /** `device`: another computer's session, by the device on the authenticated link its call came on (never by what
   *  the call says). Such a caller never reaches the person's own tabs here, and its session's tabs are its own
   *  (device, session) pair's: `peerSessionId`. */
  | { kind: "agent"; bot?: string; session?: string; device?: string }
  | { kind: "plugin"; pluginId: string }
  | { kind: "core" };

/** The protocol's `Caller` (lane B's `common.ts`), as far as the browser reads it. */
export type ProtocolCaller =
  | { kind: "user" }
  | { kind: "session"; sessionId: string; bot?: string }
  | { kind: "plugin"; pluginId: string }
  | { kind: "core" }
  | { kind: "peer"; device: string; sessionId?: string; bot?: string };

/** The browser's caller for a protocol caller, for lane B's transport. Pass the session a plugin is serving a tool
 *  call for, when it is (R7); the plugin's own id is then never the caller. Another computer's session (`peer`) is
 *  held to the same rules as one of the same bot here; the core itself (routines, hooks) is its own kind, as a
 *  plugin's own code is held. */
export function browserCallerOf(caller: ProtocolCaller, servingToolCallOf?: Extract<ProtocolCaller, { kind: "session" | "peer" }>): BrowserCaller {
  const c = servingToolCallOf ?? caller;
  switch (c.kind) {
    case "user":
      return { kind: "user" };
    case "session":
      return { kind: "agent", ...(c.bot !== undefined ? { bot: c.bot } : {}), session: c.sessionId };
    case "peer":
      return { kind: "agent", device: c.device, ...(c.bot !== undefined ? { bot: c.bot } : {}), ...(c.sessionId !== undefined ? { session: c.sessionId } : {}) };
    case "plugin":
      return { kind: "plugin", pluginId: c.pluginId };
    case "core":
      return { kind: "core" };
  }
}

/** The session id a tab of another computer's session is owned by here: its (device, session) pair, hashed, so no
 *  peer's session ever shares a local session's tabs or partition, nor another device's of the same id. */
export function peerSessionId(device: string, session: string): string {
  return `peer:${createHash("sha256").update(`${device}\u0000${session}`).digest("hex").slice(0, 40)}`;
}

/** The app's side of the browser, as lane E's transport hands it to the core. */
export interface AppTabPort {
  open(args: { id: string; owner: TabOwner; url?: string; place: TabPlace; publicPage?: string[] }): Promise<TabView>;
  /** `app.panel.open`: a plugin's panel of a session, drawn out of sight as a tab. */
  openPanel?(args: { id: string; session: string; panel: string; title: string; viewport: Viewport }): Promise<TabView>;
  command(id: string, command: AppTabCommand): Promise<unknown>;
  list(): Promise<TabView[]>;
  /** `app.browser.configure`: the proxy setting and the bots allowed their LAN (R13, R14). */
  configure(config: BrowserNetworkConfig): Promise<void>;
  /** The running program behind this port, where a new port stands for the same one (`app-port.ts` makes one per call): the settings are
   *  told once to each. Left out: the port itself. */
  program?: object;
}

export type BrowserEvent =
  | { type: "tab_changed"; tab: TabView }
  | { type: "tab_closed"; id: string; computer: string };

export type CdpListener = (method: string, params: unknown) => void;

interface Entry {
  view: TabView;
  /** A tab on the person's phone: the phone's port, and the phone's device (only it may report on the tab). */
  phone?: { port: AppTabPort; device: string };
  /** A plugin's panel drawn for another device (`openPanel`): `<session> <panel>`. It has no address, so it isn't opened again after a restart. */
  panel?: string;
  /** When the app said the tab stopped drawing; cleared by its next change. */
  stalledSince?: number;
  /** What the app last said of it. */
  reported?: TabView;
  listeners: Set<CdpListener>;
}

/** The card that asks the person whether a session may use their own browser (R10), as lane D's `SessionGrants`
 *  takes it (its `GrantCard`): the grant makes it a `confirm` card, which no level or saved rule answers, and adds the
 *  session, its bot and its turn's origin. Its strings are the core's own. */
export type PersonsBrowserCard = Omit<ApprovalRequest, "kind" | "session" | "bot" | "origin" | "ruleKey" | "options">;

export function personsBrowserCard(computer: string): PersonsBrowserCard {
  return {
    computers: [computer],
    effect: "screen",
    fields: {
      title: { type: "text", text: "Use your own browser?" },
      what: { type: "text", text: "This session asks to use your own browser tabs, with your sign-ins. A yes holds for this session only." },
    },
  };
}

/** R10's grant, kept by lane D: whether a session holds it, and asking the person with the card once per session.
 *  The browser never records a grant itself. `personsBrowserGrants` makes one from D's `SessionGrants`. */
export interface PersonsBrowserGrants {
  has(session: string): boolean;
  /** True on the person's yes on the card (or a yes they gave this session before). */
  ensure(session: string, card: PersonsBrowserCard, opts?: { signal?: AbortSignal }): Promise<boolean>;
}

/** Lane D's grant key for the person's own browser partition (`USER_BROWSER_PARTITION_GRANT` in
 *  `sessions/grants.ts`, #176). */
export const USER_BROWSER_PARTITION_GRANT = "browser.partition.user";

/** Lane D's `SessionGrants`, as far as the browser uses it. Its `ensure` grants only on the person's own yes on the
 *  card (#176's fix for review B1: a broker's yes by level or rule grants nothing). */
export interface SessionGrantsPort {
  has(session: string, key: string): boolean;
  ensure(session: string, key: string, card: PersonsBrowserCard, opts?: { signal?: AbortSignal }): Promise<{ allowed: boolean; by?: string }>;
}

/** The browser's grants port over lane D's `SessionGrants`. A decision counts only when it is allowed and came from
 *  the card or a grant the card made before (`by: "card"` or `"grant"`), whatever the grants object says: the
 *  browser checks again, so a grants object without D's fix still can't open the person's browser without a card. */
export function personsBrowserGrants(grants: SessionGrantsPort): PersonsBrowserGrants {
  return {
    has: (session) => grants.has(session, USER_BROWSER_PARTITION_GRANT),
    ensure: async (session, card, opts) => {
      const d = await grants.ensure(session, USER_BROWSER_PARTITION_GRANT, card, opts);
      return d.allowed === true && (d.by === "card" || d.by === "grant");
    },
  };
}

export interface BrowserServiceOptions {
  /** This computer's name. */
  computer: string;
  /** The user's other computers (lane J) and the link to them (lane H): a call that names another computer goes
   *  there, and that computer's browser answers under its own rules (`peers.ts`). Without them, only this one. */
  peers?: BrowserPeers;
  /** Lane D's session grants. Without them no session ever drives the person's own browser. */
  grants?: PersonsBrowserGrants;
  /** The app's port, or undefined while no app runs on this computer. Where no app runs at all (a server), the
   *  headless shell's port (`headless/`). */
  app: () => AppTabPort | undefined;
  /** The streamed view (`browser.stream`, `stream.ts`): its link to each viewer's device. Default: the peers' link;
   *  without either, nothing streams. `tuning`, `ended` and the rest are `TabStreams`' own options. */
  streams?: Partial<Omit<TabStreamsOptions, "computer" | "app">>;
  /** Lane H's devices: a device revoked loses its streams at once, whether or not its link has gone down yet. */
  devices?: Pick<DeviceRegistry, "watch">;
  /** Where each session is attached (`tree/computer-tools.ts`): the environment's name (another computer's, or a phone's place
   *  name), or undefined for this computer. The Browser tool opens a session's new tab there. Also given later with `servePlaces`. */
  placeOf?: (session: string) => string | undefined;
  /** The person's phones as places for tabs (`phone.ts`). Also given later with `servePhones`, once the links are up. */
  phones?: Omit<PhoneBrowsersOptions, "sink" | "computerNamed"> & { devices?: Pick<DeviceRegistry, "watch"> };
  /** The network settings to start with: the proxy setting (Settings' `browser.proxy`) and the bots whose LAN
   *  setting is on (lane D's bot settings). `configure` changes them. */
  network?: BrowserNetworkConfig;
  emit?: (event: BrowserEvent) => void;
  /** The newest frame this environment has of a tab without being asked (`tab-pictures.ts`). */
  latestFrame?: (tab: string) => SeenFrame | undefined;
  /** Makes a picture small enough for a phone's link (a test's own). */
  shrinkPicture?: TabPicturesOptions["shrink"];
  newId?: () => string;
  now?: () => number;
  log?: (line: string) => void;
}

/** When a telling of the network settings that failed is made again: the first time, the second, and every one after. */
const TELL_AGAIN_MS = [1_000, 5_000, 30_000] as const;

/** What a phone's answer means for a tab on it: the tab is not there any more. */
const PHONE_TAB_GONE: ReadonlySet<string> = new Set(["no_app", "no_tab", "tab_closed", "no_computer"]);

const NO_APP = "the MOSS app isn't running on this environment, so neither is its browser; it starts again by itself";

export class BrowserService {
  readonly publicPages: PublicPages;
  private readonly entries = new Map<string, Entry>();
  private readonly now: () => number;
  private readonly newId: () => string;
  private network: BrowserNetworkConfig;
  private readonly listeners = new Set<(event: BrowserEvent) => void>();
  /** Tabs being opened now: the app may report them before `open` answers. */
  private readonly opening = new Set<string>();
  /** Of those, the ones the app said closed before `open` answered: never registered, never reopened. */
  private readonly closedWhileOpening = new Set<string>();
  private readonly remote: RemoteBrowsers | undefined;
  private streams: TabStreams | undefined;
  private readonly pictures: TabPictures;

  constructor(private readonly opts: BrowserServiceOptions) {
    this.now = opts.now ?? Date.now;
    this.newId = opts.newId ?? (() => `tab_${randomBytes(9).toString("base64url")}`);
    this.pictures = new TabPictures({
      ask: async (tab) => (await this.screenshot({ kind: "user" }, tab, { format: "jpeg", quality: 80 })).data,
      ...(opts.latestFrame !== undefined ? { latest: opts.latestFrame } : {}), ...(opts.shrinkPicture !== undefined ? { shrink: opts.shrinkPicture } : {}), now: this.now,
    });
    this.publicPages = new PublicPages({ app: opts.app, newId: this.newId, before: (app) => this.tell(app) });
    this.network = checkNetwork(opts.network ?? { proxy: DEFAULT_PROXY_SETTING, lanBots: [] });
    this.remote = opts.peers !== undefined ? new RemoteBrowsers(opts.peers, (e) => this.emit(e)) : undefined;
    const transport = opts.streams?.transport ?? opts.peers?.transport;
    this.streams = transport !== undefined ? new TabStreams({ ...opts.streams, transport, computer: opts.computer, app: opts.app, ended: (info) => this.streamEnded(info) }) : undefined;
    this.offDevices = opts.devices?.watch((change) => { if (change.type === "revoked") this.deviceRevoked(change.id); });
    if (opts.phones !== undefined) this.servePhones(opts.phones);
  }

  private phones: PhoneBrowsers | undefined;
  private offPhoneDevices: (() => void) | undefined;

  /** Makes the person's paired phones places for tabs. Once: a service that already has them keeps them. */
  servePhones(o: Omit<PhoneBrowsersOptions, "sink" | "computerNamed"> & { devices?: Pick<DeviceRegistry, "watch"> }): boolean {
    if (this.phones !== undefined) return false;
    const { devices, ...rest } = o;
    this.phones = new PhoneBrowsers({
      ...rest,
      computerNamed: (name) => name === this.opts.computer || this.opts.peers?.computer(name) !== undefined,
      sink: {
        changed: (device, tab) => { if (this.entries.get(tab.id)?.phone?.device === device) this.report([{ kind: "changed", tab }]); },
        closed: (device, id, by) => { if (this.entries.get(id)?.phone?.device === device) this.report([{ kind: "closed", id, by }]); },
        held: (device, id, held) => { if (this.entries.get(id)?.phone?.device === device) this.hold(id, held); },
        stalled: (device, id, sinceMs) => { if (this.entries.get(id)?.phone?.device === device) this.report([{ kind: "stalled", id, sinceMs }]); },
        gone: (device) => this.phoneGone(device),
      },
    });
    if (devices !== undefined) this.offPhoneDevices = devices.watch((change) => { if (change.type === "revoked") this.deviceRevoked(change.id); });
    return true;
  }

  /** Whether `name` picks a paired phone (its place name, or its device name as the person wrote it). */
  isPhoneNamed(name: string): boolean {
    return this.phones?.resolve(name) !== undefined;
  }

  /** The person's phones as places for tabs, by the name a tab's `computer` carries for them. */
  phonePlaces(): { name: string; device: string }[] {
    return this.phones?.places() ?? [];
  }

  /** The person's phones as environments (`list_environments`): each online only while its app is open and connected. In memory. */
  phoneEnvironments(): PhonePlace[] {
    return this.phones?.environments() ?? [];
  }

  #attachedMode: ((session: string) => boolean) | undefined;
  #placeOf: ((session: string) => string | undefined) | undefined;

  /** Gives the service where each session is attached (the daemon knows it once its sessions' book is up). */
  servePlaces(fn: (session: string) => string | undefined, attached?: (session: string) => boolean): void {
    this.#attachedMode = attached;
    this.#placeOf = fn;
  }

  /** Where a session's new tab opens: the environment it is attached to (another computer's name or a phone's place name), or
   *  this computer. */
  placeOf(session: string): string {
    let at: string | undefined;
    try { at = (this.#placeOf ?? this.opts.placeOf)?.(session); } catch { at = undefined; }
    return at === undefined || at === "" ? this.opts.computer : at;
  }

  /** The tabs of `owner` the caller may use, wherever they are: this computer's, the phones', and the other computers' this
   *  computer reached for it (as last seen: a computer that is off still has its tabs listed, where they are). */
  ownTabs(caller: BrowserCaller, owner: TabOwner): TabView[] {
    return [...this.tabs(caller, { owner }), ...(this.remote?.views(owner) ?? [])];
  }

  private offDevices: (() => void) | undefined;

  /** Gives a service built without a link (the daemon's browser starts before it knows the links' transport) the link
   *  its viewers' streams go on. Once: a service that already streams keeps its link. Returns whether it took it. */
  serveStreams(o: { transport: TabStreamsOptions["transport"]; devices?: Pick<DeviceRegistry, "watch"> }): boolean {
    if (this.streams !== undefined) return false;
    this.streams = new TabStreams({ ...this.opts.streams, transport: o.transport, computer: this.opts.computer, app: this.opts.app, ended: (info) => this.streamEnded(info) });
    if (this.offDevices === undefined) this.offDevices = o.devices?.watch((change) => { if (change.type === "revoked") this.deviceRevoked(change.id); });
    return true;
  }

  private readonly streamEndListeners = new Set<(info: Parameters<NonNullable<TabStreamsOptions["ended"]>>[0]) => void>();

  private streamEnded(info: Parameters<NonNullable<TabStreamsOptions["ended"]>>[0]): void {
    try { this.opts.streams?.ended?.(info); } catch { /* the option's own */ }
    for (const fn of [...this.streamEndListeners]) {
      try { fn(info); } catch { /* listeners never break the browser */ }
    }
  }

  /** A viewer's stream ended (stopped, its tab closed, its device went, or the link cut it): for what holds on a stream. */
  onStreamEnded(fn: (info: { stream: string; tab: string; device: string; reason: "stopped" | "closed" | "gone" | "failed" }) => void): () => void {
    this.streamEndListeners.add(fn);
    return () => this.streamEndListeners.delete(fn);
  }

  /** The tab and device of a stream a viewer is watching now (the id `browser.stream` answered), or undefined. */
  streamViewer(stream: string): { tab: string; device: string } | undefined {
    return this.streams?.viewerOf(stream);
  }

  /** A device was revoked: every stream to it ends now (its link is cut too, but not necessarily first). */
  deviceRevoked(device: string): void {
    this.streams?.deviceGone(device);
    // A revoked phone's browser.phone stream closes at once and its tabs are gone.
    this.phones?.deviceGone(device);
    this.phoneGone(device);
  }

  /** A phone's tabs are no longer there (it slept, was unpaired, or MOSS closed on it): the engine forgets them, so a bot
   *  is never held to a tab it can't reach. */
  private phoneGone(device: string): void {
    for (const e of [...this.entries.values()]) if (e.phone?.device === device) this.forget(e.view.id);
  }

  /** `browser.stream`: this computer's tab as video to another device (`device`, the caller's own, from its link), or
   *  that stream stopped. Streaming only looks at the tab, so a tab the person holds streams too. */
  async stream(caller: BrowserCaller, id: string, args: { on: boolean; maxKbps?: number; codecs?: StreamCodec[]; window?: number }, device: string): Promise<{ stream?: string; window?: number; relayed?: true; mode?: "stills" }> {
    if (this.entry(caller, id, { lookOnly: true }).phone !== undefined) throw new BrowserError("not_yours", "a tab on the phone is watched on the phone; it isn't streamed");
    // Another computer's session streams to its own device only: the one on the authenticated link its call came on.
    if (caller.kind === "agent" && caller.device !== undefined && caller.device !== device) {
      throw new BrowserError("not_yours", "a stream goes to the device that asked for it, not to another one");
    }
    if (this.streams === undefined) throw new BrowserError("no_computer", "this environment has no link to other devices, so it streams no tab");
    if (args.maxKbps !== undefined && (!Number.isInteger(args.maxKbps) || args.maxKbps < 50 || args.maxKbps > 50_000)) {
      throw new BrowserError("bad_viewport", "maxKbps is a whole number from 50 to 50000");
    }
    if (!args.on) {
      await this.streams.stop({ tab: id, device });
      return {};
    }
    const started = await this.streams.start({ tab: id, device, ...(args.maxKbps !== undefined ? { maxKbps: args.maxKbps } : {}), ...(args.codecs !== undefined ? { codecs: args.codecs } : {}), ...(args.window !== undefined ? { window: args.window } : {}) });
    // The window is told only to a receiver that asked for one, and `relayed`/`mode` only on a relayed link: an older
    // receiver's answer is as it was.
    return { stream: started.stream, ...(args.window !== undefined ? { window: started.window } : {}), ...(started.mode !== undefined ? { relayed: true as const, mode: started.mode } : {}) };
  }

  /** `browser.picture`: the newest picture of this computer's tab, for a device that may watch it (`stream`'s own rule). It starts no stream. */
  async picture(caller: BrowserCaller, id: string, after?: number): Promise<{ image?: { number: number; width: number; height: number; data: string }; loading?: true }> {
    const entry = this.entry(caller, id, { lookOnly: true });
    if (entry.phone !== undefined) throw new BrowserError("not_yours", "a tab on the phone is watched on the phone; it isn't shown from here");
    const image = await this.pictures.newest(entry.view, after);
    return image === undefined ? {} : image === "loading" ? { loading: true } : { image };
  }

  /** A streamed tab's chunk from the app (lane E's carriage of the app's `streamData`), or from the headless shell. */
  streamData(stream: string, chunk: StreamChunk): void {
    this.streams?.data(stream, chunk);
  }

  /** The app went (its pair dropped, or it is restarting): every stream it was encoding ends. */
  appGone(): void {
    this.streams?.appGone();
  }

  /** Every event the service emits (this computer's tabs, and the other computers' tabs it reached), besides
   *  `opts.emit`: the holder's side of `peers.ts` listens here. */
  onEvent(fn: (event: BrowserEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Stops listening to other computers. */
  dispose(): void {
    clearTimeout(this.tellAgain);
    this.publicPages.dispose();
    this.offDevices?.();
    this.streams?.close();
    this.remote?.dispose();
    this.elsewhere?.dispose();
    this.phones?.dispose();
    this.offPhoneDevices?.();
    this.listeners.clear();
  }

  // -----------------------------------------------------------------------------------------------
  // The settings (R13's per-bot LAN, R14's proxy)
  // -----------------------------------------------------------------------------------------------

  /** The network settings now. */
  get networkConfig(): BrowserNetworkConfig {
    return { proxy: this.network.proxy, lanBots: [...this.network.lanBots] };
  }

  /** A setting changed (`daemon.ts` calls this when `browser.proxy` or a bot's LAN setting changes): the app (or the
   *  headless shell) gets the whole set at once. Without an app it is kept, and told when one is there (`pagesProgramChanged`). */
  async configure(config: BrowserNetworkConfig): Promise<void> {
    this.network = checkNetwork(config);
    const app = this.opts.app();
    if (app !== undefined) await this.tell(app);
  }

  private told: { program: object; config: BrowserNetworkConfig | undefined; done: Promise<void> } | undefined;
  private tellAgain: ReturnType<typeof setTimeout> | undefined;
  private failedTells = 0;

  /** The program that runs the pages may be another one, or the same one back: it is told now, not at its next tab. It may have pages open from
   *  before, on the settings of then. */
  pagesProgramChanged(): void {
    if (this.told !== undefined) this.told.config = undefined;
    this.failedTells = 0;
    this.tellSoon(0);
  }

  /** A telling that failed is made again while the program is there: open pages stay on the old settings until it takes the new ones. */
  private tellSoon(ms: number): void {
    clearTimeout(this.tellAgain);
    this.tellAgain = setTimeout(() => {
      const app = this.opts.app();
      if (app !== undefined) void this.tell(app).catch(() => undefined);
    }, ms);
    this.tellAgain.unref?.();
  }

  /** Tells the program that runs the pages the settings, unless it has them: at each change, and before a program that is new here opens
   *  its first tab, so no page connects before its proxy and its LAN setting are in place. One set after another, never two at once. */
  private tell(app: AppTabPort): Promise<void> {
    const program = app.program ?? app, config = this.network, before = this.told?.program === program ? this.told : undefined;
    if (before?.config === config) return before.done;
    const done: Promise<void> = (before?.done ?? Promise.resolve()).catch(() => undefined)
      .then(() => app.configure({ proxy: config.proxy, lanBots: [...config.lanBots] }))
      .then(() => { if (this.told?.done === done) this.failedTells = 0; }, (e) => {
        if (this.told?.done === done) {
          this.told = undefined;
          const next = TELL_AGAIN_MS[Math.min(this.failedTells++, TELL_AGAIN_MS.length - 1)]!;
          if (this.failedTells <= TELL_AGAIN_MS.length) this.opts.log?.(`the network settings didn't reach the program that runs the pages, asked again in ${next / 1000} s: ${e instanceof Error ? e.message : String(e)}`);
          this.tellSoon(next);
        }
        throw appFailed(e);
      });
    this.told = { program, config, done };
    return done;
  }

  // -----------------------------------------------------------------------------------------------
  // The API (`browser.*`)
  // -----------------------------------------------------------------------------------------------

  /** This computer's name, as its tabs carry it. */
  get computerName(): string { return this.opts.computer; }

  /** `browser.tabs`: this computer's tabs, or another computer's when `computer` names one. */
  async list(caller: BrowserCaller, filter: { owner?: TabOwner; computer?: string } = {}): Promise<TabView[]> {
    // The person's own look has the tabs shown here from another environment with it (`elsewhere.ts`).
    if (filter.computer === undefined) return [...this.tabs(caller, filter), ...(caller.kind === "user" ? this.elsewhere?.views(filter.owner) ?? [] : [])];
    if (filter.computer === this.opts.computer) return this.tabs(caller, filter);
    const phone = this.phones?.resolve(filter.computer);
    if (phone !== undefined) return this.tabs(caller, { ...filter, computer: phone.name });
    if (caller.kind === "user" && this.elsewhere !== undefined) return this.elsewhere.views(filter.owner).filter((t) => t.computer === filter.computer);
    return this.peer(filter.computer).list(caller, filter.computer, filter.owner);
  }

  /** This computer's tabs the caller may use (another computer's: `list`). */
  tabs(caller: BrowserCaller, filter: { owner?: TabOwner; computer?: string } = {}): TabView[] {
    if (filter.computer !== undefined && filter.computer !== this.opts.computer && this.phones?.resolve(filter.computer) === undefined) return [];
    return [...this.entries.values()]
      .map((e) => e.view)
      .filter((v) => (filter.computer === undefined || v.computer === (this.phones?.resolve(filter.computer)?.name ?? filter.computer)) && this.mayTouch(caller, v.owner) && (filter.owner === undefined || sameOwner(filter.owner, v.owner)))
      .map((v) => ({ ...v }));
  }

  /** `browser.open`. `show` puts it in that view at once (B-M1's shape; `true`, M1's, means headless). */
  async open(caller: BrowserCaller, args: { owner: TabOwner; url?: string; show?: boolean | { view: string; viewport: Viewport }; computer?: string }): Promise<TabView> {
    const phone = args.computer !== undefined && args.computer !== this.opts.computer ? this.phones?.resolve(args.computer) : undefined;
    if (args.computer !== undefined && args.computer !== this.opts.computer && phone === undefined) {
      if (args.url !== undefined) this.checkUrl(args.url);
      if (caller.kind === "user" && args.owner.kind === "session" && args.url !== undefined && this.elsewhere !== undefined) {
        const tab = await this.elsewhere.open(args.owner.session, args.computer, args.url);
        return typeof args.show === "object" ? this.show(caller, tab.id, args.show.view, args.show.viewport) : tab;
      }
      if (typeof args.show === "object") throw new BrowserError("not_yours", `a tab on ${args.computer} is shown only in that environment's app; watch it as a stream`);
      partitionFor(args.owner);
      return this.peer(args.computer).open(caller, args.computer, { owner: args.owner, ...(args.url !== undefined ? { url: args.url } : {}) });
    }
    if (phone !== undefined && typeof args.show === "object") throw new BrowserError("not_yours", `a tab on ${phone.name} is shown only on the phone; it can't be drawn in a view here`);
    if (typeof args.show === "object") {
      checkViewport(args.show.viewport);
      checkView(args.show.view);
    }
    if (!this.mayTouch(caller, args.owner)) {
      // Another computer's session never reaches the person's own tabs here: their card is this computer's to show.
      if (args.owner.kind === "user" && caller.kind === "agent" && caller.device !== undefined) throw needsOk();
      if (args.owner.kind !== "user" || caller.kind !== "agent" || caller.session === undefined) throw this.notYours(caller);
      // The person's own browser: their yes for this session, asked on a card the first time (R10, lane D's grants).
      const yes = this.opts.grants !== undefined && (await this.opts.grants.ensure(caller.session, personsBrowserCard(this.opts.computer)).catch(() => false));
      if (!yes) throw needsOk();
    }
    const partition = partitionFor(args.owner);
    if (args.url !== undefined) this.checkUrl(args.url);
    const port = phone !== undefined ? this.phones!.port(phone.device) : undefined;
    const app = port ?? this.app();
    // (A phone's own web view takes neither setting.)
    if (port === undefined) await this.tell(app);
    const id = this.newId();
    // Opened at the agent's size, drawing for a bot; a browser view that wants it calls `show` with its own size.
    // While it opens, the app's own reports about it are the open's to settle, never a stranger's tab to adopt.
    this.opening.add(id);
    const view = await app.open({ id, owner: args.owner, url: args.url, place: "headless" })
      // A rejected open leaves no record of the id: a close the app reported meanwhile is settled by the failure.
      .catch((e) => { this.closedWhileOpening.delete(id); throw appFailed(e); })
      .finally(() => this.opening.delete(id));
    if (this.closedWhileOpening.delete(id)) throw new BrowserError("tab_closed", "the tab closed (its page, or a crash) before it finished opening");
    const entry: Entry = {
      view: { ...view, id, owner: args.owner, partition, computer: phone?.name ?? this.opts.computer, heldByUser: false }, listeners: new Set(),
      ...(phone !== undefined && port !== undefined ? { phone: { port, device: phone.device } } : {}),
    };
    this.entries.set(id, entry);
    this.emit({ type: "tab_changed", tab: { ...entry.view } });
    if (typeof args.show === "object") return this.show(caller, id, args.show.view, args.show.viewport);
    return { ...entry.view };
  }

  /** The person opens an address in a coding session's browser here, from this computer or another of theirs (`session.openPage`): in the session's tab they
   *  name, or a new one. The session hears of it (`onPersonOpened`), and the computer that asked hears of the tab from then on (`follow`). */
  async openForPerson(session: string, page: { url: string; tab?: string }, device?: string): Promise<TabView> {
    const owner: TabOwner = { kind: "session", session }, person: BrowserCaller = { kind: "user" };
    const had = page.tab === undefined ? undefined : this.tabs(person, { owner }).find((t) => t.id === page.tab);
    if (page.tab !== undefined && had === undefined) throw noTab(page.tab);
    const tab = page.tab !== undefined ? await this.navigate(person, page.tab, page.url) : await this.open(person, { owner, url: page.url });
    if (device !== undefined) this.#follow?.(device, tab.id);
    for (const fn of this.#personOpened) { try { fn(tab, { url: page.url, ...(had !== undefined ? { was: had.url } : {}) }); } catch { /* a listener's own */ } }
    return tab;
  }

  /** A plugin's panel of a session here, for the person's phone to watch and use as a tab (`session.openPluginPanel`): the one drawn already, in the new
   *  size, or a new one. It is the plugin's own tab, so no session and no bot sees it. */
  async openPanel(session: string, panel: { id: string; plugin: string; title: string }, viewport: Viewport): Promise<TabView> {
    checkViewport(viewport);
    const app = this.app(), key = `${session} ${panel.id}`;
    if (app.openPanel === undefined) throw new BrowserError("no_app", NO_APP);
    const had = [...this.entries.values()].find((e) => e.panel === key);
    // (Drawn already: the same one, with what is in it, in the new size.)
    const id = had?.view.id ?? this.newId(), owner: TabOwner = { kind: "plugin", plugin: panel.plugin }, partition = partitionFor(owner);
    this.opening.add(id);
    const view = await app.openPanel({ id, session, panel: panel.id, title: panel.title, viewport })
      .catch((e) => { this.closedWhileOpening.delete(id); throw appFailed(e); })
      .finally(() => this.opening.delete(id));
    if (this.closedWhileOpening.delete(id) || (had !== undefined && !this.entries.has(id))) throw new BrowserError("tab_closed", "the panel closed before it finished opening");
    const entry: Entry = { view: { ...view, id, owner, partition, computer: this.opts.computer, heldByUser: had?.view.heldByUser ?? false }, listeners: had?.listeners ?? new Set(), panel: key };
    this.entries.set(id, entry);
    this.emit({ type: "tab_changed", tab: { ...entry.view } });
    return { ...entry.view };
  }

  #follow: ((device: string, tab: string) => void) | undefined;
  readonly #personOpened = new Set<(tab: TabView, page: { url: string; was?: string }) => void>();
  /** Lets a computer that opened a tab here hear its changes (`peers.ts`, which tells the devices that use a tab). */
  serveFollow(fn: (device: string, tab: string) => void): void { this.#follow = fn; }
  /** Hears each page the person opened in a session's browser (`openForPerson`); `was`: the page that tab showed before, for one that was there. */
  onPersonOpened(fn: (tab: TabView, page: { url: string; was?: string }) => void): () => void {
    this.#personOpened.add(fn);
    return () => this.#personOpened.delete(fn);
  }

  private elsewhere: TabsElsewhere | undefined;
  /** Shows the person the browser tabs of their sessions on other environments here (`elsewhere.ts`). Once. */
  serveElsewhere(o: ElsewhereOptions): TabsElsewhere {
    return (this.elsewhere ??= new TabsElsewhere(o, (e) => this.emit(e)));
  }
  /** The tabs shown here from other environments, for the windows' views of them (`host/door.ts`); undefined while this one reaches none. */
  get awayTabs(): TabsElsewhere | undefined { return this.elsewhere; }
  /** The tab as one of another environment's, for the person's own calls; undefined for any other. */
  private away(caller: BrowserCaller, id: string): TabsElsewhere | undefined {
    return caller.kind === "user" && this.elsewhere?.has(id) === true ? this.elsewhere : undefined;
  }

  async close(caller: BrowserCaller, id: string): Promise<void> {
    const away = this.away(caller, id);
    if (away !== undefined) return away.close(id);
    if (this.isRemote(caller, id)) return this.remote!.close(caller, id);
    const entry = this.entry(caller, id, { lookOnly: false });
    try {
      await this.command(id, { kind: "close" });
    } catch (e) {
      // A tab on a phone that sleeps, was unpaired or no longer has it is closed as far as the engine goes: it is
      // forgotten, so the bot can open another.
      // (A phone that suspends with its link up answers nothing: `app_failed`, after the wait. Closing is then closed too.)
      if (entry.phone !== undefined && e instanceof BrowserError && (PHONE_TAB_GONE.has(e.code) || e.code === "app_failed")) {
        this.forget(entry.view.id);
        return;
      }
      throw e;
    }
    this.forget(entry.view.id);
  }

  async navigate(caller: BrowserCaller, id: string, url: string): Promise<TabView> {
    this.checkUrl(url);
    const away = this.away(caller, id);
    if (away !== undefined) return away.navigate(id, url);
    if (this.isRemote(caller, id)) return this.remote!.navigate(caller, id, url);
    this.entry(caller, id, { lookOnly: false });
    await this.command(id, { kind: "navigate", url });
    return this.view(id);
  }

  async show(caller: BrowserCaller, id: string, view: string, viewport: Viewport): Promise<TabView> {
    const away = this.away(caller, id);
    if (away !== undefined) {
      checkViewport(viewport);
      checkView(view);
      for (const e of [...this.entries.values()]) if (e.view.place === "shown" && e.view.view === view) await this.hide(caller, e.view.id);
      return away.show(id, view);
    }
    if (this.isRemote(caller, id)) throw new BrowserError("not_yours", `a tab on ${this.remote!.computerOf(id)} is shown only in that environment's app; watch it as a stream`);
    const here = this.entry(caller, id, { lookOnly: false });
    if (here.phone !== undefined) throw new BrowserError("not_yours", `a tab on ${here.view.computer} is shown only on the phone`);
    checkViewport(viewport);
    checkView(view);
    const before = here.reported;
    await this.command(id, { kind: "place", place: "shown", view, viewport });
    // The app says the size the page has there, which can be another than the panel's (its text size); its word can come before its answer.
    const said = here.reported !== before && here.reported?.place === "shown" && here.reported.view === view ? here.reported.viewport : viewport;
    this.elsewhere?.leave(view);
    // One tab per view: another tab this view showed went back to drawing for its bot (the app reports it too).
    for (const other of this.entries.values()) {
      if (other.view.id !== id && other.view.place === "shown" && other.view.view === view) {
        const { view: _gone, ...rest } = other.view;
        other.view = { ...rest, place: "headless", viewport: { ...AGENT_VIEWPORT }, heldByUser: false };
        this.emit({ type: "tab_changed", tab: { ...other.view } });
      }
    }
    return this.update(id, { place: "shown", viewport: { width: said.width, height: said.height }, view });
  }

  async hide(caller: BrowserCaller, id: string): Promise<TabView> {
    const away = this.away(caller, id);
    if (away !== undefined) return away.hide(id);
    if (this.isRemote(caller, id)) return this.remote!.hide(caller, id);
    const entry = this.entry(caller, id, { lookOnly: false });
    if (entry.phone !== undefined) throw new BrowserError("not_yours", `a tab on ${entry.view.computer} is shown only on the phone`);
    await this.command(id, { kind: "place", place: "headless", viewport: AGENT_VIEWPORT });
    // Whoever held it in the view lets go when it leaves the view.
    const { view: _gone, ...rest } = entry.view;
    entry.view = rest;
    return this.update(entry.view.id, { place: "headless", viewport: { ...AGENT_VIEWPORT }, heldByUser: false });
  }

  /** `browser.device` (`device-view.ts`): the tab laid out as a phone's or a tablet's page, drawn for no window; or, with none, a desktop's page again.
   *  A window that showed it shows its last picture, as for a tab shown in another view, until it is used there again. Who holds it keeps it. */
  async present(id: string, as: { kind: "phone" | "tablet"; width: number; height: number } | undefined): Promise<void> {
    const person: BrowserCaller = { kind: "user" }, entry = this.entry(person, id, { lookOnly: false });
    if (entry.phone !== undefined) throw new BrowserError("not_yours", `a tab on ${entry.view.computer} is shown only on the phone`);
    // Shown in a window here meanwhile: that window has its size, and the device is off already.
    if (as === undefined && entry.view.place === "shown") return;
    const viewport = as === undefined ? { ...AGENT_VIEWPORT } : { width: as.width, height: as.height };
    checkViewport(viewport);
    await this.command(id, { kind: "place", place: "headless", viewport });
    const { view: _gone, ...rest } = entry.view;
    entry.view = rest;
    this.update(id, { place: "headless", viewport });
    if (as === undefined) {
      // (The app undid them with the change of place; the headless shell doesn't.)
      for (const [method, params] of DEVICE_RESETS) await this.command(id, { kind: "cdp", method, params });
      return;
    }
    const said = (await this.command(id, { kind: "cdp", method: "Runtime.evaluate", params: { expression: "navigator.userAgent", returnByValue: true, silent: true } })) as { result?: { value?: unknown } } | null;
    for (const [method, params] of deviceCalls(as.kind, majorOf(said?.result?.value))) await this.command(id, { kind: "cdp", method, params });
  }

  /** `browser.hold`, from the app only: the person took the tab in the view, or gave it back. */
  hold(id: string, held: boolean): TabView {
    if (this.elsewhere?.has(id) === true) {
      // Taken there by the person's own press on the picture (`TabsElsewhere.input`); here it is only ever given back.
      if (!held) void this.elsewhere.giveBack(id);
      return { ...this.elsewhere.view(id)!, heldByUser: held && this.elsewhere.view(id)!.heldByUser };
    }
    const entry = this.entries.get(id);
    if (entry === undefined) throw noTab(id);
    if (entry.view.heldByUser === held) return { ...entry.view };
    return this.update(id, { heldByUser: held });
  }

  async screenshot(caller: BrowserCaller, id: string, opts: { format?: ScreenshotFormat; quality?: number } = {}): Promise<Screenshot> {
    if (this.isRemote(caller, id)) return this.remote!.screenshot(caller, id, opts);
    const entry = this.entry(caller, id, { lookOnly: true });
    if (entry.stalledSince !== undefined) {
      throw new BrowserError("stalled", `the tab stopped drawing ${Math.round((this.now() - entry.stalledSince) / 1000)} s ago, so there's no fresh picture of it`);
    }
    const format = opts.format ?? "png";
    if (opts.quality !== undefined && (!Number.isInteger(opts.quality) || opts.quality < 1 || opts.quality > 100)) {
      throw new BrowserError("bad_viewport", "quality is a whole number from 1 to 100");
    }
    const { url } = entry.view, begun = this.now();
    const shot = (await this.command(id, { kind: "screenshot", format, ...(opts.quality !== undefined ? { quality: opts.quality } : {}) })) as Screenshot;
    if (entry.phone === undefined && typeof shot?.data === "string" && entry.view.url === url) this.pictures.took(entry.view, shot.data, begun);
    return shot;
  }

  async cdp(caller: BrowserCaller, id: string, method: string, params?: Record<string, unknown>, opts: { viewport?: Viewport } = {}): Promise<unknown> {
    checkCdpMethod(method);
    if (this.isRemote(caller, id)) return this.remote!.cdp(caller, id, method, params, opts.viewport);
    const entry = this.entry(caller, id, { lookOnly: false });
    checkPoint(method, opts.viewport, entry.view.viewport);
    const { url } = entry.view, begun = this.now();
    const answer = await this.command(id, { kind: "cdp", method, ...(params !== undefined ? { params } : {}) });
    // The agent's picture of the page (one cut out of it isn't).
    const shot = method === "Page.captureScreenshot" && params?.["clip"] === undefined ? (answer as { data?: unknown } | null)?.data : undefined;
    if (entry.phone === undefined && typeof shot === "string" && entry.view.url === url) this.pictures.took(entry.view, shot, begun);
    return answer;
  }

  /** `browser.onCdpEvent`: the tab's allowlisted DevTools events, for as long as the tab lives. */
  onCdpEvent(caller: BrowserCaller, id: string, listener: CdpListener): () => void {
    const entry = this.entry(caller, id, { lookOnly: true });
    entry.listeners.add(listener);
    return () => entry.listeners.delete(listener);
  }

  /** `onCdpEvent` for a tab on any computer: another computer's tab subscribes there first. */
  async watchCdp(caller: BrowserCaller, id: string, listener: CdpListener): Promise<() => void> {
    if (this.isRemote(caller, id)) return this.remote!.onCdpEvent(caller, id, listener);
    return this.onCdpEvent(caller, id, listener);
  }

  // -----------------------------------------------------------------------------------------------
  // The app's side (`browser.report`, and the app coming back)
  // -----------------------------------------------------------------------------------------------

  /** What the app reports about its tabs (`browser.report`). */
  report(events: readonly AppTabEvent[]): void {
    // A tab closed earlier in the same batch stays closed: a later `changed` for it is stale (the second review).
    const closedNow = new Set<string>();
    for (const event of events) {
      if (this.publicPages.report(event)) continue;
      switch (event.kind) {
        case "changed": {
          if (closedNow.has(event.tab.id)) break;
          // The core owns who holds a tab and whose it is; the app owns where it is and what it shows.
          const entry = this.entries.get(event.tab.id);
          if (entry === undefined) {
            if (!this.opening.has(event.tab.id)) this.adopt(event.tab);
            break;
          }
          entry.view = { ...event.tab, computer: entry.view.computer, owner: entry.view.owner, partition: entry.view.partition, heldByUser: entry.view.heldByUser };
          entry.reported = event.tab;
          delete entry.stalledSince;
          this.emit({ type: "tab_changed", tab: { ...entry.view } });
          break;
        }
        case "closed":
          closedNow.add(event.id);
          if (this.opening.has(event.id)) this.closedWhileOpening.add(event.id);
          this.streams?.tabClosed(event.id);
          this.forget(event.id);
          break;
        case "cdp": {
          const entry = this.entries.get(event.id);
          if (entry === undefined) break;
          // The app forwards only allowlisted domains; checking again costs nothing.
          try {
            checkCdpMethod(event.method);
          } catch {
            break;
          }
          for (const listener of entry.listeners) {
            try {
              listener(event.method, event.params);
            } catch {
              // One listener's mistake never stops the others.
            }
          }
          break;
        }
        case "stalled": {
          const entry = this.entries.get(event.id);
          if (entry !== undefined) entry.stalledSince = this.now() - event.sinceMs;
          break;
        }
      }
    }
  }

  /** After the app (re)started: its tabs are what the core knows, and a tab the core knew that the app lost (a crash)
   *  is opened again at its last address, which reloads it (§12.1). Returns the ids reopened. */
  async reconnect(): Promise<string[]> {
    const app = this.app();
    // Streams the old app was encoding are gone with it.
    this.streams?.appGone();
    // The settings first, so no tab reopened below connects before its proxy and LAN setting are in place.
    await this.tell(app);
    const live = await app.list();
    const liveIds = new Set(live.map((t) => t.id));
    this.report(live.map((tab) => ({ kind: "changed" as const, tab })));
    const reopened: string[] = [];
    for (const entry of [...this.entries.values()]) {
      if (entry.phone !== undefined || liveIds.has(entry.view.id)) continue;
      if (entry.panel !== undefined) { this.forget(entry.view.id); continue; }
      const url = isBrowserUrlAllowed(entry.view.url) ? entry.view.url : undefined;
      try {
        const view = await app.open({ id: entry.view.id, owner: entry.view.owner, url, place: "headless" });
        entry.view = { ...view, owner: entry.view.owner, partition: entry.view.partition, computer: this.opts.computer, heldByUser: false };
        delete entry.stalledSince;
        this.emit({ type: "tab_changed", tab: { ...entry.view } });
        reopened.push(entry.view.id);
      } catch {
        this.forget(entry.view.id);
      }
    }
    return reopened;
  }

  // -----------------------------------------------------------------------------------------------

  /** A tab the app made that the core never opened: a window a page opened, which the app keeps as a tab of its
   *  opener's owner. The core takes none of the app's word for whose it is: it is adopted only as the owner of a tab the
   *  core holds now, with that owner's partition as the core computes it, and not held. Anything else (a tab the core
   *  can't place, as after the core itself restarted) is refused and closed in the app. */
  private adopt(tab: TabView): void {
    const owner = [...this.entries.values()].map((e) => e.view.owner).find((o) => sameOwner(o, tab.owner));
    const partition = owner !== undefined ? partitionFor(owner) : undefined;
    if (owner === undefined || partition !== tab.partition) {
      void this.opts.app()?.command(tab.id, { kind: "close" }).catch(() => undefined);
      return;
    }
    const view: TabView = { ...tab, owner, partition, computer: this.opts.computer, heldByUser: false };
    this.entries.set(view.id, { view, listeners: new Set() });
    this.emit({ type: "tab_changed", tab: { ...view } });
  }

  private app(): AppTabPort {
    const app = this.opts.app();
    if (app === undefined) throw new BrowserError("no_app", NO_APP);
    return app;
  }

  private async command(id: string, command: AppTabCommand): Promise<unknown> {
    const phone = this.entries.get(id)?.phone;
    try {
      return await (phone?.port ?? this.app()).command(id, command);
    } catch (e) {
      const err = appFailed(e);
      // A phone that lost the tab, slept or was unpaired: what the engine kept of it goes.
      if (phone !== undefined) {
        if (err.code === "no_tab" || err.code === "tab_closed") this.forget(id);
        else if (err.code === "no_app" || err.code === "no_computer") this.phoneGone(phone.device);
      }
      throw err;
    }
  }

  private entry(caller: BrowserCaller, id: string, opts: { lookOnly: boolean }): Entry {
    const entry = this.entries.get(id);
    if (entry === undefined || !this.mayTouch(caller, entry.view.owner)) throw noTab(id);
    // Spec §12.1: while the person holds a tab, every command on it is refused but the person's own (a layer acting on
    // their input, like the browser view's back button; B-M1's contract review S1). An agent, a plugin's own code and
    // the core may still look at it.
    if (entry.view.heldByUser && caller.kind !== "user" && !opts.lookOnly) {
      throw new BrowserError("held", entry.phone !== undefined ? "the person is using this tab on their phone; try again once they let go of it" : "the person is using this tab in the browser view; try again once they let go of it");
    }
    return entry;
  }

  /** A bot's session: its bot's tabs. A session without a bot: its own. The person's tabs: only a session they said
   *  yes to (R10). A plugin acting as itself: only its own partition's (B-M1's contract review S1). The person (a layer
   *  acting for them) and the core: any. */
  private mayTouch(caller: BrowserCaller, owner: TabOwner): boolean {
    if (caller.kind === "plugin") return owner.kind === "plugin" && owner.plugin === caller.pluginId;
    if (caller.kind !== "agent") return true;
    // Another computer's session: never the person's tabs (whatever this computer granted a session of that id), and
    // a session's tabs only its own (device, session) pair's.
    if (owner.kind === "user") return caller.device === undefined && caller.session !== undefined && this.opts.grants?.has(caller.session) === true;
    if (owner.kind === "plugin") return false;
    if (caller.bot !== undefined) return owner.kind === "bot" && owner.bot === caller.bot;
    if (owner.kind !== "session" || caller.session === undefined) return false;
    return owner.session === (caller.device !== undefined ? peerSessionId(caller.device, caller.session) : caller.session);
  }

  private notYours(caller: BrowserCaller): BrowserError {
    if (caller.kind === "plugin") return new BrowserError("not_yours", `a plugin acting as itself opens tabs only in its own partition: owner { kind: "plugin", plugin: "${caller.pluginId}" }`);
    const whose = caller.kind === "agent" && caller.bot !== undefined ? `${caller.bot}'s` : "its own";
    return new BrowserError("not_yours", `a session opens tabs only as ${whose}`);
  }

  private checkUrl(url: string): void {
    if (url.length > 8192 || !isBrowserUrlAllowed(url)) {
      throw new BrowserError("url_refused", `the browser doesn't open ${url.length > 200 ? `${url.slice(0, 200)}…` : url}: only web pages (and about:blank)`);
    }
  }

  /** Another computer's tab this computer reached (never one of its own). */
  private isRemote(caller: BrowserCaller, id: string): boolean {
    // Tabs stay open on their original host. A session must return there to use one.
    if (caller.kind === "agent" && caller.device === undefined && caller.session !== undefined && this.#attachedMode?.(caller.session) === true) {
      const current = this.placeOf(caller.session);
      const host = this.entries.get(id)?.view.computer ?? this.remote?.computerOf(id);
      if (host && host !== current) throw new BrowserError("not_yours", attachFirst(host));
    }
    return !this.entries.has(id) && this.remote?.has(id) === true;
  }

  private peer(computer: string): RemoteBrowsers {
    if (this.remote === undefined) throw new BrowserError("no_computer", `tabs on another environment (${computer.slice(0, 128)}) aren't reachable from here: this environment has no link to it`);
    return this.remote;
  }

  private view(id: string): TabView {
    const entry = this.entries.get(id);
    if (entry === undefined) throw noTab(id);
    return { ...entry.view };
  }

  private update(id: string, patch: Partial<TabView>): TabView {
    const entry = this.entries.get(id);
    if (entry === undefined) throw noTab(id);
    entry.view = { ...entry.view, ...patch };
    this.emit({ type: "tab_changed", tab: { ...entry.view } });
    return { ...entry.view };
  }

  private forget(id: string): void {
    const computer = this.entries.get(id)?.view.computer ?? this.opts.computer;
    if (!this.entries.delete(id)) return;
    this.emit({ type: "tab_closed", id, computer });
  }

  private emit(event: BrowserEvent): void {
    this.pictures.event(event);
    for (const fn of [this.opts.emit, ...this.listeners]) {
      try {
        fn?.(event);
      } catch {
        // Listeners never break the browser.
      }
    }
  }
}

function checkView(view: string): void {
  if (view.length === 0 || view.length > 128) throw new BrowserError("bad_viewport", "a view's name is 1–128 characters");
}

function checkNetwork(config: BrowserNetworkConfig): BrowserNetworkConfig {
  let proxy;
  try {
    proxy = checkProxySetting(config.proxy);
  } catch (e) {
    throw new BrowserError("bad_setting", e instanceof Error ? e.message : String(e));
  }
  if (!Array.isArray(config.lanBots) || config.lanBots.length > 10_000) throw new BrowserError("bad_setting", "lanBots is a list of bots' ids");
  for (const bot of config.lanBots) partitionFor({ kind: "bot", bot });
  return { proxy, lanBots: [...new Set(config.lanBots)] };
}

function needsOk(): BrowserError {
  return new BrowserError("needs_ok", "the person's own browser holds their sign-ins: a session uses it only after they say yes on the card for that session, and they haven't; use your own tabs");
}

function noTab(id: string): BrowserError {
  return new BrowserError("no_tab", `there's no tab ${id.length > 64 ? `${id.slice(0, 64)}…` : id} that this caller can use`);
}

function appFailed(e: unknown): BrowserError {
  if (e instanceof BrowserError) return e;
  return new BrowserError("app_failed", e instanceof Error ? e.message : String(e));
}
