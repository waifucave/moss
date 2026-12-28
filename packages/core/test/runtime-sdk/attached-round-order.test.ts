// In an attached session, each tool call of ONE assistant message acts on the computer the session was attached to at that
// call's place in the message. Proven on the runtime's REAL tool round and its REAL hook path, not on hand-ordered calls:
// `BotSessionDriver` on the embedded runtime (one Worker per session, `describeWithEmbeddedRuntime`), the scripted model
// `winter-test/calls` (`+CALL` lines join one assistant message, `provider/mock.ts` in the runtime), the real tree over
// the fake link (Alpha runs the session; Beta, Delta and an off computer are its peers). The same harness family as
// `bot-bash-exit-code.test.ts` (driver + embedded host + scripted model) with the tree rows of `turn-loop/tree-attached.test.ts`.
//
// What it reads: a log written where the calls arrive. `tree.tools.run` is the driver's door to another computer; each
// call that reaches it is logged with the computer its path or folder names, and a Read waits there as a slow peer
// would (300 ms), so two reads that could overlap would. `attachments.set` logs each attach where it takes effect
// (after the router moved). A call that stays on this computer is run by the runtime's own tool and logs nothing: its
// text (`<file>@<computer>`, each computer's files hold their own name) says where it ran.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BotSessionContext, EffectiveBot } from "../../src/bots/service";
import { botPaths } from "../../src/bots/paths";
import type { TurnControl, TurnInput } from "../../src/contracts/session-host";
import { BotSessionDriver, type BotDriverDeps } from "../../src/runtime-sdk/turn-loop/driver";
import { botPathsJudge } from "../../src/approvals/bot-check";
import { AttachmentBook } from "../../src/tree/computer-tools";
import { Cluster, type TestComputer, until } from "../tree/cluster-support";
import { describeWithEmbeddedRuntime } from "../helpers/embedded-runtime";

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; });

const READ_MS = 300;

/** Every attach and every call that reached another computer, in the order they happened, as plain lines. */
type Log = string[];

/** Remembers where each session is attached, and says so (once the attach has taken effect: `TreeDoor.computerTools`'s
 *  `attached` runs after `router.attach`). */
class LoggedBook extends AttachmentBook {
  readonly #log: Log;
  readonly #nameOf: (device: string) => string;
  constructor(log: Log, nameOf: (device: string) => string) {
    super();
    this.#log = log;
    this.#nameOf = nameOf;
  }
  /** The book keeps the device id; the log says the computer's name. */
  override set(session: string, device: string): void {
    this.#log.push(`${session} attach ${this.#nameOf(device)}`);
    super.set(session, device);
  }
}

/** Alpha, which runs the sessions, Beta and Delta, and the computers named in `off`, paired and then cut off. Every computer's
 *  `proj/<f>` holds `<f>@<its name>`. */
async function world(off: string[] = []) {
  cluster = new Cluster();
  const alpha = await cluster.add("Alpha");
  const beta = await cluster.add("Beta");
  const delta = await cluster.add("Delta");
  const gone: TestComputer[] = [];
  for (const n of off) gone.push(await cluster.add(n));
  alpha.bots.push("luna");
  await cluster.join();
  const all = [alpha, beta, delta, ...gone];
  for (const c of all) await c.node.registry.setLevel(c.name, "automatic", { via: "terminal" });
  await until(() => [beta, delta, ...gone].every((c) => alpha.node.registry.get(c.name)?.level === "automatic"), 5000, "the levels on Alpha");
  for (const c of all) {
    mkdirSync(join(c.home, "proj"), { recursive: true });
    for (const f of ["a", "b", "c", "w", "x", "y", "z"]) writeFileSync(join(c.home, "proj", f), `${f}@${c.name}\n`);
  }
  for (const c of gone) cluster.net.partition(c.device);
  await until(() => gone.every((c) => alpha.node.registry.get(c.name)?.state !== "online"), 5000, "the off environments off on Alpha");
  return { alpha, beta, delta, log: [] as Log };
}

/** A bot session of Alpha's on the embedded runtime and the scripted model, with the tree's deps as the daemon gives them. */
function driverOn(alpha: TestComputer, log: Log, spawn: unknown, sessionId = "b_luna"): BotSessionDriver {
  const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  const ctx: BotSessionContext & { bot: EffectiveBot } = {
    bot, botId: "luna", sessionId, kind: "bot", computer: alpha.name, paths: botPaths(alpha.mossHome, "luna"),
    caller: { kind: "session", sessionId, sessionKind: "bot", bot: "luna" },
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
    mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  };
  mkdirSync(ctx.paths.scratch, { recursive: true });
  mkdirSync(ctx.paths.root, { recursive: true });
  const allow: BotDriverDeps["canUseTool"] = () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> });
  const n = alpha.node;
  const computerOf = (path: string, cwd: string | undefined): string => (/^home\/([^/]+)(?:\/|$)/.exec(path) ?? /^home\/([^/]+)(?:\/|$)/.exec(cwd ?? ""))?.[1] ?? "?";
  return new BotSessionDriver(ctx, {
    home: alpha.mossHome, spawn: spawn as never, canUseTool: allow, sandbox: () => ({ enabled: false }), stopGraceMs: 5_000, log: () => {}, toolHoldMs: 200,
    tree: {
      shell: "attached", attachments: new LoggedBook(log, (device) => n.registry.byDevice(device)?.name ?? device),
      directory: n.peers.directory(), resolve: (p, as) => n.tree.resolve(p, as), names: () => n.registry.list().map((x) => x.name),
      tools: {
        run: async (tool, input, rc) => {
          const given = String((input as { file_path?: unknown } | null)?.file_path ?? "");
          const where = computerOf(given, rc.cwd);
          const shown = given.replace(/^home\/[^/]+\//, "");
          log.push(`${rc.session} ${tool} start ${where} ${shown}`);
          // A slow peer: reads take a while to answer, so reads of one round that could overlap do.
          if (tool === "Read") await Bun.sleep(READ_MS);
          try {
            return await n.tools.run(tool, input, rc);
          } finally {
            log.push(`${rc.session} ${tool} end ${where} ${shown}`);
          }
        },
        transferFiles: (input, rc) => n.tools.transferFiles(input, rc), checkFolder: (f, rc) => n.tools.checkFolder(f, rc),
      },
      deviceOf: (name) => n.registry.get(name)?.device, nameOfDevice: (device) => n.registry.byDevice(device)?.name,
      toTreePath: (computer, real) => n.tree.toTreePath(computer, real),
      toDiskPath: (computer, real) => n.tree.toDiskPath(computer, real),
      judgeHere: (jctx, origin, signal) => botPathsJudge({ request: async () => ({ allowed: true, by: "level" as const }) })(jctx, origin, signal),
    },
  });
}

type Result = { name: string | null; isError: boolean; content: string };
type Call = [tool: string, input: Record<string, unknown>];

/** One user turn whose scripted model answers with ALL the calls in ONE assistant message, then reports each result in order. */
async function oneMessage(driver: BotSessionDriver, calls: readonly Call[]): Promise<Result[]> {
  const text = calls.map(([tool, input], i) => `${i === 0 ? "" : "+"}CALL ${tool} ${JSON.stringify(input)}`).join("\n");
  const control: TurnControl = { origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: () => {} };
  const input: TurnInput = { from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() };
  const end = await driver.turn(input, control);
  expect(end.reason).toBe("end_turn");
  return JSON.parse(end.text ?? "[]") as Result[];
}

const attach = (computer: string): Call => ["attach_environment", { environment_id: computer }];
const read = (file: string): Call => ["Read", { file_path: `proj/${file}` }];
const write = (file: string, content: string): Call => ["Write", { file_path: file, content }];
const wrote = (c: TestComputer, file: string): string | undefined => (existsSync(join(c.home, file)) ? readFileSync(join(c.home, file), "utf8") : undefined);

describeWithEmbeddedRuntime("one assistant message, an attached session: each call acts where the session was attached at its place", (spawn) => {
  test("[attach Beta, Read a, Write b, attach Delta, Read c, Write d]: a and b on Beta only, c and d on Delta only, in this order, no overlap of the two slow reads", async () => {
    if (process.platform === "win32") return;
    const { alpha, beta, delta, log } = await world();
    const driver = driverOn(alpha, log, spawn);
    try {
      const results = await oneMessage(driver, [attach("Beta"), read("a"), write("wrote-b.txt", "b"), attach("Delta"), read("c"), write("wrote-d.txt", "d")]);
      expect(results.map((r) => r.name)).toEqual(["attach_environment", "Read", "Write", "attach_environment", "Read", "Write"]);
      expect(results.map((r) => r.isError)).toEqual([false, false, false, false, false, false]);
      expect(results[0]!.content).toContain("Attached to Beta");
      expect(results[1]!.content).toContain("a@Beta");
      expect(results[3]!.content).toContain("Attached to Delta");
      expect(results[4]!.content).toContain("c@Delta");
      // The order of what happened, on both computers together: each action of one finished before the next began, and the
      // attach to Delta came between the last of Beta's and the first of Delta's.
      expect(log).toEqual([
        "b_luna attach Beta",
        "b_luna Read start Beta proj/a", "b_luna Read end Beta proj/a",
        "b_luna Write start Beta wrote-b.txt", "b_luna Write end Beta wrote-b.txt",
        "b_luna attach Delta",
        "b_luna Read start Delta proj/c", "b_luna Read end Delta proj/c",
        "b_luna Write start Delta wrote-d.txt", "b_luna Write end Delta wrote-d.txt",
      ]);
      // The files, read from the computers: b only on Beta, d only on Delta, nothing on this computer.
      expect(wrote(beta, "wrote-b.txt")).toBe("b");
      expect(wrote(delta, "wrote-d.txt")).toBe("d");
      for (const [c, f] of [[beta, "wrote-d.txt"], [delta, "wrote-b.txt"], [alpha, "wrote-b.txt"], [alpha, "wrote-d.txt"]] as const) expect([c.name, f, wrote(c, f)]).toEqual([c.name, f, undefined]);
    } finally {
      await driver.stop();
    }
  }, 120_000);

  test("[Read x, Read y, attach Delta, Read z, Read w]: x and y on the environment it started on, z and w on Delta", async () => {
    if (process.platform === "win32") return;
    const { alpha, log } = await world();
    const driver = driverOn(alpha, log, spawn);
    try {
      // This computer's own files are named by their real path: a relative one is the runtime's own folder's.
      const results = await oneMessage(driver, [["Read", { file_path: join(alpha.home, "proj", "x") }], ["Read", { file_path: join(alpha.home, "proj", "y") }], attach("Delta"), read("z"), read("w")]);
      expect(results.map((r) => r.name)).toEqual(["Read", "Read", "attach_environment", "Read", "Read"]);
      expect(results.map((r) => r.isError)).toEqual([false, false, false, false, false]);
      expect(results[0]!.content).toContain("x@Alpha");
      expect(results[1]!.content).toContain("y@Alpha");
      expect(results[3]!.content).toContain("z@Delta");
      expect(results[4]!.content).toContain("w@Delta");
      // Nothing reached another computer before the attach, and after it only Delta's (the two reads run together).
      expect(log[0]).toBe("b_luna attach Delta");
      expect(log.slice(1).sort()).toEqual([
        "b_luna Read end Delta proj/w", "b_luna Read end Delta proj/z", "b_luna Read start Delta proj/w", "b_luna Read start Delta proj/z",
      ]);
    } finally {
      await driver.stop();
    }
  }, 120_000);

  test("[attach Beta, Read a, attach Offline, Read b]: the attach to an environment that is off says so and the session is still on Beta, where b goes", async () => {
    if (process.platform === "win32") return;
    const { alpha, log } = await world(["Offline"]);
    const driver = driverOn(alpha, log, spawn);
    try {
      const results = await oneMessage(driver, [attach("Beta"), read("a"), attach("Offline"), read("b")]);
      expect(results.map((r) => r.name)).toEqual(["attach_environment", "Read", "attach_environment", "Read"]);
      expect(results.map((r) => r.isError)).toEqual([false, false, true, false]);
      expect(results[2]!.content).toContain("reason: offline");
      expect(results[2]!.content).toContain("you are still attached to Beta");
      expect(results[1]!.content).toContain("a@Beta");
      expect(results[3]!.content).toContain("b@Beta");
      // The refused attach moved nothing and logged no attach; both reads were Beta's.
      expect(log).toEqual([
        "b_luna attach Beta",
        "b_luna Read start Beta proj/a", "b_luna Read end Beta proj/a",
        "b_luna Read start Beta proj/b", "b_luna Read end Beta proj/b",
      ]);
    } finally {
      await driver.stop();
    }
  }, 120_000);

  test("two sessions in the same moment: A attaches Beta, B attaches Delta, each then reads and writes; each acts only on its own", async () => {
    if (process.platform === "win32") return;
    const { alpha, beta, delta, log } = await world();
    const a = driverOn(alpha, log, spawn, "b_luna_a");
    const b = driverOn(alpha, log, spawn, "b_luna_b");
    try {
      const [ra, rb] = await Promise.all([
        oneMessage(a, [attach("Beta"), read("a"), write("wrote-a.txt", "from A")]),
        oneMessage(b, [attach("Delta"), read("c"), write("wrote-c.txt", "from B")]),
      ]);
      expect(ra.map((r) => r.isError)).toEqual([false, false, false]);
      expect(rb.map((r) => r.isError)).toEqual([false, false, false]);
      expect(ra[1]!.content).toContain("a@Beta");
      expect(rb[1]!.content).toContain("c@Delta");
      // Each session's own line, in its own order: A's calls are all Beta's, B's all Delta's.
      expect(log.filter((l) => l.startsWith("b_luna_a "))).toEqual([
        "b_luna_a attach Beta", "b_luna_a Read start Beta proj/a", "b_luna_a Read end Beta proj/a", "b_luna_a Write start Beta wrote-a.txt", "b_luna_a Write end Beta wrote-a.txt",
      ]);
      expect(log.filter((l) => l.startsWith("b_luna_b "))).toEqual([
        "b_luna_b attach Delta", "b_luna_b Read start Delta proj/c", "b_luna_b Read end Delta proj/c", "b_luna_b Write start Delta wrote-c.txt", "b_luna_b Write end Delta wrote-c.txt",
      ]);
      expect(wrote(beta, "wrote-a.txt")).toBe("from A");
      expect(wrote(delta, "wrote-c.txt")).toBe("from B");
      for (const [c, f] of [[beta, "wrote-c.txt"], [delta, "wrote-a.txt"], [alpha, "wrote-a.txt"], [alpha, "wrote-c.txt"]] as const) expect([c.name, f, wrote(c, f)]).toEqual([c.name, f, undefined]);
    } finally {
      await Promise.all([a.stop(), b.stop()]);
    }
  }, 120_000);

  test("the door a script tool's nested call uses requires attachment to Delta and keeps the calls around it on Beta", async () => {
    if (process.platform === "win32") return;
    const { alpha, log } = await world();
    const driver = driverOn(alpha, log, spawn);
    const sig = new AbortController().signal;
    const via = (file: string, computer?: string) => driver.dispatchRoutedCall({ name: "Read", input: { file_path: `proj/${file}` }, callId: `door-${file}`, ...(computer === undefined ? {} : { environment_id: computer }) }, sig);
    try {
      const attached = await driver.treeHooksForTest().computerTools().find((t) => t.name === "attach_environment")!.run({ environment_id: "Beta" }, { signal: sig });
      expect(attached.isError).toBe(false);
      const [first, own, last] = [await via("a"), await via("c", "Delta"), await via("b")];
      expect((first as { text: string }).text).toContain("a@Beta");
      expect(own).toEqual({ kind: "denied", reason: "That is on Delta. Call attach_environment with Delta first." });
      expect((last as { text: string }).text).toContain("b@Beta");
    } finally {
      await driver.stop();
    }
  }, 120_000);

  test("[attach Beta, Read a, Read b, attach Delta, Read c, Read w]: the reads of each side run on the environment attached when they were made, never across the attach", async () => {
    if (process.platform === "win32") return;
    const { alpha, log } = await world();
    const driver = driverOn(alpha, log, spawn);
    try {
      const results = await oneMessage(driver, [attach("Beta"), read("a"), read("b"), attach("Delta"), read("c"), read("w")]);
      expect(results.map((r) => r.name)).toEqual(["attach_environment", "Read", "Read", "attach_environment", "Read", "Read"]);
      expect(results.map((r) => r.isError)).toEqual([false, false, false, false, false, false]);
      expect([results[1]!.content, results[2]!.content, results[4]!.content, results[5]!.content].map((c) => c.match(/[a-z]@[A-Za-z]+/)?.[0])).toEqual(["a@Beta", "b@Beta", "c@Delta", "w@Delta"]);
      // Each side's reads may run together; none of Beta's after the attach to Delta, none of Delta's before it.
      const cut = log.indexOf("b_luna attach Delta");
      expect(log[0]).toBe("b_luna attach Beta");
      expect(cut).toBe(5);
      expect(log.slice(1, cut).sort()).toEqual(["b_luna Read end Beta proj/a", "b_luna Read end Beta proj/b", "b_luna Read start Beta proj/a", "b_luna Read start Beta proj/b"]);
      expect(log.slice(cut + 1).sort()).toEqual(["b_luna Read end Delta proj/c", "b_luna Read end Delta proj/w", "b_luna Read start Delta proj/c", "b_luna Read start Delta proj/w"]);
    } finally {
      await driver.stop();
    }
  }, 120_000);

  test("reads made together through the door, each with its own environment_id or none: only matching or omitted targets run", async () => {
    if (process.platform === "win32") return;
    const { alpha, log } = await world();
    const driver = driverOn(alpha, log, spawn);
    const sig = new AbortController().signal;
    const via = (file: string, computer?: string) => driver.dispatchRoutedCall({ name: "Read", input: { file_path: `proj/${file}` }, callId: `door-${file}`, ...(computer === undefined ? {} : { environment_id: computer }) }, sig);
    try {
      const attached = await driver.treeHooksForTest().computerTools().find((t) => t.name === "attach_environment")!.run({ environment_id: "Beta" }, { signal: sig });
      expect(attached.isError).toBe(false);
      const [onDelta, onAttached, onBeta, onDeltaToo] = await Promise.all([via("c", "Delta"), via("a"), via("b", "Beta"), via("w", "Delta")]);
      for (const result of [onDelta, onDeltaToo]) expect(result).toEqual({ kind: "denied", reason: "That is on Delta. Call attach_environment with Delta first." });
      expect([onAttached, onBeta].map((o) => (o as { text?: string }).text?.match(/[a-z]@[A-Za-z]+/)?.[0])).toEqual(["a@Beta", "b@Beta"]);
      expect(log.filter((l) => l.includes(" Read ")).map((l) => l.replace(/^\S+ /, "")).sort()).toEqual([
        "Read end Beta proj/a", "Read end Beta proj/b",
        "Read start Beta proj/a", "Read start Beta proj/b",
      ]);
      // The per-call ids moved nothing: the session is still attached to Beta.
      expect(((await via("x")) as { text?: string }).text).toContain("x@Beta");
    } finally {
      await driver.stop();
    }
  }, 120_000);
});
