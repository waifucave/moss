// A page that is there before the engine's bot side: a real daemon, a bundled plugin's own page connection, and `sessions.watch` asked for the
// moment the plugin has a token. The daemon holds it until that side is up; a session begun after that is heard. Temp home, in-memory links.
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
    heard,
    request(method: string, params?: unknown): Promise<Record<string, unknown>> {
      const id = next++;
      writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
      return new Promise((r) => pending.set(id, r));
    },
  };
}

darwinTest("a page's sessions.watch asked for before the bot side is up is answered when it is, and hears a session begun after", async () => {
  const home = join(realpathSync(mkdtempSync(join(tmpdir(), "moss-page-starting-"))), "moss-home");
  const plugins = join(home, "run", "dev-bundled", "plugins");
  const child = join(plugins, "moss", "plugins", "early");
  mkdirSync(child, { recursive: true });
  const engines = { moss: `^${PLUGIN_API_VERSION}` };
  writeFileSync(join(plugins, "moss", "moss.json"), JSON.stringify({ manifest: 1, id: "moss", name: "MOSS", version: "1.0.0", engines }));
  writeFileSync(join(child, "moss.json"), JSON.stringify({ manifest: 1, name: "Early", engines, capabilities: ["sessions.read"] }));
  writeFileSync(join(home, "run", "dev-bundled", BUNDLED_MANIFEST_FILE), formatBundledManifest(measureBundledTree(plugins)));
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
  const hello = (role: string, token: string, more: object = {}) => ({ protocolVersion: MOSS_PROTOCOL_VERSION, role, token, clientName: `test-${role}`, features: [], ...more });
  const app = await rpc(daemon.socketPath);
  expect((await app.request(METHODS.hello, hello("app", readFileSync(join(home, "run", "app.token"), "utf8"))))["error"]).toBeUndefined();
  const pluginId = "moss/early";
  let token: string | undefined;
  for (let i = 0; i < 2_000 && token === undefined; i++) {
    token = ((await app.request("layer.token", { pluginId }))["result"] as { token?: string } | undefined)?.token;
    if (token === undefined) await Bun.sleep(5);
  }
  const page = await rpc(daemon.socketPath);
  expect((await page.request(METHODS.hello, hello("layer", token!, { pluginId })))["error"]).toBeUndefined();
  expect((await page.request("events.subscribe", { areas: ["plugins"] }))["error"]).toBeUndefined();
  // As the SDK does: an answer that says "not yet" (the plugins' registry still opening, before the parts) is asked for again.
  let early = false;
  let opened: Record<string, unknown> = {};
  for (let i = 0; i < 2_000; i++) {
    early = daemon.mossParts.bots() === undefined;
    opened = await page.request("plugin.layer.watch", { call: "sessions.watch", args: [null] });
    if ((opened["error"] as { data?: { code?: string } } | undefined)?.data?.code !== "not_yet") break;
    await Bun.sleep(5);
  }
  // The ask that was answered was made while the side was still coming up: it was held, not refused.
  expect(early).toBe(true);
  expect(opened["error"]).toBeUndefined();
  daemon.mossParts.bots()!.host.open({ id: "s_new", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
  const values = () => page.heard.map((m) => (m["params"] as { type?: string; value?: { id?: string } } | undefined)).filter((p) => p?.type === "plugin_api_event").map((p) => p!.value?.id);
  for (let i = 0; i < 200 && !values().includes("s_new"); i++) await Bun.sleep(10);
  expect(values()).toContain("s_new");
});
