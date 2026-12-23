// An engine with nothing to do does nothing: two real engines (a `startDaemon` each on a home of its own, over one in-memory network),
// paired, with a hundred plugins that have a sign-in and an app that hears everything. The main lease is renewed many times over
// while nobody touches anything; what is counted is the reads of the secret stores, the events told and the calls to the rendezvous
// service, never time. (With a paired computer each renewal, every 10 s, once read every plugin's sign-in and told every app to read
// them again; and two computers paired by a code once told each other "dial now" without end.)
// Throwaway homes; the stores are a file in the home and one in memory.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, type WritableSocket } from "@waifucave/moss-protocol";
import { catalogPointDecl } from "../../plugin-sdk/src/catalogs/index";
import { PLUGIN_API_VERSION } from "../../plugin-sdk/src/version";
import { FileSecretStore } from "../src/auth/secret-store";
import { Drivers } from "../src/bots/tests/fixtures";
import { BUNDLED_MANIFEST_FILE, formatBundledManifest, measureBundledTree } from "../src/bundled-plugins-dir";
import { FakePluginRegistry } from "../src/contracts/fakes/plugin-registry";
import { startDaemon, type RunningDaemon } from "../src/daemon";
import { SystemClock } from "../src/clock/system-clock";
import { HandshakeClient } from "../src/links/handshake";
import { startFakeHandshake } from "../src/links/handshake-fake";
import { MemoryNetwork } from "../src/links/memory-wire";
import { KeychainValues, memoryVault, MossSecretStore } from "../src/secrets/moss-secret-store";

setDefaultTimeout(120_000);

const PLUGINS = 100;
// Slower than the quiet moment the sign-ins are announced after (400 ms): quicker renewals would never leave one.
const RENEW_MS = 600;
const running: RunningDaemon[] = [];
const services: { stop(): unknown }[] = [];
afterEach(async () => {
  for (const d of running.splice(0)) await d.stop();
  for (const s of services.splice(0)) await s.stop();
});

async function rpc(path: string) {
  const decoder = new LineDecoder();
  const pending = new Map<number, (m: Record<string, unknown>) => void>();
  const heard: Record<string, unknown>[] = [];
  let next = 1;
  const socket = await Bun.connect({ unix: path, socket: {
    data(_s, chunk) {
      for (const l of decoder.push(chunk)) {
        const m = JSON.parse(l) as Record<string, unknown>;
        // The engine asks an app whether it still answers.
        if (typeof m["method"] === "string" && m["id"] !== undefined) writer.enqueue(encodeLine({ jsonrpc: "2.0", id: m["id"], result: {} }));
        else if (typeof m["id"] === "number") { pending.get(m["id"])?.(m); pending.delete(m["id"]); } else heard.push((m["params"] ?? {}) as Record<string, unknown>);
      }
    },
    drain() { writer.onDrain(); },
  } });
  const writer = new ConnWriter(socket as unknown as WritableSocket);
  return {
    heard,
    request(method: string, params?: unknown): Promise<Record<string, unknown>> {
      const id = next++;
      writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
      return new Promise((r) => pending.set(id, r));
    },
  };
}

/** The dev stage a source run loads its bundled plugins from: `moss` with plugins that each take an API key. */
function stagePlugins(home: string): void {
  const root = join(home, "run", "dev-bundled", "plugins");
  mkdirSync(join(root, "moss"), { recursive: true });
  writeFileSync(join(root, "moss", "moss.json"), JSON.stringify({ manifest: 1, id: "moss", name: "MOSS", version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` } }));
  for (let i = 0; i < PLUGINS; i++) {
    const dir = join(root, "moss", "plugins", `keyed-${i}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "moss.json"), JSON.stringify({ manifest: 1, name: `Keyed ${i}`, auth: [{ method: "api-key", secret: "key" }] }));
  }
  writeFileSync(join(home, "run", "dev-bundled", BUNDLED_MANIFEST_FILE), formatBundledManifest(measureBundledTree(root)));
}

type Engine = { daemon: RunningDaemon; app: Awaited<ReturnType<typeof rpc>>; reads: string[] };

async function engine(root: string, name: string, net: MemoryNetwork, rendezvous: string): Promise<Engine> {
  const home = join(root, name);
  mkdirSync(home, { recursive: true });
  stagePlugins(home);
  const reads: string[] = [];
  const secrets = new FileSecretStore(join(home, "secrets.json"));
  const get = secrets.get.bind(secrets);
  secrets.get = (item: string) => { reads.push(item); return get(item); };
  const contractSecrets = new MossSecretStore({ home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });
  const getRef = contractSecrets.get.bind(contractSecrets);
  contractSecrets.get = (ref) => { reads.push(JSON.stringify(ref)); return getRef(ref); };
  const daemon = await startDaemon({
    home, secrets, contractSecrets, agentProvider: null, appPeer: "none",
    links: {
      wire: (k) => net.endpoint(k.publicKey), handshake: new HandshakeClient({ baseUrl: rendezvous, clock: new SystemClock() }), publicTime: null, watch: () => () => {}, self: { name, os: "macos" },
      mainComputer: { watchSleep: false, monotonic: () => performance.now(), timings: { ttlMs: 3_000, marginMs: 300, renewEveryMs: RENEW_MS, readEveryMs: RENEW_MS } },
    },
    parts: {
      userHome: join(root, `${name}-user`),
      node: { terminals: { launch: () => ({ cmd: ["/bin/cat"], env: {} }) } },
      bots: { registry: new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [] }), drivers: () => new Drivers().factory, defaultModel: () => ({ model: "winter-test/calls" }) },
      agents: false,
    },
  });
  running.push(daemon);
  await daemon.mossParts.ready;
  const app = await rpc(daemon.socketPath);
  const hello = await app.request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token: readFileSync(join(home, "run", "app.token"), "utf8"), clientName: "test-app", features: ["app.quit"] });
  expect(hello["error"]).toBeUndefined();
  expect((await app.request("events.subscribe", { areas: ["devices", "plugins", "computers"] }))["error"]).toBeUndefined();
  return { daemon, app, reads };
}

const ok = async <T>(e: Engine, method: string, params?: unknown): Promise<T> => {
  const r = await e.app.request(method, params);
  if (r["error"] !== undefined) throw new Error(`${method}: ${JSON.stringify(r["error"])}`);
  return r["result"] as T;
};
const until = async (what: string, f: () => boolean | Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 1_000; i++) { if (await f()) return; await Bun.sleep(20); }
  throw new Error(`timed out: ${what}`);
};
const heard = (e: Engine, type: string) => e.app.heard.filter((p) => p["type"] === type);
/** Until neither engine has read a secret or told of a sign-in for a while: their starts and the first exchange are over. */
const quiet = async (engines: Engine[]): Promise<void> => {
  const count = () => engines.map((e) => `${e.reads.length} ${heard(e, "plugin_auth_changed").length}`).join();
  for (let last = "", same = 0, i = 0; same < 10; i++) {
    if (i > 300) throw new Error(`never quiet: ${count()}; the last reads: ${engines.map((e) => e.reads.slice(-5).join(" ")).join(" | ")}`);
    await Bun.sleep(200);
    const now = count();
    same = now === last ? same + 1 : 0;
    last = now;
  }
};

test("an idle paired engine with a hundred sign-ins reads no secret, tells its apps nothing but the lease and asks the other computer for nothing while the lease is renewed; a key added on one is told on both, once", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-idle-")));
  const net = new MemoryNetwork();
  // The rendezvous service on this machine's loopback: where paired computers hold their lease.
  const service = startFakeHandshake();
  services.push(service);
  const [a, b] = [await engine(root, "Studio", net, service.url), await engine(root, "Laptop", net, service.url)];
  for (const e of [a, b]) await until("the plugins", async () => (await ok<{ plugins: { id: string }[] }>(e, "plugin.list", {})).plugins.length > PLUGINS);
  expect((await ok<{ auth: unknown[] }>(a, "plugin.auth.list", { id: "moss/keyed-7" })).auth).toHaveLength(1);

  const begun = await ok<{ pairingId: string; qr: string }>(a, "device.pair.begin", {});
  await ok(b, "device.pair.join", { code: begun.qr });
  const broker = a.daemon.mossParts.broker()!;
  await until("the card", () => broker.cards().length === 1);
  const card = broker.cards()[0]!;
  expect(await broker.answer(card.id, { optionId: "approve", hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: Date.now() } }, { role: "app" })).toBe("accepted");
  for (const e of [a, b]) await until("both devices", async () => (await ok<{ devices: unknown[] }>(e, "device.list", {})).devices.length === 2);
  const renewed = () => new Set([...heard(a, "lease_changed"), ...heard(b, "lease_changed")].map((e) => (e["lease"] as { expiresAt: number | null }).expiresAt)).size;
  await until("the lease renewed", () => renewed() > 2);
  await quiet([a, b]);

  // Idle: nobody asks anything, and the lease goes on being renewed.
  for (const e of [a, b]) { e.reads.length = 0; e.app.heard.length = 0; }
  service.log.length = 0;
  await until("a dozen renewals", () => renewed() >= 12);
  for (const e of [a, b]) {
    expect(e.reads).toEqual([]);
    expect([...new Set(e.app.heard.map((x) => x["type"]))]).toEqual(["lease_changed"]);
  }
  // Nor do the two ask each other for anything through the service: the lease itself (the group's) is all it hears of.
  expect(service.log.filter((line) => !line.includes("/v1/groups/"))).toEqual([]);

  // A key really added on one computer is told at once on both, that sign-in alone.
  await ok(a, "plugin.auth.signIn", { id: "moss/keyed-7", index: 0, key: "dummy-key-123" });
  await until("the other computer's app hearing it", () => heard(b, "plugin_auth_changed").length > 0);
  await quiet([a, b]);
  for (const e of [a, b]) expect([...new Set(heard(e, "plugin_auth_changed").map((x) => x["id"]))]).toEqual(["moss/keyed-7"]);
  expect(heard(b, "plugin_auth_changed").at(-1)!["auth"]).toMatchObject({ state: "signed-in", from: { computer: "Studio" } });
});
