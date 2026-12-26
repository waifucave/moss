// Calls a program sends in the same breath, over the engine's real socket: each about one thing takes effect in the order it was sent, whatever
// it waits for first (links/in-order.ts); what is about something else goes on beside it.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION } from "@waifucave/moss-protocol";
import { SessionProcesses } from "../../src/auth/moss-caller";
import { MossTokens } from "../../src/auth/moss-tokens";
import { FileSecretStore } from "../../src/auth/secret-store";
import { TokenAuthority } from "../../src/auth/tokens";
import { ALPHA_FOLDER, boot, pluginFromFolder, removeTemps, tempDir } from "../../src/bots/tests/fixtures";
import { sessionsMethods } from "../../src/bots/rpc";
import { FakeSessionDriver } from "../../src/contracts/fakes/session-host";
import { createMossServer, laneMethodHandlers, type LaneMethodHandler } from "../../src/ipc/moss";
import { startIpcServer } from "../../src/ipc/server";
import { OneDoor } from "../../src/links/one-door";
import { userSendMethods } from "../../src/pill/rpc";
import { DaemonPair } from "../../src/platform/pair/policy";
import { resolveEndpoint } from "../../src/platform/transport";
import { SessionStore } from "../../src/sessions/store";
import type { MethodHandler } from "../../src/rpc/handler";
import { settingsListMethods } from "../../src/settings-list/rpc";
import type { SettingsList } from "../../src/settings-list/service";

type Call = [method: string, params: unknown];
const stops: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const stop of stops.splice(0).reverse()) await stop(); removeTemps(); });

/** An engine's socket with these methods behind its one door, and an app (or a plugin's panel) on it: `say` sends its calls in ONE write and gives each one's answer. */
async function engine(methods: Record<string, MethodHandler>, panel?: string) {
  const home = mkdtempSync(join(tmpdir(), "moss-breath-")), socketPath = resolveEndpoint(join(home, "run")).path, appToken = "a".repeat(43);
  mkdirSync(join(home, "run"), { recursive: true });
  const store = new SessionStore(home), authority = new TokenAuthority(new FileSecretStore(join(home, "secrets.json")));
  await authority.ensureTokens();
  const pair = new DaemonPair({ now: () => Date.now(), after: (ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); }, startApp: async () => "started", stopDaemon: () => {}, tellAppQuit: () => {} }, { desktop: true, graceMs: 60_000 });
  const door = new OneDoor({ there: () => undefined }), tokens = new MossTokens({ appToken, verifyCli: (t) => authority.verify("harness", t) });
  const moss = createMossServer({
    tokens, processes: new SessionProcesses(), serverVersion: "test", deviceId: "d".repeat(32), pair, appToken, appPeer: "none",
    probe: () => ({ pid: process.pid + 100_000, ancestors: [1], probe: { sandboxedMac: false, inHostNamespacesLinux: true, tokenRestrictedWin: false, appContainerWin: false }, floor: "outside-floor" }),
    handlers: laneMethodHandlers(methods as Record<string, LaneMethodHandler>), door: (method, params, caller, here, more) => door.through(method, params, caller, here, more), log: () => {},
  });
  const server = startIpcServer({ socketPath, serverVersion: "test", tokens: authority, store, mossConnections: moss });
  const lines = new LineDecoder(), waits = new Map<number, (m: { result?: unknown; error?: { message: string } }) => void>();
  const socket = await Bun.connect({ unix: socketPath, socket: { data(_s, chunk) { for (const l of lines.push(chunk)) { const m = JSON.parse(l); waits.get(m.id)?.(m); } } } });
  stops.push(() => { socket.end(); moss.dispose(); pair.dispose(); server.stop(); store.close(); });
  let id = 0;
  const say = (...calls: Call[]) => {
    const all = calls.map(([method, params]) => ({ jsonrpc: "2.0" as const, id: ++id, method, params }));
    const answers = all.map((c) => new Promise<{ result?: unknown; error?: { message: string } }>((r) => waits.set(c.id, r)));
    socket.write(Buffer.concat(all.map((c) => Buffer.from(encodeLine(c)))));
    return answers;
  };
  expect((await say([METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, ...(panel === undefined ? { role: "app", token: appToken } : { role: "layer", token: tokens.mint({ role: "layer", pluginId: panel }), pluginId: panel }), clientName: "test" }])[0])!.error).toBeUndefined();
  return { say };
}

/** Opened by hand. */
const gate = () => { let open!: () => void; const wait = new Promise<void>((r) => { open = r; }); return { wait, open }; };
async function until(is: () => boolean, ms = 5_000): Promise<void> { const end = Date.now() + ms; while (!is()) { if (Date.now() > end) throw new Error("not in time"); await Bun.sleep(2); } }

describe("two things said to one conversation", () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64").toString("base64");
  async function conversation(staged: Promise<void> = Promise.resolve()) {
    const b = await boot({ home: tempDir(), plugins: (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs });
    stops.push(() => b.shutdown());
    const own = sessionsMethods({ home: b.home, computer: "Studio", bots: b.bots, host: b.host, clock: b.clock, localDevice: "local" });
    // A picture takes its time to be put away.
    const sessions = { ...own, "session.stageImage": (async (p, ctx) => { await staged; return own["session.stageImage"]!(p, ctx); }) as MethodHandler };
    const said = (id: string) => b.host.history(id).flatMap((r) => (r.type === "input" && r.input.from === "user" ? [r.input.text] : []));
    return { b, said, ...await engine({ ...sessions, ...userSendMethods({ bots: b.bots, sessions }) }) };
  }

  test("a message with a picture, then a plain one: they stand in the order they were sent", async () => {
    const put = gate(), { said, say } = await conversation(put.wait);
    const answers = say(["user.send", { to: { bot: "alpha" }, text: "Look at this", images: [{ mediaType: "image/png", data: png }], clientMessageId: "c-1" }], ["session.send", { id: "b_alpha", message: { text: "And the date?", clientMessageId: "c-2" } }]);
    await Bun.sleep(50);
    expect(said("b_alpha")).toEqual([]);
    put.open();
    expect((await Promise.all(answers)).map((a) => a.error)).toEqual([undefined, undefined]);
    expect(said("b_alpha")).toEqual(["Look at this [Image #1]", "And the date?"]);
  });

  test("two messages while the bot works: the second stands at once, before the first one's turn was cut off", async () => {
    const { b, said, say } = await conversation();
    await say(["session.send", { id: "b_alpha", message: { text: "Plan my week", clientMessageId: "c-0" } }])[0];
    await until(() => b.drivers.for("b_alpha").turns.length === 1);
    const cut = gate(), driver = b.drivers.for("b_alpha"), interrupt = driver.interrupt.bind(driver);
    driver.interrupt = async () => { await cut.wait; await interrupt(); };
    const answers = say(...["Without Monday", "And without Friday"].map((text, i): Call => ["session.send", { id: "b_alpha", message: { text, clientMessageId: `c-${i + 1}` } }]));
    await until(() => said("b_alpha").length === 3);
    expect(said("b_alpha")).toEqual(["Plan my week", "Without Monday", "And without Friday"]);
    cut.open();
    expect((await Promise.all(answers)).map((a) => a.error)).toEqual([undefined, undefined]);
  });

  test("a message, then Stop: the turn it began is stopped", async () => {
    const { b, say } = await conversation();
    let stopped = 0;
    const stop = b.host.interrupt.bind(b.host);
    b.host.interrupt = (id, o) => { if (b.host.get(id)?.status === "prompting") stopped++; return stop(id, o); };
    const answers = await Promise.all(say(["session.send", { id: "b_alpha", message: { text: "Plan my week", clientMessageId: "c-1" } }], ["session.interrupt", { id: "b_alpha" }]));
    expect(answers.map((a) => a.error)).toEqual([undefined, undefined]);
    expect(stopped).toBe(1);
  });

  test("a session stopped, then a message: it is taken up again with it", async () => {
    const { b, said, say } = await conversation();
    b.host.open({ id: "s_one", kind: "coding", computer: "Studio", backend: "fake" }, new FakeSessionDriver());
    b.host.setResumer(async (v) => { b.host.reopenStopped(v.id, new FakeSessionDriver()); return true; });
    const answers = await Promise.all(say(["session.stop", { id: "s_one" }], ["session.send", { id: "s_one", message: { text: "Go on with the tests", clientMessageId: "c-1" } }]));
    expect(answers.map((a) => a.error)).toEqual([undefined, undefined]);
    expect(said("s_one")).toEqual(["Go on with the tests"]);
  });

  test("Stop hardly waits for a message whose picture is still on its way, and what is said to another conversation doesn't", async () => {
    const put = gate(), { b, said, say } = await conversation(put.wait);
    b.host.open({ id: "s_two", kind: "coding", computer: "Studio", backend: "fake" }, new FakeSessionDriver());
    await say(["session.send", { id: "b_alpha", message: { text: "Plan my week", clientMessageId: "c-0" } }])[0];
    await until(() => b.drivers.for("b_alpha").turns.length === 1);
    const [picture, stop, other] = say(["user.send", { to: { bot: "alpha" }, text: "Look", images: [{ mediaType: "image/png", data: png }], clientMessageId: "c-1" }], ["session.interrupt", { id: "b_alpha" }], ["session.send", { id: "s_two", message: { text: "Hello", clientMessageId: "c-2" } }]);
    expect((await other)!.error).toBeUndefined();
    expect((await stop)!.error).toBeUndefined();
    expect(said("b_alpha")).toEqual(["Plan my week"]);
    put.open();
    expect((await picture)!.error).toBeUndefined();
  });
});

describe("two changes of one thing", () => {
  test("a setting set twice stays at what was chosen last; another setting doesn't wait for it", async () => {
    const slow = gate(), now: Record<string, unknown> = {};
    const list = { set: async (_by: unknown, p: { id: string; value: unknown }) => { if (p.value === "slow") await slow.wait; now[p.id] = p.value; return { applied: true, entry: { id: p.id, title: p.id, section: "general", kind: "text", value: p.value, rule: "free" } }; } };
    const { say } = await engine({ "settings.set": async (p) => { await settingsListMethods(() => list as unknown as SettingsList)["settings.set"]!(p, { caller: { kind: "user", client: "app" } }).catch(() => undefined); return {}; } });
    const set = (id: string, value: string): Call => ["settings.set", { computer: "Studio", id, value }];
    const answers = say(set("theme", "slow"), set("theme", "Night"), set("font", "Large"));
    await until(() => now["font"] === "Large");
    expect(now["theme"]).toBeUndefined();
    slow.open();
    await Promise.all(answers);
    expect(now).toEqual({ theme: "Night", font: "Large" });
  });

  const twice: Record<string, [first: unknown, second: unknown]> = {
    "session.setModel": [{ id: "s_one", model: "openai/one" }, { id: "s_one", model: "openai/two" }],
    "session.addFolder": [{ id: "s_one", folder: "home/Studio/a" }, { id: "s_one", folder: "home/Studio/b" }],
    "bot.edit": [{ id: "alpha", patch: { model: "openai/one" } }, { id: "alpha", patch: { model: "openai/two" } }],
    "models.setDefault": [{ model: "openai/one" }, { model: "openai/two" }],
    "plugin.setEnabled": [{ id: "weather", enabled: false }, { id: "weather", enabled: true }],
    "plugin.settings.set": [{ id: "weather", key: "city", value: "Porto" }, { id: "weather", key: "city", value: "Braga" }],
  };
  for (const [method, [first, second]] of Object.entries(twice)) {
    test(`${method}: the second is done after the first`, async () => {
      const slow = gate(), done: unknown[] = [];
      const { say } = await engine({ [method]: async (p) => { if (Bun.deepEquals(p, first)) await slow.wait; done.push(p); return {}; } });
      const answers = say([method, first], [method, second]);
      await Bun.sleep(30);
      expect(done).toEqual([]);
      slow.open();
      expect((await Promise.all(answers)).map((a) => a.error)).toEqual([undefined, undefined]);
      expect(done).toEqual([first, second]);
    });
  }

  test("a panel's file saved twice, then read: the second save is what stands and what is read", async () => {
    let file = "", first = true;
    const files = { "files.write": async (text: string) => { if (first) { first = false; await Bun.sleep(30); } file = text; return {}; }, "files.readText": async () => file } as Record<string, (text: string) => Promise<unknown>>;
    const { say } = await engine({ "plugin.layer.call": async (p) => { const { call, args } = p as { call: string; args: string[] }; return { result: await files[call]!(args[1]!) }; } }, "editor");
    const path = "home/Studio/notes.md", call = (name: string, ...args: string[]): Call => ["plugin.layer.call", { call: name, args: [path, ...args] }];
    const answers = await Promise.all(say(call("files.write", "one"), call("files.write", "two"), call("files.readText")));
    expect([answers.map((a) => a.error), file, answers[2]!.result]).toEqual([[undefined, undefined, undefined], "two", { result: "two" }]);
  });

  test("one that is refused keeps the next one from nothing", async () => {
    const { say } = await engine({ "bot.edit": async (p) => { if ((p as { patch: { name: string } }).patch.name === "No") throw new Error("not that"); return {}; } });
    const [no, yes] = await Promise.all(say(["bot.edit", { id: "alpha", patch: { name: "No" } }], ["bot.edit", { id: "alpha", patch: { name: "Yes" } }]));
    expect([no!.error === undefined, yes!.error]).toEqual([false, undefined]);
  });
});
