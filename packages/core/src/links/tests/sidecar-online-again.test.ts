// After the other computer's link process starts again, it is reached again, with no directory to ask (no relay, no
// lookup, no handshake: two computers on a LAN with no internet, and the acceptance run's two engines on loopback):
//  * the link process keeps where each paired peer's link was last seen and adds it to a dial by key alone, so a peer is
//    found even after iroh itself has dropped its memory of it (iroh forgets a remote's paths up to 60 s after its last
//    connection closes).
// Runs over the built `moss-link` (CI's link jobs and the macOS job build it), like sidecar.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { DeviceKey } from "../../identity/device-key";
import { SidecarWire } from "../sidecar-wire";
import { ALPN_LINK, CLOSE_NORMAL } from "../wire";

const BIN = process.env.MOSS_LINK_BIN ?? join(import.meta.dir, "../../../../../native/link/target/release/moss-link");
const built = existsSync(BIN);
if (!built && process.env.MOSS_LINK_REQUIRE_BINARY === "1") throw new Error(`MOSS_LINK_REQUIRE_BINARY=1, but there is no moss-link at ${BIN}`);
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

const portOf = (direct: readonly string[]): number | undefined => {
  const a = direct.find((x) => x.startsWith("127.0.0.1:")) ?? direct.find((x) => /^(10\.|192\.168\.|172\.)/.test(x)) ?? direct[0];
  return a === undefined ? undefined : Number(a.slice(a.lastIndexOf(":") + 1));
};

describe.skipIf(!built)("a paired computer whose link process started again is reached again (no directory)", () => {
  test("a dial by key alone reaches the peer on the port it had, after iroh dropped its own memory of it (more than 60 s with no connection)", async () => {
    const ka = await DeviceKey.loadOrCreate(new MemorySecretStore());
    const kb = await DeviceKey.loadOrCreate(new MemorySecretStore());
    const a = await SidecarWire.start({ binary: BIN, key: ka, relay: "disabled", n0Lookup: false, bind: "127.0.0.1:0" });
    stops.push(() => a.close());
    const startB = async (bind: string) => {
      const w = await SidecarWire.start({ binary: BIN, key: kb, relay: "disabled", n0Lookup: false, bind });
      w.allow([ka.publicKey]);
      a.allow([kb.publicKey]);
      await Promise.all([w.stats(), a.stats()]);
      return w;
    };
    let b = await startB("127.0.0.1:0");
    const port = portOf((await b.settledReport()).direct);
    expect(port).toBeGreaterThan(0);
    // First contact names the address (as pairing does); the link is up, then closed.
    const first = await a.dial({ key: kb.publicKey, direct: [`127.0.0.1:${port}`] }, { alpn: ALPN_LINK, timeoutMs: 5000 });
    first.close(CLOSE_NORMAL, "done");
    await first.closed;
    await b.close();
    // Longer than iroh keeps a remote with no connection (its RemoteStateActor stops up to 60 s after the last one closed).
    await Bun.sleep(66_000);
    b = await startB(`127.0.0.1:${port}`);
    stops.push(() => b.close());
    const again = await a.dial({ key: kb.publicKey }, { alpn: ALPN_LINK, timeoutMs: 5000 });
    expect(Buffer.from(again.peerKey).toString("hex")).toBe(Buffer.from(kb.publicKey).toString("hex"));
    again.close(CLOSE_NORMAL, "done");
  }, 120_000);
});
