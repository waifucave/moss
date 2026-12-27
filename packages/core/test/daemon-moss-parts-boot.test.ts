// The daemon integration, on a real daemon in a temp home: lane H's links, lane J's computer node and lane D's bot side
// start over the links once the socket is bound; `device.*`, `main.*` and `bot.*` answer over the MOSS socket; the
// main computer is the lease's (a computer that doesn't hold it is never `isMain`, so what runs on the main alone runs
// on one computer); and the stop closes them all, leaving no socket behind (the sidecar's child:
// src/links/tests/daemon-sidecar.test.ts, which the link job runs with the sidecar built).
//
// Fakes only where each part's own lane uses them: H's in-memory network and local handshake, D's plugin registry and
// session drivers. The second computer is built from the same assembly the daemon uses (`startDaemonLinks`,
// `startDaemonParts`), since one process runs one daemon.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as hooksModule from "../src/runtime-sdk/turn-loop/hooks";
import * as nodeModule from "../src/computers/node";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { FileSecretStore } from "../src/auth/secret-store";
import { botManifest, Drivers, pluginFromFolder, writePlugin } from "../src/bots/tests/fixtures";
import { catalogPointDecl } from "../../plugin-sdk/src/catalogs/index";
import { SystemClock } from "../src/clock/system-clock";
import { FakePluginRegistry } from "../src/contracts/fakes/plugin-registry";
import { FakePluginHost } from "../src/contracts/fakes/plugin-host";
import { FakeSessionDriver } from "../src/contracts/fakes/session-host";
import type { DaemonPluginHost } from "../src/plugin-host/daemon-host";
import { startDaemon, type RunningDaemon } from "../src/daemon";
import { installedModelPlugins } from "../src/runtime-sdk/model-plugins/index";
import { startDaemonParts, type DaemonBotsInput, type DaemonParts } from "../src/daemon-parts";
import { startDaemonLinks, type DaemonLinks } from "../src/ipc/device-links";
import { mossCall } from "../src/ipc/moss-client";
import { HandshakeClient } from "../src/links/handshake";
import { startFakeHandshake } from "../src/links/handshake-fake";
import { MemoryNetwork } from "../src/links/memory-wire";
import type { DeviceLinks } from "../src/links/node";
import { MossSecretStore, KeychainValues, memoryVault } from "../src/secrets/moss-secret-store";
import { ContractError } from "../src/contracts/common";
import { DEVICE_KEY_REF } from "../src/identity/device-key";
import { mainSessionIdFor } from "../src/sessions/ids";
import { SessionGrants, USER_BROWSER_PARTITION_GRANT } from "../src/sessions/grants";

const clock = new SystemClock();
let stops: Array<() => unknown> = [];
let daemon: RunningDaemon | undefined;
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  for (const s of stops.reverse()) await s();
  stops = [];
});

/** The plugin host's part for routines' triggers, with none to offer. */
const triggers = { offered: () => [], onSaid: () => () => {} };
const temp = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

async function waitFor(what: string, cond: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
}

/** Lane D's fakes: a registry holding one bot read from its folder, and drivers a test could steer. */
async function fakeBots(): Promise<DaemonBotsInput & { fakes: Drivers }> {
  const root = temp("moss-int-plugins-");
  const luna = writePlugin(root, "luna", { "moss.json": botManifest("luna", "Luna"), "bot/instructions.md": "You are Luna." });
  const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: (await pluginFromFolder(luna)).inputs });
  const fakes = new Drivers();
  return { registry, drivers: () => fakes.factory, defaultModel: () => ({ model: "winter-test/calls" }), fakes };
}

/** The lease's timings and clocks as lane H's tests set them: no sleep watch, the process's monotonic clock. */
const mainComputer = { watchSleep: false, monotonic: () => performance.now() };

/** A second computer, from the same assembly the daemon runs. */
async function peer(net: MemoryNetwork, hs: { url: string }, name: string, bots?: DaemonBotsInput): Promise<{ d: DaemonLinks; parts: DaemonParts; links: DeviceLinks }> {
  const home = temp("moss-int-peer-");
  const store = new MossSecretStore({ home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });
  const handlers = {};
  const d = await startDaemonLinks({
    home, store, clock, self: { name, os: "linux" }, handlers, binary: null, wire: (k) => net.endpoint(k.publicKey),
    handshake: new HandshakeClient({ baseUrl: hs.url, clock }), publicTime: null, mainComputer, watch: () => () => {},
    dispatch: async () => null,
  });
  stops.push(() => d.close());
  const parts = await startDaemonParts({ mossHome: home, userHome: temp("moss-int-user-"), clock, links: d.links, handlers, bots: bots ?? await fakeBots() });
  stops.push(() => parts.close());
  return { d, parts, links: d.links! };
}

async function pair(a: DeviceLinks, b: DeviceLinks): Promise<void> {
  const view = await a.pairing.begin();
  const joined = await b.pairing.join(view.qr!);
  await waitFor("the words", () => a.pairing.get(view.pairingId)?.status === "words");
  await Promise.all([a.pairing.confirm(view.pairingId, joined.words!, { terminal: true }), b.pairing.confirm(view.pairingId, joined.words!, { terminal: true })]);
  await waitFor("the pair", () => a.registry.pairWith(b.key.id)?.registeredAt !== undefined && b.registry.group() !== undefined);
}

describe("the daemon's MOSS parts, booted", () => {
  test("links, node and bot side start; device.*, main.* and bot.* answer over the socket; the main environment is the lease's; the stop closes them", async () => {
    const hs = startFakeHandshake();
    stops.push(() => hs.stop());
    const net = new MemoryNetwork();
    const home = temp("moss-int-home-");
    const bots = await fakeBots();
    const leaseNotes: string[] = [];
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false,
      links: {
        wire: (k) => net.endpoint(k.publicKey), handshake: new HandshakeClient({ baseUrl: hs.url, clock }), publicTime: null,
        mainComputer: { ...mainComputer, log: (l: string) => void leaseNotes.push(l) }, watch: () => () => {}, self: { name: "Studio", os: "macos" },
      },
      parts: { userHome: temp("moss-int-user-"), bots },
    });
    await daemon.mossParts.ready;
    const links = daemon.mossParts.links()!;
    const node = daemon.mossParts.node()!;
    const side = daemon.mossParts.bots()!;
    expect(links).toBeDefined();
    expect(node.registry.self()).toMatchObject({ name: "Studio", device: links.key.id });
    expect(side.bots.list().map((b) => b.id).sort()).toEqual(["alpha", "luna"]); // the default bot (lane MC) and the moved plugin bot
    expect(bots.fakes.made.length).toBeGreaterThan(0); // the bot side opened Luna's conversation

    const cli = { role: "cli" as const, token: daemon.tokens.harness, clientName: "int-test" };
    const call = <T>(method: string, params: unknown = {}) => mossCall(daemon!.socketPath, cli, method, params) as Promise<T>;
    const listed = await call<{ devices: { id: string; isThis: boolean }[] }>("device.list");
    expect(listed.devices).toEqual([expect.objectContaining({ id: links.key.id, isThis: true })]);
    expect((await call<{ bots: { id: string }[] }>("bot.list")).bots.map((b) => b.id).sort()).toEqual(["alpha", "luna"]);
    expect(await call("update.status")).toMatchObject({ idle: true }); // lane M's handlers sit beside the lanes'
    // Lane A's app methods: the model picker and a plugin's sign-ins answer (an unknown plugin is not_found, not an
    // unknown method).
    expect(Array.isArray((await call<{ models: unknown[] }>("models.list")).models)).toBe(true);
    await expect(call("plugin.auth.list", { id: "acme/nope" })).rejects.toThrow(/no plugin acme\/nope/);
    // Lane K's agent.* methods, read from the parts' agents at each call.
    expect(daemon.mossParts.agents()).toBeDefined();
    expect(await call("agent.definitions")).toEqual({ definitions: [] });

    // A second computer pairs; the user makes this one the main computer from the terminal.
    const laptop = await peer(net, hs, "Laptop");
    await pair(links, laptop.links);
    expect(await call("main.set", { device: links.key.id })).toEqual({ applied: true });
    await waitFor("this environment holding the lease", () => links.main!.lease.state().holder === links.key.id && node.registry.self().isMain);
    await waitFor("the laptop seeing it", () => laptop.links.main!.lease.state().holder === links.key.id);
    const laptopNode = laptop.parts.node!;
    await waitFor("the laptop's tree naming Studio", () => laptopNode.registry.get("Studio")?.isMain === true);
    // The laptop isn't the main computer: nothing that runs on the main alone runs there, and it runs no bots.
    expect(laptopNode.registry.self().isMain).toBe(false);
    expect(laptop.parts.bots!.bots.botsRunHere()).toEqual([]);
    expect(side.bots.botsRunHere().sort()).toEqual(["alpha", "luna"]);
    expect((await call<{ lease: { holder: string | null } }>("main.get")).lease.holder).toBe(links.key.id);
    expect((await call<{ devices: { id: string; isMain: boolean }[] }>("device.list")).devices.find((d) => d.id === links.key.id)?.isMain).toBe(true);

    // An update's restart: the lease renews just before it, on the daemon's own gate (H-M3's `beforeRestart`).
    await daemon.updateGate.prepareRestart();
    expect(leaseNotes.some((l) => l.startsWith("[lease] renewed before an update's restart"))).toBe(true);

    // A bot's running turn holds the restart: the gate stays open while it runs, and closes once it ended.
    const luna = mainSessionIdFor("luna");
    await side.host.sendUser(luna, { text: "hello", device: links.key.id, sentAt: Date.now(), clientMessageId: "m1" });
    await waitFor("Luna's turn", () => bots.fakes.for(luna).running);
    // Counted once, as the bot side's own source (lane D's), whatever else the daemon registers.
    expect(daemon.updateGate.verdict()).toMatchObject({ idle: false, busy: ["bot-turns:1"] });
    expect(await daemon.updateGate.closeForRestart({ timeoutMs: 1_000 })).toBe(false);
    expect(daemon.updateGate.closed).toBe(false);
    bots.fakes.for(luna).end();
    await waitFor("the turn's end", () => side.host.turnOrigin(luna) === undefined);
    expect(daemon.updateGate.verdict()).toEqual({ idle: true, busy: [] });

    // The stop: the bot side, the node and the links close (the laptop's link goes down), and the socket goes.
    const socket = daemon.socketPath;
    await daemon.stop();
    daemon = undefined;
    expect(existsSync(socket)).toBe(false);
    await waitFor("the laptop's link to go down", () => !laptop.links.transport.links().some((l) => l.peer === links.key.id && l.up));
  }, 60_000);

  test("the links part is offered only after the bundled trees are staged, and says how long it waited", async () => {
    const hs = startFakeHandshake();
    stops.push(() => hs.stop());
    const net = new MemoryNetwork();
    const home = temp("moss-int-home-");
    const lines: string[] = [];
    const spy = spyOn(console, "error").mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(" ")); });
    try {
      daemon = await startDaemon({
        home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false,
        links: {
          wire: (k) => net.endpoint(k.publicKey), handshake: new HandshakeClient({ baseUrl: hs.url, clock }), publicTime: null,
          mainComputer, watch: () => () => {}, self: { name: "Studio", os: "macos" },
        },
        parts: { userHome: temp("moss-int-user-"), bots: await fakeBots() },
      });
      await daemon.mossParts.ready;
    } finally {
      spy.mockRestore();
    }
    const waited = lines.findIndex((l) => /^\[parts\] the links part waited \d+ ms for the bundled trees' staging$/.test(l));
    const up = lines.findIndex((l) => l.startsWith("[parts] the links part is up"));
    expect(waited).toBeGreaterThanOrEqual(0);
    expect(up).toBeGreaterThan(waited);
    expect(daemon.mossParts.links()).toBeDefined();
  });

  test("a Mac on its own with no link sidecar: the links run local-only, and the node, the folder tree and the bot side start", async () => {
    const home = temp("moss-int-home-");
    const bots = await fakeBots();
    const lines: string[] = [];
    const log = console.error;
    console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
    try {
      daemon = await startDaemon({
        home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false,
        // No sidecar and no test wire: what a daemon run from source, or a build without moss-link, has.
        links: { binary: null, handshake: null, publicTime: null, mainComputer, watch: () => () => {}, self: { name: "Studio", os: "macos" } },
        parts: { userHome: temp("moss-int-user-"), bots },
      });
      await daemon.mossParts.ready;
    } finally {
      console.error = log;
    }
    expect(lines.some((l) => /runs local-only, without links to other devices/.test(l))).toBe(true);
    const links = daemon.mossParts.links()!;
    expect(links.sidecarPid()).toBeUndefined();
    const node = daemon.mossParts.node()!;
    expect(node.registry.self()).toMatchObject({ name: "Studio", device: links.key.id });
    expect(node.tree).toBeDefined();
    const side = daemon.mossParts.bots()!;
    expect(side.bots.list().map((b) => b.id).sort()).toEqual(["alpha", "luna"]); // the default bot (lane MC) and the moved plugin bot
    // Its own main: it runs its bots.
    await waitFor("this environment running the bots", () => side.bots.botsRunHere().length === 2); // Luna and the default bot (lane MC)
    const cli = { role: "cli" as const, token: daemon.tokens.harness, clientName: "int-test" };
    expect((await mossCall(daemon.socketPath, cli, "device.list", {}) as { devices: { isThis: boolean }[] }).devices).toEqual([expect.objectContaining({ isThis: true })]);
  }, 30_000);

  test("a bot hears once when a session it wrote to with notifyWhenIdle is done: the engine's own parts keep the notice", async () => {
    const home = temp("moss-int-home-"), bots = await fakeBots();
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false,
      links: { binary: null, handshake: null, publicTime: null, mainComputer, watch: () => () => {}, self: { name: "Studio", os: "macos" } },
      parts: { userHome: temp("moss-int-user-"), bots },
    });
    await daemon.mossParts.ready;
    const side = daemon.mossParts.bots()!, luna = mainSessionIdFor("luna"), work = new FakeSessionDriver();
    await waitFor("this environment running the bots", () => side.bots.botsRunHere().length === 2);
    side.host.open({ id: "c_docs", kind: "coding", computer: "Studio", title: "Docs", startedBy: { kind: "user" } }, work);
    const said = await side.tools(luna).find((t) => t.name === "SendMessage")!.run({ to: "c_docs", message: "Check the links.", notifyWhenIdle: true });
    expect(said).toMatchObject({ isError: false, text: expect.stringContaining("You get one notice") });
    await waitFor("its turn", () => work.running);
    work.end();
    await waitFor("the notice", () => side.host.history(luna).some((r) => r.type === "input" && r.input.from === "task" && r.input.text.includes('The session "Docs" (c_docs) has nothing left to do')));
  }, 30_000);

  test("a Mac on its own serves what the app lists: computer.* from the node, usage.* from D's ledger", async () => {
    const home = temp("moss-int-home-");
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false,
      links: { binary: null, handshake: null, publicTime: null, mainComputer, watch: () => () => {}, self: { name: "Studio", os: "macos" } },
      parts: { userHome: temp("moss-int-user-"), bots: await fakeBots() },
    });
    await daemon.mossParts.ready;
    const cli = { role: "cli" as const, token: daemon.tokens.harness, clientName: "int-test" };
    const call = <T>(method: string, params: unknown = {}) => mossCall(daemon!.socketPath, cli, method, params) as Promise<T>;
    const node = daemon.mossParts.node()!;
    expect((await call<{ computers: { name: string }[] }>("computer.list")).computers).toEqual([node.registry.self()]);
    expect((await call<{ computer: { name: string } }>("computer.get", { name: "Studio" })).computer.name).toBe("Studio");
    expect(await call("computer.setLevel", { name: "Studio", level: "read-only" })).toEqual({ applied: true });
    expect(node.registry.self().level).toBe("read-only");
    expect(await call("usage.rows", { since: 0 })).toMatchObject({ rows: [] });
    expect(await call("usage.summary", { from: 0, to: Date.now(), groupBy: "day" })).toEqual({ groups: [] });
  }, 30_000);

  test("node: false and bots: false start the links alone; links: false starts nothing", async () => {
    const net = new MemoryNetwork();
    const home = temp("moss-int-home-");
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false,
      links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer, watch: () => () => {} },
      parts: { node: false, bots: false },
    });
    await daemon.mossParts.ready;
    expect(daemon.mossParts.links()).toBeDefined();
    expect(daemon.mossParts.node()).toBeUndefined();
    expect(daemon.mossParts.bots()).toBeUndefined();
    await daemon.stop();

    const home2 = temp("moss-int-home-");
    daemon = await startDaemon({ home: home2, secrets: new FileSecretStore(join(home2, "secrets.json")), agentProvider: null, pair: false, links: false });
    await daemon.mossParts.ready;
    expect(daemon.mossParts.links()).toBeUndefined();
  }, 30_000);
});

describe("the daemon's MOSS parts at the edges", () => {
  test("a secret store locked at boot: the daemon answers at once, and the links start once the store unlocks", async () => {
    const net = new MemoryNetwork();
    const home = temp("moss-int-home-");
    const store = new MossSecretStore({ home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" }, locked: "the keyring is locked" });
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false, contractSecrets: store,
      links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer, watch: () => () => {} },
      parts: { userHome: temp("moss-int-user-"), bots: await fakeBots() },
    });
    const cli = { role: "cli" as const, token: daemon.tokens.harness, clientName: "int-test" };
    expect(await mossCall(daemon.socketPath, cli, "update.status", {})).toMatchObject({ idle: true }); // the socket answers meanwhile
    await Bun.sleep(100);
    expect(daemon.mossParts.links()).toBeUndefined();
    store.unlock();
    await daemon.mossParts.ready;
    const links = daemon.mossParts.links()!;
    expect(links).toBeDefined();
    expect(daemon.mossParts.bots()).toBeDefined();
    const listed = await mossCall(daemon.socketPath, cli, "device.list", {}) as { devices: { id: string; isThis: boolean }[] };
    expect(listed.devices).toEqual([expect.objectContaining({ id: links.key.id, isThis: true })]);
  }, 30_000);

  // #322's review, S1: the device key gates the links alone.
  test("a device key that can't be read: the plugins start all the same, and the links wait", async () => {
    const net = new MemoryNetwork();
    const home = temp("moss-int-home-");
    class NoDeviceKey extends MossSecretStore {
      override async get(ref: Parameters<MossSecretStore["get"]>[0]) {
        if (ref.name === DEVICE_KEY_REF.name) throw new ContractError("failed", "the device key can't be read (test)");
        return super.get(ref);
      }
    }
    const store = new NoDeviceKey({ home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });
    let registryOpened: (r: unknown) => void = () => {};
    const opened = new Promise((resolve) => { registryOpened = resolve; });
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false, contractSecrets: store,
      links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer, watch: () => () => {} },
      parts: { userHome: temp("moss-int-user-"), bots: false },
      pluginHost: async (registry) => {
        registryOpened(registry);
        throw new Error("no host in this test");
      },
    });
    const registry = await Promise.race([opened, Bun.sleep(10_000).then(() => "timed out")]);
    expect(registry).not.toBe("timed out");
    expect(daemon.mossParts.links()).toBeUndefined();
  }, 30_000);

  // #322's review: a start that fails isn't left undone.
  test("a plugin start that fails is tried again", async () => {
    const home = temp("moss-int-home-");
    let tries = 0;
    let started: (r: unknown) => void = () => {};
    const done = new Promise((resolve) => { started = resolve; });
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false, links: false, pluginRetryMs: 50,
      pluginHost: async (registry) => {
        tries++;
        if (tries < 3) throw new Error(`the store answered with an error (try ${tries})`);
        started(registry);
        throw new Error("no host in this test");
      },
    });
    expect(await Promise.race([done.then(() => tries), Bun.sleep(10_000).then(() => "timed out")])).toBe(3);
  }, 30_000);

  test("the daemon's own registry and drivers: the bot side starts over the plugins folder, which is made if missing", async () => {
    const net = new MemoryNetwork();
    const home = temp("moss-int-home-");
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false,
      links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer, watch: () => () => {} },
      parts: { userHome: temp("moss-int-user-") },
    });
    await daemon.mossParts.ready;
    expect(daemon.mossParts.bots()?.bots.list().map((b) => b.id)).toEqual(["alpha"]); // from source: no bundled plugins, none installed; the default bot only (lane MC)
    expect(existsSync(join(home, "plugins"))).toBe(true);
  }, 30_000);

  test("on the daemon's plugin host (A-M3): the model plugins start, the node's MCP host is the plugins' host servers, and the stop closes them before the host", async () => {
    const net = new MemoryNetwork();
    const home = temp("moss-int-home-");
    const order: string[] = [];
    let opened = 0;
    const added: string[][] = [];
    let removed = 0;
    const hooksSpy = spyOn(hooksModule, "pluginHooks");
    let fakeHost: unknown;
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false,
      links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer, watch: () => () => {} },
      parts: { userHome: temp("moss-int-user-") },
      pluginHost: async (registry) => {
        const host = new FakePluginHost({ clock });
        fakeHost = host;
        const openMcp = host.openMcp.bind(host);
        host.openMcp = (pluginId, server) => { opened += 1; return openMcp(pluginId, server); };
        return {
          host, registry, pluginSecrets: { forPlugin: () => ({ get: async () => null }) }, settings: { watch: () => () => {} } as never, triggers,
          addApiHandlers: (h: Record<string, unknown>) => { added.push(Object.keys(h).sort()); return () => { removed += 1; }; },
          close: async () => { order.push("host"); },
        } as unknown as DaemonPluginHost;
      },
    });
    await daemon.mossParts.ready;
    const node = daemon.mossParts.node();
    expect(node?.mcp).toBeDefined();
    // No host server is installed (from source, none bundled): nothing placed, no channel opened.
    await expect(node!.mcp!.run("web", "WebSearch", {}, { session: "b_x", as: { kind: "core" } as never, callId: "c1" })).rejects.toMatchObject({ code: "not_installed" });
    expect(opened).toBe(0);
    // The model plugins start on the daemon's own host (not awaited by the parts): installed, and their two calls added
    // to B's router as handlers, never a router of their own.
    // The bots' plugin hooks run on the same host and registry.
    await waitFor("the bots' plugin hooks wired", () => hooksSpy.mock.calls.length > 0);
    expect((hooksSpy.mock.calls[0]![0] as { host: unknown }).host).toBe(fakeHost);
    hooksSpy.mockRestore();
    await waitFor("the model plugins installed", () => installedModelPlugins() !== undefined);
    expect(added).toEqual([["net.fetch", "net.socket", "secrets.get"]]);
    await daemon.stop();
    daemon = undefined;
    expect(order).toEqual(["host"]);
    // The stop takes them away: uninstalled, and their handlers removed.
    expect(installedModelPlugins()).toBeUndefined();
    expect(removed).toBe(1);
  }, 30_000);

  test("a third party's per-computer MCP server this environment doesn't tick never starts; a bundled one runs here unless unticked", async () => {
    const net = new MemoryNetwork();
    const home = temp("moss-int-home-");
    const opened: string[] = [];
    // A run before wrote this computer's ticks record (lane J's `levels/mcp-servers.json`), so the one-time migration
    // (which ticks what a fresh home already has installed and OK'd at the node's start) doesn't apply: nothing is ticked.
    mkdirSync(join(home, "levels"), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, "levels", "mcp-servers.json"), JSON.stringify({ plugins: {}, servers: {} }), { mode: 0o600 });
    // A third-party plugin with a per-computer server and an ordinary one, and a bundled plugin with a per-computer one
    // (the controller's ruling, 2026-11-10: a bundled per-computer server runs on a computer unless the user unticked it).
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [{
      id: "acme", source: "local",
      manifest: { manifest: 1, id: "acme", name: "Acme", contributes: { mcpServers: { blender: { type: "host", perComputer: true }, notes: { type: "host" } } } } as never,
    }, {
      id: "moss", source: "bundled", manifest: { manifest: 1, id: "moss", name: "MOSS" } as never,
    }, {
      id: "moss/kit", source: "bundled",
      manifest: { manifest: 1, name: "Kit", contributes: { mcpServers: { kit: { type: "host", perComputer: true } } } } as never,
    }] });
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false,
      links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer, watch: () => () => {} },
      parts: { userHome: temp("moss-int-user-") },
      pluginHost: async () => {
        const host = new FakePluginHost({ clock });
        const openMcp = host.openMcp.bind(host);
        host.openMcp = (pluginId, server) => { opened.push(`${pluginId}/${server}`); return openMcp(pluginId, server); };
        return {
          host, registry, pluginSecrets: { forPlugin: () => ({ get: async () => null }) }, settings: { watch: () => () => {} } as never, triggers,
          addApiHandlers: () => () => {},
          close: async () => {},
        } as unknown as DaemonPluginHost;
      },
    });
    await daemon.mossParts.ready;
    // The ordinary server is opened (its listing), so the plugin MCP host did run; the per-computer one never is.
    await waitFor("the ordinary server listed", () => opened.includes("acme/notes"));
    expect(opened.filter((o) => o === "acme/blender")).toEqual([]);
    const node = daemon.mossParts.node();
    await expect(node!.mcp!.run("acme-blender", "Render", {}, { session: "b_x", as: { kind: "core" } as never, callId: "c1" })).rejects.toMatchObject({ code: "not_installed" });
    expect(opened.filter((o) => o === "acme/blender")).toEqual([]);
    // The bundled one runs here by rule, with no tick on record.
    await waitFor("the bundled per-computer server listed", () => opened.includes("moss/kit/kit"));
    const self = node!.registry.self().name;
    expect((node as unknown as { mcpComputers(s: string): string[] }).mcpComputers("kit")).toEqual([self]);
    // The user unticks it here: it's off this computer, and that is on record for every start after.
    (node as unknown as { mcpTicks: { set(s: string, on: boolean): void } }).mcpTicks.set("kit", false);
    expect((node as unknown as { mcpComputers(s: string): string[] }).mcpComputers("kit")).toEqual([]);
    expect(JSON.parse(readFileSync(join(home, "levels", "mcp-servers.json"), "utf8")).servers).toEqual({ kit: false });
    expect(opened.filter((o) => o === "acme/blender")).toEqual([]);
  }, 30_000);

  test("a fresh home's first start adopts only the per-computer servers OK'd here with their tree unchanged (lane J's one-time migration)", async () => {
    const net = new MemoryNetwork();
    const home = temp("moss-int-home-");
    const opened: string[] = [];
    const server = (name: string) => ({ manifest: 1, id: name, name, contributes: { mcpServers: { srv: { type: "host", perComputer: true } } } }) as never;
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [
      { id: "acme", source: "local", manifest: { manifest: 1, id: "acme", name: "Acme", contributes: { mcpServers: { blender: { type: "host", perComputer: true } } } } as never },
      // Found, never OK'd here.
      { id: "waits", source: "local", manifest: server("waits"), approved: false },
      // OK'd, then its tree changed: it asks again.
      { id: "changed", source: "local", manifest: server("changed"), treeHash: "sha256:1111111111111111111111111111111111111111111111111111111111111111" },
    ] });
    registry.put({ id: "changed", source: "local", manifest: server("changed"), treeHash: "sha256:2222222222222222222222222222222222222222222222222222222222222222", change: "asks-again" });
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false,
      links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer, watch: () => () => {} },
      parts: { userHome: temp("moss-int-user-") },
      pluginHost: async () => {
        const host = new FakePluginHost({ clock });
        const openMcp = host.openMcp.bind(host);
        host.openMcp = (pluginId, server) => { opened.push(`${pluginId}/${server}`); return openMcp(pluginId, server); };
        return {
          host, registry, pluginSecrets: { forPlugin: () => ({ get: async () => null }) }, settings: { watch: () => () => {} } as never, triggers,
          addApiHandlers: () => () => {},
          close: async () => {},
        } as unknown as DaemonPluginHost;
      },
    });
    await daemon.mossParts.ready;
    // No record before this start: what is installed, enabled and OK'd here at the node's start is ticked, once.
    await waitFor("the adopted server listed", () => opened.includes("acme/blender"));
    expect(JSON.parse(readFileSync(join(home, "levels", "mcp-servers.json"), "utf8")).servers).toEqual({ "acme-blender": true });
    // The one never OK'd and the one whose tree changed since its OK are neither adopted nor started.
    expect(opened.filter((o) => o.startsWith("waits/") || o.startsWith("changed/"))).toEqual([]);
    // And the migration is marked for this home, beside the record.
    expect(existsSync(join(home, "levels", "mcp-servers.migrated"))).toBe(true);
  }, 30_000);

  test("a restart with a per-computer MCP server ticked here lists and starts it once the node is up, with no tick change", async () => {
    const net = new MemoryNetwork();
    const home = temp("moss-int-home-");
    const opened: string[] = [];
    // The node's ticks (lane J's `mcpComputers`) say this computer runs `acme-blender`, as a ticks file read at start
    // would; no tick changes after (no `onTicksChanged`).
    const realStart = nodeModule.startComputerNode;
    const nodeSpy = spyOn(nodeModule, "startComputerNode").mockImplementation((o) => {
      const n = realStart(o);
      (n as unknown as { mcpComputers(s: string): string[] }).mcpComputers = (s) => (s === "acme-blender" ? [n.registry.self().name] : []);
      return n;
    });
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [{
      id: "acme", source: "local",
      manifest: { manifest: 1, id: "acme", name: "Acme", contributes: { mcpServers: { blender: { type: "host", perComputer: true } } } } as never,
    }] });
    try {
      daemon = await startDaemon({
        home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false,
        links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer, watch: () => () => {} },
        parts: { userHome: temp("moss-int-user-") },
        pluginHost: async () => {
          const host = new FakePluginHost({ clock });
          const openMcp = host.openMcp.bind(host);
          host.openMcp = (pluginId, server) => { opened.push(`${pluginId}/${server}`); return openMcp(pluginId, server); };
          return {
            host, registry, pluginSecrets: { forPlugin: () => ({ get: async () => null }) }, settings: { watch: () => () => {} } as never, triggers,
            addApiHandlers: () => () => {},
            close: async () => {},
          } as unknown as DaemonPluginHost;
        },
      });
      await daemon.mossParts.ready;
      await waitFor("the ticked per-computer server started", () => opened.includes("acme/blender"));
    } finally {
      nodeSpy.mockRestore();
    }
  }, 30_000);

  test("the daemon's real boot hands the environment node its cloud option, with the plugin registry and host it started", async () => {
    const net = new MemoryNetwork();
    const home = temp("moss-int-home-");
    let seen: unknown;
    const realStart = nodeModule.startComputerNode;
    const nodeSpy = spyOn(nodeModule, "startComputerNode").mockImplementation((o) => { seen = (o as { cloud?: unknown }).cloud; return realStart(o); });
    const registry = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [] });
    const host = new FakePluginHost({ clock });
    try {
      daemon = await startDaemon({
        home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false,
        links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer, watch: () => () => {} },
        parts: { userHome: temp("moss-int-user-") },
        pluginHost: async () => ({
          host, registry, pluginSecrets: { forPlugin: () => ({ get: async () => null }) }, settings: { watch: () => () => {} } as never, triggers,
          addApiHandlers: () => () => {}, close: async () => {},
        }) as unknown as DaemonPluginHost,
      });
      await daemon.mossParts.ready;
      expect(seen).toMatchObject({ plugins: registry, host });
      expect(typeof (seen as { confirm: unknown }).confirm).toBe("function");
      expect(typeof (seen as { userData: unknown }).userData).toBe("function");
    } finally {
      nodeSpy.mockRestore();
    }
  }, 30_000);

  test("the model plugins' start guard and a stop while they are still starting", async () => {
    const net = new MemoryNetwork();
    const fakeHost = (calls: { added: number; removed: number }) => async (registry: unknown) => ({
      host: new FakePluginHost({ clock }), registry, pluginSecrets: { forPlugin: () => ({ get: async () => null }) }, settings: { watch: () => () => {} } as never, triggers,
      addApiHandlers: () => { calls.added += 1; return () => { calls.removed += 1; }; },
      close: async () => {},
    }) as unknown as DaemonPluginHost;
    // A test daemon handed `modelPluginHost` started its own at boot: the plugin host doesn't start a second set.
    const guarded = { added: 0, removed: 0 };
    const home = temp("moss-int-home-");
    const own = new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [] });
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false,
      links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer, watch: () => () => {} },
      parts: { userHome: temp("moss-int-user-") },
      modelPluginHost: { registry: own, host: new FakePluginHost({ clock }) },
      pluginHost: fakeHost(guarded),
    });
    await daemon.mossParts.ready;
    await Bun.sleep(200);
    expect(guarded.added).toBe(0);
    await daemon.stop();
    daemon = undefined;
    // Stopped while the plugin host's model plugins are still starting: the late start stops itself.
    const racing = { added: 0, removed: 0 };
    const home2 = temp("moss-int-home-");
    daemon = await startDaemon({
      home: home2, secrets: new FileSecretStore(join(home2, "secrets.json")), agentProvider: null, pair: false,
      links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer, watch: () => () => {} },
      parts: { userHome: temp("moss-int-user-") },
      pluginHost: fakeHost(racing),
    });
    void daemon.mossParts.ready;
    await daemon.stop();
    daemon = undefined;
    await Bun.sleep(500);
    expect(installedModelPlugins()).toBeUndefined();
    expect(racing.removed).toBe(racing.added);
  }, 30_000);

  test("a start that never finishes: the stop waits about 5 s, closes what started, and leaves no socket", async () => {
    const home = temp("moss-int-home-");
    let wireAsked = false;
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false,
      // The wire never comes up: the links' start hangs (it starts once the bundled trees are staged).
      links: { wire: () => { wireAsked = true; return new Promise(() => {}); }, handshake: null, publicTime: null, mainComputer, watch: () => () => {} },
    });
    await waitFor("the links' start", () => wireAsked);
    const socket = daemon.socketPath;
    const started = Date.now();
    await daemon.stop();
    daemon = undefined;
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(4_500);
    expect(took).toBeLessThan(10_000);
    expect(existsSync(socket)).toBe(false);
  }, 30_000);

  test("a plugins' start held mid-step past the 5 s bound, then the stop: after it returns nothing under the home is made or changed, and the home removed stays gone", async () => {
    const home = temp("moss-int-home-");
    const lines: string[] = [];
    const log = console.error;
    console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
    const listing = (): string[] => {
      const out: string[] = [];
      const walk = (d: string): void => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
          const p = join(d, e.name);
          if (e.isDirectory()) { out.push(`${relative(home, p)}/`); walk(p); continue; }
          const st = statSync(p);
          out.push(`${relative(home, p)} ${st.size} ${st.mtimeMs}`);
        }
      };
      walk(home);
      return out.sort();
    };
    try {
      // The plugins' start is held between its pieces (after the staging, before the registry opens) for 8 s: past the
      // stop's 5 s bound, so the start is still under way when the stop returns.
      const heldMs = 8_000;
      const startedAt = Date.now();
      daemon = await startDaemon({
        home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false,
        links: { binary: null, handshake: null, publicTime: null, mainComputer, watch: () => () => {}, self: { name: "Studio", os: "macos" } },
        parts: { userHome: temp("moss-int-user-"), bots: false },
        pluginsOpenDelayMs: heldMs,
      });
      await waitFor("the links part", () => lines.some((l) => l.startsWith("[parts] the links part is up")));
      await daemon.stop();
      daemon = undefined;
      const before = listing();
      // The held piece ends after the stop; then 2 s more.
      await Bun.sleep(Math.max(0, startedAt + heldMs - Date.now()) + 2_000);
      expect(listing()).toEqual(before);
      expect(lines.some((l) => l === "[plugins] not started: the engine stopped while the plugins were starting")).toBe(true);
      rmSync(home, { recursive: true, force: true });
      await Bun.sleep(500);
      expect(existsSync(home)).toBe(false);
    } finally {
      console.error = log;
    }
  }, 40_000);
});

describe("the sessions' records across environments", () => {
  test("the main environment's sessions are copied to the others as they run; a grant made there never grants on the copy", async () => {
    const hs = startFakeHandshake();
    stops.push(() => hs.stop());
    const net = new MemoryNetwork();
    const home = temp("moss-int-home-");
    const bots = await fakeBots();
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, pair: false,
      links: {
        wire: (k) => net.endpoint(k.publicKey), handshake: new HandshakeClient({ baseUrl: hs.url, clock }), publicTime: null,
        mainComputer, watch: () => () => {}, self: { name: "Studio", os: "macos" },
      },
      parts: { userHome: temp("moss-int-user-"), bots },
    });
    await daemon.mossParts.ready;
    const links = daemon.mossParts.links()!;
    const side = daemon.mossParts.bots()!;
    // The laptop has Luna too, and opened her conversation before Studio became the main computer: once the lease is
    // Studio's, the laptop's copy takes Studio's records (lane D's host, #279).
    const laptop = await peer(net, hs, "Laptop");
    await pair(links, laptop.links);
    const cli = { role: "cli" as const, token: daemon.tokens.harness, clientName: "int-test" };
    expect(await mossCall(daemon.socketPath, cli, "main.set", { device: links.key.id })).toEqual({ applied: true });
    await waitFor("the laptop seeing Studio hold the lease", () => laptop.links.main!.lease.state().holder === links.key.id && side.bots.botsRunHere().length === 2); // Luna and the default bot (lane MC)

    // Luna's turn on Studio: its records reach the laptop as they're written.
    const luna = mainSessionIdFor("luna");
    const there = laptop.parts.bots!.host;
    await side.host.sendUser(luna, { text: "hello", device: links.key.id, sentAt: Date.now(), clientMessageId: "m1" });
    await waitFor("Luna's turn", () => bots.fakes.for(luna).running);
    bots.fakes.for(luna).end();
    await waitFor("the laptop's copy", () => there.head(luna) > 0 && there.head(luna) === side.host.head(luna), 15_000);
    expect(there.get(luna)?.computer).toBe("Studio");

    // The person's yes for Luna's session on Studio, recorded there: on the laptop's copy it's no grant.
    side.host.recordCore(luna, { type: "session_grant", key: USER_BROWSER_PARTITION_GRANT, cardId: "card_studio" });
    // Its own record, not as many records as Studio has: the laptop's log counts one as soon as it holds it, `history` tells
    // of it once every record before it is on the drive.
    const grantThere = () => there.history(luna).find((r) => r.type === "driver" && r.event.type === "session_grant_copied");
    await waitFor("the grant's record on the laptop", () => grantThere() !== undefined);
    const copied = grantThere()!;
    expect(copied).toMatchObject({ type: "driver", event: { type: "session_grant_copied", key: USER_BROWSER_PARTITION_GRANT, from: links.key.id } });
    expect(JSON.stringify(copied)).not.toContain("card_studio");
    const deny = { request: async () => ({ allowed: false }) as never };
    expect(new SessionGrants({ host: side.host, approvals: deny }).has(luna, USER_BROWSER_PARTITION_GRANT)).toBe(true);
    expect(new SessionGrants({ host: there, approvals: deny }).has(luna, USER_BROWSER_PARTITION_GRANT)).toBe(false);
  }, 60_000);
});
