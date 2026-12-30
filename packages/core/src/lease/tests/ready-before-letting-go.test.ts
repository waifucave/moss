// A computer holding the bots lets them go only to a computer that says it can run them (`link.lease.ready`): a peer's choice or an
// earlier start of its own is not enough. Alpha is the real coordinator; Beta is a stand-in that links and says what it says: "not ready",
// or nothing at all (an older MOSS has no such handler). With no service and with the service's lease (the in-memory one). The bots keep
// answering on Alpha, with no refusal.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { makeLinkCluster } from "../../links/testing";
import { LEASE_LINK } from "../coordinator";
import { startMainComputer, type MainComputerHandle } from "../main";
import { MemoryLeaseService } from "../testing";

const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

const TIMINGS = { ttlMs: 900, marginMs: 150, ttlSec: 0.9, renewEveryMs: 250, readEveryMs: 250, takeoverDelayMs: 300, nudgeWaitMs: 200, reachTimeoutMs: 300, retryMs: 100, noScopeGraceMs: 500 };

async function waitFor(cond: () => boolean, ms = 8_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

/** Alpha runs the real coordinator and holds the bots; Beta is only a transport on the same wire. */
async function rig(o: { service: boolean; ready: "no" | "no-handler" | "error"; choose?: boolean }) {
  const c = await makeLinkCluster(["Alpha", "Beta"], { clock, transport: { failFastMs: 300, dialTimeoutMs: 500 } });
  stops.push(() => c.close());
  const alpha = c.devices.get("Alpha")!;
  const beta = c.devices.get("Beta")!;
  const home = mkdtempSync(join(tmpdir(), "moss-ready-"));
  // Alpha ran the bots before (itself the last runner), so it starts them again by itself.
  mkdirSync(join(home, "lease"), { recursive: true });
  writeFileSync(join(home, "lease", "main.json"), JSON.stringify({ lastRunner: alpha.id }));
  const service = new MemoryLeaseService(clock, { minTtlSec: 0 });
  const scope = o.service ? service.scope(alpha.id) : undefined;
  const asked: string[] = [];
  if (o.ready === "no") beta.transport.handle(LEASE_LINK.ready, () => { asked.push("ready"); return { ready: false }; });
  if (o.ready === "error") beta.transport.handle(LEASE_LINK.ready, () => { asked.push("ready"); throw new Error("busy"); });
  const mc: MainComputerHandle = startMainComputer({
    home, self: alpha.id, registry: alpha.registry, transport: alpha.transport, clock, scope: () => scope,
    monotonic: () => performance.now(), watchSleep: false, timings: TIMINGS,
  });
  stops.push(() => mc.close());
  await alpha.transport.connect(beta.id);
  // The person's own choice of Alpha (a claim of Beta's later in time then beats it); without one, the start by itself.
  if (o.choose === true) await mc.coordinator.chooseSelf();
  await waitFor(() => mc.lease.canAct(), 15_000);
  const toAlpha = async () => await beta.transport.connect(alpha.id);
  return { c, alpha, beta, mc, asked, toAlpha };
}

/** For `ms`, Alpha runs the bots at every look. */
async function holdsThroughout(mc: MainComputerHandle, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!mc.lease.canAct()) throw new Error("Alpha stopped running the bots");
    await Bun.sleep(50);
  }
}

describe("a peer that is chosen, or has run longer, but doesn't say it can run the bots (unit stand-ins: the peer's claim and announcement are sent by hand)", () => {
  for (const service of [false, true]) {
    for (const ready of ["no", "error"] as const) {
      test(`${service ? "with" : "without"} the service, the peer answers ${ready === "no" ? "not ready" : "with an error"} to its own choice: the bots keep answering on the first environment`, async () => {
        const w = await rig({ service, ready, choose: true });
        const at = Date.now() + 1_000;
        (await w.toAlpha()).notify(LEASE_LINK.main, { at });
        await waitFor(() => w.mc.choice.current() === w.beta.id, 5_000);
        await holdsThroughout(w.mc, 3_000);
        expect(w.mc.lease.canAct()).toBe(true);
        expect(w.mc.coordinator.choice.lastRunner()).not.toBe(w.beta.id);
        expect(w.asked.length).toBeGreaterThan(0);
      }, 40_000);
    }
  }

  test("without the service, an older peer (no `ready` method at all) that claims the main is given the bots, as before; they stop answering on the first environment", async () => {
    const w = await rig({ service: false, ready: "no-handler", choose: true });
    (await w.toAlpha()).notify(LEASE_LINK.main, { at: Date.now() + 1_000 });
    await waitFor(() => !w.mc.lease.canAct(), 8_000);
    expect(w.mc.lease.canAct()).toBe(false);
  }, 40_000);

  for (const ready of ["no", "error"] as const) {
    test(`without the service, a peer that says it started the bots earlier but answers ${ready === "no" ? "not ready" : "with an error"}: the bots keep answering on the first environment`, async () => {
      const w = await rig({ service: false, ready });
      (await w.toAlpha()).notify(LEASE_LINK.runner, { startedAt: 1_000 });
      await holdsThroughout(w.mc, 3_000);
      expect(w.mc.lease.canAct()).toBe(true);
    }, 40_000);
  }
});

describe("the chosen peer's bot side comes up late (two real coordinators, no service)", () => {
  test("the first environment keeps the bots until the peer can run them, then hands them over: the two never run them at once", async () => {
    const c = await makeLinkCluster(["Alpha", "Beta"], { clock, transport: { failFastMs: 300, dialTimeoutMs: 500 } });
    stops.push(() => c.close());
    const [alpha, beta] = [c.devices.get("Alpha")!, c.devices.get("Beta")!];
    const start = (d: typeof alpha) => {
      const home = mkdtempSync(join(tmpdir(), "moss-late-"));
      mkdirSync(join(home, "lease"), { recursive: true });
      writeFileSync(join(home, "lease", "main.json"), JSON.stringify({ lastRunner: d.id }));
      const mc = startMainComputer({ home, self: d.id, registry: d.registry, transport: d.transport, clock, scope: () => undefined, monotonic: () => performance.now(), watchSleep: false, timings: TIMINGS });
      stops.push(() => mc.close());
      return mc;
    };
    let betaUp = false;
    const a = start(alpha);
    await alpha.transport.connect(beta.id);
    await waitFor(() => a.lease.canAct(), 15_000);
    const b = start(beta);
    b.setCanRun(() => betaUp);
    // The notices the person sees: raised with the computer's name, cleared when the bots move.
    const noticed: string[] = [];
    b.setWaitingNotice({ raise: (c) => noticed.push(`raised ${c}`), clear: () => noticed.push("cleared") });
    a.setCanRun(() => true);
    await waitFor(() => b.choice.expected() !== undefined, 2_000);
    // The person presses Make main on Beta; its bot side comes up 4 s later.
    const pressed = await b.coordinator.chooseSelf().then(() => "", (e: unknown) => (e instanceof Error ? e.message : String(e)));
    // The press says it plainly, and the choice is kept.
    expect(pressed).toBe("Beta can't run your bots yet, so they stay on Alpha. They move when it can.");
    expect(b.choice.current()).toBe(beta.id);
    // A notice door that comes after it was raised hears it too.
    b.setWaitingNotice({ raise: (c) => noticed.push(`again ${c}`), clear: () => noticed.push("cleared") });
    const both: number[] = [];
    const t0 = Date.now();
    let came = false;
    while (Date.now() - t0 < 15_000) {
      if (!came && Date.now() - t0 > 4_000) { betaUp = true; came = true; }
      if (a.lease.canAct() && b.lease.canAct()) both.push(Date.now() - t0);
      if (!a.lease.canAct() && b.lease.canAct()) break;
      await Bun.sleep(25);
    }
    // No second press: the bots moved by themselves once its bot side came up.
    console.log(`[late bot side] both ran at ${both.length} looks; the hand-over came ${Date.now() - t0} ms after the choice`);
    expect(both).toEqual([]);
    expect({ alpha: a.lease.canAct(), beta: b.lease.canAct() }).toEqual({ alpha: false, beta: true });
    await waitFor(() => noticed.includes("cleared"), 5_000);
    expect(noticed).toEqual(["raised Beta", "again Beta", "cleared"]);
  }, 60_000);
});

describe("Make main on B while A runs the bots (two real coordinators)", () => {
  for (const service of [false, true]) {
    test(`${service ? "with" : "without"} the service: B starts only after A has let go, the two never run them at once, and the bots end up on B`, async () => {
      const c = await makeLinkCluster(["Alpha", "Beta"], { clock, transport: { failFastMs: 300, dialTimeoutMs: 500 } });
      stops.push(() => c.close());
      const lease = service ? new MemoryLeaseService(clock, { minTtlSec: 0 }) : undefined;
      const [alpha, beta] = [c.devices.get("Alpha")!, c.devices.get("Beta")!];
      const start = (d: typeof alpha) => {
        const home = mkdtempSync(join(tmpdir(), "moss-makemain-"));
        mkdirSync(join(home, "lease"), { recursive: true });
        writeFileSync(join(home, "lease", "main.json"), JSON.stringify({ lastRunner: d.id }));
        const scope = lease?.scope(d.id);
        const mc = startMainComputer({ home, self: d.id, registry: d.registry, transport: d.transport, clock, scope: () => scope, monotonic: () => performance.now(), watchSleep: false, timings: TIMINGS });
        stops.push(() => mc.close());
        return mc;
      };
      const a = start(alpha);
      const b = start(beta);
      await alpha.transport.connect(beta.id);
      await a.coordinator.chooseSelf();
      await waitFor(() => a.lease.canAct(), 15_000);
      // B has heard that Alpha runs them (what a person's seconds of delay give it).
      await waitFor(() => b.choice.current() === alpha.id, 5_000);
      await b.coordinator.chooseSelf();
      let both = 0;
      const end = Date.now() + 12_000;
      while (Date.now() < end && !(b.lease.canAct() && !a.lease.canAct())) {
        if (a.lease.canAct() && b.lease.canAct()) both++;
        await Bun.sleep(10);
      }
      console.log(`[make main on B] ${service ? "with" : "without"} the service: both ran at ${both} looks`);
      expect(both).toBe(0);
      expect({ alpha: a.lease.canAct(), beta: b.lease.canAct() }).toEqual({ alpha: false, beta: true });
    }, 60_000);
  }
});

describe("Make main on B while A runs the bots and A can't let go (a turn that lasts)", () => {
  async function busy() {
    const c = await makeLinkCluster(["Alpha", "Beta"], { clock, transport: { failFastMs: 300, dialTimeoutMs: 500 } });
    stops.push(() => c.close());
    const [alpha, beta] = [c.devices.get("Alpha")!, c.devices.get("Beta")!];
    const start = (d: typeof alpha) => {
      const home = mkdtempSync(join(tmpdir(), "moss-busy-"));
      mkdirSync(join(home, "lease"), { recursive: true });
      writeFileSync(join(home, "lease", "main.json"), JSON.stringify({ lastRunner: d.id }));
      const mc = startMainComputer({ home, self: d.id, registry: d.registry, transport: d.transport, clock, scope: () => undefined, monotonic: () => performance.now(), watchSleep: false, timings: { ...TIMINGS, makeMainWaitMs: 2_500 } });
      stops.push(() => mc.close());
      return mc;
    };
    const a = start(alpha);
    const b = start(beta);
    await alpha.transport.connect(beta.id);
    await a.coordinator.chooseSelf();
    await waitFor(() => a.lease.canAct(), 15_000);
    // A's turn doesn't end: its hand-back never completes.
    // The turn's end, when the test says so: the hand-back then completes and releases the lease, as the bot service's does between turns.
    let endTurn: () => void = () => {};
    a.setHandBack(() => new Promise<void>((resolve) => { endTurn = resolve; }).then(() => a.lease.release()));
    await waitFor(() => b.choice.current() === alpha.id, 5_000);
    return { c, beta, a, b, endTurn: () => endTurn() };
  }

  test("A stays linked but doesn't let go in time: B does not start a second copy, the press says the bots are still on A, and the choice is kept", async () => {
    const w = await busy();
    const pressed = await w.b.coordinator.chooseSelf().then(() => "", (e: unknown) => (e instanceof Error ? e.message : String(e)));
    expect(pressed).toBe("Your bots are still running on Alpha, so they stay there for now. Your choice is kept: they move when the turn there ends.");
    expect(w.b.choice.current()).toBe(w.beta.id);
    let both = 0;
    const end = Date.now() + 3_000;
    while (Date.now() < end) { if (w.a.lease.canAct() && w.b.lease.canAct()) both++; await Bun.sleep(20); }
    expect({ both, alpha: w.a.lease.canAct(), beta: w.b.lease.canAct() }).toEqual({ both: 0, alpha: true, beta: false });
  }, 40_000);

  test("the press timed out, then A's turn ends: the bots end on B by themselves with no second press, and never run on both", async () => {
    const w = await busy();
    const pressed = await w.b.coordinator.chooseSelf().then(() => "", (e: unknown) => (e instanceof Error ? e.message : String(e)));
    expect(pressed).toMatch(/^Your bots are still running on Alpha/);
    let both = 0;
    let ended = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 12_000 && !(w.b.lease.canAct() && !w.a.lease.canAct())) {
      if (!ended && Date.now() - t0 > 1_500) { ended = true; w.endTurn(); }
      if (w.a.lease.canAct() && w.b.lease.canAct()) both++;
      await Bun.sleep(10);
    }
    expect({ both, alpha: w.a.lease.canAct(), beta: w.b.lease.canAct() }).toEqual({ both: 0, alpha: false, beta: true });
  }, 40_000);

  test("A's link drops while B waits: B does not wait for it to come back, it decides as for any lost peer", async () => {
    const w = await busy();
    const press = w.b.coordinator.chooseSelf().then(() => "", (e: unknown) => (e instanceof Error ? e.message : String(e)));
    await Bun.sleep(300);
    w.c.net.partition(w.beta.key.publicKey);
    const said = await press;
    expect(said).toBe("");
    await waitFor(() => w.b.lease.canAct(), 10_000);
  }, 40_000);
});

describe("what an environment remembers once it holds the bots (two real coordinators, no service)", () => {
  async function movedToB() {
    const c = await makeLinkCluster(["Alpha", "Beta"], { clock, transport: { failFastMs: 300, dialTimeoutMs: 500 } });
    stops.push(() => c.close());
    const [alpha, beta] = [c.devices.get("Alpha")!, c.devices.get("Beta")!];
    const start = (d: typeof alpha) => {
      const home = mkdtempSync(join(tmpdir(), "moss-memory-"));
      mkdirSync(join(home, "lease"), { recursive: true });
      writeFileSync(join(home, "lease", "main.json"), JSON.stringify({ lastRunner: d.id }));
      const mc = startMainComputer({ home, self: d.id, registry: d.registry, transport: d.transport, clock, scope: () => undefined, monotonic: () => performance.now(), watchSleep: false, timings: TIMINGS });
      stops.push(() => mc.close());
      return mc;
    };
    const a = start(alpha);
    const b = start(beta);
    await alpha.transport.connect(beta.id);
    await a.coordinator.chooseSelf();
    await waitFor(() => a.lease.canAct(), 15_000);
    await waitFor(() => b.choice.current() === alpha.id, 5_000);
    await b.coordinator.chooseSelf();
    await waitFor(() => b.lease.canAct() && !a.lease.canAct(), 15_000);
    return { alpha, beta, a, b };
  }

  test("the bots moved to B and then away again within minutes, with B's choice standing: B runs them again, not blocked by the old hand-over", async () => {
    const w = await movedToB();
    // The bots leave B (moved back, then the computer they went to stopped): nobody runs them, and B is the chosen main.
    await w.b.lease.release();
    // B re-acquires on its coordinator's next read/takeover cycles: the same 15 s the hand-over waits above
    // allow, not 8 s (once starved past 8 s on a loaded runner while every cycle was still to come).
    await waitFor(() => w.b.lease.canAct(), 15_000);
  }, 40_000);

  test("a take that came while B already held them doesn't skip the next wait for a holder that is still asking", async () => {
    const w = await movedToB();
    const toB = await w.alpha.transport.connect(w.beta.id);
    toB.notify(LEASE_LINK.take, {});
    await Bun.sleep(600);
    await w.b.lease.release();
    // A is asking again whether B is ready, as a holder deciding to hand the bots over does.
    await toB.request(LEASE_LINK.ready, { scope: "local" }, { timeoutMs: 2_000 });
    await Bun.sleep(1_800);
    expect(w.b.lease.canAct()).toBe(false);
  }, 40_000);
});
