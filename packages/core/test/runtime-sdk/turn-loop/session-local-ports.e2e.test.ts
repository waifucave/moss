// The session's own network namespace reaches the runtime (Linux): a bot session whose sandbox asks for local ports hands the runtime
// the launcher its `SessionNetworks` made, once per session whatever the reopens, and ends it with the session; a sandbox that doesn't
// ask, and a computer that can't make one, leave the settings as they were. Measured at the runtime's `query` (`Options.sandbox`).
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query as sdkQuery, type SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import type { TurnControl, TurnInput } from "../../../src/contracts/session-host";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { botPaths } from "../../../src/bots/paths";
import { BotSessionDriver, type BotDriverDeps } from "../../../src/runtime-sdk/turn-loop/driver";
import { describeWithEmbeddedRuntime } from "../../helpers/embedded-runtime";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const temp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); temps.push(d); return d; };
const control = (): TurnControl => ({ origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: () => {} } as unknown as TurnControl);
const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });
function context(home: string): BotSessionContext & { bot: EffectiveBot } {
  const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/echo", modelFrom: "user", userLayer: [] };
  return {
    bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths: botPaths(home, "luna"),
    caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
    mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  } as BotSessionContext & { bot: EffectiveBot };
}

const LAUNCHER = { outer: [{ argv: ["/usr/bin/nsenter", "--user=/proc/self/fd/{fd:0}", "--net=/proc/self/fd/{fd:1}"], fds: [7, 8] }], bwrap: "/usr/bin/bwrap", networkNamespace: "joined" };

describeWithEmbeddedRuntime("a bot session's network namespace, as the runtime receives it", (spawn) => {
  async function run(sandbox: () => SandboxSettingsConfig, localNetwork: BotDriverDeps["localNetwork"]): Promise<{ seen: (SandboxSettingsConfig | undefined)[] }> {
    const home = temp("moss-ports-");
    const seen: (SandboxSettingsConfig | undefined)[] = [];
    const deps: BotDriverDeps = {
      home, spawn, stopGraceMs: 5_000, log: () => {}, sandbox, ...(localNetwork === undefined ? {} : { localNetwork }),
      canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
      query: (args) => { seen.push(args.options?.sandbox); return sdkQuery(args); },
    };
    const driver = new BotSessionDriver(context(home), deps);
    try { expect((await driver.turn(user("hello"), control())).reason).toBe("end_turn"); } finally { await driver.stop(); }
    return { seen };
  }

  test("a sandbox that asks for local ports gets the session's launcher; the session's end closes its namespace once", async () => {
    const calls: string[] = [];
    const { seen } = await run(() => ({ network: { allowLocalBinding: true } }), { open: async (s) => { calls.push(`open ${s}`); return { launcher: LAUNCHER }; }, close: (s) => { calls.push(`close ${s}`); } });
    console.log(`[local-ports] the runtime's sandbox: network=${JSON.stringify(seen[0]?.network)} launcher=${JSON.stringify(seen[0]?.launcher)}; calls: ${calls.join(", ")}`);
    expect(seen[0]?.launcher).toEqual(LAUNCHER as never);
    expect(seen[0]?.network?.allowLocalBinding).toBe(true);
    expect(calls).toEqual(["open b_luna", "close b_luna"]);
  }, 60_000);

  test("a sandbox that does not ask, and a computer that makes no namespace, leave the settings without a launcher", async () => {
    const calls: string[] = [];
    const none = await run(() => ({}), { open: async () => { calls.push("open"); return { launcher: LAUNCHER }; }, close: () => {} });
    expect(none.seen[0]?.launcher).toBeUndefined();
    expect(calls).toEqual([]);
    const failed = await run(() => ({ network: { allowLocalBinding: true } }), { open: async () => undefined, close: () => {} });
    expect(failed.seen[0]?.launcher).toBeUndefined();
    expect(failed.seen[0]?.network?.allowLocalBinding).toBe(true);
  }, 60_000);
});
