// After the other computer's link process starts again, it is reached again, with no directory to ask (no relay, no
// lookup, no handshake: two computers on a LAN with no internet, and the acceptance run's two engines on loopback):
//  * the link process keeps where each paired peer's link was last seen and adds it to a dial by key alone, so a peer is
//    found even after iroh itself has dropped its memory of it (iroh forgets a remote's paths up to 60 s after its last
//    connection closes);
//  * a home's link asks for the port it had last time (`<home>/run/link-port`), so the address a peer remembers stays
//    good across a restart; a port that is taken means another, said in one line.
// Runs over the built `moss-link` (CI's link jobs and the macOS job build it), like sidecar.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { createSocket, type Socket } from "node:dgram";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { SystemClock } from "../../clock/system-clock";
import { DeviceKey } from "../../identity/device-key";
import { linkPortFile } from "../link-port";
import { startDeviceLinks } from "../node";
import { SidecarWire } from "../sidecar-wire";
import { ALPN_LINK, ALPN_PAIR, CLOSE_NORMAL } from "../wire";

const BIN = process.env.MOSS_LINK_BIN ?? join(import.meta.dir, "../../../../../native/link/target/release/moss-link");
const built = existsSync(BIN);
if (!built && process.env.MOSS_LINK_REQUIRE_BINARY === "1") throw new Error(`MOSS_LINK_REQUIRE_BINARY=1, but there is no moss-link at ${BIN}`);
const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

const portOf = (direct: readonly string[]): number | undefined => {
  const a = direct.find((x) => x.startsWith("127.0.0.1:")) ?? direct.find((x) => /^(10\.|192\.168\.|172\.)/.test(x)) ?? direct[0];
  return a === undefined ? undefined : Number(a.slice(a.lastIndexOf(":") + 1));
};

describe.skipIf(!built)("a paired environment whose link process started again is reached again (no directory)", () => {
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

  test("a second start of the same home asks for the port the first had", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-h-link-port-"));
    const store = new MemorySecretStore();
    const start = () => startDeviceLinks({
      home, store, clock, self: { name: "Studio" }, mainComputer: false, memory: false,
      sidecar: { binary: BIN, relay: "disabled", n0Lookup: false },
    });
    const first = await start();
    const p1 = portOf(first.localAddresses().direct);
    await first.close();
    expect(p1).toBeGreaterThan(0);
    expect(readFileSync(linkPortFile(home), "utf8").trim()).toBe(String(p1));
    const second = await start();
    stops.push(() => second.close());
    expect(portOf(second.localAddresses().direct)).toBe(p1);
    // Packets go both ways on it: a peer on loopback reaches it there, and it reaches the peer (on the pair protocol,
    // which takes any key; a connection is all this asks).
    const kp = await DeviceKey.loadOrCreate(new MemorySecretStore());
    const peer = await SidecarWire.start({ binary: BIN, key: kp, relay: "disabled", n0Lookup: false, bind: "127.0.0.1:0" });
    stops.push(() => peer.close());
    const peerPort = portOf((await peer.settledReport()).direct);
    const inward = await peer.dial({ key: second.key.publicKey, direct: [`127.0.0.1:${p1}`] }, { alpn: ALPN_PAIR, timeoutMs: 5000 });
    expect(Buffer.from(inward.peerKey).toString("hex")).toBe(Buffer.from(second.key.publicKey).toString("hex"));
    inward.close(CLOSE_NORMAL, "done");
    const outward = await second.wire.dial({ key: kp.publicKey, direct: [`127.0.0.1:${peerPort}`] }, { alpn: ALPN_PAIR, timeoutMs: 5000 });
    expect(Buffer.from(outward.peerKey).toString("hex")).toBe(Buffer.from(kp.publicKey).toString("hex"));
    outward.close(CLOSE_NORMAL, "done");
  }, 60_000);

  test("a busy port: it starts on another and says so", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-h-link-port-busy-"));
    const store = new MemorySecretStore();
    const lines: string[] = [];
    const start = () => startDeviceLinks({
      home, store, clock, self: { name: "Studio" }, mainComputer: false, memory: false, log: (l) => lines.push(l),
      sidecar: { binary: BIN, relay: "disabled", n0Lookup: false },
    });
    const first = await start();
    const p1 = portOf(first.localAddresses().direct)!;
    await first.close();
    // Another program takes the port in between.
    const holder: Socket = createSocket({ type: "udp4", reuseAddr: false });
    await new Promise<void>((resolve, reject) => { holder.once("error", reject); holder.bind(p1, "0.0.0.0", () => resolve()); });
    stops.push(() => new Promise<void>((r) => holder.close(() => r())));
    const second = await start();
    stops.push(() => second.close());
    const p2 = portOf(second.localAddresses().direct);
    expect(p2).toBeGreaterThan(0);
    expect(p2).not.toBe(p1);
    expect(lines.filter((l) => l.includes(`port ${p1}, which this home's link had last time, is taken; the link started on port ${p2}`))).toHaveLength(1);
    expect(readFileSync(linkPortFile(home), "utf8").trim()).toBe(String(p2));
  }, 60_000);
});
