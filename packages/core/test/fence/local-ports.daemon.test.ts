// The PRODUCTION wiring of local ports, end to end on Linux (the pin lane's finding: no row drove the daemon's own construction of the session's network namespace).
//   1. The daemon boots (`startDaemon`, on a temp home, as `daemon-bot-turn-layout-boot` does) with the local-ports gate OPEN (agent runtime 0.0.105 or later; until the pin
//      is that high, the version seam `setRuntimeVersionForTestsOnly` stands for it) and builds the sessions' namespaces (`localPorts`); with the gate CLOSED (below 0.0.105) it builds none.
//   2. The namespaces the daemon builds come from `sessionNetworksFor`, the function it calls; given to the bot driver (the class the daemon's `botDriverFactory` makes) with the
//      real embedded runtime and the settings `botSandboxSettings` draws, the runtime receives the launcher (or, gate closed, none). Two commands of one session (a listener,
//      then a client) and one of another session run under the settings the runtime received, through the runtime's own sandbox:
//      the first session's second command reaches its listener; the other session does not; the command's `id -u` is the engine's own (asserted from runtime 0.0.105,
//      printed before); with the gate closed each command has a namespace of its own, so the client finds no listener.
// What it does not do: a model asking the daemon's own drivers for a Bash call (the test models cannot be scripted to an arbitrary command); the settings are the ones the
// runtime receives from the driver, and the commands run under them.
import { afterAll, afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query as sdkQuery, type SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import { launcherBwrapPath, linuxSandboxReady, runCommand, type RunCommandOptions } from "@waifucave/clover-agent-runtime/sandbox";
import { RUNTIME_VERSION } from "@waifucave/clover-agent-runtime/version";
import type { TurnControl, TurnInput } from "../../src/contracts/session-host";
import type { BotSessionContext, EffectiveBot } from "../../src/bots/service";
import { botPaths } from "../../src/bots/paths";
import { FileSecretStore } from "../../src/auth/secret-store";
import { startDaemon, type RunningDaemon } from "../../src/daemon";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { sessionNetworksFor } from "../../src/fence/session-network";
import { BotSessionDriver, type BotDriverDeps } from "../../src/runtime-sdk/turn-loop/driver";
import { LOCAL_PORTS_RUNTIME_MIN, NETWORK_NAMESPACE_RUNTIME_MIN, runtimeAtLeast, setRuntimeVersionForTestsOnly } from "../../src/runtime-sdk/versions";
import { setRunHomeSupportForTests } from "../../src/runtime-sdk/run-home-support";
import { describeWithEmbeddedRuntime } from "../helpers/embedded-runtime";

const onLinux = process.platform === "linux" && linuxSandboxReady() && Bun.spawnSync(["python3", "-c", "print(1)"]).exitCode === 0 && runtimeAtLeast(RUNTIME_VERSION, NETWORK_NAMESPACE_RUNTIME_MIN);
const note = (line: string): void => console.log(`[local-ports] ${line}`);

const temps: string[] = [];
let daemon: RunningDaemon | undefined;
afterEach(async () => { await daemon?.stop(); daemon = undefined; setRuntimeVersionForTestsOnly(undefined); setRunHomeSupportForTests(undefined); });
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const control = (): TurnControl => ({ origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: () => {} } as unknown as TurnControl);
const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });
function context(home: string, id: string): BotSessionContext {
  const bot: EffectiveBot = { id, name: id, instructions: `You are ${id}.`, model: "winter-test/echo", modelFrom: "plugin", userLayer: [] };
  return {
    botId: id, sessionId: `b_${id}`, kind: "bot", computer: "Studio", paths: botPaths(home, id),
    caller: { kind: "session", sessionId: `b_${id}`, sessionKind: "bot", bot: id },
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  } as unknown as BotSessionContext;
}

const SERVER = `import socket, sys, os
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("127.0.0.1", int(sys.argv[1]))); s.listen(8)
open("up", "w").write("1")
while True:
    c, _ = s.accept(); c.sendall(("pong " + os.environ.get("TAG", "") + "\\n").encode()); c.close()
`;
const CLIENT = `import socket, sys, errno
try:
    c = socket.create_connection(("127.0.0.1", int(sys.argv[1])), timeout=3); print(c.makefile().readline().strip())
except OSError as e:
    print("ERR", str(errno.errorcode.get(e.errno, e.errno)))
`;

describeWithEmbeddedRuntime("local ports through the daemon's own construction", (spawn) => {
  test.skipIf(!onLinux)("the daemon builds the sessions' namespaces when the gate is open and none when it is closed", async () => {
    setRunHomeSupportForTests(true);
    const parent = realpathSync(mkdtempSync(join(tmpdir(), "moss-lp-daemon-"))); temps.push(parent);
    const boot = (n: number) => startDaemon({ home: join(parent, `home-${n}`), secrets: new FileSecretStore(join(parent, `secrets-${n}`)), migration: { legacyHome: join(parent, "no-legacy-home"), homedirOverride: () => join(parent, "elsewhere") }, agentProvider: null });
    setRuntimeVersionForTestsOnly(LOCAL_PORTS_RUNTIME_MIN);
    daemon = await boot(1);
    const open = daemon.localPorts;
    await daemon.stop(); daemon = undefined;
    setRuntimeVersionForTestsOnly("0.0.104");
    daemon = await boot(2);
    const closed = daemon.localPorts;
    note(`the daemon booted with the gate OPEN (runtime ${LOCAL_PORTS_RUNTIME_MIN}) builds the sessions' namespaces: ${open}; with the gate CLOSED (runtime 0.0.104): ${closed}`);
    expect(open).toBe(true);
    expect(closed).toBe(false);
  }, 120_000);

  /** Two sessions' drivers the way the daemon builds them (its `sessionNetworksFor`, the real embedded runtime, the settings `botSandboxSettings` draws); what each runtime received. */
  async function received(gate: string) {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "moss-lp-wiring-"))); temps.push(base); chmodSync(base, 0o755);
    const home = join(base, "home");
    const nets = sessionNetworksFor({ os: "linux", runtimeVersion: gate, bwrap: launcherBwrapPath(), log: (l) => note(l), tell: (_s, t) => note(`told: ${t}`) });
    const out: Record<string, { work: string; settings: RunCommandOptions["settings"] }> = {};
    const drivers: BotSessionDriver[] = [];
    for (const id of ["luna", "iris"]) {
      const work = join(base, id); mkdirSync(work, { recursive: true });
      writeFileSync(join(work, "srv.py"), SERVER); writeFileSync(join(work, "cli.py"), CLIENT);
      let seen: SandboxSettingsConfig | undefined;
      const policy = { allowWrite: [work], denyWrite: [], denyRead: [], closedDoors: [], blockedAddresses: [], network: "none" } as never;
      const drawn = botSandboxSettings(policy, { mossHome: home, userHome: base, level: "ask-risky", os: "linux", ownFolders: [work], pathFolders: [] } as never);
      const deps: BotDriverDeps = {
        home, spawn, stopGraceMs: 5_000, log: () => {}, sandbox: () => drawn as never, ...(nets === undefined ? {} : { localNetwork: nets }),
        canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
        query: (args) => { seen = args.options?.sandbox; return sdkQuery(args); },
      };
      const driver = new BotSessionDriver(context(home, id), deps);
      expect((await driver.turn(user("hello"), control())).reason).toBe("end_turn");
      out[id] = { work, settings: { ...seen, filesystem: { ...(seen?.filesystem ?? {}), allowWrite: [work] } } as RunCommandOptions["settings"] };
      drivers.push(driver);   // stays up: the namespace lives as long as its runtime's hold (`done` stops them)
    }
    return { out, nets, done: async () => { for (const d of drivers) await d.stop(); await nets?.closeAll(); } };
  }
  const run = async (s: { work: string; settings: RunCommandOptions["settings"] }, command: string, env: Record<string, string> = {}): Promise<string> => {
    let text = "";
    await runCommand({ command, cwd: s.work, env: { PATH: "/usr/bin:/bin", HOME: s.work, TMPDIR: s.work, ...env }, timeoutMs: 60_000, settings: s.settings, writableRoots: [s.work], onStdout: (c) => { text += c.toString("utf8"); }, onStderr: (c) => { text += c.toString("utf8"); } });
    return text.trim();
  };
  const background = (s: { work: string; settings: RunCommandOptions["settings"] }, command: string, env: Record<string, string>) => {
    const ac = new AbortController();
    const done = runCommand({ command, cwd: s.work, env: { PATH: "/usr/bin:/bin", HOME: s.work, TMPDIR: s.work, ...env }, timeoutMs: 120_000, settings: s.settings, writableRoots: [s.work], signal: ac.signal, onStdout: () => {}, onStderr: () => {} }).catch(() => undefined);
    return { stop: async () => { ac.abort(); await done; } };
  };
  const up = async (work: string): Promise<void> => { const t0 = Date.now(); while (Date.now() - t0 < 20_000) { if (existsSync(join(work, "up"))) return; await Bun.sleep(50); } throw new Error("the listener never came up"); };

  test.skipIf(!onLinux)("gate OPEN: a listener in one command is reached by the next command of its session, not by another session; the command's id -u is the engine's", async () => {
    const w = await received(LOCAL_PORTS_RUNTIME_MIN);
    try {
      expect(w.nets).toBeDefined();
      const luna = w.out["luna"]!, iris = w.out["iris"]!;
      const server = background(luna, "python3 srv.py 38930", { TAG: "luna" });
      try {
        await up(luna.work);
        const same = await run(luna, "python3 cli.py 38930");
        const other = await run(iris, "python3 cli.py 38930");
        const ids = await run(luna, "echo uid=$(id -u) gid=$(id -g)");
        const own = `uid=${process.getuid!()} gid=${process.getgid!()}`;
        const live = runtimeAtLeast(RUNTIME_VERSION, LOCAL_PORTS_RUNTIME_MIN);
        note(`the gate OPEN: session luna's second command says "${same}"; session iris says "${other}"; luna's command is ${ids} (the engine is ${own})${live ? "" : `; the person's own ids need runtime ${LOCAL_PORTS_RUNTIME_MIN} (this one is ${RUNTIME_VERSION}): measured, not asserted`}`);
        expect(same).toBe("pong luna");
        expect(other).toBe("ERR ECONNREFUSED");
        if (live) expect(ids).toBe(own);
      } finally { await server.stop(); }
    } finally { await w.done(); }
  }, 180_000);

  test.skipIf(!onLinux)("gate CLOSED: the same boot gives each command a namespace of its own, so the client finds no listener", async () => {
    const w = await received("0.0.104");
    try {
      expect(w.nets).toBeUndefined();
      const luna = w.out["luna"]!;
      expect(luna.settings.launcher).toBeUndefined();
      const server = background(luna, "python3 srv.py 38931", { TAG: "luna" });
      try {
        await up(luna.work);
        const same = await run(luna, "python3 cli.py 38931");
        note(`the gate CLOSED: the same session's second command says "${same}" (each command has a namespace of its own)`);
        expect(same).toBe("ERR ECONNREFUSED");
      } finally { await server.stop(); }
    } finally { await w.done(); }
  }, 180_000);
});
