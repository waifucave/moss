// The screen's place in the daemon's parts (`startDaemonParts`, over an in-memory link network, a temp home and a
// throwaway secret store): its three calls are served beside the others, a helper that isn't there is no helper and
// starts nothing, and `screen: false` leaves them out.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Drivers } from "../../src/bots/tests/fixtures";
import { SystemClock } from "../../src/clock/system-clock";
import { FakePluginRegistry } from "../../src/contracts/fakes/plugin-registry";
import { startDaemonParts, type DaemonPartsInput } from "../../src/daemon-parts";
import { startDaemonLinks } from "../../src/ipc/device-links";
import type { MossConn, MossHandler } from "../../src/ipc/moss";
import { MemoryNetwork } from "../../src/links/memory-wire";
import { MossSecretStore, KeychainValues, memoryVault } from "../../src/secrets/moss-secret-store";
import { catalogPointDecl } from "../../../plugin-sdk/src/catalogs/index";

const temp = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));
const clock = new SystemClock();

let stops: Array<() => unknown> = [];
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s();
});

async function start(screen: DaemonPartsInput["screen"]) {
  const home = temp("screen-parts-home-");
  const store = new MossSecretStore({ home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });
  const net = new MemoryNetwork();
  const d = await startDaemonLinks({
    home, store, clock, self: { name: "Studio", os: "macos" }, handlers: {}, binary: null, wire: (k) => net.endpoint(k.publicKey),
    handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {},
    dispatch: async () => null,
  });
  const fakes = new Drivers();
  const handlers: Record<string, MossHandler> = {};
  const parts = await startDaemonParts({
    mossHome: home, userHome: temp("screen-parts-user-"), clock, links: d.links, handlers,
    bots: { registry: new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [] }), drivers: () => fakes.factory, defaultModel: () => ({ model: "moss-test/calls" }) },
    ...(screen !== undefined ? { screen } : {}),
  });
  stops.push(async () => {
    await parts.close();
    await d.close();
  });
  return { handlers, d };
}

const as = (device: string): MossConn => ({ connId: 1, role: "remote", caller: { kind: "user", client: "ios", device }, features: [], clientName: "test", areas: new Set(), send() {}, notify() {}, follows: new Map() }) as unknown as MossConn;

describe("startDaemonParts and the screen", () => {
  test("serves screen.displays, screen.watch and screen.stop, and a computer with no helper answers an empty list with its reason", async () => {
    const { handlers } = await start({ helper: { unavailable: "screen control isn't on Linux yet" } });
    for (const name of ["screen.displays", "screen.watch", "screen.stop"]) expect([name, typeof handlers[name]]).toEqual([name, "function"]);
    const phone = "p".repeat(32);
    expect(await handlers["screen.displays"]!(as(phone), {})).toEqual({ displays: [], reason: "screen control isn't on Linux yet" });
    await expect(handlers["screen.watch"]!(as(phone), { display: 1 })).rejects.toThrow(/not on this computer yet/);
  });

  test("an engine whose helper isn't beside it has none, and starts no process", async () => {
    // The default helper choice is read from this test's own executable (Bun), beside which there is no helper.
    const { handlers } = await start(undefined);
    const out = (await handlers["screen.displays"]!(as("p".repeat(32)), {})) as { displays: unknown[]; reason?: string };
    expect(out.displays).toEqual([]);
    expect(typeof out.reason).toBe("string");
  });

  test("screen: false serves nothing of it", async () => {
    const { handlers } = await start(false);
    expect(Object.keys(handlers).filter((n) => n.startsWith("screen."))).toEqual([]);
  });
});
