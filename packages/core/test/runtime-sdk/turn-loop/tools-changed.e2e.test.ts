// A tool that a plugin offers only once the person did something (typed its key, signed in, switched a setting on), on a real engine: MOSS's window
// makes the ordinary call, and the tool is there without a restart; taken back, it is gone. The plugin is made up, runs in a process of its own as any
// does, and looks at its setting and its sign-in each time it is asked for its tools; the key goes to a program beside it. Dummy values.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, type Card, type WritableSocket } from "@waifucave/moss-protocol";
import { FileSecretStore } from "../../../src/auth/secret-store";
import { startDaemon, type RunningDaemon } from "../../../src/daemon";
import { MemoryNetwork } from "../../../src/links/memory-wire";
import { KeychainValues, memoryVault, MossSecretStore } from "../../../src/secrets/moss-secret-store";
import { describeWithEmbeddedRuntime } from "../../helpers/embedded-runtime";

type Wire = { id?: number; method?: string; result?: any; error?: { message: string } };

/** MOSS's window: its hello and its requests. */
async function windowOf(path: string, token: string) {
  const decoder = new LineDecoder(), pending = new Map<number, (m: Wire) => void>();
  let next = 1;
  const socket = await Bun.connect({ unix: path, socket: {
    data(_s, chunk) {
      for (const l of decoder.push(chunk)) {
        const m = JSON.parse(l) as Wire;
        if (m.method === undefined && typeof m.id === "number") { pending.get(m.id)?.(m); pending.delete(m.id); }
        else if (typeof m.id === "number") writer.enqueue(encodeLine({ jsonrpc: "2.0", id: m.id, result: { ok: true } }));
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

const HOST = `
const said = async (f) => { try { return await f(); } catch { return undefined; } };
export const mcp = {
  letters: async (transport, api) => {
    transport.onmessage = async (m) => {
      if (m.id === undefined) return;
      if (m.method === "tools/list") console.error("asked for its tools");
      if (m.method === "tools/list" && await said(() => api.settings.get("silent"))) return;
      const tool = (name) => ({ name, description: name + "s a letter.", inputSchema: { type: "object", properties: {} } });
      const tools = [tool("Look")];
      if (await said(() => api.settings.get("sending"))) tools.push(tool("Send"));
      if (await said(() => api.secrets.get("account"))) tools.push(tool("Fetch"));
      const result = m.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "letters", version: "1.0.0" } }
        : m.method === "tools/list" ? { tools } : { content: [{ type: "text", text: "done" }] };
      void transport.send({ jsonrpc: "2.0", id: m.id, result });
    };
    await transport.start();
  },
};
`;

/** A program of the plugin's folder, which can't work without the key it is started with. */
const STAMP = `
if (!process.env.STAMP) process.exit(1);
let rest = "";
process.stdin.on("data", (d) => { rest += d; for (let i; (i = rest.indexOf("\\n")) >= 0; rest = rest.slice(i + 1)) {
  const m = JSON.parse(rest.slice(0, i));
  if (m.id === undefined) continue;
  const result = m.method === "initialize" ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stamp", version: "1.0.0" } }
    : m.method === "tools/list" ? { tools: [{ name: "Stamp", description: "Stamps a letter.", inputSchema: { type: "object", properties: {} } }] } : { content: [{ type: "text", text: "done" }] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n");
} });
`;

describeWithEmbeddedRuntime("a plugin's tools by what the person did", () => {
  let daemon: RunningDaemon, app: Awaited<ReturnType<typeof windowOf>>, start: () => Promise<void>, root = "";
  const path = process.env.PATH;

  beforeAll(async () => {
    if (process.platform !== "win32") process.env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
    root = realpathSync(mkdtempSync(join(tmpdir(), "moss-tools-changed-")));
    const home = join(root, "Studio"), net = new MemoryNetwork(), plugin = join(root, "letters");
    const contractSecrets = new MossSecretStore({ home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });
    mkdirSync(join(plugin, "host"), { recursive: true });
    writeFileSync(join(plugin, "moss.json"), JSON.stringify({
      manifest: 1, id: "letters", name: "Letters", engines: { moss: "^1.0.0" }, host: { entry: "host/index.js", process: "own" },
      settings: { sending: { type: "boolean", title: { en: "Send letters" }, default: false }, silent: { type: "boolean", title: { en: "Answers nothing" }, default: false }, stamp: { type: "secret", title: { en: "Stamp" } } },
      auth: [{ method: "api-key", secret: "account" }],
      contributes: { mcpServers: { letters: { type: "host", tools: { "*": "preload" } }, stamp: { type: "stdio", command: "bun", args: ["${plugin}/stamp.js"], env: { STAMP: "${secret:stamp}" }, tools: { "*": "preload" } } } },
    }));
    writeFileSync(join(plugin, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(plugin, "host", "index.js"), HOST);
    writeFileSync(join(plugin, "stamp.js"), STAMP);
    start = async () => {
      daemon = await startDaemon({
        home, secrets: new FileSecretStore(join(root, "secrets.json")), contractSecrets, agentProvider: null, appPeer: "none",
        links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio", os: "macos" } },
        parts: { userHome: join(root, "Studio-user") },
      });
      await daemon.mossParts.ready;
      app = await windowOf(daemon.socketPath, readFileSync(join(home, "run", "app.token"), "utf8"));
    };
    await start();
    await app.request("plugin.install", { source: { from: "folder", path: plugin } });
    const broker = daemon.mossParts.broker()!;
    const card = await until("its card", async () => ((await app.request("card.list")) as { cards: Card[] }).cards[0]);
    expect(await broker.answer(card.id, { optionId: card.options.find((o) => o.kind === "approve")!.id, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: Date.now() }, children: (card.children ?? []).filter((c) => c.checked).map((c) => c.id) }, { role: "app" })).toBe("accepted");
  }, 120_000);
  afterAll(async () => { app?.close(); await daemon?.stop(); process.env.PATH = path; rmSync(root, { recursive: true, force: true }); });

  const tools = async (): Promise<string> => ((await app.request("tool.permissions")) as { plugins: { pluginId: string; tools: { name: string }[] }[] }).plugins.filter((p) => p.pluginId === "letters").flatMap((p) => p.tools.map((t) => t.name)).sort().join(" ");
  const are = (now: string) => until(`the tools to be ${now}`, async () => { last = await tools(); return last === now; }, 15_000).catch((e: Error) => { throw new Error(`${e.message}: they are ${last}`); });
  let last = "";
  const set = async (key: string, value: unknown) => { expect(await app.request("plugin.settings.set", { id: "letters", key, value })).toMatchObject({ applied: true }); };

  const each = async () => {
    await are("Look");
    await set("sending", true);
    await are("Look Send");
    await set("stamp", "dummy-stamp");
    await are("Look Send Stamp");
    await app.request("plugin.auth.signIn", { id: "letters", index: 0, key: "dummy-account-key" });
    await are("Fetch Look Send Stamp");
    await app.request("plugin.auth.signOut", { id: "letters", index: 0 });
    await are("Look Send Stamp");
    await set("stamp", null);
    await are("Look Send");
    await set("sending", false);
    await are("Look");
  };

  test("a setting, a key and a sign-in: each one's tool is there at once, and gone once it is taken back", each, 120_000);

  test("the same after a new start, where the plugin rests and is listed by what it last said", async () => {
    const log = join(root, "Studio", "logs", "plugins", "letters.log"), kept = join(root, "Studio", "run", "plugins", "kept-listings.json");
    const asked = () => readFileSync(log, "utf8").split("asked for its tools").length;
    await until("what it last said to be written", () => readFileSync(kept, "utf8").includes("Looks a letter.") && !readFileSync(kept, "utf8").includes("Sends a letter."));
    app.close();
    await daemon.stop();
    const before = asked();
    // (MOSS's own bot on the runtime's scripted model, for the messages below.)
    const record = join(root, "Studio", "bots", "alpha", "bot.json");
    writeFileSync(record, JSON.stringify({ ...(JSON.parse(readFileSync(record, "utf8")) as object), model: "winter-test/calls" }));
    await start();
    await are("Look");
    await Bun.sleep(1_000);
    expect(asked()).toBe(before);
    await each();
    expect(asked()).toBeGreaterThan(before);
  }, 120_000);

  test("a plugin asked anew that never answers: the person's message goes on after a few seconds, the agent is told, and the next one isn't held", async () => {
    const session = await until("MOSS's own bot", async () => ((await app.request("bot.records").catch(() => ({ bots: [] }))) as { bots: { mainSession: string }[] }).bots[0]?.mainSession);
    let sent = 0;
    const say = async (): Promise<number> => {
      const ends = () => daemon.mossParts.bots()!.host.history(session).filter((r) => r.type === "turn_ended").length;
      const before = ends(), from = performance.now();
      await app.request("session.send", { id: session, message: { text: `CALL Glossary ${JSON.stringify({ load: "Suggest" })}`, clientMessageId: `m${++sent}` } });
      await until(`turn ${sent}`, () => ends() > before);
      return (performance.now() - from) / 1000;
    };
    await say();
    await set("silent", true);
    const first = await say(), second = await say();
    console.log(`[row] the message after the change took ${first.toFixed(1)} s, the next ${second.toFixed(1)} s`);
    expect(first).toBeGreaterThan(4);
    expect(first).toBeLessThan(20);
    expect(second).toBeLessThan(4);
    expect(await tools()).toBe("Look");
    const told = [...new Bun.Glob("**/*.jsonl").scanSync({ cwd: join(root, "Studio"), dot: true })].filter((f) => readFileSync(join(root, "Studio", f), "utf8").includes("Asked for their tools again after a change, no answer yet: Letters."));
    expect(told.length).toBeGreaterThan(0);
  }, 120_000);
});
