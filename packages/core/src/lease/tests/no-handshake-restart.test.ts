// The main computer when there is no handshake to ask (no account and no account-less pair record) and the computers are paired: after a plain
// restart of the computer that ran the bots, it starts them again by itself, a computer the person made the main later keeps them, and a
// computer that cannot be reached holds nothing back. What it remembers is `<home>/lease/main.json`, which the person's choice already keeps.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import type { Clock } from "../../contracts/clock";
import { mainForList } from "../../devices/rpc";
import { makeLinkCluster } from "../../links/testing";
import { startMainComputer, type MainComputerHandle } from "../main";

const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

const TIMINGS = { ttlMs: 900, marginMs: 150, ttlSec: 0.9, renewEveryMs: 250, readEveryMs: 250, takeoverDelayMs: 300, nudgeWaitMs: 200, reachTimeoutMs: 300, retryMs: 100, noScopeGraceMs: 500 };

async function waitFor(cond: () => boolean, ms = 6_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

/** Two paired computers with no lease record to ask; each can be started again on its own home (a restart). */
async function pair(names: string[] = ["Alpha", "Beta"], atClock: Clock = clock) {
  const c = await makeLinkCluster(names, { clock, transport: { failFastMs: 300, dialTimeoutMs: 500 } });
  stops.push(() => c.close());
  const homes: Record<string, string> = Object.fromEntries(names.map((n) => [n, mkdtempSync(join(tmpdir(), "moss-nh-"))]));
  const live = new Map<string, MainComputerHandle>();
  const start = (name: string): MainComputerHandle => {
    const device = c.devices.get(name)!;
    const mc = startMainComputer({
      home: homes[name]!, self: device.id, registry: device.registry, transport: device.transport, clock: atClock, scope: () => undefined,
      monotonic: () => performance.now(), watchSleep: false, timings: TIMINGS,
    });
    live.set(name, mc);
    return mc;
  };
  const stop = (name: string) => { live.get(name)?.close(); live.delete(name); };
  stops.push(() => { for (const m of live.values()) m.close(); });
  const id = (n: string): string => c.devices.get(n)!.id;
  const cut = (n: string, on: boolean) => { const k = c.devices.get(n)!.key.publicKey; if (on) c.net.partition(k); else c.net.heal(k); };
  /** What Beta's coordinator sends a computer whose link comes up (a restart makes a new link; the in-memory wire here keeps its link, so the same message is sent by hand). */
  const claim = async (from: string, to: string) => {
    const at = live.get(from)!.choice.record()!.at;
    await (await c.devices.get(from)!.transport.connect(id(to))).notify("link.lease.main", { at });
  };
  return { c, start, stop, id, cut, claim, live, homes, holds: (n: string) => live.get(n)?.lease.canAct() === true };
}

describe("a paired pair with no handshake service", () => {
  test("the main environment restarts, the other untouched: it is the main again with nothing pressed", async () => {
    const w = await pair();
    w.start("Alpha"); w.start("Beta");
    // Linked first, so Alpha's choice reaches Beta (unlinked, Beta never hears it and, when it is the automatic main, starts the bots itself
    // when its own wait ends: the row then failed by the ids it was dealt).
    await link(w);
    await w.live.get("Alpha")!.coordinator.chooseSelf();
    await waitFor(() => w.holds("Alpha"));
    w.stop("Alpha");
    w.start("Alpha");
    // Nothing is sent by hand: the restarted coordinator tells the link that is already up what it was made.
    expect(w.live.get("Alpha")!.choice.current()).toBe(w.id("Alpha"));
    await waitFor(() => w.holds("Alpha"));
    await Bun.sleep(1_000);
    expect(w.holds("Beta")).toBe(false);
  }, 20_000);

  test("the other environment was made the main while this one was down: it keeps the bots when this one comes back", async () => {
    const w = await pair();
    w.start("Alpha"); w.start("Beta");
    await w.live.get("Alpha")!.coordinator.chooseSelf();
    await waitFor(() => w.holds("Alpha"));
    w.stop("Alpha");
    w.cut("Alpha", true);
    await Bun.sleep(20);
    await w.live.get("Beta")!.coordinator.chooseSelf();
    await waitFor(() => w.holds("Beta"));
    w.start("Alpha");
    // Back on the wire inside the wait for claims: Beta's later claim arrives before Alpha would start by itself.
    w.cut("Alpha", false);
    await Bun.sleep(100);
    await w.claim("Beta", "Alpha");
        await Bun.sleep(1_800);
    expect({ alpha: w.holds("Alpha"), beta: w.holds("Beta"), main: w.live.get("Alpha")!.choice.current() === w.id("Beta") }).toEqual({ alpha: false, beta: true, main: true });
  }, 20_000);

  test("the main restarts while the other environment cannot be reached: it starts the bots anyway; the other one, back with an older state, leaves them there", async () => {
    const w = await pair();
    w.start("Alpha"); w.start("Beta");
    await w.live.get("Alpha")!.coordinator.chooseSelf();
    await waitFor(() => w.holds("Alpha"));
    await link(w);
    const linkUp = () => w.c.devices.get("Alpha")!.transport.links().some((l) => l.peer === w.id("Beta") && l.up);
    w.cut("Beta", true);
    w.stop("Alpha");
    w.start("Alpha");
    await waitFor(() => w.holds("Alpha"));
    await waitFor(() => !linkUp(), 8_000);
    w.cut("Beta", false);
    // The link dials again by itself (the cluster has no redial: this is it); nothing about the choice is sent by hand, the product tells the link that comes up.
    for (let i = 0; i < 40; i++) { if (await link(w).then(() => true, () => false)) break; await Bun.sleep(200); }
    await waitFor(() => w.live.get("Beta")!.choice.record()?.device === w.id("Alpha"), 10_000);
    expect({ alpha: w.holds("Alpha"), main: w.live.get("Beta")!.choice.current() === w.id("Alpha") }).toEqual({ alpha: true, main: true });
  }, 20_000);

  test("a coordinator built while a link is already up tells that peer what this environment was made, with nothing sent by hand", async () => {
    const w = await pair();
    w.start("Alpha");
    await w.live.get("Alpha")!.coordinator.chooseSelf();
    w.stop("Alpha");
    // Beta never heard the choice; the link comes up before Alpha's coordinator is built again (it starts while the daemon is still starting).
    w.start("Beta");
    await link(w);
    expect(w.live.get("Beta")!.choice.record()).toBeUndefined();
    w.start("Alpha");
    await waitFor(() => w.live.get("Beta")!.choice.record()?.device === w.id("Alpha"), 5_000);
  }, 20_000);

  test("the person's newer choice of the other environment wins over the restarted main", async () => {
    const w = await pair();
    w.start("Alpha"); w.start("Beta");
    await w.live.get("Alpha")!.coordinator.chooseSelf();
    await waitFor(() => w.holds("Alpha"));
    w.cut("Beta", true);
    w.stop("Alpha");
    w.start("Alpha");
    await waitFor(() => w.holds("Alpha"));
    await Bun.sleep(20);
    await w.live.get("Beta")!.coordinator.chooseSelf();
    w.cut("Beta", false);
    await w.claim("Beta", "Alpha");
    await waitFor(() => !w.holds("Alpha") && w.holds("Beta"), 10_000);
  }, 20_000);

  test("two environments made the main in the same millisecond: exactly one runs the bots, the lower device id, whichever side asks", async () => {
    const w = await pair();
    const at = Date.now();
    for (const n of ["Alpha", "Beta"] as const) {
      mkdirSync(join(w.homes[n]!, "lease"), { recursive: true });
      writeFileSync(join(w.homes[n]!, "lease", "main.json"), JSON.stringify({ device: w.id(n), at, via: "user" }));
    }
    w.start("Alpha"); w.start("Beta");
    await w.claim("Alpha", "Beta");
    await w.claim("Beta", "Alpha");
    const lower = w.id("Alpha") < w.id("Beta") ? "Alpha" : "Beta";
    const higher = lower === "Alpha" ? "Beta" : "Alpha";
    await waitFor(() => w.holds(lower) && !w.holds(higher), 10_000);
    await Bun.sleep(1_000);
    expect({ lower: w.holds(lower), higher: w.holds(higher) }).toEqual({ lower: true, higher: false });
    expect(w.live.get("Alpha")!.choice.current()).toBe(w.id(lower));
    expect(w.live.get("Beta")!.choice.current()).toBe(w.id(lower));
  }, 20_000);

  test("a later choice still wins over an earlier one, and an earlier claim never replaces a later choice, whatever the ids", async () => {
    const w = await pair();
    w.start("Alpha");
    const choice = w.live.get("Alpha")!.choice;
    const other = w.id("Beta");
    expect(choice.acceptClaim(other, 1_000)).toBe(true);
    expect(choice.acceptClaim(other, 999)).toBe(false);
    expect(choice.acceptClaim(other, 1_000)).toBe(false);
    expect(choice.acceptClaim(other, 1_001)).toBe(true);
  });

  test("no main was chosen: the environment that ran the bots restarts and runs them again, though it is not the automatic main; with no memory of it, the automatic main does", async () => {
    const w = await pair();
    // Which one the automatic choice names, read before anything is chosen or remembered.
    w.start("Alpha");
    const auto = w.live.get("Alpha")!.choice.expected()!;
    w.stop("Alpha");
    const [auto_, other] = auto === w.id("Alpha") ? (["Alpha", "Beta"] as const) : (["Beta", "Alpha"] as const);
    // Without a memory of where the bots ran, the computer that is not the automatic main leaves them to it.
    w.start(other);
    await Bun.sleep(1_500);
    expect(w.holds(other)).toBe(false);
    w.stop(other);
    // The other computer ran the bots before (the field `lastRunner` in its main.json): after the restart they start there again.
    mkdirSync(join(w.homes[other]!, "lease"), { recursive: true });
    writeFileSync(join(w.homes[other]!, "lease", "main.json"), JSON.stringify({ lastRunner: w.id(other) }));
    w.start(other);
    await waitFor(() => w.holds(other), 10_000);
    expect(w.holds(auto_)).toBe(false);
    // What it remembers is written beside a choice and an older reader's fields: a record in the file still reads as the choice.
    w.stop(other);
    writeFileSync(join(w.homes[other]!, "lease", "main.json"), JSON.stringify({ device: w.id(auto_), at: 5, via: "claim", lastRunner: w.id(other) }));
    w.start(other);
    expect(w.live.get(other)!.choice.record()).toEqual({ device: w.id(auto_), at: 5, via: "claim" });
    expect(w.live.get(other)!.choice.expected()).toBe(w.id(auto_));
    expect(w.live.get(other)!.choice.lastRunner()).toBe(w.id(other));
  }, 30_000);

  /** Each computer's own memory of where the bots ran: itself (they both ran them alone before they were paired). */
  const remember = (w: Awaited<ReturnType<typeof pair>>, n: string, device: string) => {
    mkdirSync(join(w.homes[n]!, "lease"), { recursive: true });
    writeFileSync(join(w.homes[n]!, "lease", "main.json"), JSON.stringify({ lastRunner: device }));
  };
  const link = async (w: Awaited<ReturnType<typeof pair>>) => {
    await w.c.devices.get("Alpha")!.transport.connect(w.id("Beta"));
  };

  test("two linked environments restart, each with itself as the last runner and no choice: exactly one keeps the bots, the earlier start, and both name it", async () => {
    const w = await pair();
    remember(w, "Alpha", w.id("Alpha"));
    remember(w, "Beta", w.id("Beta"));
    w.start("Alpha");
    await Bun.sleep(150);
    w.start("Beta");
    await link(w);
    await waitFor(() => w.holds("Alpha") && !w.holds("Beta"), 15_000);
    await Bun.sleep(1_500);
    expect({ alpha: w.holds("Alpha"), beta: w.holds("Beta") }).toEqual({ alpha: true, beta: false });
    expect(w.live.get("Alpha")!.choice.lastRunner()).toBe(w.id("Alpha"));
    expect(w.live.get("Beta")!.choice.lastRunner()).toBe(w.id("Alpha"));
    expect(w.live.get("Beta")!.choice.record()).toBeUndefined();
  }, 30_000);

  test("one environment has run the bots all day; the other restarts with itself as the last runner, linked: nothing moves", async () => {
    const w = await pair();
    remember(w, "Alpha", w.id("Alpha"));
    remember(w, "Beta", w.id("Beta"));
    w.start("Alpha");
    await waitFor(() => w.holds("Alpha"), 15_000);
    w.start("Beta");
    await link(w);
    await Bun.sleep(2_500);
    expect({ alpha: w.holds("Alpha"), beta: w.holds("Beta") }).toEqual({ alpha: true, beta: false });
    expect(w.live.get("Beta")!.choice.lastRunner()).toBe(w.id("Alpha"));
  }, 30_000);

  test("a person's choice on the restarted environment takes the bots at once, over an automatic start", async () => {
    const w = await pair();
    remember(w, "Alpha", w.id("Alpha"));
    w.start("Alpha");
    w.start("Beta");
    await link(w);
    await waitFor(() => w.holds("Alpha"), 15_000);
    await w.live.get("Beta")!.coordinator.chooseSelf();
    // Alpha runs the bots, so Beta waits for Alpha's hand-over and starts them only after it: the two never run them at once.
    let both = 0;
    const end = Date.now() + 10_000;
    while (Date.now() < end && !(w.holds("Beta") && !w.holds("Alpha"))) {
      if (w.holds("Alpha") && w.holds("Beta")) both++;
      await Bun.sleep(10);
    }
    expect(both).toBe(0);
    expect({ alpha: w.holds("Alpha"), beta: w.holds("Beta") }).toEqual({ alpha: false, beta: true });
  }, 30_000);

  test("a person's choice on an environment with no other runner takes the bots at once", async () => {
    const w = await pair();
    w.start("Beta");
    await w.live.get("Beta")!.coordinator.chooseSelf();
    expect(w.holds("Beta")).toBe(true);
  }, 30_000);

  test("a notification the receiver has no handler for is dropped, and the link stays up (what an older version does with link.lease.runner)", async () => {
    const w = await pair();
    w.start("Alpha"); w.start("Beta");
    await link(w);
    const to = await w.c.devices.get("Alpha")!.transport.connect(w.id("Beta"));
    to.notify("link.lease.not-a-method-anyone-has", { startedAt: 1 });
    await Bun.sleep(300);
    expect(w.c.devices.get("Alpha")!.transport.links().some((l) => l.peer === w.id("Beta") && l.up)).toBe(true);
    expect(await to.request<{ ready?: boolean }>("link.lease.ready", {}, { timeoutMs: 2_000 })).toBeDefined();
  }, 20_000);

  test("two automatic starts at the same instant: exactly one keeps the bots within 15 s, the other starts none, and both name it", async () => {
    // A shared clock that reads the same at both starts, so `startedAt` is equal.
    const fixed: Clock = { now: () => 1_800_000_000_000, monotonic: () => performance.now(), setTimeout: (fn, ms) => clock.setTimeout(fn, ms), clearTimeout: (h) => clock.clearTimeout(h), status: () => clock.status() };
    const w = await pair(["Alpha", "Beta"], fixed);
    remember(w, "Alpha", w.id("Alpha"));
    remember(w, "Beta", w.id("Beta"));
    w.start("Alpha"); w.start("Beta");
    await link(w);
    const lower = w.id("Alpha") < w.id("Beta") ? "Alpha" : "Beta";
    const higher = lower === "Alpha" ? "Beta" : "Alpha";
    // Whichever took the lease first started earlier, and the other defers to it: exactly one keeps the bots, and both name it.
    const began = performance.now();
    const keeper = (): string | undefined => (w.holds("Alpha") !== w.holds("Beta") ? (w.holds("Alpha") ? "Alpha" : "Beta") : undefined);
    await waitFor(() => keeper() !== undefined && w.live.get("Alpha")!.choice.lastRunner() === w.id(keeper()!) && w.live.get("Beta")!.choice.lastRunner() === w.id(keeper()!), 15_000);
    console.log(`the tie settled in ${Math.round(performance.now() - began)} ms on ${keeper()}`);
    const kept = keeper()!;
    await Bun.sleep(1_500);
    expect(keeper()).toBe(kept);
    expect(w.live.get("Alpha")!.choice.lastRunner()).toBe(w.id(kept));
    expect(w.live.get("Beta")!.choice.lastRunner()).toBe(w.id(kept));
  }, 30_000);

  test("both have already started the bots, with the same start: the lower device id keeps them, the higher lets go, and both name it", async () => {
    const fixed: Clock = { now: () => 1_800_000_000_000, monotonic: () => performance.now(), setTimeout: (fn, ms) => clock.setTimeout(fn, ms), clearTimeout: (h) => clock.clearTimeout(h), status: () => clock.status() };
    const w = await pair(["Alpha", "Beta"], fixed);
    remember(w, "Alpha", w.id("Alpha"));
    remember(w, "Beta", w.id("Beta"));
    // Out of each other's reach until both run the bots alone; then the link comes up and each tells the other.
    w.cut("Alpha", true);
    w.start("Alpha"); w.start("Beta");
    await waitFor(() => w.holds("Alpha") && w.holds("Beta"), 10_000);
    const lower = w.id("Alpha") < w.id("Beta") ? "Alpha" : "Beta";
    const higher = lower === "Alpha" ? "Beta" : "Alpha";
    const began = performance.now();
    w.cut("Alpha", false);
    await link(w);
    await waitFor(() => w.holds(lower) && !w.holds(higher), 15_000);
    console.log(`both holding, equal start: settled on the lower id in ${Math.round(performance.now() - began)} ms`);
    await Bun.sleep(1_500);
    expect({ lower: w.holds(lower), higher: w.holds(higher) }).toEqual({ lower: true, higher: false });
    expect(w.live.get("Alpha")!.choice.lastRunner()).toBe(w.id(lower));
    expect(w.live.get("Beta")!.choice.lastRunner()).toBe(w.id(lower));
  }, 30_000);

  test("a third environment hears both starts, in either order, and names the earlier one", async () => {
    const w = await pair(["Alpha", "Beta", "Gamma"]);
    remember(w, "Alpha", w.id("Alpha"));
    remember(w, "Beta", w.id("Beta"));
    // Gamma runs nothing here: it last saw the bots on Beta.
    remember(w, "Gamma", w.id("Beta"));
    w.start("Alpha");
    await Bun.sleep(150);
    w.start("Beta");
    w.start("Gamma");
    for (const a of ["Alpha", "Beta"]) for (const b of ["Beta", "Gamma", "Alpha"]) if (a !== b) await w.c.devices.get(a)!.transport.connect(w.id(b));
    await waitFor(() => w.holds("Alpha") && !w.holds("Beta"), 15_000);
    await waitFor(() => w.live.get("Gamma")!.choice.lastRunner() === w.id("Alpha"), 10_000);
    expect(w.holds("Gamma")).toBe(false);
    expect(w.live.get("Gamma")!.choice.expected()).toBe(w.id("Alpha"));
  }, 30_000);

  test("the 'Make main' button the refusal line names is shown for this environment exactly when the line names it (Settings reads the list's main)", async () => {
    const w = await pair();
    w.start("Alpha");
    const auto = w.live.get("Alpha")!.choice.expected()!;
    w.stop("Alpha");
    const [autoName, otherName] = auto === w.id("Alpha") ? (["Alpha", "Beta"] as const) : (["Beta", "Alpha"] as const);
    const shownFor = (name: string) => mainForList(w.live.get(name)!) !== w.id(name);
    // Ending 1: waiting for another computer (it ran the bots last, and it is not this one): the button is shown on this computer.
    remember(w, otherName, w.id(autoName));
    w.start(otherName);
    expect(w.live.get(otherName)!.choice.expected()).toBe(w.id(autoName));
    expect(shownFor(otherName)).toBe(true);
    w.stop(otherName);
    // Ending 2: this computer is starting them (it ran them last): the list marks it main, the button is hidden, and that line names none.
    remember(w, otherName, w.id(otherName));
    w.start(otherName);
    expect(shownFor(otherName)).toBe(false);
    w.stop(otherName);
    // Ending 3 ("no computer is set to start it") happens only when no device runs a core at all: the list then marks none, and the button is shown.
    expect(mainForList({ lease: { hasScope: () => false, state: () => ({ main: null }) }, coordinator: { choice: { expected: () => null } } } as never)).toBeNull();
  }, 30_000);
});
