// The main computer on this daemon, put together (plan §4 H, M2): the main choice, the lease over the handshake's
// record for this device's scope, the coordinator that renews, takes over and hands back, and the core's own wake
// watch. Lane C's daemon builds one beside the links (`startDeviceLinks` does it), and lane D's bot side reads it
// through its `LeaseMainComputer` (`lease` and `computerOf`), handing its `BotService.handBack` back with
// `setHandBack`.
import type { Clock } from "../contracts/clock";
import type { Unsubscribe } from "../contracts/common";
import type { DeviceRecord } from "../contracts/device-registry";
import type { LinkTransport } from "../contracts/link-transport";
import { machineClocks, watchSleep } from "./boot-clock";
import { LeaseCoordinator, type LeaseCoordinatorOptions } from "./coordinator";
import { MainLease, type MainLeaseOptions } from "./lease";
import { MainChoice } from "./main-choice";
import { osPowerKeeper, type PowerKeeper } from "./power";
import type { LeaseScope } from "./scope";

export interface MainComputerOptions {
  home: string;
  self: string;
  registry: { list(): DeviceRecord[]; get(id: string): DeviceRecord | undefined; since?(id: string): number | undefined; watch?(fn: () => void): () => void };
  transport: LeaseCoordinatorOptions["transport"];
  clock: Clock;
  /** Where the lease is held now (the account's, or the group's); undefined with neither. */
  scope(): LeaseScope | undefined;
  /** The sleep-counting monotonic clock; the machine's boot clock by default. */
  monotonic?: () => number;
  /** Whether the core watches for wakes itself (the boot clock against the awake clock); on by default. */
  watchSleep?: boolean;
  userActive?: () => boolean;
  /** `LeaseCoordinatorOptions.paired`. */
  paired?: () => Promise<void>;
  /** `LeaseCoordinatorOptions.lead`. */
  lead?: () => Promise<void>;
  /** What keeps the machine awake while work runs; the OS's by default. */
  power?: PowerKeeper;
  log?: (line: string) => void;
  timings?: Pick<MainLeaseOptions, "ttlMs" | "marginMs" | "ttlSec"> &
    Pick<LeaseCoordinatorOptions, "renewEveryMs" | "readEveryMs" | "takeoverDelayMs" | "nudgeWaitMs" | "reachTimeoutMs" | "retryMs" | "noScopeGraceMs" | "makeMainWaitMs" | "handOverConfirmMs">;
}

export interface MainComputerHandle {
  lease: MainLease;
  choice: MainChoice;
  coordinator: LeaseCoordinator;
  /** A device's tree name (`DeviceRecord.computer`), for lane D's `LeaseMainComputer.computerOf`. */
  computerOf(device: string): string | undefined;
  /** The tree names of the other paired computers that run MOSS (the bots' pause sentence names the one other computer). */
  otherComputers(): string[];
  /** Holds the machine awake while a turn, an agent or a routine runs (lanes D and K call `hold`, §6.4 "Sleep"). */
  power: PowerKeeper;
  /** Lane D's `BotService.handBack`, once the bot service exists. */
  setHandBack(fn: ((o?: { to?: string }) => Promise<void>) | undefined): void;
  /** Whether this computer's bot side can run the bots now: what a peer's "ready" asks. */
  setCanRun(fn: (() => boolean) | undefined): void;
  /** Where the person sees that the computer they chose can't run the bots yet (raised with its name, cleared when the bots move). */
  setWaitingNotice(n: { raise(computer: string): void; clear(): void } | undefined): void;
  /** The scope changed (signed in or out, a group made or merged). */
  scopeChanged(): void;
  /** Just before an update's restart (lane M's `UpdateGate.beforeRestart`): a holder renews now, so the restart runs
   *  inside a full lease from this moment. Nothing is released and the epoch stays: an update's restart isn't Hand over
   *  and quit, and the new daemon renews the same lease. A computer that doesn't hold it does nothing. */
  beforeUpdateRestart(): Promise<void>;
  close(): void;
}

/** What the daemon's update gate takes (lane M's `UpdateGate`, #198), structurally. */
export interface UpdateRestartGate {
  beforeRestart(fn: () => Promise<void> | void): () => void;
}

export function startMainComputer(o: MainComputerOptions): MainComputerHandle {
  const choice = new MainChoice({
    home: o.home, self: o.self, devices: () => o.registry.list(),
    ...(o.registry.since ? { since: (id: string) => o.registry.since!(id) } : {}), now: () => o.clock.now(),
    linkAgeMs: (id: string) => coordinator?.linkAgeMs(id),
  });
  // A date that comes (or changes) re-reads who the automatic main is.
  const offDates = o.registry.watch?.(() => choice.datesChanged());
  let coordinator: LeaseCoordinator | undefined;
  const monotonic = o.monotonic ?? (() => machineClocks().boot());
  const lease = new MainLease({
    self: o.self, scope: o.scope, clock: o.clock, monotonic, main: () => choice.current(),
    mayOutlast: (deadline, holder) => coordinator?.mayOutlast(deadline, holder) ?? false,
    ...(o.timings?.ttlMs === undefined ? {} : { ttlMs: o.timings.ttlMs }),
    ...(o.timings?.marginMs === undefined ? {} : { marginMs: o.timings.marginMs }),
    ...(o.timings?.ttlSec === undefined ? {} : { ttlSec: o.timings.ttlSec }),
  });
  // The coordinator's own timers run on the clock it's given; durations it measures use the same sleep-counting clock.
  const clock: Clock = {
    now: () => o.clock.now(), monotonic, setTimeout: (fn, ms) => o.clock.setTimeout(fn, ms), clearTimeout: (h) => o.clock.clearTimeout(h), status: () => o.clock.status(),
  };
  coordinator = new LeaseCoordinator({
    self: o.self, lease, choice, registry: o.registry, transport: o.transport, clock,
    ...(o.userActive ? { userActive: o.userActive } : {}),
    ...(o.paired ? { paired: o.paired } : {}),
    ...(o.lead ? { lead: o.lead } : {}),
    ...(o.log ? { log: o.log } : {}),
    ...pick(o.timings ?? {}, ["renewEveryMs", "readEveryMs", "takeoverDelayMs", "nudgeWaitMs", "reachTimeoutMs", "retryMs", "noScopeGraceMs", "makeMainWaitMs", "handOverConfirmMs"]),
  });
  const offs: Unsubscribe[] = [];
  if (o.watchSleep !== false) {
    offs.push(watchSleep((ms) => {
      o.log?.(`[lease] the machine slept for ${Math.round(ms / 1000)} s`);
      coordinator!.wake();
    }));
  }
  coordinator.start();
  const c = coordinator;
  return {
    lease, choice, coordinator: c, power: o.power ?? osPowerKeeper(o.log ? { log: o.log } : {}),
    computerOf: (device) => {
      const d = o.registry.get(device);
      return d && d.revokedAt === undefined ? d.computer : undefined;
    },
    otherComputers: () => o.registry.list().filter((d) => d.id !== o.self && d.runsCore && d.revokedAt === undefined && d.computer !== undefined).map((d) => d.computer!),
    setHandBack: (fn) => c.setHandBack(fn),
    setCanRun: (fn) => c.setCanRun(fn),
    setWaitingNotice: (n) => c.setWaitingNotice(n),
    scopeChanged: () => {
      lease.scopeChanged();
      c.wake();
    },
    async beforeUpdateRestart() {
      // A lease held locally (a lone computer, no handshake) has nothing to renew; one on a record renews there.
      if (!lease.holds() || !lease.hasScope()) return;
      await lease.renew();
      o.log?.(`[lease] renewed before an update's restart (epoch ${lease.state().epoch})`);
    },
    close() {
      offDates?.();
      for (const off of offs.splice(0)) off();
      c.close();
    },
  };
}

function pick<T extends object, K extends keyof T>(o: T, keys: readonly K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {};
  for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
  return out;
}

/** The link-side transport the main computer needs. */
export type MainComputerTransport = Pick<LinkTransport, "connect" | "links" | "watch" | "handle" | "onNotify" | "networkChanged">;
