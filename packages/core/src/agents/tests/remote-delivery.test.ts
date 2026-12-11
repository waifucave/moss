// Agents on other computers never lose a delivery (remote.ts): a turn whose computer restarted, or whose end was lost
// with the link, ends once the link is back (taken from there, or cut off, said once); a turn notice of an earlier
// daemon on the bot's computer is never taken for a new one; a stop or an interrupt the other computer couldn't be told
// is owed until it is back, and the bot is never told "Stopped" before it is. Two computers on the fake link, which
// really drops and restores the link, and a restart of one side.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isContractError } from "../../contracts/common";
import { FakeSessionDriver, FakeSessionHost } from "../../contracts/fakes/session-host";
import { AgentManager, REATTACH_RETRY_MS } from "../manager";
import { BridgeTokens } from "../bridge/tokens";
import { bridgeCommand } from "../bridge/main";
import { StallWatchdog } from "../watchdog";
import { AgentPeers, cutOffText, pendingStopsFile, readPendingStops } from "../remote";
import type { FakeAcpStep } from "../testing/fake-acp-agent";
import { waitFor, World } from "./world";
import { blockedOn, closePair, delegate, LAPTOP, make, notification, proceed, STUDIO, type Pair } from "./pair";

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

describe("a turn on another computer always ends", () => {
  test("the other computer restarted mid-turn: once the link is back the turn ends cut off, said once, never again at a later link-up", async () => {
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

  test("a turn's end lost on the link after it left the other computer is taken from there once the link is back", async () => {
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

  test("a turn notice from an earlier daemon on the bot's computer (another run) is dropped; this daemon's is taken", async () => {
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
});

describe("a stop or an interrupt the other computer couldn't be told is owed until it is back", () => {
  const script: FakeAcpStep[][] = [[{ say: "Working." }, { wait: true }, { tool: { kind: "execute", title: "npm test", rawInput: { command: "npm test" } } }, { say: "Done." }]];

  test("TaskStop while the agent's computer is unreachable: the bot is told it is stopping, the agent there stays held, and the stop goes when the link is back", async () => {
    const p = make({ b: { script } });
    const r = await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the agent at work");
    p.net.partition(STUDIO, LAPTOP);
    const err = await p.a.manager.stop(r.sessionId, { bot: "alpha" }).then(() => undefined, (e: unknown) => e);
    expect(isContractError(err, "computer_offline")).toBe(true);
    expect((err as Error).message).toBe("stopping; Laptop is unreachable, the stop goes when it is back");
    expect(p.a.host.get(r.sessionId)?.status).toBe("stopped");
    expect(readPendingStops(p.a.mossHome)).toEqual([{ id: r.sessionId, device: LAPTOP, computer: "Laptop" }]);
    // The agent's next call there is held meanwhile.
    proceed(p.b);
    await waitFor(() => blockedOn(p.b, "permission"), "the agent's call");
    // Asked again, the bot is told the same, truly.
    expect(((await p.a.manager.stop(r.sessionId, { bot: "alpha" }).catch((e: unknown) => e)) as Error).message).toContain("stopping; Laptop is unreachable");
    p.net.heal(STUDIO, LAPTOP);
    await waitFor(() => p.b.manager.peerHosted(r.sessionId) === undefined, "the agent stopped there");
    await waitFor(() => readPendingStops(p.a.mossHome).length === 0, "the stop no longer owed");
    // Its held call never ran, and nothing of it reached the session after the stop.
    expect(p.b.report("answer").map((a) => (a["answer"] as { outcome: string }).outcome).filter((o) => o !== "cancelled")).toEqual([]);
    expect(JSON.stringify(p.a.host.history(r.sessionId))).not.toContain("npm test");
    await p.a.manager.stop(r.sessionId, { bot: "alpha" });
  });

  test("TaskStop while the computer is reachable says Stopped as before: nothing owed", async () => {
    const p = make({ b: { script } });
    const r = await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the agent at work");
    await p.a.manager.stop(r.sessionId, { bot: "alpha" });
    await waitFor(() => p.b.manager.peerHosted(r.sessionId) === undefined, "the agent stopped there");
    expect(readPendingStops(p.a.mossHome)).toEqual([]);
  });

  test("an owed stop outlives a restart of the bot's computer: the new daemon sends it when the link is back", async () => {
    const p = make({ b: { script } });
    const r = await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the agent at work");
    p.net.partition(STUDIO, LAPTOP);
    await p.a.manager.stop(r.sessionId, { bot: "alpha" }).catch(() => {});
    expect(existsSync(pendingStopsFile(p.a.mossHome))).toBe(true);
    p.peersA.close();
    await p.a.manager.close();
    restart(p, "a");
    p.net.heal(STUDIO, LAPTOP);
    await waitFor(() => p.b.manager.peerHosted(r.sessionId) === undefined, "the agent stopped there");
    await waitFor(() => readPendingStops(p.a.mossHome).length === 0, "the stop no longer owed");
  });

  test("an interrupt while the agent's computer is unreachable is owed: once back, the turn there is interrupted before anything goes on", async () => {
    const p = make({ graceMsB: 60_000, b: { script } });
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
    // Its own end, from there: never taken for a restart.
    expect(notifications(p).filter((x) => x.text === cutOffText("Laptop"))).toEqual([]);
    expect(p.b.report("answer")[0]).toMatchObject({ answer: { outcome: "cancelled" } });
    // The call shows in the turn's log as it was: started, then failed, never completed; the turn ended interrupted.
    const log = p.a.host.history(r.sessionId) as { type: string; event?: { type: string; status?: string }; end?: { reason: string } }[];
    expect(log.filter((x) => x.type === "driver" && x.event?.type === "agent_tool_call_update").map((x) => x.event!.status)).not.toContain("completed");
    expect(log.some((x) => x.type === "turn_ended" && x.end?.reason === "interrupted")).toBe(true);
  });
});

describe("what is owed is sent again while the link is up", () => {
  const script: FakeAcpStep[][] = [[{ say: "Working." }, { wait: true }, { tool: { kind: "execute", title: "npm test", rawInput: { command: "npm test" } } }, { say: "Done." }]];

  test("a stop the other computer refused while its lease view was behind is sent again once it is current: no further drop, and another agent there takes its turn", async () => {
    const p = make({ b: { script } });
    const first = await delegate(p);
    await waitFor(() => blockedOn(p.b, "wait"), "the first agent at work");
    const second = await delegate(p);
    await waitFor(() => p.b.report("blocked").filter((x) => x["on"] === "wait").length === 2, "the second agent at work");
    p.net.partition(STUDIO, LAPTOP);
    expect(((await p.a.manager.stop(first.sessionId, { bot: "alpha" }).catch((e: unknown) => e)) as Error).message).toContain("is unreachable");
    // Laptop wakes with its view of the lease behind: the link is back, and the stop sent then is refused there.
    p.fenceB.view = { scope: "acct_1", epoch: 2, holder: STUDIO };
    p.net.heal(STUDIO, LAPTOP);
    const said = await waitFor(async () => {
      const m = ((await p.a.manager.stop(first.sessionId, { bot: "alpha" }).catch((e: unknown) => e)) as Error | undefined)?.message;
      return m !== undefined && m.includes("hasn't confirmed yet") ? m : undefined;
    }, "the stop refused there, the link up");
    expect(said).toBe("stopping; Laptop hasn't confirmed yet, the stop is sent again until it does");
    expect(p.b.manager.peerHosted(first.sessionId)).toBeDefined();
    // The second agent's call is held meanwhile.
    process.kill(Number(p.b.report("started")[1]!["pid"]), "SIGUSR2");
    await waitFor(() => blockedOn(p.b, "permission"), "the second agent's call");
    // The view is current again, with no drop: the stop goes, then Studio's state, and the second agent goes on.
    p.fenceB.view = { scope: "acct_1", epoch: 3, holder: STUDIO };
    await waitFor(() => p.b.manager.peerHosted(first.sessionId) === undefined, "the first agent stopped there");
    const done = await waitFor(() => notifications(p).find((n) => (n as unknown as { agent: string }).agent === second.sessionId), "the second agent's turn");
    expect(done).toMatchObject({ stopReason: "end_turn" });
    expect(done.text).toContain("Done.");
    expect(readPendingStops(p.a.mossHome)).toEqual([]);
  });
});

describe("a restarted bot's computer never takes an earlier daemon's turn", () => {
  test("the other computer answers a turn's state only for the run that sent it", async () => {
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

test("a reattach of an agent on this computer whose record can't be read for a moment leaves it alone and reattaches it on the next try", async () => {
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
