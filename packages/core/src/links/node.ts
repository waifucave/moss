// This device's links, put together for the daemon to own (lane J's ask): the device key, the registry, the wire (the
// link sidecar, or a test's in-memory one), one `LinkTransport` for every peer, pairing, the handshake directories
// (the pairs' and the account's) and what drives them, the dial policy, and the main computer (its lease over the
// account's or the group's record, H-M2), and the bots' memories kept alike on every computer (H-M3). Lane C's daemon
// starts one of these at boot and closes it at shutdown; lane J's computer node takes its `transport`, `registry` and
// `memoryChanged` (`computerNodeLinks`); lane D's bot side reads `main`.
//
// What depends on the account (items 79-81): a device without one publishes to n0's address lookup (the relay URL
// only) and keeps pair credentials at the handshake; a signed-in one does neither. The lookup follows sign-in and
// sign-out while running (m10 of H-M1's review).
import { LINK_FEATURE_APP_ACCESS, LINK_FEATURE_APPROVAL_NOTE, LINK_FEATURE_BROWSER_CHOICE, LINK_FEATURE_ROUTINES, LINK_FEATURE_SAID, LINK_FEATURE_SCREEN_LOCK, LINK_FEATURE_SCREEN_UNLOCK, LINK_FEATURE_SYSTEM_QUESTION, LINK_FEATURE_SCREEN_WORK, LINK_FEATURE_SUMMARY, LINK_FEATURE_UNASKED, LINK_FEATURE_OUTSIDE, LINK_FEATURE_PING, LINK_FEATURE_KEPT_COMMANDS, LINK_FEATURE_SETTINGS, LINK_FEATURE_SETTINGS_ICON } from "@waifucave/moss-protocol";
import type { Clock } from "../contracts/clock";
import type { Lease, LeaseState } from "../contracts/lease";
import { Listeners, type Unsubscribe } from "../contracts/common";
import type { SecretStore } from "../contracts/secret-store";
import type { SecretStore as NamedSecretStore } from "../auth/secret-store";
import type { AccountClient } from "../identity/account";
import { BoxKey } from "../identity/box-key";
import { DeviceKey } from "../identity/device-key";
import { endAfterCut, retryRevokes, syncAccountDevices, syncRemoved, type RevokeOptions } from "../devices/account-devices";
import { RemovedIds } from "../devices/removed-ids";
import { newKeyDue, noteCopiesOwed, noteNewKeyDue } from "../devices/new-key";
import { startMainComputer, type MainComputerHandle, type MainComputerOptions, type UpdateRestartGate } from "../lease/main";
import { AccountLeaseScope, GroupLeaseScope, type LeaseScope } from "../lease/scope";
import { SharedClock, type TimeSource } from "../clock/shared-clock";
import { AccountDirectory } from "./account-directory";
import { DirectoryDriver, type DirectoryDriverOptions } from "./directory-driver";
import { DeviceListSeal } from "../devices/entry-seal";
import { FileDeviceRegistry, type FileDeviceRegistryOptions, type PeerProgramKeys } from "../devices/registry";
import { publicKeyFromBase64 } from "../identity/keys";
import { DialPolicy, type NatMapping } from "./dial-policy";
import { GroupKeeper } from "./group";
import { LINK_FEATURE_ONE_GROUP, OneGroup } from "./one-group";
import { KnownAddresses, withKnownAddresses } from "./known-addresses";
import { MemorySync, type MemorySyncOptions } from "../sync/memory";
import { rotationItems } from "../sync/key-items";
import type { KeyItemId } from "../sync/key-origin";
import { KeySync, type KeySyncOptions } from "../sync/keys";
import type { CardOpener } from "../devices/rpc";
import type { HandshakeClient } from "./handshake";
import { HandshakeDirectory } from "./handshake-directory";
import { PairingService, type PairingRendezvous } from "./pairing";
import { mountRenameRequests, shareDeviceUpdates, shareProgramKeys } from "./relay";
import { allowListsOf, followRegistry, SidecarWire, type SidecarWireOptions } from "./sidecar-wire";
import { saySeldom } from "./seldom";
import { boundLinkPort, linkPortLine, readLinkPort, writeLinkPort } from "./link-port";
import { MossLinkTransport, type LinkTransportOptions, type PeerDirectory } from "./transport";
import type { DialTarget, WireEndpoint } from "./wire";

export interface DeviceLinksOptions {
  /** The MOSS home: the registry lives in `devices/` there. */
  home: string;
  /** The device registry as soon as it is open, before the wire, the directories or the account: what is this device's
   *  own (its app's answer key) is served from then on, never waiting on a link or the network. */
  onRegistry?(registry: FileDeviceRegistry): void;
  /** This computer's program answer keys (MOSS's, the host's), each with its registration: sent to every peer over its
   *  link, so a yes pressed in one of them counts on another computer (lane XC, `shareProgramKeys`). None, none sent. */
  programKeys?: { registrations(device: string): PeerProgramKeys["keys"]; watch(fn: (change: { device: string }) => void): Unsubscribe };
  store: SecretStore;
  clock: Clock;
  self: FileDeviceRegistryOptions["self"];
  /** The wire to use: a test's in-memory endpoint. Without it, the link sidecar is started (`sidecar`). */
  wire?: (key: DeviceKey) => WireEndpoint | Promise<WireEndpoint>;
  /** The sidecar's options. `n0Lookup` defaults to "no account" (item 81) and then follows the account's sign-in;
   *  set, it stays as set (tests set it false so nothing leaves the machine). */
  sidecar?: Omit<SidecarWireOptions, "key" | "n0Lookup" | "allow"> & { n0Lookup?: boolean };
  // (Without `bind` or `port`, the link asks for the port this home had last time: `<home>/run/link-port`, link-port.ts.)
  /** Where peers are, in place of the handshake's directory (tests; later the LAN's discovery). */
  directory?: PeerDirectory;
  account?: AccountClient;
  handshake?: HandshakeClient;
  rendezvous?: PairingRendezvous;
  /** The waifucave services a revocation tells (`WAIFUCAVE_DEVICE_SERVICES` in production; none by default). */
  services?: RevokeOptions["services"];
  /** The main computer (the lease, H-M2): its timings for tests, or false for none (a test of the links alone). */
  mainComputer?: false | Pick<MainComputerOptions, "timings" | "monotonic" | "watchSleep" | "userActive" | "log">;
  /** Public time for the shared clock's reference (`SntpTimeSource` in the daemon); none by default, so tests never
   *  reach the network. */
  publicTime?: TimeSource;
  /** How the directories are driven: false for none (tests that drive them by hand). */
  driver?: false | Pick<DirectoryDriverOptions, "republishMs" | "backoffMs" | "log">;
  /** Asks this device's user (lane C's broker through `brokerCardOpener`), for what the group asks of it: agreeing to
   *  remove a member, moving to a new group. Without it this device agrees to nothing (it never does on its own). */
  openCard?: CardOpener;
  /** Where the links' own notes go (the daemon's log). */
  log?(line: string): void;
  /** The group keeper's card timeout, for tests. */
  groupCardTimeoutMs?: number;
  /** The transport's timings, for tests. */
  transport?: Partial<Omit<LinkTransportOptions, "self" | "wire" | "registry" | "directory" | "clock" | "planner">>;
  /** The bots' memories across computers (sync/memory.ts): on by default; `mailbox` is a relay plugin's mail
   *  (`relayMailbox`), without which memory reaches a computer only over its link. False for none. */
  memory?: false | Pick<MemorySyncOptions, "mailbox" | "mailDelayMs" | "entitled" | "limits">;
  /** The person's devices as one group (links/one-group.ts). False plays an older MOSS, for tests: it names nothing of it and asks by card. */
  oneGroup?: false;
  /** This computer was removed: it gets a new key at its next start (devices/new-key.ts), which is due now. */
  onNewKeyDue?(): void;
  /** How long the links wait at the start for the account's word on who was removed (`ACCOUNT_FIRST_MS`), for tests. */
  accountFirstMs?: number;
  /** The daemon's update gate (`RunningDaemon.updateGate`, lane M's #198): the lease renews just before an update's
   *  restart, so the bots stay here through it (`MainComputerHandle.beforeUpdateRestart`). */
  updateGate?: UpdateRestartGate;
}

export interface DeviceLinks {
  key: DeviceKey;
  boxKey: BoxKey;
  registry: FileDeviceRegistry;
  wire: WireEndpoint;
  transport: MossLinkTransport;
  pairing: PairingService;
  directory?: HandshakeDirectory;
  accountDirectory?: AccountDirectory;
  driver?: DirectoryDriver;
  /** The main computer: the lease, the main choice and the coordinator (absent when `mainComputer: false`). */
  main?: MainComputerHandle;
  /** The account-less devices' group: merges, voters, recovery (absent without a handshake). */
  groups?: GroupKeeper;
  /** The person's devices as one group: who belongs, for every member alike. */
  oneGroup?: OneGroup;
  /** Tells `fn` when this device is no longer with the person's others: it left, or was removed. `peer`: one it was with. */
  onAlone(fn: (peer: string | undefined, how: "left" | "removed") => void): Unsubscribe;
  /** Tells `fn` when this device, after it left or was removed, has a computer of the person's again: what stopped syncing starts anew. */
  onBack(fn: () => void): Unsubscribe;
  /** Whether `peer`'s word that it removed this device means the person removed it: not while others of theirs still have it. */
  removedBy(peer: string): boolean;
  /** The bots' memories across computers (absent with `memory: false`). */
  memory?: MemorySync;
  /** This computer's program answer keys, as the links were given them (`DeviceLinksOptions.programKeys`). */
  programKeys?: NonNullable<DeviceLinksOptions["programKeys"]>;
  /** What a revocation needs (devices.revoke, `revokeDevice`), with the group's quorum removal. */
  revokeOptions(): RevokeOptions;
  /** A device the person revoked HERE, and whether its link was up then, through `revokeOptions` (the devices.revoke door): never one this computer learns
   *  was revoked elsewhere (the account's list, a peer), so one computer acts on each revocation (the sign-in sync's
   *  `claimFrom`). */
  onRevokedHere(fn: (device: string, online: boolean) => void): Unsubscribe;
  /** The shared clock (§6.4): the lease's holder is the reference. What every stamp a message carries reads. */
  clock: SharedClock;
  /** Publishes this device's addresses to its pairs and the account, and sends pending registrations and revocations
   *  (the driver calls it at start, on a timer and on network changes). */
  refresh(): Promise<void>;
  /** The OS reported a network change or a wake: re-read the net report, publish, and re-dial every link. */
  networkChanged(): Promise<void>;
  /** Where a computer of the person's is reached, as far as this one knows (itself too): for a phone that links with each of them. */
  whereIs(id: string): { relay?: string; addrs: string[] };
  /** Where this device is reached, as the sidecar's last net report said (empty on another wire). */
  localAddresses(): { relay?: string; direct: string[] };
  /** The link sidecar's pid, while it runs (none on another wire). */
  sidecarPid(): number | undefined;
  /** Changes the relay the link sidecar uses (`default`: n0's, `disabled`, or a relay's URL), as a person's choice in the setup
   *  guide or Settings. A wire that isn't the sidecar (tests' in-memory network) has none, and this does nothing. */
  setRelay(relay: string): void;
  close(): Promise<void>;
}

/** What lane J's `startComputerNode` takes from the links, to pass straight through: with `memoryChanged`, the
 *  holder's hook for a change in a bot's memory on disk (J-M3), which the memory sync sends on; and `lease`, this
 *  computer's lease, whose fencing token goes on every act it asks of another computer and judges every act asked of
 *  it (J-M3's `lease` option, required since lane J's #237: `null` with no main computer here, "no group yet"). */
export function computerNodeLinks(l: DeviceLinks): {
  transport: MossLinkTransport; devices: FileDeviceRegistry; self: { name: string; device: string }; memoryChanged?: (bot: string, rel: string) => void;
  lease: Lease | null;
} {
  const self = l.registry.self();
  const memory = l.memory;
  return {
    transport: l.transport, devices: l.registry, self: { name: self.computer ?? self.name, device: self.id },
    ...(memory ? { memoryChanged: (bot: string, rel: string) => memory.changed(bot, rel) } : {}),
    lease: l.main ? fencingLease(l.main.lease) : null,
  };
}

/** The lease as a fencing token's source (`fencingTokenOf` reads `scope`, `epoch` and `holder`), a whole `Lease`:
 *  its state with the record it is on (the account's, or the group's), and no scope for a lease held locally with no
 *  record, which then carries no token. Everything else is the lease's own. */
export function fencingLease(lease: MainComputerHandle["lease"]): Lease {
  const scoped = (s: LeaseState): LeaseState => (lease.hasScope() ? { ...s, scope: lease.scopeId() } : s);
  return {
    self: lease.self,
    state: () => scoped(lease.state()),
    outlasting: () => lease.outlasting(),
    canAct: () => lease.canAct(),
    acquire: async (opts) => scoped(await lease.acquire(opts)),
    renew: async () => scoped(await lease.renew()),
    release: () => lease.release(),
    wake: () => lease.wake(),
    watch: (fn) => lease.watch((s) => fn(scoped(s))),
  };
}

/** How long one read of memory mail, or a stop's last send, may take in all (lane XC 5b): a relay slower than this
 *  leaves the rest for the next read. */
export const MAIL_BUDGET_MS = 10_000;

/** How long after the link starts a pairing's code waits for this device's relay. */
export const RELAY_WAIT_MS = 6_000;

/** How long the links wait at the start for the account to say who was removed, before anybody is let in. Its answer is taken whenever it comes. */
export const ACCOUNT_FIRST_MS = 500;

/** How long a computer that was removed waits for its own signing out; its session here goes with its old key in any case. */
const SIGN_OUT_MS = 5_000;

/** What the log says when a connection was turned away: what happened and what helps, never who. */
const REFUSED_LINE = {
  unpaired: "links: a device this environment isn't paired with dialled in and was turned away; if it is yours, pair it again",
  revoked: "links: a device that was removed from this environment dialled in and was turned away",
  unfinished: "links: a device began to dial in and didn't finish",
} as const;

export async function startDeviceLinks(o: DeviceLinksOptions): Promise<DeviceLinks> {
  const key = await DeviceKey.loadOrCreate(o.store);
  const boxKey = await BoxKey.loadOrCreate(o.store);
  const registry = await FileDeviceRegistry.open({
    // A revocation's rotation list: the plugins' synced secrets here, until the key sync is up and names the named
    // store's keys and sign-ins too (`startKeySync`).
    home: o.home, key, seal: new DeviceListSeal(key, o.store), clock: o.clock, self: o.self, log: (line) => (o.log ?? console.error)(line), rotationItems: () => rotationItems({ contract: o.store }),
  });
  registry.setBoxKey(key.id, boxKey.publicKeyBase64Url);
  // A phone's app was being paired again when this engine ended. Not written down whole, the new key never came in, and the earlier one stays.
  const cutShort = registry.cutExchange();
  if (cutShort?.whole === false) {
    await registry.revokeAlone(cutShort.now, "the pairing wasn't finished").catch(() => undefined);
    registry.clearRemoved(cutShort.now);
  }
  o.onRegistry?.(registry);
  const signedIn = o.account ? (await o.account.accountId()) !== null : false;
  // Who the account says was removed is out here before the link process lets anybody in. Without an answer in time (no internet, a slow one) the links start as they
  // are, and the answer counts when it comes.
  let one: OneGroup | undefined;
  const removedIds = new RemovedIds(o.home);
  const heard = (ids: ReadonlySet<string>): void => { if (removedIds.heard(ids)) void one?.accountSaid().catch(() => undefined); };
  let removedFirst: string[] | undefined = [], cutFirst: string[] | undefined = [];
  // What is left of their pairs with this device ends, once the parts that end it are there.
  const endCut = (ids: readonly string[]): void => {
    if (cutFirst) cutFirst.push(...ids);
    else void endAfterCut(revokeOptions(), ids, o.clock.now()).catch(() => undefined);
  };
  if (o.account && signedIn) {
    const from = performance.now();
    const asked = syncRemoved({ registry, account: o.account, heard, group: { signRemoved: (ids) => { if (one) one.signRemoved(ids); else removedFirst?.push(...ids); }, tellAll: () => one?.tellAll() }, ended: endCut })
      .then((out) => (out.length > 0 ? `${out.length} device(s) removed on the account are out here` : "nobody new was removed on the account"), () => "the account didn't answer");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const said = await Promise.race([asked, new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), o.accountFirstMs ?? ACCOUNT_FIRST_MS); })]);
    clearTimeout(timer);
    o.log?.(`[links] asked the account who was removed before the links start: ${Math.round(performance.now() - from)} ms (${said ?? "no answer yet: it counts when it comes"})`);
  }
  let sidecar: SidecarWire | undefined;
  let wire: WireEndpoint;
  // Without a test's own `bind`, the link asks for the port this home had last time (link-port.ts).
  const askedPort = !o.wire && o.sidecar && o.sidecar.bind === undefined && o.sidecar.port === undefined ? readLinkPort(o.home) : undefined;
  if (o.wire) wire = await o.wire(key);
  else {
    if (!o.sidecar) throw new Error("startDeviceLinks needs a wire or the link sidecar");
    sidecar = await SidecarWire.start({
      ...o.sidecar, key, n0Lookup: o.sidecar.n0Lookup ?? !signedIn, allow: allowListsOf(registry),
      ...(askedPort?.port !== undefined ? { port: askedPort.port } : {}),
    });
    wire = sidecar;
  }
  const offs: Unsubscribe[] = [];
  if (sidecar) offs.push(followRegistry(sidecar, registry));
  // Signing in or out switches the n0 lookup on the running sidecar (m10).
  if (sidecar && o.account && o.sidecar?.n0Lookup === undefined) {
    const s = sidecar;
    offs.push(o.account.watch((v) => s.setN0Lookup(!v.signedIn)));
  }

  let driver: DirectoryDriver | undefined;
  let mapping: NatMapping = "unknown";
  let local: { relay?: string; direct: string[] } = { direct: [] };
  let keptPort = askedPort?.port;
  const readNet = async () => {
    if (!sidecar) return;
    const r = await sidecar.settledReport();
    mapping = r.mapping;
    // A report made just after a wake may not list the relay yet: the one last known stays until the link says otherwise.
    const relay = r.relay ?? local.relay;
    local = { ...(relay !== undefined ? { relay } : {}), direct: r.direct };
    // The port the link is on now is the one the next start (and a restart of the link process) asks for.
    const got = askedPort === undefined ? undefined : localPort(r.direct);
    if (got !== undefined && got !== keptPort) {
      keptPort = got;
      sidecar.preferPort(got);
      try {
        writeLinkPort(o.home, got);
      } catch (e) {
        o.log?.(`[links] the link's port couldn't be kept for the next start: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  };
  await readNet().catch(() => undefined);
  if (askedPort !== undefined) {
    const line = linkPortLine(askedPort, localPort(local.direct));
    if (line !== undefined) o.log?.(line);
  }

  // Its relay is chosen a moment after the link starts, so the report above seldom has it: the link says it when it is
  // known, and whenever it or the addresses change. (Read only at the start and every ten minutes, a pairing code shown in
  // between named no relay, and the phone that scanned it could reach this environment only while its addresses stayed.)
  let relayDue = Date.now() + RELAY_WAIT_MS;
  const relayWaiters = new Set<() => void>();
  if (sidecar) {
    offs.push(sidecar.onRestart(() => {
      relayDue = Date.now() + RELAY_WAIT_MS;
      local = { direct: [] };
    }));
    offs.push(sidecar.onAddr((a) => {
      const moved = a.relay !== undefined && a.relay !== local.relay;
      if (moved) console.error(`[links] this environment's relay is ${local.relay === undefined ? "known" : "another one"} now`);
      const relay = a.relay ?? local.relay;
      local = { ...(relay !== undefined ? { relay } : {}), direct: a.direct };
      if (!moved) return;
      for (const w of [...relayWaiters]) w();
      // What was published before said no relay, or the old one.
      void driver?.refresh().catch(() => undefined);
      void one?.moved().catch(() => undefined);
    }));
    const seldom = saySeldom((line) => console.error(line));
    offs.push(sidecar.onRefused((r) => seldom(REFUSED_LINE[r.why], r.times)));
  }
  /** Where this device is, for a pairing's code: waits for the relay while one is still being chosen after a start, and
   *  never past that (no internet: the code goes without one). */
  const whereNow = async (): Promise<Omit<DialTarget, "key">> => {
    if (sidecar && sidecar.relayChoice !== "disabled" && local.relay === undefined && Date.now() < relayDue) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          relayWaiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, relayDue - Date.now());
        relayWaiters.add(done);
      });
    }
    return { ...(local.relay ? { relay: local.relay } : {}), direct: local.direct.filter((a) => !isPrivate(a)), lan: local.direct.filter(isPrivate) };
  };

  let transport!: MossLinkTransport;
  // The peers whose "dial now" is being answered: that dial asks its directory within this very call, and asks nobody back (`asksBack`).
  // Kept here, once for both directories: the ask may come by the pair and the answer go by the account.
  const answering = new Set<string>();
  const onDialNow = (peer: string): void => {
    answering.add(peer);
    try { transport.dialNow(peer); } finally { answering.delete(peer); }
  };
  const asksBack = (peer: string): boolean => !answering.has(peer);
  const directory = o.handshake
    ? new HandshakeDirectory({
      registry, store: o.store, client: o.handshake, clock: o.clock,
      onDialNow, asksBack,
      localAddr: async () => {
        const lan = local.direct.filter(isPrivate);
        const stun = local.direct.filter((a) => !isPrivate(a));
        return { lan, stun, mapping, ...(local.relay ? { relay: local.relay } : {}) };
      },
    })
    : undefined;
  // Where each paired computer was last reached on an authenticated link (`devices/addresses.json`): dialled beside what
  // the directory says, and alone when it can't be reached, so two computers that both restarted on a LAN with no
  // internet find each other. A device that is revoked or unpaired loses its addresses.
  const known = KnownAddresses.open(o.home, (id) => {
    const d = registry.get(id);
    return d !== undefined && d.revokedAt === undefined;
  }, o.log);
  offs.push(registry.watch((c) => {
    if (c.type === "revoked") known.forget(c.id);
  }));
  const fallback = (id: string): DialTarget | undefined => fallbackDialTarget(registry, id, known.list(id));
  const withKnown = (id: string, t: DialTarget | undefined): DialTarget | undefined => (t ? withKnownAddresses(t, known.list(id), isPrivate) : t);
  let main: MainComputerHandle | undefined;
  const accountDirectory = o.handshake && o.account
    ? new AccountDirectory({
      registry, account: o.account, client: o.handshake, boxKey, clock: o.clock,
      onDialNow, asksBack,
      onLease: (l) => {
        if (main && scopeNow?.id === "account") main.lease.observe({ holder: l.holder, holderRaw: l.holder, epoch: l.epoch, expiresAt: l.expiresAt });
      },
      onPresence: (device, online) => {
        if (online) transport.dialNow(device);
      },
      localAddr: async () => {
        const lan = local.direct.filter(isPrivate);
        const stun = local.direct.filter((a) => !isPrivate(a));
        return { lan, stun, mapping, ...(local.relay ? { relay: local.relay } : {}) };
      },
    })
    : undefined;
  // A device of the account is found through the account channel, an account-less peer through its pair's; either
  // way the key alone is the fallback, which n0's lookup resolves for account-less devices.
  /** With what the device itself last said, through another member: all there is for one never paired with here by a code. */
  const withSaid = (id: string, t: DialTarget | undefined): DialTarget | undefined => {
    const w = t === undefined ? undefined : one?.where(id);
    if (!t || !w) return t;
    const more = withKnownAddresses(t, w.direct ?? [], isPrivate);
    return more.relay === undefined && w.relay !== undefined ? { ...more, relay: w.relay } : more;
  };
  const target = async (id: string): Promise<DialTarget | undefined> => withSaid(id, await targetOf(id));
  const targetOf = async (id: string): Promise<DialTarget | undefined> => {
    if (accountDirectory?.covers(id)) return withKnown(id, await accountDirectory.target(id).catch(() => undefined)) ?? fallback(id);
    if (directory) return withKnown(id, await directory.target(id).catch(() => undefined)) ?? fallback(id);
    return fallback(id);
  };
  // The addresses kept for a peer and nothing else: what a redial's knock inside its fast window dials (no directory, no relay).
  const knownTarget = (id: string): DialTarget | undefined => (known.list(id).length > 0 ? fallback(id) : undefined);
  const peers: PeerDirectory = { ...(o.directory ?? { target }), knownTarget };
  const planner = new DialPolicy({
    selfMapping: () => mapping,
    peerMapping: (peer) => (accountDirectory?.covers(peer) ? accountDirectory.mapping(peer) : (directory?.mapping(peer) ?? "unknown")),
  });
  transport = new MossLinkTransport({
    self: key.id, wire, registry, directory: peers, clock: o.clock, planner,
    // The hello carries the newest lease epoch this device has seen; a newer one from a peer makes it read the record.
    epoch: () => main?.lease.highestEpoch() ?? 0,
    epochScope: () => (main?.lease.hasScope() ? main.lease.scopeId() : undefined),
    onPeerEpoch: (peer, epoch, scope) => main?.coordinator.peerEpoch(epoch, scope, peer),
    // A link that finished its hello says where its peer was reached (a direct path's `ip:port`): kept for the next start.
    onPeerPath: (peer, path) => {
      if (path.kind === "relay" || path.addr === undefined) return;
      const d = registry.get(peer);
      if (d && d.runsCore && d.revokedAt === undefined) known.record(peer, path.addr);
    },
    log: (line) => console.error(line),
    // What this computer's doors take beyond the protocol's first form, named in its hello (a sender leaves out what a peer
    // doesn't name).
    // `settings-1`: the one settings list's `settings.set` and `settings.choices` (settings-list/rpc.ts, mounted with the parts).
    // `settings-icon-1`: `settings.icon` beside them.
    // `app-access-1`: a question about an app is asked where the conversation is (approvals/app-access-link.ts).
    features: [LINK_FEATURE_APPROVAL_NOTE, LINK_FEATURE_SAID, LINK_FEATURE_SUMMARY, LINK_FEATURE_UNASKED, LINK_FEATURE_OUTSIDE, LINK_FEATURE_PING, LINK_FEATURE_KEPT_COMMANDS, LINK_FEATURE_ROUTINES, LINK_FEATURE_SETTINGS, LINK_FEATURE_SETTINGS_ICON, LINK_FEATURE_APP_ACCESS, LINK_FEATURE_BROWSER_CHOICE, LINK_FEATURE_SCREEN_LOCK, LINK_FEATURE_SCREEN_UNLOCK, LINK_FEATURE_SYSTEM_QUESTION, LINK_FEATURE_SCREEN_WORK, ...(o.oneGroup === false ? [] : [LINK_FEATURE_ONE_GROUP])],
    pairing: (peer) => pairing.confirmedWith(peer),
    ...(o.oneGroup === false ? {} : {
      group: {
        feature: LINK_FEATURE_ONE_GROUP,
        replaced: (peer: string) => {
          if (!transport.link(peer).view().features?.includes(LINK_FEATURE_ONE_GROUP)) return;
          one?.replaced(peer);
          void groups?.exchange(peer).catch(() => undefined);
        },
        told: (peer: string) => registry.toldAtDoor(peer),
        atDoor: (peer: string, shows: unknown) => one!.door.atDoor(peer, shows),
        turnedAway: (peer: string, said: unknown) => one!.door.turnedAway(peer, said),
        shows: (peer: string) => one?.door.shows(peer),
      },
    }),
    ...o.transport,
  });

  let accountHash: string | null = o.account ? await o.account.accountHash() : null;
  if (o.account) offs.push(o.account.watch(() => void o.account!.accountHash().then((h) => (accountHash = h))));
  const pairing = new PairingService({
    self: key, registry, wire, clock: o.clock, store: o.store,
    selfTarget: whereNow, log: (line) => console.error(line),
    account: () => accountHash,
    ...(o.handshake ? { handshake: o.handshake } : {}),
    ...(o.rendezvous ? { rendezvous: o.rendezvous } : {}),
    // A merge in a confirmed pairing (R18): the old group's computers are asked to follow, each by its card.
    onMerged: (old, via) => groups?.merged(old, via),
    oneGroup: () => one,
    removedByAccount: (id) => removedIds.has(id),
    newKey: { due: () => newKeyDue(o.home) !== undefined, told: async (host, outs) => (await one?.toldOut(host, outs)) === true },
  });

  // Peers learn this device's name and answer key over the link, so they can check what its app signs (lane D's relay).
  offs.push(shareDeviceUpdates({ transport, registry, key, clock: o.clock }));
  // And its program keys (lane XC): each peer checks every key's own registration before it takes one.
  // A peer's new key with no hand-over asks the person on THIS computer's card (xc-6).
  if (o.programKeys) offs.push(shareProgramKeys({ transport, registry, key, programs: o.programKeys, clock: o.clock, ...(o.openCard ? { openCard: o.openCard } : {}), ...(o.log ? { log: o.log } : {}) }));
  offs.push(mountRenameRequests(transport, registry));

  // One persistent link per pair (§8.2): every paired computer's link is wanted from the start and from its pairing,
  // so a daemon that restarts dials its computers itself; phones and browsers dial in.
  const keepUp = (id: string) => {
    const d = registry.get(id);
    if (d && d.runsCore && d.revokedAt === undefined && id !== key.id) void transport.connect(id).catch(() => undefined);
  };
  for (const d of registry.list()) keepUp(d.id);
  offs.push(registry.watch((c) => {
    if (c.type === "added") keepUp(c.device.id);
  }));
  // When each device was last seen: as its link comes up, and as it goes down.
  const upNow = new Set<string>();
  offs.push(transport.watch((v) => {
    if (v.up === upNow.has(v.peer)) return;
    if (v.up) upNow.add(v.peer);
    else upNow.delete(v.peer);
    registry.seen(v.peer);
  }));

  // The lease's scope: the account's record while signed in, else the group's, else none (a lone computer is its own
  // main, lease.ts). It follows sign-in and sign-out, and a group made at pairing.
  let scopeNow: LeaseScope | undefined;
  const resolveScope = async (): Promise<void> => {
    let next: LeaseScope | undefined;
    if (o.handshake && o.account && (await o.account.accountId()) !== null) next = scopeNow?.id === "account" ? scopeNow : new AccountLeaseScope({ client: o.handshake, account: o.account });
    else if (o.handshake && registry.group()) {
      const id = `group:${registry.group()!.id}`;
      next = scopeNow?.id === id ? scopeNow : await GroupLeaseScope.open({ client: o.handshake, registry, store: o.store });
    }
    if (next?.id !== scopeNow?.id) {
      scopeNow = next;
      main?.scopeChanged();
    }
  };
  await resolveScope().catch(() => undefined);
  if (o.mainComputer !== false) {
    main = startMainComputer({
      home: o.home, self: key.id, registry, transport, clock: o.clock, scope: () => scopeNow,
      paired: async () => { await pairing.settled(); await resolveScope(); },
      ...(o.oneGroup === false ? {} : { lead: async () => { await groups?.lead(); await resolveScope(); } }),
      ...(o.mainComputer ?? {}),
    });
  }

  const sharedClock = new SharedClock({
    self: key.id, base: o.clock, transport, reference: () => main?.lease.state().holder ?? null,
    ...(o.publicTime ? { publicTime: o.publicTime } : {}),
  });
  let lastHolder: string | null | undefined;
  if (main) {
    offs.push(main.lease.watch((st) => {
      if (st.holder === lastHolder) return;
      lastHolder = st.holder;
      sharedClock.referenceChanged();
    }));
  }
  sharedClock.start();
  // An update's restart keeps the lease: it renews just before, and the new daemon renews the same epoch.
  if (main && o.updateGate) {
    const m = main;
    offs.push(o.updateGate.beforeRestart(() => m.beforeUpdateRestart()));
  }

  // The group: members' keys over the links, merges (R18), quorum removals and recovery, fresh signatures.
  const groups = o.handshake
    ? new GroupKeeper({
      registry, store: o.store, handshake: o.handshake, transport, clock: o.clock,
      movingGroup: () => pairing.movingGroup(),
      signedIn: async () => (o.account ? (await o.account.accountId()) !== null : false),
      ...(o.openCard ? { openCard: o.openCard } : {}),
      ...(o.groupCardTimeoutMs !== undefined ? { cardTimeoutMs: o.groupCardTimeoutMs } : {}),
      beforeLeave: async (group) => {
        if (main && scopeNow?.id === `group:${group}` && main.lease.state().holder === key.id) await main.lease.release();
      },
      onChanged: () => void resolveScope().catch(() => undefined),
      ...(o.oneGroup === false ? {} : {
        oneGroup: {
          member: (id: string) => transport.link(id).up && (transport.link(id).view().features ?? []).includes(LINK_FEATURE_ONE_GROUP),
          isOut: (id: string) => one?.isOut(id) === true,
          pairing: () => pairing.list().some((p) => p.status === "confirmed"),
        },
      }),
      ...(o.log ? { log: o.log } : {}),
    })
    : undefined;

  const alone = new Listeners<{ peer: string | undefined; how: "left" | "removed" }>();
  // Out for now, until a computer is paired with it again: what syncs only among the person's devices stops, and starts anew then.
  let out = false;
  const back = new Listeners<void>();
  offs.push(alone.add(() => { out = true; }));
  offs.push(transport.onRevokedByPeer((peer) => { if (one === undefined || !one.hasOthers(peer)) out = true; }));
  offs.push(registry.watch((c) => {
    if (!out || c.type !== "added" || !c.device.runsCore) return;
    out = false;
    back.emit();
  }));

  // The bots' memories (H-M3): versions signed with this device's link key, mail opened with its box key, stamped
  // with the shared clock.
  // The daemon passes the relay plugin's mail here (lane XC 5b): `memory: { mailbox }`, late-bound to the one relay
  // that is on (sync/relay-mailbox.ts). With none on, memory reaches a computer that was off over its link once back.
  const memory = o.memory === false ? undefined : await MemorySync.start({
    home: o.home, self: key.id, key, boxKey, store: o.store, transport, registry, now: () => sharedClock.now(),
    ...(o.memory ?? {}), ...(o.log ? { log: o.log } : {}),
  });

  let mailReading = false;
  // The revoke door's registry: the same registry, whose `revoke` also tells `onRevokedHere`.
  const revokedHere = new Listeners<{ id: string; online: boolean }>();
  const doorRegistry = new Proxy(registry, {
    get(t, p) {
      if (p === "revoke") {
        return async (id: string, reason?: string) => {
          const online = transport.links().some((l) => l.peer === id && l.up);
          await t.revoke(id, reason);
          revokedHere.emit({ id, online });
        };
      }
      const v: unknown = Reflect.get(t, p, t);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
  // A removal's last step at the group's record, looked at again by itself (and at every refresh, the next start's too).
  const stepTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const revokeOptions = (): RevokeOptions => ({
    registry: doorRegistry, store: o.store, ...(o.handshake ? { handshake: o.handshake } : {}), ...(o.account ? { account: o.account } : {}),
    ...(o.services ? { services: o.services } : {}),
    ...(groups ? { removeGroupMember: (group: string, member: string, device?: string) => groups.removeMember(group, member, device) } : {}),
    ...(one ? { group: one } : {}),
    now: () => o.clock.now(),
    later: (id, ms) => {
      clearTimeout(stepTimers.get(id));
      const timer = setTimeout(() => {
        stepTimers.delete(id);
        void retryRevokes(revokeOptions(), id).catch(() => undefined);
      }, ms);
      (timer as { unref?: () => void }).unref?.();
      stepTimers.set(id, timer);
    },
  });
  offs.push(() => { for (const t of stepTimers.values()) clearTimeout(t); });
  // The person's devices as one group: who belongs is what they signed among themselves, passed on over the links.
  if (o.oneGroup !== false) {
    one = new OneGroup({
      registry, key, store: o.store, transport, clock: o.clock, ...(o.handshake ? { handshake: o.handshake } : {}),
      signedIn: async () => (o.account ? (await o.account.accountId()) !== null : false),
      removedOnAccount: (id) => removedIds.has(id),
      onKeyRefused: () => {
        noteNewKeyDue(o.home, key.id);
        o.onNewKeyDue?.();
      },
      whereNow: () => ({ ...(local.relay ? { relay: local.relay } : {}), direct: local.direct }),
      onOut: (ids) => void endAfterCut(revokeOptions(), ids, o.clock.now()).catch(() => undefined),
      onAlone: async (how, had) => {
        // Written down first: whatever comes between, the copies it has of the others' keys go, and its next start has a new key.
        if (how === "removed") {
          noteCopiesOwed(o.home, had[0]);
          noteNewKeyDue(o.home, key.id);
        }
        alone.emit({ peer: had[0], how });
        await endAfterCut({ ...revokeOptions(), removeGroupMember: async () => undefined }, registry.pairs().map((p) => p.peer).filter((id) => registry.get(id)?.revokedAt !== undefined), o.clock.now()).catch(() => undefined);
        await groups?.leave().catch(() => undefined);
        if (how !== "removed") return;
        // Its session with the account would bring the new key in by itself: the person signs in here again.
        registry.forgetAccountDevices();
        const signOut = removedIds.has(key.id) ? o.account?.signOutRemoved() : o.account?.signOut();
        await Promise.race([signOut?.catch(() => undefined), new Promise((r) => { (setTimeout(r, SIGN_OUT_MS) as { unref?: () => void }).unref?.(); })]);
        o.onNewKeyDue?.();
      },
      ...(o.log ? { log: o.log } : {}),
    });
    offs.push(() => one?.close());
    if (removedFirst!.length > 0) {
      one.signRemoved(removedFirst!);
      one.tellAll();
    }
  }
  // (Written down whole: the earlier one goes out now.)
  if (cutShort?.whole === true) {
    void (one ? one.replacesPhone(cutShort.old, cutShort.now) : registry.revokeAlone(cutShort.old, "the app was paired again"))
      .catch((e: unknown) => (o.log ?? console.error)(`[links] a phone's app was paired again, and its earlier key couldn't be taken out: ${e instanceof Error ? e.message : String(e)}`));
  }
  removedFirst = undefined;
  const cut = cutFirst;
  cutFirst = undefined;
  if (cut.length > 0) endCut(cut);

  const refresh = async () => {
    await readNet().catch(() => undefined);
    await pairing.retryRegistrations().catch(() => undefined);
    await groups?.refresh().catch(() => undefined);
    await one?.refresh().catch(() => undefined);
    // A member that didn't know this one yet when it was dialled may by now.
    if (one) for (const d of registry.list()) if (d.addedBy === "group") keepUp(d.id);
    // A revocation's steps the services haven't confirmed yet (S5).
    await retryRevokes(revokeOptions()).catch(() => undefined);
    await resolveScope().catch(() => undefined);
    // Memory mail for this computer, kept while it was off (the driver calls this at start and on a timer). Detached and
    // bounded (lane XC 5b): a slow relay never holds the pairing and revoke retries above, and one read runs at a time.
    if (memory && !mailReading) {
      mailReading = true;
      void memory.takeMail({ budgetMs: MAIL_BUDGET_MS }).catch(() => undefined).finally(() => { mailReading = false; });
    }
  };
  driver = o.driver === false ? undefined : new DirectoryDriver({
    registry, ...(directory ? { pairs: directory } : {}), ...(accountDirectory ? { account: accountDirectory } : {}),
    signedIn: async () => (o.account ? (await o.account.accountId()) !== null : false),
    ...(o.account ? { syncAccount: async () => void (await syncAccountDevices({
      registry, account: o.account!, device: key, boxKey, heard,
      ...(one ? { group: one, selfRemoved: () => one!.accountSaid() } : {}),
      ended: endCut,
    })) } : {}),
    refresh,
    ...(o.driver ?? {}),
  });
  if (o.account) {
    // Signing in or out moves the lease to the account's record or back to the group's, and the account's devices in.
    offs.push(o.account.watch(() => void (driver ? driver.refresh() : resolveScope())));
  }
  // A pairing that finished registered its pair (and maybe made a group): publish to it, open its socket, and move
  // the lease onto the group's record.
  offs.push(pairing.watch((c) => {
    if (c.type !== "changed" || c.pairing.status !== "paired") return;
    void (driver ? driver.paired() : resolveScope());
    groups?.pairingDone();
  }));
  driver?.start();
  const networkChanged = async () => {
    transport.networkChanged();
    if (driver) await driver.networkChanged();
    else await refresh();
  };
  // A restarted sidecar (§8.3) binds afresh, maybe on another port: as after a network change, read the net report
  // again, publish to the pairs and the account, and re-dial.
  if (sidecar) offs.push(sidecar.onRestart(() => void networkChanged().catch(() => undefined)));
  return {
    key, boxKey, registry, wire, transport, pairing, ...(directory ? { directory } : {}),
    ...(accountDirectory ? { accountDirectory } : {}), ...(driver ? { driver } : {}), ...(main ? { main } : {}), clock: sharedClock,
    ...(groups ? { groups } : {}), ...(one ? { oneGroup: one } : {}), ...(memory ? { memory } : {}), revokeOptions,
    onAlone: (fn) => alone.add((a) => fn(a.peer, a.how)),
    onBack: (fn) => back.add(fn),
    removedBy: (peer) => one === undefined || !one.hasOthers(peer),
    onRevokedHere: (fn) => revokedHere.add((r) => fn(r.id, r.online)),
    ...(o.programKeys ? { programKeys: o.programKeys } : {}),
    async refresh() {
      if (driver) await driver.refresh();
      else {
        await refresh();
        await directory?.publish().catch(() => undefined);
      }
    },
    networkChanged,
    whereIs: (id) => {
      if (id === key.id) return { ...(local.relay ? { relay: local.relay } : {}), addrs: [...local.direct] };
      const w = one?.where(id);
      return { ...(w?.relay ? { relay: w.relay } : {}), addrs: [...new Set([...known.list(id), ...(w?.direct ?? [])])].slice(0, 8) };
    },
    localAddresses: () => ({ ...local, direct: [...local.direct] }),
    sidecarPid: () => sidecar?.pid,
    setRelay: (relay) => sidecar?.setRelay(relay),
    async close() {
      driver?.close();
      groups?.close();
      // Mail still waiting for its delay goes now, within the same budget as a read (a slow relay never holds the stop).
      await memory?.flushMail({ budgetMs: MAIL_BUDGET_MS }).catch(() => undefined);
      memory?.close();
      main?.close();
      sharedClock.close();
      for (const off of offs.splice(0)) off();
      await pairing.close();
      await transport.close();
    },
  };
}

/** What the key sync takes beyond the links: the stores and what the daemon knows of plugins and notices. */
export type KeySyncDeps = Pick<KeySyncOptions, "named" | "isPluginSignIn" | "pluginName" | "mcpName" | "signInsRevoked" | "signInsLeft" | "leftRetryMs" | "notices" | "signIns" | "renewsOn" | "scanEveryMs" | "firstScanInBackground" | "log"> & {
  /** The MOSS home (the links' own). */
  home: string;
  /** The contract secret store (the links' own `store`). */
  contract: KeySyncOptions["contract"];
  /** Named sign-ins the named store can't list, for the rotation list (the sign-in stream's MCP sign-ins). */
  moreSignIns?: () => string[] | Promise<string[]>;
  /** The items another sync stream holds (the sign-in stream's), by name, for the rotation list. */
  moreHeld?: () => KeyItemId[];
};

/** The person's API keys on his paired computers (lead L12's key sync, sync/keys.ts), on these links: started by the
 *  daemon once the links are up, as the bots' memories are above, with versions signed by this device's link key and
 *  stamped by the shared clock. From then on a revocation's rotation list names the named store's keys and sign-ins
 *  too. (Lane KS2's sign-in stream starts beside it, from the same links and deps, and hands its records and refresher
 *  to `KeySync.origins` through `combineKeyOrigins`.) */
export async function startKeySync(links: Pick<DeviceLinks, "key" | "transport" | "registry" | "clock"> & Partial<Pick<DeviceLinks, "onRevokedHere" | "onAlone" | "removedBy">>, o: KeySyncDeps): Promise<KeySync> {
  const parted = new Set<string>();
  let left = false;
  const ks = await KeySync.start({
    ...o, self: links.key.id, key: links.key, transport: links.transport, registry: links.registry, now: () => links.clock.now(),
    rotations: () => links.registry.rotations(), ...(links.onRevokedHere ? { onRevokedHere: (fn) => links.onRevokedHere!(fn) } : {}),
    leftItself: () => left,
    // Out for all of the person's devices, by a peer's word while no other member still has this one, or because it left itself.
    revokedByPeer: (peer) => parted.has(peer) || (links.transport.link(peer).revokedByPeer && links.removedBy?.(peer) !== false),
    onRevokedByPeer: (fn) => {
      const offs = [links.transport.onRevokedByPeer(fn), links.onAlone?.((peer, how) => {
        // (The account said it, and names nobody: the copies go all the same.)
        const by = peer ?? (how === "removed" ? "" : undefined);
        if (by === undefined) return;
        left = how === "left";
        parted.add(by);
        fn(by);
      })];
      return () => { for (const off of offs) off?.(); };
    },
  });
  // Every item the stream holds is named even while a store can't be read (a revocation made while it is locked).
  links.registry.setRotationItems(() => rotationItems({
    named: o.named, contract: o.contract, ...(o.moreSignIns ? { moreNamed: o.moreSignIns } : {}),
    held: () => [...ks.heldItems(), ...(o.moreHeld?.() ?? [])],
  }));
  return ks;
}

/** The port the link is bound on: a local address's (a STUN answer's port is the NAT's, not this socket's). */
function localPort(direct: readonly string[]): number | undefined {
  const local = direct.filter(isPrivate);
  return boundLinkPort(local.length > 0 ? local : direct);
}

function isPrivate(addr: string): boolean {
  const host = addr.startsWith("[") ? addr.slice(1, addr.indexOf("]")) : addr.slice(0, addr.lastIndexOf(":"));
  if (/^(10\.|192\.168\.|127\.|169\.254\.)/.test(host)) return true;
  const m = /^172\.(\d+)\./.exec(host);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  const h = host.toLowerCase();
  return h === "::1" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80");
}

/** Where to dial a device with no directory: its registry key, only a strict Ed25519 point (publicKeyFromBase64), and the
 *  addresses its authenticated links were last seen on (`known`, from `KnownAddresses`; each dial still proves the key). */
export function fallbackDialTarget(registry: Pick<FileDeviceRegistry, "get">, id: string, known: readonly string[] = []): DialTarget | undefined {
  const d = registry.get(id);
  if (!d || d.revokedAt !== undefined) return undefined;
  const key = publicKeyFromBase64(d.publicKey);
  return key ? withKnownAddresses({ key: key as DialTarget["key"] }, known, isPrivate) : undefined;
}
