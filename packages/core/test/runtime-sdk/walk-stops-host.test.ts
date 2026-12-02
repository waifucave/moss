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
import { otherScratchHomes, watchScratchFolders } from "../../src/mount/scratch-homes";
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

test("condition 26: every OTHER scratch folder's home/ is a walk stop for a session (its own, under its write roots, left out); one made later is in the next push, and the scratch folder's watcher says when", async () => {
  const moss = realpathSync(mkdtempSync(join(tmpdir(), "walk-stops-scratch-")));
  dirs.push(moss);
  for (const d of ["scratch/luna", "scratch/sol", "scratch/_/c1"]) mkdirSync(join(moss, d), { recursive: true });
  const prepared: Array<SpawnEmbeddedWorkerOptions & { hostCodeProtection?: EmbeddedHostPathProtection }> = [];
  const updates: EmbeddedHostPathProtection[] = [];
  const host = createEmbeddedSessionHost({ home: moss, hostPathProtectionCapability: capability, acceptedContextCoverageVersion: 1,
    walkStops: (roots) => otherScratchHomes(moss, roots), spawnWorker: (o) => { prepared.push(o); return stubWorker(updates); } });
  hosts.push(host);
  const own = join(moss, "scratch", "luna");
  host.spawn({ command: "moss-embedded", args: ["--run", "--config-json", JSON.stringify({ sessionId: "b_luna", sandbox: { filesystem: { allowWrite: [own] } } })], cwd: own, env: {} });
  expect(prepared[0]!.hostCodeProtection!.walkStops).toEqual([join(moss, "scratch", "_", "c1", "home"), join(moss, "scratch", "sol", "home")]);
  // A bot made later: the scratch folder's watcher fires, and the next push names its home/.
  let fired = 0;
  const stop = watchScratchFolders(moss, () => { fired++; });
  try {
    mkdirSync(join(moss, "scratch", "nova"));
    for (let i = 0; i < 100 && fired === 0; i++) await Bun.sleep(20);
    expect(fired).toBeGreaterThan(0);
  } finally { stop(); }
  await host.refreshProtectedPaths?.();
  expect(updates[updates.length - 1]!.walkStops).toContain(join(moss, "scratch", "nova", "home"));
  expect(updates[updates.length - 1]!.walkStops).not.toContain(join(own, "home"));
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
