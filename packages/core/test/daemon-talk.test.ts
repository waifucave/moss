// A talk (`src/talks/`) in a real daemon: the app opens it for a plugin that may send as the person, every window hears of it, and it is over with the app's
// connection. Temp home, in-memory links; no microphone, nothing that speaks.
import { afterEach, expect, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import { ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, type WritableSocket } from "@waifucave/moss-protocol";
import { catalogPointDecl } from "../../plugin-sdk/src/catalogs/index";
import { FileSecretStore } from "../src/auth/secret-store";
import { Drivers } from "../src/bots/tests/fixtures";
import { BUNDLED_MANIFEST_FILE, formatBundledManifest, measureBundledTree } from "../src/bundled-plugins-dir";
import { FakePluginRegistry } from "../src/contracts/fakes/plugin-registry";
import { FakeSessionDriver } from "../src/contracts/fakes/session-host";
import { startDaemon, type RunningDaemon } from "../src/daemon";
import { MemoryNetwork } from "../src/links/memory-wire";
import { darwinTest } from "./helpers/darwin-only";

setDefaultTimeout(90_000);

let daemon: RunningDaemon | undefined;
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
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
        if (typeof m["id"] === "number") { pending.get(m["id"])?.(m); pending.delete(m["id"]); } else heard.push(m);
      }
    },
    drain() { writer.onDrain(); },
  } });
  const writer = new ConnWriter(socket as unknown as WritableSocket);
  return {
    heard, close: () => socket.end(),
    request(method: string, params?: unknown): Promise<Record<string, unknown>> {
      const id = next++;
      writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
      return new Promise((r) => pending.set(id, r));
    },
  };
}

async function start(on: boolean) {
  const home = join(realpathSync(mkdtempSync(join(tmpdir(), "moss-talk-"))), "moss-home");
  const plugins = join(home, "run", "dev-bundled", "plugins");
  const engines = { moss: `^${PLUGIN_API_VERSION}` };
  for (const [id, capabilities] of [["voice", ["user.send"]], ["quiet", ["sessions.read"]]] as const) {
    mkdirSync(join(plugins, "moss", "plugins", id), { recursive: true });
    writeFileSync(join(plugins, "moss", "plugins", id, "moss.json"), JSON.stringify({ manifest: 1, name: id, engines, capabilities }));
  }
  writeFileSync(join(plugins, "moss", "moss.json"), JSON.stringify({ manifest: 1, id: "moss", name: "MOSS", version: "1.0.0", engines }));
  writeFileSync(join(home, "run", "dev-bundled", BUNDLED_MANIFEST_FILE), formatBundledManifest(measureBundledTree(plugins)));
  writeFileSync(join(home, "settings.json"), JSON.stringify({ schemaVersion: 3, ...(on ? { talks: { enabled: true } } : {}) }));
  const net = new MemoryNetwork();
  daemon = await startDaemon({
    home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, appPeer: "none",
    links: {
      wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null,
      mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio", os: "macos" },
    },
    parts: {
      node: { terminals: { launch: () => ({ cmd: ["/bin/cat"], env: {} }) } },
      bots: { registry: new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [] }), drivers: () => new Drivers().factory, defaultModel: () => ({ model: "winter-test/calls" }) },
      agents: false,
    },
  });
  const window = async () => {
    const c = await rpc(daemon!.socketPath);
    expect((await c.request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token: readFileSync(join(home, "run", "app.token"), "utf8"), clientName: "test-app", features: [] }))["error"]).toBeUndefined();
    await c.request("events.subscribe", { areas: ["sessions"] });
    return Object.assign(c, { talks: () => c.heard.map((m) => m["params"] as { type?: string; talks?: { session: string }[] } | undefined).filter((p) => p?.type === "talks_changed").map((p) => p!.talks!.map((t) => t.session)) });
  };
  await until(() => daemon!.mossParts.bots() !== undefined);
  daemon.mossParts.bots()!.host.open({ id: "s_talk", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
  return window;
}
const until = async (what: () => boolean): Promise<void> => { for (let i = 0; i < 2_000; i++) { if (what()) return; await Bun.sleep(5); } throw new Error(`it never came: ${what}`); };

darwinTest("a talk opens for a plugin that may send as the person, every window hears it, and it ends with the app that shows it", async () => {
  const window = await start(true);
  const app = await window(), other = await window();
  const open = (plugin: string) => app.request("talk.open", { session: "s_talk", plugin, window: "1" });
  let opened = await open("moss/voice");
  for (let i = 0; i < 400 && opened["error"] !== undefined; i++) { await Bun.sleep(10); opened = await open("moss/voice"); }
  const { talk } = opened["result"] as { talk: Record<string, unknown> };
  expect(talk).toMatchObject({ session: "s_talk", environment: "Studio", plugin: "moss/voice" });
  await until(() => other.talks().length === 1);
  expect(other.talks()).toEqual([["s_talk"]]);
  expect((await other.request("talk.list", {}))["result"]).toEqual({ talks: [talk] });
  expect((await open("moss/quiet"))["error"]).toMatchObject({ message: expect.stringContaining("may not send messages as you") });
  app.close();
  await until(() => other.talks().length === 2);
  expect(other.talks()[1]).toEqual([]);
});

darwinTest("until it is switched on, a talk is refused", async () => {
  const app = await (await start(false))();
  expect((await app.request("talk.open", { session: "s_talk", plugin: "moss/voice", window: "1" }))["error"]).toMatchObject({ message: "Talking with a session aloud isn't switched on yet." });
  expect((await app.request("talk.list", {}))["result"]).toEqual({ talks: [] });
});
