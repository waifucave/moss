// Two (or three) computers' bot sides, each on its own temp home, linked on the in-memory network: a session on one
// messages, and stops, a session another runs (lead L10, "the agent and messaging tools never fail a delivery"). Alpha runs
// on Laptop unless a row says otherwise; a coding session runs on Studio; each computer holds the others' copies, as the
// sessions' sync leaves them. What crosses goes through each computer's outbox (../outbox.ts) and the other's doors
// (../bot-relay.ts).
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { ContractError, isContractError } from "../../contracts/common";
import type { DeliveredInput } from "../../contracts/session-host";
import type { MainComputer } from "../../bots/main-computer";
import { ALPHA_FOLDER, boot, pluginFromFolder, removeTemps, tempDir } from "../../bots/tests/fixtures";
import { AGENT_REPORT_LABEL, OUTBOUND_DELIVERY_EVENT, outboxHooks } from "../../bots/wiring";
import { linkBotRelay, linkDeliverySender, mountSessionDelivery, mountSessionDoors, outboxRelay, sessionDeliveryCheck } from "../bot-relay";
import { LinkOutbox } from "../outbox";
import { makeLinkCluster } from "../testing";

const wall = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
  removeTemps();
});

/** Every computer agrees Alpha runs on `runner` (the lease, as main-computer.ts reads it). */
const alphaOn = (runner: string) => (self: string): MainComputer => ({
  self, runner: () => runner, main: () => runner, runsHere: () => self === runner, epoch: () => undefined, release: async () => {}, watch: () => () => {},
});

type Name = "Studio" | "Laptop" | "Desk";
/** Which of the session doors a computer serves: both, only the delivery's (an older MOSS, from before the stop's), none
 *  (its doors aren't up). */
type Doors = "both" | "deliver" | "none";

async function twoComputers() {
  return computers(["Studio", "Laptop"]);
}

async function computers<N extends Name>(names: readonly N[], o: { runner?: Name; doors?: Partial<Record<N, Doors>>; peerAgents?: Partial<Record<N, Map<string, { device: string; bot?: string }>>> } = {}) {
  const c = await makeLinkCluster(names, { clock: wall, transport: { failFastMs: 100, dialTimeoutMs: 200 } });
  stops.push(() => c.close());
  const clock = new FakeClock();
  const plugins = (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs;
  const alphaOnRunner = alphaOn(o.runner ?? "Laptop");
  const side = async (name: N) => {
    const dev = c.devices.get(name)!;
    const home = tempDir();
    const outbox = new LinkOutbox({
      dir: join(home, "run", "outbox"), now: () => wall.now(), retryFirstMs: 30, retryMaxMs: 100, answerWaitMs: 2_000,
      send: linkDeliverySender({ transport: dev.transport, registry: dev.registry, self: () => name }),
      watchLinks: (fn) => dev.transport.watch((v) => { if (v.up) { const n = dev.registry.get(v.peer)?.computer; if (n) fn(n); } }),
    });
    stops.push(() => outbox.close());
    const relay = outboxRelay(linkBotRelay({ transport: dev.transport, registry: dev.registry, self: () => name }), outbox);
    const b = await boot({ home, clock, computer: name, plugins, main: alphaOnRunner(name), relay });
    stops.push(() => b.shutdown());
    const doors = o.doors?.[name] ?? "both";
    const peerAgents = o.peerAgents?.[name];
    if (doors === "both") {
      stops.push(mountSessionDoors({ transport: dev.transport, registry: dev.registry, host: b.host, bots: b.bots, computer: () => name, outbox, ...(peerAgents ? { peerAgents } : {}) }));
    } else if (doors === "deliver") {
      // An older MOSS: the delivery door as it was before the stop's.
      stops.push(mountSessionDelivery(dev.transport, dev.registry, (session, input, _from, meta) => b.host.deliver(session, meta.deliveryId === undefined ? input : { ...input, deliveryId: meta.deliveryId }), {
        check: sessionDeliveryCheck({ host: b.host, bots: b.bots, computer: () => name }),
      }));
    }
    return { ...b, dev, outbox };
  };
  const sides = new Map<N, Awaited<ReturnType<typeof side>>>();
  for (const name of names) sides.set(name, await side(name));
  const at = (name: N) => sides.get(name)!;
  const studio = at("Studio" as N);
  const laptop = at("Laptop" as N);
  // A coding session the person started on Studio.
  const driver = new FakeSessionDriver();
  studio.host.open({ id: "c_project1", kind: "coding", computer: "Studio", title: "Project" }, driver);
  // The others hold Studio's copy of it, as the sessions' sync leaves it (each computer opens every bot's conversation).
  for (const [name, s] of sides) if (name !== "Studio") s.host.ingest(studio.host.get("c_project1")!, studio.host.history("c_project1"), { from: studio.dev.id, late: false });
  return { c, clock, studio, laptop, at, driver };
}

/** Waits (wall clock, bounded) until `done` holds. */
async function until(done: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await Bun.sleep(20);
}

const fromAlpha = (text: string): DeliveredInput => ({ from: "session", session: "b_alpha", text, depth: 1 });

describe("a session's message to a session another computer runs", () => {
  test("a bot's message to a coding session on the other computer starts its turn there, once", async () => {
    const w = await twoComputers();
    const r = await w.laptop.host.deliver("c_project1", fromAlpha("please run the tests"));
    expect(r.disposition).toBe("turn");
    await flush();
    expect(w.driver.turns.map((t) => (t.input as { text: string }).text)).toEqual(["please run the tests"]);
    expect(w.driver.turns[0]!.origin).toBe("agent");
    // Laptop's copy took nothing: the delivery is Studio's record, and nothing waits on Laptop.
    expect(w.laptop.outbox.waiting).toBe(0);
    expect(w.laptop.host.history("c_project1").filter((x) => x.type === "input")).toEqual([]);
  });

  test("the coding session answers the bot back once the bot messaged it first", async () => {
    const w = await twoComputers();
    // Studio's own copy of Alpha's conversation forwards to Laptop, which runs her.
    const before = await w.studio.host.deliver("b_alpha", { from: "session", session: "c_project1", text: "not yet" }).catch((e: unknown) => e);
    expect(before).toBeInstanceOf(Error);
    await w.laptop.host.deliver("c_project1", fromAlpha("hello"));
    const back = await w.studio.host.deliver("b_alpha", { from: "session", session: "c_project1", text: "done" });
    expect(["turn", "folded", "queued"]).toContain(back.disposition);
    expect(back.seq).toBeGreaterThanOrEqual(0);
    expect(w.laptop.host.history("b_alpha").some((x) => x.type === "input" && (x.input as { text?: string }).text === "done")).toBe(true);
  });

  test("a message sent while the other computer is offline arrives once when it comes back, in order", async () => {
    const w = await twoComputers();
    w.c.net.partition(w.studio.dev.key.publicKey);
    for (const text of ["one", "two", "three"]) {
      expect(await w.laptop.host.deliver("c_project1", fromAlpha(text))).toMatchObject({ disposition: "queued", waitingFor: "Studio" });
    }
    expect(w.driver.turns).toEqual([]);
    w.c.net.heal(w.studio.dev.key.publicKey);
    const end = Date.now() + 5_000;
    while (w.laptop.outbox.waiting > 0 && Date.now() < end) await Bun.sleep(20);
    expect(w.laptop.outbox.waiting).toBe(0);
    const inputs = w.studio.host.history("c_project1").filter((x) => x.type === "input").map((x) => (x.input as { text: string }).text);
    expect(inputs).toEqual(["one", "two", "three"]);
  });

  test("a message held for a computer that is off is recorded in the sending session, and so is its arrival", async () => {
    const w = await twoComputers();
    const states = () => w.laptop.host.history("b_alpha").flatMap((x) => (x.type === "driver" && x.event.type === OUTBOUND_DELIVERY_EVENT ? [x.event] : []));
    w.c.net.partition(w.studio.dev.key.publicKey);
    expect(await w.laptop.host.deliver("c_project1", fromAlpha("held"))).toMatchObject({ disposition: "queued", waitingFor: "Studio" });
    expect(states()).toMatchObject([{ state: "waiting", computer: "Studio", toSession: "c_project1" }]);
    w.c.net.heal(w.studio.dev.key.publicKey);
    await until(() => states().length > 1);
    expect(states().map((e) => e["state"])).toEqual(["waiting", "taken"]);
    expect(states()[0]!["delivery"]).toBe(states()[1]!["delivery"]);
    // A message that lands at once records nothing.
    await w.laptop.host.deliver("c_project1", fromAlpha("at once"));
    expect(states()).toHaveLength(2);
  });

  test("the engine's Not delivered notice for a session the other computer runs reaches it there, as the engine's", async () => {
    const w = await twoComputers();
    const r = await w.studio.host.deliver("b_alpha", { from: "notice", label: "Not delivered", text: "Your message to c_gone was not delivered: it ended." });
    expect(r.seq).toBeGreaterThanOrEqual(0);
    const got = w.laptop.host.history("b_alpha").filter((x) => x.type === "input" && x.input.from === "notice");
    expect(got.map((x) => (x.type === "input" ? (x.input as { text: string }).text : ""))).toEqual(["Your message to c_gone was not delivered: it ended."]);
    expect(w.studio.host.history("b_alpha").some((x) => x.type === "input" && x.input.from === "notice")).toBe(false);
  });

  test("an agent this computer keeps, run on the other computer, messages a session there: that computer's own record of the agent vouches for it", async () => {
    // Laptop keeps Alpha's agent (its view names Studio, where it runs); Studio runs it for Laptop, its own record made
    // when Laptop opened it there (agents/manager.ts `peerHosted`).
    const placed = new Map<string, { device: string; bot?: string }>();
    const w = await computers(["Studio", "Laptop"], { peerAgents: { Studio: placed } });
    placed.set("a_remote1", { device: w.laptop.dev.id, bot: "alpha" });
    w.laptop.host.open({ id: "a_remote1", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", title: "remote" }, new FakeSessionDriver());
    const r = await w.laptop.host.deliver("c_project1", { from: "session", session: "a_remote1", text: "the tests pass" });
    expect(r.disposition).toBe("turn");
    await flush();
    expect(w.driver.turns.map((t) => [(t.input as { text: string }).text, t.origin])).toEqual([["the tests pass", "agent"]]);
    expect(w.laptop.outbox.waiting).toBe(0);
  });

  test("an agent another computer opened is refused when a different computer names it as its own", async () => {
    const placed = new Map<string, { device: string; bot?: string }>([["a_remote1", { device: "some-other-computer", bot: "alpha" }]]);
    const w = await computers(["Studio", "Laptop"], { peerAgents: { Studio: placed } });
    w.laptop.host.open({ id: "a_remote1", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", title: "remote" }, new FakeSessionDriver());
    const err = await w.laptop.host.deliver("c_project1", { from: "session", session: "a_remote1", text: "hi" }).catch((e: unknown) => e);
    expect(isContractError(err, "refused")).toBe(true);
    expect((err as Error).message).toContain("doesn't run here for Laptop");
    expect(w.driver.turns).toEqual([]);
    expect(w.laptop.outbox.waiting).toBe(0);
  });

  test("an agent this computer keeps, run on another computer, can't message a session on a third: said at once, nothing held back", async () => {
    const w = await computers(["Studio", "Laptop", "Desk"]);
    const desk = w.at("Desk");
    desk.host.open({ id: "c_desk1", kind: "coding", computer: "Desk", title: "Desk project" }, new FakeSessionDriver());
    w.laptop.host.ingest(desk.host.get("c_desk1")!, desk.host.history("c_desk1"), { from: desk.dev.id, late: false });
    w.laptop.host.open({ id: "a_remote1", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", title: "remote" }, new FakeSessionDriver());
    const err = await w.laptop.host.deliver("c_desk1", { from: "session", session: "a_remote1", text: "hi" }).catch((e: unknown) => e);
    expect(isContractError(err, "refused")).toBe(true);
    expect((err as Error).message).toContain("can't confirm the session that sent it");
    expect(w.laptop.outbox.waiting).toBe(0);
    expect((await w.laptop.host.deliver("c_project1", fromAlpha("still goes"))).disposition).toBe("turn");
  });

  test("the report of an agent this computer keeps, run on another computer, reaches its bot on a third computer once, as the engine's notice", async () => {
    // Alpha's conversation moved to Desk meanwhile; Laptop keeps her agent, which ran on Studio. No computer but Laptop
    // holds a record of that agent, so its report goes as Laptop's notice, under the report's own delivery id.
    const w = await computers(["Studio", "Laptop", "Desk"], { runner: "Desk" });
    const desk = w.at("Desk");
    w.laptop.host.open({ id: "a_remote1", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", title: "remote", backend: "fake" }, new FakeSessionDriver());
    await w.laptop.host.stop("a_remote1", "stopped");
    const reports = () => desk.host.history("b_alpha").filter((x) => x.type === "input" && x.input.from === "notice" && (x.input as { label: string }).label === AGENT_REPORT_LABEL);
    await until(() => reports().length > 0);
    expect(reports()).toHaveLength(1);
    const first = reports()[0]!;
    const text = first.type === "input" ? (first.input as { text: string }).text : "";
    expect(text).toContain("a_remote1");
    expect(text).toContain("which ran on Studio");
    // Owed no longer on Laptop: given as delivered, never as given up.
    const done = () => w.laptop.host.history("a_remote1").filter((x) => x.type === "driver" && x.event.type === "delivery_done");
    await until(() => done().length > 0);
    expect(done().map((x) => (x.type === "driver" ? x.event["undeliverable"] : "?"))).toEqual([undefined]);
    // The same report sent again (a restart before its end was recorded) lands nowhere twice.
    const again: DeliveredInput = { from: "task-notification", agent: "a_remote1", backend: "fake", stopReason: "stopped", text: "Stopped.", transcript: "t", deliveryId: "engine:report:a_remote1:stop" } as DeliveredInput;
    await w.laptop.host.deliver("b_alpha", again, { engine: true });
    w.laptop.outbox.flush();
    await until(() => w.laptop.outbox.waiting === 0);
    await Bun.sleep(100);
    expect(reports()).toHaveLength(1);
    expect(desk.host.history("b_alpha").some((x) => x.type === "input" && x.input.from === "task-notification")).toBe(false);
  });

  test("TaskStop of a session that runs on the other computer stops it there", async () => {
    const w = await twoComputers();
    await w.laptop.host.stop("c_project1", "stopped");
    const end = Date.now() + 5_000;
    while (w.studio.host.get("c_project1")?.status !== "stopped" && Date.now() < end) await Bun.sleep(20);
    expect(w.studio.host.get("c_project1")?.status).toBe("stopped");
    expect(w.driver.stopped).toBe(true);
  });

  test("a stop to an older MOSS (its delivery door, no stop door) is refused at once, saying to update it, and holds back nothing else", async () => {
    const w = await computers(["Studio", "Laptop"], { doors: { Studio: "deliver" } });
    const err = await w.laptop.host.stop("c_project1", "stopped").catch((e: unknown) => e);
    expect(isContractError(err, "refused")).toBe(true);
    expect((err as ContractError).message).toContain("Studio's MOSS is older");
    expect((err as ContractError).message).toContain("update MOSS on Studio");
    expect(w.studio.host.get("c_project1")?.status).not.toBe("stopped");
    expect(w.laptop.outbox.waiting).toBe(0);
    // A later message to that computer isn't held behind it.
    expect((await w.laptop.host.deliver("c_project1", fromAlpha("go on"))).disposition).toBe("turn");
  });

  test("a stop to a computer whose doors aren't up waits for it, as before", async () => {
    const w = await computers(["Studio", "Laptop"], { doors: { Studio: "none" } });
    const err = await w.laptop.host.stop("c_project1", "stopped").catch((e: unknown) => e);
    expect(isContractError(err, "computer_offline")).toBe(true);
    expect(w.laptop.outbox.waiting).toBe(1);
  });
});

describe("the outbox's hooks into this computer's bot side", () => {
  const report: DeliveredInput = { from: "task-notification", agent: "a_one", backend: "fake", stopReason: "end_turn", text: "The build passed.", transcript: "t" };

  test("an agent's report the outbox gives up on goes to its bot's main conversation", async () => {
    const b = await boot({ home: tempDir(), clock: new FakeClock(), computer: "Studio", plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs, main: alphaOn("Studio")("Studio") });
    stops.push(() => b.shutdown());
    b.host.open({ id: "a_one", kind: "agent", bot: "alpha", parent: "s_far1", computer: "Studio", backend: "fake" }, new FakeSessionDriver());
    outboxHooks(b.host, alphaOn("Studio")("Studio"), "Studio").onUndeliverable!({ kind: "deliver", id: "d_givenUp00000000000001", computer: "Laptop", session: "s_far1", input: report, at: 0 }, "s_far1 has ended");
    await flush();
    const got = b.host.history("b_alpha").filter((x) => x.type === "input" && x.input.from === "task-notification");
    expect(got.map((x) => (x.type === "input" ? (x.input as { text: string }).text : ""))).toEqual(["The build passed."]);
  });

  test("a computer that holds the lease but can't act on it yet never sends a bot's conversation's message to itself", async () => {
    const b = await boot({ home: tempDir(), clock: new FakeClock(), computer: "Studio", plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs, main: alphaOn("Laptop")("Studio") });
    stops.push(() => b.shutdown());
    const waking: MainComputer = { ...alphaOn("Studio")("Studio"), runsHere: () => false };
    expect(outboxHooks(b.host, waking, "Studio").route!("b_alpha")).toEqual({ here: true });
    expect(outboxHooks(b.host, alphaOn("Laptop")("Studio"), "Studio").route!("b_alpha")).toEqual({ computer: "Laptop" });
  });

  test("the outbox tries what waits as soon as the lease moves", async () => {
    // Every part that watches the lease hears it move, the outbox's kick among them.
    const watchers = new Set<() => void>();
    const moved = () => { for (const fn of watchers) fn(); };
    let flushed = 0;
    const main: MainComputer = { ...alphaOn("Laptop")("Studio"), watch: (fn) => { watchers.add(fn); return () => void watchers.delete(fn); } };
    const relay = { sendUser: async () => ({ seq: 0 }), deliver: async () => ({ disposition: "queued" as const, seq: 0 }), flush: () => void flushed++ };
    const b = await boot({ home: tempDir(), clock: new FakeClock(), computer: "Studio", plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs, main, relay });
    stops.push(() => b.shutdown());
    const before = flushed;
    moved();
    expect(flushed).toBe(before + 1);
  });
});
