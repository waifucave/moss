// An agent placed on another computer whose engine was killed and is back before the opener's side noticed it gone: the
// real LinkTransport (the in-memory wire, with the killed engine's connections going silent without a close), the real
// agent peers on both sides, the scripted agent on the computer that runs it. The opener's side holds the link as up; the
// new engine's hello says it is another engine, the link reports down then up, and the opener asks after the turn it waits on:
// the new engine doesn't know it, so the turn ends cut off (`cutOffText`) without waiting for the link to drop by itself.
// Not covered: the real sidecar wire, and the engine's own process (the other computer's manager is a new one over the
// same home, as `remote-delivery.test.ts` restarts it).
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { FakeClock } from "../../contracts/fakes/clock";
import { FakeSessionHost } from "../../contracts/fakes/session-host";
import { killPair } from "../../links/tests/restart-support";
import { BridgeTokens } from "../bridge/tokens";
import { bridgeCommand } from "../bridge/main";
import { AgentManager } from "../manager";
import { AgentPeers, cutOffText } from "../remote";
import { StallWatchdog } from "../watchdog";
import { blockedOn, Switch, TestFence } from "./pair";
import { waitFor, World } from "./world";

setDefaultTimeout(60_000);

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});

describe("a turn on another environment whose engine was killed and started again before the link read down", () => {
  test("ends cut off, said once, without waiting for the link to drop by itself", async () => {
    // The links' own clock never moves: the 10 s silence limit is never reached, so only the new engine's hello can say it restarted.
    const linkClock = new FakeClock();
    const p = await killPair(linkClock);
    closers.push(() => p.close());
    const studio = new World({ computer: "Studio", otherComputers: { Laptop: "/nonexistent/laptop" } });
    const laptop = new World({ computer: "Laptop", otherComputers: { Studio: studio.userHome }, script: [[{ say: "Working." }, { wait: true }, { say: "Done." }]] });
    closers.push(() => studio.close(), () => laptop.close());
    const computer = (name: string) => (name === "Studio" ? { device: p.observer.id, online: true } : name === "Laptop" ? { device: p.other.id, online: true } : undefined);
    const mayCall = (d: string) => d === p.observer.id || d === p.other.id;
    const peersA = new AgentPeers(studio.manager, { transport: p.observer.transport, computer, mayCall, fence: new TestFence(), pause: new Switch(), clock: studio.clock, home: studio.mossHome });
    const peersB = new AgentPeers(laptop.manager, { transport: p.other.transport, computer, mayCall, fence: new TestFence(), clock: laptop.clock, home: laptop.mossHome });
    closers.push(() => peersA.close(), () => laptop.manager.close(), () => peersB.close());

    await p.observer.transport.connect(p.other.id);
    await studio.delegate("Fix the tests.", { root: "home/Laptop/project1", computer: "Laptop" });
    await waitFor(() => blockedOn(laptop, "wait"), "the agent at work");
    p.views.length = 0;

    // The Laptop's engine dies without a word (its agents' processes with it), and a new one starts and dials Studio.
    const at = linkClock.monotonic();
    p.other.kill();
    peersB.close();
    await laptop.manager.close();
    const host = new FakeSessionHost({ clock: laptop.clock, approvals: laptop.approvals });
    const manager = new AgentManager({
      home: laptop.mossHome, computer: "Laptop", host, approvals: laptop.approvals, tree: laptop.tree, fence: laptop.fence, backends: () => [],
      tokens: new BridgeTokens(), bridge: { ...bridgeCommand(), socketPath: join(laptop.root, "unused.sock") }, watchdog: new StallWatchdog({ clock: laptop.clock }), clock: laptop.clock,
    });
    const transport = p.other.restart();
    const peers = new AgentPeers(manager, { transport, computer, mayCall, fence: new TestFence(), clock: laptop.clock, home: laptop.mossHome });
    closers.push(() => peers.close(), () => manager.close());
    await transport.connect(p.observer.id);

    const ended = () => studio.parentInputs("task-notification")[0]?.input as { stopReason: string; text: string } | undefined;
    const n = await waitFor(ended, "the turn's end", 8_000);
    expect(n).toMatchObject({ stopReason: "cancelled", text: cutOffText("Laptop") });
    expect(n.text).toBe("cut off: Laptop restarted while it ran");
    expect(p.views.map((v) => v.up)).toEqual([false, true]);
    // No silence limit was waited out: the links' clock is where it was.
    expect(linkClock.monotonic()).toBe(at);
    // Said once.
    await Bun.sleep(300);
    expect(studio.parentInputs("task-notification")).toHaveLength(1);
  });
});
