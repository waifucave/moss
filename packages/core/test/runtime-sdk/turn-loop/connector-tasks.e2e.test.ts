// A connector's long work on a real engine: MOSS's own bot calls it (the runtime's scripted model makes the call the message names), hears
// at once that it runs, the engine stops and starts again in between, the server's question is answered as one of the session's, and the
// end reaches the bot as a turn of its own. The server is made up and runs on this computer; dummy values.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, type Card, type WritableSocket } from "@waifucave/moss-protocol";
import { readAgentRecord } from "../../../src/agents/records";
import { FileSecretStore } from "../../../src/auth/secret-store";
import { startDaemon, type RunningDaemon } from "../../../src/daemon";
import { MemoryNetwork } from "../../../src/links/memory-wire";
import { KeychainValues, memoryVault, MossSecretStore } from "../../../src/secrets/moss-secret-store";
import { startCurrentServer, type CurrentServer } from "../../fixtures/current-mcp-server";
import { describeWithEmbeddedRuntime } from "../../helpers/embedded-runtime";

type Wire = { id?: number | string; method?: string; params?: Record<string, any>; result?: any; error?: { message: string } };
async function windowOf(path: string, token: string) {
  const decoder = new LineDecoder();
  const pending = new Map<number, (m: Wire) => void>();
  let next = 1;
  const socket = await Bun.connect({ unix: path, socket: {
    data(_s, chunk) {
      for (const l of decoder.push(chunk)) {
        const m = JSON.parse(l) as Wire;
        if (m.method === undefined && typeof m.id === "number") { pending.get(m.id)?.(m); pending.delete(m.id); }
        else if (m.id !== undefined) writer.enqueue(encodeLine({ jsonrpc: "2.0", id: m.id, result: { ok: true } }));
      }
    },
    drain() { writer.onDrain(); },
  } });
  const writer = new ConnWriter(socket as unknown as WritableSocket);
  const request = async (method: string, params: unknown = {}): Promise<any> => {
    const id = next++;
    writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
    const m = await new Promise<Wire>((resolve) => pending.set(id, resolve));
    if (m.error) throw new Error(`${method}: ${m.error.message}`);
    return m.result;
  };
  await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token, clientName: "MOSS", surface: "moss", features: [] });
  return { request, close: () => socket.end() };
}
async function until<T>(what: string, fn: () => T | undefined | false | Promise<T | undefined | false>, ms = 45_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(50);
  }
}

describeWithEmbeddedRuntime("a connector's long work, on the engine", () => {
  let server: CurrentServer, daemon: RunningDaemon, app: Awaited<ReturnType<typeof windowOf>>;
  let root = "", home = "", session = "";
  const path = process.env.PATH;
  let start: () => Promise<void>;
  const TOOL = "mcp__mcp-localhost-localhost__slow";

  beforeAll(async () => {
    if (process.platform !== "win32") process.env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
    server = startCurrentServer();
    root = realpathSync(mkdtempSync(join(tmpdir(), "moss-connector-work-")));
    home = join(root, "Studio");
    mkdirSync(join(root, "Studio-user", "work"), { recursive: true });
    const net = new MemoryNetwork();
    const contractSecrets = new MossSecretStore({ home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });
    start = async () => {
      daemon = await startDaemon({
        home, secrets: new FileSecretStore(join(root, "secrets.json")), contractSecrets, agentProvider: null, appPeer: "none",
        links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio", os: "macos" } },
        parts: { userHome: join(root, "Studio-user") },
      });
      await daemon.mossParts.ready;
    };
    await start();
    await daemon.stop();
    const record = join(home, "bots", "alpha", "bot.json");
    writeFileSync(record, JSON.stringify({ ...(JSON.parse(readFileSync(record, "utf8")) as object), model: "winter-test/calls" }));
    await start();
    app = await windowOf(daemon.socketPath, readFileSync(join(home, "run", "app.token"), "utf8"));
    session = await until("MOSS's own bot", async () => ((await app.request("bot.records").catch(() => ({ bots: [] }))) as { bots: { mainSession: string }[] }).bots[0]?.mainSession);
    await app.request("plugin.install", { source: { from: "wrap", kind: "mcp-url", value: server.url } });
    const card = await until("its card", async () => ((await app.request("card.list")) as { cards: Card[] }).cards.find((c) => c.kind === "plugin-ok"));
    const broker = daemon.mossParts.broker()!;
    expect(await broker.answer(card.id, { optionId: card.options.find((o) => o.kind === "approve")!.id, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: Date.now() } }, { role: "app" } as never)).toBe("accepted");
    await until("its tools", () => server.seen.some((s) => s.method === "tools/list"));
  }, 120_000);
  afterAll(async () => { app?.close(); await daemon?.stop(); server?.close(); process.env.PATH = path; rmSync(root, { recursive: true, force: true }); });

  const log = () => daemon.mossParts.bots()!.host.history(session);
  let turn = 0;
  /** Says it and waits for the end of the turn that took this message. Not for the next end in the log: a session is idle before its last turn's end is
   *  written and told of, and that one would be taken for this message's; the next message would then interrupt it. */
  const say = async (tool: string, input: unknown = {}) => {
    const clientMessageId = `m${++turn}`;
    await app.request("session.send", { id: session, message: { text: `CALL ${tool} ${JSON.stringify(input)}`, clientMessageId } });
    await until(`the end of ${clientMessageId}'s turn`, () => {
      const said = log().find((r) => r.type === "input" && r.input.from === "user" && r.input.clientMessageId === clientMessageId);
      const began = said && log().find((r) => r.type === "turn_started" && r.seq > said.seq);
      return began !== undefined && log().some((r) => r.type === "turn_ended" && r.seq > began.seq);
    });
  };
  const kept = () => JSON.parse(readFileSync(join(home, "run", "connector-tasks.json"), "utf8")) as { tasks: unknown[] };

  test("the bot goes on at once; over a restart the work is still there; its question and its end reach the session", async () => {
    // The server was asked for its tools; the engine has them a moment later.
    await until("its tools at the engine", async () => app.request("tool.setPermission", { server: "mcp-localhost-localhost", tool: "slow", permission: "allow" }).then(() => true, () => undefined));
    await say("Glossary", { load: TOOL });
    await say(TOOL);
    expect(JSON.stringify(log())).toContain("works on this in the background as task connector-");
    const task = [...server.tasks.keys()][0]!;
    expect(kept().tasks).toHaveLength(1);
    const listed = async () => ((await app.request("session.tasks", { id: session })) as { tasks: { connector?: boolean; state: string; note?: string; canStop: boolean }[] }).tasks.filter((t) => t.connector);
    expect(await listed()).toMatchObject([{ state: "running", canStop: true }]);

    app.close();
    await daemon.stop();
    await start();
    app = await windowOf(daemon.socketPath, readFileSync(join(home, "run", "app.token"), "utf8"));
    server.tasks.set(task, { status: "input_required", statusMessage: "Waits for a size", inputRequests: { size: { method: "elicitation/create", params: { mode: "form", message: "Which size?", requestedSchema: { type: "object", properties: { size: { type: "string", enum: ["small", "large"] } }, required: ["size"] } } } } });
    const question = await until("its question", () => daemon.mossParts.bots()!.host.openQuestions(session)[0] as { callId: string; questions: { question: string }[] } | undefined);
    expect(await listed()).toMatchObject([{ state: "running", note: "Waits for a size" }]);
    await app.request("session.answer", { id: session, callId: question.callId, answers: { [question.questions[0]!.question]: "large" } });
    await until("the answer there", () => server.updates.length === 1);
    expect(server.updates).toEqual([{ size: { action: "accept", content: { size: "large" } } }]);

    server.tasks.set(task, { status: "completed", result: { content: [{ type: "text", text: "The large one is ready." }] } });
    await until("its end", () => log().some((r) => r.type === "input" && (r.input as { from: string; text?: string }).from === "task" && (r.input as { text: string }).text.includes("The large one is ready.")));
    await until("let go", () => existsSync(join(home, "run", "connector-tasks.json")) && kept().tasks.length === 0);
    expect(JSON.stringify(log())).not.toContain(task);

    // Another one, stopped by the person: the server is asked to stop, and the bot hears it. (The end began a turn of its own, which a message would interrupt.)
    const host = daemon.mossParts.bots()!.host, atRest = () => until("the bot at rest", () => host.turnOrigin(session) === undefined && host.get(session)?.status === "idle");
    await atRest();
    await say("Glossary", { load: TOOL });
    await say(TOOL);
    const second = await until("the second one", async () => ((await app.request("session.tasks", { id: session })) as { tasks: { id: string; connector?: boolean; state: string }[] }).tasks.find((t) => t.connector && t.state === "running"));
    expect(await app.request("session.stopTask", { id: session, task: second.id })).toEqual({ stopped: 1 });
    await until("asked to stop", () => server.cancelled.length === 1);
    await until("the bot told", () => log().some((r) => r.type === "input" && JSON.stringify(r.input).includes("The person stopped it.")));
    expect(await app.request("session.stopTask", { id: session, task: "a command of its own" }).catch((err: Error) => err.message)).toBe("session.stopTask: There is nothing to stop.");
    await atRest();
  }, 150_000);

  // A bot's work over a restart is the row above. A coding session's: nobody writes in it after the start.
  for (const at of ["at rest", "at work"] as const) {
    test(`a coding session ${at} when MOSS starts again: its connector's work goes on, and its end reaches it`, async () => {
      const host = () => daemon.mossParts.bots()!.host;
      const ends = (id: string) => host().history(id).filter((r) => r.type === "turn_ended").length;
      const cancelled = server.cancelled.length, had = new Set(server.tasks.keys());
      const call = (tool: string, input: unknown) => `CALL ${tool} ${JSON.stringify(input)}`;
      const id = (await app.request("agent.start", { backend: "moss-code", computer: "Studio", root: "home/Studio/work", model: "winter-test/calls", prompt: call("Glossary", { load: TOOL.slice(5) }), clientMessageId: `c-${at}-1` })).session as string;
      const send = (text: string, n: number) => app.request("session.send", { id, message: { text, clientMessageId: `c-${at}-${n}` } });
      await until("its first turn", () => ends(id) >= 1);
      // Its tools come through MOSS's own server, whose name is the session's.
      await send(call(`mcp__${readAgentRecord(home, id)!.bridge}__${TOOL.slice(5)}`, {}), 2);
      await until("its second turn", () => ends(id) >= 2);
      const task = [...server.tasks.keys()].find((t) => !had.has(t))!;
      expect(task).toBeDefined();
      if (at === "at work") {
        await send(call("AskUserQuestion", { questions: [{ question: "Which one?", header: "One", multiSelect: false, options: [{ label: "A", description: "a" }, { label: "B", description: "b" }] }] }), 3);
        await until("it asks and waits", () => host().get(id)?.status === "prompting" && host().openQuestions(id).length === 1);
      }

      app.close();
      await daemon.stop();
      await start();
      app = await windowOf(daemon.socketPath, readFileSync(join(home, "run", "app.token"), "utf8"));
      expect(["idle", "ready"]).toContain(host().get(id)!.status);
      const looks = () => server.seen.filter((q) => q.method === "tasks/get").length;
      const before = looks();
      await until("looked at after the start", () => looks() > before + 1);
      expect(server.cancelled).toHaveLength(cancelled);
      expect(kept().tasks).toHaveLength(1);

      server.tasks.set(task, { status: "completed", result: { content: [{ type: "text", text: `Ready, ${at}.` }] } });
      await until("its end", () => host().history(id).some((r) => r.type === "input" && (r.input as { from: string }).from === "task" && JSON.stringify(r.input).includes(`Ready, ${at}.`)));
      await until("let go", () => kept().tasks.length === 0);
      await until("at rest", () => host().get(id)?.status === "idle");
    }, 150_000);
  }
});
