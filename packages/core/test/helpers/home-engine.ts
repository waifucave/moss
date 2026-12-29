// An engine in a process of its own, for a test that is its app: `bun --preload test/preload.ts home-engine.ts <MOSS home> <user's home> <stop file>`.
// It says where it listens on its first line, gives every plugin's OK (the person's click), and stops once the stop file is
// there (no stdin: on Windows an engine that waits on a pipe of its own can't name who connects to it).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { catalogPointDecl } from "../../../plugin-sdk/src/catalogs/index";
import { FileSecretStore } from "../../src/auth/secret-store";
import { Drivers } from "../../src/bots/tests/fixtures";
import { FakePluginRegistry } from "../../src/contracts/fakes/plugin-registry";
import { startDaemon } from "../../src/daemon";
import { MemoryNetwork } from "../../src/links/memory-wire";

const [home, userHome, stop] = process.argv.slice(2) as [string, string, string];
const app = process.ppid;
const net = new MemoryNetwork();
const daemon = await startDaemon({
  home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, appPeer: (peer) => peer.pid === app,
  links: {
    wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {},
    self: { name: "Studio", os: process.platform === "win32" ? "windows" : process.platform === "linux" ? "linux" : "macos" },
  },
  parts: {
    userHome,
    bots: { registry: new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [] }), drivers: () => new Drivers().factory, defaultModel: () => ({ model: "winter-test/calls" }) },
    agents: false,
  },
});
await daemon.mossParts.ready;
const broker = daemon.mossParts.broker()!;
const given = new Set<string>();
setInterval(() => {
  for (const card of broker.cards()) {
    const frame = broker.frameChannel(card.id);
    if (given.has(card.id) || frame === undefined) continue;
    given.add(card.id);
    void broker.answer(card.id, { optionId: "approve", hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: Date.now() } }, { role: "app" });
  }
}, 20);
console.log(`listening ${JSON.stringify(daemon.socketPath)}`);
while (!existsSync(stop)) await Bun.sleep(50);
await daemon.stop();
process.exit(0);
