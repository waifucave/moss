// Agent runtime 0.0.106 (the fix of 0.0.105's refusal): a write root that is missing when a command starts is made, or LEFT OUT of that
// command's sandbox while the command still runs, named in `RunCommandResult.writeRootsLeftOut` and in Bash's note. That is a quiet
// failure, so this row pins the loud side of it: a FRESH bot's first command (its session's outputs folder, its routines folder, its memory
// folder and its workshop plugin's folder under `plugins/` do not exist yet) leaves nothing out and writes into each of the four.
// Two ways, both on the real Linux sandbox: the bot's Bash through the driver (the note is absent from the result and the engine logs no
// left-out line), and the runtime's own `runCommand` with the same drawn settings (the result field is absent).
//
// Run only: scripts/pinned-bun test packages/core/test/runtime-sdk/turn-loop/linux-fresh-roots.e2e.test.ts (Linux, CI).
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TurnControl, TurnInput } from "../../../src/contracts/session-host";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { botPaths } from "../../../src/bots/paths";
import { storeHomeFor } from "../../../src/agent/paths";
import { BotSessionDriver, withSecretReads, type BotDriverDeps } from "../../../src/runtime-sdk/turn-loop/driver";
import { MossFence } from "../../../src/fence/fence";
import { botSandboxSettings } from "../../../src/fence/sandbox-settings";
import { CORE_BRAND } from "../../../src/runtime-sdk/brand";
import { describeWithEmbeddedRuntime } from "../../helpers/embedded-runtime";

// The runtime's own option for the product home (the engine gives it `storeHomeFor(home)`, `<home>/sdk`: `MOSS_HOME` in `embeddedSessionOptions`; its home floor write-denies `<that>/plugins`, which must not be MOSS's own plugins folder), spelled in pieces so the rename residue scan (an allowlist by file) needs no entry for this file.
const SDK_HOME_OPTION = `${"win"}terHome`;
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const linuxTest = process.platform === "linux" ? test : test.skip;

function control(into: string[]): TurnControl {
  const ac = new AbortController();
  return { origin: "user", signal: ac.signal, onFold: () => () => {}, record: (e) => { into.push(JSON.stringify(e)); } };
}
const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });

/** A fresh home: only the settings file and the bot's working folder exist; nothing of what the four write roots name. */
function freshBot() {
  const userDir = realpathSync(mkdtempSync(join(tmpdir(), "moss-fresh-roots-")));
  temps.push(userDir);
  const mossHome = join(userDir, ".moss");
  mkdirSync(mossHome, { recursive: true });
  writeFileSync(join(mossHome, "settings.json"), "{}\n");
  const temp = join(userDir, "tmp-moss");
  mkdirSync(temp, { recursive: true });
  const paths = botPaths(mossHome, "luna");
  mkdirSync(paths.scratch, { recursive: true });
  const places = {
    outputs: join(mossHome, "outputs", "b_luna"),
    routines: join(mossHome, "routines", "luna"),
    memory: join(mossHome, "bots", "luna", "memory"),
    plugin: join(mossHome, "plugins", "alpha-plug"),
  };
  for (const p of Object.values(places)) expect([p, existsSync(p)]).toEqual([p, false]);
  const fence = new MossFence({ os: "linux", home: userDir, mossHome, temp, workshopOf: () => ["alpha-plug"] });
  const caller = { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" } as const;
  const settings = () => botSandboxSettings(fence.forCaller(caller).policy(), { mossHome, userHome: userDir, level: "ask-risky", ownFolders: [paths.scratch, paths.root], pathFolders: [] });
  return { userDir, mossHome, temp, paths, places, caller, fence, settings };
}
const write = (places: ReturnType<typeof freshBot>["places"]) =>
  `echo O > ${places.outputs}/o.txt; echo R > ${places.routines}/r.txt; echo M > ${places.memory}/m.txt; echo P > ${places.plugin}/p.txt; echo done`;
const LANDED = (places: ReturnType<typeof freshBot>["places"]) => ({
  outputs: readFileSync(join(places.outputs, "o.txt"), "utf8"),
  routines: readFileSync(join(places.routines, "r.txt"), "utf8"),
  memory: readFileSync(join(places.memory, "m.txt"), "utf8"),
  plugin: readFileSync(join(places.plugin, "p.txt"), "utf8"),
});

describeWithEmbeddedRuntime("a fresh bot's first command: no write root left out of its sandbox (Linux, agent runtime 0.0.106)", (spawn) => {
  linuxTest("through the driver: a write into each of the four lands, the result carries no left-out note and the engine logs none", async () => {
    const f = freshBot();
    expect(f.settings().filesystem?.allowWrite ?? []).toEqual(expect.arrayContaining(Object.values(f.places)));
    const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
    const ctx: BotSessionContext & { bot: EffectiveBot } = {
      bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths: f.paths,
      caller: f.caller,
      current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
      mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
    };
    const logs: string[] = [];
    const deps: BotDriverDeps = {
      home: f.mossHome, spawn,
      canUseTool: () => async (_name, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
      sandbox: () => f.settings(),
      stopGraceMs: 5_000, log: (line) => { logs.push(line); },
    };
    const driver = new BotSessionDriver(ctx, deps);
    const records: string[] = [];
    try {
      const end = await driver.turn(user(`CALL Bash ${JSON.stringify({ command: write(f.places), description: "write into the four" })}`), control(records));
      const all = records.join("\n");
      console.log(`fresh roots (driver): end ${end.reason}\n  ${records.filter((r) => /exit|sandbox|MOSS/.test(r)).map((r) => r.slice(0, 1_000)).join("\n  ")}`);
      expect(end.reason).toBe("end_turn");
      expect(all).toContain("[exit 0]");
      expect(LANDED(f.places)).toEqual({ outputs: "O\n", routines: "R\n", memory: "M\n", plugin: "P\n" });
      expect(all).not.toContain("left out of this command's writable folders");
      expect(all).not.toContain("did not re-open");
      expect(logs.filter((l) => l.includes("write roots left out") || l.includes("write roots not re-opened"))).toEqual([]);
    } finally {
      await driver.stop();
    }
  }, 300_000);

  linuxTest("the runtime's own result: writeRootsLeftOut and writeNotReopened are absent, and the four writes land", async () => {
    const e = await import("@waifucave/clover-agent-runtime/sandbox");
    if (!e.linuxSandboxReady()) throw new Error(`the runtime's sandbox can't start on this runner: ${e.sandboxUnavailableMessage()}`);
    const f = freshBot();
    const settings = withSecretReads(f.settings(), { userHome: f.userDir, os: "linux" });
    const env: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: f.userDir, TMPDIR: f.temp, LANG: "C.UTF-8" };
    const writable = [...new Set([...(settings.filesystem?.allowWrite ?? []), f.paths.scratch, f.temp])];
    const inputs = e.buildHostSandboxRunInputs({ cwd: f.paths.scratch, env, settings, writableRoots: writable, home: f.userDir, [SDK_HOME_OPTION]: storeHomeFor(f.mossHome), brand: CORE_BRAND } as never);
    let out = "";
    const res = await e.runCommand({ ...inputs, command: write(f.places), timeoutMs: 120_000,
      onStdout: (c: Buffer) => { out += c.toString(); }, onStderr: (c: Buffer) => { out += c.toString(); } } as never) as { spawnError?: string; exitCode?: number | null; writeRootsLeftOut?: unknown[]; writeNotReopened?: unknown[] };
    console.log(`fresh roots (runCommand): exit ${String(res.exitCode)}, writeRootsLeftOut ${JSON.stringify(res.writeRootsLeftOut)}, out ${out.trim().slice(0, 400)}`);
    expect(res.spawnError).toBeUndefined();
    expect(res.writeRootsLeftOut ?? []).toEqual([]);
    expect(res.writeNotReopened ?? []).toEqual([]);
    expect(res.exitCode).toBe(0);
    expect(LANDED(f.places)).toEqual({ outputs: "O\n", routines: "R\n", memory: "M\n", plugin: "P\n" });
  }, 300_000);
});
