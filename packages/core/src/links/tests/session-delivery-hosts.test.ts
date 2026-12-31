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
import { AGENT_MESSAGE_LABEL, AGENT_REPORT_LABEL, OUTBOUND_DELIVERY_EVENT, outboxHooks, placedAgentMessage } from "../../bots/wiring";
import { linkBotRelay, linkDeliverySender, mountSessionDelivery, mountSessionDoors, outboxRelay, sessionDeliveryCheck } from "../bot-relay";
import { LinkOutbox } from "../outbox";
import { MainLease } from "../../lease/lease";
import { relayUserMessage } from "../relay";
import { mountPeerUserMessageDoor, peerSessionMethods, sessionsMethods } from "../../bots/rpc";
import { allowedMethods, LINK_FEATURE_PING, LINK_FEATURE_SUMMARY, SESSIONS_METHODS, type Caller } from "@waifucave/moss-protocol";
import { readdirSync } from "node:fs";
import { givenTo } from "../../sessions/get-file-tool";
import { ping } from "../../sessions/ping";
import { sendWithNotice } from "../../sessions/send-message";
import { HELD_MS, SessionWatches, SETTLES_MS } from "../../sessions/session-watches";
import { projectRecords } from "../../sessions/wire";
import { botToolDefs } from "../../bots/tools";
import { makeLinkCluster } from "../testing";
import { mountMessageDoor } from "./message-door";
import { BrowserService } from "../../browser";
import { ownerTold, tabGivenBackText, tabHandback, tabTakenText } from "../../browser/handback";
import { VisitingSessions } from "../../browser/visitors";
import { FakeApp } from "../../../test/browser/fakes";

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

type Name = "Studio" | "Laptop" | "Desk" | "Rogue";
/** Which of the session doors a computer serves: both, only the delivery's (an older MOSS, from before the stop's), none
 *  (its doors aren't up). */
type Doors = "both" | "deliver" | "none";

async function twoComputers() {
  return computers(["Studio", "Laptop"]);
}

/** `windowMs`: how long a message or a stop is tried for a computer out of reach (short here; 30 s in MOSS). */
async function computers<N extends Name>(names: readonly N[], o: { runner?: Name; doors?: Partial<Record<N, Doors>>; peerAgents?: Partial<Record<N, Map<string, { device: string; bot?: string }>>>; windowMs?: number; lease?: Record<N, Pick<MainLease, "fence" | "isStale">>; pairOnly?: readonly (readonly [N, N])[]; /** What each names in its hello. */ features?: readonly string[] } = {}) {
  const c = await makeLinkCluster(names, { clock: wall, pairAll: o.pairOnly === undefined, transport: { failFastMs: 100, dialTimeoutMs: 200, ...(o.features === undefined ? {} : { features: [...o.features] }) } });
  for (const [a, b] of o.pairOnly ?? []) await c.pair(a, b);
  stops.push(() => c.close());
  const clock = new FakeClock();
  const plugins = (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs;
  const alphaOnRunner = alphaOn(o.runner ?? "Laptop");
  const side = async (name: N) => {
    const dev = c.devices.get(name)!;
    const home = tempDir();
    const outbox = new LinkOutbox({
      dir: join(home, "run", "outbox"), now: () => wall.now(), retryFirstMs: 30, retryMaxMs: 100, answerWaitMs: 2_000, offlineWindowMs: o.windowMs ?? 300,
      ...(o.lease === undefined ? {} : { fence: () => o.lease![name].fence() }),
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
      stops.push(mountSessionDoors({ transport: dev.transport, registry: dev.registry, host: b.host, bots: b.bots, computer: () => name, outbox, ...(peerAgents ? { peerAgents } : {}), ...(o.lease === undefined ? {} : { isStale: (epoch: number, scope?: string) => o.lease![name].isStale(epoch, scope) }) }));
    } else if (doors === "deliver") {
      // An older MOSS: the delivery door as it was before the stop's.
      stops.push(mountSessionDelivery(dev.transport, dev.registry, (session, input, _from, meta) => b.host.deliver(session, meta.deliveryId === undefined ? input : { ...input, deliveryId: meta.deliveryId }), {
        check: sessionDeliveryCheck({ host: b.host, bots: b.bots, computer: () => name }),
      }));
    }
    // The person's own message from this computer's app, and the door other computers' relays of it come in by (as the daemon's peer role does).
    const methods = sessionsMethods({ home, computer: name, bots: b.bots, host: b.host, clock, localDevice: dev.id });
    const peer = peerSessionMethods({ bots: b.bots, host: b.host, clock: wall, devices: dev.registry });
    // The doors for the person's message, as the daemon mounts them (daemon-parts.ts): the one door, but on an older MOSS, and the older one's own.
    if (doors === "both") stops.push(mountMessageDoor({ name, host: b.host, methods: peer, dev }));
    stops.push(mountPeerUserMessageDoor(dev.transport, dev.registry, peer));
    return { ...b, dev, outbox, home, methods, peer };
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

/** What a call was answered with, so a row that is red says it. */
const answerOf = (err: unknown) => (err instanceof ContractError ? { code: err.code, message: err.message } : { code: undefined, message: err instanceof Error ? err.stack : JSON.stringify(err) ?? "nothing" });

const fromAlpha = (text: string): DeliveredInput => ({ from: "session", session: "b_alpha", text });

describe("a ping from a script on one environment", () => {
  const two = () => computers(["Studio", "Laptop"], { features: [LINK_FEATURE_PING] });
  const inputs = (h: { history(id: string): readonly { type: string }[] }, id: string) => h.history(id).filter((r) => r.type === "input").map((r) => (r as unknown as { input: DeliveredInput; disposition: string }));

  test("it reaches a session on another environment by its name, as a notice from there, and starts a turn that isn't the person's", async () => {
    const w = await two();
    expect(await ping(w.laptop.host, "Laptop", { to: "project", text: "The build is done", id: "p-00000001" })).toEqual({
      state: "started", targets: [{ id: "c_project1", kind: "session", name: "Project", computer: "Studio" }],
    });
    await flush();
    expect(w.driver.turns[0]!.input).toMatchObject({ from: "notice", label: "ping, on Laptop", text: "The build is done", ping: "wait" });
    expect(w.driver.turns[0]!.origin).toBe("plugin");
  });

  test("it reaches a bot by its name, on whichever environment runs the bots", async () => {
    const w = await two();
    const r = await ping(w.studio.host, "Studio", { to: "alpha", text: "Backup finished", id: "p-00000002" });
    expect(r).toMatchObject({ state: "started", targets: [{ id: "b_alpha", kind: "bot" }] });
    expect(inputs(w.laptop.host, "b_alpha").map((i) => i.input)).toMatchObject([{ from: "notice", label: "ping, on Studio", text: "Backup finished" }]);
  });

  test("asked twice with one id, it arrives once", async () => {
    const w = await two();
    for (let i = 0; i < 2; i++) expect((await ping(w.laptop.host, "Laptop", { to: "c_project1", text: "Once", id: "p-00000003" })).state).toBe("started");
    expect(inputs(w.studio.host, "c_project1")).toHaveLength(1);
  });

  test("it waits while the environment is off, longer than a message does, and arrives once when it is back", async () => {
    const w = await two();
    w.c.net.partition(w.studio.dev.key.publicKey);
    expect(await ping(w.laptop.host, "Laptop", { to: "Project", text: "Waited", id: "p-00000004" })).toMatchObject({ state: "waiting", targets: [{ computer: "Studio" }] });
    await Bun.sleep(700);
    expect(w.laptop.outbox.waiting).toBe(1);
    expect(inputs(w.studio.host, "c_project1")).toHaveLength(0);
    w.c.net.heal(w.studio.dev.key.publicKey);
    await until(() => w.laptop.outbox.waiting === 0);
    await Bun.sleep(200);
    expect(inputs(w.studio.host, "c_project1").map((i) => i.input)).toMatchObject([{ from: "notice", text: "Waited" }]);
  });

  test("during a turn it waits for its end, and joins it when it is asked to", async () => {
    const w = await two();
    await ping(w.laptop.host, "Laptop", { to: "Project", text: "First", id: "p-00000005" });
    expect((await ping(w.laptop.host, "Laptop", { to: "Project", text: "Later", id: "p-00000006" })).state).toBe("queued");
    expect((await ping(w.laptop.host, "Laptop", { to: "Project", text: "Now", now: true, id: "p-00000007" })).state).toBe("joined");
  });

  test("an older environment takes it as any notice", async () => {
    const w = await computers(["Studio", "Laptop"]);
    await ping(w.laptop.host, "Laptop", { to: "Project", text: "Plain", id: "p-00000008" });
    expect(inputs(w.studio.host, "c_project1")[0]!.input).not.toHaveProperty("ping");
  });

  test("a name that fits several sends nothing and names them; one that fits none is said so", async () => {
    const w = await two();
    w.studio.host.open({ id: "c_project2", kind: "coding", computer: "Studio", title: "Project two" }, new FakeSessionDriver());
    expect(await ping(w.studio.host, "Studio", { to: "proj", text: "Which?", id: "p-00000009" })).toMatchObject({ state: "several", targets: [{ id: "c_project1" }, { id: "c_project2" }] });
    expect(inputs(w.studio.host, "c_project1")).toHaveLength(0);
    // The whole name is that one's alone.
    expect(await ping(w.studio.host, "Studio", { to: "Project", text: "You", id: "p-00000010" })).toMatchObject({ state: "started", targets: [{ id: "c_project1" }] });
    expect(answerOf(await ping(w.studio.host, "Studio", { to: "Nobody", text: "?", id: "p-00000011" }).catch((e: unknown) => e))).toEqual({ code: "not_found", message: 'No bot or session is called "Nobody", here or on your other environments.' });
  });

  test("an environment that isn't paired any more is refused", async () => {
    const w = await two();
    await w.studio.dev.registry.revoke(w.laptop.dev.id);
    const link = await w.laptop.dev.transport.connect(w.studio.dev.id).catch((e: unknown) => e);
    const sent = link instanceof Error ? link : await (link as { request(m: string, p: unknown): Promise<unknown> }).request("link.session.deliver", { id: "c_project1", computer: "Laptop", input: { from: "notice", label: "ping, on Laptop", text: "Hello", ping: "wait" } }).catch((e: unknown) => e);
    expect(sent).toBeInstanceOf(Error);
    expect(inputs(w.studio.host, "c_project1")).toHaveLength(0);
  });
});

describe("a session's message to a session another environment runs", () => {
  test("a file's library id arrives with it, both ways between a bot and a session; its one line stays behind where the MOSS there names no place for it", async () => {
    const w = await twoComputers();
    const id = `file_${"a1".repeat(16)}`, back = `file_${"b2".repeat(16)}`;
    await w.laptop.host.deliver("c_project1", { ...fromAlpha(`Read ${id}`), summary: "The plan" } as DeliveredInput);
    await flush();
    expect(givenTo(w.studio.host.history("c_project1"), id)).toBe(true);
    expect(w.driver.turns[0]!.input).toMatchObject({ from: "session", text: `Read ${id}` });
    expect(w.driver.turns[0]!.input).not.toHaveProperty("summary");
    // The bot wrote first, so the session may answer it there.
    await w.studio.host.deliver("b_alpha", { from: "session", session: "c_project1", text: `Here is ${back}` });
    await until(() => givenTo(w.laptop.host.history("b_alpha"), back));
    expect(givenTo(w.laptop.host.history("b_alpha"), back)).toBe(true);
  });

  test("its one line arrives where the MOSS there names a place for it", async () => {
    const w = await computers(["Studio", "Laptop"], { features: [LINK_FEATURE_SUMMARY] });
    await w.laptop.host.deliver("c_project1", { ...fromAlpha("Read the plan."), summary: "The plan" } as DeliveredInput);
    await flush();
    expect(w.driver.turns[0]!.input).toMatchObject({ text: "Read the plan.", summary: "The plan" });
  });

  test("the notice of a session there comes once its copy here has rested from the turn that took the message, whatever the MOSS there knows of notices", async () => {
    const w = await twoComputers();
    const notices = new SessionWatches({ host: w.laptop.host, clock: w.clock });
    stops.push(() => notices.close());
    // Its view as the sessions' sync brings it.
    const seen = async () => { w.laptop.host.ingest(w.studio.host.get("c_project1")!, w.studio.host.history("c_project1"), { from: w.studio.dev.id, late: false }); await flush(); };
    const told = () => w.laptop.host.history("b_alpha").flatMap((r) => (r.type === "input" && r.input.from === "task" ? [r.input] : []));
    const { notice } = await sendWithNotice({ notices, reportsTo: (s, by, d) => w.laptop.host.reportsTo(s, by, d), asking: "b_alpha", session: "c_project1" }, () => w.laptop.host.deliver("c_project1", fromAlpha("please run the tests")));
    expect(notice).toBe("set");
    // The copy hasn't heard of the turn yet: that it rests there says nothing.
    w.clock.advance(SETTLES_MS * 2); await flush();
    expect(told()).toEqual([]);
    await seen();
    expect(w.laptop.host.get("c_project1")!.status).toBe("prompting");
    w.clock.advance(1_000);
    w.driver.end(); await flush(); await seen();
    expect(told()).toEqual([]);
    w.clock.advance(SETTLES_MS); await flush();
    expect(told().map((n) => [n.task, n.status])).toEqual([["session:c_project1", "completed"]]);
    w.clock.advance(HELD_MS); await flush();
    expect(told()).toHaveLength(1);
  });

  test("a bot's message to a coding session on the other environment starts its turn there, once", async () => {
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

  test("without an account each environment counts a lease of its own: what a coding session is told and reported from the one that never ran the bots arrives at once, and so does its stop", async () => {
    const lone = (self: string) => new MainLease({ self, clock: wall, scope: () => undefined });
    const lease = { Studio: lone("Studio"), Laptop: lone("Laptop") };
    await lease.Studio.acquire({ byUser: true });
    expect([lease.Studio.fence(), lease.Laptop.fence()]).toEqual([{ scope: "local", epoch: 1 }, { scope: "local", epoch: 0 }]);
    const w = await computers(["Studio", "Laptop"], { runner: "Studio", lease });
    const member = { id: "c_member01", kind: "coding" as const, computer: "Laptop", title: "Member" };
    w.laptop.host.open(member, new FakeSessionDriver());
    w.studio.host.ingest(w.laptop.host.get(member.id)!, w.laptop.host.history(member.id), { from: w.laptop.dev.id, late: false });
    const told = await w.laptop.host.deliver("c_project1", { from: "note", label: "Project", text: "The person put a session into this project.", by: { kind: "core" } });
    expect("waitingFor" in told).toBe(false);
    const report = await w.laptop.host.deliver("c_project1", { from: "task-notification", agent: member.id, backend: "fake", stopReason: "end_turn", text: "The harbour is drawn.", transcript: "agents/c_member01/acp.ndjson" });
    expect("waitingFor" in report).toBe(false);
    expect(w.studio.host.history("c_project1").flatMap((x) => (x.type === "input" ? [(x.input as { text: string }).text] : []))).toEqual(["The person put a session into this project.", "The harbour is drawn."]);
    expect(w.laptop.outbox.waiting).toBe(0);
    await w.laptop.host.stop("c_project1", "stopped");
    expect(w.studio.host.get("c_project1")?.status).toBe("stopped");
  });

  test("a session Laptop runs for one on Studio answers it there by itself, once, whatever the leases; Studio stopped it meanwhile, it finds the answer once it is open again", async () => {
    const lone = (self: string) => new MainLease({ self, clock: wall, scope: () => undefined });
    const lease = { Studio: lone("Studio"), Laptop: lone("Laptop") };
    await lease.Studio.acquire({ byUser: true });
    const w = await computers(["Studio", "Laptop"], { runner: "Studio", lease });
    const child = new FakeSessionDriver();
    w.laptop.host.open({ id: "c_child01", kind: "coding", computer: "Laptop", backend: "fake", startedBy: { kind: "session", session: "c_project1" }, reports: true }, child);
    const follow = (from: typeof w.laptop, to: typeof w.studio, id: string) => to.host.ingest(from.host.get(id)!, from.host.history(id, { afterSeq: (to.host.get(id) === undefined ? 0 : to.host.head(id)) - 1 }), { from: from.dev.id, late: false });
    follow(w.laptop, w.studio, "c_child01");
    const told = () => w.studio.host.history("c_project1").flatMap((x) => (x.type === "input" && x.input.from === "task-notification" ? [[x.input.agent, x.input.text]] : []));
    const ask = async (text: string) => { await w.studio.host.deliver("c_child01", { from: "session", session: "c_project1", text }); await until(() => child.turns.at(-1)?.input !== undefined && (child.turns.at(-1)!.input as { text: string }).text === text); };
    await ask("Draw the harbour.");
    child.end({ text: "The harbour is drawn." });
    await until(() => told().length > 0);
    expect(told()).toEqual([["c_child01", "The harbour is drawn."]]);
    // Stopped on Studio, and Laptop knows it.
    await ask("And the boats.");
    await w.studio.host.stop("c_project1");
    follow(w.studio, w.laptop, "c_project1");
    child.end({ text: "Three boats." });
    await Bun.sleep(300);
    expect([told().length, w.laptop.outbox.waiting]).toEqual([1, 0]);
    w.studio.host.reopenStopped("c_project1", new FakeSessionDriver());
    await w.studio.host.settled("c_project1");
    follow(w.studio, w.laptop, "c_project1");
    await until(() => told().length > 1);
    expect(told().slice(1)).toEqual([["c_child01", "Three boats."]]);
  });

  test("a bot's message from an earlier lease still waits for its environment to catch up, to a coding session too", async () => {
    let epoch = 1;
    const at = (e: () => number) => ({ fence: () => ({ scope: "account", epoch: e() }), isStale: (n: number) => n < 2 });
    const w = await computers(["Studio", "Laptop"], { lease: { Studio: at(() => 2), Laptop: at(() => epoch) } });
    const sent = w.laptop.host.deliver("c_project1", fromAlpha("please run the tests"));
    await Bun.sleep(150);
    expect(w.studio.host.history("c_project1").filter((x) => x.type === "input")).toEqual([]);
    epoch = 2;
    await sent;
    await until(() => w.laptop.outbox.waiting === 0);
    expect(w.studio.host.history("c_project1").filter((x) => x.type === "input")).toHaveLength(1);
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

  test("a message to a session on an environment that is off comes back Not delivered within the window and nothing is left in the outbox", async () => {
    const w = await twoComputers();
    const states = () => w.laptop.host.history("b_alpha").flatMap((x) => (x.type === "driver" && x.event.type === OUTBOUND_DELIVERY_EVENT ? [x.event] : []));
    w.c.net.partition(w.studio.dev.key.publicKey);
    const at = Date.now();
    const err = await w.laptop.host.deliver("c_project1", fromAlpha("are you there")).catch((e: unknown) => e);
    expect(isContractError(err, "computer_offline")).toBe(true);
    expect((err as Error).message).toBe("Not delivered: Studio is off");
    expect(Date.now() - at).toBeLessThan(3_000);
    expect(w.laptop.outbox.waiting).toBe(0);
    // Nothing was said to wait, so the sending session records nothing.
    expect(states()).toEqual([]);
    // Studio comes back: it never lands.
    w.c.net.heal(w.studio.dev.key.publicKey);
    await Bun.sleep(500);
    expect(w.driver.turns).toEqual([]);
    expect(w.studio.host.history("c_project1").filter((x) => x.type === "input")).toEqual([]);
  });

  test("a bot's SendMessage to a session on an environment that is off answers Not delivered, its whole answer", async () => {
    const w = await twoComputers();
    w.c.net.partition(w.studio.dev.key.publicKey);
    const [send] = botToolDefs({ host: w.laptop.host, bots: w.laptop.bots }, "b_alpha");
    expect(await send!.run({ to: "c_project1", message: "are you there" })).toEqual({ text: "Not delivered: Studio is off.", isError: true });
    expect(w.laptop.outbox.waiting).toBe(0);
  });

  test("a bot's SendMessage to its agent placed on an environment that is off answers Not delivered and delivers nothing", async () => {
    const w = await twoComputers();
    const driver = new FakeSessionDriver();
    w.laptop.host.open({ id: "a_placed1", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", title: "placed", backend: "fake" }, driver);
    const agents = { list: () => w.laptop.host.list().filter((v) => v.kind === "agent"), placedOff: async (id: string) => (id === "a_placed1" ? "Studio is off" : undefined) };
    const [send] = botToolDefs({ host: w.laptop.host, bots: w.laptop.bots, agents }, "b_alpha");
    expect(await send!.run({ to: "a_placed1", message: "go on" })).toEqual({ text: "Not delivered: Studio is off.", isError: true });
    await flush();
    expect(driver.turns).toEqual([]);
    expect(w.laptop.host.history("a_placed1").filter((x) => x.type === "input")).toEqual([]);
  });

  test("a message to an environment that comes back within the window lands once", async () => {
    const w = await computers(["Studio", "Laptop"], { windowMs: 5_000 });
    w.c.net.partition(w.studio.dev.key.publicKey);
    const sent = w.laptop.host.deliver("c_project1", fromAlpha("hello again"));
    await Bun.sleep(300);
    w.c.net.heal(w.studio.dev.key.publicKey);
    expect((await sent).disposition).toBe("turn");
    await Bun.sleep(300);
    const inputs = w.studio.host.history("c_project1").filter((x) => x.type === "input").map((x) => (x.input as { text: string }).text);
    expect(inputs).toEqual(["hello again"]);
    expect(w.laptop.outbox.waiting).toBe(0);
  });

  test("the engine's Not delivered notice for a session the other environment runs reaches it there, as the engine's", async () => {
    const w = await twoComputers();
    const r = await w.studio.host.deliver("b_alpha", { from: "notice", label: "Not delivered", text: "Your message to c_gone was not delivered: it ended." });
    expect(r.seq).toBeGreaterThanOrEqual(0);
    const got = w.laptop.host.history("b_alpha").filter((x) => x.type === "input" && x.input.from === "notice");
    expect(got.map((x) => (x.type === "input" ? (x.input as { text: string }).text : ""))).toEqual(["Your message to c_gone was not delivered: it ended."]);
    expect(w.studio.host.history("b_alpha").some((x) => x.type === "input" && x.input.from === "notice")).toBe(false);
  });

  test("a tab opened here by a session attached from the other environment: taken over and given back here, its session is told there", async () => {
    const w = await twoComputers();
    // Alpha's conversation runs on Laptop, with a copy on Studio; her agent's session is Laptop's alone.
    const agent = new FakeSessionDriver();
    w.laptop.host.open({ id: "agent_tabs01", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Laptop", title: "tabs", backend: "fake" }, agent);
    w.laptop.host.open({ id: "agent_code01", kind: "agent", computer: "Laptop", title: "code", backend: "fake" }, new FakeSessionDriver());
    const visiting = new VisitingSessions({
      known: (id) => w.studio.host.get(id) !== undefined,
      who: async (device, id) => { const v = device === w.laptop.dev.id ? w.laptop.host.get(id) : undefined; return v === undefined ? undefined : { ...(v.bot === undefined ? {} : { bot: v.bot }) }; },
    });
    for (const id of ["b_alpha", "agent_tabs01", "agent_code01"]) await visiting.meet({ kind: "peer", device: w.laptop.dev.id, sessionId: id } as Caller, id);
    const botOf = (id: string) => w.studio.host.get(id)?.bot ?? visiting.get(id)?.bot;
    expect(["b_alpha", "agent_tabs01", "agent_code01"].map(botOf)).toEqual(["alpha", "alpha", undefined]);

    const app = new FakeApp();
    const handback = tabHandback({
      computer: "Studio",
      deliver: ownerTold({
        bots: w.studio.bots, host: w.studio.host, away: () => w.studio.outbox,
        keeperOf: (id) => { const v = visiting.get(id); return v === undefined ? undefined : w.studio.dev.registry.get(v.device)?.computer; },
      }),
    });
    const service = new BrowserService({ computer: "Studio", app: () => app, emit: (e) => handback.tabEvent(e) });
    const told = (id: string) => w.laptop.host.history(id).flatMap((x) => (x.type === "input" && (x.input.from === "note" || x.input.from === "notice") ? [[x.input.from, x.input.text]] : []));
    const tab = { title: "", url: "https://shop.example/" };

    // Her agent's tab is hers, with her sign-ins, and she is told, as at home.
    const hers = await service.open({ kind: "agent", bot: "alpha", session: "agent_tabs01" }, { owner: { kind: "bot", bot: botOf("agent_tabs01")! }, url: tab.url });
    expect(hers.partition).toBe("persist:bot-alpha");
    service.hold(hers.id, true);
    service.hold(hers.id, false);
    await handback.settled();
    expect(told("b_alpha")).toEqual([["note", tabTakenText(tab)], ["notice", tabGivenBackText(tab)]]);

    // A coding agent's tab is its session's own, and that session is told where it is.
    const its = await service.open({ kind: "agent", session: "agent_code01" }, { owner: { kind: "session", session: "agent_code01" }, url: tab.url });
    service.hold(its.id, true);
    service.hold(its.id, false);
    await handback.settled();
    expect(told("agent_code01")).toEqual([["note", tabTakenText(tab)], ["notice", tabGivenBackText(tab)]]);
    expect(w.studio.outbox.waiting).toBe(0);
  });

  test("an agent this environment keeps, run on the other environment, messages a session there: that environment's own record of the agent vouches for it", async () => {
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

  test("an agent another environment opened is refused when a different environment names it as its own", async () => {
    const placed = new Map<string, { device: string; bot?: string }>([["a_remote1", { device: "some-other-computer", bot: "alpha" }]]);
    const w = await computers(["Studio", "Laptop"], { peerAgents: { Studio: placed } });
    w.laptop.host.open({ id: "a_remote1", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", title: "remote" }, new FakeSessionDriver());
    const err = await w.laptop.host.deliver("c_project1", { from: "session", session: "a_remote1", text: "hi" }).catch((e: unknown) => e);
    expect(isContractError(err, "refused")).toBe(true);
    expect((err as Error).message).toContain("doesn't run here for Laptop");
    expect(w.driver.turns).toEqual([]);
    expect(w.laptop.outbox.waiting).toBe(0);
  });

  test("an agent this environment keeps, run on another environment, can't message a session on a third: said at once, nothing held back", async () => {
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

  test("the report of an agent this environment keeps, run on another environment, reaches its bot on a third environment once, as the engine's notice", async () => {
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

  test("a placed agent's message to its own bot, whose conversation runs on a third environment, is taken there once, as the engine's notice", async () => {
    const w = await computers(["Studio", "Laptop", "Desk"], { runner: "Desk" });
    const desk = w.at("Desk");
    w.laptop.host.open({ id: "a_remote1", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", title: "remote", backend: "fake" }, new FakeSessionDriver());
    const sent: DeliveredInput = { from: "agent", agent: "a_remote1", text: "half way there" };
    await w.laptop.host.deliver("b_alpha", sent);
    const notices = () => desk.host.history("b_alpha").filter((x) => x.type === "input" && x.input.from === "notice" && (x.input as { label: string }).label === AGENT_MESSAGE_LABEL);
    await until(() => notices().length > 0);
    const first = notices()[0]!;
    const text = first.type === "input" ? (first.input as { text: string }).text : "";
    expect(text).toContain("a_remote1");
    expect(text).toContain("half way there");
    await until(() => w.laptop.outbox.waiting === 0);
    await Bun.sleep(100);
    expect(notices()).toHaveLength(1);
    expect(desk.host.history("b_alpha").some((x) => x.type === "input" && x.input.from === "agent")).toBe(false);
  });

  test("a message from a session this environment runs goes on unchanged", () => {
    const host = { get: () => ({ id: "c_here", kind: "coding", computer: "Laptop" }), runsElsewhere: () => false } as never;
    const fromSession: DeliveredInput = { from: "session", session: "c_here", text: "hi" };
    const fromAgent: DeliveredInput = { from: "agent", agent: "c_here", text: "hi" };
    expect(placedAgentMessage(host, "Laptop", fromSession, undefined)).toBeUndefined();
    expect(placedAgentMessage(host, "Laptop", fromAgent, undefined)).toBeUndefined();
  });

  test("TaskStop of a session that runs on the other environment stops it there", async () => {
    const w = await twoComputers();
    await w.laptop.host.stop("c_project1", "stopped");
    const end = Date.now() + 5_000;
    while (w.studio.host.get("c_project1")?.status !== "stopped" && Date.now() < end) await Bun.sleep(20);
    expect(w.studio.host.get("c_project1")?.status).toBe("stopped");
    expect(w.driver.stopped).toBe(true);
  });

  test("a stop to an older MOSS (its delivery door, no stop door) is refused at once, saying to update it, and holds back nothing else", async () => {
    // A window as long as a slow runner's first dial between the two can take (the test's 300 ms is shorter than one there):
    // the refusal still comes from Studio's own answer, well before the window's end.
    const windowMs = 5_000;
    const w = await computers(["Studio", "Laptop"], { doors: { Studio: "deliver" }, windowMs });
    const began = performance.now();
    const err = await w.laptop.host.stop("c_project1", "stopped").catch((e: unknown) => e);
    const took = performance.now() - began;
    // The answer as it came, so a failure says what it was.
    expect({ code: (err as ContractError | undefined)?.code, message: (err as Error | undefined)?.message }).toMatchObject({ code: "refused" });
    expect(isContractError(err, "refused")).toBe(true);
    expect(took).toBeLessThan(windowMs);
    expect((err as ContractError).message).toContain("Studio's MOSS is older");
    expect((err as ContractError).message).toContain("update MOSS on Studio");
    expect(w.studio.host.get("c_project1")?.status).not.toBe("stopped");
    expect(w.laptop.outbox.waiting).toBe(0);
    // A later message to that computer isn't held behind it.
    expect((await w.laptop.host.deliver("c_project1", fromAlpha("go on"))).disposition).toBe("turn");
  });

  test("a stop to an environment whose doors aren't up is refused at the window's end, saying the session may still be running there; nothing is left", async () => {
    const w = await computers(["Studio", "Laptop"], { doors: { Studio: "none" } });
    const err = await w.laptop.host.stop("c_project1", "stopped").catch((e: unknown) => e);
    expect(answerOf(err)).toEqual({ code: "computer_offline", message: "Not delivered: Studio is starting or stopping, so c_project1 wasn't stopped and may still be running there" });
    expect(w.laptop.outbox.waiting).toBe(0);
  });

  test("a TaskStop of a session on an environment that is off is refused within the window, saying it may still be running there", async () => {
    const w = await twoComputers();
    w.c.net.partition(w.studio.dev.key.publicKey);
    const err = await w.laptop.host.stop("c_project1", "stopped").catch((e: unknown) => e);
    expect(answerOf(err)).toEqual({ code: "computer_offline", message: "Not delivered: Studio is off, so c_project1 wasn't stopped and may still be running there" });
    expect(w.laptop.outbox.waiting).toBe(0);
    w.c.net.heal(w.studio.dev.key.publicKey);
    await Bun.sleep(500);
    expect(w.studio.host.get("c_project1")?.status).not.toBe("stopped");
  });

  test("a finished agent's report to its bot on an environment that is off is held past the window and delivered once when it returns", async () => {
    // Alpha runs on Desk, which is off; Laptop keeps her agent, which ran on Studio: its report goes as Laptop's notice.
    const w = await computers(["Studio", "Laptop", "Desk"], { runner: "Desk" });
    const desk = w.at("Desk");
    w.c.net.partition(desk.dev.key.publicKey);
    w.laptop.host.open({ id: "a_remote1", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", title: "remote", backend: "fake" }, new FakeSessionDriver());
    await w.laptop.host.stop("a_remote1", "stopped");
    const reports = () => desk.host.history("b_alpha").filter((x) => x.type === "input" && x.input.from === "notice" && (x.input as { label: string }).label === AGENT_REPORT_LABEL);
    await until(() => w.laptop.outbox.waiting === 1);
    // Long past the window: still held, and never given up.
    await Bun.sleep(800);
    expect(w.laptop.outbox.waiting).toBe(1);
    expect(reports()).toEqual([]);
    w.c.net.heal(desk.dev.key.publicKey);
    await until(() => reports().length > 0);
    await until(() => w.laptop.outbox.waiting === 0);
    await Bun.sleep(300);
    expect(reports()).toHaveLength(1);
  });
});

describe("the person's message to a session another environment runs", () => {
  const typed = { text: "from the copy", device: "dev-phone", sentAt: Date.now(), clientMessageId: "c_copy" };

  test("the person's message to a session another environment runs, sent where only a copy is kept, is refused saying where it runs, and nothing is written", async () => {
    const w = await twoComputers();
    const err = await w.laptop.host.sendUser("c_project1", typed).catch((e: unknown) => e);
    expect(isContractError(err, "not_main")).toBe(true);
    expect((err as Error).message).toBe("Not delivered: Project runs on Studio; send it there.");
    await flush();
    expect(w.laptop.host.history("c_project1").filter((x) => x.type === "input")).toEqual([]);
    expect(w.studio.host.history("c_project1").filter((x) => x.type === "input")).toEqual([]);
    expect(w.driver.turns).toEqual([]);
    expect(w.laptop.outbox.waiting).toBe(0);
    // Sent where it runs, it goes in.
    expect((await w.studio.host.sendUser("c_project1", typed)).disposition).toBe("turn");
  });

  test("the same for a stopped session: it is not answered as ended, and nothing is written", async () => {
    const w = await computers(["Studio", "Laptop"]);
    await w.studio.host.stop("c_project1", "stopped");
    w.laptop.host.ingest(w.studio.host.get("c_project1")!, w.studio.host.history("c_project1"), { from: w.studio.dev.id, late: false });
    const before = w.laptop.host.history("c_project1").length;
    const err = await w.laptop.host.sendUser("c_project1", typed).catch((e: unknown) => e);
    expect((err as Error).message).toBe("Not delivered: Project runs on Studio; send it there.");
    expect(w.laptop.host.history("c_project1")).toHaveLength(before);
  });
});

describe("the person's own message, relayed to the environment that runs the session", () => {
  const M = SESSIONS_METHODS;
  const theApp: Caller = { kind: "user", client: "app" };
  const aPhone: Caller = { kind: "user", client: "ios", device: "phone00000000000000" };
  type Side = { methods: Record<string, (p: unknown, ctx: { caller: Caller }) => Promise<unknown>> };
  const sendFrom = (side: Side, id: string, text: string, clientMessageId: string, caller: Caller = theApp) =>
    side.methods[M.sessionSend.name]!({ id, message: { text, clientMessageId } }, { caller }) as Promise<{ seq: number }>;
  const heard = (host: { history(id: string): readonly { type: string; input?: unknown }[] }, id: string) =>
    host.history(id).flatMap((x) => (x.type === "input" && (x.input as { from?: string }).from === "user" ? [(x.input as { text: string }).text] : []));
  const spoken = (d: FakeSessionDriver) => d.turns.map((t) => (t.input as { text: string }).text);
  const outboxFiles = (home: string) => readdirSync(join(home, "run", "outbox")).filter((n) => n.endsWith(".json") && n !== "wrote.json");
  const asRelay = (w: { laptop: { dev: { id: string } } }) => ({ kind: "peer", device: w.laptop.dev.id }) as Caller;

  test("a message to a coding session another of his environments runs is delivered there once", async () => {
    const w = await twoComputers();
    const first = await sendFrom(w.laptop, "c_project1", "run the tests", "m-1");
    await flush();
    expect(spoken(w.driver)).toEqual(["run the tests"]);
    // The same message sent again (its id is the same) lands nowhere new and answers the first.
    expect(await sendFrom(w.laptop, "c_project1", "run the tests", "m-1")).toEqual(first);
    await flush();
    expect(spoken(w.driver)).toEqual(["run the tests"]);
    expect(heard(w.studio.host, "c_project1")).toEqual(["run the tests"]);
    // Nothing is written into Laptop's copy by the send, and nothing waits or is kept on Laptop.
    expect(heard(w.laptop.host, "c_project1")).toEqual([]);
    expect(w.laptop.outbox.waiting).toBe(0);
    expect(outboxFiles(w.laptop.home)).toEqual([]);
    // It arrived as the other computer's relay of the person's words, which Studio's own level and cards then govern.
    expect(w.studio.host.history("c_project1").some((x) => x.type === "input" && (x.input as { relayed?: { by: string } }).relayed?.by === w.laptop.dev.id)).toBe(true);
  });

  test("a phone's message to a coding session another of his environments runs is delivered there once, as it is to a bot's conversation", async () => {
    const w = await twoComputers();
    await sendFrom(w.laptop, "c_project1", "from the phone", "m-phone", aPhone);
    await sendFrom(w.laptop, "c_project1", "from the phone", "m-phone", aPhone);
    await flush();
    expect(spoken(w.driver)).toEqual(["from the phone"]);
    // A phone's own connection never has the relay door: it is the computers' alone.
    expect(allowedMethods("remote").has("peer.session.send")).toBe(false);
    expect(allowedMethods("web").has("peer.session.send")).toBe(false);
  });

  test("a message to an agent another of his environments runs is delivered there once", async () => {
    const w = await twoComputers();
    const agent = new FakeSessionDriver();
    w.studio.host.open({ id: "a_helper1", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", title: "helper", backend: "fake" }, agent);
    w.laptop.host.ingest(w.studio.host.get("a_helper1")!, w.studio.host.history("a_helper1"), { from: w.studio.dev.id, late: false });
    await sendFrom(w.laptop, "a_helper1", "go on with the second part", "m-agent");
    await sendFrom(w.laptop, "a_helper1", "go on with the second part", "m-agent");
    await flush();
    expect(spoken(agent)).toEqual(["go on with the second part"]);
    expect(heard(w.studio.host, "a_helper1")).toEqual(["go on with the second part"]);
  });

  test("a message to a stopped agent another of his environments keeps resumes it on its keeper, once", async () => {
    const w = await computers(["Studio", "Laptop"]);
    const second = new FakeSessionDriver();
    w.studio.host.setResumer(async (view) => { w.studio.host.reopenStopped(view.id, second); return true; });
    await w.studio.host.stop("c_project1", "stopped");
    w.laptop.host.ingest(w.studio.host.get("c_project1")!, w.studio.host.history("c_project1"), { from: w.studio.dev.id, late: false });
    expect(w.laptop.host.get("c_project1")?.status).toBe("stopped");
    await sendFrom(w.laptop, "c_project1", "please go on", "m-resume");
    await sendFrom(w.laptop, "c_project1", "please go on", "m-resume");
    await flush();
    expect(spoken(second)).toEqual(["please go on"]);
    expect(w.studio.host.get("c_project1")?.status).not.toBe("stopped");
    expect(heard(w.studio.host, "c_project1")).toEqual(["please go on"]);
    expect(heard(w.laptop.host, "c_project1")).toEqual([]);
  });

  test("a side thread takes no message from the person, here or relayed: the same words, nothing written", async () => {
    const w = await twoComputers();
    const side = new FakeSessionDriver();
    w.studio.host.open({ id: "t_check01", kind: "side-thread", bot: "alpha", computer: "Studio", title: "Check" }, side);
    w.laptop.host.ingest(w.studio.host.get("t_check01")!, w.studio.host.history("t_check01"), { from: w.studio.dev.id, late: false });
    const sender = await sendFrom(w.laptop, "t_check01", "hello", "m-side").catch((e: unknown) => e);
    expect((sender as Error).message).toBe("a side thread takes no messages from the user");
    // Asked of the computer that runs it directly, it answers the same.
    const params = { id: "t_check01", message: { text: "hello", clientMessageId: "m-side-2" }, device: w.laptop.dev.id, sentAt: wall.now() };
    const receiver = await relayUserMessage(w.laptop.dev.transport, w.studio.dev.id, params).catch((e: unknown) => e);
    expect(String((receiver as Error).message)).toContain("a side thread takes no messages from the user");
    // It crosses the link as the receiver's own final answer, never one the sender tries again.
    expect(isContractError(receiver, "refused")).toBe(true);
    await flush();
    expect(heard(w.studio.host, "t_check01")).toEqual([]);
    expect(heard(w.laptop.host, "t_check01")).toEqual([]);
    expect(side.turns).toEqual([]);
  });

  test("a relayed message from a device that is not one of his paired environments is refused, and nothing is written", async () => {
    const w = await computers(["Studio", "Laptop", "Rogue"], { pairOnly: [["Studio", "Laptop"]] });
    const params = { id: "c_project1", message: { text: "let me in", clientMessageId: "m-rogue" }, device: w.laptop.dev.id, sentAt: wall.now() };
    // It has no link to Studio at all.
    const err = await relayUserMessage(w.at("Rogue").dev.transport, w.studio.dev.id, params).catch((e: unknown) => e);
    expect((err as Error).message).toContain("isn't a paired device");
    // And what the door itself is handed from a device its registry doesn't hold is refused too.
    const direct = await w.studio.peer["peer.session.send"]!(params, { caller: { kind: "peer", device: w.at("Rogue").dev.id } }).catch((e: unknown) => e);
    expect((direct as Error).message).toContain("comes only from a paired environment");
    await flush();
    expect(heard(w.studio.host, "c_project1")).toEqual([]);
    expect(w.driver.turns).toEqual([]);
  });

  test("a relayed message names a session the receiving environment holds only a copy of: refused there, nothing written anywhere", async () => {
    const w = await computers(["Studio", "Laptop", "Desk"]);
    const params = { id: "c_project1", message: { text: "to the copy", clientMessageId: "m-copy" }, device: w.laptop.dev.id, sentAt: wall.now() };
    const err = await relayUserMessage(w.laptop.dev.transport, w.at("Desk").dev.id, params).catch((e: unknown) => e);
    expect((err as Error).message).toContain("c_project1 runs on Studio, not here");
    await flush();
    expect(heard(w.at("Desk").host, "c_project1")).toEqual([]);
    expect(heard(w.studio.host, "c_project1")).toEqual([]);
    expect(w.driver.turns).toEqual([]);
  });

  test("a relayed message from a revoked environment is refused, and nothing is written", async () => {
    const w = await twoComputers();
    await w.studio.dev.registry.revoke(w.laptop.dev.id);
    const params = { id: "c_project1", message: { text: "still me", clientMessageId: "m-revoked" }, device: w.laptop.dev.id, sentAt: wall.now() };
    const direct = await w.studio.peer["peer.session.send"]!(params, { caller: asRelay(w) }).catch((e: unknown) => e);
    expect((direct as Error).message).toContain("comes only from a paired environment");
    const sent = await sendFrom(w.laptop, "c_project1", "still me", "m-revoked-2").catch((e: unknown) => e);
    expect((sent as Error).message).toBe("Not delivered: Studio has removed this environment from your environments");
    await flush();
    expect(heard(w.studio.host, "c_project1")).toEqual([]);
    expect(w.driver.turns).toEqual([]);
  });

  test("an environment removed from his environments is not delivered to, and says so", async () => {
    const w = await twoComputers();
    await w.laptop.dev.registry.revoke(w.studio.dev.id);
    const err = await sendFrom(w.laptop, "c_project1", "anyone?", "m-removed").catch((e: unknown) => e);
    expect((err as Error).message).toBe("Not delivered: Studio was removed from your environments");
    expect(heard(w.studio.host, "c_project1")).toEqual([]);
  });

  test("when the environment running it is off the answer is Not delivered after the window, and nothing is held", async () => {
    const w = await twoComputers();
    w.c.net.partition(w.studio.dev.key.publicKey);
    const at = Date.now();
    const err = await sendFrom(w.laptop, "c_project1", "are you there", "m-off").catch((e: unknown) => e);
    expect((err as { data?: { code?: string } }).data?.code).toBe("computer_offline");
    expect((err as Error).message).toBe("Not delivered: Studio is off");
    expect(Date.now() - at).toBeLessThan(3_000);
    expect(w.laptop.outbox.waiting).toBe(0);
    expect(outboxFiles(w.laptop.home)).toEqual([]);
    expect(heard(w.laptop.host, "c_project1")).toEqual([]);
    // Studio comes back: it never lands.
    w.c.net.heal(w.studio.dev.key.publicKey);
    await Bun.sleep(500);
    expect(w.driver.turns).toEqual([]);
    expect(heard(w.studio.host, "c_project1")).toEqual([]);
  });

  test("an environment that comes back within the window takes the message once", async () => {
    const w = await computers(["Studio", "Laptop"], { windowMs: 5_000 });
    w.c.net.partition(w.studio.dev.key.publicKey);
    const sent = sendFrom(w.laptop, "c_project1", "hello again", "m-back");
    await Bun.sleep(300);
    w.c.net.heal(w.studio.dev.key.publicKey);
    expect((await sent).seq).toBeGreaterThanOrEqual(0);
    await flush();
    expect(spoken(w.driver)).toEqual(["hello again"]);
    expect(outboxFiles(w.laptop.home)).toEqual([]);
  });

  test("a session that runs on the sending environment takes the message as before, with no relay", async () => {
    const w = await twoComputers();
    await sendFrom(w.studio, "c_project1", "here", "m-here");
    await flush();
    expect(spoken(w.driver)).toEqual(["here"]);
    expect(w.studio.host.history("c_project1").some((x) => x.type === "input" && (x.input as { relayed?: unknown }).relayed !== undefined)).toBe(false);
  });
});

describe("a message to a stopped session another environment keeps", () => {
  /** The coding session on Studio is stopped there, and Laptop's copy of it reads stopped too. */
  async function stoppedElsewhere(o: { resumes: boolean; windowMs?: number }) {
    const w = await computers(["Studio", "Laptop"], o.windowMs === undefined ? {} : { windowMs: o.windowMs });
    const second = new FakeSessionDriver();
    if (o.resumes) w.studio.host.setResumer(async (view) => { w.studio.host.reopenStopped(view.id, second); return true; });
    await w.studio.host.stop("c_project1", "stopped");
    w.laptop.host.ingest(w.studio.host.get("c_project1")!, w.studio.host.history("c_project1"), { from: w.studio.dev.id, late: false });
    expect(w.laptop.host.get("c_project1")?.status).toBe("stopped");
    return { ...w, second };
  }
  const sentTexts = (d: FakeSessionDriver) => d.turns.map((t) => (t.input as { text: string }).text);

  test("a message from a third environment to a stopped agent resumes it on its keeper", async () => {
    const w = await stoppedElsewhere({ resumes: true });
    // Laptop's copy doesn't answer "has ended": the message goes to Studio, which starts the session again, once.
    const [send] = botToolDefs({ host: w.laptop.host, bots: w.laptop.bots }, "b_alpha");
    const said = await send!.run({ to: "c_project1", message: "please go on" });
    expect(said.isError).toBe(false);
    await flush();
    expect(sentTexts(w.second)).toEqual(["please go on"]);
    expect(w.studio.host.get("c_project1")?.status).not.toBe("stopped");
    expect(w.laptop.outbox.waiting).toBe(0);
    // The same delivery sent again lands nowhere new.
    const again = await w.laptop.host.deliver("c_project1", { ...fromAlpha("one more"), deliveryId: "d_once" });
    await w.laptop.host.deliver("c_project1", { ...fromAlpha("one more"), deliveryId: "d_once" }).catch(() => undefined);
    await flush();
    expect(again.seq).toBeGreaterThanOrEqual(0);
    const landed = w.studio.host.history("c_project1").filter((x) => x.type === "input" && (x.input as { text?: string }).text === "one more");
    expect(landed).toHaveLength(1);
  });

  test("its keeper that can't start it again refuses, and the sender is told why", async () => {
    const w = await stoppedElsewhere({ resumes: false });
    const err = await w.laptop.host.deliver("c_project1", fromAlpha("please go on")).catch((e: unknown) => e);
    expect(isContractError(err, "closed")).toBe(true);
    expect((err as Error).message).toContain("has ended");
    expect(w.laptop.outbox.waiting).toBe(0);
    expect(w.second.turns).toEqual([]);
  });

  test("its keeper being off is the M9 answer: Not delivered, and nothing waits", async () => {
    const w = await stoppedElsewhere({ resumes: true });
    w.c.net.partition(w.studio.dev.key.publicKey);
    const [send] = botToolDefs({ host: w.laptop.host, bots: w.laptop.bots }, "b_alpha");
    expect(await send!.run({ to: "c_project1", message: "please go on" })).toEqual({ text: "Not delivered: Studio is off.", isError: true });
    expect(w.laptop.outbox.waiting).toBe(0);
    w.c.net.heal(w.studio.dev.key.publicKey);
    await Bun.sleep(300);
    expect(w.second.turns).toEqual([]);
    expect(w.studio.host.get("c_project1")?.status).toBe("stopped");
  });
});

describe("the outbox's hooks into this environment's bot side", () => {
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

  test("a message held for a slow environment is recorded in its sending session, and no client event comes of that record", async () => {
    const b = await boot({ home: tempDir(), clock: new FakeClock(), computer: "Studio", plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs, main: alphaOn("Studio")("Studio") });
    stops.push(() => b.shutdown());
    const hooks = outboxHooks(b.host, alphaOn("Studio")("Studio"), "Studio");
    const entry = { kind: "deliver" as const, id: "d_slow000000000000000001", computer: "Laptop", session: "c_far1", input: { from: "bot", bot: "alpha", session: "b_alpha", text: "hello" } as DeliveredInput, at: 0 };
    hooks.onState!(entry, { state: "waiting", computer: "Laptop" });
    hooks.onState!(entry, { state: "taken" });
    const written = () => b.host.history("b_alpha").filter((x) => x.type === "driver" && x.event.type === OUTBOUND_DELIVERY_EVENT);
    expect(written().map((x) => (x.type === "driver" ? x.event["state"] : ""))).toEqual(["waiting", "taken"]);
    const shown = projectRecords(b.host.history("b_alpha"), { kind: "bot" });
    expect(shown.some((e) => e.type === "outbound_delivery" || e.type === "message_delivery")).toBe(false);
  });

  test("an environment that holds the lease but can't act on it yet never sends a bot's conversation's message to itself", async () => {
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
