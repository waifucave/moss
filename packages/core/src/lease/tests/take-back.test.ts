// After the bots were handed to a computer, with no handshake: they come back only on its own "I can't run them", never on silence. A computer that
// confirms (it announces it runs them) ends the wait; with no answer or no link the bots run nowhere and read as paused; a link lost right after
// the hand-over never leaves them running in two places. Alpha is the real coordinator; Beta is a stand-in or a second real one.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { makeLinkCluster } from "../../links/testing";
import { LEASE_LINK } from "../coordinator";
import { startMainComputer, type MainComputerHandle } from "../main";

const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

const TIMINGS = { ttlMs: 900, marginMs: 150, ttlSec: 0.9, renewEveryMs: 250, readEveryMs: 250, takeoverDelayMs: 300, nudgeWaitMs: 200, reachTimeoutMs: 300, retryMs: 100, noScopeGraceMs: 500, handOverConfirmMs: 1_000 };

async function waitFor(cond: () => boolean, ms = 8_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

async function pair(realBeta: boolean) {
  const c = await makeLinkCluster(["Alpha", "Beta"], { clock, transport: { failFastMs: 300, dialTimeoutMs: 500 } });
  stops.push(() => c.close());
  const alpha = c.devices.get("Alpha")!;
  const beta = c.devices.get("Beta")!;
  const start = (d: typeof alpha) => {
    const home = mkdtempSync(join(tmpdir(), "moss-takeback-"));
    mkdirSync(join(home, "lease"), { recursive: true });
    writeFileSync(join(home, "lease", "main.json"), JSON.stringify({ lastRunner: d.id }));
    const mc = startMainComputer({ home, self: d.id, registry: d.registry, transport: d.transport, clock, scope: () => undefined, monotonic: () => performance.now(), watchSleep: false, timings: TIMINGS });
    stops.push(() => mc.close());
    return mc;
  };
  const a = start(alpha);
  await alpha.transport.connect(beta.id);
  const b = realBeta ? start(beta) : undefined;
  await a.coordinator.chooseSelf();
  await waitFor(() => a.lease.canAct(), 15_000);
  return { c, alpha, beta, a, b };
}

/** The person made Beta the main later: its claim reaches Alpha. */
const claimBeta = async (w: Awaited<ReturnType<typeof pair>>) => (await w.beta.transport.connect(w.alpha.id)).notify(LEASE_LINK.main, { at: Date.now() + 1_000 });

describe("after the bots were handed to an environment (no handshake)", () => {
  test("an environment that says it can't run them after all (not ready when asked again): the holder takes them back", async () => {
    const w = await pair(false);
    let answers = 0;
    w.beta.transport.handle(LEASE_LINK.ready, () => ({ ready: ++answers === 1 }));
    await claimBeta(w);
    await waitFor(() => !w.a.lease.canAct(), 8_000);
    // It never announces itself; asked after the wait, it says no, and the bots come back.
    await waitFor(() => w.a.lease.canAct(), 10_000);
    expect(answers).toBeGreaterThanOrEqual(2);
  }, 40_000);

  test("no answer after the wait (its link goes quiet right after it said yes): nothing is taken back, and the bots read as paused (run nowhere)", async () => {
    const w = await pair(false);
    w.beta.transport.handle(LEASE_LINK.ready, () => ({ ready: true }));
    await claimBeta(w);
    await waitFor(() => !w.a.lease.canAct(), 8_000);
    // Nothing reaches Beta from here on: the asks time out, and no answer is not a "no".
    w.c.net.partition(w.beta.key.publicKey);
    await waitFor(() => w.a.coordinator.handOverUnconfirmed(), 8_000);
    await Bun.sleep(3_000);
    expect({ runs: w.a.lease.canAct(), unconfirmed: w.a.coordinator.handOverUnconfirmed() }).toEqual({ runs: false, unconfirmed: true });
  }, 40_000);

  test("an environment that confirms it runs them ends the wait: nothing is asked, taken back or shown as paused", async () => {
    const w = await pair(true);
    w.b!.setCanRun(() => true);
    await claimBeta(w).catch(() => undefined);
    await w.b!.coordinator.chooseSelf();
    await waitFor(() => w.b!.lease.canAct() && !w.a.lease.canAct(), 10_000);
    await Bun.sleep(2_500);
    expect({ alpha: w.a.lease.canAct(), beta: w.b!.lease.canAct(), unconfirmed: w.a.coordinator.handOverUnconfirmed() }).toEqual({ alpha: false, beta: true, unconfirmed: false });
  }, 40_000);

  test("the link drops while the hand-over is unconfirmed: the chosen environment, now a lost peer, starts them itself, and when the link returns the wait clears by itself", async () => {
    const w = await pair(true);
    w.b!.setCanRun(() => true);
    // A's hand-back cuts the link just before it releases, so B never hears the take and A never hears B say it runs them.
    w.a.setHandBack(async () => { w.c.net.partition(w.beta.key.publicKey); await w.a.lease.release(); });
    await w.b!.coordinator.chooseSelf();
    let both = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 10_000 && !(w.b!.lease.canAct() && !w.a.lease.canAct())) {
      if (w.a.lease.canAct() && w.b!.lease.canAct()) both++;
      await Bun.sleep(10);
    }
    // The bots run somewhere: B, the chosen computer, decided as for any lost peer.
    expect({ alpha: w.a.lease.canAct(), beta: w.b!.lease.canAct() }).toEqual({ alpha: false, beta: true });
    await waitFor(() => w.a.coordinator.handOverUnconfirmed(), 8_000);
    // The link returns: B says it runs them, and A's wait ends with no press.
    w.c.net.heal(w.beta.key.publicKey);
    await waitFor(() => !w.a.coordinator.handOverUnconfirmed(), 15_000);
    expect(both).toBe(0);
  }, 60_000);

  test("the link is lost right after the hand-over: the bots never run in two places", async () => {
    const w = await pair(true);
    w.b!.setCanRun(() => true);
    await w.b!.coordinator.chooseSelf();
    let both = 0;
    let cut = false;
    const end = Date.now() + 8_000;
    while (Date.now() < end) {
      // Cut as soon as Alpha has let go.
      if (!cut && !w.a.lease.canAct()) { w.c.net.partition(w.beta.key.publicKey); cut = true; }
      if (w.a.lease.canAct() && w.b!.lease.canAct()) both++;
      await Bun.sleep(25);
    }
    console.log(`[take-back] link cut ${cut ? "after the hand-over" : "never (the bots did not move)"}; both ran at ${both} looks; alpha ${w.a.lease.canAct()}, beta ${w.b!.lease.canAct()}`);
    expect(both).toBe(0);
  }, 40_000);

  test("both start the bots by themselves and A lets go on the earlier-start rule after B had already announced: B says it holds when asked, so A isn't left paused, and the two never run at once", async () => {
    const c = await makeLinkCluster(["Alpha", "Beta"], { clock, transport: { failFastMs: 300, dialTimeoutMs: 500 } });
    stops.push(() => c.close());
    const [alpha, beta] = [c.devices.get("Alpha")!, c.devices.get("Beta")!];
    const start = (d: typeof alpha) => {
      const home = mkdtempSync(join(tmpdir(), "moss-earlier-"));
      mkdirSync(join(home, "lease"), { recursive: true });
      writeFileSync(join(home, "lease", "main.json"), JSON.stringify({ lastRunner: d.id }));
      const mc = startMainComputer({ home, self: d.id, registry: d.registry, transport: d.transport, clock, scope: () => undefined, monotonic: () => performance.now(), watchSleep: false, timings: TIMINGS });
      stops.push(() => mc.close());
      return mc;
    };
    // Out of reach while each starts the bots on its own; Beta first (the earlier start), then Alpha.
    c.net.partition(beta.key.publicKey);
    const b = start(beta);
    await Bun.sleep(700);
    const a = start(alpha);
    // A's hand-back takes a moment (a turn ending), so everything Beta announces has arrived by the time the hand-over is recorded.
    a.setHandBack(async () => { await Bun.sleep(400); await a.lease.release(); });
    await waitFor(() => a.lease.canAct() && b.lease.canAct(), 10_000);
    c.net.heal(beta.key.publicKey);
    await alpha.transport.connect(beta.id);
    let both = 0;
    const t0 = Date.now();
    await waitFor(() => !a.lease.canAct() && b.lease.canAct(), 15_000);
    // The wait (1 s here) passes with Beta already holding and nothing more announced by it unless it is asked.
    let paused = 0;
    while (Date.now() - t0 < 7_000) {
      if (a.lease.canAct() && b.lease.canAct()) both++;
      // Past the first wait and one ask, A is never paused again (it would be, every other second, if B never said it holds).
      if (Date.now() - t0 > 3_500 && a.coordinator.handOverUnconfirmed()) paused++;
      await Bun.sleep(25);
    }
    expect({ paused, alpha: a.lease.canAct(), beta: b.lease.canAct() }).toEqual({ paused: 0, alpha: false, beta: true });
    expect(both).toBe(0);
  }, 60_000);

  test("an environment that holds the bots and is asked whether it is ready tells the asker it runs them (what confirms a hand-over whose announcement came too early)", async () => {
    const w = await pair(true);
    w.b!.setCanRun(() => true);
    await w.b!.coordinator.chooseSelf();
    await waitFor(() => w.b!.lease.canAct() && !w.a.lease.canAct(), 15_000);
    await Bun.sleep(600);
    let heard = 0;
    w.alpha.transport.onNotify(LEASE_LINK.runner, () => { heard++; });
    const toBeta = await w.alpha.transport.connect(w.beta.id);
    await toBeta.request(LEASE_LINK.ready, { scope: "local" }, { timeoutMs: 2_000 });
    await waitFor(() => heard > 0, 3_000);
  }, 40_000);
});
