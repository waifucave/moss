// The computer node's Bash on lane C's fenced process (the wiring ruling, item 3): every call goes through the
// spawner as its caller, with an environment built whole here; a spawner that can't start a fenced process refuses,
// and nothing ever runs unsandboxed. On the macOS job the real fenced process (Seatbelt) runs it.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { observeNamedSteps } from "../../src/loop-watch";
import { SystemClock } from "../../src/clock/system-clock";
import { FakePluginRegistry } from "../../src/contracts/fakes/plugin-registry";
import { BASH_DEFAULT_TIMEOUT_MS, BASH_MAX_TIMEOUT_MS, EXECUTOR_CALLERS, fencedExecutor, fencedPath, peerFolderParent } from "../../src/computers/fenced-executor";
import { nodeParts } from "../../src/computers/node-parts";
import { startDaemonParts } from "../../src/daemon-parts";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import type { FencedRun, FencedRunResult, FencedSpawner } from "../../src/fence/spawn";
import { startDaemonLinks } from "../../src/ipc/device-links";
import { MemoryNetwork } from "../../src/links/memory-wire";
import { MossSecretStore, KeychainValues, memoryVault } from "../../src/secrets/moss-secret-store";
import { hostOs } from "../../src/tree/names";
import type { ToolRunContext } from "../../src/tree/service";
import { darwinDescribe } from "../helpers/darwin-only";
import { catalogPointDecl } from "../../../plugin-sdk/src/catalogs/index";
import { Drivers } from "../../src/bots/tests/fixtures";

const temp = (prefix: string) => realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
const LUNA: Caller = { kind: "session", sessionId: "s_luna", sessionKind: "bot", bot: "luna" };
const PEER: Caller = { kind: "peer", device: "d_laptop", computer: "Laptop" } as Caller;

/** A spawner that records each run and answers as told. */
function fake(answer: (r: FencedRun) => FencedRunResult | Promise<FencedRunResult>, available = true): FencedSpawner & { runs: FencedRun[] } {
  const runs: FencedRun[] = [];
  return { available, runs, run: async (r) => { runs.push(r); return answer(r); } };
}

function ctx(over: Partial<ToolRunContext> = {}): ToolRunContext & { seen: string[] } {
  const seen: string[] = [];
  return { as: LUNA, session: "s_luna", callId: "c1", cwd: "/somewhere/real", treeCwd: "home/Studio", signal: new AbortController().signal, output: (chunk, stream) => seen.push(`${stream}:${chunk}`), seen, ...over };
}

describe("fencedExecutor over a spawner", () => {
  test("runs another environment's Bash as that peer, in its folder, with an environment built whole; output goes to the stream", async () => {
    const s = fake(() => ({ kind: "exited", code: 0, stdout: "hi\n", stderr: "warn\n", shell: "sh" }));
    process.env.LANE_J_DAEMON_ONLY = "never-in-a-child";
    try {
      const c = ctx({ as: PEER });
      const r = await fencedExecutor({ spawner: fake(() => ({ kind: "refused", reason: "not this one" })), home: "/Users/me", temp: temp("lane-j-exec-env-"), os: "macos", peerSpawner: () => s }).run("Bash", { command: "echo hi", cwd: "home/Studio" }, c);
      expect(r).toEqual({ output: { stdout: "hi\n", stderr: "warn\n", code: 0, aborted: false }, isError: false });
      expect(c.seen).toEqual(["stdout:hi\n", "stderr:warn\n"]);
      const run = s.runs[0]!;
      expect(run).toMatchObject({ command: "echo hi", cwd: "/somewhere/real", timeoutMs: BASH_DEFAULT_TIMEOUT_MS, who: { caller: PEER } });
      expect(run.env).toMatchObject({ PATH: fencedPath("macos"), HOME: "/Users/me", LANG: "en_US.UTF-8", TERM: "dumb" });
      expect(Object.keys(run.env).sort()).toEqual(["HOME", "LANG", "PATH", "TERM", "TMPDIR"]);
      expect(run.signal).toBe(c.signal);
    } finally {
      delete process.env.LANE_J_DAEMON_ONLY;
    }
  });

  test("lane XC's C: any caller but another environment's is refused, fail closed, and nothing is spawned", async () => {
    const s = fake(() => ({ kind: "exited", code: 0, stdout: "", stderr: "", shell: "sh" }));
    const exec = fencedExecutor({ spawner: s, home: "/Users/me", temp: "/private/tmp", os: "macos", peerSpawner: () => s });
    const callers: Caller[] = [
      LUNA, { kind: "session", sessionId: "s_code", sessionKind: "coding" }, { kind: "session", sessionId: "s_agent", sessionKind: "agent" },
      { kind: "plugin", pluginId: "x/y" } as Caller, { kind: "user" } as Caller, { kind: "core" } as Caller,
    ];
    for (const as of callers) {
      const r = await exec.run("Bash", { command: "echo hi > x" }, ctx({ as }));
      expect([as.kind, r.isError, JSON.stringify(r.output).includes("runs only another environment's commands")]).toEqual([as.kind, true, true]);
    }
    expect(s.runs).toHaveLength(0);
    expect([...EXECUTOR_CALLERS]).toEqual(["peer"]);
  });

  test("where the level has no sandbox, a Windows environment runs another's command as the person; no fence for a peer is asked", async () => {
    const s = fake(() => ({ kind: "exited", code: 0, stdout: "", stderr: "", shell: "sh" })), peer = fake(() => ({ kind: "refused", reason: "not this one" }));
    const exec = fencedExecutor({ spawner: s, home: "/Users/me", temp: temp("lane-j-exec-open-"), os: "windows", peerSpawner: () => peer });
    expect((await exec.run("Bash", { command: "Get-Date", shell: "powershell" }, ctx({ as: PEER, open: true }))).isError).toBe(false);
    expect([s.runs.map((r) => [r.network, r.shell, r.cwd]), peer.runs.length]).toEqual([[[true, "powershell", "/somewhere/real"]], 0]);
  });

  test("a peer gets its own fresh folder as TMPDIR, gone after the call", async () => {
    const moss = join(temp("lane-j-exec-scratch-"), ".moss");
    const shared = temp("lane-j-exec-temp-");
    const s = fake(() => ({ kind: "exited", code: 0, stdout: "", stderr: "", shell: "sh" }));
    const peerRoots: string[] = [];
    const exec = fencedExecutor({ spawner: s, home: "/Users/me", temp: shared, mossHome: moss, os: "macos", peerSpawner: (root) => { peerRoots.push(root); return s; } });
    const steps: string[] = [];
    const stop = observeNamedSteps(name => steps.push(name));
    try { await exec.run("Bash", { command: "true" }, ctx({ as: PEER })); }
    finally { stop(); }
    expect(steps.filter(name => name.startsWith("peer command:"))).toEqual([
      "peer command: check temp parent", "peer command: create temp folder", "peer command: remove temp folder",
    ]);
    expect(s.runs[0]!.env.TMPDIR).toBe(peerRoots[0]);
    expect(peerRoots[0]!.startsWith(join(peerFolderParent(shared, moss), "peer-"))).toBe(true);
    expect(existsSync(peerRoots[0]!)).toBe(false);
  });

  test("another environment's call runs as that peer; a timeout asked for is capped", async () => {
    const s = fake(() => ({ kind: "exited", code: 3, stdout: "", stderr: "", shell: "sh" }));
    const r = await fencedExecutor({ spawner: fake(() => ({ kind: "refused", reason: "not this one" })), home: "/home/me", temp: temp("lane-j-exec-ptemp-"), os: "linux", peerSpawner: () => s }).run("Bash", { command: "false", cwd: "home/Studio", timeoutMs: 24 * 3600 * 1000 }, ctx({ as: PEER }));
    expect(r.isError).toBe(true);
    expect(s.runs[0]).toMatchObject({ timeoutMs: BASH_MAX_TIMEOUT_MS, who: { caller: PEER } });
    expect(s.runs[0]!.env.PATH).toBe(fencedPath("linux"));
  });

  test("a refusal, a timeout, a spawner that throws, another tool, no command, or a cancelled call: an error, nothing unsandboxed", async () => {
    const tmp = temp("lane-j-exec-errs-");
    const run = (s: FencedSpawner, tool = "Bash", input: unknown = { command: "ls" }, c = ctx({ as: PEER })) => fencedExecutor({ spawner: fake(() => ({ kind: "refused", reason: "not this one" })), home: "/h", temp: tmp, os: "macos", peerSpawner: () => s }).run(tool, input, c);
    expect(await run(fake(() => ({ kind: "refused", reason: "no sandbox here" }), false))).toEqual({ output: { error: "refused: no sandbox here" }, isError: true });
    expect(await run(fake(() => ({ kind: "timeout", stdout: "part", stderr: "", shell: "sh" })))).toEqual({ output: { stdout: "part", stderr: "", code: null, timedOut: true, aborted: false }, isError: true });
    const throws: FencedSpawner = { available: true, run: async () => { throw new Error("sandbox-exec vanished"); } };
    expect((await run(throws)).output).toEqual({ error: "this environment's fenced process failed to start: sandbox-exec vanished" });
    const none = fake(() => ({ kind: "exited", code: 0, stdout: "", stderr: "", shell: "sh" }));
    expect((await run(none, "Write")).isError).toBe(true);
    expect((await run(none, "Bash", { command: "" })).isError).toBe(true);
    const aborted = new AbortController();
    aborted.abort();
    expect(await run(none, "Bash", { command: "ls" }, ctx({ as: PEER, signal: aborted.signal }))).toMatchObject({ isError: true, output: { aborted: true } });
    expect(none.runs).toHaveLength(0);
  });

  test("Windows: lane C's door is closed, so every call is refused with its reason", async () => {
    const root = temp("lane-j-exec-win-");
    const home = join(root, "home");
    mkdirSync(join(home, ".moss"), { recursive: true });
    const spawner = fencedSpawner({ fence: new MossFence({ os: hostOs(), home, mossHome: join(home, ".moss"), temp: join(root, "tmp") }), os: "windows" });
    expect(spawner.available).toBe(false);
    const r = await fencedExecutor({ spawner, home, os: "windows" }).run("Bash", { command: "echo hi" }, ctx({ as: PEER, cwd: home }));
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.output)).toContain("refused");
  });

  test("the fence's temp folder (MossFence.temp, lane J's cross-lane getter) is the canonical one it lets every runner write", () => {
    const root = temp("lane-j-exec-temp-");
    const home = join(root, "home");
    mkdirSync(join(home, ".moss"), { recursive: true });
    mkdirSync(join(root, "tmp"), { recursive: true });
    const fence = new MossFence({ os: hostOs(), home, mossHome: join(home, ".moss"), temp: join(root, "tmp") });
    expect(fence.temp).toBe(realpathSync.native(join(root, "tmp")));
    expect(fence.policy().allowWrite).toContain(fence.temp);
  });

  test("nodeParts gives the node this executor only with a spawner", () => {
    expect(nodeParts({ computer: () => "Studio" }).executor).toBeUndefined();
    expect(nodeParts({ computer: () => "Studio", bash: { spawner: fake(() => ({ kind: "refused", reason: "x" })), home: "/h" } }).executor).toBeDefined();
  });
});

// The real sandbox on the macOS job (Seatbelt); Linux's bubblewrap door is lane C's own suite's (fenced-process.test.ts).
darwinDescribe("on this Mac's real fenced process (Seatbelt)", () => {
  test("lane XC's C: a session's command never runs on the real fenced process through the executor; nothing is written", async () => {
    const root = temp("lane-j-exec-");
    const home = join(root, "home");
    const moss = join(home, ".moss");
    const project = join(home, "project");
    for (const d of [join(moss, "settings"), project, join(root, "tmp")]) mkdirSync(d, { recursive: true });
    const spawner = fencedSpawner({ fence: new MossFence({ os: hostOs(), home, mossHome: moss, temp: join(root, "tmp") }) });
    const exec = fencedExecutor({ spawner, home, temp: join(root, "tmp"), mossHome: moss, os: hostOs() });
    for (const as of [LUNA, { kind: "session", sessionId: "s_code", sessionKind: "coding" } as Caller]) {
      const r = await exec.run("Bash", { command: "echo hi > made.txt" }, ctx({ as, cwd: project }));
      expect(r.isError).toBe(true);
    }
    expect(existsSync(join(project, "made.txt"))).toBe(false);
  }, 30_000);
});

describe("through the daemon's parts (startDaemonParts), as the daemon wires it", () => {
  let stops: Array<() => unknown> = [];
  afterEach(async () => {
    for (const s of stops.reverse()) await s();
    stops = [];
  });

  async function start(spawner?: FencedSpawner | false) {
    const clock = new SystemClock();
    const home = temp("lane-j-exec-home-");
    const userHome = temp("lane-j-exec-user-");
    const net = new MemoryNetwork();
    const store = new MossSecretStore({ home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });
    const d = await startDaemonLinks({
      home, store, clock, self: { name: "Studio", os: hostOs() }, handlers: {}, binary: null, wire: (k) => net.endpoint(k.publicKey),
      handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {},
      dispatch: async () => null,
    });
    stops.push(() => d.close());
    const fakes = new Drivers();
    const parts = await startDaemonParts({
      mossHome: home, userHome, clock, links: d.links, handlers: {},
      bots: { registry: new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [] }), drivers: () => fakes.factory, defaultModel: () => ({ model: "moss-test/calls" }) },
      ...(spawner !== undefined ? { spawner } : {}),
    });
    stops.push(() => parts.close());
    return { node: parts.node!, userHome, home };
  }

  test("lane XC's C: a bot's or a coding session's Bash on this environment's tree is refused by the tree; the daemon's spawner never runs it", async () => {
    const s = fake(() => ({ kind: "exited", code: 0, stdout: "ok\n", stderr: "", shell: "sh" }));
    const { node } = await start(s);
    const name = node.registry.self().name;
    for (const who of [{ session: "s_luna", sessionKind: "bot" as const, bot: "luna" }, { session: "s_code", sessionKind: "coding" as const }]) {
      const r = await node.tools.run("Bash", { command: "echo ok" }, { ...who, callId: "c1", cwd: `home/${name}` });
      expect(r.isError).toBe(true);
      expect(JSON.stringify(r.output)).toContain("runs in the session's own shell");
    }
    expect(s.runs).toHaveLength(0);
  }, 30_000);

  test("with spawner: false, the same: refused by the tree, never run unsandboxed", async () => {
    const { node } = await start(false);
    const name = node.registry.self().name;
    const r = await node.tools.run("Bash", { command: "echo ok" }, { session: "s_luna", sessionKind: "bot", bot: "luna", callId: "c1", cwd: `home/${name}` });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.output)).toContain("runs in the session's own shell");
  }, 30_000);

  // Lane XC: the daemon hands no spawner, so the parts build `fencedSpawner` over their one MossFence for another
  // computer's calls; a session of this computer's never reaches it (lane XC's C).
  test("given no spawner, the node still refuses this environment's own sessions' Bash on its tree; a fenced file stays unwritten", async () => {
    const { node, home } = await start();
    const name = node.registry.self().name;
    writeFileSync(join(home, "settings.json"), "orig");
    const coding = { session: "s_code", sessionKind: "coding" as const, callId: "c1", cwd: `home/${name}` };
    const planted = await node.tools.run("Bash", { command: `echo planted > ${JSON.stringify(join(home, "settings.json"))}` }, coding);
    expect(planted.isError).toBe(true);
    expect(JSON.stringify(planted.output)).toContain("runs in the session's own shell");
    expect(readFileSync(join(home, "settings.json"), "utf8")).toBe("orig");
  }, 30_000)
});

describe("a command that keeps its input open or runs in the background", () => {
  const done = (r: FencedRun): FencedRunResult => ({ kind: "exited", code: 0, stdout: "a", stderr: "", shell: "sh" });
  const port = { attach: () => {} };

  test("`stdin` hands the spawner the call's port, output streams live and is not given twice, and `background` runs under no default timeout", async () => {
    const s = fake((r) => { r.onOutput?.("a", "stdout"); return done(r); });
    const c = ctx({ as: PEER, stdin: port, background: true });
    const r = await fencedExecutor({ spawner: s, home: "/Users/me", temp: temp("lane-j-exec-bg-"), os: "macos", peerSpawner: () => s }).run("Bash", { command: "cat", stdin: true, background: true }, c);
    expect(r.isError).toBe(false);
    expect(s.runs[0]!.stdinPort).toBe(port);
    expect(s.runs[0]!.timeoutMs).toBe(0);
    expect(c.seen).toEqual(["stdout:a"]);
  });

  test("a peer's explicit background timeout is kept up to two hours", async () => {
    const s = fake(done);
    const executor = fencedExecutor({ spawner: s, home: "/Users/me", temp: temp("lane-j-exec-limit-"), os: "macos", peerSpawner: () => s });
    for (const timeoutMs of [40, 900_000, 9_000_000]) {
      await executor.run("Bash", { command: "echo a", background: true, timeoutMs }, ctx({ as: PEER, background: true }));
    }
    expect(s.runs.map(r => r.timeoutMs)).toEqual([40, 900_000, 7_200_000]);
  });

  test("without them nothing changes: no port, no live output hook, the default timeout, the output once at the end", async () => {
    const s = fake(done);
    const c = ctx({ as: PEER });
    await fencedExecutor({ spawner: s, home: "/Users/me", temp: temp("lane-j-exec-plain-"), os: "macos", peerSpawner: () => s }).run("Bash", { command: "echo a" }, c);
    expect(s.runs[0]!.stdinPort).toBeUndefined();
    expect(s.runs[0]!.onOutput).toBeUndefined();
    expect(s.runs[0]!.timeoutMs).toBe(BASH_DEFAULT_TIMEOUT_MS);
    expect(c.seen).toEqual(["stdout:a"]);
  });

  test("`background` in the input alone (the service didn't confirm it) keeps the default timeout", async () => {
    const s = fake(done);
    await fencedExecutor({ spawner: s, home: "/Users/me", temp: temp("lane-j-exec-bg2-"), os: "macos", peerSpawner: () => s }).run("Bash", { command: "echo a", background: true }, ctx({ as: PEER }));
    expect(s.runs[0]!.timeoutMs).toBe(BASH_DEFAULT_TIMEOUT_MS);
  });
});

describe("a Bash call's per-call shell choice", () => {
  const ok = (): FencedRunResult => ({ kind: "exited", code: 0, stdout: "hi\n", stderr: "", shell: "sh" });

  test("`shell: \"powershell\"` on a Windows environment reaches the fenced run as its shell", async () => {
    const s = fake(ok);
    const r = await fencedExecutor({ spawner: s, home: "C:/Users/me", temp: temp("lane-j-exec-win-"), os: "windows", peerSpawner: () => s }).run("Bash", { command: "Write-Output hi", shell: "powershell" }, ctx({ as: PEER }));
    expect(r.isError).toBe(false);
    expect(s.runs[0]!.shell).toBe("powershell");
  });

  test("`shell: \"bash\"` and no choice at all reach the fenced run as before (bash; the choice only when given)", async () => {
    const s = fake(ok);
    const exec = fencedExecutor({ spawner: s, home: "C:/Users/me", temp: temp("lane-j-exec-win2-"), os: "windows", peerSpawner: () => s });
    await exec.run("Bash", { command: "echo hi", shell: "bash" }, ctx({ as: PEER }));
    await exec.run("Bash", { command: "echo hi" }, ctx({ as: PEER }));
    expect(s.runs.map((r) => r.shell)).toEqual(["bash", undefined]);
  });

  test("`shell: \"powershell\"` on a Mac or Linux environment is refused in one plain line, and nothing runs", async () => {
    for (const os of ["macos", "linux"] as const) {
      const s = fake(ok);
      const exec = fencedExecutor({ spawner: s, home: "/Users/me", temp: temp(`lane-j-exec-${os}-`), os, peerSpawner: () => s });
      const r = await exec.run("Bash", { command: "Write-Output hi", shell: "powershell" }, ctx({ as: PEER }));
      expect([os, r.isError]).toEqual([os, true]);
      const error = (r.output as { error?: string }).error ?? "";
      expect([os, error]).toEqual([os, expect.stringContaining("PowerShell runs only on a Windows environment")]);
      expect([os, error.includes("\n")]).toEqual([os, false]);
      expect(s.runs).toHaveLength(0);
    }
  });

  test("a shell that is neither \"bash\" nor \"powershell\" is refused in one plain line, and nothing runs", async () => {
    const s = fake(ok);
    const exec = fencedExecutor({ spawner: s, home: "C:/Users/me", temp: temp("lane-j-exec-bad-"), os: "windows", peerSpawner: () => s });
    const r = await exec.run("Bash", { command: "echo hi", shell: "fish" }, ctx({ as: PEER }));
    expect(r.isError).toBe(true);
    expect((r.output as { error?: string }).error).toContain("shell");
    expect(s.runs).toHaveLength(0);
  });
});
