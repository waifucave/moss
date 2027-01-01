// The main computer, kept (spec §6.4 "The main computer", "The main holds a lease", "Fencing the old main", "While the
// main is offline", "When the main returns", "Sleep"; §3.1 "Hand over and quit"). One per daemon, over this device's
// lease (lease.ts), the main choice (main-choice.ts) and its links.
//
// * **The holder renews** every third of the TTL, and retries quickly while the handshake can't be reached. Past its
//   deadline it acts on only while no other computer could take over, or while it has a live link to each one that
//   could (`mayOutlast`); a renew refused because the record lapsed meanwhile takes the lease again if it is free.
// * **The others read** the record when it is due to run out, and take over when it lapsed, in this order:
//   1. the main takes it at once;
//   2. a computer linked to the main asks the main to take it (`link.lease.take`), and waits a moment;
//   3. a computer takes it only after failing to reach the last holder over every link, relays included; a holder
//      that answers is alive but cut off from the handshake, so taking over would split the main;
//   4. the computer the user is using goes first; the rest wait a few seconds (`takeoverDelayMs`), so when the user is
//      on a phone, on the web page or away, the first computer to take it wins.
// * **When the main returns** while another computer holds the lease, that computer asks the main whether it can take
//   the lease (it reaches the handshake), then hands the bots back between turns (lane D's `BotService.handBack`, the
//   `handBack` hook: no new turn starts, the running one ends, the lease goes), and tells the main to take it.
// * **The user's choice** (`chooseSelf`): this computer becomes the main; a holder that can be reached hands back
//   between turns, one that can't loses the lease to a takeover with a new epoch.
// * **Hand over** (`handOver`: Hand over and quit, a laptop's sleep): the lease goes at once to a computer that is on,
//   the main first, which is told to take it; with none, the bots stay here until this one is back.
// * **A wake** (`wake`): nothing is acted on until a renew succeeds, and every link re-dials.
// * **The fencing token:** a peer's hello that names a newer epoch makes this device read the record again, and stops
//   it acting until its own renew or acquire succeeds (lease.ts).
// * **Who may hold it** (lane I's rule for a group's lease): every new tenure needs a member that votes now, so a
//   computer that doesn't vote yet never takes a lapse over, isn't handed the lease, and says it isn't ready to take it
//   back; only the last holder takes its own lapsed lease back without a vote. A `not_voter` refusal means "don't
//   act", and no new tenure is tried for a minute.
import type { Clock, TimerHandle } from "../contracts/clock";
import { ContractError, isContractError, Listeners, type Unsubscribe } from "../contracts/common";
import type { DeviceRecord } from "../contracts/device-registry";
import type { LinkTransport } from "../contracts/link-transport";
import type { LeaseState } from "../contracts/lease";
import { MainLease } from "./lease";
import { MainChoice } from "./main-choice";

/** With no handshake to ask, how long after its start the main computer waits for a linked computer's later claim before it starts the bots (a computer
 *  that cannot be reached in that time does not hold it back). */
export const NO_SCOPE_GRACE_MS = 6_000;

/** How long after its last ask a computer that holds the bots is taken to be deciding to hand them over (its hand-back may wait for a turn to end, up to ten minutes). */
const HOLDER_ASKING_MS = 11 * 60_000;

/** With no handshake: how long after handing the bots to a computer before it is asked whether it runs them. */
const HANDOVER_CONFIRM_MS = 20_000;

/** The least time between two runner announcements to one computer. */
const ANNOUNCE_GAP_MS = 250;

/** How long a press of Make main waits for the computer that runs the bots to hand them over (a longer turn there ends with the choice kept and a sentence). */
export const MAKE_MAIN_WAIT_MS = 30_000;

/** The link's own messages for the lease (they never leave the link; not protocol methods). */
export const LEASE_LINK = {
  /** request `{scope?}` → `{ready}`: can the receiver take the lease now (it reaches the handshake, and it is on the
   *  asker's lease record, `scope`; an older asker names none)? */
  ready: "link.lease.ready",
  /** notify: take the lease now if it's free (a hand-over, a hand-back, or a nudge to the main). */
  take: "link.lease.take",
  /** request `{at?}` → `{ok}`, from the main: hand the bots back between turns. `at` carries the sender's claim to be
   *  the main the user just chose, so the ask doesn't race the claim. */
  handBack: "link.lease.handBack",
  /** notify `{at}`: the sender is the main the user chose, since `at`. */
  main: "link.lease.main",
  /** notify `{startedAt}` (the shared clock, ms): the sender runs the bots because it started them by itself, with no handshake and no choice of the
   *  person's, since `startedAt`. Sent when it starts them and again to each link that comes up while it holds them so. The receiver only compares
   *  in memory and stores no choice: of two such starts the earlier keeps the bots (a tie goes to the lower device id), the later lets go between turns
   *  and both remember the keeper as the last runner (main-choice.ts `lastRunner`); a person's choice, held or made anywhere, is never settled by it.
   *  It is a message of its own and not a field on `link.lease.main`, because an older receiver takes any `link.lease.main {at}` for the person's choice
   *  and stores it; an older receiver has no handler for this one and drops it silently (the transport delivers a notification to its handlers and to
   *  none when there is none: links/transport.ts `deliverNotify`), so a pair with an older computer behaves as it did before. */
  runner: "link.lease.runner",
  /** notify `{scope, epoch}`: a lease epoch, newer than the sender knew before. Every computer sends each new
   *  (scope, epoch) it learns, from the service or a peer, once, to every live link but the one it came from, so a main
   *  cut off from the handshake stops even when it never paired with the computer that took over (checks 4 and 5). */
  epoch: "link.lease.epoch",
} as const;

/** How many (scope, epoch) pairs a computer remembers passing on. */
const PASSED_ON_MAX = 256;
/** How many claims from one peer a computer passes on: a burst, then a few a second. */
const PASS_ON_BURST = 4;
const PASS_ON_PER_SECOND = 4;

/** After the service refused a new tenure `not_voter`, how long before trying again. */
const NOT_VOTER_BACKOFF_MS = 60_000;

export interface LeaseCoordinatorOptions {
  self: string;
  lease: MainLease;
  choice: MainChoice;
  registry: { list(): DeviceRecord[]; get(id: string): DeviceRecord | undefined };
  transport: Pick<LinkTransport, "connect" | "links" | "watch" | "handle" | "onNotify" | "networkChanged"> & {
    /** Whether `peer` was heard from within two keepalives (the link transport's own); absent, an up link counts. */
    recentlyHeard?(peer: string): boolean;
  };
  clock: Clock;
  /** Whether the user is using this computer now (the app's last input; lane E). */
  userActive?(): boolean;
  /** The person's devices as one group (links/group.ts `lead`): the person made this computer the main one, but it doesn't vote in
   *  the lease's record yet. It founds a record where it does, and the others follow. Settles once this computer is on it. */
  lead?(): Promise<void>;
  /** Settles once no pairing here is still being written down, and this computer is on the lease record that came with it. */
  paired?(): Promise<void>;
  /** Lane D's `BotService.handBack`: no new turn, the running one ends, then it releases the lease. Without it the
   *  lease is released at once. */
  handBack?(o?: { to?: string }): Promise<void>;
  renewEveryMs?: number;
  /** How often a computer that doesn't hold the lease reads it when nothing is due sooner. */
  readEveryMs?: number;
  /** How long the others wait before taking over, when the user isn't using them. */
  takeoverDelayMs?: number;
  /** How long a nudged main gets to take the lease before the others go on. */
  nudgeWaitMs?: number;
  /** How long to try reaching the last holder over its link before taking over. */
  reachTimeoutMs?: number;
  /** With no handshake: how long after handing the bots to a computer before it is asked whether it runs them (20 s by default). */
  handOverConfirmMs?: number;
  /** How long a press of Make main waits for a handover from the computer running the bots (`MAKE_MAIN_WAIT_MS` by default). */
  makeMainWaitMs?: number;
  /** How soon to try again after the handshake didn't answer. */
  retryMs?: number;
  /** With no handshake: how long after its start the main computer waits for a linked computer's later claim (`NO_SCOPE_GRACE_MS` by default). */
  noScopeGraceMs?: number;
  log?(line: string): void;
}

export class LeaseCoordinator {
  readonly lease: MainLease;
  readonly choice: MainChoice;
  readonly #o: LeaseCoordinatorOptions;
  readonly #offs: Unsubscribe[] = [];
  readonly #events = new Listeners<LeaseState>();
  #timer: TimerHandle | undefined;
  #running = false;
  #again = false;
  #closed = false;
  #canRun: (() => boolean) | undefined;
  readonly #lastAnnounced = new Map<string, number>();
  /** With no handshake: the computer the bots were handed to, and when (monotonic ms), until it says it runs them. */
  #handedTo: { peer: string; at: number } | undefined;
  /** After the person's choice here while a linked computer runs the bots (no handshake): the bots aren't taken before this (monotonic ms) unless that computer asks or hands them over. */
  #chosenWaitUntil = 0;
  /** Where the person sees that a chosen computer's bot side isn't up yet (raised with the computer's name, cleared when the bots move). */
  #waiting: { raise(computer: string): void; clear(): void } | undefined;
  /** The computer it was raised for, while it holds. */
  #waitingRaised: string | undefined;
  /** Linked computers that asked whether this one is ready, by when (monotonic): each one holds the bots and waits to give them. */
  readonly #askedBy = new Map<string, number>();
  #lastRenew = Number.NEGATIVE_INFINITY;
  #lastRead = Number.NEGATIVE_INFINITY;
  /** A nudge to take it now (from a peer or a hand-over): skip the waits. */
  #takeNow = false;
  #handingBack: Promise<void> | undefined;
  /** Per peer, since when (monotonic) its link has been up without a break. */
  readonly #upSince = new Map<string, number>();
  /** The computers whose `take` nudge is pending: the holder's own word stands beside those of others that come right after it. */
  readonly #takeFrom = new Set<string>();
  /** How many times it was asked to take the lease. */
  #takes = 0;
  /** Ends the wait a takeover makes for others (`#waitTaken`): this computer was asked to take it. */
  #askedNow: (() => void) | undefined;
  /** The (scope, epoch) pairs already passed on, oldest first. */
  readonly #passed = new Set<string>();
  /** Per peer, how many of its claims this computer may still pass on now. */
  readonly #passBuckets = new Map<string, { tokens: number; at: number }>();
  /** When a peer's claim last made this computer read the record (monotonic), and the read waiting its turn. */
  #claimReadAt = Number.NEGATIVE_INFINITY;
  #claimReadTimer: TimerHandle | undefined;
  /** Until when (monotonic) not to try a new tenure again, after the service said this computer doesn't vote yet. */
  #notVoterUntil = Number.NEGATIVE_INFINITY;
  #handBackHook: ((o?: { to?: string }) => Promise<void>) | undefined;
  #handBackTriedAt = Number.NEGATIVE_INFINITY;
  /** When this coordinator started (monotonic): a computer that is the main by the person's choice, with no handshake, waits this long for its linked
   *  computers' claims before it starts the bots by itself (`NO_SCOPE_GRACE_MS`). */
  #startedAt = Number.NEGATIVE_INFINITY;
  /** When this computer started the bots by itself (no choice of the person's), on the shared clock; undefined while it does not hold them so. */
  #autoSince: number | undefined;
  #lettingGo = false;
  /** Linked computers that run the bots by an automatic start, and since when they said (`LEASE_LINK.runner`); the earliest is where the bots stay. */
  readonly #peerStarts = new Map<string, number>();
  readonly #peerSince = new Map<string, number>();
  /** After a hand-over (a quit or a sleep): don't take the lease back until a wake, or until no one took it. */
  #yieldedAt: number | undefined;
  /** The holder and epoch the main last asked to hand back, so it asks once each. */
  #askedBack = "";
  /** Per linked computer, the lease record it last named that isn't this computer's (an account's or a group's while
   *  this one has neither): a computer that runs the bots on a record this one can't reach. */
  readonly #peerScopes = new Map<string, string>();

  constructor(o: LeaseCoordinatorOptions) {
    this.#o = o;
    this.lease = o.lease;
    this.choice = o.choice;
    this.#handBackHook = o.handBack;
    const t = o.transport;
    for (const l of t.links()) if (l.up) this.#upSince.set(l.peer, o.clock.monotonic());
    this.#offs.push(this.lease.watch((s) => {
      // The new local holder may release again before the next coordinator
      // pass. Consume the previous hand-over before anybody sees it holding.
      if (s.state === "held" && s.holder === o.self && !this.lease.hasScope()) this.#forgetHandOver();
      // Where the bots run is remembered (main-choice.ts `lastRunner`): this computer when it holds the lease, another when it is known to.
      if (s.holder !== null && s.state !== "handing-over" && s.state !== "lapsed" && s.state !== "unreachable") this.choice.noteRunner(s.holder);
      this.#announceLearned();
      this.#events.emit(s);
      this.#kick();
    }));
    this.#offs.push(this.choice.watch(() => {
      this.lease.recheck();
      this.#kick();
    }));
    this.#offs.push(t.watch((v) => {
      // Since when each link has been up without a break: only those up since before the deadline count (mayOutlast).
      if (!v.up) this.#upSince.delete(v.peer);
      if (!v.up) this.#peerStarts.delete(v.peer);
      if (!v.up) this.#peerSince.delete(v.peer);
      else if (!this.#upSince.has(v.peer)) this.#upSince.set(v.peer, o.clock.monotonic());
      if (!v.up) this.#peerScopes.delete(v.peer);
      this.lease.recheck();
      if (v.up) this.#announceTo(v.peer);
      if (v.up) this.#announceRunnerTo(v.peer);
      if (v.up) this.#announceHolding(v.peer);
      // A link that comes up hears the lease record this computer is on, and its newest epoch there.
      if (v.up) this.#announceEpochTo(v.peer);
      this.#kick();
    }));
    // A link already up when this is built (a restart of this part of the daemon, or a link that came up while the daemon was still starting)
    // hears what a link coming up hears: the watch above only sees changes.
    queueMicrotask(() => {
      if (this.#closed) return;
      for (const l of t.links()) {
        if (!l.up) continue;
        this.#announceTo(l.peer);
        this.#announceRunnerTo(l.peer);
        this.#announceEpochTo(l.peer);
      }
    });
    this.#offs.push(t.handle(LEASE_LINK.ready, async (p, from) => {
      if (!this.#isComputer(from)) throw new ContractError("refused", "only a paired environment asks");
      // A computer on another lease record can't take the asker's: were it to say ready, the asker would release a
      // lease nobody takes, and take it again.
      const scope = (p as { scope?: unknown } | undefined)?.scope;
      if (typeof scope === "string" && scope !== this.lease.scopeId()) return { ready: false };
      // Asked while holding the bots (the asker's earlier-start hand-over, or its hand-over watch): say so, which is what confirms it to the asker.
      if (this.lease.holds()) this.#announceHeld(from);
      // The asker holds the bots and would give them to this computer: they are not started here by themselves meanwhile.
      this.#askedBy.set(from, this.#o.clock.monotonic());
      // "Ready" says this computer's bot side can run the bots now: a computer that can't is not handed them.
      if (this.#canRun !== undefined && !this.#canRun()) return { ready: false };
      // With no lease record on either side there is nothing to take but the bots themselves.
      if (!this.lease.hasScope()) return { ready: scope === "local" && this.#yieldedAt === undefined };
      await this.lease.refresh().catch(() => undefined);
      // A computer that just handed its bots over (it's quitting or about to sleep) doesn't take them back.
      // Nor does one that doesn't vote in the group yet: the service would refuse it the lease (lane I's rule). Nor one
      // with no account and no group: it has no lease record to take the lease on.
      return { ready: this.lease.hasScope() && this.lease.reachable && this.#yieldedAt === undefined && this.#mayStartTenure() };
    }));
    this.#offs.push(t.onNotify(LEASE_LINK.take, (_p, from) => {
      if (!this.#isComputer(from)) return;
      this.#log(`${from} asks this environment to take the lease`);
      // The computer the bots were handed to runs none when it says this: the wait to hear that it runs them is over, or this one would never take them.
      if (this.#handedTo?.peer === from) this.#handedTo = undefined;
      this.#takeNow = true;
      this.#takes++;
      this.#takeFrom.add(from);
      this.#kick();
      this.#askedNow?.();
    }));
    this.#offs.push(t.onNotify(LEASE_LINK.epoch, (p, from) => {
      if (!this.#isComputer(from)) return;
      const { scope, epoch } = (p ?? {}) as { scope?: unknown; epoch?: unknown };
      if (typeof scope !== "string" || typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch <= 0) return;
      if (!this.lease.hasScope() && scope !== "local") this.#peerScopes.set(from, scope);
      // What it asked before it knew of this lease is not about letting go of this one.
      if (scope === this.lease.scopeId()) this.#takeFrom.delete(from);
      this.peerEpoch(epoch, scope, from);
    }));
    this.#offs.push(t.handle(LEASE_LINK.handBack, (p, from) => {
      const at = (p as { at?: unknown } | undefined)?.at;
      // A claim sets the choice only: the claimant is the runner once it really holds or announces the bots, never on its word.
      if (typeof at === "number" && this.#isComputer(from)) this.choice.acceptClaim(from, at);
      if (!this.#isComputer(from) || from !== this.choice.current()) throw new ContractError("refused", "only the main environment asks for the bots back");
      // Begun and answered at once, whatever the drive takes for the choice: the main tells it again with each link. An answer that came after the lease
      // is gone would say "no", and the main would take over what it was just given.
      if (!this.lease.holds()) return { ok: false };
      void this.#handBackTo(from);
      return { ok: true };
    }));
    this.#offs.push(t.onNotify(LEASE_LINK.runner, (p, from) => this.#onRunner(from, (p as { startedAt?: unknown } | undefined)?.startedAt, (p as { since?: unknown } | undefined)?.since)));
    this.#offs.push(t.onNotify(LEASE_LINK.main, (p, from) => {
      const at = (p as { at?: unknown } | undefined)?.at;
      if (typeof at === "number") this.choice.acceptClaim(from, at);
    }));
  }

  /** The notice that a chosen computer can't run the bots yet and they stay where they are, once the engine's notice door exists. */
  setWaitingNotice(n: { raise(computer: string): void; clear(): void } | undefined): void {
    this.#waiting = n;
    // Raised before the door was there: said now.
    if (this.#waitingRaised !== undefined) n?.raise(this.#waitingRaised);
  }

  #raiseWaiting(computer: string): void {
    if (this.#waitingRaised !== undefined) return;
    this.#waitingRaised = computer;
    this.#waiting?.raise(computer);
  }

  #clearWaiting(): void {
    if (this.#waitingRaised === undefined) return;
    this.#waitingRaised = undefined;
    this.#waiting?.clear();
  }

  /** Whether this computer's bot side can run the bots now (what "ready" answers), once the bot service exists. */
  setCanRun(fn: (() => boolean) | undefined): void {
    this.#canRun = fn;
  }

  /** Lane D's hand-back (`BotService.handBack`), once the bot service exists. */
  setHandBack(fn: ((o?: { to?: string }) => Promise<void>) | undefined): void {
    this.#handBackHook = fn;
  }

  /** Starts the loop; reads the record first. */
  start(): void {
    this.#startedAt = this.#o.clock.monotonic();
    this.#kick();
  }

  state(): LeaseState {
    return this.lease.state();
  }

  watch(fn: (s: LeaseState) => void): Unsubscribe {
    return this.#events.add(fn);
  }

  /** `mayOutlast` for the lease: past its deadline the holder acts on only while no other computer could take over,
   *  or while it has had a live link to each one that could since before `deadline` passed (§6.4; H-M2's check 3,
   *  L3). A computer that can't be reached might be on, and one whose link came back after the deadline may have
   *  taken over meanwhile. With `holder`, this computer judges that computer's tenure, not its own (lease.ts
   *  `outlasting`): the holder must be one of the other computers, so its own link is one of those counted. */
  mayOutlast(deadline: number = Number.POSITIVE_INFINITY, holder?: string): boolean {
    // A group member this computer can't name might have taken over: no exception while the service lists one.
    if (this.lease.unknownMembers() > 0) return false;
    const others = this.#otherComputers();
    if (holder !== undefined && !others.some((d) => d.id === holder)) return false;
    const up = new Set(this.#o.transport.links().filter((l) => l.up).map((l) => l.peer));
    return others.every((d) => {
      const since = this.#upSince.get(d.id);
      // Up without a break since before the deadline, and heard from lately (not just a link not yet seen to drop).
      return up.has(d.id) && since !== undefined && since < deadline && (this.#o.transport.recentlyHeard?.(d.id) ?? true);
    });
  }

  /** The OS reported a wake (or the core noticed one): act on nothing until a renew, and re-dial everything. */
  wake(): void {
    this.#yieldedAt = undefined;
    this.lease.wake();
    this.#o.transport.networkChanged();
    this.#lastRenew = Number.NEGATIVE_INFINITY;
    this.#lastRead = Number.NEGATIVE_INFINITY;
    this.#kick();
  }

  /** A peer named this epoch (its hello, or an announcement): a claim of a later lease. The lease holds it open
   *  until the service settles it (lease.ts canAct); this computer passes it on, a few a second from each peer, so a
   *  computer the new holder never paired with hears it too, and reads the record so the service's answer settles it:
   *  at once, or after half the lease's claim-answer time when it read lately (checks 6 and 7, L11). */
  peerEpoch(epoch: number, scope?: string, from?: string): void {
    if (!this.lease.peerEpoch(epoch, scope, from)) return;
    if (from === undefined || this.#passToken(from)) this.#passOn(scope ?? this.lease.scopeId(), epoch, from);
    if (this.#claimReadTimer) return;
    // Often enough that a reachable service always answers a claim within the lease's `claimAnswerMs` (L8, L11).
    const every = Math.max(1, Math.floor(this.lease.claimAnswerMs / 2));
    const wait = Math.max(0, this.#claimReadAt + every - this.#o.clock.monotonic());
    if (wait === 0) this.#log(`${from ?? "a peer"} names lease epoch ${epoch}: reading the record`);
    this.#claimReadTimer = this.#o.clock.setTimeout(() => {
      this.#claimReadTimer = undefined;
      if (this.#closed || !this.lease.claimOpen()) return;
      this.#claimReadAt = this.#o.clock.monotonic();
      void this.lease.refresh().catch(() => undefined).then(() => this.#kick());
    }, wait);
  }

  /** One pass-on from `from`, a few a second at most (a token bucket per peer). */
  #passToken(from: string): boolean {
    const mono = this.#o.clock.monotonic();
    const b = this.#passBuckets.get(from) ?? { tokens: PASS_ON_BURST, at: mono };
    b.tokens = Math.min(PASS_ON_BURST, b.tokens + ((mono - b.at) / 1000) * PASS_ON_PER_SECOND);
    b.at = mono;
    this.#passBuckets.set(from, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  /** The service showed this computer a newer epoch (its own tenure, or a read or push of another's): every live link
   *  hears it, however this computer learned it (check 5, L5b and L6). */
  #announceLearned(): void {
    if (!this.lease.hasScope()) return;
    const epoch = this.lease.highestEpoch();
    if (epoch > 0) this.#passOn(this.lease.scopeId(), epoch);
  }

  /** Sends (scope, epoch) on once: exact pairs, a bounded set, so neither a loop nor a bogus epoch from a peer keeps a
   *  real one from going on (check 5, L7). */
  #passOn(scope: string, epoch: number, except?: string): void {
    const key = `${scope}@${epoch}`;
    if (this.#passed.has(key)) return;
    this.#passed.add(key);
    if (this.#passed.size > PASSED_ON_MAX) this.#passed.delete(this.#passed.values().next().value!);
    this.#sendEpoch(scope, epoch, except);
  }

  #sendEpoch(scope: string, epoch: number, except?: string): void {
    for (const l of this.#o.transport.links()) {
      if (l.up && l.peer !== except && this.#isComputer(l.peer)) this.#notify(l.peer, LEASE_LINK.epoch, { scope, epoch });
    }
  }

  /** Whether the user's choice of this computer can move the lease here now. Changes nothing: when it can't, it throws
   *  the sentence the person reads where they made the choice, saying why and what to do (`main.set` calls it before
   *  any card opens; `chooseSelf` again, for a change in between). `as`: this computer's name, when the choice was made
   *  on another computer (the sentence is read there, so it names this one); "this computer" otherwise. */
  async checkChooseSelf(as?: string): Promise<void> {
    const who = as === undefined ? { Subject: "This environment", subject: "this environment", it: "it" } : { Subject: as, subject: as, it: as };
    // Chosen the moment it was paired: its group comes with the end of that pairing.
    if (!this.lease.hasScope()) await this.#o.paired?.().catch(() => undefined);
    if (!this.lease.hasScope()) {
      // No account and no group: a lease held here would be this computer's own. Beside a linked computer on a lease
      // record (an account's or a group's), it would run the bots a second time.
      const beside = [...this.#peerScopes.entries()].filter(([p]) => this.#linkUp(p) && this.#isComputer(p));
      if (beside.length === 0) return;
      const [peer, scope] = beside[0]!;
      const x = this.#nameOf(peer);
      const on = scope === "account" ? "its account's lease" : "the lease of its group";
      throw new ContractError("refused", `${who.Subject} can't become the main environment: ${who.it} has no account and no group with ${x}, and ${x} is on ${on}. Sign ${who.subject} in to the same account as ${x}.`);
    }
    await this.lease.refresh().catch(() => undefined);
    // A record this computer doesn't vote in yet: it can lead a new one, but not past a holder that can't be asked to let go,
    // or the bots would run in both places.
    const rec = this.lease.known();
    const runs = rec.holderRaw !== null && rec.expiresAt !== null && this.#o.clock.now() < rec.expiresAt && rec.holder !== this.#o.self;
    if (this.#o.lead !== undefined && runs && !this.lease.votes(this.#o.clock.now()) && (rec.holder === null || !this.#linkUp(rec.holder))) {
      const holder = rec.holder === null ? "Another of your environments" : this.#nameOf(rec.holder);
      throw new ContractError("offline", `${holder} runs your bots and can't be reached now. Choose ${who.subject} when it is on.`);
    }
    // The lease moves only through its record at the handshake: out of reach, nothing can move it here now.
    if (this.lease.reachable || this.#holdsLive()) return;
    const k = this.lease.known();
    const live = k.holderRaw !== null && k.expiresAt !== null && this.#o.clock.now() < k.expiresAt;
    // Said only from a record still live here, and only as what it last showed.
    const was = live && k.holder !== null && k.holder !== this.#o.self ? ` ${this.#nameOf(k.holder)} was holding the lease.` : "";
    throw new ContractError("offline", `Your bots are paused: ${who.subject} can't reach ${this.#otherNames()}, or the MOSS service that says which environment runs them. They start again as soon as it reaches either.`);
  }

  /** The user made this computer the main one (`main.set` here). When the lease can't move here, it says so and why
   *  (`checkChooseSelf`), and nothing changes: not the lease, and not the main computer the others know. */
  async chooseSelf(): Promise<LeaseState> {
    await this.checkChooseSelf();
    // The computer that was the person's choice until now: if it is linked, it is taken to be running the bots.
    const before = this.choice.chosen() ? this.choice.current() : null;
    const rec = await this.choice.chooseSelf(this.#o.clock.now());
    // The person's choice is no automatic start: it beats one, and is never settled by one.
    this.#autoSince = undefined;
    for (const l of this.#o.transport.links()) if (l.up) this.#announceTo(l.peer, rec.at);
    // A hand-back to the main this computer had before (one chosen automatically, or by another computer) may be on its
    // way: it stops at once if it hasn't released yet (#handBackTo), and if it has, the lease is taken back below.
    if (this.#handingBack) await this.#handingBack.catch(() => undefined);
    if (this.lease.hasScope()) await this.lease.refresh().catch(() => undefined);
    const k = this.lease.known();
    const live = k.holderRaw !== null && k.expiresAt !== null && this.#o.clock.now() < k.expiresAt;
    if (live && k.holder !== this.#o.self) {
      const holder = k.holder;
      if (holder && this.#linkUp(holder)) {
        // Between turns: the holder hands back and tells this computer to take it.
        try {
          const link = await this.#o.transport.connect(holder);
          const r = await link.request<{ ok?: boolean }>(LEASE_LINK.handBack, { at: rec.at }, { timeoutMs: 10_000 });
          if (r?.ok) return this.lease.state();
        } catch {
          // Not reached after all: the user's choice takes it.
        }
      }
      await this.#leadIfNeeded();
      // The holder may have let go before it was asked (it hears the choice too), and this environment holds it by now.
      await this.lease.refresh().catch(() => undefined);
      if (this.lease.holds()) return this.lease.state();
      return this.lease.takeOver();
    }
    if (!this.lease.hasScope() && !this.lease.holds() && this.#canRun !== undefined && !this.#canRun() && this.#otherComputers().some((d) => this.#linkUp(d.id))) {
      // With no handshake and this computer's bot side not up yet: the choice is kept, and the bots move by themselves when it can run them (the
      // holder is told the choice, asks again every few seconds whether this computer is ready, and hands them over); taking them here first would
      // run them in two places. The press says so.
      this.#kick();
      const holder = this.#holderName();
      this.#raiseWaiting(this.#nameOf(this.#o.self));
      throw new ContractError("refused", `${this.#nameOf(this.#o.self)} can't run your bots yet, so they stay on ${holder}. They move when it can.`);
    }
    if (!this.lease.hasScope() && !this.lease.holds() && this.#linkedRunnerKnown(before)) {
      // With no handshake, a linked computer is running the bots: this computer does NOT start them while that one still does. The claim (above) tells it;
      // it asks whether this computer is ready, lets go and says `link.lease.take`, and then this computer takes them. The press waits for that, for at most
      // `MAKE_MAIN_WAIT_MS`: if the other computer is still running them then (a turn that lasts), the choice is kept, they stay there, and the press says so.
      // If its link drops meanwhile, this computer decides as for any lost peer (it takes them). An older computer that stops on the claim and says nothing
      // is not waited for beyond the nudge wait.
      const holder = this.#holderName();
      const t0 = this.#o.clock.monotonic();
      this.#chosenWaitUntil = t0 + (this.#o.nudgeWaitMs ?? 2_000);
      this.#kick();
      const max = this.#o.makeMainWaitMs ?? MAKE_MAIN_WAIT_MS;
      while (this.#o.clock.monotonic() - t0 < max && !this.#closed) {
        if (this.lease.holds()) return this.lease.state();
        if (!this.#linkedRunnerKnown(before)) break;
        await new Promise<void>((resolve) => this.#o.clock.setTimeout(resolve, 50));
      }
      if (this.lease.holds()) return this.lease.state();
      if (this.#linkedRunnerKnown(before)) {
        throw new ContractError("refused", `Your bots are still running on ${holder}, so they stay there for now. Your choice is kept: they move when the turn there ends.`);
      }
    }
    if (!live || k.holder !== this.#o.self) {
      try {
        await this.#leadIfNeeded();
        // With no handshake to ask, the user's own choice is the takeover (lease.ts).
        const state = await this.lease.acquire(this.lease.hasScope() ? {} : { byUser: true });
        // Told to the linked computers, so one that is then asked to take them over knows these are running here and waits for the hand-over.
        for (const l of this.#o.transport.links()) if (l.up) this.#announceHolding(l.peer);
        return state;
      } catch (err) {
        if (!isContractError(err, "not_main")) throw err;
        return this.lease.takeOver();
      }
    }
    return this.lease.state();
  }

  /** Hand over and quit, or a laptop main about to sleep: the lease goes at once to a computer that is on (the main
   *  first), which is told to take it. With none on, this computer keeps it and the bots stay here. */
  async handOver(): Promise<{ to: string | null }> {
    if (!this.lease.holds()) return { to: null };
    const up = new Set(this.#o.transport.links().filter((l) => l.up).map((l) => l.peer));
    // Only to a computer that may take it: in a group, one that votes (a non-voter would be refused the lease).
    const now = this.#o.clock.now();
    const others = this.#otherComputers().filter((d) => up.has(d.id) && this.lease.votes(now, d.id)).map((d) => d.id).sort();
    if (others.length === 0) return { to: null };
    const main = this.choice.current();
    const to = main !== null && others.includes(main) ? main : others[0]!;
    this.#yieldedAt = this.#o.clock.monotonic();
    this.lease.setHandingOver(true);
    try {
      await this.lease.release();
    } finally {
      this.lease.setHandingOver(false);
    }
    this.#notify(to, LEASE_LINK.take);
    this.#log(`handed the lease over to ${to}`);
    return { to };
  }

  close(): void {
    this.#closed = true;
    if (this.#timer) this.#o.clock.clearTimeout(this.#timer);
    if (this.#claimReadTimer) this.#o.clock.clearTimeout(this.#claimReadTimer);
    for (const off of this.#offs.splice(0)) off();
    this.lease.close();
  }

  // ---- the loop ----

  #kick(delay = 0): void {
    if (this.#closed) return;
    if (this.#running) {
      this.#again = true;
      return;
    }
    if (this.#timer) this.#o.clock.clearTimeout(this.#timer);
    this.#timer = this.#o.clock.setTimeout(() => void this.#run(), delay);
  }

  async #run(): Promise<void> {
    if (this.#closed || this.#running) return;
    this.#running = true;
    let next: number;
    try {
      next = await this.#step();
    } catch (err) {
      this.#log(`the lease's step failed: ${err instanceof Error ? err.message : String(err)}`);
      next = this.#retryMs;
    } finally {
      this.#running = false;
    }
    if (this.#closed) return;
    if (this.#again) {
      this.#again = false;
      next = 0;
    }
    if (this.#timer) this.#o.clock.clearTimeout(this.#timer);
    this.#timer = this.#o.clock.setTimeout(() => void this.#run(), Math.max(0, next));
  }

  get #renewEvery(): number {
    return this.#o.renewEveryMs ?? Math.floor(this.lease.ttlMs / 3);
  }

  get #retryMs(): number {
    return this.#o.retryMs ?? 2_000;
  }

  #forgetHandOver(): void {
    this.#askedBy.clear();
    this.#takeSpent();
    this.#handedTo = undefined;
  }

  /** One pass with no handshake to ask (no account, no account-less pair record): a lone computer is the main by itself. Beside other paired
   *  computers, the one the person chose (or the automatic one, `choice.current()`) starts the bots by itself, so a restart, an update or a
   *  reboot of the main computer needs nothing pressed. It waits `NO_SCOPE_GRACE_MS` after it started so a linked computer's later claim
   *  (the person made that one the main while this was down: a newer `at`, `choice.acceptClaim`) arrives first, and then it keeps the bots;
   *  a computer that can't be reached in that time doesn't hold this one back, and if the two disagree later the newer choice wins (the
   *  claim moves `choice.current()`, and this computer lets go below). Nothing is stored beyond `<home>/lease/main.json`, which the choice already keeps. */
  async #stepWithoutScope(): Promise<number> {
    const lease = this.lease;
    const others = this.#otherComputers();
    const readEvery = this.#o.readEveryMs ?? 15_000;
    if (!lease.holds()) this.#autoSince = undefined;
    if (this.#handedTo !== undefined && !lease.holds()) {
      const wait = await this.#watchHandOver();
      if (wait !== undefined) return wait;
    }
    // Holding them: no computer is deciding to hand them over to this one any more, and a take that came is spent. (Left over, either would block or skip
    // the wait the next time this computer has to start them.)
    if (lease.holds()) this.#forgetHandOver();
    // The chosen computer holds the bots: what the person was told it waited for is over.
    if (lease.holds() && this.choice.current() === this.#o.self) this.#clearWaiting();
    if (!lease.holds()) {
      let took = false;
      if (others.length === 0) took = await lease.acquire({ byUser: true }).then(() => true, () => false);
      else if (this.choice.expected() === this.#o.self) {
        // A computer that asked this one whether it can run the bots holds them now: they are not started a second time here until it has let go
        // and said so (`link.lease.take`) or its link is gone.
        const taking = this.#takeNow;
        if (!taking && (this.#holderAsking() || this.#o.clock.monotonic() < this.#chosenWaitUntil)) return Math.min(readEvery, 500);
        // Nor are they started by a computer whose own bot side can't run them yet: it takes them when it can.
        if (this.#canRun !== undefined && !this.#canRun()) return Math.min(readEvery, 1_000);
        const grace = this.#o.noScopeGraceMs ?? NO_SCOPE_GRACE_MS;
        const waited = this.#o.clock.monotonic() - this.#startedAt;
        if (waited < grace) return Math.min(readEvery, grace - waited + 50);
        this.#log("no handshake to ask, and this environment is where the bots run (the person's choice, else where they ran last, else the automatic main): it starts them by itself");
        this.#takeSpent();
        took = await lease.acquire({ byUser: true }).then(() => true, () => false);
      }
      // An automatic start (the person chose nothing here): told to the linked computers, which keep the earlier start.
      if (took && !this.choice.chosen()) {
        this.#autoSince = this.#o.clock.now();
        for (const l of this.#o.transport.links()) if (l.up) this.#announceRunnerTo(l.peer);
      }
      // The chosen computer that took the bots says so, to the one that handed them over (it waits to hear).
      if (took && this.choice.chosen()) for (const l of this.#o.transport.links()) if (l.up) this.#announceHolding(l.peer);
    } else if (others.length > 0 && this.choice.chosen() && this.choice.current() !== this.#o.self && !this.#handingBack) {
      // Another computer's later choice (its claim reached this one): it keeps the bots once it says it can run them; a choice alone moves nothing.
      const to = this.choice.current()!;
      const ready = await this.#peerReady(to);
      if (ready === "no") {
        // Asked again soon, so a bot side that comes up late is handed them without waiting a whole pass.
        this.#log(`${to} was made the main later, but it hasn't said it can run the bots: this environment keeps them`);
        if (ready === "no") this.#raiseWaiting(this.#nameOf(to));
        return Math.min(readEvery, 2_000);
      }
      this.#log(`${to} was made the main later: this environment lets the bots go to it`);
      await this.#letGo(to);
      this.#clearWaiting();
      // Told so, it starts them at once (it waited for this one to let go).
      if (!this.lease.holds()) this.#notify(to, LEASE_LINK.take);
    }
    return readEvery;
  }

  /** The other paired computer's name, or "your other computers", for the sentence a refused choice reads. */
  #otherNames(): string {
    const names = this.#otherComputers().map((d) => this.#nameOf(d.id));
    return names.length === 1 ? names[0]! : "your other environments";
  }

  /** The name of the computer that holds the bots now, as far as this one knows: the last runner, else the one other computer. */
  #holderName(): string {
    const last = this.choice.lastRunner();
    if (last !== undefined && last !== this.#o.self) return this.#nameOf(last);
    const others = this.#otherComputers();
    return others.length === 1 ? this.#nameOf(others[0]!.id) : "your other environments";
  }

  /** Asks a linked computer whether its bot side can run the bots now (`link.lease.ready`). "yes" and "no" are its answer; "older" is a computer with no
   *  such method at all (a much older MOSS: it claims the main only when the person pressed Make main there, and starts the bots itself). A timeout, a
   *  dropped link or any other error is "no": nothing moves on silence. While it asks, this computer is remembered as the one that holds them
   *  (the receiver waits for the hand-over, see `#askedBy`). */
  async #peerReady(peer: string): Promise<"yes" | "no" | "older"> {
    if (!this.#linkUp(peer)) return "no";
    try {
      const link = await this.#o.transport.connect(peer);
      const r = await link.request<{ ready?: boolean }>(LEASE_LINK.ready, { scope: this.lease.hasScope() ? this.lease.scopeId() : "local" }, { timeoutMs: this.#o.reachTimeoutMs ?? 10_000 });
      return r?.ready === true ? "yes" : "no";
    } catch (e) {
      return isContractError(e, "not_found") && /serves no `link\.lease\.ready`/.test(e.message) ? "older" : "no";
    }
  }

  /** How long `peer`'s link has been up without a break (ms), or undefined while it is down. */
  linkAgeMs(peer: string): number | undefined {
    const since = this.#upSince.get(peer);
    return since === undefined ? undefined : this.#o.clock.monotonic() - since;
  }

  /** Whether a linked computer is known to run the bots now: one that announced it (`link.lease.runner`), the computer chosen until now (`before`), or the last runner, when it is linked. */
  #linkedRunnerKnown(before: string | null = null): boolean {
    for (const peer of this.#peerStarts.keys()) if (this.#linkUp(peer)) return true;
    if (before !== null && before !== this.#o.self && this.#linkUp(before)) return true;
    const last = this.choice.lastRunner();
    return last !== undefined && last !== this.#o.self && this.#linkUp(last);
  }

  /** Whether a linked computer asked whether this one is ready lately: it holds the bots and is deciding to hand them over. */
  #holderAsking(): boolean {
    const now = this.#o.clock.monotonic();
    for (const [peer, at] of this.#askedBy) {
      if (now - at > HOLDER_ASKING_MS || !this.#linkUp(peer)) this.#askedBy.delete(peer);
    }
    return this.#askedBy.size > 0;
  }

  /** Lets the bots go to `to`: remembered as the last runner first (so this computer is not the one expected), then the hand-back, which starts no new
   *  turn here and ends each running one where it is before the lease goes. */
  async #letGo(to: string): Promise<void> {
    if (this.#lettingGo) return;
    this.#lettingGo = true;
    this.choice.noteRunner(to);
    this.lease.setHandingOver(true);
    try {
      if (this.#handBackHook) await this.#handBackHook({ to });
      else await this.lease.release();
    } catch (err) {
      this.#log(`letting the bots go failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.lease.setHandingOver(false);
      this.#lettingGo = false;
      this.#autoSince = undefined;
      // With no handshake the hand-over is watched: the computer that took them says so, or is asked (`#watchHandOver`).
      if (!this.lease.hasScope() && !this.lease.holds()) this.#handedTo = { peer: to, at: this.#o.clock.monotonic() };
    }
  }

  /** Tells a linked computer this one runs the bots by an automatic start, since when (`LEASE_LINK.runner`). */
  #announceRunnerTo(peer: string): void {
    if (this.#autoSince === undefined || !this.lease.holds() || this.lease.hasScope() || !this.#isComputer(peer) || this.#announcedTooSoon(peer)) return;
    this.#notify(peer, LEASE_LINK.runner, { startedAt: this.#autoSince, ...(this.choice.ownSince() === undefined ? {} : { since: this.choice.ownSince() }) });
  }

  /** With no handshake, after the bots were handed to a computer: until it says it runs them nothing is taken back on silence. After a while with
   *  its link up it is ASKED; only "I can't run them" gives them back to this computer, and a computer that says yes is told to take them (again).
   *  With its link down or no answer, they stay with nobody here: the bots read as paused, never run twice. Returns how long to wait, or undefined. */
  async #watchHandOver(): Promise<number | undefined> {
    const h = this.#handedTo!;
    const confirmMs = this.#o.handOverConfirmMs ?? HANDOVER_CONFIRM_MS;
    const waited = this.#o.clock.monotonic() - h.at;
    if (waited < confirmMs) return Math.min(this.#o.readEveryMs ?? 15_000, confirmMs - waited + 50);
    if (!this.#linkUp(h.peer)) return undefined;
    const r = await this.#peerReady(h.peer);
    if (this.#handedTo !== h) return undefined;
    if (r === "yes") {
      this.#notify(h.peer, LEASE_LINK.take);
      h.at = this.#o.clock.monotonic();
      return Math.min(this.#o.readEveryMs ?? 15_000, 2_000);
    }
    if (r === "no") {
      this.#log(`${h.peer} says it can't run the bots: this environment takes them back`);
      this.#handedTo = undefined;
      await this.lease.acquire({ byUser: true }).catch(() => undefined);
      return undefined;
    }
    // "older" never announces itself, and "silent" is no answer: nothing is taken back.
    if (r === "older") this.#handedTo = undefined;
    return undefined;
  }

  /** Whether the bots were handed to a computer that hasn't said it runs them, for longer than the wait: they run nowhere until it does. */
  handOverUnconfirmed(): boolean {
    const h = this.#handedTo;
    return h !== undefined && !this.lease.holds() && this.#o.clock.monotonic() - h.at >= (this.#o.handOverConfirmMs ?? HANDOVER_CONFIRM_MS);
  }

  /** At most one runner announcement to a computer per `ANNOUNCE_GAP_MS`, so two computers that both hold the bots can't answer each other without end. */
  #announcedTooSoon(peer: string): boolean {
    const now = this.#o.clock.monotonic();
    const last = this.#lastAnnounced.get(peer);
    if (last !== undefined && now - last < ANNOUNCE_GAP_MS) return true;
    this.#lastAnnounced.set(peer, now);
    return false;
  }

  /** Tells a linked computer this one runs the bots now, however it came to (an automatic start, or the person's choice). */
  #announceHeld(peer: string): void {
    if (this.#autoSince !== undefined) this.#announceRunnerTo(peer);
    else this.#announceHolding(peer);
  }

  /** Tells a linked computer this one runs the bots on the person's choice (no handshake), so a computer that is then asked to take them over knows
   *  they are running here and waits for the hand-over. It settles nothing: a start by choice is never compared. */
  #announceHolding(peer: string): void {
    if (!this.lease.holds() || this.lease.hasScope() || !this.choice.chosen() || !this.#isComputer(peer) || this.#announcedTooSoon(peer)) return;
    this.#notify(peer, LEASE_LINK.runner, { startedAt: this.#o.clock.now(), ...(this.choice.ownSince() === undefined ? {} : { since: this.choice.ownSince() }) });
  }

  /** A linked computer says it runs the bots by an automatic start since `startedAt`. Compared here and stored nowhere but the last runner. */
  #onRunner(from: string, startedAt: unknown, theirSince?: unknown): void {
    if (!this.#isComputer(from) || this.lease.hasScope() || typeof startedAt !== "number" || !Number.isFinite(startedAt)) return;
    // The computer the bots were handed to says it runs them: the hand-over is done.
    if (this.#handedTo?.peer === from) {
      this.#handedTo = undefined;
      this.choice.noteRunner(from);
    }
    // A person's choice, held here or made anywhere, is not for an automatic start to settle.
    if (this.choice.chosen()) return;
    if (this.lease.holds() && this.#autoSince !== undefined) {
      // Already letting them go: what the other says now changes nothing, and answering it would only set two announcements going back and forth.
      if (this.#lettingGo) return;
      const mine = this.#autoSince;
      // An exact tie is decided on what each computer says about ITSELF (the date it announces and its id), the same two inputs on both sides,
      // so one keeps them and the other lets go, never both or neither.
      if (startedAt < mine || (startedAt === mine && MainChoice.ranksBeforeAnnounced({ id: from, since: theirSince }, { id: this.#o.self, since: this.choice.ownSince() }))) {
        // It lets them go only to a computer that says it can run them (`link.lease.ready`): an earlier start that can't is no keeper.
        void this.#peerReady(from).then(async (ready) => {
          if (ready === "no" || !this.lease.holds()) {
            if (ready === "no") this.#log(`${from} has run the bots longer but hasn't said it can run them: this environment keeps them`);
            return;
          }
          this.#log(`${from} has run the bots longer: this environment lets them go to it`);
          await this.#letGo(from);
          this.#kick();
        });
      } else this.#announceRunnerTo(from);
      return;
    }
    // Not running them here: they run there, which is where they start again after a restart.
    if (!this.lease.holds()) {
      // The keeper among every computer that said so (a third computer hears each one): the earliest start, a tie to the lower device id.
      this.#peerStarts.set(from, startedAt);
      if (typeof theirSince === "number") this.#peerSince.set(from, theirSince); else this.#peerSince.delete(from);
      const keeper = [...this.#peerStarts.entries()].sort((a, b) => a[1] - b[1] || (MainChoice.ranksBeforeAnnounced({ id: a[0], since: this.#peerSince.get(a[0]) }, { id: b[0], since: this.#peerSince.get(b[0]) }) ? -1 : 1))[0]![0];
      this.choice.noteRunner(keeper);
      this.#kick();
    }
  }

  /** One pass; how long until the next. */
  async #step(): Promise<number> {
    const mono = this.#o.clock.monotonic();
    const lease = this.lease;
    if (this.#closed) return this.#renewEvery;

    // With no handshake to ask: a lone computer is the main by itself, the user's own takeover (lease.ts).
    if (!this.#hasScope()) return this.#stepWithoutScope();

    if (lease.holds()) {
      if (mono - this.#lastRenew >= this.#renewEvery || !lease.canAct()) {
        try {
          await lease.renew();
          this.#lastRenew = mono;
        } catch (err) {
          if (isContractError(err, "offline")) return this.#retryMs;
          if (isContractError(err, "not_main")) {
            // Refused: another computer holds it, or it lapsed while this one acted on through an exception. Only a
            // record that lapsed under this computer is taken again: one released (a hand-over or a hand-back that
            // raced this renew) went to another computer, and taking it back would bounce the bots between the two.
            const k = lease.known();
            const lapsedHere = k.holder === this.#o.self && k.expiresAt !== null && this.#o.clock.now() >= k.expiresAt;
            if (lapsedHere && this.#yieldedAt === undefined && this.#handingBack === undefined) {
              await lease.acquire().then(() => (this.#lastRenew = mono)).catch(() => undefined);
            }
          } else throw err;
        }
      }
      if (lease.holds()) {
        if (lease.canAct()) this.#takeSpent();
        await this.#maybeHandBack();
        return this.#renewEvery;
      }
    }

    // Not the holder.
    const takes = this.#takes;
    if (mono - this.#lastRead >= (this.#o.readEveryMs ?? 15_000) || this.#takeNow || this.#due()) {
      try {
        await lease.refresh();
        this.#lastRead = mono;
      } catch {
        return this.#retryMs;
      }
    }
    const k = lease.known();
    const now = this.#o.clock.now();
    const live = k.holderRaw !== null && k.expiresAt !== null && now < k.expiresAt;
    if (live) {
      // Asked to take it while the record was being read: the answer may be from before the other one let go. Read again, the word kept.
      if (this.#takes !== takes) return 0;
      this.#takeSpent();
      if (this.choice.isSelf() && k.holder !== null && k.holder !== this.#o.self) this.#askBack(k.holder, k.epoch);
      // Read again as it's due to run out.
      return Math.min(this.#o.readEveryMs ?? 15_000, Math.max(250, k.expiresAt! - now + 250));
    }
    await this.#considerTakeover(k.holder);
    return lease.holds() ? this.#renewEvery : (this.#o.readEveryMs ?? 15_000);
  }

  /** Whether the known record is due to run out now. */
  #due(): boolean {
    const k = this.lease.known();
    return k.expiresAt !== null && this.#o.clock.now() >= k.expiresAt;
  }

  async #considerTakeover(lastHolder: string | null): Promise<void> {
    const lease = this.lease;
    const takeNow = this.#takeNow;
    const takeFrom = [...this.#takeFrom];
    this.#takeSpent();
    // A nudge takes at once only when it comes from the last holder itself (a hand-over or a hand-back), or over a record nobody has held yet. Over a
    // lapsed record from anyone else, the last holder may still be acting, cut off from the handshake: the usual checks run first (check 4, L4).
    const k = lease.known();
    const letGo = k.holderRaw === null && k.epoch > 0;
    // The holder is known from the record it was read in, or it is the main one the person chose: that one only ever asks another to take what it let go,
    // and may have held it too shortly to be read here.
    const fromHolder = takeFrom.some((from) => lease.heldLast(from) || (letGo && this.choice.chosen() && from === this.choice.current()));
    const asked = takeNow && (fromHolder || (k.holderRaw === null && !letGo));
    if (this.#yieldedAt !== undefined) {
      // Handed over: the bots went to another computer. Only if none took them in two leases' time does this one.
      if (this.#o.clock.monotonic() - this.#yieldedAt < 2 * lease.ttlMs) {
        if (takeNow) this.#log("asked to take the lease, but this environment just handed it over");
        return;
      }
      this.#yieldedAt = undefined;
    }
    if (this.choice.isSelf() || asked || (takeNow && letGo)) {
      // Let go of, not lapsed: it is on its way to the environment it was handed to. One the holder didn't ask gives that one a moment to have it: this
      // one, or the one that nudged it, may not have heard yet whom the person chose.
      if (letGo && !asked && (await this.#waitTaken(this.#o.nudgeWaitMs ?? 2_000))) return;
      if (this.#mayStartTenure()) await this.#acquire(asked ? "asked" : "the main");
      return;
    }
    const main = this.choice.current();
    if (main !== null && main !== this.#o.self && this.#linkUp(main)) {
      this.#notify(main, LEASE_LINK.take);
      if (await this.#waitTaken(this.#o.nudgeWaitMs ?? 2_000)) return;
    }
    if (lastHolder !== null && lastHolder !== this.#o.self && (await this.#reachable(lastHolder))) {
      this.#log(`the lease lapsed but ${lastHolder} answers over its link: not taking over`);
      return;
    }
    // A computer that doesn't vote in the group yet never takes it over: the service refuses it `not_voter`.
    if (!this.#mayStartTenure()) return;
    if (!(this.#o.userActive?.() ?? false)) {
      if (await this.#waitTaken(this.#o.takeoverDelayMs ?? 3_000)) return;
    }
    if (await this.#acquire("a takeover")) this.#log(`took the lease over (epoch ${lease.state().epoch})`);
  }

  /** Whether this computer may start a new tenure of the lease: its own lapsed record it takes back; any other only a
   *  computer that votes in the group (lane I's rule), and not again soon after the service said it doesn't. */
  #mayStartTenure(): boolean {
    if (this.#o.clock.monotonic() < this.#notVoterUntil) return false;
    if (this.lease.known().holder === this.#o.self) return true;
    return this.lease.votes(this.#o.clock.now()) || this.#leads();
  }

  /** Whether this computer, without a vote yet, takes the bots all the same: the person made it the main one. */
  #leads(): boolean {
    return this.#o.lead !== undefined && this.lease.hasScope() && this.choice.isSelf() && this.choice.record()?.via === "user";
  }

  async #leadIfNeeded(): Promise<void> {
    if (!this.#leads() || this.lease.votes(this.#o.clock.now()) || this.lease.known().holder === this.#o.self) return;
    await this.#o.lead!();
  }

  /** Acquires; false when refused. A `not_voter` refusal means "don't act": no new tenure is tried for a minute. */
  async #acquire(why: string): Promise<boolean> {
    try {
      await this.#leadIfNeeded();
      await this.lease.acquire();
      return true;
    } catch (e) {
      if (isContractError(e, "refused") && e.detail?.notVoter === true) {
        this.#notVoterUntil = this.#o.clock.monotonic() + NOT_VOTER_BACKOFF_MS;
        this.#log(`taking the lease (${why}): this environment doesn't vote in the group yet, so it doesn't act`);
      } else {
        // Another computer took it first, or the handshake didn't answer.
        this.#log(`taking the lease (${why}) failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      return false;
    }
  }

  /** Waits up to `ms`, reading the record at the end; true when someone holds it by then. True at once when this computer is asked to take it: the step
   *  ends, and the next one does as asked, without waiting for anybody. True too when someone had it meanwhile and let it go again (a newer epoch): that is
   *  on its way to another one, and the next step judges it anew. */
  async #waitTaken(ms: number): Promise<boolean> {
    const takes = this.#takes;
    const { epoch } = this.lease.known();
    await new Promise<void>((resolve) => {
      const timer = this.#o.clock.setTimeout(resolve, ms);
      this.#askedNow = () => { this.#o.clock.clearTimeout(timer); resolve(); };
    });
    this.#askedNow = undefined;
    if (this.#closed || this.#takes !== takes) return true;
    try {
      await this.lease.refresh();
    } catch {
      return false;
    }
    const k = this.lease.known();
    if (k.holderRaw !== null && k.expiresAt !== null && this.#o.clock.now() < k.expiresAt) return true;
    if (k.epoch === epoch) return false;
    this.#kick();
    return true;
  }

  /** The holder isn't the main and the main is back: hand the bots back between turns, if the main can take them. */
  async #maybeHandBack(): Promise<void> {
    const main = this.choice.current();
    if (main === null || main === this.#o.self || !this.#linkUp(main) || this.#handingBack) return;
    if (this.#o.clock.monotonic() - this.#handBackTriedAt < 30_000) return;
    void this.#handBackTo(main);
  }

  /** A word to take the lease is over once this computer has it, and once it lets it go. The word is said twice for one hand-over, and the second can come
   *  while the lease is being taken: kept, it had this computer take the lease straight back from the one it had just handed the bots to. */
  #takeSpent(): void {
    this.#takeNow = false;
    this.#takeFrom.clear();
  }

  #handBackTo(main: string): Promise<void> {
    if (this.#handingBack) return this.#handingBack;
    this.#handBackTriedAt = this.#o.clock.monotonic();
    this.#handingBack = (async () => {
      try {
        const link = await this.#o.transport.connect(main);
        const r = await link.request<{ ready?: boolean }>(LEASE_LINK.ready, { scope: this.lease.scopeId() }, { timeoutMs: 10_000 });
        if (!r?.ready) return;
        await this.choice.made();
        // While it asked, the user may have made this computer the main (chooseSelf), or another computer: the bots
        // stay here unless `main` is still the main, so a choice made meanwhile never sends them away.
        if (this.choice.current() !== main || !this.lease.holds()) {
          this.#log(`not handing the bots back to ${main}: ${this.choice.current() === this.#o.self ? "this environment is the main now" : "the main changed"}`);
          // Another was chosen meanwhile. Its own ask was answered by this hand-back, which goes nowhere: it is its turn now, not after the pause between tries.
          this.#handBackTriedAt = Number.NEGATIVE_INFINITY;
          return;
        }
        // A word from before this one lets go is not about what it lets go of now: `main` may have said it when it took this one for the main one.
        this.#takeSpent();
        this.lease.setHandingOver(true);
        if (this.#handBackHook) await this.#handBackHook();
        else await this.lease.release();
        this.lease.setHandingOver(false);
        if (!this.lease.holds()) {
          this.#takeSpent();
          this.#notify(main, LEASE_LINK.take);
          this.#log(`handed the bots back to ${main}`);
        }
      } catch (err) {
        this.lease.setHandingOver(false);
        this.#log(`handing the bots back to ${main} failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        this.#handingBack = undefined;
        this.#kick();
      }
    })();
    return this.#handingBack;
  }

  /** This computer is the main and another holds the lease: ask it, once per holder and epoch, to hand back. Not waited for: the holder may let go and say
   *  so (`link.lease.take`) before its answer is here, and the loop has to hear that. */
  #askBack(holder: string, epoch: number): void {
    const key = `${holder}@${epoch}`;
    if (this.#askedBack === key || !this.#linkUp(holder)) return;
    this.#askedBack = key;
    // (Unanswered: it hands back by itself when it sees this computer's link, `#maybeHandBack`.)
    void this.#o.transport.connect(holder).then((link) => link.request(LEASE_LINK.handBack, {}, { timeoutMs: 10_000 })).catch(() => undefined);
  }

  // ---- helpers ----

  #hasScope(): boolean {
    return this.lease.hasScope();
  }

  /** Whether this computer holds the lease by a record that hasn't run out (or one held here alone). */
  #holdsLive(): boolean {
    if (!this.lease.holds()) return false;
    const k = this.lease.known();
    return !this.lease.hasScope() || (k.expiresAt !== null && this.#o.clock.now() < k.expiresAt);
  }

  /** A computer's name, for what the person reads. */
  #nameOf(id: string): string {
    return this.#o.registry.get(id)?.name ?? "another environment";
  }

  /** Tells a linked computer the lease record this computer is on and its newest epoch there (when it has one). */
  #announceEpochTo(peer: string): void {
    if (!this.lease.hasScope() || !this.#isComputer(peer)) return;
    const epoch = this.lease.highestEpoch();
    if (epoch > 0) this.#notify(peer, LEASE_LINK.epoch, { scope: this.lease.scopeId(), epoch });
  }

  #isComputer(id: string): boolean {
    const d = this.#o.registry.get(id);
    return d !== undefined && d.runsCore && d.revokedAt === undefined && id !== this.#o.self;
  }

  #otherComputers(): DeviceRecord[] {
    return this.#o.registry.list().filter((d) => d.runsCore && d.revokedAt === undefined && d.id !== this.#o.self);
  }

  #linkUp(peer: string): boolean {
    return this.#o.transport.links().some((l) => l.peer === peer && l.up);
  }

  /** Whether `peer` answers over its link within the reach timeout: every path the link has, relays included. */
  async #reachable(peer: string): Promise<boolean> {
    if (this.#linkUp(peer)) return true;
    const abort = new AbortController();
    const timer = this.#o.clock.setTimeout(() => abort.abort(), this.#o.reachTimeoutMs ?? 3_000);
    try {
      await this.#o.transport.connect(peer, { signal: abort.signal });
      return true;
    } catch {
      return false;
    } finally {
      this.#o.clock.clearTimeout(timer);
    }
  }

  #notify(peer: string, method: string, params: unknown = {}): void {
    void this.#o.transport.connect(peer).then((l) => l.notify(method, params)).catch(() => undefined);
  }

  /** Tells a peer this computer is the main the user chose, when it is. */
  #announceTo(peer: string, at?: number): void {
    const r = this.choice.record();
    if (!r || r.via !== "user" || r.device !== this.#o.self || !this.#isComputer(peer)) return;
    this.#notify(peer, LEASE_LINK.main, { at: at ?? r.at });
  }

  #log(line: string): void {
    this.#o.log?.(`[lease] ${line}`);
  }
}
