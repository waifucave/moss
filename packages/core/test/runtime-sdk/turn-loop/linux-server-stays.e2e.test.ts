// Linux: a server a bot started stays up through its later commands. The bot's real driver, embedded runtime and sandbox, the session's own network namespace as
// the engine makes it, and the settings drawn at each turn as the daemon draws them: a server runs in the background on 127.0.0.1, and each later turn's command
// reaches it, the runtime never opened anew in between.
//
// Run only: scripts/pinned-bun test packages/core/test/runtime-sdk/turn-loop/linux-server-stays.e2e.test.ts (Linux, CI).
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launcherBwrapPath, linuxSandboxReady } from "@waifucave/clover-agent-runtime/sandbox";
import { RUNTIME_VERSION } from "@waifucave/clover-agent-runtime/version";
import type { TurnControl, TurnInput } from "../../../src/contracts/session-host";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { botPaths } from "../../../src/bots/paths";
import { MossFence } from "../../../src/fence/fence";
import { botSandboxSettings } from "../../../src/fence/sandbox-settings";
import { sessionNetworksFor } from "../../../src/fence/session-network";
import { BotSessionDriver, type BotDriverDeps } from "../../../src/runtime-sdk/turn-loop/driver";
import { describeWithEmbeddedRuntime } from "../../helpers/embedded-runtime";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });

const PORT = 38_931;
const SERVER = `import os, socket
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("127.0.0.1", ${PORT})); s.listen(8)
open("up", "w").write("1")
while True:
    c, _ = s.accept(); c.sendall(b"pong\\n"); c.close()
`;
const CLIENT = `import socket
try:
    c = socket.create_connection(("127.0.0.1", ${PORT}), timeout=3); print("server says", c.makefile().readline().strip())
except OSError as e:
    print("server gone", e.errno)
`;

describeWithEmbeddedRuntime("a server a bot started (Linux)", (spawn) => {
  test.skipIf(process.platform !== "linux")("outlives its later commands: each reaches it, and nothing opens the runtime anew", async () => {
    if (!linuxSandboxReady()) throw new Error("the runtime's sandbox can't start on this runner");
    const userHome = realpathSync(mkdtempSync(join(tmpdir(), "moss-server-stays-")));
    temps.push(userHome);
    const mossHome = join(userHome, ".moss"), paths = botPaths(mossHome, "alpha"), temp = join(userHome, "tmp-moss");
    for (const d of [paths.scratch, join(paths.root, "memory"), join(paths.root, "instructions"), join(mossHome, "plugins"), join(userHome, "Documents"), temp]) mkdirSync(d, { recursive: true });
    writeFileSync(join(mossHome, "settings.json"), "{}\n");
    writeFileSync(join(paths.scratch, "srv.py"), SERVER);
    writeFileSync(join(paths.scratch, "cli.py"), CLIENT);
    const caller = { kind: "session", sessionId: "b_alpha", sessionKind: "bot", bot: "alpha" } as const;
    const fence = new MossFence({ os: "linux", home: userHome, mossHome, temp });
    const bot: EffectiveBot = { id: "alpha", name: "Alpha", instructions: "You are Alpha.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
    const ctx: BotSessionContext & { bot: EffectiveBot } = {
      bot, botId: "alpha", sessionId: "b_alpha", kind: "bot", computer: "Studio", paths, caller,
      current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
    };
    const logs: string[] = [], said: string[] = [];
    const nets = sessionNetworksFor({ os: "linux", runtimeVersion: RUNTIME_VERSION, bwrap: launcherBwrapPath(), log: (l) => said.push(l), tell: (_s, t) => said.push(t) });
    if (nets === undefined) throw new Error(`no network namespace for a session on this runner: ${said.join("; ")}`);
    const deps: BotDriverDeps = {
      home: mossHome, spawn, stopGraceMs: 5_000, log: (line) => { logs.push(line); }, localNetwork: nets,
      canUseTool: () => async (_name, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
      sandbox: () => botSandboxSettings(fence.forCaller(caller).policy(), { mossHome, userHome, level: "automatic", ownFolders: [paths.scratch, paths.root], pathFolders: [] }),
    };
    const driver = new BotSessionDriver(ctx, deps);
    const turn = async (input: Record<string, unknown>): Promise<string> => {
      const records: string[] = [];
      const control = { origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: (e: unknown) => { records.push(JSON.stringify(e)); } } as unknown as TurnControl;
      const end = await driver.turn(user(`CALL Bash ${JSON.stringify({ description: "a step", ...input })}`), control);
      expect(end.reason).toBe("end_turn");
      return `${end.text ?? ""}\n${records.join("\n")}`;
    };
    try {
      // A new home settles first: the first commands make the bot's own folders in it.
      for (let i = 0; i < 2; i++) await turn({ command: "echo settled" });
      await turn({ command: "python3 srv.py", run_in_background: true });
      for (let i = 0; i < 400 && !existsSync(join(paths.scratch, "up")); i++) await Bun.sleep(50);
      const opened = logs.length, answers: string[] = [];
      for (let i = 0; i < 4; i++) {
        const out = await turn({ command: "python3 cli.py" });
        answers.push(/server (says pong|gone [^\s"\\]+)/.exec(out)?.[0] ?? out.slice(0, 400));
      }
      const since = logs.slice(opened).filter((l) => l.includes("reopening") || l.includes("no longer run"));
      console.log(`[server-stays] ${JSON.stringify(answers)}; since the server started: ${since.length === 0 ? "nothing opened anew" : since.join(" | ")}`);
      expect([answers, since]).toEqual([["server says pong", "server says pong", "server says pong", "server says pong"], []]);
    } finally {
      await driver.stop();
      await nets.closeAll();
    }
  }, 300_000);
});
