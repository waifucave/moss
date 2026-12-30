// The daemon's side of lane H's links (H-M1, #170; plan §4 C M2; the daemon integration lane): this device's links
// started at boot and closed at stop, their methods on MOSS connections, the `peer.call` door, and a re-dial on every
// network change or wake.
//   - The link sidecar (`moss-link`, which lane M ships beside the core) is the one beside the daemon's own binary,
//     with its links resolved (`bundledLinkBinary`), never one an environment variable or the PATH names: the sidecar
//     is handed the device key. Without it the daemon runs with no links, and says so.
//   - The device key and box key live in the contract secret store (`MossSecretStore`), as device items.
//   - The handshake (`https://handshake.waifucave.com`, or the dev/test build's `MOSS_HANDSHAKE_URL`) finds peers and
//     keeps the main computer's lease on the group's record; public time servers set the shared clock's reference.
//   - The waifucave account and short codes' rendezvous come from lane I's settings (`waifucaveAccount`: the
//     environment in dev and test builds only, `<moss home>/account.json`, then production's). The daemon never
//     passes `distBuild` or an environment of its own: the compile-time build kind decides.
//   - A sensitive device change (add, revoke, the main computer) made in the user's own terminal goes through; any
//     other opens a card through `openCard`, which refuses until C-M3's approval broker raises it (the controller's
//     ruling: `refuseUntilBroker`; C-M3 passes `brokerCardOpener(broker)`).
//   - The main computer (H-M2): `main.*`, another computer's request to make this one main (`mountMainChoiceRequests`),
//     the pair's hand-over (`handOver`), and the lease renewed just before an update's restart (`updateGate`).
//   - `peer.call` runs through the MOSS server's `dispatch`. A call that needs the user's signed answer is refused
//     until C-M3's cards render (`renderNothing`), so verifySignedAnswer fails closed.
//   - A paired phone or browser speaks the MOSS protocol over its link (H-M2's `mountRemoteClients`, on the MOSS
//     server through `mountMossRemoteClients`, C-M3 item 3) when the daemon passes `clients`.
// Still to come: the sidecar's spawn under the fence (with C-M2's Bash fence: UDP and its pipes only), and the devices
// area's events (`devicesEvents`), once the MOSS server sends `core.event`s.
import { TerminalChanges } from "../devices/terminal-changes";
import { accountDeletionMethods } from "../deletion/account-rpc";
import { endAccountHere, resumeAccountDeletion } from "../identity/account-deletion";
import { existsSync } from "node:fs";
import { machineName } from "../platform/machine-name";
import type { Caller, MossRole } from "@waifucave/moss-protocol";
import type { Clock } from "../contracts/clock";
import type { SecretStore } from "../contracts/secret-store";
import type { AnswerLedger, CallCardRenderer } from "../contracts/approval-broker";
import { SntpTimeSource } from "../clock/shared-clock";
import type { AccountClient } from "../identity/account";
import { waifucaveAccount, type WaifucaveAccount, type WaifucaveAccountOptions } from "../identity/account-config";
import { DIST_BUILD } from "../build-kind";
import { ContractError } from "../contracts/common";
import { brokerCardOpener, devicesEvents, devicesMethods, mountMainChoiceRequests, type CardOpener, type DevicesMethodsDeps } from "../devices/rpc";
import type { ApprovalBroker } from "../contracts/approval-broker";
import type { UpdateRestartGate } from "../lease/main";
import { safeDeviceName } from "../devices/names";
import { HandshakeClient } from "../links/handshake";
import { MemoryNetwork } from "../links/memory-wire";
import type { SyncMailbox } from "../sync/mailbox";
import { startDeviceLinks, type DeviceLinks, type DeviceLinksOptions } from "../links/node";
import { bundledLinkBinary } from "../links/sidecar-binary";
import { mountPeerCall } from "../links/peer-call";
import { watchNetwork } from "../platform/network-watch";
import { laneMethodHandlers, type MossHandler } from "./moss";
import { mountMossRemoteClients, type MossRemoteClientsOptions } from "./link-clients";
import { point } from "../loop-watch";

/** Until C-M3's broker: no card can be raised, so a change that needs one is refused. */
export const refuseUntilBroker: CardOpener = async () => ({ allowed: Promise.resolve(false) });

/** How long a device change's card waits for the approval broker while the engine's parts are still coming up (as the plugins'
 *  late broker waits, `LATE_BROKER_WAIT_MS`). */
export const DEVICE_CARD_BROKER_WAIT_MS = 45_000;

/** The daemon's card opener for the device changes: the broker's once the parts are up (`broker()` is undefined before). Until then,
 *  with `ready` (settled when the parts are up, or with undefined when they never come), the card waits for it, bounded by `waitMs`
 *  and the caller's signal; without `ready`, or when the parts never brought a broker, a refusal.
 *  The links answer `device.pair.begin`/`join` before the parts are up: a pairing joined in that window reached its words with
 *  no broker for its add card, was ended on that side alone, and the other side's card stayed up with nothing to pair with.
 *  The caller's options (`signal`: a pairing that ends withdraws its add card) go through to the broker: a wrapper that drops them leaves the
 *  card of a failed pairing up for the person to press. */
export const openOnBroker = (
  broker: () => Pick<ApprovalBroker, "request" | "watch"> | undefined,
  ready?: Promise<unknown>,
  waitMs = DEVICE_CARD_BROKER_WAIT_MS,
): CardOpener => async (req, opts) => {
  const now = broker();
  if (now) return brokerCardOpener(now)(req, opts);
  if (ready === undefined || opts?.signal?.aborted) return refuseUntilBroker(req, opts);
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      opts?.signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, waitMs);
    (timer as { unref?: () => void }).unref?.();
    opts?.signal?.addEventListener("abort", done, { once: true });
    ready.then(done, done);
  });
  const later = opts?.signal?.aborted ? undefined : broker();
  return later ? brokerCardOpener(later)(req, opts) : refuseUntilBroker(req, opts);
};

/** Until C-M3's sealed cards: no call's card can be rebuilt, so a signed answer never checks out. */
export const renderNothing: CallCardRenderer = () => undefined;

/** Each card id claimed once (C-M3's ledger persists it and expires it with its card). */
export function memoryLedger(): AnswerLedger {
  const seen = new Set<string>();
  return { claim: (id) => (seen.has(id) ? false : (seen.add(id), true)) };
}

/** This computer's device name by default: its host name without the domain (`studio.local` is `studio`), with no
 *  anything the one rule for names refuses (`devices/names.ts`: control, invisible and direction-changing characters, fillers,
 *  stacks of accents) left out, cut to 63 characters; `Computer` when nothing is left. A host name the registry can't take as it is
 *  (a CI runner's long generated one) must never keep the links from starting, and never be a name every other device turns away. */
export function defaultDeviceName(host: string): string {
  return safeDeviceName(host.split(".")[0] ?? "");
}

/** The link sidecar beside the daemon's own binary (its links resolved, `bundledLinkBinary`); null when there's none
 *  (a daemon run from source, whose executable is Bun). Never one an environment variable or the PATH names. */
export function linkSidecarBinary(execPath = process.execPath, platform: NodeJS.Platform = process.platform): string | null {
  let beside: string;
  try {
    beside = bundledLinkBinary(execPath, platform);
  } catch {
    return null;
  }
  return existsSync(beside) ? beside : null;
}

export interface DaemonLinksInput {
  home: string;
  store: SecretStore;
  clock: Clock;
  /** This computer's name in the tree and its kind. */
  self?: DeviceLinksOptions["self"];
  /** Runs a peer's call as that peer, under the role's allow list (`MossServer.dispatch`). */
  dispatch(method: string, params: unknown, caller: Extract<Caller, { kind: "peer" }>, role: Extract<MossRole, "remote" | "web">): Promise<unknown>;
  /** The MOSS server and its tokens, for paired phones' and browsers' connections over their links. */
  clients?: { server: MossRemoteClientsOptions["server"]; tokens: MossRemoteClientsOptions["tokens"] };
  /** Settles once the engine's parts are up: until then a paired computer's call to what they serve is told "still
   *  starting" (`LinkTransportOptions.startingUntil`), from the transport's first moment. */
  startingUntil?: Promise<unknown>;
  /** `KeptThere.carry`, once the sessions are up. */
  carry?: DevicesMethodsDeps["carry"];
  openPage?: DevicesMethodsDeps["openPage"];
  /** The MOSS server's lane handlers, filled in once the links are up. */
  handlers: Record<string, MossHandler>;
  /** Opens a sensitive change's card (lane C's broker, `brokerCardOpener`); `refuseUntilBroker` until C-M3. */
  openCard?: CardOpener;
  /** Replacing this desktop's answer key: lane C's broker and this computer's name, read at each call
   *  (`DevicesMethodsDeps.answerKeyRotation`). */
  answerKeyRotation?: DevicesMethodsDeps["answerKeyRotation"];
  /** The device registry as soon as it opens (`DeviceLinksOptions.onRegistry`), and that `device.answerKey.set` is
   *  served from there (the daemon's own `answerKeyMethods`), so the links don't serve a second one. */
  onRegistry?: DeviceLinksOptions["onRegistry"];
  /** This computer's program answer keys (lane RT's table), sent to its peers (lane XC, `shareProgramKeys`). */
  programKeys?: DeviceLinksOptions["programKeys"];
  /** The memory sync's mailbox (lane XC 5b): the relay plugin's mail, late-bound (sync/relay-mailbox.ts). Without it,
   *  memory reaches a computer that was off only over its link once it's back. */
  memoryMailbox?: SyncMailbox;
  answerKeyServed?: true;
  /** Local apps that can answer a pairing card. */
  pairingApp?: () => boolean;
  /** A removal still needs a card while an app or phone is connected. */
  personAt?: () => boolean;
  /** The daemon's update gate (`RunningDaemon.updateGate`, lane M): the lease renews just before an update's restart. */
  updateGate?: UpdateRestartGate;
  /** This computer was removed and gets a new key at its next start, which is due (`DeviceLinksOptions.onNewKeyDue`). */
  onNewKeyDue?: DeviceLinksOptions["onNewKeyDue"];
  /** The handshake: at the account settings' `handshakeUrl` (production's unless a dev or test build overrides it) by
   *  default; a test's local stand-in, or null for none. */
  handshake?: HandshakeClient | null;
  /** The account and short codes' rendezvous: `waifucaveAccount`'s by default; a test's own, or null for neither (signed
   *  out, no short codes). Only with the default handshake: the rendezvous lives at the handshake, so a test that
   *  passes its own handshake (or none) passes its own account and rendezvous too, or has neither. */
  account?: Pick<WaifucaveAccount, "account" | "rendezvous"> | null;
  /** Tests only: the built-in account settings `waifucaveAccount` starts from, in place of `PRODUCTION_ACCOUNT_SETTINGS`. */
  accountProduction?: WaifucaveAccountOptions["production"];
  /** Public time for the shared clock's reference: SNTP by default; null for none (tests never reach the network). */
  publicTime?: DeviceLinksOptions["publicTime"] | null;
  /** The main computer's timings and clocks, for tests. */
  mainComputer?: DeviceLinksOptions["mainComputer"];
  /** Test seams: the wire and where peers are (no sidecar), the directories' driver, and the network watch. */
  wire?: DeviceLinksOptions["wire"];
  directory?: DeviceLinksOptions["directory"];
  driver?: DeviceLinksOptions["driver"];
  watch?: typeof watchNetwork;
  /** Also told what the links' network watch sees (a wake, a change of address), after the links are. */
  onNetwork?(): void;
  binary?: string | null;
  /** The sidecar's network for tests: no relay, loopback only, nothing published (`n0Lookup: false`). */
  sidecar?: Pick<NonNullable<DeviceLinksOptions["sidecar"]>, "relay" | "bind" | "n0Lookup">;
  log?(line: string): void;
  /** Where the devices area's events go (`device_changed`, `device_removed`, `link_changed`, `pairing_changed`, `lease_changed`):
   *  the daemon passes the MOSS server's `coreEvent`, which sends each to the connections of the roles and capability its spec
   *  names. Without it none is sent (a test that watches the registry and the pairing itself). */
  emit?(event: Record<string, unknown> & { type: string; ts: number }): void;
}

export interface DaemonLinks {
  readonly links: DeviceLinks | null;
  /** The waifucave account client, when the account is set up here (its tokens: `identity/account-tokens.ts`). */
  readonly account?: AccountClient;
  /** `pair.quit{handOver}`: the bots go to another computer (`main.handOver`); nothing without a main computer. */
  handOver(): Promise<void>;
  close(): Promise<void>;
}

export async function startDaemonLinks(input: DaemonLinksInput): Promise<DaemonLinks> {
  const log = input.log ?? (() => {});
  const binary = input.binary !== undefined ? input.binary : linkSidecarBinary();
  // No sidecar (a daemon run from source, a build without it): this computer runs local-only, on a wire with no other
  // device on it. Its links, the computer node, the folder tree, the bots and the agents all start; it just can't pair
  // or reach another device until it has the sidecar. One computer on its own is the main case, not an error.
  const localOnly = !input.wire && !binary;
  if (localOnly) log("[links] no link sidecar (moss-link) beside the daemon: this environment runs local-only, without links to other devices");
  // Local-only, nothing leaves the machine: no account or handshake (no other device to find or pair), no public time
  // (the shared clock has no one to share with), no directories' driver (nothing to publish or look up) and no network
  // watch (no one to re-dial). A test's own seams still win.
  const settings = input.handshake === undefined && !localOnly
    ? await waifucaveAccount({ home: input.home, store: input.store, clock: input.clock, ...(input.accountProduction ? { production: input.accountProduction } : {}), log })
    : undefined;
  // A dev or test build that names a handshake it can't use (http to a host that isn't this one, say) doesn't start
  // its links on production's instead: it says why and stops there. A release build ignores the override anyway.
  const badHandshake = DIST_BUILD ? undefined : settings?.config.problems.find((p) => p.startsWith("handshakeUrl ("));
  if (badHandshake !== undefined) {
    throw new ContractError("invalid", `the links don't start: ${badHandshake}, and a dev build never falls back to production's handshake`);
  }
  const account = input.account === undefined ? settings : input.account ?? undefined;
  const handshake = input.handshake === undefined
    ? (localOnly ? undefined : new HandshakeClient({ baseUrl: settings!.handshakeUrl, clock: input.clock }))
    : input.handshake ?? undefined;
  const publicTime = input.publicTime === undefined ? (localOnly ? undefined : new SntpTimeSource()) : input.publicTime ?? undefined;
  const driver = input.driver !== undefined ? input.driver : localOnly ? false : undefined;
  const openCard = input.openCard ?? refuseUntilBroker;
  point("links: the account and the handshake are set up; the device links start");
  const sidecar: NonNullable<DeviceLinksOptions["sidecar"]> = { ...(input.sidecar ?? {}), binary: binary!, onLog: (l: string) => log(`[moss-link] ${l}`) };
  const links = await startDeviceLinks({
    home: input.home, store: input.store, clock: input.clock,
    self: input.self ?? { name: defaultDeviceName(machineName()), kind: "desktop", os: process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux" },
    ...(input.wire ? { wire: input.wire } : localOnly ? { wire: (key: { publicKey: Uint8Array }) => new MemoryNetwork().endpoint(key.publicKey) } : { sidecar }),
    ...(input.directory ? { directory: input.directory } : {}),
    ...(handshake ? { handshake } : {}),
    ...(account?.account ? { account: account.account } : {}),
    ...(account?.rendezvous ? { rendezvous: account.rendezvous } : {}),
    ...(publicTime ? { publicTime } : {}),
    ...(input.mainComputer !== undefined ? { mainComputer: input.mainComputer } : {}),
    ...(driver !== undefined ? { driver } : {}),
    ...(input.updateGate ? { updateGate: input.updateGate } : {}),
    ...(input.onNewKeyDue ? { onNewKeyDue: input.onNewKeyDue } : {}),
    openCard,
    ...(input.startingUntil ? { transport: { startingUntil: input.startingUntil } } : {}),
    ...(input.onRegistry ? { onRegistry: input.onRegistry } : {}),
    ...(input.programKeys ? { programKeys: input.programKeys } : {}),
    ...(input.memoryMailbox ? { memory: { mailbox: input.memoryMailbox } } : {}),
    log,
  });
  point("links: the device links are up; the computer node and its records next");
  const offs: Array<() => void> = [];
  try {
    const signedAccount = account?.account;
    Object.assign(input.handlers, laneMethodHandlers(devicesMethods({
      registry: links.registry, pairing: links.pairing, transport: links.transport, clock: links.clock, openCard,
      revoke: links.revokeOptions(), ...(links.main ? { main: links.main } : {}), ...(links.oneGroup ? { oneGroup: links.oneGroup } : {}), whereIs: links.whereIs, ...(signedAccount ? { account: signedAccount } : {}),
      ...(input.answerKeyRotation ? { answerKeyRotation: input.answerKeyRotation } : {}),
      ...(input.answerKeyServed ? { answerKey: false as const } : {}),
      ...(input.pairingApp ? { pairingApp: input.pairingApp } : {}),
      ...(input.personAt ? { personAt: input.personAt } : {}), ...(input.carry ? { carry: input.carry } : {}), ...(input.openPage ? { openPage: input.openPage } : {}),
      terminalChanges: new TerminalChanges(input.home), log,
      ...(input.programKeys ? { programKeys: input.programKeys } : {}),
    })));
    // The account's deletion (the deletion lane): the person's `account.delete`; an account deleted on another device ends
    // here at this device's next contact with the account service (its 410), once; and a deletion the last run began is
    // finished.
    Object.assign(input.handlers, laneMethodHandlers(accountDeletionMethods({
      home: input.home, ...(signedAccount ? { account: signedAccount } : {}), registry: links.registry, clock: input.clock, openCard, log,
    })));
    if (signedAccount) {
      offs.push(signedAccount.whenEnded(() => void endAccountHere({ account: signedAccount, registry: links.registry, log }).catch(() => undefined)));
      void resumeAccountDeletion({ home: input.home, account: signedAccount, registry: links.registry, clock: input.clock, log });
    }
    // The devices area's events: a page learns a device came or went, a link's path changed, and the pairing it started moved on
    // (the four words arrived, its card was answered): it never has to poll.
    if (input.emit) {
      offs.push(devicesEvents({ registry: links.registry, transport: links.transport, pairing: links.pairing, clock: links.clock, ...(links.main ? { main: links.main } : {}) }, input.emit));
    }
    if (links.main) offs.push(mountMainChoiceRequests({ transport: links.transport, registry: links.registry, main: links.main, openCard, log }));
    const self = links.key.id;
    offs.push(mountPeerCall(links.transport, {
      computer: () => links.registry.get(self)?.computer ?? self,
      devices: links.registry, ledger: memoryLedger(), render: renderNothing, clock: input.clock,
      dispatch: (method, params, caller, role) => input.dispatch(method, params, caller, role),
    }));
    if (input.clients !== undefined) {
      offs.push(mountMossRemoteClients({ transport: links.transport, registry: links.registry, server: input.clients.server, tokens: input.clients.tokens, log }));
    }
    if (!localOnly || input.watch) offs.push((input.watch ?? watchNetwork)((why) => {
      log(`[links] network ${why === "wake" ? "after a wake" : "changed"}: re-dialling`);
      void links.networkChanged().catch(() => undefined);
      input.onNetwork?.();
    }));
  } catch (err) {
    for (const off of offs.splice(0).reverse()) off();
    await links.close();
    throw err;
  }
  void links.refresh().catch(() => undefined);
  return {
    links,
    ...(account?.account ? { account: account.account } : {}),
    handOver: async () => {
      if (links.main) await links.main.coordinator.handOver();
    },
    async close() {
      for (const off of offs.splice(0).reverse()) off();
      await links.close();
    },
  };
}
