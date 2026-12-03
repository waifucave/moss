// The engine's live mount points as the agent runtime's walk stops (lane XC; agent runtime 0.0.98's
// `HostCodeProtection.walkStops`): each Worker's host protection names them; none means the field isn't sent (an older
// runtime never sees it); a change of the points pushes a new revision to every live Worker. A stub Worker records what
// it is given; no runtime starts.
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EmbeddedWorkerProcess, SpawnEmbeddedWorkerOptions } from "@waifucave/clover-agent-runtime/embedded-host";
import { LiveMounts } from "../../src/fence/live-mounts";
import { createEmbeddedSessionHost } from "../../src/runtime-sdk/embedded";
import type { EmbeddedHostPathProtection, EmbeddedProtectionCapability } from "../../src/runtime-sdk/embedded-path-protection";

const capability: EmbeddedProtectionCapability = { contractVersion: 1, capability: "host-code-path-protection-v1", coverage: {
  fileTools: ["Read", "Write", "Edit", "NotebookEdit", "Glob", "Grep"], ordinarySandboxPathChecks: true, approvedEscapesKeepMainBehavior: true, contextReadChecksVersion: 1,
  sourceReaderFamilies: ["instructions-imports-memory", "rules", "output-styles", "settings-mcp", "skills", "agent-definitions", "plugin-components-manifests-installed", "commands", "workflow-source"],
} };

const dirs: string[] = [];
const hosts: { shutdown(): Promise<void> }[] = [];
afterEach(async () => { for (const h of hosts.splice(0)) await h.shutdown(); });
afterAll(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function stubWorker(updates: EmbeddedHostPathProtection[]): EmbeddedWorkerProcess {
  let close!: (exit: { code: number; signal: null }) => void;
  const exited = new Promise<{ code: number; signal: null }>((resolve) => { close = resolve; });
  return { stdin: { write() {}, end() {} }, stdout: (async function* () {})(), exited, pid: null, state: "running",
    updateHostCodeProtection: async (p: EmbeddedHostPathProtection) => { updates.push(p); return p.revision; },
    kill() { close({ code: 0, signal: null }); }, terminate() { close({ code: 0, signal: null }); } } as unknown as EmbeddedWorkerProcess;
}

test("the live mount points go to each Worker as walk stops, only when there is one; a change reaches the live Workers", async () => {
  const moss = realpathSync(mkdtempSync(join(tmpdir(), "walk-stops-")));
  dirs.push(moss);
  mkdirSync(join(moss, "scratch"), { recursive: true });
  const live = new LiveMounts();
  const prepared: Array<SpawnEmbeddedWorkerOptions & { hostCodeProtection?: EmbeddedHostPathProtection }> = [];
  const updates: EmbeddedHostPathProtection[] = [];
  const host = createEmbeddedSessionHost({ home: moss, hostPathProtectionCapability: capability, acceptedContextCoverageVersion: 1,
    walkStops: () => live.points(), spawnWorker: (o) => { prepared.push(o); return stubWorker(updates); } });
  hosts.push(host);
  const spawn = (id: string) => host.spawn({ command: "moss-embedded", args: ["--run", "--config-json", JSON.stringify({ sessionId: id })], cwd: moss, env: {} });
  spawn("b_one");
  expect(prepared[0]!.hostCodeProtection!.walkStops).toBeUndefined();
  const point = join(moss, "scratch", "luna", "home", "Studio");
  live.add({ point, computer: "Studio", session: "b_one" });
  spawn("b_two");
  expect(prepared[1]!.hostCodeProtection!.walkStops).toEqual([point]);
  // Pushed to the live Workers: a new revision naming the stop.
  await host.refreshProtectedPaths?.();
  const pushed = updates.filter((u) => (u.walkStops ?? []).includes(point));
  expect(pushed.length).toBeGreaterThan(0);
  const before = pushed[0]!.revision;
  live.remove(point);
  await host.refreshProtectedPaths?.();
  const last = updates[updates.length - 1]!;
  expect(last.walkStops).toBeUndefined();
  expect(last.revision).toBeGreaterThan(before);
});

test("LiveMounts tells its watchers of every add and remove; a watcher that throws never fails one", () => {
  const live = new LiveMounts();
  const seen: number[] = [];
  const off = live.watch(() => seen.push(live.revision));
  live.watch(() => { throw new Error("a watcher fails"); });
  live.add({ point: "/s/home/Studio", computer: "Studio", session: "b" });
  live.remove("/s/home/Studio");
  live.remove("/s/home/Studio"); // nothing to remove: no change
  off();
  live.add({ point: "/s/home/Laptop", computer: "Laptop", session: "b" });
  expect(seen).toEqual([1, 2]);
});

test("a Worker that doesn't take a policy update is asked again with the policy as it is then; one that never does is ended, the others are updated", async () => {
  const moss = realpathSync(mkdtempSync(join(tmpdir(), "walk-stops-retry-")));
  dirs.push(moss);
  const live = new LiveMounts();
  const logs: string[] = [];
  const calls: Record<string, EmbeddedHostPathProtection[]> = { flaky: [], dead: [], fine: [] };
  const killed: string[] = [];
  const workers: Record<string, EmbeddedWorkerProcess> = {};
  const failing: Record<string, number> = { flaky: 2, dead: 99, fine: 0 };
  const host = createEmbeddedSessionHost({ home: moss, hostPathProtectionCapability: capability, acceptedContextCoverageVersion: 1, log: (l) => logs.push(l), walkStops: () => live.points(), protectedPathRetryMs: [1, 1, 1],
    spawnWorker: (o) => {
      const id = (JSON.parse(o.spawn.args[o.spawn.args.indexOf("--config-json") + 1] ?? "{}") as { sessionId: string }).sessionId;
      const w = stubWorker([]);
      (w as unknown as { updateHostCodeProtection: unknown }).updateHostCodeProtection = async (p: EmbeddedHostPathProtection) => {
        calls[id]!.push(p);
        if ((failing[id] ?? 0) > 0) { failing[id]!--; throw new Error("the Worker didn't acknowledge"); }
        return p.revision;
      };
      const kill = w.kill.bind(w);
      w.kill = () => { killed.push(id); kill(); };
      workers[id] = w;
      return w;
    } });
  hosts.push(host);
  for (const id of ["flaky", "dead", "fine"]) host.spawn({ command: "moss-embedded", args: ["--run", "--config-json", JSON.stringify({ sessionId: id })], cwd: moss, env: {} });
  const point = join(moss, "scratch", "luna", "home", "Studio");
  live.add({ point, computer: "Studio", session: "b" });
  // The refresh still says it failed (a Worker was ended), after every Worker was dealt with.
  await expect(host.refreshProtectedPaths?.()).rejects.toThrow("didn't acknowledge");
  console.log(`walk-stops retry: flaky tried ${calls.flaky!.length}, dead tried ${calls.dead!.length}, fine tried ${calls.fine!.length}; killed ${JSON.stringify(killed)}; log ${JSON.stringify(logs.filter((l) => l.includes("path policy")))}`);
  expect(calls.flaky!.length).toBe(3);
  expect(calls.flaky!.at(-1)!.walkStops).toEqual([point]);
  expect(calls.dead!.length).toBe(4); // the first try and three more
  expect(calls.fine!.length).toBe(1);
  expect(killed).toEqual(["dead"]);
  expect(logs.filter((l) => l.includes("didn't take its path policy")).length).toBe(1);
  // The retry sends the policy as it is then: a stop removed between the tries is not sent again.
  failing.flaky = 1;
  const sentThen: string[][] = [];
  (workers.flaky as unknown as { updateHostCodeProtection: (p: EmbeddedHostPathProtection) => Promise<number> }).updateHostCodeProtection = async (p) => {
    sentThen.push([...(p.walkStops ?? [])]);
    if (sentThen.length === 1) { live.remove(point); throw new Error("late"); }
    return p.revision;
  };
  live.add({ point: join(moss, "scratch", "luna", "home", "Laptop"), computer: "Laptop", session: "b" });
  await host.refreshProtectedPaths?.();
  expect(sentThen.length).toBe(2);
  expect(sentThen[1]).toEqual([join(moss, "scratch", "luna", "home", "Laptop")]);
});
