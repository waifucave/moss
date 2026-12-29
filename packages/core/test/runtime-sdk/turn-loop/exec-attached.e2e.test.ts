// The script tool of a session attached to an environment, through the real embedded runtime (its scripted test model): a script
// attaches first and every call after that runs there; a call that names an environment in a field is refused; the script's clock
// stands still while a card for one of its calls waits, whichever environment's card it is. Two computers on the fake link.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { query as sdkQuery, type Options } from "@waifucave/clover-agent-sdk";
import { MossApprovalBroker } from "../../../src/approvals/broker";
import { botPathsJudge } from "../../../src/approvals/bot-check";
import { botPaths } from "../../../src/bots/paths";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import type { TurnControl, TurnInput } from "../../../src/contracts/session-host";
import { BotSessionDriver, type BotDriverDeps } from "../../../src/runtime-sdk/turn-loop/driver";
import type { CoreToolDef } from "../../../src/runtime-sdk/turn-loop/servers";
import { SystemClock } from "../../../src/clock/system-clock";
import { describeWithEmbeddedRuntime } from "../../helpers/embedded-runtime";
import { darwinTest } from "../../helpers/darwin-only";
import { answersFor, makePhone, type Phone } from "../../tree/answer-support";
import { Cluster, type TestComputer, until } from "../../tree/cluster-support";

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; });

const control = (): TurnControl => ({ origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: () => {} }) as unknown as TurnControl;
const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });
/** What one script printed, in a turn of its own. */
async function script(driver: BotSessionDriver, code: string, timeout?: number): Promise<string> {
  const end = await driver.turn(user(`CALL functions__exec ${JSON.stringify({ code, ...(timeout === undefined ? {} : { timeout }) })}`), control());
  return (JSON.parse(end.text ?? "[]") as { content: string }[])[0]!.content;
}
const tried = (call: string) => `try { const r = await ${call}; text(typeof r === "string" ? r : JSON.stringify(r)) } catch (e) { text("refused: " + e.message) }`;

async function twoComputers(phone?: Phone, asked?: () => Promise<void>) {
  cluster = new Cluster();
  const cards = phone === undefined ? {} : { answers: () => answersFor(phone), askUser: () => async (need: Parameters<Phone["ask"]>[0], ctx: Parameters<Phone["ask"]>[1]) => { await asked?.(); return phone.ask(need, ctx); } };
  const alpha = await cluster.add("Alpha", cards);
  const beta = await cluster.add("Beta", cards);
  alpha.bots.push("luna");
  await cluster.join();
  await alpha.node.registry.setLevel("Alpha", "automatic", { via: "terminal" });
  if (phone === undefined) {
    await beta.node.registry.setLevel("Beta", "automatic", { via: "terminal" });
    await until(() => alpha.node.registry.get("Beta")?.level === "automatic", 5000, "Beta's level on Alpha");
  }
  for (const c of [alpha, beta]) writeFileSync(join(c.home, "who"), `${c.name}\n`);
  return { alpha, beta };
}

describeWithEmbeddedRuntime("a script in a session attached to an environment", (spawn) => {
  function driverOn(c: TestComputer, o: { shell?: "attached" | "by-folder"; tools?: readonly CoreToolDef[]; opened?: Options[] } = {}) {
    const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
    const ctx: BotSessionContext & { bot: EffectiveBot } = {
      bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: c.name, paths: botPaths(c.mossHome, "luna"),
      caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
      current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
      mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
    };
    mkdirSync(ctx.paths.scratch, { recursive: true });
    const allow: BotDriverDeps["canUseTool"] = () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> });
    const n = c.node;
    const driver = new BotSessionDriver(ctx, {
      home: c.mossHome, spawn, canUseTool: allow, sandbox: () => ({}), stopGraceMs: 5_000, log: () => {}, toolHoldMs: 200, execTool: () => true,
      ...(o.tools === undefined ? {} : { coreTools: () => o.tools! }),
      query: (args) => { o.opened?.push(args.options!); return sdkQuery(args); },
      tree: {
        shell: o.shell ?? "attached",
        directory: n.peers.directory(), resolve: (p, as) => n.tree.resolve(p, as), names: () => n.registry.list().map((x) => x.name),
        toTreePath: (computer, path) => n.tree.toTreePath(computer, path),
        tools: { run: (tool, input, rc) => n.tools.run(tool, input, rc) },
        judgeHere: (jctx, origin, signal) => botPathsJudge({ request: async () => ({ allowed: true, by: "level" as const }) })(jctx, origin, signal),
      },
    });
    return { driver, scratch: ctx.paths.scratch };
  }

  darwinTest("a call that names an environment in a field is refused and runs nowhere", async () => {
    const { alpha, beta } = await twoComputers();
    const { driver, scratch } = driverOn(alpha);
    try {
      const out = await script(driver, [tried('tools.exec_command({cmd: "touch ran && cat ~/who", computer: "Beta"})'), tried('tools.write_file({path: "new.txt", content: "x", computer: "Beta"})')].join("\n"));
      // Which words it reads depends on the runtime: one that refuses the field itself says so before MOSS's own check (`tree-attached.test.ts`) is asked.
      expect(out).toMatch(/^refused: .*computer.*\nrefused: .*computer/);
      for (const at of [scratch, alpha.home, beta.home]) for (const f of ["ran", "new.txt"]) expect(existsSync(join(at, f))).toBe(false);
    } finally { await driver.stop(); }
  }, 60_000);

  darwinTest("a script attaches with attach_environment, and its calls after that run there", async () => {
    const { alpha, beta } = await twoComputers();
    const { driver, scratch } = driverOn(alpha);
    try {
      const out = await script(driver, [
        tried('tools.exec_command({cmd: "cat ~/who"})'),
        tried('tools.attach_environment({environment_id: "Beta"})'),
        tried('tools.exec_command({cmd: "cat who"})'),
        tried('tools.exec_command({cmd: "echo said; exit 3"})'),
        tried('tools.write_file({path: "made.txt", content: "by a script"})'),
        tried('tools.apply_patch("*** Begin Patch\\n*** Add File: patched.txt\\n+x\\n*** End Patch")'),
      ].join("\n"));
      expect(out).toContain("Attached to Beta");
      expect(out.slice(out.indexOf("Attached to Beta"))).toContain("Beta\n");
      // As the script is told: there a command's output is plain text, and one that fails throws.
      expect(out).toMatch(/\nrefused: [^\n]*(\n[^\n]*)?said/);
      expect(readFileSync(join(beta.home, "made.txt"), "utf8")).toBe("by a script");
      // The runtime's patch tool has only the session's own disk: refused there, never written to the wrong one.
      expect(out).toMatch(/refused: .*apply_patch works only on Alpha/);
      for (const at of [scratch, beta.home]) expect(existsSync(join(at, "patched.txt"))).toBe(false);
    } finally { await driver.stop(); }
  }, 60_000);

  darwinTest("the clock stands still while a card of the attached environment waits", async () => {
    let shown = 0;
    const phone = await makePhone();
    const { alpha, beta } = await twoComputers(phone, async () => { shown++; await Bun.sleep(2_500); });
    const { driver } = driverOn(alpha);
    try {
      await script(driver, 'await tools.attach_environment({environment_id: "Beta"})');
      const out = await script(driver, 'await tools.write_file({path: "asked.txt", content: "yes"}); text("written")', 1_500);
      expect(shown).toBe(1);
      expect(readFileSync(join(beta.home, "asked.txt"), "utf8")).toBe("yes");
      expect(out).toBe("written");
    } finally { await driver.stop(); }
  }, 60_000);

  darwinTest("the clock stands still while a card waits that one of MOSS's own tools raised as it ran", async () => {
    const { alpha } = await twoComputers();
    const broker = new MossApprovalBroker({ clock: new SystemClock(), levels: () => "ask", localComputer: "Alpha", verify: () => true });
    broker.watch((e) => { if (e.type === "requested") setTimeout(() => void broker.answer(e.card.id, { hash: e.card.hash, optionId: "approve", proof: { via: "device", device: "d_1", at: Date.now(), signature: "s" } } as never, { role: "remote", device: "d_1" } as never), 2_500); });
    const asks = (name: string, wait: () => Promise<unknown>): CoreToolDef => ({ name, description: name, inputSchema: { type: "object", properties: {} }, run: async () => { await wait(); return { text: `${name} done`, isError: false }; } });
    const { driver } = driverOn(alpha, { tools: [
      asks("change_it", async () => { const d = await broker.request({ kind: "tool", session: "b_luna", bot: "luna", origin: "user", computers: ["Alpha"], effect: "execute", fields: { title: { type: "text", text: "Change it" } } } as never); if (!d.allowed) throw new Error(d.by); }),
      asks("just_slow", () => Bun.sleep(2_500)),
    ] });
    try {
      expect(await script(driver, "text(await tools.change_it({}))", 1_500)).toBe("change_it done");
      expect(await script(driver, "text(await tools.just_slow({}))", 1_500)).toContain("time limit");
    } finally { await driver.stop(); }
  }, 60_000);

  test("what a script is told: MOSS's own tools for environments, and no field that names one", async () => {
    const { alpha } = await twoComputers();
    for (const shell of ["attached", "by-folder"] as const) {
      const opened: Options[] = [];
      const { driver } = driverOn(alpha, { shell, opened });
      try {
        await script(driver, "text(1)");
        const note = opened[0]!.execManualNote ?? "";
        expect(note).toContain("No call names an environment in a field");
        for (const tool of ["list_environments", "attach_environment"]) expect(note.includes(tool)).toBe(shell === "attached");
      } finally { await driver.stop(); }
    }
  }, 60_000);
});
