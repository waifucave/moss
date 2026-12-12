// A bot's failing Bash command on macOS is reported with its exit code. The command runs under the REAL process
// holder (built here from the runtime package's native source), through BotSessionDriver on the embedded runtime with the
// scripted fake model, at fully automatic. The runtime's macOS holder reports a command's own exit code since 0.0.113.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnEmbeddedWorker } from "@waifucave/clover-agent-runtime/embedded-host";
import type { Level } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { botApprovalCheck, fileToolCheckOptions } from "../../src/approvals/bot-check";
import { heldFolderOfAny, pathsClassOnDisk } from "../../src/approvals/ordinary-paths";
import { hostShellHeldFolders } from "../../src/agents/bot-child";
import type { BotSessionContext, EffectiveBot } from "../../src/bots/service";
import { botPaths } from "../../src/bots/paths";
import type { TurnControl, TurnInput } from "../../src/contracts/session-host";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { MossFence } from "../../src/fence/fence";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { BotSessionDriver, botFileFence, type BotDriverDeps } from "../../src/runtime-sdk/turn-loop/driver";
import { createEmbeddedSessionHost, EMBEDDED_SHUTDOWN_BUDGET_MS } from "../../src/runtime-sdk/embedded";
import { darwinDescribe, darwinTest } from "../helpers/darwin-only";

setDefaultTimeout(120_000);
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** The holder, built the way the runtime ships it: `clang -O2` over `native/process-holder.c`, ad hoc signed. */
function buildHolder(base: string): string {
  const entry = Bun.resolveSync("@waifucave/clover-agent-runtime/embedded-host", process.cwd());
  const src = join(dirname(dirname(entry)), "native", "process-holder.c");
  if (!existsSync(src)) throw new Error(`no holder source at ${src}`);
  const out = join(base, "moss-process-holder");
  const cc = spawnSync("/usr/bin/clang", ["-O2", "-o", out, src], { encoding: "utf8" });
  if (cc.status !== 0) throw new Error(`holder build failed: ${(cc.stderr ?? "").slice(0, 400)}`);
  spawnSync("/usr/bin/codesign", ["--force", "--sign", "-", out], { encoding: "utf8" });
  return out;
}

darwinDescribe("a bot's Bash command under the real process holder (macOS)", () => {
  darwinTest("a failing command is reported as failed, with its exit code", async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "bash-exit-")));
    temps.push(base);
    const user = join(base, "u");
    const moss = join(user, ".moss");
    const temp = join(base, "t");
    mkdirSync(temp, { recursive: true });
    mkdirSync(join(user, "Documents"), { recursive: true });
    mkdirSync(moss, { recursive: true });
    writeFileSync(join(moss, "settings.json"), "{}\n");
    const paths = botPaths(moss, "luna");
    mkdirSync(paths.scratch, { recursive: true });
    mkdirSync(paths.root, { recursive: true });
    const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
    const ctx = {
      bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths, level: "automatic" as Level,
      caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
      current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
      mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
    } as unknown as BotSessionContext & { bot: EffectiveBot };
    const fence = new MossFence({ os: "macos", home: user, mossHome: moss, temp });
    const level: Level = "automatic";
    const pathFolders = hostShellHeldFolders("macos", user);
    const folderClass = (ps: readonly string[]) => pathsClassOnDisk(ps, { home: user, os: "macos", mossHome: moss, pathFolders });
    const draw = (c: BotSessionContext) => botSandboxSettings(fence.forCaller(c.caller).policy(), {
      mossHome: fence.mossHome, userHome: fence.home, level, grantedWrite: [], ownFolders: [c.paths.scratch, c.paths.root], pathFolders,
    });
    const cards: unknown[] = [];
    const broker = new MossApprovalBroker({
      clock: new FakeClock(), levels: () => level, fence: (c) => (c === "Studio" ? fence : undefined), localComputer: "Studio",
      pathClass: folderClass,
      heldFolder: (ps) => heldFolderOfAny(ps, { os: "macos", pathFolders, toolHomes: [] }),
      reviewer: async () => "safe",
    });
    broker.watch((e) => { if (e.type === "requested") cards.push(e.card); });
    const check = botApprovalCheck(broker, {
      ...fileToolCheckOptions({
        userHome: user, userHomeReal: user, mossHome: moss, localComputer: "Studio", fence, os: "macos",
        levelOf: () => level, sandboxOf: draw as never, folderClass,
      }),
      commandsSandboxed: true,
    });
    const host = createEmbeddedSessionHost({ spawnWorker: (o) => spawnEmbeddedWorker(o as never) as never });
    const deps: BotDriverDeps = {
      home: moss, spawn: (o, pc) => host.spawn(o as never, pc as never) as never,
      canUseTool: (c, origin) => check(c, origin as never) as never,
      sandbox: (c) => draw(c),
      fileFence: botFileFence(fence, moss, "macos", user),
      processHolder: buildHolder(base),
      stopGraceMs: 5_000,
      log: () => {},
    };
    const driver = new BotSessionDriver(ctx, deps);
    const ac = new AbortController();
    const control: TurnControl = { origin: "user", signal: ac.signal, onFold: () => () => {}, record: () => {} };
    const input: TurnInput = {
      from: "user", text: `CALL Bash ${JSON.stringify({ command: "exit 3", description: "exit with a code" })}`,
      device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID(),
    };
    try {
      const end = await driver.turn(input, control);
      expect(end.reason).toBe("end_turn");
      const results = JSON.parse(end.text ?? "[]") as { name: string | null; isError: boolean; content: string }[];
      const r = results.find((x) => x.name === "Bash");
      console.log(`bash exit 3 under the real holder: ${JSON.stringify(r)?.slice(0, 300)}`);
      expect(r).toBeDefined();
      // What the runtime delivers: the command's own exit code, in the result's text.
      expect(r!.content).toContain("[exit 3]");
      expect(cards).toEqual([]);
    } finally {
      await driver.stop().catch(() => {});
      await host.shutdown(EMBEDDED_SHUTDOWN_BUDGET_MS).catch(() => {});
    }
  });

  // The error mark on that result is not set by the runtime yet (the result above has isError false). Printed as a todo, not
  // skipped; the bump that carries the runtime's fix turns it into the assertion `expect(r!.isError).toBe(true)`.
  test.todo("a bot's failing Bash command carries the error mark (runtime fix pending)");
});
