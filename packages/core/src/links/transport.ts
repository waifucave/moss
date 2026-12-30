// MOSS's LinkTransport (spec §8.2 "One persistent link per device pair"; contracts/link-transport.ts): one long-lived
// link per device pair over an authenticated wire (iroh through the link sidecar, or the in-memory wire in tests).
//
// How a link works:
// * A link is one `PeerLink` object per peer that outlives its connections. It may hold several wire connections at
//   once (both sides dialled, or a re-dial after a network change); new requests go on the best one, and every live
//   one is answered on. The best is the one whose hello agreed the highest sequence number, ties going to the one the
//   smaller device id dialled; both sides rank the same way, so they agree which ones to retire, and a retired
//   connection closes once nothing is in flight on it.
// * The dialler's first message is `peer.hello` (protocol version, device, lease epoch, features, a proposed
//   sequence number, and an optional mark of the sender's start); the acceptor checks the device is the authenticated
//   key's, answers with the version and the agreed sequence (and its own mark), and only then does either side take
//   requests on that connection. The mark only tells a link held as up that the peer's engine started again: the link
//   reports down, then up, so a listener that keeps something per peer process sees the restart.
// * Messages travel on lanes, one stream per priority class per direction (control, tokens, screenshots, files), so
//   a big message never holds up the small ones of a higher class; each LinkStream is a stream of its own (§8.2).
// * Only paired, unrevoked devices get a link: an incoming connection from any other key is closed, and a revocation
//   cuts the device's connections at once (§8.1; the controller's ruling: links refuse unpaired and revoked keys).
// * Calls fail fast: with no live connection a request waits for at most one dial, and none when the last dial
//   failed within `failFastMs`; a request in flight when its connection drops fails `offline` (§9.1).
// * A link re-dials by itself with backoff after a loss, and at once on `networkChanged` (S1: re-dial on every
//   network change and wake, keep whichever connection answers first).
import { isUse } from "./use";
import { pathLabel, viewPath } from "./path-label";
import { peerTakesTreeCall, treeFeature, treeProtocolOf } from "@waifucave/moss-protocol";
import { type LinkPath, type LinkView, PEER_PROTOCOL_VERSION_RANGE } from "./versions";
import type { Clock, TimerHandle } from "../contracts/clock";
import { ContractError, isContractError, Listeners, type Unsubscribe } from "../contracts/common";
import { deviceIdFor, type DeviceChange, type DeviceRecord } from "../contracts/device-registry";
import { LINK_PRIORITIES, type Link, type LinkPriority, type LinkRequestOptions, type LinkStream, type LinkTransport } from "../contracts/link-transport";
import { toBase64Url } from "../identity/bytes";
import { decode, encode } from "./codec";
import { mountTrace, mountTraceOn } from "../mount/trace";
import { FrameReader, frame } from "./frames";
import { LEGACY_IDLE_TIMEOUT_MS, LEGACY_KEEPALIVE_MS, LINK_IDLE_TIMEOUT_MS, LINK_KEEPALIVE_MS, REDIAL_LADDER_MS, nextRedialWaitMs } from "./timings";
import {
  ALPN_LINK, CLOSE_PROTOCOL, LIVE_STREAM_WINDOW, STREAM_WINDOW, CLOSE_REVOKED, CLOSE_SHUTDOWN, CLOSE_SUPERSEDED, CLOSE_UNPAIRED, type DialTarget,
  type PathInfo, RESET_ABORTED, RESET_CONN_LOST, RESET_NOT_FOUND, WIRE_PRIORITY, type WireConn, type WireEndpoint,
  WireOffline, type WireStream,
} from "./wire";

/** Where a paired peer may be reached; undefined when no address is known. */
export interface PeerDirectory {
  target(device: string): Promise<DialTarget | undefined> | DialTarget | undefined;
  /** The addresses this computer kept for the peer, with nothing else: its key and those addresses, no relay, no network call; undefined when none are kept.
   *  A redial inside its fast window knocks on them (`PeerLink.#knock`) beside the full dial. */
  knownTarget?(device: string): DialTarget | undefined;
}

/** One dial attempt in a plan: when it starts, after the first, and whether it may use the relay. */
export interface DialStep {
  atMs: number;
  directOnly: boolean;
}

/** How a link dials a peer (the dial policy, edit 6 of the S1 report; `dial-policy.ts`). */
export interface DialPlanner {
  plan(peer: string, target: DialTarget): DialStep[] | Promise<DialStep[]>;
}

const ONE_DIAL: DialPlanner = { plan: () => [{ atMs: 0, directOnly: false }] };

export interface LinkTransportOptions {
  /** This device's id. */
  self: string;
  wire: WireEndpoint;
  /** Who is paired, and the revocations to act on. */
  registry: { get(id: string): DeviceRecord | undefined; watch(fn: (c: DeviceChange) => void): Unsubscribe };
  directory: PeerDirectory;
  clock: Clock;
  planner?: DialPlanner;
  /** The lease epoch the hello carries. */
  epoch?: () => number;
  /** The lease record that epoch counts in (`account`, `group:<id>`): a peer compares like with like (check 4). */
  epochScope?: () => string | undefined;
  /** The epoch a peer's hello carried, with its scope when it named one: a hint to read the lease again, never a
   *  fencing token by itself. */
  onPeerEpoch?: (peer: string, epoch: number, scope?: string) => void;
  /** A link to `peer` finished its hello (its connection is the peer's authenticated key, and the hello named it), or its
   *  path moved while it was up: where the peer was reached, to keep for a start with no directory (`KnownAddresses`). */
  onPeerPath?: (peer: string, path: PathInfo) => void;
  features?: readonly string[];
  /** Whether a pairing with this device is confirmed here and being written down. A removed device that dials in then (the other side wrote it
   *  down first) hears "not yet", as at a first pairing, and dials again; it gets no link before it is written down here. */
  pairing?: (peer: string) => boolean;
  /** The person's devices as one group (links/one-group.ts): what a computer that is out hears at this door in place of a
   *  bare refusal, and what this one makes of it when it is told so elsewhere. A removed device gets no link either way. */
  group?: {
    /** A new session took over an up link, without a new up event. */
    replaced?(peer: string): void;
    /** The hello feature a computer names that takes such an answer. */
    feature: string;
    /** Whether that removed computer is told why. */
    told(peer: string): boolean;
    /** A removed computer dialled in, with what it knows (`shows`): the signed statements to answer it with. */
    atDoor(peer: string, shows: unknown): Promise<unknown>;
    /** `peer`'s door turned this device away and said this: whether this device is out. */
    turnedAway(peer: string, said: unknown): Promise<boolean>;
    /** What to show at `peer`'s door, when it turned this device away though it belongs. */
    shows(peer: string): unknown;
  };
  /** The mark of this transport's start that its hellos carry (`newStartMark`): made at random when none is given. A
   *  value is for a test; `null` sends none, as a build that predates the mark does. */
  startMark?: string | null;
  /** The tree protocol this daemon names in its hello (`treeFeature`); default `TREE_PROTOCOL`. Tests play an older
   *  peer with it. */
  treeProtocol?: { major: number; minor: number };
  /** A relay's id for `LinkView.relay`, from its URL (the relay plugin that configured it). */
  relayLabel?: (url: string) => string | undefined;
  dialTimeoutMs?: number;
  failFastMs?: number;
  /** Settles once this engine's parts (its computer node, the bots, the agents) are up: until then a call to a method
   *  nothing serves yet is answered "still starting" (`startingUntil`). Given at construction, so no call that comes
   *  before the links are handed over is told anything else. */
  startingUntil?: Promise<unknown>;
  /** The probe interval and idle timeout of every link but a direct one between two computers (a phone's, a browser's, a
   *  relay-carried one): `timings.ts`'s LEGACY pair. A test naming them names them for every link. */
  keepaliveMs?: number;
  idleTimeoutMs?: number;
  /** The same for a direct link between two computers (default `timings.ts`'s short pair; else `keepaliveMs` and
   *  `idleTimeoutMs` when those are named). */
  directKeepaliveMs?: number;
  directIdleTimeoutMs?: number;
  /** Told when a link is closed for silence, with how long it had been quiet. */
  log?: (line: string) => void;
  helloTimeoutMs?: number;
  retireGraceMs?: number;
  redialBackoffMs?: readonly number[];
  /** Tests: the fast redial window and its step for a dial that only knocks on kept addresses (`timings.ts`'s defaults otherwise). */
  fastRedialWindowMs?: number;
  fastRedialStepMs?: number;
  /** How long after this side added a peer its "not paired yet" refusal means "try again" (it may not have added
   *  this device yet); after that it is a failure and the link stops being wanted. */
  unpairedGraceMs?: number;
}

const DEFAULTS = {
  dialTimeoutMs: 5_000,
  failFastMs: 2_000,
  keepaliveMs: LEGACY_KEEPALIVE_MS,
  idleTimeoutMs: LEGACY_IDLE_TIMEOUT_MS,
  helloTimeoutMs: 5_000,
  retireGraceMs: 5_000,
  redialBackoffMs: REDIAL_LADDER_MS,
  unpairedGraceMs: 60_000,
};

type ResolvedLinkOptions = Required<Omit<LinkTransportOptions, "relayLabel" | "epoch" | "epochScope" | "onPeerEpoch" | "onPeerPath" | "log" | "startMark" | "group">> & Pick<LinkTransportOptions, "relayLabel" | "epoch" | "epochScope" | "onPeerEpoch" | "onPeerPath" | "log" | "group">;

const PRIORITY_OF: Record<number, LinkPriority> = { 3: "control", 2: "tokens", 1: "screenshots", 0: "files" };
/** Measured only (the mount trace seam): the live folder's calls whose time on the link is split, by the tag of their
 *  `split <tag>:` line on the asking side (OUT) and on the holder's (IN). A write keeps FW1's tags. */
const TRACED_OUT: ReadonlyMap<string, string> = new Map([["tree.writeAt", "linkOut"], ["tree.read", "linkOutRead"], ["tree.stat", "linkOutStat"]]);
const TRACED_IN: ReadonlyMap<string, string> = new Map([["tree.writeAt", "linkIn"], ["tree.read", "linkInRead"], ["tree.stat", "linkInStat"]]);
/** The smallest answer whose decode on the asking side is traced (a live folder's read of a large piece). */
const TRACED_ANSWER_MIN = 256 * 1024;

/** How far a peer's connection sequence may run ahead of the last this side saw: enough for any real run of
 *  re-dials, never a jump that would wrap the ranking. */
const MAX_SEQ_JUMP = 1_000_000;

function seqOk(seq: unknown, last: number): seq is number {
  return typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0 && seq <= last + MAX_SEQ_JUMP;
}

/** How long a removed computer's connection stays open after its answer went out, so the answer arrives. */
const DOOR_LINGER_MS = 1_000;

/** How long a retired, idle connection stays open before its dialler closes it, so its last bytes get out. */
const RETIRE_LINGER_MS = 250;

type Handler = (params: unknown, from: string) => unknown | Promise<unknown>;

/** How many different reasons for failed dials one outage says, at most (each once). */
const SAID_KINDS = 8;
/** How often a link says its liveness check ran late. */
const LATE_SAID_EVERY_MS = 60_000;
/** A request nobody awaited that the link's end (or a failed dial) rejected: it is not a crash, but it is said once in the log, with
 *  the method's name and the reason's code (never params, a payload or a peer key), so a dropped request stays visible. Whether anyone
 *  awaited is whether a `then`, `catch` or `finally` was ever called on the promise handed out; checked a macrotask after the
 *  rejection so a late attach still counts. */
function droppedRequestSaid<R>(asked: WatchedRequest<R>, method: string, log: ((line: string) => void) | undefined): Promise<R> {
  // Register directly on the request, without counting our own listener as the caller.
  Promise.prototype.then.call(asked, undefined, (e: unknown) => {
    setTimeout(() => {
      if (asked.observed) return;
      const why = e instanceof ContractError ? e.code : e instanceof Error ? e.name : "failed";
      try { log?.(`links: a request nobody waited for (${method}) ended with ${why}`); } catch { /* a log line is never a reason to fail */ }
    }, 0);
  });
  return asked;
}

/** A real promise, so native consumers can use it. Await, catch and finally all call then on a subclass. */
class WatchedRequest<T> extends Promise<T> {
  observed = false;
  static override get [Symbol.species](): PromiseConstructor { return Promise; }
  override then<A = T, B = never>(onfulfilled?: ((value: T) => A | PromiseLike<A>) | null, onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null): Promise<A | B> {
    this.observed = true;
    return super.then(onfulfilled, onrejected);
  }
}
const offline = (peer: string, extra: Record<string, unknown> = {}) => new ContractError("offline", `${peer} can't be reached`, { peer, ...extra });
/** The error a link's end gives one request or stream it ended: the same class, code, message and detail, plus what names the one it
 *  is for (a request's `method`, a stream's `label`; never params or payloads), so a rejection nobody handled says which call it was. */
function endedFor(err: Error, extra: Record<string, unknown>): Error {
  return err instanceof ContractError ? new ContractError(err.code, err.message, { ...err.detail, ...extra }) : err;
}
/** A call that was sent when the link was closed as silent: the peer may have run it (`offlineAs`, tree/remote.ts, words it so). */
const lostInFlight = (peer: string) => new ContractError("offline", `the link to ${peer} was lost while a call was in flight`, { peer, lostInFlight: true });

// A wire write only hands bytes to the wire. Even a failed write isn't proof the peer didn't take the command.
const toolUnanswered = (peer: string) => new ContractError("offline", "The command may have run on the other environment. Check before running it again.", { peer, method: "tool.run", lostInFlight: true });
const toolUnsent = (peer: string) => new ContractError("offline", "The connection closed before the command was sent.", { peer, method: "tool.run", notSent: true });

function errorToWire(err: unknown): { code: string; message: string; detail?: unknown } {
  if (err instanceof ContractError) return err.toJSON();
  return { code: "failed", message: err instanceof Error ? err.message : String(err) };
}

export class MossLinkTransport implements LinkTransport {
  readonly self: string;
  /** What this transport's hellos say of its own start (`newStartMark`): one value for as long as the transport lives, so
   *  a peer that sees another one on a link it holds up knows this computer's engine started again. A daemon makes one
   *  transport, so the mark is the engine's; a test that starts a second transport under the same key plays a restart.
   *  Undefined sends none. */
  readonly startMark: string | undefined;
  readonly #o: ResolvedLinkOptions;
  readonly #links = new Map<string, PeerLink>();
  readonly #handlers = new Map<string, Handler>();
  readonly #notify = new Map<string, Listeners<{ params: unknown; from: string }>>();
  readonly #streamHandlers = new Map<string, (stream: LinkStream, meta: unknown, from: string) => void>();
  readonly #watchers = new Listeners<LinkView>();
  readonly #offs: Unsubscribe[] = [];
  #tick: TimerHandle | undefined;
  #closed = false;
  /** While this engine's parts (its computer node, the bots, the agents) are still coming up: a call to a method no
   *  part serves yet is answered "still starting", retryable, never "serves no" (which reads as an older build). */
  #starting = false;
  networkChanges = 0;

  constructor(opts: LinkTransportOptions) {
    this.self = opts.self;
    this.startMark = opts.startMark === undefined ? newStartMark() : opts.startMark ?? undefined;
    if (opts.startingUntil !== undefined) this.startingUntil(opts.startingUntil);
    this.#o = {
      planner: ONE_DIAL, features: [], ...DEFAULTS, ...opts,
    } as ResolvedLinkOptions;
    // A direct link between two computers takes the short pair; a test that names the probe and idle times names them for all.
    this.#o.directKeepaliveMs = opts.directKeepaliveMs ?? opts.keepaliveMs ?? LINK_KEEPALIVE_MS;
    this.#o.directIdleTimeoutMs = opts.directIdleTimeoutMs ?? opts.idleTimeoutMs ?? LINK_IDLE_TIMEOUT_MS;
    this.#offs.push(opts.wire.onIncoming(ALPN_LINK, (conn) => void this.#accept(conn)));
    this.#offs.push(opts.registry.watch((c) => {
      if (c.type === "revoked") this.#revoked(c.id, c.parted === true);
    }));
    this.#schedule();
  }

  get options(): Readonly<LinkTransportOptions> {
    return this.#o;
  }

  async connect(peer: string, opts: { signal?: AbortSignal; fresh?: boolean } = {}): Promise<Link> {
    if (this.#closed) throw new ContractError("closed", "this transport is closed");
    if (opts.signal?.aborted) throw new ContractError("cancelled", "the dial was cancelled");
    if (peer === this.self) throw new ContractError("invalid", "a device has no link to itself");
    const d = this.#o.registry.get(peer);
    if (!d || d.revokedAt !== undefined) throw new ContractError("refused", `${peer} isn't a paired device`, { peer, revoked: true });
    const link = this.#link(peer);
    // A peer that told this device it was revoked is not wanted again by anything but a new pairing: `ready` below answers so.
    if (!link.revokedByPeer) link.wanted = true;
    await link.ready(opts.signal, opts.fresh);
    return link;
  }

  handle(method: string, fn: Handler): Unsubscribe {
    if (method === "peer.hello") throw new ContractError("refused", "the transport answers peer.hello itself");
    this.#handlers.set(method, fn);
    return () => {
      if (this.#handlers.get(method) === fn) this.#handlers.delete(method);
    };
  }

  onNotify(method: string, fn: (params: unknown, from: string) => void): Unsubscribe {
    let l = this.#notify.get(method);
    if (!l) {
      l = new Listeners();
      this.#notify.set(method, l);
    }
    return l.add(({ params, from }) => fn(params, from));
  }

  onStream(label: string, fn: (stream: LinkStream, meta: unknown, from: string) => void): Unsubscribe {
    this.#streamHandlers.set(label, fn);
    return () => {
      if (this.#streamHandlers.get(label) === fn) this.#streamHandlers.delete(label);
    };
  }

  links(): LinkView[] {
    return [...this.#links.values()].map((l) => l.view());
  }

  readonly #used = new Map<string, number>();
  /** @internal */
  use(peer: string, method: string, params: unknown): void { if (isUse(method, params)) this.#used.set(peer, performance.now()); }
  /** How long ago (ms) the person or an agent last used the link to `peer`: 0 while a stream of theirs is open. */
  unusedFor(peer: string): number {
    if (this.#links.get(peer)?.streaming === true) return 0;
    const at = this.#used.get(peer);
    return at === undefined ? Infinity : performance.now() - at;
  }

  /** Whether `peer` was heard from within two keepalives on a live connection (the main's exception to fencing
   *  counts only those, not a link merely not yet seen to drop; check 4). */
  recentlyHeard(peer: string): boolean {
    const l = this.#links.get(peer);
    if (!l) return false;
    for (const s of l.sessions) if (s.silentFor() <= 2 * s.liveness().keepaliveMs) return true;
    return false;
  }

  /** The epoch (and its scope) this device's hellos carry. */
  epochOf(): { epoch: number; epochScope?: string } {
    const scope = this.#o.epochScope?.();
    return { epoch: this.#o.epoch?.() ?? 0, ...(scope ? { epochScope: scope } : {}) };
  }

  watch(fn: (view: LinkView) => void): Unsubscribe {
    return this.#watchers.add(fn);
  }

  readonly #revokedByPeer = new Listeners<string>();
  /** Tells `fn` of a peer the moment it says that it removed this device: as its link closes, or at its door when this device dials it.
   *  The answer comes on a connection only that peer's own key can make. Once for each pairing. */
  onRevokedByPeer(fn: (peer: string) => void): Unsubscribe {
    return this.#revokedByPeer.add(fn);
  }

  /** @internal */
  toldRevoked(peer: string): void {
    const d = this.#o.registry.get(peer);
    this.#o.log?.(`links: ${d?.computer ?? d?.name ?? peer} removed this environment from its devices; it isn't dialled any more`);
    this.#revokedByPeer.emit(peer);
  }

  networkChanged(): void {
    if (this.#closed) return;
    this.networkChanges++;
    this.#o.wire.networkChanged();
    for (const l of this.#links.values()) if (l.wanted && !l.revoked) l.redialNow();
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#tick) this.#o.clock.clearTimeout(this.#tick);
    for (const off of this.#offs.splice(0)) off();
    for (const l of this.#links.values()) l.shutdown(CLOSE_SHUTDOWN, "the transport closed");
    await this.#o.wire.close();
  }

  /** Dials a peer now (the handshake's "dial now"), without waiting for the result. */
  dialNow(peer: string): void {
    const d = this.#o.registry.get(peer);
    if (this.#closed || !d || d.revokedAt !== undefined) return;
    const link = this.#link(peer);
    if (link.revokedByPeer) return; // told it was revoked there: nothing is dialled again
    link.wanted = true;
    link.redialNow();
  }

  // ---- internals shared with PeerLink and Session ----

  /** @internal */
  get closedFlag(): boolean {
    return this.#closed;
  }

  /** @internal */
  get opts() {
    return this.#o;
  }

  /** @internal */
  emitView(view: LinkView): void {
    this.#watchers.emit(view);
  }

  /** The links answer before the engine's parts do (`startDaemonLinks` runs first): until `ready` settles, a call to a
   *  method nothing serves yet is told this computer is still starting, a "busy" the caller can retry, instead of the
   *  "serves no" an older build gets. */
  startingUntil(ready: Promise<unknown>): void {
    this.#starting = true;
    const done = () => { this.#starting = false; };
    void ready.then(done, done);
  }

  /** @internal */
  async serve(method: string, params: unknown, from: string): Promise<unknown> {
    this.use(from, method, params);
    const fn = this.#handlers.get(method);
    if (!fn && this.#starting) {
      const me = this.#o.registry.get(this.self);
      throw new ContractError("busy", `${me?.computer ?? me?.name ?? "the other environment"} is still starting; try again in a moment`, { reason: "starting" });
    }
    if (!fn) throw new ContractError("not_found", `${this.self} serves no \`${method}\``);
    return fn(params, from);
  }

  /** @internal */
  deliverNotify(method: string, params: unknown, from: string): void {
    this.use(from, method, params);
    this.#notify.get(method)?.emit({ params, from });
  }

  /** @internal */
  streamHandler(label: string): ((stream: LinkStream, meta: unknown, from: string) => void) | undefined {
    return this.#streamHandlers.get(label);
  }

  /** @internal When this device's record of `peer` was made (a new pairing makes a new record), undefined when there is none. */
  pairingOf(peer: string): number | undefined {
    return this.#o.registry.get(peer)?.addedAt;
  }

  /** @internal A close or a door answer belongs to the link and the pairing that received it. */
  currentPair(link: PeerLink, pairing: number | undefined): boolean {
    return !this.#closed && this.#links.get(link.peer) === link && this.pairingOf(link.peer) === pairing;
  }

  /** @internal */
  link(peer: string): PeerLink {
    return this.#link(peer);
  }

  #link(peer: string): PeerLink {
    let l = this.#links.get(peer);
    // Back after a removal: a link of its own, with nothing of the one that was cut. Its record says it is back, also while whoever
    // paired it hasn't been told yet (the drive still takes it).
    const d = l?.revoked === true ? this.#o.registry.get(peer) : undefined;
    if (d !== undefined && d.revokedAt === undefined) l = undefined;
    if (!l) {
      l = new PeerLink(peer, this);
      this.#links.set(peer, l);
    }
    return l;
  }

  async #accept(conn: WireConn): Promise<void> {
    if (this.#closed) {
      conn.close(CLOSE_SHUTDOWN, "the transport closed");
      return;
    }
    const peer = await deviceIdFor(conn.peerKey);
    const d = this.#o.registry.get(peer);
    const pairing = d?.revokedAt !== undefined && this.#o.pairing?.(peer) === true;
    if (d !== undefined && d.revokedAt !== undefined && !pairing && this.#o.group?.told(peer) === true) {
      new Session(conn, new PeerLink(peer, this), this, this.#o.group).start();
      return;
    }
    if (!d || d.revokedAt !== undefined) {
      const revoked = d !== undefined && !pairing;
      conn.close(revoked ? CLOSE_REVOKED : CLOSE_UNPAIRED, revoked ? "the device was revoked" : "not a paired device");
      return;
    }
    const link = this.#link(peer);
    // A computer that dials in is worth keeping a link to; a phone or a browser dials in again by itself.
    // (Not for a link the peer told this device it was revoked on: a connection that was already on its way in when it said so must not make the link wanted again.)
    if (d.runsCore && !link.revokedByPeer) link.wanted = true;
    const s = new Session(conn, link, this);
    s.start();
  }

  /** Whether a "not paired yet" refusal from `peer` still means "try again": just after this side added it. */
  inUnpairedGrace(peer: string): boolean {
    return this.unpairedGraceLeft(peer) > 0;
  }

  /** How long that grace has left, in ms (0 when it's over). */
  unpairedGraceLeft(peer: string): number {
    const d = this.#o.registry.get(peer);
    if (d === undefined || d.revokedAt !== undefined) return 0;
    return Math.max(0, this.#o.unpairedGraceMs - (this.#o.clock.now() - d.addedAt));
  }

  #revoked(peer: string, parted = false): void {
    const l = this.#links.get(peer);
    if (!l) return;
    l.revoked = true;
    // One that left isn't told that it was removed; and a computer the group took out dials again and hears why at the door.
    const g = this.#o.group;
    if ((parted && this.#o.registry.get(peer)?.runsCore === true) || (g?.told(peer) === true && (l.view().features ?? []).includes(g.feature))) l.shutdown(CLOSE_UNPAIRED, "not a paired device");
    else l.shutdown(CLOSE_REVOKED, "the device was revoked");
  }

  /** @internal A session was adopted: the tick runs only while sessions live (its work is their keepalives and
   *  silence closes), so adoption starts it again. */
  sessionAdopted(): void { this.#schedule(); }

  #schedule(): void {
    if (this.#closed || this.#tick !== undefined) return;
    const every = Math.max(250, Math.floor(Math.min(this.#o.keepaliveMs, this.#o.directKeepaliveMs) / 2));
    const due = this.#o.clock.monotonic() + every;
    this.#tick = this.#o.clock.setTimeout(() => {
      this.#tick = undefined;
      // How late this check itself ran: after a stall of THIS engine's loop the peer's bytes may sit unread.
      const late = Math.max(0, this.#o.clock.monotonic() - due);
      for (const l of this.#links.values()) l.tick(late);
      // Nothing connected: the tick has no session to keep alive or close for silence, so it stops here and the
      // next adoption starts it again. An idle engine with its links down pays no tick a second for that.
      if ([...this.#links.values()].some((l) => l.sessions.size > 0)) this.#schedule();
    }, every);
  }
}

/** A peer's link: the same object across drops and re-dials. */
/** The features this daemon names in its hello: the caller's, and the tree protocol it speaks. */
function helloFeatures(own: readonly string[], tree?: { major: number; minor: number }): string[] {
  const named = tree === undefined ? treeFeature() : tree.major === 1 && tree.minor === 0 ? undefined : treeFeature(tree);
  return [...new Set([...own, ...(named === undefined ? [] : [named])])];
}

/** A hello's `features`, kept only as short strings (at most 64). */
function featuresOf(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((f): f is string => typeof f === "string" && f.length <= 64).slice(0, 64) : [];
}

/** A fresh start mark: 16 random bytes, base64url (22 characters). Not a secret and no part of who is let in: it
 *  only says "the engine that sent this hello is the one that sent the last". */
function newStartMark(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
}

/** The longest start mark a hello may carry (a base64url text). */
const START_MARK_MAX = 64;

/** A hello's `startMark`, kept only as a short base64url string; anything else reads as no mark (an older build sends none). */
function startMarkOf(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 && v.length <= START_MARK_MAX && /^[A-Za-z0-9_-]+$/.test(v) ? v : undefined;
}

class PeerLink implements Link {
  readonly peer: string;
  readonly #t: MossLinkTransport;
  readonly sessions = new Set<Session>();
  #best: Session | undefined;
  #dialing: Promise<Session> | undefined;
  #lastDialFailedAt = Number.NEGATIVE_INFINITY;
  #redialTimer: TimerHandle | undefined;
  #attempt = 0;
  /** The path last written to the log while the link was up (undefined while down), when it last went down, and whether it was ever up. */
  #loggedPath: string | undefined;
  #downAt: number | undefined;
  #everUp = false;
  /** When the fast redial window began (the link went down, or this computer woke or changed network), and when the next full dial is due (monotonic ms). */
  #windowStart: number | undefined;
  #fullDueAt: number | undefined;
  #since: number | undefined;
  #lastView = "";
  /** The start mark of the last session adopted that carried one: what the peer's engine said of its start. */
  #peerMark: string | undefined;
  /** Dials to this peer failing since (monotonic ms), and the kind of the last failure said (`dialFailureKind`):
   *  one line when the first fails, one for each new kind of reason, one when the link is back. Never one per attempt. */
  #failingSince: number | undefined;
  /** The kinds of failure already said in this outage (at most `SAID_KINDS`): each is said once, so two reasons that
   *  alternate (a timeout, then no path) don't print a line per attempt. */
  readonly #saidKinds = new Set<string>();
  #failures = 0;
  wanted = false;
  revoked = false;
  /** The pairing the peer's "revoked" was about: the `addedAt` of its record here when it said so. */
  #revokedMark: number | undefined;
  /** The peer told this device it was revoked there: nothing is dialled again, and calls answer so. It holds for THAT pairing only: a record of the peer made later (this device was paired with it again, by the
   *  local registry's own add, which needs the pairing's proof) is a new pairing, and the old "revoked" says nothing about it. Nothing the peer sends can change this: only the local registry's record does. */
  get revokedByPeer(): boolean {
    if (this.#revokedMark === undefined) return false;
    if ((this.#t.pairingOf(this.peer) ?? -1) !== this.#revokedMark) { this.#revokedMark = undefined; return false; }
    return true;
  }
  /** The highest connection sequence number seen or proposed with this peer. */
  lastSeq = 0;

  constructor(peer: string, t: MossLinkTransport) {
    this.peer = peer;
    this.#t = t;
  }

  view(): LinkView {
    const best = this.#best;
    if (!best) return { peer: this.peer, up: false, ...(this.#since === undefined ? {} : { since: this.#since }) };
    const p = best.conn.path();
    const relay = p.kind === "relay" && p.relay !== undefined ? (this.#t.opts.relayLabel?.(p.relay) ?? p.relay) : undefined;
    return {
      peer: this.peer, up: true, path: viewPath(p) as LinkPath,
      ...(relay === undefined ? {} : { relay }),
      ...(p.rttMs === undefined ? {} : { rttMs: p.rttMs }),
      ...(this.#since === undefined ? {} : { since: this.#since }),
      features: [...best.peerFeatures],
    };
  }

  /** Whether a request can go out now. */
  get up(): boolean {
    return this.#best !== undefined;
  }

  get computer(): boolean {
    const d = this.#t.opts.registry.get(this.peer);
    return d !== undefined && d.runsCore && d.kind !== "phone" && d.kind !== "browser";
  }

  /** A ready session, dialling one if needed; `offline` when none comes. */
  async ready(signal?: AbortSignal, fresh = false): Promise<Session> {
    if (this.revoked) throw new ContractError("refused", `${this.peer} was revoked`, { peer: this.peer, revoked: true });
    if (this.revokedByPeer) throw new ContractError("refused", `${this.peer} revoked this device`, { peer: this.peer, revoked: true });
    if (this.#best) return this.#best;
    if (!fresh && !this.#dialing && this.#t.opts.clock.monotonic() - this.#lastDialFailedAt < this.#t.opts.failFastMs) {
      // The caller hears at once; a link that is wanted (again) still has its next dial planned.
      this.#scheduleRedial();
      throw offline(this.peer);
    }
    const dial = this.#dialing ?? this.#dial();
    // Whichever comes first: this side's dial, or the peer's own dial in (a peer that restarted dials its computers).
    const clock = this.#t.opts.clock;
    return new Promise<Session>((resolve, reject) => {
      let settled = false;
      let waitTimer: TimerHandle | undefined;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        this.#bestWaiters.delete(onBest);
        signal?.removeEventListener("abort", onAbort);
        if (waitTimer) clock.clearTimeout(waitTimer);
        fn();
      };
      const onBest = (s: Session) => done(() => resolve(s));
      const onAbort = () => done(() => reject(new ContractError("cancelled", "the dial was cancelled")));
      this.#bestWaiters.add(onBest);
      signal?.addEventListener("abort", onAbort, { once: true });
      dial.then((s) => done(() => resolve(s)), (e: unknown) => {
        if (this.#best) return done(() => resolve(this.#best!));
        // Just paired, or the peer just restarted: its sidecar may not know this device yet. The redial, or the peer's
        // own dial in, gets through in a moment, so the caller waits for it, up to one dial's timeout.
        if (isContractError(e) && e.detail?.unpaired === true && this.#t.inUnpairedGrace(this.peer)) {
          if (!settled && !waitTimer) waitTimer = clock.setTimeout(() => done(() => reject(e)), Math.min(this.#t.opts.dialTimeoutMs, this.#t.unpairedGraceLeft(this.peer)));
          return;
        }
        done(() => reject(e));
      });
    });
  }

  readonly #bestWaiters = new Set<(s: Session) => void>();

  request<R = unknown>(method: string, params: unknown, opts: LinkRequestOptions = {}): Promise<R> {
    if (opts.signal?.aborted) return Promise.reject(new ContractError("cancelled", "the request was cancelled"));
    this.#t.use(this.peer, method, params);
    let payload: Uint8Array;
    // Measured only (the mount trace seam), for a live folder's write, read and stat: the params' encoding, the wait for a
    // connection, the call whole (a read's answer, its megabyte, comes back inside the call).
    const tag = mountTraceOn ? TRACED_OUT.get(method) : undefined;
    const t0 = tag !== undefined ? performance.now() : undefined;
    try {
      payload = encode(params);
    } catch (err) {
      return Promise.reject(err);
    }
    const t1 = t0 === undefined ? 0 : performance.now();
    // Resolve the public request with the session's promise as soon as the connection is ready.
    // No intermediate rejected copy is created for the dropped-request diagnostic.
    const asked = new WatchedRequest<R>((resolve, reject) => {
      void this.ready(opts.signal).then((selected) => {
        // A hello can win between ready() and this continuation. No request id or wire write yet:
        // take the current connection once, including its feature checks. Never resend a written command.
        const command = method === "tool.run" && this.computer;
        if (command && opts.signal?.aborted) throw new ContractError("cancelled", "the request was cancelled");
        const s = command ? this.#best : selected;
        if (!s) throw toolUnsent(this.peer);
        // A peer on an older protocol would drop what it doesn't know (a `noFollow` read, and follow links): refused here,
        // judged by what the peer's hello named on the connection the call would take, never trusted to the peer.
        if (!peerTakesTreeCall(method, params, s.peerFeatures)) {
          const has = treeProtocolOf(s.peerFeatures);
          throw new ContractError("unsupported", `${this.peer} speaks tree protocol ${has.major}.${has.minor}, which can't take ${method} as asked`, { peer: this.peer, method });
        }
        if (t0 === undefined) return resolve(s.request<R>(method, payload, opts));
        const t2 = performance.now();
        resolve(s.request<R>(method, payload, opts).then((r) => {
          mountTrace(`split ${tag}: encode ${(t1 - t0).toFixed(3)}, ready ${(t2 - t1).toFixed(3)}, request ${(performance.now() - t2).toFixed(3)}, bytes ${payload.byteLength}`);
          return r;
        }));
      }).catch(reject);
    });
    return droppedRequestSaid(asked, method, this.#t.opts.log);
  }

  notify(method: string, params: unknown, opts: { priority?: LinkPriority } = {}): void {
    const s = this.#best;
    if (!s) return; // a notification to an unreachable peer is dropped
    this.#t.use(this.peer, method, params);
    s.notify(method, params, opts.priority ?? "control");
  }

  /** A stream is open: a screen or a tab watched, a file on its way. */
  get streaming(): boolean { return this.#best?.streaming === true; }

  openStream(label: string, priority: LinkPriority, meta?: unknown): LinkStream {
    const s = this.#best;
    if (!s) throw offline(this.peer);
    return s.openStream(label, priority, meta);
  }

  // ---- connection management ----

  /** A session finished its hello: rank it, and retire whichever lost. */
  adopt(s: Session): void {
    if (this.revoked || this.#t.closedFlag) {
      s.close(this.revoked ? CLOSE_REVOKED : CLOSE_SHUTDOWN, "no link");
      return;
    }
    this.sessions.add(s);
    this.#t.sessionAdopted();
    this.lastSeq = Math.max(this.lastSeq, s.seq);
    const previous = this.#best;
    const wasUp = previous !== undefined;
    // The peer's engine started again while this side still held the link as up (it was gone and back before the silence
    // limit): its hello carries another start mark than the last one seen. Only the views are told: who is let in
    // is decided by the hello's checks and which connection is best by `rank`, never by a mark. A hello with no mark (a
    // build that predates it) is no change, whichever side lacks it.
    const restarted = wasUp && s.peerMark !== undefined && this.#peerMark !== undefined && s.peerMark !== this.#peerMark;
    if (s.peerMark !== undefined) this.#peerMark = s.peerMark;
    const best = [...this.sessions].filter((x) => x.isReady && !x.retiring).sort(rank)[0];
    for (const x of this.sessions) if (x !== best && x.isReady && !x.retiring) x.retire();
    if (restarted) this.#restarted();
    this.#best = best;
    this.#attempt = 0;
    this.#fullDueAt = undefined;
    if (best && this.#failingSince !== undefined) {
      const s = ((this.#t.opts.clock.monotonic() - this.#failingSince) / 1000).toFixed(1);
      this.#t.opts.log?.(`links: ${this.peer}: online again (${best.dialler === this.#t.self ? "this side's dial" : "the peer dialled in"}) after ${this.#failures} failed dial${this.#failures === 1 ? "" : "s"} over ${s} s`);
      this.#failingSince = undefined;
      this.#saidKinds.clear();
      this.#failures = 0;
    }
    if (this.#redialTimer) {
      this.#t.opts.clock.clearTimeout(this.#redialTimer);
      this.#redialTimer = undefined;
    }
    if (!wasUp || restarted) this.#since = this.#t.opts.clock.now();
    this.#changed();
    if (best) for (const w of [...this.#bestWaiters]) w(best);
    if (previous && best && best !== previous && !restarted) this.#t.opts.group?.replaced?.(this.peer);
  }

  /** Whether the peer is known to use a connection that outranks `old`: it has sent something on it that only a side with its hello done sends. */
  peerMovedOn(old: Session): boolean {
    for (const s of this.sessions) if (s !== old && s.isReady && s.peerReady && rank(s, old) < 0) return true;
    return false;
  }

  /** The peer began to use a connection: the ones it took over from may close now. */
  peerTook(): void {
    for (const s of this.sessions) s.closeWhenIdle();
  }

  /** A session ended. */
  dropped(s: Session): void {
    this.sessions.delete(s);
    if (this.#best === s) {
      const next = [...this.sessions].filter((x) => x.isReady && !x.retiring).sort(rank)[0];
      this.#best = next;
      if (!next) { this.#since = this.#t.opts.clock.now(); this.#windowStart = this.#t.opts.clock.monotonic(); }
      this.#changed();
      if (!next && this.wanted && !this.revoked && !this.#t.closedFlag) this.#scheduleRedial();
    }
  }

  pathChanged(s: Session): void {
    if (s === this.#best) this.#changed();
  }

  #changed(): void {
    const v = this.view();
    const key = JSON.stringify({ up: v.up, path: v.path, relay: v.relay, rttMs: v.rttMs });
    if (key === this.#lastView) return;
    this.#lastView = key;
    this.#logPath(v.up);
    this.#t.emitView(v);
  }

  /** One line in the log each time the link comes up or changes the path it takes (never per ping or round trip): who, how, and whether it is the
   *  first time or back after how long. Names a computer and a path kind only. */
  #logPath(up: boolean): void {
    const now = this.#t.opts.clock.monotonic();
    if (!up) {
      if (this.#loggedPath !== undefined) this.#downAt = now;
      this.#loggedPath = undefined;
      return;
    }
    const p = this.#best?.conn.path();
    if (p === undefined) return;
    const label = pathLabel(p);
    if (label === this.#loggedPath) return;
    const changed = this.#loggedPath !== undefined;
    this.#loggedPath = label;
    const d = this.#t.opts.registry.get(this.peer);
    const name = d?.computer ?? d?.name ?? "a paired device";
    const how = changed ? "path changed" : !this.#everUp ? "first up" : `back after ${this.#downAt === undefined ? "?" : Math.round((now - this.#downAt) / 1000)} s`;
    this.#everUp = true;
    this.#t.opts.log?.(`links: link up with ${name} via ${label} (${how})`);
  }

  /** The peer's engine started again under a link held as up: the link reads down now (the view a drop gives, with the
   *  link's `since` at this moment), and `adopt` goes on to the connection that came in, which reads up as for any link
   *  that came up. A listener that lets go of what belonged to the peer's last process on a down, and asks again on an
   *  up, sees both, in that order. */
  #restarted(): void {
    this.#t.opts.log?.(`links: ${this.peer}: its engine started again while the link was held as up; the link is reported down, then up`);
    this.#best = undefined;
    this.#since = this.#t.opts.clock.now();
    this.#changed();
  }

  redialNow(): void {
    // A reset event dials at once and starts the ladder and the fast window again: this computer woke or changed
    // network, or a person's action dialled now (`dialNow`). A device that has been unreachable long enough to be
    // at the ladder's ceiling wait is therefore retried within seconds of any of those, not after the ceiling.
    this.#windowStart = this.#t.opts.clock.monotonic();
    // A disconnect before the reset says nothing about reachability on this network.
    if (!this.#best && this.#since !== undefined) this.#since = this.#t.opts.clock.now();
    this.#attempt = 0;
    this.#fullDueAt = undefined;
    if (this.#redialTimer) {
      this.#t.opts.clock.clearTimeout(this.#redialTimer);
      this.#redialTimer = undefined;
    }
    // A connection that has heard nothing for a while is likely stale after a network change: close it first, since
    // iroh dials a peer slowly while a stale connection to it is still open (S1, network changes, point 5).
    // Two keep-alive intervals: the peer's ping is due every interval, and the tick that sends it runs every half.
    for (const s of this.sessions) if (s.silentFor() > 2 * s.liveness().keepaliveMs) s.close(CLOSE_SUPERSEDED, "stale after a network change");
    // A fresh dial, even with one in flight: that one may be headed for an address the peer has left.
    void this.#dial(true).catch(() => undefined);
  }

  #scheduleRedial(): void {
    if (this.#redialTimer || this.#dialing || !this.wanted) return;
    const o = this.#t.opts;
    const now = o.clock.monotonic();
    // A computer that was never up this run (it was off when this one started) has its window begin at the first failed dial.
    this.#windowStart ??= now;
    const ladder = o.redialBackoffMs;
    // The full dial's due time is kept, so the knocks in between never move it.
    this.#fullDueAt ??= now + (ladder[Math.min(this.#attempt, ladder.length - 1)] ?? 30_000);
    const ms = nextRedialWaitMs(this.#fullDueAt - now, {
      knocking: o.directory.knownTarget !== undefined,
      sinceWindowMs: now - this.#windowStart,
      ...(o.fastRedialWindowMs === undefined ? {} : { windowMs: o.fastRedialWindowMs }),
      ...(o.fastRedialStepMs === undefined ? {} : { stepMs: o.fastRedialStepMs }),
    });
    // What this wait is for is known now. Asked of the clock again when the timer fires, a wait for the full dial that ends a fraction of a
    // millisecond early (timers count whole ones) would read as "not yet" and knock once more, outside the window too.
    const forFull = ms >= this.#fullDueAt - now;
    this.#redialTimer = o.clock.setTimeout(() => {
      this.#redialTimer = undefined;
      if (this.#best || this.revoked || this.#t.closedFlag) return;
      if (!forFull && o.clock.monotonic() < (this.#fullDueAt ?? 0)) {
        // Not time for the full dial: a knock on the kept addresses, which never advances the attempt.
        this.#knock().catch(() => undefined).finally(() => { if (!this.#best) this.#scheduleRedial(); });
        return;
      }
      this.#fullDueAt = undefined;
      this.#attempt++;
      this.#dial().catch(() => {
        if (!this.#best) this.#scheduleRedial();
      });
    }, ms);
  }

  /** The peer said this device is revoked there (its door, or its close): stop wanting the link. */
  peerRevoked(pairing = this.#t.pairingOf(this.peer)): void {
    if (!this.#t.currentPair(this, pairing)) return;
    const known = this.revokedByPeer;
    this.#revokedMark = pairing ?? -1;
    this.wanted = false;
    if (this.#redialTimer) {
      this.#t.opts.clock.clearTimeout(this.#redialTimer);
      this.#redialTimer = undefined;
    }
    if (!known) this.#t.toldRevoked(this.peer);
  }

  /** One dial at a time, unless `fresh`: then another joins the one in flight, and the first to answer wins. */
  #dial(fresh = false): Promise<Session> {
    if (this.#dialing && !fresh) return this.#dialing;
    const pairing = this.#t.pairingOf(this.peer);
    const attempt = this.#runDial();
    const prev = this.#dialing;
    const either: Promise<Session> = prev ? Promise.any([prev, attempt]).catch((e: unknown) => {
      throw e instanceof AggregateError ? (e.errors.at(-1) as Error) : e;
    }) : attempt;
    const p: Promise<Session> = either.then(
      (s) => {
        if (this.#dialing === p) this.#dialing = undefined;
        // The connection can end in the moment its dial succeeds: `dropped` then saw a dial still under way and planned none.
        if (this.wanted && !this.revoked && !this.#t.closedFlag && !this.#best) this.#scheduleRedial();
        return s;
      },
      (err: unknown) => {
        if (this.#dialing === p) this.#dialing = undefined;
        const unpaired = isContractError(err) && err.detail?.unpaired === true && this.#t.inUnpairedGrace(this.peer);
        const revoked = isContractError(err) && err.detail?.revoked === true;
        if (revoked) this.peerRevoked(pairing);
        // Past the grace, a peer that still doesn't know this device has unpaired it: stop dialling it.
        if (isContractError(err) && err.detail?.unpaired === true && !unpaired) this.wanted = false;
        if (!unpaired) this.#lastDialFailedAt = this.#t.opts.clock.monotonic();
        if (!this.#best) this.#dialFailed(err);
        // A link someone wants keeps trying, unless the peer revoked this device.
        if (this.wanted && !revoked && !this.revoked && !this.#t.closedFlag && !this.#best) this.#scheduleRedial();
        throw isContractError(err) ? err : offline(this.peer);
      },
    );
    this.#dialing = p;
    return p;
  }

  /** Says a failed dial: its reason the first time, and again only for a kind of reason not said yet in this outage. */
  #dialFailed(err: unknown): void {
    // At startup a peer may never have been up. Date that outage from the first failed dial.
    this.#since ??= this.#t.opts.clock.now();
    this.#failures++;
    const kind = dialFailureKind(err);
    const why = dialErrorText(err);
    if (this.#failingSince === undefined) {
      this.#failingSince = this.#t.opts.clock.monotonic();
      this.#saidKinds.add(kind);
      this.#t.opts.log?.(`links: ${this.peer}: a dial failed (${why}); dialling again with backoff, said again only for a new reason or when the link is back`);
      return;
    }
    if (this.#saidKinds.has(kind) || this.#saidKinds.size >= SAID_KINDS) return;
    this.#saidKinds.add(kind);
    const s = ((this.#t.opts.clock.monotonic() - this.#failingSince) / 1000).toFixed(1);
    this.#t.opts.log?.(`links: ${this.peer}: dials now fail differently (${why}), ${this.#failures} failed over ${s} s`);
  }

  async #runDial(): Promise<Session> {
    const o = this.#t.opts;
    const target = await o.directory.target(this.peer);
    if (!target) throw new ContractError("offline", `no address is known for ${this.peer}`, { peer: this.peer });
    const steps = await o.planner.plan(this.peer, target);
    const deadline = o.clock.monotonic() + o.dialTimeoutMs;
    for (;;) {
      const conn = await runPlan(o.wire, target, steps, o.clock, Math.max(1, deadline - o.clock.monotonic()));
      try {
        return await this.#session(conn);
      } catch (e) {
        // This side's own link process went between the connection and its hello: as for a dial it took with it (`SidecarWire.dial`), the next
        // process is asked, in the time that is left. Told as a failed dial, it had every request refused for `failFastMs`.
        if (conn.processWent !== true || this.revoked || this.#t.closedFlag || o.clock.monotonic() >= deadline) throw e;
      }
    }
  }

  /** One knock on the addresses kept for this peer, direct only (no relay step, no directory call). A knock that is answered goes the normal way: its
   *  hello, then `adopt`. A failed one says nothing and costs nothing: the full dial's own failures are what the log tells. */
  async #knock(): Promise<Session> {
    const o = this.#t.opts;
    const target = o.directory.knownTarget?.(this.peer);
    if (!target) throw offline(this.peer);
    return this.#session(await runPlan(o.wire, target, [{ atMs: 0, directOnly: true }], o.clock, o.dialTimeoutMs));
  }

  async #session(conn: WireConn): Promise<Session> {
    if ((await deviceIdFor(conn.peerKey)) !== this.peer) {
      conn.close(CLOSE_PROTOCOL, "the wrong device answered");
      throw offline(this.peer);
    }
    const s = new Session(conn, this, this.#t);
    s.start();
    await s.readyPromise;
    return s;
  }

  /** Called on the transport's timer: keep-alives and idle checks. */
  tick(lateMs = 0): void {
    for (const s of this.sessions) s.tick(lateMs);
  }

  shutdown(code: number, reason: string): void {
    if (this.#redialTimer) {
      this.#t.opts.clock.clearTimeout(this.#redialTimer);
      this.#redialTimer = undefined;
    }
    for (const s of [...this.sessions]) s.close(code, reason);
    for (const s of [...pendingSessions(this)]) s.close(code, reason);
  }

  /** @internal Sessions still in their hello, so a shutdown closes them too. */
  readonly starting = new Set<Session>();
}

function pendingSessions(l: PeerLink): Set<Session> {
  return l.starting;
}

/** Best first: the highest agreed sequence, then the one the smaller device id dialled. */
function rank(a: Session, b: Session): number {
  if (a.seq !== b.seq) return b.seq - a.seq;
  return a.dialler < b.dialler ? -1 : a.dialler > b.dialler ? 1 : 0;
}

/** Runs a dial plan: each step starts at its time unless one has already connected; the first connection wins and
 *  any later one is closed. Fails `offline` when every step has failed. */
export async function runPlan(wire: WireEndpoint, target: DialTarget, steps: readonly DialStep[], clock: Clock, timeoutMs: number): Promise<WireConn> {
  if (steps.length === 0) throw new WireOffline("no dial planned");
  return new Promise<WireConn>((resolve, reject) => {
    let won: WireConn | undefined;
    let failed = 0;
    /** The wire's own words for the last step that failed (the link process's `dialFailed`), so the failure says why. */
    let why: string | undefined;
    const timers: TimerHandle[] = [];
    const ctl = new AbortController();
    const deadline = clock.setTimeout(() => {
      if (!won) {
        ctl.abort();
        reject(new ContractError("offline", `no path answered in time${why === undefined ? "" : ` (${why})`}`));
      }
    }, timeoutMs);
    const start = (step: DialStep) => {
      if (won || ctl.signal.aborted) return;
      wire.dial(target, { alpn: ALPN_LINK, directOnly: step.directOnly, signal: ctl.signal, timeoutMs }).then(
        (conn) => {
          if (won || ctl.signal.aborted) {
            conn.close(CLOSE_SUPERSEDED, "another dial won");
            return;
          }
          won = conn;
          for (const t of timers) clock.clearTimeout(t);
          clock.clearTimeout(deadline);
          resolve(conn);
        },
        (e: unknown) => {
          failed++;
          why = dialErrorText(e);
          if (failed === steps.length && !won) {
            clock.clearTimeout(deadline);
            reject(new ContractError("offline", `no path reached the peer (${why})`));
          }
        },
      );
    };
    for (const step of steps) {
      if (step.atMs <= 0) start(step);
      else timers.push(clock.setTimeout(() => start(step), step.atMs));
    }
  });
}

/** A dial error's text, one line, bounded (it goes into a log line and an error message). */
function dialErrorText(e: unknown): string {
  const text = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").trim();
  return (text.length > 0 ? text : "no reason given").slice(0, 200);
}

/** A failure's reason as the dial log compares it: the same kind of failure reads alike whatever numbers it carries
 *  (addresses, ports, timings), so a line is said when the kind changes, never once per attempt. */
export function dialFailureKind(e: unknown): string {
  return dialErrorText(e).toLowerCase().replace(/\[[0-9a-f:.]*\]|[0-9a-f]{16,}|\d+(\.\d+)*/g, "#");
}

type Pending = { method: string; resolve: (v: unknown) => void; reject: (e: Error) => void; timer?: TimerHandle };

/** One wire connection's link protocol: the hello, the lanes, requests, notifications and streams. */
class Session {
  readonly conn: WireConn;
  readonly #link: PeerLink;
  readonly #t: MossLinkTransport;
  readonly #lanes = new Map<number, WireStream>();
  readonly #pending = new Map<number, Pending>();
  readonly #streams = new Set<SessionStream>();
  #nextId = 1;
  #nextStream = 0;
  #ready = false;
  #ended = false;
  #resolveReady!: (s: Session) => void;
  #rejectReady!: (e: Error) => void;
  readonly readyPromise: Promise<Session>;
  #lastIn: number;
  /** Set when `tick` closes the link as silent: what was in flight then fails as `lostInFlight`, not as plain offline. */
  #lostInFlight = false;
  /** When `tick` last said it ran late (`LATE_SAID_EVERY_MS`). */
  #lateSaidAt: number | undefined;
  #lastOut: number;
  #helloTimer: TimerHandle | undefined;
  retiring = false;
  seq = 0;
  /** What the peer's `peer.hello` named on this connection: its tree protocol among them. */
  peerFeatures: readonly string[] = [];
  /** The start mark the peer's hello carried on this connection, when it carried a well-formed one. */
  peerMark: string | undefined;
  /** The device that dialled this connection. */
  dialler: string;

  /** Set for a removed computer's connection: its hello is answered with why, and nothing else is ever served on it. */
  readonly #door: NonNullable<LinkTransportOptions["group"]> | undefined;
  readonly #pairing: number | undefined;

  constructor(conn: WireConn, link: PeerLink, t: MossLinkTransport, door?: NonNullable<LinkTransportOptions["group"]>) {
    this.#door = door;
    this.#pairing = t.pairingOf(link.peer);
    this.conn = conn;
    this.#link = link;
    this.#t = t;
    this.dialler = conn.outbound ? t.self : link.peer;
    this.#lastIn = t.opts.clock.monotonic();
    this.#lastOut = this.#lastIn;
    this.readyPromise = new Promise((resolve, reject) => {
      this.#resolveReady = resolve;
      this.#rejectReady = reject;
    });
    this.readyPromise.catch(() => undefined);
  }

  get isReady(): boolean {
    return this.#ready && !this.#ended;
  }

  start(): void {
    const t = this.#t;
    this.#link.starting.add(this);
    this.conn.onStream((ws) => this.#incomingStream(ws));
    this.conn.onPath(() => {
      this.#link.pathChanged(this);
      this.#reachedAt();
    });
    void this.conn.closed.then((c) => {
      // The peer closed it as revoked: it revoked this device, so the link stops being wanted.
      if (c.code === CLOSE_REVOKED && !c.local) this.#link.peerRevoked(this.#pairing);
      // Calls end with it: the log says how it closed. Method names, never params.
      const waiting = [...this.#pending].filter(([id]) => id !== 0).map(([, p]) => p.method);
      if (!this.#ended && waiting.length > 0) {
        this.#t.opts.log?.(`links: ${this.#link.peer}: a connection closed with ${waiting.length} call${waiting.length === 1 ? "" : "s"} waiting (${[...new Set(waiting)].slice(0, 3).join(", ")}): code ${c.code}, ${c.local ? "closed here" : "closed by the peer or the network"}${this.retiring ? ", a newer connection had taken over" : ""} (${dialErrorText(new Error(c.reason))})`);
      }
      this.#end(
        c.code === CLOSE_REVOKED ? new ContractError("refused", `${this.#link.peer} was revoked`, { peer: this.#link.peer, revoked: true })
          // Just after a pairing the peer may not have added this device yet: a refusal to retry, not a dead path.
          : c.code === CLOSE_UNPAIRED && !c.local ? new ContractError("refused", `${this.#link.peer} doesn't know this device yet`, { peer: this.#link.peer, unpaired: true })
            : offline(this.#link.peer),
      );
    });
    this.#helloTimer = t.opts.clock.setTimeout(() => {
      if (!this.#ready) this.close(CLOSE_PROTOCOL, "no hello in time");
    }, t.opts.helloTimeoutMs);
    if (this.conn.outbound) {
      const proposed = this.#link.lastSeq + 1;
      this.#link.lastSeq = proposed;
      const hello = { protocolVersion: PEER_PROTOCOL_VERSION_RANGE.current, device: t.self, ...t.epochOf(), features: helloFeatures(t.opts.features, t.opts.treeProtocol), ...(t.startMark === undefined ? {} : { startMark: t.startMark }), connSeq: proposed, ...this.#shows() };
      const p = this.#send("control", ["q", 0, "peer.hello", hello]);
      this.#pending.set(0, {
        method: "peer.hello",
        resolve: (v) => {
          this.#pending.delete(0);
          this.#helloAnswered(v);
        },
        reject: (e) => {
          this.#pending.delete(0);
          void this.#turnedAway(e);
        },
      });
      p.catch((e: unknown) => this.#fail(e instanceof Error ? e : new Error(String(e))));
    }
  }

  #shows(): { group?: unknown } {
    const shows = this.#t.opts.group?.shows(this.#link.peer);
    return shows === undefined ? {} : { group: shows };
  }

  /** The peer's door refused the hello. When it said why (this device is out of the person's devices, as far as it knows),
   *  that is read first: only what checks out here means this device was removed. */
  async #turnedAway(e: Error): Promise<void> {
    const g = this.#t.opts.group;
    const said = isContractError(e) ? e.detail?.group : undefined;
    if (g !== undefined && said !== undefined && said !== null && this.#t.currentPair(this.#link, this.#pairing)) {
      const out = await g.turnedAway(this.#link.peer, said).catch(() => false);
      if (out) this.#link.peerRevoked(this.#pairing);
      else this.#link.wanted = this.#link.wanted && this.#t.opts.group?.shows(this.#link.peer) !== undefined;
    }
    this.#fail(e);
  }

  /** The whole of what a removed computer gets here: its hello answered with the statements that say it is out. */
  #answerAtDoor(id: number, lane: number, h: { features?: unknown; group?: unknown } | undefined): void {
    const door = this.#door!;
    const peer = this.#link.peer;
    const why = this.#t.opts.registry.get(peer);
    if (!featuresOf(h?.features).includes(door.feature)) {
      this.close(CLOSE_REVOKED, "the device was revoked");
      return;
    }
    void door.atDoor(peer, h?.group).then(
      (group) => this.#reply(lane, id, false, { code: "refused", message: `${why?.name ?? peer} isn't one of the devices here`, detail: { group } }),
    ).catch(() => undefined).then(() => {
      // Time for the answer to arrive: the far side closes as soon as it has read it.
      this.#t.opts.clock.setTimeout(() => this.close(CLOSE_UNPAIRED, "not a paired device"), DOOR_LINGER_MS);
    });
  }

  #helloAnswered(v: unknown): void {
    const r = v as { protocolVersion?: unknown; device?: unknown; connSeq?: unknown; epoch?: unknown; epochScope?: unknown; features?: unknown; startMark?: unknown };
    if (r?.device !== this.#link.peer || !seqOk(r.connSeq, this.#link.lastSeq) || !PEER_PROTOCOL_VERSION_RANGE.accepts(r.protocolVersion)) {
      this.close(CLOSE_PROTOCOL, "a bad hello answer");
      return;
    }
    this.seq = r.connSeq;
    this.peerFeatures = featuresOf(r.features);
    this.peerMark = startMarkOf(r.startMark);
    this.#peerEpoch(r.epoch, r.epochScope);
    this.#becomeReady();
  }

  #answerHello(id: number, lane: number, v: unknown): void {
    const h = v as { protocolVersion?: unknown; device?: unknown; connSeq?: unknown; features?: unknown; epoch?: unknown; epochScope?: unknown; startMark?: unknown };
    if (this.conn.outbound || this.#ready) {
      this.close(CLOSE_PROTOCOL, "an unexpected hello");
      return;
    }
    if (this.#door !== undefined) {
      this.#answerAtDoor(id, lane, v as { features?: unknown; group?: unknown } | undefined);
      return;
    }
    if (h?.device !== this.#link.peer || !seqOk(h.connSeq, this.#link.lastSeq)) {
      this.close(CLOSE_PROTOCOL, "a bad hello");
      return;
    }
    if (!PEER_PROTOCOL_VERSION_RANGE.accepts(h.protocolVersion)) {
      void this.#reply(lane, id, false, { code: "refused", message: `protocol version ${String(h.protocolVersion)} isn't supported` }).catch(() => undefined).then(() => this.close(CLOSE_PROTOCOL, "unsupported protocol version"));
      return;
    }
    this.peerFeatures = featuresOf(h.features);
    this.peerMark = startMarkOf(h.startMark);
    const agreed = Math.max(h.connSeq, this.#link.lastSeq + 1);
    this.#link.lastSeq = agreed;
    this.seq = agreed;
    this.#peerEpoch(h.epoch, h.epochScope);
    const t = this.#t;
    const answer = { protocolVersion: PEER_PROTOCOL_VERSION_RANGE.agree(h.protocolVersion as number), device: t.self, ...t.epochOf(), features: helloFeatures(t.opts.features, t.opts.treeProtocol), ...(t.startMark === undefined ? {} : { startMark: t.startMark }), connSeq: agreed };
    void this.#reply(lane, id, true, answer).then(() => this.#becomeReady(), (e: unknown) => this.#fail(e instanceof Error ? e : new Error(String(e))));
  }

  #peerEpoch(epoch: unknown, scope: unknown): void {
    if (typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch <= 0) return;
    if (typeof scope === "string" && scope.length > 0 && scope.length <= 128) this.#t.opts.onPeerEpoch?.(this.#link.peer, epoch, scope);
    else this.#t.opts.onPeerEpoch?.(this.#link.peer, epoch);
  }

  #becomeReady(): void {
    if (this.#ended || this.#ready) return;
    this.#ready = true;
    if (this.#helloTimer) this.#t.opts.clock.clearTimeout(this.#helloTimer);
    this.#link.starting.delete(this);
    this.#link.adopt(this);
    // Another connection is open: the peer hears at once that this side uses the new one, so the old one can close (`peerMovedOn`).
    // A peer whose build sends no such ping is heard at its next keepalive, or the old one goes at the grace.
    if (this.#link.sessions.size > 1) void this.#send("control", ["p"]).catch(() => undefined);
    this.#reachedAt();
    this.#resolveReady(this);
  }

  /** Tells where the peer is reached on this connection, once its hello is done (never for a connection that failed). */
  #reachedAt(): void {
    if (!this.#ready || this.#ended) return;
    const note = this.#t.opts.onPeerPath;
    if (!note) return;
    try {
      note(this.#link.peer, this.conn.path());
    } catch {
      // Keeping an address never costs the link.
    }
  }

  #fail(e: Error): void {
    this.close(CLOSE_PROTOCOL, e.message);
  }

  /** The probe interval and idle timeout this link keeps now: the short pair for a direct link between two computers (a
   *  peer that runs moss-core and isn't a phone or a browser, on a path that isn't a relay's), the legacy pair for every
   *  other. Read at each check, since a path can change from a relay's to a direct one while the link stays. */
  liveness(): { keepaliveMs: number; idleTimeoutMs: number; direct: boolean } {
    const o = this.#t.opts;
    const computer = this.#link.computer;
    let path: string | undefined;
    try { path = this.conn.path().kind; } catch { path = undefined; }
    if (computer && path !== undefined && path !== "relay") return { keepaliveMs: o.directKeepaliveMs, idleTimeoutMs: o.directIdleTimeoutMs, direct: true };
    return { keepaliveMs: o.keepaliveMs, idleTimeoutMs: o.idleTimeoutMs, direct: false };
  }

  silentFor(): number {
    return this.#t.opts.clock.monotonic() - this.#lastIn;
  }

  tick(lateMs = 0): void {
    if (!this.#ready || this.#ended) return;
    const now = this.#t.opts.clock.monotonic();
    const { keepaliveMs, idleTimeoutMs, direct } = this.liveness();
    // This check ran more than a probe interval late: this engine's own loop was stalled, and the peer's bytes (which prove it is
    // alive) may sit unread, `lastIn` only moving when this engine reads them. No decision about silence this time: the next check
    // follows the I/O that has had its turn.
    if (lateMs > keepaliveMs) {
      // This side's probe still goes: a late check must not also cost the peer its view of us.
      if (now - this.#lastOut >= keepaliveMs) void this.#send("control", ["p"]).catch(() => undefined);
      // Said at most once a minute per link, not at every check while the loop lags.
      if (this.#lateSaidAt === undefined || now - this.#lateSaidAt >= LATE_SAID_EVERY_MS) {
        this.#lateSaidAt = now;
        this.#t.opts.log?.(`links: ${this.#link.peer}: the liveness check ran ${(lateMs / 1000).toFixed(1)} s late (this engine was stalled); the decision on silence waits for the next check`);
      }
      return;
    }
    if (now - this.#lastIn > idleTimeoutMs) {
      this.#lostInFlight = true;
      this.#t.opts.log?.(`links: ${this.#link.peer} heard nothing for ${((now - this.#lastIn) / 1000).toFixed(1)} s (limit ${idleTimeoutMs / 1000} s, ${direct ? "direct link between environments" : "phone, browser or relay-carried link"}); closed as silent`);
      this.close(CLOSE_SUPERSEDED, "nothing heard from the peer");
      return;
    }
    if (now - this.#lastOut >= keepaliveMs) void this.#send("control", ["p"]).catch(() => undefined);
    this.closeWhenIdle();
  }

  /** A better session took over: stop starting work here and close once nothing is in flight either way. */
  retire(): void {
    if (this.retiring) return;
    this.retiring = true;
    this.#armRetireGrace();
    this.closeWhenIdle();
  }

  /** The grace retires idle connections. As with streams, let a command drain on the healthy connection
   *  that owns its request id. Its own deadline, cancellation and the silence check still apply. */
  #armRetireGrace(): void {
    this.#t.opts.clock.setTimeout(() => {
      if (this.#ended) return;
      // The holder only keeps the call id for input and cancellation while running. It has no
      // result lookup after completion, so this connection's reply is the only definitive answer.
      const command = this.#servingTools > 0 || this.#replyLeaving() ||
        (this.#pending.size > 0 && this.#link.computer && [...this.#pending.values()].some((p) => p.method === "tool.run"));
      if ((this.#streams.size > 0 || command) && this.silentFor() < this.liveness().idleTimeoutMs) {
        this.#armRetireGrace();
        return;
      }
      this.close(CLOSE_SUPERSEDED, "a newer connection took over");
    }, this.#t.opts.retireGraceMs);
  }

  /** The transport's clock, for the streams' timers. */
  get clock(): Clock {
    return this.#t.opts.clock;
  }

  /** The peer has sent something on this connection past its hello: it uses it. */
  peerReady = false;
  /** Requests this side is still answering. */
  #serving = 0;
  #servingTools = 0;
  #lastToolReply = Number.NEGATIVE_INFINITY;
  #replyLeaving(): boolean {
    return this.clock.monotonic() - this.#lastToolReply < RETIRE_LINGER_MS;
  }
  #lingering = false;

  /** A retired session closes once nothing is in flight either way: no request of ours waiting, none of the peer's
   *  being answered here, no stream open. Only the side that dialled it closes it (both sides rank alike, so both
   *  retire it), only once the peer is known to use a newer one (until it has heard of that one it still sends requests
   *  here, and a close would end them as "can't be reached"), and only after a short linger, since closing a QUIC connection drops bytes not yet sent: the last
   *  answer must reach the peer first. A command answered during the linger gets the same chance to leave. */
  /** @internal */
  closeWhenIdle(): void {
    if (!this.retiring || this.#ended || !this.conn.outbound || this.#lingering || !this.#link.peerMovedOn(this)) return;
    if (this.#pending.size > 0 || this.#serving > 0 || this.#streams.size > 0) return;
    this.#lingering = true;
    this.#t.opts.clock.setTimeout(() => {
      this.#lingering = false;
      if (this.#replyLeaving()) this.closeWhenIdle();
      else if (this.#pending.size === 0 && this.#serving === 0 && this.#streams.size === 0) this.close(CLOSE_SUPERSEDED, "a newer connection took over");
    }, RETIRE_LINGER_MS);
  }

  close(code: number, reason: string): void {
    if (this.#ended) return;
    this.conn.close(code, reason);
    this.#end(code === CLOSE_REVOKED ? new ContractError("refused", `${this.#link.peer} was revoked`, { peer: this.#link.peer, revoked: true }) : this.#lostInFlight ? lostInFlight(this.#link.peer) : offline(this.#link.peer));
  }

  #end(err: Error): void {
    if (this.#ended) return;
    this.#ended = true;
    if (this.#helloTimer) this.#t.opts.clock.clearTimeout(this.#helloTimer);
    this.#link.starting.delete(this);
    for (const [, p] of this.#pending) {
      if (p.timer) this.#t.opts.clock.clearTimeout(p.timer);
      // A call still waiting had gone out, however the connection ended (silence, the peer, the network): it may have run there.
      p.reject(p.method === "tool.run" && this.#link.computer && isContractError(err, "offline")
        ? toolUnanswered(this.#link.peer) : endedFor(err, { method: p.method, ...(isContractError(err, "offline") ? { lostInFlight: true } : {}) }));
    }
    this.#pending.clear();
    for (const s of [...this.#streams]) s.finishWith(endedFor(err, { label: s.label }));
    this.#streams.clear();
    this.#rejectReady(err);
    this.#link.dropped(this);
  }

  // ---- sending ----

  #lane(priority: LinkPriority): WireStream {
    const p = WIRE_PRIORITY[priority];
    let lane = this.#lanes.get(p);
    if (!lane) {
      lane = this.conn.openStream(p);
      this.#lanes.set(p, lane);
      void lane.write(frame(encode(["L"]))).catch(() => undefined);
    }
    return lane;
  }

  async #send(priority: LinkPriority, msg: unknown[]): Promise<void> {
    if (this.#ended) throw offline(this.#link.peer);
    // Framed before the write: a message past one frame is refused as that (`frame`), never read as the peer gone.
    const bytes = frame(encode(msg));
    this.#lastOut = this.#t.opts.clock.monotonic();
    try {
      await this.#lane(priority).write(bytes);
    } catch {
      throw offline(this.#link.peer);
    }
  }

  async #sendRaw(priority: LinkPriority, head: unknown[], payload: Uint8Array): Promise<void> {
    if (this.#ended) throw offline(this.#link.peer);
    const t0 = mountTraceOn && head[2] === "tree.writeAt" ? performance.now() : undefined;
    // The params were encoded once by the caller; splice them in as the last element of the message array.
    const headBytes = encode(head);
    // Framed before the write: a message past one frame is refused as that (`frame`), never read as the peer gone.
    const bytes = frame(spliceLast(headBytes, payload));
    this.#lastOut = this.#t.opts.clock.monotonic();
    const t1 = t0 === undefined ? 0 : performance.now();
    const command = head[2] === "tool.run" && this.#link.computer;
    let lane: WireStream;
    try {
      lane = this.#lane(priority);
    } catch {
      throw command ? toolUnsent(this.#link.peer) : offline(this.#link.peer);
    }
    try {
      await lane.write(bytes);
    } catch {
      throw command ? toolUnanswered(this.#link.peer) : offline(this.#link.peer);
    }
    // Measured only: the head and frame made, and the lane's write until it took the bytes.
    if (t0 !== undefined) mountTrace(`split linkOut: frame ${(t1 - t0).toFixed(3)}, laneWrite ${(performance.now() - t1).toFixed(3)}`);
  }

  async #reply(laneP: number, id: number, ok: boolean, value: unknown): Promise<void> {
    const priority = PRIORITY_OF[laneP] ?? "control";
    if (this.#ended) throw offline(this.#link.peer);
    let bytes: Uint8Array;
    try {
      bytes = frame(encode(["r", id, ok ? 1 : 0, value]));
    } catch (err) {
      bytes = frame(encode(["r", id, 0, errorToWire(err)]));
    }
    this.#lastOut = this.#t.opts.clock.monotonic();
    try {
      await this.#lane(priority).write(bytes);
    } catch {
      throw offline(this.#link.peer);
    }
  }

  /** @internal Anything heard from the peer on this connection. */
  heard(): void {
    this.#lastIn = this.#t.opts.clock.monotonic();
  }

  request<R>(method: string, payload: Uint8Array, opts: LinkRequestOptions): Promise<R> {
    if (this.#ended) return Promise.reject(offline(this.#link.peer, { method }));
    const id = this.#nextId++;
    const priority = opts.priority ?? "control";
    const asked = new Promise<R>((resolve, reject) => {
      const clock = this.#t.opts.clock;
      const p: Pending = { method, resolve: resolve as (v: unknown) => void, reject };
      const settle = () => {
        if (p.timer) clock.clearTimeout(p.timer);
        this.#pending.delete(id);
        this.closeWhenIdle();
      };
      p.resolve = (v) => {
        settle();
        resolve(v as R);
      };
      p.reject = (e) => {
        settle();
        reject(e);
      };
      if (opts.timeoutMs !== undefined) p.timer = clock.setTimeout(() => {
        if (method === "tool.run" && this.#link.computer) {
          const uncertain = toolUnanswered(this.#link.peer);
          p.reject(new ContractError("timeout", `The reply timed out. ${uncertain.message}`, uncertain.detail));
        } else p.reject(new ContractError("timeout", `\`${method}\` to ${this.#link.peer} ran past ${opts.timeoutMs} ms`, { peer: this.#link.peer, method, lostInFlight: true }));
      }, opts.timeoutMs);
      opts.signal?.addEventListener("abort", () => p.reject(new ContractError("cancelled", "the request was cancelled")), { once: true });
      this.#pending.set(id, p);
      this.#sendRaw(priority, ["q", id, method], payload).catch((e: unknown) => p.reject(e instanceof Error ? e : offline(this.#link.peer)));
    });
    // A link's end rejects every request it carried. The caller that awaits still gets it; a caller that dropped the promise
    // (a fire-and-forget request) must not turn the link's end into an unhandled rejection of the whole process.
    asked.catch(() => undefined);
    return asked;
  }

  notify(method: string, params: unknown, priority: LinkPriority): void {
    if (this.#ended) return;
    let bytes: Uint8Array;
    try {
      bytes = encode(params);
    } catch {
      return;
    }
    void this.#sendRaw(priority, ["n", method], bytes).catch(() => undefined);
  }

  openStream(label: string, priority: LinkPriority, meta: unknown): LinkStream {
    if (this.#ended) throw offline(this.#link.peer);
    // A live stream's window (L-M3): chosen at open, and carried in the header so the receiving side holds no more.
    const window = streamWindowFor(priority);
    const header = encode(["S", label, priority, meta ?? null, ...(window === undefined ? [] : [window])]);
    const ws = this.conn.openStream(WIRE_PRIORITY[priority], window === undefined ? {} : { window });
    const s = new SessionStream(`${this.conn.id}:${++this.#nextStream}`, label, priority, ws, this, this.#link.peer, true);
    this.#streams.add(s);
    s.writeHeader(header);
    return s;
  }

  get streaming(): boolean { return this.#streams.size > 0; }

  streamEnded(s: SessionStream): void {
    this.#streams.delete(s);
    this.closeWhenIdle();
  }

  // ---- receiving ----

  #incomingStream(ws: WireStream): void {
    const reader = new FrameReader();
    let kind: "lane" | "stream" | undefined;
    let stream: SessionStream | undefined;
    ws.onData((chunk) => {
      this.#lastIn = this.#t.opts.clock.monotonic();
      let frames: Uint8Array[];
      try {
        frames = reader.push(chunk);
      } catch {
        ws.reset(RESET_ABORTED);
        this.close(CLOSE_PROTOCOL, "a malformed frame");
        return;
      }
      for (const f of frames) {
        if (kind === "stream") {
          stream!.deliver(f);
          continue;
        }
        let msg: unknown;
        const d0 = mountTraceOn ? performance.now() : 0;
        try {
          msg = decode(f);
        } catch {
          this.close(CLOSE_PROTOCOL, "a malformed message");
          return;
        }
        // Measured only (the mount trace seam): a live folder's write decoded on the holder's side.
        if (mountTraceOn && Array.isArray(msg) && msg[0] === "q" && msg[2] === "tree.writeAt") mountTrace(`split linkIn: decode ${(performance.now() - d0).toFixed(3)}, frames ${frames.length}, bytes ${f.byteLength}`);
        // Measured only: a large answer decoded on the asking side (a live folder's read: its data comes back in the answer).
        if (mountTraceOn && Array.isArray(msg) && msg[0] === "r" && f.byteLength >= TRACED_ANSWER_MIN) mountTrace(`split linkBackRead: decode ${(performance.now() - d0).toFixed(3)}, bytes ${f.byteLength}`);
        if (kind === undefined) {
          if (Array.isArray(msg) && msg[0] === "L") {
            kind = "lane";
            // A lane carries requests and their answers: the wire's full window (an incoming stream starts small).
            ws.setWindow?.(STREAM_WINDOW);
            continue;
          }
          if (Array.isArray(msg) && msg[0] === "S" && typeof msg[1] === "string" && typeof msg[2] === "string") {
            kind = "stream";
            stream = this.#acceptStream(ws, msg[1], msg[2] as LinkPriority, msg[3]);
            if (!stream) return;
            // A live stream's window (the opener's, never more than this side's own); every other stream the wire's,
            // whatever its header says (an incoming stream starts small).
            ws.setWindow?.(receiveWindowFor(msg[2] as LinkPriority, msg[4]));
            continue;
          }
          this.close(CLOSE_PROTOCOL, "a stream of an unknown kind");
          return;
        }
        this.#message(ws.priority, msg);
      }
    });
  }

  #acceptStream(ws: WireStream, label: string, priority: LinkPriority, meta: unknown): SessionStream | undefined {
    if (!(LINK_PRIORITIES as readonly string[]).includes(priority)) {
      ws.reset(RESET_NOT_FOUND);
      return undefined;
    }
    const s = new SessionStream(`${this.conn.id}:in:${++this.#nextStream}`, label, priority, ws, this, this.#link.peer, false);
    this.#streams.add(s);
    // The peer may open a stream before this side has read the hello's answer; hand it over once ready.
    void this.readyPromise.then(
      () => {
        const fn = this.#t.streamHandler(label);
        if (!fn) {
          ws.reset(RESET_NOT_FOUND);
          s.finishWith(new ContractError("not_found", `no \`${label}\` streams here`));
          return;
        }
        try {
          fn(s, meta, this.#link.peer);
        } catch {
          // The handler's own failure; the stream stays as it left it.
        }
      },
      () => undefined,
    );
    return s;
  }

  #message(lane: number, msg: unknown): void {
    if (!Array.isArray(msg)) {
      this.close(CLOSE_PROTOCOL, "a malformed message");
      return;
    }
    const [type] = msg;
    // Anything but a hello and its answer is sent only by a side whose hello on this connection is done.
    if (!this.peerReady && !(type === "q" && msg[2] === "peer.hello") && !(type === "r" && msg[1] === 0)) {
      this.peerReady = true;
      this.#link.peerTook();
    }
    if (type === "p") return;
    if (type === "q") {
      const [, id, method, params] = msg as [string, number, string, unknown];
      if (typeof id !== "number" || typeof method !== "string") {
        this.close(CLOSE_PROTOCOL, "a malformed request");
        return;
      }
      if (method === "peer.hello") {
        this.#answerHello(id, lane, params);
        return;
      }
      void this.readyPromise.then(
        () => this.#serve(lane, id, method, params),
        () => undefined,
      );
      return;
    }
    if (type === "r") {
      const [, id, ok, value] = msg as [string, number, number, unknown];
      const p = this.#pending.get(id);
      if (!p) return;
      if (ok === 1) p.resolve(value);
      else p.reject(ContractError.fromJSON(value));
      return;
    }
    if (type === "n") {
      const [, method, params] = msg as [string, string, unknown];
      if (typeof method !== "string") return;
      void this.readyPromise.then(
        () => this.#t.deliverNotify(method, params, this.#link.peer),
        () => undefined,
      );
      return;
    }
    this.close(CLOSE_PROTOCOL, "an unknown message");
  }

  async #serve(lane: number, id: number, method: string, params: unknown): Promise<void> {
    this.#serving++;
    const command = method === "tool.run" && this.#link.computer;
    if (command) this.#servingTools++;
    try {
      let ok = true;
      let value: unknown;
      const t0 = mountTraceOn && TRACED_IN.has(method) ? performance.now() : undefined;
      try {
        value = await this.#t.serve(method, params, this.#link.peer);
      } catch (err) {
        ok = false;
        value = errorToWire(err);
      }
      if (this.#ended) return;
      const t1 = t0 === undefined ? 0 : performance.now();
      await this.#reply(lane, id, ok, value).catch(() => undefined);
      if (command) this.#lastToolReply = this.clock.monotonic();
      // Measured only: the holder's handler whole, and the answer encoded, framed and taken by the lane.
      if (t0 !== undefined) mountTrace(`split ${TRACED_IN.get(method)}: serve ${(t1 - t0).toFixed(3)}, reply ${(performance.now() - t1).toFixed(3)}`);
    } finally {
      if (command) this.#servingTools--;
      this.#serving--;
      this.closeWhenIdle();
    }
  }
}

/** Puts already-encoded CBOR bytes in as one more element of an encoded array (the array's length grows by one). */
function spliceLast(headArray: Uint8Array, element: Uint8Array): Uint8Array {
  // Small arrays (fewer than 23 elements) store their length in the first byte: 0x80 | n.
  const first = headArray[0]!;
  if (first >> 5 !== 4 || (first & 31) >= 23) throw new ContractError("invalid", "unexpected message head");
  const out = new Uint8Array(headArray.byteLength + element.byteLength);
  out.set(headArray);
  out[0] = 0x80 | ((first & 31) + 1);
  out.set(element, headArray.byteLength);
  return out;
}

/** A stream's window each way by its priority: a live stream's (`screenshots`, browser.stream's frames) is small, so its
 *  writes wait on the link (L-M3); the others keep the wire's. */
export function streamWindowFor(priority: LinkPriority): number | undefined {
  return priority === "screenshots" ? LIVE_STREAM_WINDOW : undefined;
}

/** The window an incoming stream gets once its header is read: a header's window counts only on a live stream (the
 *  `screenshots` priority), and never above this side's own for it; any other stream gets the wire's, whatever its
 *  header names. */
export function receiveWindowFor(priority: LinkPriority, asked: unknown): number {
  const live = streamWindowFor(priority);
  if (live === undefined) return STREAM_WINDOW;
  return typeof asked === "number" && Number.isFinite(asked) && asked > 0 ? Math.min(asked, live) : live;
}

/** A LinkStream on a wire stream: a header frame, then one frame per chunk. */
/** After the peer finished sending, how long this side's own direction stays open with nothing written before it is
 *  ended for it, so a receiver that never answers doesn't keep the stream (and its connection) forever. */
const STREAM_LINGER_MS = 30_000;

/** One stream, each direction on its own (S3 of H-M1's review): `end()` finishes this side's sending, the peer's FIN
 *  finishes its sending (`onEnd`), and the stream is done once both are, or at once on an abort or a lost path. So a
 *  receiver can read a request to its end and still write the answer back. */
class SessionStream implements LinkStream {
  readonly id: string;
  readonly label: string;
  readonly priority: LinkPriority;
  readonly #ws: WireStream;
  readonly #session: Session;
  readonly #peer: string;
  readonly #data = new Listeners<Uint8Array>();
  readonly #end = new Listeners<Error | undefined>();
  readonly #buffered: Uint8Array[] = [];
  /** This side may still write. */
  #writeOpen = true;
  /** The peer may still send. */
  #readOpen = true;
  /** `onEnd` has fired (the peer's direction is done, or the stream failed). */
  #ended = false;
  /** Both directions are done, or it failed: the session no longer tracks it. */
  #done = false;
  #endError: Error | undefined;
  #writes: Promise<void> = Promise.resolve();
  #lingerTimer: TimerHandle | undefined;

  /** `outgoing`: this side opened it, so it reads the peer's frames itself; an incoming stream's frames come through
   *  the session's reader, which read its header. */
  constructor(id: string, label: string, priority: LinkPriority, ws: WireStream, session: Session, peer: string, outgoing: boolean) {
    this.id = id;
    this.label = label;
    this.priority = priority;
    this.#ws = ws;
    this.#session = session;
    this.#peer = peer;
    if (outgoing) {
      const reader = new FrameReader();
      ws.onData((chunk) => {
        session.heard();
        let frames: Uint8Array[];
        try {
          frames = reader.push(chunk);
        } catch {
          this.abort("a malformed frame");
          return;
        }
        for (const f of frames) this.deliver(f);
      });
    }
    ws.onFin(() => this.peerFinished());
    ws.onReset((code) => this.peerReset(code));
  }

  writeHeader(header: Uint8Array): void {
    this.#writes = this.#ws.write(frame(header)).catch(() => undefined);
  }

  async write(chunk: Uint8Array): Promise<void> {
    if (!this.#writeOpen) throw this.#endError ?? new ContractError("closed", "the stream has ended");
    this.#stopLinger();
    const bytes = frame(chunk);
    const prev = this.#writes;
    const next = prev.then(() => this.#ws.write(bytes));
    this.#writes = next.catch(() => undefined);
    try {
      await next;
    } catch {
      throw this.#endError ?? offline(this.#peer);
    }
    if (!this.#readOpen && this.#writeOpen) this.#startLinger();
  }

  end(): void {
    if (!this.#writeOpen) return;
    this.#writeOpen = false;
    this.#stopLinger();
    void this.#writes.then(() => this.#ws.finish());
    if (!this.#readOpen) this.#settle(undefined);
  }

  abort(reason = "aborted"): void {
    if (this.#done) return;
    this.#writeOpen = false;
    this.#ws.reset(RESET_ABORTED);
    this.finishWith(new ContractError("closed", `the stream was aborted: ${reason}`));
  }

  onData(fn: (chunk: Uint8Array) => void): Unsubscribe {
    const off = this.#data.add(fn);
    for (const c of this.#buffered.splice(0)) fn(c);
    return off;
  }

  onEnd(fn: (error?: Error) => void): Unsubscribe {
    if (this.#ended) {
      const err = this.#endError;
      queueMicrotask(() => fn(err));
      return () => {};
    }
    return this.#end.add(fn);
  }

  /** @internal */
  deliver(chunk: Uint8Array): void {
    if (this.#done && this.#endError) return;
    if (this.#data.size === 0) this.#buffered.push(chunk);
    else this.#data.emit(chunk);
  }

  /** @internal The peer finished sending; this side may still write until it ends (or the linger ends it). */
  peerFinished(): void {
    if (!this.#readOpen) return;
    this.#readOpen = false;
    this.#fireEnd(undefined);
    if (!this.#writeOpen) this.#settle(undefined);
    else this.#startLinger();
  }

  /** @internal */
  peerReset(code: number): void {
    this.#writeOpen = false;
    this.finishWith(
      code === RESET_NOT_FOUND
        ? new ContractError("not_found", `${this.#peer} takes no \`${this.label}\` streams`)
        : code === RESET_CONN_LOST
          ? offline(this.#peer, { label: this.label })
          : new ContractError("closed", "the peer aborted the stream"),
    );
  }

  /** @internal Ends it both ways at once, with an error or (the connection's own end) without. */
  finishWith(err: Error | undefined): void {
    if (this.#done) return;
    this.#writeOpen = false;
    this.#readOpen = false;
    if (err) this.#endError = err;
    this.#fireEnd(err);
    this.#settle(err);
  }

  #fireEnd(err: Error | undefined): void {
    if (this.#ended) return;
    this.#ended = true;
    if (err) this.#endError = err;
    this.#end.emit(err);
  }

  #settle(err: Error | undefined): void {
    if (this.#done) return;
    this.#done = true;
    if (err) this.#endError = err;
    this.#stopLinger();
    this.#session.streamEnded(this);
  }

  #startLinger(): void {
    this.#stopLinger();
    const clock = this.#session.clock;
    this.#lingerTimer = clock.setTimeout(() => this.end(), STREAM_LINGER_MS);
  }

  #stopLinger(): void {
    if (this.#lingerTimer) this.#session.clock.clearTimeout(this.#lingerTimer);
    this.#lingerTimer = undefined;
  }
}

export type { LinkPath };
