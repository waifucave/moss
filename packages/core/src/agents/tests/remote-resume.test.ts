// An agent placed on another computer takes a message after it was stopped: it opens there again in its saved conversation, once.
// Studio keeps the agent's session (on the real session host, on disk) and Laptop runs it, on the fake link. A stop by the person or a
// bot is "stop what you are doing now", not "ended for good": a message sent after it starts the agent's next turn on Laptop; Laptop
// being off is the sender's answer ("Not delivered") and the agent stays stopped.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ContractError, isContractError } from "../../contracts/common";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { LinkTransport } from "../../contracts/link-transport";
import { botToolDefs } from "../../bots/tools";
import { failureOf, isNotDeliveredOff } from "../../links/outbox";
import { DurableSessionHost } from "../../sessions/durable-host";
import { bridgeCommand } from "../bridge/main";
import { BridgeTokens } from "../bridge/tokens";
import { MEMORY_GONE, NOT_OPENED_AGAIN } from "../heard";
import { AgentManager } from "../manager";
import { noteAgentSession, noteOpener, openerOf } from "../records";
import { storeHomeFor } from "../../agent/paths";
import { placedOrders, settleThere, type PlacedDeps } from "../../deletion/placed";
import { sessionDeletionMethods } from "../../deletion/session-rpc";
import type { MethodContext } from "../../devices/rpc";
import { AgentPeers } from "../remote";
import type { FakeAcpStep } from "../testing/fake-acp-agent";
import { StallWatchdog } from "../watchdog";
import { waitFor, type World } from "./world";
import { closePair, delegate, HeldWatch, LAPTOP, make, notification, STUDIO, type Pair } from "./pair";

setDefaultTimeout(60_000);
const opened: { peers: AgentPeers; manager: AgentManager; host: DurableSessionHost }[] = [];
afterEach(async () => {
  for (const o of opened.splice(0)) {
    o.peers.close();
    await o.manager.close();
    await o.host.close();
  }
  await closePair();
});

const script: FakeAcpStep[][] = [[{ say: "one" }], [{ say: "two" }]];
const goOn = (id: string) => ({ from: "bot" as const, bot: "alpha", session: "s_alpha", text: "Go on.", deliveryId: `d_${id}` });
const hows = (w: World) => w.report("session").map((x) => x["how"]);
const goOnPrompts = (w: World) => w.report("prompt").filter((x) => String(x["text"]).includes("Go on.")).length;
const recordOf = (p: Pair, id: string) => join(p.a.mossHome, "run", "agents", `${id}.json`);

/** An agent placed on Laptop, finished its first turn, then stopped by Studio's bot. */
async function stopped(o: { windowMs?: number; turns?: FakeAcpStep[][] } = {}) {
  const p = make({ ...(o.windowMs === undefined ? {} : { windowMs: o.windowMs }), a: { durableHost: true }, b: { script: o.turns ?? script } });
  const r = await delegate(p);
  await waitFor(() => notification(p.a), "the first notification");
  await p.a.manager.stop(r.sessionId, { bot: "alpha" });
  await waitFor(() => p.b.manager.peerHosted(r.sessionId) === undefined, "the agent stopped on Laptop");
  expect(p.a.host.get(r.sessionId)?.status).toBe("stopped");
  // The agent's first answer and its stop's report are with the bot already: a message's turn is the next one.
  await waitFor(() => notifications(p.a) === 2, "the stop's report");
  return { p, id: r.sessionId, base: notifications(p.a) };
}

const notifications = (w: World) => w.parentInputs("task-notification").length;

/** Studio's daemon closes and a new one starts over the same home (a new session host that reads the sessions from disk, a new
 *  manager and link); `wrap` is its transport as the person's computers leave it. */
async function restartStudio(p: Pair, wrap: (t: LinkTransport) => LinkTransport = (t) => t) {
  p.peersA.close();
  await p.a.manager.close();
  await (p.a.host as unknown as DurableSessionHost).close();
  const host = new DurableSessionHost({ home: p.a.mossHome, clock: p.a.clock, approvals: p.a.approvals });
  host.open({ id: "s_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
  const manager = new AgentManager({
    home: p.a.mossHome, computer: "Studio", host, approvals: p.a.approvals, tree: p.a.tree, fence: p.a.fence, backends: () => [],
    tokens: new BridgeTokens(), bridge: { ...bridgeCommand(), socketPath: join(p.a.root, "unused.sock") }, watchdog: new StallWatchdog({ clock: p.a.clock }), clock: p.a.clock,
  });
  const peers = new AgentPeers(manager, {
    transport: wrap(p.net.endpoint(STUDIO)), computer: (n) => (n === "Laptop" ? { device: LAPTOP, online: true } : undefined), mayCall: () => true, fence: p.fenceA, clock: p.a.clock, home: p.a.mossHome,
  });
  opened.push({ peers, manager, host });
  return { peers, manager, host };
}

/** A transport that refuses every dial as one does for a device that isn't paired here any more. */
function refusingDial(t: LinkTransport): LinkTransport {
  return new Proxy(t, {
    get: (target, prop, recv) => {
      if (prop === "connect") return async (peer: string) => { throw new ContractError("refused", `${peer} isn't a paired device`, { peer, revoked: true }); };
      const v = Reflect.get(target, prop, recv) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

describe("the person deletes a session whose agent ran on another environment", () => {
  const SAVED = "22222222-0000-4000-8000-000000000001", OTHER = "22222222-0000-4000-8000-000000000002";
  const savedOn = (w: World, id: string) => {
    const dir = join(storeHomeFor(w.mossHome), "projects", "-there");
    mkdirSync(dir, { recursive: true });
    for (const s of [".jsonl", ".permission-journal.jsonl"]) writeFileSync(join(dir, `${id}${s}`), "{}\n");
    return () => (existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith(id)) : []);
  };
  const TERMINAL = { caller: { kind: "user", client: "cli" } } as unknown as MethodContext;
  async function placedAgent() {
    const { p, id } = await stopped();
    const placed: PlacedDeps = { self: () => "Studio", up: () => !p.peersA.isDown(LAPTOP), forget: (o) => p.peersA.forgetThere(o) };
    const remove = sessionDeletionMethods({ home: p.a.mossHome, host: p.a.host as unknown as DurableSessionHost, openCard: (async () => ({ allowed: Promise.resolve(false) })) as never, placed })["session.delete"]!;
    // What the runtime there keeps of it: one written down there, one only this environment's record names, and another session's.
    noteAgentSession(p.b.mossHome, id, SAVED);
    return { p, id, placed, its: savedOn(p.b, SAVED), others: savedOn(p.b, OTHER), delete: () => remove({ id, confirm: true }, TERMINAL) as Promise<{ applied: boolean; later?: string[] }> };
  }

  test("what its agent's runtime kept there is deleted there, and another's stays", async () => {
    const w = await placedAgent();
    expect(await w.delete()).toEqual({ applied: true });
    expect([w.its(), w.others().length]).toEqual([[], 2]);
    expect(placedOrders(w.p.a.mossHome)).toEqual([]);
    expect(openerOf(w.p.b.mossHome, w.id)).toBeUndefined();
    // Asked once more, it is done all the same.
    expect(await w.p.peersA.forgetThere({ id: w.id, computer: "Laptop", saved: [SAVED] })).toBe(true);
  });

  test("that environment is off: the person hears that it happens later, and it does once it is back", async () => {
    const w = await placedAgent();
    w.p.net.partition(STUDIO, LAPTOP);
    await waitFor(() => w.p.peersA.isDown(LAPTOP), "Studio seeing the link down");
    expect(await w.delete()).toEqual({ applied: true, later: ["Laptop"] });
    expect(w.p.a.host.get(w.id)).toBeUndefined();
    expect(w.its()).toHaveLength(2);
    expect(await settleThere(w.p.a.mossHome, w.placed)).toEqual(["Laptop"]);
    w.p.net.heal(STUDIO, LAPTOP);
    await waitFor(async () => (await settleThere(w.p.a.mossHome, w.placed)).length === 0, "it done once the link is back");
    expect([w.its(), w.others().length]).toEqual([[], 2]);
  });

  test("another environment than the one that opened it last is refused, and nothing goes", async () => {
    const w = await placedAgent();
    noteOpener(w.p.b.mossHome, w.id, "another-device");
    await expect(w.p.peersA.forgetThere({ id: w.id, computer: "Laptop", saved: [SAVED] })).rejects.toThrow("opened this agent last");
    expect(w.its()).toHaveLength(2);
  });
});

describe("a message to a stopped agent placed on another environment", () => {
  test("a message to a stopped agent placed on another environment resumes it there in its saved conversation, once", async () => {
    const { p, id, base } = await stopped();
    expect(existsSync(recordOf(p, id))).toBe(true);
    expect(p.a.manager.canResume(id)).toBe(true);
    await p.a.host.deliver(id, goOn(id));
    await waitFor(() => notifications(p.a) === base + 1, "the next notification");
    expect(hows(p.b)).toEqual(["new", "resume"]);
    expect(goOnPrompts(p.b)).toBe(1);
    expect(p.b.manager.peerHosted(id)).toBeDefined();
    expect(p.a.host.get(id)?.status).not.toBe("stopped");
    // The same delivery sent again lands nowhere new.
    await p.a.host.deliver(id, goOn(id));
    await Bun.sleep(300);
    expect(goOnPrompts(p.b)).toBe(1);
    expect(hows(p.b)).toEqual(["new", "resume"]);
    // Stopped again, it is resumable again, and the second report of its stop is its own.
    await p.a.manager.stop(id, { bot: "alpha" });
    expect(p.a.manager.canResume(id)).toBe(true);
  });

  test("its saved conversation can't be opened there: told in plain words, none begun in its place, and the next message goes on with it", async () => {
    const { p, id, base } = await stopped();
    const config = JSON.parse(readFileSync(p.b.agent.config, "utf8")) as Record<string, unknown>;
    writeFileSync(p.b.agent.config, JSON.stringify({ ...config, cantReopen: true }));
    await p.a.host.deliver(id, goOn(id));
    await waitFor(() => notifications(p.a) === base + 1, "the turn that can't open it");
    expect((p.a.parentInputs("task-notification").at(-1)?.input as { text?: string }).text).toContain(NOT_OPENED_AGAIN);
    expect(hows(p.b).filter((h) => h === "new")).toHaveLength(1);
    writeFileSync(p.b.agent.config, JSON.stringify(config));
    await p.a.host.deliver(id, { ...goOn(id), deliveryId: "d_next" });
    await waitFor(() => notifications(p.a) === base + 2, "the next message's turn");
    expect(hows(p.b).at(-1)).toBe("resume");
    expect(hows(p.b).filter((h) => h === "new")).toHaveLength(1);
  });

  test("not at the next message either: it begins another there, given the conversation as this environment keeps it", async () => {
    const { p, id, base } = await stopped();
    const config = JSON.parse(readFileSync(p.b.agent.config, "utf8")) as Record<string, unknown>;
    writeFileSync(p.b.agent.config, JSON.stringify({ ...config, cantReopen: true }));
    for (const n of [1, 2]) {
      await p.a.host.deliver(id, { ...goOn(id), deliveryId: `d_${n}` });
      await waitFor(() => notifications(p.a) === base + n, `turn ${n}`);
    }
    expect(hows(p.b).filter((h) => h === "new")).toHaveLength(2);
    const last = String(p.b.report("prompt").at(-1)!["text"]);
    expect(last).toContain("You: one"); // what the agent had answered, which only this environment's record holds
    expect(p.a.host.history(id).some((r) => r.type === "driver" && r.event.type === "agent_notice" && (r.event as { text?: string }).text === MEMORY_GONE)).toBe(true);
  });

  test("a bot's SendMessage to it resumes it the same way", async () => {
    const { p, id, base } = await stopped();
    const bots = { list: () => [], has: () => false, mainSession: () => undefined, deliverTo: async () => ({ disposition: "turn" as const }) };
    const [send] = botToolDefs({ host: p.a.host as never, bots: bots as never, agents: p.a.manager.sessionHooks().agents }, "s_alpha");
    const r = await send!.run({ to: id, message: "Go on." });
    expect(r.isError).toBe(false);
    await waitFor(() => notifications(p.a) === base + 1, "the next notification");
    expect(hows(p.b)).toEqual(["new", "resume"]);
    expect(goOnPrompts(p.b)).toBe(1);
  });

  test("the person's message to a stopped agent starts its next turn on its saved session, once", async () => {
    const { p, id, base } = await stopped();
    const message = { text: "Go on.", device: "dev-phone", sentAt: p.a.clock.now(), clientMessageId: "c_one" };
    await p.a.host.sendUser(id, message);
    await waitFor(() => notifications(p.a) === base + 1, "the next notification");
    expect(hows(p.b)).toEqual(["new", "resume"]);
    expect(goOnPrompts(p.b)).toBe(1);
    // The same message sent again is the first one's answer.
    await p.a.host.sendUser(id, message);
    await Bun.sleep(300);
    expect(goOnPrompts(p.b)).toBe(1);
    expect(hows(p.b)).toEqual(["new", "resume"]);
  });

  test("when that environment is off: Not delivered after the window, and the agent stays stopped", async () => {
    const { p, id, base } = await stopped({ windowMs: 1_000 });
    p.net.partition(STUDIO, LAPTOP);
    await waitFor(() => p.peersA.isDown(LAPTOP), "Studio seeing the link down");
    await Bun.sleep(1_100);
    const at = Date.now();
    const err = await p.a.host.deliver(id, goOn(id)).catch((e: unknown) => e);
    expect(Date.now() - at).toBeLessThan(1_500);
    expect(isNotDeliveredOff(err)).toBe(true);
    expect((err as Error).message).toBe("Not delivered: Laptop is off");
    // The person's own message is told the same.
    const typed = await p.a.host.sendUser(id, { text: "Go on.", device: "dev-phone", sentAt: p.a.clock.now(), clientMessageId: "c_off" }).catch((e: unknown) => e);
    expect((typed as Error).message).toBe("Not delivered: Laptop is off");
    // The bot's SendMessage says it in those words alone.
    const bots = { list: () => [], has: () => false, mainSession: () => undefined, deliverTo: async () => ({ disposition: "turn" as const }) };
    const [send] = botToolDefs({ host: p.a.host as never, bots: bots as never, agents: p.a.manager.sessionHooks().agents }, "s_alpha");
    expect(await send!.run({ to: id, message: "Go on." })).toEqual({ text: "Not delivered: Laptop is off.", isError: true });
    // Still stopped, nothing sent there, and its saved session still named.
    expect(p.a.host.get(id)?.status).toBe("stopped");
    expect(existsSync(recordOf(p, id))).toBe(true);
    expect(hows(p.b)).toEqual(["new"]);
    // Back on, the same message goes.
    p.net.heal(STUDIO, LAPTOP);
    await waitFor(() => !p.peersA.isDown(LAPTOP), "the link back");
    await p.a.host.deliver(id, { ...goOn(id), deliveryId: "d_later" });
    await waitFor(() => notifications(p.a) === base + 1, "the next notification");
    expect(hows(p.b)).toEqual(["new", "resume"]);
    expect(goOnPrompts(p.b)).toBe(1);
  });

  test("ListAgents calls a stopped placed agent resumable", async () => {
    const { p, id, base } = await stopped();
    const bots = { list: () => [], has: (b: string) => b === "alpha", mainSession: () => "s_alpha", deliverTo: async () => ({ disposition: "turn" as const }) };
    const list = botToolDefs({ host: p.a.host as never, bots: bots as never, agents: p.a.manager.sessionHooks().agents }, "s_alpha").find((t) => t.name === "ListAgents")!;
    const line = (await list.run({})).text.split("\n").find((l) => l.startsWith(`- ${id}`));
    expect(line).toContain("stopped, resumable");
    expect(line).toContain("on Laptop");
  });

  test("an agent stopped before this version is refused: it was stopped before this version: start a new agent", async () => {
    const { p, id, base } = await stopped();
    // Stopped by a build that kept nothing of its saved session.
    rmSync(recordOf(p, id));
    expect(p.a.manager.canResume(id)).toBe(false);
    const err = await p.a.host.deliver(id, goOn(id)).catch((e: unknown) => e);
    expect(isContractError(err, "closed")).toBe(true);
    expect((err as Error).message).toContain("it was stopped before this version: start a new agent");
    const typed = await p.a.host.sendUser(id, { text: "Go on.", device: "dev-phone", sentAt: p.a.clock.now(), clientMessageId: "c_old" }).catch((e: unknown) => e);
    expect((typed as Error).message).toContain("it was stopped before this version: start a new agent");
    const bots = { list: () => [], has: (b: string) => b === "alpha", mainSession: () => "s_alpha", deliverTo: async () => ({ disposition: "turn" as const }) };
    const tools = botToolDefs({ host: p.a.host as never, bots: bots as never, agents: p.a.manager.sessionHooks().agents }, "s_alpha");
    const sent = await tools.find((t) => t.name === "SendMessage")!.run({ to: id, message: "Go on." });
    expect(sent).toEqual({ text: `The session ${id} has ended (it was stopped before this version: start a new agent); it takes no messages.`, isError: true });
    // Not listed as running or resumable either.
    expect((await tools.find((t) => t.name === "ListAgents")!.run({})).text).not.toContain(id);
    expect(p.a.host.get(id)?.status).toBe("stopped");
    expect(hows(p.b)).toEqual(["new"]);
  });

  test("a stopped placed agent with nothing new sent stays stopped, through the link dropping and coming back and a restart's reattach pass", async () => {
    const { p, id, base } = await stopped();
    p.net.partition(STUDIO, LAPTOP);
    await waitFor(() => p.peersA.isDown(LAPTOP), "Studio seeing the link down");
    p.net.heal(STUDIO, LAPTOP);
    await waitFor(() => !p.peersA.isDown(LAPTOP), "the link back");
    // A restart reopens no stopped session.
    expect(p.a.manager.reattach(p.a.host.get(id)!)).toBe(false);
    await Bun.sleep(500);
    expect(p.a.host.get(id)?.status).toBe("stopped");
    expect(p.b.manager.peerHosted(id)).toBeUndefined();
    expect(hows(p.b)).toEqual(["new"]);
    expect(notifications(p.a)).toBe(base);
  });

  test("the other environment refuses to open it again: the agent stays stopped, and the sender gets that environment's own words", async () => {
    const { p, id, base } = await stopped();
    // Its plugin there is not the one that ran it.
    const file = recordOf(p, id);
    writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, "utf8")) as object), pluginId: "someone/else" }));
    const err = await p.a.host.deliver(id, goOn(id)).catch((e: unknown) => e);
    expect(isContractError(err, "refused")).toBe(true);
    expect((err as Error).message).toContain("plugin changed on Laptop");
    const bots = { list: () => [], has: () => false, mainSession: () => undefined, deliverTo: async () => ({ disposition: "turn" as const }) };
    const [send] = botToolDefs({ host: p.a.host as never, bots: bots as never, agents: p.a.manager.sessionHooks().agents }, "s_alpha");
    const said = await send!.run({ to: id, message: "Go on." });
    expect(said.isError).toBe(true);
    expect(said.text).toContain("plugin changed on Laptop");
    expect(p.a.host.get(id)?.status).toBe("stopped");
    expect(hows(p.b)).toEqual(["new"]);
    expect(p.b.manager.peerHosted(id)).toBeUndefined();
  });

  test("two senders at once start it once and both messages are its turns", async () => {
    const { p, id, base } = await stopped({ turns: [[{ say: "one" }], [{ say: "two" }], [{ say: "three" }]] });
    await Promise.all([
      p.a.host.deliver(id, { from: "bot", bot: "alpha", session: "s_alpha", text: "First thing.", deliveryId: "d_first" }),
      p.a.host.deliver(id, { from: "bot", bot: "alpha", session: "s_alpha", text: "Second thing.", deliveryId: "d_second" }),
    ]);
    await waitFor(() => notifications(p.a) === base + 2, "both turns' notifications");
    expect(hows(p.b)).toEqual(["new", "resume"]);
    const said = (text: string) => p.b.report("prompt").filter((x) => String(x["text"]).includes(text)).length;
    expect([said("First thing."), said("Second thing.")]).toEqual([1, 1]);
  });

  test("a stop given up earlier never lands on the agent opened again, and is moot once it is open", async () => {
    // Studio hasn't heard the link is down yet when its stop goes: the stop is lost, and given up at the window's end.
    const heldA = new HeldWatch();
    const staleLinks = (t: LinkTransport): LinkTransport => new Proxy(t, {
      get: (target, prop, recv) => {
        if (prop === "links") return () => (heldA.held ? target.links().map((l) => ({ ...l, up: true })) : target.links());
        const v = Reflect.get(target, prop, recv) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    const p = make({ heldWatchA: heldA, wrapA: staleLinks, windowMs: 400, a: { durableHost: true }, b: { script } });
    const r = await delegate(p);
    await waitFor(() => notification(p.a), "the first notification");
    heldA.held = true;
    p.net.partition(STUDIO, LAPTOP);
    const err = await p.a.manager.stop(r.sessionId, { bot: "alpha" }).then(() => undefined, (e: unknown) => e);
    expect(isContractError(err, "computer_offline")).toBe(true);
    expect(p.a.host.get(r.sessionId)?.status).toBe("stopped");
    expect(await p.peersA.stopSettled(r.sessionId)).toMatchObject({ computer: "Laptop", why: "unreachable" });
    const base = notifications(p.a);
    p.net.heal(STUDIO, LAPTOP);
    heldA.release();
    await waitFor(() => !p.peersA.isDown(LAPTOP), "the link back");
    // The agent never got the stop: it is still there, and a message goes to it as its next turn.
    expect(p.b.manager.peerHosted(r.sessionId)).toBeDefined();
    await p.a.host.deliver(r.sessionId, goOn(r.sessionId));
    await waitFor(() => notifications(p.a) === base + 1, "the next notification");
    await Bun.sleep(300);
    expect(p.b.manager.peerHosted(r.sessionId)).toBeDefined();
    expect(goOnPrompts(p.b)).toBe(1);
    expect(await p.peersA.stopSettled(r.sessionId)).toBeUndefined();
    // A TaskStop now stops it, as for any agent that runs there.
    await p.a.manager.stop(r.sessionId, { bot: "alpha" });
    await waitFor(() => p.b.manager.peerHosted(r.sessionId) === undefined, "the agent stopped there");
  });

  test("an environment removed from the person's environments is refused at once, and the agent stays stopped", async () => {
    const { p, id, base } = await stopped();
    p.net.partition(STUDIO, LAPTOP);
    const { host, manager } = await restartStudio(p, refusingDial);
    expect(host.get(id)?.status).toBe("stopped");
    const at = Date.now();
    expect(await manager.placedOff(id)).toBe("Laptop was removed from your environments");
    const err = await host.deliver(id, goOn(id)).catch((e: unknown) => e);
    expect(Date.now() - at).toBeLessThan(1_000);
    expect(isNotDeliveredOff(err)).toBe(true);
    expect((err as Error).message).toBe("Not delivered: Laptop was removed from your environments");
    // Final, as its words say: a computer that is off is another answer (`computer_offline`), which a sender waits through its window for.
    expect(isContractError(err, "refused")).toBe(true);
    expect(failureOf(err)).toBe("final");
    expect(host.get(id)?.status).toBe("stopped");
    expect(hows(p.b)).toEqual(["new"]);
  });

  test("after Studio restarts, a message to the stopped agent still resumes it on Laptop, once", async () => {
    const { p, id, base } = await stopped();
    const { host, manager } = await restartStudio(p);
    expect(host.get(id)?.status).toBe("stopped");
    expect(manager.canResume(id)).toBe(true);
    const was = host.history("s_alpha").filter((x) => x.type === "input" && x.input.from === "task-notification").length;
    expect(was).toBe(base);
    // Nothing sent: it stays stopped.
    await Bun.sleep(300);
    expect(host.get(id)?.status).toBe("stopped");
    expect(hows(p.b)).toEqual(["new"]);
    await host.deliver(id, goOn(id));
    await waitFor(() => host.history("s_alpha").filter((x) => x.type === "input" && x.input.from === "task-notification").length === base + 1, "the next notification");
    expect(hows(p.b)).toEqual(["new", "resume"]);
    expect(goOnPrompts(p.b)).toBe(1);
  });

  test("an agent deleted or stopped for another reason is not resumable", async () => {
    const p = make({ a: { durableHost: true }, b: { script } });
    const r = await delegate(p);
    await waitFor(() => notification(p.a), "the first notification");
    await p.a.host.stop(r.sessionId, "its bot was archived");
    await waitFor(() => p.b.manager.peerHosted(r.sessionId) === undefined, "the agent stopped on Laptop");
    expect(p.a.manager.canResume(r.sessionId)).toBe(false);
    expect(existsSync(recordOf(p, r.sessionId))).toBe(false);
    const err = await p.a.host.deliver(r.sessionId, goOn(r.sessionId)).catch((e: unknown) => e);
    expect(isContractError(err, "closed")).toBe(true);
    expect(hows(p.b)).toEqual(["new"]);
  });
});
