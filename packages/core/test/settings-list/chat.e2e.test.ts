// Settings changed from a chat, end to end: a real engine with MOSS's own bot on the embedded runtime. The person's message starts a
// real turn, the model (the runtime's scripted one, which makes the call the message names) uses MOSS's settings tool, and the app's
// connection, standing for an open Settings page, hears the change and reads the new value; then it is changed back. One row per kind of
// setting. What a real model makes of plain words is not tested here.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, type Card, type WritableSocket } from "@waifucave/moss-protocol";
import { FileSecretStore } from "../../src/auth/secret-store";
import { startDaemon, type RunningDaemon } from "../../src/daemon";
import { MemoryNetwork } from "../../src/links/memory-wire";
import { routineFilePath } from "../../src/routines/engine";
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
  let next = 1;
  const socket = await Bun.connect({ unix: path, socket: {
    data(_s, chunk) {
      for (const l of decoder.push(chunk)) {
        const m = JSON.parse(l) as Wire;
        if (m.method === undefined && typeof m.id === "number") { pending.get(m.id)?.(m); pending.delete(m.id); }
        else if (m.method === "app.windowSettings") {
          const set = (m.params as { set?: { id: string; value: unknown } }).set;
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
  return { request, events, menu, close: () => socket.end() };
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

describeWithEmbeddedRuntime("a setting changed from a chat", () => {
  let daemon: RunningDaemon;
  let app: Awaited<ReturnType<typeof windowOf>>;
  let session = "";
  let turn = 0;
  const path = process.env.PATH;

  beforeAll(async () => {
    // The system's own folders: a bot's shell is drawn from the PATH, and the one this run was started with is no part of the test.
    if (process.platform !== "win32") process.env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-chat-settings-")));
    const net = new MemoryNetwork();
    const home = join(root, "Studio");
    // One device over both starts.
    const contractSecrets = new MossSecretStore({ home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });
    const start = async (): Promise<RunningDaemon> => {
      const d = await startDaemon({
        home, secrets: new FileSecretStore(join(root, "secrets.json")), contractSecrets, agentProvider: null, appPeer: "none",
        links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio", os: "macos" } },
        parts: { userHome: join(root, "Studio-user") },
      });
      await d.mossParts.ready;
      return d;
    };
    // The first start makes MOSS's own bot; its record then names the runtime's scripted model, which no provider plugin offers.
    await (await start()).stop();
    const record = join(home, "bots", "alpha", "bot.json");
    writeFileSync(record, JSON.stringify({ ...(JSON.parse(readFileSync(record, "utf8")) as object), model: "winter-test/calls" }));
    // A routine of its own, and a plugin with a field and a tool, as a person has them.
    const routine = routineFilePath(home, "alpha", "morning");
    mkdirSync(dirname(routine), { recursive: true });
    writeFileSync(routine, "---\nid: r_morning\nname: Morning\ntriggers:\n  - schedule: 0 9 * * *\n---\nSay good morning.\n");
    const plugin = join(root, "notes");
    mkdirSync(plugin);
    writeFileSync(join(plugin, "moss.json"), JSON.stringify({
      manifest: 1, id: "notes", name: "Notes", engines: { moss: "^1.0.0" }, settings: { lines: { type: "number", title: { en: "Lines" }, default: 3, min: 1 } },
      contributes: { mcpServers: { notes: { type: "stdio", command: process.execPath, args: ["${plugin}/server.js"], tools: { Look: "preload" } } } },
    }));
    writeFileSync(join(plugin, "server.js"), `let rest = "";
process.stdin.on("data", (d) => { rest += d; for (let i; (i = rest.indexOf("\\n")) >= 0; rest = rest.slice(i + 1)) { const m = JSON.parse(rest.slice(0, i)); if (m.id === undefined) continue;
  const result = m.method === "initialize" ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "notes", version: "1.0.0" } } : m.method === "tools/list" ? { tools: [{ name: "Look", description: "Looks.", inputSchema: { type: "object" } }] } : {};
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }) + "\\n"); } });
`);
    daemon = await start();
    app = await windowOf(daemon.socketPath, readFileSync(join(root, "Studio", "run", "app.token"), "utf8"));
    session = await until("MOSS's own bot", async () => ((await app.request("bot.records").catch(() => ({ bots: [] }))) as { bots: { mainSession: string; madeBy: { kind: string } }[] }).bots.find((b) => b.madeBy.kind === "default")?.mainSession);
    await app.request("plugin.install", { source: { from: "folder", path: plugin } });
    await yes();
    await until("the plugin on", async () => ((await app.request("plugin.list")) as { plugins: { id: string; enabled?: boolean }[] }).plugins.find((x) => x.id === "notes")?.enabled === true);
  }, 120_000);
  afterAll(async () => { app?.close(); await daemon?.stop(); process.env.PATH = path; });

  /** The person's yes on the one card that waits (with this title), as its sealed frame gives it. */
  async function yes(title?: string): Promise<void> {
    const broker = daemon.mossParts.broker()!;
    const card = await until("the card", async () => ((await app.request("card.list")) as { cards: Card[] }).cards.find((c) => title === undefined || (c.fields.title as { text?: string } | undefined)?.text === title));
    const answered = await broker.answer(card.id, { optionId: card.options.find((o) => o.kind === "approve")!.id, hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: Date.now() } }, { role: "app" } as never);
    expect(answered).toBe("accepted");
  }

  /** One message to MOSS, and what its tool answered. */
  async function say(tool: string, input: unknown): Promise<string> {
    const before = daemon.mossParts.bots()!.host.history(session).filter((r) => r.type === "turn_ended").length;
    await app.request("session.send", { id: session, message: { text: `CALL ${tool} ${JSON.stringify(input)}`, clientMessageId: `m${++turn}` } });
    const end = await until(`turn ${turn}`, () => daemon.mossParts.bots()!.host.history(session).filter((r) => r.type === "turn_ended")[before]);
    const log = daemon.mossParts.bots()!.host.history(session);
    return JSON.stringify(log.filter((r) => r.type === "driver" && r.event.type === "tool_result" && r.seq < end.seq && r.seq > (log.findLast((x) => x.type === "turn_started" && x.seq < end.seq)?.seq ?? 0)));
  }
  const value = async (id: string): Promise<unknown> => ((await app.request("settings.list")) as { computers: { self: boolean; entries: { id: string; value?: unknown }[] }[] }).computers.find((c) => c.self)!.entries.find((e) => e.id === id)?.value;
  /** The change is asked for in the chat; the open page hears of it, reads it, and it goes back the same way. */
  async function thereAndBack(heard: Heard, change: () => Promise<string>, back: () => Promise<string>, read: () => Promise<unknown>, now: unknown): Promise<void> {
    const was = await read();
    expect(was).not.toEqual(now);
    const from = app.events.length;
    await change();
    await until("the page to hear of it", () => app.events.slice(from).some(heard));
    await until("the new value", async () => JSON.stringify(await read()) === JSON.stringify(now));
    await back();
    await until("the old value", async () => JSON.stringify(await read()) === JSON.stringify(was));
  }

  // The event each open page reads again on: the settings list's own, with the setting's id, or the one of what it shows beside the list.
  type Heard = (e: { type?: string; ids?: string[] }) => boolean;
  const ofList = (id: string): Heard => (e) => e.type === "settings_changed" && (e.ids?.includes(id) ?? false);
  const beside: Heard = ofList("neighbours");
  const list = (id: string, now: unknown) => async () => {
    const was = await value(id);
    await thereAndBack(ofList(id), () => say("SettingsSet", { id, value: now }), () => say("SettingsSet", { id, value: was }), () => value(id), now);
  };
  test("the look", list("ui.appearance", "dark"), 120_000);
  test("the relay", list("links.relay", "off"), 120_000);
  test("how agents reach other environments", list("computers.mode", "by-folder"), 120_000);

  test("a bot's own setting", async () => {
    const id = (await app.request("settings.list")).computers.find((c: { self: boolean }) => c.self).entries.find((e: { id: string }) => /^bot:[^.]+\.material$/.test(e.id)).id as string;
    await thereAndBack(ofList(id), () => say("SettingsSet", { id, value: "glow" }), () => say("SettingsSet", { id, value: "flat" }), () => value(id), "glow");
  }, 120_000);

  test("a private folder", async () => {
    const rules = async () => ((await app.request("reads.list")) as { rules: string[] }).rules;
    const from = app.events.length;
    await say("SettingsAction", { action: "reads.deny", params: { rule: "Read(~/Journal/**)" } });
    expect(await rules()).toContain("Read(~/Journal/**)");
    await until("the page to hear of it", () => app.events.slice(from).some((e) => e.type === "settings_changed" && e.ids?.includes("reads")));
  }, 120_000);

  test("a device's name", async () => {
    const own = async () => ((await app.request("device.list")) as { devices: { id: string; name: string; isThis: boolean }[] }).devices.find((d) => d.isThis)!;
    const { id, name } = await own();
    await thereAndBack((e) => e.type === "device_changed", () => say("SettingsAction", { action: "device.rename", params: { id, name: "Desk" } }), () => say("SettingsAction", { action: "device.rename", params: { id, name } }), async () => (await own()).name, "Desk");
  }, 120_000);

  test("what a plugin may notify", async () => {
    const muted = async () => ((await app.request("notify.mutes")) as { muted: string[] }).muted;
    await thereAndBack(ofList("mutes"), () => say("SettingsAction", { action: "notify.setMuted", params: { pluginId: "weather", muted: true } }), () => say("SettingsAction", { action: "notify.setMuted", params: { pluginId: "weather", muted: false } }), muted, ["weather"]);
  }, 120_000);

  test("the order of the bots: one pinned, and let go again", async () => {
    const pinned = async () => ((await app.request("bot.order")) as { order: { pinned: string[] } }).order.pinned;
    await thereAndBack((e) => e.type === "bot_order_changed", () => say("SettingsAction", { action: "bot.setOrder", params: { id: "alpha", pinned: true } }), () => say("SettingsAction", { action: "bot.setOrder", params: { id: "alpha", pinned: false } }), pinned, ["alpha"]);
  }, 120_000);

  test("what MOSS's window keeps itself", async () => {
    await thereAndBack(beside, () => say("SettingsSet", { id: "window.menuBar", value: false }), () => say("SettingsSet", { id: "window.menuBar", value: true }), async () => app.menu.on, false);
  }, 120_000);

  test("a routine: paused and resumed", async () => {
    const paused = async () => ((await app.request("routine.list", { bot: "alpha" })) as { routines: { id: string; state: string }[] }).routines.find((x) => x.id === "r_morning")?.state === "paused";
    const edit = (on: boolean) => () => say("SettingsAction", { action: "routine.edit", params: { bot: "alpha", id: "r_morning", patch: { paused: on } } });
    await thereAndBack((e) => e.type === "routines_changed", edit(true), edit(false), paused, true);
  }, 120_000);

  test("a plugin's own field", async () => {
    const id = (await app.request("settings.list")).computers.find((c: { self: boolean }) => c.self).entries.find((e: { id: string }) => /^plugin:notes.*lines$/.test(e.id)).id as string;
    await thereAndBack(ofList(id), () => say("SettingsSet", { id, value: 7 }), () => say("SettingsSet", { id, value: 3 }), () => value(id), 7);
  }, 120_000);

  test("a tool's permission: every change waits for the person's one yes, Ask and Always block too", async () => {
    const now = async () => ((await app.request("tool.permissions")) as { plugins: { pluginId: string; server: string; tools: { name: string; permission: string }[] }[] }).plugins.find((x) => x.pluginId === "notes");
    const server = (await until("the plugin's tool", now)).server;
    const set = (permission: string) => () => say("SettingsAction", { action: "tool.setPermission", params: { server, tool: "Look", permission } });
    const is = async () => (await now())!.tools.find((t) => t.name === "Look")!.permission;
    const allowed = (permission: string, title: string) => async () => { const going = set(permission)(); await yes(title); return going; };
    await thereAndBack((e) => e.type === "tool_settings_changed", allowed("deny", "Never allow these tools?"), allowed("ask", "Ask before these tools?"), is, "deny");
    await allowed("allow", "Always allow these tools?")();
    expect(await is()).toBe("allow");
    await allowed("ask", "Ask before these tools?")();
    expect(await is()).toBe("ask");
  }, 120_000);

  test("what only the person can do is said with its place", async () => {
    expect(await say("SettingsSearch", { query: "code another device" })).toContain("Pair a device");
  }, 120_000);

  test("a change an agent's report brings on waits for one card that says who wanted it; the person's yes makes it, and MOSS says so", async () => {
    const id = "computers.mode";
    expect(await value(id)).toBe("attached");
    const before = daemon.mossParts.bots()!.host.history(session).filter((r) => r.type === "turn_ended").length;
    await daemon.mossParts.bots()!.host.deliver(session, { from: "agent", agent: "a_report", text: `CALL SettingsSet ${JSON.stringify({ id, value: "by-folder" })}` });
    const card = await until("the card", async () => ((await app.request("card.list")) as { cards: Card[] }).cards.find((c) => (c.fields.title as { text?: string } | undefined)?.text === "Change this setting?"));
    expect((card.fields.reason as { rows: { label: string; value: string }[] }).rows.find((r) => r.label === "Wanted by")?.value).toBe("The agent a_report");
    expect(await value(id)).toBe("attached");
    await yes("Change this setting?");
    await until("the turn's end", () => daemon.mossParts.bots()!.host.history(session).filter((r) => r.type === "turn_ended")[before]);
    expect(await value(id)).toBe("by-folder");
    await say("SettingsSet", { id, value: "attached" });
  }, 120_000);

  test("a deletion an agent's report brings on has the engine's one card, which says who wanted it; until the person answers, nothing is deleted", async () => {
    const made = (await app.request("bot.create", { name: "Fern" })) as { bot?: { id: string }; id?: string };
    const id = made.bot?.id ?? made.id!;
    const bots = async () => ((await app.request("bot.records")) as { bots: { id: string }[] }).bots.map((b) => b.id);
    expect(await bots()).toContain(id);
    await daemon.mossParts.bots()!.host.deliver(session, { from: "agent", agent: "a_report", text: `CALL SettingsAction ${JSON.stringify({ action: "bot.delete", params: { id } })}` });
    const cards = async () => ((await app.request("card.list")) as { cards: Card[] }).cards;
    const card = await until("the card", async () => (await cards()).find((c) => (c.fields.title as { text?: string } | undefined)?.text === "Delete this bot?"));
    expect((card.fields.reason as { rows: { label: string; value: string }[] }).rows.find((r) => r.label === "Wanted by")?.value).toBe("The agent a_report");
    expect(await cards()).toHaveLength(1);
    expect(await bots()).toContain(id);
    await yes("Delete this bot?");
    await until("the bot gone", async () => ((await bots()).includes(id) ? undefined : true));
  }, 120_000);

  test("giving a private folder back to the bots waits for the person's one card, and nothing changes before it", async () => {
    const rule = "Read(~/Journal/**)";
    const asked = async () => ((await app.request("card.list")) as { cards: { fields: { title?: { text?: string } } }[] }).cards.filter((c) => c.fields.title?.text === "Remove this read restriction?");
    expect(await asked()).toHaveLength(0);
    await app.request("session.send", { id: session, message: { text: `CALL SettingsAction ${JSON.stringify({ action: "reads.remove", params: { rule } })}`, clientMessageId: "last" } });
    await until("the card", async () => (await asked()).length > 0);
    expect(await asked()).toHaveLength(1);
    expect(((await app.request("reads.list")) as { rules: string[] }).rules).toContain(rule);
  }, 120_000);
});
