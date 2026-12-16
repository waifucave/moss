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
async function rig(o: { service: boolean; ready: "no" | "no-handler"; choose?: boolean }) {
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

describe("a peer that is chosen, or has run longer, but doesn't say it can run the bots", () => {
  for (const service of [false, true]) {
    for (const ready of ["no", "no-handler"] as const) {
      test(`${service ? "with" : "without"} the service, the peer answers ${ready === "no" ? "not ready" : "nothing (no handler)"} to its own choice: the bots keep answering on the first computer`, async () => {
        const w = await rig({ service, ready, choose: true });
        const at = Date.now() + 1_000;
        // The person pressed Make main on Beta (an older MOSS that never takes them): its claim reaches Alpha over the link.
        (await w.toAlpha()).notify(LEASE_LINK.main, { at });
        await waitFor(() => w.mc.choice.current() === w.beta.id, 5_000);
        await holdsThroughout(w.mc, 3_000);
        expect(w.mc.lease.canAct()).toBe(true);
        expect(w.mc.coordinator.choice.lastRunner()).not.toBe(w.beta.id);
        if (ready === "no") expect(w.asked.length).toBeGreaterThan(0);
      }, 40_000);
    }
  }

  for (const ready of ["no", "no-handler"] as const) {
    test(`without the service, a peer that says it started the bots earlier but answers ${ready === "no" ? "not ready" : "nothing"}: the bots keep answering on the first computer`, async () => {
      const w = await rig({ service: false, ready });
      (await w.toAlpha()).notify(LEASE_LINK.runner, { startedAt: 1_000 });
      await holdsThroughout(w.mc, 3_000);
      expect(w.mc.lease.canAct()).toBe(true);
    }, 40_000);
  }
});
