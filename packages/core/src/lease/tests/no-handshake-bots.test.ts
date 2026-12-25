// Two environments with no account and no service, each with its whole bot side: the real coordinator and lease, the outbox and the doors between
// them, and the sessions' sync. There is no lease record the two share, so each counts a lease of its own and neither count says anything of the
// other's. What orders them is what they do share: who was made the main one and when (`link.lease.main`), who says it runs the bots, and the
// records themselves. These rows hold what the person sees of it when the main one moves.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { LeaseMainComputer } from "../../bots/main-computer";
import { ALPHA_FOLDER, boot, pluginFromFolder, removeTemps, tempDir } from "../../bots/tests/fixtures";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { DeliveredInput } from "../../contracts/session-host";
import { hostForSync } from "../../daemon-session-sync";
import { linkBotRelay, linkDeliverySender, mountSessionDoors, outboxRelay } from "../../links/bot-relay";
import { LinkOutbox } from "../../links/outbox";
import { makeLinkCluster } from "../../links/testing";
import { projectRecords } from "../../sessions/wire";
import { SessionRecordSync } from "../../sync/session-records";
import { LEASE_LINK } from "../coordinator";
import { startMainComputer } from "../main";

setDefaultTimeout(60_000);
const wall = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => { for (const s of stops.reverse()) await s(); stops = []; removeTemps(); });

const TIMINGS = { ttlMs: 900, marginMs: 150, ttlSec: 0.9, renewEveryMs: 250, readEveryMs: 250, takeoverDelayMs: 300, nudgeWaitMs: 200, reachTimeoutMs: 300, retryMs: 100, noScopeGraceMs: 500 };
async function waitFor(what: string, cond: () => boolean, ms = 12_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await Bun.sleep(20); await flush(); }
}
type Name = "Studio" | "Laptop";

async function pair() {
  const c = await makeLinkCluster(["Studio", "Laptop"], { clock: wall, transport: { failFastMs: 300, dialTimeoutMs: 500 } });
  stops.push(() => c.close());
  const plugins = (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs, clock = new FakeClock();
  const homes = { Studio: tempDir(), Laptop: tempDir() };
  const start = async (name: Name) => {
    const dev = c.devices.get(name)!, off: (() => unknown)[] = [];
    const mc = startMainComputer({ home: homes[name], self: dev.id, registry: dev.registry, transport: dev.transport, clock: wall, scope: () => undefined, monotonic: () => performance.now(), watchSleep: false, timings: TIMINGS });
    off.push(() => mc.close());
    mc.setCanRun(() => false);
    const main = new LeaseMainComputer({ lease: mc.lease, self: name, computerOf: (d) => mc.computerOf(d), otherComputers: () => mc.otherComputers(), waitingOnPeer: () => mc.coordinator.handOverUnconfirmed(), expected: () => mc.choice.expected() });
    off.push(() => main.close());
    const reach = { transport: dev.transport, registry: dev.registry, self: () => name };
    const outbox = new LinkOutbox({ dir: join(homes[name], "run", "outbox"), now: () => wall.now(), retryFirstMs: 30, retryMaxMs: 100, answerWaitMs: 400, offlineWindowMs: 500, send: linkDeliverySender(reach), fence: () => mc.lease.fence() });
    off.push(() => outbox.close());
    const b = await boot({ home: homes[name], clock, computer: name, plugins, main, relay: outboxRelay(linkBotRelay({ ...reach, fence: () => mc.lease.fence() }), outbox) });
    off.push(() => b.shutdown());
    const stale = (epoch: number, scope?: string) => mc.lease.isStale(epoch, scope);
    off.push(mountSessionDoors({ transport: dev.transport, registry: dev.registry, host: b.host, bots: b.bots, computer: () => name, outbox, isStale: stale }));
    const sync = new SessionRecordSync({ self: dev.id, computer: () => name, transport: dev.transport, registry: dev.registry, host: hostForSync(b.host), holder: () => mc.lease.state().holder, isStale: stale, scope: () => mc.lease.scopeId(), lateRetryMs: 50 });
    off.push(() => sync.close());
    mc.setHandBack((o) => b.bots.handBack(o));
    mc.setCanRun(() => true);
    const side = { ...b, name, dev, mc, outbox, stop: async () => { for (const s of off.splice(0).reverse()) await s(); } };
    stops.push(side.stop);
    return side;
  };
  const link = async () => { for (let i = 0; ; i++) { try { await c.devices.get("Studio")!.transport.connect(c.devices.get("Laptop")!.id); return; } catch (e) { if (i > 60) throw e; await Bun.sleep(100); } } };
  const cut = (on: boolean) => { const k = c.devices.get("Studio")!.key.publicKey; if (on) c.net.partition(k); else c.net.heal(k); };
  return { c, start, link, cut };
}
type Side = Awaited<ReturnType<Awaited<ReturnType<typeof pair>>["start"]>>;
const runs = (s: Side): boolean => s.mc.lease.canAct();
/** One turn of alpha's, with the person's words and her answer. */
const turn = async (s: Side, text: string) => {
  await s.host.sendUser("b_alpha", { text, device: s.dev.id, sentAt: Date.now(), clientMessageId: `m-${text}` });
  await flush();
  s.drivers.for("b_alpha").end({ text: `reply ${text}` });
  await flush();
};
const said = (s: Side): string[] => projectRecords(s.host.history("b_alpha"), { kind: "bot" }).flatMap((e) => (e.type === "user_message" ? [String(e.text)] : e.type === "note" ? [`note:${String(e.label)}`] : []));
/** The person makes one of them the main one, and it runs the bots. */
const makeMain = async (to: Side, from?: Side) => {
  await to.mc.coordinator.chooseSelf();
  await waitFor(`${to.name} to run the bots`, () => runs(to) && (from === undefined || !runs(from)));
};
/** Laptop has run the bots twice since it started, Studio once: Laptop's own count is ahead of Studio's. */
async function uneven() {
  const w = await pair();
  let studio = await w.start("Studio");
  const laptop = await w.start("Laptop");
  await w.link();
  await makeMain(studio, laptop);
  await makeMain(laptop, studio);
  await makeMain(studio, laptop);
  await makeMain(laptop, studio);
  await studio.stop();
  studio = await w.start("Studio");
  await w.link();
  await makeMain(studio, laptop);
  expect(laptop.mc.lease.highestEpoch()).toBeGreaterThan(studio.mc.lease.fence().epoch);
  // A coding session of the person's on Laptop, which alpha writes to.
  laptop.host.open({ id: "c_tide", kind: "coding", computer: "Laptop", title: "Tide" }, new FakeSessionDriver({ canFold: true }));
  studio.host.ingest(laptop.host.get("c_tide")!, laptop.host.history("c_tide"), { from: laptop.dev.id, late: false });
  return { ...w, studio, laptop };
}
const fromAlpha = (text: string): DeliveredInput => ({ from: "session", session: "b_alpha", text, depth: 1 });
const heard = (s: Side): string[] => s.host.history("c_tide").flatMap((r) => (r.type === "input" ? [(r.input as { text: string }).text] : []));

test("the bots' message reaches the other environment whatever the two have counted", async () => {
  const { studio, laptop } = await uneven();
  expect("waitingFor" in (await studio.host.deliver("c_tide", fromAlpha("the tide turns")))).toBe(false);
  expect(heard(laptop)).toEqual(["the tide turns"]);
  // Nor is what she and the person say now marked as from an earlier lease there.
  await turn(studio, "one");
  await waitFor("Laptop's copy", () => said(laptop).includes("one"));
  expect(laptop.host.history("b_alpha").filter((r) => (r as { late?: boolean }).late === true)).toEqual([]);
});

test("the main one is moved and moved back, the word that the first move had arrived never heard: the bots run where the person put them last", async () => {
  const w = await pair();
  // Laptop doesn't hear Studio say that it runs the bots (it says so once at most in a short while, and a notice can be lost).
  const on = w.c.devices.get("Laptop")!.transport, handle = on.onNotify.bind(on);
  on.onNotify = (method, fn) => handle(method, (p, from) => { if (method !== LEASE_LINK.runner) fn(p, from); });
  const studio = await w.start("Studio"), laptop = await w.start("Laptop");
  await w.link();
  await makeMain(laptop, studio);
  await makeMain(studio, laptop);
  const t0 = performance.now();
  await makeMain(laptop, studio);
  console.log(`[moved back] Laptop ran the bots after ${Math.round(performance.now() - t0)} ms`);
  expect(runs(laptop)).toBe(true);
  expect(runs(studio)).toBe(false);
});

test("the main one is moved while both are on: the bots never run on both, and each message still under way arrives once or is refused", async () => {
  const { studio, laptop } = await uneven();
  const answers: Record<string, "taken" | "waits" | "refused"> = {};
  let both = 0, moved = false;
  const sending: Promise<void>[] = [];
  const watch = (async () => { while (!moved) { if (runs(studio) && runs(laptop)) both++; await Bun.sleep(2); } })();
  const sender = (async () => {
    for (let i = 0; !moved || i < 10; i++) {
      const text = `message ${i}`;
      sending.push(studio.host.deliver("c_tide", fromAlpha(text)).then((r) => { answers[text] = "waitingFor" in r ? "waits" : "taken"; }, () => { answers[text] = "refused"; }));
      await Bun.sleep(25);
    }
  })();
  await Bun.sleep(100);
  await makeMain(laptop, studio);
  // One more from the environment that let go of her.
  await Bun.sleep(100);
  moved = true;
  await Promise.all([watch, sender]);
  await Promise.all(sending);
  await waitFor("nothing left under way", () => studio.outbox.waiting === 0);
  expect(both).toBe(0);
  const got = heard(laptop);
  expect(new Set(got).size).toBe(got.length);
  expect(Object.entries(answers).filter(([, a]) => a === "taken").map(([t]) => t).filter((t) => !got.includes(t))).toEqual([]);
  expect(Object.entries(answers).filter(([, a]) => a === "refused").map(([t]) => t).filter((t) => got.includes(t))).toEqual([]);
  expect(Object.values(answers)).toContain("taken");
  expect(Object.values(answers)).toContain("refused");
});

test("the main one is moved while it is off: back again it runs no bot, and what its bot wrote before stands whole after what was written since, on both", async () => {
  const w = await uneven();
  const { laptop } = w;
  let { studio } = w;
  await turn(studio, "one");
  await waitFor("Laptop's copy", () => said(laptop).includes("one"));
  w.cut(true);
  await waitFor("the link down", () => !studio.dev.transport.links().some((l) => l.up));
  await turn(studio, "two");
  await studio.stop();
  await makeMain(laptop);
  await turn(laptop, "three");
  studio = await w.start("Studio");
  let ran = 0, done = false;
  const watch = (async () => { while (!done) { if (runs(studio)) ran++; await Bun.sleep(5); } })();
  w.cut(false);
  await w.link();
  const whole = ["one", "three", "note:Earlier on Studio", "two"];
  await waitFor("one conversation on both", () => said(laptop).length === whole.length && said(studio).length === whole.length);
  await Bun.sleep(1_500);
  done = true;
  await watch;
  expect([said(laptop), said(studio)]).toEqual([whole, whole]);
  expect({ ran, studio: runs(studio), laptop: runs(laptop), named: studio.bots.computerFor("alpha") }).toEqual({ ran: 0, studio: false, laptop: true, named: "Laptop" });
  // What was written since is no earlier lease's on the environment that came back, whose own count is another.
  const late = studio.host.history("b_alpha").flatMap((r) => (r.type === "input" && r.input.from === "user" && (r as { late?: boolean }).late === true ? [(r.input as { text: string }).text] : []));
  expect(late).toEqual(["two"]);
});

test("the main one is moved while the two can't reach each other and both are on: as they meet, the one it was moved from lets go, and nothing its bot says then is taken for her", async () => {
  const { studio, laptop, cut, link } = await uneven();
  cut(true);
  await waitFor("the link down", () => !studio.dev.transport.links().some((l) => l.up));
  await makeMain(laptop);
  // (Apart, neither can know of the other: each runs them.)
  expect(runs(studio)).toBe(true);
  cut(false);
  await link();
  const refused = await studio.host.deliver("c_tide", fromAlpha("from the one it was moved from")).then((r) => ("waitingFor" in r ? "waits" : "taken"), () => "refused");
  await waitFor("Studio to let go", () => !runs(studio));
  await waitFor("nothing left under way", () => studio.outbox.waiting === 0);
  expect(refused).toBe("refused");
  expect(heard(laptop)).toEqual([]);
  expect(runs(laptop)).toBe(true);
  expect("waitingFor" in (await laptop.host.deliver("c_tide", fromAlpha("from the one it was moved to")))).toBe(false);
  expect(heard(laptop)).toEqual(["from the one it was moved to"]);
});
