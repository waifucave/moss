// The main computer across real links (spec §6.4): computers on the in-memory wire, each with its coordinator over one
// lease record kept by the handshake's rules in memory, on real time with short leases. Takeover only after the main
// can't be reached over any link, the main taking the bots back between turns when it returns, a holder cut off from
// the handshake but linked to everyone acting on, hand-over for a quit or a sleep, the user's choice, the computer in
// use going first, and a wake.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { ContractError } from "../../contracts/common";
import { makeLinkCluster, slowDrive, type ClusterDevice } from "../../links/testing";
import { startMainComputer, type MainComputerHandle } from "../main";
import { MemoryLeaseService } from "../testing";

const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

const TIMINGS = {
  ttlMs: 900, marginMs: 150, ttlSec: 0.9, renewEveryMs: 250, readEveryMs: 250, takeoverDelayMs: 300, nudgeWaitMs: 200, reachTimeoutMs: 300, retryMs: 100,
};

interface Node {
  name: string;
  device: ClusterDevice;
  mc: MainComputerHandle;
  handBacks: number;
  active: boolean;
}

type Scope = ReturnType<MemoryLeaseService["scope"]>;

/** `scopeless`: picks, once the devices' ids are known, the computers that have no account and no group (no lease
 *  record to ask: `scope()` is undefined for them, as for such a computer in the daemon). */
async function computers(names: string[], wrap?: (name: string, scope: Scope) => Scope, pairs?: [string, string][], scopeless?: (ids: Record<string, string>) => string[], timings: Partial<typeof TIMINGS> = {}) {
  const c = await makeLinkCluster(names, { clock, transport: { failFastMs: 300, dialTimeoutMs: 500 }, ...(pairs ? { pairAll: false } : {}) });
  if (pairs) for (const [a, b] of pairs) await c.pair(a, b);
  stops.push(() => c.close());
  const service = new MemoryLeaseService(clock, { minTtlSec: 0 });
  const nodes = new Map<string, Node>();
  const none = new Set(scopeless?.(Object.fromEntries(names.map((n) => [n, c.devices.get(n)!.id]))) ?? []);
  for (const name of names) {
    const device = c.devices.get(name)!;
    const scope: Scope | undefined = none.has(name) ? undefined : wrap ? wrap(name, service.scope(device.id)) : service.scope(device.id);
    const node: Node = { name, device, handBacks: 0, active: false, mc: undefined as unknown as MainComputerHandle };
    node.mc = startMainComputer({
      home: mkdtempSync(join(tmpdir(), "moss-h-lease-")), self: device.id, registry: device.registry, transport: device.transport,
      clock, scope: () => scope, monotonic: () => performance.now(), watchSleep: false, timings: { ...TIMINGS, ...timings }, userActive: () => node.active,
      ...(process.env.LANE_H_DEBUG ? { log: (l: string) => console.log(`${Date.now() % 100000} ${name} ${l}`) } : {}),
    });
    stops.push(() => node.mc.close());
    nodes.set(name, node);
  }
  // Every computer keeps its links up, as the daemon does.
  const paired = (a: string, b: string) => !pairs || pairs.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
  for (const a of names) for (const b of names) if (a < b && paired(a, b)) await c.devices.get(a)!.transport.connect(c.devices.get(b)!.id);
  const id = (n: string) => c.devices.get(n)!.id;
  const holder = () => {
    const h = service.record.holder;
    return h === null ? null : [...nodes.values()].find((n) => n.device.id === h)!.name;
  };
  /** Cuts a computer off from everything: the links and the handshake. */
  const off = (n: string, cut = true) => {
    const k = c.devices.get(n)!.key.publicKey;
    if (cut) c.net.partition(k);
    else c.net.heal(k);
    service.cutOff(id(n), cut);
  };
  return { c, service, nodes, n: (name: string) => nodes.get(name)!, id, holder, off };
}

/** Over 20 samples, how many found more than one of `names` acting. */
async function twoActing(w: Awaited<ReturnType<typeof computers>>, names: string[]): Promise<number> {
  let two = 0;
  for (let i = 0; i < 20; i++) {
    await Bun.sleep(150);
    if (names.filter((n) => w.n(n).mc.lease.canAct()).length > 1) two++;
  }
  return two;
}

async function waitFor(cond: () => boolean, ms = 6_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

describe("the main environment", () => {
  test("the main takes the lease; another environment takes over only when the main can't be reached at all", async () => {
    const w = await computers(["Studio", "Laptop"]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    expect(w.n("Laptop").mc.lease.canAct()).toBe(false);
    // The laptop learned the main from the studio's own claim.
    await waitFor(() => w.n("Laptop").mc.choice.current() === w.id("Studio"));
    expect(w.n("Laptop").mc.lease.state().main).toBe(w.id("Studio"));

    const from = w.service.record.epoch; // (an automatic start may have come first)
    w.off("Studio");
    await waitFor(() => w.holder() === "Laptop");
    expect(w.service.record.epoch).toBe(from + 1);
    await waitFor(() => w.n("Laptop").mc.lease.canAct());
    // The studio, cut off from everything, stopped acting before its lease ran out.
    expect(w.n("Studio").mc.lease.canAct()).toBe(false);
  }, 20_000);

  test("when the main returns, the takeover environment hands the bots back between turns", async () => {
    const w = await computers(["Studio", "Laptop"]);
    let release: () => void = () => undefined;
    const turnEnded = new Promise<void>((r) => (release = r));
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.n("Laptop").mc.choice.current() === w.id("Studio") && w.holder() === "Studio");
    // Lane D's handBack: waits for the running turn to end, then gives the lease up.
    w.n("Laptop").mc.setHandBack(async () => {
      w.n("Laptop").handBacks++;
      await turnEnded;
      await w.n("Laptop").mc.lease.release();
    });
    const from = w.service.record.epoch; // (an automatic start may have come first)
    w.off("Studio");
    await waitFor(() => w.holder() === "Laptop");
    w.off("Studio", false);
    await waitFor(() => w.n("Laptop").handBacks === 1);
    // Mid-turn: the laptop still holds the lease and acts.
    expect(w.holder()).toBe("Laptop");
    expect(w.n("Laptop").mc.lease.state().state).toBe("handing-over");
    release();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    expect(w.service.record.epoch).toBe(from + 2);
    expect(w.n("Laptop").mc.lease.canAct()).toBe(false);
  }, 20_000);

  test("a main cut off from the handshake but linked to every environment acts on, and isn't taken over", async () => {
    const w = await computers(["Studio", "Laptop"]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Laptop").mc.choice.current() === w.id("Studio"));
    w.service.cutOff(w.id("Studio"));
    await Bun.sleep(TIMINGS.ttlMs * 2.5);
    // The record lapsed at the service, but the laptop reaches the studio over its link: no takeover.
    expect(w.service.record.holder).toBe(w.id("Studio"));
    expect(w.n("Studio").mc.lease.canAct()).toBe(true);
    // Once the link goes too, the studio stops, and the laptop takes over.
    w.c.net.partition(w.c.devices.get("Studio")!.key.publicKey);
    await waitFor(() => !w.n("Studio").mc.lease.canAct());
    await waitFor(() => w.holder() === "Laptop");
  }, 20_000);

  test("a group member the main can't name turns its exception off: cut off from the handshake, it stops at its deadline (check 4)", async () => {
    const w = await computers(["Studio", "Laptop"], (name, scope) => (name === "Studio" ? { ...scope, unknownMembers: () => 1 } : scope));
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    w.service.cutOff(w.id("Studio"));
    // Linked to every computer it knows, but the service lists a member it can't name, which may have taken over.
    await waitFor(() => !w.n("Studio").mc.lease.canAct(), 3 * TIMINGS.ttlMs);
  }, 20_000);

  test("Hand over and quit: the lease goes at once to an environment that is on, which takes it", async () => {
    const w = await computers(["Studio", "Laptop"]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio");
    const t0 = Date.now();
    expect(await w.n("Studio").mc.coordinator.handOver()).toEqual({ to: w.id("Laptop") });
    await waitFor(() => w.holder() === "Laptop");
    // Told to take it, the laptop didn't wait out a lapse.
    expect(Date.now() - t0).toBeLessThan(TIMINGS.ttlMs);
    expect(w.n("Studio").mc.lease.canAct()).toBe(false);
  }, 20_000);

  for (const when of ["reaches the service after the release", "is answered after the release"] as const) {
    test(`a hand-over racing the holder's renew: the renew ${when}, and the bots still go to the other environment`, async () => {
      // The renew loop's next renew is held while the hand-over releases: either it reaches the service after the
      // release (refused, the record free), or the service renews first and its answer comes after the release's.
      let hold = false;
      let held: (() => void) | undefined;
      let pending = false;
      const w = await computers(["Studio", "Laptop"], (name, scope) => name !== "Studio" ? scope : {
        ...scope,
        op: async (op, epoch, ttlSec) => {
          if (op !== "renew" || !hold) return scope.op(op, epoch, ttlSec);
          hold = false;
          pending = true;
          const gate = new Promise<void>((r) => (held = r));
          if (when === "reaches the service after the release") {
            await gate;
            return scope.op(op, epoch, ttlSec);
          }
          const answer = await scope.op(op, epoch, ttlSec);
          await gate;
          return answer;
        },
      });
      await w.n("Studio").mc.coordinator.chooseSelf();
      await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
      hold = true;
      await waitFor(() => pending);
      const since = w.service.log.length;
      expect(await w.n("Studio").mc.coordinator.handOver()).toEqual({ to: w.id("Laptop") });
      // From the hand-over on, the studio never holds it again, not even for a moment.
      let heldAgain = false;
      stops.push(w.n("Studio").mc.lease.watch(() => {
        if (w.n("Studio").mc.lease.holds()) heldAgain = true;
      }));
      held!();
      await waitFor(() => w.holder() === "Laptop");
      // And it stays there: the studio neither takes it back nor acts on.
      await Bun.sleep(TIMINGS.ttlMs);
      expect(w.holder()).toBe("Laptop");
      expect(w.n("Studio").mc.lease.canAct()).toBe(false);
      expect(w.service.log.slice(since).filter((l) => l === `${w.id("Studio")} acquire`)).toEqual([]);
      expect(heldAgain).toBe(false);
    }, 20_000);
  }

  test("L3: the old main's links come back after a takeover while the service stays out of its reach: it doesn't act on (check 3)", async () => {
    const w = await computers(["Studio", "Laptop", "Server"]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    w.off("Studio");
    await waitFor(() => w.holder() !== "Studio" && w.holder() !== null);
    const taker = w.holder()!;
    await waitFor(() => w.n(taker).mc.lease.canAct());
    // Only the links heal; the handshake stays out of the studio's reach. Links that came back after its deadline
    // don't let it act on: one of those computers took over meanwhile.
    w.c.net.heal(w.c.devices.get("Studio")!.key.publicKey);
    for (const n of ["Laptop", "Server"]) await w.c.devices.get("Studio")!.transport.connect(w.id(n)).catch(() => undefined);
    await waitFor(() => w.c.devices.get("Studio")!.transport.links().filter((l) => l.up).length === 2);
    let both = 0;
    for (let i = 0; i < 20; i++) {
      await Bun.sleep(100);
      if (w.n("Studio").mc.lease.canAct() && w.n(taker).mc.lease.canAct()) both++;
    }
    expect(both).toBe(0);
    expect(w.n("Studio").mc.lease.canAct()).toBe(false);
  }, 30_000);

  test("L4: a main cut off from the service only, linked to every environment it knows, stops once an environment it never paired with takes over (check 4)", async () => {
    // The studio and the server never paired; the laptop is paired with both.
    const w = await computers(["Studio", "Laptop", "Server"], undefined, [["Studio", "Laptop"], ["Laptop", "Server"]]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    w.service.cutOff(w.id("Studio"), true);
    await waitFor(() => w.holder() !== "Studio" && w.holder() !== null, 10_000);
    let two = 0;
    for (let i = 0; i < 20; i++) {
      await Bun.sleep(100);
      if (["Studio", "Laptop", "Server"].filter((n) => w.n(n).mc.lease.canAct()).length > 1) two++;
    }
    expect(two).toBe(0);
    expect(w.n("Studio").mc.lease.canAct()).toBe(false);
  }, 30_000);

  test("L5: down a three-hop chain, the main cut off from the service hears of the takeover (check 5)", async () => {
    const names = ["Studio", "Laptop", "Server", "Mini"];
    const w = await computers(names, undefined, [["Studio", "Laptop"], ["Laptop", "Server"], ["Server", "Mini"]]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    w.service.cutOff(w.id("Studio"), true);
    await waitFor(() => w.holder() !== "Studio" && w.holder() !== null, 10_000);
    expect(await twoActing(w, names)).toBe(0);
  }, 30_000);

  // The bots are let go before the chosen environment has taken them. Another one reads the record just then, and hasn't heard of the choice: it has no
  // link to the chosen one.
  for (const another of ["takes itself for the main one", "is asked to take them by a third that hasn't heard either"] as const) {
    test(`the bots on their way to the environment the person chose go to it, also when another ${another}`, async () => {
      let between: (() => Promise<void>) | undefined;
      const w = await computers(["Studio", "Laptop", "Server", "Mini"], (name, scope) => name !== "Laptop" ? scope : {
        ...scope,
        op: async (op, epoch, ttl) => {
          const r = await scope.op(op, epoch, ttl);
          if (op === "release") await between?.();
          return r;
        },
      }, [["Studio", "Laptop"], ["Laptop", "Server"], ["Server", "Mini"]], undefined, { nudgeWaitMs: 1_000 });
      await w.n("Laptop").mc.coordinator.chooseSelf();
      await waitFor(() => w.holder() === "Laptop" && w.n("Laptop").mc.lease.canAct());
      if (another === "takes itself for the main one") await w.n("Server").mc.choice.chooseSelf(clock.now());
      let looked = 0;
      between = async () => {
        looked++;
        if (another !== "takes itself for the main one") await (await w.c.devices.get("Mini")!.transport.connect(w.id("Server"))).notify("link.lease.take", {});
        await w.n("Server").mc.lease.refresh();
        await Bun.sleep(60); // (a request to the service may take 150 ms here)
      };
      const since = w.service.log.length;
      await w.n("Studio").mc.coordinator.chooseSelf();
      await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
      expect(looked).toBe(1);
      expect(w.service.log.slice(since).filter((l) => !l.endsWith(" renew"))).toEqual([`${w.id("Laptop")} release`, `${w.id("Studio")} acquire`]);
    }, 20_000);
  }

  /** What is asked of the service from `since` on, without the renews: where the bots went. */
  const moves = (w: Awaited<ReturnType<typeof computers>>, since: number) => w.service.log.slice(since).filter((l) => !l.endsWith(" renew"));
  const SLOW_LEASE = { ttlMs: 9_000, ttlSec: 9, nudgeWaitMs: 1_000 }; // (a request to the service may take 1.5 s here)

  test("a word to take the bots from before the environment held them doesn't count once it lets them go: they go to the one the person chose", async () => {
    // The Studio takes the Laptop for the main one and asks it to take them. The Laptop's loop is at its renew and hasn't come to that word when the
    // person chooses the Studio; it goes on right after the Laptop let go.
    let hold = false;
    let goOn: (() => void) | undefined;
    const w = await computers(["Studio", "Laptop"], (name, scope) => name !== "Laptop" ? scope : {
      ...scope,
      op: async (op, epoch, ttl) => {
        if (op === "renew" && hold) { hold = false; await new Promise<void>((r) => (goOn = r)); }
        const r = await scope.op(op, epoch, ttl);
        if (op === "release") { goOn?.(); await Bun.sleep(300); }
        return r;
      },
    }, undefined, undefined, SLOW_LEASE);
    await w.n("Laptop").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Laptop" && w.n("Laptop").mc.lease.canAct());
    hold = true;
    await waitFor(() => goOn !== undefined);
    let heard = false;
    w.c.devices.get("Laptop")!.transport.onNotify("link.lease.take", () => { heard = true; });
    await (await w.c.devices.get("Studio")!.transport.connect(w.id("Laptop"))).notify("link.lease.take", {});
    await waitFor(() => heard);
    const since = w.service.log.length;
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    expect(moves(w, since)).toEqual([`${w.id("Laptop")} release`, `${w.id("Studio")} acquire`]);
  }, 20_000);

  test("the word of one that held the bots earlier, not last, is not the holder's: they go to the one the person chose", async () => {
    let between: (() => Promise<void>) | undefined;
    const w = await computers(["Studio", "Laptop", "Server", "Mini"], (name, scope) => name !== "Laptop" ? scope : {
      ...scope,
      op: async (op, epoch, ttl) => {
        const r = await scope.op(op, epoch, ttl);
        if (op === "release") await between?.();
        return r;
      },
    }, [["Studio", "Laptop"], ["Laptop", "Server"], ["Server", "Mini"]], undefined, SLOW_LEASE);
    await w.n("Mini").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Mini" && w.n("Server").mc.lease.lastHolder() === w.id("Mini"));
    // The Server doesn't reach the service while the Laptop has them: it never reads that.
    w.service.cutOff(w.id("Server"));
    await w.n("Laptop").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Laptop" && w.n("Laptop").mc.lease.canAct() && w.n("Server").mc.choice.current() === w.id("Laptop"));
    between = async () => {
      w.service.cutOff(w.id("Server"), false);
      await (await w.c.devices.get("Mini")!.transport.connect(w.id("Server"))).notify("link.lease.take", {});
      await w.n("Server").mc.lease.refresh();
      await Bun.sleep(300);
    };
    const since = w.service.log.length;
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    expect(moves(w, since)).toEqual([`${w.id("Laptop")} release`, `${w.id("Studio")} acquire`]);
  }, 20_000);

  test("an environment that asked for the bots to be taken, held them and let them go was not asking for that: they go to the one the person chose", async () => {
    // The Server is at a read and hasn't come to the Laptop's word when the Laptop takes the bots itself; it goes on right after the Laptop let go.
    let gate: Promise<void> | undefined;
    let waiting = false;
    let goOn: () => void = () => undefined;
    const w = await computers(["Studio", "Laptop", "Server"], (name, scope) => name === "Server" ? {
      ...scope, read: async () => { if (gate) { waiting = true; await gate; } return scope.read(); },
    } : name !== "Laptop" ? scope : {
      ...scope,
      op: async (op, epoch, ttl) => {
        const r = await scope.op(op, epoch, ttl);
        if (op === "release") { gate = undefined; goOn(); await Bun.sleep(300); }
        return r;
      },
    }, [["Studio", "Laptop"], ["Laptop", "Server"]], undefined, SLOW_LEASE);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct() && w.n("Server").mc.lease.lastHolder() === w.id("Studio"));
    gate = new Promise<void>((r) => (goOn = r));
    await waitFor(() => waiting);
    await (await w.c.devices.get("Laptop")!.transport.connect(w.id("Server"))).notify("link.lease.take", {});
    await w.n("Laptop").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Laptop" && w.n("Laptop").mc.lease.canAct() && w.n("Server").mc.choice.current() === w.id("Laptop"));
    const since = w.service.log.length;
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    expect(moves(w, since)).toEqual([`${w.id("Laptop")} release`, `${w.id("Studio")} acquire`]);
  }, 20_000);

  test("a wait to take the bots over from before the environment held them ends with that: they go to the one the person chose", async () => {
    let slow = false;
    const w = await computers(["Studio", "Laptop"], (name, scope) => name !== "Studio" ? scope : {
      ...scope, op: async (op, epoch, ttl) => { if (op === "acquire" && slow) await Bun.sleep(1_300); return scope.op(op, epoch, ttl); },
    }, undefined, undefined, { ...SLOW_LEASE, nudgeWaitMs: 1_200 });
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct() && w.n("Laptop").mc.choice.current() === w.id("Studio"));
    // Let go of with no word: the Laptop asks the Studio to take them, and begins to wait.
    let asked = false;
    w.c.devices.get("Studio")!.transport.onNotify("link.lease.take", () => { asked = true; });
    await w.n("Studio").mc.lease.release();
    await w.n("Laptop").mc.lease.refresh();
    await waitFor(() => asked);
    // In that time the person chooses the Laptop, and then the Studio, which takes a while to have them.
    await w.n("Laptop").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Laptop" && w.n("Studio").mc.choice.current() === w.id("Laptop"));
    slow = true;
    const since = w.service.log.length;
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    expect(moves(w, since)).toEqual([`${w.id("Laptop")} release`, `${w.id("Studio")} acquire`]);
  }, 20_000);

  test("the person chooses another environment while the bots are on their way back to the one chosen before: they go to the new one at once", async () => {
    let asked = false;
    const w = await computers(["Studio", "Laptop", "Server"], (name, scope) => name !== "Server" ? scope : {
      ...scope, read: async () => { if (asked) await Bun.sleep(1_000); return scope.read(); }, // (asked whether it can take them, it reads the record first)
    }, undefined, undefined, { ttlMs: 9_000, ttlSec: 9 });
    await w.n("Laptop").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Laptop" && w.n("Laptop").mc.lease.canAct() && ["Studio", "Server"].every((n) => w.n(n).mc.choice.current() === w.id("Laptop")));
    asked = true;
    // The Server is the main one now, and the Laptop asks it whether it can take them.
    await w.n("Server").mc.choice.chooseSelf(clock.now());
    (await w.c.devices.get("Server")!.transport.connect(w.id("Laptop"))).notify("link.lease.main", { at: w.n("Server").mc.choice.record()!.at });
    await waitFor(() => w.n("Laptop").mc.choice.current() === w.id("Server"));
    await Bun.sleep(20);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct(), 4_000);
  }, 20_000);

  test("bots that were let go and that nobody took go to the main environment after a moment", async () => {
    const w = await computers(["Studio", "Laptop"]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Laptop").mc.choice.current() === w.id("Studio"));
    const epoch = w.service.record.epoch;
    await w.n("Studio").mc.lease.release();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    expect(w.service.record.epoch).toBe(epoch + 1);
  }, 20_000);

  test("L5b: an environment that read the new epoch from the service before the taker's word reached it passes it on (check 5)", async () => {
    let slow = false;
    const w = await computers(["Studio", "Laptop", "Server"], (name, scope) => name !== "Server" ? scope : {
      ...scope,
      // The server's acquire lands at the service, but its answer (and so its announcement) comes late.
      op: async (op, epoch, ttl) => {
        const r = await scope.op(op, epoch, ttl);
        if (op === "acquire" && slow) await Bun.sleep(1200);
        return r;
      },
    }, [["Studio", "Laptop"], ["Laptop", "Server"]]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    slow = true;
    w.service.cutOff(w.id("Studio"), true);
    await waitFor(() => w.holder() !== "Studio" && w.holder() !== null, 10_000);
    expect(await twoActing(w, ["Studio", "Laptop", "Server"])).toBe(0);
  }, 30_000);

  test("L6: an announcement lost to a dropped link still reaches the main once the link is back (check 5)", async () => {
    const names = ["Studio", "Laptop", "Server"];
    // The laptop doesn't vote yet, so the server is the one that takes over.
    const w = await computers(names, (name, scope) => (name === "Laptop" ? { ...scope, votes: () => false } : scope), [["Studio", "Laptop"], ["Laptop", "Server"]]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    const [lk, sk] = [w.c.devices.get("Laptop")!.key.publicKey, w.c.devices.get("Server")!.key.publicKey];
    w.service.cutOff(w.id("Studio"), true);
    // The laptop-server link drops just as the record lapses; the server still reaches the service and takes over.
    await waitFor(() => w.n("Server").mc.lease.known().expiresAt !== null && Date.now() >= w.n("Server").mc.lease.known().expiresAt! - 200, 10_000);
    w.c.net.partition(lk, sk);
    await waitFor(() => w.holder() !== "Studio" && w.holder() !== null, 10_000);
    await Bun.sleep(500);
    w.c.net.heal(lk, sk);
    await w.c.devices.get("Laptop")!.transport.connect(w.id("Server")).catch(() => undefined);
    expect(await twoActing(w, names)).toBe(0);
  }, 30_000);

  test("L7: a bogus epoch from a paired environment costs the main one renew, and never keeps the real takeover's word from it (check 5)", async () => {
    const names = ["Studio", "Laptop", "Server"];
    // The laptop doesn't vote yet, so the server is the one that takes over.
    const w = await computers(names, (name, scope) => (name === "Laptop" ? { ...scope, votes: () => false } : scope), [["Studio", "Laptop"], ["Laptop", "Server"]]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    const scope = w.n("Laptop").mc.lease.scopeId();
    await (await w.c.devices.get("Server")!.transport.connect(w.id("Laptop"))).notify("link.lease.epoch", { scope, epoch: 1_000_000_000 });
    // The studio stops, renews, and acts again.
    await Bun.sleep(1_000);
    await waitFor(() => w.n("Studio").mc.lease.canAct(), 3_000);
    w.service.cutOff(w.id("Studio"), true);
    await waitFor(() => w.holder() !== "Studio" && w.holder() !== null, 10_000);
    expect(await twoActing(w, names)).toBe(0);
  }, 30_000);

  test("L8: under a stream of fake epochs from a paired environment, the holder acts on and renews only on its schedule; the fakes aren't passed on (check 6)", async () => {
    const w = await computers(["Studio", "Laptop", "Server"], undefined, [["Studio", "Laptop"], ["Studio", "Server"]]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    const scope = w.n("Studio").mc.lease.scopeId();
    const link = await w.c.devices.get("Laptop")!.transport.connect(w.id("Studio"));
    let relayed = 0;
    w.c.devices.get("Server")!.transport.onNotify("link.lease.epoch", () => relayed++);
    const since = w.service.log.length;
    let stop = false;
    let fake = 1_000_000;
    const stream = (async () => {
      while (!stop) {
        link.notify("link.lease.epoch", { scope, epoch: fake++ });
        await Bun.sleep(5);
      }
    })();
    const N = 400;
    let acting = 0;
    for (let i = 0; i < N; i++) {
      await Bun.sleep(5);
      if (w.n("Studio").mc.lease.canAct()) acting++;
    }
    stop = true;
    await stream;
    expect(acting).toBeGreaterThanOrEqual(N * 0.9);
    // Renews stay on the schedule (one every renewEveryMs), not one per fake.
    const renews = w.service.log.slice(since).filter((l) => l === `${w.id("Studio")} renew`).length;
    expect(renews).toBeLessThanOrEqual(Math.ceil((N * 10) / TIMINGS.renewEveryMs) + 4);
    // Of about 400 fakes the studio passed on a few a second at most (a burst of 4, then 4 a second, and none while
    // the laptop is distrusted).
    expect(relayed).toBeLessThanOrEqual(4 + Math.ceil((N * 10 * 4) / 1000));
  }, 30_000);

  test("L10: the user chooses an environment the main isn't linked to while the main can't reach the service, before its deadline: the main stops (check 7)", async () => {
    const names = ["Studio", "Laptop", "Server"];
    const w = await computers(names, undefined, [["Studio", "Laptop"], ["Laptop", "Server"]]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    // Right after a renew: most of the time to the deadline is left.
    const n0 = w.service.log.length;
    await waitFor(() => w.service.log.length > n0 && w.service.log.at(-1) === `${w.id("Studio")} renew`, 3_000);
    w.service.cutOff(w.id("Studio"), true);
    const t0 = performance.now();
    await w.n("Server").mc.coordinator.chooseSelf();
    let two = 0;
    while (performance.now() - t0 < 1_500) {
      await Bun.sleep(25);
      if (names.filter((n) => w.n(n).mc.lease.canAct()).length > 1) two++;
    }
    expect(w.holder()).toBe("Server");
    expect(two).toBe(0);
  }, 30_000);

  test("L11: as L10, but the main's requests to the service hang instead of failing: the claim unanswered stops it (H-M3)", async () => {
    const names = ["Studio", "Laptop", "Server"];
    let hang = false;
    const never = new Promise<never>(() => undefined);
    const w = await computers(names, (name, scope) => name !== "Studio" ? scope : {
      ...scope,
      op: (op, epoch, ttl) => (hang ? never : scope.op(op, epoch, ttl)),
      read: () => (hang ? never : scope.read()),
    }, [["Studio", "Laptop"], ["Laptop", "Server"]]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    const n0 = w.service.log.length;
    await waitFor(() => w.service.log.length > n0 && w.service.log.at(-1) === `${w.id("Studio")} renew`, 3_000);
    hang = true;
    const t0 = performance.now();
    await w.n("Server").mc.coordinator.chooseSelf();
    let two = 0;
    while (performance.now() - t0 < 1_500) {
      await Bun.sleep(25);
      if (names.filter((n) => w.n(n).mc.lease.canAct()).length > 1) two++;
    }
    expect(w.holder()).toBe("Server");
    expect(two).toBe(0);
  }, 30_000);

  test("only an environment that votes starts a new tenure: a non-voter never takes over a lapse, nor is handed the lease, and a not_voter refusal stops its tries (check 3)", async () => {
    let refused = 0;
    const w = await computers(["Studio", "Laptop", "Server"], (name, scope) => {
      // The laptop joined lately: its group record says it doesn't vote yet. The server's record is stale (it reads
      // as voting) but the service refuses it `not_voter`.
      if (name === "Laptop") return { ...scope, votes: () => false };
      if (name === "Server") {
        return {
          ...scope,
          op: async (op, epoch, ttl) => {
            if (op === "acquire") {
              refused++;
              throw new ContractError("refused", "not a voter yet", { notVoter: true });
            }
            return scope.op(op, epoch, ttl);
          },
        };
      }
      return scope;
    });
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    const since = w.service.log.length;
    const refusedBefore = refused;
    w.off("Studio");
    await Bun.sleep(4 * TIMINGS.ttlMs);
    // Nobody may take it: the laptop doesn't try, and the server tried once and then held off.
    expect(w.service.log.slice(since).filter((l) => l.endsWith(" acquire") || l.endsWith(" takeover"))).toEqual([]);
    expect(refused - refusedBefore).toBeLessThanOrEqual(1);
    expect(w.n("Laptop").mc.lease.canAct()).toBe(false);
    expect(w.n("Server").mc.lease.canAct()).toBe(false);
    // The studio comes back and takes its own lapsed lease again (the last holder needs no vote).
    w.off("Studio", false);
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
  }, 30_000);

  test("a hand-over goes only to an environment that votes", async () => {
    let laptop = "";
    const w = await computers(["Studio", "Laptop", "Server"], (name, scope) => (name === "Studio" ? { ...scope, votes: (_now, device) => device === undefined || device !== laptop } : scope));
    laptop = w.id("Laptop");
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio");
    expect(await w.n("Studio").mc.coordinator.handOver()).toEqual({ to: w.id("Server") });
    await waitFor(() => w.holder() === "Server");
  }, 20_000);

  test("a hand-over whose word arrives while the other one is still reading the record from before it: that one takes the lease at once", async () => {
    let slow: PromiseWithResolvers<void> | undefined, reading = 0;
    const w = await computers(["Studio", "Server"], (name, scope) => (name !== "Server" ? scope : {
      ...scope, watch: () => () => undefined, read: async () => { const r = await scope.read(); if (slow !== undefined) { reading++; await slow.promise; } return r; },
    }), undefined, undefined, { readEveryMs: 60_000, ttlMs: 9_000, ttlSec: 9 }); // (the lease it read runs out long after this row)
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    slow = Promise.withResolvers();
    w.n("Server").mc.coordinator.wake();
    await waitFor(() => reading > 0);
    expect(await w.n("Studio").mc.coordinator.handOver()).toEqual({ to: w.id("Server") });
    await Bun.sleep(100);
    const { resolve } = slow;
    slow = undefined;
    resolve();
    await waitFor(() => w.holder() === "Server", 4_000);
  }, 20_000);

  test("a hand-over whose word arrives when the other one has seen the lease let go and already waits for others: it waits no longer and takes it, before a third one can", async () => {
    const w = await computers(["Studio", "Laptop", "Server"], undefined, undefined, undefined, { ttlMs: 9_000, ttlSec: 9, nudgeWaitMs: 3_000, takeoverDelayMs: 3_000 });
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct() && [w.n("Laptop"), w.n("Server")].every((n) => n.mc.choice.current() === w.id("Studio")));
    // Let go, and its word comes late.
    const connect = w.n("Studio").device.transport.connect.bind(w.n("Studio").device.transport);
    w.n("Studio").device.transport.connect = (async (...a: Parameters<typeof connect>) => { await Bun.sleep(700); return connect(...a); }) as typeof connect;
    const { to } = await w.n("Studio").mc.coordinator.handOver();
    expect(to).not.toBeNull();
    await waitFor(() => w.holder() !== null, 2_500);
    expect(w.id(w.holder()!)).toBe(to!);
  }, 20_000);

  test("a hand-over by the main environment to one that hasn't read yet that it had the bots: that one takes them at once", async () => {
    let unread = true;
    const w = await computers(["Studio", "Laptop"], (name, scope) => name !== "Laptop" ? scope : {
      ...scope, read: async () => (unread ? { holder: null, holderRaw: null, epoch: 0, expiresAt: null } : scope.read()),
    }, undefined, undefined, { ttlMs: 9_000, ttlSec: 9, nudgeWaitMs: 3_000, takeoverDelayMs: 3_000 });
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct() && w.n("Laptop").mc.choice.current() === w.id("Studio"));
    expect(w.n("Laptop").mc.lease.lastHolder()).not.toBe(w.id("Studio"));
    unread = false;
    expect(await w.n("Studio").mc.coordinator.handOver()).toEqual({ to: w.id("Laptop") });
    await waitFor(() => w.holder() === "Laptop", 2_000);
  }, 20_000);

  test("a hand-over, and right after its word a third environment's: the one it went to still takes the bots at once", async () => {
    let slow = false;
    const w = await computers(["Studio", "Laptop", "Server"], (_name, scope) => ({ ...scope, read: async () => { if (slow) await Bun.sleep(300); return scope.read(); } }),
      undefined, undefined, { ttlMs: 9_000, ttlSec: 9, nudgeWaitMs: 5_000, takeoverDelayMs: 5_000 });
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct() && ["Laptop", "Server"].every((n) => w.n(n).mc.choice.current() === w.id("Studio") && w.n(n).mc.lease.lastHolder() === w.id("Studio")));
    slow = true;
    const { to } = await w.n("Studio").mc.coordinator.handOver();
    const third = ["Laptop", "Server"].find((n) => w.id(n) !== to)!;
    await Bun.sleep(100); // (the one it went to reads the record)
    (await w.c.devices.get(third)!.transport.connect(to!)).notify("link.lease.take", {});
    await waitFor(() => w.holder() !== null, 3_000);
    expect(w.id(w.holder()!)).toBe(to!);
  }, 20_000);

  test("with no other environment on, a hand-over keeps the bots here", async () => {
    const w = await computers(["Studio", "Laptop"]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio");
    w.c.net.partition(w.c.devices.get("Laptop")!.key.publicKey);
    await waitFor(() => !w.c.devices.get("Studio")!.transport.links().some((l) => l.up));
    expect(await w.n("Studio").mc.coordinator.handOver()).toEqual({ to: null });
    expect(w.holder()).toBe("Studio");
  }, 20_000);

  test("the user's choice of another main: the holder hands back between turns, and the new main holds it", async () => {
    const w = await computers(["Studio", "Laptop"]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct() && w.n("Laptop").mc.choice.current() === w.id("Studio"));
    w.n("Studio").mc.setHandBack(async () => {
      w.n("Studio").handBacks++;
      await w.n("Studio").mc.lease.release();
    });
    const from = w.service.record.epoch; // (an automatic start may have come first)
    await w.n("Laptop").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Laptop" && w.n("Laptop").mc.lease.canAct());
    expect(w.n("Studio").handBacks).toBe(1);
    await waitFor(() => w.n("Studio").mc.choice.current() === w.id("Laptop"));
    // Handed back, not taken: the studio's lease was released, so one new epoch.
    expect(w.service.record.epoch).toBe(from + 1);
  }, 20_000);

  for (const when of ["long before", "just before"]) test(`told a second time to take the bots it already has, ${when} the user chooses another main: the holder lets go once and doesn't take them back`, async () => {
    const w = await computers(["Studio", "Laptop"]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct() && w.n("Laptop").mc.choice.current() === w.id("Studio"));
    w.n("Studio").mc.setHandBack(async () => {
      w.n("Studio").handBacks++;
      await w.n("Studio").mc.lease.release();
    });
    const from = w.service.record.epoch, said = w.service.log.length;
    // A hand-over says it twice (the hand-back's end, and the loop's own pass); on a busy computer the second comes when the first is done.
    (await w.n("Laptop").device.transport.connect(w.id("Studio"))).notify("link.lease.take", {});
    if (when === "long before") await Bun.sleep(400);
    await w.n("Laptop").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Laptop" && w.n("Laptop").mc.lease.canAct());
    expect([w.n("Studio").handBacks, w.service.record.epoch]).toEqual([1, from + 1]);
    expect(w.service.log.slice(said).filter((l) => /acquire|takeover/.test(l))).toEqual([`${w.id("Laptop")} acquire`]);
  }, 20_000);

  for (const late of [30, 300]) test(`with a drive that takes ${late} ms longer for every flush: the holder lets go once, the chosen main has it once, and it stays there`, async () => {
    stops.push(slowDrive(late));
    const w = await computers(["Studio", "Laptop", "Server"]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct() && ["Laptop", "Server"].every((n) => w.n(n).mc.choice.current() === w.id("Studio")), 15_000);
    const from = w.service.record.epoch, said = w.service.log.length;
    await w.n("Laptop").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Laptop" && w.n("Laptop").mc.lease.canAct(), 15_000);
    // Longer than another environment waits before it takes a lease that was let go.
    await Bun.sleep(1_500);
    expect(w.holder()).toBe("Laptop");
    expect(w.service.record.epoch).toBe(from + 1);
    expect(w.service.log.slice(said).filter((l) => /release|takeover/.test(l))).toEqual([`${w.id("Studio")} release`]);
  }, 40_000);

  test("a hand-back on its way to the automatic main stops when the user makes the holder the main meanwhile", async () => {
    const w = await computers(["Studio", "Laptop"]);
    // With no choice made, the automatic main is the computer with the lower id; the other comes to hold the lease by a
    // takeover, and starts handing the bots back once the main is back.
    const [main, other] = w.id("Studio") < w.id("Laptop") ? ["Studio", "Laptop"] : ["Laptop", "Studio"];
    await waitFor(() => w.holder() === main);
    w.n(other).mc.setHandBack(async () => {
      w.n(other).handBacks++;
      await w.n(other).mc.lease.release();
    });
    w.off(main);
    await waitFor(() => w.holder() === other && w.n(other).mc.lease.canAct());
    const epoch = w.service.record.epoch;
    // The main's answer to "ready?" waits until the user has chosen.
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((r) => (answer = r));
    let asked = false;
    w.n(main).device.transport.handle("link.lease.ready", async () => {
      asked = true;
      await answered;
      return { ready: true };
    });
    w.off(main, false);
    await waitFor(() => asked);
    // The user makes the holder the main while it is asking: the bots stay with it.
    const chosen = w.n(other).mc.coordinator.chooseSelf();
    answer();
    await chosen;
    // chooseSelf waited for the hand-back to stop; a moment more shows it never released.
    await Bun.sleep(300);
    expect(w.n(other).handBacks).toBe(0);
    expect(w.holder()).toBe(other);
    expect(w.service.record.epoch).toBe(epoch);
    expect(w.n(other).mc.lease.canAct()).toBe(true);
    expect(w.n(other).mc.lease.state().state).toBe("held");
    await waitFor(() => w.n(main).mc.choice.current() === w.id(other));
  }, 20_000);

  test("the user's choice when the holder can't be reached: a takeover with a new epoch", async () => {
    const w = await computers(["Studio", "Laptop"]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct() && w.n("Laptop").mc.choice.current() === w.id("Studio"));
    const from = w.service.record.epoch; // (an automatic start may have come first)
    w.c.net.partition(w.c.devices.get("Studio")!.key.publicKey);
    await waitFor(() => !w.c.devices.get("Laptop")!.transport.links().some((l) => l.up));
    await w.n("Laptop").mc.coordinator.chooseSelf();
    expect(w.holder()).toBe("Laptop");
    expect(w.service.record.epoch).toBe(from + 1);
    // The studio, still reaching the handshake, sees its renew refused and stops.
    await waitFor(() => !w.n("Studio").mc.lease.canAct());
    expect(w.n("Studio").mc.lease.isStale(from)).toBe(true);
  }, 20_000);

  test("with the main gone, the environment the user is using takes the lease first", async () => {
    const w = await computers(["Studio", "Laptop", "Server"]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Server").mc.choice.current() === w.id("Studio") && w.n("Laptop").mc.choice.current() === w.id("Studio"));
    w.n("Server").active = true;
    w.off("Studio");
    await waitFor(() => w.holder() !== "Studio" && w.holder() !== null);
    expect(w.holder()).toBe("Server");
  }, 20_000);

  test("after a wake nothing is acted on until a renew succeeds", async () => {
    const w = await computers(["Studio", "Laptop"]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct() && w.n("Laptop").mc.choice.current() === w.id("Studio"));
    const from = w.service.record.epoch; // (an automatic start may have come first)
    w.service.cutOff(w.id("Studio"));
    w.n("Studio").mc.coordinator.wake();
    expect(w.n("Studio").mc.lease.canAct()).toBe(false);
    await Bun.sleep(100);
    expect(w.n("Studio").mc.lease.canAct()).toBe(false);
    w.service.cutOff(w.id("Studio"), false);
    await waitFor(() => w.n("Studio").mc.lease.canAct());
    expect(w.service.record.epoch).toBe(from);
  }, 20_000);
});

describe("the user's choice that can't move the lease", () => {
  test("the user's choice while this environment can't reach the handshake and the holder answers over its link says the lease couldn't move, and why; the holder keeps the bots and the main stays as it was", async () => {
    const w = await computers(["Studio", "Server"]);
    await w.n("Server").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Server" && w.n("Server").mc.lease.canAct() && w.n("Studio").mc.choice.current() === w.id("Server"));
    // The studio alone is cut off from the handshake; its link to the server stays up.
    w.service.cutOff(w.id("Studio"));
    const answer = await w.n("Studio").mc.coordinator.chooseSelf().then((s) => ({ resolved: s }), (e: unknown) => ({ rejected: e }));
    expect("rejected" in answer ? { code: (answer.rejected as ContractError).code, message: (answer.rejected as Error).message } : answer).toMatchObject({ code: "offline", message: expect.stringContaining("Your bots are paused: this environment can't reach") });
    // Nothing moved: the server holds and acts, and the main is still the server on both.
    await Bun.sleep(1_000);
    expect(w.holder()).toBe("Server");
    expect(w.n("Server").mc.lease.canAct()).toBe(true);
    expect(w.n("Studio").mc.lease.canAct()).toBe(false);
    expect([w.n("Studio").mc.choice.current(), w.n("Server").mc.choice.current()]).toEqual([w.id("Server"), w.id("Server")]);
  }, 20_000);

  test("the user's choice on an environment with no account and no group, linked to an environment that holds the lease, takes no lease of its own and says why", async () => {
    const w = await computers(["Studio", "Laptop"], undefined, undefined, () => ["Laptop"]);
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    const answer = await w.n("Laptop").mc.coordinator.chooseSelf().then((s) => ({ resolved: s }), (e: unknown) => ({ rejected: e }));
    expect("rejected" in answer ? { code: (answer.rejected as ContractError).code, message: (answer.rejected as Error).message } : answer).toMatchObject({ code: "refused", message: expect.stringContaining("no account and no group") });
    // The way out that works is named: signing this computer in to the same account.
    expect((answer as { rejected: Error }).rejected.message).toBe("This environment can't become the main environment: it has no account and no group with Studio, and Studio is on the lease of its group. Sign this environment in to the same account as Studio.");
    // Asked from another computer, the sentence names this one.
    const remote = await w.n("Laptop").mc.coordinator.checkChooseSelf("Laptop").then(() => undefined, (e: unknown) => (e as Error).message);
    expect(remote).toBe("Laptop can't become the main environment: Laptop has no account and no group with Studio, and Studio is on the lease of its group. Sign Laptop in to the same account as Studio.");
    expect(w.n("Laptop").mc.lease.holds()).toBe(false);
    expect(w.n("Laptop").mc.lease.canAct()).toBe(false);
    expect(w.holder()).toBe("Studio");
  }, 20_000);

  test("a holder does not hand the bots back to a main environment with no account and no group: it can't take the lease, and says so when asked", async () => {
    // The laptop has the lower id, so it is the main chosen automatically on both; it has no lease record to ask.
    let laptopFirst = false;
    const w = await computers(["Studio", "Laptop"], undefined, undefined, (ids) => {
      laptopFirst = ids["Laptop"]! < ids["Studio"]!;
      return [laptopFirst ? "Laptop" : "Studio"];
    });
    const [main, holder] = laptopFirst ? ["Laptop", "Studio"] : ["Studio", "Laptop"];
    expect(w.n(holder).mc.choice.current()).toBe(w.id(main));
    // The holder takes the lease (the main can't), and keeps it: over a few rounds it never lets it go.
    await waitFor(() => w.holder() === holder && w.n(holder).mc.lease.canAct());
    let let_go = 0;
    for (let i = 0; i < 20; i++) {
      await Bun.sleep(100);
      if (!w.n(holder).mc.lease.canAct()) let_go++;
    }
    expect({ letGo: let_go, holder: w.holder() }).toEqual({ letGo: 0, holder });
    // Asked over the link whether it can take the lease, the main says no.
    const link = await w.n(holder).device.transport.connect(w.id(main));
    expect(await link.request<{ ready?: boolean }>("link.lease.ready", {}, { timeoutMs: 2_000 })).toEqual({ ready: false });
  }, 20_000);
});

describe("asking the main whether it can take the lease back", () => {
  test("a main on the asker's lease record says ready; one asked about another record says not ready; an asker that names no record gets the answer it always had", async () => {
    const w = await computers(["Studio", "Laptop"]);
    await w.n("Studio").mc.coordinator.chooseSelf();
    await waitFor(() => w.holder() === "Studio" && w.n("Studio").mc.lease.canAct());
    const link = await w.n("Laptop").device.transport.connect(w.id("Studio"));
    const ask = (p: unknown) => link.request<{ ready?: boolean }>("link.lease.ready", p, { timeoutMs: 2_000 });
    expect(await ask({ scope: "memory" })).toEqual({ ready: true });
    expect(await ask({ scope: "group:another" })).toEqual({ ready: false });
    expect(await ask({})).toEqual({ ready: true });
  }, 20_000);

  test("a holder whose main runs on another lease record keeps its lease: it doesn't release it and take it again", async () => {
    // The main chosen automatically (the computer with the lower id) is on a lease record of its own; the other holds
    // the shared one, and finds the main linked, so it asks whether the main can take it back.
    const other = new MemoryLeaseService(clock, { minTtlSec: 0 });
    let ids: Record<string, string> = {};
    const w = await computers(["Studio", "Laptop"], (name, scope) => {
      const main = ids["Studio"]! < ids["Laptop"]! ? "Studio" : "Laptop";
      return name === main ? { ...other.scope(ids[name]!), id: "group:main-only" } : scope;
    }, undefined, (got) => {
      ids = got;
      return [];
    });
    const [main, holder] = ids["Studio"]! < ids["Laptop"]! ? ["Studio", "Laptop"] : ["Laptop", "Studio"];
    expect(w.n(holder).mc.choice.current()).toBe(w.id(main));
    await waitFor(() => w.holder() === holder && w.n(holder).mc.lease.canAct());
    await Bun.sleep(2_000);
    // One tenure from the start: never released, never taken again.
    expect({ releases: w.service.log.filter((l) => l === `${w.id(holder)} release`).length, epoch: w.service.record.epoch, holder: w.holder() })
      .toEqual({ releases: 0, epoch: 1, holder });
  }, 20_000);
});
