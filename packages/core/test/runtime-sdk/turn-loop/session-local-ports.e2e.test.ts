// The session's own network namespace reaches the runtime (Linux): a bot session hands the runtime the launcher its `SessionNetworks`
// made, once per session whatever the reopens, and ends it with the session; a driver given none, and a computer that can't make one,
// leave the settings as they were. Measured at the runtime's `query` (`Options.sandbox`).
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
function context(home: string, model = "winter-test/echo"): BotSessionContext & { bot: EffectiveBot } {
  const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model, modelFrom: "user", userLayer: [] };
  return {
    bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths: botPaths(home, "luna"),
    caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
    mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  } as BotSessionContext & { bot: EffectiveBot };
}

const LAUNCHER = { outer: [{ argv: ["/usr/bin/nsenter", "--user=/proc/self/fd/{fd:0}", "--net=/proc/self/fd/{fd:1}"], fds: [7, 8] }], bwrap: "/usr/bin/bwrap", networkNamespace: "joined" };

describeWithEmbeddedRuntime("a bot session's network namespace, as the runtime receives it", (spawn) => {
  /** A fake namespace holder that tells its story as events. `lease`s are the holds: the namespace "stops" when the last one is given back. */
  function world() {
    const events: string[] = [];
    const leases = new Set<unknown>();
    let n = 0;
    let makeGate: Promise<void> | undefined;
    let entered!: () => void; const inOpen = new Promise<void>((r) => { entered = r; });
    const localNetwork: NonNullable<BotDriverDeps["localNetwork"]> = {
      open: async (_s, lease) => { leases.add(lease); events.push("namespace:open"); entered(); if (makeGate !== undefined) await makeGate; return { launcher: LAUNCHER, identities: [{ dev: 1, ino: 2 }, { dev: 1, ino: 3 }] }; },
      close: (_s, lease) => { if (!leases.delete(lease)) return; events.push(`namespace:lease-back(${leases.size} left)`); if (leases.size === 0) events.push("namespace:stopped"); },
    };
    /** The embedded spawn, with each runtime's `exited` held back until the test lets it settle (the runtime really ends; its EXIT is what is late). */
    const gates: (() => void)[] = [];
    const gated = (real: typeof spawn): typeof spawn => ((o: never, pc: never) => {
      const proc = (real as unknown as (o: unknown, pc: unknown) => ReturnType<typeof spawn>)(o, pc);
      const k = ++n;
      let open!: () => void; const gate = new Promise<void>((r) => { open = r; });
      gates[k] = open;
      events.push(`runtime${k}:started`);
      const exited = proc.exited.then(async (x) => { await gate; events.push(`runtime${k}:exited`); return x; });
      return new Proxy(proc, { get: (t, key) => key === "exited" ? exited : typeof (t as never)[key] === "function" ? ((t as never)[key] as (...a: unknown[]) => unknown).bind(t) : (t as never)[key] });
    }) as typeof spawn;
    return { events, leases, localNetwork, gates, gated, inOpen, holdMake: () => { let r!: () => void; makeGate = new Promise<void>((x) => { r = x; }); return r; } };
  }
  const settle = async (ms = 60): Promise<void> => { await Bun.sleep(ms); };

  test("a session gets the launcher its namespace made, the runtime's exit gives the hold back, and the namespace stops once", async () => {
    const home = temp("moss-ports-");
    const w = world();
    const seen: (SandboxSettingsConfig | undefined)[] = [];
    const deps: BotDriverDeps = {
      home, spawn: w.gated(spawn), stopGraceMs: 5_000, log: () => {}, sandbox: () => ({}), localNetwork: w.localNetwork,
      canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
      query: (args) => { seen.push(args.options?.sandbox); return sdkQuery(args); },
    };
    const driver = new BotSessionDriver(context(home), deps);
    expect((await driver.turn(user("hello"), control())).reason).toBe("end_turn");
    await driver.stop();
    w.gates[1]!(); await settle();
    console.log(`[local-ports] the runtime's sandbox: launcher=${JSON.stringify(seen[0]?.launcher)}; ${w.events.join(" > ")}`);
    expect(seen[0]?.launcher).toEqual(LAUNCHER as never);
    expect(seen[0]?.network).toBeUndefined();
    expect(w.events.filter((e) => e === "namespace:stopped").length).toBe(1);
    expect(w.events.indexOf("namespace:stopped")).toBeGreaterThan(w.events.indexOf("runtime1:exited"));
  }, 60_000);

  test("a driver given no namespaces, and an environment that makes none, leave the settings without a launcher", async () => {
    for (const localNetwork of [undefined, { open: async () => undefined, close: () => {} } as unknown as BotDriverDeps["localNetwork"]]) {
      const home = temp("moss-ports-");
      const seen: (SandboxSettingsConfig | undefined)[] = [];
      const deps: BotDriverDeps = {
        home, spawn, stopGraceMs: 5_000, log: () => {}, sandbox: () => ({}), ...(localNetwork === undefined ? {} : { localNetwork }),
        canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
        query: (args) => { seen.push(args.options?.sandbox); return sdkQuery(args); },
      };
      const driver = new BotSessionDriver(context(home), deps);
      try { expect((await driver.turn(user("hello"), control())).reason).toBe("end_turn"); } finally { await driver.stop(); }
      expect(seen[0]?.launcher).toBeUndefined();
      expect(seen[0]?.network).toBeUndefined();
    }
  }, 60_000);

  test("a stop that runs while the namespace is still being made opens no runtime: the open fails, and the hold it took is given back by that open, once", async () => {
    const home = temp("moss-ports-");
    const w = world();
    const gate = w.holdMake();
    const queries: number[] = [];
    const deps: BotDriverDeps = {
      home, spawn: w.gated(spawn), stopGraceMs: 5_000, log: () => {}, sandbox: () => ({}), localNetwork: w.localNetwork,
      canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
      query: (args) => { queries.push(1); return sdkQuery(args); },
    };
    const driver = new BotSessionDriver(context(home), deps);
    const turning = driver.turn(user("hello"), control());
    await w.inOpen;
    await driver.stop();
    w.events.push("stop:returned");
    expect(w.leases.size).toBe(1);        // stop() released nothing: the open still holds
    gate();
    const end = await turning;
    await settle();
    console.log(`[local-ports] a stop during the namespace's make: ${w.events.join(" > ")}; the turn ended "${end.reason}"; runtimes opened ${queries.length}`);
    expect(end.reason).toBe("stopped");
    expect(queries.length).toBe(0);
    expect(w.events.filter((e) => e === "namespace:stopped").length).toBe(1);
    expect(w.events.indexOf("namespace:stopped")).toBeGreaterThan(w.events.indexOf("stop:returned"));
    expect(w.leases.size).toBe(0);
  }, 60_000);

  test("a stop that runs while the provider fill is slow opens no runtime; the namespace stays held through the fill and goes back once, by the failed open", async () => {
    const home = temp("moss-ports-");
    const w = world();
    const queries: number[] = [];
    let fillEntered!: () => void; const inFill = new Promise<void>((r) => { fillEntered = r; });
    let fillGate!: () => void; const fillWait = new Promise<void>((r) => { fillGate = r; });
    const deps: BotDriverDeps = {
      home, spawn: w.gated(spawn), stopGraceMs: 5_000, log: () => {}, sandbox: () => ({}), localNetwork: w.localNetwork,
      provider: async () => { w.events.push("fill:start"); fillEntered(); await fillWait; w.events.push("fill:done"); },
      canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
      query: () => { queries.push(1); w.events.push("runtime:query"); throw new Error("no runtime in this row"); },
    };
    const driver = new BotSessionDriver(context(home, "fireworks/some-model"), deps);
    const turning = driver.turn(user("hello"), control());
    await inFill;
    await driver.stop();
    w.events.push("stop:returned");
    expect(w.leases.size).toBe(1);
    fillGate();
    const end = await turning;
    await settle();
    console.log(`[local-ports] a stop during a slow provider fill: ${w.events.join(" > ")}; the turn ended "${end.reason}"; runtimes started ${queries.length}`);
    expect(end.reason).toBe("stopped");
    expect(queries.length).toBe(0);
    expect(w.events.indexOf("namespace:stopped")).toBeGreaterThan(w.events.indexOf("fill:done"));
    expect(w.events.filter((e) => e === "namespace:stopped").length).toBe(1);
    expect(w.leases.size).toBe(0);
  }, 60_000);

  /** Two turns whose sandboxes differ, so the second REOPENS the runtime: the first runtime is closed (it really ends; its exit is the late part). */
  function reopening(w: ReturnType<typeof world>) {
    const home = temp("moss-ports-");
    let variant = 0;
    const deps: BotDriverDeps = {
      home, spawn: w.gated(spawn), stopGraceMs: 5_000, log: () => {}, localNetwork: w.localNetwork,
      sandbox: () => ({ filesystem: { allowWrite: [`/tmp/moss-reopen-${variant}`] } }) as SandboxSettingsConfig,
      canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
    };
    const driver = new BotSessionDriver(context(home), deps);
    return { driver, reopen: () => { variant++; } };
  }

  test("a reopen whose old runtime's exit is late, then stop(): the namespace stops only after BOTH runtimes exited", async () => {
    const w = world();
    const { driver, reopen } = reopening(w);
    expect((await driver.turn(user("one"), control())).reason).toBe("end_turn");
    reopen();
    expect((await driver.turn(user("two"), control())).reason).toBe("end_turn");   // closes runtime 1 (abandoned: its exit has not come), starts runtime 2
    await driver.stop();
    w.events.push("stop:returned");
    w.gates[2]!(); await settle();   // the new runtime exits
    expect(w.events).not.toContain("namespace:stopped");   // the OLD one may still spawn: nothing stops yet
    w.gates[1]!(); await settle();   // and the old one
    console.log(`[local-ports] a reopen, old exit late, then stop: ${w.events.join(" > ")}`);
    expect(w.events.filter((e) => e === "namespace:stopped").length).toBe(1);
    expect(w.events.indexOf("namespace:stopped")).toBeGreaterThan(w.events.indexOf("runtime2:exited"));
    expect(w.events.indexOf("namespace:stopped")).toBeGreaterThan(w.events.indexOf("runtime1:exited"));
    expect(w.events.indexOf("runtime2:started")).toBeLessThan(w.events.indexOf("stop:returned"));
    expect(w.leases.size).toBe(0);
  }, 60_000);

  test("stop() during a reopen: no hold is left once every runtime has exited", async () => {
    const w = world();
    const { driver, reopen } = reopening(w);
    expect((await driver.turn(user("one"), control())).reason).toBe("end_turn");
    reopen();
    const second = driver.turn(user("two"), control());
    const stopping = driver.stop();
    await Promise.all([second, stopping]);
    for (const g of w.gates) g?.();
    await settle();
    console.log(`[local-ports] stop during a reopen: ${w.events.join(" > ")}`);
    expect(w.leases.size).toBe(0);
    expect(w.events.filter((e) => e === "namespace:stopped").length).toBe(1);
  }, 60_000);

  test("release(), then a new turn: the new runtime holds for itself, and the old runtime's late exit does not take its namespace", async () => {
    const w = world();
    const { driver } = reopening(w);
    expect((await driver.turn(user("one"), control())).reason).toBe("end_turn");
    await driver.release();
    expect((await driver.turn(user("two"), control())).reason).toBe("end_turn");   // a new runtime under its own hold
    w.gates[1]!(); await settle();                                                  // the old runtime's exit comes, late
    console.log(`[local-ports] release, then a new turn: ${w.events.join(" > ")}`);
    expect(w.events).not.toContain("namespace:stopped");
    expect(w.leases.size).toBe(1);                                                  // the new runtime's hold stands
    await driver.stop();
    w.gates[2]!(); await settle();
    expect(w.events.filter((e) => e === "namespace:stopped").length).toBe(1);
    expect(w.events.indexOf("namespace:stopped")).toBeGreaterThan(w.events.indexOf("runtime2:exited"));
    expect(w.leases.size).toBe(0);
  }, 60_000);
});
