// Agents on other computers never lose a delivery (remote.ts): a turn whose computer restarted, or whose end was lost
// with the link, ends once the link is back (taken from there, or cut off, said once); a turn notice of an earlier
// daemon on the bot's computer is never taken for a new one; a stop or an interrupt the other computer couldn't be told
// is owed until it is back, and the bot is never told "Stopped" before it is. Two computers on the fake link, which
// really drops and restores the link, and a restart of one side.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { isContractError } from "../../contracts/common";
import { FakeSessionDriver, FakeSessionHost } from "../../contracts/fakes/session-host";
import { AgentManager } from "../manager";
import { BridgeTokens } from "../bridge/tokens";
import { bridgeCommand } from "../bridge/main";
import { StallWatchdog } from "../watchdog";
import { AgentPeers, cutOffText, pendingStopsFile, readPendingStops } from "../remote";
import type { FakeAcpStep } from "../testing/fake-acp-agent";
import { waitFor } from "./world";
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
