// THE KEY OF THE RUNTIME'S SERVED-ROOT RULE (agent runtime 0.0.103): a write root that is, or lies under, a walk stop the host
// named gets nothing created, held or masked in it. On Linux the mount exists only inside the command's own namespace, so the
// runtime can't see it: the stop is the only signal. These rows join the real pieces the daemon joins (the mount manager on a real
// folder, `LiveMounts`, the per-command answer, the embedded host's policy, the push the daemon wires) and show, for a command with
// a WRITE grant: the point the answer re-opens (`allowWrite`) is a walk stop in the policy the Worker holds BEFORE the answer is
// handed back, in the very spelling the answer uses (the canonical path, also when the daemon's own path to the scratch folder goes
// through a link); a stop the runtime would refuse is never named (the runtime refuses the whole policy, and a session's start,
// over one), and a bot filling the scratch folder can neither push the live points out nor past the runtime's bounds.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EmbeddedWorkerProcess } from "@waifucave/clover-agent-runtime/embedded-host";
import { LiveMounts } from "../../src/fence/live-mounts";
import { commandSandboxFor, MOUNT_WRITES_RUNTIME_MIN, type CommandSandboxDeps } from "../../src/mount/command-sandbox";
import { formALink } from "../../src/mount/form-a";
import { MountManager } from "../../src/mount/manager";
import { mountHomePatterns } from "../../src/fence/mount-homes";
import { setEntryRecords } from "../../src/mount/entry-records";
import { engineWalkStops, walkStopPushes } from "../../src/mount/scratch-homes";
import { createEmbeddedSessionHost } from "../../src/runtime-sdk/embedded";
import { validWalkStop, WALK_STOPS_MAX, type EmbeddedHostPathProtection, type EmbeddedProtectionCapability } from "../../src/runtime-sdk/embedded-path-protection";

const capability: EmbeddedProtectionCapability = { contractVersion: 1, capability: "host-code-path-protection-v1", coverage: {
  fileTools: ["Read", "Write", "Edit", "NotebookEdit", "Glob", "Grep"], ordinarySandboxPathChecks: true, approvedEscapesKeepMainBehavior: true, contextReadChecksVersion: 1,
  sourceReaderFamilies: ["instructions-imports-memory", "rules", "output-styles", "settings-mcp", "skills", "agent-definitions", "plugin-components-manifests-installed", "commands", "workflow-source"],
} };

const POSIX = process.platform !== "win32";
const temps: string[] = [];
const hosts: { shutdown(): Promise<void> }[] = [];
afterEach(async () => { for (const h of hosts.splice(0)) await h.shutdown(); });
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** `<root>/real/.moss/scratch/xbot` (made) and the same folder as a daemon whose MOSS home is reached through a link spells it. */
function world(link: boolean) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "write-grant-stop-")));
  temps.push(root);
  const moss = join(root, "real", ".moss");
  const scratch = join(moss, "scratch", "xbot");
  mkdirSync(scratch, { recursive: true });
  if (link) symlinkSync(join(root, "real"), join(root, "link"));
  return { moss, scratch, mossLiteral: link ? join(root, "link", ".moss") : moss, scratchLiteral: link ? join(root, "link", ".moss", "scratch", "xbot") : scratch };
}

/** A Worker that says, in order, what the host told it (`push`) beside what the test saw (`answer`). */
function stubWorker(events: { kind: "push" | "answer"; stops: readonly string[] }[]): EmbeddedWorkerProcess {
  let close!: (exit: { code: number; signal: null }) => void;
  const exited = new Promise<{ code: number; signal: null }>((resolve) => { close = resolve; });
  return { stdin: { write() {}, end() {} }, stdout: (async function* () {})(), exited, pid: null, state: "running",
    updateHostCodeProtection: async (p: EmbeddedHostPathProtection) => { events.push({ kind: "push", stops: p.walkStops ?? [] }); return p.revision; },
    kill() { close({ code: 0, signal: null }); }, terminate() { close({ code: 0, signal: null }); } } as unknown as EmbeddedWorkerProcess;
}

/** The daemon's own wiring: the stops are the live points and the other scratch folders' `home/`; a live mount's change pushes at once. */
function wire(w: ReturnType<typeof world>, computers: string[]) {
  const live = new LiveMounts();
  const events: { kind: "push" | "answer"; stops: readonly string[] }[] = [];
  const spawned: { hostCodeProtection?: EmbeddedHostPathProtection }[] = [];
  const logs: string[] = [];
  const host = createEmbeddedSessionHost({ home: w.moss, hostPathProtectionCapability: capability, acceptedContextCoverageVersion: 1, log: (l) => logs.push(l),
    walkStops: engineWalkStops(live, w.moss), spawnWorker: (o) => { spawned.push(o as never); return stubWorker(events); } });
  hosts.push(host);
  const pushes = walkStopPushes(() => host.refreshProtectedPaths?.(), () => {});
  live.watch(pushes.live);
  host.spawn({ command: "moss-embedded", args: ["--run", "--config-json", JSON.stringify({ sessionId: "b_xbot", sandbox: { filesystem: { allowWrite: [w.scratch] } } })], cwd: w.scratch, env: {} });
  const manager = new MountManager({ os: "linux", live, support: () => ({ scope: "command" }), others: () => computers.map((name) => ({ name, online: true })), profileGuard: () => true, uid: process.getuid!() });
  const deps: CommandSandboxDeps = {
    os: "linux", mounts: manager, runtime: MOUNT_WRITES_RUNTIME_MIN,
    linux: { mossMount: "/usr/lib/moss/moss-mount", bwrap: "/usr/bin/bwrap" },
    requests: () => async () => ({}), writable: () => true, fds: { socketpair: () => [10, 11], pipeHolding: () => 12, close: () => {} },
    link: (o) => formALink({ ...o, startMs: 60_000, connect: async () => ({ write: (b: Uint8Array) => b.length, flush() {}, end() {} }) }),
    writes: { take: () => computers.map((computer) => ({ computer })) },
  };
  const base = () => ({ enabled: true, filesystem: { allowWrite: [w.scratch], denyRead: [], denyWrite: [...mountHomePatterns(w.moss, "linux"), join(w.scratch, "home")] } });
  const sandbox = commandSandboxFor(deps, { id: "b_xbot", scratch: w.scratchLiteral }, base);
  return { live, events, spawned, logs, host, manager, sandbox };
}
const call = { command: "touch home/Beta/x", cwd: "/", background: false, attempt: 0, toolUseId: "toolu_1" };

describe.skipIf(!POSIX)("a command with a write grant: its point is a walk stop the Worker holds before the answer is back", () => {
  for (const link of [false, true]) {
    test(`${link ? "the daemon's path to the scratch folder goes through a link" : "a plain path"}: the point in allowWrite is the stop, spelt as the answer spells it, pushed before the answer; a later command keeps it`, async () => {
      const w = world(link);
      const x = wire(w, ["Beta"]);
      const point = join(w.scratch, "home", "Beta");
      const answer = await x.sandbox.sandboxFor(call);
      x.events.push({ kind: "answer", stops: [] });
      const allowed = (answer.filesystem as { allowWrite: string[] }).allowWrite;
      expect(allowed).toContain(point);
      // The push naming the point came BEFORE the answer was handed back (the host posts the update to the Worker first; the Worker applies messages in order).
      const firstWithPoint = x.events.findIndex((e) => e.kind === "push" && e.stops.includes(point));
      const answered = x.events.findIndex((e) => e.kind === "answer");
      console.log(`write-grant-stop [${link ? "linked" : "plain"}]: allowWrite point=${allowed.includes(point)} first push naming it at event ${firstWithPoint} before the answer at event ${answered} (stops then: ${JSON.stringify((x.events[firstWithPoint]?.stops ?? []).map((s) => s.replace(w.moss, "<moss>")))})`);
      expect(firstWithPoint).toBeGreaterThanOrEqual(0);
      expect(firstWithPoint).toBeLessThan(answered);
      // Every spelling the runtime could compare: the allowWrite entry is, byte for byte, a stop, and the disk resolves it to itself.
      expect(x.live.points()).toContain(point);
      expect(realpathSync.native(point)).toBe(point);
      // The runtime treats a stop that is a link as no served root: the engine makes the point itself, a plain folder (never a link; manager `#point` refuses one).
      expect([lstatSync(point).isDirectory(), lstatSync(point).isSymbolicLink()]).toEqual([true, false]);
      expect(validWalkStop(point)).toBe(true);
      // The next command (a read-only one too) has it still: the stop stays while the live folder does.
      x.events.length = 0;
      const again = await x.sandbox.sandboxFor({ ...call, toolUseId: "toolu_2" });
      expect((again.filesystem as { allowWrite: string[] }).allowWrite).toContain(point);
      await x.host.refreshProtectedPaths?.();
      expect(x.events.at(-1)!.stops).toContain(point);
      x.sandbox.end("test over");
    });
  }

  test("a new Worker starting while the folder is live holds the stop from its start; one whose mount never came loses it", async () => {
    const w = world(false);
    const x = wire(w, ["Beta"]);
    const point = join(w.scratch, "home", "Beta");
    await x.sandbox.sandboxFor(call);
    x.host.spawn({ command: "moss-embedded", args: ["--run", "--config-json", JSON.stringify({ sessionId: "b_other", sandbox: { filesystem: { allowWrite: [join(w.moss, "scratch", "ybot")] } } })], cwd: w.moss, env: {} });
    expect(x.spawned.at(-1)!.hostCodeProtection!.walkStops).toContain(point);
    // The launcher never came: the place is unavailable and the stop goes with it (a stop named over an ordinary folder would leave a write root there unheld).
    x.manager.commandFailed("b_xbot", "Beta", "the mount launcher could not start");
    await x.host.refreshProtectedPaths?.();
    expect(x.events.at(-1)!.stops).not.toContain(point);
    x.sandbox.end("test over");
  });
});

describe.skipIf(!POSIX)("a stop the runtime would refuse is never named, and the live points are never crowded out", () => {
  test("the runtime's spelling rule", () => {
    expect(validWalkStop("/a/b/home/Studio")).toBe(true);
    for (const bad of ["/", "a/b", "/a/b/", "/a/../b", "/a/./b", "/a//b", "/a/b[1]", "/a/b*", "/a/b?", "/a/{b}", "/a/b\nc", `/${"x".repeat(8200)}`]) expect(validWalkStop(bad)).toBe(false);
  });

  test("a computer whose name is a pattern to the sandbox gets no mount (and no stop), and says why; the others are untouched", async () => {
    const w = world(false);
    const x = wire(w, ["Beta", "Mac [2]", "Lab*"]);
    const answer = await x.sandbox.sandboxFor(call);
    const mounted = (answer.launcher?.outer ?? []).map((s) => s.argv[s.argv.indexOf("--mount") + 1]);
    expect(mounted).toEqual([join(w.scratch, "home", "Beta")]);
    expect(x.live.points()).toEqual([join(w.scratch, "home", "Beta")]);
    const said = x.manager.notes("b_xbot").join("\n");
    expect(said).toContain("Mac [2]");
    expect(said).toContain("Lab*");
    expect(said).toContain("reads as a pattern");
    x.sandbox.end("test over");
  });

  test("a scratch folder a bot made with a pattern in its name, or thousands of them: every policy the Worker is given stays one the runtime takes, the live point stays in it", async () => {
    const w = world(false);
    const x = wire(w, ["Beta"]);
    const point = join(w.scratch, "home", "Beta");
    // What an open-access bot can do from its shell under scratch/_: entries with such names, a great many of them.
    mkdirSync(join(w.moss, "scratch", "_", "a[b"), { recursive: true });
    mkdirSync(join(w.moss, "scratch", "_", "c*d"), { recursive: true });
    for (let i = 0; i < WALK_STOPS_MAX + 500; i++) mkdirSync(join(w.moss, "scratch", "_", `junk${String(i).padStart(5, "0")}`), { recursive: true });
    await x.sandbox.sandboxFor(call);
    await x.host.refreshProtectedPaths?.();
    const last = x.events.at(-1)!.stops;
    console.log(`write-grant-stop: with ${WALK_STOPS_MAX + 502} entries under scratch/_ the policy names ${last.length} stops, the point among them ${last.includes(point)}, every one takes the runtime's spelling ${last.every(validWalkStop)}; the log says: ${x.logs.filter((l) => l.startsWith("walk stops")).length} line(s)`);
    expect(last.length).toBeLessThanOrEqual(WALK_STOPS_MAX);
    expect(last).toContain(point);
    expect(last.every(validWalkStop)).toBe(true);
    for (const s of x.spawned.map((p) => p.hostCodeProtection?.walkStops ?? [])) expect(s.length).toBeLessThanOrEqual(WALK_STOPS_MAX);
    expect(x.logs.filter((l) => l.startsWith("walk stops")).length).toBe(1);
    x.sandbox.end("test over");
  });

  test("past the bound, what drops is what the listing shows, never a live point or a recorded entry's home/", async () => {
    const w = world(false);
    const x = wire(w, ["Beta"]);
    const point = join(w.scratch, "home", "Beta");
    // The engine's records name two entries; a bot made thousands of others whose names sort BEFORE them.
    const recorded = [join(w.moss, "scratch", "zz-recorded", "home"), join(w.moss, "scratch", "_", "zz-session", "home")];
    for (const h of recorded) mkdirSync(h, { recursive: true });
    setEntryRecords({ bots: () => ["zz-recorded"], sessions: () => ["zz-session"] }, { draw: true });
    try {
      for (let i = 0; i < WALK_STOPS_MAX + 500; i++) mkdirSync(join(w.moss, "scratch", "_", `aa${String(i).padStart(5, "0")}`), { recursive: true });
      await x.sandbox.sandboxFor(call);
      await x.host.refreshProtectedPaths?.();
      const last = x.events.at(-1)!.stops;
      console.log(`write-grant-stop: past the bound the policy names ${last.length} stops: the point ${last.includes(point)}, the recorded homes ${recorded.map((h) => last.includes(h)).join("/")}`);
      expect(last.length).toBeLessThanOrEqual(WALK_STOPS_MAX);
      expect(last).toContain(point);
      for (const h of recorded) expect(last).toContain(h);
    } finally { setEntryRecords(undefined); }
    x.sandbox.end("test over");
  });
});
