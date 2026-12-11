// Two computers' bot sides, each on its own temp home, linked on the in-memory network: a session on one messages, and
// stops, a session the other runs (lead L10, "the agent and messaging tools never fail a delivery"). Alpha runs on
// Laptop; a coding session runs on Studio; each computer holds the other's copies, as the sessions' sync leaves them.
// What crosses goes through each computer's outbox (../outbox.ts) and the other's doors (../bot-relay.ts).
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { isContractError } from "../../contracts/common";
import type { DeliveredInput } from "../../contracts/session-host";
import type { MainComputer } from "../../bots/main-computer";
import { ALPHA_FOLDER, boot, pluginFromFolder, removeTemps, tempDir } from "../../bots/tests/fixtures";
import { linkBotRelay, linkDeliverySender, mountSessionDoors, outboxRelay } from "../bot-relay";
import { LinkOutbox } from "../outbox";
import { makeLinkCluster } from "../testing";

const wall = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
  removeTemps();
});

/** Both computers agree Alpha runs on Laptop (the lease, as main-computer.ts reads it). */
const alphaOnLaptop = (self: string): MainComputer => ({
  self, runner: () => "Laptop", main: () => "Laptop", runsHere: () => self === "Laptop", epoch: () => undefined, release: async () => {}, watch: () => () => {},
});

async function twoComputers() {
  const c = await makeLinkCluster(["Studio", "Laptop"], { clock: wall, transport: { failFastMs: 100, dialTimeoutMs: 200 } });
  stops.push(() => c.close());
  const clock = new FakeClock();
  const plugins = (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs;
  const side = async (name: "Studio" | "Laptop") => {
    const dev = c.devices.get(name)!;
    const home = tempDir();
    const outbox = new LinkOutbox({
      dir: join(home, "run", "outbox"), now: () => wall.now(), retryFirstMs: 30, retryMaxMs: 100, answerWaitMs: 2_000,
      send: linkDeliverySender({ transport: dev.transport, registry: dev.registry, self: () => name }),
      watchLinks: (fn) => dev.transport.watch((v) => { if (v.up) { const n = dev.registry.get(v.peer)?.computer; if (n) fn(n); } }),
    });
    stops.push(() => outbox.close());
    const relay = outboxRelay(linkBotRelay({ transport: dev.transport, registry: dev.registry, self: () => name }), outbox);
    const b = await boot({ home, clock, computer: name, plugins, main: alphaOnLaptop(name), relay });
    stops.push(() => b.shutdown());
    stops.push(mountSessionDoors({ transport: dev.transport, registry: dev.registry, host: b.host, bots: b.bots, computer: () => name, outbox }));
    return { ...b, dev, outbox };
  };
  const studio = await side("Studio");
  const laptop = await side("Laptop");
  // A coding session the person started on Studio.
  const driver = new FakeSessionDriver();
  studio.host.open({ id: "c_project1", kind: "coding", computer: "Studio", title: "Project" }, driver);
  // Laptop holds Studio's copy of it, as the sessions' sync leaves it (each computer opens every bot's conversation).
  laptop.host.ingest(studio.host.get("c_project1")!, studio.host.history("c_project1"), { from: studio.dev.id, late: false });
  return { c, clock, studio, laptop, driver };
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

  test("the engine's Not delivered notice for a session the other computer runs reaches it there, as the engine's", async () => {
    const w = await twoComputers();
    const r = await w.studio.host.deliver("b_alpha", { from: "notice", label: "Not delivered", text: "Your message to c_gone was not delivered: it ended." });
    expect(r.seq).toBeGreaterThanOrEqual(0);
    const got = w.laptop.host.history("b_alpha").filter((x) => x.type === "input" && x.input.from === "notice");
    expect(got.map((x) => (x.type === "input" ? (x.input as { text: string }).text : ""))).toEqual(["Your message to c_gone was not delivered: it ended."]);
    expect(w.studio.host.history("b_alpha").some((x) => x.type === "input" && x.input.from === "notice")).toBe(false);
  });

  test("an agent this computer runs on the other computer's files can't message a session there: said at once, nothing held back", async () => {
    const w = await twoComputers();
    // Laptop runs Alpha's agent for her, its view naming Studio (where it works); Studio holds no copy of it.
    w.laptop.host.open({ id: "a_remote1", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", title: "remote" }, new FakeSessionDriver());
    const err = await w.laptop.host.deliver("c_project1", { from: "session", session: "a_remote1", text: "hi" }).catch((e: unknown) => e);
    expect(isContractError(err, "refused")).toBe(true);
    expect((err as Error).message).toContain("can't confirm the session that sent it");
    expect(w.laptop.outbox.waiting).toBe(0);
    expect((await w.laptop.host.deliver("c_project1", fromAlpha("still goes"))).disposition).toBe("turn");
  });

  test("TaskStop of a session that runs on the other computer stops it there", async () => {
    const w = await twoComputers();
    await w.laptop.host.stop("c_project1", "stopped");
    const end = Date.now() + 5_000;
    while (w.studio.host.get("c_project1")?.status !== "stopped" && Date.now() < end) await Bun.sleep(20);
    expect(w.studio.host.get("c_project1")?.status).toBe("stopped");
    expect(w.driver.stopped).toBe(true);
  });
});
