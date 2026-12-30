// Agents on other computers never lose a delivery (remote.ts): a turn whose computer restarted, or whose end was lost
// with the link, ends once the link is back (taken from there, or cut off, said once); a turn notice of an earlier
// daemon on the bot's computer is never taken for a new one; a stop or an interrupt to a computer that is off is tried
// through a short window and then given up, never kept, and the bot is never told "Stopped" before it is. Two computers
// on the fake link, which really drops and restores the link, and a restart of one side.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { join } from "node:path";
import { ContractError, isContractError } from "../../contracts/common";
import { FakeSessionDriver, FakeSessionHost } from "../../contracts/fakes/session-host";
import { AgentManager, REATTACH_RETRY_MS } from "../manager";
import { BridgeTokens } from "../bridge/tokens";
import { agentToolDefs } from "../tools";
import { bridgeCommand } from "../bridge/main";
import { StallWatchdog } from "../watchdog";
import { AgentPeers, cutOffText, pendingStopsFile } from "../remote";
import type { FakeAcpStep } from "../testing/fake-acp-agent";
import type { LinkTransport } from "../../contracts/link-transport";
import { waitFor, World } from "./world";
import { blockedOn, closePair, delegate, HeldWatch, LAPTOP, make, notification, proceed, STUDIO, type Pair } from "./pair";

setDefaultTimeout(60_000);

const opened: { peers: AgentPeers; manager: AgentManager }[] = [];
afterEach(async () => {
  for (const o of opened.splice(0)) {
    o.peers.close();
    await o.manager.close();
  }
  await closePair();
});

const computers = (n: string) => (n === "Laptop" ? { device: LAPTOP, online: true } : n === "Studio" ? { device: STUDIO, online: true } : undefined);

/** A new daemon on one side's home and device, after the old one went (a restart). */
function restart(p: Pair, side: "a" | "b"): { peers: AgentPeers; manager: AgentManager; host: FakeSessionHost } {
  const w = side === "a" ? p.a : p.b;
  const host = new FakeSessionHost({ clock: w.clock, approvals: w.approvals });
  if (side === "a") host.open({ id: "s_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
  const manager = new AgentManager({
    home: w.mossHome, computer: side === "a" ? "Studio" : "Laptop", host, approvals: w.approvals, tree: w.tree, fence: w.fence, backends: () => [],
    tokens: new BridgeTokens(), bridge: { ...bridgeCommand(), socketPath: join(w.root, "unused.sock") }, watchdog: new StallWatchdog({ clock: w.clock }), clock: w.clock,
  });
  const peers = new AgentPeers(manager, { transport: p.net.endpoint(side === "a" ? STUDIO : LAPTOP), computer: computers, mayCall: () => true, fence: side === "a" ? p.fenceA : p.fenceB, clock: w.clock, home: w.mossHome });
  opened.push({ peers, manager });
  return { peers, manager, host };
}

const notifications = (p: Pair) => p.a.parentInputs("task-notification").map((x) => x.input as { stopReason: string; text: string });

describe("a turn on another environment always ends", () => {
  test("the other environment restarted mid-turn: once the link is back the turn ends cut off, said once, never again at a later link-up", async () => {
    const p = make({ b: { script: [[{ say: "Working." }, { wait: true }, { say: "Done." }]] } });
    await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the agent at work");
    // Laptop's daemon goes while the link is down (its agents' processes with it), and a new one starts.
    p.net.partition(STUDIO, LAPTOP);
    p.peersB.close();
    await p.b.manager.close();
    restart(p, "b");
    p.net.heal(STUDIO, LAPTOP);
    const n = await waitFor(() => notification(p.a), "the turn's end");
    expect(n).toMatchObject({ stopReason: "cancelled", text: cutOffText("Laptop") });
    expect(n.text).toBe("cut off: Laptop restarted while it ran");
    // Another drop and link-up says nothing more.
    p.net.partition(STUDIO, LAPTOP);
    await Bun.sleep(100);
    p.net.heal(STUDIO, LAPTOP);
    await Bun.sleep(600);
    expect(notifications(p)).toHaveLength(1);
  });

  test("a turn's end lost on the link after it left the other environment is taken from there once the link is back", async () => {
    const p = make({ b: { script: [[{ say: "Working." }, { wait: true }, { say: "Done." }]] } });
    const r = await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the agent at work");
    // The link loses the turn's end after Laptop sent it (and took it off its outbox).
    const link = p.net.endpoint(LAPTOP).linkTo(STUDIO);
    const send = link.notify.bind(link);
    let lost = 0;
    link.notify = (method: string, params: unknown, opts?: Parameters<typeof send>[2]) => {
      if (method === "agent.turnEnded" && lost === 0) {
        lost++;
        return;
      }
      send(method, params, opts);
    };
    proceed(p.b);
    await waitFor(() => lost === 1, "the end lost");
    await Bun.sleep(300);
    expect(notification(p.a)).toBeUndefined();
    expect(p.b.manager.peerHosted(r.sessionId)).toBeDefined();
    // A drop and the link back: Studio asks after the turn it waits on.
    p.net.partition(STUDIO, LAPTOP);
    await Bun.sleep(100);
    p.net.heal(STUDIO, LAPTOP);
    const n = await waitFor(() => notification(p.a), "the turn's end, asked for");
    expect(n).toMatchObject({ stopReason: "end_turn", text: "Working.Done." });
    await Bun.sleep(300);
    expect(notifications(p)).toHaveLength(1);
  });

  test("a turn notice from an earlier daemon on the bot's environment (another run) is dropped; this daemon's is taken", async () => {
    const p = make({ b: { script: [[{ say: "Working." }, { wait: true }, { say: "Done." }]] } });
    const r = await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the agent at work");
    // An end of turn 1 that names another run of Studio's daemon (one before a restart) arrives from Laptop.
    const link = await p.net.endpoint(LAPTOP).connect(STUDIO);
    link.notify("agent.turnEnded", { id: r.sessionId, turn: 1, run: "1-0000000000000000", end: { reason: "end_turn", text: "OLD" }, fence: p.fenceB.token() });
    await Bun.sleep(300);
    expect(notification(p.a)).toBeUndefined();
    // The same with this daemon's own run is taken.
    proceed(p.b);
    const n = await waitFor(() => notification(p.a), "the turn's end");
    expect(n).toMatchObject({ stopReason: "end_turn", text: "Working.Done." });
    expect(notifications(p)).toHaveLength(1);
    expect(p.peersA.run).toMatch(/^\d+-[0-9a-f]{16}$/);
  });

  test("a failure there keeps its code on the way here, so the apps say it in the person's language", async () => {
    const p = make({ b: { script: [[{ say: "Working." }, { wait: true }, { say: "Done." }]] } });
    const r = await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the agent at work");
    const link = await p.net.endpoint(LAPTOP).connect(STUDIO);
    const event = { type: "agent_error", code: "rate_limit", message: "You have reached Anthropic's limit for now. Wait a moment, then try again." };
    link.notify("agent.event", { id: r.sessionId, turn: 1, run: p.peersA.run, event, fence: p.fenceB.token() });
    await waitFor(() => p.a.host.history(r.sessionId).some((x) => x.type === "driver" && x.event.type === "agent_error"), "the failure here");
    expect(p.a.host.history(r.sessionId).flatMap((x) => (x.type === "driver" && x.event.type === "agent_error" ? [x.event] : []))[0]).toMatchObject(event);
  });

  test("a failure there comes with the sentence the person reads; from an older MOSS, which sends none, it is made here", async () => {
    const text = "provider request failed (server): HTTP 529 — {}";
    for (const [said, reads] of [["Anthropic is busy.", "Anthropic is busy."], [undefined, "The provider is busy or not working right now. Try again in a moment."]] as const) {
      const p = make({ b: { script: [[{ say: "Working." }, { wait: true }, { say: "Done." }]] } });
      const r = await delegate(p);
      await waitFor(() => blockedOn(p.b, "wait"), "the agent at work");
      const link = await p.net.endpoint(LAPTOP).connect(STUDIO);
      link.notify("agent.turnEnded", { id: r.sessionId, turn: 1, run: p.peersA.run, end: { reason: "failed", failure: "error", text, ...(said === undefined ? {} : { said }) }, fence: p.fenceB.token() });
      const n = await waitFor(() => notification(p.a), "the turn's end");
      expect(n).toMatchObject({ stopReason: "error", text, said: reads });
    }
  });
});

describe("a stop or an interrupt to an environment that is off is given up after the window, never kept", () => {
  const script: FakeAcpStep[][] = [[{ say: "Working." }, { wait: true }, { tool: { kind: "execute", title: "npm test", rawInput: { command: "npm test" } } }, { say: "Done." }]];

  test("a TaskStop to an agent on an environment that is off is refused at once, saying it may still be running there; a later TaskStop stops it", async () => {
    const p = make({ windowMs: 2_000, b: { script } });
    const r = await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the agent at work");
    p.net.partition(STUDIO, LAPTOP);
    await waitFor(() => p.peersA.isDown(LAPTOP), "Studio seeing the link down");
    // Off past the window: refused at once, never after another window.
    await Bun.sleep(2_100);
    const at = Date.now();
    const err = await p.a.manager.stop(r.sessionId, { bot: "alpha" }).then(() => undefined, (e: unknown) => e);
    expect(Date.now() - at).toBeLessThan(1_500);
    expect(isContractError(err, "computer_offline")).toBe(true);
    expect((err as Error).message).toBe(`Not delivered: Laptop is off, so ${r.sessionId} wasn't stopped and may still be running there`);
    // The bot's TaskStop says the same, in those words alone.
    const taskStop = agentToolDefs(p.a.manager, { bot: "alpha", session: "s_alpha", origin: "user" }, { backends: () => ["fake"] }).find((t) => t.name === "TaskStop")!;
    expect(await taskStop.run({ id: r.sessionId })).toEqual({ text: `Not delivered: Laptop is off, so ${r.sessionId} wasn't stopped and may still be running there.`, isError: true });
    // Nothing stopped here, and nothing kept to stop it later.
    expect(p.a.host.get(r.sessionId)?.status).not.toBe("stopped");
    expect(existsSync(pendingStopsFile(p.a.mossHome))).toBe(false);
    p.net.heal(STUDIO, LAPTOP);
    await waitFor(() => !p.peersA.isDown(LAPTOP), "the link back");
    await Bun.sleep(300);
    expect(p.b.manager.peerHosted(r.sessionId)).toBeDefined();
    // Asked again now that it is back: stopped there.
    await p.a.manager.stop(r.sessionId, { bot: "alpha" });
    await waitFor(() => p.b.manager.peerHosted(r.sessionId) === undefined, "the agent stopped there");
    expect(p.a.host.get(r.sessionId)?.status).toBe("stopped");
  });

  test("a message to an agent placed on an environment that is off is refused at once, Not delivered; the environment back, it goes", async () => {
    const p = make({ windowMs: 1_000, b: { script } });
    const r = await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the agent at work");
    expect(await p.a.manager.placedOff(r.sessionId)).toBeUndefined();
    p.net.partition(STUDIO, LAPTOP);
    await waitFor(() => p.peersA.isDown(LAPTOP), "Studio seeing the link down");
    await Bun.sleep(1_100);
    const at = Date.now();
    expect(await p.a.manager.placedOff(r.sessionId)).toBe("Laptop is off");
    expect(Date.now() - at).toBeLessThan(500);
    // Any other session is no placed agent.
    expect(await p.a.manager.placedOff("s_alpha")).toBeUndefined();
    p.net.heal(STUDIO, LAPTOP);
    await waitFor(() => !p.peersA.isDown(LAPTOP), "the link back");
    expect(await p.a.manager.placedOff(r.sessionId)).toBeUndefined();
  });

  test("the agent's environment off since this environment's MOSS started: a message to it and a TaskStop are refused within the window, and the session stays as it was", async () => {
    const p = make({ b: { script } });
    const r = await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the agent at work");
    const view = p.a.host.get(r.sessionId)!;
    // Laptop goes off, and Studio's MOSS starts again meanwhile: the new one never saw a link to Laptop, nor its drop.
    p.net.partition(STUDIO, LAPTOP);
    p.peersA.close();
    await p.a.manager.close();
    const host = new FakeSessionHost({ clock: p.a.clock, approvals: p.a.approvals });
    host.open({ id: "s_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    const manager = new AgentManager({
      home: p.a.mossHome, computer: "Studio", host, approvals: p.a.approvals, tree: p.a.tree, fence: p.a.fence, backends: () => [],
      tokens: new BridgeTokens(), bridge: { ...bridgeCommand(), socketPath: join(p.a.root, "unused.sock") }, watchdog: new StallWatchdog({ clock: p.a.clock }), clock: p.a.clock,
    });
    // Each dial to a computer that is off takes a while (here 1 s) before it fails.
    let dials = 0;
    const slowDials = slowDial(p.net.endpoint(STUDIO), 1_000, () => void dials++);
    const peers = new AgentPeers(manager, { transport: slowDials, computer: (n) => (n === "Laptop" ? { device: LAPTOP, online: false } : undefined), mayCall: () => true, fence: p.fenceA, clock: p.a.clock, home: p.a.mossHome, offlineWindowMs: 600 });
    opened.push({ peers, manager });
    expect(manager.reattach(view)).toBe(true);
    expect(peers.isDown(LAPTOP)).toBe(false);
    const at = Date.now();
    expect(await manager.placedOff(r.sessionId)).toBe("Laptop is off");
    const took = Date.now() - at;
    expect(took).toBeGreaterThanOrEqual(500);
    expect(took).toBeLessThan(5_000);
    // The window has run out: off now, answered at once, never after another dial (one goes on in the background).
    const again = Date.now();
    expect(await manager.placedOff(r.sessionId)).toBe("Laptop is off");
    expect(Date.now() - again).toBeLessThan(300);
    // The TaskStop is refused at once too, and the session is as it was.
    const before = host.get(r.sessionId)!.status;
    const stopAt = Date.now();
    const err = await manager.stop(r.sessionId, { bot: "alpha" }).then(() => undefined, (e: unknown) => e);
    expect(Date.now() - stopAt).toBeLessThan(300);
    expect(dials).toBeGreaterThan(0);
    expect((err as Error).message).toBe(`Not delivered: Laptop is off, so ${r.sessionId} wasn't stopped and may still be running there`);
    expect(host.get(r.sessionId)!.status).toBe(before);
  });

  test("an agent whose environment was removed from the person's computers: a message and a TaskStop are refused at once, saying it was removed", async () => {
    const p = make({ b: { script } });
    const r = await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the agent at work");
    const view = p.a.host.get(r.sessionId)!;
    p.net.partition(STUDIO, LAPTOP);
    p.peersA.close();
    await p.a.manager.close();
    const host = new FakeSessionHost({ clock: p.a.clock, approvals: p.a.approvals });
    host.open({ id: "s_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    const manager = new AgentManager({
      home: p.a.mossHome, computer: "Studio", host, approvals: p.a.approvals, tree: p.a.tree, fence: p.a.fence, backends: () => [],
      tokens: new BridgeTokens(), bridge: { ...bridgeCommand(), socketPath: join(p.a.root, "unused.sock") }, watchdog: new StallWatchdog({ clock: p.a.clock }), clock: p.a.clock,
    });
    // The transport refuses a device that isn't paired any more.
    const unpaired = refusingDial(p.net.endpoint(STUDIO));
    const peers = new AgentPeers(manager, { transport: unpaired, computer: (n) => (n === "Laptop" ? { device: LAPTOP, online: false } : undefined), mayCall: () => true, fence: p.fenceA, clock: p.a.clock, home: p.a.mossHome });
    opened.push({ peers, manager });
    expect(manager.reattach(view)).toBe(true);
    const at = Date.now();
    expect(await manager.placedOff(r.sessionId)).toBe("Laptop was removed from your environments");
    expect(Date.now() - at).toBeLessThan(500);
    const taskStop = agentToolDefs(manager, { bot: "alpha", session: "s_alpha", origin: "user" }, { backends: () => ["fake"] }).find((t) => t.name === "TaskStop")!;
    expect(await taskStop.run({ id: r.sessionId })).toEqual({ text: "Not delivered: Laptop was removed from your environments.", isError: true });
    expect(Date.now() - at).toBeLessThan(1_000);
  });

  test("an agent whose environment doesn't know this device yet (it just restarted): a message is not refused as removed, it is tried through the window", async () => {
    const p = make({ b: { script } });
    const r = await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the agent at work");
    const view = p.a.host.get(r.sessionId)!;
    p.net.partition(STUDIO, LAPTOP);
    p.peersA.close();
    await p.a.manager.close();
    const host = new FakeSessionHost({ clock: p.a.clock, approvals: p.a.approvals });
    host.open({ id: "s_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    const manager = new AgentManager({
      home: p.a.mossHome, computer: "Studio", host, approvals: p.a.approvals, tree: p.a.tree, fence: p.a.fence, backends: () => [],
      tokens: new BridgeTokens(), bridge: { ...bridgeCommand(), socketPath: join(p.a.root, "unused.sock") }, watchdog: new StallWatchdog({ clock: p.a.clock }), clock: p.a.clock,
    });
    let dials = 0;
    const notYet = refusingDial(p.net.endpoint(STUDIO), "unpaired", () => void dials++);
    const peers = new AgentPeers(manager, { transport: notYet, computer: (n) => (n === "Laptop" ? { device: LAPTOP, online: false } : undefined), mayCall: () => true, fence: p.fenceA, clock: p.a.clock, home: p.a.mossHome, offlineWindowMs: 600 });
    opened.push({ peers, manager });
    expect(manager.reattach(view)).toBe(true);
    const at = Date.now();
    expect(await manager.placedOff(r.sessionId)).toBe("Laptop is off");
    const took = Date.now() - at;
    expect(took).toBeGreaterThanOrEqual(500);
    expect(took).toBeLessThan(5_000);
    expect(dials).toBeGreaterThan(1);
  });

  test("a TaskStop while the link just dropped waits through the window: the environment back within it stops the agent once", async () => {
    const p = make({ windowMs: 5_000, b: { script } });
    const r = await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the agent at work");
    p.net.partition(STUDIO, LAPTOP);
    await waitFor(() => p.peersA.isDown(LAPTOP), "Studio seeing the link down");
    const stopping = p.a.manager.stop(r.sessionId, { bot: "alpha" });
    await Bun.sleep(300);
    p.net.heal(STUDIO, LAPTOP);
    await stopping;
    await waitFor(() => p.b.manager.peerHosted(r.sessionId) === undefined, "the agent stopped there");
    expect(p.a.host.get(r.sessionId)?.status).toBe("stopped");
  });

  test("a stop the link loses on its way is given up at the window's end and said so; nothing is kept, and a later TaskStop tries again", async () => {
    // Studio hasn't heard the link is down yet when the stop goes: its watch is held back, and its list of links still
    // says the link is up.
    const heldA = new HeldWatch();
    const staleLinks = (t: LinkTransport): LinkTransport => new Proxy(t, {
      get: (target, prop, recv) => {
        if (prop === "links") return () => (heldA.held ? target.links().map((l) => ({ ...l, up: true })) : target.links());
        const v = Reflect.get(target, prop, recv) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    const p = make({ heldWatchA: heldA, wrapA: staleLinks, windowMs: 400, b: { script } });
    const r = await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the agent at work");
    heldA.held = true;
    p.net.partition(STUDIO, LAPTOP);
    const err = await p.a.manager.stop(r.sessionId, { bot: "alpha" }).then(() => undefined, (e: unknown) => e);
    expect(isContractError(err, "computer_offline")).toBe(true);
    expect((err as Error).message).toBe(`Not delivered: Laptop is off, so the stop didn't reach it; ${r.sessionId} may still be running there`);
    expect(existsSync(pendingStopsFile(p.a.mossHome))).toBe(false);
    p.net.heal(STUDIO, LAPTOP);
    heldA.release();
    await Bun.sleep(500);
    // Nothing went by itself: the agent is still there.
    expect(p.b.manager.peerHosted(r.sessionId)).toBeDefined();
    // It reads as stopped here already, but this call is the one that stops it there.
    expect(await p.a.manager.stop(r.sessionId, { bot: "alpha" })).toEqual({ hadEnded: false });
    await waitFor(() => p.b.manager.peerHosted(r.sessionId) === undefined, "the agent stopped there");
    expect(await p.a.manager.stop(r.sessionId, { bot: "alpha" })).toEqual({ hadEnded: true });
  });

  test("an earlier MOSS's owed stops are dropped at the start, never sent", async () => {
    const p = make({ b: { script } });
    const r = await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the agent at work");
    p.peersA.close();
    await p.a.manager.close();
    mkdirSync(dirname(pendingStopsFile(p.a.mossHome)), { recursive: true });
    writeFileSync(pendingStopsFile(p.a.mossHome), JSON.stringify([{ id: r.sessionId, device: LAPTOP, computer: "Laptop" }]));
    restart(p, "a");
    expect(existsSync(pendingStopsFile(p.a.mossHome))).toBe(false);
    await Bun.sleep(500);
    expect(p.b.manager.peerHosted(r.sessionId)).toBeDefined();
  });

  test("an interrupt while the agent's environment is unreachable goes when it is back within the window: the turn there is interrupted", async () => {
    const p = make({ graceMsB: 60_000, windowMs: 10_000, b: { script } });
    const r = await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the agent at work");
    p.net.partition(STUDIO, LAPTOP);
    await p.a.host.interrupt(r.sessionId);
    proceed(p.b);
    await waitFor(() => blockedOn(p.b, "permission"), "the agent's call, held");
    p.net.heal(STUDIO, LAPTOP);
    // The turn there ends interrupted, and so does the session's turn here (an interrupted turn sends the bot no report).
    await waitFor(() => p.b.report("answer").length === 1, "the held call answered");
    await waitFor(() => !["prompting", "cancelling"].includes(p.a.host.get(r.sessionId)!.status), "the session's turn ended");
    expect(notifications(p).filter((x) => x.text === cutOffText("Laptop"))).toEqual([]);
    expect(p.b.report("answer")[0]).toMatchObject({ answer: { outcome: "cancelled" } });
    const log = p.a.host.history(r.sessionId) as { type: string; event?: { type: string; status?: string }; end?: { reason: string } }[];
    expect(log.filter((x) => x.type === "driver" && x.event?.type === "agent_tool_call_update").map((x) => x.event!.status)).not.toContain("completed");
    expect(log.some((x) => x.type === "turn_ended" && x.end?.reason === "interrupted")).toBe(true);
  });

  test("a stop the other environment refused while its lease view was behind goes once it is current, within the window, and another agent there takes its turn", async () => {
    const p = make({ windowMs: 10_000, b: { script } });
    const first = await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the first agent at work");
    const second = await delegate(p);
    await waitFor(() => p.b.report("blocked").filter((x) => x["on"] === "wait").length === 2, "the second agent at work");
    // Laptop's view of the lease is behind: the stop is refused there and tried again.
    p.fenceB.view = { scope: "acct_1", epoch: 2, holder: STUDIO };
    const stopping = p.a.manager.stop(first.sessionId, { bot: "alpha" });
    await Bun.sleep(1_500);
    expect(p.b.manager.peerHosted(first.sessionId)).toBeDefined();
    // The view is current again: the stop goes, then Studio's state, and the second agent goes on.
    p.fenceB.view = { scope: "acct_1", epoch: 3, holder: STUDIO };
    await stopping;
    await waitFor(() => p.b.manager.peerHosted(first.sessionId) === undefined, "the first agent stopped there");
    process.kill(Number(p.b.report("started")[1]!["pid"]), "SIGUSR2");
    const done = await waitFor(() => notifications(p).find((n) => (n as unknown as { agent: string }).agent === second.sessionId), "the second agent's turn");
    expect(done).toMatchObject({ stopReason: "end_turn" });
    expect(done.text).toContain("Done.");
  });
});

describe("a restarted bot's environment never takes an earlier daemon's turn", () => {
  test("the other environment answers a turn's state only for the run that sent it", async () => {
    const p = make({ b: { script: [[{ say: "First." }]] } });
    const r = await delegate(p);
    await waitFor(() => notification(p.a), "the first turn's end");
    const old = p.peersA.run;
    p.peersA.close();
    await p.a.manager.close();
    const fresh = restart(p, "a");
    expect(fresh.peers.run).not.toBe(old);
    const link = await p.net.endpoint(STUDIO).connect(LAPTOP);
    const ask = (run: string) => link.request("agent.turnState", { id: r.sessionId, turn: 1, run, fence: p.fenceA.token() });
    expect(await ask(fresh.peers.run)).toEqual({ state: "unknown" });
    expect(await ask(old)).toMatchObject({ state: "ended", end: { reason: "end_turn", text: "First." } });
  });
});

test("a reattach of an agent on this environment whose record can't be read for a moment leaves it alone and reattaches it on the next try", async () => {
  const w = new World({ script: [[{ say: "First." }]] });
  try {
    const r = await w.delegate();
    await waitFor(() => w.parentInputs("task-notification").length === 1, "the first turn's end");
    const view = w.host.get(r.sessionId)!;
    await w.manager.close();
    const host = new FakeSessionHost({ clock: w.clock, approvals: w.approvals });
    host.open({ id: "s_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    const opened = host.get.bind(host);
    host.get = (id: string) => opened(id) ?? (id === view.id ? { ...view, status: "idle" } : undefined);
    const stops: string[] = [];
    const stop = host.stop.bind(host);
    host.stop = async (id: string, reason?: string) => { stops.push(id); return stop(id, reason); };
    let failing = true;
    const manager = new AgentManager({
      home: w.mossHome, userHome: w.userHome, computer: "Studio", host, approvals: w.approvals, tree: w.tree, fence: w.fence, backends: () => [w.backend],
      tokens: new BridgeTokens(), bridge: { ...bridgeCommand(), socketPath: join(w.root, "unused.sock") }, watchdog: new StallWatchdog({ clock: w.clock }), clock: w.clock,
      readRecord: (path) => { if (failing) throw Object.assign(new Error("EIO: failed"), { code: "EIO" }); return readFileSync(path, "utf8"); },
    });
    try {
      expect(manager.reattach({ ...view, status: "idle" })).toBe(false);
      expect(stops).toEqual([]);
      failing = false;
      w.clock.advance(REATTACH_RETRY_MS);
      await waitFor(() => opened(view.id) !== undefined, "the session reattached on the next try");
      expect(opened(view.id)).toMatchObject({ computer: "Studio", kind: "agent", bot: "alpha" });
      expect(stops).toEqual([]);
    } finally {
      await manager.close();
    }
  } finally {
    await w.close();
  }
});

/** A transport whose dials take `ms` before they go on (a computer that is off answers no dial at once). */
function slowDial(t: LinkTransport, ms: number, onDial: () => void): LinkTransport {
  return new Proxy(t, {
    get: (target, prop, recv) => {
      if (prop === "connect") return async (peer: string, o?: { signal?: AbortSignal }) => { onDial(); await Bun.sleep(ms); return target.connect(peer, o); };
      const v = Reflect.get(target, prop, recv) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

/** A transport that refuses every dial: by default as one does for a device that isn't paired here any more (`revoked`);
 *  `unpaired` as the other computer says it doesn't know this device yet. Each dial is counted in `onDial`. */
function refusingDial(t: LinkTransport, how: "revoked" | "unpaired" = "revoked", onDial: () => void = () => {}): LinkTransport {
  return new Proxy(t, {
    get: (target, prop, recv) => {
      if (prop === "connect") return async (peer: string) => {
        onDial();
        throw how === "revoked"
          ? new ContractError("refused", `${peer} isn't a paired device`, { peer, revoked: true })
          : new ContractError("refused", `${peer} doesn't know this device yet`, { peer, unpaired: true });
      };
      const v = Reflect.get(target, prop, recv) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

test("a project member on a paired environment reports back, then a message fails immediately while it is off", async () => {
  const p = make({ windowMs: 500, a: { durableHost: true, script: [[{ say: "Delegating." }], [{ say: "Received." }]] },
    b: { script: [[{ say: "Catalog ready." }]] } });
  const { sessionId } = await p.a.manager.start({ caller: { kind: "user", device: "studio", clientMessageId: "initial" },
    backend: "fake", root: "home/Studio/project1", projectName: "Store", prompt: "Check the catalog" });
  await waitFor(() => p.a.host.get(sessionId)?.status === "idle", "lead ready");
  const bridge = p.a.manager.bridgeHandlers();
  const created = await bridge.call(sessionId, { callId: "create", tool: "ProjectCreate", input: {
    role: "API", brief: "Check catalog", folder: "home/Laptop/project1",
  } });
  if (created.isError) throw new Error((created.content[0] as { text: string }).text);
  const { member } = JSON.parse((created.content[0] as { text: string }).text);
  await waitFor(() => p.a.host.history(sessionId).some((r) => r.type === "input" && r.input.from === "task-notification" && r.input.text === "Catalog ready."), "the remote member's report");
  expect(p.a.host.get(member)).toMatchObject({ kind: "coding", computer: "Laptop", project: { id: sessionId } });
  p.net.partition(STUDIO, LAPTOP);
  await waitFor(() => p.peersA.isDown(LAPTOP), "the link going down");
  await Bun.sleep(600);
  const at = Date.now();
  const send = await bridge.call(sessionId, { callId: "send", tool: "ProjectMessage", input: { member, message: "Next check" } });
  expect(Date.now() - at).toBeLessThan(500);
  expect(send).toMatchObject({ isError: true, content: [{ text: "Not delivered: Laptop is off." }] });
  expect(p.a.host.history(member).filter((r) => r.type === "input")).toHaveLength(1);
  p.net.heal(STUDIO, LAPTOP);
});
