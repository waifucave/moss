// What a bot is told back, end to end: a real engine, MOSS's own bot on the runtime's scripted model, and a plugin whose server waits for a token the
// person hasn't given. The tools say that it waits, and a refusal of the engine's says why. What a real model makes of the words is not tested here.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, type Card, type WritableSocket } from "@waifucave/moss-protocol";
import { FileSecretStore } from "../../src/auth/secret-store";
import { startDaemon, type RunningDaemon } from "../../src/daemon";
import { MemoryNetwork } from "../../src/links/memory-wire";
import { KeychainValues, memoryVault, MossSecretStore } from "../../src/secrets/moss-secret-store";
import { describeWithEmbeddedRuntime } from "../helpers/embedded-runtime";

/** What MOSS's real window subscribes to, so an event it wouldn't hear fails here. */
const { MOSS_EVENT_AREAS } = (await import(join(import.meta.dir, "../../../..", "apps/moss/src/main/engine.ts"))) as { MOSS_EVENT_AREAS: readonly string[] };

type Wire = { id?: number; method?: string; params?: { type?: string; ids?: string[] } & Record<string, unknown>; result?: any; error?: { message: string } };

/** MOSS's window: its hello, its requests, the events it hears and what the engine asks of it. */
async function windowOf(path: string, token: string) {
  const decoder = new LineDecoder();
  const pending = new Map<number, (m: Wire) => void>();
  const events: { type?: string; ids?: string[] }[] = [];
  const menu = { on: true };
  const window = { silent: false };
  let next = 1;
  const socket = await Bun.connect({ unix: path, socket: {
    data(_s, chunk) {
      for (const l of decoder.push(chunk)) {
        const m = JSON.parse(l) as Wire;
        if (m.method === undefined && typeof m.id === "number") { pending.get(m.id)?.(m); pending.delete(m.id); }
        else if (m.method === "app.windowSettings") {
          const set = (m.params as { set?: { id: string; value: unknown } }).set;
          // A window that is busy: it takes the change and answers nothing.
          if (set !== undefined && window.silent) continue;
          if (set?.id === "window.menuBar") menu.on = set.value as boolean;
          writer.enqueue(encodeLine({ jsonrpc: "2.0", id: m.id, result: { settings: [{ id: "window.menuBar", title: "Show bot in menu bar", kind: "toggle", value: menu.on }] } }));
        } else if (typeof m.id === "number") writer.enqueue(encodeLine({ jsonrpc: "2.0", id: m.id, result: { ok: true } }));
        else if (m.params?.type !== undefined) events.push(m.params);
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
  await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token, clientName: "MOSS", surface: "moss", features: ["app.windowSettings"] });
  await request("events.subscribe", { areas: MOSS_EVENT_AREAS });
  return { request, events, menu, window, close: () => socket.end() };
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

describeWithEmbeddedRuntime("what a bot is told back", () => {
  let daemon: RunningDaemon;
  let app: Awaited<ReturnType<typeof windowOf>>;
  let session = "", turn = 0, root = "";
  const path = process.env.PATH;
  beforeAll(async () => {
    if (process.platform !== "win32") process.env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
    root = realpathSync(mkdtempSync(join(tmpdir(), "moss-walk-")));
    const net = new MemoryNetwork();
    const home = join(root, "Studio");
    const contractSecrets = new MossSecretStore({ home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });
    const start = async (): Promise<RunningDaemon> => {
      const d = await startDaemon({ home, secrets: new FileSecretStore(join(root, "secrets.json")), contractSecrets, agentProvider: null, appPeer: "none",
        links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio", os: "macos" } },
        parts: { userHome: join(root, "Studio-user") } });
      await d.mossParts.ready;
      return d;
    };
    await (await start()).stop();
    const record = join(home, "bots", "alpha", "bot.json");
    writeFileSync(record, JSON.stringify({ ...(JSON.parse(readFileSync(record, "utf8")) as object), model: "winter-test/calls" }));
    const plugin = join(root, "tracker");
    mkdirSync(plugin);
    writeFileSync(join(plugin, "moss.json"), JSON.stringify({ manifest: 1, id: "tracker", name: "Tracker", description: "Your issues", engines: { moss: "^1.0.0" },
      settings: { token: { type: "secret", title: { en: "Token" } } },
      contributes: { mcpServers: { tracker: { type: "stdio", command: process.execPath, args: ["${plugin}/server.js"], env: { TOKEN: "${secret:token}" } } } } }));
    writeFileSync(join(plugin, "server.js"), "");
    daemon = await start();
    app = await windowOf(daemon.socketPath, readFileSync(join(home, "run", "app.token"), "utf8"));
    session = await until("MOSS's own bot", async () => ((await app.request("bot.records").catch(() => ({ bots: [] }))) as { bots: { mainSession: string; madeBy: { kind: string } }[] }).bots.find((b) => b.madeBy.kind === "default")?.mainSession);
    await app.request("plugin.install", { source: { from: "folder", path: plugin } });
    await yes();
    await until("the plugin on", async () => ((await app.request("plugin.list")) as { plugins: { id: string; enabled?: boolean }[] }).plugins.find((x) => x.id === "tracker")?.enabled === true);
  }, 120_000);
  afterAll(async () => { app?.close(); await daemon?.stop(); process.env.PATH = path; });
  async function yes(): Promise<void> {
    const broker = daemon.mossParts.broker()!;
    const card = await until("the card", async () => ((await app.request("card.list")) as { cards: Card[] }).cards[0]);
    await broker.answer(card.id, { optionId: card.options.find((o) => o.kind === "approve")!.id, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: Date.now() } }, { role: "app" } as never);
  }
  async function say(tool: string, input: unknown): Promise<string> {
    const host = () => daemon.mossParts.bots()!.host;
    const before = host().history(session).filter((r) => r.type === "turn_ended").length, from = host().history(session).length;
    await app.request("session.send", { id: session, message: { text: `CALL ${tool} ${JSON.stringify(input)}`, clientMessageId: `m${++turn}` } });
    await until(`turn ${turn}`, () => host().history(session).filter((r) => r.type === "turn_ended")[before], 30_000);
    const out = host().history(session).slice(from).flatMap((r) => (r.type === "driver" && r.event.type === "tool_result" ? [`${(r.event as any).isError ? "ERR " : ""}${String((r.event as any).output ?? JSON.stringify(r.event))}`] : [])).join("\n");
    return out;
  }
  test("a plugin that waits for a token is said to wait, by the field's title", async () => {
    const waits = "Tracker waits for the person to set Token under Settings, Plugins, Tracker: what needs it comes once they have.";
    expect(await say("SettingsAction", { action: "plugin.list", params: {} })).toContain(waits);
    expect(await say("Glossary", { load: "tracker" })).toContain(waits);
    expect(await say("Glossary", { query: "tracker issues" })).toContain("tracker (plugin): Tracker waits for the person");
  }, 120_000);
  test("a window setting nobody answered for isn't said to be refused: it may be set", async () => {
    app.window.silent = true;
    try {
      expect(await say("SettingsSet", { id: "window.menuBar", value: !app.menu.on })).toBe("ERR It may have been done: MOSS's window didn't answer, so the setting may or may not be changed.");
    } finally { app.window.silent = false; }
  }, 120_000);
  test("a refusal says why, and what the action takes", async () => {
    expect(await say("SettingsAction", { action: "plugin.setEnabled", params: { id: "nothing-here", enabled: true } })).toBe("ERR Not done: nothing-here isn't installed");
    expect(await say("SettingsAction", { action: "plugin.auth.list", params: {} })).toStartWith("ERR No change made. Check params. plugin.auth.list takes: id");
  }, 120_000);
});
